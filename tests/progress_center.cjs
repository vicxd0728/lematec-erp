const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const assert = require('node:assert/strict');
const { test } = require('node:test');

const html = fs.readFileSync(path.join(__dirname, '../index.html'), 'utf8');
const start = html.indexOf('const SUPPLY_WORK_TYPES=');
const end = html.indexOf('let schedules = [];', start);
assert(start >= 0 && end > start, 'progress center module exists');
const moduleCode = html.slice(start, end);

function setup(orders = []) {
  const ctx = vm.createContext({
    orders,
    canonicalPageId: value=>String(value||'').replaceAll('-',''),
    orderReadinessSnapshot:null,
    loadOrderReadiness:async()=>{},
    renderLoadedTab:()=>{},
    window: { _coreLoaded: true },
    Date,
    CURRENT_TAB: 'schedule',
    document: { getElementById: () => ({ innerHTML: '' }),addEventListener:()=>{},querySelectorAll:()=>[] },
    setInterval:()=>{},
    PROXY:'https://offline.invalid',
    erpWorkerHeaders:()=>({}),
    fetch:async()=>({ok:false,json:async()=>({})}),
    renderTab: () => {},
    renderSchedule: () => '<div>legacy schedule</div>',
    loadSchedule: async () => {},
    escapeHtml: value => String(value ?? '').replaceAll('&', '&amp;').replaceAll('<', '&lt;'),
    pill: status => `<span>${status}</span>`,
    orderProductName: order => order.product,
    mats: [],
    boms: [],
    _bomDataReady: false,
    isShopeeProductionOrder: order => ['shopee','蝦皮'].includes(order.orderType) || (!order.orderType && String(order.matCode||order.product||'').startsWith('S-')),
    isSfgProductionOrder: order => ['sfg','半成品'].includes(order.orderType) || (!order.orderType && String(order.no||'').startsWith('SFG-')),
    isPickingShortage: pick => /缺料/.test(pick.status||''),
    isPickingPicked: pick => /已領料|已確認扣料/.test(pick.status||''),
    todayStr: () => '2026-10-02',
    taipeiDateKey: () => '2026-10-09',
    isFresh: () => true,
    isViewOnly: () => false,
    isAdminRole: () => false,
    ROLE: 'purchase',
    TOKEN: 'fixture',
    canonicalPageId: value => String(value || '').replace(/-/g,'').toLowerCase(),
    ORDER_PICKING_INACTIVE_STATUSES: new Set(['取消','已沖銷','已封存']),
    ROLES: {purchase:{tabs:['orders','qc','schedule']},qc:{tabs:['qc','schedule']},viewer:{tabs:['schedule','orders']},manager:{tabs:['orders','picking','schedule']}},
  });
  vm.runInContext(html.slice(html.indexOf('function isDirectSSale('),html.indexOf('function isSfgProductionOrder(')),ctx);
  vm.runInContext(html.slice(html.indexOf('function erpOrderMatchesType('),html.indexOf('function floorWorkOrderLink(')),ctx);
  vm.runInContext(html.slice(html.indexOf('function normalizeSearchText('),html.indexOf('function findOrderCustomer(')),ctx);
  const staffRoles=html.match(/^const MANAGER_TASK_ROLES=.*$/m)?.[0];
  assert.ok(staffRoles);
  vm.runInContext(staffRoles,ctx);
  ctx.customers=[];
  vm.runInContext(html.slice(html.indexOf('function filterOrderSearch('),html.indexOf('function orderSearchBlob(')),ctx);
  ctx.orderSearchBlob=order=>[order.no,order.customer,order.cust,order.matCode,order.product].filter(Boolean).join(' ');
  vm.runInContext(moduleCode, ctx);
  vm.runInContext(html.slice(html.indexOf('function pendingOrderMaterialChecks('),html.indexOf('function renderOrderWorkHint(')),ctx);
  return ctx;
}

test('MES returns to the exact order with the current role, never to a same-number sibling',()=>{
  const id='a0000000-0000-4000-8000-000000000001';
  const row={id,no:'QA-018',orderType:'國內',status:'待排程'};
  const ctx=setup([{...row,id:id.slice(0,-1)+'2'},row]);
  const opened=[];
  ctx.switchTab=tab=>opened.push(tab);
  ctx.openErpProductionOrder=orderId=>{opened.push('plan:'+orderId);return true;};
  ctx.progressOpenSupplyForOrder=orderId=>opened.push('supply:'+orderId);
  ctx.showToast=()=>{};
  const open=(page,fresh=true)=>ctx.openProgressRoute(new URLSearchParams({progress:page,sourceOrder:id}),fresh);
  vm.runInContext("progressCenterView='supply'",ctx);
  assert.match(ctx.renderProgressCenter(),/href="https:\/\/mes\.lematec-erp\.pages\.dev\/mes\/"/);
  open('plan');open('supply',false);assert.deepEqual(opened,[]);
  open('supply');assert.deepEqual(opened,['schedule','supply:'+id]);
  ctx.ROLE='manager';open('plan');assert.equal(opened.pop(),'plan:'+id);
  row.status='已取消';open('plan');
  row.status='待排程';row.orderType='蝦皮';open('plan');open('supply');
  row.orderType='國內';ctx.orders.push({...row});open('plan');open('supply');
  ctx.ROLE='qc';open('qc');assert.equal(opened.pop(),'qc');
  ctx.ROLE='viewer';assert.doesNotMatch(ctx.renderProgressCenter(),/class="progress-launch"|href="[^"]*\/mes\//);
  assert.deepEqual(opened,['schedule','supply:'+id]);
});

test('work instructions are a dedicated progress tab only for Vic and the manager', () => {
  const ctx=setup();
  ctx.queueMicrotask=()=>{};
  ctx.window.erpWorkstation={allowed:()=>true};
  for(const role of ['vic','manager','production','purchase','warehouse','qc','viewer']){
    ctx.ROLE=role;
    vm.runInContext("progressCenterView='orders'",ctx);
    ctx.setProgressCenterView('wi');
    const allowed=['vic','manager'].includes(role);
    assert.equal(vm.runInContext('progressCenterView',ctx),allowed?'wi':'orders',role);
    vm.runInContext("progressCenterView='wi'",ctx);
    const html=ctx.renderProgressCenter();
    assert.equal(html.includes('data-wi-catalog'),allowed,role);
    assert.equal(html.includes('>工作指導書</button>'),allowed,role);
    if(allowed)assert.match(html,/現場生產<\/button><button[^>]+aria-selected="true"[^>]*>工作指導書/);
  }
});

test('supply view waits for official data and shows recorded jobs without inventing outside stock', () => {
  const ctx = setup();
  vm.runInContext("progressCenterView='supply'", ctx);
  let rendered = ctx.renderProgressCenter();
  assert.match(rendered, /供應鏈資料尚未載入/);
  assert.match(rendered, /廠長主責追蹤 · 採購協助確認供應商進度/);
  assert.match(rendered, /異常待辦/);
  vm.runInContext("progressCenterView='managerWork'", ctx);
  assert.match(ctx.renderProgressCenter(), /src="\/manager\/\?view=tasks&amp;embed=1"/);
  vm.runInContext("progressCenterView='supply'", ctx);
  for (const work of ['電鍍', '噴砂', '攻牙', '清洗', '塑膠射出', '金屬射出', '沖壓', '電子廠', '外包組裝']) {
    assert.match(ctx.supplyStepOptions(), new RegExp(work));
  }
  vm.runInContext("supplyLoaded=true;supplyJobs=[{id:'a',title:'零件加工',work_number:'SC-1',status:'加工中',material_sku:'Y-A',quantity:12,unit:'件',due_date:'2026-10-01',current_step:0,steps:[{type:'電鍍',supplier:'甲廠'}]}]", ctx);
  rendered = ctx.renderProgressCenter();
  assert.match(rendered, /SC-1/);
  assert.match(rendered, /已逾期/);
  assert.match(rendered, /加工流程；已完成 0 關，共 1 關/);
  assert.match(rendered, /加工完成<\/button>/);
  assert.match(rendered, /記錄廠商回覆/);
  assert.match(rendered, /supplyOpenAdvance\('a'\)/);
  assert.match(rendered, /送外與轉廠只記錄流程，不扣庫存/);
  assert.match(rendered, /入料經品檢通過才增加庫存/);
});

test('progress next-step navigates to the permitted work list without changing an order',()=>{
  const order={id:'o-1',no:'ORD-1',orderType:'國內',status:'待檢驗',deadline:'2026-10-10'};
  const ctx=setup([order]),opened=[];
  const filters={q:'',type:'old',status:'old',date:'30',hide:true,deadline:'old'};
  ctx.getOrderFilters=()=>filters;ctx.setOrderSearchDraft=()=>{};
  ctx.switchTab=tab=>opened.push(tab);ctx.showToast=()=>{};
  assert.match(ctx.renderProgressOrders(),/前往訂單檢驗/);
  ctx.progressOpenNextStep('o-1');
  assert.deepEqual(opened,['qc']);
  assert.equal(order.status,'待檢驗');
  ctx.ROLE='purchase';
  order.status='待排程';
  ctx.progressOpenNextStep('o-1');
  assert.equal(filters.q,'ORD-1');
  assert.equal(filters.date,'0');
  assert.deepEqual(opened,['qc','orders']);
  ctx.ROLE='viewer';
  assert.doesNotMatch(ctx.renderProgressOrders(),/前往訂單檢驗/);
  assert.match(ctx.renderProgressOrders(),/前往訂單<\/button>/);
});

test('Notion catalog management links and historical selections remain available',()=>{
  const ctx=setup(),modal={innerHTML:''};
  ctx.document.getElementById=()=>modal;ctx.openSharedModal=()=>{};
  vm.runInContext("supplyLoaded=true;supplySuppliers=[{name:'甲廠',work_type_names:['電鍍']}];supplyNotionLinks={suppliers:'https://app.notion.com/p/suppliers',work_types:'https://app.notion.com/p/types'}",ctx);
  assert.match(ctx.renderSupplyChainFoundation(),/管理供應商／工項/);
  ctx.supplyOpenCatalog();
  assert.match(modal.innerHTML,/在 Notion 管理供應商/);
  assert.match(modal.innerHTML,/在 Notion 管理加工工項/);
  assert.match(modal.innerHTML,/甲廠/);
  assert.match(modal.innerHTML,/可承接：電鍍/);
  assert.match(ctx.supplySupplierOptions('舊廠','電鍍'),/value="舊廠" selected/);
  assert.match(ctx.supplyStepOptions('舊工項'),/value="舊工項" selected/);
  vm.runInContext("supplyDisabledWorkTypes=['電鍍']",ctx);
  assert.doesNotMatch(ctx.supplyStepOptions(),/電鍍/);
  assert.match(ctx.supplyStepOptions('電鍍'),/value="電鍍" selected/);
});

test('refreshing Notion catalog inside a work form preserves entered values',async()=>{
  const ctx=setup(),fields={
    supplyType:{value:'沖壓',innerHTML:''},supplyCreateSupplier:{value:'舊廠',innerHTML:''},
    supplyTitle:{value:'已填工作'},supplyQuantity:{value:'100'},supplyDue:{value:'2026-10-10T17:00'},
  };
  ctx.document.getElementById=id=>fields[id]||null;
  ctx.pickingWorkerRequest=async()=>({suppliers:[{name:'新廠',source:'notion',work_type_names:['沖壓']}],work_types:[{name:'沖壓',source:'notion'}],templates:[],disabled_work_types:[],notion_links:{suppliers:'https://app.notion.com/p/new'}});
  ctx.showToast=()=>{};
  await ctx.supplyRefreshCatalogInForm();
  assert.equal(fields.supplyTitle.value,'已填工作');
  assert.equal(fields.supplyQuantity.value,'100');
  assert.equal(fields.supplyDue.value,'2026-10-10T17:00');
  assert.equal(fields.supplyType.value,'沖壓');
  assert.equal(fields.supplyCreateSupplier.value,'舊廠');
  assert.match(fields.supplyCreateSupplier.innerHTML,/新廠/);
  assert.match(ctx.supplySupplierField('supplyCreate'),/在 Notion 新增/);
});

test('removed supply work stays out of daily counts and can be found for restoration', () => {
  const ctx=setup();
  vm.runInContext("supplyLoaded=true;supplyJobs=[{id:'b',title:'誤建加工',work_number:'SC-2',status:'加工中',archived_at:'2026-10-02T00:00:00Z',archived_reason:'建錯',current_step:0,steps:[{type:'噴砂',supplier:'乙廠'}]}]",ctx);
  let rendered=ctx.renderSupplyChainFoundation();
  assert.doesNotMatch(rendered,/SC-2/);
  assert.match(rendered,/進行中 \(0\)/);
  vm.runInContext("supplyFilter='archived'",ctx);
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/SC-2/);
  assert.match(rendered,/移除原因：建錯/);
  assert.match(rendered,/還原/);
});

test('work detail can open a process route while the default list remains unchanged', () => {
  const ctx=setup(),modal={innerHTML:''};
  ctx.document.getElementById=()=>modal;
  ctx.openSharedModal=()=>{};
  vm.runInContext("supplyJobs=[{id:'a',title:'接頭加工',work_number:'SC-3',status:'加工中',current_step:1,steps:[{type:'沖壓',supplier:'甲廠'},{type:'攻牙',supplier:'乙廠'}],events:[{action:'WORK_CREATED',recorded_at:'2026-10-01T01:00:00Z'},{action:'advance',recorded_at:'2026-10-02T01:00:00Z'}]}]",ctx);
  ctx.supplyOpenFlow('a');
  assert.match(modal.innerHTML,/第 1 站 · 沖壓/);
  assert.match(modal.innerHTML,/第 2 站 · 攻牙/);
  assert.match(modal.innerHTML,/已完成 1／2 站/);
  assert.match(modal.innerHTML,/返回工作詳情/);
  assert.match(modal.innerHTML,/實際起始：/);
  assert.match(modal.innerHTML,/本關預計：未設定/);
});

test('stage deadline marks current work overdue and planned stages do not have actual starts', () => {
  const ctx=setup(),modal={innerHTML:''};
  ctx.document.getElementById=()=>modal;ctx.openSharedModal=()=>{};
  vm.runInContext("supplyLoaded=true;supplyJobs=[{id:'late',title:'加工逾期',work_number:'SC-L',status:'加工中',due_date:'2099-10-10',current_step:0,steps:[{type:'沖壓',supplier:'甲廠',started_at:'2026-10-01T01:00:00Z',due_at:'2026-10-01T02:00:00Z'},{type:'清洗',supplier:'乙廠',due_at:'2099-10-02T01:00:00Z'}]}]",ctx);
  const rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/本關逾期/);
  assert.match(rendered,/已逾期工作/);
  ctx.supplyOpenFlow('late');
  assert.match(modal.innerHTML,/實際起始：/);
  assert.match(modal.innerHTML,/尚未開始/);
  assert.match(modal.innerHTML,/本關逾期/);
});

test('selecting a known SKU automatically fills its saved process and keeps quantity/date editable', () => {
  const ctx=setup(),fields={};
  for(const id of ['supplyType','supplyCreateSupplier','supplyTemplate','supplyAutoFlowHint','supplyCreateSteps','supplyQuantity','supplyDue'])fields[id]={value:'',innerHTML:'',textContent:''};
  fields.supplyQuantity.value='100';fields.supplyDue.value='2026-10-15';
  ctx.document.getElementById=id=>fields[id]||null;
  ctx.mats=[{code:'Y-A'},{code:'Y-B'}];
  vm.runInContext("supplyTemplates=[{id:'template-a',name:'Y-A 固定流程',material_sku:'Y-A',steps:[{type:'沖壓',supplier:'甲廠'},{type:'清洗',supplier:'乙廠'}]}]",ctx);
  ctx.supplyTitleChanged('Y-A');
  assert.equal(fields.supplyType.value,'沖壓');
  assert.equal(fields.supplyCreateSupplier.value,'甲廠');
  assert.match(fields.supplyCreateSteps.innerHTML,/清洗 · 乙廠/);
  assert.equal(fields.supplyQuantity.value,'100');assert.equal(fields.supplyDue.value,'2026-10-15');
  ctx.supplyTitleChanged('Y-B');
  assert.equal(fields.supplyType.value,'');
  assert.doesNotMatch(fields.supplyCreateSteps.innerHTML,/清洗 · 乙廠/);
});

test('supply order choices match exact customer SKU and assembly child without treating customer BOM as picked stock',()=>{
  const ctx=setup([
    {id:'domestic',no:'ORD-D',orderType:'國內',status:'待排程',productId:'mat-a',deadline:'2026-10-05'},
    {id:'foreign',no:'ORD-F',orderType:'國外',status:'生產中',productId:'mat-a',deadline:'2026-10-04'},
    {id:'assembly',no:'SFG-1',orderType:'半成品',status:'待排程',productId:'mat-parent',deadline:'2026-10-06'},
    {id:'finished',no:'ORD-FIN',orderType:'國外',status:'待排程',productId:'mat-parent'},
    {id:'shopee',no:'ORD-S',orderType:'蝦皮',status:'待排程',productId:'mat-a'},
    {id:'done',no:'ORD-DONE',orderType:'國內',status:'已完成',productId:'mat-a'},
    {id:'stale',no:'ORD-STALE',orderType:'國外',status:'待排程',productId:'mat-other',matCode:'Y-A'},
  ]);
  ctx.mats=[{id:'mat-a',code:'Y-A'},{id:'mat-parent',code:'F-A'},{id:'mat-other',code:'Y-B'}];
  ctx.boms=[{parentId:'mat-parent',childId:'mat-a',qty:1}];ctx._bomDataReady=true;
  const matches=ctx.supplyOrderCandidates('Y-A');
  assert.deepEqual(matches.map(row=>row.order.id),['foreign','domestic','assembly']);
  assert.deepEqual(matches.map(row=>row.basis),['訂購料號','訂購料號','組立子件']);
  const markup=ctx.supplyOrderChooser('Y-A');
  assert.match(markup,/ORD-D/);assert.match(markup,/ORD-F/);assert.match(markup,/SFG-1/);
  assert.doesNotMatch(markup,/ORD-FIN|ORD-S|ORD-DONE|ORD-STALE/);
  assert.match(ctx.supplyOrderChooser('Y-A','legacy order text'),/保留既有關聯：legacy order text/);
  assert.equal(ctx.supplyRelatedOrderLabel('foreign'),'ORD-F');
  assert.match(ctx.supplyOrderChooser('Y-A','foreign'),/id="supplyRelatedOrderSummary"/);
  assert.match(ctx.supplyOrderSummary('Y-A','foreign'),/ORD-F.*訂購料號/);
  ctx.mats.push({id:'duplicate',code:'Y-A'});
  assert.equal(ctx.supplyOrderCandidates('Y-A').length,0);
  assert.match(ctx.supplyOrderChooser('Y-A'),/多筆主檔/);
  ctx.mats.pop();ctx.window._coreLoaded=false;
  assert.match(ctx.supplyOrderChooser('Y-A'),/訂單資料尚未載入/);
});

test('changing the supply SKU clears an unrelated order choice, while editing preserves old text',()=>{
  const ctx=setup([{id:'order-a',no:'ORD-A',orderType:'國內',status:'待排程',productId:'mat-a'}]);
  ctx.mats=[{id:'mat-a',code:'Y-A'},{id:'mat-b',code:'Y-B'}];
  const choice={innerHTML:''},selected={value:'order-a'},hint={textContent:''};
  ctx.document.getElementById=id=>({supplyOrderChoices:choice,supplyRelatedOrder:selected,supplyAutoFlowHint:hint})[id]||null;
  ctx.supplyTitleChanged('Y-B');
  assert.doesNotMatch(choice.innerHTML,/ORD-A/);
  assert.match(choice.innerHTML,/找到 0 張/);
  assert.match(ctx.supplyOrderChooser('Y-A','舊訂單備註','supplyEditOrder'),/保留既有關聯：舊訂單備註/);
  assert.match(ctx.supplyOrderChooser('不存在的料號'),/料號尚未建檔/);
  const summary={innerHTML:''};
  ctx.document.getElementById=id=>id==='supplyRelatedOrderSummary'?summary:null;
  ctx.supplyOrderSelectionChanged({id:'supplyRelatedOrder',dataset:{sku:'Y-A'},value:'order-a'});
  assert.match(summary.innerHTML,/ORD-A/);
});

test('editing an existing supply job writes a selected matching order ID and retains a legacy reference',()=>{
  const ctx=setup([{id:'order-a',no:'ORD-A',orderType:'國外',status:'生產中',productId:'mat-a'}]);
  ctx.mats=[{id:'mat-a',code:'Y-A'}];
  vm.runInContext("supplyJobs=[{id:'job-a',title:'Y-A',material_sku:'Y-A',related_order:'舊訂單備註',status:'已結案',due_at:'2026-10-10T09:00:00Z',steps:[]}]",ctx);
  const fields={supplyEditTitle:{value:'Y-A'},supplyEditDue:{value:'2026-10-10T17:00'},supplyEditOrder:{value:'舊訂單備註'},supplyEditQuantity:{value:'3'},supplyEditUnit:{value:'件'},supplyEditNotes:{value:''}};
  ctx.document.getElementById=id=>fields[id]||null;
  ctx.supplyDueIso=()=> '2026-10-10T09:00:00Z';
  let payload=null,notice='';ctx.supplyPerform=(_action,_id,data)=>{payload=data;};ctx.showToast=message=>{notice=message;};
  ctx.supplySubmitEdit('job-a');
  assert.equal(payload.related_order,'舊訂單備註');
  fields.supplyEditOrder.value='order-a';ctx.supplySubmitEdit('job-a');
  assert.equal(payload.related_order,'order-a');
  fields.supplyEditOrder.value='unrelated-id';payload=null;ctx.supplySubmitEdit('job-a');
  assert.equal(payload,null);assert.match(notice,/關聯訂單與料號不符/);
});

test('new supply work saves selected stable order ID and rejects a stale mismatched choice',async()=>{
  const ctx=setup([{id:'formal-order-id',no:'ORD-D',orderType:'國內',status:'待排程',productId:'mat-a'}]);
  ctx.mats=[{id:'mat-a',code:'Y-A'},{id:'mat-b',code:'Y-B'}];
  const fields={supplyTitle:{value:'Y-A'},supplyType:{value:'沖壓'},supplyCreateSupplier:{value:'甲廠'},supplyDue:{value:'2026-10-10T17:00'},supplyQuantity:{value:'4'},supplyRelatedOrder:{value:'formal-order-id'},supplyCreateButton:{disabled:false}};
  ctx.document.getElementById=id=>fields[id]||null;
  ctx.supplyDueIso=()=> '2026-10-10T09:00:00.000Z';
  let payload=null,notice='';
  ctx.supplyWrite=async(_action,_job,data)=>{payload=data;return {id:'job-a'};};
  ctx.closeModal=()=>{};ctx.renderTab=()=>{};ctx.supplyOpenDetail=()=>{};ctx.showToast=message=>{notice=message;};
  await ctx.supplyCreateJob();
  assert.equal(payload.related_order,'formal-order-id');
  assert.equal(fields.supplyCreateButton.disabled,false);
  fields.supplyTitle.value='Y-B';payload=null;
  await ctx.supplyCreateJob();
  assert.equal(payload,null);
  assert.match(notice,/關聯訂單與料號不符/);
});

test('order progress uses only active orders and filters overdue work', () => {
  const ctx = setup([
    { id: 'a', no: 'ORD-A', status: '生產中', deadline: '2026-10-01', customer: '甲', product: 'Y-A', qty: 4 },
    { id: 'b', no: 'ORD-B', status: '待出貨', deadline: '2026-10-08', customer: '乙', product: 'Y-B', qty: 5 },
    { id: 'c', no: 'ORD-C', status: '已完成', deadline: '2026-10-01', customer: '丙', product: 'Y-C', qty: 6 },
  ]);
  let rendered = ctx.renderProgressOrders();
  assert.match(rendered, /ORD-A/);
  assert.match(rendered, /ORD-B/);
  assert.doesNotMatch(rendered, /ORD-C/);
  ctx.setProgressCenterFilter('overdue');
  rendered = ctx.renderProgressOrders();
  assert.match(rendered, /ORD-A/);
  assert.doesNotMatch(rendered, /ORD-B/);
});

test('order progress exposes inspection exceptions, missing deadlines and actionable due labels',()=>{
  const ctx=setup([
    {id:'a',no:'QC-EX',status:'品檢異常',deadline:'2026-10-01',customer:'甲',product:'Y-A',qty:1},
    {id:'b',no:'NO-DUE',status:'待排程',deadline:'',customer:'乙',product:'Y-B',qty:2},
  ]);
  let rendered=ctx.renderProgressOrders();
  assert.match(rendered,/品檢異常/);
  assert.match(rendered,/逾期 1 天/);
  assert.match(rendered,/品管：處理異常並安排重檢/);
  assert.match(rendered,/未填交期/);
  ctx.setProgressCenterFilter('inspection');
  rendered=ctx.renderProgressOrders();
  assert.match(rendered,/QC-EX/);
  assert.doesNotMatch(rendered,/NO-DUE/);
  ctx.setProgressCenterFilter('missingDue');
  rendered=ctx.renderProgressOrders();
  assert.match(rendered,/NO-DUE/);
  assert.doesNotMatch(rendered,/QC-EX/);
});

test('order progress uses all ERP rows and can compare the same assembly status and search in Orders',()=>{
  const ctx=setup([
    {id:'d',no:'ORD-D',orderType:'國內',status:'待排程',deadline:'2026-10-03',product:'Y-D'},
    {id:'f',no:'ORD-F',orderType:'overseas',status:'生產中',deadline:'2026-10-04',product:'Y-F'},
    {id:'legacy',no:'ORD-OLD',status:'待檢驗',deadline:'',product:'Y-OLD'},
    {id:'assembly',no:'SFG-1',orderType:'半成品',status:'待排程',deadline:'2026-10-01',product:'Y-SFG'},
    {id:'shopee',no:'ORD-S',orderType:'蝦皮',status:'待排程',deadline:'2026-10-01',product:'S-Y-S'},
    {id:'legacySfg',no:'SFG-OLD',status:'待排程',deadline:'2026-10-01',product:'Y-SFG'},
    {id:'legacyShopee',no:'ORD-S-OLD',status:'待排程',deadline:'2026-10-01',matCode:'S-Y-S'},
    {id:'unknown',no:'ORD-X',orderType:'other',status:'待排程',deadline:'2026-10-01',product:'Y-X'},
  ]);
  let rendered=ctx.renderProgressOrders();
  assert.match(rendered,/未結案訂單明細/);
  for(const no of ['ORD-D','ORD-F','ORD-OLD','SFG-1','ORD-S','SFG-OLD','ORD-S-OLD','ORD-X'])assert.match(rendered,new RegExp(no));
  assert.match(rendered,/待排程 6 筆/);
  ctx.setProgressOrderType('sfg');
  ctx.setProgressCenterFilter('stage:待排程');
  ctx.setProgressCenterSearch('SFG');
  ctx.setProgressOrderSort('number');
  rendered=ctx.renderProgressOrders();
  assert.match(rendered,/待排程 2 筆/);
  assert.match(rendered,/SFG-1/);
  assert.match(rendered,/SFG-OLD/);
  assert.doesNotMatch(rendered,/ORD-D|ORD-S/);
  const filters={date:'30',hide:false};
  ctx.getOrderFilters=()=>filters;
  ctx.setOrderSearchDraft=()=>{};
  ctx.switchTab=()=>{};
  ctx.progressOpenOrderComparison();
  assert.deepEqual(filters,{q:'SFG',type:'sfg',status:'待排程',date:'0',hide:true,deadline:''});
  ctx.ROLE='production';
  ctx.progressResetFilters();
  const production=ctx.renderProgressOrders();
  assert.match(production,/ORD-F/);
  assert.match(production,/SFG-1/);
  assert.doesNotMatch(production,/ORD-S|value="shopee"/);
});

test('progress charts reconcile status, type, and exclusive due-date buckets',()=>{
  const ctx=setup([
    {id:'late',no:'ORD-LATE',orderType:'國內',status:'待排程',deadline:'2026-10-01',customer:'甲'},
    {id:'today',no:'ORD-TODAY',orderType:'國外',status:'生產中',deadline:'2026-10-02',customer:'乙'},
    {id:'soon',no:'ORD-SOON',orderType:'國外',status:'待檢驗',deadline:'2026-10-08',customer:'甲'},
    {id:'later',no:'ORD-LATER',orderType:'國內',status:'待出貨',deadline:'2026-10-10',customer:'乙'},
    {id:'missing',no:'ORD-MISSING',orderType:'國內',status:'品檢異常',deadline:'',customer:'甲'},
    {id:'invalid',no:'ORD-INVALID',orderType:'國外',status:'自訂狀態',deadline:'2026-02-30',customer:'乙'},
    {id:'done',no:'ORD-DONE',orderType:'國內',status:'已完成',deadline:'2026-10-01'},
    {id:'internal',no:'SFG-1',orderType:'半成品',status:'待排程',deadline:'2026-10-01'},
  ]);
  const rows=ctx.orders.filter(order=>ctx.progressIsCustomerOrder(order)&&!['已完成','取消'].includes(order.status));
  const overview=ctx.progressOrderOverview(rows,'2026-10-02','2026-10-09');
  assert.equal(overview.total,6);
  assert.equal(Object.values(overview.stages).reduce((a,b)=>a+b,0),6);
  assert.equal(Object.values(overview.due).reduce((a,b)=>a+b,0),6);
  assert.equal(overview.types.domestic+overview.types.overseas,6);
  for(const key of ['overdue','today','soon','later','missingDue','invalidDue'])assert.equal(overview.due[key],1);
  assert.equal(overview.stages['其他狀態'],1);
  assert.equal(ctx.progressDueDay('2026-02-30'),null);
  assert.equal(ctx.progressDueDay('2026-10-02junk'),null);
  assert.equal(ctx.progressDueDay('2026-10-02T08:00:00+08:00'),'2026-10-02');
  const chart=ctx.renderProgressOrderCharts(overview);
  assert.match(chart,/交期分布：已逾期 1 筆、今天到期 1 筆/);
  assert.match(chart,/其他狀態/);
  ctx.setProgressCenterFilter('invalidDue');
  let rendered=ctx.renderProgressOrders();
  assert.match(rendered,/ORD-INVALID/);
  assert.doesNotMatch(rendered,/ORD-LATE/);
  ctx.setProgressCenterFilter('stageOther');
  rendered=ctx.renderProgressOrders();
  assert.match(rendered,/ORD-INVALID/);
  ctx.setProgressCenterFilter('stage:待檢驗');
  rendered=ctx.renderProgressOrders();
  assert.match(rendered,/ORD-SOON/);
  assert.doesNotMatch(rendered,/ORD-INVALID/);
});

test('progress search keeps headline counts and chart denominator aligned with matching order rows',()=>{
  const ctx=setup([
    {id:'a',no:'ORD-A',orderType:'國內',status:'待排程',deadline:'2026-10-01',customer:'甲'},
    {id:'b',no:'ORD-B',orderType:'國外',status:'待出貨',deadline:'2026-10-08',customer:'乙'},
  ]);
  ctx.setProgressCenterSearch('甲');
  const rendered=ctx.renderProgressOrders();
  assert.match(rendered,/目前類型與搜尋範圍共 1 筆未結案訂單/);
  assert.match(rendered,/國內 1/);
  assert.match(rendered,/國外 0/);
  assert.match(rendered,/ORD-A/);
  assert.doesNotMatch(rendered,/ORD-B/);
});

test('progress order list can reach records beyond the first 40 and resets after narrowing',()=>{
  const rows=Array.from({length:45},(_,index)=>({
    id:`order-${index+1}`,no:`ORD-${String(index+1).padStart(3,'0')}`,
    orderType:'國內',status:'待排程',deadline:'2026-10-01',created:'2026-10-01',customer:'甲',
  }));
  const ctx=setup(rows);
  let rendered=ctx.renderProgressOrders();
  assert.match(rendered,/已顯示 40／45 筆/);
  assert.match(rendered,/顯示更多訂單/);
  assert.doesNotMatch(rendered,/ORD-045/);
  ctx.progressShowMoreOrders();
  rendered=ctx.renderProgressOrders();
  assert.match(rendered,/ORD-045/);
  assert.doesNotMatch(rendered,/顯示更多訂單/);
  ctx.setProgressCenterFilter('overdue');
  assert.equal(vm.runInContext('progressOrderVisibleLimit',ctx),40);
  ctx.progressShowMoreOrders();
  ctx.setProgressCenterSearch('ORD-001');
  assert.equal(vm.runInContext('progressOrderVisibleLimit',ctx),40);
  rendered=ctx.renderProgressOrders();
  assert.match(rendered,/ORD-001/);
  assert.doesNotMatch(rendered,/ORD-045/);
});

test('view-only supply list offers one honest detail action',()=>{
  const ctx=setup();ctx.ROLE='viewer';
  vm.runInContext("supplyLoaded=true;supplyJobs=[{id:'one',title:'接頭加工',work_number:'SC-1',status:'加工中',current_step:0,steps:[{type:'沖壓',supplier:'甲廠'}]}]",ctx);
  const rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/查看詳情/);
  assert.doesNotMatch(rendered,/onclick="supplyOpenAdvance\('one'\)"/);
  assert.equal((rendered.match(/onclick="supplyOpenDetail\('one'\)"/g)||[]).length,1);
});

test('supply coverage warns when the server has more rows than the loaded page',()=>{
  const ctx=setup();
  vm.runInContext("supplyLoaded=true;supplyCoverage={activeTruncated:true,archivedTruncated:false};supplyJobs=[{id:'one',title:'加工',work_number:'SC-1',status:'加工中',current_step:0,steps:[]}]",ctx);
  const rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/供應鏈資料超過單次讀取上限/);
  assert.match(rendered,/未移除工作至少 1 筆/);
  assert.match(rendered,/（已載入）/);
  assert.match(rendered,/≥1/);
});

test('supply refresh hides old figures and an error can retry on the next visit',async()=>{
  const ctx=setup();
  vm.runInContext("supplyLoaded=true;supplyLoading=true;supplyJobs=[{id:'old',title:'舊資料',work_number:'SC-OLD',status:'加工中',current_step:0,steps:[]}]",ctx);
  let rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/更新正式供應鏈工作中；暫不顯示舊統計/);
  assert.doesNotMatch(rendered,/SC-OLD/);
  vm.runInContext("supplyLoading=false;supplyError='網路中斷'",ctx);
  ctx.isModalOpen=()=>false;
  ctx.pickingWorkerRequest=async path=>path==='/api/supply/jobs'
    ?{rows:[{id:'new',title:'新資料',work_number:'SC-NEW',status:'加工中',current_step:0,steps:[]}]}
    :{suppliers:[],templates:[],work_types:[]};
  await ctx.loadSupplyChain();
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/SC-NEW/);
  assert.doesNotMatch(rendered,/SC-OLD|供應鏈資料載入失敗/);
  assert.equal(vm.runInContext('supplyError',ctx),'');
});

test('supply jobs remain usable when the optional catalog refresh fails',async()=>{
  const ctx=setup();ctx.isModalOpen=()=>false;
  ctx.pickingWorkerRequest=async path=>path==='/api/supply/jobs'
    ?{rows:[{id:'job-1',title:'沖壓',work_number:'SC-1',status:'加工中',current_step:0,steps:[{type:'沖壓',supplier:'甲廠'}]}]}
    :Promise.reject(new Error('主檔暫時無法讀取'));
  await ctx.loadSupplyChain();
  const rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/SC-1/);
  assert.match(rendered,/主檔暫時無法更新/);
  assert.doesNotMatch(rendered,/供應鏈資料載入失敗/);
  assert.equal(vm.runInContext('supplyLoaded',ctx),true);
  ctx.pickingWorkerRequest=async path=>path==='/api/supply/jobs'
    ?Promise.reject(new Error('工作清單無法讀取'))
    :{suppliers:[]};
  await ctx.loadSupplyChain(true);
  assert.match(ctx.renderSupplyChainFoundation(),/供應鏈資料載入失敗/);
  assert.doesNotMatch(ctx.renderSupplyChainFoundation(),/SC-1/);
});

test('stage due date and inbound QC handoff are visible in supply overview',()=>{
  const ctx=setup();
  vm.runInContext("supplyLoaded=true;supplyJobs=[{id:'stage',title:'本關快到期',work_number:'SC-STAGE',status:'加工中',due_date:'2026-10-20',current_step:0,steps:[{type:'沖壓',supplier:'甲廠',due_at:'2026-10-04T09:00:00Z'}]},{id:'qc',title:'品檢交接',work_number:'SC-QC',status:'待品檢',current_step:1,steps:[{type:'清洗',supplier:'乙廠'}]}]",ctx);
  assert.equal(ctx.supplyUpcomingDeadline(ctx.supplyFind('stage'),'2026-10-02','2026-10-09'),true);
  ctx.taipeiDateKey=date=>date.toISOString().slice(0,10);
  assert.equal(ctx.supplyUpcomingDeadline(ctx.supplyFind('stage'),'2026-10-02','2026-10-03'),false);
  ctx.taipeiDateKey=()=> '2026-10-09';
  const rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/7 天內到期<\/span><strong>1<\/strong>/);
  assert.match(rendered,/品檢追蹤<\/span><strong>1<\/strong>/);
  assert.match(rendered,/待入料<\/span><strong>0<\/strong>/);
  assert.match(rendered,/待選去向<\/span><strong>0<\/strong>/);
  ctx.supplySetFilter('pending');
  const filtered=ctx.renderSupplyChainFoundation();
  assert.match(filtered,/SC-QC/);
  assert.doesNotMatch(filtered,/SC-STAGE/);
});

test('empty filtered order and supply lists offer a one-click reset',()=>{
  const ctx=setup([{id:'order-1',no:'ORD-1',orderType:'國內',status:'待排程'}]);
  ctx.setProgressCenterSearch('找不到');
  assert.match(ctx.renderProgressOrders(),/onclick="progressResetFilters\(\)"/);
  ctx.progressResetFilters();
  assert.match(ctx.renderProgressOrders(),/ORD-1/);
  vm.runInContext("supplyLoaded=true;supplyJobs=[{id:'job-1',title:'加工',work_number:'SC-1',status:'加工中',current_step:0,steps:[]}]",ctx);
  ctx.supplySetSearch('找不到');
  assert.match(ctx.renderSupplyChainFoundation(),/onclick="supplyResetFilters\(\)"/);
  ctx.supplyResetFilters();
  assert.match(ctx.renderSupplyChainFoundation(),/SC-1/);
});

test('supply sorting prioritizes due work and retains recent-update alternative',()=>{
  const ctx=setup();
  const rows=[
    {id:'late',due_at:'2026-10-10T00:00:00Z',updated_at:'2026-10-03T00:00:00Z',current_step:0,steps:[{due_at:'2026-10-05T00:00:00Z'}]},
    {id:'soon',due_at:'2026-10-04T00:00:00Z',updated_at:'2026-10-01T00:00:00Z',current_step:0,steps:[{due_at:'2026-10-08T00:00:00Z'}]},
    {id:'missing',updated_at:'2026-10-02T00:00:00Z',current_step:0,steps:[{}]},
  ];
  assert.deepEqual(Array.from(ctx.supplySortRows(rows,'due'),row=>row.id),['soon','late','missing']);
  assert.deepEqual(Array.from(ctx.supplySortRows(rows,'stage'),row=>row.id),['late','soon','missing']);
  assert.deepEqual(Array.from(ctx.supplySortRows(rows,'updated'),row=>row.id),['late','missing','soon']);
});

test('supply list can reach work after the first 100 and resets the batch for new filters',()=>{
  const ctx=setup();
  const rows=Array.from({length:105},(_,index)=>({
    id:`job-${index+1}`,title:`加工 ${index+1}`,work_number:`SC-${String(index+1).padStart(3,'0')}`,
    status:'加工中',due_date:'2026-10-10',current_step:0,steps:[{type:'沖壓',supplier:'甲廠'}],
  }));
  ctx.seedRows=rows;
  vm.runInContext('supplyJobs=seedRows;supplyLoaded=true',ctx);
  let rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/已顯示 100／105 筆已載入工作/);
  assert.match(rendered,/顯示更多工作/);
  assert.doesNotMatch(rendered,/SC-105/);
  ctx.supplyShowMoreJobs();
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/SC-105/);
  assert.doesNotMatch(rendered,/顯示更多工作/);
  ctx.supplySetFilter('active');
  assert.equal(vm.runInContext('supplyVisibleLimit',ctx),100);
  ctx.supplyShowMoreJobs();
  ctx.supplySetSort('updated');
  assert.equal(vm.runInContext('supplyVisibleLimit',ctx),100);
  ctx.supplyShowMoreJobs();
  ctx.supplySetSearch('SC-001');
  assert.equal(vm.runInContext('supplyVisibleLimit',ctx),100);
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/SC-001/);
  assert.doesNotMatch(rendered,/SC-105/);
});

test('supply search finds a previous or planned processing step and explains the match',()=>{
  const ctx=setup();
  vm.runInContext("supplyLoaded=true;supplyJobs=[{id:'one',title:'接頭加工',work_number:'SC-1',status:'加工中',due_date:'2026-10-10',current_step:1,steps:[{type:'沖壓',supplier:'甲廠'},{type:'攻牙',supplier:'乙廠'},{type:'清洗',supplier:'丙廠'}]}]",ctx);
  ctx.supplySetSearch('甲廠');
  let rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/SC-1/);
  assert.match(rendered,/搜尋符合第 1 關：沖壓 · 甲廠/);
  ctx.supplySetSearch('清洗');
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/SC-1/);
  assert.match(rendered,/搜尋符合第 3 關：清洗 · 丙廠/);
  ctx.supplySetSearch('未見過的廠商');
  rendered=ctx.renderSupplyChainFoundation();
  assert.doesNotMatch(rendered,/SC-1/);
});

test('formal order opens from supply work and order can find matching supply work',()=>{
  const ctx=setup([{id:'formal-id',no:'ORD-1',orderType:'國內',status:'生產中'}]);
  vm.runInContext("supplyLoaded=true;supplyJobs=[{id:'one',title:'加工',work_number:'SC-1',status:'加工中',related_order:'formal-id',current_step:0,steps:[]}]",ctx);
  let rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/openOrderTimeline\('formal-id'\)/);
  assert.match(rendered,/訂單 ORD-1/);
  assert.match(ctx.supplyRelatedOrderLink('舊文字'),/關聯待核對/);
  assert.doesNotMatch(ctx.supplyRelatedOrderLink('舊文字'),/openOrderTimeline/);
  let loaded=false;ctx.loadSupplyChain=()=>{loaded=true;};
  ctx.progressOpenSupplyForOrder('formal-id');
  assert.equal(vm.runInContext('progressCenterView',ctx),'supply');
  assert.equal(vm.runInContext('supplySearch',ctx),'');
  assert.equal(vm.runInContext('supplyOrderContext',ctx),'formal-id');
  assert.equal(loaded,true);
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/正在查看訂單 ORD-1 的關聯外包工作/);
  assert.match(rendered,/SC-1/);
  assert.doesNotMatch(rendered,/value="formal-id"/);
  vm.runInContext("supplyJobs=[]",ctx);
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/此訂單未找到關聯外包工作/);
  assert.doesNotMatch(rendered,/新增第一筆工作/);
  ctx.supplyClearOrderContext();
  assert.equal(vm.runInContext('supplyOrderContext',ctx),'');
  rendered=ctx.renderProgressOrders();
  assert.match(rendered,/查外包工作/);
  assert.match(rendered,/狀態提示：/);
});

test('order-linked supply empty state distinguishes hidden archived work from no association',()=>{
  const ctx=setup([{id:'formal-id',no:'ORD-1',orderType:'國內',status:'生產中'}]);
  vm.runInContext("supplyLoaded=true;supplyJobs=[{id:'archived',title:'舊加工',work_number:'SC-OLD',status:'加工中',related_order:'formal-id',archived_at:'2026-10-01',current_step:0,steps:[]}]",ctx);
  ctx.progressOpenSupplyForOrder('formal-id');
  let rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/已載入 1 筆關聯工作，但目前搜尋／狀態條件未顯示/);
  assert.match(rendered,/查看已移除紀錄/);
  assert.doesNotMatch(rendered,/此訂單未找到關聯外包工作/);
  ctx.supplyResetContextFilters(true);
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/SC-OLD/);
  ctx.supplySetSearch('不相符');
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/已載入 1 筆關聯工作/);
  ctx.supplyResetContextFilters(true);
  assert.equal(vm.runInContext('supplySearch',ctx),'');
  assert.equal(vm.runInContext('supplyFilter',ctx),'archived');
  vm.runInContext('supplyJobs=[]',ctx);
  rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/此訂單未找到關聯外包工作/);
});

test('supply tracks each promised order once, even after a link is removed or the UUID format differs',()=>{
  const a='00000000-0000-4000-8000-000000000111',b='00000000-0000-4000-8000-000000000112';
  const ctx=setup([{id:a,no:'QA-OLD',deadline:'2026-10-06'},{id:b,no:'QA-SECOND',deadline:'2026-10-10'}]);
  ctx.job={id:'case',material_sku:'TEST',title:'合成件',status:'加工中',related_order:a,steps:[{type:'電鍍',supplier:'甲廠',started_at:'2026-10-01T10:00:00Z'}],current_step:0,due_date:'2026-10-11',
    events:[{action:'unlink_shortage_order',detail:{order_id:a}},{action:'link_shortage_order',detail:{order_id:b.replaceAll('-','')}}]};
  assert.equal(ctx.supplyHasOrder(ctx.job,a),false);
  assert.equal(ctx.supplyElapsed(ctx.job,Date.parse('2026-10-03T09:00:00Z')),'已送 1 天');
  vm.runInContext("supplyJobs=[job];supplyLoaded=true;supplySearch='qa-second'",ctx);
  const rendered=ctx.renderSupplyChainFoundation();
  assert.match(rendered,/預計晚於交期 2026-10-10/);
  assert.ok(rendered.includes("openOrderTimeline('"+b+"')"));
  assert.doesNotMatch(rendered,/QA-OLD/);
});

test('supply order history respects removal and later relink without removing other order',()=>{
  const ctx=setup(),a='00000000-0000-4000-8000-000000000811',b='00000000-0000-4000-8000-000000000812';
  const job={related_order:b,material_sku:'QA-PART',events:[
    {action:'link_shortage_order',detail:{order_id:a,material_sku:'QA-PART'}},
    {action:'link_shortage_order',detail:{order_id:b,material_sku:'QA-PART'}},
    {action:'unlink_shortage_order',detail:{order_id:a,reason:'選錯工作單'}}]};
  assert.equal(ctx.supplyHasOrder(job,a),false);assert.equal(ctx.supplyHasOrder(job,b),true);
  assert.equal(ctx.supplyEventLabel(job.events[2]),'解除缺料訂單關聯');
  job.events.push({action:'link_shortage_order',detail:{order_id:a,material_sku:'QA-PART'}});
  assert.equal(ctx.supplyHasOrder(job,a),true);assert.equal(ctx.supplyOrderLinks(job).length,2);
});

test('original production schedule remains available in its own view', () => {
  const ctx = setup();
  vm.runInContext("progressCenterView='legacy'", ctx);
  assert.match(ctx.renderProgressCenter(), /legacy schedule/);
});

test('quality and viewer roles can navigate progress center without supply write permission',()=>{
  const rolesStart=html.indexOf('const ROLES='),rolesEnd=html.indexOf('const TAB_LABELS=',rolesStart);
  assert(rolesStart>=0&&rolesEnd>rolesStart);
  const roleCtx=vm.createContext({});
  vm.runInContext(html.slice(rolesStart,rolesEnd),roleCtx);
  const roles=vm.runInContext('ROLES',roleCtx);
  for(const role of ['qc','viewer'])assert(roles[role].tabs.includes('schedule'),`${role} can navigate`);
  const ctx=setup();
  for(const role of ['qc','viewer','sales','ai']){
    ctx.ROLE=role;
    assert.equal(ctx.canWriteSupplyChain(),false,`${role} cannot write supply jobs`);
  }
  ctx.ROLE='qc';
  assert.doesNotMatch(ctx.renderProgressOrders(),/到訂單核對 →/);
  ctx.ROLE='viewer';
  assert.match(ctx.renderProgressOrders(),/到訂單核對 →/);
  for(const role of ['purchase','warehouse']){
    ctx.ROLE=role;
    assert.equal(ctx.canWriteSupplyChain(),true,`${role} can write supply jobs`);
  }
});

test('production queue separates exact evidence, legacy matches and unclassified or ambiguous work',()=>{
  const ctx=setup();
  const base={id:'A-a',no:'SFG-1',productId:'m1',orderType:'半成品',qty:3,due:'2026-12-01'};
  const model=(order,schedules=[],picks=[])=>ctx.productionQueueRows([order],schedules,picks)[0]?.status;
  assert.equal(model(base),'待安排');
  assert.equal(model(base,[{ref:'aa'}]),'已有排程');
  assert.equal(model(base,[{ref:'SFG-2、SFG-1'}]),'待核對');
  assert.equal(model(base,[],[{source_order_notion_page_id:'aa',status:'已領料'}]),'已有領料紀錄');
  assert.equal(model(base,[],[{source_order_notion_page_id:'aa',status:'已沖銷'}]),'待安排');
  assert.equal(model(base,null,[]),'待核對');
  assert.equal(model({...base,hasMany:true}),'待核對');
  assert.equal(model({...base,orderType:''}),'待核對');
  assert.equal(model({...base,orderType:'蝦皮'}),undefined);
  assert.equal(model({...base,orderType:'國內'}),undefined);
});
test('production queue tab is visible only to the existing manager and Vic roles',()=>{
  const ctx=setup();
  vm.runInContext("progressCenterView='legacy'",ctx);
  assert.doesNotMatch(ctx.renderProgressCenter(),/待安排生產/);
  ctx.ROLE='manager';
  assert.match(ctx.renderProgressCenter(),/待安排生產/);
  assert.match(ctx.renderProgressCenter(),/生產排程檢視/);
  ctx.TOKEN='';
  assert.doesNotMatch(ctx.renderProgressCenter(),/待安排生產/);
});
test('production queue keeps scheduling and picking independent and opens only the exact linked pick',()=>{
  const ctx=setup();
  ctx.ROLE='manager';
  ctx.scheduleCanEdit=()=>true;
  ctx.mapSupabasePick=row=>row;
  const opened=[],messages=[];
  ctx.showPickingRecordDetails=pick=>opened.push(pick.id);
  ctx.showToast=message=>messages.push(message);
  const orders=[{id:'order-a',no:'QA-A',orderType:'半成品',qty:20,productId:'mat-a'},
    {id:'order-b',no:'QA-B',orderType:'半成品',qty:15,productId:'mat-b'}];
  const picks=[
    {id:'pick-a',pick_number:'PK-SAME',source_order_notion_page_id:'ordera',status:'缺料待補'},
    {id:'pick-b',pick_number:'PK-SAME',source_order_notion_page_id:'order-b',status:'已領料',production_quantity:15,
      items:[{required_quantity:15,picked_quantity:15}]},
    {id:'inactive',source_order_notion_page_id:'order-a',status:'已沖銷'},
  ];
  const rows=ctx.productionQueueRows(orders,[{ref:'order-a'}],picks);
  const first=rows.find(row=>row.id==='order-a'),second=rows.find(row=>row.id==='order-b');
  assert.equal(first.scheduleState,'已有排程');
  assert.equal(first.pickingState,'缺料待補');
  assert.match(first.next,/補料/);
  assert.equal(second.scheduleState,'未查到排程');
  assert.equal(second.pickingState,'已領料');
  assert.equal(ctx.productionQueueRows([orders[0]],null,[])[0].scheduleState,'未能確認');
  assert.equal(ctx.productionQueueRows([orders[0]],[],null)[0].pickingState,'未能確認');
  ctx.fixtureRows=rows;
  vm.runInContext("productionQueue={owner:TOKEN,role:ROLE,rows:fixtureRows,total:2,missing:[],readAt:''}",ctx);
  const markup=ctx.renderProductionQueue();
  assert.match(markup,/清單共 2 筆/);
  assert.match(markup,/待核對 <b>2<\/b>/);
  assert.match(markup,/<b>排程<\/b> · 已有排程<br><b>領料<\/b> · 缺料待補/);
  assert.match(markup,/data-order-id="order-a" data-pick-id="pick-a"/);
  assert.doesNotMatch(markup,/data-pick-id="inactive"|>安排生產</);
  ctx.openProductionQueuePick('order-a','pick-b');
  assert.equal(messages.length,1);
  ctx.openProductionQueuePick('order-a','pick-a');
  ctx.ROLE='viewer';
  ctx.openProductionQueuePick('order-b','pick-b');
  assert.deepEqual(opened,['pick-a']);
});
test('an exact schedule does not conceal absent, ambiguous or incorrect stock-issue evidence',()=>{
  const ctx=setup();
  const order={id:'order-a',no:'SFG-QA',orderType:'半成品',qty:120,productId:'mat-a'};
  const schedule=[{ref:order.id}];
  const good={id:'pick-a',source_order_notion_page_id:order.id,status:'已領料',production_quantity:120,
    items:[{required_quantity:240,picked_quantity:240}]};
  const read=picks=>ctx.productionQueueRows([order],schedule,picks)[0];
  assert.equal(read([]).scheduleState,'已有排程');
  assert.match(read([]).next,/確認原單領料後/);
  assert.match(read(null).next,/正式領料來源待核對/);
  assert.equal(read([good,{...good,id:'pick-b'}]).pickingState,'多張有效領料單');
  assert.equal(read([{...good,production_quantity:100}]).pickingState,'領料生產件數待核對');
  assert.equal(read([{...good,production_quantity:100}]).pickingQty,100);
  assert.equal(read([{...good,items:[{required_quantity:240,picked_quantity:239}]}]).pickingState,'領料明細待核對');
  assert.equal(read([good,{...good,id:'pick-closed',status:'已封存'}]).pickingState,'已領料');
  assert.match(read([good]).next,/等候生管來源核對/);
});
test('a stocked assembly remains available after ERP moves to production until fully dispatched',()=>{
  const ctx=setup();
  const order={id:'order-a',no:'SFG-QA-024',orderType:'半成品',qty:120,productId:'mat-a',erpStatus:'生產中'};
  const pick={id:'pick-a',source_order_notion_page_id:order.id,status:'已領料',production_quantity:120,
    items:[{required_quantity:240,picked_quantity:240}]};
  const work={issueState:'issued',planned:120,progress:{allocated:60}};
  const read=()=>ctx.productionQueueRows([order],[],[pick],new Map([['ordera',work]]));
  assert.equal(read()[0].status,'可派工');
  assert.equal(read()[0].next,'尚未派工 60 件');
  work.issueState='pending';assert.equal(read().length,0);
  work.issueState='issued';work.progress.allocated=120;assert.equal(read().length,0);
});
test('production queue comparison filters the very same assembly and ERP status',()=>{
  const ctx=setup(),opened=[];
  ctx.ROLE='manager';
  const filters={q:'舊搜尋',type:'domestic',status:'生產中',date:'30',hide:true,deadline:'overdue'};
  ctx.getOrderFilters=()=>filters;
  ctx.setOrderSearchDraft=value=>assert.equal(value,'');
  ctx.switchTab=tab=>opened.push(tab);
  ctx.openProductionQueueInOrders();
  assert.deepEqual(filters,{q:'',type:'sfg',status:'待排程',date:'0',hide:false,deadline:''});
  assert.deepEqual(opened,['orders']);
});
test('manual global sync loads the visible production queue and coalesces in-flight requests',async()=>{
  const ctx=setup();
  ctx.ROLE='manager';
  const tabLoader=html.slice(html.indexOf('async function loadTabData('),html.indexOf('function invalidateBackgroundDataRefresh('));
  vm.runInContext(`${tabLoader}\nprogressCenterView='productionQueue';`,ctx);
  let release,reads=0;
  ctx.readProductionQueueSnapshot=async snapshot=>{
    reads++;
    await new Promise(resolve=>{release=resolve;});
    snapshot.rows=[];
  };
  const view=ctx.loadProductionQueue();
  const sync=ctx.loadTabData('schedule',{force:true});
  assert.equal(reads,1);
  release();
  await Promise.all([view,sync]);
  assert.equal(ctx.currentProductionQueue().loading,false);
  await ctx.loadTabData('schedule');
  assert.equal(reads,1);
});
test('production queue rejects an incomplete source with a repeating pagination cursor',async()=>{
  const ctx=setup();
  ctx.orderTimelineNotion=async()=>({results:[],has_more:true,next_cursor:'repeated'});
  await assert.rejects(ctx.readProductionQueuePages('fixture',{}),/資料分頁未完成/);
});

test('production queue stops an earlier read after a role change with the same token',async()=>{
  const ctx=setup();
  ctx.ROLE='manager';
  ctx.DB={orders:'orders',schedule:'schedule'};
  ctx.AbortSignal=AbortSignal;
  ctx.pickingWorkerRequest=async()=>({source:'supabase',rows:[]});
  ctx.fetchWorkerInventoryVersions=async()=>null;
  let release;
  const firstPage=new Promise(resolve=>{release=resolve;});
  const calls=[];
  ctx.orderTimelineNotion=async(_method,path,body)=>{
    calls.push({path,cursor:body.start_cursor,role:ctx.ROLE});
    if(path.includes('/orders/')&&!body.start_cursor&&ctx.ROLE==='manager')return firstPage;
    return {results:[],has_more:false};
  };
  const first=ctx.loadProductionQueue();
  ctx.ROLE='vic';
  await ctx.loadProductionQueue();
  release({results:[],has_more:true,next_cursor:'old-page-2'});
  await first;
  assert(calls.some(call=>call.role==='vic'&&call.path.includes('/orders/')&&!call.cursor));
  assert(!calls.some(call=>call.cursor==='old-page-2'));
});
test('production materials use matching official snapshots and suppress hints for protected rows',()=>{
  const ctx=setup();
  const versions={inventory:'inv-v1',bom:'bom-v1'};
  ctx._coreDataVersions=versions;
  ctx._bomDataSource='supabase';
  ctx._bomDataReady=true;
  ctx.mats=[{source:'supabase'}];
  assert.equal(ctx.productionQueueMaterialsCurrent(versions),true);
  assert.equal(ctx.productionQueueMaterialsCurrent({inventory:'inv-v2',bom:'bom-v1'}),false);
  ctx._bomDataSource='notion-fallback';
  assert.equal(ctx.productionQueueMaterialsCurrent(versions),false);
  ctx._bomDataSource='supabase';
  ctx.isFresh=()=>false;
  assert.equal(ctx.productionQueueMaterialsCurrent(versions),false);
  assert.match(ctx.renderProductionQueueMaterials({status:'待安排'},false),/物料待核對/);
  assert.equal(ctx.renderProductionQueueMaterials({status:'已有領料紀錄'},true),'');
  ctx.orderWorkDecision=order=>{
    assert.equal(order.status,'待排程');
    assert.equal(order.productId,'part-1');
    return {label:'缺料 1 項',blocked:true,items:[
      {code:'QA-OK',stock:1,needed:1,missing:0},
      {code:'QA-SHORT',stock:0.002,needed:0.0085,missing:0.0085-0.002},
    ]};
  };
  const rendered=ctx.renderProductionQueueMaterials({status:'待安排',productId:'part-1'},true);
  assert.match(rendered,/缺料 1 項/);
  assert.match(rendered,/需求 0\.0085 · 現有 0\.002 · 缺口 0\.0065/);
  assert.ok(rendered.indexOf('QA-SHORT')<rendered.indexOf('QA-OK'));
  assert.match(rendered,/保留量、品檢隔離/);
});

const planModuleStart=html.indexOf('let schedules = [];',end);
const planModuleEnd=html.indexOf('// 📝 共用記事 / 行事曆',planModuleStart);
const planDb='22222222-2222-4222-8222-222222222222';
const planId='33333333-3333-4333-8333-333333333333';
const planOrderId='44444444-4444-4444-8444-444444444444';
const planUpdated='2026-10-01T00:00:00.000Z';

function planSetup(role='manager'){
  const ctx=setup([{id:planOrderId,no:'ORD-100',matCode:'Z-100',qty:8,status:'生產中',deadline:'2026-10-05'}]);
  const messages=[];
  const host={innerHTML:''};
  const page={id:planId,object:'page',parent:{database_id:planDb},last_edited_time:planUpdated,
    properties:{
      '排程名稱':{title:[{text:{content:'合成組立'}}]},'類型':{select:{name:'生產'}},
      '開始日期':{date:{start:'2026-09-30T09:00:00+08:00'}},'結束日期':{date:{start:'2026-10-03'}},
      '狀態':{select:{name:'進行中'}},'關聯訂單號':{rich_text:[{text:{content:planOrderId}}]},
    },
  };
  Object.assign(ctx,{ROLE:role,DB:{schedule:planDb},_notionCacheEpoch:0,CURRENT_TAB:'schedule',
    isAdminRole:()=>['vic','manager'].includes(ctx.ROLE),isViewOnly:()=>['viewer','ai'].includes(ctx.ROLE),
    getTitle:(p,k)=>p?.[k]?.title?.[0]?.text?.content||'',getRichText:(p,k)=>p?.[k]?.rich_text?.[0]?.text?.content||'',
    document:{getElementById:()=>host},openSharedModal:()=>{},isModalOpen:()=>true,closeModal:()=>{},
    showToast:(message)=>messages.push(message),notionAPI:async()=>page,
  });
  vm.runInContext(html.slice(planModuleStart,planModuleEnd),ctx);
  ctx.page=page;
  vm.runInContext("scheduleOwner={token:TOKEN,role:ROLE};scheduleReadAt='2026-10-02T00:00:00Z';schedules=[parseSchedulePage(page)];progressCenterView='legacy';",ctx);
  return {ctx,messages,host,page};
}

function planForm(overrides={}){
  const feedback={setAttribute(){}};
  const button={disabled:false};
  const values={title:'合成組立',kind:'生產',priority:'🟡 一般',start:'2026-09-30',end:'2026-10-03',person:'甲班',status:'進行中',orderId:planOrderId,note:'測試',...overrides};
  return {feedback,button,dataset:{scheduleVersion:planUpdated},isConnected:true,
    elements:Object.fromEntries(Object.entries(values).map(([key,value])=>[key,{value}])),
    querySelector:selector=>selector.startsWith('button')?button:feedback};
}

test('schedule cards link by stable ID and preserve cross-month entries and unresolved text references',()=>{
  const {ctx}=planSetup();
  const result=ctx.renderSchedule();
  assert.match(result,/ORD-100[\s\S]*生產中/);
  assert.match(result,/查看訂單完整進度/);
  const row=vm.runInContext("scheduleWorkRows(schedules,scheduleFilters,scheduleOrderIndex(orders),'2026-10-02')[0]",ctx);
  assert(ctx.scheduleCoversDay(row,'2026-10-01'));
  assert(!ctx.scheduleCoversDay(row,'2026-10-04'));
  vm.runInContext("schedules[0].orderRef='ORD-100';",ctx);
  assert.match(ctx.renderSchedule(),/ORD-100[\s\S]*原單待核對/);
  assert.doesNotMatch(ctx.renderSchedule(),/查看訂單完整進度/);
});

test('queue separates full dispatch, today targets and mismatches, never counts a linked customer twice',()=>{
  const ctx=setup(),order={id:'ORD-A',no:'QA',orderType:'國內',qty:10,productId:'part',erpStatus:'待排程'};
  const pick={id:'pk',source_order_notion_page_id:'orda',status:'已領料',production_quantity:10,items:[{required_quantity:2,picked_quantity:2}]};
  const work={kind:'domestic',issueState:'issued',productId:'part',planned:10,erpStatus:'待排程'};
  const row=(patch={})=>ctx.productionQueueRows([order],[],[pick],new Map([['orda',{...work,...patch}]]))[0];
  assert.equal(row().group,'可派工');
  assert.equal(row({linkedAssembly:{id:'child'}}),undefined);
  assert.equal(row({hasStandaloneProgress:true}).group,'待核對');
  assert.equal(row({daily:{target:3}}).group,'已排今日工作');
  assert.equal(row({progress:{allocated:10}}).group,'已全數派工');
  assert.equal(row({progress:{allocated:4}}).next,'尚未派工 6 件');
  for(const stale of [{planned:9},{productId:'other'},{erpStatus:'生產中'},{progress:{}},{progress:{allocated:11}}]){
    assert.equal(row(stale).group,'待核對');
  }
});
test('inactive plans do not block rescheduling and a floor plan never offers duplicate scheduling',()=>{
  const ctx=setup(),id='10000000-1234-4777-8888-000000000000';
  const order={id:id.replaceAll('-',''),no:'QA',orderType:'半成品',productId:'m',qty:3};
  const row=status=>ctx.productionQueueRows([order],[{ref:id,status}],[])[0];
  assert.equal(row('進行中').scheduleState,'已有排程');
  for(const status of ['已完成','取消','已取消'])assert.equal(row(status).group,'待安排');
  assert.equal(ctx.productionQueueRows([order],[],[],new Map([[order.id,{floorPlan:{startAt:'2026-12-01'}}]]))[0].group,'待核對');
});
test('calendar KPI and search open all matching records and reset removes stale day',()=>{
  const {ctx}=planSetup();
  vm.runInContext("Object.assign(scheduleFilters,{view:'calendar',day:'2027-02-02',month:'2027-02'});schedules[0].endDate='2026-10-09'",ctx);
  assert.match(ctx.renderSchedule(),/所選日期沒有符合/);
  ctx.updateScheduleFilter('focus','deliveryRisk');
  assert.match(ctx.renderSchedule(),/排程晚於交期 1 筆[\s\S]*合成組立/);
  ctx.updateScheduleFilter('view','calendar');
  ctx.updateScheduleFilter('q','ord-100');
  assert.match(ctx.renderSchedule(),/查看訂單完整進度/);
  ctx.resetScheduleFilters();
  assert.equal(vm.runInContext('scheduleFilters.day+scheduleFilters.month',ctx),'');
});
test('floor calendar uses Taipei start, no invented end, no stale plan when the source fails',async()=>{
  const {ctx,page}=planSetup();
  ctx.window.erpWorkstation={allowed:()=>true};
  ctx.readProductionQueuePages=async()=>[page];
  ctx.taipeiDateKey=d=>new Date(d.getTime()+28800000).toISOString().slice(0,10);
  ctx.readProductionPlanning=async()=>new Map([['x',{id:planOrderId,number:'TEST-X',erpStatus:'待排程',floorPlan:{
    startAt:'2026-10-01T16:30:00Z',issueBy:'2026-10-01T15:00:00Z'}}]]);
  await ctx.loadSchedule();
  ctx.updateScheduleFilter('type','現場開工');
  assert.match(ctx.renderSchedule(),/預計開工[\s\S]*00:30/);
  assert.doesNotMatch(ctx.renderSchedule(),/編輯排程/);
  ctx.updateScheduleFilter('view','calendar');
  assert.match(ctx.renderSchedule(),/2026-10-02，1 筆排程/);
  assert.match(ctx.renderSchedule(),/2026-10-03，0 筆排程/);
  ctx.readProductionPlanning=async()=>{throw Error('offline');};
  await ctx.loadSchedule();
  assert.match(ctx.renderSchedule(),/現場開工時間未完整讀取/);
  assert.doesNotMatch(ctx.renderSchedule(),/TEST-X/);
});
test('editing exposes all planning fields and leaves unchanged status and timestamps intact',async()=>{
  const {ctx,host,page}=planSetup();
  ctx.openScheduleForm(vm.runInContext('schedules[0]',ctx));
  for(const field of ['title','kind','priority','start','end','person','status','orderId','note'])assert.match(host.innerHTML,new RegExp('name="'+field+'"'));
  assert.match(host.innerHTML,/2026-09-30/);
  assert.match(host.innerHTML,/2026-10-03/);
  let write=null;
  ctx.notionAPI=async(method,_endpoint,body,scope)=>{
    if(method==='GET')return page;
    write={properties:body.properties,scope};
    return page;
  };
  ctx.loadSchedule=async()=>true;
  const reversed=planForm({end:'2026-09-20'});
  await ctx.saveSchedule(planId,reversed);
  assert.match(reversed.feedback.textContent,/不能早於/);
  assert.equal(write,null);
  await ctx.saveSchedule(planId,planForm());
  assert.equal(write.scope,'production_schedule');
  assert.equal(write.properties['開始日期'],undefined);
  assert.equal(write.properties['狀態'],undefined);
  assert.equal(write.properties['關聯訂單號'],undefined);
  await ctx.saveSchedule(planId,planForm({orderId:''}));
  assert.equal(write.properties['關聯訂單號'].rich_text.length,0);
  await ctx.saveSchedule(planId,planForm({end:''}));
  assert.equal(write.properties['結束日期'].date,null);
});

test('schedule write preserves edits on stale source, avoids an uncertain repeat and distinguishes failed reload',async()=>{
  const {ctx,messages,page}=planSetup();
  let writes=0;
  let conflictRequests=0;
  ctx.notionAPI=async(method,_path,body)=>{
    conflictRequests++;
    assert.equal(method,'PATCH');
    assert.equal(body.expected_last_edited_time,planUpdated);
    assert.deepEqual(Object.keys(body.expected_properties),Object.keys(body.properties));
    assert.equal(body.expected_properties['負責人'],null);
    return {object:'error',status:409,code:'schedule_version_conflict'};
  };
  const stale=planForm();
  await ctx.saveSchedule(planId,stale);
  assert.match(stale.feedback.textContent,/排程已由其他人更新/);
  assert.equal(stale.elements.person.value,'甲班');
  assert.equal(conflictRequests,1);

  ctx.notionAPI=async()=>(writes++,{object:'error',code:'schedule_write_unknown'});
  const uncertain=planForm();
  await ctx.saveSchedule('',uncertain);
  await ctx.saveSchedule('',uncertain);
  assert.match(uncertain.feedback.textContent,/尚未確認/);
  assert.equal(uncertain.button.disabled,true);
  assert.equal(writes,1);

  ctx.notionAPI=async()=>(writes++,page);
  ctx.loadSchedule=async()=>false;
  await ctx.saveSchedule('',planForm());
  assert(messages.some(m=>m.includes('已儲存，但清單更新失敗')));
  assert.equal(writes,2);
});

test('review roles and stale schedule reads keep editing unavailable',async()=>{
  const {ctx}=planSetup('viewer');
  assert.match(ctx.renderSchedule(),/合成組立/);
  assert.doesNotMatch(ctx.renderSchedule(),/新增排程|編輯排程/);
  let writes=0;
  ctx.notionAPI=async()=>(writes++,{});
  await ctx.saveSchedule('',planForm());
  assert.equal(writes,0);
  ctx.ROLE='manager';
  assert.doesNotMatch(ctx.renderSchedule(),/合成組立/);
  vm.runInContext("scheduleOwner={token:TOKEN,role:ROLE};scheduleLoadError='來源失敗';",ctx);
  assert.match(ctx.renderSchedule(),/上次讀回/);
  assert.doesNotMatch(ctx.renderSchedule(),/編輯排程/);
});

test('denied schedule writes keep the form open, retain input and avoid a success announcement',async()=>{
  const {ctx,messages}=planSetup();
  let closed=0;
  ctx.closeModal=()=>closed++;
  ctx.notionAPI=async()=>({object:'error',status:403});
  const form=planForm({person:'未送出班組'});
  await ctx.saveSchedule('',form);
  assert.equal(closed,0);
  assert.equal(form.elements.person.value,'未送出班組');
  assert.equal(form.button.disabled,false);
  assert.match(form.feedback.textContent,/無法儲存排程/);
  assert.deepEqual(messages,[]);
});

test('Notion response loss and ambiguous server errors never replay a schedule mutation',async()=>{
  const {ctx}=planSetup();
  let calls=0;
  Object.assign(ctx,{AbortSignal,PROXY:'https://synthetic.test',NOTION_MAX_RETRIES:2,
    isMutatingNotionCall:method=>method==='POST'||method==='PATCH',waitNotionTurn:async()=>{}});
  const from=html.indexOf('async function notionProxyRequest('),to=html.indexOf('function advancesNotionCacheEpoch(',from);
  vm.runInContext(html.slice(from,to),ctx);
  for(const fetch of [async()=>{throw Error('Interrupted');},async()=>({status:500,text:async()=>JSON.stringify({object:'error'})})]){
    ctx.fetch=(...args)=>(calls++,fetch(...args));
    const result=await ctx.notionProxyRequest({method:'POST',scope:'production_schedule',endpoint:'pages'});
    assert.equal(result.code,'schedule_write_unknown');
  }
  assert.equal(calls,2);
});
test('a schedule save starts a fresh read and a late pre-save read cannot overwrite the saved row',async()=>{
  const {ctx,page,messages}=planSetup();
  let endFirst;
  const first=new Promise(resolve=>{endFirst=resolve;});
  const updated={...page,last_edited_time:'2026-10-02T00:00:01Z',
    properties:{...page.properties,'負責人':{rich_text:[{text:{content:'甲班'}}]}}};
  let reads=0;
  ctx.readProductionQueuePages=async()=>++reads===1?first:[updated];
  ctx.notionAPI=async(method)=>method==='GET'?page:updated;
  const originalRead=ctx.loadSchedule();
  const save=ctx.saveSchedule(planId,planForm());
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(reads,2);
  endFirst([page]);
  await Promise.all([originalRead,save]);
  assert.match(ctx.renderSchedule(),/甲班/);
  assert(messages.some(message=>message==='排程已儲存'));
});

test('editing one field omits untouched multi-part text and preserves the existing order UUID spelling',async()=>{
  const {ctx,page}=planSetup();
  const compactId=planOrderId.replaceAll('-','');
  page.properties['關聯訂單號']={rich_text:[{text:{content:compactId}}]};
  page.properties['備註']={rich_text:[{text:{content:'第一段'}},{text:{content:'第二段'}}]};
  vm.runInContext('schedules=[parseSchedulePage(page)];',ctx);
  let patch;
  ctx.notionAPI=async(method,_endpoint,body)=>{
    if(method==='GET')return page;
    patch=body.properties;
    return page;
  };
  ctx.loadSchedule=async()=>true;
  await ctx.saveSchedule(planId,planForm({person:'甲班',priority:'',note:'第一段'}));
  assert.deepEqual(Object.keys(patch),['負責人']);
});
test('a save of unchanged scheduling fields does not call Notion',async()=>{
  const {ctx,page}=planSetup();
  page.properties['排程名稱'].title[0].text.content=' 合成組立 ';
  vm.runInContext('schedules=[parseSchedulePage(page)];',ctx);
  let requests=0;
  ctx.notionAPI=async()=>{requests++;};
  const form=planForm({person:'',priority:'',note:''});
  await ctx.saveSchedule(planId,form);
  assert.equal(requests,0);
  assert.match(form.feedback.textContent,/沒有變更/);
});

test('a closed or replaced form still reports unconfirmed writes to the active session',async()=>{
  for(const disconnected of [false,true]){
    const {ctx,messages}=planSetup();
    let isOpen=true,reply;
    ctx.isModalOpen=()=>isOpen;
    ctx.notionAPI=()=>new Promise(resolve=>{reply=resolve;});
    const form=planForm();
    const save=ctx.saveSchedule('',form);
    isOpen=false;
    if(disconnected)form.isConnected=false;
    reply({object:'error',code:'schedule_write_unknown'});
    await save;
    assert(messages.some(text=>/結果尚未確認/.test(text)));
  }
});

test('superseded schedule pagination stops before dispatching the next read',async()=>{
  const {ctx,page}=planSetup();
  let resolveOldPage;
  const oldPage=new Promise(resolve=>{resolveOldPage=resolve;});
  const requests=[];
  ctx.orderTimelineNotion=async(_method,_endpoint,body)=>{
    requests.push(body.start_cursor||'first');
    if(requests.length===1)return oldPage;
    return {results:[page],has_more:false};
  };
  const oldRead=ctx.loadSchedule();
  const newRead=ctx.loadSchedule({afterSave:true});
  assert.equal(await newRead,true);
  resolveOldPage({results:[page],has_more:true,next_cursor:'old-cursor'});
  assert.equal(await oldRead,false);
  assert.deepEqual(requests,['first','first']);
  assert.match(ctx.renderSchedule(),/合成組立/);
});
