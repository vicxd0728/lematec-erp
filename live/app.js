'use strict';
(()=>{
  const $=id=>document.getElementById(id);
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
  const fmt=n=>Number.isFinite(n)?n.toLocaleString('zh-TW'):'—';
  const clock=new Intl.DateTimeFormat('zh-TW',{timeZone:'Asia/Taipei',hourCycle:'h23',hour:'2-digit',minute:'2-digit',second:'2-digit'});
  const stages=['生產中','待排程','待領料','待檢驗','待出貨'];
  const sections=['orders','incoming','supply','outings','announcements'];
  let storageBlocked=false;
  function session(){try{return [localStorage.getItem('lt')||'',localStorage.getItem('lr')||''];}catch{storageBlocked=true;return ['',''];}}
  const [token,role]=session();
  globalThis.erpUsage?.start(()=>session()[0]===token&&session()[1]===role?{token,role,feature:'live'}:null);
  const floor=['vic','manager','purchase','warehouse','production','sales','viewer','ai'].includes(role);
  const desk=['vic','manager','purchase','warehouse','sales','viewer','qc'].includes(role);
  const titles={general:'通用',overview:'生產總覽',all:'全廠',map:'工廠地圖',line1:'產線一',line2:'產線二',line3:'產線三',shipping:'出貨',supply:'供應鏈',checks:'品管',office:'辦公室'};
  const factory=['all','map','line1','line2','line3'],business=['shipping','supply','checks','office'];
  const available=Object.keys(titles).filter(k=>k==='general'?desk&&floor:(k==='overview'||factory.includes(k))?floor:desk);
  const query=new URLSearchParams(location.search);
  const screen=/^[1-8]$/.test(query.get('screen'))?query.get('screen'):'1';
  const key=n=>'lematec-live-v3:'+role+':'+n;
  const base=available.filter(k=>!['overview','office','map','line1','line2','line3'].includes(k));
  const defaults=base.length>=2?base:available;
  const safeRead=k=>{try{return JSON.parse(localStorage.getItem(k))}catch{return null}};
  function store(k,data){
    try{localStorage.setItem(k,JSON.stringify(data));return true;}
    catch{$('memo').hidden=false;$('memo').textContent='瀏覽器無法儲存設定，僅本次有效。';}
  }
  function profile(n){
    const v=safeRead(key(n)),seq=available.filter(k=>Array.isArray(v?.queue)&&v.queue.includes(k));
    return {queue:seq.length>=2?seq:defaults,mode:available.includes(v?.mode)?v.mode:available[0],
      rotate:v?.rotate??(desk&&floor),seconds:[10,20,30,60].includes(v?.seconds)?v.seconds:20,priority:v?.priority!==false};
  }
  let {mode,queue,rotate,seconds,priority}=profile(screen);
  const direct=query.get('view');
  if(available.includes(direct)){mode=direct;rotate=false;}
  if(query.get('rotate')==='1'&&floor){queue=factory;rotate=true;seconds=30;if(!queue.includes(mode))mode='all';}
  if(rotate&&!queue.includes(mode))mode=queue[0];
  const urlFor=(n,v)=>'/live/?screen='+n+(v?'&view='+v:'');
  const remember=()=>{
    if(!daily.enabled)normal={mode,queue,rotate,seconds,priority};
    normal.priority=priority;
    store(key(screen),normal);
    history.replaceState(null,'',urlFor(screen));
  };
  const main=document.querySelector('main'),nav=document.querySelector('nav'),options=$('options');
  nav.innerHTML=available.map(k=>`<a data-view="${k}" href="${urlFor(screen,k)}">${titles[k]}</a>`).join('');
  $('slot').innerHTML=Array.from({length:8},(_,i)=>`<option value="${i+1}">螢幕 ${i+1}</option>`).join('');
  let snapshot,production,officeData,page=0,pages=1,autopage=true,turn=0,left=seconds,busy=false,locked=false;
  let incidents=[],breaking=null,remaining=0,wait=0;
  const sources={live:{},office:{}};
  const officeMode=()=>business.includes(mode);
  const scope=()=>rotate?queue:[mode];
  const uses=(what)=>scope().some(k=>k==='general'||(k==='overview'&&what==='live')||(what==='live'?factory:business).includes(k));
  const needed=()=>Object.keys(sources).filter(uses);
  const stale=type=>!navigator.onLine||!sources[type].last||sources[type].error||Date.now()-sources[type].last>65000||
    (type==='live'&&scope().includes('overview')&&production&&
      (!production.trend||Math.abs(Date.now()-Date.parse(production.readAt))>65000||
       production.day!==new Date(Date.now()+28800000).toISOString().slice(0,10)));
  const relevant=k=>scope().some(v=>v==='general'||v==='office'||(v==='checks'&&['incoming','orders'].includes(k))||(v==='shipping'&&k==='orders')||v===k);
  const partial=()=>uses('office')&&sections.some(k=>relevant(k)&&officeData?.[k]==null);
  const unhealthy=()=>needed().some(stale)||partial();
  // The daily list is separate from the V.3 fallback and never leaves this browser.
  const dailyKey=n=>key(n)+':daily';
  const lengths=[10,20,30,60];
  const timeOK=t=>typeof t==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  const taipei=()=>new Date(Date.now()+8*3600000).toISOString().slice(11,16);
  const covers=(p,t)=>p.start<p.end?t>=p.start&&t<p.end:t>=p.start||t<p.end;
  function problem(rows){
    for(const [i,p] of rows.entries()){
      const prefix='時段 '+(i+1);
      if(!timeOK(p?.start)||!timeOK(p?.end))return prefix+' 請填寫開始及結束時間。';
      if(p.start===p.end)return prefix+' 開始與結束時間相同，請調整時間。';
      if(!Array.isArray(p.views)||!p.views.length||p.views.some(v=>!available.includes(v)))return prefix+' 請選至少一個可查看的畫面。';
      if(!lengths.includes(p.seconds))return prefix+' 請選擇每頁停留秒數。';
      const j=rows.slice(0,i).findIndex(r=>covers(r,p.start)||covers(p,r.start));
      if(j>=0)return '時段 '+(j+1)+' 與 '+(i+1)+' 重疊，請調整開始或結束時間。';
    }
    return '';
  }
  function dailyFor(n){
    const d=safeRead(dailyKey(n));
    const invalid=d!=null&&(!Array.isArray(d.rows)||!!problem(d.rows));
    const rows=invalid?[]:d?.rows||[];
    const hold=available.includes(d?.hold)?d.hold:d?.hold==='rotate'?'rotate':null;
    return {rows,enabled:d?.enabled===true&&!!rows.length,hold,invalid};
  }
  let normal=profile(screen),daily=dailyFor(screen),currentPeriod=null;
  const planner=$('planner'),detail=$('ov-detail'),editing=()=>options.open||planner.open||detail.open;
  const scheduled=()=>daily.enabled&&!daily.hold;
  const canInterrupt=()=>rotate||!!currentPeriod;
  function matchPeriod(){
    const t=taipei();
    return scheduled()?daily.rows.find(p=>covers(p,t))||null:null;
  }
  function applyTime(force=false,initial=false){
    const p=matchPeriod();
    if(!force&&p===currentPeriod)return false;
    currentPeriod=p;
    queue=p?p.views:normal.queue;
    seconds=p?p.seconds:normal.seconds;
    rotate=p?queue.length>1:daily.hold==='rotate'||(!daily.hold&&normal.rotate);
    const target=p?queue[0]:daily.hold&&daily.hold!=='rotate'?daily.hold:
      rotate&&!queue.includes(normal.mode)?queue[0]:normal.mode;
    if(initial){mode=target;left=seconds;return true;}
    breaking=null;wait=0;left=seconds;
    switchTo(target);
    return true;
  }
  function override(value){
    if(!daily.enabled)return;
    currentPeriod=null;daily.hold=value;
    queue=normal.queue;seconds=normal.seconds;
    store(dailyKey(screen),daily);
  }
  function periodLabel(){
    if(!daily.enabled)return '';
    if(daily.hold)return '時段暫停';
    if(currentPeriod)return currentPeriod.start+'–'+currentPeriod.end;
    const t=taipei(),next=daily.rows.find(p=>p.start>t)||daily.rows[0];
    return '預設 · '+next.start+' 接續';
  }
  function editorRows(){
    return [...$('periods').children].map(el=>({
      start:el.querySelector('.start').value,end:el.querySelector('.end').value,
      views:[...el.querySelectorAll(':checked[type=checkbox]')].map(x=>x.value),
      seconds:Number(el.querySelector('.seconds').value)
    }));
  }
  function checkEditor(){
    const rows=editorRows();
    const message=problem(rows)||(!rows.length&&$('enabled').checked?'請新增時段，或取消啟用。':'');
    $('problem').textContent=message;$('saveDaily').disabled=!!message;
    rows.forEach((p,i)=>{
      const el=$('periods').children[i];
      el.querySelector('b').textContent='時段 '+(i+1);
      el.querySelector('.seconds').disabled=p.views.length<2;
      el.querySelector('.summary').textContent=(p.start&&p.end&&p.start>p.end?'跨日 · ':'')+
        (p.views.length===1?'單頁顯示':p.views.length?'輪播 '+p.views.length+' 頁':'請選畫面');
    });
  }
  function appendPeriod(p){
    const el=document.createElement('section');
    el.className='period';
    el.innerHTML=`<div class="periodHead"><b></b><span class="summary"></span><button class="remove">移除</button></div>
      <div class="times"><label>開始<input class="start" type="time" value="${p.start}" required></label>
       <label>結束<input class="end" type="time" value="${p.end}" required></label>
       <label>每頁停留<select class="seconds">${lengths.map(n=>`<option value="${n}" ${n===p.seconds?'selected':''}>${n} 秒</option>`).join('')}</select></label></div>
      <div class="views">${available.map(k=>`<label><input type="checkbox" value="${k}" ${p.views.includes(k)?'checked':''}>${titles[k]}</label>`).join('')}</div>`;
    el.querySelector('.remove').onclick=()=>{
      el.remove();if(!$('periods').children.length)$('enabled').checked=false;checkEditor();
    };
    $('periods').append(el);return el;
  }
  function renderEditor(){
    const n=$('planSlot').value,plan=n===screen?daily:dailyFor(n),p=n===screen?normal:profile(n);
    $('outside').textContent=plan.invalid?'原設定無效，請重新設定。':'未設定時段沿用'+(p.rotate?'輪播 · '+p.queue.map(k=>titles[k]).join('、'):'固定 · '+titles[p.mode]);
    $('periods').replaceChildren();$('enabled').checked=plan.enabled;
    plan.rows.forEach(appendPeriod);checkEditor();planner.scrollTop=0;
  }
  $('planSlot').innerHTML=$('slot').innerHTML;
  $('daily').onclick=()=>{$('planSlot').value=screen;renderEditor();planner.showModal()};
  $('planSlot').onchange=renderEditor;
  $('dismiss').onclick=()=>planner.close();
  $('enabled').onchange=checkEditor;
  $('periods').oninput=checkEditor;
  $('periods').onchange=checkEditor;
  $('addPeriod').onclick=()=>{
    const n=$('planSlot').value,p=n===screen?normal:profile(n);
    const start=editorRows().at(-1)?.end||'08:00';
    const el=appendPeriod({start,end:String((Number(start.slice(0,2))+1)%24).padStart(2,'0')+start.slice(2),
      seconds:p.seconds,views:[n===screen?mode:p.mode]});
    $('enabled').checked=true;checkEditor();el.scrollIntoView({block:'center'});
    el.querySelector('.start').focus({preventScroll:true});
  };
  $('saveDaily').onclick=()=>{
    checkEditor();if($('saveDaily').disabled)return;
    const n=$('planSlot').value;
    const plan={enabled:$('enabled').checked,hold:null,rows:editorRows().sort((a,b)=>a.start.localeCompare(b.start))};
    if(!store(dailyKey(n),plan)){$('problem').textContent='無法儲存。請允許此網站使用本機儲存空間。';return;}
    planner.close();
    if(n!==screen){location.assign(urlFor(n));return;}
    daily=plan;history.replaceState(null,'',urlFor(screen));applyTime(true);
  };
  $('resumeDaily').onclick=()=>{
    daily.hold=null;store(dailyKey(screen),daily);history.replaceState(null,'',urlFor(screen));applyTime(true);
  };
  function catchUp(){
    if(!locked&&!document.hidden&&!editing()&&daily.enabled)return applyTime();
  }
  planner.onclose=catchUp;options.onclose=catchUp;
  function menu(){
    $('resumeDaily').hidden=!(daily.enabled&&daily.hold);
    $('daily').setAttribute('aria-pressed',String(!!scheduled()));
    $('daily').textContent='每日時段';
    for(const el of nav.children){
      if(el.dataset.view===mode)el.setAttribute('aria-current','page');else el.removeAttribute('aria-current');
    }
    setTheme();
    document.title='LEMATEC LIVE｜'+(titles[mode]||'智慧看板');
    document.body.classList.toggle('single',['line1','line2','line3'].includes(mode));
    document.body.classList.toggle('detail',officeMode()&&mode!=='office');
    $('pin').setAttribute('aria-pressed',String(!rotate&&!currentPeriod));
    $('rotate').setAttribute('aria-pressed',String(!!rotate));
    $('priority').setAttribute('aria-pressed',String(priority));
    $('priority').textContent='異常優先 '+(priority?'開':'關');
  }
  const positions=new Map();
  let dwell=0;
  function advance(){
    turn++;
    if(officeMode()){
      $('office').querySelectorAll('[data-step]').forEach(b=>{const k=b.dataset.step;offsets[k]=(offsets[k]||0)+1;});
    }else if(mode!=='general')page=(page+1)%pages;
  }
  function switchTo(next,manual=false){
    if(!available.includes(next))return;
    if(manual){override(next);rotate=false;breaking=null;wait=0;}
    if(next!==mode){
      if(!manual&&rotate&&autopage&&left<=0)advance();
      positions.set(mode,{turn,page});
      ({turn,page}=positions.get(next)||{turn:0,page:0});
    }
    if(next!=='supply'&&mode==='supply'){arrivalFilter='all';offsets.supply=0;}
    mode=next;autopage=true;left=seconds;dwell=0;
    if(manual)remember();
    menu();evaluateAlerts();draw();update();
    if(needed().some(stale)||scope().includes('overview')&&!production?.trend)refresh();
    if(manual)scrollTo(0,0);
  }
  function jump(e){
    const next=e.target.closest('[data-view]')?.dataset.view;
    if(!next||e.ctrlKey||e.metaKey||e.shiftKey)return;
    e.preventDefault();switchTo(next,true);
  }
  nav.onclick=jump;$('general').onclick=jump;$('interrupt').onclick=jump;
  $('pin').onclick=()=>switchTo(mode,true);
  function play(){
    override('rotate');rotate=true;breaking=null;switchTo(queue.includes(mode)?mode:queue[0]);remember();
  }
  $('rotate').onclick=()=>{if(rotate)switchTo(mode,true);else play()};
  $('priority').onclick=()=>{priority=!priority;if(!priority)breaking=null;remember();menu();evaluateAlerts();draw();update()};
  function choices(){
    const n=$('slot').value,hasPlan=n===screen?daily.enabled:dailyFor(n).enabled;
    const p=n===screen?hasPlan?normal:{queue,priority,seconds}:profile(n);
    $('optionsHint').hidden=!hasPlan;
    $('optionsHint').textContent='此螢幕有每日時段。儲存會更新空檔的設定並暫停時段，需要時請按「恢復時段」。';
    $('choices').innerHTML=available.map(k=>`<label><input type="checkbox" value="${k}" ${p.queue.includes(k)?'checked':''}>${titles[k]}</label>`).join('');
    $('duration').value=p.seconds;$('urgent').checked=p.priority;validate();
  }
  const selection=()=>[...$('choices').querySelectorAll(':checked')].map(e=>e.value);
  function validate(){
    $('apply').disabled=selection().length<2;
    $('hint').textContent=$('apply').disabled?'輪播至少要選兩個畫面。':'按分頁順序播放，手動點選分頁會切換為固定。';
  }
  $('settings').onclick=()=>{$('slot').value=screen;choices();options.showModal()};
  $('slot').onchange=choices;$('choices').onchange=validate;$('close').onclick=()=>options.close();
  function save(auto){
    const n=$('slot').value,chosen=selection();
    const p={queue:chosen.length>=2?chosen:profile(n).queue,priority:$('urgent').checked,seconds:Number($('duration').value),rotate:auto,
      mode:auto?chosen[0]:mode};
    if(!p.mode)return;
    store(key(n),p);
    if(n!==screen){
      const other=dailyFor(n);
      if(other.enabled)store(dailyKey(n),{...other,hold:auto?'rotate':p.mode});
    }else normal=p;
    options.close();
    if(n!==screen){location.assign(urlFor(n));return;}
    ({queue,priority,seconds}=p);mode=p.mode;
    if(auto)play();else switchTo(mode,true);
  }
  $('fixedSave').onclick=()=>save(false);$('apply').onclick=()=>save(true);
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
    const num=titles[line].slice(2),i=turn%Math.max(1,list.length),b=list[i];
    const head=`<div class="linehead"><h2>產線${num}</h2><b>${b?esc(label(b)):'無進行中批次'}</b>
      <small>${list.length>1?(i+1)+' / '+list.length+'　':''}${b?'批次 '+fmt(b.batch):'LINE 0'+line.at(-1)}</small></div>`;
    if(!b)return `<article data-state="idle">${head}<div class="empty"><div><h3>等待現場開工</h3><p>現場選擇產線並開始計時後，這裡會自動更新。</p></div><span class="digit">0${line.at(-1)}</span></div></article>`;
    const percent=Number.isFinite(b.quantity)&&b.planned>0?Math.floor(100*b.quantity/b.planned):null;
    const extra=b.startedAt?fmt(b.crew)+' 人　已作業 '+duration(b.startedAt):percent==null?'件數待核對':'剩餘 '+fmt(b.planned-b.quantity)+' 件';
    return `<article data-state="${esc(b.state)}">${head}
       <h3 class="${b.sku.length>24?'long':''}">${esc(b.sku||'料號待核對')}</h3>
       <div class="metadata"><span>${esc(b.number||'原單未編號')}</span><span>${extra}</span></div>
       <div class="amount"><span><small>本批完成　</small>${fmt(b.quantity)} / ${fmt(b.planned)} <small>件</small></span><strong>${percent==null?'—':fmt(percent)+'%'}</strong></div>
       ${meter(b.quantity,b.planned)}</article>`;
  }
  function row(o,day){
    const due=o.due?.slice(0,10),past=due&&due<day;
    const recent=o.batches||[];
    const active=recent.filter(b=>b.state==='running');
    const state=o.state?label(o):o.review?'關聯待核對':o.shared?'共用組立單':
      recent.some(b=>b.state==='review')?'工時待核對':recent.some(b=>b.state==='done')?'待送檢':
      active.length?[...new Set(active.map(b=>b.line==='line1'?'產線一':b.line==='line2'?'產線二':b.line==='line3'?'產線三':'產線待核對'))].join('、'):
      recent.length?label(recent[0]):o.erpStatus==='生產中'?'未見計時':o.erpStatus;
    const color=/待核對|未見|待料/.test(state)?'warn':active.length||o.state==='running'?'good':'blue';
    const code=(s,cls)=>`<span class="${cls} ${String(s).length>20?'small':''}">${esc(s)}</span>`;
    const daily=!o.state&&!o.review&&!o.shared&&o.today?.target>0&&Number.isFinite(o.today.quantity);
    const amount=o.quantity==null?'<span class="dim">'+(o.review?'數量待核對':'無報工數 · 需求 '+fmt(o.planned))+'</span>':
      (o.state?'本批 ':'累計 ')+fmt(o.quantity)+' / '+fmt(o.planned);
    return `<div class="row">
       <span class="${color}">${esc(state)}</span>${code(o.sku||'料號待核對','sku')}${code(o.number||'原單未編號','order')}
       <span class="meter">${meter(o.quantity,o.planned)}<span>${amount}${daily?'<small class="daily">今日 '+fmt(o.today.quantity)+' / '+fmt(o.today.target)+'</small>':''}</span></span>
       <span class="date ${past?'risk':due===day?'warn':''}">${due?(past?'已逾期 ':due===day?'今日 ':'交期 ')+esc(due.slice(5).replace('-','/')):'未填交期'}</span></div>`;
  }
  const offsets={};
  let arrivalFilter='all';
  const supplyActive=r=>['加工中','待送出'].includes(r.status);
  const stampDay=iso=>Number.isFinite(Date.parse(iso))?new Date(Date.parse(iso)+28800000).toISOString().slice(0,10):'';
  const eta=iso=>stampDay(iso)?stampDay(iso).slice(5).replace('-','/')+' '+clock.format(Date.parse(iso)).slice(0,5):'待確認';
  const supplyUnits=(q,r)=>q==null?'未分配':Number(q).toLocaleString('zh-TW',{maximumFractionDigits:4})+' '+r.unit;
  const received=r=>r.fulfillment?.state==='stocked';
  const riskOrder=r=>!received(r)&&r.links?.find(a=>a.atRisk);
  const supplyRisk=(r,d)=>r.fulfillment?.partial?'部分入庫待核對':received(r)?'':['rejected','cancelled','unknown'].includes(r.fulfillment?.state)?r.fulfillment.label:
    r.fulfillment?.risks?.includes('入庫逾期')?'入庫逾期':riskOrder(r)?'晚於交期':r.back&&Date.parse(r.back)<Date.parse(d.readAt)?'回廠逾時':r.late?(r.stage?'本關逾期':'加工逾期'):'';
  function arrivals(d){
    const day=d.day,list=d.supply||[];
    const plus=n=>new Date(Date.parse(day+'T00:00:00Z')+n*86400000).toISOString().slice(0,10);
    const nextDay=plus(1),lastDay=plus(6);
    const today=list.filter(r=>stampDay(r.back)===day),tomorrow=list.filter(r=>stampDay(r.back)===nextDay);
    const risk=list.filter(r=>supplyRisk(r,d)),week=list.filter(r=>stampDay(r.back)>=day&&stampDay(r.back)<=lastDay);
    const missing=list.filter(r=>supplyActive(r)&&!r.back);
    const rank=r=>riskOrder(r)?0:supplyRisk(r,d)?1:stampDay(r.back)===day?2:3;
    const all=[...list].sort((a,b)=>rank(a)-rank(b)||(a.back||'9999').localeCompare(b.back||'9999'));
    const byBack=(a,b)=>a.back.localeCompare(b.back);
    return {all,risk,today:today.sort(byBack),tomorrow:tomorrow.sort(byBack),week:week.sort(byBack),missing};
  }
  function supplyDetail(r){
    const kv=(k,v)=>`<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`;
    const links=r.links?.map(a=>kv(a.number||'未編號',a.status+' · '+supplyUnits(a.quantity,r)+' · 交期 '+(a.due||'待確認')+(!received(r)&&a.atRisk?' · 預計入庫晚於交期':''))).join('');
    detail.innerHTML=`<div class="edge"><h2>${esc(r.sku||'料號待確認')}</h2><button>關閉</button></div><dl>${kv('供應工作單',r.number||'未編號')}
      ${kv('目前進度',[r.fulfillment?.label||r.status,r.process,r.step?'第 '+r.step+' / '+r.count+' 站':''].filter(Boolean).join(' · '))}
      ${r.quantity!=null?kv('本批數量',supplyUnits(r.quantity,r)):''}
      ${supplyActive(r)?kv('後續加工',(r.remaining??'—')+' 站'+(r.next?' · 下一站 '+r.next:''))+kv('加工完成預估',eta(r.finish))+kv('預計回廠',eta(r.back)):''}
      ${received(r)?kv('實際入庫',eta(r.fulfillment.at)+' · 本批 '+supplyUnits(r.fulfillment.quantity,r)):kv('預計入庫',eta(r.stock))}</dl>
      ${r.links===undefined?'':`<h2>關聯中的未結訂單</h2>${links?'<dl>'+links+'</dl>':'<p>'+(r.links===null?'訂單資料待更新':'未查到已關聯的未結訂單')+'</p>'}`}
      <p>分配量僅供安排。實際入庫以品檢與入料紀錄為準。</p>`;
    detail.querySelector('button').onclick=()=>detail.close();detail.showModal();
  }
  function showSupply(d){
    const groups=arrivals(d),rows=groups[arrivalFilter],size=4;
    const n=Math.max(1,Math.ceil(rows.length/size)),pos=(offsets.supply||0)%n;
    const controls=Object.entries({all:'全部',risk:'需跟進',today:'今日回廠',tomorrow:'明日回廠',week:'七天內',missing:'回廠待確認'}).map(([k,v])=>
      `<button data-arrival="${k}" aria-pressed="${k===arrivalFilter}">${v} <b>${d.supply?groups[k].length:'—'}</b></button>`).join('');
    const cards=rows.slice(pos*size,pos*size+size).map(r=>{
      const risk=supplyRisk(r,d),a=riskOrder(r)||r.links?.[0];
      const todo={'待入料':'倉庫核對收料','待品檢':'品管確認結果','待決定':'確認後續去向','待送出':'確認送出時間'};
      const hint=received(r)?'領料前核對庫存':a?.due?'交期 '+a.due.slice(5).replace('-','/'):todo[r.status]||
        (r.due?(r.stage?'本關 ':'加工 ')+r.due.slice(5).replace('-','/')+' 到期':'請確認交期');
      const subtitle=a?(a.number||'未編號')+' · '+supplyUnits(a.quantity,r)+(r.links.length>1?' 等 '+r.links.length+' 單':''):
        r.links===null?'訂單待更新':r.links?'無未結關聯單':r.quantity!=null?'本批 '+supplyUnits(r.quantity,r):'';
      const meta=(label,value,tone='')=>`<span><small>${esc(label)}</small><strong class="${tone}">${esc(value)}</strong></span>`;
      return `<button class="arrivalRow${risk?' attention':''}" data-job="${d.supply.indexOf(r)}">
        ${meta(r.number||'供應工作單',r.sku||'料號待確認')}
        ${meta(r.step?'第 '+r.step+' / '+r.count+' 站 · 後續 '+r.remaining+' 站':'處理狀態',r.process&&r.status==='加工中'?r.process:r.fulfillment?.label||r.status,'blue')}
        ${meta('預計回廠',supplyActive(r)?eta(r.back):'已轉後續流程',stampDay(r.back)===d.day?'good':'')}
        ${received(r)?meta('本批入庫 '+supplyUnits(r.fulfillment.quantity,r),eta(r.fulfillment.at)):meta('預計入庫',eta(r.stock))}
        ${meta(subtitle||'下一步',risk||hint,risk?'risk':'')}<i>›</i></button>`;
    }).join('');
    $('office').innerHTML=`<section class="desk supply arrivals"><div class="deskhead"><h2>供應鏈到料</h2><div><button id="pauseOffice">${autopage?'暫停翻頁':'自動翻頁'}</button>
      ${n>1?`<button data-step="supply" aria-label="供應鏈下一頁">${pos+1} / ${n} ›</button>`:''}</div></div>
      <div class="arrivalTabs">${controls}</div><div class="arrivalList">${cards||`<div class="clear">${d.supply?'目前沒有符合條件的工作單':'供應鏈資料待更新，請稍後重試'}</div>`}</div>
      <small>每批只計一次 · 點工作單看分配明細 · 預計入庫時間僅供備料安排</small></section>`;
    $('pauseOffice').onclick=()=>{autopage=!autopage;draw();};
    $('gate').hidden=true;$('office').hidden=false;
  }
  $('office').onclick=e=>{
    const el=e.target.closest('button');
    if(el?.dataset.arrival){
      arrivalFilter=el.dataset.arrival;offsets.supply=0;dwell=0;
      if(rotate)switchTo('supply',true);else draw();
      return;
    }
    if(el?.dataset.job!==undefined){const r=officeData?.supply?.[Number(el.dataset.job)];if(r)supplyDetail(r);return;}
    if(el?.dataset.view==='supply'){switchTo('supply',true);return;}
    const b=e.target.closest('[data-step]');
    if(!b)return;
    const key=b.dataset.step;
    offsets[key]=(offsets[key]||0)+1;
    draw();
    $('office').querySelector('[data-step="'+key+'"]')?.focus({preventScroll:true});
  };
  function drawOffice(){
    if(mode==='supply')return showSupply(snapshot);
    const {orders:o,incoming:i,supply:s,outings:t,announcements:a,day}=snapshot;
    const md=d=>d.slice(5,10).replace('-','/');
    const fault='<span class="warn">待更新</span>';
    const metric=(count,name,style='')=>`<span><b class="${style}">${fmt(count)}</b>${name}</span>`;
    const row=(name,info,style='')=>`<div class="brief"><strong title="${esc(name)}">${esc(name||'未編號')}</strong><span class="${style}">${esc(info)}</span></div>`;
    const dateTag=d=>!d?'未填交期':d<day?'逾期 '+md(d):d===day?'今日到期':md(d)+' 到期';
    const pane=(key,title,summary,rows,empty,size=4)=>{
      if(mode===key)size=6;
      const n=Math.ceil(rows.length/size),pos=n?(offsets[key]||0)%n:0;
      const next=n>1?`<button data-step="${key}" aria-label="${title}下一頁">${pos+1} / ${n}　›</button>`:'';
      if(mode!=='office'&&mode!==key)return '';
      return `<section class="desk ${key}"><div class="deskhead"><h2>${title}</h2>${next}</div>
        ${summary?'<div class="totals">'+summary+'</div>':''}
        <div class="briefs">${rows.slice(pos*size,pos*size+size).join('')||'<div class="clear">'+empty+'</div>'}</div></section>`;
    };
    const shipping=o?.shipping?.slice().sort((x,y)=>Number(y.ready)-Number(x.ready)).map(r=>
      row(r.number,r.sent?(r.ready?'今日有出貨日 · 待核對':'今日已出貨'):dateTag(r.due),r.sent?(r.ready?'warn':'good'):r.due&&r.due<day?'risk':''))||[];
    const checks=[
      ...(o?.checks||[]).map(r=>row(r.number,r.status==='品檢異常'?'訂單複檢':'訂單待檢驗',r.status==='品檢異常'?'risk':'blue')),
      ...(i||[]).map(r=>row(r.number||'入料單','入料待檢 '+(r.received?md(r.received):''),'warn'))];
    const batches=arrivals(snapshot);
    const supplyStats=s?metric(s.length,'追蹤中')+metric(batches.today.length,'今日回廠')+metric(batches.risk.length,'需跟進','risk'):fault;
    const jobs=batches.all.map(r=>row(r.sku||r.number,supplyRisk(r,snapshot)||(r.back?'回廠 '+eta(r.back):r.fulfillment?.label||r.status),supplyRisk(r,snapshot)?'risk':stampDay(r.back)===day?'warn':''));
    const outside=t?.expected.map(at=>{
      if(!at)return '<span class="eta">未填返廠時間</span>';
      const d=new Date(at+28800000).toISOString().slice(0,10);
      return `<span class="eta ${at<Date.parse(snapshot.readAt)?'warn':''}">${at<Date.parse(snapshot.readAt)?'已超時 ':''}${d!==day?md(d)+' ':''}${clock.format(at).slice(0,5)}</span>`;
    })||[];
    const bulletins=a?.map(r=>`<div class="bulletin"><h3>${r.pinned?'<b>置頂</b>':''}${r.date?'<small>'+esc(md(r.date))+'</small>':''}${esc(r.title||'公司公告')}</h3><p>${esc(r.excerpt)}</p></div>`)||[];
    $('office').innerHTML=[
      pane('shipping','今日出貨',o?metric(o.shipped,'今日已出貨','good')+metric(o.ready,'全部待出貨'):fault,
        shipping,!o?'訂單資料暫時無法讀取':!o.shipping?'此角色僅顯示統計':'今日尚無出貨或待出貨單'),
      pane('supply','供應鏈',supplyStats,
        jobs,s?'供應鏈尚無待追蹤工作':'供應鏈資料暫時無法讀取'),
      pane('checks','品管待辦',(o?metric(o.checks.length,'訂單','blue'):'訂單 '+fault)+(i?metric(i.length,'入料','warn'):'入料 '+fault),
        checks,o&&i?'目前沒有待檢單':'尚無完整品管資料'),
      pane('outings','人員外出',t?metric(t.expected.length,'人在外')+metric(t.returned,'今日已返回（次）'):fault,
        outside,t?'目前無人在外':'外出資料暫時無法讀取',3),
      pane('announcements','公司公告','',bulletins,a?'目前沒有已發布公告':fault,1)
    ].join('');
    if(mode==='office')$('office').querySelector('.announcements .deskhead').insertAdjacentHTML('beforeend',`<button id="pauseOffice">${autopage?'暫停翻頁':'自動翻頁'}</button>`);
    $('office').querySelector('.supply .deskhead')?.insertAdjacentHTML('beforeend','<button data-view="supply">到料明細 ›</button>');
    if($('pauseOffice'))$('pauseOffice').onclick=()=>{autopage=!autopage;draw()};
    $('gate').hidden=true;$('office').hidden=false;
  }
  function listBatches(){
    return (production?.orders||[]).flatMap(o=>o.batches.map(b=>({...b,sku:o.sku||'',number:o.number,due:o.due})));
  }
  // Persist only a deduplication fingerprint, never the order text or credentials.
  function fingerprint(parts){
    const s=JSON.stringify(parts);
    let a=2166136261,b=5381;
    for(let i=0;i<s.length;i++){a=Math.imul(a^s.charCodeAt(i),16777619);b=Math.imul(b,33)^s.charCodeAt(i);}
    return (a>>>0).toString(16)+'-'+(b>>>0).toString(16);
  }
  const historyKey=key(screen)+':seen';
  let seen=safeRead(historyKey);
  if(!Array.isArray(seen))seen=[];
  function evaluateAlerts(){
    const scopeNow=scope(),active=[];
    const add=(id,view,title,detail,action,inScope)=>{
      active.push({id,view,title,detail,action,inScope});
    };
    for(const b of listBatches()){
      const view=['line1','line2','line3'].includes(b.line)?b.line:'all',name=view==='all'?'未指定產線':titles[view];
      const shown=['general','overview','all','map',view].some(k=>scopeNow.includes(k));
      const ref=[b.number,b.sku,b.batch],detail=[b.number,b.sku,'批次 '+fmt(b.batch),'完成 '+fmt(b.quantity)+' / '+fmt(b.planned)+' 件'].filter(Boolean).join('　');
      if(b.state==='paused'&&['待料','設備處理'].includes(b.reason))
        add(fingerprint([...ref,b.reason,b.pausedAt]),view,name+' · '+b.reason+'暫停',detail,
          b.reason==='待料'?'倉管核對缺料與補料時間，生管確認排程影響。':'現場通知廠長確認設備狀況，生管評估調度。',shown);
      if(b.reworkLeft>0)add(fingerprint([...ref,'rework']),view,name+' · 待返工 '+fmt(b.reworkLeft)+' 件',detail,'組長確認返工，品管依原批次複檢。',shown);
    }
    for(const r of officeData?.orders?.checks||[]){
      if(r.status==='品檢異常')add('quality:'+fingerprint([r.number,r.due,'quality']),'checks','訂單品檢異常',r.number||'待核對原訂單','品管確認複檢結果，生管追蹤處置。',['general','office','checks'].some(k=>scopeNow.includes(k)));
    }
    if(officeData?.supply){
      const risks=arrivals(officeData).risk.filter(r=>riskOrder(r)||r.back&&Date.parse(r.back)<Date.parse(officeData.readAt)||
        r.fulfillment?.risks?.includes('入庫逾期')||r.fulfillment?.state==='rejected');
      if(risks.length){
        const first=risks[0],target=riskOrder(first);
        add('supply:'+fingerprint(risks.map(r=>[r.number,r.sku,r.back,r.stock,riskOrder(r)?.due].join('|')).sort()),
          'supply','供應鏈 · '+risks.length+' 批需優先跟進',
          [first.sku||first.number,target?target.number+' 交期 '+target.due+' · 預計入庫 '+eta(first.stock):supplyRisk(first,officeData)+' · '+(first.fulfillment?.label||first.status)].join('　'),
          '採購確認最新回廠時間，生管核對排程。',['general','office','supply'].some(k=>scopeNow.includes(k)));
      }
    }
    incidents=active.filter(a=>a.inScope);
    if(unhealthy()){breaking=null;return;}
    const kept=seen.filter(id=>active.some(a=>a.id===id)||!uses(/^(quality|supply):/.test(id)?'office':'live'));
    if(kept.length!==seen.length){seen=kept;store(historyKey,seen);}
    if(breaking){
      breaking=incidents.find(a=>a.id===breaking.id)||null;
      if(!breaking){wait=20;left=Math.max(left,8);}
    }
    if(!canInterrupt()||!priority||breaking||wait||editing()||document.hidden)return;
    const event=incidents.find(a=>!seen.includes(a.id));
    if(event){
      breaking=event;remaining=10;
      seen=[...seen,event.id].slice(-500);store(historyKey,seen);
    }
  }
  function endAlert(){
    breaking=null;wait=20;left=Math.max(8,left);draw();update();
  }
  $('flag').onclick=()=>{if(incidents.length)switchTo(incidents[turn%incidents.length].view,true)};
  function displayAlert(){
    $('flag').hidden=!incidents.length||!!breaking||unhealthy();
    const a=incidents[turn%incidents.length];
    $('flag').textContent=a?`${a.title}　${a.detail}　·　查看 ${incidents.length} 項提醒 ›`:'';
    $('interrupt').hidden=!breaking;
    if(!breaking){$('interrupt').replaceChildren();return;}
    const {title,view,detail,action}=breaking;
    $('interrupt').innerHTML=`<div class="edge"><strong>異常優先　·　共 ${incidents.length} 項</strong><span id="countdown"></span></div>
      <h1>${esc(title)}</h1><p>${esc(detail)}</p><p>${esc(action)}</p>
      <div class="edge"><button id="back">返回原畫面</button><button data-view="${view}">固定查看${titles[view]}</button></div>`;
    $('back').onclick=endAlert;
  }
  function general(){
    const d=officeData||{},o=d.orders,s=d.supply,day=d.day;
    const all=listBatches();
    const line=k=>{
      const jobs=all.filter(b=>b.line===k),b=jobs[turn%jobs.length];
      if(!b)return `<div class="overviewLine"><h3>${titles[k]}</h3><p>${!production?'產線資料待更新':'沒有已指定產線的進行中批次'}</p></div>`;
      return `<div class="overviewLine"><div class="edge"><h3>${titles[k]}　${esc(b.sku||'料號待核對')}</h3>
        <strong class="${b.state==='running'?'good':'warn'}">${esc(label(b))}</strong></div>
        ${meter(b.quantity,b.planned)}
        <div class="edge"><span>${esc(b.number)}　·　批次 ${fmt(b.batch)}${b.crew?'　·　'+fmt(b.crew)+' 人':''}</span>
        <b>${fmt(b.quantity)} / ${fmt(b.planned)} 件　${b.planned&&Number.isFinite(b.quantity)?fmt(Math.floor(b.quantity*100/b.planned))+'%':'—'}</b></div></div>`;
    };
    const tile=(k,n,text)=>`<button data-view="${k}"><span class="edge">${titles[k]} ↗<b>${fmt(n)}</b></span><small>${esc(text)}</small></button>`;
    const rows=[];
    const note=(title,body,cls='blue')=>rows.push(`<div class="todo"><b class="${cls}">${esc(title)}</b><p>${esc(body)}</p></div>`);
    for(const a of incidents)note(a.title,a.action,'risk');
    const urgent=s?.filter(r=>r.late).length||0,batches=s?arrivals(d):null;
    if(urgent&&!incidents.some(i=>i.view==='supply'))note('加工逾期 '+urgent+' 批','廠長與採購確認最新回廠時間。','warn');
    const late=o?.shipping?.filter(r=>r.ready&&r.due&&r.due<day)||[];
    if(late.length)note('待出貨逾期 '+late.length+' 筆','業務核對 '+late[0].number+' 出貨安排。','warn');
    const unchecked=production?.orders.filter(r=>r.erpStatus==='生產中'&&r.review).length;
    const unassigned=all.filter(b=>b.state==='running'&&!['line1','line2','line3'].includes(b.line)).length;
    const review=all.filter(b=>b.state==='review').length;
    if(unchecked)note('原單關聯待核對 '+unchecked+' 筆','生管核對原單料號與需求量。','warn');
    if(review)note('工時待核對 '+review+' 批','請核對結束時間與完成件數。','warn');
    if(unassigned)note('產線待核對 '+unassigned+' 批','已開工但未指定產線，請查看生產總覽。','warn');
    const waiting=production?.orders.filter(r=>r.erpStatus==='生產中'&&!r.batches.length&&!r.shared&&!r.review).length;
    if(waiting)note('生產中未見計時 '+waiting+' 筆','生管核對批次與產線。');
    if(o?.checks.length||d.incoming?.length)note('品管待辦','訂單 '+fmt(o?.checks.length)+' 筆　·　入料 '+fmt(d.incoming?.length)+' 筆');
    const ready=production?.orders.filter(r=>r.erpStatus==='待排程').length;
    if(ready)note('待排程 '+ready+' 筆','生管安排生產順序。');
    if(!rows.length)note(unhealthy()?'部分來源待更新':'目前沒有優先提醒','可點選分頁查看各區明細。');
    const from=turn%Math.ceil(rows.length/3)*3;
    $('general').innerHTML=`<div class="overview"><section><div class="edge"><h2>三線生產進度</h2><small>本批完成 / 需求</small></div>${line('line1')}${line('line2')}${line('line3')}</section>
       <section><div class="edge"><h2>優先處理</h2><small>${rows.length>3?from/3+1+' / '+Math.ceil(rows.length/3):'下一步'}</small></div>${rows.slice(from,from+3).join('')}</section></div>
       <div class="tiles">${tile('shipping',o?.ready,o?'全部待出貨 · 今日已出貨 '+fmt(o.shipped)+' 筆':'訂單待更新')}
       ${tile('supply',s?.length,s?'今日回廠 '+batches.today.length+' · 跟進 '+batches.risk.length:'供應待更新')}
       ${tile('checks',o&&d.incoming?o.checks.length+d.incoming.length:null,'訂單 '+fmt(o?.checks.length)+' · 入料 '+fmt(d.incoming?.length))}
       ${tile('office',d.outings?.expected.length,'人在外 · 公告 '+fmt(d.announcements?.length)+' 則')}</div>`;
    $('general').hidden=false;
  }
  // Use the same permission-filtered production snapshot as the other floor views.
  const zones=['產線一','產線二 · 測試','產線三','物料區','成品倉','共用螢幕'];
  const equipment=['手機報工','手機／測試台','手機報工','備料交接台','出貨核對台','會議室外側'];
  const stationHelp=['現場工作站查單、開工、暫停、報工與送檢。','現場人員報工送檢，品管在 ERP 依原批次判定。','開工時選產線三，報工會歸到這條線。','倉管回 ERP 依原單核對備料、發料及回料。','倉管依放行狀態核對入庫與出貨。','候選位置，視線、反光與電源仍待現場確認。'];
  const diagramViews=['平面','立體','設備'];
  let zone=5,diagram=0;
  const plant=$('plant');
  plant.onclick=e=>{
    const btn=e.target.closest('button');
    if(!btn||locked||mode!=='map')return;
    if(btn.dataset.view)return jump(e);
    if(btn.dataset.zone!=null)zone=Number(btn.dataset.zone);
    else if(btn.dataset.diagram!=null)diagram=Number(btn.dataset.diagram);
    else return;
    if(rotate)switchTo('map',true);else drawPlant();
    if(innerWidth<=760&&btn.dataset.zone!=null)$('zoneDetail').scrollIntoView({block:'nearest'});
  };
  function drawPlant(){
    $('gate').hidden=true;plant.hidden=false;
    const {orders,day}=production;
    const batches=listBatches();
    const groups=['line1','line2','line3'].map(k=>batches.filter(b=>b.line===k));
    const pending=orders.filter(o=>o.erpStatus==='待領料'),shipping=orders.filter(o=>o.erpStatus==='待出貨');
    const running=batches.filter(b=>b.state==='running');
    const late=orders.filter(o=>o.due&&o.due.slice(0,10)<day);
    const signal=b=>b.state==='review'||b.reworkLeft>0||['設備處理','待料'].includes(b.reason);
    const attention=batches.filter(signal);
    const status=groups.map(list=>{
      const risk=list.filter(signal).length,active=list.filter(b=>b.state==='running').length;
      return risk?['risk',risk+' 批待處理']:active?['good',active+' 批作業中']:list.length?['warn',label(list[0])+' · '+list.length+' 批']:['','無進行批次'];
    });
    status.push(['warn','待領料 '+pending.length+' 筆'],['blue','待出貨 '+shipping.length+' 筆'],[attention.length?'risk':'good','作業中 '+running.length+' 批']);
    const pin=(name,i)=>`<button data-zone="${i}" class="zone z${i}" aria-pressed="${i===zone}"><span><i>${i+1}</i>${name}</span><strong class="${status[i][0]}">${esc(diagram===2?equipment[i]:status[i][1])}</strong></button>`;
    const card=b=>`<div class="zoneCard"><div class="edge"><b>${esc(b.number||'單號待核對')}</b><strong class="${signal(b)?'risk':'good'}">${esc(label(b))}</strong></div><p>${esc(b.sku)} · 第 ${fmt(b.batch)} 批</p>${meter(b.quantity,b.planned)}<div class="edge"><span>${fmt(b.quantity)} / ${fmt(b.planned)} 件</span><span>${b.crew?fmt(b.crew)+' 人':''} ${b.startedAt?duration(b.startedAt):''}</span></div></div>`;
    const orderCard=o=>`<div class="zoneCard"><div class="edge"><b>${esc(o.number)}</b><span>${esc(o.erpStatus)}</span></div><p>${esc(o.sku)} · ${fmt(o.planned)} 件</p><span class="${o.due&&o.due.slice(0,10)<day?'risk':''}">交期 ${esc(o.due||'未填')}</span></div>`;
    const orderList=list=>list.slice().sort((a,b)=>(a.due||'9999').localeCompare(b.due||'9999')).map(orderCard).join('');
    const headline=zone===5?'全廠焦點':zones[zone];
    const unassigned=batches.length-groups.reduce((total,group)=>total+group.length,0);
    const body=zone<3?groups[zone].map(card).join(''):zone<5?orderList(zone===3?pending:shipping):
      `<div class="zoneSummary">${stages.map(k=>`<div class="edge">${k}<b>${orders.filter(o=>o.erpStatus===k).length} 單</b></div>`).join('')}</div>
      ${unassigned?'<p class="warn">產線待核對 '+unassigned+' 批</p>':''}
      ${attention.map(card).join('')}<h3 class="${late.length?'risk':''}">逾期 ${late.length} 單</h3>${orderList(late)}`;
    if(!plant.children.length){
      plant.innerHTML='<div class="plantMap"><div class="edge"><h2>工廠即時地圖</h2><div id="mapViews"></div></div><div class="diagram" id="diagram"></div><small>作業區示意圖　·　依原單與現場批次統計，點選區域看明細</small></div><section id="zoneDetail"></section>';
    }
    const previous=plant.dataset.selected===String(zone)?$('zoneItems')?.scrollTop:0;
    plant.dataset.selected=zone;
    $('mapViews').innerHTML=diagramViews.map((v,i)=>`<button data-diagram="${i}" aria-pressed="${diagram===i}">${v}</button>`).join('');
    $('diagram').className='diagram layout'+diagram;
    $('diagram').innerHTML='<div class="deck"><div class="aisle">組立包裝</div><div class="stores">零件區</div>'+zones.map(pin).join('')+'</div>';
    $('zoneDetail').innerHTML=`<div class="edge"><h2>${headline}</h2><button data-view="${zone<3?'line'+(zone+1):'all'}">${zone<3?'產線看板':'全廠看板'} ↗</button></div>
      ${diagram===2?'<p>建議設備／'+equipment[zone]+' · '+stationHelp[zone]+'</p>':''}
      <div id="zoneItems" tabindex="0">${body||'<p>此區目前沒有符合條件的紀錄</p>'}</div>`;
    $('zoneItems').scrollTop=previous||0;
  }
  const ov=$('overview'),themeKey=key(screen)+':overviewTheme';
  const layoutKey=key(screen)+':overviewLayout';
  let showTrends=safeRead(layoutKey)==='trend';
  // Reuse explicit V.6 preferences. Screens without a choice follow LIVE's dark default.
  let light=safeRead(themeKey)==='light',range='hour',focus='all',rendered='',currentRows=[];
  function setTheme(){
    document.body.classList.toggle('ov-mode',mode==='overview'&&!locked);
    document.body.classList.toggle('live-light',light);
    const label=light?'深色':'淺色';
    $('theme').textContent=label;
    $('theme').setAttribute('aria-label','所有看板切換為'+label);
  }
  $('theme').onclick=()=>{
    light=!light;
    store(themeKey,light?'light':'dark');
    setTheme();
  };
  const pct=(n,d)=>Number.isFinite(n)&&d>0?fmt(Math.round(n/d*1000)/10)+'%':'—';
  const units=n=>Number.isFinite(n)?fmt(n)+' 件':'待核對';
  const hm=ms=>Number.isFinite(ms)&&ms>=0?Math.floor(ms/3600000)+'時'+String(Math.floor(ms/60000)%60).padStart(2,'0')+'分':'—';
  function icon(i){
    const paths=['M5 5h14v16H5zM9 3h6v4H9zM9 12h6M9 16h5','M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10','M21 12a9 9 0 1 1-9-9M17 12a5 5 0 1 1-5-5M12 12l9-9M17 3v4h4','M12 3L2 21h20L12 3zm0 6v5m0 3v.3','M3 4v16h18M6 14l5-6 4 3 6-7','M3 21V8l6 4V8l6 4V3h5l1 18zM7 17h1m4 0h1m4 0h1'];
    return `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linejoin="round" stroke-linecap="round"><path d="${paths[i]}"/></svg>`;
  }
  function makeTrend(d,planned,actual){
    const hourly=range==='hour',t=d.trend;
    const count=hourly?Number(clock.format(new Date(d.readAt)).slice(0,2))+1:Number(range);
    const daily=new Map((t?.days||[]).map(x=>[x.day,x]));
    const matched=daily.get(d.day);
    const complete=matched&&matched.quantity===actual&&matched.target===planned&&t.hours.length===24&&t.hours.every(Number.isSafeInteger)&&t.hours.reduce((n,q)=>n+q,0)===actual;
    let sum=0;
    const values=Array.from({length:count},(_,i)=>{
      if(hourly)return {x:String(i).padStart(2,'0')+'時',q:complete&&(sum+=t.hours[i])>=0?sum:null,t:complete?planned:null};
      const day=new Date(Date.parse(d.day)+(i-count+1)*86400000).toISOString().slice(0,10);
      const point=day===d.day&&actual==null?null:daily.get(day);
      return {x:day.slice(5).replace('-','/'),q:point?.quantity,t:point?.target};
    });
    const known=values.filter(x=>Number.isFinite(x.q)&&Number.isFinite(x.t));
    const title=`<div class="ov-head"><h3>${icon(4)}${hourly?'今日累計報工':'未結工單趨勢'}</h3><div class="ov-range">${['hour','7','14','30'].map(r=>`<button data-range="${r}" aria-pressed="${r===range}">${r==='hour'?'今日':r+' 天'}</button>`).join('')}</div></div>`;
    if(!known.length)return title+'<div class="ov-empty">資料累積中<small>缺少同範圍的目標與可核對報工</small></div>';
    const cap=Math.max(...known.flatMap(v=>[v.t,v.q]),1),step=Math.pow(10,Math.max(0,Math.floor(Math.log10(cap))-1));
    const max=Math.ceil(cap/step/3)*step*3;
    const x=i=>68+510*i/Math.max(1,count-1),y=n=>143-121*n/max;
    let art='<defs><linearGradient id="ov-grad" x2="0" y2="1"><stop stop-color="currentColor" stop-opacity=".23"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>';
    for(let i=0;i<=3;i++){
      const v=i*max/3;
      art+=`<path class="ov-grid" d="M68 ${y(v)}H578"/><text x="60" y="${y(v)+5}" text-anchor="end">${fmt(v)}</text>`;
    }
    for(const [i,v] of values.entries()){
      if(i===count-1||i%Math.ceil(count/7)===0&&i<count-Math.ceil(count/9))art+=`<text x="${x(i)}" y="166" text-anchor="middle">${v.x}</text>`;
      if(!Number.isFinite(v.q)||!Number.isFinite(v.t))continue;
      const a=values[i-1];
      if(a&&Number.isFinite(a.q)&&Number.isFinite(a.t)){
        art+=`<path class="ov-goal" d="M${x(i-1)} ${y(a.t)}L${x(i)} ${y(v.t)}"/>
        <path fill="url(#ov-grad)" d="M${x(i-1)} 143V${y(a.q)}L${x(i)} ${y(v.q)}V143Z"/>
        <path class="ov-real" d="M${x(i-1)} ${y(a.q)}L${x(i)} ${y(v.q)}"/>`;
      }
      art+=`<circle cx="${x(i)}" cy="${y(v.t)}" r="3" fill="var(--sub)"/><circle cx="${x(i)}" cy="${y(v.q)}" r="4" class="ov-dot"><title>${v.x}　報工 ${fmt(v.q)} 件　目標 ${fmt(v.t)} 件</title></circle>`;
    }
    return title+`<div class="ov-legend"><span>━ 實報</span>　┄ ${hourly?'今日總目標':'當日目標'}　·　${hourly?'00 時至 '+clock.format(new Date(d.readAt)).slice(0,5):known[0].x+' – '+known.at(-1).x+' · '+known.length+'/'+count+' 天有資料'}</div>
      <svg class="ov-chart" viewBox="0 0 610 174" role="img" aria-label="未結工單的目標與實報件數，缺日留空">${art}</svg>`;
  }
  function stateOf(o,b){
    if(o.review||b?.state==='review'||o.dailyReview||o.today&&(!Number.isSafeInteger(o.today.quantity)||o.today.quantity<0))return [0,'待核對','red'];
    if(b?.reason==='待料')return [1,'待料停工','orange'];
    if(b?.reason==='設備處理')return [2,'設備暫停','orange'];
    if(b?.reworkLeft>0)return [3,'返工 '+fmt(b.reworkLeft)+' 件','red'];
    if(b?.state==='shortClosed')return [4,'部分結束','orange'];
    if(b?.state==='handedOff')return [7,'已送檢','purple'];
    if(b?.gapMs>0&&!b.finishedAt)return [4,'排程落後','orange'];
    if(b?.state==='ready')return [8,'已派工','neutral'];
    if(b?.state==='done')return [5,'待送檢','purple'];
    if(b?.state==='paused')return [4,b.reason||'已停表','orange'];
    if(b?.state==='running')return [6,'生產中','blue'];
    if(o.erpStatus==='生產中')return [4,'未見計時','orange'];
    if(o.erpStatus==='待檢驗')return [7,'待檢驗','purple'];
    return [8,o.erpStatus,o.erpStatus==='待出貨'?'green':'neutral'];
  }
  // Only draw contiguous recorded days. No synthetic sparklines for missing history.
  function spark(d,i){
    if(i===3||i>0&&d.orders.some(o=>!o.review&&!o.shared&&o.today&&(o.dailyReview||!Number.isSafeInteger(o.today.quantity)||o.today.quantity<0)))return '';
    const v=(d.trend?.days||[]).slice(-7);
    if(v.length<3||v.at(-1).day!==d.day||v.some((a,j)=>!Number.isFinite(a.quantity)||!(a.target>0)||j&&Date.parse(a.day)-Date.parse(v[j-1].day)!==86400000))return '';
    const data=v.map(p=>[p.target,p.quantity,p.quantity/p.target][i]),max=Math.max(...data,1);
    const pts=data.map((n,j)=>(j*90/(v.length-1))+','+(30-26*n/max)).join(' ');
    return '<svg class="ov-spark" viewBox="0 0 90 34" aria-hidden="true"><polygon points="0,34 '+pts+' 90,34" fill="currentColor" opacity=".09"/><polyline points="'+pts+'" stroke="currentColor" stroke-width="2.5" stroke-linejoin="round" fill="none"/></svg>';
  }
  const stamp=t=>Number.isFinite(t)?new Date(t+28800000).toISOString().slice(5,16).replace('T',' '):'—';
  const gapText=b=>!b?.scheduledEnd?'未排時段':!Number.isFinite(b.gapMs)?'待核對':b.gapMs===0?(b.finishedAt?'準時':'未逾時'):
    (b.gapMs<0?'提前 ':b.finishedAt?'晚完工 ':'落後 ')+fmt(Math.ceil(Math.abs(b.gapMs)/60000))+' 分';
  function showBatch(i){
    const v=currentRows[i];if(!v||locked)return;
    const {o,b,status}=v;
    const lines={
      '管理狀態':status,'工單累計':units(o.quantity)+' / '+units(o.planned),
      '今日實報':o.dailyReview?'待核對':units(o.today?.quantity??o.dailyNet),'今日目標':o.today?units(o.today.target)+(o.planVersion?' · 第 '+o.planVersion+' 版':''):'未取得',
      '訂單交期':o.due?.slice(0,10)||'未填','原單狀態':o.erpStatus,'預計完工':'需回 MES 核對樣本與領料',
      ...(b?{'排定結束':stamp(b.scheduledEnd),'實際完成':stamp(b.finishedAt),'排程落差':gapText(b),'批次':fmt(b.batch)+' · '+(titles[b.line]||'未指定')+(b.mixedLine?'（曾跨線）':''),
        '批次實報':units(b.quantity)+' / '+units(b.planned),'人工估計':b.estimatePct==null?'未填':fmt(b.estimatePct)+'%',
        '本段開工':b.startedAt?clock.format(b.startedAt):'未計時','目前人數':b.crew?fmt(b.crew)+' 人':'—',
        '累計有效作業':hm(b.activeMs),'累計暫停':hm(b.pausedMs),'待返工':units(b.reworkLeft)}:{})
    };
    detail.innerHTML='<div class="edge"><h2>'+esc(o.number)+' · '+esc(o.sku||'料號待核')+'</h2><button>關閉</button></div><dl>'+
      Object.entries(lines).map(([k,v])=>'<dt>'+esc(k)+'</dt><dd>'+esc(v)+'</dd>').join('')+
      '</dl><p>來源　ERP 原單與現場批次事件 · '+esc(production.day)+' '+clock.format(Date.parse(production.readAt))+' 快照</p>';
    const guide=b?.reason==='待料'?['supply','倉管先核對領料與補料，廠長或採購再查供應工作單。相同料號不代表這張單已安排。']:
      b?.reason==='設備處理'?['map','通知廠長確認設備與替代產線。']:
      b?.reworkLeft||['done','handedOff'].includes(b?.state)||o.erpStatus==='待檢驗'?['checks','現場核對送檢批次，品管確認檢驗或複驗。']:
      o.erpStatus==='待出貨'?['shipping','業務核對出貨安排。']:null;
    if(guide){
      const note=document.createElement('p');note.textContent=guide[1];detail.append(note);
      if(available.includes(guide[0])){
        const go=document.createElement('button');go.textContent='查看'+titles[guide[0]]+'看板';
        go.onclick=()=>{detail.close();switchTo(guide[0],true);};detail.append(go);
      }
    }
    detail.querySelector('button').onclick=()=>detail.close();
    detail.showModal();
  }
  detail.onclose=()=>{detail.replaceChildren();catchUp();};
  function drawOverview(){
    $('gate').hidden=true;ov.hidden=false;
    const d=production,orders=d.orders.filter(o=>!o.shared);
    const validQty=n=>Number.isSafeInteger(n)&&n>=0;
    const ready=orders.filter(o=>d.trend&&!o.review&&validQty(o.today?.target)&&o.today.target>0);
    const pending=o=>o.dailyReview||!validQty(o.today?.quantity);
    const incomplete=ready.some(pending);
    const needsCheck=orders.filter(o=>o.review||o.dailyReview||o.today&&pending(o)||o.batches.some(b=>b.state==='review')).length;
    const sum=k=>ready.length?ready.reduce((n,o)=>n+o.today[k],0):null;
    const plan=sum('target'),actual=incomplete?null:sum('quantity');
    const dated=o=>/^\d{4}-\d\d-\d\d/.test(o.due||'')&&Number.isFinite(Date.parse(o.due));
    const overdue=o=>dated(o)&&o.due.slice(0,10)<d.day;
    const parts=o=>o.batches.length||o.otherBatches?.length?[...o.batches,...(o.otherBatches||[])]:[null];
    const rows=orders.flatMap(o=>parts(o).map(b=>{
      const [rank,status,tone]=stateOf(o,b);
      return {o,b,rank,status,tone,n:b?b.quantity:o.quantity,p:b?b.planned:o.planned};
    })).sort((a,b)=>a.rank-b.rank||Number(!!overdue(b.o))-Number(!!overdue(a.o))||(a.o.due||'9999').localeCompare(b.o.due||'9999'));
    const undated=d.orders.filter(o=>!dated(o)).length;
    const verified=new Map();
    const active=rows.filter(({o,b})=>{
      if(!b||o.review)return false;
      if(!verified.has(o))verified.set(o,new Set(o.batches));
      return verified.get(o).has(b);
    });
    const lineKeys=['line1','line2','line3'];
    const late=d.orders.filter(overdue).sort((a,b)=>a.due.localeCompare(b.due)),unknown=active.filter(v=>!lineKeys.includes(v.b.line)).length;
    const card=(i,name,value,desc,filter,tone)=>`<button class="ov-kpi ${tone}" data-focus="${filter}" aria-pressed="${focus===filter}"><span>${icon(i)}${name}</span><strong>${value}</strong><small>${desc}</small>${spark(d,i)}</button>`;
    const tag=v=>`<span class="ov-tag ${v.tone}">${esc(v.status)}</span>`;
    const lines=lineKeys.map(line=>{
      const list=active.filter(v=>v.b.line===line),v=list[turn%Math.max(1,list.length)];
      if(!showTrends){
        const risks=list.filter(x=>x.rank<=4);
        const warning=risks.length&&list.length>1?'<span class="ov-risk">'+esc(risks[0].status)+(risks.length>1?' 等 '+risks.length+' 批':'')+'</span>':'';
        const begin=`<a class="ov-line ov-card" href="${urlFor(screen,line)}" data-view="${line}"><div class="ov-line-title"><b>${titles[line]} ↗</b>${warning}<small>未交接 ${list.length} 批</small></div>`;
        if(!v)return begin+'<div class="ov-empty">無已指定批次<small>等待開工</small></div></a>';
        const mixed=list.some(x=>x.b.mixedLine);
        const known=!mixed&&list.every(x=>x.b.state!=='review'&&validQty(x.n)&&validQty(x.p)&&x.p>0&&x.n<=x.p);
        const total=k=>known?list.reduce((s,x)=>s+x[k],0):null;
        const done=total('n'),goal=total('p');
        return begin+`<div class="ov-line-value"><strong>${pct(done,goal)}</strong>
          <span>${known?fmt(done)+' / '+fmt(goal)+' 件 · 餘 '+fmt(goal-done):mixed?'跨線批次不合計':'件數待核對'}</span></div>
          ${meter(done,goal)||'<div class="ov-no-meter"></div>'}
          <div class="ov-current"><b>${esc(v.o.sku||'料號待核')}</b>${tag(v)}</div>
          <small>${esc(v.o.number||'單號待核')}　批 ${fmt(v.b.batch)} · ${fmt(v.n)} / ${fmt(v.p)} 件${v.b.crew?' · '+fmt(v.b.crew)+' 人':''}</small></a>`;
      }
      const start=`<a class="ov-line" href="${urlFor(screen,line)}" data-view="${line}"><b>${titles[line]} <small>↗</small></b>`;
      if(!v)return start+'<span class="neutral">無已指定批次</span></a>';
      const {b,o,n,p}=v;
      return start+`<div class="ov-track"><div><b>${esc(o.number)}　${esc(o.sku||'料號待核')}</b>${tag(v)}</div>
        ${meter(n,p)}<small>批 ${fmt(b.batch)}${b.mixedLine?' · 跨線':''}　${fmt(n)} / ${fmt(p)}　餘 ${units(Number.isFinite(n)&&p>=n?p-n:null)}　${b.crew?fmt(b.crew)+' 人':'— 人'}</small></div>
        <div class="ov-pct">${pct(n,p)}<small>${list.length>1?'另 '+(list.length-1)+' 批':'批次累計'}</small></div></a>`;
    }).join('');
    const visible=focus==='plan'?ready.map(o=>({o,n:pending(o)?null:o.today.quantity,p:o.today.target,tone:pending(o)?'orange':'blue',status:pending(o)?'待核對':'今日實報'})):
      focus==='late'?late.map(o=>({o,n:o.quantity,p:o.planned,status:o.shared?'關聯原單':o.erpStatus,tone:'red'})):
      rows.filter(v=>focus==='all'||v.rank<=4);
    currentRows=visible;
    const size=innerWidth<760?5:innerHeight>=920?5:4;
    pages=Math.max(1,Math.ceil(visible.length/size));page%=pages;
    const table=visible.slice(page*size,page*size+size).map((v,index)=>{
      const {b,o,n,p}=v;
      return `<div class="ov-row"><button class="ov-order" data-batch="${page*size+index}">${esc(o.number||'單號待核')}<small>${esc(o.sku||'料號待核')}</small></button>
      <span>${b?titles[b.line]||'未指定':'—'}${b?' · '+fmt(b.batch):''}<small>${b?.crew?fmt(b.crew)+' 人　':''}${b?.startedAt?clock.format(b.startedAt).slice(0,5)+' 開始':b?.mixedLine?'曾跨線':''}</small></span>
      <span>${fmt(n)} / ${fmt(p)}<small>${focus==='plan'?'今日計畫':b?'本批累計':'全單累計'}${b?.estimatePct!=null?' · 估 '+fmt(b.estimatePct)+'%':''}</small></span>
      <span class="ov-bar">${meter(n,p)}<b>${pct(n,p)}</b></span>
      <span>${tag(v)}</span><span>${hm(b?.activeMs)}<small>暫停 ${hm(b?.pausedMs)}</small></span>
      <span class="${overdue(o)?'red':b?.gapMs>0?'orange':''}">${esc(o.due?.slice(5,10)||'—')}<small>${b?.scheduledEnd?gapText(b):overdue(o)?'交期已過':'訂單交期'}</small></span></div>`;
    }).join('');
    const flagged=new Set(rows.filter(v=>v.rank<=4).map(v=>v.o)).size;
    const html=`<div class="ov-top"><h2>生產總覽</h2><span>${esc(d.day)}　未結 ${fmt(d.orders.length)} 筆明細 · 合併關聯後 ${fmt(orders.length)} 張工單 · 待核對 ${needsCheck} 筆 · 未分線 ${unknown} 批</span>
      <button data-act="layout">${showTrends?'三線總覽':'生產趨勢'}</button>
      <button data-act="refresh">↻ 更新</button></div>
      <div class="ov-kpis">${card(0,'今日計畫產量',fmt(plan),ready.length+' 張 · 件','plan','blue')}
      ${card(1,'今日已報工',fmt(actual),incomplete?'有件數待核':'同範圍 · 件','plan','green')}
      ${card(2,'今日生產達成率',pct(actual,plan),incomplete?'暫不計算':ready.length?'實報 ÷ 目標':'資料累積中','plan','purple')}
      ${card(3,'逾期未結訂單',fmt(undated&&undated===d.orders.length?null:late.length),undated?'缺交期 '+fmt(undated)+' 張':'依訂單交期 · 張','late',late.length?'red':'orange')}</div>
      ${showTrends?`<div class="ov-center"><div class="ov-box ov-trend">${makeTrend(d,plan,actual)}</div>
      <div class="ov-box ov-lines"><div class="ov-head"><h3>${icon(5)}產線進度</h3><small>最近開工線 · 本批累計</small></div>${lines}</div></div>`:`<div class="ov-three">${lines}</div>`}
      <div class="ov-box ov-table"><div class="ov-head"><h3>工單進度</h3>
        <button data-focus="all" aria-pressed="${focus==='all'}">全部</button><button data-focus="attention" aria-pressed="${focus==='attention'}">需關注 ${flagged}</button>
        <span>${({all:'',attention:'',late:'逾期',plan:'今日計畫'})[focus]} ${page+1} / ${pages}</span>
        <button data-act="prev" aria-label="上一頁">‹</button><button data-act="pause">${autopage?'暫停翻頁':'自動翻頁'}</button><button data-act="next" aria-label="下一頁">›</button></div>
        <div class="ov-row ov-label"><span>工單 / 料號</span><span>產線 · 批次</span><span>實報 / ${focus==='plan'?'今日目標':'需求'}</span><span>件數進度</span><span>狀態</span><span>有效工時</span><span>交期 / 落差</span></div>
        ${table||'<div class="ov-empty">此範圍沒有工單</div>'}</div>`;
    if(rendered!==html||!ov.childElementCount){
      const old=ov.contains(document.activeElement)?document.activeElement:null;
      const index=old?[...ov.querySelectorAll('button,a')].indexOf(old):-1;
      ov.innerHTML=html;rendered=html;
      if(index>=0)ov.querySelectorAll('button,a')[index]?.focus({preventScroll:true});
    }
  }
  ov.onclick=e=>{
    const btn=e.target.closest('button');
    if(!btn)return jump(e);
    const {act,range:r,focus:f}=btn.dataset;
    if(btn.dataset.batch!=null)return showBatch(Number(btn.dataset.batch));
    if(act==='refresh')return refresh();
    if(r)range=r;
    if(f){focus=focus===f?'all':f;page=0;}
    if(act==='pause')autopage=!autopage;
    if(act==='layout'){showTrends=!showTrends;store(layoutKey,showTrends?'trend':'lines');}
    if(act==='prev'||act==='next'){
      page=(page+(act==='next'?1:-1)+pages)%pages;
      turn=act==='next'?turn+1:Math.max(0,turn-1);
    }
    dwell=0;draw();
  };
  function draw(){
    if(locked)return;
    main.hidden=true;
    for(const id of ['overview','office','general','plant'])$(id).hidden=true;
    displayAlert();
    if(breaking){$('gate').hidden=true;return;}
    if(mode==='general'&&(production||officeData)){$('gate').hidden=true;general();return;}
    snapshot=officeMode()?officeData:production;
    if(!snapshot){
      $('gate').hidden=false;
      $('gate').querySelector('h1').textContent=busy?'正在讀取看板':'暫時無法讀取看板';
      $('gate').querySelector('p').textContent=busy?'核對 ERP 資料中':'請檢查連線，系統會自動重試。';
      $('retry').hidden=busy;return;
    }
    if(officeMode())return drawOffice();
    if(mode==='overview')return drawOverview();
    if(mode==='map')return drawPlant();
    const {orders,day}=snapshot;
    const batches=orders.flatMap(o=>o.batches.map(b=>({...b,sku:o.sku||'',number:o.number,due:o.due})));
    const sequence=['review','running','paused','done'];
    const byLine=line=>batches.filter(b=>b.line===line).sort((a,b)=>sequence.indexOf(a.state)-sequence.indexOf(b.state));
    let visible;
    if(mode==='all'){
      $('metrics').innerHTML=stages.map(stage=>stat(stage,orders.filter(o=>o.erpStatus===stage).length)).join('');
      $('lines').innerHTML=['line1','line2','line3'].map(line=>panel(line,byLine(line))).join('');
      const rank=o=>(o.review&&o.erpStatus==='生產中')||o.batches.some(b=>b.state==='review')?0:o.batches.some(b=>b.state==='done')?1:
        o.erpStatus==='生產中'?2:o.erpStatus==='待排程'?3:4;
      visible=orders.filter(o=>['生產中','待排程'].includes(o.erpStatus)||o.due&&o.due.slice(0,10)<=day)
        .sort((a,b)=>rank(a)-rank(b)||(a.due||'9999').localeCompare(b.due||'9999'));
      const overdue=orders.filter(o=>o.due&&o.due.slice(0,10)<day).length;
      $('caption').textContent='生產與交期';
      $('scope').textContent='未結訂單逾期 '+overdue+' 筆　·　依原單顯示累計 / 需求';
    }else{
      visible=byLine(mode);
      $('metrics').innerHTML=sequence.map((k,i)=>stat(['待核對','作業中','已停表','待送檢'][i],visible.filter(b=>b.state===k).length)).join('');
      $('lines').innerHTML=panel(mode,visible);
      $('caption').textContent=titles[mode]+' · 批次進度';
      $('scope').textContent='按最近一次開工產線顯示　·　件數為整批累計';
    }
    pages=Math.max(1,Math.ceil(visible.length/4));page%=pages;
    $('pages').hidden=pages===1;
    $('page').textContent=(page+1)+' / '+pages+(autopage?' · 暫停':' · 繼續');
    $('rows').innerHTML=visible.slice(page*4,page*4+4).map(o=>row(o,day)).join('')||
      '<div class="noRows">'+(mode==='all'?'目前沒有待排程、生產中或到期的訂單':'目前沒有此產線的未交接批次')+'</div>';
    $('gate').hidden=true;document.querySelector('main').hidden=false;
  }
  function blocked(message){
    locked=true;production=officeData=snapshot=null;breaking=null;incidents=[];
    currentRows=[];rendered='';if(detail.open)detail.close();detail.replaceChildren();setTheme();
    if(options.open)options.close();
    if(planner.open)planner.close();
    $('resumeDaily').hidden=true;
    main.hidden=true;
    for(const id of ['overview','office','general','plant','flag','interrupt','notice','memo']){$(id).hidden=true;$(id).replaceChildren();}
    for(const id of ['metrics','lines','rows','scope','caption','sync','playback'])$(id).replaceChildren();
    $('gate').hidden=false;$('gate').querySelector('h1').textContent=message;
    const resume=new URLSearchParams({station:'live'});
    if(Object.hasOwn(titles,direct))resume.set('view',direct);
    if(query.has('screen'))resume.set('screen',screen);
    if(query.get('rotate')==='1')resume.set('rotate','1');
    // Do not bounce a rejected credential straight back into the same failed request.
    if(token&&role)resume.set('reauth','1');
    $('login').href='/?'+resume;
    $('gate').querySelector('p').textContent=storageBlocked?'瀏覽器無法讀取登入資料。請允許儲存網站資料，再重新開啟看板。':
      !token?'請在這台裝置登入 ERP 一次。下次用相同瀏覽器開啟會自動連線。':
      message==='登入已失效'?'請更新 ERP 金鑰後重新登入。':'請選用有此看板權限的 ERP 角色。';
    $('login').hidden=false;$('retry').hidden=true;$('connection').textContent='尚未連線';
    for(const id of ['pin','rotate','priority','settings','daily'])$(id).disabled=true;
  }
  function updateText(id,value){
    const node=$(id);
    if(node&&node.textContent!==value)node.textContent=value;
  }
  function update(){
    updateText('clock',clock.format(Date.now()));
    if(locked)return;
    const missing=needed().filter(stale);
    const issue=missing.length||partial();
    const suspended=!!missing.length;
    if(issue&&breaking){breaking=null;draw();}
    if(issue&&detail.open)detail.close();
    if(issue)$('flag').hidden=true;
    $('notice').hidden=!issue||(!production&&!officeData&&busy);
    updateText('notice',missing.length?missing.map(k=>k==='live'?'生產':'辦公室').join('、')+'連線或更新異常，暫停切換。畫面若有資料為上次快照。':'部分資料待更新，暫停異常插播。');
    updateText('connection',issue?(partial()&&!missing.length?'部分資料待更新':'資料待更新'):'已連線');
    document.body.classList.toggle('delayed',!!issue);
    const connectionClass=issue?'warn':'good';
    if($('connection').className!==connectionClass)$('connection').className=connectionClass;
    updateText('sync',needed().map(k=>{
      const src=k==='live'?production:officeData;
      return (k==='live'?'生產 ':'辦公室 ')+(src?src.day+' '+clock.format(Date.parse(src.readAt)):'待更新');
    }).join('　')+'　·　台灣時間'+(officeMode()?'　·　出貨不含 C 端專區':''));
    const state=suspended?'待更新':breaking?'異常插播':rotate?left+' 秒 → '+titles[queue[(queue.indexOf(mode)+1)%queue.length]]:currentPeriod?'單頁顯示':'固定顯示';
    updateText('playback',['螢幕 '+screen,periodLabel(),state].filter(Boolean).join(' · '));
    if($('countdown'))updateText('countdown',remaining+' 秒後返回'+titles[mode]);
  }
  function valid(type,d){
    if(!d?.day||!Number.isFinite(Date.parse(d.readAt)))return false;
    if(type==='live')return Array.isArray(d.orders)&&d.orders.every(o=>stages.includes(o.erpStatus)&&Array.isArray(o.batches));
    return sections.every(k=>k in d)&&sections.some(k=>d[k]!=null)&&
      ['incoming','supply','announcements'].every(k=>d[k]===null||Array.isArray(d[k]))&&
      (d.outings===null||Array.isArray(d.outings?.expected))&&
      (d.orders===null||Array.isArray(d.orders?.checks)&&(d.orders.shipping===null||Array.isArray(d.orders.shipping)));
  }
  async function load(type){
    const abort=new AbortController(),timer=setTimeout(()=>abort.abort(),18000);
    try{
      const overviewRequested=type==='live'&&scope().includes('overview');
      const res=await fetch('https://green-wave-c22f.vic-e93.workers.dev/api/workstation/'+type+(overviewRequested?'?overview=1':''),{
        cache:'no-store',headers:{Authorization:'Bearer '+token,'X-ERP-Role':role},signal:abort.signal});
      if(res.status===401||res.status===403)return blocked(res.status===401?'登入已失效':'無法查看此看板');
      if(!res.ok)throw Error();
      const d=await res.json();
      if(!valid(type,d)||overviewRequested&&
        (Math.abs(Date.now()-Date.parse(d.readAt))>65000||!Array.isArray(d.trend?.days)||!Array.isArray(d.trend?.hours)))throw Error();
      if(locked)return;
      if(type==='live')production=d;else officeData=d;
      sources[type]={last:Date.now()};
    }catch{sources[type].error=true;}
    finally{clearTimeout(timer);}
  }
  async function refresh(){
    if(busy||document.hidden||locked)return;
    if(!token||!available.length)return blocked('請先登入 ERP');
    busy=true;
    const batch=needed();
    await Promise.all(batch.map(load));
    busy=false;
    if(locked)return;
    const [t,r]=session();
    if(t!==token||r!==role){blocked('登入已變更');location.reload();return;}
    catchUp();evaluateAlerts();draw();update();
    if(needed().some(k=>!batch.includes(k))||scope().includes('overview')&&production&&!production.trend&&!sources.live.error)refresh();
  }
  $('retry').onclick=refresh;
  window.addEventListener('storage',e=>{
    if(['lt','lr',null].includes(e.key)){blocked('登入已變更');location.reload();}
    else if(e.key===themeKey&&!locked){light=safeRead(themeKey)==='light';setTheme();}
    else if(e.key===dailyKey(screen)||e.key===key(screen)){
      if(!editing()&&!locked){
        daily=dailyFor(screen);normal=profile(screen);priority=normal.priority;applyTime(true);
      }
    }else if(e.key==='erp-work-changed')refresh();
  });
  document.addEventListener('visibilitychange',()=>{catchUp();refresh()});
  window.addEventListener('online',refresh);window.addEventListener('offline',update);
  window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
  setInterval(()=>{
    const changed=catchUp();
    if(!changed&&!document.hidden&&!locked&&!editing()&&!needed().some(stale)){
      if(wait>0)wait--;
      if(!breaking&&autopage&&++dwell===12){dwell=0;advance();draw();}
      if(breaking){if(--remaining<=0)endAlert();}
      else if(rotate&&--left<=0)switchTo(queue[(queue.indexOf(mode)+1)%queue.length]);
      else if(canInterrupt()&&!wait&&!partial()&&incidents.some(i=>!seen.includes(i.id))&&priority){evaluateAlerts();if(breaking)draw();}
    }
    update();
  },1000);
  setInterval(refresh,30000);
  if(daily.enabled){
    if(query.get('rotate')==='1'&&floor)daily.hold='rotate';
    else if(available.includes(direct))daily.hold=direct;
    applyTime(true,true);
  }
  menu();refresh();update();
})();
