import type { StudySession } from '../types/study';
import { formatMs } from '../utils/formatTime';
import { extractDateKey } from '../utils/studyMetrics';

export type FetchLike = (
  input: string,
  init?: RequestInit,
) => Promise<Response>;

export interface SheetSessionRow {
  date: string;
  sessionId: string;
  subject: string;
  lectureName: string;
  startTime: string;
  endTime: string;
  rawMinutes: number;
  subtractedMinutes: number;
  netMinutes: number;
  netFormatted: string;
  note: string;
  deviceId: string;
  updatedAt: string;
}

export interface DaySyncPayload {
  secret: string;
  action: 'sync_day';
  date: string;
  timezone: string;
  dailyGoalMinutes: number;
  totalMinutes: number;
  totalFormatted: string;
  lectureCount: number;
  subjectBreakdown: Record<string, number>;
  lecturesSummary: string;
  updatedAtIst: string;
  sessions: SheetSessionRow[];
}

export interface SheetsSyncResult {
  ok: boolean;
  error?: string;
  timestamp?: string;
}

function formatLocalHHMM(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

function formatIstTimestamp(date: Date = new Date()): string {
  try {
    return new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

function getLocalTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'Asia/Kolkata';
  } catch {
    return 'Asia/Kolkata';
  }
}

export function buildDaySyncPayload(
  date: string,
  sessions: StudySession[],
  dailyGoalMs: number,
  secret: string = '',
  now: Date = new Date(),
): DaySyncPayload {
  const daySessions = sessions
    .filter((s) => {
      if (s.deletedAt) return false;
      const key =
        extractDateKey(s.date) ||
        extractDateKey(s.startedAt) ||
        extractDateKey(s.createdAt);
      return key === date;
    })
    .slice()
    .sort((a, b) =>
      (a.startedAt || a.createdAt || '').localeCompare(
        b.startedAt || b.createdAt || '',
      ),
    );

  let totalMs = 0;
  const subjectMsMap: Record<string, number> = {};
  const summaryParts: string[] = [];

  const serializedSessions: SheetSessionRow[] = daySessions.map((s) => {
    const netMs = Math.max(0, Number(s.totalMs || 0));
    const subMs = Number(s.subtractedMs || 0);
    const rawNum = Number(s.rawMs);
    const rawMs =
      Number.isFinite(rawNum) && (rawNum > 0 || subMs < 0)
        ? Math.max(0, rawNum)
        : Math.max(0, netMs + subMs);
    const subject = s.subject || 'General';
    const lectureName = s.name || 'Untitled Session';
    const netFormatted = formatMs(netMs, true);

    totalMs += netMs;
    subjectMsMap[subject] = (subjectMsMap[subject] || 0) + netMs;
    summaryParts.push(`[${subject}] ${lectureName} (${netFormatted})`);

    return {
      date,
      sessionId: s.id,
      subject,
      lectureName,
      startTime: formatLocalHHMM(s.startedAt || s.createdAt),
      endTime: formatLocalHHMM(s.endedAt || s.updatedAt),
      rawMinutes: Math.round(rawMs / 60_000),
      subtractedMinutes: Math.round(subMs / 60_000),
      netMinutes: Math.round(netMs / 60_000),
      netFormatted,
      note: s.note || '',
      deviceId: s.deviceId || '',
      updatedAt: s.updatedAt || s.createdAt || '',
    };
  });

  const subjectBreakdown: Record<string, number> = {};
  for (const [subj, ms] of Object.entries(subjectMsMap)) {
    subjectBreakdown[subj] = Math.round(ms / 60_000);
  }

  return {
    secret,
    action: 'sync_day',
    date,
    timezone: getLocalTimeZone(),
    dailyGoalMinutes: Math.round(Math.max(0, dailyGoalMs) / 60_000),
    totalMinutes: Math.round(totalMs / 60_000),
    totalFormatted: formatMs(totalMs, true),
    lectureCount: serializedSessions.length,
    subjectBreakdown,
    lecturesSummary: summaryParts.join('; '),
    updatedAtIst: formatIstTimestamp(now),
    sessions: serializedSessions,
  };
}

async function postAppsScriptJson(
  webhookUrl: string,
  body: unknown,
  fetchImpl: FetchLike = (input, init) => fetch(input, init),
  timeoutMs = 15_000,
): Promise<SheetsSyncResult> {
  const url = webhookUrl.trim();
  if (!url) {
    return { ok: false, error: 'Webhook URL is empty' };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'text/plain;charset=utf-8',
      },
      redirect: 'follow',
      body: JSON.stringify(body),
      signal: controller.signal,
    });

    const text = await response.text();
    let parsed: Record<string, unknown> | null = null;
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }

    if (!response.ok) {
      return {
        ok: false,
        error:
          (parsed?.error as string) ||
          `HTTP ${response.status} ${response.statusText}`.trim(),
      };
    }

    if (!parsed || parsed.ok !== true) {
      return {
        ok: false,
        error:
          (parsed?.error as string) ||
          'Unexpected response from Google Apps Script webhook',
      };
    }

    return {
      ok: true,
      timestamp:
        typeof parsed.timestamp === 'string' ? parsed.timestamp : undefined,
    };
  } catch (err: unknown) {
    if (err instanceof Error && err.name === 'AbortError') {
      return { ok: false, error: 'Request timed out after 15s' };
    }
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    clearTimeout(timeoutId);
  }
}

export async function testSheetsWebhook(
  webhookUrl: string,
  secret: string = '',
  fetchImpl?: FetchLike,
): Promise<SheetsSyncResult> {
  return postAppsScriptJson(
    webhookUrl,
    { action: 'ping', secret },
    fetchImpl,
  );
}

export async function pushDayToSheets(
  webhookUrl: string,
  payload: DaySyncPayload,
  fetchImpl?: FetchLike,
): Promise<SheetsSyncResult> {
  return postAppsScriptJson(webhookUrl, payload, fetchImpl);
}
