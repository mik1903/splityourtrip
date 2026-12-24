import React from 'react';
import {Stack, useLocalSearchParams} from 'expo-router';
import {useIsFocused} from '@react-navigation/native';
import {useTripStore} from '../../../src/features/trips/useTripStore';
import GroupPlanningPanel from '../../../src/components/GroupPlanningPanel';

// Preserve deep links from Requests. Group chat opens the same panel in its sheet.
export default function GroupPlan(){
  const {id}=useLocalSearchParams<{id:string}>();
  const focused=useIsFocused();
  const title=useTripStore(s=>s.trips.find(t=>t.id===id)?.name);
  return <>
    <Stack.Screen options={{headerShown:true,title:title||'Group',headerBackTitle:'Back'}}/>
    {focused && <GroupPlanningPanel id={id}/>}
  </>;
}
