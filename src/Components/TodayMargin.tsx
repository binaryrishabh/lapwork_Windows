import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { StudySession } from '../types/study';
import { formatMs, formatTimeRange } from '../utils/formatTime';
import { getSubjectMeta } from '../utils/subjects';
import { IconDotsThree } from './icons';

interface TodayMarginProps {
  sessions: ReadonlyArray<StudySession>;
  customTagsJson?: string;
  hideHeading?: boolean;
  desktopInline?: boolean;
  onResumeSession: (id: string) => void;
  onEditSession: (session: StudySession) => void;
  onAdjustSession: (id: string, deltaMs: number) => Promise<unknown>;
  onDeleteSession: (id: string) => Promise<void>;
}

const TodayMargin: React.FC<TodayMarginProps> = ({
  sessions,
  customTagsJson,
  hideHeading = false,
  desktopInline = false,
  onResumeSession,
  onEditSession,
  onAdjustSession,
  onDeleteSession,
}) => {
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const menuContainerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!openMenuId) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(e.target as Node)
      ) {
        setOpenMenuId(null);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpenMenuId(null);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [openMenuId]);

  const visibleSessions = sessions.slice(0, 6);

  return (
    <aside
      className={`today-margin ${desktopInline ? 'desktop-inline' : ''}`}
      aria-label="Today's saved sessions"
    >
      {!hideHeading && <h2 className="today-margin-heading">Today</h2>}

      {visibleSessions.length === 0 ? (
        <p className="today-margin-empty">Nothing saved yet today.</p>
      ) : (
        <div className="today-margin-list" ref={menuContainerRef}>
          {visibleSessions.map((session, idx) => {
            const subjectMeta = getSubjectMeta(session.subject, customTagsJson);
            const menuOpen = openMenuId === session.id;
            return (
              <div key={session.id} className="today-margin-row">
                <div className="today-margin-left">
                  <div
                    className="today-margin-title"
                    title={session.name || 'Untitled session'}
                  >
                    {session.name || 'Untitled session'}
                  </div>
                  <div className="today-margin-sub num">
                    {formatTimeRange(
                      session.startedAt,
                      session.endedAt,
                      session.createdAt,
                    )}{' '}
                    · {subjectMeta.label}
                  </div>
                </div>

                <div className="today-margin-right">
                  {idx === 0 && (
                    <button
                      type="button"
                      className="today-margin-resume"
                      onClick={() => onResumeSession(session.id)}
                    >
                      Resume
                    </button>
                  )}
                  <span className="today-margin-dur num">
                    {formatMs(session.totalMs, true)}
                  </span>

                  <div className="popover-anchor">
                    <button
                      type="button"
                      className="row-menu-btn"
                      aria-label={`Session actions for ${session.name || 'Untitled session'}`}
                      aria-expanded={menuOpen}
                      onClick={() =>
                        setOpenMenuId((prev) =>
                          prev === session.id ? null : session.id,
                        )
                      }
                    >
                      <IconDotsThree size={16} />
                    </button>

                    {menuOpen && (
                      <div className="row-menu-popover" role="menu">
                        <button
                          type="button"
                          role="menuitem"
                          className="popover-option"
                          onClick={() => {
                            setOpenMenuId(null);
                            onEditSession(session);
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
                            void onAdjustSession(session.id, -5 * 60_000);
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
                            void onAdjustSession(session.id, 5 * 60_000);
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
                            void onDeleteSession(session.id);
                          }}
                        >
                          Delete
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {sessions.length > 6 && (
        <div className="today-margin-footer">
          <Link to="/history" className="today-margin-all-link">
            All in History
          </Link>
        </div>
      )}
    </aside>
  );
};

export default TodayMargin;
