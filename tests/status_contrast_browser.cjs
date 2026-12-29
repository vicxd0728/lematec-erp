// Offline Chrome. Point cwd at a packaged ERP. Use ERP_QA_BASELINE=1 for the V606 comparison.
const fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const baseline=process.env.ERP_QA_BASELINE==='1';
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{
 for(const [width,height] of [[1440,900],[390,844],[820,1180],[1180,820]]){
  const page=await browser.newPage({viewport:{width,height},isMobile:width<1000,hasTouch:width<1200,serviceWorkers:'block'});
  page.setDefaultTimeout(30000);
  const errors=[],writes=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{
   const req=r.request(),url=new URL(req.url()),file=url.pathname==='/'?'index.html':url.pathname.slice(1);
   if(req.method()!=='GET')writes.push(url.pathname);
   if(req.method()==='GET'&&url.hostname==='lematec-erp.pages.dev'&&fs.existsSync(file)&&fs.statSync(file).isFile())return r.fulfill({path:file});
   return r.abort();
  });
  await page.goto('https://lematec-erp.pages.dev/',{timeout:60000});
  const result=await page.evaluate(async baseline=>{
   const $=s=>document.querySelector(s),all=s=>[...document.querySelectorAll(s)];
   const ok=(b,m)=>{if(!b)throw Error(m)};

   const main=$('#mainContent');
   $('#bootSplash')?.remove();TOKEN='fixture';ROLE='warehouse';window._coreLoaded=true;
   $('#loginScreen').style.display='none';$('#app').style.display='flex';loadTabData=()=>new Promise(()=>{});
   const id=i=>'00000000-0000-4000-8000-'+String(i).padStart(12,'0');
   const code=i=>'Y-QA-'+String(i).padStart(4,'0');
   mats=supabaseInventoryMats=Array.from({length:8},(_,i)=>({id:id(i),notionId:id(i),name:'測試接頭 '+i,type:i<478?'成品':'零件',code:code(i),stock:20,safe:2,source:'supabase'}));
   _supabaseInventoryState={loaded:true,ts:Date.now(),count:mats.length};
   boms=Array.from({length:0},(_,i)=>({parentId:id(i%478),childId:id(478+i%1582),qty:i%2?1:0.0085}));
   orders=Array.from({length:4},(_,i)=>({id:id(i+3000),no:'ORD-'+i,customer:'合成客戶',productId:id(i),product:code(i),qty:10,status:'生產中',created:todayStr(),orderType:'國內'}));
   picks=orders.map((o,i)=>({id:id(i+4000),no:'PK-'+i,orderId:o.id,product:o.product,status:i?'已領料':'缺料待補',qty:1,date:todayStr(),items:[{matId:id(i+4),qty:1,pickedQty:i?1:0}]}));
   inbounds=orders.map((o,i)=>({id:id(i+5000),supabaseId:id(i+5000),no:'IB-'+i,matId:id(i),matCode:code(i),matName:mats[i].name,qty:i+1,supplier:'合成廠商',date:todayStr(),qcStatus:i%4===3?'待品檢':i%4===2?'品檢不合格':'品檢通過',stStatus:i%4===3?'待入庫':i%4===2?'退回':'已入庫'}));
   window._PICK_DATE='0';window._picksLoaded=true;window._inboundsLoaded=true;
   inboundListFilters().date='0';
   CURRENT_TAB='picking';const pickView=renderPicking();
   CURRENT_TAB='inbound';const inboundView=renderInbound();
   const labels=[...Object.keys(PILL),'未來新狀態','constructor',''];
   main.innerHTML='<div id="test-pick">'+pickView+'</div><div id="test-inbound">'+inboundView+'</div>'+
    '<section id="samples">'+labels.map(pill).join('')+['err','warn','ok','info'].map(l=>healthBadge(l,l)).join('')+
    '<span class="pill">無分類</span></section>';
   const real=(id,label)=>{
    const el=all(id+' tbody .pill').find(el=>el.textContent===label);
    ok(el&&el.getClientRects().length,'missing visible '+label);return el;
   };
   const shortage=real('#test-pick','缺料待補'),pending=real('#test-inbound','待入庫');
   if(!baseline){
    ok(shortage.dataset.tone==='danger'&&pending.dataset.tone==='pending','status classification');
    ok($('#samples .pill[data-tone=neutral]'),'neutral fallback');
   }
   if(!baseline){
    for(const state of ['出貨中','已完成','已退貨','部分退貨','未知']){
     const item=document.createElement('span');item.className='corder-status';
     item.textContent=state;item.dataset.tone=corderReturnStatusColor(state).tone;
     $('#samples').appendChild(item);
    }
   }
   const canvas=document.createElement('canvas');canvas.width=canvas.height=1;
   const ctx=canvas.getContext('2d',{willReadFrequently:true});
   const pixel=css=>{ctx.clearRect(0,0,1,1);ctx.fillStyle=css;ctx.fillRect(0,0,1,1);return [...ctx.getImageData(0,0,1,1).data]};
   const lum=rgb=>rgb.slice(0,3).map(v=>v/255).map(x=>x<=.04045?x/12.92:((x+.055)/1.055)**2.4).reduce((z,v,i)=>z+v*[.2126,.7152,.0722][i],0);
   const result={themes:0,checks:0,min:Infinity,fail:[],examples:{}};
   const nodes=all('#mainContent .pill,#mainContent .corder-status');
   for(const key of Object.keys(THEMES)){
    applyTheme(key);result.themes++;
    for(const el of nodes){
     const cs=getComputedStyle(el),fg=pixel(cs.color),bg=pixel(cs.backgroundColor);
     const a=lum(fg),b=lum(bg),ratio=(Math.max(a,b)+.05)/(Math.min(a,b)+.05);
     result.checks++;
     if(key==='industrial'&&(el===pending||el===shortage))result.examples[el.textContent]=+ratio.toFixed(2);
     if(!baseline&&(fg[3]!==255||bg[3]!==255||cs.backgroundImage!=='none'||cs.opacity!=='1'||ratio<4.5)){
      if(result.fail.length<5)result.fail.push([key,el.textContent,fg,bg,ratio]);
     }
     result.min=Math.min(result.min,ratio);
    }
   }
   applyTheme('industrial');
   return result;
  },baseline);
  console.log(JSON.stringify({width,...result,writes:writes.length}));
  assert.deepEqual(errors,[]);assert.deepEqual(writes,[]);assert.deepEqual(result.fail,[]);assert.ok(result.themes>=14);
  if(process.env.ERP_QA_OUTPUT){
   for(const [tab,label] of [['pick','缺料待補'],['inbound','待入庫']]){
    const cell=page.locator('#test-'+tab+' tbody .pill').filter({hasText:label}).first();
    await cell.scrollIntoViewIfNeeded();
    await cell.locator('..').screenshot({path:process.env.ERP_QA_OUTPUT+'/'+tab+'-'+width+'.png'});
   }
  }
  await page.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e.stack.slice(0,850));process.exitCode=1});
