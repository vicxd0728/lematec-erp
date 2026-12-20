// Isolated full ERP page + Worker, no external requests or persistent business data.
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
const {DatabaseSync}=require('node:sqlite');
const fs=require('node:fs'), path=require('node:path'), assert=require('node:assert/strict');
(async()=>{
  const {default:worker,ProductionScheduleGuard}=await import('../cloudflare-worker-green-wave-c22f-FULL-UPDATED.js');
  const db=new DatabaseSync(':memory:');
  const store=new ProductionScheduleGuard({storage:{
    sql:{exec(q,...params){const s=db.prepare(q);return q.startsWith('SELECT')?{toArray:()=>s.all(...params)}:s.run(...params);}},
    transactionSync(fn){db.exec('BEGIN');try{const r=fn();db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}
  }});
  const binding={idFromName:n=>n,get:()=>({fetch:(url,opts)=>store.fetch(new Request(url,opts))})};
  const root=path.resolve(__dirname,'..');
  const dir=process.env.QA_SHOTS;
  if(dir)fs.mkdirSync(dir,{recursive:true});
  const roster=['測試同事','第二位同事','測試同事'];
  global.fetch=async url=>{
    if(String(url).endsWith('/query'))return Response.json({results:roster.map(name=>({properties:{員工姓名:{title:[{plain_text:name}]}}}))});
    assert.ok(String(url).endsWith('43d801b4-a787-4101-bd12-d8b8199385c7'));
    return Response.json({object:'database',id:'43d801b4-a787-4101-bd12-d8b8199385c7'});
  };
  const browser=await chromium.launch({channel:'chrome',headless:true});
  let writes=0,otherWrites=0;
  try{
    for(const width of [1366,390]){
      for(const role of ['warehouse','manager','vic','sales','purchase','qc','production','viewer','ai']){
        const context=await browser.newContext({viewport:{width,height:850},hasTouch:width<500,serviceWorkers:'block'});
        let lose=role==='warehouse',loseReturn=role==='production',failRead=false,requests=0;
        const errors=[];
        await context.route('**/*',async route=>{
          const req=route.request(),url=new URL(req.url());
          if(url.pathname.startsWith('/api/staff-outings')){
            requests++;
            const cmd=req.postDataJSON();
            if(cmd)writes++;
            if(!cmd&&failRead&&url.searchParams.has('day'))return route.abort();
            const resp=await worker.fetch(new Request(url,{method:req.method(),headers:await req.allHeaders(),body:req.postData()??undefined}),{PRODUCTION_SCHEDULE_GUARD:binding});
            if(lose&&cmd?.type==='start'&&resp.ok){lose=false;return route.abort();}
            if(loseReturn&&cmd?.type==='return'&&resp.ok){loseReturn=false;return route.abort();}
            return route.fulfill({status:resp.status,headers:Object.fromEntries(resp.headers),body:await resp.text()});
          }
          if(req.method()!=='GET')otherWrites++;
          if(url.origin==='http://127.0.0.1:8426'){
            const file=url.pathname==='/'?(process.env.QA_HTML||path.join(root,'index.html')):path.join(root,url.pathname);
            if((file===process.env.QA_HTML||file.startsWith(root+path.sep))&&fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
          }
          return route.abort();
        });
        const page=await context.newPage();
        page.setDefaultTimeout(4500);
        page.on('pageerror',e=>errors.push(e.message));
        await page.goto('http://127.0.0.1:8426/',{waitUntil:'domcontentloaded'});
        await page.evaluate(role=>{
          TOKEN='fake-local-test';ROLE=role;
          document.getElementById('loginScreen').style.display='none';
          document.getElementById('app').style.display='flex';
          document.body.classList.toggle('view-only-role',isViewOnly());
          loadTabData=async()=>{};loadNotes=async()=>{};
          window._leaveStatsLoaded=true;
          for(const key of ['core','inbounds','leaves','notes','corders','picks','customers'])markLoaded(key);
          mats=[{id:'x',code:'QA-1',name:'測試甲',stock:1,safe:1},{id:'y',code:'QA-2',name:'測試乙',stock:null,safe:3},{id:'z',code:'QA-3',name:'測試丙',stock:25,safe:3}];
          supabaseInventoryMats=mats;_supabaseInventoryState.loaded=true;
          orders=[{id:'qa1',no:'TEST-01',status:'品檢異常',qty:10,productId:'x',created:todayStr(),orderType:'國內'}];
          inbounds=[{id:'in1',no:'TEST-IN',qcStatus:'待品檢',qty:3,matId:'y'}];
          window._invState={q:'stale',stockStatus:'ok',page:9};
          window._LEAVE_SUB='outings';
          showTab(role==='production'?'leave':'dashboard');
        },role);
        const loc=sel=>page.locator(sel);
        const click=async el=>width<500?el.tap():el.click();
        if(role!=='production'){
          assert.deepEqual(await page.evaluate(()=>[...document.querySelectorAll('.kpi-card[onclick]')].filter(el=>!ROLES[ROLE].tabs.includes(el.getAttribute('onclick').split("'")[1])).map(el=>el.innerText)),[]);
          if(role==='qc'){
            const card=loc('.kpi-card').filter({hasText:'品管待檢及複檢'});
            assert.equal(await card.locator('.kpi-num').innerText(),'2');
            await click(card.getByText('訂單 1',{exact:true}));
            await loc('#qcPendingSearch-orders').waitFor();
            await page.evaluate(()=>showTab('dashboard'));
            await click(card.getByText('入料 1',{exact:true}));
            await loc('#qcPendingSearch-inbound').waitFor();
            await page.evaluate(()=>showTab('dashboard'));
          }
          if(['vic','manager','warehouse','purchase','sales','viewer'].includes(role)){
            await click(loc('.kpi-card').filter({hasText:'庫存警示'}));
            await loc('select:has(option[value="attention"])').first().waitFor();
            assert.equal(await page.evaluate(()=>window._invState.stockStatus),'attention');
            const body=await loc('#mainContent').innerText();
            assert.ok(body.includes('QA-1')&&body.includes('QA-2')&&!body.includes('QA-3'));
            await page.evaluate(()=>showTab('dashboard'));
          }
          if(role==='manager'||role==='vic'){
            await click(loc('.kpi-card').filter({hasText:'請假審核'}));
            assert.equal(await page.evaluate(()=>window._LEAVE_SUB),'record');
            await page.evaluate(()=>showTab('dashboard'));
          }
          if(role==='ai'){
            assert.equal(await loc('[onclick="openStaffOutings()"]').count(),0);
            await page.evaluate(()=>{showTab('ops');showTab('leave');});
            assert.equal(await loc('.staff-outings').count(),0);
            assert.equal(requests,0);
          }else await click(loc('.dash-hero [onclick="openStaffOutings()"]'));
        }
        if(role!=='ai'){
          await loc('[data-outing-count]').filter({hasText:'目前外出 0 人'}).waitFor();
          if(role==='viewer')assert.equal(await loc('.staff-outing-form').count(),0);
          else{
            await loc('.staff-outing-form select:not([disabled])').waitFor();
            await loc('.staff-outing-form select').selectOption({label:'測試同事'});
            await click(loc('[data-place="取貨"]'));
            if(role==='sales')await loc('.staff-outing-form input[maxlength]').fill('客戶 A');
            if(role==='warehouse'){
              failRead=true;
              await page.evaluate(()=>staffOutingsPanels.leave.refresh());
              assert.ok(await loc('.staff-outing-form [type=submit]').isDisabled());
              failRead=false;
              await page.evaluate(()=>staffOutingsPanels.leave.refresh());
              assert.equal(await loc('.staff-outing-form input[maxlength]').inputValue(),'取貨');
              await click(loc('.outing-eta summary'));
              await click(loc('[data-minutes="60"]'));
              await click(loc('[data-minutes="0"]'));
              assert.equal(await loc('[type=datetime-local]').inputValue(),'');
              await loc('[type=datetime-local]').fill('2020-05-01T08:00');
              const before=writes;
              await click(loc('.staff-outing-form [type=submit]'));
              assert.equal(writes,before);
              assert.match(await loc('[data-outing-status]').innerText(),/已過/);
              await click(loc('[data-minutes="30"]'));
              assert.ok(await loc('[type=datetime-local]').inputValue());
              assert.equal(await loc('[data-outing-status]').textContent(),'');
              await loc('.staff-outing-form input[maxlength]').focus();
              await loc('.staff-outing-form input[maxlength]').blur();
              await page.evaluate(()=>{document.getElementById('mainContent').scrollTop=0;});
              if(dir)await page.screenshot({path:path.join(dir,width+'-form.png')});
            }
            await click(loc('.staff-outing-form [type=submit]'));
            await loc('[data-outing-return]:enabled').waitFor();
            if(role==='warehouse'){
              assert.match(await loc('[data-outing-status]').innerText(),/已核對/);
              assert.match(await loc('[data-outing-eta]').innerText(),/預計/);
              assert.equal(await loc('[data-outing-late]').innerText(),'');
              await page.evaluate(()=>{
                const now=Date.now;
                Date.now=()=>now()+40*60000;
                staffOutingsPanels.leave.tick();
                Date.now=now;
              });
              assert.match(await loc('[data-outing-late]').innerText(),/1 人逾時/);
              assert.match(await loc('[data-outing-eta]').innerText(),/已逾時/);
              assert.equal(await loc('[type=datetime-local]').inputValue(),'');
            }else assert.equal(await loc('[data-outing-eta]').count(),0);
            // Check the native option, not just the disabled state of its parent select.
            assert.ok(await loc('.staff-outing-form option[value="測試同事"]').evaluate(o=>o.disabled&&o.matches(':disabled')));
            assert.ok(await loc('[data-outing-active]').evaluate(el=>el.scrollWidth<=el.clientWidth+1));
            if(dir&&role==='warehouse')await page.screenshot({path:path.join(dir,width+'-return.png')});
            if(role==='warehouse'){
              await page.evaluate(()=>showTab('ops'));
              await loc('[data-outing-eta]').waitFor();
              await page.evaluate(()=>{
                const now=Date.now;
                Date.now=()=>now()+40*60000;
                staffOutingsPanels.ops.tick();
                Date.now=now;
              });
              assert.match(await loc('[data-outing-late]').innerText(),/1 人逾時/);
              await click(loc('.staff-outings [onclick="openStaffOutings()"]'));
              await loc('[data-outing-return]:enabled').waitFor();
            }
            await click(loc('[data-outing-return]'));
            await loc('[data-outing-count]').filter({hasText:'目前外出 0 人'}).waitFor();
            await loc('[data-outing-history]').filter({hasText:'測試同事'}).waitFor({state:'attached'});
            assert.equal(await loc('[data-outing-late]').innerText(),'');
            if(role==='production')assert.match(await loc('[data-outing-status]').innerText(),/已核對/);
            await click(loc('[data-outing-report="stats"]'));
            await loc('[data-outing-month-results]').filter({hasText:'測試同事'}).waitFor();
            assert.equal(await loc('[data-ranking-controls] select').inputValue(),'minutes');
            if(role==='production'){
              const now=Date.now();
              for(const [id,name,minutes,place] of [['a','第二位同事',85,'工廠 A'],['b','第二位同事',30,'工廠 A'],['c','第三位同事',15,'工廠 B']]){
                db.prepare("INSERT INTO staff_outings (id,employee,destination,started_at,returned_at,started_role) VALUES (?,?,?,?,?,'production')").run(id,name,place,now-minutes*60000,now);
              }
              await page.evaluate(()=>staffOutingsPanels.leave.refresh(true));
              await loc('.outing-rank').first().filter({hasText:'第二位同事'}).waitFor();
              if(dir)await loc('[data-outing-month-results]').screenshot({path:path.join(dir,width+'-rank.png')});
              await loc('[data-ranking-controls] select').selectOption('count');
              assert.match(await loc('.outing-rank').first().innerText(),/測試同事/);
              await loc('.staff-outing-form select').selectOption({label:'第二位同事'});
              await click(loc('.outing-frequent button'));
              assert.equal(await loc('.staff-outing-form input[maxlength]').inputValue(),'工廠 A');
              await loc('.staff-outing-form select').selectOption({label:'測試同事'});
              assert.equal(await loc('.outing-frequent [data-place="工廠 A"]').count(),0);
              assert.equal(await loc('.staff-outing-form input[maxlength]').inputValue(),'');
              if(width===390)assert.equal(await loc('.outing-frequent [data-place="客戶 A"]').count(),1);
              db.exec("DELETE FROM staff_outings WHERE id IN ('a','b','c')");
            }
          }
          if(role!=='production'){
            await page.evaluate(()=>{window._coreLoaded=false;showTab('ops');});
            assert.match(await loc('.ops-total-label').filter({hasText:'待辦項次'}).innerText(),/部分/);
            assert.equal(await loc('.ops-card').filter({hasText:'庫存警示'}).locator('.ops-count').innerText(),'—');
            assert.doesNotMatch(await loc('.ops-board').innerText(),/運作穩定/);
            await page.evaluate(()=>{window._coreLoaded=true;renderTab('ops');});
            assert.equal(await loc('.ops-card').filter({hasText:'庫存警示'}).locator('.ops-count').innerText(),'2');
            assert.equal(await loc('.ops-card').filter({hasText:'品管待檢及複檢'}).locator('.ops-count').innerText(),'2');
            assert.equal(await loc('.ops-total-num').innerText(),'4');
            if(role==='sales'){
              await click(loc('.ops-card').filter({hasText:'庫存警示'}));
              assert.equal(await page.evaluate(()=>CURRENT_TAB+':'+window._invState.stockStatus),'inventory:attention');
            }
            if(role==='viewer')assert.equal(await loc('[data-outing-return]').count(),0);
          }
        }
        assert.deepEqual(errors,[]);
        console.log('PASS',role,width);
        await context.close();
      }
    }
    assert.equal(db.prepare('SELECT COUNT(*) n FROM staff_outings WHERE returned_at IS NOT NULL').get().n,14);
    assert.equal(writes,28);assert.equal(otherWrites,0);
    console.log({writes,otherWrites});
  }finally{await browser.close();db.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
