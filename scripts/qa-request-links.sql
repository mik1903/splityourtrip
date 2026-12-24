-- Run as one transaction in the Supabase SQL editor with the saved QA Circle 22D poll.
-- Only synthetic identities. All child trip, split and chat writes roll back.
begin;
do $$
declare
  alex uuid;
  bea uuid;
  cal uuid;
  circle uuid;
  poll_id uuid;
  child uuid;
  payer uuid;
  debtor uuid;
  bill uuid;
  pair uuid;
  expected jsonb;
begin
  select id into strict alex from auth.users where email='syt.qa.22dec.alex@example.com';
  select id into strict bea from auth.users where email='syt.qa.22dec.bea@example.com';
  select id into strict cal from auth.users where email='syt.qa.22dec.cal@example.com';
  select id into strict circle from trips where name='QA Circle 22D' and created_by=alex;
  select id into strict poll_id from group_polls where group_id=circle and not converted;
  perform set_config('request.jwt.claim.sub',alex::text,true);
  child := (public.group_plan(circle,'create','QA Goa',poll_id,null,
    array(select id from trip_members where trip_id=circle and profile_id in (alex,bea)))->>'trip')::uuid;
  select id into strict payer from trip_members where trip_id=child and profile_id=alex;
  select id into strict debtor from trip_members where trip_id=child and profile_id=bea;
  if (select count(*) from trip_members where trip_id=child)<>2 then raise exception 'Wrong roster'; end if;
  insert into expenses(trip_id,amount,description,paid_by,created_by,merchant_name,currency,category,payment_mode,split_type)
    values(child,20000,'QA dinner',alex,alex,jsonb_build_object('payer_id',payer)::text,'INR','Food','cash','equal')
    returning id into bill;
  insert into expense_splits(expense_id,member_id,profile_id,amount,share_amount,share_type)
    values(bill,payer,alex,10000,10000,'equal'),(bill,debtor,bea,10000,10000,'equal');
  expected := jsonb_build_object(payer::text,10000,debtor::text,-10000);
  perform set_config('request.jwt.claim.sub',bea::text,true);
  begin
    perform close_group_trip(child,expected);
    raise exception 'Member allowed to close';
  exception when others then
    if sqlerrm<>'Admin required' then raise; end if;
  end;
  perform set_config('request.jwt.claim.sub',alex::text,true);
  begin
    perform close_group_trip(child,'{}');
    raise exception 'Stale close allowed';
  exception when others then
    if sqlerrm<>'Balances changed, sync before closing' then raise; end if;
  end;
  if close_group_trip(child,expected) is distinct from 1 then raise exception 'Closure failed'; end if;
  if close_group_trip(child,expected) is distinct from 0 then raise exception 'Retry failed'; end if;
  select id into strict pair from trips where trip_type='friend_split' and created_by=bea and friend_id=alex::text;
  if exists(select from expenses where trip_id in(circle,pair)) or
    (select count(*) from trip_messages where trip_id=pair and message::jsonb->>'amount_paise'='10000')<>1
    then raise exception 'Ledger or reminder mismatch'; end if;
  update public.trips set name='QA renamed',updated_at=clock_timestamp() where id=child;
  if not exists(select from jsonb_array_elements(request_inbox()->'items') x where x->>'source'=child::text
    and x->>'name'='QA renamed' and x->>'amount'='10000' and x->>'bucket'='sent') then raise exception 'Sender'; end if;
  perform set_config('request.jwt.claim.sub',bea::text,true);
  if not exists(select from jsonb_array_elements(request_inbox()->'items') x where x->>'source'=child::text
    and x->>'name'='QA renamed' and x->>'amount'='10000' and x->>'bucket'='todo') then raise exception 'Recipient'; end if;
  perform set_config('request.jwt.claim.sub',cal::text,true);
  if exists(select from jsonb_array_elements(request_inbox()->'items') x where x->>'source'=child::text)
    then raise exception 'Excluded viewer'; end if;
  raise exception using errcode='ZQ001',message='Rollback QA fixtures';
exception when sqlstate 'ZQ001' then
  perform set_config('qa.request_link_test','pass',true);
end $$;
select current_setting('qa.request_link_test') as renamed_trip_link;
rollback;
