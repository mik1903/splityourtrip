// Simulator entry only. Pack with EXPO_NO_DOTENV=1 and EXPO_PUBLIC_SUPABASE_URL=https://placeholder.invalid
import React from 'react';
import { registerRootComponent } from 'expo';
import { ExpoRoot, router } from 'expo-router';
import { View, Text, Button } from 'react-native';
import Add from '../app/trip/[id]/add';
import Edit from '../app/trip/[id]/expense/[expenseId]';
import { useTripStore } from '../src/features/trips/useTripStore';
import { useAuthStore } from '../src/features/auth/useAuthStore';
import { AppStorage } from '../src/lib/storage';
import { activateAccount } from '../src/lib/accountScope';
import { isSupabaseConfigured } from '../src/lib/supabase';

if (isSupabaseConfigured) throw Error('QA-02 fixture requires offline mode');
const id = 'qa02', uid = 'local-alex', expenseId = 'example';
const created_at = new Date().toISOString();
const trip = {id, name:'QA-02', trip_type:'group', status:'active', currency:'INR', created_by:uid, created_at};
const members = ['Alex','Bea'].map((display_name,i)=>({
  id:'member-'+i, trip_id:id, display_name, status:'accepted', role:i?'admin':'member',
  profile_id:i?'local-bea':uid,
}));
const bill = {
  id:expenseId, trip_id:id, description:'QA-02 lunch', amount:100, category:'Food',
  created_by:uid, paid_by:members[0].id, created_at, date:created_at, payment_mode:'cash',
  split_type:'custom', splits:members.map((m,i)=>({
    id:'share-'+i, expense_id:expenseId, member_id:m.id, amount:i?99:1,
  })),
};
activateAccount(uid);
const details = {members,expenses:[bill],messages:[]};
const cache = new Map([['@splityourtrip_local_details_'+id,JSON.stringify(details)]]);
AppStorage.getItem = async key=>cache.get(key)??null;
AppStorage.setItem = async (key,value)=>{cache.set(key,value)};
useAuthStore.setState({user:{id:uid},profile:{id:uid,full_name:'Alex',currency:'INR'}});
useTripStore.setState({
  ...details,trips:[trip],activeTrip:trip,loadTripDetails:async()=>{},fetchTrips:async()=>{},
  sendMessage:async()=>true,
});
function Menu(){
  const bills = useTripStore(s=>s.expenses);
  return <View style={{flex:1,backgroundColor:'white',justifyContent:'center',padding:20}}>
    <Text style={{color:'black',fontSize:20}}>QA-02 · Offline simulator</Text>
    <Button title="Add bill" onPress={()=>router.push('/trip/qa02/add?prefillAmount=1&prefillTitle=QA02')}/>
    <Button title="Edit bill" onPress={()=>router.push('/trip/qa02/expense/example')}/>
    {bills.map(b=><Text key={b.id} style={{color:'black'}}>{b.description} · shares in paise {b.splits.map(s=>s.amount).join(' + ')}</Text>)}
  </View>;
}
const routes = {'./index.js': Menu,'./trip/[id]/add.js': Add,'./trip/[id]/expense/[expenseId].js':Edit,'./trip/[id]/index.js':Menu};
const context = Object.assign(key=>({default:routes[key]}),{keys:()=>Object.keys(routes),resolve:key=>key,id:'qa02'});
registerRootComponent(()=> <ExpoRoot context={context}/>);
