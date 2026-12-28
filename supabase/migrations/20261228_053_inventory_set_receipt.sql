-- Additive only. Never infer an adjustment from an old picking slip or change existing stock.
begin;
create or replace function public.erp_set_inventory_with_receipt(
  p_org uuid, p_warehouse uuid, p_material uuid, p_page uuid, p_sku text,
  p_expected numeric, p_version timestamptz, p_target numeric, p_op uuid,
  p_source text, p_role text, p_operator text, p_reason text
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public, pg_temp
as $$
declare
  m public.materials;
  b public.inventory_balances;
  tx public.inventory_transactions;
  proof public.audit_logs;
  op_key text := 'erp-stock-set:'||p_op;
  ref text := 'ADJ-'||p_op;
  kind text := case when p_source='duplicate_material_merge' then '合併料號' else '手動調整' end;
  replay boolean := false;
  signature jsonb;
  log_id bigint;
begin
  if coalesce(auth.jwt()->>'role','') <> 'service_role' or
     coalesce(p_role,'') not in ('vic','manager','sales','warehouse','purchase') or
     coalesce(p_source,'') not in ('manual_stock_edit','duplicate_material_merge') or
     (p_source='duplicate_material_merge' and p_role not in ('vic','manager')) then
    raise exception 'SET_DENIED';
  end if;
  if p_op is null or p_version is null or p_page is null or p_expected is null or
     p_target is null or p_target<0 or p_target>=1000000000000 or p_target=p_expected or
     p_target<>round(p_target,4) or (p_source='manual_stock_edit' and p_target<>trunc(p_target)) or
     length(btrim(coalesce(p_reason,''))) not between 1 and 500 or
     length(btrim(coalesce(p_operator,''))) not between 1 and 48 then
    raise exception 'SET_INVALID';
  end if;
  -- Serialize reuse of a single operation UUID even across different material IDs.
  perform pg_advisory_xact_lock(hashtextextended(op_key,0));
  select * into m from public.materials where id=p_material and organization_id=p_org
    and archived_at is null and upper(btrim(sku))=upper(btrim(p_sku))
    and replace(lower(notion_page_id::text),'-','')=replace(p_page::text,'-','') for share;
  if not found then raise exception 'SET_MATERIAL_CHANGED'; end if;
  select * into b from public.inventory_balances where organization_id=p_org and
    warehouse_id=p_warehouse and material_id=p_material for update;
  if not found then raise exception 'ERP_INVENTORY_CONFLICT'; end if;
  signature:=jsonb_build_object('source',p_source,'page',p_page,'sku',m.sku,
    'warehouse',p_warehouse,'balance_version',extract(epoch from p_version),'self_reported_operator',p_operator);
  select * into tx from public.inventory_transactions where organization_id=p_org and idempotency_key=op_key;
  if found then
    replay:=true;
    select * into proof from public.audit_logs where organization_id=p_org and
      entity_type='inventory_transactions' and entity_id=tx.id and action='inventory_set';
    if not found or proof.metadata is distinct from signature or proof.actor_role is distinct from p_role or
       tx.material_id is distinct from p_material or tx.quantity_before is distinct from p_expected or
       tx.quantity_after is distinct from p_target or tx.reason is distinct from p_reason then
      raise exception 'SET_KEY_CONFLICT';
    end if;
    select id into log_id from public.erp_stock_logs where client_trace_id='inventory-tx:'||tx.id;
    if not found then raise exception 'SET_MISSING_LOG'; end if;
  else
    if b.quantity is distinct from p_expected or b.updated_at is distinct from p_version then
      raise exception 'ERP_INVENTORY_CONFLICT';
    end if;
    tx:=public.apply_inventory_transaction(p_org,p_warehouse,p_material,kind,p_target-p_expected,
      p_reason,op_key,p_source,p_page,ref);
    if tx.id is null or tx.material_id is distinct from p_material or tx.source_number is distinct from ref or
       tx.quantity_before is distinct from p_expected or tx.quantity_after is distinct from p_target then
      raise exception 'SET_KEY_CONFLICT';
    end if;
    -- Operator name and reason stay in the restricted audit. The log projection carries role and reference.
    insert into public.audit_logs(organization_id,actor_role,action,entity_type,entity_id,entity_number,
      reason,before_data,after_data,metadata)
    values(p_org,p_role,'inventory_set','inventory_transactions',tx.id,ref,p_reason,
      jsonb_build_object('quantity',tx.quantity_before),jsonb_build_object('quantity',tx.quantity_after),signature);
    insert into public.erp_stock_logs(client_trace_id,source,item_title,material_id,material_name,
      material_code,change_type,original_action,quantity,before_stock,after_stock,change_date,
      ref_no,operator_role,note)
    values('inventory-tx:'||tx.id,'erp_frontend',kind||' '||m.sku,m.notion_page_id,coalesce(m.name,m.sku),
      m.sku,'手動調整',kind,abs(tx.quantity_delta),tx.quantity_before,tx.quantity_after,
      (tx.occurred_at at time zone 'Asia/Taipei')::date,ref,p_role,'庫存修改記錄 '||ref)
    returning id into log_id;
    insert into public.erp_mirror_jobs(organization_id,dedupe_key,module,action,entity_id,payload,status,next_retry_at)
    values(p_org,'inventory_notion:'||m.notion_page_id,'inventory_notion','retry',m.notion_page_id,
      jsonb_build_object('page_id',m.notion_page_id,'sku',m.sku,'stock',tx.quantity_after),'pending',now())
    on conflict (organization_id,dedupe_key) do update set payload=excluded.payload,action='retry',
      module=excluded.module,entity_id=excluded.entity_id,status='pending',attempt_count=0,last_error=null,
      completed_at=null,updated_at=clock_timestamp(),next_retry_at=now();
  end if;
  return jsonb_build_object('transaction_id',tx.id,'stock_log_id',log_id,'ref_no',ref,
    'duplicate',replay,'before_stock',tx.quantity_before,'after_stock',tx.quantity_after,
    'delta',tx.quantity_delta,'material_id',tx.material_id);
end;
$$;
revoke all on function public.erp_set_inventory_with_receipt(uuid,uuid,uuid,uuid,text,numeric,timestamptz,numeric,uuid,text,text,text,text) from public,anon,authenticated;
grant execute on function public.erp_set_inventory_with_receipt(uuid,uuid,uuid,uuid,text,numeric,timestamptz,numeric,uuid,text,text,text,text) to service_role;
commit;
