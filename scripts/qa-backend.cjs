// Node 20+, run from the project root with --env-file=.env. No session persistence.
const { createClient } = require('@supabase/supabase-js');
const { readFileSync } = require('node:fs');
const url = process.env.EXPO_PUBLIC_SUPABASE_URL;
if (url !== 'https://hpjizujbzvwkxvfsoqqd.supabase.co') throw Error('Unexpected project URL');
const db = createClient(url, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
});
async function read(table, fields, column, ids) {
  const all = [];
  for (let i = 0; i < ids.length; i += 50) {
    for (let start = 0; ; start += 250) {
      const {data,error} = await db.from(table).select(fields)
        .in(column,ids.slice(i,i+50)).order('id').range(start,start+249);
      if (error) throw Error(table+' '+error.code);
      all.push(...data);
      if (data.length < 250) break;
    }
  }
  console.log(table,all.length);
  return all;
}
async function main(){
  if (process.stdin.isTTY) throw Error('Pipe two lines from a hidden input prompt');
  const [email,password] = readFileSync(0,'utf8').split(/\r?\n/);
  const {data,error} = await db.auth.signInWithPassword({email,password});
  if(error) throw Error('Login '+(error.code || error.status));
  console.log('Authenticated');
  const id = data.user.id;
  await read('profiles','id','id',[id]);
  const mine = await read('trip_members','id,trip_id','profile_id',[id]);
  const ids = [...new Set(mine.map(m=>m.trip_id))];
  console.log('Unique linked trips',ids.length);
  await read('trips','id','id',ids);
  const members = await read('trip_members','id,trip_id,profile_id,display_name','trip_id',ids);
  const known = (trip,ref)=>!!ref && members.some(m=>m.trip_id===trip && (m.id===ref || m.profile_id===ref));
  const jainam = members.filter(m=>/^jainam\b/i.test(m.display_name||''));
  console.log('Jainam memberships',jainam.length);
  const expenses = await read('expenses','id,trip_id,paid_by,amount','trip_id',ids);
  const splits = await read('expense_splits','*','expense_id',expenses.map(e=>e.id));
  const issues={missingSplits:0,totalMismatch:0,unknownPayer:0,unknownParticipant:0,invalidAmount:0};
  for(const e of expenses){
    const rows=splits.filter(s=>s.expense_id===e.id);
    if(!rows.length) issues.missingSplits++;
    else if(rows.reduce((sum,s)=>sum+(s.amount??s.share_amount),0)!==e.amount) issues.totalMismatch++;
    if(!known(e.trip_id,e.paid_by)) issues.unknownPayer++;
    if(rows.some(s=>!known(e.trip_id,s.member_id)&&!known(e.trip_id,s.profile_id))) issues.unknownParticipant++;
    if([e.amount,...rows.map(s=>s.amount??s.share_amount)].some(n=>!Number.isSafeInteger(n)||n<0)) issues.invalidAmount++;
  }
  console.log(issues);
  const payments=await read('settlement_payments','id,trip_id,from_member,to_member,amount','trip_id',ids);
  console.log('Invalid payment links or amounts',payments.filter(p=>!known(p.trip_id,p.from_member)||!known(p.trip_id,p.to_member)||p.from_member===p.to_member||!Number.isSafeInteger(p.amount)||p.amount<=0).length);
}
main().catch(e=>{console.error(e.message);process.exitCode=1});
