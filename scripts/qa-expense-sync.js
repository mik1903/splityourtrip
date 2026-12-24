// Simulator-only QA-18 entry. No real trip is edited and no contacts are invited.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {supabase as db} from '../src/lib/supabase';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {generateUUID, useTripStore, deletedExpenseIdsSet} from '../src/features/trips/useTripStore';
import {AppStorage} from '../src/lib/storage';

const file=FS.cacheDirectory+'qa18-v1.json';
const result={};
const save=()=>FS.writeAsStringAsync(file,JSON.stringify(result));
const state=useTripStore.getState;
async function run(){
  if((await FS.getInfoAsync(file)).exists)return;
  const {data}=await db.auth.getUser();
  const uid=data.user?.id;
  if(!uid||uid!==useAuthStore.getState().user?.id)throw Error('session');
  const t=generateUUID(), m=generateUUID(), e=generateUUID(), s=generateUUID();
  const cache='@splityourtrip_local_details_'+t;
  async function one(label,q){
    const {data,error}=await q;
    if(error||data?.length!==1)throw Error(label+' '+(error?.code||'count'));
    return data[0];
  }
  let created=false;
  try{
    result.temporary=t;await save();
    await one('trip',db.from('trips').insert({id:t,created_by:uid,name:'QA18 '+t.slice(0,8),trip_type:'friend_split',currency:'INR',status:'active',invite_code:t.slice(0,6).toUpperCase()}).select('id'));
    created=true;
    await one('member',db.from('trip_members').insert({id:m,trip_id:t,profile_id:uid,user_id:uid,display_name:'QA owner',role:'admin',status:'accepted',is_guest:false}).select('id'));
    await state().loadTripDetails(t,true);
    const read=async()=>JSON.parse(await AppStorage.getItem(cache));
    const write=value=>AppStorage.setItem(cache,JSON.stringify(value));
    const original=db.from;
    // Fail only this fixture's create. Settlement category suppresses chat and pushes.
    db.from=function(table){
      const q=original.call(this,table);
      if(table==='expenses'){
        const insert=q.insert.bind(q);
        q.insert=(v,...args)=>v.id===e ? Promise.resolve({error:{code:'offline'}}) : insert(v,...args);
      }
      return q;
    };
    try{
      await state().addExpense({tripId:t,expenseId:e,paidByMemberId:m,userId:uid,amountPaise:10001,
        description:'QA18 recovery',paymentMode:'cash',category:'settlement',splitType:'equal',participantMemberIds:[m]});
    }finally{db.from=original}
    const pending=await read();
    const bill=pending.expenses.find(x=>x.id===e);
    result.queued=bill?.syncState==='pending';
    if(!result.queued)throw Error('queue');
    const legacy={...bill,id:s,createToken:undefined,syncState:undefined};
    pending.expenses.push(legacy);
    await write(pending);
    await state().prefetchAllTripDetails([t]);
    const prefetched=await read();
    result.preserved=prefetched.expenses.some(x=>x.id===s&&x.syncState==='unverified') &&
      prefetched.expenses.some(x=>x.id===e&&x.syncState==='pending');
    await save();
    // Simulate the parent reaching the server while the split write fails.
    db.from=function(table){
      const q=original.call(this,table);
      if(table==='expense_splits'){
        const upsert=q.upsert.bind(q);
        q.upsert=(v,...args)=>v[0]?.expense_id===e ? Promise.resolve({error:{code:'offline'}}) : upsert(v,...args);
      }
      return q;
    };
    try{await state().loadTripDetails(t,true)}finally{db.from=original}
    const partial=await read();
    const remote=await one('parent',db.from('expenses').select('id,amount,merchant_name').eq('trip_id',t));
    result.parentOnly=remote.id===e && remote.amount===10001 && JSON.parse(remote.merchant_name).splits[0].amount===10001 &&
      partial.expenses.some(x=>x.id===e&&x.syncState==='allocations');
    await save();
    await state().loadTripDetails(t,true);
    result.recovered=state().expenses.some(x=>x.id===e&&x.syncState==='confirmed');
    // Replay the old cache as if the successful write response had been lost.
    await write(pending);
    await state().loadTripDetails(t,true);
    const parent=await one('one bill',db.from('expenses').select('id,amount').eq('trip_id',t));
    const share=await one('one share',db.from('expense_splits').select('id,member_id,amount').eq('expense_id',e));
    result.replay=parent.id===e && share.id===bill.splits[0].id && share.amount===parent.amount && share.member_id===m;
    result.legacyKept=state().expenses.some(x=>x.id===s&&x.syncState==='unverified');
    await AppStorage.removeItem(cache);
    await state().loadTripDetails(t,true);
    result.cold=state().expenses.length===1&&state().expenses[0].syncState==='confirmed'&&state().balances.some(x=>x.member_id===m&&x.total_share===10001&&x.net_balance===0);
  } catch(err){result.failure=err.message.slice(0,55)}
  finally{
    if(created){
      result.deleted=[];
      const {data:removed}=await db.from('expense_splits').delete().eq('expense_id',e).select('id');
      result.deleted.push(removed?.length);
      for(const [table,id] of [['expenses',e],['trip_members',m],['trips',t]]){
        const res=await db.from(table).delete().eq('id',id).select('id');
        result.deleted.push(res.error?.code||res.data?.length);
      }
      const res=await db.from('trips').select('id').eq('id',t);
      if(!res.error&&!res.data.length){delete result.temporary;await AppStorage.removeItem(cache)}
    }
    await save();
  }
  const trips=state().trips.filter(x=>x.id!==t);
  const local=[];
  for(const trip of trips){
    const raw=JSON.parse(await AppStorage.getItem('@splityourtrip_local_details_'+trip.id)||'{}');
    local.push(...(raw.expenses||[]));
  }
  const {data:remote,error}=await db.from('expenses').select('id,amount,trip_id,merchant_name').in('trip_id',trips.map(x=>x.id));
  if(error)throw Error('read');
  const {data:shares}=await db.from('expense_splits').select('expense_id,amount').in('expense_id',remote.map(x=>x.id));
  const missing=local.filter(x=>!remote.some(y=>x.id===y.id));
  const noShares=remote.filter(x=>!shares.some(y=>x.id===y.expense_id));
  result.audit={local:local.length,remote:remote.length,onlyLocal:missing.length,
    tombstones:missing.filter(x=>deletedExpenseIdsSet.has(x.id)).length,
    flagged:missing.filter(x=>x.syncState==='unverified').length,
    remoteOnly:remote.filter(x=>!local.some(y=>x.id===y.id)).length,
    mismatch:local.filter(x=>remote.some(y=>x.id===y.id&&x.amount!==y.amount)).length,
    noShares:noShares.length,flaggedShares:noShares.filter(x=>local.some(y=>x.id===y.id&&y.syncState==='missingSplits')).length};
  if(trips.length)await state().loadTripDetails(trips[0].id,true);
  router.replace('/all-expenses');
  await new Promise(r=>setTimeout(r,9000));
  result.done=true;await save();
}
setTimeout(()=>run().catch(()=>{result.exception=true;save()}),12000);
