import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useTheme } from './hooks/useTheme';
import { exportSetupBundle, parseSetupBundle } from './services/configBundle';
import {
  hasAndroidMicPermission,
  isAndroidNative,
} from './services/androidBridge';
import { generateSyncRoomId, parseFirebaseConfig } from './services/syncConflict';
import {
  checkForUpdates,
  getAppVersion,
  getEmbeddedAppVersion,
  getUpdatePlatform,
  installReadyUpdate,
  subscribeUpdateEvents,
  type UpdateSnapshot,
} from './services/updateService';
import {
  DEFAULT_WEEKDAY_GOAL_HOURS,
  DEFAULT_WEEKEND_GOAL_HOURS,
  isSingleKeyShortcutsEnabled,
  useStudyStore,
} from './store/useStudyStore';
import {
  getLocalDateKey,
  type StudySession,
  type TagPresetPack,
} from './types/study';
import {
  MICRO_BREAK_DURATION_OPTIONS,
  MICRO_BREAK_INTERVAL_OPTIONS,
} from './utils/microBreaks';
import type {
  GeminiApiKeyPoolEntryPayload,
  GeminiConfigPayload,
  IdleNudgeLiveStatusPayload,
  MirrorBackupStatusPayload,
  StagingStatusSnapshot,
} from './types/global';
import { formatDateIST } from './utils/gateStagingPayload';
import { getActiveTagsFromSettings } from './utils/subjects';
import {
  getHybridVoiceController,
  type VoiceEngineMode,
} from './services/hybridVoiceController';
import {
  NEURAL_TTS_VOICE_OPTIONS,
  resolveTtsConfigFromSettings,
  speakFeedback,
  type NeuralTtsVoiceId,
  type TtsEngineMode,
  type TtsReplyLanguage,
} from './services/ttsService';
import { formatMs } from './utils/formatTime';
import { formatVideoLength } from './utils/videoLength';
import { showToast } from './Components/Toast';
import VoiceMicMeter from './Components/VoiceMicMeter';
import { IconChevronDown, IconPlay, IconPlus } from './Components/icons';

type SettingsTab = 'general' | 'voice' | 'guard' | 'sync' | 'updates';

const DEFAULT_GEMINI_MODEL_ID = 'gemini-3.5-flash-lite';
const GEMINI_MODEL_PRESETS = [
  { id: 'gemini-3.5-flash-lite', label: 'Gemini 3.5 Flash-Lite (Recommended)' },
  { id: 'gemini-3.8-flash', label: 'Gemini 3.8 Flash' },
] as const;
const GEMINI_CUSTOM_MODEL_OPTION = '__custom__';
const isGeminiPresetModel = (id: string) =>
  GEMINI_MODEL_PRESETS.some((p) => p.id === id);

const SETTINGS_TABS: Array<{ id: SettingsTab; label: string }> = [
  { id: 'general', label: 'General' },
  { id: 'voice', label: 'Voice' },
  { id: 'guard', label: 'Focus Guard' },
  { id: 'sync', label: 'Sync & Data' },
  { id: 'updates', label: 'Updates' },
];

function formatCooldownRemaining(untilMs: number | null): string {
  if (!untilMs) return '';
  const diffSec = Math.max(1, Math.round((untilMs - Date.now()) / 1000));
  if (diffSec >= 3600) {
    const hrs = Math.floor(diffSec / 3600);
    const mins = Math.floor((diffSec % 3600) / 60);
    return mins > 0 ? `${hrs}h ${mins}m left` : `${hrs}h left`;
  }
  if (diffSec >= 60) {
    return `${Math.ceil(diffSec / 60)}m left`;
  }
  return `${diffSec}s left`;
}

function formatMmSsCountdown(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function escapeCsvCell(value: string | number): string {
  const str = String(value ?? '');
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function downloadBlobFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildSessionsCsv(sessions: StudySession[]): string {
  const header = [
    'Date',
    'Tag',
    'Chapter',
    'Session',
    'StartedAt',
    'EndedAt',
    'NetMinutes',
    'RawMinutes',
    'AdjustedMinutes',
    'VideoLengthMinutes',
    'VideoLength',
    'Note',
    'DeviceID',
  ].join(',');

  const rows = sessions
    .filter((s) => !s.deletedAt)
    .map((s) => {
      const netMin = Math.round((Math.max(0, s.totalMs) / 60_000) * 100) / 100;
      const rawMin = Math.round((Math.max(0, s.rawMs) / 60_000) * 100) / 100;
      const adjMin = Math.round((-s.subtractedMs / 60_000) * 100) / 100;
      const vidSec = Number(s.videoDurationSeconds || 0);
      const vidMin =
        vidSec > 0 ? Math.round((vidSec / 60) * 100) / 100 : '';
      const vidFmt = vidSec > 0 ? formatVideoLength(vidSec) : '';
      return [
        escapeCsvCell(s.date),
        escapeCsvCell(s.subject || 'General'),
        escapeCsvCell(s.chapter || ''),
        escapeCsvCell(s.name),
        escapeCsvCell(s.startedAt || ''),
        escapeCsvCell(s.endedAt || ''),
        escapeCsvCell(netMin),
        escapeCsvCell(rawMin),
        escapeCsvCell(adjMin),
        escapeCsvCell(vidMin),
        escapeCsvCell(vidFmt),
        escapeCsvCell(s.note || ''),
        escapeCsvCell(s.deviceId || ''),
      ].join(',');
    });

  return [header, ...rows].join('\n');
}

function Settings() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTab = useStudyStore((s) => s.activeSettingsTab);
  const setActiveSettingsTab = useStudyStore((s) => s.setActiveSettingsTab);

  useEffect(() => {
    const t = searchParams.get('tab');
    const mapped = t === 'focus-guard' ? 'guard' : t;
    if (mapped && SETTINGS_TABS.some((item) => item.id === mapped)) {
      setActiveSettingsTab(mapped as SettingsTab);
    }
  }, [searchParams, setActiveSettingsTab]);

  const selectTab = (tab: SettingsTab) => {
    setActiveSettingsTab(tab);
    if (searchParams.has('tab')) {
      setSearchParams({}, { replace: true });
    }
  };

  const { theme, setTheme } = useTheme();
  const settings = useStudyStore((s) => s.settings);
  const sessions = useStudyStore((s) => s.sessions);
  const chapters = useStudyStore((s) => s.chapters);
  const deviceId = useStudyStore((s) => s.deviceId);
  const sheetsSyncStatus = useStudyStore((s) => s.sheetsSyncStatus);
  const lastSheetsSyncAt = useStudyStore((s) => s.lastSheetsSyncAt);
  const lastSheetsSyncError = useStudyStore((s) => s.lastSheetsSyncError);
  const pendingSheetDates = useStudyStore((s) => s.pendingSheetDates);

  const cloudSyncStatus = useStudyStore((s) => s.cloudSyncStatus);
  const cloudSyncError = useStudyStore((s) => s.cloudSyncError);
  const lastCloudSyncAt = useStudyStore((s) => s.lastCloudSyncAt);
  const voiceStatus = useStudyStore((s) => s.voiceStatus);
  const microBreakConfig = useStudyStore((s) => s.microBreakConfig);
  const setMicroBreakConfig = useStudyStore((s) => s.setMicroBreakConfig);
  const hybridVoiceState = useStudyStore((s) => s.hybridVoiceState);
  const voiceModelProgress = useStudyStore((s) => s.voiceModelProgress);
  const voiceModelStatus = useStudyStore((s) => s.voiceModelStatus);
  const lastVoiceTranscript = useStudyStore((s) => s.lastVoiceTranscript);
  const lastVoiceConfidence = useStudyStore((s) => s.lastVoiceConfidence);
  const lastVoiceAction = useStudyStore((s) => s.lastVoiceAction);
  const voiceError = useStudyStore((s) => s.voiceError);

  const setSetting = useStudyStore((s) => s.setSetting);
  const addCustomTag = useStudyStore((s) => s.addCustomTag);
  const renameTag = useStudyStore((s) => s.renameTag);
  const removeCustomTag = useStudyStore((s) => s.removeCustomTag);
  const applyTagPreset = useStudyStore((s) => s.applyTagPreset);
  const importSessions = useStudyStore((s) => s.importSessions);
  const importChapters = useStudyStore((s) => s.importChapters);
  const hydrate = useStudyStore((s) => s.hydrate);
  const testSheetsConnection = useStudyStore((s) => s.testSheetsConnection);
  const syncDateToSheetsNow = useStudyStore((s) => s.syncDateToSheetsNow);
  const syncRecentDaysToSheets = useStudyStore((s) => s.syncRecentDaysToSheets);
  const connectCloudSync = useStudyStore((s) => s.connectCloudSync);
  const disconnectCloudSync = useStudyStore((s) => s.disconnectCloudSync);
  const syncNowWithCloud = useStudyStore((s) => s.syncNowWithCloud);
  const pullFullCloudHistory = useStudyStore((s) => s.pullFullCloudHistory);
  const testCloudSyncConnection = useStudyStore((s) => s.testCloudSyncConnection);
  const refreshVoiceModelStatus = useStudyStore((s) => s.refreshVoiceModelStatus);
  const refreshHybridVoiceState = useStudyStore((s) => s.refreshHybridVoiceState);
  const prepareVoiceModel = useStudyStore((s) => s.prepareVoiceModel);
  const deleteVoiceModel = useStudyStore((s) => s.deleteVoiceModel);
  const startVoiceListening = useStudyStore((s) => s.startVoiceListening);
  const toggleVoiceListening = useStudyStore((s) => s.toggleVoiceListening);
  const processVoiceTranscript = useStudyStore((s) => s.processVoiceTranscript);
  const presenceStatus = useStudyStore((s) => s.presenceStatus);
  const presenceError = useStudyStore((s) => s.presenceError);
  const presenceModelStatus = useStudyStore((s) => s.presenceModelStatus);
  const presenceModelProgress = useStudyStore((s) => s.presenceModelProgress);
  const refreshPresenceModelStatus = useStudyStore(
    (s) => s.refreshPresenceModelStatus,
  );
  const preparePresenceModel = useStudyStore((s) => s.preparePresenceModel);
  const deletePresenceModel = useStudyStore((s) => s.deletePresenceModel);

  // General
  const [weekdayGoal, setWeekdayGoal] = useState(
    settings.weekday_goal_hours ?? String(DEFAULT_WEEKDAY_GOAL_HOURS),
  );
  const [weekendGoal, setWeekendGoal] = useState(
    settings.weekend_goal_hours ?? String(DEFAULT_WEEKEND_GOAL_HOURS),
  );
  const [wakeStartup, setWakeStartup] = useState(() => {
    if (settings.launch_at_startup !== undefined) {
      return settings.launch_at_startup !== 'false';
    }
    if (settings.voice_wake_on_startup !== undefined) {
      return settings.voice_wake_on_startup === 'true';
    }
    return true;
  });
  const [closeToTray, setCloseToTray] = useState(
    settings.close_to_tray !== 'false',
  );
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [tagsOpen, setTagsOpen] = useState(false);
  const [newTagCode, setNewTagCode] = useState('');
  const [newTagLabel, setNewTagLabel] = useState('');
  const [editingTagCode, setEditingTagCode] = useState<string | null>(null);
  const [editingTagLabel, setEditingTagLabel] = useState('');

  // Voice
  const [wakeWord, setWakeWord] = useState(
    settings.voice_wake_word ?? 'timer',
  );
  const [ttsEnabled, setTtsEnabled] = useState(
    settings.voice_tts_enabled !== 'false',
  );
  const [ttsEngine, setTtsEngine] = useState<TtsEngineMode>(
    () => resolveTtsConfigFromSettings(settings).engine,
  );
  const [ttsVoice, setTtsVoice] = useState<NeuralTtsVoiceId>(
    () => resolveTtsConfigFromSettings(settings).voice,
  );
  const [ttsRate, setTtsRate] = useState<number>(
    () => resolveTtsConfigFromSettings(settings).rate,
  );
  const [ttsReplyLang, setTtsReplyLang] = useState<TtsReplyLanguage>(
    () => resolveTtsConfigFromSettings(settings).replyLanguage,
  );
  const [playingPreviewVoice, setPlayingPreviewVoice] =
    useState<NeuralTtsVoiceId | null>(null);
  const [selectedMicId, setSelectedMicId] = useState(
    settings.voice_mic_device_id ?? '',
  );
  const [audioInputs, setAudioInputs] = useState<
    Array<{ deviceId: string; label: string }>
  >([]);
  const [alwaysListen, setAlwaysListen] = useState(
    settings.voice_auto_listen !== 'false',
  );
  const [micSensitivity, setMicSensitivity] = useState<'normal' | 'high' | 'max'>(
    settings.voice_mic_sensitivity === 'high' ||
      settings.voice_mic_sensitivity === 'max'
      ? settings.voice_mic_sensitivity
      : 'normal',
  );
  const [awakeSeconds, setAwakeSeconds] = useState(
    settings.voice_awake_seconds === '0' ||
      settings.voice_awake_seconds === '30' ||
      settings.voice_awake_seconds === '60' ||
      settings.voice_awake_seconds === '180'
      ? settings.voice_awake_seconds
      : '60',
  );
  const [micTesting, setMicTesting] = useState(false);
  const [micTestLevel, setMicTestLevel] = useState(0);
  const micTestCleanupRef = useRef<(() => void) | null>(null);

  const [modelBusy, setModelBusy] = useState(false);
  const [sileroBusy, setSileroBusy] = useState(false);
  const [whisperBusy, setWhisperBusy] = useState(false);
  const [voiceEngineMode, setVoiceEngineMode] = useState<VoiceEngineMode>(
    settings.voice_engine_mode === 'offline' ||
      settings.voice_engine_mode === 'online'
      ? settings.voice_engine_mode
      : 'auto',
  );
  const [geminiConfig, setGeminiConfig] = useState<GeminiConfigPayload>({
    configured: false,
    maskedKey: '',
    model: DEFAULT_GEMINI_MODEL_ID,
    encryptionAvailable: true,
  });
  const [geminiKeyPool, setGeminiKeyPool] = useState<GeminiApiKeyPoolEntryPayload[]>([]);
  const [newPoolKeyInput, setNewPoolKeyInput] = useState('');
  const [newPoolKeyLabel, setNewPoolKeyLabel] = useState('');
  const [localWakeGate, setLocalWakeGate] = useState(
    settings.voice_local_wake_gate !== 'false',
  );
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [geminiModel, setGeminiModel] = useState(
    settings.voice_gemini_model || DEFAULT_GEMINI_MODEL_ID,
  );
  const [isCustomGeminiModel, setIsCustomGeminiModel] = useState(
    () =>
      !isGeminiPresetModel(
        settings.voice_gemini_model || DEFAULT_GEMINI_MODEL_ID,
      ),
  );
  const [geminiBusy, setGeminiBusy] = useState(false);
  const [geminiTestStatus, setGeminiTestStatus] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [voiceDiagOpen, setVoiceDiagOpen] = useState(false);
  const [voiceCommandsOpen, setVoiceCommandsOpen] = useState(false);
  const [voiceTestPhrase, setVoiceTestPhrase] = useState(
    'Timer minus 60 minutes',
  );
  const [voiceTestOutput, setVoiceTestOutput] = useState<string | null>(null);

  // Focus Guard
  const [presenceEnabled, setPresenceEnabled] = useState(
    settings.presence_auto_pause_enabled === 'true',
  );
  const [presenceGrace, setPresenceGrace] = useState(
    settings.presence_grace_seconds ?? '45',
  );
  const [selectedCameraId, setSelectedCameraId] = useState(
    settings.presence_camera_device_id ?? '',
  );
  const [videoInputs, setVideoInputs] = useState<
    Array<{ deviceId: string; label: string }>
  >([]);
  const [presenceModelBusy, setPresenceModelBusy] = useState(false);
  const [poseDrawerOpen, setPoseDrawerOpen] = useState(false);
  const [nudgeEnabled, setNudgeEnabled] = useState(
    settings.idle_nudge_enabled !== 'false',
  );
  const [nudgeRepeatMins, setNudgeRepeatMins] = useState(
    settings.idle_nudge_repeat_minutes ?? '10',
  );
  const [nudgeSnoozedUntilMs, setNudgeSnoozedUntilMs] = useState(0);
  const [nudgeLiveStatus, setNudgeLiveStatus] =
    useState<IdleNudgeLiveStatusPayload | null>(null);
  const [nudgeStatusFetchedAtMs, setNudgeStatusFetchedAtMs] = useState(() =>
    Date.now(),
  );
  const [nudgeNowMs, setNudgeNowMs] = useState(() => Date.now());

  // Sync & Data
  const [stagingEnabled, setStagingEnabled] = useState(
    settings.staging_sync_enabled === 'true',
  );
  const [stagingUrl, setStagingUrl] = useState(
    settings.staging_webhook_url ?? '',
  );
  const [stagingPushTime, setStagingPushTime] = useState(
    settings.staging_push_time_ist || '23:55',
  );
  const [stagingSecretInput, setStagingSecretInput] = useState('');
  const [showStagingSecret, setShowStagingSecret] = useState(false);
  const [stagingHasSecret, setStagingHasSecret] = useState(false);
  const [stagingStatus, setStagingStatus] =
    useState<StagingStatusSnapshot | null>(null);
  const [stagingSpecificDate, setStagingSpecificDate] = useState(() =>
    formatDateIST(Date.now()),
  );
  const [stagingBusyAction, setStagingBusyAction] = useState<
    'save' | 'secret' | 'test' | 'today' | 'date' | null
  >(null);

  const [sheetsUrl, setSheetsUrl] = useState(
    settings.sheets_webhook_url ?? '',
  );
  const [sheetsSecret, setSheetsSecret] = useState(
    settings.sheets_webhook_secret ?? '',
  );
  const [showSecret, setShowSecret] = useState(false);
  const [sheetsAutoSync, setSheetsAutoSync] = useState(
    settings.sheets_auto_sync !== 'false',
  );
  const [sheetsBusyAction, setSheetsBusyAction] = useState<
    'test' | 'today' | 'week' | null
  >(null);
  const [legacySheetsExpanded, setLegacySheetsExpanded] = useState(() =>
    Boolean((settings.sheets_webhook_url ?? '').trim()),
  );

  const [firebaseEnabled, setFirebaseEnabled] = useState(
    settings.firebase_sync_enabled === 'true',
  );
  const [firebaseRoomId, setFirebaseRoomId] = useState(
    settings.firebase_room_id ?? '',
  );
  const [showRoomKey, setShowRoomKey] = useState(false);
  const [firebaseConfig, setFirebaseConfig] = useState(
    settings.firebase_config_json ?? '',
  );
  const [cloudBusyAction, setCloudBusyAction] = useState<
    'save' | 'test' | 'sync' | 'pull' | null
  >(null);
  const [setupPasteInput, setSetupPasteInput] = useState('');
  const [importingBundle, setImportingBundle] = useState(false);
  const [mirrorStatus, setMirrorStatus] = useState<MirrorBackupStatusPayload | null>(null);
  const [mirrorBusy, setMirrorBusy] = useState<'backup' | 'restore' | 'folder' | null>(null);
  const jsonImportRef = useRef<HTMLInputElement>(null);

  // Updates
  const [installedVersion, setInstalledVersion] = useState(() =>
    getEmbeddedAppVersion(),
  );
  const [updateState, setUpdateState] = useState<UpdateSnapshot>({
    status: 'idle',
    platform: getUpdatePlatform(),
  });

  const activeTags = useMemo(
    () => getActiveTagsFromSettings(settings.custom_tags_json),
    [settings.custom_tags_json],
  );
  const singleKeyEnabled = isSingleKeyShortcutsEnabled(settings);

  useEffect(() => {
    setWeekdayGoal(
      settings.weekday_goal_hours ?? String(DEFAULT_WEEKDAY_GOAL_HOURS),
    );
    setWeekendGoal(
      settings.weekend_goal_hours ?? String(DEFAULT_WEEKEND_GOAL_HOURS),
    );
    setWakeWord(settings.voice_wake_word ?? 'timer');
    setTtsEnabled(settings.voice_tts_enabled !== 'false');
    const resolvedTts = resolveTtsConfigFromSettings(settings);
    setTtsEngine(resolvedTts.engine);
    setTtsVoice(resolvedTts.voice);
    setTtsRate(resolvedTts.rate);
    setTtsReplyLang(resolvedTts.replyLanguage);
    setSelectedMicId(settings.voice_mic_device_id ?? '');
    if (settings.launch_at_startup !== undefined) {
      setWakeStartup(settings.launch_at_startup !== 'false');
    } else if (settings.voice_wake_on_startup !== undefined) {
      setWakeStartup(settings.voice_wake_on_startup === 'true');
    }
    setAlwaysListen(settings.voice_auto_listen !== 'false');
    setMicSensitivity(
      settings.voice_mic_sensitivity === 'high' ||
        settings.voice_mic_sensitivity === 'max'
        ? settings.voice_mic_sensitivity
        : 'normal',
    );
    setCloseToTray(settings.close_to_tray !== 'false');
    setVoiceEngineMode(
      settings.voice_engine_mode === 'offline' ||
        settings.voice_engine_mode === 'online'
        ? settings.voice_engine_mode
        : 'auto',
    );
    if (settings.voice_gemini_model) {
      setGeminiModel(settings.voice_gemini_model);
      setIsCustomGeminiModel(!isGeminiPresetModel(settings.voice_gemini_model));
    }
    setMicSensitivity(
      settings.voice_mic_sensitivity === 'high' ||
        settings.voice_mic_sensitivity === 'max'
        ? settings.voice_mic_sensitivity
        : 'normal',
    );
    setAwakeSeconds(
      settings.voice_awake_seconds === '0' ||
        settings.voice_awake_seconds === '30' ||
        settings.voice_awake_seconds === '60' ||
        settings.voice_awake_seconds === '180'
        ? settings.voice_awake_seconds
        : '60',
    );
    setLocalWakeGate(settings.voice_local_wake_gate !== 'false');
    setPresenceEnabled(settings.presence_auto_pause_enabled === 'true');
    setPresenceGrace(settings.presence_grace_seconds ?? '45');
    setSelectedCameraId(settings.presence_camera_device_id ?? '');
    if (settings.idle_nudge_enabled !== undefined) {
      setNudgeEnabled(settings.idle_nudge_enabled !== 'false');
    }
    if (settings.idle_nudge_repeat_minutes !== undefined) {
      setNudgeRepeatMins(settings.idle_nudge_repeat_minutes);
    }
    setSheetsUrl(settings.sheets_webhook_url ?? '');
    setSheetsSecret(settings.sheets_webhook_secret ?? '');
    setSheetsAutoSync(settings.sheets_auto_sync !== 'false');
    if ((settings.sheets_webhook_url ?? '').trim()) {
      setLegacySheetsExpanded(true);
    }
    setStagingEnabled(settings.staging_sync_enabled === 'true');
    setStagingUrl(settings.staging_webhook_url ?? '');
    setStagingPushTime(settings.staging_push_time_ist || '23:55');
    setFirebaseEnabled(settings.firebase_sync_enabled === 'true');
    setFirebaseRoomId(settings.firebase_room_id ?? '');
    setFirebaseConfig(settings.firebase_config_json ?? '');
  }, [settings]);

  useEffect(() => {
    let active = true;
    void getAppVersion().then((v) => {
      if (active) setInstalledVersion(v);
    });
    const unsubscribe = subscribeUpdateEvents((snapshot) => {
      if (active) setUpdateState(snapshot);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    return () => {
      micTestCleanupRef.current?.();
      micTestCleanupRef.current = null;
    };
  }, []);

  const isElectron =
    typeof window !== 'undefined' && typeof window.electronAPI !== 'undefined';
  const hasDesktopVosk =
    typeof window !== 'undefined' &&
    typeof window.electronAPI?.voicePrepareModel === 'function';
  const hasDesktopHybrid =
    typeof window !== 'undefined' &&
    typeof window.electronAPI?.voicePrepareHybridRuntime === 'function';
  const hasDesktopAutomation =
    typeof window !== 'undefined' &&
    typeof window.electronAPI?.presencePrepareModel === 'function';

  useEffect(() => {
    let active = true;

    const loadMediaDevices = async () => {
      if (
        typeof navigator === 'undefined' ||
        !navigator.mediaDevices?.enumerateDevices
      ) {
        return;
      }
      try {
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (!active) return;
        setAudioInputs(
          devices
            .filter((d) => d.kind === 'audioinput' && d.deviceId)
            .map((d, idx) => ({
              deviceId: d.deviceId,
              label: d.label?.trim() || `Microphone ${idx + 1}`,
            })),
        );
        setVideoInputs(
          devices
            .filter((d) => d.kind === 'videoinput' && d.deviceId)
            .map((d, idx) => ({
              deviceId: d.deviceId,
              label: d.label?.trim() || `Camera ${idx + 1}`,
            })),
        );
      } catch {
        // Ignore device enumeration errors
      }
    };

    void loadMediaDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', loadMediaDevices);

    if (hasDesktopVosk) {
      void refreshVoiceModelStatus();
      if (hasDesktopHybrid) {
        void refreshHybridVoiceState();
        void window.electronAPI
          ?.voiceGetApiKeyPool?.()
          .then((pool) => {
            if (active && Array.isArray(pool)) {
              setGeminiKeyPool(pool);
            }
          })
          .catch(() => {});
        void window.electronAPI
          ?.voiceGetGeminiConfig?.()
          .then((cfg) => {
            if (active && cfg) {
              setGeminiConfig(cfg);
              if (cfg.model) {
                setGeminiModel(cfg.model);
                setIsCustomGeminiModel(!isGeminiPresetModel(cfg.model));
              }
            }
          })
          .catch(() => {});
      }
      const readLoginItem =
        window.electronAPI?.appGetLoginItem ??
        window.electronAPI?.appGetWakeStartup;
      void readLoginItem?.()
        .then((res) => {
          if (active && typeof res?.enabled === 'boolean') {
            setWakeStartup(res.enabled);
          }
        })
        .catch(() => {});
    }

    if (hasDesktopAutomation) {
      void refreshPresenceModelStatus();
    }

    let unsubStaging: (() => void) | undefined;
    if (window.electronAPI?.stagingGetStatus) {
      void window.electronAPI
        .stagingGetStatus()
        .then((snap) => {
          if (!active || !snap) return;
          setStagingStatus(snap);
          setStagingHasSecret(Boolean(snap.hasSecret));
        })
        .catch(() => {});
      if (window.electronAPI.onStagingStatusUpdated) {
        unsubStaging = window.electronAPI.onStagingStatusUpdated((ev) => {
          if (!active || !ev?.status) return;
          setStagingStatus(ev.status);
          setStagingHasSecret(Boolean(ev.status.hasSecret));
        });
      }
    }

    let unsubMirror: (() => void) | undefined;
    if (window.electronAPI?.dbGetMirrorBackupStatus) {
      void window.electronAPI
        .dbGetMirrorBackupStatus()
        .then((snap) => {
          if (active && snap) setMirrorStatus(snap);
        })
        .catch(() => {});
      if (window.electronAPI.onMirrorBackupStatusUpdated) {
        unsubMirror = window.electronAPI.onMirrorBackupStatusUpdated((snap) => {
          if (active && snap) setMirrorStatus(snap);
        });
      }
    }

    return () => {
      active = false;
      unsubStaging?.();
      unsubMirror?.();
      navigator.mediaDevices?.removeEventListener?.(
        'devicechange',
        loadMediaDevices,
      );
    };
  }, [
    hasDesktopVosk,
    hasDesktopHybrid,
    hasDesktopAutomation,
    refreshVoiceModelStatus,
    refreshHybridVoiceState,
    refreshPresenceModelStatus,
  ]);

  // Smooth 1s Idle Blink Nudge countdown ONLY while Focus Guard tab is mounted
  useEffect(() => {
    if (!hasDesktopAutomation || activeTab !== 'guard') return;
    let active = true;
    const pollNudgeStatus = () => {
      if (window.electronAPI?.appGetIdleNudgeStatus) {
        void window.electronAPI
          .appGetIdleNudgeStatus()
          .then((res) => {
            if (!active || !res) return;
            const now = Date.now();
            setNudgeLiveStatus(res);
            setNudgeStatusFetchedAtMs(now);
            setNudgeNowMs(now);
            setNudgeEnabled(res.enabled);
            setNudgeRepeatMins(String(res.repeatMinutes));
            setNudgeSnoozedUntilMs(res.snoozedUntilMs || 0);
          })
          .catch(() => {});
      }
    };
    pollNudgeStatus();
    const pollTimer = window.setInterval(pollNudgeStatus, 2000);
    const tickTimer = window.setInterval(() => {
      setNudgeNowMs(Date.now());
    }, 1000);
    return () => {
      active = false;
      window.clearInterval(pollTimer);
      window.clearInterval(tickTimer);
    };
  }, [hasDesktopAutomation, activeTab]);

  // Handlers
  const saveTargets = async (e: React.FormEvent) => {
    e.preventDefault();
    const wd = Math.min(
      24,
      Math.max(0.5, Number(weekdayGoal) || DEFAULT_WEEKDAY_GOAL_HOURS),
    );
    const we = Math.min(
      24,
      Math.max(0.5, Number(weekendGoal) || DEFAULT_WEEKEND_GOAL_HOURS),
    );
    await setSetting('weekday_goal_hours', String(wd));
    await setSetting('weekend_goal_hours', String(we));
    showToast('Daily goals saved', 'success');
  };

  const handleToggleCloseToTray = async (checked: boolean) => {
    setCloseToTray(checked);
    await setSetting('close_to_tray', String(checked));
    await window.electronAPI?.appSetCloseToTray?.(checked);
    showToast(
      checked
        ? 'Closing window hides to System Tray'
        : 'Closing window confirms & quits',
      'success',
    );
  };

  const handleToggleWakeStartup = async (checked: boolean) => {
    setWakeStartup(checked);
    try {
      await setSetting('launch_at_startup', String(checked));
      await setSetting('voice_wake_on_startup', String(checked));
      const setLogin =
        window.electronAPI?.appSetLoginItem ??
        window.electronAPI?.appSetWakeStartup;
      const res = await setLogin?.(checked);
      if (res && !res.ok) {
        showToast(res.error || 'Could not update Windows startup', 'error');
        return;
      }
      showToast(
        checked
          ? 'Windows startup enabled (tray standby)'
          : 'Windows startup disabled',
        'success',
      );
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Could not update Windows startup',
        'error',
      );
    }
  };

  const handleAddTagSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const label = newTagLabel.trim();
    const code = (newTagCode.trim() || label).slice(0, 14);
    if (!code || !label) return;
    try {
      await addCustomTag({
        code,
        label,
        colorToken: 'subject-general',
        custom: true,
      });
      setNewTagCode('');
      setNewTagLabel('');
      showToast(`Added subject "${label}"`, 'success');
    } catch (err) {
      showToast(
        err instanceof Error ? err.message : 'Failed to save subject',
        'error',
      );
    }
  };

  const handleToggleMicTest = async () => {
    if (micTesting) {
      micTestCleanupRef.current?.();
      micTestCleanupRef.current = null;
      setMicTesting(false);
      setMicTestLevel(0);
      return;
    }

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      showToast('Microphone API unavailable', 'error');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMicId
          ? {
              deviceId: { exact: selectedMicId },
              autoGainControl: true,
              noiseSuppression: true,
              echoCancellation: true,
            }
          : {
              autoGainControl: true,
              noiseSuppression: true,
              echoCancellation: true,
            },
      });
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext: typeof AudioContext })
          .webkitAudioContext;
      const ctx = new AudioCtx();
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      const buffer = new Float32Array(analyser.fftSize);
      setMicTesting(true);

      const timer = window.setInterval(() => {
        analyser.getFloatTimeDomainData(buffer);
        let sq = 0;
        for (let i = 0; i < buffer.length; i++) {
          sq += buffer[i] * buffer[i];
        }
        const rms = Math.sqrt(sq / buffer.length);
        const dB = rms > 0 ? 20 * Math.log10(Math.max(rms, 1e-6)) : -120;
        const pct =
          dB <= -42
            ? 0
            : Math.min(100, Math.max(0, Math.round(((dB + 42) / 36) * 100)));
        setMicTestLevel(pct);
      }, 90);

      const autoStop = window.setTimeout(() => {
        micTestCleanupRef.current?.();
        micTestCleanupRef.current = null;
        setMicTesting(false);
        setMicTestLevel(0);
      }, 8000);

      micTestCleanupRef.current = () => {
        window.clearInterval(timer);
        window.clearTimeout(autoStop);
        source.disconnect();
        void ctx.close().catch(() => {});
        stream.getTracks().forEach((t) => t.stop());
      };
    } catch (err: any) {
      showToast(err?.message || 'Could not access microphone', 'error');
    }
  };

  const saveVoiceConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanWake = wakeWord.trim() || 'timer';
    await setSetting('voice_wake_word', cleanWake);
    await setSetting('voice_tts_enabled', String(ttsEnabled));
    await setSetting('tts_engine', ttsEngine);
    await setSetting('tts_voice', ttsVoice);
    await setSetting('tts_rate', String(ttsRate));
    await setSetting('tts_reply_language', ttsReplyLang);
    await setSetting('voice_mic_device_id', selectedMicId);
    await setSetting('voice_mic_sensitivity', micSensitivity);
    await setSetting('voice_awake_seconds', awakeSeconds);
    if (!hasDesktopHybrid && voiceStatus === 'listening') {
      await startVoiceListening();
    }
    showToast('Voice settings saved', 'success');
  };

  const handleToggleAlwaysListen = async (checked: boolean) => {
    setAlwaysListen(checked);
    await setSetting('voice_auto_listen', String(checked));
    if (checked && voiceStatus === 'off') {
      const hasReadyHybrid =
        hybridVoiceState.geminiConfigured ||
        hybridVoiceState.whisperReady ||
        hybridVoiceState.voskReady;
      if (hasDesktopVosk && !hasReadyHybrid && !voiceModelStatus?.ready) {
        return;
      }
      if (isAndroidNative()) {
        const granted = await hasAndroidMicPermission();
        if (!granted) return;
      }
      await startVoiceListening();
    }
  };

  const handleAddPoolKey = async () => {
    const api = window.electronAPI;
    const rawKey = newPoolKeyInput.trim();
    if (!api?.voiceAddApiKey || geminiBusy || !rawKey) return;
    setGeminiBusy(true);
    setGeminiTestStatus(null);
    try {
      const res = await api.voiceAddApiKey({
        apiKey: rawKey,
        ...(newPoolKeyLabel.trim() ? { label: newPoolKeyLabel.trim() } : {}),
      });
      if (Array.isArray(res.pool)) setGeminiKeyPool(res.pool);
      if (res.config) setGeminiConfig(res.config);
      if (res.ok) {
        setNewPoolKeyInput('');
        setNewPoolKeyLabel('');
        await refreshHybridVoiceState();
        const latestVoiceStatus = useStudyStore.getState().voiceStatus;
        if (alwaysListen && latestVoiceStatus === 'error') {
          void startVoiceListening();
        }
        showToast('API key added to pool', 'success');
      } else {
        showToast(res.error || 'Could not add API key', 'error');
      }
    } finally {
      setGeminiBusy(false);
    }
  };

  const handleRemovePoolKey = async (id: string) => {
    const api = window.electronAPI;
    if (!api?.voiceRemoveApiKey || geminiBusy) return;
    setGeminiBusy(true);
    try {
      const res = await api.voiceRemoveApiKey({ id });
      if (Array.isArray(res.pool)) setGeminiKeyPool(res.pool);
      if (res.config) setGeminiConfig(res.config);
      await refreshHybridVoiceState();
      showToast('Removed API key', 'info');
    } finally {
      setGeminiBusy(false);
    }
  };

  const handleSaveGeminiModel = async () => {
    const api = window.electronAPI;
    if (!api?.voiceSetGeminiConfig || geminiBusy) return;
    const cleaned =
      geminiModel.trim().replace(/^models\//i, '').trim() ||
      DEFAULT_GEMINI_MODEL_ID;
    setGeminiBusy(true);
    try {
      const nextCfg = await api.voiceSetGeminiConfig({ model: cleaned });
      setGeminiConfig(nextCfg);
      setGeminiModel(nextCfg.model);
      setIsCustomGeminiModel(!isGeminiPresetModel(nextCfg.model));
      await setSetting('voice_gemini_model', nextCfg.model);
      await refreshHybridVoiceState();
      showToast(`Gemini model saved (${nextCfg.model})`, 'success');
    } finally {
      setGeminiBusy(false);
    }
  };

  const handleTestGeminiConnection = async () => {
    const api = window.electronAPI;
    if (!api?.voiceTestGeminiKey || geminiBusy) return;
    setGeminiBusy(true);
    setGeminiTestStatus(null);
    try {
      const res = await api.voiceTestGeminiKey({
        ...(geminiKeyInput.trim() ? { apiKey: geminiKeyInput.trim() } : {}),
        model: geminiModel,
      });
      if (res.ok) {
        const msg = `Connected (${res.model}) in ${res.latencyMs ?? 0}ms`;
        setGeminiTestStatus({ ok: true, text: msg });
        showToast(msg, 'success');
      } else {
        const msg = `${res.errorCode || 'ERROR'}: ${res.error || 'Failed'}`;
        setGeminiTestStatus({ ok: false, text: msg });
        showToast(msg, 'error');
      }
      const nextPool = await api.voiceGetApiKeyPool?.();
      if (Array.isArray(nextPool)) setGeminiKeyPool(nextPool);
    } finally {
      setGeminiBusy(false);
    }
  };

  const handleToggleLocalWakeGate = async (checked: boolean) => {
    setLocalWakeGate(checked);
    await setSetting('voice_local_wake_gate', String(checked));
    getHybridVoiceController().setLocalWakeGateEnabled(checked);
    await refreshHybridVoiceState();
  };

  const handleModelAction = async (redownload: boolean) => {
    if (modelBusy) return;
    setModelBusy(true);
    try {
      if (redownload) await deleteVoiceModel();
      const res = await prepareVoiceModel();
      await refreshHybridVoiceState();
      showToast(
        res.ok
          ? 'Offline en-IN speech model ready'
          : res.error || 'Download failed',
        res.ok ? 'success' : 'error',
      );
    } finally {
      setModelBusy(false);
    }
  };

  const handlePrepareSilero = async (redownload: boolean) => {
    const api = window.electronAPI;
    if (!api?.voicePrepareSilero || sileroBusy) return;
    setSileroBusy(true);
    try {
      if (redownload) await api.voiceDeleteSilero?.();
      const res = await api.voicePrepareSilero();
      await refreshHybridVoiceState();
      showToast(
        res.ok ? 'Silero VAD v5 ready' : res.error || 'Download failed',
        res.ok ? 'success' : 'error',
      );
    } finally {
      setSileroBusy(false);
    }
  };

  const handlePrepareWhisper = async (redownload: boolean) => {
    const api = window.electronAPI;
    if (!api?.voicePrepareWhisper || whisperBusy) return;
    setWhisperBusy(true);
    const unsub = api.onVoiceModelProgress?.((progress) => {
      useStudyStore.setState({ voiceModelProgress: progress });
    });
    try {
      if (redownload) await api.voiceDeleteWhisper?.();
      const res = await api.voicePrepareWhisper();
      useStudyStore.setState({ voiceModelProgress: null });
      await refreshHybridVoiceState();
      showToast(
        res.ok
          ? 'Offline Whisper backup ready'
          : res.error || 'Download failed',
        res.ok ? 'success' : 'error',
      );
    } finally {
      unsub?.();
      setWhisperBusy(false);
    }
  };

  const handleTogglePresenceEnabled = async (checked: boolean) => {
    setPresenceEnabled(checked);
    await setSetting('presence_auto_pause_enabled', String(checked));
    if (checked && !presenceModelStatus?.ready) {
      setPresenceModelBusy(true);
      try {
        const res = await preparePresenceModel();
        showToast(
          res.ok
            ? 'Camera Guard enabled'
            : res.error || 'Could not prepare pose model',
          res.ok ? 'success' : 'error',
        );
      } finally {
        setPresenceModelBusy(false);
      }
    } else {
      showToast(
        checked ? 'Camera auto-pause enabled' : 'Camera auto-pause disabled',
        'success',
      );
    }
  };

  const handleToggleIdleNudge = async (checked: boolean) => {
    setNudgeEnabled(checked);
    await setSetting('idle_nudge_enabled', String(checked));
    await window.electronAPI?.appSetIdleNudgeConfig?.({ enabled: checked });
    const status = await window.electronAPI?.appGetIdleNudgeStatus?.().catch(() => null);
    if (status) {
      setNudgeLiveStatus(status);
      setNudgeSnoozedUntilMs(status.snoozedUntilMs || 0);
    }
    showToast(
      checked ? 'Idle blink nudge enabled' : 'Idle blink nudge paused',
      'success',
    );
  };

  const persistStagingSettings = async (enabledOverride?: boolean) => {
    const cleanUrl = stagingUrl.trim();
    const cleanTime = /^\d{2}:\d{2}$/.test(stagingPushTime.trim())
      ? stagingPushTime.trim()
      : '23:55';
    await setSetting('staging_webhook_url', cleanUrl);
    await setSetting('staging_push_time_ist', cleanTime);
    await setSetting(
      'staging_sync_enabled',
      String(enabledOverride ?? stagingEnabled),
    );
    const snap = await window.electronAPI?.stagingGetStatus?.().catch(() => null);
    if (snap) {
      setStagingStatus(snap);
      setStagingHasSecret(Boolean(snap.hasSecret));
    }
  };

  const handleSaveStagingConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanUrl = stagingUrl.trim();
    if (
      cleanUrl &&
      (!cleanUrl.startsWith('https://script.google.com/macros/s/') ||
        !cleanUrl.endsWith('/exec'))
    ) {
      showToast(
        'Webhook URL must start with https://script.google.com/macros/s/ and end with /exec',
        'error',
      );
      return;
    }
    setStagingBusyAction('save');
    try {
      await persistStagingSettings();
      showToast('Staging webhook & schedule saved', 'success');
    } finally {
      setStagingBusyAction(null);
    }
  };

  const handleSaveStagingSecret = async () => {
    const cleanSecret = stagingSecretInput.trim();
    if (!cleanSecret || !window.electronAPI?.stagingSaveSecret) return;
    setStagingBusyAction('secret');
    try {
      const res = await window.electronAPI.stagingSaveSecret(cleanSecret);
      setStagingHasSecret(Boolean(res?.hasSecret));
      setStagingSecretInput('');
      const snap = await window.electronAPI?.stagingGetStatus?.().catch(() => null);
      if (snap) {
        setStagingStatus(snap);
        setStagingHasSecret(Boolean(snap.hasSecret));
      }
      showToast('Staging secret saved', 'success');
    } finally {
      setStagingBusyAction(null);
    }
  };

  const handleClearStagingSecret = async () => {
    if (!window.electronAPI?.stagingSaveSecret) return;
    setStagingBusyAction('secret');
    try {
      const res = await window.electronAPI.stagingSaveSecret('');
      setStagingHasSecret(Boolean(res?.hasSecret));
      setStagingSecretInput('');
      const snap = await window.electronAPI?.stagingGetStatus?.().catch(() => null);
      if (snap) {
        setStagingStatus(snap);
        setStagingHasSecret(Boolean(snap.hasSecret));
      }
      showToast('Staging secret cleared', 'info');
    } finally {
      setStagingBusyAction(null);
    }
  };

  const handleTestStaging = async () => {
    if (!window.electronAPI?.stagingTestConnection) return;
    setStagingBusyAction('test');
    try {
      await persistStagingSettings();
      const res = await window.electronAPI.stagingTestConnection();
      const snap = await window.electronAPI?.stagingGetStatus?.().catch(() => null);
      if (snap) {
        setStagingStatus(snap);
        setStagingHasSecret(Boolean(snap.hasSecret));
      }
      const errMsg =
        !res?.ok && res?.error === 'UNAUTHORIZED' && !stagingHasSecret
          ? 'UNAUTHORIZED — paste & save your shared secret below first.'
          : res?.error || 'Webhook test failed';
      showToast(
        res?.ok && res.pong
          ? 'GATE CSE Auto-Log webhook connected'
          : errMsg,
        res?.ok && res.pong ? 'success' : 'error',
      );
    } finally {
      setStagingBusyAction(null);
    }
  };

  const handlePushStagingDate = async (dateIst?: string) => {
    if (!window.electronAPI?.stagingPushDate) return;
    const target = dateIst || formatDateIST(Date.now());
    setStagingBusyAction(dateIst ? 'date' : 'today');
    try {
      await persistStagingSettings();
      const res = await window.electronAPI.stagingPushDate(target);
      const snap = await window.electronAPI?.stagingGetStatus?.().catch(() => null);
      if (snap) setStagingStatus(snap);
      if (res?.ok) {
        const count = res.sessionsPushed ?? 0;
        showToast(
          `Pushed ${count} saved session${count === 1 ? '' : 's'} for ${res.date || target}`,
          'success',
        );
      } else {
        showToast(res?.error || 'Staging push failed', 'error');
      }
    } finally {
      setStagingBusyAction(null);
    }
  };

  const persistFirebaseInputs = async (enabledOverride?: boolean) => {
    const enabled = enabledOverride ?? firebaseEnabled;
    await setSetting('firebase_sync_enabled', String(enabled));
    await setSetting('firebase_room_id', firebaseRoomId.trim());
    await setSetting('firebase_config_json', firebaseConfig.trim());
  };

  const handleSaveFirebaseConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (firebaseConfig.trim() && !parseFirebaseConfig(firebaseConfig)) {
      showToast(
        'Invalid Firebase config — requires apiKey, projectId, and appId',
        'error',
      );
      return;
    }
    setCloudBusyAction('save');
    try {
      await persistFirebaseInputs();
      if (firebaseEnabled) {
        await connectCloudSync();
        showToast('Cloud sync saved & connected', 'success');
      } else {
        await disconnectCloudSync();
        showToast('Cloud sync configuration saved', 'success');
      }
    } finally {
      setCloudBusyAction(null);
    }
  };

  const persistLegacySheetsInputs = async () => {
    await setSetting('sheets_webhook_url', sheetsUrl.trim());
    await setSetting('sheets_webhook_secret', sheetsSecret);
    await setSetting('sheets_auto_sync', String(sheetsAutoSync));
  };

  const handleCopySetupBundle = async () => {
    const code = exportSetupBundle({
      ...settings,
      sheets_webhook_url: sheetsUrl.trim(),
      sheets_webhook_secret: sheetsSecret,
      sheets_auto_sync: String(sheetsAutoSync),
      firebase_config_json: firebaseConfig.trim(),
      firebase_room_id: firebaseRoomId.trim(),
      firebase_sync_enabled: String(firebaseEnabled),
      weekday_goal_hours: String(weekdayGoal),
      weekend_goal_hours: String(weekendGoal),
      voice_wake_word: wakeWord.trim() || 'timer',
      voice_tts_enabled: String(ttsEnabled),
    });
    try {
      await navigator.clipboard.writeText(code);
      showToast('Setup code copied to clipboard', 'success');
    } catch {
      setSetupPasteInput(code);
      showToast('Copy code from the field below', 'info');
    }
  };

  const handleImportSetupBundle = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseSetupBundle(setupPasteInput);
    if (!parsed) {
      showToast('Invalid setup code', 'error');
      return;
    }
    const entries = Object.entries(parsed);
    if (entries.length === 0) return;

    setImportingBundle(true);
    try {
      for (const [k, v] of entries) {
        await setSetting(k, v);
      }
      if (parsed.firebase_sync_enabled === 'true') {
        await connectCloudSync();
      } else if (parsed.firebase_sync_enabled === 'false') {
        await disconnectCloudSync();
      }
      setSetupPasteInput('');
      showToast(`Imported ${entries.length} settings`, 'success');
    } finally {
      setImportingBundle(false);
    }
  };

  const handleExportJson = () => {
    const dateKey = getLocalDateKey();
    const active = sessions.filter((s) => !s.deletedAt);
    downloadBlobFile(
      `lapwork-sessions-${dateKey}.json`,
      JSON.stringify(
        { version: 2, exportedAt: new Date().toISOString(), sessions: active, chapters },
        null,
        2,
      ),
      'application/json;charset=utf-8',
    );
    showToast(`Exported ${active.length} sessions`, 'success');
  };

  const handleExportCsv = () => {
    const dateKey = getLocalDateKey();
    const active = sessions.filter((s) => !s.deletedAt);
    downloadBlobFile(
      `lapwork-sessions-${dateKey}.csv`,
      buildSessionsCsv(active),
      'text/csv;charset=utf-8',
    );
    showToast(`Exported ${active.length} sessions to CSV`, 'success');
  };

  const handleImportJsonFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const list = Array.isArray(parsed)
        ? parsed
        : Array.isArray(parsed?.sessions)
          ? parsed.sessions
          : null;
      if (!list) {
        showToast('Expected a JSON array of Lapwork sessions', 'error');
        return;
      }
      const imported = await importSessions(list);
      const chapCount = Array.isArray(parsed?.chapters)
        ? await importChapters(parsed.chapters)
        : 0;
      showToast(
        chapCount > 0
          ? `Imported ${imported} sessions & ${chapCount} chapters`
          : `Imported ${imported} sessions`,
        'success',
      );
    } catch {
      showToast('Could not parse JSON backup file', 'error');
    }
  };

  const totalStudyMs = sessions.reduce(
    (sum, s) => sum + (s.deletedAt ? 0 : Math.max(0, s.totalMs)),
    0,
  );
  const activeSessionCount = sessions.filter((s) => !s.deletedAt).length;

  return (
    <div className="page-wrap settings">
      <div className="page-header-row">
        <h1 className="page-heading">Settings</h1>
      </div>

      <div className="settings-shell">
        {/* Left Navigation Column */}
        <nav className="settings-nav" aria-label="Settings categories">
          {SETTINGS_TABS.map((tab) => (
            <button
              key={tab.id}
              type="button"
              className={`settings-nav-item ${activeTab === tab.id ? 'active' : ''}`}
              onClick={() => selectTab(tab.id)}
            >
              <span>{tab.label}</span>
            </button>
          ))}
        </nav>

        {/* Right Rule-Divided Form Area */}
        <div className="settings-content">
          {/* ── 1. GENERAL ─────────────────────────────────────────────── */}
          {activeTab === 'general' && (
            <>
              <h2 className="settings-group-heading">Appearance &amp; Goals</h2>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Theme</span>
                  <span className="settings-row-help">
                    Warm paper by day or dark olive ink at night.
                  </span>
                </div>
                <div className="settings-row-control settings-text-tab-row">
                  <button
                    type="button"
                    className="chart-range-btn"
                    onClick={() => {
                      const prefersLight =
                        window.matchMedia?.('(prefers-color-scheme: light)')
                          .matches ?? true;
                      setTheme(prefersLight ? 'light' : 'dark');
                    }}
                  >
                    System
                  </button>
                  <button
                    type="button"
                    className={`chart-range-btn ${theme === 'light' ? 'active' : ''}`}
                    onClick={() => setTheme('light')}
                  >
                    Paper
                  </button>
                  <button
                    type="button"
                    className={`chart-range-btn ${theme === 'dark' ? 'active' : ''}`}
                    onClick={() => setTheme('dark')}
                  >
                    Ink
                  </button>
                </div>
              </div>

              <form onSubmit={saveTargets}>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">Daily focus goals</span>
                    <span className="settings-row-help">
                      Target hours used on Day Rule, charts, and goal streaks.
                    </span>
                  </div>
                  <div className="settings-row-control">
                    <label style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-2)' }}>
                      Weekday
                      <input
                        type="number"
                        min={0.5}
                        max={24}
                        step={0.5}
                        className="field-input num"
                        style={{ width: 72, marginLeft: 6 }}
                        value={weekdayGoal}
                        onChange={(e) => setWeekdayGoal(e.target.value)}
                      />
                    </label>
                    <label style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-2)' }}>
                      Weekend
                      <input
                        type="number"
                        min={0.5}
                        max={24}
                        step={0.5}
                        className="field-input num"
                        style={{ width: 72, marginLeft: 6 }}
                        value={weekendGoal}
                        onChange={(e) => setWeekendGoal(e.target.value)}
                      />
                    </label>
                    <button type="submit" className="btn-outline-sm">
                      Save
                    </button>
                  </div>
                </div>
              </form>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Single-key shortcuts</span>
                  <span className="settings-row-help">
                    Space (Start/Pause), Z (Zen), T (Today drawer), + / - (Shift 5 min).
                  </span>
                </div>
                <label className="ink-switch">
                  <input
                    type="checkbox"
                    checked={singleKeyEnabled}
                    onChange={(e) =>
                      void setSetting(
                        'single_key_shortcuts',
                        String(e.target.checked),
                      )
                    }
                  />
                  <span className="ink-switch-track">
                    <span className="ink-switch-thumb" />
                  </span>
                </label>
              </div>

              <div>
                <button
                  type="button"
                  className="disclosure-btn"
                  aria-expanded={shortcutsOpen}
                  onClick={() => setShortcutsOpen((p) => !p)}
                >
                  <IconChevronDown size={14} />
                  <span>All shortcuts</span>
                </button>
                {shortcutsOpen && (
                  <div style={{ paddingBottom: 'var(--s-4)', fontSize: 'var(--t-meta)', color: 'var(--ink-2)', display: 'grid', gridTemplateColumns: '1fr auto', gap: 'var(--s-2) var(--s-6)' }}>
                    <span>Start / Pause / Resume</span><kbd className="mono-code">Space</kbd>
                    <span>Zen focus view</span><kbd className="mono-code">Z</kbd>
                    <span>Today drawer (narrow screens)</span><kbd className="mono-code">T</kbd>
                    <span>Add / Subtract 5 min</span><kbd className="mono-code">+ / -</kbd>
                    <span>Save active session</span><kbd className="mono-code">Ctrl+S</kbd>
                    <span>Restore latest undo item</span><kbd className="mono-code">Ctrl+Z</kbd>
                    <span>Mini floating window</span><kbd className="mono-code">Ctrl+M</kbd>
                    <span>Switch sections</span><kbd className="mono-code">Ctrl+1..4</kbd>
                    <span>Toggle hands-free mic</span><kbd className="mono-code">Ctrl+Shift+V</kbd>
                    <span>Send window behind other apps</span><kbd className="mono-code">Alt+B</kbd>
                  </div>
                )}
              </div>

              {isElectron && (
                <>
                  <h2 className="settings-group-heading">Desktop window</h2>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">
                        Close button keeps running in tray
                      </span>
                      <span className="settings-row-help">
                        Keep active timers and voice wake listening alive when closed.
                      </span>
                    </div>
                    <label className="ink-switch">
                      <input
                        type="checkbox"
                        checked={closeToTray}
                        onChange={(e) =>
                          void handleToggleCloseToTray(e.target.checked)
                        }
                      />
                      <span className="ink-switch-track">
                        <span className="ink-switch-thumb" />
                      </span>
                    </label>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">
                        Launch at Windows startup
                      </span>
                      <span className="settings-row-help">
                        Starts quietly in tray standby so voice wake works after reboot.
                      </span>
                    </div>
                    <label className="ink-switch">
                      <input
                        type="checkbox"
                        checked={wakeStartup}
                        onChange={(e) =>
                          void handleToggleWakeStartup(e.target.checked)
                        }
                      />
                      <span className="ink-switch-track">
                        <span className="ink-switch-thumb" />
                      </span>
                    </label>
                  </div>
                </>
              )}

              <h2 className="settings-group-heading">Subjects &amp; tags</h2>

              <div className="settings-row stacked">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--s-4)' }}>
                  <div>
                    <span className="settings-row-label">
                      Active tags ({activeTags.length})
                    </span>
                    <span className="settings-row-help">
                      Organize sessions across presets or create custom subjects.
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn-outline-sm"
                    onClick={() => setTagsOpen((p) => !p)}
                  >
                    {tagsOpen ? 'Hide tags' : 'Manage tags'}
                  </button>
                </div>

                {tagsOpen && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-3)' }}>
                    <div className="settings-inline-actions">
                      <span style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-3)' }}>
                        Load preset:
                      </span>
                      {(
                        [
                          ['all', 'All'],
                          ['focus', 'Focus'],
                          ['gate', 'GATE CSE'],
                        ] as Array<[TagPresetPack, string]>
                      ).map(([pack, label]) => (
                        <button
                          key={pack}
                          type="button"
                          className="btn-outline-sm"
                          onClick={() => {
                            void applyTagPreset(pack)
                              .then(() =>
                                showToast(`Applied ${label} tags`, 'success'),
                              )
                              .catch((err) =>
                                showToast(
                                  err instanceof Error
                                    ? err.message
                                    : 'Failed to apply tag preset',
                                  'error',
                                ),
                              );
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>

                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      {activeTags.map((tag) => {
                        const isEditing = editingTagCode === tag.code;
                        return (
                          <div
                            key={tag.code}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 'var(--s-3)',
                              padding: 'var(--s-2) 0',
                              borderTop: '1px solid var(--line)',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)', minWidth: 0, flex: 1 }}>
                              <span className="mono-code" style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-3)', minWidth: 56 }}>
                                {tag.code}
                              </span>
                              {isEditing ? (
                                <input
                                  type="text"
                                  className="field-input"
                                  style={{ maxWidth: 260 }}
                                  autoFocus
                                  value={editingTagLabel}
                                  onChange={(e) => setEditingTagLabel(e.target.value)}
                                  onBlur={() => {
                                    const next = editingTagLabel.trim();
                                    setEditingTagCode(null);
                                    if (next && next !== tag.label) {
                                      void renameTag(tag.code, next)
                                        .then(() =>
                                          showToast(
                                            `Renamed "${tag.code}" to "${next}"`,
                                            'success',
                                          ),
                                        )
                                        .catch((err) =>
                                          showToast(
                                            err instanceof Error
                                              ? err.message
                                              : 'Failed to rename subject',
                                            'error',
                                          ),
                                        );
                                    }
                                  }}
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') {
                                      e.currentTarget.blur();
                                    } else if (e.key === 'Escape') {
                                      setEditingTagCode(null);
                                    }
                                  }}
                                />
                              ) : (
                                <span>{tag.label}</span>
                              )}
                            </div>
                            <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
                              <button
                                type="button"
                                className="btn-quiet btn-quiet-sm"
                                onClick={() => {
                                  setEditingTagCode(tag.code);
                                  setEditingTagLabel(tag.label);
                                }}
                              >
                                Rename
                              </button>
                              {tag.code.toLowerCase() !== 'general' && (
                                <button
                                  type="button"
                                  className="btn-quiet btn-quiet-sm btn-danger-text"
                                  onClick={() => {
                                    if (editingTagCode === tag.code) {
                                      setEditingTagCode(null);
                                    }
                                    void removeCustomTag(tag.code)
                                      .then(() =>
                                        showToast(
                                          `Removed "${tag.label}"`,
                                          'success',
                                        ),
                                      )
                                      .catch((err) =>
                                        showToast(
                                          err instanceof Error
                                            ? err.message
                                            : 'Failed to remove subject',
                                          'error',
                                        ),
                                      );
                                  }}
                                >
                                  Remove
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <form
                      onSubmit={handleAddTagSubmit}
                      className="settings-inline-actions"
                    >
                      <input
                        type="text"
                        className="field-input"
                        style={{ width: 96 }}
                        placeholder="Code"
                        value={newTagCode}
                        onChange={(e) => setNewTagCode(e.target.value)}
                      />
                      <input
                        type="text"
                        className="field-input"
                        style={{ flex: 1, minWidth: 160 }}
                        placeholder="Subject label..."
                        value={newTagLabel}
                        onChange={(e) => setNewTagLabel(e.target.value)}
                      />
                      <button
                        type="submit"
                        className="btn-outline-sm"
                        disabled={!newTagLabel.trim()}
                      >
                        <IconPlus size={14} /> Add tag
                      </button>
                    </form>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ── 2. VOICE ───────────────────────────────────────────────── */}
          {activeTab === 'voice' && (
            <>
              <h2 className="settings-group-heading">Hands-Free Listening</h2>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Voice control</span>
                  <span className="settings-row-help">
                    {voiceStatus === 'listening'
                      ? 'Listening live in Standby / Awake.'
                      : voiceStatus === 'error'
                        ? voiceError || 'Microphone stopped.'
                        : 'Say your wake word followed by a command.'}
                  </span>
                  {hasDesktopHybrid && (
                    <span
                      className="settings-row-help"
                      style={{
                        color: 'var(--ink-3)',
                        fontSize: 'var(--t-meta)',
                        marginTop: 2,
                      }}
                    >
                      {(() => {
                        const engineTag =
                          hybridVoiceState?.activeBackend === 'offline-vosk'
                            ? 'Local engine: Vosk en-IN'
                            : hybridVoiceState?.activeBackend === 'offline-whisper'
                              ? 'Local engine: Whisper'
                              : hybridVoiceState?.activeBackend === 'online-gemini'
                                ? 'Engine: Gemini AI'
                                : 'Engine: Not configured';
                        const diag =
                          hybridVoiceState?.lastVoiceDiagnostic ||
                          'Last clip: waiting for speech';
                        return `${engineTag} · ${diag}`;
                      })()}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  className="btn-primary-sm"
                  onClick={() => void toggleVoiceListening()}
                >
                  {voiceStatus === 'listening'
                    ? 'Stop listening'
                    : 'Start listening'}
                </button>
              </div>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    Always listen while Lapwork runs
                  </span>
                  <span className="settings-row-help">
                    Automatically resumes after sleep, unlock, or startup.
                  </span>
                </div>
                <label className="ink-switch">
                  <input
                    type="checkbox"
                    checked={alwaysListen}
                    onChange={(e) =>
                      void handleToggleAlwaysListen(e.target.checked)
                    }
                  />
                  <span className="ink-switch-track">
                    <span className="ink-switch-thumb" />
                  </span>
                </label>
              </div>

              <form onSubmit={saveVoiceConfig}>
                <div className="settings-row">
                  <div className="settings-row-info">
                    <span className="settings-row-label">
                      Wake word &amp; awake window
                    </span>
                    <span className="settings-row-help">
                      Follow-up commands stay awake before returning to Standby.
                    </span>
                  </div>
                  <div className="settings-row-control">
                    <input
                      type="text"
                      className="field-input"
                      style={{ width: 112 }}
                      aria-label="Wake word"
                      value={wakeWord}
                      onChange={(e) => setWakeWord(e.target.value)}
                    />
                    <select
                      className="field-input"
                      style={{ width: 140 }}
                      aria-label="Awake timeout"
                      value={awakeSeconds}
                      onChange={(e) => {
                        setAwakeSeconds(e.target.value);
                        void setSetting('voice_awake_seconds', e.target.value);
                      }}
                    >
                      <option value="0">Never timeout</option>
                      <option value="30">30 seconds</option>
                      <option value="60">1 minute</option>
                      <option value="180">3 minutes</option>
                    </select>
                    <button type="submit" className="btn-outline-sm">
                      Save
                    </button>
                  </div>
                </div>
              </form>

              {hasDesktopHybrid && (
                <>
                  <h2 className="settings-group-heading">
                    Gemini AI &amp; Local Wake Gate
                  </h2>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Local Wake Gate</span>
                      <span className="settings-row-help">
                        Checks wake word locally first so Standby uses zero Gemini quota.
                      </span>
                      <span
                        className="settings-row-help"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          color: 'var(--ink-2)',
                          marginTop: 2,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: '50%',
                            background:
                              voiceEngineMode === 'online' ||
                              voiceEngineMode === 'offline' ||
                              !localWakeGate
                                ? 'var(--ink-3)'
                                : hybridVoiceState?.localWakeGateState === 'fallback'
                                  ? 'var(--overtime)'
                                  : hybridVoiceState?.localWakeGateState === 'active' ||
                                      hybridVoiceState?.voskReady ||
                                      voiceModelStatus?.ready
                                    ? 'var(--focus)'
                                    : 'var(--ink-3)',
                            flexShrink: 0,
                          }}
                        />
                        <span>
                          {voiceEngineMode === 'online'
                            ? 'Standby wake: Direct to Gemini AI (bypassed in Online-only mode)'
                            : voiceEngineMode === 'offline'
                              ? 'Standby wake: Offline decoder only'
                              : !localWakeGate
                                ? 'Standby wake: AI fallback (Local Wake Gate disabled)'
                                : hybridVoiceState?.localWakeGateState === 'active'
                                  ? 'Standby wake: Local Vosk (0 AI calls)'
                                  : hybridVoiceState?.localWakeGateState === 'preparing'
                                    ? 'Standby wake: Preparing local Vosk model'
                                    : hybridVoiceState?.localWakeGateState === 'fallback'
                                      ? `Standby wake: AI fallback (${hybridVoiceState.localWakeGateNote || 'local wake gate unavailable'})`
                                      : hybridVoiceState?.voskReady || voiceModelStatus?.ready
                                        ? 'Standby wake: Local Vosk (0 AI calls)'
                                        : 'Standby wake: AI fallback (Vosk model not ready)'}
                        </span>
                      </span>
                    </div>
                    <label className="ink-switch">
                      <input
                        type="checkbox"
                        checked={localWakeGate}
                        onChange={(e) =>
                          void handleToggleLocalWakeGate(e.target.checked)
                        }
                      />
                      <span className="ink-switch-track">
                        <span className="ink-switch-thumb" />
                      </span>
                    </label>
                  </div>

                  <div className="settings-row stacked">
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 'var(--s-3)',
                      }}
                    >
                      <div>
                        <span className="settings-row-label num">
                          Gemini API key pool ({geminiKeyPool.length}/5)
                        </span>
                        <span className="settings-row-help">
                          Rotates automatically if a free-tier key hits rate limits.
                        </span>
                      </div>
                      <div className="settings-inline-actions">
                        <button
                          type="button"
                          className="btn-outline-sm"
                          disabled={geminiBusy}
                          onClick={() => void handleTestGeminiConnection()}
                        >
                          Test
                        </button>
                        {geminiKeyPool.some((k) => k.status === 'cooldown') && (
                          <button
                            type="button"
                            className="btn-quiet btn-quiet-sm"
                            disabled={geminiBusy}
                            onClick={() =>
                              void window.electronAPI
                                ?.voiceResetKeyCooldowns?.()
                                .then((p) => {
                                  if (Array.isArray(p)) setGeminiKeyPool(p);
                                  showToast('Cooldowns cleared', 'info');
                                })
                            }
                          >
                            Reset cooldowns
                          </button>
                        )}
                        {geminiConfig.configured && (
                          <button
                            type="button"
                            className="btn-quiet btn-quiet-sm btn-danger-text"
                            disabled={geminiBusy}
                            onClick={() =>
                              void window.electronAPI
                                ?.voiceClearGeminiKey?.()
                                .then((cfg) => {
                                  setGeminiConfig(cfg);
                                  setGeminiKeyPool([]);
                                  void refreshHybridVoiceState();
                                })
                            }
                          >
                            Clear all
                          </button>
                        )}
                      </div>
                    </div>

                    {geminiKeyPool.length > 0 && (
                      <div style={{ display: 'flex', flexDirection: 'column' }}>
                        {geminiKeyPool.map((entry) => (
                          <div
                            key={entry.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 'var(--s-3)',
                              padding: 'var(--s-2) 0',
                              borderTop: '1px solid var(--line)',
                              fontSize: 'var(--t-meta)',
                            }}
                          >
                            <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)', minWidth: 0 }}>
                              <strong>{entry.label}</strong>
                              <span className="mono-code" style={{ color: 'var(--ink-3)' }}>
                                {entry.maskedKey}
                              </span>
                              <span style={{ color: entry.status === 'cooldown' ? 'var(--overtime)' : 'var(--focus)' }}>
                                {entry.status === 'active'
                                  ? 'Active'
                                  : entry.status === 'ready'
                                    ? 'Ready'
                                    : `Cooldown ${formatCooldownRemaining(entry.cooldownUntilMs)}`}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="btn-quiet btn-quiet-sm btn-danger-text"
                              disabled={geminiBusy}
                              onClick={() => void handleRemovePoolKey(entry.id)}
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="settings-inline-actions">
                      <input
                        type="password"
                        className="field-input mono-code"
                        style={{ flex: 1, minWidth: 200 }}
                        placeholder="Add Gemini key (AIza... or AQ....)"
                        value={newPoolKeyInput}
                        onChange={(e) => setNewPoolKeyInput(e.target.value)}
                      />
                      <input
                        type="text"
                        className="field-input"
                        style={{ width: 120 }}
                        placeholder="Label"
                        value={newPoolKeyLabel}
                        onChange={(e) => setNewPoolKeyLabel(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-outline-sm"
                        disabled={
                          geminiBusy ||
                          !newPoolKeyInput.trim() ||
                          geminiKeyPool.length >= 5
                        }
                        onClick={() => void handleAddPoolKey()}
                      >
                        Add key
                      </button>
                    </div>

                    {geminiTestStatus && (
                      <div
                        style={{
                          fontSize: 'var(--t-meta)',
                          color: geminiTestStatus.ok
                            ? 'var(--success)'
                            : 'var(--danger)',
                        }}
                      >
                        {geminiTestStatus.text}
                      </div>
                    )}
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Gemini model</span>
                      <span className="settings-row-help">
                        Flash-Lite gives the lowest voice command latency.
                      </span>
                    </div>
                    <div className="settings-row-control">
                      <select
                        className="field-input"
                        style={{ width: 220 }}
                        value={
                          isCustomGeminiModel ||
                          !isGeminiPresetModel(geminiModel)
                            ? GEMINI_CUSTOM_MODEL_OPTION
                            : geminiModel
                        }
                        onChange={(e) => {
                          const val = e.target.value;
                          if (val === GEMINI_CUSTOM_MODEL_OPTION) {
                            setIsCustomGeminiModel(true);
                            return;
                          }
                          setIsCustomGeminiModel(false);
                          setGeminiModel(val);
                          void window.electronAPI
                            ?.voiceSetGeminiConfig?.({ model: val })
                            .then((cfg) => {
                              if (cfg) setGeminiConfig(cfg);
                              return setSetting('voice_gemini_model', val);
                            });
                        }}
                      >
                        {GEMINI_MODEL_PRESETS.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                        <option value={GEMINI_CUSTOM_MODEL_OPTION}>
                          Custom model ID...
                        </option>
                      </select>
                      {(isCustomGeminiModel ||
                        !isGeminiPresetModel(geminiModel)) && (
                        <>
                          <input
                            type="text"
                            className="field-input mono-code"
                            style={{ width: 170 }}
                            value={geminiModel}
                            onChange={(e) => setGeminiModel(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn-outline-sm"
                            onClick={() => void handleSaveGeminiModel()}
                          >
                            Save
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </>
              )}

              <h2 className="settings-group-heading">
                Microphone &amp; Spoken Feedback
              </h2>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Microphone input</span>
                  <span className="settings-row-help">
                    {voiceStatus === 'listening' ? (
                      <VoiceMicMeter wide showPercent />
                    ) : micTesting ? (
                      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                        <span className="mic-meter-track">
                          <span
                            className="mic-meter-fill"
                            style={{
                              transform: `scaleX(${Math.max(0.04, micTestLevel / 100)})`,
                            }}
                          />
                        </span>
                        <span className="num">{micTestLevel}%</span>
                      </span>
                    ) : (
                      'Verify level with Test microphone anytime.'
                    )}
                  </span>
                </div>
                <div className="settings-row-control">
                  <select
                    className="field-input"
                    style={{ width: 200 }}
                    value={selectedMicId}
                    onChange={(e) => {
                      const next = e.target.value;
                      setSelectedMicId(next);
                      void setSetting('voice_mic_device_id', next);
                    }}
                  >
                    <option value="">System Default</option>
                    {audioInputs.map((m) => (
                      <option key={m.deviceId} value={m.deviceId}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn-outline-sm"
                    onClick={() => void handleToggleMicTest()}
                  >
                    {micTesting ? 'Stop test' : 'Test microphone'}
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Mic sensitivity</span>
                  <span className="settings-row-help">
                    {micSensitivity === 'normal'
                      ? 'Normal · 1.0x gain · balanced desk pickup (applies live).'
                      : micSensitivity === 'high'
                        ? 'High · 1.6x gain · softer & across-room speech (applies live).'
                        : 'Max · 2.4x gain · lowest speech threshold for distant speech (applies live).'}
                  </span>
                </div>
                <div className="settings-row-control settings-text-tab-row">
                  {(['normal', 'high', 'max'] as const).map((level) => (
                    <button
                      key={level}
                      type="button"
                      className={`chart-range-btn ${micSensitivity === level ? 'active' : ''}`}
                      onClick={() => {
                        setMicSensitivity(level);
                        void setSetting('voice_mic_sensitivity', level)
                          .then(() => {
                            const label =
                              level === 'normal'
                                ? 'Normal'
                                : level === 'high'
                                  ? 'High'
                                  : 'Max';
                            showToast(
                              `Mic sensitivity: ${label} (active live)`,
                              'success',
                            );
                          })
                          .catch((err) => {
                            showToast(
                              err instanceof Error
                                ? err.message
                                : 'Could not update mic sensitivity',
                              'error',
                            );
                          });
                      }}
                    >
                      {level === 'normal'
                        ? 'Normal'
                        : level === 'high'
                          ? 'High'
                          : 'Max'}
                    </button>
                  ))}
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Speak confirmations</span>
                  <span className="settings-row-help">
                    Short confirmation after executing hands-free commands.
                  </span>
                </div>
                <label className="ink-switch">
                  <input
                    type="checkbox"
                    checked={ttsEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setTtsEnabled(next);
                      void setSetting('voice_tts_enabled', String(next));
                    }}
                  />
                  <span className="ink-switch-track">
                    <span className="ink-switch-thumb" />
                  </span>
                </label>
              </div>

              {ttsEnabled && (
                <>
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">Voice engine &amp; reply language</span>
                      <span className="settings-row-help">
                        Indian Neural streams crisp voices when online.
                      </span>
                    </div>
                    <div className="settings-row-control">
                      <select
                        className="field-input"
                        style={{ width: 150 }}
                        value={ttsEngine}
                        onChange={(e) => {
                          const v = e.target.value as TtsEngineMode;
                          setTtsEngine(v);
                          void setSetting('tts_engine', v);
                        }}
                      >
                        <option value="neural">Indian Neural</option>
                        <option value="system">System Offline</option>
                      </select>
                      <select
                        className="field-input"
                        style={{ width: 130 }}
                        value={ttsReplyLang}
                        onChange={(e) => {
                          const v = e.target.value as TtsReplyLanguage;
                          setTtsReplyLang(v);
                          void setSetting('tts_reply_language', v);
                        }}
                      >
                        <option value="auto">Auto (Hi/En)</option>
                        <option value="hindi">Hindi / Hinglish</option>
                        <option value="english">English</option>
                      </select>
                    </div>
                  </div>

                  {/* 4 Clean Voice Radio Rows + Play Sample */}
                  <div className="settings-row stacked">
                    <span className="settings-row-label">Indian neural voice</span>
                    <div style={{ display: 'flex', flexDirection: 'column' }}>
                      {NEURAL_TTS_VOICE_OPTIONS.map((v) => (
                        <div
                          key={v.id}
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            padding: 'var(--s-2) 0',
                            borderTop: '1px solid var(--line)',
                          }}
                        >
                          <label
                            style={{
                              display: 'inline-flex',
                              alignItems: 'center',
                              gap: 'var(--s-3)',
                              cursor: 'pointer',
                            }}
                          >
                            <input
                              type="radio"
                              name="neural-tts-voice"
                              checked={ttsVoice === v.id}
                              onChange={() => {
                                setTtsVoice(v.id);
                                void setSetting('tts_voice', v.id)
                                  .then(() => {
                                    showToast(`Voice set to ${v.label.split(' · ')[0]}`, 'success');
                                  })
                                  .catch((err) => {
                                    showToast(
                                      err instanceof Error
                                        ? err.message
                                        : 'Failed to save voice selection',
                                      'error',
                                    );
                                  });
                              }}
                            />
                            <span>{v.label}</span>
                          </label>
                          <button
                            type="button"
                            className="btn-quiet btn-quiet-sm"
                            onClick={() => {
                              const sample = v.id.startsWith('en-')
                                ? 'Session started. Stay focused.'
                                : 'सेशन शुरू हो गया है, पूरा फोकस रखें।';
                              setPlayingPreviewVoice(v.id);
                              let diagShown = false;
                              speakFeedback(
                                sample,
                                true,
                                Date.now(),
                                8000,
                                () => {
                                  setPlayingPreviewVoice((cur) =>
                                    cur === v.id ? null : cur,
                                  );
                                },
                                {
                                  engine: ttsEngine,
                                  voice: v.id,
                                  rate: ttsRate,
                                  onDiagnostic: (info) => {
                                    if (!diagShown && info.error) {
                                      diagShown = true;
                                      showToast(
                                        `Neural voice fallback: ${info.error}`,
                                        'error',
                                      );
                                    }
                                  },
                                },
                              );
                            }}
                          >
                            <IconPlay size={12} />{' '}
                            {playingPreviewVoice === v.id ? 'Playing...' : 'Play'}
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label num">
                        Speech speed ({ttsRate.toFixed(2)}×)
                      </span>
                    </div>
                    <input
                      type="range"
                      min={0.85}
                      max={1.35}
                      step={0.05}
                      value={ttsRate}
                      onChange={(e) => {
                        const next = Number(e.target.value);
                        setTtsRate(next);
                        void setSetting('tts_rate', String(next));
                      }}
                    />
                  </div>
                </>
              )}

              {/* Collapsed Disclosures */}
              <div>
                <button
                  type="button"
                  className="disclosure-btn"
                  aria-expanded={voiceDiagOpen}
                  onClick={() => setVoiceDiagOpen((p) => !p)}
                >
                  <IconChevronDown size={14} />
                  <span>Diagnostics &amp; offline models</span>
                </button>
                {voiceDiagOpen && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--s-3)', paddingBottom: 'var(--s-4)' }}>
                    {hasDesktopHybrid && (
                      <div className="settings-row">
                        <span className="settings-row-label">Engine mode</span>
                        <div className="settings-text-tab-row">
                          {(['auto', 'offline', 'online'] as const).map((m) => (
                            <button
                              key={m}
                              type="button"
                              className={`chart-range-btn ${voiceEngineMode === m ? 'active' : ''}`}
                              onClick={() => {
                                setVoiceEngineMode(m);
                                void setSetting('voice_engine_mode', m).then(
                                  async () => {
                                    await refreshHybridVoiceState();
                                    const latestVoiceStatus =
                                      useStudyStore.getState().voiceStatus;
                                    if (
                                      alwaysListen &&
                                      latestVoiceStatus === 'error'
                                    ) {
                                      void startVoiceListening();
                                    }
                                  },
                                );
                              }}
                            >
                              {m === 'auto'
                                ? 'Auto'
                                : m === 'offline'
                                  ? 'Offline only'
                                  : 'Online only'}
                            </button>
                          ))}
                        </div>
                      </div>
                    )}

                    {(hasDesktopHybrid || hasDesktopVosk) && (
                      <>
                        {hasDesktopHybrid && (
                          <>
                            <div className="settings-row">
                              <div className="settings-row-info">
                                <span className="settings-row-label">Silero Neural VAD v5 (~2.3 MB)</span>
                                <span className="settings-row-help">
                                  {hybridVoiceState.sileroReady ? 'Cached' : 'Not downloaded'}
                                </span>
                              </div>
                              <button
                                type="button"
                                className="btn-outline-sm"
                                disabled={sileroBusy}
                                onClick={() =>
                                  void handlePrepareSilero(Boolean(hybridVoiceState.sileroReady))
                                }
                              >
                                {hybridVoiceState.sileroReady ? 'Redownload' : 'Download'}
                              </button>
                            </div>
                            <div className="settings-row">
                              <div className="settings-row-info">
                                <span className="settings-row-label">Offline Whisper backup (~80 MB)</span>
                                <span className="settings-row-help">
                                  {voiceModelProgress?.target === 'whisper' &&
                                  voiceModelProgress.stage !== 'ready'
                                    ? `Downloading ${voiceModelProgress.percent}%`
                                    : hybridVoiceState.whisperReady
                                      ? 'Cached'
                                      : 'Not downloaded'}
                                </span>
                              </div>
                              <button
                                type="button"
                                className="btn-outline-sm"
                                disabled={whisperBusy}
                                onClick={() =>
                                  void handlePrepareWhisper(Boolean(hybridVoiceState.whisperReady))
                                }
                              >
                                {hybridVoiceState.whisperReady ? 'Redownload' : 'Download'}
                              </button>
                            </div>
                          </>
                        )}
                        <div className="settings-row">
                          <div className="settings-row-info">
                            <span className="settings-row-label">Offline en-IN Vosk (~36 MB)</span>
                            <span className="settings-row-help">
                              {voiceModelStatus?.ready ? 'Cached' : 'Not downloaded'}
                            </span>
                          </div>
                          <button
                            type="button"
                            className="btn-outline-sm"
                            disabled={modelBusy}
                            onClick={() =>
                              void handleModelAction(Boolean(voiceModelStatus?.ready))
                            }
                          >
                            {voiceModelStatus?.ready ? 'Redownload' : 'Download'}
                          </button>
                        </div>
                      </>
                    )}

                    <div className="settings-row stacked">
                      <span className="settings-row-label">Test phrase parser</span>
                      <div className="settings-inline-actions">
                        <input
                          type="text"
                          className="field-input"
                          style={{ flex: 1 }}
                          value={voiceTestPhrase}
                          onChange={(e) => setVoiceTestPhrase(e.target.value)}
                        />
                        <button
                          type="button"
                          className="btn-outline-sm"
                          onClick={() =>
                            void processVoiceTranscript(voiceTestPhrase, {
                              ignoreEchoSuppression: true,
                            }).then(({ command, result }) => {
                              setVoiceTestOutput(
                                command.type === 'ignored'
                                  ? `Ignored (${command.reason})`
                                  : `${command.type} → ${result.toastMessage || result.feedbackText || 'OK'}`,
                              );
                            })
                          }
                        >
                          Run test
                        </button>
                      </div>
                      {(voiceTestOutput || lastVoiceTranscript || lastVoiceAction) && (
                        <div style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-3)' }}>
                          {voiceTestOutput && <div>Test: {voiceTestOutput}</div>}
                          {lastVoiceTranscript && (
                            <div>
                              Last heard: “{lastVoiceTranscript}”
                              {lastVoiceConfidence !== null
                                ? ` (${Math.round(lastVoiceConfidence * 100)}%)`
                                : ''}
                            </div>
                          )}
                          {lastVoiceAction && <div>Action: {lastVoiceAction}</div>}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                <button
                  type="button"
                  className="disclosure-btn"
                  aria-expanded={voiceCommandsOpen}
                  onClick={() => setVoiceCommandsOpen((p) => !p)}
                >
                  <IconChevronDown size={14} />
                  <span>What you can say</span>
                </button>
                {voiceCommandsOpen && (
                  <div style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-2)', display: 'grid', gridTemplateColumns: '1fr auto', gap: 'var(--s-2) var(--s-6)', paddingBottom: 'var(--s-4)' }}>
                    <span>Start or name a session</span><code className="mono-code">Timer start Lecture 7B</code>
                    <span>Rename while running</span><code className="mono-code">Rename to Trees DP</code>
                    <span>Switch subject / chapter</span><code className="mono-code">Set subject OS / chapter Scheduling</code>
                    <span>Adjust elapsed time</span><code className="mono-code">Minus 15 / Plus 10 minutes</code>
                    <span>Save, break, or discard</span><code className="mono-code">Save / Take a break / Discard</code>
                    <span>Return mic to standby</span><code className="mono-code">Sleep / Standby</code>
                  </div>
                )}
              </div>
            </>
          )}

          {/* ── 3. FOCUS GUARD ─────────────────────────────────────────── */}
          {activeTab === 'guard' && (
            <>
              <h2 className="settings-group-heading">Camera Auto-Pause</h2>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    Pause when you leave your desk
                  </span>
                  <span className="settings-row-help">
                    100% local pose detection only while focusing. Zero frames recorded or sent.
                  </span>
                </div>
                <label className="ink-switch">
                  <input
                    type="checkbox"
                    checked={presenceEnabled}
                    disabled={presenceModelBusy}
                    onChange={(e) =>
                      void handleTogglePresenceEnabled(e.target.checked)
                    }
                  />
                  <span className="ink-switch-track">
                    <span className="ink-switch-thumb" />
                  </span>
                </label>
              </div>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Away grace period &amp; camera</span>
                  <span className="settings-row-help">
                    {presenceError
                      ? presenceError
                      : presenceStatus === 'watching'
                        ? 'Currently watching desk'
                        : 'Grace time is automatically subtracted on auto-pause.'}
                  </span>
                </div>
                <div className="settings-row-control">
                  <select
                    className="field-input"
                    style={{ width: 110 }}
                    value={presenceGrace}
                    onChange={(e) => {
                      setPresenceGrace(e.target.value);
                      void setSetting('presence_grace_seconds', e.target.value);
                    }}
                  >
                    <option value="30">30s</option>
                    <option value="45">45s</option>
                    <option value="60">60s</option>
                    <option value="90">90s</option>
                  </select>
                  <select
                    className="field-input"
                    style={{ width: 180 }}
                    value={selectedCameraId}
                    onChange={(e) => {
                      setSelectedCameraId(e.target.value);
                      void setSetting('presence_camera_device_id', e.target.value);
                    }}
                  >
                    <option value="">System Default</option>
                    {videoInputs.map((c) => (
                      <option key={c.deviceId} value={c.deviceId}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {hasDesktopAutomation && (
                <div>
                  <button
                    type="button"
                    className="disclosure-btn"
                    aria-expanded={poseDrawerOpen}
                    onClick={() => setPoseDrawerOpen((p) => !p)}
                  >
                    <IconChevronDown size={14} />
                    <span>
                      Pose detection model (~5.5 MB ·{' '}
                      {presenceModelProgress && presenceModelProgress.stage !== 'ready'
                        ? `${presenceModelProgress.percent}%`
                        : presenceModelStatus?.ready
                          ? 'Cached'
                          : 'Not downloaded'}
                      )
                    </span>
                  </button>
                  {poseDrawerOpen && (
                    <div className="settings-row">
                      <span className="settings-row-help">
                        Required locally for offline Camera Guard.
                      </span>
                      <div className="settings-inline-actions">
                        <button
                          type="button"
                          className="btn-outline-sm"
                          disabled={presenceModelBusy}
                          onClick={async () => {
                            setPresenceModelBusy(true);
                            try {
                              if (presenceModelStatus?.ready) {
                                await deletePresenceModel();
                              }
                              const res = await preparePresenceModel();
                              showToast(
                                res.ok
                                  ? 'Pose model ready'
                                  : res.error || 'Download failed',
                                res.ok ? 'success' : 'error',
                              );
                            } finally {
                              setPresenceModelBusy(false);
                            }
                          }}
                        >
                          {presenceModelStatus?.ready ? 'Redownload' : 'Download'}
                        </button>
                        {presenceModelStatus?.ready && (
                          <button
                            type="button"
                            className="btn-quiet btn-quiet-sm btn-danger-text"
                            disabled={presenceModelBusy}
                            onClick={() => void deletePresenceModel()}
                          >
                            Remove
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              )}

              <h2 className="settings-group-heading">Smart Idle Blink Nudge</h2>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    Blink reminder while PC is active &amp; timer idle
                  </span>
                  <span className="settings-row-help">
                    Fires gently in the bottom-right mini strip.
                  </span>
                  {(() => {
                    let dotColor = 'var(--ink-3)';
                    let text = 'Off';
                    if (!nudgeEnabled) {
                      dotColor = 'var(--ink-3)';
                      text = 'Off';
                    } else if (nudgeLiveStatus?.nudgeActive) {
                      dotColor = 'var(--focus)';
                      text = 'Nudge active now';
                    } else if (nudgeSnoozedUntilMs > nudgeNowMs) {
                      const remSec = Math.max(
                        1,
                        Math.ceil((nudgeSnoozedUntilMs - nudgeNowMs) / 1000),
                      );
                      dotColor = 'var(--overtime)';
                      text = `Snoozed · ${formatMmSsCountdown(remSec)} remaining`;
                    } else if (
                      nudgeLiveStatus?.timerStatus === 'running' ||
                      nudgeLiveStatus?.isSuppressedByBreak
                    ) {
                      dotColor = 'var(--ink-3)';
                      text = 'Paused while study timer is running';
                    } else if (
                      typeof nudgeLiveStatus?.nextNudgeInSeconds === 'number'
                    ) {
                      const elapsedSincePoll =
                        !nudgeLiveStatus.isSuppressedByAway &&
                        !nudgeLiveStatus.isSuppressedByFocus
                          ? Math.max(
                              0,
                              Math.floor(
                                (nudgeNowMs - nudgeStatusFetchedAtMs) / 1000,
                              ),
                            )
                          : 0;
                      const liveRem = Math.max(
                        0,
                        nudgeLiveStatus.nextNudgeInSeconds - elapsedSincePoll,
                      );
                      dotColor = 'var(--focus)';
                      const prefix = nudgeLiveStatus.isQuickRepeat
                        ? 'Next quick repeat in'
                        : 'Next nudge in';
                      const suffix = nudgeLiveStatus.isSuppressedByAway
                        ? ' (PC idle)'
                        : '';
                      text = `${prefix} ${formatMmSsCountdown(liveRem)}${suffix}`;
                    } else {
                      dotColor = 'var(--focus)';
                      text = 'Checking schedule...';
                    }
                    return (
                      <span
                        className="settings-row-help"
                        style={{
                          display: 'inline-flex',
                          alignItems: 'center',
                          gap: 6,
                          color: nudgeEnabled ? 'var(--ink-2)' : 'var(--ink-3)',
                          marginTop: 2,
                        }}
                      >
                        <span
                          aria-hidden="true"
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: '50%',
                            background: dotColor,
                            flexShrink: 0,
                          }}
                        />
                        <span className="num">{text}</span>
                      </span>
                    );
                  })()}
                </div>
                <label className="ink-switch">
                  <input
                    type="checkbox"
                    checked={nudgeEnabled}
                    onChange={(e) =>
                      void handleToggleIdleNudge(e.target.checked)
                    }
                  />
                  <span className="ink-switch-track">
                    <span className="ink-switch-thumb" />
                  </span>
                </label>
              </div>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Reminder cadence</span>
                </div>
                <div className="settings-row-control">
                  <select
                    className="field-input"
                    style={{ width: 130 }}
                    value={nudgeRepeatMins}
                    onChange={(e) => {
                      const v = e.target.value;
                      setNudgeRepeatMins(v);
                      void setSetting('idle_nudge_repeat_minutes', v);
                      const num = Number(v);
                      if (Number.isFinite(num)) {
                        void window.electronAPI?.appSetIdleNudgeConfig?.({
                          repeatMinutes: num,
                        });
                      }
                    }}
                  >
                    <option value="5">Every 5 min</option>
                    <option value="10">Every 10 min</option>
                    <option value="15">Every 15 min</option>
                    <option value="20">Every 20 min</option>
                    <option value="30">Every 30 min</option>
                  </select>
                  {isElectron && (
                    <button
                      type="button"
                      className="btn-outline-sm"
                      onClick={() =>
                        void window.electronAPI
                          ?.testIdleNudgeNow?.()
                          .then(() =>
                            showToast('Previewing nudge in mini-window', 'info'),
                          )
                      }
                    >
                      Preview
                    </button>
                  )}
                  {nudgeSnoozedUntilMs > Date.now() && (
                    <button
                      type="button"
                      className="btn-quiet btn-quiet-sm"
                      onClick={() =>
                        void window.electronAPI
                          ?.clearIdleNudgeSnooze?.()
                          .then(() => setNudgeSnoozedUntilMs(0))
                      }
                    >
                      Clear snooze
                    </button>
                  )}
                </div>
              </div>

              <h2 className="settings-group-heading">Guided Eye Micro-Breaks</h2>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    20-20-20 eye rest cues during long sessions
                  </span>
                  <span className="settings-row-help">
                    Pauses active timer gently only if you click Start 20s; collapses after 60s.
                  </span>
                </div>
                <label className="ink-switch">
                  <input
                    type="checkbox"
                    checked={microBreakConfig.enabled}
                    onChange={(e) =>
                      void setMicroBreakConfig({ enabled: e.target.checked })
                    }
                  />
                  <span className="ink-switch-track">
                    <span className="ink-switch-thumb" />
                  </span>
                </label>
              </div>

              <div className="settings-row">
                <span className="settings-row-label">Interval &amp; rest duration</span>
                <div className="settings-row-control">
                  <select
                    className="field-input"
                    style={{ width: 120 }}
                    value={microBreakConfig.intervalMinutes}
                    onChange={(e) =>
                      void setMicroBreakConfig({
                        intervalMinutes: Number(e.target.value),
                      })
                    }
                  >
                    {MICRO_BREAK_INTERVAL_OPTIONS.map((m) => (
                      <option key={m} value={m}>
                        Every {m}m
                      </option>
                    ))}
                  </select>
                  <select
                    className="field-input"
                    style={{ width: 100 }}
                    value={microBreakConfig.durationSeconds}
                    onChange={(e) =>
                      void setMicroBreakConfig({
                        durationSeconds: Number(e.target.value),
                      })
                    }
                  >
                    {MICRO_BREAK_DURATION_OPTIONS.map((s) => (
                      <option key={s} value={s}>
                        {s}s rest
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </>
          )}

          {/* ── 4. SYNC & DATA ─────────────────────────────────────────── */}
          {activeTab === 'sync' && (
            <>
              <h2 className="settings-group-heading">
                GATE CSE Auto-Log (Raw) · 23:55 IST Staging Push
              </h2>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    Enable nightly Staging Push
                  </span>
                  <span className="settings-row-help">
                    {stagingStatus?.lastPushedDate
                      ? `Last pushed ${stagingStatus.lastPushedDate} (${stagingStatus.lastSessionsPushed} sessions)`
                      : 'Pushes Daily_Totals & Session_Logs automatically at scheduled IST time.'}
                  </span>
                </div>
                <label className="ink-switch">
                  <input
                    type="checkbox"
                    checked={stagingEnabled}
                    onChange={(e) => {
                      const next = e.target.checked;
                      setStagingEnabled(next);
                      void persistStagingSettings(next);
                    }}
                  />
                  <span className="ink-switch-track">
                    <span className="ink-switch-thumb" />
                  </span>
                </label>
              </div>

              <form onSubmit={handleSaveStagingConfig}>
                <div className="settings-row stacked">
                  <span className="settings-row-label">
                    Apps Script Web App URL &amp; push time (IST)
                  </span>
                  <div className="settings-inline-actions">
                    <input
                      type="url"
                      className="field-input mono-code"
                      style={{ flex: 1, minWidth: 220 }}
                      placeholder="https://script.google.com/macros/s/.../exec"
                      value={stagingUrl}
                      onChange={(e) => setStagingUrl(e.target.value)}
                    />
                    <input
                      type="time"
                      className="field-input num"
                      style={{ width: 112 }}
                      value={stagingPushTime}
                      onChange={(e) => setStagingPushTime(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn-outline-sm"
                      disabled={stagingBusyAction !== null}
                    >
                      Save
                    </button>
                  </div>

                  {stagingStatus?.lastError && (
                    <span style={{ fontSize: 'var(--t-meta)', color: 'var(--danger)' }}>
                      {stagingStatus.lastError}
                    </span>
                  )}

                  <div className="settings-inline-actions">
                    <button
                      type="button"
                      className="btn-outline-sm"
                      disabled={stagingBusyAction !== null || !stagingUrl.trim()}
                      onClick={() => void handleTestStaging()}
                    >
                      Test webhook
                    </button>
                    <button
                      type="button"
                      className="btn-outline-sm"
                      disabled={stagingBusyAction !== null || !stagingUrl.trim()}
                      onClick={() => void handlePushStagingDate()}
                    >
                      Push today
                    </button>
                    <input
                      type="date"
                      className="field-input num"
                      style={{ width: 148 }}
                      value={stagingSpecificDate}
                      onChange={(e) => setStagingSpecificDate(e.target.value)}
                    />
                    <button
                      type="button"
                      className="btn-outline-sm"
                      disabled={
                        stagingBusyAction !== null ||
                        !stagingUrl.trim() ||
                        !stagingSpecificDate
                      }
                      onClick={() =>
                        void handlePushStagingDate(stagingSpecificDate)
                      }
                    >
                      Push date
                    </button>
                  </div>
                </div>
              </form>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    Staging secret ({stagingHasSecret ? 'Saved' : 'Not set'})
                  </span>
                </div>
                <div className="settings-row-control">
                  <input
                    type={showStagingSecret ? 'text' : 'password'}
                    className="field-input mono-code"
                    style={{ width: 190 }}
                    placeholder={
                      stagingHasSecret
                        ? 'Saved (enter new to replace)...'
                        : 'Shared secret...'
                    }
                    value={stagingSecretInput}
                    onChange={(e) => setStagingSecretInput(e.target.value)}
                  />
                  <button
                    type="button"
                    className="btn-quiet btn-quiet-sm"
                    onClick={() => setShowStagingSecret((p) => !p)}
                  >
                    {showStagingSecret ? 'Hide' : 'Show'}
                  </button>
                  <button
                    type="button"
                    className="btn-outline-sm"
                    disabled={
                      stagingBusyAction !== null ||
                      !stagingSecretInput.trim()
                    }
                    onClick={() => void handleSaveStagingSecret()}
                  >
                    Save secret
                  </button>
                  {stagingHasSecret && (
                    <button
                      type="button"
                      className="btn-quiet btn-quiet-sm btn-danger-text"
                      disabled={stagingBusyAction !== null}
                      onClick={() => void handleClearStagingSecret()}
                    >
                      Clear
                    </button>
                  )}
                </div>
              </div>

              <h2 className="settings-group-heading">
                Real-Time Cloud Sync (Firebase)
              </h2>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">
                    Firebase sync ·{' '}
                    {cloudSyncStatus === 'connected'
                      ? 'Connected'
                      : cloudSyncStatus === 'connecting'
                        ? 'Connecting…'
                        : cloudSyncStatus === 'offline'
                          ? 'Offline'
                          : cloudSyncStatus === 'error'
                            ? 'Error'
                            : 'Not configured'}
                  </span>
                  <span className="settings-row-help">
                    {cloudSyncError
                      ? cloudSyncError
                      : lastCloudSyncAt
                        ? `Last synced ${new Date(lastCloudSyncAt).toLocaleTimeString()}`
                        : `Device ID: ${deviceId.slice(0, 8)}`}
                  </span>
                </div>
                <label className="ink-switch">
                  <input
                    type="checkbox"
                    checked={firebaseEnabled}
                    onChange={async (e) => {
                      const next = e.target.checked;
                      setFirebaseEnabled(next);
                      await persistFirebaseInputs(next);
                      if (next) await connectCloudSync();
                      else await disconnectCloudSync();
                    }}
                  />
                  <span className="ink-switch-track">
                    <span className="ink-switch-thumb" />
                  </span>
                </label>
              </div>

              <form onSubmit={handleSaveFirebaseConfig}>
                <div className="settings-row stacked">
                  <div className="settings-inline-actions" style={{ justifyContent: 'space-between' }}>
                    <span className="settings-row-label">Sync room key</span>
                    <div className="settings-inline-actions">
                      <input
                        type={showRoomKey ? 'text' : 'password'}
                        className="field-input mono-code"
                        style={{ width: 200 }}
                        value={firebaseRoomId}
                        onChange={(e) => setFirebaseRoomId(e.target.value)}
                        placeholder="High-entropy room key"
                      />
                      <button
                        type="button"
                        className="btn-quiet btn-quiet-sm"
                        onClick={() => setShowRoomKey((p) => !p)}
                      >
                        {showRoomKey ? 'Hide' : 'Show'}
                      </button>
                      <button
                        type="button"
                        className="btn-outline-sm"
                        onClick={() => {
                          setFirebaseRoomId(generateSyncRoomId());
                          setShowRoomKey(true);
                        }}
                      >
                        Generate
                      </button>
                      <button
                        type="button"
                        className="btn-outline-sm"
                        disabled={!firebaseRoomId.trim()}
                        onClick={() =>
                          void navigator.clipboard
                            ?.writeText(firebaseRoomId.trim())
                            .then(() => showToast('Room key copied', 'success'))
                        }
                      >
                        Copy
                      </button>
                    </div>
                  </div>

                  <textarea
                    className="field-textarea mono-code"
                    rows={3}
                    placeholder='{"apiKey":"...","projectId":"...","appId":"..."}'
                    value={firebaseConfig}
                    onChange={(e) => setFirebaseConfig(e.target.value)}
                  />

                  <div className="settings-inline-actions">
                    <button
                      type="submit"
                      className="btn-outline-sm"
                      disabled={cloudBusyAction !== null}
                    >
                      Save &amp; Connect
                    </button>
                    <button
                      type="button"
                      className="btn-outline-sm"
                      disabled={cloudBusyAction !== null}
                      onClick={async () => {
                        setCloudBusyAction('test');
                        try {
                          await persistFirebaseInputs();
                          const res = await testCloudSyncConnection();
                          showToast(
                            res.ok
                              ? 'Firestore verified'
                              : res.error || 'Test failed',
                            res.ok ? 'success' : 'error',
                          );
                        } finally {
                          setCloudBusyAction(null);
                        }
                      }}
                    >
                      Test
                    </button>
                    <button
                      type="button"
                      className="btn-outline-sm"
                      disabled={cloudBusyAction !== null}
                      onClick={async () => {
                        setCloudBusyAction('sync');
                        try {
                          await persistFirebaseInputs();
                          const res = await syncNowWithCloud();
                          showToast(
                            res.ok
                              ? 'Cloud sync completed'
                              : res.error || 'Sync failed',
                            res.ok ? 'success' : 'error',
                          );
                        } finally {
                          setCloudBusyAction(null);
                        }
                      }}
                    >
                      Sync now
                    </button>
                    <button
                      type="button"
                      className="btn-outline-sm"
                      disabled={cloudBusyAction !== null}
                      onClick={async () => {
                        setCloudBusyAction('pull');
                        try {
                          await persistFirebaseInputs();
                          const res = await pullFullCloudHistory();
                          showToast(
                            res.ok
                              ? `Merged ${res.count ?? 0} updates`
                              : res.error || 'Pull failed',
                            res.ok ? 'success' : 'error',
                          );
                        } finally {
                          setCloudBusyAction(null);
                        }
                      }}
                    >
                      Pull history
                    </button>
                  </div>
                </div>
              </form>

              <div>
                <button
                  type="button"
                  className="disclosure-btn"
                  aria-expanded={legacySheetsExpanded}
                  onClick={() => setLegacySheetsExpanded((p) => !p)}
                >
                  <IconChevronDown size={14} />
                  <span>Legacy Google Sheets Backup (Optional)</span>
                </button>
                {legacySheetsExpanded && (
                  <div className="settings-row stacked">
                    <div className="settings-inline-actions">
                      <input
                        type="url"
                        className="field-input mono-code"
                        style={{ flex: 1, minWidth: 200 }}
                        placeholder="Legacy Apps Script URL"
                        value={sheetsUrl}
                        onChange={(e) => setSheetsUrl(e.target.value)}
                      />
                      <input
                        type={showSecret ? 'text' : 'password'}
                        className="field-input mono-code"
                        style={{ width: 150 }}
                        placeholder="Secret"
                        value={sheetsSecret}
                        onChange={(e) => setSheetsSecret(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn-quiet btn-quiet-sm"
                        onClick={() => setShowSecret((p) => !p)}
                      >
                        {showSecret ? 'Hide' : 'Show'}
                      </button>
                    </div>
                    <div className="settings-inline-actions">
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 'var(--t-meta)' }}>
                        <input
                          type="checkbox"
                          checked={sheetsAutoSync}
                          onChange={(e) => setSheetsAutoSync(e.target.checked)}
                        />
                        Auto-sync on save
                      </label>
                      <button
                        type="button"
                        className="btn-outline-sm"
                        disabled={sheetsBusyAction !== null || sheetsSyncStatus === 'syncing'}
                        onClick={() =>
                          void persistLegacySheetsInputs().then(() =>
                            showToast('Legacy Sheets config saved', 'success'),
                          )
                        }
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        className="btn-outline-sm"
                        disabled={sheetsBusyAction !== null}
                        onClick={async () => {
                          setSheetsBusyAction('test');
                          try {
                            await persistLegacySheetsInputs();
                            const res = await testSheetsConnection();
                            showToast(
                              res.ok ? 'Webhook connected' : res.error || 'Failed',
                              res.ok ? 'success' : 'error',
                            );
                          } finally {
                            setSheetsBusyAction(null);
                          }
                        }}
                      >
                        Test
                      </button>
                      <button
                        type="button"
                        className="btn-outline-sm"
                        disabled={sheetsBusyAction !== null}
                        onClick={async () => {
                          setSheetsBusyAction('today');
                          try {
                            await persistLegacySheetsInputs();
                            const res = await syncDateToSheetsNow(getLocalDateKey());
                            showToast(
                              res.ok ? 'Synced today' : res.error || 'Failed',
                              res.ok ? 'success' : 'error',
                            );
                          } finally {
                            setSheetsBusyAction(null);
                          }
                        }}
                      >
                        Sync today
                      </button>
                      <button
                        type="button"
                        className="btn-outline-sm"
                        disabled={sheetsBusyAction !== null}
                        onClick={async () => {
                          setSheetsBusyAction('week');
                          try {
                            await persistLegacySheetsInputs();
                            const res = await syncRecentDaysToSheets(7);
                            showToast(
                              res.ok ? 'Synced 7 days' : res.error || 'Failed',
                              res.ok ? 'success' : 'error',
                            );
                          } finally {
                            setSheetsBusyAction(null);
                          }
                        }}
                      >
                        Sync 7 days
                      </button>
                    </div>
                    {(lastSheetsSyncAt || lastSheetsSyncError || pendingSheetDates.length > 0) && (
                      <div style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-3)' }}>
                        {lastSheetsSyncError
                          ? lastSheetsSyncError
                          : lastSheetsSyncAt
                            ? `Last legacy sync: ${new Date(lastSheetsSyncAt).toLocaleString()}`
                            : `${pendingSheetDates.length} pending date(s)`}
                      </div>
                    )}
                  </div>
                )}
              </div>

              <h2 className="settings-group-heading">
                Device Transfer &amp; Backups
              </h2>

              {isElectron && window.electronAPI?.dbGetMirrorBackupStatus && (
                <>
                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">
                        Local mirror backup
                      </span>
                      <span className="settings-row-help">
                        {mirrorStatus?.dir
                          ? `Folder: ${mirrorStatus.dir}`
                          : 'Automatically mirrors history, settings, subjects & encrypted keys.'}
                      </span>
                      <span
                        className="settings-row-help"
                        style={{
                          color: mirrorStatus?.lastBackupError
                            ? 'var(--overtime)'
                            : 'var(--ink-3)',
                          marginTop: 2,
                        }}
                      >
                        {mirrorStatus?.lastBackupError
                          ? `Mirror note: ${mirrorStatus.lastBackupError}`
                          : mirrorStatus?.lastBackupAt
                            ? `Last backup: ${new Date(mirrorStatus.lastBackupAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })} · ${mirrorStatus.snapshotCount} daily snapshot${mirrorStatus.snapshotCount === 1 ? '' : 's'}`
                            : 'Waiting for first verified snapshot'}
                      </span>
                    </div>
                    <label className="ink-switch">
                      <input
                        type="checkbox"
                        checked={
                          settings.mirror_backup_enabled !== 'false' &&
                          (mirrorStatus ? mirrorStatus.enabled : true)
                        }
                        onChange={(e) => {
                          const next = e.target.checked;
                          void setSetting('mirror_backup_enabled', String(next)).then(
                            async () => {
                              const fresh =
                                await window.electronAPI?.dbGetMirrorBackupStatus?.();
                              if (fresh) setMirrorStatus(fresh);
                            },
                          );
                        }}
                      />
                      <span className="ink-switch-track">
                        <span className="ink-switch-thumb" />
                      </span>
                    </label>
                  </div>

                  <div className="settings-row">
                    <div className="settings-row-info">
                      <span className="settings-row-label">
                        Mirror actions
                      </span>
                      <span className="settings-row-help">
                        Atomic rolling snapshots kept for 14 days with automatic startup recovery.
                      </span>
                    </div>
                    <div className="settings-row-control">
                      <button
                        type="button"
                        className="btn-outline-sm"
                        disabled={mirrorBusy !== null}
                        onClick={async () => {
                          if (!window.electronAPI?.dbMirrorBackupNow) return;
                          setMirrorBusy('backup');
                          try {
                            const res = await window.electronAPI.dbMirrorBackupNow();
                            if (res?.status) setMirrorStatus(res.status);
                            showToast(
                              res?.ok
                                ? 'Mirror backup verified'
                                : res?.error || 'Mirror backup failed',
                              res?.ok ? 'success' : 'error',
                            );
                          } finally {
                            setMirrorBusy(null);
                          }
                        }}
                      >
                        {mirrorBusy === 'backup' ? 'Backing up…' : 'Back up now'}
                      </button>
                      <button
                        type="button"
                        className="btn-quiet btn-quiet-sm"
                        disabled={mirrorBusy !== null}
                        onClick={async () => {
                          const res =
                            await window.electronAPI?.dbOpenMirrorBackupFolder?.();
                          if (res && !res.ok && res.error) {
                            showToast(res.error, 'error');
                          }
                        }}
                      >
                        Open folder
                      </button>
                      <button
                        type="button"
                        className="btn-quiet btn-quiet-sm"
                        disabled={mirrorBusy !== null}
                        onClick={async () => {
                          const res =
                            await window.electronAPI?.dbChooseMirrorBackupDir?.();
                          if (res?.status) setMirrorStatus(res.status);
                          if (res?.ok) {
                            showToast('Mirror folder updated', 'success');
                          } else if (res && !res.canceled && res.error) {
                            showToast(res.error, 'error');
                          }
                        }}
                      >
                        Change folder
                      </button>
                      <button
                        type="button"
                        className="btn-outline-sm"
                        disabled={mirrorBusy !== null}
                        onClick={async () => {
                          if (!window.electronAPI?.dbRestoreFromMirrorDialog) return;
                          setMirrorBusy('restore');
                          try {
                            const res =
                              await window.electronAPI.dbRestoreFromMirrorDialog();
                            if (res?.status) setMirrorStatus(res.status);
                            if (res?.ok) {
                              await hydrate();
                              await refreshHybridVoiceState();
                              const [pool, cfg, stg] = await Promise.all([
                                window.electronAPI.voiceGetApiKeyPool?.().catch(() => null),
                                window.electronAPI.voiceGetGeminiConfig?.().catch(() => null),
                                window.electronAPI.stagingGetStatus?.().catch(() => null),
                              ]);
                              if (Array.isArray(pool)) setGeminiKeyPool(pool);
                              if (cfg) setGeminiConfig(cfg);
                              if (stg) {
                                setStagingStatus(stg);
                                setStagingHasSecret(Boolean(stg.hasSecret));
                              }
                              showToast(
                                `Restored ${res.sessionCount ?? 0} sessions & settings from backup`,
                                'success',
                              );
                            } else if (res && !res.canceled && res.error) {
                              showToast(res.error, 'error');
                            }
                          } finally {
                            setMirrorBusy(null);
                          }
                        }}
                      >
                        {mirrorBusy === 'restore' ? 'Restoring…' : 'Restore from backup…'}
                      </button>
                    </div>
                  </div>
                </>
              )}

              <form onSubmit={handleImportSetupBundle}>
                <div className="settings-row stacked">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 'var(--s-3)' }}>
                    <div>
                      <span className="settings-row-label">
                        Windows ↔ Android Setup Bundle
                      </span>
                      <span className="settings-row-help">
                        Copy or paste encrypted config bundle between devices.
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn-outline-sm"
                      onClick={() => void handleCopySetupBundle()}
                    >
                      Copy setup code
                    </button>
                  </div>
                  <div className="settings-inline-actions">
                    <input
                      type="text"
                      className="field-input mono-code"
                      style={{ flex: 1 }}
                      placeholder="Paste LAPWORK_CFG_V1:..."
                      value={setupPasteInput}
                      onChange={(e) => setSetupPasteInput(e.target.value)}
                    />
                    <button
                      type="submit"
                      className="btn-outline-sm"
                      disabled={importingBundle || !setupPasteInput.trim()}
                    >
                      Import &amp; connect
                    </button>
                  </div>
                </div>
              </form>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Local archive</span>
                  <span className="settings-row-help num">
                    {activeSessionCount} saved session
                    {activeSessionCount === 1 ? '' : 's'} · {formatMs(totalStudyMs, true)} focused · {chapters.length} chapters
                  </span>
                </div>
                <div className="settings-row-control">
                  <button
                    type="button"
                    className="btn-outline-sm"
                    onClick={handleExportJson}
                  >
                    Export JSON
                  </button>
                  <button
                    type="button"
                    className="btn-outline-sm"
                    onClick={handleExportCsv}
                  >
                    Export CSV
                  </button>
                  <button
                    type="button"
                    className="btn-outline-sm"
                    onClick={() => jsonImportRef.current?.click()}
                  >
                    Import JSON
                  </button>
                  <input
                    ref={jsonImportRef}
                    type="file"
                    accept=".json,application/json"
                    style={{ display: 'none' }}
                    onChange={(e) => void handleImportJsonFile(e)}
                  />
                </div>
              </div>
            </>
          )}

          {/* ── 5. UPDATES ─────────────────────────────────────────────── */}
          {activeTab === 'updates' && (
            <>
              <h2 className="settings-group-heading">Application Updates</h2>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label num">
                    Lapwork v{installedVersion}
                  </span>
                  <span className="settings-row-help">
                    {updateState.platform === 'windows'
                      ? 'Windows Desktop'
                      : updateState.platform === 'android'
                        ? 'Android'
                        : 'Web'}{' '}
                    · GitHub Releases
                  </span>
                </div>
                <div className="settings-row-control">
                  {updateState.status === 'ready' && (
                    <button
                      type="button"
                      className="btn-primary-sm"
                      onClick={async () => {
                        const res = await installReadyUpdate();
                        if (!res.ok && res.message) {
                          showToast(res.message, 'info');
                        }
                      }}
                    >
                      {updateState.platform === 'android'
                        ? 'Install Update'
                        : 'Restart to Update'}
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn-outline-sm"
                    disabled={
                      updateState.status === 'checking' ||
                      updateState.status === 'downloading'
                    }
                    onClick={() => void checkForUpdates(true)}
                  >
                    {updateState.status === 'checking'
                      ? 'Checking…'
                      : updateState.status === 'downloading'
                        ? `Downloading ${updateState.percent ?? 0}%`
                        : 'Check for updates'}
                  </button>
                </div>
              </div>

              <div className="settings-row">
                <div className="settings-row-info">
                  <span className="settings-row-label">Status</span>
                  <span className="settings-row-help">
                    {updateState.status === 'checking'
                      ? 'Checking GitHub Releases…'
                      : updateState.status === 'downloading'
                        ? `Downloading v${updateState.version ?? ''} in background… ${updateState.percent ?? 0}%`
                        : updateState.status === 'ready'
                          ? `Lapwork v${updateState.version} downloaded and ready (installs automatically on quit).`
                          : updateState.status === 'up-to-date'
                            ? `Up to date (v${installedVersion}).`
                            : updateState.status === 'error'
                              ? updateState.error || 'Could not check for updates.'
                              : 'Updates download quietly in the background.'}
                  </span>
                  {updateState.status === 'downloading' && (
                    <div className="update-thin-bar">
                      <div
                        className="update-thin-bar-fill"
                        style={{ width: `${updateState.percent ?? 0}%` }}
                      />
                    </div>
                  )}
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default Settings;
