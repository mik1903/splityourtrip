import {readInbox,destination,RequestItem} from '../src/features/requests/inbox';
const reminder:RequestItem={kind:'settlement',id:'dm-message',source:'trip-id',name:'Goa',amount:10000,
  peer:'Alex',at:'2026-12-22',currency:'INR',state:'pending',bucket:'todo',outgoing:false};
test('account switches reject a delayed response for another user',()=>{
  expect(()=>readInbox({viewer:'alex',items:[reminder]},'bea')).toThrow();
  expect(()=>readInbox(null,'bea')).toThrow();
});
test('money is positive safe integer paise only',()=>{
  const invalid=[0,-1,12.5,Number.MAX_SAFE_INTEGER+1,'100'].map(amount=>({...reminder,amount}));
  expect(readInbox({viewer:'bea',items:[...invalid,reminder]},'bea')).toEqual([reminder]);
});
test('settlement opens the original ledger and polls open their own group',()=>{
  expect(destination(reminder,true)).toBe('/trip/trip-id/info?tab=settle');
  expect(destination(reminder)).toBe('/trip/trip-id');
  const poll:RequestItem={...reminder,kind:'poll',source:'group-id',members:3,votes:1,question:'Coming?'};
  expect(destination(poll)).toBe('/trip/group-id/plan');
  expect(readInbox({viewer:'bea',items:[poll,{...reminder,at:'2026-12-23'}]},'bea')[0].kind).toBe('settlement');
});
