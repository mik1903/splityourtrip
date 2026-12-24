import React,{useEffect,useState,useSyncExternalStore} from 'react';
import {Image,ImageProps,Linking} from 'react-native';
import {supabase,supabaseUrl} from '../lib/supabase';
import {accountEpoch,accountId,onAccountChange} from '../lib/accountScope';
import {allowedLocal,mediaPath} from '../services/mediaPath';

// Signed links are display-only. Never save them in a message, ledger or offline store.
export async function readableMedia(uri:string){
  if(!allowedLocal(uri,accountId()))throw Error('File unavailable');
  const ref=mediaPath(uri,supabaseUrl);
  if(!ref)return uri;
  const epoch=accountEpoch(),viewer=accountId();
  if(!viewer)throw Error('Sign in required');
  const session=(await supabase.auth.getSession()).data.session;
  if(epoch!==accountEpoch()||session?.user.id!==viewer)throw Error('Account changed');
  const {data,error}=await supabase.storage.from(ref.bucket).createSignedUrl(ref.path,180);
  if(epoch!==accountEpoch()||error||!data?.signedUrl)throw Error('File unavailable');
  return data.signedUrl;
}
export async function openPrivateMedia(uri:string){
  const epoch=accountEpoch();
  const url=await readableMedia(uri);
  if(epoch===accountEpoch())await Linking.openURL(url);
}
export function useMediaUri(uri?:string){
  const epoch=useSyncExternalStore(onAccountChange,accountEpoch,accountEpoch);
  const needsLink=uri?.startsWith(supabaseUrl.replace(/\/+$/,'')+'/storage/v1/object/');
  const [loaded,setLoaded]=useState<{uri:string;epoch:number;link:string|null}>();
  useEffect(()=>{
    if(!uri||!needsLink)return;
    let active=true;
    const finish=(link:string|null)=>{if(active&&epoch===accountEpoch())setLoaded({uri,epoch,link})};
    readableMedia(uri).then(finish,()=>finish(null));
    return ()=>{active=false};
  },[uri,epoch,needsLink]);
  if(!needsLink)return uri&&!allowedLocal(uri,accountId())?null:uri;
  return loaded&&loaded.uri===uri&&loaded.epoch===epoch?loaded.link:undefined;
}

export default function PrivateImage(props:ImageProps){
  const source=props.source;
  const single=source&&typeof source==='object'&&!Array.isArray(source)?source:undefined;
  const uri=useMediaUri(single?.uri);
  const onError=React.useRef(props.onError);
  onError.current=props.onError;
  useEffect(()=>{
    if(uri===null)onError.current?.({nativeEvent:{error:'File unavailable'}} as Parameters<NonNullable<ImageProps['onError']>>[0]);
  },[uri,single?.uri]);
  return <Image {...props} source={single?(uri?{...single,uri}:undefined):source}/>;
}
