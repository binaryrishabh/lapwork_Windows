import {
  FOCUS_PRESET_TAGS,
  GATE_SUBJECTS,
  type StudyTag,
  type TagPresetPack,
} from '../types/study';

export const TAG_COLOR_SWATCHES: ReadonlyArray<{
  token: string;
  name: string;
}> = [
  { token: 'subject-os', name: 'Indigo' },
  { token: 'subject-algo', name: 'Teal' },
  { token: 'subject-ds', name: 'Emerald' },
  { token: 'subject-em', name: 'Blue' },
  { token: 'subject-dm', name: 'Violet' },
  { token: 'subject-dbms', name: 'Pink' },
  { token: 'subject-ga', name: 'Amber' },
  { token: 'subject-dl', name: 'Orange' },
  { token: 'subject-coa', name: 'Coral' },
  { token: 'subject-cn', name: 'Sky' },
  { token: 'subject-c', name: 'Cyan' },
  { token: 'subject-toc', name: 'Purple' },
  { token: 'subject-cd', name: 'Rose' },
  { token: 'subject-rev', name: 'Lime' },
  { token: 'subject-general', name: 'Slate' },
];

const VALID_COLOR_TOKENS = new Set(TAG_COLOR_SWATCHES.map((s) => s.token));

const GENERAL_TAG: StudyTag = {
  code: 'General',
  label: 'General',
  colorToken: 'subject-general',
};

function dedupeTags(list: ReadonlyArray<StudyTag>): StudyTag[] {
  const map = new Map<string, StudyTag>();
  for (const tag of list) {
    const code = (tag.code || '').trim();
    if (!code) continue;
    const key = code.toLowerCase();
    if (!map.has(key)) {
      map.set(key, {
        code,
        label: (tag.label || code).trim(),
        colorToken: VALID_COLOR_TOKENS.has(tag.colorToken)
          ? tag.colorToken
          : 'subject-general',
        ...(tag.custom ? { custom: true } : {}),
      });
    }
  }
  if (!map.has('general')) {
    map.set('general', GENERAL_TAG);
  }
  return Array.from(map.values());
}

export const ALL_BUILTIN_TAGS: readonly StudyTag[] = dedupeTags([
  ...FOCUS_PRESET_TAGS,
  ...GATE_SUBJECTS,
]);

export function getPresetPackTags(
  pack: TagPresetPack,
  preserveCustomTags: ReadonlyArray<StudyTag> = [],
): StudyTag[] {
  const customOnly = preserveCustomTags.filter((t) => t.custom);
  if (pack === 'focus') {
    return dedupeTags([...FOCUS_PRESET_TAGS, ...customOnly]);
  }
  if (pack === 'gate') {
    return dedupeTags([...GATE_SUBJECTS, ...customOnly]);
  }
  return dedupeTags([...ALL_BUILTIN_TAGS, ...customOnly]);
}

export function getActiveTagsFromSettings(customTagsJson?: string): StudyTag[] {
  if (!customTagsJson || !customTagsJson.trim()) {
    return [...ALL_BUILTIN_TAGS];
  }
  try {
    const parsed = JSON.parse(customTagsJson) as unknown;
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return [...ALL_BUILTIN_TAGS];
    }
    const sanitized: StudyTag[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Partial<StudyTag> & { accentToken?: string };
      const code = typeof obj.code === 'string' ? obj.code.trim() : '';
      if (!code) continue;
      const label =
        typeof obj.label === 'string' && obj.label.trim()
          ? obj.label.trim()
          : code;
      const rawToken = obj.colorToken || obj.accentToken || 'subject-general';
      const colorToken = VALID_COLOR_TOKENS.has(rawToken)
        ? rawToken
        : hashTagColorToken(code);
      sanitized.push({
        code,
        label,
        colorToken,
        ...(obj.custom ? { custom: true } : {}),
      });
    }
    return sanitized.length > 0 ? dedupeTags(sanitized) : [...ALL_BUILTIN_TAGS];
  } catch {
    return [...ALL_BUILTIN_TAGS];
  }
}

function hashTagColorToken(code: string): string {
  const nonSlate = TAG_COLOR_SWATCHES.filter(
    (s) => s.token !== 'subject-general',
  );
  let hash = 0;
  for (let i = 0; i < code.length; i++) {
    hash = (hash * 31 + code.charCodeAt(i)) >>> 0;
  }
  return nonSlate[hash % nonSlate.length].token;
}

export function getSubjectMeta(
  codeOrLabel?: string | null,
  activeTagsOrJson?: readonly StudyTag[] | string,
): StudyTag {
  if (!codeOrLabel || !codeOrLabel.trim()) return GENERAL_TAG;
  const normalized = codeOrLabel.trim().toLowerCase();

  const activeTags =
    typeof activeTagsOrJson === 'string'
      ? getActiveTagsFromSettings(activeTagsOrJson)
      : activeTagsOrJson;

  if (activeTags) {
    const inActive = activeTags.find(
      (s) =>
        s.code.toLowerCase() === normalized ||
        s.label.toLowerCase() === normalized,
    );
    if (inActive) return inActive;
  }

  // Fallback to all built-in presets so historical sessions never lose colors
  const inBuiltins = ALL_BUILTIN_TAGS.find(
    (s) =>
      s.code.toLowerCase() === normalized ||
      s.label.toLowerCase() === normalized,
  );
  if (inBuiltins) return inBuiltins;

  // Deterministic badge for historical custom tags deleted or from another device
  return {
    code: codeOrLabel.trim(),
    label: codeOrLabel.trim(),
    colorToken: hashTagColorToken(normalized),
  };
}
