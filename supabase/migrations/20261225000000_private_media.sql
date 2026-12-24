-- Paths are capabilities only after server-side membership checks. Match one
-- canonical path, never a UUID appearing later in a user-controlled filename.
create or replace function public.media_access(bucket text, path text, writing boolean)
returns boolean language plpgsql stable security definer set search_path='' as $$
declare
 viewer uuid:=auth.uid();
 ident constant text:='([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})';
 ledger uuid;
 person uuid;
begin
 if viewer is null or path is null or writing is null or path ~ '(^|/)[.]{1,2}(/|$)|[?#%]' then return false; end if;
 if bucket='attachments' then
   ledger:=coalesce(
     substring(path from '^(?:chat|settlements)/'||ident||'/[^/]+$'),
     substring(path from '^(?:expense_receipts/expense_|chat_docs/doc_|chat_voice/voice_|chat_videos/video_)'||ident||'_[^/]+$')
   )::uuid;
 elsif bucket='avatars' then
   ledger:=substring(path from '^trip_covers/cover_'||ident||'_[^/]+$')::uuid;
   if ledger is null and path like 'trip\_covers/%' then
     -- Mutable trip URLs cannot establish ownership of unscoped legacy covers.
     return false;
   elsif ledger is null then
     person:=coalesce(substring(path from '^user_avatars/avatar_'||ident||'_[^/]+$'),
       substring(path from '^'||ident||'/[^/]+$'),
       substring(path from '^(?:avatar_)?'||ident||'[_.-][^/]+$'))::uuid;
     if person=viewer then return true; end if;
     return not writing and person is not null and exists(
       select 1 from public.trip_members m where m.status='accepted'
       and coalesce(m.profile_id,m.user_id)=person and coalesce(m.user_id,m.profile_id)=person
       and public.ledger_access(m.trip_id));
   end if;
 else return false;
 end if;
 return ledger is not null and public.ledger_access(ledger,writing and bucket='avatars');
end $$;
revoke all on function public.media_access(text,text,boolean) from public,anon;
grant execute on function public.media_access(text,text,boolean) to authenticated;

-- Keep unrelated buckets and their existing policies unchanged.
do $$
begin
 if not exists(select 1 from pg_class where oid='storage.objects'::regclass and relrowsecurity)
 then raise exception 'Storage RLS must be enabled';end if;
end $$;
drop policy if exists "Public read for attachments" on storage.objects;
drop policy if exists "Public read for avatars" on storage.objects;
drop policy if exists "Authenticated users can upload attachments" on storage.objects;
drop policy if exists "Authenticated users can upload avatars" on storage.objects;
drop policy if exists "Users can update own avatar" on storage.objects;
drop policy if exists media_read on storage.objects;
drop policy if exists media_insert on storage.objects;
drop policy if exists media_update on storage.objects;
drop policy if exists media_delete on storage.objects;
create policy media_read on storage.objects for select to authenticated
 using (bucket_id in ('attachments','avatars') and public.media_access(bucket_id,name,false));
create policy media_insert on storage.objects for insert to authenticated
 with check (bucket_id in ('attachments','avatars') and owner_id=auth.uid()::text and public.media_access(bucket_id,name,true));
create policy media_update on storage.objects for update to authenticated
 using (bucket_id in ('attachments','avatars') and owner_id=auth.uid()::text and public.media_access(bucket_id,name,true))
 with check (bucket_id in ('attachments','avatars') and owner_id=auth.uid()::text and public.media_access(bucket_id,name,true));
create policy media_delete on storage.objects for delete to authenticated
 using (bucket_id in ('attachments','avatars') and owner_id=auth.uid()::text and public.media_access(bucket_id,name,true));
update storage.buckets set public=false where id in ('attachments','avatars');
notify pgrst,'reload schema';
