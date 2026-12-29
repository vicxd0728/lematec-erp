// Offline Chrome. Point cwd at a packaged ERP. Use ERP_QA_BASELINE=1 for the V603 comparison.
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
  await page.goto('https://lematec-erp.pages.dev/');
  const result=await page.evaluate(async baseline=>{
   const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
   const ok=(b,m)=>{if(!b)throw Error(m)};
   const settle=ms=>new Promise(r=>setTimeout(r,ms));
   const main=$('#mainContent'),records={},times={};
   const read=s=>$(s).textContent.replace(/\s+/g,' ').trim();
   const measure=fn=>{const start=performance.now();fn();void document.body.offsetHeight;return Math.round(performance.now()-start)};
   const draw=tab=>{CURRENT_TAB=tab;renderTab(tab)};
   $('#bootSplash')?.remove();TOKEN='fixture';ROLE='warehouse';window._coreLoaded=true;
   $('#loginScreen').style.display='none';$('#app').style.display='flex';loadTabData=()=>new Promise(()=>{});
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
   async function type(name,input,box,word){
    input.focus();let redraws=0,work=0;
    const mo=new MutationObserver(()=>redraws++);mo.observe(box,{childList:true});
    const start=performance.now();
    for(const ch of word){
     work+=measure(()=>{input.value+=ch;input.dispatchEvent(new Event('input',{bubbles:true}))});
     await settle(25);
    }
    if(!baseline&&name!=='bom')ok(box.inert,name+' busy');
    for(let i=0;i<60&&box.inert;i++)await settle(15);
    void box.offsetHeight;mo.disconnect();
    ok(!box.inert&&document.activeElement===input&&input.selectionStart===word.length,name+' focus');
    times[name]={redraws,work,elapsed:Math.round(performance.now()-start)};
    if(!baseline)ok(redraws<word.length,name+' coalescing');
   }
   for(const tab of ['picking','inbound']){
    draw(tab);const field=$('#'+tab+'Search'),box=$('#'+tab+'Results');
    const head=tab==='picking'?'#pickingStatusFilters':'#inboundStatusCounts';
    records[tab+'All']=read(head);
    await type(tab,field,box,'y-qa-0699');
    records[tab]=[read(head),read('#'+box.id)];
    ok(records[tab][1].includes(tab==='picking'?'PK-699':'IB-699'),tab+' tail');
    field.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));field.value='輸入中';field.dispatchEvent(new Event('input'));
    times[tab].imeStable=read('#'+box.id)===records[tab][1]; if(!baseline)ok(times[tab].imeStable,'IME');
    field.value='';field.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true}));field.dispatchEvent(new Event('input'));await settle(200);
    ok(read(head)===records[tab+'All'],tab+' clear');
    if(!baseline){
     field.value='no-match';field.dispatchEvent(new Event('input'));
     field.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true}));
     ok(!box.inert&&!read('#'+box.id).includes(tab==='picking'?'PK-699':'IB-699'),'Enter');
     field.value='pending';field.dispatchEvent(new Event('input'));
     draw(tab==='picking'?'inbound':'picking');await settle(160);
     ok(!field.isConnected&&!$('#'+box.id),'late callback');
    }
   }
   ROLE='qc';
   const ids=()=>all('.qc-work-table [data-qc-id],.qc-work-table [data-inbound-id]').map(e=>e.dataset.qcId||e.dataset.inboundId);
   times.qc=[];
   for(let i=0;i<3;i++){times.qc.push(measure(()=>draw('qc')));await settle(30)}
   const visible=ids().length;
   if(!baseline){
    ok(visible===200,'QC visible '+visible);
    const controls=['order','inbound','manual','legacy'];
    ok(controls.every(kind=>all('[data-qc-pager="'+kind+'"]').length===2),'QC pagers');
    ok(all('[data-qc-pager]').every(p=>p.scrollWidth<=p.clientWidth+1),'pager width');
    const change=(kind,n)=>{const s=$('[data-qc-pager="'+kind+'"] select');s.value=String(n);s.dispatchEvent(new Event('change',{bubbles:true}))};
    change('order',7);ok(ids().includes(id(6699)),'last QC page');
    change('manual',4);ok(ids().includes(id(6699)),'independent QC pages');
    for(const kind of controls){const select=$('[data-qc-pager="'+kind+'"] select');select.value='0';select.dispatchEvent(new Event('change',{bubbles:true}))}
   }
   records.qc=ids();
   ok(records.qc.length===1050&&new Set(records.qc).size===1050,'history count '+records.qc.length);
   $('#qcHistorySearch').value='qc-699';applyQCHistorySearch();
   ok(ids().length===1&&ids()[0]===id(6699),'QC last');
   resetQCHistoryFilters();QC_FILTER='fail';draw('qc');records.qcFailed=all('.qc-work-table').map(t=>t.closest('.panel').querySelector('.badge').textContent);
   QC_SUB='pending';draw('qc');records.pending=read('.qc-pending-results');
   ROLE='vic';draw('inventory');
   const edges=boms.map((b,i)=>({parent_sku:code(i%478),child_sku:code(478+i%1582),quantity:b.qty}));
   window._fullBomAudit={...buildFullBomAuditReport(mats,edges),q:'',status:'all',type:'all',sort:'sku',page:1};
   renderFullBomAuditDialog();$('#modalBg').classList.add('open');
   const audit=window._fullBomAudit;
   records.bomTotals=[audit.bomParents,audit.bomRows,audit.rows.length];
   await type('bom',$('#fullBomAuditSearch'),$('#fullBomAuditResults'),'y-qa-2059');
   records.bom=read('#fullBomAuditResults');
   ok(records.bom.includes('Y-QA-2059')&&records.bom.includes(code(1581%478)),'BOM parent and child');
   setFullBomAuditFilter('status','has_bom');records.bomParents=read('#fullBomAuditResults');
   ok(audit.rows.length===2060&&audit.bomRows===1616,'BOM totals');
   return {times,records,visible};
  },baseline);
  const hash=crypto.createHash('sha256').update(JSON.stringify(result.records)).digest('hex');
  if(!baseline&&process.env.ERP_QA_OUTPUT){
   fs.mkdirSync(process.env.ERP_QA_OUTPUT,{recursive:true});
   await page.evaluate(()=>{document.getElementById('modalBg').classList.remove('open');ROLE='qc';QC_SUB='inspect';QC_FILTER='all';CURRENT_TAB='qc';renderTab('qc')});
   await page.locator('[data-qc-pager]').first().evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
   await page.screenshot({path:process.env.ERP_QA_OUTPUT+'/qc-'+width+'.png'});
  }
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
  console.log(JSON.stringify({width,hash,visible:result.visible,times:result.times,writes:0}));
  await page.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e.stack.slice(0,640));process.exitCode=1});
