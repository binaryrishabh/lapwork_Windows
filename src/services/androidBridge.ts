import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { App as CapApp } from '@capacitor/app';
import { Haptics, ImpactStyle } from '@capacitor/haptics';
import { StatusBar, Style } from '@capacitor/status-bar';

export interface AndroidVoiceEventPayload {
  type: 'status' | 'transcript' | 'error';
  status?: 'off' | 'starting' | 'listening' | 'error';
  locale?: string;
  text?: string;
  confidence?: number;
  code?: string;
  message?: string;
}

export interface LapworkVoicePluginInterface {
  checkPermissions?: () => Promise<{
    microphone?: string;
    notifications?: string;
  }>;
  startListening(options?: { wakeWord?: string }): Promise<void>;
  stopListening(): Promise<void>;
  speak(options: { text: string }): Promise<void>;
  updateTimerNotification(options: {
    status: 'idle' | 'running' | 'paused';
    lectureName: string;
    subject: string;
    startedAtEpochMs: number;
    accumulatedMs: number;
  }): Promise<void>;
  addListener(
    eventName: 'voiceEvent',
    listenerFunc: (event: AndroidVoiceEventPayload) => void,
  ): Promise<PluginListenerHandle>;
}

export interface AndroidUpdateEventPayload {
  status: 'checking' | 'downloading' | 'ready' | 'up-to-date' | 'error';
  version?: string;
  currentVersion?: string;
  percent?: number;
  apkPath?: string;
  releaseNotes?: string;
  message?: string;
  manual?: boolean;
}

export interface LapworkUpdaterPluginInterface {
  getAppVersion(): Promise<{ versionName: string; versionCode: number }>;
  checkAndDownloadUpdate(options?: {
    manual?: boolean;
    feedUrl?: string;
  }): Promise<{
    status: string;
    version?: string;
    currentVersion?: string;
    percent?: number;
    apkPath?: string;
    message?: string;
  }>;
  installDownloadedUpdate(options?: {
    apkPath?: string;
  }): Promise<{ status: 'launching' | 'permission-required' }>;
  addListener(
    eventName: 'updateEvent',
    listenerFunc: (event: AndroidUpdateEventPayload) => void,
  ): Promise<PluginListenerHandle>;
}

const nativeLapworkVoice =
  registerPlugin<LapworkVoicePluginInterface>('LapworkVoice');
const nativeLapworkUpdater =
  registerPlugin<LapworkUpdaterPluginInterface>('LapworkUpdater');

interface AndroidBridgeOverride {
  isAndroid?: boolean;
  plugin?: LapworkVoicePluginInterface;
  updaterPlugin?: LapworkUpdaterPluginInterface;
}

let bridgeOverride: AndroidBridgeOverride | null = null;

export function setAndroidBridgeForTesting(
  override: AndroidBridgeOverride | null,
): void {
  bridgeOverride = override;
}

export function isAndroidNative(): boolean {
  if (bridgeOverride?.isAndroid !== undefined) {
    return bridgeOverride.isAndroid;
  }
  try {
    return (
      Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android'
    );
  } catch {
    return false;
  }
}

export function getLapworkVoicePlugin(): LapworkVoicePluginInterface {
  return bridgeOverride?.plugin ?? nativeLapworkVoice;
}

export async function hasAndroidMicPermission(): Promise<boolean> {
  if (!isAndroidNative()) return false;
  try {
    const perms = await getLapworkVoicePlugin().checkPermissions?.();
    return perms?.microphone === 'granted';
  } catch {
    return false;
  }
}

export function getLapworkUpdaterPlugin(): LapworkUpdaterPluginInterface {
  return bridgeOverride?.updaterPlugin ?? nativeLapworkUpdater;
}

export async function syncAndroidStatusBar(
  theme: 'dark' | 'light',
): Promise<void> {
  if (!isAndroidNative()) return;
  try {
    const cssCanvas =
      typeof document !== 'undefined'
        ? getComputedStyle(document.documentElement)
            .getPropertyValue('--canvas')
            .trim()
        : '';
    await StatusBar.setOverlaysWebView({ overlay: false });
    if (cssCanvas) {
      await StatusBar.setBackgroundColor({
        color: cssCanvas,
      });
    }
    await StatusBar.setStyle({
      style: theme === 'dark' ? Style.Dark : Style.Light,
    });
  } catch {
    // Ignore status bar failures on unsupported WebViews
  }
}

export async function triggerAndroidHaptic(
  intensity: 'light' | 'medium' = 'light',
): Promise<void> {
  if (!isAndroidNative()) return;
  try {
    await Haptics.impact({
      style: intensity === 'medium' ? ImpactStyle.Medium : ImpactStyle.Light,
    });
  } catch {
    // Ignore haptics errors
  }
}

export async function updateAndroidTimerNotification(options: {
  status: 'idle' | 'running' | 'paused';
  lectureName: string;
  subject: string;
  startedAtEpochMs: number | null;
  accumulatedMs: number;
}): Promise<void> {
  if (!isAndroidNative()) return;
  try {
    await getLapworkVoicePlugin().updateTimerNotification({
      status: options.status,
      lectureName: options.lectureName || '',
      subject: options.subject || 'General',
      startedAtEpochMs: options.startedAtEpochMs ?? 0,
      accumulatedMs: Math.round(options.accumulatedMs || 0),
    });
  } catch {
    // Ignore notification permission / service errors
  }
}

export function registerAndroidResumeListener(
  onResume: () => void,
): () => void {
  if (!isAndroidNative()) {
    return () => {};
  }

  let handle: PluginListenerHandle | null = null;
  let cancelled = false;

  void CapApp.addListener('appStateChange', ({ isActive }) => {
    if (isActive) {
      onResume();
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

  return () => {
    cancelled = true;
    if (handle) {
      void handle.remove();
      handle = null;
    }
  };
}
