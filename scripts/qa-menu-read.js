// Simulator-only QA-08 entry. Read only, with aggregate output.
import 'expo-router/entry';
import * as FS from 'expo-file-system';
import { supabase } from '../src/lib/supabase';
import { useAuthStore } from '../src/features/auth/useAuthStore';
import { useTripStore } from '../src/features/trips/useTripStore';
import { router } from 'expo-router';

async function checkMenu() {
  const { data } = await supabase.auth.getUser();
  const uid = data.user?.id;
  if (!uid || uid !== useAuthStore.getState().user?.id) throw Error('session');
  const remote = await supabase.from('trip_members').select('trip_id', {count:'exact'}).eq('profile_id', uid);
  if (remote.error || remote.count !== remote.data.length) throw Error('membership');
  const ids = [...new Set(remote.data.map(row => row.trip_id))];
  const trips = await supabase.from('trips').select('id', {count:'exact'}).in('id',ids);
  if (trips.error || trips.count !== trips.data.length) throw Error('trip read');
  const local = useTripStore.getState().trips;
  const menu = new Set(local.filter(t => t.trip_type !== 'friend_split' && !t.is_friend_split &&
    !t.name.toLowerCase().startsWith('split with ')).map(t => t.id));
  const count = async () => {
    const result = await supabase.from('expenses').select('id',{count:'exact',head:true}).in('trip_id',ids);
    if (result.error || result.count == null) throw Error('expense count');
    return result.count;
  };
  const before = await count();
  router.push('/modal');
  await new Promise(resolve => setTimeout(resolve,5000));
  return { linked:ids.length, readable:trips.count, choices:menu.size,
    backed:[...menu].filter(id => trips.data.some(row => row.id === id)).length,
    before, after:await count() };
}
setTimeout(() => checkMenu().catch(() => ({error:true})).then(result =>
  FS.writeAsStringAsync(FS.cacheDirectory+'qa08-menu.json', JSON.stringify(result))), 18000);
