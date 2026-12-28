"""Read-only scheduler monitor. Reads execution receipts only. Never runs jobs."""
import argparse, json, os, re, subprocess, urllib.request, html
from datetime import datetime,timezone,timedelta
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
from bisect import bisect_right

REPO='vicxd0728/lematec-erp'
WORKER='green-wave-c22f'
# UTC, polling tolerance (minutes). A late platform run is not a reason to replay.
GH={'ERP 每日健康檢查':('erp-daily-quality.yml','15 22 * * *',300),
    'Supabase 保活':('supabase-heartbeat.yml','17 2 * * 1,4',300)}
START='2026-12-28T06:00:00Z'
MOVED={'異動鏡像':('17 */6 * * *',35),'影片庫同步':('12 */6 * * *',35),'雲端巡檢':('52 * * * *',35)}
CF={**MOVED,'現場抽檢':('*/10 0-9 * * *',20),'指導書補同步':('7,37 * * * *',35),'自動補同步':('*/5 * * * *',12)}
TZ=timezone(timedelta(hours=8))
def dates(s):
    return datetime.fromisoformat(s.replace('Z','+00:00'))
def slot(expr,now):
    def match(f,n):
        if f=='*':return True
        if f.startswith('*/'):return n%int(f[2:])==0
        if '-' in f:
            low,high=map(int,f.split('-'));return low<=n<=high
        return str(n) in f.split(',')
    m,h,dom,mo,dow=expr.split()
    if dom!='*' or mo!='*':raise ValueError('unsupported calendar')
    t=now.astimezone(timezone.utc).replace(second=0,microsecond=0)
    for i in range(8*1440):
        if match(m,t.minute) and match(h,t.hour) and match(dow,t.isoweekday()%7):return t
        t-=timedelta(minutes=1)
    raise ValueError('invalid cadence')
def assess(expr,grace,runs,now):
    due=slot(expr,now)
    deadline=slot(expr,now-timedelta(minutes=grace))
    latest=max(runs,key=lambda r:r[0],default=None)
    good=max((r[0] for r in runs if r[1]=='success'),default=None)
    if not latest:status='缺少紀錄'
    elif latest[1] not in ('success','queued','in_progress','waiting','pending','requested'):status='執行異常'
    elif latest[0]<deadline or (latest[1]!='success' and now-latest[0]>timedelta(minutes=grace)):status='逾時未完成'
    elif latest[1]!='success' or latest[0]<due:status='等待回執'
    else:status='成功'
    def show(t):return t.astimezone(TZ).strftime('%Y-%m-%d %H:%M') if t else '—'
    return dict(state=status,due=show(due),last=show(latest[0] if latest else None),success=show(good),
                result=latest[1] if latest else '—',id=latest[2] if latest else '—')
def cli(args):
    with subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
             creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),
             env={**os.environ,'GH_PROMPT_DISABLED':'1','WRANGLER_SEND_METRICS':'false','WRANGLER_HIDE_BANNER':'true'}) as p:
        try:data=p.communicate(timeout=75)[0]
        except subprocess.TimeoutExpired:p.kill();raise
        if p.returncode:raise RuntimeError('CLI')
        return json.loads(data)
def github(gh,wf):
    base=f'repos/{REPO}/actions/workflows/{wf}'
    if cli([gh,'api',base])['state']!='active':raise ValueError('disabled')
    rows=cli([gh,'api',base+'/runs?event=schedule&per_page=100'])['workflow_runs']
    return [(dates(r['created_at']),r['conclusion'] or r['status'],str(r['id'])) for r in rows
            if r['event']=='schedule' and r['head_branch']=='main' and r['path']=='.github/workflows/'+wf]
def read_auth(wr,now):
    # Reuse only a current local Wrangler session. Wrangler still owns any refresh.
    if os.name=='nt' and os.environ.get('APPDATA'):
        import tomllib
        try:
            session=tomllib.loads((Path(os.environ['APPDATA'])/'xdg.config/.wrangler/config/default.toml').read_text(encoding='utf8'))
            if dates(session['expiration_time']) > now+timedelta(minutes=3):
                return session['oauth_token']
        except (KeyError,TypeError,OSError,ValueError):pass
    return cli([wr,'auth','token','--json'])['token']

def cloud(wr,now):
    token=read_auth(wr,now)
    def fetch(path,data=None):
        req=urllib.request.Request('https://api.cloudflare.com/client/v4/'+path,data=json.dumps(data).encode() if data else None,
            headers={'Authorization':'Bearer '+token,'Content-Type':'application/json','User-Agent':'LEMATEC-schedule-read/1'})
        with urllib.request.urlopen(req,timeout=25) as r:return json.load(r)
    acct,=fetch('accounts')['result']
    aid=acct['id']
    active={x['cron'] for x in fetch(f'accounts/{aid}/workers/scripts/{WORKER}/schedules')['result']['schedules']}
    start=(now-timedelta(hours=19)).strftime('%Y-%m-%dT%H:%M:%SZ')
    query='{viewer{accounts(filter:{accountTag:"'+aid+'"}){workersInvocationsScheduled(limit:500,orderBy:[datetime_DESC],filter:{scriptName:"'+WORKER+'",datetime_geq:"'+start+'"}){cron scheduledDatetime datetime status}}}}'
    response=fetch('graphql',{'query':query})
    if response.get('errors'):raise ValueError('analytics')
    rows=response['data']['viewer']['accounts'][0]['workersInvocationsScheduled']
    if len(rows)>=500 and min(dates(r['scheduledDatetime']) for r in rows)>now-timedelta(hours=18):
        raise ValueError('incomplete history')
    return active,rows
def window(expr, grace, runs, now, start, end=None):
    """One event per interval. GH created_at is a proxy, CF supplies scheduledDatetime."""
    end=end or now
    due=slot(expr,end)
    slots={}
    while due>=start:
        slots[due]=[]
        due=slot(expr,due-timedelta(minutes=1))
    ordered=sorted(slots)
    by_id={r[2]:r for r in runs if start<=r[0]<=end}
    for when,status,identifier in by_id.values():
        i=bisect_right(ordered,when)-1
        if i>=0:slots[ordered[i]].append((when,status,identifier))
    problems=[]
    times=sorted(r[0] for r in by_id.values())
    longest=max([int((b-a).total_seconds()/60) for a,b in zip(times,times[1:])],default=None)
    counts=dict(expected=len(slots),observed=len(times),covered=0,success=0,missing=0,failed=0,pending=0,late=0,extra=0)
    for due in ordered:
        hits=sorted(slots[due])
        stale=now>=due+timedelta(minutes=grace)
        detail=[]
        if not hits:
            label='missing' if stale else 'pending'
            counts[label]+=1
            detail.append('無觸發紀錄' if stale else '等待觸發')
        else:
            counts['covered']+=1
            if any(r[1]=='success' for r in hits):counts['success']+=1
            if any(r[1] not in ('success','queued','in_progress','waiting','pending','requested') for r in hits):
                counts['failed']+=1
                detail.append('有失敗或取消')
            active=[r for r in hits if r[1] in ('queued','in_progress','waiting','pending','requested')]
            if active:
                overdue=any(now-t>timedelta(minutes=grace) for t,_,_ in active)
                counts['failed' if overdue else 'pending']+=1
                detail.append('執行逾時' if overdue else '執行中')
            if hits[0][0]>due+timedelta(minutes=grace):
                counts['late']+=1
                detail.append('觸發偏晚')
            if len(hits)>1:
                counts['extra']+=len(hits)-1
                detail.append('同時段多筆')
        if detail:
            problems.append(dict(time=due.astimezone(TZ).strftime('%m/%d %H:%M'),reason='、'.join(detail),
                                 ids=[h[2] for h in hits]))
    return dict(**counts,problems=problems,longest=longest)

def inspect_runs(label,expr,grace,runs,now):
    summary=assess(expr,grace,runs,now)
    since=now-timedelta(days=7) if label in GH else now-timedelta(hours=18)
    if label in MOVED or label=='自動補同步':
        since=max(since,dates('2026-12-28T07:00:00Z' if label=='自動補同步' else START))
        if slot(expr,now)<since:
            summary.update(state='等待回執',due='首次執行前')
    history=window(expr,grace,runs,now,since)
    summary['history']=history
    summary['review']=any(history[k] for k in ('missing','failed','extra','late'))
    return summary

def run(gh,wr):
    now=datetime.now(timezone.utc)
    out={}
    def gh_check(label):
        wf,expr,grace=GH[label]
        try:return inspect_runs(label,expr,grace,github(gh,wf),now)
        except Exception as e:return {'state':'已停用' if str(e)=='disabled' else '未確認','result':type(e).__name__}
    with ThreadPoolExecutor(max_workers=5) as pool:
        tasks={label:pool.submit(gh_check,label) for label in GH}
        worker=pool.submit(cloud,wr,now)
        for label,f in tasks.items():out[label]=f.result()
        try:
            active,rows=worker.result()
            for label,(expr,grace) in CF.items():
                records=[(dates(r['scheduledDatetime']),r['status'],r['scheduledDatetime']) for r in rows if r['cron']==expr]
                out[label]=inspect_runs(label,expr,grace,records,now) if expr in active else {'state':'未設定'}
        except Exception as e:
            for label in CF:out[label]={'state':'未確認','result':type(e).__name__}
    return {'checked':now.astimezone(TZ).isoformat(timespec='seconds'),'jobs':out}

def save(folder,report):
    folder.mkdir(parents=True,exist_ok=True)
    content=json.dumps(report,ensure_ascii=False)
    with (folder/('history-'+report['checked'][:7]+'.jsonl')).open('a',encoding='utf8') as f:f.write(content+'\n')
    cards=[]
    esc=html.escape
    for name,row in report['jobs'].items():
        h=row.get('history')
        state=row['state']
        status='ok' if state=='成功' else 'wait' if state=='等待回執' else 'bad'
        link=('https://github.com/'+REPO+'/actions/workflows/'+GH[name][0]) if name in GH else ''
        body=''
        if h:
            details=''.join('<li>'+esc(p['time']+'　'+p['reason']+'　'+' / '.join(p['ids']))+'</li>' for p in reversed(h['problems']))
            body=f"""<div class="stats">應跑 {h['expected']}　有紀錄 {h['covered']}　缺紀錄 {h['missing']}　等待 {h['pending']}</div>
              <p>失敗或執行逾時 {h['failed']} · 偏晚 {h['late']} · 額外紀錄 {h['extra']} · 最長間隔 {h['longest'] if h['longest'] is not None else '—'} 分</p>"""
            if details:body+=f'<details><summary>查看時段明細（{len(h["problems"])}）</summary><ul>{details}</ul></details>'
        else:body='<p>無法查證，請檢查排程是否啟用及登入狀態。</p>'
        if link:body+='<a href="'+link+'">查看 GitHub 原紀錄 ↗</a>'
        flag='<strong>歷史待查</strong>' if row.get('review') else ''
        cards.append(f"""<article><small>{'GitHub · 近 7 天' if link else 'Cloudflare · 近 18 小時'}</small>
        <h2>{esc(name)} {flag}</h2><span class="{status}">本期 {esc(state)}</span>
        <p>應執行 {esc(row.get('due','—'))}<br>最近成功批次 {esc(row.get('success','—'))}</p>{body}</article>""")
    page="""<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="refresh" content="120"><title>ERP 排程監控</title>
    <style>body{font:16px/1.6 system-ui;color:#15344b;background:#f1f5f7;margin:3vw auto;padding:0 14px;max-width:1200px}
    h1{font-size:26px}h2{font-size:20px;margin:6px 0 12px}main{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,340px),1fr));gap:14px}
    article{background:white;padding:18px;border:1px solid #ccdbe3;border-radius:12px;overflow-wrap:anywhere}
    p,small{font-size:14px;color:#435b6d}.stats{font-weight:bold}strong,b,.bad{color:#a32334}strong{font-size:14px}
    .ok{color:#006648;background:#e0f6ef}.wait{color:#804803;background:#fff3cf}span{padding:5px 10px;border-radius:6px;font-weight:bold}
    a,summary{display:block;padding:12px 0;color:#155989;cursor:pointer}li{font-size:14px}ul{padding-left:16px}</style>
    <h1>ERP 排程監控 · V.599</h1>台灣時間 <time>"""+esc(report['checked'])+"""</time> <b id="alert"></b>
    <p>GitHub 依建立時間歸入排定時段，延遲跨期可能造成偏差。Cloudflare 依排定時間。執行回執不代表業務已完成。請先核對原紀錄，避免重送。</p>
    <main>"""+''.join(cards)+"""</main><script>if(Date.now()-Date.parse(document.querySelector('time').textContent)>35*60000)document.getElementById('alert').textContent='已逾 35 分鐘未更新，請查電腦與監控排程。'</script></html>"""
    for name,text in [('latest.json',content),('index.html',page)]:
        tmp=folder/(name+'.tmp')
        tmp.write_text(text,encoding='utf8');tmp.replace(folder/name)

if __name__=='__main__':
    p=argparse.ArgumentParser()
    p.add_argument('--gh',default='gh')
    p.add_argument('--wrangler',required=True)
    p.add_argument('--out',type=Path,required=True)
    args=p.parse_args()
    data=run(args.gh,args.wrangler)
    save(args.out,data)
    print(json.dumps(data,ensure_ascii=False))
    if any(r['state'] not in ('成功','等待回執') for r in data['jobs'].values()):raise SystemExit(2)
    if any(r.get('review') for r in data['jobs'].values()):raise SystemExit(3)
