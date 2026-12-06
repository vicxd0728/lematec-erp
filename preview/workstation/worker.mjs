import html from './index.html';
import ordersHtml from './orders.html';
import {jobs,openLedger,pauseReasons} from './core.mjs';
import {orders,orderProgress,demoSamples,completedSamples,calculateEstimate,demoShiftWindows} from './orders.mjs';

const json = (value,status=200) => Response.json(value,{status,headers:{'Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
const demoPath = /^\/(demo|station)\/([a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})(?:\/order\/(second|third))?(?:\/batch\/(b))?(?:\/(state|events|orders|summary))?$/;
const eventTables = {a:'events',b:'batch_b_events'};

function demoToken(env,flow,id,batch,role,order) {
  const scope=flow==='station'?'session:station:':'session:';
  return env.PILOT_STATION.idFromName(scope + id + (order==='first'?'':':'+order) + (batch==='a'?'':':b') + ':' + role).toString();
}

function view(content) {
  return new Response(content,{headers:{
    'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store','X-Robots-Tag':'noindex',
    'Content-Security-Policy':"default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy':'no-referrer',
  }});
}

function openStation(env,flow,id) {
  return env.PILOT_STATION.get(env.PILOT_STATION.idFromName(flow+':'+id));
}

export default {
  async fetch(request,env) {
    const url = new URL(request.url);
    if(request.method==='GET' && url.pathname==='/version'){
      return json({preview:true, version:env.PILOT_VERSION, sha:env.PILOT_SHA});
    }
    if(request.method==='GET' && (url.pathname==='/'||url.pathname==='/station')){
      const prefix=url.pathname==='/'?'/demo':'/station';
      const entry=prefix+'/'+crypto.randomUUID()+(prefix==='/station'?'/orders':'')+
        (url.searchParams.get('role')==='supervisor'?'?role=supervisor':'');
      return new Response(null,{status:303,headers:{Location:entry,'Cache-Control':'no-store','X-Robots-Tag':'noindex'}});
    }
    const route=demoPath.exec(url.pathname);
    if(!route) return json({error:'找不到測試工單。'},404);
    const [,flow,id,order='first',batch='a',action]=route;
    const roleFromUrl=url.searchParams.get('role')==='supervisor'?'supervisor':'operator';
    if((flow!=='station'&&order!=='first')||(!Object.hasOwn((flow==='station'?orders[order].jobs:jobs),batch))) {
      return json({error:'找不到測試批次。'},404);
    }
    if(flow==='station'&&order==='first'&&batch==='a'&&request.method==='GET'){
      if(action==='orders') {
        return view(ordersHtml.replace('__PILOT_VERSION__',env.PILOT_VERSION).replace('/*PILOT_BOARD_ROLE*/null',JSON.stringify(roleFromUrl)));
      }
      if(action==='summary') {
        return openStation(env,flow,id).fetch('https://pilot.internal/summary',{headers:{
          'X-Pilot-Role':roleFromUrl,'X-Pilot-Batch':'a','X-Pilot-Flow':flow,'X-Pilot-Order':'first',
        }});
      }
    }
    if(!action && request.method==='GET'){
      const session={role:roleFromUrl,token:demoToken(env,flow,id,batch,roleFromUrl,order)};
      return view(html.replace('/*PILOT_SESSION*/null',JSON.stringify(session))
        .replace('/*PILOT_PAUSE_REASONS*/{}',JSON.stringify(pauseReasons)).replace('__PILOT_VERSION__',env.PILOT_VERSION));
    }
    const read=request.method==='GET'&&action==='state';
    const write=request.method==='POST'&&action==='events';
    if(!read&&!write) return json({error:'找不到這項操作。'},404);
    const token=request.headers.get('x-pilot-session');
    const role=['operator','supervisor'].find(role=>token===demoToken(env,flow,id,batch,role,order));
    if(!role) return json({error:'測試工作站已更新。請重開頁面後再續送原操作。'},401);
    if(write&&(request.headers.get('origin')!==url.origin||request.headers.get('content-type')!=='application/json')){
      return json({error:'請從測試工單畫面送出。'},403);
    }
    if(write&&Number(request.headers.get('content-length'))>4096) return json({error:'操作內容過長。'},413);
    const body=write?await request.text():undefined;
    if(body?.length>4096) return json({error:'操作內容過長。'},413);
    const stub=openStation(env,flow,id);
    return stub.fetch('https://pilot.internal/'+action,{method:request.method,headers:{
      'X-Pilot-Role':role,'X-Pilot-Batch':batch,'X-Pilot-Flow':flow,'X-Pilot-Order':order,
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
    const station=request.headers.get('x-pilot-flow')==='station';
    const orderKey=request.headers.get('x-pilot-order')||'first';
    if(!Object.hasOwn(orders,orderKey)) return json({error:'找不到測試訂單。'},404);
    const groups=station?Object.entries(orders):[['first',{jobs}]];
    try{
      const isWrite=request.method==='POST';
      const command=isWrite?await request.json():null;
      return this.storage.transactionSync(()=>{
        const sql=this.storage.sql;
        const openBatches=([key,order])=>Object.entries(order.jobs).map(([batchKey,job])=>{
          const table=(key==='first'?'':key+'_')+eventTables[batchKey];
          sql.exec('CREATE TABLE IF NOT EXISTS '+table+' (sequence INTEGER PRIMARY KEY, body TEXT NOT NULL)');
          const events=Array.from(sql.exec('SELECT body FROM '+table+' ORDER BY sequence'),row=>JSON.parse(row.body));
          const ledger=openLedger(events,event=>{
            if(events.length>=40) throw Object.assign(new Error('此合成批次的紀錄已達上限，可另開測試工單。'),{status:409});
            sql.exec('INSERT INTO '+table+' (sequence,body) VALUES (?,?)',events.length+1,JSON.stringify(event));
          },job);
          if(station&&order.demoInProgress&&!events.length){
            const now=Date.now();
            const seed=(type,expectedVersion,minutesAgo,quantityDelta,actor)=>{
              const occurredAt=now-minutesAgo*60000;
              ledger.accept({type,expectedVersion,quantityDelta,workUnitId:job.workUnitId,
                requestId:crypto.randomUUID(),occurredAt:new Date(occurredAt).toISOString()},occurredAt,actor);
            };
            seed('dispatch',0,35,0,'supervisor');
            seed('start',1,30,0,'operator');
            seed('report',2,2,30,'operator');
          }
          return [batchKey,ledger];
        });
        const workbench=groups.map(group=>[group[0],openBatches(group)]);
        const ledgers=workbench.find(([key])=>key===orderKey)[1];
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
        const snapshots=workbench.map(([key,group])=>[key,group.map(([batchKey,item])=>[batchKey,item.state()])]);
        const states=snapshots.find(([key])=>key===orderKey)[1];
        const current=states.find(([key])=>key===batch)[1];
        const {timing,reworkReport,...other}=current;
        const supervisor=role==='supervisor';
        const state=supervisor?{...other,timing,reworkReport}:{...other,activeMs:timing.state==='complete'?other.activeMs:null};
        const samples=station?[...demoSamples,...completedSamples(snapshots.flatMap(([,rows])=>rows.map(([,item])=>item)))]:[];
        const now=Date.now();
        const windows=station?demoShiftWindows(now):[];
        const summarizeBatch=([key,item])=>{
          const {job,status,quantity,pause,shortClose,rework,reworkReport}=item;
          const report=reworkReport?{registered:reworkReport.registered,completed:reworkReport.completed,remaining:reworkReport.remaining}:null;
          return {key,batch:job.batch,planned:job.quantity,status,quantity,
            pause:pause?{reason:pause.reason,startedAt:pause.startedAt}:null,shortfall:shortClose?.remaining??0,
            reworkRemaining:rework?.remaining??0,...(supervisor?{reworkSummary:report}:{}),
            ...(station?{pickingStatus:job.source.pickingStatus,estimate:calculateEstimate(job,item,samples,now,windows),
              activeMs:item.timing.activeMs,
              runningSince:item.timing.state==='invalid'?null:item.runningSince}:{}),
          };
        };
        state.batches=states.map(summarizeBatch);
        if(station){
          state.orderProgress=orderProgress(state.batches);
          state.estimate=state.batches.find(item=>item.key===batch).estimate;
          state.workClock={activeMs:timing.activeMs,pausedMs:timing.pausedMs,
            runningSince:timing.state==='invalid'?null:current.runningSince,
            pausedSince:current.pause?Date.parse(current.pause.startedAt):null};
        }
        if(new URL(request.url).pathname==='/summary'){
          return json({orders:snapshots.map(([key,rows])=>{
            const {number,product,erpStatus}=orders[key];
            const {sku,unit}=rows[0][1].job;
            const batches=rows.map(summarizeBatch).map(({planned,quantity,status,pickingStatus,estimate})=>({
              planned,quantity,status,pickingStatus,estimate,
            }));
            return {key,number,product,erpStatus,sku,unit,progress:orderProgress(batches),batches};
          })});
        }
        if(conflict) return json({error:conflict.message,state},409);
        return json(receipt?{...receipt,state}:state);
      });
    }catch(err){
      if(err instanceof SyntaxError) return json({error:'操作格式不符。'},400);
      return json({error:err.status?err.message:'測試服務暫未回執。請使用原操作重試。'},err.status||500);
    }
  }
}
