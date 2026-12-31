-- The app already writes these fields, but they are absent from the initial schema.
alter table public.expenses
  add column if not exists merchant_name text,
  add column if not exists expense_type text;
alter table public.expense_splits add column if not exists share_type text;

-- Every bill edit uses this, online or replayed later, as do replayed deletions.
-- Apply the change only if the rows read before the upload still match.
-- Keep the caller's normal trip and expense policies in force.
create or replace function public.replay_expense_change(
  expected_bill jsonb, expected_splits jsonb, operation text, new_fields jsonb, new_splits jsonb
) returns text
language plpgsql security invoker set search_path = ''
as $$
declare
  bill public.expenses;
  edited public.expenses;
  shares public.expense_splits[];
begin
  -- FOR UPDATE also blocks inserts referencing this parent through the FK.
  select * into bill from public.expenses
    where id = (expected_bill->>'id')::uuid and trip_id = (expected_bill->>'trip_id')::uuid
    for update;
  if not found then return 'missing'; end if;
  if bill is distinct from jsonb_populate_record(null::public.expenses, expected_bill) then
    return 'changed';
  end if;

  -- Lock existing shares too. Comparing typed rows ignores JSON key order,
  -- timestamp formatting and the order in which the client received the splits.
  shares := array(select s from public.expense_splits s
    where s.expense_id = bill.id order by s.id for update);
  if shares is distinct from array(
    select s from jsonb_populate_recordset(null::public.expense_splits, expected_splits) s order by s.id
  ) then return 'changed'; end if;

  if operation = 'delete' then
    delete from public.expenses where id = bill.id;
    if not found then return 'refused'; end if;
    return 'synced';
  end if;
  if operation is distinct from 'edit' then return 'refused'; end if;

  -- Preserve omitted optional fields, and allow an explicit null to clear a receipt.
  edited := jsonb_populate_record(bill, new_fields);
  shares := array(select s from jsonb_populate_recordset(null::public.expense_splits, new_splits) s);
  if (select sum(s.amount) from unnest(shares) s) is distinct from edited.amount then
    return 'refused';
  end if;
  update public.expenses set
    amount = edited.amount, description = edited.description, category = edited.category,
    paid_by = edited.paid_by, merchant_name = edited.merchant_name, expense_type = edited.expense_type,
    payment_mode = edited.payment_mode, split_type = edited.split_type, location = edited.location,
    latitude = edited.latitude, longitude = edited.longitude, attachment_url = edited.attachment_url,
    screenshot_path = edited.screenshot_path, attachment_name = edited.attachment_name,
    attachment_type = edited.attachment_type
  where id = bill.id;
  if not found then return 'refused'; end if;

  delete from public.expense_splits where expense_id = bill.id;
  insert into public.expense_splits (id, expense_id, member_id, profile_id, amount, share_amount, share_type)
    select s.id, bill.id, s.member_id, s.profile_id, s.amount, s.amount, s.share_type
    from unnest(shares) s;
  return 'synced';
end;
$$;

revoke all on function public.replay_expense_change(jsonb, jsonb, text, jsonb, jsonb) from public, anon;
grant execute on function public.replay_expense_change(jsonb, jsonb, text, jsonb, jsonb) to authenticated;
