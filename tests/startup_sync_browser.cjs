// Offline Chrome. Point cwd at a packaged ERP. Use ERP_QA_BASELINE=1 for the V605 comparison.
const fs=require('node:fs'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const baseline=process.env.ERP_QA_BASELINE==='1';
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{
 for(const [width,height] of [[1440,900],[390,844],[820,1180],[1180,820]]){
  const page=await browser.newPage({viewport:{width,height},isMobile:width<1000,hasTouch:width<1200,serviceWorkers:'block'});
  page.setDefaultTimeout(30000);
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{
   const req=r.request(),url=new URL(req.url()),file=url.pathname==='/'?'index.html':url.pathname.slice(1);
   if(req.method()!=='GET')writes.push(url.pathname);
   if(req.method()==='GET'&&url.hostname==='lematec-erp.pages.dev'&&fs.existsSync(file)&&fs.statSync(file).isFile())return r.fulfill({path:file});
   return r.abort();
  });
  await page.clock.setFixedTime(new Date('2026-12-29T01:00:00Z'));
  await page.goto('https://lematec-erp.pages.dev/',{waitUntil:'domcontentloaded',timeout:60000});
  const result=await page.evaluate(async prior=>{
   const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
   const ok=(b,m)=>{if(!b)throw Error(m)};
   const settle=ms=>new Promise(r=>setTimeout(r,ms));
   const main=$('#mainContent'),records={},times={};
   const read=s=>$(s).textContent.replace(/\s+/g,' ').trim();
   $('#bootSplash')?.remove();TOKEN='fixture';ROLE='warehouse';window._coreLoaded=true;

   const id=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
   const code=i=>'Y-QA-'+String(i).padStart(4,'0');
   mats=supabaseInventoryMats=Array.from({length:2060},(_,i)=>({id:id(i),notionId:id(i),name:'測試接頭 '+i,type:i<478?'成品':'零件',code:code(i),stock:20,safe:2,source:'supabase'}));
   _supabaseInventoryState={loaded:true,ts:Date.now(),count:mats.length};
   boms=Array.from({length:1616},(_,i)=>({parentId:id(i%478),childId:id(478+i%1582),qty:i%2?1:0.0085}));
   orders=Array.from({length:700},(_,i)=>({id:id(i+3000),no:'ORD-'+i,customer:'合成客戶',productId:id(i),product:code(i),qty:10,status:'生產中',created:todayStr(),orderType:'國內'}));
   picks=orders.map((o,i)=>({id:id(i+4000),no:'PK-'+i,orderId:o.id,product:o.product,status:i%11===0?ORDER_RETURN_REQUEST_STATUS:'已領料',qty:1,date:todayStr(),items:[{matId:id(i+700),qty:1,pickedQty:1}]}));
   inbounds=orders.map((o,i)=>({id:id(i+5000),supabaseId:id(i+5000),no:'IB-'+i,matId:id(i),matCode:code(i),matName:mats[i].name,qty:i+1,supplier:'合成廠商',date:todayStr(),qcStatus:i%4===3?'待品檢':i%4===2?'品檢不合格':'品檢通過',stStatus:i%4===3?'待入庫':i%4===2?'退回':'已入庫'}));
   window._PICK_DATE='0';window._picksLoaded=true;window._inboundsLoaded=true;
   inboundListFilters().date='0';
   _qcInspectionsLoaded=true;_qcInspectionsScope='all';QC_DATE='0';QC_SUB='inspect';QC_KIND='all';QC_FILTER='all';
   window._qcInspections=orders.map((o,i)=>({id:id(6000+i),no:'QC-'+i,orderRef:i%4===0?'IB-'+i:i%4===1?'MAN-'+i:o.no,result:i%7?'通過':'不通過',qtyAct:3,qtyReq:3,qtyBad:i%7?0:1,date:todayStr(),matCode:o.product,inspector:'測試'}));
   const materialInput=mats,edgeInput=boms,pickingInput=picks,orderInput=orders;
   const stats={nav:0,materials:0,bom:0,core:0,saves:0,reads:0,draws:{},pauses:[],trace:[]};
   let appDone,delay=45;
   const navigation=buildNav,render=renderTab,cache=saveAppCache,start=startApp;
   const observer=new PerformanceObserver(list=>{for(const t of list.getEntries())longest=Math.max(longest,Math.round(t.duration))});
   let longest=0;observer.observe({type:'longtask'});
   const begin=performance.now(),elapsed=since=>Math.round(performance.now()-since);
   buildNav=()=>{stats.nav++;navigation()};
   renderTab=tab=>{
    stats.draws[tab]=(stats.draws[tab]||0)+1;
    const at=performance.now();render(tab);if(tab==='picking')stats.trace.push(['dom',elapsed(at)]);
   };
   saveAppCache=()=>{stats.saves++;cache()};
   startApp=()=>appDone=start();
   const noop=()=>{},quiet=async()=>{};
   startCronNotice=initOnlineTracking=startLoginAudit=initAutoSync=updateLiveClock=schedulePendingNoteNotification=noop;
   flushReliableMirrorQueues=quiet;readPendingBomNotionMirrors=()=>[];
   notionAPI=async(method,route)=>{ok(method==='GET'&&route==='databases/'+DB.materials,'unexpected auth');return {object:'database',id:'fixture'}};
   readPicks=async()=>{stats.reads++;const at=performance.now();await settle(delay);stats.trace.push(['read',elapsed(at)]);picks=pickingInput;markLoaded('picks')};
   readInbounds=async()=>markLoaded('inbounds');
   loadNotes=async()=>{markLoaded('notes');return []};
   loadCorders=async()=>markLoaded('corders');
   loadAnnouncesOnly=async()=>markLoaded('announces');
   let readiness=0;loadOrderReadiness=async()=>{readiness++};
   waitMs=async ms=>{stats.pauses.push(ms);await settle(ms)};
   const queue=queueBackgroundDataRefresh;
   let pending;
   queueBackgroundDataRefresh=tabs=>{pending=tabs};
   dbQueryAll=async key=>{
    ok(key===DB.orders,'unexpected data');stats.core++;await settle(35);
    return orderInput.map(o=>({id:o.id,properties:{'成品':{relation:[{id:o.productId}]},'訂購數量':{number:o.qty},'狀態':{select:{name:o.status}},'訂單號':{title:[{plain_text:o.no}]}}}));
   };
   fetchWorkerInventoryVersions=async()=>{await settle(15);return {inventory:'a'.repeat(24),bom:'b'.repeat(24),checkedAt:Date.now()}};
   fetchWorkerInventoryMaterials=async revision=>{
    stats.materials++;await settle(25);
    supabaseInventoryMats=materialInput;
    _supabaseInventoryState={loaded:true,running:false,count:materialInput.length,ts:Date.now()};
    return materialInput;
   };
   fetchWorkerInventoryBomRows=async()=>{
    stats.bom++;
    return edgeInput.map((b,i)=>({id:'e'+i,parent_notion_page_id:b.parentId,child_notion_page_id:b.childId,quantity:b.qty}));
   };
   window._coreLoaded=false;TOKEN='';ROLE='';
   mats=[];orders=[];boms=[];picks=[];supabaseInventoryMats=[];_supabaseInventoryState={loaded:false,running:false};
   localStorage.removeItem(CACHE_KEY);
   $('#app').style.display='none';$('#loginScreen').style.display='flex';
   $('#roleSelect').value='warehouse';$('#tokenInput').value='ntn_synthetic_offline';
   await login();ok(!!appDone,'no start '+$('#loginAlert').textContent);await appDone;
   stats.loginMs=elapsed(begin);
   ok(window._coreLoaded&&_bomDataReady&&orders.length===700&&boms.length===1616&&mats.length===2060,'core');
   ok(ROLE==='warehouse'&&CURRENT_TAB==='dashboard','home');
   records.dashboard=read('#mainContent');records.nav=read('#roleNav');
   records.core=JSON.parse(localStorage.getItem(CACHE_KEY));
   delete records.core.ts;delete records.core.coreDataVersions.checkedAt;
   stats.cold={...stats.draws,saves:stats.saves,nav:stats.nav,materials:stats.materials,waits:stats.pauses.length};
   if(!prior)ok(stats.nav===1&&stats.materials===1&&stats.bom===1&&stats.draws.dashboard<=2,'redundant login work '+JSON.stringify(stats.cold));
   const bg=async tabs=>{
    const set=window.setTimeout;let run;
    window.setTimeout=(fn,ms,...args)=>ms===900?(run=fn,9999):set(fn,ms,...args);
    try{await queue(tabs)}finally{window.setTimeout=set}
    ok(!!run,'missing background trigger');await run();
   };
   await bg(pending);
   const pre=[stats.saves,stats.draws.dashboard,stats.pauses.length];await bg(['orders']);
   stats.freshBackground=[stats.saves-pre[0],stats.draws.dashboard-pre[1],stats.pauses.length-pre[2]];
   if(!prior)ok(stats.freshBackground.every(v=>!v),'no-op background refresh');
   const beforeOrders=readiness;await bg([]);ok(readiness===beforeOrders+1,'missing readiness check');
   window._lastRefresh=0;
   const t=performance.now();stats.pauses=[];const prev=stats.draws.dashboard;
   await refreshAll(false);stats.syncMs=elapsed(t);stats.syncDraws=stats.draws.dashboard-prev;
   ok(stats.core===2&&stats.bom===1,'revision reuse');
   records.synced=read('#mainContent');
   const c=stats.materials;
   await refreshAll(true);
   ok(stats.core===3&&stats.bom===2&&stats.materials===c+1,'manual sync must fetch');
   // Measure the same picking transition as the landscape anomaly.
   ROLE='vic';CURRENT_TAB='inventory';buildNav();renderTab('inventory');await settle(70);
   stats.trace=[];window._picksLoadedAt=0;
   for(const [name,fn] of [['remember',rememberListPosition],['nav',keepActiveNavTabVisible],['restore',restoreListPosition]]){
    const wrap=(...args)=>{const at=performance.now();const result=fn(...args);stats.trace.push([name,elapsed(at)]);return result};
    if(name==='remember')rememberListPosition=wrap;
    if(name==='nav')keepActiveNavTabVisible=wrap;
    if(name==='restore')restoreListPosition=wrap;
   }
   const scroll=Object.getOwnPropertyDescriptor(Element.prototype,'scrollTop');
   Object.defineProperty(main,'scrollTop',{get:()=>scroll.get.call(main),set:y=>{
    const at=performance.now();scroll.set.call(main,y);stats.trace.push(['scroll',elapsed(at)]);
   },configurable:true});
   const clickTab=tab=>all('#roleNav .tab-btn')[ROLES[ROLE].tabs.indexOf(tab)].click();
   const t0=performance.now();clickTab('picking');const switchMs=elapsed(t0);
   const layout=performance.now();void main.offsetHeight;const layoutMs=elapsed(layout);
   await window._operationalReads.picks.promise;
   const final=performance.now();void main.offsetHeight;
   if(!prior)ok(stats.trace.every(([k,ms])=>k!=='scroll'),'untouched list forced a scroll');
   stats.coldPick={total:elapsed(t0),switchMs,layoutMs,finalLayout:elapsed(final),trace:stats.trace.slice()};
   ok($('.picking-list-table')&&read('#mainContent').includes('PK-0'),'picking');
   records.picking=read('#mainContent');
   const input=$('#pickingSearch');input.focus();input.value='y-qa-0699';input.dispatchEvent(new Event('input'));await settle(175);
   await autoSyncTick();
   ok(input.isConnected&&document.activeElement===input&&stats.core===3,'protected entry');
   input.blur();await settle(40);
   window._lastRefresh=0;const n=stats.draws.picking,at=performance.now();
   await refreshAll(false);stats.pickRefresh={ms:elapsed(at),renders:stats.draws.picking-n};
   ok(stats.core===4&&read('#mainContent').includes('PK-699'),'refresh filtered rows');
   records.filtered=read('#mainContent');
   // Large pick history. Confirm the first and final result remain accessible.
   const many=Array.from({length:5000},(_,i)=>({...pickingInput[i%700],id:id(30000+i),no:'PK-LARGE-'+i}));
   picks=many;window._PICK_Q='';window._PICK_PAGE=1;
   const large=performance.now();renderTab('picking');void main.offsetHeight;
   stats.largeMs=elapsed(large);
   ok(read('#pickingResults').includes('PK-LARGE-0'),'first');
   const last=$('#pickingSearch');
   last.value='PK-LARGE-4999';last.dispatchEvent(new Event('input'));last.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
   records.last=read('#pickingResults');ok(records.last.includes('PK-LARGE-4999'),'last');
   await settle(100);stats.longest=longest;observer.disconnect();
   stats.trace=[];
   delete main.scrollTop;
   clickTab('inventory');
   const box=()=>$('.inventory-scroll-table');
   const position=()=>[main.scrollTop,box().scrollTop,box().scrollLeft];
   main.scrollTop=350;box().scrollTop=600;box().scrollLeft=55;
   // Switch immediately, without waiting for the browser to dispatch scroll events.
   const saved=position();
   ok(saved.some(Boolean),'not scrollable');
   clickTab('picking');ok(main.scrollTop===0,'wrong start');
   clickTab('inventory');
   ok(JSON.stringify(saved)===JSON.stringify(position()),'lost scroll '+saved+' vs '+position());
   stats.trace=undefined;
   return {times:stats,records};
  },baseline);
  const hash=crypto.createHash('sha256').update(JSON.stringify(result.records)).digest('hex');
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  console.log(JSON.stringify({width,hash,times:result.times,writes:0}));
  await page.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e.stack.slice(0,640));process.exitCode=1});
