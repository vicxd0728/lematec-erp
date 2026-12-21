const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const assert=require('node:assert/strict'), path=require('node:path');
const states=['materials','draft','ready','active','review','missing','withdrawn','error','ready','active'];
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{
    for(const width of [1366,820,390,360]){
      const page=await browser.newPage({viewport:{width,height:width===820?1180:840}});
      page.setDefaultTimeout(5000);
      let reads=0;
      await page.route('**/*',async route=>{
        const req=route.request(), url=new URL(req.url());
        if(url.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset=utf-8><div id="host"></div>'});
        if(req.method()!=='GET'||!url.searchParams.has('catalog'))return route.abort();
        reads++;
        const ids=url.searchParams.get('catalog').split(',');
        assert.ok(ids.length<=8);
        const rows=ids.map(id=>{
          const i=Number(id),stage=states[i];
          if(stage==='error')return {id,state:'error'};
          const files={count:4,photos:4,product:4},last={at:Date.parse('2026-12-21T18:22:00Z'),actor:'manager',kind:'draft'};
          if(stage==='materials')return {id,stage,files,last:{...last,actor:'unknown',kind:'upload'}};
          if(stage==='missing')return {id,stage,files:{count:0,photos:0,product:0}};
          return {id,stage,files,last,active:i===2?2:stage==='active'?3:null,version:3,
            meta:{author:'測試整理人',included:2,tools:1,steps:3,stepPhotos:1,gaps:i===1?['前置作業','品檢條件']:[]}};
        });
        return route.fulfill({json:{rows}});
      });
      await page.goto('https://erp.invalid/');
      await page.addScriptTag({path:path.resolve(process.env.QA_BUILD||'.','erp-instructions.js')});
      await page.evaluate(()=>{
        Object.assign(window,{TOKEN:'fixture',ROLE:'vic',PROXY:location.origin,erpWorkerHeaders:h=>h});
        const items=Array.from({length:12},(_,i)=>({id:'m'+i,supabaseId:String(i),type:i===11?'半成品':'成品',
          code:i===10?'s-omit':'QA-FLT-'+String(i).padStart(2,'0'),name:'測試用組裝成品'}));
        erpInstructions.catalog(document.querySelector('#host'),items,items.map(m=>({parentId:m.id,childId:'item',qty:1})));
      });
      await page.getByText(/符合 10 項 · 1 項讀取異常/).waitFor();
      assert.equal(await page.locator('.wi-row').count(),8);
      assert.equal(await page.locator('.wi-row').evaluateAll(rows=>rows.every(el=>el.scrollWidth<=el.clientWidth+1)),true);
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      assert.match(await page.locator('[data-stage=materials]').innerText(),/未記錄[\s\S]*2026-12-22 02:22/);
      assert.match(await page.locator('[data-stage=draft]').innerText(),/待補 前置作業、品檢條件/);
      if(process.env.QA_SHOTS)await page.screenshot({path:path.join(process.env.QA_SHOTS,width+'-stages.png'),fullPage:true});
      await page.locator('[data-action=next]').click();
      assert.equal(await page.locator('.wi-row').count(),2);
      await page.locator('[data-filter=active]').click();
      assert.equal(await page.locator('.wi-row').count(),3);
      await page.getByText('現場 V.2').waitFor();
      await page.locator('[data-filter=ready]').click();
      assert.equal(await page.locator('.wi-row').count(),2);
      await page.locator('select').selectOption('empty');
      assert.equal(await page.locator('.wi-row').count(),1);
      assert.equal(reads,2);
      console.log(width,'OK filters, missing vs failed, legacy, revision, paging, responsive');
      await page.close();
    }
  }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
