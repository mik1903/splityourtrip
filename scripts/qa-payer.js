// Simulator-only QA-12 entry. No real trip is edited and no contacts are invited.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {supabase as db} from '../src/lib/supabase';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {generateUUID, useTripStore, findMyMember} from '../src/features/trips/useTripStore';
import {fetchAllTripsExpenses} from '../src/services/expenseAggregator';
import {AppStorage} from '../src/lib/storage';

const file=FS.cacheDirectory+'qa12-v1.json';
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
  let created=false, snapshot;
  try{
    result.temporary=t;await save();
    await one('trip',db.from('trips').insert({id:t,created_by:uid,name:'QA12 '+t.slice(0,8),trip_type:'group',currency:'INR',status:'active',invite_code:t.slice(0,6).toUpperCase()}).select('id'));
    created=true;
    await one('member',db.from('trip_members').insert({id:m,trip_id:t,profile_id:uid,user_id:uid,display_name:'QA owner',role:'admin',status:'accepted',is_guest:false}).select('id'));
    await one('guest',db.from('trip_members').insert({id:guest,trip_id:t,display_name:'QA guest',role:'member',status:'accepted',is_guest:true}).select('id'));
    await state().loadTripDetails(t,true);
    // Suppress outgoing messages and notifications using the settlement category.
    await state().addExpense({tripId:t,expenseId:e,paidByMemberId:guest,userId:uid,amountPaise:10001,
      description:'QA12',paymentMode:'cash',category:'settlement',splitType:'equal',participantMemberIds:[m,guest]});
    const parent=await one('bill',db.from('expenses').select('amount,merchant_name').eq('id',e));
    const {data:rows}=await db.from('expense_splits').select('member_id,amount').eq('expense_id',e);
    result.twoShares=rows.length===2 && rows.some(r=>r.member_id===m&&r.amount===5001) &&
      rows.some(r=>r.member_id===guest&&r.amount===5000) && parent.amount===10001;
    const metadata=JSON.parse(parent.merchant_name);
    // Keep paid_by as the real authenticated uploader. Only the fixture's
    // embedded payer is temporarily unknown. A stale name must not win.
    const update=async meta=>one('payer update',db.from('expenses')
      .update({merchant_name:JSON.stringify(meta)}).eq('id',e).eq('trip_id',t).select('id'));
    await update({...metadata,payer_id:s,payer_name:'QA owner'});
    await AppStorage.removeItem(cache);
    await state().loadTripDetails(t,true);
    const unknown=state().expenses.find(x=>x.id===e);
    const viewer=findMyMember(state().members,uid,null);
    const other=state().members.find(x=>x.id===guest);
    result.unresolved=unknown?.allocationIssue==='payer'&&unknown.paid_by===s&&
      state().balances.length===2&&state().balances.every(b=>b.total_paid===0&&b.total_share===0&&b.net_balance===0);
    await save();
    await update(metadata);
    await state().loadTripDetails(t,true);
    const restored=state().expenses.find(x=>x.id===e);
    result.restored=!restored.allocationIssue&&restored.paid_by===guest&&
      state().balances.some(b=>b.member_id===viewer.id&&b.net_balance===-5001)&&
      state().balances.some(b=>b.member_id===guest&&b.net_balance===5001);
    snapshot={viewer,other,unknown,restored};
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
  if(snapshot&&!result.temporary){
    // Two in-memory views of the same server response. Neither is persisted.
    const {viewer,other,unknown,restored}=snapshot;
    const views=['Unverified','Verified'].map((name,i)=>({
      id:'qa12-view-'+i,name,trip_type:'group',currency:'INR',created_at:restored.created_at,
    }));
    const savedGet=AppStorage.getItem, savedSet=AppStorage.setItem;
    const details=new Map(views.map((trip,i)=>['@splityourtrip_local_details_'+trip.id,JSON.stringify({
      members:[viewer,other].map(x=>({...x,trip_id:trip.id})),
      expenses:[{...(i?restored:unknown),id:generateUUID(),trip_id:trip.id,description:'QA12 '+trip.name,category:'Food'}],messages:[]
    })]));
    AppStorage.getItem=async key=>details.get(key)??savedGet(key);
    AppStorage.setItem=async (key,value)=>{
      if(key==='@splityourtrip_analyser_cached_master'||key.startsWith('@splityourtrip_local_trips_')||details.has(key))return;
      return savedSet(key,value);
    };
    useTripStore.setState({trips:views,activeTrip:null,expenses:[],members:[],balances:[],messages:[]});
    const items=await fetchAllTripsExpenses(uid,useAuthStore.getState().profile?.phone_number);
    result.history=items.length===2&&items[0].mySharePaise===null&&items[1].mySharePaise===5001;
    router.replace('/all-expenses');
  }
  result.done=true;await save();
}
setTimeout(()=>run().catch(()=>{result.exception=true;save()}),12000);
