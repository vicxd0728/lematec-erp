// The only writes here are human-readable stock details, their mirror link and Notion pages.
const database='0aa78528a5bb4a0d8005c0c1e0aaf8a3';
const endpoint='/rest/v1/erp_stock_logs';
const unlinked='or=(notion_page_id.is.null,notion_page_id.eq.)';
const text=x=>String(x??'').trim();
const lower=x=>text(x).replaceAll('-','').toLowerCase();
const noteOf=p=>(p.properties?.['備註']?.rich_text||[]).map(x=>x.plain_text).join('');
function matches(page,r){
 const p=page.properties;
 const str=k=>text((p[k]?.rich_text||[]).map(x=>x.plain_text).join(''));
 const eq=(k,n)=>p[k]?.number!=null&&Math.abs(p[k].number-n)<1e-6;
 const title=text((p['異動項目']?.title||[]).map(x=>x.plain_text).join(''));
 return p['異動日期']?.date?.start===r.change_date&&(!r.material_code||str('料件編號')===text(r.material_code))&&
   (!r.ref_no||str('關聯單號')===text(r.ref_no))&&(!r.operator_role||str('操作人員')===text(r.operator_role))&&
   (!r.change_type||p['異動類型']?.select?.name===r.change_type)&&eq('異動數量',Math.abs(r.quantity))&&
   eq('異動前庫存',r.before_stock)&&eq('異動後庫存',r.after_stock)&&
   (!r.item_title||title===text(r.item_title).slice(0,180)||(r.material_name&&title.includes(r.material_name)));
}
function props(r,trace){
 const rich=v=>({rich_text:[{text:{content:text(v).slice(0,180)}}]});
 return {'異動項目':{title:[{text:{content:(r.item_title||[r.change_date,r.change_type,r.material_name].join(' ')).slice(0,180)}}]},
   '料件名稱':rich(r.material_name),'料件編號':rich(r.material_code),'異動類型':{select:{name:r.change_type||'手動調整'}},
   '異動數量':{number:Math.abs(r.quantity)},'異動前庫存':{number:Number(r.before_stock)},'異動後庫存':{number:Number(r.after_stock)},
   '異動日期':{date:{start:r.change_date}},'關聯單號':rich(r.ref_no),'操作人員':rich(r.operator_role),
   '備註':{rich_text:[{text:{content:text(r.note).slice(0,1750)+'\n'+trace}}]}};
}
export function notionCall(token){
 return async (path,body)=>{
  const response=await fetch('https://api.notion.com/v1/'+path,{method:'POST',signal:AbortSignal.timeout(18000),
    headers:{Authorization:'Bearer '+token,'Content-Type':'application/json','Notion-Version':'2022-06-28'},body:JSON.stringify(body)});
  if(!response.ok)throw Error('NOTION_'+response.status);
  return response.json();
 };
}
export async function prepareMirror({plan,db,isTest}){
 const first=await plan();
 if(first.missing.length>100)throw Error('DETAIL_LIMIT');
 if(first.missing.length){
  const data=first.missing.map(({transaction_id,...rest})=>rest);
  await db(endpoint,{method:'POST',body:JSON.stringify(data)});
  if((await plan()).missing.length)throw Error('DETAIL_READBACK');
 }
 const since=new Date(Date.now()-30*86400000).toISOString().slice(0,10);
 const rows=await db(endpoint+'?select=id,client_trace_id,material_code,ref_no,source&'+unlinked+'&source=in.(erp_frontend,inventory_reconcile)&change_date=gte.'+since+'&order=id.asc&limit=301');
 const ids=rows.filter(r=>!isTest(r)).map(r=>r.id);
 return {ids:ids.slice(0,100),counts:{checked:first.checked,details:first.missing.length,pending:ids.length,created:0,linked:0,already:0,review:0,overflow:ids.length>100||rows.length>300}};
}
// Never infer absence from one page. Any partial result must stop before a write.
async function scanPages(notion,and,visit){
 const cursors=new Set(),seen=new Set();
 let cursor;
 for(let i=0;i<32;i++){
  const q={page_size:100,filter:{and}};
  if(cursor)q.start_cursor=cursor;
  const data=await notion('databases/'+database+'/query',q);
  if(!Array.isArray(data?.results)||typeof data.has_more!=='boolean')throw Error('INCOMPLETE_QUERY');
  for(const p of data.results){
   const id=lower(p?.id);
   if(!/^[a-f0-9]{32}$/.test(id)||seen.has(id)||!p.properties)throw Error('INCOMPLETE_QUERY');
   seen.add(id);
   visit(p);
  }
  if(!data.has_more){
   if(data.next_cursor!=null)throw Error('INCOMPLETE_QUERY');
   return;
  }
  cursor=data.next_cursor;
  if(typeof cursor!=='string'||!cursor.trim()||cursors.has(cursor))throw Error('INCOMPLETE_QUERY');
  cursors.add(cursor);
 }
 throw Error('INCOMPLETE_QUERY');
}
export async function mirrorOne(id,{db,notion,isTest},storage){
 if(!Number.isSafeInteger(id)||id<=0)throw Error('INVALID_LOG');
 const [r]=await db(endpoint+'?id=eq.'+id+'&select=*');
 if(!r||r.id!==id||isTest(r)||!['erp_frontend','inventory_reconcile'].includes(r.source))throw Error('LOG_CHANGED');
 const key='intent:'+id;
 if(r.notion_page_id){await storage.delete(key);return 'already'}
 const tag='Supabase trace: '+(text(r.client_trace_id)||'erp-log-'+id);
 if(tag.length>220||/[\n\r]/.test(tag))throw Error('BAD_TRACE');
 const date={property:'異動日期',date:{equals:r.change_date}};
 const and=[date], exact=[],same=[];
 const hasTag=p=>noteOf(p).split(/\r?\n/).some(line=>line.trim()===tag);
 if(r.material_code)and.push({property:'料件編號',rich_text:{equals:r.material_code}});
 else if(r.ref_no)and.push({property:'關聯單號',rich_text:{equals:r.ref_no}});
 await scanPages(notion,and,p=>{
  if(hasTag(p))exact.push(p);
  if(matches(p,r))same.push(p);
 });
 // A reference may have been edited on an already written page. Keep the old
 // day-wide trace conflict check even when the primary lookup is narrower.
 if(!r.material_code&&r.ref_no){
  const tagged=[];
  await scanPages(notion,[date,{property:'備註',rich_text:{contains:tag}}],p=>{
   if(hasTag(p))tagged.push(p);
  });
  if(tagged.length!==exact.length||tagged.some(p=>!matches(p,r)||!exact.some(x=>lower(x.id)===lower(p.id))))throw Error('MIRROR_CONFLICT');
 }
 const prior=await storage.get(key);
 if(exact.length>1||exact.some(p=>!matches(p,r)))throw Error('MIRROR_CONFLICT');
 if(prior&&!exact.length)throw Error('UNCERTAIN_WRITE');
 const candidates=exact.length?exact:same.filter(p=>!noteOf(p).includes('Supabase trace:'));
 if(candidates.length>1||(!candidates.length&&same.length)||(!exact.length&&same.length>1))throw Error('MIRROR_AMBIGUOUS');
 let page=candidates[0]?.id, result='linked';
 if(!page){
  if(candidates.length)throw Error('BAD_PAGE');
  // Persist before the external POST. A lost response is reconciled by trace, never blind create.
  if((await db(endpoint+'?id=eq.'+id+'&'+unlinked+'&select=id')).length!==1)return 'already';
  await storage.put(key,true);
  page=(await notion('pages',{parent:{database_id:database},properties:props(r,tag)})).id;
  result='created';
 }
 const raw=lower(page);
 if(!/^[a-f0-9]{32}$/.test(raw))throw Error('BAD_PAGE');
 const canonical=raw.replace(/^(.{8})(.{4})(.{4})(.{4})(.+)$/,'$1-$2-$3-$4-$5');
 const other=await db(endpoint+'?notion_page_id=in.('+raw+','+canonical+')&id=neq.'+id+'&select=id&limit=1');
 if(other.length)throw Error('LINK_CLAIMED');
 const linked=await db(endpoint+'?id=eq.'+id+'&'+unlinked+'&select=id,notion_page_id',{method:'PATCH',
   headers:{Prefer:'return=representation'},body:JSON.stringify({notion_page_id:canonical})});
 if(linked.length!==1||linked[0].id!==id||lower(linked[0].notion_page_id)!==raw)throw Error('LINK_READBACK');
 await storage.delete(key);
 return result;
}
