import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStudyStore } from '../store/useStudyStore';
import { GATE_SUBJECTS } from '../types/study';
import { getChaptersForSubject, normalizeChapterSubjectCode } from '../utils/gateChapters';
import { getActiveTagsFromSettings, getSubjectMeta } from '../utils/subjects';
import { formatVideoLength, parseVideoLengthInput } from '../utils/videoLength';
import { IconCheck, IconPlus } from './icons';

export type OpenSlugKey = 'subject' | 'chapter' | 'video' | 'note' | null;

interface SlugPopoversProps {
  openSlug: OpenSlugKey;
  onOpenSlugChange: (next: OpenSlugKey) => void;
  disabled?: boolean;
  subject: string;
  chapter: string | null;
  videoDurationSeconds: number | null;
  note: string;
  onSelectSubject: (code: string) => void;
  onSelectChapter: (chapter: string | null) => void;
  onCommitVideoLength: (seconds: number | null) => Promise<void>;
  onChangeNote: (nextNote: string) => void;
  onBlurNote: () => void;
}

const GATE_CODE_SET = new Set(GATE_SUBJECTS.map((t) => t.code.toLowerCase()));

const SlugPopovers: React.FC<SlugPopoversProps> = ({
  openSlug,
  onOpenSlugChange,
  disabled = false,
  subject,
  chapter,
  videoDurationSeconds,
  note,
  onSelectSubject,
  onSelectChapter,
  onCommitVideoLength,
  onChangeNote,
  onBlurNote,
}) => {
  const customTagsJson = useStudyStore((s) => s.settings.custom_tags_json);
  const addCustomTag = useStudyStore((s) => s.addCustomTag);
  const chapters = useStudyStore((s) => s.chapters);
  const addChapter = useStudyStore((s) => s.addChapter);

  const rootRef = useRef<HTMLDivElement>(null);
  const subjectSearchRef = useRef<HTMLInputElement>(null);
  const chapterSearchRef = useRef<HTMLInputElement>(null);
  const videoInputRef = useRef<HTMLInputElement>(null);
  const noteAreaRef = useRef<HTMLTextAreaElement>(null);

  const [subjectQuery, setSubjectQuery] = useState('');
  const [chapterQuery, setChapterQuery] = useState('');
  const [newChapterName, setNewChapterName] = useState('');
  const [videoDraft, setVideoDraft] = useState('');

  const activeTags = useMemo(
    () => getActiveTagsFromSettings(customTagsJson),
    [customTagsJson],
  );
  const selectedSubjectMeta = getSubjectMeta(subject, activeTags);

  const canonicalSubject = useMemo(
    () => normalizeChapterSubjectCode(subject || 'General'),
    [subject],
  );

  const subjectChapters = useMemo(
    () => getChaptersForSubject(chapters, canonicalSubject),
    [chapters, canonicalSubject],
  );

  useEffect(() => {
    if (!openSlug) return;
    if (openSlug === 'subject') {
      setSubjectQuery('');
      window.setTimeout(() => subjectSearchRef.current?.focus(), 15);
    } else if (openSlug === 'chapter') {
      setChapterQuery('');
      setNewChapterName('');
      window.setTimeout(() => chapterSearchRef.current?.focus(), 15);
    } else if (openSlug === 'video') {
      setVideoDraft(formatVideoLength(videoDurationSeconds));
      window.setTimeout(() => videoInputRef.current?.focus(), 15);
    } else if (openSlug === 'note') {
      window.setTimeout(() => noteAreaRef.current?.focus(), 15);
    }

    const onMouseDown = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        if (openSlug === 'note') onBlurNote();
        onOpenSlugChange(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        if (openSlug === 'note') onBlurNote();
        onOpenSlugChange(null);
      }
    };
    document.addEventListener('mousedown', onMouseDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onMouseDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [openSlug, videoDurationSeconds, onBlurNote, onOpenSlugChange]);

  const filteredTags = useMemo(() => {
    const q = subjectQuery.trim().toLowerCase();
    if (!q) return activeTags;
    return activeTags.filter(
      (t) =>
        t.code.toLowerCase().includes(q) || t.label.toLowerCase().includes(q),
    );
  }, [activeTags, subjectQuery]);

  const gateTags = filteredTags.filter(
    (t) =>
      GATE_CODE_SET.has(t.code.toLowerCase()) &&
      t.code.toLowerCase() !== 'general' &&
      t.code.toLowerCase() !== 'rev' &&
      !t.custom,
  );
  const universalTags = filteredTags.filter(
    (t) => !gateTags.some((g) => g.code === t.code),
  );

  const canCreateInlineSubject = useMemo(() => {
    const q = subjectQuery.trim();
    if (!q) return false;
    return !activeTags.some(
      (t) =>
        t.code.toLowerCase() === q.toLowerCase() ||
        t.label.toLowerCase() === q.toLowerCase(),
    );
  }, [subjectQuery, activeTags]);

  const handleCreateInlineSubject = async () => {
    const label = subjectQuery.trim();
    if (!label) return;
    const code = label.slice(0, 12);
    await addCustomTag({
      code,
      label,
      colorToken: 'subject-general',
      custom: true,
    });
    onSelectSubject(code);
    onOpenSlugChange(null);
  };

  const filteredChapters = useMemo(() => {
    const q = chapterQuery.trim().toLowerCase();
    if (!q) return subjectChapters;
    return subjectChapters.filter((c) => c.name.toLowerCase().includes(q));
  }, [subjectChapters, chapterQuery]);

  const trimmedVideoDraft = videoDraft.trim();
  const parsedVideoDraft = trimmedVideoDraft
    ? parseVideoLengthInput(trimmedVideoDraft)
    : null;
  const videoError =
    trimmedVideoDraft.length > 0 && parsedVideoDraft === null;

  const formattedVideoLabel = formatVideoLength(videoDurationSeconds);
  const trimmedNote = note.trim();
  const notePreview = trimmedNote
    ? trimmedNote.length > 26
      ? `${trimmedNote.slice(0, 26)}…`
      : trimmedNote
    : 'Note';

  return (
    <div
      ref={rootRef}
      className={`focus-slug-line ${disabled ? 'is-disabled' : ''}`}
    >
      {/* 1. Subject */}
      <div className="slug-trigger">
        <button
          type="button"
          className={`slug-trigger-btn ${
            selectedSubjectMeta.code !== 'General' ? 'has-value' : ''
          } ${openSlug === 'subject' ? 'open' : ''}`}
          aria-expanded={openSlug === 'subject'}
          onClick={() =>
            onOpenSlugChange(openSlug === 'subject' ? null : 'subject')
          }
        >
          {selectedSubjectMeta.code === 'General'
            ? 'Subject'
            : selectedSubjectMeta.label}
        </button>

        {openSlug === 'subject' && (
          <div className="floating-popover" role="dialog" aria-label="Choose subject">
            <input
              ref={subjectSearchRef}
              type="text"
              className="field-input"
              placeholder="Search subjects or tags…"
              value={subjectQuery}
              onChange={(e) => setSubjectQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  if (filteredTags.length > 0) {
                    onSelectSubject(filteredTags[0].code);
                    onOpenSlugChange(null);
                  } else if (canCreateInlineSubject) {
                    void handleCreateInlineSubject();
                  }
                }
              }}
            />

            <div className="popover-list">
              {gateTags.length > 0 && (
                <>
                  <div className="popover-group-heading">Subjects</div>
                  {gateTags.map((t) => {
                    const sel =
                      t.code.toLowerCase() === selectedSubjectMeta.code.toLowerCase();
                    return (
                      <button
                        key={t.code}
                        type="button"
                        className={`popover-option ${sel ? 'selected' : ''}`}
                        onClick={() => {
                          onSelectSubject(t.code);
                          onOpenSlugChange(null);
                        }}
                      >
                        <span>{t.label}</span>
                        <span className="popover-option-meta">
                          {t.code}
                          {sel ? ' ✓' : ''}
                        </span>
                      </button>
                    );
                  })}
                </>
              )}

              {universalTags.length > 0 && (
                <>
                  <div className="popover-group-heading">Universal tags</div>
                  {universalTags.map((t) => {
                    const sel =
                      t.code.toLowerCase() === selectedSubjectMeta.code.toLowerCase();
                    return (
                      <button
                        key={t.code}
                        type="button"
                        className={`popover-option ${sel ? 'selected' : ''}`}
                        onClick={() => {
                          onSelectSubject(t.code);
                          onOpenSlugChange(null);
                        }}
                      >
                        <span>{t.label}</span>
                        <span className="popover-option-meta">
                          {t.code}
                          {sel ? ' ✓' : ''}
                        </span>
                      </button>
                    );
                  })}
                </>
              )}

              {canCreateInlineSubject && (
                <button
                  type="button"
                  className="popover-option"
                  onClick={() => void handleCreateInlineSubject()}
                >
                  <span>
                    <IconPlus size={14} /> Create &ldquo;{subjectQuery.trim()}&rdquo;
                  </span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      <span className="slug-dot" aria-hidden="true">
        ·
      </span>

      {/* 2. Chapter */}
      <div className="slug-trigger">
        <button
          type="button"
          className={`slug-trigger-btn ${chapter ? 'has-value' : ''} ${
            openSlug === 'chapter' ? 'open' : ''
          }`}
          aria-expanded={openSlug === 'chapter'}
          onClick={() =>
            onOpenSlugChange(openSlug === 'chapter' ? null : 'chapter')
          }
        >
          {chapter || 'Chapter'}
        </button>

        {openSlug === 'chapter' && (
          <div className="floating-popover" role="dialog" aria-label="Choose chapter">
            {subjectChapters.length === 0 && canonicalSubject === 'General' ? (
              <p className="popover-group-heading">
                Pick a subject first, or add a chapter under General below.
              </p>
            ) : null}

            <input
              ref={chapterSearchRef}
              type="text"
              className="field-input"
              placeholder={`Search ${selectedSubjectMeta.code} chapters…`}
              value={chapterQuery}
              onChange={(e) => setChapterQuery(e.target.value)}
            />

            <div className="popover-list">
              <button
                type="button"
                className={`popover-option ${!chapter ? 'selected' : ''}`}
                onClick={() => {
                  onSelectChapter(null);
                  onOpenSlugChange(null);
                }}
              >
                <span>No chapter</span>
                {!chapter && <IconCheck size={14} />}
              </button>

              {filteredChapters.map((ch) => {
                const isSelected =
                  Boolean(chapter) &&
                  chapter!.trim().toLowerCase() === ch.name.trim().toLowerCase();
                return (
                  <button
                    key={ch.id}
                    type="button"
                    className={`popover-option ${isSelected ? 'selected' : ''}`}
                    onClick={() => {
                      onSelectChapter(ch.name);
                      onOpenSlugChange(null);
                    }}
                  >
                    <span>{ch.name}</span>
                    {ch.isDone ? (
                      <span className="popover-option-meta">Done</span>
                    ) : isSelected ? (
                      <IconCheck size={14} />
                    ) : null}
                  </button>
                );
              })}
            </div>

            <div className="popover-divider" />

            <form
              style={{ display: 'flex', gap: 'var(--s-2)' }}
              onSubmit={async (e) => {
                e.preventDefault();
                const clean = newChapterName.trim();
                if (!clean) return;
                const created = await addChapter(canonicalSubject, clean);
                if (created) {
                  onSelectChapter(created.name);
                  onOpenSlugChange(null);
                }
              }}
            >
              <input
                type="text"
                className="field-input"
                placeholder="Add chapter…"
                value={newChapterName}
                onChange={(e) => setNewChapterName(e.target.value)}
                maxLength={80}
              />
              <button
                type="submit"
                className="btn-outline-sm"
                disabled={!newChapterName.trim()}
              >
                Add
              </button>
            </form>
          </div>
        )}
      </div>

      <span className="slug-dot" aria-hidden="true">
        ·
      </span>

      {/* 3. Video Length */}
      <div className="slug-trigger">
        <button
          type="button"
          className={`slug-trigger-btn ${
            formattedVideoLabel ? 'has-value num' : ''
          } ${openSlug === 'video' ? 'open' : ''}`}
          aria-expanded={openSlug === 'video'}
          onClick={() => onOpenSlugChange(openSlug === 'video' ? null : 'video')}
        >
          {formattedVideoLabel ? `Video ${formattedVideoLabel}` : 'Video length'}
        </button>

        {openSlug === 'video' && (
          <form
            className="floating-popover"
            role="dialog"
            aria-label="Set lecture video length"
            onSubmit={async (e) => {
              e.preventDefault();
              if (!trimmedVideoDraft) {
                await onCommitVideoLength(null);
                onOpenSlugChange(null);
                return;
              }
              if (parsedVideoDraft !== null) {
                await onCommitVideoLength(parsedVideoDraft);
                onOpenSlugChange(null);
              }
            }}
          >
            <label className="popover-field-label">
              <span>Lecture video length</span>
              <input
                ref={videoInputRef}
                type="text"
                className="field-input num"
                placeholder="1h 45m, 90m, 1:45, or 90"
                value={videoDraft}
                onChange={(e) => setVideoDraft(e.target.value)}
              />
            </label>

            <div
              className="popover-option-meta num"
              style={{ color: videoError ? 'var(--danger)' : undefined }}
            >
              {!trimmedVideoDraft
                ? 'Leave empty to clear video length.'
                : parsedVideoDraft !== null
                  ? `Will save as ${formatVideoLength(parsedVideoDraft)}`
                  : 'Use formats like 1h 45m, 90m, 1:45, or minutes (90).'}
            </div>

            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 'var(--s-2)' }}>
              <button
                type="button"
                className="btn-quiet btn-quiet-sm"
                onClick={async () => {
                  setVideoDraft('');
                  await onCommitVideoLength(null);
                  onOpenSlugChange(null);
                }}
              >
                Clear
              </button>
              <button
                type="submit"
                className="btn-primary-sm"
                disabled={videoError}
              >
                Apply
              </button>
            </div>
          </form>
        )}
      </div>

      <span className="slug-dot" aria-hidden="true">
        ·
      </span>

      {/* 4. Note */}
      <div className="slug-trigger">
        <button
          type="button"
          className={`slug-trigger-btn ${trimmedNote ? 'has-value' : ''} ${
            openSlug === 'note' ? 'open' : ''
          }`}
          aria-expanded={openSlug === 'note'}
          onClick={() => onOpenSlugChange(openSlug === 'note' ? null : 'note')}
        >
          {notePreview}
        </button>

        {openSlug === 'note' && (
          <div
            className="floating-popover"
            role="dialog"
            aria-label="Session note"
          >
            <label className="popover-field-label">
              <span>Session note</span>
              <textarea
                ref={noteAreaRef}
                className="field-textarea"
                rows={4}
                style={{ minHeight: 112 }}
                placeholder="Key ideas, timestamps, or links…"
                value={note}
                onChange={(e) => onChangeNote(e.target.value)}
                onBlur={onBlurNote}
              />
            </label>
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn-outline-sm"
                onClick={() => {
                  onBlurNote();
                  onOpenSlugChange(null);
                }}
              >
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};

export default SlugPopovers;
