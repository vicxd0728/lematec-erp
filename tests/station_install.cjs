const fs=require('node:fs'), path=require('node:path'), {test}=require('node:test'), assert=require('node:assert/strict');
const root=process.env.QA_PUBLISH||'.';
const get=p=>fs.readFileSync(path.join(root,p));
const erp=JSON.parse(get('manifest.webmanifest'));
const entries={workstation:'erp-workstation-floor.html',manager:'preview/manager/index.html',mes:'mes/index.html',live:'live/index.html'};
test('ERP keeps the installed home and includes four distinct launch shortcuts',()=>{
 assert.equal(erp.id,'https://lematec-erp.pages.dev/');
 assert.equal(erp.start_url,'/erp/');
 assert.equal(erp.scope,'/erp/');
 const launch=process.env.QA_PUBLISH?get('erp/index.html').toString():require('../scripts/build_erp_launcher.cjs')(get('index.html').toString());
 assert.match(launch,/rel="manifest" href="\/manifest.webmanifest"/);
 assert.ok(launch.includes("serviceWorker.register('/sw.js')"));
 assert.ok(launch.includes("'/supabase/video_library/video_library_seed.json'"));
 assert.doesNotMatch(launch,/(src|href)="\.\//);
 assert.match(launch,/class="topbar-home"/);
 assert.deepEqual(erp.shortcuts.map(s=>s.url),Object.keys(entries).map(k=>'/erp/to/'+k));
 assert.equal(new Set(erp.shortcuts.map(s=>s.name)).size,4);
});
for(const [id,src] of Object.entries(entries))test(id+' has its own icon, identity and direct launch without order or account arguments',()=>{
 const dir='/'+id+'/';
 const html=get(process.env.QA_PUBLISH?dir+'index.html':src).toString();
 assert.equal(html.match(/rel="manifest"/g)?.length,1);
 assert.ok(html.includes('rel="manifest" href="'+dir+'manifest.webmanifest"'));
 if(id==='workstation')assert.match(html,/manifest-src 'self'/);
 const app=JSON.parse(get(process.env.QA_PUBLISH?dir+'manifest.webmanifest':'pwa/'+id+'.webmanifest'));
 for(const k of ['id','scope','start_url'])assert.equal(app[k],dir);
 assert.equal(app.display,'standalone');assert.equal(app.orientation,'any');
 assert.ok(!dir.startsWith(erp.scope)&&!erp.scope.startsWith(dir));
 assert.ok(html.includes('src="/pwa/install.js"')&&html.includes('href="/pwa/install.css"'));
 assert.ok(get('pwa/install.js').length&&get('pwa/install.css').length);
 const shortcut=erp.shortcuts.find(s=>s.url==='/erp/to/'+id);
 const alias=id==='workstation'?'floor':id,origin='https://'+alias+'.lematec-erp.pages.dev';
 assert.ok(get('_redirects').toString().split(/\r?\n/).includes(shortcut.url+' '+origin+dir+' 302'));
 const policy=get('_headers').toString().split(dir+'*')[1].split('frame-ancestors ')[1].split(/[;\r\n]/)[0];
 assert.equal(policy,"'self' "+origin);
 assert.equal(app.short_name,shortcut.name);
 assert.ok(html.includes('name="apple-mobile-web-app-title" content="'+shortcut.name+'"'));
 assert.ok(html.includes('rel="apple-touch-icon" href="'+shortcut.icons[0].src+'"'));
 for(const n of [192,512]){
   const icon=app.icons.find(i=>i.sizes===n+'x'+n);
   assert.equal(icon.src,'/icons/apps/'+id+'-'+n+'.png');
   if(n===192)assert.equal(icon.src,shortcut.icons[0].src);
   const bytes=get(icon.src);
   assert.equal(bytes.toString('ascii',1,4),'PNG');
   assert.equal(bytes.readUInt32BE(16),n);assert.equal(bytes.readUInt32BE(20),n);
 }
});
