import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useStudyStore } from '../store/useStudyStore';
import {
  FOCUS_PRESET_TAGS,
  GATE_SUBJECTS,
  type TagPresetPack,
} from '../types/study';
import {
  getActiveTagsFromSettings,
  getSubjectMeta,
  TAG_COLOR_SWATCHES,
} from '../utils/subjects';
import {
  IconCheck,
  IconChevronDown,
  IconPlus,
  IconSearch,
  IconX,
} from './icons';

interface SubjectPickerProps {
  value: string;
  onChange: (tagCode: string) => void;
  compact?: boolean;
}

const SubjectPicker: React.FC<SubjectPickerProps> = ({
  value,
  onChange,
  compact = false,
}) => {
  const customTagsJson = useStudyStore((s) => s.settings.custom_tags_json);
  const addCustomTag = useStudyStore((s) => s.addCustomTag);
  const removeCustomTag = useStudyStore((s) => s.removeCustomTag);
  const applyTagPreset = useStudyStore((s) => s.applyTagPreset);

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [showCreator, setShowCreator] = useState(false);
  const [newCode, setNewCode] = useState('');
  const [newLabel, setNewLabel] = useState('');
  const [newColor, setNewColor] = useState(TAG_COLOR_SWATCHES[0].token);

  const containerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const codeInputRef = useRef<HTMLInputElement>(null);

  const activeTags = useMemo(
    () => getActiveTagsFromSettings(customTagsJson),
    [customTagsJson],
  );
  const selected = getSubjectMeta(value, activeTags);

  const activePreset = useMemo<TagPresetPack>(() => {
    const nonCustomCodes = new Set(
      activeTags.filter((t) => !t.custom).map((t) => t.code.toLowerCase()),
    );
    const hasFocus = FOCUS_PRESET_TAGS.some(
      (t) => t.code !== 'Rev' && t.code !== 'General' && nonCustomCodes.has(t.code.toLowerCase()),
    );
    const hasGate = GATE_SUBJECTS.some(
      (t) => t.code !== 'Rev' && t.code !== 'General' && nonCustomCodes.has(t.code.toLowerCase()),
    );
    if (hasFocus && hasGate) return 'all';
    if (hasGate) return 'gate';
    return 'focus';
  }, [activeTags]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return activeTags;
    return activeTags.filter(
      (s) =>
        s.code.toLowerCase().includes(q) || s.label.toLowerCase().includes(q),
    );
  }, [activeTags, query]);

  useEffect(() => {
    if (!open) return;
    const timer = window.setTimeout(() => {
      if (showCreator) {
        codeInputRef.current?.focus();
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

  const handleSelect = (code: string) => {
    onChange(code);
    setOpen(false);
    setQuery('');
    setShowCreator(false);
  };

  const handleCreateTag = async () => {
    const trimmedCode = newCode.trim().slice(0, 12);
    if (!trimmedCode) return;
    const trimmedLabel = newLabel.trim() || trimmedCode;

    await addCustomTag({
      code: trimmedCode,
      label: trimmedLabel,
      colorToken: newColor,
      custom: true,
    });

    setNewCode('');
    setNewLabel('');
    setShowCreator(false);
    handleSelect(trimmedCode);
  };

  const handleDeleteTag = async (e: React.MouseEvent, code: string) => {
    e.stopPropagation();
    await removeCustomTag(code);
    if (selected.code.toLowerCase() === code.toLowerCase()) {
      onChange('General');
    }
  };

  return (
    <div className="subject-picker" ref={containerRef}>
      <button
        type="button"
        className={`subject-trigger subject-pill ${compact ? 'compact' : ''}`}
        data-subject={selected.colorToken}
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        title={`Tag: ${selected.label}`}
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
          <div className="tag-popover-top">
            <div className="subject-popover-search">
              <IconSearch size={14} style={{ color: 'var(--text-muted)' }} />
              <input
                ref={searchRef}
                type="text"
                className="subject-search-input"
                placeholder="Filter tags..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && filtered.length > 0 && !showCreator) {
                    e.preventDefault();
                    handleSelect(filtered[0].code);
                  }
                }}
              />
            </div>

            <button
              type="button"
              className={`tag-create-toggle ${showCreator ? 'active' : ''}`}
              onClick={() => setShowCreator((v) => !v)}
              title="Create custom tag"
            >
              <IconPlus size={13} />
              <span>New</span>
            </button>
          </div>

          <div className="tag-preset-bar" aria-label="Tag preset packs">
            {(
              [
                ['focus', 'Focus'],
                ['gate', 'GATE CSE'],
                ['all', 'All'],
              ] as const
            ).map(([pack, label]) => (
              <button
                key={pack}
                type="button"
                className={`tag-preset-btn ${activePreset === pack ? 'active' : ''}`}
                onClick={() => void applyTagPreset(pack)}
              >
                {label}
              </button>
            ))}
          </div>

          {showCreator && (
            <div className="tag-creator-card">
              <div className="tag-creator-inputs">
                <input
                  ref={codeInputRef}
                  type="text"
                  maxLength={12}
                  className="input-field input-sm"
                  placeholder="Code (e.g. Sys)"
                  value={newCode}
                  onChange={(e) => setNewCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleCreateTag();
                    }
                  }}
                />
                <input
                  type="text"
                  maxLength={32}
                  className="input-field input-sm"
                  placeholder="Label (e.g. System Design)"
                  value={newLabel}
                  onChange={(e) => setNewLabel(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void handleCreateTag();
                    }
                  }}
                />
              </div>

              <div className="tag-swatch-row">
                {TAG_COLOR_SWATCHES.map((swatch) => (
                  <button
                    key={swatch.token}
                    type="button"
                    className={`tag-swatch-dot subject-color ${
                      newColor === swatch.token ? 'selected' : ''
                    }`}
                    data-subject={swatch.token}
                    title={swatch.name}
                    aria-label={swatch.name}
                    onClick={() => setNewColor(swatch.token)}
                  />
                ))}
              </div>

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
                  disabled={!newCode.trim()}
                  onClick={() => void handleCreateTag()}
                >
                  <IconCheck size={13} /> Add Tag
                </button>
              </div>
            </div>
          )}

          <div className="subject-grid">
            {filtered.map((s) => {
              const isSelected =
                s.code.toLowerCase() === selected.code.toLowerCase();
              return (
                <div
                  key={s.code}
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={0}
                  className={`subject-option ${isSelected ? 'selected' : ''}`}
                  onClick={() => handleSelect(s.code)}
                  onKeyDown={(e) => {
                    if (
                      e.target !== e.currentTarget &&
                      (e.target as HTMLElement | null)?.closest('button')
                    ) {
                      return;
                    }
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      handleSelect(s.code);
                    }
                  }}
                >
                  <span
                    className="subject-pill"
                    data-subject={s.colorToken}
                  >
                    <span className="subject-dot" />
                    {s.code}
                  </span>
                  <span className="subject-option-label">{s.label}</span>
                  {s.custom ? (
                    <button
                      type="button"
                      className="tag-delete-btn"
                      title={`Delete custom tag ${s.code}`}
                      aria-label={`Delete ${s.code}`}
                      onClick={(e) => void handleDeleteTag(e, s.code)}
                    >
                      <IconX size={11} />
                    </button>
                  ) : (
                    isSelected && (
                      <IconCheck
                        size={13}
                        style={{ color: 'var(--accent-running)', marginLeft: 'auto', flexShrink: 0 }}
                      />
                    )
                  )}
                </div>
              );
            })}
            {filtered.length === 0 && (
              <div className="subject-empty">
                No matching tags — click <strong>+ New</strong> to create one
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};

export default SubjectPicker;
