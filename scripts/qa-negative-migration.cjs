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
  } finally {
    await db.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
