const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const {test}=require('node:test');

const html=fs.readFileSync(path.join(__dirname,'../index.html'),'utf8');
const worker=fs.readFileSync(path.join(__dirname,'../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js'),'utf8');
function section(source,start,end){
  const a=source.indexOf(start),b=source.indexOf(end,a+start.length);
  assert(a>=0&&b>a,`missing section ${start}`);
  return source.slice(a,b);
}
const escapeHtml=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));

test('external status labels stay text even for HTML or inherited object keys',()=>{
  const ctx=vm.createContext({PILL:{已完成:['#123','#fff']},escapeHtml});
  vm.runInContext(section(html,'function pill(t){','function renderTab(tab)'),ctx);
  assert.match(ctx.pill('<img src=x>'),/&lt;img src=x&gt;/);
  assert.doesNotMatch(ctx.pill('<img src=x>'),/<img/);
  assert.match(ctx.pill('constructor'),/>constructor<\/span>/);
});

test('picking API returns records beyond the Supabase 1000-row response cap',async()=>{
  const calls=[];
  const ctx=vm.createContext({
    URL,cleanText:value=>String(value||''),
    getSupabaseInventoryContext:async()=>({organization:{id:'org'}}),
    supabaseFetch:async(_env,url)=>{
      calls.push(url);
      if(url.includes('/pick_items?'))return [];
      const offset=Number(new URL(`https://local${url}`).searchParams.get('offset')||0);
      return Array.from({length:offset===0?1000:5},(_,i)=>({id:`p-${offset+i}`,pick_number:`P-${offset+i}`}));
    },
    respOK:(_cors,data)=>data,resp400:()=>({status:400}),resp500:(_cors,error)=>({error}),
    taipeiISOString:()=>'',normalizePickingItems:rows=>rows,
  });
  vm.runInContext(section(worker,'async function supabaseAll(','async function sha256Short(')+section(worker,'async function erpPickingList(','async function erpPickingCreate('),ctx);
  const result=await ctx.erpPickingList({url:'https://local/api/picking/list?limit=5000'}, {}, {});
  assert.equal(result.rows.length,1005);
  assert.equal(result.rows.at(-1).pick_number,'P-1004');
  assert.equal(calls.filter(url=>url.includes('/pick_lists?')).length,2);
});

test('picking API reads only the requested masters and batches their item IDs',async()=>{
  const source=section(worker,'function chunkRows(','async function sha256Short(')
    +section(worker,'async function erpPickingList(','async function erpPickingCreate(');
  const orderId='55555555-5555-4555-8555-555555555555';
  for(const [query,limit,expectedBatches] of [['limit=20',20,[20]],[`order_id=${orderId}&limit=202`,202,[100,100,2]]]){
    const masters=[];
    const itemBatches=[];
    const ctx=vm.createContext({URL,cleanText:value=>String(value||''),
      getSupabaseInventoryContext:async()=>({organization:{id:'org'}}),
      supabaseFetch:async(_env,url)=>{
        const {pathname,searchParams}=new URL(`https://local${url}`);
        const pageLimit=Number(searchParams.get('limit'));
        const offset=Number(searchParams.get('offset'));
        if(pathname.endsWith('/pick_lists')){
          masters.push(pageLimit);
          return Array.from({length:Math.min(pageLimit,2500-offset)},(_,i)=>({id:`p-${offset+i}`}));
        }
        const filter=searchParams.get('pick_list_id');
        assert.match(filter,/^in\.\(.+\)$/);
        const ids=filter.slice(4,-1).split(',');
        itemBatches.push(ids);
        return ids.map(id=>({id:`i-${id}`,pick_list_id:id}));
      },
      respOK:(_cors,data)=>data,resp400:()=>({status:400}),resp500:(_cors,error)=>({error}),
      taipeiISOString:()=>'',normalizePickingItems:rows=>rows,
    });
    vm.runInContext(source,ctx);
    const result=await ctx.erpPickingList({url:`https://local/api/picking/list?${query}`},{},{});
    assert.equal(result.error,undefined);
    assert.equal(result.rows.length,limit);
    assert.deepEqual(masters,[limit]);
    assert.deepEqual(itemBatches.map(ids=>ids.length),expectedBatches);
    assert.equal(new Set(itemBatches.flat()).size,limit);
    assert(result.rows.every(row=>row.items.length===1&&row.items[0].pick_list_id===row.id));
  }
});

test('Worker Notion pagination rejects incomplete pages instead of returning partial results',async()=>{
  const source=section(worker,'async function notionQueryAll(','async function erpB2bOrderCreate(');
  for(const mode of ['valid','invalid-results','missing','repeated']){
    const cursors=[];
    const ctx=vm.createContext({fetch:async(_url,request)=>{
      cursors.push(JSON.parse(request.body).start_cursor);
      if(cursors.length>2)throw Error('unexpected repeat');
      return {ok:true,json:async()=>({results:mode==='invalid-results'?null:[cursors.length],
        has_more:cursors.length===1||mode==='repeated',next_cursor:mode==='missing'?null:'page-2'})};
    }});
    vm.runInContext(source,ctx);
    const result=ctx.notionQueryAll('mock','orders');
    if(mode==='valid')assert.deepEqual(Array.from(await result),[1,2]);
    else await assert.rejects(result,mode==='invalid-results'?/format invalid/:/pagination incomplete/);
    assert.deepEqual(cursors,mode==='valid'||mode==='repeated'?[undefined,'page-2']:[undefined]);
  }
});

test('Supabase pagination fails clearly when a later page is malformed',async()=>{
  const offsets=[];
  const ctx=vm.createContext({URL,supabaseFetch:async(_env,url)=>{
    const offset=new URL(`https://local${url}`).searchParams.get('offset');
    offsets.push(offset);
    return offset==='0'?[{id:'p-1'}]:{unexpected:true};
  }});
  vm.runInContext(section(worker,'async function supabaseAll(','async function sha256Short('),ctx);
  await assert.rejects(ctx.supabaseAll({},'/rest/v1/pick_lists',1),/list response format invalid/);
  assert.deepEqual(offsets,['0','1']);
});

test('inbound list limits receipt reads and scopes details for a small result',async()=>{
  const source=section(worker,'async function supabaseAll(','async function sha256Short(')
    +section(worker,'function normalizeInboundRows(','// Supply-chain work is a tracking ledger.');
  for(const requested of [1001,20]){
    const receiptPages=[];
    const detailFilters=[];
    const ctx=vm.createContext({URL,cleanText:value=>String(value||''),cleanSku:value=>String(value||''),
      getSupabaseInventoryContext:async()=>({organization:{id:'org'}}),
      supabaseFetch:async(_env,url)=>{
        const {pathname,searchParams:params}=new URL(`https://local${url}`);
        const limit=Number(params.get('limit'));
        const offset=Number(params.get('offset'));
        if(pathname.endsWith('/inbound_receipts')){
          receiptPages.push([limit,params.get('order')]);
          return Array.from({length:Math.min(limit,2500-offset)},(_,index)=>({id:`r-${offset+index}`}));
        }
        const isItems=pathname.endsWith('/inbound_items');
        const filter=params.get(isItems?'inbound_receipt_id':'id');
        detailFilters.push(filter);
        const ids=filter?filter.slice(4,-1).split(','):Array.from({length:2500},(_,i)=>`${isItems?'r':'m'}-${i}`);
        return ids.slice(offset,offset+limit).map(id=>isItems?{id:`i-${id}`,inbound_receipt_id:id,material_id:id.replace('r-','m-')}:{id,sku:id});
      },
      respOK:(_cors,data)=>data,resp500:(_cors,error)=>({error}),taipeiISOString:()=>'',
    });
    vm.runInContext(source,ctx);
    const result=await ctx.erpInboundList({url:`https://local/api/inbound/list?limit=${requested}`},{},{});
    assert.equal(result.error,undefined);
    assert.equal(result.rows.length,requested);
    assert.equal(result.rows.at(-1).item.sku,`m-${requested-1}`);
    assert.deepEqual(receiptPages.map(([limit])=>limit),requested===20?[20]:[1000,1]);
    assert(receiptPages.every(([,order])=>order==='received_date.desc,created_at.desc,id.desc'));
    if(requested===20)assert(detailFilters.length===2&&detailFilters.every(filter=>filter?.slice(4,-1).split(',').length===20));
  }
});

test('stock-log 30 and 90 day filters use days and render only one page',()=>{
  const rows=Array.from({length:150},(_,i)=>({date:'2026-09-20',matName:'接頭',ref:`R-${i}`,qty:1,before:2,after:3,type:'領料'}));
  rows.push({date:'2026-07-20',matName:'舊單',ref:'JULY',qty:1,before:2,after:3,type:'領料'});
  const state={date:'30d',type:'all',view:'all',q:'',draft:'',page:1};
  const ctx=vm.createContext({
    Date:class extends Date{constructor(...args){super(...(args.length?args:['2026-10-15T04:00:00Z']));}static now(){return new Date('2026-10-15T04:00:00Z').getTime();}},
    window:{_STOCKLOG_FILTERS:state},document:{getElementById:()=>null},stockLogs:rows,
    stockLogLoadError:'',stockLogHasMore:false,FIRST_LOAD_DAYS:30,DATA_LOAD_MODE:{stocklog:'all'},DATA_LOAD_DAYS:{stocklog:0},
    pendingStockLogCounts:()=>({total:0,detail:0,notion:0}),getStockLogFilters:()=>state,
    applyDateFilterValue:null,taipeiDateKey:value=>new Date(value).toISOString().slice(0,10),
    stockLogIsInventoryMove:()=>true,stockLogDisplayType:row=>row.type,
    operationReportState:()=>({open:false}),
    stockLogDisplayName:row=>row.matName,stockLogDisplaySubText:()=>'',stockLogQtyLabel:()=>'+1',
    buildStockLogAuditReport:()=>({}),renderStockLogAuditPanel:()=>'',limitedDataHint:()=>'',escapeHtml,
  });
  vm.runInContext(section(html,'function applyDateFilterValue(','function getOrderFilters(')+section(html,'function renderStockLog(){','async function retryStockLogSync('),ctx);
  let markup=ctx.renderStockLog();
  assert.match(markup,/符合 <b[^>]*>150<\/b> 筆 · 第 1\/2 頁/);
  assert.match(markup,/R-99/);
  assert.doesNotMatch(markup,/R-100/);
  assert.doesNotMatch(markup,/JULY/);
  state.date='90d';state.page=2;
  markup=ctx.renderStockLog();
  assert.match(markup,/151<\/b> 筆 · 第 2\/2 頁/);
  assert.match(markup,/JULY/);
});

test('picking date choice persists and long lists keep their total while paging',()=>{
  const rows=Array.from({length:150},(_,i)=>({id:`p-${i}`,no:`P-${i}`,product:i===0?'<img src=x>':'半成品',date:'2026-09-20',qty:1,orderId:'order',status:'待領料'}));
  rows.push({id:'old',no:'P-OLD',product:'舊單',date:'2026-07-20',qty:1,orderId:'order',status:'待領料'});
  const ctx=vm.createContext({
    Date:class extends Date{constructor(...args){super(...(args.length?args:['2026-10-15T04:00:00Z']));}static now(){return new Date('2026-10-15T04:00:00Z').getTime();}},
    window:{_PICK_DATE:'1',_PICK_SUB:'auto',_PICK_STATUS:'all'},document:{getElementById:()=>null},
    picks:rows,orders:[],ORDER_RETURN_REQUEST_STATUS:'待回料確認',
    applyDateFilterValue:null,taipeiDateKey:value=>new Date(value).toISOString().slice(0,10),
    applySort:(_name,data)=>data,canonicalPageId:value=>String(value||''),
    pickingVisualStage:()=> 'other',isPickingReturnRequest:()=>false,isPickingPicked:()=>false,
    isPickingReversed:()=>false,isPickingShortage:()=>false,
    buildPickingReversalRows:()=>[],canConfirmOrderReturnRequest:()=>false,
    renderPickingStatusVisual:()=>'',pickingStatusChip:()=>'',pickingStatusFilterLabel:()=> '全部',isViewOnly:()=>true,
    completedOrderPickingRows:()=>[],TH:()=>'<th>欄</th>',pill:value=>`<span>${escapeHtml(value)}</span>`,escapeHtml,
  });
  require('./helpers/operational_read_context.cjs')(ctx,html);
  vm.runInContext(section(html,'function applyDateFilterValue(','function getOrderFilters(')+section(html,'function pickingSearchRows(','function isPickingReturnRequest('),ctx);
  let markup=ctx.renderPicking();
  assert.match(markup,/value="1" selected>近1個月/);
  assert.match(markup,/訂單領料主單 <span class="badge">150<\/span>/);
  assert.match(markup,/第 1\/2 頁/);
  assert.match(markup,/&lt;img src=x&gt;/);
  assert.doesNotMatch(markup,/P-100(?:<div|<\/td>)/);
  assert.doesNotMatch(markup,/P-OLD(?:<div|<\/td>)/);
  ctx.window._PICK_PAGE=2;
  markup=ctx.renderPicking();
  assert.match(markup,/P-100(?:<div|<\/td>)/);
});
