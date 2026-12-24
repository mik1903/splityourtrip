// Instrumented simulator entry only. Never used by package.json or the production build.
// Use the running app's Supabase client. Only aggregate checks leave memory.
import 'expo-router/entry';
import { router } from 'expo-router';
import { store } from 'expo-router/build/global-state/router-store';
import * as FileSystem from 'expo-file-system';
import { supabase } from '../src/lib/supabase';
import { useAuthStore } from '../src/features/auth/useAuthStore';
import { useTripStore, findMyMember, normalizeExpensesForTrip } from '../src/features/trips/useTripStore';
import { useContactsStore } from '../src/features/contacts/useContactsStore';
import { AppStorage } from '../src/lib/storage';
import { fetchAllTripsExpenses } from '../src/services/expenseAggregator';

const wait = ms => new Promise(resolve => setTimeout(resolve,ms));
const output = FileSystem.cacheDirectory + 'syt83-audit.json';
const results = {version:require('../package.json').version, screens:[], api:{}};
const flush = () => FileSystem.writeAsStringAsync(output, JSON.stringify(results));
const count = (rows,check) => rows.filter(check).length;

async function backend(user, ids, local) {
  const { data, error } = await supabase.auth.getUser();
  results.api.auth = error ? (error.code || error.status || 'unavailable') : data.user?.id === user.id;
  await flush();
  if (results.api.auth !== true) return;
  async function read(table,fields,column,keys) {
    const rows=[];
    for(let i=0;i<keys.length;i+=40) {
      for(let start=0;;start+=250) {
        const res=await supabase.from(table).select(fields).in(column,keys.slice(i,i+40)).order('id').range(start,start+249);
        if(res.error){ results.api[table]=res.error.code || 'query failed'; await flush(); return []; }
        rows.push(...res.data);
        if(res.data.length<250)break;
      }
    }
    results.api[table]=rows.length;
    await flush();
    return rows;
  }
  await read('profiles','id','id',[user.id]);
  const trips=await read('trips','id','id',ids);
  const visible=trips.map(t=>t.id);
  const members=await read('trip_members','id,trip_id,profile_id,user_id,display_name,phone_number','trip_id',visible);
  const expenses=await read('expenses','id,trip_id,paid_by,amount','trip_id',visible);
  const splits=await read('expense_splits','id,expense_id,member_id,profile_id,amount','expense_id',expenses.map(e=>e.id));
  const payments=await read('settlement_payments','id,trip_id,from_member,to_member,amount','trip_id',visible);
  const known=(id,ref)=>!!ref && members.some(m=>m.trip_id===id && [m.id,m.user_id,m.profile_id].includes(ref));
  const shares=e=>splits.filter(s=>s.expense_id===e.id);
  results.api.checks={
    localOnly:count(local,e=>!expenses.some(r=>r.id===e.id)),
    remoteOnly:count(expenses,e=>!local.some(r=>r.id===e.id)),
    amountMismatch:count(expenses,e=>local.some(r=>r.id===e.id && r.amount!==e.amount)),
    invalidPaise:count([...expenses,...splits,...payments],r=>!Number.isSafeInteger(r.amount)||r.amount<0),
    missingPayer:count(expenses,e=>!known(e.trip_id,e.paid_by)),
    missingShares:count(expenses,e=>!shares(e).length),
    wrongSum:count(expenses,e=>shares(e).length && shares(e).reduce((a,s)=>a+s.amount,0)!==e.amount),
    unknownParticipant:count(expenses,e=>shares(e).some(s=>!known(e.trip_id,s.member_id)&&!known(e.trip_id,s.profile_id))),
    unknownPaymentMember:count(payments,p=>!known(p.trip_id,p.from_member)||!known(p.trip_id,p.to_member))
  };
  await flush();
  for(const table of ['trip_messages','settlement_snapshots','invites'])await read(table,'id','trip_id',visible);
  results.api.done=true;await flush();
}

async function run() {
  await flush();
  for(let n=0;n<60 && (!useAuthStore.getState().user || !useTripStore.getState().trips.length || !store.navigationRef?.isReady());n++)await wait(1000);
  const {user,profile}=useAuthStore.getState();
  const {trips}=useTripStore.getState();
  results.session=!!user;results.trips=trips.length;
  results.contacts=useContactsStore.getState().contacts.length;
  await flush();
  if(!user||!trips.length)return;
  const local=await fetchAllTripsExpenses(user.id,profile?.phone_number,profile?.currency||'INR');
  results.history=local.length;
  const group=trips.find(t=>t.trip_type==='group'&&local.some(e=>e.trip_id===t.id));
  const raw=group && JSON.parse(await AppStorage.getItem('@splityourtrip_local_details_'+group.id)||'{}');
  const expense=raw?.expenses?.[0];
  if(raw?.members?.length && expense){
    results.group={members:raw.members.length,expenses:raw.expenses.length,matched:!!findMyMember(raw.members,user.id,profile?.phone_number),
      balanced:normalizeExpensesForTrip(raw.expenses,raw.members).every(e=>e.splits.reduce((a,s)=>a+s.amount,0)===e.amount)};
  }
  await flush();
  backend(user,trips.map(t=>t.id),local).catch(()=>{results.api.exception=true;flush()});
  const path=group && '/trip/'+group.id;
  const routes=[['home','/(tabs)'],['profile','/(tabs)/profile'],['friends','/(tabs)/friends'],['analyser','/(tabs)/analyser'],['history','/all-expenses'],
    ['group',path],['info',path+'/info'],['detail',expense && path+'/expense/'+expense.id],['settings',path+'/settings'],['add',path+'/add'],
    ['global','/add-expense'],['contact','/add-contact'],['newTrip','/add-trip'],['settingsApp','/settings'],['backup','/google-drive-backup'],['privacy','/privacy'],['about','/about'],['home','/(tabs)']];
  for(const [name,route] of routes) {
    if(!route||(!group && route.startsWith('undefined')))continue;
    try{
      router.replace(route);await wait(12000);
      const state=store.navigationRef?.getCurrentRoute();
      results.screens.push([name,state?.name||'missing',state?.params?.id===group?.id && !!group]);
    }catch{results.screens.push([name,'exception'])}
    await flush();
  }
  results.done=true;await flush();
}
setTimeout(()=>run().catch(()=>{results.error=true;flush()}),5000);
