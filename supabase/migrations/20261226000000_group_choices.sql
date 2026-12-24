-- Regular polls are separate from attendance and never enter the Requests or trip roster queries.
create table if not exists public.group_choices (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.trips(id) on delete cascade,
  author uuid not null references public.trip_members(id) on delete cascade,
  question text not null check(length(question) between 1 and 160),
  options text[] not null check(cardinality(options) between 2 and 12),
  multiple boolean not null,
  created_at timestamptz not null default now()
);
create index if not exists group_choices_by_group on public.group_choices(group_id,created_at desc);
create table if not exists public.group_choice_votes (
  choice_id uuid references public.group_choices(id) on delete cascade,
  member_id uuid references public.trip_members(id) on delete cascade,
  picks integer[] not null,
  primary key(choice_id,member_id)
);
alter table public.group_choices enable row level security;
alter table public.group_choice_votes enable row level security;
revoke all on public.group_choices,public.group_choice_votes from public,anon,authenticated;

create or replace function public.group_poll_plan(g uuid, action text default 'list',
  title text default null, poll uuid default null, answer boolean default null,
  roster uuid[] default null, labels text[] default null, multi boolean default false,
  selected integer[] default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  base jsonb;
  viewer uuid;
  target public.group_choices;
  clean text[];
begin
  -- Reuse the group lock, active membership check and attendance rules.
  if action in ('post_choice','pick') then
    base:=public.group_plan(g,'list');
    viewer:=(base->>'me')::uuid;
    if not exists(select 1 from public.trips where id=g and status='active') then
      raise exception 'Group is inactive';
    end if;
    if action='post_choice' then
      clean:=array(select btrim(x) from unnest(labels) as x);
      if cardinality(clean) not between 2 and 12
        or exists(select from unnest(clean) x where x is null or length(x) not between 1 and 80)
        or cardinality(clean)<>(select count(distinct lower(x)) from unnest(clean) x)
        then raise exception 'Enter distinct poll options'; end if;
      insert into public.group_choices(group_id,author,question,options,multiple)
        values(g,viewer,btrim(title),clean,multi);
    else
      select * into strict target from public.group_choices where id=poll and group_id=g;
      if selected is null or (not target.multiple and cardinality(selected)>1)
        or cardinality(selected)<>(select count(distinct x) from unnest(selected) x)
        or exists(select from unnest(selected) x where x<0 or x>=cardinality(target.options))
        then raise exception 'Invalid answer'; end if;
      if cardinality(selected)=0 then
        delete from public.group_choice_votes where choice_id=poll and member_id=viewer;
      else
        insert into public.group_choice_votes values(poll,viewer,selected)
          on conflict(choice_id,member_id) do update set picks=excluded.picks;
      end if;
    end if;
  else
    base:=public.group_plan(g,action,title,poll,answer,roster);
    if action='create' then return base; end if;
  end if;
  return base || jsonb_build_object('choices',coalesce((
    select jsonb_agg(jsonb_build_object('id',p.id,'question',p.question,'options',p.options,
      'multiple',p.multiple,'votes',coalesce((
        select jsonb_object_agg(v.member_id,v.picks)
        from public.group_choice_votes v join public.trip_members m on m.id=v.member_id
        where v.choice_id=p.id and m.trip_id=g and m.status='accepted'),'{}'::jsonb))
      order by p.created_at desc) from public.group_choices p where p.group_id=g),'[]'::jsonb));
end $$;
revoke all on function public.group_poll_plan from public,anon;
grant execute on function public.group_poll_plan to authenticated;
notify pgrst,'reload schema';
