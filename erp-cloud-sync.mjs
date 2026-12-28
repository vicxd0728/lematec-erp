// Shared mirror DO. Only queue metadata, Notion mirrors and the stock log link can change.
import {mirrorOne} from './erp-mirror-cron.mjs';
const minute=60000, period=5*minute, last='center:last';
const jobs='/rest/v1/erp_mirror_jobs?', logs='/rest/v1/erp_stock_logs?';
const database={
  inventory:'43d801b4a7874101bd12d8b8199385c7',bom:'6b67dc8dbafb49e89c39bf66046a99fe',
  pick_lists:'55552dd1eb314d68812763cc062a93f8',pick_items:'267f16cfe88a41ed8049d39d618a1275',
  inbound_receipts:'cff100a4ddcd4bdab8d757d44c4b3ce4'
};
const iso=t=>new Date(t).toISOString(), enc=encodeURIComponent;
const key=id=>String(id||'').replaceAll('-','').toLowerCase();
const sku=x=>String(x||'').trim().toUpperCase();
const manual=reason=>{throw Object.assign(Error(reason),{review:true})};
function uuid(id){
  if(!/^(?:[\da-f]{32}|[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/i.test(id))manual('BAD_ID');
  return key(id).replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/,'$1-$2-$3-$4-$5');
}
const byPage=id=>'notion_page_id=in.('+uuid(id)+','+key(id)+')';
const plain=x=>(x||[]).map(v=>v.plain_text).join('');
function one(rows){if(rows.length!==1)manual('SOURCE_NOT_UNIQUE');return rows[0]}
function safeDB(db,signal){
  return async (path,options={})=>{
    if(options.method && options.method!=='GET'){
      const fields=Object.keys(JSON.parse(options.body));
      if(options.method!=='PATCH'||!(
        (path.startsWith(jobs+'organization_id=eq.')&&path.includes('&id=eq.')&&path.includes('&updated_at=eq.')&&
         fields.every(f=>['status','last_error','completed_at','next_retry_at','attempt_count','updated_at'].includes(f)))||
        (path.startsWith(logs+'id=eq.')&&fields.join()==='notion_page_id')))manual('WRITE_DENIED');
    }
    const rows=await db(path,{...options,signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),redirect:'manual'});
    if(!Array.isArray(rows))throw Error('DATABASE');
    return rows;
  };
}
function notionClient(token,signal){
  let next=0;
  return async(path,body,method='POST')=>{
    if(!token)throw Error('NOTION_CONFIG');
    if(Date.now()<next)await new Promise(r=>setTimeout(r,next-Date.now()));
    next=Date.now()+400;
    const res=await fetch('https://api.notion.com/v1/'+path,{method,redirect:'manual',
      headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Notion-Version':'2022-06-28'},
      body:body?JSON.stringify(body):undefined,signal:AbortSignal.any([signal,AbortSignal.timeout(12000)])});
    if(!res.ok){
      const error=Error('NOTION_'+res.status);
      if(res.status===429)error.delay=Number(res.headers.get('Retry-After'))*1000;
      throw error;
    }
    return res.json();
  };
}
const reason=e=>e?.review?e.message:/^(NOTION_\d{3}|INCOMPLETE_QUERY|MIRROR_AMBIGUOUS|MIRROR_CONFLICT|UNCERTAIN_WRITE|LINK_CLAIMED)$/.test(e?.message)?e.message:'SERVICE_UNAVAILABLE';
const rest=(table,org,q,fields)=>'/rest/v1/'+table+'?organization_id=eq.'+org+'&'+q+'&select='+fields+'&limit=2';
function source(db,org){
  return async(table,q,fields)=>one(await db(rest(table,org,q,fields)));
}
function matchPage(page,id,parent){
  if(!page||page.archived||page.in_trash||key(page.id)!==key(id)||!parent||key(page.parent?.database_id)!==parent)manual('PAGE_CONFLICT');
  return page.properties;
}
async function inventory(task,get,warehouse){
  const m=await get('materials',byPage(task.page_id)+'&archived_at=is.null','id,sku,notion_page_id');
  if(!sku(m.sku)||sku(task.sku)!==sku(m.sku))manual('SKU_CONFLICT');
  const row=await get('inventory_balances','material_id=eq.'+uuid(m.id)+'&warehouse_id=eq.'+warehouse,'quantity,updated_at');
  if(row.quantity==null||!Number.isFinite(+row.quantity))manual('NO_QUANTITY');
  // The queued quantity may predate another transaction. Never replay it.
  return {id:m.notion_page_id,parent:database.inventory,sku:sku(m.sku),stamp:row.updated_at,
    values:{'目前庫存':{number:+row.quantity}}};
}
async function workflow(task,get,parent){
  const table=['pick_lists','pick_items','inbound_receipts'].find(k=>database[k]===parent);
  if(!table||task.action!=='update')manual('WORKFLOW_REVIEW');
  const fields=table==='inbound_receipts'?{'入庫狀態':'stock_status','品管狀態':'qc_status','備註':'notes'}:{'狀態':'status'};
  const row=await get(table,byPage(task.page_id)+(table==='pick_items'?'':'&archived_at=is.null'),
      Object.values(fields).join(',')+',updated_at');
  const values={};
  for(const [k,v] of Object.entries(task.properties||{})){
    if(!Object.hasOwn(fields,k))manual('WORKFLOW_FIELD');
    const expected=row[fields[k]];
    if(k==='備註'){
      if(plain((v.rich_text||[]).map(x=>({plain_text:x.text?.content})))!==(expected||''))manual('MANUAL_TEXT');
      values[k]={verifyOnly:expected||''};
    }else{
      if(!expected||expected!==v.select?.name)manual('STATUS_CONFLICT');
      values[k]={select:{name:expected}};
    }
  }
  if(!Object.keys(values).length)manual('EMPTY_UPDATE');
  return {id:task.page_id,parent,stamp:row.updated_at,values};
}
async function bom(item,get){
  const material=async name=>{
    const code=sku(name);
    if(!code||code.length>150)manual('SKU_CONFLICT');
    const m=await get('materials','archived_at=is.null&sku=ilike.'+enc(code.replace(/[\\%_*]/g,x=>'\\'+x)),'id,sku,notion_page_id');
    if(sku(m.sku)!==code)manual('SKU_CONFLICT');
    return m;
  };
  const p=await material(item.parent_sku),c=await material(item.child_sku);
  const h=await get('bom_headers','parent_material_id=eq.'+uuid(p.id)+'&status=eq.'+enc('啟用')+'&archived_at=is.null','id');
  const b=await get('bom_items','bom_header_id=eq.'+uuid(h.id)+'&component_material_id=eq.'+uuid(c.id),'notion_page_id,quantity,updated_at');
  if(!(b.quantity>0)||!Number.isFinite(+b.quantity)||+b.quantity!==+item.quantity)manual('BOM_CONFLICT');
  return {id:uuid(b.notion_page_id),parent:database.bom,stamp:b.updated_at,
    pairs:{'母件':uuid(p.notion_page_id),'子件':uuid(c.notion_page_id)},values:{'每台用量':{number:+b.quantity}}};
}
function difference(page,plan){
  const props=matchPage(page,plan.id,plan.parent), patch={};
  if(plan.sku&&sku(plain(props['料件編號']?.rich_text))!==plan.sku)manual('SKU_CONFLICT');
  for(const [k,id] of Object.entries(plan.pairs||{})){
    const rel=props[k];
    if(rel?.has_more||rel?.relation?.length!==1||key(rel.relation[0].id)!==key(id))manual('BOM_RELATION');
  }
  for(const [k,v] of Object.entries(plan.values)){
    if(!props[k]||!Object.hasOwn(props[k],v.select?'select':v.verifyOnly!=null?'rich_text':'number'))manual('PAGE_SCHEMA');
    if(v.verifyOnly!=null){if(plain(props[k].rich_text)!==v.verifyOnly)manual('MANUAL_TEXT');continue}
    if(v.select?props[k].select?.name!==v.select.name:props[k].number!==v.number)patch[k]=v;
  }
  return Object.keys(patch).length?patch:null;
}
async function syncPage(makePlan,notion,current,initial){
  const plan=await makePlan(),path='pages/'+uuid(plan.id);
  const page=initial||await notion(path,null,'GET');
  const patch=difference(page,plan);
  const verify=async()=>{
    if(JSON.stringify(plan)!==JSON.stringify(await makePlan()))throw Error('SOURCE_CHANGED');
    if(!await current())throw Error('REPLACED');
  };
  await verify();
  if(!patch)return;
  await notion(path,{properties:patch},'PATCH');
  if(difference(await notion(path,null,'GET'),plan))throw Error('READBACK');
  await verify();
}

// Avoid reconstructing human replies or acknowledgements. A synced receipt can be
// closed after readback, everything else stays available for the original editor.
async function verifyNote(task,get,notion){
  if(task.action!=='upsert')manual('NOTE_REVIEW');
  const n=await get('erp_notes_shadow',byPage(task.noteKey)+'&archived_at=is.null',
    'actual_notion_page_id,notion_sync_status,notion_synced_at,title,body,status,updated_at');
  if(n.notion_sync_status!=='synced'||!(Date.parse(n.notion_synced_at)>=Date.parse(task.created_at)))manual('NOTE_REVIEW');
  const id=uuid(n.actual_notion_page_id);
  const p=await notion('pages/'+id,null,'GET');
  if(key(p.id)!==key(id)||p.archived||p.in_trash||plain(p.properties?.['標題']?.title)!==n.title||
     plain(p.properties?.['內容']?.rich_text)!==(n.body||'')||p.properties?.['狀態']?.select?.name!==n.status)manual('NOTE_REVIEW');
}
async function processJob(j,x,current){
  const {get,notion,warehouse}=x, t=j.payload?.task||j.payload;
  if(!t||!j.dedupe_key.startsWith(j.module+':'))manual('BAD_JOB');
  if(j.module==='notes_notion'){
    if(x.protectedNote(j)||j.action!=='upsert'||j.dedupe_key!=='notes_notion:'+t.noteKey)manual('NOTE_REVIEW');
    return verifyNote(t,get,notion);
  }
  if(j.module==='bom_notion'){
    if(j.action!=='sync'||j.dedupe_key!=='bom_notion:'+t.id||!Array.isArray(t.rows)||!t.rows.length||t.rows.length>6)manual('BOM_REVIEW');
    for(const item of t.rows)await syncPage(()=>bom(item,get),notion,current);
    return;
  }
  const id=uuid(t.page_id);
  if(key(j.entity_id)!==key(id)||key(j.dedupe_key.split(':').at(-1))!==key(id))manual('BAD_JOB');
  if(j.module==='inventory_notion'&&['retry','sync'].includes(j.action))
    return syncPage(()=>inventory(t,get,warehouse),notion,current);
  if(j.module==='workflow_notion'&&['retry','update'].includes(j.action)){
    const page=await notion('pages/'+id,null,'GET');
    return syncPage(()=>workflow(t,get,key(page.parent?.database_id)),notion,current,page);
  }
  manual('REVIEW');
}
const modules='module=in.(inventory_notion,workflow_notion,bom_notion,notes_notion)';
const waiting='status=in.(pending,retrying)';
const guard=(base,j)=>base+'&id=eq.'+uuid(j.id)+'&updated_at=eq.'+enc(j.updated_at)+'&status=eq.'+j.status+'&attempt_count=eq.'+j.attempt_count;
async function queue(x,summary){
  const {db,org,clock}=x, base=jobs+'organization_id=eq.'+org, now=clock(), c=summary.counts;
  const patch=async(j,data)=>{
    const rows=await db(guard(base,j)+'&select=id,updated_at,status,attempt_count',
      {method:'PATCH',headers:{Prefer:'return=representation'},body:JSON.stringify({...data,updated_at:iso(clock())})});
    if(!rows.length)return null;
    const row=one(rows);
    if(row.id!==j.id||row.status!==data.status||!row.updated_at)throw Error('BAD_RECEIPT');
    return row;
  };
  const blocked=await db(base+'&status=neq.completed&or=(status.eq.failed,attempt_count.gte.5,module.not.in.(inventory_notion,workflow_notion,bom_notion,notes_notion))&select=id&limit=1');
  c.blocked=blocked.length>0;
  const rows=await db(base+'&'+modules+'&'+waiting+'&attempt_count=lt.5&or=(next_retry_at.is.null,next_retry_at.lte.'+iso(now)+')&updated_at=lte.'+iso(now-90000)+'&order=updated_at.asc,id.asc&select=*&limit=5');
  c.more=rows.length>4;
  for(const j of rows.slice(0,4)){
    if(clock()-now>42000){c.more=true;break}
    if(j.organization_id!==org||!['pending','retrying'].includes(j.status)||j.attempt_count>=5||Date.parse(j.next_retry_at)>now)continue;
    const claim=await patch(j,{status:'retrying',next_retry_at:iso(clock()+3*minute)});
    if(!claim){c.replaced++;continue}
    const current=async()=>(await db(guard(base,claim)+'&select=id')).length===1;
    let update,kind;
    try{
      await processJob(j,x,current);
      update={status:'completed',completed_at:iso(clock()),next_retry_at:null,last_error:null};
      kind='completed';
    }catch(e){
      const attempts=j.attempt_count+1;
      const stop=e.review||attempts>=5;
      const wait=Math.max(period*2**j.attempt_count,Math.min(e.delay||0,86400000));
      summary.reason=reason(e);
      update={status:stop?'failed':'retrying',attempt_count:attempts,last_error:'cloud:'+summary.reason,
        next_retry_at:stop?null:iso(clock()+wait-1000)};
      kind=stop?'review':'retry';
    }
    c[await patch(claim,update)?kind:'replaced']++;
    if(summary.reason==='NOTION_429')break;
  }
  const delayed=await db(base+'&'+waiting+'&attempt_count=gt.0&select=id&limit=1');
  c.waiting=delayed.length>0;
}
// Reuse the exact same DO intent and trace as the six-hour repair. Never synthesize transactions.
async function details(s,x,row){
  const now=x.clock(), c=row.counts;
  if(await s.get('running')||now%(360*minute)>=14*minute&&now%(360*minute)<18*minute||
      now-row.started>48000||row.reason==='NOTION_429'){c.deferred=true;return}
  const cursor=await s.get('center:cursor')||0;
  const path=logs+'select=id,client_trace_id,material_code,ref_no,source&or=(notion_page_id.is.null,notion_page_id.eq.)&source=in.(erp_frontend,inventory_reconcile)&change_date=gte.'+iso(now-30*86400000).slice(0,10)+'&created_at=lte.'+iso(now-period);
  const scan=after=>x.db(path+'&id=gt.'+after+'&order=id.asc&limit=12');
  let pending=await scan(cursor);
  if(!pending.length&&cursor)pending=await scan(0);
  let budget=2;
  for(const item of pending){
    if(!budget||x.clock()-row.started>58000){c.more=true;break}
    await s.put('center:cursor',item.id);
    if(x.isTest(item))continue;
    const k='center:log:'+item.id,prior=await s.get(k);
    if(prior?.attempts>=5||!item.client_trace_id){c.review++;row.reason??=prior?.reason;continue}
    if(prior?.next>now){c.waiting=true;row.reason??=prior.reason;continue}
    try{
      budget--;
      const trace=await x.db(logs+'client_trace_id=eq.'+enc(item.client_trace_id)+'&select=id&limit=2');
      if(one(trace).id!==item.id)manual('TRACE_CONFLICT');
      await mirrorOne(item.id,x,s);
      await s.delete(k);
      c.linked++;
    }catch(e){
      const attempts=e.review||['MIRROR_AMBIGUOUS','MIRROR_CONFLICT','LINK_CLAIMED'].includes(reason(e))?5:(prior?.attempts||0)+1;
      await s.put(k,{attempts,next:now+period*2**(attempts-1),reason:reason(e)});
      c[attempts>=5?'review':'retry']++;
      row.reason=reason(e);
      if(row.reason==='NOTION_429')break;
    }
  }
  if(!pending.length&&cursor)await s.delete('center:cursor');
}
// A later complete backlog check can close a single pagination incident. Keep
// the original review receipt intact. Never infer recovery from a sweep batch.
export async function verifyBacklog(storage,x,row){
  if(row.state!=='success'||row.counts.more||row.counts.deferred)return;
  const [r]=[...(await storage.list({prefix:'receipt:',reverse:true,limit:1})).values()];
  if(r?.job!=='mirror'||r.state!=='review'||r.reason!=='INCOMPLETE_QUERY'||
    !Number.isSafeInteger(r.ended)||r.ended>row.started||r.slot<row.started-6*3600000)return;
  const c=r.counts;
  if(c?.review!==1||c.overflow!==false||c.created+c.linked+c.already+1!==c.pending)return;
  const marker='rechecked:'+r.slot;
  if(await storage.get(marker))return;
  const since=iso(r.slot-30*86400000).slice(0,10);
  const left=await x.db(logs+'select=id&or=(notion_page_id.is.null,notion_page_id.eq.)&source=in.(erp_frontend,inventory_reconcile)&change_date=gte.'+since+'&limit=1');
  if(!left.length)await storage.put(marker,{ended:r.ended,at:x.clock()});
}
export async function sweep(storage,time,deps){
  const clock=deps.clock||Date.now, now=clock(), slot=Math.floor(time/minute)*minute;
  if(!Number.isSafeInteger(slot)||slot%period||slot>now+minute||now-slot>=period)return {ignored:true};
  const row=await storage.transaction(async tx=>{
    const prev=await tx.get(last);
    if(prev&&(prev.slot>=slot||prev.state==='running'&&now-prev.started<120000))return null;
    const value={slot,started:now,state:'running',since:prev?.since||null,
      counts:{completed:0,linked:0,replaced:0,retry:0,review:0}};
    await tx.put(last,value);
    return value;
  });
  if(!row)return {duplicate:true};
  try{
    const signal=AbortSignal.timeout(90000), ctx=await deps.context(),org=uuid(ctx.organization.id);
    const db=safeDB(deps.db,signal);
    const x={...deps,org,warehouse:uuid(ctx.warehouse.id),clock,db,get:source(db,org),notion:deps.notion||notionClient(deps.token,signal)};
    await queue(x,row);
    if(!signal.aborted)await details(storage,x,row);
    const c=row.counts;
    row.state=c.review||c.blocked?'review':c.retry||c.waiting?'retry':'success';
    await verifyBacklog(storage,x,row);
  }catch(e){row.state='failed';row.reason=reason(e)}
  row.ended=clock();
  row.since=row.state==='success'?null:row.since||slot;
  await storage.transaction(async tx=>{
    if((await tx.get(last))?.slot!==slot)return;
    await tx.put(last,row);
    await tx.put('sweep:'+slot,row);
    const old=await tx.list({prefix:'sweep:',reverse:true,limit:36});
    for(const k of [...old.keys()].slice(24))await tx.delete(k);
  });
  return row;
}
export async function centerStatus(storage,env,now,history=false){
  const row=await storage.get(last);
  const start=Date.parse(env.ERP_SYNC_START||'');
  const stale=now-(row?.slot??start)>12*minute;
  const timeout=row?.state==='running'&&now-row.started>2*minute;
  const since=row?.since||(stale||timeout?row?.slot||start:null);
  const state=stale?'missing':timeout?'timeout':row?.state||'waiting';
  // Use the existing private mirror alarm vocabulary. One fingerprint until recovered.
  const incident=since?'mirror-'+since+'-review':null;
  return {version:'V.599',intervalMinutes:5,state,incident,current:row||null,next:Math.floor(now/period)*period+period,
    ...(history?{history:[...(await storage.list({prefix:'sweep:',reverse:true,limit:24})).values()]}:{})};
}
