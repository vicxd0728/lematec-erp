// Isolated PostgreSQL only. Run with ERP_QA_PGLITE set to the installed @electric-sql/pglite.
const {PGlite}=require(process.env.ERP_QA_PGLITE||'@electric-sql/pglite');
const fs=require('node:fs'),assert=require('node:assert/strict'),{randomUUID:id}=require('node:crypto');
const sql=name=>fs.readFileSync('supabase/migrations/'+name+'.sql','utf8');
(async()=>{
 const db=new PGlite();
 try {
 await db.exec(`
 create role service_role; create role anon; create role authenticated;
 create schema auth; create schema app_private;
 create function auth.jwt() returns jsonb language sql as $$select '{"role":"service_role"}'::jsonb$$;
 create function auth.uid() returns uuid language sql as $$select null::uuid$$;
 create function app_private.in_current_organization(uuid) returns boolean language sql as $$select false$$;
 create function app_private.has_any_role(text[]) returns boolean language sql as $$select false$$;
 create table app_users(id uuid,auth_user_id uuid,active boolean);
 create table materials(id uuid primary key,organization_id uuid,sku text,notion_page_id text,name text,archived_at timestamptz);
 create table warehouses(id uuid primary key,organization_id uuid,active boolean);
 create table inventory_balances(organization_id uuid, warehouse_id uuid,material_id uuid,quantity numeric(16,4), updated_at timestamptz,unique(organization_id,warehouse_id,material_id));
 create table inventory_transactions(id uuid primary key default gen_random_uuid(), organization_id uuid,warehouse_id uuid,material_id uuid,transaction_type text,quantity_delta numeric,quantity_before numeric,quantity_after numeric,source_type text,source_id uuid,source_number text,reason text,idempotency_key text,created_by uuid,occurred_at timestamptz default now(),unique(organization_id,idempotency_key));
 create table audit_logs(organization_id uuid,actor_role text,action text,entity_type text,entity_id uuid,entity_number text,reason text,before_data jsonb,after_data jsonb,metadata jsonb);
 create table erp_mirror_jobs(organization_id uuid,dedupe_key text,module text,action text,entity_id text,payload jsonb,status text,next_retry_at timestamptz,attempt_count integer,last_error text,completed_at timestamptz,updated_at timestamptz,unique(organization_id,dedupe_key));`);
 await db.exec(sql('20260727_003_stock_logs').split('create index')[0]);
 await db.exec(process.env.ERP_QA_BASE_RPC?fs.readFileSync(process.env.ERP_QA_BASE_RPC,'utf8'):sql('20260728_005_inventory_rpc_service_role'));
 await db.exec(sql('20261228_053_inventory_set_receipt'));
 const org=id(),wh=id(),version='2026-12-24T00:00:00.123456Z';
 const one=async(q,p=[])=>(await db.query(q,p)).rows[0];
 await db.query('insert into warehouses values($1,$2,true)',[wh,org]);
 const call=async a=>(await one('select erp_set_inventory_with_receipt($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) result',a)).result;
 const counts=()=>one('select (select count(*)::int from inventory_transactions) tx,(select count(*)::int from erp_stock_logs) logs,(select count(*)::int from audit_logs) audit,(select count(*)::int from erp_mirror_jobs) jobs');
 const actions=[];
 for(const [before,target] of [[4048,4168],[2580,2620],[3616,3676]]){
   const mat=id(),page=id(),sku='QA-'+before;
   await db.query('insert into materials values($1,$2,$3,$4,$3,null)',[mat,org,sku,page]);
   await db.query('insert into inventory_balances values($1,$2,$3,$4,$5)',[org,wh,mat,before,version]);
   const a=[org,wh,mat,page,sku,before,version,target,id(),'manual_stock_edit','warehouse','QA Operator','QA reason'];
   actions.push(a);
   const qty=async()=>Number((await one('select quantity from inventory_balances where material_id=$1',[mat])).quantity);
   for(const table of ['erp_stock_logs','audit_logs','erp_mirror_jobs']){
     const old=await counts();
     await db.exec('alter table '+table+' add constraint qa_failure check(false) not valid');
     await assert.rejects(call(a),/qa_failure/);
     assert.deepEqual(await counts(),old);assert.equal(await qty(),before);
     await db.exec('alter table '+table+' drop constraint qa_failure');
   }
   for(const [i,v,re] of [[3,id(),/SET_MATERIAL_CHANGED/],[6,version.replace('456','457'),/ERP_INVENTORY_CONFLICT/],[11,'',/SET_INVALID/],[10,'ai',/SET_DENIED/]])await assert.rejects(call(a.with(i,v)),re);
   await db.exec('set role anon');
   await assert.rejects(call(a),/permission denied/);
   await db.exec('reset role');
   const [r,t]=await Promise.all([call(a),call(a)]);
   assert.equal(r.duplicate,false);assert.equal(t.duplicate,true);
   assert.equal(r.transaction_id,t.transaction_id);assert.equal(r.stock_log_id,t.stock_log_id);
   assert.equal(r.delta,target-before);assert.equal(await qty(),target);
   assert.equal(r.ref_no,'ADJ-'+a[8]);
   await assert.rejects(call(a.with(8,id())),/ERP_INVENTORY_CONFLICT/);
   for(const [i,v] of [[7,target+1],[10,'manager'],[11,'QA Other'],[12,'changed']])await assert.rejects(call(a.with(i,v)),/SET_KEY_CONFLICT/);
   const row=await one('select * from erp_stock_logs where id=$1',[r.stock_log_id]);
   assert.equal(row.client_trace_id,'inventory-tx:'+r.transaction_id);
   assert.equal(row.operator_role,'warehouse');assert.equal(row.material_code,sku);
   assert.equal(Number(row.before_stock),before);assert.equal(Number(row.after_stock),target);
   assert.doesNotMatch(JSON.stringify(row),/QA Operator|QA reason/);
   const audit=await one('select * from audit_logs where entity_id=$1',[r.transaction_id]);
   assert.equal(audit.metadata.self_reported_operator,'QA Operator');
   assert.equal(audit.reason,'QA reason');
 }
 assert.deepEqual(await counts(),{tx:3,logs:3,audit:3,jobs:3});
 await assert.rejects(call(actions[1].with(8,actions[0][8])),/SET_KEY_CONFLICT/);
 const a=actions[0],v=(await one('select updated_at::text as v from inventory_balances where material_id=$1',[a[2]])).v;
 await call(a.with(5,a[7]).with(6,v).with(7,4048).with(8,id()));
 assert.equal((await call(a)).duplicate,true);
 await assert.rejects(call(a.with(8,id())),/ERP_INVENTORY_CONFLICT/);
 assert.equal((await one('select (payload->>\'stock\')::numeric::int as n from erp_mirror_jobs where entity_id=$1',[a[3]])).n,4048);
 assert.deepEqual(await counts(),{tx:4,logs:4,audit:4,jobs:3});
 console.log('PASS: three synthetic adjustments, nine atomic rollbacks, role, replay, changed request, reused key, stale version, latest outbox');
 }finally{await db.close()}
})().catch(e=>{console.error(e.message,e.where,e.stack?.slice(0,600));process.exitCode=1});
