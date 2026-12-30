const test=require('node:test'),fs=require('node:fs'),assert=require('node:assert/strict'),vm=require('node:vm');
const html=fs.readFileSync('index.html','utf8');
const section=(a,b)=>html.slice(html.indexOf('function '+a+'('),html.indexOf('function '+b+'(',html.indexOf('function '+a+'(')));
const source=section('normalizeSearchText','formatOptionalMoney')+section('orderCustomerLabel','shortageSourceOrderFromNote');
test('match legacy SKU, region, partial customer code, full width, terms and edited rows',()=>{
 const mats=Array.from({length:2000},(_,i)=>({id:i,code:'Z-'+i,name:'item '+i}));
 const customers=Array.from({length:180},(_,i)=>({name:'客戶'+i,region:'地區'+i,code:'C'+String(i).padStart(3,'0')}));
 const ctx=vm.createContext({mats,customers});
 vm.runInContext(source,ctx);
 const rows=Array.from({length:700},(_,i)=>({customer:i%5?'客戶'+i%180:'客戶 C'+String(i%180).padStart(3,'0'),no:'LT-'+i,productId:1700-i,note:'N'+i,status:'待領料'}));
 rows.push({no:'MISSING'},{no:'X',customer:'unknown',orderType:'domestic'});
 const legacy=q=>rows.filter(o=>ctx.searchIncludesAll(ctx.orderSearchBlob(o),q));
 for(const q of ['ｚ-１６','C013 地區13','Ｃ０１４','missing','—','LT-1 N1','unknown','N13 待領料']){
   const actual=ctx.filterOrderSearch(rows,q);assert.deepEqual(actual,legacy(q));
 }
 let start=performance.now();const old=legacy('Z-16');let mid=performance.now();const newer=ctx.filterOrderSearch(rows,'Z-16');let end=performance.now();
 assert.deepEqual(newer,old);console.log('sample 702 rows 2000 SKUs 180 customers - legacy ms',Math.round(mid-start),'new ms',Math.round(end-mid),'matches',newer.length);
 mats[1700].code='EDIT';assert.equal(ctx.filterOrderSearch(rows,'edit').length,1);
 customers[0].region='北側';assert.ok(ctx.filterOrderSearch(rows,'北側').length>0);
});
test('slow history, clear, failure, retry and no automatic completion from a search',async()=>{
 const timers=new Map(),node={},recent=[{no:'QA'}];let i=0,offline=true,writes=0;
 const c=vm.createContext({window:{corders:recent},TOKEN:'qa',ROLE:'sales',CURRENT_TAB:'corders',DATA_LOAD_MODE:{corders:'recent'},DATA_LOAD_DAYS:{corders:30},FIRST_LOAD_DAYS:30,
 console:{warn(){}},document:{getElementById:()=>node},setTimeout:f=>{timers.set(++i,f);return i},clearTimeout:k=>timers.delete(k),showToast(){},renderTab(){},
 DB:{corders:'x'},ensureXlsxLoaded:async()=>{},mapCorderPage:x=>x,loadCorderReversalPending:async()=>{},isViewOnly:()=>false,autoCompleteCordersAfter7Days:async()=>writes++,
 dbQueryAll:async()=>{if(offline)throw Error('offline');return [{no:'QA'}]},markDataLoadMode:(k,v)=>c.DATA_LOAD_MODE[k]=v});
 vm.runInContext(section('historySearchStatus','createPage').replace(/async\s*$/,'')+'async '+html.slice(html.indexOf('function loadCorders('),html.indexOf('\n}',html.indexOf('function loadCorders('))+2),c);
 c.requestFullDataForSearch('corders','AA');assert.match(node.textContent,/搜尋中/);
 c.requestFullDataForSearch('corders','');assert.equal(timers.size,0);
 await c.loadFullData('corders',true);assert.match(node.textContent,/重試/);assert.equal(c.window.corders,recent);
 offline=false;await c.loadFullData('corders',true);assert.equal(c.DATA_LOAD_MODE.corders,'all');assert.equal(writes,0);assert.equal(node.textContent,'');
});
