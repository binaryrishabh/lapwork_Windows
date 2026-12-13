import React, { useMemo, useState } from 'react';
import {
  DEFAULT_WEEKDAY_GOAL_HOURS,
  getDailyGoalMs,
  useStudyStore,
} from './store/useStudyStore';
import { getLocalDateKey, type StudySession } from './types/study';
import { formatFullDate, formatMs } from './utils/formatTime';
import {
  computeStudyStreaks,
  computeSubjectChapterStats,
  extractDateKey,
} from './utils/studyMetrics';
import { getActiveTagsFromSettings, getSubjectMeta } from './utils/subjects';
import { formatVideoLength } from './utils/videoLength';
import StatsCards, { type AnalyticsSummary } from './Components/StatsCards';
import TimeChart, { type ChartBarPoint } from './Components/TimeChart';
import { showToast } from './Components/Toast';
import {
  IconCheck,
  IconChevronDown,
  IconEdit,
  IconPlus,
  IconTrash,
  IconVideo,
  IconX,
} from './Components/icons';

type AnalyticsPeriod = 'week' | 'month' | 'year';

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function Stats() {
  const sessions = useStudyStore((s) => s.sessions);
  const chapters = useStudyStore((s) => s.chapters);
  const settings = useStudyStore((s) => s.settings);
  const breakHistoryByDate = useStudyStore((s) => s.breakHistoryByDate);
  const toggleChapterDone = useStudyStore((s) => s.toggleChapterDone);
  const addChapter = useStudyStore((s) => s.addChapter);
  const renameChapter = useStudyStore((s) => s.renameChapter);
  const deleteChapter = useStudyStore((s) => s.deleteChapter);
  const [period, setPeriod] = useState<AnalyticsPeriod>('week');
  const [expandedSubjects, setExpandedSubjects] = useState<Record<string, boolean>>({});
  const [newChapterDrafts, setNewChapterDrafts] = useState<Record<string, string>>({});
  const [editingChapterId, setEditingChapterId] = useState<string | null>(null);
  const [editingChapterName, setEditingChapterName] = useState('');

  const chapterGroups = useMemo(
    () => computeSubjectChapterStats(sessions, chapters, settings.custom_tags_json),
    [sessions, chapters, settings.custom_tags_json],
  );

  const toggleSubjectExpanded = (subject: string) => {
    setExpandedSubjects((prev) => ({
      ...prev,
      [subject]: !prev[subject],
    }));
  };

  const handleToggleChapterDoneClick = async (
    chapterId: string | null,
    subject: string,
    name: string,
  ) => {
    if (chapterId) {
      await toggleChapterDone(chapterId);
      return;
    }
    const created = await addChapter(subject, name);
    if (created) {
      await toggleChapterDone(created.id, true);
    }
  };

  const handleAddChapterSubmit = async (subject: string) => {
    const draft = (newChapterDrafts[subject] || '').trim();
    if (!draft) return;
    const created = await addChapter(subject, draft);
    setNewChapterDrafts((prev) => ({ ...prev, [subject]: '' }));
    if (created) {
      showToast(`Added "${created.name}" to ${subject}`, 'success');
    }
  };

  const handleSaveChapterRename = async (id: string) => {
    const clean = editingChapterName.trim();
    setEditingChapterId(null);
    if (!clean) return;
    await renameChapter(id, clean);
    showToast('Chapter renamed', 'success');
  };

  const weekdayGoalHours =
    Number(settings.weekday_goal_hours ?? DEFAULT_WEEKDAY_GOAL_HOURS) ||
    DEFAULT_WEEKDAY_GOAL_HOURS;

  const { summary, chartPoints, subjectBreakdown, periodLabel, videoCoverage } = useMemo(() => {
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const streaks = computeStudyStreaks(sessions, now);

    // Group active sessions by local YYYY-MM-DD
    const daySessionsMap = new Map<string, StudySession[]>();
    for (const s of sessions) {
      if (s.deletedAt) continue;
      const key =
        extractDateKey(s.date) ||
        extractDateKey(s.startedAt) ||
        extractDateKey(s.createdAt);
      if (!key) continue;
      const list = daySessionsMap.get(key) || [];
      list.push(s);
      daySessionsMap.set(key, list);
    }

    const points: ChartBarPoint[] = [];
    const periodSessions: StudySession[] = [];
    let totalMs = 0;
    let bestDayMs = 0;
    let bestDayLabel = '';
    let goalDaysMet = 0;
    let totalPeriodDays = 0;

    if (period === 'week' || period === 'month') {
      const numDays = period === 'week' ? 7 : 30;
      totalPeriodDays = numDays;

      for (let offset = numDays - 1; offset >= 0; offset--) {
        const d = new Date(now);
        d.setDate(now.getDate() - offset);
        const key = getLocalDateKey(d);
        const dayList = daySessionsMap.get(key) || [];
        const dayMs = dayList.reduce(
          (sum, item) => sum + Math.max(0, item.totalMs),
          0,
        );
        const goalMs = getDailyGoalMs(settings, d);

        periodSessions.push(...dayList);
        totalMs += dayMs;
        if (dayMs > bestDayMs) {
          bestDayMs = dayMs;
          bestDayLabel = formatFullDate(key);
        }
        if (dayMs >= goalMs && goalMs > 0) {
          goalDaysMet += 1;
        }

        points.push({
          key,
          label: formatFullDate(key),
          shortLabel:
            period === 'week'
              ? d.toLocaleDateString('en-IN', { weekday: 'short' })
              : `${d.getDate()}/${d.getMonth() + 1}`,
          totalMs: dayMs,
          hours: Math.round((dayMs / 3_600_000) * 100) / 100,
          sessionCount: dayList.length,
          targetHours: goalMs / 3_600_000,
        });
      }
    } else {
      // Year: 12 months of current year
      const year = now.getFullYear();
      const startOfYear = new Date(year, 0, 1);
      const dayOfYear =
        Math.floor((now.getTime() - startOfYear.getTime()) / 86_400_000) + 1;
      totalPeriodDays = Math.max(1, dayOfYear);

      for (let m = 0; m < 12; m++) {
        const prefix = `${year}-${String(m + 1).padStart(2, '0')}-`;
        let monthMs = 0;
        let monthCount = 0;

        daySessionsMap.forEach((dayList, key) => {
          if (!key.startsWith(prefix)) return;
          const dayMs = dayList.reduce(
            (sum, item) => sum + Math.max(0, item.totalMs),
            0,
          );
          periodSessions.push(...dayList);
          monthMs += dayMs;
          monthCount += dayList.length;
          if (dayMs > bestDayMs) {
            bestDayMs = dayMs;
            bestDayLabel = formatFullDate(key);
          }

          const [yy, mm, dd] = key.split('-').map(Number);
          const dayDate = new Date(yy, mm - 1, dd);
          if (dayDate <= now && dayMs >= getDailyGoalMs(settings, dayDate)) {
            goalDaysMet += 1;
          }
        });

        totalMs += monthMs;
        points.push({
          key: `${year}-${m + 1}`,
          label: `${MONTH_NAMES[m]} ${year}`,
          shortLabel: MONTH_NAMES[m],
          totalMs: monthMs,
          hours: Math.round((monthMs / 3_600_000) * 100) / 100,
          sessionCount: monthCount,
        });
      }
    }

    const dailyAvgMs = Math.round(totalMs / Math.max(1, totalPeriodDays));
    const goalHitRate = Math.round(
      (goalDaysMet / Math.max(1, totalPeriodDays)) * 100,
    );

    // Category distribution
    const activeTags = getActiveTagsFromSettings(settings.custom_tags_json);
    const bySubjectMap = new Map<string, { ms: number; count: number }>();
    for (const s of periodSessions) {
      const code = getSubjectMeta(s.subject, activeTags).code;
      const existing = bySubjectMap.get(code);
      if (existing) {
        existing.ms += Math.max(0, s.totalMs);
        existing.count += 1;
      } else {
        bySubjectMap.set(code, { ms: Math.max(0, s.totalMs), count: 1 });
      }
    }

    const breakdown = Array.from(bySubjectMap.entries())
      .map(([code, data]) => ({
        meta: getSubjectMeta(code, activeTags),
        totalMs: data.ms,
        count: data.count,
        pct: totalMs > 0 ? Math.round((data.ms / totalMs) * 100) : 0,
      }))
      .sort((a, b) => b.totalMs - a.totalMs);

    const summaryObj: AnalyticsSummary = {
      totalMs,
      dailyAvgMs,
      bestDayMs,
      bestDayLabel,
      currentStreak: streaks.currentStreak,
      longestStreak: streaks.longestStreak,
      goalHitRate,
      goalDaysMet,
      totalPeriodDays,
    };

    const label =
      period === 'week'
        ? 'Last 7 local days'
        : period === 'month'
          ? 'Last 30 local days'
          : `${now.getFullYear()} monthly breakdown`;

    let totalVideoSeconds = 0;
    let studiedVideoMs = 0;
    let videoSessionsCount = 0;
    for (const s of periodSessions) {
      const vidSec = Number(s.videoDurationSeconds || 0);
      if (Number.isFinite(vidSec) && vidSec > 0) {
        totalVideoSeconds += vidSec;
        studiedVideoMs += Math.max(0, s.totalMs);
        videoSessionsCount += 1;
      }
    }
    const paceRatio =
      totalVideoSeconds > 0 ? studiedVideoMs / 1000 / totalVideoSeconds : 0;

    return {
      summary: summaryObj,
      chartPoints: points,
      subjectBreakdown: breakdown,
      periodLabel: label,
      videoCoverage: {
        count: videoSessionsCount,
        totalVideoSeconds,
        studiedVideoMs,
        paceRatio,
      },
    };
  }, [sessions, settings, period]);

  return (
    <div className="page-container">
      <header className="page-header analytics-header">
        <div>
          <h1 className="page-title">Analytics</h1>
          <p className="page-subtitle">
            Focus output, target adherence, and category breakdown
          </p>
        </div>

        <div className="segmented-control" role="tablist" aria-label="Time range">
          {(
            [
              ['week', 'Week'],
              ['month', 'Month'],
              ['year', 'Year'],
            ] as const
          ).map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={period === key}
              className={`segmented-btn ${period === key ? 'active' : ''}`}
              onClick={() => setPeriod(key)}
            >
              {label}
            </button>
          ))}
        </div>
      </header>

      <StatsCards summary={summary} />

      {(() => {
        const todayRest = breakHistoryByDate[getLocalDateKey()] ?? {
          totalSeconds: 0,
          breakCount: 0,
          focusBlocksCompleted: 0,
        };
        const restMins = Math.round(todayRest.totalSeconds / 60);
        if (
          todayRest.breakCount === 0 &&
          todayRest.focusBlocksCompleted === 0
        ) {
          return null;
        }
        return (
          <div className="rest-summary-line mono">
            <span>
              Today&apos;s Rest: <strong>{restMins}m</strong> ({todayRest.breakCount}{' '}
              {todayRest.breakCount === 1 ? 'break' : 'breaks'})
            </span>
            {todayRest.focusBlocksCompleted > 0 && (
              <span>
                · <strong>{todayRest.focusBlocksCompleted}</strong> focus{' '}
                {todayRest.focusBlocksCompleted === 1 ? 'block' : 'blocks'} completed
              </span>
            )}
            <span className="rest-summary-note">
              · Separate from study totals
            </span>
          </div>
        );
      })()}

      {videoCoverage.count > 0 && (
        <section className="surface-card video-coverage-banner">
          <div className="video-coverage-item">
            <span className="video-coverage-label">
              <IconVideo size={14} /> Total Video Covered
            </span>
            <strong className="video-coverage-value mono">
              {formatVideoLength(videoCoverage.totalVideoSeconds)}
            </strong>
            <span className="video-coverage-sub">
              Across {videoCoverage.count} logged lecture
              {videoCoverage.count === 1 ? '' : 's'}
            </span>
          </div>

          <div className="video-coverage-divider" aria-hidden="true" />

          <div className="video-coverage-item">
            <span className="video-coverage-label">Study-to-Video Pace</span>
            <strong className="video-coverage-value mono">
              {videoCoverage.paceRatio.toFixed(2)}×
            </strong>
            <span className="video-coverage-sub">
              Studied {formatMs(videoCoverage.studiedVideoMs, true)} vs{' '}
              {formatVideoLength(videoCoverage.totalVideoSeconds)} video
            </span>
          </div>
        </section>
      )}

      <div className="analytics-main-grid">
        <section className="surface-card">
          <TimeChart
            points={chartPoints}
            targetHours={period === 'year' ? null : weekdayGoalHours}
            periodLabel={periodLabel}
          />
        </section>

        <section className="surface-card subject-breakdown-card">
          <div className="time-chart-header">
            <div>
              <h3 className="card-heading">Category Breakdown</h3>
              <p className="card-subheading">
                {subjectBreakdown.length} active tag
                {subjectBreakdown.length === 1 ? '' : 's'}
              </p>
            </div>
          </div>

          {subjectBreakdown.length === 0 ? (
            <div className="empty-state-compact">
              No sessions recorded in this period.
            </div>
          ) : (
            <div className="subject-bars-list">
              {subjectBreakdown.map((item) => (
                <div key={item.meta.code} className="subject-bar-row">
                  <div className="subject-bar-head">
                    <div className="subject-bar-name">
                      <span
                        className="subject-pill"
                        data-subject={item.meta.colorToken}
                      >
                        <span className="subject-dot" />
                        {item.meta.code}
                      </span>
                      <span className="subject-bar-label">{item.meta.label}</span>
                    </div>

                    <div className="subject-bar-stats mono">
                      <span>{formatMs(item.totalMs, true)}</span>
                      <span className="muted">{item.pct}%</span>
                    </div>
                  </div>

                  <div className="subject-progress-track">
                    <div
                      className="subject-progress-fill subject-color"
                      data-subject={item.meta.colorToken}
                      style={{ width: `${Math.max(item.pct, 3)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Collapsible Subject -> Chapter Hours Breakdown */}
      {chapterGroups.length > 0 && (
        <section className="surface-card chapter-progress-card">
          <div className="time-chart-header" style={{ marginBottom: 4 }}>
            <div>
              <h3 className="card-heading">Subject → Chapter Hours</h3>
              <p className="card-subheading">
                Cumulative hours logged per chapter and optional completion check
              </p>
            </div>
          </div>

          <div className="chapter-accordion-list">
            {chapterGroups.map((group, idx) => {
              const isExpanded =
                expandedSubjects[group.subject] !== undefined
                  ? expandedSubjects[group.subject]
                  : idx === 0 && group.totalStudyMs > 0;

              return (
                <div key={group.subject} className="chapter-subject-group">
                  <button
                    type="button"
                    className="chapter-subject-header"
                    aria-expanded={isExpanded}
                    onClick={() => toggleSubjectExpanded(group.subject)}
                  >
                    <div className="chapter-subject-left">
                      <span
                        className="subject-pill"
                        data-subject={group.meta.colorToken}
                      >
                        <span className="subject-dot" />
                        {group.meta.code}
                      </span>
                      <span className="chapter-subject-title">
                        {group.meta.label}
                      </span>
                    </div>

                    <div className="chapter-subject-right mono">
                      {group.totalChaptersCount > 0 && (
                        <span>
                          {group.doneCount}/{group.totalChaptersCount} done
                        </span>
                      )}
                      <strong>{formatMs(group.totalStudyMs, true)}</strong>
                      <IconChevronDown
                        size={14}
                        className={`chapter-subject-chevron ${isExpanded ? 'open' : ''}`}
                      />
                    </div>
                  </button>

                  {isExpanded && (
                    <div className="chapter-rows-body">
                      {group.chapters.map((row) => (
                        <div key={row.key} className="chapter-stat-row">
                          <div className="chapter-stat-left">
                            {!row.isUnassigned ? (
                              <button
                                type="button"
                                className={`chapter-done-check ${row.isDone ? 'checked' : ''}`}
                                aria-label={
                                  row.isDone
                                    ? `Mark ${row.name} not done`
                                    : `Mark ${row.name} done`
                                }
                                title={row.isDone ? 'Done' : 'Mark Done'}
                                onClick={() =>
                                  void handleToggleChapterDoneClick(
                                    row.chapterId,
                                    row.subject,
                                    row.name,
                                  )
                                }
                              >
                                <IconCheck size={11} />
                              </button>
                            ) : (
                              <span
                                className="chapter-done-check disabled"
                                aria-hidden="true"
                              />
                            )}

                            {editingChapterId &&
                            editingChapterId === row.chapterId ? (
                              <form
                                className="chapter-inline-edit"
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  void handleSaveChapterRename(row.chapterId!);
                                }}
                              >
                                <input
                                  type="text"
                                  className="input-field input-sm"
                                  value={editingChapterName}
                                  onChange={(e) =>
                                    setEditingChapterName(e.target.value)
                                  }
                                  autoFocus
                                  onKeyDown={(e) => {
                                    if (e.key === 'Escape') {
                                      setEditingChapterId(null);
                                    }
                                  }}
                                />
                                <button
                                  type="submit"
                                  className="icon-btn"
                                  title="Save chapter name"
                                >
                                  <IconCheck size={13} />
                                </button>
                                <button
                                  type="button"
                                  className="icon-btn"
                                  title="Cancel"
                                  onClick={() => setEditingChapterId(null)}
                                >
                                  <IconX size={13} />
                                </button>
                              </form>
                            ) : (
                              <span
                                className={`chapter-row-name ${
                                  row.isDone ? 'is-done' : ''
                                } ${row.isUnassigned ? 'is-unassigned' : ''}`}
                                title={row.name}
                              >
                                {row.name}
                              </span>
                            )}
                          </div>

                          <div className="chapter-row-right">
                            {!row.isUnassigned &&
                              row.chapterId &&
                              editingChapterId !== row.chapterId && (
                                <div className="chapter-row-actions">
                                  <button
                                    type="button"
                                    className="icon-btn"
                                    title="Rename chapter"
                                    onClick={() => {
                                      setEditingChapterId(row.chapterId);
                                      setEditingChapterName(row.name);
                                    }}
                                  >
                                    <IconEdit size={12} />
                                  </button>
                                  <button
                                    type="button"
                                    className="icon-btn danger"
                                    title="Remove chapter from catalog"
                                    onClick={() => {
                                      void deleteChapter(row.chapterId!);
                                      showToast(
                                        `Removed "${row.name}" from ${group.subject}`,
                                        'info',
                                      );
                                    }}
                                  >
                                    <IconTrash size={12} />
                                  </button>
                                </div>
                              )}

                            <span className="chapter-row-meta mono">
                              {row.sessionCount} session
                              {row.sessionCount === 1 ? '' : 's'}
                              {row.totalVideoSeconds > 0 && row.paceRatio !== null
                                ? ` · Video ${formatVideoLength(row.totalVideoSeconds)} (${row.paceRatio.toFixed(2)}×)`
                                : ''}
                            </span>

                            <span className="chapter-row-hours mono">
                              {formatMs(row.totalStudyMs, true)}
                            </span>
                          </div>
                        </div>
                      ))}

                      <form
                        className="chapter-add-row"
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleAddChapterSubmit(group.subject);
                        }}
                      >
                        <input
                          type="text"
                          className="input-field input-sm"
                          placeholder={`+ Add ${group.subject} chapter...`}
                          value={newChapterDrafts[group.subject] || ''}
                          onChange={(e) =>
                            setNewChapterDrafts((prev) => ({
                              ...prev,
                              [group.subject]: e.target.value,
                            }))
                          }
                          maxLength={80}
                        />
                        <button
                          type="submit"
                          className="btn btn-sm btn-surface"
                          disabled={!(newChapterDrafts[group.subject] || '').trim()}
                        >
                          <IconPlus size={12} /> Add Chapter
                        </button>
                      </form>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

export default Stats;
