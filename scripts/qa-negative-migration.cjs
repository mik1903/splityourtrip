// Run with NODE_PATH pointing at a temporary install of @electric-sql/pglite@0.3.14.
const { PGlite } = require('@electric-sql/pglite');
const assert = require('node:assert/strict');
const sql = require('node:fs').readFileSync('supabase/migrations/20261219000000_nonnegative_expense_splits.sql', 'utf8');

(async () => {
  const db = new PGlite();
  try {
    await db.exec(`CREATE TABLE expense_splits (amount bigint NOT NULL, share_amount bigint);
      INSERT INTO expense_splits VALUES (-1,-1);`);
    await db.exec(sql);
    await db.exec(sql);
    await db.exec('INSERT INTO expense_splits VALUES (0,0), (100,100), (25,NULL)');
    for (const values of ['(-1,101)', '(101,-1)', '(-1,NULL)', '(-1,-1)']) {
      await assert.rejects(db.exec('INSERT INTO expense_splits VALUES ' + values), {code:'23514'});
    }
    await assert.rejects(db.exec('UPDATE expense_splits SET amount=-1 WHERE amount=100'), {code:'23514'});
    await assert.rejects(db.exec('UPDATE expense_splits SET share_amount=-1 WHERE amount=0'), {code:'23514'});
    const { rows } = await db.query('SELECT amount, share_amount FROM expense_splits ORDER BY amount');
    assert.deepEqual(rows.map(r => [r.amount, r.share_amount]), [[-1,-1],[0,0],[25,null],[100,100]]);
    console.log('PASS repeated migration, valid controls, four rejected inserts, two rejected updates and untouched history');
    // Repeat the hosted test against the app tables and ledger permissions.
    const read = file => require('node:fs').readFileSync(file, 'utf8');
    const schema = read('supabase/migrations/20260929000000_init_schema.sql');
    const privacy = read('supabase/migrations/20261224000000_ledger_privacy.sql');
    const hosted = read('scripts/qa-negative-hosted.sql');
    await db.exec(`
      alter table expense_splits rename to historical_controls;
      create schema auth;
      create role authenticated;
      create role anon;
      create table auth.users(id uuid primary key default gen_random_uuid(), email text);
      create table profiles(id uuid primary key);
      create function auth.uid() returns uuid language sql as $$
        select current_setting('request.jwt.claim.sub')::uuid
      $$;
      ${schema.slice(schema.indexOf('CREATE TABLE IF NOT EXISTS public.trips ('),schema.indexOf('-- 6. TRIP MESSAGES'))}
      alter table expenses add column if not exists merchant_name text;
      alter table expense_splits add column if not exists share_type text;
      grant usage on schema auth,public to authenticated;
      grant select,insert,update on trips,trip_members,expenses,expense_splits to authenticated;
      ${privacy.split('-- Join by exact invite code')[0]}
      insert into auth.users(email) values ('syt.qa.22dec.alex@example.com'),('syt.qa.22dec.bea@example.com');
      insert into profiles select id from auth.users;
      insert into trips(name,created_by) select 'QA Circle 22D',id from auth.users where email like '%alex@%';
      insert into trip_members(trip_id,profile_id,user_id) select t.id,u.id,u.id from trips t cross join auth.users u;
      ${sql}
    `);
    const result = await db.exec(hosted);
    assert.equal(result.at(-1).rows[0].result, 'qa02_verified');
    assert.equal((await db.query('select * from expenses')).rows.length, 0);
    assert.equal((await db.query('select * from expense_splits')).rows.length, 0);
    console.log('PASS two authenticated members, checked both columns on insert/update and verified rollback');
  } finally {
    await db.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
