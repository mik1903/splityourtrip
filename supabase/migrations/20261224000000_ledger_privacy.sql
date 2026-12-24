-- One ledger at a time. Neither a matching phone nor parent-group membership grants access.
create or replace function public.ledger_access(ledger uuid, manage boolean default false)
returns boolean language sql stable security definer set search_path='' as $$
  select exists(
    select 1 from public.trips t where t.id=ledger and auth.uid() is not null and
    (t.created_by=auth.uid() or (
      t.trip_type is distinct from 'personal'
      and (select count(*) from public.trip_members m where m.trip_id=ledger
        and auth.uid() in (m.profile_id,m.user_id))=1
      and exists(select 1 from public.trip_members m where m.trip_id=ledger
        and m.status='accepted' and coalesce(m.profile_id,m.user_id)=auth.uid()
        and coalesce(m.user_id,m.profile_id)=auth.uid()
        and (not manage or (m.role='admin' and t.trip_type in ('group','trip'))))
    ))
  )
$$;
revoke all on function public.ledger_access(uuid,boolean) from public,anon;
grant execute on function public.ledger_access(uuid,boolean) to authenticated;

-- Replace only the policies on ledger tables. Unrelated app features retain their policies.
do $$
declare tbl text; pol record; scope text; create_rule text; change_rule text; remove_rule text;
begin
  foreach tbl in array array['trips','trip_members','expenses','expense_splits','trip_messages','messages',
    'settlements','settlement_payments','settlement_snapshots','invites','polls','poll_options','poll_votes']
  loop
    if to_regclass('public.'||tbl) is null then continue; end if;
    execute format('alter table public.%I enable row level security',tbl);
    execute format('revoke all on public.%I from anon, public',tbl);
    execute format('revoke truncate, references, trigger on public.%I from authenticated',tbl);
    for pol in select policyname from pg_policies where schemaname='public' and tablename=tbl loop
      execute format('drop policy %I on public.%I',pol.policyname,tbl);
    end loop;
    scope:=case tbl
      when 'trips' then '(created_by=auth.uid() or public.ledger_access(id))'
      when 'expense_splits' then 'exists(select 1 from public.expenses e where e.id=expense_id)'
      when 'poll_options' then 'exists(select 1 from public.polls p where p.id=poll_id)'
      when 'poll_votes' then 'exists(select 1 from public.poll_options o where o.id=poll_option_id)'
      when 'invites' then 'public.ledger_access(trip_id,true)'
      else 'public.ledger_access(trip_id)' end;
    create_rule:=scope; change_rule:=scope; remove_rule:=scope;
    if tbl='trips' then
      create_rule:='created_by=auth.uid()';
      change_rule:='public.ledger_access(id,true)';
      remove_rule:=change_rule;
    elsif tbl='trip_members' then
      create_rule:='public.ledger_access(trip_id,true) and (profile_id is null or user_id is null or profile_id=user_id)';
      change_rule:=create_rule;
      remove_rule:='public.ledger_access(trip_id,true) or ('||scope||' and coalesce(profile_id,user_id)=auth.uid())';
    elsif tbl='expenses' then
      create_rule:=scope||' and created_by=auth.uid()';
    elsif tbl in ('messages','trip_messages') then
      create_rule:=scope||' and sender_id=auth.uid()';
      -- Participants update seen flags and confirm each other's payment claims.
      remove_rule:=scope||' and (sender_id=auth.uid() or public.ledger_access(trip_id,true))';
    elsif tbl='invites' then create_rule:=scope||' and invited_by=auth.uid()';
    elsif tbl='polls' then create_rule:=scope||' and creator_id=auth.uid()';
    elsif tbl='poll_votes' then
      create_rule:=scope||' and profile_id=auth.uid()';
      change_rule:=create_rule;remove_rule:=create_rule;
    end if;
    execute format('create policy ledger_read on public.%I for select to authenticated using (%s)',tbl,scope);
    execute format('create policy ledger_create on public.%I for insert to authenticated with check (%s)',tbl,create_rule);
    execute format('create policy ledger_edit on public.%I for update to authenticated using (%s) with check (%s)',tbl,change_rule,change_rule);
    execute format('create policy ledger_remove on public.%I for delete to authenticated using (%s)',tbl,remove_rule);
  end loop;
end $$;

-- Join by exact invite code without opening the trips table to nonmembers.
create or replace function public.join_trip_by_code(p_code text,p_display_name text default 'Traveler',p_phone text default null)
returns table(trip_id uuid,trip_name text) language plpgsql security definer set search_path='' as $$
declare target public.trips; viewer uuid:=auth.uid(); prior public.trip_members;
begin
  if viewer is null or length(trim(p_code))<6 or p_code is null then raise exception 'Invalid invite code';end if;
  select * into strict target from public.trips t where upper(t.invite_code)=upper(trim(p_code))
    and t.trip_type in ('group','trip') and t.status='active' for update;
  if exists(select from public.trip_members m where m.trip_id=target.id and viewer in (m.profile_id,m.user_id)) then
    select * into strict prior from public.trip_members m where m.trip_id=target.id and viewer in (m.profile_id,m.user_id);
    if coalesce(prior.profile_id,prior.user_id)<>coalesce(prior.user_id,prior.profile_id)
      or prior.status<>'accepted' then raise exception 'Check your invitations';end if;
  else
    insert into public.trip_members(trip_id,profile_id,user_id,display_name,role,status,is_guest)
    values(target.id,viewer,viewer,coalesce(nullif(trim(p_display_name),''),'Traveler'),'member','accepted',false);
  end if;
  return query select target.id,target.name;
end $$;
revoke all on function public.join_trip_by_code(text,text,text) from public,anon;
grant execute on function public.join_trip_by_code(text,text,text) to authenticated;
notify pgrst,'reload schema';
