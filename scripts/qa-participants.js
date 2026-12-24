// Simulator-only QA-19 entry. No real trip is edited and no contacts are invited.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {supabase as db} from '../src/lib/supabase';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {generateUUID, useTripStore, findMyMember} from '../src/features/trips/useTripStore';
import {expenseCardSplit} from '../src/services/split';
import {AppStorage} from '../src/lib/storage';

const file=FS.cacheDirectory+'qa19-v1.json';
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
  const guest=generateUUID();
  let created=false;
  try{
    result.temporary=t;await save();
    await one('trip',db.from('trips').insert({id:t,created_by:uid,name:'QA19 '+t.slice(0,8),trip_type:'friend_split',currency:'INR',status:'active',invite_code:t.slice(0,6).toUpperCase()}).select('id'));
    created=true;
    await one('member',db.from('trip_members').insert({id:m,trip_id:t,profile_id:uid,user_id:uid,display_name:'QA owner',role:'admin',status:'accepted',is_guest:false}).select('id'));
    await one('guest',db.from('trip_members').insert({id:guest,trip_id:t,display_name:'QA guest',role:'member',status:'accepted',is_guest:true}).select('id'));
    await state().loadTripDetails(t,true);
    // Suppress outgoing messages and notifications using the settlement category.
    await state().addExpense({tripId:t,expenseId:e,paidByMemberId:m,userId:uid,amountPaise:10001,
      description:'QA19',paymentMode:'cash',category:'settlement',splitType:'equal',participantMemberIds:[m,guest]});
    const parent=await one('bill',db.from('expenses').select('amount,merchant_name').eq('id',e));
    const {data:rows}=await db.from('expense_splits').select('member_id,amount').eq('expense_id',e);
    result.twoShares=rows.length===2 && rows.some(r=>r.member_id===m&&r.amount===5001) &&
      rows.some(r=>r.member_id===guest&&r.amount===5000) && parent.amount===10001;
    await AppStorage.removeItem(cache);
    await state().loadTripDetails(t,true);
    const me=findMyMember(state().members,uid,null);
    result.cold=expenseCardSplit(state().expenses.find(x=>x.id===e),me.id);
    result.net=state().balances.find(b=>b.member_id===me.id)?.net_balance;
  } catch(err){result.failure=err.message.slice(0,55)}
  finally{
    if(created){
      result.deleted=[];
      const {data:removed}=await db.from('expense_splits').delete().eq('expense_id',e).select('id');
      result.deleted.push(removed?.length);
      for(const [table,id] of [['expenses',e],['trip_members',guest],['trip_members',m],['trips',t]]){
        const res=await db.from(table).delete().eq('id',id).select('id');
        result.deleted.push(res.error?.code||res.data?.length);
      }
      const res=await db.from('trips').select('id').eq('id',t);
      if(!res.error&&!res.data.length){delete result.temporary;await AppStorage.removeItem(cache)}
    }
    await save();
  }
  for(const trip of state().trips.filter(t=>t.trip_type==='friend_split')){
    const cached=JSON.parse(await AppStorage.getItem('@splityourtrip_local_details_'+trip.id)||'{}');
    if(!cached.members?.some(m=>/^jainam\b/i.test(m.display_name)))continue;
    const {data:bills}=await db.from('expenses').select('id,amount,split_type,paid_by,merchant_name').eq('trip_id',trip.id);
    const bill=bills.find(e=>e.amount===10000);
    if(!bill)continue;
    const {data:rows}=await db.from('expense_splits').select('member_id,profile_id,amount,share_amount').eq('expense_id',bill.id);
    const {data:members}=await db.from('trip_members').select('id,profile_id').eq('trip_id',trip.id);
    const local=cached.expenses.find(x=>x.id===bill.id);
    result.real={members:members.length,localMembers:cached.members.length,type:bill.split_type,
      shares:rows.map(r=>[r.amount,r.share_amount,!!r.member_id,!!r.profile_id,members.some(m=>m.id===r.member_id),r.profile_id===uid]),
      local:local.splits.map(x=>x.amount),counts:cached.messages.filter(x=>x.expense_id===bill.id).map(x=>x.expense_data?.split_count)};
    await save();
    router.replace('/trip/'+trip.id);
    await new Promise(r=>setTimeout(r,10000));
    const me=findMyMember(state().members,uid,useAuthStore.getState().profile?.phone_number);
    const active=state().expenses.find(x=>x.id===bill.id);
    if(active && me)result.display=expenseCardSplit(active,me.id);
    break;
  }
  result.done=true;await save();
}
setTimeout(()=>run().catch(()=>{result.exception=true;save()}),12000);
