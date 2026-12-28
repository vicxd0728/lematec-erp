"""Read-only scheduler monitor. Reads execution receipts only. Never runs jobs."""
import argparse, json, os, re, subprocess, urllib.request, html
from datetime import datetime,timezone,timedelta
from pathlib import Path

REPO='vicxd0728/lematec-erp'
WORKER='green-wave-c22f'
# UTC, polling tolerance (minutes). A late platform run is not a reason to replay.
GH={'ERP 每日健康檢查':('erp-daily-quality.yml','15 22 * * *',300),
    '異動鏡像':('stock-log-notion-mirror.yml','17 */6 * * *',270),
    '影片庫同步':('supabase-video-library-sync.yml','12 */6 * * *',270),
    'Supabase 保活':('supabase-heartbeat.yml','17 2 * * 1,4',300)}
CF={'現場抽檢':('*/10 0-9 * * *',20),'指導書補同步':('7,37 * * * *',35)}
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
        try:data=p.communicate(timeout=45)[0]
        except subprocess.TimeoutExpired:p.kill();p.communicate();raise
        if p.returncode:raise RuntimeError('CLI')
        return json.loads(data)
def github(gh,wf):
    base=f'repos/{REPO}/actions/workflows/{wf}'
    if cli([gh,'api',base])['state']!='active':raise ValueError('disabled')
    rows=cli([gh,'api',base+'/runs?event=schedule&per_page=20'])['workflow_runs']
    return [(dates(r['created_at']),r['conclusion'] or r['status'],str(r['id'])) for r in rows
            if r['event']=='schedule' and r['head_branch']=='main' and r['path']=='.github/workflows/'+wf]
def cloud(wr,now):
    token=cli([wr,'auth','token','--json'])['token']
    def fetch(path,data=None):
        req=urllib.request.Request('https://api.cloudflare.com/client/v4/'+path,data=json.dumps(data).encode() if data else None,
            headers={'Authorization':'Bearer '+token,'Content-Type':'application/json','User-Agent':'LEMATEC-schedule-read/1'})
        with urllib.request.urlopen(req,timeout=25) as r:return json.load(r)
    acct,=fetch('accounts')['result']
    aid=acct['id']
    active={x['cron'] for x in fetch(f'accounts/{aid}/workers/scripts/{WORKER}/schedules')['result']['schedules']}
    start=(now-timedelta(hours=23)).strftime('%Y-%m-%dT%H:%M:%SZ')
    query='{viewer{accounts(filter:{accountTag:"'+aid+'"}){workersInvocationsScheduled(limit:150,orderBy:[datetime_DESC],filter:{scriptName:"'+WORKER+'",datetime_geq:"'+start+'"}){cron scheduledDatetime datetime status}}}}'
    response=fetch('graphql',{'query':query})
    if response.get('errors'):raise ValueError('analytics')
    rows=response['data']['viewer']['accounts'][0]['workersInvocationsScheduled']
    return active,rows
def run(gh,wr):
    now=datetime.now(timezone.utc)
    out={}
    for label,(wf,expr,grace) in GH.items():
        try:out[label]=assess(expr,grace,github(gh,wf),now)
        except Exception as e:out[label]={'state':'已停用' if str(e)=='disabled' else '未確認','result':type(e).__name__}
    try:
        active,rows=cloud(wr,now)
        for label,(expr,grace) in CF.items():
            records=[(dates(r['scheduledDatetime']),r['status'],r['datetime']) for r in rows if r['cron']==expr]
            out[label]=assess(expr,grace,records,now) if expr in active else {'state':'未設定'}
    except Exception as e:
        for label in CF:out[label]={'state':'未確認','result':type(e).__name__}
    return {'checked':now.astimezone(TZ).isoformat(timespec='seconds'),'jobs':out}
def save(folder,report):
    folder.mkdir(parents=True,exist_ok=True)
    content=json.dumps(report,ensure_ascii=False)
    with (folder/('history-'+report['checked'][:7]+'.jsonl')).open('a',encoding='utf8') as f:f.write(content+'\n')
    table=''
    for name,row in report['jobs'].items():
        color={'成功':'#146e50','等待回執':'#884a00'}.get(row['state'],'#ab1837')
        cells=[name,row['state']]+[row.get(k,'—') for k in ('due','last','success','result','id')]
        table+='<tr style="color:'+color+'">'+''.join('<td>'+html.escape(v)+'</td>' for v in cells)+'</tr>'
    page='''<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="120"><title>ERP 排程監控</title>
<style>body{font:16px system-ui;margin:4vw;color:#173344}td,th{padding:12px;text-align:left;border-bottom:1px solid #ccc}b{color:#ab1837}</style>
<h2>ERP 排程監控</h2>台灣時間 <time>'''+report['checked']+'''</time> <b id="alert"></b>
<p>僅核對平台執行回執。執行成功仍須另查業務產出。異常時先核對原執行紀錄，避免重送。</p>
<div style="overflow:auto"><table><tr><th>工作<th>判定<th>應執行<th>最近觸發<th>最近成功批次<th>結果<th>執行 ID 或事件時間</tr>'''+table+'''</table></div>
<script>if(Date.now()-Date.parse(document.querySelector('time').textContent)>35*60000)document.getElementById('alert').textContent='監控已逾 35 分鐘未更新，請查電腦與排程。'</script></html>'''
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
    raise SystemExit(2 if any(r['state'] not in ('成功','等待回執') for r in data['jobs'].values()) else 0)
