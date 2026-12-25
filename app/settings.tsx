import PrivateImage from '../src/components/PrivateImage';
import React, { useState, useEffect, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  ScrollView,
  Switch,
  Modal,
  FlatList,
  TextInput,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  ActivityIndicator,
} from 'react-native';
import { useRouter, Stack } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { useTheme } from '../src/theme/useThemeStore';
import { useAuthStore } from '../src/features/auth/useAuthStore';
import { useTripStore } from '../src/features/trips/useTripStore';
import {
  SUPPORTED_CURRENCIES,
  CurrencyItem,
  getCurrencyInfo,
  getUserCurrencyPreference,
  setUserCurrencyPreference,
} from '../src/services/currency';
import { AppStorage } from '../src/lib/storage';
import { DraggableBottomSheet } from '../src/components/DraggableBottomSheet';
import {
  getBlockedUsersList,
  unblockUser,
  BlockedUserRecord,
} from '../src/services/blockService';
import { useContactsStore } from '../src/features/contacts/useContactsStore';
import { useResponsive } from '../src/theme/responsive';
import { useUpdateStore } from '../src/features/updates/useUpdateStore';
import { useAppTourStore } from '../src/features/onboarding/useAppTourStore';
import { CURRENT_APP_VERSION, CURRENT_BUILD_NUMBER } from '../src/services/appUpdateService';

export default function SettingsScreen() {
  const router = useRouter();
  const { colors, isDark, toggleTheme } = useTheme();
  const { user, profile, updateProfile, signOut } = useAuthStore();
  const { trips, fetchTrips } = useTripStore();
  const { fetchFriendsSummary } = useContactsStore();
  const { isSmall } = useResponsive();

  const [preferredCurrency, setPreferredCurrency] = useState('INR');
  const [currencyModalVisible, setCurrencyModalVisible] = useState(false);
  const [currencySearch, setCurrencySearch] = useState('');
  const [isSyncing, setIsSyncing] = useState(false);
  const [lastSyncedText, setLastSyncedText] = useState('Live & Synchronized');

  const [blockedModalVisible, setBlockedModalVisible] = useState(false);
  const [blockedList, setBlockedList] = useState<BlockedUserRecord[]>([]);
  const [loadingBlocked, setLoadingBlocked] = useState(false);

  const {
    isChecking: isCheckingUpdates,
    isUpdateAvailable,
    isUpdateDownloaded,
    updateInfo,
    checkUpdates,
    promptUpdate,
  } = useUpdateStore();

  const handleManualCheckUpdates = async () => {
    const res = await checkUpdates(true, false);
    if (res?.isUpdateAvailable || res?.isUpdateDownloaded) {
      promptUpdate(false);
    } else {
      Alert.alert(
        'Up to Date',
        `You are running the latest version of SplitYourTrip (v${CURRENT_APP_VERSION}).`
      );
    }
  };

  const switchRef = useRef<View>(null);
  const lastToggleTimeRef = useRef(0);

  const handleToggleTheme = () => {
    const now = Date.now();
    if (now - lastToggleTimeRef.current < 600) return;
    lastToggleTimeRef.current = now;

    if (switchRef.current?.measureInWindow) {
      switchRef.current.measureInWindow((x, y, width, height) => {
        if (
          typeof x === 'number' &&
          !isNaN(x) &&
          typeof y === 'number' &&
          !isNaN(y) &&
          width > 0 &&
          height > 0
        ) {
          toggleTheme({
            x: Math.round(x + width / 2),
            y: Math.round(y + height / 2),
          });
        } else {
          toggleTheme();
        }
      });
    } else {
      toggleTheme();
    }
  };

  const handleOpenBlockedUsers = async () => {
    const currentId = user?.id || profile?.id;
    if (!currentId) return;
    setBlockedModalVisible(true);
    setLoadingBlocked(true);
    try {
      const list = await getBlockedUsersList(currentId);
      setBlockedList(list);
    } catch {}
    setLoadingBlocked(false);
  };

  const handleUnblock = (item: BlockedUserRecord) => {
    const currentId = user?.id || profile?.id;
    if (!currentId) return;

    Alert.alert(
      'Unblock Contact',
      `Unblock ${item.blockedName || item.blockedPhone || 'this user'}? You will be able to split bills and chat again.`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Unblock',
          onPress: async () => {
            await unblockUser({
              blockerId: currentId,
              blockedId: item.blockedId,
              blockedPhone: item.blockedPhone,
              tripId: item.tripId,
            });
            setBlockedList(prev => prev.filter(r => r.id !== item.id));
            fetchFriendsSummary(currentId);
            fetchTrips(currentId, true);
          },
        },
      ]
    );
  };

  const handleManualSync = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      await fetchTrips(user?.id, true);
      const timeStr = new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      setLastSyncedText(`Today at ${timeStr}`);
      Alert.alert(
        'Cloud Backup & Sync Complete',
        'All trips, split expenses, chat messages, images, and documents are securely backed up in the cloud.\n\nWhenever you sign in on a new device with this account, all data will restore automatically.'
      );
    } catch (err: any) {
      Alert.alert('Sync Notice', 'Could not refresh cloud data. Please check your internet connection.');
    } finally {
      setIsSyncing(false);
    }
  };

  useEffect(() => {
    getUserCurrencyPreference().then(code => {
      setPreferredCurrency(code);
    });
  }, []);

  const handleSelectCurrency = async (curr: CurrencyItem) => {
    setPreferredCurrency(curr.code);
    await setUserCurrencyPreference(curr.code);
    if (user?.id) {
      await updateProfile({ currency: curr.code });
    }
    setCurrencyModalVisible(false);
    setCurrencySearch('');
  };

  const handleLogout = async () => {
    Alert.alert('Sign Out', 'Are you sure you want to sign out?', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign Out',
        style: 'destructive',
        onPress: async () => {
          await signOut();
          router.replace('/(auth)/login');
        },
      },
    ]);
  };

  const currencyInfo = getCurrencyInfo(preferredCurrency);

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: colors.background }]}
      contentContainerStyle={[styles.content, { paddingBottom: 100 }]}
      automaticallyAdjustKeyboardInsets={true}
      keyboardShouldPersistTaps="handled"
    >
      <Stack.Screen
        options={{
          title: 'Settings',
          headerStyle: { backgroundColor: colors.card },
          headerTintColor: colors.text,
        }}
      />

      {/* Account Info Card */}
      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
          },
        ]}
      >
        <View style={styles.userRow}>
          <View style={[styles.avatar, { backgroundColor: colors.primaryLight, overflow: 'hidden' }]}>
            {profile?.avatar_url ? (
              <PrivateImage
                source={{ uri: profile.avatar_url }}
                style={{ width: '100%', height: '100%' }}
                resizeMode="cover"
              />
            ) : (
              <Text style={[styles.avatarText, { color: colors.primaryDark }]}>
                {(profile?.full_name || user?.email || 'U').charAt(0).toUpperCase()}
              </Text>
            )}
          </View>
          <View style={{ flex: 1, marginLeft: 12 }}>
            <Text style={[styles.userName, { color: colors.text }]}>
              {profile?.full_name || profile?.name || 'Traveler'}
            </Text>
            <Text style={[styles.userEmail, { color: colors.textSecondary }]}>
              {user?.email || 'Signed in locally'}
            </Text>
            {profile?.phone_number && (
              <Text style={[styles.userPhone, { color: colors.primary }]}>
                {profile.phone_number}
              </Text>
            )}
          </View>
        </View>

        <TouchableOpacity
          style={[styles.editProfileBtn, { borderColor: colors.border }]}
          onPress={() => router.push('/(tabs)/profile')}
        >
          <Ionicons name="person-outline" size={16} color={colors.primary} />
          <Text style={[styles.editProfileText, { color: colors.primary }]}>
            Edit Full Profile
          </Text>
        </TouchableOpacity>
      </View>

      {/* App Preferences */}
      <Text style={[styles.sectionHeading, { color: colors.textSecondary }]}>PREFERENCES</Text>

      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
          },
        ]}
      >
        {/* Dark / Light Theme Toggle */}
        <TouchableOpacity
          style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}
          activeOpacity={0.7}
          onPress={handleToggleTheme}
        >
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(99, 102, 241, 0.2)' : 'rgba(245, 158, 11, 0.15)' },
              ]}
            >
              <Ionicons
                name={isDark ? 'moon' : 'sunny'}
                size={18}
                color={isDark ? '#818CF8' : '#F59E0B'}
              />
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.text }]}>Dark Mode</Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                {isDark ? 'Dark theme is active (Default)' : 'Light theme is active'}
              </Text>
            </View>
          </View>
          <View ref={switchRef} collapsable={false}>
            <Switch
              value={isDark}
              onValueChange={handleToggleTheme}
              trackColor={{ false: '#D1D5DB', true: colors.primary }}
              thumbColor="#FFFFFF"
            />
          </View>
        </TouchableOpacity>

        {/* Global Currency Preference */}
        <TouchableOpacity
          style={[styles.settingRow, { borderBottomWidth: 0 }]}
          onPress={() => setCurrencyModalVisible(true)}
        >
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(16, 185, 129, 0.2)' : '#ECFDF5' },
              ]}
            >
              <Ionicons name="cash-outline" size={18} color={colors.success} />
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.text }]}>
                Default Currency
              </Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                Used across your trips and splits
              </Text>
            </View>
          </View>
          <View style={styles.currValPill}>
            <Text style={{ fontSize: 16, marginRight: 4 }}>{currencyInfo.flag}</Text>
            <Text style={[styles.currValText, { color: colors.primary }]}>
              {currencyInfo.code} ({currencyInfo.symbol})
            </Text>
            <Ionicons name="chevron-forward" size={16} color={colors.textSecondary} />
          </View>
        </TouchableOpacity>
      </View>

      {/* Cloud Sync & Backup Section */}
      <Text style={[styles.sectionHeading, { color: colors.textSecondary }]}>CLOUD SYNC & BACKUP</Text>

      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
          },
        ]}
      >
        {/* Status Row */}
        <View style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}>
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(16, 185, 129, 0.2)' : '#ECFDF5' },
              ]}
            >
              <Ionicons name="cloud-done" size={18} color={colors.success} />
            </View>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={[styles.settingTitle, { color: colors.text }]}>
                  Automatic Cloud Backup
                </Text>
                <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10, backgroundColor: 'rgba(16, 185, 129, 0.15)' }}>
                  <Text style={{ fontSize: 10, fontWeight: '700', color: colors.success }}>ACTIVE</Text>
                </View>
              </View>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                {user ? `${trips.length} ${trips.length === 1 ? 'trip' : 'trips'} backed up to Supabase Cloud` : 'Sign in to sync your data across devices'}
              </Text>
            </View>
          </View>
        </View>

        {/* Multi-Device Restoration Info */}
        <View style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}>
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(59, 130, 246, 0.2)' : '#EFF6FF' },
              ]}
            >
              <Ionicons name="phone-portrait-outline" size={18} color="#3B82F6" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.settingTitle, { color: colors.text }]}>
                New Device Restore
              </Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                All images, documents, chats & expenses restore automatically when you log in on any device
              </Text>
            </View>
          </View>
        </View>

        {/* Media & Attachments Cloud Storage */}
        <View style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}>
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(168, 85, 247, 0.2)' : '#FAF5FF' },
              ]}
            >
              <Ionicons name="images-outline" size={18} color="#A855F7" />
            </View>
            <View style={{ flex: 1 }}>
              <Text style={[styles.settingTitle, { color: colors.text }]}>
                Photos & Documents
              </Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                Permanently preserved in encrypted cloud storage
              </Text>
            </View>
          </View>
          <Ionicons name="shield-checkmark" size={18} color={colors.primary} />
        </View>

        {/* Google Drive Personal Backup */}
        <TouchableOpacity
          style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}
          onPress={() => router.push('/google-drive-backup')}
          activeOpacity={0.7}
        >
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(37, 211, 102, 0.2)' : '#DCFCE7' },
              ]}
            >
              <Ionicons name="logo-google" size={18} color="#25D366" />
            </View>
            <View style={{ flex: 1 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Text style={[styles.settingTitle, { color: colors.text }]}>
                  Google Drive Backup
                </Text>
                <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: 10, backgroundColor: 'rgba(37, 211, 102, 0.15)' }}>
                  <Text style={{ fontSize: 10, fontWeight: '700', color: '#16A34A' }}>GOOGLE DRIVE</Text>
                </View>
              </View>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                Back up your trips, expenses & chats to your personal Google Drive account
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </TouchableOpacity>

        {/* Manual Sync Now Button */}
        <TouchableOpacity
          style={styles.settingRow}
          onPress={handleManualSync}
          disabled={isSyncing}
          activeOpacity={0.7}
        >
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: colors.primaryLight },
              ]}
            >
              {isSyncing ? (
                <ActivityIndicator size="small" color={colors.primary} />
              ) : (
                <Ionicons name="sync-outline" size={18} color={colors.primary} />
              )}
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.primary }]}>
                {isSyncing ? 'Syncing with Cloud...' : 'Sync Now'}
              </Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                Status: {lastSyncedText}
              </Text>
            </View>
          </View>
          <Ionicons name="refresh" size={16} color={colors.primary} />
        </TouchableOpacity>
      </View>

      {/* About Section */}
      <Text style={[styles.sectionHeading, { color: colors.textSecondary }]}>ABOUT</Text>

      <View
        style={[
          styles.card,
          {
            backgroundColor: colors.card,
            borderColor: colors.border,
          },
        ]}
      >
        <TouchableOpacity
          style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}
          onPress={() => {
            router.navigate('/(tabs)');
            setTimeout(() => {
              useAppTourStore.getState().openTour(0);
            }, 180);
          }}
          activeOpacity={0.7}
        >
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: colors.warningBg },
              ]}
            >
              <Ionicons name="compass-outline" size={18} color={colors.warning} />
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.text }]}>App Feature Guide</Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                Replay the step-by-step tour of all features
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}
          onPress={() => router.push('/about')}
          activeOpacity={0.7}
        >
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(59, 130, 246, 0.2)' : '#EFF6FF' },
              ]}
            >
              <Ionicons name="information-circle-outline" size={18} color="#3B82F6" />
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.text }]}>About Us</Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                Made by MJ Studios • Story & Mission
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}
          onPress={() => router.push('/privacy')}
          activeOpacity={0.7}
        >
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(16, 185, 129, 0.2)' : '#ECFDF5' },
              ]}
            >
              <Ionicons name="lock-closed-outline" size={18} color="#10B981" />
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.text }]}>Privacy Policy</Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                Data safety, zero third-party selling & security
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}
          onPress={handleOpenBlockedUsers}
          activeOpacity={0.7}
        >
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(239, 68, 68, 0.2)' : '#FEE2E2' },
              ]}
            >
              <Ionicons name="ban-outline" size={18} color={colors.danger} />
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.text }]}>Blocked Contacts</Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                Manage contacts you've restricted from messaging & splits
              </Text>
            </View>
          </View>
          <Ionicons name="chevron-forward" size={18} color={colors.textMuted} />
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.settingRow, { borderBottomColor: colors.borderLight }]}
          onPress={handleManualCheckUpdates}
          activeOpacity={0.7}
        >
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(168, 85, 247, 0.2)' : '#FAF5FF' },
              ]}
            >
              <Ionicons name="cube-outline" size={18} color="#A855F7" />
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.text }]}>App Version & Updates</Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                {isUpdateDownloaded
                  ? 'Update downloaded — tap to restart & install'
                  : isUpdateAvailable
                  ? updateInfo?.source === 'google_play' && updateInfo.latestBuildNumber
                    ? `Google Play update available (build ${updateInfo.latestBuildNumber})`
                    : `New v${updateInfo?.latestVersion || ''} available on Store!`
                  : 'Tap to check for store updates'}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            {isCheckingUpdates ? (
              <ActivityIndicator size="small" color={colors.primary} />
            ) : isUpdateAvailable || isUpdateDownloaded ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  backgroundColor: colors.successBg,
                  paddingHorizontal: 8,
                  paddingVertical: 4,
                  borderRadius: 12,
                  gap: 4,
                }}
              >
                <Ionicons name="rocket-outline" size={13} color={colors.success} />
                <Text style={{ color: colors.success, fontSize: 12, fontWeight: '700' }}>
                  {isUpdateDownloaded ? 'Restart' : 'Update'}
                </Text>
              </View>
            ) : (
              <Text style={[styles.versionTag, { color: colors.textMuted }]}>
                v{CURRENT_APP_VERSION} ({CURRENT_BUILD_NUMBER})
              </Text>
            )}
            <Ionicons name="chevron-forward" size={16} color={colors.textMuted} />
          </View>
        </TouchableOpacity>

        <View style={styles.settingRow}>
          <View style={styles.settingLabelRow}>
            <View
              style={[
                styles.iconBox,
                { backgroundColor: isDark ? 'rgba(245, 158, 11, 0.2)' : '#FEF3C7' },
              ]}
            >
              <Ionicons name="shield-checkmark-outline" size={18} color="#F59E0B" />
            </View>
            <View>
              <Text style={[styles.settingTitle, { color: colors.text }]}>
                Settlement Engine
              </Text>
              <Text style={[styles.settingSub, { color: colors.textSecondary }]}>
                Smart Debt-Simplification Algorithm
              </Text>
            </View>
          </View>
          <Ionicons name="checkmark-circle" size={18} color={colors.success} />
        </View>
      </View>

      {/* Sign Out / Switch Account */}
      {user ? (
        <TouchableOpacity
          style={[
            styles.logoutBtn,
            {
              backgroundColor: colors.card,
              borderColor: colors.danger,
            },
          ]}
          onPress={handleLogout}
        >
          <Ionicons name="log-out-outline" size={18} color={colors.danger} />
          <Text style={[styles.logoutBtnText, { color: colors.danger }]}>
            Sign Out of Account
          </Text>
        </TouchableOpacity>
      ) : (
        <TouchableOpacity
          style={[styles.loginBtn, { backgroundColor: colors.primary }]}
          onPress={() => router.push('/(auth)/login')}
        >
          <Ionicons name="log-in-outline" size={18} color={colors.textOnSilver || '#B5504F'} />
          <Text style={[styles.loginBtnText, { color: colors.textOnSilver || '#B5504F' }]}>Sign In / Create Account</Text>
        </TouchableOpacity>
      )}

      {/* Currency Picker Modal */}
      <DraggableBottomSheet
        visible={currencyModalVisible}
        onClose={() => {
          setCurrencyModalVisible(false);
          setCurrencySearch('');
        }}
        maxHeight="80%"
        sheetStyle={{ maxWidth: 640, alignSelf: 'center', width: '100%', padding: 20 }}
      >
            <View style={styles.modalHeaderRow}>
              <Text style={[styles.modalTitle, { color: colors.text }]}>
                Select Default Currency
              </Text>
              <TouchableOpacity
                onPress={() => {
                  setCurrencyModalVisible(false);
                  setCurrencySearch('');
                }}
              >
                <Ionicons name="close-circle" size={24} color={colors.textMuted} />
              </TouchableOpacity>
            </View>

            <TextInput
              style={[
                styles.modalSearchInput,
                {
                  backgroundColor: colors.inputBackground,
                  borderColor: colors.border,
                  color: colors.text,
                },
              ]}
              placeholder="Search currency or country..."
              placeholderTextColor={colors.textMuted}
              value={currencySearch}
              onChangeText={setCurrencySearch}
            />

            <FlatList
              data={SUPPORTED_CURRENCIES.filter(
                (c: CurrencyItem) =>
                  c.name.toLowerCase().includes(currencySearch.toLowerCase()) ||
                  c.code.toLowerCase().includes(currencySearch.toLowerCase()) ||
                  c.country.toLowerCase().includes(currencySearch.toLowerCase())
              )}
              keyExtractor={item => item.code}
              contentContainerStyle={{ paddingBottom: 24 }}
              renderItem={({ item }) => {
                const isSelected = preferredCurrency === item.code;
                return (
                  <TouchableOpacity
                    style={[
                      styles.currencyRow,
                      { borderBottomColor: colors.borderLight },
                      isSelected && {
                        backgroundColor: colors.primaryLight,
                      },
                    ]}
                    onPress={() => handleSelectCurrency(item)}
                  >
                    <Text style={{ fontSize: 24, marginRight: 14 }}>{item.flag}</Text>
                    <View style={{ flex: 1 }}>
                      <Text style={[styles.currencyRowCode, { color: colors.text }]}>
                        {item.code} ({item.symbol}) - {item.name}
                      </Text>
                      <Text style={[styles.currencyRowCountry, { color: colors.textSecondary }]}>
                        {item.country}
                      </Text>
                    </View>
                    {isSelected && (
                      <Ionicons name="checkmark-circle" size={20} color={colors.primary} />
                    )}
                  </TouchableOpacity>
                );
              }}
            />
      </DraggableBottomSheet>

      {/* Blocked Contacts Modal */}
      <DraggableBottomSheet
        visible={blockedModalVisible}
        onClose={() => setBlockedModalVisible(false)}
        maxHeight="80%"
        sheetStyle={{ maxWidth: 640, alignSelf: 'center', width: '100%', padding: 20 }}
      >
        <View style={styles.modalHeaderRow}>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <Ionicons name="ban-outline" size={22} color={colors.danger} />
            <Text style={[styles.modalTitle, { color: colors.text }]}>
              Blocked Contacts ({blockedList.length})
            </Text>
          </View>
          <TouchableOpacity onPress={() => setBlockedModalVisible(false)}>
            <Ionicons name="close-circle" size={24} color={colors.textMuted} />
          </TouchableOpacity>
        </View>

        {loadingBlocked ? (
          <View style={{ padding: 32, alignItems: 'center' }}>
            <ActivityIndicator size="small" color={colors.primary} />
          </View>
        ) : blockedList.length === 0 ? (
          <View style={{ padding: 32, alignItems: 'center' }}>
            <Ionicons name="shield-checkmark-outline" size={44} color={colors.textMuted} />
            <Text style={{ marginTop: 12, fontSize: 16, fontWeight: '600', color: colors.text }}>
              No Blocked Contacts
            </Text>
            <Text style={{ marginTop: 6, fontSize: 13, color: colors.textSecondary, textAlign: 'center' }}>
              Contacts you block in chat settings will appear here.
            </Text>
          </View>
        ) : (
          <FlatList
            data={blockedList}
            keyExtractor={item => item.id}
            renderItem={({ item }) => (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  paddingVertical: 14,
                  borderBottomWidth: 1,
                  borderBottomColor: colors.borderLight,
                }}
              >
                <View style={{ flex: 1, marginRight: 12 }}>
                  <Text
                    style={{ fontSize: 15, fontWeight: '600', color: colors.text }}
                    numberOfLines={1}
                  >
                    {item.blockedName || item.blockedPhone || 'Blocked User'}
                  </Text>
                  {item.blockedPhone && (
                    <Text style={{ fontSize: 13, color: colors.textSecondary, marginTop: 2 }}>
                      {item.blockedPhone}
                    </Text>
                  )}
                </View>
                <TouchableOpacity
                  onPress={() => handleUnblock(item)}
                  style={{
                    paddingHorizontal: 14,
                    paddingVertical: 7,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: isDark ? 'rgba(255,255,255,0.06)' : '#F3F4F6',
                  }}
                >
                  <Text style={{ fontSize: 13, fontWeight: '600', color: colors.primary }}>
                    Unblock
                  </Text>
                </TouchableOpacity>
              </View>
            )}
          />
        )}
      </DraggableBottomSheet>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  content: {
    padding: 16,
    paddingBottom: 72,
  },
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    marginBottom: 20,
  },
  userRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 12,
  },
  avatar: {
    width: 48,
    height: 48,
    borderRadius: 24,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarText: {
    fontSize: 20,
    fontWeight: '800',
  },
  userName: {
    fontSize: 17,
    fontWeight: '700',
  },
  userEmail: {
    fontSize: 13,
    marginTop: 2,
  },
  userPhone: {
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  editProfileBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 9,
    borderRadius: 10,
    borderWidth: 1,
    gap: 6,
    marginTop: 4,
  },
  editProfileText: {
    fontSize: 13,
    fontWeight: '700',
  },
  sectionHeading: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.8,
    marginBottom: 8,
    marginLeft: 4,
  },
  settingRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  settingLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flex: 1,
    gap: 12,
  },
  iconBox: {
    width: 36,
    height: 36,
    borderRadius: 18,
    justifyContent: 'center',
    alignItems: 'center',
  },
  settingTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  settingSub: {
    fontSize: 12,
    marginTop: 2,
  },
  currValPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  currValText: {
    fontSize: 14,
    fontWeight: '700',
  },
  versionTag: {
    fontSize: 13,
    fontWeight: '600',
  },
  logoutBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    borderRadius: 14,
    borderWidth: 1.5,
    gap: 8,
    marginTop: 6,
  },
  logoutBtnText: {
    fontSize: 15,
    fontWeight: '700',
  },
  loginBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 14,
    borderRadius: 14,
    gap: 8,
    marginTop: 6,
  },
  loginBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '700',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.5)',
    justifyContent: 'flex-end',
  },
  modalContent: {
    borderTopLeftRadius: 24,
    borderTopRightRadius: 24,
    padding: 20,
    borderTopWidth: 1,
    maxHeight: '75%',
  },
  modalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 16,
  },
  modalTitle: {
    fontSize: 18,
    fontWeight: '700',
  },
  modalSearchInput: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 14,
    marginBottom: 14,
  },
  currencyRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 10,
    borderRadius: 10,
    borderBottomWidth: 1,
  },
  currencyRowCode: {
    fontSize: 15,
    fontWeight: '700',
  },
  currencyRowCountry: {
    fontSize: 12,
    marginTop: 2,
  },
});
