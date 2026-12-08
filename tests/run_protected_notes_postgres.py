"""Run the protected-note transaction against isolated PostgreSQL only."""
import os
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

import psycopg
from psycopg.conninfo import conninfo_to_dict, make_conninfo
from psycopg.types.json import Jsonb

root = Path(__file__).resolve().parents[1] / "supabase" / "migrations"
base = os.environ["ERP_CAS_TEST_DB_URL"]
assert conninfo_to_dict(base)["dbname"] == "erp_conflict_test"
with psycopg.connect(base, autocommit=True) as db:
    db.execute("create database erp_protected_note_test")
dsn = make_conninfo(base, dbname="erp_protected_note_test")
org, other = uuid4(), uuid4()
original, mirror, second, unrelated = map(str, (uuid4(), uuid4(), uuid4(), uuid4()))
revision = "2026-11-13T00:31:16.748Z"
seen = "2026-10-01T01:02:03.004Z"
event = {"actor_role": "品管", "action": "回覆", "comment": "isolated", "created_at": revision}

with psycopg.connect(dsn) as db:
    for role in ("anon", "authenticated", "service_role"):
        if not db.execute("select 1 from pg_roles where rolname=%s", (role,)).fetchone():
            db.execute("create role " + role)
    db.execute("create table organizations(id uuid primary key)")
    db.execute("insert into organizations values (%s),(%s)", (org, other))
    for filename in ("20260730_012_notes_shadow.sql", "20260730_013_notes_primary_usage.sql",
                     "20261208_051_protected_note_receipts.sql", "20261208_051_protected_note_receipts.sql"):
        db.execute((root / filename).read_text(encoding="utf-8"))
    for note, page in ((original, mirror), (mirror, None), (second, None), (unrelated, None)):
        db.execute(
            "insert into erp_notes_shadow(organization_id,notion_page_id,actual_notion_page_id,body,"
            "target_roles,ack_roles,updated_at) values (%s,%s,%s,%s,array['廠長'],array['廠長'],%s)",
            (org, note, page, note, revision),
        )
        db.execute(
            "insert into erp_note_assignments(organization_id,note_key,role_name,status,seen_at,acknowledged_at)"
            " values (%s,%s,'廠長','read',%s,%s)", (org, note, seen, seen),
        )
    db.execute(
        "insert into erp_note_replies(organization_id,note_key,actor_role,action,created_at)"
        " values (%s,%s,'廠長','已讀',%s)", (org, mirror, seen),
    )
    assert not db.execute(
        "select has_function_privilege('anon', 'public.erp_protected_note_write(uuid,text,text,timestamptz,jsonb,jsonb)', 'execute')"
    ).fetchone()[0]
    assert not db.execute("select has_table_privilege('authenticated','public.erp_note_operation_receipts','select')").fetchone()[0]
    untouched = db.execute(
        "select to_jsonb(n) from erp_notes_shadow n where notion_page_id = any(%s) order by notion_page_id",
        ([mirror, second, unrelated],),
    ).fetchall()


def write(key="same-delivery", at=revision, body="new", note=original, organization=org, event_data=event):
    item = {"notion_page_id": note, "actual_notion_page_id": mirror, "body": body}
    with psycopg.connect(dsn) as db:
        return db.execute("select erp_protected_note_write(%s,%s,%s,%s,%s,%s)",
                          (organization, note, key, at, Jsonb(item), Jsonb(event_data))).fetchone()[0]


with ThreadPoolExecutor(max_workers=3) as pool:
    writes = list(pool.map(lambda _: write(), range(3)))
assert [row["status"] for row in writes] == ["recorded"] * 3
assert sum(not row["replayed"] for row in writes) == 1
assert len({row["event_id"] for row in writes}) == 1
assert write()["event_id"] == writes[0]["event_id"]
assert write(body="key reused")["status"] == "operation_conflict"
assert write(key="stale-revision")["status"] == "revision_conflict"
assert write(note=mirror)["status"] == "identity_conflict"
assert write(note=second)["status"] == "identity_conflict"
assert write(organization=other)["status"] == "identity_conflict"
new_revision = writes[0]["revision"]
try:
    write(key="rollback", at=new_revision, body="must not survive", event_data={**event, "created_at": "invalid-date"})
except psycopg.errors.InvalidDatetimeFormat:
    pass
else:
    raise AssertionError("Invalid event unexpectedly committed")

with psycopg.connect(dsn) as db:
    assert db.execute("select body from erp_notes_shadow where notion_page_id=%s", (original,)).fetchone()[0] == "new"
    assert db.execute("select count(*) from erp_note_operation_receipts").fetchone()[0] == 1
    assert db.execute("select count(*) from erp_note_replies where note_key=%s", (original,)).fetchone()[0] == 1
    assert db.execute("select count(*) from erp_note_replies where note_key=%s", (mirror,)).fetchone()[0] == 1
    assert db.execute("select to_jsonb(seen_at) from erp_note_assignments where note_key=%s", (original,)).fetchone()[0] == "2026-10-01T01:02:03.004+00:00"
    assert db.execute(
        "select to_jsonb(n) from erp_notes_shadow n where notion_page_id = any(%s) order by notion_page_id",
        ([mirror, second, unrelated],),
    ).fetchall() == untouched

print("PASS: concurrent receipt replay, CAS, rollback, historical and unrelated rows preserved")
