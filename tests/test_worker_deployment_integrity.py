from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
WORKER = (ROOT / "cloudflare-worker-green-wave-c22f-FULL-UPDATED.js").read_text(encoding="utf-8")
WORKER_WORKFLOW = (ROOT / ".github" / "workflows" / "cloudflare-worker.yml").read_text(encoding="utf-8")
PAGES_WORKFLOW = (ROOT / ".github" / "workflows" / "cloudflare-pages.yml").read_text(encoding="utf-8")


def test_worker_exposes_deploy_version_endpoint():
    assert "url.pathname === '/api/version'" in WORKER
    assert "function erpWorkerVersion" in WORKER
    assert "ERP_WORKER_SOURCE_VERSION" in WORKER
    assert "deploy_sha: cleanText(env.ERP_DEPLOY_SHA || '')" in WORKER


def test_no_cloudflare_publisher_in_actions():
    for wf in (WORKER_WORKFLOW, PAGES_WORKFLOW):
        assert wf.split("on:\n",1)[1].split("jobs:",1)[0].strip()=="workflow_dispatch:"
        for forbidden in ("secrets.", "wrangler@", "deployments: write", " --apply", "pages deploy", "github.run_number"):
            assert forbidden not in wf
        assert "contents: read" in wf


def test_offline_checks_retained():
    assert "Test concurrent conflict transactions" in WORKER_WORKFLOW
    assert "localhost:5432/erp_conflict_test" in WORKER_WORKFLOW
    assert "scripts/release_paths.py _publish" in PAGES_WORKFLOW
    assert "scripts/verify_erp_static.py" in PAGES_WORKFLOW
