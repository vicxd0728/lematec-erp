const {test}=require('node:test');
const assert=require('node:assert/strict');

test('private counts: fixed read-only projections, scoped history, pending roles and retry state',async t=>{
  const {notificationSummary}=await import('../erp-notification-counts.mjs');
  const env={SUPABASE_URL:'https://db.invalid',SUPABASE_SERVICE_ROLE_KEY:'synthetic',
    SUPABASE_ORGANIZATION_ID:'org',SUPABASE_WAREHOUSE_ID:'warehouse',
    ERP_NOTE_HISTORY_GROUPS:JSON.stringify([{sourceKey:'bridge:factory:quality:EXAMPLE',
      canonicalKey:'1'.repeat(32),mirrorPage:'2'.repeat(32),secondPage:'3'.repeat(32)}])};
  const call=(path,method='GET')=>notificationSummary(new Request('https://erp.private/'+path,{method}),env);
  const fixture={notion_page_id:'1'.repeat(32),status:'未處理',priority:'一般',need_ack:true,pending_roles:[],target_roles:['全部'],ack_roles:[]};
  let calls=0;
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls++;
    assert.equal(options.method||'GET','GET');
    const u=new URL(url);
    assert.equal(u.searchParams.get('organization_id'),'eq.org');
    assert.doesNotMatch(u.searchParams.get('select'),/body|title|replies|error|payload/);
    if(u.pathname==='/rest/v1/erp_notes_shadow'){
      assert.equal(u.searchParams.get('archived_at'),'is.null');
      return Response.json([{priority:'緊急',pending_roles:['Vic'],need_ack:false},
        {priority:'重要',status:'待回覆',last_reply_by:'其他人',last_reply_at:'now'},
        {last_reply_by:'Vic',last_reply_at:'now'},{pending_roles:['廠長']},{target_roles:['其他']},
        {ack_roles:['Vic']},{status:'完成'},{status:'取消'},{status:'拒絕'},
        {notion_page_id:'2'.repeat(32)},{notion_page_id:'3'.repeat(32)}]
        .map((r,i)=>({...fixture,id:String(i+1),...r})));
    }
    assert.equal(u.pathname,'/rest/v1/erp_mirror_jobs');
    return Response.json(['pending','retrying','failed'].map((status,i)=>({id:String(i+1),status})));
  });
  for(const [p,m] of [['notes','POST'],['notes?role=Vic'],['sync?org=x'],['unknown']])assert.equal((await call(p,m)).status,404);
  assert.equal(calls,0);
  for(const [path,expected] of [['notes',{urgent:1,important:1,other:1,updated:1,reply:1}],['sync',{failed:1,queued:2}]]){
    const result=await call(path);
    assert.equal(result.status,200);
    const out=await result.json();
    assert.deepEqual(Object.keys(out).sort(),['checkedAt','counts']);
    assert.deepEqual(out.counts,expected);
  }
  assert.equal(calls,2);
  globalThis.fetch.mock.mockImplementation(async()=>{throw Error('private failure')});
  const failed=await call('notes');
  assert.equal(failed.status,503);assert.equal(await failed.text(),'');
});
