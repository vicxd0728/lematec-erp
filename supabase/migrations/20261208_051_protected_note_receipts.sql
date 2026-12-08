begin;

create table if not exists public.erp_note_operation_receipts (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  note_key text not null,
  operation_key text not null,
  fingerprint text not null,
  event_id uuid,
  recorded_at timestamptz not null,
  revision timestamptz not null,
  primary key (organization_id, note_key, operation_key),
  foreign key (organization_id, note_key) references public.erp_notes_shadow (organization_id, notion_page_id),
  check (length(operation_key) between 1 and 160)
);
alter table public.erp_note_operation_receipts enable row level security;
revoke all on public.erp_note_operation_receipts from public, anon, authenticated;
grant select on public.erp_note_operation_receipts to service_role;

create or replace function public.erp_protected_note_write(
  p_organization uuid,
  p_key text,
  p_operation_key text,
  p_revision timestamptz,
  p_item jsonb,
  p_event jsonb
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  original public.erp_notes_shadow;
  draft public.erp_notes_shadow;
  saved public.erp_notes_shadow;
  receipt public.erp_note_operation_receipts;
  stamp timestamptz;
  reply_id uuid;
  input_fingerprint text;
begin
  if p_operation_key is null or length(p_operation_key) not between 1 and 160 or p_revision is null
     or jsonb_typeof(p_item) is distinct from 'object' or p_item->>'notion_page_id' is distinct from p_key
     or (p_event is not null and (
       jsonb_typeof(p_event) <> 'object' or nullif(p_event->>'actor_role', '') is null
       or nullif(p_event->>'action', '') is null or nullif(p_event->>'created_at', '') is null
     )) then
    return jsonb_build_object('status', 'invalid');
  end if;

  select * into original
  from public.erp_notes_shadow
  where organization_id = p_organization and notion_page_id = p_key and archived_at is null
  for update;
  if not found or original.actual_notion_page_id is null
     or original.actual_notion_page_id is distinct from p_item->>'actual_notion_page_id' then
    return jsonb_build_object('status', 'identity_conflict');
  end if;

  input_fingerprint := md5(jsonb_build_array(
    p_revision, p_item - array['updated_at','shadow_synced_at','source_payload','payload_hash'], p_event
  )::text);
  select * into receipt from public.erp_note_operation_receipts
  where organization_id = p_organization and note_key = p_key and operation_key = p_operation_key;
  if found then
    if receipt.fingerprint <> input_fingerprint then
      return jsonb_build_object('status', 'operation_conflict');
    end if;
    return jsonb_build_object('status', 'recorded', 'replayed', true,
      'operation_key', p_operation_key, 'event_id', receipt.event_id,
      'revision', receipt.revision, 'row', to_jsonb(original));
  end if;
  if original.updated_at is distinct from p_revision then
    return jsonb_build_object('status', 'revision_conflict');
  end if;

  draft := jsonb_populate_record(original, p_item);
  if array[coalesce(draft.customer_code,''),coalesce(draft.linked_customer,''),coalesce(draft.linked_order,''),
           coalesce(draft.linked_material,''),coalesce(draft.customer_notes_page_id,''),coalesce(draft.event_page_id,'')]
     is distinct from
     array[coalesce(original.customer_code,''),coalesce(original.linked_customer,''),coalesce(original.linked_order,''),
           coalesce(original.linked_material,''),coalesce(original.customer_notes_page_id,''),coalesce(original.event_page_id,'')]
     or draft.attachment_count is distinct from original.attachment_count then
    return jsonb_build_object('status', 'unsupported_fields');
  end if;
  stamp := greatest(clock_timestamp(), original.updated_at + interval '1 microsecond');
  update public.erp_notes_shadow set
    title = draft.title, note_date = draft.note_date, note_time = draft.note_time,
    note_type = draft.note_type, status = draft.status, body = draft.body,
    owner_role = draft.owner_role, priority = draft.priority, remind_date = draft.remind_date,
    tags = draft.tags, target_roles = draft.target_roles, need_ack = draft.need_ack,
    ack_roles = draft.ack_roles, pending_roles = draft.pending_roles, reply_action = draft.reply_action,
    replies = draft.replies, reply_count = draft.reply_count, last_reply = draft.last_reply,
    last_reply_by = draft.last_reply_by, last_reply_at = draft.last_reply_at, completed_at = draft.completed_at,
    updated_at = stamp, notion_sync_status = 'history_preserved', notion_sync_error = null
  where id = original.id returning * into saved;

  if p_event is not null then
    insert into public.erp_note_replies (organization_id, note_key, actor_role, action, comment, created_at)
    values (p_organization, p_key, p_event->>'actor_role', p_event->>'action',
      coalesce(p_event->>'comment', ''), (p_event->>'created_at')::timestamptz)
    returning id into reply_id;
  end if;

  if (original.target_roles, original.ack_roles, original.pending_roles)
     is distinct from (saved.target_roles, saved.ack_roles, saved.pending_roles) then
    delete from public.erp_note_assignments
    where organization_id = p_organization and note_key = p_key and not (role_name = any(saved.target_roles));
    insert into public.erp_note_assignments as prior
      (organization_id, note_key, role_name, status, seen_at, acknowledged_at, updated_at)
    select p_organization, p_key, role_name,
      case when role_name = any(saved.pending_roles) then 'pending'
           when role_name = any(saved.ack_roles) then 'read' else 'assigned' end,
      case when role_name = any(saved.ack_roles) then stamp end,
      case when role_name = any(saved.ack_roles) then stamp end, stamp
    from unnest(saved.target_roles) as roles(role_name)
    on conflict (organization_id, note_key, role_name) do update set
      status = excluded.status,
      seen_at = case when prior.role_name = any(original.ack_roles) and prior.role_name = any(saved.ack_roles)
                    then prior.seen_at else excluded.seen_at end,
      acknowledged_at = case when prior.role_name = any(original.ack_roles) and prior.role_name = any(saved.ack_roles)
                             then prior.acknowledged_at else excluded.acknowledged_at end,
      updated_at = stamp
    where prior.status is distinct from excluded.status
       or (prior.role_name = any(original.ack_roles)) is distinct from (prior.role_name = any(saved.ack_roles));
  end if;

  insert into public.erp_note_operation_receipts
    (organization_id, note_key, operation_key, fingerprint, event_id, recorded_at, revision)
  values (p_organization, p_key, p_operation_key, input_fingerprint, reply_id, stamp, saved.updated_at);
  return jsonb_build_object('status', 'recorded', 'replayed', false, 'operation_key', p_operation_key,
    'event_id', reply_id, 'revision', saved.updated_at, 'row', to_jsonb(saved));
end;
$$;
revoke all on function public.erp_protected_note_write(uuid,text,text,timestamptz,jsonb,jsonb) from public, anon, authenticated;
grant execute on function public.erp_protected_note_write(uuid,text,text,timestamptz,jsonb,jsonb) to service_role;

commit;
