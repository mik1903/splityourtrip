// Uses local Postgres only. Models the Supabase Storage metadata and app roles.
const assert=require('node:assert/strict');
module.exports=async({db,rows,one,login,users,uids,trip,migration})=>{
 await db.exec(`reset role; create schema storage;
 create table storage.buckets(id text primary key,public boolean);
 insert into storage.buckets values ('attachments',true),('avatars',true);
 create table storage.objects(bucket_id text,name text,owner_id text,primary key(bucket_id,name));
 alter table storage.objects enable row level security;
 grant usage on schema storage to anon,authenticated;
 grant select,insert,update,delete on storage.objects to authenticated,anon;
 create policy "Public read for attachments" on storage.objects for select using (bucket_id='attachments');`);
 const legacy='expense_receipts/expense_'+trip+'_bill.jpg';
 await rows("insert into storage.objects values('attachments',$1,null)",legacy);
 const list=async i=>{
  await login(i);
  return one("select count(*)::int from storage.objects where bucket_id='attachments'");
 };
 assert.equal(await list(2),1);
 await db.exec('reset role');
 const sql=migration('20261225000000_private_media');
 await db.exec(sql);await db.exec(sql);
 assert.equal(await one('select count(*)::int from storage.buckets where public'),0);
 const paths=['chat/'+trip+'/photo.jpg','settlements/'+trip+'/proof.jpg','chat_docs/doc_'+trip+'_1.pdf',
   'chat_voice/voice_'+trip+'_2.m4a','chat_videos/video_'+trip+'_3.mp4'];
 const put=(bucket,name,i)=>rows('insert into storage.objects values($1,$2,$3)',bucket,name,uids[i]);
 await login(0);
 for(const path of paths)await put('attachments',path,0);
 await put('avatars','trip_covers/cover_'+trip+'_1.jpg',0);
 await put('avatars','user_avatars/avatar_'+uids[0]+'_1.jpg',0);
 await assert.rejects(put('attachments','chat/../'+trip+'/bad',0),{code:'42501'});
 for(const i of [0,1,2,3]){
   assert.equal(await list(i),i<2?6:0);
   assert.equal(await one("select count(*)::int from storage.objects where name like 'trip_covers/%'"),i<2?1:0);
   if(i>0){
     assert.equal((await rows('delete from storage.objects where name=$1 returning name',paths[0])).length,0);
     assert.equal((await rows('update storage.objects set name=name where name=$1 returning name',paths[0])).length,0);
     await assert.rejects(put('avatars','user_avatars/avatar_'+uids[0]+'_2.jpg',i),{code:'42501'});
   }
   if(i>=2)await assert.rejects(put('attachments','chat/'+trip+'/new.jpg',i),{code:'42501'});
 }
 await db.exec('reset role;begin');
 await rows('delete from trip_members where trip_id=$1 and profile_id=$2',trip,uids[1]);
 assert.equal(await list(1),0);
 await db.exec('rollback;reset role;set role anon');
 assert.equal(await one('select count(*)::int from storage.objects'),0);
 await db.exec('reset role');
 console.log('PASS private buckets, six attachment formats, legacy receipt, covers, avatar ownership, blocked writes, membership revocation and anonymous reads');
 return list;
};
