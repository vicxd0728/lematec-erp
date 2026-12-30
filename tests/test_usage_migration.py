"""Usage checks only run in the locally generated disposable QA cluster."""
import os
import unittest
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

class UsageMigration(unittest.TestCase):
    @unittest.skipUnless(os.environ.get('ERP_CAS_TEST_DB_URL'), 'local PostgreSQL required')
    def test_usage(self):
        import psycopg
        from psycopg import sql
        from psycopg.conninfo import conninfo_to_dict
        from psycopg.types.json import Jsonb
        from test_supply_chain_migration import local_options
        options = local_options(conninfo_to_dict(os.environ['ERP_CAS_TEST_DB_URL']))
        oid, batch = uuid4(), uuid4()
        name = 'usage_qa_' + uuid4().hex
        migration = Path('supabase/migrations/20261231_erp_usage.sql').read_text(encoding='utf8')
        with psycopg.connect(**options, autocommit=True) as db:
            for role in ['anon', 'authenticated']:
                if not db.execute("select 1 from pg_roles where rolname=%s", (role,)).fetchone():
                    db.execute(sql.SQL('create role {}').format(sql.Identifier(role)))
            db.execute(sql.SQL('create database {} template template0').format(sql.Identifier(name)))
        def connect():
            return psycopg.connect(**{**options, 'dbname': name}, autocommit=True)
        with connect() as db:
            db.execute('create table public.organizations(id uuid primary key)')
            db.execute('insert into public.organizations values(%s)', (oid,))
            db.execute(migration)
            db.execute(migration)
            today = db.execute("select (now() at time zone 'Asia/Taipei')::date::text").fetchone()[0]
            for role in ['anon', 'authenticated']:
                self.assertFalse(db.execute("select has_table_privilege(%s,'erp_usage_daily','select')", (role,)).fetchone()[0])
                self.assertFalse(db.execute("select has_function_privilege(%s,'erp_usage_record(uuid,uuid,text,text,int,jsonb)','execute')", (role,)).fetchone()[0])
            row = dict.fromkeys('active_ms visits clicks attempts successes retries rejected unknown wait_ms slow exits'.split(), 0)
            row.update(day=today,feature='orders',task='',active_ms=127,visits=1)
            def record(key, value=row):
                with connect() as con:
                    return con.execute("select public.erp_usage_record(%s,%s,'production','phone',616,%s)", (oid,key,Jsonb([value,value]))).fetchone()[0]
            with ThreadPoolExecutor(4) as pool:
                self.assertEqual(sum(pool.map(record,[batch]*8)),1)
                self.assertEqual(sum(pool.map(record,[uuid4() for _ in range(4)])),4)
            rid = uuid4()
            with self.assertRaises(psycopg.errors.CheckViolation):
                record(rid,{**row,'visits':-1,'feature':'floor'})
            self.assertTrue(record(rid))
            self.assertEqual(db.execute("select active_ms,visits from erp_usage_daily").fetchall(),[(1524,12)])
            db.execute("update erp_usage_daily set day=day-90")
            db.execute("update erp_usage_receipts set received_at=now()-interval '4 days'")
            db.execute("select erp_usage_expire()")
            self.assertEqual(db.execute("select count(*) from erp_usage_daily").fetchone()[0],0)
            self.assertEqual(db.execute("select count(*) from erp_usage_receipts").fetchone()[0],0)
