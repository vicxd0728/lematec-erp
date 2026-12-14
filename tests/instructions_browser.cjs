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
  let lose=true,offline=false;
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
    f.line.quantity=0.01;
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await see('內容已變更');assert.equal(await panel.getByText('核對標示方向').count(),0);
    await button('close').click();
    await card.locator('button').click();await see('BOM 已變更');await see('0.01 KG');
    assert.equal(await panel.getByText('核對標示方向').count(),0);await shoot('hold');
    await button('close').click();
    offline=true;await card.locator('button').click();await see('無法核對最新版本');
    assert.equal(await panel.getByText('核對標示方向').count(),0);
    assert.deepEqual(writes.map(w=>w[0]),Array(3).fill('/api/instructions'));
    assert.deepEqual(errors,[]);
    console.log(width,'OK ERP draft/retry/publish, floor BOM + steps, hold on change/offline, no overflow or business writes');
  }catch(e){
    console.error(errors,await page.evaluate(()=>[document.querySelector('[data-wi-panel]')?.shadowRoot?.querySelector('dialog')?.innerText,document.querySelector('[data-wi-order]')?.shadowRoot?.querySelector('.strip')?.innerText,document.body.innerText.slice(-240)]));
    await shoot('fail');throw e;
  }finally{await ctx.close();f.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{for(const width of [1366,390,360])await check(browser,width);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
