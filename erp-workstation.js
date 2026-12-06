(() => {
  const roles=['vic','manager','purchase','warehouse'];
  const states={unassigned:'待派工',ready:'待開工',running:'組裝中',paused:'已暫停',done:'完工待交接',
    shortClosed:'部分結案',handedOff:'已登記交品管'};
  const actions={dispatch:'確認派工',start:'開工計時',pause:'暫停',resume:'復工計時',report:'回報完成件數',
    finish:'登記完工',handoff:'登記交品管',correct:'更正回報',short_close:'部分結案',reopen:'重新開啟',
    rework_open:'登記返工',rework_done:'回報返工完成'};
  let owner, role, board, detail, activeBatch, busy=false, pending, selected, filter='all', query='', loadSequence=0;
  let syncing=false, syncFailed=false, drawBoard=null;
  const floor=window.erpWorkstationFloor;
  const key=floor?'erp-floor-pending-v1':'erp-workstation-pending-v1';
  const token=()=>floor?floor.token():TOKEN;
  const activeRole=()=>floor?'floor':ROLE;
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
    const options={headers:floor?{Authorization:'Workstation '+requestToken}:erpWorkerHeaders(),signal:AbortSignal.timeout(18000),cache:'no-store'};
    if(body){
      options.method='POST';
      options.headers['Content-Type']='application/json';
      options.body=JSON.stringify(body);
    }
    const response=await fetch((floor?floor.proxy:PROXY)+'/api/workstation/'+path,options);
    let data;
    try{data=await response.json();}catch{throw Error('生產回報服務暫時無法確認。');}
    if(floor&&response.status===401)floor.expired(data.error,requestToken);
    return {data,status:response.status,ok:response.ok};
  }
  function initial(){
    if(!allowed())return;
    if(!sameSession()){
      owner=token();role=activeRole();board=detail=selected=activeBatch=null;
      busy=false;filter='all';query='';pending=null;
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
    main.append(element('h2',floor&&!selected?'選擇要組裝的工單':'現場生產回報'));
    const header=stack();
    if(selected)header.append(control('返回訂單',()=>{activeBatch=null;load(null);}));
    header.append(control('重新讀取',()=>load()));
    if(!floor){
      const link=element('a','開啟現場子系統','btn btn-ghost');
      link.href='/workstation/';link.target='_blank';link.rel='noopener';header.append(link);
      if(!selected&&['vic','manager'].includes(role))header.append(control('管理現場裝置',()=>showAccess(main)));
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
    pick.setAttribute('aria-label','現場狀態');
    const filters=[['all','全部'],['waiting','待生產'],['active','生產中／待交接']];
    if(!floor)filters.push(['handed','已交接']);
    for(const [value,label] of filters){
      const option=element('option',label);option.value=value;pick.append(option);
    }
    pick.value=filter;
    const controls=stack(),list=element('div');
    controls.append(search,pick);main.append(controls,list);
    const stageOf=order=>order.progress?.handedOff>0&&order.progress.handedOff===order.planned
      ?'handed':order.progress?.started||order.erpStatus==='生產中'?'active':'waiting';
    function draw(){
      filter=pick.value;query=search.value;
      const term=query.trim().toLowerCase();
      const result=board.filter(order=>{
        const stage=stageOf(order);
        return (filter==='all'||filter===stage)&&[order.number,order.sku].some(value=>String(value||'').toLowerCase().includes(term));
      });
      list.replaceChildren();
      if(!result.length)list.append(element('p',floor&&!board.length?'目前沒有待生產或生產中的組立工單。ERP 有新工單時會自動顯示。':'沒有符合條件的組立單。','empty'));
      for(const order of result){
        const card=element('section','','info-box');
        const progress=order.progress;
        const stage={handed:'已交接',active:'生產中／待交接',waiting:'待生產'}[stageOf(order)];
        card.append(element('strong',order.number||'原單未編號'),
          element('p',(order.sku||'料件待核對')+(floor?'':' · ERP '+order.erpStatus)+' · '+stage),
          element('p','完成 '+(progress?.quantity||0)+' / '+(order.planned??'—')+' 件'+(order.due?' · 交期 '+order.due:'')),
          control('開啟組立單',()=>{if(!pending){activeBatch=null;load(order.id);}},true));
        list.append(card);
      }
    }
    drawBoard=draw;
    search.addEventListener('input',draw);pick.addEventListener('change',draw);draw();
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
    const allocated=batches.reduce((total,b)=>total+b.job.quantity,0);
    const finished=batches.reduce((total,b)=>total+b.quantity,0);
    main.append(element('h3',source.number+' · '+(source.sku||'料件待核對')),
      element('p','ERP '+source.erpStatus+' · 已回報 '+finished+' / '+(source.planned??'—')+' 件'),
      element('p',source.pickingNumber?'原領料單 '+source.pickingNumber:'原領料尚未確認'));
    if(source.block)main.append(element('p',source.block,'info-warn'));
    if(floor&&source.writable&&!batches.length&&!pending){
      main.append(control(actions.start,()=>begin('start',null,0),true));
    }
    const same=batches.every(batch=>batch.sourceMatches);
    if(batches.length&&!same&&source.writable)main.append(element('p','物料、領料單或訂購數量已變更。請先與生管核對。','info-warn'));
    if(!floor&&source.writable&&same&&!pending&&source.planned>allocated){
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
    if(!floor&&finished===source.planned&&batches.length&&batches.every(b=>b.status==='handedOff')&&source.erpStatus==='生產中'){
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
    if(floor&&batch.status==='done')panel.append(element('p','本批已完工，等待生管確認送檢。','info-box'));
    if(detail.source.writable&&batch.sourceMatches&&!pending)batchActions(panel,batch);
    const history=element('details');
    history.append(element('summary','操作回執 '+batch.events.length+' 筆'));
    const list=element('ol');
    for(const event of [...batch.events].reverse()){
      list.append(element('li',date.format(new Date(event.occurredAt))+' · '+(actions[event.type]||event.type)+
        (event.quantityDelta?' · '+event.quantityDelta+' 件':'')+' · '+
        (event.actorAccess?.label||(floor?event.actor:ROLES[event.actor]?.label)||event.actor)));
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
    if(!floor&&batch.status==='done'){
      const text=note(batch.timing.state==='review');
      formAction(panel,actions.handoff,[['交接備註',text]],()=>send('handoff',0,{finishEventId:batch.finishEventId,reason:text.value}));
    }
    if(!floor&&batch.status==='shortClosed'){
      const reason=note(true);
      formAction(panel,actions.reopen,[['重新開啟原因',reason]],()=>send('reopen',0,{
        reopensEventId:batch.shortClose.eventId,reason:reason.value,
      }));
    }
    if(!floor&&['running','paused'].includes(batch.status)&&batch.quantity>0&&!batch.rework){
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

  async function showAccess(main){
    let panel=main.querySelector('[data-floor-access]');
    if(panel){panel.remove();return;}
    panel=element('section','','info-box');panel.dataset.floorAccess='';
    main.insertBefore(panel,main.children[2]||null);
    const ownerAtOpen=owner,roleAtOpen=role;
    const stillOpen=()=>panel.isConnected&&owner===ownerAtOpen&&role===roleAtOpen&&sameSession();
    const feedback=element('p','正在讀取裝置…');feedback.setAttribute('role','status');
    const output=element('div'),grants=element('div');
    panel.append(element('h3','現場裝置'),element('p','為每位人員的裝置建立啟用連結。連結可用一次，24 小時內開啟。啟用後可直接進工作站 30 天。'),feedback,output,grants);
    async function refresh(){
      const result=await api('access-codes');
      if(!stillOpen())return;
      if(!result.ok)throw Error(result.data.error);
      grants.replaceChildren();
      feedback.textContent=result.data.grants.length?'裝置與待啟用連結 '+result.data.grants.length+' 筆':'目前沒有有效裝置或待啟用連結。';
      for(const grant of result.data.grants){
        const row=stack();
        row.append(element('span',grant.label+' · '+(grant.state==='pending'?'待啟用':'已啟用')+' · 至 '+date.format(new Date(grant.expires_at))),
          button('停用',async()=>{
            if(!confirm('停用 '+grant.label+' 的裝置登入或啟用連結？'))return;
            try{
              const result=await api('access-codes',{type:'revoke',id:grant.id});
              if(!result.ok)throw Error(result.data.error);
              output.replaceChildren();await refresh();
            }catch(error){if(stillOpen())feedback.textContent=error.message;}
          }));
        grants.append(row);
      }
      return result.data.enabled;
    }
    try{
      if(!await refresh())return;
      const label=element('input');label.required=true;label.maxLength=48;
      const form=formAction(panel,'建立啟用連結',[['現場人員名稱',label]],async()=>{
        if(form.dataset.submitting)return;
        form.dataset.submitting='1';
        output.replaceChildren();
        feedback.textContent='正在建立…';
        try{
          const result=await api('access-codes',{type:'create',id:crypto.randomUUID(),label:label.value});
          if(!stillOpen())return;
          if(!result.ok)throw Error(result.data.error);
          const url=new URL('/workstation/',location.origin);
          url.hash=new URLSearchParams({activate:result.data.invite}).toString();
          const link=element('input');link.readOnly=true;link.value=url.href;
          link.setAttribute('aria-label','一次性裝置啟用連結');
          output.append(link,button('複製啟用連結',async()=>{
            try{await navigator.clipboard.writeText(link.value);feedback.textContent='已複製。請傳給這位人員，用要啟用的裝置開啟。';}
            catch{link.select();feedback.textContent='已選取連結，可手動複製。';}
          }));
          label.value='';
          await refresh();
        }catch(error){if(stillOpen())feedback.textContent=error.message;}
        finally{delete form.dataset.submitting;}
      });
      panel.insertBefore(form,output);
    }catch(error){if(stillOpen())feedback.textContent=error.message;}
  }
  window.erpWorkstation={allowed,initial,reset(){loadSequence++;owner=role=board=detail=selected=activeBatch=pending=null;busy=false;}};
})();
