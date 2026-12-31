-- Run against a local database with the app migrations applied. All fixtures roll back.
begin;
do $$
declare
  owner_id uuid := gen_random_uuid();
  other_id uuid := gen_random_uuid();
  trip uuid := gen_random_uuid();
  bill uuid := gen_random_uuid();
  first_id uuid := gen_random_uuid();
  snapshot jsonb;
  splits jsonb;
  fields jsonb := '{"amount":80000,"description":"Dinner","attachment_url":null}';
  replacement jsonb := jsonb_build_array(
    jsonb_build_object('id', first_id, 'amount', 40000, 'profile_id', owner_id),
    jsonb_build_object('id', gen_random_uuid(), 'amount', 40000, 'profile_id', other_id));
begin
  insert into auth.users(id) values (owner_id), (other_id);
  insert into public.profiles(id) values (owner_id), (other_id) on conflict do nothing;
  insert into public.trips(id, name, created_by, invite_code)
    values (trip, 'Bill edit QA', owner_id, left(trip::text, 8));
  insert into public.trip_members(trip_id, profile_id, user_id, role)
    values (trip, owner_id, owner_id, 'admin'), (trip, other_id, other_id, 'member');
  insert into public.expenses(id, trip_id, created_by, paid_by, amount, description, location, attachment_url)
    values (bill, trip, owner_id, owner_id, 60000, 'Dinner', 'Goa', 'old.jpg');
  insert into public.expense_splits(expense_id, profile_id, amount)
    values (bill, owner_id, 30000), (bill, other_id, 30000);
  perform set_config('request.jwt.claim.sub', owner_id::text, true), set_config('qa.uid', owner_id::text, true);
  set local role authenticated;
  select to_jsonb(e) into snapshot from public.expenses e where id = bill;
  select jsonb_agg(s order by s.id desc) into splits from public.expense_splits s where expense_id = bill;

  update public.expenses set paid_by = other_id where id = bill;
  if public.replay_expense_change(snapshot, splits, 'edit', fields, replacement) <> 'changed' then
    raise exception 'A stale edit overwrote the newer payer';
  end if;
  select to_jsonb(e) into snapshot from public.expenses e where id = bill;
  update public.expense_splits set amount = case when profile_id = owner_id then 20000 else 40000 end
    where expense_id = bill;
  if public.replay_expense_change(snapshot, splits, 'delete', '{}', '[]') <> 'changed' or
     public.replay_expense_change(snapshot, splits, 'edit', fields, replacement) <> 'changed' then
    raise exception 'A stale change ignored a newer allocation';
  end if;
  select jsonb_agg(s order by s.id desc) into splits from public.expense_splits s where expense_id = bill;

  -- An error after the parent update must leave both the bill and the original shares intact.
  begin
    perform public.replay_expense_change(snapshot, splits, 'edit', fields,
      jsonb_set(replacement, '{1,id}', to_jsonb(first_id)));
    raise exception 'Duplicate share IDs should have failed';
  exception when unique_violation then null;
  end;
  if (select to_jsonb(e) from public.expenses e where id = bill) is distinct from snapshot or
     (select jsonb_agg(s order by s.id desc) from public.expense_splits s where expense_id = bill)
       is distinct from splits then
    raise exception 'Failed split insert changed the bill or its original shares';
  end if;
  if public.replay_expense_change(snapshot, splits, 'edit', fields, replacement) <> 'synced' then
    raise exception 'Edit failed after rollback';
  end if;
  -- A second member submits a different edit from the same original snapshot.
  perform set_config('request.jwt.claim.sub', other_id::text, true), set_config('qa.uid', other_id::text, true);
  if public.replay_expense_change(snapshot, splits, 'edit', fields || '{"description":"Other edit"}',
      replacement) is distinct from 'changed' then
    raise exception 'Stale edit by the second member was not rejected';
  end if;
  if not exists (select 1 from public.expenses where id = bill and amount = 80000 and paid_by = other_id
      and description = 'Dinner' and location = 'Goa' and attachment_url is null)
     or (select count(*) from public.expense_splits where expense_id = bill and amount = 40000) <> 2 then
    raise exception 'Bill and shares were not updated together';
  end if;
  select to_jsonb(e) into snapshot from public.expenses e where id = bill;
  select jsonb_agg(s order by s.id desc) into splits from public.expense_splits s where expense_id = bill;
  if public.replay_expense_change(snapshot, splits, 'delete', '{}', '[]') <> 'synced' then
    raise exception 'Current deletion failed';
  end if;
  if exists (select 1 from public.expenses where id = bill) or
     exists (select 1 from public.expense_splits where expense_id = bill) then
    raise exception 'Deletion left a bill or splits behind';
  end if;
end;
$$;
rollback;
