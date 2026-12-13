"""Concurrent supply-operation acceptance against an isolated PostgreSQL database."""
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from threading import Barrier
import json
import os
import psycopg
from psycopg.conninfo import conninfo_to_dict

root = Path(__file__).resolve().parents[1]
dsn = os.environ['ERP_SUPPLY_TEST_DB_URL']
assert conninfo_to_dict(dsn)['dbname'] == 'erp_supply_guard_test'
org='11111111-1111-4111-8111-111111111111'
a='aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
b='bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
first='cccccccc-cccc-4ccc-8ccc-cccccccccccc'
shared='dddddddd-dddd-4ddd-8ddd-dddddddddddd'
baseline=(root/'supabase/migrations/20261002_019_supply_chain_v1.sql').read_text(encoding='utf8')
guard=(root/'supabase/migrations/20261213_052_supply_global_operations.sql').read_text(encoding='utf8')
def event(uid,action='edit',h='hash'):
    return {'event_id':uid,'action':action,'request_hash':h}
with psycopg.connect(dsn,autocommit=True) as db:
    db.execute('create role anon; create role authenticated; create role service_role')
    db.execute('create table public.organizations(id uuid primary key); create table public.inbound_receipts(id uuid primary key)')
    db.execute(baseline)
    db.execute('insert into public.organizations values (%s)',(org,))
    db.execute('insert into public.erp_supply_jobs(id,organization_id,work_number,title,steps,events) values(%s,%s,%s,%s,%s::jsonb,%s::jsonb)',(a,org,'QA-A','QA-A','[{}]',json.dumps([event(first)])))
    db.execute('insert into public.erp_supply_jobs(id,organization_id,work_number,title,steps) values(%s,%s,%s,%s,%s::jsonb)',(b,org,'QA-B','QA-B','[{}]'))
    db.execute(guard);db.execute(guard)
    assert db.execute('select count(*) from public.erp_supply_operation_ids').fetchone()[0]==1
    assert db.execute("select to_regclass('public.inventory_balances') is null").fetchone()[0]
    assert db.execute("select relrowsecurity from pg_class where oid='public.erp_supply_operation_ids'::regclass").fetchone()[0]
    assert not db.execute("select has_table_privilege('anon','public.erp_supply_operation_ids','select')").fetchone()[0]
    assert not db.execute("select has_table_privilege('service_role','public.erp_supply_operation_ids','select')").fetchone()[0]
    db.execute('insert into public.erp_supply_jobs(id,organization_id,work_number,title,steps,events) values(%s,%s,%s,%s,%s::jsonb,%s::jsonb) on conflict(id) do nothing',(a,org,'QA-A','QA-A','[{}]',json.dumps([event(first)])))
    assert db.execute('select count(*) from public.erp_supply_operation_ids').fetchone()[0]==1
    try:
        db.execute('update public.erp_supply_jobs set events=events || %s::jsonb where id=%s',(json.dumps([event(first)]),b))
        raise AssertionError('legacy duplicate must fail')
    except psycopg.Error as exc:
        assert 'SUPPLY_OPERATION_ID_CONFLICT' in str(exc)
    try:
        db.execute("update public.erp_supply_jobs set events='[]'::jsonb where id=%s",(a,))
        raise AssertionError('history rewrite must fail')
    except psycopg.Error as exc:
        assert 'SUPPLY_HISTORY_IMMUTABLE' in str(exc)
    try:
        db.execute('update public.erp_supply_jobs set events=null where id=%s',(a,))
        raise AssertionError('null history must fail')
    except psycopg.Error as exc:
        assert 'SUPPLY_OPERATION_ID_INVALID' in str(exc)

barrier=Barrier(2)
def race(job):
    with psycopg.connect(dsn,autocommit=True) as db:
        barrier.wait()
        try:
            db.execute('update public.erp_supply_jobs set events=events || %s::jsonb where id=%s',(json.dumps([event(shared)]),job))
            return 'committed'
        except psycopg.Error as exc:
            assert 'SUPPLY_OPERATION_ID_CONFLICT' in str(exc),str(exc)
            return 'conflict'
with ThreadPoolExecutor(max_workers=2) as pool:
    result=list(pool.map(race,[a,b]))
assert sorted(result)==['committed','conflict'],result
with psycopg.connect(dsn,autocommit=True) as db:
    assert db.execute('select count(*) from public.erp_supply_operation_ids where operation_id=%s',(shared,)).fetchone()[0]==1
    assert db.execute("select count(*) from public.erp_supply_jobs j cross join lateral jsonb_array_elements(j.events) e where e->>'event_id'=%s",(shared,)).fetchone()[0]==1
    loser=a if result[0]=='conflict' else b
    assert db.execute('select jsonb_array_length(events) from public.erp_supply_jobs where id=%s',(loser,)).fetchone()[0]==(1 if loser==a else 0)
    db.execute('delete from public.erp_supply_jobs where id=%s',(a,))
    try:
        db.execute('insert into public.erp_supply_jobs(id,organization_id,work_number,title,steps,events) values(%s,%s,%s,%s,%s::jsonb,%s::jsonb)',(a,org,'QA-A','QA-A','[{}]',json.dumps([event(first)])))
        raise AssertionError('deleted job must not free operation id')
    except psycopg.Error as exc:
        assert 'SUPPLY_OPERATION_ID_CONFLICT' in str(exc)
    print('isolated PostgreSQL: legacy backfill, repeat migration, RLS, immutable history, cross-job race: PASS; no inventory tables')
