const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const source = readFileSync(path.join(__dirname, '../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'), 'utf8')
  .replace(/^export \{getSupabaseInventoryContext, supabaseAll, erpNoteHistoryPolicy, historyNoteGroup\};/m, '')
  .replace(/^export default /m, 'globalThis.worker = ')
  .replace(/^import \{[^\n]+\} from '\.\/erp-workstation-core\.mjs';\r?\n/m, '')
  .replace(/^import \{[^\n]+\} from '\.\/erp-staff-outings\.mjs';\r?\n/m, '')
  .replace(/^import \{[^\n]+\} from '\.\/erp-manager-pilot\.mjs';\r?\n/m, '')
  .replace(/^import \{[^\n]+\} from '\.\/erp-order-readiness\.mjs';\r?\n/m, '')
  .replace(/^import \{OrderGate\} from '\.\/erp-order-gate\.mjs';\r?\n/m, '')
  .replace(/^import \{[^\n]+\} from '\.\/erp-instructions\.mjs';\r?\n/m, '')
  .replace(/^import \{[^\n]+\} from '\.\/erp-employee-service\.mjs';\r?\n/m, '')
  .replace(/^import \{[^\n]+\} from '\.\/erp-usage\.mjs';\r?\n/m, '')
  .replace(/^export class ProductionScheduleGuard/m, 'class ProductionScheduleGuard');

const id = '55555555-5555-4555-8555-555555555555';
const db = 'c66f324d-59c6-4276-bdc5-b0ec915c9c20';
const stamp = '2026-12-03T01:00:00.000Z';
const text = value => ({rich_text:[{text:{content:value}}]});
const original = () => ({
  object:'page',id,parent:{database_id:db},last_edited_time:stamp,
  properties:{'負責人':text('原班'),'備註':text('原備註')},
});

function setup() {
  const state = {page:original(),reads:0,writes:0};
  const storageData = new Map();
  const storage = {
    get:async key => storageData.get(key),
    put:async (key,value) => {storageData.set(key,value);},
    delete:async key => storageData.delete(key),
  };
  const context = vm.createContext({
    Response,Request,Headers,URL,AbortSignal,TextEncoder,crypto:webcrypto,console,
    fetch:async (url,init) => {
      assert.equal(url,'https://api.notion.com/v1/pages/'+id.replaceAll('-',''));
      if(init.headers.Authorization !== 'Bearer synthetic-token') return Response.json({}, {status:401});
      if(init.method === 'GET'){
        state.reads++;
        return Response.json(state.readSnapshot || state.page);
      }
      assert.equal(init.method,'PATCH');
      state.writes++;
      const {properties} = JSON.parse(init.body);
      if(state.patch) return state.patch(properties);
      state.page = {...state.page,properties:{...state.page.properties,...properties}};
      return Response.json(state.page);
    },
  });
  vm.runInContext(source+'\nglobalThis.guardClass = ProductionScheduleGuard;',context);
  const env = {PRODUCTION_SCHEDULE_GUARD:{
    idFromName(value){
      assert.equal(value,id.replaceAll('-',''));
      return value;
    },
    get(){
      return {fetch:(url,options)=>state.guard.fetch(new Request(url,options))};
    },
  }};
  state.guard = new context.guardClass({storage});
  state.restart = () => {state.guard = new context.guardClass({storage});};
  state.submit = (value,opts={}) => context.worker.fetch(new Request('https://erp.test/',{
    method:'POST',headers:{'Content-Type':'application/json'},
    body:JSON.stringify({scope:'production_schedule',method:'PATCH',endpoint:'pages/'+id,
      token:opts.token ?? 'synthetic-token',role:opts.role ?? 'warehouse',body:opts.body ?? {
       properties:{'負責人':text(value)},expected_last_edited_time:stamp,
       expected_properties:{'負責人':opts.expected ?? text('原班')},
      },
    }),
  }),env);
  return state;
}

async function status(result,expectedStatus,expectedCode) {
  const response = await result;
  assert.equal(response.status,expectedStatus);
  assert.equal((await response.json()).code, expectedCode);
}

test('manager deployment gates roles and stores only synthetic order records in its own instance',async t=>{
  const {DatabaseSync}=require('node:sqlite');
  const {randomUUID}=require('node:crypto');
  const {default:worker,ProductionScheduleGuard}=await import('../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js');
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const sql={exec(query,...args){
    const statement=db.prepare(query);
    return /^\s*SELECT\b/i.test(query)?statement.all(...args):statement.run(...args);
  }};
  const guard=new ProductionScheduleGuard({storage:{sql,transactionSync(callback){
    db.exec('BEGIN');
    try{const value=callback();db.exec('COMMIT');return value;}
    catch(error){db.exec('ROLLBACK');throw error;}
  }}});
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    assert.equal(url,'https://api.notion.com/v1/databases/43d801b4-a787-4101-bd12-d8b8199385c7');
    assert.equal(options.headers.Authorization,'Bearer fixture-manager-pilot');
    return Response.json({object:'database',id:url.split('/').at(-1)});
  });
  const bindingIds=[];
  const env={PRODUCTION_SCHEDULE_GUARD:{idFromName(value){bindingIds.push(value);return value;},
    get(value){assert.equal(value,'erp-manager-pilot:v1');return{fetch:(url,options)=>guard.fetch(new Request(url,options))};}}};
  const endpoint='https://offline.invalid/api/manager-pilot/';
  const call=(path,role,body,origin='https://lematec-erp.pages.dev')=>{
    const headers={Origin:origin};
    if(role){headers.Authorization='Bearer fixture-manager-pilot';headers['X-ERP-Role']=role;}
    if(body)headers['Content-Type']='application/json';
    return worker.fetch(new Request(endpoint+path,{headers,method:body?'POST':'GET',...(body?{body:JSON.stringify(body)}:{})}),env);
  };
  assert.equal((await call('today')).status,401);
  assert.equal((await call('today','production')).status,403);
  assert.equal((await call('today','manager',null,'https://other.invalid')).status,403);
  assert.equal((await call('record','vic',{})).status,422);
  assert.deepEqual(await (await call('session','vic')).json(),{role:'vic',synthetic:true});
  assert.ok(bindingIds.every(id=>id==='erp-manager-pilot:v1'));
  const today=await (await call('today','manager')).json();
  assert.equal(today.synthetic,true);
  assert.equal(today.orders[0].done,60);
  assert.equal((await call('order?id='+randomUUID(),'manager')).status,404);
  const original=today.orders[1];
  const vicCommand={action:'case-create',day:today.day,expectedVersion:0,requestId:randomUUID(),orderId:today.orders[0].id,
    issue:'Vic 測試',owner:'組立',due:today.day,next:'核對'};
  const vicRecord=await (await call('record','vic',vicCommand)).json();
  assert.equal(vicRecord.record.actor,'Vic');
  assert.equal(vicRecord.record.activity[0].actor,'Vic');
  assert.equal((await (await call('tasks','vic')).json()).cases[0].id,vicRecord.record.id);
  const command={action:'case-create',day:today.day,expectedVersion:0,requestId:randomUUID(),orderId:original.id,
    issue:'QA 缺料',owner:'物料倉',due:today.day,next:'QA 核對與補領'};
  const saved=await (await call('record','manager',command)).json();
  assert.equal(saved.record.orderId,original.id);
  assert.equal((await (await call('record','manager',command)).json()).duplicate,true);
  const assigned=await (await call('tasks','warehouse')).json();
  assert.equal(assigned.cases[0].id,saved.record.id);
  assert.deepEqual((await (await call('tasks','qc')).json()).cases,[]);
  assert.equal((await call('task-order?id='+saved.record.id,'qc')).status,404);
  assert.equal((await (await call('task-order?id='+saved.record.id,'warehouse')).json()).safety.materials[0].remaining,12);
  const accept={action:'task-accept',day:today.day,id:saved.record.id,requestId:randomUUID(),expectedVersion:1};
  assert.equal((await call('task-reply','qc',accept)).status,404);
  const accepted=await (await call('task-reply','warehouse',accept)).json();
  assert.equal(accepted.record.status,'處理中');
  const reply={...accept,action:'task-reply',requestId:randomUUID(),expectedVersion:2,text:'QA 補領實物 12 件',evidence:'QA-RETURN-001'};
  assert.equal((await (await call('task-reply','warehouse',reply)).json()).record.status,'待驗證');
  assert.equal((await (await call('task-reply','warehouse',reply)).json()).duplicate,true);
  const managerView=await (await call('today','vic')).json();
  assert.equal(managerView.cases.length,2);
  assert.deepEqual(managerView.cases.find(item=>item.id===saved.record.id).activity.map(event=>event.type),['交辦','接手','回覆結果']);
  assert.equal(managerView.orders[1].erpStatus,'待領料');
  const close={...command,action:'case-update',id:saved.record.id,requestId:randomUUID(),expectedVersion:3,
    status:'已結案',evidence:'QA 回查確認'};
  assert.equal((await (await call('record','manager',close)).json()).record.status,'已結案');
  assert.equal((await call('task-reply','warehouse',{...reply,requestId:randomUUID(),expectedVersion:4})).status,409);
  assert.equal((await (await call('tasks','warehouse')).json()).cases[0].status,'已結案');
  assert.equal((await call('today','purchase')).status,403);
  assert.equal((await call('record','manager',{...command,requestId:randomUUID(),owner:'採購'})).status,422);
  const supplyCommand={...command,requestId:randomUUID(),owner:'採購',supplyId:original.supply.id};
  assert.equal((await call('record','manager',{...supplyCommand,supplyId:today.orders[2].supply.id})).status,409);
  const supplyCase=(await (await call('record','manager',supplyCommand)).json()).record;
  assert.equal(supplyCase.supplyId,original.supply.id);
  assert.equal((await call('record','manager',{...supplyCommand,requestId:randomUUID(),issue:'同一加工單的新說明'})).status,409);
  assert.deepEqual((await (await call('tasks','purchase')).json()).cases.map(item=>item.id),[supplyCase.id]);
  assert.equal((await call('task-order?id='+saved.record.id,'purchase')).status,404);
  assert.equal((await call('task-order?id='+supplyCase.id,'warehouse')).status,404);
  const source=await (await call('task-order?id='+supplyCase.id,'purchase')).json();
  assert.equal(source.supply.received,68);
  assert.equal(source.supply.available,null);
  assert.equal(source.batches,undefined);
  const supplierReply={...reply,id:supplyCase.id,expectedVersion:1,requestId:randomUUID(),text:'供應商已確認回廠時間'};
  assert.equal((await call('task-reply','purchase',{...supplierReply,supplierEta:'2026-02-30'})).status,422);
  const etaReply={...supplierReply,supplierEta:today.dates[1]};
  const etaReceipt=await (await call('task-reply','purchase',etaReply)).json();
  assert.equal(etaReceipt.record.activity.at(-1).supplierEta,today.dates[1]);
  assert.equal((await (await call('task-reply','purchase',etaReply)).json()).duplicate,true);
  const final=await (await call('today','manager')).json();
  assert.deepEqual(final.orders[1].supply,original.supply);
  assert.equal(final.cases.find(item=>item.id===supplyCase.id).status,'待驗證');
  assert.ok(bindingIds.every(id=>id==='erp-manager-pilot:v1'));
});

test('simultaneous ERP saves are serialized and same-timestamp stale fields conflict',async()=>{
  const state = setup();
  let start,release;
  const arrived = new Promise(resolve=>{start=resolve;});
  const suspended = new Promise(resolve=>{release=resolve;});
  state.patch = async properties=>{
    start();
    await suspended;
    state.page={...state.page,properties:{...state.page.properties,...properties}};
    return Response.json(state.page);
  };
  const first = state.submit('甲班');
  await arrived;
  await status(state.submit('乙班'),409,'schedule_busy');
  release();
  assert.equal((await first).status,200);
  assert.equal(state.page.last_edited_time,stamp);
  await status(state.submit('乙班'),409,'schedule_version_conflict');
  assert.equal(state.writes,1);
  assert.equal(state.page.properties['負責人'].rich_text[0].text.content,'甲班');
  assert.equal((await state.submit('乙班',{expected:text('甲班')})).status,200);
  assert.equal(state.writes,2);
});

test('an old Notion read after a confirmed save cannot permit another write',async()=>{
  const state=setup();
  assert.equal((await state.submit('甲班')).status,200);
  state.restart();
  state.readSnapshot=original();
  await status(state.submit('乙班'),409,'schedule_pending_confirmation');
  assert.equal(state.writes,1);
  state.readSnapshot=null;
  assert.equal((await state.submit('乙班',{expected:text('甲班')})).status,200);
});

test('a lost or mismatched receipt is fenced across an object restart',async()=>{
  for(const patch of [()=>{throw Error('synthetic transport loss');},()=>Response.json(original())]){
    const state=setup();
    state.patch=patch;
    await status(state.submit('甲班'),503,'schedule_write_unknown');
    state.restart();
    await status(state.submit('乙班'),409,'schedule_pending_confirmation');
    assert.equal(state.writes,1);
    state.page.properties['負責人']=text('甲班');
    delete state.patch;
    assert.equal((await state.submit('乙班',{expected:text('甲班')})).status,200);
  }
});

test('a committed write with a lost receipt rejects stale retries after restart',async()=>{
  const state=setup();
  state.patch=properties=>{
    state.page={...state.page,properties:{...state.page.properties,...properties}};
    throw Error('synthetic acknowledgement loss after commit');
  };
  await status(state.submit('甲班'),503,'schedule_write_unknown');
  state.restart();
  state.readSnapshot=original();
  await status(state.submit('甲班'),409,'schedule_pending_confirmation');
  state.readSnapshot=null;
  await status(state.submit('乙班'),409,'schedule_version_conflict');
  assert.equal(state.writes,1);
  assert.deepEqual(state.page.properties['負責人'],text('甲班'));
});

test('a definitive rejection releases the fence and permits an intentional retry',async()=>{
  const state=setup();
  state.patch=()=>Response.json({object:'error'},{status:400});
  await status(state.submit('甲班'),400,'schedule_write_rejected');
  delete state.patch;
  assert.equal((await state.submit('甲班')).status,200);
  assert.equal(state.writes,2);
});

test('older clients, disallowed roles and wrong source pages never patch Notion',async()=>{
  const state=setup();
  await status(state.submit('甲班',{role:'sales'}),403,'schedule_role_denied');
  await status(state.submit('甲班',{token:''}),401,'schedule_unauthorized');
  await status(state.submit('甲班',{token:'invalid'}),401,'schedule_unauthorized');
  await status(state.submit('甲班',{body:{properties:{'負責人':text('舊版')}}}),428,'schedule_version_required');
  await status(state.submit('甲班',{body:{properties:{'庫存':{number:42}}}}),400,'schedule_invalid_update');
  state.page.parent.database_id='33333333-3333-4333-8333-333333333333';
  await status(state.submit('甲班'),404,'schedule_source_unavailable');
  assert.equal(state.writes,0);
});

test('formal manager records follow one original order across team reply, closure and handover',async t=>{
  const {DatabaseSync}=require('node:sqlite');
  const {randomUUID}=require('node:crypto');
  const {ProductionScheduleGuard}=await import('../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js');
  const database=new DatabaseSync(':memory:');
  t.after(()=>database.close());
  const storage={
    sql:{exec(query,...args){
      const statement=database.prepare(query);
      return /^SELECT\b/i.test(query)?statement.all(...args):statement.run(...args);
    }},
    transactionSync(callback){
      database.exec('BEGIN');
      try{const value=callback();database.exec('COMMIT');return value;}
      catch(error){database.exec('ROLLBACK');throw error;}
    },
  };
  let guard=new ProductionScheduleGuard({storage});
  const day=new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Taipei'}).format(new Date());
  const order={id:randomUUID(),number:'FORMAL-FIXTURE-001',erpStatus:'待領料'};
  const nextOrder={id:randomUUID(),number:'FORMAL-FIXTURE-002',startAt:'2026-12-12T00:00:00.000Z'};
  const source={day,orders:[order],tomorrowOrders:[],nextOrder,updatedAt:new Date().toISOString()};
  async function call(path,role='manager',fields={},status=200){
    const result=await guard.fetch(new Request('https://internal.invalid/manager',{method:'POST',
      body:JSON.stringify({path,role,source,...fields})}));
    const data=await result.json();
    assert.equal(result.status,status,JSON.stringify(data));
    return data;
  }
  const before=await call('/today');
  assert.deepEqual(before.orders,[order]);
  assert.deepEqual(before.cases,[]);
  assert.equal(before.handover,null);
  const create={action:'case-create',day,expectedVersion:0,requestId:randomUUID(),orderId:order.id,
    issue:'原單缺料',owner:'採購',due:day,next:'核對供應商'};
  await call('/record','manager',{command:create,source:{order:null}},404);
  const {record}=await call('/record','manager',{command:create,source:{order}});
  assert.equal(record.actor,'廠長');
  assert.equal((await call('/record','manager',{command:create,source:{order:null}})).duplicate,true);
  assert.deepEqual((await call('/tasks','purchase')).cases,[record]);
  assert.deepEqual((await call('/tasks','warehouse')).cases,[]);
  await call('/task-order','warehouse',{caseId:record.id},404);
  assert.equal((await call('/task-order','purchase',{caseId:record.id})).orderId,order.id);
  const accept={action:'task-accept',day,id:record.id,requestId:randomUUID(),expectedVersion:1};
  await call('/task-reply','warehouse',{command:accept},404);
  assert.equal((await call('/task-reply','purchase',{command:accept})).record.status,'處理中');
  const reply={...accept,action:'task-reply',requestId:randomUUID(),expectedVersion:2,text:'已回覆交期'};
  const replied=(await call('/task-reply','purchase',{command:reply})).record;
  assert.equal(replied.status,'待驗證');
  const handover={action:'handover-save',day,requestId:randomUUID(),expectedVersion:0,
    note:'隔日追蹤採購回覆',openCases:[[record.id,1]],nextOrder};
  await call('/record','manager',{command:handover},409);
  handover.openCases=[[record.id,replied.version]];
  await call('/record','manager',{command:{...handover,nextOrder:null}},409);
  const saved=(await call('/record','manager',{command:handover})).record;
  assert.equal(saved.nextOrderId,nextOrder.id);
  assert.deepEqual(saved.open.map(item=>item.id),[record.id]);
  guard=new ProductionScheduleGuard({storage});
  const readback=await call('/today','vic');
  assert.deepEqual(readback.handover,saved);
  assert.deepEqual(readback.cases,[replied]);
  assert.equal((await call('/record','manager',{command:handover})).duplicate,true);
  const close={...create,action:'case-update',id:record.id,requestId:randomUUID(),expectedVersion:3,
    status:'已結案',evidence:'已核對正式領料憑證'};
  assert.equal((await call('/record','manager',{command:close})).record.status,'已結案');
  assert.equal((await call('/tasks','purchase')).cases[0].status,'已結案');
  assert.deepEqual((await call('/today')).handover,saved);
  assert.deepEqual(database.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'pilot_%'").all(),[]);
});

test('manager list and detail agree on explicit zero reports without exposing shifts on list',()=>{
  const context=vm.createContext({Response,Request,Headers,URL,AbortSignal,TextEncoder,crypto:webcrypto,console});
  vm.runInContext(source,context);
  const order={id,kind:'assembly',erpStatus:'生產中',planned:100};
  const baseline={daily:{quantity:0,activeMs:0,target:25},progress:{quantity:40}};
  assert.equal(context.managerOrder(order,baseline).done,null);
  for(const confirmed of [0,1]){
    const slots={am:{confirmed,due:1},pm:{confirmed:0,due:1}};
    const row=context.managerOrder(order,{...baseline,slotCounts:slots});
    const detail=context.managerOrder(order,{...baseline,shiftReports:slots});
    assert.equal(row.done,confirmed?0:null);
    assert.equal(row.done,detail.done);
    assert.equal(row.cumulative,40);
    assert.equal(row.daily,25);
    assert.equal(row.shiftReports,undefined);
    assert.equal(detail.shiftReports,slots);
  }
});
