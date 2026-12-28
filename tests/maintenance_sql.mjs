// PGlite only. No external connection or production credentials.
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
const {PGlite}=createRequire(import.meta.url)(process.env.ERP_QA_PGLITE||'@electric-sql/pglite');
const db=new PGlite();
const load=f=>readFileSync(new URL('../supabase/migrations/'+f,import.meta.url),'utf8');
await db.exec('create role anon;create role authenticated;create role service_role;');
await db.exec(load('20260727_002_video_library.sql'));
await db.exec(load('20261228_001_erp_catalog_cron.sql'));
const video={video_id:'QA123456789',video_type:'Shorts',title:'fixture',keywords:'demo',category:'demo',model:'TEST'};
const save=(entry,time)=>db.query('select public.erp_sync_lematec_catalog($1::jsonb,$2) as n',[JSON.stringify([entry]),time]);
const time=new Date(Date.now()-60000).toISOString();
for(const role of ['anon','authenticated']){
 await db.exec('set role '+role);
 await assert.rejects(save(video,time),/permission denied/);
 await db.exec('reset role');
}
await db.exec('set role service_role');
assert.equal((await save(video,time)).rows[0].n,1);
assert.equal((await save({...video,title:'retry'},time)).rows[0].n,1);
await assert.rejects(save({...video,video_id:'?bad'},time),/invalid video/);
await assert.rejects(save(video,'2020-01-01'),/invalid catalog batch/);
await db.exec('reset role');
assert.deepEqual((await db.query('select title,model from erp_video_library')).rows,[{title:'fixture',model:'TEST'}]);
await db.exec("update erp_video_library set model='manual';set role service_role");
await save({...video,title:'new'},new Date().toISOString());
await db.exec('reset role');
assert.deepEqual((await db.query('select title,model from erp_video_library')).rows,[{title:'new',model:'manual'}]);
await db.close(); console.log('SQL isolated role, upsert, duplicate, stale, invalid, manual metadata PASS');
