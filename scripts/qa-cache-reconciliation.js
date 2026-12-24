// Simulator-only QA-04 entry. No real trip is edited and no contacts are invited.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {supabase as db} from '../src/lib/supabase';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {generateUUID, useTripStore, findMyMember, normalizeExpensesForTrip} from '../src/features/trips/useTripStore';
import {fetchAllTripsExpenses} from '../src/services/expenseAggregator';
import {AppStorage} from '../src/lib/storage';

const file=FS.cacheDirectory+'qa04-v1.json';
const result={};
const save=()=>FS.writeAsStringAsync(file,JSON.stringify(result));
const state=useTripStore.getState;
async function run(){
  if((await FS.getInfoAsync(file)).exists)return;
  const {data}=await db.auth.getUser();
  const uid=data.user?.id;
  if(!uid||uid!==useAuthStore.getState().user?.id)throw Error('session');
  // Compare the signed-in account without refreshing, editing or exporting its bills.
  const trips=state().trips;
  const local=[];
  for(const trip of trips){
    const raw=JSON.parse(await AppStorage.getItem('@splityourtrip_local_details_'+trip.id)||'{}');
    local.push(...normalizeExpensesForTrip(raw.expenses||[],raw.members||[]));
  }
  async function readAll(q){
    const {data,error,count}=await q;
    if(error||data?.length!==count)throw Error('incomplete audit');
    return data;
  }
  const ids=trips.map(x=>x.id);
  const remote=await readAll(db.from('expenses').select('id,amount,trip_id,paid_by,merchant_name,split_type',{count:'exact'}).in('trip_id',ids));
  const roster=await readAll(db.from('trip_members').select('id,profile_id,trip_id',{count:'exact'}).in('trip_id',ids));
  const shares=await readAll(db.from('expense_splits').select('expense_id,member_id,profile_id,amount',{count:'exact'}).in('expense_id',remote.map(x=>x.id)));
  const bills=remote.map(b=>({...b,splits:shares.filter(r=>r.expense_id===b.id)}));
  const verified=bills.map(b=>normalizeExpensesForTrip([b],roster.filter(r=>r.trip_id===b.trip_id))[0]);
  const signature=b=>JSON.stringify([b.amount,b.paid_by,b.allocationIssue,(b.splits||[]).map(r=>r.member_id+'='+r.amount).sort()]);
  result.audit={local:local.length,remote:remote.length,missingRows:bills.filter(b=>!b.splits.length).length,
    recoveredFromMetadata:verified.filter((b,i)=>!bills[i].splits.length&&!b.allocationIssue).length,
    localOnly:local.filter(b=>!remote.some(r=>r.id===b.id)).length,remoteOnly:remote.filter(b=>!local.some(r=>r.id===b.id)).length,
    localPayer:local.filter(x=>x.allocationIssue==='payer').length,cloudPayer:verified.filter(x=>x.allocationIssue==='payer').length,
    localParticipants:local.filter(x=>x.allocationIssue==='participants').length,cloudParticipants:verified.filter(x=>x.allocationIssue==='participants').length,
    pending:local.filter(x=>['edited','pending','allocations'].includes(x.syncState)).length,
    different:local.filter(b=>verified.some(r=>r.id===b.id&&signature(r)!==signature(b))).length};
  await save();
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
    await one('trip',db.from('trips').insert({id:t,created_by:uid,name:'QA04 '+t.slice(0,8),trip_type:'group',currency:'INR',status:'active',invite_code:t.slice(0,6).toUpperCase()}).select('id'));
    created=true;
    await one('member',db.from('trip_members').insert({id:m,trip_id:t,profile_id:uid,user_id:uid,display_name:'QA owner',role:'admin',status:'accepted',is_guest:false}).select('id'));
    await one('guest',db.from('trip_members').insert({id:guest,trip_id:t,display_name:'QA guest',role:'member',status:'accepted',is_guest:true}).select('id'));
    await state().loadTripDetails(t,true);
    // Suppress outgoing messages and notifications using the settlement category.
    await state().addExpense({tripId:t,expenseId:e,paidByMemberId:guest,userId:uid,amountPaise:10001,
      description:'QA04',paymentMode:'cash',category:'settlement',splitType:'equal',participantMemberIds:[m,guest]});
    const parent=await one('bill',db.from('expenses').select('amount,merchant_name').eq('id',e));
    const {data:rows}=await db.from('expense_splits').select('member_id,amount').eq('expense_id',e);
    result.twoShares=rows.length===2 && rows.some(r=>r.member_id===m&&r.amount===5001) &&
      rows.some(r=>r.member_id===guest&&r.amount===5000) && parent.amount===10001;
    const metadata=JSON.parse(parent.merchant_name);
    const viewer=findMyMember(state().members,uid,null);
    const other=state().members.find(x=>x.id===guest);
    const current=()=>state().expenses.find(x=>x.id===e);
    const read=async()=>JSON.parse(await AppStorage.getItem(cache));
    const seed=async patch=>{
      const details=await read();
      Object.assign(details.expenses.find(x=>x.id===e),patch);
      await AppStorage.setItem(cache,JSON.stringify(details));
    };
    const stale={paid_by:s,splits:rows.map(x=>({...x,amount:x.member_id===m?9001:1000}))};
    const correct=b=>b.paid_by===guest&&b.splits.find(x=>x.member_id===m)?.amount===5001;
    await seed(stale);
    await state().prefetchAllTripDetails([t]);
    result.prefetch=correct((await read()).expenses.find(x=>x.id===e));
    await seed(stale);
    await state().loadTripDetails(t,true);
    result.detail=correct(current())&&state().balances.some(x=>x.member_id===m&&x.net_balance===-5001);
    const restored=current();
    const {error}=await db.from('expense_splits').delete().eq('expense_id',e);
    if(error)throw Error('delete fixture shares');
    await seed(stale);
    await state().loadTripDetails(t,true);
    result.embedded=correct(current())&&current().syncState==='missingSplits';
    const update=async meta=>one('update',db.from('expenses').update({merchant_name:JSON.stringify(meta)}).eq('id',e).select('id'));
    await update({...metadata,splits:[]});
    await state().loadTripDetails(t,true);
    const unknown=current();
    result.quarantine=unknown.allocationIssue==='participants'&&unknown.unverifiedSplits?.length===2&&state().balances.every(b=>b.net_balance===0);
    await update({...metadata,payer_id:s});
    await state().loadTripDetails(t,true);
    result.unknownPayer=current().allocationIssue==='payer'&&state().balances.every(b=>b.net_balance===0);
    await update(metadata);
    await seed({...stale,paid_by:guest,syncState:'edited',localEditId:generateUUID(),merchant_name:parent.merchant_name});
    await state().prefetchAllTripDetails([t]);
    await state().loadTripDetails(t,true);
    const edited=current();
    result.edit=edited.syncState==='edited'&&edited.splits.some(x=>x.member_id===m&&x.amount===9001);
    result.noUpload=(await db.from('expense_splits').select('id').eq('expense_id',e)).data?.length===0;
    snapshot={viewer,other,unknown,restored,edited};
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
    // Three in-memory views of the same server response. Neither is persisted.
    const {viewer,other,unknown,restored,edited}=snapshot;
    const views=['Missing','Verified','Offline edit'].map((name,i)=>({
      id:'qa04-view-'+i,name,trip_type:'group',currency:'INR',created_at:restored.created_at,
    }));
    const savedGet=AppStorage.getItem, savedSet=AppStorage.setItem;
    const details=new Map(views.map((trip,i)=>['@splityourtrip_local_details_'+trip.id,JSON.stringify({
      members:[viewer,other].map(x=>({...x,trip_id:trip.id})),
      expenses:[{...[unknown,restored,edited][i],id:generateUUID(),trip_id:trip.id,description:'QA04 '+trip.name,category:'Food'}],messages:[]
    })]));
    AppStorage.getItem=async key=>details.get(key)??savedGet(key);
    AppStorage.setItem=async (key,value)=>{
      if(key==='@splityourtrip_analyser_cached_master'||key.startsWith('@splityourtrip_local_trips_')||details.has(key))return;
      return savedSet(key,value);
    };
    useTripStore.setState({trips:views,activeTrip:null,expenses:[],members:[],balances:[],messages:[]});
    const items=await fetchAllTripsExpenses(uid,useAuthStore.getState().profile?.phone_number);
    result.history=[null,5001,9001].every((n,i)=>items.some(x=>x.description==='QA04 '+views[i].name&&x.mySharePaise===n));
    router.replace('/all-expenses');
  }
  result.done=true;await save();
}
setTimeout(()=>run().catch(()=>{result.exception=true;save()}),12000);
