/// <reference types="vite/client" />

import type {
  ActiveTimerState,
  ChapterItem,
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
  chapter?: string | null;
  subtractedMs: number;
  voiceWakeStage?: 'off' | 'standby' | 'awake';
  voiceStatus?: 'off' | 'starting' | 'listening' | 'error';
  voiceFeedback?: string | null;
  presenceMonitoring?: boolean;
  mode?: 'stopwatch' | 'pomodoro';
  phase?: 'stopwatch' | 'pomodoro' | 'overtime' | 'block-complete' | 'break';
  targetMs?: number;
  round?: number;
  roundsBeforeLong?: number;
  breakRemainingSec?: number;
  onBreak?: boolean;
  microBreak?: {
    phase: 'heads-up' | 'ready' | 'resting';
    cue: string;
    durationSeconds: number;
    remainingSeconds: number;
  } | null;
  flowOfferMinutes?: number | null;
  undoHint?: {
    kind: 'discard' | 'save';
    expiresAtMs: number;
  } | null;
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

export interface VoiceModelProgressPayload {
  target?: 'silero' | 'whisper' | 'vosk';
  stage: 'downloading' | 'preparing' | 'ready';
  percent: number;
  downloadedMb: number;
  totalMb: number;
}

export interface VoiceModelStatusPayload {
  ready: boolean;
  modelName: string;
  sizeMb: number;
}

export interface AllVoiceModelsStatusPayload {
  silero: VoiceModelStatusPayload;
  whisper: VoiceModelStatusPayload;
  vosk: VoiceModelStatusPayload;
}

export type NeuralTtsVoice =
  | 'hi-IN-SwaraNeural'
  | 'hi-IN-MadhurNeural'
  | 'en-IN-NeerjaNeural'
  | 'en-IN-PrabhatNeural';

export interface NeuralTtsRequest {
  text: string;
  voice?: NeuralTtsVoice;
  rate?: number;
}

export type NeuralTtsResponse =
  | {
      ok: true;
      audioBase64: string;
      mimeType: 'audio/mpeg';
      cached: boolean;
    }
  | {
      ok: false;
      error: string;
    };

export interface GeminiConfigPayload {
  configured: boolean;
  maskedKey: string;
  model: string;
  endpointMode?: 'developer' | 'vertex_express';
  encryptionAvailable: boolean;
  poolSize?: number;
}

export interface GeminiApiKeyPoolEntryPayload {
  id: string;
  label: string;
  maskedKey: string;
  status: 'active' | 'ready' | 'cooldown';
  cooldownUntilMs: number | null;
  lastError?: string;
}

export type GeminiErrorCode =
  | 'NO_KEY'
  | 'AUTH'
  | 'QUOTA'
  | 'SERVER'
  | 'TIMEOUT'
  | 'NETWORK'
  | 'API_ERROR';

export interface GeminiInterpretRequestPayload {
  wavBase64: string;
  wakeWord: string;
  wakeStage: 'standby' | 'awake';
  activeTimer: {
    status: 'idle' | 'running' | 'paused';
    lectureName: string;
    subject: string;
    netMinutes: number;
    timerMode?: 'stopwatch' | 'pomodoro';
    focusPhase?: 'focus' | 'overtime';
    onBreak?: boolean;
    breakRemainingMinutes?: number;
  };
  tags: Array<{ code: string; label: string }>;
  subjectChapters?: string[];
  canUndoDiscard?: boolean;
}

export interface PresenceModelProgressPayload {
  stage: 'downloading' | 'ready';
  percent: number;
  downloadedMb: number;
  totalMb: number;
}

export interface PresenceModelStatusPayload {
  ready: boolean;
  sizeMb: number;
}

export interface IdleNudgeConfigPayload {
  enabled: boolean;
  firstMinutes: number;
  repeatMinutes: number;
}

export interface IdleNudgeStatusPayload {
  config: IdleNudgeConfigPayload;
  snoozedUntilMs: number;
  nudgeActive: boolean;
}

export interface IdleNudgeLiveStatusPayload {
  enabled: boolean;
  firstMinutes: number;
  repeatMinutes: number;
  timerStatus: 'idle' | 'running' | 'paused';
  activeSecondsAccumulated: number;
  nextNudgeInSeconds: number | null;
  snoozedUntilMs: number;
  isSuppressedByFocus: boolean;
  isSuppressedByAway: boolean;
  isSuppressedByBreak?: boolean;
  isQuickRepeat?: boolean;
  nextTriggerAtMs?: number | null;
  nudgeActive: boolean;
}

export interface MiniNudgeStatePayload {
  active: boolean;
  durationMs: number;
  idleMinutes: number;
  target?: 'main' | 'mini' | 'standalone';
  activatedAtMs?: number;
  theme?: 'light' | 'dark';
}

export interface MiniDockStatePayload {
  mode: 'docked' | 'floating';
  edge: 'left' | 'right';
  expanded: boolean;
  dockedY: number | null;
  floatBounds: { x: number; y: number; width: number; height: number } | null;
  promptActive: boolean;
}

export interface UpdateInfoPayload {
  version?: string;
  releaseNotes?: string;
  percent?: number;
  message?: string;
}

export interface PersistedUpdateState {
  status:
    | 'idle'
    | 'checking'
    | 'available'
    | 'downloading'
    | 'ready'
    | 'up-to-date'
    | 'error';
  version?: string;
  releaseNotes?: string;
  percent?: number;
}

export interface ElectronAPI {
  getAppVersion: () => Promise<string>;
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
  getChapters: () => Promise<ChapterItem[]>;
  upsertChapter: (chapter: ChapterItem) => Promise<IpcResult>;
  saveChaptersBulk: (chapters: ChapterItem[]) => Promise<IpcResult>;
  deleteChapter: (id: string) => Promise<IpcResult>;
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
  minimizeMiniToTaskbar: () => Promise<void>;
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
  getMiniDockState?: () => Promise<MiniDockStatePayload>;
  setMiniDockExpanded?: (expanded: boolean) => Promise<MiniDockStatePayload>;
  setMiniDockWideClock?: (wide: boolean) => Promise<{ ok: boolean }>;
  toggleMiniDockMode?: () => Promise<MiniDockStatePayload>;
  startMiniDrag?: () => Promise<{ ok: boolean }>;
  moveMiniDrag?: () => void;
  endMiniDrag?: () => Promise<MiniDockStatePayload>;
  onMiniDockState?: (
    callback: (payload: MiniDockStatePayload) => void,
  ) => () => void;

  checkForUpdates: () => Promise<{
    ok: boolean;
    packaged: boolean;
    downloading?: boolean;
    message?: string;
  }>;
  getUpdateState: () => Promise<PersistedUpdateState>;
  onUpdateChecking: (callback: (data: UpdateInfoPayload) => void) => () => void;
  onUpdateAvailable: (callback: (data: { version: string; releaseNotes?: string }) => void) => () => void;
  onUpdateProgress: (callback: (data: { percent: number; version?: string }) => void) => () => void;
  onUpdateDownloaded: (callback: (data: { version: string; releaseNotes?: string }) => void) => () => void;
  onUpdateNotAvailable: (callback: (data: { version?: string }) => void) => () => void;
  onUpdateError: (callback: (data: { message: string }) => void) => () => void;
  installUpdateAndRestart: () => void;
  downloadUpdate: () => void;

  voiceStart: (options?: { wakeWord?: string; extraTags?: string[] }) => Promise<{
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

  voiceGetModelStatus: () => Promise<VoiceModelStatusPayload>;
  voicePrepareModel: () => Promise<{
    ok: boolean;
    modelUrl?: string;
    error?: string;
    status: VoiceModelStatusPayload;
  }>;
  voiceDeleteModel: () => Promise<{ success: boolean; error?: string }>;
  onVoiceModelProgress: (
    callback: (progress: VoiceModelProgressPayload) => void,
  ) => () => void;
  voiceGetAllModelStatuses: () => Promise<AllVoiceModelsStatusPayload>;
  voicePrepareSilero: () => Promise<{
    ok: boolean;
    sileroUrl?: string | null;
    error?: string;
    statuses: AllVoiceModelsStatusPayload;
  }>;
  voiceDeleteSilero: () => Promise<{ success: boolean; error?: string }>;
  voicePrepareWhisper: () => Promise<{
    ok: boolean;
    hfModelRootUrl?: string | null;
    ortBaseUrl?: string | null;
    error?: string;
    statuses: AllVoiceModelsStatusPayload;
  }>;
  voiceDeleteWhisper: () => Promise<{ success: boolean; error?: string }>;
  voicePrepareHybridRuntime: (options?: {
    downloadSileroIfMissing?: boolean;
  }) => Promise<{
    ok: boolean;
    baseUrl?: string;
    sileroUrl?: string | null;
    ortBaseUrl?: string | null;
    hfModelRootUrl?: string | null;
    voskUrl?: string | null;
    error?: string;
    statuses: AllVoiceModelsStatusPayload;
  }>;
  voiceGetGeminiConfig: () => Promise<GeminiConfigPayload>;
  voiceSetGeminiConfig: (options: {
    apiKey?: string;
    model?: string;
  }) => Promise<GeminiConfigPayload>;
  voiceClearGeminiKey: () => Promise<GeminiConfigPayload>;
  voiceGetApiKeyPool?: () => Promise<GeminiApiKeyPoolEntryPayload[]>;
  voiceAddApiKey?: (options: { apiKey: string; label?: string }) => Promise<{
    ok: boolean;
    duplicate?: boolean;
    error?: string;
    pool: GeminiApiKeyPoolEntryPayload[];
    config: GeminiConfigPayload;
  }>;
  voiceRemoveApiKey?: (options: { id: string }) => Promise<{
    ok: boolean;
    pool: GeminiApiKeyPoolEntryPayload[];
    config: GeminiConfigPayload;
  }>;
  voiceResetKeyCooldowns?: () => Promise<GeminiApiKeyPoolEntryPayload[]>;
  voiceTestGeminiKey: (options?: {
    apiKey?: string;
    model?: string;
  }) => Promise<{
    ok: boolean;
    latencyMs?: number;
    model: string;
    endpointMode?: 'developer' | 'vertex_express';
    errorCode?: GeminiErrorCode;
    error?: string;
  }>;
  voiceGeminiInterpret: (req: GeminiInterpretRequestPayload) => Promise<{
    ok: boolean;
    rawText?: string;
    latencyMs?: number;
    endpointMode?: 'developer' | 'vertex_express';
    errorCode?: GeminiErrorCode;
    error?: string;
  }>;
  synthesizeNeuralTts?: (req: NeuralTtsRequest) => Promise<NeuralTtsResponse>;

  presenceGetModelStatus: () => Promise<PresenceModelStatusPayload>;
  presencePrepareModel: () => Promise<{
    ok: boolean;
    modelUrl?: string;
    wasmRootUrl?: string;
    error?: string;
    status: PresenceModelStatusPayload;
  }>;
  presenceDeleteModel: () => Promise<{ success: boolean; error?: string }>;
  onPresenceModelProgress: (
    callback: (progress: PresenceModelProgressPayload) => void,
  ) => () => void;
  appOpenMainFromPresencePause: () => Promise<{ ok: boolean }>;

  appGetIdleNudgeConfig: () => Promise<IdleNudgeStatusPayload>;
  appGetIdleNudgeStatus: () => Promise<IdleNudgeLiveStatusPayload>;
  getMiniNudgeState: () => Promise<MiniNudgeStatePayload>;
  getMainNudgeState?: () => Promise<MiniNudgeStatePayload>;
  getNudgeState?: () => Promise<MiniNudgeStatePayload>;
  setMainNudgeHover?: (hovering: boolean) => Promise<{ ok: boolean }>;
  setNudgeSnoozeOpen?: (open: boolean) => Promise<{ ok: boolean }>;
  focusNudgeWindow?: () => Promise<{ ok: boolean }>;
  appSetIdleNudgeConfig: (
    patch: Partial<IdleNudgeConfigPayload>,
  ) => Promise<IdleNudgeStatusPayload>;
  snoozeIdleNudge: (minutes?: number) => Promise<{ snoozedUntilMs: number }>;
  clearIdleNudgeSnooze: () => Promise<{ snoozedUntilMs: number }>;
  dismissIdleNudge: (
    reason?: 'acknowledged' | 'ignored',
  ) => Promise<{ ok: boolean }>;
  setIdleNudgeInteracting: (interacting: boolean) => Promise<{ ok: boolean }>;
  resizeMiniForSnooze: (expanded: boolean) => Promise<{ ok: boolean }>;
  resizeMiniForPrompt?: (
    expanded: boolean,
    extraHeight?: number,
  ) => Promise<{ ok: boolean }>;
  testIdleNudgeNow: () => Promise<{ ok: boolean }>;
  onMiniNudgeState: (
    callback: (payload: MiniNudgeStatePayload) => void,
  ) => () => void;
  onMainNudgeState?: (
    callback: (payload: MiniNudgeStatePayload) => void,
  ) => () => void;
  onNudgeState?: (
    callback: (payload: MiniNudgeStatePayload) => void,
  ) => () => void;

  appGetLaunchMode: () => Promise<{ hiddenVoice: boolean; hidden?: boolean }>;
  appGetLoginItem?: () => Promise<{ enabled: boolean; packaged: boolean }>;
  appSetLoginItem?: (
    enabled: boolean,
  ) => Promise<{ ok: boolean; enabled: boolean; error?: string }>;
  appGetWakeStartup: () => Promise<{ enabled: boolean; packaged: boolean }>;
  appSetWakeStartup: (
    enabled: boolean,
  ) => Promise<{ ok: boolean; enabled: boolean; error?: string }>;
  appRevealFromVoice: () => Promise<{
    mode?: 'main' | 'mini';
    revealedMini: boolean;
    revealedMain?: boolean;
  }>;
  appVoiceWakeActivate?: () => Promise<{
    mode: 'main' | 'mini';
    revealedMini: boolean;
    revealedMain: boolean;
  }>;
  voiceSetPowerSaveBlocker?: (
    enabled: boolean,
  ) => Promise<{ ok: boolean; active: boolean }>;
  appOpenMainFromVoice: () => Promise<{ ok: boolean }>;
  appMinimizeFromVoice?: () => Promise<{
    ok: boolean;
    mode?: 'mini' | 'taskbar';
  }>;
  onWindowVisibilityChanged?: (
    callback: (payload: {
      mode: 'full' | 'mini' | 'taskbar' | 'tray';
    }) => void,
  ) => () => void;
  appSendWindowToBack?: () => Promise<{
    ok: boolean;
    target?: 'main' | 'mini' | 'none';
  }>;
  appHideToTrayFromVoice: () => Promise<{ ok: boolean }>;
  appToggleMiniWindow: () => Promise<{ visible: boolean }>;
  appSetMiniWindowMode: (enabled: boolean) => Promise<{ visible: boolean }>;
  appSetTitlebarTheme?: (
    theme: 'dark' | 'light',
  ) => Promise<{ ok: boolean }>;
  appGetCloseToTray: () => Promise<{ enabled: boolean }>;
  appSetCloseToTray: (
    enabled: boolean,
  ) => Promise<{ ok: boolean; enabled: boolean; error?: string }>;
  onPowerResume: (callback: () => void) => () => void;

  stagingTestConnection?: () => Promise<StagingPushResult>;
  stagingPushDate?: (dateIst?: string) => Promise<StagingPushResult>;
  stagingGetStatus?: () => Promise<StagingStatusSnapshot>;
  stagingSaveSecret?: (
    secret: string,
  ) => Promise<{ ok: boolean; hasSecret: boolean }>;
  stagingHasSecret?: () => Promise<{ hasSecret: boolean }>;
  onStagingStatusUpdated?: (
    callback: (event: StagingStatusUpdatedEvent) => void,
  ) => () => void;

  dbGetMirrorBackupStatus?: () => Promise<MirrorBackupStatusPayload>;
  dbMirrorBackupNow?: () => Promise<{
    ok: boolean;
    error?: string;
    status: MirrorBackupStatusPayload;
  }>;
  dbOpenMirrorBackupFolder?: () => Promise<{
    ok: boolean;
    dir?: string;
    error?: string;
  }>;
  dbChooseMirrorBackupDir?: () => Promise<{
    ok: boolean;
    canceled?: boolean;
    dir?: string;
    error?: string;
    status: MirrorBackupStatusPayload;
  }>;
  dbRestoreFromMirrorDialog?: () => Promise<{
    ok: boolean;
    canceled?: boolean;
    filePath?: string;
    sessionCount?: number;
    error?: string;
    status?: MirrorBackupStatusPayload;
  }>;
  onMirrorBackupStatusUpdated?: (
    callback: (status: MirrorBackupStatusPayload) => void,
  ) => () => void;
}

export interface MirrorBackupStatusPayload {
  enabled: boolean;
  dir: string;
  defaultDir: string;
  customDir: string;
  isGoogleDriveDetected: boolean;
  lastBackupAt: string | null;
  lastBackupError: string | null;
  snapshotCount: number;
  latestExists: boolean;
  latestSizeBytes: number;
}

export interface StagingPushLogRow {
  date: string;
  status: string;
  pushedAt: string | null;
  sessionsPushed: number;
  lastError: string | null;
  pushedSessionIds?: string[];
}

export interface StagingStatusSnapshot {
  enabled: boolean;
  webhookUrl: string;
  pushTimeIst: string;
  pushEmptyDays: boolean;
  hasSecret: boolean;
  nextScheduledPushIst: string | null;
  lastPushedDate: string | null;
  lastPushedAt: string | null;
  lastSessionsPushed: number;
  lastError: string | null;
  recentLogs: StagingPushLogRow[];
}

export interface StagingPushResult {
  ok: boolean;
  date?: string;
  sessionsPushed?: number;
  activeSessionRunning?: boolean;
  pong?: boolean;
  error?: string;
}

export interface StagingStatusUpdatedEvent {
  status: StagingStatusSnapshot;
  notify?: {
    date: string;
    sessionsPushed: number;
    isAuto: boolean;
  };
}

declare global {
  const __APP_VERSION__: string | undefined;

  interface Window {
    electronAPI: ElectronAPI;
  }
}
