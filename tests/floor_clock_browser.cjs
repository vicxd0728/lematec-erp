// Synthetic Worker response and real ledger, isolated from all company endpoints.
const assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const scenario=require('./mes_projection.cjs');
(async()=>{
 const {openLedger}=await import('../erp-workstation-core.mjs');
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 const midnight=Date.parse('2026-12-21T00:00:00+08:00');
 const at=m=>midnight+m*60000;
 try{for(const [width,height] of [[320,690],[390,844],[820,1180],[1180,820],[1440,980]]){
   const f=await scenario(),base='https://lematec-erp.pages.dev';
   const ctx=await browser.newContext({viewport:{width,height},isMobile:width<1300,hasTouch:width<1300,
     timezoneId:'America/Los_Angeles',serviceWorkers:'block'});
   try{
     const page=await ctx.newPage(),errors=[],writes=[];
     page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(7000);
     const data=await f.call('/api/workstation/order?view=floor&id='+f.source.id,'production');
     const unit=data.batches[0].job.workUnitId,events=[];
     const log=openLedger(events,()=>{},{workUnitId:unit,quantity:100});
     const record=(type,m,fields={})=>log.accept({type,requestId:randomUUID(),workUnitId:unit,
       expectedVersion:events.length,occurredAt:new Date(at(m)).toISOString(),quantityDelta:0,...fields},at(m),'vic').event;
     const crew={crewSize:3,productionLine:'line1'};
     record('start',-240,crew);record('pause',-120);record('resume',-30,crew);
     await page.addInitScript(()=>{localStorage.setItem('lt','fixture');localStorage.setItem('lr','production')});
     await ctx.route('**/*',async r=>{
       const q=r.request(),u=new URL(q.url()),s=u.pathname,headers={'access-control-allow-origin':'*','access-control-allow-headers':'*'};
       if(q.method()==='OPTIONS')return r.fulfill({headers,status:204});
       if(q.method()!=='GET'){writes.push(s);return r.abort()}
       if(u.origin===base&&s==='/workstation/')return r.fulfill({path:path.resolve('erp-workstation-floor.html')});
       if(u.origin===base&&/^\/erp-[a-z-]+\.js$/.test(s))return r.fulfill({path:path.resolve(s.slice(1))});
       if(s==='/api/workstation/order'){
         const state=log.state();
         return r.fulfill({headers,json:{...data,batches:[{...data.batches[0],...state,job:data.batches[0].job}]}});
       }
       if(['/api/workstation/access','/api/workstation/orders'].includes(s)){
         const res=await f.send(new Request(q.url(),{headers:q.headers()}));
         return r.fulfill({headers,status:res.status,json:await res.json()});
       }
       return r.abort();
     });
     const clock=page.locator('.ws-clock');
     const read=async(m,today,total,reload=true)=>{
       await page.clock.setFixedTime(new Date(at(m)));
       if(reload)await page.goto(base+'/workstation/?order='+f.source.id);
       await clock.waitFor();
       await page.waitForFunction(([a,b])=>{
         const [x,y]=document.querySelectorAll('.ws-clock strong');
         return x?.textContent===a&&y?.textContent===b;
       },[today,total]);
       assert.ok(await clock.evaluate(el=>[...el.querySelectorAll('strong')].every(n=>
         n.scrollWidth<=n.clientWidth+1&&n.getBoundingClientRect().width+n.getBoundingClientRect().x<=innerWidth+1)));
     };
     await read(-1,'02:29:00','02:29:00');
     await read(0,'00:00:00','02:30:00',false);
     await read(15,'00:15:00','02:45:00',false);
     record('end_session',30,{quantityDeferred:true});
     await read(90,'00:30:00','03:00:00');
     await read(95,'00:30:00','03:00:00',false);
     const wrong=record('resume',100,crew);
     record('void_session',115,{startId:wrong.eventId,reason:'QA',removedQuantity:0});
     await read(120,'00:30:00','03:00:00');
     record('resume',125,crew);record('crew_change',130,{crewSize:4});
     await read(170,'01:15:00','03:45:00');
     for(const mode of ['簡易版','正常版']){
       await page.getByRole('button',{name:mode,exact:true}).click();
       await read(170,'01:15:00','03:45:00',false);
       assert.equal(await clock.getByText('累計暫停',{exact:true}).isVisible(),mode==='正常版');
       assert.equal(await clock.getByText('今日組裝',{exact:true}).evaluate(n=>{
         const b=n.getBoundingClientRect();
         return n.contains(document.elementFromPoint(b.left+5,b.top+b.height/2));
       }),true,'clock covered on '+width+' '+mode);
       if(width<=390)assert.ok(await page.getByRole('button',{name:'停止計時',exact:true}).evaluate(n=>{
         const b=n.getBoundingClientRect();
         return n.contains(document.elementFromPoint(b.left+b.width/2,b.bottom-5));
       }),'stop action covered on '+mode);
       if(process.env.QA_SHOTS)await page.screenshot({path:path.join(process.env.QA_SHOTS,'clock-'+width+'-'+(mode==='簡易版'?'simple':'normal')+'.png')});
     }
     await read(125+720,'待核對','待核對',false);
     assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);
     console.log(width,'PASS Taipei midnight, paused, void, resume, crew, both modes, 12h limit');
   }finally{await ctx.close();f.close()}
 }}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
