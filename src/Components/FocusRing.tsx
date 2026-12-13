import React, { useMemo } from 'react';
import type {
  BreakState,
  PomodoroConfig,
  StudyTag,
  TimerMode,
  TimerStatus,
} from '../types/study';
import {
  formatClock,
  formatGoalHours,
  formatMinutesRounded,
} from '../utils/formatTime';
import {
  computeBreakRemainingSeconds,
  computePomodoroDisplay,
  formatMmSs,
} from '../utils/pomodoro';

interface FocusRingProps {
  status: TimerStatus;
  elapsedMs: number;
  rawElapsedMs: number;
  subtractedMs: number;
  liveTodayTotalMs: number;
  dailyGoalMs: number;
  tagMeta: StudyTag;
  timerMode?: TimerMode;
  pomodoroConfig?: PomodoroConfig;
  pomodoroRoundsCompleted?: number;
  activeBreak?: BreakState;
  nowMs?: number;
}

const DIAL_CENTER = 180;
const BEZEL_OUTER_R = 172;
const GOAL_RING_R = 148;
const SWEEP_DOT_R = 169;
const GOAL_CIRCUMFERENCE = 2 * Math.PI * GOAL_RING_R;

interface TickGeometry {
  index: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  major: boolean;
}

const BEZEL_TICKS: readonly TickGeometry[] = Array.from({ length: 60 }, (_, i) => {
  const angle = (i / 60) * 2 * Math.PI - Math.PI / 2;
  const major = i % 5 === 0;
  const innerR = major ? 161 : 165.5;
  return {
    index: i,
    x1: DIAL_CENTER + innerR * Math.cos(angle),
    y1: DIAL_CENTER + innerR * Math.sin(angle),
    x2: DIAL_CENTER + BEZEL_OUTER_R * Math.cos(angle),
    y2: DIAL_CENTER + BEZEL_OUTER_R * Math.sin(angle),
    major,
  };
});

const StaticDialTicks = React.memo(() => (
  <g aria-hidden="true">
    {BEZEL_TICKS.map((t) => (
      <line
        key={t.index}
        x1={t.x1}
        y1={t.y1}
        x2={t.x2}
        y2={t.y2}
        stroke={t.major ? 'var(--dial-tick-major)' : 'var(--dial-tick)'}
        strokeWidth={t.major ? 1.6 : 1}
        strokeLinecap="round"
      />
    ))}
  </g>
));

const FocusRing: React.FC<FocusRingProps> = React.memo(
  ({
    status,
    elapsedMs,
    rawElapsedMs,
    subtractedMs,
    liveTodayTotalMs,
    dailyGoalMs,
    tagMeta,
    timerMode = 'stopwatch',
    pomodoroConfig,
    pomodoroRoundsCompleted = 0,
    activeBreak,
    nowMs = Date.now(),
  }) => {
    const isOnBreak = Boolean(activeBreak && activeBreak.status !== 'idle');
    const breakRemainingSec =
      isOnBreak && activeBreak
        ? computeBreakRemainingSeconds(activeBreak, nowMs)
        : 0;
    const breakProgressRatio =
      isOnBreak && activeBreak && activeBreak.targetSeconds > 0
        ? Math.min(
            1,
            Math.max(0, 1 - breakRemainingSec / activeBreak.targetSeconds),
          )
        : 0;

    const isPomodoro = !isOnBreak && timerMode === 'pomodoro' && Boolean(pomodoroConfig);
    const pomDisplay =
      isPomodoro && pomodoroConfig
        ? computePomodoroDisplay(
            elapsedMs,
            pomodoroConfig.focusMinutes,
            pomodoroConfig.flowOvertimeEnabled,
          )
        : null;

    const effectiveStatus: TimerStatus = isOnBreak
      ? activeBreak!.status
      : status;

    const safeGoalMs = Math.max(1, dailyGoalMs);
    const goalRatio = Math.min(1, Math.max(0, liveTodayTotalMs / safeGoalMs));
    const goalPct = Math.min(100, Math.round(goalRatio * 100));
    const arcRatio = isOnBreak
      ? breakProgressRatio
      : pomDisplay && status !== 'idle'
        ? pomDisplay.progressRatio
        : goalRatio;
    const dashOffset = GOAL_CIRCUMFERENCE * (1 - arcRatio);

    const sweepClockMs = isOnBreak
      ? breakRemainingSec * 1000
      : elapsedMs;
    const { sweepAngleDeg, litTick } = useMemo(() => {
      const secondsInMinute = (sweepClockMs % 60_000) / 1000;
      const idx = Math.floor(secondsInMinute) % 60;
      return {
        sweepAngleDeg: (sweepClockMs / 1000) * 6,
        litTick: BEZEL_TICKS[idx] || null,
      };
    }, [sweepClockMs]);

  const accentStroke =
    isOnBreak
      ? 'var(--accent-paused)'
      : effectiveStatus === 'running'
        ? 'var(--accent-running)'
        : effectiveStatus === 'paused'
          ? 'var(--accent-paused)'
          : 'var(--accent-primary)';

  const dialStateLabel = isOnBreak
    ? activeBreak!.status === 'paused'
      ? 'BREAK · PAUSED'
      : activeBreak!.kind === 'long'
        ? 'LONG BREAK'
        : activeBreak!.kind === 'flow'
          ? 'FLOW BREAK'
          : 'SHORT BREAK'
    : pomDisplay
      ? pomDisplay.phase === 'overtime'
        ? 'FLOW OVERTIME'
        : status === 'running'
          ? `FOCUS · ${pomodoroConfig!.focusMinutes}M`
          : status === 'paused'
            ? 'PAUSED'
            : `POMODORO · ${pomodoroConfig!.focusMinutes}M`
      : status === 'running'
        ? 'FOCUSING'
        : status === 'paused'
          ? 'PAUSED'
          : 'READY';

  const heroClockText = isOnBreak
    ? formatMmSs(breakRemainingSec)
    : pomDisplay
      ? status === 'idle'
        ? formatMmSs(pomodoroConfig!.focusMinutes * 60)
        : pomDisplay.phase === 'overtime'
          ? `+${formatClock(pomDisplay.overtimeMs)}`
          : formatMmSs(Math.ceil(pomDisplay.remainingMs / 1000))
      : formatClock(elapsedMs);

  return (
    <div className={`focus-dial-shell state-${effectiveStatus}`}>
      <svg
        className="focus-dial-svg"
        viewBox="0 0 360 360"
        role="img"
        aria-label={`Session clock ${heroClockText}, daily goal ${goalPct}%`}
      >
        <defs>
          <radialGradient id="lapworkDialFace" cx="50%" cy="45%" r="55%">
            <stop offset="0%" stopColor="var(--dial-face-top)" />
            <stop offset="100%" stopColor="var(--dial-face-edge)" />
          </radialGradient>
        </defs>

        {/* Subtle recessed instrument face */}
        <circle
          cx={DIAL_CENTER}
          cy={DIAL_CENTER}
          r={144}
          fill="url(#lapworkDialFace)"
          stroke="var(--border-hairline)"
          strokeWidth="1"
        />

        {/* Outer 60-tick precision bezel (memoized static geometry + single active tick) */}
        <StaticDialTicks />
        {effectiveStatus !== 'idle' && litTick && (
          <line
            aria-hidden="true"
            x1={litTick.x1}
            y1={litTick.y1}
            x2={litTick.x2}
            y2={litTick.y2}
            stroke={accentStroke}
            strokeWidth={2.2}
            strokeLinecap="round"
            opacity={0.95}
          />
        )}

        {/* Inner daily goal track & active progress arc */}
        <circle
          cx={DIAL_CENTER}
          cy={DIAL_CENTER}
          r={GOAL_RING_R}
          fill="none"
          stroke="var(--dial-track)"
          strokeWidth="4.5"
        />
        <circle
          cx={DIAL_CENTER}
          cy={DIAL_CENTER}
          r={GOAL_RING_R}
          fill="none"
          stroke={accentStroke}
          strokeWidth="4.5"
          strokeLinecap="round"
          strokeDasharray={GOAL_CIRCUMFERENCE}
          strokeDashoffset={dashOffset}
          transform={`rotate(-90 ${DIAL_CENTER} ${DIAL_CENTER})`}
          className="dial-goal-arc"
        />

        {/* Second-sweep orbital beacon */}
        {effectiveStatus !== 'idle' && (
          <g
            aria-hidden="true"
            className={
              effectiveStatus === 'running' && sweepClockMs >= 250
                ? 'dial-sweep-arm smooth'
                : 'dial-sweep-arm'
            }
            style={{ transform: `rotate(${sweepAngleDeg}deg)` }}
          >
            <circle
              cx={DIAL_CENTER}
              cy={DIAL_CENTER - SWEEP_DOT_R}
              r={7.5}
              fill={accentStroke}
              opacity={effectiveStatus === 'running' ? 0.24 : 0.14}
            />
            <circle
              cx={DIAL_CENTER}
              cy={DIAL_CENTER - SWEEP_DOT_R}
              r={3.2}
              fill={accentStroke}
            />
          </g>
        )}
      </svg>

      {/* Crisp Center Digital Readout */}
      <div className="focus-dial-inner">
        <span className={`dial-state-caption state-${effectiveStatus}`}>
          <span className="dial-state-dot" />
          {dialStateLabel}
        </span>

        <div className={`hero-clock mono state-${effectiveStatus}`} aria-live="off">
          {heroClockText}
        </div>

        {isOnBreak ? (
          <div className="dial-meta-footer">
            <span className="dial-goal-meta mono">
              Rest &amp; recharge · Excluded from study total
            </span>
          </div>
        ) : subtractedMs !== 0 ? (
          <div
            className={`adjusted-pill mono${subtractedMs < 0 ? ' added' : ''}`}
          >
            {subtractedMs > 0
              ? `Adjusted −${formatMinutesRounded(subtractedMs)} (Raw ${formatClock(rawElapsedMs)})`
              : `Added +${formatMinutesRounded(Math.abs(subtractedMs))} (Raw ${formatClock(rawElapsedMs)})`}
          </div>
        ) : (
          <div className="dial-meta-footer">
            <span className="subject-pill" data-subject={tagMeta.colorToken}>
              <span className="subject-dot" />
              {tagMeta.label}
            </span>
            <span className="dial-goal-meta mono">
              {pomDisplay
                ? `Round ${pomodoroRoundsCompleted + 1}/${pomodoroConfig!.roundsBeforeLong} · ${goalPct}% goal`
                : `${goalPct}% of ${formatGoalHours(safeGoalMs)}`}
            </span>
          </div>
        )}
      </div>
    </div>
  );
  },
);

export default FocusRing;
