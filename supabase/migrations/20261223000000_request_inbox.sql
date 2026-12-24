-- Decisions belong to one viewer. Filing a reminder never modifies a balance.
create table if not exists public.request_decisions (
  viewer uuid not null references auth.users(id) on delete cascade,
  item uuid not null,
  decision text not null check (decision in ('accepted','declined','filed')),
  primary key(viewer,item)
);
alter table public.request_decisions enable row level security;
revoke all on public.request_decisions from public,anon,authenticated;

create or replace function public.request_inbox(action text default 'list', item_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  uid uuid:=auth.uid(); result jsonb:='[]'; rec record; body jsonb; origin record;
  actor uuid; recipient uuid; peer text; kind text; source uuid; label text;
  value_paise bigint; state text; bucket text; blocked uuid[]:='{}'; paid bigint;
begin
  if uid is null then raise exception 'Sign in required'; end if;
  if to_regclass('public.user_blocks') is not null then
    select coalesce(array_agg(case when blocker_id=uid then blocked_id else blocker_id end),'{}')
    into blocked from public.user_blocks where (blocker_id=uid or blocked_id=uid)
      and blocker_id is not null and blocked_id is not null;
  end if;
  select blocked || coalesce(array_agg(u.id),'{}') into blocked
  from public.trips t join public.profiles u on
    ((t.created_by=uid and t.friend_id=u.id::text) or (t.friend_id=uid::text and t.created_by=u.id))
  where t.trip_type='friend_split' and t.description ~ '"is_blocked"[[:space:]]*:[[:space:]]*true';
  if action in ('accept','decline') then
    state:=case action when 'accept' then 'accepted' else 'declined' end;
    update public.trip_members m set status=state from public.trips t
    where m.id=item_id and t.id=m.trip_id and t.status='active' and t.trip_type in ('group','trip')
      and m.status='invited' and m.role='member' and not m.is_guest
      and coalesce(m.profile_id,m.user_id)=uid and coalesce(m.user_id,m.profile_id)=uid
      and t.created_by<>uid and not(t.created_by=any(blocked))
      and not exists(select 1 from public.trip_members x where x.trip_id=m.trip_id and x.id<>m.id and uid in (x.user_id,x.profile_id));
    if not found then raise exception 'Invitation unavailable'; end if;
    insert into public.request_decisions values(uid,item_id,state)
      on conflict(viewer,item) do update set decision=excluded.decision;
  elsif action not in ('list','file','restore') or action is null then raise exception 'Invalid action';
  end if;

  for rec in
    select t.id,t.name,t.trip_type,t.status,t.created_by,m.id mid,m.status membership,
      m.joined_at,coalesce(owner.display_name,'Organizer') host,d.decision
    from public.trips t join public.trip_members m on m.trip_id=t.id
    left join public.trip_members owner on owner.trip_id=t.id and coalesce(owner.profile_id,owner.user_id)=t.created_by
    left join public.request_decisions d on d.viewer=uid and d.item=m.id
    where t.trip_type in ('group','trip') and t.created_by<>uid and not(t.created_by=any(blocked))
      and coalesce(m.profile_id,m.user_id)=uid and coalesce(m.user_id,m.profile_id)=uid
      and m.role='member' and not m.is_guest
      and not exists(select 1 from public.trip_members x where x.trip_id=m.trip_id and x.id<>m.id and uid in (x.user_id,x.profile_id))
      and ((m.status='invited' and t.status='active') or d.decision=m.status)
  loop
    result:=result||jsonb_build_object('kind','invite','id',rec.mid,'source',rec.id,'name',rec.name,
      'group',rec.trip_type='group','peer',rec.host,'state',rec.membership,'at',rec.joined_at,
      'bucket',case when rec.membership='invited' then 'todo' else 'done' end);
  end loop;

  for rec in
    select t.id,t.name,t.status,p.id pid,p.question,p.created_at,p.converted,p.author,
      m.id mid,v.going,owner.display_name host,
      (select count(*) from public.group_votes gv join public.trip_members vm on vm.id=gv.member_id
        where gv.poll_id=p.id and vm.status='accepted' and vm.trip_id=t.id) votes,
      (select count(*) from public.trip_members x where x.trip_id=t.id and x.status='accepted') members
    from public.group_polls p join public.trips t on t.id=p.group_id
    join public.trip_members m on m.trip_id=t.id
    join public.trip_members owner on owner.id=p.author and owner.trip_id=t.id
    left join public.group_votes v on v.poll_id=p.id and v.member_id=m.id
    where m.status='accepted' and coalesce(m.profile_id,m.user_id)=uid and coalesce(m.user_id,m.profile_id)=uid
      and not(coalesce(owner.profile_id,owner.user_id)=any(blocked))
      and not exists(select 1 from public.trip_members x where x.trip_id=m.trip_id and x.id<>m.id and uid in (x.user_id,x.profile_id))
  loop
    result:=result||jsonb_build_object('kind','poll','id',rec.pid,'source',rec.id,'name',rec.name,
      'question',rec.question,'votes',rec.votes,'members',rec.members,'peer',rec.host,'at',rec.created_at,
      'state',case when rec.converted or rec.status<>'active' then 'closed' when rec.going then 'yes'
        when not rec.going then 'no' else 'open' end,
      'bucket',case when rec.converted or rec.status<>'active' then 'done' when rec.author=rec.mid then 'sent'
        when rec.going is null then 'todo' else 'done' end);
  end loop;

  for rec in
    select msg.*,t.name,t.currency,t.trip_type,d.decision
      from public.trip_messages msg join public.trips t on t.id=msg.trip_id
      join public.trip_members m on m.trip_id=t.id
      left join public.request_decisions d on d.viewer=uid and d.item=msg.id
      where t.trip_type in ('group','trip','friend_split') and m.status='accepted'
        and coalesce(m.profile_id,m.user_id)=uid and coalesce(m.user_id,m.profile_id)=uid
        and not exists(select 1 from public.trip_members x where x.trip_id=m.trip_id and x.id<>m.id and uid in (x.user_id,x.profile_id))
        and (msg.message like '%"payment_request"%' or msg.message like '%"payment_claim"%'
          or (msg.sender_id is null and msg.sender_name='Trip settlement'))
  loop
    begin body:=rec.message::jsonb; exception when invalid_text_representation then continue; end;
    if coalesce(body->>'amountPaise',body->>'amount_paise','') !~ '^[1-9][0-9]{0,15}$' then continue; end if;
    value_paise:=coalesce(body->>'amountPaise',body->>'amount_paise')::bigint;
    if value_paise>9007199254740991 then continue; end if;
    state:='pending';source:=rec.trip_id;label:=rec.name;
    if rec.sender_id is null and rec.sender_name='Trip settlement' and rec.trip_type='friend_split' and body->>'type'='system' then
      -- The legacy close RPC writes the DM and closes its source at the same transaction timestamp.
      -- Never route on name alone or assume that the DM creator is the debtor.
      begin
        select t.id,t.name,t.currency,a.id debtor,b.id creditor,a.display_name dn,b.display_name cn,
          coalesce(a.profile_id,a.user_id) debtor_uid,coalesce(b.profile_id,b.user_id) creditor_uid
        into strict origin from public.trips t
        join public.trip_members a on a.trip_id=t.id and a.display_name=body->>'debtor'
        join public.trip_members b on b.trip_id=t.id and b.display_name=body->>'creditor'
        where t.trip_type='trip' and t.status='settled' and t.name=body->>'source_trip' and t.updated_at=rec.created_at
          and a.status='accepted' and b.status='accepted' and a.id<>b.id
          and coalesce(a.profile_id,a.user_id)=coalesce(a.user_id,a.profile_id)
          and coalesce(b.profile_id,b.user_id)=coalesce(b.user_id,b.profile_id)
          and (select count(distinct coalesce(z.profile_id,z.user_id)) from public.trip_members z
            where z.trip_id=rec.trip_id and z.status='accepted' and coalesce(z.profile_id,z.user_id)=coalesce(z.user_id,z.profile_id)
              and coalesce(z.profile_id,z.user_id) in (coalesce(a.profile_id,a.user_id),coalesce(b.profile_id,b.user_id)))=2;
      exception when no_data_found or too_many_rows then continue; end;
      kind:='settlement';source:=origin.id;label:=origin.name;rec.currency:=origin.currency;
      actor:=origin.creditor_uid;recipient:=origin.debtor_uid;
      peer:=case when uid=actor then origin.dn else origin.cn end;
      select coalesce(sum(s.amount),0) into paid from public.expenses e join public.expense_splits s on s.expense_id=e.id
        where e.trip_id=source and e.category='settlement' and e.created_at>=rec.created_at
        and e.paid_by in (origin.debtor,recipient) and coalesce(s.member_id,s.profile_id) in (origin.creditor,actor)
        and s.amount>0 and s.amount=trunc(s.amount);
      if paid>=value_paise then state:='settled'; else value_paise:=value_paise-paid; end if;
    elsif rec.sender_id is not null and body->>'type' in ('payment_request','payment_claim') then
      kind:=case when body->>'type'='payment_request' then 'payment' else 'claim' end;
      actor:=rec.sender_id;
      begin
        select coalesce(b.profile_id,b.user_id),case when uid=actor then b.display_name else a.display_name end
          into strict recipient,peer from public.trip_members a join public.trip_members b on a.trip_id=b.trip_id
        where a.trip_id=rec.trip_id and a.status='accepted' and b.status='accepted'
          and coalesce(a.profile_id,a.user_id)=actor and coalesce(a.user_id,a.profile_id)=actor
          and coalesce(b.profile_id,b.user_id)=coalesce(b.user_id,b.profile_id)
          and (case kind when 'payment' then body->>'targetId' else body->>'receiverId' end)
            in (b.id::text,coalesce(b.profile_id,b.user_id)::text)
          and (case kind when 'payment' then body->>'requesterId' else body->>'payerId' end)
            in (a.id::text,actor::text);
      exception when no_data_found or too_many_rows then continue; end;
      if body->>'status' in ('accepted','rejected','cancelled','settled','paid') then state:=body->>'status'; end if;
    else continue; end if;
    if actor is null or recipient is null or actor=recipient or uid not in (actor,recipient)
      or actor=any(blocked) or recipient=any(blocked) then continue; end if;
    if rec.id=item_id and action in ('file','restore') and state='pending' then
      if action='file' then
        insert into public.request_decisions values(uid,item_id,'filed') on conflict(viewer,item) do nothing;
        rec.decision:='filed';
      else
        delete from public.request_decisions where viewer=uid and item=item_id and decision='filed';
        rec.decision:=null;
      end if;
    end if;
    if state='pending' and rec.decision='filed' then state:='filed'; end if;
    bucket:=case when state<>'pending' then 'done' when actor=uid then 'sent' else 'todo' end;
    result:=result||jsonb_build_object('kind',kind,'id',rec.id,'source',source,'name',label,'peer',peer,
      'amount',value_paise,'currency',rec.currency,'outgoing',actor=uid,'at',rec.created_at,'state',state,'bucket',bucket);
  end loop;
  return jsonb_build_object('viewer',uid,'items',result);
end $$;
revoke all on function public.request_inbox(text,uuid) from public,anon;
grant execute on function public.request_inbox(text,uuid) to authenticated;
notify pgrst,'reload schema';
