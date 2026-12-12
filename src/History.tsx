import React, { useMemo, useState } from 'react';
import { getDailyGoalMs, useStudyStore } from './store/useStudyStore';
import { GATE_SUBJECTS, type StudySession } from './types/study';
import { formatFullDate, formatMs } from './utils/formatTime';
import { computeStudyStreaks, extractDateKey } from './utils/studyMetrics';
import ContributionGraph from './Components/ContributionGraph';
import SessionRowCard from './Components/SessionRowCard';
import {
  IconCalendar,
  IconFlame,
  IconSearch,
  IconX,
} from './Components/icons';

function History() {
  const sessions = useStudyStore((s) => s.sessions);
  const settings = useStudyStore((s) => s.settings);
  const editSavedSession = useStudyStore((s) => s.editSavedSession);
  const subtractFromSavedSession = useStudyStore(
    (s) => s.subtractFromSavedSession,
  );
  const deleteSavedSession = useStudyStore((s) => s.deleteSavedSession);

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSubject, setSelectedSubject] = useState<string>('ALL');
  const [selectedDate, setSelectedDate] = useState<string | null>(null);

  const streaks = useMemo(() => computeStudyStreaks(sessions), [sessions]);
  const dailyGoalMs = getDailyGoalMs(settings);
  const currentYear = new Date().getFullYear();

  const availableSubjects = useMemo(() => {
    const used = new Set(sessions.map((s) => s.subject || 'General'));
    return GATE_SUBJECTS.filter((s) => used.has(s.code));
  }, [sessions]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return sessions.filter((s) => {
      if (s.deletedAt) return false;
      const dateKey =
        extractDateKey(s.date) ||
        extractDateKey(s.startedAt) ||
        extractDateKey(s.createdAt);

      if (selectedDate && dateKey !== selectedDate) return false;
      if (
        selectedSubject !== 'ALL' &&
        (s.subject || 'General') !== selectedSubject
      ) {
        return false;
      }
      if (q) {
        const hay = `${s.name} ${s.note} ${s.subject}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [sessions, searchQuery, selectedSubject, selectedDate]);

  const groupedByDate = useMemo(() => {
    const map = new Map<string, { sessions: StudySession[]; totalMs: number }>();
    for (const s of filteredSessions) {
      const dateKey =
        extractDateKey(s.date) ||
        extractDateKey(s.startedAt) ||
        extractDateKey(s.createdAt) ||
        'Unknown';
      const entry = map.get(dateKey);
      if (entry) {
        entry.sessions.push(s);
        entry.totalMs += Math.max(0, s.totalMs);
      } else {
        map.set(dateKey, { sessions: [s], totalMs: Math.max(0, s.totalMs) });
      }
    }

    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filteredSessions]);

  return (
    <div className="page-container">
      <header className="page-header">
        <div>
          <h1 className="page-title">History & Streaks</h1>
          <p className="page-subtitle">
            Your GATE preparation consistency log and editable lecture archive
          </p>
        </div>
      </header>

      {/* Streak & Heatmap Card */}
      <section className="surface-card heatmap-section">
        <div className="kpi-strip">
          <div className="kpi-item">
            <span className="kpi-label">
              <IconFlame size={14} style={{ color: 'var(--accent-paused)' }} />
              Current Streak
            </span>
            <strong className="kpi-value mono">
              {streaks.currentStreak}d
            </strong>
          </div>

          <div className="kpi-item">
            <span className="kpi-label">Longest Streak</span>
            <strong className="kpi-value mono">
              {streaks.longestStreak}d
            </strong>
          </div>

          <div className="kpi-item">
            <span className="kpi-label">Active Days ({currentYear})</span>
            <strong className="kpi-value mono">
              {streaks.activeDaysThisYear}
            </strong>
          </div>

          <div className="kpi-item">
            <span className="kpi-label">Total Study Time</span>
            <strong className="kpi-value mono">
              {formatMs(streaks.totalStudyMs, true)}
            </strong>
          </div>
        </div>

        <ContributionGraph
          byDate={streaks.byDate}
          selectedDate={selectedDate}
          onSelectDate={setSelectedDate}
          dailyGoalMs={dailyGoalMs}
        />
      </section>

      {/* Filter Bar */}
      <section className="archive-controls">
        <div className="search-input-wrap">
          <IconSearch size={15} style={{ color: 'var(--text-muted)' }} />
          <input
            type="text"
            className="search-input"
            placeholder="Search lectures or notes..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => setSearchQuery('')}
              aria-label="Clear search"
            >
              <IconX size={13} />
            </button>
          )}
        </div>

        <div className="subject-filter-strip">
          <button
            type="button"
            className={`filter-pill ${selectedSubject === 'ALL' ? 'active' : ''}`}
            onClick={() => setSelectedSubject('ALL')}
          >
            All Subjects
          </button>
          {availableSubjects.map((sub) => (
            <button
              key={sub.code}
              type="button"
              className={`filter-pill ${selectedSubject === sub.code ? 'active' : ''}`}
              onClick={() =>
                setSelectedSubject((prev) =>
                  prev === sub.code ? 'ALL' : sub.code,
                )
              }
            >
              {sub.code}
            </button>
          ))}
        </div>

        {selectedDate && (
          <button
            type="button"
            className="active-date-chip"
            onClick={() => setSelectedDate(null)}
          >
            <IconCalendar size={13} />
            <span>{formatFullDate(selectedDate)}</span>
            <IconX size={13} />
          </button>
        )}
      </section>

      {/* Grouped Session Archive */}
      <section className="archive-list">
        {groupedByDate.length === 0 ? (
          <div className="empty-state-card">
            <p className="empty-state-title">No matching sessions</p>
            <p className="empty-state-desc">
              {sessions.length === 0
                ? 'Start your first lecture in Focus Clock to build your study archive.'
                : 'Try clearing the search query, subject filter, or selected date.'}
            </p>
          </div>
        ) : (
          groupedByDate.map(([dateKey, group]) => (
            <div key={dateKey} className="archive-day-group">
              <div className="archive-day-header">
                <span className="archive-day-title">
                  {formatFullDate(dateKey)}
                </span>
                <span className="archive-day-meta mono">
                  {group.sessions.length} lecture
                  {group.sessions.length === 1 ? '' : 's'} ·{' '}
                  <strong>{formatMs(group.totalMs, true)}</strong>
                </span>
              </div>

              <div className="archive-day-rows">
                {group.sessions.map((session) => (
                  <SessionRowCard
                    key={session.id}
                    session={session}
                    onSubtract={subtractFromSavedSession}
                    onEdit={editSavedSession}
                    onDelete={deleteSavedSession}
                  />
                ))}
              </div>
            </div>
          ))
        )}
      </section>
    </div>
  );
}

export default History;
