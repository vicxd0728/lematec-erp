const fs=require('node:fs'),vm=require('node:vm'),{randomUUID,webcrypto}=require('node:crypto');
async function fixture(){
  const {OrderGate}=await import('../../erp-order-gate.mjs');
  const {workstationId}=await import('../../erp-workstation-core.mjs');
  const worker=fs.readFileSync('cloudflare-worker-green-wave-c22f-FULL-UPDATED.js','utf8')
    .replace(/^import .*\r?\n/gm,'').replace(/^export default /m,'globalThis.worker = ')
    .replace(/^export \{getSupabaseInventoryContext, supabaseAll, erpNoteHistoryPolicy, historyNoteGroup\};/m,'')
    .replace(/^export class ProductionScheduleGuard/m,'class ProductionScheduleGuard');
  const ctx=vm.createContext({OrderGate,Request,Response,URL,Headers,TextEncoder,crypto:webcrypto,console,workstationId});
  vm.runInContext(worker+'\nglobalThis.Guard=ProductionScheduleGuard;globalThis.orders=BOARD_DB.orders;',ctx);
  const id=randomUUID(),productId=randomUUID();
  const state={writes:0,checks:0,blocked:false,page:{object:'page',id,parent:{database_id:ctx.orders},properties:{
    '訂單號':{title:[{plain_text:'QA-SPLIT'}]},'訂單類型':{select:{name:'國內'}},'成品':{relation:[{id:productId}]},
    '狀態':{select:{name:'待出貨'}},'訂購數量':{number:1920},'出貨批次':{rich_text:[]},'實際出貨日':{date:null},'業務備註':{rich_text:[{plain_text:'keep'}]}
  }}};
  ctx.corderRecoveryNotion=async(token,key,patch)=>{
    if(key!==id||token!=='synthetic')throw Error('wrong order');
    if(patch){
      if(state.pause){state.atWrite?.();await state.pause;}
      state.writes++;
      Object.assign(state.page.properties,patch);
      if(state.lost){state.lost=false;state.failRead=true;throw Error('lost');}
    }else if(state.failRead){state.failRead=false;throw Error('read failure');}
    return structuredClone(state.page);
  };
  ctx.erpClientAuthorized=async()=>true;
  ctx.getSupabaseInventoryContext=async()=>({organization:{id:'QA'}});
  ctx.supabaseFetch=async(_,path,options)=>{
    if(options||!path.startsWith('/rest/v1/pick_lists?')||!path.includes(id))throw Error('unexpected database call');
    state.checks++;return state.blocked?[{id:'pending'}]:[];
  };
  const m=new Map(),storage={get:async k=>m.get(k),put:async(k,v)=>m.set(k,v),delete:async k=>m.delete(k)};
  const env={},guard=new ctx.Guard({storage},env);
  env.PRODUCTION_SCHEDULE_GUARD={idFromName:k=>k,get:()=>({fetch:(url,opts)=>guard.fetch(new Request(url,opts))})};
  const batch=(qty=800,expected=0)=>({orderId:id,requestId:randomUUID(),productId,total:1920,qty,expected,day:'2026-01-01',note:'QA',orderNo:'QA-SPLIT'});
  const run=(b,role='sales')=>ctx.erpShipBatch(new Request('https://erp.test/api/orders/ship-batch',{method:'POST',
    headers:{Authorization:'Bearer synthetic','X-ERP-Role':role},body:JSON.stringify(b)}),env,{});
  return {id,productId,state,ctx,env,batch,run};
}
module.exports={fixture};
