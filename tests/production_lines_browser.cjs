// Chrome desktop/mobile UI with the actual Worker, isolated Notion, Supabase and SQLite.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const fixture=require('./instructions.cjs');
const shots=process.env.QA_SHOTS;
if(shots)fs.mkdirSync(shots,{recursive:true});
async function check(browser,width){
  const f=await fixture();
  f.source.erpStatus='生產中';f.state.issued=true;
  const height=({768:1024,1180:820,1280:800})[width]||(width<500?844:940);
  const tablet=width>=768&&width<1366,touch=width!==1366;
  const ctx=await browser.newContext({viewport:{width,height},isMobile:touch,hasTouch:touch,serviceWorkers:'block'});
  const page=await ctx.newPage();
  const writes=[],errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(10000);page.on('dialog',d=>d.accept());
  const shot=async name=>{if(shots)await page.screenshot({path:path.join(shots,width+'-'+name+'.png')});};
  await ctx.route('**/*',async route=>{
    const r=route.request(),u=new URL(r.url()),file=u.pathname;
    if(u.hostname==='erp.invalid'){
      const filename=file==='/'?'index.html':file==='/workstation/'?'erp-workstation-floor.html':file.slice(1);
      if(/^(?:index\.html|erp-workstation-floor\.html|erp-[a-z-]+\.js)$/.test(filename))
        return route.fulfill({path:path.resolve(process.env.QA_BUILD||'.',filename)});
    }
    // Deep links fetch the adjacent picker separately. Full list integration is in workstation_sync_browser.
    if(file==='/api/workstation/orders'&&r.method()==='GET')
      return route.fulfill({json:{orders:[{...f.source,sku:f.parent.sku,planned:100}]}});
    if(/^\/api\/(?:instructions|workstation\/(?:order|access|events|instructions))$/.test(file)){
      const req=new Request(r.url(),{method:r.method(),headers:r.headers(),body:r.postData()??undefined});
      const res=await f.send(req);
      if(r.method()==='POST'&&!u.searchParams.has('adopt')&&!u.searchParams.has('session')){
        assert.equal(file,'/api/workstation/events');writes.push(r.postDataJSON());
        if(writes.length===1&&res.ok)return route.abort();
      }
      return route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:await res.text()});
    }
    return route.abort();
  });
  const button=name=>page.getByRole('button',{name,exact:true});
  const see=async text=>page.getByText(text,{exact:false}).first().waitFor();
  const fits=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
  try{
    await page.goto('https://erp.invalid/');
    await page.evaluate(async({source,parent})=>{
      TOKEN='fixture';ROLE='vic';CURRENT_TAB='schedule';await openInstructionSession(ROLE,await hashAdminPin('test-vic'));
      document.querySelector('#loginScreen').style.display='none';
      document.querySelector('#app').style.display='block';
      supabaseInventoryMats=[mapSupabaseInventoryMaterial({...parent,supabase_id:parent.id,notion_page_id:source.productId,stock:20})];
      for(const [code,type] of [['S-QA','成品'],['QA-F','半成品'],['QA-Y','零件'],['QA-buy','成品']]){
        supabaseInventoryMats.push(mapSupabaseInventoryMaterial({sku:code,material_type:type,supabase_id:crypto.randomUUID(),notion_page_id:crypto.randomUUID()}));
      }
      _supabaseInventoryState.loaded=true;_supabaseInventoryState.error='';
      boms=[{parentId:source.productId,childId:'QA-07',qty:0.0085}];
      for(const m of supabaseInventoryMats.slice(1,4))boms.push({parentId:m.id,childId:'QA-07',qty:1});
      showTab('schedule');
    },{source:f.source,parent:f.parent});
    const tab=page.getByRole('tab',{name:'工作指導書',exact:true});
    await tab.click();
    assert.equal(await tab.getAttribute('aria-selected'),'true');
    const catalog=page.locator('[data-wi-catalog]');
    await catalog.getByText('未建立',{exact:true}).waitFor();
    assert.equal(await catalog.locator('[data-list] button').count(),1);
    assert.match(await catalog.locator('[data-list]').innerText(),/QA-FLT/);
    assert.equal(await catalog.locator('select').count(),0);
    await catalog.locator('input').fill('unknown-123');
    await see('沒有符合的料件');
    await catalog.locator('input').fill('QA-FLT');
    await catalog.getByText('未建立',{exact:true}).waitFor();
    await page.evaluate(()=>renderLoadedTab('schedule'));
    assert.equal(await catalog.locator('input').inputValue(),'QA-FLT');
    await fits();await shot('catalog');
    await catalog.getByText('開啟',{exact:true}).click();
    await see('0.0085 KG');
    await page.locator('[data-wi-panel]').getByText('關閉',{exact:true}).click();
    await page.evaluate(()=>showTab('inventory'));
    assert.equal(await page.locator('.inv-report-tabs').getByText('工作指導書').count(),0);
    await page.evaluate(async()=>{ROLE='manager';await openInstructionSession(ROLE,await hashAdminPin('test-manager'));progressCenterView='orders';showTab('schedule');});
    await tab.click();
    await catalog.getByText('未建立',{exact:true}).waitFor();
    await page.evaluate(()=>{ROLE='production';showTab('schedule');setProgressCenterView('wi');});
    assert.equal(await tab.count(),0);
    assert.equal(await catalog.count(),0);
    await page.evaluate(()=>{localStorage.setItem('lt','test');localStorage.setItem('lr','production');});
    await page.goto('https://erp.invalid/workstation/?order='+f.source.id);
    const radio=i=>page.locator('input[name=productionLine][value=line'+i+']');
    const crew=page.getByLabel('本次工作人數');
    const start=button('開始生產');
    const tap=async locator=>touch?locator.tap():locator.click();
    for(let i=0;i<4;i++)await tap(button('增加一人'));
    await tap(button('減少一人'));
    assert.equal(await crew.inputValue(),'3');await start.click();assert.equal(writes.length,0);
    await radio(1).check();await see('尚無核准版');
    await fits();await shot('line1');
    await start.click();await button('續接原回執').click();
    await see('目前作業 · 產線一');
    assert.deepEqual(writes[0],writes[1]);
    await page.reload();await see('目前作業 · 產線一');
    await tap(page.locator('#hud-mode'));
    await tap(button('正常版'));
    const nav=page.locator('.ws-shortcuts');
    assert.equal(await nav.isVisible(),touch);
    if(touch){
      await tap(nav.getByText('時段回報'));
      assert.ok(await page.locator('.ws-shift-report').evaluate(el=>el.open));
      await tap(nav.getByText('報工作業'));
    }
    await tap(page.locator('.ws-during>summary'));
    const qty=page.locator('.ws-single-count input[type=number]');
    const undo=button('復原上次加件');
    await tap(button('本次完成數加 5'));await tap(button('本次完成數加 10'));
    assert.equal(await qty.inputValue(),'15');
    await tap(undo);assert.equal(await qty.inputValue(),'5');
    await fits();await shot('count');
    if(tablet){
      const note=page.locator('.ws-running-fields details input');
      await tap(page.locator('.ws-running-fields summary'));await note.fill('第二站組裝');
      for(const size of [{width:height,height:width},{width,height}]){
        await page.setViewportSize(size);await page.waitForTimeout(200);await fits();
        assert.equal(await qty.inputValue(),'5');assert.equal(await note.inputValue(),'第二站組裝');
        assert.equal(await nav.evaluate(el=>getComputedStyle(el).position),'fixed');
        assert.ok(await button('停止計時').evaluate(el=>el.offsetHeight>=50));
        assert.equal(writes.length,2);
      }
      await note.fill('');await tap(page.locator('.ws-running-fields summary'));
    }
    await tap(undo);assert.equal(await qty.inputValue(),'');
    await qty.fill('99');await tap(button('本次完成數加 10'));assert.equal(await qty.inputValue(),'100');
    await tap(undo);assert.equal(await qty.inputValue(),'99');
    await qty.fill('');assert.ok(await undo.isDisabled());assert.equal(writes.length,2);
    await page.getByText('暫停作業／換線',{exact:true}).click();
    const pause=button('暫停');
    await pause.locator('..').locator('select').selectOption('lineChange');await pause.click();
    await see('上次作業 · 產線一');assert.equal(await page.locator('input[name=productionLine]:checked').count(),0);
    await radio(2).check();await crew.fill('2');await fits();await shot('switch');
    await start.click();await see('目前作業 · 產線二');
    await tap(page.locator('.ws-during>summary'));
    const stop=button('停止計時');
    await stop.locator('..').locator('input[type=number]').fill('4');await stop.click();
    await see('上次作業 · 產線二');
    await page.reload();await see('已回報 4 / 100 件');assert.ok(await radio(2).isChecked());
    const history=page.locator('details').filter({has:page.locator('summary').filter({hasText:'操作回執'})}).last();
    await history.locator('summary').click();await history.scrollIntoViewIfNeeded();
    const receipts=await history.innerText();assert.match(receipts,/產線一/);assert.match(receipts,/產線二/);
    assert.deepEqual(writes.map(w=>w.type),['start','start','pause','resume','end_session']);
    assert.equal(f.db().prepare('SELECT COUNT(*) AS n FROM floor_events').get().n,5);
    await fits();await shot('receipts');assert.deepEqual(errors,[]);
    await f.call(f.path,'vic',await f.command('draft'));
    await f.call(f.path,'manager',await f.command('publish'));
    await page.evaluate(()=>{localStorage.setItem('lt','fixture');localStorage.setItem('lr','manager');});
    await page.reload();
    const card=page.locator('[data-wi-order]');
    await card.getByText(/開工時與目前核准版不同/).waitFor();
    await card.locator('[data-action=open]').click();
    const panel=page.locator('[data-wi-panel]');
    await panel.getByText(/主管核對本批新版/).click();
    await panel.getByLabel('本批適用原因').fill('已核對本批圖面');
    await panel.locator('[data-action=adopt]').click();
    await card.getByText(/核准版 V.2/).waitFor();
    await card.locator('[data-action=open]').click();await see('已核對本批圖面');
    await fits();await shot('adopted');
    assert.equal(f.db().prepare('SELECT COUNT(*) AS n FROM floor_events').get().n,5);
    assert.deepEqual(errors,[]);
    console.log(width,'OK batch adoption, catalog, start, lost receipt, retry, reload, pause/switch, 4/100, history');
  }catch(e){console.error(errors,await page.evaluate(()=>document.body.innerText.slice(-470)));await shot('fail');throw e;}
  finally{await ctx.close();f.close();}
}
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 try{for(const width of [1366,390,320,768,1180,1280])await check(browser,width);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
