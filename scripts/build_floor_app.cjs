const fs=require('node:fs'),path=require('node:path');
const root=process.argv[2];
if(!root||fs.existsSync(root))throw Error('Provide a new output directory');
function copy(source,target=source){
  const dest=path.join(root,target);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.copyFileSync(source,dest);
}
for(const f of ['index.html','floor.css','floor.js'])copy('pwa/floor/'+f,'workstation/'+f);
for(const f of ['sw.js','_headers'])copy('pwa/floor/'+f,f);
for(const f of ['pwa/install.css','pwa/install.js','icons/apps/workstation-192.png','icons/apps/workstation-512.png'])copy(f);
copy('pwa/workstation.webmanifest','workstation/manifest.webmanifest');
fs.writeFileSync(path.join(root,'_redirects'),'/ /workstation/ 302\n');
fs.writeFileSync(path.join(root,'404.html'),'<!doctype html><meta charset="utf-8"><a href="/workstation/">開啟現場報工</a>');
