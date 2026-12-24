const mockDisk=new Map<string,string>();
let mockWait:Promise<void>|undefined;
jest.mock('@react-native-async-storage/async-storage',()=>({
  getItem:async(k:string)=>{await mockWait;return mockDisk.get(k)??null},
  setItem:async(k:string,v:string)=>{mockDisk.set(k,v)},
  removeItem:async(k:string)=>{mockDisk.delete(k)},
  getAllKeys:async()=>[...mockDisk.keys()],
  multiRemove:async(keys:string[])=>keys.forEach(k=>mockDisk.delete(k)),
}));
import {AppStorage} from '../src/lib/storage';
import {activateAccount} from '../src/lib/accountScope';
import {mediaPath,mediaReference} from '../src/services/mediaPath';
const details='@splityourtrip_local_details_shared';
beforeEach(()=>{activateAccount(null);mockDisk.clear();mockWait=undefined});
test('identical cache names never expose another session or pending UPI payment',async()=>{
 for(const key of [details,'@splityourtrip_pending_upi_payment','@splityourtrip_analyser_cached_1','@splityourtrip_friend_settings_test']){
  activateAccount('a');await AppStorage.setItem(key,'A');
  activateAccount(null);expect(await AppStorage.getItem(key)).toBeNull();
  activateAccount('b');expect(await AppStorage.getItem(key)).toBeNull();
  await AppStorage.setItem(key,'B');await AppStorage.removeItemsByPrefix([key]);
  activateAccount('a');expect(await AppStorage.getItem(key)).toBe('A');
 }
});
test('delayed read cannot populate a later session, even with same viewer',async()=>{
 activateAccount('a');await AppStorage.setItem(details,'A');
 let finish!:()=>void;
 mockWait=new Promise(resolve=>{finish=resolve});
 const read=AppStorage.getItem(details);activateAccount('b');activateAccount('a');finish();
 expect(await read).toBeNull();
});
test('old shared records quarantined and only own pending messages imported once',async()=>{
 mockDisk.set(details,JSON.stringify({messages:['private']}));
 const key='@splityourtrip_chat_outbox_queue_v1';
 mockDisk.set(key,JSON.stringify([{senderId:'a'},{senderId:'b'}]));
 activateAccount('b');expect(await AppStorage.getItem(details)).toBeNull();
 expect(await AppStorage.getItem(key)).toBe('[{"senderId":"b"}]');
 await AppStorage.removeItem(key);expect(await AppStorage.getItem(key)).toBeNull();
 activateAccount('a');expect(await AppStorage.getItem(key)).toBe('[{"senderId":"a"}]');
});
test('private and legacy references use only the configured project and discard tokens',()=>{
 const host='https://example.invalid',path='chat/id/sample file.jpg';
 const ref=mediaReference(host,'attachments',path);
 for(const type of ['public','authenticated','sign']){
   expect(mediaPath(ref.replace('authenticated',type)+'?token=old',host)).toEqual({bucket:'attachments',path});
 }
 expect(mediaPath(ref.replace(host,host+'.other'),host)).toBeNull();
 expect(()=>mediaPath(ref.replace('/id/','/%2e%2e/'),host)).toThrow();
});
import {allowedLocal,cloudAttachment} from '../src/services/mediaPath';
test('device receipts stay local and account scoped',()=>{
 const path='file:///Documents/accounts/a/receipt.jpg';
 expect(allowedLocal(path,'a')).toBe(true);
 expect(allowedLocal(path,'b')).toBe(false);
 expect(allowedLocal(path,null)).toBe(false);
 expect(allowedLocal(path.replace('a/','b/%2e%2e/a/'),'b')).toBe(false);
 expect(cloudAttachment(path)).toBeNull();
 expect(cloudAttachment('content://photo')).toBeNull();
});
