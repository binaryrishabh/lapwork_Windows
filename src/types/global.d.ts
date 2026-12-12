/// <reference types="vite/client" />

import type {
  ActiveTimerState,
  SessionUpdatePatch,
  StudySession,
} from './study';

export interface IpcResult {
  success: boolean;
  error?: string;
}

export interface TimerSnapshotPayload {
  status: 'idle' | 'running' | 'paused';
  elapsedMs: number;
  lectureName: string;
  subject: string;
  subtractedMs: number;
  receivedAt?: number;
}

export interface VoiceEngineEventPayload {
  type: 'status' | 'transcript' | 'error';
  status?: 'off' | 'starting' | 'listening' | 'error';
  locale?: string;
  text?: string;
  confidence?: number;
  code?: string;
  message?: string;
}

export interface ElectronAPI {
  getAppVersion: () => string;
  getPlatform: () => NodeJS.Platform;

  onGlobalShortcut: (callback: (key: string) => void) => void;
  removeGlobalShortcutListener: () => void;

  saveSession: (session: Partial<StudySession> & { id: string; date: string; totalMs: number }) => Promise<IpcResult>;
  upsertSession: (session: StudySession) => Promise<IpcResult>;
  getSessions: (includeDeleted?: boolean) => Promise<StudySession[]>;
  deleteSession: (id: string) => Promise<IpcResult>;
  getSessionsByDate: (date: string) => Promise<StudySession[]>;
  updateSession: (id: string, patch: SessionUpdatePatch) => Promise<IpcResult>;
  softDeleteSession: (id: string) => Promise<IpcResult>;
  markSessionsSynced: (ids: string[]) => Promise<IpcResult>;
  getSettings: () => Promise<Record<string, string>>;
  setSetting: (key: string, value: string) => Promise<IpcResult>;
  getTimerState: () => Promise<ActiveTimerState | null>;
  saveTimerState: (payload: ActiveTimerState) => Promise<IpcResult>;

  updateRunningState: (snapshot: TimerSnapshotPayload) => void;

  onBeforeClose: (callback: () => void) => void;
  removeBeforeCloseListener: () => void;
  confirmQuit: () => Promise<void>;
  getIsRunning: () => Promise<boolean>;

  onGetStopwatchState: (callback: () => void) => void;
  removeGetStopwatchStateListener: () => void;
  onStopwatchStateUpdate: (callback: (data: TimerSnapshotPayload) => void) => void;
  removeStopwatchStateListener: () => void;

  restoreMainWindow: () => Promise<void>;
  sendStopwatchCommand: (command: string) => void;
  minimizeToTray: () => Promise<void>;
  sendElapsedToMain: (elapsedMs: number) => void;

  onSyncElapsedFromMini: (callback: (elapsedMs: number) => void) => void;
  removeSyncElapsedFromMiniListener: () => void;
  restoreMainWindowAndClose: () => Promise<void>;
  resizeMiniWindow: (width: number, height: number) => Promise<void>;

  sendDistractionWithName: (name: string) => void;
  onDistractionStopWithName: (callback: (name: string) => void) => void;
  removeDistractionStopWithNameListener: () => void;

  onWindowBlur: (callback: () => void) => void;
  removeWindowBlurListener: () => void;
  onWindowFocus: (callback: () => void) => void;
  removeWindowFocusListener: () => void;
  focusMiniWindow: () => void;
  setMiniMaxSize: (width: number, height: number) => Promise<void>;
  setMiniMinSize: (width: number, height: number) => Promise<void>;

  onUpdateAvailable: (callback: (data: { version: string }) => void) => void;
  onUpdateProgress: (callback: (data: { percent: number }) => void) => void;
  onUpdateDownloaded: (callback: (data: { version: string }) => void) => void;
  installUpdateAndRestart: () => void;
  onUpdateError: (callback: (data: { message: string }) => void) => void;
  downloadUpdate: () => void;

  voiceStart: (options?: { wakeWord?: string }) => Promise<{
    success: boolean;
    status: 'off' | 'starting' | 'listening' | 'error';
    error?: string;
  }>;
  voiceStop: () => Promise<{ success: boolean }>;
  voiceStatus: () => Promise<{
    status: 'off' | 'starting' | 'listening' | 'error';
    wakeWord: string;
    locale?: string;
    error?: string;
  }>;
  onVoiceEvent: (callback: (data: VoiceEngineEventPayload) => void) => void;
  removeVoiceEventListener: () => void;
  onVoiceToggleRequest: (callback: () => void) => void;
  removeVoiceToggleRequestListener: () => void;
}

declare global {
  interface Window {
    electronAPI: ElectronAPI;
  }
}
