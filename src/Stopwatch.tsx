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
  UNDO_WINDOW_MS,
  useStudyStore,
} from './store/useStudyStore';
import { getLocalDateKey, type StudySession } from './types/study';
import {
  formatClock,
  formatMinutesRounded,
  formatMs,
} from './utils/formatTime';
import { matchChapterInSubject } from './utils/gateChapters';
import { getSubjectMeta } from './utils/subjects';
import {
  clampPomodoroValue,
  computeBreakRemainingSeconds,
  computePomodoroDisplay,
  POMODORO_LIMITS,
  POMODORO_PRESETS,
  POMODORO_PRESET_ORDER,
} from './utils/pomodoro';
import { splitInkClock, splitInkClockSeconds } from './utils/inkClock';
import { triggerAndroidHaptic } from './services/androidBridge';
import DayRule from './Components/DayRule';
import EditSessionDialog from './Components/EditSessionDialog';
import SlugPopovers, { type OpenSlugKey } from './Components/SlugPopovers';
import TodayMargin from './Components/TodayMargin';
import { showToast } from './Components/Toast';
import {
  IconPause,
  IconPlay,
  IconX,
} from './Components/icons';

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
  const chapters = useStudyStore((s) => s.chapters);
  const zenMode = useStudyStore((s) => s.zenMode);
  const setZenMode = useStudyStore((s) => s.setZenMode);

  const lastDiscardUndo = useStudyStore((s) => s.lastDiscardUndo);
  const undoLastDiscard = useStudyStore((s) => s.undoLastDiscard);
  const restoreFromUndoVault = useStudyStore((s) => s.restoreFromUndoVault);
  const autoPausedNotice = useStudyStore((s) => s.autoPausedNotice);
  const addBackCameraGrace = useStudyStore((s) => s.addBackCameraGrace);
  const presenceStatus = useStudyStore((s) => s.presenceStatus);
  const presenceError = useStudyStore((s) => s.presenceError);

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
  const deleteSavedSession = useStudyStore((s) => s.deleteSavedSession);
  const refreshTodayBucket = useStudyStore((s) => s.refreshTodayBucket);

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [openSlug, setOpenSlug] = useState<OpenSlugKey>(null);
  const [customPopoverOpen, setCustomPopoverOpen] = useState(false);
  const [adjustOpen, setAdjustOpen] = useState(false);
  const [saveNextOpen, setSaveNextOpen] = useState(false);
  const [nextTitleDraft, setNextTitleDraft] = useState('');
  const [todayDrawerOpen, setTodayDrawerOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<StudySession | null>(
    null,
  );
  const [isNarrowLayout, setIsNarrowLayout] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 1100 : false,
  );
  const [zenControlsFaded, setZenControlsFaded] = useState(false);

  const customPopoverRef = useRef<HTMLDivElement>(null);
  const adjustPopoverRef = useRef<HTMLDivElement>(null);
  const saveNextPopoverRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const onResize = () => setIsNarrowLayout(window.innerWidth < 1100);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  // Toggle Today Drawer on 'T' single-key event from App.tsx
  useEffect(() => {
    const onToggleDrawer = () => {
      if (window.innerWidth < 1100) {
        setTodayDrawerOpen((prev) => !prev);
      }
    };
    window.addEventListener('lapwork:toggle-today-drawer', onToggleDrawer);
    return () =>
      window.removeEventListener('lapwork:toggle-today-drawer', onToggleDrawer);
  }, []);

  // Close popovers & drawer cleanly on outside click / Escape
  useEffect(() => {
    if (!customPopoverOpen && !adjustOpen && !saveNextOpen && !todayDrawerOpen) {
      return;
    }
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        customPopoverOpen &&
        customPopoverRef.current &&
        !customPopoverRef.current.contains(target)
      ) {
        setCustomPopoverOpen(false);
      }
      if (
        adjustOpen &&
        adjustPopoverRef.current &&
        !adjustPopoverRef.current.contains(target)
      ) {
        setAdjustOpen(false);
      }
      if (
        saveNextOpen &&
        saveNextPopoverRef.current &&
        !saveNextPopoverRef.current.contains(target)
      ) {
        setSaveNextOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (todayDrawerOpen) {
          e.stopPropagation();
          setTodayDrawerOpen(false);
        } else if (saveNextOpen) {
          e.stopPropagation();
          setSaveNextOpen(false);
        } else if (adjustOpen) {
          e.stopPropagation();
          setAdjustOpen(false);
        } else if (customPopoverOpen) {
          e.stopPropagation();
          setCustomPopoverOpen(false);
        }
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [customPopoverOpen, adjustOpen, saveNextOpen, todayDrawerOpen]);

  // 250ms clock tick while running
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

  // Zen mode 3s inactivity fade for stage controls
  useEffect(() => {
    if (!zenMode) {
      setZenControlsFaded(false);
      return;
    }
    let timer: number | null = null;
    const arm = () => {
      setZenControlsFaded(false);
      if (timer !== null) window.clearTimeout(timer);
      timer = window.setTimeout(() => setZenControlsFaded(true), 3000);
    };
    arm();
    window.addEventListener('mousemove', arm, { passive: true });
    window.addEventListener('keydown', arm);
    return () => {
      if (timer !== null) window.clearTimeout(timer);
      window.removeEventListener('mousemove', arm);
      window.removeEventListener('keydown', arm);
    };
  }, [zenMode]);

  // Controlled lecture title, note & subject synced with store
  const [lectureInput, setLectureInput] = useState(activeTimer.lectureName);
  const [noteInput, setNoteInput] = useState(activeTimer.note);
  const [selectedSubject, setSelectedSubject] = useState(
    activeTimer.subject || 'General',
  );

  const wasHydratedRef = useRef(false);
  const prevSessionIdRef = useRef(activeTimer.sessionId);
  const prevStatusRef = useRef(activeTimer.status);
  const prevVersionRef = useRef(activeTimer.version);
  const prevStoreTitleRef = useRef(activeTimer.lectureName);
  const prevStoreSubjectRef = useRef(activeTimer.subject);
  const prevStoreNoteRef = useRef(activeTimer.note);
  const lastTypedTitleRef = useRef(activeTimer.lectureName);
  const lastTypedNoteRef = useRef(activeTimer.note);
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

    if (justHydrated || sessionChanged || becameIdle || isRemoteUpdate) {
      if (metaDebounceRef.current) {
        window.clearTimeout(metaDebounceRef.current);
        metaDebounceRef.current = null;
      }
      setLectureInput(activeTimer.lectureName);
      lastTypedTitleRef.current = activeTimer.lectureName;
      setNoteInput(activeTimer.note);
      lastTypedNoteRef.current = activeTimer.note;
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
      }
      if (externalSubjectChanged) {
        setSelectedSubject(activeTimer.subject || 'General');
      }
    }

    if (isHydrated) wasHydratedRef.current = true;
    prevSessionIdRef.current = activeTimer.sessionId;
    prevStatusRef.current = activeTimer.status;
    prevVersionRef.current = activeTimer.version;
    prevStoreTitleRef.current = activeTimer.lectureName;
    prevStoreSubjectRef.current = activeTimer.subject;
    prevStoreNoteRef.current = activeTimer.note;
  }, [
    activeTimer.version,
    activeTimer.sessionId,
    activeTimer.status,
    activeTimer.lectureName,
    activeTimer.note,
    activeTimer.subject,
    activeTimer.updatedByDeviceId,
    deviceId,
    isHydrated,
    settings.last_subject,
  ]);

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

  const handleTitleChange = (val: string) => {
    setLectureInput(val);
    lastTypedTitleRef.current = val;
    scheduleMetaSync(val, selectedSubject, noteInput);
  };

  const handleNoteChange = (val: string) => {
    setNoteInput(val);
    lastTypedNoteRef.current = val;
    scheduleMetaSync(lectureInput, selectedSubject, val);
  };

  const handleBlurNote = () => {
    if (metaDebounceRef.current) {
      window.clearTimeout(metaDebounceRef.current);
      metaDebounceRef.current = null;
    }
    void setLectureMeta(lectureInput, selectedSubject, noteInput);
  };

  const handleSelectSubject = (code: string) => {
    const prevSubject = selectedSubject || 'General';
    const prevChapter = activeTimer.chapter ?? null;
    setSelectedSubject(code);

    if (metaDebounceRef.current) {
      window.clearTimeout(metaDebounceRef.current);
      metaDebounceRef.current = null;
    }

    if (prevChapter) {
      const stillMatches = matchChapterInSubject(chapters, code, prevChapter);
      if (!stillMatches) {
        const prevMeta = getSubjectMeta(prevSubject, settings.custom_tags_json);
        showToast(`Chapter cleared, it belongs to ${prevMeta.label}.`, 'info', {
          durationMs: 8000,
          action: {
            label: 'Undo',
            onClick: () => {
              setSelectedSubject(prevSubject);
              void setLectureMeta(
                lectureInput,
                prevSubject,
                noteInput,
                undefined,
                prevChapter,
              );
              void setSetting('last_subject', prevSubject);
            },
          },
        });
      }
    }

    void setLectureMeta(lectureInput, code, noteInput);
    void setSetting('last_subject', code);
  };

  const netElapsedMs = computeNetElapsedMs(activeTimer, nowMs);
  const rawElapsedMs = computeRawElapsedMs(activeTimer, nowMs);
  const canActOnActive = activeTimer.status !== 'idle' || rawElapsedMs >= 1000;
  const onBreak = activeBreak.status !== 'idle';

  const pomoDisplay = useMemo(() => {
    if (timerMode !== 'pomodoro') return null;
    return computePomodoroDisplay(
      netElapsedMs,
      pomodoroConfig.focusMinutes,
      pomodoroConfig.flowOvertimeEnabled,
    );
  }, [
    timerMode,
    netElapsedMs,
    pomodoroConfig.focusMinutes,
    pomodoroConfig.flowOvertimeEnabled,
  ]);

  const breakRemainingSec = onBreak
    ? computeBreakRemainingSeconds(activeBreak, nowMs)
    : 0;

  const isOvertime = Boolean(
    !onBreak && timerMode === 'pomodoro' && pomoDisplay?.phase === 'overtime',
  );
  const isBlockComplete = Boolean(
    !onBreak &&
      timerMode === 'pomodoro' &&
      activeTimer.status !== 'idle' &&
      !pomodoroConfig.flowOvertimeEnabled &&
      pomoDisplay &&
      pomoDisplay.remainingMs <= 0,
  );

  const clockParts = useMemo(() => {
    if (onBreak) {
      return splitInkClockSeconds(breakRemainingSec);
    }
    if (timerMode === 'pomodoro' && pomoDisplay) {
      if (activeTimer.status === 'idle') {
        return splitInkClockSeconds(pomodoroConfig.focusMinutes * 60);
      }
      if (pomoDisplay.phase === 'overtime') {
        return splitInkClock(pomoDisplay.overtimeMs, { plusPrefix: true });
      }
      return splitInkClock(pomoDisplay.remainingMs);
    }
    return splitInkClock(netElapsedMs);
  }, [
    onBreak,
    breakRemainingSec,
    timerMode,
    pomoDisplay,
    activeTimer.status,
    pomodoroConfig.focusMinutes,
    netElapsedMs,
  ]);

  const dailyGoalMs = getDailyGoalMs(settings, new Date(nowMs));
  const todayStr = currentDateKey || getLocalDateKey(new Date(nowMs));
  const latestTodaySession = todaySessions[0] ?? null;

  const handleStartOrToggle = async () => {
    void triggerAndroidHaptic('medium');
    if (onBreak) {
      if (activeBreak.status === 'running') {
        await pauseBreak();
      } else {
        await resumeBreak();
      }
      return;
    }
    if (activeTimer.status === 'idle') {
      if (metaDebounceRef.current) {
        window.clearTimeout(metaDebounceRef.current);
        metaDebounceRef.current = null;
      }
      await setLectureMeta(lectureInput, selectedSubject, noteInput);
      await start(lectureInput.trim(), selectedSubject);
      await setSetting('last_subject', selectedSubject);
    } else if (activeTimer.status === 'running') {
      await pause();
    } else {
      await resume();
    }
  };

  const handleSave = async () => {
    void triggerAndroidHaptic('light');
    if (metaDebounceRef.current) {
      window.clearTimeout(metaDebounceRef.current);
      metaDebounceRef.current = null;
    }
    await setLectureMeta(lectureInput, selectedSubject, noteInput);
    const saved = await saveAndReset();
    if (saved) {
      showToast(
        `Saved "${saved.name}" · ${formatMs(saved.totalMs, true)}`,
        'success',
        {
          durationMs: UNDO_WINDOW_MS,
          action: {
            label: 'Undo',
            onClick: () => {
              void restoreFromUndoVault(saved.id).then((res) => {
                if (res.ok) showToast('Session restored to clock', 'info');
              });
            },
          },
        },
      );
    } else {
      showToast('Track at least 1 second before saving', 'error');
    }
  };

  const handleSaveAndTakeBreak = async () => {
    void triggerAndroidHaptic('light');
    if (metaDebounceRef.current) {
      window.clearTimeout(metaDebounceRef.current);
      metaDebounceRef.current = null;
    }
    await setLectureMeta(lectureInput, selectedSubject, noteInput);
    const res = await saveAndTakeBreak();
    if (res.session) {
      showToast(
        `Saved "${res.session.name}" · ${res.breakMinutes}m break started`,
        'success',
      );
    }
  };

  const handleDiscardImmediate = async () => {
    void triggerAndroidHaptic('medium');
    if (metaDebounceRef.current) {
      window.clearTimeout(metaDebounceRef.current);
      metaDebounceRef.current = null;
    }
    const snap = await discardWithUndo();
    if (snap) {
      showToast('Session discarded', 'info', {
        durationMs: UNDO_WINDOW_MS,
        action: {
          label: 'Undo',
          onClick: () => {
            void undoLastDiscard().then((restored) => {
              if (restored) showToast('Restored session', 'success');
            });
          },
        },
      });
    }
  };

  const handleAdjustByMinutes = async (deltaMinutes: number) => {
    const res = await adjustActiveTimerByMs(deltaMinutes * 60_000);
    setAdjustOpen(false);
    if (res.deltaMs > 0) {
      showToast(`Added ${formatMinutesRounded(res.deltaMs)}`, 'info');
    } else if (res.deltaMs < 0) {
      showToast(`Subtracted ${formatMinutesRounded(Math.abs(res.deltaMs))}`, 'info');
    } else {
      showToast('No elapsed time left to subtract', 'info');
    }
  };

  const handleSaveAndNextSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (metaDebounceRef.current) {
      window.clearTimeout(metaDebounceRef.current);
      metaDebounceRef.current = null;
    }
    await setLectureMeta(lectureInput, selectedSubject, noteInput);
    const saved = await saveAndStartNext(
      nextTitleDraft.trim(),
      selectedSubject,
    );
    setSaveNextOpen(false);
    setNextTitleDraft('');
    if (saved) {
      showToast(`Saved "${saved.name}" · Started next`, 'success');
    }
  };

  const handleDeleteSavedSession = async (id: string) => {
    await deleteSavedSession(id);
    showToast('Session moved out of log', 'info');
  };

  const handleResumeSaved = async (id: string) => {
    const res = await resumeSavedSession(id);
    if (res.ok && res.session) {
      showToast(`Resumed "${res.session.name}"`, 'success');
    } else if (res.message) {
      showToast(res.message, 'error');
    }
  };

  // Plain-English state sentence
  let stateSentence = 'Ready';
  if (onBreak) {
    if (breakRemainingSec < 0) {
      stateSentence = 'Break complete';
    } else if (activeBreak.status === 'paused') {
      stateSentence = 'Break paused';
    } else {
      stateSentence =
        activeBreak.kind === 'long'
          ? `Long break · Round ${pomodoroRoundsCompleted} of ${pomodoroConfig.roundsBeforeLong}`
          : `Short break · Round ${pomodoroRoundsCompleted} of ${pomodoroConfig.roundsBeforeLong}`;
    }
  } else if (activeTimer.status === 'idle') {
    stateSentence =
      timerMode === 'pomodoro'
        ? `Ready · ${pomodoroConfig.focusMinutes}m focus block`
        : 'Ready';
  } else if (isOvertime) {
    stateSentence = 'Overtime · Focus block finished';
  } else if (isBlockComplete) {
    stateSentence = 'Focus block complete';
  } else if (activeTimer.status === 'paused') {
    stateSentence = autoPausedNotice
      ? `Paused by Camera Guard · ${autoPausedNotice.subtractedSeconds}s removed`
      : 'Paused';
  } else {
    stateSentence =
      timerMode === 'pomodoro'
        ? `Focusing · Round ${pomodoroRoundsCompleted + 1} of ${pomodoroConfig.roundsBeforeLong}`
        : 'Focusing';
  }

  // Zen progress bar calculation
  let zenRuleFraction = 0;
  let showZenRule = false;
  if (onBreak) {
    showZenRule = true;
    zenRuleFraction =
      activeBreak.targetSeconds > 0
        ? Math.min(
            1,
            Math.max(
              0,
              (activeBreak.targetSeconds - breakRemainingSec) /
                activeBreak.targetSeconds,
            ),
          )
        : 1;
  } else if (timerMode === 'pomodoro' && pomodoroConfig.focusMinutes > 0) {
    showZenRule = true;
    zenRuleFraction = Math.min(
      1,
      Math.max(0, netElapsedMs / (pomodoroConfig.focusMinutes * 60_000)),
    );
  }

  if (zenMode) {
    return (
      <section className="zen-stage" aria-label="Zen focus stage">
        <div className="zen-title">
          {onBreak
            ? activeBreak.kind === 'long'
              ? 'Long break'
              : 'Short break'
            : lectureInput.trim() || 'Untitled session'}
        </div>

        <div
          className={`zen-clock num ${
            activeTimer.status === 'idle' && !onBreak
              ? 'is-muted'
              : isOvertime
                ? 'is-overtime'
                : onBreak
                  ? 'is-break'
                  : ''
          }`}
        >
          {clockParts.prefix}
          {clockParts.main}
          <span className="secs">{clockParts.secs}</span>
        </div>

        {showZenRule && (
          <div className="zen-minimal-rule" aria-hidden="true">
            <div
              className="zen-minimal-rule-fill"
              style={{ width: `${Math.round(zenRuleFraction * 100)}%` }}
            />
          </div>
        )}

        <div
          className={`focus-controls-row zen-controls-fade ${
            zenControlsFaded ? 'is-faded' : ''
          }`}
          style={{ justifyContent: 'center', marginTop: 'var(--s-7)' }}
        >
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleStartOrToggle()}
          >
            {onBreak ? (
              activeBreak.status === 'running' ? (
                <>
                  <IconPause size={16} /> Pause
                </>
              ) : (
                <>
                  <IconPlay size={16} /> Resume
                </>
              )
            ) : activeTimer.status === 'running' ? (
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

          {onBreak ? (
            <button
              type="button"
              className="btn-outline"
              onClick={() => void skipBreak()}
            >
              Skip break
            </button>
          ) : (
            canActOnActive && (
              <button
                type="button"
                className={`btn-outline ${isOvertime || isBlockComplete ? 'overtime-cta' : ''}`}
                onClick={() => void handleSave()}
              >
                Save
              </button>
            )
          )}
        </div>
      </section>
    );
  }

  return (
    <div className="focus-grid">
      {/* Left: Center Stage */}
      <div className="focus-main-col">
        {/* 1. Mode Switcher (Stopwatch | Focus blocks) */}
        <div
          className={`focus-mode-row ${
            activeTimer.status !== 'idle' || onBreak ? 'is-hidden' : ''
          }`}
        >
          <div className="focus-mode-tabs" role="tablist" aria-label="Timer mode">
            <button
              type="button"
              role="tab"
              aria-selected={timerMode === 'stopwatch'}
              className={`focus-mode-tab ${timerMode === 'stopwatch' ? 'active' : ''}`}
              onClick={() =>
                void setTimerModeConfig({ timerMode: 'stopwatch' })
              }
            >
              Stopwatch
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={timerMode === 'pomodoro'}
              className={`focus-mode-tab ${timerMode === 'pomodoro' ? 'active' : ''}`}
              onClick={() => void setTimerModeConfig({ timerMode: 'pomodoro' })}
            >
              Focus blocks
            </button>
          </div>

          {timerMode === 'pomodoro' && (
            <div className="focus-preset-row" ref={customPopoverRef}>
              {POMODORO_PRESET_ORDER.map((presetId) => {
                if (presetId === 'custom') {
                  return (
                    <div key="custom" className="popover-anchor">
                      <button
                        type="button"
                        className={`focus-preset-btn ${
                          pomodoroConfig.preset === 'custom' ? 'active' : ''
                        }`}
                        aria-expanded={customPopoverOpen}
                        onClick={() => setCustomPopoverOpen((prev) => !prev)}
                      >
                        Custom
                      </button>

                      {customPopoverOpen && (
                        <div
                          className="floating-popover"
                          role="dialog"
                          aria-label="Custom focus block settings"
                        >
                          <div className="popover-stepper-grid">
                            <label className="popover-field-label">
                              Focus min
                              <input
                                type="number"
                                className="field-input num"
                                min={POMODORO_LIMITS.focusMin}
                                max={POMODORO_LIMITS.focusMax}
                                value={pomodoroConfig.focusMinutes}
                                onChange={(e) =>
                                  void setTimerModeConfig({
                                    preset: 'custom',
                                    focusMinutes: clampPomodoroValue(
                                      Number(e.target.value),
                                      POMODORO_LIMITS.focusMin,
                                      POMODORO_LIMITS.focusMax,
                                      pomodoroConfig.focusMinutes,
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label className="popover-field-label">
                              Short break min
                              <input
                                type="number"
                                className="field-input num"
                                min={POMODORO_LIMITS.shortBreakMin}
                                max={POMODORO_LIMITS.shortBreakMax}
                                value={pomodoroConfig.shortBreakMinutes}
                                onChange={(e) =>
                                  void setTimerModeConfig({
                                    preset: 'custom',
                                    shortBreakMinutes: clampPomodoroValue(
                                      Number(e.target.value),
                                      POMODORO_LIMITS.shortBreakMin,
                                      POMODORO_LIMITS.shortBreakMax,
                                      pomodoroConfig.shortBreakMinutes,
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label className="popover-field-label">
                              Long break min
                              <input
                                type="number"
                                className="field-input num"
                                min={POMODORO_LIMITS.longBreakMin}
                                max={POMODORO_LIMITS.longBreakMax}
                                value={pomodoroConfig.longBreakMinutes}
                                onChange={(e) =>
                                  void setTimerModeConfig({
                                    preset: 'custom',
                                    longBreakMinutes: clampPomodoroValue(
                                      Number(e.target.value),
                                      POMODORO_LIMITS.longBreakMin,
                                      POMODORO_LIMITS.longBreakMax,
                                      pomodoroConfig.longBreakMinutes,
                                    ),
                                  })
                                }
                              />
                            </label>
                            <label className="popover-field-label">
                              Rounds to long break
                              <input
                                type="number"
                                className="field-input num"
                                min={POMODORO_LIMITS.roundsMin}
                                max={POMODORO_LIMITS.roundsMax}
                                value={pomodoroConfig.roundsBeforeLong}
                                onChange={(e) =>
                                  void setTimerModeConfig({
                                    preset: 'custom',
                                    roundsBeforeLong: clampPomodoroValue(
                                      Number(e.target.value),
                                      POMODORO_LIMITS.roundsMin,
                                      POMODORO_LIMITS.roundsMax,
                                      pomodoroConfig.roundsBeforeLong,
                                    ),
                                  })
                                }
                              />
                            </label>
                          </div>

                          <div className="popover-divider" />

                          <label
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              fontSize: 'var(--t-meta)',
                            }}
                          >
                            <span>Flow-state overtime past 00:00</span>
                            <span className="ink-switch">
                              <input
                                type="checkbox"
                                checked={pomodoroConfig.flowOvertimeEnabled}
                                onChange={(e) =>
                                  void setTimerModeConfig({
                                    flowOvertimeEnabled: e.target.checked,
                                  })
                                }
                              />
                              <span className="ink-switch-track">
                                <span className="ink-switch-thumb" />
                              </span>
                            </span>
                          </label>

                          <label
                            style={{
                              display: 'flex',
                              justifyContent: 'space-between',
                              alignItems: 'center',
                              fontSize: 'var(--t-meta)',
                            }}
                          >
                            <span>Auto-start break when block ends</span>
                            <span className="ink-switch">
                              <input
                                type="checkbox"
                                checked={pomodoroConfig.autoStartBreak}
                                onChange={(e) =>
                                  void setTimerModeConfig({
                                    autoStartBreak: e.target.checked,
                                  })
                                }
                              />
                              <span className="ink-switch-track">
                                <span className="ink-switch-thumb" />
                              </span>
                            </span>
                          </label>
                        </div>
                      )}
                    </div>
                  );
                }

                const def = POMODORO_PRESETS[presetId];
                return (
                  <button
                    key={presetId}
                    type="button"
                    className={`focus-preset-btn num ${
                      pomodoroConfig.preset === presetId ? 'active' : ''
                    }`}
                    onClick={() => {
                      setCustomPopoverOpen(false);
                      void setTimerModeConfig({
                        preset: presetId,
                        focusMinutes: def.focusMinutes,
                        shortBreakMinutes: def.shortBreakMinutes,
                        longBreakMinutes: def.longBreakMinutes,
                        roundsBeforeLong: def.roundsBeforeLong,
                      });
                    }}
                  >
                    {def.label.replace(/\s+/g, '')}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        {/* 2. Borderless Title Input */}
        <div className="focus-title-row">
          {onBreak ? (
            <div className="focus-break-next">
              Break · Next: Round {pomodoroRoundsCompleted + 1} of{' '}
              {pomodoroConfig.roundsBeforeLong}
              {lectureInput.trim() ? ` (${lectureInput.trim()})` : ''}
            </div>
          ) : (
            <input
              type="text"
              className="focus-title-input"
              placeholder="What are you focusing on?"
              aria-label="Session title"
              value={lectureInput}
              onChange={(e) => handleTitleChange(e.target.value)}
            />
          )}
        </div>

        {/* 3. Slug Line (Subject · Chapter · Video length · Note) */}
        <SlugPopovers
          openSlug={openSlug}
          onOpenSlugChange={setOpenSlug}
          disabled={onBreak}
          subject={selectedSubject}
          chapter={activeTimer.chapter ?? null}
          videoDurationSeconds={activeTimer.videoDurationSeconds ?? null}
          note={noteInput}
          onSelectSubject={handleSelectSubject}
          onSelectChapter={(ch) => {
            void setActiveChapter(ch);
          }}
          onCommitVideoLength={async (sec) => {
            await setActiveVideoDuration(sec);
          }}
          onChangeNote={handleNoteChange}
          onBlurNote={handleBlurNote}
        />

        {/* 4. Hero Serif Clock */}
        <div
          className={`focus-clock num ${
            activeTimer.status === 'idle' && !onBreak
              ? 'is-muted'
              : isOvertime
                ? 'is-overtime'
                : onBreak
                  ? 'is-break'
                  : ''
          }`}
        >
          {clockParts.prefix}
          {clockParts.main}
          <span className="secs">{clockParts.secs}</span>
        </div>

        {/* 5. Calm State Sentence */}
        <div className="focus-state-line">
          <span className="state-dot" aria-hidden="true" />
          <span>{stateSentence}</span>
          {autoPausedNotice && activeTimer.status === 'paused' && !onBreak && (
            <button
              type="button"
              className="inline-text-action"
              onClick={() =>
                void addBackCameraGrace().then((res) => {
                  if (res.addedBackSeconds > 0) {
                    showToast(
                      `Added back ${res.addedBackSeconds}s to active session`,
                      'info',
                    );
                  }
                })
              }
            >
              Add back
            </button>
          )}
          {presenceStatus === 'error' && presenceError && !onBreak && (
            <span style={{ color: 'var(--ink-3)' }}>· Camera unavailable</span>
          )}
        </div>

        {/* 6. Controls Row */}
        <div className="focus-controls-row">
          <button
            type="button"
            className="btn-primary"
            onClick={() => void handleStartOrToggle()}
          >
            {onBreak ? (
              activeBreak.status === 'running' ? (
                <>
                  <IconPause size={16} /> Pause break
                </>
              ) : (
                <>
                  <IconPlay size={16} /> Resume break
                </>
              )
            ) : activeTimer.status === 'running' ? (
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

          {onBreak ? (
            <>
              <button
                type="button"
                className="btn-outline"
                onClick={() => void skipBreak()}
              >
                Skip break
              </button>
              <button
                type="button"
                className="btn-outline num"
                onClick={() => void extendBreak(5)}
              >
                +5 min
              </button>
            </>
          ) : canActOnActive ? (
            <>
              {(isOvertime || isBlockComplete) && (
                <button
                  type="button"
                  className="btn-outline overtime-cta"
                  onClick={() => void handleSaveAndTakeBreak()}
                >
                  Save & Take Break
                </button>
              )}

              <button
                type="button"
                className="btn-outline"
                onClick={() => void handleSave()}
              >
                Save
              </button>

              <div className="popover-anchor" ref={adjustPopoverRef}>
                <button
                  type="button"
                  className="btn-outline"
                  aria-expanded={adjustOpen}
                  onClick={() => {
                    setSaveNextOpen(false);
                    setAdjustOpen((prev) => !prev);
                  }}
                >
                  Adjust
                </button>

                {adjustOpen && (
                  <div
                    className="floating-popover compact"
                    role="dialog"
                    aria-label="Adjust active timer"
                  >
                    <div className="popover-group-heading">
                      Shift active session time
                    </div>
                    <div className="adjust-preset-grid">
                      {[-5, -1, 1, 5].map((mins) => (
                        <button
                          key={mins}
                          type="button"
                          className="btn-outline-sm num"
                          onClick={() => void handleAdjustByMinutes(mins)}
                        >
                          {mins > 0 ? `+${mins}m` : `${mins}m`}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div className="popover-anchor" ref={saveNextPopoverRef}>
                <button
                  type="button"
                  className="btn-quiet"
                  aria-expanded={saveNextOpen}
                  onClick={() => {
                    setAdjustOpen(false);
                    setNextTitleDraft('');
                    setSaveNextOpen((prev) => !prev);
                  }}
                >
                  Save & Next
                </button>

                {saveNextOpen && (
                  <form
                    className="floating-popover compact"
                    onSubmit={handleSaveAndNextSubmit}
                  >
                    <label className="popover-field-label">
                      Next session title
                      <input
                        type="text"
                        className="field-input"
                        placeholder="Optional title for next block"
                        autoFocus
                        value={nextTitleDraft}
                        onChange={(e) => setNextTitleDraft(e.target.value)}
                      />
                    </label>
                    <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 'var(--s-2)' }}>
                      <button
                        type="button"
                        className="btn-quiet btn-quiet-sm"
                        onClick={() => setSaveNextOpen(false)}
                      >
                        Cancel
                      </button>
                      <button type="submit" className="btn-primary-sm">
                        Save & Start
                      </button>
                    </div>
                  </form>
                )}
              </div>

              <button
                type="button"
                className="discard-quiet-btn"
                onClick={() => void handleDiscardImmediate()}
              >
                Discard
              </button>
            </>
          ) : flowmodoroSuggestion ? (
            <>
              <button
                type="button"
                className="btn-outline num"
                onClick={() => {
                  const mins = flowmodoroSuggestion.breakMinutes;
                  dismissFlowmodoroSuggestion();
                  void startBreak(mins, 'short');
                }}
              >
                Take {flowmodoroSuggestion.breakMinutes}m break
              </button>
              <button
                type="button"
                className="btn-quiet"
                onClick={() => dismissFlowmodoroSuggestion()}
              >
                Dismiss
              </button>
            </>
          ) : null}
        </div>

        {/* 7. Secondary Quiet Line */}
        <div className="focus-secondary-line">
          {lastDiscardUndo ? (
            <button
              type="button"
              className="focus-secondary-btn num"
              onClick={() =>
                void undoLastDiscard().then((restored) => {
                  if (restored) showToast('Restored discarded session', 'success');
                })
              }
            >
              Undo discard — “{lastDiscardUndo.snapshot.lectureName || 'Untitled'}” (
              {formatClock(lastDiscardUndo.snapshot.accumulatedMs)})
            </button>
          ) : (
            activeTimer.status === 'idle' &&
            !onBreak &&
            latestTodaySession && (
              <button
                type="button"
                className="focus-secondary-btn num"
                onClick={() => void handleResumeSaved(latestTodaySession.id)}
              >
                Resume last — “{latestTodaySession.name}” (
                {formatMs(latestTodaySession.totalMs, true)})
              </button>
            )
          )}
        </div>
      </div>

      {/* Right Column: Today Margin (hidden < 1100px; opens as drawer there) */}
      <TodayMargin
        sessions={todaySessions}
        customTagsJson={settings.custom_tags_json}
        desktopInline
        onResumeSession={(id) => void handleResumeSaved(id)}
        onEditSession={(session) => setEditingSession(session)}
        onAdjustSession={adjustSavedSessionByMs}
        onDeleteSession={handleDeleteSavedSession}
      />

      {/* Bottom Row: The Day Rule */}
      <DayRule
        sessions={sessions}
        todayKey={todayStr}
        goalMs={dailyGoalMs}
        activeStatus={activeTimer.status}
        activeNetMs={netElapsedMs}
        activeOvertimeSeconds={
          timerMode === 'pomodoro' && pomoDisplay?.phase === 'overtime'
            ? Math.round(pomoDisplay.overtimeMs / 1000)
            : 0
        }
        activeTitle={lectureInput.trim() || 'Active session'}
        activeSubject={selectedSubject}
        activeStartedAtIso={activeTimer.sessionStartedAtIso}
        nowMs={nowMs}
        todaySessionCount={todaySessions.length}
        onSelectSession={(session) => setEditingSession(session)}
        onOpenTodayDrawer={() => setTodayDrawerOpen(true)}
        showDrawerTrigger={isNarrowLayout}
      />

      {/* Slide-Over Today Drawer (< 1100px) */}
      {todayDrawerOpen && (
        <div
          className="today-drawer-scrim"
          onClick={() => setTodayDrawerOpen(false)}
        >
          <div
            className="today-drawer-panel"
            role="dialog"
            aria-label="Today's saved sessions"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="today-drawer-head">
              <h2 className="section-heading">Today</h2>
              <button
                type="button"
                className="btn-quiet btn-quiet-sm"
                onClick={() => setTodayDrawerOpen(false)}
                aria-label="Close Today drawer"
              >
                <IconX size={16} />
              </button>
            </div>
            <TodayMargin
              sessions={todaySessions}
              customTagsJson={settings.custom_tags_json}
              hideHeading
              onResumeSession={(id) => {
                setTodayDrawerOpen(false);
                void handleResumeSaved(id);
              }}
              onEditSession={(session) => {
                setTodayDrawerOpen(false);
                setEditingSession(session);
              }}
              onAdjustSession={adjustSavedSessionByMs}
              onDeleteSession={handleDeleteSavedSession}
            />
          </div>
        </div>
      )}

      {/* Shared Session Edit Dialog */}
      <EditSessionDialog
        session={editingSession}
        onClose={() => setEditingSession(null)}
        onSave={async (id, patch) => {
          await editSavedSession(id, patch);
          showToast('Session updated', 'success');
        }}
        onDelete={async (id) => {
          await handleDeleteSavedSession(id);
        }}
      />
    </div>
  );
}

export default Stopwatch;
