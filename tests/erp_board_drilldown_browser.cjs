// Isolated view tests. All non-fixture traffic is blocked, including service workers.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true,args:['--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
  try{
    for(const width of [1366,390,1024,768]){
      const page=await browser.newPage({viewport:{width,height:width===1024?768:900},hasTouch:width<1300,serviceWorkers:'block'});
      const errors=[];
      page.setDefaultTimeout(8000);
      page.on('pageerror',e=>errors.push(e.message));
      await page.route('**/*',route=>{
        const url=new URL(route.request().url());
        if(url.origin==='https://erp.invalid'&&(/^\/erp-[a-z-]+\.(css|js)$/.test(url.pathname)||url.pathname==='/'))
          return route.fulfill({path:path.join(__dirname,'..',url.pathname==='/'?'index.html':url.pathname.slice(1))});
        return route.abort();
      });
      await page.goto('https://erp.invalid/');
      await page.evaluate(()=>{
        TOKEN='qa';ROLE='vic';
        document.getElementById('loginScreen').style.display='none';
        document.getElementById('app').style.display='flex';
        loadTabData=async()=>{};loadNotes=async()=>{};_notesLoaded=true;
        for(const key of ['core','inbounds','leaves','notes','corders','picks','customers'])markLoaded(key);
        mats=[{id:'x',code:'QA-1',name:'合成料號',stock:25,safe:3}];
        supabaseInventoryMats=mats;_supabaseInventoryState.loaded=true;
        const base={qty:10,productId:'x',created:todayStr(),status:'待領料'};
        orders=[
          {...base,id:'qa1',no:'QA-QC',status:'品檢異常',orderType:'國內'},
          {...base,id:'qa2',no:'QA-DOM',orderType:'domestic',deadline:'2020-01-01'},
          {...base,id:'qa3',no:'QA-SHP',orderType:'shopee'},
          {...base,id:'qa4',no:'QA-EXPORT',orderType:'國外',matCode:'S-QA'},
          {...base,id:'qa5',no:'QA-SFG',orderType:'sfg'}];
        inbounds=[{id:'in1',no:'QA-IN',qcStatus:'待品檢',qty:3,matId:'x'}];
        window._qcPendingSearch={orders:{q:'old',draft:'old'},inbound:{q:'old',draft:'old'}};
        showTab('ops');
      });
      const click=el=>width<1300?el.tap():el.click();
      const main=page.locator('#mainContent');
      const qc=page.locator('.ops-card').filter({hasText:'品管待檢及複檢'});
      const pick=page.locator('.ops-card').filter({hasText:'待領料'});
      assert.equal(await page.locator('.ops-total-num').innerText(),'6');
      assert.match(await page.locator('.ops-total').innerText(),/待辦項次[\s\S]*ERP 原單 4 張/);
      assert.equal(await pick.locator('.ops-count').innerText(),'3');
      await click(pick);
      await main.getByText('QA-DOM',{exact:false}).first().waitFor();
      const list=await main.innerText();
      for(const id of ['QA-DOM','QA-EXPORT','QA-SFG'])assert.ok(list.includes(id));
      assert.doesNotMatch(list,/QA-SHP/);
      for(const [label,id] of [['訂單 1','QA-QC'],['入料 1','QA-IN']]){
        await page.evaluate(()=>showTab('ops'));
        assert.equal(await qc.locator('.ops-count').innerText(),'2');
        const button=qc.getByRole('button',{name:label,exact:true});
        assert.ok(await button.evaluate(el=>{
          const r=el.getBoundingClientRect(),c=el.closest('.ops-card').getBoundingClientRect();
          return r.height>=44&&r.left>=c.left&&r.right<=c.right&&r.bottom<=c.bottom;
        }));
        await button.scrollIntoViewIfNeeded();
        if(process.env.QA_SHOTS)await page.screenshot({path:path.join(process.env.QA_SHOTS,width+'-ops.png')});
        await click(button);
        await main.getByText(id,{exact:false}).first().waitFor();
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      }
      await page.evaluate(()=>{inbounds=[];showTab('ops')});
      await click(qc);await main.getByText('QA-QC',{exact:false}).first().waitFor();
      assert.deepEqual(errors,[]);
      console.log(width,'PASS scope, distinct original orders, QC drill-down and single queue');
      await page.close();
    }
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
