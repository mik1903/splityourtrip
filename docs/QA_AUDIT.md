# SplitYourTrip audit · 18 December 2026

Working tree at 2cfb0d5, package 1.0.83. Existing changes include the voice service, voice modal, trip store and tests. The initial audit is preserved below. See the QA-01, QA-02, QA-03, QA-04, QA-05, QA-06, QA-07, QA-08, QA-09, QA-10, QA-11, QA-12, QA-13, QA-14 and QA-16 through QA-19 retests below. A route found in code is not a successful UI test. No account identifiers, session secrets or personal ledger entries belong in this report.

## Results at a glance

GitHub Actions built the native 1.0.83 simulator app, build 83. The verified artifact launched on the iPhone 13 with the requested saved profile. Earlier instrumented runs used the previous simulator runtime to check authenticated Supabase data and navigation. Earlier results below are historical. The latest observations appear in the final sections.

| Layer | Current evidence |
|---|---|
| Source | TypeScript passed. Jest passed 172/172 after the QA-21 app fix |
| Additional offline tests | Original service and image run passed 10/22. QA-09 rerun passed 22/22 with local Vision text, 23/23 passed in the expanded store lifecycle suite. Several failures exercise the same issue |
| Frontend | QA-16 fixed locally. The same paused bill now shows “All settled up”. Analyser and history totals agreed |
| Authenticated cloud checks | Read comparison plus successful owner-only create, edit, read and verified cleanup. Latest QA-18 comparison matched 134/134 IDs and amounts. Eight cloud bills lack split rows. QA-11 passed four disposable cloud cases with verified cleanup |
| Priority | QA-21 account isolation verified locally. Database rollout and pointer review pending. QA-01, QA-02, QA-03, QA-04, QA-05, QA-06, QA-07, QA-08, QA-09, QA-10, QA-11, QA-12, QA-13, QA-14 and QA-16 through QA-19 app fixes verified locally. Review the pending schema rollout and eight missing allocation sets before changing historical financial records. QA-02 database constraint pending deployment. Live direct writes accepted negative shares |

QA-01, QA-02, QA-03, QA-04, QA-05, QA-06, QA-07, QA-08, QA-09, QA-10, QA-11, QA-12, QA-13, QA-14 and QA-16 through QA-19 app fixes are local. No migration was applied to live Supabase and no release was published. This is a partial audit. A passed route check is not a pass for all actions on that screen.

## Screen inventory and acceptance checks

Paths are relative to app/ with .tsx omitted. All 27 entries below were inspected at the source or route level. Unless a simulator observation is recorded separately, the rendered data and interactions remain unverified. The two layouts and +html are infrastructure. The tab layout, root layout and embedded sheets need separate coverage below.

| Route | Display or action | Data relationship and check to run |
|---|---|---|
| index | Splash, account and initial navigation | Restore session, hydrate trips and contacts, route signed-out users to login and preserve pending links |
| (auth)/login | Email, password, verification and Google sign-in | Verify auth ID maps to the correct profile. Relaunch and switch accounts to check cache separation |
| (tabs)/index | My Trips, totals, active and settled cards | Membership → trip → balance for current member. Compare a card to the trip and exclude unrelated trips |
| (tabs)/friends | Contacts, individual balances and settlement | Match normalized phone and member IDs across trips. Compare the same friend in chat, group and settlement views |
| (tabs)/center-action | Add Expense menu | Direct links open over Trips. Plus opens over the selected tab |
| (tabs)/analyser | Time series, categories, people and group breakdowns | Compare filtered personal shares with expense history for identical dates and participants |
| (tabs)/profile | Identity and preferences | Compare profile to signed-in account, change currency and verify labels after reload |
| add-trip | Redirect to add-expense?action=new-trip | Create group, add test members, reopen card and compare roster |
| add-contact | Redirect to add-expense?action=new-contact | Test saved contact, duplicate phone and manual name with contacts access denied |
| add-expense | Global entry, contact or trip picker, amount and split | Confirm payer and selected participants, save once, compare detail and lists |
| voice-expense | Redirect to tabs and open voice drawer | Check cold and warm starts, cancel, confirm once, then compare saved split |
| join/[code] | Invite lookup and join | Valid, expired and repeated code. Ensure one membership and immediate visibility |
| chat/[id] | Friend timeline and balances | Resolve contact to correct direct trip, compare history to Friends, send from test accounts only |
| chat/[id]/settings | Friend details and settings | Verify identity and changes propagate to chat and contact list |
| trip/[id]/index | Group feed, chat, media and balances | Compare members, messages, expense and settlement events after refresh and on second client |
| trip/[id]/settings | Group name, invite and member controls | Test admin and ordinary member rights separately. Verify renamed trip and membership changes |
| trip/[id]/add | Trip expense form | Verify trip context, payer, equal, exact, shares and percentage splits. Test editing and validation |
| trip/[id]/expense/[expenseId] | Bill, payer, allocations and attachment | Match both route IDs, total and participant shares. Check edit, dispute and deletion propagation on disposable data |
| trip/[id]/info | Member statistics, settlement history and payments | Compare member nets to recorded payments and pending UPI state. Avoid real transfers |
| all-expenses | Searchable and filtered history | Check pagination, counts, date boundaries and detail links against same group and analyser filters |
| shared-payment | Incoming payment data, destination and split | Test image and text import, cancel and duplicate delivery. Check amount before saving |
| settings | Account, theme, sync and update controls | Verify persistence and resync without duplicate transactions |
| google-drive-backup | Backup and restore controls | Use disposable data to compare exported and restored IDs, amounts and membership |
| privacy | Policy content | Verify scrolling, links, theme and back navigation |
| about | Product information | Compare displayed version with installed build and check external links |
| +not-found | Invalid route fallback | Open an unknown link and return home safely |
| modal | Legacy link to Add Expense | Opens the existing menu over Trips |

## Cross-screen reconciliation

1. Use the signed-in user ID and normalized phone with findMyMember. Map trip_members.id separately from profiles.id. Check that a non-admin payer can be the active member.
2. In an isolated two-person ledger with Jainam, record starting balances. For 60000 paise paid by the owner and split equally, expect two 30000 shares. Owner net increases 30000 and Jainam net decreases 30000. Compare expenses, expense_splits, detail, trip, friend, history and analyser. Distinguish full spend from personal share.
3. Edit to 60001 paise. Expect 30000 and 30001, assigned in split order. Confirm stale allocations disappear. Reverse payer, cancel a draft, remove the fixture and compare original balances.
4. In a separate run, record a partial 10000 paise repayment against 30000 owed, then the remaining 20000. Check settlement_payments and settlement_snapshots, balances and history. Spending must remain unchanged. Cancelled UPI attempts must not settle anything.
5. Repeat offline with cached trip details, restart, reconnect and compare client IDs to server rows. Verify one event per change, second-client realtime delivery, unread state and notification routing. Check duplicate retries and sign-out isolation.

## Embedded flows and device coverage

Pending device checks include scanner gallery, camera, permission denial, manual correction, voice microphone and transcript, contacts, attachments, share sheet, push notifications, quick actions, widget links, offline indicators, update prompts and backup authorization. Exercise compact widths 320–360, standard phones, tablet, foldable and web, large text, keyboard, long names, negative balances, wrapped tags and both themes. Android native OCR, Android shared intents and payment-app handoff need platform-specific checks.

## Executed checks

### iPhone 13, iOS 15.5, saved session

The first launch attempt timed out. A second boot succeeded. The profile email matched the requested account. Screens were reached by launching the installed app and by testing its URL scheme. A deep link tests rendering and route resolution only. Interactive control timed out on repeated attempts. No payment, message, invite or new expense was submitted. Screenshots with personal data are excluded from the repository.

| Screen | Observation | Result and limit |
|---|---|---|
| Trips | Eight of eight group cards, dark theme, add and join controls, voice entry and notification badge | Group count agrees with the larger local cache |
| Profile | Identity, photo, phone, UPI and INR rendered | Identity and currency visually confirmed. No edits |
| Friends | 18 entries, summary and net, personal entry, Jainam visible | Displayed net equals receivable minus payable. Personal count of 22 and total agree with cache |
| Analyser | Nine trips in filter, 116 expenses, 36 active days, chart, paid and share values | Daily average agrees with displayed spend divided by active days to the paise. The filter can include personal activity alongside eight groups. The All dataset also includes friend splits |
| Settings | Same profile and INR, dark mode, 32 trips reported backed up | Local list also has 32 records across types. Server durability not established |
| About | Shows 1.0.36 build 37 | Version discrepancy with installed native Info.plist 1.0.31. Neither is workspace 1.0.83 |

### Backend and offline cache

Supabase auth settings and anonymous zero-row queries returned HTTP 200 for trips, trip_members, expenses, expense_splits, settlements, profiles, messages, settlement_payments, settlement_snapshots, trip_messages and invites. Explicit column projections succeeded for payer, participant, amount and payment references. This tests endpoint and schema availability. Password login returned invalid_credentials. The application restored its own saved session independently. No authenticated API row comparison, permission isolation, write or realtime test is claimed.

Two local trip lists had 2 and 32 entries. They were not added together. The 32-entry list includes eight groups and 135 cached expenses across types. Two expenses lacked split arrays or entries. All available nonempty allocation lists summed to their parent amounts. Three payer references did not resolve against the cached trip's member or profile IDs, including the two expenses without allocations. These are cache anomalies. Check stale records, deleted members and sync state before attributing them to server corruption. Raw counts include records that may be filtered from the UI.

### Code and service checks

The existing Jest suite passed all 54 tests in tests/algorithms.test.ts. Coverage includes split arithmetic, settlement, text parsing, message generation and multilingual voice parsing. Some tests construct actions or reproduce logic locally. They do not prove the full save path.

The additional offline harness calls actual services with no network, empty storage and synthetic contacts. Equal splits of 60000 and 60001 paise both correctly produce a 30000 paise repayment from Jainam to the payer, with the odd paise assigned to the first participant. Direct dinner split, ambiguous contact clarification, petrol entry, deletion with empty history and noise rejection passed at the intent level. No audio transcription or cloud model was used.

## Prioritized findings before fixes

| ID | Evidence | Reproduction and expected behavior |
|---|---|---|
| QA-01 High · fixed locally, see retest | Original reproduction in voiceAiService.ts, buildStructuredBalanceItems | Use a group with owner net zero and peers at +60000 and −60000 paise. The original function reported both a personal debt and a personal receivable. Group nets alone do not establish who must pay the owner. Use settlement counterparties to verify |
| QA-02 High | App fixed, database rollout pending | Originally −1 and 101 passed for 100 paise. See QA-02 retest for form, store and database checks |
| QA-03 High · fixed locally, see retest | Original source risk in app/(tabs)/analyser.tsx near line 428 and src/services/expenseAggregator.ts near line 88 | When findMyMember returns nothing, the first member is used to calculate personal paid and share. Test an authenticated unmatched user with a partially loaded membership list. Personal metrics should remain unknown until identity resolves |
| QA-04 High | Refresh could prefer stale cached shares and payer information | App fix verified locally on 19 December. Historical data needs review. See QA-04 retest below |
| QA-05 Medium · fixed locally, see retest | Original offline voice fallback | With a nonzero friend balance and no summary, “Who owes me?” reports all settled. Missing summary should trigger a calculation or an unavailable state. The live modal usually passes a summary |
| QA-06 Medium · fixed locally, see retest | Original offline voice fallback | “Show my balances” returns generic help. Singular balance matches the pattern, plural balances does not |
| QA-07 Medium | Hardcoded release labels and Android release advertised on iOS | Fixed locally. Native version, About, Profile, drawer and Settings verified on iPhone. See QA-07 retest below |
| QA-08 Low | Starter modal and empty center tab destination | Fixed locally. Both direct routes and all four plus-button return paths passed. See QA-08 retest |
| QA-09 High · local fixes, see retest | Original local OCR and parser integration | Three incorrect totals below. Confirm values before saving an expense. Test production OCR separately when authorized |
| QA-10 Medium · fixed locally, see retest | Original offline voice reply, populated friendsSummary | 30001 paise is announced as 300 whole rupees. Check formatCurrencyAmount for currency and precision |

The original QA-07 discrepancy came from a literal version in app/about.tsx. See the QA-07 retest for the corrected labels.

### Additional accounting failures

**QA-11 High · before the fix.** The actual normalizeExpensesForTrip function was extracted from the working tree with TypeScript and run with synthetic members and real splitEqual logic. These tests exercise recovery from inconsistent inputs. They do not imply that those inputs were observed on the server.

| Input shares against 100 paise | Returned shares | Total | Assessment |
|---|---|---:|---|
| 50 + 50 | 50 + 50 | 100 | Pass |
| 50 + 49 | 50 + 49 | 99 | One paise missing. The tolerance skips correction |
| 55 + 56 | 48 + 50 | 98 | Negative remainder counted twice |
| 100 + 11 | 93 + 5 | 98 | Same error with asymmetric shares |

The negative difference path uses Math.floor followed by a second signed remainder adjustment. Downstream balances can fail to sum to zero. Reject inconsistent input or guarantee the exact parent sum before computing debts.

**QA-12 High · before the fix.** With no matching payer and two members, the normalizer rewrites the unknown payer as the admin. If no participants match it also creates equal shares. Verify original payer metadata before using this fallback. Keep this separate from QA-03, which concerns the identity of the viewer.

### Original scanner results in integer paise

Five synthetic PNGs in docs/receipt-test-samples were processed locally with Apple Vision followed by src/services/upiParser.ts. The app's iOS path uses a cloud service, so this is a substitute OCR input test. The cloud OCR and voice tests were excluded. The visible “Expected amount” annotation was removed from recognized text on the final run. That did not change any outcomes.

| Sample | Expected | Parsed | Observed |
|---|---:|---:|---|
| Restaurant | 182400 | 118000 | First item selected. Labels and amounts arrived as separate columns |
| Grocery | 162400 | 42500 | First item selected despite correct final amount in text |
| UPI | 78000 | 8000 | OCR returned a bullet followed by 780.00. Parser dropped the leading digit |
| Fuel | 126100 | 126100 | Correct rounded payment |
| Non-bill | None | None | Correct rejection |

### Reproduction

Run from the project root with Node 20 and Xcode on macOS. The extra harness intentionally exits nonzero on failed checks. Including the five images and five normalization cases, the final run had 10 passes and 12 failures across 22 checks. These results are separate from the existing Jest suite.

```sh
npx tsc --noEmit
node_modules/.bin/jest --runInBand
node scripts/qa-local.cjs
ocr_dir=$(swift scripts/qa-receipts.swift docs/receipt-test-samples/*.png) &&
  node scripts/qa-local.cjs "$ocr_dir"/*.png.txt
```

scripts/qa-backend.cjs accepts an email and password via two lines of standard input from a hidden prompt. It checks only trips linked by profile ID and prints aggregate diagnostics. Phone-only memberships are outside this script. Do not place passwords in files or command arguments.

```zsh
read -r 'account?Test email '
read -rs 'secret?Password '
printf '\n'
printf '%s\n%s\n' "$account" "$secret" | node --env-file=.env scripts/qa-backend.cjs
unset account secret
```

### Additional simulator evidence and reconciliation

| Screen or route | Observation | Assessment |
|---|---|---|
| Privacy | Policy title, date, data categories, optional permissions | Initial content rendered. Scrolling and links untested |
| Add Expense | Nine trip choices including Personal, 18 friends, create trip control | Matches eight groups plus Personal and the Friends count |
| All Expenses | Initially showed a loading spinner. Longer retry showed 20 of 135 with total equal to cached amount | Pass for initial page count and aggregate. Scrolling beyond page one remains open |
| Jainam direct ledger via trip ID | First capture showed loading. Later capture showed two 10000 paise expenses, both paid by the owner with 5000 due from Jainam each | Friends, ledger header and both cards agree on 10000 due. Existing history only. No test entry was posted |

The 135 cached expenses had 135 distinct IDs, split into 36 group, 77 friend and 22 personal records. Two were paused. For the Jainam ledger, one earlier cached expense had a single allocation that could not be resolved to either current member. The other had two equal shares. This explains why raw allocation sums by member alone did not reproduce the displayed balance. Investigate normalization and refresh timing. There is no evidence here of an incorrect posted debt.

TypeScript passed with zero diagnostics and exit code 0. The working tree and the installed simulator app are different versions. Analyser combines cached details with store data and normalizes expenses. All Expenses calls fetchAllTripsExpenses separately. Compare both after hydration and with identical filters before deciding which layer to change.

### Retests and navigation limits

- **Analyser reconciled on retry.** The initial 116 expenses over 36 active days changed to 135 over 48 days after opening history and allowing the next Analyser visit 40 seconds before capture. The amount then matched All Expenses and the cached sum exactly. Both displayed daily averages round correctly. The initial view presented incomplete data without a visible refresh warning. QA-13 is a freshness concern. The observed difference was temporary.
- **Group feed rendered.** Two members and five expenses matched the selected group cache. The header, payer labels, split labels, balance and bill controls appeared. Four cards were visible at the captured position. Full card-by-card reconciliation remains open.
- **QA-14, nested trip links. Fixed locally, see 20 December retest.** Requests for info, expense detail, settings and add all showed the group feed in captured frames. Captures can lag behind route changes under load. The current app/_layout.tsx handler explicitly maps info, expense and add but has no specific settings branch before pushing the base trip URL. Recheck normal taps and URL launches separately on the current build. No evidence that the screens themselves failed to render when entered via normal taps.
- **Build limits.** The local 1.0.83 archive targets physical iOS devices. No simulator product at that version was found. Device observations are confined to the older installed release. No Android, physical microphone or live camera coverage is implied.
- **Google Drive Backup** showed 32 trips ready, no previous Drive backup, media and network switches and restore controls. This is a different destination from Supabase. Upload, restore and export were not executed.
- **Add Contact** opened the Friends picker with 18 entries. Jainam's amount matched Friends and the ledger. The add-contact sheet displayed name and optional phone fields. Save remained untested.
- **QA-15, creation route transition.** Open add-contact then add-trip in the same session. The underlying picker returned to the Trips tab but the Add New Contact sheet was still visible in two captures. Expected the Create Trip sheet. In current app/add-expense.tsx, handledActionRef blocks subsequent parameter handling on the same mounted instance. Confirm remount and modal state on a fresh build before attributing the symptom to that guard.

## Remaining coverage

The inventory is complete for the route files in this checkout. The audit is incomplete for interactive and live behavior. Remaining checks include a current simulator build, fresh authentication, end-to-end create/edit/delete with test users, verified cloud row comparison, membership permissions, real-time and offline replay, the nested screens above, standalone chat routes, join and share links, missing-route handling, the full device matrix, and the embedded flows listed at the top. Local-only consent excludes cloud OCR, speech recognition and model evaluation. Preserve these distinctions when scheduling fixes.

## 1.0.83 follow-up · 18 December 2026

This section is separate from the earlier iPhone session. The source package, Expo version, native Info.plist and archived release identify version 1.0.83, build 83. The Xcode project also contains older MARKETING_VERSION settings. Only observations explicitly linked to a running build count as simulator evidence.

### Offline expense lifecycle on the current source

Run `node scripts/qa-offline-ledger.cjs`. This loads the actual Zustand trip store and expense history service, with an in-memory AppStorage replacement. Supabase, file uploads, push and message transport are disabled. A synthetic two-member group has a non-admin owner and a guest labeled Synthetic Jainam. No real person is contacted. The expanded run returned **14 passes and 3 failures** across 17 checks. TypeScript passed with zero errors.

| Operation | Evidence |
|---|---|
| Owner identification | Profile ID and normalized phone matched the non-admin. Unknown identity returned no member in findMyMember |
| Create | 60001 paise entered both store and cache. Payer share 30001, net receivable 30000. History agreed |
| Unknown viewer | **QA-03 failed before the fix.** History attributed 30000 paise to an unknown viewer. The aggregator falls back to the first member even when findMyMember correctly returns nothing |
| Replay | Repeated bill ID left one expense in the store and cache |
| Budget | 60001 spent exceeded the 40000 combined budget |
| Edit | Changing payer and using 25000 and 55000 shares on an 80000 bill gave the owner net −55000 |
| Rehydrate | Clearing in-memory expense and balance state then loading the cached trip restored the edited net |
| Dispute | **QA-16, high. Failed before fix.** Pausing the only active expense left the owner's balance at −55000 instead of zero |
| Resolve | Resulting balance matched −55000. This checks the final state only because the prior freeze failed |
| Delete | Expense disappeared from memory and cache and the owner balance cleared |

Before the fix, computeBalances reused unfiltered splits when no active expenses remained. See the retest at the end of this report.

### QA-17 · Live schema and dispute recovery before the fix

Tested the configured Supabase project with zero-row GET requests using the public application key. Projection tests verify that a column can be selected. They do not test insertion permissions, constraints or synchronization.

| Supabase field list | Fields | HTTP response |
|---|---:|---|
| trips, creation | 10 | 200 |
| trip_members, creation | 9 | 200 |
| expenses, add | 22 | 200 |
| expense_splits, allocations | 7 | 200 |
| settlement_payments, UPI record | 7 | 200 |
| expenses, dispute metadata | 9 | 400 individually, PostgreSQL 42703 undefined column |

The seven fields declared by supabase/migrations/20261112000000_add_expense_dispute_pause.sql were all missing on the exposed table. They are is_paused, is_disputed, status, dispute_reason, disputed_by, disputed_by_name and disputed_at. The additional disputed_amount_paise and disputed_date fields are also absent and are carried in JSON by the store. No migration was applied.

The store retries failed dispute updates by placing metadata in merchant_name. The follow-up test constructed an expense with only that fallback JSON and passed it to normalizeExpensesForTrip. It came back active. This is a reproduced parser failure on a synthetic cloud-shaped record. An actual second-client round trip remains unverified. The local pause flags were persisted correctly, and with one active plus one disputed expense the active balance was correct. These two controls narrow QA-16 to the all-paused path.

## Verified simulator session and authenticated API · 1.0.83

This section supersedes earlier limitations on authenticated reads. iPhone 13, iOS 15.5. The installed main.jsbundle was byte-compared with the 1.0.83 release archive. That run used the previous simulator native runtime with archived assets. The app opened Trips and Profile under the requested account. An update alert advertised 1.0.84. No upgrade was accepted. A separate Metro build from this working tree then ran scripts/qa-simulator-entry.js. It used the existing app client. Supabase getUser confirmed the local session identity. No fresh password login was required.

### Data reconciliation

| Check | Measured result |
|---|---|
| Linked reads | One profile, 32 trip IDs queried and all 32 returned, 63 memberships and 239 trip messages |
| Amounts | 135 local expense IDs compared against 132 server expenses. Three local-only, zero server-only and zero amount differences on matching IDs |
| Allocations | 192 split rows. Six expenses with no split rows. Every populated split list summed to its parent. One expense had a participant that could not be matched by member or profile reference |
| Amount validation | No negative or non-integer amounts in the checked remote expenses, splits and payment rows. Every payer resolved |
| Additional tables | No settlement payment, settlement snapshot or invite rows returned in the queried trip scope. No permission or completeness conclusion follows from an empty result |
| Frontend | Analyser and All Expenses agreed on 135 entries and 10813820 paise. The first page showed 20 entries. These are a later snapshot than the original audit |
| Friends | Summary arithmetic agreed. 18 rows in the picker and 22 contacts in store at capture. Verify filtering before attributing a discrepancy |

**QA-18 · high, original snapshot.** The three local-only expense IDs require investigation before cache removal or a device restore. A successful fetch and a matching trip count do not prove every expense was backed up. No existing record was repaired.

**QA-16 · reproduced in the simulator.** The chosen trip had one member and one expense. The feed said the bill was paused and excluded, yet displayed a debt equal to the full 10000 paise. Bill detail confirmed the current user paid the entire bill and showed the dispute. The expected net is zero. This supports the all-paused failure observed in the isolated test.

**QA-14 · narrowed.** Router navigation reached group, info, bill detail, group settings and add with the intended trip ID. Feed, detail and add were also observed in screenshots. The earlier URL launch issue did not reproduce through direct in-app routing. Route state alone cannot verify every displayed value or tap.

### Follow-up controls

- **QA-17 scope correction before the fix.** The standalone normalizeExpensesForTrip test fails when fed raw JSON-only flags. The cloud detail loader and prefetch paths independently decode those flags before normalization (useTripStore.ts around lines 1962 and 2327). A stale cached flag takes precedence over the embedded value in these paths. The screen did display a paused bill. Do not conclude that every cloud reload loses disputes.
- **QA-15 control.** A fresh add-trip deep link showed the correct Create New Trip form with a name and optional budget. The prior observation concerned switching from an open contact form. That transition still needs interactive confirmation.
- **Regular release bundle.** The Trips view rendered eight of eight group rows. Settings and Google Drive Backup each showed 32 trips. Drive showed no previous backup. Supabase and Drive are distinct. No Drive transfer was performed.
- **Local-only voice coverage.** The voice drawer automatically starts listening after 250 ms in VoiceExpenseModal.tsx. To respect the local-only constraint, speech capture and cloud transcription were excluded. The offline prompt tests above apply to interpretation of text only.

### Isolated authenticated write test and repeat comparison

scripts/qa-extended-entry.js used the same verified account. The test created a new owner-only group with a random ID and no other participants. It inserted one membership, one 101-paise expense and one matching allocation, edited both amounts to 103 paise and retrieved both rows independently. Both returned 103. Each cleanup delete returned one row for the test allocation, expense, membership and trip. A final trip read found zero rows. This tests Supabase CRUD. It does not verify a form submission or other users' permissions.

The second read took place before the disposable group was created. It returned 133 expenses and 194 splits. Counts changed between runs, so use only simultaneous comparisons. All three local-only expenses were in direct friend ledgers, each 10000 paise. All six missing allocation sets were also in direct ledgers. None had a nonempty embedded splits array in merchant_name. The comparison does not establish whether a stale local entry or missing server write caused each difference. Do not automatically re-upload these bills.

**QA-19 · inconsistent participant count before the fix.** The tested direct ledger and chat displayed 5000 paise due on a 10000-paise bill, matching the Friends view in the 1.0.83 run. The card also said “Split among 1 members” and the server had a single allocation row. Check the participant count and split calculation together. The earlier observation of two cards was a different snapshot. No real contact received a new charge, invite or message during the test.

### Remaining route results on 1.0.83

| Surface | Result | Limits |
|---|---|---|
| Direct ledger, chat and chat settings | All three opened. Balance and bill appeared. Chat settings displayed the generic Friend label when only the ID was supplied | No message sent, block or mute applied |
| Join | A synthetic code displayed the invite preview and both actions | No live invite accepted. The initial copy describes an active trip before validation |
| Privacy and About | Both rendered. About still displays version 1.0.36 build 37 | QA-07 confirmed in the current JS |
| Shared Payment | Destination selector showed 18 recent chats and eight trips | **QA-20.** Empty launch showed a blank amount and “Auto-detected & Ready to Link” together. No payment was posted. This is a misleading label, not evidence that saving a blank amount succeeds |
| Modal | Starter instructions were visible through the explicit route | QA-08 confirmed for direct navigation |
| Unknown route | Oops screen and home link rendered | The subsequent automated redirect went home. The link itself was not tapped |
| Login while signed in | Router returned to Trips, preserving the session | No sign-out or fresh password test |
| Add and create | In-trip add displayed preselected group and payer. Global expense and contact redirects reached add-expense. Add Trip alone displayed the group form | No changes submitted through the form |
| Center action | Source shows an intercepted tab action | Tap and back behavior remain open |
| Voice and scanner | Offline tests documented earlier | Cloud calls excluded by request |

The two instrumented runs were independent. Automated route changes logged navigation destinations, and selected captures confirmed the visible details above. The first run ended after the contact redirect. The extended run logged through the signed-in login redirect. The regular archive bundle was reinstalled, byte-verified and launched. The tests did not require invalidating the saved account. No script is registered as a production entry.

### Outstanding acceptance checks

Keep fresh sign-in, interactive form submission, multi-account permissions, second-client realtime, interruption and reconnect, backup restoration, permissions, physical sensors, financial handoff, destructive actions on personal account data and other screen sizes open. A single simulator and an owner-only fixture do not establish those outcomes. Do not treat the earlier snapshots as a current account statement.


## Final native build verification · GitHub Actions

[Run 2](https://github.com/miku1113/splityourtrip/actions/runs/50314140523) succeeded on [QA commit e553409](https://github.com/miku1113/splityourtrip/commit/e553409085adec034f97f4b453b86d1ddeb03e86). Run 1 compiled but failed during the architecture check because the lipo arguments were reversed. Only the workflow changed between runs. The changed payment test fixtures were excluded from the remote branch by automatic approval review. Local tests and authenticated diagnostics are separate evidence from the CI compilation. No production release or main branch update was triggered.

- The downloaded ZIP matched the GitHub SHA-256 digest bd3ad005796c9a1e813dd937cd04f2f71ee10e461eb3694c4c7ac2e675ce0731.
- Installed on iPhone 13, iOS 15.5. Installed metadata returned 1.0.83, 83 and iphonesimulator. The main bundle matched the downloaded app byte for byte. The runner verified x86_64.
- Profile showed the requested identity and INR. No fresh login or account switch was performed.
- At the final native capture the Analyser and All Expenses both showed **134 expenses and 10723648 paise**. History displayed 20 of 134. Friends showed 18 entries and its receivable less payable equalled the displayed net. The app was returned to Trips.
- Counts differ from the earlier instrumented snapshot. The account is live and the observations were taken at different times. The final screenshots establish cross-screen agreement only. Repeat the API comparison at the same time before drawing conclusions about specific missing records.


## QA-16 retest · 18 December 2026

**Fixed and verified locally on 1.0.83, build 83.** The original one-person trip previously showed a debt of 10000 paise for its only paused bill. On the signed-in iPhone 13 simulator running iOS 15.5, the same trip displayed “1 payment is on pause (in dispute)” and **“All settled up”** together. The store reported a paused expense and zero net. No existing bill was edited.

In `src/features/trips/useTripStore.ts`, `computeBalances` now derives both payments and shares exclusively from active bills. A paused or disputed flag or status excludes a bill. Removing the separate splits argument prevents cached and live calculations from charging shares when all payments are frozen.

### Supabase round trip

`scripts/qa-dispute-entry.js` used the signed-in session and a disposable owner-only trip. It wrote each state through the deployed merchant_name JSON fallback, read the flag back, cleared only the fixture detail cache and reloaded through the app. The server flags and app flags agreed at all three stages. Amounts below are paise.

| State | Paid | Share | Net | Result |
|---|---:|---:|---:|---|
| Active | 10000 | 10000 | 0 | Pass |
| Paused | 0 | 0 | 0 | Pass |
| Resolved | 10000 | 10000 | 0 | Pass |

Each deletion returned one row for the split, expense, membership and trip. A final query confirmed the trip was gone. This test exercised the cloud read path and client calculation. It did not exercise the pause and resume buttons or a second account.

### Regression checks

- `npx tsc --noEmit` passed. Jest passed 57/57 including three new cases in `tests/disputed-balances.test.ts`.
- `scripts/qa-offline-ledger.cjs` passed 21/23. The owner balance moved from −55000 to zero on pause and back to −55000 on resolution. All members had zero paid, share and net while fully paused. Cache reload, mixed bills and status-only checks passed.
- QA-03 (unmatched viewer) and QA-17 (standalone normalization of fallback metadata) failed during the QA-16 run. See the subsequent QA-17 retest.
- The simulator used the GitHub Actions native artifact with locally updated JavaScript. After the instrumented run, the standard entry bundle with the fix was installed, launched and verified byte for byte against the local bundle. The original CI artifact predates this fix.


## QA-17 retest · 18 December 2026

**App recovery passed against live Supabase. Schema rollout pending.** The standalone parser previously returned active for a JSON-only pause. Trip details and prefetch could also prefer stale cached flags over newer cloud JSON.

The trip store now resolves dispute state from explicit server fields first, embedded merchant JSON second and cached fields only when neither supplies state. It reads the flags before calculating balances, preserves dispute metadata during edits and clears reason, reporter, timestamp, amount and date on resolution.

### Signed-in iPhone 13 simulator · iOS 15.5 · 1.0.83 (83)

The QA entry in `scripts/qa-dispute-recovery.js` used the app's dispute and resolution methods on a disposable owner-only Supabase trip. The bill was 10000 paise and the disputed amount was 7500 paise. Each phase compared all nine dispute fields against a fresh server read, seeded the opposite cached state for prefetch and detail loading, then removed the fixture cache for a cold read.

| State | Server JSON | Prefetch | Stale detail cache | Cold load | Paid / share / net in paise |
|---|---|---|---|---|---|
| Paused | Pass | Pass | Pass | Pass | 0 / 0 / 0 |
| Resolved | Pass | Pass | Pass | Pass | 10000 / 10000 / 0 |

All four temporary rows were deleted and a final query confirmed the trip was absent. The original trip was opened read-only and showed one paused payment and “All settled up” with zero net. The GitHub Actions native runtime used local JavaScript. The standard entry bundle was reinstalled, launched and byte-verified after testing. Fixture chat delivery was suppressed. Button taps, a second device and offline write retries remain unverified.

### Schema and automated checks

- A live select of is_paused returned PostgreSQL 42703. The deployed app data path still needs the JSON fallback. The CLI had no administrative session, so the live schema was left unchanged.
- Before enabling the seven November dispute columns, review legacy records where JSON and explicit state conflict. The prepared [recovery migration](../supabase/migrations/20261218000000_recover_legacy_expense_disputes.sql) follows the November migration and treats blank, default-active dispute columns as newly initialized. Apply together during initial rollout to avoid masking existing JSON pauses. The optional amount and date remain in JSON.
- `scripts/qa-dispute-migration.cjs` ran the recovery twice on seven isolated PGlite records. Legacy pauses recovered, malformed input was tolerated, and settled status, existing dispute details, amounts and merchant payloads were preserved.
- TypeScript passed with zero errors. Jest passed 62/62. The offline ledger passed 22/23 including JSON-only recovery. QA-03 was still open at this stage.


## QA-18 retest · 18 December 2026

**Create and retry paths passed. Historical allocations remain unresolved.** The signed-in iPhone 13 simulator on iOS 15.5 ran 1.0.83 build 83 using the GitHub Actions native app with local JavaScript. All Expenses showed 134 bills, 20 loaded initially, and the new “Cloud splits missing” warning on affected rows.

### Account comparison

| Check in the same test run | Result |
|---|---|
| Cached and Supabase expense counts | 134 each |
| IDs only in cache / only on server | 0 / 0 |
| Different amounts for matching IDs | 0 |
| Server bills without allocation rows | 8, all 8 flagged in cache |

The earlier three unmatched IDs were absent from the current difference set. The earlier audit did not retain their identities, so this cannot establish whether they synced or were removed. The earlier six and current eight missing allocation sets are separate snapshots. No existing bills were re-uploaded, deleted or assigned guessed shares by the QA test. A matching bill total alone cannot verify who owes what.

### Cause and change

Previously the add path ignored the final upload outcome. A detail refresh could discard a local UUID after a failed read, while the background trip upload could write expenses without their allocations. These are reproducible failure paths. The exact cause of the older account differences remains unknown.

- New creates retain their retry state, stable split IDs and a creation token. A trip detail refresh retries the signed-in creator's queued work and verifies the parent before inserting shares. Retrying allocations alone cannot recreate a deleted parent.
- Incomplete expense reads retain local rows. A complete read can remove a missing previously confirmed bill. Explicit deletions override retries. Older unmatched bills without a creation token stay local for review. Personal totals queries no longer overwrite detailed cache entries.
- All Expenses distinguishes pending sync, unverified local bills and missing cloud split rows. No database migration is required for this change.

### Simulator and Supabase regression

`scripts/qa-expense-sync.js` exercised the production store on an owner-only friend ledger using a 10001-paise settlement fixture to suppress chat and push messages. The test intercepted only the fixture's first expense insert and first split write. Subsequent reads and retries used live Supabase.

| Scenario | Observed outcome |
|---|---|
| Failed create followed by prefetch | Pending bill survived alongside an unverified legacy bill |
| Retry with a failed allocation write | One remote bill retained the embedded 10001-paise share and the app queued the allocation |
| Refresh and replay of the original pending cache | Exactly one bill and one matching split with the original split ID. Legacy bill remained local |
| Clear fixture cache and reload | One confirmed bill, 10001 paise allocated and zero net for the sole member |
| Cleanup | Deleted one split, bill, membership and trip. Verified trip absence and removed the temporary cache |

The standard entry bundle was reinstalled, launched and byte-verified. Jest passed 67/67 including five reconciliation tests. TypeScript passed. The offline ledger passed 22/23 with QA-03 outstanding at that stage. The test covered simulated write failures on one device. It did not validate two simultaneous editors, a physical network interruption or a restore of historical missing allocations.


## QA-19 retest · 18 December 2026

**Participant count fixed locally.** On the same direct bill, the original card displayed “Split among 1 members” while reporting 5000 paise owed. After the fix it displayed “Split among 2 members”. Friends, the chat header, the card and Bill Details agreed.

### Evidence and scope

The signed-in Supabase read returned two trip members, a 10000-paise equal bill and one full-amount split row with neither a member ID nor a profile ID. The saved message carried a count of one. The ledger reconstructed two 5000-paise shares using its equal-split rule. The historical server row remains unassigned. The reconstructed shares describe the app calculation, and cannot independently establish the original payer's intent. No existing bill, allocation or chat message was edited.

ChatView now derives count and personal impact from the same normalized shares for saved and generated cards. It no longer invents half a bill when the other participant has no share. The normalizer can use embedded allocations when table rows have no participant identity. A genuine single allocation displays “1 member”. Paused bills show no personal impact.

| Check | Result |
|---|---|
| Interactive iPhone 13, iOS 15.5, 1.0.83 build 83 | Scrolled Friends, typed a search and opened its single result. The result and chat header showed 5000 paise receivable |
| Chat and View Bill | Card showed 2 members and 5000 paise receivable. Bill Details showed a 10000-paise payment, equal split, 2 members and 5000 paise each |
| Message input | Typed a test draft, cleared it and verified the empty placeholder. Nothing sent |
| Live Supabase fixture | Temporary owner and synthetic guest. A 10001-paise bill produced two linked rows of 5001 and 5000 paise. After clearing the fixture cache, the card count was 2 and both card impact and owner net were 5000 paise |
| Cleanup | Removed two split rows, one expense, two memberships and the trip. Verified trip absence and removed the fixture cache |
| Automated checks | TypeScript passed. Jest passed 73/73 across four suites, including the unassigned row, embedded allocation, single-member, odd-paise and paused cases |

The simulator used the GitHub Actions native runtime with locally updated JavaScript. The automated test in `scripts/qa-participants.js` used the settlement category to suppress outbound notifications. The interactive walkthrough used the reinstalled, byte-verified standard entry bundle. No release or production data repair was performed.

## QA-03 retest · 18 December 2026

**Reproduction.** An authenticated viewer missing from the cached member list inherited the first member's 30000-paise share in the offline ledger. The same fallback in Analyser could also mark the first member's payments as “Paid by You”.

**Change.** Analyser and All Expenses share one calculation in `src/services/expenseAggregator.ts`. It resolves the viewer by identity or phone through `findMyMember`. Until a match exists, the personal share is null, the payer flag is false and the expense has no current-user tag. Both payer filters exclude unresolved rows. Group spending stays visible. Personal totals show a dash if all rows are unresolved and a notice if some rows are excluded. The same rule applies to the share-report text. Group chat balance and trip info also no longer substitute the first member when the viewer is unmatched.

**Automated checks.** Jest passed 78/78 across five suites. The offline ledger passed 23/23, including a stricter assertion that distinguishes unknown membership from a confirmed zero share. Regression tests cover an absent identity, a partial list, reordered members, a normalized phone, an authenticated profile and a matched nonparticipant. QA-12 was still open at this stage. See its retest below.

### Signed-in Supabase and simulator verification

`scripts/qa-viewer.js` created a temporary group with a synthetic guest and a 10001-paise bill paid by that guest. The settlement category suppressed chat and push notifications. A live Supabase read verified the viewer's 5001-paise allocation and the guest's 5000-paise allocation. After clearing the fixture cache and reloading, the app processed the same authenticated response with the viewer omitted locally, then with the viewer restored behind the guest. This simulated partial membership loading. No server permissions or membership policies were changed. The test removed two split rows, the bill, both memberships and the trip, then verified trip absence.

On the iPhone 13 simulator running iOS 15.5, computer control selected both test views in Analyser, opened Transactions and All Expenses, and typed QA03 into search. The two in-memory copies were the same server bill in different membership states. The combined search total of 20002 paise was test data only.

| Membership view | Bill total in paise | You Paid | Your Share | Transaction and history |
|---|---:|---:|---:|---|
| Pending | 10001 | — | — | Membership unconfirmed, no personal badge |
| Matched | 10001 | 0 | 5001 | Guest payer, exact personal share |
| Mixed | Both rows visible | Matched only | Matched only | Analyser displayed the exclusion notice |

TypeScript passed with zero errors. The simulator used the GitHub Actions native runtime for 1.0.83 build 83 and local JavaScript. The standard entry bundle was reinstalled, launched and byte-verified. No test views remained in the persisted trip list or Analyser cache. No release was published.

## QA-12 retest · 18 December 2026

**Reproduction.** The original offline case used two members and a bill with an unknown payer ID. The store replaced it with the administrator's ID and generated equal shares. The same case now keeps the original ID. No payer credit or participant debt is posted while attribution is unresolved.

**Resolution rules.** An explicit payer ID in the expense metadata takes precedence because the server's paid_by field may identify the uploader. Otherwise the store checks the recorded paid_by ID. Member, profile and user IDs must identify one member. A name, role or position in the list cannot establish the payer. The expense stays visible in gross spending. Personal totals and settlement balances exclude unresolved allocations. A fresh read can restore the calculation when the missing IDs resolve.

Missing, duplicate or unmatched participant identities also prevent posting the bill. The narrow QA-19 exception remains for a two-member equal bill with a known payer and one anonymous row covering the entire bill. Embedded participant data takes precedence over an anonymous row. QA-11 rounding was still open at that stage.

### Live Supabase and interactive simulator checks

**Passed on iPhone 13, iOS 15.5, 1.0.83 build 83.** The signed-in test in `scripts/qa-payer.js` created a 10001-paise expense with an owner and a synthetic guest. It verified two linked shares of 5001 and 5000 paise. The test changed only the temporary bill's embedded payer ID to an unknown UUID and set its name to the owner's display name. The uploader ID remained valid. After clearing the fixture cache and reloading, both members had zero paid, zero share and zero net in the ledger. Restoring the guest payer metadata and reloading with the prior cache restored the owner net to −5001 and the guest net to +5001 paise.

The test deleted two splits, one expense, two memberships and the trip, then confirmed the trip was absent. Two in-memory snapshots of that same bill supported the computer-control walkthrough. They represent two states of a single test bill.

| Screen | Unverified payer | Verified payer |
|---|---|---|
| All Expenses | Unknown payer, no personal share badge | Paid by QA guest, personal share 5001 paise |
| Bill Details | Unknown payer, excluded from balances, both shares unconfirmed | Guest paid the bill. Owner owes 5001 paise and guest share is 5000 paise |

Opened both bills, scrolled the breakdown and searched for QA12. The first automated typing attempt entered only Q2. Retrying with individual keys returned both expected rows. The cause of the dropped characters was not established.

**Regression checks.** TypeScript passed. Jest passed 83/83 across six suites. Offline ledger passed 23/23. The QA-12 assertion in `node scripts/qa-local.cjs --normalization-only` passed. Three QA-11 cases still failed at that stage. See the QA-11 retest below. The regular entry bundle was reinstalled on the GitHub-built native runtime, launched and byte-verified. No release or historical data repair was performed.

## QA-11 retest · 18 December 2026

**Cause.** The old normalizer ignored small differences. For larger negative differences it used floor division and applied a negative remainder a second time. The create and edit forms also tolerated discrepancies of up to five paise.

**New writes.** The expense forms parse decimal text into integer paise. Equal previews and auto-filled inputs use the same remainder rule as the ledger. Custom amounts must add up exactly before submission. The store independently rejects invalid allocations on both create and edit before mutating the cache or contacting Supabase.

**Existing bills.** A balanced split keeps its exact values. For mismatched equal bills the app divides among the identified participants. For mismatched custom or untyped bills it preserves relative weights and assigns spare paise to the largest fractional remainders, breaking ties by member ID. This is a local recovery policy. It cannot establish the original intended shares. Invalid or unsafe inputs stay out of balances. No historical cloud record is rewritten.

| Input shares for a 100-paise bill | Old total | Recovered shares | New total |
|---|---:|---|---:|
| 50 + 50 | 100 | 50 + 50 | 100 |
| 50 + 49 | 99 | 51 + 49 | 100 |
| 55 + 56 | 98 | 50 + 50 | 100 |
| 100 + 11 | 98 | 90 + 10 | 100 |

**Live Supabase verification.** A disposable trip used the signed-in owner and a synthetic guest. The store rejected a 99-paise create and a 101-paise edit against 100 paise. Server reads confirmed no invalid write. For each table row, the test seeded the raw shares directly on the disposable bill, cleared the cache and reloaded. All four recovered pairs matched the table and the two member balances summed to zero. Server reads showed the raw shares unchanged. Direct database writes can still persist inconsistent totals. No database constraint was added. Cleanup removed two splits, one expense, two memberships and the trip, then verified the trip was absent.

**Simulator verification.** The iPhone 13 on iOS 15.5 ran the GitHub Actions 1.0.83 build 83 with locally updated JavaScript. After cleanup, four in-memory snapshots of the same test bill populated All Expenses. Using computer access, I verified the displayed shares of ₹0.50, ₹0.51, ₹0.50 and ₹0.90 in table order. I opened the last bill and confirmed ₹0.90 + ₹0.10 against ₹1. In Edit Splits I scrolled, changed ₹0.90 to ₹0.89 and tapped Save Updated Bill. The form stayed open and required shares totaling ₹1. The regular app bundle with the fix was restored and verified byte for byte. No release was published.

**Regression checks.** TypeScript passed with no errors. Jest passed 91/91 across seven suites, including eight rounding tests covering 2,400 combinations of amounts and participant counts. The offline ledger passed 23/23. The normalization checks (`node scripts/qa-local.cjs --normalization-only`) passed 5/5, including the three previously failing QA-11 cases and QA-12.


## QA-02 retest · 19 December 2026

**App fixed. Live database constraint pending.** QA-11 already guarded the calculator and store. Both custom share fields still removed every character except digits and periods before validation. That converted a negative share to a positive one. Add and Edit now preserve the original text so the integer-paise parser can reject it. Zero remains valid.

**Simulator with computer access.** On iPhone 13, iOS 15.5, GitHub Actions native build 1.0.83 (83) with updated JavaScript, All Expenses showed ₹0.01 for the test owner. I opened the isolated snapshot of the test bill, confirmed ₹0.01 and ₹0.99, opened Edit Splits and scrolled. The first paste did not change the field. Typing a minus produced −0.01 alongside 0.99. Save Updated Bill kept the signed value and form open with “Enter non-negative shares with up to two decimals totaling ₹ 1.” Stripping the sign would have made the total pass. The regular fixed bundle was restored, launched and byte-verified. Create was tested through the store, without a separate Add screen walkthrough.

**Signed-in Supabase test.** The QA-02 mode of scripts/qa-rounding.js used a disposable trip and synthetic guest. Server reads confirmed that −1 + 101 paise created no bill and 101 + (−1) left a 50 + 50 bill unchanged. A direct write bypassing the store succeeded. After reloading −1 + 101 from the server with the cache cleared, the app flagged the allocation and excluded it from balances. The 1 + 99 control reloaded correctly with opposite balances. Cleanup removed both splits, the expense, both memberships and the trip. A final read confirmed the trip was absent.

**Database follow-up.** The [migration](../supabase/migrations/20261219000000_nonnegative_expense_splits.sql) checks both amount and share_amount on new inserts and updates. NOT VALID leaves existing rows untouched for review. The signed-in app session cannot deploy schema changes. No live migration was applied. [Isolated PostgreSQL test](../scripts/qa-negative-migration.cjs) passed on PGlite 0.3.14, including repeat application, four rejected inserts, two rejected updates, zero, positive and nullable legacy controls, and preservation of historical rows.

**Regression checks.** TypeScript passed. Jest passed 95/95 across seven suites and the offline ledger passed 23/23. The original negative-share reproduction now returns valid=false with total 100 and difference 0. The local service run passed 13/17. The remaining failures cover neutral-owner suggestions, two voice balance queries and friend-summary precision. No other issue was changed.

## QA-01 retest · 19 December 2026

**Fixed locally.** The copilot treated every other member’s group net as a direct debt to or from the viewer. The original offline case returned both “you owe” and “owes you” for a neutral member. It now returns an empty list. The service groups balances by trip, checks integer paise, unique members and a zero sum, resolves the viewer with the trip store’s shared findMyMember helper and uses calculateSettlement. Only payments involving that member become group cards. Unresolved identities cannot fall back to a display name or admin. Group cards use the trip currency.

**Signed-in Supabase and app verification.** [Simulator test entry](../scripts/qa-personal-balances.js) created a temporary group with two synthetic guests. Each case reread the stored splits, cleared the local trip cache and loaded the ledger before checking the personal cards. The server supplied the expense data. The app computed payments.

| Viewer, Asha, Bob net balances in paise | Expected and observed personal payment |
|---|---|
| 0, +60000, −60000 | None. Bob’s ₹600 payment to Asha stays off the viewer’s card list |
| −12345, +60000, −47655 | One outgoing payment of ₹123.45 to Asha |

Cleanup removed two splits, one expense, three memberships and the trip. A server read verified the trip was gone. No real contact, payment, reminder or historical bill was involved.

**Simulator with computer access.** On the iPhone 13 running iOS 15.5, the GitHub Actions 1.0.83 build 83 ran updated JavaScript. The copilot received both test snapshots together as separate groups with an empty friend list. Bulk typing produced scrambled text, so I replaced it using individual keys and verified “Balance” before submitting. The local reply said “You owe QA Asha ₹ 123.45.” The only row was QA Active, −₹123.45, YOU OWE. QA Neutral had no action. No microphone, external voice service or payment flow was used. The regular fixed bundle was restored, launched and byte-verified.

**Regression checks.** After aligning the Expo file-system mock with the existing suite, Jest passed 102/102 across eight suites, including [seven personal balance cases](../tests/personal-balances.test.ts). Offline ledger passed 23/23. The service run passed 14/17 without scanner images. Remaining failures concern plural balance prompts, the missing friend summary and friend-summary precision. These were left for separate fixes.

## QA-05 retest · 19 December 2026

**Cause and fix.** The offline copilot treated a missing friend summary as proof that everyone had settled. In the original local test, “Who owes me?” returned “All balances appear settled up!” despite a 30001-paise receivable. The reply now uses the same personal balance rows as the cards when summary totals are missing, incomplete or still initialized to zero. The test now returns “Jainam owes you ₹ 300.01.” With no summary and no usable rows, the copilot says it cannot verify the balance.

**Regression coverage.** The [personal balance tests](../tests/personal-balances.test.ts) cover omitted, null, incomplete and zero-initialized totals, mixed directions including one paise, zero balances and unavailable data. The offline service run passed 15/17. QA-06 (plural “balances”) and QA-10 (precision with populated summary totals) remain open.

**Live Supabase.** The signed-in [test entry](../scripts/qa-personal-balances.js) created a disposable group with one synthetic guest. The owner paid 60002 paise. The test reread both 30001-paise shares, cleared the trip cache and reloaded. The owner and guest had equal and opposite balances. The test mapped the owner's net to a friend row and deliberately withheld the summary to reproduce the loading state. This tests live ledger reads and local fallback logic. It does not simulate a failure of the summary API itself. Cleanup deleted two shares, the bill, both memberships and the trip, then verified the trip was absent.

**Simulator with computer access.** On the iPhone 13 with iOS 15.5 and GitHub Actions native build 1.0.83 (83), I tapped “Who owes me?” with the isolated friend row and no summary. The copilot replied “QA Asha owes you ₹ 300.01.” Its one card showed +₹300.01 and OWES YOU. No reminder was sent. The test used local text processing with microphone auto-start disabled and no external AI provider.

**Final checks.** TypeScript passed. Jest passed 108/108 across eight suites. The regular bundle with the fix was restored, launched and byte-verified. No release or database migration was made.

## QA-06 retest · 19 December 2026

**Cause and fix.** “Show my balances” returned generic help because the pattern required a word boundary immediately after “balance”. The local parser and the code that checks AI responses now share one pattern accepting both singular and plural. The original offline reproduction returned “Jainam owes you ₹ 300.01.” The [regression tests](../tests/personal-balances.test.ts) check singular, plural, uppercase with punctuation and the unrelated word “imbalances”. Balance requests must return an informational CHECK_BALANCES action and preserve the amount in paise.

**Live backend and local processing.** The [QA-06 test entry](../scripts/qa-personal-balances.js) used the signed-in owner and a synthetic guest. It reread both 30001-paise shares of a 60002-paise bill from Supabase, cleared the trip cache and verified opposite net balances after reload. The test mapped the owner’s receivable to a friend row, withheld the summary and verified that the plural request returned one CHECK_BALANCES card. Cleanup removed both shares, the bill, both memberships and the trip. A final server read confirmed the trip was absent.

**Simulator with computer access.** The iPhone 13 on iOS 15.5 ran GitHub Actions native build 1.0.83 (83) with updated JavaScript. The first typing attempt displayed “Shut balances”. I replaced it with slower keystrokes and verified “Show my balances” before submitting. Using the isolated friend row, the copilot replied “QA Asha owes you ₹ 300.01.” One card displayed +₹300.01 and OWES YOU. No reminder was sent. The test covered typed input with local processing. Microphone transcription and external AI responses were not tested.

**Regression checks.** TypeScript passed. Jest passed 112/112 across eight suites. The offline service run passed 16/17. QA-10 remains open for rounding in replies with populated summary totals. The regular app bundle with the fix was restored, launched and byte-verified. No release or database migration was made.

## QA-10 retest · 19 December 2026

**Cause and fix.** The local copilot rounded each populated friend total to whole rupees before deciding whether anyone owed money. It returned ₹300 for 30001 paise and could call a one-paise debt settled. The app now compares integer paise and formats the reply with formatCurrencyAmount using the same preference as the Friends screen. Friend cards and the totals prepared for the AI context use that preference too. Formatting does not convert exchange rates.

**Reproduction.** With a populated summary and the prompt “Who owes me?”, the original service test returned “Friends owe you a total of ₹300.” After the change it returned “Friends owe you a total of ₹ 300.01.” All 17 offline service checks passed without scanner images.

**Backend.** The signed-in [QA-10 test entry](../scripts/qa-personal-balances.js) created a temporary Supabase group with a synthetic guest. The owner paid 60002 paise. The test read two shares of 30001 paise, cleared the cache and reloaded opposite net balances. It used the verified net to populate an isolated friend summary and checked the local reply and card. This exercises the ledger and formatting separately from the production friend aggregation API. The test deleted two shares, one bill, both memberships and the trip, then verified the trip was absent.

**Automated checks.** TypeScript passed. Jest passed 116/116 across eight suites. The [new tests](../tests/personal-balances.test.ts) cover ₹300.01, a one-paise debt, both directions with USD selected, and zero totals.

**Simulator with computer access.** The iPhone 13 on iOS 15.5 used the GitHub Actions 1.0.83 native build 83 with updated JavaScript. On the first attempt, a background refresh replaced the fixture with account totals. Both directions displayed fractional amounts. The simulator test now isolates its friend snapshot and can replay the verified net after cleanup. On replay, tapping “Who owes me?” returned “Friends owe you a total of ₹ 300.01.” The single QA Asha card showed +₹300.01 and OWES YOU. No reminder was sent. The test covered the displayed reply and card with local processing. It did not check audio pronunciation, microphone transcription or external AI responses.

**Simulator cleanup.** The restored Trips screen also showed two earlier QA-01 mock views. Cleanup removed exactly the two matching synthetic ID and name pairs from local storage. The test entry now blocks persistence of these views. After restoring and byte-checking the regular fixed app, the Trips screen showed normal trips without the test entries. No release or schema change was made.

## QA-09 retest · 19 December 2026

**Reproduction.** Apple Vision processed the five synthetic PNGs locally. The test removed “Expected amount” annotations before parsing. Fresh OCR reproduced the same three failures as the original audit. The [saved text](../scripts/qa-receipt-text.json) allows deterministic regression testing without image uploads.

| Sample | Before in paise | After in paise | Expected in paise |
|---|---:|---:|---:|
| Restaurant | 118000 | 182400 | 182400 |
| Grocery | 42500 | 162400 | 162400 |
| UPI | 8000 | 78000 | 78000 |
| Fuel | 126100 | 126100 | 126100 |
| Non-bill | None | None | None |

**Fix.** Vision read the labels and prices in two separate columns. The parser now verifies the sum of the items against the subtotal, then applies tax, fees and discounts and checks the result against the printed total. For the UPI screenshot a bullet appeared before 780.00. The parser previously treated the first digit as a duplicate currency glyph. It now preserves an attached leading 7 unless receipt arithmetic corroborates a correction. A separated duplicate glyph can still be corrected.

**Image handling and source labels.** The picker keeps the original quality and the image pipeline avoids enlarging small images. [Receipt layout](../src/services/receiptLayout.ts) uses OCR coordinates to pair amount labels with prices on the same row. Google Pay detection previously accepted a recipient address ending in @okaxis or similar bank handles. The scanner now looks for explicit branding or a Google transaction ID and keeps identified paper invoices generic. Removed the ₹/7 correction button from both payment review modes and Add Expense. Manual amount editing remains available. Missing amounts prompt for entry and rescanning clears the previous amount.

**Live backend.** The [signed-in test entry](../scripts/qa-scanner.js) parsed the five annotation-free OCR texts and used the store to create four temporary bills in Supabase with a synthetic guest. Server reads verified 182400, 162400, 78000 and 126100 paise and two equal shares per bill. The non-bill created no record. Cleanup deleted eight shares, four expenses, two memberships and the trip. A final read confirmed the trip was absent. No images or OCR text were sent to the backend.

**Simulator with computer access.** On the iPhone 13 running iOS 15.5 with the GitHub Actions 1.0.83 native build 83, all five shared-text reviews matched the table. The initial non-bill screen showed a blank amount with an incorrect ready message. The subsequent image test used the actual five PNGs in the simulator cache, the app's image preparation and a [local reader](../scripts/qa-scanner-images.js) backed by [Apple Vision on the Mac](../scripts/qa-scanner-vision.swift). The reader removed expected-value captions. Both paper images displayed the correct totals and “Bill / Receipt” with manual editing. Computer access timed out while advancing to the UPI image. Replaying the saved OCR boxes from the simulator's processed UPI, fuel and non-bill images verified 78000, 126100 and no amount, respectively, all with unknown provider. The follow-up below completes the screen checks.

**Scope and regression checks.** The [scanner regression tests](../tests/receipt-amounts.test.ts) include column layouts, decimals, branded payment screenshots, bank handles and a non-bill. Jest passed 137/137 across nine suites, TypeScript passed and the local suite passed 22/22 including the five Vision outputs. Camera capture, gallery permissions, production OCR providers and the user's own bill photos were not tested. No release was published.

**Initial restoration attempt.** The regular fixed JavaScript bundle was prepared. Automatic approval review timed out on the simulator install command and its retry. The isolated image runner remained installed at that point.

**Computer-access retry · 19 December.** Replayed the five synthetic images with the saved local Apple Vision coordinates on the iPhone 13. I opened all five review screens and confirmed ₹1,824 for restaurant, ₹1,624 for grocery, ₹780 for UPI and ₹1,261 for fuel. All showed “Bill / Receipt” and retained Edit Fields. The unbranded UPI sample had no Google Pay label or ₹/7 correction button. The non-bill showed ₹ -- and “Enter a valid amount” with the amount field open. No payment or expense was submitted during replay. The earlier backend checks still apply.

**Restoration complete.** After the temporary staging files were cleared, I regenerated the regular JavaScript bundle from the workspace using the Expo Router entry and the existing GitHub-built native app. I installed it on the simulator, verified the installed bundle byte for byte and confirmed that the signed-in Trips screen opened without the image test runner.


## QA-04 retest · 19 December 2026

**App fix verified locally. Historical data remains unresolved.** Both trip detail refresh and background prefetch could keep stale shares when the cache contained as many or more rows than Supabase. Both paths now check that split reads finish successfully before reconciling. Cloud rows take priority, followed by embedded bill shares when rows are absent. Unverified cached shares are retained separately and cannot establish debt. An unrecognized payer stays unresolved. New unsynced edits are marked for review and survive refresh. A missing parent does not trigger an automatic upload of an edit.

**Signed-in comparison.** Across the cached trips, 133 local and 133 authenticated Supabase expenses matched by ID, amount, normalized payer, allocation status and member shares. No local-only or cloud-only bills or pending changes were found. Eight cloud bills lacked split rows and none could be fully recovered from metadata. Across all bills, six had unconfirmed participants and three had unresolved payers. These counts overlap with the missing-row count. Agreement between devices and the server cannot establish who paid or participated. No historical bills were changed. Older unmarked local edits cannot reliably be distinguished from stale data.

**Backend.** The [simulator test script](../scripts/qa-cache-reconciliation.js) used a disposable trip and bill. Both loaders replaced a stale payer and a 9,001/1,000 paise split with the server payer and 5,001/5,000 paise. Removing the split rows exercised the metadata fallback. Removing the embedded shares isolated the stale cache. The unknown payer and marked local edit checks passed, with no automatic upload. The test removed both shares, the bill, both memberships and the trip and verified the trip was absent.

**iPhone 13 simulator, iOS 15.5, app 1.0.83.** Computer access confirmed three in-memory views of the test bill in All Expenses. The verified share was ₹50.01. A simulated unsynced edit showed ₹90.01 and “Local edit · review sync”. The missing-share view showed “Participants unconfirmed” and “Cloud splits missing” without a personal share. Opening Bill Details showed “Excluded from balances” and zero split members. Returning to the list preserved all three states. The test seeded the unsynced edit rather than interrupting a real network request.

**Regression checks.** Jest passed 142/142 across nine suites including five new [reconciliation tests](../tests/expense-sync.test.ts). The offline ledger passed 23/23 and TypeScript passed. No migration or release was published.

## QA-07 retest · 19 December 2026

**Cause and fix.** About displayed 1.0.36 build 37, the sidebar displayed 1.0.36 and Profile displayed 1.0.31. All three now use the same installed version as Settings. About also reads the native build number, displays the platform instead of assuming a production release and allows its badges to wrap.

**Release services.** The app reads installed metadata locally. Supabase has no role in this label and no account records were changed. Read-only requests returned HTTP 200 from Apple’s bundle lookup (1.0.78) and GitHub’s latest release endpoint (v1.0.84-android-84). On the first simulator pass Settings advertised that Android release as a store update on iOS. The iOS update check now uses only Apple’s listing. Android retains its Play and GitHub paths.

**Simulator.** Used the existing GitHub Actions iPhone 13 simulator app on iOS 15.5 with updated JavaScript. The installed Info.plist reported 1.0.83 and build 83. Computer access confirmed About showed “Version 1.0.83 (Build 83)” and “iOS”, Profile showed “Split Your Trip • v1.0.83” and the drawer showed “v1.0.83”.

**Final iOS check.** Verified the installed JavaScript bundle against the exported file. Settings showed “v1.0.83 (83)” with no Android update banner. Tapping App Version & Updates returned “Up to Date” for v1.0.83. Reopening About from Settings confirmed the native version and build again.

**Coverage.** Jest passed 147/147 across ten suites. The [version tests](../tests/app-version.test.ts) cover native metadata priority, iOS release selection, an empty Apple response and the three UI bindings. No Android device, store installation or update download was tested. No release was published.


## QA-08 retest · 19 December 2026 UTC

**Fixed locally.** The direct `/modal` route previously rendered Expo instructions. Direct entry to `/center-action` bypassed the tab press handler and could render an empty view. Both now redirect to Trips and request the existing Add Expense menu once. The plus and close controls have accessible labels.

**Computer access on iPhone 13, iOS 15.5, 1.0.83 build 83.** The signed-in simulator test opened `/modal` through the router. Add to a Trip opened Select a Trip and closing returned to Trips. After restoring and verifying the regular JavaScript bundle, `splityourtrip://center-action` opened the same menu and closed to Trips. Tapping plus from Friends, Trips, Analyser and Profile opened the menu in all four cases. Closing returned to the originating tab each time. On Analyser, computer access used the visible button because the accessibility snapshot omitted the tab controls.

**Supabase.** The [read-only menu check](../scripts/qa-menu-read.js) found 32 distinct linked trips, all readable. All nine locally filtered picker IDs matched accessible backend trips. The UI showed nine choices. The expense count was 133 before and after opening the menu. No expense was submitted. This check did not independently classify group and friend trips on the server.

**Regression checks.** TypeScript passed with zero errors. Jest passed 147/147 across ten suites. Route behavior was exercised on the signed-in iOS simulator. Android, web and signed-out entry were not tested. No release was published.


## QA-13 retest · 19 December 2026 UTC

**Fixed locally.** The original observation was 116 expenses followed by 135 on a later visit. The account now has 133 in the tested trip set. Analyser used a separate master cache, merged stale active-trip rows over saved expenses and started new network reads when the store revision changed. The bulk refresh also skipped one of 32 PostgreSQL UUIDs because it checked only versions 1–5.

**Changes.** Analyser and All Expenses now read the same per-trip data. A saved empty list stays empty. A missing or malformed cache can fall back to available local data with an incomplete status. Focus and manual refresh request cloud details. Identical concurrent requests share a fetch. Store revisions reload local data without restarting the cloud request. Superseded reads cannot overwrite newer results. The screens indicate updating totals and offer retry after failure. Incomplete member or expense responses are rejected before updating caches.

**Signed-in simulator and Supabase.** The [QA-13 test](../scripts/qa-analyser-refresh.js) froze membership, hid one trip in memory and simulated a failed initial refresh. The first diagnostic run recovered the original cache but reported an unsuccessful sync. The stricter rerun required the hidden rows to come from a live detail refresh with cache writes staged in memory. No bills were created or edited.

| Check | Observed result |
|---|---|
| Simulated incomplete Analyser | 130 expenses, ₹1,07,406.48, visible saved-data warning with retry |
| Computer access on iPhone 13, iOS 15.5 | Tapping retry recovered three bills worth ₹300.00 and cleared the warning |
| Authenticated backend | 32 trip detail writes in the test cache. All 133 IDs and integer amounts matched Supabase. Two refresh calls including the simulated failure |
| Analyser after retry | 133 expenses, ₹1,07,706.48 before opening history |
| View All Expenses | Same count and total with the first 20 of 133 rows displayed |

**Coverage.** Five new [report tests](../tests/expense-viewer.test.ts) cover saved corrections, deleted bills, missing and malformed cache data and duplicate trip IDs. TypeScript passed. The failure was simulated. Android, web and a physical network interruption were not tested.

**Final check.** Restored and verified the regular 1.0.83 build 83 simulator bundle. Analyser showed 133 expenses over 48 active days and ₹1,07,706.48 with no warning. Jest passed 152/152 across ten suites. No release was published.

## QA-14 retest · 20 December 2026 UTC

**Reproduction.** On iPhone 13, iOS 15.5, app 1.0.83 build 83, launching the settings URL while the old app was running opened group chat. Normal navigation had previously reached Settings. Expo Router and a separate root listener both handled trip links. The listener had no settings branch and pushed the base trip instead. Other shortcut handlers also searched query values for route keywords.

**Fix.** Expo Router handles valid trip paths once. The [trip link matcher](../src/services/tripLinks.ts) keeps shortcut listeners from overriding the destination. Settings requests the roster even when the trip is already cached, uses findMyMember and no longer infers admin rights from an empty roster. On a cold launch, Back originally exposed a splash screen whose timer had been cancelled. The splash route now checks for a trip launch when it regains focus after authentication loads.

**Backend.** The [read-only simulator check](../scripts/qa-trip-links.js) verified the signed-in account, matched its membership and cached trip name against Supabase, and checked a bill in that group. Three members and two expenses were returned. All three shares for the selected bill summed to its stored amount in paise. No settings or expense changes were submitted.

**Computer access.** On the corrected routing bundle, these destinations were checked with the app running.

| Destination | Direct URL result | In-app result |
|---|---|---|
| Trip Settings | Correct group and three members. One Back returned to Trips | Trip Info menu opened the same settings |
| Trip Info | The members query selected the roster and displayed member controls | Chat header opened the group summary with two expenses and three members |
| Bill Details | Correct group, amount and three-person breakdown | View Bill in chat matched the direct link |
| Add Expense | Amount and description survived, including “friends” and “trips” in the description | Add Expense from Trip Info opened a blank form for that group |

**Final retest.** The final regular simulator bundle was verified against the export. With the app closed, the settings URL opened Trip Settings with three members. One Back tap returned to Trips. The four warm-link checks above preceded the final splash return adjustment. TypeScript passed and Jest passed 163/163 across eleven suites, including eleven [trip link tests](../tests/trip-links.test.ts). Android, web, signed-out flows and cold launches of the other three destinations were not tested. No release was published.

## QA-21 · Unexpected friend and balance after login · 20 December 2026 UTC

**High priority. App fix verified locally. Database rollout and historical review pending.** An authenticated read confirmed a two-person split with a friend_id referencing a third profile absent from both member rows. The reported phone matched the registered participant. The cached summary matched the net of five allocated bills. Two more records lacked split rows. Four of 23 direct splits created by the inspected account had a nonempty friend reference outside their linked roster. These are review candidates, not four confirmed disclosures.

**Reproduction.** In an isolated run of the production Friends summary with mocked data, set A as creator and payer of a 50000-paise bill allocated entirely to B. Set the trip's friend_id to C while keeping only A and B on the roster. With those rows readable, C and B both saw one friend and a 50000-paise payable. A saw a 50000-paise receivable. A fourth user with no associations saw zero friends and zero balance. Actual visibility to C under live database permissions was not tested.

**Cause and follow-up.** The [Friends query](../src/services/friendsApi.ts) includes friend_id matches. If findMyMember cannot identify the viewer, the two-member fallback guesses the viewer by role. QA-03 addressed reporting screens and did not remove this fallback. Require confirmed identity before attributing debts, test account switching, and review the affected references and phone-linking logic separately. The source of the original incorrect write is unknown. No production records were repaired.

### QA-21 retest · 20 December 2026 UTC

**App fix.** [Friends](../src/services/friendsApi.ts) now requires one accepted, nonconflicting membership linked to the signed-in ID. Neither a friend pointer, the creator role, a chat, nor a phone match can stand in for that link. Trip discovery also stops using friend pointers as proof. Local pending creations require the owner and a matching member. Opening an existing chat no longer rewrites a friend pointer based on a name. The current session must match the profile and summary cache. Late responses from an earlier session are ignored. Older summaries are rebuilt on the next successful read. This can leave a previously cached list empty until the first online refresh.

**Simulator and live reads.** On the signed-in iPhone 13 simulator, version 1.0.83 build 83, the [diagnostic](../scripts/qa-friend-isolation.js) supplied a legacy contact in memory. The store read it and never displayed it, then wrote a verified summary. All 14 direct chat destinations in the displayed list matched active membership rows in Supabase. Computer access confirmed Friends opened without the synthetic contact. Searching by the reported number’s last four digits returned the existing balance because this account is a confirmed participant. No historical bills or pointers were repaired. No other person's account was accessed.

**Database rollout pending.** The [migration](../supabase/migrations/20261220000000_verified_guest_claims.sql) takes the authenticated ID and confirmed phone from Supabase, skips ambiguous or already-linked guests, and restricts the legacy function. The app no longer falls back to client-side reassignment. Automatic guest linking requires the new function and a confirmed auth phone. Until deployment the old backend function remains unchanged. The [local PostgreSQL test](../scripts/qa-verified-claims.cjs) passed repeated migration, eligible guest, conflicting ID, existing member, declined status, duplicate matches, wrong country code, conflicting split, unconfirmed phone and anonymous permission checks. No production migration or release was made. Review existing database access policies separately before treating this as server-enforced isolation.

**Regression.** TypeScript passed. Jest passed 172/172 across 12 suites including nine [isolation tests](../tests/friend-isolation.test.ts). The offline ledger passed 23/23. The regular bundle was restored and verified. Tapping Friends after startup showed 18 entries and no synthetic contact.

**Remaining checks.** Account switches, an unrelated account and a newly registered account were simulated against the production summary code with test data. Physical-device and multi-account live login testing remain outstanding. The first signed-in comparison found 21 API contact IDs and 18 distinct lowercased names. Both store and UI suppress duplicate names. Review same-name contacts independently of membership validation.

## Edge-case pass after the numbered QA fixes

Run this matrix again on the release candidate after the remaining numbered fixes. Record the build, starting account and fixture type without personal identifiers, expected and observed results, and cleanup. Use controlled test accounts for cross-account checks.

| Scenario | Expected result |
|---|---|
| Fresh A, empty B, sign out and rapidly switch A → B → A with delayed requests | No previous profile, contact, trip, unread count, notification or balance appears, even briefly |
| Third-party pointer, missing or duplicate membership, conflicting IDs, invited or declined member | No inherited debt, unrelated friend, personal report amount or chat access |
| Duplicate names, recycled phone, country prefixes and guest-to-registered transition | Distinct identities remain separate, each authorized share counted once |
| Offline first launch, stale/wrong-owner cache, deletion, pending edit and reconnection | Only current-user data reappears. No re-upload of someone else's records |
| Two devices, partial reads, timed-out refresh, dispute and settlement races | Compare Friends, Trips, Analyser, history and bill details against the same backend snapshot |
| Direct links, notification and widget entry before and after switching accounts | Verify return navigation and ownership before displaying trip or bill data |

## Expense directory, reusable groups and trip closure — 2026-12-22

Existing group records retain their IDs, members, bills and chat. New standalone trips and trips created from a group use the trip type. Each child gets new member IDs and its own ledger. The creator must attend. A non-attending organizer can ask a Yes voter to create the trip. Poll conversion closes the poll. Refresh retrieves newer votes.

| Check | Evidence and outcome |
| --- | --- |
| Expense navigation | On the signed-in iPhone 13 simulator, version 1.0.83 build 83, the Expense tab showed All, Groups, Trips and Friends. Existing groups and the empty Trips state were visible. The planner showed Group chat & expenses and Members controls. |
| Address book | Searching for John returned both numbers of the simulator contact without an existing bill. The split picker also returned a device contact. No split was submitted to a real person. |
| Six-person planner | Computer access on the isolated simulator entry in scripts/qa-group-flow.js. A Yes vote changed 4 Yes to 5 with 1 No. The trip submission contained exactly the five attendees. Manual deselection of the sixth member produced the same roster. The fixture used the production planner component with an in-memory request function. |
| PostgreSQL migration | scripts/qa-group-planning.cjs ran in PGlite 0.3.14 with synthetic identities and the project schema subset. Passed two migration applications, unauthorized access rejection, vote changes, stale and foreign rosters, a 10-of-20 conversion, fresh member IDs, manual selection and duplicate conversion rejection. |
| Closing a trip | The local database rejected non-admin closure, stale balances and incomplete allocations. A debt of 10000 paise produced one private system message and zero copied expenses. Retry, blocked pair and paused bill checks passed. The message directs settlement back to the trip. Unlinked guests cannot receive private reminders. |
| Final verification | npx tsc --noEmit passed. The normal Expo Router bundle was restored and byte-checked on the simulator. The signed-in Expense screen showed separate rows for contacts sharing names but having different phone numbers. |
| Regression suite | 178 tests passed across 13 Jest suites. Coverage includes distinct registered profiles sharing a phone number, alternate phone numbers, and two-person groups and trips named like direct chats. |
| Store | All 27 offline checks passed in scripts/qa-offline-ledger.cjs, including foreign participants, edits and deletes, and message-only formatting. |

### Before deployment (superseded by the hosted run below)

The connected simulator backend returned the planning unavailable state. The app disabled posting and trip creation. No hosted schema change or live payment request was made. Apply supabase/migrations/20261221000000_groups.sql on a staging database with prior migrations first. Verify a poll and conversion across two signed-in devices, exclusion of a non-attendee, direct message delivery on closure, a blocked pair and a reconnect. Verify that group, child and friend chat histories remain separate and that the friend balance stays unchanged. The local database and simulator fixture checks cover these layers separately. Live integration is pending.

### Hosted deployment preflight — 2026-12-22

Zero-row reads against the configured Supabase REST endpoint returned HTTP 200 for trip type, roster identity and chat sender fields. The API returned 42703 for trips.parent_group_id and expenses.is_paused, is_disputed and status. It returned PGRST205 for group_polls and user_blocks. These results describe the exposed schema only.

Updated the groups migration to honor JSON dispute state when explicit fields are unavailable and check both legacy direct-chat block metadata and the optional block table. The local 20-user PostgreSQL suite passed on the current schema and again after removing the block table and explicit dispute columns. The legacy checks verified a disputed bill was excluded, a blocked pair received no reminder, and an unblocked pair reused its existing chat.

### Hosted groups run — 2026-12-22 UTC

**Historical failure, resolved in the ledger privacy retest below.** The production database accepted both migrations. Correct attendee selection and separate ledger rows did not prevent a non-attendee from reading private data.

| Check | Evidence and outcome |
|---|---|
| Deployment | Applied 20261221000000_groups.sql through the Supabase SQL editor. Verified parent_group_id via REST (200), anonymous poll table access denied (401), and execute permissions on group_plan and close_group_trip for authenticated users only among the two app roles. The SQL editor run did not verify CLI migration history. |
| Group creation | First live insert failed with 23502 because invite_code was required with no default. Applied 20261222000000_group_invite_default.sql and verified the generated default. The simulator retry created QA Circle 22D. Existing invite codes were left intact. |
| Live iPhone 13, iOS 15.5 | Used computer access with the 1.0.83 binary and scripts/qa-groups-live.js, which mounts the production planner and uses three separate in-memory sessions. Alex created the poll. Alex and Bea voted Yes, Cal voted No. Alex saw 2 Yes and 1 No. The database matched all three votes. This was one simulator switching accounts. |
| Hosted database transaction | Used the saved poll with synthetic user IDs in transaction-local auth claims. Conversion produced exactly Alex and Bea. Inserted a 20000 paise dinner paid by Alex, split 10000 each. Bea could not close it. Alex's stale snapshot was rejected. Correct balances produced one 10000 paise reminder in the Bea–Alex thread. Retry returned zero. Neither the group nor the direct thread acquired an expense. |
| **FAIL — excluded user privacy** | Before rollback, selected the authenticated role with Cal's claim and counted rows for only the synthetic child trip and private thread. Expected 0 expenses and 0 messages. Observed **1 expense and 1 message**. No message content was fetched as Cal. Existing permissive public policies on trips, trip_members, expenses, expense_splits and trip_messages require review. No global policy changes made. |
| Rollback and fixtures | Rechecked all three votes and zero child trips after rollback. Three synthetic Auth accounts, their profiles, group, roster and poll remain. No test debt or reminder from the transaction persisted. |
| Local regression | PGlite 0.3.14 passed again with required invite codes and both migrations, including 10 of 20, retries, legacy blocks and disputes. This suite does not reproduce the hosted access policies. |

**Repeat check.** In a second rollback transaction, the authenticated role's auth.uid() matched each synthetic account before counting. Only the row counts were read. Run [the regression script](../scripts/qa-group-visibility.sql) as a single transaction with the original unconverted poll. It adds a pass column to the comparison used in the dashboard.

| Identity | Expected expenses / messages | Observed | Result |
|---|---|---|---|
| Alex, payer | 1 / 1 | 1 / 1 | Pass |
| Bea, attendee | 1 / 1 | 1 / 1 | Pass |
| Cal, declined | 0 / 0 | 1 / 1 | **Fail** |

**Follow-up.** The ledger privacy retest below covers access for participants, an excluded voter and an unrelated account. The simulator restarted before live conversion and lost the temporary sessions. The database checks above used SQL, not the full mobile flow. Still pending on the standard app are live poll conversion, expense entry, closure, delivery and retry across devices, unchanged personal balance, separate chat histories, blocking and reconnect.

**Post-test restore.** TypeScript passed with zero errors. Verified the standard Expo Router bundle byte-for-byte after installation. On the signed-in iPhone 13 simulator, computer access selected Groups, Trips, Friends and All in sequence. Groups showed 8 group rows and no friends. Trips showed no group or friend rows. Friends showed 20 friend rows and no groups. All restored both sets. This account did not provide a positive child-trip listing check.

### Expense directory photos — 2026-12-23

The directory previously drew an icon for every row. It now displays the signed-in user's personal photo, each friend's saved avatar and group or trip image_url, including emoji presets. A failed or missing image falls back to the row icon. Friend profile lookup supports both profile_id and legacy user_id. No new contact permissions were added.

On the iPhone 13 simulator, All showed the personal photo and group emoji presets. Friends showed saved avatars and default icons for rows without photos. A dedicated trip photo and a deliberately broken URL were not visually tested. All 180 tests passed across 13 suites, including both friend ID formats.

### Requests tab — 2026-12-23

**Implemented and deployed to Supabase.** The standard app now includes Expense, Requests, Add, Analyser and Profile. Requests shows To do, Sent and Done with a pending count. It refreshes on focus, foreground, pull-to-refresh and once a minute while active. Each signed-in user has a separate view. Filing a reminder changes only that user's list and can be reversed. It never creates a payment.

| Where | Check | Observed result |
|---|---|---|
| iPhone 13 simulator with computer access, isolated PostgreSQL data | Bea opened a ₹100 settlement, voted Yes and accepted the Sunday hikers invite | 3 → 2 → 1 pending. The vote and accepted invitation appeared in Done. The settlement action generated the original trip's settlement route. |
| Same simulator, switched test identities | Cal declined the poll, Dee was unrelated, Alex was the organizer | Cal saw only the poll, then zero pending. Dee saw an empty list. Alex saw the outgoing ₹100 request and 3 of 3 votes in Sent. |
| Local database | Four users, membership and invite replay, block handling, malformed sender, anonymous access, filing and restoring, payment claims | Passed. Partial settlement reduced 10000 paise to 7500. The remaining payment moved it to Done. The payer recorded in expense metadata took priority over the account submitting the settlement. |
| Hosted database | Applied 20261223000000_request_inbox.sql and 20261223010000_request_links.sql via SQL editor | Verified authenticated execution and anonymous denial. The saved poll appeared in Alex's Sent and in Bea's and Cal's Done with their actual votes. |
| Hosted rollback test | Closed a synthetic trip under the three QA identities and tested invite acceptance | One ₹100 request in Alex's Sent and Bea's To do. Zero private requests for Cal. Invite acceptance passed. Temporary financial records and invitation rolled back. |
| Permanent links | Changed the closed trip name and update time after creating the reminder | Both participants retained the correct amount and renamed source. Cal still saw no trip request. The test changes were rolled back. Existing close calculations were preserved. |
| Standard signed-in app | Opened Requests and inspected Sent | Five visible navigation controls in the intended order. Existing payment requests and claims loaded from Supabase. |
| Automated checks | TypeScript and Jest | TypeScript passed. 183 tests passed across 14 suites, including stale account responses, invalid paise and original ledger navigation. |

**Limits and release risk.** The four-user simulator run used the production Requests component with a local test adapter. The hosted checks used database identities and one standard signed-in simulator session. No money moved. The simulator did not complete an external payment. Requests handles pending membership invitations. Existing flows that add accepted members directly do not generate invitations. The settlement screen shows the remaining balance and links to the source trip for the expense breakdown. Legacy reminders without stable IDs require an unambiguous original name, participant and timestamp match. They can be omitted if those details changed. The later ledger privacy retest resolved the direct-table failure.

Reproduction files include [the database tests](../scripts/qa-requests.cjs), [simulator entry](../scripts/qa-requests-simulator.js), [hosted checks](../scripts/qa-requests-hosted.sql) and [rename regression](../scripts/qa-request-links.sql). Run the local database test with PGlite 0.3.14 and add `--serve` for the isolated simulator entry.

**Final simulator check.** The installed app bundle matched the final Expo Router export byte-for-byte. With the saved account, To do showed zero pending, Sent showed a payment request and Done showed the empty state. Opening the sent request displayed Pending, Open conversation, Move to Done and Back to requests. Returning to the list left the request untouched. The earlier payment claims were no longer present at this check, so the corrected “You reported a payment” wording was not visually verified on a live claim.

### Ledger privacy retest — 2026-12-23

**Resolved the reported cross-user access failure.** The earlier database policies allowed unrestricted access even with row-level security enabled. Applied [verified guest claims](../supabase/migrations/20261220000000_verified_guest_claims.sql) and [ledger privacy](../supabase/migrations/20261224000000_ledger_privacy.sql) in the live Supabase SQL editor after a rollback-only rehearsal. The migration kept the permissions changes and rolled back its synthetic transactions. A separate post-commit regression also rolled back its fixtures.

Each ledger permits its creator or a uniquely linked, accepted participant. Membership in the parent group alone does not authorize a child trip. Personal records are creator-only. Split visibility follows the expense. Code joins require an active group or trip. The legacy guest claim now checks the signed-in user's verified phone. Existing group and Requests functions stayed in place.

| Test identity | Local simulator bills / shares / DM rows / trip members | Hosted expense / DM rows | Result |
|---|---|---|---|
| Alex, organizer | 1 / 2 / 1 / 2 | 1 / 1 | Pass |
| Bea, participant | 1 / 2 / 1 / 2 | 1 / 1 | Pass |
| Cal, parent member who declined | 0 / 0 / 0 / 0 | 0 / 0, previously 1 / 1 | Pass. Parent poll remained available. |
| Dee, unrelated user | 0 / 0 / 0 / 0 | Local only | Pass. Empty inbox. |

- **Live database** — [Three-user regression](../scripts/qa-group-visibility.sql) used authenticated role checks with distinct test identities. Both attendees retained edit access. Cal could not update the expense, enroll in the trip or add a private message. The group and Requests checks passed. Zero-row anonymous REST calls returned HTTP 401 across all 13 ledger, chat, poll, invite and settlement tables.
- **Local PostgreSQL and iPhone 13** — [Test backend](../scripts/qa-requests.cjs) reproduced the original failure before applying the policies. Reapplying the migration passed. The excluded and unrelated users could not change the test expense, delete or insert a DM, or add themselves. Pending invitation acceptance, repeat code entry and rejection of a private chat code passed. Computer access switched identities on the [simulator test screen](../scripts/qa-requests-simulator.js). Counts came from direct database reads under each user's role.
- **Standard app** — Restored the original signed-in app and verified the installed bundle. Expense showed groups and friends. Requests loaded a sent payment request without a retry warning. Stopped both temporary local servers.
- **Regression** — TypeScript passed and all 183 Jest tests passed in 14 suites. No real payment or external message was sent.

The four local identities used a simulator test adapter. The three live test identities ran in database transactions, with one saved account checked in the regular app. The scope was ledger access. This run did not audit other profile fields, storage buckets or offline copies already downloaded.

### Storage and offline privacy — 2026-12-23

**Findings.** Both Supabase buckets were public. Shared trip detail keys, queued messages and pending payment state could outlive a change of account. Earlier ledger policy tests did not cover these paths.

**Changes.** [Storage migration](../supabase/migrations/20261225000000_private_media.sql) scopes attachments to authorized trip participants, cover changes to trip managers and avatar changes to their owner. Other viewers of an avatar must share an eligible ledger. File changes also check uploader ownership. The client resolves supported old public references and new private references into three-minute signed links on demand. Files without a reliable identity stay inaccessible. The inventory included three older covers and three root avatar files without an embedded ID. Affected users may need to upload replacements.

[Offline storage](../src/lib/storage.ts) isolates keys by account. Sign-in changes invalidate in-flight cache reads, reset queued chat state and clear pending payment and notification state. Old shared histories are skipped. Only identifiable pending work is recovered from shared records. Locally copied receipts use account folders. These controls do not encrypt local storage or erase older copies, screenshots or downloads. Offline devices cannot learn about membership changes until they reconnect. Previously issued links may work until expiry.

| Check | Evidence |
| --- | --- |
| Local PostgreSQL | [Storage tests](../scripts/qa-media.cjs) passed with simulated Storage metadata and four identities. Applied the migration twice. Checked six attachment formats, legacy receipt, covers, avatar ownership, denied updates and deletes, removed membership and anonymous reads. |
| iPhone 13 simulator with computer access | Switched Bea → Cal → Dee → Alex → Bea in the QA screen using the local database and real device cache API. Alex and Bea saw 6 attachments, 1 bill and 1 direct message. Cal and Dee saw zero of each. Each new viewer started with an empty test key. Returning to Bea restored Bea’s value. |
| Hosted backend | [Rollback checks](../scripts/qa-storage-hosted.sql) passed in rehearsal under the authenticated role for Alex, Bea and Cal. Tests used temporary trip, expense and message rows. |
| Regression tests | TypeScript passed. All 188 tests passed in 15 suites, including [cross-account reads, legacy imports and device paths](../tests/media-privacy.test.ts). |
| Live deployment | Applied the tested migration after the simulator checks. All three hosted identity checks passed again. Rolled back fixture changes before commit. An independent query returned public=false for both buckets and four media policies. Anonymous requests to synthetic paths on each public endpoint returned NoSuchBucket. |
| Standard app | Verified the installed JS bundle on the existing 1.0.83 iPhone 13 simulator. With one saved login, checked Expense and Friends before deployment and after relaunch. Profile photo, photo cover, friend images and fallback icons rendered. Requests opened. |

**Coverage limits.** The four-user simulator fixture exercises account switching and file visibility counts. It does not log four users into the production storage API. Hosted tests verified policy decisions using database identities. No live multi-account binary upload, playback or download round trip was performed. No public client update was released. Older clients using public links can lose access until updated.

### Group poll creation — 2026-12-23

**Reported problem.** The attachment action dismissed the sheet and navigated to an attendance-only screen. Posting depended on a full group refresh and a local member match. The old screen eventually synced in the simulator, so the exact original failed submission was not reproduced.

**Change.** Group chat → paperclip → Poll opens a composer in the existing sheet. The calendar opens the poll list and trip controls in that sheet. The Post poll button is in the header. Regular polls accept 2–12 distinct options and allow multiple answers by default. Checking For a trip switches to exclusive Yes/No attendance. Switching back preserves the draft options. Attendance still uses the existing Requests and trip creation flow. Regular polls are visible in the group poll list and are excluded from trip creation. Use Refresh to fetch other votes.

**Backend.** [Local PostgreSQL test](../scripts/qa-group-planning.cjs) passed with 20 synthetic members. Checked multiple selections, single-answer enforcement, vote removal, invalid indices, duplicate labels, non-member denial, regular poll conversion denial and a 10-person trip. [Migration](../supabase/migrations/20261226000000_group_choices.sql) rehearsed and applied live. [Hosted test](../scripts/qa-choice-hosted.sql) posted both kinds of polls under Alex and Bea in the QA group, checked distinct votes and anonymous denial, then rolled back test records.

**Simulator.** In the [isolated six-member fixture](../scripts/qa-group-flow.js), entered a regular poll, disabled multiple answers, posted, switched Bus to Train and verified the counts. Posted a trip question, voted Yes and saw trip creation become available. The initial sheet clipped the bottom action, so the final layout moved it to a fixed header.

**Final standard app check.** Verified the installed bundle on iPhone 13. The signed-in group's calendar loaded its poll list. Create poll and Back stayed inside the sheet. Paperclip → Poll opened the composer directly. Checked For a trip, typed a question and confirmed Post poll enabled in the fixed header. Left it unsent. TypeScript passed and all 188 Jest tests passed across 15 suites.
