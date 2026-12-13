import { Capacitor } from '@capacitor/core';
import { v4 as uuidv4 } from 'uuid';
import type {
  ActiveTimerState,
  ChapterItem,
  SessionUpdatePatch,
  StudySession,
} from '../types/study';
import type { PlatformAdapter } from './types';
import { webFallbackAdapter } from './webFallbackAdapter';

const DB_NAME = 'lapwork_db_v1';
const DB_VERSION = 2;

const STORE_SESSIONS = 'sessions';
const STORE_SETTINGS = 'settings';
const STORE_ACTIVE_TIMER = 'active_timer';
const STORE_CHAPTERS = 'chapters';

const DEVICE_ID_KEY = 'device_id';
const DEVICE_ID_LOCAL_KEY = 'lapwork:v3:deviceId';

let dbPromise: Promise<IDBDatabase> | null = null;
let cachedDeviceId: string | null = null;

function hasIndexedDb(): boolean {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null;
  } catch {
    return false;
  }
}

function openDatabase(): Promise<IDBDatabase> {
  if (!hasIndexedDb()) {
    return Promise.reject(new Error('IndexedDB unavailable'));
  }
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);

      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_SESSIONS)) {
          db.createObjectStore(STORE_SESSIONS, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_SETTINGS)) {
          db.createObjectStore(STORE_SETTINGS, { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains(STORE_ACTIVE_TIMER)) {
          db.createObjectStore(STORE_ACTIVE_TIMER, { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains(STORE_CHAPTERS)) {
          db.createObjectStore(STORE_CHAPTERS, { keyPath: 'id' });
        }
      };

      req.onsuccess = () => resolve(req.result);
      req.onerror = () => {
        dbPromise = null;
        reject(req.error || new Error('Failed to open IndexedDB'));
      };
    } catch (err) {
      dbPromise = null;
      reject(err);
    }
  });

  return dbPromise;
}

function requestToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('IndexedDB request failed'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error || new Error('IndexedDB transaction failed'));
    tx.onabort = () => reject(tx.error || new Error('IndexedDB transaction aborted'));
  });
}

async function withStoreFallback<T>(
  op: (db: IDBDatabase) => Promise<T>,
  fallback: () => Promise<T>,
): Promise<T> {
  if (!hasIndexedDb()) {
    return fallback();
  }
  try {
    const db = await openDatabase();
    return await op(db);
  } catch {
    return fallback();
  }
}

function sortSessionsDesc(list: StudySession[]): StudySession[] {
  return list.sort((a, b) => {
    const dateCmp = (b.date || '').localeCompare(a.date || '');
    if (dateCmp !== 0) return dateCmp;
    return (b.createdAt || '').localeCompare(a.createdAt || '');
  });
}

export const indexedDbAdapter: PlatformAdapter = {
  async getSessions(): Promise<StudySession[]> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SESSIONS, 'readonly');
        const all = await requestToPromise(
          tx.objectStore(STORE_SESSIONS).getAll() as IDBRequest<StudySession[]>,
        );
        return sortSessionsDesc((all || []).filter((s) => !s.deletedAt));
      },
      () => webFallbackAdapter.getSessions(),
    );
  },

  async getAllSessionsIncludingDeleted(): Promise<StudySession[]> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SESSIONS, 'readonly');
        const all = await requestToPromise(
          tx.objectStore(STORE_SESSIONS).getAll() as IDBRequest<StudySession[]>,
        );
        return sortSessionsDesc(all || []);
      },
      () => webFallbackAdapter.getAllSessionsIncludingDeleted(),
    );
  },

  async getSessionsByDate(dateKey: string): Promise<StudySession[]> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SESSIONS, 'readonly');
        const all = await requestToPromise(
          tx.objectStore(STORE_SESSIONS).getAll() as IDBRequest<StudySession[]>,
        );
        return (all || [])
          .filter((s) => !s.deletedAt && (s.date || '').startsWith(dateKey))
          .sort((a, b) =>
            (b.createdAt || '').localeCompare(a.createdAt || ''),
          );
      },
      () => webFallbackAdapter.getSessionsByDate(dateKey),
    );
  },

  async saveSession(session: StudySession): Promise<void> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SESSIONS, 'readwrite');
        tx.objectStore(STORE_SESSIONS).put({
          ...session,
          deletedAt: session.deletedAt ?? null,
        });
        await txDone(tx);
      },
      () => webFallbackAdapter.saveSession(session),
    );
  },

  async upsertSession(session: StudySession): Promise<void> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SESSIONS, 'readwrite');
        tx.objectStore(STORE_SESSIONS).put({
          ...session,
          deletedAt: session.deletedAt ?? null,
        });
        await txDone(tx);
      },
      () => webFallbackAdapter.upsertSession(session),
    );
  },

  async updateSession(id: string, patch: SessionUpdatePatch): Promise<void> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SESSIONS, 'readwrite');
        const store = tx.objectStore(STORE_SESSIONS);
        const existing = await requestToPromise(
          store.get(id) as IDBRequest<StudySession | undefined>,
        );
        if (existing) {
          const nowIso = new Date().toISOString();
          store.put({
            ...existing,
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.subject !== undefined ? { subject: patch.subject } : {}),
            ...(patch.chapter !== undefined
              ? { chapter: patch.chapter ?? null }
              : {}),
            ...(patch.note !== undefined ? { note: patch.note } : {}),
            ...(patch.totalMs !== undefined
              ? { totalMs: Math.max(0, Math.round(patch.totalMs)) }
              : {}),
            ...(patch.rawMs !== undefined
              ? { rawMs: Math.max(0, Math.round(patch.rawMs)) }
              : {}),
            ...(patch.subtractedMs !== undefined
              ? { subtractedMs: Math.round(patch.subtractedMs) }
              : {}),
            ...(patch.subtractedSeconds !== undefined
              ? {
                  subtractedSeconds: Math.max(
                    0,
                    Math.round(patch.subtractedSeconds),
                  ),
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
            ...(patch.itemType !== undefined
              ? { itemType: patch.itemType ?? null }
              : {}),
            ...(patch.notesDone !== undefined
              ? { notesDone: patch.notesDone ?? null }
              : {}),
            updatedAt: nowIso,
            syncStatus: 'pending',
          });
        }
        await txDone(tx);
      },
      () => webFallbackAdapter.updateSession(id, patch),
    );
  },

  async softDeleteSession(id: string): Promise<void> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SESSIONS, 'readwrite');
        const store = tx.objectStore(STORE_SESSIONS);
        const existing = await requestToPromise(
          store.get(id) as IDBRequest<StudySession | undefined>,
        );
        if (existing) {
          const nowIso = new Date().toISOString();
          store.put({
            ...existing,
            deletedAt: nowIso,
            updatedAt: nowIso,
            syncStatus: 'pending',
          });
        }
        await txDone(tx);
      },
      () => webFallbackAdapter.softDeleteSession(id),
    );
  },

  async markSessionsSynced(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SESSIONS, 'readwrite');
        const store = tx.objectStore(STORE_SESSIONS);
        for (const id of ids) {
          const existing = await requestToPromise(
            store.get(id) as IDBRequest<StudySession | undefined>,
          );
          if (existing) {
            store.put({ ...existing, syncStatus: 'synced' });
          }
        }
        await txDone(tx);
      },
      () => webFallbackAdapter.markSessionsSynced(ids),
    );
  },

  async getActiveTimerState(): Promise<ActiveTimerState | null> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_ACTIVE_TIMER, 'readonly');
        const row = await requestToPromise(
          tx.objectStore(STORE_ACTIVE_TIMER).get(1) as IDBRequest<
            { id: number; state: ActiveTimerState } | undefined
          >,
        );
        return row?.state ?? null;
      },
      () => webFallbackAdapter.getActiveTimerState(),
    );
  },

  async saveActiveTimerState(state: ActiveTimerState): Promise<void> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_ACTIVE_TIMER, 'readwrite');
        tx.objectStore(STORE_ACTIVE_TIMER).put({ id: 1, state });
        await txDone(tx);
      },
      () => webFallbackAdapter.saveActiveTimerState(state),
    );
  },

  async getSettings(): Promise<Record<string, string>> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SETTINGS, 'readonly');
        const rows = await requestToPromise(
          tx.objectStore(STORE_SETTINGS).getAll() as IDBRequest<
            Array<{ key: string; value: string }>
          >,
        );
        const result: Record<string, string> = {};
        for (const row of rows || []) {
          if (typeof row.key === 'string') {
            result[row.key] = String(row.value ?? '');
          }
        }
        return result;
      },
      () => webFallbackAdapter.getSettings(),
    );
  },

  async setSetting(key: string, value: string): Promise<void> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_SETTINGS, 'readwrite');
        tx.objectStore(STORE_SETTINGS).put({ key, value: String(value ?? '') });
        await txDone(tx);
      },
      () => webFallbackAdapter.setSetting(key, value),
    );
  },

  async getDeviceId(): Promise<string> {
    if (cachedDeviceId) return cachedDeviceId;

    return withStoreFallback(
      async () => {
        const settings = await indexedDbAdapter.getSettings();
        if (settings[DEVICE_ID_KEY]) {
          cachedDeviceId = settings[DEVICE_ID_KEY];
          return cachedDeviceId;
        }

        let storedLocal: string | null = null;
        try {
          storedLocal =
            typeof localStorage !== 'undefined'
              ? localStorage.getItem(DEVICE_ID_LOCAL_KEY)
              : null;
        } catch {
          storedLocal = null;
        }

        const isAndroid =
          typeof Capacitor !== 'undefined' &&
          Capacitor.isNativePlatform() &&
          Capacitor.getPlatform() === 'android';

        const id = storedLocal || `${isAndroid ? 'android' : 'web'}-${uuidv4()}`;
        cachedDeviceId = id;

        try {
          if (typeof localStorage !== 'undefined') {
            localStorage.setItem(DEVICE_ID_LOCAL_KEY, id);
          }
        } catch {
          // ignore
        }

        await indexedDbAdapter.setSetting(DEVICE_ID_KEY, id);
        return id;
      },
      () => webFallbackAdapter.getDeviceId(),
    );
  },

  async getChapters(): Promise<ChapterItem[]> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_CHAPTERS, 'readonly');
        const rows = await requestToPromise(
          tx.objectStore(STORE_CHAPTERS).getAll() as IDBRequest<ChapterItem[]>,
        );
        return (rows || []).slice().sort((a, b) => {
          const sCmp = a.subject.localeCompare(b.subject);
          return sCmp !== 0 ? sCmp : a.sortOrder - b.sortOrder;
        });
      },
      () => webFallbackAdapter.getChapters!(),
    );
  },

  async upsertChapter(chapter: ChapterItem): Promise<void> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_CHAPTERS, 'readwrite');
        const store = tx.objectStore(STORE_CHAPTERS);
        const existing = await requestToPromise(
          store.getAll() as IDBRequest<ChapterItem[]>,
        );
        for (const item of existing || []) {
          if (
            item.id !== chapter.id &&
            item.subject.toLowerCase() === chapter.subject.toLowerCase() &&
            item.name.trim().toLowerCase() === chapter.name.trim().toLowerCase()
          ) {
            store.delete(item.id);
          }
        }
        store.put(chapter);
        await txDone(tx);
      },
      () => webFallbackAdapter.upsertChapter!(chapter),
    );
  },

  async saveChaptersBulk(chapters: ChapterItem[]): Promise<void> {
    if (chapters.length === 0) return;
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_CHAPTERS, 'readwrite');
        const store = tx.objectStore(STORE_CHAPTERS);
        const existing = await requestToPromise(
          store.getAll() as IDBRequest<ChapterItem[]>,
        );
        const seen = new Set(
          (existing || []).map(
            (c) => `${c.subject.toLowerCase()}::${c.name.trim().toLowerCase()}`,
          ),
        );
        for (const c of chapters) {
          const k = `${c.subject.toLowerCase()}::${c.name.trim().toLowerCase()}`;
          if (!seen.has(k)) {
            seen.add(k);
            store.put(c);
          }
        }
        await txDone(tx);
      },
      () => webFallbackAdapter.saveChaptersBulk!(chapters),
    );
  },

  async deleteChapter(id: string): Promise<void> {
    return withStoreFallback(
      async (db) => {
        const tx = db.transaction(STORE_CHAPTERS, 'readwrite');
        tx.objectStore(STORE_CHAPTERS).delete(id);
        await txDone(tx);
      },
      () => webFallbackAdapter.deleteChapter!(id),
    );
  },
};
