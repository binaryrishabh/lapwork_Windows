export type VoiceCommand =
  | { type: 'start'; lectureName: string; subject?: string }
  | { type: 'pause' }
  | { type: 'resume' }
  | { type: 'subtract'; minutes: number }
  | { type: 'save' }
  | { type: 'next'; lectureName: string; subject?: string }
  | { type: 'total' }
  | { type: 'ignored'; reason: 'no-wake-word' | 'unrecognized'; raw: string };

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
};

const SUBJECT_ALIASES: Array<[string, string]> = [
  ['engineering mathematics', 'EM'],
  ['engineering math', 'EM'],
  ['engg mathematics', 'EM'],
  ['engg math', 'EM'],
  ['linear algebra', 'EM'],
  ['discrete mathematics', 'DM'],
  ['discrete math', 'DM'],
  ['general aptitude', 'GA'],
  ['operating systems', 'OS'],
  ['operating system', 'OS'],
  ['computer networks', 'CN'],
  ['computer network', 'CN'],
  ['computer organization', 'COA'],
  ['comp org', 'COA'],
  ['theory of computation', 'TOC'],
  ['compiler design', 'CD'],
  ['digital logic', 'DL'],
  ['data structures', 'DS'],
  ['c programming', 'C'],
  ['c prog', 'C'],
  ['aptitude', 'GA'],
  ['networks', 'CN'],
  ['database', 'DBMS'],
  ['databases', 'DBMS'],
  ['compiler', 'CD'],
  ['algorithms', 'Algo'],
  ['algorithm', 'Algo'],
  ['revision', 'Rev'],
  ['general', 'General'],
  ['dbms', 'DBMS'],
  ['algo', 'Algo'],
  ['coa', 'COA'],
  ['toc', 'TOC'],
  ['em', 'EM'],
  ['dm', 'DM'],
  ['ga', 'GA'],
  ['os', 'OS'],
  ['cn', 'CN'],
  ['cd', 'CD'],
  ['dl', 'DL'],
  ['ds', 'DS'],
  ['rev', 'Rev'],
];

function normalizeText(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/[’']/g, "'")
    .replace(/[.,!?;:"()[\]{}–—-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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

function extractSubjectAndLecture(argText: string): {
  lectureName: string;
  subject?: string;
} {
  let rest = argText.trim();
  if (!rest) return { lectureName: '' };

  let detectedSubject: string | undefined;

  for (const [alias, code] of SUBJECT_ALIASES) {
    if (rest === alias) {
      detectedSubject = code;
      rest = '';
      break;
    }
    if (rest.startsWith(`${alias} `)) {
      detectedSubject = code;
      rest = rest.slice(alias.length).trim();
      break;
    }
  }

  if (!rest) {
    return { lectureName: '', subject: detectedSubject };
  }

  const normalizedLec = normalizeLectureCode(rest);
  return {
    lectureName: normalizedLec,
    ...(detectedSubject ? { subject: detectedSubject } : {}),
  };
}

function normalizeLectureCode(rawRest: string): string {
  const withoutPrefix = rawRest
    .replace(/^(?:lecture|lec)\s+/, '')
    .trim();
  const hadLecPrefix = withoutPrefix !== rawRest;

  if (!withoutPrefix) {
    return '';
  }

  // Direct compact alphanumeric like "7b", "12a", "4"
  const compactMatch = withoutPrefix.match(/^(\d{1,3})\s*([a-h])$/i);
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

export function parseVoiceTranscript(
  transcript: string,
  wakeWord: string = 'timer',
): VoiceCommand {
  const raw = transcript || '';
  const normalized = normalizeText(raw);
  if (!normalized) {
    return { type: 'ignored', reason: 'no-wake-word', raw };
  }

  const normWake = normalizeText(wakeWord) || 'timer';
  const wakeVariants =
    normWake === 'timer' ? ['timer', 'tymer'] : [normWake];

  let remainder: string | null = null;
  for (const w of wakeVariants) {
    if (normalized === w) {
      remainder = '';
      break;
    }
    if (normalized.startsWith(`${w} `)) {
      remainder = normalized.slice(w.length).trim();
      break;
    }
  }

  if (remainder === null) {
    return { type: 'ignored', reason: 'no-wake-word', raw };
  }

  if (!remainder) {
    return { type: 'ignored', reason: 'unrecognized', raw };
  }

  // Exact single/phrase intents
  if (remainder === 'pause' || remainder === 'hold') {
    return { type: 'pause' };
  }

  if (
    remainder === 'resume' ||
    remainder === 'continue' ||
    remainder === 'unpause'
  ) {
    return { type: 'resume' };
  }

  if (
    remainder === 'save and reset' ||
    remainder === 'save' ||
    remainder === 'finish' ||
    remainder === 'done'
  ) {
    return { type: 'save' };
  }

  if (
    remainder === 'total' ||
    remainder === 'daily total' ||
    remainder === 'today total' ||
    remainder === "today's total" ||
    remainder === 'how much today' ||
    remainder === 'status'
  ) {
    return { type: 'total' };
  }

  // Next / Save and Start Next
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
      const { lectureName, subject } = extractSubjectAndLecture(arg);
      return {
        type: 'next',
        lectureName,
        ...(subject ? { subject } : {}),
      };
    }
  }

  // Start
  if (remainder === 'start' || remainder === 'begin') {
    return { type: 'start', lectureName: '' };
  }
  if (remainder.startsWith('start ')) {
    const arg = remainder.slice('start '.length).trim();
    const { lectureName, subject } = extractSubjectAndLecture(arg);
    return {
      type: 'start',
      lectureName,
      ...(subject ? { subject } : {}),
    };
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
