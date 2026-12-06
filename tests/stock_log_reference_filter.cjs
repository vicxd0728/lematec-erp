const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const {test}=require('node:test');

const worker=fs.readFileSync(path.join(__dirname,'../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'),'utf8');
const handler=worker.slice(worker.indexOf('async function erpStockLogList('),worker.indexOf('function isStockLogTestRow('));

function setup(){
  const paths=[];
  const ctx=vm.createContext({
    URL,Date,
    cleanText:v=>String(v||'').trim(),
    supabaseFetch:async (_env,p)=>{paths.push(p);return [];},
    respOK:(_cors,payload)=>payload,
    resp400:(_cors,error)=>({status:400,error}),
    resp500:(_cors,error)=>({status:500,error}),
    isStockLogTestRow:()=>false,
  });
  vm.runInContext(handler,ctx);
  return {ctx,paths};
}

test('reference prefix narrows the database query before pagination',async()=>{
  const s=setup();
  const result=await s.ctx.erpStockLogList(new Request('https://erp.example/api/stock-log/list?mode=all&ref_prefix=SHPTW16283'),{},{});
  assert.equal(result.ok,true);
  assert(s.paths[0].includes('ref_no=like.SHPTW16283*'));
});

test('malformed reference prefix is rejected before database access',async()=>{
  const s=setup();
  const result=await s.ctx.erpStockLogList(new Request('https://erp.example/api/stock-log/list?ref_prefix=abc%29%2Cor%3D%281%29'),{},{});
  assert.equal(result.status,400);
  assert.equal(s.paths.length,0);
});

test('operation report date range narrows the formal log query',async()=>{
  const s=setup();
  const result=await s.ctx.erpStockLogList(new Request('https://erp.example/api/stock-log/list?mode=all&from=2026-11-01&to=2026-11-07'),{},{});
  assert.equal(result.ok,true);
  assert(s.paths[0].includes('change_date=gte.2026-11-01'));
  assert(s.paths[0].includes('change_date=lte.2026-11-07'));
});

test('invalid operation report date range is rejected before database access',async()=>{
  const s=setup();
  const result=await s.ctx.erpStockLogList(new Request('https://erp.example/api/stock-log/list?from=2026-02-30&to=2026-03-01'),{},{});
  assert.equal(result.status,400);
  assert.equal(s.paths.length,0);
});

test('stock log pagination fixes the order of same-timestamp records',async()=>{
  const s=setup();
  const all=[{id:5},{id:4},{id:3},{id:2},{id:1}];
  s.ctx.supabaseFetch=async(_env,path)=>{
    const params=new URL('https://erp.example'+path).searchParams;
    const offset=Number(params.get('offset'));
    const limit=Number(params.get('limit'));
    // Simulate the database choosing a different tied-row order on a later page.
    const ordered=params.get('order')==='change_date.desc,created_at.desc,id.desc'||offset===0?all:[all[4],...all.slice(0,4)];
    return ordered.slice(offset,offset+limit);
  };
  const found=[];
  let offset=0;
  for(let page=0;page<3&&offset!==null;page++){
    const result=await s.ctx.erpStockLogList({url:`https://erp.example/api/stock-log/list?mode=all&limit=2&offset=${offset}`},{},{});
    found.push(...result.rows.map(row=>row.id));
    offset=result.next_offset;
  }
  assert.equal(offset,null);
  assert.deepEqual(found,[5,4,3,2,1]);
});

test('stock log fails rather than reporting no activity for a malformed database reply',async()=>{
  const s=setup();
  s.ctx.supabaseFetch=async()=>({unexpected:true});
  const result=await s.ctx.erpStockLogList({url:'https://erp.example/api/stock-log/list?mode=all'},{},{});
  assert.equal(result.status,500);
});
