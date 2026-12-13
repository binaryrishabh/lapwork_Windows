import { v4 as uuidv4 } from 'uuid';
import type {
  ActiveTimerState,
  ChapterItem,
  SessionUpdatePatch,
  StudySession,
} from '../types/study';
import type { PlatformAdapter } from './types';

const SESSIONS_KEY = 'lapwork:v3:sessions';
const ACTIVE_TIMER_KEY = 'lapwork:v3:activeTimer';
const SETTINGS_KEY = 'lapwork:v3:settings';
const CHAPTERS_KEY = 'lapwork:v3:chapters';
const DEVICE_ID_KEY = 'lapwork:v3:deviceId';

const memoryStorage = new Map<string, string>();

/**
 * Clears all persisted webFallbackAdapter state (useful between tests).
 */
export function resetWebFallbackStorage(): void {
  memoryStorage.clear();
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(SESSIONS_KEY);
      localStorage.removeItem(ACTIVE_TIMER_KEY);
      localStorage.removeItem(SETTINGS_KEY);
      localStorage.removeItem(CHAPTERS_KEY);
      localStorage.removeItem(DEVICE_ID_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

function readRaw(key: string): string | null {
  try {
    if (typeof localStorage !== 'undefined') {
      return localStorage.getItem(key);
    }
  } catch {
    // fallback to memoryStorage
  }
  return memoryStorage.get(key) ?? null;
}

function writeRaw(key: string, value: string): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(key, value);
      return;
    }
  } catch {
    // fallback to memoryStorage
  }
  memoryStorage.set(key, value);
}

function readJson<T>(key: string, fallback: T): T {
  const raw = readRaw(key);
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJson(key: string, value: unknown): void {
  writeRaw(key, JSON.stringify(value));
}

export const webFallbackAdapter: PlatformAdapter = {
  async getSessions(): Promise<StudySession[]> {
    const all = readJson<StudySession[]>(SESSIONS_KEY, []);
    return all
      .filter((s) => !s.deletedAt)
      .sort((a, b) => {
        const dateCmp = (b.date || '').localeCompare(a.date || '');
        if (dateCmp !== 0) return dateCmp;
        return (b.createdAt || '').localeCompare(a.createdAt || '');
      });
  },

  async getAllSessionsIncludingDeleted(): Promise<StudySession[]> {
    const all = readJson<StudySession[]>(SESSIONS_KEY, []);
    return all.sort((a, b) => {
      const dateCmp = (b.date || '').localeCompare(a.date || '');
      if (dateCmp !== 0) return dateCmp;
      return (b.createdAt || '').localeCompare(a.createdAt || '');
    });
  },

  async getSessionsByDate(dateKey: string): Promise<StudySession[]> {
    const all = readJson<StudySession[]>(SESSIONS_KEY, []);
    return all
      .filter((s) => !s.deletedAt && (s.date || '').startsWith(dateKey))
      .sort((a, b) => (b.createdAt || '').localeCompare(a.createdAt || ''));
  },

  async saveSession(session: StudySession): Promise<void> {
    const all = readJson<StudySession[]>(SESSIONS_KEY, []);
    const idx = all.findIndex((s) => s.id === session.id);
    if (idx >= 0) {
      all[idx] = session;
    } else {
      all.push(session);
    }
    writeJson(SESSIONS_KEY, all);
  },

  async upsertSession(session: StudySession): Promise<void> {
    const all = readJson<StudySession[]>(SESSIONS_KEY, []);
    const idx = all.findIndex((s) => s.id === session.id);
    if (idx >= 0) {
      all[idx] = session;
    } else {
      all.push(session);
    }
    writeJson(SESSIONS_KEY, all);
  },

  async updateSession(id: string, patch: SessionUpdatePatch): Promise<void> {
    const all = readJson<StudySession[]>(SESSIONS_KEY, []);
    const idx = all.findIndex((s) => s.id === id);
    if (idx < 0) return;

    const existing = all[idx];
    const nowIso = new Date().toISOString();
    all[idx] = {
      ...existing,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
      ...(patch.chapter !== undefined ? { chapter: patch.chapter ?? null } : {}),
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.totalMs !== undefined ? { totalMs: Math.max(0, Math.round(patch.totalMs)) } : {}),
      ...(patch.rawMs !== undefined ? { rawMs: Math.max(0, Math.round(patch.rawMs)) } : {}),
      ...(patch.subtractedMs !== undefined
        ? { subtractedMs: Math.round(patch.subtractedMs) }
        : {}),
      ...(patch.subtractedSeconds !== undefined
        ? {
            subtractedSeconds: Math.max(0, Math.round(patch.subtractedSeconds)),
          }
        : {}),
      ...(patch.videoDurationSeconds !== undefined
        ? {
            videoDurationSeconds:
              patch.videoDurationSeconds !== null &&
              Number.isFinite(patch.videoDurationSeconds) &&
              patch.videoDurationSeconds > 0
                ? Math.min(86400, Math.round(patch.videoDurationSeconds))
                : null,
          }
        : {}),
      ...(patch.itemType !== undefined ? { itemType: patch.itemType ?? null } : {}),
      ...(patch.notesDone !== undefined ? { notesDone: patch.notesDone ?? null } : {}),
      updatedAt: nowIso,
      syncStatus: 'pending',
    };
    writeJson(SESSIONS_KEY, all);
  },

  async softDeleteSession(id: string): Promise<void> {
    const all = readJson<StudySession[]>(SESSIONS_KEY, []);
    const idx = all.findIndex((s) => s.id === id);
    if (idx < 0) return;

    const nowIso = new Date().toISOString();
    all[idx] = {
      ...all[idx],
      deletedAt: nowIso,
      updatedAt: nowIso,
      syncStatus: 'pending',
    };
    writeJson(SESSIONS_KEY, all);
  },

  async markSessionsSynced(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const idSet = new Set(ids);
    const all = readJson<StudySession[]>(SESSIONS_KEY, []);
    const updated = all.map((s) =>
      idSet.has(s.id) ? { ...s, syncStatus: 'synced' as const } : s,
    );
    writeJson(SESSIONS_KEY, updated);
  },

  async getActiveTimerState(): Promise<ActiveTimerState | null> {
    return readJson<ActiveTimerState | null>(ACTIVE_TIMER_KEY, null);
  },

  async saveActiveTimerState(state: ActiveTimerState): Promise<void> {
    writeJson(ACTIVE_TIMER_KEY, state);
  },

  async getSettings(): Promise<Record<string, string>> {
    return readJson<Record<string, string>>(SETTINGS_KEY, {});
  },

  async setSetting(key: string, value: string): Promise<void> {
    const current = readJson<Record<string, string>>(SETTINGS_KEY, {});
    current[key] = value;
    writeJson(SETTINGS_KEY, current);
  },

  async getDeviceId(): Promise<string> {
    let id = readRaw(DEVICE_ID_KEY);
    if (!id) {
      id = `web-${uuidv4()}`;
      writeRaw(DEVICE_ID_KEY, id);
    }
    return id;
  },

  async getChapters(): Promise<ChapterItem[]> {
    return readJson<ChapterItem[]>(CHAPTERS_KEY, []);
  },

  async upsertChapter(chapter: ChapterItem): Promise<void> {
    const all = readJson<ChapterItem[]>(CHAPTERS_KEY, []);
    const filtered = all.filter(
      (c) =>
        c.id !== chapter.id &&
        !(
          c.subject.toLowerCase() === chapter.subject.toLowerCase() &&
          c.name.trim().toLowerCase() === chapter.name.trim().toLowerCase()
        ),
    );
    filtered.push(chapter);
    writeJson(CHAPTERS_KEY, filtered);
  },

  async saveChaptersBulk(chapters: ChapterItem[]): Promise<void> {
    if (chapters.length === 0) return;
    const all = readJson<ChapterItem[]>(CHAPTERS_KEY, []);
    const seen = new Set(
      all.map(
        (c) => `${c.subject.toLowerCase()}::${c.name.trim().toLowerCase()}`,
      ),
    );
    for (const c of chapters) {
      const k = `${c.subject.toLowerCase()}::${c.name.trim().toLowerCase()}`;
      if (!seen.has(k)) {
        seen.add(k);
        all.push(c);
      }
    }
    writeJson(CHAPTERS_KEY, all);
  },

  async deleteChapter(id: string): Promise<void> {
    const all = readJson<ChapterItem[]>(CHAPTERS_KEY, []);
    writeJson(
      CHAPTERS_KEY,
      all.filter((c) => c.id !== id),
    );
  },
};
