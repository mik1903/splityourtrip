import AsyncStorage from '@react-native-async-storage/async-storage';
import {accountEpoch,accountId,onAccountChange,storageKey} from './accountScope';

const memory=new Map<string,string>();
onAccountChange(()=>memory.clear());

// Never adopt another account's cache, even when both users know the same trip ID.
function legacyValue(key:string,raw:string|null,uid:string):string|null {
  if(!raw)return null;
  if(['local_trips','user_profile','blocked_users','friends_summary','personal_trip','personal_total']
    .some(prefix=>key==='@splityourtrip_'+prefix+'_'+uid))return raw;
  try {
    if(key==='@splityourtrip_chat_outbox_queue_v1'){
      const own=JSON.parse(raw).filter((m:{senderId:string})=>m.senderId===uid);
      return own.length?JSON.stringify(own):null;
    }
    if(key.startsWith('@splityourtrip_local_details_')){
      const id=key.slice('@splityourtrip_local_details_'.length);
      const data=JSON.parse(raw);
      // Rescue unsent work only. Re-fetch other people's historical data under RLS.
      const pending=data.expenses?.filter((e:any)=>e.trip_id===id&&e.created_by===uid&&
        ['pending','allocations'].includes(e.syncState));
      if(pending?.length)return JSON.stringify({expenses:pending,members:[],messages:[]});
    }
  } catch {}
  return null;
}
export const AppStorage={
  async getItem(key:string):Promise<string|null>{
    const epoch=accountEpoch(),uid=accountId(),k=storageKey(key);
    if(!k)return null;
    try{
      let value=await AsyncStorage.getItem(k);
      if(epoch!==accountEpoch())return null;
      if(value===null&&uid&&key!==k&&(key.endsWith('_'+uid)||key.startsWith('@splityourtrip_local_details_')||key==='@splityourtrip_chat_outbox_queue_v1')){
        if(await AsyncStorage.getItem(k+'/imported')||epoch!==accountEpoch())return null;
        const legacy=await AsyncStorage.getItem(key);
        if(epoch!==accountEpoch())return null;
        value=legacyValue(key,legacy,uid);
        if(value!==null)await AsyncStorage.setItem(k,value);
        if(legacy!==null)await AsyncStorage.setItem(k+'/imported','1');
      }
      if(epoch!==accountEpoch())return null;
      if(value!==null)memory.set(k,value);
      return value??memory.get(k)??null;
    } catch {return epoch===accountEpoch()?memory.get(k)??null:null}
  },
  async setItem(key:string,value:string){
    const k=storageKey(key);
    if(!k)return;
    memory.set(k,value);
    try{await AsyncStorage.setItem(k,value)}catch{}
  },
  async removeItem(key:string){
    const k=storageKey(key);
    if(!k)return;
    memory.delete(k);
    try{await AsyncStorage.setItem(k+'/imported','1');await AsyncStorage.removeItem(k)}catch{}
  },
  async removeItemsByPrefix(prefixes:string[]){
    const scoped=prefixes.map(storageKey).filter((p):p is string=>!!p);
    const matches=(key:string)=>!key.endsWith('/imported')&&scoped.some(p=>key.startsWith(p));
    for(const key of memory.keys())if(matches(key))memory.delete(key);
    try{
      const keys=(await AsyncStorage.getAllKeys()).filter(matches);
      if(keys.length)await AsyncStorage.multiRemove(keys);
    }catch{}
  },
};
