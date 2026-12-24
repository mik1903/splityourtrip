import {useCallback,useMemo,useRef,useState} from 'react';
import {AppState} from 'react-native';
import {useFocusEffect,useRouter} from 'expo-router';
import {supabase} from '../../lib/supabase';
import {useAuthStore} from '../auth/useAuthStore';
import {useTripStore} from './useTripStore';
import type {TripMessage} from '../../types/database';
import type {ChatPoll} from '../../components/GroupPollMessage';

type History={group:string;me:string;items:ChatPoll[];viewer:string};
export function useGroupPollHistory(group:string|undefined,viewer?:string){
  const router=useRouter();
  const [history,setHistory]=useState<History>();
  const [failed,setFailed]=useState(false);
  const generation=useRef(0);
  const focused=useRef(false);
  const current=useCallback(()=>focused.current&&!!group&&!!viewer&&useAuthStore.getState().user?.id===viewer,[group,viewer]);
  const refresh=useCallback(async()=>{
    if(!current())return;
    const version=++generation.current;
    const {data,error}=await supabase.rpc('group_poll_history',{g:group});
    if(version!==generation.current||!current())return;
    if(error||!data?.me||data.group!==group||!Array.isArray(data.items)){
      if(error?.code==='P0002'||error?.code==='42501')setHistory(undefined);
      setFailed(true);
      return;
    }
    setFailed(false);
    setHistory(prev=>prev?.group===group&&prev.viewer===viewer&&prev.me===data.me&&
      JSON.stringify(prev.items)===JSON.stringify(data.items)?prev:{...data,viewer});
  },[current,group,viewer]);
  useFocusEffect(useCallback(()=>{
    if(!group||!viewer)return;
    focused.current=true;
    void refresh();
    const timer=setInterval(()=>{if(AppState.currentState==='active')void refresh()},20000);
    const sub=AppState.addEventListener('change',state=>{if(state==='active')void refresh()});
    return ()=>{focused.current=false;generation.current++;clearInterval(timer);sub.remove()};
  },[group,viewer,refresh]));
  const submit=useCallback(async(action:string,params:Record<string,unknown>)=>{
    if(!current()||!viewer)throw Error('Account changed');
    const {data,error}=await supabase.rpc('group_poll_plan',{g:group,action,...params});
    if(!current())return;
    void refresh();
    if(error||!data)throw Error('Could not update poll');
    if(action==='create'&&data.trip){
      await useTripStore.getState().fetchTrips(viewer,true);
      if(current())router.push(`/trip/${data.trip}`);
    }
  },[current,group,viewer,refresh,router]);
  const messages=useMemo(()=>{
    if(!group||!history||history.group!==group||history.viewer!==viewer)return [];
    return history.items.map((poll):TripMessage=>({
      id:'group-poll:'+poll.id,trip_id:group,created_at:poll.created_at,sender_id:poll.author,
    }));
  },[group,viewer,history]);
  const byId=useMemo(()=>new Map(messages.map((m,i)=>[m.id,history!.items[i]])),[messages,history]);
  return {messages,byId,me:history?.me,refresh,submit,failed:!!group&&failed};
}
