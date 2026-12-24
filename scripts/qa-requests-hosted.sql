-- Smoke test for the saved QA Circle 22D group. No user data is returned.
do $$
declare person text; viewer_id uuid; circle uuid; snapshot jsonb; expected text;
begin
  select t.id into strict circle from public.trips t join auth.users u on u.id=t.created_by
   where u.email='syt.qa.22dec.alex@example.com' and t.name='QA Circle 22D';
  if has_function_privilege('anon','public.request_inbox(text,uuid)','EXECUTE')
    or not has_function_privilege('authenticated','public.request_inbox(text,uuid)','EXECUTE') then
    raise exception 'Unexpected grants';
  end if;
  foreach person in array array['alex','bea','cal'] loop
    select id into strict viewer_id from auth.users where email='syt.qa.22dec.'||person||'@example.com';
    perform set_config('request.jwt.claim.sub',viewer_id::text,true);
    snapshot:=public.request_inbox();
    expected:=case person when 'alex' then 'sent' else 'done' end;
    if snapshot->>'viewer' is distinct from viewer_id::text or
      not exists(select 1 from jsonb_array_elements(snapshot->'items') x
        where x->>'source'=circle::text and x->>'kind'='poll' and x->>'bucket'=expected
        and x->>'state'=case when person='cal' then 'no' else 'yes' end)
      or exists(select 1 from jsonb_array_elements(snapshot->'items') x where x->>'source'<>circle::text)
      then raise exception 'Unexpected request visibility for %',person; end if;
  end loop;
end $$;
