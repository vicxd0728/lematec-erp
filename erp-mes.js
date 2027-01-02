/* Read-only MES projection. Mutations stay in existing authenticated workspaces. */
(()=>{
  const allowed=()=>!!TOKEN&&ROLES[ROLE]?.tabs?.includes('schedule')&&
    ['vic','manager','purchase','warehouse','production','sales','viewer','ai'].includes(ROLE);
  const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  const labels={ready:'待開工',unassigned:'待派工',running:'生產中',paused:'已暫停',review:'待核對',done:'待送檢',handedOff:'已送檢',shortClosed:'部分結案'};
  const fmt=n=>Number.isFinite(n)?n.toLocaleString('zh-TW'):'—';
  const risk=r=>r.review?'報工待核對':r.material==='partial'?(r.short?'部分缺料':'待補領')+' · 可組 '+fmt(r.capacity)+' 件':r.material==='shortage'?'缺料':r.stockConflict?.length?'共用不足':r.rework?'返工 '+fmt(r.rework)+' 件':
    ({review:'備料待核對',unknown:'備料待更新',issued_pending_sync:'領料待同步'})[r.material]||'';
  const next=r=>risk(r)||({待領料:'等待倉管領料',待排程:'等待安排生產',待檢驗:'等待品管判定',待出貨:'等待出貨'})[r.workStatus]||
    (r.sent===r.planned?'已送檢，請核對原單':r.done===r.planned?'確認送檢':r.done===null?'尚無報工紀錄':'現場報工中');
  let selected='',query='',scope='',cleanup;
  const styles=`
   :host{display:block;color:#173750;background:#eff4f9;padding:16px;border-radius:14px;font:15px/1.55 "Segoe UI","Microsoft JhengHei",sans-serif;font-variant-numeric:tabular-nums}
   *{box-sizing:border-box}h2,h3,p{margin:0}h2{font-size:22px}h3{font-size:18px}p,small{font-size:14px;color:#50677c}small{display:block}
   button,input,select,a{border:1px solid #bccdde;min-height:46px;border-radius:9px;color:#174d81;background:#fff;font:inherit;padding:9px 12px;min-width:0}
   button,a{cursor:pointer;font-weight:650;text-decoration:none}button:hover,a:hover{border-color:#1969ae}button:disabled{opacity:.64}button.primary{background:#155eac;color:white}
   .top,.pair,.tools{display:flex;align-items:center;justify-content:space-between;gap:9px;flex-wrap:wrap}.tools{justify-content:flex-start;margin-top:16px}
   .columns{display:grid;grid-template-columns:minmax(285px,35%) minmax(0,1fr);gap:14px;margin-top:14px}section{min-width:0;padding:18px;border:1px solid #d6e1ea;border-radius:12px;background:#fff;overflow-wrap:anywhere}
   #list{max-height:59vh;overflow:auto;margin-top:10px}#list button{width:100%;text-align:left;margin-bottom:6px;border-color:#dae5ee;color:#173750}
   #list [aria-pressed=true]{background:#e8f3ff;border-color:#165eae;box-shadow:inset 4px 0 #165eae}
   #q{width:100%;margin-bottom:9px}#filter{width:100%}#count{margin-top:9px}
   .numbers{display:grid;grid-template-columns:repeat(3,1fr);gap:10px;margin:15px 0}.numbers div{border-left:3px solid #2b87bc;padding-left:10px}
   strong{font-size:23px}.ok{color:#007366}.alert{color:#a23f05}.note{border-radius:9px;background:#eaf5fc;padding:12px;margin:14px 0}.note.alert{background:#fff1df}
   .batch{border-bottom:1px solid #e4ebf2;padding:12px 0}#error{margin-top:8px}.summary{margin:12px 0 0}.switch{display:none}
   @media(max-width:760px){:host{padding:10px}.columns{display:block}section{padding:12px}.switch{display:block;margin-top:10px;width:100%}#search{display:none}#search.open{display:block;margin-bottom:10px}.tools>*{flex:1 1 46%;text-align:center}strong{font-size:19px}.numbers{gap:4px}.numbers div{padding-left:5px}#list{max-height:40vh}}
  `;
  function mount(host){
    if(!host||!allowed()||host.shadowRoot)return;
    cleanup?.();
    const user=TOKEN,role=ROLE,root=host.attachShadow({mode:'open'});
    const current=()=>host.isConnected&&user===TOKEN&&role===ROLE&&allowed()&&CURRENT_TAB==='schedule'&&progressCenterView==='mes';
    root.innerHTML=`<style>${styles}</style><div class="top"><div><h2>MES 製造總覽</h2><small id="read">正在核對原單與報工…</small></div><button id="refresh">重新讀取</button></div>
     <p class="alert" role="alert" id="error"></p><p id="totals" class="summary"></p><button class="switch">搜尋 / 切換訂單</button>
     <div class="columns"><section id="search"><input type="search" id="q" aria-label="搜尋訂單、料號或組立單" placeholder="訂單、料號或組立單">
     <select id="filter" aria-label="訂單篩選"></select><small id="count"></small><div id="list"></div></section>
     <section id="detail">讀取中…</section></div>`;
    const $=s=>root.querySelector(s),esc=escapeHtml;
    const list=$('#list'),detail=$('#detail'),q=$('#q'),filter=$('#filter');
    let data=null,loading=false,failed=false;
    q.value=query;
    const match=(r,k)=>!k||(k==='共用不足'?!!r.stockConflict?.length:k==='部分領料'?r.material==='partial':k==='異常'?!!risk(r):k==='客戶單'?r.kind!=='assembly':k==='組立單'?r.kind==='assembly':r.status===k);
    function draw(){
      if(!data)return;
      const rows=data.orders,term=query.trim().toLowerCase();
      const accepts=globalThis.erpSearch?.matcher(term);
      const all=term?rows.filter(r=>(accepts?accepts(r.number,r.sku,r.workNo):[r.number,r.sku,r.workNo].join(' ').toLowerCase().includes(term))):rows;
      const customers=rows.filter(r=>r.kind!=='assembly').length;
      $('#totals').textContent='未結客戶單 '+customers+' 筆　·　組立單 '+(rows.length-customers)+' 筆　·　顯示 '+all.filter(r=>match(r,scope)).length+'／'+rows.length+' 筆明細 · 訂單與關聯組立單的件數不合計';
      filter.innerHTML=['','共用不足','異常','客戶單','組立單','待領料','部分領料','待排程','生產中','待檢驗','待出貨'].map(k=>
        `<option value="${k}">${k||'全部'}（${all.filter(r=>match(r,k)).length}）</option>`).join('');
      filter.value=scope;
      const visible=all.filter(r=>match(r,scope));
      q.dataset.findTotal=visible.length;
      $('#count').textContent=visible.length+' 筆 · 依交期排序';
      if(selected&&rows.some(r=>r.id===selected)&&!visible.some(r=>r.id===selected)){
        scope=query=q.value='';return draw();
      }
      if(!selected&&visible.length)selected=visible[0].id;
      const scroll=list.scrollTop;
      list.innerHTML=visible.map(r=>`<button data-id="${esc(r.id)}" aria-pressed="${selected===r.id}"><span class="pair">${esc(r.number||'未編號')}<small>${esc(r.status)}</small></span>
        <small>${esc(r.sku||'料號待核對')} · ${esc(r.due||'無交期')}</small><span class="pair"><small class="${risk(r)?'alert':'ok'}">${esc(next(r))}</small>${fmt(r.done)} / ${fmt(r.planned)}</span></button>`).join('');
      list.scrollTop=scroll;
      const r=visible.find(x=>x.id===selected);
      if(!r){
        detail.innerHTML=`<p>${selected?'原單不在目前未結清單，請核對狀態或查完整進度。':'目前沒有符合條件的單據。'}</p><div class="tools"><button data-cmd="clear">查看全部</button>${selected&&ROLES[role].tabs.includes('orders')?'<button data-cmd="timeline">完整進度</button>':''}</div>`;
        return;
      }
      const linked=r.workId&&r.workId!==r.id;
      const visibleWork=r.workId&&r.workStatus!=='已完成'&&!r.review&&window.erpWorkstation?.allowed();
      detail.innerHTML=`<div class="pair"><div><small>${esc(r.kind==='assembly'?'組立單':r.kind==='domestic'?'國內訂單':'國外訂單')} · ${esc(r.number)}</small><h2>${esc(r.sku||'料號待核對')}</h2></div><b>${esc(r.status)} · ${esc(r.due||'無交期')}</b></div>
        ${!failed&&['vic','manager','warehouse','purchase','production'].includes(role)?'<div class="tools"><a href="https://mes.lematec-erp.pages.dev/mes/?order='+r.id+'">在 MES 協調此單 ↗</a></div>':''}
        ${linked?`<p>關聯組立單 ${esc(r.workNo)} · ${esc(r.workStatus)}，以下為該單實績。</p>`:''}
        <div class="numbers">${[['需求',r.planned],['已報工',r.done],['已送檢',r.sent]].map(([k,n])=>`<div><small>${k}</small><strong>${fmt(n)}</strong></div>`).join('')}</div>
        <div class="note ${risk(r)?'alert':''}"><b>${esc(next(r))}</b>${(r.stockConflict||[]).map(g=>'<p>共用不足 · '+esc(g.code)+' · 本筆需 '+esc(g.own)+' · '+esc(g.count)+' 筆合需 '+esc(g.total)+'／可用 '+esc(g.available)+' · 合計缺 '+esc(g.gap)+'，請確認順序</p>').join('')}${r.reason?'<p>'+esc(r.reason)+'</p>':''}
        ${r.lines.map(x=>`<p>${esc(x.code)} · 需求 ${esc(String(x.needed))} / 可用 ${esc(String(x.stock))} / 缺 ${esc(String(x.missing))}</p>`).join('')}</div>
        ${r.outside===null?'<p>供應進度待核對</p>':(r.outside||[]).map(x=>`<p>${esc(x.number)} · ${esc(x.sku||'')} · ${esc(scProgressLabel(x))} · ${x.quantity==null?'未分配':'分配 '+fmt(x.quantity)}${x.fulfillment?.state==='stocked'?' · 本批入庫 '+fmt(x.fulfillment.quantity)+' · '+scTime(x.fulfillment.at):` · 後續 ${x.remaining} 站<br>回廠 ${scTime(x.return_at)} · 預計入庫 ${scTime(x.stock_at)}${r.due&&scDay(x.stock_at)>r.due?' · 晚於交期':''}`}</p>`).join('')}
        ${r.batches.length?'<h3>生產批次</h3>':''}
        ${r.batches.map(b=>`<div class="pair batch"><b>第 ${fmt(b.number)} 批 · ${esc(({line1:'產線一',line2:'產線二',line3:'產線三'})[b.line]||b.line||'未指定產線')}</b><span>${esc(labels[b.state]||'待核對')} · ${fmt(b.done)} / ${fmt(b.planned)} 件</span></div>`).join('')}
        <p class="summary">— 表示尚無可核對的數字。送檢後仍需品管判定，出貨以 ERP 原單為準。</p>
        <div class="tools">${ROLES[role].tabs.includes('orders')?'<button data-cmd="timeline">完整進度</button>':''}
        ${!failed&&visibleWork?'<button class="primary" data-cmd="floor">現場工單</button>':''}
        ${!failed&&r.workId&&['warehouse','purchase','vic','manager'].includes(role)&&['待領料','待排程'].includes(r.workStatus)?'<button data-cmd="pick">領料核對</button>':''}
        ${canViewProductionQueue()?'<button data-cmd="manager">廠長工作站</button>':''}</div>`;
    }
    async function load(){
      if(!current()||loading)return;
      loading=true;$('#refresh').disabled=true;
      try{
        const res=await fetch(PROXY+'/api/workstation/mes',{headers:erpWorkerHeaders(),cache:'no-store',signal:AbortSignal.timeout(20000)});
        if(!res.ok)throw Error('unavailable');
        const snapshot=await res.json();
        if(!current())return;
        if(!Array.isArray(snapshot.orders)||snapshot.orders.some(r=>!uuid.test(r.id)||r.workId&&!uuid.test(r.workId)))throw Error('invalid');
        data=snapshot;failed=false;
        $('#read').textContent='讀取 '+new Date(data.readAt).toLocaleString('zh-TW',{timeZone:'Asia/Taipei'})+' · 每分鐘更新';
        $('#error').textContent='';draw();
      }catch{
        if(!current())return;
        failed=true;$('#error').textContent=data?'讀取失敗，保留上次資料。請重新讀取後再操作。':'無法核對原單與報工，請重新讀取。';
        if(!data){$('#read').textContent='尚未取得資料';detail.textContent='目前無法判斷單據數量。'}else draw();
      }finally{loading=false;$('#refresh').disabled=false}
    }
    const searchRows=()=>{selected='';query=q.value;draw()};
    if(globalThis.erpSearch)globalThis.erpSearch.bind(q,searchRows);
    else q.oninput=searchRows;
    filter.onchange=()=>{selected='';scope=filter.value;draw()};
    $('.switch').onclick=()=>$('#search').classList.toggle('open');
    $('#refresh').onclick=load;
    root.addEventListener('click',e=>{
      if(!current())return;
      const b=e.target.closest('button');if(!b)return;
      if(b.dataset.id){selected=b.dataset.id;$('#search').classList.remove('open');draw();return}
      const cmd=b.dataset.cmd,r=data?.orders.find(x=>x.id===selected);
      if(cmd==='clear'){globalThis.erpSearch?.cancel(q);q.value=query=selected=scope='';draw()}
      if(cmd==='timeline'&&uuid.test(selected)){
        if(!orders.some(o=>o.id===selected))return showToast('目前訂單清單找不到這筆原單，請重新同步 ERP 後再查看。','err');
        openOrderTimeline(selected);
      }
      if(cmd==='manager')setProgressCenterView('managerWork');
      if(failed||!r?.workId)return;
      if(cmd==='floor')openErpProductionOrder(r.workId);
      if(cmd==='pick')openWarehouseOrderTarget({id:r.workId,action:'pick'});
    });
    const refresh=()=>{if(!current()){stop();return}if(!document.hidden&&!root.activeElement?.matches('input,select'))load()};
    const interval=setInterval(refresh,60000);
    const stop=()=>{clearInterval(interval);document.removeEventListener('visibilitychange',refresh)};
    cleanup=stop;document.addEventListener('visibilitychange',refresh);load();
  }
  window.erpMes={allowed,mount,focus(id){selected=id;scope=query=''},reset(){cleanup?.();scope=query=selected=''}};
})();
