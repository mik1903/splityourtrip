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
  perform set_config('qa.alex',alex::text,true);
  perform set_config('qa.bea',bea::text,true);
  perform set_config('qa.cal',cal::text,true);
  perform set_config('qa.trip',child::text,true);
  perform set_config('qa.parent',circle::text,true);
  perform set_config('qa.bill',bill::text,true);
  perform set_config('qa.dm',pair::text,true);
end $$;

set local role authenticated;
do $$
declare person text; bills int; msgs int; shares int; people int; target uuid:=current_setting('qa.trip')::uuid;
begin
  foreach person in array array['alex','bea','cal'] loop
    perform set_config('request.jwt.claim.sub',current_setting('qa.'||person),true);
    if auth.uid()::text is distinct from current_setting('qa.'||person) then raise exception 'Wrong identity'; end if;
    select count(*) into bills from expenses where trip_id=current_setting('qa.trip')::uuid;
    select count(*) into msgs from trip_messages where trip_id=current_setting('qa.dm')::uuid;
    select count(*) into shares from expense_splits where expense_id=current_setting('qa.bill')::uuid;
    select count(*) into people from trip_members where trip_id=target;
    if not exists(select from trips where id=current_setting('qa.parent')::uuid) then raise exception 'Lost group';end if;
    if public.media_access('attachments','expense_receipts/expense_'||target::text||'_qa.jpg',false) is distinct from (person<>'cal')
      or public.media_access('attachments','chat/'||target::text||'/qa.png',true) is distinct from (person<>'cal')
      or public.media_access('avatars','trip_covers/cover_'||target::text||'_qa.jpg',false) is distinct from (person<>'cal')
      or public.media_access('avatars','user_avatars/avatar_'||current_setting('qa.alex')||'_qa.jpg',true) is distinct from (person='alex')
      or public.media_access('attachments','chat/../'||target::text||'/test.jpg',false)
      or public.media_access('avatars','trip_covers/unknown.jpg',false)
      then raise exception 'Storage test failed %',person;end if;
    if person='cal' then
      if bills+msgs+shares+people<>0 or exists(select from trips where id in(target,current_setting('qa.dm')::uuid))
        then raise exception 'Excluded user has access';end if;
      update expenses set description=description where trip_id=target;
      if found then raise exception 'Unexpected write';end if;
      begin
        insert into trip_members(trip_id,profile_id,user_id,display_name,status,role,is_guest)
        values(target,auth.uid(),auth.uid(),'Cal','accepted','member',false);
        raise exception 'Unexpected self-enrollment';
      exception when insufficient_privilege then null;end;
      begin
        insert into trip_messages(trip_id,sender_id,sender_name,message)
        values(current_setting('qa.dm')::uuid,auth.uid(),'Cal','QA only');
        raise exception 'Unexpected DM insert';
      exception when insufficient_privilege then null;end;
    else
      if bills<>1 or msgs<>1 or shares<>2 or people<>2 then raise exception 'Participant access regression';end if;
      update expenses set description=description where trip_id=target;
      if not found then raise exception 'Member edit blocked';end if;
    end if;
    perform set_config('qa.result_'||person,concat(bills,'/',msgs),true);
  end loop;
end $$;
select person, expected, observed, expected=observed as passed
from (values ('alex','1/1'),('bea','1/1'),('cal','0/0')) as checks(person,expected)
cross join lateral (select current_setting('qa.result_'||person) as observed) as results;
rollback;
