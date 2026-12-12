import React, { useEffect, useRef, useState } from 'react';
import { useStudyStore } from '../store/useStudyStore';
import type { StudySession } from '../types/study';
import {
  formatMinutesRounded,
  formatMs,
  formatTimeRange,
} from '../utils/formatTime';
import { getSubjectMeta } from '../utils/subjects';
import SubjectPicker from './SubjectPicker';
import { showToast } from './Toast';
import { IconCheck, IconEdit, IconMinus, IconTrash, IconX } from './icons';

interface SessionRowCardProps {
  session: StudySession;
  onSubtract: (id: string, minutes: number) => Promise<{ deductedMs: number; remainingMs: number }>;
  onEdit: (
    id: string,
    patch: { name?: string; subject?: string; note?: string; totalMs?: number },
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}

const SUBTRACT_PRESETS = [5, 15, 30, 60] as const;

const SessionRowCard: React.FC<SessionRowCardProps> = ({
  session,
  onSubtract,
  onEdit,
  onDelete,
}) => {
  const [subMenuOpen, setSubMenuOpen] = useState(false);
  const [isEditing, setIsEditing] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const [editName, setEditName] = useState(session.name);
  const [editSubject, setEditSubject] = useState(session.subject || 'General');
  const [editNote, setEditNote] = useState(session.note || '');
  const [editHours, setEditHours] = useState(
    String(Math.floor(session.totalMs / 3_600_000)),
  );
  const [editMinutes, setEditMinutes] = useState(
    String(Math.floor((session.totalMs % 3_600_000) / 60_000)),
  );

  const customTagsJson = useStudyStore((s) => s.settings.custom_tags_json);
  const subPopoverRef = useRef<HTMLDivElement>(null);
  const subjectMeta = getSubjectMeta(session.subject, customTagsJson);

  useEffect(() => {
    if (!subMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        subPopoverRef.current &&
        !subPopoverRef.current.contains(e.target as Node)
      ) {
        setSubMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [subMenuOpen]);

  const openEditor = () => {
    setEditName(session.name);
    setEditSubject(session.subject || 'General');
    setEditNote(session.note || '');
    const totalMins = Math.round(session.totalMs / 60_000);
    setEditHours(String(Math.floor(totalMins / 60)));
    setEditMinutes(String(totalMins % 60));
    setSubMenuOpen(false);
    setConfirmDelete(false);
    setIsEditing(true);
  };

  const handleQuickSubtract = async (mins: number) => {
    const res = await onSubtract(session.id, mins);
    setSubMenuOpen(false);
    if (res.deductedMs > 0) {
      showToast(
        `Subtracted ${formatMinutesRounded(res.deductedMs)} · Remaining ${formatMs(res.remainingMs, true)}`,
        'info',
      );
    } else {
      showToast('Session duration is already 0m', 'info');
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    const h = Math.max(0, Number.parseInt(editHours || '0', 10) || 0);
    const m = Math.max(0, Number.parseInt(editMinutes || '0', 10) || 0);
    const nextTotalMs = (h * 60 + m) * 60_000;

    await onEdit(session.id, {
      name: editName.trim() || 'Untitled Session',
      subject: editSubject,
      note: editNote.trim(),
      totalMs: nextTotalMs,
    });
    setIsEditing(false);
    showToast('Session updated', 'success');
  };

  const handleDelete = async () => {
    await onDelete(session.id);
    showToast(`Deleted "${session.name}"`, 'info');
  };

  return (
    <article
      className={`session-row-card ${isEditing ? 'editing' : ''} ${
        subMenuOpen || confirmDelete ? 'actions-pinned' : ''
      }`}
    >
      {!isEditing ? (
        <>
          <span
            className="session-tag-stripe subject-color"
            data-subject={subjectMeta.colorToken}
            aria-hidden="true"
          />
          <div className="session-row-main">
            <div className="session-row-top">
              <span
                className="subject-pill"
                data-subject={subjectMeta.colorToken}
              >
                <span className="subject-dot" />
                {subjectMeta.code}
              </span>
              <span className="session-row-name" title={session.name}>
                {session.name || 'Untitled Session'}
              </span>
            </div>

            <div className="session-row-meta">
              <span className="mono">
                {formatTimeRange(
                  session.startedAt,
                  session.endedAt,
                  session.createdAt,
                )}
              </span>
              {session.subtractedMs > 0 && (
                <span
                  className="session-adjusted-pill mono"
                  title={`Raw ${formatMs(session.rawMs, true)}`}
                >
                  −{formatMinutesRounded(session.subtractedMs)} adj
                </span>
              )}
              {session.note && (
                <span className="session-row-note" title={session.note}>
                  · {session.note}
                </span>
              )}
            </div>
          </div>

          <div className="session-row-right">
            <span className="session-row-duration mono">
              {formatMs(session.totalMs, true)}
            </span>

            <div className="session-row-actions">
              <div className="session-sub-wrapper" ref={subPopoverRef}>
                <button
                  type="button"
                  className="icon-btn"
                  title="Subtract forgotten time"
                  onClick={() => {
                    setConfirmDelete(false);
                    setSubMenuOpen((v) => !v);
                  }}
                >
                  <IconMinus size={14} />
                </button>
                {subMenuOpen && (
                  <div className="quick-sub-popover">
                    <span className="quick-sub-label">Subtract</span>
                    {SUBTRACT_PRESETS.map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        className="quick-sub-chip mono"
                        onClick={() => void handleQuickSubtract(mins)}
                      >
                        -{mins}m
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                className="icon-btn"
                title="Edit session"
                onClick={openEditor}
              >
                <IconEdit size={14} />
              </button>

              {!confirmDelete ? (
                <button
                  type="button"
                  className="icon-btn danger"
                  title="Delete session"
                  onClick={() => {
                    setSubMenuOpen(false);
                    setConfirmDelete(true);
                  }}
                >
                  <IconTrash size={14} />
                </button>
              ) : (
                <div className="inline-confirm-group">
                  <button
                    type="button"
                    className="btn-inline-danger"
                    onClick={() => void handleDelete()}
                  >
                    Delete
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    title="Cancel"
                    onClick={() => setConfirmDelete(false)}
                  >
                    <IconX size={13} />
                  </button>
                </div>
              )}
            </div>
          </div>
        </>
      ) : (
        <form className="session-edit-form" onSubmit={handleSaveEdit}>
          <div className="session-edit-top">
            <SubjectPicker
              value={editSubject}
              onChange={setEditSubject}
              compact
            />
            <input
              type="text"
              className="input-field"
              value={editName}
              onChange={(e) => setEditName(e.target.value)}
              placeholder="Session name"
              autoFocus
            />
          </div>

          <div className="session-edit-bottom">
            <div className="duration-edit-inputs">
              <label className="duration-input-chip">
                <input
                  type="number"
                  min={0}
                  max={24}
                  value={editHours}
                  onChange={(e) => setEditHours(e.target.value)}
                  className="mono"
                />
                <span>h</span>
              </label>
              <label className="duration-input-chip">
                <input
                  type="number"
                  min={0}
                  max={59}
                  value={editMinutes}
                  onChange={(e) => setEditMinutes(e.target.value)}
                  className="mono"
                />
                <span>m</span>
              </label>
            </div>

            <input
              type="text"
              className="input-field input-sm"
              value={editNote}
              onChange={(e) => setEditNote(e.target.value)}
              placeholder="Optional note..."
            />

            <div className="session-edit-btns">
              <button type="submit" className="btn btn-sm btn-running">
                <IconCheck size={13} /> Save
              </button>
              <button
                type="button"
                className="btn btn-sm btn-ghost"
                onClick={() => setIsEditing(false)}
              >
                Cancel
              </button>
            </div>
          </div>
        </form>
      )}
    </article>
  );
};

export default SessionRowCard;
