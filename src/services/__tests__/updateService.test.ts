import { afterEach, describe, expect, test } from 'bun:test';
import {
  bumpVersionContent,
  computeNextVersion,
} from '../../../scripts/bump-version.mjs';
import {
  setAndroidBridgeForTesting,
  type AndroidUpdateEventPayload,
  type LapworkUpdaterPluginInterface,
} from '../androidBridge';
import {
  checkForUpdates,
  getAppVersion,
  installReadyUpdate,
  isNewerVersion,
  resetUpdateServiceForTesting,
  subscribeUpdateEvents,
  type UpdateSnapshot,
} from '../updateService';

describe('Update Service & Release Version Bump', () => {
  afterEach(() => {
    resetUpdateServiceForTesting();
    setAndroidBridgeForTesting(null);
  });

  test('1. isNewerVersion handles semver ordering, multi-digit components, v prefixes, and equal/older rejection', () => {
    expect(isNewerVersion('3.0.1', '3.0.0')).toBe(true);
    expect(isNewerVersion('3.10.0', '3.2.0')).toBe(true);
    expect(isNewerVersion('3.2.0', '3.10.0')).toBe(false);
    expect(isNewerVersion('v3.1.0', '3.0.0')).toBe(true);
    expect(isNewerVersion('3.1.0', 'v3.0.9')).toBe(true);
    expect(isNewerVersion('3.0.0', '3.0.0')).toBe(false);
    expect(isNewerVersion('v3.0.0', '3.0.0')).toBe(false);
    expect(isNewerVersion('2.9.9', '3.0.0')).toBe(false);
    expect(isNewerVersion('3.0.0', '3.0.1')).toBe(false);
    expect(isNewerVersion('3.1.0', '3.1.0-beta.1')).toBe(true);
    expect(isNewerVersion('3.1.0-beta.1', '3.1.0')).toBe(false);
    expect(isNewerVersion('', '3.0.0')).toBe(false);
    expect(isNewerVersion('invalid', '3.0.0')).toBe(false);
  });

  test('2. scripts/bump-version.mjs bumps patch, minor, major, and explicit versions in lockstep', () => {
    expect(computeNextVersion('3.0.0', 'patch')).toBe('3.0.1');
    expect(computeNextVersion('3.0.9', 'minor')).toBe('3.1.0');
    expect(computeNextVersion('3.4.2', 'major')).toBe('4.0.0');
    expect(computeNextVersion('3.0.0', 'v3.2.5')).toBe('3.2.5');
    expect(() => computeNextVersion('3.0.0', 'not-a-version')).toThrow();

    const pkgFixture = JSON.stringify(
      {
        name: 'lapwork',
        version: '3.0.0',
        private: false,
      },
      null,
      2,
    ) + '\n';

    const gradleFixture = [
      'android {',
      '    defaultConfig {',
      '        applicationId "com.lapwork.app"',
      '        versionCode 3',
      '        versionName "3.0.0"',
      '    }',
      '}',
      '',
    ].join('\n');

    const patchRes = bumpVersionContent(pkgFixture, gradleFixture, 'patch');
    expect(patchRes.prevVersion).toBe('3.0.0');
    expect(patchRes.nextVersion).toBe('3.0.1');
    expect(patchRes.prevVersionCode).toBe(3);
    expect(patchRes.nextVersionCode).toBe(4);
    expect(JSON.parse(patchRes.nextPkgJsonRaw).version).toBe('3.0.1');
    expect(patchRes.nextBuildGradleRaw).toContain('versionCode 4');
    expect(patchRes.nextBuildGradleRaw).toContain('versionName "3.0.1"');

    const minorRes = bumpVersionContent(
      patchRes.nextPkgJsonRaw,
      patchRes.nextBuildGradleRaw,
      'minor',
    );
    expect(minorRes.nextVersion).toBe('3.1.0');
    expect(minorRes.nextVersionCode).toBe(5);
    expect(minorRes.nextBuildGradleRaw).toContain('versionCode 5');
    expect(minorRes.nextBuildGradleRaw).toContain('versionName "3.1.0"');
  });

  test('3. Android updater bridge stays silent on background errors and surfaces ready updates + permission prompt', async () => {
    let listener: ((e: AndroidUpdateEventPayload) => void) | null = null;
    let nextCheckMode: 'silent-error' | 'ready' = 'silent-error';
    let installStatus: 'permission-required' | 'launching' = 'permission-required';

    const fakeUpdater: LapworkUpdaterPluginInterface = {
      async getAppVersion() {
        return { versionName: '3.0.0', versionCode: 3 };
      },
      async checkAndDownloadUpdate(options) {
        const manual = Boolean(options?.manual);
        if (nextCheckMode === 'silent-error') {
          listener?.({
            status: 'error',
            message: 'Offline',
            manual,
          });
          return { status: 'error', message: 'Offline' };
        }
        listener?.({
          status: 'downloading',
          version: '3.0.1',
          percent: 50,
          manual,
        });
        listener?.({
          status: 'ready',
          version: '3.0.1',
          apkPath: '/cache/updates/lapwork-update-3.0.1.apk',
          manual,
        });
        return {
          status: 'ready',
          version: '3.0.1',
          apkPath: '/cache/updates/lapwork-update-3.0.1.apk',
        };
      },
      async installDownloadedUpdate() {
        return { status: installStatus };
      },
      async addListener(_eventName, fn) {
        listener = fn;
        return {
          remove: async () => {
            listener = null;
          },
        };
      },
    };

    setAndroidBridgeForTesting({ isAndroid: true, updaterPlugin: fakeUpdater });

    const seen: UpdateSnapshot[] = [];
    const unsubscribe = subscribeUpdateEvents((snap) => {
      seen.push(snap);
    });

    expect(await getAppVersion()).toBe('3.0.0');

    // Silent background error must not transition status to 'error'
    const bgFail = await checkForUpdates(false);
    expect(bgFail.status).toBe('idle');
    expect(seen.some((s) => s.status === 'error')).toBe(false);

    // Background download finishing transitions cleanly to 'ready'
    nextCheckMode = 'ready';
    const readySnap = await checkForUpdates(false);
    expect(readySnap.status).toBe('ready');
    expect(readySnap.version).toBe('3.0.1');

    // Missing unknown-sources permission triggers helpful message
    const permRes = await installReadyUpdate();
    expect(permRes.ok).toBe(false);
    expect(permRes.status).toBe('permission-required');

    // Once permitted, installer launches cleanly
    installStatus = 'launching';
    const launchRes = await installReadyUpdate();
    expect(launchRes.ok).toBe(true);
    expect(launchRes.status).toBe('launching');

    unsubscribe();
  });

  test('4. Discovers newer updates after an earlier download and does not overwrite active download state', async () => {
    let listener: ((e: AndroidUpdateEventPayload) => void) | null = null;
    let checkCalls = 0;
    let stage: 'ready-301' | 'downloading-302' | 'ready-302' = 'ready-301';

    const fakeUpdater: LapworkUpdaterPluginInterface = {
      async getAppVersion() {
        return { versionName: '3.0.0', versionCode: 3 };
      },
      async checkAndDownloadUpdate(options) {
        checkCalls++;
        const manual = Boolean(options?.manual);
        if (stage === 'ready-301') {
          listener?.({ status: 'ready', version: '3.0.1', apkPath: '/a/301.apk', manual });
          return { status: 'ready', version: '3.0.1', apkPath: '/a/301.apk' };
        }
        if (stage === 'downloading-302') {
          listener?.({ status: 'downloading', version: '3.0.2', percent: 42, manual });
          return { status: 'downloading', version: '3.0.2', percent: 42 };
        }
        listener?.({ status: 'ready', version: '3.0.2', apkPath: '/a/302.apk', manual });
        return { status: 'ready', version: '3.0.2', apkPath: '/a/302.apk' };
      },
      async installDownloadedUpdate() {
        return { status: 'launching' };
      },
      async addListener(_eventName, fn) {
        listener = fn;
        return { remove: async () => { listener = null; } };
      },
    };

    setAndroidBridgeForTesting({ isAndroid: true, updaterPlugin: fakeUpdater });
    const unsub = subscribeUpdateEvents(() => {});

    // 1) Initial 3.0.1 ready
    const s1 = await checkForUpdates(false);
    expect(s1.status).toBe('ready');
    expect(s1.version).toBe('3.0.1');

    // 2) Later manual check discovers newer 3.0.2 download instead of short-circuiting on 3.0.1
    stage = 'downloading-302';
    const s2 = await checkForUpdates(true);
    expect(s2.status).toBe('downloading');
    expect(s2.version).toBe('3.0.2');
    expect(s2.percent).toBe(42);
    expect(checkCalls).toBe(2);

    // 3) Re-checking mid-download does NOT trigger a concurrent native check or overwrite downloading
    const s3 = await checkForUpdates(true);
    expect(s3.status).toBe('downloading');
    expect(s3.percent).toBe(42);
    expect(checkCalls).toBe(2);

    // 4) Download finishes
    listener?.({ status: 'ready', version: '3.0.2', apkPath: '/a/302.apk', manual: true });
    const s4 = await checkForUpdates(true);
    expect(s4.status).toBe('ready');
    expect(s4.version).toBe('3.0.2');

    unsub();
  });
});
