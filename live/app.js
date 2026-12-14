'use strict';
(()=>{
  const $=id=>document.getElementById(id);
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
  const fmt=n=>Number.isFinite(n)?n.toLocaleString('zh-TW'):'—';
  const modes=['all','line1','line2'];
  const query=new URLSearchParams(location.search);
  const office=query.get('view')==='office';
  const sections=['orders','incoming','supply','outings','announcements'];
  const role=session()[1];
  document.querySelector('[data-view=office]').hidden=['ai','production'].includes(role);
  if(office){
    document.title='LEMATEC LIVE｜辦公室綜合看板';
    document.body.classList.add('office');
    $('gate').querySelector('h1').textContent='正在讀取辦公室看板';
    $('gate').querySelector('p').textContent='核對出貨、採購、品管、外出及公告';
    if(role==='qc')document.querySelectorAll('nav a:not([data-view=office])').forEach(a=>a.hidden=true);
  }
  let mode=modes.includes(query.get('view'))?query.get('view'):'all';
  let rotate=query.get('rotate')==='1',snapshot=null,busy=false,page=0,pages=1,autopage=true,turn=0,last=0,failed=false,account='';
  const clock=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const stages=['生產中','待排程','待領料','待檢驗','待出貨'];
  function session(){try{return [localStorage.getItem('lt')||'',localStorage.getItem('lr')||''];}catch{return ['',''];}}
  function menu(){
    if(office){
      document.querySelector('[data-view=office]').setAttribute('aria-current','page');
      $('rotate').textContent=autopage?'暫停翻頁':'自動翻頁';
      $('rotate').setAttribute('aria-pressed',String(!autopage));
      return;
    }
    $('rotate').setAttribute('aria-pressed',String(rotate));
    $('rotate').textContent=rotate?'停止輪播':'輪播';
    document.querySelectorAll('[data-view]').forEach(a=>{
      if(a.dataset.view===mode)a.setAttribute('aria-current','page');else a.removeAttribute('aria-current');
    });
    document.body.classList.toggle('single',mode!=='all');
    const url=new URL(location.href);
    url.search=mode==='all'?'':'?view='+mode;
    if(rotate)url.searchParams.set('rotate','1');
    history.replaceState(null,'',url);
  }
  function choose(next){mode=next;page=turn=0;autopage=true;menu();draw();}
  document.querySelectorAll('[data-view]').forEach(a=>a.onclick=e=>{
    if(office||a.dataset.view==='office'||e.ctrlKey||e.metaKey||e.shiftKey)return;
    e.preventDefault();rotate=false;choose(a.dataset.view);
  });
  $('rotate').onclick=()=>{if(office)autopage=!autopage;else rotate=!rotate;menu();};
  $('prev').onclick=()=>{page=(page+pages-1)%pages;draw();};
  $('next').onclick=()=>{page=(page+1)%pages;draw();};
  $('page').onclick=()=>{autopage=!autopage;draw();};
  $('full').onclick=async()=>{
    try{
      if(document.fullscreenElement)await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    }catch{ $('full').textContent='請用裝置全螢幕'; }
  };
  document.addEventListener('fullscreenchange',()=>{$('full').textContent=document.fullscreenElement?'退出全螢幕':'全螢幕';});
  function stat(label,n){return '<div class="stat"><span>'+label+'</span><b>'+fmt(n)+'</b></div>';}
  function meter(n,total){
    if(!Number.isFinite(n)||!(total>0))return '';
    return `<progress aria-label="完成進度" max="${total}" value="${n}"></progress>`;
  }
  function duration(start){
    const min=Math.floor((Date.now()-start)/60000);
    if(!start||min<0||min>=720)return '計時待核對';
    return Math.floor(min/60)+' 時 '+String(min%60).padStart(2,'0')+' 分';
  }
  function label(b){
    return b.state==='review'?'待核對':b.state==='paused'?(b.reason||'已停表'):b.state==='done'?'待送檢':'作業中';
  }
  function panel(line,list){
    const num=line==='line1'?'一':'二',i=turn%Math.max(1,list.length),b=list[i];
    const head=`<div class="linehead"><h2>產線${num}</h2><b>${b?esc(label(b)):'無進行中批次'}</b>
      <small>${list.length>1?(i+1)+' / '+list.length+'　':''}${b?'批次 '+fmt(b.batch):'LINE 0'+line.at(-1)}</small></div>`;
    if(!b)return `<article data-state="idle">${head}<div class="empty"><div><h3>等待現場開工</h3><p>現場選擇產線並開始計時後，這裡會自動更新。</p></div><span class="digit">0${line.at(-1)}</span></div></article>`;
    const percent=b.planned>0?Math.floor(100*b.quantity/b.planned):null;
    const extra=b.startedAt?fmt(b.crew)+' 人　已作業 '+duration(b.startedAt):'剩餘 '+fmt(b.planned-b.quantity)+' 件';
    return `<article data-state="${esc(b.state)}">${head}
       <h3 class="${b.sku.length>24?'long':''}">${esc(b.sku||'料號待核對')}</h3>
       <div class="metadata"><span>${esc(b.number||'原單未編號')}</span><span>${extra}</span></div>
       <div class="amount"><span><small>本批完成　</small>${fmt(b.quantity)} / ${fmt(b.planned)} <small>件</small></span><strong>${fmt(percent)}%</strong></div>
       ${meter(b.quantity,b.planned)}</article>`;
  }
  function row(o,day){
    const due=o.due?.slice(0,10),past=due&&due<day;
    const recent=o.batches||[];
    const active=recent.filter(b=>b.state==='running');
    const state=o.state?label(o):o.review?'關聯待核對':o.shared?'共用組立單':
      recent.some(b=>b.state==='review')?'工時待核對':recent.some(b=>b.state==='done')?'待送檢':
      active.length?[...new Set(active.map(b=>b.line==='line1'?'產線一':b.line==='line2'?'產線二':'產線待核對'))].join('、'):
      recent.length?label(recent[0]):o.erpStatus==='生產中'?'未見計時':o.erpStatus;
    const color=/待核對|未見|待料/.test(state)?'warn':active.length||o.state==='running'?'good':'blue';
    const code=(s,cls)=>`<span class="${cls} ${String(s).length>20?'small':''}">${esc(s)}</span>`;
    return `<div class="row">
       <span class="${color}">${esc(state)}</span>${code(o.sku||'料號待核對','sku')}${code(o.number||'原單未編號','order')}
       <span class="meter">${meter(o.quantity,o.planned)}${o.quantity==null?'<span class="dim">'+(o.review?'數量待核對':'無報工數 · 需求 '+fmt(o.planned))+'</span>':fmt(o.quantity)+' / '+fmt(o.planned)}</span>
       <span class="date ${past?'risk':due===day?'warn':''}">${due?(past?'已逾期 ':due===day?'今日 ':'交期 ')+esc(due.slice(5).replace('-','/')):'未填交期'}</span></div>`;
  }
  const offsets={};
  $('office').onclick=e=>{
    const b=e.target.closest('[data-step]');
    if(!b)return;
    const key=b.dataset.step;
    offsets[key]=(offsets[key]||0)+1;
    draw();
    $('office').querySelector('[data-step="'+key+'"]')?.focus({preventScroll:true});
  };
  function drawOffice(){
    const {orders:o,incoming:i,supply:s,outings:t,announcements:a,day}=snapshot;
    const md=d=>d.slice(5,10).replace('-','/');
    const fault='<span class="warn">待更新</span>';
    const metric=(count,name,style='')=>`<span><b class="${style}">${fmt(count)}</b>${name}</span>`;
    const row=(name,info,style='')=>`<div class="brief"><strong title="${esc(name)}">${esc(name||'未編號')}</strong><span class="${style}">${esc(info)}</span></div>`;
    const dateTag=d=>!d?'未填交期':d<day?'逾期 '+md(d):d===day?'今日到期':md(d)+' 到期';
    const pane=(key,title,summary,rows,empty,size=4)=>{
      const n=Math.ceil(rows.length/size),pos=n?(offsets[key]||0)%n:0;
      const next=n>1?`<button data-step="${key}" aria-label="${title}下一頁">${pos+1} / ${n}　›</button>`:'';
      return `<section class="desk ${key}"><div class="deskhead"><h2>${title}</h2>${next}</div>
        ${summary?'<div class="totals">'+summary+'</div>':''}
        <div class="briefs">${rows.slice(pos*size,pos*size+size).join('')||'<div class="clear">'+empty+'</div>'}</div></section>`;
    };
    const shipping=o?.shipping?.slice().sort((x,y)=>Number(y.ready)-Number(x.ready)).map(r=>
      row(r.number,r.sent?(r.ready?'今日有出貨日 · 待核對':'今日已出貨'):dateTag(r.due),r.sent?(r.ready?'warn':'good'):r.due&&r.due<day?'risk':''))||[];
    const checks=[
      ...(o?.checks||[]).map(r=>row(r.number,r.status==='品檢異常'?'訂單複檢':'訂單待檢驗',r.status==='品檢異常'?'risk':'blue')),
      ...(i||[]).map(r=>row(r.number||'入料單','入料待檢 '+(r.received?md(r.received):''),'warn'))];
    const active=s?.filter(r=>['待送出','加工中'].includes(r.status)).length;
    const jobs=s?.map(r=>row(r.sku||r.number,r.status+(r.due?' · '+(r.stage?'本關':'')+(r.late?'逾期 ': ' ')+md(r.due):''),r.late?'risk':r.due===day?'warn':''))||[];
    const outside=t?.expected.map(at=>{
      if(!at)return '<span class="eta">未填返廠時間</span>';
      const d=new Date(at+28800000).toISOString().slice(0,10);
      return `<span class="eta ${at<Date.parse(snapshot.readAt)?'warn':''}">${at<Date.parse(snapshot.readAt)?'已超時 ':''}${d!==day?md(d)+' ':''}${clock.format(at).slice(0,5)}</span>`;
    })||[];
    const bulletins=a?.map(r=>`<div class="bulletin"><h3>${r.pinned?'<b>置頂</b>':''}${r.date?'<small>'+esc(md(r.date))+'</small>':''}${esc(r.title||'公司公告')}</h3><p>${esc(r.excerpt)}</p></div>`)||[];
    $('office').innerHTML=[
      pane('shipping','今日出貨',o?metric(o.shipped,'今日已出貨','good')+metric(o.ready,'全部待出貨'):fault,
        shipping,!o?'訂單資料暫時無法讀取':!o.shipping?'此角色僅顯示統計':'今日尚無出貨或待出貨單'),
      pane('supply','採購追蹤',s?metric(active,'進行中')+metric(s.filter(r=>r.late).length,'其中逾期','risk')+metric(s.length-active,'待處理'):fault,
        jobs,s?'供應鏈尚無待追蹤工作':'供應鏈資料暫時無法讀取'),
      pane('checks','品管待辦',(o?metric(o.checks.length,'訂單','blue'):'訂單 '+fault)+(i?metric(i.length,'入料','warn'):'入料 '+fault),
        checks,o&&i?'目前沒有待檢單':'尚無完整品管資料'),
      pane('outings','人員外出',t?metric(t.expected.length,'人在外')+metric(t.returned,'今日已返回（次）'):fault,
        outside,t?'目前無人在外':'外出資料暫時無法讀取',3),
      pane('announcements','公司公告','',bulletins,a?'目前沒有已發布公告':fault,1)
    ].join('');
    $('gate').hidden=true;$('office').hidden=false;
  }
  function draw(){
    if(!snapshot)return;
    if(office)return drawOffice();
    const {orders,day}=snapshot;
    const batches=orders.flatMap(o=>o.batches.map(b=>({...b,sku:o.sku||'',number:o.number,due:o.due})));
    const priority=['review','running','paused','done'];
    const byLine=line=>batches.filter(b=>b.line===line).sort((a,b)=>priority.indexOf(a.state)-priority.indexOf(b.state));
    let visible;
    if(mode==='all'){
      $('metrics').innerHTML=stages.map(stage=>stat(stage,orders.filter(o=>o.erpStatus===stage).length)).join('');
      $('lines').innerHTML=['line1','line2'].map(line=>panel(line,byLine(line))).join('');
      const rank=o=>(o.review&&o.erpStatus==='生產中')||o.batches.some(b=>b.state==='review')?0:o.batches.some(b=>b.state==='done')?1:
        o.erpStatus==='生產中'?2:o.erpStatus==='待排程'?3:4;
      visible=orders.filter(o=>['生產中','待排程'].includes(o.erpStatus)||o.due&&o.due.slice(0,10)<=day)
        .sort((a,b)=>rank(a)-rank(b)||(a.due||'9999').localeCompare(b.due||'9999'));
      const overdue=orders.filter(o=>o.due&&o.due.slice(0,10)<day).length;
      $('caption').textContent='生產與交期';
      $('scope').textContent='未結訂單逾期 '+overdue+' 筆　·　依原單顯示累計 / 需求';
    }else{
      visible=byLine(mode);
      $('metrics').innerHTML=priority.map((k,i)=>stat(['待核對','作業中','已停表','待送檢'][i],visible.filter(b=>b.state===k).length)).join('');
      $('lines').innerHTML=panel(mode,visible);
      $('caption').textContent=(mode==='line1'?'產線一':'產線二')+' · 批次進度';
      $('scope').textContent='按最近一次開工產線顯示　·　件數為整批累計';
    }
    pages=Math.max(1,Math.ceil(visible.length/4));page%=pages;
    $('pages').hidden=pages===1;
    $('page').textContent=(page+1)+' / '+pages+(autopage?' · 暫停':' · 繼續');
    $('rows').innerHTML=visible.slice(page*4,page*4+4).map(o=>row(o,day)).join('')||
      '<div class="noRows">'+(mode==='all'?'目前沒有待排程、生產中或到期的訂單':'目前沒有此產線的未交接批次')+'</div>';
    $('gate').hidden=true;document.querySelector('main').hidden=false;
  }
  function blocked(title,message,login){
    $('office').hidden=true;$('office').replaceChildren();
    snapshot=null;document.querySelector('main').hidden=true;
    for(const id of ['metrics','lines','rows','scope','caption','sync'])$(id).replaceChildren();
    $('gate').hidden=false;$('gate').querySelector('h1').textContent=title;$('gate').querySelector('p').textContent=message;
    $('login').hidden=!login;$('retry').hidden=login;$('notice').hidden=true;$('connection').textContent=login?'尚未連線':'更新失敗';
  }
  function update(){
    const now=Date.now();$('clock').textContent=clock.format(now);
    if(!snapshot)return;
    const stale=failed||!navigator.onLine||now-last>60000;
    $('notice').hidden=!stale;
    $('notice').textContent='連線或更新異常，保留上次資料，正在自動重試。';
    $('connection').textContent=stale?'資料待更新':'已連線';$('connection').className=stale?'warn':'good';
    if(office&&!stale&&sections.some(k=>snapshot[k]===null)){
      $('connection').textContent='部分資料待更新';$('connection').className='warn';
    }
    $('sync').textContent='台灣時間 '+snapshot.day+'　·　最後同步 '+clock.format(Date.parse(snapshot.readAt))+
      (office?'　·　出貨依 ERP 實際出貨日統計，不含 C 端專區':'　·　非蝦皮未結訂單');
  }
  async function refresh(){
    if(busy||document.hidden)return;
    const [token,role]=session();
    if(!token||!role)return blocked('請先登入 ERP','登入後從「看板」分頁選擇要顯示的看板。',true);
    const key=JSON.stringify([token,role]);
    if(account&&account!==key){location.reload();return;}
    account=key;busy=true;
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),18000);
    try{
      const res=await fetch('https://green-wave-c22f.vic-e93.workers.dev/api/workstation/'+(office?'office':'live'),{
        cache:'no-store',headers:{Authorization:'Bearer '+token,'X-ERP-Role':role},signal:abort.signal});
      if(res.status===401||res.status===403)return blocked('無法查看此看板',res.status===401?'登入已失效，請回 ERP 重新登入。':'目前角色無權限，請返回 ERP。',true);
      if(!res.ok)throw Error();
      const data=await res.json();
      if(!Number.isFinite(Date.parse(data.readAt))||!data.day)throw Error();
      if(office?sections.some(k=>!(k in data))||sections.every(k=>data[k]===null):
        !Array.isArray(data.orders)||!data.orders.every(o=>stages.includes(o.erpStatus)&&Array.isArray(o.batches)))throw Error();
      if(key!==JSON.stringify(session()))return location.reload();
      snapshot=data;last=Date.now();failed=false;draw();
    }catch{
      failed=true;
      if(!snapshot)blocked('暫時無法讀取看板','請檢查網路，系統也會自動重試。',false);
    }finally{clearTimeout(timer);busy=false;update();}
  }
  $('retry').onclick=refresh;
  window.addEventListener('storage',e=>{
    if(['lt','lr',null].includes(e.key)){blocked('登入已變更','請重新登入。',true);location.reload();}
    else if(e.key==='erp-work-changed')refresh();
  });
  document.addEventListener('visibilitychange',refresh);
  window.addEventListener('online',refresh);window.addEventListener('offline',update);
  window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
  setInterval(()=>{
    if(document.hidden||!snapshot)return;
    if(office){
      if(!autopage)return;
      $('office').querySelectorAll('[data-step]').forEach(b=>{const k=b.dataset.step;offsets[k]=(offsets[k]||0)+1;});
    }else{turn++;if(autopage)page=(page+1)%pages;}
    draw();
  },12000);
  setInterval(()=>{if(!office&&rotate&&snapshot&&!document.hidden)choose(modes[(modes.indexOf(mode)+1)%3]);},30000);
  setInterval(refresh,30000);setInterval(update,1000);
  menu();update();refresh();
})();
