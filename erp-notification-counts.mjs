import {getSupabaseInventoryContext, supabaseAll, erpNoteHistoryPolicy, historyNoteGroup}
  from './cloudflare-worker-green-wave-c22f-FULL-UPDATED.js';

function roles(arr) {
  if (arr === null) return [];
  if (!Array.isArray(arr) || arr.some(v=>typeof v !== 'string')) throw Error('Invalid roles');
  return arr.map(v=>v.trim()).filter(Boolean);
}

function pendingForVic(row) {
  if (typeof row.status !== 'string') throw Error('Missing status');
  if (['完成','取消','拒絕'].includes(row.status)) return false;
  const pending = roles(row.pending_roles);
  if (pending.length) return pending.includes('Vic');
  const targets = roles(row.target_roles);
  if (typeof row.need_ack !== 'boolean') throw Error('Missing need_ack');
  return row.need_ack && (!targets.length || targets.includes('全部') || targets.includes('Vic'))
    && !roles(row.ack_roles).includes('Vic');
}

export async function notificationSummary(request, env) {
  if(request.method==='GET' && request.url==='https://erp.private/maintenance'){
    try{
      const {auditSummary}=await import('./erp-maintenance-cron.mjs');
      return Response.json(await auditSummary(env),{headers:{'Cache-Control':'no-store'}});
    }catch{return new Response(null,{status:503});}
  }
  const notes = request.url === 'https://erp.private/notes';
  if (request.method !== 'GET' || (!notes && request.url !== 'https://erp.private/sync')) {
    return new Response(null,{status:404});
  }
  try {
    const {organization} = await getSupabaseInventoryContext(env);
    if (!organization.id) throw Error('No organization');
    const filter = '?organization_id=eq.'+encodeURIComponent(organization.id);
    const source = notes
      ? '/rest/v1/erp_notes_shadow'+filter+'&archived_at=is.null&select=id,notion_page_id,status,priority,pending_roles,target_roles,need_ack,ack_roles,last_reply_by,last_reply_at'
      : '/rest/v1/erp_mirror_jobs'+filter+'&status=neq.completed&select=id,status';
    const rows = await supabaseAll(env,source+'&order=id.asc',500,10001);
    // Fail closed rather than counting a partial or unstable result.
    if (rows.length>10000 || new Set(rows.map(r=>r.id)).size!==rows.length) throw Error('Incomplete page');
    const counts = notes ? {urgent:0,important:0,other:0,updated:0,reply:0} : {failed:0,queued:0};
    const policy = notes ? erpNoteHistoryPolicy(env) : [];
    for (const r of rows) {
      if (!r.id || typeof r.status !== 'string') throw Error('Invalid row');
      if (!notes) {
        const status = r.status.trim() || 'pending';
        if (status==='failed') counts.failed++;
        if (status==='pending'||status==='retrying') counts.queued++;
        continue;
      }
      if (historyNoteGroup(policy,r.notion_page_id) || !pendingForVic(r)) continue;
      if (!Object.hasOwn(r,'priority')) throw Error('Missing priority');
      counts[r.priority==='緊急'?'urgent':r.priority==='重要'?'important':'other']++;
      if (r.last_reply_at && r.last_reply_by && r.last_reply_by!=='Vic') counts.updated++;
      if (r.status==='待回覆') counts.reply++;
    }
    return Response.json({counts,checkedAt:new Date().toISOString()},{headers:{'Cache-Control':'no-store'}});
  } catch {
    return new Response(null,{status:503});
  }
}
