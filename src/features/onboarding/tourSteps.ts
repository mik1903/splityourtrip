import type { Ionicons } from '@expo/vector-icons';

export type TourHighlightZone =
  | 'center'
  | 'tab_expense'
  | 'tab_requests'
  | 'tab_center'
  | 'tab_analyser'
  | 'tab_profile'
  | 'header_tools';

export type TourAccentKey = 'primary' | 'success' | 'warning' | 'danger';

export interface TourFeatureItem {
  icon: keyof typeof Ionicons.glyphMap;
  title: string;
  detail: string;
}

export interface TourStep {
  id: string;
  badge: string;
  title: string;
  subtitle: string;
  description: string;
  icon: keyof typeof Ionicons.glyphMap;
  accent: TourAccentKey;
  highlightZone: TourHighlightZone;
  route?: '/(tabs)' | '/(tabs)/requests' | '/(tabs)/analyser' | '/(tabs)/profile';
  highlights: TourFeatureItem[];
  tip: string;
}

export const APP_TOUR_STEPS: TourStep[] = [
  {
    id: 'welcome',
    badge: 'OVERVIEW',
    title: 'Welcome to SplitYourTrip',
    subtitle: 'Track, split, chat, and settle — all in one place',
    description:
      'Every rupee is tracked accurately across group trips, shared groups, 1-on-1 friend splits, and private personal spending. This quick guide walks you through each screen and feature so you know exactly where to go.',
    icon: 'airplane',
    accent: 'primary',
    highlightZone: 'center',
    route: '/(tabs)',
    highlights: [
      {
        icon: 'layers-outline',
        title: 'All ledgers unified',
        detail: 'Groups, trips, friends, and personal expenses stay neatly organized.',
      },
      {
        icon: 'calculator-outline',
        title: 'Exact integer math',
        detail: 'Balances are calculated to the exact paise with smart debt simplification.',
      },
      {
        icon: 'cloud-offline-outline',
        title: 'Offline-first sync',
        detail: 'Log expenses and chat anytime — updates sync automatically when back online.',
      },
    ],
    tip: 'You can press Skip anytime and replay this guide later from the Menu or Settings.',
  },
  {
    id: 'expense_hub',
    badge: 'TAB 1 · HOME',
    title: 'Expense Hub',
    subtitle: 'Your daily overview of balances, groups, trips & friends',
    description:
      'The Expense tab is your home screen. At a glance, check your net balance (Settled, owed to you, or you owe), search any group, trip, or contact, and jump straight into any ledger or create a new one.',
    icon: 'wallet',
    accent: 'primary',
    highlightZone: 'tab_expense',
    route: '/(tabs)',
    highlights: [
      {
        icon: 'search-outline',
        title: 'Search & filter tabs',
        detail: 'Switch between All, Groups, Trips, and Friends, or search by name instantly.',
      },
      {
        icon: 'add-circle-outline',
        title: 'Quick create & join',
        detail: 'Use chips to start a Group, start a Trip, or join one with a 6-character invite code.',
      },
      {
        icon: 'mic-outline',
        title: 'One-tap voice button',
        detail: 'Tap the mic beside the search bar to launch the AI Voice Expense Assistant.',
      },
    ],
    tip: 'Tap any row to open its live chat & expense feed. Colored dots mark unsettled balances.',
  },
  {
    id: 'requests_inbox',
    badge: 'TAB 2 · INBOX',
    title: 'Requests Inbox',
    subtitle: 'Pending payments, claims, invites & disputes',
    description:
      'Requests gathers every item waiting on your action or confirmation. Review incoming payment claims, trip invites, and settlement updates with real-time badge counts right on the tab bar.',
    icon: 'file-tray',
    accent: 'danger',
    highlightZone: 'tab_requests',
    route: '/(tabs)/requests',
    highlights: [
      {
        icon: 'checkbox-outline',
        title: 'To do, Sent & Done',
        detail: 'Separate what needs your response from items you sent or already finished.',
      },
      {
        icon: 'filter-outline',
        title: 'Focused category filters',
        detail: 'Filter quickly by All, Pay, Claims, Trips, or Invites.',
      },
      {
        icon: 'flash-outline',
        title: 'Real-time badge updates',
        detail: 'New invites and settlement claims appear live without refreshing manually.',
      },
    ],
    tip: 'Tap any request card to inspect full details or jump directly into its trip or chat.',
  },
  {
    id: 'center_add',
    badge: 'QUICK ACTION · +',
    title: 'Quick Add Button',
    subtitle: 'Every way to log an expense or record a payment',
    description:
      'The center + button is accessible from every main tab. Tap it to choose how you want to add an expense — private personal spend, group/trip split, 1-on-1 friend split, receipt scan, voice entry, or settling up.',
    icon: 'add-circle',
    accent: 'primary',
    highlightZone: 'tab_center',
    highlights: [
      {
        icon: 'person-outline',
        title: 'Personal Expense (You)',
        detail: 'Track spending on yourself privately without splitting it with anyone.',
      },
      {
        icon: 'people-outline',
        title: 'Group, Trip or 1-on-1 Friend',
        detail: 'Pick an existing trip/group, search contacts, or add a new friend inline.',
      },
      {
        icon: 'swap-horizontal-outline',
        title: 'Settle Up / Pay',
        detail: 'Jump directly into Cash or UPI settlement recording from the same menu.',
      },
    ],
    tip: 'You can also attach receipts, locations, and WhatsApp alerts inside the Add Expense form.',
  },
  {
    id: 'ai_scan_voice',
    badge: 'AI POWERED',
    title: 'Bill Scanner & AI Voice',
    subtitle: 'Log expenses faster with your camera or voice',
    description:
      'Skip manual typing when you are on the move. Scan paper bills, restaurant receipts, or UPI payment screenshots with AI OCR — or simply speak naturally to split expenses, check balances, or move items between trips.',
    icon: 'scan',
    accent: 'warning',
    highlightZone: 'tab_center',
    highlights: [
      {
        icon: 'camera-outline',
        title: 'Receipt & UPI Scanner',
        detail: 'Capture via camera or gallery to auto-read amount, merchant, category, and UPI ID.',
      },
      {
        icon: 'mic-circle-outline',
        title: 'Multilingual Voice Copilot',
        detail: 'Say “Dinner 1500 split with Rahul and Priya” to auto-create and split bills.',
      },
      {
        icon: 'qr-code-outline',
        title: 'QR & Share Sheet support',
        detail: 'Share payment screenshots straight from UPI apps into SplitYourTrip.',
      },
    ],
    tip: 'Always double-check scanned totals and detected members before tapping Save.',
  },
  {
    id: 'splits_settle',
    badge: 'SPLITS & PAYMENTS',
    title: 'Flexible Splits & Settle Up',
    subtitle: 'Split your way and settle with minimal transfers',
    description:
      'Every expense supports multiple split styles so bills are always fair. When it is time to square up, SplitYourTrip simplifies group debts into the fewest transfers and lets you pay with UPI or log cash.',
    icon: 'cash',
    accent: 'success',
    highlightZone: 'center',
    highlights: [
      {
        icon: 'git-branch-outline',
        title: 'Equal or custom splits',
        detail: 'Divide evenly, or customize shares by exact amount, percentage, or ratio.',
      },
      {
        icon: 'phone-portrait-outline',
        title: 'UPI deep-link payments',
        detail: 'Launch your UPI app pre-filled with the exact amount and recipient ID.',
      },
      {
        icon: 'location-outline',
        title: 'Receipts, location & alerts',
        detail: 'Attach bills, tag the place you paid, and send optional WhatsApp expense alerts.',
      },
    ],
    tip: 'Add your own UPI ID in Profile so friends can pay you back with one tap.',
  },
  {
    id: 'chat_polls_disputes',
    badge: 'INSIDE A TRIP / GROUP',
    title: 'Chat, Polls & Disputes',
    subtitle: 'Discuss bills, vote on plans, and resolve mistakes',
    description:
      'Open any trip, group, or friend to enter a unified chat and expense feed. Share photos, voice notes, and bills right next to your expenses, run group polls for planning, or dispute an incorrect entry without losing history.',
    icon: 'chatbubbles',
    accent: 'primary',
    highlightZone: 'center',
    highlights: [
      {
        icon: 'stats-chart-outline',
        title: 'Group polls & planning',
        detail: 'Create Yes/No or multi-choice polls inside groups to vote on plans and destinations.',
      },
      {
        icon: 'images-outline',
        title: 'Shared media gallery',
        detail: 'Browse all receipts, trip photos, and attachments shared in one gallery.',
      },
      {
        icon: 'pause-circle-outline',
        title: 'Dispute & pause entries',
        detail: 'Flag a questionable expense with a reason to pause its balance impact until resolved.',
      },
    ],
    tip: 'Offline messages wait in the outbox and automatically resend when internet returns.',
  },
  {
    id: 'analyser',
    badge: 'TAB 3 · INSIGHTS',
    title: 'Spending Analyser',
    subtitle: 'Charts, daily velocity, categories & deep filters',
    description:
      'Understand where your money goes across all trips, groups, and friends. Scrub along the interactive spending line chart, switch between Daily, Categories, and Transactions views, and filter down to any person, trip, or date range.',
    icon: 'pie-chart',
    accent: 'warning',
    highlightZone: 'tab_analyser',
    route: '/(tabs)/analyser',
    highlights: [
      {
        icon: 'trending-up-outline',
        title: 'Interactive line chart',
        detail: 'Touch and scrub across days, weeks, or months to inspect exact spend amounts.',
      },
      {
        icon: 'options-outline',
        title: 'Multi-layer filtering',
        detail: 'Filter by trip, person, category, timeframe, payment mode (UPI/Cash), or payer.',
      },
      {
        icon: 'list-outline',
        title: 'Daily & full expense views',
        detail: 'Expand day-by-day spending groups or browse every transaction in one list.',
      },
    ],
    tip: 'Tap any category or trip inside Analyser to quickly drill into matching expenses.',
  },
  {
    id: 'profile',
    badge: 'TAB 4 · ACCOUNT',
    title: 'Profile & Payment Setup',
    subtitle: 'Manage your identity, phone, UPI ID & currency',
    description:
      'Keep your profile complete so friends can recognize you, match you automatically from their contacts, and settle balances seamlessly using your UPI ID and preferred currency.',
    icon: 'person-circle',
    accent: 'primary',
    highlightZone: 'tab_profile',
    route: '/(tabs)/profile',
    highlights: [
      {
        icon: 'call-outline',
        title: 'Phone contact matching',
        detail: 'Your phone number links you directly to friends’ 1-on-1 splits and group invites.',
      },
      {
        icon: 'card-outline',
        title: 'UPI ID for settlements',
        detail: 'Save your UPI ID so others can send payments directly from Settle Up.',
      },
      {
        icon: 'globe-outline',
        title: 'Default currency & photo',
        detail: 'Pick your currency (INR, USD, EUR, GBP & more) and update your avatar anytime.',
      },
    ],
    tip: 'Remember to tap Save after editing your name, phone number, UPI ID, or currency.',
  },
  {
    id: 'menu_backup',
    badge: 'HEADER · MENU & SYNC',
    title: 'Notifications, Menu & Backups',
    subtitle: 'Theme, cloud sync, Google Drive backup & safety tools',
    description:
      'Use the top-right bell for activity alerts and the menu icon for Settings and tools. Switch between Dark and Light themes, back up your data to Google Drive, manage blocked contacts, or replay this guide whenever you need.',
    icon: 'shield-checkmark',
    accent: 'success',
    highlightZone: 'header_tools',
    highlights: [
      {
        icon: 'notifications-outline',
        title: 'Notification center',
        detail: 'Track unread expense alerts, invites, and updates with live toast banners.',
      },
      {
        icon: 'cloud-done-outline',
        title: 'Cloud & Google Drive backup',
        detail: 'Automatic Supabase cloud sync plus optional personal Google Drive exports.',
      },
      {
        icon: 'contrast-outline',
        title: 'Theme, privacy & guide',
        detail: 'Toggle Dark/Light mode, manage blocked contacts, check updates, or replay this tour.',
      },
    ],
    tip: 'You’re all set! Tap Done to start managing your trips and expenses effortlessly.',
  },
];
