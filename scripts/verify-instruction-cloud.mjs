// Real Drive round trip, isolated from the ERP database and all actual SKU folders.
import {DatabaseSync} from 'node:sqlite';
import {createHash,randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {transfer,cloudStore,remoteBlock} from '../erp-instruction-cloud.mjs';
const sha=b=>createHash('sha256').update(b).digest('hex');
const digest=o=>sha(JSON.stringify(o));
export async function verifyCloud(credentials,access){
  const api='https://www.googleapis.com/drive/v3/files';
  const headers={Authorization:'Bearer '+access,'Content-Type':'application/json'};
  const tag=randomUUID(),sku='QA-ERP-'+tag.slice(0,8),id=randomUUID();
  const folder=async(name,parent)=>{
    const r=await fetch(api+'?fields=id,parents,appProperties',{method:'POST',headers,redirect:'error',
      body:JSON.stringify({name,parents:[parent],mimeType:'application/vnd.google-apps.folder',appProperties:{erpTest:tag}})});
    assert.ok(r.ok);
    const d=await r.json();
    assert.equal(d.appProperties.erpTest,tag);assert.deepEqual(d.parents,[parent]);return d.id;
  };
  const db=new DatabaseSync(':memory:');
  const sql={exec:(q,...args)=>db.prepare(q).all(...args)};
  const store=op=>{
    db.exec('BEGIN');
    try{const r=cloudStore(sql,op);db.exec('COMMIT');return r}
    catch(e){db.exec('ROLLBACK');throw e}
  };
  const env={ERP_WI_GOOGLE:JSON.stringify(credentials)};
  const root=await folder(sku,credentials.root);
  const original=globalThis.fetch;
  let step='分類建立';
  try{
    const section=await folder('01 成品照片',root);
    db.exec('CREATE TABLE wi_drive(id TEXT PRIMARY KEY,body TEXT)');
    sql.exec('INSERT INTO wi_drive VALUES(?,?)',id,JSON.stringify({id,sku,folder:root,sections:[section]}));
    const data=Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64'),Buffer.alloc(6291456),Buffer.from(tag)]);
    const name='QA-only.png',mime='image/png',N=1048576;
    const parts=Array.from({length:Math.ceil(data.length/N)},(_,i)=>data.subarray(i*N,(i+1)*N));
    const start={phase:'start',name,section:1,size:data.length,data:parts[0].toString('base64'),parts:parts.map(sha)};
    const send=(body,retry)=>transfer({env,store,product:{id,sku},body,retry,sha,digest,prepareFile:()=>({hash:sha(parts[0]),size:N,mime})});
    let dropped=false;
    globalThis.fetch=async(url,options)=>{
      const res=await original(url,options);
      if(!res.ok&&![308,404].includes(res.status))console.log('Drive 檢查',options.method||'GET',res.status);
      if(options.method==='PUT'&&res.ok&&!dropped){dropped=true;throw Error('QA lost final receipt')}
      return res;
    };
    step='首段';
    const r=await send(start);
    assert.equal(r.offset,N);
    step='重選原檔';
    assert.equal((await send(start)).offset,N);
    for(let i=1;i<parts.length;i++){
      step='分段 '+(i+1);
      const result=send({phase:'part',k:r.k,offset:i*N,data:parts[i].toString('base64')});
      if(i===parts.length-1)await assert.rejects(result,/QA lost final receipt/);
      else assert.equal((await result).offset,(i+1)*N);
    }
    step='遺失回執補查';
    const saved=await send(null,r.k);
    assert.equal(saved.file.hash,sha(data));assert.ok(saved.file.synced);
    assert.equal((await send(start)).duplicate,true);
    const file=store({action:'cloudRead',id,hash:saved.file.hash});
    step='讀回核對';
    const read=createHash('sha256');
    for(let i=0;i<parts.length;i++){
      const part=await remoteBlock(env,file,saved.file,i*N,sha);
      read.update(Buffer.from(part.data,'base64'));
    }
    assert.equal(read.digest('hex'),sha(data));
    const q=new URLSearchParams({q:"'"+section+"' in parents and trashed = false",fields:'files(id)'});
    const list=await (await original(api+'?'+q,{headers,redirect:'error'})).json();
    assert.deepEqual(list.files.map(f=>f.id),[file.remote]);
    console.log('Drive 實測通過，7 段續傳、遺失回執、補查、重試僅 1 份，完整讀回 SHA-256 一致。');
  }catch(e){
    console.log('測試停止於',step,e.wiStatus||e.code||e.name);throw e;
  }finally{
    globalThis.fetch=original;db.close();
    const item=await (await original(api+'/'+root+'?fields=appProperties,name,parents',{headers,redirect:'error'})).json();
    if(item.name!==sku||item.appProperties?.erpTest!==tag||item.parents?.[0]!==credentials.root)throw Error('Test folder mismatch');
    const r=await original(api+'/'+root+'?fields=trashed',{method:'PATCH',headers,redirect:'error',body:'{"trashed":true}'});
    assert.ok(r.ok&&(await r.json()).trashed);console.log('已移至垃圾桶，僅本輪專用測試目錄。');
  }
}
