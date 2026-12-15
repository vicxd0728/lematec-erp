// Local browser acceptance. No network access, real accounts or business writes.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const root=path.resolve(__dirname,'..');
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    for(const [width,height] of [[1366,860],[390,844],[820,1180],[1180,820]]){
      const ctx=await browser.newContext({viewport:{width,height},serviceWorkers:'block',hasTouch:width!==1366,timeZone:'America/Los_Angeles'});
      const failures=[],writes=[],opened=[];
      const id=i=>'10000000-1234-4777-8888-00000000000'+i;
      const rows=['assembly','domestic','overseas','domestic','assembly'].map((kind,i)=>({
        id:id(i),productId:id(8),number:'QA-00'+i,kind,planned:100,sku:'QA-M'+i,erpStatus:'待排程',
        issueState:'issued',due:'2026-12-17',progress:i===1?{allocated:40,quantity:20}:i===4?{allocated:100,quantity:50}:null,
        linkedAssembly:i===3?{id:id(0),number:'QA-000'}:null,daily:i===2?{target:10,quantity:0}:null,
        floorPlan:i?null:{startAt:'2026-12-17T16:30:00Z',issueBy:'2026-12-17T15:30:00Z'}
      }));
      let offline=false;
      await ctx.route('**/*',async route=>{
        const req=route.request(),u=new URL(req.url());
        if(req.method()!=='GET'){writes.push(u.pathname);return route.abort();}
        if(u.pathname==='/api/workstation/orders'){
          if(offline)return route.fulfill({status:503,json:{error:'offline'}});
          return route.fulfill({json:{source:'notion',orders:rows,readAt:new Date().toISOString()}});
        }
        if(u.pathname==='/api/workstation/order'){
          const source=rows.find(r=>r.id===u.searchParams.get('id'));
          opened.push(source?.id);
          return route.fulfill({json:{source:{...source,writable:false},batches:[],pauseReasons:{}}});
        }
        if(u.origin==='http://127.0.0.1:8426'){
          const file=u.pathname==='/'?(process.env.QA_HTML||path.join(root,'index.html')):
            u.pathname==='/erp-workstation.js'&&process.env.QA_JS?process.env.QA_JS:path.join(root,u.pathname);
          if((file===process.env.QA_HTML||file===process.env.QA_JS||file.startsWith(root+path.sep))&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
        }
        return route.abort();
      });
      const page=await ctx.newPage();page.setDefaultTimeout(5000);
      page.on('pageerror',e=>failures.push(e.message));
      const btn=name=>page.getByRole('button',{name,exact:true});
      const tab=name=>page.getByRole('tab',{name,exact:true});
      async function shot(name){
        const section=page.locator(name==='risk'?'.production-plan-kpis':'[data-queue-order]').first();
        await section.evaluate(el=>el.scrollIntoView({block:'center',behavior:'instant'}));
        await page.waitForTimeout(800);
        const excess=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
        assert.ok(excess<=1,'overflow '+excess);
        if(process.env.QA_SHOTS){
          fs.mkdirSync(process.env.QA_SHOTS,{recursive:true});
          await page.screenshot({animations:'disabled',path:path.join(process.env.QA_SHOTS,name+'-'+width+'.png')});
        }
      }
      await page.goto('http://127.0.0.1:8426/',{waitUntil:'domcontentloaded'});
      await page.locator('#bootSplash').waitFor({state:'hidden',timeout:20000});
      await page.evaluate(({rows,width})=>{
        TOKEN='fixture';ROLE=width===390?'manager':'vic';
        document.querySelector('#loginScreen').style.display='none';
        document.querySelector('#app').style.display='flex';
        loadTabData=async()=>{};loadNotes=async()=>{};
        for(const key of ['core','inbounds','leaves','notes','corders','picks','customers'])markLoaded(key);
        orders=rows.map(r=>({...r,no:r.number,matCode:r.sku,qty:r.planned,deadline:r.due,status:r.erpStatus,
          orderType:{assembly:'半成品',domestic:'國內',overseas:'國外'}[r.kind]}));
        orderTimelineNotion=async(method,endpoint)=>({has_more:false,results:endpoint.includes(DB.schedule)?[{
          id:'20000000-1234-4777-8888-000000000000',properties:{
            '排程名稱':{title:[{plain_text:'QA 組裝計畫'}]},'類型':{select:{name:'生產'}},
            '狀態':{select:{name:'待開始'}},'關聯訂單號':{rich_text:[{plain_text:rows[1].id}]},
            '開始日期':{date:{start:'2026-12-15'}},'結束日期':{date:{start:'2026-12-16'}}}
        }]:orders.map(o=>({id:o.id,properties:{'訂單號':{title:[{plain_text:o.no}]},'訂單類型':{select:{name:o.orderType}},
          '料件編號':{rich_text:[{plain_text:o.matCode}]},'成品':{relation:[{id:o.productId}]},'訂購數量':{number:o.qty},'交期':{date:{start:o.deadline}}}}))});
        fetchWorkerInventoryVersions=async()=>null;
        pickingWorkerRequest=async()=>({source:'supabase',rows:rows.map((r,i)=>({id:'pick'+i,pick_number:'PK-'+i,source_order_notion_page_id:r.id,
          status:'已領料',production_quantity:100,items:[{required_quantity:10,picked_quantity:10}]}))});
        progressCenterView='orders';showTab('schedule');
      },{rows,width});
      assert.equal(await tab('待安排生產').count(),0);
      await tab('📅 生產排程').click();
      await tab('排程表').waitFor();
      await page.locator('.production-plan-card').filter({hasText:'00:30'}).waitFor();
      await btn('月曆').click();
      await page.evaluate(()=>{scheduleFilters.month='2026-12';updateScheduleFilter('day','2026-12-01')});
      assert.equal(await page.locator('.production-plan-card').count(),0);
      await page.locator('[data-focus="deliveryRisk"]').click();
      assert.equal(await page.locator('.production-plan-card').count(),1);
      assert.equal(await page.locator('.production-plan-card [data-schedule-id]').count(),0);
      await shot('risk');
      await btn('清除篩選').click();
      assert.equal(await page.locator('.production-plan-card').count(),2);
      offline=true;
      await btn('重新整理').click();
      await page.getByText(/現場開工時間未完整讀取/).waitFor();
      assert.equal(await page.locator('.production-plan-card').count(),1);
      offline=false;
      await tab('待安排生產').click();
      await page.locator('[data-stage="全部"]').waitFor();
      assert.equal(await page.locator('[data-queue-order]').count(),4);
      await page.locator('[data-stage="已全數派工"]').click();
      assert.equal(await page.locator('[data-queue-order]').count(),1);
      assert.equal(await btn('到生管派工').count(),0);
      await page.locator('#queueSearch').fill('QA-001 PK-1');
      await btn('搜尋').click();
      await page.getByText('尚未派工 60 件',{exact:true}).waitFor();
      assert.equal(await page.locator('[data-queue-order]').count(),1);
      await btn('清除').click();
      await page.locator('[data-stage="可派工"]').click();
      assert.equal(await page.locator('[data-queue-order]').count(),2);
      await shot('queue');
      await page.locator('[data-queue-order="'+id(0)+'"]').getByText('到生管派工').click();
      await page.locator('#erp-workstation h3').filter({hasText:'QA-000'}).waitFor();
      assert.equal(opened.at(-1),id(0));
      assert.deepEqual(failures,[]);assert.deepEqual(writes,[]);
      console.log(width,'PASS calendar, source failure, queue, dispatch UUID, no writes');
      await ctx.close();
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
