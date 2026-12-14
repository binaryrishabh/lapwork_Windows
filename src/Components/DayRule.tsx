import React, { useMemo, useState } from 'react';
import type { StudySession, TimerStatus } from '../types/study';
import { computeDayRuleModel, type DayRuleSegment } from '../utils/dayRule';
import { formatGoalHours, formatMs } from '../utils/formatTime';

interface DayRuleProps {
  sessions: ReadonlyArray<StudySession>;
  todayKey: string;
  goalMs: number;
  activeStatus?: TimerStatus;
  activeNetMs?: number;
  activeOvertimeSeconds?: number;
  activeTitle?: string;
  activeSubject?: string;
  activeStartedAtIso?: string | null;
  nowMs?: number;
  todaySessionCount: number;
  onSelectSession?: (session: StudySession) => void;
  onOpenTodayDrawer?: () => void;
  showDrawerTrigger?: boolean;
}

const DayRule: React.FC<DayRuleProps> = ({
  sessions,
  todayKey,
  goalMs,
  activeStatus,
  activeNetMs,
  activeOvertimeSeconds,
  activeTitle,
  activeSubject,
  activeStartedAtIso,
  nowMs,
  todaySessionCount,
  onSelectSession,
  onOpenTodayDrawer,
  showDrawerTrigger = false,
}) => {
  const [hoveredSeg, setHoveredSeg] = useState<DayRuleSegment | null>(null);

  const activeWholeSec = Math.max(0, Math.floor((activeNetMs ?? 0) / 1000));
  const nowWholeSec = Math.floor((nowMs ?? Date.now()) / 1000);

  const model = useMemo(
    () =>
      computeDayRuleModel({
        sessions,
        todayKey,
        goalSeconds: Math.max(1800, Math.round(goalMs / 1000)),
        activeStatus,
        activeNetMs: activeWholeSec * 1000,
        activeOvertimeSeconds,
        activeTitle,
        activeSubject,
        activeStartedAtIso,
        nowMs: nowWholeSec * 1000,
      }),
    [
      sessions,
      todayKey,
      goalMs,
      activeStatus,
      activeWholeSec,
      activeOvertimeSeconds,
      activeTitle,
      activeSubject,
      activeStartedAtIso,
      nowWholeSec,
    ],
  );

  const sessionCountLabel = `${todaySessionCount} session${
    todaySessionCount === 1 ? '' : 's'
  }`;

  return (
    <section className="day-rule" aria-label="Today's study day rule">
      <div className="day-rule-header">
        <div className="day-rule-total num">
          Today <strong>{formatMs(model.totalSeconds * 1000, true)}</strong> of{' '}
          {formatGoalHours(goalMs)}
        </div>

        {showDrawerTrigger && onOpenTodayDrawer ? (
          <button
            type="button"
            className="day-rule-count-btn interactive num"
            onClick={onOpenTodayDrawer}
          >
            {sessionCountLabel}
          </button>
        ) : (
          <span className="day-rule-count-btn num">{sessionCountLabel}</span>
        )}
      </div>

      <div className="day-rule-track-wrap">
        {hoveredSeg && (
          <div
            className="day-rule-tooltip num"
            style={{
              left: `${Math.min(92, Math.max(8, hoveredSeg.leftPct + hoveredSeg.widthPct / 2))}%`,
            }}
            role="tooltip"
          >
            <strong>{hoveredSeg.title}</strong> ·{' '}
            {formatMs(hoveredSeg.durationSeconds * 1000, true)}
            {hoveredSeg.startTimeLabel ? ` · started ${hoveredSeg.startTimeLabel}` : ''}
          </div>
        )}

        <div className="day-rule-track">
          <div
            className="day-rule-goal-mark"
            style={{ left: `${model.goalPct}%` }}
            aria-hidden="true"
          />

          {model.segments.map((seg) =>
            seg.kind === 'saved' && seg.session ? (
              <button
                key={seg.id}
                type="button"
                className="day-rule-seg saved"
                style={{
                  left: `${seg.leftPct}%`,
                  width: `max(3px, ${seg.widthPct}%)`,
                }}
                aria-label={`${seg.title}, ${formatMs(seg.durationSeconds * 1000, true)}`}
                onMouseEnter={() => setHoveredSeg(seg)}
                onMouseLeave={() => setHoveredSeg(null)}
                onFocus={() => setHoveredSeg(seg)}
                onBlur={() => setHoveredSeg(null)}
                onClick={() => onSelectSession?.(seg.session!)}
              />
            ) : (
              <div
                key={seg.id}
                className={`day-rule-seg ${seg.kind}`}
                style={{
                  left: `${seg.leftPct}%`,
                  width: `max(3px, ${seg.widthPct}%)`,
                }}
                aria-hidden="true"
              />
            ),
          )}
        </div>
      </div>

      <div className="day-rule-ticks" aria-hidden="true">
        {model.hourTicks.map((tick) => (
          <span
            key={tick.hour}
            className="day-rule-tick num"
            style={{ left: `${tick.leftPct}%` }}
          >
            <span className="day-rule-tick-mark" />
            {tick.showLabel && <span>{tick.label}</span>}
          </span>
        ))}
      </div>
    </section>
  );
};

export default DayRule;
