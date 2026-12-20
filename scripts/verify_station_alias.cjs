// Check actual files before linking a station from ERP. A stale edge may still return HTTP 200.
const fs=require('node:fs'),assert=require('node:assert/strict');
const [dir,station,alias]=process.argv.slice(2);
const base='https://'+alias+'.lematec-erp.pages.dev/';
async function check(file){
 const url=base+file.replace(/index\.html$/,'')+'?check='+Date.now();
 const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(12000)});
 assert.equal(r.status,200);
 if(file==='sw.js'&&station!=='ess')assert.match(r.headers.get('content-security-policy')||'',/connect-src 'self'/);
 if(station==='ess'&&file==='index.html')assert.match(r.headers.get('content-security-policy')||'',/frame-ancestors 'none'/);
 assert.ok(Buffer.from(await r.arrayBuffer()).equals(fs.readFileSync(dir+'/'+file)),'Unexpected file '+file);
}
(async()=>{
 for(let attempt=1;attempt<=16;attempt++){
   try{
     const files=station==='ess'?['index.html','manifest.webmanifest','app.js','style.css','sw.js','icon-192.png','icon-512.png']:
       [station+'/index.html',station+'/manifest.webmanifest',station+'/floor.js','sw.js','pwa/install.js'];
     await Promise.all(files.map(check));
     console.log('Verified',station==='ess'?base:base+station+'/');return;
   }catch(e){
     if(attempt===16)throw e;
     console.log('Waiting for',alias,attempt,e.message);
     await new Promise(resolve=>setTimeout(resolve,4000));
   }
 }
})();
