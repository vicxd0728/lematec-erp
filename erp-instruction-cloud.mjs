// Only called from ERP after session, role, material and BOM checks.
// One pending chunk per upload. Never expose the resumable URL or OAuth grant.
const chunk=1024*1024;
const bad=(wiStatus,message)=>{throw Object.assign(Error(message),{wiStatus})};
const key=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const gid=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{10,200}$/.test(s);
const base='https://www.googleapis.com/drive/v3/';
const fields='id,trashed,parents,size,mimeType,sha256Checksum,headRevisionId,appProperties';
const sections=['01 成品照片','02 爆炸圖','03 前置作業','04 組裝步驟','05 品檢標準','06 教學影片','07 正式核准版'];
const check=()=>bad(409,'Drive 資料夾或檔案已變動，請主管核對原目錄，勿重複上傳。');
const unavailable=()=>bad(503,'Drive 暫時無法確認，請稍後重選同一檔案續傳。');
function config(env){
  let c;
  try{c=JSON.parse(env.ERP_WI_GOOGLE)}catch{}
  if(!c?.client_id||!c.client_secret||!c.refresh_token||!gid(c.root))unavailable();
  return c;
}
let cached;
async function google(env){
  const c=config(env);
  if(!cached||cached.source!==env.ERP_WI_GOOGLE||cached.until<Date.now()){
    // workerd accepts only manual/follow. Reject all redirects before reading any token.
    const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'manual',signal:AbortSignal.timeout(9000),
      body:new URLSearchParams({grant_type:'refresh_token',client_id:c.client_id,client_secret:c.client_secret,refresh_token:c.refresh_token})});
    const t=r.ok&&await r.json();
    if(!t?.access_token)bad(503,'Google Drive 授權無法使用，請主管檢查雲端連線。');
    cached={source:env.ERP_WI_GOOGLE,token:t.access_token,until:Date.now()+Math.max(0,Number(t.expires_in||300)-120)*1000};
  }
  const token=cached.token;
  return async(path,opts={})=>{
    const url=new URL(path,base);
    if(url.origin!=='https://www.googleapis.com'||url.username||url.password||
        !(url.pathname.startsWith('/drive/v3/files')||url.pathname==='/upload/drive/v3/files'))check();
    const r=await fetch(url,{...opts,headers:{...opts.headers,Authorization:'Bearer '+token},redirect:'manual',signal:AbortSignal.timeout(20000)});
    if(r.status===401){cached=null;unavailable()}
    if(r.status===403)bad(503,'公司 Drive 無法存取這個分類，請主管確認資料夾權限與容量。');
    return r;
  };
}
async function json(r){
  if(!r.ok)unavailable();
  return r.json();
}
async function verifyTarget(g,root,ref,n){
  await Promise.all([[ref.folder,root,ref.sku],[ref.sections[n-1],ref.folder,sections[n-1]]].map(async([id,parent,name])=>{
    const d=await json(await g('files/'+id+'?fields=id,name,trashed,mimeType,parents,capabilities(canAddChildren)'));
    if(d.id!==id||d.name!==name||d.trashed!==false||d.mimeType!=='application/vnd.google-apps.folder'||
        d.parents?.length!==1||d.parents[0]!==parent||!d.capabilities?.canAddChildren)check();
  }));
}
export async function verifyCloudBinding(env,ref){
  if(!env.ERP_WI_GOOGLE||!ref||ref.sections?.length!==7)unavailable();
  const g=await google(env),root=config(env).root;
  for(let i=1;i<=7;i++)await verifyTarget(g,root,ref,i);
  return {cloud:true,id:ref.id,verifiedSections:7};
}
// Keep attribution separate so older wi_files rows and sync consumers stay compatible.
export function recordUploader(sql,id,hash,role,generated=false){
  sql.exec('CREATE TABLE IF NOT EXISTS wi_file_origin(id TEXT,hash TEXT,actor TEXT,PRIMARY KEY(id,hash))');
  const actor=generated?'pdf':['vic','manager','sync'].includes(role)?role:'unknown';
  sql.exec('INSERT OR IGNORE INTO wi_file_origin VALUES(?,?,?)',id,hash,actor);
}
export function cloudStore(sql,op){
  const {action,id,k,lease}=op, now=Date.now();
  const run=(q,...a)=>sql.exec(q,...a),one=(q,...a)=>[...run(q,...a)][0];
  if(action==='cloudRead'){
    if(!one("SELECT 1 FROM sqlite_master WHERE name='wi_remote'"))return null;
    return one('SELECT * FROM wi_remote WHERE id=? AND hash=?',id,op.hash)||null;
  }
  if(action==='cloudPdfReceipt'){
    if(!one("SELECT 1 FROM sqlite_master WHERE name='wi_transfer'"))return null;
    const row=one('SELECT meta FROM wi_transfer WHERE id=? AND k=?',id,k);
    const hash=row&&JSON.parse(row.meta).done;
    if(!hash)return null;
    const file=one('SELECT * FROM wi_files WHERE id=? AND hash=?',id,hash);
    if(file?.section!==7||file.mime!=='application/pdf'||!file.synced)check();
    return file;
  }
  run('CREATE TABLE IF NOT EXISTS wi_transfer(k TEXT PRIMARY KEY,id TEXT,meta TEXT,locked TEXT,until_ms INTEGER,updated INTEGER)');
  run('CREATE TABLE IF NOT EXISTS wi_pending(k TEXT PRIMARY KEY,data TEXT)');
  run('CREATE TABLE IF NOT EXISTS wi_remote(id TEXT,hash TEXT,remote TEXT,revision TEXT,parts TEXT,PRIMARY KEY(id,hash))');
  run('CREATE TABLE IF NOT EXISTS wi_files(id TEXT,hash TEXT,name TEXT,mime TEXT,section INTEGER,size INTEGER,created INTEGER,synced INTEGER,PRIMARY KEY(id,hash))');
  if(action==='cloudQueue'){
    run('DELETE FROM wi_transfer WHERE updated<? AND instr(meta,?)=0 AND NOT EXISTS (SELECT 1 FROM wi_pending WHERE wi_pending.k=wi_transfer.k)',now-8*86400000,'"done":');
    return {jobs:[...run('SELECT t.k,t.id FROM wi_transfer t JOIN wi_pending p ON t.k=p.k WHERE until_ms<? ORDER BY updated LIMIT 3',now)]};
  }
  if(action==='cloudDefer'){
    run('UPDATE wi_transfer SET updated=? WHERE k=? AND id=? AND until_ms<=?',now,k,id,now);
    return {ok:true};
  }
  const row=one('SELECT * FROM wi_transfer WHERE k=? AND id=?',k,id);
  const prev=row&&JSON.parse(row.meta);
  if(action==='cloudClaim'){
    const ref=JSON.parse(one('SELECT body FROM wi_drive WHERE id=?',id)?.body||'null');
    if(!ref||!op.sku||!ref.sku||op.sku.toUpperCase()!==ref.sku.toUpperCase())check();
    if(prev?.done)return {saved:true,duplicate:true,file:one('SELECT * FROM wi_files WHERE id=? AND hash=?',id,prev.done)};
    if(prev&&op.start?.pdfVersion&&JSON.stringify(prev.parts)!==JSON.stringify(op.start.parts))
      bad(409,'此版本已從另一個裝置開始歸檔，請回原裝置續傳。');
    if(!prev&&!op.start)bad(409,'請重選原始檔案續傳。');
    const m=prev||op.start;
    if(op.start&&op.start.section!==m.section)bad(409,'相同附件正在另一個分類傳送，請選原分類續傳。');
    if(row?.until_ms>now)bad(423,'這個附件還在處理，請稍候。');
    run('INSERT OR REPLACE INTO wi_transfer VALUES(?,?,?,?,?,?)',k,id,JSON.stringify(m),lease,now+120000,now);
    return {m,ref,pending:one('SELECT data FROM wi_pending WHERE k=?',k)?.data};
  }
  if(!row||row.locked!==lease)bad(409,'傳送狀態已更新，請重選原檔核對。');
  if(action==='cloudStage'){
    run('INSERT INTO wi_pending VALUES(?,?)',k,op.data);
    return {ok:true};
  }
  if(action==='cloudDone'){
    const f=op.file,existing=one('SELECT * FROM wi_files WHERE id=? AND hash=?',id,f.hash);
    if(!existing){
      run('INSERT INTO wi_files VALUES(?,?,?,?,?,?,?,?)',id,f.hash,f.name,f.mime,f.section,f.size,now,now);
      run('INSERT INTO wi_remote VALUES(?,?,?,?,?)',id,f.hash,f.remote,f.revision,JSON.stringify(prev.parts));
      recordUploader(sql,id,f.hash,prev.uploader,!!prev.pdfVersion);
    }
    run('DELETE FROM wi_pending WHERE k=?',k);
    run('UPDATE wi_transfer SET meta=?,locked=NULL,until_ms=0,updated=? WHERE k=?',JSON.stringify({done:f.hash}),now,k);
    return {saved:true,duplicate:!!existing,file:existing||one('SELECT * FROM wi_files WHERE id=? AND hash=?',id,f.hash)};
  }
  if(action==='cloudSave'){
    if(op.clear)run('DELETE FROM wi_pending WHERE k=?',k);
    run('UPDATE wi_transfer SET meta=?,until_ms=?,updated=? WHERE k=?',JSON.stringify(op.m),op.release?0:now+120000,now,k);
    return {ok:true};
  }
  bad(400,'傳送動作無效。');
}
function bytes(data){
  const s=atob(data),a=new Uint8Array(s.length);
  for(let i=0;i<s.length;i++)a[i]=s.charCodeAt(i);
  return a;
}
const rangeEnd=r=>{
  const range=r.headers.get('Range');
  if(!range)return 0;
  const a=/^bytes=0-(\d+)$/.exec(range);
  if(!a)unavailable();
  return Number(a[1])+1;
};
export async function transfer({env,store,product,body,prepareFile,sha,digest,retry,pdfKey,role}){
  const id=product.id,sku=product.sku;
  let start,k=retry||body?.k;
  if(!retry&&body?.phase==='start'){
    const {name,section,size,parts,data}=body;
    if(!Number.isSafeInteger(size)||size<12||!Array.isArray(parts)||parts.length!==Math.ceil(size/chunk)||
        parts.length>16384||!parts.every(key))bad(400,'請確認檔案完整，單檔最大 16 GB。');
    const first=await prepareFile({name,section,data});
    if(first.size!==Math.min(size,chunk)||first.hash!==parts[0])bad(400,'第一段內容不符，請重選原檔。');
    k=pdfKey||await digest([id,size,parts]);
    start={name,section,size,parts,mime:first.mime,offset:0,uploader:role||'unknown'};
    if(pdfKey)start.pdfVersion=body.pdfVersion;
  }
  if(pdfKey&&k!==pdfKey)check();
  if(!key(k))bad(400,'請重新選取檔案。');
  const lease=crypto.randomUUID();
  const act=(action,params={})=>store({action:'cloud'+action,id,k,lease,...params});
  const claim=await act('Claim',{start,sku});
  if(claim.saved)return claim;
  const {m,ref}=claim;
  if(!retry&&!!m.pdfVersion!==!!pdfKey){
    await act('Save',{m,release:true});
    check();
  }
  const parent=ref.sections[m.section-1];
  const receipt=()=>({k,offset:m.offset,total:m.size});
  let finished=false,clear=false;
  try{
    const g=await google(env);
    if(!m.url||claim.pending||m.offset+chunk>=m.size)await verifyTarget(g,config(env).root,ref,m.section);
    if(!m.remote){
      const ids=await json(await g('files/generateIds?count=1&space=drive'));
      if(!gid(ids.ids?.[0]))unavailable();
      m.remote=ids.ids[0];
      await act('Save',{m});
    }
    const done=async()=>{
      const f=await json(await g('files/'+m.remote+'?fields='+fields));
      if(f.id!==m.remote||f.trashed!==false||f.parents?.length!==1||f.parents[0]!==parent||
          f.appProperties?.erpUpload!==k||f.mimeType!==m.mime||Number(f.size)!==m.size||!gid(f.headRevisionId)||
          !key(f.sha256Checksum)||(m.parts.length===1&&f.sha256Checksum!==m.parts[0]))check();
      await verifyTarget(g,config(env).root,ref,m.section);
      const result=await act('Done',{file:{remote:m.remote,revision:f.headRevisionId,name:m.name,
        size:m.size,mime:m.mime,section:m.section,hash:f.sha256Checksum}});
      finished=true;
      return result;
    };
    let data=claim.pending;
    if(!data){
      if(retry)return receipt();
      const offset=start?0:body.offset;
      if(offset<m.offset)return receipt();
      if(offset!==m.offset||typeof body.data!=='string'||body.data.length>1398104)bad(400,'傳送順序錯誤，請重選原檔。');
      let block;try{block=bytes(body.data)}catch{bad(400,'檔案無法解析。')}
      if(block.length!==Math.min(chunk,m.size-offset)||await sha(block)!==m.parts[offset/chunk])bad(409,'檔案內容已變更，請重選原檔。');
      data=body.data;
      await act('Stage',{data});
    }
    let pos=m.offset;
    if(claim.pending){
      const file=await g('files/'+m.remote+'?fields=id');
      if(file.ok)return await done();
      if(file.status!==404)unavailable();
      if(m.url){
        const probe=await g(m.url,{method:'PUT',headers:{'Content-Range':'bytes */'+m.size},body:new Uint8Array(0)});
        if(probe.ok)return await done();
        if(probe.status===308)pos=rangeEnd(probe);
        else if([404,410].includes(probe.status)){m.url=null;pos=0;}
        else unavailable();
      }
    }
    if(pos<m.offset){
      m.offset=0;m.url=null;clear=true;
      return receipt();
    }
    if(!m.url){
      const r=await g('/upload/drive/v3/files?uploadType=resumable&keepRevisionForever=true&fields=id',{
        method:'POST',headers:{'Content-Type':'application/json','X-Upload-Content-Length':String(m.size),'X-Upload-Content-Type':m.mime},
        body:JSON.stringify({id:m.remote,name:m.name,mimeType:m.mime,parents:[parent],appProperties:{erpUpload:k}})});
      if(r.status===409)return await done();
      if(!r.ok||!r.headers.get('Location'))unavailable();
      m.url=r.headers.get('Location');
      await act('Save',{m});
    }
    const end=Math.min(m.size,m.offset+chunk);
    if(pos>end)check();
    if(pos<end){
      const result=await g(m.url,{method:'PUT',headers:{'Content-Type':m.mime,'Content-Range':'bytes '+pos+'-'+(end-1)+'/'+m.size},
        body:bytes(data).subarray(pos-m.offset)});
      if(result.ok)return await done();
      if(result.status!==308||rangeEnd(result)!==end)unavailable();
    }
    if(end===m.size)return await done();
    m.offset=end;clear=true;
    return receipt();
  }finally{
    if(!finished)await act('Save',{m,release:true,clear});
  }
}
export async function remoteBlock(env,remote,file,offset,sha){
  if(!Number.isSafeInteger(offset)||offset<0||offset%chunk||offset>=file.size)bad(400,'附件分段無效。');
  const g=await google(env),end=Math.min(offset+chunk,file.size)-1;
  const r=await g('files/'+remote.remote+'/revisions/'+remote.revision+'?alt=media',{headers:{Range:'bytes='+offset+'-'+end}});
  if(!(r.status===206&&r.headers.get('Content-Range')==='bytes '+offset+'-'+end+'/'+file.size)&&
    !(offset===0&&end+1===file.size&&r.status===200))check();
  const part=new Uint8Array(await r.arrayBuffer());
  if(part.length!==end+1-offset||await sha(part)!==JSON.parse(remote.parts)[offset/chunk])check();
  let s='';
  for(let i=0;i<part.length;i+=16384)s+=String.fromCharCode(...part.subarray(i,i+16384));
  return {data:btoa(s),offset,next:end+1,total:file.size};
}
