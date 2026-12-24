import {supabase} from '../../lib/supabase';
import {useAuthStore} from '../auth/useAuthStore';
import {useTripStore} from '../trips/useTripStore';
import type {Execute} from './inbox';

export function requestApi(viewer:string):Execute {
  return async(action,item)=>{
    const check=()=>{
      if(!viewer||useAuthStore.getState().user?.id!==viewer)throw Error('Sign in again');
    };
    check();
    if(action==='yes'||action==='no'){
      if(item?.kind!=='poll')throw Error('Select a poll');
      const {error}=await supabase.rpc('group_plan',{g:item.source,action:'vote',poll:item.id,answer:action==='yes'});
      if(error)throw error;
      action='list';
    }
    check();
    const {data,error}=await supabase.rpc('request_inbox',{action,item_id:action==='list'?null:item?.id});
    if(error)throw error;
    check();
    if(action==='accept'||action==='decline')void useTripStore.getState().fetchTrips(viewer,true).catch(()=>{});
    return data;
  };
}
