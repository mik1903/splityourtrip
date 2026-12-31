-- Payments linked to a request, and pending payment_settlement cards from 1.0.89.
-- Run on a local database with every migration applied. Synthetic identities, all writes roll back.
begin;
create function pg_temp.inbox(viewer uuid, item uuid) returns text language plpgsql as $$
declare row_text text;
begin
  perform set_config('request.jwt.claim.sub',viewer::text,true), set_config('qa.uid',viewer::text,true);
  select concat_ws(' ',x->>'kind',x->>'amount',x->>'state',x->>'bucket') into row_text
    from jsonb_array_elements(public.request_inbox()->'items') x where x->>'id'=item::text;
  return coalesce(row_text,'absent');
end $$;
create function pg_temp.expect(label text, actual text, wanted text) returns void language plpgsql as $$
begin
  if actual is distinct from wanted then raise exception '%: expected "%", got "%"',label,wanted,actual; end if;
  raise notice 'PASS %',label;
end $$;
do $$
declare
  asha uuid:=gen_random_uuid(); ravi uuid:=gen_random_uuid(); cal uuid:=gen_random_uuid();
  g uuid:=gen_random_uuid(); ma uuid:=gen_random_uuid(); mr uuid:=gen_random_uuid(); mc uuid:=gen_random_uuid();
  req uuid; first uuid; rest uuid; forged uuid; msg uuid; bill uuid; card jsonb;
begin
  insert into auth.users(id) values(asha),(ravi),(cal);
  insert into public.profiles(id) values(asha),(ravi),(cal) on conflict do nothing;
  insert into public.trips(id,name,created_by,trip_type,invite_code) values(g,'QA requests',asha,'group','QA'||left(g::text,6));
  insert into public.trip_members(id,trip_id,profile_id,user_id,display_name,status,role) values
    (ma,g,asha,asha,'Asha','accepted','admin'),(mr,g,ravi,ravi,'Ravi','accepted','member'),(mc,g,cal,cal,'Cal','accepted','member');
  create function pg_temp.settle(g uuid,requester uuid,requester_member uuid,sender uuid,payer uuid,amt int,req uuid,typ text)
  returns uuid language plpgsql as $f$
  declare bill uuid:=gen_random_uuid();
  begin
    -- The app stores the accepting account in paid_by and the real payer in merchant_name.
    insert into public.expenses(id,trip_id,paid_by,created_by,description,amount,category,merchant_name)
      values(bill,g,requester,requester,'Settlement',amt,'settlement',jsonb_build_object('payer_id',payer)::text);
    insert into public.expense_splits(expense_id,member_id,amount) values(bill,requester_member,amt);
    insert into public.trip_messages(trip_id,sender_id,sender_name,message) values(g,sender,'QA',jsonb_strip_nulls(
      jsonb_build_object('type',typ,'status','accepted','amountPaise',amt,'requestId',req,'expenseId',bill,
        'payerId',payer,'receiverId',requester))::text);
    return bill;
  end $f$;

  insert into public.trip_messages(trip_id,sender_id,sender_name,message) values(g,asha,'Asha',jsonb_build_object(
    'type','payment_request','amountPaise',30000,'requesterId',asha,'targetId',ravi,'status','requested')::text) returning id into req;
  perform pg_temp.expect('new request is due',pg_temp.inbox(ravi,req),'payment 30000 pending todo');

  perform pg_temp.settle(g,asha,ma,ravi,mr,30000,null,'payment_claim');
  perform pg_temp.expect('an unlinked payment is not guessed by amount',pg_temp.inbox(ravi,req),'payment 30000 pending todo');
  forged:=pg_temp.settle(g,asha,ma,cal,mc,30000,req,'payment_claim');
  perform pg_temp.expect('another member cannot pay it',pg_temp.inbox(ravi,req),'payment 30000 pending todo');

  insert into public.trip_messages(trip_id,sender_id,sender_name,message) values(g,ravi,'Ravi',jsonb_build_object(
    'type','payment_claim','status','pending','amountPaise',30000,'requestId',req,'payerId',ravi,'receiverId',asha)::text) returning id into msg;
  perform pg_temp.expect('an undecided claim leaves it due',pg_temp.inbox(ravi,req),'payment 30000 pending todo');
  update public.trip_messages set message=(message::jsonb||jsonb_build_object('status','accepted','expenseId',gen_random_uuid()))::text where id=msg;
  perform pg_temp.expect('accepted without a ledger row leaves it due',pg_temp.inbox(ravi,req),'payment 30000 pending todo');

  first:=pg_temp.settle(g,asha,ma,ravi,mr,10000,req,'payment_claim');
  perform pg_temp.expect('part payment, payer',pg_temp.inbox(ravi,req),'payment 20000 pending todo');
  perform pg_temp.expect('part payment, requester',pg_temp.inbox(asha,req),'payment 20000 pending sent');
  insert into public.trip_messages(trip_id,sender_id,sender_name,message)
    select trip_id,sender_id,sender_name,message from public.trip_messages where message like '%'||first||'%';
  perform pg_temp.expect('a duplicate card counts once',pg_temp.inbox(ravi,req),'payment 20000 pending todo');
  rest:=pg_temp.settle(g,asha,ma,ravi,mr,20000,req,'payment_settlement');
  perform pg_temp.expect('paid in full, payer',pg_temp.inbox(ravi,req),'payment 30000 settled done');
  perform pg_temp.expect('paid in full, requester',pg_temp.inbox(asha,req),'payment 30000 settled done');
  perform pg_temp.expect('not shown to others',pg_temp.inbox(cal,req),'absent');

  update public.expenses set merchant_name=(merchant_name::jsonb||'{"is_disputed":true}')::text where id=first;
  perform pg_temp.expect('a disputed payment reopens its part',pg_temp.inbox(ravi,req),'payment 10000 pending todo');
  update public.expenses set merchant_name=(merchant_name::jsonb||'{"is_disputed":false}')::text where id=first;
  delete from public.expenses where id=rest;
  perform pg_temp.expect('a deleted settlement reopens its part',pg_temp.inbox(asha,req),'payment 20000 pending sent');

  -- Exact shape sent by the 1.0.89 chat and Settle Up sheets.
  card:=jsonb_build_object('type','payment_settlement','claimId','claim_1','status','pending','amountPaise',30000,
    'payerId',ravi,'payerMemberId',mr,'receiverId',asha,'receiverMemberId',ma,'tripId',g);
  insert into public.trip_messages(trip_id,sender_id,sender_name,message) values(g,ravi,'Ravi',card::text) returning id into msg;
  perform pg_temp.expect('older pending card, recipient',pg_temp.inbox(asha,msg),'claim 30000 pending todo');
  perform pg_temp.expect('older pending card, payer',pg_temp.inbox(ravi,msg),'claim 30000 pending sent');
  perform pg_temp.expect('older pending card, others',pg_temp.inbox(cal,msg),'absent');
  update public.trip_messages set message=(card||'{"status":"accepted"}')::text where id=msg;
  perform pg_temp.expect('older card after acceptance',pg_temp.inbox(asha,msg),'claim 30000 accepted done');
  insert into public.trip_messages(trip_id,sender_id,sender_name,message) values(g,ravi,'Ravi',(card-'claimId'
    ||jsonb_build_object('status','accepted','expenseId',first))::text) returning id into msg;
  perform pg_temp.expect('a direct settlement needs no decision',pg_temp.inbox(asha,msg),'absent');
  insert into public.trip_messages(trip_id,sender_id,sender_name,message) values(g,ravi,'Ravi',(card-'claimId')::text) returning id into msg;
  perform pg_temp.expect('a pending card without a claim ID is skipped',pg_temp.inbox(asha,msg),'absent');
  insert into public.trip_messages(trip_id,sender_id,sender_name,message) values(g,ravi,'Ravi',
    (card||jsonb_build_object('tripId',gen_random_uuid()))::text) returning id into msg;
  perform pg_temp.expect('a copy from another ledger is skipped',pg_temp.inbox(asha,msg),'absent');
end $$;
rollback;
