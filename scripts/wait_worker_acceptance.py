"""Publish only after the latest Worker run for this exact commit succeeds."""
import json
import os
import time
from urllib.request import Request, urlopen
from urllib.error import HTTPError, URLError


def acceptance(runs, sha):
    matches = [r for r in runs if r.get('head_sha') == sha and r.get('head_branch') == 'main']
    if not matches:
        return 'wait'
    latest = max(matches, key=lambda r: (r['run_number'], r.get('run_attempt', 1)))
    if latest.get('status') != 'completed':
        return 'wait'
    return 'success' if latest.get('conclusion') == 'success' else 'failed'


def failure_summary(runs, sha):
    matches = [r for r in runs if r.get('head_sha') == sha and r.get('head_branch') == 'main']
    if not matches:
        return 'No matching Worker run was found.'
    latest = max(matches, key=lambda r: (r['run_number'], r.get('run_attempt', 1)))
    url = latest.get('html_url', 'run URL unavailable')
    return f"Worker run #{latest.get('run_number')} attempt {latest.get('run_attempt', 1)} concluded {latest.get('conclusion')}: {url}"


def main(attempts=120, interval=10):
    sha = os.environ['RELEASE_SHA']
    repo = os.environ['GH_REPO']
    url = f'https://api.github.com/repos/{repo}/actions/workflows/cloudflare-worker.yml/runs?head_sha={sha}&per_page=100'
    for attempt in range(attempts):
        request = Request(url, headers={'Authorization': 'Bearer ' + os.environ['GH_TOKEN'],
            'Accept': 'application/vnd.github+json', 'User-Agent': 'lematec-pages-acceptance'})
        try:
            with urlopen(request, timeout=30) as response:
                payload = json.load(response)
            runs = payload.get('workflow_runs') if isinstance(payload, dict) else None
            if not isinstance(runs, list) or any(
                not isinstance(run, dict) or type(run.get('run_number')) is not int
                or type(run.get('run_attempt', 1)) is not int for run in runs
            ):
                raise ValueError('Invalid workflow run list')
        except ValueError:
            print(f'GitHub Worker status response incomplete; retry {attempt + 1}/{attempts}', flush=True)
            if attempt + 1 < attempts:
                time.sleep(interval)
            continue
        except HTTPError as exc:
            if exc.code not in (408, 429, 500, 502, 503, 504):
                raise SystemExit(f'GitHub Worker status request rejected (HTTP {exc.code}); Pages publication blocked.') from None
            print(f'GitHub Worker status temporarily unavailable (HTTP {exc.code}); retry {attempt + 1}/{attempts}', flush=True)
            if attempt + 1 < attempts:
                time.sleep(interval)
            continue
        except (URLError, TimeoutError, ConnectionError):
            print(f'GitHub Worker status connection unavailable; retry {attempt + 1}/{attempts}', flush=True)
            if attempt + 1 < attempts:
                time.sleep(interval)
            continue
        state = acceptance(runs, sha)
        if state == 'success':
            print('Exact-commit Worker workflow including production acceptance: PASS')
            return
        if state == 'failed':
            raise SystemExit('Worker workflow failed or was cancelled; Pages publication blocked. ' + failure_summary(runs, sha))
        print(f'Waiting for complete Worker acceptance ({attempt + 1}/{attempts})', flush=True)
        if attempt + 1 < attempts:
            time.sleep(interval)
    raise SystemExit('Worker acceptance timed out; Pages publication blocked.')


if __name__ == '__main__':
    main()
