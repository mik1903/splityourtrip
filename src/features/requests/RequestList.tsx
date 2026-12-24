import React,{useState} from 'react';
import {ActivityIndicator,FlatList,Modal,Pressable,SafeAreaView,ScrollView,Text,View} from 'react-native';
import {Ionicons} from '@expo/vector-icons';
import {formatCurrencyAmount} from '../../services/currency';
import {useResponsive} from '../../theme/responsive';
import {useTheme} from '../../theme/useThemeStore';
import {Action,Bucket,RequestItem,destination} from './inbox';
import type {useInboxData} from './useInbox';

const tabs={todo:'To do',sent:'Sent',done:'Done'};
const clamp={numberOfLines:1,adjustsFontSizeToFit:true,minimumFontScale:0.72};
const content={width:'100%',maxWidth:840,alignSelf:'center',padding:16,paddingBottom:110} as const;
function age(date:string|null){
  if(!date)return '';
  const minutes=Math.floor((Date.now()-Date.parse(date))/60000);
  if(!Number.isFinite(minutes))return '';
  if(minutes<1)return 'Now';
  if(minutes<60)return minutes+' min';
  if(minutes<1440)return Math.floor(minutes/60)+' hr';
  return Math.floor(minutes/1440)+' d';
}

export default function RequestList({inbox,open}:{inbox:ReturnType<typeof useInboxData>;open:(url:ReturnType<typeof destination>)=>void}){
  const {colors:c,isDark}=useTheme();
  const {scaleFont:font,isSmall}=useResponsive();
  const [tab,setTab]=useState<Bucket>('todo');
  const [selected,select]=useState<string|null>(null);
  const {items,count,loading,error,run}=inbox;
  const current=items.find(x=>x.id===selected);
  const accent=isDark?'#FF9A97':c.secondary;
  const title={fontSize:font(18),fontWeight:'700',color:c.text} as const;
  const secondary={fontSize:font(14),color:c.textSecondary};
  const center={textAlign:'center'} as const;
  const retry=()=>void run();
  const exit=()=>select(null);
  const perform=async(action:Action)=>{
    if(current && await run(action,current))exit();
  };
  const button=(label:string,press:()=>void,plain=false,disabled=false)=>(
    <Pressable accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={press}
      style={({pressed})=>({minHeight:44,justifyContent:'center',paddingVertical:10,paddingHorizontal:12,
        borderRadius:13,backgroundColor:plain?'transparent':c.primary,opacity:disabled?0.5:pressed?0.76:1})}>
      <Text style={[center,{fontSize:font(15),fontWeight:'700',color:plain?accent:isDark?c.textOnSilver:'white'}]}>{label}</Text>
    </Pressable>);
  function describe(x:RequestItem){
    if(x.kind==='poll')return {tag:'Group poll',heading:x.question,summary:x.name+' · '+x.votes+' of '+x.members+' voted',
      color:isDark?'#9FC7FF':'#285F99',cta:x.state==='open'?'Vote now':'View poll',initial:x.name};
    if(x.kind==='invite')return {tag:x.group?'Group invite':'Trip invite',heading:x.peer+' invited you',summary:x.name,
      color:isDark?'#98DFC7':'#256552',cta:x.bucket==='todo'?'Review invite':'View invite',initial:x.peer};
    const money=formatCurrencyAmount(x.amount,x.currency);
    const heading=x.kind==='claim'?(x.outgoing?'You reported a payment of '+money:x.peer+' reported a payment of '+money)
      :x.outgoing?'You requested '+money+' from '+x.peer:x.peer+' requested '+money;
    return {tag:x.kind==='settlement'?'Trip settlement':x.kind==='claim'?'Payment confirmation':'Payment request',
      heading,summary:x.name+(x.kind==='settlement'?' · Trip closed':''),color:accent,cta:x.kind==='claim'?'Review payment':'View request',initial:x.peer};
  }
  const avatar=(x:RequestItem,size:number)=>{
    const {color,initial}=describe(x);
    return <View style={{width:size,height:size,borderRadius:size/2,backgroundColor:color+'22',alignItems:'center',justifyContent:'center'}}>
      <Text {...clamp} style={{color,fontWeight:'700',fontSize:font(size*0.4)}}>{Array.from(initial.trim())[0]?.toUpperCase()||'?'}</Text>
    </View>;
  };
  const warning=error?<View style={{padding:12,marginVertical:10,borderRadius:14,backgroundColor:c.card}}>
    <Text style={[secondary,center]}>Couldn’t refresh requests. Check your connection and retry.</Text>
    {button('Retry',retry,true,loading)}</View>:null;
  function detail(x:RequestItem){
    const info=describe(x);
    const go=(settle=false)=>{exit();open(destination(x,settle))};
    const act=(label:string,a:Action,plain=false)=>button(label,()=>void perform(a),plain,loading||error);
    const line=(key:string,value:string)=><View style={{flexDirection:'row',gap:10,alignItems:'center'}}>
      <Text style={[secondary,{flex:1}]}>{key}</Text>
      <Text {...clamp} style={{maxWidth:'60%',color:c.text,fontSize:font(16),fontWeight:'600'}}>{value}</Text>
    </View>;
    return <SafeAreaView style={{flex:1,backgroundColor:c.background}}>
      <ScrollView contentContainerStyle={[content,{gap:18}]}>
        <View style={{flexDirection:'row',alignItems:'center'}}>
          <Pressable accessibilityLabel="Back" accessibilityRole="button" onPress={exit} style={{padding:10}}>
            <Ionicons name="chevron-back" size={24} color={c.text}/></Pressable>
          <Text style={[title,center,{flex:1,marginRight:44}]}>{info.tag}</Text>
        </View>
        <View style={{alignItems:'center',gap:13,marginVertical:12}}>
          {avatar(x,68)}
          <Text style={[title,center]}>{'amount' in x?(x.kind==='claim'?(x.outgoing?'You reported a payment':x.peer+' reported a payment'):
            x.outgoing?'You requested from '+x.peer:x.peer+' requested'):info.heading}</Text>
          {'amount' in x&&<Text {...clamp} style={{fontSize:font(46),fontWeight:'700',color:c.text}}>{formatCurrencyAmount(x.amount,x.currency)}</Text>}
          <Text style={[secondary,center]}>{info.summary}</Text>
        </View>
        {warning}
        {x.kind==='poll'?<>
          <Text style={[secondary,center]}>{x.state==='closed'?'Poll closed':x.state==='open'?'Are you coming?':'You voted '+x.state}</Text>
          {x.state!=='closed'&&<>{act('Yes, I’m coming','yes')}{act('No, I can’t make it','no',true)}</>}
          {button('Open group',()=>go(),true)}
        </>:x.kind==='invite'?<>
          {x.state==='invited'?<>{act('Accept invitation','accept')}{act('Decline invitation','decline',true)}</>:
          <><Text style={[secondary,center]}>Invitation {x.state}</Text>{x.state==='accepted'&&button(x.group?'Open group':'Open trip',()=>go())}</>}
        </>:<>
          <View style={{padding:20,gap:18,backgroundColor:c.card,borderRadius:18}}>
            <Text style={title}>{x.kind==='settlement'?'Settlement details':'Payment details'}</Text>
            {line(x.kind==='settlement'?'Trip':'Conversation',x.name)}
            {line(x.kind==='settlement'?(x.outgoing?'Owed by':'Owed to'):(x.outgoing?'To':'From'),x.peer)}
            {x.kind==='settlement'&&line(x.state==='settled'?'Settled amount':'Remaining balance',formatCurrencyAmount(x.amount,x.currency))}
            <View style={{height:1,backgroundColor:c.border}}/>
            {line('Status',x.state==='filed'?'Filed · unverified':x.state==='pending'?'Pending':x.state)}
          </View>
          {x.kind==='settlement'?<>
            <Text style={[secondary,center]}>This balance stays in the trip. Your personal balance stays the same.</Text>
            {button(x.outgoing||x.state==='settled'?'View trip balances':'Settle '+formatCurrencyAmount(x.amount,x.currency)+' in '+x.name,()=>go(true),false,error)}
            {button('View original trip',()=>go(),true)}
          </>:button(x.kind==='claim'&&!x.outgoing&&x.state==='pending'?'Review in chat':'Open conversation',()=>go())}
          {x.state==='pending'&&<>{act('Move to Done','file',true)}
            <Text style={[secondary,center]}>Filing only changes your list. It doesn’t record a payment.</Text></>}
          {x.state==='filed'&&act('Restore request','restore',true)}
        </>}
        {button('Back to requests',exit,true)}
      </ScrollView>
    </SafeAreaView>;
  }
  return <View style={{flex:1,backgroundColor:c.background}}>
    <FlatList data={items.filter(x=>x.bucket===tab)} keyExtractor={x=>x.id}
      contentContainerStyle={content} onRefresh={retry} refreshing={loading}
      ListHeaderComponent={<>
        <View style={{backgroundColor:c.card,padding:4,borderRadius:15,flexDirection:'row',flexWrap:'wrap',marginBottom:18}}>
          {(Object.keys(tabs) as Bucket[]).map(k=><Pressable key={k} accessibilityRole="tab" accessibilityState={{selected:k===tab}}
            onPress={()=>setTab(k)} style={{flex:k==='todo'?1.3:1,minHeight:42,justifyContent:'center',borderRadius:12,
              backgroundColor:k===tab?c.primaryLight:'transparent'}}>
            <Text {...clamp} style={[center,{color:k===tab?c.text:c.textSecondary,fontWeight:'600',fontSize:font(14)}]}>
              {tabs[k]}{k==='todo'?' ('+count+')':''}</Text>
          </Pressable>)}
        </View>{warning}</>}
      ListEmptyComponent={loading?<ActivityIndicator color={c.primary}/>:error?null:
        <Text style={[secondary,center,{marginTop:48}]}>{tab==='todo'?'You’re all caught up.':tab==='sent'?'No sent requests yet.':'No completed requests yet.'}</Text>}
      renderItem={({item:x})=>{
        const info=describe(x);
        return <View style={{flexDirection:'row',gap:12,padding:isSmall?12:16,marginBottom:14,backgroundColor:c.card,borderRadius:20}}>
          {avatar(x,isSmall?36:44)}
          <View style={{flex:1,gap:9}}>
            <View style={{flexDirection:'row',flexWrap:'wrap',gap:6,justifyContent:'space-between'}}>
              <Text style={{color:info.color,fontSize:font(12),fontWeight:'700'}}>{info.tag.toUpperCase()}</Text>
              <Text {...clamp} style={{color:c.textSecondary,fontSize:font(12)}}>{age(x.at)}</Text>
            </View>
            <Text style={title}>{info.heading}</Text>
            <Text style={[secondary,{marginBottom:6}]}>{info.summary}{tab==='done'?' · '+x.state:''}</Text>
            {button(tab==='todo'?info.cta:'View details',()=>select(x.id))}
          </View>
        </View>;
      }}/>
    <Modal visible={!!current} animationType="slide" onRequestClose={exit}>
      {current&&detail(current)}
    </Modal>
  </View>;
}
