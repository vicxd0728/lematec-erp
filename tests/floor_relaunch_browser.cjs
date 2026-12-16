// Check the installed app's second navigation with the real service worker and its response CSP.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const dir=path.join(fs.mkdtempSync(path.join(require('os').tmpdir(),'floor-sw-')),'dist');
require('node:child_process').execFileSync(process.execPath,['scripts/build_floor_app.cjs',dir]);
const policy=fs.readFileSync(path.join(dir,'_headers'),'utf8').match(/Content-Security-Policy: (.+)/)[1];
const server=require('node:http').createServer((req,res)=>{
 const s=new URL(req.url,'http://localhost').pathname;
 const file=path.join(dir,s==='/workstation/'?'workstation/index.html':s.slice(1));
 if(!file.startsWith(dir+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404);res.end();return;}
 res.writeHead(200,{'Content-Security-Policy':policy,'Cache-Control':'no-store','Content-Type':{'.html':'text/html; charset=utf-8','.webmanifest':'application/manifest+json','.js':'application/javascript','.css':'text/css','.png':'image/png'}[path.extname(file)]||'text/plain'});
 res.end(fs.readFileSync(file));
});
(async()=>{
 let b;
 try{
   await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
   const live=process.env.CHECK_PWA_LIVE==='1',origin=live?'https://floor.lematec-erp.pages.dev':'http://127.0.0.1:'+server.address().port;
   const erp='https://lematec-erp.pages.dev';
   b=await chromium.launchPersistentContext('',{executablePath:process.env.QA_BROWSER_PATH,headless:true,isMobile:true,hasTouch:true,viewport:{width:820,height:1180}});
   await b.route('**/*',r=>{
     const q=r.request(),u=new URL(q.url());
     if(q.method()!=='GET')return r.abort();
     if(!live&&u.origin===erp&&u.pathname==='/workstation/')return r.fulfill({contentType:'text/html',body:'<a id="floor-login-link">QA</a>'});
     return u.origin===origin||live&&u.origin===erp?r.continue():r.abort();
   });
   const p=await b.newPage();p.setDefaultTimeout(12000);
   const c=await b.newCDPSession(p),url=origin+'/workstation/';
   await p.goto(url);
   const ready=p.frameLocator('iframe').locator('#floor-login-link');
   await ready.waitFor();
   await p.waitForFunction(async()=>!!(await navigator.serviceWorker.getRegistration())?.active);
   assert.equal((await c.send('Page.getAppManifest')).url,url+'manifest.webmanifest');
   assert.deepEqual((await c.send('Page.getInstallabilityErrors')).installabilityErrors,[]);
   const reload=async status=>{
     const res=await p.reload();
     assert.equal(res.status(),status);assert(res.fromServiceWorker());assert.equal(p.url(),url);
   };
   await reload(200);await ready.waitFor();
   // Headless Chrome does not emulate Android display-mode. Verify the rule, not an OS installation.
   assert(await p.evaluate(()=>[...document.styleSheets].some(s=>[...s.cssRules].some(r=>r.conditionText?.includes('display-mode: standalone')&&r.cssText.includes('display: none')))));
   await b.setOffline(true);await reload(503);
   await p.getByText('目前沒有網路連線').waitFor();
   await b.setOffline(false);await p.getByRole('link',{name:'重新連線'}).click();
   await ready.waitFor();assert.equal(p.url(),url);
   console.log('PASS install manifest, controlled relaunch, offline notice and recovery',origin);
 }finally{if(b)await b.close();server.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
