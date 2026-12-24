// Run from the repository root using NODE_PATH pointing to a temporary install of @electric-sql/pglite@0.3.14.
const {PGlite}=require('@electric-sql/pglite'),fs=require('fs'),assert=require('node:assert/strict');
(async()=>{
const db=new PGlite();
const run=file=>db.exec(fs.readFileSync('supabase/migrations/'+file+'.sql','utf8'));
await db.exec("create table public.expenses(id serial primary key, trip_id uuid, merchant_name text, amount bigint default 10000)");
const inputs=['Merchant','{oops','{"is_paused":false,"status":"active"}','{"status":"disputed","disputed_by":"guest","disputed_at":"bad"}',JSON.stringify({is_paused:true,disputed_by:'ac682844-3fcd-4571-894f-5111365dd433',disputed_at:'2026-12-18T00:00:00Z',dispute_reason:'Test',disputed_amount_paise:7500}), '{"is_disputed":true}','{"is_paused":true}'];
for(const text of inputs) await db.query("insert into expenses(merchant_name) values ($1)",[text]);
await run('20261112000000_add_expense_dispute_pause');
await db.exec("update expenses set status='settled' where id=6; update expenses set is_paused=true,status='paused',dispute_reason='existing' where id=7");
for(let n=1;n<=2;n++){
await run('20261218000000_recover_legacy_expense_disputes');
const {rows}=await db.query('select * from expenses order by id');
assert.deepEqual(rows.map(r=>r.status),['active','active','active','disputed','paused','settled','paused']);
assert.equal(rows[3].disputed_by,null);assert.equal(rows[3].disputed_at,null);
assert.equal(rows[4].dispute_reason,'Test');assert.equal(rows[4].disputed_by,JSON.parse(inputs[4]).disputed_by);
assert.equal(rows[6].dispute_reason,'existing');assert.deepEqual(rows.map(r=>r.merchant_name),inputs);
assert(rows.every(r=>Number(r.amount)===10000));console.log('PASS migration',n);
}
await db.close();
})().catch(e=>{console.error(e.message);process.exitCode=1})
