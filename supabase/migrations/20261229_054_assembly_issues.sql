-- One cumulative pick, one immutable transaction per component per operation.
create or replace function public.erp_assembly_issue_v608(
 p_org uuid,p_wh uuid,p_order uuid,p_parent uuid,p_pick uuid,p_plan integer,
 p_operation uuid,p_role text,p_lines jsonb
) returns jsonb language plpgsql security invoker set search_path=public,pg_temp as $$
declare
 master pick_lists%rowtype; parent materials%rowtype; hdr uuid; line record;
 t inventory_transactions%rowtype; issued numeric; newqty numeric; receipts jsonb:='[]';
 args jsonb; prior jsonb; remaining boolean:=false; cnt integer:=0; num text;
begin
 if (auth.jwt()->>'role') is distinct from 'service_role' or p_role not in ('vic','manager','warehouse','purchase')
    or p_order is null or p_operation is null or p_plan is null or p_plan<1 or p_role is null
    or jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines)<1 then
   raise exception '分批領料資料不完整或權限不足'; end if;
 perform pg_advisory_xact_lock(hashtextextended(p_org::text||':assembly:'||p_order::text,0));
 args=jsonb_build_array(p_order,p_parent,p_wh,p_plan,p_pick,p_role,p_lines);
 select * into master from pick_lists where id=p_pick and organization_id=p_org for update;
 if exists(select from pick_lists where organization_id=p_org and replace(lower(source_order_notion_page_id),'-','')=replace(p_order::text,'-','') and id<>p_pick)
    or (master.id is not null and (master.source_order_notion_page_id is distinct from p_order::text
      or master.source_payload->>'mode' is distinct from 'staged608' or master.archived_at is not null
      or master.production_quantity is distinct from p_plan or master.source_payload->>'parent' is distinct from p_parent::text
      or master.source_payload->>'warehouse' is distinct from p_wh::text or master.status not in ('缺料待補','已領料'))) then
    raise exception '原領料已異動，請重新核對'; end if;
 num=coalesce(master.pick_number,'PK-'||upper(replace(p_order::text,'-','')));
 if exists(select from inventory_transactions where organization_id=p_org and (source_id=p_order or source_number=num) and
    (source_type is distinct from 'order_pick_batch' or source_number is distinct from num or source_id is distinct from p_order
    or warehouse_id is distinct from p_wh or quantity_delta>=0 or idempotency_key not like 'staged608:'||p_order::text||':%'))
    then raise exception '已有回料或其他交易，請核對原單'; end if;
 prior=master.source_payload->'operations'->p_operation::text;
 if prior is not null then
    if prior->'args' is distinct from args then raise exception '操作編號內容不符'; end if;
    return (prior->'result')||'{"duplicate":true}'::jsonb;
 end if;
 if master.status='已領料' then raise exception '已領齊，請重新讀取'; end if;
 select * into strict parent from materials where id=p_parent and organization_id=p_org and archived_at is null for share;
 select id into strict hdr from bom_headers where organization_id=p_org and parent_material_id=p_parent and archived_at is null for share;
 perform 1 from bom_items where organization_id=p_org and bom_header_id=hdr for share;
 if master.id is null then
   insert into pick_lists(id,organization_id,pick_number,pick_type,status,production_quantity,product_display,picker_display,
     source_order_notion_page_id,source,source_payload)
   values(p_pick,p_org,num,'半成品組裝','缺料待補',p_plan,parent.sku,p_role,p_order::text,'ERP_ORDER',
     jsonb_build_object('mode','staged608','warehouse',p_wh,'parent',p_parent,'operations','{}'::jsonb));
 end if;
 for line in
    with req as (select component_material_id id,sum(quantity)*p_plan needed from bom_items
        where organization_id=p_org and bom_header_id=hdr group by component_material_id),
    submitted as (select * from jsonb_to_recordset(p_lines) as l(id uuid,need numeric,was numeric,take numeric))
    select req.id,req.needed,s.need,s.was,s.take,m.notion_page_id page,m.sku,m.name from req
     full join submitted s on req.id=s.id left join materials m on m.id=req.id and m.organization_id=p_org and m.archived_at is null order by req.id
 loop
    cnt=cnt+1;
    if nullif(line.page,'') is null or line.id=p_parent or line.needed<=0 or line.need is distinct from line.needed or line.need<>round(line.need,4)
       or line.take is null or line.take<0 or line.take<>round(line.take,4) then raise exception 'BOM 或本次用量不符，請重新預覽';end if;
    if master.id is null then
      insert into pick_items(organization_id,pick_list_id,material_id,required_quantity,picked_quantity,item_display,source_material_notion_page_id,status,source_payload)
        values(p_org,p_pick,line.id,line.need,0,line.sku,line.page,'缺料待補',jsonb_build_object('sku',line.sku));
    end if;
    select picked_quantity into strict issued from pick_items where organization_id=p_org and pick_list_id=p_pick and material_id=line.id and required_quantity=line.need for update;
    if issued is null or issued is distinct from line.was or issued+line.take>line.need or
      issued<>(select coalesce(-sum(quantity_delta),0) from inventory_transactions where organization_id=p_org and source_id=p_order and material_id=line.id)
    then raise exception '累計實領已異動或超出需求，請重新預覽';end if;
    newqty=issued+line.take;
    remaining=remaining or newqty<line.need;
    if line.take=0 then continue; end if;
    t=public.apply_inventory_transaction(p_org,p_wh,line.id,'領料扣除',-line.take,'組立領料 '||p_role,
       'staged608:'||p_order::text||':'||p_operation::text||':'||line.id::text,'order_pick_batch',p_order,num);
    if t.id is null or t.quantity_delta<>-line.take or t.source_id is distinct from p_order or t.material_id<>line.id then raise exception '扣料憑證不一致'; end if;
    update pick_items set picked_quantity=newqty,status=case when newqty=line.need then '已領料' else '缺料待補' end,inventory_transaction_id=t.id
       where pick_list_id=p_pick and material_id=line.id;
    insert into erp_stock_logs(client_trace_id,item_title,material_id,material_code,material_name,change_type,original_action,quantity,
      before_stock,after_stock,change_date,ref_no,operator_role,source,note)
    values('inventory-tx:'||t.id,'組立領料 '||line.sku,line.page,line.sku,line.name,'領料','組立領料',line.take,
       t.quantity_before,t.quantity_after,(now() at time zone 'Asia/Taipei')::date,num,p_role,'inventory_reconcile','原單 '||p_order||' 操作 '||p_operation);
    insert into erp_mirror_jobs(organization_id,dedupe_key,module,action,entity_id,payload,status,attempt_count,next_retry_at)
    values(p_org,'inventory_notion:'||line.page,'inventory_notion','retry',line.page,jsonb_build_object('page_id',line.page,'sku',line.sku,'stock',t.quantity_after),'pending',0,now())
    on conflict(organization_id,dedupe_key) do update set status='pending',attempt_count=0,next_retry_at=now(),completed_at=null,last_error=null,payload=excluded.payload,updated_at=now();
    receipts=receipts||jsonb_build_array(t.id);
 end loop;
 if jsonb_array_length(receipts)=0 or cnt<>jsonb_array_length(p_lines) or cnt<>(select count(distinct material_id) from pick_items where pick_list_id=p_pick)
    then raise exception '請核對所有料件及本次實領數量';end if;
 prior=jsonb_build_object('order_id',p_order,'operation',p_operation,'number',num,'partial',remaining,'transactions',receipts);
 update pick_lists set status=case when remaining then '缺料待補' else '已領料' end,picked_at=now(),picker_display=p_role,
    source_payload=jsonb_set(source_payload,array['operations',p_operation::text],jsonb_build_object('args',args,'result',prior,'at',now()))
    where id=p_pick;
 return prior;
end $$;
revoke all on function public.erp_assembly_issue_v608(uuid,uuid,uuid,uuid,uuid,integer,uuid,text,jsonb) from public,anon,authenticated;
grant execute on function public.erp_assembly_issue_v608(uuid,uuid,uuid,uuid,uuid,integer,uuid,text,jsonb) to service_role;
