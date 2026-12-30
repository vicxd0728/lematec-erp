const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const read=file=>require('node:fs').readFileSync(require('node:path').join(__dirname,'..',file),'utf8');
const part=(s,a,b)=>{const i=s.indexOf(a),j=s.indexOf(b,i);assert.ok(i>=0&&j>i,a);return s.slice(i,j)};
const erp=read('index.html');
// Count work rather than imposing machine-dependent timing thresholds.
test('progress search uses one fresh master index per render and one date key per order',()=>{
 let visits=0,dates=0;
 const mats=Array.from({length:1000},(_,i)=>({get id(){visits++;return i},code:'SKU'+i}));
 const active=Array.from({length:500},(_,i)=>({no:'N'+(500-i),productId:999,deadline:'2026-10-20'}));
 const c=vm.createContext({active,mats,customers:[],orderCustomerLabel:()=>'',progressCenterSearch:'sku999',
  progressDueDay:x=>{dates++;return x},progressDueBucket:()=>'',progressCenterFilter:'all',progressOrderSort:'number',today:'',soonDay:''});
 vm.runInContext(part(erp,'function normalizeSearchText(','function formatOptionalMoney(')+
 'function run(){'+part(erp,'const scoped=progressCenterSearch?', 'const summary=progressOrderOverview')+
 part(erp,'const compareNumber=new Intl.Collator(', '  return '+String.fromCharCode(96)+'$'+'{!isFresh(')+'return filtered}',c);
 assert.deepEqual(Array.from(c.run(),r=>r.no),Array.from({length:500},(_,i)=>'N'+(i+1)));
 assert.ok(visits<=2*mats.length);assert.ok(dates<=active.length);
 mats[999].code='UPDATED';assert.equal(c.run().length,0);
});
test('purchase details retain repeated lines, avoid group by row scans',()=>{
 const source=read('erp-purchase-ledger.js');
 const rows=Array.from({length:2000},(_,i)=>({supplier:'廠'+(i%500),label:'A'}));
 let calls=0;const key=(s,l)=>{calls++;return JSON.stringify([s,l])};
 const filtered=rows.slice(0,400).map(r=>({key:JSON.stringify([r.supplier,r.label])}));
 const code=source.split('\n').filter(l=>/const (detailKeys|listed)=/.test(l)).join('\n');
 const out=vm.runInNewContext(code+'\nlisted',{key,filtered,rows,state:{sub:'details'}});
 assert.deepEqual(out,rows.filter((r,i)=>i%500<400));assert.ok(calls<=rows.length);
});
test('manager uses one supply snapshot, preserving order and original order linkage',()=>{
 const src=read('preview/manager/app.js');
 const supplyRows=Array.from({length:500},(_,i)=>({material_sku:i%2?' a ':'B',order:i,status:i===3?'已結案':'加工中'}));
 let calls=0;
 const ctx={supplyRows,skuKey:x=>{calls++;return x.trim().toUpperCase()},jobHasOrder:(j,id)=>j.order===id};
 const stmt=name=>src.split('\n').find(l=>l.includes('const '+name+'=')&&l.includes('jobsBySku'));
 const out=vm.runInNewContext(part(src,'const jobsBySku=new Map();','items.replaceChildren(')+
 'const codes=new Set(["A","B"]),item={code:"a"};'+stmt('matches')+
 'const results=Array.from({length:200},(_,id)=>{const row={id};'+stmt('linked')+'return linked.length});({matches,results})',ctx);
 assert.deepEqual(Array.from(out.matches),supplyRows.filter(j=>j.order!==3));
 assert.deepEqual(Array.from(out.results),Array.from({length:200},(_,i)=>i%2&&i!==3?1:0));assert.ok(calls<=700);
});
test('stable board labels and typing a leave reason do no redundant work',()=>{
 let changes=0,calculations=0;
 const node={get textContent(){return '已連線'},set textContent(v){changes++}};
 const ctx=vm.createContext({$:()=>node,duration:()=>calculations++});
 vm.runInContext(part(read('live/app.js'),'function updateText(','function update(){')+
 read('ess/app.js').split('\n').find(l=>l.includes("('request').oninput=")),ctx);
 for(let i=0;i<60;i++){ctx.updateText('connection','已連線');node.oninput({target:{id:'reason'}})}
 assert.equal(changes,0);assert.equal(calculations,0);
 ctx.updateText('connection','待更新');for(const id of ['mode','from','to'])node.oninput({target:{id}});
 assert.equal(changes,1);assert.equal(calculations,3);
});
