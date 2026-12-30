const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const run=(a,b,c)=>{
 const i=html.indexOf(a),j=html.indexOf(b,i);
 assert.ok(i>=0&&j>i);vm.runInNewContext(html.slice(i,j),c);
};
test('one picking and one inbound read per manual refresh, never cache across cycles',async()=>{
 let pick=0,inbound=0,ready=0;
 const fresh=new Set();
 const c={isFresh:k=>fresh.has(k),orderReadinessSnapshot:{},loadPicks:async()=>{pick++;fresh.add('picks')},
 loadInbounds:async()=>{inbound++;fresh.add('inbounds')},loadOrderReadiness:async()=>ready++,progressCenterView:'orders'};
 run('async function loadTabData(','function invalidateBackgroundDataRefresh(',c);
 for(let n=1;n<=2;n++){
  const cycle=new Set();
  for(const t of ['orders','picking','ops','qc','inbound','schedule'])await c.loadTabData(t,{force:true,cycle});
  assert.deepEqual([pick,inbound,ready],[n,n,n]);
 }
 fresh.clear();await c.loadTabData('picking');assert.equal(pick,3);
});
test('429, invalid pagination and role change never publish partial Notion pages',async()=>{
 const c={TOKEN:'QA',ROLE:'manager'};run('async function dbQueryAll(','const FIRST_LOAD_DAYS=',c);
 for(const error of [{object:'error',status:429},{results:[],has_more:true},{object:'error',message:'offline'}]){
  let calls=0;c.notionAPI=async()=>{calls++;return error};await assert.rejects(c.dbQueryAll('qa'));assert.equal(calls,1);
 }
 c.notionAPI=async(_,__,q)=>q.start_cursor?{results:[2]}:{results:[1],has_more:true,next_cursor:'x'};
 assert.deepEqual(Array.from(await c.dbQueryAll('qa')),[1,2]);
 c.notionAPI=async()=>{c.ROLE='viewer';return {results:[3]}};await assert.rejects(c.dbQueryAll('qa'),/身分/);
});
test('hidden background pass sleeps, wakes exactly once, and cancels on invalidation',async()=>{
 const listeners=new Set(),jobs=new Map();let n=0,reads=0;
 const c={TOKEN:'qa',window:{},document:{hidden:true,addEventListener:(_,f)=>listeners.add(f),removeEventListener:(_,f)=>listeners.delete(f)},
 setTimeout:f=>{jobs.set(++n,f);return n},clearTimeout:id=>jobs.delete(id),shouldDelayAutoSync:()=>false,
 setSyncState(){},loadRoleComplements:async()=>0,rolePriorityTabs:()=>['picking'],loadTabData:async()=>{reads++;return 'skipped'}};
 run('function invalidateBackgroundDataRefresh(','async function refreshAll(',c);
 const fire=async()=>{const f=jobs.get(n);jobs.delete(n);await f()};
 await c.queueBackgroundDataRefresh();await fire();assert.equal(reads,0);assert.equal(listeners.size,1);
 c.document.hidden=false;for(const f of listeners)f();await fire();assert.equal(reads,1);assert.equal(listeners.size,0);
 c.document.hidden=true;await c.queueBackgroundDataRefresh();await fire();c.invalidateBackgroundDataRefresh();assert.equal(listeners.size,0);assert.equal(jobs.size,0);
});
test('C-order list needs no spreadsheet CDN and upload still loads its parser',async()=>{
 const c={window:{},DB:{corders:'qa'},dbQueryAll:async()=>[{id:'x'}],mapCorderPage:r=>r,markDataLoadMode(){},loadCorderReversalPending:async()=>{}};
 run('async function loadCorders(','async function autoCompleteCordersAfter7Days(',c);
 await c.loadCorders({strict:true,mode:'all',days:1,skipAutoComplete:true});assert.equal(c.window.corders[0].id,'x');
 const start=html.indexOf('async function importShopeeExcel(');
 assert.ok(html.slice(start,html.indexOf('XLSX.read(',start)).includes('await ensureXlsxLoaded()'));
});
test('three customer sources overlap, formal data wins even if legacy returns first',async()=>{
 const pending=new Map(),c={DB:{custMaster:'master',custDomestic:'dom',domesticTrade:'legacy'},customers:[],dbQueryAll:k=>new Promise(resolve=>pending.set(k,resolve)),getTitle:()=> 'A',getRichText:()=>'',markLoaded(){}};
 run('async function loadCustomersOnly(','async function loadLeavesOnly(',c);
 const read=c.loadCustomersOnly();assert.equal(pending.size,3);
 pending.get('legacy')([{properties:{'客戶':{select:{name:'A'}}}}]);pending.get('dom')([{id:'formal',properties:{}}]);pending.get('master')([]);
 await read;assert.deepEqual(Array.from(c.customers,r=>r.id),['formal']);
});
