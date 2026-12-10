import {workstationStorage} from './erp-workstation-core.mjs';

export function createManagerPilot(storage) {
  const {sql}=storage;
  const select=(query,...values)=>[...sql.exec(query,...values)];
  const run=(query,...values)=>sql.exec(query,...values);
  run('CREATE TABLE IF NOT EXISTS pilot_manager_records (id TEXT PRIMARY KEY, day TEXT NOT NULL, body TEXT NOT NULL)');
  run('CREATE TABLE IF NOT EXISTS pilot_manager_receipts (id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, body TEXT NOT NULL)');

  const dayOf = date => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei' }).format(date);
  const localDay = () => dayOf(new Date());
  const shiftDay = (day, shift) => new Date(Date.parse(day + 'T00:00:00Z') + shift * 86400000).toISOString().slice(0, 10);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
  const validDay = value => typeof value === 'string' && dateOnly.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
  const teams = ['生管', '組立', '物料倉', '包材倉', '品管', '廠長'];
  const allowedStages = ['待接手', '處理中', '已結案'];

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
    const saved = select('SELECT body FROM pilot_manager_records WHERE id=?',id)[0];
    return saved ? JSON.parse(saved.body) : null;
  }
  const recordsFor = day => select('SELECT body FROM pilot_manager_records WHERE day=? ORDER BY id',day)
    .map(row=>JSON.parse(row.body));

  async function readOrder(order) {
    const summary=await erp({kind:'order-summary',source:order,actorRole:'manager'});
    const safety=order.scenario==='shortage'
      ? { key:'missing', label:'缺料待補', request:order.shortage, source:'合成領料資料' }
      : order.scenario==='quality'
        ? { key:'qc', label:'已送檢', request:'已送品管，等待原批次檢驗結果', source:'合成待檢資料' }
        : null;
    const daily=summary.daily.day===order.day?summary.daily:null;
    return { ...order, daily:daily?.target??order.target, done:order.day===today&&summary.hasActivity?daily?.quantity??null:null,
      cumulative:summary.hasActivity?summary.total.quantity:null,
      shiftReports:summary.hasActivity?summary.shiftReports:{},
      activeMs:summary.hasActivity?summary.total.activeMs:null,safety,readAt:summary.readAt };
  }

  async function snapshot(day) {
    if(!validDay(day)||![today,tomorrow].includes(day)) problem(404,'此試行版目前開放今天和明天。');
    const active=day===today?orders:[tomorrowOrder];
    const current=await Promise.all(active.map(readOrder));
    const records=recordsFor(day);
    return {
      day, dates:[today,tomorrow], synthetic:true, orders:current,
      cases:records.filter(record=>record.type==='case').sort((a,b)=>a.due.localeCompare(b.due)||a.createdAt.localeCompare(b.createdAt)),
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

  function save(role,command){
    if(role!=='manager')problem(403,'目前為 Vic 查閱模式。請用廠長模式操作試行紀錄。');
    const {action,requestId,day,expectedVersion}=command??{};
    if(!uuid.test(requestId||'')||!validDay(day)||day!==today||!Number.isSafeInteger(expectedVersion)||expectedVersion<0||
      !['case-create','case-update','handover-save'].includes(action)||(action==='case-update'&&!uuid.test(command.id||''))){
      problem(422,'請核對操作、日期和紀錄版本。');
    }
    const fingerprint=JSON.stringify(command);
    return storage.transactionSync(()=>{
      const prior=select('SELECT fingerprint,body FROM pilot_manager_receipts WHERE id=?',requestId)[0];
      if(prior){
        if(prior.fingerprint!==fingerprint)problem(409,'同一送出編號已有不同內容，請重新讀取。');
        return {...JSON.parse(prior.body),duplicate:true};
      }
      const stamp=new Date().toISOString();
      const id=action==='handover-save'?'handover:'+day:action==='case-create'?requestId:command.id;
      const previous=receiptRecord(id);
      if((previous?.version??0)!==expectedVersion)problem(409,'這筆紀錄已更新，請重新讀取後再處理。');
      const next=action==='handover-save' ? saveHandover(day,command) : saveCase(day,command,previous);
      const record={id,day,...next,version:expectedVersion+1,actor:'試行廠長',updatedAt:stamp,createdAt:previous?.createdAt??stamp};
      run('INSERT INTO pilot_manager_records (id,day,body) VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',id,day,JSON.stringify(record));
      const receipt={requestId,record};
      run('INSERT INTO pilot_manager_receipts (id,fingerprint,body) VALUES (?,?,?)',requestId,fingerprint,JSON.stringify(receipt));
      return receipt;
    });
  }

  function saveCase(day,command,previous) {
    if(!uuid.test(command.orderId||''))problem(422,'請核對原工單編號。');
    const order=originalOrders.get(command.orderId);
    if(!order||order.day!==day)problem(404,'找不到對應的當日原工單。');
    if(command.action==='case-update'&&(!previous||previous.orderId!==order.id||previous.day!==day||previous.status==='已結案')){
      problem(409,'請從尚未結案的原異常重新開啟。');
    }
    const issue=field(command.issue,240,'問題');
    if(recordsFor(day).some(row=>row.id!==previous?.id&&row.orderId===order.id&&row.status!=='已結案'&&row.issue===issue)){
      problem(409,'這張工單已有相同的未結案異常，請在原異常更新。');
    }
    const status=previous?command.status:'待接手';
    if(!teams.includes(command.owner)||!validDay(command.due)||command.due<day||!allowedStages.includes(status)){
      problem(422,'請選有效的接手人、期限與處理狀態。');
    }
    const evidence=field(command.evidence,240,'結案證據',status==='已結案');
    const reviewAt=field(command.reviewAt,16,'下一次檢視',false);
    if(reviewAt&&(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(reviewAt)||
      !validDay(reviewAt.slice(0,10))||!Number.isFinite(Date.parse(reviewAt+'+08:00')))){
      problem(422,'請確認下一次檢視的日期與時間。');
    }
    return {type:'case',orderId:order.id,orderNumber:order.number,issue,
      owner:command.owner,due:command.due,next:field(command.next,240,'下一步'),reviewAt,status,evidence};
  }

  function saveHandover(day,command){
    const open=recordsFor(day).filter(row=>row.type==='case'&&row.status!=='已結案');
    const current=open.map(row=>[row.id,row.version]);
    if(JSON.stringify(current)!==JSON.stringify(command.openCases))problem(409,'未結異常剛有更新，請重新核對後再做收班確認。');
    const note=field(command.note,300,'待續或明日首批說明',open.length>0);
    return {type:'handover',note,nextOrder:tomorrowOrder.number,
      open:open.map(({id,orderNumber,owner,next,due,reviewAt})=>({id,orderNumber,owner,next,due,reviewAt}))};
  }

  async function handle(request,role){
    try{
      const path=new URL(request.url).pathname;
      if(!['manager','vic'].includes(role))problem(403,'此試行工作站只開放廠長與 Vic。');
      if(path==='/session'&&request.method==='GET')return Response.json({role,synthetic:true});
      if(path==='/record'&&request.method==='POST'&&role!=='manager')problem(403,'目前為 Vic 查閱模式。');
      await prepareDay();
      if(path==='/today'&&request.method==='GET'){
        return Response.json(await snapshot(new URL(request.url).searchParams.get('date')||today));
      }
      if(path==='/order'&&request.method==='GET'){
        const order=originalOrders.get(new URL(request.url).searchParams.get('id'));
        if(!order)problem(404,'找不到這張原工單。');
        return Response.json(await readOrder(order));
      }
      if(path==='/record'&&request.method==='POST'){
        if(!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type')||''))problem(415,'請送出 JSON 操作。');
        const payload=await request.text();
        if(new TextEncoder().encode(payload).length>8192)problem(413,'輸入內容過長。');
        let command;
        try{command=JSON.parse(payload);}catch{problem(400,'無法讀取輸入內容。');}
        return Response.json(save(role,command));
      }
      problem(404,'找不到試行功能。');
    }catch(error){
      if(!error.status)console.error(error.message);
      return Response.json({error:error.status?error.message:'讀取或儲存未確認，請保留表單及送出編號後重試。'},
        {status:error.status||503});
    }
  }

  return {handle};
}
