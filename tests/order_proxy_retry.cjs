const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm'),fs=require('node:fs');
const {webcrypto}=require('node:crypto');
const html=fs.readFileSync('index.html','utf8');
const source=html.slice(html.indexOf('async function notionProxyRequest('),html.indexOf('function advancesNotionCacheEpoch('));
test('order edit keeps its original operation ID after a lost reply and clears it after confirmed replay',async()=>{
  const items=new Map(),sent=[];let lost=true;
  const context=vm.createContext({crypto:webcrypto,TextEncoder,Uint8Array,AbortSignal,PROXY:'https://synthetic.invalid',
    NOTION_MAX_RETRIES:0,waitNotionTurn:async()=>{},isMutatingNotionCall:()=>true,
    isNotionRateLimit:()=>false,notionRetryDelay:()=>0,sleep:async()=>{},showToast:()=>{},
    localStorage:{getItem:key=>items.get(key)||null,setItem:(key,value)=>items.set(key,value),removeItem:key=>items.delete(key)},
    fetch:async(_url,opts)=>{sent.push(JSON.parse(opts.body));if(lost){lost=false;throw Error('synthetic lost reply');}
      return {ok:true,status:200,text:async()=>JSON.stringify({object:'page',id:'qa'})};}});
  vm.runInContext(source,context);
  const payload=()=>({role:'manager',method:'PATCH',endpoint:'pages/11111111-1111-4111-8111-111111111111',body:{properties:{'狀態':{select:{name:'生產中'}}}}});
  assert.equal((await context.notionProxyRequest(payload())).code,'network_error');assert.equal(items.size,1);
  assert.equal((await context.notionProxyRequest(payload())).object,'page');assert.equal(items.size,0);
  assert.equal(sent[0].erp_operation_id,sent[1].erp_operation_id);
  await context.notionProxyRequest(payload());assert.notEqual(sent[2].erp_operation_id,sent[1].erp_operation_id);
});

test('storage failure blocks a known order before sending but does not block unrelated records',async()=>{
  let sent=0;const id='11111111-1111-4111-8111-111111111111';
  const context=vm.createContext({crypto:webcrypto,TextEncoder,Uint8Array,AbortSignal,PROXY:'https://synthetic.invalid',orders:[{id}],
    NOTION_MAX_RETRIES:0,waitNotionTurn:async()=>{},isMutatingNotionCall:()=>true,isNotionRateLimit:()=>false,
    notionRetryDelay:()=>0,sleep:async()=>{},showToast:()=>{},
    localStorage:{getItem:()=>{throw Error('blocked');},setItem:()=>{},removeItem:()=>{}},
    fetch:async()=>{sent++;return {ok:true,status:200,text:async()=>JSON.stringify({object:'page'})};}});
  vm.runInContext(source,context);
  const payload=page=>({role:'manager',method:'PATCH',endpoint:'pages/'+page,body:{properties:{'狀態':{select:{name:'生產中'}}}}});
  assert.equal((await context.notionProxyRequest(payload(id))).code,'order_retry_storage_unavailable');assert.equal(sent,0);
  assert.equal((await context.notionProxyRequest(payload('22222222-2222-4222-8222-222222222222'))).object,'page');assert.equal(sent,1);
});
