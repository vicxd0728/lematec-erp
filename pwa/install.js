// Install only the current entry. Never share a document URL, role or session.
(()=>{
  'use strict';
  const entries={
    workstation:['現場報工','.header .session'],
    manager:['廠長工作站','.head-inner nav'],
    mes:['MES 製造','header .tools'],
    live:['智慧看板','header .brand']
  };
  const key=location.pathname.split('/')[1];
  if(!Object.hasOwn(entries,key))return;
  const [name,selector]=entries[key];
  const erp='https://lematec-erp.pages.dev';
  const originFor=k=>'https://'+(k==='workstation'?'floor':k)+'.lematec-erp.pages.dev';
  const original=location.origin===erp;
  if(window.top!==window.self){
    if(!original)return;
    // The manager tab embedded by ERP keeps the existing same-origin navigation.
    if(new URLSearchParams(location.search).get('embed')==='1')return;
    window.parent.postMessage(key+'-ready-v1',originFor(key));
    document.addEventListener('click',event=>{
      const a=event.target.closest('a[href]');
      if(!a||event.defaultPrevented||a.hasAttribute('download'))return;
      const url=new URL(a.href);
      if(url.origin!==erp)return;
      if(['login','mes-login','sign-in-link','floor-login-link'].includes(a.id)){
        if(key==='live'&&url.pathname==='/'&&url.searchParams.get('station')==='live')return;
        if(key!=='workstation'){
          const login=new URL('/',erp);
          login.searchParams.set('station',key);
          const params=new URLSearchParams(location.search);
          if(key==='manager')login.searchParams.set(params.get('view')==='tasks'?'manager-tasks':'manager','1');
          for(const k of ['view','order','screen','rotate','case','assign']){
            if(params.has(k))login.searchParams.set(k,params.get(k));
          }
          a.href=login.href;
        }
        return;
      }
      if(url.pathname==='/'){if(a.target!=='_blank')a.target='_top';return;}
      const other=url.pathname.split('/')[1];
      if(other!==key&&Object.hasOwn(entries,other)){
        a.href=originFor(other)+url.pathname+url.search;
        if(a.target!=='_blank')a.target='_top';
      }
    },true);
    return;
  }
  const shell=document.querySelector('iframe[title]')&&location.origin===originFor(key);
  const host=document.querySelector(shell?'.header .session':selector);
  if(!host||document.querySelector('#install-station'))return;
  const address=(original?originFor(key):location.origin)+'/'+key+'/';
  const standalone=matchMedia('(display-mode: standalone)').matches||navigator.standalone;
  const apple=/iPhone|iPad|iPod/.test(navigator.userAgent)||(navigator.platform==='MacIntel'&&navigator.maxTouchPoints>1);
  let offer=null,busy=false,installed=false;
  const button=document.createElement('button');
  button.type='button';button.id='install-station';button.textContent='安裝';
  button.title='安裝'+name+'到桌面';button.setAttribute('aria-label',button.title);
  if(key==='live'&&!shell)host.after(button);else host.prepend(button);
  if(original){
    window.addEventListener('beforeinstallprompt',e=>e.preventDefault());
    button.textContent='獨立安裝';
    button.onclick=()=>window.open(address,'_blank','noopener');
    return;
  }
  const panel=document.createElement('dialog');
  panel.id='station-install-guide';panel.setAttribute('aria-labelledby','station-install-title');
  panel.innerHTML=`<div class="si-top"><img width="50" height="50" alt=""><div><small>LEMATEC</small>
    <h2 id="station-install-title"></h2></div><button type="button" aria-label="關閉安裝說明" data-close>×</button></div>
    <p role="status" class="si-info"></p><ol></ol>
    <div class="si-link"><input aria-label="子系統網址" readonly><button type="button" data-copy>複製網址</button></div>
    <button type="button" data-native hidden>安裝到桌面</button>`;
  document.body.append(panel);
  const el=s=>panel.querySelector(s);
  el('img').src='/icons/apps/'+key+'-192.png';
  el('h2').textContent=name;
  el('input').value=address;
  el('[data-close]').onclick=()=>panel.close();
  el('[data-copy]').onclick=async()=>{
    try{await navigator.clipboard.writeText(address);el('.si-info').textContent='已複製。請開啟瀏覽器，直接貼到網址列。';}
    catch{el('input').focus();el('input').select();el('.si-info').textContent='請長按已選取的網址，選擇複製。';}
  };
  function guide(message){
    const steps=installed?['請在裝置的應用程式清單搜尋「'+name+'」，長按圖示可移到桌面。']:
      apple?['在 Safari 開啟下方網址。','點「分享」→「加入主畫面」，確認名稱是「'+name+'」。']:
      ['複製下方網址，開啟 Chrome 一般分頁，貼到網址列前往。','點右上角 ⋮ →「加到主畫面」→「安裝」或「建立捷徑」。',
       '如果名稱仍是 ERP，請取消安裝。可先長按桌面上的 ERP 圖示，把「'+name+'」捷徑拖到桌面。'];
    el('.si-info').textContent=message||(standalone?'如果是從 ERP 視窗開啟，請改用瀏覽器單獨安裝。':'請確認圖示名稱是「'+name+'」。');
    el('ol').replaceChildren(...steps.map(t=>{const item=document.createElement('li');item.textContent=t;return item;}));
    el('[data-native]').hidden=!offer||installed;
    el('.si-link').hidden=installed;
    if(!panel.open)panel.showModal();
  }
  async function request(){
    if(busy)return;
    if(!offer||installed){guide(installed?'已完成安裝。':'');return;}
    const prompt=offer;offer=null;busy=true;
    if(panel.open)panel.close();
    try{
      await prompt.prompt();
      const result=await prompt.userChoice;
      if(!installed&&result.outcome!=='accepted')guide('已取消，可稍後再試。');
      else if(!installed){button.textContent='安裝中';setTimeout(()=>{if(!installed)button.textContent='安裝';},15000);}
    }catch{if(!installed)guide('瀏覽器目前無法開啟安裝視窗，可依下方步驟操作。');}
    finally{busy=false;}
  }
  button.onclick=el('[data-native]').onclick=request;
  window.addEventListener('beforeinstallprompt',e=>{
    e.preventDefault();offer=e;
    if(panel.open)el('[data-native]').hidden=false;
  });
  window.addEventListener('appinstalled',()=>{
    installed=true;offer=null;button.textContent='已安裝';button.setAttribute('aria-label',name+'已安裝');
    guide('已完成安裝。');
  });
})();
