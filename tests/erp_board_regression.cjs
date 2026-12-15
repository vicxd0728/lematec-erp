// No connections, tokens or database. Exercise the actual board functions and service worker.
const test=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const read=file=>fs.readFileSync(require('path').join(__dirname,'..',file),'utf8');
const html=read('index.html');
const cut=(a,b)=>html.slice(html.indexOf(a),html.indexOf(b,html.indexOf(a)));
test('board separates action counts from ERP order IDs and links both QC queues',()=>{
  const c={ROLE:'vic',ROLES:{vic:{tabs:['orders','qc']}},todayStr:()=> '2026-12-15',
    window:{_coreLoaded:true,_notesLoaded:true,_leavesLoaded:true,_inboundsLoaded:true,_cordersLoaded:true},
    loginRoleLabel:()=> 'Vic',dashboardInventoryRows:()=>[],notes:[],leaves:[],noteNeedsMyAction:()=>false,
    orders:[{id:'ab-c',orderType:'國外',matCode:'S-TEST',status:'待領料',deadline:'2026-12-14'},
      {id:'def',orderType:'shopee',status:'待領料'},{id:'ghi',status:'品檢異常'}],
    inbounds:[{qcStatus:'待品檢'}]};
  vm.runInNewContext(cut('function isShopeeProductionOrder(','function isSfgProductionOrder(')+
    html.match(/function canonicalPageId[^\n]+/)[0]+'\n'+cut('function opsPendingPick(','let _healthReport='),c);
  const board=c.renderOpsBoard();
  assert.match(board,/涉及 ERP 原單 2 張/);
  assert.match(board,/ops-total-num[^>]*>4</);
  assert.equal(c.orders.filter(c.opsPendingPick).length,1);
  assert.match(board,/status:ops-pick/);
  assert.match(board,/dashboardGo\('qc','order'\)">訂單 1/);
  assert.match(board,/dashboardGo\('qc','inbound'\)">入料 1/);
  c.window._inboundsLoaded=false;
  assert.match(c.renderOpsBoard(),/待辦項次（部分）/);
});
test('ERP navigation cache cannot be replaced by another app or a server error',async()=>{
  const saved=new Map(),hooks={},origin='https://example.invalid';
  let answer;
  const cache={put:async(k,v)=>saved.set(k,v),match:async k=>saved.get(k)?.clone()};
  vm.runInNewContext(read('sw.js'),{self:{addEventListener:(k,f)=>hooks[k]=f,location:{origin}},URL,Response,
    caches:{open:async()=>cache,match:cache.match},fetch:async()=>{if(!answer)throw Error('offline');return answer.clone()}});
  async function visit(path,body,status=200){
    answer=body?new Response(body,{status,headers:{'content-type':'text/html'}}):null;
    let result;
    hooks.fetch({request:{mode:'navigate',method:'GET',url:origin+path},respondWith:p=>{result=p}});
    return result;
  }
  assert.equal((await visit('/')).status,503);
  await visit('/','home');
  for(const path of ['/workstation/','/workstation/?order=test','/manager/','/live/','/other/']){
    assert.equal(await visit(path,'not home'),undefined);
    assert.equal(await (await visit('/')).text(),'home');
  }
  for(const status of [404,503]){
    assert.equal((await visit('/','not available',status)).status,status);
    assert.equal(await (await visit('/index.html')).text(),'home');
  }
});
