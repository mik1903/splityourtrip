// Offline QA. Run with node scripts/qa-local.cjs [paths to local OCR text files].
// Load only pure TypeScript services, replace device storage and block network access.
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const modules = {
  'react-native': { Platform: { OS: 'ios' }, NativeModules: {} },
  'expo-file-system': {},
  '../lib/storage': { AppStorage: { getItem: async () => null } },
};
function load(name) {
  const source = fs.readFileSync(path.join(__dirname, '../src/services', name + '.ts'), 'utf8');
  const code = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const api = {};
  const dependency = key => {
    if (!Object.hasOwn(modules, key)) throw Error('Unexpected import ' + key);
    return modules[key];
  };
  const offline = async () => { throw Error('Network disabled'); };
  new Function('exports', 'require', 'fetch', 'process', code)(api, dependency, offline, { env: {} });
  modules['./' + name] = api;
  return api;
}
const { parseUpiReceipt } = load('upiParser');
const { splitEqual, splitExact, reconcileShares } = load('split');
const { calculateSettlement } = load('settle');
load('voiceExpenseParser');
load('tripIdentity');
load('currency');
const { runVoiceCopilot, buildStructuredBalanceItems } = load('voiceAiService');
let failures = 0;
function check(label, passed, actual) {
  if (!passed) failures++;
  console.log(passed ? 'PASS' : 'FAIL', label, actual);
}
// Compile the actual pure normalizer without starting Zustand, Supabase or native modules.
function testNormalization() {
  const source = fs.readFileSync(path.join(__dirname,'../src/features/trips/useTripStore.ts'),'utf8');
  const file = ts.createSourceFile('store.ts', source, ts.ScriptTarget.Latest);
  const declaration = file.statements.find(n=>ts.isFunctionDeclaration(n) && n.name?.text==='normalizeExpensesForTrip');
  if (!declaration) throw Error('Missing trip normalizer');
  const api = {};
  const js = ts.transpileModule(file.statements.filter(n=>ts.isFunctionDeclaration(n) &&
    ['disputeFields','normalizeExpensesForTrip'].includes(n.name?.text)).map(n=>n.getText(file)).join('\n'), {
    compilerOptions: {module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022},
  }).outputText;
  new Function('exports','generateUUID','splitEqual','reconcileShares',js)(api,require('node:crypto').randomUUID,splitEqual,reconcileShares);
  const members = [{id:'a',display_name:'A',role:'admin'},{id:'b',display_name:'B',role:'member'}];
  for (const [left,right] of [[50,50],[50,49],[55,56],[100,11]]) {
    const splits=[{member_id:'a',amount:left},{member_id:'b',amount:right}];
    const [row]=api.normalizeExpensesForTrip([{id:'e',paid_by:'a',amount:100,splits}],members);
    const amounts=row.splits.map(s=>s.amount);
    check('Normalized shares '+left+' + '+right+' against 100',amounts.every(n=>n>=0) &&
      amounts.reduce((a,b)=>a+b,0)===100,amounts);
  }
  const [unknown]=api.normalizeExpensesForTrip([{id:'e',paid_by:'unknown',amount:100}],members);
  check('Unresolved payer is not silently assigned to admin',unknown.paid_by!=='a',unknown.paid_by);
}
async function run() {
  testNormalization();
  if(process.argv.includes("--normalization-only")){process.exitCode=failures?1:0;return;}
  for (const file of process.argv.slice(2)) {
    const input = fs.readFileSync(file, 'utf8');
    const candidate = parseUpiReceipt(input.replace(/^Expected amount.*$/gim, '')).amountPaise;
    const expected = path.basename(file).match(/total_(\d+)/);
    if (!expected && !file.includes('negative_control')) throw Error('Unknown fixture ' + file);
    check(path.basename(file), !!input.trim() && (expected ? candidate === Number(expected[1])*100 : !candidate), candidate);
  }
  for (const amount of [60000, 60001]) {
    const shares = splitEqual(amount, ['me','Jainam']);
    const payments = calculateSettlement({me: amount-shares[0].shareAmount, Jainam: -shares[1].shareAmount});
    check('Equal split and repayment '+amount, shares[0].shareAmount === amount-30000 &&
      payments.length===1 && payments[0].from==='Jainam' && payments[0].to==='me' && payments[0].amount===30000, payments);
  }
  const exact = splitExact([{memberId:'me',shareAmount:-1},{memberId:'j',shareAmount:101}],100);
  check('Reject negative exact share', !exact.valid, exact);
  const balances = [0,60000,-60000].map((net_balance,i)=>({
    trip_id:'goa', member_id:['me','a','b'][i], user_id:['me','a','b'][i],
    display_name:['Me','Asha','Bob'][i], net_balance,
  }));
  const context = {
    currentUserId:'me', balances, trips:[{id:'goa',name:'Goa Trip',trip_type:'group'}],
    contacts:['Jainam','Sam','Sam Shah'].map((name,i)=>({name,id:'c'+i,phoneNumber:'000000000'+i})),
  };
  const items = buildStructuredBalanceItems(context);
  check('Neutral owner has no personal group debt', items.length===0, items.map(x=>x.type));
  for (const [userPrompt,expected] of [
    ['Split 600 rupees for dinner with Jainam','START_CONTACT_SPLIT'],
    ['Split 400 with Sam','CHOOSE_CONTACT'],
    ['Show my balances','CHECK_BALANCES'],
    ['Who owes me?','CHECK_BALANCES'],
    ['Add 750 rupees for petrol in Goa trip','ADD_EXPENSE'],
    ['Delete my last petrol expense',undefined],
    ['Thank you for watching',undefined],
  ]) {
    const turn = await runVoiceCopilot({...context,userPrompt,friendContacts:[{id:'j',name:'Jainam',netBalancePaise:30001}]});
    check(userPrompt,turn.action?.type===expected &&
      (expected!=='START_CONTACT_SPLIT'||turn.action.contactSplit?.amountPaise===60000) &&
      (expected!=='CHECK_BALANCES'||(turn.reply.includes('Jainam owes you') && turn.reply.includes('300.01') && turn.action.balances?.[0]?.amountPaise===30001)),turn.reply);
  }
  const summary = await runVoiceCopilot({...context, userPrompt:'Who owes me?',
    friendsSummary:{totalOwedToYouPaise:30001,totalYouOwePaise:0},
    friendContacts:[{id:'j',name:'Jainam',netBalancePaise:30001}]});
  check('Friend summary preserves paise', summary.reply.includes('300.01'), summary.reply);
  process.exitCode = failures ? 1 : 0;
}
run().catch(error=>{console.error(error);process.exitCode=1});
