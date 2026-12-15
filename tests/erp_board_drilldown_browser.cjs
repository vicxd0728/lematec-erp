// Isolated view tests. All non-fixture traffic is blocked, including service workers.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const path=require('node:path'),assert=require('node:assert/strict');
(async()=>{
  const browser=await chromium.launch({...(process.env.QA_BROWSER_PATH?{executablePath:process.env.QA_BROWSER_PATH}:{channel:'chrome'}),headless:true,args:['--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']});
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
      await page.evaluate(()=>{
        orderOverdueView={only:true,day:'2026-12-14'};
        dashboardGo('orders','production-active');
      });
      assert.deepEqual(await page.evaluate(()=>[orderOverdueView.only,orderOverdueView.day]),[false,'']);
      await page.evaluate(()=>{
        notes=Array.from({length:35},(_,i)=>({id:'qa-'+i,title:'QA-TODO-'+String(i).padStart(2,'0'),
          date:noteIsoDate(),remindDate:noteIsoDate(),pendingRoles:loginRoleLabel(),status:'待處理'}));
        markDataLoadMode('notes','recent',notes.length);
        window._NOTE_MOBILE_VIEW='calendar';
        Object.assign(getNoteFilters(),{q:'stale',draft:'stale'});
        showTab('ops');
      });
      const todo=page.locator('.ops-card').filter({hasText:'我的待辦'});
      assert.equal(await todo.locator('.ops-count').innerText(),'35');
      await click(todo);
      const panel=page.locator('.note-desktop-section:visible,.note-mobile-inbox:visible').filter({hasText:'我的待辦'}).first();
      assert.match(await panel.locator('.panel-title').innerText(),/我的待辦\s*35/);
      for(const expected of [12,24]){
        assert.equal(await panel.locator('.note-item').count(),expected);
        await click(panel.locator('[data-note-more]'));
      }
      assert.equal(await panel.locator('.note-item').count(),35);
      assert.equal(await panel.locator('[data-note-more]').count(),0);
      const lastNote=panel.getByText('QA-TODO-34',{exact:true});
      await lastNote.scrollIntoViewIfNeeded();
      assert.ok(await lastNote.evaluate(el=>{
        const rect=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(rect.left+5,rect.top+rect.height/2));
      }));
      if(width===390)assert.notEqual(await main.locator('.note-toolbar').evaluate(el=>getComputedStyle(el).position),'sticky');
      if(process.env.QA_SHOTS)await page.screenshot({path:path.join(process.env.QA_SHOTS,width+'-notes.png')});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.deepEqual(errors,[]);
      console.log(width,'PASS scope, distinct original orders, QC drill-down and single queue');
      await page.close();
    }
  }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
