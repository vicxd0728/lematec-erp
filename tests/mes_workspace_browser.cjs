// Exercise the actual Pages assets and local Worker fixture. No network passthrough.
const assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const scenario=require('./mes_projection.cjs');
const out=process.env.QA_SHOTS||fs.mkdtempSync(path.join(require('node:os').tmpdir(),'mes-ui-'));
fs.mkdirSync(out,{recursive:true});
const read=name=>fs.readFileSync(name,'utf8');
const csp=read('_headers').split('/mes/*')[1].split('Content-Security-Policy: ')[1].split(/\r?\n/)[0];
(async()=>{
 const br=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{for(const [width,height] of [[1440,980],[390,844],[820,1180],[1180,820]]){
  const f=await scenario(),ctx=await br.newContext({viewport:{width,height},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'});
  try{
   const p=await ctx.newPage(),errors=[],writes=[],reads=[];
   p.setDefaultTimeout(5500);
   p.on('pageerror',err=>{console.log(err.message);errors.push(err.message);});
   let role='vic',broken='',pin=true,conflict=false,short=false;
   await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),s=u.pathname;
    if(!['GET','OPTIONS'].includes(req.method())){writes.push(s);return route.abort();}
    if(u.host==='lematec-erp.pages.dev'){
     if(s==='/mes/'||s==='/manager/'){
      const h=read(s==='/mes/'?'mes/index.html':'preview/manager/index.html').replace('data-manager-runtime="local"','data-manager-runtime="erp"');
      return route.fulfill({body:h,contentType:'text/html',headers:s==='/mes/'?{'Content-Security-Policy':csp}:{}});
     }
     if(/^\/(manager|mes)\/(app.js|style.css)$/.test(s))return route.fulfill({path:path.resolve((s.startsWith('/mes/')?'':'preview/')+s.slice(1))});
     if(s==='/'||/^\/erp-[a-z-]+\.(js|css)$/.test(s))return route.fulfill({path:path.resolve(s==='/'?'index.html':s.slice(1))});
    }
    if(req.method()==='OPTIONS')return route.fulfill({headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*'}});
    if(/^\/api\/(workstation\/(mes|orders)|manager\/(today|tasks|cases))$/.test(s)){
     reads.push(s);
     if(broken===s)return route.abort();
     const response=await f.send(new Request(req.url(),{headers:req.headers()}));
     const body=await response.json();
     if(short&&s==='/api/workstation/mes')for(const r of body.orders.filter(x=>x.workId===f.source.id)){
      r.material='shortage';r.workStatus=r.status='待領料';r.due='2001-01-01';
      r.lines=[{code:'QA-07',needed:100,stock:60,missing:40}];
     }
     if(short&&s==='/api/workstation/orders')for(const r of body.orders.filter(x=>[f.source.id,f.customer].includes(x.id)))r.erpStatus='待領料';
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
    await p.screenshot({path:path.join(out,width+'-mes-'+name+'.png'),fullPage:true});
   };
   await open(base+'?order='+f.customer);
   await wait('20');
   assert.doesNotMatch(await detail.innerText(),/待倉管發料/);
   assert.ok(reads.includes('/api/manager/cases')&&!reads.includes('/api/manager/today'));
   for(const r of ['production','qc','purchase','warehouse','sales','ai'])await f.call('/api/manager/cases',r,null,403);
   await f.call('/api/manager/cases','manager',{},405);
   assert.equal(await p.locator('.row').count(),3);
   assert.match(await detail.innerText(),/SFG-QA-001/);
   const href=label=>detail.getByRole('link',{name:label,exact:true}).getAttribute('href');
   assert.equal(await href('安排與派工'),'/?progress=plan&sourceOrder='+f.source.id);
   assert.equal(await href('供應鏈追蹤'),'/?progress=supply&sourceOrder='+f.source.id);
   assert.equal(await href('原單進度'),'/?order='+f.customer+'&action=order');
   await shot('overview');
   short=true;await refresh();
   await p.click('[data-filter=missing]');assert.equal(await p.locator('.row').count(),2);
   assert.match(await p.locator('[data-filter=missing]').innerText(),/對應 1 張生產工單/);
   assert.match(await detail.innerText(),/缺 40/);
   assert.equal(await href('領料核對'),'/?order='+f.source.id+'&action=pick');
   assert.equal(await detail.locator('a.primary').first().innerText(),'供應鏈追蹤');
   await p.click('[data-filter=late]');assert.equal(await p.locator('.row').count(),2);
   await shot('shortage');short=false;await refresh();
   await p.click('[data-view=actual]');
   assert.match(await p.locator('#lines').innerText(),/20 \/ 100/);
   await p.click('[data-filter=line1]');assert.equal(await p.locator('.row').count(),1);
   await f.sendReport();await refresh();await wait('30');await shot('actual');
   await p.click('[data-view=plan]');assert.equal(await p.locator('.row').count(),2);
   await p.fill('#query','SFG-QA-001');
   conflict=true;await refresh();assert.match(await detail.innerText(),/排程與原單待核對/);
   assert.equal(await detail.locator('[href*="progress=plan"]').count(),0);
   conflict=false;await refresh();
   await p.getByText('交辦異常',{exact:true}).click();
   await p.locator('#dialog-body input[name=orderNumber]').waitFor();
   assert.equal(await p.locator('#dialog-body input[name=orderNumber]').inputValue(),f.source.number);
   // Simulate another authorized user submitting while MES is still open.
   const day=(await f.call('/api/manager/today','manager')).day;
   const id=crypto.randomUUID(),cmd={action:'case-create',requestId:id,day,expectedVersion:0,orderId:f.source.id,
    issue:'確認包材交期',owner:'採購',due:day,next:'追蹤回廠日期',reviewAt:'',status:'待接手',evidence:''};
   await f.call('/api/manager/record','manager',cmd);
   await f.call('/api/manager/record','manager',cmd);
   await p.reload();await p.locator('#case-'+id).waitFor();
   assert.equal(await p.locator('#dialog-body form').count(),0);
   assert.equal(await p.evaluate(()=>document.activeElement.id),'case-'+id);
   role='purchase';await open(base+'?view=tasks');await wait('確認包材交期');
   assert.equal(await p.locator('.row').count(),1);await shot('tasks');
   await p.getByText('接手或回覆',{exact:true}).click();await p.locator('#case-'+id).waitFor();
   assert.equal(await p.evaluate(()=>document.activeElement.id),'case-'+id);
   role='qc';await open();await p.locator('#workspace').waitFor();reads.length=0;await refresh();
   assert.deepEqual(reads,['/api/manager/tasks']);assert.equal(await p.locator('.row').count(),0);
   role='warehouse';await open(base+'?order='+crypto.randomUUID());await p.locator('#workspace').waitFor();
   assert.equal(await detail.locator('a').count(),0);assert.equal(await p.locator('[data-view=plan]').count(),0);
   role='production';await open(base+'?order='+f.customer);await wait('30');
   assert.equal(await detail.locator('[href*="progress=supply"]').count(),0);
   broken='/api/manager/tasks';await refresh();assert.match(await p.locator('#notice').innerText(),/待辦/);
   broken='/api/workstation/mes';await refresh();assert.equal(await detail.locator('a').count(),0);
   broken='';role='manager';pin=false;await open();reads.length=0;await p.reload();await p.locator('#notice').waitFor();
   assert.equal(reads.length,0);
   pin=true;await open(base+'?order='+f.customer);await wait('30');
   await p.evaluate(()=>{localStorage.removeItem('lt');dispatchEvent(new StorageEvent('storage',{key:'lt'}));});
   assert.equal(await detail.innerHTML(),'');assert.deepEqual(writes,[]);assert.deepEqual(errors,[]);
   console.log(width,'PASS 6 roles, shared work 20→30, plan mismatch, exact case, retry, denied, no UI writes');
  }catch(e){const page=ctx.pages()[0];console.log(await page.locator('body').innerText().then(t=>t.slice(0,400)));throw e;}
  finally{await ctx.close();f.close();}
 }}finally{await br.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
