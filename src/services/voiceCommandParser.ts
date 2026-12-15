import {
  normalizeVideoDurationSeconds,
  parseVideoLengthInput,
} from '../utils/videoLength';

export type VoiceAppTarget = 'focus' | 'history' | 'analytics' | 'settings';
export type VoiceSettingsTabTarget =
  | 'general'
  | 'voice'
  | 'guard'
  | 'sync'
  | 'updates';
export type VoiceAppActionKind =
  | 'sync_now'
  | 'toggle_mini_window'
  | 'open_mini_window'
  | 'close_mini_window'
  | 'camera_guard_on'
  | 'camera_guard_off'
  | 'mute_tts'
  | 'unmute_tts';
export type VoiceStatsScope = 'today' | 'week' | 'streak' | 'active' | 'chapter';

export type VoiceCommand =
  | { type: 'wake' }
  | { type: 'start'; lectureName: string; subject?: string }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'resume_last_session' }
  | { type: 'subtract'; minutes: number }
  | { type: 'add'; minutes: number }
  | { type: 'save' }
  | { type: 'next'; lectureName: string; subject?: string }
  | { type: 'set_tag'; subject: string }
  | {
      type: 'set_chapter';
      chapter: string | null;
      subject?: string | null;
      target: 'active' | 'last_saved';
    }
  | {
      type: 'mark_chapter_done';
      chapter?: string | null;
      subject?: string | null;
      done: boolean;
    }
  | { type: 'rename'; lectureName: string; subject?: string }
  | {
      type: 'set_video_length';
      durationSeconds: number | null;
      target: 'active' | 'last_saved';
    }
  | { type: 'discard' }
  | { type: 'undo_discard' }
  | { type: 'total' }
  | {
      type: 'navigate';
      target: VoiceAppTarget;
      settingsTab?: VoiceSettingsTabTarget;
    }
  | { type: 'set_theme'; theme: 'dark' | 'light' | 'toggle' }
  | { type: 'app_action'; action: VoiceAppActionKind }
  | { type: 'query_stats'; scope: VoiceStatsScope; chapter?: string | null }
  | {
      type: 'set_timer_mode';
      timerMode: 'stopwatch' | 'pomodoro';
      preset?: 'classic' | 'deep' | 'ultradian' | 'custom';
      focusMinutes?: number;
      shortBreakMinutes?: number;
      longBreakMinutes?: number;
      roundsBeforeLong?: number;
      autoStartBreak?: boolean;
      flowOvertimeEnabled?: boolean;
    }
  | {
      type: 'break_control';
      action:
        | 'save_and_take_break'
        | 'start_break'
        | 'pause_break'
        | 'resume_break'
        | 'extend_break'
        | 'skip_break'
        | 'break_status';
      minutes?: number;
    }
  | {
      type: 'micro_break_control';
      action: 'enable' | 'disable' | 'start_now' | 'postpone' | 'skip';
      intervalMinutes?: number;
      durationSeconds?: number;
      postponeMinutes?: number;
    }
  | { type: 'set_daily_goal'; minutes: number }
  | { type: 'toggle_zen_mode'; enabled: boolean | 'toggle' }
  | {
      type: 'idle_nudge_control';
      action: 'enable' | 'disable' | 'snooze';
      minutes?: number;
    }
  | {
      type: 'set_tts_voice';
      voice?:
        | 'hi-IN-SwaraNeural'
        | 'hi-IN-MadhurNeural'
        | 'en-IN-NeerjaNeural'
        | 'en-IN-PrabhatNeural';
      language?: 'auto' | 'hindi' | 'english';
    }
  | { type: 'open_window' }
  | { type: 'minimize_window' }
  | { type: 'send_to_back' }
  | { type: 'hide_window' }
  | { type: 'push_staging_log'; dateIst?: string }
  | { type: 'sleep_voice' }
  | { type: 'mic_off' }
  | { type: 'ignored'; reason: 'no-wake-word' | 'unrecognized'; raw: string };

export interface ParseVoiceOptions {
  allowWithoutWakeWord?: boolean;
}

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fourty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
  a: 1,
  an: 1,
};

const LETTER_HOMOPHONES: Record<string, string> = {
  a: 'A',
  ay: 'A',
  b: 'B',
  bee: 'B',
  be: 'B',
  c: 'C',
  see: 'C',
  sea: 'C',
  d: 'D',
  dee: 'D',
  e: 'E',
  ee: 'E',
  f: 'F',
  ef: 'F',
  g: 'G',
  gee: 'G',
  h: 'H',
  aitch: 'H',
  i: 'I',
  eye: 'I',
};

const SUBJECT_ALIASES: Array<{
  alias: string;
  code: string;
  defaultTitle?: string;
}> = [
  // Universal Focus preset phrases (standalone voice phrase sets both tag + clean title)
  { alias: 'deep work', code: 'Work', defaultTitle: 'Deep Work' },
  { alias: 'coding', code: 'Code', defaultTitle: 'Coding' },
  { alias: 'programming', code: 'Code', defaultTitle: 'Coding' },
  { alias: 'reading', code: 'Read', defaultTitle: 'Reading' },
  { alias: 'writing', code: 'Write', defaultTitle: 'Writing' },
  { alias: 'planning', code: 'Plan', defaultTitle: 'Planning' },
  { alias: 'studying', code: 'Study', defaultTitle: 'Study' },

  // Multi-word GATE & CS subjects
  { alias: 'engineering mathematics', code: 'EM' },
  { alias: 'engineering math', code: 'EM' },
  { alias: 'engg mathematics', code: 'EM' },
  { alias: 'engg math', code: 'EM' },
  { alias: 'linear algebra', code: 'EM' },
  { alias: 'discrete mathematics', code: 'DM' },
  { alias: 'discrete math', code: 'DM' },
  { alias: 'general aptitude', code: 'GA' },
  { alias: 'operating systems', code: 'OS' },
  { alias: 'operating system', code: 'OS' },
  { alias: 'computer networks', code: 'CN' },
  { alias: 'computer network', code: 'CN' },
  { alias: 'computer organization', code: 'COA' },
  { alias: 'comp org', code: 'COA' },
  { alias: 'theory of computation', code: 'TOC' },
  { alias: 'compiler design', code: 'CD' },
  { alias: 'digital logic', code: 'DL' },
  { alias: 'data structures', code: 'DS' },
  { alias: 'c programming', code: 'C' },
  { alias: 'c prog', code: 'C' },
  { alias: 'c', code: 'C' },

  // Single-word subject / focus aliases
  { alias: 'aptitude', code: 'GA' },
  { alias: 'networks', code: 'CN' },
  { alias: 'database', code: 'DBMS' },
  { alias: 'databases', code: 'DBMS' },
  { alias: 'compiler', code: 'CD' },
  { alias: 'algorithms', code: 'Algo' },
  { alias: 'algorithm', code: 'Algo' },
  { alias: 'revision', code: 'Rev' },
  { alias: 'general', code: 'General' },
  { alias: 'work', code: 'Work', defaultTitle: 'Deep Work' },
  { alias: 'code', code: 'Code', defaultTitle: 'Coding' },
  { alias: 'study', code: 'Study', defaultTitle: 'Study' },
  { alias: 'read', code: 'Read', defaultTitle: 'Reading' },
  { alias: 'write', code: 'Write', defaultTitle: 'Writing' },
  { alias: 'plan', code: 'Plan', defaultTitle: 'Planning' },
  { alias: 'dbms', code: 'DBMS' },
  { alias: 'algo', code: 'Algo' },
  { alias: 'coa', code: 'COA' },
  { alias: 'toc', code: 'TOC' },
  { alias: 'em', code: 'EM' },
  { alias: 'dm', code: 'DM' },
  { alias: 'ga', code: 'GA' },
  { alias: 'os', code: 'OS' },
  { alias: 'cn', code: 'CN' },
  { alias: 'cd', code: 'CD' },
  { alias: 'dl', code: 'DL' },
  { alias: 'ds', code: 'DS' },
  { alias: 'rev', code: 'Rev' },
];

function normalizeText(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    // Convert Google ASR hyphenated negatives like "-5" / "- 15" into "minus 5" and "+5" into "plus 5" before stripping punctuation
    .replace(/(^|\s)[-–—−]\s*(\d+(?:\.\d+)?)\b/g, '$1minus $2')
    .replace(/(^|\s)\+\s*(\d+(?:\.\d+)?)\b/g, '$1plus $2')
    .replace(/[.,!?;:"()[\]{}–—-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const NATURAL_FILLER_TOKENS = new Set([
  'now',
  'please',
  'the',
  'my',
  'a',
  'an',
  'timer',
  'session',
  'clock',
  'focus',
  'study',
  'it',
  'this',
  'for',
  'me',
  'on',
  'up',
  'break',
  'today',
  'daily',
  'check',
  'current',
  'time',
]);

function matchesRelaxedCommand(
  remainder: string,
  verbs: readonly string[],
  exactPhrases: readonly string[] = [],
): boolean {
  if (exactPhrases.includes(remainder)) {
    return true;
  }
  for (const verb of verbs) {
    if (remainder === verb) {
      return true;
    }
    if (remainder.startsWith(`${verb} `)) {
      const trailing = remainder.slice(verb.length).trim();
      if (!trailing) return true;
      const tokens = trailing.split(' ').filter(Boolean);
      if (tokens.length > 0 && tokens.every((tok) => NATURAL_FILLER_TOKENS.has(tok))) {
        return true;
      }
    }
  }
  return false;
}

function parseIntegerWordSequence(tokens: string[]): number | null {
  if (tokens.length === 0) return null;

  // Handle single numeric token (integer or decimal)
  if (tokens.length === 1 && /^\d+(?:\.\d+)?$/.test(tokens[0])) {
    return Number(tokens[0]);
  }

  let total = 0;
  let current = 0;
  let consumed = false;

  for (const tok of tokens) {
    if (tok === 'and') continue;

    if (/^\d+(?:\.\d+)?$/.test(tok)) {
      current += Number(tok);
      consumed = true;
      continue;
    }

    if (tok === 'hundred') {
      current = (current === 0 ? 1 : current) * 100;
      consumed = true;
      continue;
    }

    if (tok in NUMBER_WORDS) {
      current += NUMBER_WORDS[tok];
      consumed = true;
      continue;
    }

    return null;
  }

  if (!consumed) return null;
  total += current;
  return total;
}

function parseSpokenMinutes(phrase: string): number | null {
  const clean = normalizeText(phrase);
  if (!clean) return null;

  // Common half/quarter hour expressions
  if (/^(?:half\s+(?:an\s+)?hour|half\s+hours)$/.test(clean)) {
    return 30;
  }
  if (/^(?:quarter\s+(?:of\s+)?(?:an\s+)?hour|quarter\s+hours)$/.test(clean)) {
    return 15;
  }

  // Compound "<X> hour(s) (and) <Y> minute(s)"
  const hrMinMatch = clean.match(
    /^(.+?)\s+hours?(?:\s+and)?\s+(.+?)\s+minutes?$/,
  );
  if (hrMinMatch) {
    const hrs = parseIntegerWordSequence(hrMinMatch[1].split(' '));
    const mins = parseIntegerWordSequence(hrMinMatch[2].split(' '));
    if (hrs !== null && mins !== null) {
      return clampMinutes(hrs * 60 + mins);
    }
  }

  // "<X> and (a) half hour(s)" or "an hour and a half"
  const andHalfHoursMatch = clean.match(
    /^(.+?)\s+and\s+(?:a\s+)?half\s+hours?$/,
  );
  if (andHalfHoursMatch) {
    const hrs = parseIntegerWordSequence(andHalfHoursMatch[1].split(' '));
    if (hrs !== null) {
      return clampMinutes(hrs * 60 + 30);
    }
  }

  if (/^(?:a|an|one)\s+hour\s+and\s+(?:a\s+)?half$/.test(clean)) {
    return 90;
  }

  // "<X> hour(s)"
  const hoursOnlyMatch = clean.match(/^(.+?)\s+hours?$/);
  if (hoursOnlyMatch) {
    const hrs = parseIntegerWordSequence(hoursOnlyMatch[1].split(' '));
    if (hrs !== null) {
      return clampMinutes(hrs * 60);
    }
  }

  // "<X> minute(s)" or bare "<X>"
  const minsPart = clean.replace(/\s+(?:minutes?|mins?)$/, '').trim();
  const mins = parseIntegerWordSequence(minsPart.split(' '));
  if (mins !== null) {
    return clampMinutes(mins);
  }

  return null;
}

function clampMinutes(value: number): number | null {
  if (!Number.isFinite(value) || value <= 0) return null;
  return Math.min(720, Math.max(1, Math.round(value)));
}

export interface VoiceCustomTagInput {
  code: string;
  label: string;
}

function extractSubjectAndLecture(
  argText: string,
  customTags?: VoiceCustomTagInput[],
): {
  lectureName: string;
  subject?: string;
} {
  let rest = argText.trim();
  if (!rest) return { lectureName: '' };

  if (rest === 'session') {
    return { lectureName: '' };
  }
  if (rest.startsWith('session ')) {
    rest = rest.slice('session '.length).trim();
    if (!rest) return { lectureName: '' };
  }

  let detectedSubject: string | undefined;
  let defaultTitle: string | undefined;

  for (const entry of SUBJECT_ALIASES) {
    if (rest === entry.alias) {
      detectedSubject = entry.code;
      defaultTitle = entry.defaultTitle;
      rest = '';
      break;
    }
    if (rest.startsWith(`${entry.alias} `)) {
      detectedSubject = entry.code;
      rest = rest.slice(entry.alias.length).trim();
      break;
    }
  }

  // Fallback to user-defined custom tags if no built-in alias matched
  if (!detectedSubject && Array.isArray(customTags) && customTags.length > 0) {
    const candidates: Array<{ phrase: string; code: string; title: string }> = [];
    for (const t of customTags) {
      const codeNorm = normalizeText(t.code);
      const labelNorm = normalizeText(t.label);
      if (labelNorm) {
        candidates.push({ phrase: labelNorm, code: t.code, title: t.label });
      }
      if (codeNorm && codeNorm !== labelNorm) {
        candidates.push({ phrase: codeNorm, code: t.code, title: t.label });
      }
    }
    candidates.sort((a, b) => b.phrase.length - a.phrase.length);

    for (const c of candidates) {
      if (rest === c.phrase) {
        detectedSubject = c.code;
        defaultTitle = c.title;
        rest = '';
        break;
      }
      if (rest.startsWith(`${c.phrase} `)) {
        detectedSubject = c.code;
        rest = rest.slice(c.phrase.length).trim();
        break;
      }
    }
  }

  if (!rest) {
    return {
      lectureName: defaultTitle ?? '',
      ...(detectedSubject ? { subject: detectedSubject } : {}),
    };
  }

  const normalizedLec = normalizeLectureCode(rest);
  return {
    lectureName: normalizedLec,
    ...(detectedSubject ? { subject: detectedSubject } : {}),
  };
}

function normalizeLectureCode(rawRest: string): string {
  const lecPrefixMatch = rawRest.match(/^(?:lecture|lec)\b\s*(.*)$/);
  const sessionPrefixMatch = rawRest.match(/^session\b\s*(.*)$/);
  const hadLecPrefix = Boolean(lecPrefixMatch);
  const withoutPrefix = (
    lecPrefixMatch
      ? lecPrefixMatch[1]
      : sessionPrefixMatch
        ? sessionPrefixMatch[1]
        : rawRest
  ).trim();

  if (!withoutPrefix) {
    return '';
  }

  // Direct compact alphanumeric like "7b", "101e", "12a", "4"
  const compactMatch = withoutPrefix.match(/^(\d{1,3})\s*([a-z])$/i);
  if (compactMatch) {
    return `Lec ${compactMatch[1]}${compactMatch[2].toUpperCase()}`;
  }

  const tokens = withoutPrefix.split(' ').filter(Boolean);

  // Check if last token is a letter / spoken letter homophone (e.g. "seven b", "7 bee", "four a")
  if (tokens.length >= 2) {
    const last = tokens[tokens.length - 1];
    const mappedLetter = LETTER_HOMOPHONES[last];
    if (mappedLetter) {
      const numVal = parseIntegerWordSequence(tokens.slice(0, -1));
      if (numVal !== null && Number.isInteger(numVal) && numVal > 0 && numVal <= 500) {
        return `Lec ${numVal}${mappedLetter}`;
      }
    }
  }

  // Bare number like "7" or "seven"
  const bareNum = parseIntegerWordSequence(tokens);
  if (bareNum !== null && Number.isInteger(bareNum) && bareNum > 0 && bareNum <= 500) {
    return `Lec ${bareNum}`;
  }

  // Freeform topic name — capitalize first letter cleanly
  const source = hadLecPrefix ? `Lec ${withoutPrefix}` : withoutPrefix;
  return source.charAt(0).toUpperCase() + source.slice(1);
}

export function transcriptContainsWakeWord(
  transcript: string,
  wakeWord: string = 'timer',
): boolean {
  const clean = normalizeText(transcript);
  if (!clean) return false;
  const normWake = normalizeText(wakeWord) || 'timer';

  if (normWake === 'timer') {
    if (/\b(?:timer|tymer)(?:'s|s)?\b/i.test(clean)) return true;
    return /(?:^|[\s,.;:!?"'()[\]{}])टाइमर(?=$|[\s,.;:!?"'()[\]{}])/.test(clean);
  }

  const escaped = normWake.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wordRe = new RegExp(
    `(?:^|[\\s,.;:!?"'()[\\]{}])${escaped}(?:'s|s)?(?=$|[\\s,.;:!?"'()[\\]{}])`,
    'i',
  );
  return wordRe.test(clean);
}

/**
 * Hard code guard enforced whenever the voice engine is in Standby:
 * blocks all commands UNLESS the batch explicitly contains a `wake` command,
 * the transcript explicitly contains the wake word, OR the user said `undo`
 * while an active 15s discard/save undo window is live.
 */
export function filterCommandsForStandbyWake(
  commands: VoiceCommand[],
  transcript: string,
  wakeWord: string = 'timer',
  canUndoDiscard: boolean = false,
): {
  allowed: boolean;
  commands: VoiceCommand[];
  blockedReason?: 'no-wake-word';
} {
  const nonIgnored = commands.filter((c) => c.type !== 'ignored');
  if (nonIgnored.length === 0) {
    const fallback =
      commands.length > 0
        ? commands
        : ([
            {
              type: 'ignored',
              reason: 'no-wake-word',
              raw: transcript,
            },
          ] satisfies VoiceCommand[]);
    return { allowed: false, commands: fallback, blockedReason: 'no-wake-word' };
  }

  const hasWakeCmd = nonIgnored.some((c) => c.type === 'wake');
  const hasWakeTranscript = transcriptContainsWakeWord(transcript, wakeWord);
  const isUndoOnly =
    canUndoDiscard && nonIgnored.every((c) => c.type === 'undo_discard');

  if (hasWakeCmd || hasWakeTranscript || isUndoOnly) {
    return { allowed: true, commands: nonIgnored };
  }

  return {
    allowed: false,
    commands: [
      {
        type: 'ignored',
        reason: 'no-wake-word',
        raw: transcript,
      },
    ],
    blockedReason: 'no-wake-word',
  };
}

export function parseBareCommand(
  transcript: string,
  customTags?: VoiceCustomTagInput[],
  wakeWord: string = 'timer',
): VoiceCommand {
  return parseVoiceTranscript(transcript, wakeWord, customTags, {
    allowWithoutWakeWord: true,
  });
}

export function parseVoiceTranscript(
  transcript: string,
  wakeWord: string = 'timer',
  customTags?: VoiceCustomTagInput[],
  options?: ParseVoiceOptions,
): VoiceCommand {
  const raw = transcript || '';
  const normalized = normalizeText(raw);
  if (!normalized) {
    return { type: 'ignored', reason: 'no-wake-word', raw };
  }

  const normWake = normalizeText(wakeWord) || 'timer';
  const wakeVariants =
    normWake === 'timer'
      ? [
          'hey timer',
          'ok timer',
          'okay timer',
          "timer's",
          'timers',
          'timer',
          'tymer',
        ]
      : [
          `hey ${normWake}`,
          `ok ${normWake}`,
          `okay ${normWake}`,
          `${normWake}'s`,
          `${normWake}s`,
          normWake,
        ];

  let remainder: string | null = null;
  let matchedBareWake = false;
  for (const w of wakeVariants) {
    if (normalized === w) {
      remainder = '';
      matchedBareWake = true;
      break;
    }
    if (normalized.startsWith(`${w} `)) {
      remainder = normalized.slice(w.length).trim();
      if (!remainder) matchedBareWake = true;
      break;
    }
  }

  // Freeform continuous ASR (e.g. Vosk) guard: allow leading filler words
  // ("okay timer pause", "uh timer start 7B") ONLY when the wake word is
  // followed immediately by a valid command verb so background lecture talk
  // mentioning "timer" never false-triggers.
  if (remainder === null) {
    const commandVerbRe =
      /^(?:start|begin|shuru|pause|hold|break|take|resume|continue|unpause|minus|subtract|remove|deduct|plus|add|save|finish|complete|done|stop|end|next|rename|change|title|discard|delete|reset|cancel|drop|undo|restore|total|daily|today|todays|today's|status|check|current|what|show|open|expand|full|maximize|hide|minimize|mini|close|quit|exit|band|send|back|peeche|background|go|mic|mute|sleep|stand\s*by|voice|rok|roko|ruko|isko|hata)\b/;
    for (const w of wakeVariants) {
      const escapedWake = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const boundaryRe = new RegExp(`(?:^|\\s)${escapedWake}\\s+(.+)$`);
      const m = boundaryRe.exec(normalized);
      if (m && m[1]) {
        const tail = m[1].trim();
        if (commandVerbRe.test(tail)) {
          remainder = tail;
          break;
        }
      }
    }
  }

  if (matchedBareWake) {
    return { type: 'wake' };
  }

  if (remainder === null) {
    if (options?.allowWithoutWakeWord) {
      remainder = normalized;
    } else {
      return { type: 'ignored', reason: 'no-wake-word', raw };
    }
  }

  if (!remainder) {
    return { type: 'wake' };
  }

  // Mic off / pause listening (checked BEFORE stop/save so "stop listening" never saves)
  if (
    matchesRelaxedCommand(
      remainder,
      ['mic off', 'stop listening', 'mute mic', 'sleep mic', 'turn off mic', 'voice off'],
      [],
    )
  ) {
    return { type: 'mic_off' };
  }

  // Return Awake voice assistant back to Standby
  if (
    matchesRelaxedCommand(
      remainder,
      ['sleep', 'standby', 'go to sleep', 'stand by'],
      ['sleep voice', 'go standby', 'go to standby', 'enter standby'],
    )
  ) {
    return { type: 'sleep_voice' };
  }

  // Send window to back (checked AFTER sleep_voice so "go to sleep" stays sleep_voice)
  if (
    matchesRelaxedCommand(
      remainder,
      [
        'send to back',
        'send window to back',
        'go to back',
        'go back',
        'go behind',
        'back pe chale jao',
        'peeche chale jao',
        'peeche jao',
        'peeche bhej do',
        'peeche bhejo',
        'mini window peeche bhejo',
        'background mein jao',
        'piche chale jao',
        'piche jao',
        'piche bhej do',
      ],
      [],
    )
  ) {
    return { type: 'send_to_back' };
  }

  // Minimize currently active window following locked flow (Full -> Mini -> Taskbar)
  if (
    matchesRelaxedCommand(
      remainder,
      [
        'minimize',
        'minimize window',
        'minimize the window',
        'minimize app',
        'minimize kar do',
        'minimize karo',
        'window minimize karo',
        'window minimize kar do',
        'chota kar do',
        'chhota kar do',
        'छोटा कर दो',
        'मिनिमाइज़',
        'मिनिमाइज़ कर दो',
      ],
      [],
    )
  ) {
    return { type: 'minimize_window' };
  }

  // Hide / minimize / voice "quit" -> Tray Standby (NEVER stops mic or terminates process)
  if (
    matchesRelaxedCommand(
      remainder,
      [
        'hide window',
        'hide',
        'close window',
        'close app',
        'close',
        'quit',
        'quit app',
        'quit lapwork',
        'exit',
        'band karo',
        'app band karo',
        'isko band karo',
        'tray mein chhupa do',
        'tray mein chupa do',
        'hide to tray',
        'minimize to tray',
      ],
      [],
    )
  ) {
    return { type: 'hide_window' };
  }

  // Undo recent discard, accidental save, or recover from Undo Vault
  if (
    matchesRelaxedCommand(
      remainder,
      [
        'undo',
        'undo discard',
        'undo delete',
        'undo save',
        'undo last',
        'undo last session',
        'undo the last session',
        'last undo kar do',
        'last undo karo',
        'pichla undo kar do',
        'pichla undo karo',
        'pichla discard wapas lao',
        'discarded session wapas lao',
        'restore',
        'restore session',
        'restore last session',
        'restore last discarded',
        'wapas lao',
        'galti se ho gaya',
      ],
      [],
    )
  ) {
    return { type: 'undo_discard' };
  }

  // Resume last saved session
  if (
    matchesRelaxedCommand(
      remainder,
      [
        'resume last session',
        'resume previous session',
        'continue last session',
        'pichla session continue karo',
        'last session wapas chalu karo',
      ],
      [],
    )
  ) {
    return { type: 'resume_last_session' };
  }

  // Set Theme (light / dark / toggle)
  if (
    matchesRelaxedCommand(
      remainder,
      ['light mode', 'switch to light mode', 'enable light mode', 'dark mode se light mode kar do'],
      [],
    )
  ) {
    return { type: 'set_theme', theme: 'light' };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      ['dark mode', 'switch to dark mode', 'enable dark mode', 'dark mode kar do'],
      [],
    )
  ) {
    return { type: 'set_theme', theme: 'dark' };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      ['toggle theme', 'switch theme', 'change theme', 'theme change kar do'],
      [],
    )
  ) {
    return { type: 'set_theme', theme: 'toggle' };
  }

  // App-wide global actions
  if (matchesRelaxedCommand(remainder, ['sync now', 'sync data', 'sync sheets', 'sync cloud'], [])) {
    return { type: 'app_action', action: 'sync_now' };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      ['open mini window', 'show mini window', 'mini window kholo', 'mini window open karo', 'mini timer', 'mini'],
      [],
    )
  ) {
    return { type: 'app_action', action: 'open_mini_window' };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      [
        'close mini window',
        'exit mini window',
        'mini window band karo',
        'restore main window',
        'main window kholo',
        'badi window kholo',
      ],
      [],
    )
  ) {
    return { type: 'app_action', action: 'close_mini_window' };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      ['toggle mini window', 'mini window'],
      [],
    )
  ) {
    return { type: 'app_action', action: 'toggle_mini_window' };
  }
  if (matchesRelaxedCommand(remainder, ['camera guard on', 'enable camera guard'], [])) {
    return { type: 'app_action', action: 'camera_guard_on' };
  }
  if (matchesRelaxedCommand(remainder, ['camera guard off', 'disable camera guard'], [])) {
    return { type: 'app_action', action: 'camera_guard_off' };
  }
  if (matchesRelaxedCommand(remainder, ['mute tts', 'mute voice reply', 'mute replies'], [])) {
    return { type: 'app_action', action: 'mute_tts' };
  }
  if (matchesRelaxedCommand(remainder, ['unmute tts', 'unmute voice reply', 'unmute replies'], [])) {
    return { type: 'app_action', action: 'unmute_tts' };
  }

  // Lecture video length tracking (set / clear for active or last saved session)
  if (
    /\b(?:video\s*(?:length|len|duration)|वीडियो\s*लेंथ)\b/i.test(remainder)
  ) {
    const isLastTarget = /\b(?:last|previous|pichla|pichle|पिछले)\b/i.test(
      remainder,
    );
    const target: 'active' | 'last_saved' = isLastTarget
      ? 'last_saved'
      : 'active';
    if (/\b(?:remove|clear|delete|hata|reset)\b/i.test(remainder) || /हटा/.test(remainder)) {
      return { type: 'set_video_length', durationSeconds: null, target };
    }
    const afterLabel = remainder
      .replace(/^.*?\b(?:video\s*(?:length|len|duration)|वीडियो\s*लेंथ)\b/i, '')
      .replace(/^(?:\s+(?:to|is|of|for|ko|ki|ka|set|daal do|dal do|kar do|rakh do))+/i, '')
      .replace(/\s+(?:kar do|daal do|dal do|rakh do|hai|please|now)$/gi, '')
      .trim();
    const directSecs = parseVideoLengthInput(afterLabel);
    if (directSecs !== null) {
      return {
        type: 'set_video_length',
        durationSeconds: directSecs,
        target,
      };
    }
    const spokenMins = parseSpokenMinutes(afterLabel);
    if (spokenMins !== null) {
      return {
        type: 'set_video_length',
        durationSeconds: normalizeVideoDurationSeconds(spokenMins * 60),
        target,
      };
    }
  }

  // Zen Mode control
  if (/\b(?:zen\s*mode|zen)\b/i.test(remainder)) {
    if (/\b(?:off|disable|exit|close|band|hatao)\b/i.test(remainder)) {
      return { type: 'toggle_zen_mode', enabled: false };
    }
    if (/\b(?:on|enable|open|enter|start|chalu)\b/i.test(remainder)) {
      return { type: 'toggle_zen_mode', enabled: true };
    }
    if (matchesRelaxedCommand(remainder, ['zen', 'zen mode', 'toggle zen', 'toggle zen mode'], [])) {
      return { type: 'toggle_zen_mode', enabled: 'toggle' };
    }
  }

  // Daily Goal adjustment (15..960m)
  if (/\b(?:daily\s+goal|study\s+goal|today'?s?\s+goal|goal)\b/i.test(remainder)) {
    const afterGoal = remainder
      .replace(/^.*?\b(?:daily\s+goal|study\s+goal|today'?s?\s+goal|goal)\b/i, '')
      .replace(/^(?:\s+(?:to|is|at|for|ko|set|kar\s+do|rakh\s+do))+/i, '')
      .replace(/\s+(?:kar\s+do|rakh\s+do|set|hai|please)$/i, '')
      .trim();
    const mins = parseSpokenMinutes(afterGoal);
    if (mins !== null) {
      return {
        type: 'set_daily_goal',
        minutes: Math.min(960, Math.max(15, Math.round(mins))),
      };
    }
  }

  // Idle Nudge enable / disable / snooze (max 120m)
  if (/\b(?:idle\s+nudge|nudge)\b/i.test(remainder)) {
    if (/\b(?:off|disable|band|stop)\b/i.test(remainder)) {
      return { type: 'idle_nudge_control', action: 'disable' };
    }
    if (/\b(?:snooze|pause|delay|later|baad)\b/i.test(remainder)) {
      const durMatch = remainder.match(
        /\b(\d+|one|two|three|five|ten|fifteen|twenty|thirty|forty\s*five|sixty|ninety)\s*(?:min|mins|minute|minutes|hr|hour|hours)?\b/i,
      );
      const mins = (durMatch ? parseSpokenMinutes(durMatch[0]) : null) ?? 30;
      return {
        type: 'idle_nudge_control',
        action: 'snooze',
        minutes: Math.min(120, Math.max(1, Math.round(mins))),
      };
    }
    if (/\b(?:on|enable|chalu|start)\b/i.test(remainder)) {
      return { type: 'idle_nudge_control', action: 'enable' };
    }
  }

  // TTS Voice / Language switching
  if (
    /\b(?:swara|madhur|neerja|prabhat|male\s+voice|female\s+voice|hindi\s+voice|english\s+voice|hindi\s+reply|english\s+reply|auto\s+reply\s+language)\b/i.test(
      remainder,
    )
  ) {
    let voice:
      | 'hi-IN-SwaraNeural'
      | 'hi-IN-MadhurNeural'
      | 'en-IN-NeerjaNeural'
      | 'en-IN-PrabhatNeural'
      | undefined;
    let language: 'auto' | 'hindi' | 'english' | undefined;
    const isEnglish = /\benglish\b/i.test(remainder);
    const isMale = /\bmale\b/i.test(remainder);
    const isFemale = /\bfemale\b/i.test(remainder);

    if (/\bmadhur\b/i.test(remainder)) voice = 'hi-IN-MadhurNeural';
    else if (/\bswara\b/i.test(remainder)) voice = 'hi-IN-SwaraNeural';
    else if (/\bneerja\b/i.test(remainder)) voice = 'en-IN-NeerjaNeural';
    else if (/\bprabhat\b/i.test(remainder)) voice = 'en-IN-PrabhatNeural';
    else if (isMale) voice = isEnglish ? 'en-IN-PrabhatNeural' : 'hi-IN-MadhurNeural';
    else if (isFemale) voice = isEnglish ? 'en-IN-NeerjaNeural' : 'hi-IN-SwaraNeural';
    else if (isEnglish) voice = 'en-IN-NeerjaNeural';
    else if (/\bhindi\s+voice\b/i.test(remainder)) voice = 'hi-IN-SwaraNeural';

    if (/\bhindi\s+reply\b/i.test(remainder)) language = 'hindi';
    else if (/\benglish\s+reply\b/i.test(remainder)) language = 'english';
    else if (/\bauto\b/i.test(remainder)) language = 'auto';

    return {
      type: 'set_tts_voice',
      ...(voice ? { voice } : {}),
      ...(language ? { language } : {}),
    };
  }

  // Staging Sheet push ("push today's log to sheet", "aaj ka log sheet mein push kar do")
  if (
    (/\b(?:staging|sheet)\b/i.test(remainder) &&
      /\b(?:push|sync|send|upload|log|logs)\b/i.test(remainder)) ||
    /\b(?:push|sync|send)\s+(?:today'?s?\s+)?logs?\b/i.test(remainder) ||
    /\baaj\s+ka\s+log\b/i.test(remainder)
  ) {
    return { type: 'push_staging_log' };
  }

  // App-wide Navigation
  if (matchesRelaxedCommand(remainder, ['open voice settings', 'go to voice settings', 'voice settings'], [])) {
    return { type: 'navigate', target: 'settings', settingsTab: 'voice' };
  }
  if (matchesRelaxedCommand(remainder, ['open sync settings', 'go to sync settings', 'sync settings'], [])) {
    return { type: 'navigate', target: 'settings', settingsTab: 'sync' };
  }
  if (matchesRelaxedCommand(remainder, ['open focus guard', 'open guard settings', 'focus guard settings'], [])) {
    return { type: 'navigate', target: 'settings', settingsTab: 'guard' };
  }
  if (matchesRelaxedCommand(remainder, ['open update settings', 'open updates', 'check updates tab'], [])) {
    return { type: 'navigate', target: 'settings', settingsTab: 'updates' };
  }
  if (matchesRelaxedCommand(remainder, ['open settings', 'go to settings', 'settings'], [])) {
    return { type: 'navigate', target: 'settings' };
  }
  if (matchesRelaxedCommand(remainder, ['open history', 'go to history', 'history'], [])) {
    return { type: 'navigate', target: 'history' };
  }
  if (matchesRelaxedCommand(remainder, ['open analytics', 'open stats', 'go to analytics', 'go to stats', 'analytics', 'stats'], [])) {
    return { type: 'navigate', target: 'analytics' };
  }
  if (matchesRelaxedCommand(remainder, ['open focus', 'focus mode', 'go to focus', 'go to timer'], [])) {
    return { type: 'navigate', target: 'focus' };
  }

  // Query live stats without leaving current view
  if (matchesRelaxedCommand(remainder, ['my streak', 'current streak', 'check streak', 'streak'], [])) {
    return { type: 'query_stats', scope: 'streak' };
  }
  if (matchesRelaxedCommand(remainder, ['weekly total', 'this week', 'week stats', 'weekly stats'], [])) {
    return { type: 'query_stats', scope: 'week' };
  }

  // Chapter completion toggles (done / not done)
  if (
    matchesRelaxedCommand(
      remainder,
      ['mark chapter done', 'chapter done', 'finish chapter', 'complete chapter'],
      ['mark this chapter done'],
    )
  ) {
    return { type: 'mark_chapter_done', chapter: null, done: true };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      ['mark chapter undone', 'chapter undone', 'unmark chapter'],
      ['mark this chapter not done'],
    )
  ) {
    return { type: 'mark_chapter_done', chapter: null, done: false };
  }
  const markChapDoneMatch = remainder.match(
    /^mark\s+(?:chapter\s+)?(.+?)\s+(?:as\s+)?(done|complete|completed|undone|not done)$/,
  );
  if (markChapDoneMatch && markChapDoneMatch[1]) {
    const isUndone =
      markChapDoneMatch[2] === 'undone' || markChapDoneMatch[2] === 'not done';
    return {
      type: 'mark_chapter_done',
      chapter: markChapDoneMatch[1].trim(),
      done: !isUndone,
    };
  }

  // Chapter stats queries
  if (
    matchesRelaxedCommand(
      remainder,
      ['chapter stats', 'chapter hours', 'how much time on this chapter'],
      [],
    )
  ) {
    return { type: 'query_stats', scope: 'chapter', chapter: null };
  }
  const chapStatsMatch = remainder.match(
    /^(?:how much time(?: spent)? (?:on|in)|stats for chapter|hours (?:on|in|for))\s+(.+)$/,
  );
  if (chapStatsMatch && chapStatsMatch[1]) {
    const chArg = chapStatsMatch[1].replace(/^chapter\s+/i, '').trim();
    return {
      type: 'query_stats',
      scope: 'chapter',
      chapter: chArg === 'this chapter' ? null : chArg,
    };
  }

  // Dedicated Chapter selection / clear
  if (
    matchesRelaxedCommand(
      remainder,
      ['clear chapter', 'remove chapter', 'no chapter', 'chapter hata do'],
      [],
    )
  ) {
    return { type: 'set_chapter', chapter: null, target: 'active' };
  }
  const setChapMatch = remainder.match(
    /^(?:set|change|switch|select)\s+(?:the\s+)?chapter\s+(?:to\s+)?(.+)$/,
  );
  if (setChapMatch && setChapMatch[1]) {
    const chapName = setChapMatch[1].replace(/\s+(?:kar do|rakh do|daal do)$/i, '').trim();
    return {
      type: 'set_chapter',
      chapter: chapName || null,
      target: 'active',
    };
  }
  if (remainder.startsWith('chapter ')) {
    const chapName = remainder.slice('chapter '.length).trim();
    return {
      type: 'set_chapter',
      chapter: chapName || null,
      target: 'active',
    };
  }

  // Dedicated Topic / Subject / Tag switch ONLY (strictly preserves active session title)
  const tagOnlyPrefixes = [
    'change topic to ',
    'change the topic to ',
    'change subject to ',
    'change the subject to ',
    'change tag to ',
    'change the tag to ',
    'set topic to ',
    'set subject to ',
    'set tag to ',
    'switch topic to ',
    'switch subject to ',
    'switch tag to ',
    'topic ',
    'subject ',
  ];
  for (const prefix of tagOnlyPrefixes) {
    if (remainder.startsWith(prefix)) {
      const arg = remainder.slice(prefix.length).trim();
      const { subject } = extractSubjectAndLecture(arg, customTags);
      if (subject) {
        return { type: 'set_tag', subject };
      }
      return { type: 'ignored', reason: 'unrecognized', raw };
    }
  }

  // Discard / Delete current unsaved session (strict anti-accidental-loss guard)
  if (
    matchesRelaxedCommand(
      remainder,
      [
        'discard',
        'discard session',
        'discard the session',
        'discard this session',
        'discard timer',
        'delete session',
        'delete the session',
        'delete this session',
        'cancel session',
        'drop session',
        'reset',
        'cancel',
        'session delete kar do',
        'session hata do',
        'session hatao',
        'isko delete kar do',
      ],
      [],
    )
  ) {
    return { type: 'discard' };
  }

  // Rename active session / tag
  const renamePrefixes = [
    'rename the session to ',
    'rename the session ',
    'rename session to ',
    'rename session ',
    'rename this session to ',
    'rename this to ',
    'rename to ',
    'rename ',
    'change title to ',
    'change name to ',
    'set title to ',
    'set name to ',
  ];
  for (const prefix of renamePrefixes) {
    if (remainder.startsWith(prefix)) {
      const arg = remainder.slice(prefix.length).trim();
      const { lectureName, subject } = extractSubjectAndLecture(arg, customTags);
      if (lectureName || subject) {
        return {
          type: 'rename',
          lectureName,
          ...(subject ? { subject } : {}),
        };
      }
      return { type: 'ignored', reason: 'unrecognized', raw };
    }
  }

  // Check Next / Save and Start Next BEFORE relaxed Save so "save and start 3B" never matches Save!
  const nextPrefixes = [
    'save and start next',
    'save and start',
    'save and next',
    'next',
  ];
  for (const prefix of nextPrefixes) {
    if (remainder === prefix) {
      return { type: 'next', lectureName: '' };
    }
    if (remainder.startsWith(`${prefix} `)) {
      const arg = remainder.slice(prefix.length).trim();
      const { lectureName, subject } = extractSubjectAndLecture(arg, customTags);
      return {
        type: 'next',
        lectureName,
        ...(subject ? { subject } : {}),
      };
    }
  }

  // Adaptive Pomodoro / Ultradian / Stopwatch Mode Switching & Guided Micro-Break / Break Controls
  if (
    matchesRelaxedCommand(
      remainder,
      [
        'stopwatch mode',
        'flowtime mode',
        'switch to stopwatch',
        'use stopwatch',
        'stopwatch lagao',
        'stopwatch wapas lagao',
      ],
      [],
    )
  ) {
    return { type: 'set_timer_mode', timerMode: 'stopwatch' };
  }

  if (/\b(?:flow\s*overtime|overtime)\b/i.test(remainder)) {
    if (/\b(?:off|disable|band|stop)\b/i.test(remainder)) {
      return {
        type: 'set_timer_mode',
        timerMode: 'pomodoro',
        flowOvertimeEnabled: false,
      };
    }
    if (/\b(?:on|enable|chalu|start)\b/i.test(remainder)) {
      return {
        type: 'set_timer_mode',
        timerMode: 'pomodoro',
        flowOvertimeEnabled: true,
      };
    }
  }

  if (/\bauto\s*start\s*break\b/i.test(remainder)) {
    if (/\b(?:off|disable|band)\b/i.test(remainder)) {
      return {
        type: 'set_timer_mode',
        timerMode: 'pomodoro',
        autoStartBreak: false,
      };
    }
    if (/\b(?:on|enable|chalu)\b/i.test(remainder)) {
      return {
        type: 'set_timer_mode',
        timerMode: 'pomodoro',
        autoStartBreak: true,
      };
    }
  }

  if (
    /\b(?:pomodoro|ultradian|25\s*(?:by|\/|\s+)\s*5|50\s*(?:by|\/|\s+)\s*10|90\s*(?:by|\/|\s+)\s*20)\b/i.test(
      remainder,
    )
  ) {
    if (/\b90\b.*\b20\b|\bultradian\b/i.test(remainder)) {
      return { type: 'set_timer_mode', timerMode: 'pomodoro', preset: 'ultradian' };
    }
    if (/\b50\b.*\b10\b/i.test(remainder)) {
      return { type: 'set_timer_mode', timerMode: 'pomodoro', preset: 'deep' };
    }
    if (/\b25\b.*\b5\b|\bclassic\b/i.test(remainder)) {
      return { type: 'set_timer_mode', timerMode: 'pomodoro', preset: 'classic' };
    }
    const nums = remainder.match(/\b(\d{1,3})\b/g)?.map(Number) ?? [];
    if (nums.length >= 2 && nums[0] >= 5 && nums[0] <= 180 && nums[1] >= 1 && nums[1] <= 45) {
      return {
        type: 'set_timer_mode',
        timerMode: 'pomodoro',
        preset: 'custom',
        focusMinutes: nums[0],
        shortBreakMinutes: nums[1],
      };
    }
    return { type: 'set_timer_mode', timerMode: 'pomodoro' };
  }

  // Guided Micro-Break controls
  if (/\bmicro[\s-]*breaks?\b/i.test(remainder)) {
    const durationMatch = remainder.match(
      /\b(\d+|one|two|three|five|ten|fifteen|twenty|twenty five|thirty|forty five)\s*(?:min|mins|minute|minutes)\b/i,
    );
    const parsedMins = durationMatch
      ? parseSpokenMinutes(durationMatch[0])
      : null;
    if (/\b(?:off|disable|stop|band)\b/i.test(remainder)) {
      return { type: 'micro_break_control', action: 'disable' };
    }
    if (/\b(?:postpone|snooze|later|baad)\b/i.test(remainder)) {
      return {
        type: 'micro_break_control',
        action: 'postpone',
        postponeMinutes: parsedMins ?? 5,
      };
    }
    if (/\b(?:skip|dismiss|done|hata)\b/i.test(remainder)) {
      return { type: 'micro_break_control', action: 'skip' };
    }
    if (/\b(?:start|do|take|begin)\b/i.test(remainder) && !/\bevery\b/i.test(remainder)) {
      return { type: 'micro_break_control', action: 'start_now' };
    }
    return {
      type: 'micro_break_control',
      action: 'enable',
      ...(parsedMins && [20, 25, 30, 45].includes(parsedMins)
        ? { intervalMinutes: parsedMins }
        : {}),
    };
  }

  // Dedicated Break controls (BEFORE pause/resume/save catch-alls)
  if (
    /\b(?:save\s+and\s+(?:take|start)\s+(?:a\s+)?break|save\s+karke\s+break)\b/i.test(
      remainder,
    )
  ) {
    return { type: 'break_control', action: 'save_and_take_break' };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      ['pause break', 'pause the break', 'break pause', 'break pause karo'],
      [],
    )
  ) {
    return { type: 'break_control', action: 'pause_break' };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      ['resume break', 'resume the break', 'continue break', 'break resume', 'break resume karo'],
      [],
    )
  ) {
    return { type: 'break_control', action: 'resume_break' };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      [
        'skip break',
        'end break',
        'stop break',
        'finish break',
        'back to study',
        'break khatam',
        'break khatam karo',
        'break band karo',
      ],
      [],
    )
  ) {
    return { type: 'break_control', action: 'skip_break' };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      ['break status', 'break time', 'break left', 'how much break'],
      ['how much break is left'],
    )
  ) {
    return { type: 'break_control', action: 'break_status' };
  }
  if (
    /\b(?:extend|add)\b.*\bbreak\b|\bbreak\b.*\b(?:extend|add|badha|badhao)\b/i.test(
      remainder,
    )
  ) {
    const durMatch = remainder.match(
      /\b(\d+|one|two|three|five|ten|fifteen|twenty|twenty five|thirty|forty five|sixty)\s*(?:min|mins|minute|minutes|hr|hour|hours)?\b/i,
    );
    const mins = (durMatch ? parseSpokenMinutes(durMatch[0]) : null) ?? 5;
    return { type: 'break_control', action: 'extend_break', minutes: mins };
  }
  if (
    matchesRelaxedCommand(
      remainder,
      ['take break', 'take a break', 'start break', 'start a break', 'break lo', 'break shuru karo'],
      [],
    ) ||
    /^(?:take|start)\s+(?:a\s+)?(?:short\s+|long\s+)?(?:\d+|one|two|three|five|ten|fifteen|twenty|twenty five|thirty)\s*(?:min|mins|minute|minutes)?\s+break$/i.test(
      remainder,
    )
  ) {
    const durMatch = remainder.match(
      /\b(\d+|one|two|three|five|ten|fifteen|twenty|twenty five|thirty|forty five|sixty)\s*(?:min|mins|minute|minutes|hr|hour|hours)?\b/i,
    );
    const mins = durMatch ? parseSpokenMinutes(durMatch[0]) : null;
    return {
      type: 'break_control',
      action: 'start_break',
      ...(mins !== null ? { minutes: mins } : {}),
    };
  }

  // Pause / Hold / Break
  if (
    matchesRelaxedCommand(
      remainder,
      ['pause', 'pause timer', 'pause session', 'pause the session', 'hold', 'break', 'rok do', 'ruko', 'roko', 'rok', 'pause karo'],
      [],
    )
  ) {
    return { type: 'pause' };
  }

  // Resume / Continue / Unpause
  if (matchesRelaxedCommand(remainder, ['resume', 'continue', 'unpause'])) {
    return { type: 'resume' };
  }

  // Save / Finish / Complete / Done / Stop / End (never discards data)
  if (
    matchesRelaxedCommand(
      remainder,
      ['save', 'finish', 'complete', 'done', 'stop', 'end'],
      ['save and reset'],
    )
  ) {
    return { type: 'save' };
  }

  // Total / Daily total / Status (checked BEFORE open_window so "show status"/"show total" never match "show")
  if (
    matchesRelaxedCommand(
      remainder,
      ['total', 'status', 'check status', 'current status', 'show status', 'show total'],
      [
        'daily total',
        'today total',
        "today's total",
        'todays total',
        'how much today',
        'what is my status',
        "what's my status",
        'what is my total',
        "what's today's total",
      ],
    )
  ) {
    return { type: 'total' };
  }

  // Open / show / expand / full / maximize main window
  if (
    matchesRelaxedCommand(
      remainder,
      ['open window', 'open', 'show window', 'show', 'expand', 'full', 'full window', 'maximize', 'open app'],
      [],
    )
  ) {
    return { type: 'open_window' };
  }

  // Start / Begin / Shuru
  if (
    remainder === 'start' ||
    remainder === 'begin' ||
    remainder === 'shuru' ||
    remainder === 'shuru karo' ||
    remainder === 'start karo' ||
    remainder === 'start timer' ||
    remainder === 'begin timer' ||
    remainder === 'start the timer'
  ) {
    return { type: 'start', lectureName: '' };
  }
  for (const startPrefix of ['start ', 'begin ', 'shuru ']) {
    if (remainder.startsWith(startPrefix)) {
      const arg = remainder.slice(startPrefix.length).trim();
      if (
        !arg ||
        arg === 'karo' ||
        arg === 'kar do' ||
        arg === 'timer' ||
        arg === 'the timer' ||
        arg === 'my timer' ||
        arg === 'session'
      ) {
        return { type: 'start', lectureName: '' };
      }
      const { lectureName, subject } = extractSubjectAndLecture(arg, customTags);
      return {
        type: 'start',
        lectureName,
        ...(subject ? { subject } : {}),
      };
    }
  }

  // Add missed time (forgot to start timer)
  const addPrefixes = ['plus ', 'add '];
  for (const prefix of addPrefixes) {
    if (remainder.startsWith(prefix)) {
      const arg = remainder.slice(prefix.length).trim();
      const minutes = parseSpokenMinutes(arg);
      if (minutes !== null) {
        return { type: 'add', minutes };
      }
      return { type: 'ignored', reason: 'unrecognized', raw };
    }
  }

  // Subtract forgotten time
  const subPrefixes = ['minus ', 'subtract ', 'remove ', 'deduct '];
  for (const prefix of subPrefixes) {
    if (remainder.startsWith(prefix)) {
      const arg = remainder.slice(prefix.length).trim();
      const minutes = parseSpokenMinutes(arg);
      if (minutes !== null) {
        return { type: 'subtract', minutes };
      }
      return { type: 'ignored', reason: 'unrecognized', raw };
    }
  }

  return { type: 'ignored', reason: 'unrecognized', raw };
}

/**
 * Parses single OR chained offline voice transcripts (e.g. "Timer discard and quit"
 * -> [{ type: 'wake' }, { type: 'discard' }, { type: 'hide_window' }]).
 */
export function parseVoiceCommands(
  transcript: string,
  wakeWord: string = 'timer',
  customTags?: VoiceCustomTagInput[],
  options?: ParseVoiceOptions,
): VoiceCommand[] {
  const raw = transcript || '';
  const normalized = normalizeText(raw);
  if (!normalized) {
    return [{ type: 'ignored', reason: 'no-wake-word', raw }];
  }

  const hasWake = transcriptContainsWakeWord(normalized, wakeWord);
  const normWake = normalizeText(wakeWord) || 'timer';
  const wakeVariants =
    normWake === 'timer'
      ? ['hey timer', 'ok timer', 'okay timer', "timer's", 'timers', 'timer', 'tymer']
      : [`hey ${normWake}`, `ok ${normWake}`, `okay ${normWake}`, `${normWake}'s`, `${normWake}s`, normWake];

  let remainder: string | null = null;
  for (const w of wakeVariants) {
    if (normalized === w) {
      return [{ type: 'wake' }];
    }
    if (normalized.startsWith(`${w} `)) {
      remainder = normalized.slice(w.length).trim();
      break;
    }
  }

  const effectiveRemainder = remainder ?? (options?.allowWithoutWakeWord ? normalized : '');
  if (effectiveRemainder) {
    const chainMatch = effectiveRemainder.match(
      /^(discard|delete(?:\s+(?:the|this))?\s+session|drop\s+session|cancel\s+session|session\s+(?:delete|hata)\s*(?:kar\s*do|karo|o)?)\s+(?:and|&|then|aur)\s+(quit(?:\s+(?:app|lapwork))?|close(?:\s+(?:app|window))?|exit|hide(?:\s+(?:to\s+tray|window))?|minimize(?:\s+(?:to\s+tray))?|band\s+kar(?:\s*do|o))$/i,
    );
    if (chainMatch) {
      const chain: VoiceCommand[] = [];
      if (hasWake && remainder !== null) {
        chain.push({ type: 'wake' });
      }
      chain.push({ type: 'discard' }, { type: 'hide_window' });
      return chain;
    }
  }

  const single = parseVoiceTranscript(transcript, wakeWord, customTags, options);
  return [single];
}
