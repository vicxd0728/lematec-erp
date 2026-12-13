begin;

-- Freeze supply writes only while existing events are indexed. No inventory tables are touched.
lock table public.erp_supply_jobs in share row exclusive mode;
create table if not exists public.erp_supply_operation_ids (
  operation_id uuid primary key,
  organization_id uuid not null,
  job_id uuid not null,
  action text not null,
  request_hash text,
  recorded_at timestamptz not null default now()
);
alter table public.erp_supply_operation_ids enable row level security;
revoke all on public.erp_supply_operation_ids from public, anon, authenticated, service_role;

do $$
begin
  if exists(select 1 from public.erp_supply_jobs j cross join lateral jsonb_array_elements(j.events) e
     where coalesce(e->>'event_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') then
    raise exception 'SUPPLY_OPERATION_LEGACY_INVALID';
  end if;
  if exists(select 1 from public.erp_supply_jobs j cross join lateral jsonb_array_elements(j.events) e
     group by (e->>'event_id')::uuid having count(*)>1) then
    raise exception 'SUPPLY_OPERATION_LEGACY_DUPLICATE';
  end if;
end $$;

insert into public.erp_supply_operation_ids(operation_id,organization_id,job_id,action,request_hash)
select (e->>'event_id')::uuid,j.organization_id,j.id,coalesce(e->>'action',''),e->>'request_hash'
from public.erp_supply_jobs j cross join lateral jsonb_array_elements(j.events) e
on conflict(operation_id) do nothing;

do $$
begin
  if exists(select 1 from public.erp_supply_jobs j cross join lateral jsonb_array_elements(j.events) e
    join public.erp_supply_operation_ids r on r.operation_id=(e->>'event_id')::uuid
    where (r.organization_id,r.job_id,r.action,r.request_hash) is distinct from
          (j.organization_id,j.id,coalesce(e->>'action',''),e->>'request_hash')) then
    raise exception 'SUPPLY_OPERATION_LEDGER_MISMATCH';
  end if;
end $$;

create or replace function public.erp_supply_guard_operation_ids()
returns trigger language plpgsql security definer set search_path = '' as $$
declare item jsonb; pos integer; old_count integer:=0; inserted_count integer; claimed record;
begin
  if new.events is null or jsonb_typeof(new.events)<>'array' then raise exception 'SUPPLY_OPERATION_ID_INVALID'; end if;
  if tg_op='UPDATE' then
    if old.events is null or jsonb_typeof(old.events)<>'array' then raise exception 'SUPPLY_HISTORY_IMMUTABLE'; end if;
    if (new.id,new.organization_id) is distinct from (old.id,old.organization_id) then raise exception 'SUPPLY_JOB_ID_IMMUTABLE'; end if;
    old_count:=jsonb_array_length(old.events);
    if jsonb_array_length(new.events)<old_count then raise exception 'SUPPLY_HISTORY_IMMUTABLE'; end if;
    if old_count>0 then
      for pos in 0..old_count-1 loop
        if new.events->pos is distinct from old.events->pos then raise exception 'SUPPLY_HISTORY_IMMUTABLE'; end if;
      end loop;
    end if;
  end if;
  if jsonb_array_length(new.events)>old_count then
    for pos in old_count..jsonb_array_length(new.events)-1 loop
      item:=new.events->pos;
      if coalesce(item->>'event_id','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        raise exception 'SUPPLY_OPERATION_ID_INVALID';
      end if;
      if exists(select 1 from jsonb_array_elements(new.events) with ordinality as x(e,n)
        where n<=pos and (e->>'event_id')::uuid=(item->>'event_id')::uuid) then
        raise exception 'SUPPLY_OPERATION_ID_CONFLICT';
      end if;
      insert into public.erp_supply_operation_ids(operation_id,organization_id,job_id,action,request_hash)
      values((item->>'event_id')::uuid,new.organization_id,new.id,coalesce(item->>'action',''),item->>'request_hash')
      on conflict(operation_id) do nothing;
      get diagnostics inserted_count = row_count;
      select organization_id,job_id,action,request_hash into claimed from public.erp_supply_operation_ids where operation_id=(item->>'event_id')::uuid;
      if (claimed.organization_id,claimed.job_id,claimed.action,claimed.request_hash) is distinct from
         (new.organization_id,new.id,coalesce(item->>'action',''),item->>'request_hash') then
        raise exception 'SUPPLY_OPERATION_ID_CONFLICT';
      end if;
      if tg_op='INSERT' and inserted_count=0 and not exists(select 1 from public.erp_supply_jobs where id=new.id and organization_id=new.organization_id) then
        raise exception 'SUPPLY_OPERATION_ID_CONFLICT';
      end if;
      -- Repeating an existing event inside a job history is never a new operation.
      if tg_op='UPDATE' and exists(select 1 from jsonb_array_elements(old.events) e where (e->>'event_id')::uuid=(item->>'event_id')::uuid) then
        raise exception 'SUPPLY_OPERATION_ID_CONFLICT';
      end if;
    end loop;
  end if;
  return new;
end $$;
revoke all on function public.erp_supply_guard_operation_ids() from public, anon, authenticated;
drop trigger if exists erp_supply_operation_guard on public.erp_supply_jobs;
create trigger erp_supply_operation_guard before insert or update of events,id,organization_id on public.erp_supply_jobs
for each row execute function public.erp_supply_guard_operation_ids();
commit;
