// Run only in an ephemeral local PGlite instance, no HTTP and no production credentials.
const {PGlite}=require(process.env.ERP_PGLITE||'@electric-sql/pglite'),assert=require('node:assert/strict'),fs=require('node:fs');
async function prepare(){
const db=new PGlite(), q=async sql=>(await db.query(sql)).rows;
await db.exec(`
create role anon;create role authenticated;create role service_role;
create schema auth;create function auth.jwt() returns jsonb language sql as $$ select '{"role":"service_role"}'::jsonb $$;
create function auth.uid() returns uuid language sql as $$ select null::uuid $$;
create schema app_private;create function app_private.in_current_organization(uuid) returns boolean language sql as $$select false$$;
create function app_private.has_any_role(text[]) returns boolean language sql as $$select false$$;
create table app_users(id uuid,auth_user_id uuid,active boolean);
create table materials(id uuid,organization_id uuid,notion_page_id text,sku text,name text,archived_at timestamptz);
create table warehouses(id uuid,organization_id uuid,active boolean);
create table inventory_balances(organization_id uuid,warehouse_id uuid,material_id uuid,quantity numeric(16,4),updated_at timestamptz,unique(organization_id,warehouse_id,material_id));
create table inventory_transactions(id uuid primary key default gen_random_uuid(),organization_id uuid,warehouse_id uuid,material_id uuid,transaction_type text,quantity_delta numeric,quantity_before numeric,quantity_after numeric,source_type text,source_id uuid,source_number text,reason text,idempotency_key text,created_by uuid,unique(organization_id,idempotency_key));
create table bom_headers(id uuid primary key default gen_random_uuid(),organization_id uuid not null,parent_material_id uuid not null,version int4,status text,effective_from date,effective_to date,notes text,notion_page_id text,created_by uuid,approved_by uuid,approved_at timestamptz,archived_at timestamptz,created_at timestamptz,updated_at timestamptz);
create table bom_items(id uuid primary key default gen_random_uuid(),organization_id uuid not null,bom_header_id uuid not null,component_material_id uuid not null,quantity numeric not null,sequence int4,scrap_rate numeric,notes text,notion_page_id text,created_at timestamptz,updated_at timestamptz);
create table pick_items(id uuid primary key default gen_random_uuid(),organization_id uuid not null,pick_list_id uuid not null,material_id uuid,required_quantity numeric not null,picked_quantity numeric,inventory_transaction_id uuid,notes text,notion_page_id text,created_at timestamptz,updated_at timestamptz,item_display text,item_type text,status text,source_material_notion_page_id text,notion_created_at timestamptz,notion_last_edited_at timestamptz,source_payload jsonb,is_historical_migration bool);
create table pick_lists(id uuid primary key default gen_random_uuid(),organization_id uuid not null,pick_number text not null,pick_type text,order_id uuid,status text,production_quantity numeric,picked_at timestamptz,picked_by uuid,notes text,notion_page_id text,archived_at timestamptz,created_by uuid,created_at timestamptz,updated_at timestamptz,product_display text,picker_display text,source_order_notion_page_id text,source text,notion_created_at timestamptz,notion_last_edited_at timestamptz,source_payload jsonb);
create table erp_mirror_jobs(id uuid primary key default gen_random_uuid(),organization_id uuid not null,dedupe_key text not null,module text not null,action text not null,entity_id text,payload jsonb,status text,attempt_count int4,last_error text,next_retry_at timestamptz,completed_at timestamptz,created_at timestamptz,updated_at timestamptz,unique(organization_id,dedupe_key));
create table erp_stock_logs(id int8,notion_page_id text,item_title text,material_id text,material_name text,material_code text,change_type text,original_action text,quantity numeric,before_stock numeric,after_stock numeric,change_date date,ref_no text,operator_role text,note text,source text,client_trace_id text,created_at timestamptz);
CREATE OR REPLACE FUNCTION public.apply_inventory_transaction(p_organization_id uuid, p_warehouse_id uuid, p_material_id uuid, p_transaction_type text, p_quantity_delta numeric, p_reason text, p_idempotency_key text, p_source_type text DEFAULT NULL::text, p_source_id uuid DEFAULT NULL::uuid, p_source_number text DEFAULT NULL::text)
 RETURNS inventory_transactions
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'app_private', 'pg_temp'
AS $function$
declare
  before_qty numeric(16,4);
  after_qty numeric(16,4);
  actor_id uuid;
  existing_tx public.inventory_transactions;
  result_tx public.inventory_transactions;
  jwt_role text := coalesce(auth.jwt() ->> 'role', '');
begin
  if btrim(coalesce(p_idempotency_key, '')) = '' then
    raise exception 'Inventory idempotency key is required';
  end if;
  if jwt_role <> 'service_role'
     and (
       not app_private.in_current_organization(p_organization_id)
       or not app_private.has_any_role(array['vic','manager','sales','warehouse','purchase','qc'])
     ) then
    raise exception 'Insufficient permission for inventory transaction';
  end if;
  if p_quantity_delta = 0 then
    raise exception 'Inventory delta cannot be zero';
  end if;
  if btrim(coalesce(p_reason,'')) = '' then
    raise exception 'Inventory reason is required';
  end if;

  select * into existing_tx
  from public.inventory_transactions
  where organization_id = p_organization_id
    and idempotency_key = p_idempotency_key;
  if found then
    return existing_tx;
  end if;

  if not exists (
    select 1 from public.materials m
    where m.id = p_material_id
      and m.organization_id = p_organization_id
      and m.archived_at is null
  ) then
    raise exception 'Material is missing, archived, or belongs to another organization';
  end if;
  if not exists (
    select 1 from public.warehouses w
    where w.id = p_warehouse_id
      and w.organization_id = p_organization_id
      and w.active
  ) then
    raise exception 'Warehouse is missing, inactive, or belongs to another organization';
  end if;

  insert into public.inventory_balances (organization_id, warehouse_id, material_id, quantity)
  values (p_organization_id, p_warehouse_id, p_material_id, 0)
  on conflict (organization_id, warehouse_id, material_id) do nothing;

  select quantity into before_qty
  from public.inventory_balances
  where organization_id = p_organization_id
    and warehouse_id = p_warehouse_id
    and material_id = p_material_id
  for update;

  -- Recheck after the row lock in case another transaction committed the same key.
  select * into existing_tx
  from public.inventory_transactions
  where organization_id = p_organization_id
    and idempotency_key = p_idempotency_key;
  if found then
    return existing_tx;
  end if;

  after_qty := before_qty + p_quantity_delta;
  -- Existing legacy negatives may be repaired by positive receipts in steps.
  -- Any outbound deduction that would remain negative is still blocked.
  if p_quantity_delta < 0 and after_qty < 0 then
    raise exception 'Insufficient inventory: before %, delta %, after %',
      before_qty, p_quantity_delta, after_qty;
  end if;

  update public.inventory_balances
  set quantity = after_qty, updated_at = now()
  where organization_id = p_organization_id
    and warehouse_id = p_warehouse_id
    and material_id = p_material_id;

  select id into actor_id
  from public.app_users
  where auth_user_id = auth.uid() and active
  limit 1;

  insert into public.inventory_transactions (
    organization_id, warehouse_id, material_id, transaction_type,
    quantity_delta, quantity_before, quantity_after,
    source_type, source_id, source_number, reason, idempotency_key, created_by
  ) values (
    p_organization_id, p_warehouse_id, p_material_id, p_transaction_type,
    p_quantity_delta, before_qty, after_qty,
    p_source_type, p_source_id, p_source_number, p_reason, p_idempotency_key, actor_id
  )
  on conflict (organization_id, idempotency_key) do nothing
  returning * into result_tx;

  if result_tx.id is null then
    select * into result_tx
    from public.inventory_transactions
    where organization_id = p_organization_id
      and idempotency_key = p_idempotency_key;
  end if;

  return result_tx;
end;
$function$
;
`);
await db.exec(fs.readFileSync('supabase/migrations/20261229_054_assembly_issues.sql','utf8'));
const id=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0'), [org,wh,order,parent,pick,h,a,b]=Array.from({length:8},(_,i)=>id(i+1));
await db.exec(`insert into warehouses values('${wh}','${org}',true);
insert into materials select x::uuid,'${org}',x,x,x,null from unnest(array['${a}','${b}','${parent}']) x;
insert into inventory_balances values('${org}','${wh}','${a}',100),('${org}','${wh}','${b}',0.51);
insert into bom_headers(id,organization_id,parent_material_id) values('${h}','${org}','${parent}');
insert into bom_items(organization_id,bom_header_id,component_material_id,quantity) values('${org}','${h}','${a}',1),('${org}','${h}','${b}',0.0085);`);
return {db,q,id,org,wh,order,parent,pick,h,a,b};
}
module.exports=prepare;
if(require.main===module)(async()=>{
const {db,q,id,org,wh,order,parent,pick,h,a,b}=await prepare();
const issue=async(op,x,y,p=0,r=0,role='warehouse')=>(await db.query('select erp_assembly_issue_v608($1,$2,$3,$4,$5,$6,$7,$8,$9) receipt',[org,wh,order,parent,pick,100,id(op),role,JSON.stringify([{id:a,need:100,was:p,take:x},{id:b,need:.85,was:r,take:y}])])).rows[0].receipt;
const count=async()=>+(await q('select count(*) n from inventory_transactions'))[0].n;
await assert.rejects(issue(40,100,.85),/Insufficient/);
await assert.rejects(issue(40,100,.51,0,0,'sales'));
assert.equal(await count(),0);
const [first,retry]=await Promise.all([issue(41,100,.51),issue(41,100,.51)]);
assert.ok(first.partial&&retry.duplicate);assert.equal(await count(),2);
await assert.rejects(issue(41,10,.51));await assert.rejects(issue(42,100,.51));
await db.exec("update inventory_balances set quantity=.34 where material_id='"+b+"'");
await assert.rejects(issue(43,0,.35,100,.51));assert.equal(await count(),2);
const fills=await Promise.allSettled([issue(44,0,.34,100,.51),issue(45,0,.34,100,.51)]);
assert.equal(fills.filter(t=>t.status==='fulfilled'&&!t.value.partial).length,1);
assert.equal(await count(),3);assert.ok((await issue(44,0,.34,100,.51)).duplicate);
assert.equal(+(await q('select sum(quantity) n from inventory_balances'))[0].n,0);
assert.equal(+(await q('select count(*) n from erp_stock_logs'))[0].n,3);
assert.equal(+(await q('select count(*) n from erp_mirror_jobs'))[0].n,2);
assert.equal((await q('select status from pick_lists'))[0].status,'已領料');
await db.exec("update pick_lists set status='已沖銷'");await assert.rejects(issue(44,0,.34,100,.51));
console.log('PASS isolated PostgreSQL staged issue, shortage rollback, retries, mismatch, supplement, reversal fence and receipts');await db.close();
})().catch(e=>{console.error(e.message,e.where);process.exitCode=1});
