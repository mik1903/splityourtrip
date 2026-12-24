// Simulator-only entry. Use EXPO_PUBLIC_QA_TEXT_ONLY=1 and EXPO_PUBLIC_GROQ_API_KEY=''.
// Supabase gets disposable trip data only. All copilot prompts stay local.
import 'expo-router/entry';
import {useContactsStore} from '../src/features/contacts/useContactsStore';
import * as FS from 'expo-file-system';
import {supabase as db} from '../src/lib/supabase';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {generateUUID, useTripStore, findMyMember} from '../src/features/trips/useTripStore';
import {fallbackLocalVoiceParser,buildStructuredBalanceItems,GROQ_STORAGE_KEY} from '../src/services/voiceAiService';
import {AppStorage} from '../src/lib/storage';

// Set EXPO_PUBLIC_QA_MISSING_SUMMARY=1 to test QA-05 instead of QA-01.
// QA-06 uses the same ledger with the exact plural request.
const plural=process.env.EXPO_PUBLIC_QA_PLURAL==='1';
// QA-10 supplies the populated totals from the live test ledger.
const populated=process.env.EXPO_PUBLIC_QA_POPULATED==='1';
const friendCase=populated||plural||process.env.EXPO_PUBLIC_QA_MISSING_SUMMARY==='1';
const label=populated?'QA10':plural?'QA06':friendCase?'QA05':'QA01';
const file=FS.cacheDirectory+label.toLowerCase()+'-v1.json';
const result={};
const save=()=>FS.writeAsStringAsync(file,JSON.stringify(result));
const state=useTripStore.getState;
function showViews(views){
    const read=AppStorage.getItem;
    AppStorage.getItem=async key=>key===GROQ_STORAGE_KEY?null:read(key);
    // Never persist synthetic QA-01 trip views into the signed-in user's trip list.
    const write=AppStorage.setItem;
    AppStorage.setItem=async (key,value)=>{
      if((key.startsWith('@splityourtrip_local_trips_')&&value.includes('qa01-'))||key.startsWith('@splityourtrip_local_details_qa01-'))return;
      return write(key,value);
    };
    const fixture={contacts:friendCase?[views[0].contact]:[],deviceContacts:[],friendsSummary:views[0].friendsSummary??null,initContacts:async()=>{}};
    // A pending contact refresh can finish while the test modal is open.
    if(populated)useContactsStore.subscribe(current=>{
      if(current.contacts!==fixture.contacts||current.friendsSummary!==fixture.friendsSummary)
        useContactsStore.setState(fixture);
    });
    useContactsStore.setState(fixture);
    if(friendCase)useTripStore.setState({trips:[],members:[],balances:[],expenses:[],messages:[],activeTrip:null});
    else useTripStore.setState({trips:views.map(x=>x.trip),members:views.flatMap(x=>x.members),
      balances:views.flatMap(x=>x.balances),expenses:[],messages:[],activeTrip:null});
    state().setVoiceModalOpen(true);
}
async function run(){
  if(process.env.EXPO_PUBLIC_QA_TEXT_ONLY!=='1'||process.env.EXPO_PUBLIC_GROQ_API_KEY)throw Error('local only');
  if((await FS.getInfoAsync(file)).exists){
    // Replay only the verified net after successful cleanup, without another cloud write.
    if(populated){
      const prior=JSON.parse(await FS.readAsStringAsync(file));
      const net=prior.cases?.[0]?.net;
      if(prior.done&&!prior.temporary&&prior.cases?.[0]?.ok&&net===30001){
        showViews([{contact:{id:'qa10-replay',name:'QA Asha',netBalancePaise:net},
          friendsSummary:{totalOwedToYouPaise:net,totalYouOwePaise:0,netOverallPaise:net}}]);
      }
    }
    return;
  }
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
  const views=[];
  try{
    result.temporary=t;await save();
    await one('trip',db.from('trips').insert({id:t,created_by:uid,name:label+' '+t.slice(0,8),trip_type:'group',currency:'INR',status:'active',invite_code:t.slice(0,6).toUpperCase()}).select('id'));
    created=true;
    await one('member',db.from('trip_members').insert({id:m,trip_id:t,profile_id:uid,user_id:uid,display_name:'QA owner',role:'admin',status:'accepted',is_guest:false}).select('id'));
    await one('guest',db.from('trip_members').insert({id:guest,trip_id:t,display_name:'QA Asha',role:'member',status:'accepted',is_guest:true}).select('id'));
    if(!friendCase)await one('second guest',db.from('trip_members').insert({id:s,trip_id:t,display_name:'QA Bob',role:'member',status:'accepted',is_guest:true}).select('id'));
    await state().loadTripDetails(t,true);
    if(friendCase){
      const payload={tripId:t,expenseId:e,paidByMemberId:m,userId:uid,amountPaise:60002,
        description:label,paymentMode:'cash',category:'settlement',splitType:'custom',participantMemberIds:[m,guest]};
      await state().addExpense({...payload,customSplits:[m,guest].map(memberId=>({memberId,shareAmount:30001}))});
      const raw=await db.from('expense_splits').select('member_id,amount').eq('expense_id',e);
      if(raw.error||raw.data.length!==2||![m,guest].every(id=>raw.data.some(x=>x.member_id===id&&x.amount===30001)))throw Error('cloud shares');
      await AppStorage.removeItem(cache);
      await state().loadTripDetails(t,true);
      const {balances,members}=state();
      const me=findMyMember(members,uid,null);
      const net=balances.find(x=>x.member_id===me.id).net_balance;
      const peer=balances.find(x=>x.member_id===guest);
      if(net!==30001||peer.net_balance!==-net)throw Error('nets');
      const contact={id:guest,name:peer.display_name,netBalancePaise:net};
      const friendsSummary=populated?{totalOwedToYouPaise:net,totalYouOwePaise:0,netOverallPaise:net}:null;
      const turn=fallbackLocalVoiceParser({friendsSummary,userPrompt:plural?'Show my balances':'Who owes me?',trips:[],friendContacts:[contact],currentUserId:uid});
      const cards=turn.action?.balances;
      result.cases=[{net,ok:turn.action?.type==='CHECK_BALANCES'&&cards?.length===1&&cards[0].amountPaise===net&&cards[0].type==='owes_you'&&
        turn.reply.includes(populated?'Friends owe you a total of':contact.name)&&turn.reply.includes('300.01')}];
      views.push({contact,friendsSummary});
    }else{
    const payload={tripId:t,expenseId:e,paidByMemberId:guest,userId:uid,amountPaise:60000,
      description:label,paymentMode:'cash',category:'settlement',splitType:'custom',participantMemberIds:[m,s]};
    await state().addExpense({...payload,customSplits:[{memberId:m,shareAmount:0},{memberId:s,shareAmount:60000}]});
    result.cases=[];
    for(const share of [0,12345]){
      for(const [member,amount] of [[m,share],[s,60000-share]]){
        await one('split',db.from('expense_splits').update({amount,share_amount:amount}).eq('member_id',member).eq('expense_id',e).select('id'));
      }
      const raw=await db.from('expense_splits').select('member_id,amount').eq('expense_id',e);
      if(raw.error||raw.data.length!==2||raw.data.find(x=>x.member_id===m)?.amount!==share||
        raw.data.find(x=>x.member_id===s)?.amount!==60000-share)throw Error('cloud shares');
      await AppStorage.removeItem(cache);
      await state().loadTripDetails(t,true);
      const {balances,members}=state();
      const viewer=findMyMember(members,uid,null);
      const cards=buildStructuredBalanceItems({currentUserId:uid,balances,trips:[{id:t,name:label,trip_type:'group'}],tripMembersMap:{[t]:members}});
      const nets=[viewer.id,guest,s].map(id=>balances.find(b=>b.member_id===id).net_balance);
      const ok=nets.join()=== [-share,60000,share-60000].join() && (share===0?cards.length===0:
        cards.length===1&&cards[0].memberId===guest&&cards[0].type==='you_owe'&&cards[0].amountPaise===share);
      result.cases.push({nets,ok,count:cards.length});
      const id='qa01-'+share;
      views.push({trip:{id,name:share?'QA Active':'QA Neutral',trip_type:'group',currency:'INR',created_at:new Date().toISOString()},
        members:members.map(x=>({...x,trip_id:id})),balances:balances.map(x=>({...x,trip_id:id}))});
    }
    }
  } catch(err){result.failure=err.message.slice(0,55)}
  finally{
    if(created){
      result.deleted=[];
      const {data:removed}=await db.from('expense_splits').delete().eq('expense_id',e).select('id');
      result.deleted.push(removed?.length);
      for(const [table,id] of [['expenses',e],...(friendCase?[]:[['trip_members',s]]),['trip_members',guest],['trip_members',m],['trips',t]]){
        const res=await db.from(table).delete().eq('id',id).select('id');
        result.deleted.push(res.error?.code||res.data?.length);
      }
      const res=await db.from('trips').select('id').eq('id',t);
      if(!res.error&&!res.data.length){delete result.temporary;await AppStorage.removeItem(cache)}
    }
    await save();
  }
  if(!result.temporary&&views.length===(friendCase?1:2)&&result.cases.every(x=>x.ok)){
    showViews(views);
  }
  result.done=true;await save();
}
setTimeout(()=>run().catch(err=>{result.exception=err.message.slice(0,45);save()}),12000);
