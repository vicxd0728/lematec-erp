// This device's visual preference only. Never rebuild an open form.
{
  const toggle=document.getElementById('hud-mode');
  if(toggle){
    const key='lematec-workstation-hud';
    const show=on=>{
      document.documentElement.toggleAttribute('data-hud',on);
      toggle.setAttribute('aria-pressed',String(on));
    };
    try{show(localStorage.getItem(key)==='1');}catch{}
    toggle.addEventListener('click',()=>{
      const on=!document.documentElement.hasAttribute('data-hud');
      show(on);
      try{localStorage.setItem(key,on?'1':'0');}catch{}
    });
    window.addEventListener('storage',e=>{if(e.key===key)show(e.newValue==='1');});
  }
}
const get = id => document.getElementById(id);
const route = new URL(location.href);
const hosted=document.documentElement.dataset.managerRuntime==='erp';
const taskMode=route.searchParams.get('view')==='tasks';
let followedMesRoute=false;
function followMesRoute(){
  if(!hosted||followedMesRoute||pending)return;
  const id=route.searchParams.get('case'),assign=route.searchParams.get('assign');
  if(!id&&!assign)return;
  followedMesRoute=true;
  const exact=id?current.cases.filter(c=>c.id===id):[];
  if(id&&exact.length===1){
    const card=get('case-'+id);
    if(card){
      const group=card.closest('details');
      if(group)group.open=true;
      jumpTo(card);return;
    }
  }else if(!id&&!taskMode&&editingAllowed()&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(assign)){
    const rows=current.orders.filter(o=>orderKey(o.id)===orderKey(assign));
    if(rows.length===1&&['待領料','待排程','生產中'].includes(rows[0].erpStatus)){
      const open=openCases().filter(c=>orderKey(c.orderId)===orderKey(assign));
      if(!open.length){editCase(rows[0]);return;}
      say('此單已有未結異常，請先核對既有交辦。');
      jumpTo(open.length===1?get('case-'+open[0].id):get('cases-title'));return;
    }
  }
  say('此紀錄已變更或不在目前權限範圍，請返回 MES 重新讀取。',true);
}
const taskRoles={warehouse:'倉管',production:'生管',qc:'品管',purchase:'採購',vic:'Vic'};
const requestedRole=route.searchParams.get('role');
const worker='https://green-wave-c22f.vic-e93.workers.dev';
const endpoint=hosted?worker+'/api/manager/':'/api/manager/';
if(hosted&&route.searchParams.get('embed')==='1'){
  document.body.classList.add('embedded');
  for(const id of ['sign-in-link','supply-erp','shortage-erp'])get(id).target='_top';
}
let token='',role='',needsPinFor='';
if(hosted){
  try{
    const chosen=localStorage.getItem('lr');
    const allowed=taskMode?Object.hasOwn(taskRoles,chosen):['manager','vic'].includes(chosen);
    if(allowed&&['manager','vic'].includes(chosen)&&sessionStorage.getItem('lematec_admin_pin_verified_'+chosen)!=='1'){
      needsPinFor=chosen==='vic'?'Vic':'廠長';
    }else if(allowed){
      token=localStorage.getItem('lt')||'';
      if(token)role=chosen;
    }
  }catch{}
  get('runtime-label').textContent='正式 ERP';
  get('manager-view').hidden=true;
  get('vic-view').hidden=true;
  get('tasks-view').hidden=true;
  get('task-roles').hidden=true;
  get('supply-nav').hidden=route.searchParams.get('embed')==='1';
  get('return-erp').hidden=false;
  if(role==='vic'){
    get('runtime-label').textContent='正式 ERP · Vic';
    if(route.searchParams.get('embed')!=='1'){
      const other=get(taskMode?'manager-view':'tasks-view');
      other.textContent=taskMode?'廠長工作站':'異常待辦';
      other.href=taskMode?'/manager/':'/manager/?view=tasks';
      other.hidden=false;
    }
  }
}else role=taskMode?(Object.hasOwn(taskRoles,requestedRole)?requestedRole:'warehouse'):requestedRole==='vic'?'vic':'manager';
if(hosted)globalThis.erpUsage?.start(()=>token&&localStorage.getItem('lt')===token&&localStorage.getItem('lr')===role?{token,role,feature:'manager'}:null);
const formalReadinessAllowed=hosted&&['manager','vic','purchase'].includes(role);
get('formal-readiness').hidden=!formalReadinessAllowed;
if(taskMode){
  get('sign-in-link').href=Object.hasOwn(taskRoles,requestedRole)?'/?manager-tasks=1&department='+requestedRole:'/?manager-tasks=1';
  get('title').textContent='ERP 異常待辦';
  get('day-switch').hidden=true;
  document.querySelector('.section-nav').hidden=true;
}
const reportTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone:'Asia/Taipei', month:'numeric', day:'numeric', hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});
const reading = reportTime.format.bind(reportTime);
const pendingKey = 'lematec-manager-receipt:'+(hosted?'formal':'local')+':'+role;
const dialog = get('detail');
let current, filter='all', isLoading=false, pending=null, sending=false, orderLimit=25;
if(['manager','vic'].includes(role)||taskMode&&Object.hasOwn(taskRoles,role)){
  try{pending=JSON.parse(sessionStorage.getItem(pendingKey)||'null');}catch{}
}
if(!hosted){
  get(taskMode?'tasks-view':role==='manager'?'manager-view':'vic-view').setAttribute('aria-current','page');
  if(taskMode)get('task-roles').querySelector('[href="/manager/?view=tasks&role='+role+'"]')?.setAttribute('aria-current','page');
}

function signIn(message){
  window.erpInstructions?.reset();
  get('main').hidden=true;
  const link=get('sign-in-link');
  if(needsPinFor)link.textContent='以 '+needsPinFor+' 繼續';
  if(route.searchParams.get('embed')==='1')link.target='_top';
  get('sign-in-message').textContent=message;
  get('sign-in').hidden=false;
  if(dialog.open)dialog.close();
}

const instructionButton=get('instruction-inbox');
let instructionRequestNo=0;
function canUseInstructionInbox(){
  if(!hosted||!token||get('main').hidden)return false;
  if(taskMode)return role!=='vic'&&Object.hasOwn(taskRoles,role)&&localStorage.getItem('lr')===role&&localStorage.getItem('lt')===token;
  try{return localStorage.getItem('lr')===role&&localStorage.getItem('lt')===token&&
    sessionStorage.getItem('lematec_admin_pin_verified_'+role)==='1';}catch{return false;}
}
async function instructionMessages(query,body){
  if(!canUseInstructionInbox())throw Error('請重新登入 ERP。');
  const response=await fetch(worker+(taskMode?'/api/instruction-tasks?':'/api/instructions?')+query.slice(1),{
    cache:'no-store',signal:AbortSignal.timeout(18000),
    headers:{Authorization:'Bearer '+token,'X-ERP-Role':role,'Content-Type':'application/json',
      ...(!taskMode?{'X-WI-Session':sessionStorage.getItem('wi_admin_ticket')||''}:{})},
    ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
  // The instruction inbox has its own expiring proof. It cannot invalidate a manager session.
  if(response.status===401)signIn('ERP 登入已失效，請用原帳號重新登入。');
  return {ok:response.ok,status:response.status,data:await response.json()};
}
async function refreshInstructionInbox(){
  if(!canUseInstructionInbox())return;
  instructionButton.hidden=false;
  const no=++instructionRequestNo;
  let count=null,stats,verify=false;
  try{
    const result=await instructionMessages('&feedback=count');
    verify=!taskMode&&result.status===403;
    if(result.ok&&Number.isSafeInteger(result.data.pending)){stats=result.data;count=stats.pending;}
  }catch{/* The order list remains usable if the inbox cannot be read. */}
  if(no!==instructionRequestNo||!canUseInstructionInbox())return;
  const open=stats?.active||0;
  instructionButton.textContent=taskMode?'指導書指派 · '+(stats?open+' 未結':'待查'):
    '指導書留言 · '+(count===null?'待查':count+' 待回覆')+(open?' · '+open+' 未結':'');
  instructionButton.dataset.verify=verify?'yes':'no';
  if(verify)instructionButton.textContent='指導書留言 · 以 '+(role==='vic'?'Vic':'廠長')+' 重新驗證';
  instructionButton.classList.toggle('attention',count>0||open>0);
  window.erpInstructions?.syncInbox?.(stats);
}
instructionButton.onclick=async()=>{
  if(!canUseInstructionInbox())return;
  if(instructionButton.dataset.verify==='yes'){
    if(route.searchParams.get('embed')==='1')window.top.location.href='/?manager=1';
    else get('sign-in-link').click();
    return;
  }
  if(!window.erpInstructions?.openInbox){
    instructionButton.disabled=true;
    try{
      await new Promise((resolve,reject)=>{
        const script=document.createElement('script');
        script.src='/erp-instructions.js?build='+encodeURIComponent(document.documentElement.dataset.managerBuild);
        script.onload=resolve;script.onerror=reject;document.head.append(script);
      });
      if(!window.erpInstructions?.openInbox)throw Error();
    }catch{instructionButton.textContent='留言未載入，點此重試';return;}
    finally{instructionButton.disabled=false;}
  }
  window.erpInstructions.openInbox(canUseInstructionInbox,instructionMessages,refreshInstructionInbox,taskMode);
};

function node(tag,text='',className=''){
  const result=document.createElement(tag);
  result.textContent=text;
  if(className)result.className=className;
  return result;
}
function add(parent,tag,text,className){
  const result=node(tag,text,className);
  parent.append(result);
  return result;
}
function button(text,onClick,style=''){
  const result=node('button',text,'button '+style);result.type='button';
  result.addEventListener('click',onClick);
  return result;
}
function say(text,error=false){
  const host=get('feedback');
  host.replaceChildren(document.createTextNode(text));
  host.classList.toggle('error',error);
  if(pending)host.append(' ',button('續接原送出',()=>send(pending), 'subtle'));
}
function unknown(error){return !error.status||error.status>=500;}
async function request(path,body){
  const headers=hosted?{'Authorization':'Bearer '+token,'X-ERP-Role':role}:{'X-ERP-Pilot-Role':role};
  const options={cache:'no-store',headers,signal:AbortSignal.timeout(18000)};
  if(body){
    options.method='POST';
    options.headers['Content-Type']='application/json';
    options.body=JSON.stringify(body);
  }
  const measure=body?globalThis.erpUsage?.begin('managerWrite'):null;
  try{
    const response=await fetch(hosted&&path==='daily-plan'?worker+'/api/workstation/events?planning=1':endpoint+path,options);
    const data=await response.json();
    measure?.(response.ok&&data&&!data.error&&!data.pending&&data.ok!==false?data.duplicate||data.replayed?'retries':'successes':
      [400,401,403,404,409,422].includes(response.status)?'rejected':'unknown');
    if(hosted&&(response.status===401||response.status===403)){
      signIn(response.status===401?'ERP 登入已失效，請用原帳號重新登入。':'此帳號無法存取這項工作，請聯絡管理人員確認權限。');
    }
    if(!response.ok)throw Object.assign(new Error(data.error||'讀取未確認。'),{status:response.status});
    return data;
  }finally{measure?.('unknown');}
}
function editingAllowed(){return ['manager','vic'].includes(role)&&current?.day===current?.dates[0]&&!pending;}
const openCases=()=>current.cases.filter(item=>item.status!=='已結案');
const caseOverdue=item=>item.status!=='已結案'&&/^\d{4}-\d{2}-\d{2}$/.test(item.due||'')&&item.due<(current.dates?.[0]||current.day);
const sortedCases=items=>[...items].sort((a,b)=>Number(caseOverdue(b))-Number(caseOverdue(a))||
  (a.due||'9999').localeCompare(b.due||'9999')||String(a.orderNumber||'').localeCompare(String(b.orderNumber||'')));
const timestamp=value=>reading(new Date(value));
let formalReadinessBusy=false;
let shortageRows=null, shortageLimit=10;
let supplyRows=null, supplyBusy=false, supplyTruncated=false;
const supplyReceiptStates=new Map(),receiptQueue=[],shortageLookup=new Map();
let checkingReceipts=0,supplyRefreshQueued=false;
const skuKey=value=>String(value||'').trim().toUpperCase();
const orderKey=value=>String(value||'').replace(/-/g,'').toLowerCase();
function linkedOrders(job){
  const links=new Map(),valid=value=>/^[0-9a-f]{32}$/i.test(orderKey(value));
  if(valid(job.related_order))links.set(orderKey(job.related_order),{order_id:job.related_order});
  for(const event of Array.isArray(job.events)?job.events:[]){
    const d=event?.detail||{};
    if(event?.action==='unlink_shortage_order'&&valid(d.order_id)){links.delete(orderKey(d.order_id));continue;}
    if(event?.action==='link_shortage_order'&&valid(d.order_id)&&(!d.material_sku||skuKey(d.material_sku)===skuKey(job.material_sku)))
      links.set(orderKey(d.order_id),{order_id:d.order_id,needed:d.needed,missing:d.missing,recorded_at:event.recorded_at});
  }
  return [...links.values()];
}
const jobHasOrder=(job,id)=>linkedOrders(job).some(link=>orderKey(link.order_id)===orderKey(id));
const outsideTime=v=>v&&Number.isFinite(Date.parse(v))?new Date(Date.parse(v)+28800000).toISOString().slice(0,16).replace('T',' '):'待確認';
const assigned=(job,id)=>job.outlook?.allocations?.find(a=>orderKey(a.order_id)===orderKey(id))?.quantity;
function outsideProgress(job,id){
  const n=assigned(job,id),plan=job.outlook,f=job.fulfillment;
  if(f?.state==='stocked')return f.label+' · 本批實收 '+f.quantity+' '+(job.unit||'件')+' · '+outsideTime(f.at)+(id&&n!=null?' · 原分配 '+n:'')+' · 領料前核對庫存';
  return (id?(n==null?'未分配':'分配 '+n+' '+(job.unit||'件'))+' · ':'')+
    (f?[f.label,...f.risks].join(' · ')+' · ':'')+(plan?'後續 '+plan.remaining+' 站 · ':'')+'預計回廠 '+outsideTime(plan?.return_at)+' · 預計入庫 '+outsideTime(plan?.stock_at);
}
const shortageLinkKey='lematec-shortage-link:'+role;
let shortageLinkPending=null, shortageLinkBusy=false;
try{shortageLinkPending=JSON.parse(sessionStorage.getItem(shortageLinkKey)||'null');}catch{}
function showLinkReceipt(message){
  const host=get('shortage-link-receipt');host.hidden=false;host.replaceChildren(document.createTextNode(message));
  if(shortageLinkPending)host.append(' ',button('續接原關聯',()=>sendShortageLink()));
}
async function sendShortageLink(){
  if(!shortageLinkPending||shortageLinkBusy)return;
  shortageLinkBusy=true;const payload=shortageLinkPending;
  showLinkReceipt('正在確認關聯，請勿重複送出。');
  try{
    const response=await fetch(worker+'/api/supply/write',{method:'POST',cache:'no-store',signal:AbortSignal.timeout(18000),
      headers:{Authorization:'Bearer '+token,'X-ERP-Role':role,'Content-Type':'application/json'},body:JSON.stringify(payload)});
    const data=await response.json();
    if(!response.ok){
      if(response.status<500){sessionStorage.removeItem(shortageLinkKey);shortageLinkPending=null;}
      throw Error(data.error||'關聯結果未確認');
    }
    const unlink=payload.action==='unlink_shortage_order';
    const unlinkReceipt=data.row?.events?.some(event=>event.event_id===payload.operation_id&&event.action==='unlink_shortage_order'&&orderKey(event.detail?.order_id)===orderKey(payload.order_id));
    if(!data.row||data.row.id!==payload.job_id||(unlink?!unlinkReceipt:!jobHasOrder(data.row,payload.order_id)))throw Error('關聯回讀尚未確認');
    sessionStorage.removeItem(shortageLinkKey);shortageLinkPending=null;
    if(dialog.open)dialog.close();
    showLinkReceipt(unlink?'已記錄解除關聯，請以最新清單確認是否有人重新關聯；未異動庫存。':'已核對原訂單與工作單關聯；未預留或異動庫存。');
    await loadShortageSupply(true);
  }catch(error){showLinkReceipt(shortageLinkPending?'結果尚未確認，請用「續接原關聯」查核，勿另建關聯。':error.message);}
  finally{shortageLinkBusy=false;}
}
function confirmShortageUnlink(row,job){
  if(shortageLinkPending){showLinkReceipt('前一筆操作尚未確認，請先續接。');return;}
  const body=node('div');
  add(body,'p','解除訂單 '+(row.number||row.id)+' 與工作單 '+(job.work_number||job.id)+' 的追蹤關聯。','detail');
  add(body,'p','其他訂單關聯、原訂單、供應鏈工作單及庫存都會保留；解除原因會記錄供日後查核。','detail');
  const label=add(body,'label','解除原因（必填）'),reason=add(label,'textarea');reason.maxLength=500;reason.rows=3;reason.placeholder='例如：選錯工作單';
  const message=add(body,'p','','detail');message.setAttribute('role','alert');
  body.append(button('確認解除關聯',()=>{
    if(shortageLinkPending||shortageLinkBusy)return;
    const text=reason.value.trim();if(!text){message.textContent='請填寫解除原因後再確認。';reason.focus();return;}
    shortageLinkPending={action:'unlink_shortage_order',operation_id:crypto.randomUUID(),job_id:job.id,expected_version:job.version,order_id:row.id,reason:text};
    try{sessionStorage.setItem(shortageLinkKey,JSON.stringify(shortageLinkPending));}catch{shortageLinkPending=null;message.textContent='無法保存續接資料，尚未送出。';return;}
    if(dialog.open)dialog.close();sendShortageLink();
  },'primary'));
  openDialog('確認解除關聯',body);
}
function confirmShortageLink(row,job){
  if(shortageLinkPending){showLinkReceipt('前一筆關聯尚未確認，請先續接原關聯。');return;}
  const body=node('div');
  const requirement=row.lines.find(item=>skuKey(item.code)===skuKey(job.material_sku));
  add(body,'p','訂單 '+(row.number||'未編號')+' · '+job.material_sku+' 需求 '+(requirement?.needed??'待核對')+'、缺 '+(requirement?.missing??'待核對'),'detail');
  add(body,'p','關聯工作單 '+(job.work_number||'未編號')+'。此操作僅記錄追蹤關係，不預留、不扣料，也不增加庫存。','detail');
  const qty=node('input');qty.type='number';qty.min='0.0001';qty.step='0.0001';qty.inputMode='decimal';
  const field=add(body,'label','本單分配量（選填）');
  qty.placeholder=job.quantity?'本批可分配 '+Math.max(0,Math.round((job.quantity-(job.outlook?.allocated||0))*10000)/10000):'請先填工作數量';
  qty.disabled=!job.quantity;field.append(qty);
  const message=add(body,'p','','detail');message.setAttribute('role','alert');
  body.append(button('確認關聯',()=>{
    if(shortageLinkPending||shortageLinkBusy)return;
    if(!qty.validity.valid||Number(qty.value)>Number(requirement?.missing)||Math.round(Number(qty.value)*10000)>Math.round((job.quantity-(job.outlook?.allocated||0))*10000)){message.textContent='請核對缺料量與本批剩餘數量';return;}
    shortageLinkPending={action:'link_shortage_order',operation_id:crypto.randomUUID(),job_id:job.id,expected_version:job.version,order_id:row.id,...(qty.value?{allocated:Number(qty.value)}:{})};
    try{sessionStorage.setItem(shortageLinkKey,JSON.stringify(shortageLinkPending));}
    catch{shortageLinkPending=null;message.textContent='無法保存續接資料，尚未送出。請檢查瀏覽器儲存空間。';return;}
    if(dialog.open)dialog.close();
    sendShortageLink();
  },'primary'));
  openDialog('確認缺料關聯',body);
}
function updateReceiptCounts(){
  const el=get('supply-receipts');
  if(!el)return;
  const states=[...supplyReceiptStates.values()];
  const pending=states.filter(entry=>entry.pending).length;
  const failed=states.filter(entry=>!entry.pending&&entry.error).length;
  const unknown=states.filter(entry=>!entry.pending&&!entry.error&&entry.result?.state==='unknown').length;
  el.textContent=states.length?'入料憑證 '+states.length+' 筆 · 已查 '+(states.length-pending-failed)+' · 查詢中 '+pending+' · 失敗 '+failed+' · 已查待核對 '+unknown:'';
}
function receiptDetails(entry){
  const {job,result,box}=entry;
  if(!box)return;
  box.replaceChildren();
  if(entry.pending||entry.error){
    add(box,'p',entry.pending?'正在查詢入料憑證…':'本次查詢失敗，請重新核對入料憑證。','detail');
  }
  if(result){
    const quantity=result.state==='stocked'?' · '+result.quantity+' '+(job.unit||'件')+' · '+result.inbound_number:'';
    add(box,'p',(entry.pending||entry.error?'上次結果（非即時）':'')+result.label+quantity+' · '+timestamp(entry.checked),'detail');
  }
  if(!entry.pending&&(entry.error||result?.state==='unknown')){
    box.append(button('重新核對 '+(job.work_number||'此筆憑證'),()=>queueReceipt(entry)));
  }
}
function queueReceipt(entry){
  if(entry.pending||supplyReceiptStates.get(entry.job.id)!==entry)return;
  entry.pending=true;entry.error=false;
  receiptQueue.push(entry);
  receiptDetails(entry);
  if(entry.box?.isConnected)updateReceiptCounts();
  pumpReceipts();
}
function pumpReceipts(){
  while(checkingReceipts<4&&receiptQueue.length){
    const entry=receiptQueue.shift();
    if(supplyReceiptStates.get(entry.job.id)!==entry)continue;
    checkingReceipts++;
    checkReceipt(entry).finally(()=>{checkingReceipts--;pumpReceipts();});
  }
}
async function checkReceipt(entry){
  try{
    const response=await fetch(worker+'/api/supply/receipt-status?job_id='+encodeURIComponent(entry.job.id),{headers:{Authorization:'Bearer '+token,'X-ERP-Role':role},cache:'no-store',signal:AbortSignal.timeout(18000)});
    const result=await response.json();
    if(!response.ok||!result.ok||!result.label||!['stocked','pending','rejected','cancelled','unknown'].includes(result.state))throw Error('無法確認');
    entry.result=result;entry.checked=Date.now();
  }catch{entry.error=true;}
  finally{
    entry.pending=false;
    if(supplyReceiptStates.get(entry.job.id)===entry){receiptDetails(entry);updateReceiptCounts();}
  }
}
function refreshReceipts(){
  const previous=new Map(supplyReceiptStates);
  supplyReceiptStates.clear();
  for(const job of supplyRows){
    if(!job.inbound_receipt_id||!linkedOrders(job).length||supplyReceiptStates.has(job.id))continue;
    const old=previous.get(job.id);
    const entry=old?.job.inbound_receipt_id===job.inbound_receipt_id?old:{};
    entry.job=job;entry.box=null;
    supplyReceiptStates.set(job.id,entry);
    queueReceipt(entry);
  }
}
async function loadShortageSupply(afterWrite=false){
  if(!formalReadinessAllowed||!token)return;
  if(supplyBusy){if(afterWrite)supplyRefreshQueued=true;return;}
  supplyBusy=true;
  try{
    const response=await fetch(worker+'/api/supply/jobs',{headers:{Authorization:'Bearer '+token,'X-ERP-Role':role},cache:'no-store',signal:AbortSignal.timeout(18000)});
    const data=await response.json();
    if(!response.ok||!data.ok||!Array.isArray(data.rows))throw Error('供應鏈讀取失敗');
    supplyRows=data.rows.filter(row=>!row.archived_at);
    supplyTruncated=!!data.active_truncated;
    get('shortage-supply-status').textContent='供應鏈同料號紀錄僅供核對，尚未證明供應此訂單或已入庫。'+(supplyTruncated?' 供應鏈資料未完全載入。':'');
    refreshReceipts();
  }catch{
    supplyRows=null;supplyTruncated=false;supplyReceiptStates.clear();
    get('shortage-supply-status').textContent='供應鏈資料暫時無法確認，請重新讀取；不可視為沒有外部加工。';
  }finally{
    supplyBusy=false;renderShortages();if(current&&!taskMode)renderSupply();
    if(supplyRefreshQueued){supplyRefreshQueued=false;await loadShortageSupply();}
  }
}
function jumpTo(target){
  target.tabIndex=-1;
  target.focus({preventScroll:true});
  target.scrollIntoView({block:'start'});
}
function showShortages(orderId){
  const section=get('formal-readiness');
  if(section.hidden)return;
  const index=orderId?shortageRows?.findIndex(row=>orderKey(row.id)===orderKey(orderId)):-1;
  section.querySelector('details').open=true;
  globalThis.erpSearch?.cancel(get('shortage-search'));get('shortage-search').value='';
  shortageLimit=Math.max(10,(index??-1)+1);
  renderShortages();
  jumpTo(get('formal-readiness-items').children[index]||section);
}
function renderShortages(){
  const focused=document.activeElement;
  const resume=focused?.matches('.supply-lookup input')?{start:focused.selectionStart,end:focused.selectionEnd,order:focused.dataset.order}:null;
  const items=get('formal-readiness-items'), count=get('shortage-count');
  const metric=get('metrics').querySelector('[data-shortage] strong');
  if(metric)metric.textContent=shortageRows?.length??'待核';
  if(!shortageRows){items.replaceChildren();count.textContent='';get('more-shortages').hidden=true;return;}
  const term=get('shortage-search').value.trim().toLowerCase(),accepts=globalThis.erpSearch?.matcher(term);
  const visible=!term?shortageRows:shortageRows.filter(row=>accepts?accepts(row.number,...row.lines.map(item=>item.code)):[row.number,...row.lines.map(item=>item.code)].some(value=>String(value||'').toLowerCase().includes(term)));
  get('shortage-search').dataset.findTotal=visible.length;
  count.textContent='符合 '+visible.length+' 筆'+(visible.length>shortageLimit?' · 目前顯示 '+shortageLimit+' 筆':'');
  // Index this supply snapshot only. Preserve original job order across multiple SKUs.
  const jobsBySku=new Map();
  (supplyRows||[]).forEach((job,position)=>{
    const code=skuKey(job.material_sku);
    if(!jobsBySku.has(code))jobsBySku.set(code,[]);
    jobsBySku.get(code).push({job,position});
  });
  items.replaceChildren(...visible.slice(0,shortageLimit).map(row=>{
    const line=node('article','','case');
    add(line,'strong',row.number||'原單未編號');
    add(line,'p','交期 '+(row.due||'未填')+' · '+row.lines.map(item=>item.code+' 需求 '+item.needed+'、庫存 '+item.stock+'、缺 '+item.missing).join('；'),'detail');
    if(supplyRows){
      const codes=new Set(row.lines.map(item=>skuKey(item.code)));
      for(const item of row.lines){
        const linked=(jobsBySku.get(skuKey(item.code))||[]).map(entry=>entry.job).filter(job=>!job.archived_at&&job.status!=='已結案'&&jobHasOrder(job,row.id));
        if(!linked.length){add(line,'p',item.code+' · 尚未查到關聯安排','detail');continue;}
        const incoming=linked.filter(j=>!['stocked','rejected','cancelled'].includes(j.fulfillment?.state));
        const unconfirmed=incoming.some(j=>assigned(j,row.id)==null||j.status==='待送出'||j.fulfillment?.state==='unknown'||(j.unit||'件')!==(incoming[0].unit||'件'));
        const shortage=Math.round((item.missing-incoming.reduce((sum,j)=>sum+(assigned(j,row.id)||0),0))*10000)/10000;
        add(line,'p',item.code+' · '+(unconfirmed?'分配或到料待核對':shortage>0?'安排不足，尚差 '+shortage:'已安排，尚未入庫'),'detail');
        for(const job of linked)add(line,'p',job.work_number+' · '+outsideProgress(job,row.id)+ (job.fulfillment?.state!=='stocked'&&row.due&&job.outlook?.stock_at&&outsideTime(job.outlook.stock_at).slice(0,10)>row.due?' · 晚於訂單交期':''),'detail');
      }
      const matches=[...codes].flatMap(code=>jobsBySku.get(code)||[]).filter(({job})=>['待送出','加工中'].includes(job.status)).sort((a,b)=>a.position-b.position).map(entry=>entry.job);
      if(matches.length){
        add(line,'p','同缺料料號有 '+matches.length+' 筆待送出或加工中紀錄，請核對是否供應此單：','detail');
        const key=orderKey(row.id);
        const state=shortageLookup.get(key)||{expanded:false,query:''};
        const controls=add(line,'div','','supply-lookup');
        const results=add(line,'div');
        const search=node('input'),toggle=button('',()=>{
          if(!skuKey(state.query))state.expanded=!state.expanded;
          globalThis.erpSearch?.cancel(search);state.query='';search.value='';draw();
        });
        search.dataset.order=key;search.type='search';search.value=state.query;search.placeholder='搜尋工作單、供應商或料號';
        search.setAttribute('aria-label',search.placeholder+' · '+row.number);
        const feedback=node('p','','detail');feedback.setAttribute('role','status');
        controls.append(search,toggle,feedback);
        function draw(){
          shortageLookup.set(key,state);
          const q=skuKey(state.query).normalize('NFKC');
          const accepts=globalThis.erpSearch?.matcher(q);
          const hits=q?matches.filter(job=>{
            const values=[job.work_number,job.material_sku,...(job.steps||[]).map(step=>step.supplier)];
            return accepts?accepts(...values):values.some(v=>skuKey(v).normalize('NFKC').includes(q));
          }):matches;
          controls.hidden=matches.length<=3&&!q;
          toggle.textContent=q?'清除搜尋':state.expanded?'收合工作單':'展開全部 '+matches.length+' 筆';
          toggle.setAttribute('aria-expanded',String(!!q||state.expanded));
          search.dataset.findTotal=hits.length;
          feedback.textContent=q?'符合 '+hits.length+' 筆':'';
          results.replaceChildren();
          for(const job of (q||state.expanded?hits:hits.slice(0,3))){
            const step=Array.isArray(job.steps)?job.steps[Number(job.current_step)||0]:null;
            add(results,'p',[job.material_sku,job.work_number||'未編號',job.status,job.quantity==null?'數量未填':'數量 '+job.quantity+' '+(job.unit||'件'),step?.type,step?.supplier,job.due_date?'預計 '+job.due_date:'完成日未填'].filter(Boolean).join(' · '),'detail');
            if(jobHasOrder(job,row.id)){add(results,'p','已關聯此訂單 · 非預留庫存','detail');if(['vic','manager','purchase'].includes(role))results.append(button('解除關聯 '+(job.work_number||'工作單'),()=>confirmShortageUnlink(row,job)));}
            else if(job.related_order&&!/^[0-9a-f]{32}$/i.test(orderKey(job.related_order)))add(results,'p','工作單有舊文字關聯，請到供應鏈核對。','detail');
            else if(['vic','manager','purchase'].includes(role))results.append(button('確認關聯 '+(job.work_number||'工作單'),()=>confirmShortageLink(row,job)));
          }
        }
        const findJobs=()=>{state.query=search.value;draw();};
        if(globalThis.erpSearch)globalThis.erpSearch.bind(search,findJobs);
        else search.addEventListener('input',findJobs);
        draw();
        const link=add(line,'a','查看供應鏈','button');link.href='/?supply=1';
        if(route.searchParams.get('embed')==='1')link.target='_top';
      }else add(line,'p',supplyTruncated?'供應鏈資料未完全載入，請至供應鏈核對。':'未找到同料號待送出或加工中紀錄，請核對供應鏈或採購進度。','detail');
    }else add(line,'p','供應鏈進度尚未確認。','detail');
    if(taskMode){const link=add(line,'a','在 ERP 查看原單','button');link.href='/?order='+encodeURIComponent(row.id)+'&action=order';}
    else{
      const controls=add(line,'div','','row-actions');
      controls.append(button('查看原單',()=>showOrder(row.id)));
      const id=orderKey(row.id);
      const order=id&&current?.orders.find(o=>orderKey(o.id)===id);
      if(order&&editingAllowed()){
        const existing=sortedCases(openCases().filter(c=>orderKey(c.orderId)===id));
        if(existing.length){
          controls.append(button('查看首筆異常（共 '+existing.length+' 筆）',()=>jumpTo(get('case-'+existing[0].id)||get('cases-title'))));
        }else if(order.number){
          controls.append(button('交辦缺料',()=>{
            const issue=row.lines.map(item=>item.code+' 缺 '+item.missing).join('、');
            editCase(order,null,null,issue);
          }));
        }
      }
    }
    return line;
  }));
  if(!visible.length)add(items,'p',term?'找不到符合的缺料訂單，請換單號或料號搜尋。':'目前沒有已確認缺料的工單。','empty');
  if(resume){
    const target=[...items.querySelectorAll('.supply-lookup input')].find(el=>el.dataset.order===resume.order);
    target?.focus({preventScroll:true});target?.setSelectionRange(resume.start,resume.end);
  }
  get('more-shortages').hidden=visible.length<=shortageLimit;
}
async function loadFormalReadiness(){
  if(!formalReadinessAllowed||formalReadinessBusy||!token||get('main').hidden)return;
  formalReadinessBusy=true;
  const status=get('formal-readiness-status'),items=get('formal-readiness-items');
  try{
    const response=await fetch(worker+'/api/orders/readiness?production=1',{
      headers:{Authorization:'Bearer '+token,'X-ERP-Role':role},cache:'no-store',signal:AbortSignal.timeout(18000),
    });
    const report=await response.json();
    if(!response.ok||report.source!=='notion+supabase'||!Array.isArray(report.rows)||!report.readAt)throw Error('讀取失敗');
    const pending=report.rows.filter(row=>row.erpStatus==='待領料').length;
    const partial=report.rows.filter(row=>row.state==='partial');
    const shortage=report.rows.filter(row=>row.state==='shortage').concat(partial.filter(r=>r.lines.some(l=>l.missing>0)).map(r=>({...r,lines:r.lines.filter(l=>l.missing>0)})));
    const scheduled=report.rows.filter(row=>row.erpStatus==='待排程'&&row.state==='scheduled').length;
    const review=report.rows.filter(row=>['review','issued_pending_sync'].includes(row.state)).length;
    status.textContent='待領料 '+pending+' 筆 · 缺料 '+shortage.length+' 筆 · 部分領料 '+partial.length+' 筆 · 已領料待排程 '+scheduled+' 筆'+(review?' · 待核對 '+review+' 筆':'')+
      ' · 更新 '+timestamp(report.readAt)+'（台灣）';
    shortageRows=shortage;renderShortages();if(current&&!taskMode){renderOrders();renderSupply();}
  }catch{
    status.textContent='正式資料暫時無法核對，請按重新讀取。';
    shortageRows=null;renderShortages();if(current&&!taskMode){renderOrders();renderSupply();}
  }finally{formalReadinessBusy=false;}
}

async function load(day=current?.day,ordersOnly=false){
  if(!ordersOnly){loadFormalReadiness();loadShortageSupply();}
  if(isLoading)return;
  isLoading=true;get('refresh').disabled=true;
  say(hosted?'正在讀取正式 ERP 資料…':'正在讀取試行資料…');
  try{
    const previous=current?.day;
    const selected=day&&day!==current?.dates?.[0]?'?date='+encodeURIComponent(day):'';
    const data=await request(taskMode?'tasks':'today'+selected);
    if(hosted&&(data.synthetic!==false||data.source!=='erp'))throw Error('正式資料尚未接通。');
    current=data;

    if(previous!==current.day){filter='all';orderLimit=25;globalThis.erpSearch?.cancel(get('order-search'));get('order-search').value='';get('order-status-filter').value='';}
    if(taskMode)renderTasks();
    else render();
    say(pending?'有一筆送出尚待確認，請續接原紀錄。':(role==='vic'?'Vic · ':'')+'資料更新 '+timestamp(current.updatedAt));
    followMesRoute();
  }catch(error){
    say((current?'清單未更新，保留上次資料。':'清單未能讀取。')+(error.status?error.message:'請重新讀取。'),true);
  }finally{isLoading=false;get('refresh').disabled=false;}
}

function render(){
  const isToday=current.day===current.dates[0];
  get('title').textContent=isToday?'廠長今日工作':'明日工作預告';
  get('day-label').textContent=current.day+' · 台灣時間';
  get('today').setAttribute('aria-pressed',String(isToday));
  get('tomorrow').setAttribute('aria-pressed',String(!isToday));
  get('work-grid').hidden=false;
  document.querySelector('.section-nav').hidden=false;
  const entries=[
    ['all',isToday?(hosted?'未結工單':'今日工單'):'明日工單',current.orders.length],
    ...(isToday&&hosted?[['priority','今日優先',current.orders.filter(o=>o.assignment&&o.id===o.workId).length]]:[]),
    ['running','生產中',current.orders.filter(item=>item.erpStatus==='生產中').length],
    ['overdue','已逾交期',current.orders.filter(item=>isOverdue(item)).length],
    ['attention','待確認工單',current.orders.filter(item=>item.safety).length],
    ...(isToday?[['cases','未結異常',openCases().length]]:[]),
  ];
  if(hosted&&isToday&&(filter==='shared'||current.orders.some(o=>o.stockConflict?.length)))entries.push(['shared','共用不足',current.orders.filter(o=>o.stockConflict?.length).length]);
  if(formalReadinessAllowed)entries.splice(3,0,['shortage','目前缺料',shortageRows?.length??'待核']);
  get('metrics').replaceChildren(...entries.map(([value,label,count])=>{
    const tile=node('button',label,'metric'+(value==='attention'?' risk':''));
    tile.type='button';
    if(value==='shortage')tile.dataset.shortage='';
    tile.dataset.filter=value;
    if(!['cases','shortage'].includes(value))tile.setAttribute('aria-pressed',String(filter===value));
    if(['overdue','cases','shortage'].includes(value)&&count)tile.classList.add('risk');
    add(tile,'strong',count);
    tile.addEventListener('click',()=>{
      if(value==='cases'){jumpTo(get('cases-title'));return;}
      if(value==='shortage'){showShortages();return;}
      selectOrders(value);
    });
    return tile;
  }));
  renderShortages();
  renderOrders();
  renderSupply();
  renderCases();
  renderHandover(isToday);
}

function selectOrders(value){
  filter=value;orderLimit=25;
  globalThis.erpSearch?.cancel(get('order-search'));get('order-search').value='';
  get('order-status-filter').value='';
  for(const tile of get('metrics').querySelectorAll('[aria-pressed]')){
    tile.setAttribute('aria-pressed',String(tile.dataset.filter===value));
  }
  renderOrders();jumpTo(get('orders-title'));
}
function isOverdue(order){
  return /^\d{4}-\d{2}-\d{2}$/.test(order.due||'')&&order.due<current.dates[0]&&
    !['已完成','取消'].includes(order.erpStatus);
}

function renderOrders(){
  const term=get('order-search').value.trim().toLowerCase(),accepts=globalThis.erpSearch?.matcher(term);
  const status=get('order-status-filter').value;
  get('clear-filter').hidden=filter==='all'&&!status&&!term;
  const visible=current.orders.filter(order=>(filter==='all'||filter==='priority'&&order.assignment&&order.workId===order.id||filter==='running'&&order.erpStatus==='生產中'||
    filter==='shared'&&order.stockConflict?.length||filter==='attention'&&order.safety||filter==='overdue'&&isOverdue(order))&&(!status||order.erpStatus===status)&&(!term||(accepts?accepts(order.number,order.sku):[order.number,order.sku].some(value=>value?.toLowerCase().includes(term)))));
  visible.sort((a,b)=>(a.assignment?.rank??1000)-(b.assignment?.rank??1000)||(a.startAt||'9999').localeCompare(b.startAt||'9999')||
    (a.due||'9999').localeCompare(b.due||'9999')||(a.number||'').localeCompare(b.number||''));
  get('order-find').hidden=!hosted;
  get('order-search').dataset.findTotal=visible.length;
  get('order-result-count').textContent=(filter==='shared'?'共用不足（與單筆缺料可重疊）':filter==='overdue'?'逾期訂單':filter==='attention'?'待確認工單':filter==='running'?'生產中':'工單')+(status?' · '+status:'')+' · 符合 '+visible.length+' 筆／共 '+current.orders.length+' 筆明細 · '+new Set(current.orders.map(o=>o.number).filter(Boolean)).size+' 個已填單號';
  get('more-orders').hidden=!hosted||visible.length<=orderLimit;
  get('orders').replaceChildren(...(hosted?visible.slice(0,orderLimit):visible).map(orderRow));
  if(!visible.length)add(get('orders'),'p','目前沒有符合的工單。','empty');
}

function renderSupply(){
  const section=get('supply-work'),list=get('supply-list');
  if(hosted){
    section.hidden=route.searchParams.get('embed')==='1';
    get('supply-erp').hidden=false;
    list.replaceChildren();
    updateReceiptCounts();
    if(!supplyRows){get('supply-count').textContent='供應鏈資料尚未確認 · 廠長主責、採購協助';return;}
    const linked=supplyRows.filter(job=>linkedOrders(job).length);
    get('supply-count').textContent='已關聯工作單 '+linked.length+' 筆'+(supplyTruncated?'（資料未完全載入）':'')+' · 廠長主責、採購協助';
    if(!linked.length)add(list,'p','目前沒有已關聯的供應鏈紀錄；缺料清單可核對同料號工作單。','empty');
    for(const job of linked){
      const step=Array.isArray(job.steps)?job.steps[Number(job.current_step)||0]:null;
      const card=add(list,'article','','case');
      add(card,'h3',(job.work_number||'未編號')+' · '+(job.material_sku||'料號待核對'));
      add(card,'p',(job.work_number||'未編號')+' · '+(job.fulfillment?.label||job.status||'狀態待核對')+' · '+(job.quantity==null?'數量未填':'數量 '+job.quantity+' '+(job.unit||'件'))+' · '+(step?.type||'工項待核對')+' · '+(step?.supplier||'供應商待核對'),'detail');
      const due=job.outlook?.stock_at?outsideTime(job.outlook.stock_at).slice(0,10):job.due_date||'';
      add(card,'p','加工完成預計 '+(job.due_date||'待確認')+' · '+outsideProgress(job),'detail');
      for(const link of linkedOrders(job)){
        const order=current.orders.find(row=>orderKey(row.id)===orderKey(link.order_id));
        if(!order){add(card,'p','原單 '+link.order_id+' · 未在目前未結訂單中，請核對','detail');if(['vic','manager','purchase'].includes(role))card.append(button('解除關聯 '+link.order_id,()=>confirmShortageUnlink({id:link.order_id},job)));continue;}
        const live=shortageRows?.find(row=>orderKey(row.id)===orderKey(order.id))?.lines?.find(item=>skuKey(item.code)===skuKey(job.material_sku));
        const amount=live?'目前需求 '+live.needed+'、缺 '+live.missing:(link.needed!=null?'關聯時需求 '+link.needed+'、缺 '+link.missing+'（目前需求待核對）':'需求數量待核對');
        add(card,'p',(order.number||'未編號')+' · '+amount+' · 交期 '+(order.due||'未填')+(due&&order.due&&due>order.due?' · 晚於訂單交期':''),'detail');
        add(card,'p',assigned(job,order.id)==null?'尚未分配':'本單分配 '+assigned(job,order.id)+' '+(job.unit||'件'),'detail');
        card.append(button('查看原單 '+(order.number||''),()=>showOrder(order.id)));
        if(['vic','manager','purchase'].includes(role))card.append(button('解除關聯 '+(order.number||''),()=>confirmShortageUnlink(order,job)));
      }
      if(job.inbound_receipt_id){
        const entry=supplyReceiptStates.get(job.id);
        if(entry){entry.box=add(card,'div','','receipt-state');receiptDetails(entry);}
        else add(card,'p','入料憑證尚未核對','detail');
      }else add(card,'p','尚無正式入料憑證','detail');
      add(card,'p','多張訂單可能共用這批；需求不可視為已分配，庫存未預留，請勿將同批數量重複加計。','detail');
    }
    return;
  }
  const rows=current.orders.filter(order=>order.supply).sort((a,b)=>(a.supply.promised||'9999').localeCompare(b.supply.promised||'9999'));
  const supplyLate=job=>job.received!=null&&job.expected!=null&&job.promised&&job.received<job.expected&&job.promised<current.day;
  const overdue=rows.filter(({supply})=>supplyLate(supply)).length;
  section.hidden=false;
  get('supply-erp').hidden=!hosted;
  get('supply-count').textContent='廠長主責 · 採購協助 · '+rows.length+' 筆追蹤 · '+overdue+' 筆回廠逾期';
  list.replaceChildren();
  if(!rows.length)add(list,'p','本日沒有供應鏈試行資料。','empty');
  for(const order of rows){
    const job=order.supply;
    const card=add(list,'article','','case');
    const top=add(card,'div','','row-top');
    const late=supplyLate(job);
    add(top,'h3',job.workNumber+' · '+job.sku);
    add(top,'span',late?'回廠逾期':job.stage,'tag attention');
    add(card,'p',job.supplier+' · '+order.number,'detail');
    add(card,'p','承諾回廠 '+job.promised+' · 生產需求 '+job.needBy,'detail');
    add(card,'p','應回 '+(job.expected==null?'待確認':job.expected+' 件')+' · 已回 '+(job.received==null?'待確認':job.received+' 件')+' · '+(job.available==null?'可用量待確認':'可用 '+job.available+' 件'),'detail');
    const controls=add(card,'div','','row-actions');
    controls.append(button('查看供應鏈詳情',()=>showOrder(order.id)));
    const existing=openCases().find(item=>item.supplyId===job.id);
    if(existing)controls.append(button('查看交辦 · '+existing.status,()=>get('case-'+existing.id)?.focus()));
    else if(editingAllowed())controls.append(button('請採購協助',()=>editCase(order,null,job),'primary'));
  }
}

function renderTasks(){
  get('day-label').textContent=current.day+' · '+taskRoles[role];
  get('task-work').hidden=false;
  const host=get('tasks');
  const active=sortedCases(openCases());
  get('task-count').textContent=active.length+' 筆未結案 · 依處理期限排列';
  host.replaceChildren(...active.map(caseCard));
  if(!active.length)add(host,'p','目前沒有分配給本部門的未結異常。','empty');
  const closed=current.cases.filter(item=>item.status==='已結案');
  if(closed.length){
    const history=add(host,'details','','closed-group');
    add(history,'summary','已結案 '+closed.length+' 筆');
    for(const item of closed)history.append(caseCard(item));
  }
}

function clockDuration(ms){
  const s=Math.floor(ms/1000);
  return Number.isFinite(ms)?Math.floor(s/3600)+' 小時 '+Math.floor(s/60)%60+' 分 '+s%60+' 秒':'待核對';
}
function batchClock(b){
  const time=clockDuration(b.activeMs);
  const crew=b.crew?'目前 '+b.crew+' 人':b.lastCrew?'上次 '+b.lastCrew+' 人':'人數未記錄';
  return crew+' · 作業工時 '+time;
}
function orderRow(order){
  const article=node('article','','work-row'+(order.safety?' attention':''));
  article.dataset.order=order.id;
  const top=add(article,'div','','row-top');
  const identity=add(top,'div');
  add(identity,'h3',(order.number||'訂單號待核對')+' · '+(order.sku||'料號待核對'));
  add(identity,'p',order.label+' · '+order.owner,'detail');
  add(top,'span',order.erpStatus,'tag '+(order.safety?'attention':order.erpStatus==='生產中'?'running':''));
  const shortage=order.id&&shortageRows?.find(row=>orderKey(row.id)===orderKey(order.id));
  for(const g of order.stockConflict||[])add(article,'p','共用不足 · '+g.code+' 本筆需 '+g.own+' · '+g.count+' 筆合需 '+g.total+'／可用 '+g.available+' · 合計缺 '+g.gap+'，請確認優先順序','case-overdue');
  if(shortage)add(article,'p','缺料 · '+shortage.lines.map(item=>item.code+' 缺 '+item.missing).join('、'),'case-overdue');
  const isToday=current.day===current.dates[0];
  if(order.workId&&order.workId!==order.id)add(article,'p','與組立單共用實績，產量只計一次','detail');
  const a=order.assignment;
  if(a)add(article,'strong','順位 '+a.rank+' · '+(({line1:'產線一',line2:'產線二',line3:'產線三'})[a.line]||'未指定產線')+' · '+a.lead+' · 預計 '+a.crew+' 人','detail');
  const amounts=add(article,'p','','metrics-line');
  if(isToday)add(amounts,'strong',order.done==null?'今日回報：尚無紀錄':'今日回報：'+order.done+' 件');
  add(amounts,'span',order.planned==null?'訂單需求：待核對':'訂單需求：'+order.planned+' 件','detail');
  add(amounts,'span',order.cumulative==null?'累計報工：尚無紀錄':'累計報工：'+order.cumulative+' 件','detail');
  if(!isToday){
    add(amounts,'strong',order.startAt?'明日預計開工 '+timestamp(order.startAt):'明日開工時間待確認');
  }else{
    add(article,'p',order.daily==null?'今日目標未設定':'今日目標 '+order.daily+' 件','detail');
    if(order.startAt)add(article,'p','預計開工 '+timestamp(order.startAt),'detail');
  }
  if(isToday&&order.done!=null&&order.daily>0){
    const bar=add(article,'progress','','bar');
    bar.max=order.daily;bar.value=Math.min(order.done,order.daily);
    bar.setAttribute('aria-label','今日已回報完成件數');
  }
  add(article,'p',(order.safety?order.safety.request+' · ':'')+'交期 '+(order.due||'未填')+(isOverdue(order)?' · 已逾期':''),'detail');
  for(const batch of order.batches||[]){
    if(batch.estimatePct!=null)add(article,'p','第 '+batch.batch+' 批估計 '+batch.estimatePct+'%（另計實報件數）','detail');
    if(batch.quantity!=null){
      add(article,'p','第 '+batch.batch+' 批實報 '+batch.quantity+' 件 · '+batchClock(batch),'detail');
    }else if(batch.crew){
      const status={paused:'已暫停',review:'工時待核對',done:'待送檢',running:'作業中'}[batch.status];
      const label=status&&batch.status!=='running'?status+' · 紀錄 '+batch.crew+' 人':'現場 '+batch.crew+' 人作業';
      add(article,'p','批次 '+batch.batch+' · '+label,'detail');
    }
    if(batch.handoffId)add(article,'p','批次 '+batch.batch+' · '+(batch.handoffQuantity==null?'送檢數量待核對':'已送檢 '+batch.handoffQuantity+' 件'),'detail');
  }
  const actions=add(article,'div','','row-actions');
  actions.append(button('查看原單',()=>showOrder(order.id)));
  if(hosted&&editingAllowed()&&order.workId===order.id&&['待排程','生產中'].includes(order.erpStatus)&&
    !(order.erpStatus==='待排程'&&['domestic','overseas'].includes(order.kind)&&/^S-/i.test(order.sku||''))){
    actions.append(button(a?'調整人力':'安排人力',()=>editAssignment(order)));
    const plan=add(actions,'a','排程派工','button');
    plan.href='https://mes.lematec-erp.pages.dev/mes/?view=plan&order='+encodeURIComponent(order.id);
    plan.target='_top';
    const work=add(actions,'a','工時與報工','button');
    work.href=floorOrderUrl(order.id);
    work.target='_top';
  }
  if(shortage)actions.append(button('缺料明細',()=>showShortages(order.id)));
  if(hosted&&['manager','vic'].includes(role)&&order.erpStatus==='生產中'&&order.batches?.some(batch=>batch.status==='done')){
    const send=add(actions,'a','核對完工送檢','button');
    send.href=floorOrderUrl(order.id);
    send.target='_top';
  }
  if(editingAllowed())actions.append(button('交辦異常',()=>editCase(order)));
  return article;
}

function floorOrderUrl(id){
  return 'https://floor.lematec-erp.pages.dev/workstation/?order='+encodeURIComponent(id);
}

function renderCases(){
  const host=get('cases');
  if(current.day!==current.dates[0]){
    get('case-count').textContent='明日預告僅列排程，未結異常請回今日查看。';
    host.replaceChildren(button('回今日查看異常',async()=>{
      await load(current.dates[0]);
      if(current.day===current.dates[0])jumpTo(get('cases-title'));
    }));
    return;
  }
  const open=sortedCases(openCases());
  const overdue=open.filter(caseOverdue).length;
  get('case-count').textContent=open.length+' 筆未結案'+(overdue?' · '+overdue+' 筆已逾處理期限':'');
  host.replaceChildren();
  if(!open.length)add(host,'p','目前沒有未結異常。','empty');
  for(const item of open)host.append(caseCard(item));
  const closed=current.cases.filter(record=>record.status==='已結案');
  if(closed.length){
    const group=add(host,'details','','closed-group');
    add(group,'summary','已結案 '+closed.length+' 筆');
    for(const item of closed)group.append(caseCard(item));
  }
}

function caseCard(item){
  const card=node('article','','case'+(item.status==='已結案'?' closed':''));
  card.id='case-'+item.id;
  card.tabIndex=-1;
  const top=add(card,'div','','row-top');
  add(top,'h3',item.orderNumber);
  add(top,'span',item.status,'tag '+(item.status==='已結案'?'running':'attention'));
  if(caseOverdue(item))add(card,'p','處理期限已過，請追蹤接手部門。','case-overdue');
  add(card,'p',item.issue);
  if(item.supplyNumber)add(card,'p','供應鏈 '+item.supplyNumber+' · 廠長主責','detail');
  add(card,'p',item.owner+' · '+item.due+' 前處理','detail');
  add(card,'p',item.next,'detail');
  if(item.reviewAt)add(card,'p','下次檢視 '+item.reviewAt.replace('T',' '),'detail');
  if(item.evidence)add(card,'p','驗證證據 · '+item.evidence,'detail');
  if(item.activity?.length){
    const history=add(card,'details','','closed-group');
    history.open=item.status==='待驗證';
    add(history,'summary','處理紀錄 '+item.activity.length+' 筆');
    const timeline=add(history,'ol','','case-log');
    for(const event of [...item.activity].reverse()){
      const row=add(timeline,'li',timestamp(event.at)+' · '+event.actor+' · '+event.type+' · '+event.text);
      if(event.supplierEta)add(row,'p','供應商回覆回廠日 '+event.supplierEta);
      if(event.evidence)add(row,'p','佐證 · '+event.evidence);
    }
  }
  const controls=add(card,'div','','row-actions');
  if(editingAllowed()&&item.status!=='已結案'){
    const order=current.orders.find(row=>row.id===item.orderId)||
      {id:item.orderId,number:item.orderNumber,owner:item.owner};
    controls.append(button(item.status==='待驗證'?'核對處理結果':'更新異常',()=>editCase(order,item)));
  }
  if(taskMode&&item.status!=='已結案'&&!pending){
    if(item.status==='待接手')controls.append(button('確認接手',()=>send(taskCommand(item,'task-accept')),'primary'));
    controls.append(button(item.status==='待驗證'?'補充回覆':'回覆處理結果',()=>replyToCase(item)));
  }
  controls.append(button('查看原單',()=>showOrder(item.orderId,item.id)));
  return card;
}

function renderSupplyDetail(content,order){
  const job=order.supply;
  const section=add(content,'section','','source-section');
  add(section,'h3',job.workNumber+' · '+job.kind);
  add(section,'p',job.supplier+' · '+job.sku+' · '+job.stage,'detail');
  add(section,'p','原工單 '+order.number+' · 承諾回廠 '+job.promised+' · 生產需求 '+job.needBy,'detail');
  add(section,'p','應回 '+job.expected+' 件 · 已回 '+job.received+' 件 · '+(job.available===null?'可用量待確認':'可用 '+job.available+' 件'),'detail');
  add(section,'p',job.confirmedAt?'最近確認 '+timestamp(job.confirmedAt):'尚未取得供應商確認','detail');
  add(section,'p',job.issue,'detail');
}

function nextOrderLabel(record){
  const number=record?record.nextOrder:current.nextOrder?.number;
  const starts=record?record.nextStartAt:current.nextOrder?.startAt;
  return number?'明日首批 '+number+(starts?' · '+timestamp(starts):''):'明日首批未排定';
}

function renderHandover(isToday){
  const host=get('handover'), record=current.handover;
  host.replaceChildren();
  if(!isToday){
    add(host,'p',nextOrderLabel(),'detail');
    return;
  }
  const box=add(host,'div','','handover-result');
  if(record){
    add(box,'h3','已確認 · '+timestamp(record.updatedAt));
    add(box,'p',record.actor+' · 第 '+record.version+' 版','detail');
    add(box,'p','確認當時未結 '+record.open.length+' 筆 · '+nextOrderLabel(record),'detail');
    if(record.note)add(box,'p',record.note,'detail');
    reviewText(box,record);
    if(hosted&&current.tomorrowChoices&&(record.nextOrderId
       ?!current.tomorrowChoices.some(o=>o.id===record.nextOrderId&&o.startAt===record.nextStartAt)
       :current.tomorrowChoices.length>0))add(box,'p','明日排程已變更，請重新核對首批。','case-overdue');
    if(record.open.length){
      const list=add(box,'ul');
      for(const item of record.open)add(list,'li',item.orderNumber+' · '+item.owner+' · '+item.next,'detail');
    }
  }else{
    add(box,'h3','待確認');
    add(box,'p','未結 '+openCases().length+' 筆 · '+nextOrderLabel(),'detail');
  }
  if(editingAllowed())host.append(button(record?'更新收班確認':'收班確認',editHandover,'primary'));
  if(current.history?.length){
    const history=add(host,'details','','closed-group');
    add(history,'summary','近期收班紀錄');
    for(const entry of current.history){
      const row=add(history,'details','','closed-group');
      add(row,'summary',entry.day+' · '+entry.actor+' · 未結 '+entry.open.length+' 筆');
      add(row,'p',nextOrderLabel(entry),'detail');
      if(entry.note)add(row,'p',entry.note,'detail');
      reviewText(row,entry);
      if(entry.open.length){
        const items=add(row,'ul');
        for(const item of entry.open)add(items,'li',item.orderNumber+' · '+item.owner+' · '+item.next,'detail');
      }
    }
  }
}

function openDialog(title,body){
  get('dialog-title').textContent=title;
  get('dialog-body').replaceChildren(body);
  if(!dialog.open)dialog.showModal();
}
async function showOrder(orderId,caseId){
  const content=node('div');
  openDialog(hosted?'ERP 原工單':'ERP 原工單 · 試行',content);
  add(content,'p','正在核對原工單…','detail');
  try{
    const order=await request((taskMode?'task-order?id='+encodeURIComponent(caseId):'order?id='+encodeURIComponent(orderId)));
    content.replaceChildren();
    if(order.supply)renderSupplyDetail(content,order);
    if(role==='purchase'&&!hosted)return;
    if(hosted&&role!=='qc'){
      const link=add(content,'a','開啟 ERP 生產紀錄','button');
      link.href=floorOrderUrl(order.id)+'&history=1';
      link.target='_blank';link.rel='noopener';
    }
    const dl=node('dl','','details-grid');
    const shiftStatus=slot=>{
      const state=order.shiftReports?.[slot];
      return ['confirmed','reported'].includes(state?.state)?'已回報':state?.state==='overdue'?'逾期未報':state?.state==='pending'?'待回報':'尚無本時段紀錄';
    };
    const hours=!Number.isFinite(order.activeMs)?'尚無紀錄':clockDuration(order.activeMs);
    for(const [key,value] of Object.entries({
      原工單:order.number,料號:order.sku||'待核對原單物料關聯',原單狀態:order.erpStatus,交期:order.due,負責部門:order.owner,
      原單需求:order.planned==null?'待核對':order.planned+' 件',
      正式領料:order.pickingNumber||'請核對原單的領料紀錄',
      今日目標:order.daily==null?'未設定':order.daily+' 件',今日報工:order.done==null?'尚無紀錄':order.done+' 件',
      累計報工:order.cumulative==null?'尚無紀錄':order.cumulative+' 件',累計有效工時:hours,
      今日上午回報:shiftStatus('am'),今日下午回報:shiftStatus('pm'),原單ID:order.id,
    })){
      const cell=add(dl,'div');add(cell,'dt',key);add(cell,'dd',value);
    }
    content.append(dl);
    if(order.safety){
      const block=add(content,'section','','source-section');
      add(block,'h3',order.safety.label);
      add(block,'p',order.safety.source+' · '+order.safety.request,'detail');
      for(const material of order.safety.materials??[]){
        add(block,'p',hosted?material.code+' · 需求 '+material.needed+' 件 · 在庫 '+material.stock+' 件 · 尚缺 '+material.missing+' 件':material.sku+' · 需求 '+material.required+' 件 · 已發 '+material.issued+' 件 · 尚缺 '+material.remaining+' 件','detail');
      }
    }
    for(const batch of order.batches??[]){
      const section=add(content,'section','','source-section');
      add(section,'h3','現場批次 '+(batch.batch??batch.number??'—')+' · '+(batch.quantity??'—')+' 件已報工');
      if(batch.estimatePct!=null)add(section,'p','本批估計 '+batch.estimatePct+'%','detail');
      if(batch.startedAt)add(section,'p','實際開工 '+timestamp(batch.startedAt),'detail');
      if(batch.finishedAt)add(section,'p','實際完工 '+timestamp(batch.finishedAt),'detail');
      if('activeMs' in batch)add(section,'p',batchClock(batch),'detail');
      else if(batch.crew||batch.lastCrew)add(section,'p',(batch.crew?'目前 ':'上次 ')+(batch.crew??batch.lastCrew)+' 人作業','detail');
      if(batch.handoffId)add(section,'p','送檢 '+batch.handoffQuantity+' 件 · 回執 '+batch.handoffId,'detail');
    }
  }catch(error){content.textContent=error.message;}
}

function editCase(order,item,job=null,shortage=''){
  if(!editingAllowed())return;
  const form=get('case-form').content.firstElementChild.cloneNode(true);
  const fields=form.elements;
  fields.orderNumber.value=order.number;
  const supplyId=item?item.supplyId:job?.id;
  if(hosted||supplyId)fields.owner.add(node('option','採購'));
  fields.issue.value=item?.issue??(supplyId?job?.issue:order.safety?.request)??'';
  fields.owner.value=item?.owner??(supplyId?'採購':order.owner);
  fields.due.value=item?.due??current.day;
  fields.due.min=item?.due&&item.due<current.day?item.due:current.day;
  fields.next.value=item?.next??'';
  if(shortage){
    const reason='缺料 · '+shortage;
    fields.issue.value=reason.length<=fields.issue.maxLength?reason:'缺料項目較多，請核對原單缺料明細';
    fields.owner.value='';
    fields.next.value='請核對缺料數量，回覆預計到料日及補料安排。';
  }
  fields.reviewAt.value=item?.reviewAt??'';
  if(item){
    fields.status.value=item.status;fields.evidence.value=item.evidence;
    form.querySelector('[data-edit-only]').hidden=false;
    const adjustEvidence=()=>{
      const requireEvidence=fields.status.value==='已結案';
      form.querySelector('[data-evidence]').hidden=!requireEvidence&&!fields.evidence.value;
      fields.evidence.required=requireEvidence;
    };
    fields.status.addEventListener('change',adjustEvidence);adjustEvidence();
  }
  form.addEventListener('submit',event=>{
    event.preventDefault();
    send({action:item?'case-update':'case-create',requestId:crypto.randomUUID(),day:item?.day??current.day,
      expectedVersion:item?.version??0,orderId:order.id,id:item?.id,...(supplyId?{supplyId}:{}),
      issue:fields.issue.value,owner:fields.owner.value,due:fields.due.value,next:fields.next.value,reviewAt:fields.reviewAt.value,
      status:fields.status.value,evidence:fields.evidence.value},form);
  });
  openDialog(item?'更新異常':'交辦異常',form);
}

function taskCommand(item,action,fields={}){
  return {action,requestId:crypto.randomUUID(),day:item.day,expectedVersion:item.version,id:item.id,...fields};
}

function replyToCase(item){
  const form=node('form','','form');
  add(form,'p',item.orderNumber+' · '+item.issue,'detail');
  const result=add(add(form,'label','處理結果'),'textarea');
  result.maxLength=300;result.rows=3;result.required=true;
  const eta=role==='purchase'?add(add(form,'label','供應商回覆回廠日（選填）'),'input'):null;
  if(eta)eta.type='date';
  const evidence=add(add(form,'label','佐證（選填）'),'textarea');
  evidence.maxLength=240;evidence.rows=2;evidence.placeholder='例如領料回執或檢驗紀錄';
  add(form,'p','','form-message').setAttribute('role','status');
  const actions=add(form,'div','','form-actions');
  add(actions,'button','送出回覆','button primary').type='submit';
  form.addEventListener('submit',event=>{
    event.preventDefault();
    send(taskCommand(item,'task-reply',{text:result.value,evidence:evidence.value,...(eta?.value?{supplierEta:eta.value}:{})}),form);
  });
  openDialog('回覆處理結果',form);
}

function editAssignment(order){
  if(!editingAllowed()||!hosted)return;
  const form=node('form','','form'),a=order.assignment;
  add(form,'strong',order.number+' · '+order.sku);
  add(form,'p','同順位依開工時間排序。預計人數不會代替現場實際人數。','detail');
  const input=(label,value,max)=>{
    const el=add(add(form,'label',label),'input');el.required=true;
    if(max)Object.assign(el,{type:'number',inputMode:'numeric',min:'1',max:String(max),step:'1'});
    else el.maxLength=40;
    el.value=value??'';return el;
  };
  const target=input('今日目標件數',order.daily,order.planned);
  const rank=input('今日順位',a?.rank,999);
  const line=add(add(form,'label','預排產線'),'select');line.required=true;
  for(const [v,t] of [['','請選擇'],['line1','產線一'],['line2','產線二'],['line3','產線三']])line.add(new Option(t,v));
  line.value=a?.line||'';
  const lead=input('負責人或組別',a?.lead);
  const crew=input('預計人數',a?.crew,999);
  let ready;
  if(order.kind!=='assembly'){
    ready=add(add(form,'label','確認原單獨立生產且物料已備妥'),'input');ready.type='checkbox';ready.required=true;
  }
  const feedback=add(form,'p','','form-message');
  const submit=add(form,'button','儲存今日安排','button primary');submit.type='submit';
  function apply(assignment){
    if(!target.reportValidity()||ready&&!ready.reportValidity())return;
    const rid=crypto.randomUUID();
    send({type:'daily-plan',workUnitId:rid,requestId:rid,orderId:order.id,day:current.day,planVersion:order.planVersion,
      target:Number(target.value),assignment,quantityDelta:0,expectedVersion:0,occurredAt:new Date().toISOString(),
      ...(ready?{materialsReady:true}:{})},form);
  }
  form.addEventListener('submit',e=>{
    e.preventDefault();apply({rank:Number(rank.value),crew:Number(crew.value),lead:lead.value.trim(),line:line.value});
  });
  if(a)form.append(button('取消人力安排',()=>{
    if(target.value!==String(order.daily)){feedback.textContent='請還原今日目標後再取消人力安排。';return;}
    if(confirm('只取消今日順位和預派人力，保留目標、排程及報工？'))apply(null);
  }));
  openDialog('今日優先與人力',form);
}
const closingFields=[['inspection','已完待檢'],['inbound','合格待入庫'],['carry','未完待續'],['receiver','接手人'],['prep','首批備料及安排']];
function reviewText(host,record){
  if(!record.review)return;
  for(const [key,title] of closingFields)add(host,'p',title+' · '+record.review[key],'detail');
}
function editHandover(){
  if(!editingAllowed())return;
  const form=node('form','','form'), record=current.handover, open=openCases();
  add(form,'p','未結異常 '+open.length+' 筆 · 系統建議 '+nextOrderLabel(),'detail');
  const fields={},choices=current.tomorrowChoices||[];
  let first;
  if(hosted){
    first=add(add(form,'label','指定明日首批'),'select');
    if(!choices.length)first.add(new Option('尚無明日排程，請填寫安排',''));
    for(const o of choices)first.add(new Option(timestamp(o.startAt)+' · '+o.number+' · '+o.sku,o.id));
    if(record?.nextOrderId&&choices.some(o=>o.id===record.nextOrderId))first.value=record.nextOrderId;
    const rows=current.orders.filter(o=>o.workId===o.id);
    const pending=rows.filter(o=>o.erpStatus==='待檢驗'||o.batches?.some(b=>b.status==='done'));
    const carry=rows.filter(o=>o.erpStatus==='生產中'&&o.cumulative!==o.planned);
    add(form,'p','核對提示 · 待送檢或待檢 '+pending.length+' 張，生產中未報足 '+carry.length+' 張。待入庫請查品管及入料憑證。','detail');
    for(const [k,title] of closingFields){
      const wrap=add(form,'div');
      const box=fields[k]=add(add(wrap,'label',title),'input');
      box.required=true;box.maxLength=k==='receiver'?40:240;
      box.placeholder=k==='receiver'?'填姓名或組別':'填單號及下一步，無則填無';
      box.value=record?.review?.[k]||'';
      if(k==='receiver'||k==='prep')continue;
      const refs=k==='inspection'?pending:k==='carry'?carry:[];
      if(refs.length)add(wrap,'small','核對 '+refs.slice(0,5).map(o=>o.number).join('、')+(refs.length>5?' 等':''));
      wrap.append(button('確認無此項',()=>{box.value='無';}));
    }
  }
  if(open.length){
    const list=add(form,'ul');
    for(const item of open)add(list,'li',item.orderNumber+' · '+item.owner+' · '+item.next);
  }
  const label=add(form,'label','待續或明日首批說明'+(open.length?'':'（選填）'));
  const input=add(label,'textarea');
  input.maxLength=300;input.rows=3;input.required=open.length>0;input.value=record?.note??'';
  const feedback=add(form,'p','','form-message');feedback.setAttribute('role','status');
  const actions=add(form,'div','','form-actions');
  const submit=add(actions,'button','儲存收班確認','button primary');submit.type='submit';
  form.addEventListener('submit',event=>{
    event.preventDefault();
    send({action:'handover-save',requestId:crypto.randomUUID(),day:current.day,expectedVersion:record?.version??0,
      note:input.value,...(hosted?{review:Object.fromEntries(closingFields.map(([k])=>[k,fields[k].value.trim()])),
        nextOrder:choices.filter(o=>o.id===first.value).map(({id,number,startAt})=>({id,number,startAt}))[0]||null}:{}),openCases:open.map(item=>[item.id,item.version]).sort(([a],[b])=>a.localeCompare(b))},form);
  });
  openDialog('收班確認',form);
}

async function send(payload,form){
  if(sending||(!taskMode&&!['manager','vic'].includes(role))||(taskMode&&!Object.hasOwn(taskRoles,role))||
    (pending&&pending.requestId!==payload.requestId))return;
  const feedback=form?.querySelector('.form-message');
  const submit=form?.querySelector('button[type="submit"]');
  try{sessionStorage.setItem(pendingKey,JSON.stringify(payload));}
  catch{if(feedback)feedback.textContent='瀏覽器無法保留送出編號，請允許工作站儲存。';return;}
  pending=payload;sending=true;
  if(submit)submit.disabled=true;
  if(feedback){feedback.classList.remove('error');feedback.textContent='正在等待儲存回執…';}
  try{
    const planning=hosted&&!taskMode&&payload.type==='daily-plan';
    const data=await request(planning?'daily-plan':taskMode?'task-reply':'record',payload);
    const result=planning?{requestId:data.event?.requestId,record:{id:data.event?.eventId,updatedAt:data.daily?.plan?.updatedAt||new Date().toISOString()}}:data;
    if(result.requestId!==payload.requestId||!result.record?.id){
      throw Error('尚未收到相符的儲存回執。');
    }
    sessionStorage.removeItem(pendingKey);pending=null;
    if(dialog.open)dialog.close();
    const message=planning?'今日安排已儲存':taskMode?(payload.action==='task-accept'?'已接手':'已回覆廠長'):
      result.record.type==='handover'?'收班已確認':'異常已儲存';
    const receipt=get('last-receipt');
    receipt.textContent='最近回執 · '+message+' · '+result.requestId.slice(0,8)+' · '+timestamp(result.record.updatedAt);
    receipt.hidden=false;
    if(hosted&&payload.action!=='handover-save'){
      try{localStorage.setItem(planning?'erp-work-changed':'erp-case-changed',payload.requestId);}catch{}
    }
    await load();
  }catch(error){
    if(!unknown(error)){sessionStorage.removeItem(pendingKey);pending=null;}
    if(feedback){feedback.classList.add('error');feedback.textContent=error.message;}
    say(unknown(error)?'儲存結果未確認。請續接原送出。':error.message,true);
    if(unknown(error)&&form){
      const retry=button('續接原送出',()=>{retry.remove();send(payload,form);});
      feedback.after(retry);
    }
  }finally{
    sending=false;
    if(submit)submit.disabled=!!pending;
  }
}

const findOrders=()=>{orderLimit=25;renderOrders();};
if(globalThis.erpSearch)globalThis.erpSearch.bind(get('order-search'),findOrders);
else get('order-search').addEventListener('input',findOrders);
get('order-status-filter').addEventListener('change',()=>{orderLimit=25;renderOrders();});
const findShortages=()=>{shortageLimit=10;renderShortages();};
if(globalThis.erpSearch)globalThis.erpSearch.bind(get('shortage-search'),findShortages);
else get('shortage-search').addEventListener('input',findShortages);
get('more-shortages').addEventListener('click',()=>{shortageLimit+=10;renderShortages();});
get('more-orders').addEventListener('click',()=>{orderLimit+=25;renderOrders();});
document.querySelector('.section-nav a[href="#main"]').addEventListener('click',()=>{
  document.querySelector('.manager-overview').scrollTop=0;
});
get('close-dialog').addEventListener('click',()=>dialog.close());
get('refresh').addEventListener('click',()=>{refreshInstructionInbox();load();});
get('today').addEventListener('click',()=>{if(current)load(current.dates[0]);});
get('tomorrow').addEventListener('click',()=>{if(current)load(current.dates[1]);});
get('clear-filter').addEventListener('click',()=>selectOrders('all'));
setInterval(()=>{
  if(document.visibilityState==='visible')refreshInstructionInbox();
  if(document.visibilityState==='visible')loadFormalReadiness();
  if(document.visibilityState==='visible')loadShortageSupply();
},60000);
function refreshManagerOrders(){
  const focused=document.activeElement;
  const editing=get('main').contains(focused)&&focused.matches('input,select,textarea,button:focus-visible,summary:focus-visible');
  if(!get('main').hidden&&document.visibilityState==='visible'&&!dialog.open&&!sending&&!pending&&!editing)load(current?.day,true);
}
setInterval(refreshManagerOrders,20000);
document.addEventListener('visibilitychange',()=>{
  refreshManagerOrders();
  if(document.visibilityState==='visible')refreshInstructionInbox();
  if(document.visibilityState==='visible')loadFormalReadiness();
});
if(hosted){
  if(shortageLinkPending)showLinkReceipt('前一筆缺料關聯結果尚未確認，請續接原關聯。');
  window.addEventListener('storage',event=>{
    if(['erp-work-changed','erp-case-changed'].includes(event.key))refreshManagerOrders();
    if(event.storageArea===localStorage&&['lt','lr',null].includes(event.key))location.reload();
  });
  if(!token)signIn(needsPinFor?'請用 '+needsPinFor+' 自己的 ERP 密碼完成本分頁驗證，無需切換帳號。':
    taskMode?'請用 Vic、倉管、生管、品管或採購角色登入 ERP。':'請用 Vic 或廠長帳號登入 ERP。');
  else {refreshInstructionInbox();load();}
}else load();
