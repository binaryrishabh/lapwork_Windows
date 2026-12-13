import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useStudyStore } from './store/useStudyStore';
import { getLocalDateKey, type StudySession } from './types/study';
import { formatFullDate, formatMs } from './utils/formatTime';
import { normalizeChapterSubjectCode } from './utils/gateChapters';
import { extractDateKey, shiftLocalDateKey } from './utils/studyMetrics';
import { getActiveTagsFromSettings, getSubjectMeta } from './utils/subjects';
import { formatVideoLength } from './utils/videoLength';
import EditSessionDialog from './Components/EditSessionDialog';
import { showToast } from './Components/Toast';
import {
  IconCheck,
  IconChevronDown,
  IconDotsThree,
  IconSearch,
  IconX,
} from './Components/icons';

type DateRangePreset = 'all' | 'today' | '7d' | '30d' | 'month' | 'custom';
type OpenFilterPopover = 'subject' | 'chapter' | 'dates' | null;

function formatStartClock(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleTimeString('en-IN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

function History() {
  const [searchParams, setSearchParams] = useSearchParams();

  const sessions = useStudyStore((s) => s.sessions);
  const chapters = useStudyStore((s) => s.chapters);
  const settings = useStudyStore((s) => s.settings);
  const undoVault = useStudyStore((s) => s.undoVault);

  const editSavedSession = useStudyStore((s) => s.editSavedSession);
  const adjustSavedSessionByMs = useStudyStore(
    (s) => s.adjustSavedSessionByMs,
  );
  const deleteSavedSession = useStudyStore((s) => s.deleteSavedSession);
  const resumeSavedSession = useStudyStore((s) => s.resumeSavedSession);
  const restoreFromUndoVault = useStudyStore((s) => s.restoreFromUndoVault);
  const clearUndoVault = useStudyStore((s) => s.clearUndoVault);

  const initialSubject = searchParams.get('subject') || 'ALL';
  const initialChapter = searchParams.get('chapter') || 'ALL';
  const initialDate = searchParams.get('date') || '';

  const [searchQuery, setSearchQuery] = useState('');
  const [selectedSubject, setSelectedSubject] = useState<string>(initialSubject);
  const [selectedChapter, setSelectedChapter] = useState<string>(initialChapter);
  const [datePreset, setDatePreset] = useState<DateRangePreset>(
    initialDate ? 'custom' : 'all',
  );
  const [customFrom, setCustomFrom] = useState(initialDate);
  const [customTo, setCustomTo] = useState(initialDate);

  const [openFilter, setOpenFilter] = useState<OpenFilterPopover>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [undoOpen, setUndoOpen] = useState(false);
  const [editingSession, setEditingSession] = useState<StudySession | null>(
    null,
  );

  const toolbarRef = useRef<HTMLDivElement>(null);
  const listMenuRef = useRef<HTMLDivElement>(null);

  // Sync URL search params when navigated cleanly from Progress -> Chapters / Heatmap
  useEffect(() => {
    const paramSub = searchParams.get('subject');
    const paramChap = searchParams.get('chapter');
    const paramDate = searchParams.get('date');
    if (paramSub) setSelectedSubject(paramSub);
    if (paramChap) setSelectedChapter(paramChap);
    if (paramDate) {
      setDatePreset('custom');
      setCustomFrom(paramDate);
      setCustomTo(paramDate);
    }
  }, [searchParams]);

  useEffect(() => {
    if (!openFilter && !openMenuId) return;
    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        openFilter &&
        toolbarRef.current &&
        !toolbarRef.current.contains(target)
      ) {
        setOpenFilter(null);
      }
      if (
        openMenuId &&
        listMenuRef.current &&
        !listMenuRef.current.contains(target)
      ) {
        setOpenMenuId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpenFilter(null);
        setOpenMenuId(null);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openFilter, openMenuId]);

  const activeTags = useMemo(
    () => getActiveTagsFromSettings(settings.custom_tags_json),
    [settings.custom_tags_json],
  );

  const availableSubjects = useMemo(() => {
    const seen = new Map<string, ReturnType<typeof getSubjectMeta>>();
    for (const t of activeTags) {
      seen.set(t.code.toLowerCase(), t);
    }
    for (const s of sessions) {
      if (s.deletedAt) continue;
      const code = (s.subject || 'General').trim() || 'General';
      if (!seen.has(code.toLowerCase())) {
        seen.set(code.toLowerCase(), getSubjectMeta(code, activeTags));
      }
    }
    return Array.from(seen.values());
  }, [sessions, activeTags]);

  const availableChapters = useMemo(() => {
    const subLower =
      selectedSubject !== 'ALL'
        ? normalizeChapterSubjectCode(selectedSubject).toLowerCase()
        : null;
    const names = new Map<string, string>();
    for (const ch of chapters) {
      if (
        subLower &&
        normalizeChapterSubjectCode(ch.subject).toLowerCase() !== subLower
      ) {
        continue;
      }
      if (ch.name.trim()) names.set(ch.name.trim().toLowerCase(), ch.name.trim());
    }
    for (const s of sessions) {
      if (s.deletedAt || !s.chapter) continue;
      if (
        subLower &&
        normalizeChapterSubjectCode(s.subject || 'General').toLowerCase() !==
          subLower
      ) {
        continue;
      }
      const clean = s.chapter.trim();
      if (clean && !names.has(clean.toLowerCase())) {
        names.set(clean.toLowerCase(), clean);
      }
    }
    return Array.from(names.values()).sort((a, b) => a.localeCompare(b));
  }, [chapters, sessions, selectedSubject]);

  const resolvedDateBounds = useMemo(() => {
    const todayKey = getLocalDateKey();
    if (datePreset === 'today') return { from: todayKey, to: todayKey };
    if (datePreset === '7d') {
      return { from: shiftLocalDateKey(todayKey, -6), to: todayKey };
    }
    if (datePreset === '30d') {
      return { from: shiftLocalDateKey(todayKey, -29), to: todayKey };
    }
    if (datePreset === 'month') {
      return { from: `${todayKey.slice(0, 7)}-01`, to: todayKey };
    }
    if (datePreset === 'custom') {
      return { from: customFrom || '', to: customTo || '' };
    }
    return { from: '', to: '' };
  }, [datePreset, customFrom, customTo]);

  const filteredSessions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const { from, to } = resolvedDateBounds;
    return sessions.filter((s) => {
      if (s.deletedAt) return false;
      const dateKey =
        extractDateKey(s.date) ||
        extractDateKey(s.startedAt) ||
        extractDateKey(s.createdAt);

      if (from && (!dateKey || dateKey < from)) return false;
      if (to && (!dateKey || dateKey > to)) return false;

      if (selectedSubject !== 'ALL') {
        const normSessionSub = normalizeChapterSubjectCode(
          s.subject || 'General',
        ).toLowerCase();
        const normTarget = normalizeChapterSubjectCode(
          selectedSubject,
        ).toLowerCase();
        if (
          normSessionSub !== normTarget &&
          (s.subject || 'General').toLowerCase() !==
            selectedSubject.toLowerCase()
        ) {
          return false;
        }
      }

      if (selectedChapter !== 'ALL') {
        if (selectedChapter === '__unassigned__') {
          if (s.chapter && s.chapter.trim()) return false;
        } else if (
          !s.chapter ||
          s.chapter.trim().toLowerCase() !== selectedChapter.toLowerCase()
        ) {
          return false;
        }
      }

      if (q) {
        const hay = `${s.name} ${s.note} ${s.subject} ${s.chapter || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [
    sessions,
    searchQuery,
    selectedSubject,
    selectedChapter,
    resolvedDateBounds,
  ]);

  const totalFilteredMs = useMemo(
    () =>
      filteredSessions.reduce(
        (sum, s) => sum + Math.max(0, Number(s.totalMs || 0)),
        0,
      ),
    [filteredSessions],
  );

  const groupedByDate = useMemo(() => {
    const map = new Map<
      string,
      { sessions: StudySession[]; totalMs: number }
    >();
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
        map.set(dateKey, {
          sessions: [s],
          totalMs: Math.max(0, s.totalMs),
        });
      }
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filteredSessions]);

  const hasActiveFilter =
    searchQuery.trim().length > 0 ||
    selectedSubject !== 'ALL' ||
    selectedChapter !== 'ALL' ||
    datePreset !== 'all';

  const clearAllFilters = () => {
    setSearchQuery('');
    setSelectedSubject('ALL');
    setSelectedChapter('ALL');
    setDatePreset('all');
    setCustomFrom('');
    setCustomTo('');
    if (searchParams.toString()) setSearchParams({});
  };

  const selectedSubjectLabel =
    selectedSubject === 'ALL'
      ? 'Subject'
      : getSubjectMeta(selectedSubject, activeTags).label;

  const selectedChapterLabel =
    selectedChapter === 'ALL'
      ? 'Chapter'
      : selectedChapter === '__unassigned__'
        ? 'Unassigned'
        : selectedChapter;

  const dateFilterLabel =
    datePreset === 'all'
      ? 'Dates'
      : datePreset === 'today'
        ? 'Today'
        : datePreset === '7d'
          ? 'Last 7 days'
          : datePreset === '30d'
            ? 'Last 30 days'
            : datePreset === 'month'
              ? 'This month'
              : customFrom && customTo && customFrom === customTo
                ? formatFullDate(customFrom)
                : customFrom || customTo
                  ? `${customFrom || '…'} – ${customTo || '…'}`
                  : 'Dates';

  return (
    <div className="page-wrap narrow">
      <div className="page-header-row">
        <h1 className="page-heading">History</h1>
      </div>

      {/* Single 44px Filter Toolbar */}
      <div className="history-toolbar" ref={toolbarRef}>
        <div className="history-search-wrap">
          <IconSearch size={15} />
          <input
            type="text"
            className="history-search-input"
            placeholder="Search sessions, notes, chapters..."
            aria-label="Search history"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {searchQuery && (
            <button
              type="button"
              className="btn-quiet btn-quiet-sm"
              aria-label="Clear search"
              onClick={() => setSearchQuery('')}
            >
              <IconX size={13} />
            </button>
          )}
        </div>

        <div className="history-filter-group">
          {/* Subject Filter */}
          <div className="popover-anchor">
            <button
              type="button"
              className={`filter-text-btn ${selectedSubject !== 'ALL' ? 'active' : ''}`}
              aria-expanded={openFilter === 'subject'}
              onClick={() =>
                setOpenFilter((p) => (p === 'subject' ? null : 'subject'))
              }
            >
              <span>{selectedSubjectLabel}</span>
              <IconChevronDown size={13} />
            </button>

            {openFilter === 'subject' && (
              <div className="floating-popover" role="dialog" aria-label="Filter by subject">
                <div className="popover-list">
                  <button
                    type="button"
                    className={`popover-option ${selectedSubject === 'ALL' ? 'selected' : ''}`}
                    onClick={() => {
                      setSelectedSubject('ALL');
                      setOpenFilter(null);
                    }}
                  >
                    <span>All subjects</span>
                    {selectedSubject === 'ALL' && <IconCheck size={14} />}
                  </button>
                  {availableSubjects.map((t) => {
                    const isSel =
                      selectedSubject.toLowerCase() === t.code.toLowerCase();
                    return (
                      <button
                        key={t.code}
                        type="button"
                        className={`popover-option ${isSel ? 'selected' : ''}`}
                        onClick={() => {
                          setSelectedSubject(t.code);
                          setSelectedChapter('ALL');
                          setOpenFilter(null);
                        }}
                      >
                        <span>{t.label}</span>
                        {isSel && <IconCheck size={14} />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Chapter Filter */}
          <div className="popover-anchor">
            <button
              type="button"
              className={`filter-text-btn ${selectedChapter !== 'ALL' ? 'active' : ''}`}
              aria-expanded={openFilter === 'chapter'}
              onClick={() =>
                setOpenFilter((p) => (p === 'chapter' ? null : 'chapter'))
              }
            >
              <span>{selectedChapterLabel}</span>
              <IconChevronDown size={13} />
            </button>

            {openFilter === 'chapter' && (
              <div className="floating-popover" role="dialog" aria-label="Filter by chapter">
                <div className="popover-list">
                  <button
                    type="button"
                    className={`popover-option ${selectedChapter === 'ALL' ? 'selected' : ''}`}
                    onClick={() => {
                      setSelectedChapter('ALL');
                      setOpenFilter(null);
                    }}
                  >
                    <span>All chapters</span>
                    {selectedChapter === 'ALL' && <IconCheck size={14} />}
                  </button>
                  <button
                    type="button"
                    className={`popover-option ${selectedChapter === '__unassigned__' ? 'selected' : ''}`}
                    onClick={() => {
                      setSelectedChapter('__unassigned__');
                      setOpenFilter(null);
                    }}
                  >
                    <span>Unassigned</span>
                    {selectedChapter === '__unassigned__' && <IconCheck size={14} />}
                  </button>
                  {availableChapters.map((name) => {
                    const isSel =
                      selectedChapter.toLowerCase() === name.toLowerCase();
                    return (
                      <button
                        key={name}
                        type="button"
                        className={`popover-option ${isSel ? 'selected' : ''}`}
                        onClick={() => {
                          setSelectedChapter(name);
                          setOpenFilter(null);
                        }}
                      >
                        <span>{name}</span>
                        {isSel && <IconCheck size={14} />}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Dates Filter */}
          <div className="popover-anchor">
            <button
              type="button"
              className={`filter-text-btn ${datePreset !== 'all' ? 'active' : ''}`}
              aria-expanded={openFilter === 'dates'}
              onClick={() =>
                setOpenFilter((p) => (p === 'dates' ? null : 'dates'))
              }
            >
              <span>{dateFilterLabel}</span>
              <IconChevronDown size={13} />
            </button>

            {openFilter === 'dates' && (
              <div
                className="floating-popover right-aligned"
                role="dialog"
                aria-label="Filter by date range"
              >
                <div className="popover-list">
                  {(
                    [
                      ['all', 'All dates'],
                      ['today', 'Today'],
                      ['7d', 'Last 7 days'],
                      ['30d', 'Last 30 days'],
                      ['month', 'This month'],
                    ] as const
                  ).map(([key, label]) => (
                    <button
                      key={key}
                      type="button"
                      className={`popover-option ${datePreset === key ? 'selected' : ''}`}
                      onClick={() => {
                        setDatePreset(key);
                        setCustomFrom('');
                        setCustomTo('');
                        setOpenFilter(null);
                      }}
                    >
                      <span>{label}</span>
                      {datePreset === key && <IconCheck size={14} />}
                    </button>
                  ))}
                </div>

                <div className="popover-divider" />
                <div className="popover-stepper-grid">
                  <label className="popover-field-label">
                    From
                    <input
                      type="date"
                      className="field-input"
                      value={customFrom}
                      onChange={(e) => {
                        setCustomFrom(e.target.value);
                        setDatePreset('custom');
                      }}
                    />
                  </label>
                  <label className="popover-field-label">
                    To
                    <input
                      type="date"
                      className="field-input"
                      value={customTo}
                      onChange={(e) => {
                        setCustomTo(e.target.value);
                        setDatePreset('custom');
                      }}
                    />
                  </label>
                </div>
              </div>
            )}
          </div>

          {hasActiveFilter && (
            <button
              type="button"
              className="btn-quiet btn-quiet-sm"
              onClick={clearAllFilters}
            >
              Clear
            </button>
          )}
        </div>
      </div>

      {/* Filtered Summary Line */}
      <div className="history-summary-line num">
        <span>
          {filteredSessions.length} session
          {filteredSessions.length === 1 ? '' : 's'}
        </span>
        <span>·</span>
        <span>{formatMs(totalFilteredMs, true)} total</span>
      </div>

      {/* Collapsible 2-Slot Undo Vault Bar (Closed by Default) */}
      {undoVault.length > 0 && (
        <section className="undo-vault-bar" aria-label="Undo vault">
          <button
            type="button"
            className="undo-vault-toggle"
            aria-expanded={undoOpen}
            onClick={() => setUndoOpen((prev) => !prev)}
          >
            <span>Undo Vault ({undoVault.length})</span>
            <IconChevronDown size={14} />
          </button>

          {undoOpen && (
            <div className="undo-vault-rows">
              {undoVault.map((entry) => (
                <div key={entry.id} className="undo-vault-row">
                  <div style={{ minWidth: 0 }}>
                    <div className="history-row-title">{entry.title}</div>
                    <div className="history-row-sub num">
                      {entry.kind === 'discard' ? 'Discarded' : 'Saved'} ·{' '}
                      {getSubjectMeta(entry.subject, activeTags).label} ·{' '}
                      {formatMs(entry.elapsedSeconds * 1000, true)}
                    </div>
                  </div>
                  <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
                    <button
                      type="button"
                      className="btn-outline-sm"
                      onClick={() =>
                        void restoreFromUndoVault(entry.id).then((res) => {
                          if (res.ok) {
                            showToast(
                              `Restored "${entry.title}" to clock`,
                              'success',
                            );
                          }
                        })
                      }
                    >
                      Restore
                    </button>
                  </div>
                </div>
              ))}
              <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 'var(--s-2)' }}>
                <button
                  type="button"
                  className="btn-quiet btn-quiet-sm"
                  onClick={() => void clearUndoVault()}
                >
                  Clear vault
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {/* Chronological Session Ledger */}
      <div ref={listMenuRef}>
        {groupedByDate.length === 0 ? (
          <p style={{ color: 'var(--ink-3)', padding: 'var(--s-6) 0' }}>
            {hasActiveFilter
              ? 'No sessions match these filters.'
              : 'No saved study sessions yet.'}
          </p>
        ) : (
          groupedByDate.map(([dateKey, group]) => (
            <section key={dateKey} className="history-day-section">
              <header className="history-day-header">
                <h2 className="history-day-title">
                  {dateKey === 'Unknown' ? 'Unknown date' : formatFullDate(dateKey)}
                </h2>
                <span className="history-day-total num">
                  {formatMs(group.totalMs, true)}
                </span>
              </header>

              {group.sessions.map((session) => {
                const subMeta = getSubjectMeta(session.subject, activeTags);
                const subParts = [
                  subMeta.label,
                  session.chapter,
                  session.videoDurationSeconds
                    ? formatVideoLength(session.videoDurationSeconds)
                    : null,
                ].filter(Boolean);
                const isMenuOpen = openMenuId === session.id;

                return (
                  <div key={session.id} className="history-row">
                    <span className="history-row-time num">
                      {formatStartClock(session.startedAt || session.createdAt)}
                    </span>

                    <div
                      className="history-row-main"
                      role="button"
                      tabIndex={0}
                      onClick={() => setEditingSession(session)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          setEditingSession(session);
                        }
                      }}
                    >
                      <div className="history-row-title">
                        {session.name || 'Untitled session'}
                      </div>
                      <div className="history-row-sub">
                        {subParts.join(' · ')}
                        {session.note ? ` · ${session.note}` : ''}
                      </div>
                    </div>

                    <span className="history-row-dur num">
                      {formatMs(session.totalMs, true)}
                    </span>

                    <div className="popover-anchor" style={{ justifySelf: 'end' }}>
                      <button
                        type="button"
                        className="row-menu-btn"
                        aria-label={`Session actions for ${session.name || 'Untitled session'}`}
                        aria-expanded={isMenuOpen}
                        onClick={() =>
                          setOpenMenuId((prev) =>
                            prev === session.id ? null : session.id,
                          )
                        }
                      >
                        <IconDotsThree size={16} />
                      </button>

                      {isMenuOpen && (
                        <div className="row-menu-popover" role="menu">
                          <button
                            type="button"
                            role="menuitem"
                            className="popover-option"
                            onClick={() => {
                              setOpenMenuId(null);
                              void resumeSavedSession(session.id).then((res) => {
                                if (res.ok) {
                                  showToast(
                                    `Resumed "${session.name}"`,
                                    'success',
                                  );
                                }
                              });
                            }}
                          >
                            Resume
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="popover-option"
                            onClick={() => {
                              setOpenMenuId(null);
                              setEditingSession(session);
                            }}
                          >
                            Edit session
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="popover-option"
                            disabled={session.totalMs <= 0}
                            onClick={() => {
                              setOpenMenuId(null);
                              void adjustSavedSessionByMs(
                                session.id,
                                -5 * 60_000,
                              );
                            }}
                          >
                            Subtract 5 min
                          </button>
                          <button
                            type="button"
                            role="menuitem"
                            className="popover-option"
                            onClick={() => {
                              setOpenMenuId(null);
                              void adjustSavedSessionByMs(
                                session.id,
                                5 * 60_000,
                              );
                            }}
                          >
                            Add 5 min
                          </button>
                          <div className="popover-divider" />
                          <button
                            type="button"
                            role="menuitem"
                            className="popover-option btn-danger-text"
                            onClick={() => {
                              setOpenMenuId(null);
                              void deleteSavedSession(session.id).then(() =>
                                showToast('Session deleted', 'info'),
                              );
                            }}
                          >
                            Delete
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}
            </section>
          ))
        )}
      </div>

      {/* Shared Session Edit Dialog */}
      <EditSessionDialog
        session={editingSession}
        onClose={() => setEditingSession(null)}
        onSave={async (id, patch) => {
          await editSavedSession(id, patch);
          showToast('Session updated', 'success');
        }}
        onDelete={async (id) => {
          await deleteSavedSession(id);
          showToast('Session deleted', 'info');
        }}
      />
    </div>
  );
}

export default History;
