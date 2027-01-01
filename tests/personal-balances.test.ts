import { describe, expect, jest, test } from '@jest/globals';
import { buildStructuredBalanceItems, fallbackLocalVoiceParser } from '../src/services/voiceAiService';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-file-system/legacy', () => ({}), { virtual: true });
jest.mock('../src/lib/storage', () => ({ AppStorage: { getItem: async () => null } }));

function context(nets: number[], id = 'goa') {
  const balances = nets.map((net_balance, i) => ({
    trip_id: id, member_id: id + i, user_id: ['viewer','a','b','c'][i],
    display_name: ['Owner','Young','Bob','C'][i], net_balance,
  }));
  return { currentUserId:'viewer', trips:[{id,name:id,trip_type:'group',currency:'INR'}], balances };
}

describe('QA-01 personal group payments', () => {
  test('neutral viewer has no actionable debts between peers', () => {
    expect(buildStructuredBalanceItems(context([0,60000,-60000]))).toEqual([]);
  });
  test.each([1,-1])('uses just the viewer payment, direction %i', sign => {
    const data = context([-12345*sign,60000*sign,-47655*sign]);
    const result = fallbackLocalVoiceParser({...data,userPrompt:'Check balance'});
    expect(result.action?.balances).toEqual([expect.objectContaining({
      memberId:'goa1', memberName:'Young', amountPaise:12345, amountRupees:'123.45',
      type:sign === 1 ? 'you_owe' : 'owes_you',
    })]);
    expect(result.reply).toContain('123.45');
  });
  test('keeps multiple counterparties isolated by trip', () => {
    const a=context([10001,-6000,-4001]), b=context([0,60000,-60000],'other');
    const items=buildStructuredBalanceItems({...a,trips:[...a.trips,...b.trips],balances:[...a.balances,...b.balances]});
    expect(items.map(i=>[i.tripId,i.memberId,i.amountPaise])).toEqual([['goa','goa1',6000],['goa','goa2',4001]]);
  });
  test('missing identity, duplicates, noninteger and incomplete balances do not trigger payments', () => {
    const a=context([100,-100]);
    for(const input of [{...a,currentUserId:'unknown'},{...a,currentUserId:''},
      {...a,balances:[...a.balances,...a.balances]},context([1.5,-1.5]),context([10,-20])]){
      expect(buildStructuredBalanceItems(input)).toEqual([]);
    }
  });
  test('linked phone resolves a non-admin and ignores names as identity', () => {
    const data=context([60000,-10,-59990]);
    const items=buildStructuredBalanceItems({...data,currentUserId:'unknown',currentUserPhone:'+91 9000000001',
      tripMembersMap:{goa:[{id:'goa1',phone_number:'9000000001',role:'member'}]}});
    expect(items.map(i=>[i.memberId,i.amountPaise])).toEqual([['goa0',10]]);
  });
  test('does not repeat a friend payment as a group transfer', () => {
    const data=context([75,-75]);
    const friendContacts=[{id:'a',name:'Young',netBalancePaise:75}];
    expect(buildStructuredBalanceItems({...data,friendContacts})).toHaveLength(1);
    data.trips[0].trip_type='friend_split';
    expect(buildStructuredBalanceItems({...data,friendContacts})[0].id).toBe('friend_a');
  });
});

describe('QA-05 missing friend totals', () => {
  const request = {trips:[],userPrompt:'Who owes me?',currentUserId:'viewer'};
  const friendContacts = [{id:'a',name:'Asha',netBalancePaise:30001}];
  test.each([undefined,null,{}, {totalOwedToYouPaise:0,totalYouOwePaise:0}])('uses available rows when totals are %j', friendsSummary => {
    const turn=fallbackLocalVoiceParser({...request,friendContacts,friendsSummary});
    expect(turn.reply).toMatch(/Asha owes you .*300\.01/);
    expect(turn.action?.balances).toEqual([expect.objectContaining({amountPaise:30001,amountRupees:'300.01',type:'owes_you'})]);
  });
  test('reports both directions and ignores zero balances', () => {
    const turn=fallbackLocalVoiceParser({...request,friendContacts:[...friendContacts,
      {id:'b',name:'Bob',netBalancePaise:-1},{id:'c',name:'C',netBalancePaise:0}]});
    expect(turn.reply).toMatch(/You owe Bob .*0\.01/);
    expect(turn.action?.balances).toHaveLength(2);
  });
  test('does not claim settlement without data', () => {
    const turn=fallbackLocalVoiceParser(request);
    expect(turn.reply).toContain('can’t verify');
    expect(turn.action?.balances).toEqual([]);
  });
});

describe('QA-06 balance requests', () => {
  const request = {
    trips: [], currentUserId: 'viewer',
    friendContacts: [{id: 'a', name: 'Asha', netBalancePaise: 30001}],
  };
  test.each(['Show my balance', 'Show my balances', 'SHOW MY BALANCES!'])(
    'recognizes %s as a read-only balance inquiry', userPrompt => {
      const turn = fallbackLocalVoiceParser({...request, userPrompt});
      expect(turn.action).toMatchObject({
        type: 'CHECK_BALANCES', status: 'info_only',
        balances: [{memberId: 'a', type: 'owes_you', amountPaise: 30001}],
      });
      expect(turn.reply).toContain('300.01');
    }
  );
  test('does not match balances inside another word', () => {
    const turn = fallbackLocalVoiceParser({...request, userPrompt: 'Show imbalances'});
    expect(turn.action?.type).not.toBe('CHECK_BALANCES');
  });
});

describe('QA-10 populated friend totals', () => {
  const ask = (owed: number, owe: number, userCurrency = 'INR') =>
    fallbackLocalVoiceParser({
      userPrompt: 'Show my balances', trips: [], userCurrency,
      friendsSummary: {totalOwedToYouPaise: owed, totalYouOwePaise: owe, netOverallPaise: owed - owe},
      friendContacts: [{id: 'a', name: 'Asha', netBalancePaise: owed - owe}],
    });

  test('keeps the final paise in the reply and card', () => {
    const turn = ask(30001, 0);
    expect(turn.reply).toContain('₹ 300.01');
    expect(turn.action?.balances?.[0]).toMatchObject({amountPaise: 30001, amountRupees: '300.01'});
  });
  test('one paise owed is not settled', () => {
    expect(ask(0, 1).reply).toContain('You owe a total of ₹ 0.01');
  });
  test('reports both directions independently with the selected currency', () => {
    const turn = ask(199, 101, 'USD');
    expect(turn.reply).toContain('$ 1.99');
    expect(turn.reply).toContain('$ 1.01');
    expect(turn.action?.balances?.[0].currency).toBe('USD');
  });
  test('zero totals stay settled', () => {
    expect(ask(0, 0).reply).toContain('settled');
  });
});
