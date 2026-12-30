'use strict';
const $=id=>document.getElementById(id);
const today=()=>new Date(Date.now()+28800000).toISOString().slice(0,10);
const key='ess-device-v1';
let ready=false,active=null,busy=false;
globalThis.erpUsage?.start(()=>ready?{token:localStorage.getItem(key),role:'ess',feature:'ess'}:null);
function notice(text,error=false){
  $('notice').textContent=text;
  $('notice').classList.toggle('error',error);
}
async function api(action,fields={}){
  const headers={'Content-Type':'application/json'};
  if(action!=='activate')headers.Authorization='Bearer '+localStorage.getItem(key);
  const measure=['start','return','leave'].includes(action)?globalThis.erpUsage?.begin('essWrite'):null;
  try{
    const r=await fetch('https://green-wave-c22f.vic-e93.workers.dev/api/ess',{
      method:'POST',headers,body:JSON.stringify({action,...fields}),redirect:'error',cache:'no-store',signal:AbortSignal.timeout(20000)});
    const data=await r.json();
    measure?.(r.ok&&data&&!data.error&&!data.pending&&data.ok!==false?data.duplicate||data.replayed||data.reused?'retries':'successes':
      [400,401,403,404,409,422].includes(r.status)?'rejected':'unknown');
    if(!r.ok){
      if(r.status===401||r.status===403){
        ready=false;$('home').hidden=true;$('activate').hidden=false;
        if(r.status===401)localStorage.removeItem(key);
      }
      throw new Error(data.error||'讀取失敗，請稍後再試。');
    }
    return data;
  }finally{measure?.('unknown');}
}
async function run(fn){
  if(busy)return;
  busy=true;$('retry').hidden=true;notice('處理中…');
  document.querySelectorAll('button').forEach(b=>b.disabled=true);
  try{await fn();}
  catch(e){
    notice(e.name==='Error'?e.message:'連線或裝置儲存失敗，請重新讀取核對，勿重複送出。',true);
    $('retry').hidden=false;
  }finally{busy=false;document.querySelectorAll('button').forEach(b=>b.disabled=false);}
}
async function refresh(msg=''){
  if(!localStorage.getItem(key)){
    $('activate').hidden=false;$('home').hidden=true;notice('');return;
  }
  const data=await api('home');
  ready=true;active=data.active;
  $('activate').hidden=true;$('home').hidden=false;
  $('today').textContent=today();$('name').textContent=data.name;
  $('state').textContent=active?'外出中 · '+active.destination:'目前在公司';
  $('out').querySelector('span').textContent=active?'確認回廠':'外出登記';
  if(active)$('trip').hidden=true;
  $('recent').hidden=!data.leaves.length;const recent=[];
  for(const row of data.leaves){
    const item=document.createElement('div');item.className='item';
    for(const text of [row.day,row.status]){
      const span=document.createElement('span');span.textContent=text;item.append(span);
    }
    recent.push(item);
  }
  $('rows').replaceChildren(...recent);
  notice(msg);
}
$('activate').onsubmit=e=>{
  e.preventDefault();run(async()=>{
    localStorage.setItem('ess-check','1');localStorage.removeItem('ess-check');
    const {device}=await api('activate',{code:$('code').value});
    localStorage.setItem(key,device);$('code').value='';
    await refresh('已記住此裝置。');
  });
};
$('out').onclick=()=>{
  $('request').hidden=true;
  if(!active){$('trip').hidden=!$('trip').hidden;return;}
  if(confirm('確認已回到公司？'))run(async()=>{await api('return',{id:active.id});await refresh('已記錄回廠。');});
};
$('trip').onsubmit=e=>{
  e.preventDefault();run(async()=>{
    const expected_at=$('eta').value?Date.parse($('eta').value+':00+08:00'):null;
    await api('start',{id:crypto.randomUUID(),destination:$('destination').value,expected_at});
    e.target.reset();$('trip').hidden=true;await refresh('已登記外出。');
  });
};
function duration(){
  $('times').hidden=$('mode').value==='day';
  const mins=id=>$(id).valueAsNumber/60000,a=mins('from'),b=mins('to');
  const n=$('times').hidden?480:b-a-Math.max(0,Math.min(780,b)-Math.max(720,a));
  $('duration').textContent=n>0&&n<=480?'共 '+Math.floor(n/60)+' 小時 '+n%60+' 分 · 午休 12–13 時不計':'請調整時段，最多 8 小時。';
  return n>0&&n<=480;
}
$('leave').onclick=()=>{
  $('trip').hidden=true;$('request').hidden=!$('request').hidden;
  if(!$('day').value)$('day').value=today();
  duration();
};
$('request').oninput=e=>{if(['mode','from','to'].includes(e.target.id))duration();};
$('request').onsubmit=e=>{
  e.preventDefault();
  if(!duration())return notice('請先核對請假時段。',true);
  run(async()=>{
    const form=Object.fromEntries(['day','type','mode','from','to','proxy','reason'].map(k=>[k,$(k).value]));
    const data=await api('leave',{id:crypto.randomUUID(),...form});
    e.target.reset();$('request').hidden=true;
    await refresh(data.reused?'已有相同申請，未重複送出。':'已送交主管審核。');
  });
};
$('refresh').onclick=$('retry').onclick=()=>run(()=>refresh());
window.addEventListener('storage',e=>{if(e.key===key||!e.key)location.reload();});
document.addEventListener('visibilitychange',()=>{if(ready&&!document.hidden)run(()=>refresh());});
if('serviceWorker' in navigator)navigator.serviceWorker.register('/sw.js').catch(()=>{});
run(()=>refresh());
