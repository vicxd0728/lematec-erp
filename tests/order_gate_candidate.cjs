const {test}=require('node:test');
const assert=require('node:assert/strict');
async function fixture(){
  const {OrderGate}=await import('../erp-order-gate.mjs');
  const rows=new Map();
  const storage={get:async key=>rows.get(key),put:async(key,value)=>rows.set(key,value),delete:async key=>rows.delete(key)};
  return {gate:new OrderGate(storage),storage};
}
test('candidate gate serializes competing actions for one synthetic order',async()=>{
  const {gate}=await fixture();let release;
  const pause=new Promise(resolve=>{release=resolve;});let writes=0;
  const start=gate.run({key:'start-1',signature:'start',execute:async()=>{await pause;writes++;return {state:'confirmed'};}});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(await gate.run({key:'cancel-1',signature:'cancel',execute:async()=>{writes++;}}),{state:'busy'});
  release();assert.equal((await start).state,'confirmed');assert.equal(writes,1);
});
test('candidate gate fences unknown result across restart and only reconciles the same operation',async()=>{
  const {gate,storage}=await fixture();let writes=0;
  const request={key:'start-1',signature:'start',execute:async()=>{writes++;throw Error('lost');}};
  assert.deepEqual(await gate.run(request),{state:'pending'});
  const {OrderGate}=await import('../erp-order-gate.mjs');const restarted=new OrderGate(storage);
  assert.deepEqual(await restarted.run({...request,reconcile:async()=>({state:'unknown'})}),{state:'pending'});
  assert.deepEqual(await restarted.run({key:'cancel-1',signature:'cancel'}),{state:'pending'});
  assert.deepEqual(await restarted.run({...request,reconcile:async()=>({state:'confirmed',value:'matching-state-only'})}),{state:'pending'});
  assert.deepEqual(await restarted.run({...request,reconcile:async()=>({state:'confirmed',proof:'operation-settled',value:'receipt'})}),
    {state:'confirmed',reconciled:true,value:'receipt'});
  assert.equal(writes,1);
});

test('candidate cancellation blocks start and uncertain cancellation cannot be retried blindly',async()=>{
  const {gate,storage}=await fixture();let release,cancelWrites=0,startWrites=0;
  const pause=new Promise(resolve=>{release=resolve;});
  const cancel=gate.run({key:'cancel-1',signature:'cancel-order-1',execute:async()=>{
    await pause;cancelWrites++;throw Error('response lost');
  }});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(await gate.run({key:'start-1',signature:'start-order-1',execute:async()=>{startWrites++;}}),{state:'busy'});
  release();assert.equal((await cancel).state,'pending');
  const {OrderGate}=await import('../erp-order-gate.mjs');const restarted=new OrderGate(storage);
  assert.deepEqual(await restarted.run({key:'cancel-1',signature:'cancel-order-1',execute:async()=>{cancelWrites++;},
    reconcile:async()=>({state:'unknown'})}),{state:'pending'});
  assert.equal(cancelWrites,1);assert.equal(startWrites,0);
});

test('a proven pre-write rejection releases the order for a different operation',async()=>{
  const {gate}=await fixture();let writes=0;
  assert.equal((await gate.run({key:'QA-READ',signature:'READ',execute:async()=>({state:'rejected-before-write'})})).state,'rejected-before-write');
  assert.equal((await gate.run({key:'QA-NEXT',signature:'NEXT',execute:async()=>{writes++;return {state:'confirmed'};}})).state,'confirmed');
  assert.equal(writes,1);
});

test('a crash after writing a confirmed receipt does not strand the next operation',async()=>{
  const {gate,storage}=await fixture();let loseDelete=true,writes=0;
  const originalDelete=storage.delete;
  storage.delete=async key=>{if(key==='pending'&&loseDelete){loseDelete=false;throw Error('synthetic crash');}return originalDelete(key);};
  const saved={key:'QA-EDIT',signature:'EDIT',cacheResult:true,execute:async()=>{writes++;return {state:'confirmed',value:'receipt'};}};
  await assert.rejects(()=>gate.run(saved));
  assert.equal((await gate.run(saved)).replayed,true);
  assert.equal((await gate.run({key:'QA-NEXT',signature:'NEXT',execute:async()=>({state:'confirmed'})})).state,'confirmed');
  assert.equal(writes,1);
});
