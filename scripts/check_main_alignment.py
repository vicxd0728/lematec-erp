"""Read-only confirmation for the one allowed direct Pages publication channel."""
import argparse,json,re,subprocess
from pathlib import Path

REPO='vicxd0728/lematec-erp'
WORKFLOWS=('cloudflare-pages.yml','cloudflare-worker.yml')

def require(ok,reason):
    if not ok: raise ValueError(reason)

def local_rules(root):
    for name in WORKFLOWS:
        text=(root/'.github/workflows'/name).read_text(encoding='utf8')
        require(text.split('\non:\n',1)[-1].split('\njobs:',1)[0].strip()=='workflow_dispatch:',name+' automatic trigger')
        require(not re.search(r'secrets\.|wrangler\b|deployments:\s*write|--apply\b|github.run_number|pages deploy',text,re.I),name+' contains a publisher or production write')
        require('contents: read' in text and 'actions/checkout@' in text,name+' missing read-only checks')

def check_refs(candidate,refs,branch,baseline,phase):
    require(re.fullmatch('[0-9a-f]{40}',candidate),'full SHA required')
    require(re.fullmatch('release/erp-v[1-9][0-9]*',branch),'not a release branch')
    require(refs.get(branch)==candidate,'saved branch is not tested commit')
    require(refs.get('main')==(baseline['main'] if phase=='before' else candidate),'main moved or not aligned')

def run(*args):
    return subprocess.check_output(args,text=True,timeout=35).strip()

def online(a):
    root=Path('.')
    local_rules(root)
    v=(root/'ERP_VERSION').read_text().strip()
    branch='release/erp-v'+v
    candidate=run('git','rev-parse','HEAD')
    base=json.loads(a.baseline.read_text(encoding='utf-8-sig'))
    require(run('git','remote','get-url','origin') in ('https://github.com/'+REPO+'.git','https://github.com/'+REPO,'git@github.com:'+REPO+'.git'),'wrong repository')
    require(not run('git','status','--porcelain','--untracked-files=no'),'uncommitted tracked changes')
    refs={r.split('refs/heads/')[1]:r.split()[0] for r in run('git','ls-remote','--heads','origin','main',branch).splitlines()}
    check_refs(candidate,refs,branch,base,a.phase)
    for k in ('main','pages'):
        require(run('git','merge-base',base[k],candidate)==base[k],'omitted '+k)
    for name in WORKFLOWS:
        url='repos/'+REPO+'/actions/workflows/'+name
        info=json.loads(run('gh','api',url))
        require(info['state']=='disabled_manually',name+' still enabled')
        for status in ('in_progress','queued','waiting','pending','requested'):
            rows=json.loads(run('gh','api',url+'/runs?status='+status+'&per_page=1'))
            require(rows['total_count']==0,name+' still has '+status+' runs')
    print('MAIN_RELEASE_CHECK_OK',a.phase,candidate)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--phase',choices=['before','aligned'],required=True)
    p.add_argument('--baseline',type=Path,required=True)
    online(p.parse_args())
