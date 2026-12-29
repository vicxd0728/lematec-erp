const {test}=require('node:test');
const assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const {randomUUID:id}=require('node:crypto');
if(require.main===module)test('fixture photos are product-bound, reviewed, versioned and image-only',async t=>{
  const f=await fixture();t.after(f.close);
  const {call,path,parent,command,doc,floor}=f;
  await call('/api/instructions?drive=1','vic',{expected:0,rows:[{id:parent.id,sku:parent.sku,folder:id(),sections:Array.from({length:7},()=>id())}]});
  const upload=async(name,bytes)=>(await call(path+'&file=upload','manager',{section:3,name,data:bytes.toString('base64')})).file.hash;
  const hash=await upload('fixture.png',Buffer.from('89504e470d0a1a0a0000000d49484452','hex'));
  const pdf=await upload('fixture.pdf',Buffer.from('%PDF-1.7 example'));
  const save=async(files,toolPhotos,status)=>call(path,'manager',await command('draft',{doc:{...doc,files,toolPhotos}}),status);
  const pic={hash,caption:'  定位銷朝上  '};
  await save([],[pic],400);
  await save([pdf],[{hash:pdf}],400);
  await save([hash],[pic,pic],400);
  await save([hash],[{hash,caption:'x'.repeat(121)}],400);
  await save([hash],[{hash:'0'.repeat(64)}],400);
  await save([hash],[pic],200);
  const link=version=>floor+'&file='+hash+'&version='+version;
  await call(link(1),'production',null,403);
  await call(path,'manager',await command('publish'));
  assert.deepEqual((await call(floor,'production')).current.doc.toolPhotos,[{hash,caption:'定位銷朝上'}]);
  await call(link(2),'production');
  await save([],[],200);
  await call(link(2),'production');
  await call(path,'vic',await command('publish'));
  await call(link(2),'production',null,403);
  await call(link(4),'production',null,403);
  assert.ok((await call(path,'manager')).files.some(x=>x.hash===hash));
});
if(require.main===module)test('ERP session and Drive import are independent; only selected, live, BOM-matched bytes can reach an order',async t=>{
  const f=await fixture();t.after(f.close);
  const {call,ticket,path,floor,parent,command,send,doc}=f;
  const unsafe=async(url,extra={})=>send(new Request('https://erp.invalid'+url,{headers:{Authorization:'Bearer fixture','X-ERP-Role':'manager',...extra}}));
  assert.equal((await unsafe(path)).status,403);
  assert.equal((await unsafe(path,{'X-WI-Session':await ticket('vic')})).status,403);
  assert.equal((await unsafe('/api/instructions?sync=queue',{'X-ERP-Role':'vic'})).status,403);
  await call('/api/instructions?session=1','manager',{proof:'0'.repeat(64)},403);
  const row={id:parent.id,sku:parent.sku,folder:id(),sections:Array.from({length:7},()=>id())};
  await call('/api/instructions?drive=1','vic',{expected:0,rows:[row]});
  const upload=path+'&file=upload';
  const a={section:2,name:'QA-01.pdf',data:Buffer.from('%PDF-1.7\n'+'A'.repeat(800000)).toString('base64')};
  await call(upload,'manager',{...a,name:'../QA.pdf'},400);
  await call(upload,'manager',{...a,name:'QA.jpg'},400);
  await call(upload,'warehouse',a,403);
  const {file}=await call(upload,'manager',a);
  assert.equal((await call(upload,'vic',a)).duplicate,true);
  const queue='/api/instructions?sync=queue';
  const sync=(action,hash='')=>'/api/instructions?sync='+action+'&material='+parent.id+'&hash='+hash;
  assert.equal((await call(queue)).rows.length,1);
  assert.equal((await call(sync('get',file.hash))).data,a.data);
  await call(sync('ack',file.hash),'vic',{});
  await call(sync('ack',file.hash),'vic',{});
  assert.ok((await call(path,'manager')).files[0].synced);
  const b={...a,data:Buffer.from('%PDF-1.7\nprivate').toString('base64'),section:7,folder:row.sections[6]};
  await call(sync('put'),'vic',{...b,folder:id()},409);
  const hidden=(await call(sync('put'),'vic',b)).file;
  assert.notEqual(hidden.hash,file.hash);
  const get=(hash,version=2)=>floor+'&file='+hash+'&version='+version;
  await call(get(hidden.hash),'production',null,403);
  const draft=async hash=>call(path,'manager',await command('draft',{doc:{...doc,files:[hash]}}),hash===file.hash?200:409);
  await draft('a'.repeat(64));await draft(file.hash);
  await call(get(file.hash),'production',null,403);
  await call(path,'vic',await command('publish'));
  assert.equal((await call(get(file.hash),'production')).data,a.data);
  const view=await call(floor,'production');
  assert.equal(view.files,undefined);assert.equal(view.drive,undefined);
  assert.deepEqual(view.current.doc.files.map(f=>f.hash),[file.hash]);
  await call(get(hidden.hash),'production',null,403);
  await call(get(file.hash,1),'production',null,403);
  await call(floor+'&file=upload','production',a,403);
  f.line.quantity=7;await call(get(file.hash),'production',null,403);f.line.quantity=0.0085;
  await call(path,'manager',await command('withdraw'));
  await call(get(file.hash),'production',null,403);
});
if(require.main===module){
  test('order history, receipt and case lifecycle, role filtering, revision proof and stale writes',async t=>{
    const f=await fixture();t.after(f.close);
    const {call,floor,path,source,state,command}=f;
    const inbox='/api/instructions?feedback=active',thread=floor+'&feedback=all',tasks='/api/instruction-tasks?feedback=active';
    const publish=async issue=>{await call(path,'vic',await command('draft',{issue}));await call(path,'manager',await command('publish'));};
    await publish();
    const d=await call(floor,'production');
    const question={op:id(),step:1,message:'方向疑義',material:d.product.id,version:2,fingerprint:d.product.fingerprint};
    await call(thread,'production',question);
    assert.equal((await call(thread+'&receipt='+question.op,'production')).saved,1);
    assert.equal((await call(thread+'&receipt='+question.op,'warehouse')).saved,null);
    const assign={op:id(),action:'assign',category:'指導書修訂',material:d.product.id,expected:0,answered:false,owner:'qc',due:'2099-08-11',id:1,message:'請核對'};
    const both=await Promise.all([call(inbox,'vic',assign),call(inbox,'vic',assign)]);
    assert.equal(both.filter(x=>x.duplicate).length,1);
    assert.equal((await call(inbox)).active,1);
    assert.equal((await call(inbox)).pending,0);
    await call(inbox,'manager',{...assign,op:id()},409);
    assert.equal((await call(tasks,'warehouse')).rows.length,0);
    assert.equal((await call(tasks,'qc')).rows.length,1);
    const report={action:'report',op:id(),expected:1,message:'已核對圖面',id:1};
    await call(tasks,'purchase',report,403);
    await call(tasks,'qc',report);
    await call(tasks,'qc',report);
    const resolve={...assign,op:id(),action:'close',expected:2,proof:'QA-3',message:'已修正',version:4};
    await call(tasks,'qc',resolve,403);
    await call(inbox,'manager',resolve,409);
    await publish(1);
    await call(inbox,'manager',{...resolve,proof:''},400);
    await call(inbox,'manager',{...resolve,version:2},409);
    await call(inbox,'manager',resolve);
    assert.equal((await call(inbox)).active,0);
    await call(inbox,'manager',{...assign,op:id(),expected:3},409);
    source.erpStatus='已完成';state.lines=[];
    await call(floor,'production',null,409);
    await call(thread,'production',question,409);
    const lookup='/api/workstation/instructions?view=floor&feedback=all&lookup='+source.number;
    const history=await call(lookup,'production');
    assert.deepEqual(history.rows[0].events.map(e=>e.action),['assign','report','close']);
    assert.equal((await call(thread,'production')).rows[0].events.at(-1).version,4);
    await call(lookup+'-NOT-FOUND','production',null,409);
  });
  test('manual version adoption is limited to one live batch and requires a matching approved BOM',async t=>{
    const f=await fixture();t.after(f.close);
    const {call,floor,path,source,command}=f;
    source.erpStatus='生產中';await call(floor,'production');
    const batches=[id(),id()];
    for(const b of batches){
      f.db().prepare('INSERT INTO floor_batches VALUES (?,?,?,?)').run(b,source.id,JSON.stringify({productId:source.productId,batch:b}),Date.now());
      f.db().prepare('INSERT INTO floor_events VALUES (?,?,?)').run(b,1,JSON.stringify({type:'start',to:'running',receivedAt:new Date(Date.now()-5000).toISOString()}));
    }
    const publish=async()=>{await call(path,'vic',await command('draft'));await call(path,'manager',await command('publish'));};
    await publish();
    const a=floor+'&batch='+batches[0],b=floor+'&batch='+batches[1];
    await call(floor,'production',null,409);
    const d=await call(a,'manager');assert.equal(d.current,null);assert.equal(d.candidate.version,2);
    const approval={op:id(),kind:'adopt',batch:batches[0],material:d.product.id,reason:'確認本批',from:0,version:2,fingerprint:d.product.fingerprint,confirmed:true};
    await call(a+'&adopt=1','production',approval,403);
    await call(b+'&adopt=1','manager',approval,409);
    await call(a+'&adopt=1','manager',approval);
    assert.ok((await call(a+'&adopt=1','manager',approval)).duplicate);
    assert.equal((await call(a,'production')).current.n,2);
    assert.equal((await call(b,'production')).current,null);
    await publish();
    assert.equal((await call(a,'production')).current,null);
    assert.equal((await call(a,'manager')).candidate.from,2);
    f.line.quantity=5;
    await call(a+'&adopt=1','manager',{...approval,op:id(),from:2,version:4},409);
  });
}
async function fixture(){
  const {default:worker,ProductionScheduleGuard}=await import('../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js');
  const parent={id:id(),sku:'QA-FLT',material_type:'成品',name:'測試濾芯組',unit:'組'},child={id:id(),sku:'QA-07',material_type:'零件',name:'測試子件',unit:'KG'};
  const header={id:id()},line={id:id(),component_material_id:child.id,quantity:0.0085};
  const order=id(),productId=id(),org=id(),stores=new Map();
  const source={id:order,number:'SFG-QA-001',kind:'assembly',productId,planned:100,erpStatus:'待排程',sku:parent.sku,writable:false};
  const doc={author:'測試整理人',prepared:'核對樣品與圖面',checks:'確認外觀',steps:[{action:'確認組件',point:'核對標示方向'}]};
  const state={lines:[line],headers:[header],materials:[parent],refs:[{id:productId}],invalid:[]};
  const env={WORKSTATION_NOTION_TOKEN:'qa-notion',ERP_WI_BRIDGE_KEY:'qa-bridge',SUPABASE_ORGANIZATION_ID:org,SUPABASE_WAREHOUSE_ID:id(),SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'test',
    PRODUCTION_SCHEDULE_GUARD:{idFromName:n=>n,get(n){
      if(!stores.has(n)){
        const db=new DatabaseSync(':memory:'),kv=new Map();
        const storage={get:k=>kv.get(k),put:(k,v)=>kv.set(k,v),delete:k=>kv.delete(k),
          sql:{exec:(q,...args)=>{
            const rows=db.prepare(q).all(...args);
            Object.defineProperty(rows,'toArray',{value:()=>[...rows]});
            return rows;
          }},transactionSync(fn){
          db.exec('BEGIN');try{const result=fn();db.exec('COMMIT');return result;}catch(e){db.exec('ROLLBACK');throw e;}
        }};
        const guard=new ProductionScheduleGuard({storage},env);
        stores.set(n,{db,fetch:(url,init)=>guard.fetch(new Request(url,init))});
      }
      return stores.get(n);
    }}};
  const original=global.fetch;
  global.fetch=async(url,opts={})=>{
    const u=new URL(url),q=u.searchParams;
    if(u.hostname==='api.notion.com'&&u.pathname.endsWith('808d789e-e9d3-4e6d-88d2-d58daa9aba4f/query')&&opts.method==='POST'){
      const role=JSON.parse(opts.body).filter.rich_text.equals.split(':')[1];
      const k=Buffer.from('lematec-erp-admin-pin-v1:'+role);
      const b=Buffer.from(JSON.stringify({role,pin:'test-'+role}));
      for(let i=0;i<b.length;i++)b[i]^=k[i%k.length];
      return Response.json({results:[{properties:{'修改後數值':{rich_text:[{plain_text:'enc:v1:'+b.toString('base64')}]}}}]});
    }
    if(!opts.method||opts.method==='GET'){
      if(u.pathname.startsWith('/v1/databases/'))return Response.json({object:'database',id:u.pathname.split('/').pop()});
      if(u.pathname==='/v1/pages/'+order||(state.otherOrder&&u.pathname==='/v1/pages/'+state.otherOrder))return Response.json({object:'page',id:u.pathname.split('/').pop(),parent:{database_id:'50b7ce68-437e-431f-9a4f-a0d0d65a7b25'},
        properties:{'訂單號':{title:[{plain_text:source.number}]},'狀態':{select:{name:source.erpStatus}},'成品':{relation:state.refs},'訂購數量':{number:100}}});
      if(q.get('organization_id')==='eq.'+org){
        if(u.pathname==='/rest/v1/inventory_balances')return Response.json([]);
        if(u.pathname==='/rest/v1/pick_lists')return Response.json(state.issued?[{id:header.id,pick_number:'PK-QA',production_quantity:100,status:'已領料'}]:[]);
        if(state.issued&&u.pathname==='/rest/v1/pick_items')return Response.json([{item_display:'QA-07',required_quantity:0.85,picked_quantity:0.85}]);
        if(u.pathname==='/rest/v1/materials'&&q.get('select')==='id,sku,notion_page_id')return Response.json([{...parent,notion_page_id:productId}]);
        if(u.pathname==='/rest/v1/materials'){
          if(q.get('id')==='in.('+parent.id+')')return Response.json(state.materials);
          if(q.get('id')==='in.('+child.id+')')return Response.json([child]);
          if(q.get('id')==='eq.'+parent.id||q.get('notion_page_id')==='eq.'+productId)return Response.json(state.materials);
        }
        if(u.pathname==='/rest/v1/bom_headers'&&q.get('parent_material_id')==='in.('+parent.id+')')return Response.json(state.headers.map(h=>({...h,parent_material_id:parent.id})));
        if(u.pathname==='/rest/v1/bom_items'&&q.get('bom_header_id')==='in.('+header.id+')')return Response.json(state.lines.map(l=>({...l,bom_header_id:header.id})));
        if(u.pathname==='/rest/v1/bom_headers'&&q.get('parent_material_id')==='eq.'+parent.id)return Response.json(state.headers);
        if(u.pathname==='/rest/v1/bom_items'&&q.get('bom_header_id')==='eq.'+header.id)return Response.json(state.lines);
      }
    }
    state.invalid.push(u.pathname);throw Error('Unexpected access '+u.pathname);
  };
  const path='/api/instructions?material='+parent.id,floor='/api/workstation/instructions?view=floor&id='+order;
  const send=(req)=>worker.fetch(req,env);
  const tickets={};
  async function ticket(role){
    if(!tickets[role]){
      const proof=require('node:crypto').createHash('sha256').update('lematec-admin-role:test-'+role).digest('hex');
      tickets[role]=(await call('/api/instructions?session=1',role,{proof})).ticket;
    }
    return tickets[role];
  }
  async function call(url=path,role='vic',payload,status=200){
    const headers=role?{'X-ERP-Role':role,Authorization:'Bearer fixture','Content-Type':'application/json'}:{};
    if(role==='vic'&&/\?(drive|sync)=/.test(url))headers['X-WI-Bridge']='qa-bridge';
    else if(['vic','manager'].includes(role)&&/\/instructions\?/.test(url)&&!url.includes('session='))headers['X-WI-Session']=await ticket(role);
    const res=await send(new Request('https://erp.invalid'+url,{headers,...(payload?{method:'POST',body:JSON.stringify(payload)}:{})}));
    const body=await res.json();assert.equal(res.status,status,JSON.stringify(body).slice(0,300));return body;
  }
  const command=async(kind,extra={})=>{
    const d=await call();
    return {kind,op:id(),expected:d.version,fingerprint:d.product.fingerprint,...(kind==='draft'?{doc}:{confirmed:true,reviewer:'覆核'}),...extra};
  };
  return {env,worker,call,ticket,send,path,floor,parent,child,source,state,line,doc,command,db:()=>stores.get('erp-workstation:v1:'+org).db,
    outingDb:()=>[...stores.entries()].find(([key])=>key.startsWith('erp-staff-outings:'))[1].db,
    close(){global.fetch=original;for(const s of stores.values())s.db.close();assert.deepEqual(state.invalid,[]);}};
}
module.exports=fixture;
if(require.main===module)test('office board filters public fields, preserves separate queues, role scope and partial failures',async t=>{
  const f=await fixture();t.after(f.close);
  const {call}=f,route='/api/workstation/office',read=global.fetch;
  await call(route,'',null,401);
  for(const role of ['production','ai','unknown'])await call(route,role,null,403);
  await call(route,'manager',{},405);
  const day=new Date(Date.now()+28800000).toISOString().slice(0,10);
  const page=(name,status,date=day)=>({id:id(),properties:{
    '狀態':{select:{name:status}},'發佈日期':{date:{start:date}},'實際出貨日':{date:{start:date}},
    '標題':{title:[{plain_text:name}]},'訂單號':{title:[{plain_text:name}]},'客戶名稱':{select:{name:'SECRET'}}
  }});
  const a=page('QA-01','已完成'),b=page('QA-01','待出貨','2099-01-01'),c=page('QA-02','待檢驗','');
  const pin=page('置頂公告','已發佈');pin.properties['置頂']={checkbox:true};
  let fail=false,ordersFailed=false;
  b.properties['交期']={date:{start:'2027-02-02'}};
  c.properties['交期']={date:{start:'2027-02-04'}};
  const other=id();
  global.fetch=async(url,opts={})=>{
    const u=new URL(url);
    if(url.endsWith('/query')){
      const body=JSON.parse(opts.body);
      if(url.includes('e2950944'))return Response.json({results:[page('SECRET','草稿'),page('SECRET','已發佈','2099-01-01'),page('可見','發佈'),pin]});
      if(ordersFailed)return Response.json({}, {status:400});
      if(!body.filter)throw Error('missing date predicate');
      return Response.json(body.start_cursor?{results:[a,c]}:{results:[a,b],has_more:true,next_cursor:'two'});
    }
    if(opts.method&&opts.method!=='GET')throw Error('unexpected write');
    if(u.pathname.endsWith('/erp_supply_jobs')){
      if(fail)return Response.json({}, {status:503});
      const job={id:'QA-SUPPLY',work_number:'SUB1',status:'加工中',due_at:'2027-02-02T00:00:00Z',current_step:0,
        related_order:b.id,material_sku:'QA-Y',steps:[{type:'電鍍',due_at:'2000-01-01T12:00:00Z',supplier:'SECRET'},{type:'清洗'}],events:[
          {action:'link_shortage_order',detail:{order_id:c.id,material_sku:'qa-y'}},
          {action:'link_shortage_order',detail:{order_id:other}},
          {action:'unlink_shortage_order',detail:{order_id:other}},
          {action:'plan_supply',detail:{notes:'SECRET',delivery:{base:'2027-02-01T00:00:00Z',return_at:'2027-02-01T04:00:00Z',stock_at:'2027-02-01T16:00:00Z'},
           allocations:[{order_id:b.id,quantity:180},{order_id:c.id,quantity:120}]}}]};
      return Response.json([job,job,
        {status:'待入料'},{status:'已完成',material_sku:'SECRET'},{status:'待送出',archived_at:day,work_number:'SECRET'}]);
    }
    if(u.pathname.endsWith('/inbound_receipts'))return Response.json([{inbound_number:'IN-1',qc_status:'待品檢'},{qc_status:'已通過'}]);
    return read(url,opts);
  };
  const d=await call(route,'manager');
  assert.deepEqual(d.outings,{expected:[],returned:0});
  const out=f.outingDb(),prior=Date.now()-2*86400000;
  const insert=out.prepare("INSERT INTO staff_outings VALUES(?,?,'SECRET',?,?, 'sales',NULL)");
  insert.run('A','SECRET1',prior,null);insert.run('B','SECRET2',prior,prior+60000);insert.run('C','SECRET3',prior,Date.now());
  out.prepare("INSERT INTO staff_outing_eta VALUES('A',?)").run(prior+3600000);
  const continued=await call(route,'purchase');
  assert.deepEqual(continued.outings,{expected:[prior+3600000],returned:1});
  assert.doesNotMatch(JSON.stringify(continued),/SECRET/);
  assert.equal(d.orders.ready,1);assert.equal(d.orders.shipped,1);assert.equal(d.orders.shipping.length,2);
  assert.equal(d.orders.checks.length,1);assert.equal(d.incoming.length,1);
  assert.equal(d.supply.length,2);assert.ok(d.supply[0].late&&d.supply[0].stage);
  assert.equal(d.supply[0].remaining,1);
  assert.equal(d.supply[0].back,'2027-02-02T04:00:00.000Z');
  assert.deepEqual(d.supply[0].links.map(a=>[a.number,a.quantity,a.atRisk]),[['QA-01',180,true],['QA-02',120,false]]);
  assert.ok(!JSON.stringify(d.supply).includes(b.id));
  for(const role of ['viewer','qc'])assert.equal((await call(route,role)).supply[0].links,undefined);
  ordersFailed=true;
  const failedOrders=await call(route,'warehouse');
  assert.equal(failedOrders.supply[0].links,null);
  ordersFailed=false;
  assert.deepEqual(d.announcements.map(x=>x.title),['置頂公告','可見']);
  assert.doesNotMatch(JSON.stringify(d),/SECRET/);
  assert.equal((await call(route,'qc')).orders.shipping,null);
  assert.equal((await call(route,'sales')).incoming[0].number,'');
  fail=true;
  const partial=await call(route,'viewer');
  assert.equal(partial.supply,null);assert.equal(partial.orders.shipped,1);
});
if(require.main===module)test('live screen is authenticated, strictly read only, SKU-linked and excludes staff content',async t=>{
  const f=await fixture();t.after(f.close);
  const {call,source,state}=f;
  state.issued=true;source.erpStatus='生產中';
  const route='/api/workstation/live',read=global.fetch;
  const second=id(),other=id();
  global.fetch=async(url,options={})=>{
    if(url.includes('databases/')&&url.endsWith('/query')){
      const row=await (await read('https://api.notion.com/v1/pages/'+source.id)).json();
      const sibling=structuredClone(row);
      sibling.id=second;sibling.properties['成品'].relation=[{id:other}];
      return Response.json({results:[row,sibling],has_more:false});
    }
    if(new URL(url).searchParams.get('notion_page_id')?.startsWith('in.'))
      return Response.json([{...f.parent,notion_page_id:source.productId},{notion_page_id:other,sku:'SECOND'}]);
    return read(url,options);
  };
  await call(route,'',null,401);
  await call(route,'invalid',null,403);
  await call(route,'vic',{},405);
  const first=await call(route,'viewer');
  assert.equal(first.orders.length,2);assert.equal(first.orders[0].batches.length,0);
  const unit=id();
  const act=(type,expectedVersion,extra={})=>call('/api/workstation/events?view=floor','production',{
    type,workUnitId:unit,orderId:source.id,requestId:id(),expectedVersion,quantityDelta:0,
    occurredAt:new Date().toISOString(),...extra});
  await act('start',0,{requestId:unit,productionLine:'line1',crewSize:3,workNote:'PRIVATE-NOTE'});
  await act('report',2,{quantityDelta:20});
  await act('pause',3,{pauseReason:'materials'});
  const stopped=(await call(route,'vic')).orders[0].batches[0];
  assert.equal(stopped.reason,'待料');
  assert.ok(Number.isFinite(Date.parse(stopped.pausedAt)));
  assert.equal(stopped.reworkLeft,0);
  await act('resume',4,{productionLine:'line2',crewSize:4});
  const before=f.db().prepare('SELECT COUNT(*) AS n FROM floor_events').get().n;
  const data=await call(route,'sales');
  assert.equal(data.orders[0].sku,source.sku);
  assert.equal(data.orders[0].quantity,20);
  assert.equal(data.orders[0].batches[0].line,'line2');
  assert.equal(data.orders[0].batches[0].pausedAt,null);
  assert.equal(data.orders[0].batches[0].crew,4);
  assert.equal(data.orders[1].sku,'SECOND');
  assert.equal(data.orders[1].quantity,null);
  assert.equal(f.db().prepare('SELECT COUNT(*) AS n FROM floor_events').get().n,before);
  assert.ok(!JSON.stringify(data).includes(source.id));
  assert.doesNotMatch(JSON.stringify(data),/PRIVATE-NOTE|actor|token|requestId|customer/i);
  state.refs=[{id:other}];
  const changed=await call(route,'manager');
  assert.equal(changed.orders[0].review,true);
  assert.deepEqual(changed.orders[0].batches,[]);
});
if(require.main===module){
  test('supervisor handoff advances only once after all batches of the same order, with fresh product proof',async t=>{
    const f=await fixture();t.after(f.close);
    const {state,source,call}=f;
    state.issued=true;source.erpStatus='生產中';
    const page='https://api.notion.com/v1/pages/'+source.id;
    const read=global.fetch,changes=[];
    global.fetch=async(url,options={})=>{
      if(new URL(url).searchParams.get('notion_page_id')==='in.('+source.productId+')')
        return Response.json([{...f.parent,notion_page_id:source.productId}]);
      if(url===page&&options.method==='PATCH'){
        const fields=JSON.parse(options.body).properties;
        assert.deepEqual(Object.keys(fields),['狀態']);
        source.erpStatus=fields['狀態'].select.name;
        changes.push(source.erpStatus);
        return read(page);
      }
      return read(url,options);
    };
    const path='/api/workstation/events?planning=1';
    for(const size of [30,70]){
      const workUnitId=id();
      const action=(type,expectedVersion,extra={})=>({type,expectedVersion,orderId:source.id,workUnitId,
        requestId:id(),quantityDelta:0,occurredAt:new Date().toISOString(),...extra});
      await call(path,'manager',action('dispatch',0,{requestId:workUnitId,batchQuantity:size}));
      await call(path,'manager',action('start',1,{productionLine:'line1',crewSize:2}));
      const done=await call(path,'manager',action('end_session',2,{quantityDelta:size,workNote:'QA'}));
      const batch=done.batches.find(b=>b.job.workUnitId===workUnitId);
      const handoff=action('handoff',3,{finishEventId:batch.finishEventId,reason:'QA'});
      if(size===70){
        state.refs=[{id:id()}];
        await call(path,'manager',handoff,409);
        assert.deepEqual(changes,[]);
        state.refs=[{id:source.productId}];
      }
      const result=await call(path,'manager',handoff);
      assert.equal(result.transferState,size===30?'partial':'sent');
      assert.equal((await call(path,'manager',handoff)).duplicate,true);
      assert.deepEqual(changes,size===30?[]:['待檢驗']);
    }
  });
}
if(require.main===module){
  test('one JPEG per question, original-order isolation and exact receipt retries, including pre-photo threads',async t=>{
    const f=await fixture();t.after(f.close);
    const {call,floor,source,state}=f;
    const d=await call(floor,'production');
    const thread=floor+'&feedback=all',inbox='/api/instructions?feedback=pending';
    const plain={op:id(),step:0,message:'待確認',material:d.product.id,version:0,fingerprint:d.product.fingerprint};
    await call(thread,'production',plain);
    assert.equal((await call(inbox)).rows[0].hasPhoto,0);
    // One pixel from a synthetic canvas.
    const photo='data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/2wBDAQMDAwQDBAgEBAgQCwkLEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBD/wAARCAABAAEDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAn/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AJVAA//Z';
    const msg={...plain,photo,op:id()};
    for(const bad of ['https://example.invalid/image','data:image/jpeg;base64,/9j/AAAA',photo+'A'.repeat(900000)]){
      await call(thread,'production',{...msg,photo:bad},400);
    }
    assert.equal((await call(inbox)).pending,1);
    const pair=await Promise.all([call(thread,'production',msg),call(thread,'production',msg)]);
    assert.deepEqual(pair.map(r=>r.saved),[2,2]);
    await call(thread,'production',{...msg,photo:undefined},409);
    await call(thread,'production',{...plain,photo},409);
    const list=await call(inbox,'manager');
    assert.equal(list.pending,2);
    assert.deepEqual(list.rows.map(m=>m.hasPhoto),[1,0]);
    assert.ok(!JSON.stringify(list).includes('base64'));
    assert.equal((await call(inbox+'&photo=2','manager')).image,photo);
    assert.equal((await call(thread+'&photo=2','production')).image,photo);
    await call(inbox+'&photo=2','production',null,403);
    await call(inbox+'&photo=2','warehouse',null,403);
    await call(inbox+'&photo=2','',null,401);
    await call(thread+'&photo=1','production',null,404);
    state.otherOrder=id();
    const other=thread.replace(source.id,state.otherOrder);
    assert.equal((await call(other,'production')).rows.length,0);
    await call(other+'&photo=2','production',null,404);
    await call(inbox,'manager',{id:2,op:id(),photo,message:'回覆'},400);
    await call(inbox,'manager',{id:2,op:id(),message:'回覆'});
    assert.equal((await call(thread+'&photo=2','production')).image,photo);
  });
  test('order comments are scoped, version checked, and retried without new guide versions or duplicate replies',async t=>{
    const f=await fixture();t.after(f.close);
    const {call,floor,path,command}=f;
    const inbox='/api/instructions?feedback=pending',thread=floor+'&feedback=all';
    await call(inbox,'warehouse',null,403);
    await call(inbox,'production',null,403);
    await call(thread,'',null,401);
    await call(thread,'ai',null,403);
    await call(path,'vic',await command('draft'));
    await call(path,'manager',await command('publish'));
    const d=await call(floor,'production');
    const msg={op:id(),step:1,message:'這張照片方向相反？',material:d.product.id,version:d.current.n,fingerprint:d.product.fingerprint};
    await call(thread,'production',{...msg,version:1},409);
    await call(thread,'production',{...msg,step:2},409);
    await call(thread,'production',{...msg,material:id()},409);
    await call(thread,'production',{...msg,message:' '},400);
    const pair=await Promise.all([call(thread,'production',msg),call(thread,'production',msg)]);
    assert.deepEqual(pair.map(r=>r.saved),[1,1]);
    await call(thread,'production',{...msg,message:'different'},409);
    const list=await call(inbox,'manager');
    assert.equal(list.pending,1);
    assert.equal(list.rows[0].number,f.source.number);
    assert.equal(list.rows[0].topic,'步驟 1 · 確認組件');
    assert.equal(list.rows[0].version,2);
    const answer={message:'請看圖面，已通知組長。',op:id(),id:1};
    await call(inbox,'production',answer,403);
    await call(thread,'production',answer,409);
    await call(inbox,'manager',answer);
    assert.equal((await call(inbox,'manager',answer)).duplicate,true);
    await call(inbox,'vic',{...answer,op:id()},409);
    assert.equal((await call(inbox)).pending,0);
    assert.equal((await call(thread,'production')).rows[0].answer,answer.message);
    assert.equal((await call()).version,2);
    f.line.quantity=0.01;
    assert.equal((await call(thread,'production',msg)).duplicate,true);
    await call(thread,'production',{...msg,op:id()},409);
    const held=await call(floor,'production');
    await call(thread,'production',{...msg,op:id(),step:0,version:0,fingerprint:held.product.fingerprint});
    assert.equal((await call(inbox)).pending,1);
  });
  test('real Worker and SQLite: read only exact material, draft invisible, lost reply and concurrent edits, BOM changes and withdrawal',async t=>{
    const f=await fixture();t.after(f.close);
    const {call,path,floor,command}=f;
    await call(path,'',null,401);
    await call(floor,'',null,401);
    const draft=await command('draft');
    const catalog='/api/instructions?catalog='+f.parent.id;
    await call(catalog,'warehouse',null,403);
    await call(catalog,'production',null,403);
    assert.equal((await call(catalog)).rows[0].state,'missing');
    await call(path,'production',draft,403);
    await call(path,'warehouse',draft,403);
    await call(path,'vic',{...draft,doc:{...f.doc,sample:true}},400);
    const pair=await Promise.all([call(path,'vic',draft),call(path,'vic',draft)]);
    assert.deepEqual(pair.map(x=>x.duplicate).sort(),[false,true]);
    await call(path,'vic',{...draft,op:id()},409);
    await call(path,'vic',{...draft,doc:{...f.doc,author:'other'}},409);
    assert.equal((await call(floor,'production')).current,null);
    assert.equal((await call(floor,'vic')).editable,false);
    const approve=await command('publish');
    await call(path,'manager',{...approve,confirmed:false},409);
    await call(path,'manager',approve);
    const page=await call(catalog,'manager');
    const [p]=page.rows;
    assert.deepEqual([p.id,p.state,p.stage,p.active,p.version],[f.parent.id,'active','active',2,2]);
    assert.equal(p.last.actor,'manager');assert.ok(p.last.at>0);
    assert.equal(p.meta.author,f.doc.author);
    assert.ok(!JSON.stringify(p).includes(f.doc.prepared));
    await call(path,'vic',await command('draft'));
    const [d3]=(await call(catalog)).rows;
    assert.deepEqual([d3.stage,d3.active,d3.version,d3.last.actor],['ready',2,3,'vic']);
    f.parent.sku='QA-FLT-NEW';
    const d=await call(floor,'production');
    assert.equal(d.product.sku,'QA-FLT-NEW');assert.equal(d.product.parts[0].qty,0.0085);
    assert.equal(d.current.n,2);assert.equal(d.history,undefined);
    assert.equal((await call(path+'&v=1','qc')).current.n,2);
    f.line.quantity=0.01;
    assert.equal((await call(catalog)).rows[0].state,'review');
    assert.equal((await call(catalog)).rows[0].active,null);
    assert.equal((await call(floor,'production')).current,null);
    await call(path,'vic',await command('publish'),409);
    await call(path,'vic',await command('withdraw'));
    assert.equal((await call(catalog)).rows[0].stage,'withdrawn');
    assert.equal((await call(path+'&v=2')).current.n,2);
    assert.equal((await call(floor,'production')).current,null);
  });
  test('catalog distinguishes incomplete drafts and checked fields without exposing draft content',async t=>{
    const f=await fixture();t.after(f.close);
    const read=async()=>(await f.call('/api/instructions?catalog='+f.parent.id)).rows[0];
    assert.equal((await read()).stage,'missing');
    await f.call(f.path,'manager',await f.command('draft',{doc:{...f.doc,checks:' ',steps:[{action:'Test',point:''}]}}));
    const p=await read();
    assert.equal(p.stage,'draft');
    assert.deepEqual(p.meta.gaps,['品檢條件','步驟 1 重點']);
    assert.deepEqual((await f.call(f.path)).gaps,p.meta.gaps);
    await f.call(f.path,'vic',await f.command('publish'),400);
    await f.call(f.path,'vic',await f.command('draft'));
    assert.equal((await read()).stage,'ready');
    assert.equal((await f.call(f.floor,'production')).current,null);
  });
  test('Drive sync binds by identity, protects prior references, excludes production drafts and preserves receipts',async t=>{
    const f=await fixture();t.after(f.close);
    const {parent,call,path,floor}=f,drive='/api/instructions?drive=1';
    const row={id:parent.id,sku:parent.sku,folder:id(),sections:Array.from({length:7},()=>id())};
    const batch={expected:0,rows:[row]};
    await call(drive,'manager',batch,403);await call(drive,'warehouse',null,403);
    assert.equal((await call(drive)).rows.length,0);
    assert.equal((await call(drive,'vic',batch)).updated,1);
    assert.equal((await call(drive,'vic',batch)).updated,0);
    assert.deepEqual((await call(path,'manager')).drive,row);
    assert.equal((await call(path,'qc')).drive,undefined);
    assert.equal((await call(floor,'production')).drive,undefined);
    await call(drive,'vic',{expected:1,rows:[{...row,folder:id()}]},409);
    await call(drive,'vic',{expected:1,rows:[{...row,folder:'javascript:bad'}]},409);
    parent.sku=row.sku='QA-RENAME';await call(drive,'vic',batch,409);
    batch.expected=1;await call(drive,'vic',batch);
    assert.deepEqual((await call()).drive,row);
    parent.material_type='半成品';await call(drive,'vic',batch,409);
    assert.equal((await call()).drive,undefined);
    assert.equal((await call()).version,0);
  });
  test('assembly manuals require a finished non-S parent with BOM and retain exact receipts and history',async t=>{
    const f=await fixture();t.after(f.close);
    const {parent,child,call,path,command}=f;
    child.material_type='半成品';
    const original=await call();
    assert.equal(original.product.canAuthor,true);
    assert.equal(original.product.parts[0].type,'半成品');
    const draft=await command('draft');
    await call(path,'manager',draft);
    for(const [sku,type] of [['S-QA','成品'],[' s-test','成品'],['QA','半成品'],['QA','零件'],['QA','外購品'],['QA','']]){
      parent.sku=sku;parent.material_type=type;
      const state=await call();
      assert.equal(state.product.canAuthor,false);
      assert.equal(state.current.n,1);
      assert.equal((await call(path,'manager',draft)).duplicate,true);
      await call(path,'manager',await command('draft'),409);
      await call(path,'vic',await command('publish'),409);
      assert.equal((await call()).version,1);
    }
  });
  test('ambiguous product or BOM, missing children and linked order fail closed',async t=>{
    const f=await fixture();t.after(f.close);
    const {call,floor,state,command}=f;
    state.headers=[];
    await call(f.path,'manager',await command('draft'),409);
    assert.equal((await call()).version,0);
    await call(f.path,'manager',await command('publish'),409);
    state.headers=[{id:id()},{id:id()}];await call(floor,'production',null,409);
    state.headers=[];state.materials.push(f.parent);await call(floor,'production',null,409);
    state.materials.pop();state.refs.push({id:id()});await call(floor,'production',null,409);
    state.refs.pop();f.db().prepare('INSERT INTO floor_order_links VALUES (?,?,?)').run(f.source.id,id(),'{}');
    await call(floor,'production',null,409);
  });
  test('started order never silently switches versions',async t=>{
    const f=await fixture();t.after(f.close);
    const {call,path,floor,command,source}=f;
    await call(path,'vic',await command('draft'));await call(path,'vic',await command('publish'));
    await call(floor,'production');
    const batch=id();
    f.db().prepare('INSERT INTO floor_batches VALUES (?,?,?,?)').run(batch,source.id,JSON.stringify({productId:source.productId}),Date.now());
    f.db().prepare('INSERT INTO floor_events VALUES (?,?,?)').run(batch,1,JSON.stringify({type:'start',receivedAt:new Date().toISOString()}));
    assert.equal((await call(floor,'production')).current.n,2);
    await new Promise(r=>setTimeout(r,10));
    await call(path,'vic',await command('draft'));await call(path,'vic',await command('publish'));
    const held=await call(floor,'production');assert.equal(held.current,null);assert.match(held.reason,/開工/);
  });
}
