import { confirmedViewer } from '../src/services/tripIdentity';
import { fetchFriendsSummaryApi, invalidateFriendsSummaryCache } from '../src/services/friendsApi';
import { useContactsStore } from '../src/features/contacts/useContactsStore';
import type { TripMember } from '../src/types/database';

jest.mock('react-native',()=>({}));
jest.mock('expo-contacts',()=>({}));
jest.mock('../src/lib/storage',()=>({AppStorage:{
  getItem:async (k:string)=>mockCache.get(k)||null,
  setItem:async (k:string,v:string)=>{mockCache.set(k,v);}
}}));
jest.mock('../src/lib/supabase',()=>({isSupabaseConfigured:true,supabase:{from:(table:string)=>mockQuery(table)}}));
jest.mock('../src/features/auth/useAuthStore',()=>({useAuthStore:{getState:()=>({
  user:{id:mockViewer},profile:{id:mockViewer,full_name:'Viewer',phone_number:'0000000001'}
})}}));
jest.mock('../src/services/imageUpload',()=>({}));
jest.mock('../src/services/chatOutboxService',()=>({chatOutbox:{onMessageSent:jest.fn()}}));
jest.mock('../src/services/pushNotificationService',()=>({}));
jest.mock('../src/services/blockService',()=>({parseTripBlockMeta:()=>null,getBilateralBlockedSet:async()=>({
  blockedTripIds:new Set(),blockedUserIds:new Set(),blockedPhones:new Set()
})}));

const mockCache = new Map<string,string>();
const photoId='12345678-1234-4567-8123-123456789012';
const photoUrl='https://example.com/friend.jpg';
let mockKind='friend_split';
let mockViewer='owner';
let mockPause:Promise<void>|undefined;
const roster:TripMember[]=[
  {id:'a',trip_id:'t',profile_id:'owner',display_name:'Creator',role:'admin'},
  {id:'b',trip_id:'t',profile_id:'actual',display_name:'Participant',role:'member'},
];
function mockQuery(table:string) {
  const tables:Record<string,any[]>={
    profiles:[{id:photoId,full_name:'Participant',avatar_url:photoUrl}],
    trips:[{id:'t',name:'Split with Participant',trip_type:mockKind,created_by:'owner',friend_id:'outsider'}],
    trip_members:roster,
    expenses:[{id:'e',trip_id:'t',amount:50000,paid_by:'a',category:'Food',description:'Meal',created_at:'2026-01-01'}],
    expense_splits:[{id:'s',expense_id:'e',member_id:'b',amount:50000}],
  };
  let rows=tables[table]||[];
  return {
    select(){return this},order(){return this},limit(){return this},
    eq(k:string,v:string){rows=rows.filter(r=>r[k]===v);return this},
    in(k:string,v:string[]){rows=rows.filter(r=>v.includes(r[k]));return this},
    or(filter:string){rows=rows.filter(r=>filter.includes('profile_id.eq.'+r.profile_id));return this},
    async then(done:(value:unknown)=>void){await mockPause;done({data:rows,count:rows.length})}
  };
}
beforeEach(()=>{
  mockKind='friend_split';mockViewer='owner';mockPause=undefined;mockCache.clear();
  invalidateFriendsSummaryCache();useContactsStore.getState().clearContacts();
});
test.each([['fresh',0,0],['outsider',0,0],['actual',1,-50000],['owner',1,50000]] as const)(
 'QA-21 %s receives only their own balance',async(uid,n,amount)=>{
  mockViewer=uid;
  const result=await fetchFriendsSummaryApi(uid);
  expect(result.friends).toHaveLength(n);
  expect(result.netOverallPaise).toBe(amount);
});
test.each(['profile_id','user_id'])('Expense resolves the correct profile photo via %s',async(field)=>{
  const original=roster[1];
  try {
    roster[1]={...original,profile_id:undefined,[field]:photoId};
    const result=await fetchFriendsSummaryApi('owner');
    expect(result.friends[0]).toMatchObject({profileId:photoId,avatarUrl:photoUrl});
  } finally { roster[1]=original; }
});
test('no role, phone, conflicting identity, duplicate or invitation substitutes for membership',()=>{
  const member=roster[0];
  for(const rows of [[{...member,phone_number:'0000000001'}],[{...member,user_id:'outsider'}],
    [{...member,profile_id:'outsider',status:'invited' as const}],
    [{...member,profile_id:'outsider'},{...roster[1],user_id:'outsider'}]]){
    expect(confirmedViewer(rows,'outsider')).toBeUndefined();
  }
});
test('a legacy cache and a stale local trip cannot create a friend on a fresh login',async()=>{
  mockViewer='outsider';
  mockCache.set('@splityourtrip_friends_summary_outsider',JSON.stringify({friends:[{id:'stale',name:'Former'}]}));
  mockCache.set('@splityourtrip_local_trips_outsider',JSON.stringify([{id:'t',created_by:'owner',friend_id:'outsider'}]));
  const seen:number[]=[];
  const stop=useContactsStore.subscribe(s=>seen.push(s.contacts.length));
  try {await useContactsStore.getState().fetchFriendsSummary('outsider');} finally {stop()}
  expect(seen.some(n=>n>0)).toBe(false);
  expect(useContactsStore.getState().contacts).toHaveLength(0);
});
test('a response arriving after sign-out cannot repopulate the new account',async()=>{
  let release!:()=>void;
  mockPause=new Promise(resolve=>{release=resolve});
  const request=useContactsStore.getState().fetchFriendsSummary('owner');
  for(let i=0;i<10;i++) await Promise.resolve();
  useContactsStore.getState().clearContacts();
  mockViewer='fresh';
  release();await request;
  expect(useContactsStore.getState().contacts).toHaveLength(0);
  expect(useContactsStore.getState().friendsSummary.netOverallPaise).toBe(0);
});
test('same display name never copies an unrelated phone or chat',async()=>{
  useContactsStore.setState({contacts:[{
    id:'unrelated',profileId:'unrelated',name:'Participant',phoneNumber:'0000000022',
    defaultTripId:'foreign',isRegistered:true
  }]});
  await useContactsStore.getState().fetchFriendsSummary('owner');
  const friend=useContactsStore.getState().contacts[0];
  expect(friend.profileId).toBe('actual');
  expect(friend.phoneNumber).toBeFalsy();
  expect(friend.defaultTripId).toBe('t');
});
test('a verified account cache survives offline while a foreign marker is rejected',async()=>{
  const key='@splityourtrip_friends_summary_owner';
  const cached={friends:[{id:'a',name:'Offline'}],netOverallPaise:50000};
  const sb=require('../src/lib/supabase').supabase;
  const previous=sb.from;
  try {
    sb.from=()=>{throw Error('simulated offline')};
    mockCache.set(key,JSON.stringify({...cached,verifiedFor:'different'}));
    expect((await fetchFriendsSummaryApi('owner')).friends).toHaveLength(0);
    mockCache.set(key,JSON.stringify({...cached,directOnly:true,verifiedFor:'owner'}));
    expect((await fetchFriendsSummaryApi('owner',{forceRefresh:true})).friends).toHaveLength(1);
  } finally {sb.from=previous}
});

test.each(['trip','group','personal'])('a two-person %s named Split with Participant contributes no direct debt',async kind=>{
  mockKind=kind;
  const summary=await fetchFriendsSummaryApi('owner');
  expect(summary.friends).toEqual([]);
  expect(summary.netOverallPaise).toBe(0);
});
