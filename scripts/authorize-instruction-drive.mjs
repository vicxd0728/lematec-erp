// One-time setup ONLY. No file uploads, refresh-token files or resident process.
// node scripts/authorize-instruction-drive.mjs <dedicated-desktop-client.json> <owner-email> <root-id> <index.json> [--install]
import {createServer} from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
const [clientPath,email,root,indexPath,option]=process.argv.slice(2);
const fail=s=>{throw Object.assign(Error(s),{safe:true})};
const rand=()=>randomBytes(36).toString('base64url');
const valid=s=>typeof s==='string'&&/^[a-zA-Z0-9_-]{15,100}$/.test(s);
async function setup(){
  const pick=/^--pick=(\d+):(\d+)$/.exec(option||'');
  if(!clientPath||!email?.includes('@')||!valid(root)||!indexPath||(option&&option!=='--install'&&!pick))fail('請提供專用桌面用戶端、公司帳號、專區 ID 與目錄索引。');
  const {installed:c}=JSON.parse(readFileSync(clientPath,'utf8'));
  if(!c?.client_id?.endsWith('.apps.googleusercontent.com')||!c.client_secret)fail('需要指導書專用的桌面 OAuth 用戶端。');
  const rows=Object.values(JSON.parse(readFileSync(indexPath,'utf8')));
  if(!rows.length||rows.some(r=>!valid(r.folder)||Object.values(r.children||{}).length!==7||!Object.values(r.children).every(valid)))fail('原始目錄索引無法核對。');
  const allIds=[root,...rows.flatMap(r=>[r.folder,...Object.values(r.children)])];
  if(new Set(allIds).size!==allIds.length)fail('選取清單重複。');
  const ids=pick?allIds.slice(Number(pick[1]),Number(pick[2])):[];
  if(pick&&!ids.length)fail('目錄選取範圍錯誤。');
  const state=rand(),verifier=rand();
  let selected=[];
  let receive;
  const code=new Promise(resolve=>{receive=resolve});
  const server=createServer((req,res)=>{
    const u=new URL(req.url,'http://127.0.0.1');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','text/plain; charset=utf-8');
    res.setHeader('Referrer-Policy','no-referrer');
    if(req.headers.host!=='127.0.0.1:'+server.address().port){res.writeHead(403);res.end();return;}
    if(req.method==='GET'&&u.pathname==='/start'){
      res.writeHead(302,{Location:url.href});res.end();return;
    }
    if(req.method!=='GET'||u.pathname!=='/'||u.searchParams.get('state')!==state){res.statusCode=400;res.end('無效要求');return;}
    selected=(u.searchParams.get('picked_file_ids')||'').split(',').filter(Boolean);
    receive(u.searchParams.get('code'));res.end('已收到 Google 回應，請回 ERP 維護端查看核對結果。');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const redirect_uri='http://127.0.0.1:'+server.address().port+'/';
  const scope='https://www.googleapis.com/auth/drive.file';
  const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search=new URLSearchParams({client_id:c.client_id,redirect_uri,response_type:'code',scope,
    access_type:'offline',login_hint:email,prompt:'consent',state,code_challenge_method:'S256',
    code_challenge:createHash('sha256').update(verifier).digest('base64url')});
  if(pick)for(const [k,v] of Object.entries({trigger_onepick:'true',allow_multiple:'true',allow_folder_selection:'true',
    mimetypes:'application/vnd.google-apps.folder',file_ids:ids.join(',')}))url.searchParams.set(k,v);
  const timer=setTimeout(()=>receive(null),600000);
  console.log(redirect_uri+'start');
  const auth=await code;
  clearTimeout(timer);server.close();server.closeAllConnections();
  if(!auth)fail('未取得一次性授權。');
  const client={client_id:c.client_id,client_secret:c.client_secret};
  const token=async params=>{
    const r=await fetch('https://oauth2.googleapis.com/token',{method:'POST',redirect:'error',
      body:new URLSearchParams({...client,...params})});
    if(!r.ok)fail('Google 沒有核發授權，未更動正式設定。');
    return r.json();
  };
  const {refresh_token}=await token({grant_type:'authorization_code',redirect_uri,code:auth,code_verifier:verifier});
  if(!refresh_token)fail('未取得離線授權。');
  const t=await token({grant_type:'refresh_token',refresh_token});
  if(!t.access_token||t.scope!==scope)fail('授權範圍不符。');
  const drive=async path=>{
    const r=await fetch('https://www.googleapis.com/drive/v3/'+path,{redirect:'error',
      headers:{Authorization:'Bearer '+t.access_token}});
    if(!r.ok)fail('無法存取已綁定的原資料夾，請確認專用應用程式已有目錄權限。未啟用。');
    return r.json();
  };
  if((await drive('about?fields=user(emailAddress)')).user?.emailAddress?.toLowerCase()!==email.toLowerCase())fail('公司帳號不符。');
  const verify=async(id,name,parent)=>{
    const d=await drive('files/'+id+'?fields=id,name,mimeType,parents,trashed,capabilities(canAddChildren)');
    if(d.id!==id||d.trashed!==false||d.name!==name||d.mimeType!=='application/vnd.google-apps.folder'||
      !d.capabilities?.canAddChildren||(parent&&d.parents?.[0]!==parent))fail('已綁定的目錄與雲端不一致，未啟用。');
  };
  if(pick){
    if(selected.some(k=>!ids.includes(k)))fail('選取結果含非指定項目。');
    console.log('Google 已回傳 '+selected.length+' 個選取項目。');
    for(const id of ids){
      const row=rows.find(r=>r.folder===id||Object.values(r.children).includes(id));
      if(id===root)await verify(root,'工作指導書');
      else if(id===row.folder)await verify(id,row.sku,root);
      else await verify(id,Object.keys(row.children).find(k=>row.children[k]===id),row.folder);
    }
    console.log('通過逐項核對 '+ids.length+' 個資料夾。');return;
  }
  await verify(root,'工作指導書');
  for(let i=0;i<rows.length;i+=2){
    await Promise.all(rows.slice(i,i+2).map(async row=>{
      await verify(row.folder,row.sku,root);
      await Promise.all(Object.entries(row.children).map(([name,id])=>verify(id,name,row.folder)));
    }));
  }
  console.log('已核對公司帳號與 '+rows.length+' 個成品目錄及全部子分類。');
  if(option==='--install'){
    const {verifyCloud}=await import('./verify-instruction-cloud.mjs');
    await verifyCloud({...client,refresh_token,root},t.access_token);
    const result=spawnSync('gh',['secret','set','ERP_WI_GOOGLE','--repo','vicxd0728/lematec-erp'],{
      input:JSON.stringify({...client,refresh_token,root}),stdio:['pipe','ignore','ignore'],windowsHide:true});
    if(result.status!==0)fail('未能寫入 ERP 的部署密鑰。');
    console.log('已設定部署密鑰，待發布與正式讀回。');
  }
}
setup().catch(e=>{console.error(e.safe?e.message:'授權程序未完成，請核對連線與設定。');process.exitCode=1});
