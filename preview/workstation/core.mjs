const job = {
  organizationId: 'QA-LE', orderId: 'QA-ORDER-001', lineId: 'A',
  workUnitId: 'QA-WU-001', stationId: 'QA-ASSEMBLY',
  sku: 'QA-FLT', quantity: 100, unit: '件', batch: 'A',
};
export const jobs = {
  a: job,
  b: {...job,workUnitId:'QA-WU-002',quantity:60,batch:'B'},
};
export const stationJobs = {
  a: {...jobs.a, source:{pickingId:'QA-PICK-001', pickingStatus:'issued'}},
  b: {...jobs.b, source:{pickingId:'QA-PICK-002', pickingStatus:'waiting'}},
};
export const pauseReasons = {
  materials:'待料', quality:'待品檢', equipment:'設備處理', handoff:'交班', other:'其他',
};
const actors = {operator:'QA-組立人員', supervisor:'QA-主管'};
const transitions = {
  unassigned: {dispatch:'ready'},
  ready: {start: 'running'},
  running: {pause: 'paused', report: 'running', finish: 'done',correct:'running',short_close:'shortClosed',rework_open:'running',rework_done:'running'},
  paused: {resume: 'running',correct:'paused',short_close:'shortClosed',rework_open:'paused'},
  done: {},
  shortClosed: {reopen:'paused'},
};

function nextStatus(job,status,type) {
  if (job.source && status==='done' && type==='handoff') return 'handedOff';
  const options=transitions[status];
  return typeof type==='string'&&options&&Object.hasOwn(options,type)?options[type]:null;
}

function project(events,job) {
  let status = job.source ? 'unassigned' : 'ready';
  let quantity = 0, runningSince = null;
  let startEvent = null, finishEvent = null, openSegment = null;
  let dispatch = null, handoff = null;
  let rework = null;
  let activeMs = 0, pausedMs = 0, closedMs = 0, invalidTimeline = false;
  let previousTime = -Infinity;
  const segments = [], delayedEvents = [], reworkCases = [];
  for (const event of events) {
    const time = Date.parse(event.occurredAt);
    const received = Date.parse(event.receivedAt);
    const next = nextStatus(job,status,event.type);
    if (!next || event.workUnitId !== job.workUnitId || event.from !== status || event.to !== next ||
        !Number.isFinite(time) || !Number.isFinite(received) || time < previousTime) invalidTimeline = true;
    previousTime = time;
    if (['start','pause','resume','finish','short_close','reopen'].includes(event.type) &&
        (received - time > 300_000 || time - received > 60_000)) delayedEvents.push(event.eventId);

    const closing = event.type==='finish'||event.type==='short_close';
    if (event.type === 'start') startEvent = event;
    if (event.type === 'dispatch') {
      if (!job.source?.pickingId||job.source.pickingId!==event.pickingId) invalidTimeline=true;
      dispatch = event;
    }
    if (event.type === 'handoff') {
      if (finishEvent?.type!=='finish'||finishEvent.eventId!==event.finishEventId||
          event.handoffQuantity!==quantity||event.destination!=='quality') invalidTimeline=true;
      handoff = event;
    }
    if (closing) finishEvent = event;
    if (event.type === 'pause' || event.type === 'resume' || closing) {
      const kind = event.type==='resume'||(closing&&status==='paused') ? 'pause' : 'work';
      if (!openSegment || openSegment.kind !== kind || time < openSegment.time) {
        invalidTimeline = true;
      } else {
        const durationMs = time - openSegment.time;
        segments.push({kind, durationMs, startAt:openSegment.event.occurredAt, endAt:event.occurredAt,
          ...(kind==='pause'?{pauseReason:openSegment.reason}:{}),
          startEventId:openSegment.event.eventId, endEventId:event.eventId});
        if (kind === 'work') activeMs += durationMs;
        else pausedMs += durationMs;
      }
      openSegment = null;
      runningSince = null;
    }
    if (event.type === 'start' || event.type === 'resume') {
      openSegment = {kind:'work',time,event};
      runningSince = time;
    } else if (event.type === 'pause') {
      openSegment = {kind:'pause',time,event,reason:event.pauseReason??null,note:event.pauseNote??''};
    } else if (event.type === 'reopen') {
      if (finishEvent?.type!=='short_close'||finishEvent.eventId!==event.reopensEventId) {
        invalidTimeline = true;
      } else {
        const durationMs=time-Date.parse(finishEvent.occurredAt);
        closedMs+=durationMs;
        segments.push({kind:'closed',durationMs,startAt:finishEvent.occurredAt,endAt:event.occurredAt,
          startEventId:finishEvent.eventId,endEventId:event.eventId});
      }
      finishEvent=null;
      openSegment={kind:'pause',time,event,reason:'reopen',note:event.reason};
    }

    if (event.type==='rework_open') {
      if(rework||!Number.isSafeInteger(event.reworkQuantity)||event.reworkQuantity<=0||event.reworkQuantity>quantity){
        invalidTimeline=true;
      } else {
        rework={eventId:event.eventId,required:event.reworkQuantity,remaining:event.reworkQuantity,reason:event.reason,
          openedAt:event.occurredAt,completedAt:null,completionEvents:[]};
        reworkCases.push(rework);
      }
    } else if (event.type==='rework_done') {
      if(!rework||event.reworkEventId!==rework.eventId||!Number.isSafeInteger(event.reworkQuantity)||
        event.reworkQuantity<=0||event.reworkQuantity>rework.remaining){
        invalidTimeline=true;
      } else {
        rework.remaining-=event.reworkQuantity;
        rework.completionEvents.push({eventId:event.eventId,quantity:event.reworkQuantity});
        if(!rework.remaining){
          rework.completedAt=event.occurredAt;
          rework=null;
        }
      }
    }
    quantity += event.quantityDelta;
    status = event.to;
  }
  const elapsedMs = startEvent && finishEvent
    ? Date.parse(finishEvent.occurredAt) - Date.parse(startEvent.occurredAt) : null;
  if (finishEvent && (elapsedMs === null || elapsedMs !== activeMs + pausedMs + closedMs)) invalidTimeline = true;
  const timing = {
    state: invalidTimeline ? 'invalid' : finishEvent ? (delayedEvents.length ? 'review' : 'complete') : 'pending',
    startedAt: startEvent?.occurredAt ?? null,
    finishedAt: !invalidTimeline ? finishEvent?.occurredAt ?? null : null,
    activeMs: invalidTimeline ? null : activeMs,
    pausedMs: invalidTimeline ? null : pausedMs,
    closedMs: invalidTimeline ? null : closedMs,
    elapsedMs: invalidTimeline ? null : elapsedMs,
    segments: invalidTimeline ? [] : segments,
    delayedEvents,
  };
  const pause = !invalidTimeline&&status==='paused'&&openSegment?.kind==='pause' ? {
    reason:openSegment.reason, note:openSegment.note,
    startedAt:openSegment.event.occurredAt,eventId:openSegment.event.eventId,
  } : null;
  const shortClose = finishEvent?.type==='short_close' ? {
    remaining:finishEvent.remainingQuantity, reason:finishEvent.reason,eventId:finishEvent.eventId,
  } : null;
  const reworkReport=invalidTimeline?null:reworkCases.reduce((report,item)=>{
    report.registered+=item.required;
    report.completed+=item.required-item.remaining;
    report.remaining+=item.remaining;
    return report;
  },{registered:0,completed:0,remaining:0,cases:reworkCases});
  const activeRework=rework?{eventId:rework.eventId,required:rework.required,remaining:rework.remaining,reason:rework.reason}:null;
  return {job, status, version: events.length, quantity, activeMs:timing.activeMs, runningSince, timing, pause, shortClose,
    rework:activeRework,reworkReport,events,...(job.source?{dispatch,handoff,finishEventId:finishEvent?.eventId??null}:{})};
}

function reject(status, message) {
  throw Object.assign(new Error(message), {status});
}

export function openLedger(events, append, job=jobs.a) {
  function accept(command, now = Date.now(), role = 'operator') {
    if (!command || command.workUnitId !== job.workUnitId) reject(404, '找不到這筆試點工單。');
    const {requestId, expectedVersion, type, occurredAt, quantityDelta: inputDelta,
      correctsEventId, correctedQuantity,reopensEventId,reworkQuantity,reworkEventId,finishEventId} = command;
    const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
    const pauseReason = command.pauseReason ?? null;
    const pauseNote = typeof command.pauseNote === 'string' ? command.pauseNote.trim() : '';
    const correction = type === 'correct';
    const partialClose = type === 'short_close';
    const reopen = type === 'reopen';
    const openRework=type==='rework_open',finishRework=type==='rework_done';
    const supervisorAction=correction||partialClose||reopen||openRework||type==='dispatch'||type==='handoff';
    if (!Object.hasOwn(actors,role) || (supervisorAction ? role !== 'supervisor' : role !== 'operator')) {
      reject(403, '此測試身分沒有權限執行這個操作。');
    }
    let quantityDelta = inputDelta;
    if (typeof requestId !== 'string' || !/^[a-f0-9-]{36}$/.test(requestId) ||
        !Number.isSafeInteger(expectedVersion) || !Number.isSafeInteger(quantityDelta) ||
        typeof occurredAt !== 'string' || !Number.isFinite(Date.parse(occurredAt))) {
      reject(400, '操作資料不完整。請重新讀取工單後再操作。');
    }
    const prior = events.find(event => event.requestId === requestId);
    if (prior) {
      const sameDetails = correction
        ? inputDelta === 0 && prior.correctsEventId === correctsEventId &&
          prior.correctedQuantity === correctedQuantity && prior.reason === reason
        : prior.quantityDelta === inputDelta && (!(partialClose||reopen)||prior.reason===reason) &&
          (!reopen||prior.reopensEventId===reopensEventId) &&
          (type!=='handoff'||(prior.finishEventId===finishEventId&&prior.reason===reason)) &&
          (!openRework||(prior.reworkQuantity===reworkQuantity&&prior.reason===reason)) &&
          (!finishRework||(prior.reworkQuantity===reworkQuantity&&prior.reworkEventId===reworkEventId)) && (type!=='pause' ||
          ((prior.pauseReason??null)===pauseReason&&(prior.pauseNote??'')===pauseNote));
      if (prior.expectedVersion !== expectedVersion || prior.type !== type ||
          prior.actor !== actors[role] || prior.occurredAt !== occurredAt || !sameDetails) {
        reject(409, '送出編號已用於另一筆內容。請重新讀取工單。');
      }
      return {event: prior, duplicate: true};
    }
    const state = project(events,job);
    if (state.timing.state === 'invalid') reject(409, '工時紀錄順序異常，請先由主管核對原始事件。');
    if (expectedVersion !== state.version) reject(409, '工單已由另一個畫面更新。請核對最新狀態後再操作。');
    const next = nextStatus(job,state.status,type);
    if (!next) {
      reject(409, '目前狀態無法執行這個動作。');
    }
    const previous = events.at(-1);
    const time = Date.parse(occurredAt);
    if (time > now + 60_000 || (previous && time < Date.parse(previous.occurredAt))) {
      reject(400, '裝置時間早於前一筆操作或明顯超前。請核對裝置時間。');
    }
    let details = {};
    if (type === 'pause') {
      if ((pauseReason!==null&&(typeof pauseReason!=='string'||!Object.hasOwn(pauseReasons,pauseReason))) ||
          pauseNote.length>160 || (!pauseReason&&pauseNote) ||
          (pauseReason==='other'&&!pauseNote)) reject(400, '請選有效暫停原因。選「其他」時須填說明，最多 160 字。');
      details = {pauseReason,pauseNote};
    }
    if (correction) {
      const target = events.find(event => event.eventId === correctsEventId && event.type === 'report');
      if (!target || inputDelta !== 0 || !Number.isSafeInteger(correctedQuantity) ||
          correctedQuantity < 0 || !reason || reason.length > 200) {
        reject(400, '請選原回報、填入非負整數及更正原因（最多 200 字）。');
      }
      const lastCorrection = events.findLast(event => event.correctsEventId === target.eventId);
      const oldQuantity = lastCorrection?.correctedQuantity ?? target.quantityDelta;
      quantityDelta = correctedQuantity - oldQuantity;
      if (!quantityDelta || state.quantity + quantityDelta < 0 || state.quantity + quantityDelta > job.quantity) {
        reject(400, '更正後總量須介於 0 與工單數量，且本次數量須有變動。');
      }
      if (state.rework&&state.quantity+quantityDelta<state.rework.remaining) {
        reject(409, '更正後回報數量會低於待返工件數，請先核對返工紀錄。');
      }
      details = {correctsEventId:target.eventId, oldQuantity, correctedQuantity, reason};
    } else if (type === 'report') {
      if(state.rework) reject(409,'本批有返工待處理，請使用「回報返工完成」。');
      if (quantityDelta <= 0 || quantityDelta > job.quantity - state.quantity) {
        reject(400, '回報數量須為正整數，且不可超過剩餘數量。');
      }
    } else if (quantityDelta !== 0) reject(400, '請使用「回報數量」登記件數。');
    if (type === 'finish' && state.quantity !== job.quantity) {
      reject(400, '請先回報剩餘數量，再登記完工。');
    }
    if (type === 'dispatch') {
      if (job.source?.pickingStatus!=='issued'||!job.source.pickingId) {
        reject(409,'本批領料尚未確認。請由倉管核對領料後再派工。');
      }
      details={pickingId:job.source.pickingId};
    }
    if (type === 'handoff') {
      if (finishEventId!==state.finishEventId||state.quantity!==job.quantity) {
        reject(409,'完工回報已變更。請重新核對本批與完工回執。');
      }
      if (reason.length>200||(state.timing.state==='review'&&!reason)) {
        reject(400,'工時有延遲時須填核對說明，最多 200 字。');
      }
      details={finishEventId,handoffQuantity:state.quantity,destination:'quality',reason};
    }
    if ((type==='finish'||partialClose)&&state.rework) {
      reject(409, '本批仍有待返工件數，請先回報返工完成。');
    }
    if (openRework) {
      if(state.rework) reject(409,'本批已有返工待處理，請先完成原返工。');
      if(!Number.isSafeInteger(reworkQuantity)||reworkQuantity<=0||reworkQuantity>state.quantity||!reason||reason.length>200){
        reject(400,'請填返工原因與件數。返工件數不得超過本批已回報數量。');
      }
      details={reworkQuantity,reason};
    }
    if (finishRework) {
      if(!state.rework||reworkEventId!==state.rework.eventId) reject(409,'原返工紀錄已變更，請重新讀取本批。');
      if(!Number.isSafeInteger(reworkQuantity)||reworkQuantity<=0||reworkQuantity>state.rework.remaining){
        reject(400,'返工完成件數須為正整數，且不得超過待返工件數。');
      }
      details={reworkQuantity,reworkEventId};
    }
    if (partialClose) {
      if (state.quantity<=0||state.quantity>=job.quantity||!reason||reason.length>200) {
        reject(400, '部分結案須已有部分回報，並填入原因（最多 200 字）。');
      }
      details={reason,remainingQuantity:job.quantity-state.quantity};
    }
    if (reopen) {
      if (!state.shortClose||reopensEventId!==state.shortClose.eventId||!reason||reason.length>200) {
        reject(400, '請核對要接續的原結案，並填入重開原因（最多 200 字）。');
      }
      details={reason,reopensEventId};
    }

    const event = {
      eventId: (job.batch==='A'?'QA-EVT-':'QA-B-EVT-') + (state.version + 1), requestId, expectedVersion, schemaVersion: 1,
      organizationId: job.organizationId, orderId: job.orderId, lineId: job.lineId,
      workUnitId: job.workUnitId, stationId: job.stationId, actor:actors[role],
      sourceRef: job.orderId + '/' + job.lineId, type, occurredAt,
      receivedAt: new Date(now).toISOString(), quantityDelta,
      from: state.status, to: next,
      ...details,
    };
    append(event);
    events.push(event);
    return {event, duplicate: false};
  }
  return {accept, state: () => project(events,job)};
}
