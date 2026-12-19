// Only the original ERP document reads the login. Never relay credentials or business data.
(()=>{
  const frame=document.querySelector('iframe'),retry=document.getElementById('retry');
  const key=location.pathname.split('/')[1];
  if(!['workstation','mes','manager','live'].includes(key))return;
  const app=new URL('https://lematec-erp.pages.dev/'+key+'/');
  const params=new URLSearchParams(location.search),id=params.get('order');
  if(['workstation','mes'].includes(key)&&/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(id||'')){
    app.searchParams.set('order',id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5'));
    if(key==='workstation'&&params.get('history')==='1')app.searchParams.set('history','1');
  }
  const allowed={
    workstation:{},mes:{view:/^(overview|plan|actual|tasks)$/},
    manager:{view:/^tasks$/,case:/^[a-zA-Z0-9:_-]{1,128}$/,assign:/^[a-f0-9-]{36}$/i},
    live:{view:/^(general|overview|all|map|line[123]|shipping|supply|checks|office)$/,screen:/^[1-8]$/,rotate:/^1$/}
  };
  for(const [k,re] of Object.entries(allowed[key])){
    const value=params.get(k);
    if(value&&re.test(value))app.searchParams.set(k,value);
  }
  history.replaceState(null,'',app.pathname+app.search);
  if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
  let timer;
  function connect(){
    retry.hidden=true;
    clearTimeout(timer);
    timer=setTimeout(()=>{retry.hidden=false;},18000);
    frame.src=app.href;
  }
  window.addEventListener('message',e=>{
    if(e.source!==frame.contentWindow||e.origin!==app.origin||e.data!==key+'-ready-v1'&&!(key==='workstation'&&e.data==='floor-ready-v1'))return;
    clearTimeout(timer);
    retry.hidden=true;
  });
  retry.querySelector('button').onclick=connect;
  connect();
})();
