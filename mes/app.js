// Read only. All actions return to the existing ERP or workstation record.
(()=>{
'use strict';
const $=id=>document.getElementById(id);
const roles={vic:'Vic',manager:'廠長',production:'生管',purchase:'採購',warehouse:'倉管',qc:'品管'};
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const key=id=>String(id||'').replaceAll('-','').toLowerCase();
const esc=value=>String(value??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
const fmt=n=>Number.isFinite(n)?n.toLocaleString('zh-TW',{maximumFractionDigits:6}):'—';
const link=(url,label,primary=false)=>'<a href="'+esc(url)+'" class="'+(primary?'primary':'')+'">'+esc(label)+'</a>';
const tz={timeZone:'Asia/Taipei'},clock=new Intl.DateTimeFormat('zh-TW',{...tz,hour:'2-digit',minute:'2-digit',hourCycle:'h23'});
const dayOf=date=>new Intl.DateTimeFormat('sv-SE',tz).format(date);
const dateTime=value=>Number.isFinite(Date.parse(value))?dayOf(new Date(value)).slice(5)+' '+clock.format(new Date(value)):'待核對';
const lines={line1:'產線一',line2:'產線二'};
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
const views=qc?{tasks:'我的待辦'}:{overview:'全廠總覽',...(planner?{plan:'排程派工'}:{}),actual:'產線實績',tasks:lead?'異常追蹤':'我的待辦'};
const query=new URLSearchParams(location.search);
let view=Object.hasOwn(views,query.get('view'))?query.get('view'):qc?'tasks':'overview';
let selected=query.get('order')||'',filter='',today='',orders=[],jobs=[],cases=[],plans=new Map(),taskError=false,planError=false,loading=false,again=false,locked=false;
const missing=r=>r.material==='shortage';
const late=r=>!!r.due&&r.due<today&&!['已完成','已取消','已結案'].includes(r.status);
const currentCases=r=>cases.filter(c=>key(c.orderId)&&(key(c.orderId)===key(r.id)||key(c.orderId)===key(r.workId)));
const plan=r=>plans.get(r.workId);
const conflict=r=>{
  if(!planner||planError||!r.workId||!['待排程','待領料','生產中'].includes(r.workStatus))return false;
  const p=plan(r),parent=plans.get(r.id);
  return !p||p.erpStatus!==r.workStatus||p.planned!==r.planned||
    !!(p.sku&&r.sku&&p.sku!==r.sku)||!!(parent&&((parent.linkedAssembly?.id||r.id)!==r.workId))||
    !!(p.progress?.quantity!=null&&r.done!=null&&p.progress.quantity!==r.done);
};
const pendingIssue=r=>r.workStatus==='待領料'||r.workStatus==='待排程'&&plan(r)?.issueState==='pending';
const uncertain=r=>r.review||conflict(r)||!r.sku||['unknown','review','issued_pending_sync'].includes(r.material)||
  r.workStatus==='生產中'&&['pending','unknown'].includes(plan(r)?.issueState);
const active=r=>r.batches.some(b=>b.state==='running');
const urgent=r=>uncertain(r)||missing(r)||r.rework>0||late(r);
function stage(r){
  if(conflict(r))return '排程與原單待核對';
  if(r.review)return '報工待核對';
  if(r.rework>0)return '返工 '+fmt(r.rework)+' 件';
  if(missing(r))return '缺料 · 追供應';
  if(!r.sku)return '料號待核對';
  if(r.workStatus==='生產中'&&['pending','unknown'].includes(plan(r)?.issueState))return '生產中 · 領料待核對';
  if(r.material==='review'||r.material==='unknown'||r.material==='issued_pending_sync')return r.material==='issued_pending_sync'?'領料待同步':'備料待核對';
  if(pendingIssue(r))return '待倉管發料';
  if(r.workStatus==='待排程'){
    if(plan(r)?.floorPlan)return '已排開工';
    return plan(r)?.issueState==='issued'?'已領料 · 待安排':'待核對領料';
  }
  if(r.workStatus==='生產中'&&r.planned>0&&r.done===r.planned)return r.sent===r.planned?'已送檢 · 核對原單':'完工待送檢';
  return r.workStatus||r.status;
}
function warn(message){$('notice').hidden=!message;$('notice').textContent=message;}
function clearData(){
  orders=[];jobs=[];cases=[];plans.clear();$('workspace').hidden=true;
  for(const k of ['rows','detail','stats','lines','shortcuts','tabs'])$(k).replaceChildren();
  $('stamp').textContent='';
}
function check(){
  const now=session();
  if(!locked&&user&&now?.token===user.token&&now.role===role)return true;
  locked=true;clearData();$('role').textContent='';$('refresh').disabled=true;
  warn('請先返回 ERP，以有權限的帳號登入並完成身分確認，再從進度中心開啟。');return false;
}
async function read(path){
  const res=await fetch('https://green-wave-c22f.vic-e93.workers.dev/api/'+path,{
    headers:{Authorization:'Bearer '+user.token,'X-ERP-Role':role},cache:'no-store',signal:AbortSignal.timeout(20000)
  });
  if(!res.ok)throw Error(res.status===401||res.status===403?'auth':'read');
  return res.json();
}
function validRows(a){
  return Array.isArray(a)&&a.every(r=>uuid.test(r.id))&&new Set(a.map(r=>key(r.id))).size===a.length;
}
async function load(){
  if(!check())return;
  if(loading){again=true;return;}
  loading=true;$('refresh').disabled=true;$('stamp').textContent='更新中…';
  try{
    const [m,t,p]=await Promise.allSettled([qc?null:read('workstation/mes'),read('manager/'+(lead?'cases':'tasks')),planner?read('workstation/orders?planning=1'):null]);
    if(!check())return;
    if([m,t,p].some(result=>result.reason?.message==='auth'))throw Error('auth');
    const a=m.value,b=t.value,c=p.value;
    taskError=b?.synthetic!==false||b.source!=='erp'||!Array.isArray(b.cases)||b.cases.some(x=>!x.id);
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
    jobs=[...byWork.values()].filter(r=>!['已完成','已取消'].includes(r.workStatus));
    $('role').textContent=roles[role];$('day').textContent=today.replaceAll('-',' / ')+'　台北';
    $('stamp').textContent=clock.format(readAt)+' 讀取';
    warn([taskError?'待辦未能讀取，請重新讀取後再交辦。':'',planError?'開工計畫未能讀取，請重試後再安排。':''].filter(Boolean).join(' '));
    $('workspace').hidden=false;draw();
  }catch(error){
    if(!check())return;
    clearData();warn(error.message==='auth'?'權限或登入狀態已變更，請返回 ERP 確認。':'無法核對最新資料，請重新讀取。暫停顯示工單與操作入口。');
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
    ['all','生產工單',()=>true,'關聯組立單計一次'],['pending','待領料',pendingIssue,'含待補領',true],
    ['ready','未排開工',r=>!uncertain(r)&&r.workStatus==='待排程'&&plan(r)?.issueState==='issued'&&!plan(r)?.floorPlan&&!missing(r),'已核對領料'],['run','生產中',r=>r.workStatus==='生產中','依原單狀態']
  ]:[
    ['all','實績工單',()=>true,'含待核對工單'],['run','運轉中',active,'有計時中的批次'],['handoff','待送檢',r=>r.batches.some(b=>b.state==='done'),'有已完工批次'],['review','待核對',r=>r.review||r.rework>0,'含返工',true]
  ];
  const unavailable=k=>planError&&view==='plan'&&['pending','ready'].includes(k);
  if(unavailable(filter))filter='';
  $('stats').innerHTML=task&&taskError?'':metrics.map(([k,label,test,hint,red])=>metric(k,label,unavailable(k)?null:scope.filter(test).length,hint,red)).join('');
  for(const b of $('stats').children)b.disabled=!!unavailable(b.dataset.filter);
  $('lines').innerHTML=view!=='actual'?'':Object.entries(lines).map(([k,name])=>{
    const batches=scope.filter(r=>!r.review).flatMap(r=>r.batches.filter(b=>b.line===k));
    const count=batches.filter(b=>b.state==='running').length;
    const sum=f=>batches.every(b=>Number.isFinite(b[f]))?batches.reduce((s,b)=>s+b[f],0):null;
    return '<button data-filter="'+k+'" aria-pressed="'+(filter===k)+'"><span class="pair">'+name+'<b class="ok">'+count+' 批運轉中</b></span><small>可核對批次 '+batches.length+' 批 · 已報工 '+fmt(sum('done'))+' / '+fmt(sum('planned'))+' 件</small>'+bar(sum('done'),sum('planned'))+'</button>';
  }).join('');
  const test=Object.hasOwn(lines,filter)?r=>!r.review&&r.batches.some(b=>b.line===filter):metrics.find(m=>m[0]===filter)?.[2]||(()=>true);
  const term=$('query').value.trim().toLowerCase();
  const rows=scope.filter(r=>test(r)&&[r.number,r.sku,r.workNo,r.orderNumber,r.owner,r.issue,...(r.lines||[]).map(l=>l.code)].join(' ').toLowerCase().includes(term));
  if(!task)rows.sort((x,y)=>view==='plan'?(plan(x)?.floorPlan?.startAt||'9999').localeCompare(plan(y)?.floorPlan?.startAt||'9999')||(x.due||'9999').localeCompare(y.due||'9999'):Number(urgent(y))-Number(urgent(x))||(x.due||'9999').localeCompare(y.due||'9999'));
  if(!selected&&rows.length)selected=rows[0].id;
  const row=rows.find(r=>r.id===selected);
  const noData=task&&taskError?'待辦讀取失敗，請重新讀取。':planError&&view==='plan'&&['pending','ready'].includes(filter)?'尚未取得領料與排程資料。':'沒有符合的紀錄。';
  $('count').textContent=task&&taskError?'待辦未取得':rows.length+' / '+scope.length+(task?' 件異常 · 期限近的在前':view==='overview'?' 張原單 · 優先顯示異常':view==='plan'?' 張工單 · 依預計開工時間排列':' 張工單 · 已合併關聯報工');
  const scroll=$('rows').scrollTop;
  $('rows').innerHTML=rows.map(r=>'<button class="row" data-select="'+esc(r.id)+'" aria-pressed="'+(row===r)+'">'+(task?caseRow(r):orderRow(r))+'</button>').join('')||'<p class="empty">'+noData+'</p>';
  $('rows').scrollTop=scroll;
  $('detail').innerHTML=row?(task?caseDetail(row):detail(row))+'<button class="back">返回清單 ↑</button>':'<p class="empty">'+(selected?'原紀錄不在目前清單，請清除篩選或重新核對原單。':noData)+'</p>';
}
function caseRow(r){
  return '<span><b>'+esc(r.orderNumber)+'</b><small>'+esc(r.owner)+'</small></span><span>'+esc(r.status)+'<small class="'+(late(r)?'risk':'')+'">'+esc(r.due||'未填期限')+'</small></span><span>'+esc(r.issue)+'</span>';
}
function orderRow(r){
  const p=plan(r),work=view!=='overview';
  return '<span><b>'+esc(work?r.workNo||r.number:r.number)+'</b><small>'+esc(r.sku||'料號待核對')+' · '+esc(work?'工單':kinds[r.kind])+'</small></span>'+
    '<span class="'+(urgent(r)?'risk':'ok')+'">'+esc(stage(r))+'<small class="'+(late(r)?'risk':'')+'">'+(view==='plan'&&!conflict(r)&&p?.floorPlan?'開工 '+dateTime(p.floorPlan.startAt):(late(r)?'逾期 ':'交期 ')+esc(r.due||'未填'))+'</small></span>'+
    '<span>'+fmt(r.done)+' / '+fmt(r.planned)+' 件'+bar(r.done,r.planned)+'<small>'+esc(r.status)+(r.workId&&r.workId!==r.id?' · 連結組立':'')+'</small></span>';
}
function caseDetail(c){
  const eta=c.activity?.filter(e=>e.supplierEta).at(-1)?.supplierEta;
  return '<div class="item"><div class="pair"><b>'+esc(c.orderNumber)+'</b><span class="tag">'+esc(c.status)+'</span></div><h3>'+esc(c.issue)+'</h3><p class="'+(late(c)?'risk':'')+'">'+esc(c.owner)+' · '+esc(c.due||'日期待定')+(late(c)?' 已逾期':' 前處理')+'</p><p>'+esc(c.next)+'</p>'+
    (c.reviewAt?'<small>下次檢視 '+esc(c.reviewAt.replace('T',' '))+'</small>':'')+
    (eta?'<small>供應商預計回廠 '+esc(eta)+'</small>':'')+
    '<div class="actions">'+link('/manager/?'+(lead?'':'view=tasks&')+'case='+encodeURIComponent(c.id),lead?'追蹤與驗證':'接手或回覆',true)+
    (!qc&&uuid.test(c.orderId)?link('/?order='+c.orderId+'&action=order','交辦來源單'):'')+'</div></div>';
}
function detail(r){
  const w=r.workId,linked=w&&w!==r.id,p=plan(r),list=currentCases(r),eligible=['待領料','待排程','生產中'].includes(r.workStatus);
  const ok=w&&!conflict(r)&&!r.review&&eligible;
  let html='<div class="pair"><small>'+esc(kinds[r.kind])+' · '+esc(r.number)+'</small><span class="tag">'+esc(r.status)+'</span></div><h2>'+esc(r.sku||'料號待核對')+'</h2><p class="'+(late(r)?'risk':'')+'">交期 '+esc(r.due||'未填')+(late(r)?' · 已逾期':'')+'</p>';
  if(linked)html+='<p class="block">由組立單 <b>'+esc(r.workNo)+'</b> 執行 · '+esc(r.workStatus)+'<small>下方報工與送檢同屬這張組立單。</small></p>';
  html+='<div class="nums">'+[['需求',r.planned],['已報工',r.done],['已送檢',r.sent]].map(([name,n])=>'<div><small>'+name+' / 件</small><b>'+fmt(n)+'</b></div>').join('')+'</div>'+bar(r.done,r.planned);
  html+='<div class="'+(urgent(r)?'warning':'block')+'"><b>'+esc(stage(r))+'</b>'+(r.reason?'<small>'+esc(r.reason)+'</small>':'')+r.lines.map(l=>'<div class="item"><b>'+esc(l.code)+'</b> · 缺 '+fmt(l.missing)+'<small>需求 '+fmt(l.needed)+' · 可用 '+fmt(l.stock)+'</small></div>').join('')+'</div>';
  if(p&&!conflict(r)){
    if(p.floorPlan)html+='<p>預計開工 '+dateTime(p.floorPlan.startAt)+'</p><small>最晚發料 '+dateTime(p.floorPlan.issueBy)+'</small>';
    if(p.daily)html+='<p>今日報工 '+fmt(p.daily.quantity)+' / '+fmt(p.daily.target)+' 件</p>';
  }
  if(r.batches.length&&!r.review)html+='<h3>批次實績</h3>'+r.batches.map(b=>'<div class="pair item"><b>'+esc(lines[b.line]||'未指定產線')+' · 第 '+fmt(b.number)+' 批</b><span>'+esc(states[b.state]||'待核對')+' '+fmt(b.done)+' / '+fmt(b.planned)+'</span></div>').join('');
  const links=[];
  const waiting=missing(r)||pendingIssue(r);
  if(ok&&planner&&!planError&&p)links.push(link('/?progress=plan&sourceOrder='+w,waiting?'查看排程':role==='production'?'安排今日工作':'安排與派工',!waiting&&!uncertain(r)));
  if(ok&&['待排程','生產中'].includes(r.workStatus)&&planner)links.push(link('/workstation/?order='+w,'現場工單'));
  if(ok&&['待領料','待排程'].includes(r.workStatus)&&['warehouse','purchase','vic','manager'].includes(role)&&p?.issueState!=='issued'&&!['review','unknown','issued_pending_sync'].includes(r.material))links.push(link('/?order='+w+'&action=pick','領料核對',role==='warehouse'));
  if(w&&!conflict(r)&&['warehouse','purchase','vic','manager'].includes(role))links.push(link('/?progress=supply&sourceOrder='+w,'供應鏈追蹤',role==='purchase'||missing(r)&&lead));
  links.push(link('/?order='+r.id+'&action=order','原單進度'));
  if(linked)links.push(link('/?order='+w+'&action=order','組立進度'));
  html+='<div class="actions">'+links.join('')+'</div><small>「—」表示尚無可核對的數字。送檢後由品管判定。</small>';
  if(!taskError){
    html+='<h3>'+(lead?'相關未結異常':'本部門待辦')+' · '+list.length+'</h3>'+list.map(caseDetail).join('');
    if(lead&&!list.length&&ok)html+='<div class="actions">'+link('/manager/?assign='+w,'交辦異常')+'</div>';
  }
  return html;
}
function reset(){
  selected='';filter='';$('query').value='';$('rows').scrollTop=0;
}
$('workspace').addEventListener('click',event=>{
  if(!check()){event.preventDefault();return;}
  const b=event.target.closest('button');if(!b)return;
  const d=b.dataset;
  if(d.view){reset();view=d.view;}
  else if(d.filter){filter=filter===d.filter?'':d.filter;selected='';$('rows').scrollTop=0;}
  else if(d.select)selected=d.select;
  else if(b.id==='clear')reset();
  else if(b.classList.contains('back')){($('rows').querySelector('[aria-pressed=true]')||$('query')).focus();return;}
  else return;
  draw();
  if(d.select&&matchMedia('(max-width:760px)').matches){$('detail').focus();$('detail').scrollIntoView({block:'start'});}
});
$('query').oninput=()=>{selected='';$('rows').scrollTop=0;draw();};
$('refresh').onclick=load;
window.addEventListener('storage',e=>{if(check()&&e.key==='erp-work-changed')load();});
window.addEventListener('pageshow',e=>{if(e.persisted)load();});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
setInterval(()=>{if(!document.hidden)load();},60000);
load();
})();
