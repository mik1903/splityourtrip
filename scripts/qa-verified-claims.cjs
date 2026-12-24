// NODE_PATH must include @electric-sql/pglite. No network or production connection.
const { PGlite } = require('@electric-sql/pglite');
const assert = require('node:assert/strict');
const sql = require('fs').readFileSync('supabase/migrations/20261220000000_verified_guest_claims.sql','utf8');
(async()=>{
 const db=new PGlite();
 const viewer='11111111-1111-4111-8111-111111111111';
 const other='22222222-2222-4222-8222-222222222222';
 try {
 await db.exec(`CREATE SCHEMA auth; CREATE ROLE authenticated; CREATE ROLE anon;
 CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$SELECT '${viewer}'::uuid$$;
 CREATE TABLE auth.users (id uuid, phone text, phone_confirmed_at timestamptz);
 INSERT INTO auth.users VALUES ('${viewer}','+910000000001',NULL);
 CREATE TABLE trip_members(id uuid DEFAULT gen_random_uuid(), trip_id int, phone_number text DEFAULT '00000 00001',
   profile_id uuid, user_id uuid, status text DEFAULT 'accepted', role text DEFAULT 'member', is_guest boolean DEFAULT true);
 CREATE TABLE expense_splits(member_id uuid,profile_id uuid);
 INSERT INTO trip_members(trip_id) VALUES (1),(2),(3),(4),(4),(5),(6),(7),(8);
 UPDATE trip_members SET profile_id='${other}' WHERE trip_id=2;
 UPDATE trip_members SET user_id='${other}' WHERE trip_id=3;
 UPDATE trip_members SET status='declined' WHERE trip_id=5;
 UPDATE trip_members SET phone_number='+440000000001' WHERE trip_id=6;
 INSERT INTO trip_members(trip_id,profile_id) VALUES(7,'${viewer}');
 INSERT INTO expense_splits SELECT id, CASE WHEN trip_id=8 THEN '${other}'::uuid END FROM trip_members;`);
 await db.exec(sql);await db.exec(sql);
 const claims=async (fn='claim_verified_guest_splits()')=>(await db.query('SELECT '+fn+' AS result')).rows[0].result.claimed_members;
 assert.equal(await claims(),0);
 await db.exec('UPDATE auth.users SET phone_confirmed_at=now()');
 assert.equal(await claims(`claim_unlinked_splits('${other}', '0000000001')`),0);
 assert.equal(await claims(),1);
 assert.equal(await claims(),0);
 assert.deepEqual((await db.query(`SELECT trip_id FROM trip_members WHERE user_id='${viewer}'`)).rows,[{trip_id:1}]);
 assert.equal((await db.query(`SELECT * FROM expense_splits WHERE profile_id='${viewer}'`)).rows.length,1);
 assert.equal((await db.query("SELECT has_function_privilege('anon','claim_verified_guest_splits()','EXECUTE') AS allowed")).rows[0].allowed,false);
 console.log('PASS migration twice, verified owner, unverified phone, conflicting links, ambiguous guests, decline, country code, existing member, split conflict, repeat and anonymous permissions');
 }finally{await db.close()}
})().catch(e=>{console.error(e.message);process.exitCode=1});
