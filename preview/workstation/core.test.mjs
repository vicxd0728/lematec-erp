import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {openLedger} from './core.mjs';

const since=Date.parse('2026-11-30T01:00:00Z');
const command=(type,version,offset,quantityDelta=0,more={})=>({
  workUnitId:'QA-WU-001', requestId:randomUUID(), type, expectedVersion:version,
  occurredAt:new Date(since+1000*offset).toISOString(),quantityDelta,...more,
});

test('durable adapter stores one audited correction and preserves stage time',()=>{
  const stored=[];
  function accept(cmd,role='operator') {
    return openLedger(stored.slice(),event=>stored.push(event)).accept(cmd,since+250000,role);
  }
  accept(command('start',0,0));
  const report=accept(command('report',1,30,30)).event;
  accept(command('pause',2,60));
  const correction=command('correct',3,70,0,{correctsEventId:report.eventId,correctedQuantity:24,reason:'數量複盤'});
  assert.throws(()=>accept(correction),{status:403});
  const first=accept(correction,'supervisor').event;
  assert.deepEqual(accept(correction,'supervisor'),{event:first,duplicate:true});
  assert.equal(stored.length,4);
  assert.throws(()=>accept(command('resume',3,150)),{status:409});
  accept(command('resume',4,150));
  accept(command('report',5,180,76));
  accept(command('finish',6,240));
  const {status,quantity,timing}=openLedger(stored.slice()).state();
  assert.equal(status,'done');
  assert.equal(quantity,100);
  assert.deepEqual([timing.elapsedMs,timing.activeMs,timing.pausedMs],[240000,150000,90000]);
  assert.deepEqual(timing.segments.map(row=>row.kind),['work','pause','work']);
  assert.equal(stored[1].quantityDelta,30);
});
