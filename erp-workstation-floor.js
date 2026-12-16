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
(() => {
  const proxy='https://green-wave-c22f.vic-e93.workers.dev';
  const appOrigin='https://floor.lematec-erp.pages.dev';
  const framed=window.parent!==window;
  const matches=(t,r)=>localStorage.getItem('lt')===t&&localStorage.getItem('lr')===r;
  const pinRequired=r=>framed&&['vic','manager'].includes(r)&&sessionStorage.getItem('lematec_admin_pin_verified_'+r)!=='1';
  const roles={production:'生管',vic:'Vic',manager:'廠長',purchase:'採購',warehouse:'倉管'};
  const byId=id=>document.getElementById(id);
  let token='',role='',busy=false,retryAfterAccess=false;
  function display(message='',retry=false){
    byId('floor-signin').hidden=!!token;
    byId('erp-workstation').hidden=!token;
    byId('floor-person').hidden=!token;
    byId('floor-person').textContent=roles[role]||'';
    byId('floor-logout').hidden=!token;
    byId('floor-login-link').hidden=retry;
    byId('floor-signin-form').hidden=!retry;
    byId('floor-status').textContent=message;
  }
  function clear(message){
    token=role='';
    window.erpWorkstation?.reset();
    byId('erp-workstation').replaceChildren();
    display(message);
  }
  window.erpWorkstationFloor={proxy,token:()=>token,role:()=>role,id:()=>role,
    expired:(_message,requestToken)=>{
      if(requestToken===token)clear('ERP 登入已失效，請重新登入。');
    }};
  async function enter(){
    if(busy){retryAfterAccess=true;return;}
    let savedToken,savedRole;
    try{
      savedToken=localStorage.getItem('lt');
      savedRole=localStorage.getItem('lr');
    }catch{}
    if(!savedToken||!Object.hasOwn(roles,savedRole)){display();return;}
    if(pinRequired(savedRole)){display('請前往 ERP 登入，確認管理角色密碼。');return;}
    busy=true;
    try{
      const response=await fetch(proxy+'/api/workstation/access?view=floor',{
        headers:{Authorization:'Bearer '+savedToken,'X-ERP-Role':savedRole},
        cache:'no-store',signal:AbortSignal.timeout(15000),
      });
      if(response.status===401||response.status===403){clear('請重新登入 ERP。');return;}
      if(!response.ok||!(await response.json()).signedIn)throw Error();
      if(!matches(savedToken,savedRole)||pinRequired(savedRole))return;
      token=savedToken;role=savedRole;
      display();window.erpWorkstation.initial();
    }catch{display('暫時無法連線。請確認網路後按「重新連線」。',true);}
    finally{
      busy=false;
      if(retryAfterAccess){retryAfterAccess=false;if(!token)enter();}
    }
  }
  document.addEventListener('DOMContentLoaded',()=>{
    if(framed){
      const home=document.querySelector('.erp-home-link');
      if(home){home.target='_blank';home.rel='noopener';}
      window.parent.postMessage('floor-ready-v1',appOrigin);
    }
    const query=new URLSearchParams({workstation:'1'});
    const id=new URLSearchParams(location.search).get('order');
    if(id)query.set('order',id);
    if(new URLSearchParams(location.search).get('history')==='1')query.set('history','1');
    byId('floor-login-link').href='/?'+query;
    if(location.hash)history.replaceState(null,'',location.pathname+location.search);
    byId('floor-signin-form').addEventListener('submit',event=>{event.preventDefault();enter();});
    byId('floor-logout').addEventListener('click',()=>{
      for(const r of ['manager','vic'])sessionStorage.removeItem('lematec_admin_pin_verified_'+r);
      try{localStorage.removeItem('lt');localStorage.removeItem('lr');}catch{}
      clear('已登出 ERP。');
    });
    function recheck(){
      if(token&&(!matches(token,role)||pinRequired(role)))clear('ERP 登入已切換。');
      if(!token)enter();
    }
    window.addEventListener('storage',event=>{
      if(event.storageArea!==localStorage||!['lt','lr',null].includes(event.key))return;
      for(const r of ['manager','vic'])sessionStorage.removeItem('lematec_admin_pin_verified_'+r);
      recheck();
    });
    window.addEventListener('pageshow',e=>{if(e.persisted)recheck();});
    document.addEventListener('visibilitychange',()=>{if(!document.hidden)recheck();});
    enter();
  },{once:true});
})();
