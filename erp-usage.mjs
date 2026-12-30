// Usage is independent of business transactions. Never persist a free-form value.
const pages=new Set('dashboard ops announce notes videos orders corders picking inventory bom purchaseLedger inbound qc orderQc sample qcHistory qcReport analytics usage customers leave stocklog health permissions schedule supply legacy productionQueue workstation managerWork wi mes mesApp floor manager live ess'.split(' '));
const tasks=new Set('orderSearch orderCreate orderShip orderDetail pickCreate pickState orderStock inboundCreate inboundAction supplyWrite bomWrite floorWrite mesWrite managerWrite essWrite'.split(' '));
const roles=new Set('vic manager production purchase sales warehouse qc viewer ess'.split(' '));
const counters='active_ms visits clicks attempts successes retries rejected unknown wait_ms slow exits'.split(' ');
const dimensions=['day','feature','task'];
const only=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).length===keys.length&&keys.every(k=>Object.hasOwn(obj,k));
const date=t=>new Date(t+28800000).toISOString().slice(0,10);
const validDay=(s,now,days)=>typeof s==='string'&&/^\d{4}-\d\d-\d\d$/.test(s)&&s>=date(now-days*86400000)&&s<=date(now)&&Number.isFinite(Date.parse(s))&&date(Date.parse(s))===s;
export function validBatch(b,now,employee){
  if(!only(b,['id','device','version','rows'])||typeof b.id!=='string'||!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(b.id)||
    !['desktop','tablet','phone'].includes(b.device)||!Number.isSafeInteger(b.version)||b.version<616||b.version>99999||
    !Array.isArray(b.rows)||!b.rows.length||b.rows.length>48)return false;
  return b.rows.every(r=>only(r,[...dimensions,...counters])&&pages.has(r.feature)&&employee===(r.feature==='ess')&&
    (!employee||['','essWrite'].includes(r.task))&&(r.task===''||tasks.has(r.task))&&validDay(r.day,now,1)&&
    counters.every(k=>Number.isSafeInteger(r[k])&&r[k]>=0&&r[k]<=(k.endsWith('_ms')?86400000:10000))&&
    (r.task?!r.active_ms&&!r.visits:!r.attempts&&!r.wait_ms)&&r.successes+r.retries+r.rejected+r.unknown===r.attempts&&r.slow<=r.attempts);
}
export async function usageRoute(request,cors,io,now=Date.now()){
  const path=new URL(request.url).pathname;
  const report=path==='/api/usage/report',employee=path==='/api/usage/employee';
  const role=employee?'ess':request.headers.get('X-ERP-Role');
  const reply=(body,status=200)=>Response.json(body,{status,headers:{...cors,'Cache-Control':'no-store'}});
  try{
    if(!roles.has(role)||(!employee&&role==='ess')||(report&&role!=='vic'))return reply({error:'無查閱權限'},403);
    if(request.method!=='POST'||!/^application\/json\b/i.test(request.headers.get('Content-Type')||'')||Number(request.headers.get('Content-Length'))>24000)return reply({},400);
    const raw=await request.text();
    if(raw.length>24000)return reply({},400);
    let body;
    try{body=JSON.parse(raw);}catch{return reply({},400);}
    if(report?(!only(body,['from','to'])||!validDay(body.from,now,89)||!validDay(body.to,now,89)||body.from>body.to):!validBatch(body,now,employee))return reply({},400);
    if(!await io.authorized(employee))return reply({},401);
    const org=await io.organization();
    if(report){
      if(!await io.vic(org))return reply({error:'請重新驗證 Vic 身分'},403);
      const rows=await io.all('/rest/v1/erp_usage_daily?organization_id=eq.'+encodeURIComponent(org)+'&day=gte.'+body.from+'&day=lte.'+body.to+
        '&select=day,role,device,version,feature,task,'+counters.join(',')+'&order=day,role,device,version,feature,task');
      return reply({rows});
    }
    const accepted=await io.record({p_org:org,p_id:body.id,p_role:role,p_device:body.device,p_version:body.version,p_rows:body.rows});
    return reply({ok:true,duplicate:accepted===false});
  }catch{return reply({error:'統計暫時無法讀取'},503);}
}
