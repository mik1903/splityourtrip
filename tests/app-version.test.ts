import { readFileSync } from 'fs';
import { resolve } from 'path';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' }, NativeModules: {} }));
jest.mock('expo-application', () => ({
  nativeApplicationVersion: '2.4.1',
  nativeBuildVersion: '125',
}));
jest.mock('expo-constants', () => ({
  expoConfig: { version: '1.9.1', ios: { buildNumber: '82' } },
}));

import { CURRENT_APP_VERSION, CURRENT_BUILD_NUMBER, checkForAppUpdates } from '../src/services/appUpdateService';

describe('QA-07 installed version', () => {
  test('native values win over Expo configuration and remote releases', async () => {
    expect(CURRENT_APP_VERSION).toBe('2.4.1');
    expect(CURRENT_BUILD_NUMBER).toBe(125);
    const original = global.fetch;
    try {
      global.fetch = jest.fn()
        .mockResolvedValueOnce({ ok: true, json: async () => ({ resultCount: 1, results: [{ version: '2.5.0' }] }) })
        .mockResolvedValueOnce({ ok: true, json: async () => ({ tag_name: 'v2.6.0-130' }) });
      expect(await checkForAppUpdates()).toMatchObject({
        currentVersion: '2.4.1', currentBuildNumber: 125, latestVersion: '2.5.0', isUpdateAvailable: true, directApkUrl: null,
      });
      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(global.fetch).toHaveBeenCalledWith(expect.stringContaining('itunes.apple.com/lookup'));
    } finally {
      global.fetch = original;
    }
  });

  test('an empty Apple result cannot trigger an Android update on iOS', async () => {
    const original = global.fetch;
    try {
      global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({ resultCount: 0 }) });
      expect(await checkForAppUpdates()).toMatchObject({ isUpdateAvailable: false, directApkUrl: null });
      expect(global.fetch).toHaveBeenCalledTimes(1);
    } finally {
      global.fetch = original;
    }
  });

  test.each(['app/about.tsx', 'app/(tabs)/profile.tsx', 'src/components/SidebarDrawer.tsx'])(
    '%s uses the installed version without a fixed release label', file => {
      const source = readFileSync(resolve(__dirname, '..', file), 'utf8');
      expect(source).toContain('{CURRENT_APP_VERSION}');
      expect(source).not.toMatch(/(?:Version |v)\d+\.\d+\.\d+/);
      if (file === 'app/about.tsx') expect(source).toContain('{CURRENT_BUILD_NUMBER}');
    });
});
