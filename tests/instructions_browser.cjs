const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const fixture=require('./instructions.cjs');
const shots=process.env.QA_SHOTS;
if(shots)fs.mkdirSync(shots,{recursive:true});
async function check(browser,width){
  const f=await fixture();
  const options={viewport:{width,height:width<500?844:960},isMobile:width<500,hasTouch:width<500,serviceWorkers:'block'};
  const ctx=await browser.newContext(options),mgr=await browser.newContext(options),office=await browser.newContext(options);
  const errors=[],writes=[];
  const page=await ctx.newPage();
  page.setDefaultTimeout(12000);
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>d.accept(d.type()==='prompt'?'驗收覆核人':undefined));
  let lose=true,offline=false,loseQuestion=true,missPhoto=false,losePdf=true,blockPdf=width===390;
  const shoot=async name=>{if(shots)await page.screenshot({path:path.join(shots,width+'-'+name+'.png')});};
  const intercept=async route=>{
    const r=route.request(),u=new URL(r.url()),file=u.pathname;
    if(u.hostname==='erp.invalid'){
      if(file==='/icons/wi-lematec.png')return route.fulfill({path:path.resolve(process.env.QA_BUILD||'.','icons/wi-lematec.png')});
      if(['/manager/','/manager/app.js','/manager/style.css'].includes(file)){
        const name=file.split('/').pop()||'index.html';
        const asset=path.resolve(process.env.QA_BUILD||'preview','manager',name);
        if(name!=='index.html')return route.fulfill({path:asset});
        return route.fulfill({contentType:'text/html',body:fs.readFileSync(asset,'utf8').replace('data-manager-runtime="local"','data-manager-runtime="erp"')});
      }
      const filename=file==='/'?'index.html':file==='/workstation/'?'erp-workstation-floor.html':file.slice(1);
      if(/^(?:index\.html|erp-workstation-floor\.html|erp-[a-z-]+\.js)$/.test(filename))
        return route.fulfill({path:path.resolve(process.env.QA_BUILD||'.',filename)});
    }
    if(r.method()==='GET'&&file==='/api/workstation/orders')return route.fulfill({json:{orders:[],readAt:new Date().toISOString()}});
    if(r.method()==='GET'&&file==='/api/manager/today')return route.fulfill({json:{source:'erp',synthetic:false,orders:[],cases:[],history:[],day:'2026-12-14',dates:['2026-12-14','2026-12-15'],updatedAt:new Date().toISOString()}});
    if(r.method()==='GET'&&file==='/api/orders/readiness')return route.fulfill({json:{source:'notion+supabase',readAt:new Date().toISOString(),rows:[]}});
    if(r.method()==='GET'&&file==='/api/supply/jobs')return route.fulfill({json:{ok:true,rows:[]}});
    if(/^\/api\/(?:instructions|instruction-tasks|workstation\/(?:order|access|instructions))$/.test(file)){
      if(offline&&file.endsWith('/instructions'))return route.abort();
      if(missPhoto&&file==='/api/workstation/instructions'&&u.searchParams.has('file')){
        missPhoto=false;return route.abort();
      }
      const req=new Request(r.url(),{method:r.method(),headers:r.headers(),body:r.postData()??undefined});
      const pdf=r.method()==='POST'&&u.searchParams.has('file')&&r.postDataJSON().pdfVersion;
      if(pdf===2&&blockPdf)return route.fulfill({status:409,json:{error:'Drive 尚未就緒'}});
      const result=await f.send(req);
      if(pdf===2&&losePdf&&result.ok&&(await result.clone().json()).saved){losePdf=false;return route.abort();}
      if(r.method()==='POST'&&!u.searchParams.has('file')&&!u.searchParams.has('session')){
        writes.push([file,r.postDataJSON().op]);
        if(lose){lose=false;return route.abort();}
        if(loseQuestion&&file==='/api/workstation/instructions'&&result.ok){loseQuestion=false;return route.abort();}
      }
      return route.fulfill({status:result.status,headers:Object.fromEntries(result.headers),body:await result.text()});
    }
    return route.abort();
  };
  for(const context of [ctx,mgr,office])await context.route('**/*',intercept);
  try{
    const driveRow={id:f.parent.id,sku:f.parent.sku,folder:crypto.randomUUID(),sections:Array.from({length:7},()=>crypto.randomUUID())};
    await f.call('/api/instructions?drive=1','vic',{expected:0,rows:[driveRow]});
    const cloud=process.env.QA_CLOUD==='1'?require('./instruction_cloud.cjs')(f,driveRow):null;
    await page.goto('https://erp.invalid/');
    await page.evaluate(async({source,parent})=>{
      TOKEN='fixture';ROLE='vic';await openInstructionSession(ROLE,await hashAdminPin('test-vic'));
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
    await see('0.0085 KG');
    assert.equal(await panel.locator('a[href*="drive.google.com"]').count(),0);
    await button('choose-file').waitFor();await fits();
    await shoot('drive');await button('edit').click();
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
    await panel.locator('[data-section]').selectOption('2');
    const upload={name:'QA爆炸圖.jpg',mimeType:'image/jpeg',buffer:Buffer.from(photo,'base64')};
    await panel.locator('[data-upload]').setInputFiles(upload);
    await see(cloud?'Drive 已確認':'ERP 已儲存');await panel.locator('[data-upload]').setInputFiles(upload);
    await see('相同內容已存在');await panel.locator('[data-include]').check();
    if(cloud){
      await panel.locator('[data-upload]').setInputFiles([upload,{name:'檢驗.pdf',mimeType:'application/pdf',buffer:Buffer.concat([Buffer.from('%PDF-1.7'),Buffer.alloc(6291456)])}]);
      await see('Drive 已確認 1 份。相同內容已存在');
      assert.equal(cloud.files.size,2);
      assert.equal(await panel.locator('[data-include]:checked').count(),1);
    }
    await fits();await shoot('attachment');
    const tool=async label=>({name:label+'.jpg',mimeType:'image/jpeg',buffer:Buffer.from(await page.evaluate(label=>{
      const c=document.createElement('canvas');c.width=560;c.height=300;
      const g=c.getContext('2d');g.fillStyle='#e3ebf1';g.fillRect(0,0,560,300);
      g.fillStyle='#184258';g.font='bold 25px sans-serif';g.fillText('QA · '+label+'  /  合成示意',24,44);
      g.fillStyle='#47627b';g.fillRect(65,145,430,90);g.fillStyle='#94b1c5';g.fillRect(65,145,430,60);
      for(const x of [120,440]){g.fillStyle='#14384a';g.fillRect(x-18,100,36,72);g.fillStyle='#008779';g.beginPath();g.ellipse(x,100,18,8,0,0,Math.PI*2);g.fill();}
      g.fillStyle='#c44410';g.font='bold 42px sans-serif';g.fillText(label==='定位銷'?'↑':'→',260,130);
      return c.toDataURL('image/jpeg').split(',')[1];
    },label),'base64')});
    const firstTool=await tool('定位銷'),nextTool=await tool('固定座');
    const clickPick=async(action,files)=>{
      const pick=page.waitForEvent('filechooser');await button(action).click();await (await pick).setFiles(files);
    };
    await clickPick('tool-camera',firstTool);
    const tools=panel.locator('[data-tool-view] img');
    await tools.first().waitFor();
    await panel.locator('[data-caption]').fill('定位銷朝上');
    await clickPick('tool-album',[firstTool,nextTool]);
    await tools.nth(1).waitFor();await see('重複照片沿用原檔');
    assert.equal(await tools.count(),2);
    await panel.locator('[data-detach]').last().click();await see('原檔仍在素材庫');
    const files=(await f.call(f.path,'vic')).files.filter(x=>x.section===3);
    assert.equal(files.length,2);
    await panel.locator('[data-existing-tool]').selectOption(files.find(x=>x.name===nextTool.name).hash);
    await tools.nth(1).waitFor();
    assert.equal(await panel.locator('[data-caption]').first().inputValue(),'定位銷朝上');
    await panel.locator('[data-caption]').last().fill('固定座缺口朝右');
    await panel.locator('[data-tools]').evaluate(el=>el.closest('main').parentElement.scrollTop+=el.getBoundingClientRect().top-el.closest('dialog').getBoundingClientRect().top-150);
    await fits();await shoot('tool-editor');
    await page.locator('[data-photo]').setInputFiles({name:'fixture.jpg',mimeType:'image/jpeg',buffer:Buffer.from(photo,'base64')});
    await panel.locator('.step img').waitFor();
    await fits();await button('save').click();await button('retry').click();
    await button('approve').waitFor();assert.equal(writes[0][1],writes[1][1]);
    assert.equal((await f.call(f.floor,'production')).current,null);
    const countBefore=cloud?.files.size;
    await button('approve').click();await see('現場核准版 V.2');
    if(cloud){
      if(blockPdf){
        await see('無須再次發布');blockPdf=false;
        assert.equal((await f.call(f.path,'vic')).version,2);
        await button('archive').click();
      }
      await see('PDF 已歸檔 · V.2');
      assert.equal(losePdf,false);assert.equal(cloud.files.size,countBefore+1);
      const {pdf,version}=await f.call(f.path,'manager');
      assert.equal(version,2);assert.equal(pdf.section,7);assert.equal(pdf.mime,'application/pdf');
      const chunks=[];
      for(let offset=0;offset<pdf.size;){
        const r=await f.call(f.path+'&file='+pdf.hash+'&offset='+offset,'manager');
        assert.ok(r.next>offset);chunks.push(Buffer.from(r.data,'base64'));offset=r.next;
      }
      const bytes=Buffer.concat(chunks);
      assert.equal(bytes.length,pdf.size);assert.equal(bytes.subarray(0,8).toString(),'%PDF-1.4');
      assert.ok(bytes.includes('%%EOF'));
      await panel.locator('[data-view-file="'+pdf.hash+'"]').first().click();
      await see('下載 PDF 檢視');
      assert.equal(await panel.locator('a[download]').first().getAttribute('download'),pdf.name);
      if(shots)fs.writeFileSync(path.join(shots,width+'-WI-QA-FLT-V2.pdf'),bytes);
    }else await see('PDF 待歸檔');
    await fits();await shoot('erp');
    await button('close').click();
    await page.evaluate(()=>{localStorage.setItem('lt','test');localStorage.setItem('lr','production');});
    await page.goto('https://erp.invalid/workstation/?order='+f.source.id);
    const card=page.locator('[data-wi-order]');
    await card.getByText(/核准版 V.2/).waitFor();
    await shoot('order');missPhoto=true;await card.locator('[data-action=open]').click();
    await see('核對標示方向');await fits();assert.equal(await panel.locator('a[href*="drive.google.com"]').count(),0);
    assert.equal(await panel.locator('.step img').evaluate(async img=>{await img.decode();return img.naturalWidth;}),360);
    await panel.getByText('照片讀取失敗，點此重試').click();
    await tools.nth(1).waitFor();await see('定位銷朝上');await see('固定座缺口朝右');
    assert.equal(await tools.count(),2);assert.equal(await panel.locator('[data-detach]').count(),0);
    await tools.first().scrollIntoViewIfNeeded();await fits();await shoot('tool-floor');
    await tools.first().click();await panel.locator('figure.expanded').waitFor();await fits();
    if(width<500)assert.ok(await tools.first().evaluate(img=>img.clientWidth>img.parentElement.clientWidth));
    await tools.first().click();
    assert.equal(await button('edit').count(),0);
    assert.equal(await panel.locator('[data-upload]').count(),0);
    await panel.locator('[data-view-file]').click();
    assert.equal(await panel.locator('[data-wi-preview] img').evaluate(async img=>{await img.decode();return img.naturalWidth;}),360);
    await fits();await shoot('approved');await panel.locator('[data-view-file]').click();
    await panel.locator('summary').click();await see('0.0085 KG');await shoot('floor');
    assert.equal(await panel.locator('a').getAttribute('href'),'https://example.invalid/qa-tutorial');
    await panel.getByText('這一步有疑問').click();
    assert.equal(await panel.locator('select').inputValue(),'1');
    await panel.locator('textarea').fill('照片方向跟圖面不一樣，請確認。');
    const camera=panel.locator('input[capture=environment]'),album=panel.locator('input[type=file]:not([capture])');
    const sample={name:'QA-photo.jpg',mimeType:'image/jpeg',buffer:Buffer.from(photo,'base64')};
    const preview=panel.locator('[data-preview] img');
    const pickFile=page.waitForEvent('filechooser');await button('camera').click();
    assert.equal(await (await pickFile).element().getAttribute('capture'),'environment');
    await camera.setInputFiles(sample);await preview.waitFor();
    await button('removePhoto').click();assert.equal(await preview.isVisible(),false);
    await album.setInputFiles({...sample,buffer:Buffer.from('not a photo')});await see('未附上照片');
    await album.setInputFiles(sample);await preview.waitFor();
    await fits();await shoot('question');
    await button('submitMessage').click();await see('重試原留言');
    await button('submitMessage').click();await see('已送達主管留言區');await see('待主管回覆');
    assert.equal(writes[3][1],writes[4][1]);
    await button('close').click();
    // The operator stays signed in on a separate device while the manager replies.
    const manager=await office.newPage();
    manager.setDefaultTimeout(12000);
    manager.on('pageerror',e=>errors.push(e.message));
    await manager.goto('https://erp.invalid/');
    await manager.evaluate(async({source,parent})=>{
      TOKEN='fixture';ROLE='manager';await openInstructionSession(ROLE,await hashAdminPin('test-manager'));
      document.querySelector('#loginScreen').style.display='none';
      document.querySelector('#app').style.display='block';
      supabaseInventoryMats=[mapSupabaseInventoryMaterial({...parent,supabase_id:parent.id,notion_page_id:source.productId,stock:20})];
      _supabaseInventoryState.loaded=true;_supabaseInventoryState.error='';
      boms=[{parentId:source.productId,childId:'QA-07',qty:0.0085}];showTab('schedule');
    },{source:f.source,parent:f.parent});
    await manager.getByRole('tab',{name:'工作指導書 · 1 待回覆'}).click();
    const progress=manager.locator('[data-wi-catalog]');
    const row=progress.locator('.wi-row[data-stage="active"]');
    await row.waitFor();
    const contents=await row.innerText();
    assert.match(contents,/已發布 V.2/);assert.match(contents,/治具 2/);
    assert.match(contents,/步驟圖 1/);assert.match(contents,/最後建置 · (Vic|廠長)/);
    assert.match(contents,/\d{4}-\d\d-\d\d \d\d:\d\d/);
    if(shots){
      await manager.locator('#bootSplash').waitFor({state:'hidden'});
      await progress.locator('main').screenshot({path:path.join(shots,width+'-progress.png')});
    }
    assert.ok(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    await progress.locator('[data-filter=ready]').click();
    assert.equal(await row.count(),0);
    await progress.locator('[data-filter=photo]').click();
    await progress.locator('input').fill('qa-flt');await row.waitFor();
    await manager.getByText('現場留言 · 1 待回覆').click();
    const inbox=manager.locator('[data-wi-panel]');
    await inbox.getByText('照片方向跟圖面不一樣，請確認。').waitFor();
    await inbox.getByText(/SFG-QA-001 · QA-FLT/).waitFor();
    await inbox.getByText(/V.2 · 步驟 1/).waitFor();
    await inbox.getByText('查看現場照片').click();await inbox.locator('img').waitFor();
    await inbox.locator('[data-action=close]').click();
    const station=await mgr.newPage();
    station.on('dialog',d=>d.accept(d.type()==='prompt'?'驗收主管':undefined));station.setDefaultTimeout(12000);station.on('pageerror',e=>errors.push(e.message));
    await station.addInitScript(({w,ticket})=>{
      sessionStorage.setItem('wi_admin_ticket',ticket);
      if(localStorage.getItem('lt'))return;
      const role=w===1366?'vic':'manager';
      localStorage.setItem('lt','fixture');localStorage.setItem('lr',role);
      sessionStorage.setItem('lematec_admin_pin_verified_'+role,'1');
    },{w:width,ticket:await f.ticket(width===1366?'vic':'manager')});
    await station.goto('https://erp.invalid/manager/'+(width===360?'?embed=1':''));
    const badge=station.locator('#instruction-inbox');
    await badge.getByText('指導書留言 · 1 待回覆').waitFor();
    await station.getByText('資料更新',{exact:false}).first().waitFor();
    assert.ok(await station.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    if(shots)await station.screenshot({path:path.join(shots,width+'-manager.png')});
    await badge.click();
    const thread=station.locator('[data-wi-panel]');
    await thread.getByText('查看現場照片').click();
    assert.equal(await thread.locator('img').evaluate(img=>img.naturalWidth),360);
    await thread.locator('[data-action=reply]').click();
    await thread.locator('textarea').fill('請先暫停這一步，已請組長到現場確認。');
    assert.ok(await thread.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    if(shots)await station.screenshot({path:path.join(shots,width+'-inbox.png')});
    await thread.locator('[data-action=submitMessage]').click();
    await thread.getByText('已回覆 · #1').waitFor();
    await thread.locator('[data-action=close]').click();
    await badge.getByText('指導書留言 · 0 待回覆').waitFor();

    await manager.locator('[data-wi-catalog] [data-action=refresh]').click();
    await manager.getByText('現場留言 · 0 待回覆').waitFor();
    await manager.close();
    await card.locator('[data-action=open]').click();await button('questions').click();
    await see('請先暫停這一步');await button('viewPhoto').click();await panel.locator('[data-thread] img').waitFor();await fits();await shoot('reply');
    await panel.locator('textarea').fill('尚未送出的問題');
    f.line.quantity=0.01;
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await see('內容已變更');assert.equal(await panel.getByText('核對標示方向').count(),0);
    assert.equal(await tools.count(),0);
    assert.equal(await panel.locator('textarea[readonly]').inputValue(),'尚未送出的問題');
    assert.equal(await button('submitMessage').count(),0);
    await button('close').click();
    await card.locator('[data-action=open]').click();await see('BOM 已變更');await see('0.01 KG');
    assert.equal(await panel.getByText('核對標示方向').count(),0);await shoot('hold');
    await button('close').click();
    offline=true;await card.locator('[data-action=open]').click();await see('無法核對最新版本');
    assert.equal(await panel.getByText('核對標示方向').count(),0);
    assert.deepEqual(writes.map(w=>w[0]),[...Array(3).fill('/api/instructions'),...Array(2).fill('/api/workstation/instructions'),'/api/instructions']);
    offline=false;
    await page.evaluate(()=>{localStorage.setItem('lt','test');localStorage.setItem('lr','production');});
    // A second lost acknowledgement must be reconciled after reloading the tab.
    await button('close').click();
    loseQuestion=true;
    await card.locator('[data-action=open]').click();await button('questions').click();
    await panel.getByText('核對新版後沿用草稿').click();
    await panel.locator('textarea').fill('請修訂示意方向');
    await album.setInputFiles(sample);await preview.waitFor();
    await button('submitMessage').click();await see('重試原留言');
    const sent=writes.length;
    await page.reload();await card.locator('[data-action=open]').click();await see('不需重送');
    assert.equal(writes.length,sent);assert.equal(await panel.locator('textarea').inputValue(),'');
    await button('close').click();
    await station.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await badge.getByText('指導書留言 · 1 待回覆').waitFor();
    await badge.click();await thread.getByText('請修訂示意方向').waitFor();
    const route='/api/instructions?feedback=active';
    await f.call(route,'vic',{id:2,op:crypto.randomUUID(),message:'先確認圖面'});
    await station.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await thread.getByText('目前沒有待回覆留言。').waitFor();
    await thread.locator('select').selectOption('answered');
    const action=k=>thread.locator('[data-action='+k+']').first();
    await action('assign').click();
    await thread.locator('[name=category]').selectOption('指導書修訂');
    await thread.locator('[name=owner]').selectOption('qc');
    await thread.locator('[name=message]').fill('品管請確認新版圖面');
    await action('saveCase').click();
    await thread.getByText(/處理中 · 指導書修訂/).waitFor();
    await badge.getByText(/1 未結/).waitFor();
    const dept=await browser.newContext(options);
    await dept.route('**/*',intercept);
    const qc=await dept.newPage();qc.setDefaultTimeout(5500);
    qc.on('pageerror',e=>errors.push(e.message));
    await qc.addInitScript(()=>{localStorage.setItem('lt','fixture');localStorage.setItem('lr','qc');});
    await qc.goto('https://erp.invalid/manager/?view=tasks&role=qc');
    await qc.getByText('指導書指派 · 1 未結').click();
    const task=qc.locator('[data-wi-panel]');
    await task.locator('[data-action=report]').click();
    assert.equal(await task.locator('[data-action=resolve]').count(),0);
    await task.locator('[name=message]').fill('圖面已確認，請主管修訂');
    await task.locator('[data-action=saveCase]').click();
    await task.getByText(/待驗證 · 指導書修訂/).waitFor();
    await dept.close();
    await station.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await thread.getByText(/待驗證 · 指導書修訂/).waitFor();
    assert.ok(await thread.locator('dialog').evaluate(d=>d.scrollWidth<=d.clientWidth+1));
    if(shots)await station.screenshot({path:path.join(shots,width+'-tracking.png')});
    await action('resolve').click();
    await thread.locator('[name=message]').fill('核對新版方向');
    await thread.locator('[name=proof]').fill('QA-3');
    await thread.locator('[name=version]').fill('4');
    await action('saveCase').click();await thread.getByText(/請先在 ERP 此案/).waitFor();
    await action('cancel').click();
    await action('revise').click();await action('edit').click();
    await thread.locator('[data-field=point]').fill('核對新版標示方向');
    await action('save').click();await action('approve').click();
    await thread.getByText('現場核准版 V.4').waitFor();
    await thread.getByText(cloud?'PDF 已歸檔 · V.4':/PDF 待歸檔/).waitFor();
    await action('close').click();await badge.click();
    await action('resolve').click();
    await thread.locator('[name=message]').fill('核對新版方向');
    await thread.locator('[name=proof]').fill('QA-3');
    await thread.locator('[name=version]').fill('4');
    await action('saveCase').click();
    await thread.getByText('已核對 V.4').waitFor();
    await action('close').click();
    await badge.getByText('指導書留言 · 0 待回覆').waitFor();
    await card.locator('[data-action=issue]').click();
    await panel.locator('textarea').fill('暫存中的問題');
    await album.setInputFiles(sample);await preview.waitFor();
    offline=true;await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await see('內容已變更');await panel.locator('img[alt=待送照片]').waitFor();
    await button('close').click();offline=false;
    await page.reload();await card.locator('[data-action=open]').click();await preview.waitFor();
    assert.equal(await panel.locator('textarea').inputValue(),'暫存中的問題');
    await button('close').click();
    f.source.erpStatus='已完成';
    await page.getByText('返回清單',{exact:true}).first().click();
    await page.getByRole('button',{name:'正常版',exact:true}).click();
    await page.getByPlaceholder('搜尋單號、料號或產線').fill(f.source.number);
    await page.locator('.ws-extra summary').click();await page.getByText('查歷史留言',{exact:true}).click();
    await see('已核對 V.4');
    assert.equal(await button('submitMessage').count(),0);await button('close').click();
    assert.ok(writes.every(([path])=>['/api/instructions','/api/workstation/instructions','/api/instruction-tasks'].includes(path)));
    console.log(width,'OK reload receipt, refreshed inbox, assignment, QC, revision, close, offline draft, history');
    await station.evaluate(()=>sessionStorage.clear());await station.reload();
    assert.equal(await badge.isVisible(),false);
    assert.deepEqual(errors,[]);
    console.log(width,'OK ERP draft/publish, floor BOM/photo/video, comment retry, manager inbox/reply, hold on change/offline, no overflow or inventory writes');
  }catch(e){
    console.error(errors,await page.evaluate(()=>[document.querySelector('[data-wi-panel]')?.shadowRoot?.querySelector('dialog')?.innerText,document.querySelector('[data-wi-order]')?.shadowRoot?.querySelector('.strip')?.innerText,document.body.innerText.slice(-240)]));
    await shoot('fail');throw e;
  }finally{await office.close();await mgr.close();await ctx.close();f.close();}
}
(async()=>{
  const browser=await chromium.launch({channel:'chrome',headless:true});
  try{for(const width of [1366,820,390,360])await check(browser,width);}finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
