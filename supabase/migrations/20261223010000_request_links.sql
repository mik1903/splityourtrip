-- Keep the existing close calculation intact. Persist stable request routing IDs.
create or replace function public.close_group_trip(target uuid, expected jsonb) returns integer
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  t trips; bill expenses; meta jsonb; dispute jsonb; payer uuid; share record; member uuid;
  allocated bigint; net jsonb; payment record; debtor trip_members; creditor trip_members;
  a uuid; b uuid; dm uuid; sent integer:=0;
begin
  select * into strict t from trips where id=target and trip_type='trip' for update;
  if not exists(select 1 from trip_members where trip_id=target and role='admin' and status='accepted'
    and coalesce(profile_id,user_id)=auth.uid() and coalesce(user_id,profile_id)=auth.uid())
    then raise exception 'Admin required'; end if;
  if t.status='settled' then return 0; end if;
  if t.status<>'active' then raise exception 'Inactive trip'; end if;
  select jsonb_object_agg(id,0) into net from trip_members where trip_id=target;
  for bill in select * from expenses where trip_id=target for update loop
    meta:='{}';
    if ltrim(to_jsonb(bill)->>'merchant_name') like '{%' then
      meta:=(to_jsonb(bill)->>'merchant_name')::jsonb;
    end if;
    -- Match disputeFields on deployments that still use merchant metadata.
    dispute:=to_jsonb(bill);
    if not (jsonb_typeof(dispute->'is_paused')='boolean' is true
         or jsonb_typeof(dispute->'is_disputed')='boolean' is true
         or coalesce(dispute->>'status','') in ('active','paused','disputed','settled')) then
      dispute:=meta;
    end if;
    if dispute @> '{"is_paused":true}' or dispute @> '{"is_disputed":true}'
      or dispute->>'status' in ('paused','disputed') then continue; end if;
    if bill.amount is null or bill.amount<>trunc(bill.amount) or bill.amount<=0 then
      raise exception 'Expected positive integer paise'; end if;
    select id into strict payer from trip_members where trip_id=target
      and coalesce(nullif(meta->>'payer_id','')::uuid,bill.paid_by) in (id,profile_id,user_id);
    net:=jsonb_set(net,array[payer::text],to_jsonb((net->>payer::text)::bigint+bill.amount::bigint));
    allocated:=0;
    for share in select * from expense_splits where expense_id=bill.id for update loop
      if share.amount is null or share.amount<>trunc(share.amount) or share.amount<0 then
        raise exception 'Expected nonnegative integer paise'; end if;
      select id into strict member from trip_members where trip_id=target
        and coalesce(share.member_id,share.profile_id) in (id,profile_id,user_id);
      net:=jsonb_set(net,array[member::text],to_jsonb((net->>member::text)::bigint-share.amount::bigint));
      allocated:=allocated+share.amount;
    end loop;
    if allocated<>bill.amount then raise exception 'Incomplete allocations'; end if;
  end loop;
  if expected is distinct from net then raise exception 'Balances changed, sync before closing'; end if;

  -- Intersections of cumulative credit/debt ranges implement largest-first settlement.
  for payment in
    with amounts as (select key::uuid id,value::bigint n from jsonb_each_text(net)),
    ranges as (select id,n,sum(abs(n)) over(partition by n>0 order by abs(n) desc,id) hi from amounts where n<>0)
    select d.id src,c.id dst,(least(d.hi,c.hi)-greatest(d.hi+d.n,c.hi-c.n))::bigint amount
    from ranges d join ranges c on d.n<0 and c.n>0 and d.hi>c.hi-c.n and c.hi>d.hi+d.n
  loop
    select * into strict debtor from trip_members where trip_id=target and id=payment.src;
    select * into strict creditor from trip_members where trip_id=target and id=payment.dst;
    a:=coalesce(debtor.profile_id,debtor.user_id);
    b:=coalesce(creditor.profile_id,creditor.user_id);
    if a is null or b is null or a=b or debtor.status<>'accepted' or creditor.status<>'accepted'
      or debtor.user_id<>a or creditor.user_id<>b then continue; end if;
    -- Older clients persist bilateral blocks in the direct chat description.
    if exists(select 1 from trips x where x.trip_type='friend_split'
      and ((x.created_by=a and x.friend_id=b::text) or (x.created_by=b and x.friend_id=a::text))
      and x.description ~ '"is_blocked"[[:space:]]*:[[:space:]]*true') then continue; end if;
    if to_regclass('public.user_blocks') is not null then
      if exists(select 1 from public.user_blocks where (blocker_id=a and blocked_id=b)
        or (blocker_id=b and blocked_id=a)) then continue; end if;
    end if;
    perform pg_advisory_xact_lock(hashtext(least(a,b)::text),hashtext(greatest(a,b)::text));
    select x.id into dm from trips x where x.trip_type='friend_split'
      and ((x.created_by=a and x.friend_id=b::text) or (x.created_by=b and x.friend_id=a::text))
      and (select count(*) from trip_members where trip_id=x.id)=2
      and (select count(distinct coalesce(profile_id,user_id)) from trip_members where trip_id=x.id
        and status='accepted' and coalesce(profile_id,user_id) in (a,b)
        and coalesce(profile_id,user_id)=coalesce(user_id,profile_id))=2
      order by x.created_at desc limit 1;
    if dm is null then
      insert into trips(name,trip_type,created_by,friend_id,currency)
        values('Split with '||creditor.display_name,'friend_split',a,b::text,t.currency) returning id into dm;
      insert into trip_members(trip_id,profile_id,user_id,display_name,role)
        values(dm,a,a,debtor.display_name,'admin'),(dm,b,b,creditor.display_name,'member');
    end if;
    insert into trip_messages(trip_id,sender_id,sender_name,message)
      values(dm,null,'Trip settlement',jsonb_build_object('type','system','chat_type','individual',
        'source_trip_id',t.id,'debtor_member_id',debtor.id,'creditor_member_id',creditor.id,
        'source_trip',t.name,'amount_paise',payment.amount,'currency',t.currency,
        'debtor',debtor.display_name,'creditor',creditor.display_name,
        'text','Trip payment request · '||t.name)::text);
    sent:=sent+1;
  end loop;
  update trips set status='settled',updated_at=now() where id=target;
  return sent;
end $$;
revoke all on function public.close_group_trip from public,anon;
grant execute on function public.close_group_trip to authenticated;

create or replace function public.request_inbox(action text default 'list', item_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  uid uuid:=auth.uid(); result jsonb:='[]'; rec record; body jsonb; origin record;
  actor uuid; recipient uuid; peer text; kind text; source uuid; label text;
  value_paise bigint; state text; bucket text; blocked uuid[]:='{}'; paid bigint; entry record; metadata jsonb;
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
    begin body:=rec.message::jsonb; exception when data_exception then continue; end;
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
        join public.trip_members a on a.trip_id=t.id
        join public.trip_members b on b.trip_id=t.id
        where t.trip_type='trip' and t.status='settled' and (
            (t.id::text=body->>'source_trip_id' and a.id::text=body->>'debtor_member_id'
              and b.id::text=body->>'creditor_member_id')
            or (not(body ? 'source_trip_id') and t.name=body->>'source_trip' and t.updated_at=rec.created_at
              and a.display_name=body->>'debtor' and b.display_name=body->>'creditor')
          )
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
      -- Synced settlements can be entered by the creditor on the debtor's behalf.
      -- The stored payer member takes precedence over the submitting account.
      paid:=0;
      for entry in select s.amount,e.paid_by,e.merchant_name,to_jsonb(e) fields
        from public.expenses e join public.expense_splits s on s.expense_id=e.id
        where e.trip_id=source and e.category='settlement' and e.created_at>=rec.created_at
        and coalesce(s.member_id,s.profile_id) in (origin.creditor,actor)
        and s.amount>0 and s.amount=trunc(s.amount)
      loop
        metadata:='{}';
        if ltrim(entry.merchant_name) like '{%' then
          begin metadata:=entry.merchant_name::jsonb; exception when data_exception then continue; end;
        end if;
        if coalesce(nullif(metadata->>'payer_id',''),entry.paid_by::text) in (origin.debtor::text,recipient::text)
          and not (metadata @> '{"is_paused":true}' or metadata @> '{"is_disputed":true}'
            or entry.fields @> '{"is_paused":true}' or entry.fields @> '{"is_disputed":true}')
          and coalesce(entry.fields->>'status',metadata->>'status','active') not in ('paused','disputed')
          then paid:=paid+entry.amount::bigint; end if;
      end loop;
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
