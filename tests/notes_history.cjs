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
const auth = { ERP_NOTE_HISTORY_GROUPS: JSON.stringify([{sourceKey: source, canonicalKey: target, mirrorPage: page, secondPage: second}]) };
const original = {notion_page_id: target, actual_notion_page_id: page, body, target_roles:['廠長'], ack_roles:['廠長'], pending_roles:[]};
const historical = id => ({notion_page_id: id, actual_notion_page_id: null, body});
const roles = [{role_name: '廠長', status: 'read', seen_at: readTime, acknowledged_at: readTime}];
const events = [{id: 'test-manager-event', actor_role: '廠長', action: '已讀', comment: '已開啟記事', created_at: readTime}];

function harness({ authorized = true, rows = [original, historical(page), historical(second)] } = {}) {
  const writes = [];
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
    supabaseSingle: async (_, path) => rows.find(row => path.includes('eq.' + row.notion_page_id)),
    supabaseAll: async (_, path) => {
      if (path.includes('/erp_note_replies')) return path.includes(page) ? events : [];
      if (path.includes('/erp_note_assignments')) return path.includes(second) ? [] : roles;
      return rows;
    },
    supabaseFetch: async (_, path, options) => {
      if (!options) return rows;
      writes.push({path,method: options.method, body: JSON.parse(options.body || '{}')});
      return [{...JSON.parse(options.body || '{}'), id: 'erp-db-id'}];
    },
  });
  vm.runInContext(part(worker,'function chunkRows(','async function supabaseAll(') +
    part(worker,'function canonicalNotionId(','// S- customer sales') +
    part(worker,'function normalizeNotesShadowRow(','async function erpSupabaseUsage(') +
    part(worker,'function unauthorizedErpClient(','async function erpReliabilitySummary('),ctx);
  const get = (fn, query) => ctx[fn](new Request('https://offline.invalid/' + query), auth, {});
  const post = (fn, payload) => ctx[fn](new Request('https://offline.invalid/', {
    method:'POST',body:JSON.stringify(payload),
  }), auth, {});
  return {ctx, get, post, writes};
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
  assert.deepEqual(list.rows.map(r=>[r.notion_page_id,!!r.history_read_only]),[[target,false],[page,true],[second,true]]);
  assert.deepEqual(h.writes,[]);
  const conflict = harness({rows:[original,historical(page),historical(second),historical(unexpected)]});
  assert.equal((await conflict.get('erpQualityNoteTarget','?source_key='+encodeURIComponent(source))).status,409);
});

test('shared Notion page only accepts the original Note mirror and the second page rejects old writes', () => {
  const {ctx:h}=harness();
  const prop={properties:{}};
  assert.equal(h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+page,prop,'',''),false);
  assert.equal(h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+page,prop,'notes',page),false);
  assert.equal(h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+second,prop,'notes',target),false);
  assert.equal(h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+page,{archived:true},'notes',target),false);
  assert.equal(h.erpNoteHistoryProxyAllowed(auth,'PATCH','blocks/'+second+'/children',{children:[{}]},'notes',second),false);
  assert.equal(h.erpNoteHistoryProxyAllowed(auth,'PATCH','pages/'+page,prop,'notes',target),true);
  assert.equal(h.erpNoteHistoryProxyAllowed(auth,'PATCH','blocks/'+page+'/children',{children:[{}]},'notes',target),true);
});

test('ordinary body update on the canonical Note preserves established role timestamps', async () => {
  const h=harness();
  const response=await h.post('erpNotesPrimaryWrite',{noteKey:target,item:{
    body:body+'\n追加內容',actualNotionPageId:page,targetRoles:['廠長'],ackRoles:['廠長'],
  }});
  assert.equal(response.status,200);
  assert.deepEqual(h.writes.map(x=>x.path.split('?')[0]),['/rest/v1/erp_notes_shadow']);
});

test('reproduces the release blocker on an ambiguous canonical retry', async () => {
  const h=harness();
  const reply={noteKey:target,item:{body,actualNotionPageId:page,targetRoles:['廠長'],ackRoles:['廠長']},
    event:{actorRole:'廠長',action:'回覆',comment:'測試回覆逾時後續接',createdAt:readTime}};
  // Ignore the first response to model a committed write whose receipt was lost.
  await h.post('erpNotesPrimaryWrite',reply);
  await h.post('erpNotesPrimaryWrite',reply);
  assert.equal(h.writes.filter(x=>x.path==='/rest/v1/erp_note_replies').length,2);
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
