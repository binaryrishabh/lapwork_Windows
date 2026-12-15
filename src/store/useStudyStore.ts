import { create } from 'zustand';
import { v4 as uuidv4 } from 'uuid';
import { getPlatformAdapter } from '../platform';
import type {
  FirebaseClientStatus,
  FirebaseSyncClient,
} from '../services/firebaseSync';
import {
  buildDaySyncPayload,
  pushDayToSheets,
  testSheetsWebhook,
  type FetchLike,
  type SheetsSyncResult,
} from '../services/sheetsSync';
import {
  parseFirebaseConfig,
  resolveSessionMerge,
  shouldAcceptRemoteTimer,
} from '../services/syncConflict';
import {
  isSpeaking,
  resolveTtsConfigFromSettings,
  setTtsConfig,
  speakFeedback,
} from '../services/ttsService';
import {
  getHybridVoiceController,
  type HybridEngineStatus,
  type VoiceEngineMode,
} from '../services/hybridVoiceController';
import {
  filterCommandsForStandbyWake,
  parseVoiceCommands,
  parseVoiceTranscript,
  type VoiceCommand,
} from '../services/voiceCommandParser';
import {
  executeVoiceCommand,
  getVoiceController,
  type VoiceExecutionResult,
  type VoiceStatus,
} from '../services/voiceService';
import {
  releaseCachedVoskModel,
  type VoiceMicSensitivity,
} from '../services/voskVoiceEngine';
import {
  getPresenceMonitorService,
  releaseCachedPresenceModel,
  type PresenceStatus,
} from '../services/presenceService';
import type {
  PresenceModelProgressPayload,
  PresenceModelStatusPayload,
  VoiceModelProgressPayload,
  VoiceModelStatusPayload,
} from '../types/global';
import {
  getLocalDateKey,
  type ActiveTimerState,
  type BreakKind,
  type BreakState,
  type ChapterItem,
  type DailyBreakStats,
  type MicroBreakRuntime,
  type MicroBreakSettings,
  type PomodoroConfig,
  type PomodoroPresetId,
  type SessionItemType,
  type SessionUpdatePatch,
  type StudySession,
  type StudyTag,
  type TagPresetPack,
  type TimerMode,
  type UndoSnapshot,
} from '../types/study';
import {
  appendBreakStatsEntry,
  calculateFlowmodoroBreakMinutes,
  clampPomodoroValue,
  computeBreakElapsedSeconds,
  computeBreakRemainingSeconds,
  createIdleBreakState,
  FLOWMODORO_MIN_ELIGIBLE_SECONDS,
  getNextBreakSpec,
  parseBreakLogByDate,
  POMODORO_LIMITS,
  resolvePomodoroConfig,
} from '../utils/pomodoro';
import {
  advanceMicroBreakRuntime,
  createInitialMicroBreakRuntime,
  resolveMicroBreakSettings,
} from '../utils/microBreaks';
import {
  buildDeterministicChapterId,
  buildInitialSeededChapters,
  CHAPTERS_SEEDED_SETTING_KEY,
  getChaptersForSubject,
  matchChapterInSubject,
  normalizeChapterSubjectCode,
  toCleanChapterTitle,
} from '../utils/gateChapters';
import { extractDateKey, shiftLocalDateKey } from '../utils/studyMetrics';
import {
  playBlockCompleteChime,
  playBreakCompleteChime,
  playSleepChime,
  playWakeChime,
} from '../utils/chime';
import { getActiveTagsFromSettings, getPresetPackTags } from '../utils/subjects';
import { normalizeVideoDurationSeconds } from '../utils/videoLength';

export type SheetsSyncStatus =
  | 'unconfigured'
  | 'idle'
  | 'syncing'
  | 'synced'
  | 'error';

export type CloudSyncStatus =
  | 'unconfigured'
  | 'connecting'
  | 'connected'
  | 'offline'
  | 'error';

export type SettingsTabId = 'general' | 'voice' | 'guard' | 'sync' | 'updates';
export type AppTabId = 'focus' | 'history' | 'analytics' | 'settings';

export interface CloudActionResult {
  ok: boolean;
  error?: string;
  count?: number;
}

export interface VoiceToastNotice {
  id: number;
  message: string;
  tone: 'success' | 'info' | 'warning';
  hasUndoAction?: boolean;
}

export interface DiscardUndoSnapshot {
  snapshot: ActiveTimerState;
  discardedAtMs: number;
  expiresAtMs: number;
  kind?: 'discard' | 'save';
  savedSessionId?: string;
  vaultId?: string;
}

export type RestoreUndoVaultResult =
  | { ok: true; snapshot: UndoSnapshot; message: string }
  | {
      ok: false;
      reason: 'active_session_exists' | 'empty';
      message: string;
    };

export const UNDO_VAULT_SETTING_KEY = 'undo_vault_v1';
export const MAX_UNDO_VAULT_ENTRIES = 2;

export type VoiceWakeStage = 'off' | 'standby' | 'awake';

export const UNDO_WINDOW_MS = 15000;
const DISCARD_UNDO_WINDOW_MS = UNDO_WINDOW_MS;
let voiceToastCounter = 0;
let awakeWindowTimer: ReturnType<typeof setTimeout> | null = null;
let discardUndoTimer: ReturnType<typeof setTimeout> | null = null;
let hybridUnsubscribe: (() => void) | null = null;
let lastPartialWakeAtMs = 0;
let lastPresenceConfigSig = '';
let lastEngineTickAtMs = 0;
let lastNotifiedPomodoroSessionId: string | null = null;
let breakCompleteInFlight = false;

let appNavigateHandler:
  | ((target: AppTabId, settingsTab?: SettingsTabId) => void)
  | null = null;
let appThemeHandler:
  | ((theme: 'dark' | 'light' | 'toggle') => 'dark' | 'light')
  | null = null;

export function registerAppVoiceUiHandlers(
  handlers: {
    navigateTo: (target: AppTabId, settingsTab?: SettingsTabId) => void;
    applyTheme: (theme: 'dark' | 'light' | 'toggle') => 'dark' | 'light';
  } | null,
): void {
  appNavigateHandler = handlers?.navigateTo ?? null;
  appThemeHandler = handlers?.applyTheme ?? null;
}

function clearDiscardUndoTimer() {
  if (discardUndoTimer !== null) {
    clearTimeout(discardUndoTimer);
    discardUndoTimer = null;
  }
}

export const DEFAULT_VOICE_AWAKE_SECONDS = 60;

export function getVoiceAwakeDurationMs(
  settings: Record<string, string>,
): number {
  const raw = settings.voice_awake_seconds;
  if (raw === undefined || raw === '') return DEFAULT_VOICE_AWAKE_SECONDS * 1000;
  const parsed = Number(raw);
  if (parsed === 0) return 0;
  if (parsed === 30 || parsed === 60 || parsed === 180) {
    return parsed * 1000;
  }
  return DEFAULT_VOICE_AWAKE_SECONDS * 1000;
}

export function isCleanPartialWake(
  transcript: string,
  wakeWord: string = 'timer',
): boolean {
  const clean = (transcript || '')
    .toLowerCase()
    .replace(/[.,!?;:"'()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;

  const normWake =
    (wakeWord || 'timer')
      .toLowerCase()
      .replace(/[.,!?;:"'()[\]{}]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim() || 'timer';

  const variants =
    normWake === 'timer'
      ? [
          'timer',
          'tymer',
          'hey timer',
          'ok timer',
          'okay timer',
        ]
      : [
          normWake,
          `hey ${normWake}`,
          `ok ${normWake}`,
          `okay ${normWake}`,
        ];
  return variants.includes(clean);
}

function clearAwakeWindowTimer(): void {
  if (awakeWindowTimer !== null) {
    clearTimeout(awakeWindowTimer);
    awakeWindowTimer = null;
  }
}

function syncVoiceStageToControllers(stage: VoiceWakeStage): void {
  getVoiceController().setStage?.(stage);
  if (
    typeof window === 'undefined' ||
    typeof window.electronAPI?.voicePrepareHybridRuntime === 'function'
  ) {
    getHybridVoiceController().setStage(stage);
  }
}

const PENDING_DATES_SETTING_KEY = 'sheets_pending_dates';
const LAST_SYNC_SETTING_KEY = 'sheets_last_sync_at';

let customSheetsFetchImpl: FetchLike | null = null;
let sheetsDebounceTimer: ReturnType<typeof setTimeout> | null = null;
let isFlushingSheets = false;
let tagMutationQueue: Promise<void> = Promise.resolve();

function enqueueTagMutation<T>(fn: () => Promise<T>): Promise<T> {
  const next = tagMutationQueue.then(fn, fn);
  tagMutationQueue = next.then(
    () => undefined,
    () => undefined,
  );
  return next;
}

export function setSheetsFetchImpl(fetchImpl: FetchLike | null): void {
  customSheetsFetchImpl = fetchImpl;
}

export function clearSheetsSyncDebounce(): void {
  if (sheetsDebounceTimer !== null) {
    clearTimeout(sheetsDebounceTimer);
    sheetsDebounceTimer = null;
  }
}

function parsePendingDates(raw?: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const unique = new Set<string>();
    for (const item of parsed) {
      const key = typeof item === 'string' ? extractDateKey(item) : '';
      if (key) unique.add(key);
    }
    return Array.from(unique);
  } catch {
    return [];
  }
}

function deriveIdleSheetsStatus(
  settings: Record<string, string>,
  pendingDates: string[],
  lastSyncAt: string | null,
): SheetsSyncStatus {
  const url = (settings.sheets_webhook_url || '').trim();
  if (!url) return 'unconfigured';
  if (pendingDates.length > 0) return 'idle';
  if (lastSyncAt) return 'synced';
  return 'idle';
}

let cachedFirebaseClient: FirebaseSyncClient | null = null;

async function getFirebaseSyncClient(): Promise<FirebaseSyncClient> {
  if (cachedFirebaseClient) return cachedFirebaseClient;
  const mod = await import('../services/firebaseSync');
  cachedFirebaseClient = mod.getFirebaseSyncClient();
  return cachedFirebaseClient;
}

function pushTimerIfConnected(timer: ActiveTimerState): void {
  if (cachedFirebaseClient?.isConnected()) {
    cachedFirebaseClient.pushActiveTimer(timer);
  }
}

function pushSessionIfConnected(session: StudySession): void {
  if (cachedFirebaseClient?.isConnected()) {
    void cachedFirebaseClient.pushSession(session).catch(() => {
      // Non-blocking outbound cloud sync; local SQLite remains primary
    });
  }
}

function mapFirebaseStatus(
  clientStatus: FirebaseClientStatus,
  enabled: boolean,
): CloudSyncStatus {
  if (!enabled) return 'unconfigured';
  switch (clientStatus) {
    case 'connecting':
      return 'connecting';
    case 'connected':
      return 'connected';
    case 'error':
      return 'error';
    case 'disconnected':
    default:
      return typeof navigator !== 'undefined' && navigator.onLine === false
        ? 'offline'
        : 'unconfigured';
  }
}

export function computeNetElapsedMs(
  timer: ActiveTimerState,
  nowMs: number = Date.now(),
): number {
  if (timer.status === 'running' && timer.startedAtEpochMs !== null) {
    return Math.max(
      0,
      timer.accumulatedMs + Math.max(0, nowMs - timer.startedAtEpochMs),
    );
  }
  return Math.max(0, timer.accumulatedMs);
}

export function computeRawElapsedMs(
  timer: ActiveTimerState,
  nowMs: number = Date.now(),
): number {
  return Math.max(0, computeNetElapsedMs(timer, nowMs) + timer.subtractedMs);
}

const VALID_SESSION_ITEM_TYPES = new Set<SessionItemType>([
  'Lecture',
  'Annotated Notes',
  'PYQ',
  'HW',
  'Revision',
]);

function normalizeItemTypeValue(raw: unknown): SessionItemType | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return VALID_SESSION_ITEM_TYPES.has(trimmed as SessionItemType)
    ? (trimmed as SessionItemType)
    : null;
}

function normalizeNotesDoneValue(raw: unknown): boolean | null {
  if (raw === true || raw === 1 || raw === '1') return true;
  if (raw === false || raw === 0 || raw === '0') return false;
  return null;
}

function normalizeSubtractedSecondsValue(raw: unknown): number {
  const n = Number(raw ?? 0);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.round(n);
}

export function parseUndoVaultJson(raw?: string | null): UndoSnapshot[] {
  if (!raw || typeof raw !== 'string') return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: UndoSnapshot[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const r = item as Record<string, any>;
      const elapsedSeconds = Math.max(0, Math.round(Number(r.elapsedSeconds ?? 0) || 0));
      if (elapsedSeconds <= 0) continue;
      out.push({
        id: typeof r.id === 'string' && r.id.trim() ? r.id.trim() : uuidv4(),
        kind: r.kind === 'save' ? 'save' : 'discard',
        title: typeof r.title === 'string' ? r.title : 'Untitled Session',
        subject:
          typeof r.subject === 'string' && r.subject.trim()
            ? r.subject.trim()
            : 'General',
        chapter:
          typeof r.chapter === 'string' && r.chapter.trim()
            ? r.chapter.trim()
            : null,
        elapsedSeconds,
        videoDurationSeconds: normalizeVideoDurationSeconds(r.videoDurationSeconds),
        subtractedSeconds: normalizeSubtractedSecondsValue(r.subtractedSeconds),
        subtractedMs:
          typeof r.subtractedMs === 'number' && Number.isFinite(r.subtractedMs)
            ? Math.round(r.subtractedMs)
            : normalizeSubtractedSecondsValue(r.subtractedSeconds) * 1000,
        rawMs:
          typeof r.rawMs === 'number' && Number.isFinite(r.rawMs)
            ? Math.max(0, Math.round(r.rawMs))
            : undefined,
        itemType: normalizeItemTypeValue(r.itemType),
        notesDone: normalizeNotesDoneValue(r.notesDone),
        notes: typeof r.notes === 'string' ? r.notes : '',
        startedAt: typeof r.startedAt === 'string' && r.startedAt ? r.startedAt : null,
        savedSessionId:
          typeof r.savedSessionId === 'string' && r.savedSessionId
            ? r.savedSessionId
            : null,
        createdAt:
          typeof r.createdAt === 'number' && Number.isFinite(r.createdAt)
            ? r.createdAt
            : Date.now(),
      });
      if (out.length >= MAX_UNDO_VAULT_ENTRIES) break;
    }
    return out;
  } catch {
    return [];
  }
}

function buildUndoSnapshotFromTimer(
  timer: ActiveTimerState,
  netMs: number,
  rawMs: number,
  kind: 'discard' | 'save',
  nowMs: number,
  savedSessionId?: string,
): UndoSnapshot {
  const elapsedSeconds = Math.max(1, Math.round(netMs / 1000));
  const subSec = normalizeSubtractedSecondsValue(timer.subtractedSeconds);
  return {
    id: uuidv4(),
    kind,
    title: timer.lectureName.trim() || 'Untitled Session',
    subject: timer.subject || 'General',
    chapter:
      typeof timer.chapter === 'string' && timer.chapter.trim()
        ? timer.chapter.trim()
        : null,
    elapsedSeconds,
    videoDurationSeconds: normalizeVideoDurationSeconds(timer.videoDurationSeconds),
    subtractedSeconds: subSec,
    subtractedMs: Math.round(timer.subtractedMs || 0),
    rawMs: Math.round(rawMs),
    itemType: normalizeItemTypeValue(timer.itemType),
    notesDone: normalizeNotesDoneValue(timer.notesDone),
    notes: timer.note || '',
    startedAt: timer.sessionStartedAtIso || new Date(nowMs).toISOString(),
    savedSessionId: savedSessionId ?? null,
    createdAt: nowMs,
  };
}

export function createIdleTimerState(
  deviceId: string = '',
  version: number = 0,
  nowMs: number = Date.now(),
): ActiveTimerState {
  return {
    status: 'idle',
    sessionId: null,
    lectureName: '',
    subject: 'General',
    chapter: null,
    note: '',
    videoDurationSeconds: null,
    startedAtEpochMs: null,
    sessionStartedAtIso: null,
    accumulatedMs: 0,
    subtractedMs: 0,
    subtractedSeconds: 0,
    itemType: null,
    notesDone: null,
    version,
    updatedAtEpochMs: nowMs,
    updatedByDeviceId: deviceId,
  };
}

function filterSessionsForDate(
  sessions: StudySession[],
  dateKey: string,
): StudySession[] {
  return sessions.filter(
    (s) => !s.deletedAt && (s.date || '').startsWith(dateKey),
  );
}

export interface SubtractResult {
  deductedMs: number;
  remainingMs: number;
}

export interface AdjustResult {
  deltaMs: number;
  remainingMs: number;
}

const MAX_ADJUST_MS = 12 * 60 * 60_000;

export interface StudyStoreState {
  activeTimer: ActiveTimerState;
  sessions: StudySession[];
  todaySessions: StudySession[];
  chapters: ChapterItem[];
  currentDateKey: string;
  settings: Record<string, string>;
  deviceId: string;
  isHydrated: boolean;

  sheetsSyncStatus: SheetsSyncStatus;
  lastSheetsSyncAt: string | null;
  lastSheetsSyncError: string | null;
  pendingSheetDates: string[];

  cloudSyncStatus: CloudSyncStatus;
  cloudSyncError: string | null;
  lastCloudSyncAt: string | null;

  voiceStatus: VoiceStatus;
  voiceWakeStage: VoiceWakeStage;
  voiceLocale: string | null;
  voiceMicLevel: number;
  voicePartialTranscript: string | null;
  voiceModelProgress: VoiceModelProgressPayload | null;
  voiceModelStatus: VoiceModelStatusPayload | null;
  lastVoiceTranscript: string | null;
  lastVoiceTranscriptAt: number | null;
  lastVoiceConfidence: number | null;
  lastVoiceAction: string | null;
  voiceError: string | null;
  lastVoiceToast: VoiceToastNotice | null;
  lastDiscardUndo: DiscardUndoSnapshot | null;
  undoVault: UndoSnapshot[];
  hybridVoiceState: HybridEngineStatus;
  activeNavTab: AppTabId;
  setActiveNavTab: (tab: AppTabId) => void;
  navigateToTab: (target: AppTabId, settingsTab?: SettingsTabId) => void;
  applyThemeCommand: (theme: 'dark' | 'light' | 'toggle') => 'dark' | 'light';
  activeSettingsTab: SettingsTabId;
  setActiveSettingsTab: (tab: SettingsTabId | 'focus-guard') => void;
  zenMode: boolean;
  setZenMode: (mode: boolean | 'toggle') => boolean;

  presenceStatus: PresenceStatus;
  presenceError: string | null;
  presenceModelStatus: PresenceModelStatusPayload | null;
  presenceModelProgress: PresenceModelProgressPayload | null;
  autoPausedNotice: { subtractedSeconds: number; timestamp: number } | null;

  timerMode: TimerMode;
  pomodoroConfig: PomodoroConfig;
  pomodoroRoundsCompleted: number;
  activeBreak: BreakState;
  breakHistoryByDate: Record<string, DailyBreakStats>;
  microBreakConfig: MicroBreakSettings;
  microBreakRuntime: MicroBreakRuntime;
  flowmodoroSuggestion: {
    studySeconds: number;
    breakMinutes: number;
    createdAtMs: number;
  } | null;
  pomodoroToastNotice: VoiceToastNotice | null;

  setTimerModeConfig: (patch: {
    timerMode?: TimerMode;
    preset?: PomodoroPresetId;
    focusMinutes?: number;
    shortBreakMinutes?: number;
    longBreakMinutes?: number;
    roundsBeforeLong?: number;
    autoStartBreak?: boolean;
    flowOvertimeEnabled?: boolean;
  }) => Promise<void>;
  setMicroBreakConfig: (patch: Partial<MicroBreakSettings>) => Promise<void>;
  saveAndTakeBreak: (nowMs?: number) => Promise<{
    session: StudySession | null;
    breakMinutes: number;
    kind: BreakKind;
  }>;
  startBreak: (
    minutes?: number,
    kind?: BreakKind,
    nowMs?: number,
  ) => Promise<{ breakMinutes: number; kind: BreakKind }>;
  pauseBreak: (nowMs?: number) => Promise<void>;
  resumeBreak: (nowMs?: number) => Promise<void>;
  extendBreak: (minutes: number, nowMs?: number) => Promise<{ targetSeconds: number }>;
  skipBreak: (nowMs?: number) => Promise<{ recordedSeconds: number }>;
  dismissFlowmodoroSuggestion: () => void;
  startMicroBreakNow: (nowMs?: number) => void;
  postponeMicroBreak: (minutes?: number, nowMs?: number) => void;
  skipMicroBreak: (nowMs?: number) => void;
  tickFocusEngine: (nowMs?: number) => Promise<void>;

  hydrate: () => Promise<void>;
  refreshTodayBucket: (nowMs?: number) => boolean;
  setLectureMeta: (
    name: string,
    subject: string,
    note?: string,
    videoDurationSeconds?: number | null,
    chapter?: string | null,
  ) => Promise<void>;
  setActiveTag: (tag: string, nowMs?: number) => Promise<string>;
  setActiveChapter: (
    chapter: string | null,
    nowMs?: number,
  ) => Promise<string | null>;
  setLastSavedChapter: (chapter: string | null) => Promise<StudySession | null>;
  addChapter: (subject: string, name: string) => Promise<ChapterItem | null>;
  renameChapter: (id: string, newName: string) => Promise<void>;
  deleteChapter: (id: string) => Promise<void>;
  toggleChapterDone: (id: string, done?: boolean) => Promise<boolean | null>;
  resolveOrCreateChapter: (
    subject: string,
    rawChapterName: string,
  ) => Promise<ChapterItem | null>;
  renameActiveSession: (
    newName: string,
    subject?: string,
    nowMs?: number,
  ) => Promise<{ lectureName: string; subject: string }>;
  setActiveVideoDuration: (
    seconds: number | null,
    nowMs?: number,
  ) => Promise<number | null>;
  setLastSavedVideoDuration: (
    seconds: number | null,
  ) => Promise<StudySession | null>;
  importSessions: (rawSessions: unknown[]) => Promise<number>;
  importChapters: (rawChapters: unknown[]) => Promise<number>;
  start: (lectureName?: string, subject?: string, nowMs?: number) => Promise<void>;
  pause: (nowMs?: number) => Promise<void>;
  resume: (nowMs?: number) => Promise<void>;
  adjustActiveTimerByMs: (deltaMs: number, nowMs?: number) => Promise<AdjustResult>;
  subtractActiveTime: (minutes: number, nowMs?: number) => Promise<SubtractResult>;
  saveAndReset: (nowMs?: number) => Promise<StudySession | null>;
  saveAndStartNext: (
    nextLectureName: string,
    nextSubject?: string,
    nowMs?: number,
  ) => Promise<StudySession | null>;
  resetTimer: (nowMs?: number) => Promise<void>;
  discardWithUndo: (nowMs?: number) => Promise<DiscardUndoSnapshot | null>;
  undoLastDiscard: (nowMs?: number) => Promise<boolean>;
  restoreFromUndoVault: (
    snapshotId?: string,
    nowMs?: number,
  ) => Promise<RestoreUndoVaultResult>;
  clearUndoVault: () => Promise<void>;
  refreshUndoWindowAfterSpeech: (nowMs?: number) => void;
  clearDiscardUndo: () => void;
  resumeSavedSession: (
    sessionId?: string,
    nowMs?: number,
  ) => Promise<{ ok: boolean; session?: StudySession; message?: string }>;
  resumeLastSession: (
    nowMs?: number,
  ) => Promise<{ ok: boolean; session?: StudySession; message?: string }>;
  editSavedSession: (
    id: string,
    patch: {
      name?: string;
      subject?: string;
      chapter?: string | null;
      note?: string;
      totalMs?: number;
      videoDurationSeconds?: number | null;
      itemType?: SessionItemType | null;
      notesDone?: boolean | null;
    },
  ) => Promise<void>;
  adjustSavedSessionByMs: (id: string, deltaMs: number) => Promise<AdjustResult>;
  subtractFromSavedSession: (
    id: string,
    minutes: number,
  ) => Promise<SubtractResult>;
  deleteSavedSession: (id: string) => Promise<void>;
  applyRemoteTimerState: (remote: ActiveTimerState) => Promise<boolean>;
  applyRemoteSessions: (remoteSessions: StudySession[]) => Promise<number>;
  setSetting: (key: string, value: string) => Promise<void>;
  saveTags: (tags: StudyTag[]) => Promise<void>;
  addCustomTag: (tag: StudyTag) => Promise<void>;
  renameTag: (code: string, newLabel: string) => Promise<void>;
  removeCustomTag: (code: string) => Promise<void>;
  applyTagPreset: (pack: TagPresetPack) => Promise<void>;

  queueSheetSyncForDate: (date: string) => Promise<void>;
  flushPendingSheetSyncs: (fetchImpl?: FetchLike) => Promise<SheetsSyncResult>;
  syncDateToSheetsNow: (date: string, fetchImpl?: FetchLike) => Promise<SheetsSyncResult>;
  syncRecentDaysToSheets: (days?: number, fetchImpl?: FetchLike) => Promise<SheetsSyncResult>;
  testSheetsConnection: (fetchImpl?: FetchLike) => Promise<SheetsSyncResult>;

  connectCloudSync: () => Promise<void>;
  disconnectCloudSync: () => Promise<void>;
  syncNowWithCloud: () => Promise<CloudActionResult>;
  pullFullCloudHistory: () => Promise<CloudActionResult>;
  testCloudSyncConnection: () => Promise<CloudActionResult>;

  refreshVoiceModelStatus: () => Promise<VoiceModelStatusPayload | null>;
  prepareVoiceModel: () => Promise<{ ok: boolean; error?: string }>;
  deleteVoiceModel: () => Promise<boolean>;
  refreshHybridVoiceState: () => Promise<HybridEngineStatus>;
  startVoiceListening: () => Promise<void>;
  stopVoiceListening: () => Promise<void>;
  sleepVoiceToStandby: () => Promise<void>;
  setVoiceWakeStage: (stage: 'standby' | 'awake') => Promise<void>;
  toggleVoiceWakeStage: () => Promise<void>;
  toggleVoiceListening: () => Promise<void>;
  processParsedVoiceCommands: (
    commands: VoiceCommand[],
    transcript: string,
    options?: {
      ignoreEchoSuppression?: boolean;
      confidence?: number;
      nowMs?: number;
    },
  ) => Promise<{ command: VoiceCommand; result: VoiceExecutionResult }>;
  processParsedVoiceCommand: (
    command: VoiceCommand,
    transcript: string,
    options?: {
      ignoreEchoSuppression?: boolean;
      confidence?: number;
      nowMs?: number;
    },
  ) => Promise<{ command: VoiceCommand; result: VoiceExecutionResult }>;
  processVoiceTranscript: (
    transcript: string,
    options?: { ignoreEchoSuppression?: boolean; confidence?: number },
  ) => Promise<{ command: VoiceCommand; result: VoiceExecutionResult }>;

  refreshPresenceModelStatus: () => Promise<PresenceModelStatusPayload | null>;
  preparePresenceModel: () => Promise<{ ok: boolean; error?: string }>;
  deletePresenceModel: () => Promise<boolean>;
  syncPresenceMonitoring: () => Promise<void>;
  addBackCameraGrace: (
    nowMs?: number,
  ) => Promise<{ addedBackSeconds: number; remainingMs: number }>;
  dismissAutoPausedNotice: () => void;
}

function buildSavedSession(
  timer: ActiveTimerState,
  deviceId: string,
  nowMs: number,
): StudySession {
  const netMs = Math.round(computeNetElapsedMs(timer, nowMs));
  const rawMs = Math.round(computeRawElapsedMs(timer, nowMs));
  const nowIso = new Date(nowMs).toISOString();
  const dateKey = getLocalDateKey(new Date(nowMs));

  return {
    id: timer.sessionId || uuidv4(),
    name: timer.lectureName.trim() || 'Untitled Session',
    subject: timer.subject || 'General',
    chapter:
      typeof timer.chapter === 'string' && timer.chapter.trim()
        ? timer.chapter.trim()
        : null,
    date: dateKey,
    startedAt: timer.sessionStartedAtIso || nowIso,
    endedAt: nowIso,
    rawMs,
    subtractedMs: Math.round(timer.subtractedMs),
    subtractedSeconds: normalizeSubtractedSecondsValue(timer.subtractedSeconds),
    totalMs: netMs,
    note: timer.note || '',
    videoDurationSeconds: normalizeVideoDurationSeconds(
      timer.videoDurationSeconds,
    ),
    itemType: normalizeItemTypeValue(timer.itemType),
    notesDone: normalizeNotesDoneValue(timer.notesDone),
    laps: [],
    distractions: [],
    createdAt: nowIso,
    updatedAt: nowIso,
    deletedAt: null,
    syncStatus: 'pending',
    deviceId,
  };
}

export const useStudyStore = create<StudyStoreState>((set, get) => ({
  activeTimer: createIdleTimerState('', 0, 0),
  sessions: [],
  todaySessions: [],
  chapters: [],
  currentDateKey: getLocalDateKey(),
  settings: {},
  deviceId: '',
  isHydrated: false,
  sheetsSyncStatus: 'unconfigured',
  lastSheetsSyncAt: null,
  lastSheetsSyncError: null,
  pendingSheetDates: [],
  cloudSyncStatus: 'unconfigured',
  cloudSyncError: null,
  lastCloudSyncAt: null,
  voiceStatus: 'off',
  voiceWakeStage: 'off',
  voiceLocale: null,
  voiceMicLevel: 0,
  voicePartialTranscript: null,
  voiceModelProgress: null,
  voiceModelStatus: null,
  lastVoiceTranscript: null,
  lastVoiceTranscriptAt: null,
  lastVoiceConfidence: null,
  lastVoiceAction: null,
  voiceError: null,
  lastVoiceToast: null,
  lastDiscardUndo: null,
  undoVault: [],
  hybridVoiceState: getHybridVoiceController().getSnapshot(),
  activeNavTab: 'focus',
  setActiveNavTab(tab) {
    set({ activeNavTab: tab });
  },
  navigateToTab(target, settingsTab) {
    if (settingsTab) {
      get().setActiveSettingsTab(settingsTab);
    }
    set({ activeNavTab: target });
    appNavigateHandler?.(target, settingsTab);
  },
  applyThemeCommand(theme) {
    if (appThemeHandler) {
      return appThemeHandler(theme);
    }
    let current: 'dark' | 'light' = 'dark';
    try {
      const attr =
        typeof document !== 'undefined'
          ? document.documentElement.getAttribute('data-theme')
          : null;
      const stored =
        typeof localStorage !== 'undefined'
          ? localStorage.getItem('lapwork-theme')
          : null;
      if (attr === 'light' || stored === 'light') {
        current = 'light';
      }
    } catch {
      // ignore
    }
    const next: 'dark' | 'light' =
      theme === 'toggle' ? (current === 'dark' ? 'light' : 'dark') : theme;
    try {
      if (typeof document !== 'undefined') {
        document.documentElement.setAttribute('data-theme', next);
      }
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem('lapwork-theme', next);
      }
    } catch {
      // ignore
    }
    return next;
  },
  activeSettingsTab: 'general',
  setActiveSettingsTab(tab) {
    const normalized: SettingsTabId = tab === 'focus-guard' ? 'guard' : tab;
    set({ activeSettingsTab: normalized });
  },
  zenMode: false,
  setZenMode(mode) {
    const next = mode === 'toggle' ? !get().zenMode : Boolean(mode);
    set({ zenMode: next });
    return next;
  },

  presenceStatus: 'off',
  presenceError: null,
  presenceModelStatus: null,
  presenceModelProgress: null,
  autoPausedNotice: null,

  timerMode: 'stopwatch',
  pomodoroConfig: resolvePomodoroConfig({}).config,
  pomodoroRoundsCompleted: 0,
  activeBreak: createIdleBreakState(),
  breakHistoryByDate: {},
  microBreakConfig: resolveMicroBreakSettings({}),
  microBreakRuntime: createInitialMicroBreakRuntime(),
  flowmodoroSuggestion: null,
  pomodoroToastNotice: null,

  async setTimerModeConfig(patch) {
    const adapter = getPlatformAdapter();
    const state = get();
    const updates: Array<[string, string]> = [];

    if (patch.timerMode !== undefined) {
      const m: TimerMode =
        patch.timerMode === 'pomodoro' ? 'pomodoro' : 'stopwatch';
      updates.push(['timer_mode', m]);
    }
    if (patch.preset !== undefined) {
      updates.push(['pomodoro_preset', patch.preset]);
    }
    if (patch.focusMinutes !== undefined) {
      updates.push([
        'pomodoro_custom_focus',
        String(
          clampPomodoroValue(
            patch.focusMinutes,
            POMODORO_LIMITS.focusMin,
            POMODORO_LIMITS.focusMax,
            state.pomodoroConfig.focusMinutes,
          ),
        ),
      ]);
      if (patch.preset === undefined) {
        updates.push(['pomodoro_preset', 'custom']);
      }
    }
    if (patch.shortBreakMinutes !== undefined) {
      updates.push([
        'pomodoro_custom_short',
        String(
          clampPomodoroValue(
            patch.shortBreakMinutes,
            POMODORO_LIMITS.shortBreakMin,
            POMODORO_LIMITS.shortBreakMax,
            state.pomodoroConfig.shortBreakMinutes,
          ),
        ),
      ]);
      if (patch.preset === undefined) {
        updates.push(['pomodoro_preset', 'custom']);
      }
    }
    if (patch.longBreakMinutes !== undefined) {
      updates.push([
        'pomodoro_custom_long',
        String(
          clampPomodoroValue(
            patch.longBreakMinutes,
            POMODORO_LIMITS.longBreakMin,
            POMODORO_LIMITS.longBreakMax,
            state.pomodoroConfig.longBreakMinutes,
          ),
        ),
      ]);
      if (patch.preset === undefined) {
        updates.push(['pomodoro_preset', 'custom']);
      }
    }
    if (patch.roundsBeforeLong !== undefined) {
      updates.push([
        'pomodoro_custom_rounds',
        String(
          clampPomodoroValue(
            patch.roundsBeforeLong,
            POMODORO_LIMITS.roundsMin,
            POMODORO_LIMITS.roundsMax,
            state.pomodoroConfig.roundsBeforeLong,
          ),
        ),
      ]);
      if (patch.preset === undefined) {
        updates.push(['pomodoro_preset', 'custom']);
      }
    }
    if (patch.autoStartBreak !== undefined) {
      updates.push([
        'pomodoro_auto_start_break',
        patch.autoStartBreak ? 'true' : 'false',
      ]);
    }
    if (patch.flowOvertimeEnabled !== undefined) {
      updates.push([
        'pomodoro_flow_overtime',
        patch.flowOvertimeEnabled ? 'true' : 'false',
      ]);
    }

    const nextSettings = { ...state.settings };
    for (const [k, v] of updates) {
      nextSettings[k] = v;
    }
    const resolved = resolvePomodoroConfig(nextSettings);
    lastNotifiedPomodoroSessionId = null;
    set({
      settings: nextSettings,
      timerMode: resolved.timerMode,
      pomodoroConfig: resolved.config,
    });
    for (const [k, v] of updates) {
      await adapter.setSetting(k, v);
    }
  },

  async setMicroBreakConfig(patch) {
    const adapter = getPlatformAdapter();
    const state = get();
    const updates: Array<[string, string]> = [];
    if (patch.enabled !== undefined) {
      updates.push(['micro_break_enabled', patch.enabled ? 'true' : 'false']);
    }
    if (patch.intervalMinutes !== undefined) {
      updates.push([
        'micro_break_interval_minutes',
        String(patch.intervalMinutes),
      ]);
    }
    if (patch.durationSeconds !== undefined) {
      updates.push([
        'micro_break_duration_seconds',
        String(patch.durationSeconds),
      ]);
    }
    const nextSettings = { ...state.settings };
    for (const [k, v] of updates) {
      nextSettings[k] = v;
    }
    const resolved = resolveMicroBreakSettings(nextSettings);
    set({
      settings: nextSettings,
      microBreakConfig: resolved,
      microBreakRuntime: resolved.enabled
        ? state.microBreakRuntime
        : createInitialMicroBreakRuntime(),
    });
    for (const [k, v] of updates) {
      await adapter.setSetting(k, v);
    }
  },

  async saveAndTakeBreak(nowMs: number = Date.now()) {
    const state = get();
    const timer = state.activeTimer;
    const netSeconds = Math.round(computeNetElapsedMs(timer, nowMs) / 1000);
    const saved = await get().saveAndReset(nowMs);
    const afterSave = get();

    let kind: BreakKind = 'flow';
    let breakMinutes = calculateFlowmodoroBreakMinutes(netSeconds);
    if (afterSave.timerMode === 'pomodoro') {
      const nextRounds = afterSave.pomodoroRoundsCompleted;
      const spec = getNextBreakSpec(afterSave.pomodoroConfig, nextRounds);
      kind = spec.kind;
      breakMinutes = spec.minutes;
    }

    await get().startBreak(breakMinutes, kind, nowMs);
    return { session: saved, breakMinutes, kind };
  },

  async startBreak(
    minutes?: number,
    kind?: BreakKind,
    nowMs: number = Date.now(),
  ) {
    const state = get();
    const adapter = getPlatformAdapter();
    const dateKey = getLocalDateKey(new Date(nowMs));

    // If a focus session is currently running, pause it so focus & break never run simultaneously
    if (state.activeTimer.status === 'running') {
      await get().pause(nowMs);
    }

    let resolvedMinutes = Number(minutes);
    let resolvedKind: BreakKind =
      kind === 'short' || kind === 'long' || kind === 'flow' ? kind : 'short';
    if (!Number.isFinite(resolvedMinutes) || resolvedMinutes <= 0) {
      if (state.timerMode === 'pomodoro') {
        const roundCount = Math.max(1, state.pomodoroRoundsCompleted);
        const spec = getNextBreakSpec(state.pomodoroConfig, roundCount);
        resolvedMinutes = spec.minutes;
        if (!kind) resolvedKind = spec.kind;
      } else {
        resolvedMinutes = state.flowmodoroSuggestion?.breakMinutes ?? 5;
        if (!kind) resolvedKind = 'flow';
      }
    }
    const clampedMinutes = Math.min(60, Math.max(1, Math.round(resolvedMinutes)));
    const nextBreak: BreakState = {
      status: 'running',
      kind: resolvedKind,
      targetSeconds: clampedMinutes * 60,
      startedAtEpochMs: nowMs,
      accumulatedSeconds: 0,
      dateKey,
    };

    const nextJson = JSON.stringify(nextBreak);
    set((cur) => ({
      activeBreak: nextBreak,
      flowmodoroSuggestion: null,
      microBreakRuntime: createInitialMicroBreakRuntime(),
      settings: {
        ...cur.settings,
        active_break_state_json: nextJson,
      },
    }));
    await adapter.setSetting('active_break_state_json', nextJson);
    void get().syncPresenceMonitoring();
    return { breakMinutes: clampedMinutes, kind: resolvedKind };
  },

  async pauseBreak(nowMs: number = Date.now()) {
    const state = get();
    const curBreak = state.activeBreak;
    if (curBreak.status !== 'running') return;
    const elapsed = computeBreakElapsedSeconds(curBreak, nowMs);
    const nextBreak: BreakState = {
      ...curBreak,
      status: 'paused',
      startedAtEpochMs: null,
      accumulatedSeconds: Math.min(curBreak.targetSeconds, elapsed),
    };
    const nextJson = JSON.stringify(nextBreak);
    set((cur) => ({
      activeBreak: nextBreak,
      settings: { ...cur.settings, active_break_state_json: nextJson },
    }));
    await getPlatformAdapter().setSetting('active_break_state_json', nextJson);
    void get().syncPresenceMonitoring();
  },

  async resumeBreak(nowMs: number = Date.now()) {
    const state = get();
    const curBreak = state.activeBreak;
    if (curBreak.status !== 'paused') return;
    if (state.activeTimer.status === 'running') {
      await get().pause(nowMs);
    }
    const nextBreak: BreakState = {
      ...curBreak,
      status: 'running',
      startedAtEpochMs: nowMs,
    };
    const nextJson = JSON.stringify(nextBreak);
    set((cur) => ({
      activeBreak: nextBreak,
      settings: { ...cur.settings, active_break_state_json: nextJson },
    }));
    await getPlatformAdapter().setSetting('active_break_state_json', nextJson);
    void get().syncPresenceMonitoring();
  },

  async extendBreak(minutes: number, nowMs: number = Date.now()) {
    const addMins = Math.min(60, Math.max(1, Math.round(Number(minutes) || 0)));
    const state = get();
    const curBreak = state.activeBreak;
    if (curBreak.status === 'idle') {
      await get().startBreak(addMins, 'short', nowMs);
      return { targetSeconds: addMins * 60 };
    }
    const nextTarget = Math.min(
      120 * 60,
      curBreak.targetSeconds + addMins * 60,
    );
    const nextBreak: BreakState = {
      ...curBreak,
      targetSeconds: nextTarget,
    };
    const nextJson = JSON.stringify(nextBreak);
    set((cur) => ({
      activeBreak: nextBreak,
      settings: { ...cur.settings, active_break_state_json: nextJson },
    }));
    await getPlatformAdapter().setSetting('active_break_state_json', nextJson);
    return { targetSeconds: nextTarget };
  },

  async skipBreak(nowMs: number = Date.now()) {
    const state = get();
    const curBreak = state.activeBreak;
    if (curBreak.status === 'idle') {
      return { recordedSeconds: 0 };
    }
    const elapsed = Math.min(
      curBreak.targetSeconds,
      computeBreakElapsedSeconds(curBreak, nowMs),
    );
    const nextHistory = appendBreakStatsEntry(
      state.breakHistoryByDate,
      curBreak.dateKey || getLocalDateKey(new Date(nowMs)),
      elapsed,
      true,
      0,
    );
    const nextBreak = createIdleBreakState(getLocalDateKey(new Date(nowMs)));
    const nextHistoryJson = JSON.stringify(nextHistory);
    set((cur) => ({
      activeBreak: nextBreak,
      breakHistoryByDate: nextHistory,
      settings: {
        ...cur.settings,
        break_log_by_date: nextHistoryJson,
        active_break_state_json: '',
      },
    }));
    const adapter = getPlatformAdapter();
    await adapter.setSetting('break_log_by_date', nextHistoryJson);
    await adapter.setSetting('active_break_state_json', '');
    void get().syncPresenceMonitoring();
    return { recordedSeconds: elapsed >= 30 ? elapsed : 0 };
  },

  dismissFlowmodoroSuggestion() {
    set({ flowmodoroSuggestion: null });
  },

  startMicroBreakNow(nowMs: number = Date.now()) {
    set((state) => ({
      microBreakRuntime: {
        ...state.microBreakRuntime,
        promptPhase: 'resting',
        promptOpenedAtEpochMs: nowMs,
        restStartedAtEpochMs: nowMs,
        postponeUntilEpochMs: null,
      },
    }));
  },

  postponeMicroBreak(minutes: number = 5, nowMs: number = Date.now()) {
    const mins = Math.min(30, Math.max(1, Math.round(minutes)));
    set((state) => ({
      microBreakRuntime: {
        ...state.microBreakRuntime,
        promptPhase: 'none',
        promptOpenedAtEpochMs: null,
        restStartedAtEpochMs: null,
        postponeUntilEpochMs: nowMs + mins * 60_000,
      },
    }));
  },

  skipMicroBreak(nowMs: number = Date.now()) {
    set((state) => ({
      microBreakRuntime: {
        ...state.microBreakRuntime,
        activeRunningMs: 0,
        pausedOrIdleSinceEpochMs:
          state.activeTimer.status === 'running' ? null : nowMs,
        promptPhase: 'none',
        promptOpenedAtEpochMs: null,
        restStartedAtEpochMs: null,
        postponeUntilEpochMs: null,
        cueIndex: (state.microBreakRuntime.cueIndex + 1) % 3,
      },
    }));
  },

  async tickFocusEngine(nowMs: number = Date.now()) {
    const state = get();
    const deltaMs =
      lastEngineTickAtMs > 0 ? Math.max(0, nowMs - lastEngineTickAtMs) : 250;
    lastEngineTickAtMs = nowMs;

    const isFocusRunning = state.activeTimer.status === 'running';

    // 1. Advance Guided Micro-Break clock deterministically
    const nextMicro = advanceMicroBreakRuntime(state.microBreakRuntime, {
      nowMs,
      deltaMs,
      settings: state.microBreakConfig,
      isFocusRunning,
      isOnBreak: state.activeBreak.status === 'running',
    });
    if (nextMicro !== state.microBreakRuntime) {
      set({ microBreakRuntime: nextMicro });
    }

    // 2. Check Pomodoro focus block completion
    if (
      state.timerMode === 'pomodoro' &&
      isFocusRunning &&
      state.activeTimer.sessionId
    ) {
      const targetMs = state.pomodoroConfig.focusMinutes * 60_000;
      const netMs = computeNetElapsedMs(state.activeTimer, nowMs);
      if (
        netMs >= targetMs &&
        lastNotifiedPomodoroSessionId !== state.activeTimer.sessionId
      ) {
        lastNotifiedPomodoroSessionId = state.activeTimer.sessionId;
        playBlockCompleteChime();

        if (!state.pomodoroConfig.flowOvertimeEnabled) {
          if (state.pomodoroConfig.autoStartBreak) {
            set({
              pomodoroToastNotice: {
                id: ++voiceToastCounter,
                message: 'Focus block complete — starting break',
                tone: 'success',
              },
            });
            await get().saveAndTakeBreak(nowMs);
            return;
          }
          // Gently pause right at targetMs
          const pausedTimer: ActiveTimerState = {
            ...state.activeTimer,
            status: 'paused',
            startedAtEpochMs: null,
            accumulatedMs: targetMs,
            version: state.activeTimer.version + 1,
            updatedAtEpochMs: nowMs,
            updatedByDeviceId: state.deviceId,
          };
          set({
            activeTimer: pausedTimer,
            pomodoroToastNotice: {
              id: ++voiceToastCounter,
              message: `${state.pomodoroConfig.focusMinutes}m focus block complete`,
              tone: 'success',
            },
          });
          await getPlatformAdapter().saveActiveTimerState(pausedTimer);
          pushTimerIfConnected(pausedTimer);
        } else {
          set({
            pomodoroToastNotice: {
              id: ++voiceToastCounter,
              message: `${state.pomodoroConfig.focusMinutes}m block complete — Flow Overtime active`,
              tone: 'success',
            },
          });
        }
      }
    }

    // 3. Check active Break timer completion
    if (
      state.activeBreak.status === 'running' &&
      !breakCompleteInFlight
    ) {
      const remaining = computeBreakRemainingSeconds(state.activeBreak, nowMs);
      if (remaining <= 0) {
        breakCompleteInFlight = true;
        try {
          const curBreak = state.activeBreak;
          const recordedSec = Math.max(
            curBreak.targetSeconds,
            Math.min(curBreak.targetSeconds, computeBreakElapsedSeconds(curBreak, nowMs)),
          );
          const nextHistory = appendBreakStatsEntry(
            state.breakHistoryByDate,
            curBreak.dateKey || getLocalDateKey(new Date(nowMs)),
            recordedSec,
            true,
            0,
          );
          const nextHistoryJson = JSON.stringify(nextHistory);
          const idleBreak = createIdleBreakState(
            getLocalDateKey(new Date(nowMs)),
          );
          playBreakCompleteChime();
          set((cur) => ({
            activeBreak: idleBreak,
            breakHistoryByDate: nextHistory,
            pomodoroToastNotice: {
              id: ++voiceToastCounter,
              message: 'Break complete — ready for next block',
              tone: 'success',
            },
            settings: {
              ...cur.settings,
              break_log_by_date: nextHistoryJson,
              active_break_state_json: '',
            },
          }));
          const adapter = getPlatformAdapter();
          await adapter.setSetting('break_log_by_date', nextHistoryJson);
          await adapter.setSetting('active_break_state_json', '');
          void get().syncPresenceMonitoring();
        } finally {
          breakCompleteInFlight = false;
        }
      }
    }
  },

  async hydrate() {
    clearSheetsSyncDebounce();
    const adapter = getPlatformAdapter();
    const todayKey = getLocalDateKey();
    const [deviceId, remoteTimer, allSessions, todayFromAdapter, settings, rawChapters] =
      await Promise.all([
        adapter.getDeviceId(),
        adapter.getActiveTimerState(),
        adapter.getSessions(),
        adapter.getSessionsByDate(todayKey),
        adapter.getSettings(),
        adapter.getChapters ? adapter.getChapters() : Promise.resolve([]),
      ]);

    const { chapters: seededChapters, seededEntries, didSeed } =
      buildInitialSeededChapters(
        rawChapters,
        settings[CHAPTERS_SEEDED_SETTING_KEY] === 'true',
      );
    if (didSeed && adapter.saveChaptersBulk) {
      await adapter.saveChaptersBulk(seededEntries);
    }
    if (settings[CHAPTERS_SEEDED_SETTING_KEY] !== 'true') {
      await adapter.setSetting(CHAPTERS_SEEDED_SETTING_KEY, 'true');
      settings[CHAPTERS_SEEDED_SETTING_KEY] = 'true';
    }

    const cleanSessions = allSessions
      .filter((s) => !s.deletedAt)
      .map((s) => ({
        ...s,
        chapter:
          typeof s.chapter === 'string' && s.chapter.trim()
            ? s.chapter.trim()
            : null,
        subtractedSeconds: normalizeSubtractedSecondsValue(
          s.subtractedSeconds ?? (s as any).subtracted_seconds,
        ),
        videoDurationSeconds: normalizeVideoDurationSeconds(
          s.videoDurationSeconds ?? (s as any).video_duration_seconds,
        ),
        itemType: normalizeItemTypeValue(s.itemType ?? (s as any).item_type),
        notesDone: normalizeNotesDoneValue(s.notesDone ?? (s as any).notes_done),
      }));
    const normalizedToday = todayFromAdapter
      .filter((s) => !s.deletedAt)
      .map((s) => ({
        ...s,
        chapter:
          typeof s.chapter === 'string' && s.chapter.trim()
            ? s.chapter.trim()
            : null,
        subtractedSeconds: normalizeSubtractedSecondsValue(
          s.subtractedSeconds ?? (s as any).subtracted_seconds,
        ),
        videoDurationSeconds: normalizeVideoDurationSeconds(
          s.videoDurationSeconds ?? (s as any).video_duration_seconds,
        ),
        itemType: normalizeItemTypeValue(s.itemType ?? (s as any).item_type),
        notesDone: normalizeNotesDoneValue(s.notesDone ?? (s as any).notes_done),
      }));
    const todaySessions =
      normalizedToday.length > 0
        ? normalizedToday
        : filterSessionsForDate(cleanSessions, todayKey);

    const pendingSheetDates = parsePendingDates(
      settings[PENDING_DATES_SETTING_KEY],
    );
    const lastSheetsSyncAt = settings[LAST_SYNC_SETTING_KEY] || null;
    const sheetsSyncStatus = deriveIdleSheetsStatus(
      settings,
      pendingSheetDates,
      lastSheetsSyncAt,
    );

    const engineMode =
      settings.voice_engine_mode === 'offline' ||
      settings.voice_engine_mode === 'online'
        ? settings.voice_engine_mode
        : 'auto';
    const hybrid = getHybridVoiceController();
    if (hybridUnsubscribe) {
      hybridUnsubscribe();
    }
    hybridUnsubscribe = hybrid.subscribeStatus((hybridVoiceState) => {
      set({ hybridVoiceState });
    });

    // Wait for Gemini key & local model status BEFORE resolving hydrate so
    // Auto mode never briefly boots into Offline state.
    await hybrid.refreshElectronState();
    hybrid.setEngineMode(engineMode);
    hybrid.setLocalWakeGateEnabled(settings.voice_local_wake_gate !== 'false');

    const hydratedTimer: ActiveTimerState = remoteTimer
      ? {
          ...remoteTimer,
          chapter:
            typeof remoteTimer.chapter === 'string' &&
            remoteTimer.chapter.trim()
              ? remoteTimer.chapter.trim()
              : null,
          subtractedSeconds: normalizeSubtractedSecondsValue(
            remoteTimer.subtractedSeconds ??
              (remoteTimer as any).subtracted_seconds,
          ),
          videoDurationSeconds: normalizeVideoDurationSeconds(
            remoteTimer.videoDurationSeconds ??
              (remoteTimer as any).video_duration_seconds,
          ),
          itemType: normalizeItemTypeValue(
            remoteTimer.itemType ?? (remoteTimer as any).item_type,
          ),
          notesDone: normalizeNotesDoneValue(
            remoteTimer.notesDone ?? (remoteTimer as any).notes_done,
          ),
        }
      : createIdleTimerState(deviceId, 0);

    const resolvedPomodoro = resolvePomodoroConfig(settings);
    const resolvedMicro = resolveMicroBreakSettings(settings);
    let breakHistoryByDate = parseBreakLogByDate(settings.break_log_by_date);
    const pomodoroRoundsCompleted =
      settings.pomodoro_rounds_date === todayKey
        ? Math.max(0, Math.round(Number(settings.pomodoro_rounds_completed) || 0))
        : 0;

    let restoredBreak = createIdleBreakState(todayKey);
    if (settings.active_break_state_json) {
      try {
        const parsedBreak = JSON.parse(settings.active_break_state_json) as BreakState;
        if (parsedBreak && (parsedBreak.status === 'running' || parsedBreak.status === 'paused')) {
          const remaining = computeBreakRemainingSeconds(parsedBreak, Date.now());
          if (remaining > 0) {
            restoredBreak = parsedBreak;
          } else {
            const cappedElapsed = Math.min(
              Math.max(0, parsedBreak.targetSeconds || 0),
              computeBreakElapsedSeconds(parsedBreak, Date.now()),
            );
            breakHistoryByDate = appendBreakStatsEntry(
              breakHistoryByDate,
              parsedBreak.dateKey || todayKey,
              cappedElapsed,
              true,
              0,
            );
            const nextHistJson = JSON.stringify(breakHistoryByDate);
            settings.break_log_by_date = nextHistJson;
            settings.active_break_state_json = '';
            void adapter.setSetting('break_log_by_date', nextHistJson);
            void adapter.setSetting('active_break_state_json', '');
          }
        }
      } catch {
        // ignore invalid serialized break state
      }
    }

    lastNotifiedPomodoroSessionId = null;
    setTtsConfig(resolveTtsConfigFromSettings(settings));

    const undoVault = parseUndoVaultJson(settings[UNDO_VAULT_SETTING_KEY]);

    set({
      deviceId,
      activeTimer: hydratedTimer,
      sessions: cleanSessions,
      todaySessions,
      chapters: seededChapters,
      currentDateKey: todayKey,
      settings,
      isHydrated: true,
      pendingSheetDates,
      lastSheetsSyncAt,
      lastSheetsSyncError: null,
      sheetsSyncStatus,
      undoVault,
      hybridVoiceState: hybrid.getSnapshot(),
      timerMode: resolvedPomodoro.timerMode,
      pomodoroConfig: resolvedPomodoro.config,
      pomodoroRoundsCompleted,
      activeBreak: restoredBreak,
      breakHistoryByDate,
      microBreakConfig: resolvedMicro,
      microBreakRuntime: createInitialMicroBreakRuntime(),
      flowmodoroSuggestion: null,
    });
  },

  refreshTodayBucket(nowMs: number = Date.now()) {
    const state = get();
    const nextKey = getLocalDateKey(new Date(nowMs));
    const expected = filterSessionsForDate(state.sessions, nextKey);
    const sameKey = state.currentDateKey === nextKey;
    const sameIds =
      expected.length === state.todaySessions.length &&
      expected.every((s, idx) => s.id === state.todaySessions[idx]?.id);

    if (sameKey && sameIds) {
      return false;
    }

    set({
      currentDateKey: nextKey,
      todaySessions: expected,
      ...(sameKey ? {} : { pomodoroRoundsCompleted: 0 }),
    });
    return true;
  },

  async setLectureMeta(
    name: string,
    subject: string,
    note?: string,
    videoDurationSeconds?: number | null,
    chapter?: string | null,
  ) {
    const nowMs = Date.now();
    const state = get();
    const timer = state.activeTimer;
    const nextSubject = subject || 'General';
    const subjectChanged =
      normalizeChapterSubjectCode(nextSubject).toLowerCase() !==
      normalizeChapterSubjectCode(timer.subject).toLowerCase();

    let nextChapter: string | null =
      typeof timer.chapter === 'string' && timer.chapter.trim()
        ? timer.chapter.trim()
        : null;
    if (chapter !== undefined) {
      nextChapter =
        typeof chapter === 'string' && chapter.trim() ? chapter.trim() : null;
    } else if (subjectChanged && nextChapter) {
      const compatible = matchChapterInSubject(
        state.chapters,
        nextSubject,
        nextChapter,
      );
      nextChapter = compatible ? compatible.name : null;
    }

    const nextVideo =
      videoDurationSeconds !== undefined
        ? normalizeVideoDurationSeconds(videoDurationSeconds)
        : normalizeVideoDurationSeconds(timer.videoDurationSeconds);
    const nextTimer: ActiveTimerState = {
      ...timer,
      lectureName: name,
      subject: nextSubject,
      chapter: nextChapter,
      note: note !== undefined ? note : timer.note,
      videoDurationSeconds: nextVideo,
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({ activeTimer: nextTimer });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    pushTimerIfConnected(nextTimer);
  },

  async setActiveChapter(chapter: string | null, nowMs: number = Date.now()) {
    const state = get();
    const timer = state.activeTimer;
    const cleanChapter =
      typeof chapter === 'string' && chapter.trim() ? chapter.trim() : null;
    const nextTimer: ActiveTimerState = {
      ...timer,
      chapter: cleanChapter,
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({ activeTimer: nextTimer });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    pushTimerIfConnected(nextTimer);
    return cleanChapter;
  },

  async setLastSavedChapter(chapter: string | null) {
    const state = get();
    const sortNewestFirst = (list: StudySession[]) =>
      list
        .filter((s) => !s.deletedAt)
        .slice()
        .sort((a, b) =>
          (b.endedAt || b.updatedAt || b.createdAt || '').localeCompare(
            a.endedAt || a.updatedAt || a.createdAt || '',
          ),
        );
    const target =
      sortNewestFirst(state.todaySessions)[0] ||
      sortNewestFirst(state.sessions)[0];
    if (!target) return null;

    const cleanChapter =
      typeof chapter === 'string' && chapter.trim() ? chapter.trim() : null;
    let resolvedName = cleanChapter;
    if (cleanChapter) {
      const targetSubject = target.subject || 'General';
      const item = await get().resolveOrCreateChapter(targetSubject, cleanChapter);
      if (item) resolvedName = item.name;
    }

    await get().editSavedSession(target.id, { chapter: resolvedName });
    return (
      get().sessions.find((s) => s.id === target.id) ?? {
        ...target,
        chapter: resolvedName,
      }
    );
  },

  async addChapter(subject: string, name: string) {
    const canonicalSubject = normalizeChapterSubjectCode(subject);
    const cleanName = toCleanChapterTitle(name);
    if (!cleanName) return null;

    const state = get();
    const existing = state.chapters.find(
      (c) =>
        normalizeChapterSubjectCode(c.subject).toLowerCase() ===
          canonicalSubject.toLowerCase() &&
        c.name.trim().toLowerCase() === cleanName.toLowerCase(),
    );
    if (existing) return existing;

    const nowIso = new Date().toISOString();
    const subjectChapters = getChaptersForSubject(state.chapters, canonicalSubject);
    const maxSort = subjectChapters.reduce(
      (max, c) => Math.max(max, c.sortOrder || 0),
      0,
    );
    const item: ChapterItem = {
      id: buildDeterministicChapterId(canonicalSubject, cleanName) + `-${uuidv4().slice(0, 6)}`,
      subject: canonicalSubject,
      name: cleanName,
      isDone: false,
      sortOrder: maxSort + 1,
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const adapter = getPlatformAdapter();
    await adapter.upsertChapter?.(item);
    set((s) => ({
      chapters: [...s.chapters, item],
    }));
    return item;
  },

  async renameChapter(id: string, newName: string) {
    const cleanName = toCleanChapterTitle(newName);
    if (!cleanName) return;

    const state = get();
    const existing = state.chapters.find((c) => c.id === id);
    if (!existing) return;
    if (existing.name.trim() === cleanName) return;

    const duplicate = state.chapters.find(
      (c) =>
        c.id !== id &&
        normalizeChapterSubjectCode(c.subject).toLowerCase() ===
          normalizeChapterSubjectCode(existing.subject).toLowerCase() &&
        c.name.trim().toLowerCase() === cleanName.toLowerCase(),
    );
    if (duplicate) return;

    const nowIso = new Date().toISOString();
    const updatedChapter: ChapterItem = {
      ...existing,
      name: cleanName,
      updatedAt: nowIso,
    };

    const adapter = getPlatformAdapter();
    await adapter.upsertChapter?.(updatedChapter);

    const oldLower = existing.name.trim().toLowerCase();
    const subLower = normalizeChapterSubjectCode(existing.subject).toLowerCase();

    const nextChapters = state.chapters.map((c) =>
      c.id === id ? updatedChapter : c,
    );

    const timer = get().activeTimer;
    let nextTimer = timer;
    if (
      timer.chapter &&
      timer.chapter.trim().toLowerCase() === oldLower &&
      normalizeChapterSubjectCode(timer.subject).toLowerCase() === subLower
    ) {
      nextTimer = {
        ...timer,
        chapter: cleanName,
        version: timer.version + 1,
        updatedAtEpochMs: Date.now(),
        updatedByDeviceId: get().deviceId,
      };
      await adapter.saveActiveTimerState(nextTimer);
      pushTimerIfConnected(nextTimer);
    }

    const sessionsToPatch = get().sessions.filter(
      (s) =>
        !s.deletedAt &&
        s.chapter &&
        s.chapter.trim().toLowerCase() === oldLower &&
        normalizeChapterSubjectCode(s.subject).toLowerCase() === subLower,
    );

    set({
      chapters: nextChapters,
      activeTimer: nextTimer,
    });

    for (const s of sessionsToPatch) {
      await get().editSavedSession(s.id, { chapter: cleanName });
    }
  },

  async deleteChapter(id: string) {
    const adapter = getPlatformAdapter();
    await adapter.deleteChapter?.(id);
    set((s) => ({
      chapters: s.chapters.filter((c) => c.id !== id),
    }));
  },

  async toggleChapterDone(id: string, done?: boolean) {
    const state = get();
    const existing = state.chapters.find((c) => c.id === id);
    if (!existing) return null;

    const nextDone = done !== undefined ? Boolean(done) : !existing.isDone;
    const updated: ChapterItem = {
      ...existing,
      isDone: nextDone,
      updatedAt: new Date().toISOString(),
    };
    const adapter = getPlatformAdapter();
    await adapter.upsertChapter?.(updated);
    set((s) => ({
      chapters: s.chapters.map((c) => (c.id === id ? updated : c)),
    }));
    return nextDone;
  },

  async resolveOrCreateChapter(subject: string, rawChapterName: string) {
    const canonicalSubject = normalizeChapterSubjectCode(subject);
    const trimmed = (rawChapterName || '').trim();
    if (!trimmed) return null;

    const existing = matchChapterInSubject(
      get().chapters,
      canonicalSubject,
      trimmed,
    );
    if (existing) return existing;

    return get().addChapter(canonicalSubject, trimmed);
  },

  async setActiveVideoDuration(
    seconds: number | null,
    nowMs: number = Date.now(),
  ) {
    const state = get();
    const timer = state.activeTimer;
    const cleanSeconds = normalizeVideoDurationSeconds(seconds);
    const nextTimer: ActiveTimerState = {
      ...timer,
      videoDurationSeconds: cleanSeconds,
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({ activeTimer: nextTimer });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    pushTimerIfConnected(nextTimer);
    return cleanSeconds;
  },

  async setLastSavedVideoDuration(seconds: number | null) {
    const state = get();
    const sortNewestFirst = (list: StudySession[]) =>
      list
        .filter((s) => !s.deletedAt)
        .slice()
        .sort((a, b) =>
          (b.endedAt || b.updatedAt || b.createdAt || '').localeCompare(
            a.endedAt || a.updatedAt || a.createdAt || '',
          ),
        );
    const target =
      sortNewestFirst(state.todaySessions)[0] ||
      sortNewestFirst(state.sessions)[0];
    if (!target) return null;

    const cleanSeconds = normalizeVideoDurationSeconds(seconds);
    await get().editSavedSession(target.id, {
      videoDurationSeconds: cleanSeconds,
    });
    return (
      get().sessions.find((s) => s.id === target.id) ?? {
        ...target,
        videoDurationSeconds: cleanSeconds,
      }
    );
  },

  async importSessions(rawSessions: unknown[]) {
    if (!Array.isArray(rawSessions) || rawSessions.length === 0) return 0;
    const state = get();
    const adapter = getPlatformAdapter();
    const nowIso = new Date().toISOString();
    let importedCount = 0;

    for (const item of rawSessions) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Record<string, any>;
      const id =
        typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : uuidv4();
      const totalMs = Math.max(0, Math.round(Number(raw.totalMs ?? raw.total_ms ?? 0) || 0));
      const subtractedMs = Math.round(Number(raw.subtractedMs ?? raw.subtracted_ms ?? 0) || 0);
      const rawMsVal = Number(raw.rawMs ?? raw.raw_ms);
      const rawMs =
        Number.isFinite(rawMsVal) && rawMsVal > 0 ? Math.round(rawMsVal) : Math.max(0, totalMs + subtractedMs);
      const dateKey =
        extractDateKey(raw.date) ||
        extractDateKey(raw.startedAt || raw.started_at) ||
        extractDateKey(raw.createdAt || raw.created_at) ||
        getLocalDateKey();

      const normalized: StudySession = {
        id,
        name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim() : 'Untitled Session',
        subject: typeof raw.subject === 'string' && raw.subject.trim() ? raw.subject.trim() : 'General',
        chapter:
          typeof raw.chapter === 'string' && raw.chapter.trim()
            ? raw.chapter.trim()
            : null,
        date: dateKey,
        startedAt: String(raw.startedAt ?? raw.started_at ?? nowIso),
        endedAt: String(raw.endedAt ?? raw.ended_at ?? nowIso),
        rawMs,
        subtractedMs,
        subtractedSeconds: normalizeSubtractedSecondsValue(
          raw.subtractedSeconds ?? raw.subtracted_seconds,
        ),
        totalMs,
        note: String(raw.note ?? ''),
        videoDurationSeconds: normalizeVideoDurationSeconds(
          raw.videoDurationSeconds ?? raw.video_duration_seconds,
        ),
        itemType: normalizeItemTypeValue(raw.itemType ?? raw.item_type),
        notesDone: normalizeNotesDoneValue(raw.notesDone ?? raw.notes_done),
        laps: Array.isArray(raw.laps) ? raw.laps : [],
        distractions: Array.isArray(raw.distractions) ? raw.distractions : [],
        createdAt: String(raw.createdAt ?? raw.created_at ?? nowIso),
        updatedAt: nowIso,
        deletedAt: null,
        syncStatus: 'pending',
        deviceId: String(raw.deviceId ?? raw.device_id ?? state.deviceId ?? ''),
      };

      await adapter.upsertSession(normalized);
      importedCount += 1;
    }

    if (importedCount > 0) {
      const refreshed = (await adapter.getSessions())
        .filter((s) => !s.deletedAt)
        .map((s) => ({
          ...s,
          videoDurationSeconds: normalizeVideoDurationSeconds(
            s.videoDurationSeconds ?? (s as any).video_duration_seconds,
          ),
        }));
      const todayKey = getLocalDateKey();
      set({
        sessions: refreshed,
        todaySessions: filterSessionsForDate(refreshed, todayKey),
        currentDateKey: todayKey,
      });
    }
    return importedCount;
  },

  async importChapters(rawChapters: unknown[]) {
    if (!Array.isArray(rawChapters) || rawChapters.length === 0) return 0;
    const adapter = getPlatformAdapter();
    const nowIso = new Date().toISOString();
    let importedCount = 0;

    for (const item of rawChapters) {
      if (!item || typeof item !== 'object') continue;
      const raw = item as Record<string, any>;
      const rawName = typeof raw.name === 'string' ? raw.name.trim() : '';
      if (!rawName) continue;
      const subject = normalizeChapterSubjectCode(
        typeof raw.subject === 'string' ? raw.subject : 'General',
      );
      const chapter: ChapterItem = {
        id:
          typeof raw.id === 'string' && raw.id.trim()
            ? raw.id.trim()
            : buildDeterministicChapterId(subject, rawName),
        subject,
        name: rawName,
        isDone: Boolean(raw.isDone ?? raw.is_done),
        sortOrder: Number.isFinite(Number(raw.sortOrder ?? raw.sort_order))
          ? Math.round(Number(raw.sortOrder ?? raw.sort_order))
          : importedCount + 1,
        createdAt: String(raw.createdAt ?? raw.created_at ?? nowIso),
        updatedAt: String(raw.updatedAt ?? raw.updated_at ?? nowIso),
      };
      await adapter.upsertChapter?.(chapter);
      importedCount += 1;
    }

    if (importedCount > 0 && adapter.getChapters) {
      const nextChapters = await adapter.getChapters();
      set({ chapters: nextChapters });
    }
    return importedCount;
  },

  async setActiveTag(tag: string, nowMs: number = Date.now()) {
    const state = get();
    const timer = state.activeTimer;
    const tags = getActiveTagsFromSettings(state.settings.custom_tags_json);
    const needle = (tag || '').trim().toLowerCase();
    const matched =
      tags.find((t) => t.code.toLowerCase() === needle) ||
      tags.find((t) => t.label.toLowerCase() === needle) ||
      tags.find(
        (t) =>
          needle &&
          (t.label.toLowerCase().includes(needle) ||
            needle.includes(t.label.toLowerCase())),
      );
    const resolvedSubject = matched?.code || tag.trim() || 'General';
    const subjectChanged =
      normalizeChapterSubjectCode(resolvedSubject).toLowerCase() !==
      normalizeChapterSubjectCode(timer.subject).toLowerCase();

    let nextChapter: string | null =
      typeof timer.chapter === 'string' && timer.chapter.trim()
        ? timer.chapter.trim()
        : null;
    if (subjectChanged && nextChapter) {
      const compatible = matchChapterInSubject(
        state.chapters,
        resolvedSubject,
        nextChapter,
      );
      nextChapter = compatible ? compatible.name : null;
    }

    const nextTimer: ActiveTimerState = {
      ...timer,
      subject: resolvedSubject,
      chapter: nextChapter,
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({ activeTimer: nextTimer });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    await get().setSetting('last_subject', resolvedSubject);
    pushTimerIfConnected(nextTimer);
    return resolvedSubject;
  },

  async renameActiveSession(
    newName: string,
    subject?: string,
    nowMs: number = Date.now(),
  ) {
    const state = get();
    const timer = state.activeTimer;
    const nextLectureName = newName.trim()
      ? newName.trim()
      : timer.lectureName;
    const explicitSubject =
      subject && subject.trim() ? subject.trim() : undefined;
    const nextSubject =
      explicitSubject ??
      (timer.status === 'idle' && timer.subject === 'General'
        ? state.settings.last_subject || 'General'
        : timer.subject || state.settings.last_subject || 'General');
    const nextTimer: ActiveTimerState = {
      ...timer,
      lectureName: nextLectureName,
      subject: nextSubject,
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({ activeTimer: nextTimer });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    if (explicitSubject) {
      await get().setSetting('last_subject', nextSubject);
    }
    pushTimerIfConnected(nextTimer);
    return { lectureName: nextLectureName, subject: nextSubject };
  },

  async start(
    lectureName?: string,
    subject?: string,
    nowMs: number = Date.now(),
  ) {
    if (get().activeBreak.status !== 'idle') {
      await get().skipBreak(nowMs);
    }
    const state = get();
    const timer = state.activeTimer;
    const explicitSubject =
      subject && subject.trim() ? subject.trim() : undefined;

    if (timer.status === 'running') {
      if (lectureName !== undefined || explicitSubject !== undefined) {
        const nextSubject = explicitSubject ?? timer.subject;
        const subjectChanged =
          normalizeChapterSubjectCode(nextSubject).toLowerCase() !==
          normalizeChapterSubjectCode(timer.subject).toLowerCase();
        const nextChapter =
          subjectChanged && timer.chapter
            ? matchChapterInSubject(state.chapters, nextSubject, timer.chapter)
                ?.name ?? null
            : timer.chapter ?? null;
        const nextTimer: ActiveTimerState = {
          ...timer,
          lectureName: lectureName ?? timer.lectureName,
          subject: nextSubject,
          chapter: nextChapter,
          version: timer.version + 1,
          updatedAtEpochMs: nowMs,
          updatedByDeviceId: state.deviceId,
        };
        set({ activeTimer: nextTimer });
        await getPlatformAdapter().saveActiveTimerState(nextTimer);
        if (explicitSubject && state.settings.last_subject !== nextSubject) {
          await get().setSetting('last_subject', nextSubject);
        }
        pushTimerIfConnected(nextTimer);
      }
      return;
    }

    if (timer.status === 'paused') {
      const nextSubject = explicitSubject ?? timer.subject;
      const subjectChanged =
        normalizeChapterSubjectCode(nextSubject).toLowerCase() !==
        normalizeChapterSubjectCode(timer.subject).toLowerCase();
      const nextChapter =
        subjectChanged && timer.chapter
          ? matchChapterInSubject(state.chapters, nextSubject, timer.chapter)
              ?.name ?? null
          : timer.chapter ?? null;
      const nextTimer: ActiveTimerState = {
        ...timer,
        status: 'running',
        lectureName: lectureName ?? timer.lectureName,
        subject: nextSubject,
        chapter: nextChapter,
        startedAtEpochMs: nowMs,
        version: timer.version + 1,
        updatedAtEpochMs: nowMs,
        updatedByDeviceId: state.deviceId,
      };
      set({ activeTimer: nextTimer, autoPausedNotice: null });
      await getPlatformAdapter().saveActiveTimerState(nextTimer);
      if (explicitSubject && state.settings.last_subject !== nextSubject) {
        await get().setSetting('last_subject', nextSubject);
      }
      pushTimerIfConnected(nextTimer);
      return;
    }

    const resolvedSubject =
      explicitSubject ??
      (timer.subject && timer.subject !== 'General'
        ? timer.subject
        : state.settings.last_subject || 'General');
    const subjectChangedFromTimer =
      normalizeChapterSubjectCode(resolvedSubject).toLowerCase() !==
      normalizeChapterSubjectCode(timer.subject).toLowerCase();
    const preservedChapter =
      typeof timer.chapter === 'string' && timer.chapter.trim()
        ? subjectChangedFromTimer
          ? matchChapterInSubject(state.chapters, resolvedSubject, timer.chapter)
              ?.name ?? null
          : timer.chapter.trim()
        : null;
    const nextTimer: ActiveTimerState = {
      status: 'running',
      sessionId: uuidv4(),
      lectureName: lectureName ?? timer.lectureName,
      subject: resolvedSubject,
      chapter: preservedChapter,
      note: timer.note,
      videoDurationSeconds: normalizeVideoDurationSeconds(
        timer.videoDurationSeconds,
      ),
      startedAtEpochMs: nowMs,
      sessionStartedAtIso: new Date(nowMs).toISOString(),
      accumulatedMs: 0,
      subtractedMs: 0,
      subtractedSeconds: 0,
      itemType: normalizeItemTypeValue(timer.itemType),
      notesDone: normalizeNotesDoneValue(timer.notesDone),
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({ activeTimer: nextTimer, autoPausedNotice: null });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    if (explicitSubject && state.settings.last_subject !== resolvedSubject) {
      await get().setSetting('last_subject', resolvedSubject);
    }
    pushTimerIfConnected(nextTimer);
  },

  async pause(nowMs: number = Date.now()) {
    const state = get();
    const timer = state.activeTimer;
    if (timer.status !== 'running') return;

    const bankedMs = computeNetElapsedMs(timer, nowMs);
    const nextTimer: ActiveTimerState = {
      ...timer,
      status: 'paused',
      startedAtEpochMs: null,
      accumulatedMs: bankedMs,
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({ activeTimer: nextTimer });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    pushTimerIfConnected(nextTimer);
  },

  async resume(nowMs: number = Date.now()) {
    if (get().activeBreak.status !== 'idle') {
      await get().skipBreak(nowMs);
    }
    const state = get();
    const timer = state.activeTimer;
    if (timer.status !== 'paused') return;

    const nextTimer: ActiveTimerState = {
      ...timer,
      status: 'running',
      startedAtEpochMs: nowMs,
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({ activeTimer: nextTimer, autoPausedNotice: null });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    pushTimerIfConnected(nextTimer);
  },

  async adjustActiveTimerByMs(deltaMs: number, nowMs: number = Date.now()) {
    const state = get();
    const timer = state.activeTimer;
    if (!Number.isFinite(deltaMs) || deltaMs === 0) {
      return { deltaMs: 0, remainingMs: computeNetElapsedMs(timer, nowMs) };
    }

    if (timer.status === 'idle') {
      if (deltaMs <= 0) {
        return { deltaMs: 0, remainingMs: 0 };
      }
      const addedMs = Math.min(MAX_ADJUST_MS, Math.round(deltaMs));
      const resolvedSubject =
        timer.subject && timer.subject !== 'General'
          ? timer.subject
          : state.settings.last_subject || 'General';
      const nextTimer: ActiveTimerState = {
        ...timer,
        status: 'running',
        sessionId: uuidv4(),
        subject: resolvedSubject,
        startedAtEpochMs: nowMs,
        sessionStartedAtIso: new Date(nowMs).toISOString(),
        accumulatedMs: addedMs,
        subtractedMs: -addedMs,
        subtractedSeconds: 0,
        version: timer.version + 1,
        updatedAtEpochMs: nowMs,
        updatedByDeviceId: state.deviceId,
      };
      set({ activeTimer: nextTimer });
      await getPlatformAdapter().saveActiveTimerState(nextTimer);
      pushTimerIfConnected(nextTimer);
      return { deltaMs: addedMs, remainingMs: addedMs };
    }

    const currentNet = computeNetElapsedMs(timer, nowMs);
    const cappedDelta =
      deltaMs >= 0
        ? Math.min(MAX_ADJUST_MS, Math.round(deltaMs))
        : -Math.min(currentNet, Math.round(Math.abs(deltaMs)));
    const remainingMs = Math.max(0, currentNet + cappedDelta);
    const actualDelta = remainingMs - currentNet;
    const nextSubtractedMs = timer.subtractedMs - actualDelta;
    const prevSubtractedSec = normalizeSubtractedSecondsValue(
      timer.subtractedSeconds,
    );
    const nextSubtractedSeconds =
      actualDelta < 0
        ? prevSubtractedSec + Math.round(Math.abs(actualDelta) / 1000)
        : prevSubtractedSec;

    const nextTimer: ActiveTimerState = {
      ...timer,
      accumulatedMs: remainingMs,
      startedAtEpochMs: timer.status === 'running' ? nowMs : null,
      subtractedMs: nextSubtractedMs,
      subtractedSeconds: nextSubtractedSeconds,
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({ activeTimer: nextTimer });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    pushTimerIfConnected(nextTimer);
    return { deltaMs: actualDelta, remainingMs };
  },

  async subtractActiveTime(minutes: number, nowMs: number = Date.now()) {
    const requested = Math.max(0, Number(minutes) || 0);
    if (requested <= 0 || get().activeTimer.status === 'idle') {
      return {
        deductedMs: 0,
        remainingMs: computeNetElapsedMs(get().activeTimer, nowMs),
      };
    }
    const res = await get().adjustActiveTimerByMs(-requested * 60_000, nowMs);
    return {
      deductedMs: Math.max(0, -res.deltaMs),
      remainingMs: res.remainingMs,
    };
  },

  async saveAndReset(nowMs: number = Date.now()) {
    const state = get();
    const timer = state.activeTimer;
    const netMs = computeNetElapsedMs(timer, nowMs);
    const rawMs = computeRawElapsedMs(timer, nowMs);

    if (Math.max(netMs, rawMs) < 1000) {
      return null;
    }

    const adapter = getPlatformAdapter();
    const session = buildSavedSession(timer, state.deviceId, nowMs);
    const nextIdle = createIdleTimerState(
      state.deviceId,
      timer.version + 1,
      nowMs,
    );
    const nextSessions = [session, ...state.sessions];
    const todayKey = getLocalDateKey(new Date(nowMs));

    const undoSnapshot: ActiveTimerState = {
      ...timer,
      accumulatedMs: netMs,
    };
    const saveVaultEntry = buildUndoSnapshotFromTimer(
      timer,
      netMs,
      rawMs,
      'save',
      nowMs,
      session.id,
    );
    const nextUndoVault = [saveVaultEntry, ...state.undoVault].slice(
      0,
      MAX_UNDO_VAULT_ENTRIES,
    );
    const saveUndoRecord: DiscardUndoSnapshot = {
      snapshot: undoSnapshot,
      discardedAtMs: nowMs,
      expiresAtMs: nowMs + DISCARD_UNDO_WINDOW_MS,
      kind: 'save',
      savedSessionId: session.id,
      vaultId: saveVaultEntry.id,
    };

    clearDiscardUndoTimer();
    discardUndoTimer = setTimeout(() => {
      discardUndoTimer = null;
      if (get().lastDiscardUndo?.discardedAtMs === nowMs) {
        set({ lastDiscardUndo: null });
      }
    }, DISCARD_UNDO_WINDOW_MS);

    await adapter.saveSession(session);
    await adapter.saveActiveTimerState(nextIdle);

    lastNotifiedPomodoroSessionId = null;
    const netSeconds = Math.round(netMs / 1000);
    let nextRounds = state.pomodoroRoundsCompleted;
    let nextBreakHistory = state.breakHistoryByDate;
    let nextFlowSuggestion: StudyStoreState['flowmodoroSuggestion'] = null;
    const extraSettings: Record<string, string> = {
      [UNDO_VAULT_SETTING_KEY]: JSON.stringify(nextUndoVault),
    };

    if (state.timerMode === 'pomodoro') {
      const targetMs = state.pomodoroConfig.focusMinutes * 60_000;
      if (netMs >= targetMs || Math.round(netMs / 60_000) >= Math.max(1, Math.floor(state.pomodoroConfig.focusMinutes * 0.8))) {
        nextRounds = state.pomodoroRoundsCompleted + 1;
        nextBreakHistory = appendBreakStatsEntry(
          state.breakHistoryByDate,
          todayKey,
          0,
          false,
          1,
        );
        extraSettings.pomodoro_rounds_completed = String(nextRounds);
        extraSettings.pomodoro_rounds_date = todayKey;
        extraSettings.break_log_by_date = JSON.stringify(nextBreakHistory);
      }
    } else if (netSeconds >= FLOWMODORO_MIN_ELIGIBLE_SECONDS) {
      nextFlowSuggestion = {
        studySeconds: netSeconds,
        breakMinutes: calculateFlowmodoroBreakMinutes(netSeconds),
        createdAtMs: nowMs,
      };
    }

    set({
      sessions: nextSessions,
      todaySessions: filterSessionsForDate(nextSessions, todayKey),
      currentDateKey: todayKey,
      activeTimer: nextIdle,
      autoPausedNotice: null,
      lastDiscardUndo: saveUndoRecord,
      undoVault: nextUndoVault,
      pomodoroRoundsCompleted: nextRounds,
      breakHistoryByDate: nextBreakHistory,
      flowmodoroSuggestion: nextFlowSuggestion,
      settings:
        Object.keys(extraSettings).length > 0
          ? { ...state.settings, ...extraSettings }
          : state.settings,
    });

    for (const [k, v] of Object.entries(extraSettings)) {
      await adapter.setSetting(k, v);
    }

    pushTimerIfConnected(nextIdle);
    pushSessionIfConnected(session);
    await get().queueSheetSyncForDate(session.date);

    return session;
  },

  async saveAndStartNext(
    nextLectureName: string,
    nextSubject?: string,
    nowMs: number = Date.now(),
  ) {
    const state = get();
    const timer = state.activeTimer;
    const adapter = getPlatformAdapter();
    const netMs = computeNetElapsedMs(timer, nowMs);
    const rawMs = computeRawElapsedMs(timer, nowMs);

    let savedSession: StudySession | null = null;
    let nextSessions = state.sessions;

    if (Math.max(netMs, rawMs) >= 1000) {
      savedSession = buildSavedSession(timer, state.deviceId, nowMs);
      await adapter.saveSession(savedSession);
      nextSessions = [savedSession, ...state.sessions];
    }

    const explicitSubject =
      nextSubject && nextSubject.trim() ? nextSubject.trim() : undefined;
    const resolvedSubject =
      explicitSubject ??
      (timer.status === 'idle' && timer.subject === 'General'
        ? state.settings.last_subject || 'General'
        : timer.subject || state.settings.last_subject || 'General');
    const nextTimer: ActiveTimerState = {
      status: 'running',
      sessionId: uuidv4(),
      lectureName: nextLectureName,
      subject: resolvedSubject,
      chapter:
        typeof timer.chapter === 'string' && timer.chapter.trim()
          ? normalizeChapterSubjectCode(resolvedSubject).toLowerCase() ===
            normalizeChapterSubjectCode(timer.subject).toLowerCase()
            ? timer.chapter.trim()
            : matchChapterInSubject(
                state.chapters,
                resolvedSubject,
                timer.chapter,
              )?.name ?? null
          : null,
      note: '',
      videoDurationSeconds: null,
      startedAtEpochMs: nowMs,
      sessionStartedAtIso: new Date(nowMs).toISOString(),
      accumulatedMs: 0,
      subtractedMs: 0,
      subtractedSeconds: 0,
      itemType: null,
      notesDone: null,
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    await adapter.saveActiveTimerState(nextTimer);
    lastNotifiedPomodoroSessionId = null;

    const todayKey = getLocalDateKey(new Date(nowMs));
    let nextRounds = state.pomodoroRoundsCompleted;
    let nextBreakHistory = state.breakHistoryByDate;
    let nextUndoVault = state.undoVault;
    const extraSettings: Record<string, string> = {};
    if (savedSession) {
      const saveVaultEntry = buildUndoSnapshotFromTimer(
        timer,
        netMs,
        rawMs,
        'save',
        nowMs,
        savedSession.id,
      );
      nextUndoVault = [saveVaultEntry, ...state.undoVault].slice(
        0,
        MAX_UNDO_VAULT_ENTRIES,
      );
      extraSettings[UNDO_VAULT_SETTING_KEY] = JSON.stringify(nextUndoVault);
    }
    if (savedSession && state.timerMode === 'pomodoro') {
      const targetMs = state.pomodoroConfig.focusMinutes * 60_000;
      if (savedSession.totalMs >= targetMs || savedSession.totalMs >= Math.round(targetMs * 0.8)) {
        nextRounds = state.pomodoroRoundsCompleted + 1;
        nextBreakHistory = appendBreakStatsEntry(
          state.breakHistoryByDate,
          todayKey,
          0,
          false,
          1,
        );
        extraSettings.pomodoro_rounds_completed = String(nextRounds);
        extraSettings.pomodoro_rounds_date = todayKey;
        extraSettings.break_log_by_date = JSON.stringify(nextBreakHistory);
      }
    }

    set({
      sessions: nextSessions,
      todaySessions: filterSessionsForDate(nextSessions, todayKey),
      currentDateKey: todayKey,
      activeTimer: nextTimer,
      autoPausedNotice: null,
      undoVault: nextUndoVault,
      flowmodoroSuggestion: null,
      pomodoroRoundsCompleted: nextRounds,
      breakHistoryByDate: nextBreakHistory,
      settings:
        Object.keys(extraSettings).length > 0
          ? { ...state.settings, ...extraSettings }
          : state.settings,
    });
    for (const [k, v] of Object.entries(extraSettings)) {
      await adapter.setSetting(k, v);
    }

    pushTimerIfConnected(nextTimer);
    if (savedSession) {
      pushSessionIfConnected(savedSession);
      await get().queueSheetSyncForDate(savedSession.date);
    }

    return savedSession;
  },

  async resetTimer(nowMs: number = Date.now()) {
    const state = get();
    lastNotifiedPomodoroSessionId = null;
    const nextIdle = createIdleTimerState(
      state.deviceId,
      state.activeTimer.version + 1,
      nowMs,
    );

    set({ activeTimer: nextIdle, autoPausedNotice: null });
    await getPlatformAdapter().saveActiveTimerState(nextIdle);
    pushTimerIfConnected(nextIdle);
  },

  async discardWithUndo(nowMs: number = Date.now()) {
    const state = get();
    const timer = state.activeTimer;
    const netAtDiscard = computeNetElapsedMs(timer, nowMs);
    const hasMeaningfulState =
      timer.status !== 'idle' ||
      netAtDiscard >= 1000 ||
      timer.subtractedMs !== 0 ||
      Boolean(timer.lectureName.trim()) ||
      Boolean(timer.note.trim());

    if (!hasMeaningfulState) {
      return null;
    }

    const rawAtDiscard = computeRawElapsedMs(timer, nowMs);
    const snapshot: ActiveTimerState = {
      ...timer,
      accumulatedMs: netAtDiscard,
    };
    lastNotifiedPomodoroSessionId = null;

    let nextUndoVault = state.undoVault;
    let vaultId: string | undefined;
    if (netAtDiscard >= 1000) {
      const vaultEntry = buildUndoSnapshotFromTimer(
        timer,
        netAtDiscard,
        rawAtDiscard,
        'discard',
        nowMs,
      );
      vaultId = vaultEntry.id;
      nextUndoVault = [vaultEntry, ...state.undoVault].slice(
        0,
        MAX_UNDO_VAULT_ENTRIES,
      );
    }

    const undoRecord: DiscardUndoSnapshot = {
      snapshot,
      discardedAtMs: nowMs,
      expiresAtMs: nowMs + DISCARD_UNDO_WINDOW_MS,
      kind: 'discard',
      ...(vaultId ? { vaultId } : {}),
    };

    clearDiscardUndoTimer();
    discardUndoTimer = setTimeout(() => {
      discardUndoTimer = null;
      if (get().lastDiscardUndo?.discardedAtMs === nowMs) {
        set({ lastDiscardUndo: null });
      }
    }, DISCARD_UNDO_WINDOW_MS);

    const nextIdle = createIdleTimerState(
      state.deviceId,
      timer.version + 1,
      nowMs,
    );

    const nextVaultJson = JSON.stringify(nextUndoVault);
    set({
      activeTimer: nextIdle,
      autoPausedNotice: null,
      lastDiscardUndo: undoRecord,
      undoVault: nextUndoVault,
      settings:
        vaultId !== undefined
          ? { ...state.settings, [UNDO_VAULT_SETTING_KEY]: nextVaultJson }
          : state.settings,
    });
    const adapter = getPlatformAdapter();
    await adapter.saveActiveTimerState(nextIdle);
    if (vaultId !== undefined) {
      await adapter.setSetting(UNDO_VAULT_SETTING_KEY, nextVaultJson);
    }
    pushTimerIfConnected(nextIdle);
    return undoRecord;
  },

  refreshUndoWindowAfterSpeech(nowMs: number = Date.now()) {
    const cur = get().lastDiscardUndo;
    if (!cur) return;
    clearDiscardUndoTimer();
    const refreshed: DiscardUndoSnapshot = {
      ...cur,
      discardedAtMs: nowMs,
      expiresAtMs: nowMs + DISCARD_UNDO_WINDOW_MS,
    };
    discardUndoTimer = setTimeout(() => {
      discardUndoTimer = null;
      if (get().lastDiscardUndo?.discardedAtMs === nowMs) {
        set({ lastDiscardUndo: null });
      }
    }, DISCARD_UNDO_WINDOW_MS);
    set({ lastDiscardUndo: refreshed });
  },

  async undoLastDiscard(nowMs: number = Date.now()) {
    const state = get();
    const undo = state.lastDiscardUndo;
    if (!undo || nowMs > undo.expiresAtMs) {
      clearDiscardUndoTimer();
      if (undo) set({ lastDiscardUndo: null });
      return false;
    }

    clearDiscardUndoTimer();
    if (undo.kind === 'save' && undo.savedSessionId) {
      await get().deleteSavedSession(undo.savedSessionId);
    }

    const latestState = get();
    const snap = undo.snapshot;
    const restored: ActiveTimerState = {
      ...snap,
      startedAtEpochMs: snap.status === 'running' ? nowMs : null,
      version: latestState.activeTimer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: latestState.deviceId,
    };

    const nextVault = undo.vaultId
      ? latestState.undoVault.filter((u) => u.id !== undo.vaultId)
      : latestState.undoVault;
    const nextVaultJson = JSON.stringify(nextVault);
    const vaultChanged = nextVault.length !== latestState.undoVault.length;

    set({
      activeTimer: restored,
      lastDiscardUndo: null,
      autoPausedNotice: null,
      ...(vaultChanged
        ? {
            undoVault: nextVault,
            settings: {
              ...latestState.settings,
              [UNDO_VAULT_SETTING_KEY]: nextVaultJson,
            },
          }
        : {}),
    });
    const adapter = getPlatformAdapter();
    await adapter.saveActiveTimerState(restored);
    if (vaultChanged) {
      await adapter.setSetting(UNDO_VAULT_SETTING_KEY, nextVaultJson);
    }
    pushTimerIfConnected(restored);
    return true;
  },

  async restoreFromUndoVault(snapshotId?: string, nowMs: number = Date.now()) {
    const state = get();
    const timer = state.activeTimer;
    const activeElapsedSec = Math.round(computeNetElapsedMs(timer, nowMs) / 1000);
    if (
      timer.status === 'running' ||
      (timer.status === 'paused' && activeElapsedSec > 0)
    ) {
      return {
        ok: false as const,
        reason: 'active_session_exists' as const,
        message: 'Save or discard the current session first.',
      };
    }

    const target = snapshotId
      ? state.undoVault.find((u) => u.id === snapshotId)
      : state.undoVault[0];
    if (!target) {
      return {
        ok: false as const,
        reason: 'empty' as const,
        message: 'Nothing in Undo Vault.',
      };
    }

    if (
      target.kind === 'save' &&
      target.savedSessionId &&
      state.sessions.some((s) => s.id === target.savedSessionId)
    ) {
      await get().deleteSavedSession(target.savedSessionId);
    }

    const latestState = get();
    const nextVault = latestState.undoVault.filter((u) => u.id !== target.id);
    const nextVaultJson = JSON.stringify(nextVault);
    const clearTransient = latestState.lastDiscardUndo?.vaultId === target.id;
    if (clearTransient) {
      clearDiscardUndoTimer();
    }

    const subSec = normalizeSubtractedSecondsValue(target.subtractedSeconds);
    const restoredAccumulatedMs = Math.max(
      0,
      Math.round(target.elapsedSeconds * 1000),
    );
    const restored: ActiveTimerState = {
      status: 'paused',
      sessionId: uuidv4(),
      lectureName: target.title === 'Untitled Session' ? '' : target.title,
      subject: target.subject || 'General',
      chapter:
        typeof target.chapter === 'string' && target.chapter.trim()
          ? target.chapter.trim()
          : null,
      note: target.notes || '',
      videoDurationSeconds: normalizeVideoDurationSeconds(
        target.videoDurationSeconds,
      ),
      startedAtEpochMs: null,
      sessionStartedAtIso: target.startedAt || new Date(nowMs).toISOString(),
      accumulatedMs: restoredAccumulatedMs,
      subtractedMs:
        typeof target.subtractedMs === 'number' &&
        Number.isFinite(target.subtractedMs)
          ? Math.round(target.subtractedMs)
          : subSec * 1000,
      subtractedSeconds: subSec,
      itemType: normalizeItemTypeValue(target.itemType),
      notesDone: normalizeNotesDoneValue(target.notesDone),
      version: latestState.activeTimer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: latestState.deviceId,
    };

    const adapter = getPlatformAdapter();
    set({
      activeTimer: restored,
      undoVault: nextVault,
      autoPausedNotice: null,
      ...(clearTransient ? { lastDiscardUndo: null } : {}),
      settings: {
        ...latestState.settings,
        [UNDO_VAULT_SETTING_KEY]: nextVaultJson,
      },
    });
    await adapter.saveActiveTimerState(restored);
    await adapter.setSetting(UNDO_VAULT_SETTING_KEY, nextVaultJson);
    pushTimerIfConnected(restored);
    return {
      ok: true as const,
      snapshot: target,
      message: `Restored ${target.title}`,
    };
  },

  async clearUndoVault() {
    const state = get();
    set({
      undoVault: [],
      settings: {
        ...state.settings,
        [UNDO_VAULT_SETTING_KEY]: '[]',
      },
    });
    await getPlatformAdapter().setSetting(UNDO_VAULT_SETTING_KEY, '[]');
  },

  clearDiscardUndo() {
    clearDiscardUndoTimer();
    if (get().lastDiscardUndo !== null) {
      set({ lastDiscardUndo: null });
    }
  },

  async resumeSavedSession(sessionId?: string, nowMs: number = Date.now()) {
    const state = get();
    const timer = state.activeTimer;
    const activeElapsed = computeNetElapsedMs(timer, nowMs);
    if (
      timer.status === 'running' ||
      (timer.status === 'paused' && activeElapsed > 0)
    ) {
      return {
        ok: false as const,
        message: 'Pause or finish the current session first',
      };
    }

    const sortNewestFirst = (list: StudySession[]) =>
      list
        .filter((s) => !s.deletedAt)
        .slice()
        .sort((a, b) =>
          (b.endedAt || b.updatedAt || b.createdAt || '').localeCompare(
            a.endedAt || a.updatedAt || a.createdAt || '',
          ),
        );

    const target = sessionId
      ? state.sessions.find((s) => s.id === sessionId && !s.deletedAt)
      : sortNewestFirst(state.todaySessions)[0] ||
        sortNewestFirst(state.sessions)[0];

    if (!target) {
      return {
        ok: false as const,
        message: 'No saved session found to resume',
      };
    }

    // Remove the saved record cleanly first so re-saving later never double-counts time
    await get().deleteSavedSession(target.id);

    const latestState = get();
    const resolvedSubject = target.subject || 'General';
    const restoredTitle =
      target.name === 'Untitled Session' ? '' : target.name;
    const nextTimer: ActiveTimerState = {
      status: 'running',
      sessionId: uuidv4(),
      lectureName: restoredTitle,
      subject: resolvedSubject,
      chapter:
        typeof target.chapter === 'string' && target.chapter.trim()
          ? target.chapter.trim()
          : null,
      note: target.note || '',
      videoDurationSeconds: normalizeVideoDurationSeconds(
        target.videoDurationSeconds,
      ),
      startedAtEpochMs: nowMs,
      sessionStartedAtIso: target.startedAt || new Date(nowMs).toISOString(),
      accumulatedMs: Math.max(0, Math.round(target.totalMs || 0)),
      subtractedMs: Math.round(target.subtractedMs || 0),
      subtractedSeconds: normalizeSubtractedSecondsValue(
        target.subtractedSeconds ?? (target as any).subtracted_seconds,
      ),
      itemType: normalizeItemTypeValue(
        target.itemType ?? (target as any).item_type,
      ),
      notesDone: normalizeNotesDoneValue(
        target.notesDone ?? (target as any).notes_done,
      ),
      version: latestState.activeTimer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: latestState.deviceId,
    };

    clearDiscardUndoTimer();
    set({
      activeTimer: nextTimer,
      autoPausedNotice: null,
      lastDiscardUndo: null,
    });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    if (resolvedSubject !== 'General') {
      await get().setSetting('last_subject', resolvedSubject);
    }
    pushTimerIfConnected(nextTimer);
    return { ok: true as const, session: target };
  },

  async resumeLastSession(nowMs: number = Date.now()) {
    return get().resumeSavedSession(undefined, nowMs);
  },

  async editSavedSession(
    id: string,
    patch: {
      name?: string;
      subject?: string;
      chapter?: string | null;
      note?: string;
      totalMs?: number;
      videoDurationSeconds?: number | null;
      itemType?: SessionItemType | null;
      notesDone?: boolean | null;
    },
  ) {
    const state = get();
    const existing = state.sessions.find((s) => s.id === id);
    if (!existing) return;

    const nowIso = new Date().toISOString();
    const updatePatch: SessionUpdatePatch = {};

    if (patch.name !== undefined) updatePatch.name = patch.name;
    if (patch.subject !== undefined) updatePatch.subject = patch.subject;
    if (patch.chapter !== undefined) {
      updatePatch.chapter =
        typeof patch.chapter === 'string' && patch.chapter.trim()
          ? patch.chapter.trim()
          : null;
    }
    if (patch.note !== undefined) updatePatch.note = patch.note;
    if (patch.videoDurationSeconds !== undefined) {
      updatePatch.videoDurationSeconds = normalizeVideoDurationSeconds(
        patch.videoDurationSeconds,
      );
    }
    if (patch.itemType !== undefined) {
      updatePatch.itemType = normalizeItemTypeValue(patch.itemType);
    }
    if (patch.notesDone !== undefined) {
      updatePatch.notesDone = normalizeNotesDoneValue(patch.notesDone);
    }

    if (patch.totalMs !== undefined) {
      const nextTotalMs = Math.max(0, Math.round(patch.totalMs));
      const baseRawMs =
        existing.rawMs > 0 || existing.subtractedMs < 0
          ? existing.rawMs
          : existing.totalMs + existing.subtractedMs;

      if (nextTotalMs < existing.totalMs) {
        const diff = existing.totalMs - nextTotalMs;
        const nextSubtractedMs = existing.subtractedMs + diff;
        updatePatch.totalMs = nextTotalMs;
        updatePatch.subtractedMs = nextSubtractedMs;
        updatePatch.subtractedSeconds =
          normalizeSubtractedSecondsValue(existing.subtractedSeconds) +
          Math.round(diff / 1000);
        updatePatch.rawMs = Math.max(baseRawMs, nextTotalMs + nextSubtractedMs);
      } else if (nextTotalMs > existing.totalMs) {
        const increase = nextTotalMs - existing.totalMs;
        const restoredFromSubtracted =
          existing.subtractedMs > 0
            ? Math.min(existing.subtractedMs, increase)
            : 0;
        const nextSubtractedMs = existing.subtractedMs - restoredFromSubtracted;
        updatePatch.totalMs = nextTotalMs;
        updatePatch.subtractedMs = nextSubtractedMs;
        updatePatch.rawMs =
          baseRawMs + (increase - restoredFromSubtracted);
      } else {
        updatePatch.totalMs = nextTotalMs;
      }
    }

    await getPlatformAdapter().updateSession(id, updatePatch);

    const nextSessions = state.sessions.map((s) =>
      s.id === id
        ? {
            ...s,
            ...updatePatch,
            updatedAt: nowIso,
            syncStatus: 'pending' as const,
          }
        : s,
    );
    const todayKey = getLocalDateKey();

    set({
      sessions: nextSessions,
      todaySessions: filterSessionsForDate(nextSessions, todayKey),
      currentDateKey: todayKey,
    });

    const updatedSession = nextSessions.find((s) => s.id === id);
    if (updatedSession) {
      pushSessionIfConnected(updatedSession);
    }

    const dateKey =
      extractDateKey(existing.date) ||
      extractDateKey(existing.startedAt) ||
      extractDateKey(existing.createdAt);
    if (dateKey) {
      await get().queueSheetSyncForDate(dateKey);
    }
  },

  async adjustSavedSessionByMs(id: string, deltaMs: number) {
    const state = get();
    const existing = state.sessions.find((s) => s.id === id);
    if (!existing || !Number.isFinite(deltaMs) || deltaMs === 0) {
      return { deltaMs: 0, remainingMs: existing ? existing.totalMs : 0 };
    }

    const cappedDelta =
      deltaMs >= 0
        ? Math.min(MAX_ADJUST_MS, Math.round(deltaMs))
        : -Math.min(existing.totalMs, Math.round(Math.abs(deltaMs)));
    const remainingMs = Math.max(0, existing.totalMs + cappedDelta);
    const actualDelta = remainingMs - existing.totalMs;
    const nextSubtractedMs = existing.subtractedMs - actualDelta;
    const prevSubtractedSec = normalizeSubtractedSecondsValue(
      existing.subtractedSeconds,
    );
    const nextSubtractedSeconds =
      actualDelta < 0
        ? prevSubtractedSec + Math.round(Math.abs(actualDelta) / 1000)
        : prevSubtractedSec;
    const nextRawMs =
      existing.rawMs > 0 || existing.subtractedMs < 0
        ? existing.rawMs
        : existing.totalMs + existing.subtractedMs;
    const nowIso = new Date().toISOString();

    const updatePatch: SessionUpdatePatch = {
      totalMs: remainingMs,
      rawMs: nextRawMs,
      subtractedMs: nextSubtractedMs,
      subtractedSeconds: nextSubtractedSeconds,
    };

    await getPlatformAdapter().updateSession(id, updatePatch);

    const nextSessions = state.sessions.map((s) =>
      s.id === id
        ? {
            ...s,
            totalMs: remainingMs,
            rawMs: nextRawMs,
            subtractedMs: nextSubtractedMs,
            subtractedSeconds: nextSubtractedSeconds,
            updatedAt: nowIso,
            syncStatus: 'pending' as const,
          }
        : s,
    );
    const todayKey = getLocalDateKey();

    set({
      sessions: nextSessions,
      todaySessions: filterSessionsForDate(nextSessions, todayKey),
      currentDateKey: todayKey,
    });

    const updatedSession = nextSessions.find((s) => s.id === id);
    if (updatedSession) {
      pushSessionIfConnected(updatedSession);
    }

    const dateKey =
      extractDateKey(existing.date) ||
      extractDateKey(existing.startedAt) ||
      extractDateKey(existing.createdAt);
    if (dateKey) {
      await get().queueSheetSyncForDate(dateKey);
    }

    return { deltaMs: actualDelta, remainingMs };
  },

  async subtractFromSavedSession(id: string, minutes: number) {
    const requested = Math.max(0, Number(minutes) || 0);
    if (requested <= 0) {
      const existing = get().sessions.find((s) => s.id === id);
      return { deductedMs: 0, remainingMs: existing ? existing.totalMs : 0 };
    }
    const res = await get().adjustSavedSessionByMs(id, -requested * 60_000);
    return {
      deductedMs: Math.max(0, -res.deltaMs),
      remainingMs: res.remainingMs,
    };
  },

  async deleteSavedSession(id: string) {
    const existing = get().sessions.find((s) => s.id === id);
    const nowIso = new Date().toISOString();
    await getPlatformAdapter().softDeleteSession(id);
    const state = get();
    const nextSessions = state.sessions.filter((s) => s.id !== id);
    const todayKey = getLocalDateKey();

    set({
      sessions: nextSessions,
      todaySessions: filterSessionsForDate(nextSessions, todayKey),
      currentDateKey: todayKey,
    });

    if (existing) {
      pushSessionIfConnected({
        ...existing,
        deletedAt: nowIso,
        updatedAt: nowIso,
        syncStatus: 'pending',
      });
      const dateKey =
        extractDateKey(existing.date) ||
        extractDateKey(existing.startedAt) ||
        extractDateKey(existing.createdAt);
      if (dateKey) {
        await get().queueSheetSyncForDate(dateKey);
      }
    }
  },

  async applyRemoteTimerState(remote: ActiveTimerState) {
    const state = get();
    if (!shouldAcceptRemoteTimer(state.activeTimer, remote, state.deviceId)) {
      return false;
    }

    set({
      activeTimer: remote,
      lastCloudSyncAt: new Date().toISOString(),
    });
    await getPlatformAdapter().saveActiveTimerState(remote);
    return true;
  },

  async applyRemoteSessions(remoteSessions: StudySession[]) {
    if (!remoteSessions || remoteSessions.length === 0) return 0;

    const adapter = getPlatformAdapter();
    const allLocal = await adapter.getAllSessionsIncludingDeleted();
    const localMap = new Map<string, StudySession>();
    for (const s of allLocal) {
      localMap.set(s.id, s);
    }

    let acceptedCount = 0;
    for (const remote of remoteSessions) {
      const decision = resolveSessionMerge(localMap.get(remote.id), remote);
      if (decision === 'accept-remote') {
        const normalized: StudySession = {
          ...remote,
          subtractedSeconds: normalizeSubtractedSecondsValue(
            remote.subtractedSeconds ?? (remote as any).subtracted_seconds,
          ),
          itemType: normalizeItemTypeValue(
            remote.itemType ?? (remote as any).item_type,
          ),
          notesDone: normalizeNotesDoneValue(
            remote.notesDone ?? (remote as any).notes_done,
          ),
          deletedAt: remote.deletedAt ?? null,
        };
        await adapter.upsertSession(normalized);
        localMap.set(normalized.id, normalized);
        acceptedCount++;
      }
    }

    if (acceptedCount > 0) {
      const nextSessions = Array.from(localMap.values())
        .filter((s) => !s.deletedAt)
        .sort((a, b) => {
          const dateCmp = (b.date || '').localeCompare(a.date || '');
          if (dateCmp !== 0) return dateCmp;
          return (b.createdAt || '').localeCompare(a.createdAt || '');
        });
      const todayKey = getLocalDateKey();
      set({
        sessions: nextSessions,
        todaySessions: filterSessionsForDate(nextSessions, todayKey),
        currentDateKey: todayKey,
        lastCloudSyncAt: new Date().toISOString(),
      });
    }

    return acceptedCount;
  },

  async setSetting(key: string, value: string) {
    await getPlatformAdapter().setSetting(key, value);
    let updatedHybridState: HybridEngineStatus | null = null;
    if (key === 'voice_engine_mode') {
      const mode: VoiceEngineMode =
        value === 'offline' || value === 'online' ? value : 'auto';
      getHybridVoiceController().setEngineMode(mode);
      updatedHybridState = getHybridVoiceController().getSnapshot();
    } else if (key === 'voice_local_wake_gate') {
      getHybridVoiceController().setLocalWakeGateEnabled(value !== 'false');
      updatedHybridState = getHybridVoiceController().getSnapshot();
    } else if (key === 'voice_mic_sensitivity') {
      const sens: VoiceMicSensitivity =
        value === 'high' || value === 'max' ? value : 'normal';
      getHybridVoiceController().setMicSensitivity(sens);
    } else if (key === 'voice_gemini_model') {
      void get().refreshHybridVoiceState();
    } else if (key === 'presence_auto_pause_enabled') {
      void get().syncPresenceMonitoring();
    } else if (
      key === 'tts_engine' ||
      key === 'tts_voice' ||
      key === 'tts_rate' ||
      key === 'tts_reply_language'
    ) {
      setTtsConfig(
        resolveTtsConfigFromSettings({ ...get().settings, [key]: value }),
      );
    }
    set((state) => {
      const nextSettings = {
        ...state.settings,
        [key]: value,
      };
      const resolvedPom =
        key === 'timer_mode' || key.startsWith('pomodoro_')
          ? resolvePomodoroConfig(nextSettings)
          : null;
      const resolvedMicro = key.startsWith('micro_break_')
        ? resolveMicroBreakSettings(nextSettings)
        : null;
      const nextStatus =
        key === 'sheets_webhook_url'
          ? deriveIdleSheetsStatus(
              nextSettings,
              state.pendingSheetDates,
              state.lastSheetsSyncAt,
            )
          : state.sheetsSyncStatus;
      return {
        settings: nextSettings,
        sheetsSyncStatus: nextStatus,
        ...(resolvedPom
          ? {
              timerMode: resolvedPom.timerMode,
              pomodoroConfig: resolvedPom.config,
            }
          : {}),
        ...(resolvedMicro ? { microBreakConfig: resolvedMicro } : {}),
        ...(updatedHybridState ? { hybridVoiceState: updatedHybridState } : {}),
      };
    });
  },

  async saveTags(tags: StudyTag[]) {
    await enqueueTagMutation(async () => {
      await get().setSetting('custom_tags_json', JSON.stringify(tags));
    });
  },

  async renameTag(code: string, newLabel: string) {
    const target = code.trim().toLowerCase();
    const cleanLabel = newLabel.trim();
    if (!target || !cleanLabel) return;
    await enqueueTagMutation(async () => {
      const current = getActiveTagsFromSettings(
        get().settings.custom_tags_json,
      );
      const next = current.map((t) =>
        t.code.toLowerCase() === target ? { ...t, label: cleanLabel } : t,
      );
      await get().setSetting('custom_tags_json', JSON.stringify(next));
    });
  },

  async addCustomTag(tag: StudyTag) {
    const code = tag.code.trim();
    if (!code) return;
    const label = (tag.label || code).trim();
    const cleaned: StudyTag = {
      code,
      label,
      colorToken: tag.colorToken || 'subject-os',
      custom: true,
    };
    await enqueueTagMutation(async () => {
      const current = getActiveTagsFromSettings(
        get().settings.custom_tags_json,
      );
      const withoutDup = current.filter(
        (t) => t.code.toLowerCase() !== code.toLowerCase(),
      );
      await get().setSetting(
        'custom_tags_json',
        JSON.stringify([cleaned, ...withoutDup]),
      );
    });
  },

  async removeCustomTag(code: string) {
    const target = code.trim().toLowerCase();
    if (!target || target === 'general') return;
    await enqueueTagMutation(async () => {
      const current = getActiveTagsFromSettings(
        get().settings.custom_tags_json,
      );
      const next = current.filter((t) => t.code.toLowerCase() !== target);
      await get().setSetting('custom_tags_json', JSON.stringify(next));
    });
  },

  async applyTagPreset(pack: TagPresetPack) {
    await enqueueTagMutation(async () => {
      const current = getActiveTagsFromSettings(
        get().settings.custom_tags_json,
      );
      const next = getPresetPackTags(pack, current);
      await get().setSetting('custom_tags_json', JSON.stringify(next));
    });
  },

  async queueSheetSyncForDate(date: string) {
    const dateKey = extractDateKey(date);
    if (!dateKey) return;

    const state = get();
    const nextPending = state.pendingSheetDates.includes(dateKey)
      ? state.pendingSheetDates
      : [...state.pendingSheetDates, dateKey];

    set({ pendingSheetDates: nextPending });
    await getPlatformAdapter().setSetting(
      PENDING_DATES_SETTING_KEY,
      JSON.stringify(nextPending),
    );

    const webhookUrl = (state.settings.sheets_webhook_url || '').trim();
    const autoSyncEnabled = state.settings.sheets_auto_sync !== 'false';

    if (webhookUrl && autoSyncEnabled) {
      clearSheetsSyncDebounce();
      sheetsDebounceTimer = setTimeout(() => {
        sheetsDebounceTimer = null;
        void get().flushPendingSheetSyncs();
      }, 2500);
    }
  },

  async flushPendingSheetSyncs(fetchImpl?: FetchLike) {
    if (isFlushingSheets) {
      return { ok: false, error: 'Sync already in progress' };
    }

    const state = get();
    const webhookUrl = (state.settings.sheets_webhook_url || '').trim();
    if (!webhookUrl) {
      set({ sheetsSyncStatus: 'unconfigured' });
      return { ok: false, error: 'Google Sheets Webhook URL is not configured' };
    }

    if (state.pendingSheetDates.length === 0) {
      set({
        sheetsSyncStatus: state.lastSheetsSyncAt ? 'synced' : 'idle',
        lastSheetsSyncError: null,
      });
      return { ok: true };
    }

    isFlushingSheets = true;
    clearSheetsSyncDebounce();
    set({ sheetsSyncStatus: 'syncing', lastSheetsSyncError: null });

    const adapter = getPlatformAdapter();
    const resolvedFetch = fetchImpl ?? customSheetsFetchImpl ?? undefined;
    const datesToPush = [...state.pendingSheetDates];

    try {
      for (const dateKey of datesToPush) {
        const currentState = get();
        const secret = currentState.settings.sheets_webhook_secret || '';
        const dateObj = new Date(`${dateKey}T00:00:00`);
        const dailyGoalMs = getDailyGoalMs(currentState.settings, dateObj);
        const payload = buildDaySyncPayload(
          dateKey,
          currentState.sessions,
          dailyGoalMs,
          secret,
        );

        const res = await pushDayToSheets(webhookUrl, payload, resolvedFetch);
        if (!res.ok) {
          set({
            sheetsSyncStatus: 'error',
            lastSheetsSyncError: res.error || 'Failed to sync with Google Sheets',
          });
          return {
            ok: false,
            error: res.error || 'Failed to sync with Google Sheets',
          };
        }

        const syncedIds = currentState.sessions
          .filter((s) => {
            if (s.deletedAt) return false;
            const k =
              extractDateKey(s.date) ||
              extractDateKey(s.startedAt) ||
              extractDateKey(s.createdAt);
            return k === dateKey;
          })
          .map((s) => s.id);

        if (syncedIds.length > 0) {
          await adapter.markSessionsSynced(syncedIds);
        }

        const syncedIdSet = new Set(syncedIds);
        const remainingPending = get().pendingSheetDates.filter(
          (d) => d !== dateKey,
        );
        const nowIso = new Date().toISOString();

        await adapter.setSetting(
          PENDING_DATES_SETTING_KEY,
          JSON.stringify(remainingPending),
        );
        await adapter.setSetting(LAST_SYNC_SETTING_KEY, nowIso);

        const updatedSessions = get().sessions.map((s) =>
          syncedIdSet.has(s.id) ? { ...s, syncStatus: 'synced' as const } : s,
        );
        const todayKey = getLocalDateKey();

        set({
          pendingSheetDates: remainingPending,
          lastSheetsSyncAt: nowIso,
          sessions: updatedSessions,
          todaySessions: filterSessionsForDate(updatedSessions, todayKey),
        });
      }

      set({
        sheetsSyncStatus: 'synced',
        lastSheetsSyncError: null,
      });
      return { ok: true };
    } finally {
      isFlushingSheets = false;
    }
  },

  async syncDateToSheetsNow(date: string, fetchImpl?: FetchLike) {
    const dateKey = extractDateKey(date);
    if (!dateKey) {
      return { ok: false, error: 'Invalid date' };
    }

    const state = get();
    if (!state.pendingSheetDates.includes(dateKey)) {
      const nextPending = [dateKey, ...state.pendingSheetDates];
      set({ pendingSheetDates: nextPending });
      await getPlatformAdapter().setSetting(
        PENDING_DATES_SETTING_KEY,
        JSON.stringify(nextPending),
      );
    }

    return get().flushPendingSheetSyncs(fetchImpl);
  },

  async syncRecentDaysToSheets(days: number = 7, fetchImpl?: FetchLike) {
    const todayKey = getLocalDateKey();
    const minKey = shiftLocalDateKey(todayKey, -(Math.max(1, days) - 1));
    const state = get();

    const dateSet = new Set<string>(state.pendingSheetDates);
    dateSet.add(todayKey);

    for (const s of state.sessions) {
      if (s.deletedAt) continue;
      const key =
        extractDateKey(s.date) ||
        extractDateKey(s.startedAt) ||
        extractDateKey(s.createdAt);
      if (key && key >= minKey && key <= todayKey) {
        dateSet.add(key);
      }
    }

    const nextPending = Array.from(dateSet).sort((a, b) => b.localeCompare(a));
    set({ pendingSheetDates: nextPending });
    await getPlatformAdapter().setSetting(
      PENDING_DATES_SETTING_KEY,
      JSON.stringify(nextPending),
    );

    return get().flushPendingSheetSyncs(fetchImpl);
  },

  async testSheetsConnection(fetchImpl?: FetchLike) {
    const state = get();
    const webhookUrl = (state.settings.sheets_webhook_url || '').trim();
    const secret = state.settings.sheets_webhook_secret || '';
    const resolvedFetch = fetchImpl ?? customSheetsFetchImpl ?? undefined;
    const res = await testSheetsWebhook(webhookUrl, secret, resolvedFetch);
    if (res.ok) {
      set({
        lastSheetsSyncError: null,
        sheetsSyncStatus:
          state.pendingSheetDates.length > 0
            ? 'idle'
            : state.lastSheetsSyncAt
              ? 'synced'
              : 'idle',
      });
    } else {
      set({
        sheetsSyncStatus: webhookUrl ? 'error' : 'unconfigured',
        lastSheetsSyncError: res.error || 'Connection test failed',
      });
    }
    return res;
  },

  async connectCloudSync() {
    const state = get();
    const enabled = state.settings.firebase_sync_enabled === 'true';
    const rawConfig = state.settings.firebase_config_json || '';
    const roomId = (state.settings.firebase_room_id || '').trim();

    if (!enabled) {
      if (cachedFirebaseClient) {
        await cachedFirebaseClient.stop();
      }
      set({ cloudSyncStatus: 'unconfigured', cloudSyncError: null });
      return;
    }

    const config = parseFirebaseConfig(rawConfig);
    if (!config) {
      if (cachedFirebaseClient) {
        await cachedFirebaseClient.stop();
      }
      set({
        cloudSyncStatus: rawConfig.trim() ? 'error' : 'unconfigured',
        cloudSyncError: rawConfig.trim()
          ? 'Invalid Firebase Config JSON (requires apiKey, projectId, appId)'
          : null,
      });
      return;
    }

    if (!roomId) {
      if (cachedFirebaseClient) {
        await cachedFirebaseClient.stop();
      }
      set({ cloudSyncStatus: 'unconfigured', cloudSyncError: null });
      return;
    }

    if (roomId.length < 16) {
      if (cachedFirebaseClient) {
        await cachedFirebaseClient.stop();
      }
      set({
        cloudSyncStatus: 'error',
        cloudSyncError: 'Sync Room Key must be at least 16 characters',
      });
      return;
    }

    set({ cloudSyncStatus: 'connecting', cloudSyncError: null });

    const client = await getFirebaseSyncClient();
    await client.start(config, roomId, {
      onRemoteTimer: async (remoteTimer) => {
        await get().applyRemoteTimerState(remoteTimer);
      },
      onRemoteSessions: async (remoteSessions) => {
        await get().applyRemoteSessions(remoteSessions);
      },
      onStatusChange: (clientStatus, error) => {
        const isStillEnabled = get().settings.firebase_sync_enabled === 'true';
        const nextStatus = mapFirebaseStatus(clientStatus, isStillEnabled);
        set((prev) => ({
          cloudSyncStatus: nextStatus,
          cloudSyncError: error ?? (nextStatus === 'connected' ? null : prev.cloudSyncError),
          lastCloudSyncAt:
            nextStatus === 'connected'
              ? new Date().toISOString()
              : prev.lastCloudSyncAt,
        }));
      },
    });
  },

  async disconnectCloudSync() {
    if (cachedFirebaseClient) {
      await cachedFirebaseClient.stop();
    }
    set({
      cloudSyncStatus: 'unconfigured',
      cloudSyncError: null,
    });
  },

  async syncNowWithCloud() {
    if (!cachedFirebaseClient?.isConnected()) {
      await get().connectCloudSync();
    }
    const client = cachedFirebaseClient;
    if (!client?.isConnected()) {
      return {
        ok: false,
        error: get().cloudSyncError || 'Cloud sync is not configured or disabled',
      };
    }

    try {
      const adapter = getPlatformAdapter();
      const allLocal = await adapter.getAllSessionsIncludingDeleted();
      const cutoff = shiftLocalDateKey(getLocalDateKey(), -30);

      client.pushActiveTimer(get().activeTimer);

      let pushedCount = 0;
      for (const s of allLocal) {
        const dateKey =
          extractDateKey(s.date) ||
          extractDateKey(s.startedAt) ||
          extractDateKey(s.createdAt);
        if ((dateKey && dateKey >= cutoff) || s.syncStatus !== 'synced') {
          await client.pushSession(s);
          pushedCount++;
        }
      }

      const remoteAll = await client.pullAllSessions();
      const mergedCount = await get().applyRemoteSessions(remoteAll);

      set({
        cloudSyncStatus: 'connected',
        cloudSyncError: null,
        lastCloudSyncAt: new Date().toISOString(),
      });

      return { ok: true, count: pushedCount + mergedCount };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ cloudSyncStatus: 'error', cloudSyncError: msg });
      return { ok: false, error: msg };
    }
  },

  async pullFullCloudHistory() {
    if (!cachedFirebaseClient?.isConnected()) {
      await get().connectCloudSync();
    }
    const client = cachedFirebaseClient;
    if (!client?.isConnected()) {
      return {
        ok: false,
        error: get().cloudSyncError || 'Cloud sync is not connected',
      };
    }

    try {
      const remoteAll = await client.pullAllSessions();
      const mergedCount = await get().applyRemoteSessions(remoteAll);
      set({
        cloudSyncStatus: 'connected',
        cloudSyncError: null,
        lastCloudSyncAt: new Date().toISOString(),
      });
      return { ok: true, count: mergedCount };
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      set({ cloudSyncStatus: 'error', cloudSyncError: msg });
      return { ok: false, error: msg };
    }
  },

  async testCloudSyncConnection() {
    const state = get();
    const config = parseFirebaseConfig(state.settings.firebase_config_json || '');
    const roomId = (state.settings.firebase_room_id || '').trim();
    if (!config) {
      return {
        ok: false,
        error: 'Invalid Firebase Config JSON (requires apiKey, projectId, appId)',
      };
    }
    const client = await getFirebaseSyncClient();
    return client.testConnection(config, roomId);
  },

  async refreshVoiceModelStatus() {
    if (
      typeof window === 'undefined' ||
      typeof window.electronAPI?.voiceGetModelStatus !== 'function'
    ) {
      return null;
    }
    try {
      const status = await window.electronAPI.voiceGetModelStatus();
      set({ voiceModelStatus: status });
      return status;
    } catch {
      return null;
    }
  },

  async prepareVoiceModel() {
    const api =
      typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.voicePrepareModel) {
      return {
        ok: false,
        error: 'Offline model manager is available on Windows desktop.',
      };
    }

    const unsub = api.onVoiceModelProgress
      ? api.onVoiceModelProgress((progress) => {
          set({ voiceModelProgress: progress });
        })
      : null;

    set({
      voiceError: null,
      voiceModelProgress: {
        stage: 'downloading',
        percent: 0,
        downloadedMb: 0,
        totalMb: 36,
      },
    });

    try {
      const res = await api.voicePrepareModel();
      if (res.status) {
        set({ voiceModelStatus: res.status });
      }
      if (!res.ok) {
        set({ voiceModelProgress: null, voiceError: res.error || null });
        return { ok: false, error: res.error };
      }
      set({
        voiceModelProgress: {
          stage: 'ready',
          percent: 100,
          downloadedMb: res.status?.sizeMb ?? 0,
          totalMb: res.status?.sizeMb ?? 0,
        },
      });
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Model download failed';
      set({ voiceModelProgress: null, voiceError: msg });
      return { ok: false, error: msg };
    } finally {
      unsub?.();
    }
  },

  async deleteVoiceModel() {
    const wasListening =
      get().voiceStatus === 'listening' || get().voiceStatus === 'starting';
    if (wasListening) {
      await get().stopVoiceListening();
    }
    releaseCachedVoskModel();
    const api =
      typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.voiceDeleteModel) return false;
    const res = await api.voiceDeleteModel();
    const status = await get().refreshVoiceModelStatus();
    set({
      voiceModelProgress: null,
      voiceModelStatus: status,
    });
    return Boolean(res?.success);
  },

  async refreshHybridVoiceState() {
    const snapshot = await getHybridVoiceController().notifyGeminiKeysChanged();
    set({ hybridVoiceState: snapshot });
    return snapshot;
  },

  async startVoiceListening() {
    const settings = get().settings;
    const wakeWord = (settings.voice_wake_word || 'timer').trim() || 'timer';
    const activeTags = getActiveTagsFromSettings(settings.custom_tags_json);
    const extraTags = Array.from(
      new Set(
        activeTags
          .flatMap((t) => [t.code, t.label])
          .map((s) => s.trim())
          .filter((s) => s.length > 0),
      ),
    );
    clearAwakeWindowTimer();
    lastPartialWakeAtMs = 0;
    const rawSensitivity = settings.voice_mic_sensitivity;
    const micSensitivity: VoiceMicSensitivity =
      rawSensitivity === 'high' || rawSensitivity === 'max'
        ? rawSensitivity
        : 'normal';
    const voiceEngineMode: VoiceEngineMode =
      settings.voice_engine_mode === 'offline' ||
      settings.voice_engine_mode === 'online'
        ? settings.voice_engine_mode
        : 'auto';
    set({
      voiceStatus: 'starting',
      voiceWakeStage: 'off',
      voiceError: null,
      voicePartialTranscript: null,
      voiceMicLevel: 0,
    });

    await getVoiceController().start(
      wakeWord,
      (ev) => {
        if (ev.type === 'model-progress' && ev.progress) {
          set({ voiceModelProgress: ev.progress });
          if (ev.progress.stage === 'ready') {
            void get().refreshVoiceModelStatus();
            void get().refreshHybridVoiceState();
          }
        } else if (ev.type === 'level') {
          const nextLevel = ev.level ?? 0;
          if (nextLevel !== get().voiceMicLevel) {
            set({ voiceMicLevel: nextLevel });
          }
        } else if (ev.type === 'partial') {
          const rawPartial = ev.text ?? null;
          const cur = get();
          if (
            rawPartial &&
            cur.voiceStatus === 'listening' &&
            cur.voiceWakeStage === 'standby' &&
            !isSpeaking() &&
            isCleanPartialWake(rawPartial, wakeWord) &&
            Date.now() - lastPartialWakeAtMs >= 1200
          ) {
            lastPartialWakeAtMs = Date.now();
            clearAwakeWindowTimer();
            const awakeMs = getVoiceAwakeDurationMs(cur.settings);
            if (awakeMs > 0) {
              awakeWindowTimer = setTimeout(() => {
                awakeWindowTimer = null;
                if (get().voiceWakeStage === 'awake') {
                  const nextStage =
                    get().voiceStatus === 'listening' ? 'standby' : 'off';
                  syncVoiceStageToControllers(nextStage);
                  set({
                    voiceWakeStage: nextStage,
                    voicePartialTranscript: null,
                    lastVoiceAction: null,
                  });
                  playSleepChime();
                }
              }, awakeMs);
            }
            syncVoiceStageToControllers('awake');
            set({
              voiceWakeStage: 'awake',
              lastVoiceTranscript: rawPartial,
              lastVoiceTranscriptAt: Date.now(),
              lastVoiceAction: 'Listening for command…',
              voicePartialTranscript: null,
            });
            playWakeChime();
            const revealFn =
              typeof window !== 'undefined'
                ? window.electronAPI?.appVoiceWakeActivate ??
                  window.electronAPI?.appRevealFromVoice
                : undefined;
            if (typeof revealFn === 'function') {
              void revealFn().catch(() => {});
            }
            return;
          }

          const stage = cur.voiceWakeStage;
          const wakeLower = wakeWord.toLowerCase();
          const shouldShow =
            stage === 'awake' ||
            Boolean(rawPartial && rawPartial.toLowerCase().includes(wakeLower)) ||
            rawPartial === 'Listening...' ||
            rawPartial === 'Understanding...' ||
            rawPartial === 'Transcribing offline...';
          const nextPartial = shouldShow ? rawPartial : null;
          if (nextPartial !== cur.voicePartialTranscript) {
            set({ voicePartialTranscript: nextPartial });
          }
        } else if (ev.type === 'status') {
          const nextStatus = ev.status || 'off';
          if (nextStatus === 'off' || nextStatus === 'error') {
            clearAwakeWindowTimer();
          }
          const prevStage = get().voiceWakeStage;
          const nextWakeStage =
            nextStatus === 'listening'
              ? prevStage === 'awake'
                ? 'awake'
                : 'standby'
              : 'off';
          syncVoiceStageToControllers(nextWakeStage);
          set({
            voiceStatus: nextStatus,
            voiceWakeStage: nextWakeStage,
            voiceLocale: ev.locale ?? get().voiceLocale,
            voiceError: nextStatus === 'listening' ? null : get().voiceError,
            ...(nextStatus === 'off'
              ? {
                  voiceMicLevel: 0,
                  voicePartialTranscript: null,
                }
              : {}),
            ...(nextStatus === 'listening'
              ? { voiceModelProgress: null }
              : {}),
          });
        } else if (ev.type === 'error') {
          clearAwakeWindowTimer();
          syncVoiceStageToControllers('off');
          set({
            voiceStatus: 'error',
            voiceWakeStage: 'off',
            voiceMicLevel: 0,
            voicePartialTranscript: null,
            voiceModelProgress: null,
            voiceError: ev.message || 'Voice engine error',
          });
        } else if (ev.type === 'command' && (ev.commands?.length || ev.command)) {
          set({ voicePartialTranscript: null });
          const commands =
            ev.commands && ev.commands.length > 0
              ? ev.commands
              : ev.command
                ? [ev.command]
                : [];
          void get().processParsedVoiceCommands(commands, ev.text || '', {
            confidence: ev.confidence,
          });
        } else if (ev.type === 'transcript' && ev.text) {
          set({ voicePartialTranscript: null });
          void get().processVoiceTranscript(ev.text, {
            confidence: ev.confidence,
          });
        }
      },
      {
        extraTags,
        deviceId: settings.voice_mic_device_id || undefined,
        voskMode: settings.voice_vosk_mode === 'open' ? 'open' : 'focused',
        micSensitivity,
        getMicSensitivity: () => {
          const s = get().settings.voice_mic_sensitivity;
          return s === 'high' || s === 'max' ? s : 'normal';
        },
        tags: activeTags,
        voiceEngineMode,
        getLocalWakeGateEnabled: () =>
          get().settings.voice_local_wake_gate !== 'false',
        getWakeWord: () =>
          (get().settings.voice_wake_word || 'timer').trim() || 'timer',
        getCommandContext: () => {
          const cur = get();
          const nowMs = Date.now();
          const activeSub =
            cur.activeTimer.status === 'idle' &&
            cur.activeTimer.subject === 'General'
              ? cur.settings.last_subject || 'General'
              : cur.activeTimer.subject || 'General';
          const netMs = computeNetElapsedMs(cur.activeTimer, nowMs);
          const onBreak = cur.activeBreak.status !== 'idle';
          const focusPhase =
            cur.timerMode === 'pomodoro' &&
            cur.pomodoroConfig.flowOvertimeEnabled &&
            netMs >= cur.pomodoroConfig.focusMinutes * 60_000
              ? 'overtime'
              : 'focus';
          const breakRemMins = onBreak
            ? Math.max(
                0,
                Math.ceil(computeBreakRemainingSeconds(cur.activeBreak, nowMs) / 60),
              )
            : 0;
          return {
            wakeStage: cur.voiceWakeStage,
            activeTimer: {
              status: cur.activeTimer.status,
              lectureName: cur.activeTimer.lectureName,
              subject: activeSub,
              netMinutes: Math.round(netMs / 60_000),
              timerMode: cur.timerMode,
              focusPhase,
              onBreak,
              breakRemainingMinutes: breakRemMins,
            },
            tags: getActiveTagsFromSettings(cur.settings.custom_tags_json),
            subjectChapters: getChaptersForSubject(cur.chapters, activeSub)
              .slice(0, 20)
              .map((c) => c.name),
            canUndoDiscard: Boolean(
              cur.lastDiscardUndo &&
                Date.now() <= cur.lastDiscardUndo.expiresAtMs,
            ),
          };
        },
        onHybridNotify: (message, tone) => {
          set({
            lastVoiceToast: {
              id: ++voiceToastCounter,
              message,
              tone,
            },
          });
        },
      },
    );
  },

  async stopVoiceListening() {
    clearAwakeWindowTimer();
    lastPartialWakeAtMs = 0;
    syncVoiceStageToControllers('off');
    await getVoiceController().stop();
    set({
      voiceStatus: 'off',
      voiceWakeStage: 'off',
      voiceMicLevel: 0,
      voicePartialTranscript: null,
      voiceModelProgress: null,
      voiceError: null,
    });
  },

  async sleepVoiceToStandby() {
    clearAwakeWindowTimer();
    lastPartialWakeAtMs = 0;
    const nextStage = get().voiceStatus === 'listening' ? 'standby' : 'off';
    syncVoiceStageToControllers(nextStage);
    set({
      voiceWakeStage: nextStage,
      voicePartialTranscript: null,
      lastVoiceAction: 'Returned to Standby',
    });
    playSleepChime();
  },

  async setVoiceWakeStage(stage: 'standby' | 'awake') {
    const state = get();
    if (state.voiceStatus === 'starting') {
      return;
    }
    if (state.voiceStatus !== 'listening') {
      if (stage === 'awake') {
        await state.startVoiceListening();
      }
      return;
    }
    if (stage === 'standby') {
      await state.sleepVoiceToStandby();
      return;
    }

    lastPartialWakeAtMs = 0;
    clearAwakeWindowTimer();
    const awakeMs = getVoiceAwakeDurationMs(state.settings);
    if (awakeMs > 0) {
      awakeWindowTimer = setTimeout(() => {
        awakeWindowTimer = null;
        if (get().voiceWakeStage === 'awake') {
          const nextStage =
            get().voiceStatus === 'listening' ? 'standby' : 'off';
          syncVoiceStageToControllers(nextStage);
          set({
            voiceWakeStage: nextStage,
            voicePartialTranscript: null,
            lastVoiceAction: null,
          });
          playSleepChime();
        }
      }, awakeMs);
    }
    syncVoiceStageToControllers('awake');
    set({
      voiceWakeStage: 'awake',
      voicePartialTranscript: null,
      lastVoiceAction: 'Listening for command…',
    });
    playWakeChime();
  },

  async toggleVoiceWakeStage() {
    const state = get();
    if (state.voiceStatus !== 'listening') {
      await state.toggleVoiceListening();
      return;
    }
    await state.setVoiceWakeStage(
      state.voiceWakeStage === 'awake' ? 'standby' : 'awake',
    );
  },

  async toggleVoiceListening() {
    const current = get().voiceStatus;
    if (current === 'listening' || current === 'starting') {
      await get().setSetting('voice_auto_listen', 'false');
      await get().stopVoiceListening();
    } else {
      await get().setSetting('voice_auto_listen', 'true');
      await get().startVoiceListening();
    }
  },

  async processParsedVoiceCommand(
    command: VoiceCommand,
    transcript: string,
    options?: {
      ignoreEchoSuppression?: boolean;
      confidence?: number;
      nowMs?: number;
    },
  ) {
    return get().processParsedVoiceCommands([command], transcript, options);
  },

  async processParsedVoiceCommands(
    commands: VoiceCommand[],
    transcript: string,
    options?: {
      ignoreEchoSuppression?: boolean;
      confidence?: number;
      nowMs?: number;
    },
  ) {
    const state = get();
    const suppressedByEcho = !options?.ignoreEchoSuppression && isSpeaking();
    if (suppressedByEcho) {
      return {
        command: {
          type: 'ignored',
          reason: 'no-wake-word',
          raw: transcript,
        } satisfies VoiceCommand,
        result: {
          executed: false,
          feedbackText: '',
          toastMessage: '',
          tone: 'info' as const,
        },
      };
    }

    const isAwake = state.voiceWakeStage === 'awake';

    // HARD CODE GUARD IN STANDBY: block any parsed commands without wake word
    // (or standalone "undo" strictly inside an active 15s undo window).
    if (state.voiceWakeStage === 'standby') {
      const nowForUndo = options?.nowMs ?? Date.now();
      const hasLiveUndo = Boolean(
        state.lastDiscardUndo && nowForUndo <= state.lastDiscardUndo.expiresAtMs,
      );
      const wakeWord =
        (state.settings.voice_wake_word || 'timer').trim() || 'timer';
      const gate = filterCommandsForStandbyWake(
        commands,
        transcript,
        wakeWord,
        hasLiveUndo,
      );
      if (!gate.allowed) {
        return {
          command: gate.commands[0],
          result: {
            executed: false,
            feedbackText: '',
            toastMessage: '',
            tone: 'info' as const,
          },
        };
      }
    }

    const scheduleRollingAwake = (latestSettings: Record<string, string>) => {
      clearAwakeWindowTimer();
      const awakeMs = getVoiceAwakeDurationMs(latestSettings);
      if (awakeMs <= 0) return;
      awakeWindowTimer = setTimeout(() => {
        awakeWindowTimer = null;
        if (get().voiceWakeStage === 'awake') {
          const nextStage =
            get().voiceStatus === 'listening' ? 'standby' : 'off';
          syncVoiceStageToControllers(nextStage);
          set({
            voiceWakeStage: nextStage,
            voicePartialTranscript: null,
            lastVoiceAction: null,
          });
          playSleepChime();
        }
      }, awakeMs);
    };

    const nonIgnored = commands
      .filter((cmd) => cmd.type !== 'ignored')
      .slice(0, 4);

    if (nonIgnored.length === 0) {
      const firstIgnored: VoiceCommand =
        commands[0]?.type === 'ignored'
          ? commands[0]
          : {
              type: 'ignored',
              reason: 'unrecognized',
              raw: transcript,
            };
      if (
        !isAwake &&
        firstIgnored.type === 'ignored' &&
        firstIgnored.reason === 'no-wake-word'
      ) {
        return {
          command: firstIgnored,
          result: {
            executed: false,
            feedbackText: '',
            toastMessage: '',
            tone: 'info' as const,
          },
        };
      }

      set({
        lastVoiceTranscript: transcript,
        lastVoiceTranscriptAt: Date.now(),
        lastVoiceConfidence: options?.confidence ?? null,
        lastVoiceAction: `Unrecognized: "${transcript.trim()}"`,
      });
      return {
        command: firstIgnored,
        result: {
          executed: false,
          feedbackText: '',
          toastMessage: '',
          tone: 'info' as const,
        },
      };
    }

    const actions = nonIgnored.filter((cmd) => cmd.type !== 'wake');

    if (actions.length === 0) {
      const wakeCmd = nonIgnored[0];
      const dedupPartialWake =
        isAwake && Date.now() - lastPartialWakeAtMs < 1200;
      scheduleRollingAwake(state.settings);
      syncVoiceStageToControllers('awake');

      set({
        voiceWakeStage: 'awake',
        lastVoiceTranscript: transcript,
        lastVoiceTranscriptAt: Date.now(),
        lastVoiceConfidence: options?.confidence ?? null,
        lastVoiceAction: 'Listening for command…',
        voicePartialTranscript: null,
      });

      if (!dedupPartialWake) {
        playWakeChime();
        const revealFn =
          typeof window !== 'undefined'
            ? window.electronAPI?.appVoiceWakeActivate ??
              window.electronAPI?.appRevealFromVoice
            : undefined;
        if (typeof revealFn === 'function') {
          void revealFn().catch(() => {});
        }
      }

      return {
        command: wakeCmd,
        result: {
          executed: true,
          feedbackText: '',
          toastMessage: '',
          tone: 'info' as const,
        },
      };
    }

    set({
      lastVoiceTranscript: transcript,
      lastVoiceTranscriptAt: Date.now(),
      lastVoiceConfidence: options?.confidence ?? null,
    });

    const isChain = actions.length > 1;
    const results: VoiceExecutionResult[] = [];
    let stoppedMicOrSlept = false;
    let hidToTray = false;

    for (const cmd of actions) {
      if (cmd.type === 'mic_off' || cmd.type === 'sleep_voice') {
        clearAwakeWindowTimer();
        stoppedMicOrSlept = true;
      }
      if (cmd.type === 'hide_window') {
        clearAwakeWindowTimer();
        hidToTray = true;
      }
      const stepResult = await executeVoiceCommand(cmd, get(), {
        ignoreEchoSuppression: isChain ? true : options?.ignoreEchoSuppression,
        suppressTts: isChain,
        suppressWindowReveal: true,
        nowMs: options?.nowMs,
        sourceTranscript: transcript,
      });
      results.push(stepResult);
    }

    const after = get();
    const handledWindowExplicitly = actions.some(
      (c) =>
        c.type === 'open_window' ||
        c.type === 'minimize_window' ||
        c.type === 'send_to_back' ||
        c.type === 'hide_window' ||
        (c.type === 'app_action' &&
          (c.action === 'open_mini_window' ||
            c.action === 'close_mini_window' ||
            c.action === 'toggle_mini_window')),
    );
    const anyFeedbackSpeech = results.some((r) => Boolean(r.feedbackText));

    if (hidToTray && after.voiceStatus === 'listening') {
      // Hiding to tray keeps voice actively listening in Standby (never stuck in Awake)
      clearAwakeWindowTimer();
      syncVoiceStageToControllers('standby');
      set({
        voiceWakeStage: 'standby',
        voicePartialTranscript: null,
      });
    } else if (!stoppedMicOrSlept && after.voiceStatus === 'listening') {
      const enteredAwakeFromStandby = state.voiceWakeStage === 'standby';
      // Transition/refresh Awake mode on any valid non-sleep command so follow-ups require no wake word
      scheduleRollingAwake(after.settings);
      syncVoiceStageToControllers('awake');
      if (after.voiceWakeStage !== 'awake') {
        set({ voiceWakeStage: 'awake' });
      }
      if (enteredAwakeFromStandby && !handledWindowExplicitly) {
        if (!anyFeedbackSpeech && !isSpeaking()) {
          playWakeChime();
        }
        const revealFn =
          typeof window !== 'undefined'
            ? window.electronAPI?.appVoiceWakeActivate ??
              window.electronAPI?.appRevealFromVoice
            : undefined;
        if (typeof revealFn === 'function') {
          void revealFn().catch(() => {});
        }
      }
    } else if (actions.some((c) => c.type === 'sleep_voice')) {
      syncVoiceStageToControllers(
        after.voiceStatus === 'listening' ? 'standby' : 'off',
      );
    }

    let finalResult: VoiceExecutionResult;
    if (!isChain) {
      finalResult = results[0];
    } else {
      const executedParts = results.filter((r) => r.executed);
      const toastSource = executedParts.length > 0 ? executedParts : results;
      const combinedToast = toastSource
        .map((r) => r.toastMessage)
        .filter(Boolean)
        .join(' · ');
      const combinedSpeech = executedParts
        .map((r) => r.feedbackText)
        .filter(Boolean)
        .join(', and ');
      const hasUndoAction = results.some((r) => r.hasUndoAction);
      const tone = results.some((r) => r.tone === 'success')
        ? 'success'
        : results.some((r) => r.tone === 'warning')
          ? 'warning'
          : 'info';

      if (combinedSpeech) {
        speakFeedback(
          combinedSpeech,
          after.settings.voice_tts_enabled !== 'false',
          options?.nowMs ?? Date.now(),
          undefined,
          hasUndoAction
            ? () => {
                get().refreshUndoWindowAfterSpeech(
                  options?.nowMs ?? Date.now(),
                );
              }
            : undefined,
        );
      }

      finalResult = {
        executed: executedParts.length > 0,
        feedbackText: combinedSpeech,
        toastMessage: combinedToast,
        tone,
        hasUndoAction,
      };
    }

    if (finalResult.toastMessage) {
      set({
        lastVoiceAction: finalResult.toastMessage,
        lastVoiceToast: {
          id: ++voiceToastCounter,
          message: finalResult.toastMessage,
          tone: finalResult.tone,
          hasUndoAction: finalResult.hasUndoAction,
        },
      });
    }

    return { command: actions[0], result: finalResult };
  },

  async processVoiceTranscript(
    transcript: string,
    options?: { ignoreEchoSuppression?: boolean; confidence?: number },
  ) {
    const state = get();
    const wakeWord =
      (state.settings.voice_wake_word || 'timer').trim() || 'timer';
    const activeTags = getActiveTagsFromSettings(
      state.settings.custom_tags_json,
    );
    const isAwake = state.voiceWakeStage === 'awake';
    const hasLiveUndo = Boolean(
      state.lastDiscardUndo && Date.now() <= state.lastDiscardUndo.expiresAtMs,
    );
    let commands = parseVoiceCommands(transcript, wakeWord, activeTags, {
      allowWithoutWakeWord: isAwake,
    });
    if (
      !isAwake &&
      commands.every((c) => c.type === 'ignored') &&
      hasLiveUndo
    ) {
      const bareCandidate = parseVoiceTranscript(
        transcript,
        wakeWord,
        activeTags,
        { allowWithoutWakeWord: true },
      );
      if (bareCandidate.type === 'undo_discard') {
        commands = [bareCandidate];
      }
    }
    return get().processParsedVoiceCommands(commands, transcript, options);
  },

  async addBackCameraGrace(nowMs: number = Date.now()) {
    const state = get();
    const notice = state.autoPausedNotice;
    const timer = state.activeTimer;
    if (!notice || notice.subtractedSeconds <= 0 || timer.status === 'idle') {
      if (notice) {
        set({ autoPausedNotice: null });
      }
      return {
        addedBackSeconds: 0,
        remainingMs: computeNetElapsedMs(timer, nowMs),
      };
    }

    const secToRestore = Math.max(0, Math.round(notice.subtractedSeconds));
    const currentNet = computeNetElapsedMs(timer, nowMs);
    const restoreMs = Math.min(MAX_ADJUST_MS, secToRestore * 1000);
    const nextNet = currentNet + restoreMs;
    const prevSubtractedSec = normalizeSubtractedSecondsValue(
      timer.subtractedSeconds,
    );
    const nextTimer: ActiveTimerState = {
      ...timer,
      accumulatedMs: nextNet,
      startedAtEpochMs: timer.status === 'running' ? nowMs : null,
      subtractedMs: timer.subtractedMs - restoreMs,
      subtractedSeconds: Math.max(0, prevSubtractedSec - secToRestore),
      version: timer.version + 1,
      updatedAtEpochMs: nowMs,
      updatedByDeviceId: state.deviceId,
    };

    set({
      activeTimer: nextTimer,
      autoPausedNotice: null,
    });
    await getPlatformAdapter().saveActiveTimerState(nextTimer);
    pushTimerIfConnected(nextTimer);
    return {
      addedBackSeconds: Math.round(restoreMs / 1000),
      remainingMs: nextNet,
    };
  },

  dismissAutoPausedNotice() {
    set({ autoPausedNotice: null });
  },

  async refreshPresenceModelStatus() {
    if (
      typeof window === 'undefined' ||
      !window.electronAPI?.presenceGetModelStatus
    ) {
      return null;
    }
    try {
      const status = await window.electronAPI.presenceGetModelStatus();
      set({ presenceModelStatus: status });
      return status;
    } catch {
      return null;
    }
  },

  async preparePresenceModel() {
    const api =
      typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.presencePrepareModel) {
      return {
        ok: false,
        error: 'Offline pose model manager is available on Windows desktop.',
      };
    }

    const unsub = api.onPresenceModelProgress
      ? api.onPresenceModelProgress((progress) => {
          set({ presenceModelProgress: progress });
        })
      : null;

    set({
      presenceError: null,
      presenceModelProgress: {
        stage: 'downloading',
        percent: 0,
        downloadedMb: 0,
        totalMb: 5.5,
      },
    });

    try {
      const res = await api.presencePrepareModel();
      if (res.status) {
        set({ presenceModelStatus: res.status });
      }
      if (!res.ok) {
        set({
          presenceModelProgress: null,
          presenceError: res.error || null,
        });
        return { ok: false, error: res.error };
      }
      set({
        presenceModelProgress: {
          stage: 'ready',
          percent: 100,
          downloadedMb: res.status?.sizeMb ?? 5.5,
          totalMb: res.status?.sizeMb ?? 5.5,
        },
      });
      return { ok: true };
    } catch (err) {
      const msg =
        err instanceof Error ? err.message : 'Pose model download failed';
      set({ presenceModelProgress: null, presenceError: msg });
      return { ok: false, error: msg };
    } finally {
      unsub?.();
    }
  },

  async deletePresenceModel() {
    if (getPresenceMonitorService().isRunning()) {
      await getPresenceMonitorService().stop({ silentStatus: false });
    }
    releaseCachedPresenceModel();
    const api =
      typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.presenceDeleteModel) return false;
    const res = await api.presenceDeleteModel();
    const status = await get().refreshPresenceModelStatus();
    set({
      presenceModelProgress: null,
      presenceModelStatus: status,
      presenceStatus: 'off',
      presenceError: null,
    });
    return Boolean(res?.success);
  },

  async syncPresenceMonitoring() {
    const api =
      typeof window !== 'undefined' ? window.electronAPI : undefined;
    const state = get();
    const hasDesktopPresence = Boolean(api?.presencePrepareModel);

    if (!hasDesktopPresence) return;

    const enabled = state.settings.presence_auto_pause_enabled === 'true';
    const isOnBreak = state.activeBreak.status === 'running';
    const isTimerRunning = state.activeTimer.status === 'running' && !isOnBreak;

    if (!enabled || !isTimerRunning) {
      lastPresenceConfigSig = '';
      if (
        getPresenceMonitorService().isRunning() ||
        state.presenceStatus === 'watching' ||
        state.presenceStatus === 'starting' ||
        state.presenceStatus === 'camera_busy' ||
        state.presenceStatus === 'error'
      ) {
        await getPresenceMonitorService().stop({ silentStatus: true });
        set({ presenceStatus: 'off', presenceError: null });
      }
      return;
    }

    let modelStatus = state.presenceModelStatus;
    if (!modelStatus) {
      modelStatus = await get().refreshPresenceModelStatus();
    }
    if (!modelStatus?.ready) {
      lastPresenceConfigSig = '';
      if (getPresenceMonitorService().isRunning()) {
        await getPresenceMonitorService().stop({ silentStatus: true });
      }
      set({ presenceStatus: 'off' });
      return;
    }

    const graceRaw = Number(state.settings.presence_grace_seconds ?? 45);
    const graceSeconds =
      graceRaw === 30 || graceRaw === 45 || graceRaw === 60 ? graceRaw : 45;
    const deviceId = state.settings.presence_camera_device_id || '';
    const nextSig = `${deviceId}::${graceSeconds}`;

    if (
      getPresenceMonitorService().isRunning() &&
      lastPresenceConfigSig === nextSig
    ) {
      return;
    }

    lastPresenceConfigSig = nextSig;

    try {
      const prep = await api!.presencePrepareModel();
      const latest = get();
      if (
        latest.activeTimer.status !== 'running' ||
        latest.activeBreak.status === 'running' ||
        latest.settings.presence_auto_pause_enabled !== 'true'
      ) {
        lastPresenceConfigSig = '';
        await getPresenceMonitorService().stop({ silentStatus: true });
        set({ presenceStatus: 'off' });
        return;
      }

      if (!prep.ok || !prep.modelUrl || !prep.wasmRootUrl) {
        lastPresenceConfigSig = '';
        set({
          presenceStatus: 'error',
          presenceError:
            prep.error || 'Failed to prepare offline pose model server.',
        });
        return;
      }

      await getPresenceMonitorService().start(
        {
          modelUrl: prep.modelUrl,
          wasmRootUrl: prep.wasmRootUrl,
          deviceId: deviceId || undefined,
          graceSeconds,
        },
        {
          onStatus: (status, error) => {
            set({
              presenceStatus: status,
              presenceError: error ?? null,
            });
          },
          onAutoPause: (subtractedSeconds) => {
            void (async () => {
              const cur = get();
              if (cur.activeTimer.status !== 'running') return;
              await cur.pause();
              const adj = await get().adjustActiveTimerByMs(
                -subtractedSeconds * 1000,
              );
              const actualSubtractedSec = Math.round(Math.abs(adj.deltaMs) / 1000);
              set({
                autoPausedNotice: {
                  subtractedSeconds: actualSubtractedSec,
                  timestamp: Date.now(),
                },
                presenceStatus: 'paused_away',
                presenceError: null,
              });
              try {
                await window.electronAPI?.appOpenMainFromPresencePause?.();
              } catch {
                // ignore if window focus fails
              }
            })();
          },
        },
      );
    } catch (err) {
      lastPresenceConfigSig = '';
      set({
        presenceStatus: 'error',
        presenceError:
          err instanceof Error ? err.message : 'Camera guard failed to start.',
      });
    }
  },
}));

export const DEFAULT_WEEKDAY_GOAL_HOURS = 5;
export const DEFAULT_WEEKEND_GOAL_HOURS = 10;

export function isSingleKeyShortcutsEnabled(
  settings: Record<string, string>,
): boolean {
  return settings.single_key_shortcuts !== 'false';
}

export function getDailyGoalMs(
  settings: Record<string, string>,
  date: Date = new Date(),
): number {
  const day = date.getDay();
  const isWeekend = day === 0 || day === 6;
  const rawHours = isWeekend
    ? Number(settings.weekend_goal_hours ?? DEFAULT_WEEKEND_GOAL_HOURS)
    : Number(settings.weekday_goal_hours ?? DEFAULT_WEEKDAY_GOAL_HOURS);
  const safeHours =
    Number.isFinite(rawHours) && rawHours > 0
      ? rawHours
      : isWeekend
        ? DEFAULT_WEEKEND_GOAL_HOURS
        : DEFAULT_WEEKDAY_GOAL_HOURS;
  return Math.round(safeHours * 3_600_000);
}

export function getTodaySessions(
  state: Pick<StudyStoreState, 'sessions'>,
  dateKey: string = getLocalDateKey(),
): StudySession[] {
  return filterSessionsForDate(state.sessions, dateKey);
}

export function getTodayTotalMs(
  state: Pick<StudyStoreState, 'sessions'>,
  dateKey: string = getLocalDateKey(),
): number {
  return getTodaySessions(state, dateKey).reduce(
    (sum, session) => sum + Math.max(0, session.totalMs),
    0,
  );
}

export function getTodayBreakdownBySubject(
  state: Pick<StudyStoreState, 'sessions'>,
  dateKey: string = getLocalDateKey(),
): Record<string, number> {
  return getTodaySessions(state, dateKey).reduce<Record<string, number>>(
    (acc, session) => {
      const subject = session.subject || 'General';
      acc[subject] = (acc[subject] || 0) + Math.max(0, session.totalMs);
      return acc;
    },
    {},
  );
}
