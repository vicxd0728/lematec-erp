const {test}=require('node:test');
const assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
function fixture(){
  const listeners={},timers=new Map(),metrics=[],labels=[];
  let seq=0,now=0;
  const ctx={performance:{now:()=>now},window:{erpUsage:{begin:k=>status=>metrics.push([k,status])}},
    setTimeout:(fn,ms)=>{timers.set(++seq,{fn,at:now+ms});return seq;},
    clearTimeout:id=>timers.delete(id),requestAnimationFrame:fn=>fn(),
    document:{addEventListener(){},createElement(){return {style:{},dataset:{},setAttribute(){},remove(){},isConnected:true,set textContent(v){labels.push(v);}};},body:{append(){}}}};
  const js=fs.readFileSync('erp-usage.js','utf8');
  vm.runInNewContext(js.slice(js.indexOf('// Shared UI behaviour')),ctx);
  const input={value:'',isConnected:true,dataset:{},setAttribute(){},removeAttribute(){},addEventListener:(k,fn)=>listeners[k]=fn};
  const fire=(type,props={})=>listeners[type]({preventDefault(){},...props});
  const tick=ms=>{now+=ms;for(const [k,t] of timers)if(t.at<=now){timers.delete(k);t.fn();}};
  const type=v=>{input.value=v;fire('input');};
  return {input,fire,type,tick,metrics,labels,...ctx.window.erpSearch};
}
test('search burst: 20000 rows, at most two evaluations, final query only, no raw term in counters',()=>{
  const f=fixture(),data=Array.from({length:20000},(_,i)=>'SKU-'+i);
  const found=[];
  f.bind(f.input,()=>{const matches=f.matcher(f.input.value);found.push(data.filter(x=>matches(x,'品項')).length);f.input.dataset.findTotal=found.at(-1);});
  const q='ｓＫＵ-19999 品項';
  for(let i=1;i<=q.length;i++){f.type(q.slice(0,i));f.tick(5);}
  assert.deepEqual(found,[20000]);f.tick(90);
  assert.deepEqual(found,[20000,1]);assert.equal(f.labels.at(-1),'符合 1 筆');
  assert.equal(f.metrics.length,2);assert.ok(!JSON.stringify(f.metrics).includes('19999'));
});
test('IME composition, Enter, clear, detached view and cancel never repaint stale work',()=>{
  const f=fixture(),seen=[];
  f.bind(f.input,()=>seen.push(f.input.value));
  f.fire('compositionstart');f.type('zh');f.tick(500);f.fire('keydown',{key:'Enter',isComposing:true});
  assert.deepEqual(seen,[]);f.input.value='組';f.fire('compositionend');f.type('組');f.tick(90);
  f.type('組裝');f.fire('keydown',{key:'Enter'});f.type('錯');f.type('');f.tick(500);
  f.type('a');f.type('b');f.cancel(f.input);f.tick(125);
  f.type('c');f.type('d');f.input.isConnected=false;f.tick(500);
  assert.deepEqual(seen,['組','組裝','','a','c']);
});
test('shared input and status coverage across packaged ERP and workstations',()=>{
  const read=f=>fs.readFileSync(f,'utf8');
  for(const file of ['index.html','mes/index.html','erp-workstation-floor.html','preview/manager/index.html'])assert.match(read(file),/erp-usage\.js\?build=/);
  for(const file of ['erp-mes.js','mes/app.js','erp-workstation.js','erp-instructions.js','preview/manager/app.js'])assert.match(read(file),/erpSearch\.bind/);
  const html=read('index.html')+read('erp-purchase-ledger.js');
  assert.doesNotMatch(html,/data-find-apply /);
  assert.equal((html.match(/data-find-auto /g)||[]).length,15);
  assert.match(html,/id="ordSearchQ"[^>]*aria-controls="orderResults"[^>]*oninput="queueOrderSearch\(this,event\)"/);
  assert.equal((html.match(/data-find-live /g)||[]).length,4);
  assert.equal((html.match(/data-find-choice /g)||[]).length,11);
  assert.equal((html.match(/data-find-for=/g)||[]).length,13);
  assert.match(html,/id="orderSubmitSearch"[^>]*onclick="applyOrderSearch\(\)"/);
});
