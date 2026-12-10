const get = id => document.getElementById(id);
const route = new URL(location.href);
const hosted=document.documentElement.dataset.managerRuntime==='erp';
const worker='https://green-wave-c22f.vic-e93.workers.dev';
const endpoint=hosted?worker+'/api/manager-pilot/':'/api/manager/';
let token='',role='';
if(hosted){
  try{
    const chosen=localStorage.getItem('lr');
    if(['manager','vic'].includes(chosen)&&sessionStorage.getItem('lematec_admin_pin_verified_'+chosen)==='1'){
      token=localStorage.getItem('lt')||'';
      if(token)role=chosen;
    }
  }catch{}
  get('manager-view').hidden=true;
  get('vic-view').hidden=true;
  get('return-erp').hidden=false;
}else role=route.searchParams.get('role')==='vic'?'vic':'manager';
const reportTime = new Intl.DateTimeFormat('zh-TW', {
  timeZone:'Asia/Taipei', month:'numeric', day:'numeric', hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});
const reading = reportTime.format.bind(reportTime);
const pendingKey = 'lematec-manager-pilot-receipt:'+(hosted?'erp':'local')+':'+role;
const dialog = get('detail');
let current, filter='all', isLoading=false, pending=null, sending=false;
if(role==='manager'){
  try{pending=JSON.parse(sessionStorage.getItem(pendingKey)||'null');}catch{}
}
if(!hosted)get(role==='manager'?'manager-view':'vic-view').setAttribute('aria-current','page');

function signIn(message){
  get('main').hidden=true;
  get('sign-in-message').textContent=message;
  get('sign-in').hidden=false;
  if(dialog.open)dialog.close();
}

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
  const response=await fetch(endpoint+path,options);
  const data=await response.json();
  if(hosted&&(response.status===401||response.status===403)){
    signIn('請以廠長或 Vic 角色重新登入 ERP。');
  }
  if(!response.ok)throw Object.assign(new Error(data.error||'讀取未確認。'),{status:response.status});
  return data;
}
function editingAllowed(){return role==='manager'&&current?.day===current?.dates[0]&&!pending;}
const openCases=()=>current.cases.filter(item=>item.status!=='已結案');
const timestamp=value=>reading(new Date(value));

async function load(day=current?.day,notice=''){
  if(isLoading)return;
  isLoading=true;get('refresh').disabled=true;
  if(!notice)say('正在讀取試行資料…');
  try{
    const previous=current?.day;
    const selected=day&&day!==current?.dates[0]?'?date='+encodeURIComponent(day):'';
    current=await request('today'+selected);
    if(previous!==current.day)filter='all';
    render();
    say(notice||(pending?'有一筆送出尚待確認，請續接原紀錄。':(role==='vic'?'Vic 查閱 · ':'')+'資料更新 '+timestamp(current.updatedAt)));
  }catch(error){
    say((current?'保留上次資料 · ':'')+error.message,true);
  }finally{isLoading=false;get('refresh').disabled=false;}
}

function render(){
  const isToday=current.day===current.dates[0];
  get('title').textContent=isToday?'廠長今日工作':'明日工作預告';
  get('day-label').textContent=current.day+' · 台灣時間';
  get('today').setAttribute('aria-pressed',String(isToday));
  get('tomorrow').setAttribute('aria-pressed',String(!isToday));
  get('work-grid').hidden=false;
  const entries=[
    ['all',isToday?'今日工單':'明日工單',current.orders.length],
    ['running','生產中',current.orders.filter(item=>item.erpStatus==='生產中').length],
    ['attention','待確認工單',current.orders.filter(item=>item.safety).length],
    ['cases','未結異常',openCases().length],
  ];
  get('metrics').replaceChildren(...entries.map(([value,label,count])=>{
    const tile=node('button',label,'metric'+(value==='attention'?' risk':''));
    tile.type='button';
    if(value!=='cases')tile.setAttribute('aria-pressed',String(filter===value));
    add(tile,'strong',count);
    tile.addEventListener('click',()=>{
      if(value==='cases'){get('cases-title').focus();return;}
      filter=value;render();
      [...get('metrics').children].find(item=>item.getAttribute('aria-pressed')==='true')?.focus();
    });
    return tile;
  }));
  get('clear-filter').hidden=filter==='all';
  const visible=current.orders.filter(order=>filter==='all'||filter==='running'&&order.erpStatus==='生產中'||
    filter==='attention'&&order.safety);
  visible.sort((a,b)=>a.due.localeCompare(b.due)||a.number.localeCompare(b.number));
  get('orders').replaceChildren(...visible.map(orderRow));
  if(!visible.length)add(get('orders'),'p','目前沒有符合的工單。','empty');
  renderCases();
  renderHandover(isToday);
}

function orderRow(order){
  const article=node('article','','work-row'+(order.safety?' attention':''));
  article.dataset.order=order.id;
  const top=add(article,'div','','row-top');
  const identity=add(top,'div');
  add(identity,'h3',order.number+' · '+order.sku);
  add(identity,'p',order.label+' · '+order.owner,'detail');
  add(top,'span',order.erpStatus,'tag '+(order.safety?'attention':order.erpStatus==='生產中'?'running':''));
  const amounts=add(article,'p','','metrics-line');
  add(amounts,'strong',order.done===null?'—':order.done+' 件');
  add(amounts,'span',current.day===current.dates[0]?'今日完成／計畫 '+order.daily+' 件':'計畫 '+order.daily+' 件','detail');
  if(order.done!==null&&order.daily>0){
    const bar=add(article,'progress','','bar');
    bar.max=order.daily;bar.value=Math.min(order.done,order.daily);
    bar.setAttribute('aria-label','今日已回報完成件數');
  }
  add(article,'p',(order.safety?order.safety.request+' · ':'')+'交期 '+order.due,'detail');
  const actions=add(article,'div','','row-actions');
  actions.append(button('查看原單',()=>showOrder(order.id)));
  if(editingAllowed())actions.append(button('交辦異常',()=>editCase(order)));
  return article;
}

function renderCases(){
  const host=get('cases');
  const open=openCases();
  get('case-count').textContent=open.length+' 筆未結案';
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
  const top=add(card,'div','','row-top');
  add(top,'h3',item.orderNumber);
  add(top,'span',item.status,'tag '+(item.status==='已結案'?'running':'attention'));
  add(card,'p',item.issue);
  add(card,'p',item.owner+' · '+item.due+' 前處理','detail');
  add(card,'p',item.next,'detail');
  if(item.reviewAt)add(card,'p','下次檢視 '+item.reviewAt.replace('T',' '),'detail');
  if(item.evidence)add(card,'p','驗證證據 · '+item.evidence,'detail');
  const controls=add(card,'div','','row-actions');
  if(editingAllowed()&&item.status!=='已結案'){
    const order=current.orders.find(row=>row.id===item.orderId);
    if(order)controls.append(button('更新異常',()=>editCase(order,item)));
  }
  controls.append(button('查看原單',()=>showOrder(item.orderId)));
  return card;
}

function renderHandover(isToday){
  const host=get('handover'), record=current.handover;
  host.replaceChildren();
  if(!isToday){
    add(host,'p','明日首批 '+current.nextOrder.number+' · '+current.nextOrder.target+' 件','detail');
    return;
  }
  const box=add(host,'div','','handover-result');
  if(record){
    add(box,'h3','已確認 · '+timestamp(record.updatedAt));
    add(box,'p',record.actor+' · 第 '+record.version+' 版','detail');
    add(box,'p','確認當時未結 '+record.open.length+' 筆 · 明日首批 '+record.nextOrder,'detail');
    if(record.note)add(box,'p',record.note,'detail');
    if(record.open.length){
      const list=add(box,'ul');
      for(const item of record.open)add(list,'li',item.orderNumber+' · '+item.owner+' · '+item.next,'detail');
    }
  }else{
    add(box,'h3','待確認');
    add(box,'p','未結 '+openCases().length+' 筆 · 明日首批 '+current.nextOrder.number,'detail');
  }
  if(editingAllowed())host.append(button(record?'更新收班確認':'收班確認',editHandover,'primary'));
}

function openDialog(title,body){
  get('dialog-title').textContent=title;
  get('dialog-body').replaceChildren(body);
  if(!dialog.open)dialog.showModal();
}
async function showOrder(orderId){
  const content=node('div');
  openDialog('ERP 原工單 · 試行',content);
  add(content,'p','正在核對原工單…','detail');
  try{
    const order=await request('order?id='+encodeURIComponent(orderId));
    const dl=node('dl','','details-grid');
    const shiftStatus=slot=>{
      const state=order.shiftReports?.[slot];
      return state?.state==='confirmed'?'已回報':state?.state==='overdue'?'逾期未報':state?.state==='pending'?'待回報':'尚無本時段紀錄';
    };
    const hours=order.activeMs===null?'待回報':(order.activeMs/60000).toLocaleString('zh-TW',{maximumFractionDigits:1})+' 分鐘';
    for(const [key,value] of Object.entries({
      原工單:order.number,料號:order.sku,原單狀態:order.erpStatus,交期:order.due,
      正式領料樣本:order.pickingNumber||'待領料或待核對',
      當日計畫:order.daily+' 件',當日報工:order.done===null?'待回報':order.done+' 件',
      累計報工:order.cumulative===null?'待回報':order.cumulative+' 件',有效工時:hours,
      上午回報:shiftStatus('am'),下午回報:shiftStatus('pm'),原單ID:order.id,
    })){
      const cell=add(dl,'div');add(cell,'dt',key);add(cell,'dd',value);
    }
    content.replaceChildren(dl);
    if(order.safety)add(content,'p',order.safety.source+' · '+order.safety.request,'detail');
  }catch(error){content.textContent=error.message;}
}

function editCase(order,item){
  if(!editingAllowed())return;
  const form=get('case-form').content.firstElementChild.cloneNode(true);
  const fields=form.elements;
  fields.orderNumber.value=order.number;
  fields.issue.value=item?.issue??order.safety?.request??'';
  fields.owner.value=item?.owner??order.owner;
  fields.due.min=current.day;fields.due.value=item?.due??current.day;
  fields.next.value=item?.next??'';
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
    send({action:item?'case-update':'case-create',requestId:crypto.randomUUID(),day:current.day,
      expectedVersion:item?.version??0,orderId:order.id,id:item?.id,
      issue:fields.issue.value,owner:fields.owner.value,due:fields.due.value,next:fields.next.value,reviewAt:fields.reviewAt.value,
      status:fields.status.value,evidence:fields.evidence.value},form);
  });
  openDialog(item?'更新異常':'交辦異常',form);
}

function editHandover(){
  if(!editingAllowed())return;
  const form=node('form','','form'), record=current.handover, open=openCases();
  add(form,'p','未結異常 '+open.length+' 筆 · 明日首批 '+current.nextOrder.number,'detail');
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
      note:input.value,openCases:open.map(item=>[item.id,item.version]).sort(([a],[b])=>a.localeCompare(b))},form);
  });
  openDialog('收班確認',form);
}

async function send(payload,form){
  if(sending||role!=='manager'||(pending&&pending.requestId!==payload.requestId))return;
  const feedback=form?.querySelector('.form-message');
  const submit=form?.querySelector('button[type="submit"]');
  try{sessionStorage.setItem(pendingKey,JSON.stringify(payload));}
  catch{if(feedback)feedback.textContent='瀏覽器無法保留送出編號，請允許工作站儲存。';return;}
  pending=payload;sending=true;
  if(submit)submit.disabled=true;
  if(feedback){feedback.classList.remove('error');feedback.textContent='正在等待儲存回執…';}
  try{
    const result=await request('record',payload);
    if(result.requestId!==payload.requestId||!result.record?.id){
      throw Error('尚未收到相符的儲存回執。');
    }
    sessionStorage.removeItem(pendingKey);pending=null;
    if(dialog.open)dialog.close();
    const message=result.record.type==='handover'?'收班已確認':'異常已儲存';
    await load(payload.day,message+' · 回執 '+result.requestId.slice(0,8)+' · '+timestamp(result.record.updatedAt));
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

get('close-dialog').addEventListener('click',()=>dialog.close());
get('refresh').addEventListener('click',()=>load());
get('today').addEventListener('click',()=>{if(current)load(current.dates[0]);});
get('tomorrow').addEventListener('click',()=>{if(current)load(current.dates[1]);});
get('clear-filter').addEventListener('click',()=>{filter='all';render();get('metrics').firstElementChild.focus();});
setInterval(()=>{
  if(!get('main').hidden&&document.visibilityState==='visible'&&!dialog.open&&!sending&&!pending&&!get('main').contains(document.activeElement))load();
},60000);
if(hosted){
  window.addEventListener('storage',event=>{
    if(event.storageArea===localStorage&&['lt','lr',null].includes(event.key))location.reload();
  });
  if(!token)signIn('請用現有 ERP 登入，並完成廠長或 Vic 角色的登入驗證。');
  else load();
}else load();
