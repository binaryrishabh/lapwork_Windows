import React, { useEffect, useState } from 'react';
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
  useStudyStore,
} from './store/useStudyStore';
import { getLocalDateKey, type PomodoroPresetId, type StudySession, type TimerMode } from './types/study';
import {
  POMODORO_LIMITS,
  POMODORO_PRESETS,
  POMODORO_PRESET_ORDER,
} from './utils/pomodoro';
import {
  MICRO_BREAK_DURATION_OPTIONS,
  MICRO_BREAK_INTERVAL_OPTIONS,
} from './utils/microBreaks';
import type {
  GeminiApiKeyPoolEntryPayload,
  GeminiConfigPayload,
  IdleNudgeLiveStatusPayload,
  StagingStatusSnapshot,
} from './types/global';
import { formatDateIST } from './utils/gateStagingPayload';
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
import {
  IconCheck,
  IconChevronDown,
  IconDatabase,
  IconDownload,
  IconMic,
  IconMoon,
  IconSettings,
  IconSun,
  IconTarget,
} from './Components/icons';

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
  const deviceId = useStudyStore((s) => s.deviceId);
  const sheetsSyncStatus = useStudyStore((s) => s.sheetsSyncStatus);
  const lastSheetsSyncAt = useStudyStore((s) => s.lastSheetsSyncAt);
  const lastSheetsSyncError = useStudyStore((s) => s.lastSheetsSyncError);
  const pendingSheetDates = useStudyStore((s) => s.pendingSheetDates);

  const cloudSyncStatus = useStudyStore((s) => s.cloudSyncStatus);
  const cloudSyncError = useStudyStore((s) => s.cloudSyncError);
  const lastCloudSyncAt = useStudyStore((s) => s.lastCloudSyncAt);
  const voiceStatus = useStudyStore((s) => s.voiceStatus);
  const voiceWakeStage = useStudyStore((s) => s.voiceWakeStage);
  const timerMode = useStudyStore((s) => s.timerMode);
  const pomodoroConfig = useStudyStore((s) => s.pomodoroConfig);
  const microBreakConfig = useStudyStore((s) => s.microBreakConfig);
  const setTimerModeConfig = useStudyStore((s) => s.setTimerModeConfig);
  const setMicroBreakConfig = useStudyStore((s) => s.setMicroBreakConfig);
  const hybridVoiceState = useStudyStore((s) => s.hybridVoiceState);
  const voicePartialTranscript = useStudyStore((s) => s.voicePartialTranscript);
  const voiceModelProgress = useStudyStore((s) => s.voiceModelProgress);
  const voiceModelStatus = useStudyStore((s) => s.voiceModelStatus);
  const lastVoiceTranscript = useStudyStore((s) => s.lastVoiceTranscript);
  const lastVoiceConfidence = useStudyStore((s) => s.lastVoiceConfidence);
  const lastVoiceAction = useStudyStore((s) => s.lastVoiceAction);
  const voiceError = useStudyStore((s) => s.voiceError);

  const setSetting = useStudyStore((s) => s.setSetting);
  const chapters = useStudyStore((s) => s.chapters);
  const importSessions = useStudyStore((s) => s.importSessions);
  const importChapters = useStudyStore((s) => s.importChapters);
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
  const [wakeStartup, setWakeStartup] = useState(
    settings.voice_wake_on_startup === 'true',
  );
  const [closeToTray, setCloseToTray] = useState(
    settings.close_to_tray !== 'false',
  );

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
  const [geminiEditing, setGeminiEditing] = useState(false);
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
  const [voiceDrawerOpen, setVoiceDrawerOpen] = useState(false);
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

  // Sync & Data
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
  const [sheetsDrawerOpen, setSheetsDrawerOpen] = useState(false);
  const [legacySheetsExpanded, setLegacySheetsExpanded] = useState(() =>
    Boolean((settings.sheets_webhook_url ?? '').trim()),
  );

  // Nightly GATE CSE Auto-Log (Raw) Staging Push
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
  const [cloudDrawerOpen, setCloudDrawerOpen] = useState(false);
  const [transferDrawerOpen, setTransferDrawerOpen] = useState(false);
  const [setupPasteInput, setSetupPasteInput] = useState('');
  const [importingBundle, setImportingBundle] = useState(false);

  // Updates
  const [installedVersion, setInstalledVersion] = useState(() =>
    getEmbeddedAppVersion(),
  );
  const [updateState, setUpdateState] = useState<UpdateSnapshot>({
    status: 'idle',
    platform: getUpdatePlatform(),
  });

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
    if (settings.voice_wake_on_startup !== undefined) {
      setWakeStartup(settings.voice_wake_on_startup === 'true');
    }
    setAlwaysListen(settings.voice_auto_listen !== 'false');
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

  const totalStudyMs = sessions.reduce(
    (sum, s) => sum + (s.deletedAt ? 0 : Math.max(0, s.totalMs)),
    0,
  );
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
                if (settings.voice_gemini_model !== cfg.model) {
                  useStudyStore.setState((s) => ({
                    settings: {
                      ...s.settings,
                      voice_gemini_model: cfg.model,
                    },
                  }));
                }
              }
            }
          })
          .catch(() => {});
      }
      void window.electronAPI
        ?.appGetWakeStartup?.()
        .then((res) => {
          if (active && typeof res?.enabled === 'boolean') {
            setWakeStartup(res.enabled);
          }
        })
        .catch(() => {});
    }

    let nudgePollTimer: number | null = null;
    if (hasDesktopAutomation) {
      void refreshPresenceModelStatus();
      const pollNudgeStatus = () => {
        if (window.electronAPI?.appGetIdleNudgeStatus) {
          void window.electronAPI
            .appGetIdleNudgeStatus()
            .then((res) => {
              if (!active || !res) return;
              setNudgeLiveStatus(res);
              setNudgeEnabled(res.enabled);
              setNudgeRepeatMins(String(res.repeatMinutes));
              setNudgeSnoozedUntilMs(res.snoozedUntilMs || 0);
            })
            .catch(() => {});
        } else {
          void window.electronAPI
            ?.appGetIdleNudgeConfig?.()
            .then((res) => {
              if (!active || !res) return;
              setNudgeEnabled(res.config.enabled);
              setNudgeRepeatMins(String(res.config.repeatMinutes));
              setNudgeSnoozedUntilMs(res.snoozedUntilMs || 0);
            })
            .catch(() => {});
        }
      };
      pollNudgeStatus();
      nudgePollTimer = window.setInterval(pollNudgeStatus, 5000);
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

    return () => {
      active = false;
      if (nudgePollTimer !== null) {
        window.clearInterval(nudgePollTimer);
      }
      unsubStaging?.();
      navigator.mediaDevices?.removeEventListener?.(
        'devicechange',
        loadMediaDevices,
      );
    };
  }, [
    hasDesktopVosk,
    hasDesktopAutomation,
    refreshVoiceModelStatus,
    refreshPresenceModelStatus,
    voiceStatus,
  ]);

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
    showToast('Focus targets saved', 'success');
  };

  const handleToggleCloseToTray = async (checked: boolean) => {
    setCloseToTray(checked);
    await setSetting('close_to_tray', String(checked));
    const api =
      typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api?.appSetCloseToTray) {
      await api.appSetCloseToTray(checked);
    }
    showToast(
      checked
        ? 'Lapwork will keep running in System Tray on close'
        : 'Window close button will confirm & exit Lapwork',
      'success',
    );
  };

  const handleToggleWakeStartup = async (checked: boolean) => {
    setWakeStartup(checked);
    await setSetting('voice_wake_on_startup', String(checked));
    const api =
      typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api?.appSetWakeStartup) {
      const res = await api.appSetWakeStartup(checked);
      if (!res.ok) {
        showToast(res.error || 'Could not update Windows startup setting', 'error');
        return;
      }
    }
    showToast(
      checked
        ? 'Windows startup enabled'
        : 'Windows startup disabled',
      'success',
    );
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

  const handleMicChange = async (nextId: string) => {
    setSelectedMicId(nextId);
    await setSetting('voice_mic_device_id', nextId);
    if (voiceStatus === 'listening') {
      await startVoiceListening();
    }
  };

  const handleMicSensitivityChange = async (
    nextSens: 'normal' | 'high' | 'max',
  ) => {
    setMicSensitivity(nextSens);
    await setSetting('voice_mic_sensitivity', nextSens);
    if (!hasDesktopHybrid && voiceStatus === 'listening') {
      await startVoiceListening();
    }
  };

  const handleAwakeSecondsChange = async (nextVal: string) => {
    setAwakeSeconds(nextVal);
    await setSetting('voice_awake_seconds', nextVal);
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

  const handleModelAction = async (redownload: boolean) => {
    if (modelBusy) return;
    setModelBusy(true);
    try {
      if (redownload) {
        await deleteVoiceModel();
      }
      const res = await prepareVoiceModel();
      await refreshHybridVoiceState();
      if (res.ok) {
        showToast('Offline en-IN speech model is ready', 'success');
      } else {
        showToast(res.error || 'Failed to download en-IN speech model', 'error');
      }
    } finally {
      setModelBusy(false);
    }
  };

  const handleDeleteVoiceModel = async () => {
    if (modelBusy) return;
    setModelBusy(true);
    try {
      await deleteVoiceModel();
      await refreshHybridVoiceState();
      showToast('Cached en-IN voice model removed', 'info');
    } finally {
      setModelBusy(false);
    }
  };

  const handleEngineModeChange = async (nextMode: VoiceEngineMode) => {
    setVoiceEngineMode(nextMode);
    await setSetting('voice_engine_mode', nextMode);
    await refreshHybridVoiceState();
  };

  const handleSaveGeminiConfig = async () => {
    const api = window.electronAPI;
    if (!api?.voiceSetGeminiConfig || geminiBusy) return;
    setGeminiBusy(true);
    setGeminiTestStatus(null);
    const cleanedInputModel =
      geminiModel.trim().replace(/^models\//i, '').trim() ||
      DEFAULT_GEMINI_MODEL_ID;
    try {
      const nextCfg = await api.voiceSetGeminiConfig({
        ...(geminiKeyInput.trim() ? { apiKey: geminiKeyInput.trim() } : {}),
        model: cleanedInputModel,
      });
      setGeminiConfig(nextCfg);
      setGeminiModel(nextCfg.model);
      setIsCustomGeminiModel(!isGeminiPresetModel(nextCfg.model));
      setGeminiKeyInput('');
      if (nextCfg.configured) {
        setGeminiEditing(false);
      }
      const nextPool = await api.voiceGetApiKeyPool?.();
      if (Array.isArray(nextPool)) {
        setGeminiKeyPool(nextPool);
      }
      await setSetting('voice_gemini_model', nextCfg.model);
      await refreshHybridVoiceState();
      showToast(
        geminiKeyInput.trim()
          ? `Gemini key & model (${nextCfg.model}) saved`
          : `Gemini model updated to ${nextCfg.model}`,
        'success',
      );
    } catch (err: any) {
      showToast(err?.message || 'Failed to save Gemini config', 'error');
    } finally {
      setGeminiBusy(false);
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
      if (Array.isArray(res.pool)) {
        setGeminiKeyPool(res.pool);
      }
      if (res.config) {
        setGeminiConfig(res.config);
      }
      if (res.ok) {
        setNewPoolKeyInput('');
        setNewPoolKeyLabel('');
        await refreshHybridVoiceState();
        showToast('API key added to Gemini rotation pool', 'success');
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
    setGeminiTestStatus(null);
    try {
      const res = await api.voiceRemoveApiKey({ id });
      if (Array.isArray(res.pool)) {
        setGeminiKeyPool(res.pool);
      }
      if (res.config) {
        setGeminiConfig(res.config);
      }
      await refreshHybridVoiceState();
      showToast('Removed API key from pool', 'info');
    } finally {
      setGeminiBusy(false);
    }
  };

  const handleResetKeyCooldowns = async () => {
    const api = window.electronAPI;
    if (!api?.voiceResetKeyCooldowns || geminiBusy) return;
    setGeminiBusy(true);
    try {
      const pool = await api.voiceResetKeyCooldowns();
      if (Array.isArray(pool)) {
        setGeminiKeyPool(pool);
      }
      await refreshHybridVoiceState();
      showToast('Cleared quota cooldowns for all keys', 'info');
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

  const handleClearGeminiKey = async () => {
    const api = window.electronAPI;
    if (!api?.voiceClearGeminiKey || geminiBusy) return;
    setGeminiBusy(true);
    setGeminiTestStatus(null);
    try {
      const nextCfg = await api.voiceClearGeminiKey();
      setGeminiConfig(nextCfg);
      setGeminiKeyPool([]);
      setGeminiKeyInput('');
      setGeminiEditing(true);
      await refreshHybridVoiceState();
      showToast('Gemini API key cleared', 'info');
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
        const epLabel =
          res.endpointMode === 'vertex_express'
            ? 'Vertex Express'
            : 'Developer API';
        const msg = `Connected (${res.model} · ${epLabel}) in ${res.latencyMs ?? 0}ms`;
        setGeminiTestStatus({ ok: true, text: msg });
        showToast(msg, 'success');
      } else {
        const msg = `${res.errorCode || 'ERROR'}: ${res.error || 'Connection failed'}`;
        setGeminiTestStatus({ ok: false, text: msg });
        showToast(msg, 'error');
      }
      const nextPool = await api.voiceGetApiKeyPool?.();
      if (Array.isArray(nextPool)) {
        setGeminiKeyPool(nextPool);
      }
    } finally {
      setGeminiBusy(false);
    }
  };

  const handlePrepareSilero = async (redownload: boolean) => {
    const api = window.electronAPI;
    if (!api?.voicePrepareSilero || sileroBusy) return;
    setSileroBusy(true);
    try {
      if (redownload) {
        await api.voiceDeleteSilero?.();
      }
      const res = await api.voicePrepareSilero();
      await refreshHybridVoiceState();
      if (res.ok) {
        showToast('Silero VAD v5 model (~2.3 MB) is ready', 'success');
      } else {
        showToast(res.error || 'Failed to download Silero VAD', 'error');
      }
    } finally {
      setSileroBusy(false);
    }
  };

  const handleDeleteSilero = async () => {
    const api = window.electronAPI;
    if (!api?.voiceDeleteSilero || sileroBusy) return;
    setSileroBusy(true);
    try {
      await api.voiceDeleteSilero();
      await refreshHybridVoiceState();
      showToast('Silero VAD cache removed', 'info');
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
      if (redownload) {
        await api.voiceDeleteWhisper?.();
      }
      const res = await api.voicePrepareWhisper();
      useStudyStore.setState({ voiceModelProgress: null });
      await refreshHybridVoiceState();
      if (res.ok) {
        showToast('Offline Whisper backup (~80 MB) is ready', 'success');
      } else {
        showToast(res.error || 'Failed to download Whisper backup', 'error');
      }
    } finally {
      unsub?.();
      setWhisperBusy(false);
    }
  };

  const handleDeleteWhisper = async () => {
    const api = window.electronAPI;
    if (!api?.voiceDeleteWhisper || whisperBusy) return;
    setWhisperBusy(true);
    try {
      await api.voiceDeleteWhisper();
      await refreshHybridVoiceState();
      showToast('Offline Whisper backup removed', 'info');
    } finally {
      setWhisperBusy(false);
    }
  };

  const handlePresenceModelAction = async (redownload: boolean) => {
    if (presenceModelBusy) return;
    setPresenceModelBusy(true);
    try {
      if (redownload) {
        await deletePresenceModel();
      }
      const res = await preparePresenceModel();
      if (res.ok) {
        showToast('Offline pose detection model (~5.5 MB) is ready', 'success');
      } else {
        showToast(res.error || 'Failed to download pose detection model', 'error');
      }
    } finally {
      setPresenceModelBusy(false);
    }
  };

  const handleDeletePresenceModel = async () => {
    if (presenceModelBusy) return;
    setPresenceModelBusy(true);
    try {
      await deletePresenceModel();
      showToast('Cached pose detection model removed', 'info');
    } finally {
      setPresenceModelBusy(false);
    }
  };

  const handleTogglePresenceEnabled = async (checked: boolean) => {
    setPresenceEnabled(checked);
    await setSetting('presence_auto_pause_enabled', String(checked));
    if (checked && !presenceModelStatus?.ready) {
      await handlePresenceModelAction(false);
    } else {
      showToast(
        checked
          ? 'Camera auto-pause enabled while timer runs'
          : 'Camera auto-pause disabled',
        'success',
      );
    }
  };

  const handlePresenceGraceChange = async (val: string) => {
    setPresenceGrace(val);
    await setSetting('presence_grace_seconds', val);
  };

  const handleCameraChange = async (val: string) => {
    setSelectedCameraId(val);
    await setSetting('presence_camera_device_id', val);
  };

  const refreshNudgeLiveStatus = async () => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api?.appGetIdleNudgeStatus) {
      try {
        const res = await api.appGetIdleNudgeStatus();
        setNudgeLiveStatus(res);
        setNudgeSnoozedUntilMs(res.snoozedUntilMs || 0);
      } catch {}
    }
  };

  const handleToggleIdleNudge = async (checked: boolean) => {
    setNudgeEnabled(checked);
    await setSetting('idle_nudge_enabled', String(checked));
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api?.appSetIdleNudgeConfig) {
      const res = await api.appSetIdleNudgeConfig({ enabled: checked });
      setNudgeSnoozedUntilMs(res.snoozedUntilMs || 0);
    }
    await refreshNudgeLiveStatus();
    showToast(
      checked ? 'Smart Idle Blink Nudge enabled' : 'Smart Idle Blink Nudge paused',
      'success',
    );
  };

  const handleIdleNudgeRepeatChange = async (val: string) => {
    setNudgeRepeatMins(val);
    await setSetting('idle_nudge_repeat_minutes', val);
    const num = Number(val);
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (api?.appSetIdleNudgeConfig && Number.isFinite(num)) {
      await api.appSetIdleNudgeConfig({ repeatMinutes: num });
    }
    await refreshNudgeLiveStatus();
  };

  const handleTestBlinkNow = async () => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.testIdleNudgeNow) return;
    await api.testIdleNudgeNow();
    await refreshNudgeLiveStatus();
    showToast('Previewing 10-second idle blink nudge (mini-window)', 'info');
  };

  const handleClearNudgeSnooze = async () => {
    const api = typeof window !== 'undefined' ? window.electronAPI : undefined;
    if (!api?.clearIdleNudgeSnooze) return;
    await api.clearIdleNudgeSnooze();
    setNudgeSnoozedUntilMs(0);
    await refreshNudgeLiveStatus();
    showToast('Idle nudge snooze cleared', 'success');
  };

  const handleRunVoiceTestPhrase = async () => {
    const phrase = voiceTestPhrase.trim();
    if (!phrase) return;
    const { command, result } = await processVoiceTranscript(phrase, {
      ignoreEchoSuppression: true,
    });
    setVoiceTestOutput(
      command.type === 'ignored'
        ? `Ignored (${command.reason})`
        : `Parsed: ${command.type} -> ${result.toastMessage || result.feedbackText || 'OK'}`,
    );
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
      showToast('Setup code copied — paste on your other device!', 'success');
    } catch {
      setSetupPasteInput(code);
      showToast('Clipboard blocked — copy code from the input box below', 'info');
    }
  };

  const handleImportSetupBundle = async (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = parseSetupBundle(setupPasteInput);
    if (!parsed) {
      showToast('Invalid setup code (must start with LAPWORK_CFG_V1:)', 'error');
      return;
    }

    const entries = Object.entries(parsed);
    if (entries.length === 0) {
      showToast('Setup code contained no valid settings', 'error');
      return;
    }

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
      showToast(
        `Imported ${entries.length} settings${parsed.firebase_sync_enabled === 'true' ? ' & connected Cloud Sync' : ''}!`,
        'success',
      );
    } finally {
      setImportingBundle(false);
    }
  };

  const persistSheetsInputs = async () => {
    await setSetting('sheets_webhook_url', sheetsUrl.trim());
    await setSetting('sheets_webhook_secret', sheetsSecret);
    await setSetting('sheets_auto_sync', String(sheetsAutoSync));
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
    if (!window.electronAPI?.stagingSaveSecret) return;
    setStagingBusyAction('secret');
    try {
      const res = await window.electronAPI.stagingSaveSecret(
        stagingSecretInput.trim(),
      );
      setStagingHasSecret(Boolean(res?.hasSecret));
      setStagingSecretInput('');
      showToast(
        res?.hasSecret
          ? 'Staging secret saved securely in local safeStorage'
          : 'Staging secret cleared',
        res?.hasSecret ? 'success' : 'info',
      );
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
      if (res?.ok && res.pong) {
        showToast('GATE CSE Auto-Log webhook connected (pong ok)!', 'success');
      } else {
        showToast(res?.error || 'Staging webhook test failed', 'error');
      }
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
          `Pushed ${count} saved session${count === 1 ? '' : 's'} for ${res.date || target}${
            res.activeSessionRunning ? ' (active timer left running)' : ''
          }`,
          'success',
        );
      } else {
        showToast(res?.error || 'Staging push failed', 'error');
      }
    } finally {
      setStagingBusyAction(null);
    }
  };

  const handleSaveSheetsConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    await persistSheetsInputs();
    showToast('Google Sheets configuration saved', 'success');
  };

  const handleTestSheets = async () => {
    setSheetsBusyAction('test');
    try {
      await persistSheetsInputs();
      const res = await testSheetsConnection();
      if (res.ok) {
        showToast('Google Sheets webhook connected!', 'success');
      } else {
        showToast(res.error || 'Webhook test failed', 'error');
      }
    } finally {
      setSheetsBusyAction(null);
    }
  };

  const handleSyncToday = async () => {
    setSheetsBusyAction('today');
    try {
      await persistSheetsInputs();
      const res = await syncDateToSheetsNow(getLocalDateKey());
      if (res.ok) {
        showToast("Synced today's sessions to Google Sheets", 'success');
      } else {
        showToast(res.error || 'Sync today failed', 'error');
      }
    } finally {
      setSheetsBusyAction(null);
    }
  };

  const handleSyncWeek = async () => {
    setSheetsBusyAction('week');
    try {
      await persistSheetsInputs();
      const res = await syncRecentDaysToSheets(7);
      if (res.ok) {
        showToast('Synced last 7 days to Google Sheets', 'success');
      } else {
        showToast(res.error || '7-day sync failed', 'error');
      }
    } finally {
      setSheetsBusyAction(null);
    }
  };

  const persistFirebaseInputs = async (enabledOverride?: boolean) => {
    const enabled = enabledOverride ?? firebaseEnabled;
    await setSetting('firebase_sync_enabled', String(enabled));
    await setSetting('firebase_room_id', firebaseRoomId.trim());
    await setSetting('firebase_config_json', firebaseConfig.trim());
  };

  const handleToggleFirebaseEnabled = async (checked: boolean) => {
    setFirebaseEnabled(checked);
    await persistFirebaseInputs(checked);
    if (checked) {
      await connectCloudSync();
    } else {
      await disconnectCloudSync();
    }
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

  const handleGenerateRoomKey = () => {
    const generated = generateSyncRoomId();
    setFirebaseRoomId(generated);
    setShowRoomKey(true);
    showToast('Generated new high-entropy Sync Room Key', 'info');
  };

  const handleCopyRoomKey = async () => {
    const key = firebaseRoomId.trim();
    if (!key) return;
    try {
      await navigator.clipboard.writeText(key);
      showToast('Sync Room Key copied to clipboard', 'success');
    } catch {
      showToast('Copy failed — reveal key and copy manually', 'error');
    }
  };

  const handleTestCloudSync = async () => {
    setCloudBusyAction('test');
    try {
      await persistFirebaseInputs();
      const res = await testCloudSyncConnection();
      if (res.ok) {
        showToast('Firestore connection verified!', 'success');
      } else {
        showToast(res.error || 'Firestore test failed', 'error');
      }
    } finally {
      setCloudBusyAction(null);
    }
  };

  const handleSyncCloudNow = async () => {
    setCloudBusyAction('sync');
    try {
      await persistFirebaseInputs();
      const res = await syncNowWithCloud();
      if (res.ok) {
        showToast('Cloud sync completed', 'success');
      } else {
        showToast(res.error || 'Cloud sync failed', 'error');
      }
    } finally {
      setCloudBusyAction(null);
    }
  };

  const handlePullFullHistory = async () => {
    setCloudBusyAction('pull');
    try {
      await persistFirebaseInputs();
      const res = await pullFullCloudHistory();
      if (res.ok) {
        showToast(
          `Pulled cloud history (${res.count ?? 0} update${res.count === 1 ? '' : 's'} merged)`,
          'success',
        );
      } else {
        showToast(res.error || 'Full history pull failed', 'error');
      }
    } finally {
      setCloudBusyAction(null);
    }
  };

  const handleExportJson = () => {
    const dateKey = getLocalDateKey();
    const active = sessions.filter((s) => !s.deletedAt);
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      sessions: active,
      chapters,
    };
    downloadBlobFile(
      `lapwork-sessions-${dateKey}.json`,
      JSON.stringify(payload, null, 2),
      'application/json;charset=utf-8',
    );
    showToast(
      `Exported ${active.length} sessions & ${chapters.length} chapters to JSON`,
      'success',
    );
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

  const jsonImportRef = React.useRef<HTMLInputElement>(null);

  const handleImportJsonFile = async (
    e: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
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
      const importedChapCount = Array.isArray(parsed?.chapters)
        ? await importChapters(parsed.chapters)
        : 0;
      showToast(
        importedChapCount > 0
          ? `Imported ${imported} session${imported === 1 ? '' : 's'} & ${importedChapCount} chapters`
          : `Imported ${imported} session${imported === 1 ? '' : 's'}`,
        'success',
      );
    } catch {
      showToast('Could not parse JSON backup file', 'error');
    }
  };

  const isSheetsBusy =
    sheetsBusyAction !== null || sheetsSyncStatus === 'syncing';
  const isCloudBusy = cloudBusyAction !== null;

  const cloudStatusLabel =
    cloudSyncStatus === 'connected'
      ? 'Connected'
      : cloudSyncStatus === 'connecting'
        ? 'Connecting…'
        : cloudSyncStatus === 'offline'
          ? 'Offline'
          : cloudSyncStatus === 'error'
            ? 'Error'
            : 'Not Configured';

  return (
    <div className="page-container settings-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Quiet Precision Studio preferences, voice controls, focus automation, and sync
          </p>
        </div>
      </header>

      <div className="settings-shell">
        <nav className="settings-nav" aria-label="Settings categories">
          {SETTINGS_TABS.map((tab) => {
            const showDot =
              (tab.id === 'voice' && voiceStatus === 'listening') ||
              (tab.id === 'guard' &&
                (presenceStatus === 'watching' || nudgeEnabled)) ||
              (tab.id === 'updates' && updateState.status === 'ready');

            return (
              <button
                key={tab.id}
                type="button"
                className={`settings-nav-item ${activeTab === tab.id ? 'active' : ''}`}
                onClick={() => selectTab(tab.id)}
              >
                <span>{tab.label}</span>
                {showDot && <span className="settings-nav-badge" aria-hidden="true" />}
              </button>
            );
          })}
        </nav>

        <div className="settings-pane">
          {/* ── 1. GENERAL ────────────────────────────────────────────────── */}
          {activeTab === 'general' && (
            <>
              <form className="surface-card settings-card" onSubmit={saveTargets}>
                <div className="settings-card-header">
                  <div>
                    <h2 className="card-heading">
                      <IconTarget
                        size={16}
                        style={{ color: 'var(--accent-running)' }}
                      />{' '}
                      Daily Focus Goals
                    </h2>
                    <p className="card-subheading">
                      Powers the chronograph goal ring and Analytics adherence
                    </p>
                  </div>
                </div>

                <div className="settings-form-row two-col">
                  <label className="settings-field">
                    <span>Weekday Goal (hours)</span>
                    <input
                      type="number"
                      min={0.5}
                      max={24}
                      step={0.5}
                      className="input-field mono"
                      value={weekdayGoal}
                      onChange={(e) => setWeekdayGoal(e.target.value)}
                    />
                  </label>

                  <label className="settings-field">
                    <span>Weekend Goal (hours)</span>
                    <input
                      type="number"
                      min={0.5}
                      max={24}
                      step={0.5}
                      className="input-field mono"
                      value={weekendGoal}
                      onChange={(e) => setWeekendGoal(e.target.value)}
                    />
                  </label>
                </div>

                <div className="settings-actions">
                  <button type="submit" className="btn btn-sm btn-running">
                    Save Goals
                  </button>
                </div>
              </form>

              <section className="surface-card settings-card">
                <div className="settings-card-header">
                  <div>
                    <h2 className="card-heading">Appearance</h2>
                    <p className="card-subheading">
                      Switch between Obsidian-Slate dark studio and Crisp Daylight
                    </p>
                  </div>
                </div>

                <div className="theme-choice-grid">
                  <button
                    type="button"
                    className={`theme-choice-btn ${theme === 'dark' ? 'active' : ''}`}
                    onClick={() => setTheme('dark')}
                  >
                    <IconMoon size={16} />
                    <div>
                      <strong>Obsidian-Slate</strong>
                      <span>Calm dark focus studio</span>
                    </div>
                    {theme === 'dark' && (
                      <IconCheck size={15} className="choice-check" />
                    )}
                  </button>

                  <button
                    type="button"
                    className={`theme-choice-btn ${theme === 'light' ? 'active' : ''}`}
                    onClick={() => setTheme('light')}
                  >
                    <IconSun size={16} />
                    <div>
                      <strong>Crisp Daylight</strong>
                      <span>High-clarity paper light mode</span>
                    </div>
                    {theme === 'light' && (
                      <IconCheck size={15} className="choice-check" />
                    )}
                  </button>
                </div>
              </section>

              {hasDesktopVosk && (
                <section className="surface-card settings-card">
                  <div className="settings-card-header">
                    <div>
                      <h2 className="card-heading">
                        <IconSettings size={15} /> Windows Behavior
                      </h2>
                      <p className="card-subheading">
                        Background tray standby and silent login launch
                      </p>
                    </div>
                  </div>

                  <div className="settings-form-row">
                    <label className="settings-toggle-row">
                      <div>
                        <strong>Keep running in System Tray on Close</strong>
                        <span>
                          Closing hides Lapwork silently to the tray so voice commands keep working; right-click tray icon to Quit
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={closeToTray}
                        onChange={(e) =>
                          void handleToggleCloseToTray(e.target.checked)
                        }
                      />
                    </label>

                    <label className="settings-toggle-row">
                      <div>
                        <strong>Launch silently at Windows Startup</strong>
                        <span>
                          Starts in System Tray ready for &ldquo;Timer&rdquo; voice wake and smart nudges
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={wakeStartup}
                        onChange={(e) =>
                          void handleToggleWakeStartup(e.target.checked)
                        }
                      />
                    </label>
                  </div>
                </section>
              )}
            </>
          )}

          {/* ── 2. VOICE (Calm 2-Layer Layout) ──────────────────────────────── */}
          {activeTab === 'voice' && (
            <form className="surface-card settings-card" onSubmit={saveVoiceConfig}>
              <div className="settings-card-header">
                <div>
                  <h2 className="card-heading">
                    <IconMic size={16} style={{ color: 'var(--accent-primary)' }} />{' '}
                    Hands-Free Voice Control
                  </h2>
                  <p className="card-subheading">
                    {hasDesktopHybrid
                      ? 'Local Silero VAD + Gemini Audio AI with automatic Offline Backup · Ctrl+Shift+V'
                      : 'Voice control & spoken readouts'}
                  </p>
                </div>
                <span
                  className={`status-tag ${
                    voiceStatus === 'listening'
                      ? 'configured'
                      : voiceStatus === 'error'
                        ? 'error'
                        : ''
                  }`}
                >
                  {voiceStatus === 'listening'
                    ? hybridVoiceState.activeBackend === 'online-gemini'
                      ? `AI · ${voiceWakeStage === 'awake' ? 'Awake' : 'Standby'} · Offline RAM 0 MB`
                      : 'Offline Backup Active'
                    : voiceStatus === 'starting'
                      ? 'Starting…'
                      : voiceStatus === 'error'
                        ? 'Error'
                        : 'Off'}
                </span>
              </div>

              <div className="voice-card-stack">
                {/* Block 1: Single Always Listen toggle */}
                <label className="settings-toggle-row">
                  <div>
                    <strong>Always Listen on App Open</strong>
                    <span>
                      Keep hands-free standby listening ready automatically on launch and wake
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={alwaysListen}
                    onChange={(e) =>
                      void handleToggleAlwaysListen(e.target.checked)
                    }
                  />
                </label>

                {hasDesktopHybrid && (
                  <label className="settings-toggle-row">
                    <div>
                      <strong>Local Wake Gate (Zero API usage in Standby)</strong>
                      <span>
                        Detect &ldquo;Timer&rdquo; locally via offline Vosk before calling Gemini
                        {hybridVoiceState.localWakeGateNote
                          ? ` · ${hybridVoiceState.localWakeGateNote}`
                          : ''}
                      </span>
                    </div>
                    <input
                      type="checkbox"
                      checked={localWakeGate}
                      onChange={(e) =>
                        void handleToggleLocalWakeGate(e.target.checked)
                      }
                    />
                  </label>
                )}

                {/* Block 2: Gemini AI Key Pool & Model Setup */}
                {hasDesktopHybrid && (
                  <div className="voice-section-box">
                    <div className="voice-gemini-card-top">
                      <div>
                        <strong style={{ fontSize: 13 }}>
                          Gemini API Key Pool ({geminiKeyPool.length}/5) · {geminiConfig.model}
                        </strong>
                        <div
                          style={{
                            fontSize: 11.5,
                            color: 'var(--text-muted)',
                            marginTop: 2,
                          }}
                        >
                          Encrypted via Windows DPAPI · Auto-rotates on 429 quota limits
                        </div>
                      </div>
                      <div className="settings-actions" style={{ marginTop: 0, gap: 6 }}>
                        {geminiKeyPool.some((k) => k.status === 'cooldown') && (
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            disabled={geminiBusy}
                            onClick={() => void handleResetKeyCooldowns()}
                          >
                            Reset Cooldowns
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm btn-surface"
                          disabled={
                            geminiBusy ||
                            (geminiKeyPool.length === 0 &&
                              !geminiConfig.configured &&
                              !newPoolKeyInput.trim())
                          }
                          onClick={() => void handleTestGeminiConnection()}
                        >
                          {geminiBusy ? 'Testing…' : 'Test Active'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-surface"
                          onClick={() => setGeminiEditing((v) => !v)}
                        >
                          {geminiEditing ? 'Done' : 'Model'}
                        </button>
                      </div>
                    </div>

                    {geminiKeyPool.length > 0 && (
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 6,
                        }}
                      >
                        {geminiKeyPool.map((entry) => (
                          <div
                            key={entry.id}
                            style={{
                              display: 'flex',
                              alignItems: 'center',
                              justifyContent: 'space-between',
                              gap: 10,
                              padding: '7px 10px',
                              borderRadius: 8,
                              border: '1px solid var(--border-subtle)',
                              background: 'var(--bg-canvas)',
                            }}
                          >
                            <div
                              style={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 8,
                                flexWrap: 'wrap',
                                minWidth: 0,
                              }}
                            >
                              <strong style={{ fontSize: 12.5 }}>{entry.label}</strong>
                              <span
                                className="mono"
                                style={{ fontSize: 11.5, color: 'var(--text-muted)' }}
                              >
                                {entry.maskedKey}
                              </span>
                              <span
                                className={`status-tag ${
                                  entry.status === 'active'
                                    ? 'configured'
                                    : entry.status === 'cooldown'
                                      ? 'pending'
                                      : ''
                                }`}
                              >
                                {entry.status === 'active'
                                  ? 'Active'
                                  : entry.status === 'ready'
                                    ? 'Ready'
                                    : `Quota cooldown${
                                        entry.cooldownUntilMs
                                          ? ` · ${formatCooldownRemaining(entry.cooldownUntilMs)}`
                                          : ''
                                      }`}
                              </span>
                            </div>
                            <button
                              type="button"
                              className="btn btn-sm btn-ghost danger-text"
                              disabled={geminiBusy}
                              onClick={() => void handleRemovePoolKey(entry.id)}
                            >
                              Remove
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="settings-form-row two-col">
                      <label className="settings-field">
                        <span>+ Add API Key</span>
                        <input
                          type="password"
                          className="input-field mono"
                          value={newPoolKeyInput}
                          onChange={(e) => setNewPoolKeyInput(e.target.value)}
                          placeholder="Paste Gemini / AI Studio key (AIza... or AQ....)"
                        />
                      </label>
                      <label className="settings-field">
                        <span>Label (Optional)</span>
                        <div style={{ display: 'flex', gap: 6 }}>
                          <input
                            type="text"
                            className="input-field"
                            value={newPoolKeyLabel}
                            onChange={(e) => setNewPoolKeyLabel(e.target.value)}
                            placeholder={`Key ${geminiKeyPool.length + 1}`}
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-surface"
                            disabled={
                              geminiBusy ||
                              !newPoolKeyInput.trim() ||
                              geminiKeyPool.length >= 5
                            }
                            onClick={() => void handleAddPoolKey()}
                          >
                            Add Key
                          </button>
                        </div>
                      </label>
                    </div>

                    {geminiTestStatus && (
                      <span
                        className={`mono ${
                          geminiTestStatus.ok
                            ? 'tag-configured-text'
                            : 'sheets-error-inline'
                        }`}
                        style={{ fontSize: 11.5 }}
                      >
                        {geminiTestStatus.text}
                      </span>
                    )}

                    {geminiEditing && (
                      <div className="settings-form-row two-col" style={{ paddingTop: 4 }}>
                        <label className="settings-field">
                          <span>Gemini Model</span>
                          <select
                            className="input-field"
                            value={
                              isCustomGeminiModel ||
                              !isGeminiPresetModel(geminiModel)
                                ? GEMINI_CUSTOM_MODEL_OPTION
                                : geminiModel
                            }
                            onChange={(e) => {
                              const nextM = e.target.value;
                              if (nextM === GEMINI_CUSTOM_MODEL_OPTION) {
                                setIsCustomGeminiModel(true);
                                return;
                              }
                              setIsCustomGeminiModel(false);
                              setGeminiModel(nextM);
                              void window.electronAPI
                                ?.voiceSetGeminiConfig?.({ model: nextM })
                                .then((cfg) => {
                                  if (cfg) setGeminiConfig(cfg);
                                  return setSetting('voice_gemini_model', nextM);
                                })
                                .then(() => refreshHybridVoiceState());
                            }}
                          >
                            {GEMINI_MODEL_PRESETS.map((preset) => (
                              <option key={preset.id} value={preset.id}>
                                {preset.label}
                              </option>
                            ))}
                            <option value={GEMINI_CUSTOM_MODEL_OPTION}>
                              Custom model ID...
                            </option>
                          </select>
                          {(isCustomGeminiModel ||
                            !isGeminiPresetModel(geminiModel)) && (
                            <input
                              type="text"
                              className="input-field mono"
                              style={{ marginTop: 6 }}
                              value={geminiModel}
                              onChange={(e) => setGeminiModel(e.target.value)}
                              placeholder="e.g. gemini-3.5-flash-lite"
                            />
                          )}
                        </label>
                        <div className="settings-field" style={{ justifyContent: 'flex-end' }}>
                          <div className="settings-actions" style={{ marginTop: 0, gap: 8 }}>
                            <button
                              type="button"
                              className="btn btn-sm btn-surface"
                              disabled={geminiBusy}
                              onClick={() => void handleSaveGeminiConfig()}
                            >
                              {geminiBusy ? 'Saving…' : 'Save Model'}
                            </button>
                            {geminiConfig.configured && (
                              <button
                                type="button"
                                className="btn btn-sm btn-ghost danger-text"
                                disabled={geminiBusy}
                                onClick={() => void handleClearGeminiKey()}
                              >
                                Clear Pool
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {/* Block 3: Microphone + Responsive dB Live Mic Meter */}
                <div className="voice-section-box">
                  <label className="settings-field">
                    <span>Microphone</span>
                    <select
                      className="input-field"
                      value={selectedMicId}
                      onChange={(e) => void handleMicChange(e.target.value)}
                    >
                      <option value="">System Default Microphone</option>
                      {audioInputs.map((mic) => (
                        <option key={mic.deviceId} value={mic.deviceId}>
                          {mic.label}
                        </option>
                      ))}
                    </select>
                  </label>

                  {voiceStatus === 'listening' ? (
                    <div className="voice-tester-output mono">
                      <div className="voice-inline-meter-row">
                        <span>Mic</span>
                        <VoiceMicMeter wide showPercent />
                      </div>
                    </div>
                  ) : (
                    <span style={{ fontSize: 11.5, color: 'var(--text-muted)' }}>
                      Click Start Listening below to verify your live dB microphone level.
                    </span>
                  )}
                </div>

                {/* Single Collapsed Advanced & Offline Backup Drawer */}
                <div className={`settings-drawer ${voiceDrawerOpen ? 'open' : ''}`}>
                  <button
                    type="button"
                    className="settings-drawer-trigger"
                    onClick={() => setVoiceDrawerOpen((v) => !v)}
                  >
                    <span>Advanced &amp; Offline Backup</span>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                      <span
                        className={`status-tag ${
                          hybridVoiceState.inFailover
                            ? 'pending'
                            : hybridVoiceState.sileroReady &&
                                (hybridVoiceState.whisperReady || voiceModelStatus?.ready)
                              ? 'configured'
                              : ''
                        }`}
                      >
                        {voiceModelProgress && voiceModelProgress.stage !== 'ready'
                          ? `${voiceModelProgress.percent}%`
                          : hybridVoiceState.inFailover
                            ? 'Failover Active'
                            : voiceEngineMode === 'offline'
                              ? 'Offline Only'
                              : hybridVoiceState.whisperReady
                                ? 'Whisper Backup Ready'
                                : voiceModelStatus?.ready
                                  ? 'Vosk Ready'
                                  : 'Setup'}
                      </span>
                      <IconChevronDown size={14} className="settings-drawer-chevron" />
                    </span>
                  </button>

                  {voiceDrawerOpen && (
                    <div className="settings-drawer-body voice-model-stack">
                      {hasDesktopHybrid && (
                        <div className="settings-field">
                          <span>Voice Engine Mode</span>
                          <div className="voice-compact-segmented">
                            <button
                              type="button"
                              className={`voice-compact-seg-btn ${
                                voiceEngineMode === 'auto' ? 'active' : ''
                              }`}
                              onClick={() => void handleEngineModeChange('auto')}
                            >
                              Auto
                            </button>
                            <button
                              type="button"
                              className={`voice-compact-seg-btn ${
                                voiceEngineMode === 'offline' ? 'active' : ''
                              }`}
                              onClick={() => void handleEngineModeChange('offline')}
                            >
                              Offline Only
                            </button>
                            <button
                              type="button"
                              className={`voice-compact-seg-btn ${
                                voiceEngineMode === 'online' ? 'active' : ''
                              }`}
                              onClick={() => void handleEngineModeChange('online')}
                            >
                              Online Only
                            </button>
                          </div>
                        </div>
                      )}

                      <div className="settings-form-row two-col">
                        <label className="settings-field">
                          <span>Wake Word</span>
                          <input
                            type="text"
                            className="input-field"
                            value={wakeWord}
                            onChange={(e) => setWakeWord(e.target.value)}
                            placeholder="timer"
                          />
                        </label>

                        <label className="settings-field">
                          <span>Rolling Awake Window</span>
                          <select
                            className="input-field"
                            value={awakeSeconds}
                            onChange={(e) =>
                              void handleAwakeSecondsChange(e.target.value)
                            }
                          >
                            <option value="30">30 seconds (rolling)</option>
                            <option value="60">60 seconds (rolling · Default)</option>
                            <option value="180">3 minutes (rolling)</option>
                            <option value="0">Stay awake until &ldquo;Sleep&rdquo;</option>
                          </select>
                        </label>
                      </div>

                      {(hasDesktopHybrid || hasDesktopVosk) && (
                        <label className="settings-field">
                          <span>Mic Boost</span>
                          <select
                            className="input-field"
                            value={micSensitivity}
                            onChange={(e) =>
                              void handleMicSensitivityChange(
                                e.target.value === 'high' ||
                                  e.target.value === 'max'
                                  ? e.target.value
                                  : 'normal',
                              )
                            }
                          >
                            <option value="normal">Normal (1.0× — Recommended with Auto-Gain)</option>
                            <option value="high">High (1.25×)</option>
                            <option value="max">Max / Very Quiet Mic (1.5×)</option>
                          </select>
                        </label>
                      )}

                      <label className="settings-toggle-row">
                        <div>
                          <strong>Spoken TTS Confirmations</strong>
                          <span>Read back executed voice actions and totals aloud</span>
                        </div>
                        <input
                          type="checkbox"
                          checked={ttsEnabled}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setTtsEnabled(checked);
                            void setSetting('voice_tts_enabled', String(checked));
                          }}
                        />
                      </label>

                      {ttsEnabled && !isAndroidNative() && (
                        <div className="tts-config-group">
                          <div className="settings-form-row two-col">
                            <label className="settings-field">
                              <span>Speech Engine</span>
                              <select
                                className="input-field"
                                value={ttsEngine}
                                onChange={(e) => {
                                  const val: TtsEngineMode =
                                    e.target.value === 'system'
                                      ? 'system'
                                      : 'neural';
                                  setTtsEngine(val);
                                  void setSetting('tts_engine', val);
                                }}
                              >
                                <option value="neural">
                                  Indian Neural AI (Warm · Auto Fallback)
                                </option>
                                <option value="system">
                                  System Web Speech (100% Offline)
                                </option>
                              </select>
                            </label>

                            <label className="settings-field">
                              <span>Reply Language</span>
                              <select
                                className="input-field"
                                value={ttsReplyLang}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  const next: TtsReplyLanguage =
                                    v === 'hindi' || v === 'english'
                                      ? v
                                      : 'auto';
                                  setTtsReplyLang(next);
                                  void setSetting('tts_reply_language', next);
                                }}
                              >
                                <option value="auto">Auto (Match Speech)</option>
                                <option value="hindi">Hindi / Hinglish</option>
                                <option value="english">English</option>
                              </select>
                            </label>
                          </div>

                          <div className="settings-form-row two-col">
                            <label className="settings-field">
                              <span>Indian Neural Voice</span>
                              <select
                                className="input-field"
                                value={ttsVoice}
                                onChange={(e) => {
                                  const val = e.target.value as NeuralTtsVoiceId;
                                  setTtsVoice(val);
                                  void setSetting('tts_voice', val);
                                }}
                              >
                                {NEURAL_TTS_VOICE_OPTIONS.map((v) => (
                                  <option key={v.id} value={v.id}>
                                    {v.label}
                                  </option>
                                ))}
                              </select>
                            </label>

                            <label className="settings-field">
                              <span>Speech Speed ({ttsRate.toFixed(2)}×)</span>
                              <div className="tts-rate-row">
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
                                <button
                                  type="button"
                                  className="btn btn-sm btn-surface"
                                  onClick={() => {
                                    const sampleText =
                                      ttsReplyLang === 'english' ||
                                      ttsVoice.startsWith('en-')
                                        ? 'Session started. Stay focused.'
                                        : 'सेशन शुरू हो गया है, पूरा फोकस रखें।';
                                    speakFeedback(
                                      sampleText,
                                      true,
                                      Date.now(),
                                      undefined,
                                      undefined,
                                      {
                                        engine: ttsEngine,
                                        voice: ttsVoice,
                                        rate: ttsRate,
                                      },
                                    );
                                  }}
                                >
                                  Test Voice
                                </button>
                              </div>
                            </label>
                          </div>
                        </div>
                      )}

                      {(hasDesktopHybrid || hasDesktopVosk) && (
                        <>
                          {hasDesktopHybrid && (
                            <>
                              <div className="voice-model-row">
                                <div className="voice-model-header">
                                  <div className="voice-model-meta">
                                    <strong>Silero Neural VAD v5 (~2.3 MB)</strong>
                                    <span className="mono">
                                      {voiceModelProgress?.target === 'silero' &&
                                      voiceModelProgress.stage !== 'ready'
                                        ? `Downloading… ${voiceModelProgress.percent}%`
                                        : hybridVoiceState.sileroReady
                                          ? 'Cached · Local mic speech gate'
                                          : 'Not downloaded (auto-downloads on start)'}
                                    </span>
                                  </div>
                                  <div className="settings-actions" style={{ marginTop: 0, gap: 6 }}>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-surface"
                                      disabled={sileroBusy}
                                      onClick={() =>
                                        void handlePrepareSilero(
                                          Boolean(hybridVoiceState.sileroReady),
                                        )
                                      }
                                    >
                                      {sileroBusy
                                        ? 'Working…'
                                        : hybridVoiceState.sileroReady
                                          ? 'Re-download'
                                          : 'Download'}
                                    </button>
                                    {hybridVoiceState.sileroReady && (
                                      <button
                                        type="button"
                                        className="btn btn-sm btn-ghost danger-text"
                                        disabled={sileroBusy}
                                        onClick={() => void handleDeleteSilero()}
                                      >
                                        Delete
                                      </button>
                                    )}
                                  </div>
                                </div>
                                {voiceModelProgress?.target === 'silero' &&
                                  voiceModelProgress.stage !== 'ready' && (
                                    <div className="voice-model-progress">
                                      <div
                                        className="voice-model-progress-fill"
                                        style={{ width: `${voiceModelProgress.percent}%` }}
                                      />
                                    </div>
                                  )}
                              </div>

                              <div className="voice-model-row">
                                <div className="voice-model-header">
                                  <div className="voice-model-meta">
                                    <strong>Offline Whisper Backup (~80 MB)</strong>
                                    <span className="mono">
                                      {voiceModelProgress?.target === 'whisper' &&
                                      voiceModelProgress.stage !== 'ready'
                                        ? `Downloading… ${voiceModelProgress.percent}% (${voiceModelProgress.downloadedMb}/${voiceModelProgress.totalMb} MB)`
                                        : hybridVoiceState.whisperReady
                                          ? `Cached · RAM: ${
                                              hybridVoiceState.offlineRamState === 'loaded'
                                                ? 'Loaded'
                                                : '0 MB Unloaded'
                                            }`
                                          : 'Not downloaded · Lazy loads only during failover'}
                                    </span>
                                  </div>
                                  <div className="settings-actions" style={{ marginTop: 0, gap: 6 }}>
                                    <button
                                      type="button"
                                      className="btn btn-sm btn-surface"
                                      disabled={whisperBusy}
                                      onClick={() =>
                                        void handlePrepareWhisper(
                                          Boolean(hybridVoiceState.whisperReady),
                                        )
                                      }
                                    >
                                      {whisperBusy
                                        ? 'Working…'
                                        : hybridVoiceState.whisperReady
                                          ? 'Re-download'
                                          : 'Download'}
                                    </button>
                                    {hybridVoiceState.whisperReady && (
                                      <button
                                        type="button"
                                        className="btn btn-sm btn-ghost danger-text"
                                        disabled={whisperBusy}
                                        onClick={() => void handleDeleteWhisper()}
                                      >
                                        Delete
                                      </button>
                                    )}
                                  </div>
                                </div>
                                {voiceModelProgress?.target === 'whisper' &&
                                  voiceModelProgress.stage !== 'ready' && (
                                    <div className="voice-model-progress">
                                      <div
                                        className="voice-model-progress-fill"
                                        style={{ width: `${voiceModelProgress.percent}%` }}
                                      />
                                    </div>
                                  )}
                              </div>
                            </>
                          )}

                          <div className="voice-model-row">
                            <div className="voice-model-header">
                              <div className="voice-model-meta">
                                <strong>Vosk en-IN Backup (~37 MB)</strong>
                                <span className="mono">
                                  {(!voiceModelProgress?.target ||
                                    voiceModelProgress.target === 'vosk') &&
                                  voiceModelProgress &&
                                  voiceModelProgress.stage !== 'ready'
                                    ? voiceModelProgress.stage === 'preparing'
                                      ? `Extracting archive… ${voiceModelProgress.percent}%`
                                      : `Downloading… ${voiceModelProgress.percent}% (${voiceModelProgress.downloadedMb}/${voiceModelProgress.totalMb} MB)`
                                    : voiceModelStatus?.ready
                                      ? `Cached · ${voiceModelStatus.sizeMb} MB`
                                      : 'Not downloaded (~37 MB)'}
                                </span>
                              </div>
                              <div className="settings-actions" style={{ marginTop: 0, gap: 6 }}>
                                <button
                                  type="button"
                                  className="btn btn-sm btn-surface"
                                  disabled={modelBusy || voiceStatus === 'starting'}
                                  onClick={() =>
                                    void handleModelAction(Boolean(voiceModelStatus?.ready))
                                  }
                                >
                                  {modelBusy
                                    ? 'Working…'
                                    : voiceModelStatus?.ready
                                      ? 'Re-download'
                                      : 'Download'}
                                </button>
                                {voiceModelStatus?.ready && (
                                  <button
                                    type="button"
                                    className="btn btn-sm btn-ghost danger-text"
                                    disabled={modelBusy || voiceStatus === 'starting'}
                                    onClick={() => void handleDeleteVoiceModel()}
                                  >
                                    Delete
                                  </button>
                                )}
                              </div>
                            </div>
                            {(!voiceModelProgress?.target ||
                              voiceModelProgress.target === 'vosk') &&
                              voiceModelProgress &&
                              voiceModelProgress.stage !== 'ready' && (
                                <div className="voice-model-progress">
                                  <div
                                    className="voice-model-progress-fill"
                                    style={{ width: `${voiceModelProgress.percent}%` }}
                                  />
                                </div>
                              )}
                          </div>
                        </>
                      )}

                      <div className="voice-tester-output mono">
                        <div>
                          Last Failover:{' '}
                          {hybridVoiceState.lastFailoverDetail
                            ? `${hybridVoiceState.lastFailoverDetail.reason} (${new Date(
                                hybridVoiceState.lastFailoverDetail.timestamp,
                              ).toLocaleTimeString()})`
                            : 'None — Online AI stable'}
                        </div>
                        {voiceError && (
                          <div className="sheets-error-inline">{voiceError}</div>
                        )}
                        {voicePartialTranscript && (
                          <div>Hearing: &ldquo;{voicePartialTranscript}&rdquo;</div>
                        )}
                        {lastVoiceTranscript && (
                          <div>
                            Heard: &ldquo;{lastVoiceTranscript}&rdquo;
                            {lastVoiceConfidence !== null
                              ? ` (${Math.round(lastVoiceConfidence * 100)}%)`
                              : ''}
                            {lastVoiceAction ? ` · ${lastVoiceAction}` : ''}
                          </div>
                        )}
                        {voiceTestOutput && <div>{voiceTestOutput}</div>}
                      </div>

                      <div className="settings-field">
                        <span>Voice Command Tester</span>
                        <div className="secret-input-wrap">
                          <input
                            type="text"
                            className="input-field mono"
                            value={voiceTestPhrase}
                            onChange={(e) => setVoiceTestPhrase(e.target.value)}
                            placeholder="Timer minus 60 minutes"
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                void handleRunVoiceTestPhrase();
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-surface"
                            onClick={() => void handleRunVoiceTestPhrase()}
                          >
                            Test Phrase
                          </button>
                        </div>
                      </div>

                      <div className="settings-actions" style={{ marginTop: 2 }}>
                        <button type="submit" className="btn btn-sm btn-surface">
                          Save Wake Word &amp; Preferences
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>

              <div className="settings-actions sheets-btn-row">
                <button
                  type="button"
                  className={`btn btn-sm ${
                    voiceStatus === 'listening' ? 'btn-danger' : 'btn-running'
                  }`}
                  onClick={() => void toggleVoiceListening()}
                >
                  {voiceStatus === 'listening' || voiceStatus === 'starting'
                    ? 'Stop Listening'
                    : 'Start Listening'}
                </button>
              </div>
            </form>
          )}

          {/* ── 3. FOCUS GUARD ────────────────────────────────────────────── */}
          {activeTab === 'guard' && (
            <>
              <section className="surface-card settings-card">
                <div className="settings-card-header">
                  <div>
                    <h2 className="card-heading">
                      Focus Pacing &amp; Guided Micro-Breaks
                    </h2>
                    <p className="card-subheading">
                      Adaptive Pomodoro / Ultradian blocks, Flow-State Overtime, and non-intrusive eye/posture resets
                    </p>
                  </div>
                  <span
                    className={`status-tag ${
                      timerMode === 'pomodoro' || microBreakConfig.enabled
                        ? 'configured'
                        : ''
                    }`}
                  >
                    {timerMode === 'pomodoro'
                      ? pomodoroConfig.preset === 'custom'
                        ? `Custom ${pomodoroConfig.focusMinutes}/${pomodoroConfig.shortBreakMinutes}`
                        : POMODORO_PRESETS[pomodoroConfig.preset].label
                      : 'Stopwatch'}
                  </span>
                </div>

                <div className="settings-form-row two-col">
                  <label className="settings-field">
                    <span>Timer Mode</span>
                    <select
                      className="input-field"
                      value={timerMode}
                      onChange={(e) =>
                        void setTimerModeConfig({
                          timerMode: e.target.value as TimerMode,
                        })
                      }
                    >
                      <option value="stopwatch">Stopwatch (Flowtime Default)</option>
                      <option value="pomodoro">Pomodoro / Ultradian Blocks</option>
                    </select>
                  </label>

                  <label className="settings-field">
                    <span>Pomodoro Preset</span>
                    <select
                      className="input-field"
                      value={pomodoroConfig.preset}
                      onChange={(e) =>
                        void setTimerModeConfig({
                          timerMode: 'pomodoro',
                          preset: e.target.value as PomodoroPresetId,
                        })
                      }
                    >
                      {POMODORO_PRESET_ORDER.map((id) => (
                        <option key={id} value={id}>
                          {id === 'custom'
                            ? 'Custom Durations'
                            : `${POMODORO_PRESETS[id].label} — ${POMODORO_PRESETS[id].shortDesc}`}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                <div className="settings-form-row two-col">
                  <label className="settings-field">
                    <span>Focus Block (5–180m)</span>
                    <input
                      type="number"
                      min={POMODORO_LIMITS.focusMin}
                      max={POMODORO_LIMITS.focusMax}
                      className="input-field mono"
                      value={pomodoroConfig.focusMinutes}
                      onChange={(e) =>
                        void setTimerModeConfig({
                          focusMinutes: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="settings-field">
                    <span>Short Break (1–45m)</span>
                    <input
                      type="number"
                      min={POMODORO_LIMITS.shortBreakMin}
                      max={POMODORO_LIMITS.shortBreakMax}
                      className="input-field mono"
                      value={pomodoroConfig.shortBreakMinutes}
                      onChange={(e) =>
                        void setTimerModeConfig({
                          shortBreakMinutes: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="settings-field">
                    <span>Long Break (5–60m)</span>
                    <input
                      type="number"
                      min={POMODORO_LIMITS.longBreakMin}
                      max={POMODORO_LIMITS.longBreakMax}
                      className="input-field mono"
                      value={pomodoroConfig.longBreakMinutes}
                      onChange={(e) =>
                        void setTimerModeConfig({
                          longBreakMinutes: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                  <label className="settings-field">
                    <span>Rounds Before Long Break (1–8)</span>
                    <input
                      type="number"
                      min={POMODORO_LIMITS.roundsMin}
                      max={POMODORO_LIMITS.roundsMax}
                      className="input-field mono"
                      value={pomodoroConfig.roundsBeforeLong}
                      onChange={(e) =>
                        void setTimerModeConfig({
                          roundsBeforeLong: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                </div>

                <label className="settings-toggle-row">
                  <div>
                    <strong>Flow-State Overtime</strong>
                    <span>
                      At 00:00 keep counting upward softly (+00:01) instead of interrupting deep focus
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={pomodoroConfig.flowOvertimeEnabled}
                    onChange={(e) =>
                      void setTimerModeConfig({
                        flowOvertimeEnabled: e.target.checked,
                      })
                    }
                  />
                </label>

                <label className="settings-toggle-row">
                  <div>
                    <strong>Auto-Start Break</strong>
                    <span>
                      When Flow Overtime is off, save the completed block and start Break automatically
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={pomodoroConfig.autoStartBreak}
                    onChange={(e) =>
                      void setTimerModeConfig({
                        autoStartBreak: e.target.checked,
                      })
                    }
                  />
                </label>

                <label className="settings-toggle-row">
                  <div>
                    <strong>Guided Micro-Breaks</strong>
                    <span>
                      Floating non-blocking eye/posture reset prompt counted strictly during active focus
                    </span>
                  </div>
                  <input
                    type="checkbox"
                    checked={microBreakConfig.enabled}
                    onChange={(e) =>
                      void setMicroBreakConfig({ enabled: e.target.checked })
                    }
                  />
                </label>

                <div className="settings-form-row two-col">
                  <label className="settings-field">
                    <span>Micro-Break Interval</span>
                    <select
                      className="input-field"
                      value={String(microBreakConfig.intervalMinutes)}
                      onChange={(e) =>
                        void setMicroBreakConfig({
                          intervalMinutes: Number(e.target.value),
                        })
                      }
                    >
                      {MICRO_BREAK_INTERVAL_OPTIONS.map((m) => (
                        <option key={m} value={m}>
                          Every {m} minutes{m === 20 ? ' (20-20-20 Rule)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>

                  <label className="settings-field">
                    <span>Micro-Break Duration</span>
                    <select
                      className="input-field"
                      value={String(microBreakConfig.durationSeconds)}
                      onChange={(e) =>
                        void setMicroBreakConfig({
                          durationSeconds: Number(e.target.value),
                        })
                      }
                    >
                      {MICRO_BREAK_DURATION_OPTIONS.map((sec) => (
                        <option key={sec} value={sec}>
                          {sec} seconds
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              </section>

              {!hasDesktopAutomation ? (
                <section className="surface-card settings-card">
                  <div className="settings-card-header">
                    <div>
                      <h2 className="card-heading">Focus Guard</h2>
                      <p className="card-subheading">
                        Offline webcam desk-presence auto-pause and Smart Idle Blink Nudge run on Windows Desktop
                      </p>
                    </div>
                  </div>
                </section>
              ) : (
                <>
                  <section className="surface-card settings-card">
                    <div className="settings-card-header">
                      <div>
                        <h2 className="card-heading">
                          <IconTarget
                            size={16}
                            style={{ color: 'var(--accent-primary)' }}
                          />{' '}
                          Camera Auto-Pause
                        </h2>
                        <p className="card-subheading">
                          Webcam runs strictly while timer is active; detects upper-body presence via ImageCapture even in tray
                        </p>
                      </div>
                      <span
                        className={`status-tag ${
                          presenceStatus === 'watching'
                            ? 'configured'
                            : presenceStatus === 'camera_busy' ||
                                presenceStatus === 'error'
                              ? 'error'
                              : ''
                        }`}
                      >
                        {presenceStatus === 'watching'
                          ? 'Watching'
                          : presenceStatus === 'starting'
                            ? 'Starting…'
                            : presenceStatus === 'camera_busy'
                              ? 'Camera Busy'
                              : presenceEnabled
                                ? 'Armed'
                                : 'Off'}
                      </span>
                    </div>

                    <label className="settings-toggle-row">
                      <div>
                        <strong>Auto-Pause on Step-Away</strong>
                        <span>
                          Subtracted away time automatically; opens window without auto-resuming
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={presenceEnabled}
                        onChange={(e) =>
                          void handleTogglePresenceEnabled(e.target.checked)
                        }
                      />
                    </label>

                    <div className="settings-form-row two-col">
                      <label className="settings-field">
                        <span>Step-Away Grace Period</span>
                        <select
                          className="input-field"
                          value={presenceGrace}
                          onChange={(e) =>
                            void handlePresenceGraceChange(e.target.value)
                          }
                        >
                          <option value="30">30 seconds</option>
                          <option value="45">45 seconds (Default)</option>
                          <option value="60">60 seconds</option>
                        </select>
                      </label>

                      <label className="settings-field">
                        <span>Camera Device</span>
                        <select
                          className="input-field"
                          value={selectedCameraId}
                          onChange={(e) =>
                            void handleCameraChange(e.target.value)
                          }
                        >
                          <option value="">System Default Camera</option>
                          {videoInputs.map((cam) => (
                            <option key={cam.deviceId} value={cam.deviceId}>
                              {cam.label}
                            </option>
                          ))}
                        </select>
                      </label>
                    </div>

                    {presenceError && (
                      <div className="sheets-error-inline">{presenceError}</div>
                    )}

                    <div className={`settings-drawer ${poseDrawerOpen ? 'open' : ''}`}>
                      <button
                        type="button"
                        className="settings-drawer-trigger"
                        onClick={() => setPoseDrawerOpen((v) => !v)}
                      >
                        <span>Offline Pose Model</span>
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                          <span
                            className={`status-tag ${presenceModelStatus?.ready ? 'configured' : ''}`}
                          >
                            {presenceModelProgress &&
                            presenceModelProgress.stage !== 'ready'
                              ? `${presenceModelProgress.percent}%`
                              : presenceModelStatus?.ready
                                ? `Pose Model Ready · ${presenceModelStatus.sizeMb} MB`
                                : 'Not downloaded (~5.5 MB)'}
                          </span>
                          <IconChevronDown size={14} className="settings-drawer-chevron" />
                        </span>
                      </button>

                      {poseDrawerOpen && (
                        <div className="settings-drawer-body">
                          <div className="voice-model-header">
                            <div className="voice-model-meta">
                              <strong>pose_landmarker_lite.task</strong>
                              <span className="mono">
                                {presenceModelStatus?.ready
                                  ? `Cached · ${presenceModelStatus.sizeMb} MB`
                                  : 'Not downloaded (~5.5 MB)'}
                              </span>
                            </div>
                            <div className="settings-actions" style={{ marginTop: 0, gap: 6 }}>
                              <button
                                type="button"
                                className="btn btn-sm btn-surface"
                                disabled={presenceModelBusy}
                                onClick={() =>
                                  void handlePresenceModelAction(
                                    Boolean(presenceModelStatus?.ready),
                                  )
                                }
                              >
                                {presenceModelBusy
                                  ? 'Working…'
                                  : presenceModelStatus?.ready
                                    ? 'Re-download'
                                    : 'Download Now'}
                              </button>
                              {presenceModelStatus?.ready && (
                                <button
                                  type="button"
                                  className="btn btn-sm btn-ghost danger-text"
                                  disabled={presenceModelBusy}
                                  onClick={() => void handleDeletePresenceModel()}
                                >
                                  Delete
                                </button>
                              )}
                            </div>
                          </div>

                          {presenceModelProgress &&
                            presenceModelProgress.stage !== 'ready' && (
                              <div className="voice-model-progress">
                                <div
                                  className="voice-model-progress-fill"
                                  style={{ width: `${presenceModelProgress.percent}%` }}
                                />
                              </div>
                            )}
                        </div>
                      )}
                    </div>
                  </section>

                  <section className="surface-card settings-card">
                    <div className="settings-card-header">
                      <div>
                        <h2 className="card-heading">Smart Idle Blink Nudge</h2>
                        <p className="card-subheading">
                          Zero-camera floating reminder when PC is active in background while timer is idle or paused
                        </p>
                      </div>
                      <span
                        className={`status-tag ${nudgeEnabled ? 'configured' : ''}`}
                      >
                        {nudgeEnabled ? 'Enabled' : 'Off'}
                      </span>
                    </div>

                    <label className="settings-toggle-row">
                      <div>
                        <strong>Enable Smart Idle Blink Nudge</strong>
                        <span>
                          First nudge after 5 min; repeats every 3 min if dismissed by background activity
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={nudgeEnabled}
                        onChange={(e) =>
                          void handleToggleIdleNudge(e.target.checked)
                        }
                      />
                    </label>

                    <div className="settings-form-row two-col">
                      <label className="settings-field">
                        <span>Repeat Interval</span>
                        <select
                          className="input-field"
                          value={nudgeRepeatMins}
                          onChange={(e) =>
                            void handleIdleNudgeRepeatChange(e.target.value)
                          }
                        >
                          <option value="5">Every 5 minutes</option>
                          <option value="10">Every 10 minutes (Default)</option>
                          <option value="15">Every 15 minutes</option>
                        </select>
                      </label>

                      <div className="settings-field">
                        <span>Preview &amp; Snooze</span>
                        <div className="settings-actions" style={{ marginTop: 0, justifyContent: 'flex-start', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="btn btn-sm btn-surface"
                            onClick={() => void handleTestBlinkNow()}
                          >
                            Test Blink Now
                          </button>
                          {nudgeSnoozedUntilMs > Date.now() && (
                            <button
                              type="button"
                              className="btn btn-sm btn-surface"
                              onClick={() => void handleClearNudgeSnooze()}
                            >
                              Clear Snooze (
                              {new Date(nudgeSnoozedUntilMs).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}
                              )
                            </button>
                          )}
                        </div>
                      </div>
                    </div>

                    {nudgeLiveStatus && (
                      <div className="sheets-status-meta mono">
                        <span>
                          {!nudgeLiveStatus.enabled
                            ? 'Disabled'
                            : nudgeLiveStatus.timerStatus === 'running'
                              ? 'Paused · Timer is running'
                              : nudgeLiveStatus.snoozedUntilMs > Date.now()
                                ? `Snoozed until ${new Date(
                                    nudgeLiveStatus.snoozedUntilMs,
                                  ).toLocaleTimeString([], {
                                    hour: '2-digit',
                                    minute: '2-digit',
                                  })}`
                                : nudgeLiveStatus.isSuppressedByAway
                                  ? 'Paused · Away from desk (≥60s OS idle)'
                                  : (() => {
                                      const secs =
                                        nudgeLiveStatus.nextNudgeInSeconds ?? 0;
                                      const m = Math.floor(secs / 60);
                                      const s = secs % 60;
                                      const eta = m > 0 ? `${m}m ${s}s` : `${s}s`;
                                      return nudgeLiveStatus.isSuppressedByFocus
                                        ? `Standby · Next blink in ${eta} (when Lapwork is in background)`
                                        : `Active · Next blink in ${eta} (timer ${nudgeLiveStatus.timerStatus}, Lapwork in background)`;
                                    })()}
                        </span>
                      </div>
                    )}
                  </section>
                </>
              )}
            </>
          )}

          {/* ── 4. SYNC & DATA ────────────────────────────────────────────── */}
          {activeTab === 'sync' && (
            <>
              <form
                className="surface-card settings-card"
                onSubmit={handleSaveStagingConfig}
              >
                <div className="settings-card-header">
                  <div>
                    <h2 className="card-heading">
                      GATE CSE Auto-Log (Raw) — Nightly Staging Push
                    </h2>
                    <p className="card-subheading">
                      Non-interrupting {stagingPushTime || '23:55'} IST push to
                      Session_Logs &amp; Daily_Summary with sleep/offline catch-up
                    </p>
                  </div>
                  <span
                    className={`status-tag ${
                      stagingStatus?.lastError
                        ? 'error'
                        : stagingUrl.trim()
                          ? 'configured'
                          : ''
                    }`}
                  >
                    {stagingStatus?.lastError
                      ? 'Retry Queued'
                      : stagingEnabled && stagingUrl.trim()
                        ? `Auto ${stagingPushTime || '23:55'} IST`
                        : stagingUrl.trim()
                          ? 'Paused'
                          : 'Not Configured'}
                  </span>
                </div>

                {typeof window === 'undefined' ||
                typeof window.electronAPI?.stagingPushDate !== 'function' ? (
                  <p className="field-hint">
                    Nightly 23:55 IST background scheduler runs on Windows Electron desktop.
                  </p>
                ) : (
                  <>
                    <label className="settings-toggle-row">
                      <div>
                        <strong>Enable Nightly Staging Auto-Push</strong>
                        <span>
                          Pushes saved sessions automatically at {stagingPushTime || '23:55'} IST and catches up missed days after sleep/boot
                        </span>
                      </div>
                      <input
                        type="checkbox"
                        checked={stagingEnabled}
                        onChange={(e) => {
                          const checked = e.target.checked;
                          setStagingEnabled(checked);
                          void setSetting('staging_sync_enabled', String(checked));
                        }}
                      />
                    </label>

                    <label className="settings-field">
                      <span>Apps Script Web App URL (/exec)</span>
                      <input
                        type="url"
                        className="input-field mono"
                        value={stagingUrl}
                        onChange={(e) => setStagingUrl(e.target.value)}
                        placeholder="https://script.google.com/macros/s/.../exec"
                      />
                    </label>

                    <div className="settings-field">
                      <div
                        style={{
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: 8,
                        }}
                      >
                        <span>Shared Secret (Local DPAPI encrypted, never cloud-synced)</span>
                        {stagingHasSecret && (
                          <span className="status-tag configured">Secret saved</span>
                        )}
                      </div>
                      <div className="secret-input-wrap">
                        <input
                          type={showStagingSecret ? 'text' : 'password'}
                          className="input-field mono"
                          value={stagingSecretInput}
                          onChange={(e) => setStagingSecretInput(e.target.value)}
                          placeholder={
                            stagingHasSecret
                              ? '•••••••••••••••• (enter new secret to replace)'
                              : 'Matches SHARED_SECRET in staging Apps Script'
                          }
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-ghost"
                          onClick={() => setShowStagingSecret((v) => !v)}
                        >
                          {showStagingSecret ? 'Hide' : 'Show'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-surface"
                          disabled={stagingBusyAction !== null}
                          onClick={() => void handleSaveStagingSecret()}
                        >
                          {stagingBusyAction === 'secret'
                            ? 'Saving…'
                            : 'Save Secret'}
                        </button>
                      </div>
                    </div>

                    <div className="settings-field">
                      <span>Daily Push Time (IST · Asia/Kolkata)</span>
                      <div className="settings-actions sheets-btn-row">
                        <select
                          className="input-field"
                          style={{ maxWidth: 200 }}
                          value={
                            stagingPushTime === '23:50' ||
                            stagingPushTime === '23:55'
                              ? stagingPushTime
                              : '__custom__'
                          }
                          onChange={(e) => {
                            const val = e.target.value;
                            if (val !== '__custom__') {
                              setStagingPushTime(val);
                              void setSetting('staging_push_time_ist', val);
                            } else if (
                              stagingPushTime === '23:50' ||
                              stagingPushTime === '23:55'
                            ) {
                              setStagingPushTime('23:45');
                            }
                          }}
                        >
                          <option value="23:55">23:55 IST (Default)</option>
                          <option value="23:50">23:50 IST</option>
                          <option value="__custom__">Custom time…</option>
                        </select>
                        {stagingPushTime !== '23:50' &&
                          stagingPushTime !== '23:55' && (
                            <input
                              type="time"
                              className="input-field mono"
                              style={{ maxWidth: 140 }}
                              value={stagingPushTime}
                              onChange={(e) => setStagingPushTime(e.target.value)}
                            />
                          )}
                        <button
                          type="submit"
                          className="btn btn-sm btn-running"
                          disabled={stagingBusyAction !== null}
                        >
                          {stagingBusyAction === 'save'
                            ? 'Saving…'
                            : 'Save URL & Schedule'}
                        </button>
                      </div>
                    </div>

                    <div className="sheets-status-meta mono">
                      <span>
                        Last pushed:{' '}
                        {stagingStatus?.lastPushedDate
                          ? `${stagingStatus.lastPushedDate} (${stagingStatus.lastSessionsPushed} session${stagingStatus.lastSessionsPushed === 1 ? '' : 's'})`
                          : 'Never'}
                      </span>
                      <span>
                        Next scheduled:{' '}
                        {stagingStatus?.nextScheduledPushIst || 'Paused'}
                      </span>
                    </div>

                    {stagingStatus?.lastError && (
                      <div className="sheets-error-inline">
                        {stagingStatus.lastError}
                      </div>
                    )}

                    <div className="settings-actions sheets-btn-row">
                      <button
                        type="button"
                        className="btn btn-sm btn-surface"
                        disabled={stagingBusyAction !== null || !stagingUrl.trim()}
                        onClick={() => void handleTestStaging()}
                      >
                        {stagingBusyAction === 'test'
                          ? 'Testing…'
                          : 'Test Connection'}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm btn-surface"
                        disabled={stagingBusyAction !== null || !stagingUrl.trim()}
                        onClick={() => void handlePushStagingDate()}
                      >
                        {stagingBusyAction === 'today'
                          ? 'Pushing…'
                          : 'Push Today Now'}
                      </button>
                    </div>
                    <p className="field-hint">
                      Pushes saved sessions only; any running focus timer is left completely untouched.
                    </p>

                    <div
                      className="settings-actions sheets-btn-row"
                      style={{ alignItems: 'center' }}
                    >
                      <span
                        className="field-hint"
                        style={{ margin: 0, marginRight: 4 }}
                      >
                        Backfill date (IST):
                      </span>
                      <input
                        type="date"
                        className="input-field mono"
                        style={{ maxWidth: 165 }}
                        value={stagingSpecificDate}
                        onChange={(e) => setStagingSpecificDate(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn btn-sm btn-surface"
                        disabled={
                          stagingBusyAction !== null ||
                          !stagingUrl.trim() ||
                          !/^\d{4}-\d{2}-\d{2}$/.test(stagingSpecificDate)
                        }
                        onClick={() =>
                          void handlePushStagingDate(stagingSpecificDate)
                        }
                      >
                        {stagingBusyAction === 'date'
                          ? 'Pushing…'
                          : 'Push Specific Date'}
                      </button>
                    </div>
                  </>
                )}
              </form>

              <div className="surface-card settings-card">
                <div
                  className={`settings-drawer ${legacySheetsExpanded ? 'open' : ''}`}
                  style={{ marginTop: 0, borderTop: 'none', paddingTop: 0 }}
                >
                  <button
                    type="button"
                    className="settings-drawer-trigger"
                    onClick={() => setLegacySheetsExpanded((v) => !v)}
                  >
                    <span>
                      Legacy Webhook Backup (Optional — superseded by GATE CSE Auto-Log)
                    </span>
                    <IconChevronDown size={14} className="settings-drawer-chevron" />
                  </button>

                  {legacySheetsExpanded && (
                    <form
                      onSubmit={handleSaveSheetsConfig}
                      style={{
                        marginTop: 14,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 14,
                      }}
                    >
                      <div className="settings-card-header">
                        <div>
                          <h2 className="card-heading">Google Sheets Backup</h2>
                          <p className="card-subheading">
                            Daily summary & session log webhook · Local SQLite remains primary
                          </p>
                        </div>
                        <span
                          className={`status-tag ${
                            sheetsSyncStatus === 'synced'
                              ? 'configured'
                              : sheetsSyncStatus === 'error'
                                ? 'error'
                                : sheetsUrl.trim()
                                  ? 'configured'
                                  : ''
                          }`}
                        >
                          {sheetsSyncStatus === 'unconfigured'
                            ? 'Not Configured'
                            : sheetsSyncStatus === 'syncing'
                              ? 'Syncing…'
                              : sheetsSyncStatus === 'synced'
                                ? 'Synced'
                                : sheetsSyncStatus === 'error'
                                  ? 'Retry Queued'
                                  : 'Ready'}
                        </span>
                      </div>

                      <label className="settings-toggle-row">
                        <div>
                          <strong>Auto-sync on session save or edit</strong>
                          <span>Queues offline edits and pushes automatically</span>
                        </div>
                        <input
                          type="checkbox"
                          checked={sheetsAutoSync}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setSheetsAutoSync(checked);
                            void setSetting('sheets_auto_sync', String(checked));
                          }}
                        />
                      </label>

                      <div className="sheets-status-meta mono">
                        <span>Pending queue: {pendingSheetDates.length} day(s)</span>
                        <span>
                          Last synced:{' '}
                          {lastSheetsSyncAt
                            ? new Date(lastSheetsSyncAt).toLocaleString('en-IN')
                            : 'Never'}
                        </span>
                      </div>

                      {lastSheetsSyncError && (
                        <div className="sheets-error-inline">
                          {lastSheetsSyncError}
                        </div>
                      )}

                      <div className="settings-actions sheets-btn-row">
                        <button
                          type="button"
                          className="btn btn-sm btn-surface"
                          disabled={isSheetsBusy || !sheetsUrl.trim()}
                          onClick={() => void handleTestSheets()}
                        >
                          {sheetsBusyAction === 'test' ? 'Testing…' : 'Test Connection'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-surface"
                          disabled={isSheetsBusy || !sheetsUrl.trim()}
                          onClick={() => void handleSyncToday()}
                        >
                          {sheetsBusyAction === 'today' ? 'Syncing…' : 'Sync Today'}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm btn-surface"
                          disabled={isSheetsBusy || !sheetsUrl.trim()}
                          onClick={() => void handleSyncWeek()}
                        >
                          {sheetsBusyAction === 'week' ? 'Syncing…' : 'Sync 7 Days'}
                        </button>
                      </div>

                      <div className={`settings-drawer ${sheetsDrawerOpen ? 'open' : ''}`}>
                        <button
                          type="button"
                          className="settings-drawer-trigger"
                          onClick={() => setSheetsDrawerOpen((v) => !v)}
                        >
                          <span>Configure Apps Script Webhook</span>
                          <IconChevronDown size={14} className="settings-drawer-chevron" />
                        </button>

                        {sheetsDrawerOpen && (
                          <div className="settings-drawer-body">
                            <label className="settings-field">
                              <span>Apps Script Webhook URL</span>
                              <input
                                type="url"
                                className="input-field mono"
                                value={sheetsUrl}
                                onChange={(e) => setSheetsUrl(e.target.value)}
                                placeholder="https://script.google.com/macros/s/.../exec"
                              />
                            </label>

                            <label className="settings-field">
                              <span>Shared Secret (Optional)</span>
                              <div className="secret-input-wrap">
                                <input
                                  type={showSecret ? 'text' : 'password'}
                                  className="input-field mono"
                                  value={sheetsSecret}
                                  onChange={(e) => setSheetsSecret(e.target.value)}
                                  placeholder="Matches SHARED_SECRET in Apps Script"
                                />
                                <button
                                  type="button"
                                  className="btn btn-sm btn-ghost"
                                  onClick={() => setShowSecret((v) => !v)}
                                >
                                  {showSecret ? 'Hide' : 'Show'}
                                </button>
                              </div>
                            </label>

                            <div className="settings-actions">
                              <button type="submit" className="btn btn-sm btn-running">
                                Save Webhook Settings
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    </form>
                  )}
                </div>
              </div>

              <form
                className="surface-card settings-card"
                onSubmit={handleSaveFirebaseConfig}
              >
                <div className="settings-card-header">
                  <div>
                    <h2 className="card-heading">Real-Time Cloud Sync</h2>
                    <p className="card-subheading">
                      Windows ↔ Android sync via private Firebase Firestore room
                    </p>
                  </div>
                  <span
                    className={`status-tag ${
                      cloudSyncStatus === 'connected'
                        ? 'configured'
                        : cloudSyncStatus === 'error' ||
                            cloudSyncStatus === 'offline'
                          ? 'error'
                          : ''
                    }`}
                  >
                    {cloudStatusLabel}
                  </span>
                </div>

                <label className="settings-toggle-row">
                  <div>
                    <strong>Enable Real-Time Sync</strong>
                    <span>Syncs active timer & recent 30 days on Spark free plan</span>
                  </div>
                  <input
                    type="checkbox"
                    checked={firebaseEnabled}
                    onChange={(e) =>
                      void handleToggleFirebaseEnabled(e.target.checked)
                    }
                  />
                </label>

                <div className="sheets-status-meta mono">
                  <span>Status: {cloudStatusLabel}</span>
                  <span>
                    Last synced:{' '}
                    {lastCloudSyncAt
                      ? new Date(lastCloudSyncAt).toLocaleString('en-IN')
                      : 'Never'}
                  </span>
                </div>

                {cloudSyncError && (
                  <div className="sheets-error-inline">{cloudSyncError}</div>
                )}

                <div className="settings-actions sheets-btn-row">
                  <button
                    type="button"
                    className="btn btn-sm btn-surface"
                    disabled={
                      isCloudBusy ||
                      !firebaseConfig.trim() ||
                      !firebaseRoomId.trim()
                    }
                    onClick={() => void handleTestCloudSync()}
                  >
                    {cloudBusyAction === 'test' ? 'Testing…' : 'Test Cloud'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-surface"
                    disabled={
                      isCloudBusy ||
                      !firebaseEnabled ||
                      !firebaseConfig.trim() ||
                      !firebaseRoomId.trim()
                    }
                    onClick={() => void handleSyncCloudNow()}
                  >
                    {cloudBusyAction === 'sync' ? 'Syncing…' : 'Sync Now'}
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-surface"
                    disabled={
                      isCloudBusy ||
                      !firebaseEnabled ||
                      !firebaseConfig.trim() ||
                      !firebaseRoomId.trim()
                    }
                    onClick={() => void handlePullFullHistory()}
                  >
                    {cloudBusyAction === 'pull' ? 'Pulling…' : 'Pull Full History'}
                  </button>
                </div>

                <div className={`settings-drawer ${cloudDrawerOpen ? 'open' : ''}`}>
                  <button
                    type="button"
                    className="settings-drawer-trigger"
                    onClick={() => setCloudDrawerOpen((v) => !v)}
                  >
                    <span>Configure Firebase &amp; Room Key</span>
                    <IconChevronDown size={14} className="settings-drawer-chevron" />
                  </button>

                  {cloudDrawerOpen && (
                    <div className="settings-drawer-body">
                      <label className="settings-field">
                        <span>Firebase Config JSON</span>
                        <textarea
                          rows={4}
                          className="input-field mono"
                          value={firebaseConfig}
                          onChange={(e) => setFirebaseConfig(e.target.value)}
                          placeholder={'{\n  "apiKey": "...",\n  "projectId": "...",\n  "appId": "..."\n}'}
                        />
                      </label>

                      <label className="settings-field">
                        <span>Sync Room Key (min 16 chars)</span>
                        <div className="secret-input-wrap">
                          <input
                            type={showRoomKey ? 'text' : 'password'}
                            className="input-field mono"
                            value={firebaseRoomId}
                            onChange={(e) => setFirebaseRoomId(e.target.value)}
                            placeholder="lw-..."
                          />
                          <button
                            type="button"
                            className="btn btn-sm btn-ghost"
                            onClick={() => setShowRoomKey((v) => !v)}
                          >
                            {showRoomKey ? 'Hide' : 'Show'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-surface"
                            onClick={handleGenerateRoomKey}
                          >
                            Generate
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm btn-surface"
                            disabled={!firebaseRoomId.trim()}
                            onClick={() => void handleCopyRoomKey()}
                          >
                            Copy Key
                          </button>
                        </div>
                      </label>

                      <div className="settings-actions">
                        <button
                          type="submit"
                          className="btn btn-sm btn-running"
                          disabled={isCloudBusy}
                        >
                          {cloudBusyAction === 'save'
                            ? 'Saving…'
                            : 'Save & Connect'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                <div className={`settings-drawer ${transferDrawerOpen ? 'open' : ''}`}>
                  <button
                    type="button"
                    className="settings-drawer-trigger"
                    onClick={() => setTransferDrawerOpen((v) => !v)}
                  >
                    <span>Quick Device Transfer (Windows ↔ Android)</span>
                    <IconChevronDown size={14} className="settings-drawer-chevron" />
                  </button>

                  {transferDrawerOpen && (
                    <div className="settings-drawer-body">
                      <div className="settings-actions" style={{ justifyContent: 'flex-start', marginTop: 0 }}>
                        <button
                          type="button"
                          className="btn btn-sm btn-surface"
                          onClick={() => void handleCopySetupBundle()}
                        >
                          Copy Setup Code (LAPWORK_CFG_V1)
                        </button>
                      </div>

                      <div className="secret-input-wrap">
                        <input
                          type="text"
                          className="input-field mono"
                          value={setupPasteInput}
                          onChange={(e) => setSetupPasteInput(e.target.value)}
                          placeholder="Paste LAPWORK_CFG_V1:... setup code here"
                        />
                        <button
                          type="button"
                          className="btn btn-sm btn-running"
                          disabled={importingBundle || !setupPasteInput.trim()}
                          onClick={(e) => void handleImportSetupBundle(e)}
                        >
                          {importingBundle ? 'Importing…' : 'Import & Connect'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </form>

              <section className="surface-card settings-card">
                <div className="settings-card-header">
                  <div>
                    <h2 className="card-heading">
                      <IconDatabase size={16} /> Local Storage &amp; Exports
                    </h2>
                    <p className="card-subheading">
                      All sessions remain stored locally with offline-first durability
                    </p>
                  </div>
                  <span className="status-tag configured">
                    {isElectron
                      ? 'SQLite Active'
                      : isAndroidNative() || typeof indexedDB !== 'undefined'
                        ? 'IndexedDB Active'
                        : 'Web Fallback'}
                  </span>
                </div>

                <div className="data-summary-grid">
                  <div className="data-summary-cell">
                    <span>Saved Sessions</span>
                    <strong className="mono">{sessions.length}</strong>
                  </div>
                  <div className="data-summary-cell">
                    <span>Cumulative Study</span>
                    <strong className="mono">{formatMs(totalStudyMs, true)}</strong>
                  </div>
                  <div className="data-summary-cell">
                    <span>Device ID</span>
                    <strong className="mono">
                      {deviceId || 'initializing...'}
                    </strong>
                  </div>
                </div>

                <div className="settings-actions sheets-btn-row">
                  <button
                    type="button"
                    className="btn btn-sm btn-surface"
                    onClick={handleExportJson}
                  >
                    Export JSON
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-surface"
                    onClick={handleExportCsv}
                  >
                    Export CSV
                  </button>
                  <button
                    type="button"
                    className="btn btn-sm btn-surface"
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
              </section>
            </>
          )}

          {/* ── 5. UPDATES ────────────────────────────────────────────────── */}
          {activeTab === 'updates' && (
            <>
              <section className="surface-card settings-card">
                <div className="settings-card-header">
                  <div>
                    <h2 className="card-heading">
                      <IconDownload size={16} /> App Updates
                    </h2>
                    <p className="card-subheading">
                      Silent background downloads from GitHub Releases
                    </p>
                  </div>
                  <span
                    className={`status-tag ${
                      updateState.status === 'ready' ||
                      updateState.status === 'up-to-date'
                        ? 'configured'
                        : updateState.status === 'error'
                          ? 'error'
                          : ''
                    }`}
                  >
                    {updateState.status === 'checking'
                      ? 'Checking…'
                      : updateState.status === 'downloading'
                        ? `Downloading ${updateState.percent ?? 0}%`
                        : updateState.status === 'ready'
                          ? `v${updateState.version} Ready`
                          : updateState.status === 'up-to-date'
                            ? 'Up to date'
                            : updateState.status === 'error'
                              ? 'Check Failed'
                              : `v${installedVersion}`}
                  </span>
                </div>

                <div className="data-summary-grid">
                  <div className="data-summary-cell">
                    <span>Installed Version</span>
                    <strong className="mono">v{installedVersion}</strong>
                  </div>
                  <div className="data-summary-cell">
                    <span>Platform</span>
                    <strong>
                      {updateState.platform === 'windows'
                        ? 'Windows Desktop'
                        : updateState.platform === 'android'
                          ? 'Android'
                          : 'Web'}
                    </strong>
                  </div>
                  <div className="data-summary-cell">
                    <span>Update Channel</span>
                    <strong>GitHub Releases</strong>
                  </div>
                </div>

                <div className="sheets-status-meta">
                  <span>
                    {updateState.status === 'checking'
                      ? 'Checking GitHub Releases for a newer version…'
                      : updateState.status === 'downloading'
                        ? `Downloading v${updateState.version ?? ''} in background… ${updateState.percent ?? 0}%`
                        : updateState.status === 'ready'
                          ? updateState.platform === 'windows'
                            ? `Lapwork v${updateState.version} is downloaded and ready (installs automatically on quit).`
                            : `Lapwork v${updateState.version} APK is downloaded and ready to install.`
                          : updateState.status === 'up-to-date'
                            ? `You are on the latest version (v${installedVersion}).`
                            : updateState.status === 'error'
                              ? updateState.error || 'Could not check for updates.'
                              : 'Updates download silently in the background with zero interruption.'}
                  </span>
                </div>

                {updateState.status === 'error' && updateState.error && (
                  <div className="sheets-error-inline">{updateState.error}</div>
                )}

                <div className="settings-actions sheets-btn-row">
                  {updateState.status === 'ready' && (
                    <button
                      type="button"
                      className="btn btn-sm btn-running"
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
                    className="btn btn-sm btn-surface"
                    disabled={
                      updateState.status === 'checking' ||
                      updateState.status === 'downloading'
                    }
                    onClick={() => void checkForUpdates(true)}
                  >
                    {updateState.status === 'checking'
                      ? 'Checking…'
                      : updateState.status === 'downloading'
                        ? `Downloading ${updateState.percent ?? 0}%…`
                        : 'Check for Updates'}
                  </button>
                </div>
              </section>

              <section className="surface-card settings-card">
                <div className="settings-card-header">
                  <div>
                    <h2 className="card-heading">Keyboard &amp; Voice Reference</h2>
                    <p className="card-subheading">
                      Quick shortcuts and hands-free phrases while focusing
                    </p>
                  </div>
                </div>

                <div className="cheatsheet-grid">
                  <div className="cheatsheet-row">
                    <span>Start / Pause timer</span>
                    <kbd>Space</kbd>
                  </div>
                  <div className="cheatsheet-row">
                    <span>Toggle Zen focus mode</span>
                    <kbd>Z</kbd>
                  </div>
                  <div className="cheatsheet-row">
                    <span>Save &amp; Reset / Next</span>
                    <kbd>Ctrl+S / Ctrl+Enter</kbd>
                  </div>
                  <div className="cheatsheet-row">
                    <span>Toggle hands-free mic</span>
                    <kbd>Ctrl+Shift+V</kbd>
                  </div>
                  <div className="cheatsheet-row">
                    <span>Send window to back</span>
                    <kbd>Alt+B</kbd>
                  </div>
                  <div className="cheatsheet-row">
                    <span>Wake &amp; start session</span>
                    <code>Timer start 7B</code>
                  </div>
                  <div className="cheatsheet-row">
                    <span>Adjust time hands-free</span>
                    <code>Plus 10 / Minus 5</code>
                  </div>
                  <div className="cheatsheet-row">
                    <span>Window control</span>
                    <code>Open / Hide window</code>
                  </div>
                  <div className="cheatsheet-row">
                    <span>Return voice to standby</span>
                    <code>Sleep / Standby</code>
                  </div>
                </div>
              </section>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

export default Settings;
