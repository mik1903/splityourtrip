import { Platform, Linking, Alert, NativeModules, NativeEventEmitter } from 'react-native';
import * as Application from 'expo-application';
import Constants from 'expo-constants';

export const CURRENT_APP_VERSION =
  Application.nativeApplicationVersion ||
  Constants.expoConfig?.version ||
  '1.0.88';
export const CURRENT_BUILD_NUMBER = Number(
  Application.nativeBuildVersion ||
  Constants.expoConfig?.android?.versionCode ||
  Constants.expoConfig?.ios?.buildNumber ||
  88
);

export const PLAY_STORE_PACKAGE = 'com.splityourtrip';
export const APP_STORE_ID = '6470000000'; // Target App Store App ID

export const PLAY_STORE_URL = `https://play.google.com/store/apps/details?id=${PLAY_STORE_PACKAGE}`;
export const PLAY_STORE_INTENT = `market://details?id=${PLAY_STORE_PACKAGE}`;

export const APP_STORE_URL = `https://apps.apple.com/app/splityourtrip/id${APP_STORE_ID}`;
export const APP_STORE_INTENT = `itms-apps://apps.apple.com/app/id${APP_STORE_ID}`;

export const GITHUB_REPO_OWNER = 'miku1113';
export const GITHUB_REPO_NAME = 'splityourtrip';
export const GITHUB_LATEST_RELEASE_URL = `https://api.github.com/repos/${GITHUB_REPO_OWNER}/${GITHUB_REPO_NAME}/releases/latest`;

/* -------------------------------------------------------------------------- */
/*                 Google Play Core Native In-App Updates Module               */
/* -------------------------------------------------------------------------- */

const { PlayUpdateModule } = NativeModules;
const playUpdateEmitter =
  Platform.OS === 'android' && PlayUpdateModule
    ? new NativeEventEmitter(PlayUpdateModule)
    : null;

export enum PlayUpdateAvailability {
  UNKNOWN = 0,
  UPDATE_NOT_AVAILABLE = 1,
  UPDATE_AVAILABLE = 2,
  DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS = 3,
}

export enum PlayInstallStatus {
  UNKNOWN = 0,
  PENDING = 1,
  DOWNLOADING = 2,
  INSTALLING = 3,
  INSTALLED = 4,
  FAILED = 5,
  CANCELED = 6,
  DOWNLOADED = 11,
}

export interface PlayUpdateCheckResult {
  updateAvailability: PlayUpdateAvailability;
  availableVersionCode: number;
  isFlexibleAllowed: boolean;
  isImmediateAllowed: boolean;
  installStatus: PlayInstallStatus;
  clientVersionStalenessDays?: number;
}

export interface AppUpdateInfo {
  isUpdateAvailable: boolean;
  isUpdateDownloaded?: boolean;
  source?: 'google_play' | 'app_store' | 'none';
  playStoreUpdate?: PlayUpdateCheckResult | null;
  currentVersion: string;
  currentBuildNumber: number;
  latestVersion: string;
  latestBuildNumber?: number;
  releaseTitle?: string;
  releaseNotes?: string;
  playStoreUrl: string;
  appStoreUrl: string;
  directApkUrl?: string | null;
  publishedAt?: string;
}

/**
 * Compare two semver-like strings. Returns:
 *  1 if v1 > v2
 * -1 if v1 < v2
 *  0 if v1 === v2
 */
export function compareVersions(v1: string, v2: string): number {
  const cleanV1 = v1.replace(/^v/i, '').split('-')[0].trim();
  const cleanV2 = v2.replace(/^v/i, '').split('-')[0].trim();

  const parts1 = cleanV1.split('.').map(p => parseInt(p, 10) || 0);
  const parts2 = cleanV2.split('.').map(p => parseInt(p, 10) || 0);

  const maxLen = Math.max(parts1.length, parts2.length);
  for (let i = 0; i < maxLen; i++) {
    const val1 = parts1[i] || 0;
    const val2 = parts2[i] || 0;
    if (val1 > val2) return 1;
    if (val1 < val2) return -1;
  }
  return 0;
}

/**
 * Parse version string and optional build number from release tag.
 */
export function parseReleaseTag(tag: string): { version: string; buildNumber?: number } {
  const cleaned = tag.replace(/^v/i, '').trim();
  const match = cleaned.match(/(\d+\.\d+\.\d+)(?:-(\d+))?/);
  if (match) {
    return {
      version: match[1],
      buildNumber: match[2] ? parseInt(match[2], 10) : undefined,
    };
  }
  return { version: cleaned };
}

/**
 * Check Google Play Core API directly on Android.
 */
export async function checkGooglePlayUpdate(): Promise<PlayUpdateCheckResult | null> {
  if (Platform.OS !== 'android' || !PlayUpdateModule?.checkPlayUpdate) {
    return null;
  }
  try {
    const result: PlayUpdateCheckResult = await PlayUpdateModule.checkPlayUpdate();
    return result;
  } catch (err) {
    console.log('[AppUpdateService] Google Play Core check skipped or failed:', err);
    return null;
  }
}

/**
 * Start official Google Play Native In-App Update flow (triggers native bottom sheet drawer).
 */
export async function startGooglePlayUpdate(isImmediate = false): Promise<string | null> {
  if (Platform.OS !== 'android' || !PlayUpdateModule?.startPlayUpdate) {
    return null;
  }
  try {
    const result: string = await PlayUpdateModule.startPlayUpdate(isImmediate);
    return result;
  } catch (err: any) {
    console.log('[AppUpdateService] startPlayUpdate failed:', err?.message || err);
    throw err;
  }
}

/**
 * Complete downloaded flexible update and restart the app.
 */
export async function completeGooglePlayUpdate(): Promise<boolean> {
  if (Platform.OS !== 'android' || !PlayUpdateModule?.completePlayUpdate) {
    return false;
  }
  try {
    return await PlayUpdateModule.completePlayUpdate();
  } catch (err) {
    console.warn('[AppUpdateService] completePlayUpdate error:', err);
    return false;
  }
}

let isInstallAlertVisible = false;

/**
 * Show system prompt to restart and finish installing a downloaded Google Play update.
 */
export function showUpdateReadyToInstallAlert(onComplete?: () => void): void {
  if (isInstallAlertVisible) return;
  isInstallAlertVisible = true;
  Alert.alert(
    'Update Ready to Install',
    'The new version of SplitYourTrip has been downloaded from Google Play. Restart the app now to finish updating.',
    [
      {
        text: 'Later',
        style: 'cancel',
        onPress: () => {
          isInstallAlertVisible = false;
        },
      },
      {
        text: 'Restart & Install',
        style: 'default',
        onPress: () => {
          isInstallAlertVisible = false;
          completeGooglePlayUpdate().catch(() => {});
          onComplete?.();
        },
      },
    ],
    {
      cancelable: true,
      onDismiss: () => {
        isInstallAlertVisible = false;
      },
    }
  );
}

/**
 * Listen for Google Play flexible update download completion.
 */
export function subscribeToPlayUpdateDownloaded(onDownloaded: () => void): () => void {
  if (Platform.OS !== 'android' || !playUpdateEmitter) {
    return () => {};
  }

  const sub = playUpdateEmitter.addListener('onPlayUpdateDownloaded', () => {
    showUpdateReadyToInstallAlert();
    onDownloaded();
  });

  return () => {
    sub.remove();
  };
}

/**
 * Check if a flexible Google Play update finished downloading or an immediate update
 * needs to resume when returning the app to the foreground.
 */
export async function checkGooglePlayPendingUpdate(): Promise<void> {
  if (Platform.OS !== 'android') return;
  const playResult = await checkGooglePlayUpdate();
  if (!playResult) return;

  if (playResult.installStatus === PlayInstallStatus.DOWNLOADED) {
    showUpdateReadyToInstallAlert();
    return;
  }

  if (
    playResult.updateAvailability === PlayUpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS &&
    playResult.isImmediateAllowed
  ) {
    await startGooglePlayUpdate(true).catch(() => {});
  }
}

/**
 * Query latest release from Google Play In-App Updates API (Android) or Apple iTunes lookup (iOS).
 */
export async function checkForAppUpdates(): Promise<AppUpdateInfo> {
  let latestVersion = CURRENT_APP_VERSION;
  let latestBuildNumber: number | undefined = CURRENT_BUILD_NUMBER;
  let releaseTitle = 'Latest Release';
  let releaseNotes = '';
  let directApkUrl: string | null = null;
  let publishedAt: string | undefined = undefined;

  // 1. Android: Google Play In-App Updates API is the sole source of truth.
  //    Never fall back to GitHub releases on Android (CI/prerelease APK tags can be newer
  //    than Play Store and would falsely prompt users to update from Google Play).
  if (Platform.OS === 'android') {
    const playResult = await checkGooglePlayUpdate();
    if (playResult && playResult.installStatus === PlayInstallStatus.DOWNLOADED) {
      return {
        isUpdateAvailable: false,
        isUpdateDownloaded: true,
        source: 'google_play',
        playStoreUpdate: playResult,
        currentVersion: CURRENT_APP_VERSION,
        currentBuildNumber: CURRENT_BUILD_NUMBER,
        latestVersion: CURRENT_APP_VERSION,
        latestBuildNumber: playResult.availableVersionCode || CURRENT_BUILD_NUMBER,
        releaseTitle: 'Update Ready to Install',
        releaseNotes: 'Downloaded from Google Play. Restart to finish updating.',
        playStoreUrl: PLAY_STORE_URL,
        appStoreUrl: APP_STORE_URL,
        directApkUrl: null,
      };
    }

    if (
      playResult &&
      (playResult.updateAvailability === PlayUpdateAvailability.UPDATE_AVAILABLE ||
        playResult.updateAvailability === PlayUpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS)
    ) {
      return {
        isUpdateAvailable: true,
        isUpdateDownloaded: false,
        source: 'google_play',
        playStoreUpdate: playResult,
        currentVersion: CURRENT_APP_VERSION,
        currentBuildNumber: CURRENT_BUILD_NUMBER,
        latestVersion: CURRENT_APP_VERSION,
        latestBuildNumber: playResult.availableVersionCode,
        releaseTitle: `Google Play Update (build ${playResult.availableVersionCode})`,
        releaseNotes: 'Official Google Play Store in-app update available.',
        playStoreUrl: PLAY_STORE_URL,
        appStoreUrl: APP_STORE_URL,
        directApkUrl: null,
        publishedAt: new Date().toISOString(),
      };
    }

    return {
      isUpdateAvailable: false,
      isUpdateDownloaded: false,
      source: 'none',
      playStoreUpdate: playResult,
      currentVersion: CURRENT_APP_VERSION,
      currentBuildNumber: CURRENT_BUILD_NUMBER,
      latestVersion: CURRENT_APP_VERSION,
      latestBuildNumber: CURRENT_BUILD_NUMBER,
      releaseTitle: 'Up to Date',
      releaseNotes: '',
      playStoreUrl: PLAY_STORE_URL,
      appStoreUrl: APP_STORE_URL,
      directApkUrl: null,
    };
  }

  // 2. iOS: Check iTunes lookup API if available
  if (Platform.OS === 'ios') {
    try {
      const itunesRes = await fetch(
        `https://itunes.apple.com/lookup?bundleId=com.splityourtrip.app&cacheBust=${Date.now()}`
      );
      if (itunesRes.ok) {
        const itunesData = await itunesRes.json();
        if (itunesData.resultCount > 0 && itunesData.results?.[0]?.version) {
          latestVersion = itunesData.results[0].version;
          releaseNotes = itunesData.results[0].releaseNotes || '';
          releaseTitle = `Version ${latestVersion}`;
        }
      }
    } catch {}
  }

  const isVersionGreater = compareVersions(latestVersion, CURRENT_APP_VERSION) > 0;
  const isBuildGreater =
    latestBuildNumber !== undefined && latestBuildNumber > CURRENT_BUILD_NUMBER;
  const isUpdateAvailable = isVersionGreater || isBuildGreater;

  return {
    isUpdateAvailable,
    isUpdateDownloaded: false,
    source: Platform.OS === 'ios' && isUpdateAvailable ? 'app_store' : 'none',
    currentVersion: CURRENT_APP_VERSION,
    currentBuildNumber: CURRENT_BUILD_NUMBER,
    latestVersion,
    latestBuildNumber,
    releaseTitle,
    releaseNotes,
    playStoreUrl: PLAY_STORE_URL,
    appStoreUrl: APP_STORE_URL,
    directApkUrl,
    publishedAt,
  };
}

/**
 * Open Google Play Store directly on device or via fallback web URL.
 */
export async function openGooglePlayStore(): Promise<void> {
  try {
    if (Platform.OS === 'android') {
      const canOpenIntent = await Linking.canOpenURL(PLAY_STORE_INTENT);
      if (canOpenIntent) {
        await Linking.openURL(PLAY_STORE_INTENT);
        return;
      }
    }
    await Linking.openURL(PLAY_STORE_URL);
  } catch (e) {
    console.warn('Could not open Play Store directly, falling back:', e);
    await Linking.openURL(PLAY_STORE_URL).catch(() => {});
  }
}

/**
 * Open Apple App Store directly on device or via fallback web URL.
 */
export async function openAppleAppStore(): Promise<void> {
  try {
    if (Platform.OS === 'ios') {
      const canOpenIntent = await Linking.canOpenURL(APP_STORE_INTENT);
      if (canOpenIntent) {
        await Linking.openURL(APP_STORE_INTENT);
        return;
      }
    }
    await Linking.openURL(APP_STORE_URL);
  } catch (e) {
    console.warn('Could not open App Store directly, falling back:', e);
    await Linking.openURL(APP_STORE_URL).catch(() => {});
  }
}

/**
 * Open direct APK download link (primarily for Android sideloading or offline users).
 */
export async function openDirectApkDownload(url?: string | null): Promise<void> {
  const target = url || PLAY_STORE_URL;
  await Linking.openURL(target).catch(() => {});
}

/**
 * Display native 2-button system alert dialog on iOS.
 */
export function showIosUpdateAlert(
  latestVersion: string,
  onDismiss?: () => void
): void {
  Alert.alert(
    'Update Available',
    `A new version (v${latestVersion}) of SplitYourTrip is available on the App Store. Update now to get the latest features and bug fixes.`,
    [
      {
        text: 'Not Now',
        style: 'cancel',
        onPress: () => {
          onDismiss?.();
        },
      },
      {
        text: 'Update',
        style: 'default',
        onPress: () => {
          openAppleAppStore();
        },
      },
    ],
    { cancelable: true }
  );
}

/**
 * Trigger platform-specific update dialog:
 * - Android: Official Google Play Native In-App Update (Google Play Core API bottom drawer)
 * - iOS: Native System Alert Dialog (Apple System Alert)
 */
export async function promptPlatformUpdate(
  updateInfo: AppUpdateInfo,
  onDismiss?: () => void
): Promise<void> {
  if (Platform.OS === 'ios') {
    showIosUpdateAlert(updateInfo.latestVersion, onDismiss);
    return;
  }

  if (Platform.OS === 'android') {
    if (updateInfo.isUpdateDownloaded) {
      showUpdateReadyToInstallAlert();
      return;
    }

    const playMeta = updateInfo.playStoreUpdate;
    const isConfirmedPlayUpdate =
      playMeta?.updateAvailability === PlayUpdateAvailability.UPDATE_AVAILABLE ||
      playMeta?.updateAvailability === PlayUpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS;

    if (!isConfirmedPlayUpdate) {
      return;
    }

    const isInProgress =
      playMeta.updateAvailability === PlayUpdateAvailability.DEVELOPER_TRIGGERED_UPDATE_IN_PROGRESS;
    const shouldUseImmediate = isInProgress || !playMeta.isFlexibleAllowed;

    if (!playMeta.isFlexibleAllowed && !playMeta.isImmediateAllowed) {
      return;
    }

    try {
      // Trigger official Google Play In-App Update bottom-sheet drawer
      const result = await startGooglePlayUpdate(shouldUseImmediate);
      if (result === 'UPDATE_CANCELED') {
        onDismiss?.();
      }
    } catch (err) {
      console.log('[promptPlatformUpdate] Google Play In-App Update flow failed:', err);
      // Only fall back to Play Store if Google Play explicitly confirmed an update exists.
      if (playMeta.updateAvailability === PlayUpdateAvailability.UPDATE_AVAILABLE) {
        Alert.alert(
          'Update Available',
          'A new version of SplitYourTrip is available on Google Play. Would you like to update now?',
          [
            {
              text: 'Not Now',
              style: 'cancel',
              onPress: () => onDismiss?.(),
            },
            {
              text: 'Open Google Play',
              style: 'default',
              onPress: () => openGooglePlayStore(),
            },
          ]
        );
      }
    }
    return;
  }

  // Web or other fallback
  await openGooglePlayStore();
}
