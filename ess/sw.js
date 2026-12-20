// Network only. No private data is cached.
self.addEventListener('install',()=>self.skipWaiting());
self.addEventListener('activate',e=>e.waitUntil(self.clients.claim()));
self.addEventListener('fetch',e=>{
  if(e.request.mode==='navigate')e.respondWith(fetch(e.request).catch(()=>new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><h2>員工服務未連線</h2><p>請連上網路後重新開啟，核對紀錄。</p><a href="/">重新讀取</a>',
    {headers:{'Content-Type':'text/html;charset=UTF-8','Cache-Control':'no-store'}})));
});
