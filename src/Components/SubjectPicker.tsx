import React, { useEffect, useMemo, useRef, useState } from 'react';
import { GATE_SUBJECTS } from '../types/study';
import { getSubjectMeta } from '../utils/subjects';
import { IconChevronDown, IconSearch, IconCheck } from './icons';

interface SubjectPickerProps {
  value: string;
  onChange: (subjectCode: string) => void;
  compact?: boolean;
}

const SubjectPicker: React.FC<SubjectPickerProps> = ({
  value,
  onChange,
  compact = false,
}) => {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  const selected = getSubjectMeta(value);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return GATE_SUBJECTS;
    return GATE_SUBJECTS.filter(
      (s) =>
        s.code.toLowerCase().includes(q) || s.label.toLowerCase().includes(q),
    );
  }, [query]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => searchRef.current?.focus(), 20);
    const handleOutside = (e: MouseEvent) => {
      if (
        containerRef.current &&
        !containerRef.current.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    const handleEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEsc);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEsc);
    };
  }, [open]);

  const handleSelect = (code: string) => {
    onChange(code);
    setOpen(false);
    setQuery('');
  };

  return (
    <div className="subject-picker" ref={containerRef}>
      <button
        type="button"
        className={`subject-trigger subject-pill ${compact ? 'compact' : ''}`}
        data-subject={selected.accentToken}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={`Subject: ${selected.label}`}
      >
        <span className="subject-dot" />
        <span className="subject-trigger-code">{selected.code}</span>
        {!compact && (
          <span className="subject-trigger-label">{selected.label}</span>
        )}
        <IconChevronDown size={13} className="subject-chevron" />
      </button>

      {open && (
        <div className="subject-popover" role="listbox">
          <div className="subject-popover-search">
            <IconSearch size={14} style={{ color: 'var(--text-muted)' }} />
            <input
              ref={searchRef}
              type="text"
              className="subject-search-input"
              placeholder="Filter GATE subjects..."
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && filtered.length > 0) {
                  e.preventDefault();
                  handleSelect(filtered[0].code);
                }
              }}
            />
          </div>

          <div className="subject-grid">
            {filtered.map((s) => {
              const isSelected = s.code === selected.code;
              return (
                <button
                  key={s.code}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  className={`subject-option ${isSelected ? 'selected' : ''}`}
                  onClick={() => handleSelect(s.code)}
                >
                  <span
                    className="subject-pill"
                    data-subject={s.accentToken}
                  >
                    <span className="subject-dot" />
                    {s.code}
                  </span>
                  <span className="subject-option-label">{s.label}</span>
                  {isSelected && (
                    <IconCheck
                      size={13}
                      style={{ color: 'var(--accent-running)', marginLeft: 'auto' }}
                    />
                  )}
                </button>
              );
            })}
            {filtered.length === 0 && (
              <div className="subject-empty">No matching subject</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default SubjectPicker;
