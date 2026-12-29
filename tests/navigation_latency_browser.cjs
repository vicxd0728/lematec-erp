// Offline Chrome. Point cwd at a packaged ERP. Use ERP_QA_BASELINE=1 for the V604 comparison.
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
  await page.goto('https://lematec-erp.pages.dev/');
  const result=await page.evaluate(async prior=>{
   const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
   const ok=(b,m)=>{if(!b)throw Error(m)};
   const settle=ms=>new Promise(r=>setTimeout(r,ms));
   const main=$('#mainContent'),records={},times={};
   const read=s=>$(s).textContent.replace(/\s+/g,' ').trim();
   const measure=fn=>{const start=performance.now();fn();void document.body.offsetHeight;return Math.round(performance.now()-start)};
   const draw=tab=>{CURRENT_TAB=tab;renderTab(tab)};
   $('#bootSplash')?.remove();TOKEN='fixture';ROLE='warehouse';window._coreLoaded=true;
   $('#loginScreen').style.display='none';$('#app').style.display='flex';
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
   const nav={},draws={},baseRender=renderTab;
   renderTab=function(tab){draws[tab]=(draws[tab]||0)+1;return baseRender(tab)};
   markLoaded('picks');markLoaded('inbounds');
   const realOrders=orders;
   let calls=0;
   const slowRead=async name=>{
    calls++;await settle(45);markLoaded(name);
   };
   readPicks=()=>slowRead('picks');readInbounds=()=>slowRead('inbounds');
   CURRENT_TAB='dashboard';
   for(const cold of [false,true]){
    for(const tab of ['picking','inbound','qc','inventory']){
     ROLE='vic';
     const source=tab==='picking'?'picks':tab==='inventory'?'':'inbounds';
     if(cold&&!source)continue;
     if(cold)window['_'+source+'LoadedAt']=0;
     const start=performance.now(),before=calls;draws[tab]=0;
     switchTab(tab);void main.offsetHeight;
     await Promise.resolve();await Promise.resolve();
     if(cold)await window._operationalReads[source].promise;
     await Promise.resolve();await Promise.resolve();
     void main.offsetHeight;
     const k=tab+(cold?'Cold':'Warm');
     nav[k]={ms:Math.round(performance.now()-start),renders:draws[tab],reads:calls-before};
     records[k]=read('#mainContent').replace(/\s+/g,' ');
     ok(main.children.length>0&&calls-before===Number(cold),'reads '+k);
     if(!prior)ok(draws[tab]===(cold?2:1),'renders '+k+' '+draws[tab]);
     await settle(65);
    }
   }
   const versions={inventory:'v-A',bom:'b-A',checkedAt:Date.now()};
   _coreDataVersions=versions;
   const steps=[];
   fetchWorkerInventoryVersions=async()=>{steps.push('versions');await settle(80);steps.push('versionsDone');return versions};
   dbQueryAll=async key=>{ok(key===DB.orders,'unexpected database');steps.push('orders');await settle(105);return realOrders.map(o=>({id:o.id,properties:{'成品':{relation:[{id:o.productId}]},'訂購數量':{number:o.qty}}}))};
   readPendingBomNotionMirrors=()=>[];
   const start=performance.now();await loadCoreEssentials();
   nav.core={ms:Math.round(performance.now()-start),steps};
   if(!prior)ok(steps.indexOf('orders')<steps.indexOf('versionsDone'),'independent reads overlap');
   ok(orders.length===700&&orders.every((o,i)=>o.product===code(i)&&o.qty===10),'core material mapping');
   records.core=orders.map(o=>[o.id,o.product,o.qty]);
   const edges=boms.map((b,i)=>({parent_sku:code(i%478),child_sku:code(478+i%1582),quantity:b.qty}));
   window._fullBomAudit={...buildFullBomAuditReport(mats,edges),q:'',status:'all',type:'all',sort:'sku',page:1};
   renderFullBomAuditDialog();$('#modalBg').classList.add('open');
   const input=$('#fullBomAuditSearch'),box=$('#fullBomAuditResults');input.focus();
   nav.query=[];
   for(const q of ['y-qa-20','y-qa-2059','Y-Qa-20','接頭 147','y-qa-','未存在','Y-QA-0699','','Y-QA-2059']){
    await settle(95); // measure separate queries, not a burst
    input.value=q;
    const now=performance.now();input.dispatchEvent(new Event('input',{bubbles:true}));
    while(box.inert&&performance.now()-now<1500)await settle(2);
    void box.offsetHeight;
    nav.query.push(Math.round(performance.now()-now));
    ok(!box.inert&&document.activeElement===input,'BOM input '+q);
    records['q'+q]=read('#fullBomAuditResults');
   }
   ok(records['qY-QA-2059'].includes(code(1581%478)),'child lookup');
   if(!prior){
    input.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
    input.value='接';input.dispatchEvent(new Event('input'));await settle(75);
    ok(box.inert&&read('#fullBomAuditResults')===records['qY-QA-2059'],'BOM composition');
    input.value='接頭';input.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));
    input.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
    ok(!box.inert&&box.querySelectorAll('details').length===50,'BOM Enter');
    input.value='y-qa-20';input.dispatchEvent(new Event('input'));setFullBomAuditFilter('status','has_bom');
    const filtered=box.textContent;await settle(150);
    ok(!box.inert&&box.textContent===filtered,'filter conflict');
    let finish;
    fetchFullBomAuditSnapshot=()=>new Promise(resolve=>{finish=resolve});
    const delayed=auditAllBomInventory();
    $('#modalInner').textContent='other dialog';finish({materials:mats,bomRows:edges});
    await delayed;
    ok($('#modalInner').textContent==='other dialog','stale modal result');
    closeModal();
    let release,attempts=0;
    readInbounds=()=>{attempts++;return new Promise(resolve=>{release=resolve})};
    window._inboundsLoadedAt=0;
    switchTab('inbound');switchTab('qc');
    await Promise.resolve();
    ok(attempts===1&&window._operationalReads.inbounds.loading,'shared read');
    const done=window._operationalReads.inbounds.promise;
    switchTab('picking');const at=draws.picking;release();await done;await settle(30);
    ok(CURRENT_TAB==='picking'&&draws.picking===at&&!$('#inboundResults'),'late navigation');
    readInbounds=async()=>{throw new Error('test unavailable')};
    switchTab('inbound');
    await window._operationalReads.inbounds.promise.catch(()=>{});
    ok(read('#mainContent').includes('test unavailable')&&!window._operationalReads.inbounds.loading,'missing error');
    readInbounds=()=>slowRead('inbounds');
    await retryOperationalRead('inbounds');
    ok(!read('#mainContent').includes('test unavailable')&&isFresh('inbounds'),'retry');
   }
   return {times:nav,records};
  },baseline);
  if(process.env.ERP_QA_OUTPUT){
   fs.mkdirSync(process.env.ERP_QA_OUTPUT,{recursive:true});
   fs.writeFileSync(process.env.ERP_QA_OUTPUT+'/nav-'+width+'.json',JSON.stringify(result.records));
  }
  const hash=crypto.createHash('sha256').update(JSON.stringify(result.records)).digest('hex');
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  console.log(JSON.stringify({width,hash,times:result.times,writes:0}));
  await page.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e.stack.slice(0,640));process.exitCode=1});
