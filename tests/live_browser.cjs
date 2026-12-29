const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH);
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const out=process.env.QA_SHOTS,base=process.env.QA_BUILD||'.';
fs.mkdirSync(out,{recursive:true});
const testData=()=>{
 const day='2026-12-14',readAt=new Date().toISOString();
 const work=(number,sku,quantity,line,state,reason,due)=>({number,sku,planned:600,quantity,due,erpStatus:'生產中',
  batches:line?[{line,state,reason,crew:3,batch:1,startedAt:state==='running'?Date.now()-8400000:null,planned:600,quantity}]:[]});
 const orders=[work('QA-2601','QA-SKC-A-01AS',492,'line1','running',null,day),work('QA-2601','QA-LE-FC-A',336,'line2','paused','交班','2026-12-13'),
   work('QA-2603','QA-Z-OFIC-01C',null,null,null,null,'2026-12-15')];
 for(const [erpStatus,n] of [['待排程',5],['待領料',13],['待檢驗',2],['待出貨',7]])
   for(let i=0;i<n;i++)orders.push({erpStatus,number:'QA-'+(2700+i),sku:i===1?'<img src=x onerror=alert(1)>':'QA-DTCG-05D-2',planned:180,quantity:null,batches:[],due:'2026-12-17'});
 orders[0].today={quantity:10,target:25};
 orders[2].review=true;
 return {orders,day,readAt};
};
(async()=>{
 const browser=await chromium.launch({...(process.env.QA_BROWSER_PATH?{executablePath:process.env.QA_BROWSER_PATH}:{channel:'chrome'}),headless:true,args:['--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
 try{for(const [width,height] of [[1366,768],[390,844],[1024,768],[820,1180],[1920,1080],[3840,2160],[320,720]]){
   const ctx=await browser.newContext({viewport:{width,height},isMobile:width<=1024,hasTouch:width<=1024,serviceWorkers:'block'});
   const errors=[],writes=[];let count=0,offline=false,snapshot=testData(),partial=false;
   let tracking=false;
   const officeData=()=>({
     day:snapshot.day,readAt:new Date().toISOString(),
     orders:{shipped:2,ready:4,shipping:Array.from({length:6},(_,i)=>({number:'QA-TW-120'+i,due:i===0?'2026-12-13':i===1?snapshot.day:'2026-12-16',ready:i<4,sent:i>=4})),
       checks:[{number:'QA-AS-251',status:'待檢驗'},{number:'QA-AS-252',status:'待檢驗'}]},
     incoming:[{number:'QA-IN-109',received:'2026-12-14'},{number:'QA-IN-111',received:'2026-12-14'}],
     supply:partial?null:[{sku:'QA-SKC-07',number:'SC-001',status:'加工中',stage:true,late:true,due:'2026-12-13',
       step:1,count:3,remaining:2,process:'電鍍',next:'清洗',unit:'件',quantity:300,back:tracking?'2026-12-14T02:00:00Z':null,stock:tracking?'2026-12-15T03:00:00Z':null,
       links:tracking?[{number:'QA-101',quantity:180,due:'2026-12-14',status:'待領料',atRisk:true},{number:'QA-102',quantity:120,due:'2026-12-16',status:'生產中'}]:[]},
       {sku:'QA-FLT-05D',status:'待送出',due:'2026-12-14'},{sku:'QA-Y-112',status:'加工中',due:'2026-12-17'},{sku:'QA-FC-35',status:'待入料'}],
     outings:{expected:[Date.now()+3600000,Date.now()+7200000],returned:3},
     announcements:[{pinned:true,title:'週五盤點前，請完成兩倉單據核對',date:'2026-12-14',
       excerpt:'請各組於週四下班前核對領料、退料及入料紀錄。如有差異，請將原單號提供給倉管，方便逐筆確認。'},
       {title:'下一則公告',excerpt:'<img src=x onerror=alert(1)>'+'測試'.repeat(90)}]
   });
   await ctx.route('**/*',async route=>{
     const r=route.request(),url=new URL(r.url());
     if(r.method()!=='GET'){writes.push(url.pathname);return route.abort();}
     // This suite exercises the ERP document. station_install_browser covers the enclosing app.
     if(url.host==='live.lematec-erp.pages.dev'&&url.pathname==='/live/')return route.fulfill({status:302,headers:{location:'https://erp.invalid/live/'+url.search}});
     if(url.host==='erp.invalid'){
       const file=url.pathname.endsWith('/')?url.pathname+'index.html':url.pathname;
       if(/^\/(live\/(app.js|index.html|style.css)|index.html|erp-[a-z-]+\.js|erp-themes\.css)$/.test(file))
         return route.fulfill({path:path.join(base,file.slice(1))});
     }
     if(url.pathname==='/api/workstation/office'){
       assert.equal(r.headers()['x-erp-role'],'vic');
       return offline?route.fulfill({status:503,json:{}}):route.fulfill({json:officeData()});
     }
     if(url.pathname==='/api/workstation/live'){
       count++;
       assert.equal(r.headers()['x-erp-role'],'vic');assert.equal(r.headers().authorization,'Bearer fixture');
       return offline?route.fulfill({status:503,json:{}}):route.fulfill({json:snapshot});
     }
     return route.abort();
   });
   await ctx.addInitScript(()=>{
     const original=window.setInterval.bind(window);
     const real=Date.now;Date.now=()=>Number(sessionStorage.getItem('mockNow'))||real();
     window.qaIntervals=[];
     window.setInterval=(fn,ms,...args)=>{if(ms===30000)window.qaIntervals.push(fn);if(ms===12000)window.flipTest=fn;if(ms===1000){window.tick=fn;return 0;}return original(fn,ms,...args);};
   });
   const erp=await ctx.newPage();erp.setDefaultTimeout(6000);
   await erp.goto('https://erp.invalid/');
   await erp.evaluate(()=>{
     TOKEN='fixture';ROLE='vic';CURRENT_TAB='ops';localStorage.setItem('lt','fixture');localStorage.setItem('lr','vic');
     document.querySelector('#loginScreen').style.display='none';
     document.querySelector('#app').style.display='block';
     document.querySelector('#mainContent').innerHTML=renderOpsBoard();
   });
   const links=erp.locator('[data-live-board] a');
   assert.equal(await links.count(),9);
   assert.equal(await erp.locator('[data-live-board] [href*="view=supply"]').count(),1);
   assert.equal(await erp.locator('[data-live-board] [href="https://live.lematec-erp.pages.dev/live/?screen=6&view=overview"]').count(),1);
   assert.equal(await erp.locator('[data-live-board] [href="https://live.lematec-erp.pages.dev/live/?view=map"]').count(),1);
   const [p]=await Promise.all([ctx.waitForEvent('page'),links.first().click()]);
   p.setDefaultTimeout(12000);p.on('pageerror',e=>errors.push(e.message));
   const step=async n=>p.evaluate(n=>{for(let i=0;i<n;i++)window.tick()},n);
   const poll=async()=>p.evaluate(()=>window.qaIntervals[0]());
   const mode=()=>p.locator('[aria-current=page]').getAttribute('data-view');
   await p.locator('.overview').waitFor();
   await p.screenshot({path:path.join(out,width+'-general.png'),fullPage:true});
   assert.equal(await mode(),'general');
   assert.match(await p.locator('#general').innerText(),/原單關聯待核對 1 筆/);
   assert.doesNotMatch(await p.locator('#general').innerText(),/生產中未見計時/);
   await p.locator('nav [data-view=all]').click();
   await p.locator('.row').first().waitFor();
   assert.equal(await p.locator('article').count(),3);
   assert.match(await p.locator('#lines').innerText(),/交班/);
   assert.equal(await p.locator('img').count(),0);
   const fits=async()=>{
    const bad=await p.evaluate(()=>[...document.querySelectorAll('body,main,article,#queue,#metrics,.row,header,#general,#interrupt,.desk,.overview,.strip,.tiles')].filter(n=>n.scrollWidth>n.clientWidth+1||innerWidth>1100&&n.scrollHeight>n.clientHeight+1).map(n=>[n.tagName,n.id,n.scrollWidth,n.clientWidth,n.scrollHeight,n.clientHeight]));
    assert.deepEqual(bad,[]);
   };
   const shot=name=>p.screenshot({path:path.join(out,width+'-'+name+'.png'),fullPage:true});
   const primary=p.locator('.row').filter({hasText:'QA-SKC-A-01AS'});
   assert.match(await primary.innerText(),/累計 492 \/ 600[\s\S]*今日 10 \/ 25/);
   await shot('board');await fits();
   if(width===1366){
     await p.locator('#full').click();await p.getByText('退出全螢幕',{exact:true}).waitFor();
     await p.locator('#full').click();await p.getByText('全螢幕',{exact:true}).waitFor();
   }
   await p.locator('#next').click();assert.equal(await p.locator('img').count(),0);await fits();
   await p.locator('nav [data-view=line1]').click();assert.equal(await p.locator('article').count(),1);
   assert.doesNotMatch(await p.locator('main').innerText(),/QA-LE-FC-A/);await fits();await shot('line1');
   snapshot.orders[2].batches=[{line:'line3',state:'running',batch:3,quantity:25,planned:50,crew:2}];
   await poll();
   await p.locator('nav [data-view=map]').click();
   assert.equal(await p.locator('#plant .zone').count(),6);
   await p.locator('.z2').click();
   assert.match(await p.locator('#zoneDetail').innerText(),/QA-2603[\s\S]*25 \/ 50/);
   await shot('map');await fits();
   await p.locator('[data-diagram="1"]').click();await shot('perspective');
   await p.locator('[data-diagram="2"]').click();
   await p.locator('.z3').click();assert.match(await p.locator('#zoneDetail').innerText(),/倉管/);
   await p.locator('.z2').click();await p.locator('#zoneDetail button').click();
   assert.equal(await mode(),'line3');assert.match(await p.locator('main').innerText(),/QA-2603/);
   snapshot=testData();await poll();
   await p.locator('nav [data-view=line2]').click();await fits();
   await p.locator('#settings').click();
   for(const el of await p.locator('#choices input').all()){
     const name=await el.getAttribute('value');await el.setChecked(['line1','line2','general','office'].includes(name));
   }
   await p.locator('#duration').selectOption('10');await p.locator('#apply').click();
   await poll();assert.equal(await mode(),'general');
   await step(10);assert.equal(await mode(),'line1');
   await p.reload();await p.locator('.overview').waitFor();
   await step(10);assert.equal(await mode(),'line1');
   await step(10);assert.equal(await mode(),'line2');
   await step(10);assert.equal(await mode(),'office');
   assert.match(await p.locator('.bulletin').innerText(),/盤點/);
   await step(40);assert.equal(await mode(),'office');
   assert.match(await p.locator('.bulletin').innerText(),/下一則/);
   await step(10);assert.equal(await mode(),'general');
   const b=snapshot.orders[1].batches[0];b.reason='待料';b.pausedAt='2026-12-14T01:00:00Z';
   await poll();await p.locator('#interrupt').waitFor();await fits();
   await shot('alert');await step(10);assert.ok(await p.locator('#interrupt').isHidden());
   await poll();await step(30);assert.ok(await p.locator('#interrupt').isHidden());
   await p.reload();await p.locator('.overview').waitFor();
   assert.ok(await p.locator('#interrupt').isHidden());
   await p.locator('nav [data-view=line2]').click();await poll();
   b.pausedAt='2026-12-14T02:00:00Z';await poll();await step(35);
   assert.ok(await p.locator('#interrupt').isHidden());assert.equal(await mode(),'line2');
   await p.locator('#settings').click();await p.locator('#slot').selectOption('2');await p.locator('#fixedSave').click();
   await p.waitForURL('**/?screen=2');await p.locator('main').waitFor();assert.equal(await mode(),'line2');
   await p.reload();await p.locator('main').waitFor();assert.equal(await mode(),'line2');
   await p.locator('#priority').click();await p.locator('#rotate').click();await poll();
   assert.ok(await p.locator('#interrupt').isHidden());
   await p.locator('#priority').click();await p.locator('#interrupt').waitFor();
   b.reason='交班';await poll();assert.ok(await p.locator('#interrupt').isHidden());
   for(const v of ['general','shipping','checks','supply','office','all']){
     tracking=v==='supply';
     await p.locator('nav [data-view='+v+']').click();await poll();await fits();
     assert.equal(await mode(),v);
     if(v==='supply'){
       assert.match(await p.locator('[data-arrival=today]').innerText(),/1/);
       assert.equal(await p.locator('.arrivalRow').count(),4);
       await p.screenshot({path:path.join(out,width+'-supply.png'),fullPage:true});
       await p.locator('[data-arrival=today]').click();
       assert.equal(await p.locator('.arrivalRow').count(),1);
       assert.match(await p.locator('.arrivalRow').innerText(),/晚於交期/);
       await p.locator('.arrivalRow').click();
       assert.match(await p.locator('#ov-detail').innerText(),/QA-101[\s\S]*180 件[\s\S]*QA-102[\s\S]*120 件/);
       await p.locator('#ov-detail button').first().click();
       await p.locator('[data-arrival=all]').click();
     }
   }
   offline=true;await p.evaluate(()=>dispatchEvent(new Event('online')));await p.locator('#notice').waitFor();await fits();
   offline=false;snapshot.orders.forEach(o=>{o.batches=[];o.quantity=null;});
   await p.evaluate(()=>dispatchEvent(new Event('online')));await p.locator('.empty').first().waitFor();
   await fits();await shot('idle');assert.equal(await p.locator('#notice').isVisible(),false);
   const at=async time=>{
     await p.evaluate(t=>{sessionStorage.setItem('mockNow',String(Date.parse('2026-12-16T'+t+':00+08:00')));window.tick()},time);
     await p.waitForTimeout(120);await poll();
   };
   await at('07:55');await p.locator('#daily').click();
   const fill=async (start,end,views)=>{
     await p.locator('#addPeriod').click();
     const row=p.locator('.period').last();
     await row.locator('.start').fill(start);await row.locator('.end').fill(end);
     for(const el of await row.locator('.views input').all()){
       await el.setChecked(views.includes(await el.getAttribute('value')));
     }
     if(views.length>1)await row.locator('.seconds').selectOption('10');
   };
   await fill('08:00','09:00',['line1','line2']);
   await fill('08:50','10:00',['shipping']);
   const saveDaily=p.locator('#saveDaily');
   assert.ok(await saveDaily.isDisabled());assert.match(await p.locator('#problem').innerText(),/重疊/);
   await p.locator('.start').last().fill('09:00');
   assert.ok(await saveDaily.isEnabled());
   await p.locator('#planner').evaluate(el=>el.scrollTop=0);await shot('schedule');
   assert.ok(await p.locator('#planner').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
   await fill('22:00','02:00',['office']);
   await fill('01:00','02:00',[]);assert.ok(await saveDaily.isDisabled());
   await p.locator('.period').last().locator('input[value=all]').check();
   assert.match(await p.locator('#problem').innerText(),/重疊/);
   await p.locator('.remove').last().click();
   await saveDaily.click();assert.equal(await mode(),'all');await fits();
   await at('08:00');assert.equal(await mode(),'line1');await fits();
   await step(9);assert.equal(await mode(),'line1');await step(1);assert.equal(await mode(),'line2');
   await at('09:00');assert.equal(await mode(),'shipping');
   await p.locator('nav [data-view=line2]').click();await at('22:30');assert.equal(await mode(),'line2');
   await p.reload();await p.locator('#resumeDaily').waitFor();assert.equal(await mode(),'line2');await fits();
   await p.locator('#resumeDaily').click();await p.locator('#office').waitFor();assert.equal(await mode(),'office');
   await at('01:59');assert.equal(await mode(),'office');await at('02:00');assert.equal(await mode(),'all');
   snapshot.orders[1].batches=[{...b,reason:'設備處理',pausedAt:'2026-12-16T00:01:00Z'}];
   await at('08:01');await p.locator('#interrupt').waitFor();
   await at('09:01');assert.ok(await p.locator('#interrupt').isHidden());assert.equal(await mode(),'shipping');
   snapshot.orders[1].batches=[];await poll();
   await p.locator('#daily').click();await p.locator('#planSlot').selectOption('1');
   assert.equal(await p.locator('.period').count(),0);await p.locator('#planSlot').selectOption('2');
   assert.equal(await p.locator('.period').count(),3);await p.locator('#enabled').uncheck();
   await saveDaily.click();assert.equal(await mode(),'all');
   const [office]=await Promise.all([ctx.waitForEvent('page'),links.last().click()]);
   office.setDefaultTimeout(5500);office.on('pageerror',e=>errors.push(e.message));
   await office.locator('#office').waitFor();
   assert.equal(await office.locator('.desk').count(),5);
   const checkOffice=async()=>{
     const bad=await office.evaluate(()=>[...document.querySelectorAll('body,header,#office,.desk,.brief,.briefs,.totals')].filter(n=>n.scrollWidth>n.clientWidth+1||innerWidth>=1100&&n.scrollHeight>n.clientHeight+1).map(n=>[n.className||n.tagName,n.clientWidth,n.scrollWidth,n.clientHeight,n.scrollHeight]));
     assert.deepEqual(bad,[]);
   };
   await office.screenshot({path:path.join(out,width+'-office.png'),fullPage:true});
   await checkOffice();
   await office.locator('#pauseOffice').click();await office.evaluate(()=>Array.from({length:12},()=>window.tick()));
   assert.match(await office.locator('.bulletin').innerText(),/盤點/);
   await office.locator('[data-step=announcements]').click();
   assert.match(await office.locator('.bulletin').innerText(),/下一則/);
   assert.equal(await office.locator('img').count(),0);await checkOffice();
   await office.locator('#pauseOffice').click();await office.evaluate(()=>Array.from({length:12},()=>window.tick()));
   assert.match(await office.locator('.bulletin').innerText(),/盤點/);
   partial=true;await office.evaluate(()=>dispatchEvent(new Event('online')));
   await office.getByText('部分資料待更新',{exact:true}).waitFor();assert.ok(await office.locator('.checks .brief').count());
   offline=true;await office.evaluate(()=>dispatchEvent(new Event('online')));
   await office.locator('#notice').waitFor();await checkOffice();
   partial=offline=false;await office.evaluate(()=>dispatchEvent(new Event('online')));
   await office.locator('.supply .brief').first().waitFor();
   await erp.evaluate(()=>localStorage.removeItem('lt'));await p.locator('#login').waitFor();
   await office.locator('#login').waitFor();assert.equal(await office.locator('.desk').count(),0);
   assert.doesNotMatch(await p.locator('body').innerText(),/QA-2601/);
   assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
   console.log(width,'PASS daily schedules, profiles, interruption, dedup, fixed, links, switching, overflow, network loss, recovery, logout, no writes',count);
   await ctx.close();
 }}finally{await browser.close();}
})();
