import { useFonts } from 'expo-font';
import { Stack, useRouter } from 'expo-router';
import { DarkTheme, DefaultTheme, ThemeProvider } from '@react-navigation/native';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useMemo, useRef, useState } from 'react';
import 'react-native-reanimated';
import { useAuthStore } from '../src/features/auth/useAuthStore';
import { useTripStore } from '../src/features/trips/useTripStore';
import { useTheme, useThemeStore } from '../src/theme/useThemeStore';
import { useContactsStore } from '../src/features/contacts/useContactsStore';
import CircularThemeTransition from '../src/components/CircularThemeTransition';
import { useUpdateStore } from '../src/features/updates/useUpdateStore';
import { subscribeToSharedData } from '../src/services/receiptOcr';
import { Animated, Easing, Platform, StatusBar, StyleSheet, View, Text, TextInput, LogBox, useWindowDimensions } from 'react-native';
import * as Linking from 'expo-linking';
import UpiConfirmModal from '../src/components/UpiConfirmModal';
import { useUpiPaymentStore } from '../src/features/settlements/useUpiPaymentStore';
import { registerForPushNotificationsAsync, getNotificationsModule } from '../src/services/pushNotificationService';
import { darkColors, lightColors } from '../src/theme/colors';

// Suppress known development network and crypto notices
LogBox.ignoreLogs([
  'WebCrypto API is not supported',
  'Network request failed',
  'Failed to fetch',
  'Possible unhandled promise rejection',
]);


// Standardize responsive font behavior across devices (prevents accessibility zoom layout breakage)
if ((Text as any).defaultProps == null) {
  (Text as any).defaultProps = {};
}
(Text as any).defaultProps.allowFontScaling = false;
(Text as any).defaultProps.maxFontSizeMultiplier = 1.0;

if ((TextInput as any).defaultProps == null) {
  (TextInput as any).defaultProps = {};
}
(TextInput as any).defaultProps.allowFontScaling = false;
(TextInput as any).defaultProps.maxFontSizeMultiplier = 1.0;

export {
  ErrorBoundary,
} from 'expo-router';

export const unstable_settings = {
  initialRouteName: 'index',
};

SplashScreen.preventAutoHideAsync();

export default function RootLayout() {
  const [loaded, error] = useFonts({
    SpaceMono: require('../assets/fonts/SpaceMono-Regular.ttf'),
  });

  const { colors, isDark } = useTheme();
  const initTheme = useThemeStore(state => state.initTheme);
  const initializeAuth = useAuthStore(state => state.initialize);
  const initTrips = useTripStore(state => state.initTrips);
  const initContacts = useContactsStore(state => state.initContacts);

  const router = useRouter();

  useEffect(() => {
    initTheme();
    initializeAuth().then(() => {
      useAuthStore.getState().fetchProfile().catch(() => {});
    });
    initTrips().catch(() => {});
    initContacts(false).catch(() => {});
    useUpiPaymentStore.getState().initUpiListener();
    const unsubscribeUpdate = useUpdateStore.getState().initUpdateListener();
    useUpdateStore.getState().checkUpdates().catch(() => {});

    // Global listener for deep links (e.g. splityourtrip://join/CODE, splityourtrip://trip/ID, OAuth)
    const handleDeepLink = async (event: { url: string }) => {
      const url = event?.url;
      if (!url) return;

      console.log('[RootLayout] Deep link received:', url);

      // 0. Voice expense shortcut from iOS Home Screen Widget
      if (url.includes('voice-expense') || url.includes('openVoice=true')) {
        router.replace('/(tabs)');
        setTimeout(() => {
          useTripStore.getState().setVoiceModalOpen(true);
        }, 250);
        return;
      }

      // 1. Join trip links (e.g. splityourtrip://join/CODE or .../join/CODE)
      if (url.includes('/join/')) {
        const parts = url.split('/join/');
        const code = parts[1]?.split(/[?#/]/)[0]?.trim();
        if (code) {
          router.push(`/join/${code}`);
          return;
        }
      }

      // 2. Direct trip links (e.g. splityourtrip://trip/ID or splityourtrip://trip/ID/add)
      if (url.includes('/trip/')) {
        const parts = url.split('/trip/')[1] || '';
        const [tripPath, queryString] = parts.split('?');
        const queryParams: Record<string, string> = {};
        if (queryString) {
          const searchParams = new URLSearchParams(queryString);
          searchParams.forEach((v, k) => {
            queryParams[k] = v;
          });
        }
        if (tripPath.includes('/add')) {
          const tripId = tripPath.split('/add')[0].trim();
          if (tripId) {
            useTripStore.getState().setVoiceModalOpen(false);
            router.push({
              pathname: `/trip/${tripId}/add` as any,
              params: queryParams,
            });
            return;
          }
        }
        if (tripPath.includes('/info')) {
          const tripId = tripPath.split('/info')[0].trim();
          if (tripId) {
            router.push({
              pathname: `/trip/${tripId}/info` as any,
              params: queryParams,
            });
            return;
          }
        }
        if (tripPath.includes('/expense/')) {
          const [tripId, expensePart] = tripPath.split('/expense/');
          const expenseId = expensePart?.split(/[?#/]/)[0]?.trim();
          if (tripId?.trim() && expenseId) {
            router.push(`/trip/${tripId.trim()}/expense/${expenseId}` as any);
            return;
          }
        }
        const tripId = tripPath.split(/[?#/]/)[0]?.trim();
        if (tripId) {
          router.push(`/trip/${tripId}`);
          return;
        }
      }

      // Theme toggle deep link (e.g. splityourtrip://theme/light or splityourtrip://theme/dark)
      if (url.includes('/theme/') || url.includes('theme=')) {
        const targetMode = url.includes('light') ? 'light' : 'dark';
        useThemeStore.getState().setThemeMode(targetMode);
        router.replace('/(tabs)');
        return;
      }

      // 3. OAuth callback deep links
      if (
        url.includes('access_token=') ||
        url.includes('refresh_token=') ||
        (url.startsWith('splityourtrip:') && (url.includes('code=') || url.includes('#error=')))
      ) {
        try {
          const authRes = await useAuthStore.getState().handleAuthUrl(url);
          if (authRes?.success) {
            const loggedInUser = useAuthStore.getState().user;
            if (loggedInUser?.id) {
              await useTripStore.getState().fetchTrips(loggedInUser.id, true);
            }
            router.replace('/(tabs)');
          }
        } catch (err) {
          console.warn('[RootLayout] Deep link auth handler error:', err);
        }
      }
    };

    const urlSub = Linking.addEventListener('url', handleDeepLink);
    Linking.getInitialURL().then(initialUrl => {
      if (initialUrl) handleDeepLink({ url: initialUrl });
    }).catch(() => {});

    // Listen for incoming share intents while app is running (warm launch)
    const unsubscribeShared = subscribeToSharedData(shared => {
      if (shared.imageUri || shared.sharedText || shared.shortcutId) {
        console.log('[RootLayout] Shared data event received:', shared);
        router.push({
          pathname: '/shared-payment',
          params: {
            imageUri: shared.imageUri || undefined,
            sharedText: shared.sharedText || undefined,
            shareMode: shared.shareMode || undefined,
            shortcutId: shared.shortcutId || undefined,
            targetKind: shared.targetKind || undefined,
            targetId: shared.targetId || undefined,
            targetName: shared.targetName || undefined,
            targetTripId: shared.targetTripId || undefined,
            targetPhone: shared.targetPhone || undefined,
            targetProfileId: shared.targetProfileId || undefined,
          },
        });
      }
    });

    // Register push notification token on app launch for closed-app notifications
    const authUser = useAuthStore.getState().user;
    if (authUser?.id) {
      registerForPushNotificationsAsync(authUser.id).catch(() => {});
    }

    // Handle tapping on a push notification (warm or cold launch when app is closed)
    let notificationSub: { remove: () => void } | null = null;
    const notif = getNotificationsModule();
    if (notif?.addNotificationResponseReceivedListener) {
      notificationSub = notif.addNotificationResponseReceivedListener((response: any) => {
        try {
          const notifData = response?.notification?.request?.content?.data;
          if (notifData?.tripId) {
            if (notifData.expenseId) {
              router.push(`/trip/${notifData.tripId}/expense/${notifData.expenseId}`);
            } else {
              router.push(`/trip/${notifData.tripId}`);
            }
          }
        } catch (e) {
          console.warn('[RootLayout] Notification response navigation error:', e);
        }
      });

      // Check if launched from a notification while the app was closed
      notif.getLastNotificationResponseAsync?.().then((lastRes: any) => {
        if (lastRes) {
          const notifData = lastRes?.notification?.request?.content?.data;
          if (notifData?.tripId) {
            if (notifData.expenseId) {
              router.push(`/trip/${notifData.tripId}/expense/${notifData.expenseId}`);
            } else {
              router.push(`/trip/${notifData.tripId}`);
            }
          }
        }
      }).catch(() => {});
    }

    return () => {
      urlSub.remove();
      unsubscribeShared();
      notificationSub?.remove();
      unsubscribeUpdate();
    };
  }, []);

  useEffect(() => {
    if (error) {
      console.log('[RootLayout] Font loading notice:', error);
    }
  }, [error]);

  useEffect(() => {
    if (loaded || error) {
      SplashScreen.hideAsync().catch(() => {});
    }
  }, [loaded, error]);

  const navTheme = useMemo(() => {
    const base = isDark ? DarkTheme : DefaultTheme;
    return {
      ...base,
      dark: isDark,
      colors: {
        ...base.colors,
        primary: colors.primary,
        background: colors.background,
        card: colors.card,
        text: colors.text,
        border: colors.border,
        notification: colors.primary,
      },
    };
  }, [isDark, colors]);

  if (!loaded) {
    return null;
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.background }}>
      <ThemeProvider value={navTheme}>
        <StatusBar
          barStyle={isDark ? 'light-content' : 'dark-content'}
          backgroundColor="transparent"
          translucent={Platform.OS === 'android'}
        />
        <Stack
          screenOptions={{
            animation: 'default',
            gestureEnabled: true,
            fullScreenGestureEnabled: true,
            headerBackButtonDisplayMode: 'minimal',
            headerBackButtonMenuEnabled: false,
            headerStyle: {
              backgroundColor: colors.card,
            },
            headerTitleStyle: {
              fontWeight: '700',
              color: colors.text,
            },
            headerTintColor: colors.primary,
            headerShadowVisible: false,
            contentStyle: {
              backgroundColor: colors.background,
            },
          }}
        >
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
          <Stack.Screen name="(auth)/login" options={{ headerShown: false }} />
          <Stack.Screen name="chat/[id]" options={{ headerShown: false }} />
          <Stack.Screen name="trip/[id]/index" options={{ headerShown: false, title: 'Trip' }} />
          <Stack.Screen name="trip/[id]/info" options={{ headerShown: false, title: 'Trip Info' }} />
          <Stack.Screen name="trip/[id]/add" options={{ title: 'Add Expense', headerBackTitle: 'Back', headerBackButtonDisplayMode: 'minimal' }} />
          <Stack.Screen name="trip/[id]/expense/[expenseId]" options={{ headerShown: false }} />
          <Stack.Screen name="join/[code]" options={{ title: 'Join Trip' }} />
          <Stack.Screen name="shared-payment" options={{ title: 'Shared Payment' }} />
          <Stack.Screen name="trip/[id]/settings" options={{ headerShown: false }} />
          <Stack.Screen name="chat/[id]/settings" options={{ headerShown: false }} />
          <Stack.Screen name="settings" options={{ title: 'Settings' }} />
          <Stack.Screen name="google-drive-backup" options={{ title: 'Google Drive Backup' }} />
          <Stack.Screen name="about" options={{ title: 'About Us' }} />
          <Stack.Screen name="privacy" options={{ title: 'Privacy Policy' }} />
          <Stack.Screen name="add-expense" options={{ headerShown: false }} />
          <Stack.Screen name="add-trip" options={{ headerShown: false }} />
          <Stack.Screen name="add-contact" options={{ headerShown: false }} />
          <Stack.Screen name="all-expenses" options={{ headerShown: false }} />
          <Stack.Screen name="modal" options={{ presentation: 'modal' }} />
        </Stack>
        <UpiConfirmModal />
        <CircularThemeTransition />
      </ThemeProvider>
    </View>
  );
}
