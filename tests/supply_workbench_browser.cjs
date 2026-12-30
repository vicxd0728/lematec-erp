const assert=require('node:assert/strict'),path=require('node:path'),{pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
(async()=>{
 const file=path.resolve(process.argv[2]),dir=path.dirname(file);
 const browser=await chromium.launch({executablePath:process.env.QA_BROWSER_PATH});
 try{
 for(const [width,height] of [[1440,980],[390,844],[820,1180],[1180,820],[360,800]]){
  const p=await browser.newPage({viewport:{width,height},hasTouch:width<1400});p.setDefaultTimeout(2500);
  const errors=[],requests=[];p.on('pageerror',e=>{errors.push(e.message);console.log('pageerror',e.message)});
  await p.route(/^https?:/,r=>{requests.push(r.request().url());return r.abort()});
  const button=name=>p.getByRole('button',{name,exact:true}).first().click();
  const modal=p.locator('#modalInner'),check=async()=>assert.deepEqual(await p.evaluate(()=>[document.documentElement,...document.querySelectorAll('.sc-job,.modal-bg.open .modal,.sc-tools')].filter(e=>e.scrollWidth>e.clientWidth+2).map(e=>[e.className,e.clientWidth,e.scrollWidth])),[]);
  const shot=label=>p.screenshot({path:path.join(dir,label+'-'+width+'.png')});
  p.on('dialog',d=>d.accept());
  await p.goto(pathToFileURL(file).href);
  await shot('board');await check();
  assert.equal(await p.locator('.sc-job').count(),6);
  for(const [key,count] of Object.entries({overdue:1,working:2,soon:2,decision:1,inbound:1,qc:1})){
   await p.locator('[data-focus='+key+']').click();
   assert.equal(await p.locator('.sc-job').count(),count);
  }
  await button('詳情與入料');await button('核對實際入庫');assert.match(await modal.innerText(),/已入庫.*500/);await button('關閉');
  await button('清除篩選');await p.fill('#supplySearch','qa-102');await p.press('#supplySearch','Enter');
  assert.equal(await p.locator('.sc-job').count(),1);await button('訂單 QA-102 ↗');assert.match(await modal.innerText(),/QA-102/);await button('返回');
  await button('記錄廠商回覆');await check();await p.fill('#scReply','明天下午取貨');await shot('reply');
  await p.fill('#scStepDue',await p.evaluate(()=>day(1)+'T14:00'));
  await button('儲存回覆');assert.match(await modal.innerText(),/明天下午取貨/);await button('關閉');
  assert.deepEqual(await p.evaluate(()=>[supplyJobs[0].version,supplyOrderLinks(supplyJobs[0]).length,supplyJobs[0].quantity,supplyJobs[0].status]),[2,2,300,'加工中']);
  await button('到料與分配');await check();
  await p.fill('#scReturn',await p.evaluate(()=>day(4)+'T14:00'));await p.fill('#scStock',await p.evaluate(()=>day(5)+'T15:00'));
  await p.fill('#scQty0','180');await p.fill('#scQty1','121');await button('儲存到料與分配');
  assert.match(await p.locator('#notice').innerText(),/超過/);
  await p.fill('#scQty1','120');await shot('plan');await button('儲存到料與分配');await button('關閉');
  assert.equal(await p.evaluate(()=>supplyJobs[0].outlook.allocated),300);
  await button('＋ 下一站');await check();await p.selectOption('#supplyInsertType','沖壓');await p.fill('#scDays','2');await button('新增工序');await button('關閉');
  assert.equal(await p.evaluate(()=>supplyJobs[0].steps[1].type),'沖壓');
  await button('轉交下一站');await p.selectOption('#supplyAdvanceSupplier',{index:1});await button('確認交接');await button('關閉');
  await button('轉交下一站');await button('確認交接');await button('關閉');await check();
  await button('加工完成');await modal.getByText('入料交接演練').waitFor();await button('關閉');
  assert.equal(await p.evaluate(()=>supplyJobs[0].status),'待入料');
  await p.evaluate(()=>supplyOpenDecision(supplyJobs.find(x=>x.status==='待決定').id));
  await p.locator('button:has-text("僅結案")').first().click();await button('確認結案');await button('關閉');
  assert.equal(await p.evaluate(()=>supplyJobs.filter(x=>x.status==='已結案').length),2);
  await button('從訂單進入');await button('＋ 採購下單');assert.equal(await modal.locator('h3').innerText(),'採購下單');await check();await button('QA-202');
  await p.locator('#scOptions input').first().waitFor();
  assert.equal(await p.evaluate(()=>scPicked()[0].id===orders[0].id),true);
  assert.equal(await p.locator('#scOptions input').count(),3);
  assert.match(await p.locator('#scOptions').innerText(),/尚未領 40 · 缺 10/);
  await p.locator('.sc-partial input').check();
  await p.locator('.sc-other input').check();
  assert.equal(await p.evaluate(()=>scPicked().length),3);
  await button('不關聯');
  assert.equal(await p.evaluate(()=>scPicked().length),0);
  await p.locator('.sc-shortage input').check();await p.locator('.sc-partial input').check();
  await p.selectOption('#supplyType','沖壓');await p.selectOption('#supplyCreateSupplier',{index:1});await p.fill('#supplyQuantity','80');await p.fill('#supplyDue',await p.evaluate(()=>day(4)+'T16:00'));
  assert.equal(await p.locator('#modalInner .form-actions').evaluate(el=>getComputedStyle(el).position),'static');
  await shot('create');await button('核對下單資料');
  assert.equal(await p.evaluate(()=>supplyOrderLinks(supplyJobs[0]).length),2);
  await button('記住這次流程');
  assert.equal(await p.inputValue('#scFt0'),'沖壓');assert.equal(await p.inputValue('#scFlowSku'),'QA-202');
  await shot('remember');await p.fill('#scFd0','5');await button('＋ 新增一站');
  await p.selectOption('#scFt1','電鍍');await p.selectOption('#scFs1',{index:1});await p.fill('#scFd1','7');
  await button('儲存流程');await button('關閉');
  await button('固定流程管理');await button('編輯');await p.fill('#scFd1','11');
  await button('儲存流程');await button('關閉');
  await button('＋ 採購下單');await p.fill('#supplyTitle','qa-202');
  assert.equal((await p.inputValue('#scStock')).slice(0,10),await p.evaluate(()=>day(16)));
  assert.equal((await p.inputValue('#scReturn')).slice(0,10),await p.evaluate(()=>day(16)));
  assert.equal(await p.evaluate(()=>supplyCreateSteps.length),1);
  assert.equal(await p.evaluate(()=>supplyJobs[0].steps.length),1);
  await p.fill('#supplyTitle','QA-203');assert.equal(await p.inputValue('#scStock'),'');
  await button('取消');
  assert.equal(await p.locator('.sc-job').count(),2);
  await button('記錄廠商回覆');await p.fill('#scReply','變更前');
  await p.evaluate(()=>supplyJobs[0].version++);await button('儲存回覆');assert.match(await p.locator('#notice').innerText(),/已更新/);await button('取消');
  assert.equal(await p.evaluate(()=>supplyJobs[0].notes),undefined);
  await button('固定流程管理');await button('＋ 新增固定流程');
  await p.fill('#scFlowName','接頭加工與回廠');await p.fill('#scFlowSku','QA-203');
  for(const [i,type] of ['採購原料','CNC 加工','陽極處理','回廠品檢'].entries()){
   if(i)await button('＋ 新增一站');
   await p.selectOption('#scFt'+i,type);await p.selectOption('#scFs'+i,i===3?'公司內部':{index:i+1});
   await p.fill('#scFd'+i,String([5,7,3,1][i]));
  }
  await check();await button('儲存流程');await shot('flows');await button('關閉');
  await button('＋ 採購下單');await p.fill('#supplyTitle','qa-203');
  assert.equal((await p.inputValue('#scStock')).slice(0,10),await p.evaluate(()=>day(16)));
  assert.equal((await p.inputValue('#scReturn')).slice(0,10),await p.evaluate(()=>day(15)));
  assert.equal(await p.evaluate(()=>supplyCreateSteps[2].supplier),'公司內部');
  await p.waitForFunction(()=>!document.getElementById('scOptions').busy);
  await button('核對下單資料');assert.equal(await p.evaluate(()=>supplyOrderLinks(supplyJobs[0]).length),0);
  assert.equal(await p.evaluate(()=>supplyJobs[0].steps.length),4);await button('關閉');
  await p.evaluate(()=>{ROLE='reader';renderTab()});assert.equal(await p.locator('#view button:has-text("記錄廠商回覆")').count(),0);
  assert.deepEqual(errors,[]);assert.deepEqual(requests,[]);
  console.log(width,height,'PASS');await p.close();
 }
 }finally{await browser.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
