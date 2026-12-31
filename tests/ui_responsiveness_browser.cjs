// Run from the unpacked site. Never forward a browser request to the network.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),assert=require('node:assert/strict');
const baseline=process.env.ERP_QA_BASELINE==='1';
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{
  for(const [width,height] of [[1440,900],[390,844],[820,1180],[1180,820]]){
   const page=await browser.newPage({viewport:{width,height},isMobile:width<1000,hasTouch:width<1200,serviceWorkers:'block'});
   page.setDefaultTimeout(9000);
   const errors=[],writes=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.route('**/*',r=>{
    const req=r.request(),u=new URL(req.url()),file=u.pathname==='/'?'index.html':u.pathname.slice(1);
    if(req.method()!=='GET')writes.push(u.pathname);
    if(req.method()==='GET'&&u.pathname==='/api/workstation/order-overdue'){
     return r.fulfill({headers:{'access-control-allow-origin':'*'},json:{orders:[],readAt:new Date().toISOString(),days:['2026-12-29']}});
    }
    if(req.method()==='GET'&&u.hostname==='lematec-erp.pages.dev'&&fs.existsSync(file)&&fs.statSync(file).isFile())return r.fulfill({path:file});
    return r.abort();
   });
   await page.goto('https://lematec-erp.pages.dev/');
   const perf=await page.evaluate(async baseline=>{
    document.querySelector('#bootSplash')?.remove();TOKEN='fixture';ROLE='vic';window._coreLoaded=true;
    document.querySelector('#loginScreen').style.display='none';document.querySelector('#app').style.display='flex';
    loadTabData=()=>new Promise(()=>{});
    const id=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
    mats=supabaseInventoryMats=Array.from({length:2060},(_,i)=>({id:id(i+1),notionId:id(i+1),code:'Y-QA-'+String(i).padStart(4,'0'),name:'測試材料 '+i,type:'零件',stock:10+i%50,safe:5,source:'supabase'}));
    _supabaseInventoryState={loaded:true,ts:Date.now(),count:mats.length};
    boms=Array.from({length:1500},(_,i)=>({parentId:id(i%150+1),childId:id(i+151),qty:1}));
    orders=Array.from({length:700},(_,i)=>({id:id(i+3000),no:'QA-'+i,customer:'合成客戶',productId:mats[i].id,product:mats[i].code,qty:10,status:i%5&&i!==699?'已完成':'生產中',created:todayStr(),orderType:'國內'}));
    const days=['2026-12-29','2026-12-28','2026-12-27'];
    orderOverdueView={token:TOKEN,role:ROLE,orders:new Map([[orders[0].id,[{day:days[0],slot:'am'}]],[orders[699].id,[{day:days[1],slot:'pm'}]]]),days,day:'',only:false,checkedAt:Date.now(),failed:false};
    const measure=f=>{const a=performance.now();f();void document.body.offsetHeight;return Math.round(performance.now()-a)};
    const wait=ms=>new Promise(r=>setTimeout(r,ms));
    const times=[];
    for(let i=0;i<3;i++){
     switchTab('inventory');void document.body.offsetHeight;await wait(45);
     times.push(measure(()=>switchTab('orders')));await wait(45);
    }
    const counts=document.querySelector('[data-order-list-count]').textContent;
    const chips=[...document.querySelectorAll('.order-status-chip')].map(b=>b.textContent.trim());
    const total=document.querySelector('[data-overdue-filter]').textContent;
    const visible=document.querySelectorAll('[data-order-list-row]').length;
    switchTab('inventory');
    const input=document.querySelector('#inv_q');input.focus();
    let renders=0;const original=renderInventory;
    renderInventory=(...args)=>{renders++;return original(...args)};
    let work=0;
    for(const c of 'y-qa-2059'){
     work+=measure(()=>{input.value+=c;input.dispatchEvent(new Event('input',{bubbles:true}))});
     await wait(28);
    }
    await wait(240);
    const result={times,counts,chips,total,visible,renders,work,focus:input===document.activeElement,caret:input.selectionStart,stock:document.querySelector('#invResults .badge').innerText};
    renderInventory=original;
    return result;
   },baseline);
   console.log(JSON.stringify({width,...perf}));
   assert.equal(perf.counts,'700/700');assert.equal(perf.visible,baseline?700:50);assert.match(perf.total,/2 張/);
   assert.ok(perf.focus);assert.equal(perf.caret,9);assert.equal(perf.stock,'1');
   if(!baseline){
    assert.ok(perf.renders<9);
    await page.evaluate(()=>{_invReset();document.querySelector('#inv_q').blur()});
    const pos=await page.evaluate(()=>{
     const main=document.querySelector('#mainContent'),box=()=>document.querySelector('.inventory-scroll-table');
     const read=()=>[main.scrollTop,box().scrollTop,box().scrollLeft];
     main.scrollTop=380;box().scrollTop=620;box().scrollLeft=55;const before=read();
     switchTab('orders');switchTab('inventory');renderLoadedTab('inventory');const after=read();
     switchTab('orders');return {before,after};
    });
    assert.deepEqual(pos.before,pos.after);assert.ok(pos.before.some(v=>v>0));
    const rows=page.locator('[data-order-list-row]'),select=page.locator('.order-pager select').first();
    const keys=()=>rows.evaluateAll(list=>list.map(row=>row.dataset.rowKey));
    const all=await page.evaluate(()=>orders.map(o=>o.id));
    const got=await keys();
    for(let n=2;n<=14;n++){await select.selectOption(String(n));got.push(...await keys())}
    assert.deepEqual(got,all);
    assert.ok(await page.evaluate(()=>[...document.querySelectorAll('.order-pager')].every(p=>p.scrollWidth<=p.clientWidth+1)));
    await page.locator('[data-overdue-filter]').click();
    assert.deepEqual(await keys(),[all[0],all[699]]);
    await page.evaluate(()=>{orderOverdueView.orders=new Map(orderOverdueView.orders);paintOrderOverdueList(document.querySelector('[data-order-overdue-list]'),orderOverdueView)});
    assert.deepEqual(await keys(),[all[0],all[699]]);
    await page.locator('[data-overdue-date]').selectOption('2026-12-28');
    assert.deepEqual(await keys(),[all[699]]);
    assert.match(await rows.innerText(),/下午報工逾期/);
    await page.locator('[data-overdue-date]').selectOption('2026-12-27');
    assert.equal(await rows.count(),0);assert.ok(await page.locator('[data-report-empty]').isVisible());
    await page.locator('[data-overdue-filter]').click();
    await page.locator('[data-overdue-date]').selectOption('');
    await select.selectOption('14');
    const live=await page.locator('#ordSearchQ').evaluate(async el=>{
     let draws=0;
     const observer=new MutationObserver(()=>draws++);
     observer.observe(document.querySelector('#orderResults'),{childList:true});
     el.focus();
     for(const key of 'qa-699'){
      el.value+=key;el.dispatchEvent(new Event('input',{bubbles:true}));
     }
     const start=performance.now();
     while(el.getAttribute('aria-busy')==='true'&&performance.now()-start<2500)await new Promise(requestAnimationFrame);
     observer.disconnect();
     return {draws,ms:Math.round(performance.now()-start),focused:document.activeElement===el,
      overdue:document.querySelector('[data-overdue-filter]').innerText,
      fits:el.getBoundingClientRect().width>=100&&document.querySelector('#orderClearSearch').getBoundingClientRect().right<=innerWidth};
    });
    console.log(width,'live orders',live);
    assert.equal(live.draws,1);assert.ok(live.focused&&live.fits&&live.ms<2000);assert.match(live.overdue,/1 張/);
    await page.waitForFunction(()=>document.querySelectorAll('[data-order-list-row]').length===1);
    assert.deepEqual(await keys(),[all[699]]);
    await page.locator('[data-overdue-filter]').click();
    assert.deepEqual(await keys(),[all[699]]);
    await page.locator('#orderClearSearch').click();
    await page.waitForFunction(()=>document.querySelectorAll('[data-order-list-row]').length===2);
    assert.deepEqual(await keys(),[all[0],all[699]]);
    await page.evaluate(()=>{resetOrderListFilters();updateOrderFilter('status','生產中')});
    assert.equal(await page.locator('[data-order-list-count]').innerText(),'141/700');
    await select.selectOption('3');assert.equal(await rows.count(),41);
    await page.evaluate(()=>setOrderMobileSort('no:desc'));
    assert.equal(await rows.count(),50);
    await page.evaluate(()=>{resetOrderListFilters();switchTab('inventory')});
    const safe=await page.evaluate(()=>{
     const q=document.querySelector('#inv_q');q.focus();
     q.dispatchEvent(new Event('compositionstart'));q.value='測試材料 2059';q.dispatchEvent(new Event('input'));
     const inert=document.getElementById('invResults').inert;
     q.dispatchEvent(new Event('compositionend'));q.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter'}));
     return [inert,document.querySelector('#invResults .badge').innerText,document.activeElement===q];
    });
    assert.deepEqual(safe,[true,'1',true]);
    await page.locator('#inv_q').fill('qa-2059');
    await page.evaluate(()=>{_invReset();switchTab('orders')});
    await page.waitForTimeout(180);assert.equal(await rows.count(),50);
    await page.evaluate(()=>{switchTab('inventory');ROLE='production';switchTab('orders')});
    assert.equal(await page.locator('.order-secondary-actions').count(),await page.evaluate(()=>isViewOnly()?0:50));
    await page.waitForFunction(()=>document.querySelector('[data-overdue-status]').textContent==='');
    if(process.env.ERP_QA_OUTPUT){
     fs.mkdirSync(process.env.ERP_QA_OUTPUT,{recursive:true});
     await page.locator('.order-pager').first().scrollIntoViewIfNeeded();
     await page.screenshot({path:process.env.ERP_QA_OUTPUT+'/orders-'+width+'.png'});
    }
   }
   assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
   console.log('PASS',width,'writes=0 errors=0');
   await page.close();
  }
 }finally{await browser.close()}
})().catch(e=>{console.error(e.stack.slice(0,750));process.exitCode=1});

