import {cloudStore,transfer,remoteBlock,verifyCloudBinding,recordUploader} from './erp-instruction-cloud.mjs';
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
  const cols='&archived_at=is.null&select=id,sku,name,unit,material_type';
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
      parts.push({id:m.id,sku:m.sku,name:m.name,type:m.material_type,unit:m.unit,qty});
    }
    parts.sort((a,b)=>a.id.localeCompare(b.id));
  }
  // A spelling change to a SKU preserves identity. A change to usage or unit does not.
  const fingerprint=await digest([parent.id,parent.unit,headers[0]?.id,parts.map(p=>[p.id,p.qty,p.unit])]);
  const canAuthor=parent.material_type==='成品'&&!/^S-/i.test(parent.sku.trim())&&parts.length>0;
  return {id:parent.id,sku:parent.sku,name:parent.name,unit:parent.unit,parts,fingerprint,canAuthor};
}
const string=(v,max=2400)=>{
  if(typeof v!=='string'||v.length>max)fail(400,'請確認內容長度與欄位格式。');
  return v.trim();
};
function missingFields(doc){
  const gaps=[];
  if(!doc.author)gaps.push('整理人');
  if(!doc.prepared)gaps.push('前置作業');
  if(!doc.checks)gaps.push('品檢條件');
  doc.steps.forEach((s,i)=>{
    if(!s.action)gaps.push('步驟 '+(i+1)+' 內容');
    if(!s.point)gaps.push('步驟 '+(i+1)+' 重點');
  });
  return gaps;
}
function progressSummary(body){
  const {doc,reviewer}=body;
  if(!doc)return {};
  return {author:doc.author.slice(0,120),reviewer:reviewer||'',gaps:missingFields(doc),
    steps:doc.steps.length,stepPhotos:doc.steps.filter(s=>s.photo).length,
    included:(doc.files||[]).filter(f=>f.mime?.startsWith('image/')).length,tools:doc.toolPhotos?.length||0};
}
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
  if(raw.files?.length)doc.files=raw.files;
  // Only references resolved against this product's attachment list may appear inline.
  if(raw.toolPhotos!==undefined){
    const photos=raw.toolPhotos,seen=new Set();
    if(!Array.isArray(photos)||photos.length>30)fail(400,'請核對治具照片，每版附件合計最多 30 個。');
    if(photos.length)doc.toolPhotos=photos.map(p=>{
      const file=doc.files?.find(f=>f.hash===p?.hash);
      if(!file||!fileKey(p.hash)||seen.has(p.hash)||!['image/jpeg','image/png','image/webp'].includes(file.mime))
        fail(400,'治具照片須為本版已選取且不重複的圖片，請重新選擇。');
      seen.add(p.hash);
      return {hash:p.hash,caption:string(p.caption??'',120)};
    });
  }
  if(utf8(JSON.stringify(doc)).length>1150000)fail(413,'內容超過 1.15 MB，請減少照片或改用影片連結。');
  return doc;
}
export async function instructionStorage(request,storage){
  try{
    const {role,product,mode,asOf,revision,command,summary,batch,orderId}=await request.json();
    const admin=mode==='manage'&&canEdit(role);
    if(!admin&&mode!=='read')fail(403,'沒有指導書管理權限。');
    const adopt=mode==='read'&&canEdit(role)&&command?.kind==='adopt'&&batch?.open&&asOf&&uuid.test(orderId);
    if(command&&!admin&&!adopt)fail(403,'現場僅可查閱核准版。');
    const hash=command?await digest(adopt?[role,command,orderId,batch.id,asOf]:[role,command]):null;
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
      const hasAdoptions=asOf&&batch&&one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wi_adoptions'");
      const previous=hasAdoptions&&one('SELECT version,actor,at,reason FROM wi_adoptions WHERE source=? AND batch=? AND started=? ORDER BY version DESC LIMIT 1',orderId,batch.id,asOf);
      const original=asOf?published(asOf):live;
      const priorVersion=previous?.version||(original?.kind==='publish'?original.n:0);
      if(adopt){
        const reason=string(command.reason,400);
        if(!uuid.test(command.op)||!reason||command.confirmed!==true)fail(400,'請確認本批適用並填寫換版原因。');
        if(!hasAdoptions)sql.exec('CREATE TABLE wi_adoptions (op TEXT PRIMARY KEY, hash TEXT, source TEXT, batch TEXT, started INTEGER, old INTEGER, version INTEGER, actor TEXT, at INTEGER, reason TEXT, UNIQUE(source,batch,started,version))');
        const receipt=one('SELECT hash,version FROM wi_adoptions WHERE op=?',command.op);
        if(receipt){
          if(hash!==receipt.hash)fail(409,'換版操作內容不同，請重新查閱。');
          return {saved:receipt.version,duplicate:true};
        }
        if(command.material!==product.id||command.batch!==batch.id||command.from!==priorVersion||live?.kind!=='publish'||live.n!==command.version||
          priorVersion>=live.n||command.fingerprint!==product.fingerprint||live.bom!==product.fingerprint)fail(409,'批次、版本或 BOM 已變更，請重新核對。');
        sql.exec('INSERT INTO wi_adoptions VALUES (?,?,?,?,?,?,?,?,?,?)',command.op,hash,orderId,batch.id,asOf,priorVersion,live.n,role,Date.now(),reason);
        return {saved:live.n};
      }
      if(command){
        const {op,expected,kind,fingerprint}=command;
        if(!uuid.test(op)||!['draft','publish','withdraw'].includes(kind))fail(400,'無效的指導書操作。');
        const prior=one('SELECT n,hash FROM wi_history WHERE op=?',op);
        if(prior){
          if(prior.hash!==hash)fail(409,'重試內容不同，請重新核對版本。');
          return {saved:prior.n,duplicate:true};
        }
        if(expected!==last||fingerprint!==product.fingerprint)fail(409,'指導書或 BOM 已變動，請備份草稿後重新開啟核對。');
        // Check after deduplication so an already committed operation can still return its receipt.
        if(kind!=='withdraw'&&!product.canAuthor)fail(409,'僅能為有 BOM 的組裝成品建立或發布指導書。請核對料件類型、S- 編號與 BOM。');
        const body={};
        if(kind==='draft'){
          if(command.issue!==undefined){
            if(!Number.isSafeInteger(command.issue)||command.issue<1)fail(400,'修訂案編號無效。');
            body.issue=command.issue;
          }
          body.doc=validateDoc(command.doc);
          body.product=product;
        }else if(kind==='publish'){
          const candidate=one('SELECT kind,bom,body FROM wi_history WHERE n=?',last);
          if(candidate?.kind!=='draft'||candidate.bom!==fingerprint)fail(409,'請先依目前 BOM 儲存新版草稿。');
          const {doc,issue}=JSON.parse(candidate.body);
          if(issue)body.issue=issue;
          body.reviewer=string(command.reviewer??'',120);
          if(!body.reviewer||missingFields(doc).length)
            fail(400,'請補齊整理人、前置作業、各步驟內容與重點、品檢條件及覆核人。');
          if(!product.parts.length||command.confirmed!==true)fail(409,'缺少有效 BOM 或尚未確認適用範圍。');
          body.product=product;body.doc=doc;body.source=last;
        }else if(live?.kind!=='publish')fail(409,'目前沒有已發布版本。');
        sql.exec('INSERT INTO wi_history VALUES (?,?,?,?,?,?,?,?)',last+1,kind,Date.now(),role,op,hash,fingerprint,JSON.stringify(body));
        return {saved:last+1,duplicate:false};
      }
      const active=live?.kind==='publish'?live:null;
      if(admin&&summary){
        if(summary==='catalog'){
          const latest=one('SELECT kind,n,bom,actor,at FROM wi_history WHERE n=?',last);
          const meta=progressSummary(JSON.parse(one('SELECT body FROM wi_history WHERE n=?',last).body));
          return {latest,active,meta};
        }
        const latest=one('SELECT kind,n,bom FROM wi_history WHERE n=?',last);
        const issue=active&&summary==='case'?JSON.parse(one('SELECT body FROM wi_history WHERE n=?',active.n).body).issue:null;
        return {latest,active,issue};
      }
      const target=previous?{kind:'publish',n:previous.version}:original;
      const changed=active&&active.bom!==product.fingerprint;
      const allowed=active&&!changed&&target?.kind==='publish'&&target.n===active.n;
      const read=n=>{
        const r=one('SELECT n,kind,at,actor,bom,body FROM wi_history WHERE n=?',n);
        if(!r)fail(404,'找不到指定版本。');
        const {body,...meta}=r;
        return {...meta,...JSON.parse(body)};
      };
      if(admin){
        const current=read(revision||last);
        return {version:last,active,changed:!!changed,current,gaps:current.kind==='draft'?missingFields(current.doc):[],
          history:rows('SELECT n,at,kind,actor FROM wi_history ORDER BY n DESC')};
      }
      const candidate=canEdit(role)&&batch?.open&&asOf&&active&&!changed&&!allowed?{...read(active.n),from:priorVersion,version:active.n}:null;
      return {current:allowed?read(active.n):null,candidate,adoption:previous||null,reason:changed?'BOM 已變更，請主管重新覆核指導書。':
        active&&!allowed?'開工時與目前核准版不同，請先向組長核對版本。':!active?'尚無核准版，請向組長確認。':''};
    });
    return respond(result);
  }catch(e){return errorReply(e)}
}
// Bounded supervisor batches. Never return photo bytes, filenames, hashes or step text.
async function catalogPage(keys,env,org,role,all){
  if(!keys.length||keys.length>8||keys.some(id=>!uuid.test(id))||new Set(keys).size!==keys.length)
    fail(400,'請重新選取要查驗的料號。');
  const binding=env.PRODUCTION_SCHEDULE_GUARD;
  const media=await wiInternal(env,org,{action:'progress',keys});
  const rows=[];
  for(let start=0;start<keys.length;start+=3){
    const page=await Promise.all(keys.slice(start,start+3).map(async id=>{
      try{
        const stub=binding.get(binding.idFromName('erp-wi:v1:'+org+':'+id));
        const response=await stub.fetch('https://erp-internal/instructions',{method:'POST',
          body:JSON.stringify({role,mode:'manage',summary:'catalog'})});
        if(!response.ok)return {id,state:'error'};
        const {latest,active,missing,meta}=await response.json();
        const files=media[id];
        if(!files)throw Error();
        const detail={id,files,last:files.last};
        if(missing)return {...detail,state:'missing',stage:files.count?'materials':'missing'};
        if(!files.last||files.last.at<=latest.at)
          detail.last={at:latest.at,actor:latest.actor,kind:latest.kind};
        Object.assign(detail,{version:latest.n,meta,edited:{actor:latest.actor,at:latest.at,kind:latest.kind}});
        if(!active&&latest.kind==='withdraw')return {...detail,state:'withdrawn',stage:'withdrawn'};
        const product=await readInstructionBom(all,org,id,false);
        const changed=latest.bom!==product.fingerprint||!product.canAuthor;
        const state=changed?'review':latest.kind==='draft'?'draft':'active';
        return {...detail,state,stage:state==='draft'&&!meta.gaps.length?'ready':state,
          active:product.canAuthor&&active?.bom===product.fingerprint?active.n:null,
          held:!!active&&(!product.canAuthor||active.bom!==product.fingerprint)};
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
    const {role,scope,command,filter,before,context,photoId,receipt,release,lookup}=await request.json();
    if(scope==='lookup'&&typeof lookup==='string'&&lookup.length<=150){
      const sql=storage.sql;
      const ids=[...sql.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wi_messages'")].length?
        [...sql.exec('SELECT DISTINCT orderId FROM wi_messages WHERE number=? LIMIT 2',lookup)]:[];
      return respond(ids.length===1?ids[0]:{});
    }
    const admin=scope==='inbox'&&canEdit(role);
    const tasks=scope==='tasks'&&['warehouse','qc','purchase','production'].includes(role);
    const caseHash=command?.action?await digest([role,command]):null;
    if(!tasks&&!admin&&(scope!=='order'||!uuid.test(context?.orderId)||!uuid.test(context?.material)))fail(403,'無法確認留言權限。');
    const sql=storage.sql;
    const rows=(q,...args)=>[...sql.exec(q,...args)];
    const one=(...args)=>rows(...args)[0];
    const result=storage.transactionSync(()=>{
      if(!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wi_messages'")){
        if(photoId)fail(404,'找不到這張留言照片。');
        if(!command)return receipt?{saved:null}:{pending:0,active:0,stamp:'empty',rows:[]};
        sql.exec(`CREATE TABLE wi_messages (
          n INTEGER PRIMARY KEY, op TEXT UNIQUE NOT NULL, actor TEXT NOT NULL, at INTEGER NOT NULL,
          orderId TEXT NOT NULL, number TEXT NOT NULL, material TEXT NOT NULL, sku TEXT NOT NULL,
          version INTEGER NOT NULL, fingerprint TEXT NOT NULL, step INTEGER NOT NULL, topic TEXT NOT NULL, question TEXT NOT NULL,
          replyOp TEXT UNIQUE, responder TEXT, repliedAt INTEGER, answer TEXT)`);
        sql.exec('CREATE INDEX wi_by_order ON wi_messages(orderId,material,n)');
        sql.exec('CREATE INDEX wi_pending ON wi_messages(repliedAt,n)');
      }
      const hasPhotos=!!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wi_photos'");
      const hasCases=!!one("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wi_actions'");
      if(command){
        const {op,photo}=command;
        if(photo!==undefined){
          if(admin||tasks)fail(400,'主管回覆僅接受文字。');
          validateCommentPhoto(photo);
        }
        const message=string(command.message,800);
        if(!uuid.test(op)||!message)fail(400,'請輸入 1 至 800 字留言。');
        const prior=one('SELECT * FROM wi_messages WHERE op=? OR replyOp=?',op,op);
        const done=hasCases&&one('SELECT messageId,hash FROM wi_actions WHERE op=?',op);
        if(done){
          if(done.hash!==caseHash||!(admin||tasks))fail(409,'此編號已用於其他操作。');
          return {saved:done.messageId,duplicate:true};
        }
        if(tasks&&command.action!=='report')fail(403,'限回報本部門受派事項。');
        if(command.action){
          if(!admin&&!tasks)fail(403,'現場留言不能變更指派。');
          if(prior||!Number.isSafeInteger(command.id))fail(409,'請重新核對留言與操作編號。');
          const item=one('SELECT * FROM wi_messages WHERE n=?',command.id);
          const last=hasCases&&one('SELECT * FROM wi_actions WHERE messageId=? ORDER BY seq DESC LIMIT 1',command.id);
          const {action}=command;
          if(tasks&&last?.owner!==role)fail(403,'此事項未指派給您的部門。');
          if(!item||!['assign','report','close'].includes(action)||last?.action==='close'||command.expected!==(last?.seq||0)||
            (!last&&action!=='assign')||(!last&&!!item.answer!==command.answered))fail(409,'此案已更新，請先重新查閱。');
          const {owner,due,category}=action==='assign'?command:last;
          const today=new Date(Date.now()+28800000).toISOString().slice(0,10);
          if(!['manager','vic','production','qc','warehouse','purchase'].includes(owner)||!['組裝','品質','物料','指導書修訂'].includes(category)||
             typeof due!=='string'||!/^\d{4}-\d\d-\d\d$/.test(due)||!Number.isFinite(Date.parse(due))||new Date(due).toISOString().slice(0,10)!==due||
             (action==='assign'&&due<today))fail(400,'請選擇主責、類別與有效期限。');
          const proof=string(command.proof??'',500);
          const revision=category==='指導書修訂';
          if(last?.category==='指導書修訂'&&!revision)fail(409,'修訂案須核對正式新版後結案。');
          if(action==='close'&&!proof)fail(400,'請填寫驗證證據或紀錄編號。');
          let version=last?.version||0;
          if(revision&&(action==='close'||!version&&last?.category!==category)){
            if(!release||release.material!==item.material)fail(409,'請核對同一產品的修訂版本。');
            if(action==='close'&&(!release.active||release.active<=Math.max(version,item.version)||command.version!==release.active||release.issue!==item.n))
              fail(409,'請先在 ERP 此案的「開啟原指導書」儲存草稿、覆核發布新版，再填入最新核准版號。');
            version=action==='close'?release.active:Math.max(item.version,release.last);
          }
          if(!hasCases){
            sql.exec('CREATE TABLE wi_actions (seq INTEGER PRIMARY KEY,op TEXT UNIQUE,hash TEXT,messageId INTEGER,actor TEXT,at INTEGER,action TEXT,owner TEXT,due TEXT,category TEXT,body TEXT,proof TEXT,version INTEGER)');
            sql.exec('CREATE INDEX wi_action_tail ON wi_actions(messageId,seq)');
          }
          const now=Date.now();
          sql.exec('INSERT INTO wi_actions(op,hash,messageId,actor,at,action,owner,due,category,body,proof,version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
            op,caseHash,item.n,role,now,action,owner,due,category,message,proof,version);
          if(!item.answer)sql.exec('UPDATE wi_messages SET responder=?,repliedAt=?,answer=? WHERE n=?',role,now,message,item.n);
          return {saved:item.n};
        }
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
      const tail=" FROM wi_actions a WHERE a.messageId=wi_messages.n ORDER BY a.seq DESC LIMIT 1";
      const state=hasCases?'(SELECT action'+tail+')':"NULL";
      const where=tasks?(hasCases?'(SELECT owner'+tail+')=?':'0'):admin?'1=1':'orderId=? AND material=?';
      const args=tasks?(hasCases?[role]:[]):admin?[]:[context.orderId,context.material];
      if(receipt&&!admin&&!tasks&&uuid.test(receipt)){
        return {saved:one('SELECT n FROM wi_messages WHERE '+where+' AND actor=? AND op=?',...args,role,receipt)?.n||null};
      }
      if(photoId){
        const row=hasPhotos&&one('SELECT n,image FROM wi_messages JOIN wi_photos ON message=n WHERE '+where+' AND n=?',...args,photoId);
        if(!row)fail(404,'找不到這張留言照片。');
        return row;
      }
      const pending=one('SELECT COUNT(*) AS total FROM wi_messages WHERE '+where+' AND repliedAt IS NULL',...args).total;
      const open=" AND "+state+" IN ('assign','report')";
      const active=hasCases?one('SELECT COUNT(*) AS total FROM wi_messages WHERE '+where+open,...args).total:0;
      const stamp=tasks?(hasCases?one('SELECT max((SELECT seq'+tail+')) AS n FROM wi_messages WHERE '+where,...args).n||'empty':'empty'):
        admin?[pending,active,one('SELECT max(n) AS n FROM wi_messages').n,hasCases?one('SELECT max(seq) AS n FROM wi_actions').n:0].join('-'):null;
      if(filter==='count')return {pending,active,stamp};
      const clause=filter==='pending'?' AND repliedAt IS NULL':filter==='answered'?' AND repliedAt IS NOT NULL AND '+state+' IS NULL':
        filter==='active'?open:filter==='closed'?" AND "+state+"='close'":'';
      const photoFlag=hasPhotos?'EXISTS(SELECT 1 FROM wi_photos WHERE message=wi_messages.n)':'0';
      const list=rows(`SELECT n,actor,at,number,material,sku,version,topic,question,responder,repliedAt,answer,${photoFlag} AS hasPhoto
        FROM wi_messages WHERE ${where}${clause} AND n<? ORDER BY n DESC LIMIT 11`,...args,before);
      const page=list.slice(0,10);
      if(hasCases)for(const m of page)m.events=rows('SELECT seq,actor,at,action,owner,due,category,body,proof,version FROM wi_actions WHERE messageId=? ORDER BY seq',m.n);
      return {pending,active,stamp,rows:page,next:list.length>10?list[9].n:null};
    });
    return respond(result);
  }catch(e){return errorReply(e)}
}
async function feedbackRequest({request,env,cors,org,role,order,product,current,batch,all,tasks=false}){
  const q=new URL(request.url).searchParams;
  const before=Number(q.get('before')||Number.MAX_SAFE_INTEGER);
  const photoId=q.has('photo')?Number(q.get('photo')):null;
  if(photoId!==null&&(!Number.isSafeInteger(photoId)||photoId<1||request.method!=='GET'))fail(400,'請核對留言編號。');
  if(!Number.isSafeInteger(before)||before<1)fail(400,'請重新整理留言清單。');
  if(!order&&!tasks&&!canEdit(role))fail(403,'只有主管能查看全部留言。');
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
      if(!context.invalid)context.topic=(batch?'批次 '+batch.label+' · ':'')+(step===0?'整份指導書／BOM':step===-1?'前置作業':
        '步驟 '+step+' · '+current.doc.steps[step-1].action.slice(0,100));
    }
  }
  const binding=env.PRODUCTION_SCHEDULE_GUARD;
  let release;
  if(!order&&!tasks&&command?.category==='指導書修訂'&&['assign','close'].includes(command.action)){
    const product=await readInstructionBom(all,org,command.material,false);
    const book=binding.get(binding.idFromName('erp-wi:v1:'+org+':'+product.id));
    const result=await book.fetch('https://erp-internal/instructions',{method:'POST',body:JSON.stringify({mode:'manage',role,product,summary:'case'})});
    if(!result.ok)fail(503,'指導書暫時無法核對。');
    const {active,latest,issue}=await result.json();
    release={issue,material:product.id,last:latest?.n||0,active:active?.bom===product.fingerprint?active.n:0};
  }
  const stub=binding.get(binding.idFromName('erp-wi-feedback:v1:'+org));
  const r=await stub.fetch('https://erp-internal/instruction-feedback',{method:'POST',
    body:JSON.stringify({scope:order?'order':tasks?'tasks':'inbox',role,context,receipt:q.get('receipt'),release,command,before,photoId,filter:q.get('feedback')})});
  return respond(await r.json(),r.status,cors);
}
// Private immutable attachments. Drive access stays with the Worker and sync service.
// A role label alone cannot open the private archive. Re-use the ERP PIN check at sign-in.
const hex=b=>Array.from(new Uint8Array(b),n=>n.toString(16).padStart(2,'0')).join('');
const sha=async b=>hex(await crypto.subtle.digest('SHA-256',b));
const fileKey=s=>typeof s==='string'&&/^[0-9a-f]{64}$/.test(s);
const pdfKeyFor=(id,n)=>digest(['wi-approved-pdf-v1',id,n]);
async function wiInternal(env,org,op){
  const res=await driveStore(env,org,{internal:op});
  const data=await res.json();
  if(!res.ok)fail(res.status,data.error);
  return data;
}
export async function verifyAdminTicket(request,env,org,role){
  if(!['manager','vic'].includes(role)||!request.headers.get('X-WI-Session'))return false;
  try{await checkRoleProof(request,env,org,role,false);return true;}catch{return false;}
}
async function checkRoleProof(request,env,org,role,login){
  const user=await digest([org,role,request.headers.get('Authorization')]);
  const key=s=>digest([user,s]);
  if(!login){
    const ticket=request.headers.get('X-WI-Session');
    if(!uuid.test(ticket)||!(await wiInternal(env,org,{action:'verify',key:await key(ticket)})).ok)
      fail(403,'指導書管理登入已失效，請登出後用原 ERP 主管密碼登入。');
    return;
  }
  if(request.method!=='POST'||Number(request.headers.get('Content-Length'))>512)fail(400,'請重新登入 ERP。');
  const {proof}=await request.json();
  if(!fileKey(proof))fail(403,'無法核對主管身分。');
  await wiInternal(env,org,{action:'attempt',user});
  const res=await fetch('https://api.notion.com/v1/databases/808d789e-e9d3-4e6d-88d2-d58daa9aba4f/query',{
    method:'POST',headers:{Authorization:'Bearer '+env.WORKSTATION_NOTION_TOKEN,'Content-Type':'application/json','Notion-Version':'2022-06-28'},
    body:JSON.stringify({filter:{property:'料件編號',rich_text:{equals:'ADMIN_ROLE_PIN:'+role}},
      sorts:[{timestamp:'created_time',direction:'descending'}],page_size:1})
  });
  if(!res.ok)fail(503,'主管登入驗證暫時無法使用。');
  const raw=(await res.json()).results?.[0]?.properties?.['修改後數值']?.rich_text?.map(r=>r.plain_text).join('').trim()||'';
  let expected;
  if(raw.startsWith('sha256:'))expected=raw.slice(7);
  else if(raw.startsWith('enc:v1:')){
    const k=utf8('lematec-erp-admin-pin-v1:'+role);
    const row=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(raw.slice(7)),(c,i)=>c.charCodeAt(0)^k[i%k.length])));
    if(row.role===role&&row.pin)expected=await sha(utf8('lematec-admin-role:'+row.pin));
  }
  if(!fileKey(expected)||await digest(expected)!==await digest(proof))fail(403,'主管密碼無法核對，請重新登入。');
  const ticket=crypto.randomUUID();
  await wiInternal(env,org,{action:'grant',user,key:await key(ticket)});
  return {ticket};
}
const mediaTypes={jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',pdf:'application/pdf',mp4:'video/mp4'};
async function prepareFile(body){
  const {name,section,data}=body||{},ext=String(name).split('.').pop().toLowerCase();
  if(typeof name!=='string'||name.length>120||!/^[^\\/:*?"<>|\x00-\x1f.][^\\/:*?"<>|\x00-\x1f]*\.[a-z0-9]+$/i.test(name)||
    !Number.isInteger(section)||section<1||section>7||!Object.hasOwn(mediaTypes,ext))fail(400,'請選擇 JPG、PNG、WebP、PDF 或 MP4，並檢查檔名。');
  if(typeof data!=='string'||!data||data.length>8388608)fail(413,'單檔上限 6 MB。');
  let raw;try{raw=atob(data)}catch{fail(400,'無法讀取檔案。')}
  const mime=mediaTypes[ext];
  const sig={'image/jpeg':raw.startsWith('\xff\xd8\xff'),'image/png':raw.startsWith('\x89PNG\r\n\x1a\n'),
    'image/webp':raw.startsWith('RIFF')&&raw.slice(8,12)==='WEBP','application/pdf':raw.startsWith('%PDF-'),'video/mp4':raw.slice(4,8)==='ftyp'};
  if(!sig[mime]||raw.length<12)fail(400,'檔案內容與格式不符。');
  const part=new Uint8Array(raw.length);
  for(let i=0;i<raw.length;i++)part[i]=raw.charCodeAt(i);
  const hash=await sha(part);
  return {name,section,hash,mime,size:raw.length,data};
}
function internalStorage(sql,op,exists){
  const {action,id,key,user,hash}=op;
  if(action.startsWith('cloud'))return cloudStore(sql,op);
  const one=(q,...args)=>[...sql.exec(q,...args)][0];
  const now=Date.now();
  if(['verify','attempt','grant'].includes(action)){
    sql.exec('CREATE TABLE IF NOT EXISTS wi_access(k TEXT PRIMARY KEY,expires INTEGER,hits INTEGER)');
    sql.exec('DELETE FROM wi_access WHERE expires<=?',now);
    if(action==='verify')return {ok:!!one('SELECT 1 FROM wi_access WHERE k=? AND hits=0',key)};
    if(action==='attempt'){
      if(one('SELECT hits FROM wi_access WHERE k=?',user)?.hits>=8)fail(429,'嘗試次數過多，請稍後再試。');
      sql.exec('INSERT INTO wi_access VALUES(?,?,1) ON CONFLICT(k) DO UPDATE SET hits=hits+1',user,now+300000);
    }else{
      sql.exec('DELETE FROM wi_access WHERE k=?',user);
      sql.exec('INSERT INTO wi_access VALUES(?,?,0)',key,now+43200000);
    }
    return {ok:true};
  }
  const fields='id,hash,name,mime,section,size,created,synced';
  const ready=one("SELECT 1 FROM sqlite_master WHERE name='wi_files'");
  if(action==='progress'){
    const out=Object.fromEntries(op.keys.map(k=>[k,{count:0,photos:0,product:0,last:null}]));
    if(!ready)return out;
    const origins=one("SELECT 1 FROM sqlite_master WHERE name='wi_file_origin'");
    const select=origins?'o.actor':'NULL AS actor';
    const join=origins?'LEFT JOIN wi_file_origin o ON f.id=o.id AND f.hash=o.hash':'';
    const marks=op.keys.map(()=>'?').join(',');
    for(const r of sql.exec('SELECT f.id,f.mime,f.section,f.created,'+select+' FROM wi_files f '+join+
        ' WHERE f.id IN ('+marks+') ORDER BY f.created,f.rowid',...op.keys)){
      if(r.actor==='pdf')continue;
      const a=out[r.id];a.count++;
      if(r.mime.startsWith('image/')){a.photos++;if(r.section===1)a.product++;}
      a.last={actor:r.actor||'unknown',at:r.created,kind:'upload'};
    }
    return out;
  }
  if(action==='queue')return {rows:ready?[...sql.exec('SELECT '+fields+' FROM wi_files ORDER BY created')]:[]};
  if(!exists||!one('SELECT 1 FROM wi_drive WHERE id=?',id))fail(409,'資料夾尚未完成綁定。');
  if(action==='list')return {files:ready?[...sql.exec('SELECT '+fields+' FROM wi_files WHERE id=? ORDER BY created DESC',id)]:[]};
  if(action==='put'){
    const f=op.file;
    sql.exec('CREATE TABLE IF NOT EXISTS wi_files(id TEXT,hash TEXT,name TEXT,mime TEXT,section INTEGER,size INTEGER,created INTEGER,synced INTEGER,PRIMARY KEY(id,hash))');
    sql.exec('CREATE TABLE IF NOT EXISTS wi_bytes(id TEXT,hash TEXT,n INTEGER,b TEXT,PRIMARY KEY(id,hash,n))');
    const previous=one('SELECT * FROM wi_files WHERE id=? AND hash=?',id,f.hash);
    if(!previous){
      sql.exec('INSERT INTO wi_files VALUES(?,?,?,?,?,?,?,?)',id,f.hash,f.name,f.mime,f.section,f.size,now,op.imported?now:0);
      recordUploader(sql,id,f.hash,op.imported?'sync':op.role);
      for(let i=0;i<f.data.length;i+=524288)sql.exec('INSERT INTO wi_bytes VALUES(?,?,?,?)',id,f.hash,i,f.data.slice(i,i+524288));
    }
    return {saved:true,duplicate:!!previous,file:previous||one('SELECT * FROM wi_files WHERE id=? AND hash=?',id,f.hash)};
  }
  const file=ready&&one('SELECT * FROM wi_files WHERE id=? AND hash=?',id,hash);
  if(!file)fail(404,'此料號查無指定附件。');
  if(action==='ack'){
    if(!file.synced)sql.exec('UPDATE wi_files SET synced=? WHERE id=? AND hash=?',now,id,hash);
    return {ok:true,hash};
  }
  if(action!=='get')fail(400,'不支援的附件操作。');
  const remote=cloudStore(sql,{action:'cloudRead',id,hash});
  if(remote)return {file,remote};
  const data=[...sql.exec('SELECT b FROM wi_bytes WHERE id=? AND hash=? ORDER BY n',id,hash)].map(r=>r.b).join('');
  return {file,data};
}
async function bridgeRequest(request,env,org,url,cors){
  const action=url.searchParams.get('sync'),id=url.searchParams.get('material'),hash=url.searchParams.get('hash');
  const write=request.method==='POST';
  if(!['get','queue','ack','put'].includes(action)||write!==['ack','put'].includes(action)||
    (action!=='queue'&&!uuid.test(id))||(['get','ack'].includes(action)&&!fileKey(hash)))fail(400,'無效的同步操作。');
  const op={action,id,hash};
  if(action==='put'){
    const body=await request.json(),ref=await (await driveStore(env,org,{id})).json();
    op.file=await prepareFile(body);
    if(!ref||ref.sections[op.file.section-1]!==body.folder)fail(409,'Drive 分類資料夾不符。');
    op.imported=true;
  }
  const result=await wiInternal(env,org,op);
  if(result.remote)fail(409,'此附件已由雲端接管。');
  return respond(result,200,cors);
}

function driveStore(env,org,body){
  const ns=env.PRODUCTION_SCHEDULE_GUARD;
  return ns.get(ns.idFromName('erp-wi-drive:v1:'+org)).fetch('https://erp-internal/wi-drive',
    {method:'POST',body:JSON.stringify(body)});
}
const driveId=v=>typeof v==='string'&&/^[A-Za-z0-9_-]{15,100}$/.test(v);
function checkLinks(rows){
  const seen=new Set(),materials=new Set();
  for(const row of rows){
    if(!row||!uuid.test(row.id)||materials.has(row.id)||typeof row.sku!=='string'||!row.sku.trim()||row.sku.length>140||
       /^S-/i.test(row.sku.trim())||!Array.isArray(row.sections)||row.sections.length!==7)fail(400,'成品或圖檔分類格式錯誤。');
    materials.add(row.id);
    for(const key of [row.folder,...row.sections]){
      if(!driveId(key)||seen.has(key))fail(409,'資料夾識別碼重複或無效。');
      seen.add(key);
    }
  }
}
async function driveRequest(request,env,org,all,cors){
  let data={};
  if(request.method==='POST'){
    if(!request.headers.get('Content-Type')?.startsWith('application/json')||Number(request.headers.get('Content-Length'))>150000)fail(400,'索引格式錯誤。');
    try{data=await request.json()}catch{fail(400,'無法解析索引。')}
    if(!Array.isArray(data?.rows)||!data.rows.length||data.rows.length>100||!Number.isSafeInteger(data.expected))fail(400,'請核對索引版本及筆數。');
    checkLinks(data.rows);
    // Recheck against the active master, never trust an uploaded classification.
    const ids=data.rows.map(r=>r.id).join(',');
    const base='?organization_id=eq.'+encodeURIComponent(org)+'&archived_at=is.null&';
    const [mats,headers]=await Promise.all([
      all('/rest/v1/materials'+base+'id=in.('+ids+')&select=id,sku,material_type'),
      all('/rest/v1/bom_headers'+base+'parent_material_id=in.('+ids+')&select=id,parent_material_id')
    ]);
    const items=headers.length?await all('/rest/v1/bom_items?organization_id=eq.'+encodeURIComponent(org)+
      '&bom_header_id=in.('+headers.map(h=>h.id).join(',')+')&select=bom_header_id,component_material_id,quantity&order=id'):[];
    for(const r of data.rows){
      const m=mats.find(x=>x.id===r.id),h=unique(headers.filter(x=>x.parent_material_id===r.id));
      const parts=items.filter(x=>x.bom_header_id===h.id);
      if(m?.material_type!=='成品'||m.sku.trim().toUpperCase()!==r.sku.toUpperCase()||!parts.length||parts.some(p=>!(Number(p.quantity)>0)||p.component_material_id===r.id))
        fail(409,'成品或 BOM 有變更，請重新核對。');
    }
    data={expected:data.expected,rows:data.rows.map(({id,sku,folder,sections})=>({id,sku,folder,sections}))};
  }
  const response=await driveStore(env,org,data);
  return respond(await response.json(),response.status,cors);
}
export async function instructionDriveStorage(request,storage){
  try{
    const {id,rows,expected,internal}=await request.json();
    const sql=storage.sql;
    return respond(storage.transactionSync(()=>{
      const exists=[...sql.exec("SELECT 1 FROM sqlite_master WHERE type='table' AND name='wi_drive'")].length;
      if(internal)return internalStorage(sql,internal,exists);
      if(id){
        const r=exists&&[...sql.exec('SELECT body FROM wi_drive WHERE id=?',id)][0];
        return r?JSON.parse(r.body):null;
      }
      const saved=exists?[...sql.exec('SELECT body,version FROM wi_drive')]:[];
      const version=saved.reduce((v,r)=>Math.max(v,r.version),0);
      const map=new Map(saved.map(r=>{const v=JSON.parse(r.body);return [v.id,v]}));
      if(!rows)return {format:'wi-drive-v1',version,rows:[...map.values()]};
      checkLinks(rows);
      const changed=rows.filter(r=>{
        const prev=map.get(r.id);
        if(prev&&(prev.folder!==r.folder||prev.sections.join(',')!==r.sections.join(',')))fail(409,'既有資料夾不可覆蓋。');
        return !prev||prev.sku.toUpperCase()!==r.sku.toUpperCase();
      });
      if(!changed.length)return {version,updated:0};
      if(expected!==version)fail(409,'資料夾清單已有更新，請重新確認。');
      changed.forEach(r=>map.set(r.id,r));
      checkLinks([...map.values()]);
      if(!exists)sql.exec('CREATE TABLE wi_drive(id TEXT PRIMARY KEY, body TEXT NOT NULL, version INTEGER NOT NULL)');
      for(const r of changed)sql.exec('INSERT OR REPLACE INTO wi_drive VALUES (?,?,?)',r.id,JSON.stringify(r),version+1);
      return {version:version+1,updated:changed.length};
    }));
  }catch(e){return errorReply(e)}
}
async function readFile(env,org,id,hash,url){
  const {file,remote,data}=await wiInternal(env,org,{action:'get',id,hash});
  if(!remote)return {file,data};
  return {file,...await remoteBlock(env,remote,file,Number(url.searchParams.get('offset')||0),sha)};
}
export async function repairInstructionDrive(env,org,all){
  if(!env.ERP_WI_GOOGLE)return;
  const store=op=>wiInternal(env,org,op);
  const {jobs}=await store({action:'cloudQueue'});
  for(const {id,k} of jobs){
    try{
      const product=await readInstructionBom(all,org,id,false);
      if(product.id!==id||!product.canAuthor)throw Error();
      await transfer({env,store,product,retry:k});
    }catch{
      await store({action:'cloudDefer',id,k});
      console.warn('Instruction attachment pending verification');
    }
  }
}
export async function instructionRequest({request,env,cors,all,org,role,order,asOf,batch}){
  try{
    const url=new URL(request.url),write=request.method==='POST';
    const admin=!order&&canEdit(role);
    const feedback=url.searchParams.has('feedback');
    if(url.searchParams.has('drive')||url.searchParams.has('sync')){
      const bridge=request.headers.get('X-WI-Bridge');
      if(!admin||role!=='vic'||!bridge||!env.ERP_WI_BRIDGE_KEY||await digest(bridge)!==await digest(env.ERP_WI_BRIDGE_KEY.trim()))
        fail(403,'僅限已綁定的 Drive 同步服務。');
      if(url.searchParams.has('sync'))return await bridgeRequest(request,env,org,url,cors);
      if(url.pathname!=='/api/instructions'||role!=='vic'||order||feedback||!['GET','POST'].includes(request.method))fail(403,'僅 Vic 可同步指導書目錄。');
      if(url.searchParams.get('probe')==='1'){
        const id=url.searchParams.get('material');
        if(write||!uuid.test(id))fail(400,'請指定要查驗的成品。');
        const ref=await (await driveStore(env,org,{id})).json();
        if(!ref||ref.id!==id)fail(404,'尚無綁定目錄。');
        return respond(await verifyCloudBinding(env,ref),200,cors);
      }
      return await driveRequest(request,env,org,all,cors);
    }
    if(url.searchParams.has('session')){
      if(!admin)fail(403,'僅主管可使用管理入口。');
      return respond(await checkRoleProof(request,env,org,role,true),200,cors);
    }
    if(admin)await checkRoleProof(request,env,org,role,false);
    if(order&&canEdit(role)&&!feedback){
      try{await checkRoleProof(request,env,org,role,false);}
      catch(e){if(write||e.wiStatus!==403)throw e;role='production';}
    }
    if(url.pathname==='/api/instruction-tasks'){
      if(!feedback||!['GET','POST'].includes(request.method)||!['production','qc','warehouse','purchase'].includes(role))fail(403,'只開放指定部門處理指派事項。');
      return await feedbackRequest({request,env,cors,org,role,tasks:true});
    }
    const adopt=order&&write&&!feedback&&url.searchParams.has('adopt')&&canEdit(role)&&batch?.open&&order.erpStatus==='生產中';
    if((!admin&&write&&!adopt&&!(order&&feedback))||(!order&&!admin&&!['warehouse','purchase','qc'].includes(role)))fail(403,'此角色沒有指導書管理權限。');
    if(!['GET','POST'].includes(request.method))fail(405,'不支援此操作。');
    if(feedback&&!order)return await feedbackRequest({request,env,cors,org,role,all});
    if(feedback&&order&&!write){
      if(!uuid.test(order.productId))fail(409,'原單產品無法核對。');
      const product=unique(await all('/rest/v1/materials?organization_id=eq.'+encodeURIComponent(org)+'&notion_page_id=eq.'+order.productId+'&select=id,sku,name,unit'));
      return await feedbackRequest({request,env,cors,org,role,order,product});
    }
    if(url.searchParams.has('catalog')){
      if(!admin||write)fail(403,'僅主管可查閱指導書管理清單。');
      return respond(await catalogPage(url.searchParams.get('catalog').split(','),env,org,role,all),200,cors);
    }
    const key=order?order.productId:url.searchParams.get('material');
    const file=url.searchParams.get('file');
    if(file!==null&&(feedback||(!admin&&!order)||(!write&&!fileKey(file))||(write&&(!admin||file!=='upload'))))
      fail(403,'請從指導書開啟已核准的附件。');
    let command;
    if(write&&!feedback&&file===null){
      if(!request.headers.get('Content-Type')?.startsWith('application/json')||Number(request.headers.get('Content-Length'))>1300000)
        fail(400,'請檢查草稿格式與照片大小。');
      const raw=await request.text();
      if(raw.length>1300000)fail(413,'草稿過大，請減少照片。');
      try{command=JSON.parse(raw)}catch{fail(400,'無法解析草稿。')}
      if(adopt&&command?.kind!=='adopt')fail(403,'本批只允許確認換版。');
      if(!command?.op)fail(400,'缺少操作識別碼。');
    }
    const product=await readInstructionBom(all,org,key,!!order);
    const id=product.id;
    const binding=env.PRODUCTION_SCHEDULE_GUARD;
    const stub=binding.get(binding.idFromName('erp-wi:v1:'+org+':'+product.id));
    if(file!==null){
      if(!product.canAuthor)fail(409,'僅限有 BOM 的組裝成品。');
      if(admin){
        if(write&&Number(request.headers.get('Content-Length'))>8500000)fail(413,'單檔上限 6 MB。');
        if(!write)return respond(await readFile(env,org,id,file,url),200,cors);
        const body=await request.json();
        if(body?.pdfVersion!==undefined){
          if(!env.ERP_WI_GOOGLE)fail(503,'Drive 暫時未連線，請稍後再歸檔。');
          const n=body.pdfVersion;
          if(!Number.isSafeInteger(n)||n<1||!['start','part'].includes(body.phase))fail(400,'請核對 PDF 核准版號。');
          const probe=await stub.fetch('https://erp-internal/instructions',{method:'POST',body:JSON.stringify({mode:'manage',role,product,summary:true})});
          const {active}=await probe.json();
          if(!probe.ok||active?.n!==n||active.bom!==product.fingerprint)fail(409,'核准版或 BOM 已變更，請重開指導書核對。');
          if(body.phase==='start'){
            body.section=7;
            body.name='WI-'+product.sku.replace(/[^a-zA-Z0-9\u3400-\u9fff()_.-]/g,'_').slice(0,72)+'-V'+n+'.pdf';
            if(typeof body.data!=='string'||!body.data.startsWith('JVBERi0'))fail(400,'無法確認 PDF 格式。');
          }
          return respond(await transfer({env,store:op=>wiInternal(env,org,op),product,body,prepareFile,sha,digest,role,pdfKey:await pdfKeyFor(id,n)}),200,cors);
        }
        if(env.ERP_WI_GOOGLE){
          if(!['start','part'].includes(body?.phase))fail(409,'上傳方式已更新，請重新整理後再選檔。');
          return respond(await transfer({env,store:op=>wiInternal(env,org,op),product,body,prepareFile,sha,digest,role}),200,cors);
        }
        if(body?.phase)fail(503,'雲端上傳暫時停用，請保留原檔。');
        return respond(await wiInternal(env,org,{action:'put',id,role,file:await prepareFile(body)}),200,cors);
      }
    }
    if(admin&&command?.kind==='draft'&&command.doc?.files!==undefined){
      const keys=command.doc.files;
      if(!Array.isArray(keys)||keys.length>30||!keys.every(fileKey)||new Set(keys).size!==keys.length)fail(400,'請重新選擇附件，最多 30 個。');
      if(keys.length){
        const {files}=await wiInternal(env,org,{action:'list',id});
        command.doc.files=keys.map(hash=>{
          const f=files.find(r=>r.hash===hash);
          if(!f)fail(409,'附件與此料號不符。');
          return {hash,name:f.name,mime:f.mime,size:f.size};
        });
      }
    }
    const response=await stub.fetch('https://erp-internal/instructions',{method:'POST',body:JSON.stringify({
      mode:admin?'manage':'read',role,product,command,asOf,batch,orderId:order?.id,revision:admin?Number(url.searchParams.get('v')):0
    })});
    const result=await response.json();
    if(!response.ok)return respond(result,response.status,cors);
    if(feedback)return await feedbackRequest({request,env,cors,org,role,order,product,batch,current:result.current});
    if(write)return respond(result,200,cors);
    if(file!==null){
      if(!order||!result.current?.doc?.files?.some(f=>f.hash===file)||String(result.current.n)!==url.searchParams.get('version'))
        fail(403,'此附件不在工單的現行核准版，請重新開啟工單。');
      const {file:meta,...attachment}=await readFile(env,org,id,file,url);
      return respond({...attachment,hash:file,version:result.current.n,orderId:order.id},200,cors);
    }
    if(order&&order.erpStatus!=='生產中')result.candidate=null;
    if(admin&&product.canAuthor){
      try{
        const ref=await driveStore(env,org,{id:product.id});
        if(!ref.ok)throw Error();
        result.drive=await ref.json();
        if(env.ERP_WI_GOOGLE)result.cloud=true;
        if(result.drive)result.files=(await wiInternal(env,org,{action:'list',id})).files;
        if(result.current?.kind==='publish'){
          result.pdf=await wiInternal(env,org,{action:'cloudPdfReceipt',id,k:await pdfKeyFor(id,result.current.n)});
        }
      }catch{result.driveError=true;}
    }
    return respond({...result,batch,product,editable:admin,orderId:order?.id||null,orderProductId:order?.productId||null,asOf:asOf||null},200,cors);
  }catch(e){return errorReply(e,cors)}
}
