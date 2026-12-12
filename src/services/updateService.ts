import type { PluginListenerHandle } from '@capacitor/core';
import { getLapworkUpdaterPlugin, isAndroidNative } from './androidBridge';

declare const __APP_VERSION__: string | undefined;

export type UpdatePlatform = 'windows' | 'android' | 'web';

export type UpdateStatus =
  | 'idle'
  | 'checking'
  | 'downloading'
  | 'ready'
  | 'up-to-date'
  | 'error';

export interface UpdateSnapshot {
  status: UpdateStatus;
  version?: string;
  percent?: number;
  releaseNotes?: string;
  error?: string;
  manual?: boolean;
  platform: UpdatePlatform;
}

export interface InstallUpdateResult {
  ok: boolean;
  status: 'restarting' | 'launching' | 'permission-required' | 'unavailable';
  message?: string;
}

export function normalizeVersion(raw: string | undefined | null): string {
  if (!raw) return '0.0.0';
  return String(raw).trim().replace(/^v/i, '');
}

interface ParsedSemver {
  core: number[];
  pre: string | null;
}

function parseSemver(raw: string): ParsedSemver | null {
  const cleaned = normalizeVersion(raw);
  if (!cleaned) return null;

  const dashIdx = cleaned.indexOf('-');
  const coreStr = dashIdx >= 0 ? cleaned.slice(0, dashIdx) : cleaned;
  const preStr = dashIdx >= 0 ? cleaned.slice(dashIdx + 1).trim() : null;

  const rawParts = coreStr.split('.');
  if (rawParts.length === 0) return null;

  const core: number[] = [];
  for (const part of rawParts) {
    const trimmed = part.trim();
    if (!/^\d+$/.test(trimmed)) {
      return null;
    }
    core.push(Number(trimmed));
  }

  while (core.length < 3) {
    core.push(0);
  }

  return {
    core,
    pre: preStr && preStr.length > 0 ? preStr : null,
  };
}

/**
 * Pure semver comparison supporting optional `v` prefix, multi-digit components
 * (e.g. `3.10.0 > 3.2.0`), and pre-release precedence (`3.1.0 > 3.1.0-beta.1`).
 */
export function isNewerVersion(remote: string, current: string): boolean {
  const r = parseSemver(remote);
  const c = parseSemver(current);
  if (!r || !c) return false;

  const len = Math.max(r.core.length, c.core.length);
  for (let i = 0; i < len; i++) {
    const rv = r.core[i] ?? 0;
    const cv = c.core[i] ?? 0;
    if (rv !== cv) {
      return rv > cv;
    }
  }

  // Same core version: stable release beats prerelease
  if (r.pre === null && c.pre !== null) return true;
  if (r.pre !== null && c.pre === null) return false;
  if (r.pre !== null && c.pre !== null && r.pre !== c.pre) {
    return r.pre.localeCompare(c.pre, undefined, { numeric: true }) > 0;
  }

  return false;
}

export function getUpdatePlatform(): UpdatePlatform {
  if (typeof window !== 'undefined' && window.electronAPI) {
    return 'windows';
  }
  if (isAndroidNative()) {
    return 'android';
  }
  return 'web';
}

export function getEmbeddedAppVersion(): string {
  return typeof __APP_VERSION__ !== 'undefined'
    ? normalizeVersion(__APP_VERSION__)
    : '3.1.0';
}

export async function getAppVersion(): Promise<string> {
  if (typeof window !== 'undefined' && window.electronAPI?.getAppVersion) {
    try {
      const v = await window.electronAPI.getAppVersion();
      if (typeof v === 'string' && v.trim()) {
        return normalizeVersion(v);
      }
    } catch {
      // fallback below
    }
  }

  if (isAndroidNative()) {
    try {
      const info = await getLapworkUpdaterPlugin().getAppVersion();
      if (info?.versionName) {
        return normalizeVersion(info.versionName);
      }
    } catch {
      // fallback below
    }
  }

  return getEmbeddedAppVersion();
}

let currentSnapshot: UpdateSnapshot = {
  status: 'idle',
  platform: getUpdatePlatform(),
};

const subscribers = new Set<(snapshot: UpdateSnapshot) => void>();
let nativeUnsubs: Array<() => void> = [];
let nativeInitialized = false;

function emitSnapshot(next: Partial<UpdateSnapshot>): UpdateSnapshot {
  currentSnapshot = {
    ...currentSnapshot,
    ...next,
    platform: getUpdatePlatform(),
  };
  for (const fn of subscribers) {
    try {
      fn(currentSnapshot);
    } catch {
      // ignore subscriber failure
    }
  }
  return currentSnapshot;
}

export function resetUpdateServiceForTesting(): void {
  teardownNativeListeners();
  subscribers.clear();
  currentSnapshot = {
    status: 'idle',
    platform: getUpdatePlatform(),
  };
}

function teardownNativeListeners(): void {
  for (const unsub of nativeUnsubs) {
    try {
      unsub();
    } catch {
      // ignore
    }
  }
  nativeUnsubs = [];
  nativeInitialized = false;
}

function ensureNativeListeners(): void {
  if (nativeInitialized) return;
  nativeInitialized = true;

  const platform = getUpdatePlatform();

  if (platform === 'windows' && window.electronAPI) {
    const api = window.electronAPI;

    if (api.onUpdateChecking) {
      nativeUnsubs.push(
        api.onUpdateChecking(() => {
          if (
            currentSnapshot.status !== 'ready' &&
            currentSnapshot.status !== 'downloading'
          ) {
            emitSnapshot({ status: 'checking', manual: true, error: undefined });
          }
        }),
      );
    }

    if (api.onUpdateAvailable) {
      nativeUnsubs.push(
        api.onUpdateAvailable((data) => {
          const nextVer = data.version ? normalizeVersion(data.version) : undefined;
          const supersedesReady =
            currentSnapshot.status !== 'ready' ||
            !currentSnapshot.version ||
            (Boolean(nextVer) && isNewerVersion(nextVer!, currentSnapshot.version));
          if (!supersedesReady) return;

          emitSnapshot({
            status: 'downloading',
            version: nextVer,
            releaseNotes: data.releaseNotes,
            percent:
              currentSnapshot.status === 'downloading'
                ? currentSnapshot.percent ?? 0
                : 0,
            manual: true,
            error: undefined,
          });
        }),
      );
    }

    if (api.onUpdateProgress) {
      nativeUnsubs.push(
        api.onUpdateProgress((data) => {
          if (currentSnapshot.status === 'ready') return;
          emitSnapshot({
            status: 'downloading',
            version: data.version
              ? normalizeVersion(data.version)
              : currentSnapshot.version,
            percent: Math.max(0, Math.min(100, Math.round(data.percent ?? 0))),
            manual: true,
            error: undefined,
          });
        }),
      );
    }

    if (api.onUpdateDownloaded) {
      nativeUnsubs.push(
        api.onUpdateDownloaded((data) => {
          emitSnapshot({
            status: 'ready',
            version: normalizeVersion(data.version),
            releaseNotes: data.releaseNotes,
            percent: 100,
            error: undefined,
          });
        }),
      );
    }

    if (api.onUpdateNotAvailable) {
      nativeUnsubs.push(
        api.onUpdateNotAvailable((data) => {
          if (
            currentSnapshot.status !== 'ready' &&
            currentSnapshot.status !== 'downloading'
          ) {
            emitSnapshot({
              status: 'up-to-date',
              version: data?.version ? normalizeVersion(data.version) : undefined,
              manual: true,
              error: undefined,
            });
          }
        }),
      );
    }

    if (api.onUpdateError) {
      nativeUnsubs.push(
        api.onUpdateError((data) => {
          if (
            currentSnapshot.status !== 'ready' &&
            currentSnapshot.status !== 'downloading'
          ) {
            emitSnapshot({
              status: 'error',
              error: data?.message || 'Update check failed.',
              manual: true,
            });
          }
        }),
      );
    }

    // Hydrate ready state in case update downloaded before window mounted/reloaded
    if (api.getUpdateState) {
      void api
        .getUpdateState()
        .then((persisted) => {
          if (persisted?.status === 'ready' && persisted.version) {
            emitSnapshot({
              status: 'ready',
              version: normalizeVersion(persisted.version),
              releaseNotes: persisted.releaseNotes,
              percent: 100,
              error: undefined,
            });
          } else if (persisted?.status === 'downloading') {
            emitSnapshot({
              status: 'downloading',
              version: persisted.version
                ? normalizeVersion(persisted.version)
                : undefined,
              releaseNotes: persisted.releaseNotes,
              percent: persisted.percent ?? 0,
              error: undefined,
            });
          }
        })
        .catch(() => {
          // ignore
        });
    }
    return;
  }

  if (platform === 'android') {
    let handle: PluginListenerHandle | null = null;
    let cancelled = false;

    void getLapworkUpdaterPlugin()
      .addListener('updateEvent', (event) => {
        const isManual = Boolean(event.manual);
        if (event.status === 'checking') {
          if (
            isManual &&
            currentSnapshot.status !== 'ready' &&
            currentSnapshot.status !== 'downloading'
          ) {
            emitSnapshot({
              status: 'checking',
              manual: true,
              error: undefined,
            });
          }
        } else if (event.status === 'downloading') {
          const nextVer = event.version
            ? normalizeVersion(event.version)
            : undefined;
          const supersedesReady =
            currentSnapshot.status !== 'ready' ||
            !currentSnapshot.version ||
            (Boolean(nextVer) && isNewerVersion(nextVer!, currentSnapshot.version));
          if (supersedesReady) {
            emitSnapshot({
              status: 'downloading',
              version: nextVer ?? currentSnapshot.version,
              percent: Math.max(0, Math.min(100, Math.round(event.percent ?? 0))),
              releaseNotes: event.releaseNotes,
              manual: isManual,
              error: undefined,
            });
          }
        } else if (event.status === 'ready') {
          emitSnapshot({
            status: 'ready',
            version: event.version ? normalizeVersion(event.version) : undefined,
            releaseNotes: event.releaseNotes,
            percent: 100,
            manual: isManual,
            error: undefined,
          });
        } else if (event.status === 'up-to-date') {
          if (
            isManual &&
            currentSnapshot.status !== 'ready' &&
            currentSnapshot.status !== 'downloading'
          ) {
            emitSnapshot({
              status: 'up-to-date',
              version: event.currentVersion
                ? normalizeVersion(event.currentVersion)
                : undefined,
              manual: true,
              error: undefined,
            });
          }
        } else if (event.status === 'error') {
          if (
            isManual &&
            currentSnapshot.status !== 'ready' &&
            currentSnapshot.status !== 'downloading'
          ) {
            emitSnapshot({
              status: 'error',
              error: event.message || 'Update check failed.',
              manual: true,
            });
          }
        }
      })
      .then((h) => {
        if (cancelled) {
          void h.remove();
        } else {
          handle = h;
        }
      })
      .catch(() => {
        // ignore
      });

    nativeUnsubs.push(() => {
      cancelled = true;
      if (handle) {
        void handle.remove();
        handle = null;
      }
    });
  }
}

export function subscribeUpdateEvents(
  listener: (snapshot: UpdateSnapshot) => void,
): () => void {
  subscribers.add(listener);
  ensureNativeListeners();

  // Immediately replay current snapshot so mounted views stay in sync
  listener({
    ...currentSnapshot,
    platform: getUpdatePlatform(),
  });

  return () => {
    subscribers.delete(listener);
    if (subscribers.size === 0) {
      teardownNativeListeners();
    }
  };
}

export async function checkForUpdates(manual = true): Promise<UpdateSnapshot> {
  ensureNativeListeners();
  const platform = getUpdatePlatform();

  // Never fire a concurrent check or clobber active download progress
  if (currentSnapshot.status === 'downloading') {
    return emitSnapshot({ manual });
  }

  if (platform === 'windows' && window.electronAPI?.checkForUpdates) {
    if (manual && currentSnapshot.status !== 'ready') {
      emitSnapshot({ status: 'checking', manual: true, error: undefined });
    }
    try {
      const res = await window.electronAPI.checkForUpdates();
      if (!res.ok) {
        if (currentSnapshot.status === 'ready') {
          return currentSnapshot;
        }
        return emitSnapshot({
          status: 'error',
          manual,
          error:
            res.message ||
            (res.packaged === false
              ? 'Auto-update checks run in installed builds only.'
              : 'Update check failed.'),
        });
      }
      return currentSnapshot;
    } catch (err) {
      if (currentSnapshot.status === 'ready') {
        return currentSnapshot;
      }
      return emitSnapshot({
        status: 'error',
        manual,
        error: err instanceof Error ? err.message : 'Update check failed.',
      });
    }
  }

  if (platform === 'android') {
    if (manual && currentSnapshot.status !== 'ready') {
      emitSnapshot({ status: 'checking', manual: true, error: undefined });
    }
    try {
      const res = await getLapworkUpdaterPlugin().checkAndDownloadUpdate({
        manual,
      });
      if (res.status === 'downloading' && currentSnapshot.status !== 'ready') {
        return emitSnapshot({
          status: 'downloading',
          version: res.version ? normalizeVersion(res.version) : currentSnapshot.version,
          manual,
          error: undefined,
        });
      }
      if (res.status === 'ready' && res.version) {
        return emitSnapshot({
          status: 'ready',
          version: normalizeVersion(res.version),
          percent: 100,
          manual,
          error: undefined,
        });
      }
      if (res.status === 'up-to-date') {
        if (currentSnapshot.status === 'ready') {
          return currentSnapshot;
        }
        if (manual) {
          return emitSnapshot({
            status: 'up-to-date',
            version: res.currentVersion
              ? normalizeVersion(res.currentVersion)
              : undefined,
            manual: true,
            error: undefined,
          });
        }
        return currentSnapshot;
      }
      if (res.status === 'error') {
        if (currentSnapshot.status === 'ready') {
          return currentSnapshot;
        }
        if (manual) {
          return emitSnapshot({
            status: 'error',
            manual: true,
            error: res.message || 'Update check failed.',
          });
        }
        return currentSnapshot;
      }
      return currentSnapshot;
    } catch (err) {
      if (currentSnapshot.status === 'ready') {
        return currentSnapshot;
      }
      if (manual) {
        return emitSnapshot({
          status: 'error',
          manual: true,
          error: err instanceof Error ? err.message : 'Update check failed.',
        });
      }
      return currentSnapshot;
    }
  }

  return emitSnapshot({
    status: 'error',
    manual,
    error: 'In-app updates run in installed Windows or Android builds.',
  });
}

export async function installReadyUpdate(): Promise<InstallUpdateResult> {
  const platform = getUpdatePlatform();

  if (platform === 'windows' && window.electronAPI?.installUpdateAndRestart) {
    window.electronAPI.installUpdateAndRestart();
    return { ok: true, status: 'restarting' };
  }

  if (platform === 'android') {
    try {
      const res = await getLapworkUpdaterPlugin().installDownloadedUpdate();
      if (res.status === 'permission-required') {
        return {
          ok: false,
          status: 'permission-required',
          message:
            'Enable "Allow from this source" in Android Settings, then tap Install Update again.',
        };
      }
      return { ok: true, status: 'launching' };
    } catch (err) {
      return {
        ok: false,
        status: 'unavailable',
        message:
          err instanceof Error
            ? err.message
            : 'Could not launch Android package installer.',
      };
    }
  }

  return {
    ok: false,
    status: 'unavailable',
    message: 'No installer available on this platform.',
  };
}
