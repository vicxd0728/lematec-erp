const fs=require('node:fs'), path=require('node:path'), {test}=require('node:test'), assert=require('node:assert/strict');
const root=process.env.QA_PUBLISH||'.';
const get=p=>fs.readFileSync(path.join(root,p));
const erp=JSON.parse(get('manifest.webmanifest'));
const entries={workstation:'erp-workstation-floor.html',manager:'preview/manager/index.html',mes:'mes/index.html',live:'live/index.html'};
test('ERP keeps the installed home and includes four distinct launch shortcuts',()=>{
 assert.equal(erp.id,'https://lematec-erp.pages.dev/');
 assert.equal(erp.start_url,erp.id);
 assert.deepEqual(erp.shortcuts.map(s=>s.url),Object.keys(entries).map(k=>'/'+k+'/'));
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
 const shortcut=erp.shortcuts.find(s=>s.url===dir);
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
