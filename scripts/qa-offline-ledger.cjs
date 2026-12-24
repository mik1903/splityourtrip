// Exercise the production Zustand store against an isolated in-memory AppStorage.
// Native services, Supabase and outbound notifications are disabled.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const memory = new Map();
const AppStorage = {
  getItem: async key => memory.get(key) ?? null,
  setItem: async (key,value) => memory.set(key,value),
  removeItem: async key => memory.delete(key),
};
const session = { user: {id:'owner'}, profile: {id:'owner',full_name:'Tester'} };
const mocks = {
  zustand:require('zustand'),
  '../../lib/storage':{AppStorage}, '../lib/storage':{AppStorage},
  '../../lib/supabase':{isSupabaseConfigured:false},
  '../auth/useAuthStore':{useAuthStore:{getState:()=>session}},
  '../contacts/useContactsStore':{useContactsStore:{getState:()=>({fetchFriendsSummary:async()=>{}})}},
  '../../services/imageUpload':{persistLocalAttachment:async uri=>uri},
  '../../services/chatOutboxService':{chatOutbox:{onMessageSent:()=>{},enqueue:async()=>{},onMessageFailed:()=>{}}},
  '../../services/pushNotificationService':{sendPushNotificationToMembers:async()=>{}},
};
function load(file) {
  const source = fs.readFileSync(path.join(__dirname,'../src',file+'.ts'),'utf8');
  const js = ts.transpileModule(source,{compilerOptions:{target:ts.ScriptTarget.ES2022,module:ts.ModuleKind.CommonJS}}).outputText;
  const api={};
  new Function('require','exports','fetch',js)(key=>{
    if (!mocks[key]) throw Error('Unexpected import '+key);
    return mocks[key];
  },api,async()=>{throw Error('Offline')});
  return api;
}
for(const name of ['split','currency','voiceExpenseParser','tripIdentity'])mocks['../../services/'+name]=load('services/'+name);
const core = mocks['../features/trips/useTripStore']=load('features/trips/useTripStore');
const {fetchAllTripsExpenses} = load('services/expenseAggregator');
const store=core.useTripStore;
const state=()=>store.getState();
const trip={id:'fixture',name:'Offline QA',currency:'INR',trip_type:'group',budget_per_person_paise:20000};
const members=[
  {id:'a',trip_id:trip.id,display_name:'Synthetic Jainam',role:'admin',phone_number:'0000000001'},
  {id:'b',trip_id:trip.id,display_name:'Tester',profile_id:'owner',role:'member',phone_number:'+910000000002'}
];
const key='@splityourtrip_local_details_'+trip.id;
const cached=()=>JSON.parse(memory.get(key));
const input={tripId:trip.id,expenseId:'bill',paidByMemberId:'b',userId:'owner',amountPaise:60001,
  description:'Offline dinner',paymentMode:'cash',category:'Food',splitType:'equal',participantMemberIds:['b','a']};
let failures=0;
function check(label,pass,actual=''){
  if (!pass) failures++;
  console.log(pass?'PASS':'FAIL',label,actual);
}
async function run(){
  memory.set(key,JSON.stringify({members,expenses:[],messages:[]}));
  store.setState({trips:[trip],members,activeTrip:trip});
  check('non-admin identity',core.findMyMember(members,'owner',null)?.id==='b');
  check('normalized phone',core.findMyMember(members,'unlinked','0000000002')?.id==='b');
  check('unmatched identity',!core.findMyMember(members,'unknown',null));
  await state().addExpense(input);
  check('foreign participant refused',!await state().addExpense({...input,expenseId:'bad',participantMemberIds:['b','foreign']}));
  check('foreign edit refused',!await state().updateExpense({...input,tripId:'unrelated'}));
  check('foreign deletion refused',!await state().deleteExpense('unrelated','bill'));
  const reminder=core.parseMessagePayload(JSON.stringify({type:'system',source_trip:'Hill',amount_paise:10000,debtor:'A',creditor:'B',currency:'INR'}));
  check('request is a formatted message only',reminder.displayText.includes('A owes B ₹ 100') && !reminder.expId);
  check('add to store and cache',cached().expenses[0]?.amount===60001 && state().expenses.length===1);
  const net=()=>state().balances.find(b=>b.member_id==='b')?.net_balance;
  check('odd paise correct',net()===30000,net());
  const history=await fetchAllTripsExpenses('owner',null,'INR');
  check('expense history and participant share',history.length===1 && history[0].isMyExpense && history[0].mySharePaise===30001);
  const unknown=await fetchAllTripsExpenses('unknown',null,'INR');
  check('unmatched viewer has no personal share',unknown[0]?.mySharePaise===null &&
    !unknown[0].isMyExpense && !unknown[0].involvedMemberKeys.includes('__current_user__'),unknown[0]?.mySharePaise);
  await state().addExpense(input);
  check('replay same bill without double charging',cached().expenses.length===1 && state().expenses.length===1);
  const budget=state().checkBudgetExceeded(trip.id,2);
  check('budget exceeded',budget?.exceeded===true,budget?.spentPaise);
  await state().updateExpense({...input,editorName:'Tester',paidByMemberId:'a',amountPaise:80000,splitType:'exact',
    customSplits:[{memberId:'a',shareAmount:25000},{memberId:'b',shareAmount:55000}]});
  check('edit and reverse payer',net()===-55000 && cached().expenses[0].amount===80000,net());
  store.setState({expenses:[],balances:[],members:[]});
  await state().loadTripDetails(trip.id);
  check('rehydrate edited bill',net()===-55000 && state().expenses.length===1,net());
  const report={tripId:trip.id,expenseId:'bill',reason:'Test',reporterId:'owner',reporterName:'Tester'};
  await state().disputeExpense(report);
  check('freeze disputed debt',net()===0,net());
  const frozen=rows=>rows.length===2 && rows.every(b=>b.total_paid===0 && b.total_share===0 && b.net_balance===0);
  check('all members have zero paid, share and net', frozen(state().balances));
  check('cached dispute balances are zero', frozen(cached().balances));
  store.setState({expenses:[],balances:[],members:[]});
  await state().loadTripDetails(trip.id);
  check('dispute survives a reload', frozen(state().balances));
  check('pause flags persisted',cached().expenses[0].is_paused && cached().expenses[0].is_disputed);
  const paused=state().expenses[0];
  for(const status of ['paused','disputed']){
    const bill={...paused,status,is_paused:false,is_disputed:false};
    check('status only '+status, frozen(core.computeBalances(trip.id,members,[bill])));
  }
  check('all disputed bills excluded',frozen(core.computeBalances(trip.id,members,[paused,{...paused,id:'second'}])));
  const fallback={...paused,merchant_name:JSON.stringify({payer_id:paused.paid_by,
    is_paused:true,is_disputed:true,status:'paused',dispute_reason:'Test'})};
  for(const k of ['is_paused','is_disputed','status','dispute_reason'])delete fallback[k];
  const [rehydrated]=core.normalizeExpensesForTrip([fallback],members);
  check('fallback-only cloud record remains paused',rehydrated.is_paused,rehydrated.status);
  const mixed=core.computeBalances(trip.id,members,[paused,{...paused,id:'active',is_disputed:false,is_paused:false,status:'active'}]);
  check('one active and one disputed bill',mixed.find(m=>m.member_id==='b')?.net_balance===-55000);
  await state().resolveExpenseDispute({...report,resolverName:'Tester'});
  check('restore resolved debt',net()===-55000,net());
  await state().deleteExpense(trip.id,'bill','Tester');
  check('delete and clear debt',!cached().expenses.length && !state().expenses.length && !net(),net());
  process.exitCode=failures?1:0;
}
run().catch(e=>{console.error(e.stack);process.exitCode=1});
