const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const now=Date.parse('2027-01-01T12:00:00+08:00');
const data=()=>({id:crypto.randomUUID(),version:616,device:'tablet',rows:[{day:'2027-01-01',feature:'orders',task:'',active_ms:3200,visits:1,clicks:1,attempts:0,successes:0,retries:0,rejected:0,unknown:0,wait_ms:0,slow:0,exits:0}]});
async function route(body,path='batch',role='production',overrides={}){
 const {usageRoute}=await import('../erp-usage.mjs');
 const req=new Request('https://fixture.invalid/api/usage/'+path,{method:'POST',headers:{'X-ERP-Role':role,'Content-Type':'application/json'},body:JSON.stringify(body)});
 return usageRoute(req,{},{
   authorized:async()=>true,organization:async()=>'org1',vic:async()=>false,record:async()=>true,all:async()=>[],...overrides
 },now);
}
test('report needs an authorized Vic ticket, uses only a server scoped org, valid calendar days and no shared cache',async()=>{
 const range={from:'2026-12-01',to:'2027-01-01'};
 for(const role of ['manager','production','ai','vic'])assert.equal((await route(range,'report',role)).status,403);
 assert.equal((await route(range,'report','vic',{authorized:async()=>false,vic:async()=>true})).status,401);
 for(const from of ['2026-12-32','2026-11-31','2027-01-02','2026-09-01','2026-12-02&role=eq.vic'])
   assert.equal((await route({...range,from},'report','vic')).status,400);
 const res=await route(range,'report','vic',{vic:async org=>org==='org1',all:async path=>{assert.match(path,/organization_id=eq.org1&day=gte.2026-12-01&day=lte.2027-01-01/);return [];}});
 assert.equal(res.status,200);assert.equal(res.headers.get('Cache-Control'),'no-store');
});
test('strict dimensions, no order IDs, notes or additional payload fields, employee restricted to ESS',async()=>{
 for(const extra of [{order:'QA'},{feature:'secret'},{task:'constructor'},{feature:'ess'},{active_ms:-1},{visits:1.2},{unknown:1},{day:'2026-12-20'}]){
  const b=data();Object.assign(b.rows[0],extra);assert.equal((await route(b)).status,400);
 }
 assert.equal((await route({...data(),role:'vic'})).status,400);
 assert.equal((await route(data(),'batch','ai')).status,403);
 assert.equal((await route(data(),'employee')).status,400);
 const b=data();b.rows[0].feature='ess';
 const r=await route(b,'employee','vic',{authorized:async ess=>ess,record:async p=>{assert.equal(p.p_role,'ess');return false;}});
 assert.deepEqual(await r.json(),{ok:true,duplicate:true});
 assert.equal((await route(b,'employee','vic',{authorized:async()=>false})).status,401);
});
function clock(start=now){
 let t=start,context={token:'fixture',role:'sales',feature:'orders'},focused=true,fail=false;
 const calls=[],listeners={},timers={};
 class Time extends Date {static now(){return t;}}
 const on=(k,f)=>listeners[k]=f;
 const box={Date:Time,console,URL,crypto,AbortSignal,screen:{width:390,height:800},navigator:{maxTouchPoints:2},
  sessionStorage:{getItem:()=>1},customElements:{define(){}},HTMLElement:class{},setTimeout:()=>1,clearTimeout(){},
  window:{},document:{currentScript:{src:'https://invalid/erp-usage.js?build=V.616'},hasFocus:()=>focused,addEventListener:on},
  addEventListener:on,setInterval:(f,n)=>timers[n]=f,fetch:async(url,init)=>{
    calls.push(JSON.parse(init.body));if(fail)throw Error('timeout');return Response.json({ok:true});
  }};
 vm.runInNewContext(fs.readFileSync('erp-usage.js','utf8'),box);
 const api=box.window.erpUsage;api.start(()=>context);
 return {api,calls,context,click:()=>listeners.click({isTrusted:true}),focus:v=>{focused=v;if(!v)listeners.blur();},
  wait:seconds=>{while(seconds--){t+=1000;timers[1000]();}},send:async error=>{fail=error;timers[60000]();await new Promise(resolve=>setImmediate(resolve));}};
}
test('no wallboard idle credit, idle cutoff, foreground only, no stacked timers, immutable retry',async()=>{
 const c=clock();c.context.feature='live';c.wait(100);await c.send();assert.equal(c.calls.length,0);
 c.click();c.wait(65);c.focus(false);c.wait(80);c.focus(true);c.context.feature='orders';c.click();c.wait(2);
 const one=c.api.begin('orderCreate'),two=c.api.begin('orderShip');c.wait(4);one('successes');one('successes');c.wait(1);two('retries');c.wait(3);
 c.api.open('orderShip');c.api.close();await c.send(true);c.wait(2);await c.send(false);
 assert.deepEqual(c.calls[0],c.calls[1]);const rows=c.calls[0].rows;
 assert.equal(rows.find(r=>r.feature==='live').active_ms,60000);
 assert.equal(rows.find(r=>r.feature==='orders'&&!r.task).active_ms,5000);
 assert.equal(rows.find(r=>r.task==='orderCreate').successes,1);
 const r=rows.find(r=>r.task==='orderShip');assert.equal(r.retries,1);assert.equal(r.slow,1);assert.equal(r.wait_ms,5000);assert.equal(r.exits,1);
 assert.equal((await route(c.calls[0])).status,200);
 assert.doesNotMatch(JSON.stringify(c.calls),/fixture|sales/);
});
test('Taipei midnight splits active time, role change drops stale data',async()=>{
 const c=clock(now-12*3600000-2000);c.click();c.wait(6);await c.send();
 assert.deepEqual(c.calls[0].rows.map(r=>[r.day,r.active_ms]),[['2026-12-31',2000],['2027-01-01',4000]]);
 c.wait(4);const end=c.api.begin('orderCreate');c.context.role='warehouse';c.wait(1);end('successes');await c.send();assert.equal(c.calls.length,1);
});

test('focus handoff between two windows does not double count and switching functions separates duration',async()=>{
 const a=clock(),b=clock();b.focus(false);a.click();
 a.wait(5);b.wait(5);a.focus(false);b.focus(true);b.click();
 a.wait(5);b.wait(5);b.context.feature='picking';b.click();a.wait(3);b.wait(3);
 await a.send();await b.send();
 const rows=[...a.calls[0].rows,...b.calls[0].rows];
 assert.equal(rows.reduce((n,r)=>n+r.active_ms,0),13000);
 assert.equal(rows.find(r=>r.feature==='picking').active_ms,3000);
});
