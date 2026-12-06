(() => {
  const roles=['vic','manager','purchase','warehouse','production'];
  const states={unassigned:'待派工',ready:'待開工',running:'組裝中',paused:'已暫停',done:'完工待交接',
    shortClosed:'部分結案',handedOff:'已登記交品管'};
  const actions={dispatch:'確認派工',start:'開工計時',pause:'暫停',resume:'復工計時',report:'回報完成件數',
    finish:'登記完工',handoff:'登記交品管',correct:'更正回報',short_close:'部分結案',reopen:'重新開啟',
    rework_open:'登記返工',rework_done:'回報返工完成'};
  let owner, role, board, detail, activeBatch, busy=false, pending, selected, filter='all', query='', loadSequence=0;
  let syncing=false, syncFailed=false, drawBoard=null;
  let boardSort='due',boardKind='all';
  const orderKinds={assembly:'組立單',domestic:'國內訂單',overseas:'國外訂單',other:'其他訂單'};
  const floor=window.erpWorkstationFloor;
  const key=floor?'erp-floor-pending-v1':'erp-workstation-pending-v1';
  const token=()=>floor?floor.token():TOKEN;
  const activeRole=()=>floor?floor.role():ROLE;
  const operatorView=()=>!!floor||activeRole()==='production';
  const loginId=()=>floor?floor.id():'';
  const host=()=>document.getElementById('erp-workstation');
  const date=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'short',hour12:false});
  function allowed(){return !!token()&&!!(floor||roles.includes(ROLE));}
  function sameSession(){return owner===token()&&role===activeRole()&&allowed();}
  function element(tag,text='',classname=''){
    const node=document.createElement(tag);
    if(text)node.textContent=text;
    if(classname)node.className=classname;
    return node;
  }
  function button(text,fn,className='btn btn-ghost'){
    const node=element('button',text,className);
    node.type='button';node.style.minHeight='48px';node.addEventListener('click',fn);
    return node;
  }
  function field(text,control){
    const label=element('label',text);
    label.style.display='grid';label.style.gap='4px';label.append(control);
    return label;
  }
  function stack(){const row=element('div');row.style.display='flex';row.style.gap='8px';row.style.flexWrap='wrap';return row;}
  function message(text,error=false){
    const node=host()?.querySelector('[data-workstation-message]');
    if(!node)return;
    node.textContent=text;node.className=error?'info-warn':'';
  }
  async function api(path,body){
    const requestToken=token();
    const options={headers:floor?{Authorization:'Bearer '+requestToken,'X-ERP-Role':activeRole()}:erpWorkerHeaders(),signal:AbortSignal.timeout(18000),cache:'no-store'};
    if(body){
      options.method='POST';
      options.headers['Content-Type']='application/json';
      options.body=JSON.stringify(body);
    }
    const suffix=floor?(path.includes('?')?'&':'?')+'view=floor':'';
    const response=await fetch((floor?floor.proxy:PROXY)+'/api/workstation/'+path+suffix,options);
    let data;
    try{data=await response.json();}catch{throw Error('生產回報服務暫時無法確認。');}
    if(floor&&response.status===401)floor.expired(data.error,requestToken);
    return {data,status:response.status,ok:response.ok};
  }
  function initial(){
    if(!allowed())return;
    if(!sameSession()){
      owner=token();role=activeRole();board=detail=selected=activeBatch=null;
      busy=false;filter='all';query='';pending=null;boardKind='all';
      try{
        const stored=JSON.parse(sessionStorage.getItem(key)||'null');
        if(stored?.role===role&&(stored.loginId||'')===loginId()&&stored.command?.orderId)pending=stored.command;
      }catch{}
      if(floor){
        const target=new URL(location.href).searchParams.get('order');
        selected=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target||'')?target.toLowerCase():null;
      }
    }
    render();
    if(!board&&!busy)load(pending?.orderId||selected);
  }
  function editing(){
    return !!host()?.querySelector('form[data-editing]')||!!document.activeElement?.closest('form');
  }
  async function load(id=selected,background=false){
    if(busy||!sameSession())return;
    if(background&&(syncing||pending))return;
    selected=id||null;
    if(floor&&!background){
      const url=new URL(location.href);
      if(selected)url.searchParams.set('order',selected);
      else url.searchParams.delete('order');
      if(url.href!==location.href)history.replaceState(null,'',url);
    }
    if(!selected)detail=null;
    const sequence=++loadSequence;
    if(background)syncing=true;
    else{busy=true;render();message('正在讀取正式 ERP 資料…');}
    try{
      const result=await api(selected?'order?id='+encodeURIComponent(selected):'orders');
      if(sequence!==loadSequence||!sameSession())return;
      if(!result.ok){
        if(background&&result.status===404&&selected){
          detail=null;render();message(result.data.error,true);return;
        }
        throw Error(result.data.error);
      }
      if(background&&syncFailed){syncFailed=false;message('');}
      if(background&&((selected&&editing())||
        JSON.stringify(selected?detail:board)===JSON.stringify(selected?result.data:result.data.orders)))return;
      if(selected){
        detail=result.data;
        if(!detail.batches.some(b=>b.job.workUnitId===activeBatch))activeBatch=detail.batches[0]?.job.workUnitId;
      }else board=result.data.orders;
      if(background&&!selected&&drawBoard)drawBoard();
      else render();
    }catch(error){
      if(sequence===loadSequence&&sameSession()){
        if(!background){
          if(selected)detail=null;else board=null;
          render();
        }
        syncFailed=background;
        message(background?'ERP 暫時無法同步，系統會自動重試。':error.message,true);
      }
    }finally{
      if(background)syncing=false;
      else if(sequence===loadSequence&&sameSession()){
        busy=false;
        host()?.querySelectorAll('[data-workstation-busy]').forEach(node=>{node.disabled=false;});
      }
    }
  }
  if(floor){
    const refresh=()=>{if(document.visibilityState==='visible')load(selected,true);};
    setInterval(refresh,60000);
    document.addEventListener('visibilitychange',refresh);
  }
  function control(text,fn,primary=false){
    const node=button(text,fn,primary?'btn btn-green':'btn btn-ghost');
    node.disabled=busy;
    node.dataset.workstationBusy='';
    return node;
  }
  function time(ms){
    if(!Number.isFinite(ms))return '待核對';
    const minutes=Math.floor(Math.max(0,ms)/60000);
    return Math.floor(minutes/60)+' 小時 '+minutes%60+' 分 '+Math.floor(Math.max(0,ms)/1000)%60+' 秒';
  }
  function stopwatch(batch,active){
    const {timing,pause,runningSince}=batch;
    const start=active?runningSince:pause&&Date.parse(pause.startedAt);
    const elapsed=start?Math.max(0,Date.now()-start):0;
    const total=active?timing.activeMs:timing.pausedMs;
    return total===null?'待核對':time(total+elapsed);
  }
  function render(){
    const main=host();
    if(!main||!sameSession())return;
    drawBoard=null;
    main.replaceChildren();
    main.append(element('h2',selected?'訂單進度':'生管訂單清單'));
    const header=stack();
    if(selected)header.append(control('返回訂單',()=>{activeBatch=null;load(null);}));
    header.append(control('重新讀取',()=>load()));
    if(!floor){
      const link=element('a','開啟現場子系統','btn btn-ghost');
      link.href='/workstation/';link.target='_blank';link.rel='noopener';header.append(link);
    }
    main.append(header);
    const status=element('p');
    status.setAttribute('role','status');status.dataset.workstationMessage='';
    main.append(status);
    if(pending){
      main.append(element('p','上次送出的操作正在等待回執。請先續接原操作。','info-warn'),
        control('續接原回執',()=>submit(pending),true));
    }
    if(selected){
      if(detail?.source.id===selected)renderOrder(main);
    }else if(board)renderBoard(main);
  }
  function renderBoard(main){
    const search=element('input');
    search.type='search';search.placeholder='搜尋單號或料號';search.setAttribute('aria-label','搜尋單號或料號');search.value=query;
    const pick=element('select');
    pick.setAttribute('aria-label','ERP 訂單狀態');
    const filters=[['all','所有未結案狀態'],['待排程','待排程'],['生產中','生產中'],['待檢驗','待檢驗'],['待出貨','待出貨']];
    for(const [value,label] of filters){
      const option=element('option',label);option.value=value;pick.append(option);
    }
    pick.value=filter;
    const kind=element('select');
    kind.setAttribute('aria-label','訂單類型');
    for(const [value,label] of [['all','所有訂單類型'],...Object.entries(orderKinds)]){
      const option=element('option',label);option.value=value;kind.append(option);
    }
    kind.value=boardKind;
    const sort=element('select');
    sort.setAttribute('aria-label','工單排序');
    for(const [value,label] of [['due','交期最早'],['new','最新建立'],['number','單號由小到大'],['quantity','訂購數量最多']]){
      const option=element('option',label);option.value=value;sort.append(option);
    }
    sort.value=boardSort;
    const count=element('p');count.setAttribute('role','status');
    const controls=stack(),list=element('div');
    controls.append(search,kind,pick,sort);main.append(controls,count,list);
    function draw(){
      filter=pick.value;query=search.value;boardSort=sort.value;boardKind=kind.value;
      const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
      const matches=board.filter(order=>(boardKind==='all'||boardKind===(order.kind||'assembly'))&&
        terms.every(term=>[order.number,order.sku].some(value=>String(value||'').toLowerCase().includes(term))));
      const result=matches.filter(order=>filter==='all'||filter===order.erpStatus).sort((a,b)=>{
        const due=(a.due||'9999').localeCompare(b.due||'9999');
        const byNumber=(a.number||'').localeCompare(b.number||'','zh-Hant',{numeric:true});
        if(boardSort==='number')return byNumber;
        if(boardSort==='quantity')return (Number(b.planned)||0)-(Number(a.planned)||0)||due||byNumber;
        if(boardSort==='new')return (b.created||'').localeCompare(a.created||'')||due||byNumber;
        return due||byNumber;
      });
      const counters=filters.slice(1).map(([status,label])=>label+' '+matches.filter(order=>order.erpStatus===status).length);
      count.textContent='顯示 '+result.length+' / '+matches.length+' 筆 · '+counters.join(' · ');
      list.replaceChildren();
      if(!result.length)list.append(element('p',!board.length?'目前沒有未結案訂單。ERP 有新訂單時會自動顯示。':'沒有符合條件的訂單。','empty'));
      for(const order of result){
        const card=element('section','','info-box');
        const progress=order.progress;
        const assembly=!order.kind||order.kind==='assembly';
        const stage=progress?.handedOff>0&&progress.handedOff===order.planned?'已交接':progress?.started?'已開工':'尚未開工';
        card.append(element('strong',order.number||'原單未編號'),
          element('p',(orderKinds[order.kind]||'組立單')+' · '+(order.sku||'料件待核對')+' · ERP '+order.erpStatus+(assembly?' · 現場 '+stage:'')),
          element('p',(assembly?'完成 '+(progress?.quantity||0)+' / ':'訂購 ')+(order.planned??'—')+' 件'+(order.due?' · 交期 '+order.due:'')),
          control(assembly?'開啟組立單':'查看訂單',()=>{if(!pending){activeBatch=null;load(order.id);}},true));
        list.append(card);
      }
    }
    drawBoard=draw;
    search.addEventListener('input',draw);kind.addEventListener('change',draw);pick.addEventListener('change',draw);sort.addEventListener('change',draw);draw();
  }
  function number(max){
    const input=element('input');
    Object.assign(input,{type:'number',inputMode:'numeric',min:'1',max:String(max),step:'1',required:true});
    return input;
  }
  function note(required=false){
    const input=element('textarea');input.rows=2;input.maxLength=160;input.required=required;return input;
  }
  function formAction(main,label,inputs,callback){
    const form=element('form');
    form.style.display='grid';form.style.gap='8px';form.style.maxWidth='520px';
    if(floor)form.addEventListener('input',()=>{form.dataset.editing='';});
    for(const [text,input] of inputs)form.append(field(text,input));
    const submit=control(label,()=>{},true);
    submit.type='submit';form.append(submit);
    form.addEventListener('submit',event=>{event.preventDefault();callback();});
    main.append(form);
    return form;
  }
  function renderOrder(main){
    const {source,batches}=detail;
    if(source.kind&&source.kind!=='assembly'){
      main.append(element('h3',source.number+' · '+(source.sku||'料件待核對')),
        element('p',orderKinds[source.kind]+' · ERP '+source.erpStatus),
        element('p','訂購 '+(source.planned??'—')+' 件 · 交期 '+(source.due||'未填')),
        element('p','此單可用於追蹤訂單進度；有組立作業時，請從對應組立單開工及報工。','info-box'));
      return;
    }
    const allocated=batches.reduce((total,b)=>total+b.job.quantity,0);
    const finished=batches.reduce((total,b)=>total+b.quantity,0);
    main.append(element('h3',source.number+' · '+(source.sku||'料件待核對')),
      element('p','ERP '+source.erpStatus+' · 已回報 '+finished+' / '+(source.planned??'—')+' 件'),
      element('p',source.pickingNumber?'原領料單 '+source.pickingNumber:'原領料尚未確認'));
    if(source.block)main.append(element('p',source.block,'info-warn'));
    if(operatorView()&&source.writable&&!batches.length&&!pending){
      main.append(control(actions.start,()=>begin('start',null,0),true));
    }
    const same=batches.every(batch=>batch.sourceMatches);
    if(batches.length&&!same&&source.writable)main.append(element('p','物料、領料單或訂購數量已變更。請先與生管核對。','info-warn'));
    if(!operatorView()&&source.writable&&same&&!pending&&source.planned>allocated){
      const qty=number(source.planned-allocated);qty.value=String(source.planned-allocated);
      const from=element('input'),to=element('input');from.type=to.type='datetime-local';
      const form=formAction(main,'確認派工',[['本批派工件數',qty]],()=>begin('dispatch',null,0,{
        batchQuantity:Number(qty.value),windowFrom:from.value?from.value+'+08:00':'',windowTo:to.value?to.value+'+08:00':'',
      }));
      const planning=element('details');
      planning.append(element('summary','設定已確認的組裝時段（選填）'),
        field('開始時間（台北）',from),field('結束時間（台北）',to));
      form.insertBefore(planning,form.lastElementChild);
    }
    const tabs=stack();
    batches.forEach(batch=>tabs.append(control('批次 '+batch.job.batch+' · '+states[batch.status]+' · '+batch.quantity+'/'+batch.job.quantity,
      ()=>{activeBatch=batch.job.workUnitId;render();},batch.job.workUnitId===activeBatch)));
    main.append(tabs);
    const batch=batches.find(row=>row.job.workUnitId===activeBatch);
    if(batch)renderBatch(main,batch);
    if(!operatorView()&&finished===source.planned&&batches.length&&batches.every(b=>b.status==='handedOff')&&source.erpStatus==='生產中'){
      main.append(element('p','所有組立批次已登記交接。請在原訂單切換至待檢驗，品檢依 ERP 既有流程執行。','info-box'),
        control('開啟原訂單狀態',()=>{
          const original=orders.find(order=>canonicalPageId(order.id)===canonicalPageId(source.id));
          if(original)openStatusModal(original.id,original.status);
          else {switchTab('orders');showToast('請搜尋 '+source.number+'，從原訂單送待檢驗。','warn');}
        }));
    }
  }
  function renderBatch(main,batch){
    const panel=element('section','','info-box');
    const select=activeBatch;
    const clock=element('p','組裝 '+stopwatch(batch,true)+' ／ 暫停 '+stopwatch(batch,false));
    clock.dataset.clockBatch=select;
    panel.append(element('h4','批次 '+batch.job.batch+' · '+states[batch.status]),
      element('p','已回報 '+batch.quantity+' / '+batch.job.quantity+' 件'),clock);
    if(batch.estimate.remaining>0)panel.append(element('p',batch.estimate.workMs===null?
      '剩餘工時待累積 · 有效樣本 '+batch.estimate.sampleCount+' 筆':
      '剩餘組裝約 '+time(batch.estimate.workMs)+' · 有效樣本 '+batch.estimate.sampleCount+' 筆'),
      element('p',batch.estimate.finishAt?'預估完工 '+date.format(new Date(batch.estimate.finishAt))+' · 依本批已確認時段':
        '完工時間未定 · '+(batch.job.window?'需復工、累積實績或確認後續可用時段':'本批未設定可用組裝時段')));
    if(batch.pause)panel.append(element('p','暫停原因 '+(detail.pauseReasons[batch.pause.reason]||'待核對')+
      (batch.pause.note?' · '+batch.pause.note:'')));
    if(batch.handoff&&!floor)panel.append(element('p','交接回執 '+batch.handoff.eventId+' · '+batch.handoff.handoffQuantity+' 件'));
    if(operatorView()&&batch.status==='done')panel.append(element('p','本批已完工，等待主管確認送檢。','info-box'));
    if(detail.source.writable&&batch.sourceMatches&&!pending)batchActions(panel,batch);
    const history=element('details');
    history.append(element('summary','操作回執 '+batch.events.length+' 筆'));
    const list=element('ol');
    for(const event of [...batch.events].reverse()){
      list.append(element('li',date.format(new Date(event.occurredAt))+' · '+(actions[event.type]||event.type)+
        (event.quantityDelta?' · '+event.quantityDelta+' 件':'')+' · '+
        (event.actorAccess?.label||(floor?(event.actor==='production'?'生管':event.actor):ROLES[event.actor]?.label)||event.actor)));
    }
    history.append(list);panel.append(history);main.append(panel);
  }
  function batchActions(panel,batch){
    const send=(type,qty=0,extra={})=>begin(type,batch,qty,extra);
    if(batch.status==='ready')panel.append(control(actions.start,()=>send('start'),true));
    if(batch.status==='paused')panel.append(control(actions.resume,()=>send('resume'),true));
    if(batch.status==='running'){
      const remaining=batch.job.quantity-batch.quantity;
      if(batch.rework){
        const qty=number(batch.rework.remaining);
        formAction(panel,actions.rework_done,[['本次完成返工件數',qty]],()=>send('rework_done',0,{
          reworkQuantity:Number(qty.value),reworkEventId:batch.rework.eventId,
        }));
      }else if(remaining){
        const qty=number(remaining);
        const form=formAction(panel,actions.report,[['本次完成件數',qty]],()=>send('report',Number(qty.value)));
        const steps=stack();
        for(const amount of [1,5,10]){
          const step=control('＋'+amount,()=>{
            qty.value=String(Math.min(remaining,(Number(qty.value)||0)+amount));
            form.dataset.editing='';
          });
          step.setAttribute('aria-label','本次完成數加 '+amount);steps.append(step);
        }
        form.append(steps);
      }else panel.append(control(actions.finish,()=>{if(confirm('確認本批全數組裝完成？'))send('finish');},true));
      const reason=element('select');
      const placeholder=element('option','請選暫停原因');placeholder.value='';reason.append(placeholder);reason.required=true;
      Object.entries(detail.pauseReasons).forEach(([value,label])=>{
        const opt=element('option',label);opt.value=value;reason.append(opt);
      });
      const text=note();
      reason.addEventListener('change',()=>{text.required=reason.value==='other';});
      formAction(panel,actions.pause,[['原因',reason],['說明',text]],()=>send('pause',0,{pauseReason:reason.value,pauseNote:text.value}));
    }
    if(!operatorView()&&batch.status==='done'){
      const text=note(batch.timing.state==='review');
      formAction(panel,actions.handoff,[['交接備註',text]],()=>send('handoff',0,{finishEventId:batch.finishEventId,reason:text.value}));
    }
    if(!operatorView()&&batch.status==='shortClosed'){
      const reason=note(true);
      formAction(panel,actions.reopen,[['重新開啟原因',reason]],()=>send('reopen',0,{
        reopensEventId:batch.shortClose.eventId,reason:reason.value,
      }));
    }
    if(!operatorView()&&['running','paused'].includes(batch.status)&&batch.quantity>0&&!batch.rework){
      const tools=element('details');tools.append(element('summary','更正／返工'));
      const qty=number(batch.quantity),reason=note(true);
      formAction(tools,actions.rework_open,[['返工件數',qty],['原因',reason]],()=>send('rework_open',0,{
        reworkQuantity:Number(qty.value),reason:reason.value,
      }));
      const reports=batch.events.filter(event=>event.type==='report');
      if(reports.length){
        const target=element('select');
        for(const event of [...reports].reverse()){
          const opt=element('option',date.format(new Date(event.occurredAt))+' 原回報 '+event.quantityDelta+' 件');
          opt.value=event.eventId;target.append(opt);
        }
        const count=number(batch.job.quantity),why=note(true);count.min='0';
        formAction(tools,actions.correct,[['原回報',target],['更正後件數',count],['原因',why]],()=>send('correct',0,{
          correctsEventId:target.value,correctedQuantity:Number(count.value),reason:why.value,
        }));
      }
      if(batch.quantity<batch.job.quantity){
        const partial=note(true);
        formAction(tools,actions.short_close,[['部分結案原因',partial]],()=>send('short_close',0,{reason:partial.value}));
      }
      panel.append(tools);
    }
  }
  function begin(type,batch,quantityDelta,extra){
    if(pending||busy||!sameSession())return;
    const requestId=crypto.randomUUID();
    const command={type,requestId,workUnitId:batch?.job.workUnitId||requestId,orderId:selected,
      expectedVersion:batch?.version||0,occurredAt:new Date().toISOString(),quantityDelta,...extra};
    try{sessionStorage.setItem(key,JSON.stringify({role,loginId:loginId(),command}));}
    catch{message('無法保存這筆操作的續接編號。請允許瀏覽器儲存再重試。',true);return;}
    pending=command;submit(command);
  }
  async function submit(command){
    if(!sameSession()||busy||command!==pending)return;
    const sequence=++loadSequence;
    busy=true;render();message('等待儲存回執…');
    try{
      const result=await api('events',command);
      if(sequence!==loadSequence||!sameSession())return;
      if(result.ok&&result.data.event?.requestId===command.requestId){
        sessionStorage.removeItem(key);pending=null;
        selected=command.orderId;detail=result.data;activeBatch=command.workUnitId;board=null;
        render();message('已確認回執 '+result.data.event.eventId);
      }else if([400,401,403,404,409,413,415].includes(result.status)){
        sessionStorage.removeItem(key);pending=null;
        detail=null;selected=command.orderId;
        render();message((result.data.error||'未接受操作')+' 請重新讀取原單。',true);
      }else throw Error();
    }catch{
      if(sequence===loadSequence&&sameSession())message('結果待確認，請按「續接原回執」。',true);
    }finally{
      if(sequence===loadSequence&&sameSession()){
        busy=false;host()?.querySelectorAll('[data-workstation-busy]').forEach(node=>{node.disabled=false;});
      }
    }
  }
  setInterval(()=>{
    if(!sameSession()||!host())return;
    const clocks=host().querySelectorAll('[data-clock-batch]');
    for(const node of clocks){
      const batch=detail?.batches.find(row=>row.job.workUnitId===node.dataset.clockBatch);
      if(batch)node.textContent='組裝 '+stopwatch(batch,true)+' ／ 暫停 '+stopwatch(batch,false);
    }
  },1000);

  window.erpWorkstation={allowed,initial,reset(){loadSequence++;owner=role=board=detail=selected=activeBatch=pending=null;busy=false;}};
})();
