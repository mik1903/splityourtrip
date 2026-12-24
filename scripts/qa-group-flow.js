// Isolated simulator entry. No router session, Supabase or financial writes.
import React from 'react';
import {registerRootComponent} from 'expo';
import {SafeAreaProvider} from 'react-native-safe-area-context';
import StandardBottomSheet from '../src/components/StandardBottomSheet';
import {SafeAreaView,Text,Button} from 'react-native';
import GroupPlanner from '../src/components/GroupPlanner';
const people=['Alex','Bea','Cal','Dee','Eve','Flo'].map((display_name,i)=>({id:String(i),display_name}));
const polls=[{id:'p',question:'Goa this weekend?',votes:{1:true,2:true,3:true,4:true,5:false}}];
let result='';
const choices=[];
async function request(action,{answer,poll,title,roster,labels,multi,selected}){
  if(action==='post_choice')choices.unshift({id:String(choices.length),question:title,options:labels,multiple:multi,votes:{}});
  if(action==='pick')choices.find(p=>p.id===poll).votes[0]=selected;
  if(action==='ask') polls.unshift({id:String(polls.length),question:title,votes:{}});
  if(action==='vote') polls.find(p=>p.id===poll).votes[0]=answer;
  if(action==='create'){
    result=title+' · '+people.filter(p=>roster.includes(p.id)).map(p=>p.display_name).join(', ');
    return {trip:'sample'};
  }
  return {me:'0',polls:[...polls],choices:[...choices]};
}
function Fixture(){
  const [created,setCreated]=React.useState('');
  const open=React.useCallback(id=>{if(id==='sample')setCreated(result)},[]);
  const [visible,setVisible]=React.useState(true);
  const close=React.useCallback(()=>setVisible(false),[]);
  return <SafeAreaProvider><SafeAreaView style={{flex:1,backgroundColor:'white'}}>
    <Text style={{padding:10}}>Local QA · {created||'Six members'}</Text>
    <Button title="Poll" onPress={()=>setVisible(true)}/>
    <StandardBottomSheet visible={visible} onClose={close} scrollable={false}
      sheetStyle={{maxWidth:640,width:'100%',alignSelf:'center',paddingHorizontal:0,paddingTop:4}}
      contentStyle={{flexShrink:1}}>
    <GroupPlanner compose close={close} id="test" active people={people} myId="0" trips={[]} request={request} open={open}/>
  </StandardBottomSheet></SafeAreaView></SafeAreaProvider>
}
registerRootComponent(Fixture);
