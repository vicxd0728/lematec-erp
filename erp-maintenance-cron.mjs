import {mirrorOne,prepareMirror,notionCall} from './erp-mirror-cron.mjs';
import {syncCatalog,catalog} from './erp-catalog-cron.mjs';
import {inspect,reconcile} from './ops/receipt-watch/check.mjs';
import {centerStatus} from './erp-cloud-sync.mjs';

const minute=60000, interval=360*minute;
const jobs={video:12,mirror:17};
const watch='52 * * * *';
const receiptKey=t=>'receipt:'+t;
const validTime=(job,t)=>Number.isSafeInteger(t)&&t%interval===jobs[job]*minute;
export function due(job,now){return Math.floor((now-jobs[job]*minute)/interval)*interval+jobs[job]*minute}
function code(e){
 const c=String(e?.message||'');
 return /^(?:CATALOG_[A-Z]+|NOTION_\d{3}|LOG_CHANGED|BAD_TRACE|BAD_PAGE|DETAIL_LIMIT|DETAIL_READBACK|INCOMPLETE_QUERY|MIRROR_CONFLICT|MIRROR_AMBIGUOUS|UNCERTAIN_WRITE|LINK_CLAIMED|LINK_READBACK)$/.test(c)?c:'CHECK_SERVICE';
}
function service(env,job){
 const ns=env.PRODUCTION_SCHEDULE_GUARD;
 return ns.get(ns.idFromName('erp:maintenance:v1:'+job));
}
async function send(env,job,path,t=0){
 const resp=await service(env,job).fetch('https://internal/maintenance/'+path+'?job='+job+'&t='+t,{method:path==='status'||path==='audit'?'GET':'POST'});
 if(!resp.ok)throw Error('CRON_RECEIPT');
 return resp.json();
}
export async function scheduled(control,env){
 const t=control.scheduledTime;
 if(control.cron==='*/5 * * * *')return send(env,'mirror','sweep',t);
 for(const job of Object.keys(jobs)){
  if(control.cron===jobs[job]+' */6 * * *')return send(env,job,'start',t);
 }
 if(control.cron===watch)return Promise.all(Object.keys(jobs).map(job=>send(env,job,'watch',t)));
 throw Error('UNKNOWN_CRON');
}
export async function summary(env){
 return {ok:true,checked:Date.now(),jobs:await Promise.all(Object.keys(jobs).map(job=>send(env,job,'status')))};
}
// Fixed private projection. Never accepts a role, a task ID or an arbitrary action.
export async function auditSummary(env){
 const reports=await Promise.all(Object.keys(jobs).map(job=>send(env,job,'audit')));
 if(!reports.every(r=>Array.isArray(r?.incidents)))throw Error('CRON_RECEIPT');
 return {checkedAt:new Date().toISOString(),incidents:[...new Set(reports.flatMap(r=>r.incidents))].sort()};
}
async function audit(s,job,start,now,save,env){
 const report=await status(s,job,start,now);
 const previous=await s.get('receiptAudit')||{};
 const result=reconcile([inspect(job,report,now,start)],previous.seen);
 if(save)await s.put('receiptAudit',{...result,checked:now});
 const incident=job==='mirror'&&(await centerStatus(s,env,now)).incident;
 return {incidents:incident?[...result.incidents,incident]:result.incidents};
}
async function status(s,job,start,now){
 const history=[];
 const latest=due(job,now);
 const saved=await s.list({prefix:'receipt:',reverse:true,limit:28});
 for(let slot=latest;slot>=start&&history.length<28;slot-=interval){
  const entry=saved.get(receiptKey(slot));
  if(!entry)history.push({slot,state:now-slot>=35*minute?'missing':'waiting'});
  else if(entry.state==='running'&&now-slot>=35*minute)history.push({...entry,state:'timeout'});
  else if(job==='mirror'&&entry.state==='review'&&entry.reason==='INCOMPLETE_QUERY'){
   const check=await s.get('rechecked:'+slot);
   history.push(check&&check.ended===entry.ended&&check.at>=entry.ended&&check.at<=now?
    {...entry,backlogVerifiedAt:check.at}:entry);
  }else history.push(entry);
 }
 return {job,start,next:Math.max(latest+interval,due(job,start+interval-1)),history,
   alarmCheck:await s.get('watch')||null};
}
export async function receive(storage,url,env,now=Date.now()){
 const job=url.searchParams.get('job');
 // Cron receipts include an offset within the scheduled minute. Retries share the minute key.
 const t=Math.floor(Number(url.searchParams.get('t'))/minute)*minute;
 const start=Date.parse(env.ERP_CRON_START);
 if(!Object.hasOwn(jobs,job)||!Number.isFinite(start))throw Error('CRON_CONFIG');
 if(url.pathname.endsWith('/status')){
  const result=await status(storage,job,start,now);
  if(job==='mirror')result.center=await centerStatus(storage,env,now,true);
  return result;
 }
 if(url.pathname.endsWith('/audit'))return audit(storage,job,start,now,false,env);
 if(url.pathname.endsWith('/watch')){
  const {incidents}=await audit(storage,job,start,now,true,env);
  await storage.put('watch',{at:now,alerts:incidents.length});
  if(incidents.length)console.warn('ERP_CRON_ALERT',job,incidents[0]);
  return {alerts:incidents.length};
 }
 if(!url.pathname.endsWith('/start')||!validTime(job,t)||t<start||t>now+minute||now-t>=30*minute)return {ignored:true};
 return storage.transaction(async tx=>{
  const key=receiptKey(t);
  if(await tx.get(key))return {duplicate:true};
  const active=await tx.get('running');
  if(active&&active.slot>=t)return {duplicate:true};
  const row={job,slot:t,started:now,state:'running',counts:{}};
  await tx.put(key,row);
  await tx.put('erpMaintenanceClock',true);
  await tx.put('running',row);
  await tx.delete(receiptKey(t-interval*30));
  if(job==='mirror')await tx.delete('rechecked:'+(t-interval*30));
  await tx.setAlarm(now+1000);
  return {accepted:true};
 });
}
async function saveProgress(s,run,done){
 await s.transaction(async tx=>{
  const current=await tx.get('running');
  if(!current||current.slot!==run.slot)return;
  const {ids,...receipt}=run;
  await tx.put(receiptKey(run.slot),receipt);
  if(done)await tx.delete('running');
  else {await tx.put('running',run);await tx.setAlarm(Date.now()+1500)}
 });
}
export async function step(s,deps){
 const run=await s.get('running');
 if(!run)return;
 try{
  if(Date.now()-run.slot>35*minute)throw Error('CHECK_SERVICE');
  if(run.job==='video'){
   run.counts=await syncCatalog(deps.db,run.slot,deps.request);
  }else{
   if(!run.ids)Object.assign(run,await prepareMirror(deps));
   else if(run.ids.length){
    try{run.counts[await mirrorOne(run.ids[0],deps,s)]++}
    catch(e){run.counts.review++;run.reason=code(e);if(run.counts.review>=3)throw e}
    run.ids.shift();
   }
   if(run.ids.length)return saveProgress(s,run,false);
  }
  run.state=run.counts.review||run.counts.overflow?'review':'success';
 }catch(e){run.state='failed';run.reason=code(e)}
 run.ended=Date.now();
 await saveProgress(s,run,true);
 if(run.state!=='success')console.warn('ERP_CRON_ALERT',run.job,run.slot,run.state,run.reason);
}
export function dependencies(env,db,plan,isTest){
 return {db:(path,opts)=>db(env,path,{signal:AbortSignal.timeout(25000),...opts}),plan:()=>plan(env,60),isTest,notion:notionCall(env.NOTION_TOKEN)};
}
export async function preflight(deps){
 const result={ok:true};
 try{
  const {rows,sizes}=await catalog(deps.request);
  result.video={rows:rows.length,sizes};
 }catch(e){result.video={error:code(e)};result.ok=false}
 try{
  const plan=await deps.plan();
  await deps.db('/rest/v1/erp_stock_logs?or=(notion_page_id.is.null,notion_page_id.eq.)&source=in.(erp_frontend,inventory_reconcile)&select=id&limit=1');
  const query=await deps.notion('databases/0aa78528a5bb4a0d8005c0c1e0aaf8a3/query',{page_size:1});
  if(!Array.isArray(query.results))throw Error('INCOMPLETE_QUERY');
  result.mirror={checked:plan.checked,missing:plan.missing.length};
 }catch(e){result.mirror={error:code(e)};result.ok=false}
 return result;
}
