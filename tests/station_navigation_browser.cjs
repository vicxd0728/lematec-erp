const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core'),scenario=require('./mes_projection.cjs'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const live=process.env.CHECK_PWA_LIVE==='1';
const entries={workstation:'erp-workstation-floor.html',manager:'preview/manager/index.html',mes:'mes/index.html'};
const builds=live?null:fs.mkdtempSync(path.join(require('node:os').tmpdir(),'erp-nav-'));
(async()=>{
if(!live)for(const k of Object.keys(entries))require('node:child_process').execFileSync(process.execPath,['scripts/build_floor_app.cjs',path.join(builds,k),k]);
const b=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
const erp='https://lematec-erp.pages.dev',mgr='https://manager.lematec-erp.pages.dev',mes='https://mes.lematec-erp.pages.dev',floor='https://floor.lematec-erp.pages.dev';
const f=await scenario(),id=f.source.id;
try{
for(const [w,mode] of [[1366,'app'],[390,'app'],[820,'app'],[820,'embedded'],[820,'direct']]){
const c=await b.newContext({viewport:{width:w,height:w===820?1180:841},hasTouch:w<1200,isMobile:w<1200,serviceWorkers:'block'}),p=await c.newPage();p.setDefaultTimeout(18000);
const error=[],reads=[],writes=[];
await c.route('**/*',async r=>{
 const q=r.request(),u=new URL(q.url()),s=u.pathname;
 if(q.method()==='GET'&&[mgr,mes,floor,erp].includes(u.origin)&&!s.startsWith('/api/')){
   if(live)return r.continue();
   if(u.origin!==erp){
     const key=u.origin===floor?'workstation':u.hostname.split('.')[0];
     const file=path.join(builds,key,s.slice(1)+(s.endsWith('/')?'index.html':''));
     return fs.existsSync(file)?r.fulfill({path:file}):r.abort();
   }
   if(s==='/')return r.fulfill({path:'index.html'});
   if(s==='/manager/')return r.fulfill({contentType:'text/html',body:fs.readFileSync(entries.manager,'utf8').replace('data-manager-runtime="local"','data-manager-runtime="erp"')});
   const key=s.split('/')[1],file=(s==='/'+key+'/'&&entries[key])||s.slice(1).replace(/^manager\//,'preview/manager/');
   return file&&fs.existsSync(file)&&fs.statSync(file).isFile()?r.fulfill({path:file}):r.abort();
 }
 const headers={'access-control-allow-origin':erp,'access-control-allow-headers':'*,Authorization,X-ERP-Role,Content-Type','access-control-allow-methods':'GET,OPTIONS'};
 if(q.method()==='OPTIONS')return r.fulfill({status:204,headers});
 if(q.method()!=='GET')writes.push(s);
 if(q.method()==='GET'&&/^\/api\/(workstation\/(mes|orders|access|order)|manager\/(today|tasks|cases))$/.test(s)){
   const res=await f.send(new Request(u.href,{headers:q.headers()}));
   reads.push([s,res.status]);return r.fulfill({status:res.status,headers,body:await res.text()});
 }
 return r.fulfill({headers,status:503,json:{}});
});
p.on('pageerror',e=>error.push(e.message));
try{
 await p.goto(erp+'/workstation/');
 await p.evaluate(()=>{localStorage.setItem('lt','fixture');localStorage.setItem('lr','manager');sessionStorage.setItem('lematec_admin_pin_verified_manager','1')});
 if(mode==='embedded'){
  await p.goto(erp+'/?manager=1');
  await p.evaluate(()=>{TOKEN='fixture';ROLE='manager';CURRENT_TAB='schedule';progressCenterView='managerWork';document.querySelector('#loginScreen').style.display='none';document.querySelector('#app').style.display='block';document.querySelector('#mainContent').innerHTML=renderProgressCenter()});
 }else await p.goto(mode==='direct'?erp+'/manager/':mgr+'/manager/');
 const fr=mode==='direct'?p:p.frameLocator(mode==='embedded'?'#erp-manager-workspace':'iframe');
 const toMes=fr.locator('a[href*="/mes/"][href*="'+id+'"]').first();
 await toMes.waitFor({state:'attached'});
 const checkLink=async(a,url)=>{
   assert.equal(await a.getAttribute('href'),url);
   assert.equal(await a.getAttribute('target'),'_top');
   if(w===1366){
     const [tab]=await Promise.all([c.waitForEvent('page',{timeout:10000}),a.click({button:'middle'})]);
     await tab.waitForLoadState('domcontentloaded');
     const opened=new URL(tab.url()),expected=new URL(url);
     assert.equal(opened.origin+opened.pathname,expected.origin+expected.pathname);
     assert.deepEqual(Object.fromEntries(opened.searchParams),Object.fromEntries(expected.searchParams));
     await tab.close();
   }
 };
 await checkLink(toMes,mes+'/mes/?view=plan&order='+id);
 assert.equal(await toMes.locator('..').getByRole('link',{name:'工時與報工'}).getAttribute('href'),floor+'/workstation/?order='+id);
 if(w<1200)await toMes.tap({timeout:6000});else await toMes.click();
 await p.waitForURL(mes+'/mes/**');
 const inner=p.frameLocator('iframe');
 const take=inner.locator('#detail a[href*="/workstation/"][href*="'+id+'"]').first();
 await take.waitFor({state:'attached'});
 assert.equal(new URL(p.url()).searchParams.get('order'),id);
 assert.equal(new URL(p.url()).searchParams.get('view'),'plan');
 assert.equal(await inner.locator('#shortcuts a[href*="/manager/"]').getAttribute('href'),mgr+'/manager/');
 await checkLink(take,floor+'/workstation/?order='+id);
 if(w<1200)await take.tap();else await take.click();
 await p.waitForURL(floor+'/workstation/**');
 await inner.locator('#erp-workstation').getByText('SFG-QA-001',{exact:false}).first().waitFor();
 assert.equal(new URL(p.url()).searchParams.get('order'),id);
 assert.deepEqual(writes,[]);
 console.log(live?'deployed':'candidate',w,mode,'manager -> MES -> floor SFG-QA-001 OK');
}catch(e){process.exitCode=1;console.log('ERR',e.message.slice(0,450),p.url(),error.slice(0,3),reads.slice(-4));for(const frame of p.frames())console.log(frame.url(),(await frame.locator('body').innerText({timeout:1000}).catch(()=>'-')).slice(0,280))}
await c.close();
}
}finally{await b.close();f.close();if(builds)fs.rmSync(builds,{recursive:true,force:true})}
})().catch(e=>{console.error(e);process.exitCode=1})
