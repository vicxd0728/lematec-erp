(() => {
  const proxy='https://green-wave-c22f.vic-e93.workers.dev';
  const key='erp-floor-session-v1';
  const byId=id=>document.getElementById(id);
  let code='', user=null, busy=false;

  function show(message=''){
    byId('floor-signin').hidden=!!user;
    byId('erp-workstation').hidden=!user;
    byId('floor-person').hidden=!user;
    byId('floor-person').textContent=user?.label||'';
    byId('floor-logout').hidden=!user;
    byId('floor-status').textContent=message;
  }
  function clear(message){
    code='';user=null;
    try{sessionStorage.removeItem(key);}catch{}
    window.erpWorkstation?.reset();
    byId('erp-workstation').replaceChildren();
    show(message);
  }
  window.erpWorkstationFloor={proxy,token:()=>code,id:()=>user?.id||'',
    expired:message=>clear(message||'操作碼已失效，請向生管取得新的操作碼。')};

  async function enter(input){
    if(busy)return;
    const candidate=input.trim().toLowerCase();
    if(!/^[0-9a-f]{40}$/.test(candidate)){
      show('操作碼格式不符，請貼上生管提供的完整操作碼。');
      return;
    }
    busy=true;
    const submit=byId('floor-signin-form').querySelector('button');
    submit.disabled=true;show('正在驗證操作碼…');
    try{
      const response=await fetch(proxy+'/api/workstation/access',{
        headers:{Authorization:'Workstation '+candidate},cache:'no-store',signal:AbortSignal.timeout(15000),
      });
      const result=await response.json();
      if(!response.ok||!result.grant?.id){
        clear(result.error||'無法驗證操作碼，請重新輸入。');return;
      }
      code=candidate;user=result.grant;
      try{sessionStorage.setItem(key,code);}catch{}
      byId('floor-code').value='';
      show();window.erpWorkstation.initial();
    }catch{clear('暫時無法連線，請稍後再試。');}
    finally{busy=false;submit.disabled=false;}
  }
  document.addEventListener('DOMContentLoaded',()=>{
    byId('floor-signin-form').addEventListener('submit',event=>{
      event.preventDefault();enter(byId('floor-code').value);
    });
    byId('floor-logout').addEventListener('click',()=>clear('已登出工作站。'));
    try{const saved=sessionStorage.getItem(key);if(saved)enter(saved);}catch{}
  },{once:true});
})();
