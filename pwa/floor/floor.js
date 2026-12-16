// Only the original ERP document reads the login. Never relay credentials or business data.
(()=>{
  const frame=document.querySelector('iframe'),retry=document.getElementById('retry');
  const app=new URL('https://lematec-erp.pages.dev/workstation/');
  const params=new URLSearchParams(location.search),id=params.get('order');
  if(/^(?:[a-f0-9]{32}|[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12})$/i.test(id||'')){
    app.searchParams.set('order',id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5'));
    if(params.get('history')==='1')app.searchParams.set('history','1');
  }
  history.replaceState(null,'','/workstation/'+app.search);
  if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
  let timer;
  function connect(){
    retry.hidden=true;
    clearTimeout(timer);
    timer=setTimeout(()=>{retry.hidden=false;},18000);
    frame.src=app.href;
  }
  window.addEventListener('message',e=>{
    if(e.source!==frame.contentWindow||e.origin!==app.origin||e.data!=='floor-ready-v1')return;
    clearTimeout(timer);
    retry.hidden=true;
  });
  retry.querySelector('button').onclick=connect;
  connect();
})();
