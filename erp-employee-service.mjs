import {outingDayBounds,outingEmployeeNames,staffOutingsStorage} from './erp-staff-outings.mjs';

const site='https://ess.lematec-erp.pages.dev';
const respond=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store'}});
const deny=()=>respond({error:'啟用碼或裝置授權失效，請向主管申請新碼。'},401);
const bad=message=>respond({error:message},400);
const fingerprint=async value=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value))),v=>v.toString(16).padStart(2,'0')).join('');
const idOK=id=>typeof id==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);

export async function employeeUsageAuthorized(request,env,rosterId){
  const bearer=request.headers.get('Authorization')||'';
  if(request.headers.get('Origin')!==site||!/^Bearer [0-9a-f]{64}$/.test(bearer))return false;
  const binding=env.PRODUCTION_SCHEDULE_GUARD;
  const r=await binding.get(binding.idFromName('erp-staff-outings:v1:'+rosterId)).fetch('https://erp-internal/ess',{
    method:'POST',body:JSON.stringify({body:{action:'usage-check'},key:await fingerprint(bearer.slice(7))})});
  return r.ok&&(await r.json()).valid===true;
}
export async function employeeRoute(request,env,rosterId,authorize){
  const admin=new URL(request.url).pathname==='/api/ess/admin';
  const origin=request.headers.get('Origin');
  if(origin!==(admin?'https://lematec-erp.pages.dev':site))return respond({error:'請從正式入口開啟。'},403);
  const cors={'Access-Control-Allow-Origin':origin,'Access-Control-Allow-Methods':'POST, OPTIONS',
    'Access-Control-Allow-Headers':admin?'Authorization, Content-Type, X-ERP-Role, X-WI-Session':'Authorization, Content-Type',
    'Cache-Control':'no-store','Vary':'Origin'};
  if(request.method==='OPTIONS')return new Response(null,{status:204,headers:cors});
  const error=(message,status)=>Response.json({error:message},{status,headers:cors});
  try{
    if(request.method!=='POST'||!/^application\/json\b/i.test(request.headers.get('Content-Type')||''))return error('操作格式不符。',400);
    const role=request.headers.get('X-ERP-Role');
    if(admin&&(!['vic','manager'].includes(role)||!(await authorize(role))))return error('請用 Vic 或廠長身分重新登入 ERP 驗證密碼。',403);
    if(Number(request.headers.get('Content-Length'))>4096)return error('內容過長。',413);
    const raw=await request.text();
    if(raw.length>4096)return error('內容過長。',413);
    let body;try{body=JSON.parse(raw);}catch{return error('操作格式不符。',400);}
    const allowed=admin?['roster','issue','revoke']:['activate','home','start','return','leave'];
    if(!allowed.includes(body?.action))return error('請使用指定功能。',403);
    const bearer=request.headers.get('Authorization')||'';
    if(!admin&&body.action!=='activate'&&!/^Bearer [0-9a-f]{64}$/.test(bearer))return error('請先啟用裝置。',401);
    const key=admin||body.action==='activate'?'':await fingerprint(bearer.slice(7));
    const ip=body.action==='activate'?await fingerprint(request.headers.get('CF-Connecting-IP')||'local'):'';
    const binding=env.PRODUCTION_SCHEDULE_GUARD;
    const r=await binding.get(binding.idFromName('erp-staff-outings:v1:'+rosterId)).fetch('https://erp-internal/ess',{
      method:'POST',body:JSON.stringify({body,key,ip,admin:admin?role:null})});
    return Response.json(await r.json(),{status:r.status,headers:cors});
  }catch{return error('連線未確認，請重新整理查看紀錄，再決定是否重試。',503);}
}

const text=value=>({rich_text:value?[{text:{content:value}}]:[]});
export function leaveFields(body,name){
  const {day,type,from,to,reason='',proxy=''}=body;
  if(!['年假','事假','病假','特休','其他'].includes(type)||typeof day!=='string'||!outingDayBounds(day)||
    [reason,proxy].some(s=>typeof s!=='string'||s.length>300))return null;
  let minutes=480;
  if(body.mode==='time'){
    const time=s=>typeof s==='string'&&/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s)?Number(s.slice(0,2))*60+Number(s.slice(3)):NaN;
    const a=time(from),b=time(to);
    minutes=b-a-Math.max(0,Math.min(b,780)-Math.max(a,720));
    if(!(minutes>0&&minutes<=480))return null;
  }else if(body.mode!=='day')return null;
  const date=t=>({date:{start:day+(body.mode==='time'?'T'+t+':00+08:00':'')}});
  return {'申請人姓名':{title:[{text:{content:name}}]},'假別':{select:{name:type}},
    '請假日期起':date(from),'請假日期迄':date(to),'請假時數':{number:Math.round(minutes/60*100)/100},
    '請假天數':{number:Math.round(minutes/480*1000)/1000},'請假原因':text(reason.trim()),'職務代理人':text(proxy.trim()),
    '申請日期':{date:{start:new Date().toISOString()}},'審核狀態':{select:{name:'待審核'}}};
}

// Uses the same serialized Durable Object as ERP outings. No ERP bearer is sent to employees.
export async function employeeStorage(request,storage,db,token,query){
  const {body,key,ip,admin}=await request.json(),{action}=body;
  const exec=(s,...args)=>storage.sql.exec(s,...args);
  const one=(s,...a)=>exec(s,...a).toArray()[0];
  exec('CREATE TABLE IF NOT EXISTS ess_device (staff TEXT PRIMARY KEY,name TEXT,code TEXT UNIQUE,expires INTEGER,device TEXT UNIQUE,issuer TEXT,changed INTEGER)');
  exec('CREATE TABLE IF NOT EXISTS ess_limit (ip TEXT PRIMARY KEY,until_ms INTEGER,n INTEGER)');
  exec('CREATE TABLE IF NOT EXISTS ess_leave (op TEXT PRIMARY KEY,staff TEXT,submitted INTEGER,page TEXT,signature TEXT,day TEXT)');
  const now=Date.now();
  if(action==='activate'){
    exec('DELETE FROM ess_limit WHERE until_ms<=?',now);
    exec('INSERT INTO ess_limit VALUES(?,?,1) ON CONFLICT(ip) DO UPDATE SET n=n+1',ip,now+600000);
    if(one('SELECT n FROM ess_limit WHERE ip=?',ip).n>40)return respond({error:'嘗試過多，請稍後再試。'},429);
    const code=await fingerprint(String(body.code||'').replace(/[ -]/g,'').toUpperCase());
    const device=crypto.randomUUID().replaceAll('-','')+crypto.randomUUID().replaceAll('-','');
    const hash=await fingerprint(device);
    const row=one('UPDATE ess_device SET device=?,code=NULL,expires=NULL WHERE code=? AND expires>? RETURNING staff',hash,code,Date.now());
    return row?respond({device}):deny();
  }
  const session=()=>key&&one('SELECT staff,name FROM ess_device WHERE device=?',key);
  const user=session();
  if(action==='usage-check')return respond({valid:!!user});
  if(!admin&&!user)return deny();
  if(admin&&action==='revoke'){
    if(!idOK(body.staff))return bad('請選擇員工。');
    exec('UPDATE ess_device SET device=NULL,code=NULL,expires=NULL,issuer=?,changed=? WHERE staff=?',admin,now,body.staff);
    return respond({ok:true});
  }
  if(!token)return respond({error:'員工名冊暫時無法讀取。'},503);
  const pages=await query(token,db.leaveStats);
  const year=new Date(Date.now()+28800000).getUTCFullYear();
  const roster=pages.map(p=>({staff:p.id,name:outingEmployeeNames([p])[0],
    year:Number(p.properties?.['年度']?.select?.name||p.properties?.['年份']?.number||year)}))
    .filter(p=>p.name&&idOK(p.staff)&&p.year===year);
  const unique=r=>roster.filter(p=>p.name===r.name).length===1;
  if(admin&&action==='roster'){
    const saved=exec('SELECT staff,name,expires,device IS NOT NULL AS bound FROM ess_device').toArray();
    return respond({people:roster.map(r=>{
      const d=saved.find(x=>x.staff===r.staff);
      return {...r,eligible:unique(r),bound:!!d?.bound,waiting:d?.expires>now};
    }).concat(saved.filter(d=>!roster.some(r=>r.staff===d.staff)&&(d.bound||d.expires>now)).map(d=>({staff:d.staff,name:d.name,eligible:false,bound:!!d.bound,waiting:d.expires>now})))});
  }
  if(admin&&action==='issue'){
    const person=roster.find(p=>p.staff===body.staff);
    if(!person||!unique(person))return bad('請先核對本年度員工名冊及同名資料。');
    const code=Array.from(crypto.getRandomValues(new Uint8Array(16)),v=>'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[v%32]).join('');
    const hash=await fingerprint(code);
    const saved=one(`INSERT INTO ess_device(staff,name,code,expires,issuer,changed) VALUES(?,?,?,?,?,?)
      ON CONFLICT(staff) DO UPDATE SET name=excluded.name,code=excluded.code,expires=excluded.expires,issuer=excluded.issuer,changed=excluded.changed
      WHERE device IS NULL AND (expires IS NULL OR expires<=?) RETURNING staff`,person.staff,person.name,hash,now+86400000,admin,now,now);
    return saved?respond({code:code.match(/.{4}/g).join('-')}):respond({error:'已有裝置或有效啟用碼，請先確認再解除。'},409);
  }
  if(!user||!session())return deny();
  const {staff,name}=user;
  const current=roster.find(r=>r.staff===staff&&r.name===name);
  if(!current||!unique(current))return respond({error:'請主管核對本年度員工名冊及裝置。'},403);
  const call=(type,values)=>staffOutingsStorage(new Request('https://erp-internal/staff-outings',{method:'POST',
    body:JSON.stringify({type,...values,employee:name,role:'ess'})}),storage);
  const headers={Authorization:'Bearer '+token,'Notion-Version':'2022-06-28','Content-Type':'application/json'};
  if(action==='home'){
    const day=new Date(Date.now()+28800000).toISOString().slice(0,10);
    const {active}=await (await call('read',{day})).json();
    const records=exec('SELECT page,day FROM ess_leave WHERE staff=? ORDER BY submitted DESC LIMIT 5',staff).toArray();
    const leaves=await Promise.all(records.map(async row=>{
      if(!row.page)return {day:row.day,status:'送出待核對，請聯絡主管'};
      try{
        const r=await fetch('https://api.notion.com/v1/pages/'+row.page,{headers});
        const p=await r.json();
        if(r.ok&&!p.archived&&!p.in_trash&&p.properties['申請人姓名'].title.map(x=>x.plain_text).join('')===name)
          return {day:row.day,status:p.properties['審核狀態'].select.name};
      }catch{}
      return {day:row.day,status:'暫無法確認'};
    }));
    return session()?respond({name,active:active.find(x=>x.employee===name)||null,leaves}):deny();
  }
  if(!idOK(body.id))return bad('缺少操作編號。');
  if(action==='start'){
    const dest=body.destination,eta=body.expected_at??null;
    if(typeof dest!=='string'||!dest.trim()||dest.length>80||eta!==null&&(!Number.isSafeInteger(eta)||eta>253402271999999))return bad('請確認去向與返回時間。');
    return call('start',{id:body.id,destination:dest.trim(),expected_at:eta});
  }
  if(action==='return')return call('return',{id:body.id});
  if(action!=='leave')return bad('操作不符。');
  const properties=leaveFields(body,name);
  if(!properties)return bad('請核對假別與日期。時段需在同日，扣除午休後須大於 0 且不超過 8 小時。');
  const signature=await fingerprint(JSON.stringify([properties['請假日期起'],properties['請假日期迄'],body.type,properties['請假原因'],properties['職務代理人']]));
  if(!session())return deny();
  const found=one('SELECT * FROM ess_leave WHERE op=? OR (staff=? AND signature=?) ORDER BY op=? DESC LIMIT 1',body.id,staff,signature,body.id);
  if(found){
    if(found.staff!==staff||found.signature!==signature)return respond({error:'操作編號不符。'},409);
    return found.page?respond({ok:true,reused:true}):respond({error:'已送出待核對，請聯絡主管，勿重複申請。'},409);
  }
  exec('INSERT INTO ess_leave VALUES(?,?,?,NULL,?,?)',body.id,staff,Date.now(),signature,body.day);
  try{
    const r=await fetch('https://api.notion.com/v1/pages',{method:'POST',headers,body:JSON.stringify({parent:{database_id:db.leave},properties}),signal:AbortSignal.timeout(12000)});
    const page=await r.json();
    if(r.ok&&idOK(page.id)){
      exec('UPDATE ess_leave SET page=? WHERE op=?',page.id,body.id);
      return respond({ok:true});
    }
    if([400,401,403,404,429].includes(r.status)&&page.object==='error'){
      exec('DELETE FROM ess_leave WHERE op=? AND page IS NULL',body.id);
      return respond({error:'申請未受理，請向主管確認後再試。'},r.status===429?429:422);
    }
  }catch{}
  return respond({error:'回執未確認，請聯絡主管，勿重送。'},503);
}
