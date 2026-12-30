const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const {test}=require('node:test');

const source=fs.readFileSync(path.join(__dirname,'../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'),'utf8');
const block=source.slice(source.indexOf('// Supply-chain work is a tracking ledger.'),source.indexOf('async function erpInboundCreate'));
const org='00000000-0000-4000-8000-000000000001';
const op=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;

function harness({stage='待領料',notionTypes=[],notionSuppliers=[],notionFails=false,enforceGlobal=false}={}){
  const jobs=new Map(),suppliers=new Map(),templates=new Map(),workTypes=new Map(),materials=new Set(),receipts=new Map(),inboundItems=new Map(),materialRows=new Map(),transactions=new Map(),inventoryWrites=[];
  async function supabaseFetch(_env,path,options={}){
    const url=new URL(path,'https://db.test');
    const params=url.searchParams;
    if(url.pathname.endsWith('/erp_supply_jobs')){
      if(options.method==='POST'){
        const row=JSON.parse(options.body);if(!jobs.has(row.id))jobs.set(row.id,{...row,version:1,current_step:0,created_at:new Date().toISOString(),updated_at:new Date().toISOString()});
        return null;
      }
      if(options.method==='PATCH'){
        const id=params.get('id').slice(3),version=Number(params.get('version').slice(3));
        const row=jobs.get(id);if(!row||row.version!==version)return [];
        const changes=JSON.parse(options.body);
        if(enforceGlobal && changes.events?.some(event=>[...jobs.values()].some(other=>other.id!==id&&other.events?.some(previous=>previous.event_id===event.event_id))))throw Error('SUPPLY_OPERATION_ID_CONFLICT');
        Object.assign(row,changes);return [{...row}];
      }
      const id=params.get('id')?.slice(3);
      if(id)return jobs.has(id)?[{...jobs.get(id)}]:[];
      const archiveFilter=params.get('archived_at');
      const rows=[...jobs.values()].filter(row=>archiveFilter==='is.null'?!row.archived_at:archiveFilter==='not.is.null'?!!row.archived_at:true)
        .sort((a,b)=>String(b.updated_at||'').localeCompare(String(a.updated_at||'')));
      const offset=Number(params.get('offset')||0),limit=Number(params.get('limit')||rows.length);
      return rows.slice(offset,offset+limit).map(row=>params.get('select')==='id'?{id:row.id}:{...row});
    }
    if(url.pathname.endsWith('/erp_supply_suppliers')){
      if(options.method==='POST'){let row=JSON.parse(options.body);suppliers.set(row.id,row);return null;}
      const id=params.get('id')?.slice(3);return id?(suppliers.has(id)?[suppliers.get(id)]:[]):[...suppliers.values()];
    }
    if(url.pathname.endsWith('/erp_supply_templates')){
      if(options.method==='POST'){
        const row=JSON.parse(options.body);if(!templates.has(row.id))templates.set(row.id,{...row,version:1});return null;
      }
      if(options.method==='PATCH'){
        const id=params.get('id')?.slice(3),version=Number(params.get('version')?.slice(3));
        const row=templates.get(id);if(!row||row.version!==version)return [];
        Object.assign(row,JSON.parse(options.body));return [{...row}];
      }
      const id=params.get('id')?.slice(3),sku=params.get('material_sku')?.replace(/^ilike\./,''),name=params.get('name')?.slice(3);
      return [...templates.values()].filter(row=>(!id||row.id===id)&&(!sku||row.material_sku?.toUpperCase()===sku)&&(!name||row.name===name));
    }
    if(url.pathname.endsWith('/materials')){
      const id=params.get('id')?.slice(3);if(id)return materialRows.has(id)?[materialRows.get(id)]:[];
      const sku=params.get('sku')?.replace(/^ilike\./,'');return [...materials].filter(code=>code.toUpperCase()===sku).map(code=>({sku:code}));
    }
    if(url.pathname.endsWith('/erp_supply_work_types')){
      if(options.method==='POST'){const row=JSON.parse(options.body);if(!workTypes.has(row.id))workTypes.set(row.id,row);return null;}
      const id=params.get('id')?.slice(3);return id?(workTypes.has(id)?[workTypes.get(id)]:[]):[...workTypes.values()];
    }
    if(url.pathname.endsWith('/inbound_receipts')){
      const id=params.get('id')?.slice(3),number=params.get('inbound_number')?.slice(3);
      let row=receipts.get(id);return row&&(!number||row.inbound_number===number)?[row]:[];
    }
    if(url.pathname.endsWith('/inbound_items')){const id=params.get('inbound_receipt_id')?.slice(3);return inboundItems.get(id)||[];}
    if(url.pathname.endsWith('/inventory_transactions')){const id=params.get('id')?.slice(3);return transactions.has(id)?[transactions.get(id)]:[];}
    inventoryWrites.push({path,options});throw new Error('unexpected database path '+path);
  }
  const ctx=vm.createContext({
    Request,Response,URL,Set,Date,Number,JSON,Array,console,TextEncoder,Uint8Array,crypto:require('node:crypto').webcrypto,
    cleanText:v=>String(v??'').trim(),
    cleanSku:v=>String(v??'').trim().toUpperCase(),
    canonicalNotionId:v=>String(v??'').replace(/-/g,'').toLowerCase(),
    erpBearerToken:()=> 'synthetic',
    corderRecoveryNotion:async(_token,id)=>({id}),
    workstationCandidate:page=>({id:page.id,erpStatus:stage}),
    readOrderReadiness:async(_env,_ctx,orders)=>[{state:'shortage',lines:[{code:'QA-PART',needed:orders[0].id===op(805)?7:10,missing:5}]}],
    encodeURIComponent,
    deterministicUuid:async value=>op([...value].reduce((sum,c)=>sum+c.charCodeAt(0),0)),
    getSupabaseInventoryContext:async()=>({organization:{id:org}}),
    erpClientAuthorized:async()=>true,
    unauthorizedErpClient:cors=>Response.json({error:'unauthorized'},{status:401,headers:cors}),
    jh:cors=>({...cors,'content-type':'application/json'}),
    respOK:(cors,data)=>Response.json(data,{headers:cors}),
    resp400:(cors,error)=>Response.json({error},{status:400,headers:cors}),
    resp500:(cors,error)=>Response.json({error},{status:500,headers:cors}),
    supabaseFetch,
    notionQueryAll:async(_token,databaseId)=>{
      if(notionFails)throw Error('Notion unavailable');
      return databaseId==='2d8b97a9-6a34-4eb0-b14c-107a140a0c87'?notionTypes:notionSuppliers;
    },
    supabaseSingle:async(_env,path,allowMissing=false)=>{
      const rows=await supabaseFetch(null,path);if(rows[0])return rows[0];if(allowMissing)return null;throw Error('missing row');
    },
    taipeiISOString:()=> '2026-10-02T12:00:00+08:00',
  });
  vm.runInContext(source.slice(source.indexOf('async function uniqueSkuRow('),source.indexOf('async function erpInventoryList(')),ctx);
  vm.runInContext(block,ctx);
  const call=async(body,env={},role='purchase')=>{
    if(body.action==='create'&&!Object.hasOwn(body,'due_date'))body={...body,due_date:'2026-10-10'};
    const response=await ctx.erpSupplyWrite(new Request('https://erp.test/api/supply/write',{method:'POST',headers:{'X-ERP-Role':role,'Content-Type':'application/json'},body:JSON.stringify(body)}),env,{});
    return {status:response.status,data:await response.json()};
  };
  const catalog=async()=>{
    const response=await ctx.erpSupplyCatalog(new Request('https://erp.test/api/supply/catalog'),{NOTION_TOKEN:'fixture-only'},{});
    return {status:response.status,data:await response.json()};
  };
  const list=async()=>{
    const response=await ctx.erpSupplyJobs(new Request('https://erp.test/api/supply/jobs'),{},{});
    return {status:response.status,data:await response.json()};
  };
  const receiptStatus=async(id,role='manager')=>{const response=await ctx.erpSupplyReceiptStatus(new Request('https://erp.test/api/supply/receipt-status?job_id='+id,{headers:{'X-ERP-Role':role}}),{},{});return {status:response.status,data:await response.json()};};
  return {ctx,call,catalog,list,receiptStatus,jobs,suppliers,templates,workTypes,materials,receipts,inboundItems,materialRows,transactions,inventoryWrites,assess:ctx.supplyReceiptAssessment,links:ctx.supplyLinkedOrders};
}

test('supply reply goes through the ERP client and real Worker edit, replay keeps one event and no inventory changes',async()=>{
  const h=harness(),id=op(928),order=op(929),supplier='測試甲廠';
  const step={type:'電鍍',supplier,due_at:'2027-01-03T03:00:00.000Z'};
  const created=await h.call({action:'create',operation_id:id,title:'試作加工',quantity:60,unit:'組',related_order:order,notes:'保留原備註',
    due_at:'2027-01-04T09:00:00.000Z',steps:[step,{type:'清洗',supplier:'乙廠'}]});
  assert.equal(created.status,200);
  const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
  const sent=[],fields={scReply:'確認星期一交件',scDue:'2027-01-04T17:00',scStepDue:'2027-01-04T10:00'};
  const ui=vm.createContext({ROLE:'purchase',CURRENT_TAB:'schedule',progressCenterView:'supply',isViewOnly:()=>false,isAdminRole:()=>false,
    document:{getElementById:key=>({value:fields[key]})},confirm:()=>true,crypto:{randomUUID:()=>op(930)},closeModal(){},renderTab(){},showToast(){},
    pickingWorkerRequest:async(url,{body})=>{assert.equal(url,'/api/supply/write');sent.push(body);const r=await h.call(body);assert.equal(r.status,200);return r.data;}});
  vm.runInContext(html.slice(html.indexOf('let supplyJobs=[];'),html.indexOf('let schedules = [];'))+'\nsupplyOpenDetail=()=>{};loadSupplyChain=()=>{throw Error("unexpected error")}',ui);
  ui.row=structuredClone(h.jobs.get(id));vm.runInContext('supplyJobs=[row]',ui);
  const button={disabled:false,dataset:{version:String(ui.row.version)}};
  await Promise.all([ui.supplySaveReply(id,button),ui.supplySaveReply(id,button)]);
  assert.equal(sent.length,1);
  assert.equal((await h.call(sent[0])).data.existing,true);
  const job=h.jobs.get(id);
  assert.equal(job.events.length,2);
  assert.equal(job.related_order,order);assert.equal(job.quantity,60);assert.equal(job.unit,'組');
  assert.equal(job.status,'加工中');assert.equal(job.steps[1].supplier,'乙廠');
  assert.equal(job.steps[0].due_at,'2027-01-04T02:00:00.000Z');
  assert.equal(job.notes,'保留原備註\n廠商回覆 · 測試甲廠 · 確認星期一交件');
  assert.match(ui.supplyReplyFromEvent(job.events.at(-1)),/確認星期一交件/);
  assert.equal(h.inventoryWrites.length,0);
});

test('staged supply: exact links, assigned quantities, delivery shifts, retry, release and no stock writes',async()=>{
  for(const stage of ['待領料','待排程','生產中','待檢驗']){
    const h=harness({stage}),id=op(950),a=op(951),b=op(952);
    h.materials.add('QA-PART');
    const delivery={return_at:'2027-01-06T08:00:00Z',stock_at:'2027-01-07T01:00:00Z'};
    const created=await h.call({action:'create',operation_id:id,title:'製作',quantity:5,related_order:a,material_sku:'QA-PART',
      steps:[{type:'沖壓',supplier:'甲廠',due_at:'2027-01-03T02:00:00Z'},{type:'清洗',supplier:'乙廠',due_at:'2027-01-05T02:00:00Z'}],
      due_at:'2027-01-05T02:00:00Z',delivery});
    assert.equal(created.status,200);
    const link={action:'link_shortage_order',operation_id:op(953),job_id:id,expected_version:1,order_id:b,allocated:2};
    const added=await h.call(link);
    if(stage==='待檢驗'){assert.equal(added.status,400);continue;}
    assert.equal(added.status,200);
    assert.equal(added.data.row.outlook.allocated,2);
    const plan={action:'plan_supply',operation_id:op(954),job_id:id,expected_version:2,delivery,
      allocations:[{order_id:a,quantity:3},{order_id:b,quantity:2}]};
    assert.equal((await h.call(plan,{},'warehouse')).status,403);
    for(const patch of [{order_id:a,quantity:3.0001},{order_id:b,quantity:1},{order_id:op(999),quantity:2},{order_id:a,quantity:-1}]){
      assert.equal((await h.call({...plan,allocations:[patch,plan.allocations[1]]})).status,400);
    }
    assert.equal((await h.call({...plan,delivery:{...delivery,stock_at:delivery.return_at.replace('06','04')}})).status,400);
    const both=await Promise.all([h.call(plan),h.call(plan)]);
    assert.ok(both.every(r=>r.status===200));
    assert.equal((await h.call(plan)).data.row.outlook.allocated,5);
    assert.equal((await h.call({...plan,operation_id:op(955)})).status,409);
    const delay=await h.call({action:'set_step_due',operation_id:op(956),job_id:id,expected_version:3,at:0,due_at:'2027-01-04T02:00:00Z'});
    assert.equal(delay.data.row.steps[1].due_at,'2027-01-06T02:00:00.000Z');
    assert.equal(delay.data.row.outlook.stock_at,'2027-01-08T01:00:00.000Z');
    const inserted=await h.call({action:'insert_step',operation_id:op(957),job_id:id,expected_version:4,at:1,days:2,step:{type:'電鍍',supplier:'丙廠',due_at:'2027-01-06T02:00:00Z'}});
    assert.equal(inserted.data.row.outlook.remaining,2);
    assert.equal(inserted.data.row.outlook.return_at,'2027-01-09T08:00:00.000Z');
    assert.equal(inserted.data.row.outlook.stock_at,'2027-01-10T01:00:00.000Z');
    const unlinked=await h.call({action:'unlink_shortage_order',job_id:id,operation_id:op(958),expected_version:5,order_id:b,reason:'演練'});
    assert.equal(unlinked.data.row.outlook.allocated,3);
    assert.equal(unlinked.data.row.events.length,6);assert.equal(h.inventoryWrites.length,0);
  }
});

test('supply receipt endpoint reads exact receipt and inventory proof without mutating stock',async()=>{
  const h=harness(),job=op(910),rid=op(911),mid=op(912),tid=op(913);
  h.jobs.set(job,{id:job,material_sku:'QA-PART',inbound_receipt_id:rid,inbound_number:'QA-IB'});
  h.receipts.set(rid,{id:rid,inbound_number:'QA-IB',qc_status:'品檢通過',stock_status:'已入庫'});
  h.inboundItems.set(rid,[{material_id:mid,accepted_quantity:5,inventory_transaction_id:tid}]);
  h.materialRows.set(mid,{id:mid,sku:'QA-PART'});
  h.transactions.set(tid,{id:tid,material_id:mid,source_type:'inbound_qc_pass',source_id:rid,idempotency_key:'inbound_qc_pass:'+rid,quantity_delta:5});
  assert.equal((await h.receiptStatus(job,'warehouse')).status,403);
  let result=await h.receiptStatus(job,'purchase');assert.equal(result.data.state,'stocked');assert.equal(result.data.quantity,5);
  h.transactions.delete(tid);result=await h.receiptStatus(job);assert.equal(result.data.state,'unknown');
  assert.equal(h.inventoryWrites.length,0);
});

test('replaying work creation accepts only a change in SKU case and keeps one receipt',async()=>{
  const h=harness(),id=op(927);
  h.materials.add('F-DTC-16-43cm');
  const cmd={action:'create',operation_id:id,title:'加工',material_sku:'F-DTC-16-43cm',quantity:50,steps:[{type:'電鍍',supplier:'QA-SUPPLIER'}]};
  assert.equal((await h.call(cmd)).status,200);
  const retry=await h.call({...cmd,material_sku:'f-DTC-16-43CM'});
  assert.equal(retry.data.existing,true);
  assert.equal((await h.call({...cmd,material_sku:'F-DTC-16-44CM'})).status,409);
  assert.equal((await h.call({...cmd,quantity:51})).status,409);
  assert.equal(h.jobs.get(id).events.length,1);
  assert.equal(h.inventoryWrites.length,0);
});

test('synthetic shortage to outsource, QC and verified receipt stays linked without inventory writes',async()=>{
  const h=harness(),job=op(920),order=op(921),receipt=op(922),material=op(923),tx=op(924);
  h.materials.add('QA-PART');
  let r=await h.call({action:'create',operation_id:job,title:'QA-PART',material_sku:'QA-PART',quantity:10,steps:[{type:'電鍍',supplier:'QA-SUPPLIER'}]});
  assert.equal(r.status,200);
  const link={action:'link_shortage_order',operation_id:op(925),job_id:job,expected_version:1,order_id:order};
  r=await h.call(link);assert.equal(r.data.row.related_order,order);
  assert.equal((await h.call(link)).data.existing,true);
  r=await h.call({action:'complete',operation_id:op(926),job_id:job,expected_version:2});assert.equal(r.data.row.status,'待決定');
  r=await h.call({action:'prepare_inbound',operation_id:op(927),job_id:job,expected_version:3});assert.equal(r.data.row.status,'待入料');
  h.receipts.set(receipt,{id:receipt,inbound_number:r.data.row.inbound_number,qc_status:'待品檢',stock_status:'待入庫'});
  r=await h.call({action:'link_inbound',operation_id:op(928),job_id:job,expected_version:4,inbound_receipt_id:receipt});assert.equal(r.data.row.status,'待品檢');
  assert.equal((await h.receiptStatus(job)).data.state,'pending');
  h.receipts.set(receipt,{id:receipt,inbound_number:r.data.row.inbound_number,qc_status:'品檢通過',stock_status:'已入庫'});
  h.materialRows.set(material,{id:material,sku:'QA-PART'});
  h.inboundItems.set(receipt,[{material_id:material,accepted_quantity:10,inventory_transaction_id:tx}]);
  assert.equal((await h.receiptStatus(job)).data.state,'unknown');
  h.transactions.set(tx,{id:tx,material_id:material,source_type:'inbound_qc_pass',source_id:receipt,idempotency_key:'inbound_qc_pass:'+receipt,quantity_delta:10});
  assert.equal((await h.receiptStatus(job)).data.state,'stocked');
  assert.equal(h.jobs.get(job).related_order,order);assert.equal(h.inventoryWrites.length,0);
});

test('inbound display requires exact stocked receipt, material and matching inventory transaction evidence',()=>{
  const {assess}=harness(),id=op(900),mat=op(901),tid=op(902);
  const job={material_sku:'QA-PART',inbound_number:'QA-IB'},receipt={id,inbound_number:'QA-IB',qc_status:'品檢通過',stock_status:'已入庫'};
  const items=[{material_id:mat,accepted_quantity:5,inventory_transaction_id:tid}];
  const material={id:mat,sku:'QA-PART'},tx={id:tid,material_id:mat,source_type:'inbound_qc_pass',source_id:id,idempotency_key:'inbound_qc_pass:'+id,quantity_delta:5};
  assert.equal(assess(job,receipt,items,material,tx).state,'stocked');
  assert.equal(assess({...job,inbound_number:'OTHER'},receipt,items,material,tx).state,'unknown');
  for(const altered of [{...tx,source_id:op(903)},{...tx,quantity_delta:null},{...tx,material_id:op(904)}])
    assert.equal(assess(job,receipt,items,material,altered).state,'unknown');
  assert.equal(assess(job,{...receipt,qc_status:'品檢不合格'},items,material,tx).state,'rejected');
  assert.equal(assess(job,{...receipt,stock_status:'待入庫'},items,material,tx).state,'pending');
  assert.equal(assess(job,receipt,items,null,tx).state,'unknown');
});

test('multiple order links preserve original, deduplicate and reject stale retries without stock writes',async()=>{
  const h=harness(),id=op(801),order=op(802);
  h.materials.add('QA-PART');h.materials.add('WRONG');
  h.jobs.set(id,{id,material_sku:'QA-PART',status:'加工中',version:1,events:[],steps:[],current_step:0});
  const cmd={action:'link_shortage_order',operation_id:op(803),job_id:id,expected_version:1,order_id:order};
  assert.equal((await h.call(cmd,{},'warehouse')).status,403);
  let response=await h.call(cmd,{},'manager');
  assert.equal(response.status,200);assert.equal(response.data.row.related_order,order);
  response=await h.call(cmd,{},'manager');assert.equal(response.data.existing,true);
  assert.equal(h.jobs.get(id).events.length,1);
  response=await h.call({...cmd,operation_id:op(804),expected_version:2,order_id:op(805)});
  assert.equal(response.status,200);assert.equal(h.jobs.get(id).related_order,order);
  assert.equal(h.jobs.get(id).events.length,2);assert.equal(h.jobs.get(id).events[1].detail.needed,7);
  response=await h.call({...cmd,operation_id:op(808),expected_version:3,order_id:op(805)});
  assert.equal(response.data.existing,true);assert.equal(h.jobs.get(id).events.length,2);
  response=await h.call({...cmd,operation_id:op(809),expected_version:2,order_id:op(810)});
  assert.equal(response.status,409);assert.equal(h.jobs.get(id).events.length,2);
  const other=op(806);h.jobs.set(other,{id:other,material_sku:'WRONG',status:'加工中',version:1,events:[],steps:[]});
  response=await h.call({...cmd,job_id:other,operation_id:op(807)});assert.equal(response.status,400);
  assert.equal(h.inventoryWrites.length,0);
});

test('supply operation id matches action and entire intent, including concurrent and legacy retries',async()=>{
  const h=harness(),id=op(851),a=op(852),b=op(853);h.materials.add('QA-PART');
  h.jobs.set(id,{id,material_sku:'QA-PART',status:'加工中',version:1,events:[],steps:[]});
  const link={action:'link_shortage_order',operation_id:op(854),job_id:id,expected_version:1,order_id:a};
  const same=await Promise.all([h.call(link),h.call(link)]);assert(same.every(r=>r.status===200));assert.equal(h.jobs.get(id).events.length,1);
  assert.equal((await h.call({...link,expected_version:2})).data.existing,true);
  assert.equal((await h.call({...link,order_id:b})).status,409);
  assert.equal((await h.call({...link,action:'unlink_shortage_order',reason:'錯誤'})).status,409);
  assert.equal((await h.call(link,{},'warehouse')).status,403);
  const legacy=op(855);h.jobs.set(legacy,{id:legacy,material_sku:'QA-PART',status:'加工中',version:2,related_order:a,events:[{event_id:op(856),action:'link_shortage_order',detail:{order_id:a}}],steps:[]});
  assert.equal((await h.call({...link,job_id:legacy,operation_id:op(856)})).data.existing,true);
  assert.equal((await h.call({...link,job_id:legacy,operation_id:op(856),order_id:b})).status,409);
  assert.equal(h.inventoryWrites.length,0);
});

test('create id retry requires same content',async()=>{
  const h=harness(),id=op(857),cmd={action:'create',operation_id:id,title:'QA',steps:[{type:'沖壓',supplier:'QA'}]};
  assert.equal((await h.call(cmd)).status,200);assert.equal((await h.call(cmd)).data.existing,true);
  assert.equal((await h.call({...cmd,title:'其他內容'})).status,409);assert.equal(h.jobs.get(id).title,'QA');
});

test('cross-job operation id conflict is reported without changing the second job',async()=>{
  const h=harness({enforceGlobal:true}),a=op(860),b=op(861),order=op(862),operation=op(863);h.materials.add('QA-PART');
  for(const id of [a,b])h.jobs.set(id,{id,material_sku:'QA-PART',status:'加工中',version:1,events:[],steps:[]});
  const cmd={action:'link_shortage_order',operation_id:operation,job_id:a,expected_version:1,order_id:order};
  assert.equal((await h.call(cmd)).status,200);
  const result=await h.call({...cmd,job_id:b});assert.equal(result.status,409);assert.match(result.data.error,/其他工作/);
  assert.equal(h.jobs.get(b).events.length,0);assert.equal(h.jobs.get(b).version,1);assert.equal(h.inventoryWrites.length,0);
});

test('unlink records reason, keeps other orders, supports lost receipt and relink without inventory writes',async()=>{
  const h=harness(),id=op(840),a=op(841),b=op(842);h.materials.add('QA-PART');
  h.jobs.set(id,{id,material_sku:'QA-PART',status:'加工中',version:1,events:[],steps:[]});
  const link=(order_id,operation_id,expected_version)=>({action:'link_shortage_order',job_id:id,order_id,operation_id,expected_version});
  assert.equal((await h.call(link(a,op(843),1))).status,200);
  assert.equal((await h.call(link(b,op(844),2))).status,200);
  const remove={action:'unlink_shortage_order',job_id:id,order_id:a,operation_id:op(845),expected_version:3,reason:'選錯工作單'};
  assert.equal((await h.call(remove,{},'warehouse')).status,403);
  assert.equal((await h.call({...remove,reason:''})).status,400);
  let result=await h.call(remove,{},'manager');assert.equal(result.status,200);
  assert.equal(h.jobs.get(id).related_order,b);assert.deepEqual(Array.from(h.links(h.jobs.get(id)),x=>x.order_id),[b]);
  assert.equal(h.jobs.get(id).events[2].detail.reason,'選錯工作單');
  result=await h.call(remove,{},'manager');assert.equal(result.data.existing,true);assert.equal(h.jobs.get(id).events.length,3);
  assert.equal((await h.call({...remove,operation_id:op(846),expected_version:3})).status,409);
  assert.equal((await h.call(link(a,op(847),4))).status,200);
  assert.equal(h.links(h.jobs.get(id)).length,2);assert.equal(h.inventoryWrites.length,0);
  const last={...remove,order_id:b,operation_id:op(848),expected_version:5};assert.equal((await h.call(last)).status,200);
  assert.deepEqual(Array.from(h.links(h.jobs.get(id)),x=>x.order_id),[a]);
  assert.equal(h.inventoryWrites.length,0);
});

test('supply list reads the 500/100 page boundaries and flags only real overflow',async()=>{
  const h=harness();
  for(let i=0;i<500;i++)h.jobs.set(op(i+1),{id:op(i+1),status:'加工中',updated_at:'2026-10-03T00:00:00Z'});
  for(let i=0;i<100;i++)h.jobs.set(op(i+1001),{id:op(i+1001),archived_at:'2026-10-01T00:00:00Z',updated_at:'2026-10-02T00:00:00Z'});
  let result=await h.list();
  assert.equal(result.status,200);
  assert.equal(result.data.rows.length,600);
  assert.equal(result.data.active_truncated,false);
  assert.equal(result.data.archived_truncated,false);
  h.jobs.set(op(501),{id:op(501),status:'待決定',updated_at:'2026-10-03T00:00:00Z'});
  h.jobs.set(op(1101),{id:op(1101),archived_at:'2026-10-01T00:00:00Z',updated_at:'2026-10-02T00:00:00Z'});
  result=await h.list();
  assert.equal(result.status,200);
  assert.equal(result.data.rows.length,602);
  assert.equal(result.data.active_truncated,false);
  assert.equal(result.data.archived_truncated,false);
});

test('supply list marks a real upper-bound overflow instead of claiming complete counts',async()=>{
  const h=harness();
  for(let i=0;i<5001;i++)h.jobs.set(op(i+1),{id:op(i+1),status:'加工中',updated_at:'2026-10-03T00:00:00Z'});
  const result=await h.list();
  assert.equal(result.status,200);
  assert.equal(result.data.rows.length,5000);
  assert.equal(result.data.active_truncated,true);
  assert.equal(result.data.archived_truncated,false);
});

test('Notion catalog adds active suppliers and linked work types without duplicating ERP names',async()=>{
  const typeId=op(301),supplierId=op(302);
  const page=(id,name,active,extra={})=>({id,archived:false,properties:{'名稱':{title:[{plain_text:name}]},'啟用':{checkbox:active},...extra}});
  const h=harness({
    notionTypes:[page(typeId,'精密清洗',true),page(op(303),'停用工項',false)],
    notionSuppliers:[page(supplierId,'甲供應商',true,{'可承接工項':{relation:[{id:typeId}]}}),page(op(304),'停用供應商',false)],
  });
  let result=await h.catalog();
  assert.equal(result.status,200);
  assert.deepEqual(result.data.work_types.map(row=>row.name),['精密清洗']);
  assert.deepEqual(result.data.suppliers[0].work_type_names,['精密清洗']);
  assert.equal(result.data.suppliers[0].source,'notion');
  assert.match(result.data.notion_links.suppliers,/app\.notion\.com/);
  const created=await h.call({action:'create',operation_id:op(307),title:'測試工項',steps:[{type:'精密清洗',supplier:'甲供應商'}]},{NOTION_TOKEN:'fixture-only'});
  assert.equal(created.status,200);
  const repeated=await h.call({action:'add_supplier',operation_id:op(305),name:'甲供應商'},{NOTION_TOKEN:'fixture-only'});
  assert.equal(repeated.data.existing,true);
  assert.equal(h.suppliers.size,0);
  result=await h.catalog();
  assert.equal(result.data.suppliers.length,1);
  assert.equal(result.data.suppliers[0].source,'notion');
});

test('disabled Notion entries disappear for new work while an existing step remains editable',async()=>{
  const page=(id,name,active,extra={})=>({id,archived:false,properties:{'名稱':{title:[{plain_text:name}]},'啟用':{checkbox:active},...extra}});
  const h=harness({notionTypes:[page(op(320),'沖壓',false)],notionSuppliers:[page(op(321),'甲廠',false)]});
  const id=op(322);
  let result=await h.call({action:'create',operation_id:id,title:'舊工作',steps:[{type:'沖壓',supplier:'甲廠'}]});
  assert.equal(result.status,200);
  result=await h.catalog();
  assert.deepEqual(result.data.disabled_work_types,['沖壓']);
  assert.equal(result.data.suppliers.some(row=>row.name==='甲廠'),false);
  result=await h.call({action:'create',operation_id:op(323),title:'新工作',steps:[{type:'沖壓',supplier:'甲廠'}]},{NOTION_TOKEN:'fixture-only'});
  assert.notEqual(result.status,200);
  result=await h.call({action:'add_work_type',operation_id:op(324),name:'沖壓'},{NOTION_TOKEN:'fixture-only'});
  assert.equal(result.status,400);
  result=await h.call({action:'add_supplier',operation_id:op(325),name:'甲廠'},{NOTION_TOKEN:'fixture-only'});
  assert.equal(result.status,400);
  result=await h.call({action:'edit',operation_id:op(326),job_id:id,expected_version:1,title:'舊工作',quantity:12,due_date:'2026-10-10',step:{type:'沖壓',supplier:'甲廠'}},{NOTION_TOKEN:'fixture-only'});
  assert.equal(result.status,200);
  assert.equal(result.data.row.quantity,12);
});

test('Notion outage leaves ERP catalog available and exposes a read error',async()=>{
  const h=harness({notionFails:true});
  await h.call({action:'add_work_type',operation_id:op(306),name:'精密清洗'});
  const result=await h.catalog();
  assert.equal(result.status,200);
  assert.equal(result.data.work_types[0].name,'精密清洗');
  assert.match(result.data.notion_error,/Notion unavailable/);
});

test('saving a fixed process binds an exact SKU and updates that SKU on later saves',async()=>{
  const h=harness(),id=op(200);h.materials.add('Y-A');
  await h.call({action:'create',operation_id:id,title:'Y-A',material_sku:'Y-A',steps:[{type:'沖壓',supplier:'甲廠',due_at:'2026-10-08T17:00:00+08:00'}]});
  let result=await h.call({action:'save_template',operation_id:op(201),source_job_id:id,name:'Y-A 固定流程',material_sku:'y-a'});
  assert.equal(result.status,200);assert.equal(result.data.row.material_sku,'Y-A');
  assert.equal(result.data.row.steps[0].due_at,undefined);
  assert.equal(result.data.row.steps[0].started_at,undefined);
  const templateId=result.data.row.id;
  await h.call({action:'insert_step',operation_id:op(202),job_id:id,expected_version:1,at:1,step:{type:'清洗',supplier:'乙廠'}});
  result=await h.call({action:'save_template',operation_id:op(203),source_job_id:id,name:'Y-A 固定流程',material_sku:'Y-A'});
  assert.equal(result.status,200);assert.equal(result.data.row.id,templateId);
  assert.equal(result.data.row.steps.length,2);
  assert.equal(h.templates.size,1);
  result=await h.call({action:'save_template',operation_id:op(203),source_job_id:id,name:'Y-A 固定流程',material_sku:'Y-A'});
  assert.equal(result.data.existing,true);
  result=await h.call({action:'save_template',operation_id:op(204),source_job_id:id,name:'錯誤料號',material_sku:'Y-UNKNOWN'});
  assert.equal(result.status,400);
});

test('whole-process due date is required while stage targets and actual starts stay separate',async()=>{
  const h=harness(),id=op(210);
  let result=await h.call({action:'create',operation_id:id,title:'加工追蹤',due_date:'',steps:[{type:'沖壓',supplier:'甲廠'}]});
  assert.equal(result.status,400);assert.equal(h.jobs.has(id),false);
  result=await h.call({action:'create',operation_id:id,title:'加工追蹤',due_at:'2026-99-99T18:00:00+08:00',steps:[{type:'沖壓',supplier:'甲廠'}]});
  assert.equal(result.status,400);assert.equal(h.jobs.has(id),false);
  result=await h.call({action:'create',operation_id:id,title:'加工追蹤',due_at:'2026-10-12T18:00:00+08:00',steps:[{type:'沖壓',supplier:'甲廠',due_at:'2026-10-05T10:00:00+08:00'},{type:'清洗',supplier:'乙廠',due_at:'2026-10-08T17:00:00+08:00'}]});
  assert.equal(result.status,200);
  assert.equal(result.data.row.due_at,'2026-10-12T10:00:00.000Z');
  assert.equal(result.data.row.due_date,'2026-10-12');
  assert.equal(result.data.row.steps[0].due_at,'2026-10-05T02:00:00.000Z');
  assert.equal(result.data.row.steps[0].started_at,result.data.row.events[0].recorded_at);
  assert.equal(result.data.row.steps[1].started_at,undefined);
  result=await h.call({action:'set_step_due',operation_id:op(211),job_id:id,expected_version:1,at:1,due_at:'2026-10-09T18:00:00+08:00'});
  assert.equal(result.status,200);assert.equal(result.data.row.steps[1].due_at,'2026-10-09T10:00:00.000Z');
  result=await h.call({action:'advance',operation_id:op(212),job_id:id,expected_version:2});
  assert.equal(result.status,200);
  assert.ok(result.data.row.steps[0].completed_at);
  assert.equal(result.data.row.steps[1].started_at,result.data.row.steps[0].completed_at);
  result=await h.call({action:'set_step_due',operation_id:op(213),job_id:id,expected_version:3,at:0,due_at:null});
  assert.equal(result.status,400);
  result=await h.call({action:'complete',operation_id:op(214),job_id:id,expected_version:3});
  assert.ok(result.data.row.steps[1].completed_at);
  result=await h.call({action:'set_step_due',operation_id:op(215),job_id:id,expected_version:4,at:1,due_at:null});
  assert.equal(result.status,400);
});

test('new work type is saved once and can be used on a later job',async()=>{
  const h=harness();
  let result=await h.call({action:'add_work_type',operation_id:op(70),name:'雷射雕刻'});
  assert.equal(result.status,200);assert.equal(result.data.row.name,'雷射雕刻');
  result=await h.call({action:'add_work_type',operation_id:op(71),name:'雷射雕刻'});
  assert.equal(result.status,200);assert.equal(h.workTypes.size,1);
  result=await h.call({action:'create',operation_id:op(72),title:'試作',steps:[{type:'雷射雕刻',supplier:'甲廠'}]});
  assert.equal(result.status,200);assert.equal(result.data.row.steps[0].type,'雷射雕刻');
  result=await h.call({action:'create',operation_id:op(73),title:'錯誤工項',steps:[{type:'未登記加工',supplier:'甲廠'}]});
  assert.equal(result.status,500);assert.equal(h.jobs.has(op(73)),false);
});

test('create, insert after current, advance, then close leaves inventory untouched',async()=>{
  const h=harness(),id=op(1);
  let result=await h.call({action:'create',operation_id:id,title:'外部原料製作',steps:[{type:'沖壓',supplier:'廠 A'}]});
  assert.equal(result.status,200);assert.equal(result.data.row.status,'加工中');
  assert.equal(result.data.row.events[0].detail.to,'廠 A');
  assert.equal(result.data.row.material_sku,null);
  result=await h.call({action:'insert_step',operation_id:op(2),job_id:id,expected_version:1,at:1,step:{type:'攻牙',supplier:'廠 B'}});
  assert.equal(result.status,200);assert.equal(result.data.row.steps[1].type,'攻牙');
  result=await h.call({action:'advance',operation_id:op(4),job_id:id,expected_version:2});
  assert.equal(result.status,200);assert.equal(result.data.row.current_step,1);
  result=await h.call({action:'complete',operation_id:op(5),job_id:id,expected_version:3});
  assert.equal(result.data.row.status,'待決定');
  result=await h.call({action:'close',operation_id:op(6),job_id:id,expected_version:4});
  assert.equal(result.data.row.status,'已結案');
  assert.equal(result.data.row.events.length,5);
  assert.equal(h.inventoryWrites.length,0);
});

test('stale version and duplicated operation cannot rewrite a newer plan',async()=>{
  const h=harness(),id=op(11);
  await h.call({action:'create',operation_id:id,title:'批次',steps:[{type:'噴砂',supplier:'廠 A'}]});
  const change={action:'insert_step',operation_id:op(12),job_id:id,expected_version:1,at:1,step:{type:'電鍍',supplier:''}};
  let result=await h.call(change);assert.equal(result.data.row.version,2);
  result=await h.call(change);assert.equal(result.status,200);assert.equal(result.data.existing,true);assert.equal(result.data.row.steps.length,2);
  result=await h.call({...change,operation_id:op(13)});assert.equal(result.status,409);
  assert.equal(h.jobs.get(id).steps.length,2);
});

test('inbound decision links only a matching accepted receipt',async()=>{
  const h=harness(),id=op(21);
  await h.call({action:'create',operation_id:id,title:'試作',steps:[{type:'電子廠',supplier:'廠 C'}]});
  await h.call({action:'complete',operation_id:op(23),job_id:id,expected_version:1});
  let result=await h.call({action:'prepare_inbound',operation_id:op(24),job_id:id,expected_version:2});
  assert.equal(result.data.row.status,'待入料');
  const number=result.data.row.inbound_number;
  result=await h.call({action:'link_inbound',operation_id:op(25),job_id:id,expected_version:3,inbound_receipt_id:op(26)});
  assert.equal(result.status,400);
  h.receipts.set(op(26),{id:op(26),inbound_number:number});
  result=await h.call({action:'link_inbound',operation_id:op(25),job_id:id,expected_version:3,inbound_receipt_id:op(26)});
  assert.equal(result.status,200);assert.equal(result.data.row.status,'待品檢');
  assert.equal(h.inventoryWrites.length,0);
});

test('editing active work records the correction and preserves completed history',async()=>{
  const h=harness(),id=op(80);
  await h.call({action:'create',operation_id:id,title:'原工作',steps:[{type:'噴砂',supplier:'甲廠'},{type:'攻牙',supplier:'乙廠'}]});
  let result=await h.call({action:'edit',operation_id:op(81),job_id:id,expected_version:1,title:'更正工作',quantity:100,due_date:'2026-10-10',step:{type:'清洗',supplier:'丙廠'}});
  assert.equal(result.status,200);assert.equal(result.data.row.title,'更正工作');
  assert.equal(result.data.row.steps[0].supplier,'丙廠');
  assert.equal(result.data.row.events[1].detail.before.step.supplier,'甲廠');
  await h.call({action:'advance',operation_id:op(82),job_id:id,expected_version:2});
  result=await h.call({action:'edit',operation_id:op(83),job_id:id,expected_version:3,title:'再更正',quantity:100,due_date:'2026-10-10',step:{type:'攻牙',supplier:'丁廠'}});
  assert.equal(result.status,200);assert.equal(result.data.row.steps[0].supplier,'丙廠');
  assert.equal(result.data.row.steps[1].supplier,'丁廠');
});

test('mistaken work can be removed and restored without deleting its history or touching stock',async()=>{
  const h=harness(),id=op(90);
  await h.call({action:'create',operation_id:id,title:'錯建工作',steps:[{type:'噴砂',supplier:'甲廠'}]});
  let result=await h.call({action:'archive',operation_id:op(91),job_id:id,expected_version:1,reason:'建立錯誤'});
  assert.equal(result.status,200);assert.ok(result.data.row.archived_at);
  assert.equal(result.data.row.archived_reason,'建立錯誤');
  assert.equal(result.data.row.events.length,2);
  result=await h.call({action:'edit',operation_id:op(92),job_id:id,expected_version:2,title:'不應修改',step:{type:'清洗',supplier:'甲廠'}});
  assert.equal(result.status,400);
  result=await h.call({action:'restore',operation_id:op(93),job_id:id,expected_version:2});
  assert.equal(result.status,200);assert.equal(result.data.row.archived_at,null);
  assert.equal(result.data.row.events.length,3);
  assert.equal(h.inventoryWrites.length,0);
});

test('linked inbound work cannot be removed from the supply list',async()=>{
  const h=harness(),id=op(94);
  await h.call({action:'create',operation_id:id,title:'已入料',steps:[{type:'電鍍',supplier:'甲廠'}]});
  await h.call({action:'complete',operation_id:op(95),job_id:id,expected_version:1});
  const prepared=await h.call({action:'prepare_inbound',operation_id:op(96),job_id:id,expected_version:2});
  h.receipts.set(op(97),{id:op(97),inbound_number:prepared.data.row.inbound_number});
  await h.call({action:'link_inbound',operation_id:op(98),job_id:id,expected_version:3,inbound_receipt_id:op(97)});
  const result=await h.call({action:'archive',operation_id:op(99),job_id:id,expected_version:4,reason:'誤建'});
  assert.equal(result.status,400);assert.equal(h.jobs.get(id).archived_at,undefined);
});

test('closed work allows a documented metadata correction but locks finished steps',async()=>{
  const h=harness(),id=op(100);
  await h.call({action:'create',operation_id:id,title:'舊名稱',steps:[{type:'電鍍',supplier:'甲廠'}]});
  await h.call({action:'complete',operation_id:op(101),job_id:id,expected_version:1});
  await h.call({action:'close',operation_id:op(102),job_id:id,expected_version:2});
  let result=await h.call({action:'edit',operation_id:op(103),job_id:id,expected_version:3,title:'更正名稱',quantity:12,unit:'件',due_date:'2026-10-10',notes:'名稱筆誤'});
  assert.equal(result.status,200);assert.equal(result.data.row.title,'更正名稱');
  assert.equal(result.data.row.steps[0].type,'電鍍');
  result=await h.call({action:'edit',operation_id:op(104),job_id:id,expected_version:4,title:'不可改工項',step:{type:'噴砂',supplier:'乙廠'}});
  assert.equal(result.status,400);assert.equal(h.jobs.get(id).steps[0].type,'電鍍');
});

test('worker role matrix restricts supply writes to operations roles',()=>{
  assert.match(source,/\'\/api\/supply\/write\': \['vic', 'manager', 'purchase', 'warehouse'\]/);
  assert.doesNotMatch(source,/\'\/api\/supply\/write\': \[[^\]]*'ai'/);
});

test('purchase uses a single verified order set, preserves partial outstanding, and replays atomically',async()=>{
  const h=harness(), ids=[op(1201),op(1202),op(1203)];
  const orders=ids.map((id,i)=>({id,number:'QA-'+i,productId:op(i===2?1270:1271),kind:i?'assembly':'domestic',erpStatus:['待領料','生產中','待排程'][i]}));
  h.ctx.workstationOrderPages=async()=>[...orders,orders[0],{...orders[0],id:op(1290),kind:'other'}];
  h.ctx.readMaterialInputs=async()=>[[{id:'part',sku:'QA-PART',notion_page_id:op(1270)},{id:'parent',sku:'QA-P',notion_page_id:op(1271)}],[],[{id:'h',parent_material_id:'parent'}],[{bom_header_id:'h',component_material_id:'part',quantity:2}]];
  h.ctx.readOrderReadiness=async()=>ids.map((id,i)=>({id,state:['shortage','partial','scheduled'][i],lines:i===2?[]:[{code:'QA-PART',needed:40,missing:i?10:25}]}));
  const rows=JSON.parse(JSON.stringify(await h.ctx.supplyOptions({}, {}, {},'qa-part')));
  assert.deepEqual(rows.map(r=>r.group),['shortage','partial','other']);
  assert.equal(rows[1].needed,40);assert.equal(rows[1].missing,10);
  const job=op(1400),cmd={action:'create',operation_id:job,material_sku:'qa-part',title:'QA-PART',related_order:ids[0],order_links:rows.slice(0,2),steps:[{type:'電鍍',supplier:'測試'}]};
  assert.equal((await h.call(cmd,{},'warehouse')).status,403);
  assert.equal((await h.call({...cmd,order_links:[rows[0],rows[0]]})).status,400);
  assert.equal((await h.call({...cmd,order_links:[rows[0],{...rows[1],needed:30}]})).status,400);
  assert.equal(h.jobs.size,0);
  const created=await h.call(cmd);assert.equal(created.status,200,JSON.stringify(created.data));
  assert.equal((await h.call(cmd)).status,200);
  assert.equal(h.jobs.size,1);assert.equal(h.links(h.jobs.get(job)).length,2);
  const more={action:'link_orders',operation_id:op(1401),job_id:job,expected_version:1,order_links:[rows[2]]};
  assert.equal((await h.call(more)).status,200);
  assert.equal((await h.call(more)).status,200);
  assert.equal(h.links(h.jobs.get(job)).length,3);
  assert.equal(h.jobs.get(job).version,2);
  assert.equal((await h.call({...more,operation_id:op(1402)})).status,409);
  assert.equal(h.inventoryWrites.length,0);
});
test('template editor saves duration, rejects stale changes, and never opens a job',async()=>{
  const h=harness();h.materials.add('Y-A');
  const cmd={action:'save_template',operation_id:op(1501),expected_version:0,name:'QA',material_sku:'y-a',steps:[{type:'沖壓',supplier:'A',days:5},{type:'電鍍',supplier:'B',days:0}]};
  const r=await h.call(cmd);assert.equal(r.status,200,JSON.stringify(r.data));assert.deepEqual(r.data.row.steps,cmd.steps);
  const edit={...cmd,template_id:r.data.row.id,expected_version:1,operation_id:op(1502),steps:[{type:'清洗',supplier:'B',days:4}]};
  assert.equal((await h.call(edit)).status,200);assert.equal((await h.call(edit)).status,200);
  assert.equal((await h.call({...edit,operation_id:op(1503)})).status,409);
  assert.equal((await h.call({...edit,expected_version:2,operation_id:op(1504),steps:[{type:'清洗',days:-1}]})).status,400);
  assert.equal(h.templates.size,1);assert.equal(h.jobs.size,0);
});

test('V615 one procurement through internal QC, receipt and per-order projections, retry and reminders',async()=>{
  const h=harness(),id=op(961),order=op(962),rid=op(963),tid=op(964),mid=op(965),sku='QA-PART';
  h.materials.add(sku);
  const date=i=>'2026-10-0'+i+'T08:00:00.000Z';
  const create={action:'create',operation_id:id,title:sku,material_sku:sku,related_order:order,quantity:10,
    due_at:date(4),steps:[{type:'採購原料',supplier:'甲',due_at:date(2)},{type:'CNC 加工',supplier:'乙',due_at:date(3)},
      {type:'回廠品檢',supplier:'公司內部',due_at:date(4)}],delivery:{return_at:date(3),stock_at:date(4)}};
  const first=await h.call(create);
  assert.equal(first.status,200,first.data.error);
  assert.equal((await h.call(create)).data.existing,true);
  assert.equal(first.data.row.outlook.return_at,date(3));
  const advance={action:'advance',operation_id:op(966),job_id:id,expected_version:1,supplier:'乙'};
  assert.equal((await h.call(advance)).status,200);
  assert.equal((await h.call({...advance,operation_id:op(967),expected_version:2})).status,400);
  const complete={action:'complete',operation_id:op(968),job_id:id,expected_version:2,to_inbound:true};
  const arrived=(await h.call(complete)).data.row;
  assert.equal(arrived.status,'待入料');
  assert.equal((await h.call(complete)).data.existing,true);
  const receipt={id:rid,inbound_number:arrived.inbound_number,qc_status:'待品檢',stock_status:'待入庫'};
  h.receipts.set(rid,receipt);
  const link={action:'link_inbound',operation_id:op(969),job_id:id,expected_version:3,inbound_receipt_id:rid};
  assert.equal((await h.call(link)).data.row.status,'待品檢');
  assert.equal((await h.call(link)).data.existing,true);
  const tx={id:tid,source_type:'inbound_qc_pass',source_id:rid,material_id:mid,quantity_delta:6,occurred_at:date(5),idempotency_key:'inbound_qc_pass:'+rid};
  const item={inbound_receipt_id:rid,material_id:mid,accepted_quantity:6,inventory_transaction_id:tid};
  const db={erp_supply_jobs:[h.jobs.get(id)],inbound_receipts:[receipt],inbound_items:[item],inventory_transactions:[tx],materials:[{id:mid,sku}]};
  const ctx=h.ctx;
  ctx.chunkRows=(a,n)=>Array.from({length:Math.ceil(a.length/n)},(_,i)=>a.slice(i*n,(i+1)*n));
  ctx.supabaseAll=async(_,path)=>db[new URL(path,'https://qa.invalid').pathname.split('/').pop()];
  const row=async()=>(await ctx.supplyOpenRows({},org))[0];
  const orders=[{id:order,number:'QA-001',due:'2026-10-02',erpStatus:'待排程'}];
  const ready=[{id:order,state:'partial',lines:[{code:sku,stock:6,needed:10,missing:4}]}];
  const alerts=async()=>ctx.supplyAttention([await row()],orders,ready,{},Date.parse(date(6)));
  assert.equal((await row()).fulfillment.label,'待品檢');
  assert.ok((await alerts()).some(a=>a.message.includes('入庫逾期')));
  assert.ok((await alerts()).some(a=>a.message.includes('晚於交期')));
  const cache=new Map();cache.put=cache.set.bind(cache);let queue=Promise.resolve();cache.transaction=f=>queue=queue.then(()=>f(cache));
  ctx.workstationOrderPages=async()=>orders;ctx.readOrderReadiness=async()=>ready;ctx.managerResolveOrderSkus=async()=>orders;
  const env={NOTION_TOKEN:'fixture-only',PRODUCTION_SCHEDULE_GUARD:{idFromName:x=>x,get:()=>({fetch:async()=>Response.json({orderWork:{}})})}};
  const watch=async(n,role)=> (await ctx.supplyWatch(cache,env,new Request('https://internal/supply-watch?slot='+n+'&role='+role,{method:role?'GET':'POST'}))).json();
  await Promise.all([watch(1),watch(1)]);
  assert.equal((await watch(1)).existing,true);
  const qa=await watch(1,'qc');
  assert.equal(qa.partial,false);assert.ok(qa.rows.some(a=>a.message.includes('請查驗')));
  assert.equal((await watch(1,'sales')).rows.length,0);
  receipt.qc_status='品檢不合格';assert.equal((await row()).fulfillment.state,'rejected');
  receipt.qc_status='品檢通過';assert.equal((await row()).fulfillment.state,'approved');
  receipt.stock_status='已入庫';tx.source_id=op(900);assert.equal((await row()).fulfillment.state,'unknown');
  tx.source_id=rid;assert.equal((await row()).fulfillment.label,'部分入庫');
  assert.ok((await alerts()).some(a=>a.message.includes('可補領 6')));
  tx.quantity_delta=item.accepted_quantity=10;ready[0].state='pending';ready[0].lines=[];
  const outside=ctx.supplyForOrder(await ctx.supplyOutlookIndex({},org),order);
  assert.equal(outside.length,1);assert.equal(outside[0].fulfillment.label,'已入庫');
  assert.equal((await h.list()).data.rows[0].fulfillment.at,date(5));
  await watch(2);assert.equal((await watch(2,'qc')).rows.length,0);
  assert.equal((await watch(2,'warehouse')).rows.length,1);
  assert.equal((await watch(2,'production')).rows[0].order,order);
  assert.equal(h.inventoryWrites.length,0);
});
