// A public link only. Never add a login, role, employee or activation code to this URL.
function employeeServiceEntry(){
  if(!ROLE||ROLE==='ai')return '';
  return `<div style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin:0 0 12px">
    <a class="btn btn-blue btn-sm" style="min-height:42px" href="https://ess.lematec-erp.pages.dev/" target="_blank" rel="noopener noreferrer">員工服務 ↗</a>
    <button class="btn btn-ghost btn-sm" style="min-height:42px" onclick="openEmployeeEntry(false)">▦ QR Code</button>
    ${isAdminRole()?'<button class="btn btn-ghost btn-sm" style="min-height:42px" onclick="openEmployeeEntry(true)">裝置與啟用碼</button>':''}
    </div>`;
}

function openEmployeeEntry(devices){
  if(devices&&!isAdminRole())return;
  const d=document.createElement('dialog');
  d.style.cssText='width:min(420px,92vw);max-height:86dvh;background:var(--bg2,#122131);color:var(--text);border:1px solid var(--border);border-radius:18px;padding:22px;text-align:center';
  d.setAttribute('aria-label',devices?'裝置與啟用碼':'員工服務 QR Code');
  d.innerHTML='<form method="dialog"><button class="btn btn-ghost" style="float:right">關閉</button></form>'+
    (devices?`<h3>裝置與啟用碼</h3><p>本年度名冊 · 每人限一台裝置</p><select class="inp" aria-label="員工"></select>
      <p id="ess-msg" role="status" style="margin:12px 0;white-space:pre-line"></p>
      <button class="btn btn-blue" disabled id="ess-device"></button>`:
    `<h3>員工服務</h3><img src="/erp-ess-qr.svg" alt="掃碼開啟請假與外出" style="width:min(100%,296px);height:auto;display:block;margin:20px auto 6px">
    <a href="https://ess.lematec-erp.pages.dev/" target="_blank" rel="noopener noreferrer" style="color:inherit;overflow-wrap:anywhere">https://ess.lematec-erp.pages.dev/</a>
    <p style="margin:14px 0">掃碼後先加入主畫面，再從桌面開啟。<br>首次使用請輸入主管提供的個人啟用碼。</p>
    <button class="btn btn-blue" id="ess-copy">複製連結</button>`);
  document.body.append(d);
  d.onclose=()=>d.remove();
  d.showModal();
  if(!devices){
    const copy=d.querySelector('#ess-copy');
    copy.onclick=async()=>{try{await navigator.clipboard.writeText(d.querySelector('a').href);copy.textContent='已複製';}
      catch{copy.textContent='請長按上方連結複製';}};
    return;
  }
  const list=d.querySelector('select'),msg=d.querySelector('#ess-msg'),btn=d.querySelector('#ess-device');
  let people=[];
  async function api(action,staff){
    const r=await fetch(PROXY+'/api/ess/admin',{method:'POST',cache:'no-store',redirect:'error',
      headers:erpWorkerHeaders({'Content-Type':'application/json','X-WI-Session':sessionStorage.getItem('wi_admin_ticket')||''}),
      body:JSON.stringify({action,staff}),signal:AbortSignal.timeout(15000)});
    const result=await r.json();
    if(!r.ok)throw Error(result.error||'請關閉並重新核對。');
    return result;
  }
  list.onchange=()=>{
    const p=people[list.selectedIndex];
    msg.textContent=p?.bound?'已綁定':p?.waiting?'已發碼，尚未啟用':p?.eligible?'未啟用':'請核對名冊或同名員工。';
    btn.textContent=p?.bound||p?.waiting?'解除授權':'產生個人啟用碼';
    btn.disabled=!p||!p.eligible&&!p.bound&&!p.waiting;
  };
  btn.onclick=async()=>{
    const p=people[list.selectedIndex],revoke=p.bound||p.waiting;
    if(revoke&&!confirm('確定解除「'+p.name+'」的裝置及啟用碼？'))return;
    list.disabled=btn.disabled=true;msg.textContent='處理中…';
    try{
      const result=await api(revoke?'revoke':'issue',p.staff);
      p.bound=false;p.waiting=!revoke;list.onchange();
      msg.textContent=revoke?'已解除授權':p.name+' 的啟用碼（僅顯示一次）\n'+result.code+'\n24 小時內有效，請個別交付。';
    }catch(e){msg.textContent=e.message+' 請重開核對後再操作。';}
    finally{list.disabled=false;}
  };
  msg.textContent='讀取名冊中…';
  api('roster').then(r=>{
    people=r.people;
    for(const p of people)list.add(new Option(p.name+(p.eligible?'':'（待核對）'),p.staff));
    list.onchange();
  }).catch(e=>{msg.textContent=e.message;});
}
