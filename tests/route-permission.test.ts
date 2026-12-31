import {canEditRoute} from '../src/services/tripIdentity';
import {useTripStore} from '../src/features/trips/useTripStore';
import type {Trip, TripMember, TripRouteStop} from '../src/types/database';

const mockCache=new Map<string,string>();
let mockUser='admin';
let mockRoute:TripRouteStop[]=[];
let mockUpdates=0;
jest.mock('react-native',()=>({}));
jest.mock('expo-location',()=>({}));
jest.mock('../src/lib/storage',()=>({AppStorage:{
  getItem:async (k:string)=>mockCache.get(k)??null,
  setItem:async (k:string,v:string)=>{mockCache.set(k,v);},
}}));
// Row level security returns no error for a member's update. It just changes zero rows.
jest.mock('../src/lib/supabase',()=>({isSupabaseConfigured:true,supabase:{from:()=>{
  let change:{route_stops:TripRouteStop[]}|undefined;
  const query={
    select:()=>query, eq:()=>query,
    update:(value:{route_stops:TripRouteStop[]})=>{change=value;return query;},
    single:async()=>({data:{route_stops:mockRoute,updated_at:'2026-01-01T00:00:00Z'},error:null}),
    maybeSingle:async()=>{
      mockUpdates++;
      if(mockUser!=='admin')return {data:null,error:null};
      mockRoute=change!.route_stops;
      return {data:{id:'trip'},error:null};
    },
  };
  return query;
}}}));
jest.mock('../src/features/auth/useAuthStore',()=>({useAuthStore:{getState:()=>({user:{id:mockUser},profile:{id:mockUser}})}}));
jest.mock('../src/features/contacts/useContactsStore',()=>({}));
jest.mock('../src/services/imageUpload',()=>({}));
jest.mock('../src/services/chatOutboxService',()=>({chatOutbox:{onMessageSent:jest.fn()}}));
jest.mock('../src/services/pushNotificationService',()=>({}));
jest.mock('../src/services/blockService',()=>({}));

const id='33333333-3333-4333-8333-333333333333';
const stop=(name:string,order:number):TripRouteStop=>({id:name,name,order,latitude:28.6,longitude:77.2});
const saved=[stop('Red Fort',0)], next=[...saved,stop('India Gate',1)];
const shown=()=>useTripStore.getState().trips[0].route_stops;

beforeEach(()=>{
  mockCache.clear(); mockRoute=saved; mockUpdates=0;
  const trip={id,name:'Trip',status:'active',created_by:'admin',route_stops:saved} as Trip;
  useTripStore.setState({trips:[trip],activeTrip:trip});
});

test('a member stop the server refuses is never shown or cached as saved',async()=>{
  mockUser='member';
  await expect(useTripStore.getState().changeRoute(id,{base:saved,replace:next})).rejects.toThrow(/confirm/);
  expect(mockUpdates).toBeGreaterThan(0);
  expect(shown()).toEqual(saved);
  expect(useTripStore.getState().activeTrip?.route_stops).toEqual(saved);
  expect([...mockCache.values()].join()).not.toContain('India Gate');
});

test('an admin stop is saved on the server and shown',async()=>{
  mockUser='admin';
  await useTripStore.getState().changeRoute(id,{base:saved,replace:next});
  expect(mockRoute).toEqual(next);
  expect(shown()).toEqual(next);
});

test('only a known regular member loses the route editor',()=>{
  const viewer=(role:TripMember['role'])=>({id:'m',trip_id:id,display_name:'Viewer',role}) as TripMember;
  const trip={created_by:'creator'};
  expect(canEditRoute(trip,viewer('member'),'someone')).toBe(false);
  expect(canEditRoute(trip,viewer('admin'),'someone')).toBe(true);
  expect(canEditRoute(trip,viewer('member'),'creator')).toBe(true);
  expect(canEditRoute(trip,undefined,'someone')).toBe(true);
});
