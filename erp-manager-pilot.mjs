import {workstationStorage} from './erp-workstation-core.mjs';

export const managerPilotStaffRoles=['production','warehouse','qc','purchase','vic'];
const teamRoles={生管:'production',組立:'production',物料倉:'warehouse',包材倉:'warehouse',品管:'qc',採購:'purchase'};
const assignedTo=(item,role)=>item.type==='case'&&(role==='vic'||teamRoles[item.owner]===role);
const staffActions=['task-accept','task-reply'];

export function createManagerPilot(storage,{formal=false}={}) {
  const {sql}=storage;
  const select=(query,...values)=>[...sql.exec(query,...values)];
  const run=(query,...values)=>sql.exec(query,...values);
  const recordsTable=formal?'manager_records':'pilot_manager_records';
  const receiptsTable=formal?'manager_receipts':'pilot_manager_receipts';
  run(`CREATE TABLE IF NOT EXISTS ${recordsTable} (id TEXT PRIMARY KEY, day TEXT NOT NULL, body TEXT NOT NULL)`);
  run(`CREATE TABLE IF NOT EXISTS ${receiptsTable} (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, body TEXT NOT NULL)`);

  const dayOf = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(date);
  const localDay = () => dayOf(new Date());
  const shiftDay = (day, shift) => new Date(Date.parse(day + 'T00:00:00Z') + shift * 86400000).toISOString().slice(0, 10);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
  const validDay = value => typeof value === 'string' && dateOnly.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const teams = ['生管', '組立', '物料倉', '包材倉', '品管', '廠長'];
  const allowedStages = ['待接手', '處理中', '待驗證', '已結案'];

  function createFixture(day) {
    const suffix = day.replaceAll('-', '');
    const id = (family, index) => `${family}1111111-1111-4111-8111-${suffix}${String(index).padStart(4, '0')}`;
    const order = (index, detail) => ({
      id: id(1, index), productId: id(2, index), pickingId: id(3, index), organizationId: '55555555-5555-4555-8555-555555555555',
      day, kind: 'assembly', ...detail,
    });
    return [
      order(1, { number: 'QA-ORDER-001', sku: 'QA-FLT-A', label: '標準組立', owner: '組立', planned: 100, target: 100,
        due: shiftDay(day, 1), erpStatus: '生產中', writable: true, pickingNumber: 'QA-PICK-001', scenario: 'running' }),
      order(2, { number: 'QA-ORDER-002', sku: 'QA-SKC-B', label: '組立備料', owner: '物料倉', planned: 80, target: 80,
        due: day, erpStatus: '待領料', writable: false, pickingNumber: null, shortage: 'QA-SKC-04 缺 12 件', scenario: 'shortage' }),
      order(3, { number: 'QA-ORDER-003', sku: 'QA-LE-C', label: '完工送檢', owner: '品管', planned: 40, target: 40,
        due: shiftDay(day, 2), erpStatus: '待檢驗', writable: false, pickingNumber: 'QA-PICK-003', scenario: 'quality' }),
    ];
  }

  function supplyFor(order) {
    if(order.scenario==='shortage')return {
      id:order.id.replace(/^1/,'6'),workNumber:'QA-OUT-002',kind:'委外加工',sku:'QA-SKC-04',
      supplier:'QA 測試加工廠',stage:'表面處理中',expected:80,received:68,available:null,
      promised:shiftDay(order.day,-1),needBy:order.day,confirmedAt:null,
      issue:'尚有 12 件未回廠，請採購向供應商確認回廠時間。',
    };
    if(order.scenario==='quality')return {
      id:order.id.replace(/^1/,'6'),workNumber:'QA-OUT-003',kind:'委外加工',sku:order.sku,
      supplier:'QA 測試組立廠',stage:'已回廠，待品檢',expected:40,received:40,available:null,
      promised:order.day,needBy:order.due,confirmedAt:order.day+'T08:30:00+08:00',
      issue:'已回廠 40 件，等候品檢確認可用量。',
    };
    return null;
  }

  let today,tomorrow,orders,tomorrowOrder,originalOrders,preparingDay;
  const seedSource = order => ({ ...order, erpStatus:'生產中', writable:true });

  async function erp(payload) {
    const response = await workstationStorage(new Request('https://erp-pilot.invalid/workstation', {
      method:'POST', body:JSON.stringify(payload),
    }), storage);
    const result = await response.json();
    if(!response.ok) throw new Error(result.error || '合成 ERP 來源無法讀取。');
    return result;
  }

  async function seed(order, quantity) {
    // Reuse the ERP command and report summary, including its real order and batch IDs.
    const source=seedSource(order), actorRole='manager';
    const previous=await erp({kind:'read',source,erpPlanning:true,actorRole});
    const send=command=>erp({kind:'event',source,erpPlanning:true,actorRole,command});
    const command=(type,workUnitId,expectedVersion,extra={})=>({
      type,workUnitId,requestId:crypto.randomUUID(),expectedVersion,occurredAt:new Date().toISOString(),quantityDelta:0,...extra,
    });
    if(!previous.daily?.target){
      await send(command('daily-plan',crypto.randomUUID(),0,{day:order.day,target:order.target,planVersion:0}));
    }
    const batchId=previous.batches[0]?.job.workUnitId||crypto.randomUUID();
    let state=previous.batches[0];
    if(!state) {
      const started=await send(command('start',batchId,0,{requestId:batchId,crewSize:3,workNote:'合成試行首批'}));
      state=started.batches[0];
    }
    if(state.status==='running'&&state.quantity<quantity){
      const reported=await send(command('report',batchId,state.version,{quantityDelta:quantity-state.quantity}));
      state=reported.batches[0];
    }
    if(order.scenario==='quality'&&state.status==='running'){
      const complete=await send(command('finish',batchId,state.version));
      state=complete.batches[0];
    }
    if(order.scenario==='quality'&&state.status==='done'){
      await send(command('handoff',batchId,state.version,{finishEventId:state.finishEventId}));
    }
  }

  async function prepareDay(){
    const day=localDay();
    if(day===today)return;
    if(preparingDay)return preparingDay;
    preparingDay=(async()=>{
      const fixture=createFixture(day);
      const nextDay=shiftDay(day,1);
      const next=createFixture(nextDay)[0];
      const nextOrder={...next,id:next.id.slice(0,-1)+'4',number:'QA-ORDER-004',label:'明日首批',
        planned:120,target:120,erpStatus:'待排程',writable:false,pickingNumber:null,scenario:'next'};
      await seed(fixture[0],60);
      await seed(fixture[2],40);
      today=day;tomorrow=nextDay;orders=fixture;tomorrowOrder=nextOrder;
      originalOrders=new Map([...orders,tomorrowOrder].map(order=>[order.id,order]));
    })();
    try{await preparingDay;}finally{preparingDay=null;}
  }

  function receiptRecord(id){
    const saved = select(`SELECT body FROM ${recordsTable} WHERE id=?`,id)[0];
    return saved ? JSON.parse(saved.body) : null;
  }
  const recentHandovers = day => select(`SELECT body FROM ${recordsTable} WHERE id LIKE 'handover:%' AND day<? ORDER BY id DESC LIMIT 14`,day)
    .map(row=>JSON.parse(row.body));
  const recordsFor = day => select(`SELECT body FROM ${recordsTable} WHERE day=? ORDER BY id`,day)
    .map(row=>JSON.parse(row.body));
  const casesFor = day => select(`SELECT body FROM ${recordsTable} WHERE day<=? ORDER BY id`,day)
    .map(row=>JSON.parse(row.body))
    .filter(row=>row.type==='case'&&(row.day===day||row.status!=='已結案'||(formal&&dayOf(new Date(row.updatedAt))===day)));
  const orderForCase=item=>originalOrders.get(item.orderId)||createFixture(item.day).find(order=>order.id===item.orderId);

  async function readOrder(order) {
    const summary=await erp({kind:'order-summary',source:order,actorRole:'manager'});
    const safety=order.scenario==='shortage'
      ? { key:'missing', label:'缺料待補', request:order.shortage, source:'合成領料資料',
        materials:[{sku:'QA-SKC-04',required:80,issued:68,remaining:12}] }
      : order.scenario==='quality'
        ? { key:'qc', label:'已送檢', request:'已送品管，等待原批次檢驗結果', source:'合成待檢資料' }
        : null;
    const daily=summary.daily.day===order.day?summary.daily:null;
    const batches=summary.hasActivity
      ? (await erp({kind:'read',source:order,erpPlanning:true,actorRole:'manager'})).batches.map(batch=>({
        number:batch.job.batch,status:batch.status,quantity:batch.quantity,
        crew:batch.staffing?.current??null,lastCrew:batch.staffing?.last??null,
        startedAt:batch.timing.startedAt,finishedAt:batch.timing.finishedAt,activeMs:batch.activeMs,
        handoffId:batch.handoff?.eventId??null,handoffQuantity:batch.handoff?.handoffQuantity??null,
      })) : [];
    return { ...order, daily:daily?.target??order.target, done:order.day===today&&summary.hasActivity?daily?.quantity??null:null,
      cumulative:summary.hasActivity?summary.total.quantity:null,
      shiftReports:summary.hasActivity?summary.shiftReports:{},
      activeMs:summary.hasActivity?summary.total.activeMs:null,batches,safety,supply:supplyFor(order),readAt:summary.readAt };
  }

  async function snapshot(day) {
    if(!validDay(day)||![today,tomorrow].includes(day)) problem(404,'此試行版目前開放今天和明天。');
    const active=day===today?orders:[tomorrowOrder];
    const current=await Promise.all(active.map(readOrder));
    const records=recordsFor(day);
    return {
      day, dates:[today,tomorrow], synthetic:true, orders:current,
      cases:(day===today?casesFor(today):[]).sort((a,b)=>a.due.localeCompare(b.due)||a.createdAt.localeCompare(b.createdAt)),
      handover:records.find(record=>record.type==='handover')??null,
      nextOrder:{id:tomorrowOrder.id,number:tomorrowOrder.number,sku:tomorrowOrder.sku,target:tomorrowOrder.target},
      updatedAt:new Date().toISOString(),
    };
  }

  function problem(status,message){ throw Object.assign(new Error(message),{status}); }
  function field(value,max,label,required=true){
    const cleaned=typeof value==='string'?value.trim():'';
    if(cleaned.length>max||required&&!cleaned)problem(422,label+'需填寫，最多 '+max+' 字。');
    return cleaned;
  }

  function save(role,command,source){
    const currentDay=formal?localDay():today;
    const {action,requestId,day,expectedVersion}=command??{};
    const staff=staffActions.includes(action);
    if(staff?!managerPilotStaffRoles.includes(role):!['manager','vic'].includes(role))problem(403,'目前角色無法執行這項操作。');
    if(!uuid.test(requestId||'')||!validDay(day)||day>currentDay||!Number.isSafeInteger(expectedVersion)||expectedVersion<0||
      !['case-create','case-update','handover-save',...staffActions].includes(action)||
      ((staff||action==='case-update')&&!uuid.test(command.id||''))){
      problem(422,'請核對操作、日期和紀錄版本。');
    }
    const fingerprint=JSON.stringify({role,command});
    return storage.transactionSync(()=>{
      const prior=select(`SELECT fingerprint,body FROM ${receiptsTable} WHERE id=?`,requestId)[0];
      if(prior){
        if(prior.fingerprint!==fingerprint&&(formal||role!=='manager'||prior.fingerprint!==JSON.stringify(command))){
          problem(409,'同一送出編號已有不同內容，請重新讀取。');
        }
        return {...JSON.parse(prior.body),duplicate:true};
      }
      const stamp=new Date().toISOString();
      const id=action==='handover-save'?'handover:'+day:action==='case-create'?requestId:command.id;
      const previous=receiptRecord(id);
      if(staff&&(!previous||previous.day!==day||!assignedTo(previous,role)))problem(404,'找不到分配給此部門的異常。');
      if(['case-create','handover-save'].includes(action)&&day!==currentDay)problem(409,'日期已更新，請重新讀取今日工作。');
      if((previous?.version??0)!==expectedVersion)problem(409,'這筆紀錄已更新，請重新讀取後再處理。');
      const next=staff?saveReply(command,previous,stamp,role):action==='handover-save'?saveHandover(day,command,source):saveCase(day,command,previous,stamp,role,source);
      const record={id,day,...next,version:expectedVersion+1,actor:role==='vic'?'Vic':staff?previous.owner:formal?'廠長':'試行廠長',
        updatedAt:stamp,createdAt:previous?.createdAt??stamp};
      run(`INSERT INTO ${recordsTable} (id,day,body) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body`,id,day,JSON.stringify(record));
      const receipt={requestId,record};
      run(`INSERT INTO ${receiptsTable} (id,fingerprint,body) VALUES (?,?,?)`,requestId,fingerprint,JSON.stringify(receipt));
      return receipt;
    });
  }

  function saveCase(day,command,previous,stamp,role,source) {
    if(!uuid.test(command.orderId||''))problem(422,'請核對原工單編號。');
    if(command.action==='case-update'&&(!previous||previous.orderId!==command.orderId||previous.day!==day||previous.status==='已結案')){
      problem(409,'請從尚未結案的原異常重新開啟。');
    }
    const order=formal?(previous?{id:previous.orderId,number:previous.orderNumber}:source?.order):
      previous?orderForCase(previous):originalOrders.get(command.orderId);
    if(!order||order.id!==command.orderId||(!formal&&order.day!==day))problem(404,'找不到對應的原工單。');
    const supplyId=command.supplyId||null;
    const supply=!formal&&supplyId?supplyFor(order):null;
    if((previous&&(previous.supplyId||null)!==supplyId)||(supplyId&&supply?.id!==supplyId)){
      problem(409,'供應鏈工作與原工單不符，請從原紀錄重新開啟。');
    }
    const issue=field(command.issue,240,'問題');
    if((formal?casesFor(localDay()):recordsFor(day)).some(row=>row.id!==previous?.id&&row.orderId===order.id&&row.status!=='已結案'&&
      (supplyId?row.supplyId===supplyId:!row.supplyId&&row.issue===issue))){
      problem(409,'這張工單已有相同的未結案異常，請在原異常更新。');
    }
    const changedOwner=!!previous&&previous.owner!==command.owner;
    const status=!previous||changedOwner?'待接手':command.status;
    if(!(formal||supply?[...teams,'採購']:teams).includes(command.owner)||!validDay(command.due)||command.due<day||!allowedStages.includes(status)){
      problem(422,'請選有效的接手人、期限與處理狀態。');
    }
    const evidence=field(command.evidence,240,'結案證據',status==='已結案');
    const reviewAt=field(command.reviewAt,16,'下一次檢視',false);
    if(reviewAt&&(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(reviewAt)||
      !validDay(reviewAt.slice(0,10))||!Number.isFinite(Date.parse(reviewAt+'+08:00')))){
      problem(422,'請確認下一次檢視的日期與時間。');
    }
    const next=field(command.next,240,'下一步');
    const activity=previous?.activity??[];
    const logEvent=!previous?{type:'交辦',text:next}:
      changedOwner?{type:'改派',text:command.owner+' · '+next}:
      status!==previous.status?{type:status,text:status==='已結案'?evidence:next}:null;
    return {type:'case',orderId:order.id,orderNumber:order.number,issue,
      ...(supply?{supplyId,supplyNumber:supply.workNumber}:{}),
      owner:command.owner,due:command.due,next,reviewAt,status,evidence,
      activity:logEvent?[...activity,{...logEvent,actor:role==='vic'?'Vic':'廠長',at:stamp}]:activity};
  }

  function saveReply(command,previous,stamp,role){
    if(previous.status==='已結案')problem(409,'此異常已結案。');
    const accepted=command.action==='task-accept';
    if(accepted&&previous.status!=='待接手')problem(409,'此異常已有人接手。');
    const text=accepted?'已確認接手':field(command.text,300,'處理結果');
    const evidence=accepted?'':field(command.evidence,240,'處理佐證',false);
    const supplierEta=accepted||previous.owner!=='採購'?null:command.supplierEta||null;
    if(supplierEta&&!validDay(supplierEta))problem(422,'請核對供應商回覆日期。');
    const {id,day,version,actor,updatedAt,createdAt,...details}=previous;
    return {...details,status:accepted?'處理中':'待驗證',activity:[
      ...(previous.activity??[]),{type:accepted?'接手':'回覆結果',text,evidence,actor:role==='vic'?'Vic':previous.owner,at:stamp,
        ...(supplierEta?{supplierEta}:{})},
    ]};
  }

  function saveHandover(day,command,source){
    const open=casesFor(day).filter(row=>row.status!=='已結案');
    const current=open.map(row=>[row.id,row.version]);
    if(JSON.stringify(current)!==JSON.stringify(command.openCases))problem(409,'未結異常剛有更新，請重新核對後再做收班確認。');
    if(formal&&source?.day!==day)problem(409,'日期已更新，請重新讀取。');
    let nextOrder=formal?source.nextOrder:tomorrowOrder;
    let review;
    if(formal&&command.review!==undefined){
      const r=command.review;
      if(!r||typeof r!=='object')problem(422,'請重新核對收班內容。');
      review={inspection:field(r.inspection,240,'已完待檢'),inbound:field(r.inbound,240,'合格待入庫'),
        carry:field(r.carry,240,'未完待續'),receiver:field(r.receiver,40,'接手人'),prep:field(r.prep,240,'首批備料及安排')};
      if(command.nextOrder!=null){
        const first=source.tomorrowOrders.find(o=>o.id===command.nextOrder.id);
        if(!first)problem(409,'選定首批已不在明日排程，請重新讀取。');
        nextOrder={id:first.id,number:first.number,startAt:first.startAt};
      }
    }else if(formal&&receiptRecord('handover:'+day)?.review)problem(409,'已有逐項收班紀錄，請重新載入新版後再更新。');
    if(formal&&JSON.stringify(command.nextOrder??null)!==JSON.stringify(nextOrder??null)){
      problem(409,'明日首批排程已更新，請重新核對。');
    }
    const note=field(command.note,300,'待續或明日首批說明',open.length>0);
    return {type:'handover',note,...(review?{review}:{}),nextOrder:nextOrder?.number??null,...(formal?{nextOrderId:nextOrder?.id??null,nextStartAt:nextOrder?.startAt??null}:{}),
      open:open.map(({id,orderNumber,owner,next,due,reviewAt})=>({id,orderNumber,owner,next,due,reviewAt}))};
  }

  async function handle(request,role){
    try{
      const url=new URL(request.url),path=url.pathname;
      const staff=['/tasks','/task-order','/task-reply'].includes(path);
      if(staff?!managerPilotStaffRoles.includes(role):!['manager','vic'].includes(role)){
        problem(403,'目前角色無法開啟此試行頁面。');
      }
      if(path==='/session'&&request.method==='GET')return Response.json({role,synthetic:true});
      await prepareDay();
      if(path==='/today'&&request.method==='GET'){
        return Response.json(await snapshot(url.searchParams.get('date')||today));
      }
      if(path==='/order'&&request.method==='GET'){
        const id=url.searchParams.get('id');
        const formerCase=casesFor(today).find(item=>item.orderId===id);
        const order=originalOrders.get(id)||(formerCase?orderForCase(formerCase):null);
        if(!order)problem(404,'找不到這張原工單。');
        return Response.json(await readOrder(order));
      }
      if(path==='/tasks'&&request.method==='GET'){
        return Response.json({day:today,synthetic:true,updatedAt:new Date().toISOString(),
          cases:casesFor(today).filter(item=>assignedTo(item,role)).sort((a,b)=>a.due.localeCompare(b.due))});
      }
      if(path==='/task-order'&&request.method==='GET'){
        const item=receiptRecord(url.searchParams.get('id')||'');
        if(!item||!assignedTo(item,role))problem(404,'找不到分配給此部門的工單。');
        const order=orderForCase(item);
        if(!order)problem(404,'找不到這張原工單。');
        return Response.json(role==='purchase'
          ?{id:order.id,number:order.number,sku:order.sku,due:order.due,supply:supplyFor(order)}
          :await readOrder(order));
      }
      if(['/record','/task-reply'].includes(path)&&request.method==='POST'){
        if(!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type')||''))problem(415,'請送出 JSON 操作。');
        const payload=await request.text();
        if(new TextEncoder().encode(payload).length>8192)problem(413,'輸入內容過長。');
        let command;
        try{command=JSON.parse(payload);}catch{problem(400,'無法讀取輸入內容。');}
        if(staffActions.includes(command?.action)!==(path==='/task-reply'))problem(422,'操作與入口不符。');
        return Response.json(save(role,command));
      }
      problem(404,'找不到試行功能。');
    }catch(error){
      if(!error.status)console.error(error.message);
      return Response.json({error:error.status?error.message:'讀取或儲存未確認，請保留表單及送出編號後重試。'},
        {status:error.status||503});
    }
  }

  function handleFormal({path,role,date,caseId,command,source}){
    try{
      const staff=['/tasks','/task-order','/task-reply'].includes(path);
      if(staff?!managerPilotStaffRoles.includes(role):!['manager','vic'].includes(role)){
        problem(403,'目前角色無法使用這個功能。');
      }
      const today=localDay(),tomorrow=shiftDay(today,1);
      const sortCases=rows=>rows.sort((a,b)=>a.due.localeCompare(b.due)||a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));
      // MES already reads the execution snapshot. Do not reload every order and BOM for its open cases.
      if(path==='/cases')return Response.json({day:today,synthetic:false,source:'erp',updatedAt:new Date().toISOString(),
        cases:sortCases(casesFor(today).filter(item=>item.status!=='已結案'))});
      if(path==='/today'){
        const day=date||today;
        if(![today,tomorrow].includes(day))problem(404,'請選擇今天或明天。');
        if(source.day!==today)problem(409,'日期已更新，請重新讀取。');
        return Response.json({day,dates:[today,tomorrow],synthetic:false,source:'erp',updatedAt:source.updatedAt,
          orders:day===today?source.orders:source.tomorrowOrders,
          cases:day===today?sortCases(casesFor(today)):[],
          tomorrowChoices:source.tomorrowOrders.map(({id,number,sku,startAt})=>({id,number,sku,startAt})),
          handover:receiptRecord('handover:'+day),history:day===today?recentHandovers(today):[],nextOrder:source.nextOrder});
      }
      if(path==='/tasks'){
        return Response.json({day:today,synthetic:false,source:'erp',updatedAt:new Date().toISOString(),
          cases:sortCases(casesFor(today).filter(item=>assignedTo(item,role)))});
      }
      if(path==='/task-order'){
        const item=receiptRecord(caseId);
        if(!item||!assignedTo(item,role))problem(404,'找不到分配給此部門的工單。');
        return Response.json({orderId:item.orderId});
      }
      if(['/record','/task-reply'].includes(path)){
        if(!command||staffActions.includes(command.action)!==(path==='/task-reply'))problem(422,'操作與入口不符。');
        return Response.json(save(role,command,source));
      }
      problem(404,'找不到工作站功能。');
    }catch(error){
      if(!error.status)console.error(error.message);
      return Response.json({error:error.status?error.message:'讀取或儲存未確認，請續接原送出。'},{status:error.status||503});
    }
  }

  return {handle,...(formal?{handleFormal}:{})};
}
