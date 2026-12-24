// Simulator-only QA-17 entry. No real trip is edited and no contacts are invited.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {supabase as db} from '../src/lib/supabase';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {generateUUID, useTripStore, findMyMember} from '../src/features/trips/useTripStore';
import {AppStorage} from '../src/lib/storage';

const file=FS.cacheDirectory+'qa17-v1.json';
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
    await one('trip',db.from('trips').insert({id:t,created_by:uid,name:'QA17 '+t.slice(0,8),trip_type:'group',currency:'INR',status:'active',invite_code:t.slice(0,6).toUpperCase()}).select('id'));
    created=true;
    await one('member',db.from('trip_members').insert({id:m,trip_id:t,profile_id:uid,user_id:uid,display_name:'QA owner',role:'admin',status:'accepted',is_guest:false}).select('id'));
    await one('expense',db.from('expenses').insert({id:e,trip_id:t,paid_by:uid,created_by:uid,amount:10000,description:'Dispute regression',category:'Food',currency:'INR',payment_mode:'cash',split_type:'equal',expense_type:'manual'}).select('id'));
    await one('split',db.from('expense_splits').insert({id:s,expense_id:e,member_id:m,profile_id:uid,amount:10000,share_amount:10000,share_type:'equal'}).select('id'));
    const schema = await db.from('expenses').select('is_paused').eq('id',e);
    result.column = schema.error?.code || 'available';
    await state().loadTripDetails(t,true);
    const originalSend=state().sendMessage;
    // Disable only fixture chat notifications during this QA run.
    useTripStore.setState({sendMessage:async (...args)=>args[0]===t ? true : originalSend(...args)});
    try {
      for (const stage of ['paused','resolved']) {
        const paused=stage==='paused';
        const stale=await AppStorage.getItem(cache);
        const previous=JSON.parse(stale).expenses.find(x=>x.id===e);
        if(!previous || previous.is_paused===paused)throw Error('missing opposite state');
        const ok=paused
          ? await state().disputeExpense({tripId:t,expenseId:e,reporterId:uid,reporterName:'QA owner',reason:'QA test',disputedAmountPaise:7500,disputedDate:'2026-12-18'})
          : await state().resolveExpenseDispute({tripId:t,expenseId:e,resolverName:'QA owner'});
        const row=await one('read',db.from('expenses').select('*').eq('id',e));
        const matches=x=>x?.is_paused===paused && x.is_disputed===paused &&
          x.status===(paused?'paused':'active') && x.dispute_reason===(paused?'QA test':null) &&
          x.disputed_by===(paused?uid:null) && x.disputed_by_name===(paused?'QA owner':null) &&
          (!!x.disputed_at)===paused && x.disputed_amount_paise===(paused?7500:null) &&
          x.disputed_date===(paused?'2026-12-18':null);
        const check=result[stage]={ok,server:matches(JSON.parse(row.merchant_name || '{}'))};
        await save();
        await AppStorage.setItem(cache,stale);
        await state().prefetchAllTripDetails([t]);
        check.prefetch=matches(JSON.parse(await AppStorage.getItem(cache)).expenses.find(x=>x.id===e));
        for (const mode of ['stale','cold']) {
          if(mode==='cold')await AppStorage.removeItem(cache);
          else await AppStorage.setItem(cache,stale);
          await state().loadTripDetails(t,true);
          const b=state().balances.find(x=>x.member_id===m);
          const amount=paused?0:10000;
          check[mode]=matches(state().expenses.find(x=>x.id===e)) &&
            b?.total_paid===amount && b.total_share===amount && b.net_balance===0;
          await save();
        }
      }
    } finally {
      useTripStore.setState({sendMessage:originalSend});
    }
  } catch(err){result.failure=err.message.slice(0,55)}
  finally{
    if(created){
      result.deleted=[];
      for(const [table,id] of [['expense_splits',s],['expenses',e],['trip_members',m],['trips',t]]){
        const res=await db.from(table).delete().eq('id',id).select('id');
        result.deleted.push(res.error?.code||res.data?.length);
      }
      const res=await db.from('trips').select('id').eq('id',t);
      if(!res.error&&!res.data.length){delete result.temporary;await AppStorage.removeItem(cache)}
    }
    await save();
  }
  for(const trip of state().trips){
    if(trip.id===t||trip.trip_type!=='group')continue;
    const raw=JSON.parse(await AppStorage.getItem('@splityourtrip_local_details_'+trip.id)||'{}');
    if(raw.members?.length!==1||raw.expenses?.length!==1||!raw.expenses[0].is_paused)continue;
    router.replace('/trip/'+trip.id);
    await new Promise(r=>setTimeout(r,12000));
    const snap=state();
    const me=findMyMember(snap.members,uid,useAuthStore.getState().profile?.phone_number);
    result.original={paused:snap.expenses[0]?.is_paused,net:snap.balances.find(b=>b.member_id===me?.id)?.net_balance};
    break;
  }
  result.done=true;await save();
}
setTimeout(()=>run().catch(()=>{result.exception=true;save()}),12000);
