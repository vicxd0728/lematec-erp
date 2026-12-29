import {productionTables,reportSettings,saveReportSettings,reportPeriods,checkpointReportDays,getBatchCheckpoints,captureCheckpoint,
  checkpointWindowAllowsBatch,checkpointBatchFinishedBeforePeriod,reversedEvents,
  qcRules,saveQcRule,qcTaskRows,drawQcTask,completeQcTask} from './erp-production-reporting.mjs';

export const pauseReasons = {
  materials:'待料', quality:'待品檢', equipment:'設備處理', handoff:'交班', lineChange:'換線', other:'其他',
};
export const workstationRoles = ['vic','manager','purchase','warehouse','production'];
export const orderProgressRoles = [...workstationRoles,'sales','viewer','ai'];
export const workstationId = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export const floorActions=['start','pause','resume','crew_change','report','finish','end_session','confirm_timeout','rework_done','checkpoint','estimate'];
export const orderWorkActions=['plan-order','clear-order-plan','record-order-progress'];
const staffingRoles=['vic','manager','production'];
const staffingActions=['staffing-forecast','staffing-baseline'];
const sessionLimitMs=12*60*60*1000;
const minuteMs=60_000;
const validCrew=value=>Number.isSafeInteger(value)&&value>=1&&value<=999;

const transitions = {
  unassigned: {dispatch:'ready'},
  ready: {start: 'running'},
  running: {void_session:'paused',void_time:'paused',estimate:'running',pause: 'paused', crew_change:'running', report: 'running', finish: 'done',timeout:'review',end_session:'paused',correct:'running',short_close:'shortClosed',rework_open:'running',rework_done:'running'},
  paused: {void_session:'paused',correct_crew:'paused',void_time:'paused',estimate:'paused',resume: 'running',report:'paused',finish:'done',correct:'paused',short_close:'shortClosed',rework_open:'paused'},
  done: {},
  review: {confirm_timeout:'paused'},
  shortClosed: {reopen:'paused'},
};

function nextStatus(job,status,type,completed=false) {
  if (job.source && status==='done' && type==='handoff') return 'handedOff';
  const options=transitions[status];
  if(typeof type!=='string'||!options||!Object.hasOwn(options,type))return null;
  return completed&&['end_session','confirm_timeout'].includes(type)?'done':options[type];
}

const timeVoids=events=>new Set(events.filter(e=>['void_time','void_session'].includes(e.type)).map(e=>e.startId));
// Corrections change the original output, never the correction day's production.
// Replaying the unmodified events is still required for status and receipt validation.
function productionAmounts(events){
  const removed=reversedEvents(events);
  const revisions=new Map();
  for(const e of events){
    if(e.type==='correct'&&!removed.has(e.eventId))revisions.set(e.correctsEventId,e.correctedQuantity);
  }
  return e=>removed.has(e.eventId)||e.type==='correct'?0:(revisions.get(e.eventId)??e.quantityDelta);
}
function project(events,job,voided=timeVoids(events)) {
  const removed=reversedEvents(events);
  const correctedCrew=new Map(events.filter(e=>e.type==='correct_crew').map(e=>[e.crewEventId,e.correctedCrew]));
  let excludedMs=0,excluded=false,estimatePct=null;
  let status = job.source ? 'unassigned' : 'ready';
  let quantity = job.openingQuantity??0, runningSince = null;
  let startEvent = null, finishEvent = null, openSegment = null;
  let dispatch = null, handoff = null;
  let rework = null,timeout=null;
  let activeMs = 0, pausedMs = 0, closedMs = 0, invalidTimeline = false;
  let crewSize=null,lastCrewSize=null,crewFrom=null,personMs=0,untrackedMs=0;
  // lineId identifies an order item. A physical line belongs to one timed work interval.
  let productionLine=null,lastValidLine=null;
  const closeCrew=time=>{
    if(excluded)return;
    const duration=time-crewFrom;
    if(crewSize===null)untrackedMs+=duration;
    else personMs+=duration*crewSize;
  };
  let previousTime = -Infinity;
  const segments = [], delayedEvents = [], reworkCases = [];
  for (const event of events) {
    const time = Date.parse(event.occurredAt);
    const received = Date.parse(event.receivedAt);
    const sessionEnd=['end_session','confirm_timeout'].includes(event.type);
    const stopVoid=['void_time','void_session'].includes(event.type)&&status==='running';
    if(event.type==='start'||event.type==='resume')excluded=voided.has(event.eventId);
    // Deferred output after a stop still belongs to the same run until resume.
    if(!removed.has(event.eventId)&&!excluded&&event.estimatePct!==undefined)estimatePct=event.estimatePct;
    const next = nextStatus(job,status,event.type,sessionEnd&&quantity+event.quantityDelta===job.quantity&&!rework);
    if (!next || event.workUnitId !== job.workUnitId || event.from !== status || event.to !== next ||
        !Number.isFinite(time) || !Number.isFinite(received) || time < previousTime) invalidTimeline = true;
    previousTime = time;
    if (['start','pause','resume','crew_change','finish','short_close','reopen'].includes(event.type) &&
        (received - time > 300_000 || time - received > 60_000)) delayedEvents.push(event.eventId);

    const closing = event.type==='finish'||event.type==='short_close'||(sessionEnd&&next==='done');
    if(event.type==='timeout'){
      timeout={stoppedAt:event.cutoffAt||event.occurredAt,startedAt:openSegment?.event.occurredAt||null};
      runningSince=null;
    }
    const endTime=event.type==='confirm_timeout'?Date.parse(event.actualEndAt):time;
    if (event.type === 'start') startEvent = event;
    if (event.type === 'dispatch') {
      if (job.source?.productionOrderId?job.source.productionOrderId!==event.productionOrderId:
        !job.source?.pickingId||job.source.pickingId!==event.pickingId) invalidTimeline=true;
      dispatch = event;
    }
    if (event.type === 'handoff') {
      if (!finishEvent||finishEvent.type==='short_close'||finishEvent.eventId!==event.finishEventId||
          event.handoffQuantity!==quantity||event.destination!=='quality') invalidTimeline=true;
      handoff = event;
    }
    if (closing&&Number.isFinite(endTime)) finishEvent = {...event,occurredAt:new Date(endTime).toISOString()};
    if (event.type === 'pause' || event.type === 'resume' || closing || sessionEnd || stopVoid) {
      const kind = event.type==='resume'||(closing&&status==='paused') ? 'pause' : 'work';
      if (!openSegment || openSegment.kind !== kind || !Number.isFinite(endTime)||endTime < openSegment.time) {
        invalidTimeline = true;
      } else {
        const durationMs = endTime - openSegment.time;
        segments.push({kind, durationMs, startAt:openSegment.event.occurredAt, endAt:new Date(endTime).toISOString(),
          ...(kind==='pause'?{pauseReason:openSegment.reason}:productionLine?{productionLine}:{}),
          startEventId:openSegment.event.eventId, endEventId:event.eventId});
        if (kind === 'work') {
          if(excluded){
            excludedMs+=durationMs;
            segments.at(-1).voided=true;
          }else activeMs += durationMs;
          closeCrew(endTime);
          crewFrom=null;
          crewSize=null;
        }
        else pausedMs += durationMs;
      }
      openSegment = null;
      runningSince = null;
    }
    if(sessionEnd||stopVoid){
      timeout=null;
      if(!closing&&Number.isFinite(endTime))openSegment={kind:'pause',time:endTime,event:{...event,occurredAt:new Date(endTime).toISOString()},reason:'session'};
    }
    if (event.type === 'start' || event.type === 'resume') {
      productionLine=event.productionLine??null;
      openSegment = {kind:'work',time,event};
      if(!removed.has(event.eventId))lastValidLine=productionLine;
      runningSince = time;
      crewFrom=time;
      crewSize=correctedCrew.get(event.eventId)??(validCrew(event.crewSize)?event.crewSize:null);
      if(!excluded)lastCrewSize=crewSize;
    } else if(event.type==='crew_change') {
      closeCrew(time);
      crewFrom=time;
      crewSize=correctedCrew.get(event.eventId)??event.crewSize;
      if(!excluded)lastCrewSize=crewSize;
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
  if (finishEvent && (elapsedMs === null || elapsedMs !== activeMs + pausedMs + closedMs + excludedMs)) invalidTimeline = true;
  const timing = {
    excludedMs,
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
  const staffing={current:status==='running'?crewSize:null,last:lastCrewSize,
    personMs:invalidTimeline?null:personMs,untrackedMs:invalidTimeline?null:untrackedMs};
  return {job, status, estimatePct, version: events.length, quantity, activeMs:timing.activeMs, runningSince, timing, staffing, pause, shortClose,timeout,
    ...(lastValidLine?{productionLine:lastValidLine}:{}),
    rework:activeRework,reworkReport,events,...(job.source?{dispatch,handoff,finishEventId:finishEvent?.eventId??null}:{})};
}

function reject(status, message) {
  throw Object.assign(new Error(message), {status});
}

export function openLedger(events, append, job) {
  function accept(command, now = Date.now(), actorRole, actorAccess=null, automaticDispatch=false) {
    if (!command || command.workUnitId !== job.workUnitId) reject(404, '找不到這筆組立工單。');
    const {requestId, expectedVersion, type, occurredAt, quantityDelta: inputDelta,
      correctsEventId, correctedQuantity,reopensEventId,reworkQuantity,reworkEventId,finishEventId,actualEndAt,crewSize,quantityDeferred} = command;
    const reason = typeof command.reason === 'string' ? command.reason.trim() : '';
    const pauseReason = command.pauseReason ?? null;
    const pauseNote = typeof command.pauseNote === 'string' ? command.pauseNote.trim() : '';
    const workNote=typeof command.workNote==='string'?command.workNote.trim():'';
    const whole=type==='void_session',fixCrew=type==='correct_crew';
    const voiding=type==='void_time'||whole,pct=command.estimatePct;
    if(fixCrew){
      if(!['manager','vic'].includes(actorRole)||actorAccess)reject(403,'請由廠長或 Vic 更正人數。');
      if(!reason||reason.length>160||!validCrew(command.correctedCrew)||inputDelta!==0)reject(400,'請填正確人數和更正原因。');
    }
    if(voiding&&(!['manager','vic'].includes(actorRole)||actorAccess))reject(403,'僅限廠長或 Vic 作廢指定工時。');
    if(voiding&&(!reason||reason.length>160||inputDelta!==0||typeof command.startId!=='string'))reject(400,'請指定開工紀錄並填 160 字以內的作廢原因。');
    if((pct!==undefined&&(!['report','end_session','confirm_timeout','estimate'].includes(type)||
       !Number.isInteger(pct)||pct<0||pct>100))||(type==='estimate'&&(pct===undefined||inputDelta!==0))){
      reject(400,'請填本批累計估計進度 0 到 100 的整數，估計進度不增加件數。');
    }
    const correction = type === 'correct';
    const partialClose = type === 'short_close';
    const reopen = type === 'reopen';
    const openRework=type==='rework_open',finishRework=type==='rework_done';
    const serverTransition=(actorRole==='workstation-clock'&&type==='timeout')||(actorRole==='workstation-source'&&type==='pause');
    if (!serverTransition&&(!workstationRoles.includes(actorRole)||actorRole==='production')&&
      !((actorRole==='production'||(actorRole==='floor'&&actorAccess))&&
      (floorActions.includes(type)||(automaticDispatch&&type==='dispatch')))) {
      reject(403, '目前角色不得執行這項生產操作。');
    }
    let quantityDelta = inputDelta;
    if (typeof requestId !== 'string' || !workstationId.test(requestId) ||
        !Number.isSafeInteger(expectedVersion) || !Number.isSafeInteger(quantityDelta) ||
        typeof occurredAt !== 'string' || !Number.isFinite(Date.parse(occurredAt))) {
      reject(400, '操作資料不完整。請重新讀取工單後再操作。');
    }
    if(workNote.length>240||(workNote&&!['start','report','end_session','estimate'].includes(type)))reject(400,'生產內容最多 240 字，可填於開工或回報進度。');
    const countsCrew=['start','resume','crew_change'].includes(type);
    const opening=type==='start'||type==='resume';
    const line=command.productionLine;
    if(line!==undefined&&(!opening||!['line1','line2','line3'].includes(line)))reject(400,'請在開工或續做時選擇產線一、二或三。');
    const sessionEnd=['end_session','confirm_timeout'].includes(type);
    if((crewSize!==undefined&&(!countsCrew||!validCrew(crewSize)))||(type==='crew_change'&&!validCrew(crewSize))){
      reject(400,'請填 1 至 999 人的整數。');
    }
    if(quantityDeferred!==undefined&&(!sessionEnd||quantityDeferred!==true||inputDelta!==0)){
      reject(400,'件數待補登時請將本次完成件數留空。');
    }
    const prior = events.find(event => event.requestId === requestId);
    if (prior) {
      const sameDetails = whole ? prior.removedQuantity===command.removedQuantity :
        fixCrew ? prior.crewEventId===command.crewEventId&&prior.correctedCrew===command.correctedCrew&&prior.reason===reason : correction
        ? inputDelta === 0 && prior.correctsEventId === correctsEventId &&
          prior.correctedQuantity === correctedQuantity && prior.reason === reason
        : prior.quantityDelta === inputDelta && (type!=='confirm_timeout'||prior.actualEndAt===actualEndAt) && (!(partialClose||reopen)||prior.reason===reason) &&
          (!reopen||prior.reopensEventId===reopensEventId) &&
          (type!=='handoff'||(prior.finishEventId===finishEventId&&prior.reason===reason)) &&
          (!openRework||(prior.reworkQuantity===reworkQuantity&&prior.reason===reason)) &&
          (!finishRework||(prior.reworkQuantity===reworkQuantity&&prior.reworkEventId===reworkEventId)) && (type!=='pause' ||
          ((prior.pauseReason??null)===pauseReason&&(prior.pauseNote??'')===pauseNote));
      if (prior.expectedVersion !== expectedVersion || prior.type !== type ||
          (opening&&prior.productionLine!==line) ||
          prior.actor !== actorRole || (prior.actorAccess?.id??null)!==(actorAccess?.id??null) ||
          prior.occurredAt !== occurredAt || (prior.workNote||'')!==workNote ||
          prior.estimatePct!==pct||(voiding&&(prior.startId!==command.startId||prior.reason!==reason))||
          prior.crewSize!==crewSize||prior.quantityDeferred!==quantityDeferred||!sameDetails) {
        reject(409, '送出編號已用於另一筆內容。請重新讀取工單。');
      }
      return {event: prior, duplicate: true};
    }
    const state = project(events,job);
    if (state.timing.state === 'invalid') reject(409, '工時紀錄順序異常，請先由主管核對原始事件。');
    if (expectedVersion !== state.version) reject(409, '工單已由另一個畫面更新。請核對最新狀態後再操作。');
    if(state.status==='paused'&&['report','estimate'].includes(type)&&
       timeVoids(events).has(events.findLast(e=>['start','resume'].includes(e.type))?.eventId)){
      reject(409,'上次作業時間已作廢，請先開始新的作業再回報。');
    }
    const next = nextStatus(job,state.status,type,sessionEnd&&state.quantity+inputDelta===job.quantity&&!state.rework);
    if (!next) {
      reject(409, '目前狀態無法執行這個動作。');
    }
    const previous = events.at(-1);
    const time = Date.parse(occurredAt);
    if (time > now + 60_000 || (previous && time < Date.parse(previous.occurredAt))) {
      reject(400, '裝置時間早於前一筆操作或明顯超前。請核對裝置時間。');
    }
    let details = {};
    if(fixCrew||whole){
      const start=events.findLastIndex(e=>['start','resume'].includes(e.type));
      const run=events.slice(start);
      const ids=new Set(run.map(e=>e.eventId));
      const allowedRunEvent=e=>['start','resume','crew_change','pause','end_session','estimate','report','correct','correct_crew'].includes(e.type)||
        (whole&&e.type==='void_time'&&e.startId===run[0].eventId);
      if(start<0||state.rework||state.reworkReport.registered||
        run.some(e=>!allowedRunEvent(e)||(e.type==='correct'&&!ids.has(e.correctsEventId)))){
        reject(409,'限最近一次未整段作廢、無返工或跨段更正的報工。請核對原回執。');
      }
      if(fixCrew){
        const target=run.find(e=>e.eventId===command.crewEventId&&['start','resume','crew_change'].includes(e.type));
        if(!target)reject(409,'請選擇本次作業的人數紀錄。');
        const oldCrew=run.findLast(e=>e.crewEventId===target.eventId)?.correctedCrew??target.crewSize;
        if(oldCrew===command.correctedCrew)reject(400,'人數未變更。');
        details={crewEventId:target.eventId,oldCrew,correctedCrew:command.correctedCrew,reason};
      }else{
        const removedQuantity=run.reduce((n,e)=>n+e.quantityDelta,0);
        if(command.startId!==run[0].eventId||command.removedQuantity!==removedQuantity||removedQuantity<0||removedQuantity>state.quantity)
          reject(409,'報工時段或件數已變動，請重新核對。');
        details={reversedIds:[...ids],removedQuantity};
      }
    }
    if(voiding){
      const start=events.find(e=>e.eventId===command.startId&&['start','resume'].includes(e.type));
      const segment=state.timing.segments.find(seg=>seg.kind==='work'&&seg.startEventId===command.startId);
      const current=state.status==='running'&&events.findLast(e=>['start','resume'].includes(e.type))===start;
      if(!start||state.rework||(!current&&(!segment||(segment.voided&&!whole)||state.status!=='paused'))||
         (current&&now-state.runningSince>=sessionLimitMs)){
        reject(409,'時段已異動、作廢或待核對，請先確認本批狀態。');
      }
      details={...details,startId:start.eventId,voidFrom:start.occurredAt,voidTo:segment?.endAt||occurredAt,reason};
    }
    if(type==='timeout'){
      if(actorRole!=='workstation-clock')reject(403,'超時停表由伺服器處理。');
      details={cutoffAt:new Date(state.runningSince+sessionLimitMs).toISOString()};
    }
    if(sessionEnd){
      if(inputDelta<0||state.quantity+inputDelta>job.quantity||state.rework&&inputDelta>0){
        reject(400,'請核對本次完成數量、剩餘件數及返工紀錄。');
      }
      if(type==='confirm_timeout'){
        const end=Date.parse(actualEndAt);
        const lastWorkEvent=events.at(-2);
        if(!Number.isFinite(end)||end<Date.parse(state.timeout?.startedAt)||end<Date.parse(lastWorkEvent?.occurredAt)||end>now){
          reject(400,'實際結束時間須在本次開始及最後回報之後，且不得晚於現在。');
        }
        details={actualEndAt};
      }
    }
    if (type === 'pause') {
      if ((pauseReason!==null&&(typeof pauseReason!=='string'||!Object.hasOwn(pauseReasons,pauseReason))) ||
          pauseNote.length>160 || (!pauseReason&&pauseNote) ||
          (pauseReason==='other'&&!pauseNote)) reject(400, '請選有效暫停原因。選「其他」時須填說明，最多 160 字。');
      details = {pauseReason,pauseNote};
    }
    if (correction) {
      const target = events.find(event => event.eventId === correctsEventId &&
        (event.type==='report'||(event.type==='end_session'&&event.quantityDelta>0&&['manager','vic'].includes(actorRole))));
      if(reversedEvents(events).has(correctsEventId))reject(409,'此報工已整段作廢，不能再次更正。');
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
    } else if (!sessionEnd&&quantityDelta !== 0) reject(400, '請使用「回報數量」登記件數。');
    if (type === 'finish' && state.quantity !== job.quantity) {
      reject(400, '請先回報剩餘數量，再登記完工。');
    }
    if (type === 'dispatch') {
      if (!job.source?.productionOrderId&&(job.source?.pickingStatus!=='issued'||!job.source.pickingId)) {
        reject(409,'本批領料尚未確認。請由倉管核對領料後再派工。');
      }
      details={...(job.source.productionOrderId?{productionOrderId:job.source.productionOrderId}:{pickingId:job.source.pickingId}),
        ...(automaticDispatch?{automatic:true}:{})};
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

    if(whole)quantityDelta=-details.removedQuantity;
    const recordedLine=opening?line:state.productionLine;
    const event = {
      ...(recordedLine?{productionLine:recordedLine}:{}),
      eventId: job.workUnitId + ':' + (state.version + 1), requestId, expectedVersion, schemaVersion: 1,
      organizationId: job.organizationId, orderId: job.orderId, lineId: job.lineId,
      workUnitId: job.workUnitId, stationId: job.stationId, actor:actorRole,
      ...(actorAccess?{actorAccess:{id:actorAccess.id,label:actorAccess.label}}:{}),
      sourceRef: job.orderId + '/' + job.lineId, type, occurredAt,
      receivedAt: new Date(now).toISOString(), quantityDelta,
      from: state.status, to: next,
      ...details,...(pct===undefined?{}:{estimatePct:pct}),...(workNote?{workNote}:{}),...(crewSize===undefined?{}:{crewSize}),
      ...(quantityDeferred?{quantityDeferred:true}:{}),
    };
    append(event);
    events.push(event);
    return {event, duplicate: false};
  }
  return {accept, state: () => project(events,job)};
}

function readEvents(sql, id) {
  return [...sql.exec('SELECT body FROM floor_events WHERE batch_id=? ORDER BY sequence', id)]
    .map(row=>JSON.parse(row.body));
}

function productionClockTable(sql){
  sql.exec('CREATE TABLE IF NOT EXISTS floor_clock_deadlines (batch_id TEXT PRIMARY KEY, deadline INTEGER NOT NULL)');
}

function syncProductionClock(sql,batch){
  productionClockTable(sql);
  if(batch.status==='running'&&Number.isFinite(batch.runningSince)){
    sql.exec('INSERT INTO floor_clock_deadlines (batch_id,deadline) VALUES (?,?) ON CONFLICT(batch_id) DO UPDATE SET deadline=excluded.deadline',
      batch.job.workUnitId,batch.runningSince+sessionLimitMs);
  }else sql.exec('DELETE FROM floor_clock_deadlines WHERE batch_id=?',batch.job.workUnitId);
}

export async function runWorkstationClocks(storage,now=Date.now()){
  const next=storage.transactionSync(()=>{
    const {sql}=storage;
    productionClockTable(sql);
    const due=[...sql.exec('SELECT batch_id,deadline FROM floor_clock_deadlines WHERE deadline<=? ORDER BY deadline LIMIT 100',now)];
    for(const {batch_id,deadline} of due){
      const row=[...sql.exec('SELECT job FROM floor_batches WHERE id=?',batch_id)][0];
      if(row){
        const job=JSON.parse(row.job),events=readEvents(sql,batch_id);
        const ledger=openLedger(events,event=>sql.exec('INSERT INTO floor_events (batch_id,sequence,body) VALUES (?,?,?)',
          batch_id,event.expectedVersion+1,JSON.stringify(event)),job);
        const state=ledger.state();
        if(state.status==='running'&&state.runningSince+sessionLimitMs===deadline){
          ledger.accept({type:'timeout',workUnitId:batch_id,requestId:crypto.randomUUID(),expectedVersion:state.version,
            occurredAt:new Date(Math.max(deadline,Date.parse(events.at(-1).occurredAt))).toISOString(),quantityDelta:0},now,'workstation-clock');
          const batches=[...sql.exec('SELECT id,job FROM floor_batches WHERE order_id=?',job.orderId)]
            .map(item=>project(readEvents(sql,item.id),JSON.parse(item.job)));
          sql.exec('INSERT INTO floor_totals (order_id,body) VALUES (?,?) ON CONFLICT(order_id) DO UPDATE SET body=excluded.body',
            job.orderId,JSON.stringify(projectTotals(batches)));
        }
      }
      sql.exec('DELETE FROM floor_clock_deadlines WHERE batch_id=?',batch_id);
    }
    return [...sql.exec('SELECT deadline FROM floor_clock_deadlines ORDER BY deadline LIMIT 1')][0]?.deadline;
  });
  if(next!==undefined&&storage.setAlarm)await storage.setAlarm(Math.max(now,next));
}

function registerExistingOrderClocks(storage,id){
  if(!id)return;
  storage.transactionSync(()=>{
    const {sql}=storage;
    if(![...sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='floor_batches'")].length)return;
    productionClockTable(sql);
    const rows=sql.exec('SELECT b.id,b.job FROM floor_batches b LEFT JOIN floor_clock_deadlines d ON d.batch_id=b.id WHERE b.order_id=? AND d.batch_id IS NULL',id);
    for(const row of [...rows]){
      const batch=project(readEvents(sql,row.id),JSON.parse(row.job));
      if(batch.status==='running')syncProductionClock(sql,batch);
    }
  });
}

function activityAt(events,job,cutoff){
  const included=events.filter((event,index)=>{
    if(event.type==='confirm_timeout')return Date.parse(event.actualEndAt)<=cutoff;
    if(event.type==='timeout'&&events[index+1]?.type==='confirm_timeout'){
      return Date.parse(events[index+1].actualEndAt)<=cutoff;
    }
    return Date.parse(event.occurredAt)<=cutoff;
  });
  // Exclude the same interval on both sides of a day or shift boundary.
  const voided=timeVoids(events);
  const view=project(included,job,voided);
  const amount=productionAmounts(events);
  view.quantity=included.reduce((n,e)=>n+amount(e),job.openingQuantity??0);
  const excluded=voided.has(included.findLast(e=>['start','resume'].includes(e.type))?.eventId);
  const {activeMs,pausedMs}=view.timing;
  return {status:view.status,quantity:view.quantity,activeMs:activeMs===null?null:activeMs+(view.runningSince!==null&&!excluded?Math.min(sessionLimitMs,cutoff-view.runningSince):0),
    pausedMs:pausedMs===null?null:pausedMs+(view.pause?cutoff-Date.parse(view.pause.startedAt):0)};
}

// Same effective clock as activityAt. Never turn a progress estimate into output.
function batchMetrics(state,now){
  const elapsed=state.runningSince===null?0:now-state.runningSince;
  const review=state.status==='review'||state.timing.state==='invalid'||elapsed<0||elapsed>=sessionLimitMs;
  return {crew:review?null:state.staffing.current,lastCrew:state.staffing.last,
    activeMs:review?null:state.activeMs+elapsed,estimatePct:state.estimatePct,
    quantity:state.quantity,batch:state.job.batch,status:review?'review':state.status};
}

function planningTables(sql){
  sql.exec('CREATE TABLE IF NOT EXISTS floor_daily_plans (order_id TEXT NOT NULL, day TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(order_id,day))');
  sql.exec('CREATE INDEX IF NOT EXISTS floor_daily_plans_day ON floor_daily_plans(day)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_order_links (customer_id TEXT PRIMARY KEY, assembly_id TEXT NOT NULL UNIQUE, body TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_planning_receipts (request_id TEXT PRIMARY KEY, body TEXT NOT NULL)');
}

function planningLink(sql,id){
  const row=[...sql.exec('SELECT body FROM floor_order_links WHERE customer_id=?',id)][0];
  return row?JSON.parse(row.body):null;
}

function hasNativeCustomerWork(sql,id,rows){
  return rows.length>0||[...sql.exec('SELECT order_id FROM floor_daily_plans WHERE order_id=? LIMIT 1',id)].length>0;
}

function measureProduction(period,now,batches,plan){
  let quantity=0,activeMs=0,pausedMs=0;
  const total={quantity:0,activeMs:0,pausedMs:0};
  for(const {job,events} of batches){
    const before=activityAt(events,job,period.periods.am.from-1),current=activityAt(events,job,now);
    quantity+=current.quantity-before.quantity;
    activeMs=activeMs===null||current.activeMs===null||before.activeMs===null?null:activeMs+current.activeMs-before.activeMs;
    pausedMs=pausedMs===null||current.pausedMs===null||before.pausedMs===null?null:pausedMs+current.pausedMs-before.pausedMs;
    total.quantity+=current.quantity;
    total.activeMs=total.activeMs===null||current.activeMs===null?null:total.activeMs+current.activeMs;
    total.pausedMs=total.pausedMs===null||current.pausedMs===null?null:total.pausedMs+current.pausedMs;
  }
  return {daily:{day:period.day,target:plan?.target??null,plan,quantity,activeMs,pausedMs},total};
}


function productionActivity(sql,id,period,now,rows){
  const entry=[...sql.exec('SELECT body FROM floor_daily_plans WHERE order_id=? AND day=?',id,period.day)][0];
  const batches=rows.map(row=>({job:JSON.parse(row.job),events:readEvents(sql,row.id)}));
  return measureProduction(period,now,batches,entry?JSON.parse(entry.body):null);
}

function recentProduction(sql,id,rows,now,manual=false){
  const settings=reportSettings(sql);
  const today=reportPeriods(settings,now);
  const dayMs=24*60*60*1000;
  const periods=Array.from({length:7},(_,offset)=>reportPeriods(settings,today.periods.am.from-offset*dayMs));
  const firstDay=periods.at(-1).day;
  if(manual){
    const events=[...sql.exec('SELECT body,at FROM floor_order_work_events WHERE order_id=? ORDER BY at,rowid',id)]
      .flatMap(row=>{
        const event=JSON.parse(row.body);
        return event.type==='record-order-progress'?[{at:row.at,quantity:event.quantity}]:[];
      });
    const days=periods.map(period=>{
      const {from}=period.periods.am;
      const end=Math.min(now,period.periods.pm.to-1);
      const previous=events.findLast(event=>event.at<from)?.quantity??0;
      const current=events.findLast(event=>event.at<=end)?.quantity??0;
      return {day:period.day,quantity:current-previous,target:null,hasRecords:events.some(event=>event.at>=from&&event.at<=end)};
    });
    return {source:'order-progress',days};
  }
  const plans=new Map([...sql.exec('SELECT day,body FROM floor_daily_plans WHERE order_id=? AND day>=? AND day<=?',id,firstDay,today.day)]
    .map(row=>[row.day,JSON.parse(row.body)]));
  const batches=rows.map(row=>({job:JSON.parse(row.job),events:readEvents(sql,row.id)}));
  const receipts=new Map();
  for(const row of rows){
    for(const record of sql.exec('SELECT day,slot FROM floor_checkpoints WHERE batch_id=? AND day>=? AND day<=?',row.id,firstDay,today.day)){
      if(!receipts.has(record.day))receipts.set(record.day,{am:0,pm:0});
      receipts.get(record.day)[record.slot]++;
    }
  }
  const days=periods.map(period=>{
    const until=Math.min(now,period.periods.pm.to-1);
    const {daily:{plan,...daily}}=measureProduction(period,until,batches,plans.get(period.day));
    const checkpoints=receipts.get(period.day)||{am:0,pm:0};
    const hasRecords=!!plan||daily.quantity!==0||daily.activeMs>0||daily.pausedMs>0||
      checkpoints.am>0||checkpoints.pm>0||batches.some(batch=>batch.events.some(event=>{
        const at=Date.parse(event.occurredAt);
        return at>=period.periods.am.from&&at<=until;
      }));
    return {...daily,checkpoints,hasRecords};
  });
  return {source:'batch-work',days};
}

function dailyProduction(sql,id,period,now,rows){
  return productionActivity(sql,id,period,now,rows).daily;
}

function reportingCounts(sql,batches,period,now,confirmedSlots,includePending=true,batchInfo=new Map()){
  const counts={am:{due:0,confirmed:0},pm:{due:0,confirmed:0}};
  for(const row of batches){
    const confirmed=confirmedSlots(row.id);
    for(const [slot,window] of Object.entries(period.periods)){
      if(confirmed.has(slot)){
        counts[slot].due++;
        counts[slot].confirmed++;
        continue;
      }
      if(!includePending||!checkpointWindowAllowsBatch(row,window,now))continue;
      if(!batchInfo.has(row.id))batchInfo.set(row.id,{events:readEvents(sql,row.id),job:JSON.parse(row.job)});
      const {events,job}=batchInfo.get(row.id);
      if(!checkpointBatchFinishedBeforePeriod(events,window,Math.min(now,window.to-1),
        (items,cutoff)=>activityAt(items,job,cutoff)))counts[slot].due++;
    }
  }
  return counts;
}

function storedReportSlots(sql,id,day){
  return new Set([...sql.exec('SELECT slot FROM floor_checkpoints WHERE batch_id=? AND day=?',id,day)].map(row=>row.slot));
}

function productionShiftReports(sql,batches,period,now,confirmedSlots,includePending=true,batchInfo){
  const counts=reportingCounts(sql,batches,period,now,confirmedSlots,includePending,batchInfo);
  return Object.fromEntries(Object.entries(period.periods).map(([slot,window])=>{
    const {due:required,confirmed}=counts[slot];
    let state='not-required';
    if(required)state=required===confirmed?'reported':now>window.due?'overdue':'pending';
    else if(includePending&&now<window.from&&batches.length)state='upcoming';
    return [slot,{state,required,confirmed,dueAt:new Date(window.due).toISOString()}];
  }));
}

function batchCheckpointOptions(sql,row,batch,checkpoints,periods,now){
  const batchInfo=new Map([[row.id,{events:batch.events,job:batch.job}]]);
  return periods.flatMap(period=>{
    const confirmed=new Set(checkpoints.filter(receipt=>receipt.day===period.day).map(receipt=>receipt.slot));
    const shifts=productionShiftReports(sql,[row],period,now,()=>confirmed,true,batchInfo);
    const slots=Object.keys(shifts).filter(slot=>['pending','overdue'].includes(shifts[slot].state));
    return slots.length?[{day:period.day,slots}]:[];
  });
}

function saveOrderPlanning(sql,{source,command,actorRole,linkedOrder,erpPlanning},period,now,rows){
  if(!erpPlanning||!workstationRoles.includes(actorRole))reject(403,'請從 ERP 訂單安排生產。');
  const linking=command.type==='link-assembly';
  let assignment;
  if(command.assignment!==undefined){
    if(linking||!['vic','manager','production'].includes(actorRole))reject(403,'請由廠長、生管或 Vic 安排人力。');
    if(command.assignment===null)assignment=null;
    else{
      const {rank,line,crew,lead}=command.assignment;
      if(!Number.isSafeInteger(rank)||rank<1||rank>999||!validCrew(crew)||!['line1','line2','line3'].includes(line)||
        typeof lead!=='string'||!lead.trim()||lead.length>40||/[\r\n]/.test(lead))reject(400,'請填順位、產線、負責人及預計人數，數字限 1 到 999。');
      assignment={rank,line,crew,lead:lead.trim()};
    }
  }
  const fingerprint=JSON.stringify([source.id,actorRole,command.type,command.day,command.target,command.materialsReady,command.assemblyId,command.planVersion,...(assignment===undefined?[]:[assignment])]);
  const receipt=[...sql.exec('SELECT body FROM floor_planning_receipts WHERE request_id=?',command.requestId)][0];
  if(receipt){
    if(JSON.parse(receipt.body).fingerprint!==fingerprint)reject(409,'此送出編號已用於其他工作安排。');
    return true;
  }
  if(!['待排程','生產中'].includes(source.erpStatus)||!source.productId||!Number.isSafeInteger(source.planned)||source.planned<=0){
    reject(409,'請先核對原訂單狀態、料件與數量。');
  }
  if(source.customerProduction&&orderWorkRow(sql,source.id)?.progress)reject(409,'此單已有工作站進展回報，請沿用原工作站紀錄。');
  const link=planningLink(sql,source.id);
  if(link)reject(409,'此訂單已連結組立單，請從該組立單安排與回報。');
  if(linking){
    if(!source.customerProduction||!linkedOrder||linkedOrder.kind!=='assembly'||linkedOrder.id!==command.assemblyId||
      !['待排程','生產中','待檢驗','待出貨'].includes(linkedOrder.erpStatus)||linkedOrder.productId!==source.productId||linkedOrder.planned!==source.planned){
      reject(409,'只可連結尚未結案、料件及數量相同的原組立單。');
    }
    if(rows.length||[...sql.exec('SELECT order_id FROM floor_daily_plans WHERE order_id=? LIMIT 1',source.id)].length){
      reject(409,'此訂單已有獨立工作安排或報工，請先由主管核對。');
    }
    if([...sql.exec('SELECT customer_id FROM floor_order_links WHERE assembly_id=?',linkedOrder.id)].length){
      reject(409,'此組立單已綁定其他客戶訂單。');
    }
    sql.exec('INSERT INTO floor_order_links (customer_id,assembly_id,body) VALUES (?,?,?)',source.id,linkedOrder.id,
      JSON.stringify({id:linkedOrder.id,number:linkedOrder.number,createdAt:new Date(now).toISOString(),actorRole}));
  }else{
    if(command.day!==period.day)reject(409,'日期已變更，請重新讀取今日工作。');
    const daily=dailyProduction(sql,source.id,period,now,rows);
    if((daily.plan?.version??0)!==command.planVersion)reject(409,'今日目標已更新，請重新讀取。');
    const completed=rows.reduce((sum,row)=>sum+activityAt(readEvents(sql,row.id),JSON.parse(row.job),now).quantity,0);
    const cap=Math.max(0,daily.quantity)+Math.max(0,source.planned-completed);
    if(!Number.isSafeInteger(command.target)||command.target<Math.max(1,daily.quantity)||command.target>cap){
      reject(400,'今日目標須為正整數，並介於今日已完成量與今日可完成上限之間。');
    }
    if(source.customerProduction&&command.materialsReady!==true)reject(400,'請確認這張原單需要現場作業，且物料已備妥。');
    sql.exec('INSERT INTO floor_daily_plans (order_id,day,body) VALUES (?,?,?) ON CONFLICT(order_id,day) DO UPDATE SET body=excluded.body',
      source.id,period.day,JSON.stringify({...(assignment===undefined?(daily.plan?.assignment?{assignment:daily.plan.assignment}:{}):{assignment}),target:command.target,version:(daily.plan?.version??0)+1,productId:source.productId,
        orderQuantity:source.planned,materialsReady:source.customerProduction?true:null,updatedAt:new Date(now).toISOString(),actorRole}));
  }
  sql.exec('INSERT INTO floor_planning_receipts (request_id,body) VALUES (?,?)',command.requestId,JSON.stringify({fingerprint}));
  return false;
}

function batchState(sql,row,source,now) {
  const job=JSON.parse(row.job);
  const state=openLedger(readEvents(sql,row.id),null,job).state();
  const rates=[...sql.exec('SELECT ms_per_unit FROM floor_samples WHERE product_id=? AND station_id=? AND submitted_at>=? ORDER BY submitted_at DESC LIMIT 100',
    job.productId,job.stationId,now-180*86400000)].map(r=>r.ms_per_unit).sort((a,b)=>a-b);
  const middle=Math.floor(rates.length/2);
  const rate=rates.length%2?rates[middle]:(rates[middle-1]+rates[middle])/2;
  const remaining=job.quantity-state.quantity;
  const current=source?.pickingId===job.source.pickingId&&source?.productId===job.productId&&source?.planned===job.orderQuantity;
  const workMs=rates.length>=5&&remaining>0&&!state.rework?Math.ceil(rate*remaining):null;
  const window=job.window;
  const projected=workMs&&window&&Math.max(now,window.from)+workMs;
  const finishAt=projected&&projected<=window.to&&current&&source.writable&&state.status==='running'&&
    ['pending','complete'].includes(state.timing.state)&&!state.timing.delayedEvents.length?new Date(projected).toISOString():null;
  return {...state,sourceMatches:current,estimate:{sampleCount:rates.length,remaining,workMs,finishAt}};
}

function staffingProfile(sql,productId,now) {
  const rates=[...sql.exec('SELECT person_ms_per_unit FROM floor_labor_samples WHERE product_id=? AND station_id=? AND submitted_at>=? ORDER BY submitted_at DESC LIMIT 100',
    productId,'assembly',now-180*86400000)].map(row=>row.person_ms_per_unit).sort((a,b)=>a-b);
  const index=Math.floor(rates.length/2);
  const observed=rates.length
    ? (rates.length%2?rates[index]:(rates[index-1]+rates[index])/2)/minuteMs
    : null;
  const saved=[...sql.exec('SELECT body FROM floor_staffing_baselines WHERE product_id=?',productId)][0];
  return {observed,sampleCount:rates.length,baseline:saved?JSON.parse(saved.body):null};
}

function staffingOrder(sql,source,now) {
  if(!workstationId.test(source.productId||'')||!Number.isSafeInteger(source.planned)||source.planned<1||
    !['待領料','待排程','生產中'].includes(source.erpStatus))return null;
  const link=planningLink(sql,source.id);
  const orderId=link?.id||source.id;
  const totals=[...sql.exec('SELECT body FROM floor_totals WHERE order_id=?',orderId)][0];
  const finished=totals?JSON.parse(totals.body).quantity:(orderWorkRow(sql,orderId)?.progress?.quantity??0);
  const remaining=Math.max(0,source.planned-finished);
  return {remaining,linked:!!link,...staffingProfile(sql,source.productId,now)};
}

function staffingForecast(profile,source,command,now) {
  const {crewSize,windows,postMinutes,scenarioRate}=command;
  if(!validCrew(crewSize)||!Array.isArray(windows)||windows.length>14||
    !Number.isSafeInteger(postMinutes)||postMinutes<0||postMinutes>10080||
    (scenarioRate!==null&&(!Number.isFinite(scenarioRate)||scenarioRate<=0||scenarioRate>10080))){
    reject(400,'請核對預計人數、每件人分鐘、可用時段及品檢／包裝時間。');
  }
  const slots=windows.map(window=>({from:Date.parse(window?.from),to:Date.parse(window?.to)})).sort((a,b)=>a.from-b.from);
  if(slots.some((slot,index)=>!Number.isFinite(slot.from)||!Number.isFinite(slot.to)||
    slot.to<=slot.from||slot.to-slot.from>16*60*minuteMs||(index>0&&slot.from<slots[index-1].to))){
    reject(400,'組裝時段須互不重疊，結束晚於開始，每段最多 16 小時。');
  }
  const rate=scenarioRate??profile.baseline?.personMinutes??profile.observed;
  const rateSource=scenarioRate!==null?'scenario':profile.baseline?'baseline':'observed';
  if(rate===null||profile.remaining===0)return {remaining:profile.remaining,rate:null};
  const workMinutes=Math.ceil(profile.remaining*rate/crewSize);
  if(!Number.isSafeInteger(workMinutes*minuteMs))reject(400,'訂單數量或試算基準超出可計算範圍。');
  let needed=workMinutes*minuteMs, finish=null;
  const due=source.due||null;
  const dueDateOnly=/^\d{4}-\d{2}-\d{2}$/.test(due||'');
  const dueAt=Date.parse(dueDateOnly?due+'T23:59:59.999+08:00':due);
  for(const slot of slots){
    const from=Math.max(slot.from,now), available=Math.max(0,slot.to-from);
    if(available>=needed){finish=from+needed;needed=0;break;}
    needed-=available;
  }
  const delivery=finish===null?null:finish+postMinutes*minuteMs;
  const availableByDue=Number.isFinite(dueAt)
    ? slots.reduce((total,slot)=>total+Math.max(0,Math.min(slot.to,dueAt-postMinutes*minuteMs)-Math.max(now,slot.from)),0)
    : null;
  return {remaining:profile.remaining,rate,rateSource,workMinutes,missingMinutes:Math.ceil(needed/minuteMs),due,dueDateOnly,
    insufficientByDue:availableByDue===null?null:availableByDue<workMinutes*minuteMs,
    finishAt:finish===null?null:new Date(finish).toISOString(),
    deliveryAt:delivery===null?null:new Date(delivery).toISOString(),
    late:delivery===null||!Number.isFinite(dueAt)?null:delivery>dueAt};
}

function staffingRequest(sql,source,command,actorRole,now) {
  if(!staffingRoles.includes(actorRole))reject(403,'只有 Vic、廠長與生管可以使用交期試算。');
  const profile=staffingOrder(sql,source,now);
  if(!profile)reject(409,'請核對原訂單的生產狀態、單一料號與數量。');
  if(command.type==='staffing-forecast')return {forecast:staffingForecast(profile,source,command,now)};
  if(!['vic','manager'].includes(actorRole))reject(403,'工時基準由 Vic 或廠長儲存。');
  if(profile.linked)reject(409,'請在實際生產的組立單調整工時基準。');
  const {requestId,expectedVersion,personMinutes}=command;
  const reason=typeof command.reason==='string'?command.reason.trim():'';
  if(!workstationId.test(requestId||'')||!Number.isSafeInteger(expectedVersion)||expectedVersion<0||
    !Number.isFinite(personMinutes)||personMinutes<=0||personMinutes>10080||!reason||reason.length>160){
    reject(400,'請填有效的每件人分鐘及調整原因（最多 160 字）。');
  }
  const signature=JSON.stringify({orderId:source.id,productId:source.productId,actorRole,expectedVersion,personMinutes,reason});
  const prior=[...sql.exec('SELECT signature FROM floor_staffing_baseline_events WHERE request_id=?',requestId)][0];
  if(prior){
    if(prior.signature!==signature)reject(409,'此送出編號已用於其他基準調整。');
    return {event:{requestId,eventId:requestId},staffing:profile,duplicate:true};
  }
  if((profile.baseline?.version??0)!==expectedVersion)reject(409,'工時基準已更新，請重新讀取後再調整。');
  const baseline={personMinutes,reason,version:expectedVersion+1,actorRole,updatedAt:new Date(now).toISOString()};
  sql.exec('INSERT INTO floor_staffing_baseline_events (request_id,signature,body) VALUES (?,?,?)',requestId,signature,JSON.stringify(baseline));
  sql.exec('INSERT INTO floor_staffing_baselines (product_id,body) VALUES (?,?) ON CONFLICT(product_id) DO UPDATE SET body=excluded.body',
    source.productId,JSON.stringify(baseline));
  return {event:{requestId,eventId:requestId},staffing:{...profile,baseline},duplicate:false};
}

function projectTotals(batches) {
  const allocated=batches.reduce((total,b)=>total+b.job.quantity,0);
  const quantity=batches.reduce((total,b)=>total+b.quantity,0);
  const handedOff=batches.reduce((total,b)=>total+(b.status==='handedOff'?b.quantity:0),0);
  const started=batches.some(b=>!['ready','unassigned'].includes(b.status));
  const timeReview=batches.filter(batch=>batch.status==='review').length;
  const activeLines=[...new Set(batches.filter(b=>b.status==='running'&&b.productionLine).map(b=>b.productionLine))].sort();
  return {allocated,quantity,handedOff,started,...(timeReview?{timeReview}:{}),...(activeLines.length?{activeLines}:{})};
}

function accessTable(sql) {
  sql.exec('CREATE TABLE IF NOT EXISTS floor_access (id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, creator TEXT NOT NULL, revoked_at INTEGER)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_invites (id TEXT PRIMARY KEY, digest TEXT UNIQUE NOT NULL, label TEXT NOT NULL, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, creator TEXT NOT NULL, activated_at INTEGER, revoked_at INTEGER)');
}

function accessGrant(sql,digest,now) {
  const row=[...sql.exec('SELECT id,label,expires_at FROM floor_access WHERE digest=? AND expires_at>? AND revoked_at IS NULL',digest,now)][0];
  if(!row)reject(401,'裝置登入已到期或停用，請開啟生管提供的新啟用連結。');
  return row;
}

function activateAccess(sql,{actorRole,inviteDigest,deviceDigest},now) {
  if(actorRole!=='floor-invite')reject(403,'請使用裝置啟用連結。');
  const digestPattern=/^[0-9a-f]{64}$/;
  if(!digestPattern.test(inviteDigest||'')||!digestPattern.test(deviceDigest||'')||inviteDigest===deviceDigest){
    reject(400,'啟用連結格式不正確，請重新開啟生管提供的完整連結。');
  }
  const invite=[...sql.exec('SELECT * FROM floor_invites WHERE digest=? AND expires_at>? AND revoked_at IS NULL',inviteDigest,now)][0];
  if(!invite)reject(401,'啟用連結已失效，請向生管取得新連結。');
  if(invite.activated_at!==null){
    const grant=[...sql.exec('SELECT id,label,expires_at FROM floor_access WHERE id=? AND digest=? AND expires_at>? AND revoked_at IS NULL',
      invite.id,deviceDigest,now)][0];
    if(!grant)reject(401,'此連結已使用，請向生管取得新連結。');
    return {grant};
  }
  const expiresAt=now+30*24*60*60*1000;
  sql.exec('INSERT INTO floor_access (id,digest,label,created_at,expires_at,creator) VALUES (?,?,?,?,?,?)',
    invite.id,deviceDigest,invite.label,now,expiresAt,invite.creator);
  sql.exec('UPDATE floor_invites SET activated_at=? WHERE id=?',now,invite.id);
  return {grant:{id:invite.id,label:invite.label,expires_at:expiresAt}};
}

function manageAccess(sql,payload,now) {
  const {kind,actorRole,id,digest,label}=payload;
  if(!['vic','manager'].includes(actorRole))reject(403,'此角色不可管理現場裝置。');
  if(kind==='access-list'){
    return {grants:[...sql.exec(`SELECT id,label,expires_at,created_at,creator,'active' AS state FROM floor_access WHERE expires_at>? AND revoked_at IS NULL
      UNION ALL SELECT id,label,expires_at,created_at,creator,'pending' AS state FROM floor_invites WHERE expires_at>? AND revoked_at IS NULL AND activated_at IS NULL
      ORDER BY created_at DESC`,now,now)]};
  }
  if(!workstationId.test(id||''))reject(400,'操作編號無效。');
  if(kind==='access-revoke'){
    sql.exec('UPDATE floor_invites SET revoked_at=? WHERE id=? AND revoked_at IS NULL',now,id);
    sql.exec('UPDATE floor_access SET revoked_at=? WHERE id=? AND revoked_at IS NULL',now,id);
    return {revoked:true};
  }
  if(kind!=='access-create'||!/^[0-9a-f]{64}$/.test(digest||'')||typeof label!=='string'||!label.trim()||label.length>48){
    reject(400,'請填寫現場人員名稱。');
  }
  if([...sql.exec('SELECT id FROM floor_access WHERE id=? UNION SELECT id FROM floor_invites WHERE id=?',id,id)].length){
    reject(409,'此啟用連結已建立，請查看裝置清單。');
  }
  const expiresAt=now+24*60*60*1000;
  sql.exec('INSERT INTO floor_invites (id,digest,label,created_at,expires_at,creator) VALUES (?,?,?,?,?,?)',
    id,digest,label.trim(),now,expiresAt,actorRole);
  return {grant:{id,label:label.trim(),expires_at:expiresAt}};
}

function orderWorkRow(sql,id){
  const row=[...sql.exec('SELECT body FROM floor_order_work WHERE order_id=?',id)][0];
  return row?JSON.parse(row.body):null;
}

function publicOrderWork(work){
  return work?{version:work.version,plan:work.plan?{startAt:work.plan.startAt,issueBy:work.plan.issueBy}:null,
    progress:work.progress}:null;
}

function changeOrderWork(sql,{source,command,actorRole},now,rows,linkedAssembly){
  if(!['production','manager','vic'].includes(actorRole))reject(403,'只有生管與主管可安排生產或更新訂單進展。');
  const {type,requestId,expectedVersion}=command;
  if(!orderWorkActions.includes(type)||!workstationId.test(requestId||'')||!Number.isSafeInteger(expectedVersion)||expectedVersion<0){
    reject(400,'缺少有效的原操作編號或版本。');
  }
  const body=JSON.stringify({type,expectedVersion,startAt:command.startAt??null,issueBy:command.issueBy??null,
    quantity:command.completedQuantity??null,note:command.workNote??null});
  const prior=[...sql.exec('SELECT order_id,actor,body FROM floor_order_work_events WHERE request_id=?',requestId)][0];
  const current=orderWorkRow(sql,source.id)||{version:0,plan:null,progress:null};
  if(prior){
    if(prior.order_id!==source.id||prior.actor!==actorRole||prior.body!==body)reject(409,'原送出編號已用於另一份作業。');
    return {event:{requestId,eventId:requestId},duplicate:true,orderWork:publicOrderWork(current)};
  }
  if(current.version!==expectedVersion)reject(409,'工單已由其他人更新，請重新讀取。');
  if(!['待排程','生產中'].includes(source.erpStatus))reject(409,'原訂單已離開生產階段。');
  if(type==='plan-order'){
    const startAt=Date.parse(command.startAt),issueBy=Date.parse(command.issueBy);
    if(!Number.isFinite(startAt)||!Number.isFinite(issueBy)||issueBy>startAt||startAt<=now||issueBy<now){
      reject(400,'請填尚未到期的開工和發料時間，發料須在開工前。');
    }
    const demand=source.planning?.items;
    if(!source.writable&&(!Array.isArray(demand)||!demand.length))reject(409,source.planning?.reason||'物料待核對。');
    if(!source.writable){
      const released=new Map(source.planning.releasedClaims||[]);
      const reserved=new Map();
      for(const row of sql.exec('SELECT order_id,body FROM floor_order_work')){
        if(row.order_id===source.id)continue;
        const work=JSON.parse(row.body);
        if(!work.plan||released.get(row.order_id)===work.version)continue;
        for(const item of work.plan.claims)reserved.set(item.id,(reserved.get(item.id)||0)+item.need);
      }
      for(const item of demand){
        if(!Number.isSafeInteger(item.need)||item.need<=0||!Number.isSafeInteger(item.stock)||
           item.stock-(reserved.get(item.id)||0)<item.need){
          reject(409,'可安排數量不足：'+item.sku+'。請核對庫存及已排程待發料需求。');
        }
      }
    }
    current.plan={startAt:new Date(startAt).toISOString(),issueBy:new Date(issueBy).toISOString(),
      claims:source.writable?[]:demand.map(({id,need})=>({id,need}))};
  }else if(type==='clear-order-plan'){
    if(!current.plan)reject(409,'此單沒有可取消的現場排程。');
    current.plan=null;
  }else{
    if(source.kind==='assembly'||source.linkedAssembly?.length||linkedAssembly)reject(409,'請在關聯組立單回報，原客戶單會帶入實績。');
    if(hasNativeCustomerWork(sql,source.id,rows))reject(409,'此單已使用 ERP 每日報工，請沿用原單的報工紀錄。');
    if(source.erpStatus!=='生產中'&&(!current.plan||!source.writable))reject(409,'須等正式發料後才可回報。');
    const quantity=command.completedQuantity,note=typeof command.workNote==='string'?command.workNote.trim():'';
    if(!Number.isSafeInteger(quantity)||quantity<0||!Number.isSafeInteger(source.planned)||quantity>source.planned||
       note.length>240||(!note&&quantity===(current.progress?.quantity??0)))reject(400,'請核對累計完成件數或填寫進展。');
    if(quantity<(current.progress?.quantity??0)&&!note)reject(400,'調降累計完成件數時，請填寫原因。');
    current.progress={quantity,note,updatedAt:new Date(now).toISOString()};
  }
  current.version++;
  sql.exec('INSERT INTO floor_order_work (order_id,body) VALUES (?,?) ON CONFLICT(order_id) DO UPDATE SET body=excluded.body',
    source.id,JSON.stringify(current));
  sql.exec('INSERT INTO floor_order_work_events (request_id,order_id,actor,body,at) VALUES (?,?,?,?,?)',
    requestId,source.id,actorRole,body,now);
  return {event:{requestId,eventId:requestId},duplicate:false,orderWork:publicOrderWork(current)};
}

// One projection of the existing ledger. Never run the clock, create a
// checkpoint, or return staff notes, access codes or event payloads to a TV.
// Daily plans for orders still in the LIVE scope. Never treat this as a closed factory history.
function overviewSeries(sql,orders,day){
  const first=new Date(day.periods.am.from-29*86400000+28800000).toISOString().slice(0,10);
  const allowed=new Set(orders.map(o=>o.id)),plans=new Map();
  for(const row of sql.exec('SELECT order_id,day,body FROM floor_daily_plans WHERE day>=? AND day<=?',first,day.day)){
    if(!allowed.has(row.order_id))continue;
    if(!plans.has(row.order_id))plans.set(row.order_id,[]);
    plans.get(row.order_id).push({day:row.day,...JSON.parse(row.body)});
  }
  return plans;
}

function liveBoard(sql,orders,now,overview=false){
  const day=reportPeriods(reportSettings(sql),now);
  const plans=overview?overviewSeries(sql,orders,day):null;
  const history=new Map(),hours=Array(24).fill(0);
  let missing=0;
  const rows=orders.map(order=>{
    const {id,planned,productId,erpStatus}=order;
    const link=planningLink(sql,id);
    const execution=link?.id||id;
    const jobs=[...sql.exec('SELECT id,job FROM floor_batches WHERE order_id=?',execution)];
    const manual=!link&&!jobs.length?orderWorkRow(sql,id)?.progress:null;
    const snapshots=jobs.map(row=>({job:JSON.parse(row.job),events:readEvents(sql,row.id)}));
    const valid=productId&&Number.isSafeInteger(planned)&&planned>0&&
      snapshots.every(({job})=>job.orderId===execution&&job.productId===productId&&job.orderQuantity===planned);
    const record=overview?null:[...sql.exec('SELECT body FROM floor_daily_plans WHERE order_id=? AND day=?',execution,day.day)][0];
    const target=overview?plans.get(execution)?.find(p=>p.day===day.day):record&&JSON.parse(record.body);
    const {daily,total}=measureProduction(day,now,snapshots,target);
    const quantity=manual?.quantity??(jobs.length?total.quantity:null);
    const invalidBatch=overview&&(snapshots.some(({job})=>!Number.isSafeInteger(job.quantity)||job.quantity<1)||
      snapshots.reduce((n,{job})=>n+job.quantity,0)>planned);
    if(!valid||invalidBatch||quantity>planned||quantity<0){
      if(overview&&!link&&target)missing++;
      return {review:true,shared:!!link,quantity:null,batches:[]};
    }
    const matches=p=>p?.productId===productId&&p.orderQuantity===planned&&Number.isSafeInteger(p.target)&&p.target>0;
    const reliable=overview&&!manual&&total.activeMs!==null&&snapshots.every(({events})=>events.length&&events.every(e=>
      Number.isSafeInteger(e.quantityDelta)&&Date.parse(e.occurredAt)<=now&&(e.type!=='confirm_timeout'||Date.parse(e.actualEndAt)<=now)));
    if(overview&&!link){
      if(target&&(!matches(target)||!reliable||daily.quantity<0))missing++;
      const planRows=plans.get(id)||[];
      if(reliable&&planRows.length){
        const actual=new Map(),bins=Array(24).fill(0);
        for(const {events} of snapshots){
          const amount=productionAmounts(events);
          for(const e of events){
            const quantity=amount(e);
            if(!quantity)continue;
            const at=Date.parse(e.type==='confirm_timeout'?e.actualEndAt:e.occurredAt);
            if(!Number.isFinite(at)||at>now)continue;
            const local=new Date(at+28800000),key=local.toISOString().slice(0,10);
            actual.set(key,(actual.get(key)||0)+quantity);
            if(key===day.day)bins[local.getUTCHours()]+=quantity;
          }
        }
        for(const plan of planRows){
          if(!matches(plan))continue;
          const qty=actual.get(plan.day)??0;
          if(qty<0||plan.day===day.day&&qty!==daily.quantity)continue;
          const point=history.get(plan.day)||{day:plan.day,count:0,quantity:0,target:0};
          point.count++;point.quantity+=qty;point.target+=plan.target;
          history.set(plan.day,point);
          if(plan.day===day.day)bins.forEach((n,i)=>hours[i]+=n);
        }
      }
    }
    const batches=[],otherBatches=[];
    // Shared assembly is counted only at its actual execution order.
    const onFloor=['待排程','生產中'].includes(erpStatus);
    if(!link&&(onFloor||overview)){
      for(const {job,events} of snapshots){
        const state=project(events,job);
        const visible=onFloor&&['running','paused','done','review'].includes(state.status);
        if(!visible&&!overview)continue;
        const removed=overview?reversedEvents(events):null;
        const needsReview=state.timing.state==='invalid'||state.status==='review'||
          state.status==='running'&&now-state.runningSince>=sessionLimitMs;
        const end=job.window?.to;
        const scheduled=Number.isFinite(end)&&Number.isFinite(job.window.from)&&end>job.window.from;
        const finish=Date.parse(state.timing.finishedAt);
        const gap=scheduled&&!needsReview&&!state.timing.delayedEvents.length&&state.status!=='shortClosed'
          ?Number.isFinite(finish)?finish-end:Math.max(0,now-end):null;
        (visible?batches:otherBatches).push({line:state.productionLine||null,batch:job.batch,quantity:state.quantity,planned:job.quantity,
          state:needsReview?'review':state.status,reason:pauseReasons[state.pause?.reason]||null,
          pausedAt:state.pause?.startedAt||null,
          reworkLeft:state.rework?.remaining||0,
          ...(overview?{activeMs:batchMetrics(state,now).activeMs,scheduledEnd:scheduled?end:null,
            finishedAt:Number.isFinite(finish)&&state.status!=='shortClosed'?finish:null,gapMs:gap,
            pausedMs:needsReview?null:activityAt(events,job,now).pausedMs,estimatePct:state.estimatePct,
            mixedLine:new Set(events.filter(e=>['start','resume'].includes(e.type)&&!removed.has(e.eventId)).map(e=>e.productionLine)).size>1}:{}),
          crew:!needsReview?state.staffing.current:null,startedAt:state.status==='running'&&!needsReview?state.runningSince:null});
      }
    }
    return {quantity,shared:!!link,batches,...(overview?{
      otherBatches,dailyReview:!!target&&(!reliable||!matches(target)||daily.quantity<0),
      dailyNet:!link&&reliable&&daily.quantity>=0?daily.quantity:null,
      planVersion:matches(target)?target.version:null}:{}),
      today:!link&&target?.productId===productId&&target.orderQuantity===planned&&target.target>0?
        {quantity:daily.quantity,target:target.target}:null};
  });
  return {rows,day:day.day,readAt:new Date(now).toISOString(),...(overview?{
    trend:{hours,days:[...history.values()].sort((a,b)=>a.day.localeCompare(b.day)),missing}}:{})};
}

// Allocation is supply intent only. A batch, a QC receipt and a stock-in stay on the assembly UUID.
function allocationTables(sql){
  sql.exec('CREATE TABLE IF NOT EXISTS floor_allocations (assembly TEXT PRIMARY KEY,revision INTEGER NOT NULL,body TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_allocation_history (operation TEXT PRIMARY KEY,assembly TEXT NOT NULL,body TEXT NOT NULL)');
}
function allocations(sql){
  if(![...sql.exec("SELECT name FROM sqlite_master WHERE type='table' AND name='floor_allocations'")].length)return [];
  return [...sql.exec('SELECT body FROM floor_allocations')].map(row=>JSON.parse(row.body));
}
function allocationIndex(entries){
  const map={};
  for(const a of entries)for(const l of a.lines){
    (map[a.id]??=[]).push({id:l.id,number:l.number,qty:l.qty});
    (map[l.id]??=[]).push({id:a.id,number:a.number,qty:l.qty});
  }
  return map;
}
function saveAllocation(sql,payload,now){
  const {source,customers,command,actorRole}=payload;
  const all=allocations(sql),old=all.find(a=>a.id===source.id);
  const history=[...sql.exec('SELECT body FROM floor_allocation_history WHERE operation=?',command.requestId)][0];
  const signature=JSON.stringify([actorRole,source.id,command.revision,command.lines]);
  if(history){
    const prior=JSON.parse(history.body);
    if(prior.signature!==signature||prior.revision!==old?.revision)reject(409,'分配版本已變更，請重新讀取。');
    return {ok:true,allocation:old,duplicate:true};
  }
  if(source.kind!=='assembly'||!source.productId||!Number.isSafeInteger(source.planned)||source.planned<1||
     source.productId!==command.productId||source.planned!==command.planned||
     !['待領料','待排程','生產中'].includes(source.erpStatus)||(old?.revision||0)!==command.revision||
     [...sql.exec('SELECT customer_id FROM floor_order_links WHERE assembly_id=?',source.id)].length)
    reject(409,'組立單已變更或已有整單綁定，請重新核對。');
  let total=0;
  const seen=new Set();
  const lines=command.lines.map(({id,qty})=>{
    const sale=customers.find(o=>o.id===id);
    if(!sale||!['domestic','overseas'].includes(sale.kind)||!['待領料','待排程'].includes(sale.erpStatus)||
       sale.productId!==source.productId||seen.has(id)||planningLink(sql,id)||!Number.isSafeInteger(qty)||qty<=0||
       !Number.isSafeInteger(sale.planned)||[...sql.exec('SELECT id FROM floor_batches WHERE order_id=? LIMIT 1',id)].length||
       [...sql.exec('SELECT order_id FROM floor_daily_plans WHERE order_id=? LIMIT 1',id)].length||orderWorkRow(sql,id)?.progress||orderWorkRow(sql,id)?.plan)
      reject(409,'請選同一料號且未獨立派工的客戶原單，數量須為正整數，不可重複。');
    const reserved=all.filter(a=>a.id!==source.id).reduce((n,a)=>n+(a.lines.find(l=>l.id===id)?.qty||0),0);
    if(qty+reserved>sale.planned)reject(409,sale.number+' 可分配 '+Math.max(0,sale.planned-reserved)+' 件，請重新核對。');
    total+=qty;seen.add(id);
    return {id,number:sale.number,qty};
  });
  if(total>source.planned)reject(409,'分配合計超過組立量，請減少分配。');
  const allocation={id:source.id,number:source.number,productId:source.productId,planned:source.planned,
    lines,surplus:source.planned-total,revision:command.revision+1,at:now,actorRole};
  sql.exec('INSERT INTO floor_allocations VALUES (?,?,?) ON CONFLICT(assembly) DO UPDATE SET body=excluded.body,revision=excluded.revision',
    source.id,allocation.revision,JSON.stringify(allocation));
  sql.exec('INSERT INTO floor_allocation_history VALUES (?,?,?)',command.requestId,source.id,JSON.stringify({...allocation,signature}));
  return {ok:true,allocation};
}

function atomicWorkstation(sql,payload,now) {
  accessTable(sql);
  if(payload.kind==='access-activate')return activateAccess(sql,payload,now);
  if(['access-list','access-create','access-revoke'].includes(payload.kind))return manageAccess(sql,payload,now);
  const actorAccess=payload.actorRole==='floor'?accessGrant(sql,payload.digest,now):null;
  if(payload.kind==='access-check')return {grant:actorAccess};
  sql.exec('CREATE TABLE IF NOT EXISTS floor_batches (id TEXT PRIMARY KEY, order_id TEXT NOT NULL, job TEXT NOT NULL, created_at INTEGER NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS floor_batches_order ON floor_batches(order_id)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_events (batch_id TEXT NOT NULL, sequence INTEGER NOT NULL, body TEXT NOT NULL, PRIMARY KEY(batch_id,sequence))');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_samples (batch_id TEXT PRIMARY KEY, product_id TEXT NOT NULL, station_id TEXT NOT NULL, ms_per_unit REAL NOT NULL, submitted_at INTEGER NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS floor_samples_history ON floor_samples(product_id,station_id,submitted_at)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_labor_samples (batch_id TEXT PRIMARY KEY, product_id TEXT NOT NULL, station_id TEXT NOT NULL, person_ms_per_unit REAL NOT NULL, submitted_at INTEGER NOT NULL)');
  sql.exec('CREATE INDEX IF NOT EXISTS floor_labor_samples_history ON floor_labor_samples(product_id,station_id,submitted_at)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_staffing_baselines (product_id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_staffing_baseline_events (request_id TEXT PRIMARY KEY, signature TEXT NOT NULL, body TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_totals (order_id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  productionTables(sql);
  if(payload.erpPlanning||payload.includeOrderWork||['order-work-event','order-summary','order-overdue','live'].includes(payload.kind))planningTables(sql);
  sql.exec('CREATE TABLE IF NOT EXISTS floor_order_work (order_id TEXT PRIMARY KEY, body TEXT NOT NULL)');
  sql.exec('CREATE TABLE IF NOT EXISTS floor_order_work_events (request_id TEXT PRIMARY KEY,order_id TEXT NOT NULL,actor TEXT NOT NULL,body TEXT NOT NULL,at INTEGER NOT NULL)');
  const {kind,actorRole,source,command}=payload;
  if(kind==='allocation'){
    if(!['vic','manager','sales','warehouse','purchase','production'].includes(actorRole))reject(403,'不可維護組立分配。');
    if(!command)return {ok:true,allocations:allocations(sql)};
    allocationTables(sql);
    return saveAllocation(sql,payload,now);
  }
  if(kind==='live')return liveBoard(sql,payload.orders,now,payload.overview===true);
  if(kind==='instruction-origin'){
    if(!workstationId.test(source?.id)||!workstationId.test(source.productId))reject(409,'原單缺少有效產品。');
    if(planningLink(sql,source.id))reject(409,'這張單已關聯組立單，請由原組立單查看作業指導書。');
    const batches=[];
    for(const row of sql.exec('SELECT id,job FROM floor_batches WHERE order_id=?',source.id)){
      if(JSON.parse(row.job).productId!==source.productId)reject(409,'原單產品與既有批次不一致，請核對後再查閱。');
      const events=readEvents(sql,row.id);
      const start=events.find(event=>event.type==='start');
      const batch={id:row.id,label:JSON.parse(row.job).batch||row.id,at:null,open:false};
      batches.push(batch);
      if(start){
        const at=Date.parse(start.receivedAt);
        if(!Number.isFinite(at))reject(409,'開工版本無法核對，請聯繫組長。');
        batch.at=at;
        batch.open=['running','paused','review'].includes(events.at(-1).to);
      }
    }
    const batch=payload.batchId?batches.find(b=>b.id===payload.batchId):batches.length===1?batches[0]:null;
    if(!batch&&(payload.batchId||batches.length>1))reject(409,'請選擇本次作業批次，再開啟指導書。');
    return {asOf:batch?.at||null,batch};
  }
  if(kind==='staffing'){
    if(!staffingActions.includes(command?.type)||!workstationId.test(source?.id||''))reject(400,'缺少有效的原訂單或試算操作。');
    planningTables(sql);
    return staffingRequest(sql,source,command,actorRole,now);
  }
  if(kind==='order-work-index'){
    return {planned:[...sql.exec('SELECT order_id,body FROM floor_order_work')].flatMap(row=>{
      const work=JSON.parse(row.body);
      return work.plan?[[row.order_id,work.version]]:[];
    })};
  }
  const qcRole=['qc','vic','manager'].includes(actorRole);
  if(kind==='qc-armed'||kind==='qc-draw'){
    if(!qcRole&&actorRole!=='qc-cron')reject(403,'只有品管與主管可抽檢。');
    if(kind==='qc-armed'){
      const settings=reportSettings(sql),{day,slot}=reportPeriods(settings,now);
      const used=[...sql.exec('SELECT id FROM floor_qc_tasks WHERE day=? AND slot=?',day,slot)].length;
      return {armed:used<settings.qcLimit&&qcRules(sql).some(rule=>rule.enabled)};
    }
    if(actorRole!=='qc-cron'&&!workstationId.test(command?.requestId||''))reject(400,'缺少抽選送出編號。');
    const candidates=[];
    for(const order of payload.orders){
      for(const row of sql.exec('SELECT job FROM floor_batches WHERE order_id=?',order.id)){
        const job=JSON.parse(row.job);
        if(job.productId!==order.productId||job.orderQuantity!==order.planned)continue;
        candidates.push({job,number:order.number,state:project(readEvents(sql,job.workUnitId),job)});
      }
    }
    return drawQcTask(sql,{candidates,now,role:actorRole,requestId:command?.requestId});
  }
  if(['qc-board','qc-config','qc-rule','qc-complete'].includes(kind)){
    if(!qcRole)reject(403,'只有品管與主管可處理製程抽檢。');
    if(kind==='qc-board')return {settings:reportSettings(sql),rules:qcRules(sql),tasks:qcTaskRows(sql)};
    if(kind==='qc-config')return saveReportSettings(sql,command||{},actorRole,now);
    if(kind==='qc-rule')return saveQcRule(sql,command||{},actorRole,now);
    if(!workstationId.test(command?.id||'')||!workstationId.test(command?.requestId||''))reject(400,'請重新讀取抽檢任務。');
    return completeQcTask(sql,command,actorRole,now,id=>{
      const batch=[...sql.exec('SELECT job FROM floor_batches WHERE id=?',id)][0];
      return batch?project(readEvents(sql,id),JSON.parse(batch.job)).quantity:0;
    });
  }
  if(kind==='order-overdue'){
    const settings=reportSettings(sql);
    const periods=payload.history?checkpointReportDays(settings,now):[reportPeriods(settings,now)];
    const days=periods.map(period=>period.day);
    const orders=[];
    const duePeriods=periods.filter(period=>Object.values(period.periods).some(window=>now>window.due));
    if(duePeriods.length){
      const completedScopes=new Map();
      for(const id of new Set(payload.ids)){
        const executionId=planningLink(sql,id)?.id||id;
        if(!completedScopes.has(executionId)){
          const batches=[...sql.exec('SELECT id,created_at,job FROM floor_batches WHERE order_id=?',executionId)];
          const receipts=new Map(batches.map(({id:batch})=>[batch,[...sql.exec(
            'SELECT day,slot FROM floor_checkpoints WHERE batch_id=? AND day>=? AND day<=?',batch,days.at(-1),days[0])]]));
          const batchInfo=new Map();
          const overdue=batches.length?duePeriods.flatMap(period=>{
            const shifts=productionShiftReports(sql,batches,period,now,batch=>new Set(
              receipts.get(batch).filter(row=>row.day===period.day).map(row=>row.slot)),true,batchInfo);
            return Object.keys(shifts).filter(slot=>shifts[slot].state==='overdue').map(slot=>({day:period.day,slot}));
          }):[];
          completedScopes.set(executionId,overdue);
        }
        const overdue=completedScopes.get(executionId);
        if(overdue.length)orders.push(payload.history?{id,overdue}:{id,slots:overdue.map(row=>row.slot)});
      }
    }
    return {orders,...(payload.history?{days}:{}),readAt:new Date(now).toISOString()};
  }
  if(payload.kind==='list'){
    const ids=Array.isArray(payload.ids)?[...new Set(payload.ids)]:[];
    const rows=[];
    for(let offset=0;offset<ids.length;offset+=80){
      const chunk=ids.slice(offset,offset+80);
      rows.push(...sql.exec('SELECT order_id,body FROM floor_totals WHERE order_id IN ('+chunk.map(()=>'?').join(',')+')',...chunk));
    }
    const period=reportPeriods(reportSettings(sql),now);
    const reporting={},daily={},links={},managerBatches={};
    if(payload.managerBatches&&!['manager','vic'].includes(actorRole))reject(403,'只有廠長及 Vic 可以查看工作站批次摘要。');
    const totals=Object.fromEntries(rows.map(row=>[row.order_id,JSON.parse(row.body)]));
    const scheduled=payload.erpPlanning||payload.includeToday?new Set([...sql.exec('SELECT order_id FROM floor_daily_plans WHERE day=?',period.day)].map(row=>row.order_id)):null;
    const linked=(payload.erpPlanning||payload.includeOrderWork)?new Map([...sql.exec('SELECT customer_id,body FROM floor_order_links')].map(row=>[row.customer_id,JSON.parse(row.body)])):null;
    for(const id of ids){
      const link=linked?.get(id);
      const executionId=link?.id||id;
      if(payload.erpPlanning&&!link&&!scheduled.has(executionId)&&!totals[executionId])continue;
      const batches=[...sql.exec('SELECT id,created_at,job FROM floor_batches WHERE order_id=?',executionId)];
      if(payload.managerBatches){
        managerBatches[id]=batches.map(row=>{
          const state=openLedger(readEvents(sql,row.id),null,JSON.parse(row.job)).state();
          return {...batchMetrics(state,now),
            handoffId:state.handoff?.eventId??null,handoffQuantity:state.handoff?.handoffQuantity??null};
        });
      }
      if(payload.erpPlanning||payload.includeOrderWork){
        if(payload.erpPlanning||(payload.includeToday&&!link&&(scheduled.has(id)||batches.length)))daily[id]=dailyProduction(sql,executionId,period,now,batches);
        if(link){
          links[id]=link;
          const linked=[...sql.exec('SELECT body FROM floor_totals WHERE order_id=?',executionId)][0];
          if(linked)totals[id]=JSON.parse(linked.body);
        }
      }
      const slots=reportingCounts(sql,batches,period,now,id=>storedReportSlots(sql,id,period.day));
      if(batches.length){
        const qc=[...sql.exec("SELECT id FROM floor_qc_tasks WHERE order_id=? AND status='issue'",executionId)].length;
        reporting[id]={...slots[period.slot],slots,qc};
      }
    }
    const orderWork={};
    if(payload.includeOrderWork){
      for(let offset=0;offset<ids.length;offset+=80){
        const chunk=ids.slice(offset,offset+80);
        for(const row of sql.exec('SELECT order_id,body FROM floor_order_work WHERE order_id IN ('+chunk.map(()=>'?').join(',')+')',...chunk)){
          orderWork[row.order_id]=publicOrderWork(JSON.parse(row.body));
        }
      }
    }
    // Use one Taipei day and the execution order only. Do not expose planning details to the floor list.
    const todayIds=payload.includeToday?ids.filter(id=>{
      if(links[id])return false;
      const d=daily[id],work=orderWork[id];
      const today=value=>value&&Number.isFinite(Date.parse(value))&&new Date(Date.parse(value)+8*3600000).toISOString().slice(0,10)===period.day;
      return d?.target||d?.quantity||d?.activeMs>0||d?.pausedMs>0||today(work?.plan?.startAt)||today(work?.progress?.updatedAt);
    }):undefined;
    return {totals,reporting,period,...(payload.includeOrderWork?{supply:allocationIndex(allocations(sql))}:{}),...(todayIds?{todayIds,assignments:Object.fromEntries(Object.entries(daily)
      .filter(([id,d])=>d.plan?.assignment&&!links?.[id]).map(([id,d])=>[id,d.plan.assignment]))}:{}),...(payload.managerBatches?{managerBatches}:{}),...(payload.includeOrderWork?{orderWork,links}:{}),...(payload.erpPlanning?{daily,links}:{})};
  }
  const orderId=source.id;
  const rows=[...sql.exec('SELECT * FROM floor_batches WHERE order_id=? ORDER BY created_at,id',orderId)];
  if(kind==='start-source-conflict'){
    const row=rows.find(item=>item.id===command?.workUnitId);
    if(!row)reject(404,'找不到原開工批次。');
    const job=JSON.parse(row.job),events=readEvents(sql,row.id);
    const start=events.find(event=>event.type==='start'&&event.requestId===command.requestId);
    if(!start||start.actor!==actorRole||(start.actorAccess?.id??null)!==(actorAccess?.id??null)){
      reject(409,'找不到相符的開工回執。');
    }
    const ledger=openLedger(events,event=>sql.exec('INSERT INTO floor_events (batch_id,sequence,body) VALUES (?,?,?)',
      row.id,event.expectedVersion+1,JSON.stringify(event)),job);
    const current=ledger.state();
    if(current.status==='running'&&current.runningSince===Date.parse(start.occurredAt)){
      ledger.accept({type:'pause',workUnitId:row.id,requestId:crypto.randomUUID(),expectedVersion:current.version,
        occurredAt:events.at(-1).occurredAt,quantityDelta:0,pauseReason:'other',pauseNote:'開工回查時 ERP 原訂單狀態或來源已變更。'},
      now,'workstation-source');
      syncProductionClock(sql,ledger.state());
      const totals=projectTotals(rows.map(item=>batchState(sql,item,source,now)));
      sql.exec('INSERT INTO floor_totals (order_id,body) VALUES (?,?) ON CONFLICT(order_id) DO UPDATE SET body=excluded.body',
        orderId,JSON.stringify(totals));
    }
    return {receipt:start.eventId,status:ledger.state().status};
  }
  const settings=reportSettings(sql);
  const period=reportPeriods(settings,now);
  if(kind==='order-summary'){
    const link=planningLink(sql,orderId);
    const executionRows=link?[...sql.exec('SELECT * FROM floor_batches WHERE order_id=?',link.id)]:rows;
    const {daily,total}=productionActivity(sql,link?.id||orderId,period,now,executionRows);
    // Older customer orders stored cumulative counts without a timed batch.
    // Once a batch exists its opening quantity already includes this count.
    const manual=!link&&!executionRows.length&&orderWorkRow(sql,orderId)?.progress;
    if(manual){
      total.quantity=manual.quantity;
      daily.quantity=recentProduction(sql,orderId,[],now,true).days[0].quantity;
      total.activeMs=total.pausedMs=daily.activeMs=daily.pausedMs=null;
    }
    const receiptsByBatch=new Map();
    const checkpoints=executionRows.flatMap(row=>{
      const {batch}=JSON.parse(row.job);
      const saved=getBatchCheckpoints(sql,row.id);
      receiptsByBatch.set(row.id,saved);
      return saved.map(({day,slot,confirmedAt,quantity,activeMs,pausedMs,note,workNotes,productionLines})=>({
        ...(productionLines?.length?{productionLines}:{}),
        batch,day,slot,confirmedAt,quantity,activeMs,pausedMs,content:note||workNotes?.join('、')||'',
      }));
    }).sort((a,b)=>b.day.localeCompare(a.day)||b.slot.localeCompare(a.slot)||b.confirmedAt.localeCompare(a.confirmedAt)||a.batch-b.batch);
    const includePending=!['已完成','取消'].includes(source.erpStatus);
    const batchInfo=new Map();
    const shiftsFor=selected=>productionShiftReports(sql,executionRows,selected,now,id=>new Set(
      receiptsByBatch.get(id).filter(receipt=>receipt.day===selected.day).map(receipt=>receipt.slot)),includePending,batchInfo);
    const shiftReports=shiftsFor(period);
    const selected=payload.reportDay?checkpointReportDays(settings,now).find(item=>item.day===payload.reportDay):null;
    const selectedReport=selected?{day:selected.day,shifts:selected.day===period.day?shiftReports:shiftsFor(selected)}:null;
    const batches=workstationRoles.includes(actorRole)?executionRows.map(row=>{
      const info=batchInfo.get(row.id)??{events:readEvents(sql,row.id),job:JSON.parse(row.job)};
      const state=project(info.events,info.job);
      return {...batchMetrics(state,now),...(payload.managerDetail&&['vic','manager'].includes(actorRole)?{
        handoffId:state.handoff?.eventId??null,handoffQuantity:state.handoff?.handoffQuantity??null}:{})};
    }):undefined;
    delete daily.plan;
    return {orderId,assemblyNumber:link?.number||null,hasActivity:!!manual||executionRows.length>0||daily.target!==null,
      daily,total,checkpoints,shiftReports,...(batches?{batches}:{}),...(payload.reportDay?{selectedReport}:{}),readAt:new Date(now).toISOString()};
  }
  const linkedAssembly=(payload.erpPlanning||payload.includeOrderWork)?planningLink(sql,orderId):null;
  const openingQuantity=source.customerProduction&&!rows.length?orderWorkRow(sql,orderId)?.progress?.quantity??0:0;
  if(payload.erpPlanning||payload.includeOrderWork){
    const links=allocationIndex(allocations(sql));
    if(command?.type==='link-assembly'&&(links[source.id]||links[command.assemblyId]))reject(409,'已有數量分配，請在 ERP 組立單查看。');
    if(source.customerProduction&&links[source.id]?.length){
      source.writable=false;
      source.block='此客戶需求已分配至組立工單，請從組立單開工。';
      if(kind==='event'||kind==='order-work-event')reject(409,source.block);
    }
  }
  const canProduce=source.writable;
  const customerReady=()=>{
    const plan=[...sql.exec('SELECT body FROM floor_daily_plans WHERE order_id=? ORDER BY day DESC LIMIT 1',orderId)][0];
    const approved=plan?JSON.parse(plan.body):null;
    return !!(canProduce&&!linkedAssembly&&!source.linkedAssembly?.length&&openingQuantity<source.planned&&
      (source.formalIssue||rows.length>0&&approved?.materialsReady===true&&approved.productId===source.productId&&approved.orderQuantity===source.planned));
  };
  if(source.customerProduction){
    if(!payload.erpPlanning&&!payload.includeOrderWork)reject(403,'請從 ERP 開啟此訂單的生產紀錄。');
    source.writable=customerReady();
  }
  const reportDays=(payload.erpPlanning||payload.includeOrderWork)&&!['已完成','取消'].includes(source.erpStatus)?checkpointReportDays(settings,now):null;
  const read=()=>rows.map(row=>{
    const batch=batchState(sql,row,source,now);
    const checkpoints=getBatchCheckpoints(sql,row.id);
    return {...batch,checkpoints,...(reportDays?{checkpointOptions:batchCheckpointOptions(sql,row,batch,checkpoints,reportDays,now)}:{})};
  });
  const readExtras=()=>{
    const link=(payload.erpPlanning||payload.includeOrderWork)?planningLink(sql,orderId):null;
    const linkedRows=link?[...sql.exec('SELECT * FROM floor_batches WHERE order_id=?',link.id)]:null;
    const customer=!!source.kind&&source.kind!=='assembly';
    const nativeCustomerWork=(payload.erpPlanning||payload.includeOrderWork)&&customer&&hasNativeCustomerWork(sql,orderId,rows);
    const history=payload.includeOrderWork&&(!source.linkedAssembly?.length||link)?
      {productionDays:recentProduction(sql,link?.id||orderId,linkedRows||rows,now,customer&&!nativeCustomerWork&&!link)}:{};
    const staffing=(payload.erpPlanning||payload.includeOrderWork)&&staffingRoles.includes(actorRole)?staffingOrder(sql,source,now):null;
    return {pauseReasons,reportPeriod:period,qcTasks:qcTaskRows(sql,orderId),...history,...(staffing?{staffing}:{}),
      ...((payload.erpPlanning||payload.includeOrderWork)?{nativeCustomerWork,daily:dailyProduction(sql,link?.id||orderId,period,now,linkedRows||rows),linkedAssembly:link,
        linkedQuantity:linkedRows?.reduce((sum,row)=>sum+activityAt(readEvents(sql,row.id),JSON.parse(row.job),now).quantity,0),
        customerReady:source.customerProduction?customerReady():undefined,openingQuantity}:{})};
  };
  if(kind==='read')return {batches:read(),...readExtras(),orderWork:publicOrderWork(orderWorkRow(sql,source.id))};
  if(kind==='order-work-event'){
    const change=changeOrderWork(sql,payload,now,rows,linkedAssembly);
    return {...change,batches:read(),...readExtras()};
  }
  if(!command||!workstationId.test(command.requestId||'')||!workstationId.test(command.workUnitId||'')) {
    reject(400,'缺少有效的操作或批次編號。');
  }
  let row=rows.find(item=>item.id===command.workUnitId);
  const dispatch=command.type==='dispatch';
  const floorMode=!!actorAccess||actorRole==='production'||payload.floorView===true;
  if(['daily-plan','link-assembly'].includes(command.type)){
    const duplicate=saveOrderPlanning(sql,payload,period,now,rows);
    return {event:{requestId:command.requestId,eventId:command.requestId},duplicate,batches:read(),...readExtras()};
  }
  if(source.customerProduction){
    if(linkedAssembly)reject(409,'請到原組立單處理現場作業。');
    if(!source.writable)source.block='請先核對原單，確認有生產需求及物料已備妥。';
  }
  if(command.type==='checkpoint'){
    if(!row)reject(404,'請先開工或選取工單的批次。');
    const job=JSON.parse(row.job),events=readEvents(sql,row.id);
    const allowExtra=source.writable&&source.productId===job.productId&&source.pickingId===job.source.pickingId&&source.planned===job.orderQuantity;
    const {saved,duplicate}=captureCheckpoint({sql,command,row,events,now,role:actorRole,actorId:actorAccess?.id??null,allowExtra,orderStatus:source.erpStatus,
      summarize:(items,cutoff)=>activityAt(items,job,cutoff),appendReport:entry=>{
        openLedger(events,event=>sql.exec('INSERT INTO floor_events (batch_id,sequence,body) VALUES (?,?,?)',
          row.id,event.expectedVersion+1,JSON.stringify(event)),job).accept(entry,now,actorRole,actorAccess);
      }});
    const batches=read();
    const totals=projectTotals(batches);
    if(!duplicate&&saved.addedQuantity)sql.exec('INSERT INTO floor_totals (order_id,body) VALUES (?,?) ON CONFLICT(order_id) DO UPDATE SET body=excluded.body',source.id,JSON.stringify(totals));
    return {event:{requestId:saved.id,eventId:saved.id},duplicate,batches,totals,...readExtras()};
  }
  const firstStart=(floorMode||payload.erpPlanning||payload.includeOrderWork)&&command.type==='start'&&command.expectedVersion===0&&command.workUnitId===command.requestId;
  const autoCreate=firstStart&&!rows.length;
  const supervisorTransfer=['handoff','void_time','void_session','correct_crew','correct'].includes(command.type)&&['vic','manager'].includes(actorRole)&&!actorAccess;
  if(floorMode&&!supervisorTransfer&&!floorActions.includes(command.type))reject(403,'此角色不可操作這項生產功能。');
  if(firstStart&&!row&&!autoCreate)reject(409,'這張工單已有批次，請重新讀取後選取該批次。');
  const existingEvents=row?readEvents(sql,row.id):[];
  const prior=existingEvents.find(event=>event.requestId===command.requestId);
  if(prior&&existingEvents[0]?.automatic&&command.requestId===row.id&&!firstStart){
    reject(409,'首次開工內容已變更。請重新讀取工單。');
  }
  if(!prior&&!source.writable)reject(409,source.block||'原訂單目前無法操作。');
  if((dispatch&&!row)||autoCreate){
    const quantity=autoCreate?source.planned:command.batchQuantity;
    if(command.workUnitId!==command.requestId||!Number.isSafeInteger(quantity)||quantity<=0)reject(400,'派工件數須為正整數。');
    if(rows.some(item=>JSON.parse(item.job).productId!==source.productId||
      JSON.parse(item.job).source.pickingId!==source.pickingId||
      JSON.parse(item.job).orderQuantity!==source.planned))reject(409,'已派工的訂單來源有異動，請先人工核對。');
    const allocated=rows.reduce((total,item)=>total+JSON.parse(item.job).quantity,0);
    if(allocated+quantity>source.planned)reject(409,'派工數量超過原單剩餘可派工數量。');
    let window=null;
    if(!autoCreate&&(command.windowFrom||command.windowTo)){
      const from=Date.parse(command.windowFrom),to=Date.parse(command.windowTo);
      if(!Number.isFinite(from)||!Number.isFinite(to)||to<=from||to-from>16*60*60*1000||to<=now){
        reject(400,'請填一段尚未結束的組裝時段，結束須晚於開始，且單段不得超過 16 小時。');
      }
      window={from,to};
    }
    const job={workUnitId:command.workUnitId,orderId:source.id,lineId:source.productId,productId:source.productId,
      organizationId:source.organizationId,stationId:'assembly',sku:source.sku,unit:'件',quantity,
      ...(openingQuantity?{openingQuantity}:{}),
      orderQuantity:source.planned,batch:rows.length+1,window,source:source.customerProduction?
        {pickingId:null,productionOrderId:source.id}:{pickingId:source.pickingId,pickingStatus:'issued'}};
    row={id:job.workUnitId,job:JSON.stringify(job),created_at:now};
    sql.exec('INSERT INTO floor_batches (id,order_id,job,created_at) VALUES (?,?,?,?)',row.id,source.id,row.job,row.created_at);
    rows.push(row);
  }
  if(!row)reject(404,'找不到這張訂單的批次。');
  const job=JSON.parse(row.job);
  if(dispatch&&command.batchQuantity!==job.quantity)reject(409,'原派工件數不同，請重新讀取批次。');
  if(dispatch&&((job.window?.from??null)!==(command.windowFrom?Date.parse(command.windowFrom):null)||
    (job.window?.to??null)!==(command.windowTo?Date.parse(command.windowTo):null))){
    reject(409,'原派工時段不同，請重新讀取批次。');
  }
  if(!prior&&(source.productId!==job.productId||source.pickingId!==job.source.pickingId||source.planned!==job.orderQuantity)){
    reject(409,'原訂單料件、數量或領料單已變更，請先人工核對。');
  }
  const ledger=openLedger(existingEvents,event=>{
    sql.exec('INSERT INTO floor_events (batch_id,sequence,body) VALUES (?,?,?)',row.id,event.expectedVersion+1,JSON.stringify(event));
  },job);
  if(autoCreate){
    ledger.accept({type:'dispatch',workUnitId:row.id,requestId:crypto.randomUUID(),expectedVersion:0,
      occurredAt:command.occurredAt,quantityDelta:0},now,actorRole,actorAccess,true);
  }
  const acceptedCommand=firstStart&&existingEvents[0]?.automatic?{...command,expectedVersion:1}:command;
  const floorCorrection=floorMode&&command.type==='correct';
  // ERP may edit older reports. Protect the actual target, even after another run starts.
  if(!floorMode&&command.type==='correct'&&!prior){
    const target=existingEvents.find(e=>e.eventId===command.correctsEventId);
    if(target&&getBatchCheckpoints(sql,row.id).some(c=>
      (Number.isFinite(c.cutoff)?c.cutoff:Date.parse(c.confirmedAt))>=Date.parse(target.occurredAt))){
      reject(409,'這筆件數已有時段回報，請核對原回執。已確認的件數未變更。');
    }
  }
  if((['void_time','void_session','correct_crew'].includes(command.type)||floorCorrection)&&!prior){
    const start=command.type==='void_time'?existingEvents.find(e=>e.eventId===command.startId):
      existingEvents.findLast(e=>['start','resume'].includes(e.type));
    if(command.type!=='void_time'){
      if(floorCorrection){
        const run=existingEvents.slice(existingEvents.indexOf(start));
        if(!start||ledger.state().status!=='paused'||!run.some(e=>e.eventId===command.correctsEventId)||
           run.some(e=>['void_time','void_session','timeout','rework_open','rework_done'].includes(e.type)))
          reject(409,'請先核對最近一次已停表的報工。');
      }
      if(qcTaskRows(sql,source.id).some(t=>t.batchId===row.id))reject(409,'本批已有品檢紀錄，請主管先核對原單。');
    }
    if(start&&getBatchCheckpoints(sql,row.id).some(c=>(Number.isFinite(c.cutoff)?c.cutoff:Date.parse(c.confirmedAt))>=Date.parse(start.occurredAt))){
      reject(409,'這段工時已有時段回報，請先核對已確認的回執，原工時已保留。');
    }
  }
  const receipt=ledger.accept(acceptedCommand,now,actorRole,actorAccess);
  const saved=ledger.state();
  syncProductionClock(sql,saved);
  if(!receipt.duplicate&&command.type==='handoff'&&saved.handoff&&saved.timing.state==='complete'&&saved.timing.activeMs>0&&
    saved.quantity===job.quantity&&saved.reworkReport?.registered===0&&!saved.events.some(event=>event.type==='short_close')){
    sql.exec('INSERT INTO floor_samples (batch_id,product_id,station_id,ms_per_unit,submitted_at) VALUES (?,?,?,?,?)',
      row.id,job.productId,job.stationId,saved.timing.activeMs/job.quantity,now);
    if(saved.staffing.untrackedMs===0&&saved.staffing.personMs>0&&!job.openingQuantity){
      sql.exec('INSERT INTO floor_labor_samples (batch_id,product_id,station_id,person_ms_per_unit,submitted_at) VALUES (?,?,?,?,?)',
        row.id,job.productId,job.stationId,saved.staffing.personMs/saved.quantity,now);
    }
  }
  const batches=read();
  const totals=projectTotals(batches);
  sql.exec('INSERT INTO floor_totals (order_id,body) VALUES (?,?) ON CONFLICT(order_id) DO UPDATE SET body=excluded.body',
    source.id,JSON.stringify(totals));
  return {...receipt,batches,totals,...readExtras()};
}

// Query only. No clock sweep, record repair, schema initialisation or status change.
export function mesSnapshot(sql,orders,now){
  const byId=new Map(orders.map(o=>[o.id,o]));
  const links=new Map([...sql.exec('SELECT customer_id,assembly_id FROM floor_order_links')].map(x=>[x.customer_id,x.assembly_id]));
  const execution=new Map();
  return orders.map(o=>{
    const id=o.id,workId=links.get(id)||id,work=byId.get(workId);
    const review={id,review:true,done:null,sent:null,rework:null,batches:[]};
    if(!work||!o.productId||!Number.isSafeInteger(o.planned)||o.planned<1||
      work.productId!==o.productId||work.planned!==o.planned||
      (workId!==id&&(work.kind!=='assembly'||o.kind==='assembly')))return review;
    try{
      if(!execution.has(workId)){
        const jobs=[...sql.exec('SELECT id,job FROM floor_batches WHERE order_id=?',workId)];
        // The first native batch carries any previous manual quantity in openingQuantity.
        const manual=!jobs.length?orderWorkRow(sql,workId)?.progress:null;
        const batches=jobs.map(row=>{
          const job=JSON.parse(row.job);
          if(job.orderId!==workId||job.productId!==o.productId||job.orderQuantity!==o.planned)throw Error('source mismatch');
          const b=project(readEvents(sql,row.id),job);
          if(!Number.isSafeInteger(b.quantity)||b.quantity<0||b.quantity>job.quantity)throw Error('invalid quantity');
          const {crew,lastCrew,activeMs,status}=batchMetrics(b,now);
          return {number:job.batch,crew,lastCrew,activeMs,...(b.estimatePct==null?{}:{estimatePct:b.estimatePct}),line:b.productionLine||null,state:status,done:b.quantity,
            planned:job.quantity,rework:b.rework?.remaining||0};
        });
        const sum=rows=>rows.reduce((n,b)=>n+b.done,0);
        const done=batches.length?sum(batches):manual?.quantity??null;
        if(done!==null&&(!Number.isSafeInteger(done)||done<0||done>o.planned))return review;
        execution.set(workId,{workId,done,batches,
          sent:batches.length?sum(batches.filter(b=>b.state==='handedOff')):null,
          rework:batches.reduce((n,b)=>n+b.rework,0),review:batches.some(b=>b.state==='review')});
      }
      return {id,...execution.get(workId)};
    }catch{return review;}
  });
}

export async function workstationStorage(request,storage) {
  let committed=false;
  try {
    const payload=await request.json();
    if(payload.kind==='mes-links'){
      if(!orderProgressRoles.includes(payload.actorRole))reject(403,'此角色不可查看製造摘要。');
      const ids=new Set(payload.ids);
      const linked=[...storage.sql.exec('SELECT customer_id,assembly_id FROM floor_order_links')]
        .filter(x=>ids.has(x.customer_id)&&!ids.has(x.assembly_id)).map(x=>x.assembly_id);
      return Response.json({linked});
    }
    if(payload.kind==='mes'){
      if(!orderProgressRoles.includes(payload.actorRole))reject(403,'此角色不可查看製造摘要。');
      const supply=allocationIndex(allocations(storage.sql));
      return Response.json({rows:mesSnapshot(storage.sql,payload.orders,Date.now()).map(o=>supply[o.id]?{...o,supply:supply[o.id]}:o)});
    }
    const activation=payload.actorRole==='floor-invite'&&payload.kind==='access-activate';
    const qcAccess=['qc','qc-cron'].includes(payload.actorRole)&&String(payload.kind).startsWith('qc-');
    const summary=['order-summary','order-overdue','live'].includes(payload.kind);
    if(summary&&!orderProgressRoles.includes(payload.actorRole))reject(403,'目前角色不可查看訂單報工。');
    if(!summary&&!activation&&!qcAccess&&!(payload.kind==='allocation'&&payload.actorRole==='sales')&&!workstationRoles.includes(payload.actorRole)&&payload.actorRole!=='floor')reject(403,'目前角色不可使用生產回報。');
    if(['event','read'].includes(payload.kind)){
      registerExistingOrderClocks(storage,payload.source?.id);
      await runWorkstationClocks(storage);
    }
    const result=storage.transactionSync(()=>{
      const result=atomicWorkstation(storage.sql,payload,Date.now());
      if(payload.kind==='event'&&payload.source?.partial){
        const qty=projectTotals(result.batches).quantity;
        if(!Number.isSafeInteger(payload.source.capacity)||qty>payload.source.capacity)
          reject(409,'實報超出已領可組的 '+payload.source.capacity+' 件。請填估計進度或先補領。');
      }
      return result;
    });
    committed=true;
    if(payload.kind==='event')await runWorkstationClocks(storage);
    return Response.json(result);
  } catch (error) {
    return Response.json({error:error.status?error.message:'生產回報服務暫未確認。請重新讀取或續接原操作。',
      code:error.status&&!committed?'workstation_rejected_before_write':'workstation_result_unknown'},
      {status:error.status||500});
  }
}
