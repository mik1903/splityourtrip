import PrivateImage from './PrivateImage';
import React, { useCallback, useMemo, useState } from 'react';
import { Alert, FlatList, Image, Pressable, Text, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { useContactsStore, FriendContact } from '../features/contacts/useContactsStore';
import { useTripStore } from '../features/trips/useTripStore';
import { useAuthStore } from '../features/auth/useAuthStore';
import { ledgerKind } from '../services/tripIdentity';
import { searchContacts } from '../services/contactSearch';
import { formatCurrencyAmount } from '../services/currency';
import { useResponsive } from '../theme/responsive';
import { useTheme } from '../theme/useThemeStore';

const filters = ['All','Groups','Trips','Friends'] as const;
type Row = { key:string; name:string; detail:string; icon:keyof typeof Ionicons.glyphMap; photo?:string|null; open:()=>void };

function DirectoryAvatar({photo,icon}:Pick<Row,'photo'|'icon'>) {
  const {colors:c}=useTheme();
  const {scaleFont}=useResponsive();
  const [failed,setFailed]=useState(false);
  const uri=photo?.trim();
  const emoji=uri?.startsWith('emoji:') ? uri.slice(6).trim() : '';
  const radius=icon==='person-outline'||icon==='wallet-outline'?22:15;
  return <View accessible={false} style={{width:44,height:44,borderRadius:radius,
    backgroundColor:c.card,alignItems:'center',justifyContent:'center',overflow:'hidden'}}>
    {emoji ? <Text numberOfLines={1} allowFontScaling={false} style={{fontSize:scaleFont(23)}}>{emoji}</Text>
      : uri && !failed && !uri.startsWith('emoji:') ?
        <PrivateImage accessible={false} source={{uri}} resizeMode="cover" onError={()=>setFailed(true)}
          style={{width:44,height:44,borderRadius:radius}}/>
      : <Ionicons name={icon} size={22} color={c.primary}/>}
  </View>;
}

export default function ExpenseDirectory({create,join}:{create:(kind:'group'|'trip')=>void;join:()=>void}) {
  const router = useRouter();
  const { colors:c } = useTheme();
  const { scaleFont,isSmall } = useResponsive();
  const {user,profile} = useAuthStore();
  const {trips,fetchTrips,findOrCreateFriendSplitTrip,getOrCreatePersonalTrip,setVoiceModalOpen} = useTripStore();
  const {contacts,deviceContacts,initContacts,hasPermission,fetchFriendsSummary,subscribeFriendsRealtime} = useContactsStore();
  const [filter,setFilter] = useState<typeof filters[number]>('All');
  const [query,setQuery] = useState('');
  const [refreshing,setRefreshing] = useState(false);
  const busy = React.useRef(false);
  useFocusEffect(useCallback(()=>{
    void initContacts();
    if (!user?.id) return;
    void fetchFriendsSummary(user.id);
    return subscribeFriendsRealtime(user.id);
  },[user?.id,initContacts,fetchFriendsSummary,subscribeFriendsRealtime]));
  const openPerson = useCallback(async(contact?:FriendContact)=>{
    if (busy.current) return;
    busy.current=true;
    try {
      const t=await (contact?findOrCreateFriendSplitTrip(contact):getOrCreatePersonalTrip());
      if (!t || ledgerKind(t)!==(contact?'friend_split':'personal')) throw new Error();
      router.push(`/trip/${t.id}`);
    } catch { Alert.alert('Could not open expenses','Try again after syncing.'); }
    finally { busy.current=false; }
  },[router,findOrCreateFriendSplitTrip,getOrCreatePersonalTrip]);
  const rows=useMemo(()=>{
    const list:Row[]=[];
    const q=query.trim().toLowerCase();
    if(filter==='All' && 'personal expenses'.includes(q)) list.push({key:'personal',name:'Personal expenses',detail:'Only you',icon:'wallet-outline',photo:profile?.avatar_url,open:()=>openPerson()});
    for(const t of trips){
      const kind=ledgerKind(t);
      if(!['group','trip'].includes(kind) || !t.name.toLowerCase().includes(q)) continue;
      const group=kind==='group';
      if(filter!=='All' && filter!==(group?'Groups':'Trips')) continue;
      const parent=trips.find(g=>g.id===t.parent_group_id);
      list.push({key:t.id,name:t.name,icon:group?'people-outline':'airplane-outline',photo:t.image_url,
        detail:[group?'Group':'Trip',parent?.name,t.status!=='active'?t.status:null].filter(Boolean).join(' · '),
        open:()=>router.push(`/trip/${t.id}`)});
    }
    if(filter==='All'||filter==='Friends'){
      for(const f of searchContacts(contacts,deviceContacts,query)){
        const net=f.netBalancePaise||0;
        const money=net? (net>0?'Owes you ': 'You owe ')+formatCurrencyAmount(Math.abs(net),profile?.currency||'INR'):'';
        list.push({key:'person:'+f.id,name:f.name,photo:f.avatarUrl,detail:[f.defaultTripId?'Friend':'Contact',f.phoneNumber,money].filter(Boolean).join(' · '),icon:'person-outline',open:()=>openPerson(f)});
      }
    }
    return list;
  },[trips,contacts,deviceContacts,query,filter,openPerson,profile?.currency,profile?.avatar_url,router]);
  const button=(label:string,action:()=>void,active=false)=>(
    <Pressable key={label} accessibilityRole="button" accessibilityState={{selected:active}} onPress={action}
      style={{backgroundColor:active?c.primary:c.card,borderRadius:16,paddingHorizontal:isSmall?9:13,paddingVertical:10}}>
      <Text style={{color:active?c.textOnSilver:c.text,fontSize:scaleFont(13),fontWeight:'600'}}>{label}</Text>
    </Pressable>);
  return <FlatList data={rows} keyboardShouldPersistTaps="handled" keyExtractor={r=>r.key}
    contentContainerStyle={{ maxWidth:840,width:'100%',alignSelf:'center',padding:14,paddingBottom:130 }}
    refreshing={refreshing} onRefresh={async()=>{setRefreshing(true);try{await Promise.all([fetchTrips(user?.id,true),fetchFriendsSummary(user?.id),initContacts()]);}finally{setRefreshing(false);}}}
    ListHeaderComponent={<View style={{gap:12,marginBottom:16}}>
      <View style={{flexDirection:'row',gap:7,alignItems:'center'}}>
        <TextInput accessibilityLabel="Search expenses and contacts" placeholder="Search groups, trips or contacts" placeholderTextColor={c.textMuted}
          clearButtonMode="while-editing" value={query} onChangeText={setQuery} style={{flex:1,backgroundColor:c.card,borderRadius:14,padding:13,color:c.text,fontSize:scaleFont(14)}}/>
        <Pressable accessibilityLabel="Voice expense" onPress={()=>setVoiceModalOpen(true)} style={{padding:9}}><Ionicons name="mic-outline" color={c.primary} size={24}/></Pressable>
      </View>
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>{filters.map(f=>button(f,()=>setFilter(f),filter===f))}</View>
      <View style={{flexDirection:'row',flexWrap:'wrap',gap:6}}>
        {filter==='Friends'?button('Manage friends & settle',()=>router.push('/(tabs)/friends')):<>
          {button('+ Group',()=>create('group'))}{button('+ Trip',()=>create('trip'))}{button('Join by code',join)}
        </>}
        {!hasPermission && (filter==='Friends'||!!query) && button('Allow contacts',()=>void initContacts(true))}
      </View>
    </View>}
    ListEmptyComponent={<Text style={{color:c.textSecondary,padding:20}}>{query?'No matches':'Nothing here yet'}</Text>}
    renderItem={({item})=><Pressable onPress={item.open} accessibilityRole="button" style={{flexDirection:'row',alignItems:'center',gap:13,paddingVertical:14,borderBottomWidth:0.5,borderColor:c.border}}>
      <DirectoryAvatar key={refreshing?'refresh':item.photo} photo={item.photo} icon={item.icon}/>
      <View style={{flex:1,gap:5}}><Text numberOfLines={2} style={{color:c.text,fontSize:scaleFont(16),fontWeight:'600'}}>{item.name}</Text>
        <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72} style={{color:c.textSecondary,fontSize:scaleFont(13)}}>{item.detail}</Text></View>
      <Ionicons name="chevron-forward" size={16} color={c.textMuted}/>
    </Pressable>}/>;
}
