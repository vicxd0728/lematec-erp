const fs=require('node:fs'),vm=require('node:vm'),assert=require('node:assert/strict'),{test}=require('node:test');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
test('order status counts share search type date hide and deadline population with rows',()=>{
 const rows=[{no:'A',orderType:'domestic',created:'2026-11-17',deadline:'2026-11-15',status:'待排程'},
 {no:'A2',orderType:'domestic',created:'2026-11-17',deadline:'2026-11-15',status:'生產中'},
 {no:'A3',orderType:'overseas',created:'2026-11-17',status:'待排程'},
 {no:'B',orderType:'domestic',created:'2025-01-01',status:'待排程'},
 {no:'A4',orderType:'domestic',created:'2026-11-17',status:'已完成'}];
 const filters={q:'A',type:'domestic',date:'7',hide:true,deadline:'overdue',status:'待排程'};
 const c=vm.createContext({orders:rows,ROLE:'warehouse',SORT:{},dashboardCanCreateOrder:()=>false,isViewOnly:()=>true,getOrderFilters:()=>filters,getOrderSearchDraft:()=>'',
 applyDateFilterValue:(_v,x)=>x.filter(o=>o.created>='2026-11-10'),searchIncludesAll:(s,q)=>s.includes(q),orderSearchBlob:o=>o.no,todayStr:()=> '2026-11-17',escapeHtml:esc,isFresh:()=>true,orderReadinessSnapshot:null});
 c.mats=[];c.customers=[];
 vm.runInContext(source('function normalizeSearchText(','function searchIncludesAll(')+source('function filterOrderSearch(','function orderSearchBlob('),c);
 const prefix=source('function _renderOrdersList(','  const orderBrief=');
 vm.runInContext(source('function isShopeeProductionOrder(','function floorWorkOrderLink('),c);
 vm.runInContext(source('function pendingOrderMaterialChecks(','function renderOrderWorkHint('),c);
 vm.runInContext(prefix+'return {rows:data.map(o=>o.no),counts:[countStatus("all"),countStatus("待排程"),countStatus("生產中"),countStatus("已完成")]};}',c);
 const out=c._renderOrdersList('');assert.deepEqual(Array.from(out.rows),['A']);assert.deepEqual(Array.from(out.counts),[2,1,1,0]);
 filters.status='生產中';assert.deepEqual(Array.from(c._renderOrdersList('').rows),['A2']);
});
function source(a,b){return html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)+a.length));}
function setup(extra={}){const c=vm.createContext({isFresh:()=>true,resolveOrderPickPlan:()=>({items:[{code:'Y-1',stock:2,needed:5}]}),escapeHtml:esc,preflightBadge:(_level,label)=>label,...extra});vm.runInContext(html.slice(html.indexOf('function orderNeedsPicking('),html.indexOf('function floorWorkOrderLink(')),c);vm.runInContext(source('function orderWorkDecision(','function _renderOrdersList('),c);vm.runInContext(source('function renderPreflightCenter(','async function saveAnnounce('),c);return c;}
test('row summary shows shortages and preserves full comparable quantities',()=>{
 const c=setup(),o={no:'TEST',status:'待排程'};assert.equal(c.orderWorkDecision(o).label,'缺料 1 項');
 const out=c.renderOrderWorkHint(o);for(const text of ['需求 5','現有 2','缺少 3','未預留庫存','<details'])assert.ok(out.includes(text));
});
test('stale snapshot never computes or claims a current shortage',()=>{
 let called=false;const c=setup({isFresh:()=>false,resolveOrderPickPlan:()=>{called=true;throw Error('unexpected');}});
 assert.equal(c.orderWorkDecision({status:'待排程'}).label,'庫存快照待更新');assert.equal(called,false);
});
test('unknown and zero balances remain distinct',()=>{
 for(const stock of [null,undefined,'',NaN]){const c=setup({resolveOrderPickPlan:()=>({items:[{stock,needed:1}]})});assert.equal(c.orderWorkDecision({status:'待排程'}).label,'庫存或需求待確認');}
 const c=setup({resolveOrderPickPlan:()=>({items:[{stock:0,needed:1}]})});assert.equal(c.orderWorkDecision({status:'待排程'}).label,'缺料 1 項');
});
test('data errors and untrusted labels remain visible and escaped',()=>{
 const c=setup({resolveOrderPickPlan:()=>{throw Error('<img src=x>');}});const out=c.renderOrderWorkHint({status:'待排程',no:'"<script>'});
 assert.match(out,/領料資料待確認/);assert.match(out,/&lt;img/);assert.doesNotMatch(out,/<img|<script/);
});
test('shortage counts are per waiting order and exclude unresolved inventory or picking',()=>{
 const c=setup({
   canonicalPageId:id=>id,isShopeeProductionOrder:o=>o.orderType==='蝦皮',
 });
 const orders=['short','review','issued','scheduled','transfer'].map(id=>({id,
   status:id==='scheduled'?'待排程':'待領料',orderType:id==='transfer'?'蝦皮':'國內'}));
 const snapshot={at:Date.now(),rows:new Map([
   ['short',{erpStatus:'待領料',state:'shortage',lines:[{code:'Y-1',needed:5,stock:2,missing:3},{code:'Y-2',needed:2,stock:0,missing:2}]}],
   ['review',{erpStatus:'待領料',state:'review',reason:'料況待核對',lines:[]}],
   ['issued',{erpStatus:'待領料',state:'issued_pending_sync',reason:'已領料，原單待同步',lines:[]}],
   ['scheduled',{erpStatus:'待排程',state:'scheduled',lines:[]}],
 ])};
 const result=c.pendingOrderMaterialChecks(orders,snapshot);
 assert.equal(result.ready,true);
 assert.equal(result.short,1);
 assert.equal(result.unknown,2);
 assert.equal(result.checks.get('short').shortages.length,2);
 assert.equal(result.checks.get('issued').label,'已領料，原單待同步');
 assert.match(c.renderPendingOrderShortage(result.checks.get('short')),/Y-1 · 缺 3/);
 assert.equal(result.checks.get('scheduled').unknown,false);
 assert.equal(result.checks.has('transfer'),false);
 assert.equal(c.pendingOrderMaterialChecks(orders,null).ready,false);
 assert.equal(c.pendingOrderMaterialChecks(orders,null).short,0);
 snapshot.rows.get('short').erpStatus='待排程';
 assert.equal(c.pendingOrderMaterialChecks(orders,snapshot).short,0);
});
test('mode wording follows resolved plan and does not reinterpret order types',()=>{
 for(const [plan,word] of [[{transfer:true},'轉入蝦皮'],[{production:true},'直接子件'],[{},'訂購料號']]){
  const c=setup({resolveOrderPickPlan:()=>({...plan,items:[{stock:10,needed:1}]})});const h=c.orderWorkDecision({status:'待排程'});assert.equal(h.label,'目前快照未見缺料');assert.ok(h.detail.includes(word));
 }
 const c=setup({resolveOrderPickPlan:()=>{throw Error('must not inspect completed');}});assert.equal(c.renderOrderWorkHint({status:'已完成'}),'');assert.match(c.renderOrderWorkHint({status:'待檢驗'}),/等待品管確認/);
});
test('picking disclosure hides only redundant passing detail, retaining all stock impacts',()=>{
 const c=setup(),rows=[{lineLabel:'SHORT',detail:'需要 3，現有 0，缺少 3',error:'庫存不足',impact:-3},{lineLabel:'READY',detail:'需要 1，現有 20',impact:-1}];
 const out=c.renderPreflightCenter({rows,errors:1,groupReadyRows:true,blockedSummaryShown:true,collapseChecks:true,kpis:[{label:'來源',value:'supabase'}]});
 assert.doesNotMatch(out,/SHORT/);assert.match(out,/READY/);assert.match(out,/<details class="pick-disclosure"><summary>其他料件/);assert.match(out,/supabase/);
 const unchanged=c.renderPreflightCenter({rows,errors:1});assert.match(unchanged,/SHORT/);assert.match(unchanged,/READY/);assert.doesNotMatch(unchanged,/<details/);
});
test('all-ready picking remains expanded for confirmation',()=>{
 const c=setup();const out=c.renderPreflightCenter({rows:[{lineLabel:'READY',impact:-5}],groupReadyRows:true});assert.match(out,/READY/);assert.doesNotMatch(out,/<details/);
});
test('read-only summary has no write controls and retains existing operation permission gate',()=>{
 const c=setup();assert.doesNotMatch(c.renderOrderWorkHint({status:'待排程'}),/onclick|doPick|deleteOrder|notionAPI/);
 const list=source('function _renderOrdersList(','function orderTimelineEvents(');assert.match(list,/const canOperate=!isViewOnly\(\)/);assert.match(list,/canOperate\?/);assert.match(list,/<summary>編輯／刪除<\/summary>/);assert.match(list,/data-order-no=/);
 const pick=source('function openPickModal(','// ══ 品管檢驗單');assert.match(pick,/\$\{errors&&!canCheckExistingReceipt\?'disabled':''\}/);assert.match(pick,/blockedSummaryShown:true/);
});
test('mobile sorting preserves supported column directions without changing query filters',()=>{
 const SORT={};let rendered=0;const c=setup({SORT,renderTab:()=>rendered++});
 c.setOrderMobileSort('deadline:asc');assert.equal(SORT.orders.col,'deadline');assert.equal(SORT.orders.dir,'asc');assert.equal(rendered,1);
 c.setOrderMobileSort('unknown:desc');c.setOrderMobileSort('created:bad');assert.equal(rendered,1);
 assert.match(html,/\.order-list-table tr:first-child\{display:none\}/);assert.match(html,/id="orderMobileSort"/);assert.match(html,/data-label="狀態與作業摘要"/);
});
test('order list keeps actionable status counts without the duplicate intro totals',()=>{
 const list=source('function _renderOrdersList(','function orderTimelineEvents(');
 assert.doesNotMatch(list,/<h2>訂單<\/h2>|<span class="module-pill">全部/);
 assert.match(list,/class="order-status-chips"/);
 assert.match(list,/訂單列表 <span class="badge" data-order-list-count data-total="\$\{orders.length\}" data-matches="\$\{page.total\}">\$\{page.total\}\/\$\{orders.length\}/);
 assert.match(list,/filters.deadline==='overdue'/);
});
test('ERP order shortcut shares the order tabs instead of occupying its own row',()=>{
 const render=source('function renderOrders(','function orderCustomerLabel(');
 assert.match(render,/class="order-nav-bar order-source-links"/);
 assert.match(render,/class="order-nav-tabs"/);
 assert.match(render,/class="btn btn-ghost btn-sm order-nav-link"/);
 assert.doesNotMatch(render,/const navigation=tabs\+/);
 assert.match(render,/if\(OSUB==='deadline'\) return _renderDeadlineTab\(tabs,/);
});
