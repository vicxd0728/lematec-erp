// Isolated browser acceptance; no production network or business writes.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const {spawn}=require('node:child_process'),path=require('node:path'),os=require('node:os');
(async()=>{
 const server=spawn(process.execPath,['preview/manager/pilot.mjs'],{cwd:process.cwd(),env:{...process.env,ERP_MANAGER_PILOT_PORT:'0',ERP_MANAGER_PILOT_DB:path.join(os.tmpdir(),'qa-multi-'+Date.now()+'.sqlite')}});
 const url=await new Promise((resolve,reject)=>{server.stdout.on('data',data=>{const m=String(data).match(/http:\/\/127\.0\.0\.1:\d+\/manager\//);if(m)resolve(m[0]);});server.on('exit',reject);});
 const origin=new URL(url).origin,base=await(await fetch(origin+'/api/manager/today',{headers:{'X-ERP-Pilot-Role':'vic'}})).json();
 const orders=base.orders.slice(0,2);if(orders.length!==2)throw Error('synthetic orders absent');
 const browser=await chromium.launch({headless:true,args:['--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows'],...(process.env.QA_BROWSER_PATH?{executablePath:process.env.QA_BROWSER_PATH}:{})});
 try{for(const width of [1440,390,1024,820,1180,320]){
  const height=({1024:768,820:1180,1180:820})[width]||900,touch=width!==1440;
  const page=await browser.newPage({viewport:{width,height},isMobile:touch,hasTouch:touch});let writes=0,lost=false,unlinkOperation=null;
  page.setDefaultTimeout(8000);
  const shot=async name=>{if(process.env.QA_SHOTS)await page.screenshot({path:path.join(process.env.QA_SHOTS,width+'-manager-'+name+'.png')});};
  const tap=async item=>touch?item.tap():item.click();
  let job={id:'00000000-0000-4000-8000-000000000900',material_sku:'QA-PART',status:'加工中',work_number:'QA-JOB',quantity:50,steps:[{type:'加工',supplier:'QA 廠'}],current_step:0,due_date:'2026-12-31',version:1,events:[]};
  let needs=[12,15];
  await page.addInitScript(()=>{localStorage.setItem('lt','test');localStorage.setItem('lr','vic');sessionStorage.setItem('lematec_admin_pin_verified_vic','1');});
  await page.route('**/manager/',async r=>{const response=await r.fetch();await r.fulfill({status:200,contentType:'text/html',body:(await response.text()).replace('data-manager-runtime="local"','data-manager-runtime="erp"')});});
  await page.route('https://green-wave-c22f.vic-e93.workers.dev/**',async r=>{
   const u=new URL(r.request().url());
   if(u.pathname==='/api/manager/record'){
    const payload=r.request().postDataJSON();
    if(payload.orderId!==orders[1].id||payload.issue!=='缺料 · QA-PART 缺 15'||width!==320)throw Error('wrong issue');
    const response=await fetch(origin+u.pathname,{method:'POST',headers:{'X-ERP-Pilot-Role':'vic','Content-Type':'application/json'},body:JSON.stringify(payload)});
    return r.fulfill({status:response.status,json:await response.json()});
   }
   if(u.pathname==='/api/instructions'&&u.searchParams.get('feedback')==='count'&&r.request().method()==='GET')
     return r.fulfill({json:{pending:0}});
   if(u.pathname==='/api/supply/jobs')return r.fulfill({json:{ok:true,rows:[job]}});
   if(u.pathname==='/api/supply/write'){
    const req=r.request().postDataJSON();writes++;
    if(!job.events.some(e=>e.event_id===req.operation_id)){
     const i=orders.findIndex(o=>o.id===req.order_id);job.events.push({event_id:req.operation_id,action:req.action,detail:{order_id:req.order_id,material_sku:'QA-PART',needed:needs[i],missing:needs[i],reason:req.reason}});
     if(req.action==='unlink_shortage_order'&&job.related_order===req.order_id)job.related_order=orders[1].id;
     if(req.action==='link_shortage_order')job.related_order||=req.order_id;job.version++;
    }
    if(req.action==='unlink_shortage_order'){if(unlinkOperation&&unlinkOperation!==req.operation_id)throw Error('retry changed operation');unlinkOperation=req.operation_id;if(!lost){lost=true;return r.abort('failed');}}
    return r.fulfill({json:{ok:true,row:job}});
   }
   if(u.pathname==='/api/orders/readiness')return r.fulfill({json:{source:'notion+supabase',readAt:new Date().toISOString(),rows:orders.map((o,i)=>({id:o.id,number:o.number,erpStatus:'待領料',state:'shortage',due:'2026-12-20',lines:[{code:'QA-PART',needed:needs[i],stock:0,missing:needs[i]}]}))}});
   const response=await fetch(origin+u.pathname+u.search,{headers:{'X-ERP-Pilot-Role':'vic'}});const body=await response.json();if(u.pathname.endsWith('/today')){body.source='erp';body.synthetic=false;if(u.searchParams.has('date')){
       body.orders=[{...orders[0],startAt:body.dates[1]+'T08:00:00+08:00',cumulative:40,planned:100}];
     }
     if(body.orders.length>=2)for(const o of body.orders.slice(0,2))o.stockConflict=[{code:'QA-07',count:2,own:100,total:200,available:60,gap:140}];
     body.orders[0].number=null;delete body.orders[0].done;body.orders[0].daily=10;body.orders[0].batches=[{batch:4,status:'paused',crew:2},{batch:1,crew:3},{batch:2,handoffId:'qa-receipt',handoffQuantity:5},{batch:3,handoffId:'qa-incomplete'}];}return r.fulfill({status:response.status,json:body});
  });
  await page.route('**/erp-usage.js*',r=>r.fulfill({path:path.resolve('erp-usage.js')}));
  await page.goto(url);
  if(!await page.evaluate(()=>!!window.erpSearch))throw Error('missing shared search');
  await page.getByText('待領料 2 筆',{exact:false}).waitFor();
  const toggle=page.locator('#hud-mode');
  await tap(toggle);
  if(await toggle.getAttribute('aria-pressed')!=='true')throw Error('theme not enabled');
  const tile=value=>page.locator('[data-filter="'+value+'"]');
  await tile('shortage').getByText('2',{exact:true}).waitFor();await shot('overview');
  await tap(tile('shared'));await page.locator('#orders').getByText(/合計缺 140/).first().waitFor();
  await tap(tile('all'));
  await page.locator('#orders').getByText('批次 4 · 已暫停 · 紀錄 2 人').waitFor();
  await tap(page.locator('#tomorrow'));
  await page.locator('#orders').getByText(/明日預計開工/).waitFor();
  if(/今日回報|今日目標/.test(await page.locator('#orders').innerText())||await tile('cases').count()||
    !/累計報工：40 件/.test(await page.locator('#orders').innerText()))throw Error('incorrect tomorrow counters');
  await shot('tomorrow');
  await tap(page.getByText('回今日查看異常'));
  await tile('cases').waitFor();
  await page.locator('#order-search').fill('QA-NO-MATCH');
  await page.locator('#order-status-filter').selectOption('待領料');
  await tap(tile('running'));
  if(await page.locator('#orders article').count()!==Number(await tile('running').locator('strong').innerText())||
     await page.locator('#order-search').inputValue()||await page.locator('#order-status-filter').inputValue())throw Error('stale search');
  await tap(page.locator('#clear-filter'));
  await tap(page.locator('#orders article').filter({hasText:orders[1].number}).getByText('缺料明細'));
  if(!await page.evaluate(()=>document.activeElement.textContent.includes('QA-PART 需求 15')))throw Error('wrong original order');
  await tap(page.locator('#formal-readiness-items article').nth(1).getByText('交辦缺料'));
  const draft=page.locator('#dialog-body form');
  if(await draft.locator('[name=orderNumber]').inputValue()!==orders[1].number||
    await draft.locator('[name=issue]').inputValue()!=='缺料 · QA-PART 缺 15'||
    await draft.locator('[name=owner]').inputValue()||writes)throw Error('incorrect shortage draft');
  if(touch&&width>720){
    await draft.locator('[name=next]').fill('QA 待核對交期');await draft.locator('[name=owner]').selectOption('物料倉');
    for(const size of [{width:height,height:width},{width,height}]){
      await page.setViewportSize(size);await page.waitForTimeout(200);
      if(await draft.locator('[name=next]').inputValue()!=='QA 待核對交期'||await draft.locator('[name=owner]').inputValue()!=='物料倉'||writes)throw Error('draft lost');
      if(!await page.evaluate(()=>{
        const rail=document.querySelector('.manager-overview'),body=document.querySelector('.work-grid'),nav=document.querySelector('.section-nav'),dialog=document.querySelector('dialog[open]');
        return document.documentElement.scrollWidth<=innerWidth+1&&dialog.scrollWidth<=dialog.clientWidth+1&&
          (body.getBoundingClientRect().x>rail.getBoundingClientRect().x+100)===(innerWidth>innerHeight)&&
          getComputedStyle(nav).position==='fixed'&&nav.querySelector('a').offsetHeight>=50;
      }))throw Error('tablet workspace or draft overflow '+size.width);
    }
  }
  await shot('draft');
  if(width===320){
    await draft.locator('[name=owner]').selectOption('物料倉');
    await tap(draft.getByText('儲存交辦'));
    await page.locator('#last-receipt').getByText(/異常已儲存/).waitFor();
    await tap(page.locator('#formal-readiness-items article').nth(1).getByText(/查看首筆異常/));
    await page.locator('#cases article').getByText('缺料 · QA-PART 缺 15',{exact:true}).waitFor();
    if(await page.locator('#cases article').count()!==1)throw Error('duplicate assignment');
  }else await page.locator('#close-dialog').click();
  await page.locator('#shortage-search').fill('QA-NO-MATCH');
  await tap(page.locator('.section-nav a[href="#main"]'));
  await tap(tile('shortage'));
  if(await page.locator('#formal-readiness-items article').count()!==2)throw Error('filtered shortages');
  await shot('shortages');
  await page.locator('#orders').getByText('批次 1 · 現場 3 人作業').waitFor();
  await page.locator('#orders').getByText('批次 2 · 已送檢 5 件').waitFor();
  await page.locator('#orders').getByText('批次 3 · 送檢數量待核對').waitFor();
  const incomplete=page.locator('#orders article').filter({hasText:'訂單號待核對'});
  await incomplete.getByText('今日回報：尚無紀錄').waitFor();
  if(await incomplete.locator('progress').count())throw Error('missing report displayed as progress');
  for(let i=0;i<2;i++){
   const card=page.locator('#formal-readiness-items article').nth(i);await card.getByRole('button',{name:'確認關聯 QA-JOB'}).click();
   if(i===0){
    await page.evaluate(()=>{window.qaOriginalStorageSet=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key.startsWith('lematec-shortage-link:'))throw Error('QA blocked');return window.qaOriginalStorageSet.call(this,key,value);};});
    await page.locator('#dialog-body').getByRole('button',{name:'確認關聯',exact:true}).click();
    await page.locator('#dialog-body [role="alert"]').getByText('無法保存續接資料，尚未送出。請檢查瀏覽器儲存空間。').waitFor();
    if(writes!==0||!(await page.locator('#detail').evaluate(el=>el.open)))throw Error('storage warning not visible or sent');
    await page.evaluate(()=>{Storage.prototype.setItem=window.qaOriginalStorageSet;});
   }
   await page.locator('#dialog-body').getByRole('button',{name:'確認關聯',exact:true}).click();await card.getByText('已關聯此訂單 · 非預留庫存').waitFor();
  }
  const panel=page.locator('#supply-list');await panel.getByText(/目前需求 12、缺 12/).waitFor();await panel.getByText(/目前需求 15、缺 15/).waitFor();
  if(await panel.locator('article').count()!==1||writes!==2||job.events.length!==2)throw Error('job or association duplicated');
  needs=[20,15];await page.locator('#refresh').click();await panel.getByText(/目前需求 20、缺 20/).waitFor();
  let card=page.locator('#formal-readiness-items article').first();await card.getByRole('button',{name:'解除關聯 QA-JOB'}).click();
  await page.locator('#dialog-body').getByRole('button',{name:'確認解除關聯'}).click();await page.getByText('請填寫解除原因後再確認。').waitFor();if(writes!==2)throw Error('empty reason sent');
  await page.locator('#dialog-body textarea').fill('選錯工作單');await page.locator('#dialog-body').getByRole('button',{name:'確認解除關聯'}).click();await page.getByText(/結果尚未確認/).waitFor();
  await page.getByRole('button',{name:'續接原關聯'}).click();await page.getByText(/已記錄解除關聯/).waitFor();
  await card.getByRole('button',{name:'確認關聯 QA-JOB'}).waitFor();await panel.getByText(/目前需求 15、缺 15/).waitFor();
  if(await panel.getByText(/目前需求 20、缺 20/).count()!==0||job.events.length!==3||writes!==4)throw Error('unlink affected other order or duplicated event');
  if(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('horizontal overflow');
  if([1440,390,1024].includes(width)){
    const makeJobs=length=>Array.from({length},(_,i)=>({...job,id:job.id.slice(0,-2)+String(i+1).padStart(2,'0'),work_number:'QA-WORK-'+(i+1),inbound_receipt_id:'QA-IN-'+(i+1)}));
    let jobs=makeJobs(21);
    const calls=[];let inflight=0,peak=0;
    await page.route('**/api/supply/jobs',r=>r.fulfill({json:{ok:true,rows:jobs}}));
    await page.route('**/api/supply/receipt-status?**',async r=>{
      const id=new URL(r.request().url()).searchParams.get('job_id');
      calls.push(id);peak=Math.max(peak,++inflight);
      await new Promise(resolve=>setTimeout(resolve,25));inflight--;
      if(jobs.length===21&&id===jobs[20].id&&calls.filter(item=>item===id).length===1)return r.fulfill({status:503,json:{ok:false}});
      return r.fulfill({json:{ok:true,state:'stocked',label:'正式入庫已確認',quantity:50,inbound_number:'QA-IN'}});
    });
    await page.reload();
    await page.locator('#supply-receipts').getByText(/已查 20 .*失敗 1/).waitFor();
    if(new Set(calls).size!==21||peak>4)throw Error('receipt lookup coverage or concurrency');
    await tap(page.getByRole('button',{name:'重新核對 QA-WORK-21',exact:true}));
    await page.locator('#supply-receipts').getByText(/已查 21 .*失敗 0/).waitFor();
    await tap(tile('shortage'));
    const first=page.locator('#formal-readiness-items article').first();
    await tap(first.getByRole('button',{name:'展開全部 21 筆'}));
    const job21=first.getByRole('button',{name:/關聯 QA-WORK-21$/});
    await job21.waitFor();
    const query=first.locator('.supply-lookup input');await query.fill('ｗＯＲＫ-２１');
    await job21.waitFor();
    if(await first.getByRole('button',{name:/關聯 QA-WORK-/}).count()!==1)throw Error('work number search failed');
    await query.fill('NO-MATCH');await first.getByText('符合 0 筆').waitFor();
    await tap(first.getByRole('button',{name:'清除搜尋'}));
    await job21.waitFor();
    if(writes!==4||calls.length!==22||await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth))throw Error('unexpected request or overflow');
    await shot('all-receipts');
    if(width===1024){
      for(const size of [0,20,50]){
        jobs=makeJobs(size).reverse();
        const before=calls.length;
        await page.locator('#refresh').click();
        if(size)await page.locator('#supply-receipts').getByText(new RegExp('已查 '+size+' .*失敗 0')).waitFor();
        else await page.locator('#supply-count').getByText(/已關聯工作單 0 筆/).waitFor();
        if(new Set(calls.slice(before)).size!==size||peak>4)throw Error('receipt boundary regression '+size);
      }
      console.log(width,'PASS 0, 20 and 50 receipts, reversed');
    }
    console.log(width,'PASS 21 receipts, single retry, search and expand');
  }
  console.log(JSON.stringify({width,orders:2,oneJob:true,currentDemandUpdates:true,unlinkRetry:true,reasonRequired:true,otherOrderPreserved:true,writes,stockWrites:0}));await page.close();
 }}finally{await browser.close();server.kill();}
})().catch(e=>{console.error(e);process.exitCode=1;});
