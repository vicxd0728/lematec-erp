// Self-contained A4 output. Only the approved snapshot and authenticated images are drawn.
// Each page is flattened for consistent Chinese text on viewers without installed fonts.
function pdf(pages){
  const pieces=[],offsets=[0],enc=new TextEncoder();
  let pos=0;
  const add=value=>{
    const bytes=typeof value==='string'?enc.encode(value):value;
    pieces.push(bytes);pos+=bytes.length;
  };
  function object(id,dict,stream){
    offsets[id]=pos;
    add(id+' 0 obj\n<< '+dict+(stream?' /Length '+stream.length:'')+' >>\n');
    if(stream){add('stream\n');add(stream);add('\nendstream\n');}
    add('endobj\n');
  }
  add('%PDF-1.4\n%LEMATEC\n');
  object(1,'/Type /Catalog /Pages 2 0 R');
  object(2,'/Type /Pages /Count '+pages.length+' /Kids ['+pages.map((_,i)=>(3+i*3)+' 0 R').join(' ')+']');
  pages.forEach((jpg,i)=>{
    const n=3+i*3;
    object(n,'/Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /Pic '+(n+1)+' 0 R >> >> /Contents '+(n+2)+' 0 R');
    object(n+1,'/Type /XObject /Subtype /Image /Width 1190 /Height 1684 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode',jpg);
    object(n+2,'',enc.encode('q 595 0 0 842 0 0 cm /Pic Do Q'));
  });
  const xref=pos;
  add('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
  for(const offset of offsets.slice(1))add(String(offset).padStart(10,'0')+' 00000 n \n');
  add('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
  return new Blob(pieces,{type:'application/pdf'});
}
async function picture(src){
  const image=new Image();
  image.src=src;
  await image.decode();
  return image;
}
export async function makeGuide(c,photo){
  if(c?.kind!=='publish'||!c.reviewer||!c.product?.parts?.length)throw Error('請先核對核准版本。');
  const p=c.product,d=c.doc,logo=await picture('/icons/wi-lematec.png');
  const no='WI-'+p.id.slice(0,8).toUpperCase(),version='V.'+c.n;
  const stamp=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Taipei',dateStyle:'short',timeStyle:'short'}).format(c.at);
  const canvas=document.createElement('canvas'),pages=[];
  canvas.width=1190;canvas.height=1684;
  const ctx=canvas.getContext('2d',{alpha:false}),navy='#123446',teal='#006958',muted='#46616f';
  let y=0,section='';
  function font(size,bold=false){
    ctx.font=(bold?'bold ':'')+size+'px "Microsoft JhengHei","PingFang TC","Noto Sans CJK TC",sans-serif';
  }
  function text(s,x,top,size=23,bold=false,color=navy,width=1046){
    font(size,bold);ctx.fillStyle=color;ctx.textBaseline='top';ctx.fillText(String(s),x,top,width);
  }
  function rect(x,top,w,h,color){ctx.fillStyle=color;ctx.fillRect(x,top,w,h);}
  function lines(value,width,size=23,bold=false){
    font(size,bold);
    const rows=[];
    for(const para of String(value).split(/\r?\n/)){
      let row='';
      for(const ch of para){
        if(row&&ctx.measureText(row+ch).width>width){rows.push(row);row='';}
        row+=ch;
      }
      rows.push(row);
    }
    return rows;
  }
  function page(){
    rect(0,0,1190,1684,'white');
    ctx.drawImage(logo,54,36,245,70);
    text('工作指導書',800,52,34,true);
    rect(1009,46,110,48,'#d8f3ed');text(version,1028,57,23,true,teal,78);
    rect(72,116,1046,3,navy);
    text(p.sku,72,136,25,true,navy,575);text(no+'    /    '+stamp+'  台北',670,139,20,false,muted,448);
    rect(72,1587,1046,2,'#a9bfc4');
    text('紙本使用前請核對 ERP 現行核准版與工單適用版本',72,1609,20,false,muted);
    text('LEMATEC    /    '+version+'    /    '+(pages.length+1),852,1609,20,true,teal,265);
    y=195;
  }
  function finish(){
    if(pages.length>=180)throw Error('頁數超出裝置可處理範圍，請分拆指導書。');
    const data=canvas.toDataURL('image/jpeg',0.91);
    if(!data.startsWith('data:image/jpeg;base64,'))throw Error('無法輸出頁面，請換用電腦重試。');
    pages.push(Uint8Array.from(atob(data.split(',')[1]),ch=>ch.charCodeAt(0)));
  }
  function title(label){
    rect(72,y,1046,54,'#e9f3f5');rect(72,y,7,54,teal);
    text(label,94,y+12,26,true,teal);y+=72;
  }
  function room(h){
    if(y+h<=1565)return;
    finish();page();
    if(section)title(section+'  ·  續');
  }
  function head(s,h=110){
    section='';room(72+h);section=s;title(s);
  }
  function block(label,value){
    if(!value)return;
    room(76);
    text(label,72,y,22,true,teal);y+=35;
    for(const line of lines(value,1038)){room(33);text(line,72,y);y+=33;}
    y+=19;
  }
  async function image(src,label){
    const img=await picture(src);
    const scale=Math.min(1030/img.naturalWidth,535/img.naturalHeight);
    const w=img.naturalWidth*scale,h=img.naturalHeight*scale;
    const caption=lines(label,1030,22,true);
    room(h+caption.length*32+45);
    rect(72,y,1046,h+16,'#f4f7f9');
    ctx.drawImage(img,(1190-w)/2,y+8,w,h);y+=h+26;
    caption.forEach(line=>{text(line,78,y,22,true);y+=32;});y+=17;
  }
  page();
  text('核准版   /   ASSEMBLY',72,y,21,true,teal);y+=38;
  for(const line of lines(p.name||p.sku,1042,37,true)){room(52);text(line,72,y,37,true);y+=52;}
  y+=12;
  block('版本簽核','整理人  '+d.author+'   ｜   覆核人  '+c.reviewer);
  head('01   用料表 BOM   ·   每 1 '+(p.unit||'件')+'   /   共 '+p.parts.length+' 項');
  function columns(){
    text('料號',82,y,20,true,muted);text('料件名稱',477,y,20,true,muted);text('用量',915,y,20,true,muted);
    y+=36;
  }
  columns();
  for(const item of p.parts){
    const cols=[lines(item.sku,380),lines(item.name||item.sku,422),lines(item.qty+' '+(item.unit||''),194)];
    const height=Math.max(...cols.map(a=>a.length))*34+20;
    if(y+height>1565){room(height);columns();}
    rect(72,y,1046,1,'#cadae0');y+=10;
    for(let i=0;i<Math.max(...cols.map(a=>a.length));i++){
      room(34);cols.forEach((a,j)=>text(a[i]||'',[82,477,915][j],y,23,false,j===2?teal:navy));y+=34;
    }
    y+=10;
  }
  y+=20;head('02   開工準備');
  block('前置作業',d.prepared);block('工具與治具',d.tools);
  for(const [i,ref] of (d.toolPhotos||[]).entries()){
    const f=d.files?.find(x=>x.hash===ref.hash);
    if(!f)throw Error('缺少治具照片，請核對附件。');
    const url=await photo(f);
    try{await image(url,'治具 '+(i+1)+'   '+(ref.caption||f.name));}finally{URL.revokeObjectURL(url);}
  }
  for(const [i,step] of d.steps.entries()){
    head('03   組裝步驟   '+(i+1)+' / '+d.steps.length,170);
    block('操作內容',step.action);
    if(step.photo)await image(step.photo,'步驟 '+(i+1)+'   操作示意');
    block('操作重點',step.point);block('原因與常見錯誤',step.why);
    if(step.link)block('教學連結','請從工單查看本步驟的教學影片或附件。');
  }
  head('04   檢驗與交接');
  block('品檢條件',d.checks);block('包裝與交接',d.pack);block('異常處理',d.exception);
  const files=d.files?.filter(f=>!d.toolPhotos?.some(t=>t.hash===f.hash));
  if(files?.length)block('其他核准附件（請從工單查閱）',files.map(f=>f.name).join('\n'));
  finish();canvas.width=canvas.height=0;
  return pdf(pages);
}
