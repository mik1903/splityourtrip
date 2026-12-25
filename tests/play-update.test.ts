import { describe, expect, jest, test, beforeEach } from '@jest/globals';

const mockCheckPlayUpdate = jest.fn<() => Promise<any>>();
const mockStartPlayUpdate = jest.fn<(isImmediate: boolean) => Promise<string>>();
const mockCompletePlayUpdate = jest.fn<() => Promise<boolean>>();
const mockAlert = jest.fn();

jest.mock('react-native', () => ({
  Platform: { OS: 'android' },
  Linking: { canOpenURL: jest.fn(), openURL: jest.fn() },
  Alert: { alert: (...args: any[]) => mockAlert(...args) },
  NativeModules: {
    PlayUpdateModule: {
      checkPlayUpdate: () => mockCheckPlayUpdate(),
      startPlayUpdate: (isImmediate: boolean) => mockStartPlayUpdate(isImmediate),
      completePlayUpdate: () => mockCompletePlayUpdate(),
      addListener: jest.fn(),
      removeListeners: jest.fn(),
    },
  },
  NativeEventEmitter: jest.fn().mockImplementation(() => ({
    addListener: jest.fn(() => ({ remove: jest.fn() })),
  })),
}));

jest.mock('expo-application', () => ({
  nativeApplicationVersion: '1.0.87',
  nativeBuildVersion: '87',
}));
jest.mock('expo-constants', () => ({
  expoConfig: { version: '1.0.87', android: { versionCode: 87 } },
}));

import {
  PlayInstallStatus,
  PlayUpdateAvailability,
  checkForAppUpdates,
  promptPlatformUpdate,
} from '../src/services/appUpdateService';

describe('Android Google Play In-App Updates', () => {
  const originalFetch = global.fetch;

  beforeEach(() => {
    jest.clearAllMocks();
    global.fetch = jest.fn() as any;
  });

  afterAll(() => {
    global.fetch = originalFetch;
  });

  test('UPDATE_NOT_AVAILABLE returns no update and never falls back to GitHub', async () => {
    mockCheckPlayUpdate.mockResolvedValue({
      updateAvailability: PlayUpdateAvailability.UPDATE_NOT_AVAILABLE,
      availableVersionCode: 0,
      isFlexibleAllowed: false,
      isImmediateAllowed: false,
      installStatus: PlayInstallStatus.UNKNOWN,
    });

    const info = await checkForAppUpdates();
    expect(info.isUpdateAvailable).toBe(false);
    expect(info.isUpdateDownloaded).toBe(false);
    expect(info.source).toBe('none');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('Play Core failure (e.g. sideloaded APK) never falls back to GitHub or prompts Play Store', async () => {
    mockCheckPlayUpdate.mockRejectedValue(new Error('ERROR_APP_NOT_OWNED'));

    const info = await checkForAppUpdates();
    expect(info.isUpdateAvailable).toBe(false);
    expect(info.source).toBe('none');
    expect(global.fetch).not.toHaveBeenCalled();

    await promptPlatformUpdate(info);
    expect(mockStartPlayUpdate).not.toHaveBeenCalled();
    expect(mockAlert).not.toHaveBeenCalled();
  });

  test('UPDATE_AVAILABLE launches the official Google Play flexible bottom sheet', async () => {
    mockCheckPlayUpdate.mockResolvedValue({
      updateAvailability: PlayUpdateAvailability.UPDATE_AVAILABLE,
      availableVersionCode: 90,
      isFlexibleAllowed: true,
      isImmediateAllowed: true,
      installStatus: PlayInstallStatus.UNKNOWN,
    });
    mockStartPlayUpdate.mockResolvedValue('UPDATE_OK');

    const info = await checkForAppUpdates();
    expect(info).toMatchObject({
      isUpdateAvailable: true,
      isUpdateDownloaded: false,
      source: 'google_play',
      latestBuildNumber: 90,
    });
    expect(global.fetch).not.toHaveBeenCalled();

    await promptPlatformUpdate(info);
    expect(mockStartPlayUpdate).toHaveBeenCalledWith(false);
    expect(mockAlert).not.toHaveBeenCalled();
  });

  test('downloaded flexible update reports ready to install without re-prompting Play Store', async () => {
    mockCheckPlayUpdate.mockResolvedValue({
      updateAvailability: PlayUpdateAvailability.UPDATE_AVAILABLE,
      availableVersionCode: 90,
      isFlexibleAllowed: true,
      isImmediateAllowed: true,
      installStatus: PlayInstallStatus.DOWNLOADED,
    });

    const info = await checkForAppUpdates();
    expect(info.isUpdateAvailable).toBe(false);
    expect(info.isUpdateDownloaded).toBe(true);
    expect(info.source).toBe('google_play');
    expect(mockStartPlayUpdate).not.toHaveBeenCalled();
  });
});
