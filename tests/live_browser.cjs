const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH);
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const out=process.env.QA_SHOTS,base=process.env.QA_BUILD||'.';
fs.mkdirSync(out,{recursive:true});
const testData=()=>{
 const day='2026-12-14',readAt=new Date().toISOString();
 const work=(number,sku,quantity,line,state,reason,due)=>({number,sku,planned:600,quantity,due,erpStatus:'生產中',
  batches:line?[{line,state,reason,crew:3,batch:1,startedAt:state==='running'?Date.now()-8400000:null,planned:600,quantity}]:[]});
 const orders=[work('QA-2601','QA-SKC-A-01AS',492,'line1','running',null,day),work('QA-2601','QA-LE-FC-A',336,'line2','paused','待料','2026-12-13'),
   work('QA-2603','QA-Z-OFIC-01C',null,null,null,null,'2026-12-15')];
 for(const [erpStatus,n] of [['待排程',5],['待領料',13],['待檢驗',2],['待出貨',7]])
   for(let i=0;i<n;i++)orders.push({erpStatus,number:'QA-'+(2700+i),sku:i===1?'<img src=x onerror=alert(1)>':'QA-DTCG-05D-2',planned:180,quantity:null,batches:[],due:'2026-12-17'});
 return {orders,day,readAt};
};
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{for(const [width,height] of [[1366,768],[390,844],[1920,1080],[3840,2160],[320,720]]){
   const ctx=await browser.newContext({viewport:{width,height},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'});
   const errors=[],writes=[];let count=0,offline=false,snapshot=testData(),partial=false;
   const officeData=()=>({
     day:snapshot.day,readAt:new Date().toISOString(),
     orders:{shipped:2,ready:4,shipping:Array.from({length:6},(_,i)=>({number:'QA-TW-120'+i,due:i===0?'2026-12-13':i===1?snapshot.day:'2026-12-16',ready:i<4,sent:i>=4})),
       checks:[{number:'QA-AS-251',status:'品檢異常'},{number:'QA-AS-252',status:'待檢驗'}]},
     incoming:[{number:'QA-IN-109',received:'2026-12-14'},{number:'QA-IN-111',received:'2026-12-14'}],
     supply:partial?null:[{sku:'QA-SKC-07',status:'加工中',stage:true,late:true,due:'2026-12-13'},
       {sku:'QA-FLT-05D',status:'待送出',due:'2026-12-14'},{sku:'QA-Y-112',status:'加工中',due:'2026-12-17'},{sku:'QA-FC-35',status:'待入料'}],
     outings:{expected:[Date.now()+3600000,Date.now()+7200000],returned:3},
     announcements:[{pinned:true,title:'週五盤點前，請完成兩倉單據核對',date:'2026-12-14',
       excerpt:'請各組於週四下班前核對領料、退料及入料紀錄。如有差異，請將原單號提供給倉管，方便逐筆確認。'},
       {title:'下一則公告',excerpt:'<img src=x onerror=alert(1)>'+'測試'.repeat(90)}]
   });
   await ctx.route('**/*',async route=>{
     const r=route.request(),url=new URL(r.url());
     if(r.method()!=='GET'){writes.push(url.pathname);return route.abort();}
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
     window.qaIntervals=[];
     window.setInterval=(fn,ms,...args)=>{if(ms===30000)window.qaIntervals.push(fn);if(ms===12000)window.flipTest=fn;return original(fn,ms,...args);};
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
   assert.equal(await links.count(),4);
   const [p]=await Promise.all([ctx.waitForEvent('page'),links.first().click()]);
   p.setDefaultTimeout(5000);p.on('pageerror',e=>errors.push(e.message));
   await p.locator('.row').first().waitFor();
   assert.equal(await p.locator('article').count(),2);
   assert.match(await p.locator('#lines').innerText(),/待料/);
   assert.equal(await p.locator('img').count(),0);
   const fits=async()=>{
    const bad=await p.evaluate(()=>[...document.querySelectorAll('body,main,article,#queue,#metrics,.row,header')].filter(n=>n.scrollWidth>n.clientWidth+1||innerWidth>1100&&n.scrollHeight>n.clientHeight+1).map(n=>[n.tagName,n.id,n.scrollWidth,n.clientWidth,n.scrollHeight,n.clientHeight]));
    assert.deepEqual(bad,[]);
   };
   const shot=name=>p.screenshot({path:path.join(out,width+'-'+name+'.png'),fullPage:true});
   await shot('board');await fits();
   if(width===1366){
     await p.locator('#full').click();await p.getByText('退出全螢幕',{exact:true}).waitFor();
     await p.locator('#full').click();await p.getByText('全螢幕',{exact:true}).waitFor();
   }
   await p.locator('#next').click();assert.equal(await p.locator('img').count(),0);await fits();
   await p.locator('[data-view=line1]').click();assert.equal(await p.locator('article').count(),1);
   assert.doesNotMatch(await p.locator('main').innerText(),/QA-LE-FC-A/);await fits();await shot('line1');
   await p.locator('[data-view=line2]').click();await fits();
   await p.locator('#rotate').click();assert.match(p.url(),/rotate=1/);
   await p.evaluate(()=>window.qaIntervals[0]());
   assert.equal(await p.locator('[aria-current=page]').getAttribute('data-view'),'all');
   await p.locator('[data-view=all]').click();
   offline=true;await p.evaluate(()=>dispatchEvent(new Event('online')));await p.locator('#notice').waitFor();await fits();
   offline=false;snapshot.orders.forEach(o=>{o.batches=[];o.quantity=null;});
   await p.evaluate(()=>dispatchEvent(new Event('online')));await p.locator('.empty').first().waitFor();
   await fits();await shot('idle');assert.equal(await p.locator('#notice').isVisible(),false);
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
   await office.locator('#rotate').click();await office.evaluate(()=>window.flipTest());
   assert.match(await office.locator('.bulletin').innerText(),/盤點/);
   await office.locator('[data-step=announcements]').click();
   assert.match(await office.locator('.bulletin').innerText(),/下一則/);
   assert.equal(await office.locator('img').count(),0);await checkOffice();
   await office.locator('#rotate').click();await office.evaluate(()=>window.flipTest());
   assert.match(await office.locator('.bulletin').innerText(),/盤點/);
   partial=true;await office.evaluate(()=>dispatchEvent(new Event('online')));
   await office.getByText('部分資料待更新').waitFor();assert.ok(await office.locator('.checks .brief').count());
   offline=true;await office.evaluate(()=>dispatchEvent(new Event('online')));
   await office.locator('#notice').waitFor();await checkOffice();
   partial=offline=false;await office.evaluate(()=>dispatchEvent(new Event('online')));
   await office.locator('.supply .brief').first().waitFor();
   await erp.evaluate(()=>localStorage.removeItem('lt'));await p.locator('#login').waitFor();
   await office.locator('#login').waitFor();assert.equal(await office.locator('.desk').count(),0);
   assert.doesNotMatch(await p.locator('body').innerText(),/QA-2601/);
   assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
   console.log(width,'PASS links, switching, overflow, network loss, recovery, logout, no writes',count);
   await ctx.close();
 }}finally{await browser.close();}
})();
