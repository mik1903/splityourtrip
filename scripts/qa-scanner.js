// Simulator-only entry. Local Vision output from the five synthetic PNGs,
// with expected-amount annotations removed. No receipt content is uploaded.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {supabase as db} from '../src/lib/supabase';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {generateUUID,useTripStore} from '../src/features/trips/useTripStore';
import {extractPaymentFromText} from '../src/services/receiptOcr';
import {AppStorage} from '../src/lib/storage';
import samples from './qa-receipt-text.json';

const label='QA09';
const file=FS.cacheDirectory+'qa09-v1.json';
const result={};
const save=()=>FS.writeAsStringAsync(file,JSON.stringify(result));
const state=useTripStore.getState;
async function review(){
  for(const sharedText of [...samples].reverse()){
    router.push({pathname:'/shared-payment',params:{sharedText,shareMode:'manual_review'}});
    await new Promise(resolve=>setTimeout(resolve,1200));
  }
}
async function run(){
  if((await FS.getInfoAsync(file)).exists)return review();
  const expected=[182400,162400,78000,126100,undefined];
  result.parsed=samples.map(text=>extractPaymentFromText(text).amountPaise);
  if(!result.parsed.every((n,i)=>n===expected[i]))throw Error('parser mismatch');
  const {data}=await db.auth.getUser();
  const uid=data.user?.id;
  if(!uid||uid!==useAuthStore.getState().user?.id)throw Error('session');
  const t=generateUUID(), m=generateUUID();
  const cache='@splityourtrip_local_details_'+t;
  async function one(label,q){
    const {data,error}=await q;
    if(error||data?.length!==1)throw Error(label+' '+(error?.code||'count'));
    return data[0];
  }
  const guest=generateUUID();
  let created=false;
  const ids=[];
  try{
    result.temporary=t;await save();
    await one('trip',db.from('trips').insert({id:t,created_by:uid,name:label+' '+t.slice(0,8),trip_type:'group',currency:'INR',status:'active',invite_code:t.slice(0,6).toUpperCase()}).select('id'));
    created=true;
    await one('member',db.from('trip_members').insert({id:m,trip_id:t,profile_id:uid,user_id:uid,display_name:'QA owner',role:'admin',status:'accepted',is_guest:false}).select('id'));
    await one('guest',db.from('trip_members').insert({id:guest,trip_id:t,display_name:'QA Asha',role:'member',status:'accepted',is_guest:true}).select('id'));
    await state().loadTripDetails(t,true);
    result.cloud=[];
    for(const amountPaise of result.parsed){
      if(!amountPaise)continue;
      const expenseId=generateUUID();
      ids.push(expenseId);
      // Settlement category suppresses push and chat side effects.
      await state().addExpense({tripId:t,expenseId,paidByMemberId:m,userId:uid,amountPaise,
        description:label,paymentMode:'cash',category:'settlement',splitType:'equal',participantMemberIds:[m,guest]});
      const bill=await one('read expense',db.from('expenses').select('amount').eq('id',expenseId));
      const splits=await db.from('expense_splits').select('member_id,amount').eq('expense_id',expenseId);
      if(bill.amount!==amountPaise||splits.error||splits.data.length!==2||
        ![m,guest].every(id=>splits.data.some(x=>x.member_id===id&&x.amount*2===amountPaise)))throw Error('cloud mismatch');
      result.cloud.push(bill.amount);
    }
    const bills=await db.from('expenses').select('id').eq('trip_id',t);
    if(bills.error||bills.data.length!==4)throw Error('bill count');
  }catch(err){result.failure=err.message.slice(0,60)}
  finally{
    if(created){
      result.deleted=[];
      if(ids.length){
        const splits=await db.from('expense_splits').delete().in('expense_id',ids).select('id');
        const bills=await db.from('expenses').delete().eq('trip_id',t).in('id',ids).select('id');
        result.deleted.push(splits.data?.length,bills.data?.length);
      }
      for(const [table,id] of [['trip_members',guest],['trip_members',m],['trips',t]]){
        const res=await db.from(table).delete().eq('id',id).select('id');
        result.deleted.push(res.error?.code||res.data?.length);
      }
      const res=await db.from('trips').select('id').eq('id',t);
      if(!res.error&&!res.data.length){delete result.temporary;await AppStorage.removeItem(cache)}
    }
    result.done=true;await save();
  }
  await review();
}
setTimeout(()=>run().catch(err=>{result.exception=err.message.slice(0,50);save()}),12000);
