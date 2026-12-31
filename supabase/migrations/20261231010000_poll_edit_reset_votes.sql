-- Idempotent poll schema & RPC upgrade:
-- 1. Ensure poll closed & location columns exist on group_polls and group_choices.
-- 2. Keep request_inbox excluding polls (polls live in chat).
-- 3. Update group_plan, group_poll_plan (with edit_poll reset-votes via answer=true, delete_poll, close/reopen, clear_vote), and group_poll_history.
-- 4. Add set_poll_location RPC so poll map locations can sync across devices.

alter table public.group_polls
  add column if not exists closed boolean not null default false,
  add column if not exists location_name text,
  add column if not exists location_latitude double precision,
  add column if not exists location_longitude double precision;

alter table public.group_choices
  add column if not exists closed boolean not null default false,
  add column if not exists location_name text,
  add column if not exists location_latitude double precision,
  add column if not exists location_longitude double precision;

create or replace function public.group_plan(g uuid, action text default 'list',
  title text default null, poll uuid default null, answer boolean default null,
  roster uuid[] default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  grp public.trips; me uuid; child uuid; attendees uuid[];
begin
  select * into strict grp from public.trips where id=g and trip_type='group' for update;
  select id into strict me from public.trip_members where trip_id=g and status='accepted'
    and coalesce(profile_id,user_id)=auth.uid() and coalesce(user_id,profile_id)=auth.uid();
  if action<>'list' and grp.status<>'active' then raise exception 'Group is inactive'; end if;
  if poll is not null and not exists(
    select 1 from public.group_polls where id=poll and group_id=g and not converted and not closed
  ) then raise exception 'Poll unavailable'; end if;
  if action='ask' then
    insert into public.group_polls(group_id,question,author) values(g,btrim(title),me);
  elsif action='vote' then
    insert into public.group_votes values(poll,me,answer)
      on conflict(poll_id,member_id) do update set going=excluded.going;
  elsif action='create' then
    select array_agg(id order by id) into attendees from public.trip_members m
      where trip_id=g and status='accepted' and (profile_id is null or user_id is null or profile_id=user_id)
      and case when poll is null then id=any(roster) else
        exists(select 1 from public.group_votes v where v.poll_id=poll and v.member_id=m.id and going) end;
    if roster is null or attendees is null or not(me=any(attendees)) or
       attendees is distinct from array(select unnest(roster) order by 1) or
       coalesce(length(btrim(title)),0) not between 1 and 100 then
      raise exception 'Check the trip name, membership and latest attendance'; end if;
    insert into public.trips(name,currency,created_by,trip_type,parent_group_id)
      values(btrim(title),grp.currency,auth.uid(),'trip',g) returning id into child;
    insert into public.trip_members(trip_id,profile_id,user_id,display_name,phone_number,role,status,is_guest)
      select child,profile_id,user_id,display_name,phone_number,
        case when id=me then 'admin' else 'member' end,'accepted',is_guest
      from public.trip_members where trip_id=g and id=any(attendees);
    update public.group_polls set converted=true where id=poll;
    return jsonb_build_object('trip',child);
  elsif action is distinct from 'list' then raise exception 'Invalid action';
  end if;
  return jsonb_build_object('me',me,'polls',coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',p.id,'author',p.author,'created_at',p.created_at,
      'question',p.question,'closed',p.closed,
      'location_name',p.location_name,
      'location_latitude',p.location_latitude,
      'location_longitude',p.location_longitude,
      'votes',coalesce((
        select jsonb_object_agg(v.member_id,v.going)
        from public.group_votes v join public.trip_members m on m.id=v.member_id
        where poll_id=p.id and m.trip_id=g and m.status='accepted'),'{}'::jsonb)
    ) order by p.created_at desc)
    from public.group_polls p where group_id=g and not converted),'[]'::jsonb));
end $$;
revoke all on function public.group_plan from public,anon;
grant execute on function public.group_plan to authenticated;

create or replace function public.group_poll_plan(g uuid, action text default 'list',
  title text default null, poll uuid default null, answer boolean default null,
  roster uuid[] default null, labels text[] default null, multi boolean default false,
  selected integer[] default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  grp public.trips;
  base jsonb;
  viewer uuid;
  viewer_role text;
  is_manager boolean;
  att_target public.group_polls;
  target public.group_choices;
  clean text[];
  vote_row record;
  remapped integer[];
begin
  if action in ('ask','vote','create') then
    base:=public.group_plan(g,action,title,poll,answer,roster);
    if action='create' then return base; end if;
  elsif action in ('list','post_choice','pick','clear_vote','edit_poll','close_poll','reopen_poll','delete_poll') then
    select * into strict grp from public.trips where id=g and trip_type in ('group','trip') for update;
    select id,role into strict viewer,viewer_role from public.trip_members
      where trip_id=g and status='accepted'
        and coalesce(profile_id,user_id)=auth.uid() and coalesce(user_id,profile_id)=auth.uid();
    is_manager:=(viewer_role='admin' or grp.created_by=auth.uid());

    if action<>'list' and grp.status<>'active' then
      raise exception 'Group is inactive';
    end if;

    if action='post_choice' then
      if coalesce(length(btrim(title)),0) not between 1 and 160 then
        raise exception 'Enter a valid poll question';
      end if;
      clean:=array(select btrim(x) from unnest(labels) as x);
      if cardinality(clean) not between 2 and 12
        or exists(select from unnest(clean) x where x is null or length(x) not between 1 and 80)
        or cardinality(clean)<>(select count(distinct lower(x)) from unnest(clean) x)
        then raise exception 'Enter distinct poll options'; end if;
      insert into public.group_choices(group_id,author,question,options,multiple)
        values(g,viewer,btrim(title),clean,coalesce(multi,false));

    elsif action='pick' then
      select * into strict target from public.group_choices where id=poll and group_id=g for update;
      if target.closed then raise exception 'Poll is closed'; end if;
      if selected is null or (not target.multiple and cardinality(selected)>1)
        or cardinality(selected)<>(select count(distinct x) from unnest(selected) x)
        or exists(select from unnest(selected) x where x<0 or x>=cardinality(target.options))
        then raise exception 'Invalid answer'; end if;
      if cardinality(selected)=0 then
        delete from public.group_choice_votes where choice_id=poll and member_id=viewer;
      else
        insert into public.group_choice_votes values(poll,viewer,selected)
          on conflict(choice_id,member_id) do update set picks=excluded.picks;
      end if;

    elsif action='clear_vote' then
      select * into att_target from public.group_polls where id=poll and group_id=g for update;
      if found then
        if att_target.converted or att_target.closed then
          raise exception 'Poll unavailable';
        end if;
        delete from public.group_votes where poll_id=poll and member_id=viewer;
      else
        select * into strict target from public.group_choices where id=poll and group_id=g for update;
        if target.closed then
          raise exception 'Poll is closed';
        end if;
        delete from public.group_choice_votes where choice_id=poll and member_id=viewer;
      end if;

    elsif action='edit_poll' then
      if coalesce(length(btrim(title)),0) not between 1 and 160 then
        raise exception 'Enter a valid poll question';
      end if;
      select * into att_target from public.group_polls where id=poll and group_id=g for update;
      if found then
        if att_target.converted then raise exception 'Poll unavailable'; end if;
        if att_target.author<>viewer and not is_manager then raise exception 'Not authorized'; end if;
        if coalesce(answer,false) then
          delete from public.group_votes where poll_id=poll;
        end if;
        update public.group_polls set question=btrim(title) where id=poll and group_id=g;
      else
        select * into strict target from public.group_choices where id=poll and group_id=g for update;
        if target.author<>viewer and not is_manager then raise exception 'Not authorized'; end if;
        clean:=array(select btrim(x) from unnest(labels) as x);
        if cardinality(clean) not between 2 and 12
          or exists(select from unnest(clean) x where x is null or length(x) not between 1 and 80)
          or cardinality(clean)<>(select count(distinct lower(x)) from unnest(clean) x)
          then raise exception 'Enter distinct poll options'; end if;

        if coalesce(answer,false) then
          delete from public.group_choice_votes where choice_id=poll;
        elsif selected is not null then
          if cardinality(selected)<>cardinality(clean)
            or exists(select from unnest(selected) x where x<-1 or x>=cardinality(target.options))
            or (select count(*) from unnest(selected) x where x>=0)
               <>(select count(distinct x) from unnest(selected) x where x>=0)
          then
            raise exception 'Invalid option mapping';
          end if;
          for vote_row in select member_id,picks from public.group_choice_votes where choice_id=poll for update loop
            select coalesce(array_agg((m.idx-1)::integer order by m.idx),'{}'::integer[])
              into remapped
              from unnest(selected) with ordinality as m(old_idx,idx)
              where m.old_idx>=0 and m.old_idx=any(vote_row.picks);
            if not coalesce(multi,false) and cardinality(remapped)>1 then
              remapped:=remapped[1:1];
            end if;
            if cardinality(remapped)=0 then
              delete from public.group_choice_votes where choice_id=poll and member_id=vote_row.member_id;
            else
              update public.group_choice_votes set picks=remapped where choice_id=poll and member_id=vote_row.member_id;
            end if;
          end loop;
        else
          for vote_row in select member_id,picks from public.group_choice_votes where choice_id=poll for update loop
            select coalesce(array_agg(x order by pos),'{}'::integer[])
              into remapped
              from unnest(vote_row.picks) with ordinality as p(x,pos)
              where x>=0 and x<cardinality(clean);
            if not coalesce(multi,false) and cardinality(remapped)>1 then
              remapped:=remapped[1:1];
            end if;
            if cardinality(remapped)=0 then
              delete from public.group_choice_votes where choice_id=poll and member_id=vote_row.member_id;
            else
              update public.group_choice_votes set picks=remapped where choice_id=poll and member_id=vote_row.member_id;
            end if;
          end loop;
        end if;

        update public.group_choices
          set question=btrim(title),options=clean,multiple=coalesce(multi,false)
          where id=poll and group_id=g;
      end if;

    elsif action in ('close_poll','reopen_poll') then
      select * into att_target from public.group_polls where id=poll and group_id=g for update;
      if found then
        if att_target.converted then raise exception 'Poll unavailable'; end if;
        if att_target.author<>viewer and not is_manager then raise exception 'Not authorized'; end if;
        update public.group_polls set closed=(action='close_poll') where id=poll and group_id=g;
      else
        select * into strict target from public.group_choices where id=poll and group_id=g for update;
        if target.author<>viewer and not is_manager then raise exception 'Not authorized'; end if;
        update public.group_choices set closed=(action='close_poll') where id=poll and group_id=g;
      end if;

    elsif action='delete_poll' then
      select * into att_target from public.group_polls where id=poll and group_id=g for update;
      if found then
        if att_target.author<>viewer and not is_manager then raise exception 'Not authorized'; end if;
        delete from public.group_polls where id=poll and group_id=g;
      else
        select * into strict target from public.group_choices where id=poll and group_id=g for update;
        if target.author<>viewer and not is_manager then raise exception 'Not authorized'; end if;
        delete from public.group_choices where id=poll and group_id=g;
      end if;
    end if;

    if grp.trip_type='group' then
      base:=public.group_plan(g,'list');
    else
      base:=jsonb_build_object('me',viewer,'polls','[]'::jsonb);
    end if;
  else
    raise exception 'Invalid action';
  end if;

  return base || jsonb_build_object('choices',coalesce((
    select jsonb_agg(jsonb_build_object(
      'id',p.id,'author',p.author,'created_at',p.created_at,
      'question',p.question,'options',p.options,'multiple',p.multiple,'closed',p.closed,
      'location_name',p.location_name,
      'location_latitude',p.location_latitude,
      'location_longitude',p.location_longitude,
      'votes',coalesce((
        select jsonb_object_agg(v.member_id,v.picks)
        from public.group_choice_votes v join public.trip_members m on m.id=v.member_id
        where v.choice_id=p.id and m.trip_id=g and m.status='accepted'),'{}'::jsonb))
      order by p.created_at desc) from public.group_choices p where p.group_id=g),'[]'::jsonb));
end $$;
revoke all on function public.group_poll_plan from public,anon;
grant execute on function public.group_poll_plan to authenticated;

create or replace function public.group_poll_history(g uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare viewer uuid;
begin
  select m.id into strict viewer from public.trip_members m
    join public.trips t on t.id=m.trip_id
    where t.id=g and t.trip_type in ('group','trip') and m.status='accepted'
      and coalesce(m.profile_id,m.user_id)=auth.uid()
      and coalesce(m.user_id,m.profile_id)=auth.uid();
  return jsonb_build_object('me',viewer,'group',g,'items',coalesce((
    select jsonb_agg(to_jsonb(p) order by p.created_at,p.id) from (
      select a.id,a.author,a.created_at,a.question,true as attendance,a.converted,a.closed,
        array['Yes','No'] as options,false as multiple,
        a.location_name,a.location_latitude,a.location_longitude,
        coalesce((select jsonb_object_agg(v.member_id,array[case when v.going then 0 else 1 end])
          from public.group_votes v join public.trip_members m on m.id=v.member_id
          where v.poll_id=a.id and m.trip_id=g and m.status='accepted'),'{}'::jsonb) as votes
      from public.group_polls a where a.group_id=g
      union all
      select a.id,a.author,a.created_at,a.question,false,false,a.closed,a.options,a.multiple,
        a.location_name,a.location_latitude,a.location_longitude,
        coalesce((select jsonb_object_agg(v.member_id,v.picks)
          from public.group_choice_votes v join public.trip_members m on m.id=v.member_id
          where v.choice_id=a.id and m.trip_id=g and m.status='accepted'),'{}'::jsonb)
      from public.group_choices a where a.group_id=g
    ) p
  ),'[]'::jsonb));
end $$;
revoke all on function public.group_poll_history(uuid) from public,anon;
grant execute on function public.group_poll_history(uuid) to authenticated;

create or replace function public.set_poll_location(
  g uuid,
  poll uuid,
  loc_name text default null,
  loc_lat double precision default null,
  loc_lng double precision default null
) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  grp public.trips;
  viewer uuid;
  viewer_role text;
  is_manager boolean;
  att_target public.group_polls;
  target public.group_choices;
  clean_name text := nullif(btrim(coalesce(loc_name,'')),'');
begin
  select * into strict grp from public.trips where id=g and trip_type in ('group','trip') for update;
  if grp.status<>'active' then raise exception 'Group is inactive'; end if;
  select id,role into strict viewer,viewer_role from public.trip_members
    where trip_id=g and status='accepted'
      and coalesce(profile_id,user_id)=auth.uid() and coalesce(user_id,profile_id)=auth.uid();
  is_manager:=(viewer_role='admin' or grp.created_by=auth.uid());

  if clean_name is not null and (loc_lat is null or loc_lng is null or abs(loc_lat)>90 or abs(loc_lng)>180) then
    raise exception 'Invalid coordinates';
  end if;

  select * into att_target from public.group_polls where id=poll and group_id=g for update;
  if found then
    if att_target.converted then raise exception 'Poll unavailable'; end if;
    if att_target.author<>viewer and not is_manager then raise exception 'Not authorized'; end if;
    update public.group_polls
      set location_name=clean_name,
          location_latitude=case when clean_name is null then null else loc_lat end,
          location_longitude=case when clean_name is null then null else loc_lng end
      where id=poll and group_id=g;
  else
    select * into strict target from public.group_choices where id=poll and group_id=g for update;
    if target.author<>viewer and not is_manager then raise exception 'Not authorized'; end if;
    update public.group_choices
      set location_name=clean_name,
          location_latitude=case when clean_name is null then null else loc_lat end,
          location_longitude=case when clean_name is null then null else loc_lng end
      where id=poll and group_id=g;
  end if;

  return jsonb_build_object('ok',true);
end $$;
revoke all on function public.set_poll_location(uuid,uuid,text,double precision,double precision) from public,anon;
grant execute on function public.set_poll_location(uuid,uuid,text,double precision,double precision) to authenticated;

notify pgrst,'reload schema';
