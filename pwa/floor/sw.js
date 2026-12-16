// v2: refresh previously installed workers with the corrected same-origin connect policy.
// No offline stock, order, login or submission cache. Never retry a business request.
self.addEventListener('install',event=>event.waitUntil(self.skipWaiting()));
self.addEventListener('activate',event=>event.waitUntil(self.clients.claim()));
self.addEventListener('fetch',event=>{
  const req=event.request;
  if(req.mode!=='navigate'||req.method!=='GET'||new URL(req.url).origin!==self.location.origin)return;
  event.respondWith(fetch(req).catch(()=>new Response(
    '<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>現場報工</title><h2>目前沒有網路連線</h2><p>請連上網路後再開啟現場報工。</p><a href="/workstation/">重新連線</a></html>',
    {status:503,headers:{'Content-Type':'text/html;charset=UTF-8','Cache-Control':'no-store'}})));
});
