// Simulator-only, authenticated, read-only QA-14 fixture discovery.
import 'expo-router/entry';
import * as FS from 'expo-file-system';
import { supabase } from '../src/lib/supabase';
import { useAuthStore } from '../src/features/auth/useAuthStore';
import { useTripStore, findMyMember } from '../src/features/trips/useTripStore';

async function discover() {
  const { data } = await supabase.auth.getUser();
  const uid = data.user?.id;
  if (!uid || uid !== useAuthStore.getState().user?.id) throw Error('session');
  const candidates = useTripStore.getState().trips.filter(t => t.trip_type === 'group' &&
    t.status === 'active' && t.created_by === uid && !t.name.startsWith('Split with '));
  for (const t of candidates) {
    const [trip,members,bills] = await Promise.all([
      supabase.from('trips').select('id,name').eq('id',t.id).single(),
      supabase.from('trip_members').select('id,profile_id,user_id').eq('trip_id',t.id),
      supabase.from('expenses').select('id,trip_id,amount',{count:'exact'}).eq('trip_id',t.id).order('created_at',{ascending:false}),
    ]);
    if (!trip.data || trip.data.name !== t.name || !members.data || members.data.length < 3 ||
        !findMyMember(members.data,uid,null) || !bills.data?.length || bills.count!==bills.data.length) continue;
    for (const bill of bills.data) {
      const {data:shares} = await supabase.from('expense_splits').select('amount').eq('expense_id',bill.id);
      if (shares?.length && bill.trip_id===t.id && shares.reduce((sum,s)=>sum+s.amount,0)===bill.amount) {
        // IDs stay in the simulator cache for local simctl URL tests.
        return {trip:t.id,bill:bill.id,members:members.data.length,count:bills.count,
          amount:bill.amount,shares:shares.length,matched:true};
      }
    }
  }
  throw Error('no group');
}
setTimeout(()=>discover().catch(e=>({error:e.message==='session'?'session':'no group'}))
  .then(result=>FS.writeAsStringAsync(FS.cacheDirectory+'qa14-links.json',JSON.stringify(result))),18000);
