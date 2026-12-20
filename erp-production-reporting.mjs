const eightHours=8*3600000;
const dayMs=24*3600000;
const halfMs=dayMs/2;
const checkpointBackfillDays=7;
const defaults={morning:'11:30',afternoon:'16:30',qcLimit:1};
const stamp=ms=>new Date(ms).toISOString();
const taiwanDay=ms=>stamp(ms+eightHours).slice(0,10);
const invalid=(status,message)=>{throw Object.assign(Error(message),{status});};
const clockMs=clock=>clock.split(':').reduce((hour,minute)=>Number(hour)*3600000+Number(minute)*60000);
const record=rows=>[...rows][0];

export function productionTables(sql){
  sql.exec('CREATE TABLE IF NOT EXISTS floor_reporting_config (id INTEGER PRIMARY KEY, body TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_checkpoints (batch_id TEXT NOT NULL, day TEXT NOT NULL, slot TEXT NOT NULL, request_id TEXT NOT NULL UNIQUE, body TEXT NOT NULL, PRIMARY KEY(batch_id,day,slot))');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_qc_rules (sku TEXT PRIMARY KEY, body TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_qc_tasks (id TEXT PRIMARY KEY, batch_id TEXT NOT NULL, order_id TEXT NOT NULL, day TEXT NOT NULL, slot TEXT NOT NULL, status TEXT NOT NULL, body TEXT NOT NULL, UNIQUE(batch_id,day))');
  sql.exec('CREATE INDEX IF NOT EXISTS floor_qc_tasks_order ON floor_qc_tasks(order_id,status)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_qc_attempts (request_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, body TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_qc_draws (request_id TEXT PRIMARY KEY, task_id TEXT NOT NULL, actor TEXT NOT NULL)');
}

export function reportSettings(sql){
  return JSON.parse(record(sql.exec('SELECT body FROM floor_reporting_config WHERE id=1'))?.body||JSON.stringify(defaults));
}

export function saveReportSettings(sql,command,role,now){
  if(!['vic','manager','qc'].includes(role))invalid(403,'只有主管或品管可調整設定。');
  const old=reportSettings(sql);
  const {morning=old.morning,afternoon=old.afternoon,qcLimit=old.qcLimit}=command;
  if(!/^(?:0[0-9]|1[01]):[0-5][0-9]$/.test(morning)||!/^(?:1[2-9]|2[0-3]):[0-5][0-9]$/.test(afternoon)||
    !Number.isSafeInteger(qcLimit)||qcLimit<0||qcLimit>20)invalid(400,'請檢查上午、下午截止時間及每時段抽檢上限。');
  if(role==='qc'&&(morning!==old.morning||afternoon!==old.afternoon))invalid(403,'回報截止時間由主管設定。');
  const settings={morning,afternoon,qcLimit,updatedAt:stamp(now),updatedBy:role};
  sql.exec('INSERT INTO floor_reporting_config (id,body) VALUES (1,?) ON CONFLICT(id) DO UPDATE SET body=excluded.body',JSON.stringify(settings));
  return {settings};
}

export function reportPeriods(settings,now){
  const day=taiwanDay(now), start=Date.parse(day+'T00:00:00+08:00');
  return {day,slot:now<start+halfMs?'am':'pm',periods:{
    am:{from:start,to:start+halfMs,due:start+clockMs(settings.morning)},
    pm:{from:start+halfMs,to:start+dayMs,due:start+clockMs(settings.afternoon)},
  }};
}

export function checkpointReportDays(settings,now){
  const today=reportPeriods(settings,now);
  return Array.from({length:checkpointBackfillDays+1},(_,offset)=>
    reportPeriods(settings,today.periods.am.from-offset*dayMs));
}

export function getBatchCheckpoints(sql,batchId){
  return [...sql.exec('SELECT body FROM floor_checkpoints WHERE batch_id=? ORDER BY day DESC,slot DESC',batchId)]
    .map(row=>JSON.parse(row.body));
}

export function checkpointWindowAllowsBatch(row,period,now){
  return now>=period.from&&row.created_at<Math.min(now+1,period.to);
}

export function checkpointBatchFinishedBeforePeriod(events,period,cutoff,summarize){
  return ['done','handedOff','shortClosed'].includes(summarize(events,period.from-1).status)&&
    !events.some(event=>event.type==='reopen'&&Date.parse(event.occurredAt)>=period.from&&Date.parse(event.occurredAt)<=cutoff);
}

// Filter whole-session reversals for reporting only. Time-only voids preserve piece counts.
export function reversedEvents(events){
  return new Set(events.filter(e=>e.type==='void_session').flatMap(e=>[e.eventId,...e.reversedIds]));
}

export function captureCheckpoint({sql,command,row,events,now,role,actorId,allowExtra,orderStatus,summarize,appendReport}){
  const {slot,day,requestId,quantityDelta,expectedVersion}=command;
  const note=typeof command.workNote==='string'?command.workNote.trim():'';
  const status=command.reportStatus;
  if(!['am','pm'].includes(slot)||typeof day!=='string'||!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day)||
    note.length>240||!['working','waiting','paused','finished','not_started'].includes(status)||
    !Number.isSafeInteger(quantityDelta)||quantityDelta<0)invalid(400,'請確認時段、生產狀態、件數與內容（最多 240 字）。');
  const previous=record(sql.exec('SELECT body FROM floor_checkpoints WHERE request_id=?',requestId));
  if(previous){
    const saved=JSON.parse(previous.body);
    if(saved.batchId!==row.id||saved.day!==day||saved.slot!==slot||saved.status!==status||saved.note!==note||
      saved.addedQuantity!==quantityDelta||saved.actor!==role||saved.actorId!==actorId||
      saved.expectedVersion!==expectedVersion)invalid(409,'此送出編號已有另一筆回報。');
    return {saved,duplicate:true};
  }
  if(['已完成','取消'].includes(orderStatus))invalid(409,'這張訂單已結案或取消，目前只可查看回報紀錄。');
  const config=reportSettings(sql);
  const today=reportPeriods(config,now);
  const start=Date.parse(day+'T00:00:00+08:00');
  if(!Number.isFinite(start)||taiwanDay(start)!==day||day>today.day||start<today.periods.am.from-checkpointBackfillDays*dayMs){
    invalid(400,'只可回報今天或前 7 天的生產紀錄。');
  }
  const period=reportPeriods(config,start).periods[slot];
  if(!checkpointWindowAllowsBatch(row,period,now))invalid(409,'這個批次在該時段尚未建立，或時段尚未開始。');
  if(record(sql.exec('SELECT body FROM floor_checkpoints WHERE batch_id=? AND day=? AND slot=?',row.id,day,slot))){
    invalid(409,'本時段已有回報，請重新讀取紀錄。');
  }
  const latest=events.at(-1);
  if(events.length!==expectedVersion)invalid(409,'工單有新事件，請重新讀取再確認回報。');
  const cutoff=Math.min(now,period.to-1);
  const morning=slot==='pm'?record(sql.exec('SELECT body FROM floor_checkpoints WHERE batch_id=? AND day=? AND slot=?',row.id,day,'am')):null;
  const baseline=morning?JSON.parse(morning.body):null;
  const from=baseline?.cutoff??period.from;
  const before=baseline?.activityTotals?
    {quantity:baseline.cumulative,...baseline.activityTotals}:summarize(events,baseline?from:from-1);
  let view=summarize(events,cutoff);
  if(checkpointBatchFinishedBeforePeriod(events,period,cutoff,summarize)){
    invalid(409,'本批在此時段開始前已結束。');
  }
  if(quantityDelta){
    if(!allowExtra||now>=period.to||view.status!=='running'||(latest&&Date.parse(latest.occurredAt)>now)){
      invalid(409,'只能在目前時段、組裝中且領料有效時補登件數。');
    }
    appendReport({requestId,workUnitId:row.id,type:'report',expectedVersion,occurredAt:stamp(now),quantityDelta,workNote:note});
    view=summarize(events,cutoff);
  }
  const removed=reversedEvents(events);
  const included=events.filter((event,index)=>{
    if(removed.has(event.eventId))return false;
    const when=Date.parse(event.occurredAt);
    return when<=cutoff&&(baseline?.ledgerVersion!==undefined?index>=baseline.ledgerVersion:when>=(baseline?from+1:from));
  });
  const workNotes=[...new Set(included.map(event=>event.workNote).filter(Boolean))];
  // Include work started before this period, but never count a paused interval as production.
  const lines=new Set();
  const voided=new Set(events.filter(e=>['void_time','void_session'].includes(e.type)).map(e=>e.startId));
  let session;
  for(const event of events){
    if(['start','resume'].includes(event.type))session=voided.has(event.eventId)?null:event;
    if(session&&['end_session','pause','finish','short_close','confirm_timeout'].includes(event.type)){
      const end=Date.parse(event.actualEndAt||event.occurredAt);
      if(end>from&&Date.parse(session.occurredAt)<cutoff)lines.add(session.productionLine||'unknown');
      session=null;
    }
  }
  if(session&&Date.parse(session.occurredAt)<=cutoff)lines.add(session.productionLine||'unknown');
  for(const event of included)if(event.type!=='correct'&&event.quantityDelta&&event.productionLine)lines.add(event.productionLine);
  const productionLines=[...lines];
  const saved={id:requestId,batchId:row.id,day,slot,status,note,addedQuantity:quantityDelta,actor:role,actorId,
    ...(productionLines.some(l=>l!=='unknown')?{productionLines}:{}),
    expectedVersion,from,cutoff,confirmedAt:stamp(now),dueAt:stamp(period.due),late:now>period.due,
    quantity:view.quantity-before.quantity,cumulative:view.quantity,ledgerVersion:events.length,
    activityTotals:{activeMs:view.activeMs,pausedMs:view.pausedMs},
    activeMs:view.activeMs===null||before.activeMs===null?null:view.activeMs-before.activeMs,
    pausedMs:view.pausedMs===null||before.pausedMs===null?null:view.pausedMs-before.pausedMs,
    workNotes,reportIds:included.filter(event=>['report','correct','rework_done'].includes(event.type)).map(event=>event.eventId)};
  sql.exec('INSERT INTO floor_checkpoints (batch_id,day,slot,request_id,body) VALUES (?,?,?,?,?)',row.id,day,slot,requestId,JSON.stringify(saved));
  return {saved,duplicate:false};
}

export function qcRules(sql){
  return [...sql.exec('SELECT body FROM floor_qc_rules ORDER BY sku')].map(row=>JSON.parse(row.body));
}

export function saveQcRule(sql,command,role,now){
  const sku=String(command.sku||'').trim().toUpperCase(), instruction=String(command.instruction||'').trim();
  const shiftLimit=command.shiftLimit??1;
  if(!sku||sku.length>90||!Number.isSafeInteger(command.sampleCount)||command.sampleCount<1||
    command.sampleCount>500||!Number.isSafeInteger(shiftLimit)||shiftLimit<1||shiftLimit>20||
    !instruction||instruction.length>600)invalid(400,'請填核准料號、抽樣件數（1–500）、每時段批數（1–20）及檢驗依據。');
  const rule={sku,instruction,sampleCount:command.sampleCount,indexed:command.indexed===true,
    shiftLimit,enabled:command.enabled===true,actor:role,updatedAt:stamp(now)};
  sql.exec('INSERT INTO floor_qc_rules (sku,body) VALUES (?,?) ON CONFLICT(sku) DO UPDATE SET body=excluded.body',sku,JSON.stringify(rule));
  return {rule};
}

export function qcTaskRows(sql,orderId){
  const rows=orderId?sql.exec("SELECT body FROM floor_qc_tasks WHERE order_id=? ORDER BY CASE WHEN status='issue' THEN 0 ELSE 1 END, day DESC,rowid DESC",orderId):
    [...sql.exec("SELECT body FROM floor_qc_tasks WHERE status IN ('pending','issue') ORDER BY day DESC,rowid DESC"),
      ...sql.exec("SELECT body FROM floor_qc_tasks WHERE status NOT IN ('pending','issue') ORDER BY day DESC,rowid DESC LIMIT 60")];
  return [...rows].map(row=>JSON.parse(row.body));
}

function randomPositions(n,k){
  const selected=new Set();
  for(let i=n-k+1;i<=n;i++){
    const draw=1+Math.floor(Math.random()*i);
    selected.add(selected.has(draw)?i:draw);
  }
  return [...selected].sort((a,b)=>a-b);
}

export function drawQcTask(sql,{candidates,now,role,requestId}){
  if(requestId){
    const prior=record(sql.exec('SELECT task_id,actor FROM floor_qc_draws WHERE request_id=?',requestId));
    if(prior){
      if(prior.actor!==role)invalid(409,'這次抽選編號屬於另一個角色。');
      const task=record(sql.exec('SELECT body FROM floor_qc_tasks WHERE id=?',prior.task_id));
      return {task:JSON.parse(task.body),duplicate:true};
    }
  }
  const rules=new Map(qcRules(sql).filter(rule=>rule.enabled).map(rule=>[rule.sku,rule]));
  const settings=reportSettings(sql),{day,slot,periods}=reportPeriods(settings,now);
  const used=[...sql.exec("SELECT batch_id,day,slot,body FROM floor_qc_tasks WHERE day=? OR status IN ('pending','issue')",day)];
  const thisSlot=used.filter(row=>row.day===day&&row.slot===slot);
  if(thisSlot.length>=settings.qcLimit)return {task:null,reason:'本時段抽檢上限已達。'};
  const skuCounts=new Map();
  for(const row of thisSlot){
    const sku=JSON.parse(row.body).rule.sku;
    skuCounts.set(sku,(skuCounts.get(sku)||0)+1);
  }
  const visited=new Set(used.map(row=>row.batch_id));
  const eligible=candidates.filter(({job,state})=>{
    const rule=rules.get(String(job.sku).toUpperCase());
    return rule&&(skuCounts.get(rule.sku)||0)<(rule.shiftLimit??1)&&state.status==='running'&&!state.rework&&state.timing.state!=='invalid'&&state.quantity>=rule.sampleCount&&
      Date.parse(state.events.at(-1)?.occurredAt)>=periods.am.from&&!visited.has(job.workUnitId);
  });
  if(!eligible.length)return {task:null,reason:'目前沒有符合抽驗規則且件數足夠的在製批次。'};
  const {job,state,number}=eligible[Math.floor(Math.random()*eligible.length)];
  const rule=rules.get(String(job.sku).toUpperCase());
  const task={id:crypto.randomUUID(),batchId:job.workUnitId,orderId:job.orderId,number,batch:job.batch,sku:job.sku,
    day,slot,status:'pending',assignedAt:stamp(now),actor:role,rule,available:state.quantity,version:state.version,
    samplePositions:rule.indexed?randomPositions(state.quantity,rule.sampleCount):[],attempts:[]};
  sql.exec('INSERT INTO floor_qc_tasks (id,batch_id,order_id,day,slot,status,body) VALUES (?,?,?,?,?,?,?)',
    task.id,task.batchId,task.orderId,day,slot,task.status,JSON.stringify(task));
  if(requestId)sql.exec('INSERT INTO floor_qc_draws (request_id,task_id,actor) VALUES (?,?,?)',requestId,task.id,role);
  return {task};
}

export function completeQcTask(sql,command,role,now,availableQuantity){
  const note=String(command.note||'').trim(),{requestId,id,result,tested,bad}=command;
  const previous=record(sql.exec('SELECT task_id,body FROM floor_qc_attempts WHERE request_id=?',requestId));
  const row=record(sql.exec('SELECT body FROM floor_qc_tasks WHERE id=?',id));
  if(!row)invalid(404,'找不到這筆製程抽檢。');
  const task=JSON.parse(row.body);
  if(previous){
    const saved=JSON.parse(previous.body);
    if(previous.task_id!==id||saved.result!==result||saved.tested!==tested||saved.bad!==bad||saved.note!==note||saved.actor!==role){
      invalid(409,'此送出編號已用於另一份檢驗資料。');
    }
    return {task,duplicate:true};
  }
  if(!['pending','issue'].includes(task.status))invalid(409,'這筆抽檢已結案，請重新讀取。');
  if(result==='pass'&&availableQuantity(task.batchId)<Math.max(task.rule.sampleCount,...task.samplePositions)){
    invalid(409,'批次回報數量已變更，請先確認實物與原抽樣位置。');
  }
  if(!['pass','fail','defer'].includes(result)||!Number.isSafeInteger(tested)||!Number.isSafeInteger(bad)||
    tested<0||tested>task.rule.sampleCount||bad<0||bad>tested||note.length>500||
    (result==='pass'&&(tested!==task.rule.sampleCount||bad!==0))||(result==='fail'&&(!bad||!note))||
    (result==='defer'&&(tested!==0||bad!==0||!note||task.status!=='pending'))||(task.status==='issue'&&!note)){
    invalid(400,'請核對實檢與不良件數。異常、未抽成或複驗須填說明。');
  }
  const attempt={id:requestId,result,tested,bad,note,actor:role,at:stamp(now),recheck:task.status==='issue'};
  task.status=result==='pass'?(attempt.recheck?'resolved':'passed'):result==='fail'?'issue':'deferred';
  task.attempts.push(attempt);
  sql.exec('INSERT INTO floor_qc_attempts (request_id,task_id,body) VALUES (?,?,?)',requestId,id,JSON.stringify(attempt));
  sql.exec('UPDATE floor_qc_tasks SET status=?,body=? WHERE id=?',task.status,JSON.stringify(task),id);
  return {task};
}
