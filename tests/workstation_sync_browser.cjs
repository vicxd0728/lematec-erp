const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH);
const fs=require('node:fs'),path=require('node:path'),fixture=require('./instructions.cjs');
const {randomUUID}=require('crypto'),assert=require('node:assert/strict');
process.env.QA_BUILD ||= '.';
process.env.QA_SHOTS ||= fs.mkdtempSync(path.join(require('os').tmpdir(),'workstation-sync-'));
fs.mkdirSync(process.env.QA_SHOTS,{recursive:true});
(async()=>{
 const br=await chromium.launch({...(process.env.QA_BROWSER_PATH?{executablePath:process.env.QA_BROWSER_PATH}:{channel:'chrome'}),headless:true});
 try{for(const width of [390,1366,1024,1180]){
 const f=await fixture();f.state.issued=true;
 const original=global.fetch,source=f.source,patches=[];
 const siblingId=randomUUID(),siblingProduct=randomUUID();
 const pageUrl='https://api.notion.com/v1/pages/'+source.id;
 const pageRow=async()=> (await original(pageUrl)).json();
 global.fetch=async(url,opt={})=>{
  if(url===pageUrl&&opt.method==='PATCH'){
   const data=JSON.parse(opt.body).properties;
   assert.deepEqual(Object.keys(data),['狀態']);
   patches.push(data['狀態'].select.name);source.erpStatus=patches.at(-1);
   return Response.json(await pageRow());
  }
  if(url==='https://api.notion.com/v1/pages/'+siblingId||String(url).includes('databases/')&&String(url).endsWith('/query')){
    const sibling=await pageRow();sibling.id=siblingId;sibling.properties['成品'].relation=[{id:siblingProduct}];
    sibling.properties['訂購數量'].number=300;sibling.properties['狀態'].select.name='待排程';
    if(String(url).endsWith(siblingId)){
      assert.ok(!opt.method||opt.method==='GET');
      return Response.json(sibling);
    }
    return Response.json({results:[await pageRow(),sibling],has_more:false});
  }
  if(String(url).includes('/rest/v1/pick_lists?')&&String(url).includes('source_order_notion_page_id=in.'))return Response.json([{source_order_notion_page_id:source.id,production_quantity:100,status:'已領料',id:f.parent.id}]);
  if(new URL(url).pathname==='/rest/v1/erp_supply_jobs'){
    assert.equal(opt.method||'GET','GET');return Response.json([]);
  }
  const query=new URL(url).searchParams;
  if(query.get('source_order_notion_page_id')==='eq.'+siblingId)return Response.json([]);
  if(query.get('notion_page_id')==='eq.'+siblingProduct)return Response.json([{...f.parent,sku:'QA-OTHER',notion_page_id:siblingProduct}]);
  if(query.get('select')==='id,parent_material_id')return Response.json([{...f.state.headers[0],parent_material_id:f.parent.id}]);
  if(query.get('select')==='id,bom_header_id,component_material_id,quantity')return Response.json([{...f.line,bom_header_id:f.state.headers[0].id}]);
  if(query.get('notion_page_id')?.startsWith('in.'))return Response.json([{...f.parent,notion_page_id:source.productId},{sku:'QA-OTHER',notion_page_id:siblingProduct,id:randomUUID()}]);
  if(query.get('pick_list_id')?.startsWith('in.'))return Response.json([{id:f.child.id,pick_list_id:f.parent.id,required_quantity:0.85,picked_quantity:0.85}]);
  return original(url,opt);
 };
 const tablet=width===1024||width===1180,height=tablet?(width===1024?768:820):width<500?844:930;
 const ctx=await br.newContext({viewport:{width,height},isMobile:width!==1366,hasTouch:width!==1366,serviceWorkers:'block'});
 const p=await ctx.newPage();p.setDefaultTimeout(5000);const errors=[];p.on('pageerror',e=>errors.push(e.message));
 await p.addInitScript(()=>{if(!localStorage.getItem('lr'))localStorage.setItem('lr','production');localStorage.setItem('lt','fixture');
 const interval=window.setInterval;window.ticks=[];
 window.setInterval=(fn,delay,...args)=>{if(delay===20000)window.ticks.push(fn);return interval(fn,delay,...args)};});
 let last,reqs=0,lost=false,delivery;
 const handoffLog=[];
 await ctx.route('**/*',async route=>{
  const r=route.request(),u=new URL(r.url()),s=u.pathname;
  if(u.host==='erp.invalid'&&s==='/')return route.fulfill({path:path.join(process.env.QA_BUILD,'index.html')});
  if(u.host==='erp.invalid'&&(s==='/workstation/'||/^\/erp-[a-z-]+\.js$/.test(s)))return route.fulfill({path:path.join(process.env.QA_BUILD,s==='/workstation/'?'erp-workstation-floor.html':s.slice(1))});
  if(s.startsWith('/api/workstation/')||s==='/api/orders/readiness'){
   const res=await f.send(new Request(r.url(),{method:r.method(),headers:r.headers(),body:r.postData()??undefined}));
   let body=await res.text();
   if(res.ok&&s.endsWith('/orders')&&u.searchParams.get('view')==='floor'){
     const data=JSON.parse(body),sibling=data.orders.find(o=>o.id===siblingId);
     if(sibling){
       sibling.materialCheck={state:'partial',lines:[],stockConflict:[{code:'QA-07',count:2,own:100,total:200,available:60,gap:140}]};
       sibling.progress={quantity:40};
       sibling.planned=100;
       sibling.reporting={qc:2,slots:{am:{due:3,confirmed:1},pm:{due:3,confirmed:1}}};
       body=JSON.stringify(data);
     }
   }
   if(!res.ok)console.log('not ok',s,res.status,body.slice(0,120));
   if(s.endsWith('/events')){
     last=JSON.parse(body);
     const cmd=JSON.parse(r.postData());
     if(cmd.type==='handoff'){
       handoffLog.push(cmd.requestId);
       if(!lost){delivery=last;lost=true;return route.abort();}
     }
   }
   if(s.endsWith('/order'))reqs++;
   return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body});
  }
  return route.abort()
 });
 const snap=async label=>p.screenshot({path:path.join(process.env.QA_SHOTS,width+'-'+label+'.png')});
 const button=name=>p.getByRole('button',{name,exact:true});
 const pos=async selector=>console.log(width,selector,'y',await button(selector).first().evaluate(el=>Math.round(el.getBoundingClientRect().top+scrollY)),'visible controls',await p.locator('button:visible,input:visible,summary:visible,select:visible').count());
 try{
 const erp=await ctx.newPage();erp.setDefaultTimeout(6500);
 await erp.goto('https://erp.invalid/');
 await erp.evaluate(({source,siblingId,siblingProduct})=>{
   // Seed the same saved login before opening the second tab, avoiding a real role-change reload.
   localStorage.setItem('lr','production');localStorage.setItem('lt','fixture');
   TOKEN='fixture';ROLE='vic';CURRENT_TAB='orders';
   document.querySelector('#loginScreen').style.display='none';
   document.querySelector('#app').style.display='block';
   const original={id:source.id,no:source.number,qty:100,status:'待排程',productId:source.productId,orderType:'半成品'};
   orders=[original,{...original,id:siblingId,qty:300,productId:siblingProduct}];
   orderTimelineNotion=async()=>({object:'page',properties:{'訂單號':{title:[{plain_text:source.number}]},
     '狀態':{select:{name:original.status}},'訂購數量':{number:original.qty}}});
   orderTimelineQuery=async()=>[];
   // Only the production report uses the real worker with the isolated order fixture.
   const fetchLocal=window.fetch;
   window.fetch=(url,options)=>/\/api\/(picking|stock-log)\//.test(url)?Promise.resolve(Response.json({rows:[]})):fetchLocal(url,options);
   window.checkList=async()=>{
     await loadOrderReadiness();
     return orders.map(o=>o.status);
   };
 },{source,siblingId,siblingProduct});
 await p.goto('https://erp.invalid/workstation/');
 await p.locator('.ws-row').first().waitFor();
 assert.equal(await p.locator('.ws-row').count(),2);
 await p.locator('.ws-row').getByText(/合計缺 140/).first().waitFor();
 await erp.evaluate(()=>{ROLE='production';CURRENT_TAB='schedule';progressCenterView='workstation';renderTab('schedule')});
 await erp.locator('.erp-floor-card').first().waitFor();
 const ids=page=>page.locator('[data-order-id].ws-row,[data-order-id].erp-floor-card').evaluateAll(rows=>rows.map(r=>r.dataset.orderId));
 const selectedQueue=page=>page.locator('[data-queue][aria-pressed=true]').getAttribute('data-queue');
 assert.equal(await selectedQueue(erp),'production');
 assert.equal(await selectedQueue(p),'production');
 await p.getByRole('button',{name:'正常版',exact:true}).click();
 for(const key of ['production','today','issue','arrange','all','production']){
   for(const page of [erp,p])await page.locator('[data-queue="'+key+'"]').click();
   assert.deepEqual(await ids(erp),await ids(p),key);
   if(key==='production')assert.equal((await ids(erp)).length,2);
 }
 await erp.evaluate(()=>{ROLE='vic';CURRENT_TAB='orders';document.getElementById('mainContent').replaceChildren()});
 console.log(width,'PASS all five queue IDs');
 const siblingRow=p.locator('.ws-row').filter({hasText:'QA-OTHER'});
 assert.match(await siblingRow.innerText(),/抽檢異常 2 筆待處置/);
 assert.match(await siblingRow.innerText(),/(上午|下午)已回報 1／3 批 · 未報 2 批/);
 assert.equal(await siblingRow.locator('progress').evaluate(el=>el.position),0.4);
 const toggle=p.locator('#hud-mode');
 assert.equal(await toggle.getAttribute('aria-pressed'),'false');
 await toggle.click();assert.equal(await toggle.getAttribute('aria-pressed'),'true');
 await snap('board');
 const search=p.getByPlaceholder('搜尋單號、料號或產線');await search.fill('QA-FLT');await p.waitForTimeout(300);
 assert.equal(await p.locator('.ws-row').count(),1);
 assert.match(await p.locator('.ws-row').innerText(),/QA-FLT/);
 await p.locator('.ws-row button').first().click();
 await button('開始生產').waitFor();await p.waitForTimeout(350);await pos('開始生產');await snap('detail');
 const line=p.locator('input[name=productionLine][value=line3]'),crew=p.getByLabel('本次工作人數');
 if(tablet){
   const rail=p.locator('.ws-rail'),current=rail.locator('[aria-current=true]');
   const switchTo=async(sku,id)=>{
     await rail.locator('.ws-rail-item').filter({hasText:sku}).tap();
     await current.filter({hasText:sku}).waitFor();
     await p.locator('.ws-detail').filter({hasText:sku}).waitFor();
     if(id===source.id)await button('開始生產').waitFor();
     assert.equal(new URL(p.url()).searchParams.get('order'),id);
   };
   await switchTo('QA-OTHER',siblingId);await switchTo('QA-FLT',source.id);
   await rail.locator('input').fill('QA-OTHER');assert.equal(await rail.locator('.ws-rail-item').count(),1);
 }
 await line.check();await crew.fill('3');
 await toggle.click();await toggle.click();
 assert.ok(await line.isChecked());assert.equal(await crew.inputValue(),'3');
 if(tablet){
   const rail=p.locator('.ws-rail');
   p.once('dialog',d=>d.dismiss());await rail.locator('.ws-rail-item').tap();
   for(const size of [{width:height,height:width},{width,height}]){
     await p.setViewportSize(size);await p.evaluate(()=>window.ticks.forEach(fn=>fn()));await p.waitForTimeout(250);
     assert.equal(await rail.isVisible(),size.width>size.height);
     assert.equal(await rail.locator('input').inputValue(),'QA-OTHER');
     assert.equal(new URL(p.url()).searchParams.get('order'),source.id);
     assert.ok(await line.isChecked());assert.equal(await crew.inputValue(),'3');
   }
   await rail.locator('input').fill('');
 }
 await button('開始生產').click();
 await button('停止計時').waitFor();await p.waitForTimeout(250);await pos('停止計時');await snap('active');
 // A background request can start before the first keystroke, then resolve after it.
 await p.locator('.ws-during>summary').click();
 const qtyInput=button('停止計時').locator('..').locator('input[type=number]');
 await p.evaluate(()=>document.activeElement?.blur());
 let release,notify;
 const started=new Promise(resolve=>{notify=resolve}),gate=new Promise(resolve=>{release=resolve});
 const pattern='**/api/workstation/order?**';
 const missing=async route=>{notify();await gate;await route.fulfill({status:404,json:{error:'此單已離開現場清單。'}})};
 await p.route(pattern,missing);
 await p.evaluate(()=>window.ticks.forEach(fn=>fn()));
 await Promise.race([started,new Promise((_,reject)=>setTimeout(()=>reject(Error('no background read')),4000))]);
 await qtyInput.fill('7');release();
 await button('重新核對原單').waitFor();
 assert.equal(await qtyInput.inputValue(),'7');assert.ok(await button('停止計時').isDisabled());
 await snap('held');
 await button('重新核對原單').click();
 await p.getByText(/原單仍無法確認/).waitFor();
 assert.ok(await qtyInput.isDisabled());
 await p.unroute(pattern,missing);
 await button('重新核對原單').click();
 await p.getByText(/已核對相同原單/).waitFor();
 assert.equal(await qtyInput.inputValue(),'7');assert.ok(await button('停止計時').isEnabled());
 await qtyInput.fill('');await qtyInput.blur();
 console.log(width,'PASS held 404 draft 7, locked, recheck, restore without submission');
 assert.equal(await p.locator('form:visible input[type=number]:visible').count(),1);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
 assert.ok(await button('停止計時').evaluate(b=>b.getBoundingClientRect().bottom<=innerHeight));
 assert.ok(await button('停止計時').evaluate(b=>{
   const r=b.getBoundingClientRect();
   return b.contains(document.elementFromPoint(r.left+r.width/2,r.bottom-3));
 }),'fixed dock covers the stop action');
 console.log('start',source.erpStatus,patches);
 const plan='/api/workstation/orders?planning=1',progress='/api/workstation/order-summary?id='+source.id;
 const readERP=async (label,n)=>{const [d,s]=await Promise.all([f.call(plan),f.call(progress)]);const row=d.orders.find(o=>o.id===source.id),other=d.orders.find(o=>o.id===siblingId);
 assert.equal(other.sku,'QA-OTHER');assert.equal(other.progress,null);assert.equal(other.erpStatus,'待排程');
 assert.equal(row.sku,'QA-FLT');assert.equal(row.erpStatus,source.erpStatus);
 assert.equal(row.progress.quantity,n);assert.equal(s.total.quantity,n);assert.equal(s.orderId,source.id);
 if(tablet&&row.erpStatus==='生產中'){
   await p.locator('.ws-rail [aria-current=true]').filter({hasText:'生產中 · '+n+' / 100 件'}).waitFor();
 }
 console.log(label,row.erpStatus,n)};
 await readERP('ERP after start',0);
 assert.deepEqual(await erp.evaluate(()=>window.checkList()),['生產中','待排程']);
 await erp.evaluate(id=>openOrderTimeline(id),source.id);
 const tally=erp.locator('[data-timeline-production]');
 await tally.getByText('累計完成 0／100 件').waitFor();
 const stop=async n=>{await p.locator('.ws-during>summary').click();await button('停止計時').locator('..').locator('input[type=number]').fill(String(n));await button('停止計時').click();await p.waitForTimeout(500)};
 if(!await qtyInput.isVisible())await p.locator('.ws-during>summary').click();
 await button('中途回報（繼續計時）').locator('..').locator('input[type=number]').fill('20');await button('中途回報（繼續計時）').click();await p.waitForTimeout(440);await readERP('ERP reported 20',20);
 await tally.getByText('累計完成 20／100 件').waitFor();
 assert.equal(await p.locator('.hud-progress').evaluate(el=>el.position),0.2);
 await snap('reported');
 await button('停止計時').click();
 const post=p.locator('.ws-stopped-report');
 await post.getByLabel('本次新增件數').fill('20');
 await post.getByLabel('本批累計進度 %').fill('50');
 await post.getByLabel('本批累計進度 %').blur();
 await post.scrollIntoViewIfNeeded();
 await snap('stopped');
 await button('儲存回報').click();
 await button('開始生產').waitFor();
 await readERP('ERP after 40',40);
 await p.bringToFront();
 await button('開始生產').click();await button('停止計時').waitFor();
 await stop(60);await readERP('ERP after 100',100);await snap('complete');
 await tally.getByText('累計完成 100／100 件').waitFor();
 await erp.evaluate(()=>closeModal());
 await erp.close();
 console.log('final',last?.batches?.[0].status,await p.getByText('本批已完工',{exact:false}).count());
 const b=last.batches[0],handoff={orderId:source.id,requestId:randomUUID(),workUnitId:b.job.workUnitId,type:'handoff',finishEventId:b.finishEventId,quantityDelta:0,expectedVersion:b.version,occurredAt:new Date().toISOString(),reason:'QA'};
 assert.equal(last.batches[0].status,'done');assert.equal(source.erpStatus,'生產中');
 await f.call('/api/workstation/events?view=floor','production',handoff,403);
 await p.evaluate(()=>localStorage.setItem('lr','manager'));await p.reload();
 assert.equal(await toggle.getAttribute('aria-pressed'),'true');
 await button('確認送檢').click();
 await button('續接原回執').click();
 await p.getByText(/原單已轉待檢驗/).first().waitFor();
 assert.equal(delivery.transferState,'sent');assert.equal(last.duplicate,true);
 assert.equal(handoffLog.length,2);assert.equal(handoffLog[0],handoffLog[1]);
 assert.deepEqual(patches,['生產中','待檢驗']);
 await readERP('ERP after handoff',100);
 if(tablet){
   await p.locator('.ws-rail-item').filter({hasText:'QA-OTHER'}).waitFor();
   assert.equal(await p.locator('.ws-rail-item').count(),1);
 }
 await snap('handoff');
 source.erpStatus='待出貨';
 const count=reqs;
 await p.evaluate(()=>window.ticks.forEach(fn=>fn()));await p.waitForTimeout(550);
 assert.ok(reqs>count);assert.match(await p.locator('body').innerText(),/ERP 待出貨/);
 assert.deepEqual(errors,[]);
 console.log(width,'PASS same number, SKU, quantity, permissions, receipt loss, retry, reverse refresh');
 }catch(e){console.log('ERR',String(e).slice(0,400),(await p.locator('body').innerText()).slice(-510),f.state.invalid.slice(0,4));throw e}
 finally{await ctx.close();f.close()}
 }}finally{await br.close()}
})()
