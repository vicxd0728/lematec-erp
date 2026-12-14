// Manuals never write to Notion, Supabase, stock or production ledgers.
// One isolated Durable Object per organization and immutable material ID.
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const fail=(status,message)=>{throw Object.assign(new Error(message),{wiStatus:status})};
const canEdit=role=>['vic','manager'].includes(role);
const respond=(body,status=200,headers={})=>Response.json(body,{status,headers:{...headers,'Cache-Control':'no-store'}});
const errorReply=(e,cors)=>respond({error:e.wiStatus?e.message:'指導書或 BOM 暫時無法核對，請重新讀取。'},e.wiStatus||503,cors);
const utf8=s=>new TextEncoder().encode(s);
async function digest(obj){
  const bytes=await crypto.subtle.digest('SHA-256',utf8(JSON.stringify(obj)));
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
}
function unique(rows){
  if(rows.length!==1)fail(409,'產品或 BOM 關聯找不到唯一紀錄，請核對正式主檔。');
  return rows[0];
}
export async function readInstructionBom(all,org,key,byOrder){
  if(!uuid.test(key))fail(400,'找不到有效產品關聯，請回 ERP 核對料件。');
  const read=(table,query)=>all('/rest/v1/'+table+'?organization_id=eq.'+encodeURIComponent(org)+'&'+query);
  const cols='&archived_at=is.null&select=id,sku,name,unit';
  const parent=unique(await read('materials',(byOrder?'notion_page_id':'id')+'=eq.'+key+cols));
  if(!uuid.test(parent.id)||!parent.sku)fail(409,'料件資料不完整。');
  const headers=await read('bom_headers','parent_material_id=eq.'+parent.id+'&archived_at=is.null&select=id');
  const parts=[];
  if(headers.length){
    const header=unique(headers);
    if(!uuid.test(header.id))fail(409,'BOM 識別碼有誤。');
    const lines=await read('bom_items','bom_header_id=eq.'+header.id+'&select=id,component_material_id,quantity&order=id');
    const ids=lines.map(x=>x.component_material_id);
    if(!lines.length||new Set(ids).size!==ids.length||ids.some(id=>!uuid.test(id)||id===parent.id))
      fail(409,'BOM 子件缺漏、重複或循環，請先核對料表。');
    const lookup=new Map();
    for(let i=0;i<ids.length;i+=50){
      for(const m of await read('materials','id=in.('+ids.slice(i,i+50).join(',')+')'+cols))lookup.set(m.id,m);
    }
    for(const line of lines){
      const m=lookup.get(line.component_material_id),qty=Number(line.quantity);
      if(!m?.sku||!Number.isFinite(qty)||qty<=0)fail(409,'BOM 子件已停用或用量異常，請核對原料表。');
      parts.push({id:m.id,sku:m.sku,name:m.name,unit:m.unit,qty});
    }
    parts.sort((a,b)=>a.id.localeCompare(b.id));
  }
  // A spelling change to a SKU preserves identity. A change to usage or unit does not.
  const fingerprint=await digest([parent.id,parent.unit,headers[0]?.id,parts.map(p=>[p.id,p.qty,p.unit])]);
  return {id:parent.id,sku:parent.sku,name:parent.name,unit:parent.unit,parts,fingerprint};
}
const string=(v,max=2400)=>{
  if(typeof v!=='string'||v.length>max)fail(400,'請確認內容長度與欄位格式。');
  return v.trim();
};
function validateDoc(raw){
  if(!raw||raw.sample||!Array.isArray(raw.steps)||!raw.steps.length||raw.steps.length>50)fail(400,'請填寫實際產品的 1 至 50 個步驟。');
  const doc={};
  for(const k of ['author','prepared','tools','checks','pack','exception'])doc[k]=string(raw[k]??'');
  doc.steps=raw.steps.map(s=>{
    const step={};
    for(const k of ['action','point','why','link'])step[k]=string(s?.[k]??'');
    if(step.link){
      let u;try{u=new URL(step.link)}catch{}
      if(!u||u.protocol!=='https:'||u.username||u.password)fail(400,'教學媒體請填寫有效的 HTTPS 連結。');
    }
    step.photo=string(s?.photo??'',1100000);
    if(step.photo&&!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(step.photo))fail(400,'照片格式不符，請重新選擇。');
    return step;
  });
  if(utf8(JSON.stringify(doc)).length>1150000)fail(413,'內容超過 1.15 MB，請減少照片或改用影片連結。');
  return doc;
}
export async function instructionStorage(request,storage){
  try{
    const {role,product,mode,asOf,revision,command,summary}=await request.json();
    const admin=mode==='manage'&&canEdit(role);
    if(!admin&&mode!=='read')fail(403,'沒有指導書管理權限。');
    if(command&&!admin)fail(403,'現場僅可查閱核准版。');
    const hash=command?await digest([role,command]):null;
    const sql=storage.sql;
    const rows=(query,...args)=>[...sql.exec(query,...args)];
    const one=(query,...args)=>rows(query,...args)[0];
    const result=storage.transactionSync(()=>{
      const exists=one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wi_history'");
      if(!exists&&!command)return {version:0,current:null,active:null,missing:true,...(admin?{history:[]}:{} )};
      if(!exists)sql.exec('CREATE TABLE wi_history (n INTEGER PRIMARY KEY, kind TEXT NOT NULL, at INTEGER NOT NULL, actor TEXT NOT NULL, op TEXT UNIQUE NOT NULL, hash TEXT NOT NULL, bom TEXT NOT NULL, body TEXT NOT NULL)');
      const last=one('SELECT n FROM wi_history ORDER BY n DESC LIMIT 1')?.n||0;
      const published=limit=>one("SELECT n,kind,at,actor,bom FROM wi_history WHERE kind IN ('publish','withdraw') AND at<=? ORDER BY n DESC LIMIT 1",limit);
      const live=published(Number.MAX_SAFE_INTEGER);
      if(command){
        const {op,expected,kind,fingerprint}=command;
        if(!uuid.test(op)||!['draft','publish','withdraw'].includes(kind))fail(400,'無效的指導書操作。');
        const prior=one('SELECT n,hash FROM wi_history WHERE op=?',op);
        if(prior){
          if(prior.hash!==hash)fail(409,'重試內容不同，請重新核對版本。');
          return {saved:prior.n,duplicate:true};
        }
        if(expected!==last||fingerprint!==product.fingerprint)fail(409,'指導書或 BOM 已變動，請備份草稿後重新開啟核對。');
        const body={};
        if(kind==='draft'){
          body.doc=validateDoc(command.doc);
          body.product=product;
        }else if(kind==='publish'){
          const candidate=one('SELECT kind,bom,body FROM wi_history WHERE n=?',last);
          if(candidate?.kind!=='draft'||candidate.bom!==fingerprint)fail(409,'請先依目前 BOM 儲存新版草稿。');
          const {doc}=JSON.parse(candidate.body);
          body.reviewer=string(command.reviewer??'',120);
          if(!body.reviewer||!doc.author||!doc.prepared||!doc.checks||doc.steps.some(s=>!s.action||!s.point))
            fail(400,'請補齊整理人、前置作業、各步驟內容與重點、品檢條件及覆核人。');
          if(!product.parts.length||command.confirmed!==true)fail(409,'缺少有效 BOM 或尚未確認適用範圍。');
          body.product=product;body.doc=doc;body.source=last;
        }else if(live?.kind!=='publish')fail(409,'目前沒有已發布版本。');
        sql.exec('INSERT INTO wi_history VALUES (?,?,?,?,?,?,?,?)',last+1,kind,Date.now(),role,op,hash,fingerprint,JSON.stringify(body));
        return {saved:last+1,duplicate:false};
      }
      const active=live?.kind==='publish'?live:null;
      if(admin&&summary){
        const latest=one('SELECT kind,n,bom FROM wi_history WHERE n=?',last);
        return {latest,active};
      }
      const target=asOf?published(asOf):active;
      const changed=active&&active.bom!==product.fingerprint;
      const allowed=active&&!changed&&target?.kind==='publish'&&target.n===active.n;
      const read=n=>{
        const r=one('SELECT n,kind,at,actor,bom,body FROM wi_history WHERE n=?',n);
        if(!r)fail(404,'找不到指定版本。');
        const {body,...meta}=r;
        return {...meta,...JSON.parse(body)};
      };
      if(admin)return {version:last,active,changed:!!changed,current:read(revision||last),
        history:rows('SELECT n,at,kind,actor FROM wi_history ORDER BY n DESC')};
      return {current:allowed?read(active.n):null,reason:changed?'BOM 已變更，請主管重新覆核指導書。':
        active&&!allowed?'開工時與目前核准版不同，請先向組長核對版本。':!active?'尚無核准版，請向組長確認。':''};
    });
    return respond(result);
  }catch(e){return errorReply(e)}
}
// Only check the visible page, without transferring step photos or historical text.
async function catalogPage(keys,env,org,role,all){
  if(!keys.length||keys.length>8||keys.some(id=>!uuid.test(id))||new Set(keys).size!==keys.length)
    fail(400,'請重新選取要查驗的料號。');
  const binding=env.PRODUCTION_SCHEDULE_GUARD;
  const rows=[];
  for(let start=0;start<keys.length;start+=3){
    const page=await Promise.all(keys.slice(start,start+3).map(async id=>{
      try{
        const stub=binding.get(binding.idFromName('erp-wi:v1:'+org+':'+id));
        const response=await stub.fetch('https://erp-internal/instructions',{method:'POST',
          body:JSON.stringify({role,mode:'manage',summary:true})});
        if(!response.ok)return {id,state:'error'};
        const {latest,active,missing}=await response.json();
        if(missing)return {id,state:'missing'};
        if(!active&&latest.kind==='withdraw')return {id,state:'withdrawn'};
        const product=await readInstructionBom(all,org,id,false);
        const changed=(active&&active.bom!==product.fingerprint)||latest.bom!==product.fingerprint;
        return {id,state:changed?'review':latest.kind==='draft'?'draft':'active',
          active:active?.bom===product.fingerprint?active.n:null,version:latest.n};
      }catch{return {id,state:'error'};}
    }));
    rows.push(...page);
  }
  return {rows};
}
// Accept only bounded, canvas-encoded JPEGs. Keep image data out of list/count responses.
function validateCommentPhoto(photo){
  const bad=()=>fail(400,'留言照片無法辨識，請重新拍照或選取圖片。');
  if(typeof photo!=='string'||photo.length>900000||!/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(photo))bad();
  let bytes;
  try{bytes=atob(photo.slice(23));}catch{bad();}
  if(!bytes.endsWith('\xff\xd9'))bad();
  const byte=i=>bytes.charCodeAt(i),word=i=>byte(i)*256+byte(i+1);
  let frame=false;
  for(let i=2;i+4<bytes.length;){
    if(byte(i)!==255)bad();
    const marker=byte(i+1),len=word(i+2);
    if(len<2||i+2+len>=bytes.length)bad();
    if(marker===0xc0||marker===0xc2){
      const h=word(i+5),w=word(i+7);
      if(frame||len<11||!w||!h||w>1280||h>1280)bad();
      frame=true;
    }
    if(marker===0xda){
      if(!frame||len<8||i+len+4>=bytes.length)bad();
      return;
    }
    i+=len+2;
  }
  bad();
}
// One inbox per organization. Comments have no effect on guide revisions or order events.
export async function instructionFeedbackStorage(request,storage){
  try{
    const {role,scope,command,filter,before,context,photoId}=await request.json();
    const admin=scope==='inbox'&&canEdit(role);
    if(!admin&&(scope!=='order'||!uuid.test(context?.orderId)||!uuid.test(context?.material)))fail(403,'無法確認留言權限。');
    const sql=storage.sql;
    const rows=(q,...args)=>[...sql.exec(q,...args)];
    const one=(...args)=>rows(...args)[0];
    const result=storage.transactionSync(()=>{
      if(!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wi_messages'")){
        if(photoId)fail(404,'找不到這張留言照片。');
        if(!command)return {pending:0,rows:[]};
        sql.exec(`CREATE TABLE wi_messages (
          n INTEGER PRIMARY KEY, op TEXT UNIQUE NOT NULL, actor TEXT NOT NULL, at INTEGER NOT NULL,
          orderId TEXT NOT NULL, number TEXT NOT NULL, material TEXT NOT NULL, sku TEXT NOT NULL,
          version INTEGER NOT NULL, fingerprint TEXT NOT NULL, step INTEGER NOT NULL, topic TEXT NOT NULL, question TEXT NOT NULL,
          replyOp TEXT UNIQUE, responder TEXT, repliedAt INTEGER, answer TEXT)`);
        sql.exec('CREATE INDEX wi_by_order ON wi_messages(orderId,material,n)');
        sql.exec('CREATE INDEX wi_pending ON wi_messages(repliedAt,n)');
      }
      const hasPhotos=!!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wi_photos'");
      if(command){
        const {op,photo}=command;
        if(photo!==undefined){
          if(admin)fail(400,'主管回覆僅接受文字。');
          validateCommentPhoto(photo);
        }
        const message=string(command.message,800);
        if(!uuid.test(op)||!message)fail(400,'請輸入 1 至 800 字留言。');
        const prior=one('SELECT * FROM wi_messages WHERE op=? OR replyOp=?',op,op);
        if(prior){
          const same=admin?prior.replyOp===op&&prior.responder===role&&prior.n===command.id&&prior.answer===message:
            prior.op===op&&prior.actor===role&&prior.orderId===context.orderId&&prior.material===context.material&&
            prior.version===command.version&&prior.fingerprint===command.fingerprint&&prior.step===command.step&&prior.question===message;
          if(!same||(!admin&&(hasPhotos?one('SELECT image FROM wi_photos WHERE message=?',prior.n)?.image:undefined)!==photo))
            fail(409,'操作編號已使用，請重新讀取留言。');
          return {saved:prior.n,duplicate:true};
        }
        if(admin){
          if(!Number.isSafeInteger(command.id)||!one('SELECT n FROM wi_messages WHERE n=? AND repliedAt IS NULL',command.id))
            fail(409,'這則留言已回覆或不存在，請重新查看。');
          sql.exec('UPDATE wi_messages SET replyOp=?, responder=?, repliedAt=?, answer=? WHERE n=?',op,role,Date.now(),message,command.id);
          return {saved:command.id};
        }
        if(context.invalid)fail(409,'指導書版本、步驟或 BOM 已變更，請重新開啟原工單核對。');
        const {orderId,number,material,sku,topic}=context;
        sql.exec(`INSERT INTO wi_messages(op,actor,at,orderId,number,material,sku,version,fingerprint,step,topic,question)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,op,role,Date.now(),orderId,number,material,sku,command.version,command.fingerprint,command.step,topic,message);
        const saved=one('SELECT n FROM wi_messages WHERE op=?',op).n;
        if(photo){
          if(!hasPhotos)sql.exec('CREATE TABLE wi_photos (message INTEGER PRIMARY KEY REFERENCES wi_messages(n), image TEXT NOT NULL)');
          sql.exec('INSERT INTO wi_photos(message,image) VALUES(?,?)',saved,photo);
        }
        return {saved};
      }
      const where=admin?'1=1':'orderId=? AND material=?';
      const args=admin?[]:[context.orderId,context.material];
      if(photoId){
        const row=hasPhotos&&one('SELECT n,image FROM wi_messages JOIN wi_photos ON message=n WHERE '+where+' AND n=?',...args,photoId);
        if(!row)fail(404,'找不到這張留言照片。');
        return row;
      }
      const pending=one('SELECT COUNT(*) AS total FROM wi_messages WHERE '+where+' AND repliedAt IS NULL',...args).total;
      if(filter==='count')return {pending};
      const clause=filter==='pending'?' AND repliedAt IS NULL':filter==='answered'?' AND repliedAt IS NOT NULL':'';
      const photoFlag=hasPhotos?'EXISTS(SELECT 1 FROM wi_photos WHERE message=wi_messages.n)':'0';
      const list=rows(`SELECT n,actor,at,number,material,sku,version,topic,question,responder,repliedAt,answer,${photoFlag} AS hasPhoto
        FROM wi_messages WHERE ${where}${clause} AND n<? ORDER BY n DESC LIMIT 11`,...args,before);
      return {pending,rows:list.slice(0,10),next:list.length>10?list[9].n:null};
    });
    return respond(result);
  }catch(e){return errorReply(e)}
}
async function feedbackRequest({request,env,cors,org,role,order,product,current}){
  const q=new URL(request.url).searchParams;
  const before=Number(q.get('before')||Number.MAX_SAFE_INTEGER);
  const photoId=q.has('photo')?Number(q.get('photo')):null;
  if(photoId!==null&&(!Number.isSafeInteger(photoId)||photoId<1||request.method!=='GET'))fail(400,'請核對留言編號。');
  if(!Number.isSafeInteger(before)||before<1)fail(400,'請重新整理留言清單。');
  if(!order&&!canEdit(role))fail(403,'只有主管能查看全部留言。');
  let command;
  if(request.method==='POST'){
    const limit=order?910000:8192;
    if(!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type')||'')||Number(request.headers.get('Content-Length'))>limit)
      fail(400,'請檢查留言格式與長度。');
    const raw=await request.text();
    if(raw.length>limit)fail(413,'留言或照片過大，請縮短內容或重新拍攝。');
    try{command=JSON.parse(raw)}catch{}
    if(!uuid.test(command?.op)||!string(command.message,800))fail(400,'請確認留言內容與操作編號。');
  }
  let context;
  if(order){
    context={orderId:order.id,number:order.number,material:product.id,sku:product.sku};
    if(command){
      const {step,version,fingerprint}=command;
      if(command.material!==product.id)fail(409,'工單產品已變更，請重新核對。');
      context.invalid=version!==(current?.n||0)||fingerprint!==product.fingerprint||
        !Number.isInteger(step)||step< -1||step>(current?.doc.steps.length||0)||(!current&&step!==0);
      if(!context.invalid)context.topic=step===0?'整份指導書／BOM':step===-1?'前置作業':
        '步驟 '+step+' · '+current.doc.steps[step-1].action.slice(0,100);
    }
  }
  const binding=env.PRODUCTION_SCHEDULE_GUARD;
  const stub=binding.get(binding.idFromName('erp-wi-feedback:v1:'+org));
  const r=await stub.fetch('https://erp-internal/instruction-feedback',{method:'POST',
    body:JSON.stringify({scope:order?'order':'inbox',role,context,command,before,photoId,filter:q.get('feedback')})});
  return respond(await r.json(),r.status,cors);
}
export async function instructionRequest({request,env,cors,all,org,role,order,asOf}){
  try{
    const url=new URL(request.url),write=request.method==='POST';
    const admin=!order&&canEdit(role);
    const feedback=url.searchParams.has('feedback');
    if((!admin&&write&&!(order&&feedback))||(!order&&!admin&&!['warehouse','purchase','qc'].includes(role)))fail(403,'此角色沒有指導書管理權限。');
    if(!['GET','POST'].includes(request.method))fail(405,'不支援此操作。');
    if(feedback&&!order)return await feedbackRequest({request,env,cors,org,role});
    if(url.searchParams.has('catalog')){
      if(!admin||write)fail(403,'僅主管可查閱指導書管理清單。');
      return respond(await catalogPage(url.searchParams.get('catalog').split(','),env,org,role,all),200,cors);
    }
    const key=order?order.productId:url.searchParams.get('material');
    let command;
    if(write&&!feedback){
      if(!request.headers.get('Content-Type')?.startsWith('application/json')||Number(request.headers.get('Content-Length'))>1300000)
        fail(400,'請檢查草稿格式與照片大小。');
      const raw=await request.text();
      if(raw.length>1300000)fail(413,'草稿過大，請減少照片。');
      try{command=JSON.parse(raw)}catch{fail(400,'無法解析草稿。')}
      if(!command?.op)fail(400,'缺少操作識別碼。');
    }
    const product=await readInstructionBom(all,org,key,!!order);
    const binding=env.PRODUCTION_SCHEDULE_GUARD;
    const stub=binding.get(binding.idFromName('erp-wi:v1:'+org+':'+product.id));
    const response=await stub.fetch('https://erp-internal/instructions',{method:'POST',body:JSON.stringify({
      mode:admin?'manage':'read',role,product,command,asOf,revision:admin?Number(url.searchParams.get('v')):0
    })});
    const result=await response.json();
    if(!response.ok)return respond(result,response.status,cors);
    if(feedback)return await feedbackRequest({request,env,cors,org,role,order,product,current:result.current});
    if(write)return respond(result,200,cors);
    return respond({...result,product,editable:admin,orderId:order?.id||null,orderProductId:order?.productId||null,asOf:asOf||null},200,cors);
  }catch(e){return errorReply(e,cors)}
}
