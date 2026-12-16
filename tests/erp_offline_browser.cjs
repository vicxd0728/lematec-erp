// Serve only synthetic HTML and our real root service worker on loopback.
const http=require('node:http'),fs=require('node:fs'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_CORE_PATH||'playwright-core');
(async()=>{
  let down=false,status=200;
  const server=http.createServer((req,res)=>{
    if(down)return req.socket.destroy();
    if(req.url==='/sw.js'){
      res.setHeader('Content-Type','text/javascript');
      return res.end(fs.readFileSync('sw.js'));
    }
    res.writeHead(status,{'Content-Type':'text/html','Cache-Control':'no-store'});
    res.end(status===200?(req.url==='/'?'QA-ERP':req.url==='/erp/'?'QA-LAUNCHER':'QA-SUB'):'QA-ERROR');
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+server.address().port;
  const b=await chromium.launch({channel:'chrome',headless:true});
  try{
    for(const width of [1366,390,1024]){
      const p=await b.newPage({viewport:{width,height:850}});
      await p.goto(origin);
      await p.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js');await navigator.serviceWorker.ready});
      await p.waitForFunction(()=>navigator.serviceWorker.controller!=null);
      async function nav(path,expected){
        const res=await p.goto(origin+path);
        assert.equal(await p.locator('body').innerText(),expected);
        assert.equal(res.fromServiceWorker(),['/','/erp/'].includes(path));
      }
      await nav('/','QA-ERP');
      await nav('/erp/','QA-LAUNCHER');
      down=true;await nav('/erp/','QA-LAUNCHER');await nav('/','QA-ERP');down=false;
      for(const path of ['/workstation/','/manager/','/mes/','/live/']){
        await nav(path,'QA-SUB');down=true;await nav('/','QA-ERP');down=false;
      }
      for(status of [404,503]){
        await nav('/','QA-ERROR');down=true;await nav('/','QA-ERP');down=false;
      }
      status=200;await nav('/','QA-ERP');await p.close();
      console.log(width,'PASS ERP cache isolation, offline after 404/503, recovery');
    }
  }finally{await b.close();server.close()}
})().catch(e=>{console.error(e);process.exitCode=1});
