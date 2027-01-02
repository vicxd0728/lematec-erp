(() => {
  const roles=['vic','manager','purchase','warehouse','production'];
  const states={unassigned:'待派工',ready:'待開工',running:'生產中',paused:'已暫停',review:'超時待確認',done:'完工待交接',
    shortClosed:'部分結案',handedOff:'已登記交品管'};
  const actions={dispatch:'確認派工',start:'開始生產',pause:'暫停',resume:'開始生產',report:'回報完成件數',
    crew_change:'變更工作人數',correct_crew:'更正工作人數',void_session:'整段報工作廢',
    end_session:'結束本次',timeout:'自動停表',confirm_timeout:'確認結束時間與件數',
    void_time:'作廢工時',estimate:'更新估計進度',finish:'登記完工',handoff:'確認送檢',correct:'更正回報',short_close:'部分結案',reopen:'重新開啟',
    rework_open:'登記返工',rework_done:'回報返工完成'};
  let owner, role, board, detail, activeBatch, busy=false, pending, selected, filter='all', query='', loadSequence=0;
  let syncing=false, syncFailed=false, drawBoard=null;
  let queue='production',readAt=null,reportPanelOpen=false;
  const taipeiTime=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
  function appendArrivals(card,order){
    if(order.arrivals===null)card.append(element('p','到料進度待核對','ws-muted'));
    for(const a of order.arrivals||[]){
      const eta=a.eta&&!a.stocked?' · 預計入庫 '+new Date(a.eta).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'}):'';
      card.append(element('p',a.sku+' · '+a.label+eta+(a.late?' · 已逾期':''),a.late?'info-warn':'erp-floor-card-meta'));
    }
  }
  const productionOrder=order=>!order.linkedAssembly&&!order.linkedWork&&!(order.kind!=='assembly'&&order.supply?.length)&&['待排程','生產中'].includes(order.erpStatus)&&
    !(order.erpStatus==='待排程'&&['domestic','overseas'].includes(order.kind)&&/^S-/i.test(order.sku||''));
  const planOf=o=>o.orderWork?.plan||o.floorPlan;
  const issueOrder=order=>order.issueState==='partial'||order.erpStatus==='待領料'||order.erpStatus==='待排程'&&order.issueState==='pending'||
    !!planOf(order)&&['pending','unknown'].includes(order.issueState);
  const queues=[
    ['production','生產序列',productionOrder],
    ['today','今日工作',o=>o.todayWork??(!o.linkedAssembly&&!!(o.daily?.target||o.daily?.quantity||o.daily?.activeMs||o.daily?.pausedMs))],
    ['arrange','未排開工',o=>o.erpStatus==='待排程'&&['issued','partial'].includes(o.issueState)&&!(o.kind!=='assembly'&&o.supply?.length)&&!planOf(o)&&!o.linkedWork&&!o.linkedAssembly],
    ['issue','優先發料',issueOrder],
    ['all','全部未結案',()=>true]
  ];
  let embeddedReadAt='',embeddedLimit=24;
  let embeddedOrderRequest=null,embeddedHistory=false,embeddedReportFocus=null;
  let embeddedStaffing=false;
  let boardSort='due',boardKind='all';
  let railSearch='',railScroll=0;
  const lineOptions=[['line1','產線一'],['line2','產線二'],['line3','產線三']];
  const lineName=id=>lineOptions.find(([value])=>value===id)?.[1]||'產線未記錄';
  const lineList=ids=>(ids||[]).map(lineName).join('、');
  let boardPeriod=null,reportFilter='all',boardSlot='';
  const orderKinds={assembly:'組立單',domestic:'國內訂單',overseas:'國外訂單',other:'其他訂單'};
  const shiftLabels={am:'上午',pm:'下午'};
  const reportStates={working:'進行中',waiting:'待料',paused:'停工／暫停',finished:'已完工',not_started:'尚未開工'};
  const qcStates={pending:'待抽檢',issue:'異常待處置',passed:'通過',resolved:'複驗通過',deferred:'未抽成'};
  const floor=window.erpWorkstationFloor;
  const key=floor?'erp-floor-pending-v1':'erp-workstation-pending-v1';
  const token=()=>floor?floor.token():TOKEN;
  const activeRole=()=>floor?floor.role():ROLE;
  if(floor)globalThis.erpUsage?.start(()=>({token:token(),role:activeRole(),feature:'floor'}));
  const operatorView=()=>!!floor||activeRole()==='production';
  const loginId=()=>floor?floor.id():'';
  let simple=false,restoreRun=null;
  const preference=name=>'erp-floor-'+name+'-'+activeRole();
  function remembered(name){
    try{return JSON.parse(localStorage.getItem(preference(name)));}catch{return null;}
  }
  function remember(name,value){
    try{localStorage.setItem(preference(name),JSON.stringify(value));}catch{}
  }
  function floorModes(root,heading){
    const group=element('div','','ws-modes');
    function apply(){
      root.dataset.mode=simple?'simple':'normal';
      for(const b of group.children)b.setAttribute('aria-pressed',String(b.dataset.mode===root.dataset.mode));
      const title=heading.querySelector('h2');
      if(!selected)title.textContent=simple?'選擇生產訂單':'現場生產';
    }
    for(const [mode,label] of [['simple','簡易版'],['normal','正常版']]){
      const toggle=control(label,()=>{
        if(simple===(mode==='simple')||busy||pending)return;
        simple=mode==='simple';remember('mode',mode);
        if(!selected&&simple){
          queue='production';filter=boardKind=reportFilter='all';boardSort='due';render();return;
        }
        apply();
      });
      toggle.dataset.mode=mode;group.append(toggle);
    }
    heading.append(group);apply();
  }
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
  function message(text,error=false,keepPosition=false){
    const node=host()?.querySelector('[data-workstation-message]');
    if(!node)return;
    node.textContent=text;node.className=error?'info-warn':'';
    if(floor&&selected&&text&&!syncing&&!keepPosition&&node.getBoundingClientRect().bottom<0)node.scrollIntoView({block:'start'});
  }
  async function api(path,body){
    const requestToken=token();
    const options={headers:floor?{Authorization:'Bearer '+requestToken,'X-ERP-Role':activeRole()}:erpWorkerHeaders(),signal:AbortSignal.timeout(18000),cache:'no-store'};
    if(path.startsWith('instructions?')&&['vic','manager'].includes(activeRole())){
      const ticket=sessionStorage.getItem('wi_admin_ticket');
      if(ticket)options.headers['X-WI-Session']=ticket;
    }
    if(body){
      options.method='POST';
      options.headers['Content-Type']='application/json';
      options.body=JSON.stringify(body);
    }
    const suffix=(path.includes('?')?'&':'?')+(floor?'view=floor':'planning=1');
    const response=await fetch((floor?floor.proxy:PROXY)+'/api/workstation/'+path+suffix,options);
    let data;
    try{data=await response.json();}catch{throw Error('生產回報服務暫時無法確認。');}
    if(floor&&response.status===401)floor.expired(data.error,requestToken);
    return {data,status:response.status,ok:response.ok};
  }
  // Keep the draft only in this session's DOM. Do not turn an unsubmitted draft into a receipt.
  let heldDraft=null;
  function holdDraft(reason){
    const root=host(), status=root?.querySelector('[data-workstation-message]');
    if(!status||!detail||!selected||pending||!editing())return false;
    const batch=detail.batches.find(b=>b.job.workUnitId===activeBatch);
    const count=root.querySelector('form.ws-single-count input[type=number]')?.value;
    const enabled=[...root.querySelectorAll('button:enabled,input:enabled,textarea:enabled,select:enabled')];
    enabled.forEach(el=>{el.disabled=true;});
    const held=heldDraft={id:selected,batch,login:loginId(),enabled,status};
    const note=element('span', (reason||'原單暫時無法使用。')+' '+(count?'已保留 '+count+' 件，':'已保留輸入，')+'尚未送出。請先核對原單和批次。');
    const row=stack();
    row.append(button('重新核對原單',()=>load(held.id,true,true)),button('放棄輸入並返回',()=>{
      if(heldDraft!==held||syncing||!sameSession()||!confirm('確定放棄未送出的資料並返回清單？'))return;
      heldDraft=null;detail=null;activeBatch=null;load(null);
    }));
    status.className='info-warn';status.replaceChildren(note,row);
    held.note=note;
    status.scrollIntoView({block:'center'});
    return true;
  }
  function recheckDraft(result){
    const held=heldDraft,old=held.batch,source=result.data?.source;
    const next=result.data?.batches?.find(b=>b.job.workUnitId===old?.job.workUnitId);
    if(!result.ok||held.login!==loginId()||!old||!next||selected!==held.id||source?.id!==held.id||
       !source.writable||source.productId!==detail.source.productId||source.planned!==detail.source.planned||
       source.erpStatus!==detail.source.erpStatus||old.version!==next.version||old.status!==next.status||
       next.quantity!==old.quantity||next.job.quantity!==old.job.quantity){
      held.note.textContent='原單仍無法確認或批次已變更。輸入仍保留，不能送出，請先與生管核對。';
      return;
    }
    held.enabled.forEach(el=>{if(el.isConnected)el.disabled=false;});
    heldDraft=null;
    message('已核對相同原單與批次。請檢查保留的內容後再送出。');
  }
  function initial(){
    if(!allowed())return;
    if(!sameSession()){
      heldDraft=null;owner=token();role=activeRole();board=detail=selected=activeBatch=null;
      queue=role==='warehouse'?'issue':'production';readAt=null;syncFailed=false;boardSort='due';reportPanelOpen=false;
      busy=false;filter='all';query='';pending=null;boardKind='all';boardPeriod=null;reportFilter='all';boardSlot='';
      railSearch='';railScroll=0;
      embeddedReadAt='';embeddedLimit=24;
      embeddedHistory=false;embeddedReportFocus=null;embeddedStaffing=false;
      try{
        const stored=JSON.parse(sessionStorage.getItem(key)||'null');
        if(stored?.role===role&&(stored.loginId||'')===loginId()&&stored.command?.orderId)pending=stored.command;
      }catch{}
      if(floor){
        const target=new URL(location.href).searchParams.get('order');
        selected=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(target||'')?target.toLowerCase():null;
        simple=(remembered('mode')??(['floor','production'].includes(role)?'simple':'normal'))==='simple';
        restoreRun=!selected&&!pending&&simple&&!target?remembered('running'):null;
      }
    }
    if(!floor&&embeddedOrderRequest&&!busy){
      const next=embeddedOrderRequest;embeddedOrderRequest=null;
      if(!pending){
        embeddedHistory=next.history;
        embeddedStaffing=next.staffing===true;
        embeddedReportFocus=next.reportFocus?{...next.reportFocus,orderId:next.id}:null;
        activeBatch=null;load(next.id);return;
      }
    }
    render();
    if(!board&&!busy)load(pending?.orderId||selected);
  }
  function editing(){
    return !!document.querySelector('[data-wi-panel]')||!!host()?.querySelector('form[data-editing]')||!!document.activeElement?.closest('form')||
      !!(floor&&host()?.querySelector('.ws-latest[open],.ws-actions button:active,.ws-actions input:active'));
  }
  function showReadTime(){
    const label=host()?.querySelector('[data-workstation-read]');
    if(!label||!readAt)return;
    label.classList.toggle('ws-read-stale',syncFailed);
    label.textContent='ERP 清單讀取 '+taipeiTime.format(new Date(readAt))+
      (syncFailed?' · 更新失敗':' · 每 20 秒更新');
  }
  function refreshView(){
    if(!floor||!(selected?detail:board)){load();return;}
    refreshFloor(true);
  }
  function updateEmbeddedReadAt(){
    const caption=host()?.querySelector('.erp-floor-read');
    if(caption)caption.textContent=embeddedReadAt?
      '清單讀取 '+taipeiTime.format(new Date(embeddedReadAt))+(syncFailed?' · 資料待更新':' · 每 20 秒更新'):'等待訂單資料';
  }
  function refreshEmbedded(notify=false){
    if(floor||!host()||!sameSession())return;
    if(editing()){
      if(notify)message('有尚未送出的資料。請先送出，或返回清單後重新讀取。');
      return;
    }
    if(pending){
      if(notify)message('請先續接原回執，再重新讀取。',true);
      return;
    }
    return load(selected,!!(selected?detail:board),notify);
  }
  async function load(id=selected,background=false,manual=false){
    if(busy||!sameSession())return;
    if(heldDraft&&(!manual||!background||id!==heldDraft.id||heldDraft.login!==loginId()))return;
    if(background&&syncing)return;
    if(background&&pending){
      if(manual)message('請先續接原回執，再重新讀取。',true);
      return;
    }
    if(floor&&background&&selected&&editing()&&!heldDraft){
      if(manual)message('表單仍在編輯中，已保留輸入。送出後會讀回最新資料。');
      return;
    }
    selected=id||null;
    if(floor&&!background){
      const url=new URL(location.href);
      if(selected)url.searchParams.set('order',selected);
      else{url.searchParams.delete('order');url.searchParams.delete('history');}
      if(url.href!==location.href)history.replaceState(null,'',url);
    }
    if(!selected)detail=null;
    const sequence=++loadSequence;
    if(background){
      syncing=true;
      if(heldDraft)heldDraft.note.textContent='正在核對原單與批次…';
      else if(manual)message('正在更新 ERP 資料…');
    }
    else{busy=true;render();message('正在讀取正式 ERP 資料…');}
    try{
      const history=floor?new URLSearchParams(location.search).get('history')==='1':embeddedHistory;
      const result=await api(selected?'order?id='+encodeURIComponent(selected)+(history?'&history=1':''):'orders');
      if(sequence!==loadSequence||!sameSession())return;
      if(heldDraft){recheckDraft(result);return;}
      if(!result.ok){
        if(background&&result.status===404&&selected){
          if(holdDraft(result.data.error))return;
          detail=null;render();message(result.data.error,true);return;
        }
        throw Error(result.data.error);
      }
      if(floor&&!selected&&Number.isFinite(Date.parse(result.data.readAt))){
        readAt=result.data.readAt;
        showReadTime();
      }
      if(!floor&&!selected&&Number.isFinite(Date.parse(result.data.readAt))){
        embeddedReadAt=result.data.readAt;updateEmbeddedReadAt();
      }
      if(background&&(syncFailed||manual)){
        syncFailed=false;
        showReadTime();updateEmbeddedReadAt();
        message(manual?'已重新讀取 ERP 資料。':'');
      }
      if(background&&((selected&&editing())||
        JSON.stringify(selected?detail:[board,boardPeriod])===JSON.stringify(selected?result.data:[result.data.orders,result.data.reportPeriod||null])))return;
      const periodChanged=!selected&&JSON.stringify(boardPeriod)!==JSON.stringify(result.data.reportPeriod||null);
      if(selected){
        // Rebuild the picker from current ERP data when the active order changed elsewhere.
        if(floor&&background)board=null;
        detail=result.data;
        if(!detail.batches.some(b=>b.job.workUnitId===activeBatch)){
          const focus=embeddedReportFocus?.orderId===detail.source.id?embeddedReportFocus:null;
          const active=focus?detail.batches.find(batch=>batch.checkpointOptions?.some(option=>option.day===focus.day&&option.slots.includes(focus.slot))):
            floor&&((['manager','vic'].includes(activeRole())&&detail.batches.find(b=>b.status==='done'))||
              detail.batches.find(b=>['running','paused','review','ready','done'].includes(b.status)));
          activeBatch=(active||detail.batches[0])?.job.workUnitId;
        }
      }else{
        board=result.data.orders;boardPeriod=result.data.reportPeriod||null;
        if(floor&&restoreRun){
          const last=restoreRun;restoreRun=null;
          const found=board.find(o=>o.id===last.order&&o.erpStatus==='生產中'&&o.progress?.activeLines?.length);
          if(found){
            activeBatch=last.batch;
            queueMicrotask(()=>{if(sameSession()&&!selected&&!pending&&sequence===loadSequence)load(found.id);});
          }else remember('running',null);
        }
      }
      if(background&&!selected&&drawBoard&&!periodChanged)drawBoard();
      else render();
      if(manual)message('已重新讀取 ERP 資料。');
    }catch(error){
      if(sequence===loadSequence&&sameSession()){
        if(heldDraft){heldDraft.note.textContent='核對失敗，已保留輸入。請稍後重新核對原單。';return;}
        if(!background){
          if(selected)detail=null;else board=null;
          render();
        }
        syncFailed=background;
        showReadTime();updateEmbeddedReadAt();
        message(background?(floor?'更新失敗，仍顯示上次讀取內容。可重新整理，系統也會自動重試。':
          '這次讀取失敗，畫面保留上次資料。請按「重新讀取」。'):error.message,true);
      }
    }finally{
      if(background)syncing=false;
      else if(sequence===loadSequence&&sameSession()){
        busy=false;
        host()?.querySelectorAll('[data-workstation-busy]').forEach(node=>{node.disabled=false;});
      }
    }
  }
  async function refreshFloor(manual=false){
    const rail=host()?.querySelector('.ws-rail');
    await load(selected,true,manual);
    if(rail?.isConnected&&!busy)rail.refreshOrders();
  }
  if(floor){
    const refresh=()=>{if(document.visibilityState==='visible')refreshFloor();};
    setInterval(refresh,20000);
    window.addEventListener('online',refresh);
    window.addEventListener('storage',e=>{if(e.key==='erp-work-changed')refresh();});
    document.addEventListener('visibilitychange',refresh);
    const compact=matchMedia('(max-width: 720px)');
    compact.addEventListener('change',()=>{
      const reportPanel=host()?.querySelector('.ws-report-surface');
      if(reportPanel)reportPanel.open=!compact.matches||reportPanelOpen;
    });
    // A rotation may reveal the order picker. Never replace an open form on resize.
    window.addEventListener('resize',()=>host()?.querySelector('.ws-rail')?.readIfEmpty?.());
  }
  if(!floor){
    const refreshList=()=>{if(!document.hidden&&!selected&&board&&host()&&sameSession()&&!editing()&&!(typeof isModalOpen==='function'&&isModalOpen()))refreshEmbedded();};
    setInterval(refreshList,20000);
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
  // Use the selected batch's server intervals. Crew changes never restart this clock.
  const closedDays=new WeakMap();
  function batchClocks(batch,now){
    const {timing,pause,runningSince}=batch;
    const midnight=Math.floor((now+28800000)/86400000)*86400000-28800000;
    const paused=Number.isFinite(timing.pausedMs)?timing.pausedMs+(pause?Math.max(0,now-Date.parse(pause.startedAt)):0):null;
    const running=batch.status==='running';
    if(!Number.isFinite(timing.activeMs)||batch.status==='review'||
       (running&&(!Number.isFinite(runningSince)||now-runningSince>=43200000))){
      return [null,null,paused];
    }
    let day=closedDays.get(timing);
    if(day?.midnight!==midnight){
      let today=0,accounted=0;
      for(const segment of timing.segments||[]){
        if(segment.kind!=='work'||segment.voided)continue;
        const start=Date.parse(segment.startAt),end=Date.parse(segment.endAt);
        if(!Number.isFinite(end-start)||end<start){today=null;break;}
        accounted+=end-start;
        today+=Math.max(0,end-Math.max(start,midnight));
      }
      day={midnight,today:accounted===timing.activeMs?today:null};
      closedDays.set(timing,day);
    }
    const elapsed=running?Math.max(0,now-runningSince):0;
    return [day.today===null?null:day.today+(running?Math.max(0,now-Math.max(runningSince,midnight)):0),
      timing.activeMs+elapsed,paused];
  }
  function compactClock(ms){
    if(!Number.isFinite(ms))return '待核對';
    const seconds=Math.floor(Math.max(0,ms)/1000);
    return [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(part=>String(part).padStart(2,'0')).join(':');
  }
  function mayLeaveWork(){
    return !floor||!host()?.querySelector('form[data-editing]')||
      confirm('本批有未送出的內容。要放棄輸入並切換嗎？按取消可繼續填寫。');
  }
  function floorRail(){
    const rail=element('aside','','ws-rail');
    rail.setAttribute('aria-label','切換生產工單');
    const search=element('input'),list=element('div','','ws-rail-list');
    const status=element('p','','ws-muted');
    status.setAttribute('role','status');
    search.type='search';search.value=railSearch;
    search.placeholder='單號、料號或產線';search.setAttribute('aria-label','快速搜尋生產工單');
    const title=element('div','','ws-rail-title');
    title.append(element('h3','生產工單'),button('全部清單',()=>{if(mayLeaveWork()&&!busy&&!pending){activeBatch=null;load(null);}}));
    rail.append(title,search,status,list);
    let rows=board,reading=false,failed=false,wasVisible,railSignature;
    function draw(){
      if(!rows)return;
      const term=railSearch.trim().toLowerCase();
      const accepts=globalThis.erpSearch?.matcher(term);
      const orders=rows.filter(o=>productionOrder(o)&&o.id&&
        (accepts?accepts(o.number,o.sku,lineList(o.progress?.activeLines)):[o.number,o.sku,lineList(o.progress?.activeLines)].some(v=>String(v||'').toLowerCase().includes(term))))
        .sort((a,b)=>(a.assignment?.rank??1000)-(b.assignment?.rank??1000)||Number(b.erpStatus==='生產中')-Number(a.erpStatus==='生產中')||(a.due||'9999').localeCompare(b.due||'9999'));
      search.dataset.findTotal=orders.length;
      status.textContent=failed?'更新失敗，保留上次清單':'生產中與待排程 · '+orders.length+' 筆';
      const buttons=orders.map(o=>{
        const item=button('',()=>{
          if(!sameSession()||pending||busy||o.id===selected||!mayLeaveWork())return;
          activeBatch=null;load(o.id);window.scrollTo(0,0);
        },'ws-rail-item');
        const progress=o.progress||o.orderWork?.progress;
        const qty=Number.isFinite(progress?.quantity)?progress.quantity+' / ':'需求 ';
        item.append(element('strong',o.sku||'料號待核對'),element('span',o.number||'原單未編號'),
          element('span',o.erpStatus+' · '+qty+(o.planned??'—')+' 件'));
        if(o.id===selected)item.setAttribute('aria-current','true');
        return item;
      });
      // A background read of unchanged orders must not detach a tablet tap target.
      const signature=buttons.map(item=>item.outerHTML).join('')+JSON.stringify(orders.map(o=>o.id));
      if(orders.length&&list.childElementCount===orders.length&&railSignature===signature)return;
      railSignature=signature;
      list.replaceChildren(...buttons);
      if(!orders.length)list.append(element('p',term?'無符合工單，請調整搜尋。':'目前無生產中或待排程工單。'));
      list.scrollTop=railScroll;
    }
    const searchRail=()=>{railSearch=search.value;railScroll=0;draw();};
    if(globalThis.erpSearch)globalThis.erpSearch.bind(search,searchRail);
    else search.oninput=searchRail;
    list.onscroll=()=>{if(rail.isConnected&&rail.offsetWidth)railScroll=list.scrollTop;};
    rail.refreshOrders=async()=>{
      if(reading||!rail.offsetWidth||!sameSession()||pending)return;
      reading=true;
      if(!rows)status.textContent='讀取工單中…';
      try{
        const result=await api('orders');
        if(!rail.isConnected||!sameSession())return;
        if(!result.ok||!Array.isArray(result.data.orders))throw Error();
        board=rows=result.data.orders;failed=false;draw();
      }catch{
        failed=true;
        status.textContent=rows?'更新失敗，保留上次清單':'無法讀取工單，請點下方重試。';
        if(!rows)list.replaceChildren(button('重新讀取清單',rail.refreshOrders));
      }finally{reading=false;}
    };
    rail.readIfEmpty=()=>{
      const visible=!!rail.offsetWidth;
      if(visible&&!wasVisible){
        if(rows)draw();
        if(!rows||wasVisible===false)rail.refreshOrders();
      }
      wasVisible=visible;
    };
    requestAnimationFrame(()=>rail.readIfEmpty());
    return rail;
  }
  function render(){
    let main=host();
    if(!main||!sameSession()||heldDraft)return;
    drawBoard=null;
    main.replaceChildren();
    if(floor&&selected&&!pending&&detail?.source.id===selected&&!new URLSearchParams(location.search).has('history')){
      const split=element('div','','ws-split'),content=element('div','','ws-detail');
      split.append(floorRail(),content);main.append(split);main=content;
    }
    const header=stack();
    if(selected){
      const back=control('返回清單',()=>{if(!mayLeaveWork())return;activeBatch=null;embeddedHistory=false;embeddedReportFocus=null;load(null);});
      if(floor)back.classList.add('ws-heading-back');
      header.append(back);
    }
    header.append(control(floor?'重新整理':'重新讀取',floor?refreshView:()=>refreshEmbedded(true)));
    if(floor){
      const heading=element('div','','ws-heading');
      const title=element('div','','ws-title');
      title.append(element('h2',selected?'現場工單':'現場生產'));
      if(!selected){
        const freshness=element('p',readAt?'':'資料來源 ERP · 每 20 秒更新','ws-muted');
        freshness.dataset.workstationRead='';
        title.append(freshness);
      }
      heading.append(title,header);
      floorModes(host(),heading);
      main.append(heading);
      showReadTime();
    }else{
      const link=element('a','開啟現場子系統','btn btn-ghost');
      link.href='https://floor.lematec-erp.pages.dev/workstation/'+(selected?'?order='+encodeURIComponent(selected):'');
      if(!['vic','manager'].includes(activeRole())){link.target='_blank';link.rel='noopener';}
      header.append(link);
      main.dataset.view=selected?'detail':'queue';
      const hero=element('header','','erp-floor-heading');
      const copy=element('div');
      copy.append(element('h2',selected?'生產工作明細':'現場生產'));
      if(!selected)copy.append(element('p','','erp-floor-read'));
      hero.append(copy,header);main.append(hero);updateEmbeddedReadAt();
    }
    const status=element('p');
    status.setAttribute('role','status');status.dataset.workstationMessage='';
    main.append(status);
    if(pending){
      main.append(element('p','上次送出的操作正在等待回執。請先續接原操作。','info-warn'),
        control('續接原回執',()=>submit(pending),true));
    }
    if(selected){
      if(detail?.source.id===selected){
        renderOrder(main);
        if(!floor&&new URLSearchParams(location.search).get('sourceOrder')===selected){
          const summary=main.querySelector('[data-dispatch-summary]');
          const shortcuts=stack();
          for(const [name,label] of [['daily','今日目標'],['dispatch','派工件數']]){
            const input=main.querySelector('[data-plan-field="'+name+'"]');
            if(!input)continue;
            shortcuts.append(control(label,()=>{
              const details=input.closest('details');
              if(details)details.open=true;
              input.scrollIntoView({block:'center'});
              input.focus({preventScroll:true});
            },name==='dispatch'));
          }
          if(shortcuts.childElementCount)summary?.after(shortcuts);
        }
      }
      if(floor&&!pending&&detail?.source.id===selected){
        floorShortcuts(main);
        const work=main.querySelector('.ws-actions');
        if(work){
          const guide=main.querySelector('[data-wi-order]');
          const positionGuide=()=>{
            if(!guide)return;
            if(simple||work.querySelector('.ws-quick-stop,.ws-stopped-report'))(main.querySelector('.ws-batch')||work).after(guide);
            else main.querySelector('.ws-identity')?.after(guide);
          };
          positionGuide();
          main.querySelector('.ws-modes')?.addEventListener('click',positionGuide);
          const more=element('details','','ws-other');
          more.append(element('summary','其他功能與紀錄'));
          for(const node of main.querySelectorAll('.ws-statistics,.ws-work-plan,.ws-shift-report,.ws-forecast,.ws-history,.ws-time-only')){
            if(!node.contains(work))more.append(node.matches('.ws-work-plan')&&node.parentElement.tagName==='DETAILS'?node.parentElement:node);
          }
          if(more.childElementCount>1){
            more.open=!simple;main.append(more);
            main.querySelector('.ws-modes')?.addEventListener('click',()=>{more.open=!simple||!!more.querySelector('form[data-editing]');});
          }
        }
      }
    }else if(board)renderBoard(main);
  }
  function floorShortcuts(main){
    const work=main.querySelector('.ws-actions');
    if(!work)return;
    const nav=element('nav','','ws-shortcuts');
    nav.setAttribute('aria-label','工單快速定位');
    const batch=detail.batches.find(item=>item.job.workUnitId===activeBatch);
    const source=detail.source;
    nav.append(element('small',(source.number||'原單未編號')+' · '+(source.sku||'料號待核對')+(batch?' · 批次 '+batch.job.batch:'')));
    const jump=(label,target,primary=false)=>{
      if(!target)return;
      nav.append(control(label,()=>{
        if(target.tagName==='DETAILS')target.open=true;
        if(target.closest('.ws-other'))target.closest('.ws-other').open=true;
        target.scrollIntoView({block:'start'});
      },primary));
    };
    jump('原單資訊',main.querySelector('.ws-identity'));
    jump('指導書',main.querySelector('[data-wi-order]'));
    jump(batch?'報工作業':'開工設定',work,true);
    jump('時段回報',main.querySelector('.ws-shift-report'));
    main.append(nav);
  }
  function renderBoard(main){
    const compareOrderNumber=new Intl.Collator('zh-Hant',{numeric:true}).compare;
    const search=element('input');
    search.type='search';search.placeholder='搜尋單號、料號或產線';search.setAttribute('aria-label',search.placeholder);search.value=query;
    const pick=element('select');
    pick.setAttribute('aria-label','ERP 訂單狀態');
    const filters=[['all','所有未結案狀態'],['待領料','待領料'],['待排程','待排程'],['生產中','生產中'],['待檢驗','待檢驗'],['待出貨','待出貨']];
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
    const materialNotice=element('p');
    materialNotice.setAttribute('role','status');
    const controls=floor?element('div','','ws-filters'):stack(),list=element('div','',floor?'ws-list':'erp-floor-list');
    const stageBar=floor?null:element('div','','erp-floor-stages');
    const embeddedTabs=floor?null:stack();
    const toolbar=floor?element('div','','ws-toolbar'):main;
    const queueControls=element('div','','ws-queue');
    for(const [value,label] of queues){
        const tab=control(label,()=>{
          queue=value;
          pick.value=kind.value='all';
          embeddedLimit=24;
          reportFilter='all';
          draw();
        });
        tab.dataset.queue=value;
        (embeddedTabs||queueControls).append(tab);
    }
    if(floor){
      toolbar.append(queueControls);
      const history=control('查歷史留言',()=>{
        const number=search.value.trim()||prompt('輸入完整工單號，含已完成工單')?.trim();
        if(number)window.erpInstructions?.history(number,q=>api('instructions?lookup='+encodeURIComponent(number)+q),sameSession);
      });
      const extra=element('details','','ws-extra');
      controls.append(kind,pick,sort,history);
      extra.append(element('summary','篩選、排序與歷史留言'),controls);
      toolbar.append(search,extra);if(simple){pick.style.minHeight='44px';toolbar.append(pick);}
    }else{
      controls.append(search,kind,sort);controls.classList.add('erp-floor-filters');
      count.classList.add('erp-floor-count');
      embeddedTabs.classList.add('erp-floor-queues');
      main.append(embeddedTabs,stageBar,controls);
    }
    const reportControls=element('div','','ws-reports');
    const reportButtons=stack();
    if(!floor)reportButtons.classList.add('erp-floor-report-filters');
    let selectedPeriod, reportSummary;
    if(boardPeriod){
      selectedPeriod=element('select');
      selectedPeriod.setAttribute('aria-label','查看回報時段');
      if(!floor)selectedPeriod.classList.add('erp-floor-period');
      for(const key of boardPeriod.slot==='pm'?['am','pm']:['am']){
        const opt=element('option',shiftLabels[key]+'回報 · 截止 '+date.format(new Date(boardPeriod.periods[key].due)));
        opt.value=key;selectedPeriod.append(opt);
      }
      selectedPeriod.value=boardSlot&&[...selectedPeriod.options].some(opt=>opt.value===boardSlot)?boardSlot:boardPeriod.slot;
      selectedPeriod.addEventListener('change',()=>{boardSlot=selectedPeriod.value;embeddedLimit=24;draw();});
      if(floor){
        const disclosure=element('details','','ws-report-surface');
        reportSummary=element('summary','回報篩選');
        const compact=matchMedia('(max-width: 720px)');
        disclosure.open=!compact.matches||reportPanelOpen;
        reportSummary.addEventListener('click',()=>{
          if(compact.matches)reportPanelOpen=!disclosure.open;
        });
        reportControls.append(selectedPeriod,reportButtons);
        disclosure.append(reportSummary,reportControls);
        toolbar.append(disclosure);
            }else{
        const reportingPanel=element('details','','erp-floor-report');
        reportSummary=element('summary','時段回報');
        reportingPanel.append(reportSummary,selectedPeriod,reportButtons);main.append(reportingPanel);
      }
    }
    const scope=element('p','','ws-muted');
    if(floor){
      const results=element('div','','ws-count');
      results.append(count,scope);
      const last=remembered('recent');
      const recent=board.find(o=>o.id===last?.order);
      if(recent)main.append(control('最近工作紀錄 · '+recent.number+' · '+recent.sku,()=>{
        if(!pending){activeBatch=last.batch;load(recent.id);}
      }));
      main.append(toolbar,results,materialNotice,list);
    }else main.append(count,scope,materialNotice,list);
    function draw(){
      filter=pick.value;query=search.value;boardSort=sort.value;boardKind=kind.value;
      const terms=query.normalize('NFKC').trim().toLowerCase().split(/\s+/).filter(Boolean);
      const onQueue=queue==='production';
      const sets=new Map(queues.map(([key,,accept])=>[key,board.filter(accept)]));
      const source=sets.get(queue);
      for(const tab of (embeddedTabs||queueControls).children){
        const active=queue===tab.dataset.queue;
        const label=queues.find(([key])=>key===tab.dataset.queue)[1];
        tab.textContent=label+' '+sets.get(tab.dataset.queue).length;
        tab.setAttribute('aria-pressed',String(active));
        if(!floor){tab.classList.toggle('btn-blue',active);tab.classList.toggle('btn-ghost',!active);}
      }
      if(floor){
        const onlyOrderStatus=queue==='arrange'||queue==='issue';
        pick.hidden=onlyOrderStatus;
        controls.classList.toggle('ws-narrow',onlyOrderStatus);
        for(const option of pick.options)option.hidden=onQueue&&!['all','待排程','生產中'].includes(option.value);
        pick.options[0].textContent=onQueue?'待排程及生產中':'所有未結案狀態';
      }
      const matches=source.filter(order=>{
        if(boardKind!=='all'&&boardKind!==(order.kind||'assembly'))return false;
        if(!terms.length)return true;
        const fields=[order.number,order.sku,lineList(order.progress?.activeLines)].map(value=>String(value||'').normalize('NFKC').toLowerCase());
        return terms.every(term=>fields.some(value=>value.includes(term)));
      });
      const materialRows=board.filter(order=>order.erpStatus==='待領料'||order.erpStatus==='待排程'||order.materialCheck?.state==='partial');
      const waiting=materialRows.filter(order=>order.erpStatus==='待領料').length;
      materialNotice.textContent=materialRows.some(order=>!order.materialCheck)
        ? '正式料況待更新。'
        : 'ERP 待領料 '+waiting+' 筆 · 缺料 '+materialRows.filter(order=>order.materialCheck.state==='shortage'||order.materialCheck.state==='partial'&&order.materialCheck.lines.some(l=>l.missing>0)).length+' 筆'+
          ' · 共用不足 '+materialRows.filter(order=>order.materialCheck.stockConflict?.length).length+' 筆（可重疊）';
      materialNotice.textContent+=' · 全部未結 '+board.length+' 筆明細'+(onQueue?' · 生產序列只列待排程及生產中，直接領料與已關聯客戶單除外':queue==='today'?' · 今日工作依目標或報工紀錄列入':'');
      const reporting=order=>order.reporting?.slots?.[selectedPeriod?.value]||order.reporting||{};
      const reportMatches={
        all:()=>true,
        pending:o=>reporting(o).due>reporting(o).confirmed,
        confirmed:o=>reporting(o).due>0&&reporting(o).due===reporting(o).confirmed,
        issue:o=>o.reporting?.qc>0,
      };
      const stages=matches.filter(order=>filter==='all'||filter===order.erpStatus);
      const result=stages.filter(reportMatches[reportFilter]).sort((a,b)=>{
        if(floor&&simple&&onQueue&&boardSort==='due'){
          const diff=Number(!!b.progress?.activeLines?.length)-Number(!!a.progress?.activeLines?.length);
          if(diff)return diff;
        }
        const due=(a.due||'9999').localeCompare(b.due||'9999');
        const byNumber=compareOrderNumber(a.number||'',b.number||'');
        if(queue==='issue')return (planOf(a)?.issueBy||'9999').localeCompare(planOf(b)?.issueBy||'9999')||byNumber;
        if(boardSort==='number')return byNumber;
        if(boardSort==='quantity')return (Number(b.planned)||0)-(Number(a.planned)||0)||due||byNumber;
        if(boardSort==='new')return (b.created||'').localeCompare(a.created||'')||due||byNumber;
        if(queue==='today'||onQueue){
          const priority=o=>o.assignment?.rank??o.daily?.plan?.assignment?.rank??1000;
          if(priority(a)!==priority(b))return priority(a)-priority(b);
        }
        if(onQueue){
          const rank=o=>o.erpStatus==='生產中'?0:planOf(o)?1:2;
          const byPlan=(planOf(a)?.startAt||'').localeCompare(planOf(b)?.startAt||'');
          return rank(a)-rank(b)||byPlan||due||byNumber;
        }
        return due||byNumber;
      });
      search.dataset.findTotal=result.length;
      count.textContent=floor?'顯示 '+result.length+' / '+source.length+' 筆':
        '顯示 '+Math.min(embeddedLimit,result.length)+'／'+result.length+' 筆'+(result.length!==matches.length?' · 搜尋與類型共 '+matches.length+' 筆':'');
      if(stageBar){
        stageBar.hidden=['today','arrange','issue'].includes(queue);
        stageBar.replaceChildren();
        for(const [value,label] of filters){
          if(onQueue&&!['all','待排程','生產中'].includes(value))continue;
          const n=value==='all'?matches.length:matches.filter(order=>order.erpStatus===value).length;
          const tile=control('',()=>{pick.value=value;embeddedLimit=24;draw();stageBar.querySelector('[aria-pressed="true"]')?.focus();});
          tile.setAttribute('aria-pressed',String(filter===value));
          tile.append(element('span',value==='all'?'全部':label),element('strong',String(n)));
          stageBar.append(tile);
        }
      }
      if(scope)scope.textContent={
        production:'待排程與生產中 · 生產中優先，再依開工時間排列',
        today:'今天有目標、預計開工或已記錄工時與進度的執行單',
        arrange:'已領料且尚未設定開工時間的待排程單',
        issue:'依最晚發料時間排列 · 在 ERP 辦理正式領料',
        all:'所有非蝦皮未結案訂單',
      }[queue];
      if(boardPeriod){
        reportButtons.replaceChildren();
        const options=[['all','全部'],['pending','待回報'],['confirmed','已回報'],['issue','抽檢異常']];
        if(reportSummary&&!floor){
          reportSummary.textContent='時段回報 · 待回報 '+stages.filter(reportMatches.pending).length+' · 抽檢異常 '+stages.filter(reportMatches.issue).length;
        }else if(reportSummary){
          const label=options.find(([value])=>value===reportFilter)?.[1];
          reportSummary.textContent='回報篩選 · '+shiftLabels[selectedPeriod.value]+(reportFilter==='all'?'':' · '+label);
        }
        for(const [value,label] of options){
          const hits=stages.filter(reportMatches[value]).length;
          const action=control(label+' '+hits,()=>{reportFilter=value;embeddedLimit=24;draw();},reportFilter===value);
          action.setAttribute('aria-pressed',String(reportFilter===value));
          reportButtons.append(action);
        }
      }
      list.replaceChildren();
      if(floor&&result.length){
        const columns=element('div','','ws-table-head');
        columns.setAttribute('aria-hidden','true');
        for(const label of ['工單／料號','狀態','完成進度','交期','操作'])columns.append(element('span',label));
        list.append(columns);
      }
      if(!result.length)list.append(element('p',queue==='today'&&!source.length?'今天尚無工作紀錄。請切換「生產序列」查看待排程及生產中的訂單。':
        !board.length?'目前沒有未結案訂單。ERP 有新訂單時會自動顯示。':
        !source.length?'目前這個分頁沒有待處理的訂單。':
          '沒有符合條件的訂單。請調整搜尋或篩選。','empty'));
      for(const order of floor?result:result.slice(0,embeddedLimit)){
        if(floor){
          list.append(renderFloorRow(order,reporting(order),selectedPeriod?.value));
          continue;
        }
        const card=element('section','','info-box');
        const progress=order.progress;
        const assembly=!order.kind||order.kind==='assembly',hasWork=assembly||!!progress||!!order.daily?.target;
        const stage=progress?.handedOff>0&&progress.handedOff===order.planned?'已交接':progress?.started?'已開工':progress?.quantity>0?'已有報工':'尚未開工';
        const today=queue==='today'&&order.daily;
        const open=control(today?'開啟工作':assembly?'開啟組立單':'查看生產',()=>{if(!pending){activeBatch=null;embeddedHistory=false;load(order.id);}},hasWork);
        const report=reporting(order);
        card.classList.add('erp-floor-card');
        card.dataset.orderId=order.id;
        const heading=element('div','','erp-floor-card-heading');
        const status=element('span',order.erpStatus,'erp-floor-badge');status.dataset.status=order.erpStatus;
        heading.append(element('strong',order.number||'原單未編號'),status);
        if(progress?.activeLines?.length)heading.append(badge(lineList(progress.activeLines),'active'));
        const cumulative='累計 '+(progress?.quantity??0)+'／'+(order.planned??'—')+' 件';
        const quantity=element('p',hasWork?cumulative:'訂購 '+(order.planned??'—')+' 件','erp-floor-card-quantity');
        card.append(heading,element('p',(orderKinds[order.kind]||'組立單')+' · '+(order.sku||'料件待核對'),'erp-floor-card-meta'),quantity);
        if(hasWork&&Number(order.planned)>0){
          const meter=element('progress');meter.max=order.planned;
          meter.value=progress?.quantity??0;
          meter.setAttribute('aria-label','訂單回報進度');card.append(meter);
        }
        if(today)card.append(element('p',dailyProgress(today)+' · 作業 '+time(today.activeMs),'erp-floor-card-meta'));
        else if(order.daily?.target||order.daily?.quantity||order.daily?.activeMs>0)card.append(element('p',dailyText(order.daily),'erp-floor-card-meta'));
        appendArrivals(card,order);
        if(order.supply?.length)card.append(element('p','分配 · '+order.supply.map(x=>x.number+' × '+x.qty).join('、'),'erp-floor-card-meta'));
        if(order.linkedAssembly)card.append(element('p','組立單 '+order.linkedAssembly.number,'erp-floor-card-meta'));
        appendConflict(card,order);
        if(order.materialCheck?.state==='shortage')card.append(element('p','缺料 '+order.materialCheck.lines.map(item=>item.code+' 缺 '+item.missing).join('、'),'info-warn'));
        else if(['review','issued_pending_sync'].includes(order.materialCheck?.state))card.append(element('p',order.materialCheck.reason,'info-warn'));
        if(progress?.timeReview)card.append(element('p',`超時待確認 ${progress.timeReview} 批`,'info-warn'));
        const plan=order.floorPlan;
        if(plan&&['待領料','待排程','待生產','生產中'].includes(order.erpStatus)&&
          Number.isFinite(Date.parse(plan.startAt))&&Number.isFinite(Date.parse(plan.issueBy))){
          card.append(element('p','預計開工 '+date.format(new Date(plan.startAt))+' · 最晚發料 '+date.format(new Date(plan.issueBy)),'erp-floor-card-meta'));
        }
        if((assembly||['domestic','overseas'].includes(order.kind))&&!order.linkedAssembly&&order.issueState){
          const remaining=order.planned-(progress?.allocated??0);
          const issueLabel=order.issueState==='partial'?'部分已領 · 可先計時，補領後送檢':order.issueState==='unknown'?'領料來源待核對':order.issueState==='pending'?'領料待確認':
            order.hasStandaloneProgress?'已有工作站進展，請先核對件數':
            !Number.isSafeInteger(remaining)||remaining<0||progress&&(!Number.isSafeInteger(progress.allocated)||progress.allocated<0)?'派工件數待核對':
            !progress?.allocated&&order.daily?.target?'已排今日工作':
            remaining>0?(operatorView()?'尚未派工 ':'可派工 ')+remaining+' 件':'已全數派工';
          card.append(element('p',issueLabel,'erp-floor-card-meta'));
        }
        card.append(element('p',(hasWork&&!order.linkedAssembly?stage+' · ':'')+'交期 '+(order.due||'未填'),'erp-floor-card-meta'));
        if(report.due)card.append(element('p',shiftProgressText(report,selectedPeriod?.value),'erp-floor-card-meta'));
        if(order.reporting?.qc)card.append(element('p','抽檢異常 '+order.reporting.qc+' 筆待處置','info-warn'));
        card.append(open);list.append(card);
      }
      if(!floor&&result.length>embeddedLimit){
        const more=control('顯示更多訂單',()=>{
          const firstNew=embeddedLimit;embeddedLimit+=24;draw();list.children[firstNew]?.querySelector('button')?.focus();
        });
        more.classList.add('erp-floor-more');list.append(more);
      }
    }
    drawBoard=draw;
    const refilter=()=>{embeddedLimit=24;draw();};
    if(globalThis.erpSearch)globalThis.erpSearch.bind(search,refilter);
    else search.addEventListener('input',refilter);
    kind.addEventListener('change',refilter);pick.addEventListener('change',refilter);sort.addEventListener('change',refilter);draw();
  }
  function badge(text,tone=''){
    const label=element('span',text,'ws-badge');
    label.dataset.tone=tone;
    return label;
  }
  function shiftProgressText(report,slot){
    const remaining=report.due-report.confirmed;
    return (shiftLabels[slot]||'本時段')+'已回報 '+report.confirmed+'／'+report.due+' 批'+(remaining>0?' · 未報 '+remaining+' 批':'');
  }
  function appendConflict(host,order){
    for(const g of order.materialCheck?.stockConflict||[])host.append(element('p','共用不足 · '+g.code+' 本筆需 '+g.own+' · '+g.count+' 筆合需 '+g.total+'／可用 '+g.available+' · 合計缺 '+g.gap+'，請確認領料順序','info-warn'));
  }
  function renderFloorRow(order,reporting,slot){
    const row=element('article','','ws-row');
    row.dataset.orderId=order.id;
    const assembly=!order.kind||order.kind==='assembly';
    const progress=order.progress||(!assembly?order.orderWork?.progress:null);
    const plan=order.orderWork?.plan;
    if(assembly&&order.erpStatus==='生產中')row.dataset.progress='active';
    const identity=element('div');
    identity.append(element('h3',order.sku||'料號待核對','ws-order-id'),
      element('p',(orderKinds[order.kind]||'組立單')+' · '+(order.number||'原單未編號'),'ws-muted'));
    const state=element('div');
    state.append(badge('ERP '+order.erpStatus,order.erpStatus==='生產中'?'active':''));
    if(progress?.activeLines?.length)state.append(badge(lineList(progress.activeLines),'active'));
    appendArrivals(state,order);appendConflict(state,order);
    if(order.materialCheck?.state==='shortage')state.append(element('p','缺料 '+order.materialCheck.lines.map(item=>item.code+' 缺 '+item.missing).join('、'),'ws-muted'));
    else if(['review','issued_pending_sync'].includes(order.materialCheck?.state))state.append(element('p',order.materialCheck.reason,'ws-muted'));
    if(progress?.timeReview)state.append(badge('超時待確認 '+progress.timeReview+' 批','active'));
    if(assembly){
      const label=progress?.handedOff>0&&progress.handedOff===order.planned?'已登記交接':
        progress?.started?'已開工':progress?.quantity>0?'已有報工':'尚未開工';
      state.append(element('p','現場 '+label,'ws-muted'));
    }
    if(order.assignment)state.append(element('p',assignmentText(order.assignment),'ws-number'));
    if(order.issueState==='partial')state.append(element('p',(order.materialCheck?.reason||'部分已領')+' · 可先計時，補領後送檢','info-warn'));
    else if(plan)state.append(element('p',order.issueState==='issued'?'已排程 · 已確認發料':
      order.issueState==='unknown'?'已排程 · 發料待核對':'已排程 · 優先發料','ws-muted'));
    else if(order.erpStatus==='待排程')state.append(element('p',order.issueState==='issued'?'已領料':'尚未安排 · 原單可查料況','ws-muted'));
    const counts=element('div');
    const known=Number.isFinite(progress?.quantity)||!progress;
    counts.append(element('p',assembly||progress?'累計完成 '+(known?(progress?.quantity??0):'待核對')+' / '+(order.planned??'—')+' 件':
      '訂購 '+(order.planned??'—')+' 件','ws-number'));
    if((assembly||progress)&&known&&Number.isFinite(order.planned)&&order.planned>0){
      const bar=element('progress','','ws-progress');
      bar.max=order.planned;bar.value=progress?.quantity??0;
      bar.setAttribute('aria-label',assembly?'組裝完成件數':'訂單累計完成件數');
      counts.append(bar);
    }
    if(reporting.due)counts.append(element('p',shiftProgressText(reporting,slot),'ws-muted'));
    if(order.reporting?.qc)counts.append(badge('抽檢異常 '+order.reporting.qc+' 筆待處置','alert'));
    const due=element('div');
    const today=boardPeriod?.day;
    if(order.due&&today&&productionOrder(order)){
      const day=order.due.slice(0,10);
      if(day<=today)due.append(badge(day===today?'今天到期':'已逾期',day===today?'due':'alert'));
    }
    due.append(element('p',order.due?'交期 '+order.due.slice(0,10):'交期待確認','ws-muted'));
    if(plan)due.append(element('p',(queue==='issue'?'發料 '+date.format(new Date(plan.issueBy)):
      '開工 '+date.format(new Date(plan.startAt))),'ws-muted'));
    const work=productionOrder(order)&&!(progress?.handedOff>0&&progress.handedOff===order.planned);
    if(work&&progress?.quantity===order.planned&&order.planned>0)state.append(badge('已報足 · 請核對完工送檢','due'));
    const action=queue==='issue'?'查看發料待辦':progress?.timeReview?'補登結束時間':!work?'查看訂單':
      order.erpStatus==='生產中'||progress?.started?'查看／報工':order.issueState==='issued'?'查看工單':plan?'查看排程':'查看料況／排程';
    const actions=queue==='issue'&&activeRole()==='warehouse'?warehouseOrderLinks(order):control(action,
      ()=>{if(!pending){activeBatch=null;load(order.id);}},work);
    row.append(identity,state,counts,due,actions);
    return row;
  }
  function warehouseOrderLinks(order){
    const actions=element('div','','ws-issue-actions');
    const modes=[['order','查看 ERP 原單','btn-ghost']];
    if(['待領料','待排程'].includes(order.erpStatus)&&order.kind!=='shopee')modes.push(['pick','開啟發料','btn-green']);
    for(const [action,label,style] of modes){
      const link=element('a',label,'btn '+style);
      link.href='/?'+new URLSearchParams({order:order.id,action});
      link.target='_blank';link.rel='noopener';
      actions.append(link);
    }
    return actions;
  }
  function number(max){
    const input=element('input');
    Object.assign(input,{type:'number',inputMode:'numeric',min:'1',max:String(max),step:'1',required:true});
    return input;
  }
  function note(required=false){
    const input=element('textarea');input.rows=2;input.maxLength=160;input.required=required;return input;
  }
  function workNote(){
    const field=element('input');
    field.maxLength=240;field.placeholder='例如組裝工序、異常或交班事項';
    return field;
  }
  function crewInput(value){
    const input=number(999);
    input.value=value??'';
    if(floor){input.className='ws-crew';input.placeholder='填人數';}
    return input;
  }
  function crewStepper(text,input){
    const group=element('div','','ws-crew-field');
    const label=field(text,input);
    const adjust=delta=>{
      const step=control(delta>0?'＋':'−',()=>{
        const next=(input.valueAsNumber||0)+delta;
        if(next<1||next>Number(input.max)||!Number.isInteger(next))return;
        input.value=String(next);
        input.dispatchEvent(new Event('input',{bubbles:true}));
      });
      step.setAttribute('aria-label',delta>0?'增加一人':'減少一人');
      return step;
    };
    group.append(adjust(-1),label,adjust(1));
    return group;
  }
  function countSteps(qty,remaining){
    const steps=stack(),history=[];
    steps.classList.add('ws-steps');
    const undo=button('復原',()=>{
      if(!history.length)return;
      change(history.pop());
    });
    undo.setAttribute('aria-label','復原上次加件');
    let stepping=false;
    function change(value){
      stepping=true;
      qty.value=value;
      qty.dispatchEvent(new Event('input',{bubbles:true}));
      stepping=false;
    }
    for(const n of [1,5,10]){
      const step=button('＋'+n,()=>{
        if(qty.validity.badInput||qty.value!==''&&(!Number.isInteger(qty.valueAsNumber)||qty.valueAsNumber<Number(qty.min)))return;
        const value=Number(qty.value);
        if(value>=remaining)return;
        history.push(qty.value);
        change(String(Math.min(remaining,value+n)));
      });
      step.setAttribute('aria-label','本次完成數加 '+n);
      steps.append(step);
    }
    undo.disabled=true;steps.append(undo);
    qty.addEventListener('input',()=>{
      if(!stepping)history.length=0;
      undo.disabled=!history.length;
    });
    return steps;
  }
  function shiftKey(){
    const local=new Date(Date.now()+8*3600000).toISOString();
    return JSON.stringify([activeRole(),loginId(),local.slice(0,10),local.slice(11,13)<'12'?'am':'pm']);
  }
  function startForm(main,batch,type='start'){
    let previous;
    if(floor&&!batch?.productionLine&&batch?.pause?.reason!=='lineChange'){
      try{const saved=JSON.parse(sessionStorage.getItem('erp-last-shift'));
        if(saved?.key===shiftKey()&&lineOptions.some(([line])=>line===saved.line)&&Number.isInteger(saved.crew))previous=saved;
      }catch{}
    }
    const crew=crewInput(batch?.staffing?.last??previous?.crew);
    const inputs=[['本次工作人數',crew]];
    const content=workNote();
    if(type==='start'&&!floor)inputs.push(['本次生產內容（選填）',content]);
    const form=formAction(main,actions[type],inputs,()=>begin(type,batch,0,{
      productionLine:form.elements.productionLine.value,
      crewSize:Number(crew.value),...(type==='start'?{workNote:content.value}:{}),
    }));
    const group=element('fieldset');
    group.style.cssText='border:0;padding:0;margin:0;min-width:0';
    group.append(element('legend',type==='resume'?'本次產線（換線可改選）':'本次產線'));
    const row=element('div');
    row.style.cssText='display:grid;grid-template-columns:repeat('+(floor?lineOptions.length:2)+',minmax(0,1fr));gap:8px;margin-top:5px';
    if(floor)row.className='ws-line-options';
    const draw=()=>{for(const item of row.children){
      const selected=item.firstChild.checked;
      item.style.background=selected?'#006954':'#fff';
      item.style.color=selected?'#fff':'#173842';
      item.style.borderColor=selected?'#00513e':'#82999b';
    }};
    for(const [value,text] of lineOptions){
      const item=element('label'),radio=element('input');
      item.style.cssText='display:flex;align-items:center;justify-content:center;gap:8px;min-height:50px;border:2px solid;border-radius:10px;cursor:pointer;font-size:17px;font-weight:700';
      Object.assign(radio,{type:'radio',name:'productionLine',value,required:true,
        checked:batch?.pause?.reason!=='lineChange'&&(batch?.productionLine||previous?.line)===value});
      radio.oninvalid=()=>{if(radio.validity.valueMissing)radio.setCustomValidity('請選擇本次作業的產線。');};
      radio.style.cssText='width:19px;height:19px;min-height:0;margin:0;padding:0;accent-color:#0e534b;appearance:auto';
      radio.addEventListener('change',()=>{for(const field of row.querySelectorAll('input'))field.setCustomValidity('');draw();});
      item.append(radio,document.createTextNode(text));row.append(item);
    }
    draw();group.append(row);form.prepend(group);
    if(previous)group.append(element('small','已帶入本時段上次設定，開工前請確認產線和人數。','ws-muted'));
    if(floor&&type==='start'){
      const extra=element('details');extra.append(element('summary','填寫生產內容（選填）'),content);form.append(extra);
    }
  }
  function formAction(main,label,inputs,callback){
    const form=element('form');
    form.style.display='grid';form.style.gap='8px';form.style.maxWidth='520px';
    form.addEventListener('input',()=>{form.dataset.editing='';});
    for(const [text,input] of inputs)form.append(input.classList.contains('ws-crew')?crewStepper(text,input):field(text,input));
    const submit=control(label,()=>{},true);
    submit.type='submit';form.append(submit);
    form.addEventListener('submit',event=>{event.preventDefault();callback();});
    main.append(form);
    return form;
  }
  function renderOrderWork(main,source){
    if(!floor||!productionOrder(source))return;
    const work=detail.orderWork;
    const plan=work?.plan;
    const planning=source.planning;
    const mayWrite=['production','manager','vic'].includes(activeRole())&&!pending;
    const panel=element('section','','info-box ws-work-plan');
    panel.append(element('h4',plan?'已安排生產':'安排生產'));
    if(plan){
      panel.append(element('p','開工 '+date.format(new Date(plan.startAt))+' · 最晚發料 '+date.format(new Date(plan.issueBy))),
        element('p',source.writable?'發料已確認，可進行現場作業。':'發料待確認 · 已列入倉管的優先發料清單。','ws-muted'));
    }
    if(activeRole()==='warehouse'&&plan&&!source.writable){
      panel.append(warehouseOrderLinks(source));
    }
    if(planning?.items?.length){
      const shortage=planning.items.some(item=>item.stock<item.need);
      const materials=element('details');
      materials.append(element('summary',shortage?'正式庫存不足 · 查看缺料明細':'正式庫存檢查 · 查看料件明細'));
      const lines=element('ul');
      for(const item of planning.items){
        lines.append(element('li',item.sku+' · 需求 '+item.need/10000+' · 庫存 '+item.stock/10000+
          (item.stock<item.need?' · 缺 '+(item.need-item.stock)/10000:'')));
      }
      materials.append(lines);
      panel.append(materials);
    }else if(!source.writable&&planning?.reason)panel.append(element('p',planning.reason,'info-warn'));
    if(mayWrite&&(source.writable||planning?.items?.every(item=>item.stock>=item.need))){
      const controls=plan?element('details'):panel;
      if(plan){controls.append(element('summary','調整排程'));panel.append(controls);}
      else panel.append(element('p','確認時會重新核對庫存及已排程待發料需求。','ws-muted'));
      const start=element('input'),issueBy=element('input');
      start.type=issueBy.type='datetime-local';start.required=issueBy.required=true;
      const taipeiInput=value=>new Date(Date.parse(value)+8*3600000).toISOString().slice(0,16);
      if(plan){
        start.value=taipeiInput(plan.startAt);issueBy.value=taipeiInput(plan.issueBy);
      }
      formAction(controls,plan?'儲存排程變更':'確認排程',[['預定開工（台灣）',start],['最晚發料（台灣）',issueBy]],()=>
        begin('plan-order',null,0,{expectedVersion:work?.version||0,startAt:start.value+'+08:00',issueBy:issueBy.value+'+08:00'}));
    }
    if(plan&&mayWrite)panel.append(control('取消排程',()=>{
      if(confirm('取消此單的現場排程與優先發料待辦？'))begin('clear-order-plan',null,0,{expectedVersion:work.version});
    }));
    if(source.writable){
      const more=element('details');more.append(element('summary','生管排程與備料'),panel);main.append(more);
    }else main.append(panel);
  }

  function renderCustomerWork(main,source){
    const work=detail.orderWork;
    const linked=source.linkedAssembly||[];
    const shared=detail.linkedAssembly;
    const panel=element('section','','info-box ws-work-plan');
    panel.append(element('h4','訂單生產進展'));
    if(shared){
      const link=element('a',(shared.number||'原組立單')+' · 已回報 '+(detail.linkedQuantity??0)+' / '+source.planned+' 件');
      link.href='/workstation/?order='+encodeURIComponent(shared.id)+'&history=1';
      panel.append(element('p','沿用 ERP 已綁定的原組立單。','ws-muted'),link);
    }else if(linked.length){
      panel.append(element('p','以下顯示關聯組立單各自的生產實績。','ws-muted'));
      for(const child of linked){
        const link=element('a',child.number+' · '+child.sku+' · 已回報 '+(child.progress?.quantity??0)+' / '+child.planned+' 件');
        link.href='/workstation/?order='+encodeURIComponent(child.id)+(child.erpStatus==='已完成'?'&history=1':'');
        const row=element('p');row.append(link);panel.append(row);
      }
    }else if(detail.nativeCustomerWork){
      const total=detail.batches.reduce((quantity,batch)=>quantity+batch.quantity,0);
      const link=element('a','前往 ERP 原單報工','btn btn-ghost');link.href='/';
      panel.append(element('p','ERP 累計完成 '+total+' / '+source.planned+' 件','ws-number'),
        element('p','此單沿用 ERP 的每日工作與報工紀錄。','ws-muted'),link);
    }else{
      const progress=work?.progress;
      if(progress){
        panel.append(element('p','累計完成 '+progress.quantity+' / '+source.planned+' 件','ws-number'),
          element('p',(progress.note?progress.note+' · ':'')+date.format(new Date(progress.updatedAt)),'ws-muted'));
      }
      const mayReport=!pending&&['production','manager','vic'].includes(activeRole())&&
        (source.erpStatus==='生產中'||(work?.plan&&source.writable));
      if(mayReport&&Number.isSafeInteger(source.planned)&&source.planned>0){
        const qty=number(source.planned),content=workNote();
        qty.min='0';qty.value=String(progress?.quantity??0);
        if(!source.writable)panel.append(element('p','原單為生產中，正式發料仍待核對。請回報現場實際進展。','ws-muted'));
        formAction(panel,'更新進展',[['累計完成件數',qty],['進展或異常（選填）',content]],()=>
          begin('record-order-progress',null,0,{expectedVersion:work?.version||0,completedQuantity:Number(qty.value),workNote:content.value}));
      }else if(!progress)panel.append(element('p','目前沒有生產進展紀錄。','ws-muted'));
    }
    main.append(panel);
  }

  function renderProductionDays(main,source,total){
    if(!floor)return;
    const history=detail.productionDays;
    if(!history&&source.linkedAssembly?.length){
      main.append(element('p','各關聯組立單的每日數量與工時，可從下方組立單連結查看。','ws-muted'));
      return;
    }
    const card=element('section','','info-box ws-daily');
    const info=element('div','','ws-daily-heading');
    info.append(element('h4','每日生產進度'));
    const today=history?.days?.[0];
    if(!today){
      card.append(info,element('p','每日進度暫未取得，請重新整理。','ws-muted'));
      main.append(card);
      return;
    }
    info.append(element('p',today.day+' · 台灣時間','ws-muted'));
    const metrics=element('dl','','ws-daily-metrics');
    const addMetric=(label,value)=>{
      const item=element('div');
      item.append(element('dt',label),element('dd',value));
      metrics.append(item);
    };
    const quantity=value=>Number.isFinite(value)?value+' 件':'待核對';
    const finished=history.source==='order-progress'?(detail.orderWork?.progress?.quantity??0):total;
    addMetric(today.quantity<0?'今日數量更正':'今日完成',quantity(today.quantity));
    addMetric('今日目標',today.target===null?'未設定':quantity(today.target));
    addMetric('整單累計',Number.isFinite(finished)&&Number.isFinite(source.planned)?
      finished+'／'+source.planned+' 件':quantity(finished));
    addMetric('整單剩餘',Number.isFinite(finished)&&Number.isFinite(source.planned)?
      quantity(Math.max(0,source.planned-finished)):'待核對');
    card.append(info,metrics);
    const activityLabel=day=>'作業 '+time(day.activeMs)+' · 暫停 '+time(day.pausedMs);
    const receiptsLabel=day=>'上午 '+day.checkpoints.am+' 筆 · 下午 '+day.checkpoints.pm+' 筆';
    if(history.source==='batch-work')card.append(element('p',activityLabel(today)+' ｜ 憑證 '+receiptsLabel(today),'ws-muted'));
    const recent=history.days.slice(1).filter(day=>day.hasRecords);
    const log=element('details');
    log.append(element('summary','前 6 天紀錄 · '+recent.length+' 天'));
    if(!recent.length)log.append(element('p','前 6 天沒有生產紀錄。','ws-muted'));
    for(const day of recent){
      const row=element('div','','ws-daily-row');
      row.append(element('strong',day.day),element('p',(day.quantity<0?'數量更正 ':'完成 ')+quantity(day.quantity)+
        (day.target===null?'':'／目標 '+quantity(day.target))));
      if(history.source==='batch-work')row.append(element('p',activityLabel(day)+' ｜ 憑證 '+receiptsLabel(day),'ws-muted'));
      log.append(row);
    }
    card.append(log);
    main.append(card);
  }

  function renderStaffing(main,source,batches){
    const profile=detail.staffing;
    const panel=element('details','','info-box');
    panel.open=!floor&&embeddedStaffing;
    panel.append(element('summary','人力與交期試算'));
    const unit=value=>value.toLocaleString('zh-TW',{maximumFractionDigits:3});
    const baseline=profile.baseline;
    panel.append(element('p','剩餘 '+profile.remaining+' 件 · 原單交期 '+(source.due?source.due.slice(0,10):'未填'),'ws-muted'),
      element('p',baseline?'採用基準 '+unit(baseline.personMinutes)+' 人分鐘／件':
        '目前使用同料號有效批次的中位數；也可輸入本次試算基準。','ws-muted'),
      element('p',profile.observed===null?'實績累積中 · 0 個有效批次':
        '實績 '+unit(profile.observed)+' 人分鐘／件 · 最近 180 天 '+profile.sampleCount+' 個有效批次','ws-muted'));
    if(profile.sampleCount>0&&profile.sampleCount<5)panel.append(element('p','樣本較少，請把結果當作初估。','ws-muted'));
    if(baseline&&profile.observed!==null){
      const difference=(profile.observed/baseline.personMinutes-1)*100;
      panel.append(element('p','實績工時較基準 '+(difference>0?'多 ':difference<0?'少 ':'相同 · ')+unit(Math.abs(difference))+'%','ws-muted'));
    }
    main.append(panel);
    if(profile.remaining===0||pending)return;
    const crew=crewInput(batches.find(batch=>batch.staffing?.current)?.staffing.current);
    const rate=element('input');Object.assign(rate,{type:'number',inputMode:'decimal',min:'0.001',step:'any',max:'10080'});
    const buffer=number(10080);buffer.min='0';buffer.value='0';
    const output=element('p','','info-box');output.setAttribute('role','status');
    const slotList=element('details');
    slotList.append(element('summary','填寫實際可用組裝時段'));
    slotList.append(element('p','時段請扣掉休息及已安排的工作。跨日可分段加入；未確認領料時，開工時間仍依物料到位而定。','ws-muted'));
    const slots=[];
    const asTaipeiInput=stamp=>new Date(stamp+8*3600000).toISOString().slice(0,16);
    const addSlot=window=>{
      const from=element('input'),to=element('input');from.type=to.type='datetime-local';
      if(window){from.value=asTaipeiInput(window.from);to.value=asTaipeiInput(window.to);slotList.open=true;}
      const row=element('div');
      row.append(field('可用開始（台灣）',from),field('可用結束（台灣）',to));
      slotList.insertBefore(row,add);
      slots.push({from,to});
      add.disabled=slots.length>=14;
    };
    const add=button('加一段組裝時段',()=>addSlot(null));
    slotList.append(add);
    const now=Date.now();
    const available=batches.find(batch=>batch.job.window?.to>now&&batch.sourceMatches&&
      ['ready','running','paused'].includes(batch.status))?.job.window;
    addSlot(available);
    let submitting=false,revision=0;
    const form=formAction(panel,'試算交期',[['預計工作人數',crew],['本次試算基準（人分鐘／件，選填）',rate],
      ['完工後到可出貨的預留分鐘',buffer]],async()=>{
      if(submitting)return;
      if(slots.some(({from,to})=>!!from.value!==!!to.value)){
        output.textContent='請把每段可用時段的開始和結束都填好。';return;
      }
      const windows=slots.filter(({from})=>from.value).map(({from,to})=>({from:from.value+'+08:00',to:to.value+'+08:00'}));
      const submitButton=form.querySelector('[type="submit"]');
      const inputsRevision=revision;
      submitting=true;submitButton.disabled=true;
      output.textContent='正在以原單數量及交期試算…';
      try{
        const result=await api('events',{type:'staffing-forecast',orderId:source.id,crewSize:Number(crew.value),
          windows,postMinutes:Number(buffer.value),scenarioRate:rate.value?Number(rate.value):null});
        if(inputsRevision!==revision)return;
        if(!result.ok)throw Error(result.data.error||'試算暫時無法完成。');
        const estimate=result.data.forecast;
        if(!estimate.rate){output.textContent=estimate.remaining?'這個料號尚無有效基準，請填入本次每件人分鐘。':'原單已無剩餘生產件數。';return;}
        const usedRate={scenario:'本次輸入',baseline:'採用基準',observed:'歷史實績'}[estimate.rateSource];
        const work='約需組裝 '+time(estimate.workMinutes*60000)+' · '+usedRate+' '+unit(estimate.rate)+' 人分鐘／件';
        if(!estimate.finishAt){
          output.textContent=!windows.length?work+'。填寫可用時段後可核算完成時間。':
            work+'。已填時段尚差 '+time(estimate.missingMinutes*60000)+
              (estimate.insufficientByDue?'，依已填時段無法趕上交期。':'。');
          return;
        }
        const assembly='預估完工 '+date.format(new Date(estimate.finishAt));
        const shipping='預估可出貨 '+date.format(new Date(estimate.deliveryAt));
        const due=estimate.late===null?'原單尚未填交期':estimate.late?'依試算晚於交期':
          estimate.dueDateOnly?'依試算可趕上交期日，請核對當日出貨截止':'依試算可趕上交期';
        output.textContent=[work,assembly,shipping,due].join(' · ');
      }catch(error){if(inputsRevision===revision)output.textContent=error.message;}
      finally{submitting=false;submitButton.disabled=false;}
    });
    form.insertBefore(slotList,form.lastElementChild);
    form.addEventListener('input',()=>{
      revision++;
      output.textContent='條件已變更，請重新試算。';
    });
    panel.append(output);
    if(['vic','manager'].includes(activeRole())&&!profile.linked){
      const settings=element('details');
      settings.append(element('summary','調整此料號的工時基準'));
      const minutes=rate.cloneNode(false);
      minutes.required=true;minutes.value=baseline?.personMinutes??'';
      const reason=note(true);
      formAction(settings,'儲存工時基準',[['每件人分鐘',minutes],['調整原因',reason]],()=>begin('staffing-baseline',null,0,{
        personMinutes:Number(minutes.value),reason:reason.value,expectedVersion:baseline?.version??0,
      }));
      if(baseline)settings.append(element('p','上次調整 '+date.format(new Date(baseline.updatedAt))+' · '+baseline.reason,'ws-muted'));
      panel.append(settings);
    }
  }

  function renderOrder(main){
    const {source,batches}=detail;
    const instructions=()=>{
      if(!detail.linkedAssembly&&!source.linkedAssembly?.length&&source.kind!=='other'&&['待領料','待排程','生產中','待檢驗','待出貨','已完成'].includes(source.erpStatus)){
        const batch=activeBatch;
        const call=(query='',body)=>api('instructions?id='+encodeURIComponent(source.id)+(batch?'&batch='+encodeURIComponent(batch):'')+query,body);
        const valid=()=>sameSession()&&selected===source.id&&detail?.source?.productId===source.productId&&activeBatch===batch;
        if(source.erpStatus==='已完成')main.append(control('查看指導書留言與回覆',()=>window.erpInstructions?.history(source.number,call,valid)));
        else window.erpInstructions?.attach(main,source,call,valid,[token(),activeRole(),loginId(),batch]);
      }
    };
    if(source.kind&&source.kind!=='assembly'&&!source.customerProduction){
      main.append(element('h3',source.number+' · '+(source.sku||'料件待核對')),
        element('p',orderKinds[source.kind]+' · ERP '+source.erpStatus),
        element('p','訂購 '+(source.planned??'—')+' 件 · 交期 '+(source.due||'未填')));
      appendArrivals(main,source);
      instructions();
      if(floor){
        renderProductionDays(main,source,detail.linkedQuantity??batches.reduce((total,batch)=>total+batch.quantity,0));
        renderOrderWork(main,source);
        if(productionOrder(source))renderCustomerWork(main,source);
      }else main.append(element('p','此單可用於追蹤訂單進度；有組立作業時，請從對應組立單開工及報工。','info-box'));
      return;
    }
    const allocated=batches.reduce((total,b)=>total+b.job.quantity,0);
    const finished=detail.linkedQuantity??(batches.length?batches.reduce((total,b)=>total+b.quantity,0):detail.openingQuantity??0);
    const identity=floor?element('section','','ws-identity'):main;
    if(floor){
      const title=element('h3','','ws-order-title');
      for(const [label,value] of [['訂單',source.number||'待核對'],['料號',source.sku||'料件待核對']]){
        const item=element('span');
        item.append(element('small',label),document.createTextNode(value));
        title.append(item);
      }
      identity.append(title);
    }else identity.append(element('h3',source.number+' · '+(source.sku||'料件待核對')));
    appendArrivals(identity,source);
    const orderMeta=floor?element('div','','ws-identity-meta'):identity;
    const quantitySummary=' · 累計 '+finished+'／'+(source.planned??'—')+' 件'+
      (Number.isFinite(source.planned)?' · 剩 '+Math.max(0,source.planned-finished)+' 件':'');
    orderMeta.append(element('p','ERP '+source.erpStatus+quantitySummary));
    if(floor&&Number.isFinite(finished)&&finished>=0&&Number.isFinite(source.planned)&&source.planned>0){
      const meter=element('progress','','hud-progress');
      meter.max=source.planned;meter.value=Math.min(source.planned,finished);
      meter.setAttribute('aria-label','原單累計完成件數');
      meter.setAttribute('aria-valuetext',finished+' / '+source.planned+' 件');
      identity.append(meter);
    }
    if(!floor&&!detail.linkedAssembly&&Number.isFinite(source.planned)){
      const remaining=source.planned-allocated;
      const summary=element('p','已派工 '+allocated+'／'+source.planned+' 件 · '+
        (remaining>=0?'尚未派工 '+remaining+' 件':'已派工超出原單 '+Math.abs(remaining)+' 件'),'ws-muted');
      summary.dataset.dispatchSummary='';
      orderMeta.append(summary);
    }
    if(source.pickingNumber||(['待領料','待排程','生產中'].includes(source.erpStatus)&&!source.writable&&!detail.linkedAssembly))
      orderMeta.append(element('p',source.pickingNumber?'原領料單 '+source.pickingNumber:'原領料尚未確認','ws-muted'));
    if(source.partial)orderMeta.append(element('p','部分已領 · 實領最多可組 '+source.capacity+' 件。可先計時，未成件可填估計進度，補齊再送檢。','info-warn'));
    if((!floor||source.partial)&&source.pickingItems?.length){
      const picking=element('details','','order-work-hint');
      picking.append(element('summary','領料明細（'+source.pickingItems.length+' 項）'));
      const list=element('ul');
      for(const item of source.pickingItems){
        list.append(element('li',(item.name||'料件')+' · 實領 '+(item.picked??'待核對')+'／需求 '+(item.required??'待核對')));
      }
      picking.append(list);orderMeta.append(picking);
    }
    if(floor){
      identity.append(orderMeta);
      main.append(identity);
    }
    if(source.erpStatus==='待檢驗')main.append(element('p','已送檢，等待品管判定。','info-box'));
    else if(source.block)main.append(element('p',source.block,'info-warn'));
    instructions();
    const extras=floor?element('div'):main;
    if(floor)main.append(extras);
    if(detail.staffing)renderStaffing(extras,source,batches);
    renderProductionDays(extras,source,finished);
    if(floor&&source.kind!=='assembly'&&(source.linkedAssembly?.length||detail.linkedAssembly)){
      const linked=detail.linkedAssembly?[detail.linkedAssembly]:source.linkedAssembly;
      main.append(element('p','本單沿用原組立單的生產與領料紀錄。','info-box'));
      for(const child of linked){
        const link=element('a','開啟原組立單 '+child.number);
        link.href='/workstation/?order='+encodeURIComponent(child.id);
        main.append(link);
      }
      return;
    }
    if(detail.daily?.plan?.assignment)main.append(element('p',assignmentText(detail.daily.plan.assignment),'info-box'));
    if(!floor&&detail.daily){
      main.append(element('p',dailyText(detail.daily),'info-box'));
      if(detail.linkedAssembly){
        const link=detail.linkedAssembly;
        main.append(element('p','共用組立單 '+link.number+' 的生產紀錄。','info-box'),
          control('查看原組立單',()=>{
            if(embeddedReportFocus?.orderId===source.id)embeddedReportFocus.orderId=link.id;
            activeBatch=null;embeddedHistory=true;load(link.id);
          },true));
        return;
      }
      if(!pending&&['待排程','生產中'].includes(source.erpStatus))renderDailyPlan(main,source,batches,finished);
    }
    if(source.writable&&!batches.length&&!pending){
      const start=floor?element('section','','ws-actions'):main;
      if(floor)main.append(start);
      startForm(start,null);
    }
    if(!batches.length)renderOrderWork(main,source);
    const same=batches.every(batch=>batch.sourceMatches);
    if(batches.length&&!same&&source.writable)main.append(element('p','物料、領料單或訂購數量已變更。請先與生管核對。','info-warn'));
    if(!operatorView()&&source.writable&&same&&!pending&&source.planned>allocated&&(batches.length||!detail.daily?.target)){
      const qty=number(source.planned-allocated);qty.value=String(source.planned-allocated);
      qty.dataset.planField='dispatch';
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
      ()=>{if(activeBatch===batch.job.workUnitId||!mayLeaveWork())return;activeBatch=batch.job.workUnitId;render();},batch.job.workUnitId===activeBatch)));
    if(!floor||batches.length>1){
      if(floor)tabs.classList.add('ws-batch-tabs');
      main.append(tabs);
    }
    const batch=batches.find(row=>row.job.workUnitId===activeBatch);
    if(batch)renderBatch(main,batch);
    if(batches.length)renderOrderWork(main,source);
    if(floor&&source.writable){
      const stats=element('details','','ws-statistics');
      stats.append(element('summary',detail.staffing?'每日進度與人力試算':'每日生產進度'),extras);
      main.append(stats);
    }else if(floor)main.append(extras);
    if(!source.customerProduction&&!operatorView()&&finished===source.planned&&batches.length&&batches.every(b=>b.status==='handedOff')&&source.erpStatus==='生產中'){
      main.append(element('p','所有組立批次已登記交接。請在原訂單切換至待檢驗，品檢依 ERP 既有流程執行。','info-box'),
        control('開啟原訂單狀態',()=>{
          const original=orders.find(order=>canonicalPageId(order.id)===canonicalPageId(source.id));
          if(original)openStatusModal(original.id,original.status);
          else {switchTab('orders');showToast('請搜尋 '+source.number+'，從原訂單送待檢驗。','warn');}
        }));
    }
  }
  function assignmentText(a){
    return '順位 '+a.rank+' · '+lineName(a.line)+' · '+a.lead+' · 預計 '+a.crew+' 人';
  }
  function estimateInput(){
    const box=element('input');
    Object.assign(box,{type:'text',inputMode:'numeric',pattern:'[0-9]{1,2}|100',maxLength:3,
      placeholder:'0–100，可留空',title:'請填 0 到 100 的整數'});
    box.dataset.estimate='';return box;
  }
  function estimateField(form,input){
    const block=element('div');block.style.gridColumn='1/-1';
    block.append(field('本批累計進度 %（估計）',input));
    const picks=stack();
    for(const n of [25,50,75,100])picks.append(control(n+'%',()=>{
      input.value=String(n);input.dispatchEvent(new Event('input',{bubbles:true}));
    }));
    block.append(picks,element('small','只記估計，100% 也不會增加件數或送檢。','ws-muted'));
    form.insertBefore(block,form.querySelector('button[type=submit]'));
  }
  function dailyProgress(daily){
    return '今日完成 '+daily.quantity+(daily.target===null?' 件':'／'+daily.target+' 件');
  }
  function dailyText(daily){
    return dailyProgress(daily)+' · 作業 '+time(daily.activeMs)+' · 暫停 '+time(daily.pausedMs);
  }
  function renderDailyPlan(main,source,batches,finished){
    const daily=detail.daily;
    const cap=Math.max(0,daily.quantity)+Math.max(0,source.planned-finished);
    if(!(cap>0)||!source.productId)return;
    const section=element('details','','info-box');
    section.open=daily.target===null&&!batches.length||(!floor&&new URLSearchParams(location.search).get('sourceOrder')===source.id);
    section.append(element('summary',daily.target===null?'安排今日工作':'調整今日目標'));
    const qty=number(cap);qty.min=String(Math.max(1,daily.quantity));qty.value=String(daily.target??cap);
    qty.dataset.planField='daily';
    if(daily.plan?.assignment)section.append(element('p',assignmentText(daily.plan.assignment),'ws-muted'));
    const inputs=[['今日目標件數',qty]];
    let ready;
    if(source.customerProduction){
      ready=element('input');ready.type='checkbox';ready.required=true;ready.checked=daily.plan?.materialsReady===true;
      inputs.push(['確認這張原單獨立安排生產，且物料已備妥',ready]);
    }
    formAction(section,'儲存今日目標',inputs,()=>begin('daily-plan',null,0,{day:daily.day,target:Number(qty.value),
      planVersion:daily.plan?.version??0,...(ready?{materialsReady:ready.checked}:{})}));
    main.append(section);
    if(source.customerProduction&&!batches.length&&!daily.plan){
      const candidates=(board||orders.filter(isSfgProductionOrder).map(order=>({kind:'assembly',id:order.id,number:order.no,
        erpStatus:order.status,planned:order.qty,productId:order.productId}))).filter(order=>order.kind==='assembly'&&
        ['待排程','生產中','待檢驗','待出貨'].includes(order.erpStatus)&&canonicalPageId(order.productId)===canonicalPageId(source.productId)&&order.planned===source.planned);
      if(candidates.length){
        const existing=element('select');existing.required=true;
        const placeholder=element('option','選擇相符的組立單');placeholder.value='';existing.append(placeholder);
        for(const row of candidates){const option=element('option',row.number+' · '+row.erpStatus);option.value=row.id;existing.append(option);}
        formAction(main,'沿用原組立單工時與進度',[['已開過組立單',existing]],()=>begin('link-assembly',null,0,{assemblyId:existing.value}));
      }
    }
  }
  function renderCheckpoints(panel,batch){
    const saved=batch.checkpoints||[];
    const period=detail.reportPeriod;
    const title=element('h4','上午／下午生產回報');
    if(!floor)panel.append(title);
    const summary=element('details');
    summary.append(element('summary','生產回報紀錄 '+saved.length+' 筆'));
    for(const receipt of saved){
      const content=element('article','','info-box');
      content.append(element('strong',receipt.day+' '+shiftLabels[receipt.slot]+(receipt.late?' · 補報':'')),
        element('p',lineList(receipt.productionLines)||'產線未記錄','ws-muted'),
        element('p',reportStates[receipt.status]+' · 本時段 '+receipt.quantity+' 件 · 累計 '+receipt.cumulative+' 件'),
        element('p','作業 '+time(receipt.activeMs)+' · 暫停 '+time(receipt.pausedMs)+' · '+date.format(new Date(receipt.confirmedAt))),
        element('p',receipt.note||receipt.workNotes?.join('、')||'組裝 '+batch.job.sku));
      summary.append(content);
    }
    if(saved.length)panel.append(summary);
    if(!period||pending||['已完成','取消'].includes(detail.source.erpStatus))return;
    const now=Date.now();
    const finish=Date.parse(batch.timing.finishedAt||'');
    const created=Date.parse(batch.dispatch?.occurredAt||batch.timing.startedAt||'');
    const todaysChoices=Object.entries(period.periods).filter(([key,window])=>
      now>=window.from&&!(Number.isFinite(created)&&created>=window.to)&&!(Number.isFinite(finish)&&finish<window.from)&&
      !saved.some(receipt=>receipt.day===period.day&&receipt.slot===key)).map(([key])=>key);
    const options=Array.isArray(batch.checkpointOptions)?batch.checkpointOptions:
      todaysChoices.length?[{day:period.day,slots:todaysChoices}]:[];
    if(!options.length){if(!saved.length)panel.append(element('p','目前沒有需要回報的時段。'));return;}
    const reportDay=element('select');
    reportDay.setAttribute('aria-label','回報日期（台灣）');
    for(const option of options){
      const item=element('option',option.day+(option.day===period.day?'（今天）':'（補報）'));
      item.value=option.day;reportDay.append(item);
    }
    const focus=embeddedReportFocus?.orderId===detail.source.id?embeddedReportFocus:null;
    if(focus&&options.some(option=>option.day===focus.day))reportDay.value=focus.day;
    const slot=element('select'),status=element('select'),content=workNote();
    slot.setAttribute('aria-label','時段');
    status.setAttribute('aria-label','本時段狀態');
    const extra=number(Math.max(0,batch.job.quantity-batch.quantity));extra.min='0';extra.value='0';
    slot.required=true;
    status.required=true;
    const chooseStatus=element('option','請選該時段的生產狀態');
    chooseStatus.value='';status.append(chooseStatus);
    for(const [value,label] of Object.entries(reportStates)){
      const opt=element('option',label);opt.value=value;status.append(opt);
    }
    const currentStatus=({paused:'paused',done:'finished',handedOff:'finished',shortClosed:'finished',ready:'not_started'})[batch.status]||'working';
    const fields=[['時段',slot],['本時段狀態',status],['尚未登記的完成件數',extra],['本時段生產內容（選填）',content]];
    if(!floor||Array.isArray(batch.checkpointOptions))fields.unshift(['回報日期（台灣）',reportDay]);
    const form=formAction(panel,'確認時段回報',fields,()=>{
      begin('checkpoint',batch,extra.disabled?0:Number(extra.value),{day:reportDay.value,slot:slot.value,reportStatus:status.value,workNote:content.value});
    });
    const hint=element('p');
    form.prepend(hint);
    const allowQty=()=>{
      const allowed=reportDay.value===period.day&&slot.value===period.slot&&detail.source.writable&&batch.sourceMatches&&batch.status==='running'&&
        batch.quantity<batch.job.quantity&&!batch.rework;
      extra.disabled=!allowed;extra.parentElement.style.display=allowed?'grid':'none';
      if(!allowed)extra.value='0';
    };
    const syncDay=()=>{
      const historical=reportDay.value!==period.day;
      const slots=options.find(entry=>entry.day===reportDay.value).slots;
      slot.replaceChildren(...slots.map(key=>{
        const opt=element('option',shiftLabels[key]+'回報');opt.value=key;return opt;
      }));
      if(historical&&slots.length>1){
        const choice=element('option','請選補報時段');choice.value='';slot.prepend(choice);slot.value='';
      }else if(!historical&&slots.includes(period.slot))slot.value=period.slot;
      if(focus?.day===reportDay.value&&slots.includes(focus.slot))slot.value=focus.slot;
      status.value=historical?'':currentStatus;
      hint.textContent=historical?'補報會帶入所選時段已登記的件數與工時。':'目前累計 '+batch.quantity+' 件，已登記件數會自動帶入。';
      form.querySelector('button[type=submit]').textContent=historical?'確認補報':'確認時段回報';
      allowQty();
    };
    reportDay.addEventListener('change',syncDay);
    slot.addEventListener('change',()=>{if(reportDay.value!==period.day)status.value='';allowQty();});
    syncDay();
    if(focus&&!focus.applied&&reportDay.value===focus.day&&slot.value===focus.slot){
      focus.applied=true;
      requestAnimationFrame(()=>{if(form.isConnected)reportDay.focus();});
    }
  }
  function renderBatch(main,batch){
    const panel=element('section','',floor?'info-box ws-batch':'info-box');
    const select=activeBatch;
    const clock=element('p','',floor?'ws-clock':'');
    clock.dataset.clockBatch=select;
    if(floor){
      for(const caption of ['今日組裝','本批累計','累計暫停']){
        const meter=element('span');
        meter.append(element('small',caption),element('strong'));
        clock.append(meter);
      }
    }
    updateClock(clock,batch);
    const batchHead=floor?element('div','','ws-batch-head'):panel;
    const batchTitle=floor?element('div','','ws-batch-title'):batchHead;
    batchTitle.append(element('h4','批次 '+batch.job.batch+' · '+states[batch.status]),
      element('p','已回報 '+batch.quantity+' / '+batch.job.quantity+' 件','ws-number'));
    if(batch.status!=='ready'&&batch.productionLine)batchTitle.append(element('p',(batch.status==='running'?'目前作業 · ':'上次作業 · ')+lineName(batch.productionLine),'ws-number'));
    if(batch.estimatePct!=null)panel.append(element('p','本批估計 '+batch.estimatePct+'% · 實報 '+batch.quantity+' 件','info-box'));
    if(batch.staffing?.current)batchTitle.append(element('p','目前 '+batch.staffing.current+' 人作業','ws-number'));
    else if(batch.staffing?.last&&batch.status!=='running')batchTitle.append(element('p','上次 '+batch.staffing.last+' 人作業','ws-number'));
    const metrics=floor?element('div'):batchTitle;
    if(batch.timing.excludedMs>0)metrics.append(element('p','已排除 '+time(batch.timing.excludedMs)+' 作廢工時','ws-muted'));
    if(batch.staffing?.personMs>0)metrics.append(element('p','已結算 '+(batch.staffing.personMs/60000).toLocaleString('zh-TW',
      {maximumFractionDigits:1})+' 人分鐘'+(batch.staffing.untrackedMs?' · 部分時段人數未知':''),'ws-muted'));
    if(['done','handedOff'].includes(batch.status)&&batch.quantity>0&&!batch.job.openingQuantity&&
      batch.staffing?.personMs>0&&batch.staffing.untrackedMs===0){
      metrics.append(element('p','本批每件 '+(batch.staffing.personMs/60000/batch.quantity).toLocaleString('zh-TW',
        {maximumFractionDigits:3})+' 人分鐘','ws-muted'));
    }
    if(floor)batchHead.append(batchTitle);
    batchHead.append(clock);
    if(floor)panel.append(batchHead);
    if(batch.pause&&batch.pause.reason!=='session')panel.append(element('p','暫停原因 '+(detail.pauseReasons[batch.pause.reason]||'待核對')+
      (batch.pause.note?' · '+batch.pause.note:''),'ws-muted'));
    if(floor&&detail.source.writable&&batch.sourceMatches&&!pending){
      const action=element('div','','ws-actions');
      batchActions(action,batch);
      if(action.childElementCount)panel.append(action);
    }
    const forecast=floor?element('details'):panel;
    if(floor){forecast.className='ws-forecast';forecast.append(element('summary','工時統計與工期預測'),metrics);}
    if(batch.estimate.remaining>0)forecast.append(element('p',batch.estimate.workMs===null?
      '剩餘工時待累積 · 有效樣本 '+batch.estimate.sampleCount+' 筆':
      '剩餘組裝約 '+time(batch.estimate.workMs)+' · 有效樣本 '+batch.estimate.sampleCount+' 筆'),
      element('p',batch.estimate.finishAt?'預估完工 '+date.format(new Date(batch.estimate.finishAt))+' · 依本批已確認時段':
        '完工時間未定 · '+(batch.job.window?'需復工、累積實績或確認後續可用時段':'本批未設定可用組裝時段')));
    if(floor&&(batch.estimate.remaining>0||metrics.childElementCount))panel.append(forecast);
    if(batch.handoff&&!floor)panel.append(element('p','交接回執 '+batch.handoff.eventId+' · '+batch.handoff.handoffQuantity+' 件'));
    if(!['vic','manager'].includes(activeRole())&&batch.status==='done')panel.append(element('p','本批已完工，等待主管確認送檢。','info-box'));
    const checks=(detail.qcTasks||[]).filter(task=>task.batchId===batch.job.workUnitId);
    for(const task of checks){
      const latest=task.attempts.at(-1);
      panel.append(element('p','製程抽檢 · '+qcStates[task.status]+' · '+task.rule.sampleCount+' 件'+
        (latest?' · 實檢 '+latest.tested+'／不良 '+latest.bad+(latest.note?' · '+latest.note:''):''),
        task.status==='issue'?'info-warn':'info-box'));
    }
    const checkpoints=floor?element('details'):panel;
    if(floor){
      checkpoints.className='ws-shift-report';
      const slot=detail.reportPeriod?.slot;
      const saved=slot&&batch.checkpoints?.some(r=>r.day===detail.reportPeriod.day&&r.slot===slot);
      checkpoints.append(element('summary','上午／下午生產回報'+(slot?' · '+shiftLabels[slot]+(saved?'已回報':''):'')));
      panel.append(checkpoints);
    }
    if(!floor&&detail.source.writable&&batch.sourceMatches&&!pending)batchActions(panel,batch);
    renderCheckpoints(checkpoints,batch);
    const history=element('details');
    history.className='ws-history';
    history.append(element('summary','操作回執 '+batch.events.length+' 筆'));
    const list=element('ol');
    const reversed=new Set(batch.events.filter(e=>e.type==='void_session').flatMap(e=>e.reversedIds));
    for(const event of [...batch.events].reverse()){
      const entry=element('li',(reversed.has(event.eventId)?'【已作廢】':'')+date.format(new Date(event.occurredAt))+' · '+(actions[event.type]||event.type)+
        (event.quantityDelta?' · '+event.quantityDelta+' 件':'')+' · '+
        (event.actorAccess?.label||(floor?(event.actor==='production'?'生管':event.actor):ROLES[event.actor]?.label)||event.actor)+
        (event.crewSize?' · '+event.crewSize+' 人':'')+
        (event.estimatePct!=null?' · 估計 '+event.estimatePct+'%':'')+
        (['void_session','void_time'].includes(event.type)?' · '+date.format(new Date(event.voidFrom))+' 至 '+date.format(new Date(event.voidTo))+' · '+event.reason:'')+
        (event.type==='correct_crew'?' · '+(event.oldCrew??'未知')+' → '+event.correctedCrew+' 人 · '+event.reason:'')+
        (event.quantityDeferred?' · 本次未填件數':'')+
        (event.workNote||event.pauseNote?' · '+(event.workNote||event.pauseNote):''));
      if(event.productionLine||['start','resume'].includes(event.type)){
        const line=element('span',' · '+lineName(event.productionLine));
        line.style.whiteSpace='nowrap';entry.append(line);
      }
      list.append(entry);
    }
    history.append(list);panel.append(history);main.append(panel);
    if(floor&&batch.events.length)recentSession(panel,batch);
  }
  function hasConfirmedShift(batch,event){
    return batch.checkpoints?.some(c=>
      (Number.isFinite(c.cutoff)?c.cutoff:Date.parse(c.confirmedAt))>=Date.parse(event.occurredAt));
  }
  function awaitingOutput(batch){
    return batch.status==='paused'&&!batch.rework&&batch.quantity<batch.job.quantity&&
      batch.events.findLast(e=>!['correct_crew','correct'].includes(e.type))?.quantityDeferred===true;
  }
  function recentSession(panel,batch){
    const events=batch.events;
    const index=events.findLastIndex(e=>['start','resume'].includes(e.type));
    if(index<0)return;
    const run=events.slice(index),first=run[0];
    const end=run.find(e=>['pause','end_session','finish','confirm_timeout','short_close'].includes(e.type)||
      (['void_time','void_session'].includes(e.type)&&e.startId===first.eventId));
    const clock=e=>taipeiTime.format(new Date(e.actualEndAt||e.occurredAt));
    const rows=element('details','','ws-latest');
    const whole=run.some(e=>e.type==='void_session');
    const ignored=run.some(e=>e.type==='void_time'&&e.startId===first.eventId);
    const ids=new Set(run.map(e=>e.eventId));
    const count=run.reduce((total,e)=>total+(e.type==='correct'&&!ids.has(e.correctsEventId)?0:e.quantityDelta),0);
    const estimate=run.findLast(e=>e.estimatePct!=null)?.estimatePct;
    const status=whole?'整段已作廢':ignored?'僅工時與估計已排除':batch.status==='running'?'計時中':batch.status==='review'?'待核對':'已停表';
    const reported=estimate!=null&&!ignored?' · 本批估計 '+estimate+'%':'';
    const pieces=count||!reported?' · '+count+' 件':'';
    rows.append(element('summary','最近工作紀錄 · '+status+
      (whole?'':awaitingOutput(batch)&&!count?' · 待填進度或件數':reported+pieces)));
    rows.append(element('p',clock(first)+' → '+(end?clock(end):batch.status==='review'?'待確認':'現在')+' · '+lineName(first.productionLine)));
    const people=run.filter(e=>['start','resume','crew_change'].includes(e.type));
    const actual=e=>run.findLast(c=>c.crewEventId===e.eventId)?.correctedCrew??e.crewSize??'未知';
    rows.append(element('p',people.map(e=>clock(e)+' '+actual(e)+' 人').join(' → '),'ws-muted'));
    const total=batch.timing.activeMs;
    if(total>0&&batch.status==='paused'&&!batch.staffing?.untrackedMs&&Number.isFinite(batch.staffing?.personMs)){
      rows.append(element('p','本批有效工時 '+time(total)+' · 平均 '+(batch.staffing.personMs/total).toFixed(2)+' 人 · '+(batch.staffing.personMs/60000).toFixed(1)+' 人分鐘'));
    }
    const action=panel.querySelector('.ws-actions');
    if(action)action.after(rows);else panel.append(rows);
    if(whole||!action||!['running','paused'].includes(batch.status)||batch.rework||batch.reworkReport?.registered)return;
    if(!['manager','vic'].includes(activeRole())){
      rows.append(element('p','需要更正或作廢時，請提供單號、批次和開始時間給廠長或 Vic。'));return;
    }
    if(hasConfirmedShift(batch,first)){
      rows.append(element('p','本段已有時段回報，請核對原回執。'));return;
    }
    if(detail.qcTasks?.some(t=>t.batchId===batch.job.workUnitId)){
      rows.append(element('p','本批已有品檢紀錄，請先核對原單。'));return;
    }
    const regular=['start','resume','crew_change','pause','end_session','report','estimate','correct','correct_crew'];
    if(run.some(e=>(!regular.includes(e.type)&&!(e.type==='void_time'&&e.startId===first.eventId))||
      (e.type==='correct'&&!ids.has(e.correctsEventId)))){
      rows.append(element('p','本段含特殊處理，請先核對操作回執。'));return;
    }
    const edit=(title,label,entries,fieldName,input,submit)=>{
      const group=element('details'),why=note(true),fields=[];
      group.append(element('summary',title));
      const pick=element('select');
      for(const [id,text] of entries)pick.append(new Option(text,id));
      if(entries.length)fields.push(['原始紀錄',pick],[fieldName,input]);
      else group.append(element('p','移除本段工時、人時、估計及 '+count+' 件。作廢後累計完成 '+(batch.quantity-count)+' 件，保留先前有效進度與操作回執。','info-warn'));
      why.maxLength=160;
      fields.push(['原因',why]);
      formAction(group,label,fields,()=>{
        if(!why.value.trim()){message('請填寫原因。',true);return;}
        if([...host().querySelectorAll('.ws-actions form[data-editing]')].some(form=>[...form.querySelectorAll('input:not([type=radio]),textarea')].some(field=>field.value))){
          message('請先處理未送出的報工內容。',true);return;
        }
        if(confirm(detail.source.number+' · '+detail.source.sku+' · 批次 '+batch.job.batch+'\n'+
          (entries.length?pick.selectedOptions[0].textContent+' → '+input.value:clock(first)+' 至 '+(end?clock(end):'現在（同時停表）')+'，移除 '+count+' 件及本段工時與進度，累計完成改為 '+(batch.quantity-count)+' 件')+'\n'+label+'？保留操作紀錄。'))
          submit(pick.value,Number(input?.value),why.value);
      });
      rows.append(group);
    };
    const undo=()=>edit(batch.status==='running'?'誤開工 · 停表並整段作廢':'整段報工作廢','確認整段作廢',[],null,null,
      (_,__,reason)=>begin('void_session',batch,0,{startId:first.eventId,removedQuantity:count,reason}));
    if(ignored||batch.status==='running'){undo();return;}
    edit('更正本段人數','確認更正人數',people.map(e=>[e.eventId,clock(e)+' · '+actual(e)+' 人']),'正確人數',number(999),
      (crewEventId,correctedCrew,reason)=>begin('correct_crew',batch,0,{crewEventId,correctedCrew,reason}));
    const reports=run.filter(e=>['report','end_session'].includes(e.type)&&e.quantityDelta>0);
    if(reports.length){
      const qty=number(batch.job.quantity);qty.min='0';
      edit('更正本段件數','確認更正件數',reports.map(e=>[e.eventId,clock(e)+' · '+(run.findLast(c=>c.correctsEventId===e.eventId)?.correctedQuantity??e.quantityDelta)+' 件']),
        '正確件數',qty,(correctsEventId,correctedQuantity,reason)=>begin('correct',batch,0,{correctsEventId,correctedQuantity,reason}));
    }
    undo();
  }
  function stoppedReport(panel,batch,send){
    const remaining=batch.job.quantity-batch.quantity;
    const qty=number(remaining),pct=estimateInput();
    qty.required=false;qty.min='0';qty.placeholder='可留空';
    const form=formAction(panel,'儲存回報',[['本次新增件數',qty],['本批累計進度 %',pct]],()=>{
      if(!Number(qty.value)&&!pct.value){
        qty.setCustomValidity('請填本次件數或本批進度。');qty.reportValidity();return;
      }
      send(Number(qty.value)?'report':'estimate',Number(qty.value),pct.value?{estimatePct:Number(pct.value)}:{});
    });
    form.className='ws-stopped-report';
    const title=element('strong','已停表 · 填一項即可');
    const hint=element('output','','ws-muted');
    const update=()=>{
      qty.setCustomValidity('');
      hint.textContent=qty.value&&qty.validity.valid?'累計 '+(batch.quantity+Number(qty.value))+' / '+batch.job.quantity+' 件':
        '只填進度不加件數，100% 也不會送檢。';
    };
    form.addEventListener('input',update);update();
    form.prepend(title);form.insertBefore(hint,form.lastElementChild);
    const resume=element('details');resume.append(element('summary','繼續生產／稍後再填'));
    startForm(resume,batch,'resume');
    panel.addEventListener('submit',event=>{
      if(event.target!==form&&(qty.value||pct.value)){
        event.preventDefault();event.stopPropagation();message('請先儲存回報，或清空件數與進度再繼續。',true);
      }
    },true);
    panel.append(resume);
  }
  function batchActions(panel,batch){
    const send=(type,qty=0,extra={})=>{
      if(endSessionForm&&['pause','crew_change','void_time'].includes(type)&&endSessionForm.dataset.editing!==undefined&&
        (Number(endSessionForm.querySelector('input[type=number]').value)||[...endSessionForm.querySelectorAll('input:not([type=number])')].some(i=>i.value))){
        message('尚有件數或內容未送出，請先中途回報或清空欄位。',true);return;
      }
      begin(type,batch,qty,extra);
    };
    let endSessionForm,peopleForm;
    if(batch.status==='ready')startForm(panel,batch);
    const deferred=floor&&awaitingOutput(batch);
    const lastStart=batch.events.findLast(e=>['start','resume'].includes(e.type));
    const voidedRun=batch.status==='paused'&&batch.events.some(e=>['void_time','void_session'].includes(e.type)&&e.startId===lastStart?.eventId);
    if(deferred)stoppedReport(panel,batch,send);
    else if(batch.status==='paused'&&(!floor||batch.rework||batch.quantity<batch.job.quantity))startForm(panel,batch,'resume');
    if(batch.status==='review'){
      panel.append(element('p','計時滿 12 小時已自動停止。請確認實際結束時間與本次尚未回報的件數。','info-warn'));
      panel.append(element('p','開始 '+date.format(new Date(batch.timeout.startedAt))+
        ' · 自動停表 '+date.format(new Date(batch.timeout.stoppedAt)),'ws-muted'));
      const end=element('input');end.type='datetime-local';end.required=true;
      const qty=number(batch.rework?0:batch.job.quantity-batch.quantity);
      qty.min='0';qty.required=false;
      if(batch.rework||batch.job.quantity===batch.quantity)qty.value='0';
      formAction(panel,actions.confirm_timeout,[['實際結束時間（台北）',end],['本次尚未回報的完成件數（選填）',qty]],()=>
        send('confirm_timeout',Number(qty.value),{actualEndAt:end.value+':00+08:00',...(qty.value===''?{quantityDeferred:true}:{})}));
    }
    if(batch.status==='running'){
      const remaining=batch.job.quantity-batch.quantity;
      const qty=number(batch.rework?0:remaining);qty.min='0';qty.required=false;
      if(!remaining||batch.rework)qty.value='0';
      const content=workNote();
      const percent=estimateInput();
      const estimate=()=>percent.value===''?{}:{estimatePct:Number(percent.value)};
      const form=endSessionForm=formAction(panel,actions.end_session,[['新增件數（可留空）',qty]],()=>send('end_session',Number(qty.value),
        {...(qty.value===''?{quantityDeferred:true}:{}),...estimate(),workNote:content.value}));
      if(!remaining||batch.rework)qty.parentElement.hidden=true;
      else{
        const stop=form.lastElementChild,preview=element('output','','ws-number');
        const update=()=>{
          qty.setCustomValidity('');
          preview.textContent=!qty.validity.valid?'請填 0 到 '+remaining+' 的整數':qty.value===''?'已報 '+batch.quantity+' 件 · 留空不增加件數':'已報 '+batch.quantity+' ＋ 本次 '+Number(qty.value)+' ＝ '+(batch.quantity+Number(qty.value))+' / '+batch.job.quantity+' 件';
        };
        qty.addEventListener('input',update);update();
        const steps=countSteps(qty,remaining);
        form.classList.add('ws-single-count');
        form.insertBefore(steps,stop);form.insertBefore(preview,stop);
        const mid=control('中途回報（繼續計時）',()=>{
          if(!percent.reportValidity())return;
          if(!Number(qty.value)&&percent.value!==''&&qty.reportValidity()){
            send('estimate',0,{...estimate(),workNote:content.value});return;
          }
          if(!(Number(qty.value)>0)){
            qty.setCustomValidity('中途回報請填新增件數。若要停表，請按「結束本次」。');
            qty.reportValidity();qty.setCustomValidity('');return;
          }
          if(qty.reportValidity())send('report',Number(qty.value),{...estimate(),workNote:content.value});
        });
        form.append(mid);
      }
      const extra=element('details');extra.append(element('summary','填寫生產內容（選填）'),content);form.append(extra);
      if(!batch.rework&&remaining)estimateField(form,percent);
      if(floor&&!batch.rework&&remaining){
        const stop=form.querySelector('button[type=submit]');
        const during=element('details','','ws-during');
        const caption=element('summary','中途回報／先填件數');
        const fields=element('div','','ws-running-fields');
        for(const child of [...form.children])if(child!==stop)fields.append(child);
        during.append(caption,fields);
        form.classList.add('ws-quick-stop');
        stop.textContent='停止計時';
        const hint=element('small','停表後可填進度或件數。','ws-muted');
        const refresh=()=>{
          const filled=[qty.value&&('新增 '+qty.value+' 件'),percent.value&&('進度 '+percent.value+'%'),content.value.trim()&&'生產內容'].filter(Boolean);
          hint.textContent=filled.length?'停表時一併送出「'+filled.join('、')+'」':'停表後可填進度或件數。';
        };
        fields.addEventListener('input',refresh);
        fields.addEventListener('invalid',()=>{during.open=true;},true);
        form.append(hint,during);
      }
      const crew=crewInput(batch.staffing?.current);
      const people=element('details','',batch.staffing?.current?'ws-set-crew':'');
      peopleForm=people;
      people.append(element('summary','變更工作人數'));
      formAction(people,'確認新的人數',[['現在工作的總人數',crew]],()=>send('crew_change',0,{crewSize:Number(crew.value)}));
      panel.append(people);
      if(batch.rework){
        const qty=number(batch.rework.remaining);
        formAction(panel,actions.rework_done,[['本次完成返工件數',qty]],()=>send('rework_done',0,{
          reworkQuantity:Number(qty.value),reworkEventId:batch.rework.eventId,
        }));
      }
    }
    if(batch.status==='paused'&&!batch.rework&&!deferred&&!voidedRun){
      const remaining=batch.job.quantity-batch.quantity;
      if(remaining){
        const qty=number(remaining);
        const content=workNote();
        const supplement=element('details');supplement.append(element('summary','補登上次完成件數'));panel.append(supplement);
        const form=formAction(supplement,'補登完成件數',[['本次完成件數',qty],['生產內容（選填）',content]],
          ()=>send('report',Number(qty.value),{workNote:content.value}));
        const steps=countSteps(qty,remaining);
        if(floor){
          form.classList.add('ws-report-form');
          form.insertBefore(steps,form.children[1]);
        }else form.append(steps);
      }else if(detail.source.partial)panel.append(element('p','請補領後再登記完工。','info-warn'));else panel.append(control(actions.finish,()=>{if(confirm('確認本批全數組裝完成？'))send('finish');},true));
    }
    if(batch.status==='paused'&&!batch.rework&&!deferred&&!voidedRun&&batch.quantity<batch.job.quantity){
      const more=element('details'),pct=estimateInput();pct.required=true;
      more.append(element('summary','更新本批估計進度'));
      const f=formAction(more,'儲存估計進度',[],()=>send('estimate',0,{estimatePct:Number(pct.value)}));
      estimateField(f,pct);panel.append(more);
    }
    if(['running','paused'].includes(batch.status)&&!batch.rework&&['manager','vic'].includes(activeRole())&&(!floor||batch.status==='paused')){
      const running=batch.status==='running',pick=element('select'),why=note(true);
      why.maxLength=160;why.placeholder='必填，例如忘記停表，件數正確';
      const opts=running?[batch.events.findLast(e=>['start','resume'].includes(e.type))].filter(Boolean)
        .map(e=>({startAt:e.occurredAt,startEventId:e.eventId})):
        batch.timing.segments.filter(x=>x.kind==='work'&&!x.voided&&!hasConfirmedShift(batch,{occurredAt:x.startAt})).reverse();
      for(const seg of opts){
        const label=date.format(new Date(seg.startAt))+' 至 '+(running?'現在':date.format(new Date(seg.endAt)))+
          ' · 第 '+seg.startEventId.split(':').at(-1)+' 筆';
        const opt=element('option',label);opt.value=seg.startEventId;pick.append(opt);
      }
      if(opts.length){
        const tools=element('details','','ws-time-only');tools.append(element('summary','僅排除工時與估計（保留件數）'));
        tools.append(element('p','排除該段工時、人時及該段估計。保留原回執、實報件數與原單生產中狀態。','ws-muted'));
        formAction(tools,'確認只排除工時與估計',[['指定時段',pick],['作廢原因',why]],()=>{
          if(confirm('只排除工時與估計，保留實報件數。確定要繼續？\n'+detail.source.number+' '+pick.selectedOptions[0].textContent)){
            send('void_time',0,{startId:pick.value,reason:why.value});
          }
        });panel.append(tools);
      }
    }
    if(endSessionForm)panel.prepend(endSessionForm);
    if(floor&&batch.status==='running'&&batch.staffing?.current){
      const current=batch.staffing.current;
      const bar=element('div','','ws-live-crew');
      const adjust=delta=>{
        const next=current+delta;
        const step=control(delta<0?'−':'＋',()=>{
          if(busy||pending||!bar.isConnected)return;
          if(host().querySelector('form[data-editing]')){
            message('請先送出正在填寫的表單，再調整人數。',true);return;
          }
          if(next===0){
            if(confirm('最後一人離開，現在暫停計時？'))send('pause',0,{pauseReason:'other',pauseNote:'全員離線'});
          }else if(next<=999)send('crew_change',0,{crewSize:next});
          else message('工作人數最多 999 人。',true);
        });
        step.setAttribute('aria-label',delta<0?'現場減少一人':'現場增加一人');
        return step;
      };
      const display=element('div');
      display.append(element('small','目前作業人數'),element('strong',current+' 人'));
      bar.append(adjust(-1),display,adjust(1));panel.prepend(bar);
    }
    if(peopleForm)panel.append(peopleForm);
    if(batch.status==='running'){
      const reason=element('select');
      const placeholder=element('option','請選暫停原因');placeholder.value='';reason.append(placeholder);reason.required=true;
      Object.entries(detail.pauseReasons).forEach(([value,label])=>{
        const opt=element('option',label);opt.value=value;reason.append(opt);
      });
      const text=note();
      reason.addEventListener('change',()=>{text.required=reason.value==='other';});
      const pauseForm=floor?element('details'):panel;
      if(floor){
        pauseForm.append(element('summary','暫停作業／換線'),element('p','換線請先暫停，再選新產線開始生產。','ws-muted'));
        panel.append(pauseForm);
      }
      formAction(pauseForm,actions.pause,[['原因',reason],['說明',text]],()=>send('pause',0,{pauseReason:reason.value,pauseNote:text.value}));
    }
    if(!detail.source.partial&&(!operatorView()||['vic','manager'].includes(activeRole()))&&batch.status==='done'){
      panel.append(element('p','確認本批送檢後，全單交齊會自動轉待檢驗。','ws-muted'));
      const text=note(batch.timing.state==='review');
      formAction(panel,actions.handoff,[[text.required?'工時核對說明（必填）':'交接備註（選填）',text]],()=>send('handoff',0,{finishEventId:batch.finishEventId,reason:text.value}));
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
      const removed=new Set(batch.events.filter(e=>e.type==='void_session').flatMap(e=>e.reversedIds));
      const reports=batch.events.filter(event=>event.type==='report'&&!removed.has(event.eventId)&&!hasConfirmedShift(batch,event));
      if(!reports.length&&batch.events.some(e=>e.type==='report')){
        tools.append(element('p','原報工已確認或已作廢，請核對回執。'));
      }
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
    if(heldDraft||pending||busy||!sameSession())return;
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
    const liveBar=command.type==='crew_change'&&floor&&host()?.querySelector('.ws-live-crew');
    const previousTop=liveBar?.getBoundingClientRect?.().top;
    busy=true;
    if(liveBar){
      liveBar.closest('.ws-actions').inert=true;
      liveBar.querySelector('small').textContent='記錄中…';
    }else{render();message('等待儲存回執…');}
    const measureWork=globalThis.erpUsage?.begin('floorWrite');
    try{
      const result=await api('events',command);
      measureWork?.(result.ok&&result.data.event?.requestId===command.requestId?
        result.data.duplicate?'retries':'successes':[400,401,403,404,409,413,415].includes(result.status)?'rejected':'unknown');
      if(sequence!==loadSequence||!sameSession())return;
      if(result.ok&&result.data.event?.requestId===command.requestId){
        sessionStorage.removeItem(key);pending=null;
        try{
          const batch=result.data.batches?.find(b=>b.job.workUnitId===command.workUnitId);
          if(floor&&batch){
            const last={order:command.orderId,batch:command.workUnitId};
            remember('recent',last);
            if(batch.status==='running')remember('running',last);
            else if(remembered('running')?.batch===last.batch)remember('running',null);
          }
          if(floor&&!result.data.duplicate&&['start','resume','crew_change'].includes(command.type)&&batch?.staffing?.current)
            sessionStorage.setItem('erp-last-shift',JSON.stringify({key:shiftKey(),line:batch.productionLine,crew:batch.staffing.current}));
          localStorage.setItem('erp-work-changed',command.requestId);
          window.dispatchEvent(new Event('erp-work-changed'));
        }catch{}
        if(command.type==='staffing-baseline'){
          if(detail)detail={...detail,staffing:result.data.staffing};
          render();message('已儲存料號工時基準');
          return;
        }
        selected=command.orderId;detail=result.data;activeBatch=detail.batches.some(b=>b.job.workUnitId===command.workUnitId)?command.workUnitId:activeBatch;
        board=null;
        render();
        if(floor&&['crew_change','void_session','correct_crew','correct'].includes(command.type)){
          const current=detail.batches.find(b=>b.job.workUnitId===command.workUnitId);
          message(({crew_change:'已記錄 '+current?.staffing?.current+' 人，繼續計時',void_session:'已作廢本段工時、進度及件數，保留原回執',correct_crew:'已更正人數，已重算人時',correct:'已更正件數'})[command.type],false,!!liveBar);
          const updated=host().querySelector('.ws-live-crew');
          if(liveBar&&updated)window.scrollBy(0,updated.getBoundingClientRect().top-previousTop);
          return;
        }
        if(floor&&command.type==='end_session'&&command.quantityDeferred){
          const report=host()?.querySelector('.ws-stopped-report');
          if(report)requestAnimationFrame(()=>{
            if(report.isConnected)report.scrollIntoView({block:'center',behavior:'instant'});
          });
        }
        if(result.data.transferState){
          const state=result.data.transferState;
          message(state==='sent'?'已送檢，ERP 原單已轉待檢驗。':state==='partial'?'本批已交接，全單交齊後才轉待檢驗。':'已登記交接，原單狀態待主管核對。',state==='review');
          return;
        }
        message(command.type==='daily-plan'?'已儲存今日目標':command.type==='link-assembly'?
          '已連結原組立單的生產紀錄':floor?({estimate:'估計進度已更新，件數不變',void_time:'已作廢指定工時，原件數保留',start:'已開工，開始計時',resume:'已恢復計時',report:detail.batches.find(b=>b.job.workUnitId===command.workUnitId)?.status==='running'?'已回報，繼續計時':'已回報，計時已停止',end_session:'已結束本次，工時已記錄',pause:'已暫停計時'}[command.type]||'已儲存'):'已確認回執 '+result.data.event.eventId);
      }else if([400,401,403,404,409,413,415].includes(result.status)){
        sessionStorage.removeItem(key);pending=null;
        detail=null;selected=command.orderId;
        render();message((result.data.error||'未接受操作')+' 請重新讀取原單。',true);
      }else throw Error();
    }catch{
      if(sequence===loadSequence&&sameSession()){
        if(liveBar)render();
        message('結果待確認，請按「續接原回執」。',true);
      }
    }finally{
      measureWork?.('unknown');
      if(sequence===loadSequence&&sameSession()){
        busy=false;host()?.querySelectorAll('[data-workstation-busy]').forEach(node=>{node.disabled=false;});
      }
    }
  }
  function updateClock(node,batch){
    const values=batchClocks(batch,Date.now());
    if(floor){
      values.forEach((ms,i)=>{
        const number=node.children[i].lastElementChild,text=compactClock(ms);
        if(number.textContent!==text)number.textContent=text;
      });
    }else node.textContent='今日組裝 '+time(values[0])+' ／ 本批累計 '+time(values[1])+' ／ 累計暫停 '+time(values[2]);
  }
  setInterval(()=>{
    if(!sameSession()||!host())return;
    const clocks=host().querySelectorAll('[data-clock-batch]');
    for(const node of clocks){
      const batch=detail?.batches.find(row=>row.job.workUnitId===node.dataset.clockBatch);
      if(batch)updateClock(node,batch);
    }
  },1000);

  async function renderQc(host){
    if(!host||!['qc','vic','manager'].includes(ROLE))return;
    const ownerToken=TOKEN,ownerRole=ROLE;
    const current=()=>host.isConnected&&TOKEN===ownerToken&&ROLE===ownerRole;
    host.replaceChildren(element('p','正在讀取製程抽檢…'));
    let initial;
    try{
      initial=await api('qc-board');
      if(!initial.ok)throw Error(initial.data.error);
    }catch(error){
      if(current())host.replaceChildren(element('p',error.message||'抽檢清單暫時無法讀取。','info-warn'),
        button('重新讀取',()=>renderQc(host)));
      return;
    }
    if(!current())return;
    const {settings,rules,tasks}=initial.data;
    const status=element('p');status.setAttribute('role','status');
    host.replaceChildren(element('h2','製程抽檢'),status);
    let submitting=false,drawRequest='';
    async function save(path,data){
      if(submitting||!current())return;
      submitting=true;status.textContent='正在確認…';
      try{
        const response=await api(path,data);
        if(!response.ok)throw Error(response.data.error);
        if(!current())return;
        if(path==='qc-draw')drawRequest='';
        if(response.data.reason){status.textContent=response.data.reason;return;}
        await renderQc(host);
      }catch(error){if(current())status.textContent=error.message||'尚未收到回執，請保留原資料並重試。';}
      finally{submitting=false;}
    }
    host.append(element('p','待抽檢 '+tasks.filter(task=>task.status==='pending').length+
      ' · 異常待處置 '+tasks.filter(task=>task.status==='issue').length+
      ' · 已啟用規則 '+rules.filter(rule=>rule.enabled).length));
    const controls=stack();
    controls.append(button('抽選下一批',()=>{
      if(!drawRequest)drawRequest=crypto.randomUUID();
      save('qc-draw',{requestId:drawRequest});
    },'btn btn-blue'),
      button('重新讀取',()=>renderQc(host)));
    host.append(controls);
    const setup=element('details');
    setup.append(element('summary','回報時間與抽檢規則'));
    const limit=number(20);limit.min='0';limit.value=String(settings.qcLimit);
    const fields=[['每時段最多抽檢批數（0 為關閉）',limit]];
    const morning=element('input'),afternoon=element('input');
    morning.type=afternoon.type='time';morning.required=afternoon.required=true;
    morning.value=settings.morning;afternoon.value=settings.afternoon;
    if(ownerRole!=='qc')fields.unshift(['上午截止（台北）',morning],['下午截止（台北）',afternoon]);
    formAction(setup,'儲存時段設定',fields,()=>save('qc-config',{
      qcLimit:Number(limit.value),...(ownerRole==='qc'?{}:{morning:morning.value,afternoon:afternoon.value}),
    }));
    const sku=element('input'),count=number(500),ruleLimit=number(20),standard=element('textarea'),indexed=element('input'),enabled=element('input');
    sku.required=true;sku.maxLength=90;standard.required=true;standard.rows=2;standard.maxLength=600;
    ruleLimit.required=true;ruleLimit.value='1';
    indexed.type=enabled.type='checkbox';
    const ruleForm=formAction(setup,'儲存料號規則',[['組立料號',sku],['每批應抽件數',count],['此料號每時段最多抽檢批數',ruleLimit],['檢驗項目與依據',standard],
      ['成品有固定序號或位置',indexed],['啟用此規則',enabled]],()=>save('qc-rule',{
      sku:sku.value,sampleCount:Number(count.value),shiftLimit:Number(ruleLimit.value),instruction:standard.value,indexed:indexed.checked,enabled:enabled.checked,
    }));
    for(const rule of rules)setup.append(button(rule.sku+' · '+rule.sampleCount+' 件 · '+(rule.enabled?'啟用':'停用'),()=>{
      sku.value=rule.sku;count.value=String(rule.sampleCount);standard.value=rule.instruction;
      ruleLimit.value=String(rule.shiftLimit??1);
      indexed.checked=rule.indexed;enabled.checked=rule.enabled;sku.focus();
    }));
    ruleForm.prepend(element('p','請按已核准的料號檢驗規則填寫。啟用後，系統會抽選符合條件的組裝中批次。'));
    host.append(setup);
    if(!tasks.length)host.append(element('p','目前沒有製程抽檢任務。'));
    for(const task of tasks){
      const card=element('section','','info-box');
      card.append(element('h3',(task.number||task.orderId)+' · 批次 '+task.batch+' · '+qcStates[task.status]),
        element('p',task.sku+' · '+date.format(new Date(task.assignedAt))+' · 應抽 '+task.rule.sampleCount+' 件'),
        element('p',task.rule.instruction));
      if(task.samplePositions.length)card.append(element('p','指定樣本位置 '+task.samplePositions.join('、')));
      else card.append(element('p','請從此批可辨識的成品中隨機取樣。'));
      for(const attempt of task.attempts){
        card.append(element('p',date.format(new Date(attempt.at))+' · '+(attempt.recheck?'複驗 · ':'')+
          ({pass:'通過',fail:'異常',defer:'未抽成'})[attempt.result]+' · 實檢 '+attempt.tested+' · 不良 '+attempt.bad+
          (attempt.note?' · '+attempt.note:'')));
      }
      if(['pending','issue'].includes(task.status)){
        const result=element('select'),tested=number(task.rule.sampleCount),bad=number(task.rule.sampleCount),memo=element('textarea');
        tested.min=bad.min='0';tested.value=String(task.rule.sampleCount);bad.value='0';memo.maxLength=500;memo.rows=2;
        for(const [key,label] of [['','請選抽檢結果'],['pass','通過'],['fail','異常'],...(task.status==='pending'?[['defer','未抽成']]:[])]){
          const option=element('option',label);option.value=key;result.append(option);
        }
        result.required=true;
        result.addEventListener('change',()=>{
          memo.required=task.status==='issue'||['fail','defer'].includes(result.value);
          if(result.value==='defer'){tested.value='0';bad.value='0';}
        });
        let signature='',requestId='';
        formAction(card,task.status==='issue'?'儲存複驗':'送出抽檢結果',[
          ['抽檢結果',result],['實檢件數',tested],['不良件數',bad],['處置／複驗說明',memo],
        ],()=>{
          const data={id:task.id,result:result.value,tested:Number(tested.value),bad:Number(bad.value),note:memo.value};
          const fingerprint=JSON.stringify(data);
          if(fingerprint!==signature){signature=fingerprint;requestId=crypto.randomUUID();}
          save('qc-complete',{...data,requestId});
        });
      }
      host.append(card);
    }
  }

  window.erpWorkstation={allowed,initial,refreshEmbedded,editing,renderQc,openEmbedded(id,history=false,reportFocus=null,staffing=false){
    if(!floor&&allowed())embeddedOrderRequest={id,history,reportFocus,staffing};
  },reset(){heldDraft=null;window.erpInstructions?.reset();loadSequence++;owner=role=board=detail=selected=activeBatch=pending=embeddedOrderRequest=embeddedReportFocus=null;busy=false;}};
})();
