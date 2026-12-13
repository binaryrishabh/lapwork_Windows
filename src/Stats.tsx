import React, { useMemo, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  DEFAULT_WEEKDAY_GOAL_HOURS,
  getDailyGoalMs,
  useStudyStore,
} from './store/useStudyStore';
import { getLocalDateKey, type StudySession } from './types/study';
import { formatFullDate, formatHoursDecimal, formatMs } from './utils/formatTime';
import {
  computeStudyStreaks,
  computeSubjectChapterStats,
  extractDateKey,
} from './utils/studyMetrics';
import { getActiveTagsFromSettings, getSubjectMeta } from './utils/subjects';
import { formatVideoLength } from './utils/videoLength';
import ContributionGraph from './Components/ContributionGraph';
import DayRule from './Components/DayRule';
import TimeChart, { type ChartBarPoint } from './Components/TimeChart';
import { showToast } from './Components/Toast';
import {
  IconCheck,
  IconChevronDown,
  IconDotsThree,
  IconPlus,
} from './Components/icons';

type ProgressTab = 'overview' | 'subjects';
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
  const navigate = useNavigate();

  const sessions = useStudyStore((s) => s.sessions);
  const chapters = useStudyStore((s) => s.chapters);
  const settings = useStudyStore((s) => s.settings);
  const breakHistoryByDate = useStudyStore((s) => s.breakHistoryByDate);
  const toggleChapterDone = useStudyStore((s) => s.toggleChapterDone);
  const addChapter = useStudyStore((s) => s.addChapter);
  const renameChapter = useStudyStore((s) => s.renameChapter);
  const deleteChapter = useStudyStore((s) => s.deleteChapter);

  const [tab, setTab] = useState<ProgressTab>('overview');
  const [period, setPeriod] = useState<AnalyticsPeriod>('week');
  const [showAllSubjectsBreakdown, setShowAllSubjectsBreakdown] =
    useState(false);

  const [expandedSubjects, setExpandedSubjects] = useState<
    Record<string, boolean>
  >({});
  const [showZeroHourSubjects, setShowZeroHourSubjects] = useState(false);
  const [newChapterDrafts, setNewChapterDrafts] = useState<
    Record<string, string>
  >({});
  const [openChapterMenuId, setOpenChapterMenuId] = useState<string | null>(
    null,
  );
  const [editingChapterId, setEditingChapterId] = useState<string | null>(null);
  const [editingChapterName, setEditingChapterName] = useState('');

  const chapterGroups = useMemo(
    () => computeSubjectChapterStats(sessions, chapters, settings.custom_tags_json),
    [sessions, chapters, settings.custom_tags_json],
  );

  const weekdayGoalHours =
    Number(settings.weekday_goal_hours ?? DEFAULT_WEEKDAY_GOAL_HOURS) ||
    DEFAULT_WEEKDAY_GOAL_HOURS;

  const {
    summary,
    chartPoints,
    subjectBreakdown,
    periodLabel,
    videoCoverage,
    streaks,
  } = useMemo(() => {
    const now = new Date();
    now.setHours(0, 0, 0, 0);
    const computedStreaks = computeStudyStreaks(sessions, now);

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
      }))
      .sort((a, b) => b.totalMs - a.totalMs);

    const label =
      period === 'week'
        ? 'Last 7 days'
        : period === 'month'
          ? 'Last 30 days'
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
      summary: {
        totalMs,
        dailyAvgMs,
        bestDayMs,
        bestDayLabel,
        goalDaysMet,
        totalPeriodDays,
        goalHitRate,
      },
      chartPoints: points,
      subjectBreakdown: breakdown,
      periodLabel: label,
      videoCoverage: {
        count: videoSessionsCount,
        totalVideoSeconds,
        studiedVideoMs,
        paceRatio,
      },
      streaks: computedStreaks,
    };
  }, [sessions, settings, period]);

  const todayKey = getLocalDateKey();
  const todayGoalMs = getDailyGoalMs(settings);
  const todaySessions = useMemo(
    () =>
      sessions.filter(
        (s) =>
          !s.deletedAt &&
          (extractDateKey(s.date) ||
            extractDateKey(s.startedAt) ||
            extractDateKey(s.createdAt)) === todayKey,
      ),
    [sessions, todayKey],
  );

  const todayRest = breakHistoryByDate[todayKey] ?? {
    totalSeconds: 0,
    breakCount: 0,
    focusBlocksCompleted: 0,
  };
  const restMins = Math.round(todayRest.totalSeconds / 60);

  const activeGroups = chapterGroups.filter(
    (g) => g.totalStudyMs > 0 || g.doneCount > 0,
  );
  const zeroHourGroups = chapterGroups.filter(
    (g) => g.totalStudyMs === 0 && g.doneCount === 0,
  );

  const visibleSubjectBars = showAllSubjectsBreakdown
    ? subjectBreakdown
    : subjectBreakdown.slice(0, 6);
  const maxSubjectMs = Math.max(1, subjectBreakdown[0]?.totalMs || 1);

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

  const renderLedgerGroup = (group: (typeof chapterGroups)[number]) => {
    const isExpanded = Boolean(expandedSubjects[group.subject]);
    return (
      <section key={group.subject} className="subject-ledger-group">
        <button
          type="button"
          className="subject-ledger-header"
          aria-expanded={isExpanded}
          onClick={() =>
            setExpandedSubjects((prev) => ({
              ...prev,
              [group.subject]: !prev[group.subject],
            }))
          }
        >
          <div className="subject-ledger-left">
            <span className="subject-ledger-title">{group.meta.label}</span>
            <span className="subject-ledger-done-count num">
              {group.doneCount} / {group.totalChaptersCount} done
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--s-3)' }}>
            <span className="subject-ledger-hours num">
              {formatHoursDecimal(group.totalStudyMs)}
            </span>
            <IconChevronDown size={15} />
          </div>
        </button>

        {isExpanded && (
          <div className="chapter-ledger-body">
            {group.chapters.map((row) => {
              const isEditing =
                editingChapterId !== null && editingChapterId === row.chapterId;
              const menuOpen =
                openChapterMenuId !== null && openChapterMenuId === row.key;
              return (
                <div key={row.key} className="chapter-ledger-row">
                  {row.isUnassigned ? (
                    <span />
                  ) : (
                    <button
                      type="button"
                      className="chapter-check-btn"
                      aria-label={
                        row.isDone
                          ? `Mark "${row.name}" incomplete`
                          : `Mark "${row.name}" complete`
                      }
                      aria-pressed={row.isDone}
                      onClick={() =>
                        void handleToggleChapterDoneClick(
                          row.chapterId,
                          group.subject,
                          row.name,
                        )
                      }
                    >
                      <span
                        className={`chapter-check-box ${
                          row.isDone ? 'checked' : ''
                        }`}
                      >
                        {row.isDone && <IconCheck size={12} />}
                      </span>
                    </button>
                  )}

                  {isEditing && row.chapterId ? (
                    <input
                      type="text"
                      className="field-input"
                      autoFocus
                      value={editingChapterName}
                      onChange={(e) => setEditingChapterName(e.target.value)}
                      onBlur={() =>
                        void handleSaveChapterRename(row.chapterId!)
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          void handleSaveChapterRename(row.chapterId!);
                        } else if (e.key === 'Escape') {
                          setEditingChapterId(null);
                        }
                      }}
                    />
                  ) : (
                    <span
                      className={`chapter-ledger-name ${
                        row.isDone ? 'is-done' : ''
                      } ${row.isUnassigned ? 'is-unassigned' : ''}`}
                      title={row.name}
                    >
                      {row.name}
                    </span>
                  )}

                  <span className="chapter-ledger-cell hide-mobile num">
                    {row.totalVideoSeconds > 0
                      ? formatVideoLength(row.totalVideoSeconds)
                      : '—'}
                  </span>

                  <span className="chapter-ledger-cell hide-mobile num">
                    {row.paceRatio ? `${row.paceRatio.toFixed(2)}×` : '—'}
                  </span>

                  <span className="chapter-ledger-cell hide-mobile num">
                    {row.sessionCount > 0 ? `${row.sessionCount}` : '—'}
                  </span>

                  <button
                    type="button"
                    className="chapter-hours-link num"
                    title="Filter History to this chapter"
                    onClick={() => {
                      const params = new URLSearchParams();
                      params.set('subject', group.subject);
                      if (row.isUnassigned) {
                        params.set('chapter', '__unassigned__');
                      } else {
                        params.set('chapter', row.name);
                      }
                      navigate(`/history?${params.toString()}`);
                    }}
                  >
                    {formatHoursDecimal(row.totalStudyMs)}
                  </button>

                  {row.isUnassigned || !row.chapterId ? (
                    <span />
                  ) : (
                    <div className="popover-anchor" style={{ justifySelf: 'end' }}>
                      <button
                        type="button"
                        className="row-menu-btn"
                        aria-label={`Chapter options for ${row.name}`}
                        aria-expanded={menuOpen}
                        onClick={() =>
                          setOpenChapterMenuId((prev) =>
                            prev === row.key ? null : row.key,
                          )
                        }
                      >
                        <IconDotsThree size={15} />
                      </button>

                      {menuOpen && (
                        <div className="row-menu-popover" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            className="popover-option"
                            onClick={() => {
                              setOpenChapterMenuId(null);
                              setEditingChapterId(row.chapterId);
                              setEditingChapterName(row.name);
                            }}
                          >
                            Rename
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="popover-option btn-danger-text"
                            onClick={() => {
                              setOpenChapterMenuId(null);
                              void deleteChapter(row.chapterId!).then(() =>
                                showToast('Chapter removed', 'info'),
                              );
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}

            <form
              className="chapter-add-inline"
              onSubmit={(e) => {
                e.preventDefault();
                void handleAddChapterSubmit(group.subject);
              }}
            >
              <input
                type="text"
                className="field-input"
                style={{ maxWidth: 280 }}
                placeholder={`Add chapter to ${group.subject}...`}
                value={newChapterDrafts[group.subject] || ''}
                onChange={(e) =>
                  setNewChapterDrafts((prev) => ({
                    ...prev,
                    [group.subject]: e.target.value,
                  }))
                }
              />
              <button type="submit" className="btn-outline-sm">
                <IconPlus size={14} /> Add chapter
              </button>
            </form>
          </div>
        )}
      </section>
    );
  };

  return (
    <div className="page-wrap medium">
      <div className="page-header-row">
        <h1 className="page-heading">Progress</h1>
      </div>

      {/* Two Underline Text Tabs: Overview | Subjects */}
      <div className="progress-tabs" role="tablist" aria-label="Progress sections">
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'overview'}
          className={`progress-tab ${tab === 'overview' ? 'active' : ''}`}
          onClick={() => setTab('overview')}
        >
          Overview
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={tab === 'subjects'}
          className={`progress-tab ${tab === 'subjects' ? 'active' : ''}`}
          onClick={() => setTab('subjects')}
        >
          Subjects
        </button>
      </div>

      {tab === 'overview' ? (
        <div className="progress-overview-stack">
          {/* Lead Figure + Today's Day Rule */}
          <section className="progress-lead-block">
            <div className="section-header-inline" style={{ marginBottom: 0 }}>
              <div className="progress-lead-figure num">
                {formatMs(summary.totalMs, true)}
              </div>
              <div className="chart-range-tabs" role="tablist" aria-label="Progress period">
                {(
                  [
                    ['week', '7d'],
                    ['month', '30d'],
                    ['year', 'Year'],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    role="tab"
                    aria-selected={period === key}
                    className={`chart-range-btn ${period === key ? 'active' : ''}`}
                    onClick={() => setPeriod(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <DayRule
              sessions={sessions}
              todayKey={todayKey}
              goalMs={todayGoalMs}
              todaySessionCount={todaySessions.length}
            />
          </section>

          {/* Single Row of 4 Borderless Serif KPIs */}
          <section className="progress-kpi-strip" aria-label="Summary figures">
            <div className="progress-kpi-item">
              <span className="progress-kpi-value num">
                {formatMs(summary.dailyAvgMs, true)}
              </span>
              <span className="progress-kpi-label">Daily average</span>
            </div>

            <div className="progress-kpi-item">
              <span className="progress-kpi-value num">
                {summary.goalDaysMet} / {summary.totalPeriodDays}
              </span>
              <span className="progress-kpi-label num">
                Goal days met ({summary.goalHitRate}%)
              </span>
            </div>

            <div className="progress-kpi-item">
              <span className="progress-kpi-value num">
                {streaks.currentStreak}d
              </span>
              <span className="progress-kpi-label num">
                Current streak (best {streaks.longestStreak}d)
              </span>
            </div>

            <div className="progress-kpi-item">
              <span className="progress-kpi-value num">
                {summary.bestDayMs > 0
                  ? formatMs(summary.bestDayMs, true)
                  : '0m'}
              </span>
              <span className="progress-kpi-label">
                {summary.bestDayLabel
                  ? `Best day · ${summary.bestDayLabel}`
                  : 'Best day'}
              </span>
            </div>
          </section>

          {/* Calm Rest & Video Prose Notes */}
          {(todayRest.breakCount > 0 ||
            todayRest.focusBlocksCompleted > 0 ||
            videoCoverage.count > 0) && (
            <section className="progress-prose-notes">
              {(todayRest.breakCount > 0 ||
                todayRest.focusBlocksCompleted > 0) && (
                <p className="num">
                  Rest today: <strong>{restMins}m</strong> ({todayRest.breakCount}{' '}
                  {todayRest.breakCount === 1 ? 'break' : 'breaks'}
                  {todayRest.focusBlocksCompleted > 0
                    ? `, ${todayRest.focusBlocksCompleted} focus block${todayRest.focusBlocksCompleted === 1 ? '' : 's'} completed`
                    : ''}
                  ). Separate from focus totals.
                </p>
              )}

              {videoCoverage.count > 0 && (
                <p className="num">
                  Video covered:{' '}
                  <strong>
                    {formatVideoLength(videoCoverage.totalVideoSeconds)}
                  </strong>{' '}
                  across {videoCoverage.count} session
                  {videoCoverage.count === 1 ? '' : 's'} · Study-to-video pace{' '}
                  <strong>{videoCoverage.paceRatio.toFixed(2)}×</strong>.
                </p>
              )}
            </section>
          )}

          {/* Focus Hours Bar Chart */}
          <section>
            <div className="section-header-inline">
              <h2 className="section-heading">Focus hours</h2>
            </div>
            <TimeChart
              points={chartPoints}
              targetHours={period === 'year' ? null : weekdayGoalHours}
              periodLabel={periodLabel}
            />
          </section>

          {/* Activity Heatmap */}
          <section>
            <div className="section-header-inline">
              <h2 className="section-heading">Activity</h2>
              <span className="num" style={{ fontSize: 'var(--t-meta)', color: 'var(--ink-3)' }}>
                {streaks.activeDaysThisYear} active day
                {streaks.activeDaysThisYear === 1 ? '' : 's'} this year
              </span>
            </div>
            <ContributionGraph
              byDate={streaks.byDate}
              selectedDate={null}
              onSelectDate={(dateKey) => {
                if (dateKey) navigate(`/history?date=${dateKey}`);
              }}
              dailyGoalMs={todayGoalMs}
            />
          </section>

          {/* Top 6 Subjects Horizontal Rules */}
          <section>
            <div className="section-header-inline">
              <h2 className="section-heading">Top subjects</h2>
              <button
                type="button"
                className="btn-quiet btn-quiet-sm"
                onClick={() => setTab('subjects')}
              >
                Manage chapters
              </button>
            </div>

            {subjectBreakdown.length === 0 ? (
              <p style={{ color: 'var(--ink-3)' }}>
                No sessions recorded in this period.
              </p>
            ) : (
              <>
                <div className="subject-rule-list">
                  {visibleSubjectBars.map((item) => (
                    <div key={item.meta.code} className="subject-rule-row">
                      <span
                        className="subject-rule-name"
                        title={item.meta.label}
                      >
                        {item.meta.label}
                      </span>
                      <div className="subject-rule-track">
                        <div
                          className="subject-rule-fill"
                          style={{
                            width: `${Math.max(2, Math.round((item.totalMs / maxSubjectMs) * 100))}%`,
                          }}
                        />
                      </div>
                      <span className="subject-rule-hours num">
                        {formatMs(item.totalMs, true)}
                      </span>
                    </div>
                  ))}
                </div>

                {subjectBreakdown.length > 6 && (
                  <button
                    type="button"
                    className="disclosure-btn"
                    onClick={() =>
                      setShowAllSubjectsBreakdown((prev) => !prev)
                    }
                  >
                    {showAllSubjectsBreakdown
                      ? 'Show top 6'
                      : `Show all ${subjectBreakdown.length} subjects`}
                  </button>
                )}
              </>
            )}
          </section>
        </div>
      ) : (
        <div className="subjects-ledger">
          {activeGroups.length === 0 && zeroHourGroups.length === 0 ? (
            <p style={{ color: 'var(--ink-3)' }}>No subjects tracked yet.</p>
          ) : (
            <>
              {activeGroups.map(renderLedgerGroup)}

              {zeroHourGroups.length > 0 && (
                <div>
                  <button
                    type="button"
                    className="disclosure-btn"
                    aria-expanded={showZeroHourSubjects}
                    onClick={() =>
                      setShowZeroHourSubjects((prev) => !prev)
                    }
                  >
                    <IconChevronDown size={14} />
                    <span>
                      {showZeroHourSubjects ? 'Hide' : 'Show'}{' '}
                      {zeroHourGroups.length} subject
                      {zeroHourGroups.length === 1 ? '' : 's'} with 0h
                    </span>
                  </button>

                  {showZeroHourSubjects && zeroHourGroups.map(renderLedgerGroup)}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export default Stats;
