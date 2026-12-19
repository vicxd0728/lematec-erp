// Offline acceptance only. Neither fixture nor generated HTML goes into _publish.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const out=process.env.QA_SHOTS||'../acceptance';
fs.mkdirSync(out,{recursive:true});
function fixture(mode){
 const day='2026-12-19',now=Date.parse(day+'T16:35:00+08:00'),readAt=new Date(now).toISOString();
 // Reproduce the Library handoff's ten-order arithmetic. Test-only, no invented hourly data.
 if(['library','unknown'].includes(mode)){
   const rows=[['AS118-2',1,500,420],['AR-01',2,400,280],['AI-304',3,300,135,'待料'],
     ['AS121-3B',1,300,300],['AI-303',2,200,0,'設備處理'],['AS-203D',3,200,0],
     ['AS118-9-2',1,200,100],['AR07',2,400,400],['AS-209',3,300,300],['AS121-3C',3,200,115]];
   const orders=rows.map(([sku,l,planned,quantity,reason],i)=>({
     number:'WO-1219-'+String(i+1).padStart(3,'0'),sku,erpStatus:'生產中',planned,quantity,due:reason?'2026-12-18':'2026-12-21',
     today:{target:planned,quantity},batches:[{line:'line'+l,batch:1,state:reason?'paused':quantity===planned?'done':'running',planned,quantity,reason}]
   }));
   if(mode==='unknown'){
     orders[0].today.quantity=null;orders[0].batches[0].quantity=null;
     orders[1].batches[0].mixedLine=true;orders[2].batches[0].line='line4';
   }
   return {day,readAt,orders,trend:{days:[],hours:[]}};
 }
 const make=(i,sku,line,planned,quantity,target,q,state='running')=>({
   number:'QA-2612-0'+(21+i),sku,planned,quantity,erpStatus:line?'生產中':'待排程',
   due:'2026-12-'+(21+i),shared:false,today:target?{target,quantity:q}:null,
   batches:line?[{line:'line'+line,batch:1,state,planned,quantity,activeMs:13500000+i*900000,pausedMs:900000,
     crew:state==='running'?i+2:null,startedAt:state==='running'?now-3600000*(i+1):null}]:[]});
 const orders=[make(1,'QA-SKC-A-01',1,500,420,400,320),make(2,'QA-AR-01',2,400,280,320,214),
   make(3,'QA-FLT-C03',3,300,135,200,80),make(4,'QA-LE-P23',0,500,null,120,0),
   make(5,'QA-AS-203',0,500,null),make(6,'QA-LE-042',0,80,null),make(7,'QA-FG-121',0,160,null)];
 for(const [j,q] of [1700,1530,729].entries())Object.assign(orders[j+4],{quantity:q,planned:q,erpStatus:'待出貨'});
 orders.push({...orders[0],number:'QA-PARENT',shared:true,batches:[]});
 if(mode==='alert'){
   orders[0].batches[0].estimatePct=93;
   Object.assign(orders[1].batches[0],{scheduledEnd:now-35*60000,gapMs:35*60000,state:'paused',reason:'待料',pausedAt:readAt,crew:null,startedAt:null});
   orders[1].due='2026-12-16';orders[2].batches[0].reworkLeft=5;
   orders[3].review=true;orders[3].today=null;
 }
 if(mode==='handoff'){
   const b=orders[0].batches[0];Object.assign(b,{state:'done',quantity:500,startedAt:null,crew:null,scheduledEnd:now-3600000,finishedAt:now-1200000,gapMs:2400000});
   orders[0].quantity=500;orders[0].today.quantity+=80;
   orders[1].erpStatus='待檢驗';orders[1].otherBatches=[{...orders[1].batches.shift(),state:'handedOff',crew:null,startedAt:null,planned:280}];orders[1].planned=280;
 }
 const hours=[0,0,0,0,0,0,0,0,56,82,95,67,0,76,94,78,66,0,0,0,0,0,0,0];
 const days=[450,760,520,810,900,740,614].map((quantity,i)=>({day:'2026-12-'+(13+i),quantity,target:[720,880,760,930,980,840,mode==='alert'?920:1040][i]}));
 if(mode==='handoff'){hours[16]+=80;days.at(-1).quantity+=80;}
 return mode==='empty'?{day,readAt,orders:[],trend:{hours:[],days:[]}}:{day,readAt,orders,trend:{hours,days}};
}
const html=fs.readFileSync('live/index.html','utf8')
 .replace(/.*(?:pwa\/install|manifest.webmanifest|icons\/apps).*\n/g,'')
 .replace(/<link rel="stylesheet".*style.css.*>/,()=>'<style>'+fs.readFileSync('live/style.css','utf8')+'</style>')
 .replace(/<script src=.*app.js.*<\/script>/,'')
 .replace('ERP V.LOCAL','隔離預覽').replace('返回 ERP','合成資料')
 .replace('</body>',()=>'<script>('+offline.toString()+')('+fixture.toString()+','+functionText()+')</script></body>');
function functionText(){return 'function(localStorage,fetch,location,history,Date){'+fs.readFileSync('live/app.js','utf8')+'\n}'}
function offline(fixture,app){
 const show=document.querySelector('.tools a');
 const selector=document.createElement('select');selector.id='scenario';selector.setAttribute('aria-label','合成情境');
 selector.innerHTML='<option value="ok">合成 · 正常</option><option value="alert">合成 · 異常</option><option value="handoff">合成 · 送檢</option><option value="empty">合成 · 空白</option><option value="offline">合成 · 斷線</option><option value="deny">合成 · 失效</option>';
 selector.add(new Option('附件 · 十單','library'));selector.add(new Option('合成 · 缺值','unknown'));
 show.replaceWith(selector);
 const data=new Map([['lt','isolated'],['lr','vic']]);
 const storage={getItem:k=>data.get(k)??sessionStorage.getItem('live-qa-v6-'+k),setItem:(k,v)=>sessionStorage.setItem('live-qa-v6-'+k,v)};
 const transport=async url=>{
   if(selector.value==='offline')throw Error('offline');
   if(selector.value==='deny')return new Response('',{status:403});
   const d=fixture(selector.value);
   if(url.endsWith('office'))return Response.json({day:d.day,readAt:d.readAt,orders:{checks:[],shipping:[],ready:0,shipped:0},incoming:[],outings:{expected:[],returned:0},supply:[],announcements:[]});
   return Response.json(d);
 };
 const base=Date.now(),snapshot=Date.parse(fixture('ok').readAt);
 class Clock extends Date{static now(){return snapshot+Date.now()-base}}
 app(storage,async url=>{const res=await transport(url);if(!res.ok)return res;return Response.json({...await res.json(),readAt:new Date(Clock.now()).toISOString()})},
 {search:location.search||'?screen=6&view=overview',assign:u=>{location.search=new URL(u,'https://preview.invalid').search},reload:()=>location.reload()},{replaceState:()=>{}},Clock);
 selector.onchange=()=>document.getElementById('login').hidden?window.dispatchEvent(new Event('online')):location.reload();
 document.addEventListener('click',e=>{if(e.target.closest('a'))e.preventDefault();},true);
}
const file=path.resolve(out,'LEMATEC-LIVE-V6.html');
fs.writeFileSync(file,html);
// Exercise the unmodified LIVE assets with the actual Worker projection and a disposable ledger.
async function contract(browser){
 const demo=await require('./mes_projection.cjs')(),ctx=await browser.newContext({serviceWorkers:'block'});
 try{
   const url='/api/workstation/live?overview=1',day=(await demo.call(url,'production')).day;
   await demo.call('/api/workstation/events?planning=1','manager',demo.act('daily-plan',0,{target:55,day,planVersion:0}));
   const writes=()=>demo.db.prepare('SELECT total_changes() n').get().n,before=writes();
   let requests=0,stale=false;
   await ctx.route('**/*',async route=>{
     const req=route.request(),u=new URL(req.url());
     assert.equal(req.method(),'GET');
     if(u.host==='erp.invalid'&&['/live/','/live/style.css','/live/app.js'].includes(u.pathname))
       return route.fulfill({path:u.pathname==='/live/'?'live/index.html':u.pathname.slice(1)});
     if(u.pathname+u.search!==url)return route.abort();
     requests++;
     assert.equal(req.headers()['x-erp-role'],'production');
     assert.equal(req.headers().authorization,'Bearer fixture');
     const snapshot=await demo.call(url,'production');
     snapshot.orders.find(o=>o.today).sku='<img src=x>';
     if(stale)snapshot.readAt=new Date(Date.now()-72000).toISOString();
     return route.fulfill({headers:{'access-control-allow-origin':'*'},json:snapshot});
   });
   const p=await ctx.newPage();p.setDefaultTimeout(5000);
   await p.addInitScript(()=>{localStorage.setItem('lt','fixture');localStorage.setItem('lr','production')});
   await p.goto('https://erp.invalid/live/?screen=6&view=overview');
   await p.locator('.ov-kpi').first().waitFor();
   assert.deepEqual((await p.locator('.ov-kpi strong').allTextContents()).slice(0,3),['55','20','36.4%']);
   assert.equal(await p.locator('nav [data-view="office"]').count(),0);
   assert.equal(await p.locator('#overview img').count(),0);assert.match(await p.locator('#overview').innerText(),/<img src=x>/);
   stale=true;await p.locator('[data-act=refresh]').click();await p.locator('#notice').waitFor();
   stale=false;await p.locator('[data-act=refresh]').click();await p.locator('#notice').waitFor({state:'hidden'});
   assert.ok(requests>=3);assert.equal(writes(),before);
   console.log('Worker → browser PASS, 20/55, stale recovery, no writes');
 }finally{await ctx.close();demo.close()}
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{await contract(browser);
 for(const [width,height] of [[1366,768],[1920,1080],[3840,2160],[820,1180],[1180,820],[390,844],[320,720]]){
  const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block',hasTouch:width<=1180,isMobile:width<=1180});
  const p=await ctx.newPage(),errors=[];p.setDefaultTimeout(3500);
  p.on('pageerror',e=>{errors.push(e.message);console.log(e.message)});
  await ctx.route(/^https?:/,r=>{errors.push(r.request().url());return r.abort()});
  if(width===1366)await p.addInitScript(()=>{
    const orig=window.setInterval;
    window.tasks={};
    window.setInterval=(fn,ms,...args)=>[1000,30000].includes(ms)?(window.tasks[ms]=fn):orig(fn,ms,...args);
  });
  await p.goto(require('node:url').pathToFileURL(file).href);
  await p.locator('.ov-line').first().waitFor();
  const shot=async name=>{
    const stats=await p.evaluate(()=>{
     const root=document.documentElement,box=document.querySelector('.ov-table').getBoundingClientRect();
     const overlaps=Array.from(document.querySelectorAll('.ov-row,.ov-line,.ov-kpi,.ov-box')).filter(el=>el.scrollWidth>el.clientWidth+2||el.scrollHeight>el.clientHeight+2).map(el=>el.className+'+'+(el.scrollHeight-el.clientHeight));
     return [root.scrollWidth-innerWidth,root.scrollHeight-innerHeight,Math.round(box.bottom-document.querySelector('footer').getBoundingClientRect().top),overlaps];
    });
    console.log(width,name,JSON.stringify(stats));
    await p.screenshot({path:path.join(out,width+'-'+name+'.png'),fullPage:true});
    if(stats[0]>1||stats[3].length||width>=1366&&(stats[1]>1||stats[2]>1||stats[3].length))errors.push(name+' fit');
  };
  assert.deepEqual(await p.locator('.ov-kpi strong').allTextContents(),['1,040','614','59%','0']);
  assert.equal(await p.locator('body.live-light').count(),0);
  await shot('default-dark');
  await p.locator('#theme').click();
  assert.equal(await p.locator('body.live-light').count(),1);
  await shot('light');
  if(width===1366){
    await p.locator('#full').click();await p.waitForFunction(()=>!!document.fullscreenElement);await p.locator('#full').click();
    await p.waitForFunction(()=>!document.fullscreenElement);
    await p.locator('[data-act=refresh]').click();
    const tick=async n=>p.evaluate(n=>{for(let j=0;j<n;j++)window.tasks[1000]()},n);
    await tick(12);assert.match(await p.locator('.ov-order').first().innerText(),/026/);
    await p.locator('[data-act=pause]').click();await tick(12);assert.match(await p.locator('.ov-order').first().innerText(),/026/);
    await p.locator('[data-act=pause]').click();await tick(12);assert.match(await p.locator('.ov-order').first().innerText(),/022/);
    const cdp=await ctx.newCDPSession(p);
    const measure=async n=>{
      await p.evaluate(async n=>{for(let j=0;j<n;j++){await window.tasks[30000]();for(let k=0;k<12;k++)window.tasks[1000]()}},n);
      await cdp.send('HeapProfiler.collectGarbage');
      return [(await cdp.send('Runtime.getHeapUsage')).usedSize,(await cdp.send('Memory.getDOMCounters')).nodes];
    };
    const samples=[await measure(20),await measure(120),await measure(120)];
    console.log('refresh stress [JS bytes,nodes]',JSON.stringify(samples));
    assert.ok(samples[2][0]<samples[1][0]+1024*1024&&samples[2][1]<samples[1][1]+100);
  }
  await p.locator('.ov-order').first().click();await p.getByText('批次實報',{exact:true}).waitFor();
  await p.screenshot({path:path.join(out,width+'-detail.png')});await p.locator('#ov-detail button').click();
  await p.locator('.ov-kpi').first().click();assert.equal(await p.locator('.ov-order').count(),4);await p.locator('[data-focus="all"]').click();
  await p.selectOption('#scenario','library');await p.locator('.ov-kpi strong').filter({hasText:'3,000'}).waitFor();
  const ratios=()=>p.locator('.ov-line-value strong').allTextContents();
  assert.deepEqual(await ratios(),['82%','68%','55%']);
  assert.deepEqual(await p.locator('.ov-kpi strong').allTextContents(),['3,000','2,050','68.3%','2']);
  await shot('library');
  assert.equal(await p.locator('.ov-risk').count(),2);
  const sku=await p.locator('.ov-current b').first().innerText();
  await p.locator('[data-act=next]').click();assert.notEqual(await p.locator('.ov-current b').first().innerText(),sku);
  assert.equal(await p.locator('.ov-risk').count(),2);
  await p.locator('[data-act=prev]').click();assert.equal(await p.locator('.ov-current b').first().innerText(),sku);
  await p.selectOption('#scenario','unknown');await p.getByText('暫不計算').waitFor();
  assert.deepEqual(await ratios(),['—','—','59.3%']);
  assert.deepEqual(await p.locator('.ov-kpi strong').allTextContents(),['3,000','—','—','2']);
  assert.equal(await p.locator('#overview img').count(),0);
  assert.match(await p.locator('.ov-order').first().innerText(),/WO-1219-001/);await shot('unknown');
  await p.selectOption('#scenario','ok');await p.getByText('1,040',{exact:true}).first().waitFor();
  await p.locator('[data-act=layout]').click();await shot('hour');
  await p.locator('[data-range="7"]').click();await shot('week');
  await p.locator('#theme').click();await shot('dark');
  await p.selectOption('#scenario','alert');await p.locator('#flag').waitFor();await shot('alert');
  await p.locator('[data-focus="late"]').click();assert.equal(await p.locator('.ov-row:not(.ov-label)').count(),1);
  await p.locator('[data-focus="all"]').click();
  if(width===1366){
    await p.locator('#theme').click();
    await p.locator('#settings').click();
    await p.evaluate(()=>{for(const box of document.querySelectorAll('#choices input'))box.checked=['overview','line1'].includes(box.value)});
    await p.locator('#apply').click();await p.locator('#interrupt').waitFor();
    assert.equal(await p.locator('body.live-light').count(),1);
    await p.evaluate(()=>{for(let i=0;i<10;i++)window.tasks[1000]()});
    await p.locator('#overview').waitFor();
    await p.evaluate(()=>{for(let i=0;i<65&&document.querySelector('#overview').hidden===false;i++)window.tasks[1000]()});
    await p.locator('nav [data-view=line1][aria-current]').waitFor();
    assert.equal(await p.locator('body.live-light').count(),1);
    await p.locator('nav [data-view=overview]').click();
    await p.locator('#theme').click();
  }
  assert.match(await p.locator('#overview').innerText(),/落後 35 分/);
  await p.selectOption('#scenario','handoff');await p.getByText('待送檢',{exact:true}).first().waitFor();
  await p.getByText('已送檢',{exact:true}).first().waitFor();await shot('handoff');
  assert.match(await p.locator('#overview').innerText(),/晚完工 40 分/);
  await p.selectOption('#scenario','offline');await p.locator('#notice').waitFor();await shot('offline');
  await p.selectOption('#scenario','empty');await p.locator('#notice').waitFor({state:'hidden'});await shot('empty');
  assert.deepEqual((await p.locator('.ov-kpi strong').allTextContents()).slice(0,3),['—','—','—']);
  await p.selectOption('#scenario','ok');await p.getByText('QA-2612-022',{exact:false}).first().waitFor();
  await p.locator('.ov-line').nth(1).click();await p.locator('nav [data-view=line2][aria-current]').waitFor();
  await p.locator('#theme').click();
  const header=()=>p.evaluate(()=>['header','nav','#theme'].map(s=>{
    const {x,y,height}=document.querySelector(s).getBoundingClientRect();
    return [x,y,height];
  }));
  const positions=await header();
  for(const mode of ['general','overview','all','map','line1','line2','line3','shipping','supply','checks','office']){
    await p.locator('nav [data-view='+mode+']').click();
    await p.locator('nav [data-view='+mode+'][aria-current]').waitFor();
    await p.waitForFunction(()=>document.querySelector('#connection').textContent==='已連線');
    assert.equal(await p.locator('body.live-light').count(),1);
    assert.deepEqual(await header(),positions,mode+' toolbar moved');
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),mode+' overflow');
    if([1366,390,1180].includes(width))await p.screenshot({path:path.join(out,width+'-shared-'+mode+'.png'),fullPage:true});
  }
  if(width===1366){
    await p.reload();await p.locator('.ov-line').first().waitFor();
    assert.equal(await p.locator('body.live-light').count(),1);
    await p.goto(require('node:url').pathToFileURL(file).href+'?screen=7&view=overview');
    await p.locator('.ov-line').first().waitFor();
    assert.equal(await p.locator('body.live-light').count(),0);
    await p.goto(require('node:url').pathToFileURL(file).href+'?screen=6&view=overview');
    await p.locator('.ov-line').first().waitFor();
    assert.equal(await p.locator('body.live-light').count(),1);
  }
  await p.locator('#theme').click();
  await p.locator('nav [data-view=overview]').click();
  assert.equal(await p.locator('body.live-light').count(),0);
  await p.selectOption('#scenario','deny');await p.locator('#login').waitFor();
  assert.equal(await p.locator('#overview').innerHTML(),'');
  console.log(width,'issues',errors);if(errors.length)process.exitCode=1;
  await ctx.close();
 }}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
