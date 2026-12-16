const fs=require('node:fs'),path=require('node:path');
const root=process.argv[2];
const key=process.argv[3]||'workstation';
if(!['workstation','manager','mes','live'].includes(key))throw Error('Unknown station');
const manifest='pwa/'+key+'.webmanifest';
const title=JSON.parse(fs.readFileSync(manifest,'utf8')).short_name;
if(!root||fs.existsSync(root))throw Error('Provide a new output directory');
function copy(source,target=source){
  const dest=path.join(root,target);
  fs.mkdirSync(path.dirname(dest),{recursive:true});
  fs.copyFileSync(source,dest);
}
function render(file,target){
  const template=fs.readFileSync('pwa/floor/'+file,'utf8');
  fs.writeFileSync(path.join(root,target),template.replaceAll('/workstation/','/'+key+'/')
    .replaceAll('workstation-',key+'-').replaceAll('現場報工',title).replaceAll('工作站連線',title+'連線'));
}
copy(manifest,key+'/manifest.webmanifest');
render('index.html',key+'/index.html');
render('sw.js','sw.js');
render('_headers','_headers');
for(const f of ['floor.css','floor.js'])copy('pwa/floor/'+f,key+'/'+f);
for(const f of ['pwa/install.css','pwa/install.js','icons/apps/'+key+'-192.png','icons/apps/'+key+'-512.png'])copy(f);
fs.writeFileSync(path.join(root,'_redirects'),'/ /'+key+'/ 302\n');
fs.writeFileSync(path.join(root,'404.html'),'<!doctype html><meta charset="utf-8"><a href="/'+key+'/">開啟'+title+'</a>');
