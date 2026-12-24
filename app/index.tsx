import { tripLinkPath } from '../src/services/tripLinks';
import React, { useEffect, useRef, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  ActivityIndicator,
  Animated,
  StatusBar,
  TouchableOpacity,
  Platform,
  Linking,
  Easing,
  Image,
  LayoutAnimation,
  UIManager,
} from 'react-native';

if (Platform.OS === 'android' && UIManager.setLayoutAnimationEnabledExperimental) {
  UIManager.setLayoutAnimationEnabledExperimental(true);
}
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter, usePathname, useFocusEffect } from 'expo-router';
import { useAuthStore } from '../src/features/auth/useAuthStore';
import { useTripStore } from '../src/features/trips/useTripStore';
import { useTheme, ThemeMode } from '../src/theme/useThemeStore';
import { getNativeSharedData, subscribeToSharedData } from '../src/services/receiptOcr';
import { CURRENT_APP_VERSION } from '../src/services/appUpdateService';

export default function SplashScreen() {
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { user, isLoading: authLoading } = useAuthStore();
  const fetchTrips = useTripStore(state => state.fetchTrips);
  const initTrips = useTripStore(state => state.initTrips);
  const { colors, isDark, themeMode, hasChosenTheme, completeThemeOnboarding, isHydrated, setThemeMode } = useTheme();

  const [selectedMode, setSelectedMode] = useState<ThemeMode>(themeMode || 'dark');
  const [showThemePrompt, setShowThemePrompt] = useState(false);
  const [isConfirming, setIsConfirming] = useState(false);

  const navigatingRef = useRef(false);
  const hasRedirectedRef = useRef(false);
  const splashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;

  // Cold links put the splash route behind the destination. Back can focus
  // it after the normal splash timer has been cancelled by the initial URL.
  useFocusEffect(React.useCallback(() => {
    if (authLoading) return;
    let focused = true;
    Linking.getInitialURL().then(url => {
      if (!focused || !tripLinkPath(url)) return;
      hasRedirectedRef.current = true;
      navigatingRef.current = true;
      router.replace(user?.id ? '/(tabs)' : '/(auth)/login');
    }).catch(() => {});
    return () => { focused = false; };
  }, [authLoading, user?.id, router]));

  const isExternalSource = (url: string | null) => {
    if (!url) return false;
    const clean = url.toLowerCase();
    return (
      clean.includes('shared-payment') ||
      clean.includes('join/') ||
      clean.includes('trip/') ||
      clean.includes('chat/') ||
      clean.includes('add-expense') ||
      clean.includes('friends') ||
      clean.includes('settings') ||
      clean.includes('voice') ||
      clean.includes('copilot') ||
      clean.includes('widget')
    );
  };

  // If already navigated to another route (e.g. /shared-payment from intent), cancel splash redirect immediately
  useEffect(() => {
    if (pathname && pathname !== '/') {
      hasRedirectedRef.current = true;
      navigatingRef.current = true;
      if (splashTimerRef.current) {
        clearTimeout(splashTimerRef.current);
        splashTimerRef.current = null;
      }
    }
  }, [pathname]);

  // Trailer Origami Transformation Intro Animations
  const receiptY = useRef(new Animated.Value(-35)).current;
  const receiptScale = useRef(new Animated.Value(0.85)).current;
  const receiptRotate = useRef(new Animated.Value(0)).current;
  const receiptOpacity = useRef(new Animated.Value(0)).current;

  const planeScale = useRef(new Animated.Value(0.15)).current;
  const planeY = useRef(new Animated.Value(15)).current;
  const planeRotate = useRef(new Animated.Value(0)).current;
  const planeOpacity = useRef(new Animated.Value(0)).current;
  const planeHover = useRef(new Animated.Value(0)).current;

  const flashScale = useRef(new Animated.Value(0.2)).current;
  const flashOpacity = useRef(new Animated.Value(0)).current;

  const textY = useRef(new Animated.Value(16)).current;
  const textOpacity = useRef(new Animated.Value(0)).current;

  const containerOpacity = useRef(new Animated.Value(1)).current;

  // Smooth theme transition animation values
  const themeAnim = useRef(new Animated.Value(isDark ? 0 : 1)).current;
  const darkCardScale = useRef(new Animated.Value(selectedMode === 'dark' ? 1.02 : 0.98)).current;
  const lightCardScale = useRef(new Animated.Value(selectedMode === 'light' ? 1.02 : 0.98)).current;

  // Smooth color transitions (0 = Dark, 1 = Light)
  const containerBg = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#2B2F36', '#F1F3F7'],
  });

  const cardBg = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#323740', '#FFFFFF'],
  });

  const cardBorder = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#3E4450', '#D0D5DD'],
  });

  const titleTextColor = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#F8FAFC', '#1E2126'],
  });

  const subtitleTextColor = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#A0A7B5', '#64748B'],
  });

  const glowTopBg = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(232, 236, 242, 0.08)', 'rgba(43, 47, 54, 0.05)'],
  });

  const glowBottomBg = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(181, 80, 79, 0.08)', 'rgba(181, 80, 79, 0.05)'],
  });

  const badgeBg = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(232, 236, 242, 0.12)', 'rgba(43, 47, 54, 0.06)'],
  });

  const badgeBorder = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['rgba(232, 236, 242, 0.28)', 'rgba(43, 47, 54, 0.18)'],
  });

  const continueBtnBg = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#E8ECF2', '#2B2F36'],
  });

  const continueBtnTextColor = themeAnim.interpolate({
    inputRange: [0, 1],
    outputRange: ['#1E2126', '#FFFFFF'],
  });

  useEffect(() => {
    let isCancelled = false;

    // Check immediately if native shared data (screenshot / text from Android share sheet) was received
    getNativeSharedData().then(async (shared) => {
      if (isCancelled) return;
      try {
        if (shared.imageUri || shared.sharedText || shared.shortcutId) {
          console.log('[SplashScreen] Native shared launch detected on mount:', shared);
          hasRedirectedRef.current = true;
          navigatingRef.current = true;
          if (splashTimerRef.current) {
            clearTimeout(splashTimerRef.current);
            splashTimerRef.current = null;
          }
          router.replace({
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
          return;
        }
      } catch {}
    }).catch(() => {});

    // Also listen for incoming shared data events (covers warm launches and delayed cold initializations)
    const unsubShared = subscribeToSharedData(shared => {
      if (isCancelled) return;
      if (shared.imageUri || shared.sharedText || shared.shortcutId) {
        console.log('[SplashScreen] Shared data received via event listener:', shared);
        hasRedirectedRef.current = true;
        navigatingRef.current = true;
        if (splashTimerRef.current) {
          clearTimeout(splashTimerRef.current);
          splashTimerRef.current = null;
        }
        router.replace({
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

    // Register device push token with Supabase profiles for closed-app notifications
    try {
      const { registerForPushNotificationsAsync } = require('../src/services/pushNotificationService');
      const authUser = useAuthStore.getState().user;
      if (authUser?.id) {
        registerForPushNotificationsAsync(authUser.id).catch(() => {});
      }
    } catch {}

    // Check immediately if app was launched via an external intent / deep link
    Linking.getInitialURL().then(initialUrl => {
      if (isCancelled) return;
      if (isExternalSource(initialUrl)) {
        console.log('[SplashScreen] External launch detected on mount:', initialUrl);
        hasRedirectedRef.current = true;
        navigatingRef.current = true;
        if (splashTimerRef.current) {
          clearTimeout(splashTimerRef.current);
          splashTimerRef.current = null;
        }
        const currentUser = useAuthStore.getState().user;
        if (currentUser?.id) {
          initTrips().catch(() => {});
          fetchTrips(currentUser.id).catch(() => {});
        }
      }
    }).catch(() => {});

    // Stage 1: Receipt drops in gracefully
    Animated.parallel([
      Animated.timing(receiptOpacity, {
        toValue: 1,
        duration: 320,
        useNativeDriver: true,
      }),
      Animated.spring(receiptY, {
        toValue: 0,
        friction: 6,
        tension: 50,
        useNativeDriver: true,
      }),
      Animated.spring(receiptScale, {
        toValue: 1,
        friction: 6,
        useNativeDriver: true,
      }),
    ]).start();

    // Stage 2: Receipt folds into 3D Vector Origami Plane with radiant flash
    const foldTimeout = setTimeout(() => {
      if (isCancelled || navigatingRef.current) return;

      Animated.parallel([
        Animated.timing(receiptScale, {
          toValue: 0.1,
          duration: 380,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(receiptRotate, {
          toValue: 1,
          duration: 380,
          useNativeDriver: true,
        }),
        Animated.timing(receiptOpacity, {
          toValue: 0,
          duration: 280,
          useNativeDriver: true,
        }),
        Animated.sequence([
          Animated.timing(flashOpacity, {
            toValue: 0.9,
            duration: 180,
            useNativeDriver: true,
          }),
          Animated.timing(flashOpacity, {
            toValue: 0,
            duration: 380,
            useNativeDriver: true,
          }),
        ]),
        Animated.timing(flashScale, {
          toValue: 2.6,
          duration: 520,
          useNativeDriver: true,
        }),
        Animated.timing(planeOpacity, {
          toValue: 1,
          duration: 260,
          delay: 120,
          useNativeDriver: true,
        }),
        Animated.spring(planeScale, {
          toValue: 1,
          friction: 5,
          tension: 45,
          delay: 120,
          useNativeDriver: true,
        }),
        Animated.spring(planeY, {
          toValue: 0,
          friction: 6,
          delay: 120,
          useNativeDriver: true,
        }),
      ]).start(() => {
        // Start subtle breathing hover loop on plane
        Animated.loop(
          Animated.sequence([
            Animated.timing(planeHover, {
              toValue: -7,
              duration: 1400,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
            Animated.timing(planeHover, {
              toValue: 0,
              duration: 1400,
              easing: Easing.inOut(Easing.sin),
              useNativeDriver: true,
            }),
          ])
        ).start();
      });
    }, 700);

    // Stage 3: Brand Typography slides in smoothly
    const textTimeout = setTimeout(() => {
      if (isCancelled || navigatingRef.current) return;
      Animated.parallel([
        Animated.timing(textOpacity, {
          toValue: 1,
          duration: 480,
          useNativeDriver: true,
        }),
        Animated.timing(textY, {
          toValue: 0,
          duration: 480,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
      ]).start();
    }, 1100);

    return () => {
      isCancelled = true;
      unsubShared();
      clearTimeout(foldTimeout);
      clearTimeout(textTimeout);
      if (splashTimerRef.current) {
        clearTimeout(splashTimerRef.current);
        splashTimerRef.current = null;
      }
    };
  }, []);

  const proceedNext = async () => {
    if (hasRedirectedRef.current) return;

    // If current route is not splash ('/'), user has already been routed elsewhere - DO NOT replace!
    if (pathnameRef.current && pathnameRef.current !== '/') {
      console.log('[SplashScreen] Route is already outside splash:', pathnameRef.current);
      hasRedirectedRef.current = true;
      return;
    }

    try {
      // Check for incoming shared screenshot or text from Android Share sheet
      const shared = await getNativeSharedData();
      if (shared.imageUri || shared.sharedText || shared.shortcutId) {
        console.log('[SplashScreen] Native shared data detected in proceedNext, routing to /shared-payment:', shared);
        hasRedirectedRef.current = true;
        navigatingRef.current = true;
        if (splashTimerRef.current) {
          clearTimeout(splashTimerRef.current);
          splashTimerRef.current = null;
        }
        router.replace({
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
        return;
      }

      const initialUrl = await Linking.getInitialURL();
      if (isExternalSource(initialUrl)) {
        console.log('[SplashScreen] External launch in proceedNext, routing to target:', initialUrl);
        hasRedirectedRef.current = true;
        navigatingRef.current = true;
        if (splashTimerRef.current) {
          clearTimeout(splashTimerRef.current);
          splashTimerRef.current = null;
        }

        const currentUser = useAuthStore.getState().user;
        if (!currentUser) {
          router.replace('/(auth)/login');
          return;
        }

        if (tripLinkPath(initialUrl)) return;
        const clean = (initialUrl || '').toLowerCase();
        if (clean.includes('voice') || clean.includes('copilot') || clean.includes('widget')) {
          router.replace('/(tabs)?openVoice=true' as any);
          setTimeout(() => {
            useTripStore.getState().setVoiceModalOpen(true);
          }, 200);
          return;
        } else if (clean.includes('add-expense') || clean.includes('add-trip') || clean.includes('add-contact')) {
          if (clean.includes('new-trip') || clean.includes('add-trip')) {
            router.replace('/add-expense?action=new-trip' as any);
          } else if (clean.includes('new-contact') || clean.includes('add-contact')) {
            router.replace('/add-expense?action=new-contact' as any);
          } else {
            router.replace('/add-expense' as any);
          }
          return;
        } else if (clean.includes('shared-payment')) {
          router.replace('/shared-payment');
          return;
        } else if (clean.includes('friends')) {
          router.replace('/(tabs)/friends');
          return;
        } else if (clean.includes('trips')) {
          router.replace('/(tabs)');
          return;
        }
      }
    } catch {}

    navigatingRef.current = true;

    if (splashTimerRef.current) {
      clearTimeout(splashTimerRef.current);
      splashTimerRef.current = null;
    }

    try {
      const currentUser = useAuthStore.getState().user;
      if (currentUser?.id) {
        await initTrips();
        await fetchTrips(currentUser.id);
      }
    } catch (e) {
      console.log('Preload notice:', e);
    }

    // Final check before replacing route
    if (pathnameRef.current && pathnameRef.current !== '/') {
      return;
    }

    // Aerodynamic Plane Takeoff Extro Transition
    Animated.parallel([
      Animated.timing(planeY, {
        toValue: -180,
        duration: 480,
        easing: Easing.in(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.timing(planeScale, {
        toValue: 1.25,
        duration: 480,
        useNativeDriver: true,
      }),
      Animated.timing(planeRotate, {
        toValue: 1,
        duration: 450,
        useNativeDriver: true,
      }),
      Animated.timing(planeOpacity, {
        toValue: 0,
        duration: 420,
        delay: 80,
        useNativeDriver: true,
      }),
      Animated.timing(textOpacity, {
        toValue: 0,
        duration: 250,
        useNativeDriver: true,
      }),
      Animated.timing(textY, {
        toValue: 24,
        duration: 250,
        useNativeDriver: true,
      }),
      Animated.timing(containerOpacity, {
        toValue: 0,
        duration: 400,
        delay: 100,
        useNativeDriver: true,
      }),
    ]).start(() => {
      if (hasRedirectedRef.current) {
        console.log('[SplashScreen] Navigation already redirected externally, cancelling /(tabs) fallback');
        return;
      }
      try {
        const currentUser = useAuthStore.getState().user;
        if (currentUser) {
          router.replace('/(tabs)');
        } else {
          router.replace('/(auth)/login');
        }
      } catch (navError) {
        console.log('Navigation dispatch error:', navError);
      }
    });
  };

  useEffect(() => {
    if (!isHydrated || authLoading || hasRedirectedRef.current) return;

    // Only show prompt for first-time unauthenticated users who have never selected a theme
    if (!hasChosenTheme && !user) {
      setShowThemePrompt(true);
      if (splashTimerRef.current) {
        clearTimeout(splashTimerRef.current);
        splashTimerRef.current = null;
      }
      return;
    }

    // Returning user or authenticated user: ensure onboarding is permanently marked complete
    if (!hasChosenTheme) {
      completeThemeOnboarding(themeMode || 'dark').catch(() => {});
    }

    // Automatically transition after logo presentation ONLY for returning/authenticated users
    splashTimerRef.current = setTimeout(() => {
      proceedNext();
    }, 2400);

    return () => {
      if (splashTimerRef.current) {
        clearTimeout(splashTimerRef.current);
        splashTimerRef.current = null;
      }
    };
  }, [user, authLoading, isHydrated, hasChosenTheme]);

  // Failsafe timer: ONLY for returning / authenticated users if auth takes longer than 4 seconds
  useEffect(() => {
    // If first-time user (theme prompt shown or theme unselected), NEVER auto-navigate! Wait for user input!
    if (showThemePrompt || hasRedirectedRef.current || (!hasChosenTheme && !user)) return;

    const failsafeTimer = setTimeout(() => {
      if (!hasRedirectedRef.current && !showThemePrompt) {
        console.log('[SplashScreen] Failsafe timer triggered after 4s');
        proceedNext();
      }
    }, 4000);

    return () => clearTimeout(failsafeTimer);
  }, [showThemePrompt, hasChosenTheme, user]);

  const handleSelectMode = (mode: ThemeMode, e?: any) => {
    if (selectedMode === mode) return;
    setSelectedMode(mode);
    const origin = e?.nativeEvent ? { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY } : undefined;

    Animated.parallel([
      Animated.timing(themeAnim, {
        toValue: mode === 'light' ? 1 : 0,
        duration: 450,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: false,
      }),
      Animated.spring(mode === 'dark' ? darkCardScale : lightCardScale, {
        toValue: 1.02,
        friction: 6,
        tension: 60,
        useNativeDriver: true,
      }),
      Animated.spring(mode === 'dark' ? lightCardScale : darkCardScale, {
        toValue: 0.98,
        friction: 6,
        tension: 60,
        useNativeDriver: true,
      }),
    ]).start();

    // Sync theme store smoothly with circular animation origin
    setThemeMode(mode, origin);
  };

  const handleConfirmTheme = async (chosenMode?: ThemeMode) => {
    if (navigatingRef.current || isConfirming) return;
    navigatingRef.current = true; // Lock immediately to prevent duplicate dispatch or race conditions

    if (splashTimerRef.current) {
      clearTimeout(splashTimerRef.current);
      splashTimerRef.current = null;
    }

    setIsConfirming(true);
    const modeToApply = chosenMode || selectedMode;

    try {
      await completeThemeOnboarding(modeToApply);
    } catch (e) {
      console.log('Theme onboarding notice:', e);
    }

    // Small delay ensures state reconciliation finishes cleanly before route transition
    setTimeout(async () => {
      if (pathnameRef.current && pathnameRef.current !== '/') {
        return;
      }
      try {
        const initialUrl = await Linking.getInitialURL();
        if (isExternalSource(initialUrl)) {
          return;
        }
      } catch {}

      // Aerodynamic Plane Takeoff Extro Transition
      Animated.parallel([
        Animated.timing(planeY, {
          toValue: -180,
          duration: 480,
          easing: Easing.in(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.timing(planeScale, {
          toValue: 1.25,
          duration: 480,
          useNativeDriver: true,
        }),
        Animated.timing(planeRotate, {
          toValue: 1,
          duration: 450,
          useNativeDriver: true,
        }),
        Animated.timing(planeOpacity, {
          toValue: 0,
          duration: 420,
          delay: 80,
          useNativeDriver: true,
        }),
        Animated.timing(textOpacity, {
          toValue: 0,
          duration: 250,
          useNativeDriver: true,
        }),
        Animated.timing(textY, {
          toValue: 24,
          duration: 250,
          useNativeDriver: true,
        }),
        Animated.timing(containerOpacity, {
          toValue: 0,
          duration: 400,
          delay: 100,
          useNativeDriver: true,
        }),
      ]).start(() => {
        try {
          const currentUser = useAuthStore.getState().user;
          if (currentUser) {
            router.replace('/(tabs)');
          } else {
            router.replace('/(auth)/login');
          }
        } catch (e) {
          console.log('Theme nav error:', e);
        }
      });
    }, 100);
  };

  return (
    <Animated.View style={[styles.container, { backgroundColor: containerBg }]}>
      <StatusBar
        barStyle={selectedMode === 'dark' ? 'light-content' : 'dark-content'}
        backgroundColor="transparent"
        translucent={Platform.OS === 'android'}
        animated={true}
      />

      {/* Decorative background glow */}
      <Animated.View style={[styles.glowTop, { backgroundColor: glowTopBg }]} />
      <Animated.View style={[styles.glowBottom, { backgroundColor: glowBottomBg }]} />

      <Animated.View
        style={[
          styles.brandContainer,
          {
            opacity: containerOpacity,
          },
        ]}
      >
        {/* Stage Box for Origami Receipt & 3D Airplane */}
        <View style={styles.stageBox}>
          {/* Flash Aura Burst */}
          <Animated.View
            pointerEvents="none"
            style={[
              styles.flashAura,
              {
                opacity: flashOpacity,
                transform: [{ scale: flashScale }],
              },
            ]}
          />

          {/* Foldable Receipt Card (Trailer Intro) */}
          <Animated.View
            style={[
              styles.receiptCard,
              {
                opacity: receiptOpacity,
                transform: [
                  { translateY: receiptY },
                  { scale: receiptScale },
                  {
                    rotateZ: receiptRotate.interpolate({
                      inputRange: [0, 1],
                      outputRange: ['0deg', '55deg'],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={styles.receiptTopBorder} />
            <Text style={styles.receiptHeader}>SPLIT BILL</Text>
            <View style={styles.receiptRow}>
              <Text style={styles.receiptItem}>Chai &amp; Snacks</Text>
              <Text style={styles.receiptAmount}>₹120</Text>
            </View>
            <View style={styles.receiptRow}>
              <Text style={styles.receiptItem}>Cabs</Text>
              <Text style={styles.receiptAmount}>₹350</Text>
            </View>
            <View style={styles.receiptRow}>
              <Text style={styles.receiptItem}>Dinner</Text>
              <Text style={styles.receiptAmount}>₹980</Text>
            </View>
            <View style={styles.receiptDivider} />
            <View style={styles.receiptRow}>
              <Text style={styles.receiptTotalLabel}>TOTAL</Text>
              <Text style={styles.receiptTotalAmount}>₹1,450</Text>
            </View>
          </Animated.View>

          {/* 3D Vector Origami Plane Logo from Trailer */}
          <Animated.View
            style={[
              styles.planeContainer,
              {
                opacity: planeOpacity,
                transform: [
                  { translateY: Animated.add(planeY, planeHover) },
                  { scale: planeScale },
                  {
                    rotateZ: planeRotate.interpolate({
                      inputRange: [0, 1],
                      outputRange: ['0deg', '-16deg'],
                    }),
                  },
                ],
              },
            ]}
          >
            <Image
              source={
                isDark
                  ? require('../assets/images/split-logo.png')
                  : require('../assets/images/split-logo-dark.png')
              }
              style={styles.planeImage}
              resizeMode="contain"
            />
          </Animated.View>
        </View>

        <Animated.View
          style={[
            styles.textContainer,
            {
              opacity: textOpacity,
              transform: [{ translateY: textY }],
            },
          ]}
        >
          <Animated.Text style={[styles.brandTitle, { color: titleTextColor }]}>Split Your Trip</Animated.Text>
          <Animated.Text style={[styles.brandTagline, { color: subtitleTextColor }]}>
            Travel Together • Split Effortlessly
          </Animated.Text>

          {/* Made by MJ Studios Badge */}
          <Animated.View style={[styles.madeByBadge, { backgroundColor: badgeBg, borderColor: badgeBorder }]}>
            <Animated.Text style={[styles.madeByText, { color: subtitleTextColor }]}>
              Made by <Animated.Text style={[styles.madeByStudio, { color: continueBtnBg }]}>MJ Studios</Animated.Text>
            </Animated.Text>
          </Animated.View>
        </Animated.View>
      </Animated.View>

      {/* First-time Theme Selection Card */}
      {showThemePrompt ? (
        <Animated.View style={[styles.themeCard, { backgroundColor: cardBg, borderColor: cardBorder, shadowOpacity: selectedMode === 'dark' ? 0.35 : 0.08 }]}>
          <Animated.Text style={[styles.themeCardTitle, { color: titleTextColor }]}>Choose Your Theme</Animated.Text>
          <Animated.Text style={[styles.themeCardSub, { color: subtitleTextColor }]}>
            Personalize your experience. Tap an option below to preview.
          </Animated.Text>

          <View style={styles.themeOptionsRow}>
            {/* Dark Mode Option */}
            <Animated.View style={{ flex: 1, transform: [{ scale: darkCardScale }] }}>
              <TouchableOpacity
                style={[
                  styles.themeOptionBtn,
                  {
                    backgroundColor: isDark ? '#24272D' : '#323740',
                    borderColor: selectedMode === 'dark' ? '#E8ECF2' : '#3E4450',
                  },
                  selectedMode === 'dark' && [
                    styles.themeOptionActive,
                    { borderColor: '#E8ECF2', shadowColor: '#E8ECF2' },
                  ],
                ]}
                onPress={(e) => handleSelectMode('dark', e)}
                activeOpacity={0.85}
              >
                <Text style={styles.themeEmoji}>🌙</Text>
                <Text style={[styles.themeOptionTitle, { color: '#F8FAFC' }]}>Dark Theme</Text>
                <Text
                  style={[
                    styles.themeOptionBadge,
                    selectedMode === 'dark' ? { color: '#5E8C6A', fontWeight: '700' } : { color: '#A0A7B5' },
                  ]}
                >
                  {selectedMode === 'dark' ? '✓ Selected' : 'Charcoal'}
                </Text>
              </TouchableOpacity>
            </Animated.View>

            {/* Light Mode Option */}
            <Animated.View style={{ flex: 1, transform: [{ scale: lightCardScale }] }}>
              <TouchableOpacity
                style={[
                  styles.themeOptionBtn,
                  {
                    backgroundColor: '#FFFFFF',
                    borderColor: selectedMode === 'light' ? '#2B2F36' : '#D0D5DD',
                  },
                  selectedMode === 'light' && [
                    styles.themeOptionActive,
                    { borderColor: '#2B2F36', shadowColor: '#2B2F36' },
                  ],
                ]}
                onPress={(e) => handleSelectMode('light', e)}
                activeOpacity={0.85}
              >
                <Text style={styles.themeEmoji}>☀️</Text>
                <Text style={[styles.themeOptionTitle, { color: '#1E2126' }]}>Light Theme</Text>
                <Text
                  style={[
                    styles.themeOptionSub,
                    selectedMode === 'light' ? { color: '#5E8C6A', fontWeight: '700' } : { color: '#64748B' },
                  ]}
                >
                  {selectedMode === 'light' ? '✓ Selected' : 'Silver'}
                </Text>
              </TouchableOpacity>
            </Animated.View>
          </View>

          <TouchableOpacity
            style={{ width: '100%' }}
            onPress={() => handleConfirmTheme()}
            disabled={isConfirming}
            activeOpacity={0.85}
          >
            <Animated.View
              style={[styles.continueBtn, { backgroundColor: continueBtnBg, opacity: isConfirming ? 0.75 : 1 }]}
            >
              {isConfirming ? (
                <ActivityIndicator size="small" color={selectedMode === 'dark' ? '#1E2126' : '#FFFFFF'} />
              ) : (
                <Animated.Text style={[styles.continueBtnText, { color: continueBtnTextColor }]}>
                  {selectedMode === 'dark' ? 'Continue with Dark Theme →' : 'Continue with Light Theme →'}
                </Animated.Text>
              )}
            </Animated.View>
          </TouchableOpacity>
        </Animated.View>
      ) : (
        /* Loading indicator for standard transition */
        <View style={[styles.footer, { bottom: Math.max(insets.bottom, 24) + 16 }]}>
          <ActivityIndicator size="small" color={colors.primary} />
          <Text style={[styles.footerText, { color: colors.textMuted }]}>
            v{CURRENT_APP_VERSION} • Loading your travel experience...
          </Text>
        </View>
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  glowTop: {
    position: 'absolute',
    top: -100,
    right: -100,
    width: 320,
    height: 320,
    borderRadius: 160,
  },
  glowBottom: {
    position: 'absolute',
    bottom: -100,
    left: -100,
    width: 340,
    height: 340,
    borderRadius: 170,
  },
  brandContainer: {
    alignItems: 'center',
    marginBottom: 36,
  },
  stageBox: {
    width: 150,
    height: 150,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    marginBottom: 16,
  },
  receiptCard: {
    position: 'absolute',
    width: 110,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#F1F5F9',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.25,
    shadowRadius: 10,
    elevation: 8,
  },
  receiptTopBorder: {
    height: 3,
    backgroundColor: '#4A85B6',
    borderRadius: 2,
    marginBottom: 6,
  },
  receiptHeader: {
    fontSize: 9,
    fontWeight: '800',
    color: '#386B94',
    letterSpacing: 0.5,
    marginBottom: 4,
    textAlign: 'center',
  },
  receiptRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginVertical: 1.5,
  },
  receiptItem: {
    fontSize: 8,
    color: '#475569',
    fontWeight: '500',
  },
  receiptAmount: {
    fontSize: 8,
    color: '#0F172A',
    fontWeight: '700',
  },
  receiptDivider: {
    height: 1,
    backgroundColor: '#94A3B8',
    borderStyle: 'dashed',
    marginVertical: 4,
  },
  receiptTotalLabel: {
    fontSize: 9,
    fontWeight: '800',
    color: '#0F172A',
  },
  receiptTotalAmount: {
    fontSize: 9,
    fontWeight: '800',
    color: '#386B94',
  },
  planeContainer: {
    width: 130,
    height: 130,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'absolute',
  },
  planeImage: {
    width: 130,
    height: 130,
  },
  flashAura: {
    position: 'absolute',
    width: 80,
    height: 80,
    borderRadius: 40,
    backgroundColor: 'rgba(56, 189, 248, 0.45)',
    shadowColor: '#38BDF8',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.9,
    shadowRadius: 35,
  },
  textContainer: {
    alignItems: 'center',
    marginTop: 6,
  },
  brandTitle: {
    fontSize: 32,
    fontWeight: '800',
    letterSpacing: -0.5,
    marginBottom: 6,
  },
  brandTagline: {
    fontSize: 14,
    fontWeight: '500',
    textAlign: 'center',
    letterSpacing: 0.2,
  },
  themeCard: {
    width: '100%',
    maxWidth: 380,
    borderRadius: 24,
    padding: 24,
    borderWidth: 1,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.25,
    shadowRadius: 16,
    elevation: 8,
    alignItems: 'center',
  },
  themeCardTitle: {
    fontSize: 20,
    fontWeight: '700',
    marginBottom: 6,
  },
  themeCardSub: {
    fontSize: 13,
    textAlign: 'center',
    lineHeight: 18,
    marginBottom: 20,
  },
  themeOptionsRow: {
    flexDirection: 'row',
    gap: 12,
    width: '100%',
    marginBottom: 20,
  },
  themeOptionBtn: {
    paddingVertical: 18,
    paddingHorizontal: 12,
    borderRadius: 16,
    borderWidth: 2,
    alignItems: 'center',
    width: '100%',
  },
  themeOptionActive: {
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.25,
    shadowRadius: 8,
    elevation: 4,
  },
  themeEmoji: {
    fontSize: 28,
    marginBottom: 8,
  },
  themeOptionTitle: {
    fontSize: 14,
    fontWeight: '700',
    marginBottom: 2,
  },
  themeOptionBadge: {
    fontSize: 11,
    color: '#34D399',
    fontWeight: '600',
  },
  themeOptionSub: {
    fontSize: 11,
    color: '#94A3B8',
    fontWeight: '500',
  },
  continueBtn: {
    width: '100%',
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
  },
  continueBtnText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '700',
  },
  footer: {
    position: 'absolute',
    bottom: 48,
    alignItems: 'center',
  },
  footerText: {
    marginTop: 10,
    fontSize: 13,
    fontWeight: '500',
  },
  madeByBadge: {
    marginTop: 12,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 14,
    borderWidth: 1,
    alignSelf: 'center',
  },
  madeByText: {
    fontSize: 12,
    fontWeight: '500',
  },
  madeByStudio: {
    fontWeight: '800',
    letterSpacing: 0.5,
  },
});
