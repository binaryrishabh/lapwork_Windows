import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStudyStore } from '../store/useStudyStore';
import {
  getChaptersForSubject,
  normalizeChapterSubjectCode,
} from '../utils/gateChapters';
import {
  IconBookOpen,
  IconCheck,
  IconChevronDown,
  IconPlus,
  IconSearch,
  IconX,
} from './icons';

interface ChapterPickerProps {
  subject: string;
  value?: string | null;
  onChange: (chapter: string | null) => void;
  compact?: boolean;
}

const ChapterPicker: React.FC<ChapterPickerProps> = ({
  subject,
  value,
  onChange,
  compact = false,
}) => {
  const chapters = useStudyStore((s) => s.chapters);
  const addChapter = useStudyStore((s) => s.addChapter);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [showCreator, setShowCreator] = useState(false);
  const [newName, setNewName] = useState('');

  const containerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const newInputRef = useRef<HTMLInputElement>(null);

  const canonicalSubject = useMemo(
    () => normalizeChapterSubjectCode(subject || 'General'),
    [subject],
  );

  const subjectChapters = useMemo(
    () => getChaptersForSubject(chapters, canonicalSubject),
    [chapters, canonicalSubject],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return subjectChapters;
    return subjectChapters.filter((c) => c.name.toLowerCase().includes(q));
  }, [subjectChapters, query]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      if (showCreator) {
        newInputRef.current?.focus();
      } else {
        searchRef.current?.focus();
      }
    }, 20);
    const handleOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showCreator) {
          setShowCreator(false);
        } else {
          setOpen(false);
        }
      }
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open, showCreator]);

  const handleSelect = (chapterName: string | null) => {
    onChange(chapterName);
    setOpen(false);
    setQuery('');
    setShowCreator(false);
  };

  const handleCreate = async () => {
    const trimmed = newName.trim();
    if (!trimmed) return;
    const created = await addChapter(canonicalSubject, trimmed);
    setNewName('');
    setShowCreator(false);
    if (created) {
      handleSelect(created.name);
    }
  };

  const activeLabel = value && value.trim() ? value.trim() : null;

  return (
    <div className="chapter-picker" ref={containerRef}>
      <button
        type="button"
        className={`chapter-trigger ${activeLabel ? 'has-value' : ''} ${
          compact ? 'compact' : ''
        }`}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={
          activeLabel
            ? `Chapter (${canonicalSubject}): ${activeLabel}`
            : `Select ${canonicalSubject} chapter`
        }
      >
        <IconBookOpen size={12} />
        <span className="chapter-trigger-label">
          {activeLabel || 'Chapter'}
        </span>
        <IconChevronDown size={12} className="subject-chevron" />
      </button>

      {open && (
        <div
          className="chapter-popover glass-surface"
          role="dialog"
          aria-label={`Choose ${canonicalSubject} chapter`}
        >
          <div className="tag-popover-top">
            <div className="subject-popover-search">
              <IconSearch size={13} style={{ color: 'var(--text-muted)' }} />
              <input
                ref={searchRef}
                type="text"
                className="subject-search-input"
                placeholder={`Filter ${canonicalSubject} chapters...`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && query.trim() && filtered.length === 0) {
                    e.preventDefault();
                    void addChapter(canonicalSubject, query.trim()).then((c) => {
                      if (c) handleSelect(c.name);
                    });
                  }
                }}
              />
            </div>

            <button
              type="button"
              className={`tag-create-toggle ${showCreator ? 'active' : ''}`}
              onClick={() => setShowCreator((v) => !v)}
              title="Add new chapter"
            >
              <IconPlus size={12} />
              <span>New</span>
            </button>
          </div>

          {showCreator && (
            <div className="tag-creator-card">
              <input
                ref={newInputRef}
                type="text"
                className="input-field input-sm"
                placeholder={`New ${canonicalSubject} chapter name...`}
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    void handleCreate();
                  }
                }}
                maxLength={80}
              />
              <div className="tag-creator-actions">
                <button
                  type="button"
                  className="btn btn-sm btn-ghost"
                  onClick={() => setShowCreator(false)}
                >
                  Cancel
                </button>
                <button
                  type="button"
                  className="btn btn-sm btn-running"
                  disabled={!newName.trim()}
                  onClick={() => void handleCreate()}
                >
                  <IconCheck size={12} /> Add Chapter
                </button>
              </div>
            </div>
          )}

          <div className="chapter-options-list">
            <button
              type="button"
              className={`chapter-option ${!activeLabel ? 'selected' : ''}`}
              onClick={() => handleSelect(null)}
            >
              <span className="chapter-option-none">No Chapter</span>
              {!activeLabel && <IconCheck size={12} className="subject-check" />}
            </button>

            {filtered.map((ch) => {
              const isSelected =
                activeLabel !== null &&
                activeLabel.toLowerCase() === ch.name.trim().toLowerCase();
              return (
                <button
                  key={ch.id}
                  type="button"
                  className={`chapter-option ${isSelected ? 'selected' : ''}`}
                  onClick={() => handleSelect(ch.name)}
                >
                  <span className="chapter-option-name">
                    {ch.isDone && (
                      <span className="chapter-done-badge" title="Done">
                        ✓
                      </span>
                    )}
                    <span>{ch.name}</span>
                  </span>
                  {isSelected && <IconCheck size={12} className="subject-check" />}
                </button>
              );
            })}

            {filtered.length === 0 && !showCreator && (
              <div className="chapter-empty-hint">
                {query.trim() ? (
                  <button
                    type="button"
                    className="btn btn-sm btn-surface"
                    onClick={() =>
                      void addChapter(canonicalSubject, query.trim()).then(
                        (c) => {
                          if (c) handleSelect(c.name);
                        },
                      )
                    }
                  >
                    <IconPlus size={12} /> Add &ldquo;{query.trim()}&rdquo;
                  </button>
                ) : (
                  <span>
                    No chapters for {canonicalSubject} yet — click{' '}
                    <strong>+ New</strong> to add one.
                  </span>
                )}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default ChapterPicker;
