import React,{createContext,useCallback,useContext,useEffect,useRef,useState} from 'react';
import {AppState} from 'react-native';
import {Action,Execute,readInbox,RequestItem} from './inbox';

export function useInboxData(viewer:string,execute:Execute) {
  const [items,setItems]=useState<RequestItem[]>([]);
  const [loading,setLoading]=useState(false);
  const [error,setError]=useState(false);
  const pending=useRef(false);
  const alive=useRef(true);
  const run=useCallback(async(action:Action='list',item?:RequestItem)=>{
    if(!viewer||pending.current)return false;
    pending.current=true;
    setLoading(true);
    try {
      const next=readInbox(await execute(action,item),viewer);
      if(!alive.current)return false;
      setItems(next);
      setError(false);
      return true;
    } catch {
      if(alive.current)setError(true);
      return false;
    } finally {
      pending.current=false;
      if(alive.current)setLoading(false);
    }
  },[viewer,execute]);
  useEffect(()=>{
    alive.current=true;
    const refresh=()=>{if(AppState.currentState==='active')void run()};
    void run();
    const timer=setInterval(refresh,60000);
    const sub=AppState.addEventListener('change',refresh);
    return ()=>{alive.current=false;clearInterval(timer);sub.remove()};
  },[run]);
  const count=items.filter(r=>r.bucket==='todo').length;
  return {items,loading,error,run,count};
}
type Inbox=ReturnType<typeof useInboxData>;
const Context=createContext<Inbox|null>(null);
export const InboxProvider=Context.Provider;
export function useInbox(){
  const value=useContext(Context);
  if(!value)throw Error('Missing inbox provider');
  return value;
}
