const assert=require('node:assert/strict'),{test}=require('node:test');
const {randomUUID:id,createHash}=require('node:crypto');
const fixture=require('./instructions.cjs');
const sha=b=>createHash('sha256').update(b).digest('hex');
function fakeDrive(f,row){
  const root=id(),send=global.fetch, files=new Map(),sessions=new Map();
  const state={files,root,sessions};
  f.env.ERP_WI_GOOGLE=JSON.stringify({root,client_id:'qa',client_secret:'test',refresh_token:'qa'});
  global.fetch=async(url,o={})=>{
    const u=new URL(url);
    if(u.origin==='https://oauth2.googleapis.com'){
      assert.equal(o.redirect,'manual');
      if(state.redirect)return Response.redirect('https://wrong.invalid/',307);
      return Response.json({access_token:'qa-secret'});
    }
    if(u.hostname!=='www.googleapis.com')return send(url,o);
    assert.equal(o.headers.Authorization,'Bearer qa-secret');
    if(u.pathname.endsWith('generateIds'))return Response.json({ids:[id()]});
    const key=u.pathname.split('/').at(-1);
    if(o.method==='POST'){
      const file=JSON.parse(o.body);
      assert.ok(row.sections.includes(file.parents[0]));
      sessions.set(file.id,{file,data:Buffer.alloc(0),size:Number(o.headers['X-Upload-Content-Length'])});
      return new Response('',{headers:{Location:'https://www.googleapis.com/upload/drive/v3/files?upload_id='+file.id}});
    }
    if(o.method==='PUT'){
      const k=u.searchParams.get('upload_id'),s=sessions.get(k);
      if(!s)return new Response('',{status:410});
      const b=Buffer.from(o.body);
      if(b.length){
        if(state.fail){state.fail=false;throw Error('connection lost')}
        assert.equal(o.headers['Content-Range'],'bytes '+s.data.length+'-'+(s.data.length+b.length-1)+'/'+s.size);
        s.data=Buffer.concat([s.data,b]);
        if(s.data.length===s.size){
          files.set(k,{...s.file,headRevisionId:id(),sha256Checksum:sha(s.data),trashed:false,size:s.size});
          if(state.lost){state.lost=false;throw Error('lost receipt')}
          return Response.json({id:k});
        }
      }
      return new Response(null,{status:308,headers:s.data.length?{Range:'bytes=0-'+(s.data.length-1)}:{}});
    }
    if(u.pathname.includes('/revisions/')){
      const k=u.pathname.split('/').at(-3),s=sessions.get(k);
      assert.equal(key,files.get(k).headRevisionId);
      const [lo,hi]=o.headers.Range.slice(6).split('-').map(Number);
      return new Response(s.data.subarray(lo,hi+1),{status:206,headers:{'Content-Range':'bytes '+lo+'-'+hi+'/'+s.size}});
    }
    if(key===row.folder||row.sections.includes(key)){
      const n=row.sections.indexOf(key);
      return Response.json({id:key,name:n<0?row.sku:['01 成品照片','02 爆炸圖','03 前置作業','04 組裝步驟','05 品檢標準','06 教學影片','07 正式核准版'][n],trashed:false,
        parents:[state.moved?'wrong':n<0?root:row.folder],capabilities:{canAddChildren:true},mimeType:'application/vnd.google-apps.folder'});
    }
    return files.has(key)?Response.json(files.get(key)):new Response('',{status:404});
  };
  return state;
}
module.exports=fakeDrive;
if(require.main===module)test('approved PDF requires a live matching edition, only one verified archive per product version',async t=>{
  const f=await fixture();t.after(f.close);
  const row={id:f.parent.id,sku:f.parent.sku,folder:id(),sections:Array.from({length:7},()=>id())};
  await f.call('/api/instructions?drive=1','vic',{expected:0,rows:[row]});
  const drive=fakeDrive(f,row);
  const request=(text='%PDF-1.4\n%synthetic\n%%EOF')=>{
    const b=Buffer.from(text);
    return {phase:'start',pdfVersion:2,section:1,name:'draft.pdf',parts:[sha(b)],size:b.length,data:b.toString('base64')};
  };
  const send=(body,status=200,role='manager')=>f.call(f.path+'&file=upload',role,body,status);
  await f.call(f.path,'vic',await f.command('draft'));
  await send(request(),409);
  await f.call(f.path,'manager',await f.command('publish'));
  await send(request(),403,'production');
  await send({...request(),pdfVersion:1},409);
  await send(request('not a valid header'),400);
  f.line.quantity=0.01;await send(request(),409);f.line.quantity=0.0085;
  assert.equal(drive.files.size,0);
  const {file}=await send(request());
  assert.equal(file.section,7);assert.equal(file.name,'WI-'+row.sku+'-V2.pdf');
  assert.equal([...drive.files.values()][0].parents[0],row.sections[6]);
  const retry=await send(request('%PDF-1.4\n%re-rendered on another device\n%%EOF'),200,'vic');
  assert.ok(retry.duplicate);assert.equal(retry.file.hash,file.hash);
  assert.equal((await f.call(f.path,'manager')).pdf.hash,file.hash);
  const [p]=(await f.call('/api/instructions?catalog='+f.parent.id)).rows;
  assert.equal(p.files.count,0);assert.equal(p.last.kind,'publish');
  assert.equal((await f.call(f.floor,'production')).pdf,undefined);
  await f.call(f.floor+'&file='+file.hash+'&offset=0','production',null,403);
  await f.call(f.path,'manager',await f.command('withdraw'));
  await send(request(),409);
  assert.equal(drive.files.size,1);
});
if(require.main===module)test('direct cloud upload: identity, resume, lost receipt, scheduled reconciliation, immutable approved download',async t=>{
  const f=await fixture();t.after(f.close);
  const row={id:f.parent.id,sku:f.parent.sku,folder:id(),sections:Array.from({length:7},()=>id())};
  await f.call('/api/instructions?drive=1','vic',{expected:0,rows:[row]});
  const drive=fakeDrive(f,row);
  const probe='/api/instructions?drive=1&probe=1&material='+row.id;
  await f.call(probe,'production',null,403);
  drive.redirect=true;
  await f.call(probe,'vic',null,503);
  drive.redirect=false;
  assert.deepEqual(await f.call(probe,'vic'),{cloud:true,id:row.id,verifiedSections:7});
  assert.equal(drive.files.size,0);
  const N=1048576,data=Buffer.concat([Buffer.from('%PDF-1.7\n'),Buffer.alloc(6*N,5)]);
  const blocks=Array.from({length:7},(_,i)=>data.subarray(i*N,(i+1)*N));
  const start={phase:'start',size:data.length,name:'測試.pdf',parts:blocks.map(sha),section:2,data:blocks[0].toString('base64')};
  const send=(body,status=200,role='manager')=>f.call(f.path+'&file=upload',role,body,status);
  await send(start,403,'production');
  await send({...start,parts:[...start.parts].reverse()},400);
  drive.moved=true;await send(start,409);drive.moved=false;
  const r=await send(start);
  assert.equal(r.offset,N);
  assert.equal((await send(start)).offset,N);
  assert.equal((await f.call(f.path)).files.length,0);
  const part=i=>({phase:'part',offset:i*N,k:r.k,data:blocks[i].toString('base64')});
  await send({...part(1),data:start.data},409);
  drive.fail=true;await send(part(1),503);
  const repair=()=>f.worker.scheduled({cron:'7,37 * * * *'},f.env);
  await repair();
  assert.equal((await send(start)).offset,N*2);
  for(let i=2;i<6;i++)assert.equal((await send(part(i))).offset,(i+1)*N);
  drive.lost=true;await send(part(6),503);
  assert.equal(drive.files.size,1);
  assert.equal((await f.call(f.path)).files.length,0);
  await repair();await repair();
  const got=await f.call(f.path);
  assert.equal(got.files.length,1);
  const file=got.files[0];
  assert.ok(file.synced);assert.equal(file.hash,sha(data));
  assert.equal((await send(start)).duplicate,true);
  assert.equal((await send(start,200,'vic')).duplicate,true);
  const [progress]=(await f.call('/api/instructions?catalog='+f.parent.id)).rows;
  assert.deepEqual([progress.stage,progress.last.actor,progress.files.count,progress.files.photos],['materials','manager',1,0]);
  assert.equal(drive.sessions.size,1);
  const floor=f.floor+'&version=2&file='+file.hash;
  await f.call(floor,'production',null,403);
  await f.call(f.path,'manager',await f.command('draft',{doc:{...f.doc,files:[file.hash]}}));
  await f.call(f.path,'vic',await f.command('publish'));
  const result=[];
  for(let i=0;i<blocks.length;i++){
    const b=await f.call(floor+'&offset='+i*N,'production');
    assert.equal(b.hash,file.hash);assert.equal(b.next,Math.min((i+1)*N,data.length));
    result.push(Buffer.from(b.data,'base64'));
  }
  assert.equal(sha(Buffer.concat(result)),file.hash);
  await f.call(f.path,'vic',await f.command('withdraw'));
  await f.call(floor,'production',null,403);
});
