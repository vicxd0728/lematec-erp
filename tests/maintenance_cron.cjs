const test=require('node:test'),assert=require('node:assert/strict');
const clock=import('../erp-maintenance-cron.mjs'),mirror=import('../erp-mirror-cron.mjs');
function paginationFixture(){
 const r={id:1,source:'erp_frontend',change_date:'2026-12-28',ref_no:'QA',change_type:'狀態更新',
  quantity:0,before_stock:0,after_stock:0,item_title:'QA → 待檢驗',client_trace_id:'abc'};
 const rich=plain_text=>({rich_text:[{plain_text}]});
 const page=(i,match=false)=>({id:i.toString(16).padStart(32,'0'),properties:{
  異動日期:{date:{start:r.change_date}},關聯單號:rich(r.ref_no),異動類型:{select:{name:r.change_type}},
  異動項目:{title:[{plain_text:match?r.item_title:'other'}]},異動數量:{number:0},異動前庫存:{number:0},異動後庫存:{number:0}
 }});
 const pages=Array.from({length:290},(_,i)=>page(i+1,i===245));
 const calls=[],writes=[];
 const x={r,page,pages,calls,writes,isTest:()=>false,
  async db(path,opt){
   if(opt){writes.push(opt);return [{id:1,...JSON.parse(opt.body)}]}
   return path.includes('id=neq.')?[]:[r];
  },
  async notion(path,q){
   if(path==='pages'){writes.push('create');throw Error('unexpected create')}
   calls.push(q);
   if(q.filter.and[1]?.property==='備註')return {results:x.tagged||[],has_more:false};
   const n=Number(q.start_cursor||0);
   return {results:pages.slice(n,n+100),has_more:n<200,next_cursor:n<200?String(n+100):null};
  }};
 return x;
}
test('status only: scan 290 results, verify reference and trace, reuse exactly one page',async()=>{
 const x=paginationFixture(),s=store(),{mirrorOne}=await mirror;
 assert.equal(await mirrorOne(1,x,s),'linked');
 assert.deepEqual(x.calls.map(q=>q.start_cursor),[undefined,'100','200',undefined]);
 assert.equal(x.calls[0].filter.and[1].rich_text.equals,'QA');
 assert.equal(x.calls[3].filter.and[1].rich_text.contains,'Supabase trace: abc');
 assert.equal(x.writes.length,1);
 assert.deepEqual(JSON.parse(x.writes[0].body),{notion_page_id:'00000000-0000-0000-0000-0000000000f6'});
 x.r.notion_page_id='00000000-0000-0000-0000-0000000000f6';
 assert.equal(await mirrorOne(1,x,s),'already');assert.equal(x.writes.length,1);
});
test('ambiguous pages, moved trace, incomplete, looping and failed cursors never write',async()=>{
 for(const mode of ['ambiguous','trace','missing','cycle','bad','down']){
  const x=paginationFixture(),{mirrorOne}=await mirror;
  if(mode==='ambiguous')x.pages[0]=x.page(1,true);
  else if(mode==='trace'){
   const p=x.page(301);p.properties.備註={rich_text:[{plain_text:'Supabase trace: abc'}]};x.tagged=[p];
  }else{
   const read=x.notion;
   x.notion=async(path,q)=>{
    if(!q.start_cursor)return read(path,q);
    if(mode==='down')throw Error('NOTION_503');
    return {results:[],has_more:mode==='bad'?undefined:true,next_cursor:mode==='cycle'?'100':null};
   };
  }
  await assert.rejects(mirrorOne(1,x,store()),/MIRROR_AMBIGUOUS|MIRROR_CONFLICT|INCOMPLETE_QUERY|NOTION_503/);
  assert.deepEqual(x.writes,[]);
 }
});
function store(){
 const data=new Map();let tail=Promise.resolve();
 const s={get:async k=>structuredClone(data.get(k)),put:async(k,v)=>data.set(k,structuredClone(v)),
  delete:async k=>data.delete(k),list:async()=>data,setAlarm:async()=>{},transaction:f=>(tail=tail.then(()=>f(s)))};
 return s;
}
const env={ERP_CRON_START:'2026-01-01T00:00:00Z'}, t=Date.parse('2026-12-28T06:17:00Z');
const url=(mode,ts=t)=>new URL('https://internal/maintenance/'+mode+'?job=mirror&t='+ts);
test('concurrent duplicate, old events and missing receipt across days',async()=>{
 const {receive}=await clock,s=store();
 const a=await Promise.all(Array.from({length:12},()=>receive(s,url('start'),env,t)));
 assert.equal(a.filter(x=>x.accepted).length,1);
 assert.equal(a.filter(x=>x.duplicate).length,11);
 assert.ok((await receive(s,url('start',t-21600000),env,t)).ignored);
 const d=await receive(s,url('status'),env,t+21600000+36*60000);
 assert.equal(d.history[0].state,'missing');assert.equal(d.history[1].state,'timeout');
 assert.equal(d.history.length,28);
 const watch=await receive(s,url('watch'),env,t+21600000+36*60000);
 assert.ok(watch.alerts>=2);
});
test('newly enabled clock never backfills older slots',async()=>{
 const {receive}=await clock,s=store(),env={ERP_CRON_START:new Date(t+100).toISOString()};
 assert.ok((await receive(s,url('start'),env,t+100)).ignored);
 const report=await receive(s,url('status'),env,t+100);
 assert.deepEqual(report.history,[]);assert.equal(report.next,t+21600000);
});
test('mirror lost acknowledgement, trace recovers without second create, only link updated',async()=>{
 const {mirrorOne}=await mirror,s=store();let created=0,linked=0,page;
 const row={id:1,change_type:'領料',source:'erp_frontend',item_title:'QA',quantity:.0085,before_stock:20,after_stock:19.9915,material_code:'QA',change_date:'2026-12-18',client_trace_id:'x1'};
 const deps={isTest:()=>false,db:async(path,opts)=>{
  assert.ok(path.startsWith('/rest/v1/erp_stock_logs?'));
  if(opts){assert.equal(opts.method,'PATCH');assert.deepEqual(Object.keys(JSON.parse(opts.body)),['notion_page_id']);assert.match(path,/is.null/);linked++;return [{id:1,notion_page_id:page.id}]}
  return path.includes('id=neq.')?[]:[row]
 },notion:async(path,data)=>{
  if(path!=='pages')return {results:page?[page]:[],has_more:false};
  created++;
  page={id:'b'.repeat(32),properties:JSON.parse(JSON.stringify(data.properties).replaceAll('"content":','"plain_text":'))};
  for(const prop of Object.values(page.properties)){
    const x=prop.rich_text||prop.title;if(x)x.forEach(v=>v.plain_text=v.text.plain_text);
  }
  throw Error('lost response');
 }};
 await assert.rejects(mirrorOne(1,deps,s),/lost response/);
 const saved=page;page=null;await assert.rejects(mirrorOne(1,deps,s),/UNCERTAIN_WRITE/);
 page=saved;assert.equal(await mirrorOne(1,deps,s),'linked');
 assert.equal(created,1);assert.equal(linked,1);
});
test('limit, uncertain readback and test data never reach stock operations',async()=>{
 const {prepareMirror}=await mirror;let writes=0;
 const deps={isTest:r=>r.id===5,plan:async()=>({checked:1,missing:Array(101).fill({})}),db:async(path,opts)=>{
  assert.ok(path.startsWith('/rest/v1/erp_stock_logs'));if(opts)writes++;
  return [{id:5},{id:7}]
 }};
 await assert.rejects(prepareMirror(deps),/DETAIL_LIMIT/);assert.equal(writes,0);
 deps.plan=async()=>({checked:1,missing:[{transaction_id:'qa',client_trace_id:'qa'}]});
 await assert.rejects(prepareMirror(deps),/DETAIL_READBACK/);assert.equal(writes,1);
 deps.plan=async()=>({checked:1,missing:[]});assert.deepEqual((await prepareMirror(deps)).ids,[7]);
});
test('redacted errors and successful mirror receipt with no write',async()=>{
 const {step}=await clock;
 for(const fail of [true,false]){
 const s=store(),slot=Date.now();await s.put('running',{job:'mirror',slot});
 await step(s,{plan:async()=>{if(fail)throw Error('private token');return {checked:9,missing:[]}},db:async()=>[]});
 const receipt=await s.get('receipt:'+slot);
 assert.equal(receipt.state,fail?'failed':'success');assert.ok(!JSON.stringify(receipt).includes('private'));
 assert.ok(!await s.get('running'));
 }
});
test('partial video source cannot overwrite existing library',async()=>{
 const {syncCatalog}=await import('../erp-catalog-cron.mjs');
 const data={metadata:{channelMetadataRenderer:{externalId:'UCeWrmRQ-mTIZPykcgbiVnHQ'}},contents:{twoColumnBrowseResultsRenderer:{tabs:[{tabRenderer:{selected:true,content:{richGridRenderer:{contents:[{richItemRenderer:{content:{videoRenderer:{videoId:'QA123456789',title:{runs:[{text:'QA'}]}}}}}]}}}}]}}};
 const source=async()=>new Response('var ytInitialData = '+JSON.stringify(data)+';</script>');
 const db=async(p,opt)=>{assert.equal(opt,undefined);return Array(400)};
 await assert.rejects(syncCatalog(db,t,source),/CATALOG_PARTIAL/);
 data.metadata.channelMetadataRenderer.externalId='foreign';
 await assert.rejects(syncCatalog(db,t,source),/CATALOG_CHANNEL/);
});

test('Cloudflare second and millisecond offsets collapse into one scheduled minute',async()=>{
 const {receive}=await clock,s=store();
 assert.ok((await receive(s,url('start',t+38542),env,t+40000)).accepted);
 assert.ok((await receive(s,url('start',t+59999),env,t+74000)).duplicate);
 assert.ok((await receive(s,url('start',t+60000),env,t+74000)).ignored);
 assert.equal((await s.get('running')).slot,t);
});
