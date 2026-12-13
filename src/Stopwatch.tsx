import React, {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  computeNetElapsedMs,
  computeRawElapsedMs,
  getDailyGoalMs,
  getTodayTotalMs,
  UNDO_WINDOW_MS,
  useStudyStore,
} from './store/useStudyStore';
import { getLocalDateKey } from './types/study';
import {
  formatClock,
  formatGoalHours,
  formatMinutesRounded,
  formatMs,
  formatShortDate,
} from './utils/formatTime';
import { getSubjectMeta } from './utils/subjects';
import {
  computePomodoroDisplay,
  getNextBreakSpec,
  POMODORO_LIMITS,
  POMODORO_PRESETS,
  POMODORO_PRESET_ORDER,
} from './utils/pomodoro';
import { formatVideoLength, parseVideoLengthInput } from './utils/videoLength';
import { triggerAndroidHaptic } from './services/androidBridge';
import FocusRing from './Components/FocusRing';
import SubjectPicker from './Components/SubjectPicker';
import ChapterPicker from './Components/ChapterPicker';
import SessionRowCard from './Components/SessionRowCard';
import VoiceMicMeter from './Components/VoiceMicMeter';
import { showToast } from './Components/Toast';
import {
  IconBookOpen,
  IconCheck,
  IconFileText,
  IconMaximize,
  IconMic,
  IconMinimize,
  IconPause,
  IconPlay,
  IconSave,
  IconSkipForward,
  IconTrash,
  IconVideo,
  IconX,
} from './Components/icons';

const ADJUST_PRESETS = [5, 15, 30, 60] as const;
const HEARD_TRANSCRIPT_TTL_MS = 5000;

function Stopwatch() {
  const activeTimer = useStudyStore((s) => s.activeTimer);
  const activeBreak = useStudyStore((s) => s.activeBreak);
  const timerMode = useStudyStore((s) => s.timerMode);
  const pomodoroConfig = useStudyStore((s) => s.pomodoroConfig);
  const pomodoroRoundsCompleted = useStudyStore(
    (s) => s.pomodoroRoundsCompleted,
  );
  const flowmodoroSuggestion = useStudyStore((s) => s.flowmodoroSuggestion);
  const sessions = useStudyStore((s) => s.sessions);
  const todaySessions = useStudyStore((s) => s.todaySessions);
  const currentDateKey = useStudyStore((s) => s.currentDateKey);
  const settings = useStudyStore((s) => s.settings);
  const deviceId = useStudyStore((s) => s.deviceId);
  const isHydrated = useStudyStore((s) => s.isHydrated);
  const voiceStatus = useStudyStore((s) => s.voiceStatus);
  const voiceWakeStage = useStudyStore((s) => s.voiceWakeStage);
  const hybridVoiceState = useStudyStore((s) => s.hybridVoiceState);
  const undoVault = useStudyStore((s) => s.undoVault);
  const restoreFromUndoVault = useStudyStore((s) => s.restoreFromUndoVault);
  const voicePartialTranscript = useStudyStore((s) => s.voicePartialTranscript);
  const voiceModelProgress = useStudyStore((s) => s.voiceModelProgress);
  const lastVoiceTranscript = useStudyStore((s) => s.lastVoiceTranscript);
  const lastVoiceTranscriptAt = useStudyStore((s) => s.lastVoiceTranscriptAt);
  const lastVoiceAction = useStudyStore((s) => s.lastVoiceAction);
  const voiceError = useStudyStore((s) => s.voiceError);
  const presenceStatus = useStudyStore((s) => s.presenceStatus);
  const presenceError = useStudyStore((s) => s.presenceError);
  const autoPausedNotice = useStudyStore((s) => s.autoPausedNotice);
  const dismissAutoPausedNotice = useStudyStore(
    (s) => s.dismissAutoPausedNotice,
  );

  const setLectureMeta = useStudyStore((s) => s.setLectureMeta);
  const setActiveChapter = useStudyStore((s) => s.setActiveChapter);
  const setActiveVideoDuration = useStudyStore((s) => s.setActiveVideoDuration);
  const setSetting = useStudyStore((s) => s.setSetting);
  const setTimerModeConfig = useStudyStore((s) => s.setTimerModeConfig);
  const saveAndTakeBreak = useStudyStore((s) => s.saveAndTakeBreak);
  const startBreak = useStudyStore((s) => s.startBreak);
  const pauseBreak = useStudyStore((s) => s.pauseBreak);
  const resumeBreak = useStudyStore((s) => s.resumeBreak);
  const extendBreak = useStudyStore((s) => s.extendBreak);
  const skipBreak = useStudyStore((s) => s.skipBreak);
  const dismissFlowmodoroSuggestion = useStudyStore(
    (s) => s.dismissFlowmodoroSuggestion,
  );
  const start = useStudyStore((s) => s.start);
  const pause = useStudyStore((s) => s.pause);
  const resume = useStudyStore((s) => s.resume);
  const adjustActiveTimerByMs = useStudyStore((s) => s.adjustActiveTimerByMs);
  const saveAndReset = useStudyStore((s) => s.saveAndReset);
  const saveAndStartNext = useStudyStore((s) => s.saveAndStartNext);
  const discardWithUndo = useStudyStore((s) => s.discardWithUndo);
  const resumeSavedSession = useStudyStore((s) => s.resumeSavedSession);
  const editSavedSession = useStudyStore((s) => s.editSavedSession);
  const adjustSavedSessionByMs = useStudyStore(
    (s) => s.adjustSavedSessionByMs,
  );
  const subtractFromSavedSession = useStudyStore(
    (s) => s.subtractFromSavedSession,
  );
  const deleteSavedSession = useStudyStore((s) => s.deleteSavedSession);
  const toggleVoiceListening = useStudyStore((s) => s.toggleVoiceListening);
  const toggleVoiceWakeStage = useStudyStore((s) => s.toggleVoiceWakeStage);
  const refreshTodayBucket = useStudyStore((s) => s.refreshTodayBucket);

  // Lightweight 250ms wall-clock tick while running (CSS transitions smooth out dial sweep)
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    setNowMs(Date.now());
    if (activeTimer.status !== 'running' && activeBreak.status !== 'running') {
      return;
    }
    const id = window.setInterval(() => {
      const tickNow = Date.now();
      setNowMs(tickNow);
      const tickKey = getLocalDateKey(new Date(tickNow));
      if (tickKey !== useStudyStore.getState().currentDateKey) {
        refreshTodayBucket(tickNow);
      }
    }, 250);
    return () => window.clearInterval(id);
  }, [
    activeTimer.status,
    activeTimer.startedAtEpochMs,
    activeTimer.version,
    activeBreak.status,
    activeBreak.startedAtEpochMs,
    activeBreak.targetSeconds,
    refreshTodayBucket,
  ]);

  // Controlled lecture title & note synced safely with store
  const [lectureInput, setLectureInput] = useState(activeTimer.lectureName);
  const [noteInput, setNoteInput] = useState(activeTimer.note);
  const [showNoteField, setShowNoteField] = useState(
    Boolean(activeTimer.note),
  );
  const [selectedSubject, setSelectedSubject] = useState(
    activeTimer.subject || 'General',
  );
  const [videoLengthInput, setVideoLengthInput] = useState(
    formatVideoLength(activeTimer.videoDurationSeconds),
  );

  // Sync from store on hydration, session transitions, remote updates, OR any external local mutation (e.g. voice rename/start/discard/undo)
  const wasHydratedRef = useRef(false);
  const prevSessionIdRef = useRef(activeTimer.sessionId);
  const prevStatusRef = useRef(activeTimer.status);
  const prevVersionRef = useRef(activeTimer.version);
  const prevStoreTitleRef = useRef(activeTimer.lectureName);
  const prevStoreSubjectRef = useRef(activeTimer.subject);
  const prevStoreNoteRef = useRef(activeTimer.note);
  const prevStoreVideoRef = useRef(activeTimer.videoDurationSeconds ?? null);
  const lastTypedTitleRef = useRef(activeTimer.lectureName);
  const lastTypedNoteRef = useRef(activeTimer.note);
  const lastTypedVideoRef = useRef(
    formatVideoLength(activeTimer.videoDurationSeconds),
  );
  const metaDebounceRef = useRef<number | null>(null);

  useEffect(() => {
    const justHydrated = !wasHydratedRef.current && isHydrated;
    const sessionChanged = activeTimer.sessionId !== prevSessionIdRef.current;
    const becameIdle =
      activeTimer.status === 'idle' && prevStatusRef.current !== 'idle';
    const isRemoteUpdate =
      activeTimer.version !== prevVersionRef.current &&
      Boolean(activeTimer.updatedByDeviceId) &&
      Boolean(deviceId) &&
      activeTimer.updatedByDeviceId !== deviceId;
    const externalTitleChanged =
      activeTimer.lectureName !== prevStoreTitleRef.current &&
      activeTimer.lectureName !== lastTypedTitleRef.current;
    const externalNoteChanged =
      activeTimer.note !== prevStoreNoteRef.current &&
      activeTimer.note !== lastTypedNoteRef.current;
    const externalSubjectChanged =
      activeTimer.subject !== prevStoreSubjectRef.current;
    const storeVideoSec = activeTimer.videoDurationSeconds ?? null;
    const formattedStoreVideo = formatVideoLength(storeVideoSec);
    const externalVideoChanged = storeVideoSec !== prevStoreVideoRef.current;

    if (justHydrated || sessionChanged || becameIdle || isRemoteUpdate) {
      if (metaDebounceRef.current) {
        window.clearTimeout(metaDebounceRef.current);
        metaDebounceRef.current = null;
      }
      setLectureInput(activeTimer.lectureName);
      lastTypedTitleRef.current = activeTimer.lectureName;
      setNoteInput(activeTimer.note);
      lastTypedNoteRef.current = activeTimer.note;
      setShowNoteField(Boolean(activeTimer.note));
      setVideoLengthInput(formattedStoreVideo);
      lastTypedVideoRef.current = formattedStoreVideo;
      if (activeTimer.status !== 'idle' || activeTimer.subject !== 'General') {
        setSelectedSubject(activeTimer.subject || 'General');
      } else if (settings.last_subject) {
        setSelectedSubject(settings.last_subject);
      }
    } else {
      if (externalTitleChanged) {
        if (metaDebounceRef.current) {
          window.clearTimeout(metaDebounceRef.current);
          metaDebounceRef.current = null;
        }
        setLectureInput(activeTimer.lectureName);
        lastTypedTitleRef.current = activeTimer.lectureName;
      }
      if (externalNoteChanged) {
        setNoteInput(activeTimer.note);
        lastTypedNoteRef.current = activeTimer.note;
        setShowNoteField(Boolean(activeTimer.note));
      }
      if (externalSubjectChanged) {
        setSelectedSubject(activeTimer.subject || 'General');
      }
      if (externalVideoChanged) {
        setVideoLengthInput(formattedStoreVideo);
        lastTypedVideoRef.current = formattedStoreVideo;
      }
    }

    if (isHydrated) wasHydratedRef.current = true;
    prevSessionIdRef.current = activeTimer.sessionId;
    prevStatusRef.current = activeTimer.status;
    prevVersionRef.current = activeTimer.version;
    prevStoreTitleRef.current = activeTimer.lectureName;
    prevStoreSubjectRef.current = activeTimer.subject;
    prevStoreNoteRef.current = activeTimer.note;
    prevStoreVideoRef.current = storeVideoSec;
  }, [
    activeTimer.version,
    activeTimer.sessionId,
    activeTimer.status,
    activeTimer.lectureName,
    activeTimer.note,
    activeTimer.subject,
    activeTimer.videoDurationSeconds,
    activeTimer.updatedByDeviceId,
    deviceId,
    isHydrated,
    settings.last_subject,
  ]);

  // Debounced metadata persistence while typing
  const scheduleMetaSync = useCallback(
    (nextName: string, nextSubject: string, nextNote: string) => {
      if (metaDebounceRef.current) {
        window.clearTimeout(metaDebounceRef.current);
      }
      metaDebounceRef.current = window.setTimeout(() => {
        void setLectureMeta(nextName, nextSubject, nextNote);
        metaDebounceRef.current = null;
      }, 220);
    },
    [setLectureMeta],
  );

  useEffect(() => {
    return () => {
      if (metaDebounceRef.current) {
        window.clearTimeout(metaDebounceRef.current);
      }
    };
  }, []);

  const commitVideoLengthInput = useCallback(
    async (rawVal: string, showInvalidToast = false) => {
      const trimmed = rawVal.trim();
      const currentFormatted = formatVideoLength(
        activeTimer.videoDurationSeconds,
      );
      if (!trimmed) {
        setVideoLengthInput('');
        lastTypedVideoRef.current = '';
        if (activeTimer.videoDurationSeconds) {
          await setActiveVideoDuration(null);
        }
        return;
      }
      const parsed = parseVideoLengthInput(trimmed);
      if (parsed === null) {
        setVideoLengthInput(currentFormatted);
        lastTypedVideoRef.current = currentFormatted;
        if (showInvalidToast) {
          showToast('Use format like 1h 45m, 90m, or 1:45', 'info');
        }
        return;
      }
      const normalizedStr = formatVideoLength(parsed);
      setVideoLengthInput(normalizedStr);
      lastTypedVideoRef.current = normalizedStr;
      if (parsed !== (activeTimer.videoDurationSeconds ?? null)) {
        await setActiveVideoDuration(parsed);
      }
    },
    [activeTimer.videoDurationSeconds, setActiveVideoDuration],
  );

  const flushPendingMeta = useCallback(async () => {
    if (metaDebounceRef.current) {
      window.clearTimeout(metaDebounceRef.current);
      metaDebounceRef.current = null;
    }
    const trimmedVid = videoLengthInput.trim();
    const parsedVid = trimmedVid ? parseVideoLengthInput(trimmedVid) : null;
    const resolvedVid =
      trimmedVid === ''
        ? null
        : parsedVid !== null
          ? parsedVid
          : activeTimer.videoDurationSeconds ?? null;
    const formattedVid = formatVideoLength(resolvedVid);
    if (trimmedVid !== lastTypedVideoRef.current) {
      setVideoLengthInput(formattedVid);
      lastTypedVideoRef.current = formattedVid;
    }
    if (
      lectureInput !== activeTimer.lectureName ||
      selectedSubject !== activeTimer.subject ||
      noteInput !== activeTimer.note ||
      resolvedVid !== (activeTimer.videoDurationSeconds ?? null)
    ) {
      await setLectureMeta(lectureInput, selectedSubject, noteInput, resolvedVid);
    }
  }, [
    lectureInput,
    selectedSubject,
    noteInput,
    videoLengthInput,
    activeTimer.lectureName,
    activeTimer.subject,
    activeTimer.note,
    activeTimer.videoDurationSeconds,
    setLectureMeta,
  ]);

  // Inline UI states
  const [adjustMode, setAdjustMode] = useState<'subtract' | 'add'>('subtract');
  const [showCustomSub, setShowCustomSub] = useState(false);
  const [customMinutes, setCustomMinutes] = useState('');
  const [showNextPrompt, setShowNextPrompt] = useState(false);
  const [nextLectureName, setNextLectureName] = useState('');
  const [nextSubject, setNextSubject] = useState(selectedSubject);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showCustomPomodoro, setShowCustomPomodoro] = useState(false);
  const [pomCustomFocus, setPomCustomFocus] = useState(() =>
    String(pomodoroConfig.focusMinutes),
  );
  const [pomCustomShort, setPomCustomShort] = useState(() =>
    String(pomodoroConfig.shortBreakMinutes),
  );
  const [pomCustomLong, setPomCustomLong] = useState(() =>
    String(pomodoroConfig.longBreakMinutes),
  );
  const [pomCustomRounds, setPomCustomRounds] = useState(() =>
    String(pomodoroConfig.roundsBeforeLong),
  );
  const zenMode = useStudyStore((s) => s.zenMode);
  const setZenMode = useStudyStore((s) => s.setZenMode);
  const [zenControlsVisible, setZenControlsVisible] = useState(false);
  const [showHeardStrip, setShowHeardStrip] = useState(false);

  useEffect(() => {
    setZenControlsVisible(false);
  }, [zenMode]);

  useEffect(() => {
    if (!lastVoiceTranscript || !lastVoiceTranscriptAt) {
      setShowHeardStrip(false);
      return;
    }
    const elapsedMs = Date.now() - lastVoiceTranscriptAt;
    const remainingMs = HEARD_TRANSCRIPT_TTL_MS - elapsedMs;
    if (remainingMs <= 0) {
      setShowHeardStrip(false);
      return;
    }
    setShowHeardStrip(true);
    const t = window.setTimeout(() => setShowHeardStrip(false), remainingMs);
    return () => window.clearTimeout(t);
  }, [lastVoiceTranscript, lastVoiceTranscriptAt, lastVoiceAction]);

  const nextInputRef = useRef<HTMLInputElement>(null);
  const customInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (showNextPrompt) {
      setNextSubject(selectedSubject);
      const t = window.setTimeout(() => nextInputRef.current?.focus(), 20);
      return () => window.clearTimeout(t);
    }
  }, [showNextPrompt, selectedSubject]);

  useEffect(() => {
    if (showCustomSub) {
      const t = window.setTimeout(() => customInputRef.current?.focus(), 20);
      return () => window.clearTimeout(t);
    }
  }, [showCustomSub]);

  useEffect(() => {
    if (!confirmDiscard) return;
    const t = window.setTimeout(() => setConfirmDiscard(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmDiscard]);

  const netElapsedMs = computeNetElapsedMs(activeTimer, nowMs);
  const rawElapsedMs = computeRawElapsedMs(activeTimer, nowMs);
  const hasSavableDuration = Math.max(netElapsedMs, rawElapsedMs) >= 1000;
  const canSaveOrDiscard =
    activeTimer.status !== 'idle' || hasSavableDuration;

  const isOnBreak = activeBreak.status !== 'idle';
  const pomodoroComputed =
    timerMode === 'pomodoro'
      ? computePomodoroDisplay(
          netElapsedMs,
          pomodoroConfig.focusMinutes,
          pomodoroConfig.flowOvertimeEnabled,
        )
      : null;
  const isPomodoroOvertime =
    !isOnBreak &&
    activeTimer.status !== 'idle' &&
    pomodoroComputed?.phase === 'overtime';
  const nextBreakSpec = getNextBreakSpec(
    pomodoroConfig,
    pomodoroRoundsCompleted + 1,
  );

  // Auto-dismiss earned Flowmodoro break prompt cleanly after 12s
  useEffect(() => {
    if (!flowmodoroSuggestion) return;
    const t = window.setTimeout(() => {
      dismissFlowmodoroSuggestion();
    }, 12_000);
    return () => window.clearTimeout(t);
  }, [flowmodoroSuggestion, dismissFlowmodoroSuggestion]);

  const todayKey = currentDateKey || getLocalDateKey(new Date(nowMs));
  const savedTodayTotalMs = useMemo(
    () => getTodayTotalMs({ sessions }, todayKey),
    [sessions, todayKey],
  );
  const liveTodayTotalMs = savedTodayTotalMs + netElapsedMs;
  const dailyGoalMs = getDailyGoalMs(settings, new Date(nowMs));
  const goalProgressPct = Math.min(
    100,
    Math.round((liveTodayTotalMs / Math.max(1, dailyGoalMs)) * 100),
  );

  // Actions
  const handleSubjectChange = async (code: string) => {
    setSelectedSubject(code);
    await setSetting('last_subject', code);
    await setLectureMeta(lectureInput, code, noteInput);
  };

  const handlePrimaryToggle = useCallback(async () => {
    await flushPendingMeta();
    void triggerAndroidHaptic('medium');
    if (activeTimer.status === 'running') {
      await pause();
    } else if (activeTimer.status === 'paused') {
      await resume();
    } else {
      await start(lectureInput, selectedSubject);
    }
  }, [
    flushPendingMeta,
    activeTimer.status,
    pause,
    resume,
    start,
    lectureInput,
    selectedSubject,
  ]);

  const handleSaveAndReset = useCallback(async () => {
    await flushPendingMeta();
    const saved = await saveAndReset();
    if (saved) {
      void triggerAndroidHaptic('medium');
      setShowNextPrompt(false);
      setConfirmDiscard(false);
      setShowNoteField(false);
      showToast(
        `Saved "${saved.name}" (${formatMs(saved.totalMs, true)})`,
        'success',
        {
          durationMs: UNDO_WINDOW_MS,
          action: {
            label: 'Undo',
            onClick: () => {
              void useStudyStore
                .getState()
                .undoLastDiscard()
                .then((restored) => {
                  if (restored) showToast('Saved session restored', 'success');
                });
            },
          },
        },
      );
    } else {
      showToast('Track at least 1 second before saving', 'error');
    }
  }, [flushPendingMeta, saveAndReset]);

  const handleConfirmNext = async (e: React.FormEvent) => {
    e.preventDefault();
    await flushPendingMeta();
    const trimmed = nextLectureName.trim();
    const prevSaved = await saveAndStartNext(trimmed, nextSubject);
    void triggerAndroidHaptic('medium');
    setShowNextPrompt(false);
    setNextLectureName('');
    setConfirmDiscard(false);
    setShowNoteField(false);
    if (prevSaved) {
      showToast(
        `Saved "${prevSaved.name}" · Started next session`,
        'success',
      );
    } else {
      showToast('Started next session', 'info');
    }
  };

  const handleAdjustActive = async (minutes: number) => {
    if (!Number.isFinite(minutes) || minutes <= 0) return;
    void triggerAndroidHaptic('light');
    const signedDeltaMs =
      (adjustMode === 'add' ? 1 : -1) * Math.round(minutes * 60_000);
    const res = await adjustActiveTimerByMs(signedDeltaMs);
    setShowCustomSub(false);
    setCustomMinutes('');

    if (res.deltaMs > 0) {
      showToast(
        `Added +${formatMinutesRounded(res.deltaMs)} · Total ${formatClock(res.remainingMs)}`,
        'success',
      );
    } else if (res.deltaMs < 0) {
      showToast(
        `Subtracted ${formatMinutesRounded(Math.abs(res.deltaMs))} · Net ${formatClock(res.remainingMs)}`,
        'info',
      );
    } else {
      showToast('No elapsed time left to subtract', 'info');
    }
  };

  const handleCustomSubSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const mins = Number.parseFloat(customMinutes);
    if (!Number.isFinite(mins) || mins <= 0) {
      showToast('Enter a valid number of minutes', 'error');
      return;
    }
    await handleAdjustActive(mins);
  };

  const handleDiscard = async () => {
    if (!confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    const snap = await discardWithUndo();
    setConfirmDiscard(false);
    setShowNextPrompt(false);
    setShowNoteField(false);
    if (snap) {
      showToast('Session discarded', 'info', {
        durationMs: UNDO_WINDOW_MS,
        action: {
          label: 'Undo',
          onClick: () => {
            void useStudyStore
              .getState()
              .undoLastDiscard()
              .then((restored) => {
                if (restored) showToast('Session restored', 'success');
              });
          },
        },
      });
    } else {
      showToast('Session discarded', 'info');
    }
  };

  const handleResumeTopSession = useCallback(
    async (sessionId: string) => {
      const res = await resumeSavedSession(sessionId);
      if (res.ok && res.session) {
        showToast(
          `Resumed "${res.session.name}" (${formatMs(res.session.totalMs, true)})`,
          'success',
        );
      } else {
        showToast(res.message || 'Could not resume session', 'error');
      }
    },
    [resumeSavedSession],
  );

  // Keyboard shortcuts (Space, Ctrl+S, Ctrl+Enter)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping =
        target?.tagName === 'INPUT' ||
        target?.tagName === 'TEXTAREA' ||
        target?.tagName === 'SELECT' ||
        target?.isContentEditable;

      if (e.code === 'Space' && !isTyping) {
        e.preventDefault();
        void handlePrimaryToggle();
        return;
      }

      if (
        e.code === 'KeyZ' &&
        !isTyping &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.altKey
      ) {
        e.preventDefault();
        setZenMode('toggle');
        return;
      }

      if (e.key === 'Escape' && !isTyping && zenMode && !showNextPrompt && !showCustomSub) {
        setZenMode(false);
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (canSaveOrDiscard) {
          e.preventDefault();
          void handleSaveAndReset();
        }
        return;
      }

      if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
        if (canSaveOrDiscard) {
          e.preventDefault();
          setShowNextPrompt(true);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handlePrimaryToggle,
    handleSaveAndReset,
    canSaveOrDiscard,
    zenMode,
    showNextPrompt,
    showCustomSub,
  ]);

  const subjectMeta = getSubjectMeta(selectedSubject, settings.custom_tags_json);

  const voiceWakeWord = (settings.voice_wake_word || 'timer').trim() || 'timer';
  const wakeLabel =
    voiceWakeWord.charAt(0).toUpperCase() + voiceWakeWord.slice(1);

  const isVoiceAwake = voiceStatus === 'listening' && voiceWakeStage === 'awake';
  const isAiBackend = hybridVoiceState.activeBackend === 'online-gemini';
  const voiceBackendShort = isAiBackend ? 'AI' : 'Offline';

  const voicePillLabel =
    voiceStatus === 'listening'
      ? `${voiceBackendShort} · ${isVoiceAwake ? 'Awake' : 'Standby'}`
      : voiceStatus === 'starting'
        ? voiceModelProgress && voiceModelProgress.stage !== 'ready'
          ? voiceModelProgress.stage === 'preparing'
            ? 'Preparing Model…'
            : `Downloading ${voiceModelProgress.percent}%…`
          : 'Starting Voice…'
        : voiceStatus === 'error'
          ? 'Voice Error'
          : 'Voice: Off';

  const voicePillTitle =
    voiceStatus === 'error'
      ? `${voiceError || 'Voice engine error'} · Click to retry (Ctrl+Shift+V)`
      : voiceStatus === 'listening'
        ? isVoiceAwake
          ? `${isAiBackend ? 'Gemini Audio AI (0 MB offline RAM)' : 'Offline Whisper/Vosk'} · Awake — speak any command · Click to Standby, Ctrl+Shift+V turns mic off`
          : `${isAiBackend ? 'Online Gemini AI + Silero VAD' : 'Offline Standby'} · Say "${wakeLabel}" or click to Awake · Ctrl+Shift+V turns mic off`
        : 'Start hands-free voice control (Ctrl+Shift+V)';

  const showCamGuardPill =
    settings.presence_auto_pause_enabled === 'true' &&
    activeTimer.status === 'running' &&
    (presenceStatus === 'watching' ||
      presenceStatus === 'camera_busy' ||
      presenceStatus === 'error');

  const showTransientVoiceStrip =
    voiceStatus === 'listening' &&
    (Boolean(voicePartialTranscript) ||
      (showHeardStrip && Boolean(lastVoiceTranscript)));

  return (
    <div
      className={`focus-layout ${
        zenMode ? (zenControlsVisible ? 'zen-active zen-revealed' : 'zen-active') : ''
      }`}
    >
      {/* Centered Editorial Sanctuary */}
      <section
        className={`focus-canvas state-${activeTimer.status}`}
        onClick={(e) => {
          if (!zenMode) return;
          const target = e.target as HTMLElement | null;
          if (
            target?.closest(
              'button, input, textarea, select, a, form, .subject-picker, .subject-popover',
            )
          ) {
            return;
          }
          setZenControlsVisible((v) => !v);
        }}
      >
        {/* Quiet Top Utility Row */}
        <header className="focus-topbar">
          <div className="focus-topbar-left">
            <div className="timer-mode-bar">
              <div className="timer-mode-strip" role="group" aria-label="Timer pacing mode">
                <button
                  type="button"
                  className={`timer-mode-pill ${timerMode === 'stopwatch' ? 'active' : ''}`}
                  onClick={() => {
                    setShowCustomPomodoro(false);
                    void setTimerModeConfig({ timerMode: 'stopwatch' });
                  }}
                >
                  Stopwatch
                </button>
                <button
                  type="button"
                  className={`timer-mode-pill ${timerMode === 'pomodoro' ? 'active' : ''}`}
                  onClick={() => {
                    void setTimerModeConfig({ timerMode: 'pomodoro' });
                  }}
                >
                  Focus Block
                </button>
              </div>

              {timerMode === 'pomodoro' && (
                <div className="timer-preset-strip" role="group" aria-label="Pomodoro presets">
                  {POMODORO_PRESET_ORDER.map((presetId) => {
                    const isSelected = pomodoroConfig.preset === presetId;
                    const label =
                      presetId === 'custom'
                        ? 'Custom'
                        : POMODORO_PRESETS[presetId].label;
                    return (
                      <button
                        key={presetId}
                        type="button"
                        className={`timer-preset-pill ${isSelected ? 'active' : ''}`}
                        onClick={() => {
                          if (presetId === 'custom') {
                            setPomCustomFocus(String(pomodoroConfig.focusMinutes));
                            setPomCustomShort(String(pomodoroConfig.shortBreakMinutes));
                            setPomCustomLong(String(pomodoroConfig.longBreakMinutes));
                            setPomCustomRounds(String(pomodoroConfig.roundsBeforeLong));
                            setShowCustomPomodoro((v) =>
                              isSelected ? !v : true,
                            );
                            void setTimerModeConfig({
                              timerMode: 'pomodoro',
                              preset: 'custom',
                            });
                          } else {
                            setShowCustomPomodoro(false);
                            void setTimerModeConfig({
                              timerMode: 'pomodoro',
                              preset: presetId,
                            });
                          }
                        }}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              )}

              {showCustomPomodoro && timerMode === 'pomodoro' && (
                <form
                  className="pomodoro-custom-popover"
                  onSubmit={(e) => {
                    e.preventDefault();
                    void setTimerModeConfig({
                      timerMode: 'pomodoro',
                      preset: 'custom',
                      focusMinutes: Number(pomCustomFocus),
                      shortBreakMinutes: Number(pomCustomShort),
                      longBreakMinutes: Number(pomCustomLong),
                      roundsBeforeLong: Number(pomCustomRounds),
                    });
                    setShowCustomPomodoro(false);
                  }}
                >
                  <label>
                    <span>Focus (m)</span>
                    <input
                      type="number"
                      min={POMODORO_LIMITS.focusMin}
                      max={POMODORO_LIMITS.focusMax}
                      className="input-field mono"
                      value={pomCustomFocus}
                      onChange={(e) => setPomCustomFocus(e.target.value)}
                    />
                  </label>
                  <label>
                    <span>Break (m)</span>
                    <input
                      type="number"
                      min={POMODORO_LIMITS.shortBreakMin}
                      max={POMODORO_LIMITS.shortBreakMax}
                      className="input-field mono"
                      value={pomCustomShort}
                      onChange={(e) => setPomCustomShort(e.target.value)}
                    />
                  </label>
                  <label>
                    <span>Long (m)</span>
                    <input
                      type="number"
                      min={POMODORO_LIMITS.longBreakMin}
                      max={POMODORO_LIMITS.longBreakMax}
                      className="input-field mono"
                      value={pomCustomLong}
                      onChange={(e) => setPomCustomLong(e.target.value)}
                    />
                  </label>
                  <label>
                    <span>Rounds</span>
                    <input
                      type="number"
                      min={POMODORO_LIMITS.roundsMin}
                      max={POMODORO_LIMITS.roundsMax}
                      className="input-field mono"
                      value={pomCustomRounds}
                      onChange={(e) => setPomCustomRounds(e.target.value)}
                    />
                  </label>
                  <button type="submit" className="btn btn-sm btn-running">
                    Apply
                  </button>
                </form>
              )}
            </div>
          </div>

          <div className="focus-topbar-right">
            <button
              type="button"
              className={`meta-pill meta-pill-btn voice-pill status-${voiceStatus}${
                voiceStatus === 'listening'
                  ? isVoiceAwake
                    ? ' is-awake'
                    : ' is-standby'
                  : ''
              }`}
              onClick={() =>
                void (voiceStatus === 'listening'
                  ? toggleVoiceWakeStage()
                  : toggleVoiceListening())
              }
              title={voicePillTitle}
            >
              {voiceStatus === 'listening' && (
                <span
                  className={`voice-live-dot${isVoiceAwake ? ' is-awake' : ''}`}
                />
              )}
              <IconMic size={13} />
              {voicePillLabel}
            </button>

            {showCamGuardPill && (
              <span
                className={`meta-pill cam-guard-pill ${
                  presenceStatus === 'camera_busy' ||
                  presenceStatus === 'error'
                    ? 'busy'
                    : 'watching'
                }`}
                title={
                  presenceError ||
                  'Offline camera presence guard active while running'
                }
              >
                <span className="cam-guard-dot" />
                {presenceStatus === 'camera_busy' ||
                presenceStatus === 'error'
                  ? 'Cam Busy'
                  : 'Cam Guard'}
              </span>
            )}

            <button
              type="button"
              className={`meta-pill meta-pill-btn zen-toggle-btn ${
                zenMode ? 'active' : ''
              }`}
              onClick={() => setZenMode('toggle')}
              title={zenMode ? 'Exit Zen Mode (Z)' : 'Zen Focus Mode (Z)'}
              aria-pressed={zenMode}
            >
              {zenMode ? <IconMinimize size={14} /> : <IconMaximize size={14} />}
              <span>Zen</span>
            </button>
          </div>
        </header>

        {voiceStatus === 'starting' &&
          voiceModelProgress &&
          voiceModelProgress.stage !== 'ready' && (
            <div className="voice-command-strip">
              <div className="voice-strip-heard">
                <span className="voice-strip-badge">MODEL SETUP</span>
                <span className="mono">
                  {voiceModelProgress.stage === 'preparing'
                    ? 'Preparing local voice model…'
                    : `Downloading ${
                        voiceModelProgress.target === 'silero'
                          ? 'Silero VAD'
                          : voiceModelProgress.target === 'whisper'
                            ? 'Whisper AI backup'
                            : 'Vosk en-IN'
                      } ${voiceModelProgress.percent}% (${voiceModelProgress.downloadedMb}/${voiceModelProgress.totalMb} MB)`}
                </span>
              </div>
              <div className="voice-model-progress" style={{ marginTop: 6 }}>
                <div
                  className="voice-model-progress-fill"
                  style={{ width: `${voiceModelProgress.percent}%` }}
                />
              </div>
            </div>
          )}

        {showTransientVoiceStrip && (
          <div
            className={`voice-command-strip${isVoiceAwake ? ' is-awake' : ''}`}
          >
            <div className="voice-strip-heard">
              <VoiceMicMeter />
              {voicePartialTranscript ? (
                <span className="mono">{voicePartialTranscript}</span>
              ) : (
                <span className="mono">
                  Heard: &ldquo;{lastVoiceTranscript}&rdquo;
                  {lastVoiceAction ? ` → ${lastVoiceAction}` : ''}
                </span>
              )}
            </div>
          </div>
        )}

        {/* Hero Center Stage */}
        <div className="focus-center">
          {autoPausedNotice && (
            <div className="auto-paused-banner" role="status">
              <div className="auto-paused-copy">
                <span className="auto-paused-dot" aria-hidden="true" />
                <span>
                  <strong>Auto-paused</strong> · Stepped away (−
                  {autoPausedNotice.subtractedSeconds}s subtracted)
                </span>
              </div>
              <div className="auto-paused-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-running"
                  onClick={() => void handlePrimaryToggle()}
                >
                  <IconPlay size={12} /> Resume
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-surface"
                  disabled={!hasSavableDuration}
                  onClick={() => void handleSaveAndReset()}
                >
                  <IconSave size={12} /> Save Session
                </button>
                <button
                  type="button"
                  className="icon-btn"
                  title="Dismiss notice"
                  aria-label="Dismiss notice"
                  onClick={() => dismissAutoPausedNotice()}
                >
                  <IconX size={13} />
                </button>
              </div>
            </div>
          )}

          {/* Precision Chronograph Dial */}
          <div className="focus-dial-stage">
            <FocusRing
              status={activeTimer.status}
              elapsedMs={netElapsedMs}
              rawElapsedMs={rawElapsedMs}
              subtractedMs={activeTimer.subtractedMs}
              liveTodayTotalMs={liveTodayTotalMs}
              dailyGoalMs={dailyGoalMs}
              tagMeta={subjectMeta}
              timerMode={timerMode}
              pomodoroConfig={pomodoroConfig}
              pomodoroRoundsCompleted={pomodoroRoundsCompleted}
              activeBreak={activeBreak}
              nowMs={nowMs}
            />
          </div>

          {/* Breathable Session Metadata */}
          <div className="lecture-meta-stack">
            <input
              type="text"
              className="lecture-title-input"
              placeholder="What are you studying?"
              value={lectureInput}
              onChange={(e) => {
                const v = e.target.value;
                lastTypedTitleRef.current = v;
                setLectureInput(v);
                scheduleMetaSync(v, selectedSubject, noteInput);
              }}
              onBlur={() => void flushPendingMeta()}
            />

            <div className="lecture-meta-controls">
              <SubjectPicker
                value={selectedSubject}
                onChange={(code) => void handleSubjectChange(code)}
              />

              <ChapterPicker
                subject={selectedSubject}
                value={activeTimer.chapter ?? null}
                onChange={(ch) => void setActiveChapter(ch)}
              />

              <div
                className={`video-length-chip ${
                  videoLengthInput.trim() ? 'has-value' : ''
                }`}
                title="Lecture video duration (e.g. 1h 45m, 90m, 1:45)"
              >
                <IconVideo size={13} />
                <input
                  type="text"
                  className="video-length-input mono"
                  placeholder="Video 1h 45m"
                  aria-label="Lecture video length"
                  value={videoLengthInput}
                  onChange={(e) => {
                    const v = e.target.value;
                    lastTypedVideoRef.current = v;
                    setVideoLengthInput(v);
                  }}
                  onBlur={() => void commitVideoLengthInput(videoLengthInput, true)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void commitVideoLengthInput(videoLengthInput, true);
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      const revert = formatVideoLength(
                        activeTimer.videoDurationSeconds,
                      );
                      setVideoLengthInput(revert);
                      lastTypedVideoRef.current = revert;
                      e.currentTarget.blur();
                    }
                  }}
                />
                {videoLengthInput.trim() && (
                  <button
                    type="button"
                    className="video-length-clear"
                    aria-label="Clear video length"
                    title="Clear video length"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setVideoLengthInput('');
                      lastTypedVideoRef.current = '';
                      void setActiveVideoDuration(null);
                    }}
                  >
                    <IconX size={11} />
                  </button>
                )}
              </div>

              <button
                type="button"
                className={`note-toggle-btn ${showNoteField ? 'active' : ''}`}
                onClick={() => setShowNoteField((v) => !v)}
                title="Toggle session note"
              >
                <IconFileText size={14} />
                <span>Note</span>
              </button>
            </div>

            {showNoteField && (
              <div className="lecture-note-bar">
                <input
                  type="text"
                  className="lecture-note-input"
                  placeholder="Quick session note (key ideas, links, timestamps to review)..."
                  value={noteInput}
                  onChange={(e) => {
                    const v = e.target.value;
                    lastTypedNoteRef.current = v;
                    setNoteInput(v);
                    scheduleMetaSync(lectureInput, selectedSubject, v);
                  }}
                  onBlur={() => void flushPendingMeta()}
                />
              </div>
            )}
          </div>

          {/* Primary Action Bar */}
          {isOnBreak ? (
            <div className="primary-actions">
              <button
                type="button"
                className={`btn btn-hero ${
                  activeBreak.status === 'running' ? 'btn-paused' : 'btn-running'
                }`}
                onClick={() =>
                  void (activeBreak.status === 'running'
                    ? pauseBreak()
                    : resumeBreak())
                }
              >
                {activeBreak.status === 'running' ? (
                  <>
                    <IconPause size={16} /> Pause Break
                  </>
                ) : (
                  <>
                    <IconPlay size={16} /> Resume Break
                  </>
                )}
              </button>
              <button
                type="button"
                className="btn btn-surface mono"
                onClick={() => void extendBreak(5)}
              >
                +5m Break
              </button>
              <button
                type="button"
                className="btn btn-surface"
                onClick={() => void skipBreak()}
              >
                <IconCheck size={15} /> End Break
              </button>
            </div>
          ) : isPomodoroOvertime ? (
            <div className="primary-actions">
              <button
                type="button"
                className="btn btn-hero btn-running"
                onClick={() => void saveAndTakeBreak()}
              >
                <IconSave size={15} /> Save &amp; Break ({nextBreakSpec.minutes}m)
              </button>
              <button
                type="button"
                className="btn btn-surface"
                onClick={() => void handleSaveAndReset()}
              >
                <IconCheck size={15} /> Save
              </button>
              <button
                type="button"
                className={`btn btn-surface ${
                  activeTimer.status === 'running' ? 'btn-paused' : ''
                }`}
                onClick={() => void handlePrimaryToggle()}
              >
                {activeTimer.status === 'running' ? (
                  <>
                    <IconPause size={15} /> Pause
                  </>
                ) : (
                  <>
                    <IconPlay size={15} /> Resume
                  </>
                )}
              </button>
            </div>
          ) : (
            <div className="primary-actions">
              <button
                type="button"
                className={`btn btn-hero ${
                  activeTimer.status === 'running'
                    ? 'btn-paused'
                    : 'btn-running'
                }`}
                onClick={() => void handlePrimaryToggle()}
              >
                {activeTimer.status === 'running' ? (
                  <>
                    <IconPause size={16} /> Pause
                  </>
                ) : activeTimer.status === 'paused' ? (
                  <>
                    <IconPlay size={16} /> Resume
                  </>
                ) : (
                  <>
                    <IconPlay size={16} /> Start
                  </>
                )}
              </button>

              {canSaveOrDiscard && (
                <>
                  <button
                    type="button"
                    className="btn btn-surface"
                    onClick={() => void handleSaveAndReset()}
                    disabled={!hasSavableDuration}
                    title="Save session & reset (Ctrl+S)"
                  >
                    <IconSave size={15} /> Save
                  </button>

                  {timerMode === 'pomodoro' && (
                    <button
                      type="button"
                      className="btn btn-surface"
                      disabled={!hasSavableDuration}
                      onClick={() => void saveAndTakeBreak()}
                      title={`Save session & start ${nextBreakSpec.minutes}m break`}
                    >
                      Take Break ({nextBreakSpec.minutes}m)
                    </button>
                  )}

                  <button
                    type="button"
                    className={`btn btn-surface ${showNextPrompt ? 'active' : ''}`}
                    onClick={() => setShowNextPrompt((v) => !v)}
                    disabled={!hasSavableDuration}
                    title="Save current & start next session (Ctrl+Enter)"
                  >
                    <IconSkipForward size={15} /> Save &amp; Next
                  </button>

                  {!confirmDiscard ? (
                    <button
                      type="button"
                      className="btn btn-ghost danger-text"
                      onClick={() => void handleDiscard()}
                    >
                      <IconTrash size={15} /> Discard
                    </button>
                  ) : (
                    <div className="discard-confirm-pill">
                      <button
                        type="button"
                        className="btn btn-sm btn-danger"
                        onClick={() => void handleDiscard()}
                      >
                        Confirm Discard
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        onClick={() => setConfirmDiscard(false)}
                        aria-label="Cancel discard"
                      >
                        <IconX size={14} />
                      </button>
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {!isOnBreak && flowmodoroSuggestion && (
            <div className="flowmodoro-pill" role="status">
              <span>
                Good block! Earned a{' '}
                <strong className="mono">
                  {flowmodoroSuggestion.breakMinutes}m
                </strong>{' '}
                break
              </span>
              <div className="flowmodoro-actions">
                <button
                  type="button"
                  className="btn btn-xs btn-running"
                  onClick={() =>
                    void startBreak(flowmodoroSuggestion.breakMinutes, 'flow')
                  }
                >
                  Start {flowmodoroSuggestion.breakMinutes}m Break
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn-xs"
                  onClick={() => dismissFlowmodoroSuggestion()}
                  aria-label="Dismiss break suggestion"
                >
                  <IconX size={12} />
                </button>
              </div>
            </div>
          )}

          {/* Save & Start Next Inline Fast Bar */}
          {showNextPrompt && (
            <form className="next-lecture-bar" onSubmit={handleConfirmNext}>
              <SubjectPicker
                value={nextSubject}
                onChange={setNextSubject}
                compact
              />
              <input
                ref={nextInputRef}
                type="text"
                className="input-field"
                placeholder="Next session name (e.g. API Sync, Lec 7C)"
                value={nextLectureName}
                onChange={(e) => setNextLectureName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') setShowNextPrompt(false);
                }}
              />
              <button type="submit" className="btn btn-sm btn-running">
                <IconCheck size={14} /> Save & Start
              </button>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowNextPrompt(false)}
                aria-label="Cancel"
              >
                <IconX size={14} />
              </button>
            </form>
          )}

          {/* Time Adjustment Dock (- / +) */}
          {activeTimer.status !== 'idle' && (
            <div className="subtract-dock">
              <div
                className="adjust-mode-toggle"
                role="group"
                aria-label="Time adjustment mode"
              >
                <button
                  type="button"
                  className={`adjust-mode-btn ${adjustMode === 'subtract' ? 'active-sub' : ''}`}
                  title="Subtract forgotten time"
                  aria-label="Subtract mode"
                  onClick={() => setAdjustMode('subtract')}
                >
                  −
                </button>
                <button
                  type="button"
                  className={`adjust-mode-btn ${adjustMode === 'add' ? 'active-add' : ''}`}
                  title="Add missed time"
                  aria-label="Add mode"
                  onClick={() => setAdjustMode('add')}
                >
                  +
                </button>
              </div>
              <span className="subtract-dock-label">
                {adjustMode === 'add' ? 'Add missed time' : 'Subtract time'}
              </span>
              <div className="subtract-dock-pills">
                {ADJUST_PRESETS.map((mins) => (
                  <button
                    key={mins}
                    type="button"
                    disabled={adjustMode === 'subtract' && netElapsedMs <= 0}
                    className={`sub-chip mono ${adjustMode === 'add' ? 'is-add' : ''}`}
                    onClick={() => void handleAdjustActive(mins)}
                  >
                    {adjustMode === 'add' ? `+${mins}m` : `−${mins}m`}
                  </button>
                ))}
                {!showCustomSub ? (
                  <button
                    type="button"
                    disabled={adjustMode === 'subtract' && netElapsedMs <= 0}
                    className={`sub-chip ${adjustMode === 'add' ? 'is-add' : ''}`}
                    onClick={() => setShowCustomSub(true)}
                  >
                    Custom
                  </button>
                ) : (
                  <form
                    className="custom-sub-form"
                    onSubmit={handleCustomSubSubmit}
                  >
                    <input
                      ref={customInputRef}
                      type="number"
                      min={1}
                      max={720}
                      step={1}
                      placeholder="min"
                      value={customMinutes}
                      onChange={(e) => setCustomMinutes(e.target.value)}
                      className="custom-sub-input mono"
                      onKeyDown={(e) => {
                        if (e.key === 'Escape') {
                          setShowCustomSub(false);
                          setCustomMinutes('');
                        }
                      }}
                    />
                    <button
                      type="submit"
                      className={`btn btn-sm ${adjustMode === 'add' ? 'btn-running' : 'btn-danger'}`}
                    >
                      {adjustMode === 'add' ? 'Add' : 'Apply'}
                    </button>
                  </form>
                )}
              </div>
            </div>
          )}
        </div>

        {/* Quiet Shortcut Hint */}
        <footer className="focus-shortcuts">
          <span>
            <kbd>Space</kbd> Start / Pause
          </span>
          <span>
            <kbd>Ctrl+S</kbd> Save
          </span>
          <span>
            <kbd>Ctrl+Enter</kbd> Save &amp; Next
          </span>
          <span>
            <kbd>Z</kbd> Zen Mode
          </span>
        </footer>

        {/* Today's Session Log — Separated cleanly by hairline divider */}
        <section className="today-section">
          <div className="today-panel-header">
            <div>
              <div className="today-title-row">
                <h2 className="panel-title">Today&apos;s Sessions</h2>
                <span className="today-date-badge">{formatShortDate(todayKey)}</span>
              </div>
              <p className="today-subtitle">
                {todaySessions.length === 0
                  ? 'No saved sessions yet'
                  : `${todaySessions.length} session${todaySessions.length === 1 ? '' : 's'} logged`}
              </p>
              {activeTimer.status === 'idle' &&
                netElapsedMs < 1000 &&
                undoVault.length > 0 &&
                undoVault[0].kind === 'discard' && (
                  <button
                    type="button"
                    className="btn btn-sm btn-ghost"
                    style={{
                      marginTop: 4,
                      padding: '2px 8px',
                      height: 24,
                      fontSize: 12,
                      color: 'var(--accent-primary)',
                    }}
                    onClick={() => {
                      void restoreFromUndoVault(undoVault[0].id).then((res) => {
                        if (res.ok) {
                          showToast(
                            `Restored ${res.snapshot.title} (${formatMinutesRounded(res.snapshot.elapsedSeconds * 1000)})`,
                            'success',
                          );
                        } else {
                          showToast(res.message, 'error');
                        }
                      });
                    }}
                  >
                    Undo discard: {undoVault[0].title} (
                    {formatMinutesRounded(undoVault[0].elapsedSeconds * 1000)})
                  </button>
                )}
            </div>

            <div className="today-total-block">
              <span className="today-total-value mono">
                {formatMs(savedTodayTotalMs, true)}
              </span>
              <span className="today-goal-caption mono">
                / {formatGoalHours(dailyGoalMs)} goal ({goalProgressPct}%)
              </span>
            </div>
          </div>

          <div className="goal-progress-track" aria-label="Daily focus goal progress">
            <div
              className="goal-progress-fill"
              style={{ width: `${goalProgressPct}%` }}
            />
          </div>

          <div className="today-sessions-list">
            {todaySessions.length === 0 ? (
              <div className="empty-state-card">
                <div className="empty-state-icon">
                  <IconBookOpen size={20} />
                </div>
                <p className="empty-state-title">Ready when you are</p>
                <p className="empty-state-desc">
                  Name your session above and press <strong>Start</strong>. Completed sessions appear here with quick edits.
                </p>
              </div>
            ) : (
              todaySessions.map((session, idx) => (
                <SessionRowCard
                  key={session.id}
                  session={session}
                  onSubtract={subtractFromSavedSession}
                  onAdjust={adjustSavedSessionByMs}
                  onEdit={editSavedSession}
                  onDelete={deleteSavedSession}
                  onResumeSession={idx === 0 ? handleResumeTopSession : undefined}
                />
              ))
            )}
          </div>
        </section>
      </section>
    </div>
  );
}

export default Stopwatch;
