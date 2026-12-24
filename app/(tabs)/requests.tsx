import React,{useCallback} from 'react';
import {useFocusEffect,useRouter} from 'expo-router';
import RequestList from '../../src/features/requests/RequestList';
import {useInbox} from '../../src/features/requests/useInbox';

export default function Requests(){
  const inbox=useInbox();
  const router=useRouter();
  useFocusEffect(useCallback(()=>{void inbox.run()},[inbox.run]));
  return <RequestList inbox={inbox} open={url=>router.push(url)}/>;
}
