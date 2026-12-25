import { create } from 'zustand';
import { Platform, NativeModules } from 'react-native';
import * as WebBrowser from 'expo-web-browser';
import * as Linking from 'expo-linking';
import { activateAccount } from '../../lib/accountScope';
import { AppStorage } from '../../lib/storage';
import { supabase, isSupabaseConfigured, GOOGLE_WEB_CLIENT_ID } from '../../lib/supabase';
import { Profile } from '../../types/database';
import { getUserCurrencyPreference, setUserCurrencyPreference } from '../../services/currency';
import { clearAssistantData } from '../../services/widgetService';
// Dynamically resolve GoogleSignin only when the native module is present in the binary (e.g. custom development build)
// In standard Expo Go, NativeModules.RNGoogleSignin is undefined. Static imports trigger TurboModuleRegistry.getEnforcing crashes!
let GoogleSignin: any = null;
let statusCodes: any = {
  SIGN_IN_CANCELLED: 'SIGN_IN_CANCELLED',
  IN_PROGRESS: 'IN_PROGRESS',
  PLAY_SERVICES_NOT_AVAILABLE: 'PLAY_SERVICES_NOT_AVAILABLE',
  SIGN_IN_REQUIRED: 'SIGN_IN_REQUIRED',
};

const isGoogleSigninAvailable = Boolean(NativeModules && NativeModules.RNGoogleSignin);

if (isGoogleSigninAvailable) {
  try {
    const GoogleSigninPkg = require('@react-native-google-signin/google-signin');
    GoogleSignin = GoogleSigninPkg.GoogleSignin;
    if (GoogleSigninPkg.statusCodes) {
      statusCodes = GoogleSigninPkg.statusCodes;
    }

    if (Platform.OS === 'android') {
      GoogleSignin.configure({
        webClientId: GOOGLE_WEB_CLIENT_ID,
        scopes: ['profile', 'email'],
      });
    } else if (Platform.OS === 'ios') {
      const iosId = process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID;
      if (iosId) {
        GoogleSignin.configure({
          webClientId: GOOGLE_WEB_CLIENT_ID,
          iosClientId: iosId,
          scopes: ['profile', 'email'],
        });
      }
    }
  } catch (e) {
    console.warn('[AuthStore] GoogleSignin native init warning:', e);
  }
}

// Complete any auth session started in the browser
WebBrowser.maybeCompleteAuthSession();

const SMTP_REQUEST_TIMEOUT_MS = 25000;
const AUTH_ACTION_TIMEOUT_MS = 20000;

const getAuthRedirectUrl = (): string =>
  Platform.OS === 'web' && typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : 'splityourtrip://';

const formatAuthEmailError = (err: any, fallback: string): Error => {
  const rawMsg = String(err?.message || '').trim();
  const lower = rawMsg.toLowerCase();
  const code = String(err?.code || '').toLowerCase();

  if (
    rawMsg === '{}' ||
    lower.includes('network request failed') ||
    lower.includes('failed to fetch') ||
    lower.includes('network error') ||
    err?.status === 503 ||
    err?.name === 'AuthRetryableFetchError'
  ) {
    return new Error('Network error. Please check your internet connection and try again.');
  }

  if (
    code === 'over_email_send_rate_limit' ||
    lower.includes('rate limit') ||
    lower.includes('only request this after') ||
    err?.status === 429
  ) {
    const secMatch = rawMsg.match(/(\d+)\s*seconds?/i);
    if (secMatch) {
      return new Error(`Please wait ${secMatch[1]} seconds before requesting another email.`);
    }
    if (lower.includes('email rate limit exceeded')) {
      return new Error('Too many emails sent recently. Please wait a few minutes and try again.');
    }
    return new Error('Please wait 60 seconds before requesting another email.');
  }

  return new Error(rawMsg || fallback);
};

// Tracks a recovery OTP already verified during the current reset attempt so
// retrying after a password-policy error doesn't fail on a single-use token.
let verifiedRecoveryAttempt: { email: string; otp: string; verifiedAt: number } | null = null;

// Helper to guard any promise with a fast timeout
const withTimeout = <T>(promise: PromiseLike<T>, ms = 6000): Promise<T> =>
  Promise.race([
    Promise.resolve(promise),
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error('Request timed out. Please check your network and try again.')), ms)
    ),
  ]);

// Helpers to cleanly isolate and synchronize user data across accounts
const resetUserStores = () => {
  try {
    const { useTripStore } = require('../trips/useTripStore');
    useTripStore.getState().clearTripStore();
  } catch {}
  try {
    const { useContactsStore } = require('../contacts/useContactsStore');
    useContactsStore.getState().clearContacts();
  } catch {}
};

const syncUserData = async (userId: string) => {
  try {
    // Immediately fetch live profile (including avatar_url) from Supabase
    await useAuthStore.getState().fetchProfile(userId);
  } catch {}
  try {
    const { useTripStore } = require('../trips/useTripStore');
    const authState = useAuthStore.getState();
    const userPhone = authState.profile?.phone_number || (authState.user as any)?.phone || (authState.user as any)?.user_metadata?.phone_number;
    if (userPhone && userId) {
      await useTripStore.getState().claimUnlinkedSplits(userId, userPhone);
    }
    await useTripStore.getState().fetchTrips(userId);
  } catch {}
  try {
    const { useContactsStore } = require('../contacts/useContactsStore');
    useContactsStore.getState().initContacts(true);
  } catch {}
  try {
    const { registerForPushNotificationsAsync } = require('../../services/pushNotificationService');
    registerForPushNotificationsAsync(userId).catch(() => {});
  } catch {}
};

const isValidUUID = (str?: string | null): boolean => {
  if (!str) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(str);
};

export function decodeBase64ToUint8Array(base64Str: string): Uint8Array {
  const clean = base64Str.replace(/^data:image\/[a-zA-Z0-9+]+;base64,/, '').replace(/[\r\n\s]/g, '');
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let bufferLength = Math.floor(clean.length * 0.75);
  if (clean.endsWith('==')) bufferLength -= 2;
  else if (clean.endsWith('=')) bufferLength -= 1;
  const bytes = new Uint8Array(Math.max(0, bufferLength));
  let p = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const encoded1 = chars.indexOf(clean[i]);
    const encoded2 = chars.indexOf(clean[i + 1]);
    const encoded3 = chars.indexOf(clean[i + 2]);
    const encoded4 = chars.indexOf(clean[i + 3]);
    if (encoded1 === -1 || encoded2 === -1) break;
    bytes[p++] = (encoded1 << 2) | (encoded2 >> 4);
    if (encoded3 !== -1 && encoded3 !== 64 && p < bytes.length) {
      bytes[p++] = ((encoded2 & 15) << 4) | (encoded3 >> 2);
    }
    if (encoded4 !== -1 && encoded4 !== 64 && p < bytes.length) {
      bytes[p++] = ((encoded3 & 3) << 6) | (encoded4 & 63);
    }
  }
  return bytes.subarray(0, p);
}

export function decodeBase64ToArrayBuffer(base64Str: string): ArrayBuffer {
  const bytes = decodeBase64ToUint8Array(base64Str);
  const ab = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(ab).set(bytes);
  return ab;
}


function parseAuthUrlParams(url: string): Record<string, string> {
  const params: Record<string, string> = {};
  if (!url) return params;

  try {
    const parts = url.split(/[?#]/);
    for (let i = 1; i < parts.length; i++) {
      const part = parts[i];
      if (!part) continue;
      const searchParams = new URLSearchParams(part);
      searchParams.forEach((value, key) => {
        params[key] = value;
      });
    }
  } catch (e) {
    console.log('Error parsing auth URL params:', e);
  }

  return params;
}

// Global in-flight lock and cache for PKCE auth codes to prevent duplicate single-use exchange race conditions
let inFlightAuthPromise: Promise<{ success: boolean; error: Error | null }> | null = null;
let lastHandledAuthCode: string | null = null;
let lastHandledAuthCodeTime = 0;
const profileFetchTimestamps: Record<string, number> = {};
const profileFetchInFlight: Record<string, Promise<Profile | null> | undefined> = {};
const PROFILE_FETCH_COOLDOWN_MS = 20000;

interface AuthState {
  user: { id: string; email?: string } | null;
  profile: Profile | null;
  isLoading: boolean;
  isConfigured: boolean;
  initialize: () => Promise<void>;
  fetchProfile: (userId?: string, forceRefresh?: boolean) => Promise<Profile | null>;
  signInWithPassword: (email: string, password: string) => Promise<{ error: Error | null }>;
  sendPasswordResetEmail: (email: string) => Promise<{ error: Error | null }>;
  resetPasswordWithOtp: (email: string, otp: string, newPassword: string) => Promise<{ error: Error | null }>;
  signUpWithPassword: (
    email: string,
    password: string,
    fullName: string,
    phoneNumber?: string,
    currency?: string,
    country?: string
  ) => Promise<{ error: Error | null; sessionActive: boolean }>;
  signInWithGoogle: () => Promise<{ error: Error | null }>;
  handleAuthUrl: (url: string) => Promise<{ success: boolean; error: Error | null }>;
  verifyOtp: (email: string, token: string) => Promise<{ error: Error | null }>;
  resendVerification: (email: string) => Promise<{ error: Error | null }>;
  signInWithEmail: (email: string) => Promise<{ error: Error | null }>;
  signOut: () => Promise<void>;
  updateProfile: (updates: {
    full_name?: string;
    name?: string;
    avatar_url?: string | null;
    upi_id?: string;
    phone_number?: string;
    currency?: string;
    country?: string;
  }) => Promise<{ error: Error | null }>;
  ensureProfile: (userId: string, nameFallback?: string) => Promise<Profile | null>;
  lastLoginAt: number | null;
  recordLoginTimestamp: (ts?: number) => void;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  profile: null,
  lastLoginAt: null,
  isLoading: true,
  isConfigured: isSupabaseConfigured,

  recordLoginTimestamp: (ts?: number) => {
    const now = ts || Date.now();
    set({ lastLoginAt: now });
    AppStorage.setItem('@splityourtrip_last_login_at', String(now)).catch(() => {});
  },

  fetchProfile: async (userId?: string, forceRefresh = false) => {
    try {
      const targetUserId = userId || get().user?.id || get().profile?.id;
      if (!targetUserId || !isValidUUID(targetUserId)) {
        return get().profile;
      }

      if (!forceRefresh) {
        const lastFetched = profileFetchTimestamps[targetUserId] || 0;
        if (
          Date.now() - lastFetched < PROFILE_FETCH_COOLDOWN_MS &&
          get().profile?.id === targetUserId
        ) {
          return get().profile;
        }
        const existing = profileFetchInFlight[targetUserId];
        if (existing) return existing;
      }

      if (isSupabaseConfigured) {
        const task = (async (): Promise<Profile | null> => {
          profileFetchTimestamps[targetUserId] = Date.now();
          let profileRow: any = null;
          try {
            const { data } = await supabase
              .from('profiles')
              .select('*')
              .eq('id', targetUserId)
              .maybeSingle();
            if (data) profileRow = data;
          } catch {}

          if (!profileRow) {
            try {
              const { data } = await supabase
                .from('profiles')
                .select('*')
                .eq('id', targetUserId)
                .maybeSingle();
              if (data) profileRow = data;
            } catch {}
          }

          if (profileRow && get().user?.id === targetUserId) {
            const resolvedCurrency = profileRow.currency || get().profile?.currency || 'INR';
            if (resolvedCurrency) {
              await setUserCurrencyPreference(resolvedCurrency);
            }

            const updatedProfile: Profile = {
              id: targetUserId,
              full_name: profileRow.full_name || profileRow.name || get().profile?.full_name || 'Traveler',
              name: profileRow.name || profileRow.full_name || get().profile?.name || 'Traveler',
              avatar_url: profileRow.avatar_url || null,
              phone_number: profileRow.phone_number || null,
              currency: resolvedCurrency,
              country: profileRow.country || get().profile?.country || 'India',
              upi_id: profileRow.upi_id || '',
              created_at: profileRow.created_at,
              updated_at: profileRow.updated_at,
            };

            try {
              await AppStorage.setItem(`@splityourtrip_user_profile_${targetUserId}`, JSON.stringify(updatedProfile));
              await AppStorage.setItem(
                '@splityourtrip_last_active_profile',
                JSON.stringify({ ...updatedProfile, email: get().user?.email })
              );
            } catch {}

            if (get().user?.id !== targetUserId) return get().profile;
            profileFetchTimestamps[targetUserId] = Date.now();
            set({ profile: updatedProfile });
            return updatedProfile;
          }

          return get().profile;
        })().finally(() => {
          delete profileFetchInFlight[targetUserId];
        });

        profileFetchInFlight[targetUserId] = task;
        return task;
      }

      return get().profile;
    } catch (e) {
      console.warn('fetchProfile notice:', e);
      return get().profile;
    }
  },

  ensureProfile: async (userId: string, nameFallback?: string) => {
    try {
      // 0. Check cached local profile first
      let cachedProfile: Profile | null = null;
      try {
        const raw = await AppStorage.getItem(`@splityourtrip_user_profile_${userId}`);
        if (raw) {
          cachedProfile = JSON.parse(raw);
        }
      } catch {}

      // 1. Fetch live record in profiles table
      let dbProfile: any = null;
      if (isSupabaseConfigured && isValidUUID(userId)) {
        try {
          const { data } = await supabase
            .from('profiles')
            .select('*')
            .eq('id', userId)
            .maybeSingle();
          if (data) dbProfile = data;
        } catch {}

        if (!dbProfile) {
          try {
            const { data } = await supabase
              .from('profiles')
              .select('*')
              .eq('id', userId)
              .maybeSingle();
            if (data) dbProfile = data;
          } catch {}
        }
      }

      // 2. Fetch user metadata from active auth user session ONLY if dbProfile was not found in database
      let metaName = nameFallback;
      let metaAvatar: string | null = null;
      let metaPhone: string | null = null;
      let metaCurrency: string | null = null;

      if (!dbProfile) {
        try {
          const { data: authData } = await supabase.auth.getUser();
          if (authData?.user?.id === userId) {
            metaName =
              authData.user.user_metadata?.full_name ||
              authData.user.user_metadata?.name ||
              metaName ||
              authData.user.email?.split('@')[0];
            metaAvatar = authData.user.user_metadata?.avatar_url || authData.user.user_metadata?.picture || null;
            metaPhone = authData.user.user_metadata?.phone_number || authData.user.phone || null;
            metaCurrency = authData.user.user_metadata?.currency || null;
          }
        } catch (e) {}
      }

      const resolvedName =
        dbProfile?.full_name ||
        dbProfile?.name ||
        cachedProfile?.full_name ||
        cachedProfile?.name ||
        metaName ||
        'Traveler';

      let resolvedAvatar =
        (dbProfile?.avatar_url && dbProfile.avatar_url.trim() !== '')
          ? dbProfile.avatar_url
          : (cachedProfile?.avatar_url && cachedProfile.avatar_url.trim() !== '')
          ? cachedProfile.avatar_url
          : metaAvatar || null;

      if (resolvedAvatar && (resolvedAvatar.startsWith('file:') || resolvedAvatar.startsWith('content:'))) {
        if (dbProfile?.avatar_url && dbProfile.avatar_url.startsWith('http')) {
          resolvedAvatar = dbProfile.avatar_url;
        } else if (metaAvatar && (metaAvatar.startsWith('http') || metaAvatar.startsWith('data:'))) {
          resolvedAvatar = metaAvatar;
        }
      }

      const resolvedPhone =
        (dbProfile?.phone_number !== undefined && dbProfile?.phone_number !== null)
          ? dbProfile.phone_number
          : (cachedProfile?.phone_number !== undefined && cachedProfile?.phone_number !== null)
          ? cachedProfile.phone_number
          : metaPhone || null;

      const resolvedCurrency =
        dbProfile?.currency ||
        cachedProfile?.currency ||
        metaCurrency ||
        (await getUserCurrencyPreference()) ||
        'INR';

      const resolvedUpiId =
        (dbProfile?.upi_id !== undefined && dbProfile?.upi_id !== null)
          ? dbProfile.upi_id
          : cachedProfile?.upi_id || '';

      const resolvedCountry =
        dbProfile?.country ||
        cachedProfile?.country ||
        'India';

      if (resolvedCurrency) {
        await setUserCurrencyPreference(resolvedCurrency);
      }

      // ONLY insert if the profile does not exist in DB yet!
      // NEVER overwrite an existing profile during read!
      if (isSupabaseConfigured && isValidUUID(userId) && !dbProfile) {
        try {
          await supabase.from('profiles').insert({
            id: userId,
            full_name: resolvedName,
            name: resolvedName,
            avatar_url: resolvedAvatar,
            phone_number: resolvedPhone,
            currency: resolvedCurrency,
            country: resolvedCountry,
            upi_id: resolvedUpiId,
          });
        } catch (e) {
          console.log('Initial profile insert notice:', e);
        }
      }

      const enriched: Profile = {
        id: userId,
        full_name: resolvedName,
        name: resolvedName,
        avatar_url: resolvedAvatar,
        phone_number: resolvedPhone,
        currency: resolvedCurrency,
        country: resolvedCountry,
        upi_id: resolvedUpiId,
        created_at: dbProfile?.created_at || cachedProfile?.created_at,
        updated_at: dbProfile?.updated_at || cachedProfile?.updated_at,
      };

      try {
        await AppStorage.setItem(`@splityourtrip_user_profile_${userId}`, JSON.stringify(enriched));
        await AppStorage.setItem(
          '@splityourtrip_last_active_profile',
          JSON.stringify({ ...enriched, email: get().user?.email })
        );
      } catch {}

      return enriched;
    } catch (e) {
      console.warn('ensureProfile warning:', e);
      return { id: userId, full_name: nameFallback || 'Traveler', name: nameFallback || 'Traveler', avatar_url: null };
    }
  },

  initialize: async () => {
    if (!isSupabaseConfigured) {
      set({ isLoading: false, isConfigured: false });
      return;
    }

    try {
      // Only hydrate the cache belonging to the restored Supabase session.
      const { data: { session } } = await supabase.auth.getSession();
      if (get().user?.id !== session?.user?.id) resetUserStores();
      activateAccount(session?.user?.id);
      try {
        const lastProfileRaw = await AppStorage.getItem('@splityourtrip_last_active_profile');
        if (lastProfileRaw) {
          const cached = JSON.parse(lastProfileRaw);
          if (cached?.id && cached.id === session?.user?.id && isValidUUID(cached.id)) {
            set({
              user: { id: cached.id, email: cached.email } as any,
              profile: cached,
              isLoading: false,
            });
            const { useTripStore } = require('../trips/useTripStore');
            useTripStore.getState().fetchTrips(cached.id);
          }
        }
      } catch {}


      if (session?.user) {
        const profile = await get().ensureProfile(
          session.user.id,
          session.user.user_metadata?.full_name ||
          session.user.user_metadata?.name ||
          session.user.email?.split('@')[0]
        );

        set({
          user: session.user,
          profile,
          isLoading: false,
        });

        // Immediately fetch full profile with avatar from Supabase
        get().fetchProfile(session.user.id).catch(() => {});

        // Trigger background data & trips fetch immediately on cold start (non-blocking)
        syncUserData(session.user.id).catch(() => {});

        // Restore or initialize login timestamp for session-based welcome greeting
        try {
          const lastLoginRaw = await AppStorage.getItem('@splityourtrip_last_login_at');
          if (lastLoginRaw) {
            set({ lastLoginAt: Number(lastLoginRaw) });
          } else {
            const now = Date.now();
            set({ lastLoginAt: now });
            AppStorage.setItem('@splityourtrip_last_login_at', String(now)).catch(() => {});
          }
        } catch {}
      } else {
        set({ user: null, profile: null, isLoading: false });
      }

      // Listen to auth changes - ONLY reset when explicitly signed out!
      supabase.auth.onAuthStateChange(async (event, session) => {
        const prevUser = get().user;
        const newUser = session?.user;
        activateAccount(newUser?.id);

        if (event === 'SIGNED_OUT') {
          resetUserStores();
          try {
            await AppStorage.removeItem('@splityourtrip_last_active_profile');
            await AppStorage.removeItem('@splityourtrip_last_login_at');
          } catch {}
          set({ user: null, profile: null, lastLoginAt: null, isLoading: false });
          return;
        }

        if (event === 'SIGNED_IN') {
          const now = Date.now();
          set({ lastLoginAt: now });
          AppStorage.setItem('@splityourtrip_last_login_at', String(now)).catch(() => {});
        }

        if (newUser) {
          if (!prevUser || prevUser.id !== newUser.id) {
            resetUserStores();
          }

          const existingProfile = get().profile;
          const fallbackName =
            newUser.user_metadata?.full_name ||
            newUser.user_metadata?.name ||
            newUser.email?.split('@')[0] ||
            'Traveler';

          const immediateProfile: Profile =
            existingProfile && existingProfile.id === newUser.id
              ? existingProfile
              : {
                  id: newUser.id,
                  full_name: fallbackName,
                  name: fallbackName,
                  avatar_url: null,
                };

          set({
            user: newUser,
            profile: immediateProfile,
            isLoading: false,
          });

          // Background non-blocking sync
          get().ensureProfile(newUser.id, fallbackName).then(enriched => {
            if (enriched && get().user?.id === newUser.id) set({ profile: enriched });
          }).catch(() => {});
          syncUserData(newUser.id).catch(() => {});
        }
      });

      // Check initial deep link URL if app was opened via redirect from cold start
      try {
        const initialUrl = await Linking.getInitialURL();
        if (initialUrl && initialUrl.startsWith('splityourtrip:')) {
          await get().handleAuthUrl(initialUrl);
        }
      } catch (e) {
        console.log('Initial URL check notice:', e);
      }

      // Also listen to incoming deep links while app is active
      Linking.addEventListener('url', async event => {
        if (event.url && event.url.startsWith('splityourtrip:')) {
          await get().handleAuthUrl(event.url);
        }
      });
    } catch {
      set({ isLoading: false });
    }
  },

  signInWithPassword: async (email: string, password: string) => {
    if (!isSupabaseConfigured) {
      return { error: new Error('Supabase is not configured yet.') };
    }
    const cleanEmail = email.trim().toLowerCase();
    let res: any;
    try {
      res = await withTimeout(
        supabase.auth.signInWithPassword({
          email: cleanEmail,
          password,
        }),
        15000
      );
    } catch (e: any) {
      return { error: formatAuthEmailError(e, 'Login request timed out. Please check your connection.') };
    }

    const { data, error } = res;
    if (error) {
      return { error: formatAuthEmailError(error, 'Sign in failed. Please check your credentials.') };
    }

    if (data?.user) {
      const prevUser = get().user;
      if (!prevUser || prevUser.id !== data.user.id) {
        resetUserStores();
      }

      let quickProfile: Profile | null = null;
      try {
        const raw = await AppStorage.getItem(`@splityourtrip_user_profile_${data.user.id}`);
        if (raw) quickProfile = JSON.parse(raw);
      } catch {}

      const fallbackName =
        data.user.user_metadata?.full_name ||
        data.user.user_metadata?.name ||
        data.user.email?.split('@')[0] ||
        'Traveler';

      const initialProfile = quickProfile || {
        id: data.user.id,
        full_name: fallbackName,
        name: fallbackName,
        avatar_url: null,
      };

      set({ user: data.user, profile: initialProfile, isLoading: false });
      get().recordLoginTimestamp();

      // Background non-blocking sync
      get().ensureProfile(data.user.id, fallbackName).catch(() => {});
      syncUserData(data.user.id).catch(() => {});
    }

    return { error: null };
  },

  sendPasswordResetEmail: async (email: string) => {
    if (!isSupabaseConfigured) {
      return { error: new Error('Supabase is not configured yet.') };
    }
    const cleanEmail = email.trim().toLowerCase();
    verifiedRecoveryAttempt = null;
    try {
      // Dispatch recovery email without enumerating registered accounts.
      const { error } = await withTimeout(
        supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: getAuthRedirectUrl(),
        }),
        SMTP_REQUEST_TIMEOUT_MS
      );
      if (error) {
        return { error: formatAuthEmailError(error, 'Failed to send recovery email. Please try again.') };
      }
      return { error: null };
    } catch (e: any) {
      return { error: formatAuthEmailError(e, 'Failed to send recovery email. Please check your connection.') };
    }
  },

  resetPasswordWithOtp: async (email: string, otp: string, newPassword: string) => {
    if (!isSupabaseConfigured) {
      return { error: new Error('Supabase is not configured yet.') };
    }
    const cleanEmail = email.trim().toLowerCase();
    const cleanOtp = otp.trim().replace(/[^0-9a-zA-Z]/g, '');
    try {
      let verifiedUser: any = null;
      const alreadyVerified =
        verifiedRecoveryAttempt &&
        verifiedRecoveryAttempt.email === cleanEmail &&
        verifiedRecoveryAttempt.otp === cleanOtp &&
        Date.now() - verifiedRecoveryAttempt.verifiedAt < 15 * 60 * 1000;

      if (alreadyVerified) {
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session?.user?.email?.toLowerCase() === cleanEmail) {
          verifiedUser = sessionData.session.user;
        }
      }

      if (!verifiedUser) {
        // 1. Verify OTP with recovery type (supports 6 to 10 digits)
        const { data, error: verifyError } = await withTimeout(
          supabase.auth.verifyOtp({
            email: cleanEmail,
            token: cleanOtp,
            type: 'recovery',
          }),
          AUTH_ACTION_TIMEOUT_MS
        );

        if (verifyError) {
          return { error: formatAuthEmailError(verifyError, 'Invalid or expired recovery code.') };
        }
        verifiedUser = data?.user || null;
        verifiedRecoveryAttempt = { email: cleanEmail, otp: cleanOtp, verifiedAt: Date.now() };
      }

      // 2. Session is now active, update user password
      const { data: updateData, error: updateError } = await withTimeout(
        supabase.auth.updateUser({
          password: newPassword,
        }),
        AUTH_ACTION_TIMEOUT_MS
      );

      if (updateError) {
        return { error: formatAuthEmailError(updateError, 'Failed to update password.') };
      }

      verifiedRecoveryAttempt = null;
      const activeUser = updateData?.user || verifiedUser;

      if (activeUser) {
        const fallbackName =
          activeUser.user_metadata?.full_name ||
          activeUser.user_metadata?.name ||
          activeUser.email?.split('@')[0] ||
          'Traveler';

        set({
          user: activeUser,
          profile: {
            id: activeUser.id,
            full_name: fallbackName,
            name: fallbackName,
            avatar_url: null,
          },
          isLoading: false,
        });
        get().recordLoginTimestamp();

        get().ensureProfile(activeUser.id, fallbackName).catch(() => {});
        syncUserData(activeUser.id).catch(() => {});
      }

      return { error: null };
    } catch (e: any) {
      return { error: formatAuthEmailError(e, 'Password reset failed. Please check your code and try again.') };
    }
  },

  signUpWithPassword: async (
    email: string,
    password: string,
    fullName: string,
    phoneNumber?: string,
    currency?: string,
    country?: string
  ) => {
    if (!isSupabaseConfigured) {
      return { error: new Error('Supabase is not configured yet.'), sessionActive: false };
    }

    if (currency) {
      await setUserCurrencyPreference(currency);
    }

    const cleanEmail = email.trim().toLowerCase();
    let res: any;
    try {
      res = await withTimeout(
        supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: {
            emailRedirectTo: getAuthRedirectUrl(),
            data: {
              full_name: fullName.trim(),
              name: fullName.trim(),
              phone_number: phoneNumber?.trim() || null,
              currency: currency || 'INR',
              country: country || 'India',
            },
          },
        }),
        SMTP_REQUEST_TIMEOUT_MS
      );
    } catch (e: any) {
      return {
        error: formatAuthEmailError(e, 'Could not create account. Please check your connection.'),
        sessionActive: false,
      };
    }

    const { data, error } = res;

    if (error) {
      return { error: formatAuthEmailError(error, 'Sign up failed. Please try again.'), sessionActive: false };
    }

    if (data?.user && data.user.identities && data.user.identities.length === 0) {
      return {
        error: new Error('An account with this email already exists. Please switch to "Sign In" and enter your password.'),
        sessionActive: false,
      };
    }

    if (data?.session && data?.user) {
      const prevUser = get().user;
      if (!prevUser || prevUser.id !== data.user.id) {
        resetUserStores();
      }
      const profile = await get().ensureProfile(data.user.id, fullName);
      set({ user: data.user, profile, isLoading: false });
      get().recordLoginTimestamp();
      syncUserData(data.user.id).catch(() => {});
      return { error: null, sessionActive: true };
    }

    return { error: null, sessionActive: false };
  },

  handleAuthUrl: async (url: string) => {
    if (!url) return { success: false, error: new Error('Empty redirect URL') };

    const params = parseAuthUrlParams(url);

    if (params.error || params.error_description) {
      const msg = params.error_description || params.error || 'Authentication failed';
      return { success: false, error: new Error(decodeURIComponent(msg.replace(/\+/g, ' '))) };
    }

    // 1. PKCE Authorization Code Exchange with concurrency lock and deduplication
    if (params.code) {
      const authCode = params.code;

      // Deduplication: if this exact code was successfully handled within the last 20 seconds, succeed immediately
      if (lastHandledAuthCode === authCode && Date.now() - lastHandledAuthCodeTime < 20000) {
        const currentUser = get().user;
        if (currentUser) {
          return { success: true, error: null };
        }
        const { data: sData } = await supabase.auth.getSession();
        if (sData?.session?.user) {
          const profile = await get().ensureProfile(
            sData.session.user.id,
            sData.session.user.user_metadata?.full_name || sData.session.user.user_metadata?.name
          );
          set({ user: sData.session.user, profile, isLoading: false });
          return { success: true, error: null };
        }
      }

      // If an exchange for this code is already in flight across any listener, reuse the same promise
      if (inFlightAuthPromise) {
        return inFlightAuthPromise;
      }

      inFlightAuthPromise = (async () => {
        try {
          const { data: exData, error: exError } = await supabase.auth.exchangeCodeForSession(authCode);

          if (exError) {
            console.warn('PKCE exchange notice:', exError.message);
            // Polling fallback: if code exchange returned an error (e.g. invalid flow state or already used),
            // poll for active session up to 8 times (2 seconds total) in case another handler or Supabase completed it
            for (let i = 0; i < 8; i++) {
              const { data: sData } = await supabase.auth.getSession();
              if (sData?.session?.user) {
                lastHandledAuthCode = authCode;
                lastHandledAuthCodeTime = Date.now();
                const prevUser = get().user;
                if (!prevUser || prevUser.id !== sData.session.user.id) {
                  resetUserStores();
                }
                const profile = await get().ensureProfile(
                  sData.session.user.id,
                  sData.session.user.user_metadata?.full_name || sData.session.user.user_metadata?.name
                );
                set({ user: sData.session.user, profile, isLoading: false });
                syncUserData(sData.session.user.id).catch(() => {});
                return { success: true, error: null };
              }
              await new Promise(r => setTimeout(r, 250));
            }

            if (!params.access_token) {
              return { success: false, error: new Error(exError.message) };
            }
          } else if (exData?.user) {
            lastHandledAuthCode = authCode;
            lastHandledAuthCodeTime = Date.now();
            const prevUser = get().user;
            if (!prevUser || prevUser.id !== exData.user.id) {
              resetUserStores();
            }
            const profile = await get().ensureProfile(
              exData.user.id,
              exData.user.user_metadata?.full_name || exData.user.user_metadata?.name
            );
            set({ user: exData.user, profile, isLoading: false });
            syncUserData(exData.user.id).catch(() => {});
            return { success: true, error: null };
          }
        } finally {
          inFlightAuthPromise = null;
        }

        return { success: false, error: new Error('Could not establish session from code') };
      })();

      return inFlightAuthPromise;
    }

    // 2. Direct Token Set (Implicit Flow)
    if (params.access_token) {
      const { data: sData, error: sError } = await supabase.auth.setSession({
        access_token: params.access_token,
        refresh_token: params.refresh_token || '',
      });
      if (sError) return { success: false, error: new Error(sError.message) };
      if (sData?.user) {
        const prevUser = get().user;
        if (!prevUser || prevUser.id !== sData.user.id) {
          resetUserStores();
        }
        const profile = await get().ensureProfile(
          sData.user.id,
          sData.user.user_metadata?.full_name || sData.user.user_metadata?.name
        );
        set({ user: sData.user, profile, isLoading: false });
        syncUserData(sData.user.id).catch(() => {});
        return { success: true, error: null };
      }
    }

    // 3. Fallback: check if session is already established
    const { data: curSession } = await supabase.auth.getSession();
    if (curSession?.session?.user) {
      const prevUser = get().user;
      if (!prevUser || prevUser.id !== curSession.session.user.id) {
        resetUserStores();
      }
      const profile = await get().ensureProfile(
        curSession.session.user.id,
        curSession.session.user.user_metadata?.full_name || curSession.session.user.user_metadata?.name
      );
      set({ user: curSession.session.user, profile, isLoading: false });
      syncUserData(curSession.session.user.id).catch(() => {});
      return { success: true, error: null };
    }

    return { success: false, error: new Error('No authentication tokens found in redirect URL') };
  },

  signInWithGoogle: async () => {
    if (!isSupabaseConfigured) {
      return { error: new Error('Supabase is not configured yet.') };
    }

    try {
      // 1. Native Google Account Chooser on Android (or iOS with iosClientId)
      if (isGoogleSigninAvailable && GoogleSignin && (Platform.OS === 'android' || (Platform.OS === 'ios' && process.env.EXPO_PUBLIC_GOOGLE_IOS_CLIENT_ID))) {
        try {
          await GoogleSignin.hasPlayServices({ showPlayServicesUpdateDialog: true });

          // Clear any cached credentials so account picker popup is always presented
          try {
            await GoogleSignin.signOut();
          } catch {}

          const signInRes = await GoogleSignin.signIn();

          if (signInRes.type === 'cancelled') {
            return { error: new Error('Google Sign-In was cancelled') };
          }

          const idToken = signInRes.data?.idToken || (signInRes as any).idToken;
          if (!idToken) {
            console.log('[Native Google Sign-In] Google did not return ID token, smoothly continuing to browser OAuth...');
          } else {
            // Directly authenticate with Supabase using the Google ID Token (no browser redirects!)
            const { data: sData, error: sErr } = await supabase.auth.signInWithIdToken({
              provider: 'google',
              token: idToken,
            });

            if (sErr) {
              console.log('[Native Google Sign-In] Supabase signInWithIdToken notice:', sErr.message, '- falling back to browser OAuth...');
            } else if (sData?.user) {
              const u = sData.user;
              const prevUser = get().user;
              if (!prevUser || prevUser.id !== u.id) {
                resetUserStores();
              }

              const googlePhoto =
                signInRes.data?.user?.photo ||
                u.user_metadata?.avatar_url ||
                u.user_metadata?.picture ||
                null;
              const googlePhone =
                (u as any).phone ||
                u.user_metadata?.phone_number ||
                u.user_metadata?.phone ||
                null;

              const profile = await get().ensureProfile(
                u.id,
                u.user_metadata?.full_name ||
                  u.user_metadata?.name ||
                  signInRes.data?.user?.name ||
                  'Traveler'
              );

              // Sync avatar or phone number to user profile if available
              if (profile && (googlePhoto || googlePhone)) {
                const updates: any = {};
                if (!profile.avatar_url && googlePhoto) updates.avatar_url = googlePhoto;
                if (!profile.phone_number && googlePhone) updates.phone_number = googlePhone;
                if (Object.keys(updates).length > 0) {
                  await get().updateProfile(updates);
                }
              }

              set({ user: u, profile: get().profile || profile, isLoading: false });
              syncUserData(u.id).catch(() => {});
              return { error: null };
            }
          }
        } catch (nativeErr: any) {
          console.warn('Native Google Sign-In notice:', nativeErr?.message || nativeErr);
          const isCancel =
            nativeErr?.code === statusCodes.SIGN_IN_CANCELLED ||
            nativeErr?.code === '12501' ||
            nativeErr?.message?.toLowerCase().includes('cancel') ||
            nativeErr?.type === 'cancelled';
          if (isCancel) {
            return { error: new Error('Google Sign-In was cancelled') };
          }
          if (nativeErr?.code === statusCodes.IN_PROGRESS) {
            return { error: new Error('Google Sign-In is already in progress') };
          }
          // On any other native error (e.g. statusCodes.DEVELOPER_ERROR 10 / keystore mismatch),
          // smoothly fall back to the universal browser OAuth flow below!
          console.log('[Native Google Sign-In] Native attempt unsuccessful, proceeding to universal OAuth fallback...');
        }
      }

      // 2. Web or fallback: Universal Browser OAuth with PKCE
      const redirectUrl = 'splityourtrip://';

      if (Platform.OS === 'web') {
        const { error } = await supabase.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: window.location.origin,
          },
        });
        if (error) return { error: new Error(error.message) };
        return { error: null };
      }

      const { data, error } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: redirectUrl,
          skipBrowserRedirect: true,
        },
      });

      if (error) return { error: new Error(error.message) };
      if (!data?.url) return { error: new Error('Could not generate Google sign-in URL.') };

      // Set up deep link listener in case Android handles the redirect via native Intent
      let capturedUrl: string | null = null;
      const urlSubscription = Linking.addEventListener('url', event => {
        if (
          event.url &&
          (event.url.startsWith('splityourtrip:') ||
            event.url.includes('access_token=') ||
            event.url.includes('code='))
        ) {
          capturedUrl = event.url;
          try {
            WebBrowser.dismissBrowser();
          } catch {}
        }
      });

      try {
        const res = await WebBrowser.openAuthSessionAsync(data.url, redirectUrl);

        let finalUrl = res.type === 'success' && res.url ? res.url : capturedUrl;

        // Poll for capturedUrl, initial URL, or already active session (essential on Android Custom Tabs)
        const startWait = Date.now();
        while (!finalUrl && Date.now() - startWait < 4000) {
          if (capturedUrl) {
            finalUrl = capturedUrl;
            break;
          }
          try {
            const initialUrl = await Linking.getInitialURL();
            if (
              initialUrl &&
              (initialUrl.startsWith('splityourtrip:') ||
                initialUrl.includes('access_token=') ||
                initialUrl.includes('code='))
            ) {
              finalUrl = initialUrl;
              break;
            }
          } catch {}

          if (get().user) {
            return { error: null };
          }

          try {
            const { data: sData } = await supabase.auth.getSession();
            if (sData?.session?.user) {
              const u = sData.session.user;
              const prevUser = get().user;
              if (!prevUser || prevUser.id !== u.id) {
                resetUserStores();
              }
              const profile = await get().ensureProfile(
                u.id,
                u.user_metadata?.full_name || u.user_metadata?.name
              );
              set({ user: u, profile, isLoading: false });
              syncUserData(u.id).catch(() => {});
              return { error: null };
            }
          } catch {}

          await new Promise(resolve => setTimeout(resolve, 300));
        }

        if (finalUrl) {
          const authRes = await get().handleAuthUrl(finalUrl);
          if (authRes?.success) {
            return { error: null };
          }
        }

        // Before considering it failed, check if live session is already established
        if (get().user) {
          return { error: null };
        }

        for (let i = 0; i < 5; i++) {
          const { data: lastCheck } = await supabase.auth.getSession();
          if (lastCheck?.session?.user) {
            const u = lastCheck.session.user;
            const profile = await get().ensureProfile(
              u.id,
              u.user_metadata?.full_name || u.user_metadata?.name
            );
            set({ user: u, profile, isLoading: false });
            syncUserData(u.id).catch(() => {});
            return { error: null };
          }
          await new Promise(resolve => setTimeout(resolve, 200));
        }

        if (res.type === 'cancel' || res.type === 'dismiss') {
          return { error: new Error('Google Sign-In was cancelled') };
        }

        return { error: new Error('Could not complete Google Sign-In') };
      } finally {
        urlSubscription.remove();
      }
    } catch (err: any) {
      return { error: new Error(err?.message || 'Google Sign-In failed') };
    }
  },

  verifyOtp: async (email: string, token: string) => {
    if (!isSupabaseConfigured) {
      return { error: new Error('Supabase is not configured yet.') };
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanToken = token.trim().replace(/[^0-9a-zA-Z]/g, '');

    try {
      let verifiedUser: any = null;
      let lastError: any = null;

      for (const otpType of ['email', 'signup', 'magiclink'] as const) {
        const { data, error } = await withTimeout(
          supabase.auth.verifyOtp({
            email: cleanEmail,
            token: cleanToken,
            type: otpType,
          }),
          AUTH_ACTION_TIMEOUT_MS
        );
        if (!error && data?.user) {
          verifiedUser = data.user;
          lastError = null;
          break;
        }
        lastError = error;
      }

      if (lastError || !verifiedUser) {
        return { error: formatAuthEmailError(lastError, 'Invalid or expired verification code.') };
      }

      const prevUser = get().user;
      if (!prevUser || prevUser.id !== verifiedUser.id) {
        resetUserStores();
      }
      const profile = await get().ensureProfile(
        verifiedUser.id,
        verifiedUser.user_metadata?.full_name || verifiedUser.user_metadata?.name
      );
      set({ user: verifiedUser, profile, isLoading: false });
      get().recordLoginTimestamp();
      syncUserData(verifiedUser.id).catch(() => {});

      return { error: null };
    } catch (e: any) {
      return { error: formatAuthEmailError(e, 'Verification failed. Please try again.') };
    }
  },

  resendVerification: async (email: string) => {
    if (!isSupabaseConfigured) {
      return { error: new Error('Supabase is not configured yet.') };
    }
    const cleanEmail = email.trim().toLowerCase();
    try {
      const { error } = await withTimeout(
        supabase.auth.resend({
          type: 'signup',
          email: cleanEmail,
          options: {
            emailRedirectTo: getAuthRedirectUrl(),
          },
        }),
        SMTP_REQUEST_TIMEOUT_MS
      );
      return { error: error ? formatAuthEmailError(error, 'Failed to resend verification email.') : null };
    } catch (e: any) {
      return { error: formatAuthEmailError(e, 'Failed to resend verification email. Please check your connection.') };
    }
  },

  signInWithEmail: async (email: string) => {
    if (!isSupabaseConfigured) {
      return { error: new Error('Supabase is not configured yet.') };
    }
    const cleanEmail = email.trim().toLowerCase();
    try {
      const { error } = await withTimeout(
        supabase.auth.signInWithOtp({
          email: cleanEmail,
          options: {
            shouldCreateUser: true,
            emailRedirectTo: getAuthRedirectUrl(),
          },
        }),
        SMTP_REQUEST_TIMEOUT_MS
      );
      return { error: error ? formatAuthEmailError(error, 'Failed to send login email.') : null };
    } catch (e: any) {
      return { error: formatAuthEmailError(e, 'Failed to send login email. Please check your connection.') };
    }
  },

  signOut: async () => {
    verifiedRecoveryAttempt = null;
    const currentUserId = get().user?.id;
    if (currentUserId && isSupabaseConfigured) {
      try {
        await supabase.from('profiles').update({ push_token: null }).eq('id', currentUserId);
      } catch {}
    }
    resetUserStores();
    try {
      await clearAssistantData();
      await AppStorage.removeItem('@splityourtrip_last_active_profile');
      await AppStorage.removeItem('@splityourtrip_cached_contacts');
      await AppStorage.removeItem('@splityourtrip_last_login_at');
      await AppStorage.removeItemsByPrefix([
        // Keep unsynced details in the signed-out account's private namespace.
        '@splityourtrip_analyser_cached_',
      ]);
    } catch {}
    if (isSupabaseConfigured) {
      try {
        await supabase.auth.signOut();
      } catch (e) {
        console.warn('Sign out error:', e);
      }
    }
    set({ user: null, profile: null, lastLoginAt: null });
  },

  updateProfile: async updates => {
    let authUser = get().user;
    if (!authUser?.id) {
      try {
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.user?.id) {
          authUser = session.user;
          set({ user: session.user });
        }
      } catch {}
    }

    const currentProf = get().profile;
    const effectiveUserId =
      authUser?.id && isValidUUID(authUser.id)
        ? authUser.id
        : currentProf?.id && isValidUUID(currentProf.id)
        ? currentProf.id
        : 'guest-user';

    const newName = (updates.full_name || updates.name || currentProf?.name || currentProf?.full_name || 'Traveler').trim();
    const newPhone = updates.phone_number !== undefined ? updates.phone_number.trim() : (currentProf?.phone_number || '');
    const newCurrency = updates.currency || currentProf?.currency || 'INR';
    const newAvatar = updates.avatar_url !== undefined ? updates.avatar_url : (currentProf?.avatar_url || null);
    const newUpi = updates.upi_id !== undefined ? updates.upi_id.trim() : (currentProf?.upi_id || '');
    const newCountry = updates.country !== undefined ? updates.country : (currentProf?.country || '');

    if (newCurrency) {
      await setUserCurrencyPreference(newCurrency);
    }

    let cloudAvatar = newAvatar;

    // Remote sync to Supabase (explicitly awaited for reliable persistence)
    if (isSupabaseConfigured && isValidUUID(effectiveUserId)) {
      // 1. Storage upload if base64 or file
      if (newAvatar && (newAvatar.startsWith('data:image') || newAvatar.startsWith('file:') || newAvatar.startsWith('content:'))) {
        try {
          const { uploadImageToSupabase } = require('../../services/imageUpload');
          const ext = newAvatar.includes('image/png') ? 'png' : newAvatar.split('.').pop()?.split('?')[0] || 'jpg';
          const cleanExt = ext.length <= 4 ? ext.toLowerCase() : 'jpg';
          const fileName = `avatar_${effectiveUserId}_${Date.now()}.${cleanExt}`;
          const mime = cleanExt === 'png' ? 'image/png' : 'image/jpeg';
          const uploaded = await uploadImageToSupabase('avatars', `user_avatars/${fileName}`, newAvatar, mime);
          if (uploaded && !uploaded.startsWith('file:') && !uploaded.startsWith('content:')) {
            cloudAvatar = uploaded;
          }
        } catch (uploadErr) {
          console.error('Avatar storage upload error:', uploadErr);
        }
      }

      const dbAvatar = (cloudAvatar && cloudAvatar.startsWith('data:image'))
        ? (currentProf?.avatar_url && !currentProf?.avatar_url?.startsWith('data:image') ? currentProf?.avatar_url : null)
        : cloudAvatar;

      // 2. Direct upsert to Supabase profiles table
      try {
        const payload = {
          id: effectiveUserId,
          full_name: newName,
          name: newName,
          avatar_url: dbAvatar,
          phone_number: newPhone,
          currency: newCurrency,
          country: newCountry,
          upi_id: newUpi,
          updated_at: new Date().toISOString(),
        };

        const { error: dbErr } = await supabase
          .from('profiles')
          .upsert(payload, { onConflict: 'id' });

        if (dbErr) {
          console.error('Database profiles update error (admin):', dbErr.message);
          const { error: userErr } = await supabase
            .from('profiles')
            .upsert(payload, { onConflict: 'id' });
          if (userErr) {
            return { error: new Error(userErr.message || dbErr.message) };
          }
        }
      } catch (dbErr: any) {
        console.error('Database profiles update notice:', dbErr?.message);
        return { error: new Error(dbErr?.message || 'Failed to update database profile') };
      }

      // 3. Auth user metadata update & trips sync in background (non-blocking)
      (async () => {
        try {
          await supabase.auth.updateUser({
            data: {
              full_name: newName,
              name: newName,
              phone_number: newPhone,
              currency: newCurrency,
              country: newCountry,
              upi_id: newUpi,
              avatar_url: dbAvatar,
            },
          });
        } catch (authErr) {
          console.log('Auth user metadata update notice:', authErr);
        }

        if (newPhone) {
          try {
            const { useTripStore } = require('../trips/useTripStore');
            await useTripStore.getState().claimUnlinkedSplits(effectiveUserId, newPhone);
            await useTripStore.getState().fetchTrips(effectiveUserId);
          } catch {}
        }
      })();
    }

    const finalProfile: Profile = {
      ...(currentProf || { id: effectiveUserId, avatar_url: null }),
      ...updates,
      id: effectiveUserId,
      full_name: newName,
      name: newName,
      phone_number: newPhone,
      currency: newCurrency,
      avatar_url: cloudAvatar,
      upi_id: newUpi,
      country: newCountry,
      updated_at: new Date().toISOString(),
    };

    set({ profile: finalProfile });

    try {
      await AppStorage.setItem(
        `@splityourtrip_user_profile_${effectiveUserId}`,
        JSON.stringify(finalProfile)
      );
      await AppStorage.setItem(
        '@splityourtrip_last_active_profile',
        JSON.stringify(finalProfile)
      );
      if (effectiveUserId === 'guest-user') {
        await AppStorage.setItem('@splityourtrip_user_profile_guest', JSON.stringify(finalProfile));
      }
    } catch {}

    return { error: null };
  },
}));

useAuthStore.subscribe((next,previous)=>{
  if(next.user?.id===previous.user?.id)return;
  for(const k of Object.keys(profileFetchTimestamps))delete profileFetchTimestamps[k];
  for(const k of Object.keys(profileFetchInFlight))delete profileFetchInFlight[k];
  activateAccount(next.user?.id);
  try { require('../notifications/useNotificationStore').useNotificationStore.setState({notifications:[],unreadCount:0,activeToast:null}); } catch {}
  try { require('../settlements/useUpiPaymentStore').useUpiPaymentStore.setState({pendingPayment:null,showConfirmModal:false,isSubmitting:false}); } catch {}
});
