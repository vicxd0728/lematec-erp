// Offline rehearsal. Extract only the ERP's actual supply UI. Network access is disabled.
const fs=require('node:fs'),path=require('node:path');
const src=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const ui=src.slice(src.indexOf('let supplyJobs=[];'),src.indexOf('let schedules = [];'));
if(!ui.includes('function renderSupplyChainFoundation')||ui.includes('</script>'))throw Error('Unexpected ERP section');
const theme=fs.readFileSync(path.join(__dirname,'../erp-themes.css'),'utf8');
const styles=src.match(/<style>[\s\S]*?<\/style>/)[0]+'<style>'+theme+'</style>'+src.match(/<style id="supply-workbench">[\s\S]*?<\/style>/)[0];
const html=`<!doctype html><html lang="zh-TW"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'none'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'">
<title>LEMATEC · 供應鏈追蹤演練</title>${styles}
<style>html,body{height:auto;overflow:auto}body{display:block}#demo{max-width:1160px;margin:auto;padding:20px 16px 40px}.demo-bar{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding-bottom:14px;margin-bottom:18px;border-bottom:1px solid var(--border2);font-size:.84rem;color:var(--text2)}.demo-bar strong{color:var(--cyan2);letter-spacing:.08em}#notice:not(:empty){position:fixed;bottom:24px;left:50%;transform:translateX(-50%);padding:12px 18px;background:var(--bg3);color:var(--text);z-index:100000;border:1px solid var(--border2);border-radius:10px} @media(max-width:500px){#demo{padding:12px}.demo-bar{font-size:.73rem;padding-bottom:6px;margin-bottom:8px}}</style></head>
<body><div id="demo"><div class="demo-bar"><strong>LEMATEC　/　離線演練</strong>合成資料，重新整理即還原<div class="sc-line"><button class="btn btn-ghost" onclick="progressOpenSupplyForOrder(orders[0].id)">從訂單進入</button><button class="btn btn-ghost" onclick="location.reload()">還原演練</button></div></div><main id="view"></main></div>
<div class="modal-bg" id="modalBg"><div class="modal"><div id="modalInner"></div></div></div><div id="notice" role="status"></div>
<script>
${src.match(/const SUPPLY_WORK_TYPES=.*?;/)[0]}
${ui}
let ROLE='manager',CURRENT_TAB='schedule',progressCenterView='supply',_bomDataReady=true;window._coreLoaded=true;
const isAdminRole=()=>['manager','vic'].includes(ROLE),isViewOnly=()=>ROLE==='reader',isFresh=()=>true;
const taipeiDateKey=date=>new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei'}).format(date);
const todayStr=()=>taipeiDateKey(new Date()),day=n=>taipeiDateKey(new Date(Date.now()+n*86400000)),when=n=>day(n)+'T16:00:00+08:00';
const progressIsCustomerOrder=o=>o.orderType==='國內',isSfgProductionOrder=o=>o.orderType==='組立';
const escapeHtml=v=>String(v??'').replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#39;');
const pill=v=>escapeHtml(v);
const mats=['QA-201','QA-202','QA-203','QA-204','QA-205','QA-206'].map((code,i)=>({id:'mat'+i,code,name:['氣動接頭','調壓閥座','槍身外殼','固定座','噴嘴','連接管'][i]}));
const orders=[1,2,3].map(n=>({id:'00000000-0000-4000-8000-00000000000'+n,no:'QA-10'+n,customer:'測試客戶 '+n,deadline:day(n===1?1:n+2),status:n===1?'待領料':n===2?'待排程':'生產中',orderType:n<3?'組立':'國內',productId:n===3?'mat1':'mat0'}));
const boms=[{parentId:'mat0',childId:'mat1',qty:2}];
const catalog={suppliers:['榮光電鍍（演練）','立新加工（演練）','永安清洗（演練）'].map((name,i)=>({name,work_type_names:[['電鍍','噴砂'],['沖壓','攻牙'],['清洗']][i]}))};
const step=(i,day)=>({supplier:catalog.suppliers[i].name,type:catalog.suppliers[i].work_type_names[0],due_at:when(day)});
const seed=['加工中','加工中','待決定','待入料','待品檢','已結案'].map((status,i)=>({
 id:'10000000-0000-4000-8000-00000000000'+i,work_number:'QA-SC-00'+(i+1),material_sku:mats[i].code,title:mats[i].name,quantity:[300,120,200,80,500,90][i],unit:'件',version:1,
 related_order:i<2?orders[i?2:0].id:null,steps:i?[step(i%3,i===1?2:-1)]:[step(0,-1),step(2,2)],current_step:0,
 due_at:when(i===0?2:i===1?2:-1),status,updated_at:when(-2),events:[{action:'WORK_CREATED',role:'manager',recorded_at:when(-3)}]
}));
seed[0].events.push({action:'link_shortage_order',role:'manager',recorded_at:when(-2),detail:{order_id:orders[1].id,material_sku:mats[0].code,needed:120,missing:60}});
seed[4].inbound_receipt_id='demo';seed[4].inbound_number='QA-IN-001';
function renderTab(){document.getElementById('view').innerHTML=renderSupplyChainFoundation();}
function openSharedModal(){document.getElementById('modalBg').classList.add('open');document.querySelector('.modal').scrollTop=0;}
function closeModal(){document.getElementById('modalBg').classList.remove('open');}
function isModalOpen(){return document.getElementById('modalBg').classList.contains('open')}
let toastTimer;
function showToast(msg){const n=document.getElementById('notice');n.textContent=msg;clearTimeout(toastTimer);toastTimer=setTimeout(()=>n.textContent='',1800);}
function denyViewOnlyAction(){showToast('此角色僅能查看');}
function openOrderTimeline(id){const order=orders.find(o=>o.id===id);supplyModal('<h3>演練原單 '+escapeHtml(order.no)+'</h3><p>'+order.status+' · 交期 '+order.deadline+'</p><button class="btn btn-ghost" onclick="closeModal()">返回</button>');}
function switchTab(){showToast('演練版不連線到正式 ERP');}
supplyContinueInbound=()=>supplyModal('<h3>入料交接演練</h3><p>正式版接續既有入料單，經品檢通過才入庫。演練到此為止，不建立單據。</p><button class="btn btn-ghost" onclick="closeModal()">關閉</button>');
let counter=seed.length;
const receipts=new Map();
async function pickingWorkerRequest(url,{body:b}={}){
 if(url.startsWith('/api/supply/order-options?')){
   const code=new URLSearchParams(url.split('?')[1]).get('sku');
   return {rows:code==='QA-202'?orders.map((o,i)=>({id:o.id,number:o.no,due:o.deadline,erpStatus:o.status,group:['shortage','partial','other'][i],basis:i===2?'同料號':'BOM 子件',review:false,missing:[25,10,null][i],needed:[100,40,null][i]})):[]};
 }
 if(url==='/api/supply/jobs')return {rows:supplyJobs};
 if(url==='/api/supply/catalog')return catalog;
 if(url.startsWith('/api/supply/receipt-status?'))return {label:'模擬核對 · 已入庫',state:'stocked',quantity:500};
 if(url!=='/api/supply/write')throw Error('演練版未連線');
 if(receipts.has(b.operation_id))return receipts.get(b.operation_id);
 if(b.action==='save_template'){
   const row={id:b.template_id||b.operation_id,name:b.name,material_sku:b.material_sku,steps:b.steps,version:b.expected_version+1};
   const result={row};receipts.set(b.operation_id,result);return result;
 }
 const now=new Date().toISOString();
 let job=b.job_id?structuredClone(supplyFind(b.job_id)):null;
 if(job&&job.version!==b.expected_version)throw Error('請重查版本');
 const before=structuredClone(job);
 switch(b.action){
 case 'create':job={...b,id:crypto.randomUUID(),work_number:'QA-SC-'+String(++counter).padStart(3,'0'),status:'加工中',current_step:0,events:[],version:0};break;
 case 'edit':for(const k of ['title','quantity','unit','due_at','notes','related_order'])job[k]=b[k];if(b.step)Object.assign(job.steps[job.current_step],b.step);break;
 case 'link_orders':break;
 case 'plan_supply':job.outlook={...b.delivery,allocations:b.allocations,allocated:b.allocations.reduce((s,a)=>s+a.quantity,0)};break;
 case 'insert_step':job.steps.splice(b.at,0,b.step);break;
 case 'advance':job.steps[++job.current_step].supplier=b.supplier;job.steps[job.current_step].started_at=now;break;
 case 'complete':job.status=b.to_inbound?'待入料':'待決定';break;
 case 'close':job.status='已結案';break;
 case 'prepare_inbound':job.status='待入料';break;
 case 'archive':job.archived_at=now;job.archived_reason=b.reason;break;
 case 'restore':job.archived_at=null;break;
 default:throw Error('演練僅開放送外、回覆、轉站及結案，未連接正式資料');
 }
 for(const l of b.order_links||[])job.events.push({action:'link_shortage_order',role:ROLE,recorded_at:now,detail:{order_id:l.id,material_sku:job.material_sku,missing:l.missing}});
 job.version++;job.updated_at=now;
 job.events.push({action:b.action==='create'?'WORK_CREATED':b.action,role:ROLE,recorded_at:now,detail:{before:{notes:before?.notes},after:{notes:job.notes}}});
 const result={row:job};receipts.set(b.operation_id,result);return result;
}
supplyJobs=seed;supplyLoaded=true;supplyApplyCatalog(catalog);renderTab();
</script></body></html>`;
fs.writeFileSync(process.argv[2],html,'utf8');
