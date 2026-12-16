// Same ERP, shared origin and accounts. Keep the original manifest URL and app ID.
// Copy after all deployment substitutions. Avoid a <base> that changes hash links.
const fs=require('node:fs'),path=require('node:path');
function launcher(html){
  return html.replace(/(src|href)="\.\//g,'$1="/')
    .replace("'supabase/video_library/","'/supabase/video_library/")
    .replace("serviceWorker.register('./sw.js')","serviceWorker.register('/sw.js')");
}
if(require.main===module){
  const root=process.argv[2];
  const page=launcher(fs.readFileSync(path.join(root,'index.html'),'utf8'));
  fs.mkdirSync(path.join(root,'erp'),{recursive:true});
  fs.writeFileSync(path.join(root,'erp/index.html'),page);
}
module.exports=launcher;
