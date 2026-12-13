import React, { useEffect, useRef, useState } from 'react';
import { useStudyStore } from '../store/useStudyStore';
import type { SessionItemType, StudySession } from '../types/study';
import {
  formatMinutesRounded,
  formatMs,
  formatTimeRange,
} from '../utils/formatTime';
import { formatVideoLength, parseVideoLengthInput } from '../utils/videoLength';
import { getChaptersForSubject, matchChapterInSubject } from '../utils/gateChapters';
import { getSubjectMeta } from '../utils/subjects';
import SubjectPicker from './SubjectPicker';
import ChapterPicker from './ChapterPicker';
import { showToast } from './Toast';
import {
  IconCheck,
  IconEdit,
  IconMinus,
  IconPlay,
  IconTrash,
  IconVideo,
  IconX,
} from './icons';

interface SessionRowCardProps {
  session: StudySession;
  onSubtract: (id: string, minutes: number) => Promise<{ deductedMs: number; remainingMs: number }>;
  onAdjust?: (
    id: string,
    deltaMs: number,
  ) => Promise<{ deltaMs: number; remainingMs: number }>;
  onEdit: (
    id: string,
    patch: {
      name?: string;
      subject?: string;
      chapter?: string | null;
      note?: string;
      totalMs?: number;
      videoDurationSeconds?: number | null;
      itemType?: SessionItemType | null;
      notesDone?: boolean | null;
    },
  ) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onResumeSession?: (id: string) => void;
}

const ADJUST_PRESETS = [5, 15, 30, 60] as const;

const SessionRowCard: React.FC<SessionRowCardProps> = React.memo(
  ({ session, onSubtract, onAdjust, onEdit, onDelete, onResumeSession }) => {
    const [subMenuOpen, setSubMenuOpen] = useState(false);
    const [adjustMode, setAdjustMode] = useState<'subtract' | 'add'>('subtract');
    const [isEditing, setIsEditing] = useState(false);
    const [confirmDelete, setConfirmDelete] = useState(false);

  const [editName, setEditName] = useState(session.name);
  const [editSubject, setEditSubject] = useState(session.subject || 'General');
  const [editChapter, setEditChapter] = useState<string | null>(
    session.chapter ?? null,
  );
  const [editNote, setEditNote] = useState(session.note || '');
  const [editHours, setEditHours] = useState(
    String(Math.floor(session.totalMs / 3_600_000)),
  );
  const [editMinutes, setEditMinutes] = useState(
    String(Math.floor((session.totalMs % 3_600_000) / 60_000)),
  );
  const [editVideoLength, setEditVideoLength] = useState(
    formatVideoLength(session.videoDurationSeconds),
  );
  const [editItemType, setEditItemType] = useState<'' | SessionItemType>(
    session.itemType ?? '',
  );
  const [editNotesDone, setEditNotesDone] = useState<'auto' | 'yes' | 'no'>(
    session.notesDone === true ? 'yes' : session.notesDone === false ? 'no' : 'auto',
  );

  const customTagsJson = useStudyStore((s) => s.settings.custom_tags_json);
  const chaptersCatalog = useStudyStore((s) => s.chapters);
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
    setEditChapter(session.chapter ?? null);
    setEditNote(session.note || '');
    const totalMins = Math.round(session.totalMs / 60_000);
    setEditHours(String(Math.floor(totalMins / 60)));
    setEditMinutes(String(totalMins % 60));
    setEditVideoLength(formatVideoLength(session.videoDurationSeconds));
    setEditItemType(session.itemType ?? '');
    setEditNotesDone(
      session.notesDone === true ? 'yes' : session.notesDone === false ? 'no' : 'auto',
    );
    setSubMenuOpen(false);
    setConfirmDelete(false);
    setIsEditing(true);
  };

  const handleQuickAdjust = async (mins: number) => {
    setSubMenuOpen(false);
    if (adjustMode === 'add') {
      const adjustFn = onAdjust ?? useStudyStore.getState().adjustSavedSessionByMs;
      const res = await adjustFn(session.id, mins * 60_000);
      if (res.deltaMs > 0) {
        showToast(
          `Added +${formatMinutesRounded(res.deltaMs)} · Total ${formatMs(res.remainingMs, true)}`,
          'success',
        );
      }
      return;
    }

    if (onAdjust) {
      const res = await onAdjust(session.id, -mins * 60_000);
      if (res.deltaMs < 0) {
        showToast(
          `Subtracted ${formatMinutesRounded(Math.abs(res.deltaMs))} · Remaining ${formatMs(res.remainingMs, true)}`,
          'info',
        );
      } else {
        showToast('Session duration is already 0m', 'info');
      }
      return;
    }

    const res = await onSubtract(session.id, mins);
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

    const trimmedVideo = editVideoLength.trim();
    let parsedVideoSeconds: number | null = null;
    if (trimmedVideo) {
      parsedVideoSeconds = parseVideoLengthInput(trimmedVideo);
      if (parsedVideoSeconds === null) {
        showToast('Enter video length like 1h 45m, 90m, or 1:45', 'error');
        return;
      }
    }

    await onEdit(session.id, {
      name: editName.trim() || 'Untitled Session',
      subject: editSubject,
      chapter: editChapter,
      note: editNote.trim(),
      totalMs: nextTotalMs,
      videoDurationSeconds: parsedVideoSeconds,
      itemType: editItemType || null,
      notesDone:
        editNotesDone === 'yes' ? true : editNotesDone === 'no' ? false : null,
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
              {session.chapter && (
                <span className="session-chapter-pill" title="Chapter">
                  {session.chapter}
                </span>
              )}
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
              {session.subtractedMs !== 0 && (
                <span
                  className={`session-adjusted-pill mono${session.subtractedMs < 0 ? ' added' : ''}`}
                  title={`Raw ${formatMs(session.rawMs, true)}`}
                >
                  {session.subtractedMs > 0
                    ? `−${formatMinutesRounded(session.subtractedMs)} adj`
                    : `+${formatMinutesRounded(Math.abs(session.subtractedMs))} added`}
                </span>
              )}
              {(session.videoDurationSeconds ?? 0) > 0 && (
                <span
                  className="session-video-pill mono"
                  title="Lecture video length"
                >
                  <IconVideo size={11} />
                  Video {formatVideoLength(session.videoDurationSeconds)}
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
              {onResumeSession && (
                <button
                  type="button"
                  className="icon-btn"
                  title="Resume this session"
                  aria-label="Resume this session"
                  onClick={() => onResumeSession(session.id)}
                >
                  <IconPlay size={13} />
                </button>
              )}

              <div className="session-sub-wrapper" ref={subPopoverRef}>
                <button
                  type="button"
                  className="icon-btn"
                  title="Adjust session time (- / +)"
                  onClick={() => {
                    setConfirmDelete(false);
                    setSubMenuOpen((v) => !v);
                  }}
                >
                  <IconMinus size={14} />
                </button>
                {subMenuOpen && (
                  <div className="quick-sub-popover">
                    <div
                      className="adjust-mode-toggle"
                      role="group"
                      aria-label="Adjustment mode"
                    >
                      <button
                        type="button"
                        className={`adjust-mode-btn ${adjustMode === 'subtract' ? 'active-sub' : ''}`}
                        title="Subtract time"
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
                    {ADJUST_PRESETS.map((mins) => (
                      <button
                        key={mins}
                        type="button"
                        disabled={adjustMode === 'subtract' && session.totalMs <= 0}
                        className={`quick-sub-chip mono ${adjustMode === 'add' ? 'is-add' : ''}`}
                        onClick={() => void handleQuickAdjust(mins)}
                      >
                        {adjustMode === 'add' ? `+${mins}m` : `-${mins}m`}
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
              onChange={(nextSub) => {
                setEditSubject(nextSub);
                if (editChapter) {
                  const compatible =
                    getChaptersForSubject(chaptersCatalog, nextSub).length > 0
                      ? matchChapterInSubject(
                          chaptersCatalog,
                          nextSub,
                          editChapter,
                        )
                      : null;
                  setEditChapter(compatible ? compatible.name : null);
                }
              }}
              compact
            />
            <ChapterPicker
              subject={editSubject}
              value={editChapter}
              onChange={setEditChapter}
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
              className="input-field input-sm session-video-edit-input mono"
              value={editVideoLength}
              onChange={(e) => setEditVideoLength(e.target.value)}
              placeholder="Video len (1h 45m)"
              title="Lecture video length (e.g. 1h 45m, 90m, 1:45, or blank to clear)"
            />

            <select
              className="input-field input-sm"
              style={{ maxWidth: 145, flex: '0 0 auto' }}
              value={editItemType}
              onChange={(e) => setEditItemType(e.target.value as '' | SessionItemType)}
              aria-label="Session item type"
              title="Item type for GATE staging log"
            >
              <option value="">Type: Auto</option>
              <option value="Lecture">Lecture</option>
              <option value="Annotated Notes">Annotated Notes</option>
              <option value="PYQ">PYQ</option>
              <option value="HW">HW</option>
              <option value="Revision">Revision</option>
            </select>

            <select
              className="input-field input-sm"
              style={{ maxWidth: 120, flex: '0 0 auto' }}
              value={editNotesDone}
              onChange={(e) =>
                setEditNotesDone(e.target.value as 'auto' | 'yes' | 'no')
              }
              aria-label="Notes done"
              title="Notes done status for GATE staging log"
            >
              <option value="auto">Notes: Auto</option>
              <option value="yes">Notes: Yes</option>
              <option value="no">Notes: No</option>
            </select>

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
  },
);

export default SessionRowCard;
