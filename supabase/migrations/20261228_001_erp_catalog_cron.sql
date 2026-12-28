-- No stock access or broad table grants. One channel, fixed URL templates.
create function public.erp_sync_lematec_catalog(batch jsonb,scheduled_at timestamptz)
returns integer language plpgsql security definer set search_path = pg_catalog
as $$
declare published integer;
begin
 if batch is null or jsonb_typeof(batch)<>'array' or jsonb_array_length(batch) not between 1 and 1000
    or scheduled_at is null or scheduled_at>now()+interval '5 minutes' or scheduled_at<now()-interval '6 hours'
 then raise exception 'invalid catalog batch'; end if;
 if exists(select 1 from jsonb_array_elements(batch) e where coalesce(e->>'video_id','')!~'^[a-zA-Z0-9_-]{11}$'
    or length(trim(coalesce(e->>'title',''))) not between 1 and 300
    or coalesce(e->>'video_type','') not in ('長影片','Shorts','直播'))
 then raise exception 'invalid video'; end if;
 insert into public.erp_video_library as v
 (video_id,title,url,thumbnail_url,source,video_type,category,model,keywords,duration_seconds,view_count,channel_id,channel_title,sort_order,is_published,synced_at,updated_at)
 select e->>'video_id', e->>'title',
 case when e->>'video_type'='Shorts' then 'https://www.youtube.com/shorts/' else 'https://www.youtube.com/watch?v=' end || (e->>'video_id'),
 'https://i.ytimg.com/vi/'||(e->>'video_id')||'/hqdefault.jpg','YouTube', e->>'video_type',
 left(e->>'category',80),left(e->>'model',200),left(e->>'keywords',500),(e->>'duration_seconds')::integer,
 (e->>'view_count')::bigint,'UCeWrmRQ-mTIZPykcgbiVnHQ','LEMATEC Pro Tools',ord-1,true,scheduled_at,now()
 from jsonb_array_elements(batch) with ordinality as input(e,ord)
 on conflict (video_id) do update set
 title=excluded.title,video_type=excluded.video_type,sort_order=excluded.sort_order,
 view_count=coalesce(excluded.view_count,v.view_count),duration_seconds=coalesce(excluded.duration_seconds,v.duration_seconds),
 synced_at=scheduled_at,updated_at=now()
 where v.channel_id='UCeWrmRQ-mTIZPykcgbiVnHQ' and v.is_published and v.synced_at<scheduled_at;
 select count(*) into published from public.erp_video_library
 where channel_id='UCeWrmRQ-mTIZPykcgbiVnHQ' and is_published and synced_at=scheduled_at;
 return published;
end $$;
revoke all on function public.erp_sync_lematec_catalog(jsonb,timestamptz) from public,anon,authenticated;
grant execute on function public.erp_sync_lematec_catalog(jsonb,timestamptz) to service_role;
