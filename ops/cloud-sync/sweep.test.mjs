import test from 'node:test';
import assert from 'node:assert/strict';
import {centerStatus,sweep,verifyBacklog} from '../../erp-cloud-sync.mjs';
import {receive} from '../../erp-maintenance-cron.mjs';
test('preserve original review; only a full empty queue resolves a single pagination alert',async()=>{
 const slot=Date.parse('2026-12-28T06:17:00Z'),now=slot+3600000;
 const env={ERP_CRON_START:new Date(slot-60000).toISOString(),ERP_SYNC_START:new Date(now).toISOString()};
 for(const mode of ['pending','more','deferred','conflict','multiple','complete']){
  const {store}=fixture(),url=op=>new URL('https://internal/maintenance/'+op+'?job=mirror');
  const r={job:'mirror',slot,started:slot+500,ended:slot+30000,state:'review',
   reason:mode==='conflict'?'MIRROR_CONFLICT':'INCOMPLETE_QUERY',
   counts:{pending:12,created:11,checked:2079,linked:0,details:11,already:0,overflow:false,review:mode==='multiple'?2:1}};
  await store.put('receipt:'+slot,r);
  const x={clock:()=>now,db:async path=>{
   assert.match(path,/notion_page_id.is.null/);assert.doesNotMatch(path,/id=gt\./);
   return mode==='pending'?[{id:1}]:[];
  }};
  const audit=async()=> (await receive(store,url('audit'),env,now)).incidents;
  assert.equal((await audit()).length,1);
  await verifyBacklog(store,x,{state:'success',started:now,counts:{[mode]:true}});
  assert.equal((await audit()).length,mode==='complete'?0:1);
  assert.deepEqual(await store.get('receipt:'+slot),r);
  assert.equal(!!(await receive(store,url('status'),env,now)).history[0].backlogVerifiedAt,mode==='complete');
 }
});
import {scheduled} from '../../erp-maintenance-cron.mjs';
const start=Date.parse('2026-12-28T07:00:00Z'),period=300000;
const id=i=>'12345678-abcd-1234-abcd-'+String(i).padStart(12,'0');
const org=id(1),page=id(2);
function fixture(){
 const data=new Map();let tail=Promise.resolve();
 const store={get:async k=>structuredClone(data.get(k)),put:async(k,v)=>data.set(k,structuredClone(v)),
   delete:async k=>data.delete(k),list:async o=>new Map([...data].filter(([k])=>k.startsWith(o.prefix)).reverse().slice(0,o.limit)),
   transaction:f=>tail=tail.then(()=>f(store))};
 const j={id:id(3),organization_id:org,entity_id:page,action:'retry',module:'inventory_notion',
   dedupe_key:'inventory_notion:'+page,payload:{page_id:page,sku:'qa-01',stock:10},
   status:'pending',attempt_count:0,updated_at:new Date(start-period).toISOString()};
 let now=start;
 const p={id:page,parent:{database_id:'43d801b4a7874101bd12d8b8199385c7'},properties:{'料件編號':{rich_text:[{plain_text:'QA-01'}]},'目前庫存':{number:2}}};
 const x={j,p,store,writes:[],patches:0,clock:()=>now,context:async()=>({organization:{id:org},warehouse:{id:id(4)}}),
  isTest:()=>false,protectedNote:()=>false,run:i=>{now=start+i*period;return sweep(store,now+123,x)},
  async db(path,o={}){
   const u=new URL(path,'https://fixture.invalid'),q=u.searchParams;
   if(o.method)x.writes.push(u.pathname);
   if(path.startsWith('/rest/v1/erp_stock_logs?'))return [];
   if(path.startsWith('/rest/v1/materials?'))return [{sku:'QA-01',id:id(5),notion_page_id:page}];
   if(path.startsWith('/rest/v1/inventory_balances?'))return [{quantity:7,updated_at:1}];
   if(path.startsWith('/rest/v1/pick_lists?'))return [{status:'已領料'}];
   if(u.pathname!=='/rest/v1/erp_mirror_jobs'||q.get('organization_id')!=='eq.'+org)throw Error('unexpected');
   if(q.has('id')){
    if(q.get('status')!=='eq.'+j.status||q.get('updated_at')!=='eq.'+j.updated_at||q.get('attempt_count')!=='eq.'+j.attempt_count)return [];
    if(o.method)Object.assign(j,JSON.parse(o.body));
    return [structuredClone(j)];
   }
   if(q.get('status')==='neq.completed')return j.status==='failed'||j.module==='inventory_supabase'?[j]:[];
   if(!['pending','retrying'].includes(j.status)||j.module==='inventory_supabase')return [];
   if(q.get('attempt_count')==='gt.0')return j.attempt_count?[j]:[];
   return Date.parse(j.next_retry_at)>now?[]:[structuredClone(j)];
  },
  async notion(path,body,method){
   if(method==='PATCH'){
    x.patches++;
    if(x.offline)throw Error('private message');
    Object.assign(p.properties,body.properties);
    if(x.replace)Object.assign(j,{status:'pending',updated_at:new Date(now+200).toISOString()});
    if(x.lose)throw Error('receipt lost');
   }
   return structuredClone(p);
  }};
 return x;
}
test('same slot delivered 12 times, stale payload uses the authoritative balance, exact replay ignored',async()=>{
 const x=fixture();
 const out=await Promise.all(Array.from({length:12},()=>x.run(0)));
 assert.equal(out.filter(r=>r.duplicate).length,11);
 assert.equal(x.patches,1);assert.equal(x.p.properties.目前庫存.number,7);assert.equal(x.j.status,'completed');
 assert.deepEqual([...new Set(x.writes)],['/rest/v1/erp_mirror_jobs']);
 assert.equal((await x.run(1)).counts.completed,0);
});
test('lost Notion receipt is read back, never patched twice',async()=>{
 const x=fixture();x.lose=true;
 assert.equal((await x.run(0)).state,'retry');
 assert.equal((await x.run(1)).state,'success');
 assert.equal(x.j.status,'completed');assert.equal(x.patches,1);
});
test('backoff, bounded attempts, redacted stable incident until recovery',async()=>{
 const x=fixture(); x.offline=true;
 const ids=new Set();
 for(const i of [0,1,2,3,7,15,16]){
   await x.run(i);ids.add((await centerStatus(x.store,{},x.clock())).incident);
 }
 assert.deepEqual([...ids],['mirror-'+start+'-review']);assert.equal(x.patches,5);
 assert.equal(x.j.status,'failed');assert.equal(x.j.last_error,'cloud:SERVICE_UNAVAILABLE');
 x.j.status='completed';await x.run(17);
 assert.equal((await centerStatus(x.store,{},x.clock())).incident,null);
});
test('freshly enqueued newer job cannot be completed by old worker',async()=>{
 const x=fixture();x.replace=true;
 assert.equal((await x.run(0)).counts.replaced,1);assert.equal(x.j.status,'pending');
});
test('wrong page, SKU, protected history, archive or Supabase mutation never replayed',async()=>{
 for(const setup of [x=>x.p.id=id(8),x=>x.j.payload.sku='other',x=>x.j.action='archive',
  x=>{x.j.module='notes_notion';x.j.dedupe_key='notes_notion:'+page;x.protectedNote=()=>true},
  x=>x.j.module='inventory_supabase']){
  const x=fixture();setup(x);assert.equal((await x.run(0)).state,'review');assert.equal(x.patches,0);
  if(x.j.module==='inventory_supabase')assert.deepEqual(x.writes,[]);
 }
});
test('pick status only, never replay original transaction',async()=>{
 const x=fixture();Object.assign(x.j,{module:'workflow_notion',action:'update',dedupe_key:'workflow_notion:'+page,
 payload:{task:{action:'update',page_id:page,properties:{狀態:{select:{name:'已領料'}}}}}});
 x.p.parent.database_id='55552dd1-eb31-4d68-8127-63cc062a93f8';x.p.properties.狀態={select:{name:'缺料待補'}};
 assert.equal((await x.run(0)).counts.completed,1);assert.equal(x.p.properties.狀態.select.name,'已領料');
});
test('stale triggers, timeout, missed ticks and rolling 24-slot history',async()=>{
 const x=fixture();assert.ok((await sweep(x.store,start-period,x)).ignored);
 assert.equal((await centerStatus(x.store,{ERP_SYNC_START:new Date(start).toISOString()},start+3*period)).state,'missing');
 await x.store.put('center:last',{state:'running',slot:start,started:start});
 assert.equal((await centerStatus(x.store,{},start+130000)).state,'timeout');
 for(let i=1;i<=28;i++)await x.run(i);
 const status=await centerStatus(x.store,{},x.clock(),true);
 assert.equal(status.history.length,24);assert.equal(status.incident,null);
});
test('BOM uses active header and both exact Notion relations, never posts when missing',async()=>{
 for(const mismatch of [true,false]){
  const x=fixture(),db=x.db;
  Object.assign(x.j,{module:'bom_notion',action:'sync',dedupe_key:'bom_notion:batch',
   payload:{task:{id:'batch',rows:[{parent_sku:'QA-P',child_sku:'qa-c',quantity:0.0085}]}}});
  x.p.parent.database_id='6b67dc8d-bafb-49e8-9c39-bf66046a99fe';
  x.p.properties={母件:{relation:[{id:id(6)}]},子件:{relation:[{id:id(mismatch?8:7)}]},每台用量:{number:1}};
  x.db=async(path,o)=>{
    if(path.includes('/materials?')){
      const p=path.includes('QA-P');
      return [{id:id(p?6:7),sku:p?'QA-P':'QA-C',notion_page_id:id(p?6:7)}];
    }
    if(path.includes('/bom_headers?'))return [{id:id(8)}];
    if(path.includes('/bom_items?'))return [{quantity:0.0085,notion_page_id:page}];
    return db(path,o);
  };
  assert.equal((await x.run(0)).state,mismatch?'review':'success');
  assert.equal(x.patches,mismatch?0:1);
  assert.equal(x.p.properties.每台用量.number,mismatch?1:0.0085);
 }
});
test('inbound status cannot replace human notes',async()=>{
 const x=fixture(),db=x.db;
 Object.assign(x.j,{module:'workflow_notion',action:'update',dedupe_key:'workflow_notion:'+page,
  payload:{task:{action:'update',page_id:page,properties:{品管狀態:{select:{name:'品檢通過'}},備註:{rich_text:[]}}}}});
 x.db=(path,o)=>path.includes('/inbound_receipts?')?[{qc_status:'品檢通過',notes:''}]:db(path,o);
 x.p.parent.database_id='cff100a4-ddcd-4bda-b8d7-57d44c4b3ce4';
 x.p.properties={品管狀態:{select:{name:'待品檢'}},備註:{rich_text:[{plain_text:'qa'}]}};
 assert.equal((await x.run(0)).state,'review');assert.equal(x.patches,0);
});
test('five minute trigger only enters private shared mirror instance',async()=>{
 const env={PRODUCTION_SCHEDULE_GUARD:{idFromName:n=>n,get:n=>({fetch:(url,o)=>{
   assert.equal(n,'erp:maintenance:v1:mirror');assert.equal(o.method,'POST');
   assert.equal(url,'https://internal/maintenance/sweep?job=mirror&t='+start);return Response.json({ok:true});
 }})}};
 assert.ok((await scheduled({scheduledTime:start,cron:'*/5 * * * *'},env)).ok);
});
