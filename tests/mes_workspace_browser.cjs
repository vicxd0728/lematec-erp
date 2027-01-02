// Exercise the actual Pages assets and local Worker fixture. No network passthrough.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const scenario=require('./mes_projection.cjs');
const out=process.env.QA_SHOTS||fs.mkdtempSync(path.join(require('node:os').tmpdir(),'mes-ui-'));
fs.mkdirSync(out,{recursive:true});
const packed=fs.existsSync('manager/index.html')&&fs.existsSync('workstation/index.html');
const read=name=>fs.readFileSync(name,'utf8');
const csp=read('_headers').split('/mes/*')[1].split('Content-Security-Policy: ')[1].split(/\r?\n/)[0];
(async()=>{
 const br=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{for(const [width,height] of [[1440,980],[390,844],[820,1180],[1180,820]]){
  let f=await scenario();
  const ctx=await br.newContext({viewport:{width,height},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'});
  try{
   const p=await ctx.newPage(),errors=[],writes=[],reads=[];
   const simulated=[];
   const caseWrites=[];
   let allowDispatch=false;
   p.setDefaultTimeout(11000);
   p.setDefaultNavigationTimeout(25000);
   p.on('pageerror',err=>{console.log(err.message);errors.push(err.message);});
   let role='vic',broken='',pin=true,conflict=false,short=false,coreFailure=false;
   // Run the actual ERP login restore, startApp, refreshAll and navigation. Hold unrelated
   // preload work open to prove that opening a task never depends on dashboard data.
   const boot=()=>'<script>('+function (data){
    const noop=()=>{},quiet=async()=>{};
    initOnlineTracking=startLoginAudit=preloadSupabaseInventoryForDisplay=initAutoSync=queueBackgroundDataRefresh=saveAppCache=noop;
    loadNotes=flushReliableMirrorQueues=loadTabData=loadOrderReadiness=quiet;
    hydrateAppCache=()=>false;
    loadRoleComplements=()=>new Promise(resolve=>{window.releaseExtras=resolve;});
    loadCoreEssentials=async()=>{
     if(data.coreFailure){data.coreFailure=false;throw Error('QA core unavailable');}
     orders=data.rows;
     for(const k of ['core','inbounds','leaves','notes','corders','picks','customers'])markLoaded(k);
    };
    orderIdentityRead=async()=>({picks:[],rows:[]});
    resolveOrderPickPlan=o=>({prod:{code:o.matCode},items:[{id:'qa',code:'QA-07',stock:60,needed:100}],production:true});
    orderTimelineNotion=async(_,endpoint)=>{
     const id=endpoint.split('/').pop(),o=orders.find(r=>r.id===id);window.qaTimelineId=id;
     return {id,object:'page',properties:{'訂單號':{title:[{plain_text:o.no}]},'狀態':{select:{name:o.status}},'訂購數量':{number:o.qty}}};
    };orderTimelineQuery=async()=>[];
    pickingWorkerRequest=async()=>({rows:[]});
   }.toString()+')('+JSON.stringify({coreFailure,rows:[f.other,f.customer,f.source.id].map((id,i)=>({
    id,no:i===2?f.source.number:'QA-018',qty:100,status:short?'待領料':'生產中',matCode:i?'QA-FLT':'QA-OTHER',
    orderType:i===2?'半成品':'國外',productId:f.source.productId,deadline:'2026-12-24'
   }))})+')</script>';
   await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),s=u.pathname;
    if(req.method()==='POST'&&['/api/manager/record','/api/manager/task-reply'].includes(s)){
     const cmd=req.postDataJSON();
     if((cmd.action==='case-create'?cmd.orderId===f.source.id:caseWrites.length&&cmd.id===caseWrites[0].requestId)&&
         ['case-create','case-update','task-accept','task-reply'].includes(cmd.action)){
      caseWrites.push(cmd);
      const res=await f.send(new Request(req.url(),{headers:req.headers(),method:'POST',body:req.postData()}));
      if(caseWrites.length===1&&res.ok)return route.abort();
      return route.fulfill({status:res.status,json:await res.json(),headers:{'access-control-allow-origin':'*'}});
     }
    }
    if(allowDispatch&&s==='/api/workstation/events'&&req.method()==='POST'){
     const cmd=req.postDataJSON();
     if(cmd.orderId===f.source.id&&['daily-plan','dispatch','plan-order','clear-order-plan','start','end_session'].includes(cmd.type)){
      simulated.push(cmd);
      const res=await f.send(new Request(req.url(),{headers:req.headers(),method:'POST',body:req.postData()}));
      const json=await res.json();
      if(!res.ok)errors.push(json.error);
      if(cmd.type==='dispatch'&&simulated.length===1)return route.abort();
      return route.fulfill({status:res.status,json,headers:{'access-control-allow-origin':'*'}});
     }
    }
    if(!['GET','OPTIONS'].includes(req.method())){writes.push(s);return route.abort();}
    // Exercise the ERP document in this fixture. The independent host is tested separately.
    // This suite runs the inner ERP documents. station_navigation_browser covers the full install hosts.
    const station={mes:'/mes/',manager:'/manager/',floor:'/workstation/'}[u.hostname.split('.')[0]];
    if(station===s&&u.hostname.endsWith('.lematec-erp.pages.dev'))return route.fulfill({status:302,headers:{location:'https://lematec-erp.pages.dev'+s+u.search}});
    if(u.host==='lematec-erp.pages.dev'){
     if(s==='/mes/'||s==='/manager/'){
      const h=read(s==='/mes/'?'mes/index.html':packed?'manager/index.html':'preview/manager/index.html').replace('data-manager-runtime="local"','data-manager-runtime="erp"');
      return route.fulfill({body:h,contentType:'text/html',headers:s==='/mes/'?{'Content-Security-Policy':csp}:{}});
     }
     if(/^\/(manager|mes)\/(app.js|style.css)$/.test(s))return route.fulfill({path:path.resolve((packed||s.startsWith('/mes/')?'':'preview/')+s.slice(1))});
     if(s==='/')return route.fulfill({contentType:'text/html',body:read('index.html').replace(/<\/body>\s*<\/html>\s*$/i,()=>boot()+'</body></html>')});
     if(s==='/workstation/')return route.fulfill({path:path.resolve(packed?'workstation/index.html':'erp-workstation-floor.html')});
     if(/^\/erp-[a-z-]+\.(js|css)$/.test(s))return route.fulfill({path:path.resolve(s.slice(1))});
    }
    if(req.method()==='OPTIONS')return route.fulfill({headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*'}});
    if(/^\/api\/(workstation\/(mes|orders|access|order)|manager\/(today|tasks|cases))$/.test(s)){
     reads.push(s);
     if(broken===s)return route.abort();
     const response=await f.send(new Request(req.url(),{headers:req.headers()}));
     const body=await response.json();
     if(short&&s==='/api/workstation/mes')for(const r of body.orders.filter(x=>x.workId===f.source.id)){
      r.stockConflict=[{code:'QA-07',count:2,own:100,total:200,available:60,gap:140}];
      r.material='shortage';r.workStatus=r.status='待領料';r.due='2001-01-01';
      r.lines=[{code:'QA-07',needed:100,stock:60,missing:40}];
     }
     if(short&&s==='/api/workstation/orders')for(const r of body.orders.filter(x=>[f.source.id,f.customer].includes(x.id))){r.erpStatus='待領料';r.issueState=null;}
     if(conflict&&s==='/api/workstation/orders')body.orders.find(r=>r.id===f.source.id).planned=999;
     return route.fulfill({status:response.status,headers:{'access-control-allow-origin':'*'},json:body});
    }
    return route.abort();
   });
   const base='https://lematec-erp.pages.dev/mes/';
   async function open(target=base){
    await p.goto(base);
    await p.evaluate(({role,pin})=>{
     localStorage.setItem('lt','fixture');localStorage.setItem('lr',role);
     sessionStorage.clear();if(pin)sessionStorage.setItem('lematec_admin_pin_verified_'+role,'1');
    },{role,pin});
    await p.goto(target);
   }
   const detail=p.locator('#detail'),wait=async text=>p.locator('#detail').getByText(text,{exact:true}).first().waitFor();
   const refresh=async()=>{await p.click('#refresh');await p.waitForSelector('#refresh:enabled');};
   const shot=async name=>{
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    await p.screenshot({path:path.join(out,width+'-mes-'+name+'.png'),fullPage:!await p.locator('dialog[open]').count(),timeout:30000});
   };
   await open(base+'?order='+f.customer);
   await wait('20');
   assert.doesNotMatch(await detail.innerText(),/待倉管發料/);
   assert.ok(reads.includes('/api/manager/cases')&&!reads.includes('/api/manager/today'));
   for(const r of ['production','qc','purchase','warehouse','sales','ai'])await f.call('/api/manager/cases',r,null,403);
   await f.call('/api/manager/cases','manager',{},405);
   assert.equal(await p.locator('.row').count(),3);
   // A detail click must not discard the list, focus targets or summary cards.
   assert.equal(await p.evaluate(()=>{
     const list=[...document.querySelectorAll('#rows .row')],firstCard=document.querySelector('#stats button');
     const original=document.querySelector('#detail').textContent;
     const current=list.find(b=>b.getAttribute('aria-pressed')==='true'),other=list.find(b=>b!==current);
     other.click();
     const changed=other.getAttribute('aria-pressed')==='true'&&document.querySelector('#detail').textContent!==original;
     current.click();
     return changed&&list.every(b=>b.isConnected)&&firstCard.isConnected&&document.querySelector('#detail').textContent===original&&document.querySelectorAll('#rows [aria-pressed=true]').length===1;
   }),true);
   assert.match(await detail.innerText(),/SFG-QA-001/);
   const href=label=>detail.getByRole('link',{name:label,exact:true}).getAttribute('href');
   const erpPlan=()=>'https://lematec-erp.pages.dev/?progress=plan&sourceOrder='+f.source.id;
   assert.equal(await detail.locator('[data-plan]').getAttribute('data-plan'),f.source.id);
   const openPlan=async()=>{
    const before=p.url();
    await detail.locator('[data-plan]').click();
    await p.locator('#planning[open] [data-dispatch-summary]').waitFor();
    assert.equal(p.url(),before);
    assert.ok(await p.locator('#planning').evaluate(x=>x.scrollWidth<=x.clientWidth+1));
   };
   assert.equal(await href('供應鏈追蹤'),'/?progress=supply&sourceOrder='+f.source.id);
   assert.equal(await href('原單進度'),'/?order='+f.customer+'&action=order');
   await shot('overview');
   const enter=async label=>{
    const url=await href(label);
    await detail.getByRole('link',{name:label,exact:true}).click();
    const dest=new URL(url,base);
    const host={'現場工單':'floor','工作站紀錄 ↗':'manager'}[label];
    assert.equal(dest.origin,host?'https://'+host+'.lematec-erp.pages.dev':new URL(base).origin);
    await p.waitForURL(new URL(dest.pathname+dest.search+dest.hash,base).href);
   };
   const home=async()=>{await p.goto(base+'?order='+f.customer);await wait('20');};
   await openPlan();
   await p.locator('#plan-close').click();
   await p.goto(erpPlan());
   await p.waitForFunction(()=>!!window.releaseExtras);
   assert.equal(await p.evaluate(()=>CURRENT_TAB),'schedule','MES should not land on the ERP dashboard');
   await p.locator('#erp-workstation[data-view="detail"]').getByText(/SFG-QA-001/).first().waitFor();
   await p.getByText(/安排今日工作|調整今日目標/).first().waitFor();
   await shot('plan-destination');
   assert.equal(await p.locator('#erp-workstation a[href*="/workstation/"]').first().getAttribute('href'),'https://floor.lematec-erp.pages.dev/workstation/?order='+f.source.id);
   const dest=new URL(await p.locator('.progress-launch').getAttribute('href'));
   assert.equal(dest.origin,'https://mes.lematec-erp.pages.dev');
   await p.locator('.progress-launch').click();
   await p.locator('#detail').getByText(/SFG-QA-001/).first().waitFor();
   await home();
   await enter('供應鏈追蹤');
   await p.locator('#mainContent').getByText(/正在查看訂單.*SFG-QA-001/).first().waitFor();
   assert.equal(await p.evaluate(()=>supplyOrderContext),f.source.id);
   await home();await enter('原單進度');
   await p.locator('[data-contract=ORDER_TIMELINE_V1]').waitFor();
   assert.equal(await p.evaluate(()=>window.qaTimelineId),f.customer);
   await home();await enter('組立進度');
   await p.locator('[data-contract=ORDER_TIMELINE_V1]').waitFor();
   assert.equal(await p.evaluate(()=>window.qaTimelineId),f.source.id);
   await home();await enter('現場工單');
   await p.locator('#erp-workstation h3').filter({hasText:/SFG-QA-001/}).first().waitFor();
   await home();await p.locator('header a').click();
   await p.locator('[data-progress-view=orders][aria-selected=true]').waitFor();
   await home();coreFailure=true;await p.goto(erpPlan());coreFailure=false;
   await p.locator('#mainContent').getByText('重試',{exact:true}).click();
   await p.locator('#erp-workstation[data-view=detail] h3').first().waitFor();
   assert.match(await p.locator('#erp-workstation').innerText(),/SFG-QA-001/);
   await home();
   short=true;await refresh();
   await p.click('[data-filter=shared]');assert.equal(await p.locator('.row').count(),2);
   assert.match(await detail.innerText(),/合計缺 140/);await shot('shared-stock');
   await p.click('[data-filter=shared]');
   await p.click('[data-filter=missing]');assert.equal(await p.locator('.row').count(),2);
   assert.match(await p.locator('[data-filter=missing]').innerText(),/對應 1 張生產工單/);
   assert.match(await detail.innerText(),/缺 40/);
   assert.equal(await href('領料核對'),'/?order='+f.source.id+'&action=pick');
   assert.equal(await detail.locator('a.primary').first().innerText(),'供應鏈追蹤');
   await p.click('[data-filter=late]');assert.equal(await p.locator('.row').count(),2);
   await shot('shortage');await enter('領料核對');
   await p.locator('#modalBg.open #modalInner').getByText(/SFG-QA-001/).first().waitFor();
   assert.match(await p.locator('#modalInner').innerText(),/QA-07/);
   short=false;await home();
   await p.click('[data-view=actual]');
   assert.match(await p.locator('#lines').innerText(),/20 \/ 100/);
   await p.click('[data-filter=line1]');assert.equal(await p.locator('.row').count(),1);
   await f.sendReport();await refresh();await wait('30');await shot('actual');
   await p.click('[data-view=plan]');assert.equal(await p.locator('.row').count(),2);
   await p.fill('#query','SFG-QA-001');
   conflict=true;await refresh();assert.match(await detail.innerText(),/排程與原單待核對/);
   assert.equal(await detail.locator('[data-plan]').count(),0);
   assert.equal(await detail.locator('[href*="progress=plan"]').count(),0);
   conflict=false;await refresh();
   const day=(await f.call('/api/manager/today','manager')).day;
   const sheet=p.locator('#case-editor'),caseBtn=name=>sheet.getByRole('button',{name,exact:true});
   const beforeCase=p.url();
   await p.getByText('交辦異常',{exact:true}).click();
   assert.equal(p.url(),beforeCase);
   assert.match(await sheet.innerText(),/SFG-QA-001/);
   await sheet.locator('[name=issue]').fill('確認包材交期');
   await sheet.locator('[name=owner]').selectOption('採購');
   await sheet.locator('[name=next]').fill('追蹤回廠日期');
   await shot('assign');
   await caseBtn('儲存交辦').click();await caseBtn('續接原回執').waitFor();
   await p.reload();await p.getByText('核對未確認操作',{exact:true}).click();
   await caseBtn('續接原回執').click();
   await p.locator('#case-receipt').filter({hasText:'已取回原回執'}).waitFor();
   assert.equal(caseWrites.length,2);assert.deepEqual(caseWrites[0],caseWrites[1]);
   const id=caseWrites[0].requestId;
   assert.equal((await f.call('/api/manager/cases','vic')).cases.length,1);
   await p.goto('https://lematec-erp.pages.dev/manager/?assign='+f.source.id);await p.locator('#case-'+id).waitFor();
   assert.equal(await p.locator('#dialog-body form').count(),0);
   assert.equal(await p.evaluate(()=>document.activeElement.id),'case-'+id);
   await open(base+'?view=tasks');
   await enter('工作站紀錄 ↗');await p.locator('#case-'+id).waitFor();
   assert.equal(await p.evaluate(()=>document.activeElement.id),'case-'+id);
   role='purchase';await open(base+'?view=tasks');await wait('確認包材交期');
   assert.equal(await p.locator('.row').count(),1);await shot('tasks');
   await detail.getByText('接手或回覆',{exact:true}).click();await caseBtn('確認接手').click();
   await detail.getByText('處理中',{exact:true}).waitFor();
   await detail.getByText('接手或回覆',{exact:true}).click();
   await sheet.locator('[name=text]').fill('已聯繫供應商');
   await sheet.locator('[name=supplierEta]').fill(day);
   await sheet.locator('[name=evidence]').fill('QA 廠商回單');
   assert.equal(await sheet.locator('[name=status]').count(),0);
   await shot('reply');await caseBtn('送出回覆').click();
   await detail.getByText('待驗證',{exact:true}).waitFor();
   assert.equal(p.url(),base+'?view=tasks');
   await enter('工作站紀錄 ↗');await p.locator('#case-'+id).waitFor();
   assert.equal(await p.evaluate(()=>document.activeElement.id),'case-'+id);
   assert.match(await p.locator('#case-'+id).innerText(),/已聯繫供應商/);
   role='manager';await open(base+'?view=tasks');await wait('確認包材交期');
   await detail.getByText('追蹤與驗證',{exact:true}).click();
   assert.ok((await sheet.innerText()).includes('預計回廠 '+day));
   assert.match(await sheet.innerText(),/QA 廠商回單/);
   const closeCase=async()=>{
    await sheet.locator('[name=status]').selectOption('已結案');
    assert.ok(await sheet.locator('[name=evidence]').evaluate(x=>x.required));
    await sheet.locator('[name=evidence]').fill('QA 已核對交期');
    p.once('dialog',d=>d.accept());await caseBtn('確認結案').click();
   };
   // The purchase team adds information while the supervisor is reviewing version 3.
   await f.call('/api/manager/task-reply','purchase',{id,day,action:'task-reply',requestId:crypto.randomUUID(),
     expectedVersion:3,text:'補充交貨時段',evidence:'QA 更新'});
   await closeCase();await p.locator('#case-result').filter({hasText:'已更新'}).waitFor();
   assert.equal(await sheet.locator('[name=evidence]').inputValue(),'QA 已核對交期');
   p.once('dialog',d=>d.accept());await caseBtn('讀取最新回覆').click();
   await sheet.locator('.case-latest').getByText(/補充交貨時段/).waitFor();
   assert.equal(await sheet.locator('[name=evidence]').inputValue(),'QA 已核對交期');
   assert.equal(await sheet.locator('[name=status]').inputValue(),'待驗證');
   await shot('verify');await closeCase();
   await p.locator('#case-receipt').filter({hasText:'已結案'}).waitFor();
   assert.equal(p.url(),base+'?view=tasks');
   assert.equal((await f.call('/api/manager/cases','vic')).cases.length,0);
   const closed=(await f.call('/api/manager/tasks','purchase')).cases[0];
   assert.equal(closed.version,5);assert.equal(closed.activity.length,5);
   assert.equal(closed.evidence,'QA 已核對交期');
   assert.equal(closed.activity[2].supplierEta,day);
   assert.equal(closed.activity[3].text,'補充交貨時段');
   role='qc';await open();await p.locator('#workspace').waitFor();reads.length=0;await refresh();
   assert.deepEqual(reads,['/api/manager/tasks']);assert.equal(await p.locator('.row').count(),0);
   await p.getByRole('link',{name:'ERP 品管'}).click();
   await p.waitForFunction(()=>!!window.releaseExtras);
   assert.equal(await p.evaluate(()=>CURRENT_TAB),'qc');
   role='warehouse';await open(base+'?order='+crypto.randomUUID());await p.locator('#workspace').waitFor();
   assert.equal(await detail.locator('a').count(),0);assert.equal(await p.locator('[data-view=plan]').count(),0);
   role='production';await open(base+'?order='+f.customer);await wait('30');
   assert.equal(await detail.locator('[href*="progress=supply"]').count(),0);
   await openPlan();
   assert.equal(await p.locator('#planning [name=batchQuantity]').count(),0);
   await p.locator('#planning [name=target]').waitFor();
   await p.locator('#plan-close').click();
   await p.goto(erpPlan());
   await p.getByRole('button',{name:'今日目標',exact:true}).click();
   assert.equal(await p.evaluate(()=>document.activeElement.dataset.planField),'daily');
   assert.equal(await p.locator('[data-plan-field=dispatch]').count(),0);
   await p.goto(base+'?order='+f.customer);await wait('30');
   await open(base+'?order='+f.customer);await wait('30');
   broken='/api/manager/tasks';await refresh();assert.match(await p.locator('#notice').innerText(),/待辦/);
   broken='/api/workstation/mes';await refresh();assert.equal(await detail.locator('a').count(),0);
   broken='';role='manager';pin=false;await open();reads.length=0;await p.reload();await p.locator('#notice').waitFor();
   assert.equal(reads.length,0);
   pin=true;await open(base+'?order='+f.customer);await wait('30');
   await p.evaluate(()=>{localStorage.removeItem('lt');dispatchEvent(new StorageEvent('storage',{key:'lt'}));});
   assert.equal(await detail.innerHTML(),'');assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
   f.close();f=await scenario({unstarted:true});
   role='vic';await open(base+'?order='+f.customer);await openPlan();
   const btn=name=>p.getByRole('button',{name,exact:true});
   const dispatch=btn('確認派工');
   await dispatch.waitFor();
   await dispatch.locator('..').locator('input[type=number]').fill('35');
   await p.evaluate(()=>window.dispatchEvent(new StorageEvent('storage',{key:'erp-work-changed'})));
   await p.waitForSelector('#refresh:enabled');
   assert.equal(await dispatch.locator('..').locator('input[type=number]').inputValue(),'35');
   await shot('dispatch');
   allowDispatch=true;await dispatch.click();
   await btn('續接原回執').waitFor();
   await p.reload();
   await detail.locator('[data-plan]').click();
   await btn('續接原回執').click();
   await p.locator('[data-dispatch-summary]').filter({hasText:/已派工 35.*尚未派工 65/}).waitFor();
   assert.equal(simulated.length,2);assert.equal(simulated[0].requestId,simulated[1].requestId);
   await btn('儲存今日目標').locator('..').locator('input[name=target]').fill('25');
   const staffing=p.locator('[data-action=daily-plan] details');
   await staffing.locator('summary').click();
   await staffing.locator('[name=rank]').fill('1');
   await staffing.locator('[name=line]').selectOption('line2');
   await staffing.locator('[name=lead]').fill('QA組');
   await staffing.locator('[name=crew]').fill('3');
   await btn('儲存今日目標').click();
   await p.getByText(/今日完成 0／25/).first().waitFor();
   assert.equal(p.url(),base+'?order='+f.customer);
   await shot('confirmed');
   await p.locator('#plan-close').click();
   await p.locator('#detail').getByText(/今日報工 0 \/ 25/).waitFor();
   const record=(await f.call('/api/workstation/mes','vic')).orders.find(row=>row.id===f.source.id);
   assert.equal(record.batches.length,1);assert.equal(record.batches[0].planned,35);
   assert.equal(simulated.length,3);assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
   await openPlan();
   await p.locator('.plan-times summary').click();
   const dt=h=>new Date(Date.now()+(h+8)*3600000).toISOString().slice(0,16);
   await p.fill('[name=startAt]',dt(3));await p.fill('[name=issueBy]',dt(2));
   await btn('確認排程').click();
   await p.locator('.plan-times summary').filter({hasText:'調整排程'}).waitFor();
   await p.locator('.plan-times summary').click();
   await p.fill('[name=startAt]',dt(4));
   await btn('儲存排程變更').click();
   await p.locator('.plan-times summary').filter({hasText:'調整排程'}).waitFor();
   p.once('dialog',d=>d.accept());
   await btn('取消排程').click();
   await p.locator('.plan-times summary').filter({hasText:'安排開工與發料'}).waitFor();
   await p.locator('.plan-times summary').click();
   await p.fill('[name=startAt]',dt(3));await p.fill('[name=issueBy]',dt(2));
   await btn('確認排程').click();
   await p.locator('.plan-times summary').filter({hasText:'調整排程'}).waitFor();
   await p.locator('#plan-close').click();
   assert.equal(p.url(),base+'?order='+f.customer);
   const watch=await ctx.newPage();
   watch.on('pageerror',e=>errors.push(e.message));
   await watch.goto(base);
   await watch.evaluate(()=>sessionStorage.setItem('lematec_admin_pin_verified_vic','1'));
   await watch.goto(base+'?order='+f.customer);
   const watchDetail=watch.locator('#detail');
   await watchDetail.getByText(/今日報工 0 \/ 25/).waitFor({timeout:9000});
   await p.goto(erpPlan());
   await p.locator('[data-dispatch-summary]').filter({hasText:/已派工 35.*尚未派工 65/}).waitFor();
   await p.getByText(/今日完成 0／25/).first().waitFor();
   await p.locator('[data-plan-field=daily]').fill('28');await btn('儲存今日目標').click();
   await p.getByText(/今日完成 0／28/).first().waitFor();
   await watchDetail.getByText(/今日報工 0 \/ 28/).waitFor({timeout:9000});
   await p.locator('.progress-launch').click();
   await p.locator('#detail').getByText(/今日報工 0 \/ 28/).waitFor();
   await enter('現場工單');
   await p.locator('#erp-workstation').getByText(/SFG-QA-001/).first().waitFor();
   assert.match(await p.locator('#erp-workstation').innerText(),/35/);
   const floorData=await f.call('/api/workstation/order?id='+f.source.id+'&view=floor','production');
   assert.equal(floorData.batches.length,1);assert.equal(floorData.batches[0].job.quantity,35);
   assert.ok(floorData.orderWork.plan.startAt);
   await p.locator('input[name=productionLine][value=line1]').check();
   await p.getByLabel('本次工作人數').fill('3');
   await btn('開始生產').click();
   const stop=btn('停止計時');
   await p.getByText(/順位 1.*QA組/).first().waitFor();
   await btn('正常版').click();
   await p.locator('.ws-during>summary').click();
   await p.locator('[data-estimate]').fill('60');
   await stop.locator('..').locator('input[type=number]').fill('7');
   await stop.click();
   await watchDetail.getByText(/今日報工 7 \/ 28/).waitFor({timeout:9000});
   await watchDetail.getByText(/本批估計 60%/).waitFor({timeout:9000});
   await watch.close();
   await p.goto(erpPlan());
   await p.getByText(/今日完成 7／28/).first().waitFor();
   await shot('erp-after-floor');
   assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
   console.log(width,'PASS 6 roles, ERP links, 20→30, conflict, task, retry, denied, inline MES 35/100 once, scheduling, ERP 25→28, floor 7 → MES & ERP');
  }catch(e){const page=ctx.pages()[0];console.log(page?.url(),await page?.locator('body').innerText({timeout:500}).then(t=>t.slice(-450)).catch(()=>''));throw e;}
  finally{await ctx.close();f.close();}
 }}finally{await br.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
