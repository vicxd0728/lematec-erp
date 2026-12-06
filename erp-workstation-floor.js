(() => {
  const proxy='https://green-wave-c22f.vic-e93.workers.dev';
  const key='erp-floor-session-v1';
  const pendingKey='erp-floor-activation-v1';
  const tokenFormat=/^[0-9a-f]{40}$/;
  const byId=id=>document.getElementById(id);
  let code='', user=null, pending=null, busy=false;

  function show(message='',{retry=false,needsLink=false}={}){
    byId('floor-signin').hidden=!!user;
    byId('erp-workstation').hidden=!user;
    byId('floor-person').hidden=!user;
    byId('floor-person').textContent=user?.label||'';
    byId('floor-logout').hidden=!user;
    byId('floor-intro').hidden=!needsLink;
    byId('floor-signin-form').hidden=!retry;
    byId('floor-status').textContent=message;
  }
  function savePending(value){
    pending=value;
    try{
      if(value)sessionStorage.setItem(pendingKey,JSON.stringify(value));
      else sessionStorage.removeItem(pendingKey);
    }catch{}
  }
  function hideWork(message,options){
    code='';user=null;
    byId('floor-device-notice').hidden=true;
    window.erpWorkstation?.reset();
    byId('erp-workstation').replaceChildren();
    show(message,options);
  }
  function clear(message){
    try{
      const current=localStorage.getItem(key);
      if(!code||current===code)localStorage.removeItem(key);
    }catch{}
    try{sessionStorage.removeItem(key);}catch{}
    savePending(null);
    hideWork(message,{needsLink:!message});
  }
  window.erpWorkstationFloor={proxy,token:()=>code,id:()=>user?.id||'',
    expired:(message,requestToken)=>{
      if(requestToken===code)clear(message||'裝置登入已失效，請開啟生管提供的新啟用連結。');
    }};

  function savedCode(){
    try{const saved=localStorage.getItem(key);if(tokenFormat.test(saved||''))return saved;}catch{}
    try{const saved=sessionStorage.getItem(key);if(tokenFormat.test(saved||''))return saved;}catch{}
    return '';
  }
  function request(path,options){
    return fetch(proxy+'/api/workstation/'+path,{
      ...options,cache:'no-store',signal:AbortSignal.timeout(15000),
    });
  }
  function signedIn(result,candidate){
    code=candidate;user=result.grant;
    show();
    window.erpWorkstation.initial();
  }
  async function enter(initialError=''){
    if(busy)return;
    busy=true;
    try{
      let activationError=initialError;
      if(pending){
        show('正在啟用此裝置…');
        const {invite,deviceToken}=pending;
        const response=await request('activate',{
          method:'POST',headers:{Authorization:'Workstation-Invite '+invite,'Content-Type':'application/json'},
          body:JSON.stringify({deviceToken}),
        });
        const result=await response.json();
        if(response.ok&&result.grant?.id){
          try{localStorage.setItem(key,deviceToken);}catch{
            try{sessionStorage.setItem(key,deviceToken);}catch{}
            byId('floor-device-notice').hidden=false;
          }
          savePending(null);
          signedIn(result,deviceToken);
          return;
        }
        if(![400,401].includes(response.status))throw Error();
        activationError=result.error||'啟用連結無效，請向生管取得新連結。';
        savePending(null);
      }
      const candidate=savedCode();
      if(!candidate){show(activationError,{needsLink:!activationError});return;}
      show('正在開啟工作站…');
      const response=await request('access',{
        headers:{Authorization:'Workstation '+candidate},
      });
      const result=await response.json();
      if(response.status===401){
        code=candidate;
        clear(activationError||result.error);
        return;
      }
      if(!response.ok||!result.grant?.id)throw Error();
      signedIn(result,candidate);
    }catch{show('暫時無法連線。請確認網路後按「重新連線」。',{retry:true});}
    finally{
      busy=false;
      if(location.hash)activateFromLocation();
    }
  }
  function activateFromLocation(){
    if(busy)return false;
    const invite=new URLSearchParams(location.hash.slice(1)).get('activate');
    if(invite===null)return false;
    history.replaceState(null,'',location.pathname+location.search);
    if(!tokenFormat.test(invite)){
      enter('啟用連結不完整，請重新開啟生管提供的完整連結。');
      return true;
    }
    if(invite!==pending?.invite){
      const deviceToken=Array.from(crypto.getRandomValues(new Uint8Array(20)),byte=>byte.toString(16).padStart(2,'0')).join('');
      savePending({invite,deviceToken});
    }
    if(user)hideWork('正在啟用此裝置…');
    enter();
    return true;
  }
  document.addEventListener('DOMContentLoaded',()=>{
    byId('floor-signin-form').addEventListener('submit',event=>{
      event.preventDefault();enter();
    });
    byId('floor-logout').addEventListener('click',()=>clear('已登出工作站。'));
    window.addEventListener('storage',event=>{
      if(event.storageArea!==localStorage||event.key!==key||!code||event.oldValue!==code)return;
      hideWork(event.newValue?'此裝置已切換登入。':'此裝置已登出。',{retry:!!event.newValue,needsLink:!event.newValue});
    });
    let savedPending;
    try{savedPending=JSON.parse(sessionStorage.getItem(pendingKey));}catch{}
    if(tokenFormat.test(savedPending?.invite||'')&&tokenFormat.test(savedPending?.deviceToken||''))pending=savedPending;
    window.addEventListener('hashchange',activateFromLocation);
    if(!activateFromLocation())enter();
  },{once:true});
})();
