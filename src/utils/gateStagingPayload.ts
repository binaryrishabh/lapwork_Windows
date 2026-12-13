import type { SessionItemType, StudySession } from '../types/study';

const IST_OFFSET_MS = 330 * 60 * 1000; // Asia/Kolkata UTC+05:30 (fixed, no DST)

const MASTER_SUBJECT_MAP: Record<string, string> = {
  em: 'Engineering Mathematics',
  dm: 'Discrete Mathematics',
  ga: 'General Aptitude',
  c: 'C Programming',
  dl: 'Digital Logic',
  ds: 'Data Structures',
  algo: 'Algorithms',
  toc: 'Theory of Computation',
  coa: 'Computer Organization & Architecture',
  cd: 'Compiler Design',
  os: 'Operating System',
  dbms: 'Database Management Systems (DBMS)',
  cn: 'Computer Networks',
};

const VALID_ITEM_TYPES = new Set<SessionItemType>([
  'Lecture',
  'Annotated Notes',
  'PYQ',
  'HW',
  'Revision',
]);

export type StagingSessionLike = Partial<StudySession> & {
  id?: string;
  name?: string;
  title?: string;
  subject?: string;
  chapter?: string | null;
  started_at?: string;
  ended_at?: string;
  created_at?: string;
  updated_at?: string;
  deleted_at?: string | null;
  total_ms?: number;
  subtracted_seconds?: number;
  video_duration_seconds?: number | null;
  item_type?: string | null;
  notes_done?: boolean | number | null;
};

export interface GateStagingSessionRow {
  date: string;
  subject: string;
  module: string;
  itemNo: string;
  itemTitle: string;
  itemType: SessionItemType;
  status: 'Done' | 'In Progress';
  videoDurationMin: number | '';
  actualStudyMin: number;
  subtractedMin: number;
  startTimeIst: string;
  endTimeIst: string;
  notesDone: 'Yes' | 'No';
  syncedToMaster: false;
}

export interface GateStagingDailySummary {
  date: string;
  totalNetHours: number;
  totalRawVideoHours: number;
  studyToVideoRatio: number | '';
  lecturesCompleted: number;
  firstStartIst: string;
  lastStopIst: string;
  totalSubtractedMin: number;
  lockedAtIst: string;
  syncedToMaster: false;
  notes: string;
}

export interface GateStagingPayload {
  action: 'push_staging_day';
  secret: string;
  date: string;
  targetDateIst: string;
  sessions: GateStagingSessionRow[];
  dailySummary: GateStagingDailySummary;
}

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Number(value.toFixed(2));
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function parseTimestampMs(ts: number | string | Date | null | undefined): number | null {
  if (ts === null || ts === undefined || ts === '') return null;
  if (typeof ts === 'number') {
    return Number.isFinite(ts) ? ts : null;
  }
  if (ts instanceof Date) {
    const t = ts.getTime();
    return Number.isFinite(t) ? t : null;
  }
  if (typeof ts === 'string') {
    const trimmed = ts.trim();
    if (!trimmed) return null;
    const parsed = Date.parse(trimmed);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function toIstParts(epochMs: number): {
  year: number;
  month: number;
  day: number;
  hours: number;
  minutes: number;
  seconds: number;
} {
  const shifted = new Date(epochMs + IST_OFFSET_MS);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hours: shifted.getUTCHours(),
    minutes: shifted.getUTCMinutes(),
    seconds: shifted.getUTCSeconds(),
  };
}

export function formatDateIST(ts: number | string | Date = Date.now()): string {
  const epochMs = parseTimestampMs(ts);
  if (epochMs === null) return '';
  const p = toIstParts(epochMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)}`;
}

export function formatTimeHHMMIST(ts: number | string | Date = Date.now()): string {
  const epochMs = parseTimestampMs(ts);
  if (epochMs === null) return '';
  const p = toIstParts(epochMs);
  return `${pad2(p.hours)}:${pad2(p.minutes)}`;
}

export function formatLockedTimestampIST(ts: number | string | Date = Date.now()): string {
  const epochMs = parseTimestampMs(ts) ?? Date.now();
  const p = toIstParts(epochMs);
  return `${p.year}-${pad2(p.month)}-${pad2(p.day)} ${pad2(p.hours)}:${pad2(p.minutes)}:${pad2(p.seconds)} IST`;
}

export function addDaysToDateKeyIST(dateKeyIst: string, deltaDays: number): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKeyIst.trim());
  if (!m) return dateKeyIst;
  const utcMs = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays);
  const d = new Date(utcMs);
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())}`;
}

export function mapSubjectToMasterTrackerName(rawSubject?: string | null): string {
  if (typeof rawSubject !== 'string') return '';
  const trimmed = rawSubject.trim();
  if (!trimmed) return '';
  const mapped = MASTER_SUBJECT_MAP[trimmed.toLowerCase()];
  return mapped ?? trimmed;
}

export function normalizeSessionItemType(raw: unknown): SessionItemType | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return VALID_ITEM_TYPES.has(trimmed as SessionItemType)
    ? (trimmed as SessionItemType)
    : null;
}

export function inferItemType(session: StagingSessionLike): SessionItemType {
  const explicit = normalizeSessionItemType(
    session.itemType ?? session.item_type,
  );
  if (explicit) return explicit;

  const title = (session.name ?? session.title ?? '').trim();
  const note = (session.note ?? '').trim();
  const combined = `${title} ${note}`.trim();

  if (/\b(?:annotated|notes?)\b/i.test(combined)) {
    return 'Annotated Notes';
  }
  if (/\b(?:pyqs?|previous\s*year)\b/i.test(combined)) {
    return 'PYQ';
  }
  if (/\b(?:hw|homework|dpp|quiz|practice)\b/i.test(combined)) {
    return 'HW';
  }
  if (/\b(?:revision|revise)\b/i.test(combined)) {
    return 'Revision';
  }
  return 'Lecture';
}

export function inferStatus(session: StagingSessionLike): 'Done' | 'In Progress' {
  const title = (session.name ?? session.title ?? '').trim();
  const note = (session.note ?? '').trim();
  const combined = `${title} ${note}`;
  if (/\b(?:in\s*progress|partial|incomplete)\b/i.test(combined)) {
    return 'In Progress';
  }
  return 'Done';
}

export function inferNotesDone(
  session: StagingSessionLike,
  itemType: SessionItemType,
): 'Yes' | 'No' {
  const explicit = session.notesDone ?? session.notes_done;
  if (explicit === true || explicit === 1) return 'Yes';
  if (explicit === false || explicit === 0) return 'No';
  return itemType === 'Annotated Notes' ? 'Yes' : 'No';
}

export function extractItemNo(title?: string | null): string {
  if (typeof title !== 'string') return '';
  const trimmed = title.trim();
  if (!trimmed) return '';
  const match = /^(?:#\s*(\d+)|item\s*#?\s*(\d+))\b/i.exec(trimmed);
  if (!match) return '';
  return match[1] || match[2] || '';
}

export function getSavedSessionEndEpochMs(session: StagingSessionLike): number | null {
  return parseTimestampMs(
    session.endedAt ??
      session.ended_at ??
      session.updatedAt ??
      session.updated_at ??
      session.createdAt ??
      session.created_at,
  );
}

export function getSavedSessionDateIST(session: StagingSessionLike): string {
  const endEpoch = getSavedSessionEndEpochMs(session);
  if (endEpoch !== null) {
    return formatDateIST(endEpoch);
  }
  return typeof session.date === 'string' ? session.date.trim() : '';
}

export interface BuildGateStagingPayloadInput {
  targetDateIst: string;
  sessions: ReadonlyArray<StagingSessionLike>;
  activeSessionRunning?: boolean;
  lockedAtMs?: number;
  secret?: string;
  triggerLabel?: string;
}

export function buildGateStagingPayload(
  input: BuildGateStagingPayloadInput,
): GateStagingPayload {
  const targetDateIst = input.targetDateIst.trim();
  const lockedAtMs = input.lockedAtMs ?? Date.now();
  const activeSessionRunning = Boolean(input.activeSessionRunning);
  const triggerLabel = (input.triggerLabel || '').trim() || '23:55 IST';

  interface MatchedEntry {
    session: StagingSessionLike;
    startEpochMs: number;
    endEpochMs: number;
    netMs: number;
    subtractedSeconds: number;
    videoDurationSeconds: number;
  }

  const matched: MatchedEntry[] = [];

  for (const s of input.sessions) {
    if (!s || s.deletedAt || s.deleted_at) continue;
    const endEpochMs = getSavedSessionEndEpochMs(s);
    if (endEpochMs === null) continue;
    if (formatDateIST(endEpochMs) !== targetDateIst) continue;

    const netMs = Math.max(0, Math.round(Number(s.totalMs ?? s.total_ms ?? 0) || 0));
    const parsedStart = parseTimestampMs(s.startedAt ?? s.started_at);
    const startEpochMs =
      parsedStart !== null && parsedStart <= endEpochMs
        ? parsedStart
        : Math.max(0, endEpochMs - netMs);

    const subtractedSeconds = Math.max(
      0,
      Math.round(Number(s.subtractedSeconds ?? s.subtracted_seconds ?? 0) || 0),
    );
    const rawVid = Number(s.videoDurationSeconds ?? s.video_duration_seconds ?? 0);
    const videoDurationSeconds =
      Number.isFinite(rawVid) && rawVid > 0 ? Math.min(86400, Math.round(rawVid)) : 0;

    matched.push({
      session: s,
      startEpochMs,
      endEpochMs,
      netMs,
      subtractedSeconds,
      videoDurationSeconds,
    });
  }

  matched.sort((a, b) => {
    if (a.startEpochMs !== b.startEpochMs) return a.startEpochMs - b.startEpochMs;
    if (a.endEpochMs !== b.endEpochMs) return a.endEpochMs - b.endEpochMs;
    return String(a.session.id || '').localeCompare(String(b.session.id || ''));
  });

  let totalNetSeconds = 0;
  let totalVideoSeconds = 0;
  let totalSubtractedSeconds = 0;
  let lecturesCompleted = 0;
  let minStartEpoch: number | null = null;
  let maxEndEpoch: number | null = null;

  const sessionRows: GateStagingSessionRow[] = matched.map((entry) => {
    const s = entry.session;
    const mappedSubject =
      mapSubjectToMasterTrackerName(s.subject) || 'General';
    const moduleName = typeof s.chapter === 'string' ? s.chapter.trim() : '';
    const rawTitle = (s.name ?? s.title ?? '').trim();
    const itemNo = extractItemNo(rawTitle);
    const itemTitle = rawTitle || moduleName || mappedSubject;
    const itemType = inferItemType(s);
    const status = inferStatus(s);
    const notesDone = inferNotesDone(s, itemType);

    totalNetSeconds += entry.netMs / 1000;
    totalVideoSeconds += entry.videoDurationSeconds;
    totalSubtractedSeconds += entry.subtractedSeconds;
    if (itemType === 'Lecture' && status === 'Done') {
      lecturesCompleted += 1;
    }
    if (minStartEpoch === null || entry.startEpochMs < minStartEpoch) {
      minStartEpoch = entry.startEpochMs;
    }
    if (maxEndEpoch === null || entry.endEpochMs > maxEndEpoch) {
      maxEndEpoch = entry.endEpochMs;
    }

    return {
      date: targetDateIst,
      subject: mappedSubject,
      module: moduleName,
      itemNo,
      itemTitle,
      itemType,
      status,
      videoDurationMin:
        entry.videoDurationSeconds > 0
          ? round2(entry.videoDurationSeconds / 60)
          : '',
      actualStudyMin: round2(entry.netMs / 60_000),
      subtractedMin: round2(entry.subtractedSeconds / 60),
      startTimeIst: formatTimeHHMMIST(entry.startEpochMs),
      endTimeIst: formatTimeHHMMIST(entry.endEpochMs),
      notesDone,
      syncedToMaster: false,
    };
  });

  const studyToVideoRatio: number | '' =
    totalVideoSeconds > 0 ? round2(totalNetSeconds / totalVideoSeconds) : '';

  const count = sessionRows.length;
  const activeSuffix = activeSessionRunning
    ? '; 1 active session left running'
    : '';
  const summaryNotes = `Auto-pushed ${count} saved session${count === 1 ? '' : 's'} at ${triggerLabel}${activeSuffix}`;

  const dailySummary: GateStagingDailySummary = {
    date: targetDateIst,
    totalNetHours: round2(totalNetSeconds / 3600),
    totalRawVideoHours: round2(totalVideoSeconds / 3600),
    studyToVideoRatio,
    lecturesCompleted,
    firstStartIst: minStartEpoch !== null ? formatTimeHHMMIST(minStartEpoch) : '',
    lastStopIst: maxEndEpoch !== null ? formatTimeHHMMIST(maxEndEpoch) : '',
    totalSubtractedMin: round2(totalSubtractedSeconds / 60),
    lockedAtIst: formatLockedTimestampIST(lockedAtMs),
    syncedToMaster: false,
    notes: summaryNotes,
  };

  return {
    action: 'push_staging_day',
    secret: input.secret ?? '',
    date: targetDateIst,
    targetDateIst,
    sessions: sessionRows,
    dailySummary,
  };
}
