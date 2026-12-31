const {test}=require('node:test');
const assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const html=fs.readFileSync(require('node:path').join(__dirname,'../index.html'),'utf8');
const fn=name=>html.slice(html.indexOf('function '+name+'('),html.indexOf('\n}',html.indexOf('function '+name+'('))+2);
test('preview indexes match the ERP resolver including exact, ambiguous, alias, duplicate and fresh data',()=>{
 const mats=[{id:'id',code:'A-1',name:'零件（Blue、紫）'},{id:'id',code:'a_1',name:'A-1'},{id:'3',code:'BB'},{id:'4',code:'bb'},{id:'5',name:'BB'},{id:'6',name:'紫'}];
 const ctx=vm.createContext({mats});
 vm.runInContext(['normalizeSku','materialReferenceKeys','findMaterialByReference','bomPreviewIndex'].map(fn).join('\n'),ctx);
 const view=ctx.bomPreviewIndex(mats);
 for(const k of ['id','  a-1 ','a_1','a–1','BB','blue','紫','missing','',null])
   assert.equal(view.lookup(k),ctx.findMaterialByReference(k));
 mats.push({id:'7',code:'new'});
 assert.equal(ctx.bomPreviewIndex(mats).lookup('NEW'),mats.at(-1));
});
test('a large preview visits the materials list once and never needs a live read',()=>{
 let reads=0;
 const mats=Array.from({length:2072},(_,i)=>({id:String(i),get code(){reads++;return 'Y-'+i},type:'零件'}));
 const boms=Array.from({length:1600},(_,i)=>({parentId:'0',childId:String(i+1)}));
 const ctx=vm.createContext({mats,boms});
 vm.runInContext(['normalizeSku','materialReferenceKeys','bomPreviewIndex','bomImportNormCode','normalizeBomChildSku','normalizePartSkuWithY','bomImportChildType','buildBomImportPreflight'].map(fn).join('\n'),ctx);
 const report=ctx.buildBomImportPreflight({rows:[{line:1,parent:'Y-0',parts:boms.map(b=>({code:'y-'+b.childId,qty:1}))}]});
 assert.equal(report.existingPairUpdates,1600);
 assert.equal(report.errors,0);
 assert.ok(reads<2072*8);
});
