import React, { useEffect, useState } from 'react';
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
import { getLocalDateKey } from './types/study';
import type { IdleNudgeLiveStatusPayload } from './types/global';
import { formatMs } from './utils/formatTime';
import { showToast } from './Components/Toast';
import VoiceMicMeter from './Components/VoiceMicMeter';
import {
  IconCheck,
  IconDatabase,
  IconDownload,
  IconMic,
  IconMoon,
  IconSun,
  IconTarget,
} from './Components/icons';

function Settings() {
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
  const voiceLocale = useStudyStore((s) => s.voiceLocale);
  const voicePartialTranscript = useStudyStore((s) => s.voicePartialTranscript);
  const voiceModelProgress = useStudyStore((s) => s.voiceModelProgress);
  const voiceModelStatus = useStudyStore((s) => s.voiceModelStatus);
  const lastVoiceTranscript = useStudyStore((s) => s.lastVoiceTranscript);
  const lastVoiceConfidence = useStudyStore((s) => s.lastVoiceConfidence);
  const lastVoiceAction = useStudyStore((s) => s.lastVoiceAction);
  const voiceError = useStudyStore((s) => s.voiceError);

  const setSetting = useStudyStore((s) => s.setSetting);
  const testSheetsConnection = useStudyStore((s) => s.testSheetsConnection);
  const syncDateToSheetsNow = useStudyStore((s) => s.syncDateToSheetsNow);
  const syncRecentDaysToSheets = useStudyStore((s) => s.syncRecentDaysToSheets);
  const connectCloudSync = useStudyStore((s) => s.connectCloudSync);
  const disconnectCloudSync = useStudyStore((s) => s.disconnectCloudSync);
  const syncNowWithCloud = useStudyStore((s) => s.syncNowWithCloud);
  const pullFullCloudHistory = useStudyStore((s) => s.pullFullCloudHistory);
  const testCloudSyncConnection = useStudyStore((s) => s.testCloudSyncConnection);
  const refreshVoiceModelStatus = useStudyStore((s) => s.refreshVoiceModelStatus);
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

  const [weekdayGoal, setWeekdayGoal] = useState(
    settings.weekday_goal_hours ?? String(DEFAULT_WEEKDAY_GOAL_HOURS),
  );
  const [weekendGoal, setWeekendGoal] = useState(
    settings.weekend_goal_hours ?? String(DEFAULT_WEEKEND_GOAL_HOURS),
  );
  const [wakeWord, setWakeWord] = useState(
    settings.voice_wake_word ?? 'timer',
  );
  const [ttsEnabled, setTtsEnabled] = useState(
    settings.voice_tts_enabled !== 'false',
  );
  const [selectedMicId, setSelectedMicId] = useState(
    settings.voice_mic_device_id ?? '',
  );
  const [audioInputs, setAudioInputs] = useState<
    Array<{ deviceId: string; label: string }>
  >([]);
  const [wakeStartup, setWakeStartup] = useState(
    settings.voice_wake_on_startup === 'true',
  );
  const [alwaysListen, setAlwaysListen] = useState(
    settings.voice_auto_listen !== 'false',
  );
  const [closeToTray, setCloseToTray] = useState(
    settings.close_to_tray !== 'false',
  );
  const [voskMode, setVoskMode] = useState<'focused' | 'open'>(
    settings.voice_vosk_mode === 'open' ? 'open' : 'focused',
  );
  const [micSensitivity, setMicSensitivity] = useState<'normal' | 'high' | 'max'>(
    settings.voice_mic_sensitivity === 'normal' ||
      settings.voice_mic_sensitivity === 'max'
      ? settings.voice_mic_sensitivity
      : 'high',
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
  const [voiceTestPhrase, setVoiceTestPhrase] = useState(
    'Timer minus 60 minutes',
  );
  const [voiceTestOutput, setVoiceTestOutput] = useState<string | null>(null);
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
  const [nudgeEnabled, setNudgeEnabled] = useState(
    settings.idle_nudge_enabled !== 'false',
  );
  const [nudgeRepeatMins, setNudgeRepeatMins] = useState(
    settings.idle_nudge_repeat_minutes ?? '10',
  );
  const [nudgeSnoozedUntilMs, setNudgeSnoozedUntilMs] = useState(0);
  const [nudgeLiveStatus, setNudgeLiveStatus] =
    useState<IdleNudgeLiveStatusPayload | null>(null);
  const [setupPasteInput, setSetupPasteInput] = useState('');
  const [importingBundle, setImportingBundle] = useState(false);

  // App Updates state
  const [installedVersion, setInstalledVersion] = useState(() =>
    getEmbeddedAppVersion(),
  );
  const [updateState, setUpdateState] = useState<UpdateSnapshot>({
    status: 'idle',
    platform: getUpdatePlatform(),
  });

  // Google Sheets Sync state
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

  // Firebase Realtime Sync (Step 4)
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

  useEffect(() => {
    setWeekdayGoal(
      settings.weekday_goal_hours ?? String(DEFAULT_WEEKDAY_GOAL_HOURS),
    );
    setWeekendGoal(
      settings.weekend_goal_hours ?? String(DEFAULT_WEEKEND_GOAL_HOURS),
    );
    setWakeWord(settings.voice_wake_word ?? 'timer');
    setTtsEnabled(settings.voice_tts_enabled !== 'false');
    setSelectedMicId(settings.voice_mic_device_id ?? '');
    if (settings.voice_wake_on_startup !== undefined) {
      setWakeStartup(settings.voice_wake_on_startup === 'true');
    }
    setAlwaysListen(settings.voice_auto_listen !== 'false');
    setCloseToTray(settings.close_to_tray !== 'false');
    setVoskMode(settings.voice_vosk_mode === 'open' ? 'open' : 'focused');
    setMicSensitivity(
      settings.voice_mic_sensitivity === 'normal' ||
        settings.voice_mic_sensitivity === 'max'
        ? settings.voice_mic_sensitivity
        : 'high',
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
        const mics = devices
          .filter((d) => d.kind === 'audioinput' && d.deviceId)
          .map((d, idx) => ({
            deviceId: d.deviceId,
            label: d.label?.trim() || `Microphone ${idx + 1}`,
          }));
        setAudioInputs(mics);

        const cams = devices
          .filter((d) => d.kind === 'videoinput' && d.deviceId)
          .map((d, idx) => ({
            deviceId: d.deviceId,
            label: d.label?.trim() || `Camera ${idx + 1}`,
          }));
        setVideoInputs(cams);
      } catch {
        // Ignore device enumeration errors
      }
    };

    void loadMediaDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', loadMediaDevices);

    if (hasDesktopVosk) {
      void refreshVoiceModelStatus();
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

    return () => {
      active = false;
      if (nudgePollTimer !== null) {
        window.clearInterval(nudgePollTimer);
      }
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
    showToast('Study targets saved', 'success');
  };

  const saveVoiceConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanWake = wakeWord.trim() || 'timer';
    await setSetting('voice_wake_word', cleanWake);
    await setSetting('voice_tts_enabled', String(ttsEnabled));
    await setSetting('voice_mic_device_id', selectedMicId);
    await setSetting('voice_vosk_mode', voskMode);
    await setSetting('voice_mic_sensitivity', micSensitivity);
    await setSetting('voice_awake_seconds', awakeSeconds);
    if (voiceStatus === 'listening') {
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

  const handleVoskModeChange = async (nextMode: 'focused' | 'open') => {
    setVoskMode(nextMode);
    await setSetting('voice_vosk_mode', nextMode);
    if (voiceStatus === 'listening') {
      await startVoiceListening();
    }
  };

  const handleMicSensitivityChange = async (
    nextSens: 'normal' | 'high' | 'max',
  ) => {
    setMicSensitivity(nextSens);
    await setSetting('voice_mic_sensitivity', nextSens);
    if (voiceStatus === 'listening') {
      await startVoiceListening();
    }
  };

  const handleAwakeSecondsChange = async (nextVal: string) => {
    setAwakeSeconds(nextVal);
    await setSetting('voice_awake_seconds', nextVal);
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
        ? 'Wake-on-Voice startup enabled'
        : 'Wake-on-Voice startup disabled',
      'success',
    );
  };

  const handleToggleAlwaysListen = async (checked: boolean) => {
    setAlwaysListen(checked);
    await setSetting('voice_auto_listen', String(checked));
    if (checked && voiceStatus === 'off') {
      if (hasDesktopVosk && !voiceModelStatus?.ready) {
        return;
      }
      if (isAndroidNative()) {
        const granted = await hasAndroidMicPermission();
        if (!granted) return;
      }
      await startVoiceListening();
    }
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

  const handleModelAction = async (redownload: boolean) => {
    if (modelBusy) return;
    setModelBusy(true);
    try {
      if (redownload) {
        await deleteVoiceModel();
      }
      const res = await prepareVoiceModel();
      if (res.ok) {
        showToast('Offline en-IN speech model is ready', 'success');
      } else {
        showToast(res.error || 'Failed to download en-IN speech model', 'error');
      }
    } finally {
      setModelBusy(false);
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

  const handleSaveSheetsConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    await persistSheetsInputs();
    showToast('Google Sheets settings saved', 'success');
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
            Preferences, daily goals, cloud backup, and cross-device sync
          </p>
        </div>
      </header>

      <div className="settings-grid">
        {/* Appearance */}
        <section className="surface-card settings-card">
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">Appearance</h2>
              <p className="card-subheading">
                Switch between Obsidian Focus and Warm Paper themes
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
                <strong>Obsidian Focus</strong>
                <span>Deep slate dark mode</span>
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
                <strong>Warm Paper</strong>
                <span>Crisp daylight mode</span>
              </div>
              {theme === 'light' && (
                <IconCheck size={15} className="choice-check" />
              )}
            </button>
          </div>
        </section>

        {/* Study Targets */}
        <form className="surface-card settings-card" onSubmit={saveTargets}>
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">
                <IconTarget
                  size={16}
                  style={{ color: 'var(--accent-running)' }}
                />{' '}
                Study Targets
              </h2>
              <p className="card-subheading">
                Powers Focus dial goal ring and Analytics target hit rate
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
              Save Targets
            </button>
          </div>
        </form>

        {/* Cloud Sync (Windows <-> Android via Firebase Firestore) */}
        <form
          className="surface-card settings-card"
          onSubmit={handleSaveFirebaseConfig}
        >
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">Cloud Sync (Windows ↔ Android)</h2>
              <p className="card-subheading">
                Real-time active timer & last 30 days on Firebase Spark free plan
              </p>
            </div>
            <span
              className={`status-tag ${
                cloudSyncStatus === 'connected'
                  ? 'configured'
                  : cloudSyncStatus === 'error' || cloudSyncStatus === 'offline'
                    ? 'error'
                    : ''
              }`}
            >
              {cloudStatusLabel}
            </span>
          </div>

          <div className="settings-form-row">
            <label className="settings-toggle-row">
              <div>
                <strong>Enable Real-Time Sync</strong>
                <span>Bi-directional Firestore sync with local SQLite first</span>
              </div>
              <input
                type="checkbox"
                checked={firebaseEnabled}
                onChange={(e) => void handleToggleFirebaseEnabled(e.target.checked)}
              />
            </label>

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
                  Generate New Key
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
          </div>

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
              disabled={isCloudBusy || !firebaseConfig.trim() || !firebaseRoomId.trim()}
              onClick={() => void handleTestCloudSync()}
            >
              {cloudBusyAction === 'test' ? 'Testing…' : 'Test Cloud Sync'}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-surface"
              disabled={isCloudBusy || !firebaseEnabled || !firebaseConfig.trim() || !firebaseRoomId.trim()}
              onClick={() => void handleSyncCloudNow()}
            >
              {cloudBusyAction === 'sync' ? 'Syncing…' : 'Sync Now'}
            </button>
            <button
              type="button"
              className="btn btn-sm btn-surface"
              disabled={isCloudBusy || !firebaseEnabled || !firebaseConfig.trim() || !firebaseRoomId.trim()}
              onClick={() => void handlePullFullHistory()}
            >
              {cloudBusyAction === 'pull' ? 'Pulling…' : 'Pull Full History'}
            </button>
            <button
              type="submit"
              className="btn btn-sm btn-running"
              disabled={isCloudBusy}
            >
              {cloudBusyAction === 'save' ? 'Saving…' : 'Save & Connect'}
            </button>
          </div>
        </form>

        {/* Right Stack: Google Sheets Sync + Voice Control */}
        <div className="settings-stack-col">
          <form
            className="surface-card settings-card"
            onSubmit={handleSaveSheetsConfig}
          >
            <div className="settings-card-header">
              <div>
                <h2 className="card-heading">Google Sheets Daily Sync</h2>
                <p className="card-subheading">
                  Free Apps Script webhook · Local SQLite remains primary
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

            <div className="settings-form-row">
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

              <label className="settings-toggle-row">
                <div>
                  <strong>Auto-sync on session save/edit</strong>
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
            </div>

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
              <div className="sheets-error-inline">{lastSheetsSyncError}</div>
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
                {sheetsBusyAction === 'today' ? 'Syncing…' : 'Sync Today Now'}
              </button>
              <button
                type="button"
                className="btn btn-sm btn-surface"
                disabled={isSheetsBusy || !sheetsUrl.trim()}
                onClick={() => void handleSyncWeek()}
              >
                {sheetsBusyAction === 'week' ? 'Syncing…' : 'Sync Last 7 Days'}
              </button>
              <button type="submit" className="btn btn-sm btn-running">
                Save
              </button>
            </div>
          </form>

          <form className="surface-card settings-card" onSubmit={saveVoiceConfig}>
            <div className="settings-card-header">
              <div>
                <h2 className="card-heading">
                  <IconMic size={16} style={{ color: 'var(--accent-primary)' }} />{' '}
                  Hands-Free Voice Control
                </h2>
                <p className="card-subheading">
                  {hasDesktopVosk
                    ? 'Offline neural en-IN engine (Vosk) · Global hotkey Ctrl+Shift+V'
                    : 'Offline hands-free voice control & spoken readouts'}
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
                  ? `Listening (${voiceLocale || 'en-IN'})`
                  : voiceStatus === 'starting'
                    ? 'Starting…'
                    : voiceStatus === 'error'
                      ? 'Error'
                      : 'Off'}
              </span>
            </div>

            <div className="settings-form-row">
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

              {hasDesktopVosk && (
                <div className="settings-form-row two-col">
                  <label className="settings-field">
                    <span>Voice Recognition Mode</span>
                    <select
                      className="input-field"
                      value={voskMode}
                      onChange={(e) =>
                        void handleVoskModeChange(
                          e.target.value === 'open' ? 'open' : 'focused',
                        )
                      }
                    >
                      <option value="focused">
                        Focused Commands (High Accuracy · Default)
                      </option>
                      <option value="open">
                        Open Dictation (Unconstrained Words)
                      </option>
                    </select>
                  </label>

                  <label className="settings-field">
                    <span>Mic Sensitivity (Soft Speech Boost)</span>
                    <select
                      className="input-field"
                      value={micSensitivity}
                      onChange={(e) =>
                        void handleMicSensitivityChange(
                          e.target.value === 'normal' ||
                            e.target.value === 'max'
                            ? e.target.value
                            : 'high',
                        )
                      }
                    >
                      <option value="normal">Normal (1.4× Gain)</option>
                      <option value="high">
                        High (2.0× Gain · Recommended)
                      </option>
                      <option value="max">Max / Whisper (2.8× Gain)</option>
                    </select>
                  </label>
                </div>
              )}

              <label className="settings-field">
                <span>Rolling Awake Window (After Wake Word)</span>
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

              {hasDesktopVosk && (
                <div className="voice-model-row">
                  <div className="voice-model-header">
                    <div className="voice-model-meta">
                      <strong>Offline en-IN Model (Vosk)</strong>
                      <span className="mono">
                        {voiceModelProgress &&
                        voiceModelProgress.stage !== 'ready'
                          ? voiceModelProgress.stage === 'preparing'
                            ? `Extracting archive… ${voiceModelProgress.percent}%`
                            : `Downloading… ${voiceModelProgress.percent}% (${voiceModelProgress.downloadedMb}/${voiceModelProgress.totalMb} MB)`
                          : voiceModelStatus?.ready
                            ? `Ready · ${voiceModelStatus.sizeMb} MB`
                            : 'Not downloaded (~36 MB)'}
                      </span>
                    </div>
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
                          : 'Download Now'}
                    </button>
                  </div>
                  {voiceModelProgress &&
                    voiceModelProgress.stage !== 'ready' && (
                      <div className="voice-model-progress">
                        <div
                          className="voice-model-progress-fill"
                          style={{ width: `${voiceModelProgress.percent}%` }}
                        />
                      </div>
                    )}
                </div>
              )}

              <label className="settings-toggle-row">
                <div>
                  <strong>Spoken TTS Confirmations</strong>
                  <span>Read back executed commands and daily totals aloud</span>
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

              <label className="settings-toggle-row">
                <div>
                  <strong>Always Listen on App Open</strong>
                  <span>
                    Automatically starts hands-free voice control on launch and recovers after laptop sleep or unlock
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

              {hasDesktopVosk && (
                <>
                  <label className="settings-toggle-row">
                    <div>
                      <strong>Keep running in System Tray on Close (recommended for hands-free voice)</strong>
                      <span>
                        Closing the window hides Lapwork silently to the tray so &ldquo;Timer&rdquo; works anytime; right-click the tray icon to Quit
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
                      <strong>Wake-on-Voice at Windows Startup</strong>
                      <span>
                        Starts silently in System Tray with voice listening on;
                        opens mini-timer automatically when you speak a command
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
                </>
              )}

              {(voiceStatus === 'listening' ||
                voicePartialTranscript ||
                voiceTestOutput ||
                lastVoiceTranscript ||
                voiceError) && (
                <div className="voice-tester-output mono">
                  {voiceStatus === 'listening' && (
                    <div className="voice-inline-meter-row">
                      <span>Mic</span>
                      <VoiceMicMeter wide showPercent />
                    </div>
                  )}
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
              )}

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
            </div>

            <div className="settings-actions sheets-btn-row">
              <button
                type="button"
                className={`btn btn-sm ${
                  voiceStatus === 'listening' ? 'btn-danger' : 'btn-surface'
                }`}
                onClick={() => void toggleVoiceListening()}
              >
                {voiceStatus === 'listening' || voiceStatus === 'starting'
                  ? 'Stop Listening'
                  : 'Start Listening'}
              </button>
              <button type="submit" className="btn btn-sm btn-running">
                Save Voice Config
              </button>
            </div>
          </form>
        </div>

        {/* Smart Focus Automation (Windows) */}
        {hasDesktopAutomation && (
          <section className="surface-card settings-card settings-full-span">
            <div className="settings-card-header">
              <div>
                <h2 className="card-heading">
                  <IconTarget size={16} style={{ color: 'var(--accent-primary)' }} />{' '}
                  Smart Focus Automation (Windows)
                </h2>
                <p className="card-subheading">
                  100% offline desk-presence guard &amp; zero-camera idle blink nudge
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
                  ? 'Cam Watching'
                  : presenceStatus === 'starting'
                    ? 'Cam Starting…'
                    : presenceStatus === 'camera_busy'
                      ? 'Cam Busy'
                      : presenceEnabled
                        ? 'Standby'
                        : 'Guard Off'}
              </span>
            </div>

            <div className="settings-form">
              <label className="settings-toggle-row">
                <div>
                  <strong>Camera Auto-Pause on Step-Away</strong>
                  <span>
                    Camera turns ON only while timer is running and turns OFF immediately on pause/stop. Runs 100% offline; auto-subtracts away time and opens full screen — never auto-resumes.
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

              <div className="voice-model-row">
                <div className="voice-model-header">
                  <div className="voice-model-meta">
                    <strong>Offline Pose Model (pose_landmarker_lite)</strong>
                    <span className="mono">
                      {presenceModelProgress &&
                      presenceModelProgress.stage !== 'ready'
                        ? `Downloading… ${presenceModelProgress.percent}% (${presenceModelProgress.downloadedMb}/${presenceModelProgress.totalMb} MB)`
                        : presenceModelStatus?.ready
                          ? `Ready · ${presenceModelStatus.sizeMb} MB`
                          : 'Not downloaded (~5.5 MB)'}
                    </span>
                  </div>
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

              {presenceError && (
                <div className="sheets-error-inline">{presenceError}</div>
              )}

              <div className="settings-form-row">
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
                    onChange={(e) => void handleCameraChange(e.target.value)}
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

              <label className="settings-toggle-row">
                <div>
                  <strong>Smart Idle Blink Nudge (Zero Camera)</strong>
                  <span>
                    Blinks a 10-second floating reminder after 5 min of active PC use with no timer running (never counts time when away from desk)
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={nudgeEnabled}
                  onChange={(e) => void handleToggleIdleNudge(e.target.checked)}
                />
              </label>

              <div className="settings-form-row">
                <label className="settings-field">
                  <span>Nudge Repeat Interval</span>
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
                  <div className="settings-actions" style={{ marginTop: 2 }}>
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
                        Resume Nudges (Snoozed until{' '}
                        {new Date(nudgeSnoozedUntilMs).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                        )
                      </button>
                    )}
                  </div>
                  {nudgeLiveStatus && (
                    <div
                      className="sheets-status-meta mono"
                      style={{ marginTop: 6 }}
                    >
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
                </div>
              </div>
            </div>
          </section>
        )}

        {/* Quick Device Transfer (Windows <-> Android) */}
        <form
          className="surface-card settings-card settings-full-span"
          onSubmit={handleImportSetupBundle}
        >
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">Quick Device Transfer (Windows ↔ Android)</h2>
              <p className="card-subheading">
                Copy all sync keys, goals, and voice settings to your phone in one click
              </p>
            </div>
            <button
              type="button"
              className="btn btn-sm btn-surface"
              onClick={() => void handleCopySetupBundle()}
            >
              Copy Setup Code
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
              type="submit"
              className="btn btn-sm btn-running"
              disabled={importingBundle || !setupPasteInput.trim()}
            >
              {importingBundle ? 'Importing…' : 'Import & Connect'}
            </button>
          </div>
        </form>

        {/* App Updates */}
        <section className="surface-card settings-card settings-full-span">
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
                updateState.status === 'ready' || updateState.status === 'up-to-date'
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
                      ? `Lapwork v${updateState.version} is downloaded and ready (also installs automatically when you quit).`
                      : `Lapwork v${updateState.version} APK is downloaded and ready to install.`
                    : updateState.status === 'up-to-date'
                      ? `You are on the latest version (v${installedVersion}).`
                      : updateState.status === 'error'
                        ? updateState.error || 'Could not check for updates.'
                        : 'Updates download silently in the background with zero study interruption.'}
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

        {/* Data Summary */}
        <section className="surface-card settings-card settings-full-span">
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">
                <IconDatabase size={16} /> Local Storage & Device Summary
              </h2>
              <p className="card-subheading">
                All existing sessions remain intact inside your local database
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
              <strong className="mono">{deviceId || 'initializing...'}</strong>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

export default Settings;
