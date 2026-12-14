const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const fixture=require('./instructions.cjs');
const shots=process.env.QA_SHOTS;
if(shots)fs.mkdirSync(shots,{recursive:true});
async function check(browser,width){
  const f=await fixture();
  const ctx=await browser.newContext({viewport:{width,height:width<500?844:960},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'});
  const errors=[],writes=[];
  const page=await ctx.newPage();
  page.setDefaultTimeout(5000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>d.accept(d.type()==='prompt'?'驗收覆核人':undefined));
  let lose=true,offline=false,loseQuestion=true;
  const shoot=async name=>{if(shots)await page.screenshot({path:path.join(shots,width+'-'+name+'.png')});};
  await ctx.route('**/*',async route=>{
    const r=route.request(),u=new URL(r.url()),file=u.pathname;
    if(u.hostname==='erp.invalid'){
      const filename=file==='/'?'index.html':file==='/workstation/'?'erp-workstation-floor.html':file.slice(1);
      if(/^(?:index\.html|erp-workstation-floor\.html|erp-[a-z-]+\.js)$/.test(filename))
        return route.fulfill({path:path.resolve(process.env.QA_BUILD||'.',filename)});
    }
    if(/^\/api\/(?:instructions|workstation\/(?:order|access|instructions))$/.test(file)){
      if(offline&&file.endsWith('/instructions'))return route.abort();
      const req=new Request(r.url(),{method:r.method(),headers:r.headers(),body:r.postData()??undefined});
      const result=await f.send(req);
      if(r.method()==='POST'){
        writes.push([file,r.postDataJSON().op]);
        if(lose){lose=false;return route.abort();}
        if(loseQuestion&&file==='/api/workstation/instructions'&&result.ok){loseQuestion=false;return route.abort();}
      }
      return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:await result.text()});
    }
    return route.abort();
  });
  try{
    await page.goto('https://erp.invalid/');
    await page.evaluate(({source,parent})=>{
      TOKEN='fixture';ROLE='vic';
      document.querySelector('#loginScreen').style.display='none';
      document.querySelector('#app').style.display='none';
      supabaseInventoryMats=[mapSupabaseInventoryMaterial({...parent,supabase_id:parent.id,notion_page_id:source.productId,stock:20,safety_stock:5})];
      _supabaseInventoryState.loaded=true;_supabaseInventoryState.error='';
      const host=document.createElement('div');host.style='position:fixed;inset:0;overflow:auto';document.body.append(host);host.innerHTML=renderInventory();
    },{source:f.source,parent:f.parent});
    await page.locator('[data-material-id]').click();
    const button=a=>page.locator('[data-action="'+a+'"]');
    const panel=page.locator('[data-wi-panel]');
    const see=async(text)=>panel.getByText(text,{exact:false}).first().waitFor();
    const fits=async()=>assert.ok(await page.locator('[data-wi-panel]').locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    await page.locator('[data-wi-product]').click();
    await see('0.0085 KG');await button('edit').click();
    for(const [k,v] of Object.entries({...f.doc,...f.doc.steps[0]})){
      if(k!=='steps')await page.locator('[data-field="'+k+'"]').fill(v);
    }
    await button('add').click();await button('remove').last().click();
    await page.locator('[data-field=link]').fill('https://example.invalid/qa-tutorial');
    const photo=await page.evaluate(()=>{
      const canvas=document.createElement('canvas');canvas.width=360;canvas.height=75;
      const ctx=canvas.getContext('2d');ctx.fillStyle='#daf2ed';ctx.fillRect(0,0,360,75);
      ctx.fillStyle='#164b4d';ctx.font='bold 19px sans-serif';ctx.fillText('QA-07    ↑    合成驗收圖',40,45);
      return canvas.toDataURL('image/jpeg').split(',')[1];
    });
    await page.locator('[data-photo]').setInputFiles({name:'fixture.jpg',mimeType:'image/jpeg',buffer:Buffer.from(photo,'base64')});
    await panel.locator('img').waitFor();
    await fits();await button('save').click();await button('retry').click();
    await button('approve').waitFor();assert.equal(writes[0][1],writes[1][1]);
    assert.equal((await f.call(f.floor,'production')).current,null);
    await button('approve').click();await see('現場核准版 V.2');await fits();await shoot('erp');
    await button('close').click();
    await page.evaluate(()=>{localStorage.setItem('lt','test');localStorage.setItem('lr','production');});
    await page.goto('https://erp.invalid/workstation/?order='+f.source.id);
    const card=page.locator('[data-wi-order]');
    await card.getByText(/核准版 V.2/).waitFor();
    await shoot('order');await card.locator('button').click();
    await see('核對標示方向');await fits();
    assert.equal(await panel.locator('img').evaluate(async img=>{await img.decode();return img.naturalWidth;}),360);
    assert.equal(await button('edit').count(),0);
    await panel.locator('summary').click();await see('0.0085 KG');await shoot('floor');
    assert.equal(await panel.locator('a').getAttribute('href'),'https://example.invalid/qa-tutorial');
    await panel.getByText('這一步有疑問').click();
    assert.equal(await panel.locator('select').inputValue(),'1');
    await panel.locator('textarea').fill('照片方向跟圖面不一樣，請確認。');
    await fits();await shoot('question');
    await button('submitMessage').click();await see('重試原留言');
    await button('submitMessage').click();await see('已送達主管留言區');await see('待主管回覆');
    assert.equal(writes[3][1],writes[4][1]);
    await button('close').click();
    await page.evaluate(()=>{localStorage.removeItem('lt');localStorage.removeItem('lr');});
    const manager=await ctx.newPage();
    manager.setDefaultTimeout(5000);
    manager.on('pageerror',e=>errors.push(e.message));
    await manager.goto('https://erp.invalid/');
    await manager.evaluate(({source,parent})=>{
      TOKEN='fixture';ROLE='manager';
      document.querySelector('#loginScreen').style.display='none';
      document.querySelector('#app').style.display='block';
      supabaseInventoryMats=[mapSupabaseInventoryMaterial({...parent,supabase_id:parent.id,notion_page_id:source.productId,stock:20})];
      _supabaseInventoryState.loaded=true;_supabaseInventoryState.error='';
      boms=[{parentId:source.productId,childId:'QA-07',qty:0.0085}];showTab('schedule');
    },{source:f.source,parent:f.parent});
    await manager.getByRole('tab',{name:'工作指導書 · 1 待回覆'}).click();
    await manager.getByText('現場留言 · 1 待回覆').click();
    const inbox=manager.locator('[data-wi-panel]');
    await inbox.getByText('照片方向跟圖面不一樣，請確認。').waitFor();
    await inbox.getByText(/SFG-QA-001 · QA-FLT/).waitFor();
    await inbox.getByText(/V.2 · 步驟 1/).waitFor();
    await inbox.locator('[data-action=reply]').click();
    await inbox.locator('textarea').fill('請先暫停這一步，已請組長到現場確認。');
    assert.ok(await inbox.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    if(shots)await manager.screenshot({path:path.join(shots,width+'-inbox.png')});
    await inbox.locator('[data-action=submitMessage]').click();
    await inbox.getByText('已回覆 · #1').waitFor();
    await inbox.locator('[data-action=close]').click();
    await manager.getByText('現場留言 · 0 待回覆').waitFor();
    await manager.close();
    await card.locator('button').click();await button('questions').click();
    await see('請先暫停這一步');await fits();await shoot('reply');
    await panel.locator('textarea').fill('尚未送出的問題');
    f.line.quantity=0.01;
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await see('內容已變更');assert.equal(await panel.getByText('核對標示方向').count(),0);
    assert.equal(await panel.locator('textarea[readonly]').inputValue(),'尚未送出的問題');
    assert.equal(await button('submitMessage').count(),0);
    await button('close').click();
    await card.locator('button').click();await see('BOM 已變更');await see('0.01 KG');
    assert.equal(await panel.getByText('核對標示方向').count(),0);await shoot('hold');
    await button('close').click();
    offline=true;await card.locator('button').click();await see('無法核對最新版本');
    assert.equal(await panel.getByText('核對標示方向').count(),0);
    assert.deepEqual(writes.map(w=>w[0]),[...Array(3).fill('/api/instructions'),...Array(2).fill('/api/workstation/instructions'),'/api/instructions']);
    assert.deepEqual(errors,[]);
    console.log(width,'OK ERP draft/publish, floor BOM/photo/video, comment retry, manager inbox/reply, hold on change/offline, no overflow or inventory writes');
  }catch(e){
    console.error(errors,await page.evaluate(()=>[document.querySelector('[data-wi-panel]')?.shadowRoot?.querySelector('dialog')?.innerText,document.querySelector('[data-wi-order]')?.shadowRoot?.querySelector('.strip')?.innerText,document.body.innerText.slice(-240)]));
    await shoot('fail');throw e;
  }finally{await ctx.close();f.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{for(const width of [1366,390,360])await check(browser,width);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
