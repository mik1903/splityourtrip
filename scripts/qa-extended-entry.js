// Opt-in simulator entry. Checks a disposable, owner-only ledger, never an existing trip.
import 'expo-router/entry';
import {router} from 'expo-router';
import {store} from 'expo-router/build/global-state/router-store';
import * as FS from 'expo-file-system';
import {supabase as db} from '../src/lib/supabase';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {generateUUID, useTripStore} from '../src/features/trips/useTripStore';
import {AppStorage} from '../src/lib/storage';
import {fetchAllTripsExpenses} from '../src/services/expenseAggregator';

const out={steps:[],routes:[]};
const save=()=>FS.writeAsStringAsync(FS.cacheDirectory+'syt83-extended.json',JSON.stringify(out));
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function step(label,query){
  const {data,error}=await query;
  out.steps.push([label,error?.code||data?.length||0]);
  await save();
  if(error)throw Error(label);
  return data;
}
async function fixture(uid){
  const t=generateUUID(), m=generateUUID(), e=generateUUID(), s=generateUUID();
  let created=false;
  try{
    const row={id:t,created_by:uid,name:'QA temporary '+t.slice(0,8),trip_type:'group',currency:'INR',status:'active',invite_code:t.slice(0,6).toUpperCase()};
    out.fixtureId=t;
    await save();
    const {error}=await db.from('trips').insert(row);
    if(error){out.insertError=error.code;return}
    created=true;
    await step('owner',db.from('trip_members').insert({id:m,trip_id:t,profile_id:uid,user_id:uid,display_name:'QA owner',role:'admin',status:'accepted',is_guest:false}).select('id'));
    await step('expense',db.from('expenses').insert({id:e,trip_id:t,paid_by:uid,created_by:uid,amount:101,description:'QA disposable',category:'Food',currency:'INR',payment_mode:'cash',split_type:'equal',expense_type:'manual'}).select('id'));
    await step('share',db.from('expense_splits').insert({id:s,expense_id:e,member_id:m,profile_id:uid,amount:101,share_amount:101,share_type:'equal'}).select('id'));
    await step('edit',db.from('expenses').update({amount:103}).eq('id',e).eq('trip_id',t).select('id'));
    await step('editShare',db.from('expense_splits').update({amount:103,share_amount:103}).eq('id',s).eq('expense_id',e).select('id'));
    const a=await step('read',db.from('expenses').select('amount').eq('id',e));
    const b=await step('readShare',db.from('expense_splits').select('amount').eq('id',s));
    out.reconciled=a[0]?.amount===103&&b[0]?.amount===103;
  } catch(err){out.failed=err.message?.slice(0,30)}
  finally{
    if(created){
      for(const [table,id] of [['expense_splits',s],['expenses',e],['trip_members',m],['trips',t]]){
        const res=await db.from(table).delete().eq('id',id).select('id');
        out.steps.push(['cleanup '+table,res.error?.code||res.data?.length||0]);
      }
      const res=await db.from('trips').select('id').eq('id',t);
      out.removed=!res.error&&!res.data.length;
      if(out.removed)delete out.fixtureId;
    }
    await save();
  }
}
async function run(){
  const prior=await FS.getInfoAsync(FS.cacheDirectory+'syt83-extended.json');
  if(prior.exists)return;
  await save();
  const {data,error}=await db.auth.getUser();
  if(error||!data.user||data.user.id!==useAuthStore.getState().user?.id){out.auth=false;return save()}
  const trips=useTripStore.getState().trips;
  const local=await fetchAllTripsExpenses(data.user.id,useAuthStore.getState().profile?.phone_number,'INR');
  const remote=await step('remote',db.from('expenses').select('id,trip_id,amount,merchant_name').in('trip_id',trips.map(t=>t.id)));
  const splits=await step('splits',db.from('expense_splits').select('id,expense_id,amount').in('expense_id',remote.map(e=>e.id)));
  const type=e=>trips.find(t=>t.id===e.trip_id)?.trip_type;
  const missing=remote.filter(e=>!splits.some(s=>s.expense_id===e.id));
  out.missing=missing.map(e=>{let embedded=[];try{embedded=JSON.parse(e.merchant_name).splits||[]}catch{}
    return [type(e),embedded.length,embedded.reduce((v,s)=>v+s.amount,0)===e.amount]});
  out.onlyLocal=local.filter(e=>!remote.some(r=>r.id===e.id)).map(e=>[type(e),e.splits.length,e.amount]);
  let friend;
  for(const t of trips.filter(t=>t.trip_type==='friend_split')){
    const raw=JSON.parse(await AppStorage.getItem('@splityourtrip_local_details_'+t.id)||'{}');
    if(raw.members?.some(m=>/^jainam\b/i.test(m.display_name))){
      friend=t.id;
      out.friend=raw.expenses.map(e=>[e.amount,e.is_paused||e.is_disputed||false,remote.some(r=>r.id===e.id),splits.filter(s=>s.expense_id===e.id).length]);
      break;
    }
  }
  await save();
  await fixture(data.user.id);
  for(const route of [friend&&'/trip/'+friend,friend&&'/chat/'+friend,friend&&'/chat/'+friend+'/settings','/join/QAONLY','/settings','/google-drive-backup','/privacy','/about','/shared-payment','/modal','/qa-invalid-route','/(auth)/login','/(tabs)']){
    if(!route)continue;
    try{router.replace(route);await wait(14500);out.routes.push(store.navigationRef.getCurrentRoute()?.name)}catch{out.routes.push('exception')}
    await save();
  }
  out.done=true;await save();
}
setTimeout(()=>run().catch(()=>{out.exception=true;save()}),15000);
