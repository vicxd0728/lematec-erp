const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const {test}=require('node:test'),assert=require('node:assert/strict');
const source=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const start=source.indexOf('function qcHistorySearchState()');
const end=source.indexOf('function orderAuditLogText(',start);
const escapeHtml=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function context(inspections=[],inbounds=[],options={}){
 let renders=0;
 const ctx=vm.createContext({window:{_qcInspections:inspections,_coreLoaded:true},QC_SUB:'inspect',QC_DATE:'0',QC_KIND:'all',QC_FILTER:'all',ROLE:'ai',inbounds,orders:[],mats:[],isViewOnly:()=>true,isAdminRole:()=>false,getInspectionOrders:()=>[],qcInspectionRangeDays:()=>30,qcLoadTimeLabel:()=> '已載入',qcInspectionsReady:()=>true,_qcInspectionsLoading:false,_qcInspectionsError:'',escapeHtml,applySort:(_k,rows)=>rows,document:{getElementById:()=>null},renderTab:()=>renders++,...options});
 require('./helpers/operational_read_context.cjs')(ctx,source);
 vm.runInContext(source.slice(source.indexOf('function renderQCExceptions('),source.indexOf('function qcInspectionsReady(')),ctx);
 vm.runInContext(source.slice(source.indexOf('function qcNeedsInspectionData('),source.indexOf('function setQCKind(')),ctx);
 ctx.pill=escapeHtml;
 vm.runInContext(source.slice(source.indexOf('function qcPendingSearchState('),end),ctx);return {ctx,renders:()=>renders};
}
test('failure filter excludes passed legacy inbound supplements',()=>{
 const {ctx}=context([],[{no:'IB-PASS',qty:1,qcStatus:'品檢通過'},{no:'IB-FAIL',qty:1,qcStatus:'品檢不合格'}],{QC_FILTER:'fail'});
 const out=ctx.renderQCTab();assert.match(out,/IB-FAIL/);assert.doesNotMatch(out,/IB-PASS/);assert.match(out,/舊入料補充 1 筆/);
});

test('legacy inbound supplement retains its exact receipt detail link',()=>{
 const {ctx}=context([],[{id:'receipt-exact',no:'IB-OLD',qcStatus:'品檢不合格',rejectReason:'表面刮傷'}]);
 const out=ctx.renderQCTab();assert.match(out,/data-inbound-id="receipt-exact"/);assert.match(out,/openInboundRecordDetails/);
});
test('filtered-out formal inspection never reappears as legacy supplement',()=>{
 const {ctx}=context([{id:'i',no:'QC-1',orderRef:'IB-PASS',result:'通過'}],[{no:'IB-PASS',qcStatus:'品檢不合格'}],{QC_FILTER:'fail'});
 const out=ctx.renderQCTab();assert.doesNotMatch(out,/入料已檢測補充/);assert.match(out,/正式檢驗 0 筆／舊入料補充 0 筆/);
});
test('query finds formal inspection by number SKU linked order and inspector',()=>{
 const record={id:'i',no:'QC-1',orderRef:'ORD-1',matCode:'Y-GAH-08',inspector:'王小明',result:'通過'};
 const {ctx}=context([record,{id:'j',no:'OTHER',orderRef:'IB-2',result:'通過'}]);
 for(const q of ['qc-1','y-gah','ord-1','小明']){ctx.window._qcHistorySearch={q,draft:q};const out=ctx.renderQCTab();assert.match(out,/QC-1/);assert.doesNotMatch(out,/>OTHER</);assert.match(out,/正式檢驗 1 筆／舊入料補充 0 筆/);}
});
test('legacy query can resolve its material master and obey pass/fail filters',()=>{
 const {ctx}=context([],[{no:'IB-OLD',matId:'m',qcStatus:'品檢通過'}],{mats:[{id:'m',code:'Y-LEGACY',name:'接頭'}],QC_FILTER:'pass'});
 ctx.window._qcHistorySearch={q:'y-legacy',draft:'y-legacy'};assert.match(ctx.renderQCTab(),/IB-OLD/);
 ctx.QC_FILTER='fail';assert.doesNotMatch(ctx.renderQCTab(),/>IB-OLD</);
});
test('query/result text are escaped and searching does not mutate business rows',()=>{
 const rows=[{id:'i',no:'QC-X',result:'<img src=x>'}];const before=JSON.stringify(rows);const {ctx}=context(rows);
 ctx.window._qcHistorySearch={q:'',draft:'"<img>'};const out=ctx.renderQCTab();assert.match(out,/&quot;&lt;img&gt;/);assert.match(out,/&lt;img src=x&gt;/);assert.doesNotMatch(out,/<img src=x>/);assert.equal(JSON.stringify(rows),before);
});
test('apply search trims the draft; reset clears only query result/type and retains date scope',()=>{
 const f=context([] ,[],{QC_DATE:'90'});f.ctx.window._qcHistorySearch={q:'',draft:' Y-GAH '};f.ctx.applyQCHistorySearch();assert.equal(f.ctx.window._qcHistorySearch.q,'Y-GAH');assert.equal(f.renders(),1);
 f.ctx.QC_FILTER='fail';f.ctx.QC_KIND='inbound';f.ctx.resetQCHistoryFilters();assert.equal(f.ctx.QC_DATE,'90');assert.equal(f.ctx.QC_FILTER,'all');assert.equal(f.ctx.QC_KIND,'all');assert.equal(f.ctx.window._qcHistorySearch.q,'');
});
test('no-match search provides recovery without implying an empty source',()=>{
 const {ctx}=context([{id:'i',no:'QC-1',result:'通過'}]);ctx.window._qcHistorySearch={q:'NOT-FOUND',draft:'NOT-FOUND'};
 const out=ctx.renderQCTab();assert.match(out,/目前沒有符合條件/);assert.match(out,/清除搜尋與結果／類型篩選/);assert.match(out,/已載入正式檢驗 1 筆/);
});

test('history uses inspection day over creation day and includes the entire cutoff day',()=>{
 const rows=[{id:'a',no:'QC-RECENT',date:'2026-11-10',created:'2025-01-01',result:'通過'},
 {id:'b',no:'QC-OLD',date:'2026-11-09',created:'2026-11-17',result:'通過'}];
 const {ctx}=context(rows,[],{QC_DATE:'7',todayStr:()=> '2026-11-17',qcInspectionRangeDays:()=>7});
 const out=ctx.renderQCTab();assert.match(out,/QC-RECENT/);assert.doesNotMatch(out,/>QC-OLD</);assert.match(out,/正式檢驗 1 筆/);
 assert.match(out,/檢驗紀錄<span class="badge" aria-label="期間內正式檢驗 1"/);
});

test('report and pending tabs agree when the inbound count is unknown or zero',()=>{
 const {ctx}=context([],[],{QC_SUB:'report',todayStr:()=> '2026-11-17'});
 ctx.window._inboundsLoaded=false;
 let out=ctx.renderQCTab();
 assert.match(out,/入料待檢<span[^>]*>待載入/);
 assert.match(out,/目前待檢<\/div><div class="kpi-num">—<\/div><div class="kpi-sub">入料 待載入 \/ 訂單 0 · 總數待確認/);
 ctx.window._inboundsLoaded=true;
 ctx.window._operationalReads={inbounds:{error:'讀取測試失敗'}};
 out=ctx.renderQCTab();
 assert.match(out,/讀取失敗 \/ 訂單 0 · 總數待確認/);
 ctx.window._operationalReads={};
 ctx.window._inboundDataSource='notion-fallback';
 assert.match(ctx.renderQCTab(),/入料 唯讀備援 \/ 訂單 0 · 總數待確認/);
 ctx.window._inboundDataSource='supabase';
 assert.match(ctx.renderQCTab(),/目前待檢<\/div><div class="kpi-num">0<\/div><div class="kpi-sub">入料 0 \/ 訂單 0<\/div>/);
});
test('switching report and history preserves the chosen type, including all types',()=>{
 const {ctx}=context([],[],{CURRENT_TAB:'qc'});
 ctx.selectQCSub('inspect');
 assert.equal(ctx.QC_KIND,'all');
 ctx.QC_KIND='inbound';
 ctx.selectQCSub('report');
 ctx.selectQCSub('inspect');
 assert.equal(ctx.QC_KIND,'inbound');
});
