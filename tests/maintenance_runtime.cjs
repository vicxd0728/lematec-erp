// Wrangler's Miniflare, isolated in memory. No requests can leave the runtime.
const {Miniflare,convertV4MiniflareOptions}=require(process.env.ERP_QA_MINIFLARE||'miniflare');
const assert=require('node:assert/strict');
const path=require('node:path');
const fixture={metadata:{channelMetadataRenderer:{externalId:'UCeWrmRQ-mTIZPykcgbiVnHQ'}},contents:{twoColumnBrowseResultsRenderer:{tabs:[{tabRenderer:{selected:true,content:{richGridRenderer:{contents:[{richItemRenderer:{content:{videoRenderer:{videoId:'QA123456789',title:{runs:[{text:'test'}]}}}}}]}}}}]}}};
let writes=0, unknown=[];
const t=Math.floor((Date.now()-720000)/21600000)*21600000+720000;
const source=require('node:fs').readFileSync(path.resolve(process.argv[2]),'utf8');
const mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:'Date.now=()=>'+(t+5000)+';\n'+source,compatibilityDate:'2026-06-08',
 durableObjects:{PRODUCTION_SCHEDULE_GUARD:{className:'ProductionScheduleGuard',useSQLite:true}},
 bindings:{ERP_CRON_START:'2025-01-01T00:00:00Z',SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'fixture'},
 outboundService:async req=>{
  const url=new URL(req.url);
  if(url.hostname==='www.youtube.com')return new Response('var ytInitialData = '+JSON.stringify(fixture)+';</script>');
  if(url.pathname==='/rest/v1/rpc/erp_sync_lematec_catalog'&&req.method==='POST'){writes++;return Response.json(1)}
  if(url.pathname==='/rest/v1/erp_video_library'||url.pathname==='/rest/v1/video_library_public')return Response.json([{video_id:'QA123456789'}]);
  unknown.push(url.pathname);return new Response(null,{status:403});
 }}));
(async()=>{
 try{
 const ns=await mf.getDurableObjectNamespace('PRODUCTION_SCHEDULE_GUARD');
 const stub=ns.get(ns.idFromName('erp:maintenance:v1:video'));

 // Test the real transaction and actual alarm at any hour by replacing the bundle's wall clock at build time in the test copy.
 const start=(offset=0)=>stub.fetch('https://internal/maintenance/start?job=video&t='+(t+offset),{method:'POST'}).then(r=>r.json());
 const resp=await Promise.all([start(38542),start(59999)]);
 console.log(resp);
 assert.equal(resp.filter(r=>r.accepted).length,1);assert.equal(resp.filter(r=>r.duplicate).length,1);
 let entry;
 for(let i=0;i<25;i++){
   await new Promise(r=>setTimeout(r,250));
   entry=(await (await stub.fetch('https://internal/maintenance/status?job=video')).json()).history.find(x=>x.slot===t);
   if(entry?.state==='success')break;
 }
 console.log(entry,writes,unknown);
 assert.equal(entry?.state,'success');assert.equal(writes,1);
 assert.equal((await start()).duplicate,true);
 const worker=await mf.getWorker();
 const denied=await worker.fetch('https://test.invalid/api/health/maintenance');
 assert.ok([401,403].includes(denied.status));assert.deepEqual(unknown,[]);
 console.log('Cloudflare local isolated alarm and retry PASS');
 }finally{await mf.dispose()}
})().catch(e=>{console.error(e);process.exitCode=1});
