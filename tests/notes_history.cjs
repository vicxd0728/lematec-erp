const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const worker = fs.readFileSync('cloudflare-worker-green-wave-c22f-FULL-UPDATED.js', 'utf8');
const html = fs.readFileSync('index.html', 'utf8');
const part = (s, start, end) => s.slice(s.indexOf(start), s.indexOf(end));
const target = '10000000-0000-4000-8000-000000000001';
const page = '20000000-0000-4000-8000-000000000002';
const second = '30000000-0000-4000-8000-000000000003';
const unexpected = '40000000-0000-4000-8000-000000000004';
const source = 'bridge:factory:quality:TEST-ITEM';
const body = '來源識別：' + source;
const readTime = '2026-11-13T00:31:16.748+00:00';
const revision = '2026-12-08T00:00:00Z';
const auth = { ERP_NOTE_HISTORY_GROUPS: JSON.stringify([{sourceKey: source, canonicalKey: target, mirrorPage: page, secondPage: second}]) };
const original = {notion_page_id: target, actual_notion_page_id: page, body, updated_at:revision,
  target_roles:['廠長'], ack_roles:['廠長'], pending_roles:[]};
const historical = id => ({notion_page_id: id, actual_notion_page_id: null, body});
const roles = [{role_name: '廠長', status: 'read', seen_at: readTime, acknowledged_at: readTime}];
const events = [{id: 'test-manager-event', actor_role: '廠長', action: '已讀', comment: '已開啟記事', created_at: readTime}];

function harness({ authorized = true, rows = [original, historical(page), historical(second)], env = auth } = {}) {
  const writes = [];
  const receipts = new Map();
  const ctx = vm.createContext({
    Request, Response, URL, URLSearchParams,
    cleanText: value => String(value ?? '').trim(),
    erpClientAuthorized: async () => authorized,
    getSupabaseInventoryContext: async () => ({organization: {id: 'isolated-org'}}),
    taipeiISOString: () => '2026-12-08T04:00:00Z',
    sha256Short: async () => 'isolated-fingerprint',
    respOK: (_, data) => Response.json(data),
    resp400: (_, error) => Response.json({error}, {status: 400}),
    resp500: (_, error) => Response.json({error}, {status: 500}),
    jh: () => ({}),
    supabaseSingle: async (_, path) => {
      if(path.includes('/erp_note_operation_receipts')) {
        const params=new URL(path,'https://offline.invalid').searchParams;
        return receipts.get(params.get('operation_key').slice(3));
      }
      return rows.find(row => path.includes('eq.' + row.notion_page_id));
    },
    aiNotionRead: async (_, endpoint) => {
      if(endpoint==='blocks/'+unexpected)return {parent:{page_id:second}};
      if(endpoint==='blocks/'+target)return {parent:{workspace:true}};
      return null;
    },
    supabaseAll: async (_, path) => {
      if (path.includes('/erp_note_replies')) return path.includes(page) ? events : [];
      if (path.includes('/erp_note_assignments')) return path.includes(second) ? [] : roles;
      return rows;
    },
    supabaseFetch: async (_, path, options) => {
      if (!options) return rows;
      writes.push({path,method: options.method, body: JSON.parse(options.body || '{}')});
      if(path.includes('/rpc/erp_protected_note_write')){
        const params=JSON.parse(options.body);
        const prior=receipts.get(params.p_operation_key);
        if(prior)return {...prior,row:original,replayed:true};
        const result={status:'recorded',operation_key:params.p_operation_key,event_id:'one-event',revision,recorded_at:readTime};
        receipts.set(params.p_operation_key,result);
        return {...result,row:original,replayed:false};
      }
      return [{...JSON.parse(options.body || '{}'), id: 'erp-db-id'}];
    },
  });
  vm.runInContext(part(worker,'function chunkRows(','async function supabaseAll(') +
    part(worker,'function canonicalNotionId(','// S- customer sales') +
    part(worker,'function normalizeNotesShadowRow(','async function erpSupabaseUsage(') +
    part(worker,'function unauthorizedErpClient(','async function erpReliabilitySummary('),ctx);
  const get = (fn, query) => ctx[fn](new Request('https://offline.invalid/' + query), env, {});
  const post = (fn, payload) => ctx[fn](new Request('https://offline.invalid/', {
    method:'POST',body:JSON.stringify(payload),
  }), env, {});
  return {ctx, get, post, writes, receipts};
}

test('historical ERP edit, reply, mark-read, complete, archive and retry cannot write', async () => {
  const h = harness();
  for (const id of [page, second, page.replaceAll('-','').toUpperCase()]) {
    for (const operation of ['upsert', 'reply', 'ack', 'complete', 'archive', 'upsert']) {
      const response = await h.post('erpNotesPrimaryWrite', {operation,noteKey:id,item:{body},event:{action:'已讀'}});
      assert.equal(response.status, 409);
    }
    assert.equal((await h.post('erpNotesShadowDelete',{notionPageId:id})).status,409);
    const job = {dedupe_key:'notes_notion:'+id,module:'notes_notion',action:'upsert',payload:{task:{noteKey:id}}};
    assert.equal((await h.post('erpMirrorJobEnqueue',{job})).status,409);
    assert.equal((await h.post('erpMirrorJobFail',{dedupe_key:job.dedupe_key})).status,409);
    assert.equal((await h.post('erpMirrorJobComplete',{dedupe_key:job.dedupe_key})).status,409);
  }
  const alias = await h.post('erpNotesPrimaryWrite',{noteKey:target,item:{notion_page_id:page,body}});
  assert.equal(alias.status,409);
  const copy = await h.post('erpNotesPrimaryWrite',{noteKey:unexpected,item:{body}});
  assert.equal(copy.status,409);
  const backfill = await h.post('erpNotesShadowSync',{items:[{notionPageId:page,body},{notionPageId:second,body}]});
  assert.equal((await backfill.json()).saved,0);
  assert.deepEqual(h.writes,[]);
});

test('both old pages and exact timestamped events are readable at original IDs without writes', async () => {
  const h = harness();
  for (let repeat=0;repeat<2;repeat++) {
    const before = await (await h.get('erpNoteHistoryRead','?id='+page)).json();
    const other = await (await h.get('erpNoteHistoryRead','?id='+second)).json();
    assert.equal(before.notion_page_id,page);
    assert.deepEqual(before.events,events);
    assert.deepEqual(before.assignments,roles);
    assert.equal(other.notion_page_id,second);
    assert.deepEqual(other.events,[]);
  }
  assert.deepEqual(h.writes,[]);
  assert.equal((await harness({authorized:false}).get('erpNoteHistoryRead','?id='+page)).status,401);
});

test('scheduler target is the declared canonical ID, with the history still listed', async () => {
  const h = harness();
  const data = await (await h.get('erpQualityNoteTarget','?source_key='+encodeURIComponent(source))).json();
  assert.equal(data.note_key,target);
  const list = await (await h.get('erpNotesShadowList','')).json();
  assert.deepEqual(list.rows.map(r=>[r.notion_page_id,!!r.history_read_only,!!r.history_protected]),[[target,false,true],[page,true,false],[second,true,false]]);
  assert.deepEqual(h.writes,[]);
  const conflict = harness({rows:[original,historical(page),historical(second),historical(unexpected)]});
  assert.equal((await conflict.get('erpQualityNoteTarget','?source_key='+encodeURIComponent(source))).status,409);
});

test('both original Notion pages and their children reject edits even from the current Note', async () => {
  const {ctx:h}=harness();
  const prop={properties:{}};
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+page,prop,'','token'),false);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+page,prop,page,'token'),false);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+second,prop,target,'token'),false);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+page,{archived:true},target,'token'),false);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'PATCH','blocks/'+second+'/children',{children:[{}]},second,'token'),false);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+page,prop,target,'token'),false);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'PATCH','blocks/'+page+'/children',{children:[{}]},target,'token'),false);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'DELETE','blocks/'+unexpected,null,target,'token'),false);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'POST','pages',{parent:{page_id:unexpected}},target,'token'),false);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+unexpected,prop,'','token'),true);
  assert.equal(await h.erpNoteHistoryProxyAllowed(auth,'PATCH','blocks/'+target+'/children',{children:[{}]},'','token'),true);
});

test('canonical Note changes use only the scoped atomic RPC', async () => {
  const h=harness();
  const response=await h.post('erpNotesPrimaryWrite',{noteKey:target,operation_key:'body-1',expected_revision:revision,item:{
    body:body+'\n追加內容',actualNotionPageId:page,targetRoles:['廠長'],ackRoles:['廠長'],
  }});
  assert.equal(response.status,200);
  assert.deepEqual(h.writes.map(x=>x.path.split('?')[0]),['/rest/v1/rpc/erp_protected_note_write']);
  assert.equal((await response.json()).row.history_protected,true);
});

test('reversible hold keeps history readable and refuses a canonical write', async () => {
  const env={ERP_NOTE_HISTORY_GROUPS:JSON.stringify(JSON.parse(auth.ERP_NOTE_HISTORY_GROUPS)
    .map(group=>({...group,holdWrites:true})))};
  const h=harness({env});
  assert.equal((await (await h.get('erpQualityNoteTarget','?source_key='+encodeURIComponent(source))).json()).write_paused,true);
  assert.equal((await h.get('erpNoteHistoryRead','?id='+page)).status,200);
  const rest=await h.post('erpNotesPrimaryWrite',{noteKey:target,operation_key:'pause-1',expected_revision:revision,
    item:{body,actualNotionPageId:page}});
  assert.equal(rest.status,409);
  assert.deepEqual(h.writes,[]);
});

test('lost canonical response: GET discovers the exact receipt, and same-key retry replays it', async () => {
  const h=harness();
  const reply={noteKey:target,operation_key:'reply-1',expected_revision:revision,
    item:{body,actualNotionPageId:page,targetRoles:['廠長'],ackRoles:['廠長']},
    event:{actorRole:'廠長',action:'回覆',comment:'測試回覆逾時後續接',createdAt:readTime}};
  const url='?note_key='+target+'&operation_key=reply-1';
  assert.equal((await (await h.get('erpNoteOperationReceipt',url)).json()).status,'unknown');
  await h.post('erpNotesPrimaryWrite',reply);
  const receipt=await (await h.get('erpNoteOperationReceipt',url)).json();
  assert.equal(receipt.event_id,'one-event');
  assert.equal((await (await h.post('erpNotesPrimaryWrite',reply)).json()).replayed,true);
  assert.equal(h.receipts.size,1);
  assert.equal((await h.post('erpNotesPrimaryWrite',{...reply,operation_key:''})).status,428);
  assert.equal((await h.post('erpNotesPrimaryWrite',{...reply,operation_key:source})).status,428);
  assert.equal(h.writes.filter(x=>x.path==='/rest/v1/erp_note_replies').length,0);
});

test('opening history from the existing Notes UI fetches history and never marks it read', async () => {
  const record = {id:page,historyReadOnly:true,body,title:'測試歷史',pendingRoles:'廠長',targetRoles:['廠長']};
  const box={},modal={};
  const calls=[];
  const ctx = vm.createContext({
    notes:[record],_notesReadSource:'Supabase',ROLE:'manager',loginRoleLabel:()=> '廠長',
    canWriteNotes:()=>true,noteSplitList:s=>s?s.split('、'):[],noteRelationSummary:()=>'',formatNoteThread:()=>'',escapeHtml:s=>String(s??''),
    noteNotionPageUrl:id=>'https://offline.invalid/'+id,openSharedModal:()=>{},loadNoteAttachments:id=>calls.push('attachments:'+id),
    document:{getElementById:id=>id==='modalInner'?modal:box},
    notesShadowRequest:async url=>{calls.push(url);return {events,assignments:roles};},
    markNoteRead:async()=>{calls.push('unexpected write');return true;},
  });
  vm.runInContext(part(html,'function noteIsDone(','function getNoteFilters(')+
    part(html,'async function loadNoteHistory(','async function resyncNoteCustomer('),ctx);
  await ctx.openNoteDetail(page);
  await ctx.openNoteDetail(page);
  assert.match(modal.innerHTML,/歷史唯讀/);
  assert.doesNotMatch(modal.innerHTML,/onclick="(?:openEditNote|openNoteReply|completeNote)/);
  assert.match(box.innerHTML,new RegExp(readTime.replace(/[.+]/g,'\\$&')));
  assert.deepEqual(calls,['/api/notes/history?id='+page,'attachments:'+page,'/api/notes/history?id='+page,'attachments:'+page]);
});

test('unknown browser result retains the operation key and retry only reads the old receipt', async () => {
  const record={id:target,noteRevision:revision,historyProtected:true};
  const store=new Map(), calls=[];
  let recorded=false;
  const ctx=vm.createContext({
    URLSearchParams,crypto:{randomUUID:()=> 'synthetic-operation'},notes:[record],
    mapNotesShadowRow:row=>({id:row.notion_page_id,noteRevision:row.updated_at}),
    localStorage:{getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)},
    notesShadowRequest:async endpoint=>{
      calls.push(endpoint);
      if(endpoint==='/api/notes/write')throw new Error('synthetic interrupted response');
      if(!recorded)return {status:'unknown'};
      return {status:'recorded',operation_key:'synthetic-operation',row:original};
    },
  });
  vm.runInContext(part(html,'function protectedNoteStorageKey(','async function writeNotePrimary('),ctx);
  await assert.rejects(ctx.writeProtectedNote(record,{}),/結果待核對/);
  assert.equal(store.size,1);
  await assert.rejects(ctx.writeProtectedNote(record,{}),/仍待核對/);
  recorded=true;
  await assert.rejects(ctx.writeProtectedNote(record,{}),/上次送出成功/);
  assert.equal(calls.filter(x=>x==='/api/notes/write').length,1);
  assert.equal(calls.filter(x=>x.startsWith('/api/notes/operation-receipt?')).length,3);
  assert.equal(store.size,0);
});
