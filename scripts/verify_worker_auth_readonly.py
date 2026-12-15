"""Verify the existing integration with GET requests only; never print secrets/data."""
import argparse
import json
import os
from datetime import datetime, timedelta, timezone
from urllib.parse import urlencode
from urllib.error import HTTPError
from urllib.request import Request, urlopen


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", choices=("preflight", "deployed"), required=True)
    args = parser.parse_args()
    token = os.environ.get("NOTION_TOKEN", "").strip()
    if not token:
        raise RuntimeError("Existing NOTION_TOKEN secret is required for compatibility verification")
    database_id = "43d801b4-a787-4101-bd12-d8b8199385c7"
    user_agent = "lematec-erp-auth-check/1.0"
    headers = {"Authorization": f"Bearer {token}", "Notion-Version": "2022-06-28", "User-Agent": user_agent}
    with urlopen(Request(f"https://api.notion.com/v1/databases/{database_id}", headers=headers), timeout=30) as response:
        data = json.load(response)
    if data.get("object") != "database" or data.get("id", "").replace("-", "") != database_id.replace("-", ""):
        raise RuntimeError("Existing token failed the ERP login database boundary")
    print("Existing integration can read the ERP login database: PASS")
    if args.stage == "deployed":
        url = "https://green-wave-c22f.vic-e93.workers.dev/api/reliability/summary"
        with urlopen(Request(url, headers={"Authorization": f"Bearer {token}", "User-Agent": user_agent}), timeout=30) as response:
            data = json.load(response)
        if data.get("error") or data.get("ok") is False:
            raise RuntimeError("Protected Worker read rejected the existing integration")
        print("Deployed protected Worker read with existing integration: PASS")
        try:
            urlopen(Request(url, headers={"User-Agent": user_agent}), timeout=30).close()
        except HTTPError as error:
            if error.code != 401:
                raise RuntimeError(f"Anonymous protected read returned HTTP {error.code}") from None
        else:
            raise RuntimeError("Anonymous protected read was unexpectedly accepted")
        print("Anonymous protected Worker read denied: PASS")
        manager_pilot = "https://green-wave-c22f.vic-e93.workers.dev/api/manager-pilot/"
        for role, expected in ((None, 401), ("production", 403), ("viewer", 403), ("manager", 200), ("vic", 200)):
            pilot_headers = {"User-Agent": user_agent, "Origin": "https://lematec-erp.pages.dev"}
            if role:
                pilot_headers.update({"Authorization": f"Bearer {token}", "X-ERP-Role": role})
            try:
                with urlopen(Request(manager_pilot + "session", headers=pilot_headers), timeout=30) as response:
                    if response.status != expected or json.load(response) != {"role": role, "synthetic": True}:
                        raise RuntimeError("Unexpected manager pilot session response")
            except HTTPError as error:
                if error.code != expected:
                    raise RuntimeError(f"Manager pilot session expected HTTP {expected}, got {error.code}") from None
        with urlopen(Request(manager_pilot + "today", headers=pilot_headers), timeout=30) as response:
            pilot = json.load(response)
        pilot_orders = pilot.get("orders")
        if (pilot.get("synthetic") is not True or not isinstance(pilot_orders, list) or not pilot_orders or
                any(not order.get("number", "").startswith("QA-ORDER-") for order in pilot_orders) or
                not any(order.get("number") == "QA-ORDER-001" and order.get("done") == 60 for order in pilot_orders)):
            raise RuntimeError("Manager pilot did not return the isolated synthetic report")
        print("Manager pilot: manager and Vic gates, unauthorized denial, and synthetic-only order read PASS", flush=True)
        outings_url = "https://green-wave-c22f.vic-e93.workers.dev/api/staff-outings"
        roster_headers = {
            "Authorization": f"Bearer {token}", "User-Agent": user_agent, "X-ERP-Role": "production",
        }
        with urlopen(Request(outings_url + "/roster", headers=roster_headers), timeout=30) as response:
            employees = json.load(response).get("employees")
        if (not isinstance(employees, list) or not employees or
                any(not isinstance(name, str) or not name.strip() for name in employees) or
                len(set(employees)) != len(employees)):
            raise RuntimeError("Staff outings could not read the existing leave roster")
        board_headers = {**roster_headers, "X-ERP-Role": "viewer"}
        with urlopen(Request(outings_url, headers=board_headers), timeout=30) as response:
            board = json.load(response)
        if (not isinstance(board.get("serverNow"), int) or
                any(not isinstance(board.get(key), list) for key in ("active", "returned"))):
            raise RuntimeError("Production staff outings read did not return the board contract")
        month = datetime.now(timezone(timedelta(hours=8))).strftime("%Y-%m")
        with urlopen(Request(outings_url + "?" + urlencode({"month": month}), headers=board_headers), timeout=30) as response:
            report = json.load(response)
        if (report.get("month") != month or
                any(not isinstance(report.get(key), list) for key in ("days", "employees"))):
            raise RuntimeError("Production staff outings did not return the monthly report")
        print("Staff outing calendar and monthly totals read: PASS", flush=True)
        readiness_url = "https://green-wave-c22f.vic-e93.workers.dev/api/orders/readiness"
        for role in ("manager", "purchase", "production"):
            with urlopen(Request(readiness_url, headers={**board_headers, "X-ERP-Role": role}), timeout=45) as response:
                readiness = json.load(response)
            if (readiness.get("source") != "notion+supabase" or not readiness.get("readAt") or
                    not isinstance(readiness.get("rows"), list) or any(
                        row.get("erpStatus") not in ("待領料", "待排程") or
                        row.get("state") not in ("pending", "shortage", "review", "issued_pending_sync", "scheduled") or
                        not isinstance(row.get("lines"), list)
                        for row in readiness["rows"])):
                raise RuntimeError("Shared formal readiness is unavailable")
            print(f"Formal material readiness role {role}: {len(readiness['rows'])} rows, read-only PASS", flush=True)
        try:
            urlopen(Request(outings_url, headers={"User-Agent": user_agent}), timeout=30).close()
        except HTTPError as error:
            if error.code != 401:
                raise RuntimeError(f"Anonymous staff outings read returned HTTP {error.code}") from None
        else:
            raise RuntimeError("Anonymous staff outings read was unexpectedly accepted")
        print(f"Staff outings: live roster {len(employees)} unique names, viewer read and anonymous denial PASS", flush=True)
        workstation = "https://green-wave-c22f.vic-e93.workers.dev/api/workstation/"
        for role, expected in ((None, 401), ("viewer", 403)):
            denied = {"User-Agent": user_agent}
            if role:
                denied.update({"Authorization": f"Bearer {token}", "X-ERP-Role": role})
            try:
                urlopen(Request(workstation + "orders", headers=denied), timeout=30).close()
            except HTTPError as error:
                if error.code != expected:
                    raise RuntimeError(f"Workstation read access expected {expected}, got {error.code}") from None
            else:
                raise RuntimeError("An unauthorized workstation read was unexpectedly accepted")
        floor_headers = {
            "Authorization": f"Bearer {token}", "User-Agent": user_agent, "X-ERP-Role": "manager",
        }
        print("Workstation unauthorized reads denied: PASS", flush=True)
        with urlopen(Request(workstation + "orders?planning=1", headers=floor_headers), timeout=30) as response:
            planning = json.load(response)
        planning_orders = planning.get("orders")
        # Compare currently open orders via the real CRM read contract. No business writes.
        with urlopen(Request(workstation + "mes", headers=floor_headers), timeout=45) as response:
            mes_rows = json.load(response)["orders"]
        mes = {row["id"]: row for row in mes_rows}
        print(f"MES read: {len(mes_rows)} rows, {len(mes)} distinct UUIDs", flush=True)
        if len(mes) != len(mes_rows):
            raise RuntimeError("MES identity duplicate")
        with urlopen(Request("https://green-wave-c22f.vic-e93.workers.dev/api/orders/list?scope=customer",
                            headers={"Authorization": f"Bearer {token}", "User-Agent": user_agent}), timeout=45) as response:
            result = json.load(response)
            feed = result["orders"]
            if not result.get("customerFeed") or result.get("truncated") or len(feed) != result["count"]:
                raise RuntimeError("Incomplete customer order feed")
            if len({r["id"].lower() for r in feed}) != len(feed):
                raise RuntimeError("Duplicate original IDs in customer order feed")
        print(f"CRM feed: {len(feed)} rows, {sum('mes' in r for r in feed)} summaries", flush=True)
        matched = 0
        for item in feed:
            row = mes.get(item["id"].lower())
            if not row or row["kind"] == "assembly":
                continue
            summary = item.get("mes") or {}
            if not summary or any(k in summary for k in ("batches", "lines", "workId", "note", "crew")):
                print("MES summary missing" if not summary else "Unexpected MES detail", flush=True)
                raise RuntimeError("Missing or unsafe MES summary")
            mismatched = [k for k in ("id", "planned", "status", "done", "sent", "rework", "review", "material") if summary.get(k) != row[k]]
            if mismatched:
                print("MES inconsistent fields", *mismatched, flush=True)
                raise RuntimeError("MES and ERP customer feed need recheck")
            matched += 1
        if matched != sum(row["kind"] != "assembly" for row in mes_rows):
            raise RuntimeError("Customer coverage mismatch in MES verification")
        print(f"MES authenticated read: {len(mes)} open rows, {matched} matching CRM feed rows, "
              f"{sum(r['done'] is not None for r in mes_rows)} with quantities, "
              f"{sum(r['review'] for r in mes_rows)} for review, "
              f"{sum(r['material']=='unknown' for r in mes_rows)} with material data unavailable", flush=True)
        if planning.get("source") != "notion" or not isinstance(planning_orders, list) or any(
            row.get("issueState") not in (None, "issued", "pending", "unknown") or "issueState" not in row
            for row in planning_orders
        ):
            raise RuntimeError("Embedded ERP production list could not read original orders")
        print(f"Embedded ERP production list read confirmed: {len(planning_orders)} orders", flush=True)
        manager_url = "https://green-wave-c22f.vic-e93.workers.dev/api/manager/"

        def read_manager(path, role=None, status=200):
            manager_headers = {"User-Agent": user_agent, "Origin": "https://lematec-erp.pages.dev"}
            if role:
                manager_headers.update({"Authorization": f"Bearer {token}", "X-ERP-Role": role})
            try:
                with urlopen(Request(manager_url + path, headers=manager_headers), timeout=45) as response:
                    if response.status != status:
                        raise RuntimeError("Unexpected formal manager response")
                    return json.load(response)
            except HTTPError as error:
                if error.code != status:
                    raise RuntimeError(f"Formal manager expected HTTP {status}, got {error.code}") from None
                return None

        read_manager("session", status=401)
        read_manager("session", "viewer", 403)
        read_manager("today", "purchase", 403)
        manager = read_manager("today", "manager")
        vic = read_manager("today", "vic")
        fields = ("id", "number", "erpStatus", "due", "planned")

        def original_rows(rows):
            return {row["id"]: tuple(row[key] for key in fields) for row in rows}

        if (manager.get("source") != "erp" or manager.get("synthetic") is not False or
                original_rows(manager["orders"]) != original_rows(planning_orders) or
                original_rows(vic["orders"]) != original_rows(manager["orders"]) or
                {row["id"]: row.get("sku") for row in vic["orders"]} !=
                {row["id"]: row.get("sku") for row in manager["orders"]} or
                any(row.get("sku") and row["sku"] != next(
                    (item.get("sku") for item in manager["orders"] if item["id"] == row["id"]), None)
                    for row in planning_orders) or
                any(manager[key] != vic[key] for key in ("day", "cases", "handover", "nextOrder", "history"))):
            raise RuntimeError("Manager workspace did not match the shared official ERP source")
        if manager["orders"]:
            order = manager["orders"][0]
            detail = read_manager("order?" + urlencode({"id": order["id"]}), "manager")
            if any(detail[key] != order[key] for key in (*fields, "sku")):
                raise RuntimeError("Formal manager order details did not match the original order")
        role_owners = {"warehouse": {"物料倉", "包材倉"}, "purchase": {"採購"},
                       "production": {"生管", "組立"}, "qc": {"品管"}}
        for role, owners in role_owners.items():
            inbox = read_manager("tasks", role)
            if (inbox.get("source") != "erp" or inbox.get("synthetic") is not False or
                    {case["id"]: case for case in inbox["cases"]} !=
                    {case["id"]: case for case in manager["cases"] if case["owner"] in owners}):
                raise RuntimeError("Formal department inbox did not match manager records")
        print(f"Formal manager and main ERP: {len(manager['orders'])} original orders, "
              f"{len(manager['cases'])} shared cases, handover "
              f"{'recorded' if manager['handover'] else 'pending'}; four department inboxes match", flush=True)
        production_headers = {**floor_headers, "X-ERP-Role": "production"}
        with urlopen(Request(workstation + "access?view=floor", headers=production_headers), timeout=30) as response:
            if json.load(response).get("signedIn") is not True:
                raise RuntimeError("Production role failed shared ERP workstation login")
        with urlopen(Request(workstation + "orders?view=floor", headers=production_headers), timeout=60) as response:
            visible_orders = json.load(response).get("orders")
        if not isinstance(visible_orders, list) or any(
            row.get("erpStatus") not in ("待領料", "待排程", "生產中", "待檢驗", "待出貨")
            or row.get("kind") not in ("assembly", "domestic", "overseas", "other")
            for row in visible_orders
        ):
            raise RuntimeError("Invalid floor scope for the production role")
        print(f"Production role ERP login and active work scope confirmed: {len(visible_orders)} orders", flush=True)
        if any("orderWork" not in row or "issueState" not in row for row in visible_orders):
            raise RuntimeError("Standalone production planning fields missing")
        sequence = [row for row in visible_orders if row["erpStatus"] in ("待排程", "生產中")]
        customers = [row for row in sequence if row["kind"] in ("domestic", "overseas")]
        warehouse_headers = {**floor_headers, "X-ERP-Role": "warehouse"}
        with urlopen(Request(workstation + "orders?view=floor", headers=warehouse_headers), timeout=60) as response:
            warehouse_orders = json.load(response).get("orders")
        if not isinstance(warehouse_orders, list) or any(
            row.get("issueState") not in (None, "issued", "pending", "unknown") or "orderWork" not in row
            for row in warehouse_orders
        ):
            raise RuntimeError("Warehouse priority issue queue could not be read")
        print(f"Standalone sequence read: {len(sequence)} active orders, {len(customers)} customer orders; warehouse issue read PASS", flush=True)
        customer = next((row for row in customers if row["erpStatus"] == "生產中"), None)
        if customer:
            path = "order?" + urlencode({"view": "floor", "id": customer["id"]})
            with urlopen(Request(workstation + path, headers=production_headers), timeout=60) as response:
                detail = json.load(response)
            if detail.get("source", {}).get("id") != customer["id"] or "orderWork" not in detail:
                raise RuntimeError("Standalone customer progress detail could not be read")
            print("Standalone customer progress original order read PASS", flush=True)

        qc_headers={**floor_headers,"X-ERP-Role":"qc"}
        with urlopen(Request(workstation + "qc-board",headers=qc_headers),timeout=30) as response:
            qc=json.load(response)
        if not isinstance(qc.get("settings"),dict) or any(not isinstance(qc.get(key),list) for key in ("rules","tasks")):
            raise RuntimeError("Workstation QC board is not available")
        try:
            urlopen(Request(workstation + "qc-board",headers=production_headers),timeout=30).close()
        except HTTPError as error:
            if error.code!=403: raise
        else:
            raise RuntimeError("The production role unexpectedly accessed production QC administration")
        print("Production QC board authorized for QC and denied for production role: PASS",flush=True)
        with urlopen(Request(workstation + "access-codes", headers=floor_headers), timeout=30) as response:
            setup = json.load(response)
        if setup.get("enabled") is not True or not isinstance(setup.get("grants"), list):
            raise RuntimeError("Standalone workstation credentials are not configured")
        try:
            urlopen(Request(workstation + "access", headers={
                "Authorization": "Workstation " + "0" * 40, "User-Agent": user_agent,
            }), timeout=30).close()
        except HTTPError as error:
            if error.code != 401:
                raise RuntimeError(f"Invalid standalone code returned HTTP {error.code}") from None
        else:
            raise RuntimeError("Invalid standalone code unexpectedly accepted")
        print("Standalone workstation access configuration and invalid-code rejection: PASS", flush=True)
        try:
            urlopen(Request(workstation + "activate", method="POST", data=b"{}", headers={
                "Content-Type": "application/json", "User-Agent": user_agent,
            }), timeout=30).close()
        except HTTPError as error:
            if error.code != 401 or "完整啟用連結" not in json.load(error).get("error", ""):
                raise RuntimeError("Deployed activation route did not reject a missing invitation") from None
        else:
            raise RuntimeError("Anonymous workstation activation was unexpectedly accepted")
        print("Standalone activation route denies unauthenticated requests: PASS", flush=True)
        with urlopen(Request(workstation + "orders", headers=floor_headers), timeout=60) as response:
            floor = json.load(response)
        rows = floor.get("orders")
        if floor.get("source") != "notion" or not isinstance(rows, list):
            raise RuntimeError("Workstation did not read the formal ERP order source")
        print(f"Workstation formal order list read: {len(rows)} non-Shopee orders", flush=True)
        linked = next((row for row in rows if row.get("kind") == "assembly" and row.get("productId")), None)
        if linked:
            with urlopen(Request(workstation + "order?" + urlencode({"id": linked["id"]}),
                                 headers=floor_headers), timeout=30) as response:
                scope = json.load(response)
            if scope.get("source", {}).get("id") != linked["id"] or not isinstance(scope.get("batches"), list):
                raise RuntimeError("Workstation did not read back the selected exact order")
            if set(scope.get("reportPeriod",{}).get("periods",{}))!={"am","pm"} or not isinstance(scope.get("qcTasks"),list):
                raise RuntimeError("The exact order did not expose both reporting periods and QC tasks")
        print(f"Workstation formal read: {len(rows)} orders, exact order detail {'PASS' if linked else 'unavailable (no linked candidate)'}, unauthorized reads denied")
        original = customer or linked
        sales_headers = {**floor_headers, "X-ERP-Role": "sales"}
        with urlopen(Request(workstation + "order-overdue", headers=sales_headers), timeout=30) as response:
            overdue = json.load(response)
        if (not overdue.get("readAt") or not isinstance(overdue.get("orders"), list) or any(
                set(row) != {"id", "slots"} or not row["id"] or not row["slots"] or
                any(slot not in ("am", "pm") for slot in row["slots"]) for row in overdue["orders"]
                )):
            raise RuntimeError("Overdue shift reports failed the read-only ERP order list contract")
        print("Order list overdue shift reports for ERP Sales: PASS", flush=True)
        with urlopen(Request(workstation + "order-overdue?history=1", headers=sales_headers), timeout=30) as response:
            history = json.load(response)
        days = history.get("days")
        if (not isinstance(days, list) or len(days) != 8 or days != sorted(set(days), reverse=True) or
                not isinstance(history.get("orders"), list) or any(
                    set(row) != {"id", "overdue"} or not row["id"] or not row["overdue"] or
                    any(entry.get("day") not in days or entry.get("slot") not in ("am", "pm")
                        for entry in row["overdue"]) for row in history["orders"]
                )):
            raise RuntimeError("Historical overdue reports failed the date and shift contract")
        print("Historical overdue shift reports for ERP Sales: PASS", flush=True)
        if original:
            path = "order-summary?" + urlencode({"id": original["id"], "report_day": days[1]})
            with urlopen(Request(workstation + path, headers=sales_headers), timeout=30) as response:
                report = json.load(response)
            if (report.get("orderId") != original["id"] or
                    not isinstance(report.get("hasActivity"), bool) or
                    (report.get("selectedReport") or {}).get("day") != days[1] or
                    set(report.get("daily", {})) != {"day", "target", "quantity", "activeMs", "pausedMs"} or
                    set(report.get("total", {})) != {"quantity", "activeMs", "pausedMs"} or
                    set(report.get("shiftReports", {})) != {"am", "pm"} or any(
                        set(row) != {"state", "required", "confirmed", "dueAt"} or row["state"] not in
                        ("upcoming", "not-required", "pending", "overdue", "reported")
                        for row in report["shiftReports"].values()
                    ) or
                    not isinstance(report.get("checkpoints"), list) or any(
                        set(row) != {"batch", "day", "slot", "confirmedAt", "quantity", "activeMs", "pausedMs", "content"}
                        for row in report["checkpoints"]
                    )):
                raise RuntimeError("Original order production summary failed the read-only contract")
            print("Original order production summary for ERP Sales: PASS", flush=True)
        # Nonexistent exact-match references prove filtering without creating test data.
        for path in ('/api/picking/list?order_id=00000000-0000-4000-8000-000000000000',
                     '/api/stock-log/list?mode=all&ref_no=ERP_READONLY_ABSENT_20260907'):
            with urlopen(Request('https://green-wave-c22f.vic-e93.workers.dev'+path, headers={'User-Agent':user_agent}),timeout=30) as response:
                result=json.load(response)
            if result.get('ok') is not True or result.get('rows') != []:
                raise RuntimeError('Timeline exact-match filter verification failed')
        print('Timeline exact-match read filters: PASS')
        # Read-only regression for the user's reported real order; emit counts only.
        order_no='BUSA16-2-1156'
        query=Request('https://api.notion.com/v1/databases/50b7ce68-437e-431f-9a4f-a0d0d65a7b25/query',
            data=json.dumps({'filter':{'property':'訂單號','title':{'equals':order_no}},'page_size':100}).encode(),
            headers={**headers,'Content-Type':'application/json'},method='POST')
        with urlopen(query,timeout=30) as response:
            matches=json.load(response)
        if len(matches.get('results',[]))!=1 or matches.get('has_more'):
            raise RuntimeError('Reported order is not uniquely identifiable')
        order_id=matches['results'][0]['id']
        path='/api/picking/list?'+urlencode({'order_id':order_id})
        with urlopen(Request('https://green-wave-c22f.vic-e93.workers.dev'+path,headers={'User-Agent':user_agent}),timeout=30) as response:
            picking=json.load(response)
        rows=picking.get('rows')
        if picking.get('ok') is not True or not isinstance(rows,list):
            raise RuntimeError('Reported real order picking read failed')
        if any(row.get('source_order_notion_page_id','').replace('-','')!=order_id.replace('-','') for row in rows):
            raise RuntimeError('Unrelated picking appeared in reported order')
        print(f'Reported order {order_no}: unique order and {len(rows)} linked picking records verified (read-only)')
        positive_id='3c9ff6f4-24bb-81ad-9798-e0ebf3847f44'
        with urlopen(Request('https://green-wave-c22f.vic-e93.workers.dev/api/picking/list?'+urlencode({'order_id':positive_id}),headers={'User-Agent':user_agent}),timeout=30) as response:
            positive=json.load(response)
        if positive.get('ok') is not True or not positive.get('rows') or any(row.get('source_order_notion_page_id')!=positive_id for row in positive['rows']):
            raise RuntimeError('Known v8 order positive picking regression failed')
        print(f"Known v8 order: {len(positive['rows'])} directly linked picking records verified (read-only)")



if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        # Do not log response bodies, headers, or credential-bearing objects.
        status = f" HTTP {error.code}" if isinstance(error, HTTPError) else ""
        print(f"Authorization compatibility verification failed: {type(error).__name__}{status}")
        raise SystemExit(1)
