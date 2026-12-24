// Standalone entry only for local simulator testing. No saved app sessions.
import React,{useCallback,useState} from 'react';
import {SafeAreaView,View,Button,Text} from 'react-native';
import {registerRootComponent} from 'expo';
import RequestList from '../src/features/requests/RequestList';
import {useInboxData} from '../src/features/requests/useInbox';
import {activateAccount} from '../src/lib/accountScope';
import {AppStorage} from '../src/lib/storage';
const cacheKey='@splityourtrip_local_details_qa_media_case';
function Session({user}){
  const [scope,setScope]=useState('Checking direct access');
  const [route,setRoute]=useState('');
  const execute=useCallback(async(action,item)=>{
    const response=await fetch('http://127.0.0.1:18747/?user='+user+'&action='+action+'&id='+(item?.id||''),{method:'POST'});
    if(!response.ok)throw Error('QA database');
    const result=await response.json();
    if(result.visibility){
      const {bills,shares,messages,roster}=result.visibility;
      const previous=await AppStorage.getItem(cacheKey);
      await AppStorage.setItem(cacheKey,user);
      const current=await AppStorage.getItem(cacheKey);
      setScope('Files '+result.files+' · Bills '+bills+' · DM '+messages+' · Cache '+(previous||'empty')+' → '+current);
    } else setScope('');
    return result;
  },[user]);
  const inbox=useInboxData(user,execute);
  return <><Text style={{color:'white',textAlign:'center'}}>Requests · {user} · {inbox.count} pending</Text>
    <Text style={{color:'white',textAlign:'center'}}>{scope}</Text>
    {!!route&&<Text style={{color:'white'}}>{route}</Text>}
    <RequestList inbox={inbox} open={setRoute}/></>;
}
function Demo(){
  const [user,setUser]=useState(()=>{activateAccount('qa-Bea');return 'Bea'});
  return <SafeAreaView style={{flex:1,backgroundColor:'#2B2F36'}}>
    <View style={{flexDirection:'row',justifyContent:'space-around'}}>
      {['Alex','Bea','Cal','Dee'].map(name=><Button key={name} title={name} onPress={()=>{activateAccount('qa-'+name);setUser(name)}}/>)}
    </View><Session key={user} user={user}/>
  </SafeAreaView>;
}
registerRootComponent(Demo);
