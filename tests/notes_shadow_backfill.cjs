const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const vm = require('node:vm');

const root = path.join(__dirname, '..');
const worker = fs.readFileSync(path.join(root, 'cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'), 'utf8');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
const primaryKey = '10000000-0000-4000-8000-000000000001';
const mirrorId = '20000000-0000-4000-8000-000000000002';
const newId = '30000000-0000-4000-8000-000000000003';
const org = 'synthetic-org';
const toCompact = id => id.replace(/-/g, '');
const snippet = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end));

function harness(initialRows, { failRead = false } = {}) {
  const rows = structuredClone(initialRows);
  let posts = 0;
  const ctx = vm.createContext({
    Request, URLSearchParams,
    erpClientAuthorized: async () => true,
    getSupabaseInventoryContext: async () => ({ organization: { id: org } }),
    cleanText: value => String(value ?? '').trim(),
    taipeiISOString: () => '2026-12-08T03:00:00Z',
    sha256Short: async () => 'synthetic-hash',
    respOK: (cors, data) => Response.json(data),
    resp500: (cors, error) => Response.json({ error }, { status: 500 }),
    supabaseFetch: async (_env, endpoint, options) => {
      const params = new URL(endpoint, 'https://test.invalid').searchParams;
      if (!options) {
        if (failRead) throw new Error('synthetic read unavailable');
        assert.equal(params.get('organization_id'), `eq.${org}`);
        assert.equal(params.has('archived_at'), false);
        assert.equal(params.get('select'), 'notion_page_id,actual_notion_page_id');
        const [keys, mirrors] = [...params.get('or').matchAll(/\.in\.\(([^)]*)\)/g)]
          .map(([, values]) => JSON.parse(`[${values}]`));
        return rows.filter(row => row.organization_id === org &&
          (keys.includes(row.notion_page_id) || mirrors.includes(row.actual_notion_page_id)));
      }
      posts++;
      assert.equal(options.method, 'POST');
      assert.equal(params.get('on_conflict'), 'organization_id,notion_page_id');
      assert.equal(options.headers.Prefer, 'resolution=ignore-duplicates,return=representation');
      const saved = [];
      for (const row of JSON.parse(options.body)) {
        if (rows.some(existing => existing.organization_id === row.organization_id &&
          existing.notion_page_id === row.notion_page_id)) continue;
        rows.push(row);
        saved.push({ id: 'synthetic-row', notion_page_id: row.notion_page_id });
      }
      return saved;
    },
  });
  vm.runInContext(
    snippet(worker, 'function chunkRows(', 'async function sha256Short(') +
    snippet(worker, 'function canonicalNotionId(', '// S- customer sales') +
    snippet(worker, 'function normalizeNotesShadowRow(', 'async function erpNotesShadowList('),
    ctx
  );
  return {
    rows,
    posts: () => posts,
    sync: items => ctx.erpNotesShadowSync(new Request('https://test.invalid/api/notes/shadow/sync', {
      method: 'POST', body: JSON.stringify({ items }),
    }), {}, {}),
  };
}

const original = {
  organization_id: org,
  notion_page_id: primaryKey,
  actual_notion_page_id: toCompact(mirrorId),
  body: '完整的原始 ERP 正文',
  replies: '原回覆',
  ack_roles: ['品管'],
  pending_roles: ['業務'],
  attachment_count: 2,
};
const fallback = { notionPageId: mirrorId, body: 'Notion 摘錄' };

test('an already-bound Notion page cannot insert an alias or overwrite its ERP note', async () => {
  const h = harness([original]);
  const result = await (await h.sync([fallback, { ...fallback, notionPageId: primaryKey }])).json();
  assert.equal(result.saved, 0);
  assert.equal(result.skipped, 2);
  assert.equal(h.posts(), 0);
  assert.deepEqual(h.rows, [original]);
});

test('a previously archived alias stays archived and a mixed batch inserts only the missing page', async () => {
  const archived = { organization_id: org, notion_page_id: mirrorId, archived_at: '2026-12-06' };
  const otherOrg = { ...original, organization_id: 'other-org', actual_notion_page_id: newId };
  const h = harness([original, archived, otherOrg]);
  const batch = [fallback, { notionPageId: newId, body: 'First snapshot' },
    { notionPageId: toCompact(newId), body: 'Second snapshot' }];
  const first = await (await h.sync(batch)).json();
  const retry = await (await h.sync(batch)).json();
  assert.deepEqual([first.saved, first.skipped, retry.saved, retry.skipped], [1, 2, 0, 3]);
  assert.deepEqual(h.rows.slice(0, 3), [original, archived, otherOrg]);
  assert.equal(h.rows[3].body, 'First snapshot');
  assert.equal(h.posts(), 1);
});

test('an archived note blocks its mirror from reviving it without an alias row', async () => {
  const archived = { ...original, archived_at: '2026-12-06' };
  const h = harness([archived]);
  assert.equal((await (await h.sync([fallback])).json()).saved, 0);
  assert.equal(h.posts(), 0);
  assert.deepEqual(h.rows, [archived]);
});

test('parallel retries of a new page with alternate UUID formats create only one row', async () => {
  const h = harness([]);
  const responses = await Promise.all([h.sync([{ notionPageId: newId }]),
    h.sync([{ notionPageId: toCompact(newId).toUpperCase() }])]);
  const results = await Promise.all(responses.map(response => response.json()));
  assert.deepEqual(results.map(result => result.saved).sort(), [0, 1]);
  assert.equal(h.rows.length, 1);
  assert.equal(h.rows[0].notion_page_id, newId);
});

test('a failed identity lookup stops before any backfill write', async () => {
  const h = harness([], { failRead: true });
  const result = await h.sync([fallback]);
  assert.equal(result.status, 500);
  assert.equal(h.posts(), 0);
});

test('the health comparison reads the original ERP row and still exposes a historical duplicate', () => {
  const ctx = vm.createContext({ noteShadowPayload: n => n });
  vm.runInContext(snippet(html, 'function compareNotesShadow(', 'async function syncNotesShadow('), ctx);
  const source = [{ id: mirrorId, pendingRoles: [], title: 'Original' }];
  const formal = { notion_page_id: primaryKey, actual_notion_page_id: toCompact(mirrorId), title: 'Original' };
  const duplicate = { notion_page_id: mirrorId, title: 'Truncated copy' };
  assert.equal(ctx.compareNotesShadow(source, [formal]).ok, true);
  const audit = ctx.compareNotesShadow(source, [duplicate, formal]);
  assert.equal(audit.missingCount, 0);
  assert.equal(audit.mismatchCount, 0);
  assert.equal(audit.extraCount, 1);
  assert.equal(audit.extra[0], toCompact(mirrorId));
});
