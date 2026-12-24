// Simulator-only QA. Use three newly provisioned synthetic identities.
// Passwords entered at runtime. No session persisted to app storage.
import React,{useState,useCallback} from 'react';
import {SafeAreaView,Text,TextInput,Button,View,Keyboard} from 'react-native';
import {registerRootComponent} from 'expo';
import 'react-native-url-polyfill/auto';
import {createClient} from '@supabase/supabase-js';
import GroupPlanner from '../src/components/GroupPlanner';
import {formatCurrencyAmount} from '../src/services/currency';

const names=['Alex','Bea','Cal'];
const url=process.env.EXPO_PUBLIC_SUPABASE_URL;
const clients=names.map((_,i)=>createClient(url,process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
 {auth:{storageKey:'qa-live-'+i,persistSession:false,autoRefreshToken:false,detectSessionInUrl:false}}));
const users=[],owner=clients[0];
let group,roster,trip,base,dm,bill;
async function read(q,label){
 const {data,error}=await q;
 if(error)throw Error(label+' '+error.code+' '+error.message.slice(0,110));
 return data;
}
async function init(passwords){
 if(url!=='https://hpjizujbzvwkxvfsoqqd.supabase.co')throw Error('project');
 for(let i=0;i<3;i++){
  const email='syt.qa.22dec.'+names[i].toLowerCase()+'@example.com';
  const {user}=await read(clients[i].auth.signInWithPassword({email,password:passwords[i]}),'login '+i);
  if(user.email!==email)throw Error('identity');
  users[i]=user.id;
  const prof=await read(clients[i].from('profiles').select('id').eq('id',user.id),'profile');
  if(!prof.length)await read(clients[i].from('profiles').insert({id:user.id,full_name:names[i]}),'profile create');
 }
 const existing=await read(owner.from('trips').select('id').eq('created_by',users[0]).eq('name','QA Circle 22D'),'lookup');
 group=existing[0]?.id||(await read(owner.from('trips').insert({name:'QA Circle 22D',created_by:users[0],trip_type:'group',currency:'INR',status:'active'}).select('id').single(),'group')).id;
 roster=await read(owner.from('trip_members').select('*').eq('trip_id',group),'roster');
 if(!roster.length)roster=await read(owner.from('trip_members').insert(names.map((display_name,i)=>({trip_id:group,display_name,profile_id:users[i],user_id:users[i],status:'accepted',role:i?'member':'admin',is_guest:false}))).select('*'),'members');
 if(roster.length!==3||!users.every(u=>roster.some(m=>m.profile_id===u)))throw Error('unexpected roster');
}
async function verify(report){
 const details=await read(owner.from('trips').select('*').eq('id',trip).single(),'child');
 if(details.parent_group_id!==group||details.trip_type!=='trip')throw Error('parent');
 const members=await read(clients[1].from('trip_members').select('*').eq('trip_id',trip),'child roster');
 const [a,b]=users.map(u=>members.find(m=>m.profile_id===u));
 if(!a||!b||members.length!==2||members.some(m=>roster.some(r=>r.id===m.id)))throw Error('wrong selection');
 const mine=await read(clients[2].from('trip_members').select('id').eq('trip_id',trip).eq('profile_id',users[2]),'Cal');
 if(mine.length)throw Error('Cal included');
 report('Roster Alex + Bea only');
 const tripBills=async id=>read(owner.from('expenses').select('id,amount').eq('trip_id',id),'bills');
 if(!bill){
  const prev=await tripBills(trip);
  bill=prev[0]?.id||(await read(owner.from('expenses').insert({trip_id:trip,description:'QA dinner',amount:20000,paid_by:users[0],created_by:users[0],merchant_name:JSON.stringify({payer_id:a.id}),currency:'INR',split_type:'equal',payment_mode:'cash',category:'Food'}).select('id').single(),'expense')).id;
 }
 const splits=await read(owner.from('expense_splits').select('amount').eq('expense_id',bill),'shares');
 if(!splits.length)await read(owner.from('expense_splits').insert([a,b].map(m=>({expense_id:bill,profile_id:m.profile_id,member_id:m.id,amount:10000,share_amount:10000,share_type:'equal'}))),'split');
 const expected={[a.id]:10000,[b.id]:-10000},close=(i,e)=>clients[i].rpc('close_group_trip',{target:trip,expected:e});
 const denied=await close(1,expected);
 if(!denied.error?.message.includes('Admin required'))throw Error('admin check '+denied.error?.message);
 if(details.status!=='settled'){
  if(!(await close(0,{})).error)throw Error('stale snapshot');
  if(await read(close(0,expected),'close')!==1)throw Error('request count');
 }
 if(await read(close(0,expected),'retry')!==0)throw Error('retry');
 const pair=await read(clients[1].from('trips').select('id').eq('trip_type','friend_split').eq('created_by',users[1]).eq('friend_id',users[0]).single(),'DM');
 dm=pair.id;
 const messages=async(i,id)=>read(clients[i].from('trip_messages').select('message').eq('trip_id',id),'messages');
 for(const i of [0,1]){
  const msgs=await messages(i,dm);
  if(msgs.length!==1||JSON.parse(msgs[0].message).amount_paise!==10000)throw Error('reminder');
 }
 if((await tripBills(group)).length||(await tripBills(dm)).length||(await tripBills(trip)).length!==1)throw Error('copied debt');
 const other=await clients[2].from('trip_messages').select('id',{head:true,count:'exact'}).eq('trip_id',dm);
 const otherBill=await clients[2].from('expenses').select('id',{head:true,count:'exact'}).eq('trip_id',trip);
 report('Alex + Bea only. Admin and stale checks passed. One '+formatCurrencyAmount(10000,'INR')+' reminder. Retry 0. Group and DM bills 0. Cal counts DM '+other.count+' bills '+otherBill.count);
}
function Live(){
 const [current,setCurrent]=useState(-1),[text,setText]=useState(''),[status,report]=useState('QA login'),[selected,select]=useState('');
 const request=useCallback(async(action,p)=>{
   try{
    const data=await read(clients[current].rpc('group_plan',{g:group,action,...p}),action);
    report(names[current]+' '+action+' OK');
    return data;
   }catch(e){report(e.message);throw e}
 },[current]);
 const open=useCallback(id=>{if(id!==group){trip=id;select(id);report('Trip created')}},[]);
 return <SafeAreaView style={{flex:1,backgroundColor:'white'}}>
   <Text style={{color:'black',padding:8}}>Live QA · {status}</Text>
   {current<0?<View><TextInput accessibilityLabel="QA credentials" secureTextEntry autoCapitalize="none" autoCorrect={false} style={{height:54,color:'black',backgroundColor:'#eeeeee'}} value={text} onChangeText={setText}/>
   <Button title={'Connect '+text.length} onPress={async()=>{Keyboard.dismiss();try{report('Connecting');await init(text.split('|'));setText('');setCurrent(0)}catch(e){report(e.message)}}}/></View>:<>
   <View style={{flexDirection:'row',justifyContent:'space-around'}}>{names.map((n,i)=><Button key={n} title={n} onPress={()=>setCurrent(i)}/>)}{selected?<Button title="Verify" onPress={()=>verify(report).catch(e=>report(e.message))}/>:null}</View>
   <GroupPlanner key={current} id={group} active people={roster} myId={roster.find(m=>m.profile_id===users[current]).id} trips={[]} request={request} open={open}/>
   </>}
 </SafeAreaView>;
}
registerRootComponent(Live);
