-- Polls are rendered as messages without copying votes into chat or changing balances.
create or replace function public.group_poll_history(g uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare viewer uuid;
begin
  select m.id into strict viewer from public.trip_members m
    join public.trips t on t.id=m.trip_id
    where t.id=g and t.trip_type='group' and m.status='accepted'
      and coalesce(m.profile_id,m.user_id)=auth.uid()
      and coalesce(m.user_id,m.profile_id)=auth.uid();
  return jsonb_build_object('me',viewer,'group',g,'items',coalesce((
    select jsonb_agg(to_jsonb(p) order by p.created_at,p.id) from (
      select a.id,a.author,a.created_at,a.question,true as attendance,a.converted,
        array['Yes','No'] as options,false as multiple,
        coalesce((select jsonb_object_agg(v.member_id,array[case when v.going then 0 else 1 end])
          from public.group_votes v join public.trip_members m on m.id=v.member_id
          where v.poll_id=a.id and m.trip_id=g and m.status='accepted'),'{}'::jsonb) as votes
      from public.group_polls a where a.group_id=g
      union all
      select a.id,a.author,a.created_at,a.question,false,false,a.options,a.multiple,
        coalesce((select jsonb_object_agg(v.member_id,v.picks)
          from public.group_choice_votes v join public.trip_members m on m.id=v.member_id
          where v.choice_id=a.id and m.trip_id=g and m.status='accepted'),'{}'::jsonb)
      from public.group_choices a where a.group_id=g
    ) p
  ),'[]'::jsonb));
end $$;
revoke all on function public.group_poll_history(uuid) from public,anon;
grant execute on function public.group_poll_history(uuid) to authenticated;
notify pgrst,'reload schema';
