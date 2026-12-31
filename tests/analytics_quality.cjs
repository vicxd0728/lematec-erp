const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const dateStart = html.indexOf('function taipeiDateKey(');
const dateEnd = html.indexOf('function orderProductName(', dateStart);
const start = html.indexOf('function analyticsRange()');
const end = html.indexOf('function renderStockLog()', start);
assert(dateStart >= 0 && dateEnd > dateStart && start >= 0 && end > start, 'date and analytics modules exist');

function makeContext(overrides = {}) {
  // Historical fixtures must not expire when CI crosses a date/time-zone boundary.
  class FixtureDate extends Date {
    constructor(...args) { super(...(args.length ? args : ['2026-09-26T04:00:00Z'])); }
    static now() { return Date.parse('2026-09-26T04:00:00Z'); }
  }
  const ctx = vm.createContext({
    Date: FixtureDate,
    window: { corders: [], _ANALYTICS_RANGE: '30', _cordersLoaded: true, _coreLoaded: true },
    document: { getElementById: () => null }, CURRENT_TAB: 'dashboard',
    orders: [], mats: [], boms: [], stockLogs: [],
    DATA_LOAD_MODE: { corders: 'recent', stocklog: 'recent' },
    DATA_LOAD_COUNT: { corders: 0, stocklog: 0 },
    DATA_LOAD_DAYS: { corders: 30, stocklog: 30 },
    stockLogLoadError: '',
    stockLogHasMore: false,
    _bomDataSource: 'supabase',
    escapeHtml: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;'),
    todayStr: () => '2026-09-26',
    isFresh: () => false,
    stockLogIsInventoryMove: () => true,
    stockLogDisplayName: row => row.matCode || row.material_name || '—',
    buildStockLogAuditReport: () => ({ issues: [], errors: 0, warnings: 0 }),
    isShopeeProductionOrder: row => row.orderType === 'shopee' || row.customer === '蝦皮',
    isSfgProductionOrder: row => row.orderType === 'sfg' || row.customer === '組立單',
    ...overrides,
  });
  ctx.window._coreLoaded ??= true;
  vm.runInContext(html.slice(dateStart, dateEnd), ctx);
  vm.runInContext(html.slice(html.indexOf('function orderNeedsPicking('),html.indexOf('function floorWorkOrderLink(')),ctx);vm.runInContext(html.slice(start, end), ctx);
  return ctx;
}

test('pending-production metric and its destination use the same status group',()=>{
 const f={};const ctx=makeContext({orders:[{status:'待排程'},{status:'生產中'},{status:'待檢驗'},{status:'待出貨'},{status:'已完成'}],getOrderFilters:()=>f,setOrderSearchDraft:()=>{},switchTab:()=>{}});
 const markup=ctx.renderAnalytics();
 const card=markup.match(/<div class="kpi-card"[^>]+production-active[\s\S]*?<\/div>\s*<\/div>/);
 assert.ok(card);assert.match(card[0],/待排程／生產中/);assert.match(card[0],/>2<\/b>/);
 ctx.analyticsGo('orders','status','production-active');assert.equal(f.status,'production-active');assert.equal(f.date,'0');assert.equal(f.q,'');
});

test('analytics drilldowns reset logistics and keep visible search text aligned with applied query',()=>{
 const ctx=makeContext({switchTab:()=>{}});Object.assign(ctx.window,{_CO_SHIP:'OLD',_corderPage:8,_STOCKLOG_FILTERS:{q:'OLD',draft:'OLD',page:9}});
 ctx.analyticsGo('corders','product','S-QA');assert.equal(ctx.window._CO_Q,'S-QA');assert.equal(ctx.window._CO_Q_DRAFT,'S-QA');assert.equal(ctx.window._CO_SHIP,'');assert.equal(ctx.window._corderPage,1);
 ctx.analyticsGo('stocklog','sku','Y-QA');assert.equal(ctx.window._STOCKLOG_FILTERS.q,'Y-QA');assert.equal(ctx.window._STOCKLOG_FILTERS.draft,'Y-QA');assert.equal(ctx.window._STOCKLOG_FILTERS.page,1);
});

test('first analytics entry loads its default range even when other tabs preloaded short-range arrays', async () => {
  const start = html.indexOf('function renderTab(tab)');
  const end = html.indexOf('\nfunction taipeiDateKey(', start);
  assert(start >= 0 && end > start);
  const host = { innerHTML: '' };
  const calls = [];
  const ctx = makeContext({
    window: { _analyticsLoadAttempted: false, _coreLoaded:false },
    document: { getElementById: () => host },
    CURRENT_TAB: 'analytics',
    analyticsDataReady: () => true,
    loadCoreEssentials: async () => { calls.push('load-default-range'); },
    loadCorders: async()=>{}, loadStockLog: async()=>{},
  });
  vm.runInContext(html.slice(html.indexOf('function orderNeedsPicking('),html.indexOf('function floorWorkOrderLink(')),ctx);vm.runInContext(html.slice(start, end), ctx);
  ctx.renderAnalytics=()=>'<section>90-day analysis</section>';
  ctx.loadAnalyticsFormalMovements=async()=>[];
  ctx.renderTab('analytics');
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(calls, ['load-default-range']);
  assert.equal(host.innerHTML, '<section>90-day analysis</section>');
  assert.equal(ctx.window._analyticsLoadAttempted,true);
  ctx.renderTab('analytics');
  assert.deepEqual(calls, ['load-default-range']);
});

test('analytics date range uses order creation date, never deadline or ship date', () => {
  const ctx = makeContext();
  const rows = [
    { created: '2026-08-01', deadline: '2026-09-25', shipDate: '2026-09-20' },
    { created: '2026-09-25', deadline: '2026-10-01' },
  ];
  assert.deepEqual(rows.map(row => ctx.analyticsWithinRange(row, '30', 'created')), [false, true]);
});

test('date-limited analytics excludes undated records while all-history retains them', () => {
  const ctx = makeContext();
  const row = { qty: 3 };
  assert.equal(ctx.analyticsWithinRange(row, '30', 'created'), false);
  assert.equal(ctx.analyticsWithinRange(row, 'all', 'created'), true);
});

test('selecting 90 days expands both C-end and inventory-movement source queries', async () => {
  const ctx = makeContext();
  ctx.document = { getElementById: () => ({ innerHTML: '' }) };
  ctx.CURRENT_TAB = 'dashboard';
  const calls = [];
  ctx.loadCorders = async options => { calls.push(['corders', options.days, options.skipAutoComplete]); ctx.DATA_LOAD_DAYS.corders = options.days; };
  ctx.loadStockLog = async options => { calls.push(['stocklog', options.days]); ctx.DATA_LOAD_DAYS.stocklog = options.days; };
  await ctx.setAnalyticsRange('90');
  assert.equal(calls.map(x => `${x[0]}:${x[1]}:${x[2]??false}`).sort().join(','), 'corders:90:true,stocklog:90:false');
});

test('analytics initial source load skips automatic C-end status writes', async () => {
  const ctx = makeContext({ window: { corders: [], _ANALYTICS_RANGE: '30', _cordersLoaded: false } });
  const options = [];
  ctx.loadCorders = async value => options.push(value);
  ctx.loadStockLog = async () => {};
  await ctx.loadAnalyticsData();
  assert.equal(options[0].skipAutoComplete, true);
});

test('completion-rate denominator excludes cancelled orders', () => {
  const ctx = makeContext();
  const rows = [{ status: '已完成' }, { status: '生產中' }, { status: '取消' }, { status: '已取消' }];
  const countable = rows.filter(ctx.analyticsIsCountableOrder);
  assert.equal(countable.length, 2);
});

test('current overdue backlog remains visible when its order predates the selected period', () => {
  const ctx = makeContext({ orders: [
    { status: '生產中', created: '2026-07-01', deadline: '2026-08-01', qty: 1 },
  ] });
  const result = ctx.buildOperationsAnalytics();
  assert.equal(result.orderRows.length, 0);
  assert.equal(result.overdue.length, 1);
});

test('C-end shipped quantity excludes orders that are still shipping or cancelled', () => {
  const ctx = makeContext({
    window: { corders: [
      { status: '已完成', qty: 4, created: '2026-09-20' },
      { status: '部分退貨', qty: 3, created: '2026-09-20' },
      { status: '出貨中', qty: 8, created: '2026-09-20' },
      { status: '已取消', qty: 9, created: '2026-09-20' },
    ], _ANALYTICS_RANGE: '30', _cordersLoaded: true },
  });
  assert.equal(ctx.buildOperationsAnalytics().cSoldQty, 7);
});

test('internal assembly and Shopee rows are separated from customer ranking', () => {
  const ctx = makeContext({ orders: [
    { customer: '甲客戶', status: '待排程', created: '2026-09-20', qty: 2 },
    { customer: '組立單', status: '待排程', created: '2026-09-20', qty: 1 },
    { customer: '蝦皮', status: '待排程', created: '2026-09-20', qty: 1 },
  ] });
  const result = ctx.buildOperationsAnalytics();
  assert.equal([...result.customerTotals.keys()].join(','), '甲客戶');
  assert.equal([...result.orderCategoryTotals.entries()].map(([key, value]) => `${key}:${value}`).join(','), '組立單:1,蝦皮:1');
});

test('operations analytics includes a source-backed order creation trend and load scope', () => {
  const ctx = makeContext();
  const markup = ctx.renderAnalytics();
  assert.match(markup, /訂單建立趨勢/);
  assert.match(markup, /依建立日期/);
  assert.match(markup, /C端.*已載入.*筆/);
  assert.match(markup, /異動.*已載入.*筆/);
});

test('operations views separate decisions, material model, C-end and data quality', () => {
  const ctx = makeContext();
  const overview = ctx.renderAnalytics();
  assert.match(overview, /現在要處理/);
  assert.match(overview, /訂單建立趨勢/);
  assert.doesNotMatch(overview, /id="analytics-materials"/);
  assert.doesNotMatch(overview, /C端退貨原因/);
  ctx.setAnalyticsView('materials');
  const materials = ctx.renderAnalytics();
  assert.match(materials, /id="analytics-materials"/);
  assert.match(materials, /已開未領/);
  assert.doesNotMatch(materials, /訂單建立趨勢/);
  ctx.setAnalyticsView('corders');
  assert.match(ctx.renderAnalytics(), /C端退貨原因/);
  ctx.setAnalyticsView('quality');
  assert.match(ctx.renderAnalytics(), /生產／組立單 BOM 風險/);
  assert.equal(ctx.analyticsRange(), '30');
});

test('empty or failed movement source never reports a healthy audit or replenishment', () => {
  const empty = makeContext();
  const emptyMarkup = empty.renderAnalytics();
  assert.match(emptyMarkup, /選定期間沒有異動紀錄，尚不能判定/);
  assert.doesNotMatch(emptyMarkup, /異動紀錄稽核正常/);
  assert.doesNotMatch(emptyMarkup, /補料優先[\s\S]{0,180}>正常</);

  const failed = makeContext({ stockLogLoadError: '暫時無法連線' });
  const failedMarkup = failed.renderAnalytics();
  assert.match(failedMarkup, /異動資料載入失敗，請重新整理/);
  assert.doesNotMatch(failedMarkup, /異動紀錄稽核正常/);
});

test('partial movement coverage is labeled as unverified even when cached rows exist', () => {
  const ctx = makeContext({
    DATA_LOAD_DAYS: { corders: 30, stocklog: 30 },
    stockLogs: [{ date: '2026-09-20', type: '領料', qty: -1, matCode: 'Y-TEST' }],
    window: { corders: [], _ANALYTICS_RANGE: '90', _cordersLoaded: true },
  });
  assert.match(ctx.renderAnalytics(), /異動資料未涵蓋完整選定期間，請重新載入/);
});

test('a capped movement result never claims full-period audit coverage', () => {
  const ctx = makeContext({ stockLogHasMore: true });
  assert.match(ctx.renderAnalytics(), /異動資料未涵蓋完整選定期間，請重新載入/);
});

test('all-data view warns when one source has not completed its full-history load', () => {
  const ctx = makeContext({
    window: { corders: [], _ANALYTICS_RANGE: 'all', _cordersLoaded: true },
    DATA_LOAD_MODE: { corders: 'recent', stocklog: 'all' },
  });
  assert.match(ctx.renderAnalytics(), /歷史資料載入尚未完整/);
});

test('all-history trend preserves empty months instead of implying continuous volume', () => {
  const ctx = makeContext();
  const trend = ctx.analyticsTrendData([
    { created: '2026-01-05' },
    { created: '2026-03-05' },
  ], [], 'all');
  assert.equal(trend.map(x => `${x.key}:${x.formal}`).join(','), '2026-01:1,2026-02:0,2026-03:1');
});

test('BOM-risk metric counts all matching materials while retaining a bounded drilldown sample', () => {
  const mats = Array.from({ length: 11 }, (_, i) => ({ id: `m${i}`, code: `SKU-${i}`, stock: 5, safe: 2 }));
  const orders = mats.map((mat, i) => ({ id: `o${i}`, created: '2026-09-20', orderType: 'sfg', customer: `客戶${i}`, matCode: mat.code, qty: 1, status: '待排程' }));
  const ctx = makeContext({ mats, orders, boms: [], stockLogs: [] });
  const result = ctx.buildOperationsAnalytics();
  assert.equal(result.noBomFinishedCount, 11);
  assert.equal(result.noBomFinished.length, 8);
  ctx.window._analyticsView = 'quality';
  assert.match(ctx.renderAnalytics(), /生產／組立單 BOM 風險[\s\S]*?11/);
});

test('consumption coverage keeps unknown balances distinct and estimates known-stock days', () => {
  const ctx = makeContext({
    mats: [
      { id: 'a', code: 'SKU-A', stock: 60, safe: 10 },
      { id: 'b', code: 'SKU-B', stock: null, safe: 10 },
    ],
    stockLogs: [
      { date: '2026-09-20', type: '領料', qty: -30, matCode: 'SKU-A' },
      { date: '2026-09-20', type: '領料', qty: -15, matCode: 'SKU-B' },
    ],
  });
  const result = ctx.buildOperationsAnalytics();
  const known = result.consumptionCoverage.find(row => row.sku === 'SKU-A');
  const unknown = result.consumptionCoverage.find(row => row.sku === 'SKU-B');
  assert.equal(known.averageDailyUse, 1);
  assert.equal(known.coverDays, 60);
  assert.equal(unknown.stock, null);
  assert.equal(unknown.stockState, 'unknown');
  assert.equal(unknown.coverDays, null);
  assert.equal(result.stockUnknownCount, 1);
});

test('analytics inventory drilldown does not hide an in-stock SKU or falsify unknown stock', () => {
  const ctx = makeContext({
    mats: [{ id: 'a', code: 'SKU-A' }],
    normalizeSearchText: value => String(value || '').trim().toUpperCase(),
    switchTab: () => {},
  });
  ctx.analyticsGo('inventory', 'sku', 'SKU-A');
  assert.equal(ctx.window._invState.stockStatus, 'all');
  assert.equal(ctx.window._invState.q, 'SKU-A');
  assert.equal(ctx.window._invState.selectedId, 'a');
  ctx.analyticsGo('inventory', 'unknown', '庫存數值待確認');
  assert.equal(ctx.window._invState.stockStatus, 'unknown');
  assert.equal(ctx.window._invState.q, '');
});

test('action insight counts only assessable pending customer orders and exposes overdue shortages', () => {
  const ctx = makeContext({
    orders: [
      { id: 'o1', no: 'ORD-1', productId: 'm1', qty: 10, status: '待排程', deadline: '2026-09-20', created: '2026-09-16' },
      { id: 'o2', no: 'ORD-2', productId: 'm1', qty: 2, status: '待排程', deadline: '2026-10-02', created: '2026-09-18' },
      { id: 'o3', no: 'ORD-3', productId: 'm2', qty: 2, status: '待排程', created: '2026-09-18' },
      { id: 'o4', no: 'SFG-4', productId: 'm1', qty: 10, status: '待排程', orderType: 'sfg', created: '2026-09-18' },
      { id: 'o5', no: 'ORD-5', productId: 'm1', qty: 10, status: '生產中', deadline: '2026-09-20', created: '2026-09-18' },
    ],
    mats: [{ id: 'm1', code: 'Y-PART', stock: 3 }, { id: 'm2', code: 'Y-UNKNOWN', stock: null }],
  });
  const insight = ctx.buildOperationsAnalytics().orderAction;
  assert.equal(insight.pending, 3);
  assert.equal(insight.checked, 2);
  assert.equal(insight.blocked.length, 1);
  assert.equal(insight.blocked[0].short, 7);
  assert.equal(insight.overdueBlocked.length, 1);
  assert.equal(insight.unknown.length, 1);
  assert.equal(ctx.analyticsOrderActionInsight(ctx.orders, ctx.mats, '2026-09-26').stages.find(row => row.status === '生產中').median, 8);
  ctx.window._analyticsView = 'orders';
  const markup = ctx.renderAnalytics();
  assert.match(markup, /可計算 2\/3 筆待領料訂單/);
  assert.match(markup, /ORD-1[\s\S]*?Y-PART · 缺 7/);
  assert.match(markup, /不是進入該階段後停留的天數/);
});

test('invalid or future creation dates are not presented as stage age', () => {
  const ctx = makeContext();
  assert.equal(ctx.analyticsAgeDays('2026-02-30', '2026-09-26'), null);
  assert.equal(ctx.analyticsAgeDays('2026-09-27', '2026-09-26'), null);
  assert.equal(ctx.analyticsAgeDays('2026-09-20', '2026-09-26'), 6);
});

test('analytics stock-log drilldown keeps the selected 90-day window', () => {
  const ctx = makeContext({
    window: { corders: [], _ANALYTICS_RANGE: '90', _cordersLoaded: true },
    switchTab: () => {},
  });
  ctx.analyticsGo('stocklog', 'audit');
  assert.equal(ctx.window._STOCKLOG_FILTERS.date, '90d');
  assert.match(html, /<option value="90d"/);
});

test('analytics drilldowns clear filters that would hide their source rows', () => {
  const filters = {type:'sfg',status:'取消',date:'7d',deadline:'overdue'};
  const ctx = makeContext({getOrderFilters:()=>filters,setOrderSearchDraft:()=>{},switchTab:()=>{}});
  ctx.analyticsGo('orders','customer','ORD-TEST');
  assert.equal(filters.type,'all');
  ctx.window._invState={type:'半成品',stockMin:'500',stockMax:'600',q:'old'};
  ctx.analyticsGo('inventory','sku','Y-TEST');
  assert.equal(ctx.window._invState.type,'all');
  assert.equal(ctx.window._invState.stockMin,'');
  assert.equal(ctx.window._invState.stockMax,'');
  ctx.window._CO_Q='old';ctx.window._CO_Q_DRAFT='old';
  ctx.analyticsGo('corders');
  assert.equal(ctx.window._CO_Q,'');
});

test('explicit analytics refresh rereads all selected sources and recovers from a rejected loader', async () => {
  const host={innerHTML:''},calls=[];
  const ctx=makeContext({document:{getElementById:()=>host},CURRENT_TAB:'analytics',
    loadCoreEssentials:async options=>{calls.push('core');assert.equal(options.force,true);throw new Error('offline');},
    loadCorders:async options=>{calls.push('corders');assert.equal(options.skipAutoComplete,true);},
    loadStockLog:async()=>{calls.push('stocklog');},renderTab:()=>{}});
  await ctx.setAnalyticsRange('30',{force:true});
  assert.deepEqual(calls.sort(),['corders','core','stocklog']);
  assert.match(host.innerHTML,/重新嘗試/);
  assert.doesNotMatch(host.innerHTML,/更新營運分析\.\.\./);
});

test('shortage list can reach the thirteenth order through load more', () => {
  const ctx=makeContext();
  const data=ctx.analyticsOrderActionInsight(Array.from({length:13},(_,i)=>({id:`o${i}`,no:`ORD-${i}`,productId:'m',qty:2,status:'待排程'})),[{id:'m',code:'Y-TEST',stock:0}],'2026-10-12');
  assert.match(ctx.analyticsOrderActionPanel(data),/顯示更多缺料訂單/);
  ctx.window._analyticsShortageLimit=24;
  assert.match(ctx.analyticsOrderActionPanel(data),/ORD-12/);
});

test('customer direct-stock orders do not require BOM while production orders do', () => {
  const ctx=makeContext({window:{_ANALYTICS_RANGE:'all',_cordersLoaded:true,corders:[]},
    mats:[{id:'m1',code:'Y-PART'},{id:'m2',code:'F-ASSEMBLY'}],
    orders:[{matCode:'Y-PART',qty:1,status:'待排程'},{matCode:'F-ASSEMBLY',orderType:'sfg',qty:1,status:'待排程'}]});
  const result=ctx.buildOperationsAnalytics();
  assert.equal(result.noBomFinishedCount,1);
  assert.equal(result.noBomFinished[0].code,'F-ASSEMBLY');
});

test('refresh retry removes rejected-source state and restores metrics', async () => {
  const host={innerHTML:''};let fail=true;
  const ctx=makeContext({document:{getElementById:()=>host},CURRENT_TAB:'analytics',
    loadCoreEssentials:async()=>{if(fail)throw Error('offline');},
    loadCorders:async()=>{},loadStockLog:async()=>{}});
  await ctx.setAnalyticsRange('30',{force:true});
  assert.match(host.innerHTML,/重新嘗試/);
  fail=false;
  await ctx.setAnalyticsRange('30',{force:true});
  assert.match(host.innerHTML,/正式訂單建單/);
  assert.equal(ctx.window._analyticsLoading,false);
});

test('rejected stock-log refresh cannot imply a verified clean audit', async () => {
  const host={innerHTML:''};
  const ctx=makeContext({document:{getElementById:()=>host},CURRENT_TAB:'analytics',
    loadCoreEssentials:async()=>{},loadCorders:async()=>{},loadStockLog:async()=>{throw Error('offline');}});
  await ctx.setAnalyticsRange('30',{force:true});
  assert.match(host.innerHTML,/異動資料載入失敗/);
  assert.doesNotMatch(host.innerHTML,/已載入範圍內未發現異常/);
});
test('Vic can open usage while business data is pending and completion leaves the report intact',async()=>{
  const host={innerHTML:'',scrollIntoView(){}};
  let finish;
  const ctx=makeContext({ROLE:'vic',CURRENT_TAB:'analytics',document:{getElementById:()=>host},
    loadCorders:async()=>{},loadStockLog:async()=>{}});
  ctx.loadAnalyticsFormalMovements=()=>new Promise(resolve=>{finish=resolve});
  const pending=ctx.loadAnalyticsData();
  await Promise.resolve();
  assert.match(host.innerHTML,/analytics-tab-usage/);
  ctx.setAnalyticsView('usage');
  assert.match(host.innerHTML,/erp-usage-report/);
  host.innerHTML='filtered report';
  finish([]);
  await pending;
  assert.equal(host.innerHTML,'filtered report');
  ctx.ROLE='warehouse';
  assert.doesNotMatch(ctx.analyticsLoadingMarkup(),/analytics-tab-usage/);
});
