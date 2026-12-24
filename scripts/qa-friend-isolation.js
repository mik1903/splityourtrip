// Simulator only. Inject a legacy cache response in memory, never write a fake bill.
import 'expo-router/entry';
import {router} from 'expo-router';
import * as FS from 'expo-file-system';
import {supabase} from '../src/lib/supabase';
import {AppStorage} from '../src/lib/storage';
import {useAuthStore} from '../src/features/auth/useAuthStore';
import {useContactsStore} from '../src/features/contacts/useContactsStore';
import {invalidateFriendsSummaryCache} from '../src/services/friendsApi';
import {confirmedViewer} from '../src/services/tripIdentity';

const result = {};
async function run() {
  const uid = (await supabase.auth.getUser()).data.user?.id;
  if(!uid || useAuthStore.getState().user?.id !== uid) throw Error('session');
  const key = '@splityourtrip_friends_summary_'+uid;
  const store = useContactsStore.getState;
  const read = AppStorage.getItem;
  const fake = {id:'qa21-legacy',name:'QA21 Legacy',netBalancePaise:50000};
  const unsubscribe = useContactsStore.subscribe(s=>{
    if(s.contacts.some(c=>c.id===fake.id)) result.legacyShown=true;
  });
  result.legacyShown=false;
  try {
    invalidateFriendsSummaryCache();
    useContactsStore.setState({contacts:[]});
    AppStorage.getItem = async k => {
      if(k!==key) return read(k);
      result.legacyRead=true;
      return JSON.stringify({friends:[fake],netOverallPaise:50000});
    };
    await store().fetchFriendsSummary(uid);
  } finally { AppStorage.getItem=read; unsubscribe(); }
  const cached = JSON.parse(await read(key)||'{}');
  result.verifiedCache=cached.verifiedFor===uid;
  result.friends=store().contacts.length;
  const ids=[...new Set(store().contacts.map(c=>c.defaultTripId).filter(Boolean))];
  result.direct=ids.length;
  if (ids.length) {
    const {data,error}=await supabase.from('trip_members').select('trip_id,profile_id,user_id,status').in('trip_id',ids);
    if(error)throw Error('read');
    result.confirmed=ids.filter(id=>confirmedViewer(data.filter(m=>m.trip_id===id),uid)).length;
  }
  router.push('/(tabs)/friends');
}
setTimeout(()=>run().catch(()=>{result.error=true}).finally(()=>FS.writeAsStringAsync(FS.cacheDirectory+'qa21.json',JSON.stringify(result))),20000);
