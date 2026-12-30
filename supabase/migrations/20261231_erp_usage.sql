-- Aggregate only. Retry UUIDs are random per batch, never employee or business IDs.
create table if not exists public.erp_usage_daily (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  day date not null, role text not null, device text not null, version integer not null,
  feature text not null, task text not null,
  active_ms bigint not null check (active_ms >= 0),
  visits bigint not null check (visits >= 0),
  clicks bigint not null check (clicks >= 0),
  attempts bigint not null check (attempts >= 0),
  successes bigint not null check (successes >= 0),
  retries bigint not null check (retries >= 0),
  rejected bigint not null check (rejected >= 0),
  unknown bigint not null check (unknown >= 0),
  wait_ms bigint not null check (wait_ms >= 0),
  slow bigint not null check (slow >= 0),
  exits bigint not null check (exits >= 0),
  primary key (organization_id,day,role,device,version,feature,task)
);
create table if not exists public.erp_usage_receipts (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  batch_id uuid not null, received_at timestamptz not null default now(),
  primary key (organization_id,batch_id)
);
create index if not exists erp_usage_received on public.erp_usage_receipts(received_at);
alter table public.erp_usage_daily enable row level security;
alter table public.erp_usage_receipts enable row level security;
revoke all on public.erp_usage_daily, public.erp_usage_receipts from public,anon,authenticated;
grant select,insert,update,delete on public.erp_usage_daily, public.erp_usage_receipts to service_role;

create or replace function public.erp_usage_record(p_org uuid,p_id uuid,p_role text,p_device text,p_version int,p_rows jsonb)
returns boolean language plpgsql security invoker set search_path=pg_catalog, public as $$
declare today date:=(now() at time zone 'Asia/Taipei')::date;
begin
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) not between 1 and 48
    or exists (select 1 from jsonb_array_elements(p_rows) n where (n->>'day')::date not between today-1 and today)
    then raise exception 'invalid usage batch'; end if;
  insert into public.erp_usage_receipts (organization_id,batch_id) values (p_org,p_id)
    on conflict do nothing;
  if not found then return false; end if;
  insert into public.erp_usage_daily as prev
    (organization_id,day,role,device,version,feature,task,active_ms,visits,clicks,attempts,successes,retries,rejected,unknown,wait_ms,slow,exits)
  select p_org,day,p_role,p_device,p_version,feature,task,
    sum(active_ms),sum(visits),sum(clicks),sum(attempts),sum(successes),sum(retries),sum(rejected),sum(unknown),sum(wait_ms),sum(slow),sum(exits)
  from jsonb_to_recordset(p_rows) as r(day date,feature text, task text,active_ms int,visits int,clicks int,attempts int,successes int,retries int,rejected int,unknown int,wait_ms int,slow int,exits int)
  group by day,feature,task order by day,feature,task
  on conflict (organization_id,day,role,device,version,feature,task) do update set
    active_ms=prev.active_ms+excluded.active_ms,
    visits=prev.visits+excluded.visits,
    clicks=prev.clicks+excluded.clicks,
    attempts=prev.attempts+excluded.attempts,
    successes=prev.successes+excluded.successes,
    retries=prev.retries+excluded.retries,
    rejected=prev.rejected+excluded.rejected,
    unknown=prev.unknown+excluded.unknown,
    wait_ms=prev.wait_ms+excluded.wait_ms,
    slow=prev.slow+excluded.slow,
    exits=prev.exits+excluded.exits;
  return true;
end $$;
create or replace function public.erp_usage_expire() returns void language sql security invoker set search_path=pg_catalog, public as $$
  delete from public.erp_usage_receipts where received_at < now()-interval '3 days';
  delete from public.erp_usage_daily where day < (now() at time zone 'Asia/Taipei')::date-89;
$$;
revoke all on function public.erp_usage_record(uuid,uuid,text,text,int,jsonb), public.erp_usage_expire() from public,anon,authenticated;
grant execute on function public.erp_usage_record(uuid,uuid,text,text,int,jsonb), public.erp_usage_expire() to service_role;
