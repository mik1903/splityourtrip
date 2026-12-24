// Simulator-only QA-13. Hide one trip from reads in memory until retry.
// Do not change stored bills or submit any new records.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {supabase} from '../src/lib/supabase';
import {useTripStore, isValidUUID} from '../src/features/trips/useTripStore';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {AppStorage} from '../src/lib/storage';
import {fetchAllTripsExpenses} from '../src/services/expenseAggregator';

const result = {};
const save = () => FS.writeAsStringAsync(FS.cacheDirectory+'qa13-retry.json', JSON.stringify(result));
const state = useTripStore.getState;
const summary = rows => ({count:rows.length, paise:rows.reduce((n,e)=>n+e.amount,0)});
async function run(){
  const {data} = await supabase.auth.getUser();
  const uid = data.user?.id;
  if (!uid || uid !== useAuthStore.getState().user?.id) throw Error('session');
  const ids = [...new Set(state().trips.map(t=>t.id))];
  const remote = await supabase.from('expenses').select('id,trip_id,amount',{count:'exact'}).in('trip_id',ids);
  if (remote.error || !remote.count || remote.count !== remote.data.length) throw Error('cloud');
  const rows = remote.data;
  result.cloud = summary(rows);
  result.ids = ids.length;
  result.nonStandard = ids.filter(id=>!isValidUUID(id)).length;
  const hidden = ids.find(id => rows.some(e=>e.trip_id===id) && id!==state().activeTrip?.id);
  if(!hidden) throw Error('trip');
  const originalRead = AppStorage.getItem;
  const originalRefresh = state().prefetchAllTripDetails;
  const originalFetch = state().fetchTrips;

  AppStorage.getItem = key => key==='@splityourtrip_local_details_'+hidden
    ? Promise.resolve(null) : originalRead(key);
  result.partial = summary(await fetchAllTripsExpenses(uid));
  result.calls = 0;
  useTripStore.setState({
    // Freeze membership while testing this exact set of trips.
    fetchTrips:async()=>{},
    prefetchAllTripDetails:async requested=>{
      result.calls++;
      if (result.calls===1) {
        await new Promise(resolve=>setTimeout(resolve,3000));
        result.failedOnce=true;
        await save();
        return false;
      }
      // Keep the test ledger in memory. Only expose the hidden bills after
      // prefetch has written the refreshed version to the simulated cache.
      const originalWrite = AppStorage.setItem;
      const staged = new Map();
      AppStorage.setItem = async (key,value) => {
        if (key.startsWith('@splityourtrip_local_details_')) staged.set(key,value);
        else await originalWrite(key,value);
      };
      const start = Date.now();
      const ok = await originalRefresh(requested).finally(()=>{AppStorage.setItem=originalWrite});
      result.ms = Date.now()-start;
      result.writes = staged.size;
      AppStorage.getItem = key => staged.has(key) ? Promise.resolve(staged.get(key)) :
        key==='@splityourtrip_local_details_'+hidden ? Promise.resolve(null) : originalRead(key);
      const items = await fetchAllTripsExpenses(uid);
      result.after = summary(items);
      result.matches = items.length===rows.length && rows.every(e=>items.some(i=>i.id===e.id && e.amount===i.amount));
      result.ok=ok;
      useTripStore.setState({fetchTrips:originalFetch,prefetchAllTripDetails:originalRefresh});
      await save();
      return ok;
    },
  });
  await save();
  router.push('/(tabs)/analyser');
}
setTimeout(()=>run().catch(e=>{result.error=e.message==='session'?'session':'read';save()}),20000);
