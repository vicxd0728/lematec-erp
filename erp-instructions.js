// Shared inventory editor and read-only, original-order viewer.
(()=>{
  'use strict';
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
    .strip{padding:10px 14px;border-left:5px solid #078577;line-height:1.4}
    summary{cursor:pointer;font-weight:bold;padding:5px 0}
    .hint,small{font-size:14px;color:#425e69} .flag,.warn{padding:10px 12px;border-radius:9px;background:#dcf4ec;color:#135543;margin-bottom:10px;font-weight:600}
    .warn{background:#fff0d9;color:#773300}
    .step{border-left:4px solid #008777}.step b{color:#006558}
    .line{border-top:1px solid #e0ebee;display:flex;justify-content:space-between;gap:10px;padding:8px 0}
    .line>strong{flex-shrink:0} span,b,p,main,section{overflow-wrap:anywhere}p{white-space:pre-wrap}
    button,input,textarea,select{font:inherit;max-width:100%;min-height:44px;border:1px solid #94adb5;border-radius:9px;padding:8px 12px;background:white;color:#153847}
    input,textarea{width:100%}input[type=checkbox]{width:20px;min-height:20px;vertical-align:middle}
    textarea{display:block;resize:vertical}label{display:block;margin:10px 0;font-weight:600}label textarea,label input{font-weight:400}
    button,select{cursor:pointer;font-weight:600}button:hover{border-color:#005549} .primary{background:#006e60;border-color:#006e60;color:white}.danger{color:#a92420}
    a{color:#005f81}img{display:block;max-width:100%;max-height:55vh;margin:10px auto;border-radius:8px}
    .bar{position:sticky;bottom:0;background:#f4f7f8;padding:10px 0}button:disabled{opacity:.6}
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
    p.parts.map(i=>`<div class="line"><span><b>${esc(i.sku)}</b> ${i.name!==i.sku?esc(i.name):''}</span><strong>× ${i.qty} ${esc(i.unit)}</strong></div>`).join('')||'<p>尚無子件，請先核對產品 BOM。</p>'}</details>`;
  const fields={author:'整理人',prepared:'前置作業',tools:'工具與治具',checks:'品檢條件',pack:'包裝與交接',exception:'異常處理'};
  const info=(name,value)=>value?'<h3>'+name+'</h3><p>'+esc(value)+'</p>':'';
  function guide(c,feedback=false){
    const d=c.doc;
    return `<section>${info('開工前確認',d.prepared)}${info(fields.tools,d.tools)}</section>
      ${d.steps.map((s,i)=>`<section class="step"><b>步驟 ${i+1} ／ ${d.steps.length}</b><h2>${esc(s.action)}</h2>
      ${s.photo?`<img alt="步驟 ${i+1} 示意" src="${esc(s.photo)}">`:''}
      ${info('操作重點',s.point)}${info('原因與常見錯誤',s.why)}
      ${s.link?`<p><a href="${esc(s.link)}" target="_blank" rel="noopener noreferrer">查看教學影片或附件 ↗</a></p>`:''}
      ${feedback?`<button data-ask="${i+1}">這一步有疑問</button>`:''}</section>`).join('')}
      <section>${['checks','pack','exception'].map(k=>info(fields[k],d[k])).join('')}</section>
      <p class="hint">整理人 ${esc(d.author||'未填')}　${c.reviewer?'覆核人 '+esc(c.reviewer):''}　${date(c.at)}</p>`;
  }
  let live;
  function reset(){live?.cleanup?.();live?.host.remove();live=null;}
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
  const actorName=role=>({vic:'Vic',manager:'廠長',warehouse:'倉管',purchase:'採購',production:'生管／現場',floor:'現場'})[role]||'現場';
  async function inbox(query,body){
    const r=await fetch(PROXY+'/api/instructions?'+query.slice(1),{
      headers:erpWorkerHeaders({'Content-Type':'application/json'}),cache:'no-store',signal:AbortSignal.timeout(18000),
      ...(body?{method:'POST',body:JSON.stringify(body)}:{})});
    return {ok:r.ok,status:r.status,data:await r.json()};
  }
  let countRequest=0;
  async function refreshBadge(){
    if(CURRENT_TAB!=='schedule'||!TOKEN||!['vic','manager'].includes(ROLE))return;
    const tab=document.querySelector('[data-progress-view="wi"]');
    if(!tab)return;
    const owner=TOKEN,role=ROLE,n=++countRequest;
    let count=null;
    try{
      const r=await inbox('&feedback=count');
      if(r.ok&&Number.isInteger(r.data.pending))count=r.data.pending;
    }catch{/* Never present an unknown count as zero. */}
    if(n!==countRequest||!tab.isConnected||owner!==TOKEN||role!==ROLE)return;
    tab.textContent='工作指導書'+(count?' · '+count+' 待回覆':'');
    const btn=document.querySelector('[data-wi-catalog]')?.firstElementChild?.shadowRoot?.querySelector('[data-action=inbox]');
    if(btn){
      btn.textContent='現場留言 · '+(count===null?'待查':count+' 待回覆');
      btn.className=count?'warn':'';
    }
  }
  function openInbox(valid,send,changed){
    if(!valid())return;
    const ui=panel(valid,'工作指導書');
    ui.render('');
    feedbackPanel(ui,ui.main,send,null,changed);
    changed();
  }
  function feedbackPanel(ui,box,send,manual,changed){
    const admin=!manual;
    let filter=admin?'pending':'all',seq=0,pending=null;
    const steps=manual?.current?.doc.steps||[];
    box.innerHTML=`<div class="row"><h3 class="grow">${admin?'現場留言':'留言給主管'}</h3>
      ${admin?'<select aria-label="回覆狀態"><option value="pending">待回覆</option><option value="answered">已回覆</option></select>':''}
      ${btn('refreshMessages','重新讀取')}</div>
      <div data-form></div><p role="status"></p><div data-thread></div>`;
    const messages=box.querySelector('[data-thread]'),notice=box.querySelector('[role=status]'),form=box.querySelector('[data-form]');
    const refresh=box.querySelector('[data-action=refreshMessages]'),select=box.querySelector('select');
    const query=()=>'&feedback='+filter;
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
      if(admin)target.querySelector('[data-action=cancelReply]').onclick=()=>{lock(false);ui.dirty(false);list();};
      submit.onclick=async()=>{
        if(!ui.ok()||submit.disabled)return;
        if(!input.value.trim()&&!photo){status.textContent=admin?'請先填寫內容。':'請輸入問題或附上照片。';input.focus();return;}
        pending??={op:crypto.randomUUID(),message:input.value.trim()||'請協助確認附圖。',...(admin?{id}:{
          photo,
          version:manual.current?.n||0,material:manual.product.id,fingerprint:manual.product.fingerprint,step:Number(step.value)})};
        lock(true);submit.disabled=true;ui.busy(true);status.textContent='送出中…';
        try{
          const r=await send(query(),pending);
          if(!ui.ok())return;
          if(!r.ok&&r.status<500&&r.status!==408){
            pending=null;lock(false);status.textContent=r.data.error||'請核對內容後重試。';return;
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
        if(!r.ok||!Array.isArray(r.data.rows))throw Error();
        note.textContent=r.data.rows.length||before?'':admin?(filter==='pending'?'目前沒有待回覆留言。':'尚無已回覆留言。'):'這張工單還沒有留言。';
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
            ++seq;messages.replaceChildren(row);reply.remove();
            select.disabled=refresh.disabled=true;
            const target=document.createElement('div');row.append(target);composer(target,m.n);target.querySelector('textarea').focus();
          };
          messages.append(row);
        }
        if(r.data.next){
          const next=document.createElement('button');next.dataset.more='';next.textContent='更早留言';next.onclick=()=>list(r.data.next);messages.append(next);
        }
      }catch{if(ui.ok()&&token===seq)note.textContent='讀取留言失敗，請重新讀取。';}
    }
    refresh.onclick=()=>list();
    if(admin)select.onchange=()=>{filter=select.value;notice.textContent='';list();};
    else composer(form);
    list();
  }
  function attach(host,source,load,valid){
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
    const label=(msg,action)=>{strip.innerHTML='<div class="grow"><b>工作指導書</b><br><small>'+esc(msg)+'</small></div>'+btn(action,action==='open'?'查看內容':'重新讀取','primary');};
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
      const ui=panel(valid,source.number+' · 工作指導書');
      try{
        const d=await check();
        ui.render(productTitle(d.product)+'<div class="'+(d.current?'flag':'warn')+'">'+esc(status(d))+'</div>'+
          btn('questions','留言與回覆')+'<section data-questions hidden></section>'+
          bom(d.product,'工單產品 BOM',!d.current)+(d.current?guide(d.current,true):''));
        if(!ui.ok())return;
        const box=ui.main.querySelector('[data-questions]');
        ui.main.onclick=e=>{
          const ask=e.target.dataset.ask;
          if(!ask&&e.target.dataset.action!=='questions')return;
          if(box.hidden){box.hidden=false;feedbackPanel(ui,box,load,d);}
          if(ask&&!box.querySelector('select').disabled&&!box.querySelector('textarea').value.trim())box.querySelector('select').value=ask;
          box.scrollIntoView({block:'center'});
        };
        let checking=false;
        const verify=async()=>{
          if(live!==ui.root||checking||document.hidden)return;
          if(!valid())return reset();
          checking=true;
          try{
            const next=await check();
            if(next.product.fingerprint===d.product.fingerprint&&next.current?.n===d.current?.n&&next.product.sku===d.product.sku)return;
          }catch{/* An unverified open copy must not keep presenting steps. */}
          finally{checking=false;}
          if(ui.ok()){
            const draft=box.querySelector('textarea')?.value||'';
            ui.render('<p class="warn">內容已變更或連線中斷，請關閉後重新查閱指導書。</p>');
            if(draft){
              const label=document.createElement('label'),copy=document.createElement('textarea');
              label.textContent='請先複製留言，重開後檢查是否已送達。';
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
  function inventory(id,refresh){
    const owner=TOKEN,role=ROLE;
    const ui=panel(()=>TOKEN===owner&&ROLE===role,'工作指導書');
    const {main,render,ok,error}=ui;
    let state,doc,pending;
    const endpoint=PROXY+'/api/instructions?material='+encodeURIComponent(id);
    async function query(version=0,command){
      if(!ok())throw Error('請重新登入。');
      const options={headers:erpWorkerHeaders({'Content-Type':'application/json'}),cache:'no-store',signal:AbortSignal.timeout(24000)};
      if(command){options.method='POST';options.body=JSON.stringify(command);}
      const response=await fetch(endpoint+'&v='+version,options);
      const d=await response.json();
      if(!response.ok)throw Object.assign(Error(d.error||'存取失敗，請核對登入角色。'),{status:response.status});
      if(!ok()||(command?!d.saved:d.product?.id!==id))throw Error('回傳內容無法確認。');
      return d;
    }
    async function read(v=0){
      render('正在核對料號與 BOM…');
      try{state=await query(v);view();}
      catch(e){render('<p class="warn">'+esc(e.status?e.message:'讀取失敗，請檢查連線後重新讀取。')+'</p>'+btn('reload','重新讀取'));}
    }
    function view(){
      const {product:p,current:c,version,history,active,changed,editable}=state;
      doc=null;ui.dirty(false);
      const top=productTitle(p);
      if(!editable)return render(top+'<p class="'+(c?'flag':'warn')+'">'+esc(status(state))+'</p>'+bom(p,'目前 BOM',!c)+(c?guide(c):''));
      const current=c?.n===version,stale=c?.doc&&c.bom!==p.fingerprint;
      render(top+`<div class="${!active||changed?'warn':'flag'}">${changed?'BOM 已變更，現場已停止顯示舊版。':active?'現場核准版 V.'+active.n:'尚無核准版，現場只顯示 BOM。'}</div>
        ${bom(p,'目前 BOM',!c)}
        ${history.length?`<select aria-label="版本紀錄">${history.map(h=>`<option value="${h.n}" ${h.n===c.n?'selected':''}>V.${h.n} · ${labels[h.kind]} · ${date(h.at)}</option>`).join('')}</select>`:''}
        ${!current&&c?'<p class="warn">歷史紀錄，非最新版本。</p>':''}
        ${stale?'<p class="warn">此版用料與現況不同。請比對新舊 BOM 後另存草稿。</p>'+bom(c.product,'本版原始 BOM',true):''}
        <section><div class="row">${btn('edit',c?.doc?'以此版編輯草稿':'建立草稿','primary')}
          ${current&&c.kind==='draft'&&!stale&&p.parts.length?btn('approve','覆核並發布'):''}
          ${active?btn('withdraw','撤下現場 V.'+active.n,'danger'):''}</div>
          <p class="hint">儲存草稿不會發布。僅適用此料號的通用作業，客製差異請另核對。</p>
        </section>${c?.doc?'<h3>'+labels[c.kind]+' V.'+c.n+' · '+esc(c.product.sku)+'</h3>'+guide(c):''}`);
    }
    function editor(){
      ui.dirty(true);
      const field=(k,label,value,idx='')=>`<label>${label}<textarea rows="2" data-field="${k}" data-step="${idx}" maxlength="2400">${esc(value)}</textarea></label>`;
      const section=keys=>keys.map(k=>field(k,fields[k],doc[k])).join('');
      render(productTitle(state.product)+bom(state.product)+`
        <details><summary>從本機草稿匯入</summary><p class="hint">僅接受同料號的指導書 JSON。匯入後請依現行 BOM 重新核對。</p><input type="file" accept=".json" data-import></details>
        <section>${section(['author','prepared','tools'])}</section>
        ${doc.steps.map((s,i)=>`<section class="step" data-index="${i}"><div class="row"><h3 class="grow">步驟 ${i+1}</h3>
          ${i?btn('up','上移'):''}${i<doc.steps.length-1?btn('down','下移'):''}${doc.steps.length>1?btn('remove','移除','danger'):''}</div>
          ${field('action','操作內容',s.action,i)}${field('point','操作重點',s.point,i)}${field('why','原因與常見錯誤',s.why,i)}
          ${field('link','教學影片或附件連結（HTTPS）',s.link,i)}
          ${s.photo?`<img alt="步驟照片" src="${esc(s.photo)}">`+btn('clear','移除照片'):''}
          <label>步驟照片<input type="file" accept="image/jpeg,image/png,image/webp" data-photo></label></section>`).join('')}
        ${btn('add','＋ 新增步驟')}<section>${section(['checks','pack','exception'])}</section>
        <div class="bar row">${btn('save','儲存草稿','primary')}${btn('download','備份草稿')}${btn('cancel','取消')}</div>`);
    }
    async function save(payload){
      if(!pending)pending={...payload,expected:state.version,op:crypto.randomUUID(),fingerprint:state.product.fingerprint};
      ui.busy(true);
      try{
        await query(0,pending);
        refresh?.();
        pending=null;ui.dirty(false);
        await read();
      }catch(e){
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
      if(field)(step===''?doc:doc.steps[Number(step)])[field]=e.target.value;
    };
    main.onchange=async e=>{
      const t=e.target;
      if(t.tagName==='SELECT')return read(t.value);
      if(!t.files?.length)return;
      const index=t.closest('[data-index]')?.dataset.index;
      ui.busy(true);
      try{
        const f=t.files[0];
        if(t.hasAttribute('data-import')){
          if(f.size>1300000)throw Error('檔案過大，請縮減圖片。');
          const {format,doc:d}=JSON.parse(await f.text());
          if(format!=='LEMATEC-WI-DRAFT-1'||!d||d.sample||d.code!==state.product.sku||!Array.isArray(d.steps)||!d.steps.length||d.steps.length>50||
            d.steps.some(s=>!s||typeof s.action!=='string'||s.photo&&!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(s.photo)))
            throw Error('草稿格式或料號不符，示範資料也不可匯入。');
          if(d.scope?.trim())throw Error('含限定適用範圍，請先人工確認是否能作為此料號的通用版。');
          if(!confirm('匯入將取代畫面中尚未儲存的編輯，確定繼續？'))return;
          doc=d;
        }else doc.steps[index].photo=await compress(f);
        editor();main.querySelector('[data-index="'+index+'"]')?.scrollIntoView({block:'center'});
      }catch(e){error(e.name==='Error'?e.message:'無法讀取檔案，請確認格式。');}
      finally{ui.busy(false);t.value='';}
    };
    main.onclick=e=>{
      const a=e.target.dataset.action;
      if(!a||!ok()||main.inert)return;
      const i=Number(e.target.closest('[data-index]')?.dataset.index);
      switch(a){
        case 'reload':return read();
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
        case 'save':return save({kind:'draft',doc});
        case 'retry':return save();
        case 'approve':{
          const reviewer=prompt('請輸入覆核人姓名。')?.trim();
          if(reviewer&&confirm('確認 '+state.product.sku+' 草稿 V.'+state.version+' 已核對目前 BOM、步驟與品檢條件，適用此料號所有工單，立即發布？'))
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
    const parentIds=new Set(links.map(b=>b.parentId));
    const items=materials.filter(m=>m.supabaseId).sort((a,b)=>String(a.code).localeCompare(String(b.code),'zh-Hant',{numeric:true}));
    const owner=TOKEN,role=ROLE;
    const valid=()=>host.isConnected&&owner===TOKEN&&role===ROLE&&['vic','manager'].includes(role);
    if(!valid())return;
    const box=document.createElement('main');
    box.style.cssText='background:#f4f7f8;border-radius:12px;color:#153847';
    root.append(box);
    box.innerHTML=`<div class="row"><h2 class="grow">工作指導書</h2>${btn('inbox','現場留言')}</div>
      <p class="hint">開啟料號會帶入 BOM。編輯步驟後先存草稿，覆核發布才會顯示在工單。</p>
      <div class="row">
      <input class="grow" type="search" placeholder="搜尋料號或品名" aria-label="搜尋料號或品名">
      <select aria-label="料件範圍"><option value="bom">BOM 母件</option><option value="all">全部料件</option></select>
      ${btn('refresh','更新狀態')}</div><p class="hint" data-count role="status"></p>
      <div data-list></div><div class="row">${btn('prev','上一頁')}<span data-page></span>${btn('next','下一頁')}</div>`;
    const get=sel=>box.querySelector(sel);
    const inboxBtn=get('[data-action=inbox]');
    inboxBtn.onclick=()=>openInbox(valid,inbox,refreshBadge);
    if(!items.length){
      get('[data-count]').textContent='尚未載入正式料件，請重新讀取 ERP。';
      get('[data-list]').nextElementSibling.remove();get('input').parentElement.remove();return;
    }
    const input=get('input'),scope=get('select'),count=get('[data-count]'),list=get('[data-list]');
    if(!parentIds.size)scope.value='all';
    let page=0,version=0,timer;
    const statuses={missing:'未建立',draft:'草稿',active:'已發布',review:'待覆核',withdrawn:'已撤下',error:'待核對'};
    async function draw(){
      if(!valid())return;
      const n=++version,term=input.value.trim().toLowerCase();
      const matches=items.filter(m=>(scope.value==='all'||parentIds.has(m.id))&&
        (m.code+' '+m.name).toLowerCase().includes(term));
      const pages=Math.max(1,Math.ceil(matches.length/8));
      page=Math.max(0,Math.min(page,pages-1));
      const visible=matches.slice(page*8,page*8+8);
      get('[data-page]').textContent=(page+1)+' / '+pages;
      get('[data-action=prev]').disabled=!page;
      get('[data-action=next]').disabled=page+1>=pages;
      count.textContent=visible.length?'核對本頁指導書中…':'沒有符合的料件，可切換為全部料件搜尋。';
      list.replaceChildren();
      if(!visible.length)return;
      const cells=visible.map(m=>{
        const row=document.createElement('div');row.className='strip';
        row.innerHTML='<div class="grow"><b>'+esc(m.code)+'</b><br><small>'+esc(m.name===m.code?'':m.name)+'</small></div><span>查詢中</span>'+btn('view','開啟','primary');
        row.querySelector('button').onclick=()=>{if(valid())inventory(m.supabaseId,draw);};
        list.append(row);return row.querySelector('span');
      });
      let rows=[];
      try{
        const response=await fetch(PROXY+'/api/instructions?catalog='+encodeURIComponent(visible.map(m=>m.supabaseId).join(',')),
          {headers:erpWorkerHeaders(),cache:'no-store',signal:AbortSignal.timeout(20000)});
        if(response.ok)rows=(await response.json()).rows||[];
      }catch{/* Unknown is not an empty guide. */}
      if(!valid()||version!==n)return;
      const totals={};
      visible.forEach((m,i)=>{
        const r=rows.find(x=>x.id===m.supabaseId);
        const state=r?.state||'error';
        totals[state]=(totals[state]||0)+1;
        cells[i].textContent=statuses[state]+(r?.active?' · 現場 V.'+r.active:'');
        if(['review','error'].includes(state))cells[i].className='warn';
      });
      count.textContent='已載入清單符合 '+matches.length+' 筆 · 本頁 '+Object.entries(totals).map(([k,v])=>statuses[k]+' '+v).join(' ／ ');
    }
    input.oninput=()=>{page=0;version++;list.replaceChildren();count.textContent='搜尋中…';clearTimeout(timer);timer=setTimeout(draw,260);};
    scope.onchange=()=>{page=0;draw();};
    get('[data-action=prev]').onclick=()=>{page--;draw();};
    get('[data-action=next]').onclick=()=>{page++;draw();};
    get('[data-action=refresh]').onclick=()=>{draw();refreshBadge();};
    draw();
  }
  window.erpInstructions={attach,inventory,catalog,reset,refreshBadge,openInbox};
})();
