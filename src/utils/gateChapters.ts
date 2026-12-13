import { GATE_SUBJECTS, type ChapterItem } from '../types/study';

export const CHAPTERS_SEEDED_SETTING_KEY = 'chapters_seeded_v1';

/**
 * Exact GATE CS & IT default chapter catalog keyed by Lapwork's canonical
 * subject tag code (matching GATE_SUBJECTS).
 */
export const GATE_DEFAULT_CHAPTERS: Readonly<Record<string, readonly string[]>> = {
  EM: [
    'Linear Algebra',
    'Calculus',
    'Probability & Statistics',
  ],
  DM: [
    'Propositional & First-Order Logic',
    'Set Theory & Relations',
    'Functions & Lattices',
    'Combinatorics',
    'Graph Theory',
  ],
  GA: [
    'Quantitative Aptitude',
    'Analytical & Spatial Aptitude',
    'Verbal Aptitude',
  ],
  C: [
    'Basics & Control Flow',
    'Functions & Recursion',
    'Pointers & Arrays',
    'Strings',
    'Structures & File I/O',
  ],
  DS: [
    'Arrays & Linked Lists',
    'Stacks & Queues',
    'Trees & BST',
    'Heaps & Priority Queues',
    'Hashing',
    'Graphs',
  ],
  Algo: [
    'Asymptotic Analysis & Recurrences',
    'Searching & Sorting',
    'Divide & Conquer',
    'Greedy Algorithms',
    'Dynamic Programming',
    'Graph Algorithms',
  ],
  DL: [
    'Boolean Algebra & K-Maps',
    'Combinational Circuits',
    'Sequential Circuits',
    'Number Representations & Computer Arithmetic',
  ],
  COA: [
    'Machine Instructions & Addressing',
    'ALU & Data-Path',
    'Instruction Pipelining',
    'Memory Hierarchy & Cache',
    'I/O Interface & DMA',
  ],
  TOC: [
    'Finite Automata & Regular Languages',
    'Context-Free Grammars & PDA',
    'Turing Machines',
    'Undecidability & Closure Properties',
  ],
  CD: [
    'Lexical Analysis',
    'Parsing (LL / LR)',
    'Syntax-Directed Translation',
    'Intermediate Code Generation',
    'Runtime Environments & Optimization',
  ],
  OS: [
    'Processes & Threads',
    'CPU Scheduling',
    'Process Synchronization',
    'Deadlocks',
    'Memory Management & Virtual Memory',
    'File Systems & Disk Scheduling',
  ],
  DBMS: [
    'ER Model & Relational Model',
    'Relational Algebra & Calculus',
    'SQL',
    'Normalization & Functional Dependencies',
    'Transactions & Concurrency Control',
    'File Organization & Indexing (B/B+ Trees)',
  ],
  CN: [
    'OSI / TCP-IP & Framing',
    'Data Link Layer & Switching',
    'IPv4/IPv6 Addressing & Routing',
    'Transport Layer (TCP/UDP)',
    'Application Layer Protocols',
  ],
};

const CANONICAL_GATE_BY_LOWER = new Map<string, string>(
  Object.keys(GATE_DEFAULT_CHAPTERS).map((code) => [code.toLowerCase(), code]),
);

const SUBJECT_ALIAS_TO_CODE: Record<string, string> = {
  'engineering mathematics': 'EM',
  'engg math': 'EM',
  'engg. math': 'EM',
  'discrete mathematics': 'DM',
  'discrete math': 'DM',
  'general aptitude': 'GA',
  aptitude: 'GA',
  'c programming': 'C',
  'c prog': 'C',
  'data structures': 'DS',
  algorithms: 'Algo',
  algorithm: 'Algo',
  'digital logic': 'DL',
  'computer organization': 'COA',
  'computer organization & architecture': 'COA',
  'computer organization and architecture': 'COA',
  'comp. org.': 'COA',
  'theory of computation': 'TOC',
  'theory of comp.': 'TOC',
  'compiler design': 'CD',
  'operating systems': 'OS',
  'operating system': 'OS',
  databases: 'DBMS',
  database: 'DBMS',
  'database management': 'DBMS',
  'computer networks': 'CN',
  networks: 'CN',
};

export function normalizeChapterSubjectCode(subject: string): string {
  const trimmed = (subject || '').trim();
  if (!trimmed) return 'General';
  const lower = trimmed.toLowerCase();
  const direct = CANONICAL_GATE_BY_LOWER.get(lower);
  if (direct) return direct;
  const alias = SUBJECT_ALIAS_TO_CODE[lower];
  if (alias) return alias;
  const gateTag = GATE_SUBJECTS.find(
    (g) => g.code.toLowerCase() === lower || g.label.toLowerCase() === lower,
  );
  if (gateTag) return gateTag.code;
  return trimmed;
}

const UPPERCASE_CHAPTER_ACRONYMS = new Map<string, string>([
  ['cpu', 'CPU'],
  ['alu', 'ALU'],
  ['dma', 'DMA'],
  ['pda', 'PDA'],
  ['bst', 'BST'],
  ['sql', 'SQL'],
  ['er', 'ER'],
  ['ll', 'LL'],
  ['lr', 'LR'],
  ['osi', 'OSI'],
  ['tcp', 'TCP'],
  ['udp', 'UDP'],
  ['tcp/ip', 'TCP-IP'],
  ['tcp-ip', 'TCP-IP'],
  ['tcp/udp', 'TCP/UDP'],
  ['ipv4', 'IPv4'],
  ['ipv6', 'IPv6'],
  ['ipv4/ipv6', 'IPv4/IPv6'],
  ['i/o', 'I/O'],
  ['k-maps', 'K-Maps'],
  ['b/b+', 'B/B+'],
  ['dp', 'DP'],
  ['cfg', 'CFG'],
  ['fsm', 'FSM'],
  ['dfa', 'DFA'],
  ['nfa', 'NFA'],
  ['dbms', 'DBMS'],
  ['os', 'OS'],
  ['cn', 'CN'],
  ['io', 'I/O'],
]);

const MINOR_TITLE_WORDS = new Set(['and', 'or', 'of', 'the', 'in', 'to', 'for']);

export function toCleanChapterTitle(rawName: string): string {
  const collapsed = (rawName || '').trim().replace(/\s+/g, ' ');
  if (!collapsed) return '';

  const words = collapsed.split(' ');
  return words
    .map((word, index) => {
      const lower = word.toLowerCase();
      const acronym = UPPERCASE_CHAPTER_ACRONYMS.get(lower);
      if (acronym) return acronym;
      if (word === '&' || word === '/') return word;
      if (index > 0 && MINOR_TITLE_WORDS.has(lower)) return lower;
      if (/^[A-Z0-9+/&-]{2,}$/.test(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

export function buildDeterministicChapterId(subject: string, name: string): string {
  const normSub = normalizeChapterSubjectCode(subject)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-');
  const normName = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return `ch-${normSub}-${normName || 'item'}`;
}

/**
 * Idempotently seeds GATE CS & IT default chapters once per installation.
 * Respects `alreadySeededFlag` so manually deleted defaults never resurrect.
 */
export function buildInitialSeededChapters(
  existingChapters: ReadonlyArray<ChapterItem>,
  alreadySeededFlag: boolean,
  nowIso: string = new Date().toISOString(),
): { chapters: ChapterItem[]; seededEntries: ChapterItem[]; didSeed: boolean } {
  const copy = existingChapters.slice();
  if (alreadySeededFlag) {
    return { chapters: copy, seededEntries: [], didSeed: false };
  }

  const subjectsWithExistingChapters = new Set(
    copy.map((c) => normalizeChapterSubjectCode(c.subject).toLowerCase()),
  );
  const existingKeys = new Set(
    copy.map(
      (c) =>
        `${normalizeChapterSubjectCode(c.subject).toLowerCase()}::${c.name.trim().toLowerCase()}`,
    ),
  );

  const seededEntries: ChapterItem[] = [];
  for (const [subjectCode, defaultNames] of Object.entries(GATE_DEFAULT_CHAPTERS)) {
    const subKey = subjectCode.toLowerCase();
    // Only seed a GATE subject when it has zero chapters in storage
    if (subjectsWithExistingChapters.has(subKey)) continue;

    defaultNames.forEach((chapterName, idx) => {
      const dedupeKey = `${subKey}::${chapterName.toLowerCase()}`;
      if (existingKeys.has(dedupeKey)) return;
      existingKeys.add(dedupeKey);

      const item: ChapterItem = {
        id: buildDeterministicChapterId(subjectCode, chapterName),
        subject: subjectCode,
        name: chapterName,
        isDone: false,
        sortOrder: idx + 1,
        createdAt: nowIso,
        updatedAt: nowIso,
      };
      copy.push(item);
      seededEntries.push(item);
    });
  }

  return {
    chapters: copy,
    seededEntries,
    didSeed: seededEntries.length > 0,
  };
}

export function getChaptersForSubject(
  chapters: ReadonlyArray<ChapterItem>,
  subject: string,
): ChapterItem[] {
  const canonical = normalizeChapterSubjectCode(subject).toLowerCase();
  return chapters
    .filter((c) => normalizeChapterSubjectCode(c.subject).toLowerCase() === canonical)
    .slice()
    .sort((a, b) => {
      if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
      return (a.createdAt || '').localeCompare(b.createdAt || '');
    });
}

function normalizeChapterMatchText(input: string): string {
  return (input || '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const MATCH_STOP_WORDS = new Set([
  'and',
  'or',
  'the',
  'of',
  'in',
  'to',
  'for',
  'chapter',
  'topic',
]);

function extractMatchTokens(input: string): string[] {
  return normalizeChapterMatchText(input)
    .split(' ')
    .filter((t) => t.length > 0 && !MATCH_STOP_WORDS.has(t));
}

/**
 * Matches a spoken or typed chapter query against chapters in `subject`
 * using exact -> normalized -> high-confidence token/substring matching.
 */
export function matchChapterInSubject(
  chapters: ReadonlyArray<ChapterItem>,
  subject: string,
  rawQuery: string,
): ChapterItem | null {
  const queryTrimmed = (rawQuery || '').trim();
  if (!queryTrimmed) return null;

  const subjectChapters = getChaptersForSubject(chapters, subject);
  if (subjectChapters.length === 0) return null;

  const lowerQuery = queryTrimmed.toLowerCase();
  const exact = subjectChapters.find(
    (c) => c.name.trim().toLowerCase() === lowerQuery,
  );
  if (exact) return exact;

  const normQuery = normalizeChapterMatchText(queryTrimmed);
  if (!normQuery) return null;

  const normExact = subjectChapters.find(
    (c) => normalizeChapterMatchText(c.name) === normQuery,
  );
  if (normExact) return normExact;

  const queryTokens = extractMatchTokens(queryTrimmed);
  if (queryTokens.length === 0) return null;

  let best: { item: ChapterItem; score: number } | null = null;
  for (const item of subjectChapters) {
    const itemNorm = normalizeChapterMatchText(item.name);
    const itemTokens = extractMatchTokens(item.name);
    if (itemTokens.length === 0) continue;

    let score = 0;
    if (itemNorm.startsWith(normQuery)) {
      score += 80;
    } else if (itemNorm.includes(normQuery)) {
      score += 65;
    } else if (normQuery.includes(itemNorm) && itemNorm.length >= 4) {
      score += 60;
    }

    let sharedCount = 0;
    for (const qt of queryTokens) {
      if (
        itemTokens.some(
          (it) =>
            it === qt ||
            (qt.length >= 4 && it.startsWith(qt)) ||
            (it.length >= 4 && qt.startsWith(it)),
        )
      ) {
        sharedCount += 1;
      }
    }

    if (sharedCount === queryTokens.length) {
      score += 50 + Math.round((sharedCount / itemTokens.length) * 30);
    } else if (
      queryTokens.length >= 2 &&
      sharedCount >= Math.ceil(queryTokens.length * 0.65)
    ) {
      score += 30 + Math.round((sharedCount / Math.max(queryTokens.length, itemTokens.length)) * 25);
    }

    if (score >= 50 && (!best || score > best.score)) {
      best = { item, score };
    }
  }

  return best?.item ?? null;
}

export function matchChapterAcrossCatalog(
  chapters: ReadonlyArray<ChapterItem>,
  preferredSubject: string | null | undefined,
  rawQuery: string,
): ChapterItem | null {
  const queryTrimmed = (rawQuery || '').trim();
  if (!queryTrimmed) return null;

  if (preferredSubject) {
    const inPreferred = matchChapterInSubject(
      chapters,
      preferredSubject,
      queryTrimmed,
    );
    if (inPreferred) return inPreferred;
  }

  const subjects = Array.from(new Set(chapters.map((c) => c.subject)));
  for (const sub of subjects) {
    const match = matchChapterInSubject(chapters, sub, queryTrimmed);
    if (match) return match;
  }

  return null;
}
