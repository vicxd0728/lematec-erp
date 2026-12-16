const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const fixture=require('./instructions.cjs');
const erp='https://lematec-erp.pages.dev',app='https://floor.lematec-erp.pages.dev',live=process.env.CHECK_PWA_LIVE==='1';
const dir=path.join(fs.mkdtempSync(path.join(require('os').tmpdir(),'floor-')),'dist');
require('node:child_process').execFileSync(process.execPath,['scripts/build_floor_app.cjs',dir]);
(async()=>{
 const b=await chromium.launch({executablePath:process.env.QA_BROWSER_PATH,headless:true});
 try{for(const width of [390,820,1180,1366]){
  const f=await fixture();f.state.issued=true;
  const base=global.fetch;
  global.fetch=async(url,opts)=>{
    const u=new URL(url);
    if(u.searchParams.get('select')==='id,parent_material_id')return Response.json([{...f.state.headers[0],parent_material_id:f.parent.id}]);
    if(u.searchParams.get('select')==='id,bom_header_id,component_material_id,quantity')return Response.json([{...f.line,bom_header_id:f.state.headers[0].id}]);
    if(u.hostname==='api.notion.com'&&u.pathname.endsWith('/query'))return Response.json({results:[await (await base('https://api.notion.com/v1/pages/'+f.source.id)).json()],has_more:false});
    if(u.searchParams.get('source_order_notion_page_id')?.startsWith('in.'))return Response.json([{source_order_notion_page_id:f.source.id,production_quantity:100,status:'已領料',id:f.parent.id}]);
    if(u.searchParams.get('notion_page_id')?.startsWith('in.'))return Response.json([{...f.parent,notion_page_id:f.source.productId}]);
    if(u.searchParams.get('pick_list_id')?.startsWith('in.'))return Response.json([{id:f.child.id,pick_list_id:f.parent.id,required_quantity:0.85,picked_quantity:0.85}]);
    return base(url,opts);
  };
  const c=await b.newContext({viewport:{width,height:width===820?1180:820},isMobile:width<1300,hasTouch:width<1300,serviceWorkers:'block'});
  try{
   const access=[],orders=[],blocked=[];
   await c.route('**/*',async r=>{
    const q=r.request(),u=new URL(q.url()),s=u.pathname;
    if(u.hostname==='green-wave-c22f.vic-e93.workers.dev'){
      const headers={'access-control-allow-origin':erp,'access-control-allow-headers':'* ,Authorization, X-ERP-Role, Content-Type','access-control-allow-methods':'GET, POST, OPTIONS'};
      if(q.method()==='OPTIONS')return r.fulfill({status:204,headers});
      if(q.method()==='POST'&&q.postDataJSON().method==='GET')return r.fulfill({json:{id:'qa',object:'database'},headers});
      if(q.method()==='GET'&&s.startsWith('/api/workstation/')){
        if(s.endsWith('/access'))access.push(q.headers()['x-erp-role']);
        if(s.endsWith('/order'))orders.push(u.searchParams.get('id'));
        const res=await f.send(new Request(q.url(),{headers:{...q.headers(),authorization:'Bearer fixture'}}));
        return r.fulfill({body:await res.text(),status:res.status,headers:{...Object.fromEntries(res.headers),...headers}});
      }
      blocked.push(s);return r.abort();
    }
    if(![app,erp].includes(u.origin)||q.method()!=='GET')return r.abort();
    if(live)return r.continue();
    const file=u.origin===app?path.join(dir,s==='/'||s==='/workstation/'?'workstation/index.html':s.slice(1)):
      s==='/workstation/'?'erp-workstation-floor.html':s==='/'?'index.html':s.slice(1);
    if(!fs.existsSync(file)||!fs.statSync(file).isFile())return r.abort();
    const headers={};
    if(s==='/workstation/')headers['Content-Security-Policy']=u.origin===app?fs.readFileSync('pwa/floor/_headers','utf8').match(/Content-Security-Policy: (.+)/)[1]:"frame-ancestors 'self' "+app;
    return r.fulfill({path:file,headers});
   });
   const other=await c.newPage(),p=await c.newPage();p.setDefaultTimeout(7000);
   await other.goto(erp+'/workstation/');
   const url=app+'/workstation/?order='+f.source.id;
   await p.goto(url.replace(f.source.id,f.source.id.replaceAll('-',''))+'&role=vic&next=bad#bad');
   const fr=p.frameLocator('iframe'),login=fr.locator('#floor-login-link'),logout=fr.locator('#floor-logout');
   await login.waitFor();assert.equal(p.url(),url);
   assert.equal(await fr.locator('#install-station').count(),0);
   await p.locator('#install-station').click();
   assert.equal(await p.locator('#station-install-guide input').inputValue(),app+'/workstation/');
   await p.locator('[data-close]').click();
   await login.click();
   await fr.locator('#tokenInput').fill('ntn_synthetic');
   await fr.locator('#loginBtn').click();
   await logout.waitFor();
   await fr.locator('#erp-workstation').getByText(f.source.number,{exact:false}).first().waitFor();
   assert.equal(p.url(),url);assert.equal(orders.at(-1),f.source.id);
   assert.equal(await p.evaluate(()=>localStorage.getItem('lt')),null);
   assert.equal(await other.evaluate(()=>localStorage.getItem('lr')),'production');
   if(process.env.QA_SHOTS)await p.screenshot({path:path.join(process.env.QA_SHOTS,'floor-'+width+'.png')});
   await p.reload();await logout.waitFor();
   await other.locator('#floor-logout').click();await login.waitFor();
   await p.reload();await login.waitFor();
   for(const role of ['vic','manager','ai','production']){
     await other.evaluate(r=>{localStorage.setItem('lr',r);localStorage.setItem('lt','ntn_synthetic');},role);
     await p.reload();
     if(role==='production')await logout.waitFor();else await login.waitFor();
   }
   assert(access.length&&access.every(r=>r==='production'));
   await logout.click();await other.locator('#floor-login-link').waitFor();
   assert.equal(await other.evaluate(()=>localStorage.getItem('lt')),null);
   assert.deepEqual(blocked,[]);
   console.log(width,'PASS',live?'live assets':'local','synthetic login, order, reopen, role guards, logout both ways');
  }finally{await c.close();f.close();}
 }}finally{await b.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
