// Local simulator only. No connected account or remote messages.
import React,{useState} from 'react';
import {SafeAreaProvider,SafeAreaView} from 'react-native-safe-area-context';
import {Text,ScrollView} from 'react-native';
import {registerRootComponent} from 'expo';
import GroupPollMessage from '../src/components/GroupPollMessage';
const members=['Alex','Bea','Cal','Dee'].map((display_name,i)=>({id:String(i),display_name}));
function Demo(){
  const [result,setResult]=useState('');
  const [items,setItems]=useState([
    {id:'1',question:'How should we travel?',options:['Train','Bus'],multiple:true,votes:{1:[0,1]}},
    {id:'2',question:'Who is coming to Goa?',attendance:true,options:['Yes','No'],votes:{1:[0],2:[1]}},
  ]);
  async function submit(action,{poll,roster,title,answer,selected}){
    if(action==='create')setResult(title+' · '+roster.map(i=>members[i].display_name).join(', '));
    setItems(all=>all.map(p=>p.id!==poll?p:action==='create'?{...p,converted:true}:
      {...p,votes:{...p.votes,0:selected||[answer?0:1]}}));
  }
  return <SafeAreaProvider><SafeAreaView style={{flex:1,backgroundColor:'#222630'}}>
    <Text style={{color:'white',margin:15}}>Local QA · {result||'Weekend group'}</Text>
    <ScrollView contentContainerStyle={{padding:12,maxWidth:840,width:'100%',alignSelf:'center'}}>
      {items.map(p=><GroupPollMessage key={p.id} poll={{...p,author:'1'}} me="0" active time="8:15 PM" members={members} submit={submit}/>)}
    </ScrollView>
  </SafeAreaView></SafeAreaProvider>;
}
registerRootComponent(Demo);
