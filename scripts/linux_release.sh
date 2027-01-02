#!/bin/bash
# Run exclusively on a clean Linux extraction of the git archive, with no production credentials.
set -euo pipefail
export PYTHONDONTWRITEBYTECODE=1 PYTHONUTF8=1 TZ=UTC
test "$(uname -s)" = Linux
test ! -e erp_version && test -f ERP_VERSION
test ! -e _publish
test "$(node -p 'process.versions.node.split(".")[0]')" = 24
python3 -c 'import sys; assert sys.version_info >= (3,11)'
node -e "if (new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei'}).format(new Date(0))!=='1970-01-01')throw Error('Need full ICU and Asia/Taipei data')"
export ERP_PAGES_RUN_NUMBER="$(python3 scripts/release_version.py)"
test -n "$ERP_PAGES_RUN_NUMBER"
export SUPABASE_ANON_KEY="isolated-linux-fixture"
python3 - <<'PY'
import pathlib,subprocess,textwrap
s=pathlib.Path('.github/workflows/cloudflare-pages.yml').read_text()
part=textwrap.dedent(s.split('- name: Prepare deploy assets')[1].split('run: |')[1]).strip()
if not part.startswith('rm -rf _publish\n') or 'wrangler' in part:raise SystemExit('review packaging changes')
subprocess.run(['bash','-euo','pipefail','-c',part.split('\n',1)[1]],check=True)
PY
python3 scripts/verify_erp_static.py | grep '"node_check": "passed"'
python3 -m unittest tests.test_release_596 tests.test_release_597 tests.test_verify_erp_static tests.test_daily_erp_quality tests.test_theme_surface_audit
python3 -m unittest tests.test_inventory_transaction_safety tests.test_corder_completed_edit_contract tests.test_corder_number_sequence tests.test_corder_primary_contract tests.test_corder_return_workflow
node --test tests/corder_import_results.cjs tests/corder_workbench_selection.cjs tests/corder_identity_guard.cjs
node --test tests/shared_stock.cjs tests/maintenance_cron.cjs tests/production_schedule_guard.cjs tests/instruction_cloud.cjs tests/picking_record_details.cjs
node --test ops/receipt-watch/*.test.mjs ops/cloud-sync/*.test.mjs tests/notification_counts.cjs
for app in workstation manager live mes; do
  node scripts/build_floor_app.cjs "_app_$app" "$app"
done
for app in workstation manager live mes ess; do python3 scripts/release_paths.py "_app_$app"; done
python3 scripts/release_paths.py _publish --manifest linux-assets.json
python3 - <<'PY'
import hashlib,json,pathlib
items=json.loads(pathlib.Path('linux-assets.json').read_text())
print("PACKAGE_SHA256",hashlib.sha256(json.dumps(items,sort_keys=True).encode()).hexdigest())
PY
echo "Linux packaging and offline checks succeeded V.$ERP_PAGES_RUN_NUMBER"
