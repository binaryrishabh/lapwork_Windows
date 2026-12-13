import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStudyStore } from '../store/useStudyStore';
import type { SessionItemType, StudySession } from '../types/study';
import { getChaptersForSubject, matchChapterInSubject } from '../utils/gateChapters';
import { getActiveTagsFromSettings } from '../utils/subjects';
import { formatVideoLength, parseVideoLengthInput } from '../utils/videoLength';
import { showToast } from './Toast';
import { IconX } from './icons';

interface EditSessionDialogProps {
  session: StudySession | null;
  onClose: () => void;
  onSave: (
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
}

const EditSessionDialog: React.FC<EditSessionDialogProps> = ({
  session,
  onClose,
  onSave,
  onDelete,
}) => {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const customTagsJson = useStudyStore((s) => s.settings.custom_tags_json);
  const chaptersCatalog = useStudyStore((s) => s.chapters);
  const addChapter = useStudyStore((s) => s.addChapter);

  const [name, setName] = useState('');
  const [subject, setSubject] = useState('General');
  const [chapter, setChapter] = useState<string | null>(null);
  const [newChapterInput, setNewChapterInput] = useState('');
  const [showNewChapter, setShowNewChapter] = useState(false);
  const [hours, setHours] = useState('0');
  const [minutes, setMinutes] = useState('0');
  const [videoLen, setVideoLen] = useState('');
  const [itemType, setItemType] = useState<'' | SessionItemType>('');
  const [notesDone, setNotesDone] = useState<'auto' | 'yes' | 'no'>('auto');
  const [note, setNote] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [saving, setSaving] = useState(false);

  const activeTags = useMemo(
    () => getActiveTagsFromSettings(customTagsJson),
    [customTagsJson],
  );

  const initialSnapshotRef = useRef('');

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;

    if (!session) {
      if (dlg.open) dlg.close();
      return;
    }

    const totalMins = Math.round(Math.max(0, session.totalMs) / 60_000);
    const initName = session.name || '';
    const initSubject = session.subject || 'General';
    const initChapter = session.chapter ?? null;
    const initHours = String(Math.floor(totalMins / 60));
    const initMinutes = String(totalMins % 60);
    const initVideo = formatVideoLength(session.videoDurationSeconds);
    const initItemType: '' | SessionItemType = session.itemType ?? '';
    const initNotesDone: 'auto' | 'yes' | 'no' =
      session.notesDone === true
        ? 'yes'
        : session.notesDone === false
          ? 'no'
          : 'auto';
    const initNote = session.note || '';

    setName(initName);
    setSubject(initSubject);
    setChapter(initChapter);
    setNewChapterInput('');
    setShowNewChapter(false);
    setHours(initHours);
    setMinutes(initMinutes);
    setVideoLen(initVideo);
    setItemType(initItemType);
    setNotesDone(initNotesDone);
    setNote(initNote);
    setConfirmDelete(false);
    setConfirmDiscard(false);

    initialSnapshotRef.current = JSON.stringify({
      name: initName,
      subject: initSubject,
      chapter: initChapter,
      hours: initHours,
      minutes: initMinutes,
      videoLen: initVideo,
      itemType: initItemType,
      notesDone: initNotesDone,
      note: initNote,
    });

    if (!dlg.open) {
      dlg.showModal();
    }
  }, [session]);

  const currentSnapshot = JSON.stringify({
    name,
    subject,
    chapter,
    hours,
    minutes,
    videoLen,
    itemType,
    notesDone,
    note,
  });
  const isDirty = Boolean(session && currentSnapshot !== initialSnapshotRef.current);

  const subjectChapters = useMemo(
    () => getChaptersForSubject(chaptersCatalog, subject || 'General'),
    [chaptersCatalog, subject],
  );

  const requestClose = () => {
    if (isDirty) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  const handleSave = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (!session || saving) return;

    const h = Math.max(0, Number.parseInt(hours || '0', 10) || 0);
    const m = Math.max(0, Number.parseInt(minutes || '0', 10) || 0);
    const nextTotalMs = (h * 60 + m) * 60_000;

    const trimmedVideo = videoLen.trim();
    let parsedVideoSec: number | null = null;
    if (trimmedVideo) {
      parsedVideoSec = parseVideoLengthInput(trimmedVideo);
      if (parsedVideoSec === null) {
        showToast('Enter video length like 1h 45m, 90m, or 1:45', 'error');
        return;
      }
    }

    setSaving(true);
    try {
      await onSave(session.id, {
        name: name.trim() || 'Untitled session',
        subject: subject || 'General',
        chapter,
        note: note.trim(),
        totalMs: nextTotalMs,
        videoDurationSeconds: parsedVideoSec,
        itemType: itemType || null,
        notesDone:
          notesDone === 'yes' ? true : notesDone === 'no' ? false : null,
      });
      showToast('Session updated', 'success');
      onClose();
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    if (!session) return;
    if (!confirmDelete) {
      setConfirmDelete(true);
      return;
    }
    await onDelete(session.id);
    showToast(`Deleted "${session.name}"`, 'info');
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="ink-dialog"
      aria-labelledby="edit-session-title"
      onCancel={(e) => {
        e.preventDefault();
        requestClose();
      }}
      onClick={(e) => {
        if (e.target === dialogRef.current) {
          requestClose();
        }
      }}
      onKeyDown={(e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
          e.preventDefault();
          void handleSave();
        }
      }}
    >
      <div className="dialog-header">
        <h2 id="edit-session-title" className="dialog-title">
          Edit session
        </h2>
        <button
          type="button"
          className="btn-quiet"
          onClick={requestClose}
          aria-label="Close"
        >
          <IconX size={16} />
        </button>
      </div>

      <form className="dialog-body" onSubmit={handleSave}>
        <label className="popover-field-label">
          <span>Title</span>
          <input
            type="text"
            className="field-input"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Session title"
            autoFocus
          />
        </label>

        <div className="dialog-two-col">
          <label className="popover-field-label">
            <span>Subject</span>
            <select
              className="field-input"
              value={subject}
              onChange={(e) => {
                const nextSub = e.target.value;
                setSubject(nextSub);
                if (chapter) {
                  const compat = matchChapterInSubject(
                    chaptersCatalog,
                    nextSub,
                    chapter,
                  );
                  setChapter(compat ? compat.name : null);
                }
              }}
            >
              {!activeTags.some(
                (t) => t.code.toLowerCase() === subject.toLowerCase(),
              ) && <option value={subject}>{subject}</option>}
              {activeTags.map((t) => (
                <option key={t.code} value={t.code}>
                  {t.label} ({t.code})
                </option>
              ))}
            </select>
          </label>

          <div className="popover-field-label">
            <span>Chapter</span>
            <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
              <select
                className="field-input"
                value={chapter ?? ''}
                onChange={(e) => setChapter(e.target.value || null)}
              >
                <option value="">No chapter</option>
                {chapter &&
                  !subjectChapters.some(
                    (c) => c.name.toLowerCase() === chapter.toLowerCase(),
                  ) && <option value={chapter}>{chapter}</option>}
                {subjectChapters.map((c) => (
                  <option key={c.id} value={c.name}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn-outline-sm"
                onClick={() => setShowNewChapter((v) => !v)}
              >
                New
              </button>
            </div>
            {showNewChapter && (
              <div style={{ display: 'flex', gap: 'var(--s-2)', marginTop: 'var(--s-1)' }}>
                <input
                  type="text"
                  className="field-input"
                  value={newChapterInput}
                  onChange={(e) => setNewChapterInput(e.target.value)}
                  placeholder="Chapter name"
                />
                <button
                  type="button"
                  className="btn-outline-sm"
                  onClick={async () => {
                    const clean = newChapterInput.trim();
                    if (!clean) return;
                    const created = await addChapter(subject || 'General', clean);
                    if (created) setChapter(created.name);
                    setNewChapterInput('');
                    setShowNewChapter(false);
                  }}
                >
                  Add
                </button>
              </div>
            )}
          </div>
        </div>

        <div className="dialog-two-col">
          <div className="popover-field-label">
            <span>Duration</span>
            <div style={{ display: 'flex', gap: 'var(--s-2)', alignItems: 'center' }}>
              <input
                type="number"
                min={0}
                max={24}
                aria-label="Hours"
                className="field-input num"
                value={hours}
                onChange={(e) => setHours(e.target.value)}
              />
              <span>h</span>
              <input
                type="number"
                min={0}
                max={59}
                aria-label="Minutes"
                className="field-input num"
                value={minutes}
                onChange={(e) => setMinutes(e.target.value)}
              />
              <span>m</span>
            </div>
          </div>

          <label className="popover-field-label">
            <span>Video length</span>
            <input
              type="text"
              className="field-input num"
              value={videoLen}
              onChange={(e) => setVideoLen(e.target.value)}
              placeholder="e.g. 1h 45m, 90m, 1:45"
            />
          </label>
        </div>

        <div className="dialog-two-col">
          <label className="popover-field-label">
            <span>Item type</span>
            <select
              className="field-input"
              value={itemType}
              onChange={(e) => setItemType(e.target.value as '' | SessionItemType)}
            >
              <option value="">Auto</option>
              <option value="Lecture">Lecture</option>
              <option value="Annotated Notes">Annotated Notes</option>
              <option value="PYQ">PYQ</option>
              <option value="HW">HW</option>
              <option value="Revision">Revision</option>
            </select>
          </label>

          <label className="popover-field-label">
            <span>Notes done</span>
            <select
              className="field-input"
              value={notesDone}
              onChange={(e) =>
                setNotesDone(e.target.value as 'auto' | 'yes' | 'no')
              }
            >
              <option value="auto">Auto</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          </label>
        </div>

        <label className="popover-field-label">
          <span>Note</span>
          <textarea
            rows={3}
            className="field-textarea"
            style={{ minHeight: 96 }}
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="Session notes, timestamps, or key ideas"
          />
        </label>

        {confirmDiscard && (
          <div className="dialog-unsaved-bar" role="alert">
            <span>Discard unsaved edits?</span>
            <div style={{ display: 'flex', gap: 'var(--s-2)' }}>
              <button
                type="button"
                className="btn-outline-sm"
                onClick={() => setConfirmDiscard(false)}
              >
                Keep editing
              </button>
              <button
                type="button"
                className="btn-outline-sm danger"
                onClick={() => onClose()}
              >
                Discard
              </button>
            </div>
          </div>
        )}

        <div className="dialog-footer">
          <button
            type="button"
            className="btn-quiet btn-danger-text"
            onClick={() => void handleDelete()}
          >
            {confirmDelete ? 'Confirm delete session' : 'Delete session'}
          </button>

          <div className="dialog-footer-right">
            <button
              type="button"
              className="btn-outline-sm"
              onClick={requestClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn-primary-sm"
              disabled={saving}
            >
              {saving ? 'Saving…' : 'Save changes'}
            </button>
          </div>
        </div>
      </form>
    </dialog>
  );
};

export default EditSessionDialog;
