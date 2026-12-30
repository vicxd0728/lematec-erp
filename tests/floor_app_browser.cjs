const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const fixture=require('./instructions.cjs');
const erp='https://lematec-erp.pages.dev',app='https://floor.lematec-erp.pages.dev',live=process.env.CHECK_PWA_LIVE==='1';
const dir=path.join(fs.mkdtempSync(path.join(require('os').tmpdir(),'floor-')),'dist');
require('node:child_process').execFileSync(process.execPath,['scripts/build_floor_app.cjs',dir]);
(async()=>{
 const b=await chromium.launch({executablePath:process.env.QA_BROWSER_PATH,headless:true});
 try{for(const width of [390,820,1180,1366]){
  const f=await fixture();f.state.issued=true;f.source.erpStatus='生產中';
  const base=global.fetch;
  global.fetch=async(url,opts)=>{
    const u=new URL(url);
    if(u.pathname==='/rest/v1/erp_supply_jobs'&&(opts?.method||'GET')==='GET'&&u.searchParams.get('organization_id')==='eq.'+f.env.SUPABASE_ORGANIZATION_ID){
      return Response.json([{id:f.parent.id,material_sku:'QA-07',work_number:'QA-SC',related_order:f.source.id,
        current_step:0,status:'加工中',steps:[{type:'沖壓'}],events:[]}]);
    }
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
   const access=[],orders=[],blocked=[],events=[];
   await c.route('**/*',async r=>{
    const q=r.request(),u=new URL(q.url()),s=u.pathname;
    if(u.hostname==='green-wave-c22f.vic-e93.workers.dev'){
      const headers={'access-control-allow-origin':erp,'access-control-allow-headers':'* ,Authorization, X-ERP-Role, Content-Type','access-control-allow-methods':'GET, POST, OPTIONS'};
      if(q.method()==='OPTIONS')return r.fulfill({status:204,headers});
      if(q.method()==='POST'&&q.postDataJSON().method==='GET')return r.fulfill({json:{id:'qa',object:'database'},headers});
      if(q.method()==='POST'&&s==='/api/workstation/events'){
        // Exercise the deployed UI with the isolated Worker fixture only.
        const cmd=q.postDataJSON();
        events.push(cmd);
        const res=await f.send(new Request(q.url(),{method:'POST',body:q.postData(),headers:{...q.headers(),authorization:'Bearer fixture'}}));
        return r.fulfill({body:await res.text(),status:res.status,headers:{...Object.fromEntries(res.headers),...headers}});
      }
      if(q.method()==='GET'&&s.startsWith('/api/workstation/')){
        if(s.endsWith('/access'))access.push(q.headers()['x-erp-role']);
        if(s.endsWith('/order'))orders.push(u.searchParams.get('id'));
        const res=await f.send(new Request(q.url(),{headers:{...q.headers(),authorization:'Bearer fixture'}}));
        return r.fulfill({body:await res.text(),status:res.status,headers:{...Object.fromEntries(res.headers),...headers}});
      }
      blocked.push(s);return r.abort();
    }
    if(![app,erp].includes(u.origin)||q.method()!=='GET'||s.startsWith('/api/'))return r.abort();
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
   await fr.locator('#erp-workstation').getByText('QA-07 · 加工中',{exact:false}).first().waitFor();
   assert.equal(p.url(),url);assert.equal(orders.at(-1),f.source.id);
   assert.equal(await p.evaluate(()=>localStorage.getItem('lt')),null);
   assert.equal(await other.evaluate(()=>localStorage.getItem('lr')),'production');
   if(process.env.QA_SHOTS)await p.screenshot({path:path.join(process.env.QA_SHOTS,'floor-'+width+'.png')});
   const btn=name=>fr.getByRole('button',{name,exact:true});
   const tap=async node=>width<1300?node.tap():node.click();
   const big=async node=>{
     await node.waitFor();
     const size=await node.boundingBox();
     assert.ok(size.height>=64&&size.width>=64,JSON.stringify(size));
   };
   const title=fr.locator('.ws-order-title');
   await title.waitFor();
   assert.equal(await fr.locator('[data-floor-version]').innerText(),'V.25');
   assert.equal(await btn('簡易版').getAttribute('aria-pressed'),'true');
   assert.ok((await title.innerText()).includes(f.source.number));
   assert.ok((await title.innerText()).includes(f.parent.sku));
   const crew=fr.getByLabel('本次工作人數',{exact:true});
   await big(crew);await big(btn('增加一人'));await big(btn('開始生產'));
   await tap(fr.locator('input[value=line1]'));
   await crew.fill('2');await tap(btn('增加一人'));
   if([820,1180].includes(width))await p.setViewportSize({width:width===820?1180:820,height:width});
   assert.equal(await crew.inputValue(),'3');
   await tap(btn('開始生產'));await big(btn('停止計時'));
   const clock=fr.locator('.ws-clock');
   for(const label of ['今日組裝','本批累計'])assert.ok(await clock.getByText(label,{exact:true}).isVisible());
   assert.equal(await clock.getByText('累計暫停',{exact:true}).isVisible(),false);
   await big(btn('現場減少一人'));await big(btn('現場增加一人'));
   for(const [name,n] of [['現場減少一人',2],['現場增加一人',3]]){
     await tap(btn(name));await fr.locator('.ws-live-crew strong').filter({hasText:n+' 人'}).waitFor();
   }
   await tap(btn('正常版'));await fr.locator('.ws-during').waitFor();
   assert.ok(await clock.getByText('累計暫停',{exact:true}).isVisible());
   await tap(btn('簡易版'));await fr.locator('.ws-during').waitFor({state:'hidden'});
   if(process.env.QA_SHOTS)await p.screenshot({path:path.join(process.env.QA_SHOTS,'running-'+width+'.png')});
   assert.equal(await fr.locator('.ws-during').evaluate(el=>el.open),false);
   await tap(btn('停止計時'));await big(btn('儲存回報'));
   await btn('儲存回報').evaluate(el=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   assert.ok(await btn('儲存回報').evaluate(el=>{
     const rect=el.getBoundingClientRect();
     return el.contains(document.elementFromPoint(rect.left+rect.width/2,rect.bottom-3));
   }),'Save is below the screen or covered by the dock after stopping');
   const post=fr.locator('.ws-stopped-report');
   await post.getByLabel('本次新增件數').fill('7');
   await post.getByLabel('本批累計進度 %').fill('35');
   if([820,1180].includes(width))await p.setViewportSize({width,height:width===820?1180:820});
   assert.equal(await post.getByLabel('本次新增件數').inputValue(),'7');
   assert.equal(await post.getByLabel('本批累計進度 %').inputValue(),'35');
   if(process.env.QA_SHOTS)await p.screenshot({path:path.join(process.env.QA_SHOTS,'report-'+width+'.png')});
   assert.ok(await post.evaluate(el=>el.ownerDocument.documentElement.scrollWidth<=el.ownerDocument.documentElement.clientWidth+1));
   await tap(btn('儲存回報'));
   await fr.getByText('已回報，計時已停止',{exact:true}).waitFor();
   await p.reload();await logout.waitFor();
   await fr.getByText(/本批估計 35% · 實報 7 件/).waitFor();
   assert.deepEqual(events.map(e=>e.type),['start','crew_change','crew_change','end_session','report']);
   assert.deepEqual(events.slice(0,3).map(e=>e.crewSize),[3,2,3]);
   await fr.locator('.ws-latest').getByText(/最近工作紀錄.*7 件/).waitFor();
   assert.equal(events[0].crewSize,3);
   assert.ok(events.every(e=>e.orderId===f.source.id));
   await tap(fr.getByRole('button',{name:/^(返回清單|全部清單)$/}));await btn('最近工作紀錄 · '+f.source.number+' · '+f.parent.sku).waitFor();
   await fr.locator('.ws-row button').first().click();
   await crew.fill('1');await tap(btn('開始生產'));
   p.once('dialog',d=>d.accept());
   await tap(btn('現場減少一人'));await btn('開始生產').waitFor();
   assert.equal(events.at(-1).type,'pause');
   await crew.fill('2');await tap(btn('開始生產'));await big(btn('停止計時'));
   await p.goto(app+'/workstation/');await big(btn('停止計時'));
   assert.equal(orders.at(-1),f.source.id);
   assert.equal(events.filter(e=>e.type==='start').length,1);
   console.log(width,'PASS 64px controls, 3 staff, start, stop, reload 7 pcs and 35%');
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
