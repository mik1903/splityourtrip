-- Use the synthetic QA group only. No poll or vote survives this transaction.
begin;
do $$
declare a uuid; b uuid; g uuid;
begin
 select id into strict a from auth.users where email='syt.qa.22dec.alex@example.com';
 select id into strict b from auth.users where email='syt.qa.22dec.bea@example.com';
 select id into strict g from public.trips where name='QA Circle 22D' and created_by=a;
 perform set_config('qa.alex',a::text,true);
 perform set_config('qa.bea',b::text,true);
 perform set_config('qa.circle',g::text,true);
 if has_function_privilege('anon','public.group_poll_plan(uuid,text,text,uuid,boolean,uuid[],text[],boolean,integer[])','execute')
   then raise exception 'Anonymous access';end if;
end $$;
set local role authenticated;
do $$
declare g uuid:=current_setting('qa.circle')::uuid; item uuid; result jsonb; alex text; bea text;
begin
 perform set_config('request.jwt.claim.sub',current_setting('qa.alex'),true);
 result:=public.group_poll_plan(g,'post_choice','QA only',labels=>array['Bus','Train','Car'],multi=>true);
 alex:=result->>'me';
 select (c->>'id')::uuid into strict item from jsonb_array_elements(result->'choices') c where c->>'question'='QA only';
 perform public.group_poll_plan(g,'pick',poll=>item,selected=>array[0,2]);
 perform set_config('request.jwt.claim.sub',current_setting('qa.bea'),true);
 result:=public.group_poll_plan(g,'pick',poll=>item,selected=>array[1]);
 bea:=result->>'me';
 if alex=bea or not exists(select from jsonb_array_elements(result->'choices') c where c->>'id'=item::text
  and c->'votes'=jsonb_build_object(alex,array[0,2],bea,array[1])) then raise exception 'Vote mismatch';end if;
 result:=public.group_poll_plan(g,'ask','QA attendance');
 if not exists(select from jsonb_array_elements(result->'polls') c where c->>'question'='QA attendance')
 then raise exception 'Attendance not posted';end if;
end $$;
rollback;
