// Standalone, best effort only. No DOM text, URLs, user names, form values or stable device identifiers.
(()=>{
'use strict';
const version=Number(new URL(document.currentScript.src).searchParams.get('build')?.replace(/^V\./,''));
const pages={"dashboard":"總覽","ops":"ERP看板","announce":"公告","notes":"記事","videos":"影音","orders":"訂單","corders":"蝦皮訂單","picking":"領料","inventory":"庫存","bom":"BOM管理","purchaseLedger":"進銷存","inbound":"入料","qc":"入料待檢","orderQc":"訂單待檢","sample":"製程抽檢","qcHistory":"檢驗紀錄","qcReport":"品管報表","analytics":"營運分析","usage":"系統使用分析","customers":"客戶","leave":"請假與外出","stocklog":"異動記錄","health":"健康檢查","permissions":"權限設定","schedule":"訂單進度","supply":"供應鏈追蹤","legacy":"生產排程","productionQueue":"待安排生產","workstation":"現場生產","managerWork":"主管交辦","wi":"工作指導書","mes":"製造總覽","mesApp":"MES工作站","floor":"現場報工","manager":"廠長工作站","live":"智慧看板操作","ess":"員工服務"};
const tasks={"orderSearch":"搜尋訂單","orderCreate":"新增訂單","orderShip":"出貨登記","orderDetail":"完整進度","pickCreate":"建立領料單","pickState":"領料處理","orderStock":"原單用料","inboundCreate":"建立入料單","inboundAction":"入料與檢驗","supplyWrite":"採購與加工更新","bomWrite":"儲存BOM","floorWrite":"報工與派工","mesWrite":"MES派工","managerWrite":"廠長交辦","essWrite":"請假與外出送出"};
const roles={"vic":"Vic","manager":"廠長","production":"生管","purchase":"採購","sales":"業務","warehouse":"倉管","qc":"品管","viewer":"檢視","ess":"員工服務"};
const devices={desktop:'電腦',phone:'手機',tablet:'平板'};
const fields='active_ms visits clicks attempts successes retries rejected unknown wait_ms slow exits'.split(' ');
const day=t=>new Date(t+28800000).toISOString().slice(0,10);
const base='https://green-wave-c22f.vic-e93.workers.dev/api/usage/';
const safe=fn=>{try{return fn();}catch{}};
const device=()=>Math.min(screen.width,screen.height)<600?'phone':navigator.maxTouchPoints>0&&Math.min(screen.width,screen.height)<1100?'tablet':'desktop';
const blank=()=>Object.fromEntries(fields.map(k=>[k,0]));
const noop=()=>{};
let read,owner,feature,last=0,touched=0,entered=false,waits=0,draft,queue=[],batch=new Map(),sending=false,epoch=0;
function current(){
  const c=read?.();
  return c?.token&&Object.hasOwn(roles,c.role)&&Object.hasOwn(pages,c.feature)?c:null;
}
function same(c){return c&&owner&&owner.role===c.role&&owner.token===c.token;}
function row(t,task='',area=feature){
  const d=day(t),key=d+'/'+area+'/'+task;
  if(!batch.has(key))batch.set(key,{day:d,feature:area,task,...blank()});
  return batch.get(key);
}
function focus(){return !document.hidden&&document.hasFocus()&&document.activeElement?.tagName!=='IFRAME';}
function tick(input=false,closing=false){
  const now=Date.now(),c=current();
  if(!same(c)){
    if(!c&&!owner)return;
    epoch++;batch.clear();queue=[];owner=c?{role:c.role,token:c.token}:null;last=now;waits=0;draft=null;feature=null;touched=0;entered=false;
    if(!c)return;
    if(!safe(()=>sessionStorage.getItem('usage-notice-v1'))){
      const notice=document.createElement('aside');
      notice.setAttribute('role','status');
      notice.style.cssText='position:fixed;z-index:2147483646;bottom:12px;left:50%;transform:translateX(-50%);max-width:95%;width:max-content;padding:10px 14px;background:#10263b;color:white;border-radius:12px;font-size:14px;pointer-events:none';
      notice.textContent='功能使用統計按角色彙總操作時間與結果，保留 90 天。不收集輸入內容。';
      document.body.append(notice);setTimeout(()=>notice.remove(),6500);
      safe(()=>sessionStorage.setItem('usage-notice-v1','1'));
    }
  }
  const active=focus()&&!closing;
  if(entered&&!waits&&(active||closing)&&now>=last&&now-last<=15000){
    const end=Math.min(now,touched+60000);
    for(let t=last;t<end;){
      const next=Math.min(end,(Math.floor((t+28800000)/86400000)+1)*86400000-28800000);
      row(t).active_ms+=next-t;t=next;
    }
  }
  if(feature!==c.feature||!active||now>=touched+60000)entered=false;
  feature=c.feature;last=now;
  if(input&&active)touched=now;
  if(active&&touched>0&&now<touched+60000&&!entered){row(now).visits++;entered=true;}
}
function click(task=''){
  safe(()=>{
    if(!focus())return;
    tick(true);
    if(entered&&(!task||Object.hasOwn(tasks,task)))row(Date.now(),task).clicks++;
  });
}
function begin(task){
  return safe(()=>{
    tick();
    if(!owner||!Object.hasOwn(tasks,task)||!entered)return noop;
    const started=Date.now(),area=feature,serial=epoch;
    if(draft?.task===task)draft=null;
    waits++;
    let done=false;
    const finish=result=>safe(()=>{
      if(done)return;
      done=true;clearTimeout(timer);tick();
      if(serial!==epoch)return;
      waits--;
      const now=Date.now(),r=row(now,task,area),ms=Math.max(0,Math.min(now-started,120000));
      r.attempts++;r.wait_ms+=ms;if(ms>=3000)r.slow++;
      r[['successes','rejected','retries'].includes(result)?result:'unknown']++;
    });
    const timer=setTimeout(()=>finish('unknown'),120000);
    return finish;
  })||noop;
}
function open(task){
  click(task);
  if(owner&&Object.hasOwn(tasks,task))draft={task,area:feature};
}
function close(){
  safe(()=>{
    tick();if(draft)row(Date.now(),draft.task,draft.area).exits++;draft=null;
  });
}
async function flush(){
  if(!owner||sending||!same(current()))return;
  const rows=[...batch.values()];
  batch.clear();
  while(rows.length)queue.push({id:crypto.randomUUID(),version,device:device(),rows:rows.splice(0,48)});
  // Bounded, memory-only queue. Never replay another role's batch.
  if(queue.length>12)queue.splice(0,queue.length-12);
  if(!queue.length)return;
  const b=queue[0],ess=owner.role==='ess';
  sending=true;
  try{
    const res=await fetch(base+(ess?'employee':'batch'),{method:'POST',redirect:'error',cache:'no-store',keepalive:true,
      headers:{Authorization:'Bearer '+owner.token,'Content-Type':'application/json',...ess?{}:{'X-ERP-Role':owner.role}},
      signal:AbortSignal.timeout(10000),body:JSON.stringify(b)});
    if(queue[0]===b&&([400,401,403].includes(res.status)||(res.ok&&(await res.json()).ok===true)))queue.shift();
  }catch{}finally{sending=false;}
}
function start(reader){
  if(read||!Number.isInteger(version)||version<616)return;
  read=reader;
  let signal=0;
  const input=e=>{
    if(!e.isTrusted)return;
    if(e.type==='click')return click();
    const now=Date.now();
    if(now-signal>300){signal=now;safe(()=>tick(true));}
  };
  for(const k of ['click','pointerdown','keydown','touchstart','wheel'])addEventListener(k,input,{capture:true,passive:true});
  const suspend=()=>{safe(()=>tick(false,true));flush().catch(noop);};
  addEventListener('blur',()=>safe(()=>tick(false,true)));
  addEventListener('pagehide',suspend);
  document.addEventListener('visibilitychange',()=>document.hidden?suspend():safe(()=>tick()));
  setInterval(()=>safe(()=>tick()),1000);
  setInterval(()=>flush().catch(noop),60000);
  safe(()=>tick());
}
function leave(){
  safe(()=>tick(false,true));
  flush().catch(noop);
  epoch++;batch.clear();queue=[];owner=null;feature=null;entered=false;draft=null;waits=0;touched=0;
}
// Keep the existing search wire key grouped by feature. Never store a search term.
// Sampling live input must not create requests for superseded keystrokes.
function searchTimer(){
  const serial=epoch,area=feature,started=Date.now();
  if(!owner||!entered||area==='ess')return noop;
  return ()=>safe(()=>{
    if(serial!==epoch||feature!==area||!focus())return;
    const elapsed=Math.min(120000,Math.max(0,Date.now()-started));
    const r=row(Date.now(),'orderSearch',area);
    r.attempts++;r.successes++;r.wait_ms+=elapsed;
    if(elapsed>=3000)r.slow++;
  });
}
window.erpUsage={start,begin,click,open,close,leave,searchTimer};

// Report is mounted only inside the Vic analytics view. No raw response string is rendered.
const accumulate=(total,row)=>{for(const k of fields)total[k]+=Number(row[k])||0;return total;};
function group(rows,key){
  const groups=new Map();
  for(const row of rows){
    const value=row[key];
    if(!groups.has(value))groups.set(value,blank());
    accumulate(groups.get(value),row);
  }
  return [...groups];
}
const duration=n=>n<60000?Math.round(n/100)/10+' 秒':n<3600000?(n/60000).toFixed(1)+' 分':(n/3600000).toFixed(1)+' 小時';
const style=`
:host{display:block;font:inherit;color:var(--text, #183045);font-size:15px;line-height:1.55}
*{box-sizing:border-box}h2,h3,p{margin:0}p,small{opacity:.86}h2{font-size:1.4rem}h3{font-size:1rem}
.head,.toolbar,.line{display:flex;align-items:center;gap:10px;flex-wrap:wrap}.head{justify-content:space-between}
button,input,select{color:inherit;background:var(--bg2,#fff);border:1px solid var(--border,#aac);padding:9px 12px;border-radius:10px;font:inherit;min-height:44px;max-width:100%;cursor:pointer}
button:hover,button[aria-pressed=true]{border-color:currentColor;box-shadow:inset 0 0 0 1px}
button:focus-visible{outline:3px solid #2499db}label{font-size:13px;display:grid;gap:3px;min-width:0}
#go-list{display:none}.toolbar{margin:14px 0;align-items:end;gap:8px}article,section{background:var(--bg2,#fff);border:1px solid var(--border,#ccd);border-radius:14px;padding:16px;min-width:0}
.cards,.body{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px;margin:14px 0}.cards b{font-size:1.32rem;display:block;font-variant-numeric:tabular-nums}
.body{grid-template-columns:1.25fr 1fr}section{display:flex;flex-direction:column;gap:9px}
.line{justify-content:space-between}button.rank{width:100%;text-align:left;background:transparent}
.track{height:7px;border-radius:8px;background:#8492a52c;display:block;margin:5px 0;overflow:hidden}
.track i{display:block;height:100%;background:#1bafa0;border-radius:6px}
details{margin:9px 0}summary{cursor:pointer;padding:5px 0;font-weight:bold}
.call{border-inline-start:4px solid #cf8f35;padding:6px 12px;background:#c8933612}
@media(max-width:850px){#go-list{display:block}.toolbar{gap:6px}.toolbar button{padding:8px;font-size:14px}.cards{grid-template-columns:repeat(2,minmax(0,1fr))}.body{grid-template-columns:1fr}section,article{padding:12px}.toolbar label{flex:1 1 125px}}
`;
const options=(map,all)=>'<option value="">'+all+'</option>'+Object.entries(map).map(([v,s])=>'<option value="'+v+'">'+s+'</option>').join('');
const back='<button type="button" id="back">← 營運分析</button>';
class UsageReport extends HTMLElement{
  connectedCallback(){
    if(this.shadowRoot||!this.hasAccess())return;
    const root=this.attachShadow({mode:'open'});
    const today=day(Date.now()),earliest=day(Date.now()-89*86400000);
    const dateInput=(id,title)=>'<label>'+title+'<input type="date" id="'+id+'" min="'+earliest+'" max="'+today+'"></label>';
    root.innerHTML='<style>'+style+'</style><div class="head"><h2>系統使用分析</h2>'+back+'</div>'+
      '<p>台灣時間 · 依角色彙總，保留 90 天</p>'+
      '<div class="toolbar"><button data-days="1">今天</button><button data-days="7">近 7 天</button><button data-days="30">近 30 天</button><button id="more" aria-controls="filters" aria-expanded="false">篩選</button></div>'+
      '<div id="filters" hidden><div class="toolbar">'+
      dateInput('from','開始日期')+dateInput('to','結束日期')+'<button id="refresh">查詢</button></div>'+
      '<div class="toolbar"><label>角色<select id="role">'+options(roles,'全部角色')+'</select></label><label>裝置<select id="device">'+options(devices,'全部裝置')+
      '</select></label><label>版本<select id="version"></select></label><label>排序<select id="sort"><option value="active_ms">操作時間</option><option value="visits">進入次數</option><option value="wait_ms">等待時間</option><option value="slow">等候達 3 秒</option><option value="unknown">結果未確認</option><option value="rejected">被拒絕</option></select></label></div></div><span id="scope"></span>'+
      '<div id="out" aria-live="polite"></div>';
    const $=id=>root.getElementById(id);
    this.$=$;this.seq=0;
    $('more').onclick=()=>{
      $('filters').hidden=!$('filters').hidden;
      $('more').setAttribute('aria-expanded',String(!$('filters').hidden));
    };
    $('back').onclick=()=>setAnalyticsView('overview');
    $('refresh').onclick=()=>this.load();
    for(const id of ['role','device','version','sort'])$(id).onchange=()=>{this.choice='';this.draw();};
    for(const id of ['from','to'])$(id).onchange=()=>{this.seq++;this.abort?.abort();this.pending=null;this.rows=null;$('out').textContent='按「查詢」更新日期區間。';};
    for(const b of root.querySelectorAll('[data-days]'))b.onclick=()=>{
      $('to').value=today;$('from').value=day(Date.now()-(+b.dataset.days-1)*86400000);this.load();
    };
    root.querySelector('[data-days="7"]').click();
  }
  hasAccess(){return safe(()=>ROLE==='vic'&&!!TOKEN&&CURRENT_TAB==='analytics')===true;}
  disconnectedCallback(){this.seq++;this.rows=null;this.abort?.abort();if(this.shadowRoot)this.shadowRoot.replaceChildren();}
  async load(){
    const $=this.$,from=$('from').value,to=$('to').value;
    if(this.pending===from+'/'+to&&this.hasAccess())return;
    const seq=++this.seq;this.pending=null;
    this.abort?.abort();this.rows=null;
    if(!this.hasAccess())return;
    if(!from||!to||from>to||!$('from').validity.valid||!$('to').validity.valid){$('out').textContent='請選擇最近 90 天內的日期，結束日不可早於開始日。';return;}
    $('scope').textContent='';
    for(const b of this.shadowRoot.querySelectorAll('[data-days]'))b.setAttribute('aria-pressed',String(to===day(Date.now())&&from===day(Date.now()-(+b.dataset.days-1)*86400000)));
    $('out').textContent='讀取統計中…';
    this.pending=from+'/'+to;this.abort=new AbortController();
    const timeout=setTimeout(()=>this.abort.abort(),20000);
    try{
      const res=await fetch(base+'report',{method:'POST',cache:'no-store',redirect:'error',signal:this.abort.signal,
        headers:erpWorkerHeaders({'Content-Type':'application/json','X-WI-Session':sessionStorage.getItem('wi_admin_ticket')||''}),
        body:JSON.stringify({from,to})});
      if(res.status===401||res.status===403)throw Error('auth');
      if(!res.ok)throw Error();
      const data=await res.json();
      if(!this.isConnected||!this.hasAccess()||seq!==this.seq)return;
      if(!Array.isArray(data.rows))throw Error();
      this.rows=data.rows.filter(r=>Object.hasOwn(pages,r.feature)&&Object.hasOwn(roles,r.role)&&Object.hasOwn(devices,r.device)&&Number.isInteger(r.version)&&/^\d{4}-\d\d-\d\d$/.test(r.day));
      const versions=[...new Set(this.rows.map(r=>r.version))].sort((a,b)=>b-a);
      $('version').innerHTML=options(Object.fromEntries(versions.map(v=>[v,'V.'+v])),'全部版本');
      this.choice='';this.draw();
    }catch(e){if(this.isConnected&&seq===this.seq)$('out').textContent=e.message==='auth'?'請重新以 Vic 身分驗證後查看。':'統計讀取失敗，請按查詢重試。';}
    finally{clearTimeout(timeout);if(this.seq===seq)this.pending=null;}
  }
  draw(){
    if(!this.rows||!this.hasAccess())return;
    const $=this.$,out=$('out'),by=$('sort').value;
    $('scope').textContent=['role','device','version','sort'].map(k=>$(k).selectedOptions[0]?.textContent).join(' · ');
    const filters=['role','device','version'].map(k=>[k,$(k).value]).filter(([,v])=>v);
    const features=new Map(),all=blank();
    for(const row of this.rows){
      if(filters.some(([k,v])=>String(row[k])!==v))continue;
      let bucket=features.get(row.feature);
      if(!bucket){
        bucket={total:blank(),roles:new Set(),days:new Set(),rows:[]};
        features.set(row.feature,bucket);
      }
      accumulate(all,row);accumulate(bucket.total,row);
      bucket.days.add(row.day);bucket.roles.add(row.role);bucket.rows.push(row);
    }
    if(!features.size){out.textContent='這段期間與篩選條件下尚無回報。舊版本沒有歷史計時，無法推算使用率。';return;}
    const list=[...features].map(([k,b])=>[k,b.total]).sort((a,b)=>b[1][by]-a[1][by]||b[1].visits-a[1].visits);
    const choice=features.has(this.choice)?this.choice:list[0][0],{rows:sub,total:s}=features.get(choice);
    const coverage=Object.fromEntries([...features].map(([k,b])=>[k,b.roles.size+' 種角色 · '+b.days.size+' 天']));
    const bar=(n,max)=>'<span class="track"><i style="width:'+Math.round(100*n/(max||1))+'%"></i></span>';
    const show=v=>by.endsWith('_ms')?duration(v):v+' 次';
    const stats=v=>'確認 '+v.successes+' · 重取回執 '+v.retries+' · 拒絕 '+v.rejected+' · 未確認 '+v.unknown;
    const card=(name,n)=>'<article>'+name+'<b>'+n+'</b></article>';
    const detail=(k,v)=>'<div><div class="line"><b>'+(k==='orderSearch'&&choice!=='orders'?'搜尋 · '+pages[choice]:tasks[k])+'</b><span>'+v.clicks+' 次操作 · '+v.attempts+' 次請求</span></div>'+
      (v.attempts?'<small>'+stats(v)+'<br>平均等候 '+(k==='orderSearch'&&v.wait_ms<v.attempts*1000?Math.round(v.wait_ms/v.attempts)+' 毫秒':duration(v.wait_ms/v.attempts))+' · 達 3 秒 '+v.slow+' 次</small>':'')+
      (v.exits?'<p>送出前關閉 '+v.exits+' 次</p>':'')+'</div>';
    const splits=(k,map)=>group(sub,k).sort((a,b)=>b[1].active_ms-a[1].active_ms).map(([v,r])=>'<div class="line"><span>'+(map?.[v]||'V.'+v)+'</span><span>'+r.visits+' 次 · '+duration(r.active_ms)+' · 慢請求 '+r.slow+'</span></div>').join('');
    const missing=Object.keys(pages).filter(v=>!list.some(([k])=>v===k));
    const days=group(sub,'day').sort((a,b)=>b[0].localeCompare(a[0]));
    const peak=Math.max(...days.map(([,v])=>v.active_ms));
    const actions=group(sub.filter(x=>Object.hasOwn(tasks,x.task)),'task').sort((a,b)=>b[1].attempts+b[1].clicks-a[1].attempts-a[1].clicks);
    out.innerHTML='<div class="cards">'+card('有效操作',duration(all.active_ms))+card('進入功能',all.visits+' 次')+card('請求等待',duration(all.wait_ms))+card('等候達 3 秒',all.slow+' / '+all.attempts)+'</div>'+
      '<details><summary>怎麼看這些數字？</summary>按功能看明細。切到背景或閒置 60 秒即停計，重新操作會再次計入進入次數。共用帳號無法推算實際人數。搜尋計至清單更新，另行載入歷史的時間不計。等待按請求加總，並行時可能重疊。關閉表單只統計新增訂單和出貨。</details>'+
      '<div class="body"><section><h3>功能排行 · '+$('sort').selectedOptions[0].textContent+'</h3>'+list.map(([k,v])=>'<button class="rank" data-id="'+k+'" aria-pressed="'+(k===choice)+'"><span class="line"><b>'+pages[k]+'</b><span>'+show(v[by])+'</span></span>'+bar(v[by],list[0][1][by])+'<small>'+coverage[k]+(by==='active_ms'?'':' · '+duration(v.active_ms))+' · 進入 '+v.visits+' 次 · 等候 '+duration(v.wait_ms)+'</small></button>').join('')+
      '<details><summary>尚無回報的功能（'+missing.length+'）</summary>'+missing.map(k=>pages[k]).join('、')+'<p>先核對角色權限、作業頻率與版本覆蓋，再訪談使用者。</p></details></section>'+
      '<section id="detail"><button id="go-list">↑ 回功能排行</button><h3>'+pages[choice]+' · 使用明細</h3><p>'+s.visits+' 次進入 · '+s.clicks+' 次點擊與操作事件</p>'+
      '<p class="call">'+(s.unknown||s.rejected?'先查未確認或被拒絕的操作，核對是否卡在權限或輸入。':s.slow?'有等候超過或達 3 秒的請求，優先檢查延遲。':s.exits?'有人開啟表單後關閉，建議訪談原因。':'搭配各角色的工作頻率評估，不以時長判斷效率。')+'</p>'+
      (actions.map(([k,v])=>detail(k,v)).join('')||'<p>僅有頁面活動，尚無已追蹤的操作結果。</p>')+
      '<h3>角色</h3>'+splits('role',roles)+'<h3>裝置</h3>'+splits('device',devices)+'<h3>版本比較</h3>'+splits('version')+
      '<details><summary>每日操作時間</summary>'+days.map(([d,r])=>'<div class="line">'+d+'<span>'+duration(r.active_ms)+'</span></div>'+bar(r.active_ms,peak)).join('')+'</details></section></div>'+
      '<small>僅統計已接入的操作。重取回執不重算新成功，未確認不代表失敗。離線、關閉或切換角色可能漏報。統計不含輸入內容或個人排名。</small>';
    $('go-list').onclick=()=>out.querySelector('.body').scrollIntoView({block:'start'});
    for(const btn of out.querySelectorAll('.rank'))btn.onclick=()=>{
      this.choice=btn.dataset.id;this.draw();
      if(matchMedia('(max-width:850px)').matches)$('detail').scrollIntoView({block:'start'});
      else out.querySelector('[aria-pressed=true]')?.focus({preventScroll:true});
    };
  }
}
customElements.define('erp-usage-report',UsageReport);
})();

// Shared UI behaviour, delivered in the common browser bundle. No query text is sent to analytics.
(()=>{
'use strict';
const fold=v=>String(v??'').normalize('NFKC').trim().toLowerCase();
function matcher(value){
  const terms=fold(value).split(/\s+/).filter(Boolean);
  return (...fields)=>{
    if(!terms.length)return true;
    const text=fold(fields.join(' '));
    return terms.every(t=>text.includes(t));
  };
}
const states=new WeakMap();
let banner,hide,notice=0;
function message(text){
  clearTimeout(hide);
  if(!banner?.isConnected){
    banner=document.createElement('div');
    banner.setAttribute('role','status');
    banner.setAttribute('aria-live','polite');
    banner.dataset.searchNotice='';
    banner.style.cssText='position:fixed;z-index:2147483646;left:50%;transform:translateX(-50%);bottom:max(12px,env(safe-area-inset-bottom));padding:7px 14px;border:1px solid #8fdfe4;border-radius:12px;color:white;background:#103949;max-width:92vw;box-sizing:border-box;font:600 14px/1.45 system-ui;pointer-events:none';
    document.body.append(banner);
  }
  banner.textContent=text;
  hide=setTimeout(()=>banner.remove(),1500);
}
function result(n){
  return n===0?'目前範圍查無結果，請調整關鍵字或篩選':Number.isInteger(n)?'符合 '+n+' 筆':'搜尋結果已更新';
}
// A single completed search per burst. The first keystroke, Enter and clear stay immediate.
function bind(input,draw){
  if(states.has(input))return;
  const s={last:-Infinity};
  states.set(input,s);
  input.enterKeyHint='search';
  function cancel(){
    clearTimeout(s.timer);
    s.timer=null;
    input.removeAttribute('aria-busy');
  }
  function flush(){
    cancel();
    if(!input.isConnected||s.composing)return;
    s.last=performance.now();
    const mark=++notice;
    const finish=window.erpUsage?.begin('orderSearch');
    try{
      draw();
      if(mark===notice&&input.isConnected)message(result(Number(input.dataset.findTotal)));
      requestAnimationFrame(()=>finish?.('successes'));
    }catch(error){
      finish?.('rejected');
      message('未能更新清單，請重新搜尋');
      throw error;
    }
  }
  input.addEventListener('compositionstart',()=>{s.composing=true;cancel();++notice;message('輸入中…');});
  input.addEventListener('compositionend',()=>{s.composing=false;s.last=performance.now();queue();});
  function queue(event){
    if(event?.isComposing||s.composing)return;
    if(!input.value||(!s.timer&&performance.now()-s.last>110))return flush();
    cancel();++notice;message('搜尋中…');
    input.setAttribute('aria-busy','true');
    s.timer=setTimeout(flush,85);
  }
  input.addEventListener('input',queue);
  input.addEventListener('keydown',event=>{
    if(event.key!=='Enter'||event.isComposing||s.composing||event.keyCode===229)return;
    event.preventDefault();
    if(s.timer)flush();
  });
  s.cancel=cancel;
}
window.erpSearch={fold,matcher,bind,cancel:input=>states.get(input)?.cancel()};
// Explicit forms keep their own submit, paging, role and history logic.
// Observe only declared search controls; never dispatch synthetic form events.
const composing=new WeakSet();
const target=e=>e.composedPath?.()[0]||e.target;
const declared=input=>input?.matches?.('input[data-find-apply],input[data-find-live],input[data-find-choice]');
const blocked=(input,e)=>e.isComposing||e.keyCode===229||composing.has(input)||input._composing;
function submitted(input){
  const id=input.id,mark=++notice,finish=window.erpUsage?.begin('orderSearch');
  message('搜尋中…');
  requestAnimationFrame(()=>requestAnimationFrame(()=>{
    const next=document.getElementById(id);
    // A rejected edit can leave the original form mounted.
    const applied=next&&next!==input;
    finish?.(applied?'successes':'unknown');
    if(mark!==notice)return;
    if(next?.id==='ordSearchQ'){banner?.remove();return;}
    if(!applied){banner?.remove();return;}
    if(next.dataset.findHistory&&document.getElementById('history-search-'+next.dataset.findHistory)?.textContent){
      banner?.remove();return;
    }
    message(result(Number(next.dataset.findTotal)));
  }));
}
document.addEventListener('compositionstart',e=>{
  const el=target(e);
  if(declared(el))composing.add(el);
},true);
document.addEventListener('compositionend',e=>composing.delete(target(e)),true);
document.addEventListener('keydown',e=>{
  const input=target(e);
  if(e.key!=='Enter'||!declared(input))return;
  if(blocked(input,e)){e.stopImmediatePropagation();if(input.form)e.preventDefault();return;}
  if(input.hasAttribute('data-find-apply')&&!input.form)submitted(input);
},true);
document.addEventListener('submit',e=>{
  const input=e.target.querySelector?.('input[data-find-apply]');
  if(!input)return;
  if(blocked(input,e)){e.preventDefault();e.stopImmediatePropagation();return;}
  submitted(input);
},true);
document.addEventListener('click',e=>{
  const button=target(e)?.closest?.('button[data-find-for]');
  if(!button)return;
  const input=document.getElementById(button.dataset.findFor);
  if(!input)return;
  if(blocked(input,e)){e.preventDefault();e.stopImmediatePropagation();return;}
  submitted(input);
},true);
document.addEventListener('input',e=>{
  const input=target(e);
  if(!declared(input)||blocked(input,e))return;
  if(input.hasAttribute('data-find-apply')){
    ++notice;
    if(input.id==='ordSearchQ')banner?.remove();else message('按 Enter 或「搜尋」更新結果');
    return;
  }
  if(!input.hasAttribute('data-find-live')&&!input.hasAttribute('data-find-choice'))return;
  // Time only the last completed update. Local material selectors still invalidate stale IDs synchronously.
  const mark=++notice,started=performance.now(),record=window.erpUsage?.searchTimer?.();
  requestAnimationFrame(function painted(){
    if(mark!==notice||!input.isConnected||composing.has(input))return;
    if(input.getAttribute('aria-busy')==='true'){
      if(performance.now()-started<2000)requestAnimationFrame(painted);
      return;
    }
    record?.();
  });
},true);
})();
