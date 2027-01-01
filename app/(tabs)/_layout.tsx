import PrivateImage from '../../src/components/PrivateImage';
import { tripLinkPath } from '../../src/services/tripLinks';
import { useRequestStore } from '../../src/features/requests/useRequestStore';
import React, { useState, useEffect } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Image, Linking } from 'react-native';
import { Tabs, useRouter, useGlobalSearchParams, useSegments } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { LinearGradient } from '../../src/components/common/LinearGradient';
import { useTheme } from '../../src/theme/useThemeStore';
import { useAuthStore } from '../../src/features/auth/useAuthStore';
import { useTripStore } from '../../src/features/trips/useTripStore';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import AddExpenseChoiceModal from '../../src/components/AddExpenseChoiceModal';
import SidebarDrawer from '../../src/components/SidebarDrawer';
import NotificationToast from '../../src/components/NotificationToast';
import NotificationCenterModal from '../../src/components/NotificationCenterModal';
import SettleUpModal from '../../src/components/SettleUpModal';
import VoiceExpenseModal from '../../src/components/VoiceExpenseModal';
import AppTourStepper from '../../src/components/AppTourStepper';
import { useAppTourStore } from '../../src/features/onboarding/useAppTourStore';
import { useNotificationStore } from '../../src/features/notifications/useNotificationStore';
import { useContactsStore } from '../../src/features/contacts/useContactsStore';
import { syncWidgetSummary, syncPendingAssistantVoiceExpenses, syncAssistantData, clearAssistantData } from '../../src/services/widgetService';
import { syncAndroidShareShortcuts } from '../../src/services/shareShortcutsService';
import { scaleFont } from '../../src/theme/responsive';

// Pre-load top bar logo assets statically at module level to guarantee instant resolution
const LOGO_DARK_MODE = require('../../assets/images/logo-transparent.png');
const LOGO_LIGHT_MODE = require('../../assets/images/logo-dark-transparent.png');

export default function TabLayout() {
  const viewer=useAuthStore(s=>s.user?.id)||'';
  return <AccountTabs key={viewer} viewer={viewer}/>;
}

function AccountTabs({viewer}:{viewer:string}) {
  const requestCount = useRequestStore(s => s.count);
  useEffect(() => {
    if (!viewer) {
      useRequestStore.getState().clearRequestStore();
      return;
    }
    void useRequestStore.getState().initRequests(viewer);
    const unsubRealtime = useRequestStore.getState().subscribeRequestsRealtime(viewer);
    const unsubTripRev = useTripStore.subscribe((state, prev) => {
      if (state.tripDetailsRevision !== prev.tripDetailsRevision) {
        useRequestStore.getState().invalidateRequests(viewer);
      }
    });
    return () => {
      unsubRealtime();
      unsubTripRev();
    };
  }, [viewer]);
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { colors, isDark } = useTheme();
  const { user, profile } = useAuthStore();
  const { trips, expenses: storeExpenses } = useTripStore();
  const contacts = useContactsStore(s => s.contacts);
  const initContacts = useContactsStore(s => s.initContacts);
  const isVoiceModalOpen = useTripStore(s => s.isVoiceModalOpen);
  const setVoiceModalOpen = useTripStore(s => s.setVoiceModalOpen);
  const [expenseModalVisible, setExpenseModalVisible] = useState(false);
  const { openExpense } = useGlobalSearchParams<{ openExpense?: string }>();
  const segments: readonly string[] = useSegments();
  const [section, screen] = segments;
  useEffect(() => {
    if (section !== '(tabs)' || screen || openExpense !== 'true') return;
    router.setParams({ openExpense: undefined });
    setExpenseModalVisible(true);
  }, [section, screen, openExpense, router]);

  const [settleUpModalVisible, setSettleUpModalVisible] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [notifModalVisible, setNotifModalVisible] = useState(false);
  const unreadNotifCount = useNotificationStore(s => s.unreadCount);
  const loadNotifications = useNotificationStore(s => s.loadNotifications);

  useEffect(() => {
    loadNotifications(user?.id);
  }, [user?.id]);

  // Hydrate & auto-open interactive app feature tour once per account on first visit
  useEffect(() => {
    if (!viewer) {
      void useAppTourStore.getState().hydrateTour(null);
      return;
    }
    const timer = setTimeout(() => {
      if (useTripStore.getState().isVoiceModalOpen) return;
      void useAppTourStore.getState().hydrateTour(viewer);
    }, 650);
    return () => clearTimeout(timer);
  }, [viewer]);

  // Ensure contacts are initialized for share shortcuts & summaries
  useEffect(() => {
    if (user?.id && contacts.length === 0) {
      initContacts().catch(() => {});
    }
  }, [user?.id]);

  // Sync widget summary & Android Direct Share shortcuts whenever trips/contacts/expenses change
  useEffect(() => {
    syncWidgetSummary({
      tripCount: trips.length,
      activeTripName: trips[0]?.name,
    });

    if (user?.id && trips.length > 0) {
      const active = trips[0];
      syncAssistantData({
        activeTripId: active.id,
        activeTripName: active.name,
        userId: user.id,
        trips: trips,
      }).catch(() => {});

      syncAndroidShareShortcuts({
        trips,
        contacts,
        storeExpenses,
        userId: user.id,
      }).catch(() => {});
    } else if (!user?.id) {
      clearAssistantData().catch(() => {});
    }
  }, [trips, contacts, storeExpenses, user?.id]);

  // Sync any expenses recorded via Android Assistant Drawer overlay while app was closed
  useEffect(() => {
    syncPendingAssistantVoiceExpenses().then(async pending => {
      if (pending && pending.length > 0) {
        for (const item of pending) {
          const currentTrips = useTripStore.getState().trips;
          const targetTrip = currentTrips.find(t => t.id === (item as any).trip_id) || currentTrips[0];
          if (targetTrip) {
            const members = useTripStore.getState().members.filter(m => m.trip_id === targetTrip.id);
            const myMember = members.find(m => m.profile_id === user?.id || m.user_id === user?.id) || members[0];
            const participantIds = members.map(m => m.id);

            await useTripStore.getState().addExpense({
              tripId: targetTrip.id,
              paidByMemberId: myMember?.id || user?.id || '',
              amountPaise: item.amount_paise,
              description: item.title,
              category: item.category || 'General',
              paymentMode: 'cash',
              splitType: 'equal',
              participantMemberIds: participantIds.length > 0 ? participantIds : [myMember?.id || ''],
              userId: user?.id || targetTrip.created_by || 'local_user',
            });
          }
        }
        useTripStore.getState().fetchTrips(undefined, true);
      }
    }).catch(() => {});
  }, [user?.id, trips.length]);

  // Listen to incoming widget shortcut links while tabs are active
  useEffect(() => {
    let lastProcessedUrl: string | null = null;
    const handleUrl = (url: string | null) => {
      if (!url || tripLinkPath(url) || url === lastProcessedUrl) return;
      lastProcessedUrl = url;
      const lower = url.toLowerCase();
      if (
        lower.includes('voice-expense') ||
        lower.includes('openvoice') ||
        lower.includes('fromwidget') ||
        lower.includes('copilot')
      ) {
        setTimeout(() => {
          useTripStore.getState().setVoiceModalOpen(true);
        }, 150);
        return;
      } else if (lower.includes('add-expense') || lower.includes('add-trip') || lower.includes('add-contact')) {
        if (lower.includes('new-trip') || lower.includes('add-trip')) {
          router.push('/add-expense?action=new-trip' as any);
        } else if (lower.includes('new-contact') || lower.includes('add-contact')) {
          router.push('/add-expense?action=new-contact' as any);
        } else {
          router.push('/add-expense' as any);
        }
      } else if (lower.includes('shared-payment')) {
        router.push('/shared-payment');
      } else if (lower.includes('friends')) {
        router.push('/(tabs)/friends');
      } else if (lower.includes('trips')) {
        router.push('/(tabs)');
      }
    };

    const sub = Linking.addEventListener('url', event => handleUrl(event.url));
    Linking.getInitialURL().then(initUrl => {
      if (initUrl) handleUrl(initUrl);
    }).catch(() => {});
    return () => sub.remove();
  }, []);

  const openSidebar = () => setSidebarOpen(true);
  const closeSidebar = () => setSidebarOpen(false);

  const renderHeaderLeft = () => (
    <View style={styles.headerLeft}>
      <PrivateImage
        key={isDark ? 'top-logo-dark' : 'top-logo-light'}
        source={isDark ? LOGO_DARK_MODE : LOGO_LIGHT_MODE}
        style={styles.appIcon}
        resizeMode="contain"
      />
    </View>
  );

  const renderHeaderRight = () => (
    <View style={{ flexDirection: 'row', alignItems: 'center' }}>
      <TouchableOpacity
        style={styles.notifBtn}
        onPress={() => setNotifModalVisible(true)}
        activeOpacity={0.7}
      >
        <Ionicons name="notifications-outline" size={23} color={colors.text} />
        {unreadNotifCount > 0 && (
          <View style={[styles.notifBadge, { backgroundColor: colors.danger }]}>
            <Text style={styles.notifBadgeText}>
              {unreadNotifCount > 9 ? '9+' : unreadNotifCount}
            </Text>
          </View>
        )}
      </TouchableOpacity>

      <TouchableOpacity
        style={styles.hamburgerBtn}
        onPress={openSidebar}
        activeOpacity={0.7}
      >
        <Ionicons name="menu-outline" size={26} color={colors.text} />
      </TouchableOpacity>
    </View>
  );

  return (
    <>
      <Tabs
        screenOptions={{
          tabBarActiveTintColor: colors.primary,
          tabBarInactiveTintColor: colors.textMuted,
          tabBarStyle: {
            backgroundColor: colors.card,
            borderTopColor: colors.border,
            height: 60 + Math.max(insets.bottom, 0),
            paddingBottom: Math.max(insets.bottom, 8),
            paddingTop: 8,
          },
          tabBarLabelStyle: {
            fontSize: scaleFont(11),
            fontWeight: '600',
          },
          headerStyle: {
            backgroundColor: colors.card,
          },
          headerTitleStyle: {
            fontWeight: '700',
            fontSize: scaleFont(18),
            color: colors.text,
          },
          headerShadowVisible: false,
          headerLeft: renderHeaderLeft,
          headerRight: renderHeaderRight,
        }}
      >
        <Tabs.Screen name="friends" options={{ href: null, title: 'Manage friends', headerLeft: () => (
          <TouchableOpacity onPress={() => router.navigate('/(tabs)')} style={{padding:12}}>
            <Ionicons name="arrow-back" size={24} color={colors.text}/>
          </TouchableOpacity>
        ) }} />

        <Tabs.Screen
          name="index"
          options={{
            title: 'Expense',
            headerLeft: renderHeaderLeft,
            headerRight: renderHeaderRight,
            tabBarIcon: ({ color, size, focused }) => (
              <Ionicons
                name={focused ? 'wallet' : 'wallet-outline'}
                size={size}
                color={color}
              />
            ),
          }}
        />

        <Tabs.Screen name="requests" options={{
          title:'Requests',
          tabBarActiveTintColor:isDark?'#FF9A97':colors.secondary,
          tabBarIcon:({color,size,focused})=>(
            <View>
              <Ionicons name={focused?'file-tray':'file-tray-outline'} size={size} color={color}/>
              {requestCount>0 && <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.72}
                style={{position:'absolute',top:-5,right:-10,backgroundColor:colors.secondary,color:'white',
                  fontSize:scaleFont(10),minWidth:17,textAlign:'center',lineHeight:17,borderRadius:9,
                  overflow:'hidden',paddingHorizontal:3,fontWeight:'700'}}>{requestCount>99?'99+':requestCount}</Text>}
            </View>
          )
        }}/>
        {/* Tab 3: Center Elevated Add Expense Action Button */}
        <Tabs.Screen
          name="center-action"
          listeners={{
            tabPress: (e) => {
              e.preventDefault();
              setExpenseModalVisible(true);
            },
          }}
          options={{
            title: '',
            tabBarLabel: () => null,
            tabBarButton: () => (
              <View style={styles.centerButtonWrapper}>
                <TouchableOpacity
                  accessibilityRole="button"
                  accessibilityLabel="Add expense"
                  style={styles.centerFab}
                  onPress={() => setExpenseModalVisible(true)}
                  activeOpacity={0.88}
                >
                  <LinearGradient
                    colors={colors.primaryDark ? [colors.primary, colors.primaryDark] : ['#E8ECF2', '#C5CAD3']}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={[
                      styles.centerFabInner,
                      {
                        shadowColor: colors.primary,
                      },
                    ]}
                  >
                    <Ionicons name="add" size={28} color={colors.textOnSilver || '#B5504F'} />
                  </LinearGradient>
                </TouchableOpacity>
              </View>
            ),
          }}
        />

        {/* Tab 4: Analyser (Third) */}
        <Tabs.Screen
          name="analyser"
          options={{
            title: 'Analyser',
            headerLeft: renderHeaderLeft,
            headerRight: renderHeaderRight,
            tabBarIcon: ({ color, size, focused }) => (
              <Ionicons
                name={focused ? 'pie-chart' : 'pie-chart-outline'}
                size={size}
                color={color}
              />
            ),
          }}
        />

        {/* Tab 5: Profile (Fourth) */}
        <Tabs.Screen
          name="profile"
          options={{
            title: 'Profile',
            tabBarIcon: ({ color, size, focused }) => {
              if (profile?.avatar_url) {
                return (
                  <View
                    style={{
                      width: size + 2,
                      height: size + 2,
                      borderRadius: (size + 2) / 2,
                      borderWidth: focused ? 2 : 1,
                      borderColor: color,
                      overflow: 'hidden',
                      justifyContent: 'center',
                      alignItems: 'center',
                    }}
                  >
                    <PrivateImage
                      source={{ uri: profile.avatar_url }}
                      style={{ width: '100%', height: '100%' }}
                      resizeMode="cover"
                    />
                  </View>
                );
              }
              return (
                <Ionicons
                  name={focused ? 'person-circle' : 'person-circle-outline'}
                  size={size}
                  color={color}
                />
              );
            },
          }}
        />
      </Tabs>

      {/* Sidebar Drawer (slides from right, animated X inside modal overlay) */}
      <SidebarDrawer
        visible={sidebarOpen}
        onClose={closeSidebar}
      />

      {/* Center Action Modal: Pick between Trip or Friend split */}
      <AddExpenseChoiceModal
        visible={expenseModalVisible}
        onClose={() => setExpenseModalVisible(false)}
        onOpenSettleUp={() => {
          setExpenseModalVisible(false);
          setTimeout(() => setSettleUpModalVisible(true), 200);
        }}
      />

      {/* Settle Up / Pay Modal (Cash & UPI) */}
      <SettleUpModal
        visible={settleUpModalVisible}
        onClose={() => setSettleUpModalVisible(false)}
      />

      {/* In-App Notification Toast Banner */}
      <NotificationToast />

      {/* Notification Center Modal */}
      <NotificationCenterModal
        visible={notifModalVisible}
        onClose={() => setNotifModalVisible(false)}
      />

      {/* Voice Expense Assistant Modal */}
      <VoiceExpenseModal
        visible={isVoiceModalOpen}
        onClose={() => setVoiceModalOpen(false)}
      />

      {/* First-run & Replayable App Feature Tour Stepper */}
      <AppTourStepper />
    </>
  );
}

const styles = StyleSheet.create({
  headerLeft: {
    marginLeft: 14,
    width: 34,
    height: 34,
    justifyContent: 'center',
    alignItems: 'center',
  },
  appIcon: {
    width: 32,
    height: 32,
  },
  notifBtn: {
    padding: 6,
    marginRight: 6,
    position: 'relative',
    justifyContent: 'center',
    alignItems: 'center',
  },
  notifBadge: {
    position: 'absolute',
    top: 2,
    right: 2,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 3,
  },
  notifBadgeText: {
    color: '#FFFFFF',
    fontSize: 9.5,
    fontWeight: '800',
  },
  hamburgerBtn: {
    marginRight: 16,
    padding: 6,
    justifyContent: 'center',
    alignItems: 'center',
  },
  centerButtonWrapper: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerFab: {
    top: -12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centerFabInner: {
    width: 52,
    height: 52,
    borderRadius: 26,
    justifyContent: 'center',
    alignItems: 'center',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.4,
    shadowRadius: 8,
    elevation: 8,
  },
});
