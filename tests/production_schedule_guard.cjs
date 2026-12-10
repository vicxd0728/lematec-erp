const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { webcrypto } = require('node:crypto');

const source = readFileSync(path.join(__dirname, '../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'), 'utf8')
  .replace(/^export default /m, 'globalThis.worker = ')
  .replace(/^import \{[^\n]+\} from '\.\/erp-workstation-core\.mjs';\r?\n/m, '')
  .replace(/^import \{[^\n]+\} from '\.\/erp-staff-outings\.mjs';\r?\n/m, '')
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
