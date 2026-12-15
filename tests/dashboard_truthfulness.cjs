const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const start = html.indexOf('function dashboardTabAvailable(');
const end = html.indexOf('function renderDashboard()', start);
assert(start >= 0 && end > start, 'dashboard metric helpers exist');
const helperEnd = html.indexOf('function dashboardFreshnessStrip()', start);

function makeContext(role, tabs, loaded = []) {
  const window = {};
  for (const key of loaded) window[`_${key}Loaded`] = true;
  window.corders = [];
  const ctx=vm.createContext({
    ROLE: role,
    ROLES: { [role]: { tabs } },
    window,
    orders: [], mats: [], picks: [], inbounds: [],
    QC_SUB: 'pending',
    todayStr: () => '2026-09-26',
    isShopeeProductionOrder: order => order.orderType === 'shopee',
    pickingVisualStage: pick => pick.stage || 'other',
    orderOverdueView:{only:true,day:'2026-09-25'},
  });
  vm.runInContext(html.slice(html.indexOf('function clearOrderOverdueFilter('),html.indexOf('function orderOverdueLink(')),ctx);
  return ctx;
}

test('dashboard shows a real zero only after its data is loaded', () => {
  const ctx = makeContext('warehouse', ['picking', 'inbound']);
  vm.runInContext(html.slice(html.indexOf('function orderNeedsPicking('),html.indexOf('function floorWorkOrderLink(')),ctx);vm.runInContext(html.slice(start, end), ctx);
  assert.deepEqual({ ...ctx.dashboardMetric('picking', 'picks', 0) }, { value: '—', state: '資料載入中' });
  ctx.window._picksLoaded = true;
  assert.deepEqual({ ...ctx.dashboardMetric('picking', 'picks', 0) }, { value: 0, state: '資料已載入' });
});

test('dashboard hides metrics for tabs unavailable to the active role', () => {
  const ctx = makeContext('qc', ['qc', 'inbound'], ['core', 'leaves']);
  vm.runInContext(html.slice(html.indexOf('function orderNeedsPicking('),html.indexOf('function floorWorkOrderLink(')),ctx);vm.runInContext(html.slice(start, end), ctx);
  assert.deepEqual({ ...ctx.dashboardMetric('orders', 'core', 23) }, { value: '—', state: '此職務未開放' });
  assert.deepEqual({ ...ctx.dashboardMetric('leave', 'leaves', 2) }, { value: '—', state: '此職務未開放' });
});

test('dashboard navigation refuses links outside the active role', () => {
  const ctx = makeContext('qc', ['qc', 'inbound']);
  let navigated = '';
  ctx.switchTab = tab => { navigated = tab; };
  ctx.showToast = () => {};
  vm.runInContext(html.slice(html.indexOf('function orderNeedsPicking('),html.indexOf('function floorWorkOrderLink(')),ctx);vm.runInContext(html.slice(start, end), ctx);
  assert.equal(ctx.dashboardGo('orders'), false);
  assert.equal(navigated, '');
  assert.equal(ctx.dashboardGo('qc'), true);
  assert.equal(navigated, 'qc');
});

test('explicit dashboard jumps clear conflicting filters without touching business rows',()=>{
 const ctx=makeContext('viewer',['orders','picking','inbound','qc'],['core','picks','inbounds']);
 ctx.getOrderFilters=()=>ctx.window.filters||(ctx.window.filters={q:'OLD',status:'已完成',date:'7d',type:'sfg',hide:true});
 ctx.setOrderSearchDraft=v=>{ctx.window.draft=v;};ctx.switchTab=t=>{ctx.currentTab=t;};ctx.showToast=()=>{};
 ctx.orders=[{id:'original',status:'待排程'}];const before=JSON.stringify(ctx.orders);
 Object.assign(ctx.window,{_PICK_SUB:'manual',_PICK_STATUS:'picked',_PICK_Q:'OLD',_PICK_DATE:'7d',_PICK_PAGE:9,_PICK_FOCUS_ORDER:'other',_INBOUND_FILTERS:{q:'OLD',status:'cancelled',date:'7d',page:9},_qcPendingSearch:{inbound:{q:'OLD',draft:'OLD'},orders:{q:'OTHER',draft:'OTHER'}}});
 vm.runInContext(html.slice(start,helperEnd),ctx);
 ctx.dashboardGo('orders');assert.equal(ctx.window.filters.q,'');assert.equal(ctx.window.filters.date,'0');assert.equal(ctx.window.filters.status,'all');assert.equal(ctx.window._ORD_SUB,'list');
 ctx.dashboardOpenTodo('pick:return');assert.equal(ctx.window._PICK_SUB,'auto');assert.equal(ctx.window._PICK_STATUS,'return');assert.equal(ctx.window._PICK_Q,'');assert.equal(ctx.window._PICK_DATE,'0');assert.equal(ctx.window._PICK_PAGE,1);assert.equal(ctx.window._PICK_FOCUS_ORDER,'');
 ctx.dashboardGo('inbound');assert.equal(ctx.window._INBOUND_FILTERS.q,'');assert.equal(ctx.window._INBOUND_FILTERS.status,'all');assert.equal(ctx.window._INBOUND_FILTERS.date,'0');assert.equal(ctx.window._INBOUND_FILTERS.page,1);
 ctx.dashboardOpenTodo('qc:inbound');assert.equal(ctx.QC_SUB,'pending');assert.equal(ctx.window._qcPendingSearch.inbound.q,'');assert.equal(ctx.window._qcPendingSearch.orders.q,'OTHER');
 ctx.dashboardOpenTodo('qc:order');assert.equal(ctx.QC_SUB,'order_qc');assert.equal(ctx.window._qcPendingSearch.orders.q,'');assert.equal(JSON.stringify(ctx.orders),before);
});

test('blocked role and running QC batch leave destination state intact',()=>{
 const ctx=makeContext('viewer',['qc']);ctx.window._qcBatchRun={running:true};ctx.window._qcPendingSearch={inbound:{q:'keep',draft:'keep'}};ctx.QC_SUB='report';let jumps=0;ctx.switchTab=()=>jumps++;ctx.showToast=()=>{};
 vm.runInContext(html.slice(start,helperEnd),ctx);
 assert.equal(ctx.dashboardGo('qc','inbound'),false);assert.equal(ctx.QC_SUB,'report');assert.equal(ctx.window._qcPendingSearch.inbound.q,'keep');assert.equal(ctx.dashboardGo('orders'),false);assert.equal(jumps,0);
});

test('C-end shipping todo clears stale search logistics and date without clearing selections',()=>{
 const ctx=makeContext('sales',['corders']);ctx.switchTab=()=>{};ctx.showToast=()=>{};
 Object.assign(ctx.window,{_CO_Q:'OLD',_CO_Q_DRAFT:'OLD',_CO_SHIP:'OTHER',_CO_DAYS:'7',_CO_STATUS:'已取消',_corderPage:8,_corderSelected:['keep']});
 vm.runInContext(html.slice(start,helperEnd),ctx);ctx.dashboardOpenTodo('corders');assert.equal(ctx.window._CO_STATUS,'出貨中');assert.equal(ctx.window._CO_SHIP,'');assert.equal(ctx.window._CO_Q_DRAFT,'');assert.equal(ctx.window._CO_DAYS,'0');assert.equal(ctx.window._corderPage,1);assert.deepEqual([...ctx.window._corderSelected],['keep']);
});

test('role todo list limits work to accessible modules and counts formal waiting-material orders', () => {
  const tabs = ['dashboard', 'orders', 'picking', 'inventory', 'qc', 'corders'];
  const ctx = makeContext('warehouse', tabs, ['core', 'picks']);
  ctx.orders = [{ status: '待出貨' }, { status: '待排程', orderType: 'shopee' }, { status: '待排程' }, {status:'待領料',orderType:'國內'}];
  ctx.picks = [{ stage: 'shortage' }];
  ctx.mats = [{ stock: 0, safe: 2 }];
  vm.runInContext(html.slice(html.indexOf('function orderNeedsPicking('),html.indexOf('function floorWorkOrderLink(')),ctx);
  vm.runInContext(html.slice(start, helperEnd), ctx);
  const todos = ctx.dashboardTodoItems();
  assert.equal(todos.find(item => item.key === 'ship').count, 1);
  assert.equal(todos.some(item => item.key === 'shopee'), false, 'warehouse retains its role-scoped actions');
  assert.equal(todos.find(item => item.key === 'production').count, 1);
  assert.equal(todos.find(item => item.key === 'shortage').count, 1);
  assert.equal(todos.find(item => item.key === 'stock').count, 1);
  assert.ok(!todos.some(item => item.key === 'orderQc'), 'warehouse does not receive QC-only tasks');
  assert.ok(todos.some(item => item.key === 'inboundQc') === false, 'warehouse does not receive QC tasks');
});

test('sales Shopee and C-end tasks remain visibly loading until their own data arrives', () => {
  const ctx = makeContext('sales', ['dashboard', 'orders', 'corders'], ['core']);
  ctx.orders = [{ status: '待排程', orderType: 'shopee' }];
  vm.runInContext(html.slice(start, helperEnd), ctx);
  const todos = ctx.dashboardTodoItems();
  assert.equal(todos.find(item => item.key === 'shopee').count, 1);
  assert.equal(todos.find(item => item.key === 'corderShip').count, null);
});

test('todo routes open the matching order, picking, and QC filters', () => {
  const ctx = makeContext('warehouse', ['dashboard', 'orders', 'picking', 'qc']);
  ctx.getOrderFilters = () => ctx.window.filters || (ctx.window.filters = { q: '', type: 'all', status: 'all', date: '7d', hide: true, deadline: 'overdue' });
  ctx.setOrderSearchDraft = value => { ctx.searchDraft = value; };
  ctx.switchTab = tab => { ctx.currentTab = tab; };
  ctx.showToast = () => {};
  vm.runInContext(html.slice(start, helperEnd), ctx);
  assert.equal(ctx.dashboardOpenTodo('order:status:待出貨'), true);
  assert.equal(ctx.window.filters.status, '待出貨');
  assert.equal(ctx.window.filters.date, '0');
  assert.equal(ctx.dashboardOpenTodo('order:shopee-pending'), true);
  assert.equal(ctx.window.filters.type, 'shopee');
  assert.equal(ctx.window.filters.status, '待排程');
  assert.equal(ctx.dashboardOpenTodo('pick:shortage'), true);
  assert.equal(ctx.window._PICK_STATUS, 'shortage');
  assert.equal(ctx.dashboardOpenTodo('qc:order'), true);
  assert.equal(ctx.QC_SUB, 'order_qc');
});

test('dashboard separates unknown inventory balances from low stock', () => {
  const ctx = vm.createContext({});
  vm.runInContext(html.slice(start, helperEnd), ctx);
  const classify = value => ctx.dashboardStockStatus(value);
  assert.deepEqual([
    classify({ stock: 0, safe: 2 }),
    classify({ stock: 3, safe: 2 }),
    classify({ stock: null, safe: 2 }),
    classify({ stock: 'bad', safe: 2 }),
  ], ['low', 'ok', 'unknown', 'unknown']);
});

test('stock warning links use the inventory read set and clear stale filters, leave review exits outings',()=>{
  const ctx=makeContext('manager',['inventory','leave'],['core']);
  ctx.getInventoryReadSet=()=>({rows:[{stock:null},{stock:0},{stock:5,safe:5},{stock:6,safe:5}]});
  ctx.switchTab=tab=>{ctx.currentTab=tab;};
  ctx.window._invState={q:'stale',page:9,type:'finished',pageSize:50,quick:'s',stockMin:12};
  ctx.window._LEAVE_SUB='outings';ctx.window._LEAVE_DATE='7';
  vm.runInContext(html.slice(start,helperEnd),ctx);
  assert.equal(ctx.dashboardTodoItems().find(t=>t.key==='stock').count,3);
  assert.equal(ctx.dashboardOpenTodo('inventory'),true);
  assert.equal(ctx.currentTab,'inventory');
  assert.deepEqual({...ctx.window._invState},{q:'',type:'all',stockMin:'',stockMax:'',stockStatus:'attention',quick:'all',selectedId:'',page:1,pageSize:50});
  assert.equal(ctx.dashboardGo('leave'),true);
  assert.equal(ctx.window._LEAVE_SUB,'record');
  assert.equal(ctx.window._LEAVE_DATE,'0');
});

test('dashboard reports source freshness and scopes quick entry cards by role', () => {
  const dashboard = html.slice(html.indexOf('function renderDashboard()'), html.indexOf('function renderOrders()'));
  assert.match(dashboard, /dashboardFreshnessStrip\(\)/);
  assert.match(dashboard, /filter\(e=>dashboardTabAvailable\(e\.tab\)\)/);
  assert.match(dashboard, /activeOrders:dashboardMetric\('orders','core',active\.length\)/);
  assert.match(dashboard, /todayShip:dashboardMetric\('ops','core',todayShipOrders\.length\)/);
  assert.doesNotMatch(dashboard, /count:`\$\{active\.length\} 筆進行中`/);
  assert.doesNotMatch(dashboard, /count:`\$\{todayShipOrders\.length\} 筆今日出貨`/);
  assert.match(html.slice(start, html.indexOf('function renderDashboard()')), /Notion · 近30天及未結案/);
  assert.match(html.slice(start, html.indexOf('function renderDashboard()')), /Supabase · 最多5,000筆/);
  assert.doesNotMatch(dashboard, /width:75%|width:60%|width:50%/);
});

test('dashboard highlights overdue orders and routes directly to their filtered list', () => {
  const dashboard = html.slice(html.indexOf('function renderDashboard()'), html.indexOf('function renderOrders()'));
  assert.match(dashboard, /const overdueOrders=orders\.filter/);
  assert.match(dashboard, /deadline:dashboardMetric\('orders','core',overdueOrders\.length\)/);
  assert.match(dashboard, /逾期未完成/);
  assert.match(dashboard, /天內到期 \$\{window\._coreLoaded\?deadlineSoon\.length:'—'\} 筆/);
  assert.match(dashboard, /onclick="dashboardGo\('orders','\$\{overdueOrders\.length\?'overdue':'deadline'\}'\)"/);

  const ctx = makeContext('sales', ['orders'], ['core']);
  const start = html.indexOf('function dashboardTabAvailable(');
  const end = html.indexOf('function dashboardMetric(', start);
  let navigated = '';
  ctx.getOrderFilters = () => ctx.window._ORDER_FILTERS || (ctx.window._ORDER_FILTERS = { q: '', type: 'domestic', status: '生產中', date: '7d', hide: true, deadline: '' });
  ctx.setOrderSearchDraft = value => { ctx.searchDraft = value; };
  ctx.switchTab = tab => { navigated = tab; };
  ctx.showToast = () => {};
  vm.runInContext(html.slice(html.indexOf('function orderNeedsPicking('),html.indexOf('function floorWorkOrderLink(')),ctx);vm.runInContext(html.slice(start, end), ctx);
  assert.equal(ctx.dashboardGo('orders', 'overdue'), true);
  assert.equal(navigated, 'orders');
  assert.equal(ctx.window._ORDER_FILTERS.deadline, 'overdue');
  assert.equal(ctx.window._ORDER_FILTERS.date, '0');
  assert.equal(ctx.window._ORDER_FILTERS.type, 'all', 'all-type overdue KPI must clear a previous order-type filter');
  assert.equal(ctx.window._ORDER_FILTERS.status, 'all');
  assert.equal(ctx.window._ORDER_FILTERS.hide, false);
  assert.equal(ctx.window._ORD_SUB, 'list');
});

test('production count opens exactly the two stages it counts, clearing stale filters', () => {
  const dashboard = html.slice(html.indexOf('function renderDashboard()'), html.indexOf('function renderOrders()'));
  const orderList = html.slice(html.indexOf('function _renderOrdersList('), html.indexOf('function orderTimelineEvents('));
  assert.match(dashboard, /const active=orders\.filter\(o=>o\.status==='生產中'\|\|o\.status==='待排程'\)/);
  assert.match(dashboard, /dashboardGo\('orders','production-active'\)/);
  assert.match(orderList, /if\(_ordStatus==='production-active'\) data=data\.filter\(o=>o\.status==='待排程'\|\|o\.status==='生產中'\)/);

  const ctx = makeContext('sales', ['orders'], ['core']);
  ctx.getOrderFilters = () => ctx.window._ORDER_FILTERS || (ctx.window._ORDER_FILTERS = { q: 'old', type: 'domestic', status: '待出貨', date: '7d', hide: true, deadline: 'overdue' });
  ctx.setOrderSearchDraft = value => { ctx.searchDraft = value; };
  ctx.switchTab = tab => { ctx.currentTab = tab; };
  ctx.showToast = () => {};
  vm.runInContext(html.slice(html.indexOf('function orderNeedsPicking('),html.indexOf('function floorWorkOrderLink(')),ctx);vm.runInContext(html.slice(start, end), ctx);
  assert.equal(ctx.dashboardGo('orders', 'production-active'), true);
  assert.equal(ctx.currentTab, 'orders');
  assert.deepEqual(ctx.orderOverdueView,{only:false,day:''});
  assert.deepEqual({ ...ctx.window._ORDER_FILTERS }, { q: '', type: 'all', status: 'production-active', date: '0', hide: false, deadline: '' });
});
