const test=require('node:test'),assert=require('node:assert/strict');
const {DatabaseSync}=require('node:sqlite');
const site='https://ess.lematec-erp.pages.dev',erp='https://lematec-erp.pages.dev',api='https://green-wave-c22f.vic-e93.workers.dev/api/ess';
async function scenario(){
 const {employeeStorage,employeeRoute}=await import('../erp-employee-service.mjs');
 const {default:worker}=await import('../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js');
 const db=new DatabaseSync(':memory:'),store={
   sql:{exec(q,...args){const r=db.prepare(q).all(...args);return {toArray:()=>r};}},
   transactionSync(fn){db.exec('BEGIN');try{const res=fn();db.exec('COMMIT');return res;}catch(e){db.exec('ROLLBACK');throw e;}}
 };
 const roster=['甲','乙'].map(name=>({id:crypto.randomUUID(),properties:{員工姓名:{title:[{plain_text:name}]}}}));
 const docs=[],options={lose:false},prev=global.fetch;
 global.fetch=async(url,opt)=>{
   if(url==='https://api.notion.com/v1/pages'&&opt.method==='POST'){
     const {properties,parent}=JSON.parse(opt.body);
     assert.equal(parent.database_id,'qa-leaves');
     const id=crypto.randomUUID();
     properties.申請人姓名.title[0].plain_text=properties.申請人姓名.title[0].text.content;
     docs.push({id,properties});
     if(options.lose)throw Error('response lost');
     return Response.json({id});
   }
   const d=docs.find(d=>url==='https://api.notion.com/v1/pages/'+d.id);
   if(d)return Response.json(d);
   throw Error('unexpected upstream');
 };
 const env={PRODUCTION_SCHEDULE_GUARD:{idFromName:n=>n,get:()=>({fetch:(url,init)=>employeeStorage(new Request(url,init),store,{leave:'qa-leaves',leaveStats:'qa-roster'},'synthetic',async()=>roster)})}};
 const handle=req=>req.url.endsWith('/admin')?employeeRoute(req,env,'qa-roster',async()=>req.headers.get('X-WI-Session')==='qa-proof'):worker.fetch(req,env);
 const call=async(body,device='',admin=false,proof='qa-proof')=>{
  const r=await handle(new Request(api+(admin?'/admin':''),{method:'POST',headers:{Origin:admin?erp:site,'Content-Type':'application/json',Authorization:'Bearer '+device,'X-WI-Session':proof,'X-ERP-Role':'vic'},body:JSON.stringify(body)}));
  return {status:r.status,...await r.json()};
 };
 return {roster,docs,options,handle,call,env,close:()=>{global.fetch=prev;db.close();}};
}
module.exports=scenario;
if(require.main===module)test('ESS isolates employees, verifies admin, single use activation, time ranges, retry and revocation',async t=>{
 const {roster,docs,options,call,env,close}=await scenario();t.after(close);
 const devices=[];
 assert.equal((await call({action:'roster'},'',true,'bad')).status,403);
 assert.equal((await call({action:'issue',staff:roster[0].id})).status,403);
 for(const p of roster){
   const {code}=await call({action:'issue',staff:p.id},'',true);assert.ok(code);
   const responses=await Promise.all([1,2].map(()=>call({action:'activate',code})));
   assert.deepEqual(responses.map(r=>r.status).sort(),[200,401]);
   devices.push(responses.find(r=>r.device).device);
 }
 const [a,b]=devices,id=crypto.randomUUID();
 const {employeeUsageAuthorized}=await import('../erp-employee-service.mjs');
 const authorized=(token,origin=site)=>employeeUsageAuthorized(new Request(api,{headers:{Origin:origin,Authorization:'Bearer '+token}}),env,'qa-roster');
 assert.equal(await authorized(a),true);
 assert.equal(await authorized(a,erp),false);
 assert.equal(await authorized('not-a-device'),false);
 assert.equal((await call({action:'start',id,destination:'工廠',employee:'乙'},a)).record.employee,'甲');
 assert.equal((await call({action:'return',id},b)).status,404);
 assert.equal((await call({action:'home'},b)).active,null);
 assert.equal((await call({action:'return',id},a)).status,200);
 const form={action:'leave',day:'2026-12-28',id:crypto.randomUUID(),type:'事假',mode:'time',from:'11:30',to:'13:30',employee:'乙'};
 assert.equal((await call({...form,from:'12:30',to:'13:00'},a)).status,400);
 await Promise.all([1,2].map(()=>call(form,a)));
 assert.equal(docs.length,1);
 assert.equal(docs[0].properties.請假時數.number,1);
 assert.equal(docs[0].properties.申請人姓名.title[0].plain_text,'甲');
 assert.equal((await call({action:'home'},b)).leaves.length,0);
 docs[0].properties.審核狀態.select.name='審核通過';
 assert.equal((await call({action:'home'},a)).leaves[0].status,'審核通過');
 options.lose=true;
 assert.equal((await call({...form,mode:'day',id:crypto.randomUUID()},a)).status,503);
 assert.equal((await call({...form,mode:'day',id:crypto.randomUUID()},a)).status,409);
 assert.equal(docs.length,2);assert.equal(docs[1].properties.請假時數.number,8);
 await call({action:'revoke',staff:roster[0].id},'',true);
 assert.equal((await call({action:'home'},a)).status,401);
 assert.equal(await authorized(a),false);
});
