const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),scenario=require('./mes_projection.cjs');
const shots=process.env.QA_SHOTS;fs.mkdirSync(shots,{recursive:true});
const crm=fs.readFileSync(path.join(process.env.CRM_BUILD,'app.js'),'utf8');
const snippet=crm.slice(crm.indexOf('function mesOrder1084('),crm.indexOf('function renderErpOrders()'));
const source=fs.readFileSync(path.join(process.env.CRM_BUILD,'_worker.js'),'utf8');
const feed=source.slice(source.indexOf('function isErpCustomerOrder1005('),source.indexOf('function boundedErpOrders(env'));
assert.ok(feed.includes('/api/orders/list?scope=customer')&&snippet.includes('mesOrder1084(order)'));
const vm=require('node:vm');
async function readFeed(f){
 const sandbox={ERP_WORKER_URL2:'https://erp.invalid',erpOrderCache:null,now4:()=>new Date().toISOString(),
   reliableFetch:(url,opts)=>f.send(new Request(url,opts))};
 const result=await vm.runInNewContext(feed+';fetchErpOrders({ERP_BEARER_TOKEN:"fixture"})',sandbox);
 assert.equal(result.state,'ready');
 return result.orders.find(o=>o.id===f.customer);
}
(async()=>{
 const br=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{
 for(const [width,height] of [[1440,940],[390,844],[820,1180],[1180,820]]){
   const f=await scenario();
   const ctx=await br.newContext({viewport:{width,height},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'});
   try{
     const p=await ctx.newPage();p.setDefaultTimeout(30000);let broken=false;
     const errors=[];p.on('pageerror',e=>errors.push(e.message));
     await ctx.route('**/*',async route=>{
       const req=route.request(),u=new URL(req.url()),s=u.pathname;
       if(u.host==='erp.invalid'&&(s==='/'||/^\/erp-[a-z-]+\.(js|css)$/.test(s)))
         return route.fulfill({path:path.resolve(s==='/'?'index.html':s.slice(1))});
       if(s==='/api/workstation/mes'){
         if(broken)return route.abort();
         const res=await f.send(new Request(req.url(),{headers:req.headers()}));
         return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
       }
       return route.abort();
     });
     await p.goto('https://erp.invalid/?mes='+f.customer);
     const open=role=>p.evaluate(({role,id})=>{
       TOKEN='fixture';ROLE=role;CURRENT_TAB='schedule';
       document.querySelector('#loginScreen').style.display='none';
       document.querySelector('#app').style.display='block';
       window.erpMes.focus(id);
       progressCenterView='mes';renderTab('schedule');
     },{role,id:f.customer});
     await open('vic');
     const root=p.locator('#mes-overview'),detail=root.locator('#detail');
     const wait=n=>detail.getByText(String(n),{exact:true}).first().waitFor();
     await wait(20);
     assert.match(await detail.innerText(),/SFG-QA-001/);
     const shot=k=>p.screenshot({path:path.join(shots,width+'-'+k+'.png')});
     await p.locator('#bootSplash').waitFor({state:'hidden',timeout:25000});
     await root.scrollIntoViewIfNeeded();
     await shot('mes');
     assert.ok(await root.evaluate(h=>h.shadowRoot.querySelector('#detail').scrollWidth<=h.clientWidth+2));
     const crmPage=await ctx.newPage();await crmPage.setContent('<meta name="viewport" content="width=device-width, initial-scale=1"><main></main>');
     await crmPage.addScriptTag({content:'const runtime={erpOrderStatus:{state:"ready"}};function escapeHtml(t){const d=document.createElement("div");d.textContent=t;return d.innerHTML}'+snippet});
     const show=async row=>crmPage.evaluate(o=>{document.querySelector('main').innerHTML=mesOrder1084(o);return document.body.innerText},row);
     const row=await readFeed(f);assert.match(await show(row),/已報 20/);
     assert.equal(await crmPage.locator('a').getAttribute('href'),'https://lematec-erp.pages.dev/?mes='+f.customer);
     assert.match(await show({...row,id:f.other}),/待更新/);
     await f.sendReport();await root.locator('#refresh').click();await wait(30);
     assert.match(await show(await readFeed(f)),/已報 30/);
     broken=true;await root.locator('#refresh').click();await root.getByText(/讀取失敗/).waitFor();
     assert.equal(await root.locator('[data-cmd=floor]').count(),0);
     broken=false;await root.locator('#refresh').click();await root.locator('[data-cmd=floor]').waitFor();
     if(width<=760)await root.locator('.switch').tap();
     await root.locator('#q').fill('QA-018');assert.equal(await root.locator('#list button').count(),2);
     await root.locator('#list [data-id="'+f.customer+'"]').click();await wait(30);
     await open('sales');await wait(30);
     assert.equal(await root.locator('[data-cmd=floor]').count(),0);
     assert.deepEqual(errors,[]);console.log(width,'ERP MES and CRM component PASS');
   }finally{await ctx.close();f.close()}
 }
 }finally{await br.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
