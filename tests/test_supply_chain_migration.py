"""Use a disposable local PostgreSQL cluster only. Never connect on import."""
import os
from pathlib import Path
import unittest
from uuid import uuid4

MIGRATIONS = Path(__file__).resolve().parents[1] / "supabase" / "migrations"
FILES = (
    "20261002_019_supply_chain_v1.sql",
    "20261002_020_supply_work_types.sql",
    "20261002_021_supply_job_archive.sql",
    "20261002_022_supply_template_sku.sql",
    "20261002_023_supply_job_due_at.sql",
)


def local_options(options):
    if (options.get("dbname") != "erp_conflict_test"
            or options.get("host") not in ("localhost", "127.0.0.1")
            or set(options) - {"host", "dbname", "user", "password", "port"}):
        raise ValueError("Use only the loopback erp_conflict_test database")
    return {**options, "hostaddr": "127.0.0.1", "connect_timeout": 5}


class SupplyMigrationTests(unittest.TestCase):
    def test_reject_non_local_or_unexpected_database(self):
        good = {"host": "localhost", "dbname": "erp_conflict_test"}
        self.assertEqual(local_options(good)["hostaddr"], "127.0.0.1")
        for change in ({"host": "example.invalid"}, {"dbname": "postgres"},
                       {"service": "remote"}, {"hostaddr": "192.0.2.1"}):
            with self.assertRaises(ValueError):
                local_options({**good, **change})

    def test_supply_chain_migrations_twice(self):
        dsn = os.environ.get("ERP_CAS_TEST_DB_URL")
        if not dsn:
            if __name__ == "__main__":
                self.fail("Set ERP_CAS_TEST_DB_URL to the disposable local PostgreSQL test database")
            self.skipTest("Integration only: set ERP_CAS_TEST_DB_URL or run scripts/test_supply_local.py")
        import psycopg
        from psycopg import sql
        from psycopg.conninfo import conninfo_to_dict

        options = local_options(conninfo_to_dict(dsn))
        name = "erp_supply_qa_" + uuid4().hex
        with psycopg.connect(**options, autocommit=True) as admin:
            self.assertEqual(admin.execute("select current_database(), host(inet_server_addr())").fetchone(),
                             ("erp_conflict_test", "127.0.0.1"))
            admin.execute(sql.SQL("CREATE DATABASE {} TEMPLATE template0").format(sql.Identifier(name)))
            try:
                with psycopg.connect(**{**options, "dbname": name}, autocommit=True) as db:
                    self.assertEqual(db.execute("select current_database()").fetchone()[0], name)
                    db.execute("create table public.organizations (id uuid primary key)")
                    db.execute("create table public.inbound_receipts (id uuid primary key)")
                    for _ in range(2):
                        for file in FILES:
                            db.execute((MIGRATIONS / file).read_text(encoding="utf-8"))
                        rows = db.execute("""
                            select relname, relrowsecurity from pg_class
                            where relnamespace='public'::regnamespace and relname in
                            ('erp_supply_jobs','erp_supply_suppliers','erp_supply_templates','erp_supply_work_types')
                        """).fetchall()
                        self.assertEqual(len(rows), 4)
                        self.assertTrue(all(row[1] for row in rows))
                        for table, required in {
                            "erp_supply_jobs": {"steps", "events", "version", "inbound_number", "inbound_receipt_id",
                                                "current_step", "archived_at", "archived_reason", "due_at"},
                            "erp_supply_templates": {"material_sku", "version", "last_operation_id", "updated_at"},
                        }.items():
                            columns = {row[0] for row in db.execute("""
                                select column_name from information_schema.columns
                                where table_schema='public' and table_name=%s""", (table,))}
                            self.assertFalse(required - columns)
            finally:
                admin.execute(sql.SQL("DROP DATABASE {}").format(sql.Identifier(name)))


if __name__ == "__main__":
    unittest.main()
