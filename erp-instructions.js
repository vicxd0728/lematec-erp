// Shared inventory editor and read-only, original-order viewer.
(()=>{
  'use strict';
  const build=document.currentScript?.src&&new URL(document.currentScript.src).searchParams.get('build');
  const pdfModule='/erp-instruction-pdf.js'+(build?'?build='+encodeURIComponent(build):'');
  const esc=value=>String(value??'').replace(/[&<>"']/g,s=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[s]));
  const labels={draft:'草稿',publish:'核准版',withdraw:'已撤下'};
  const date=ms=>new Date(ms).toLocaleString('zh-TW',{hour12:false,timeZone:'Asia/Taipei'});
  const css=`
    *{box-sizing:border-box} :host{display:block;color-scheme:light;font:16px/1.55 system-ui,sans-serif}
    dialog{color:#122f3b;background:#f4f7f8;padding:0;border:0;border-radius:16px;width:min(820px,96vw);max-width:96vw;max-height:92dvh;overflow:auto;overscroll-behavior:contain;box-shadow:0 16px 80px #001d3266}
    dialog::backdrop{background:#00151fb8}
    header,.row,.strip{display:flex;flex-wrap:wrap;align-items:center;gap:8px}
    header{position:sticky;top:0;z-index:1;background:#103746;color:white;padding:10px 16px}
    header b,.grow{flex:1;min-width:115px}
    main{padding:16px} h2,h3,p{margin:0 0 8px}h2{font-size:21px}h3{font-size:17px}
    section,details,.strip{margin:12px 0;padding:14px;border:1px solid #cedee2;border-radius:12px;background:white;color:#183641}
    .strip{padding:10px 14px;border-left:5px solid #078577;line-height:1.4;background:var(--wi-strip-bg,white);color:var(--wi-strip-fg,#183641);border-color:var(--wi-strip-line,#cedee2);border-left-color:var(--wi-strip-accent,#078577)}
    .strip small{color:var(--wi-strip-muted,#425e69)}
    .strip button{background:var(--wi-strip-button,white);color:var(--wi-strip-fg,#153847);border-color:var(--wi-strip-line,#94adb5)}
    .strip button.primary{background:var(--wi-strip-primary,#006e60);color:var(--wi-strip-primary-fg,white);border-color:var(--wi-strip-accent,#006e60)}
    summary{cursor:pointer;font-weight:bold;padding:5px 0}
    .hint,small{font-size:14px;color:#425e69} .flag,.warn{padding:10px 12px;border-radius:9px;background:#dcf4ec;color:#135543;margin-bottom:10px;font-weight:600}
    .warn{background:#fff0d9;color:#773300}
    .step{border-left:4px solid #008777}.step b{color:#006558}
    .fixtures{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,275px),1fr));gap:12px}
    .fixtures figure{margin:0;border:1px solid #cedee2;border-radius:12px;padding:10px;min-width:0;background:#f6fafb}
    .fixtures figcaption{font-weight:650;overflow-wrap:anywhere}
    .fixtures img{margin:0;width:100%;object-fit:contain;max-height:36vh;background:#eaf1f3}
    .fixtures [data-tool-view]{display:block;width:100%;padding:4px;margin:4px 0 8px;overflow:auto}
    .fixtures [data-tool-view]:has(img)::after{content:'點圖放大';font-size:14px;color:#006558}
    .fixtures figure.expanded{grid-column:1/-1}
    .fixtures .expanded img{max-height:none}
    .fixtures .expanded [data-tool-view]::after{content:'點圖縮小'}
    @media(max-width:680px){
      .fixtures .expanded img{width:200%;max-width:none}
      .fixtures .expanded [data-tool-view]::after{content:'左右滑動查看 · 點圖縮小';position:sticky;left:0}
    }
    .line{border-top:1px solid #e0ebee;display:flex;justify-content:space-between;gap:10px;padding:8px 0}
    .line>strong{flex-shrink:0} span,b,p,main,section{overflow-wrap:anywhere}p{white-space:pre-wrap}
    button,input,textarea,select{font:inherit;max-width:100%;min-height:44px;border:1px solid #94adb5;border-radius:9px;padding:8px 12px;background:white;color:#153847}
    input,textarea{width:100%}input[type=checkbox]{width:20px;min-height:20px;vertical-align:middle}
    textarea{display:block;resize:vertical}label{display:block;margin:10px 0;font-weight:600}label textarea,label input{font-weight:400}
    button,select{cursor:pointer;font-weight:600}button:hover{border-color:#005549} .primary{background:#006e60;border-color:#006e60;color:white}.danger{color:#a92420}
    a{color:#005f81}img{display:block;max-width:100%;max-height:55vh;margin:10px auto;border-radius:8px}
    @media(max-width:520px){.strip{margin:6px 0;padding:7px 9px;gap:6px}.strip button{padding-inline:8px;font-size:.92rem}}
    .bar{position:sticky;bottom:0;background:#f4f7f8;padding:10px 0}button:disabled{opacity:.6}
    .wi-metrics{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,125px),1fr));gap:8px;margin:14px 0}
    .wi-metrics button{display:flex;align-items:center;justify-content:space-between;gap:6px;border-color:#c2d4d9;font-size:15px}
    .wi-metrics b{font-size:21px;font-variant-numeric:tabular-nums}
    .wi-metrics [aria-pressed=true]{background:#103746;color:#fff;border-color:#103746}
    .wi-row{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr) minmax(0,1.1fr) auto;align-items:center;gap:10px 18px;background:white;border:1px solid #c8dadd;border-radius:12px;padding:14px;margin:10px 0}
    .wi-row small,.wi-row b{display:block;overflow-wrap:anywhere}
    .wi-row small{margin-top:4px}
    .wi-row .phase{display:inline-block;font-weight:700;font-size:14px;padding:3px 9px;border-radius:6px;background:#eaf0f3;color:#334e5e;margin-top:4px}
    .wi-row[data-stage=ready] .phase,.wi-row[data-stage=review] .phase,.wi-row[data-stage=error] .phase{background:#ffedcd;color:#813d00}
    .wi-row[data-stage=active] .phase{background:#d6f4e8;color:#005443}
    .wi-row[data-stage=draft] .phase,.wi-row[data-stage=materials] .phase{background:#e2eeff;color:#184e87}
    .wi-row time{font-variant-numeric:tabular-nums}
    .wi-filter input{flex:1 1 210px;min-width:0}
    .wi-filter select{flex:1 1 130px}
    @media(max-width:950px){
      .wi-row{grid-template-columns:minmax(0,1fr) minmax(0,1fr) auto}
      .wi-row .who{grid-column:1/3;border-top:1px solid #e1ebee;padding-top:6px}
      .wi-row button{grid-column:3;grid-row:1/3}
    }
    @media(max-width:620px){
      .wi-row{grid-template-columns:minmax(0,1fr) auto;gap:8px;padding:12px}
      .wi-row .media,.wi-row .who{grid-column:1/-1}
      .wi-row button{grid-column:2;grid-row:1;min-height:46px}
      .wi-metrics{grid-template-columns:1fr 1fr}
      .wi-filter input{flex-basis:100%}
    }
    @media(max-width:550px){main{padding:12px}section{padding:12px}header{padding:8px 12px}dialog{max-height:96dvh}.row button{flex:auto}}
  `;
  function shadow(host){
    const el=document.createElement('div');
    host.append(el);
    const root=el.attachShadow({mode:'open'});
    root.innerHTML='<style>'+css+'</style>';
    return root;
  }
  function btn(id,title,cls=''){return `<button type="button" class="${cls}" data-action="${id}">${title}</button>`;}
  const bom=(p,title='目前 BOM',open=false)=>`<details ${open?'open':''}><summary>${title} · ${p.parts.length} 項（每 1 ${esc(p.unit||'件')}用量）</summary>${
    p.parts.map(i=>`<div class="line"><span><b>${esc(i.sku)}</b> ${i.type?'<small>'+esc(i.type)+'</small> ':''}${i.name!==i.sku?esc(i.name):''}</span><strong>× ${i.qty} ${esc(i.unit)}</strong></div>`).join('')||'<p>尚無子件，請先核對產品 BOM。</p>'}</details>`;
  const fields={author:'整理人',prepared:'前置作業',tools:'工具與治具',checks:'品檢條件',pack:'包裝與交接',exception:'異常處理'};
  const info=(name,value)=>value?'<h3>'+name+'</h3><p>'+esc(value)+'</p>':'';
  const imageFile=f=>['image/jpeg','image/png','image/webp'].includes(f?.mime);
  function fixtures(d,editing=false){
    return '<div class="fixtures">'+(d.toolPhotos||[]).map(({hash,caption},i)=>{
      const f=d.files?.find(x=>x.hash===hash);
      if(!imageFile(f))return '<p class="warn">治具照片無法核對，請通知主管。</p>';
      return `<figure><button type="button" data-tool-view="${esc(hash)}" aria-label="查看治具照片 ${i+1}">讀取照片中…</button>
        <figcaption>${editing?esc(f.name):esc(caption||f.name)}</figcaption>
        ${editing?`<label>照片說明<input data-caption="${i}" maxlength="120" placeholder="例：定位銷朝上" value="${esc(caption)}"></label>
          <button type="button" class="danger" data-detach="${i}">從本版移除</button>`:''}</figure>`;
    }).join('')+'</div>';
  }
  function guide(c,feedback=false){
    const d=c.doc;
    const files=d.files?.filter(f=>!d.toolPhotos?.some(p=>p.hash===f.hash));
    return (files?.length?'<section><h3>本版附件</h3><div class="row">'+files.map(openFile).join('')+'</div></section>':'')+`<section>${info('開工前確認',d.prepared)}${info(fields.tools,d.tools)}
      ${d.toolPhotos?.length?(d.tools?'':'<h3>工具與治具</h3>')+fixtures(d):''}</section>
      ${d.steps.map((s,i)=>`<section class="step"><b>步驟 ${i+1} ／ ${d.steps.length}</b><h2>${esc(s.action)}</h2>
      ${s.photo?`<img alt="步驟 ${i+1} 示意" src="${esc(s.photo)}">`:''}
      ${info('操作重點',s.point)}${info('原因與常見錯誤',s.why)}
      ${s.link?`<p><a href="${esc(s.link)}" target="_blank" rel="noopener noreferrer">查看教學影片或附件 ↗</a></p>`:''}
      ${feedback?`<button data-ask="${i+1}">這一步有疑問</button>`:''}</section>`).join('')}
      <section>${['checks','pack','exception'].map(k=>info(fields[k],d[k])).join('')}</section>
      <p class="hint">整理人 ${esc(d.author||'未填')}　${c.reviewer?'覆核人 '+esc(c.reviewer):''}　${date(c.at)}</p>`;
  }
  let live;
  function reset(){live?.urls?.forEach(u=>URL.revokeObjectURL(u));live?.cleanup?.();live?.host.remove();live=null;}
  function panel(valid,title){
    reset();
    const root=live=shadow(document.body);
    root.host.dataset.wiPanel='';
    const dialog=document.createElement('dialog');
    root.append(dialog);
    dialog.setAttribute('aria-label','工作指導書');
    dialog.innerHTML='<header><b>'+esc(title)+'</b>'+btn('close','關閉')+'</header><main>正在核對料號與 BOM…</main>';
    const main=dialog.querySelector('main');
    const ok=()=>live===root&&valid();
    let dirty=false,busy=false;
    const close=()=>{if(!busy&&(!dirty||confirm('尚未儲存，確定捨棄修改？')))reset();};
    dialog.oncancel=e=>{e.preventDefault();close();};
    dialog.querySelector('button').onclick=close;
    dialog.showModal();
    const render=html=>{if(!ok())return;main.innerHTML=html;dialog.scrollTop=0;};
    const error=msg=>{
      if(!ok())return;
      main.querySelector('[role=alert]')?.remove();
      const note=document.createElement('p');note.className='warn';note.role='alert';note.textContent=msg;
      main.prepend(note);dialog.scrollTop=0;
    };
    return {root,main,render,error,ok,dirty:v=>dirty=v,busy:v=>{busy=v;main.inert=v;dialog.setAttribute('aria-busy',String(v));}};
  }
  const status=d=>d.current?'核准版 V.'+d.current.n:(d.reason||'尚無核准版，請向組長確認。');
  const productTitle=p=>'<h2>'+esc(p.sku)+'</h2>'+(p.name!==p.sku?'<p>'+esc(p.name)+'</p>':'');
  const actorName=role=>({vic:'Vic',manager:'廠長',warehouse:'倉管',purchase:'採購',qc:'品管',production:'生管／現場',floor:'現場'})[role]||'現場';
  async function inbox(query,body){
    const r=await fetch(PROXY+'/api/instructions?'+query.slice(1),{
      headers:wiHeaders(),cache:'no-store',signal:AbortSignal.timeout(18000),
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
    return {ok:r.ok,status:r.status,data:await r.json()};
  }
  let countRequest=0;
  async function refreshBadge(){
    if(CURRENT_TAB!=='schedule'||!TOKEN||!['vic','manager'].includes(ROLE))return;
    const tab=document.querySelector('[data-progress-view="wi"]');
    if(!tab)return;
    const owner=TOKEN,role=ROLE,n=++countRequest;
    let count=null,stats;
    try{
      const r=await inbox('&feedback=count');
      if(r.ok&&Number.isInteger(r.data.pending)){count=r.data.pending;stats=r.data;}
    }catch{/* Never present an unknown count as zero. */}
    if(n!==countRequest||!tab.isConnected||owner!==TOKEN||role!==ROLE)return;
    syncInbox(stats);
    const extra=stats?.active?' · '+stats.active+' 未結':'';
    tab.textContent='工作指導書'+(count?' · '+count+' 待回覆':'')+extra;
    const btn=document.querySelector('[data-wi-catalog]')?.firstElementChild?.shadowRoot?.querySelector('[data-action=inbox]');
    if(btn){
      btn.textContent='現場留言 · '+(count===null?'待查':count+' 待回覆')+extra;
      btn.className=count||stats?.active?'warn':'';
    }
  }
  function syncInbox(stats){live?.sync?.(stats);}
  function history(number,send,valid){
    const ui=panel(valid,number+' · 歷史留言');
    ui.render('');
    feedbackPanel(ui,ui.main,send,{history:true});
  }
  function openInbox(valid,send,changed,tasks=false){
    if(!valid())return;
    const ui=panel(valid,'工作指導書');
    ui.render('');
    ui.sessionValid=valid;
    feedbackPanel(ui,ui.main,send,null,changed,tasks);
    changed();
  }
  function feedbackPanel(ui,box,send,manual,changed,tasks=false){
    const admin=!manual;
    let filter=tasks?'active':admin?'pending':'all',seq=0,pending=null,stamp,first=true;
    const sync=stats=>{
      if(!ui.ok()||!stats||stamp===stats.stamp)return;
      if(select.disabled){notice.textContent='其他人已更新清單，已保留輸入。請先核對最新狀態。';return;}
      if(stamp!==undefined)list();
    };
    const steps=manual?.current?.doc.steps||[];
    box.innerHTML=`<div class="row"><h3 class="grow">${tasks?'我的指派':admin?'現場留言':manual.history?'歷史留言與回覆':'留言給主管'}</h3>
      ${admin?'<select aria-label="回覆狀態"><option value="pending">待回覆</option><option value="active">異常追蹤</option><option value="answered">一般已回覆</option><option value="closed">已結案</option></select>':''}
      ${btn('refreshMessages','重新讀取')}</div>
      <div data-form></div><p role="status"></p><div data-thread></div>`;
    const messages=box.querySelector('[data-thread]'),notice=box.querySelector('[role=status]'),form=box.querySelector('[data-form]');
    const refresh=box.querySelector('[data-action=refreshMessages]'),select=box.querySelector('select');
    const query=()=>'&feedback='+filter;
    function actions(row,m){
      const events=m.events||[],last=events.at(-1),closed=last?.action==='close';
      const labels={assign:'指派',report:'處理回報',close:'已結案'};
      const today=new Date(Date.now()+28800000).toISOString().slice(0,10);
      if(last){
        const late=!closed&&last.due<today;
        row.insertAdjacentHTML('beforeend',`<section class="${late?'warn':'flag'}">
          <b>${closed?'已結案':late?'已逾期':last.action==='report'?'待驗證':'處理中'} · ${esc(last.category)} · ${actorName(last.owner)}</b>
          <p>期限 ${esc(last.due)}</p>
          <p>${esc(last.body)}</p>${last.proof?info('驗證證據',last.proof):''}
          ${closed&&last.version?'<b>已核對 V.'+last.version+'</b>':''}
          <details><summary>處理紀錄（${events.length}）</summary>${events.map(v=>`<p><small>${date(v.at)} · ${actorName(v.actor)}</small><br>
          ${labels[v.action]} · ${actorName(v.owner)} · ${esc(v.due)}<br>${esc(v.body)} ${esc(v.proof)}</p>`).join('')}</details></section>`);
      }
      if(!admin||closed)return;
      const bar=document.createElement('div');bar.className='row';
      if(!tasks)bar.innerHTML=btn('assign',last?'重新指派':'轉異常追蹤');
      if(last){
        bar.innerHTML+=btn('report','回報處理','primary');
        if(!tasks){
          if(last.category==='指導書修訂'){
            bar.innerHTML+=`<p>請從此案開啟指導書，修訂草稿並覆核發布後，再以新核准版號結案。</p>`;
            bar.innerHTML+=btn('revise','開啟原指導書');
          }
          bar.innerHTML+=btn('resolve','驗證結案');
        }
      }
      row.append(bar);
      bar.onclick=e=>{
        if(!e.target.dataset.action||!ui.ok())return;
        if(e.target.dataset.action==='revise')return inventory(m.material,changed,{send,valid:ui.sessionValid,issue:m.n});
        const action=e.target.dataset.action==='resolve'?'close':e.target.dataset.action;
        ++seq;select.disabled=refresh.disabled=true;messages.replaceChildren(row);
        row.querySelector('[data-action=reply]')?.remove();
        const revise=last?.category==='指導書修訂';
        const choices=(items,value,label)=>items.map(k=>`<option value="${esc(k)}" ${k===value?'selected':''}>${label(k)}</option>`).join('');
        bar.onclick=null;
        bar.innerHTML=`<div class="grow">
          ${action==='assign'?`<label>異常類別<select name="category">${choices(revise?['指導書修訂']:['組裝','品質','物料','指導書修訂'],last?.category,esc)}</select></label>
          <label>主責角色<select name="owner"><option value="">選擇主責</option>${choices(['production','qc','warehouse','purchase','manager','vic'],last?.owner,actorName)}</select></label>
          <label>處理期限<input type="date" name="due" min="${today}" value="${last?.due>=today?last.due:today}"></label>`:''}
          <label>${action==='close'?'驗證結果':action==='assign'?'異常說明與下一步':'處理進度'}<textarea name="message" maxlength="800"></textarea></label>
          ${action==='close'?`<label>驗證證據或紀錄編號<input name="proof" maxlength="500"></label>
            ${revise?'<label>新核准版號（僅填數字）<input type="number" min="1" name="version"></label>':''}`:''}
          <p role="status"></p><div class="row">${btn('saveCase',action==='close'?'確認結案':'送出'+labels[action],'primary')}${btn('cancel','取消')}</div></div>`;
        const field=k=>bar.querySelector('[name='+k+']')?.value.trim();
        const status=bar.querySelector('[role=status]'),save=bar.querySelector('[data-action=saveCase]');
        bar.oninput=()=>ui.dirty(true);
        bar.querySelector('[data-action=cancel]').onclick=()=>{ui.dirty(false);select.disabled=refresh.disabled=false;list();};
        save.onclick=async()=>{
          if(!ui.ok()||save.disabled)return;
          pending??={action,id:m.n,op:crypto.randomUUID(),material:m.material,expected:last?.seq||0,answered:!!m.answer,
            message:field('message'),category:field('category')||last?.category,owner:field('owner'),due:field('due'),proof:field('proof'),version:Number(field('version')||0)};
          ui.busy(true);save.disabled=true;
          try{
            const r=await send(query(),pending);
            if(!ui.ok())return;
            if(!r.ok&&r.status<500&&r.status!==408){
              status.textContent=r.data.error;pending=null;
              for(const f of bar.querySelectorAll('[name]'))f.disabled=false;
              return;
            }
            if(!r.ok||r.data.saved!==m.n)throw Error();
            pending=null;ui.dirty(false);select.disabled=refresh.disabled=false;
            filter=select.value=action==='close'?'closed':'active';
            notice.textContent='已記錄 · #'+m.n;list();changed?.();
          }catch{
            status.textContent='尚未確認送達，請依原內容重試。';
            for(const f of bar.querySelectorAll('[name]'))f.disabled=true;
          }finally{ui.busy(false);save.disabled=false;}
        };
        bar.scrollIntoView({block:'center'});
      };
    }
    function composer(target,id){
      target.innerHTML=`${admin?'':`<label>問題位置<select aria-label="問題位置"><option value="0">整份指導書／BOM</option>
        ${steps.length?'<option value="-1">前置作業</option>':''}
        ${steps.map((s,i)=>`<option value="${i+1}">步驟 ${i+1} · ${esc(s.action.slice(0,32))}</option>`).join('')}</select></label>`}
        <label>${admin?'主管回覆':'想確認的問題'}<textarea rows="3" maxlength="800" placeholder="${admin?'說明處理方式':'例如照片和手上的零件方向不同'}"></textarea></label>
        ${admin?'':`<div data-attach>
          <input hidden type="file" accept="image/*" capture="environment" aria-label="拍攝留言照片">
          <input hidden type="file" accept="image/*" aria-label="從相簿選擇留言照片">
          <div class="row">${btn('camera','拍照')}${btn('choose','選擇照片')}<small>可附 1 張</small></div>
          <div hidden data-preview><img alt="留言照片預覽" style="max-height:210px">${btn('removePhoto','移除照片')}</div>
        </div>`}
        <p class="hint">${admin?'回覆會顯示在原工單。':'本工單可見。若有安全或品質疑慮，請先停下並通知組長。'}</p>
        <p role="status"></p><div class="row">${btn('submitMessage',admin?'送出回覆':'送出留言','primary')}${admin?btn('cancelReply','取消'):''}</div>`;
      const input=target.querySelector('textarea'),step=target.querySelector('select'),submit=target.querySelector('[data-action=submitMessage]'),status=target.querySelector('[role=status]');
      let photo;
      const attach=target.querySelector('[data-attach]');
      input.oninput=()=>ui.dirty(!!input.value.trim()||!!photo);
      const setPhoto=data=>{
        if(!attach)return;
        photo=data;
        const preview=attach.querySelector('[data-preview]'),img=preview.querySelector('img');
        preview.hidden=!photo;
        if(photo)img.src=photo;else img.removeAttribute('src');
        input.oninput();
      };
      if(attach){
        const [camera,album]=attach.querySelectorAll('input');
        attach.querySelector('[data-action=camera]').onclick=()=>camera.click();
        attach.querySelector('[data-action=choose]').onclick=()=>album.click();
        attach.querySelector('[data-action=removePhoto]').onclick=()=>{setPhoto();status.textContent='';};
        for(const file of [camera,album])file.onchange=async()=>{
          const image=file.files?.[0];file.value='';
          if(!image||!ui.ok()||pending||submit.disabled)return;
          setPhoto();attach.inert=submit.disabled=true;status.textContent='正在處理照片…';
          try{
            const data=await compress(image);
            if(!ui.ok()||!target.isConnected)return;
            if(data.length>900000||!data.startsWith('data:image/jpeg;base64,'))throw Error();
            setPhoto(data);status.textContent='照片已備妥，送出前請確認沒有拍到無關資料。';
          }catch{status.textContent='未附上照片。請選擇 15 MB 以內的 JPG、PNG 或 WebP，或重新拍照。';}
          finally{attach.inert=submit.disabled=false;}
        };
      }
      const lock=value=>{
        if(attach)attach.inert=value;
        input.readOnly=value;
        if(step)step.disabled=value;
        if(select)select.disabled=value;
        refresh.disabled=value;
        for(const b of messages.querySelectorAll('button'))if(b!==submit)b.disabled=value;
      };
      const cache=manual?.cache,old=cache?.get();
      const persist=()=>{
        if(!cache)return true;
        const draft=input.value||photo||pending?{text:input.value,step:Number(step.value),photo,pending,
          version:manual.current?.n||0,fingerprint:manual.product.fingerprint}:null;
        if(!cache.set(draft)){status.textContent='分頁儲存空間不足，請保留畫面、減少照片或清理舊草稿。';return false;}
        return true;
      };
      const discard=()=>{
        pending=null;input.value='';step.value='0';setPhoto();lock(false);ui.dirty(false);submit.textContent='送出留言';persist();
      };
      if(cache){
        input.oninput=()=>{persist();ui.dirty(false);};
        step.onchange=persist;
        if(old){
          pending=old.pending;input.value=old.text||'';
          const mismatch=(manual.current?.n||0)!==old.version||manual.product.fingerprint!==old.fingerprint;
          step.value=mismatch?'0':String(old.step);
          if(old.photo){
            photo=old.photo;
            attach.querySelector('[data-preview]').hidden=false;
            attach.querySelector('img').src=photo;
          }
          if(pending||mismatch){
            lock(true);submit.disabled=true;
            const recover=document.createElement('button');recover.type='button';
            recover.textContent='核對新版後沿用草稿';
            recover.onclick=()=>{
              if(!ui.ok()||!confirm('已核對最新內容，將沿用照片與文字並重新選擇問題位置？'))return;
              pending=null;lock(false);submit.disabled=false;step.value='0';persist();recover.remove();status.textContent='請重新確認問題位置與內容。';
            };
            if(mismatch&&!pending){status.textContent='版本已變動，請先核對新版。';status.after(recover);}
            if(pending){
              submit.textContent='重試原留言';
              const reconcile=async()=>{
                status.textContent='正在核對原留言收據…';
                try{
                  const r=await send(query()+'&receipt='+pending.op);
                  if(!ui.ok()||!target.isConnected)return;
                  if(!r.ok||!Object.hasOwn(r.data,'saved'))throw Error();
                  if(r.data.saved){
                    discard();status.textContent='已送達主管留言區 · #'+r.data.saved+'，不需重送。';
                    submit.disabled=false;
                  }else if(mismatch){
                    status.textContent='未查到收據且版本已變更。請重新核對，不會自動重送。';
                    status.after(recover);
                  }else{
                    status.textContent='未查到收據，可重試原留言。';submit.disabled=false;
                  }
                }catch{status.textContent='收據仍待查，請關閉後重新查閱。';}
              };
              reconcile();
            }
          }else status.textContent='已還原本分頁草稿。';
        }
      }
      if(admin)target.querySelector('[data-action=cancelReply]').onclick=()=>{lock(false);ui.dirty(false);list();};
      submit.onclick=async()=>{
        if(!ui.ok()||submit.disabled)return;
        if(!input.value.trim()&&!photo){status.textContent=admin?'請先填寫內容。':'請輸入問題或附上照片。';input.focus();return;}
        pending??={op:crypto.randomUUID(),message:input.value.trim()||'請協助確認附圖。',...(admin?{id}:{
          photo,
          version:manual.current?.n||0,material:manual.product.id,fingerprint:manual.product.fingerprint,step:Number(step.value)})};
        if(!persist()){pending=null;return;}
        lock(true);submit.disabled=true;ui.busy(true);status.textContent='送出中…';
        try{
          const r=await send(query(),pending);
          if(!ui.ok())return;
          if(!r.ok&&r.status<500&&r.status!==408){
            pending=null;lock(false);persist();status.textContent=r.data.error||'請核對內容後重試。';return;
          }
          if(!r.ok||!r.data.saved)throw Error();
          const receipt='已'+(admin?'回覆':'送達主管留言區')+' · #'+r.data.saved;
          pending=null;ui.dirty(false);input.value='';setPhoto();lock(false);changed?.();
          if(admin)notice.textContent=receipt;else status.textContent=receipt;
          list();
        }catch{
          if(ui.ok()){status.textContent='送達未確認，請用原留言重試。';submit.textContent='重試原留言';}
        }finally{ui.busy(false);submit.disabled=false;if(!pending)submit.textContent=admin?'送出回覆':'送出留言';}
      };
    }
    async function list(before){
      const token=++seq;
      if(!before)messages.replaceChildren();
      const more=messages.querySelector('[data-more]');
      if(more)more.remove();
      const note=document.createElement('p');note.textContent='讀取留言中…';messages.append(note);
      try{
        const r=await send(query()+(before?'&before='+before:''));
        if(!ui.ok()||token!==seq)return;
        if(!r.ok||!Array.isArray(r.data.rows)){note.textContent=r.data?.error||'讀取失敗，請重新讀取。';return;}
        if(admin&&!before){
          stamp=r.data.stamp||'empty';
          select.querySelector('[value=active]').textContent='異常追蹤（'+(r.data.active||0)+'）';
          if(!tasks){
            select.querySelector('[value=pending]').textContent='待回覆（'+r.data.pending+'）';
            if(first&&!r.data.pending&&r.data.active){first=false;filter=select.value='active';return list();}
          }
          first=false;
        }
        note.textContent=r.data.rows.length||before?'':admin?(filter==='pending'?'目前沒有待回覆留言。':'此類別目前沒有紀錄。'):'這張工單還沒有留言。';
        for(const m of r.data.rows){
          const row=document.createElement('section');
          row.innerHTML=`<h3>#${m.n} · ${esc(m.number)} · ${esc(m.sku)}</h3>
            <p class="hint">${m.version?'V.'+m.version:'未顯示核准版'} · ${esc(m.topic)}</p>
            <small>${actorName(m.actor)} · ${date(m.at)}</small><p>${esc(m.question)}</p>
            ${m.hasPhoto?btn('viewPhoto','查看現場照片'):''}
            ${m.answer?`<div class="flag">${actorName(m.responder)} · ${date(m.repliedAt)}<p>${esc(m.answer)}</p></div>`:admin?btn('reply','回覆','primary'):'<b>待主管回覆</b>'}`;
          const view=row.querySelector('[data-action=viewPhoto]');
          if(view)view.onclick=async()=>{
            if(!ui.ok()||view.disabled)return;
            view.disabled=true;view.textContent='讀取照片中…';
            try{
              const r=await send(query()+'&photo='+m.n);
              if(!r.ok||r.data.n!==m.n||!r.data.image?.startsWith('data:image/jpeg;base64,'))throw Error();
              const img=new Image();img.alt='現場留言照片 #'+m.n;img.src=r.data.image;
              await img.decode();
              if(ui.ok()&&row.isConnected)view.replaceWith(img);
            }catch{view.disabled=false;view.textContent='照片未載入，點此重試';}
          };
          const reply=row.querySelector('[data-action=reply]');
          if(reply)reply.onclick=()=>{
            ++seq;messages.replaceChildren(row);reply.remove();row.querySelector('[data-action=assign]')?.remove();
            select.disabled=refresh.disabled=true;
            const target=document.createElement('div');row.append(target);composer(target,m.n);target.querySelector('textarea').focus();
          };
          actions(row,m);messages.append(row);
        }
        if(r.data.next){
          const next=document.createElement('button');next.dataset.more='';next.textContent='更早留言';next.onclick=()=>list(r.data.next);messages.append(next);
        }
      }catch{if(ui.ok()&&token===seq)note.textContent='讀取留言失敗，請重新讀取。';}
    }
    refresh.onclick=()=>list();
    if(admin){
      if(tasks)for(const option of select.querySelectorAll('[value=pending],[value=answered]'))option.remove();
      select.value=filter;select.onchange=()=>{filter=select.value;notice.textContent='';list();};
      ui.root.sync=sync;
    }else if(!manual.history)composer(form);
    list();
  }
  async function draftCache(identity,d){
    const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(JSON.stringify([identity,d.orderId,d.product.id])));
    const key='wi-draft-'+Array.from(new Uint8Array(bytes),v=>v.toString(16).padStart(2,'0')).join('');
    return {
      get(){try{return JSON.parse(sessionStorage.getItem(key)||'null');}catch{return null;}},
      set(v){try{if(v)sessionStorage.setItem(key,JSON.stringify(v));else sessionStorage.removeItem(key);return true;}catch{return false;}}
    };
  }
  function attach(host,source,load,valid,identity){
    const root=shadow(host);
    root.host.dataset.wiOrder=source.id;
    const strip=document.createElement('div');strip.className='strip';root.append(strip);
    const check=async()=>{
      if(!valid())throw Error('工單已切換，請重新開啟。');
      const r=await load();
      if(!r.ok)throw Error(r.data?.error||'請重新整理工單。');
      const d=r.data;
      if(!valid()||d.orderId!==source.id||d.orderProductId!==source.productId||d.editable!==false||!d.product)
        throw Error('原單產品有異動，請重新讀取工單。');
      return d;
    };
    const label=(msg,action)=>{strip.innerHTML='<div class="grow"><b>工作指導書</b><br><small>'+esc(msg)+'</small></div>'+btn(action,action==='open'?'查看內容':'重新讀取','primary')+(action==='reload'?btn('history','歷史留言'):btn('issue','回報問題'));};
    async function refresh(){
      if(!source.productId){strip.textContent='工作指導書 · 原單缺少唯一產品關聯，請通知生管核對。';return;}
      strip.textContent='正在核對工作指導書…';
      try{
        const d=await check();
        label(d.product.sku+' · BOM '+d.product.parts.length+' 項 · '+status(d),'open');
      }catch(e){label(e.name==='Error'?e.message:'暫時無法讀取，請檢查連線。','reload');}
    }
    strip.onclick=async e=>{
      if(!e.target.dataset.action)return;
      if(e.target.dataset.action==='reload')return refresh();
      if(e.target.dataset.action==='history')return history(source.number,load,valid);
      const report=e.target.dataset.action==='issue';
      const ui=panel(valid,source.number+' · 工作指導書');
      try{
        const d=await check();
        d.cache=await draftCache(identity,d);
        ui.render(productTitle(d.product)+(d.batch?'<p>作業批次 · '+esc(d.batch.label)+'</p>':'')+'<div class="'+(d.current?'flag':'warn')+'">'+esc(status(d))+'</div>'+
          btn('questions','留言與回覆')+'<section data-questions hidden></section>'+
          bom(d.product,'工單產品 BOM',!d.current)+(d.current?guide(d.current,true):''));
        if(!ui.ok())return;
        const box=ui.main.querySelector('[data-questions]');
        const readApproved=async (hash,offset)=>{
          const r=await load('&file='+hash+'&version='+d.current.n+'&offset='+offset);
          if(!r.ok||r.data.orderId!==source.id||r.data.version!==d.current.n)throw Error(r.data.error||'請從原工單重新開啟。');
          return r.data;
        };
        if(d.current)showTools(ui,d.current.doc,readApproved);
        if(d.candidate){
          const c=d.candidate,pane=document.createElement('section');
          pane.innerHTML=`<details><summary>主管核對本批新版 · ${esc(d.batch.label)} → V.${c.version}</summary>
            <p>原版 ${c.from?'V.'+c.from:'未發布'}。以下僅供核對，確認後才供本批使用。</p>
            ${guide({...c,at:c.at})}
            <label>本批適用原因<input maxlength="400"></label>${btn('adopt','確認本批採用新版','primary')}</details>`;
          box.after(pane);
          pane.querySelectorAll('[data-tool-view],[data-view-file]').forEach(b=>{
            b.disabled=true;b.textContent='請至 ERP 核對新版附件';
          });
          const reason=pane.querySelector('input'),apply=pane.querySelector('[data-action=adopt]');
          let op;
          apply.onclick=async()=>{
            if(!ui.ok()||apply.disabled)return;
            if(!reason.value.trim())return ui.error('請說明本批為何適用新版。');
            if(!confirm('確認 '+d.batch.label+' 改用 V.'+c.version+'？其他批次不變。'))return;
            op??={op:crypto.randomUUID(),kind:'adopt',material:d.product.id,batch:d.batch.id,confirmed:true,reason:reason.value.trim(),
              from:c.from,version:c.version,fingerprint:d.product.fingerprint};
            ui.busy(true);reason.readOnly=true;
            try{
              const result=await load('&adopt=1',op);
              if(!ui.ok())return;
              if(!result.ok||result.data.saved!==c.version){ui.error(result.data.error||'請重新開啟確認版本。');return;}
              reset();await refresh();
            }catch{ui.error('結果未確認，請用原操作重試或重新查閱。');}
            finally{ui.busy(false);}
          };
        }
        if(d.adoption&&d.current)box.after(Object.assign(document.createElement('p'),{textContent:'本批由 '+actorName(d.adoption.actor)+' 於 '+date(d.adoption.at)+' 確認 · '+d.adoption.reason}));
        if(d.cache.get()||report){box.hidden=false;feedbackPanel(ui,box,load,d);if(report)box.scrollIntoView({block:'start'});}
        ui.main.onclick=e=>{
          const hash=e.target.dataset.viewFile;
          if(hash)return previewFile(ui,e.target,d.current?.doc?.files?.find(f=>f.hash===hash),offset=>readApproved(hash,offset));
          const ask=e.target.dataset.ask;
          if(!ask&&e.target.dataset.action!=='questions')return;
          if(box.hidden){box.hidden=false;feedbackPanel(ui,box,load,d);}
          if(ask&&!box.querySelector('select').disabled&&!box.querySelector('textarea').value.trim()){box.querySelector('select').value=ask;box.querySelector('select').onchange();}
          box.scrollIntoView({block:'center'});
        };
        let checking=false;
        const verify=async()=>{
          if(live!==ui.root||checking||document.hidden)return;
          if(!valid())return reset();
          checking=true;
          try{
            const next=await check();
            if(next.product.fingerprint===d.product.fingerprint&&next.current?.n===d.current?.n&&next.product.sku.toUpperCase()===d.product.sku.toUpperCase()&&
              next.batch?.id===d.batch?.id&&next.candidate?.version===d.candidate?.version)return;
          }catch{/* An unverified open copy must not keep presenting steps. */}
          finally{checking=false;}
          if(ui.ok()){
            const draft=box.querySelector('textarea')?.value||'';
            const image=box.querySelector('[data-preview]:not([hidden]) img')?.src;
            ui.render('<p class="warn">內容已變更或連線中斷，請關閉後重新查閱指導書。</p>');
            if(image){
              const img=new Image();img.alt='待送照片';img.src=image;ui.main.append(img);
            }
            if(draft){
              const label=document.createElement('label'),copy=document.createElement('textarea');
              label.textContent='重開後會核對本分頁草稿與收據，可先複製留言。';
              copy.value=draft;copy.readOnly=true;copy.rows=4;label.append(copy);ui.main.append(label);
            }
            ui.root.cleanup();
          }
        };
        const timer=setInterval(verify,60000);
        document.addEventListener('visibilitychange',verify);
        ui.root.cleanup=()=>{clearInterval(timer);document.removeEventListener('visibilitychange',verify);};
      }catch{ui.render('<p class="warn">無法核對最新版本，請重新開啟工單。若仍無法確認，請洽組長。</p>');}
    };
    refresh();
  }
  async function compress(file){
    if(!/^image\/(jpeg|png|webp)$/.test(file.type)||file.size>15000000)throw Error('請選擇 15 MB 以內的 JPG、PNG 或 WebP 照片。');
    const image=await createImageBitmap(file);
    const canvas=document.createElement('canvas'),scale=Math.min(1,960/Math.max(image.width,image.height));
    canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
    canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);image.close();
    return canvas.toDataURL('image/jpeg',0.75);
  }
  const wiHeaders=()=>erpWorkerHeaders({'Content-Type':'application/json','X-WI-Session':sessionStorage.getItem('wi_admin_ticket')||''});
  const openFile=f=>'<button type="button" style="overflow-wrap:anywhere" data-view-file="'+esc(f.hash)+'">'+esc(f.name)+' · '+Math.ceil(f.size/1024)+' KB</button>';
  const shaPart=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),n=>n.toString(16).padStart(2,'0')).join('');
  const chunkSize=1048576;
  function encodePart(blob){
    return new Promise((resolve,reject)=>{
      const r=new FileReader();r.onload=()=>resolve(r.result.split(',')[1]);r.onerror=()=>reject(Error('無法讀取原檔。'));r.readAsDataURL(blob);
    });
  }
  async function cloudUpload(f,section,send,status,archive=false){
    if(f.size<12||f.size>16384*chunkSize)throw Error('請選擇完整的檔案，最大 16 GB。');
    const slice=offset=>f.slice(offset,offset+chunkSize);
    const parts=[];
    for(let i=0;i<f.size;i+=chunkSize){
      status('檢查檔案 '+Math.floor(i/f.size*100)+'%');
      parts.push(await shaPart(await slice(i).arrayBuffer()));
    }
    let offset=0,k='',restarts=0;
    while(offset<f.size){
      const data=await encodePart(slice(offset));
      const msg=offset?{phase:'part',k,offset,data}:{phase:'start',parts,data,name:f.name,size:f.size,section};
      let result;
      for(let attempt=0;attempt<3;attempt++){
        status((attempt?'重新核對進度 ':'傳送至 Drive ')+Math.floor(offset/f.size*100)+'%');
        try{result=await send(msg);break;}
        catch(e){
          if(e.status&&e.status<500&&![423,429].includes(e.status))throw e;
          if(attempt===2)throw Error(e.status?e.message:'連線中斷，請保留原檔，重新選擇即可續傳。');
          await new Promise(r=>setTimeout(r,1200*(attempt+1)));
        }
      }
      if(result.saved&&(result.file?.size===f.size||archive&&result.duplicate))return result;
      if(result.total!==f.size||!result.k||(k&&k!==result.k)||!Number.isSafeInteger(result.offset)||
         result.offset%chunkSize||result.offset<0||result.offset>=f.size||(result.offset<=offset&&++restarts>1))
        throw Error('尚未收到完整回執，請重新選擇原檔續傳。');
      offset=result.offset;k=result.k;
    }
  }
  async function fileURL(ui,button,f,read){
      const blocks=[];
      for(let offset=0;offset<f.size;){
        if(!ui.ok()||!button.isConnected)return;
        const d=await read(offset);
        const raw=atob(d.data),bytes=new Uint8Array(raw.length);
        for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
        if(!bytes.length||(d.next===undefined?
            offset!==0||bytes.length!==f.size||await shaPart(bytes)!==f.hash:
            d.total!==f.size||d.offset!==offset||d.next!==offset+bytes.length||d.next>f.size||(d.hash||d.file?.hash)!==f.hash))
          throw Error('附件校驗失敗，請重新開啟。');
        blocks.push(new Blob([bytes]));offset+=bytes.length;
      }
      if(!ui.ok()||!button.isConnected)return;
      const url=URL.createObjectURL(new Blob(blocks,{type:f.mime}));
      (ui.root.urls??=new Set()).add(url);
      return url;
  }
  function showTools(ui,doc,read){
    const cache=ui.root.toolURLs??=new Map(),pending=[];
    for(const button of ui.main.querySelectorAll('[data-tool-view]')){
      const hash=button.dataset.toolView,f=doc.files.find(x=>x.hash===hash);
      const load=async()=>{
        if(!ui.ok()||!button.isConnected||button.disabled)return;
        button.disabled=true;button.textContent='讀取照片中…';
        try{
          const url=cache.get(hash)||await fileURL(ui,button,f,offset=>read(hash,offset));
          if(!url||!ui.ok()||!button.isConnected)return;
          const img=new Image();img.alt=f.name;img.src=url;await img.decode();
          if(!ui.ok()||!button.isConnected)return;
          cache.set(hash,url);button.replaceChildren(img);
          button.setAttribute('aria-label','放大治具照片 '+f.name);
          button.onclick=()=>{
            const large=button.closest('figure').classList.toggle('expanded');
            button.setAttribute('aria-label',(large?'縮小':'放大')+'治具照片 '+f.name);
            button.scrollIntoView({block:'nearest'});
          };
        }catch{
          button.textContent='照片讀取失敗，點此重試';
          button.setAttribute('aria-label','重試讀取治具照片 '+f.name);
        }finally{button.disabled=false;}
      };
      button.onclick=load;
      if(f.size>15000000)button.textContent='點開大圖 · '+Math.ceil(f.size/1048576)+' MB';
      else pending.push(load);
    }
    // Bound simultaneous Drive reads when a guide contains many full-size photos.
    const next=async()=>{while(pending.length)await pending.shift()();};
    next();next();
  }
  async function previewFile(ui,button,f,read){
    if(!f||button.disabled)return;
    if(button.nextElementSibling?.dataset.wiPreview){button.nextElementSibling.remove();return;}
    button.disabled=true;
    try{
      const url=await fileURL(ui,button,f,read);
      if(!url)return;
      const box=document.createElement('div');box.dataset.wiPreview='1';box.style.width='100%';
      if(f.mime==='application/pdf'){
        const link=document.createElement('a');link.href=url;link.download=f.name;link.textContent='下載 PDF 檢視';box.append(link);
        const frame=document.createElement('iframe');frame.title=f.name;frame.style.cssText='width:100%;height:55vh;border:0';frame.src=url;box.append(frame);
      }else{
        const item=document.createElement(f.mime==='video/mp4'?'video':'img');
        if(f.mime==='video/mp4'){item.controls=true;item.playsInline=true;item.style.maxWidth='100%';}
        else item.alt=f.name;
        item.src=url;box.append(item);
      }
      button.after(box);box.scrollIntoView({block:'nearest'});
    }catch(e){ui.error(e.name==='Error'?e.message:'無法開啟附件，請重新讀取。');}
    finally{button.disabled=false;}
  }
  function drivePanel(state,doc){
    const {drive:d,product:p,files=[]}=state;
    if(!state.editable||!p.canAuthor)return '';
    if(!d||d.id!==p.id||!Array.isArray(d.sections)||d.sections.length!==7||state.driveError)
      return '<p class="hint">圖檔與影片 · '+(state.driveError?'暫時無法核對附件，請稍後重開。':'等待 Drive 同步，請勿重複建資料夾。')+'</p>';
    const labels=['成品照片','爆炸圖','前置作業','組裝步驟','品檢標準','教學影片','正式核准版'];
    return '<section data-archive><h3>產品附件 · '+files.length+'</h3>'+
      '<p class="hint">'+(doc?'勾選本版附件，儲存草稿並覆核發布後，現場才看得到。':'上傳只存入素材庫。編輯草稿時可勾選要發布的附件。')+'</p>'+
      '<div class="row"><select aria-label="附件分類" data-section>'+labels.map((k,i)=>'<option value="'+(i+1)+'">'+k+'</option>').join('')+'</select>'+
      '<input hidden type="file" style="display:none" multiple data-upload accept=".png,.jpg,.jpeg,.webp,.pdf,.mp4"><button type="button" data-action="choose-file" class="primary" style="min-height:46px">上傳附件</button></div>'+
      '<small>JPG、PNG、WebP、PDF、MP4 · '+(state.cloud?'直接傳到 Drive，單檔最多 16 GB。中斷請重選原檔續傳。':'每檔最多 6 MB')+'</small><p data-file-status role="status" style="overflow-wrap:anywhere"></p>'+
      files.map(f=>'<div class="line" style="flex-wrap:wrap"><div class="grow">'+
        (doc?'<label><input type="checkbox" data-include="'+f.hash+'" '+(doc.files?.some(x=>x.hash===f.hash)?'checked':'')+
          (doc.toolPhotos?.some(p=>p.hash===f.hash)?' disabled> 治具照片 · 已隨本版選取':'> 隨本版發布')+'</label>':'')+
        '<small>'+labels[f.section-1]+' · '+date(f.created)+' · '+(f.synced?'Drive 已同步':'待同步至 Drive')+'</small><br>'+openFile(f)+'</div></div>').join('')+'</section>';
  }
  function inventory(id,refresh,revision){
    const owner=revision?null:TOKEN,role=revision?null:ROLE;
    const ui=panel(revision?.valid||(()=>TOKEN===owner&&ROLE===role),revision?'指導書修訂 · 留言 #'+revision.issue:'工作指導書');
    const {main,render,ok,error}=ui;
    let state,doc,pending;
    const readTool=(hash,offset)=>query(0,null,hash,offset);
    function addTool(f){
      if(!imageFile(f))throw Error('請選擇此成品的 JPG、PNG 或 WebP 照片。');
      if(doc.toolPhotos?.some(p=>p.hash===f.hash))return;
      if(!doc.files?.some(x=>x.hash===f.hash)){
        if(doc.files?.length>=30)throw Error('本版附件已達 30 個，請先取消其他附件，再從素材庫選取照片。');
        (doc.files??=[]).push(f);
      }
      (doc.toolPhotos??=[]).push({hash:f.hash,caption:''});
    }
    function toolEditor(){
      const available=(state.files||[]).filter(f=>imageFile(f)&&!doc.toolPhotos?.some(p=>p.hash===f.hash));
      return `<div data-tools><h3>治具照片</h3>
        ${state.drive?.id===id&&!state.driveError?`<div class="row">
        <input hidden style="display:none" type="file" data-tool-upload="camera" accept="image/jpeg,image/png,image/webp" capture="environment">
        <input hidden style="display:none" type="file" data-tool-upload="album" accept="image/jpeg,image/png,image/webp" multiple>
        ${btn('tool-camera','拍照','primary')}${btn('tool-album','選照片')}
        ${available.length?`<select data-existing-tool aria-label="從素材庫選治具照片"><option value="">從素材庫選照片</option>${available.map(f=>`<option value="${f.hash}">${esc(f.name)}</option>`).join('')}</select>`:''}</div>
        <p class="hint">新照片存入「${esc(state.product.sku)} / 03 前置作業」。自動加入本版，儲存草稿並核准後現場才看得到。移除不會刪除原檔。</p>`:
        '<p class="warn">成品資料夾尚未就緒，請稍後重開指導書。</p>'}
        <p data-tool-status role="status"></p>${fixtures(doc,true)}</div>`;
    }
    function refreshTools(msg=''){
      const archive=main.querySelector('[data-archive]'),section=archive?.querySelector('[data-section]')?.value;
      if(archive)archive.outerHTML=drivePanel(state,doc);
      if(section)main.querySelector('[data-section]').value=section;
      main.querySelector('[data-tools]').outerHTML=toolEditor();
      main.querySelector('[data-tool-status]').textContent=msg;
      showTools(ui,doc,readTool);
    }
    const endpoint=revision?null:PROXY+'/api/instructions?material='+encodeURIComponent(id);
    async function query(version=0,command,file='',offset=0){
      const extra=file?'&file='+encodeURIComponent(file)+'&offset='+offset:'';
      if(!ok())throw Error('請重新登入。');
      if(revision){
        const r=await revision.send('&material='+encodeURIComponent(id)+'&v='+version+extra,command);
        if(!r.ok)throw Object.assign(Error(r.data.error||'請重新讀取指導書。'),{status:r.status});
        if(!ok()||(!file&&(command?!r.data.saved:r.data.product?.id!==id)))throw Error('回傳內容無法確認。');
        return r.data;
      }
      const options={headers:wiHeaders(),cache:'no-store',signal:AbortSignal.timeout(file?60000:24000)};
      if(command){options.method='POST';options.body=JSON.stringify(command);}
      const response=await fetch(endpoint+'&v='+version+extra,options);
      const d=await response.json();
      if(!response.ok)throw Object.assign(Error(d.error||'存取失敗，請核對登入角色。'),{status:response.status});
      if(!ok()||(!file&&(command?!d.saved:d.product?.id!==id)))throw Error('回傳內容無法確認。');
      return d;
    }
    async function read(v=0){
      render('正在核對料號與 BOM…');
      try{state=await query(v);view();}
      catch(e){render('<p class="warn">'+esc(e.status?e.message:'讀取失敗，請檢查連線後重新讀取。')+'</p>'+btn('reload','重新讀取'));}
    }
    function pdfPanel(){
      const {current:c,active,pdf,changed}=state;
      if(!active||changed)return '';
      if(c?.n!==active.n)return btn('current-guide','查看核准版與 PDF · V.'+active.n);
      if(c.kind!=='publish')return '';
      if(pdf)return '<section><strong>PDF 已歸檔 · V.'+c.n+'</strong><p>Google Drive ／ '+esc(c.product.sku)+' ／ 07 正式核准版</p>'+openFile(pdf)+'</section>';
      const ready=state.cloud&&state.drive?.id===id&&!state.driveError;
      return '<section><p data-pdf-status role="status" class="warn">已核准 · PDF 待歸檔'+
        (ready?'。請保持視窗開啟至歸檔完成。</p>'+btn('archive','補存核准版 PDF'):
        '。請待 Drive 連線與成品資料夾就緒後重新讀取。</p>'+btn('reload','重新讀取'))+'</section>';
    }
    async function archivePDF(){
      const status=main.querySelector('[data-pdf-status]'),c=state.current;
      if(!status||!state.cloud||!ok()||state.pdf||state.changed||!c||c.n!==state.active?.n||state.driveError||state.drive?.id!==id)return;
      ui.busy(true);
      const update=message=>{status.textContent='已核准 · PDF 歸檔中，請勿關閉。'+message;};
      try{
        update('正在排版與核對照片…');
        const {makeGuide}=await import(pdfModule);
        const blob=await makeGuide(c,f=>fileURL(ui,status,f,offset=>readTool(f.hash,offset)));
        if(!ok()||!status.isConnected)return;
        const result=await cloudUpload(new File([blob],'approved.pdf',{type:blob.type}),7,
          body=>query(0,{...body,pdfVersion:c.n},'upload'),update,true);
        const next=await query(c.n);
        if(!next.pdf?.synced||next.pdf.id!==id||next.pdf.hash!==result.file?.hash||next.pdf.section!==7||
          next.pdf.mime!=='application/pdf'||next.current?.n!==c.n)throw Error('歸檔回執待核對。');
        state=next;view();
      }catch(e){
        status.textContent='已核准 · PDF 待歸檔。'+(e.status?e.message:'請檢查網路、圖片和 Drive 連線。')+' 重新讀取或補存 PDF 即可，無須再次發布。';
      }finally{ui.busy(false);}
    }
    function view(){
      const {product:p,current:c,version,history,active,changed,editable}=state;
      doc=null;ui.dirty(false);
      const top=productTitle(p)+(c?.issue?'<p>此版本關聯留言 #'+esc(c.issue)+'</p>':'');
      if(!editable){
        render(top+'<p class="'+(c?'flag':'warn')+'">'+esc(status(state))+'</p>'+bom(p,'目前 BOM',!c)+(c?guide(c):''));
        main.querySelectorAll('[data-tool-view],[data-view-file]').forEach(b=>{
          b.disabled=true;b.textContent='請從對應工單查看核准附件';
        });
        return;
      }
      const current=c?.n===version,stale=c?.doc&&c.bom!==p.fingerprint;
      render(top+`<div class="${!active||changed?'warn':'flag'}">${changed?'BOM 已變更，現場已停止顯示舊版。':active?'現場核准版 V.'+active.n:'尚無核准版，現場只顯示 BOM。'}</div>
        ${current&&c?.kind==='draft'&&!stale?(state.gaps?.length?'<p class="warn">草稿待補 · '+esc(state.gaps.join('、'))+'</p>':state.gaps?'<p class="flag">待覆核 · 必填欄位已齊，請核對圖文及適用範圍。</p>':''):''}
        ${pdfPanel()}${bom(p,'目前 BOM',!c)}${drivePanel(state)}
        ${history.length?`<select aria-label="版本紀錄">${history.map(h=>`<option value="${h.n}" ${h.n===c.n?'selected':''}>V.${h.n} · ${labels[h.kind]} · ${date(h.at)}</option>`).join('')}</select>`:''}
        ${!current&&c?'<p class="warn">歷史紀錄，非最新版本。</p>':''}
        ${stale?'<p class="warn">此版用料與現況不同。請比對新舊 BOM 後另存草稿。</p>'+bom(c.product,'本版原始 BOM',true):''}
        <section><div class="row">${p.canAuthor?btn('edit',c?.doc?'以此版編輯草稿':'建立草稿','primary'):''}
          ${p.canAuthor&&current&&c.kind==='draft'&&(!revision||revision.issue===c.issue)&&!stale&&p.parts.length?btn('approve','覆核並發布'):''}
          ${active?btn('withdraw','撤下現場 V.'+active.n,'danger'):''}</div>
          <p class="hint">${p.canAuthor?'儲存草稿不會發布。僅適用此料號的通用作業，客製差異請另核對。':'僅有 BOM 的組裝成品可建立指導書。S- 商品、半成品、零件及無 BOM 的料件僅供查閱。'}</p>
        </section>${c?.doc?'<h3>'+labels[c.kind]+' V.'+c.n+' · '+esc(c.product.sku)+'</h3>'+guide(c):''}`);
      if(c?.doc)showTools(ui,c.doc,readTool);
    }
    function editor(){
      ui.dirty(true);
      const field=(k,label,value,idx='')=>`<label>${label}<textarea rows="2" data-field="${k}" data-step="${idx}" maxlength="2400">${esc(value)}</textarea></label>`;
      const section=keys=>keys.map(k=>field(k,fields[k],doc[k])).join('');
      render(productTitle(state.product)+bom(state.product)+drivePanel(state,doc)+`
        <details><summary>從本機草稿匯入</summary><p class="hint">僅接受同料號的指導書 JSON。匯入後請依現行 BOM 重新核對。</p><input type="file" accept=".json" data-import></details>
        <section>${section(['author','prepared','tools'])}${toolEditor()}</section>
        ${doc.steps.map((s,i)=>`<section class="step" data-index="${i}"><div class="row"><h3 class="grow">步驟 ${i+1}</h3>
          ${i?btn('up','上移'):''}${i<doc.steps.length-1?btn('down','下移'):''}${doc.steps.length>1?btn('remove','移除','danger'):''}</div>
          ${field('action','操作內容',s.action,i)}${field('point','操作重點',s.point,i)}${field('why','原因與常見錯誤',s.why,i)}
          ${field('link','教學影片或附件連結（HTTPS）',s.link,i)}
          ${s.photo?`<img alt="步驟照片" src="${esc(s.photo)}">`+btn('clear','移除照片'):''}
          <label>步驟照片<input type="file" accept="image/jpeg,image/png,image/webp" data-photo></label></section>`).join('')}
        ${btn('add','＋ 新增步驟')}<section>${section(['checks','pack','exception'])}</section>
        <div class="bar row">${btn('save','儲存草稿','primary')}${btn('download','備份草稿')}${btn('cancel','取消')}</div>`);
      showTools(ui,doc,readTool);
    }
    async function save(payload){
      if(!pending)pending={...payload,expected:state.version,op:crypto.randomUUID(),fingerprint:state.product.fingerprint};
      ui.busy(true);
      try{
        const publish=pending.kind==='publish',receipt=await query(0,pending);
        pending=null;ui.dirty(false);
        refresh?.();
        await read(publish?receipt.saved:0);
        if(publish&&state?.current?.n===receipt.saved)await archivePDF();
      }catch(e){
        if(!pending)return render('版本已儲存，請重新核對。'+btn('reload','重新讀取'));
        if(e.status&&e.status<500){
          pending=null;
          if(main.querySelector('[data-action=retry]')){if(doc)editor();else view();}
          error(e.message);
        }else{
          render('<p class="warn">儲存結果待確認。請以同一操作編號再核對一次，避免新增重複版本。</p>'+btn('retry','續接原操作','primary')+(doc?btn('download','備份草稿'):''));
        }
      }finally{ui.busy(false);}
    }
    main.oninput=e=>{
      const {step,field}=e.target.dataset;
      if(e.target.hasAttribute('data-caption'))doc.toolPhotos[Number(e.target.dataset.caption)].caption=e.target.value;
      if(field)(step===''?doc:doc.steps[Number(step)])[field]=e.target.value;
    };
    main.onchange=async e=>{
      const t=e.target;
      if(t.hasAttribute('data-existing-tool')){
        if(t.value)try{addTool(state.files.find(f=>f.hash===t.value));refreshTools('已加入本版，請儲存草稿。');}
        catch(e){t.value='';error(e.message);}
        return;
      }
      if(t.hasAttribute('data-section'))return;
      if(t.dataset.include){
        doc.files=state.files.filter(f=>main.querySelector('[data-include="'+f.hash+'"]')?.checked);
        return;
      }
      if(t.tagName==='SELECT')return read(t.value);
      if(!t.files?.length)return;
      const index=t.closest('[data-index]')?.dataset.index;
      ui.busy(true);
      try{
        const f=t.files[0];
        const tool=t.hasAttribute('data-tool-upload');
        if(tool||t.hasAttribute('data-upload')){
          const section=tool?3:Number(main.querySelector('[data-section]').value);
          const files=Array.from(t.files),send=body=>query(0,body,'upload');
          let count=0,same=0;
          try{
            for(const file of files){
              const update=msg=>{
                if(!ok()||!t.isConnected)throw Error('已離開上傳畫面。');
                main.querySelector(tool?'[data-tool-status]':'[data-file-status]').textContent=(count+1)+' / '+files.length+' · '+file.name+' · '+msg;
              };
              update('準備上傳');
              if(tool){
                if(!imageFile({mime:file.type})||!/\.(?:jpe?g|png|webp)$/i.test(file.name))throw Error('請選擇 JPG、PNG 或 WebP 治具照片。');
                if(doc.files?.length>=30)throw Error('本版附件已達 30 個，請先取消其他附件。');
                try{(await createImageBitmap(file)).close();}catch{throw Error('無法讀取治具照片，請重新拍攝或選擇其他圖片。');}
              }
              if(!state.cloud&&(!file.size||file.size>6291456))throw Error('請選擇 6 MB 以內的非空檔案。');
              const result=state.cloud?await cloudUpload(file,section,send,update):
                await send({data:await encodePart(file),section,name:file.name});
              if(!result.saved||result.file?.id!==id)throw Error('請重開指導書確認附件。');
              state.files=[result.file,...(state.files||[]).filter(x=>x.hash!==result.file.hash)];
              if(tool)addTool(result.file);
              count++;if(result.duplicate)same++;
            }
          }finally{
          if(ok()&&count>same)refresh?.();
          if(ok()&&t.isConnected&&tool){
              refreshTools((count?'已選取 '+count+' 張，請儲存草稿。':'')+(same?'重複照片沿用原檔。':'')+
                (count<files.length?'尚有 '+(files.length-count)+' 張未確認。':''));
            }else if(ok()&&t.isConnected){
              main.querySelector('[data-archive]').outerHTML=drivePanel(state,doc);
              if(doc){
                main.querySelector('[data-tools]').outerHTML=toolEditor();
                showTools(ui,doc,readTool);
              }
              main.querySelector('[data-section]').value=String(section);
              main.querySelector('[data-file-status]').textContent=(count-same?((state.cloud?'Drive 已確認':'ERP 已儲存')+' '+(count-same)+' 份。'):'')+
                (same?'相同內容已存在，沿用原分類 '+same+' 份。':'')+
                (count<files.length?'尚有 '+(files.length-count)+' 份未確認，請重選原檔。':state.cloud?'':'等待同步至 Drive。');
            }
          }
          return;
        }
        if(t.hasAttribute('data-import')){
          if(f.size>1300000)throw Error('檔案過大，請縮減圖片。');
          const {format,doc:d}=JSON.parse(await f.text());
          if(format!=='LEMATEC-WI-DRAFT-1'||!d||d.sample||String(d.code||'').trim().toUpperCase()!==state.product.sku.toUpperCase()||!Array.isArray(d.steps)||!d.steps.length||d.steps.length>50||
            d.steps.some(s=>!s||typeof s.action!=='string'||s.photo&&!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(s.photo)))
            throw Error('草稿格式或料號不符，示範資料也不可匯入。');
          if(d.scope?.trim())throw Error('含限定適用範圍，請先人工確認是否能作為此料號的通用版。');
          if(d.files!==undefined){
            if(!Array.isArray(d.files))throw Error('附件格式錯誤。');
            d.files=d.files.map(f=>state.files?.find(x=>x.hash===f?.hash));
            if(d.files.some(f=>!f))throw Error('無法核對本成品附件，請先確認素材庫。');
          }
          if(d.toolPhotos!==undefined&&(!Array.isArray(d.toolPhotos)||d.toolPhotos.some(p=>
            !imageFile(d.files?.find(f=>f.hash===p?.hash))||typeof p.caption!=='string'||p.caption.length>120)))
            throw Error('治具照片或說明無法核對，請重新選擇。');
          if(!confirm('匯入將取代畫面中尚未儲存的編輯，確定繼續？'))return;
          doc=d;
        }else doc.steps[index].photo=await compress(f);
        editor();main.querySelector('[data-index="'+index+'"]')?.scrollIntoView({block:'center'});
      }catch(e){error(e.name==='Error'?e.message:'無法讀取檔案，請確認格式。');}
      finally{ui.busy(false);t.value='';}
    };
    main.onclick=e=>{
      const a=e.target.dataset.action;
      if(!ok()||main.inert)return;
      if(e.target.hasAttribute('data-detach')){
        const [removed]=doc.toolPhotos.splice(Number(e.target.dataset.detach),1);
        doc.files=doc.files.filter(f=>f.hash!==removed.hash);
        return refreshTools('已從本版移除，原檔仍在素材庫。');
      }
      if(a==='tool-camera'||a==='tool-album')return main.querySelector('[data-tool-upload="'+a.slice(5)+'"]').click();
      const hash=e.target.dataset.viewFile;
      if(hash)return previewFile(ui,e.target,state.pdf?.hash===hash?state.pdf:state.files?.find(f=>f.hash===hash),offset=>query(0,null,hash,offset));
      if(a==='choose-file')return main.querySelector('[data-upload]').click();
      if(!a)return;
      const i=Number(e.target.closest('[data-index]')?.dataset.index);
      switch(a){
        case 'reload':return read();
        case 'archive':return archivePDF();
        case 'current-guide':return read(state.active.n);
        case 'edit':doc=structuredClone(state.current?.doc||{steps:[{}]});return editor();
        case 'cancel':if(confirm('捨棄未儲存的修改？'))view();return;
        case 'add':if(doc.steps.length>=50)return error('最多 50 個步驟。');doc.steps.push({});break;
        case 'remove':if(!confirm('移除這一步？'))return;doc.steps.splice(i,1);break;
        case 'clear':doc.steps[i].photo='';break;
        case 'up':case 'down':doc.steps.splice(i+(a==='up'?-1:1),0,doc.steps.splice(i,1)[0]);break;
        case 'download':{
          const link=document.createElement('a');
          const data={format:'LEMATEC-WI-DRAFT-1',doc:{...doc,code:state.product.sku,name:state.product.name}};
          link.href=URL.createObjectURL(new Blob([JSON.stringify(data)],{type:'application/json'}));
          link.download=state.product.sku+'-工作指導書草稿.json';link.click();setTimeout(()=>URL.revokeObjectURL(link.href),5000);return;
        }
        case 'save':return save({kind:'draft',doc:{...doc,files:doc.files?.map(f=>f.hash)},issue:revision?.issue});
        case 'retry':return save();
        case 'approve':{
          const reviewer=prompt('請輸入覆核人姓名。')?.trim();
          if(reviewer&&confirm('確認 '+state.product.sku+' 草稿 V.'+state.version+' 已核對目前 BOM、步驟與品檢條件，適用此料號所有工單，立即發布？'+(state.cloud?'\n發布後將產生 PDF 並存至 Drive，請保持視窗開啟。':'\nDrive 尚未連線，發布後請另行補存 PDF。')))
            return save({kind:'publish',reviewer,confirmed:true});
          return;
        }
        case 'withdraw':if(confirm('撤下 '+state.product.sku+' 現場版 V.'+state.active.n+'？紀錄仍保留。'))return save({kind:'withdraw'});return;
        default:return;
      }
      editor();
      const target=a==='add'?doc.steps.length-1:a==='up'?i-1:a==='down'?i+1:Math.min(i,doc.steps.length-1);
      main.querySelector('[data-index="'+target+'"]')?.scrollIntoView({block:'center'});
    };
    read();
  }
  function catalog(host,materials,links){
    const root=shadow(host);
    const parentIds=new Set(links.filter(b=>b.childId&&b.parentId&&b.parentId!==b.childId&&Number(b.qty)>0).map(b=>b.parentId));
    const compareCode=new Intl.Collator('zh-Hant',{numeric:true}).compare;
    const items=materials.filter(m=>m.supabaseId&&m.type==='成品'&&m.code?.trim()&&!/^S-/i.test(m.code.trim())&&parentIds.has(m.id)).sort((a,b)=>compareCode(String(a.code),String(b.code)));
    const owner=TOKEN,role=ROLE;
    const valid=()=>host.isConnected&&owner===TOKEN&&role===ROLE&&['vic','manager'].includes(role);
    if(!valid())return;
    const box=document.createElement('main');
    box.style.cssText='background:#f4f7f8;border-radius:12px;color:#153847';
    root.append(box);
    const names={missing:'未建立',materials:'已有素材',draft:'草稿待補',ready:'待覆核',active:'已發布',review:'BOM 待核對',withdrawn:'已撤下',error:'讀取異常'};
    const filters={all:'全部成品',photo:'有照片',ready:'待覆核',active:'現場已發布'};
    box.innerHTML=`<div class="row"><h2 class="grow">工作指導書</h2>${btn('inbox','現場留言')}</div>
      <p class="hint">有 BOM 的組裝成品 · 建置進度依最新版，現場沿用適用的核准版。</p>
      <div class="wi-metrics">${Object.entries(filters).map(([k,title])=>'<button data-filter="'+k+'">'+title+'<b>—</b></button>').join('')}</div>
      <div class="row wi-filter">
        <input type="search" placeholder="搜尋料號或品名" aria-label="搜尋料號或品名">
        <select aria-label="建置進度篩選"><option value="all">全部進度</option>
        <option value="photo">有照片</option><option value="empty">還沒有照片</option>
        <option value="active">現場已發布</option><option value="unpublished">現場無核准版</option>
        ${Object.entries(names).filter(([k])=>k!=='active').map(([k,t])=>'<option value="'+k+'">'+t+'</option>').join('')}
        </select>${btn('refresh','更新狀態')}</div>
      <p class="hint" data-count role="status"></p><div data-list></div>
      <div class="row" data-pager>${btn('prev','上一頁')}<span data-page></span>${btn('next','下一頁')}</div>`;
    const get=sel=>box.querySelector(sel);
    get('[data-action=inbox]').onclick=()=>openInbox(valid,inbox,refreshBadge);
    if(!items.length){
      get('[data-count]').textContent=!materials.length||!links.length?'尚未載入正式料件或 BOM，請重新讀取 ERP。':'目前已載入的資料中沒有符合的組裝成品。';
      for(const el of box.querySelectorAll('.wi-metrics,.wi-filter,[data-pager]'))el.remove();
      return;
    }
    const input=get('input'),select=get('select'),count=get('[data-count]'),list=get('[data-list]');
    const rows=new Map(),stamp=new Map(),size=8;
    let page=0,version=0,denied=false;
    const info=m=>rows.get(m.supabaseId);
    const photos=r=>(r?.files?.photos||0)+(r?.meta?.stepPhotos||0);
    function match(r,k){
      if(k==='all')return true;
      if(!r||r.stage==='error')return k==='error'&&!!r;
      if(k==='photo'||k==='empty')return k==='photo'?photos(r)>0:photos(r)===0;
      if(k==='active'||k==='unpublished')return k==='active'?!!r.active:!r.active;
      return k===r.stage;
    }
    function lastUpdate(r){
      const a=r.last;
      if(!a)return '<small>尚無建置紀錄</small>';
      const actor=k=>({manager:'廠長',vic:'Vic',sync:'Drive 同步'})[k]||'未記錄';
      const who=actor(a.actor);
      const action={draft:'儲存草稿',publish:'發布',withdraw:'撤下',upload:'上傳素材'}[a.kind];
      const local=t=>new Date(t).toLocaleString('sv-SE',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'short'});
      const at=local(a.at);
      const people=[r.meta?.author?'整理人 '+esc(r.meta.author):'',r.meta?.reviewer?'覆核人 '+esc(r.meta.reviewer):''].filter(Boolean);
      return '<b>最後建置 · '+who+'</b><small>'+action+' · <time>'+at+'</time></small>'+
        (a.kind==='upload'&&r.edited?'<small>指導書 · '+actor(r.edited.actor)+' · '+local(r.edited.at)+'</small>':'')+
        (people.length?'<small>'+people.join(' ／ ')+'</small>':'');
    }
    function paint(m,el){
      const r=info(m),k=r?.stage,meta=r?.meta,fields=meta?.gaps||[];
      const waiting=!r||k==='error',live=r?.active?'現場 V.'+r.active:r?.held?'舊版已停用':'';
      const note=fields.length?'待補 '+fields.slice(0,3).join('、')+(fields.length>3?' 等 '+fields.length+' 項':''):
        k==='materials'?'尚未儲存草稿':k==='review'?'請比對目前用料':k==='ready'?'請核對圖文並發布':'';
      el.dataset.stage=k||'loading';
      el.innerHTML='<div><b>'+esc(m.code)+'</b>'+(m.name&&m.name!==m.code?'<small>'+esc(m.name)+'</small>':'')+
        '<span class="phase">'+(names[k]||'核對中')+(r?.version?' V.'+r.version:'')+'</span>'+
        (live&&k!=='active'?'<small>'+live+'</small>':'')+'</div>'+
        (waiting?'<div class="media">'+(r?'請更新狀態或開啟核對':'讀取建置紀錄…')+'</div><div class="who"></div>':
        '<div class="media"><b>素材照片 '+r.files.photos+' 張</b><small>成品照 '+r.files.product+
        (meta?.steps?' · 本版選用 '+meta.included+'（含治具 '+meta.tools+'）<span style="white-space:nowrap">步驟圖 '+meta.stepPhotos+'</span>':'')+'</small>'+
        (note?'<small style="color:#854100">'+esc(note)+'</small>':'')+'</div><div class="who">'+lastUpdate(r)+'</div>')+
        btn('view',k==='ready'?'覆核':k==='draft'?'補資料':k==='materials'||k==='missing'?'建立':'開啟','primary');
      el.querySelector('button').onclick=()=>{if(valid())inventory(m.supabaseId,()=>load([m],version));};
    }
    function draw(){
      if(!valid())return;
      const term=input.value.trim().toLowerCase(),filter=select.value;
      const accepts=globalThis.erpSearch?.matcher(term);
      const searched=items.filter(m=>accepts?accepts(m.code,m.name):(m.code+' '+m.name).toLowerCase().includes(term));
      const matches=searched.filter(m=>match(info(m),filter));
      input.dataset.findTotal=matches.length;
      const pending=items.filter(m=>!info(m)).length,errors=items.filter(m=>info(m)?.stage==='error').length;
      for(const b of box.querySelectorAll('[data-filter]')){
        const k=b.dataset.filter;
        b.setAttribute('aria-pressed',String(k===filter));
        b.querySelector('b').textContent=k!=='all'&&(pending||denied)?'—':
          String(searched.filter(m=>match(info(m),k)).length)+(k!=='all'&&errors?'⁺':'');
      }
      const pages=Math.max(1,Math.ceil(matches.length/size));
      page=Math.min(page,pages-1);
      get('[data-page]').textContent=(page+1)+' / '+pages;
      get('[data-action=prev]').disabled=!page;
      get('[data-action=next]').disabled=page+1>=pages;
      get('[data-pager]').style.display=pages>1&&!denied?'':'none';
      if(denied){count.textContent='請登出後用原 ERP 主管密碼重新登入，即可管理指導書。';list.replaceChildren();return;}
      count.textContent=(pending?'核對中 '+(items.length-pending)+' / '+items.length+' · ':'')+
        (matches.length?'符合 '+matches.length+' 項':pending?'正在查詢符合的成品':'無符合項目')+
        (errors?' · '+errors+' 項讀取異常，統計僅含已核對項目，請更新狀態。':'')+' · 台灣時間';
      const visible=matches.slice(page*size,page*size+size);
      const old=new Map([...list.children].map(el=>[el.dataset.id,el]));
      visible.forEach((m,i)=>{
        const row=old.get(m.supabaseId)||document.createElement('div');
        row.dataset.id=m.supabaseId;row.className='wi-row';
        if(!row.hasAttribute('data-stage')||row.record!==info(m)){paint(m,row);row.record=info(m);}
        if(list.children[i]!==row)list.insertBefore(row,list.children[i]||null);
      });
      while(list.children.length>visible.length)list.lastElementChild.remove();
    }
    async function load(batch,n){
      if(!valid()||n!==version||denied)return;
      const request={};
      for(const m of batch)stamp.set(m.supabaseId,request);
      let result=[];
      try{
        const response=await fetch(PROXY+'/api/instructions?catalog='+encodeURIComponent(batch.map(m=>m.supabaseId).join(',')),
          {headers:wiHeaders(),cache:'no-store',signal:AbortSignal.timeout(20000)});
        if(!valid()||n!==version||denied)return;
        if([401,403].includes(response.status)){denied=true;rows.clear();draw();return;}
        if(response.ok)result=(await response.json()).rows;
      }catch{/* Preserve unknown separately from empty. */}
      if(!valid()||n!==version||denied)return;
      for(const m of batch){
        const id=m.supabaseId;
        if(stamp.get(id)!==request)continue;
        const r=Array.isArray(result)&&result.find(x=>x?.id===id);
        rows.set(id,r?.files&&Object.hasOwn(names,r.stage)?r:{stage:'error'});
      }
      draw();
    }
    async function refresh(){
      const n=++version;
      rows.clear();denied=false;draw();
      const term=input.value.trim().toLowerCase();
      const accepts=globalThis.erpSearch?.matcher(term);
      const first=m=>Number(accepts?accepts(m.code,m.name):(m.code+' '+m.name).toLowerCase().includes(term));
      const ordered=term?[...items].sort((a,b)=>first(b)-first(a)):items;
      for(let i=0;i<ordered.length&&valid()&&n===version&&!denied;i+=size)await load(ordered.slice(i,i+size),n);
    }
    select.onchange=()=>{page=0;draw();};
    if(globalThis.erpSearch)globalThis.erpSearch.bind(input,select.onchange);
    else input.oninput=select.onchange;
    for(const b of box.querySelectorAll('[data-filter]'))b.onclick=()=>{select.value=b.dataset.filter;page=0;draw();};
    get('[data-action=prev]').onclick=()=>{page--;draw();};
    get('[data-action=next]').onclick=()=>{page++;draw();};
    get('[data-action=refresh]').onclick=()=>{refresh();refreshBadge();};
    refresh();
  }
  window.erpInstructions={attach,inventory,catalog,reset,refreshBadge,openInbox,syncInbox,history};
})();
