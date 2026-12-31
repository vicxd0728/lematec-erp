// Run from a packaged directory. No external network or production orders.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.QA_BROWSER_PATH,headless:true,args:['--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
 try{
  for(const [width,height] of [[1440,960],[390,844],[1024,768],[768,1024]]){
   const p=await browser.newPage({viewport:{width,height},hasTouch:width<1300,serviceWorkers:'block'});
   const errors=[],writes=[];
   p.on('pageerror',err=>errors.push(err.message));
   await p.route('**/*',route=>{
    const req=route.request(),u=new URL(req.url()),file=path.resolve('.'+(u.pathname==='/'?'/index.html':u.pathname));
    if(req.method()!=='GET'){writes.push(u.pathname);return route.abort();}
    if(u.host==='qa.invalid'&&file.startsWith(process.cwd()+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
    return route.abort();
   });
   await p.goto('https://qa.invalid/',{waitUntil:'domcontentloaded'});
   const results=await p.evaluate(async()=>{
    document.getElementById('bootSplash')?.remove();
    document.getElementById('loginScreen').style.display='none';
    document.getElementById('app').style.display='flex';
    sessionStorage.setItem('usage-notice-v1','1');
    ROLE='warehouse';TOKEN='qa';CURRENT_TAB='orders';
    customers=[];mats=[{id:'a',code:'QA-ONE',name:'品項',type:'成品',stock:10}];picks=[];inbounds=[];
    orders=[{id:'b',no:'QA-123',productId:'a',qty:2,status:'待領料',customer:'公司',date:'2026-12-31'}];
    const main=document.getElementById('mainContent');
    main.innerHTML=renderOrders();
    const input=document.querySelector('#ordSearchQ');
    input.value='ｑＡ-１２３';input.dispatchEvent(new Event('input',{bubbles:true}));
    document.querySelector('#orderSubmitSearch').click();
    const start=performance.now();
    while(input.getAttribute('aria-busy')==='true'&&performance.now()-start<2000)await new Promise(requestAnimationFrame);
    if(input!==document.querySelector('#ordSearchQ')||input.getAttribute('aria-busy')!=='false'||input.dataset.findTotal!=='1')throw Error('real submit count');
    await new Promise(requestAnimationFrame);
    const el=document.createElement('input');main.replaceChildren(el);
    const data=Array.from({length:20000},(_,i)=>'SKU-'+i);
    let draws=0,completed=0;
    erpSearch.bind(el,()=>{draws++;const matches=erpSearch.matcher(el.value);el.dataset.findTotal=data.filter(x=>matches(x,'組裝')).length;completed=performance.now();});
    const t=performance.now();
    for(const c of 'ｓＫＵ-19999 組裝'){el.value+=c;el.dispatchEvent(new Event('input',{bubbles:true}));}
    while(el.hasAttribute('aria-busy')&&performance.now()-t<1700)await new Promise(requestAnimationFrame);
    const ms=Math.round(completed-t),frame=Math.round(performance.now()-t);
    const banner=document.querySelector('[data-search-notice]'),rect=banner.getBoundingClientRect();
    return {frame,ms,draws,count:el.dataset.findTotal,status:banner.textContent,fits:rect.left>=0&&rect.right<=innerWidth};
   });
   assert.equal(results.draws,2);assert.equal(results.count,'1');assert.equal(results.status,'符合 1 筆');assert.ok(results.fits&&results.ms>0&&results.ms<1000,JSON.stringify(results));
   assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
   console.log('PASS',width,height,JSON.stringify(results));
   await p.close();
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
