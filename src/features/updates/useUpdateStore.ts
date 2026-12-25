import { create } from 'zustand';
import {
  checkForAppUpdates,
  checkGooglePlayPendingUpdate,
  AppUpdateInfo,
  openGooglePlayStore,
  openAppleAppStore,
  openDirectApkDownload,
  promptPlatformUpdate,
  subscribeToPlayUpdateDownloaded,
} from '../../services/appUpdateService';
import { AppStorage } from '../../lib/storage';

interface UpdateState {
  isChecking: boolean;
  isUpdateAvailable: boolean;
  isUpdateDownloaded: boolean;
  updateInfo: AppUpdateInfo | null;
  lastCheckedTimestamp: number | null;

  // Actions
  checkUpdates: (force?: boolean, autoPrompt?: boolean) => Promise<AppUpdateInfo | null>;
  checkPendingPlayUpdate: () => Promise<void>;
  promptUpdate: (force?: boolean) => Promise<void>;
  dismissUpdate: () => void;
  openPlayStore: () => Promise<void>;
  openAppStore: () => Promise<void>;
  openDirectApk: () => Promise<void>;
  initUpdateListener: () => () => void;
}

const STORAGE_KEY_LAST_DISMISSED_VERSION = '@splityourtrip_update_dismissed_version';
const CHECK_COOLDOWN_MS = 1000 * 60 * 60 * 12; // 12 hours cooldown for auto-prompt unless forced

function getUpdateDismissKey(info: AppUpdateInfo): string {
  if (info.source === 'google_play' && info.latestBuildNumber) {
    return `play:${info.latestBuildNumber}`;
  }
  return info.latestVersion || String(info.latestBuildNumber || '');
}

export const useUpdateStore = create<UpdateState>((set, get) => ({
  isChecking: false,
  isUpdateAvailable: false,
  isUpdateDownloaded: false,
  updateInfo: null,
  lastCheckedTimestamp: null,

  initUpdateListener: () => {
    return subscribeToPlayUpdateDownloaded(() => {
      set({ isUpdateDownloaded: true, isUpdateAvailable: false });
      console.log('[useUpdateStore] Play Store update downloaded successfully');
    });
  },

  checkPendingPlayUpdate: async () => {
    try {
      await checkGooglePlayPendingUpdate();
    } catch {}
  },

  checkUpdates: async (force = false, autoPrompt = true) => {
    const { isChecking, lastCheckedTimestamp, updateInfo } = get();
    const now = Date.now();

    // If recently checked and not forced, return cached state
    if (!force && lastCheckedTimestamp && now - lastCheckedTimestamp < CHECK_COOLDOWN_MS && updateInfo) {
      return updateInfo;
    }

    if (isChecking) return updateInfo;

    set({ isChecking: true });
    try {
      const info = await checkForAppUpdates();
      const dismissKey = getUpdateDismissKey(info);
      const dismissedVer = await AppStorage.getItem(STORAGE_KEY_LAST_DISMISSED_VERSION);
      const isDismissed = Boolean(dismissedVer && dismissKey && dismissedVer === dismissKey && !force);

      set({
        isChecking: false,
        isUpdateAvailable: info.isUpdateAvailable,
        isUpdateDownloaded: Boolean(info.isUpdateDownloaded),
        updateInfo: info,
        lastCheckedTimestamp: now,
      });

      if (info.isUpdateDownloaded && autoPrompt) {
        promptPlatformUpdate(info).catch(() => {});
      } else if (info.isUpdateAvailable && autoPrompt && !isDismissed) {
        // Automatically prompt via platform-specific native interface:
        // Android -> Official Google Play In-App Update bottom sheet
        // iOS     -> Native System Alert Dialog (Apple 2-button system alert)
        promptPlatformUpdate(info, () => {
          get().dismissUpdate();
        }).catch(() => {});
      }

      return info;
    } catch (err) {
      console.log('[useUpdateStore] Error checking updates:', err);
      set({ isChecking: false });
      return null;
    }
  },

  promptUpdate: async (force = false) => {
    const { updateInfo, checkUpdates } = get();
    let info = updateInfo;
    if (!info || force) {
      info = await checkUpdates(force, false);
    }
    if (info?.isUpdateAvailable || info?.isUpdateDownloaded) {
      await promptPlatformUpdate(info, () => {
        get().dismissUpdate();
      });
    }
  },

  dismissUpdate: () => {
    const { updateInfo } = get();
    if (updateInfo) {
      const dismissKey = getUpdateDismissKey(updateInfo);
      if (dismissKey) {
        AppStorage.setItem(STORAGE_KEY_LAST_DISMISSED_VERSION, dismissKey).catch(() => {});
      }
    }
  },

  openPlayStore: async () => {
    await openGooglePlayStore();
  },

  openAppStore: async () => {
    await openAppleAppStore();
  },

  openDirectApk: async () => {
    const { updateInfo } = get();
    await openDirectApkDownload(updateInfo?.directApkUrl);
  },
}));
