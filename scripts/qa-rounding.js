// Simulator-only QA-11 and QA-02 entry. No real trip is edited and no contacts are invited.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {supabase as db} from '../src/lib/supabase';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {generateUUID, useTripStore, findMyMember} from '../src/features/trips/useTripStore';
import {fetchAllTripsExpenses} from '../src/services/expenseAggregator';
import {AppStorage} from '../src/lib/storage';

const negative=process.env.EXPO_PUBLIC_QA_NEGATIVE==='1';
const label=negative?'QA02':'QA11';
const file=FS.cacheDirectory+label.toLowerCase()+'-v2.json';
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
    await one('trip',db.from('trips').insert({id:t,created_by:uid,name:label+' '+t.slice(0,8),trip_type:'group',currency:'INR',status:'active',invite_code:t.slice(0,6).toUpperCase()}).select('id'));
    created=true;
    await one('member',db.from('trip_members').insert({id:m,trip_id:t,profile_id:uid,user_id:uid,display_name:'QA owner',role:'admin',status:'accepted',is_guest:false}).select('id'));
    await one('guest',db.from('trip_members').insert({id:guest,trip_id:t,display_name:'QA guest',role:'member',status:'accepted',is_guest:true}).select('id'));
    await state().loadTripDetails(t,true);
    // The settlement category suppresses chat and push notifications.
    const payload={tripId:t,expenseId:e,paidByMemberId:guest,userId:uid,amountPaise:100,
      description:label,paymentMode:'cash',category:'settlement',splitType:'custom',participantMemberIds:[m,guest]};
    const shares=(a,b)=>[{memberId:m,shareAmount:a},{memberId:guest,shareAmount:b}];
    const rejected=await state().addExpense({...payload,customSplits:negative?shares(-1,101):shares(50,49)});
    const initial=await db.from('expenses').select('id').eq('trip_id',t);
    result.rejectCreate=rejected===false&&!initial.error&&initial.data.length===0;
    await state().addExpense({...payload,customSplits:shares(50,50)});
    const edit=await state().updateExpense({...payload,editorName:'QA',customSplits:negative?shares(101,-1):shares(51,50)});
    const parent=await one('parent',db.from('expenses').select('amount').eq('id',e));
    const read=async()=>{
      const {data,error}=await db.from('expense_splits').select('member_id,amount,share_amount').eq('expense_id',e);
      if(error||data.length!==2||data.some(x=>x.amount!==x.share_amount))throw Error('read shares');
      return [m,guest].map(id=>data.find(x=>x.member_id===id).amount);
    };
    result.rejectEdit=edit===false&&parent.amount===100&&(await read()).join()==='50,50';
    result.cases=[];
    snapshot=[];
    if(negative){
      // Test the actual database constraint independently of the store.
      const probe=await db.from('expense_splits').update({amount:-1,share_amount:-1})
        .eq('expense_id',e).eq('member_id',m).select('id');
      result.directWrite=probe.error?.code||((await read())[0]===-1?'accepted':'unchanged');
      if(result.directWrite==='accepted'){
        await one('offset',db.from('expense_splits').update({amount:101,share_amount:101})
          .eq('expense_id',e).eq('member_id',guest).select('id'));
        await AppStorage.removeItem(cache);
        await state().loadTripDetails(t,true);
        const invalid=state().expenses.find(x=>x.id===e);
        result.excluded=(await read()).join()==='-1,101'&&!!invalid?.allocationIssue&&
          state().balances.every(x=>x.net_balance===0);
      }
    }
    const cases=negative?[[1,99,1,99]]:[[50,50,50,50],[50,49,51,49],[55,56,50,50],[100,11,90,10]];
    for(const [a,b,left,right] of cases){
      for(const {memberId,shareAmount} of shares(a,b)){
        await one('fixture update',db.from('expense_splits').update({amount:shareAmount,share_amount:shareAmount})
          .eq('expense_id',e).eq('member_id',memberId).select('id'));
      }
      const raw=await read();
      await AppStorage.removeItem(cache);
      await state().loadTripDetails(t,true);
      const bill=state().expenses.find(x=>x.id===e);
      const viewer=findMyMember(state().members,uid,null);
      const other=state().members.find(x=>x.id===guest);
      const amounts=[m,guest].map(id=>bill.splits.find(x=>x.member_id===id).amount);
      const balances=state().balances;
      const ok=raw.join()===[a,b].join()&&amounts.join()===[left,right].join()&&
        balances.length===2&&balances.some(x=>x.member_id===m&&x.net_balance===-left)&&
        balances.some(x=>x.member_id===guest&&x.net_balance===left)&&(await read()).join()===raw.join();
      result.cases.push({raw,amounts,ok});
      snapshot.push({bill,viewer,other,name:a+' + '+b});
      await save();
    }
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
  if(snapshot?.length===(negative?1:4)&&!result.temporary){
    // In-memory views of each cloud read, isolated from normal app storage.
    const views=snapshot.map(({bill,name},i)=>({
      id:label.toLowerCase()+'-view-'+i,name,trip_type:'group',currency:'INR',created_at:bill.created_at,
    }));
    const savedGet=AppStorage.getItem, savedSet=AppStorage.setItem;
    const details=new Map(views.map((trip,i)=>{
      const {viewer,other,bill}=snapshot[i];
      return ['@splityourtrip_local_details_'+trip.id,JSON.stringify({
        members:[viewer,other].map(x=>({...x,trip_id:trip.id})),
        expenses:[{...bill,id:generateUUID(),trip_id:trip.id,description:label+' '+trip.name,category:'Food'}],messages:[]
      })];
    }));
    AppStorage.getItem=async key=>details.get(key)??savedGet(key);
    AppStorage.setItem=async (key,value)=>{
      if(key==='@splityourtrip_analyser_cached_master'||key.startsWith('@splityourtrip_local_trips_')||details.has(key))return;
      return savedSet(key,value);
    };
    useTripStore.setState({trips:views,activeTrip:null,expenses:[],members:[],balances:[],messages:[]});
    const items=await fetchAllTripsExpenses(uid,useAuthStore.getState().profile?.phone_number);
    result.history=items.map(x=>x.mySharePaise).join()===(negative?'1':'50,51,50,90');
    router.replace('/all-expenses');
  }
  result.done=true;await save();
}
setTimeout(()=>run().catch(()=>{result.exception=true;save()}),12000);
