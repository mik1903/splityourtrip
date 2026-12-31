-- QA-02. Run as one transaction after the nonnegative expense split migration.
-- Only the two QA accounts and their existing test group are used.
begin;
set local lock_timeout = '3s';
do $$
declare
  owner_id uuid;
  guest_id uuid;
  circle uuid;
  payer uuid;
  guest uuid;
begin
  if not exists (select 1 from pg_constraint where conrelid='public.expense_splits'::regclass
      and conname='expense_splits_nonnegative_paise' and contype='c') then
    raise exception 'QA-02 check missing';
  end if;
  select id into strict owner_id from auth.users where email='syt.qa.22dec.alex@example.com';
  select id into strict guest_id from auth.users where email='syt.qa.22dec.bea@example.com';
  select id into strict circle from public.trips where name='QA Circle 22D' and created_by=owner_id;
  select id into strict payer from public.trip_members where trip_id=circle and profile_id=owner_id;
  select id into strict guest from public.trip_members where trip_id=circle and profile_id=guest_id;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('qa.circle',circle::text,true);
  perform set_config('qa.payer',payer::text,true);
  perform set_config('qa.guest',guest::text,true);
  perform set_config('qa.bea',guest_id::text,true);
end $$;
set local role authenticated;
do $$
declare
  alex uuid := auth.uid();
  bea uuid := current_setting('qa.bea')::uuid;
  payer uuid := current_setting('qa.payer')::uuid;
  guest uuid := current_setting('qa.guest')::uuid;
  bill uuid;
  a bigint;
  b bigint;
begin
  insert into public.expenses(trip_id,amount,description,paid_by,created_by,merchant_name,currency,category,payment_mode,split_type)
    values(current_setting('qa.circle')::uuid,100,'QA02 rollback only',alex,alex,
      jsonb_build_object('payer_id',payer)::text,'INR','Food','cash','equal') returning id into bill;
  for a,b in values (-1,1),(1,-1) loop
    begin
      insert into public.expense_splits(expense_id,member_id,profile_id,amount,share_amount,share_type)
        values(bill,payer,alex,a,b,'equal'),(bill,guest,bea,100-a,100-b,'equal');
      raise exception 'Negative insert accepted';
    exception when check_violation then null;
    end;
  end loop;
  insert into public.expense_splits(expense_id,member_id,profile_id,amount,share_amount,share_type)
    values(bill,payer,alex,0,0,'equal'),(bill,guest,bea,100,100,'equal');
  for a,b in values (-1,0),(0,-1) loop
    begin
      update public.expense_splits set amount=a,share_amount=b where expense_id=bill and member_id=payer;
      raise exception 'Expected a rejected update';
    exception when check_violation then null;
    end;
  end loop;
  perform set_config('request.jwt.claim.sub',bea::text,true);
  if auth.uid() is distinct from bea or
    (select count(*) from public.expense_splits where expense_id=bill)<>2 or
    not exists(select 1 from public.expense_splits where expense_id=bill and member_id=payer and amount=0 and share_amount=0) or
    not exists(select 1 from public.expense_splits where expense_id=bill and member_id=guest and amount=100 and share_amount=100)
    then raise exception 'Unexpected shares for second viewer'; end if;
end $$;
rollback;
select 'qa02_verified' as result;
