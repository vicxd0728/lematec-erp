// All reads and writes are intercepted and sent only to the in-memory fixture.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const scenario=require('./mes_projection.cjs');
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.QA_BROWSER_PATH});
 try{for(const [width,height] of [[390,844],[1180,820],[820,1180],[1440,980]]){
  const f=await scenario(),base='https://lematec-erp.pages.dev',errors=[],writes=[];
  const ctx=await browser.newContext({viewport:{width,height},hasTouch:width!==1440,isMobile:width!==1440,serviceWorkers:'block'});
  const p=await ctx.newPage();p.setDefaultTimeout(12000);
  p.on('pageerror',e=>errors.push(e.message));
  await ctx.addInitScript(()=>{localStorage.setItem('lt','fixture');localStorage.setItem('lr','manager');
    sessionStorage.setItem('lematec_admin_pin_verified_manager','1');});
  await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url()),s=u.pathname;
    const headers={'access-control-allow-origin':'*','access-control-allow-headers':'*'};
    if(req.method()==='OPTIONS')return route.fulfill({headers});
    if(u.origin==='https://floor.lematec-erp.pages.dev'&&s==='/workstation/')return route.fulfill({status:302,headers:{location:base+s+u.search}});
    if(u.origin===base){
      if(process.env.QA_STATIC_LIVE==='1'&&req.method()==='GET'&&/^\/(?:(?:manager|mes|workstation)\/(?:app\.js|style\.css)?|erp-[a-z-]+\.(?:js|css))?$/.test(s))return route.continue();
      if(s==='/')return route.fulfill({path:path.resolve('index.html')});
      if(s==='/mes/')return route.fulfill({path:path.resolve('mes/index.html')});
      if(/^\/mes\/(app.js|style.css)$/.test(s))return route.fulfill({path:path.resolve(s.slice(1))});
      if(s==='/manager/')return route.fulfill({contentType:'text/html',body:fs.readFileSync('preview/manager/index.html','utf8').replace('data-manager-runtime="local"','data-manager-runtime="erp"')});
      if(s==='/workstation/')return route.fulfill({path:path.resolve('erp-workstation-floor.html')});
      if(/^\/manager\/(app.js|style.css)$/.test(s))return route.fulfill({path:path.resolve('preview'+s)});
      if(/^\/erp-[a-z-]+\.js$/.test(s))return route.fulfill({path:path.resolve(s.slice(1))});
    }
    if(/^\/api\/(workstation\/(orders|order|events|access|mes|order-summary)|manager\/(today|record|tasks|cases|order))$/.test(s)){
      const cmd=req.method()==='POST'?req.postDataJSON():null;
      if(cmd)writes.push(cmd.action||cmd.type);
      const res=await f.send(new Request(req.url(),{method:req.method(),headers:req.headers(),...(cmd?{body:req.postData()}:{})}));
      const json=await res.json();if(!res.ok)errors.push(s+' '+json.error);
      return route.fulfill({status:res.status,headers,json});
    }
    return route.abort();
  });
  const btn=name=>p.getByRole('button',{name,exact:true});
  try{
    await p.goto(base+'/manager/');
    const row=p.locator('[data-order="'+f.source.id+'"]');
    await row.getByText('安排人力',{exact:true}).click();
    const form=p.locator('dialog[open]');
    for(const [field,value] of [['今日目標件數','50'],['今日順位','1'],['負責人或組別','QA組'],['預計人數','4']])await form.getByLabel(field).fill(value);
    await form.getByLabel('預排產線').selectOption('line1');
    await btn('儲存今日安排').click();
    await row.getByText(/順位 1.*QA組/).waitFor();
    await btn('收班確認').click();
    for(const field of ['已完待檢','合格待入庫','未完待續','接手人','首批備料及安排'])await form.getByLabel(field).fill('QA-'+field);
    await btn('儲存收班確認').click();await p.getByText(/接手人 · QA-接手人/).waitFor();
    await p.reload();await p.getByText(/接手人 · QA-接手人/).waitFor();
    await row.getByText('工時與報工',{exact:true}).click();
    await p.getByText(/順位 1.*QA組/).first().waitFor();
    await p.locator('.ws-during>summary').click();
    await btn('75%').click();await btn('中途回報（繼續計時）').click();
    await p.getByText(/本批估計 75% · 實報 20 件/).waitFor();
    await p.locator('.ws-latest > summary').click();
    await p.getByText('誤開工 · 停表並整段作廢',{exact:true}).click();
    await p.locator('.ws-latest').getByLabel('原因').fill('QA-錯單');
    p.once('dialog',d=>d.dismiss());await btn('確認整段作廢').click();
    assert.equal(writes.length,3);
    p.once('dialog',d=>d.accept());await btn('確認整段作廢').click();
    await btn('開始生產').waitFor();
    await p.reload();await btn('開始生產').waitFor();
    assert.equal(await p.getByText(/本批估計 75%/).count(),0);
    const b=(await f.call('/api/workstation/order?view=floor&id='+f.source.id,'manager')).batches[0];
    assert.equal(b.activeMs,0);assert.equal(b.quantity,0);assert.equal(b.status,'paused');
    assert.equal(b.events.at(-1).reason,'QA-錯單');
    assert.deepEqual(writes,['daily-plan','handover-save','estimate','void_session']);
    await p.locator('input[name=productionLine][value=line1]').check();
    await p.getByLabel('本次工作人數',{exact:true}).fill('3');
    await btn('開始生產').click();await btn('停止計時').click();
    await p.locator('.ws-stopped-report input[type=number]').fill('20');
    await btn('儲存回報').click();await btn('開始生產').waitFor();
    for(const [field,value,count] of [['本批累計進度 %','100',20],['本次新增件數','7',27]]){
      await p.locator('input[name=productionLine][value=line1]').check();
      await p.getByLabel('本次工作人數',{exact:true}).fill('3');
      await btn('開始生產').click();
      await btn('停止計時').waitFor();
      assert.equal(await p.locator('.ws-during').evaluate(el=>el.open),false);
      assert.equal(await p.locator('.ws-statistics').evaluate(el=>el.open),false);
      if(count===27)await p.waitForTimeout(1200);
      await btn('停止計時').click();
      await btn('儲存回報').waitFor();
      await p.reload();
      const post=p.locator('.ws-stopped-report');
      await post.getByLabel('本次新增件數',{exact:true}).fill('81');
      await btn('儲存回報').click();
      assert.equal(await post.locator('input[type=number]').evaluate(el=>el.validity.rangeOverflow),true);
      await post.getByLabel('本次新增件數',{exact:true}).fill('');
      await post.getByLabel(field,{exact:true}).fill(value);
      if(process.env.QA_SHOTS&&count===27)await p.screenshot({path:path.join(process.env.QA_SHOTS,width+'-stopped.png')});
      await btn('儲存回報').click();
      await btn('開始生產').waitFor();
      const saved=(await f.call('/api/workstation/order?view=floor&id='+f.source.id,'manager')).batches[0];
      assert.equal(saved.status,'paused');assert.equal(saved.quantity,count);
      assert.equal(saved.estimatePct,100);
      if(count===20)await p.locator('.ws-latest>summary').filter({hasText:'本批估計 100%'}).waitFor();
      assert.equal(saved.events.at(-2).quantityDeferred,true);
      if(count===27)await p.getByText('已回報，計時已停止',{exact:true}).waitFor();
    }
    assert.deepEqual(writes.slice(4),['resume','end_session','report','resume','end_session','estimate','resume','end_session','report']);
    const id=f.source.id;
    const floor=(await f.call('/api/workstation/order?view=floor&id='+id,'manager')).batches[0];
    const seconds=Math.floor(floor.activeMs/1000);
    assert.ok(seconds>=1);
    await p.getByText('上次 3 人作業',{exact:true}).first().waitFor();
    const clock='上次 3 人 · 作業工時 '+Math.floor(seconds/3600)+' 小時 '+Math.floor(seconds/60)%60+' 分 '+seconds%60+' 秒';
    const summary=await f.call('/api/workstation/order-summary?id='+id,'manager');
    assert.equal(summary.total.quantity,27);assert.equal(summary.total.activeMs,floor.activeMs);
    const check=await ctx.newPage();check.setDefaultTimeout(8000);
    const verify=async (area,name,qty)=>{
      await area.getByText(clock,{exact:false}).first().waitFor();
      await area.getByText(clock,{exact:false}).first().scrollIntoViewIfNeeded();
      if(name==='original')assert.equal(await area.getByText(clock.split('作業工時 ')[1],{exact:true}).count(),1);
      const text=await area.innerText();
      assert.match(text,/100%/);assert.match(text,qty);
      assert.ok(await check.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),name);
      if(process.env.QA_SHOTS)await check.screenshot({path:path.join(process.env.QA_SHOTS,width+'-'+name+'.png')});
    };
    await check.goto(base+'/manager/');
    const card=check.locator('[data-order="'+id+'"]');
    await verify(card,'manager',/實報 27 件/);
    await card.getByText('查看原單',{exact:true}).click();
    await verify(check.locator('dialog[open]'),'original',/批次 1 · 27 件已報工/);
    await check.goto(base+'/mes/?order='+id);
    await verify(check.locator('#detail'),'mes',/27 \/ 100/);
    await check.goto(base+'/');
    await check.evaluate(({id,summary})=>{
      const html=renderTimelineProduction({id,qty:100},validatedProductionReport(id,summary));
      document.body.innerHTML=html;
    },{id,summary});
    await verify(check.locator('[data-batch-metrics]'),'erp',/實報 27 件/);
    await check.close();
    await btn('簡易版').click();
    await btn('開始生產').click();
    await btn('停止計時').click();
    await btn('儲存回報').waitFor();
    const openCrew=p.locator('.ws-latest');
    await openCrew.locator(':scope > summary').click();
    const crewFix=openCrew.locator('details').filter({hasText:'更正本段人數'});
    await crewFix.locator('summary').click();
    await crewFix.getByLabel('正確人數').fill('5');
    await crewFix.getByLabel('原因').fill('QA-先核對人數');
    p.once('dialog',d=>d.accept());await btn('確認更正人數').click();
    await p.getByText('已更正人數，已重算人時',{exact:true}).waitFor();
    assert.ok(await btn('儲存回報').isVisible(),'crew correction must preserve deferred output entry');
    await p.reload();await btn('儲存回報').waitFor();
    assert.equal((await f.call('/api/workstation/order-summary?id='+id,'manager')).total.quantity,27);
    await p.locator('.ws-stopped-report input[type=number]').fill('5');
    await btn('儲存回報').click();
    await p.getByText(/最近工作紀錄.*5 件/).waitFor();
    const latest=p.locator('.ws-latest');
    for(const [title,confirm,field,amount,status] of [
      ['更正本段人數','確認更正人數','正確人數','4','已更正人數，已重算人時'],
      ['更正本段件數','確認更正件數','正確件數','4','已更正件數'],
      ['整段報工作廢','確認整段作廢',null,null,'已作廢本段工時、進度及件數，保留原回執']
    ]){
      await latest.locator(':scope > summary').click();
      const group=latest.locator('details').filter({hasText:title});
      await group.locator('summary').click();
      if(field)await group.getByLabel(field).fill(amount);
      await group.getByLabel('原因').fill('QA-重複操作');
      p.once('dialog',d=>d.accept());await btn(confirm).click();
      await p.getByText(status,{exact:true}).waitFor();
    }
    await p.reload();await p.getByText(/最近工作紀錄.*整段已作廢/).waitFor();
    assert.ok(await p.locator('.ws-history li').filter({hasText:'【已作廢】'}).count()>=2);
    await p.getByText(/本批估計 100% · 實報 27 件/).waitFor();
    for(const label of ['補登上次完成件數','更新本批估計進度']){
      assert.equal(await p.getByText(label,{exact:true}).count(),0);
    }
    assert.equal(await btn('簡易版').getAttribute('aria-pressed'),'true');
    assert.equal((await f.call('/api/workstation/order-summary?id='+id,'manager')).total.quantity,27);
    console.log(width,id,'all views',clock,'100% / 27 pcs');
    await btn('開始生產').click();
    await btn('停止計時').click();
    await p.locator('.ws-stopped-report input[type=number]').fill('73');
    await btn('儲存回報').click();
    await btn('登記完工').waitFor();
    assert.equal(await btn('開始生產').count(),0);
    p.once('dialog',d=>d.accept());
    await btn('登記完工').click();
    await btn('確認送檢').waitFor();
    const done=(await f.call('/api/workstation/order?view=floor&id='+f.source.id,'manager')).batches[0];
    assert.equal(done.quantity,100);assert.equal(done.status,'done');
    assert.deepEqual(writes.slice(-4),['resume','end_session','report','finish']);
    assert.deepEqual(errors,[]);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
    console.log(width,'PASS assignment, handover, void, stop, reload, estimate 100% only, quantity 20 + 7, overflow blocked');
  }catch(e){console.log(width,errors,writes,(await p.locator('body').innerText()).slice(-620));throw e}
  finally{await ctx.close();f.close()}
 }}finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
