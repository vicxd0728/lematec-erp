import html from './index.html';
import {jobs,stationJobs,openLedger,pauseReasons} from './core.mjs';

const json = (value,status=200) => Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
const demoPath = /^\/(demo|station)\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})(?:\/batch\/(b))?(?:\/(state|events))?$/;
const eventTables = {a:'events',b:'batch_b_events'};

function demoToken(env,flow,id,batch,role) {
  const scope=flow==='station'?'session:station:':'session:';
  return env.PILOT_STATION.idFromName(scope + id + (batch==='a'?'':':b') + ':' + role).toString();
}

export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    if(request.method==='GET' && url.pathname==='/version'){
      return json({preview:true, version:env.PILOT_VERSION, sha:env.PILOT_SHA});
    }
    if(request.method==='GET' && (url.pathname==='/'||url.pathname==='/station')){
      const prefix=url.pathname==='/'?'/demo':'/station';
      return new Response(null,{status:303,headers:{Location:prefix+'/'+crypto.randomUUID(),'Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
    }
    const route=demoPath.exec(url.pathname);
    if(!route) return json({error:'找不到測試工單。'},404);
    const [,flow,id,batch='a',action]=route;
    if(!action && request.method==='GET'){
      const role=url.searchParams.get('role')==='supervisor'?'supervisor':'operator';
      const session={role,token:demoToken(env,flow,id,batch,role)};
      return new Response(html.replace('/*PILOT_SESSION*/null',JSON.stringify(session))
        .replace('/*PILOT_PAUSE_REASONS*/{}',JSON.stringify(pauseReasons)).replace('__PILOT_VERSION__',env.PILOT_VERSION),
        {headers:{
          'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex',
          'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
          'Referrer-Policy':'no-referrer',
        }});
    }
    const read=request.method==='GET'&&action==='state';
    const write=request.method==='POST'&&action==='events';
    if(!read&&!write) return json({error:'找不到這項操作。'},404);
    const token=request.headers.get('x-pilot-session');
    const role=['operator','supervisor'].find(role=>token===demoToken(env,flow,id,batch,role));
    if(!role) return json({error:'測試工作站已更新。請重開頁面後再續送原操作。'},401);
    if(write&&(request.headers.get('origin')!==url.origin||request.headers.get('content-type')!=='application/json')){
      return json({error:'請從測試工單畫面送出。'},403);
    }
    if(write&&Number(request.headers.get('content-length'))>4096) return json({error:'操作內容過長。'},413);
    const body=write?await request.text():undefined;
    if(body?.length>4096) return json({error:'操作內容過長。'},413);
    const stub=env.PILOT_STATION.get(env.PILOT_STATION.idFromName(flow+':'+id));
    return stub.fetch('https://pilot.internal/'+action,{method:request.method,headers:{
      'X-Pilot-Role':role,'X-Pilot-Batch':batch,'X-Pilot-Flow':flow,
    },body});
  },
};

export class PilotStation {
  constructor(ctx) {this.storage=ctx.storage;}
  async fetch(request) {
    const role=request.headers.get('x-pilot-role');
    if(!['supervisor','operator'].includes(role)) return json({error:'測試身分無效。'},403);
    const batch=request.headers.get('x-pilot-batch');
    if(!Object.hasOwn(eventTables,batch)) return json({error:'找不到測試批次。'},404);
    const jobSet=request.headers.get('x-pilot-flow')==='station'?stationJobs:jobs;
    try{
      const isWrite=request.method==='POST';
      const command=isWrite?await request.json():null;
      return this.storage.transactionSync(()=>{
        const sql=this.storage.sql;
        const ledgers=Object.entries(eventTables).map(([key,table])=>{
          sql.exec('CREATE TABLE IF NOT EXISTS '+table+' (sequence INTEGER PRIMARY KEY, body TEXT NOT NULL)');
          const events=Array.from(sql.exec('SELECT body FROM '+table+' ORDER BY sequence'),row=>JSON.parse(row.body));
          const ledger=openLedger(events,event=>{
            if(events.length>=40) throw Object.assign(new Error('此合成批次的紀錄已達上限，可另開測試工單。'),{status:409});
            sql.exec('INSERT INTO '+table+' (sequence,body) VALUES (?,?)',events.length+1,JSON.stringify(event));
          },jobSet[key]);
          return [key,ledger];
        });
        const ledger=ledgers.find(([key])=>key===batch)[1];
        let receipt=null, conflict=null;
        if(isWrite){
          try{
            receipt=ledger.accept(command,Date.now(),role);
          }catch(err){
            if(err.status!==409) throw err;
            conflict=err;
          }
        }
        const current=ledger.state();
        const {timing,reworkReport,...other}=current;
        const supervisor=role==='supervisor';
        const state=supervisor?{...other,timing,reworkReport}:{...other,activeMs:timing.state==='complete'?other.activeMs:null};
        state.batches=ledgers.map(([key,ledger])=>{
          const {job,status,quantity,pause,shortClose,rework,reworkReport}=key===batch?current:ledger.state();
          const report=reworkReport?{registered:reworkReport.registered,completed:reworkReport.completed,remaining:reworkReport.remaining}:null;
          return {key,batch:job.batch,planned:job.quantity,status,quantity,
            pause:pause?{reason:pause.reason,startedAt:pause.startedAt}:null,shortfall:shortClose?.remaining??0,
            reworkRemaining:rework?.remaining??0,...(supervisor?{reworkSummary:report}:{})};
        });
        if(conflict) return json({error:conflict.message,state},409);
        return json(receipt?{...receipt,state}:state);
      });
    }catch(err){
      if(err instanceof SyntaxError) return json({error:'操作格式不符。'},400);
      return json({error:err.status?err.message:'測試服務暫未回執。請使用原操作重試。'},err.status||500);
    }
  }
}
