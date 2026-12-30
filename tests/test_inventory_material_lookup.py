"""Verify the production lookup plan only in a disposable local database."""
import os
from pathlib import Path
import unittest
import uuid


@unittest.skipUnless(os.environ.get("ERP_CAS_TEST_DB_URL"), "isolated Postgres only")
class BalanceLookup(unittest.TestCase):
    def test_same_rows_and_no_scan_per_material(self):
        import psycopg
        from psycopg.conninfo import conninfo_to_dict
        options = conninfo_to_dict(os.environ["ERP_CAS_TEST_DB_URL"])
        self.assertEqual(options["dbname"], "erp_conflict_test")
        self.assertEqual(options["host"], "127.0.0.1")
        self.assertFalse(set(options) - {"host", "port", "user", "password", "dbname"})
        name = "qa_" + uuid.uuid4().hex
        sql = (Path(__file__).resolve().parents[1] / "supabase/migrations/20261231_inventory_material_lookup.sql").read_text(encoding="utf-8")
        with psycopg.connect(**options, hostaddr="127.0.0.1") as db:
            try:
                db.execute("CREATE SCHEMA " + name)
                db.execute("SET LOCAL search_path TO " + name)
                db.execute("CREATE TABLE inventory_balances (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), organization_id uuid, warehouse_id int, material_id uuid, quantity numeric, reserved_quantity numeric, UNIQUE(organization_id, warehouse_id, material_id))")
                db.execute("INSERT INTO inventory_balances(organization_id, warehouse_id, material_id, quantity, reserved_quantity) SELECT gen_random_uuid(),1,gen_random_uuid(),i*.0085,i%4 FROM generate_series(1,2075) i")
                db.execute("CREATE TABLE products AS SELECT material_id id FROM inventory_balances UNION ALL SELECT gen_random_uuid()")
                db.execute("INSERT INTO inventory_balances(organization_id,warehouse_id,material_id,quantity,reserved_quantity) SELECT organization_id,2,material_id,0,0 FROM inventory_balances LIMIT 5")
                db.execute("ANALYZE inventory_balances")
                db.execute("ANALYZE products")
                query = """SELECT p.id, (SELECT json_agg(i ORDER BY i.warehouse_id) FROM inventory_balances i WHERE i.material_id=p.id) FROM products p ORDER BY p.id"""
                before = db.execute(query).fetchall()
                for _ in range(2):
                    db.execute(sql.replace("public.", name+"."))
                self.assertEqual(before, db.execute(query).fetchall())
                plan=db.execute("EXPLAIN (ANALYZE, TIMING OFF, FORMAT JSON) "+query).fetchone()[0]
                self.assertIn("erp_inventory_balances_material_lookup", str(plan))
                db.execute("DROP INDEX erp_inventory_balances_material_lookup")
                self.assertEqual(before, db.execute(query).fetchall())
            finally:
                db.rollback()
