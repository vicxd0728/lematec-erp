const fs=require('node:fs'),vm=require('node:vm'),path=require('node:path');
const assert=require('node:assert/strict');
const {test}=require('node:test');
const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const source=html.slice(html.indexOf('function leaveHoursFromDays('),html.indexOf('function renderLeave(){'));
function setup(extra={}){
 const ctx=vm.createContext({escapeHtml:esc,normalizeLeaveStatus:s=>s==='approved'?'審核通過':s||'待審核',leaveDurationLabel:l=>`${l.days} 天（${l.hours} 小時）`,ROLE:'ai',ROLES:{ai:{tabs:['leave']}},leaves:[],showToast:()=>{},openSharedModal:()=>{},...extra});
 vm.runInContext(source,ctx);return ctx;
}
test('half B5 form includes stored fields, review status and stamp box without signatures',()=>{
 const c=setup(),doc=c.buildLeavePrintDocument({id:'l-1',name:'測試人員',title:'倉管',type:'事假',proxy:'代理甲',dateFrom:'2026-10-13',dateTo:'2026-10-14',days:1.5,hours:12,reason:'第一行\n第二行',status:'待審核'},'2026-10-13T02:00:00Z');
 for(const text of ['測試人員','倉管','事假','代理甲','2026-10-13','2026-10-14','1.5 天（12 小時）','第一行\n第二行','待審核','蓋章方框','紀錄：l-1'])assert.ok(doc.includes(text),text);
 assert.match(doc,/@page\{size:182mm 257mm;margin:7mm\}/);assert.match(doc,/grid-template-rows:119mm 119mm;gap:4mm/);
 assert.doesNotMatch(doc,/申請人簽名|主管簽核|列印不代表核准|簽名欄供紙本簽核/);
 assert.doesNotMatch(doc,/<script|https?:\/\//i);
});
test('untrusted staff content cannot execute in printed HTML and long reasons are retained',()=>{
 const c=setup(),reason='<img src=x onerror=alert(1)>\n'+ '長'.repeat(3000);
 const doc=c.buildLeavePrintDocument({name:'<script>alert(1)</script>',reason,reviewer:'<b>主管</b>',rejectReason:'<svg onload=x>',status:'不通過'});
 const parts=[...doc.matchAll(/<div class="reason">([\s\S]*?)<\/div>/g)].map(x=>x[1]).join('');
 assert.equal(parts,esc(reason+'\n不通過原因：<svg onload=x>'));assert.ok(doc.includes('&lt;script&gt;'));assert.doesNotMatch(doc,/<script|<img|<svg/);assert.doesNotMatch(doc,/overflow:hidden|text-overflow:ellipsis/);
});
test('dates have year and Taiwan time irrespective of browser locale; missing values do not invent review',()=>{
 const c=setup();assert.match(c.leavePrintDateTime('2026-12-31T18:05:00Z'),/2027.*01.*01.*02:05/);
 const doc=c.buildLeavePrintDocument({status:'待審核',dateFrom:'2026-10-13'});assert.ok(doc.includes('審核人：—'));assert.ok(doc.includes('審核時間：—'));assert.ok(doc.includes('2026-10-13'));
});
test('preview only uses existing accessible record and does not write business data',()=>{
 let opened=0,toasts=0;const frame={},modal={};const c=setup({leaves:[{id:'l1',name:'甲'}],document:{getElementById:id=>id==='modalInner'?modal:frame},openSharedModal:()=>opened++,showToast:()=>toasts++});
 c.openLeavePrint('missing');assert.equal(opened,0);c.openLeavePrint('l1');assert.equal(opened,1);assert.match(frame.srcdoc,/甲/);assert.match(modal.innerHTML,/sandbox="allow-same-origin allow-modals"/);
 c.ROLES.ai.tabs=[];c.openLeavePrint('l1');assert.equal(opened,1);assert.equal(toasts,2);assert.doesNotMatch(source,/notionAPI|updatePage|fetch\(|logUserAction/);
});
test('print waits for frame and fonts; missing frame is safe and cancellation does not change state',async()=>{
 let calls=[];const frame={dataset:{ready:'true'},contentDocument:{querySelectorAll:()=>[{scrollHeight:100,clientHeight:100,scrollWidth:100,clientWidth:100}],fonts:{ready:Promise.resolve().then(()=>calls.push('fonts'))}},contentWindow:{focus:()=>calls.push('focus'),print:()=>calls.push('print')}};
 const c=setup({document:{getElementById:id=>id==='leavePrintFrame'?frame:{}}});await c.printLeaveDocument();assert.deepEqual(calls,['fonts','focus','print']);
 frame.dataset.ready='false';await c.printLeaveDocument();assert.equal(calls.length,3);
});
test('two forms per B5 page; odd last page stays unfilled without duplication',()=>{
 const c=setup();
 for(const n of [1,2,3,5]){
  const doc=c.buildLeavePrintDocument(Array.from({length:n},(_,i)=>({id:`ROW-${i}`,name:`EMP-${i}`})));
  assert.equal((doc.match(/<section class="print-page"/g)||[]).length,Math.ceil(n/2));
  assert.equal((doc.match(/<article class="sheet"/g)||[]).length,n);
  for(let i=0;i<n;i++)assert.equal(doc.split(`紀錄：ROW-${i}`).length-1,1);
 }
});
test('continuation preserves unicode and newlines and stays in bounded chunks',()=>{
 const c=setup(),raw='😀長文\n'.repeat(100);const chunks=c.leavePrintReasonChunks(raw);
 assert.equal(chunks.join(''),raw);for(const part of chunks){assert.ok(Array.from(part).length<=120);assert.ok((part.match(/\n/g)||[]).length<=3);}
 assert.match(c.buildLeavePrintDocument({id:'long',reason:raw}),/續頁/);
});
test('batch selection deduplicates across filtered sets, clears all and rejects stale records',()=>{
 const button={setAttribute(k,v){this[k]=v;}},els=[{value:'a'},{value:'b'}];let opened=[],warn=[];
 const c=setup({leaves:[{id:'a'},{id:'b'},{id:'c'}],document:{getElementById:()=>button,querySelectorAll:()=>els},showToast:m=>warn.push(m)});
 c.openLeavePrintPreview=rows=>opened.push(rows.map(x=>x.id));
 c.openBatchLeavePrint();assert.equal(warn.length,1);
 c.selectVisibleLeavePrint();c.toggleLeavePrintSelection('a',true);c.toggleLeavePrintSelection('c',true);c.openBatchLeavePrint();assert.deepEqual(Array.from(opened[0]),['a','b','c']);assert.match(button.textContent,/3/);assert.equal(button['aria-label'],button.textContent);
 c.leaves.pop();c.openBatchLeavePrint();assert.equal(opened.length,1);assert.equal(warn.length,2);
 c.selectVisibleLeavePrint(true);assert.match(button.textContent,/0/);assert.ok(els.every(el=>!el.checked));
});
test('layout overflow blocks printing rather than clipping content',async()=>{
 let printed=false;const frame={dataset:{ready:'true'},contentDocument:{querySelectorAll:()=>[{scrollHeight:180,clientHeight:100}]},contentWindow:{print:()=>printed=true}},button={},message={};
 const c=setup({document:{getElementById:id=>id==='leavePrintFrame'?frame:id==='leavePrintButton'?button:message}});
 assert.equal(await c.prepareLeavePrint(),false);assert.equal(button.disabled,true);assert.match(message.textContent,/超出半張 B5/);await c.printLeaveDocument();assert.equal(printed,false);
});
test('pending and historical records both offer printing independent of mutation access',()=>{
 const render=html.slice(html.indexOf('function renderLeave(){'),html.indexOf('const leaveStats =',html.indexOf('function renderLeave(){')));
 assert.equal((render.match(/onclick="openLeavePrint\('/g)||[]).length,2);
});

test('clock range excludes only the overlap with lunch and rejects zero chargeable time',()=>{
 const c=setup();
 for(const [start,end,minutes,lunch] of [
  ['10:00','15:00',240,60],['11:45','12:30',15,30],['12:30','13:20',20,30],
  ['11:00','12:00',60,0],['13:00','13:01',1,0],['09:00','17:00',420,60]
 ]){
  const actual=c.leaveClockRange(start,end);
  assert.deepEqual([actual.minutes,actual.lunch],[minutes,lunch]);
 }
 for(const [start,end] of [['12:00','13:00'],['12:30','12:30'],['17:00','11:00'],['','13:30'],['25:00','15:00']]){
  assert.equal(typeof c.leaveClockRange(start,end).error,'string');
 }
});

test('time fields derive exact minutes while date-only records keep their entered units and ISO dates',()=>{
 const values={mode:'time',from:'2026-12-09',to:'2026-12-12',time_from:'11:29',time_to:'13:00',hours:'8',days:'1'};
 const c=setup({document:{getElementById:key=>({value:values[key.replace(/^lv_/,'')]})}});
 const period=c.readLeavePeriod('lv'), props=c.leavePeriodDateProperties(period);
 assert.equal(period.dateTo,'2026-12-09');
 assert.equal(period.hours,31/60);
 assert.equal(period.days,31/480);
 assert.equal(props['請假日期起'].date.start,'2026-12-09T11:29:00+08:00');
 assert.equal(props['請假日期迄'].date.start,'2026-12-09T13:00:00+08:00');
 assert.equal(c.leaveDurationLabel(period),'31 分鐘');
 values.mode='date';
 const legacy=c.leavePeriodDateProperties(c.readLeavePeriod('lv'));
 assert.equal(legacy['請假日期起'].date.start,'2026-12-09');
 assert.equal(legacy['請假日期迄'].date.start,'2026-12-12');
 assert.equal(legacy['請假時數'].number,8);
});

test('Notion readback maps time to Taipei and prints both endpoints on the half-B5 form',()=>{
 const c=setup(),p=c.mapLeavePeriodDates({
  '請假日期起':{date:{start:'2026-12-09T02:05:00Z'}},
  '請假日期迄':{date:{start:'2026-12-09T15:00:00+08:00'}}
 });
 assert.deepEqual([p.dateFrom,p.timeFrom,p.dateTo,p.timeTo],['2026-12-09','10:05','2026-12-09','15:00']);
 const doc=c.buildLeavePrintDocument([{...p,id:'TIMED',hours:235/60},{id:'LEGACY',dateFrom:'2026-12-11',dateTo:'2026-12-12',hours:16,days:2}]);
 assert.match(doc,/2026-12-09 10:05/);
 assert.match(doc,/2026-12-09 15:00/);
 assert.match(doc,/3 小時 55 分鐘/);
 assert.match(doc,/日期起<\/th><td>2026-12-11/);
 assert.equal((doc.match(/<section class="print-page"/g)||[]).length,1);
});

test('create and edit apply the same validated period and never submit an all-lunch selection',async()=>{
 const dbWrites=[],alerts=[],values={};
 for(const prefix of ['lv','elv']){
  Object.entries({mode:'time',name:'fixture',from:'2026-12-09',time_from:'10:00',time_to:'15:00'}).forEach(([k,v])=>values[prefix+'_'+k]=v);
 }
 const c=setup({
  document:{getElementById:id=>({value:values[id]||''})},DB:{leave:'mock-leave'},
  leaves:[{id:'test-record',name:'fixture'}],closeModal:()=>{},renderTab:()=>{},
  assertNotionPage:r=>r,notionAPI:async(_method,_url,p)=>{dbWrites.push(p.properties);return {id:'new'};},
  updatePage:async(_id,p)=>dbWrites.push(p),ensureLeaveEmployeeRecord:async()=>null,syncLeaveStatsTransition:async()=>{},
  logUserAction:()=>{},refreshAffectedData:async()=>{},showToast:m=>alerts.push(m),
 });
 vm.runInContext(html.slice(html.indexOf('async function submitLeave(){'),html.indexOf('async function doApproveLeave('))+
  html.slice(html.indexOf('async function saveEditLeave('),html.indexOf('function openDeleteLeave(')),c);
 await c.submitLeave();await c.saveEditLeave('test-record');
 for(const p of dbWrites){
  assert.equal(p['請假時數'].number,4);
  assert.equal(p['請假日期迄'].date.start,'2026-12-09T15:00:00+08:00');
 }
 assert.equal(dbWrites.length,2);
 values.lv_time_from='12:00';values.lv_time_to='13:00';
 await c.submitLeave();
 assert.equal(dbWrites.length,2);
 assert.match(alerts.at(-1),/午休/);
});
