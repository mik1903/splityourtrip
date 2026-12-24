-- Existing group rows retain their IDs, bills and messages.
alter table public.trips add column if not exists parent_group_id uuid references public.trips(id) on delete set null;
create index if not exists trips_parent_group on public.trips(parent_group_id);
create table if not exists public.group_polls (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.trips(id) on delete cascade,
  question text not null check (length(trim(question)) between 1 and 160),
  author uuid not null, created_at timestamptz not null default now(),
  converted boolean not null default false
);
create table if not exists public.group_votes (
  poll_id uuid references public.group_polls(id) on delete cascade,
  member_id uuid references public.trip_members(id) on delete cascade,
  going boolean not null, primary key(poll_id,member_id)
);
alter table public.group_polls enable row level security;
alter table public.group_votes enable row level security;
revoke all on public.group_polls, public.group_votes from public, anon, authenticated;

-- One transaction per action. Votes and conversions serialize on the group row.
create or replace function public.group_plan(g uuid, action text default 'list',
  title text default null, poll uuid default null, answer boolean default null,
  roster uuid[] default null) returns jsonb
language plpgsql security definer set search_path=public,pg_temp as $$
declare
  grp trips; me uuid; child uuid; attendees uuid[];
begin
  select * into strict grp from trips where id=g and trip_type='group' for update;
  select id into strict me from trip_members where trip_id=g and status='accepted'
    and coalesce(profile_id,user_id)=auth.uid() and coalesce(user_id,profile_id)=auth.uid();
  if action<>'list' and grp.status<>'active' then raise exception 'Group is inactive'; end if;
  if poll is not null and not exists(select 1 from group_polls where id=poll and group_id=g and not converted)
    then raise exception 'Poll unavailable'; end if;
  if action='ask' then
    insert into group_polls(group_id,question,author) values(g,trim(title),me);
  elsif action='vote' then
    insert into group_votes values(poll,me,answer)
      on conflict(poll_id,member_id) do update set going=excluded.going;
  elsif action='create' then
    select array_agg(id order by id) into attendees from trip_members m
      where trip_id=g and status='accepted' and (profile_id is null or user_id is null or profile_id=user_id)
      and case when poll is null then id=any(roster) else
        exists(select 1 from group_votes v where v.poll_id=poll and v.member_id=m.id and going) end;
    if roster is null or attendees is null or not(me=any(attendees)) or
       attendees is distinct from array(select unnest(roster) order by 1) or
       coalesce(length(trim(title)),0) not between 1 and 100 then
      raise exception 'Check the trip name, membership and latest attendance'; end if;
    insert into trips(name,currency,created_by,trip_type,parent_group_id)
      values(trim(title),grp.currency,auth.uid(),'trip',g) returning id into child;
    insert into trip_members(trip_id,profile_id,user_id,display_name,phone_number,role,status,is_guest)
      select child,profile_id,user_id,display_name,phone_number,
        case when id=me then 'admin' else 'member' end,'accepted',is_guest
      from trip_members where trip_id=g and id=any(attendees);
    update group_polls set converted=true where id=poll;
    return jsonb_build_object('trip',child);
  elsif action is distinct from 'list' then raise exception 'Invalid action';
  end if;
  return jsonb_build_object('me',me,'polls',coalesce((
    select jsonb_agg(jsonb_build_object('id',p.id,'question',question,'votes',coalesce((
      select jsonb_object_agg(v.member_id,v.going) from group_votes v join trip_members m on m.id=v.member_id
      where poll_id=p.id and m.trip_id=g and m.status='accepted'),'{}')) order by created_at desc)
    from group_polls p where group_id=g and not converted),'[]'));
end $$;
revoke all on function public.group_plan from public,anon;
grant execute on function public.group_plan to authenticated;

-- Close only against a matching client snapshot. Never trust client-supplied payment targets.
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
