// Isolated Postgres backend for the simulator. No production connections.
const {PGlite}=require('@electric-sql/pglite');
const assert=require('node:assert/strict');
const {randomUUID:id}=require('node:crypto');
const fs=require('node:fs');
const migration=name=>fs.readFileSync('supabase/migrations/'+name+'.sql','utf8');
(async()=>{
 const db=new PGlite();
 const rows=async(q,...args)=>(await db.query(q,args)).rows;
 const one=async(...args)=>Object.values((await rows(...args))[0])[0];
 const users=['Alex','Bea','Cal','Dee'],uids=users.map(()=>id());
 const login=async i=>{await db.exec('reset role');await one("select set_config('qa.uid',$1,false)",uids[i]);await db.exec('set role authenticated')};
 const schema=migration('20260929000000_init_schema');
 await db.exec(`create schema auth;create role authenticated;create role anon;
 create table auth.users(id uuid primary key,phone text,phone_confirmed_at timestamptz);
 create table profiles(id uuid primary key);
 create function auth.uid() returns uuid language sql as $$ select current_setting('qa.uid')::uuid $$;
 ${schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS public.trips ('),schema.indexOf('-- 10. SECURITY DEFINER'))}
 alter table expenses add column if not exists merchant_name text;
 alter table trips add column if not exists invite_code text;
 alter table trips alter column invite_code set not null;
 grant usage on schema public to authenticated;`);
 const sql=migration('20261223000000_request_inbox')+migration('20261223010000_request_links');
 await db.exec(migration('20261221000000_groups')+migration('20261222000000_group_invite_default')+sql);
 await db.exec(sql);
 await rows('insert into auth.users select unnest($1::uuid[])',uids);
 await rows('insert into profiles select id from auth.users');
 const makeGroup=async(name,invite=false)=>{
  const g=await one("insert into trips(name,created_by) values($1,$2) returning id",name,uids[0]);
  for(const i of [0,1,2])await rows('insert into trip_members(trip_id,profile_id,user_id,display_name,status,role) values($1,$2,$2,$3,$4,$5)',g,uids[i],users[i],invite&&i===1?'invited':'accepted',i?'member':'admin');
  return g;
 };
 const group=await makeGroup('Weekend crew'),other=await makeGroup('Sunday hikers',true);
 const members=await rows('select * from trip_members where trip_id=$1 order by display_name',group);
 const plan=(action,title=null,poll=null,answer=null,roster=null)=>one('select group_plan($1,$2,$3,$4,$5,$6)',group,action,title,poll,answer,roster);
 const invite=await one("select id from trip_members where status='invited'");
 await login(0);
 const trip=(await plan('create','Goa weekend',null,null,members.slice(0,2).map(m=>m.id))).trip;
 const poll=(await plan('ask','Coming to Manali?')).polls[0].id;
 await plan('vote',null,poll,true);
 await db.exec('reset role');
 const [a,b]=await rows('select * from trip_members where trip_id=$1 order by display_name',trip);
 const bill=await one("insert into expenses(trip_id,paid_by,description,amount) values($1,$2,'Dinner',20000) returning id",trip,uids[0]);
 for(const m of [a,b])await rows('insert into expense_splits(expense_id,member_id,amount) values($1,$2,10000)',bill,m.id);
 await login(0);
 assert.equal(await one('select close_group_trip($1,$2)',trip,JSON.stringify({[a.id]:10000,[b.id]:-10000})),1);
 const rpc=async(i,action='list',item=null)=>{await login(i);return one('select request_inbox($1,$2)',action,item)};
 const items=async(...args)=>(await rpc(...args)).items;
 const incoming=await items(1);
 assert.deepEqual(incoming.map(x=>x.kind).sort(),['invite','poll','settlement']);
 assert(incoming.every(x=>x.bucket==='todo'));
 const payment=incoming.find(x=>x.kind==='settlement');
 assert.equal(payment.amount,10000);assert.equal(payment.source,trip);
 assert.deepEqual((await items(2)).map(x=>x.kind),['poll']);
 assert.deepEqual(await items(3),[]);
 assert((await items(0)).every(x=>x.bucket==='sent'));
 assert.equal((await items(0)).length,2);
 console.log('PASS four viewers, membership, original trip, 10000 paise and Sent');
 await db.exec('reset role;begin');
 await assert.rejects(rpc(3,'accept',invite));await db.exec('rollback');
 await db.exec('reset role;begin');
 assert.equal((await items(1,'accept',invite)).find(x=>x.id===invite).state,'accepted');
 await assert.rejects(rpc(1,'decline',invite));await db.exec('rollback');
 await db.exec('reset role;begin');
 await rows("update trips set name='Goa renamed',updated_at=now() where id=$1",trip);
 assert.equal((await items(1)).find(x=>x.id===payment.id).name,'Goa renamed');
 assert.equal((await items(1,'decline',invite)).find(x=>x.id===invite).state,'declined');
 assert.equal((await items(1,'file',payment.id)).find(x=>x.id===payment.id).state,'filed');
 assert.equal((await items(0)).find(x=>x.id===payment.id).bucket,'sent');
 assert.equal((await items(1,'restore',payment.id)).find(x=>x.id===payment.id).bucket,'todo');
 await plan('vote',null,poll,false);
 assert.equal((await items(1)).find(x=>x.id===poll).bucket,'done');
 assert.equal((await items(0)).find(x=>x.id===poll).votes,2);
 await db.exec('reset role');
 const msg=async payload=>rows("insert into trip_messages(trip_id,sender_id,sender_name,message) values($1,$2,'Alex',$3)",group,uids[0],JSON.stringify(payload));
 await msg({type:'payment_request',amountPaise:3500,requesterId:uids[0],targetId:uids[1]});
 await msg({type:'payment_request',amountPaise:3500,requesterId:uids[2],targetId:uids[1]});
 await msg({type:'payment_claim',amountPaise:3500,payerId:uids[0],receiverId:uids[1],status:'accepted'});
 assert.equal((await items(1)).filter(x=>x.kind==='payment').length,1);
 assert.equal((await items(1)).find(x=>x.kind==='claim').bucket,'done');
 assert.equal((await items(2)).length,1);
 await db.exec('reset role');
 for(const amount of [2500,7500]){
   const e=await one("insert into expenses(trip_id,paid_by,description,amount,category,merchant_name) values($1,$2,'Payment',$3,'settlement',$4) returning id",trip,uids[0],amount,JSON.stringify({payer_id:b.id}));
   await rows('insert into expense_splits(expense_id,member_id,amount) values($1,$2,$3)',e,a.id,amount);
   const row=(await items(1)).find(x=>x.id===payment.id);
   if(amount===2500)assert.equal(row.amount,7500);else assert.equal(row.bucket,'done');
   await db.exec('reset role');
 }
 await db.exec(`update trips set description='{"is_blocked":true}' where trip_type='friend_split'`);
 assert.deepEqual(await items(1),[]);
 await db.exec('rollback;reset role;set role anon');
 await assert.rejects(one('select request_inbox()'));
 await db.exec('reset role');
 console.log('PASS invitation authorization and replay, voting, archive isolation, claims, malformed identity, partial/full payments, blocks, anonymous denial');
 const dm=await one("select id from trips where trip_type='friend_split'");
 const visibility=async i=>{
   await login(i);
   return (await rows(`select
     (select count(*)::int from expenses where trip_id=$1) bills,
     (select count(*)::int from expense_splits where expense_id=$2) shares,
     (select count(*)::int from trip_messages where trip_id=$3) messages,
     (select count(*)::int from trip_members where trip_id=$1) roster`,trip,bill,dm))[0];
 };
 await db.exec('grant usage on schema auth to authenticated;grant all on all tables in schema public to authenticated,anon;');
 // Reapply protected RPC-only grants after simulating Supabase's default table grants.
 await db.exec("revoke all on group_polls,group_votes,request_decisions from authenticated,anon");
 assert.equal((await visibility(2)).bills,1);
 await db.exec('reset role');
 const privacy=migration('20261220000000_verified_guest_claims')+migration('20261224000000_ledger_privacy');
 await db.exec(privacy);await db.exec(privacy);
 for(const i of [0,1,2,3]){
   const actual=await visibility(i);
   assert.deepEqual(actual,i<2?{bills:1,shares:2,messages:1,roster:2}:{bills:0,shares:0,messages:0,roster:0});
   assert.equal(await one('select count(*)::int from trips where id=$1',group),i===3?0:1);
   if(i>=2){
     assert.equal((await rows("update expenses set description='Denied' where id=$1 returning id",bill)).length,0);
     assert.equal((await rows('delete from trip_messages where trip_id=$1 returning id',dm)).length,0);
     await assert.rejects(rows('insert into trip_members(trip_id,profile_id) values($1,$2)',trip,uids[i]),{code:'42501'});
     await assert.rejects(rows("insert into trip_messages(trip_id,sender_id,sender_name,message) values($1,$2,'Test','Denied')",dm,uids[i]),{code:'42501'});
   }
 }
 await login(1);
 assert.equal(await one('select count(*)::int from trips where id=$1',other),0);
 assert.equal((await items(1)).filter(x=>x.kind==='invite').length,1);
 await db.exec('reset role;begin');
 await rpc(1,'accept',invite);
 assert.equal(await one('select count(*)::int from trips where id=$1',other),1);
 await db.exec('reset role');
 const code=await one('select invite_code from trips where id=$1',group);
 const privateCode=await one('select invite_code from trips where id=$1',dm);
 await login(3);
 for(let n=0;n<2;n++)assert.equal(await one('select trip_id from join_trip_by_code($1)',code),group);
 assert.equal(await one('select count(*)::int from trip_members where trip_id=$1 and profile_id=$2',group,uids[3]),1);
 await assert.rejects(one('select trip_id from join_trip_by_code($1)',privateCode));
 await db.exec('rollback;reset role;set role anon');
 await assert.rejects(rows('select id from expenses'),{code:'42501'});
 await db.exec('reset role');
 console.log('PASS direct table isolation, blocked writes, invitations, code join and anonymous denial');
 const media=await require('./qa-media.cjs')({db,rows,one,login,users,uids,trip,migration});
 if(!process.argv.includes('--serve'))return db.close();
 let queue=Promise.resolve();
 require('node:http').createServer((req,res)=>{
   const send=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data))};
   queue=queue.then(async()=>{
    const url=new URL(req.url,'http://localhost');
    const i=users.indexOf(url.searchParams.get('user')),action=url.searchParams.get('action'),item=url.searchParams.get('id')||null;
    if(i<0||req.method!=='POST')throw Error('Invalid simulator request');
    if(action==='yes'||action==='no'){
      if(item!==poll)throw Error('Invalid poll');
      await login(i);await plan('vote',null,poll,action==='yes');
    }
    const data=await rpc(i,['yes','no'].includes(action)?'list':action,item);
    console.log(users[i],action,data.items.map(x=>x.kind+'-'+x.state).join(','));
    send({...data,viewer:users[i],files:await media(i),visibility:await visibility(i)});
   }).catch(e=>{console.error(e.message);res.statusCode=400;send({error:true})});
 }).listen(18747,'127.0.0.1',()=>console.log('Simulator backend ready'));
})().catch(e=>{console.error(e.message,e.where,e.stack?.slice(0,400));process.exitCode=1});
