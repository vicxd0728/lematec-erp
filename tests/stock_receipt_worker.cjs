const {test}=require('node:test'),assert=require('node:assert/strict'),vm=require('node:vm');
const source=require('node:fs').readFileSync(require('node:path').join(__dirname,'../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'),'utf8');
function fixture(){
 const id=crypto.randomUUID(),page=crypto.randomUUID(),writes=[];
 const ctx=vm.createContext({Response,writes,taipeiISOString:()=>'',getSupabaseInventoryContext:async()=>({organization:{id:'qa'},warehouse:{id:'qa'}}),
 resolveSupabaseMaterial:async(env,org,p,sku,create)=>{assert.equal(create,false);return {id,sku:'QA-1',notion_page_id:page}},
 supabaseFetch:async(env,url,opts)=>{
   assert.equal(url,'/rest/v1/rpc/erp_set_inventory_with_receipt');
   const p=JSON.parse(opts.body);writes.push(p);
   if(p.p_target===7)throw Error('ERP_INVENTORY_CONFLICT');
   return {transaction_id:crypto.randomUUID(),stock_log_id:p.p_target===9?null:1,material_id:id,before_stock:p.p_expected,after_stock:p.p_target,ref_no:'ADJ-'+p.p_op};
 }});
 const between=(a,b)=>source.slice(source.indexOf(a),source.indexOf(b,source.indexOf(a)+1));
 vm.runInContext(between('const jh =','const NOTION_DIRECT_UPLOAD')+between('async function inventorySetReceipt','async function erpInventoryBatchAdjust')+
 between('async function erpInventorySync','\n}')+'\n}\n'+['cleanText','cleanSku','isUuid','canonicalNotionId'].map(n=>between('function '+n+'(','\n}')+'\n}\n').join(''),ctx);
 const data={sku:'qa-1',stock:8,expected_stock:5,expected_balance_version:'2026-12-24T00:00:00Z',operation_id:crypto.randomUUID(),source_type:'manual_stock_edit',operator_name:'QA',reason:'QA test',source_id:page,notion_page_id:page};
 const post=(fields={},role='warehouse',kind='')=>ctx[kind?'erpInventorySync':'erpInventoryAdjust'](new Request('https://qa.invalid/',{method:'POST',body:JSON.stringify({kind,payload:{...data,...fields}}),headers:{'X-ERP-Role':role}}),{},{});
 return {post,writes,data};
}
test('stock set only accepts complete audited RPC, correct role and matching page',async()=>{
 const {post,writes,data}=fixture();
 for(const [p,r,k] of [[{},'ai'],[{},'warehouse','set_stock'],[{source_type:'duplicate_material_merge'}],[{source_type:'legacy'}],[{source_id:crypto.randomUUID()}],[{notion_page_id:crypto.randomUUID()}],[{expected_balance_version:null}],[{operator_name:'***'}],[{operation_id:''}],[{reason:''}],[{delta:2}]]){
  assert.ok([400,403].includes((await post(p,r,k)).status));
 }
 assert.equal(writes.length,0);
 const res=await post({role:'vic'});
 assert.equal(res.status,200);assert.equal((await res.json()).ref_no,'ADJ-'+data.operation_id);
 assert.equal(writes.length,1);assert.equal(writes[0].p_role,'warehouse');
 assert.equal(writes[0].p_operator,'QA');assert.equal(writes[0].p_page,data.source_id);
 assert.equal((await post({stock:7})).status,409);
 assert.equal((await post({stock:9})).status,400);
});
test('account is taken from route role without a name and ignores body role',async()=>{
 for(const role of ['warehouse','manager','purchase','sales','vic']){
  const {post,writes}=fixture();
  const res=await post({operator_name:undefined,role:'ai',operator_role:'ai'},role);
  assert.equal(res.status,200);
  assert.equal(writes[0].p_role,role);
  assert.equal(writes[0].p_operator,'ERP account: '+role);
 }
});
