const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.QA_BROWSER_PATH,headless:true});
 try{
 for(const [width,height] of [[1440,960],[390,844],[1024,768],[768,1024]]){
 const p=await browser.newPage({viewport:{width,height},hasTouch:width<1300,serviceWorkers:'block'});
 const errors=[],writes=[];
 p.on('pageerror',error=>errors.push(error.message));
 p.setDefaultTimeout(3000);
 await p.route('**/*',route=>{
  const req=route.request(),url=new URL(req.url());
  if(req.method()==='POST'&&!url.pathname.startsWith('/api/usage/'))writes.push(url.pathname);
  const file=path.resolve('.'+(url.pathname==='/'?'/index.html':url.pathname));
  if(url.host==='qa.invalid'&&file.startsWith(process.cwd()+path.sep)&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
  return route.abort();
 });
 await p.goto('https://qa.invalid/',{waitUntil:'domcontentloaded'});
 await p.evaluate(()=>{
  document.getElementById('bootSplash')?.remove();
  document.getElementById('loginScreen').style.display='none';
  document.getElementById('app').style.display='flex';
  sessionStorage.setItem('usage-notice-v1','1');
  ROLE='warehouse';TOKEN='qa';CURRENT_TAB='orders';
  mats=[{id:'a',code:'QA-ONE',name:'QA品項',type:'成品',stock:10}];
  picks=[{id:'p',no:'QA-PICK',orderId:'b',date:'2026-12-31'}];inbounds=[{id:'i',no:'QA-IN',date:'2026-12-31'}];customers=[];orders=[{id:'b',no:'QA-123',productId:'a',qty:2,status:'待領料',customer:'公司',date:'2026-12-31'},
   {id:'c',no:'QA-789',product:'OTHER',qty:3,status:'生產中',customer:'客戶乙',date:'2026-12-31'}];
  document.getElementById('mainContent').innerHTML=renderOrders();
 });
 const results=await p.evaluate(async()=>{
  const main=document.getElementById('mainContent'),sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const checks=[];
  async function check(tab,id,render){
   CURRENT_TAB=tab;main.innerHTML=render();
   const input=main.querySelector('#'+id);
   if(!input)throw Error(id+' missing '+main.innerText.slice(-165));
   const start=input.dataset.findTotal;
   input.focus();
   const type=v=>{input.value=v;input.dispatchEvent(new InputEvent('input',{bubbles:true}));};
   const verify=(value,n)=>{
    if(!input.isConnected||document.activeElement!==input||input.value!==value||input.dataset.findTotal!==String(n)||input.hasAttribute('aria-busy'))
      throw Error([id,'expected',value,n,'got',input.value,input.dataset.findTotal,input.isConnected,document.activeElement.id].join(' '));
   };
   if(id==='co_search'){
    verify('',2);
    input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    type('注');input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,isComposing:true}));
    await sleep(145);verify('注',2);
    input.value='蝦皮乙';input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
    await sleep(155);verify('蝦皮乙',1);
    type('shptw111');await sleep(150);verify('shptw111',1);
    if(!main.innerText.includes('SHPTW111')||main.innerText.includes('SHPTW222'))throw Error('wrong C-order');
    type('shptw');await sleep(145);verify('shptw',2);
    type('shptw22');input.setSelectionRange(3,3);await sleep(150);verify('shptw22',1);
    if(input.selectionStart!==3)throw Error('caret lost');
   }
   type('a');type('qa-no-hit-879');if(id==='videoSearch')refreshLiveHistory('videos');await sleep(155);verify('qa-no-hit-879',0);
   type('');await sleep(20);verify('',start);
   checks.push(id);
  }
  ROLE='vic';window._coreLoaded=true;
  window._cordersLoaded=true;window._cordersLoadedAt=Date.now();
  window.corders=['111','222'].map((v,i)=>({id:v,no:'SHPTW'+v,shopeeNo:'SHP'+v,buyer:i?'蝦皮乙':'蝦皮甲',qty:1,status:'出貨中',created:'2026-12-31',matCode:'QA-'+v}));
  DATA_LOAD_MODE.corders=DATA_LOAD_MODE.stocklog=DATA_LOAD_MODE.notes='all';
  await check('corders','co_search',()=>renderCorders(true));
  let loads=0;DATA_LOAD_MODE.corders='recent';
  loadCorders=async opts=>{
   if(!opts.skipAutoComplete||!opts.preserveOnError||opts.mode!=='all')throw Error('unsafe history');
   loads++;await sleep(130);window.corders.push({id:'333',no:'SHPTW333',status:'已完成',created:'2024-01-01',qty:1});
   DATA_LOAD_MODE.corders='all';
  };
  const co=main.querySelector('#co_search');
  for(const q of ['S','SH','SHPTW3']){co.value=q;co.dispatchEvent(new InputEvent('input',{bubbles:true}));}
  await sleep(310);
  co.value='SHPTW333';co.dispatchEvent(new InputEvent('input',{bubbles:true}));
  await sleep(360);
  if(loads!==1||co.dataset.findTotal!=='1'||!main.innerText.includes('SHPTW333')||document.activeElement!==co)throw Error('history '+loads+' '+co.dataset.findTotal);
  await check('customers','custSearch',renderCustomers);
  await check('stocklog','slSearch',renderStockLog);
  _notesLoaded=true;
  await check('notes','noteQ',renderNotes);
  inventoryReportState().data={start:'2026-12-01',end:'2026-12-31',rows:[{sku:'QA-123'}],transactions:[]};
  await check('inventory','periodQuery',renderInventoryPeriodReport);
  for(const [sub,id] of [['pending','qcPendingSearch-inbound'],['order_qc','qcPendingSearch-orders'],['inspect','qcHistorySearch']]){
   QC_SUB=sub;_qcInspectionsLoaded=true;_qcInspectionsScope='all';await check('qc',id,renderQCTab);
  }
  _videoLibraryFallbackState.loaded=true;_supabaseVideoLibraryState.loaded=true;videoLibraryFallbackRows=[{title:'QA-Video',category:'QA',source:'QA',type:'test',url:'https://qa.invalid/'}];
  mediaSubtab='library';await check('videos','videoSearch',renderMediaHub);
  mediaSubtab='schedule';await check('videos','marketingSearch',renderMediaHub);
  productionQueue={owner:TOKEN,role:ROLE,filters:{q:'',draft:'',stage:'全部'},total:0,missing:[],rows:[]};
  scheduleOwner={token:TOKEN,role:ROLE};scheduleReadAt='2026-12-31';supplyLoaded=true;
  for(const [sub,id] of [['orders','progressOrderSearch'],['supply','supplySearch'],['legacy','scheduleQuery'],['productionQueue','queueSearch']]){
   progressCenterView=sub;await check('schedule',id,renderProgressCenter);
  }
  CURRENT_TAB='purchaseLedger';
  window.fetch=async(url,opts)=>{
   if(opts?.method&&opts.method!=='GET')throw Error('non-read');
   return Response.json({ok:true,periods:['2026-12'],batch:{source_hash:'qa',payload:{rows:[]}},mappings:[],materials:[],complete:true,transactions:[],rows:[{sku:'QA-123',name:'sample',warehouse:'A'}]});
  };
  purchaseLedgerChange('sub','mapping');await loadPurchaseLedger();
  await check('purchaseLedger','pl-search',renderPurchaseLedger);
  purchaseLedgerChange('sub','monthly');await sleep(60);
  await check('purchaseLedger','pl-monthly-search',renderPurchaseLedger);
  return checks;
 });
 assert.equal(results.length,16);
 assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
 console.log('PASS',width,height,results.length,'live filters, IME, history, caret, backspace, clear, zero business writes');
 await p.close();
 }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});