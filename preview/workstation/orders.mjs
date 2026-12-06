import {stationJobs} from './core.mjs';

export const orders = {
  first: {
    number:'QA-ORDER-001', product:'濾芯組裝', erpStatus:'生產中', jobs:stationJobs,
  },
  second: {
    number:'QA-ORDER-002', product:'濾芯組裝', erpStatus:'生產中', demoInProgress:true,
    jobs:{a:{...stationJobs.a,orderId:'QA-ORDER-002',workUnitId:'QA-WU-003',quantity:80,
      source:{pickingId:'QA-PICK-003',pickingStatus:'issued'}}},
  },
  third: {
    number:'QA-ORDER-003', product:'接頭組裝', erpStatus:'待排程',
    jobs:{a:{...stationJobs.a,orderId:'QA-ORDER-003',workUnitId:'QA-WU-004',sku:'QA-COUPLING',quantity:50,
      source:{pickingId:'QA-PICK-004',pickingStatus:'waiting'}}},
  },
};

export function orderProgress(batches) {
  const planned=batches.reduce((total,batch)=>total+batch.planned,0);
  const quantity=batches.reduce((total,batch)=>total+batch.quantity,0);
  const allHandedOff=batches.every(batch=>batch.status==='handedOff');
  const active=batches.some(batch=>['running','paused','shortClosed','done','handedOff'].includes(batch.status));
  return {planned,quantity,remaining:Math.max(0,planned-quantity),
    stage:allHandedOff?'handedOff':active?'active':'waiting'};
}

export function historicalRate(samples, job) {
  const eligible=samples.filter(sample=>sample.sku===job.sku&&sample.stationId===job.stationId&&
    Number.isSafeInteger(sample.quantity)&&sample.quantity>0&&Number.isFinite(sample.activeMs)&&sample.activeMs>0);
  const rates=eligible.map(sample=>sample.activeMs/sample.quantity).sort((a,b)=>a-b);
  const middle=Math.floor(rates.length/2);
  const medianMsPerUnit=rates.length%2?rates[middle]:(rates[middle-1]+rates[middle])/2;
  return {sampleCount:rates.length, medianMsPerUnit:rates.length>=5?medianMsPerUnit:null};
}

export function projectFinish(workMs, now, windows) {
  let remaining=workMs;
  if(!(remaining>0))return null;
  for(const [start,end] of windows){
    const availableFrom=Math.max(start,now);
    const duration=end-availableFrom;
    if(duration<=0)continue;
    if(remaining<=duration)return new Date(availableFrom+remaining).toISOString();
    remaining-=duration;
  }
  return null;
}

export function demoShiftWindows(now) {
  const taipeiOffsetMs=8*60*60*1000;
  const dayMs=24*60*60*1000;
  const start=Math.floor((now+taipeiOffsetMs)/dayMs)*dayMs;
  return Array.from({length:14},(_,index)=>start+index*dayMs).flatMap(day=>{
    const weekday=new Date(day).getUTCDay();
    return weekday===0||weekday===6?[]:[[8,12],[13,17]].map(([open,close])=>[
      day-taipeiOffsetMs+open*60*60*1000,day-taipeiOffsetMs+close*60*60*1000,
    ]);
  });
}

export function calculateEstimate(job, state, samples, now=Date.now(), windows=[]) {
  const {sampleCount,medianMsPerUnit}=historicalRate(samples,job);
  const remaining=Math.max(0,job.quantity-state.quantity);
  const workMs=remaining&&medianMsPerUnit&&!state.rework?Math.ceil(remaining*medianMsPerUnit):null;
  const blocked=job.source?.pickingStatus!=='issued'?'materials':
    state.rework?'rework':state.shortClose?'partial':state.status==='paused'?'paused':
    !remaining?'completed':state.status!=='running'?'notStarted':
    state.events.some(event=>['start','pause','resume'].includes(event.type)&&
      Date.parse(event.receivedAt)-Date.parse(event.occurredAt)>300000)?'review':
    !workMs?'history':!windows.length?'schedule':null;
  const finishAt=blocked?null:projectFinish(workMs,now,windows);
  return {remaining,sampleCount,workMs,finishAt,blocked:blocked??(finishAt?null:'schedule')};
}

// Explicitly synthetic history. Individual real samples will need a shared, authorized ERP data source.
export const demoSamples = [55,58,60,62,69].map((seconds,index)=>({
  sampleId:'QA-HISTORY-'+(index+1),sku:'QA-FLT',stationId:'QA-ASSEMBLY',quantity:100,activeMs:100*seconds*1000,
}));

export function completedSamples(states) {
  return states.filter(state=>state.handoff&&state.timing.state==='complete'&&state.timing.activeMs>0&&
    state.quantity===state.job.quantity&&state.reworkReport?.registered===0&&
    !state.events.some(event=>event.type==='short_close')).map(state=>({
    sampleId:state.job.workUnitId,sku:state.job.sku,stationId:state.job.stationId,
    quantity:state.quantity,activeMs:state.timing.activeMs,
  }));
}
