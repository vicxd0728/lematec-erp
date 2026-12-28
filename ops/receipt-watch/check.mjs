// Compare the fixed ERP V.598 reporting contract with an independent UTC clock.
// The input contains no business records. This code never invokes a job.
const minute=60000, cycle=360*minute, grace=35*minute;
export const epoch=Date.parse('2026-12-28T06:00:00Z');
export const offsets={video:12,mirror:17};
const natural=n=>Number.isSafeInteger(n)&&n>=0;
function countsOK(job,c){
 if(!c)return false;
 if(job==='video')return natural(c.videos)&&natural(c.verified)&&c.verified>0&&c.verified<=c.videos&&
  Array.isArray(c.tabs)&&c.tabs.length===3&&c.tabs.every(natural)&&c.tabs.reduce((n,a)=>n+a,0)>=c.videos;
 return ['checked','details','pending','created','linked','already','review'].every(k=>natural(c[k]))&&
  c.review===0&&c.overflow===false&&c.pending<=100&&c.details<=100&&c.checked>=c.details&&
  c.created+c.linked+c.already===c.pending;
}
function check(job,slot,rows,now) {
 if(rows.length>1)return 'duplicate';
 const r=rows[0];
 if(!r||r.state==='missing'||r.state==='waiting')return now-slot<grace?'waiting':'missing';
 if(r.job!==job)return 'invalid';
 if(r.state==='running')return now-slot<grace?'running':'timeout';
 if(job==='mirror'&&r.state==='review'&&r.reason==='INCOMPLETE_QUERY'&&
    r.counts?.review===1&&natural(r.backlogVerifiedAt)&&natural(r.ended)&&
    r.backlogVerifiedAt>=r.ended&&r.backlogVerifiedAt<=now&&
    countsOK(job,{...r.counts,review:0,linked:r.counts.linked+1}))return 'resolved';
 if(['failed','review','timeout'].includes(r.state))return r.state;
 if(r.state!=='success'||![r.started,r.ended].every(natural)||r.started<slot-minute||
    r.ended<r.started||r.ended>now+minute)return 'invalid';
 if(r.ended-slot>grace)return 'late';
 return countsOK(job,r.counts)?'success':'mismatch';
}
export function inspect(job,report,now,start=epoch){
 const delta=offsets[job]*minute;
 const first=Math.ceil((start-delta)/cycle)*cycle+delta;
 const last=Math.floor((now-delta)/cycle)*cycle+delta;
 if(report?.job!==job||report.start!==start||!Array.isArray(report.history)||
    report.next!==Math.max(last+cycle,first))throw Error('schedule');
 const rows=[];
 for(let slot=last;slot>=first&&rows.length<28;slot-=cycle){
  const batch=report.history.filter(x=>x.slot===slot);
  const state=check(job,slot,batch,now);
  const item={slot,state};
  if(state==='success'){
   const {started,ended,counts:c}=batch[0];
   item.fingerprint=JSON.stringify([started,ended,...(job==='video'?[c.videos,c.verified,...c.tabs]:
    [c.checked,c.details,c.pending,c.created,c.linked,c.already])]);
  }
  rows.push(item);
 }
 const at=report.alarmCheck?.at;
 const watchStale=now>=start+90*minute&&(!natural(at)||now-at>90*minute||at>now+minute);
 return {job,rows,watchStale};
}
export function reconcile(snapshot,previous={}){
 const incidents=[],seen={};
 for(const {job,rows,watchStale} of snapshot){
  if(watchStale)incidents.push('watch');
  for(const row of rows){
   const key=job+'-'+row.slot;
   if(previous[key]&&previous[key]!==row.fingerprint)incidents.push(key+'-changed');
   else if(!['waiting','running','success','resolved'].includes(row.state))incidents.push(key+'-'+row.state);
   if(previous[key]||row.fingerprint)seen[key]=previous[key]||row.fingerprint;
  }
 }
 return {incidents:[...new Set(incidents)].sort(),seen};
}
