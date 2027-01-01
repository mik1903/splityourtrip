import { calculateSettlement } from '../src/services/settle';
import { splitEqual } from '../src/services/split';
import { runVoiceCopilot, buildRemoteCopilotContacts } from '../src/services/voiceAiService';

jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('expo-file-system/legacy', () => ({}), { virtual: true });
jest.mock('../src/lib/storage', () => ({ AppStorage: { getItem: async () => null, setItem: async () => {} } }));

const trip = { id: 'goa', name: 'Goa', currency: 'INR', trip_type: 'group' };
const member = (id: string, display_name: string) => ({
  id, trip_id: 'goa', profile_id: `user-${id}`, display_name, role: 'member',
});
const trio = [member('asha', 'Asha'), member('ravi', 'Ravi'), member('dev', 'Dev')];

/** Runs the typed/voice Copilot turn that the modal submits, signed in as Asha. */
async function addExpense(userPrompt: string, members = trio) {
  const { action } = await runVoiceCopilot({
    userPrompt, trips: [trip], tripMembersMap: { goa: members }, currentUserId: 'user-asha', activeTripId: 'goa',
  });
  expect(action).toMatchObject({ type: 'ADD_EXPENSE', status: 'confirmed' });
  const expense = action!.expense!;
  return { ...expense, participants: [...expense.participantMemberIds].sort() };
}

describe('Copilot payer and split participants', () => {
  // Any request that escapes the deterministic path must fail instead of reaching a live service.
  const realFetch = global.fetch;
  beforeEach(() => { global.fetch = jest.fn(async () => { throw new Error('network disabled in tests'); }) as any; });
  afterEach(() => {
    expect(global.fetch).not.toHaveBeenCalled();
    global.fetch = realFetch;
  });

  test('a payer outside the named split is owed the full amount', async () => {
    const expense = await addExpense('Add 900 for dinner in Goa paid by Ravi and split equally between me and Dev');
    expect(expense).toMatchObject({
      amountPaise: 90000, paidByMemberId: 'ravi', splitAll: false, participants: ['asha', 'dev'],
    });

    const splits = splitEqual(expense.amountPaise, expense.participantMemberIds);
    expect(splits.map(s => s.shareAmount)).toEqual([45000, 45000]);
    const balances: Record<string, number> = { asha: 0, dev: 0, ravi: expense.amountPaise };
    splits.forEach(s => { balances[s.memberId] -= s.shareAmount; });
    expect(balances).toEqual({ asha: -45000, dev: -45000, ravi: 90000 });
    expect(calculateSettlement(balances).map(t => t.amount)).toEqual([45000, 45000]);
  });

  test.each([
    ['Add 900 for dinner in Goa split between me and Dev paid by Ravi', ['asha', 'dev']],
    ['Add 900 for dinner in Goa paid by Ravi and split with Dev', ['asha', 'dev']],
    ['Goa trip me 900 ka dinner add karo Ravi ne diya aur mere aur Dev me baant do', ['asha', 'dev']],
    ['Add 900 for dinner in Goa paid by Ravi and split between me, Ravi and Dev', ['asha', 'dev', 'ravi']],
    ['Add 900 for dinner in Goa paid by Ravi and split between me and Ravi', ['asha', 'ravi']],
    ['Add 900 for dinner in Goa paid by Ravi and split with me', ['asha', 'ravi']],
    ['Add 900 for dinner in Goa paid by Ravi and split between me and him', ['asha', 'ravi']],
    ['Add 900 for dinner in Goa paid by Ravi and split with everyone', ['asha', 'dev', 'ravi']],
    ['Add 900 for dinner in Goa split with everyone except Dev paid by Ravi', ['asha', 'ravi']],
    ['Add 900 for dinner in Goa paid by Ravi and split equally', ['asha', 'dev', 'ravi']],
    ['Add 900 for dinner in Goa paid by Ravi', ['asha', 'dev', 'ravi']],
  ])('%s', async (prompt, participants) => {
    expect(await addExpense(prompt)).toMatchObject({ paidByMemberId: 'ravi', participants });
  });

  test.each([
    ['a first name for a full display name', 'Ravi Kumar Sharma', 'Ravi'],
    ['a full name', 'Ravi Kumar Sharma', 'Ravi Kumar Sharma'],
    ['first and last name only', 'Ravi Kumar Sharma', 'Ravi Sharma'],
    ['a transcribed spelling', 'Khushi ❤️', 'Kushi'],
    ['a name that starts like "me"', 'Mehul', 'Mehul'],
  ])('recognises the payer from %s', async (_label, displayName, spoken) => {
    const expense = await addExpense(
      `Add 900 for dinner in Goa paid by ${spoken} and split equally between me and Dev`,
      [trio[0], member('payer', displayName), trio[2]]
    );
    expect(expense).toMatchObject({ paidByMemberId: 'payer', participants: ['asha', 'dev'] });
  });

  test('distinguishes members who share a first name', async () => {
    const members = [trio[0], member('ravi-p', 'Ravi Patel'), member('ravi-s', 'Ravi Sharma'), trio[2]];
    const expense = await addExpense('Add 900 for dinner in Goa paid by Ravi Sharma and split between me and Dev', members);
    expect(expense).toMatchObject({ paidByMemberId: 'ravi-s', participants: ['asha', 'dev'] });
  });

  test('a split without a named payer still belongs to the speaker', async () => {
    expect(await addExpense('Add 900 for dinner in Goa paid by me and split with Ravi'))
      .toMatchObject({ paidByMemberId: 'asha', participants: ['asha', 'ravi'] });
  });
});


test('remote AI contact context minimizes fields and includes only prompt-matched selected contacts', () => {
  const selected = [
    { id: 'friend-1', name: 'Rohan', phoneNumber: '0000000001' },
    { id: 'friend-2', name: 'Mira', phoneNumber: '0000000002' },
  ];
  expect(buildRemoteCopilotContacts(selected, 'Add 100 for lunch with Rohan')).toEqual([{ id: 'friend-1', name: 'Rohan' }]);
  expect(buildRemoteCopilotContacts([], 'Pay device-only contact')).toEqual([]);
});
