-- RPC-created trips and private settlement threads omit invite_code.
-- Leave existing values and any configured default untouched.
alter table public.trips add column if not exists invite_code text;
do $$
begin
  if exists(select 1 from information_schema.columns where table_schema='public'
    and table_name='trips' and column_name='invite_code' and column_default is null) then
    alter table public.trips alter column invite_code set default upper(left(gen_random_uuid()::text,8));
  end if;
end $$;
