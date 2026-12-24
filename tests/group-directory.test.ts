import {searchContacts} from '../src/services/contactSearch';
import {ledgerKind} from '../src/services/tripIdentity';

const phoneBook = ['888-555-5512','888-555-1212'].map((phoneNumber,i)=>({
  id:'book'+i,name:'John',phoneNumber,isRegistered:false
}));
test('device-only contacts appear on search, including alternate numbers',()=>{
  expect(searchContacts([],phoneBook,'')).toEqual([]);
  expect(searchContacts([],phoneBook,' JOHN ')).toEqual(phoneBook);
  expect(searchContacts([],phoneBook,'(555) 12')).toEqual(phoneBook);
  expect(searchContacts([],phoneBook,'(555) 1212')).toEqual([phoneBook[1]]);
});
test('matching the phone book preserves the existing conversation and never merges profiles',()=>{
  const friend={...phoneBook[0],id:'profile',profileId:'profile',name:'Jonathan',defaultTripId:'chat'};
  const second={...friend,id:'second',profileId:'second',defaultTripId:'other'};
  expect(searchContacts([friend],phoneBook,'John')).toEqual([friend,phoneBook[1]]);
  expect(searchContacts([friend,second],phoneBook,'5555512')).toEqual([friend,second]);
});
test('typed ledgers cannot be reclassified by their name',()=>{
  for(const trip_type of ['trip','group','friend_split','personal']){
    for(const name of ['Split with John','Personal expenses','Goa']){
      expect(ledgerKind({name,trip_type})).toBe(trip_type);
    }
  }
  expect(ledgerKind({name:'Goa'})).toBe('group');
});
