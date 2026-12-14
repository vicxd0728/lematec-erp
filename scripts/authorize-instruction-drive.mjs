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
  if(!clientPath||!email?.includes('@')||!valid(root)||!indexPath||(option&&option!=='--install'))fail('請提供專用桌面用戶端、公司帳號、專區 ID 與目錄索引。');
  const {installed:c}=JSON.parse(readFileSync(clientPath,'utf8'));
  if(!c?.client_id?.endsWith('.apps.googleusercontent.com')||!c.client_secret)fail('需要指導書專用的桌面 OAuth 用戶端。');
  const rows=Object.values(JSON.parse(readFileSync(indexPath,'utf8')));
  if(!rows.length||rows.some(r=>!valid(r.folder)||Object.values(r.children||{}).length!==7||!Object.values(r.children).every(valid)))fail('原始目錄索引無法核對。');
  const state=rand(),verifier=rand();
  let receive;
  const code=new Promise(resolve=>{receive=resolve});
  const server=createServer((req,res)=>{
    const u=new URL(req.url,'http://127.0.0.1');
    res.setHeader('Cache-Control','no-store');
    res.setHeader('Content-Type','text/plain; charset=utf-8');
    if(req.method!=='GET'||u.pathname!=='/'||u.searchParams.get('state')!==state){res.statusCode=400;res.end('無效要求');return;}
    receive(u.searchParams.get('code'));res.end('已收到 Google 回應，請回 ERP 維護端查看核對結果。');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const redirect_uri='http://127.0.0.1:'+server.address().port+'/';
  const scope='https://www.googleapis.com/auth/drive.file';
  const url=new URL('https://accounts.google.com/o/oauth2/v2/auth');
  url.search=new URLSearchParams({client_id:c.client_id,redirect_uri,response_type:'code',scope,
    access_type:'offline',login_hint:email,prompt:'consent',state,code_challenge_method:'S256',
    code_challenge:createHash('sha256').update(verifier).digest('base64url')});
  const timer=setTimeout(()=>receive(null),600000);
  console.log(url.href);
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
  await verify(root,'工作指導書');
  for(const row of rows){
    await verify(row.folder,row.sku,root);
    await Promise.all(Object.entries(row.children).map(([name,id])=>verify(id,name,row.folder)));
  }
  console.log('已核對公司帳號與 '+rows.length+' 個成品目錄及全部子分類。');
  if(option==='--install'){
    const result=spawnSync('gh',['secret','set','ERP_WI_GOOGLE','--repo','vicxd0728/lematec-erp'],{
      input:JSON.stringify({...client,refresh_token,root}),stdio:['pipe','ignore','ignore'],windowsHide:true});
    if(result.status!==0)fail('未能寫入 ERP 的部署密鑰。');
    console.log('已設定部署密鑰，待發布與正式讀回。');
  }
}
setup().catch(e=>{console.error(e.safe?e.message:'授權程序未完成，請核對連線與設定。');process.exitCode=1});
