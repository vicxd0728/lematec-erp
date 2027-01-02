// MES uses the same work-order commands and receipts as ERP and the floor.
(()=>{
'use strict';
const $=id=>document.getElementById(id);
const roles={vic:'Vic',manager:'廠長',production:'生管',purchase:'採購',warehouse:'倉管',qc:'品管'};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const key=id=>String(id||'').replaceAll('-','').toLowerCase();
const esc=value=>String(value??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const fmt=n=>Number.isFinite(n)?n.toLocaleString('zh-TW',{maximumFractionDigits:6}):'—';
const link=(url,label,primary=false)=>{
  const station=url.startsWith('/manager/')?'https://manager.lematec-erp.pages.dev':
    url.startsWith('/workstation/')?'https://floor.lematec-erp.pages.dev':'';
  return '<a href="'+esc(station+url)+'"'+(station?' target="_top"':'')+' class="'+(primary?'primary':'')+'">'+esc(label)+'</a>';
};
const tz={timeZone:'Asia/Taipei'},clock=new Intl.DateTimeFormat('zh-TW',{...tz,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const dayFormat=new Intl.DateTimeFormat('sv-SE',tz);
const dayOf=date=>dayFormat.format(date);
const dateTime=value=>Number.isFinite(Date.parse(value))?dayOf(new Date(value)).slice(5)+' '+clock.format(new Date(value)):'待核對';
const lines={line1:'產線一',line2:'產線二',line3:'產線三'};
const states={ready:'待開工',running:'生產中',paused:'已暫停',review:'待核對',done:'待送檢',handedOff:'已送檢',shortClosed:'部分結案',unassigned:'待派工'};
const kinds={assembly:'組立',domestic:'國內',overseas:'國外'};
const bar=(q,n)=>Number.isFinite(q)&&Number.isFinite(n)&&n>0?'<progress aria-label="完成件數" value="'+Math.min(q,n)+'" max="'+n+'"></progress>':'';
function session(){
  try{
    const role=localStorage.getItem('lr'),token=localStorage.getItem('lt');
    if(!token||!Object.hasOwn(roles,role))return null;
    if(['vic','manager'].includes(role)&&sessionStorage.getItem('lematec_admin_pin_verified_'+role)!=='1')return null;
    return {role,token};
  }catch{return null;}
}
const user=session(),role=user?.role,lead=['vic','manager'].includes(role),planner=lead||role==='production',qc=role==='qc';
globalThis.erpUsage?.start(()=>!locked&&user&&session()?.token===user.token&&session()?.role===role?{...user,feature:'mesApp'}:null);
const views=qc?{tasks:'我的待辦'}:{overview:'全廠總覽',...(planner?{plan:'排程派工'}:{}),actual:'產線實績',tasks:lead?'異常追蹤':'我的待辦'};
const query=new URLSearchParams(location.search);
let view=Object.hasOwn(views,query.get('view'))?query.get('view'):qc?'tasks':'overview';
let selected=query.get('order')||'',filter='',today='',orders=[],jobs=[],cases=[],plans=new Map(),taskError=false,planError=false,loading=false,again=false,locked=false;
const missing=r=>r.material==='shortage'||r.material==='partial'&&r.short===true;
const late=r=>!!r.due&&r.due<today&&!['已完成','已取消','已結案'].includes(r.status);
const currentCases=r=>cases.filter(c=>key(c.orderId)&&(key(c.orderId)===key(r.id)||key(c.orderId)===key(r.workId)));
const plan=r=>plans.get(r.workId);
const conflict=r=>{
  if(!planner||planError||!r.workId||!['待排程','待領料','生產中'].includes(r.workStatus))return false;
  const p=plan(r),parent=plans.get(r.id);
  return !p||p.erpStatus!==r.workStatus||p.planned!==r.planned||
    !!(p.sku&&r.sku&&String(p.sku).trim().toUpperCase()!==String(r.sku).trim().toUpperCase())||!!(parent&&((parent.linkedAssembly?.id||r.id)!==r.workId))||
    !!(p.progress?.quantity!=null&&r.done!=null&&p.progress.quantity!==r.done);
};
const directIssue=r=>['待領料','待排程'].includes(r.workStatus)&&['domestic','overseas'].includes(plan(r)?.kind||r.kind)&&/^S-/i.test(plan(r)?.sku||r.sku||'');
const pendingIssue=r=>r.workStatus==='待領料'||r.workStatus==='待排程'&&plan(r)?.issueState==='pending';
const uncertain=r=>r.review||conflict(r)||!r.sku||['unknown','review','issued_pending_sync'].includes(r.material)||
  r.workStatus==='生產中'&&['pending','unknown'].includes(plan(r)?.issueState);
const active=r=>r.batches.some(b=>b.state==='running');
const shared=r=>!!r.stockConflict?.length;
const urgent=r=>shared(r)||uncertain(r)||missing(r)||r.rework>0||late(r);
function stage(r){
  if(conflict(r))return '排程與原單待核對';
  if(r.review)return '報工待核對';
  if(r.rework>0)return '返工 '+fmt(r.rework)+' 件';
  if(r.material==='partial')return (r.short?'部分缺料':'可補領')+' · 可組 '+fmt(r.capacity)+' 件';
  if(missing(r))return '缺料 · 追供應';
  if(!r.sku)return '料號待核對';
  if(r.workStatus==='生產中'&&['pending','unknown'].includes(plan(r)?.issueState))return '生產中 · 領料待核對';
  if(r.material==='review'||r.material==='unknown'||r.material==='issued_pending_sync')return r.material==='issued_pending_sync'?'領料待同步':'備料待核對';
  if(directIssue(r))return '領齊直接待出貨';
  if(pendingIssue(r))return '待倉管發料';
  if(r.workStatus==='待排程'){
    if(plan(r)?.floorPlan)return '已排開工';
    return plan(r)?.issueState==='issued'?'已領料 · 待安排':'待核對領料';
  }
  if(r.workStatus==='生產中'&&r.planned>0&&r.done===r.planned)return r.sent===r.planned?'已送檢 · 核對原單':'完工待送檢';
  return r.workStatus||r.status;
}
function warn(message){$('notice').hidden=!message;$('notice').textContent=message;}
let selectVisible=null;
function clearData(){
  selectVisible=null;
  closePlanning();
  if(locked){
    closeCase();
    $('case-receipt').replaceChildren();$('case-receipt').hidden=true;
  }
  orders=[];jobs=[];cases=[];plans.clear();$('workspace').hidden=true;
  for(const k of ['rows','detail','stats','lines','shortcuts','tabs'])$(k).replaceChildren();
  $('stamp').textContent='';
}
function check(){
  const now=session();
  if(!locked&&user&&now?.token===user.token&&now.role===role)return true;
  locked=true;clearData();$('role').textContent='';$('refresh').disabled=true;
  $('mes-login').hidden=false;
  warn('請使用有權限的 ERP 帳號登入，確認身分後會回到 MES。');return false;
}
async function read(path){
  const res=await fetch('https://green-wave-c22f.vic-e93.workers.dev/api/'+path,{
    headers:{Authorization:'Bearer '+user.token,'X-ERP-Role':role},cache:'no-store',signal:AbortSignal.timeout(20000)
  });
  if(!res.ok)throw Error(res.status===401||res.status===403?'auth':'read');
  return res.json();
}
function outsideDetail(r){
  if(r.outside===null)return '<p>供應進度暫時無法核對</p>';
  if(!Array.isArray(r.outside))return '';
  if(!r.outside.length)return missing(r)?'<p>缺料尚無關聯工作，請洽廠長或採購。</p>':'';
  return '<div class="block"><b>外包與到料 · 預計時間不等於可用庫存</b>'+r.outside.map(x=>{
    const late=x.stock_at&&r.due&&dayOf(new Date(x.stock_at))>r.due;
    const source=key(x.order_id)===key(r.id)?r.number:r.workNo;
    return '<p>'+esc(source)+' · '+esc(x.number)+' · '+esc(x.sku)+' · '+esc(x.fulfillment?[x.fulfillment.label,...x.fulfillment.risks].join(' · '):x.status==='待品檢'?'待核對品檢與入庫':x.status)+
      ' · '+(x.quantity==null?'未分配':'分配 '+fmt(x.quantity)+' '+esc(x.unit))+'<small>'+(x.fulfillment?.state==='stocked'?'本批入庫 '+fmt(x.fulfillment.quantity)+' · '+dateTime(x.fulfillment.at):esc(x.step)+' · 後續 '+fmt(x.remaining)+' 站 · 回廠 '+dateTime(x.return_at)+
      ' · 預計入庫 '+dateTime(x.stock_at)+(late?' · 晚於交期':''))+'</small></p>';
  }).join('')+'</div>';
}
function validRows(a){
  return Array.isArray(a)&&a.every(r=>uuid.test(r.id))&&new Set(a.map(r=>key(r.id))).size===a.length;
}
async function load(passive=false){
  if(!check())return;
  // A wake-up or polling tick can share an active read. A mutation still queues a fresh read.
  if(loading){if(passive!==true)again=true;return;}
  loading=true;$('refresh').disabled=true;$('stamp').textContent='更新中…';
  try{
    const [m,t,p]=await Promise.allSettled([qc?null:read('workstation/mes'),read('manager/'+(lead?'cases':'tasks')),planner?read('workstation/orders?planning=1'):null]);
    if(!check())return;
    if([m,t,p].some(result=>result.reason?.message==='auth'))throw Error('auth');
    const a=m.value,b=t.value,c=p.value;
    taskError=b?.synthetic!==false||b.source!=='erp'||!validRows(b.cases)||b.cases.some(x=>!uuid.test(x.orderId)||!Number.isSafeInteger(x.version));
    if(qc&&taskError||!qc&&(!validRows(a?.orders)||a.orders.some(r=>r.workId&&!uuid.test(r.workId)||!Array.isArray(r.batches)||!Array.isArray(r.lines))))throw Error('invalid');
    const readAt=new Date(qc?b.updatedAt:a.readAt);
    if(!Number.isFinite(+readAt))throw Error('invalid');
    today=dayOf(readAt);
    planError=planner&&(!validRows(c?.orders)||c.reportPeriod?.day&&c.reportPeriod.day!==today);
    plans=new Map((!planner||planError?[]:c.orders).map(r=>[r.id,r]));
    cases=(taskError?[]:b.cases).filter(x=>x.status!=='已結案').sort((x,y)=>(x.due||'9999').localeCompare(y.due||'9999'));
    orders=qc?[]:a.orders;
    // An order and its linked assembly share one execution. Prefer the actual production row.
    const byWork=new Map();
    for(const r of orders)if(r.workId&&(!byWork.has(r.workId)||r.id===r.workId))byWork.set(r.workId,r);
    jobs=[...byWork.values()].filter(r=>!['已完成','已取消'].includes(r.workStatus)&&!directIssue(r)&&!(r.kind!=='assembly'&&r.supply?.length));
    $('role').textContent=roles[role];$('day').textContent=today.replaceAll('-',' / ')+'　台北';
    $('stamp').textContent=clock.format(readAt)+' 讀取';
    warn([taskError?'待辦未能讀取，請重新讀取後再交辦。':'',planError?'開工計畫未能讀取，請重試後再安排。':''].filter(Boolean).join(' '));
    $('workspace').hidden=false;draw();
  }catch(error){
    if(!check())return;
    clearData();$('mes-login').hidden=error.message!=='auth';
    warn(error.message==='auth'?'權限或登入狀態已變更，請重新登入。':'無法核對最新資料，請重新讀取。暫停顯示工單與操作入口。');
  }finally{
    loading=false;$('refresh').disabled=locked;
    if(again){again=false;load();}
  }
}
const metric=(id,label,n,hint,risk=false)=>'<button data-filter="'+id+'" aria-pressed="'+(filter===id)+'"><span class="pair">'+label+'<strong class="'+(risk&&n?'risk':'ok')+'">'+fmt(n)+'</strong></span><small>'+hint+'</small></button>';
function draw(){
  $('tabs').innerHTML=Object.entries(views).map(([k,label])=>'<button data-view="'+k+'" '+(view===k?'aria-current="page"':'')+'>'+label+(k==='tasks'&&!taskError?' · '+cases.length:'')+'</button>').join('');
  $('heading').textContent=({overview:'生產協調',plan:'排程與派工',actual:'產線與批次',tasks:lead?'未結異常':'部門待辦'})[view];
  $('shortcuts').innerHTML=(lead?link('/manager/','廠長工作站'):'')+(planner?link('/workstation/','現場工作站'):'')+(qc?link('/?progress=qc','ERP 品管'):'');
  const task=view==='tasks',scope=task?cases:view==='overview'?orders:jobs.filter(r=>view==='plan'?['待排程','生產中','待領料'].includes(r.workStatus):r.batches.length||r.done!=null||r.review||r.workStatus==='生產中');
  const affected=new Set(orders.filter(missing).map(r=>r.workId||r.id)).size;
  const metrics=task?[
    ['all','未結案',()=>true,'依處理期限排列'],['late','已逾期',late,'已超過處理期限',true],
    ['today','今日到期',r=>r.due===today,'今天應回覆',true],['verify','待驗證',r=>r.status==='待驗證','等待確認處置結果']
  ]:view==='overview'?[
    ['all','原單',()=>true,'含客戶單與組立單'],['missing','缺料原單',missing,'對應 '+affected+' 張生產工單',true],
    ['late','交期已過',late,'不含已完成訂單',true],['review','待核對',uncertain,'料號、領料、排程或報工',true]
  ]:view==='plan'?[
    ['all','生產工單',()=>true,'關聯組立單計一次'],['pending','待領料',r=>r.workStatus==='待領料','依原單狀態',true],
    ['ready','未排開工',r=>!uncertain(r)&&r.workStatus==='待排程'&&['issued','partial'].includes(plan(r)?.issueState)&&!plan(r)?.floorPlan,'已核對領料'],['run','生產中',r=>r.workStatus==='生產中','依原單狀態']
  ]:[
    ['all','實績工單',()=>true,'含待核對工單'],['run','運轉中',active,'有計時中的批次'],['handoff','待送檢',r=>r.batches.some(b=>b.state==='done'),'有已完工批次'],['review','待核對',r=>r.review||r.rework>0,'含返工',true]
  ];
  if(view==='overview'||view==='plan'){
    if(view==='overview')metrics.push(['waiting','待領料',r=>r.status==='待領料','尚待倉管發料'],['run','生產中',r=>r.status==='生產中','含暫停與組裝中']);
    if(filter==='shared'||orders.some(shared))metrics.push(['shared','共用不足',shared,'合計缺口，與單筆缺料可重疊',true]);
    metrics.push(['scheduled','待排程',r=>(view==='plan'?r.workStatus:r.status)==='待排程','含已領齊和分批領料'],
      ['partial','部分領料',r=>r.material==='partial','可先計時，補齊後送檢',true]);
  }
  const term=$('query').value.trim().toLowerCase();
      const accepts=globalThis.erpSearch?.matcher(term);
  const searched=!term?scope:scope.filter(r=>r.stockConflict?.some(g=>String(g.code).toLowerCase().includes(term))||(accepts?accepts(r.number,r.sku,r.workNo,r.orderNumber,r.owner,r.issue,...(r.lines||[]).map(l=>l.code),...(r.supply||[]).map(x=>x.number)):[r.number,r.sku,r.workNo,r.orderNumber,r.owner,r.issue,...(r.lines||[]).map(l=>l.code),...(r.supply||[]).map(x=>x.number)].join(' ').toLowerCase().includes(term)));
  const unavailable=k=>planError&&view==='plan'&&['pending','ready'].includes(k);
  if(unavailable(filter))filter='';
  $('stats').innerHTML=task&&taskError?'':metrics.map(([k,label,test,hint,red])=>metric(k,label,unavailable(k)?null:searched.filter(test).length,hint,red)).join('');
  for(const b of $('stats').children)b.disabled=!!unavailable(b.dataset.filter);
  $('lines').innerHTML=view!=='actual'?'':Object.entries(lines).map(([k,name])=>{
    const batches=searched.filter(r=>!r.review).flatMap(r=>r.batches.filter(b=>b.line===k));
    const count=batches.filter(b=>b.state==='running').length;
    const sum=f=>batches.every(b=>Number.isFinite(b[f]))?batches.reduce((s,b)=>s+b[f],0):null;
    return '<button data-filter="'+k+'" aria-pressed="'+(filter===k)+'"><span class="pair">'+name+'<b class="ok">'+count+' 批運轉中</b></span><small>可核對批次 '+batches.length+' 批 · 已報工 '+fmt(sum('done'))+' / '+fmt(sum('planned'))+' 件</small>'+bar(sum('done'),sum('planned'))+'</button>';
  }).join('');
  const test=Object.hasOwn(lines,filter)?r=>!r.review&&r.batches.some(b=>b.line===filter&&b.state==='running'):metrics.find(m=>m[0]===filter)?.[2]||(()=>true);
  const rows=searched.filter(test);
  if(!task)rows.sort((x,y)=>view==='plan'?(plan(x)?.daily?.plan?.assignment?.rank??1000)-(plan(y)?.daily?.plan?.assignment?.rank??1000)||(plan(x)?.floorPlan?.startAt||'9999').localeCompare(plan(y)?.floorPlan?.startAt||'9999')||(x.due||'9999').localeCompare(y.due||'9999'):Number(urgent(y))-Number(urgent(x))||(x.due||'9999').localeCompare(y.due||'9999'));
  if(!selected&&rows.length)selected=rows[0].id;
  const row=rows.find(r=>r.id===selected);
  const noData=task&&taskError?'待辦讀取失敗，請重新讀取。':planError&&view==='plan'&&['pending','ready'].includes(filter)?'尚未取得領料與排程資料。':'沒有符合的紀錄。';
  $('query').dataset.findTotal=task&&taskError?'unknown':rows.length;
  const unitCount=new Set(orders.map(r=>r.number).filter(Boolean)).size;
  const excluded=view==='plan'?orders.length-scope.length:0;
  const reasons={};
  if(excluded){
    const included=new Set(scope.map(r=>r.id));
    for(const r of orders)if(!included.has(r.id)){
      const label=!r.workId?'工單待核':r.id!==r.workId||r.kind!=='assembly'&&r.supply?.length?'關聯合併':directIssue(r)?'直接領料':'非派工階段';
      reasons[label]=(reasons[label]||0)+1;
    }
  }
  const explanation=excluded?' · 合併或排除 '+excluded+' 筆（'+Object.entries(reasons).map(([label,n])=>label+' '+n).join('、')+'）':'';
  $('count').textContent=task&&taskError?'待辦未取得':rows.length+' / '+scope.length+(task?' 件異常 · 期限近的在前':view==='overview'?' 筆明細 · '+unitCount+' 個已填單號 · 優先顯示異常':view==='plan'?' 張工單 · 未結 '+orders.length+' 筆明細'+explanation:' 張工單 · 已合併關聯報工');
  const scroll=$('rows').scrollTop;
  $('rows').innerHTML=rows.map(r=>'<button class="row" data-select="'+esc(r.id)+'" aria-pressed="'+(row===r)+'">'+(task?caseRow(r):orderRow(r))+'</button>').join('')||'<p class="empty">'+noData+'</p>';
  $('rows').scrollTop=scroll;
  const showDetail=row=>{$('detail').innerHTML=row?(task?caseDetail(row):detail(row))+'<button class="back">返回清單 ↑</button>':'<p class="empty">'+(selected?'原紀錄不在目前清單，請清除篩選或重新核對原單。':noData)+'</p>';};
  showDetail(row);
  // Full refresh replaces this closure and its list. Selection changes only the detail pane.
  selectVisible=(id,button)=>{
    if(!$('rows').contains(button))return false;
    const chosen=rows.find(r=>r.id===id);
    if(!chosen)return false;
    $('rows').querySelector('[aria-pressed=true]')?.setAttribute('aria-pressed','false');
    button.setAttribute('aria-pressed','true');
    showDetail(chosen);
    return true;
  };
}
function caseRow(r){
  return '<span><b>'+esc(r.orderNumber)+'</b><small>'+esc(r.owner)+'</small></span><span>'+esc(r.status)+'<small class="'+(late(r)?'risk':'')+'">'+esc(r.due||'未填期限')+'</small></span><span>'+esc(r.issue)+'</span>';
}
function staffLine(a){
  return a?'<small>順位 '+fmt(a.rank)+' · '+esc(lines[a.line]||'待核對')+' · '+esc(a.lead)+' · 預計 '+fmt(a.crew)+' 人</small>':'';
}
function orderRow(r){
  const p=plan(r),work=view!=='overview';
  return '<span><b>'+esc(work?r.workNo||r.number:r.number)+'</b><small>'+esc(r.sku||'料號待核對')+' · '+esc(work?'工單':kinds[r.kind])+'</small>'+staffLine(p?.daily?.plan?.assignment)+'</span>'+
    '<span class="'+(urgent(r)?'risk':'ok')+'">'+esc(stage(r))+(shared(r)?'<small class="risk">共用不足 · '+r.stockConflict.length+' 項</small>':'')+(r.outside?.length?'<small>到料追蹤 '+r.outside.length+' 筆 · '+esc(r.outside.find(x=>x.fulfillment?.risks?.length)?.fulfillment.risks.join('、')||r.outside[0].fulfillment?.label||r.outside[0].status||'待查')+'</small>':'')+'<small class="'+(late(r)?'risk':'')+'">'+(view==='plan'&&!conflict(r)&&p?.floorPlan?'開工 '+dateTime(p.floorPlan.startAt):(late(r)?'逾期 ':'交期 ')+esc(r.due||'未填'))+'</small></span>'+
    '<span>'+fmt(r.done)+' / '+fmt(r.planned)+' 件'+bar(r.done,r.planned)+'<small>'+esc(r.status)+(r.workId&&r.workId!==r.id?' · 連結組立':'')+'</small></span>';
}
function caseDetail(c){
  const eta=c.activity?.filter(e=>e.supplierEta).at(-1)?.supplierEta;
  const reply=c.activity?.filter(e=>e.type==='回覆結果').at(-1);
  return '<div class="item"><div class="pair"><b>'+esc(c.orderNumber)+'</b><span class="tag">'+esc(c.status)+'</span></div><h3>'+esc(c.issue)+'</h3><p class="'+(late(c)?'risk':'')+'">'+esc(c.owner)+' · '+esc(c.due||'日期待定')+(late(c)?' 已逾期':' 前處理')+'</p><p>'+esc(c.next)+'</p>'+
    (c.reviewAt?'<small>下次檢視 '+esc(c.reviewAt.replace('T',' '))+'</small>':'')+
    (eta?'<small>供應商預計回廠 '+esc(eta)+'</small>':'')+
    (reply?'<p class="block">'+esc(reply.actor)+'回覆 · '+esc(reply.text)+'</p>':'')+
    '<div class="actions"><button class="primary" data-case="'+esc(c.id)+'">'+(lead?'追蹤與驗證':'接手或回覆')+'</button>'+
    link('/manager/?'+(lead?'':'view=tasks&')+'case='+encodeURIComponent(c.id),'工作站紀錄 ↗')+
    (!qc&&uuid.test(c.orderId)?link('/?order='+c.orderId+'&action=order','交辦來源單'):'')+'</div></div>';
}
function batchClock(b){
  const s=Math.floor(b.activeMs/1000);
  const time=Number.isFinite(b.activeMs)?Math.floor(s/3600)+' 小時 '+Math.floor(s/60)%60+' 分 '+s%60+' 秒':'待核對';
  const crew=b.crew?'目前 '+b.crew+' 人':b.lastCrew?'上次 '+b.lastCrew+' 人':'人數未記錄';
  return crew+' · 作業工時 '+time;
}
function detail(r){
  const w=r.workId,linked=w&&w!==r.id,p=plan(r),list=currentCases(r),eligible=['待領料','待排程','生產中'].includes(r.workStatus);
  const ok=w&&!conflict(r)&&!r.review&&eligible;
  let html='<div class="pair"><small>'+esc(kinds[r.kind])+' · '+esc(r.number)+'</small><span class="tag">'+esc(r.status)+'</span></div><h2>'+esc(r.sku||'料號待核對')+'</h2><p class="'+(late(r)?'risk':'')+'">交期 '+esc(r.due||'未填')+(late(r)?' · 已逾期':'')+'</p>';
  if(linked)html+='<p class="block">由組立單 <b>'+esc(r.workNo)+'</b> 執行 · '+esc(r.workStatus)+'<small>下方報工與送檢同屬這張組立單。</small></p>';
  html+='<div class="nums">'+[['需求',r.planned],['已報工',r.done],['已送檢',r.sent]].map(([name,n])=>'<div><small>'+name+' / 件</small><b>'+fmt(n)+'</b></div>').join('')+'</div>'+bar(r.done,r.planned);
  html+='<div class="'+(urgent(r)?'warning':'block')+'"><b>'+esc(stage(r))+'</b>'+(r.reason?'<small>'+esc(r.reason)+'</small>':'')+r.lines.map(l=>'<div class="item"><b>'+esc(l.code)+'</b> · '+(r.material==='partial'?'待領 '+fmt(l.needed)+' · ':'')+'缺 '+fmt(l.missing)+'<small>需求 '+fmt(l.needed)+' · 可用 '+fmt(l.stock)+'</small></div>').join('')+'</div>';
  if(r.supply?.length)html+='<p>關聯分配 · '+r.supply.map(l=>esc(l.number)+' × '+fmt(l.qty)).join('、')+'</p>';
  if(shared(r))html+='<div class="warning"><b>共用不足 · 先確認領料順序</b>'+r.stockConflict.map(g=>'<p>'+esc(g.code)+' · 本筆需 '+esc(g.own)+' · '+esc(g.count)+' 筆合需 '+esc(g.total)+'／可用 '+esc(g.available)+' · 合計缺 '+esc(g.gap)+'</p>').join('')+'<small>合計缺口不可逐筆相加，未預留庫存。</small></div>';
  if(r.material==='partial')html+='<p>實領可組 '+fmt(r.capacity)+' 件。補領前可計時與回報進度，不可送檢。</p>'+r.lines.map(l=>'<p>'+esc(l.code)+' 待領 '+fmt(l.needed)+' · 缺 '+fmt(l.missing)+'</p>').join('');
  html+=outsideDetail(r);
  if(p&&!conflict(r)){
    if(p.floorPlan)html+='<p>預計開工 '+dateTime(p.floorPlan.startAt)+'</p><small>最晚發料 '+dateTime(p.floorPlan.issueBy)+'</small>';
    if(p.daily)html+='<p>今日報工 '+fmt(p.daily.quantity)+' / '+fmt(p.daily.target)+' 件</p>'+staffLine(p.daily.plan?.assignment);
  }
  if(r.batches.length&&!r.review)html+='<h3>批次實績</h3>'+r.batches.map(b=>'<div class="pair item"><b>'+esc(lines[b.line]||'未指定產線')+' · 第 '+fmt(b.number)+' 批</b><span>'+esc(states[b.state]||'待核對')+' '+fmt(b.done)+' / '+fmt(b.planned)+(b.estimatePct==null?'':'<small>本批估計 '+fmt(b.estimatePct)+'%</small>')+'<small>'+esc(batchClock(b))+'</small></span></div>').join('');
  const links=[];
  const waiting=missing(r)&&r.material!=='partial'||pendingIssue(r);
  if(ok&&planner&&!directIssue(r)&&!(r.kind!=='assembly'&&r.supply?.length)&&!planError&&p)links.push('<button type="button" data-plan="'+esc(w)+'" class="'+(!waiting&&!uncertain(r)?'primary':'')+'">'+(waiting?'查看排程':role==='production'?'安排今日工作':'安排與派工')+'</button>');
  if(ok&&!directIssue(r)&&['待排程','生產中'].includes(r.workStatus)&&planner)links.push(link('/workstation/?order='+w,'現場工單'));
  if(ok&&(r.material==='partial'||['待領料','待排程'].includes(r.workStatus))&&['warehouse','purchase','vic','manager'].includes(role)&&p?.issueState!=='issued'&&!['review','unknown','issued_pending_sync'].includes(r.material))links.push(link('/?order='+w+'&action=pick','領料核對',role==='warehouse'));
  if(w&&!conflict(r)&&['warehouse','purchase','vic','manager'].includes(role))links.push(link('/?progress=supply&sourceOrder='+w,'供應鏈追蹤',role==='purchase'||missing(r)&&lead));
  links.push(link('/?order='+r.id+'&action=order','原單進度'));
  if(linked)links.push(link('/?order='+w+'&action=order','組立進度'));
  html+='<div class="actions">'+links.join('')+'</div><small>「—」表示尚無可核對的數字。送檢後由品管判定。</small>';
  if(!taskError){
    html+='<h3>'+(lead?'相關未結異常':'本部門待辦')+' · '+list.length+'</h3>'+list.map(caseDetail).join('');
    if(lead&&ok)html+='<div class="actions"><button data-assign="'+esc(w)+'">'+(list.length?'交辦其他異常':'交辦異常')+'</button></div>';
  }
  return html;
}
// The selected row can be a customer order. Only its verified production UUID may receive work.
const dialog=$('planning'),panel=$('plan-content'),result=$('plan-result');
const pendingKey='mes-planning-v1:'+role;
let planningId='',generation=0,saving=false;
const planTypes={'daily-plan':'今日目標',dispatch:'派工','plan-order':'開工排程','clear-order-plan':'取消排程'};
const targetFor=type=>['plan-order','clear-order-plan'].includes(type)?'view=floor':'planning=1';
function closePlanning(){
  generation++;planningId='';saving=false;snapshot=null;
  dialog.close();panel.replaceChildren();result.replaceChildren();
}
$('plan-close').onclick=()=>{if(!saving)closePlanning();};
dialog.oncancel=e=>{e.preventDefault();if(!saving)closePlanning();};
function feedback(text,problem=false){
  result.className=problem?'risk':'ok';result.textContent=text;
}
function retryRead(text){
  panel.innerHTML='<button type="button" data-recheck>重新核對工單</button>';
  feedback(text,true);
}
function pendingPlan(){
  const raw=sessionStorage.getItem(pendingKey);
  if(!raw)return null;
  const cmd=JSON.parse(raw);
  if(!uuid.test(cmd.orderId)||!uuid.test(cmd.requestId)||cmd.workUnitId!==cmd.requestId||
    !Object.hasOwn(planTypes,cmd.type)||cmd.type==='dispatch'&&!lead)throw Error('pending');
  return cmd;
}
function showPending(cmd){
  const job=jobs.find(r=>r.workId===cmd.orderId);
  const qty=cmd.batchQuantity??cmd.target;
  panel.innerHTML='<h3>'+esc(job?.workNo||job?.number||cmd.orderId)+'</h3><p>'+planTypes[cmd.type]+
    (qty?' · '+fmt(qty)+' 件':'')+'</p><button class="primary" data-resume>續接原回執</button>';
  feedback('尚未確認結果。請以原操作編號續接，避免重複登記。',true);
}
async function planSnapshot(id){
  const [data,floor]=await Promise.all(['planning=1','view=floor'].map(mode=>read('workstation/order?id='+id+'&'+mode)));
  const s=data.source,t=floor.source;
  if(!s||!t||s.id!==id||t.id!==id||!s.productId||s.productId!==t.productId||s.erpStatus!==t.erpStatus||
    s.planned!==t.planned||s.pickingId!==t.pickingId||data.linkedAssembly||t.linkedAssembly?.length||
    !Array.isArray(data.batches)||!Array.isArray(floor.batches)||!data.daily||
    data.batches.some(b=>!b.sourceMatches)||data.batches.length!==floor.batches.length)throw Error('mismatch');
  data.orderWork=floor.orderWork;
  return data;
}
function planSignature(data){
  const {source:s,daily:d,batches,orderWork}=data;
  return JSON.stringify([s.id,s.productId,s.planned,s.erpStatus,s.pickingId,s.writable,d.day,d.plan?.version,d.quantity,
    orderWork?.version,batches.map(b=>[b.job.workUnitId,b.job.quantity,b.version,b.quantity])]);
}
let snapshot;
async function openPlanning(id,notice=''){
  if(!planner||!check()||saving||!uuid.test(id))return;
  const seq=++generation;
  planningId=id;snapshot=null;
  if(!dialog.open)dialog.showModal();
  $('plan-close').disabled=false;
  panel.replaceChildren();feedback(notice||'核對工單與已派數量…');
  try{
    const pending=pendingPlan();
    if(pending){planningId=pending.orderId;showPending(pending);return;}
    const data=await planSnapshot(id);
    if(seq!==generation||!check())return;
    const r=jobs.find(row=>row.workId===id),s=data.source;
    if(!r||planError||conflict(r)||r.review||!r.sku||String(s.sku||'').trim().toUpperCase()!==r.sku.trim().toUpperCase()||s.planned!==r.planned||s.erpStatus!==r.workStatus){
      retryRead('原單或排程已變更，請重新核對後再安排。');return;
    }
    snapshot=data;
    renderPlanner(data,r);feedback(notice);
  }catch{
    if(seq===generation&&check())retryRead((notice?notice+'。':'')+'目前無法核對原單、批次或回執，請重新讀取。');
  }
}
function renderPlanner(data,r){
  const {source:s,batches,daily:d,orderWork:work}=data;
  const allocated=batches.reduce((n,b)=>n+b.job.quantity,0);
  const done=batches.length?batches.reduce((n,b)=>n+b.quantity,0):data.openingQuantity??0;
  const remaining=s.planned-allocated,cap=d.quantity+Math.max(0,s.planned-done);
  let html='<div class="plan-job"><small>'+esc(s.number)+' · '+esc(s.erpStatus)+'</small><h3>'+esc(s.sku)+'</h3>'+
    '<p data-dispatch-summary>已派工 '+fmt(allocated)+'／'+fmt(s.planned)+' 件 · 尚未派工 '+fmt(remaining)+' 件</p>'+
    '<p>已報工 '+fmt(done)+' 件 · 今日完成 '+fmt(d.quantity)+'／'+fmt(d.target)+' 件</p></div>';
  if(!['待排程','生產中'].includes(s.erpStatus)||(missing(r)&&r.material!=='partial')||!Number.isSafeInteger(remaining)||remaining<0){
    panel.innerHTML=html+'<p class="warning">請先核對領料及原單數量，完成後再安排。</p>';return;
  }
  const ready=s.writable&&!['review','unknown','issued_pending_sync'].includes(r.material);
  const when=(name,title,value='',required=true)=>'<label>'+title+'<input type="datetime-local" name="'+name+'" value="'+
    (value?new Date(Date.parse(value)+28800000).toISOString().slice(0,16):'')+'" '+(required?'required':'')+'></label>';
  if(ready&&lead&&remaining>0&&(batches.length||!d.target)){
    html+='<form data-action="dispatch"><label>本批派工件數<input name="batchQuantity" type="number" min="1" max="'+remaining+
      '" value="'+remaining+'" inputmode="numeric" required></label><details><summary>指定組裝時段（選填，台灣時間）</summary>'+
      when('windowFrom','開始','',false)+when('windowTo','結束','',false)+'</details><button class="primary">確認派工</button></form>';
  }else if(ready&&lead&&!batches.length&&d.target){
    html+='<p>已安排今日工作，現場首次開工時建立批次。</p>';
  }else if(!ready)html+='<p class="warning">'+esc(s.block||'發料待核對，暫停派工。')+'</p>';
  if(cap>0&&(ready||s.customerProduction&&s.formalIssue)){
    const a=d.plan?.assignment;
    html+='<form data-action="daily-plan"><label>今日目標件數<input name="target" type="number" inputmode="numeric" min="'+Math.max(1,d.quantity)+'" max="'+cap+'" required value="'+(d.target??cap)+'"></label>'+
      (s.customerProduction?'<label><input type="checkbox" name="materialsReady" required> 確認原單獨立生產，物料已備妥</label>':'')+
      '<details><summary>'+(a?'調整今日順位與人力':'安排順位與人力（選填）')+'</summary>'+
      '<label>今日順位<input name="rank" type="number" min="1" max="999" value="'+esc(a?.rank??'')+'"></label>'+
      '<label>預排產線<select name="line"><option value="">請選擇</option><option value="line1" '+(a?.line==='line1'?'selected':'')+'>產線一</option><option value="line2" '+(a?.line==='line2'?'selected':'')+'>產線二</option><option value="line3" '+(a?.line==='line3'?'selected':'')+'>產線三</option></select></label>'+
      '<label>負責人或組別<input name="lead" maxlength="40" value="'+esc(a?.lead||'')+'"></label>'+
      '<label>預計人數<input name="crew" type="number" min="1" max="999" value="'+esc(a?.crew??'')+'"></label>'+
      (a?'<label><input name="clearStaff" type="checkbox">取消今日人力安排，保留目標</label>':'')+'</details>'+
      '<small>今日目標只用來追蹤進度，不累加派工件數。</small><button>儲存今日目標</button></form>';
  }
  const current=work?.plan;
  if(ready||s.planning?.items?.length&&s.planning.items.every(x=>x.stock>=x.need)){
    html+='<details class="plan-times" '+(!ready?'open':'')+'><summary>'+(current?'調整排程 · '+dateTime(current.startAt):'安排開工與發料')+'</summary>'+
      '<form data-action="plan-order">'+when('startAt','預定開工（台灣）',current?.startAt)+when('issueBy','最晚發料（台灣）',current?.issueBy)+
      '<button>'+(current?'儲存排程變更':'確認排程')+'</button></form></details>';
  }
  if(current)html+='<button type="button" data-cancel>取消排程</button>';
  panel.innerHTML=html;
}
async function sendPlan(command,resume=false){
  let measurePlan;
  if(!check()||!planner||saving||!dialog.open||command.orderId!==planningId||
    !Object.hasOwn(planTypes,command.type)||command.type==='dispatch'&&!lead)return;
  const seq=generation;
  saving=true;$('plan-close').disabled=true;
  panel.querySelectorAll('button,input,select').forEach(node=>node.disabled=true);
  feedback('正在核對原單…');
  let stored=resume;
  try{
    if(!resume){
      const data=await planSnapshot(planningId);
      if(seq!==generation||!check())return;
      if(!snapshot||planSignature(snapshot)!==planSignature(data)||pendingPlan()||sessionStorage.getItem('erp-workstation-pending-v1')){
        retryRead('工單已變動或有未完成的操作。請核對原回執和最新數量再送出。');return;
      }
      sessionStorage.setItem(pendingKey,JSON.stringify(command));stored=true;
    }
    feedback('等待儲存回執…');
    measurePlan=globalThis.erpUsage?.begin('mesWrite');
    const res=await fetch('https://green-wave-c22f.vic-e93.workers.dev/api/workstation/events?'+targetFor(command.type),{
      method:'POST',headers:{Authorization:'Bearer '+user.token,'X-ERP-Role':role,'Content-Type':'application/json'},
      body:JSON.stringify(command),signal:AbortSignal.timeout(18000),cache:'no-store'});
    const answer=await res.json();
    measurePlan?.(res.ok&&answer.event?.requestId===command.requestId?answer.duplicate?'retries':'successes':
      [400,401,403,404,409,413,415].includes(res.status)?'rejected':'unknown');
    if(seq!==generation||!check())return;
    if(!res.ok&&[400,401,403,404,409,413,415].includes(res.status)){
      if(!resume)sessionStorage.removeItem(pendingKey);
      retryRead((answer.error||'工單未接受操作')+(resume?'。保留原編號，請主管核對回執。':'。請核對後再操作。'));return;
    }
    if(!res.ok||answer.event?.requestId!==command.requestId)throw Error('unknown');
    sessionStorage.removeItem(pendingKey);stored=false;
    try{localStorage.setItem('erp-work-changed',command.requestId);}catch{}
    const notice=planTypes[command.type]+'已確認'+(answer.duplicate?'，已取回原回執':'');
    panel.replaceChildren();feedback(notice+'，讀取最新資料…');
    await load();
    if(seq!==generation||!check()){
      if(!locked&&$('workspace').hidden)warn(notice+'。工單清單暫時無法更新，請重新讀取，不要重送。');
      return;
    }
    saving=false;await openPlanning(planningId,notice);
  }catch{
    if(seq===generation&&check()){
      if(stored)showPending(command);
      else retryRead('目前無法核對原單或保存操作編號，請檢查連線及瀏覽器儲存設定。');
    }
  }finally{measurePlan?.('unknown');if(seq===generation){saving=false;$('plan-close').disabled=false;}}
}
panel.addEventListener('click',async e=>{
  if(!check()||saving)return;
  if(e.target.closest('[data-recheck]')){
    const seq=generation;await load();if(seq===generation)openPlanning(planningId);
  }else if(e.target.closest('[data-resume]')){
    try{
      const cmd=pendingPlan();
      if(cmd&&cmd.orderId===planningId)sendPlan(cmd,true);
      else retryRead('原操作編號已變動，請核對工單。');
    }catch{retryRead('無法核對原回執，請交由主管確認。');}
  }else if(e.target.closest('[data-cancel]')&&confirm('取消此單的開工排程與優先發料待辦？'))submitPlan('clear-order-plan',{});
});
function submitPlan(type,extra){
  if(!snapshot||saving)return;
  const requestId=crypto.randomUUID();
  sendPlan({type,requestId,workUnitId:requestId,orderId:planningId,expectedVersion:targetFor(type)==='view=floor'?snapshot.orderWork?.version??0:0,
    occurredAt:new Date().toISOString(),quantityDelta:0,...extra});
}
panel.addEventListener('submit',e=>{
  e.preventDefault();
  if(!snapshot||saving||!check())return;
  const form=e.target,type=form.dataset.action,f=new FormData(form);
  const at=name=>f.get(name)?f.get(name)+'+08:00':'';
  if(type==='dispatch')submitPlan(type,{batchQuantity:Number(f.get('batchQuantity')),windowFrom:at('windowFrom'),windowTo:at('windowTo')});
  if(type==='daily-plan'){
    const fields=['rank','line','lead','crew'],clear=f.has('clearStaff');
    const any=fields.some(k=>f.get(k))||snapshot.daily.plan?.assignment;
    if(!clear&&any&&fields.some(k=>!f.get(k)?.trim())){
      form.querySelector('details').open=true;feedback('請補齊今日順位、產線、負責人及預計人數。');return;
    }
    if(clear&&!confirm('確認取消今日順位和人力安排？'))return;
    submitPlan(type,{target:Number(f.get('target')),day:snapshot.daily.day,planVersion:snapshot.daily.plan?.version??0,
      ...(clear?{assignment:null}:any?{assignment:{rank:Number(f.get('rank')),line:f.get('line'),lead:f.get('lead').trim(),crew:Number(f.get('crew'))}}:{}),
      ...(f.has('materialsReady')?{materialsReady:true}:{})});
  }
  if(type==='plan-order')submitPlan(type,{startAt:at('startAt'),issueBy:at('issueBy')});
});
// Use the manager service's existing case ID, version and receipt on every surface.
const caseBox=$('case-editor'),caseBody=$('case-content'),caseStatus=$('case-result');
const caseKey='mes-case-receipt:v1:'+role;
let caseBusy=false,caseDraft=false;
function closeCase(){
  caseBusy=caseDraft=false;
  caseBox.close();caseBody.replaceChildren();caseStatus.textContent='';
}
function leaveCase(){
  if(!caseBusy&&(!caseDraft||confirm('尚有未儲存的內容，確定關閉？')))closeCase();
}
$('case-close').onclick=leaveCase;
caseBox.oncancel=e=>{e.preventDefault();leaveCase();};
caseBody.addEventListener('input',()=>{caseDraft=true;});
function pendingCase(){
  const raw=sessionStorage.getItem(caseKey);
  if(!raw)return null;
  const cmd=JSON.parse(raw);
  const valid=lead?['case-create','case-update']:['task-accept','task-reply'];
  if(!valid.includes(cmd.action)||!uuid.test(cmd.requestId)||!uuid.test(cmd.action==='case-create'?cmd.orderId:cmd.id))throw Error('invalid');
  return cmd;
}
function caseBanner(text,retry=false){
  const banner=$('case-receipt');banner.hidden=false;banner.textContent=text;
  if(retry){
    const b=document.createElement('button');b.textContent='核對未確認操作';
    b.onclick=()=>openCase();banner.append(b);
  }
}
function restoreCase(){
  if(!check())return;
  try{if(pendingCase())caseBanner('有一筆異常處理尚未確認。',true);}
  catch{caseBanner('無法讀取待確認的操作編號，請先聯絡主管核對原紀錄。');}
}
function caseRetry(cmd){
  caseDraft=false;
  const label={'case-create':'交辦','case-update':'更新','task-accept':'接手','task-reply':'回覆'}[cmd.action];
  $('case-title').textContent='確認原操作';
  caseBody.innerHTML='<b>'+label+' · '+esc(cmd.day)+'</b><p>'+esc(cmd.issue||cmd.text||'確認接手')+'</p>'+
    '<small>操作編號 '+esc(cmd.requestId)+'</small><button class="primary" id="retry-case">續接原回執</button>';
  $('retry-case').onclick=()=>sendCase(cmd,true);
  caseStatus.textContent='回執未確認，請沿用原編號，避免重複登記。';
  caseBanner('異常處理尚未確認。',true);
}
async function sendCase(cmd,retry=false){
  if(!check()||caseBusy||!caseBox.open)return;
  const staff=cmd.action.startsWith('task-');
  if(staff===lead)return;
  try{
    const stored=pendingCase();
    if(stored&&stored.requestId!==cmd.requestId){caseRetry(stored);return;}
    if(retry&&!stored){caseStatus.textContent='操作編號已變更，請重新核對紀錄。';return;}
    sessionStorage.setItem(caseKey,JSON.stringify(cmd));
  }catch{caseStatus.textContent='瀏覽器無法保留操作編號，本次尚未送出。';return;}
  caseBusy=true;$('case-close').disabled=true;
  const controls=[...caseBody.querySelectorAll(':enabled')];
  controls.forEach(el=>el.disabled=true);
  caseStatus.textContent='正在等待儲存回執…';
  try{
    const res=await fetch('https://green-wave-c22f.vic-e93.workers.dev/api/manager/'+(staff?'task-reply':'record'),{
      method:'POST',headers:{Authorization:'Bearer '+user.token,'X-ERP-Role':role,'Content-Type':'application/json'},
      body:JSON.stringify(cmd),signal:AbortSignal.timeout(18000),cache:'no-store'});
    const data=await res.json();
    if(!check())return;
    if([400,401,403,404,409,413,415,422].includes(res.status)&&!retry){
      sessionStorage.removeItem(caseKey);
      caseStatus.textContent=(data.error||'操作未接受')+(res.status===409?' 請核對最新紀錄，原輸入保留在此。':'');
      if(res.status===409){
        load();
        if(cmd.id){
          const review=document.createElement('button');
          review.textContent='讀取最新回覆';
          review.onclick=async()=>{
            if(caseBusy||!caseBox.open||!check())return;
            review.disabled=true;
            try{
              const latest=await read('manager/'+(lead?'cases':'tasks'));
              if(!check()||!caseBox.open||!review.isConnected)return;
              const fresh=latest.cases.find(c=>c.id===cmd.id);
              if(latest.synthetic!==false||latest.source!=='erp'||!fresh||fresh.status==='已結案'||fresh.day!==cmd.day){
                caseStatus.textContent='這筆異常已結案、改派或無法核對。請關閉並重新讀取。';return;
              }
              const previous=cases.find(c=>c.id===cmd.id);
              if(!previous||previous.orderId!==fresh.orderId||fresh.version<=cmd.expectedVersion)throw Error();
              const draft=caseBody.querySelector('form');
              const fields=lead?['evidence']:['text','evidence','supplierEta'];
              const keep=fields.map(name=>[name,draft.elements[name]?.value]);
              if(!confirm('重新載入最新狀態與回覆？保留未送出的回覆及佐證，其他欄位採用最新資料。'))return;
              cases=cases.map(c=>c.id===fresh.id?fresh:c);draw();
              caseBox.close();openCase(null,fresh.id);
              for(const [name,value] of keep){
                const input=caseBody.querySelector('[name="'+name+'"]');
                if(value&&input&&!input.value){input.value=value;caseDraft=true;}
              }
              caseStatus.textContent='已載入最新回覆。請重新確認後送出。';
            }catch{if(review.isConnected)review.textContent='未取得最新回覆，請重試';}
            finally{review.disabled=false;}
          };
          caseStatus.append(review);
        }
      }
      return;
    }
    const row=data.record;
    if(!res.ok||data.requestId!==cmd.requestId||row?.id!==(cmd.id||cmd.requestId)||
      row.version!==cmd.expectedVersion+1||row.day!==cmd.day||(!staff&&row.orderId!==cmd.orderId))throw Error('receipt');
    sessionStorage.removeItem(caseKey);
    closeCase();
    caseBanner(row.orderNumber+' · '+row.owner+' · '+row.status+'　'+(data.duplicate?'已取回原回執':'已儲存')+' '+cmd.requestId.slice(0,8));
    try{localStorage.setItem('erp-case-changed',cmd.requestId);}catch{}
    if(view==='tasks'&&(row.status==='已結案'||filter))selected='';
    load();
  }catch{if(check())caseRetry(cmd);}
  finally{
    caseBusy=false;$('case-close').disabled=false;
    controls.forEach(el=>el.disabled=false);
  }
}
function openCase(orderId,id){
  if(!check()||caseBusy)return;
  caseDraft=false;caseStatus.textContent='';caseBody.replaceChildren();
  $('case-close').disabled=false;
  caseBox.showModal();
  try{const cmd=pendingCase();if(cmd){caseRetry(cmd);return;}}
  catch{caseStatus.textContent='未能確認上次紀錄，請聯絡主管。';return;}
  const item=cases.find(c=>c.id===id),job=jobs.find(o=>o.workId===orderId);
  if(taskError||(id?!item:!lead||!job||conflict(job)||job.review)){
    caseStatus.textContent='原工單或異常已改變，請關閉後重新讀取。';return;
  }
  const day=item?.day||today,version=item?.version??0;
  const owner=item?.owner||'',short=!item&&missing(job);
  const issue=item?.issue||(short?'缺料 · '+job.lines.map(l=>l.code+' 缺 '+fmt(l.missing)).join('、').slice(0,226):'');
  const next=item?.next||(short?'核對短缺數量，回覆預計到料日及補料安排。':'');
  const options=(list,value)=>list.map(v=>'<option '+(v===value?'selected':'')+'>'+v+'</option>').join('');
  const note=(name,label,value='',limit=240,required=true)=>'<label>'+label+'<textarea name="'+name+'" rows="2" maxlength="'+limit+'" '+(required?'required':'')+'>'+esc(value)+'</textarea></label>';
  const history=item?.activity?.length?'<details '+(item.status==='待驗證'?'open':'')+'><summary>處理紀錄 · '+item.activity.length+' 筆</summary>'+
    [...item.activity].reverse().map(e=>'<div class="item"><small>'+esc(dateTime(e.at))+' · '+esc(e.actor)+' · '+esc(e.type)+'</small><p>'+esc(e.text)+'</p>'+
      (e.supplierEta?'<b>預計回廠 '+esc(e.supplierEta)+'</b>':'')+(e.evidence?'<p>佐證 · '+esc(e.evidence)+'</p>':'')+'</div>').join('')+'</details>':'';
  $('case-title').textContent=lead?(item?'追蹤與驗證':'交辦異常'):'接手或回覆';
  const head='<div class="case-summary"><b>'+esc(item?.orderNumber||job.workNo||job.number)+'</b> · '+
    (item?esc(owner)+' · '+esc(item.status)+'<p>'+esc(issue)+'</p><small>'+esc(item.next)+' · '+esc(item.due)+' 前</small>':esc(job.sku))+'</div>';
  const assigned=lead?
    note('issue','異常原因',issue)+'<div class="case-pair"><label>接手部門<select required name="owner"><option value="">請選擇</option>'+
      options(['採購','生管','組立','物料倉','包材倉','品管','廠長'],owner)+'</select></label>'+
    '<label>處理期限<input type="date" required name="due" min="'+esc(day)+'" value="'+esc(item?.due||day)+'"></label></div>'+
    note('next','下一步',next)+'<label>下次檢視（台灣，選填）<input type="datetime-local" name="reviewAt" value="'+esc(item?.reviewAt||'')+'"></label>':'';
  const fields=lead?(item?
    '<label>處理狀態<select name="status">'+options(['待接手','處理中','待驗證','已結案'],item.status)+'</select></label>'+
      note('evidence','結案證據（結案必填）',item.evidence,240,false)+
      '<details><summary>改派部門、調整期限或下一步</summary>'+assigned+'</details>':assigned):
    note('text','處理結果','',300)+(role==='purchase'?'<label>供應商回覆回廠日（選填）<input type="date" name="supplierEta"></label>':'')+
    note('evidence','佐證（選填）','',240,false);
  const latest=item?.activity?.filter(event=>event.type==='回覆結果').at(-1);
  const lastEta=item?.activity?.filter(event=>event.supplierEta).at(-1)?.supplierEta;
  const summary=latest?'<div class="case-latest"><small>最近回覆 · '+esc(latest.actor)+' · '+esc(dateTime(latest.at))+'</small><p>'+esc(latest.text)+
    '</p>'+(lastEta?'<b>預計回廠 '+esc(lastEta)+'</b>':'')+(latest.evidence?'<p>佐證 · '+esc(latest.evidence)+'</p>':'')+'</div>':'';
  caseBody.innerHTML=head+summary+history+(!lead&&item.status==='待接手'?'<button id="accept-case">確認接手</button>':'')+
    '<form>'+fields+'<button type="submit" class="primary">'+(lead?(item?'儲存更新':'儲存交辦'):'送出回覆')+'</button></form>';
  const form=caseBody.querySelector('form');
  if(latest)caseBody.querySelector('details').open=false;
  if(lead&&item){
    const {owner:team,status,evidence}=form.elements;
    const adjust=()=>{
      status.disabled=team.value!==owner;
      if(status.disabled)status.value='待接手';
      evidence.required=status.value==='已結案';
      form.querySelector('button').textContent=status.disabled?'改派並等待接手':evidence.required?'確認結案':'儲存更新';
    };
    team.onchange=status.onchange=adjust;adjust();
  }
  function command(action,values={}){
    return {action,day,expectedVersion:version,requestId:crypto.randomUUID(),...(item?{id:item.id}:{}),...values};
  }
  if($('accept-case'))$('accept-case').onclick=()=>{
    if(!caseDraft||confirm('接手後會更新紀錄並清除未送出的文字，確定接手？'))sendCase(command('task-accept'));
  };
  form.onsubmit=e=>{
    e.preventDefault();
    if(caseBusy)return;
    const values=Object.fromEntries(new FormData(form));
    if(lead){
      if(values.status==='已結案'&&!values.evidence.trim()){caseStatus.textContent='請填寫結案證據。';return;}
      const cmd=command(item?'case-update':'case-create',{status:'待接手',evidence:'',...values,
        orderId:item?.orderId||orderId,...(item?.supplyId?{supplyId:item.supplyId}:{})});
      if(cmd.status==='已結案'&&!confirm('確認已核對處理結果與證據，結案 '+item.orderNumber+'？'))return;
      sendCase(cmd);
    }else sendCase(command('task-reply',values));
  };
  caseBox.scrollTop=0;
}
restoreCase();
function reset(){
  globalThis.erpSearch?.cancel($('query'));selected='';filter='';$('query').value='';$('rows').scrollTop=0;
}
$('workspace').addEventListener('click',event=>{
  if(!check()){event.preventDefault();return;}
  const b=event.target.closest('button');if(!b)return;
  const d=b.dataset;
  if(d.assign||d.case){openCase(d.assign,d.case);return;}
  if(d.plan){openPlanning(d.plan);return;}
  if(d.view){reset();view=d.view;}
  else if(d.filter){filter=filter===d.filter?'':d.filter;selected='';$('rows').scrollTop=0;}
  else if(d.select)selected=d.select;
  else if(b.id==='clear')reset();
  else if(b.classList.contains('back')){($('rows').querySelector('[aria-pressed=true]')||$('query')).focus();return;}
  else return;
  if(!d.select||!selectVisible?.(selected,b))draw();
  if(d.select&&matchMedia('(max-width:760px)').matches){$('detail').focus();$('detail').scrollIntoView({block:'start'});}
});
  const searchOrders=()=>{selected='';$('rows').scrollTop=0;draw();};
  if(globalThis.erpSearch)globalThis.erpSearch.bind($('query'),searchOrders);
  else $('query').oninput=searchOrders;
$('refresh').onclick=load;
window.addEventListener('storage',e=>{if(check()&&['erp-work-changed','erp-case-changed'].includes(e.key))load();});
window.addEventListener('pageshow',e=>{if(e.persisted)load(true);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)load(true);});
setInterval(()=>{if(!document.hidden)load(true);},60000);
load();
})();
