const assert = require('node:assert/strict');
const {test} = require('node:test');
const {DatabaseSync} = require('node:sqlite');
const {randomUUID} = require('node:crypto');

const materials = '43d801b4-a787-4101-bd12-d8b8199385c7';
const employeeDb = '55e54d96-4c08-48a5-b3b7-7ede813abe15';
const title = name => ({properties: {員工姓名: {title: [{plain_text: name}]}}});

test('production can clock outings without acquiring generic note or upload rights; viewer remains read only', async t => {
  const {default: worker} = await import('../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js');
  let calls=0;
  t.mock.method(globalThis,'fetch',async()=>{ calls++; throw Error('unexpected upstream request'); });
  for(const role of ['viewer','production']){
    const form=new FormData();
    form.set('action','notionFileUpload');
    form.set('token','synthetic');
    form.set('role',role);
    const headers={'X-ERP-Role':role};
    const upload=await worker.fetch(new Request('https://example.test/',{method:'POST',headers,body:form}),{});
    assert.equal(upload.status,403);
    const body=JSON.stringify({role,token:'synthetic',method:'PATCH',endpoint:'pages/'+randomUUID(),body:{properties:{}}});
    const edit=await worker.fetch(new Request('https://example.test/',{method:'POST',headers:{...headers,'Content-Type':'application/json'},body}),{});
    assert.equal(edit.status,403);
  }
  assert.equal(calls,0);
});

test('authenticated staff can use the leave roster and share one replay-safe outing per person', async t => {
  const {default: worker, ProductionScheduleGuard} = await import('../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const store = new ProductionScheduleGuard({storage: {
    sql: {exec(query, ...args) {
      const statement = db.prepare(query);
      if (query.startsWith('SELECT')) return {toArray: () => statement.all(...args)};
      statement.run(...args);
    }},
    transactionSync(fn) {
      db.exec('BEGIN');
      try { const result = fn(); db.exec('COMMIT'); return result; }
      catch (error) { db.exec('ROLLBACK'); throw error; }
    },
  }});
  const binding = {
    idFromName(name) {
      assert.equal(name, 'erp-staff-outings:v1:' + employeeDb);
      return name;
    },
    get: () => ({fetch: (url, options) => store.fetch(new Request(url, options))}),
  };
  let rosterFails = false;
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (String(url).endsWith(materials)) return Response.json({object: 'database', id: materials});
    assert.ok(String(url).endsWith(employeeDb + '/query'), url);
    if (rosterFails) return Response.json({object: 'error'}, {status: 503});
    if (JSON.parse(options.body).start_cursor) return Response.json({results: [title('王同事'), title('李同事')]});
    return Response.json({results: [title(' 王同事 '), {...title('已封存'), archived: true}],
      has_more: true, next_cursor: 'page2'});
  });
  let now = Date.parse('2026-12-10T23:57:00+08:00');
  t.mock.method(Date, 'now', () => now);
  const call = (path = '', body, role = 'warehouse', token = 'offline-fixture') => worker.fetch(
    new Request('https://example.test/api/staff-outings' + path, {
      method: body ? 'POST' : 'GET',
      headers: {Authorization: token ? 'Bearer ' + token : '', 'X-ERP-Role': role, 'Content-Type': 'application/json'},
      ...(body ? {body: JSON.stringify(body)} : {}),
    }), {PRODUCTION_SCHEDULE_GUARD: binding});

  assert.equal((await call('', null, 'warehouse', '')).status, 401);
  assert.equal((await call('/roster', null, 'ai')).status, 403);
  assert.equal((await call('?month=2026-12', null, 'ai')).status, 403);
  assert.equal((await call('?month=2026-13')).status, 400);
  assert.equal((await call('?month=2026-12&day=2026-12-01')).status, 400);
  const roster = await call('/roster');
  assert.equal(roster.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(new Set((await roster.json()).employees), new Set(['王同事', '李同事']));
  assert.equal((await call('?day=2026-02-30')).status, 400);
  const start = {type: 'start', id: randomUUID(), employee: '王同事', destination: '客戶拜訪'};
  for(const role of ['vic','manager','sales','warehouse','qc','purchase','production','viewer','ai']){
    assert.equal((await call('/roster', null, role)).status, role==='ai'?403:200, role);
    assert.equal((await call('',null,role)).status, role==='ai'?403:200, role);
    if(['ai','viewer'].includes(role)){
      assert.equal((await call('',start,role)).status,403);
      assert.equal((await call('',{type:'return',id:start.id},role)).status,403);
    }
  }
  assert.equal((await call('', start, 'viewer')).status, 403);
  assert.equal((await call('', {...start, employee: '手動輸入'})).status, 409);
  assert.equal((await call('', {...start, destination: ' '})).status, 400);

  const simultaneous = await Promise.all([call('', start, 'production'), call('', {...start, id: randomUUID()})]);
  assert.deepEqual(simultaneous.map(response => response.status).sort(), [200, 409]);
  const opened = (await simultaneous.find(response => response.ok).json()).record;
  assert.equal(opened.started_at, now);
  assert.equal((await call('', {...start, id: opened.id, destination: '不同去向'})).status, 409);
  const read = async (path = '') => (await call(path, null, 'viewer')).json();
  assert.equal((await read()).active[0].destination, '客戶拜訪');

  now += 6 * 60000;
  assert.equal((await read()).active.length, 1);
  rosterFails = true;
  assert.equal((await call('/roster')).status, 503);
  const end = {type: 'return', id: opened.id};
  const returned = (await (await call('', end, 'sales')).json()).record;
  assert.equal(returned.returned_at - returned.started_at, 6 * 60000);
  now += 60000;
  assert.deepEqual((await (await call('', end)).json()).record, returned);
  assert.equal((await read('?day=2026-12-10')).returned.length, 0);
  assert.deepEqual((await read('?day=2026-12-11')).returned, [returned]);

  rosterFails = false;
  assert.deepEqual((await (await call('', {...start, id: opened.id})).json()).record, returned);
  const next = (await (await call('', {...start, id: randomUUID()})).json()).record;
  assert.equal(next.started_at, now);
  assert.equal(next.returned_at, null);
  await call('', end);
  assert.equal((await read()).active[0].id, next.id);
  assert.deepEqual(await read('?month=2026-12'), {
    month: '2026-12',
    days: [{day: '2026-12-11', count: 1}],
    employees: [{employee: '王同事', count: 1, duration_ms: 6 * 60000}],
  });
  now = Date.parse('2027-01-01T00:00:00+08:00');
  const january = (await (await call('', {type: 'return', id: next.id})).json()).record;
  assert.deepEqual(await read('?month=2027-01'), {
    month: '2027-01',
    days: [{day: '2027-01-01', count: 1}],
    employees: [{employee: '王同事', count: 1, duration_ms: january.returned_at - january.started_at}],
  });
  assert.equal(january.expected_at,null);
  const timed={...start,id:randomUUID(),expected_at:now+60000};
  for(const invalid of [now,now-1,'bad',NaN+'',true,123.5,Number.MAX_SAFE_INTEGER]){
    assert.equal((await call('',{...timed,expected_at:invalid})).status,400);
  }
  const first=(await (await call('',timed)).json()).record;
  assert.equal(first.expected_at,timed.expected_at);
  assert.equal((await call('',{...timed,expected_at:null})).status,409);
  assert.equal((await call('',{...timed,expected_at:now+120000})).status,409);
  now+=90000;
  assert.deepEqual((await (await call('',timed)).json()).record,first,'retry after ETA must read original receipt');
  const active=await read();
  assert.equal(active.active.length,1);
  assert.ok(active.active[0].expected_at<active.serverNow);
  assert.equal((await read('?month=2027-01')).employees[0].count,1,'overdue is not returned');
  const clockOut={type:'return',id:timed.id};
  const closed=(await (await call('',clockOut)).json()).record;
  assert.equal(closed.expected_at,timed.expected_at);
  assert.equal(closed.returned_at,now);
  assert.deepEqual((await (await call('',clockOut)).json()).record,closed);
  assert.equal((await read('?month=2027-01')).employees[0].count,2);
  assert.equal((await read('?frequent=1')).frequent,undefined);
  const frequent=async()=> (await (await call('?frequent=1')).json()).frequent;
  assert.deepEqual(await frequent(),[{employee:'王同事',destination:'客戶拜訪'}]);
  for(const destination of ['銀行','銀行','甲','甲','乙','乙','丙','丙','只去一次']){
    now+=60000;
    const trip={...start,id:randomUUID(),destination};
    assert.equal((await call('',trip)).status,200);
    assert.equal((await call('',{type:'return',id:trip.id})).status,200);
  }
  assert.deepEqual((await frequent()).map(r=>r.destination),['客戶拜訪','丙','乙']);
  now+=91*86400000;
  assert.deepEqual(await frequent(),[]);
  assert.equal((await read('?month=2026-12')).days.length, 1);
});
