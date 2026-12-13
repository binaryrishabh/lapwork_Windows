import {
  deleteApp,
  getApps,
  initializeApp,
  type FirebaseApp,
} from 'firebase/app';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  getFirestore,
  initializeFirestore,
  onSnapshot,
  persistentLocalCache,
  query,
  setDoc,
  where,
  type Firestore,
  type Unsubscribe,
} from 'firebase/firestore';
import { getLocalDateKey, type ActiveTimerState, type StudySession } from '../types/study';
import { shiftLocalDateKey } from '../utils/studyMetrics';
import type { FirebaseWebConfig } from './syncConflict';

export type FirebaseClientStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'error';

export interface FirebaseSyncCallbacks {
  onRemoteTimer: (timer: ActiveTimerState) => void | Promise<void>;
  onRemoteSessions: (sessions: StudySession[]) => void | Promise<void>;
  onStatusChange: (status: FirebaseClientStatus, error?: string) => void;
}

const SYNC_APP_NAME = 'lapwork-sync';
const TEST_APP_NAME = 'lapwork-sync-test';

function normalizeVideoSecField(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return Math.min(86400, Math.round(n));
}

function normalizeChapterField(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

const VALID_ITEM_TYPES = new Set([
  'Lecture',
  'Annotated Notes',
  'PYQ',
  'HW',
  'Revision',
]);

function normalizeItemTypeField(
  raw: unknown,
): StudySession['itemType'] {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return VALID_ITEM_TYPES.has(trimmed)
    ? (trimmed as StudySession['itemType'])
    : null;
}

function normalizeNotesDoneField(raw: unknown): boolean | null {
  if (raw === true || raw === 1 || raw === '1') return true;
  if (raw === false || raw === 0 || raw === '0') return false;
  return null;
}

function serializeTimerForFirestore(timer: ActiveTimerState): Record<string, unknown> {
  return {
    status: timer.status,
    sessionId: timer.sessionId ?? null,
    lectureName: timer.lectureName ?? '',
    subject: timer.subject || 'General',
    chapter: normalizeChapterField(timer.chapter),
    note: timer.note ?? '',
    videoDurationSeconds: normalizeVideoSecField(timer.videoDurationSeconds),
    startedAtEpochMs: timer.startedAtEpochMs ?? null,
    sessionStartedAtIso: timer.sessionStartedAtIso ?? null,
    accumulatedMs: Math.round(timer.accumulatedMs || 0),
    subtractedMs: Math.round(timer.subtractedMs || 0),
    subtractedSeconds: Math.max(0, Math.round(timer.subtractedSeconds || 0)),
    itemType: normalizeItemTypeField(timer.itemType),
    notesDone: normalizeNotesDoneField(timer.notesDone),
    version: Number(timer.version || 0),
    updatedAtEpochMs: Number(timer.updatedAtEpochMs || Date.now()),
    updatedByDeviceId: timer.updatedByDeviceId || '',
  };
}

function serializeSessionForFirestore(session: StudySession): Record<string, unknown> {
  return {
    id: session.id,
    name: session.name || 'Untitled Session',
    subject: session.subject || 'General',
    chapter: normalizeChapterField(session.chapter),
    date: session.date,
    startedAt: session.startedAt || '',
    endedAt: session.endedAt || '',
    rawMs: Math.round(session.rawMs || 0),
    subtractedMs: Math.round(session.subtractedMs || 0),
    subtractedSeconds: Math.max(0, Math.round(session.subtractedSeconds || 0)),
    totalMs: Math.round(session.totalMs || 0),
    note: session.note || '',
    videoDurationSeconds: normalizeVideoSecField(session.videoDurationSeconds),
    itemType: normalizeItemTypeField(session.itemType),
    notesDone: normalizeNotesDoneField(session.notesDone),
    laps: session.laps ?? [],
    distractions: session.distractions ?? [],
    createdAt: session.createdAt || '',
    updatedAt: session.updatedAt || '',
    deletedAt: session.deletedAt ?? null,
    syncStatus: session.syncStatus || 'pending',
    deviceId: session.deviceId || '',
  };
}

function normalizeRemoteTimer(raw: Record<string, unknown>): ActiveTimerState | null {
  if (!raw || typeof raw !== 'object') return null;
  const status =
    raw.status === 'running' || raw.status === 'paused' ? raw.status : 'idle';
  return {
    status,
    sessionId: typeof raw.sessionId === 'string' ? raw.sessionId : null,
    lectureName: typeof raw.lectureName === 'string' ? raw.lectureName : '',
    subject: typeof raw.subject === 'string' && raw.subject ? raw.subject : 'General',
    chapter: normalizeChapterField(raw.chapter),
    note: typeof raw.note === 'string' ? raw.note : '',
    videoDurationSeconds: normalizeVideoSecField(
      raw.videoDurationSeconds ?? raw.video_duration_seconds,
    ),
    startedAtEpochMs:
      typeof raw.startedAtEpochMs === 'number' ? raw.startedAtEpochMs : null,
    sessionStartedAtIso:
      typeof raw.sessionStartedAtIso === 'string' ? raw.sessionStartedAtIso : null,
    accumulatedMs: Number(raw.accumulatedMs || 0),
    subtractedMs: Number(raw.subtractedMs || 0),
    subtractedSeconds: Math.max(
      0,
      Math.round(Number(raw.subtractedSeconds ?? raw.subtracted_seconds ?? 0) || 0),
    ),
    itemType: normalizeItemTypeField(raw.itemType ?? raw.item_type),
    notesDone: normalizeNotesDoneField(raw.notesDone ?? raw.notes_done),
    version: Number(raw.version || 0),
    updatedAtEpochMs: Number(raw.updatedAtEpochMs || 0),
    updatedByDeviceId:
      typeof raw.updatedByDeviceId === 'string' ? raw.updatedByDeviceId : '',
  };
}

function normalizeRemoteSession(
  id: string,
  raw: Record<string, unknown>,
): StudySession {
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : id,
    name: typeof raw.name === 'string' ? raw.name : 'Untitled Session',
    subject:
      typeof raw.subject === 'string' && raw.subject ? raw.subject : 'General',
    chapter: normalizeChapterField(raw.chapter),
    date: typeof raw.date === 'string' ? raw.date : '',
    startedAt: typeof raw.startedAt === 'string' ? raw.startedAt : '',
    endedAt: typeof raw.endedAt === 'string' ? raw.endedAt : '',
    rawMs: Number(raw.rawMs || 0),
    subtractedMs: Number(raw.subtractedMs || 0),
    subtractedSeconds: Math.max(
      0,
      Math.round(Number(raw.subtractedSeconds ?? raw.subtracted_seconds ?? 0) || 0),
    ),
    totalMs: Number(raw.totalMs || 0),
    note: typeof raw.note === 'string' ? raw.note : '',
    videoDurationSeconds: normalizeVideoSecField(
      raw.videoDurationSeconds ?? raw.video_duration_seconds,
    ),
    itemType: normalizeItemTypeField(raw.itemType ?? raw.item_type),
    notesDone: normalizeNotesDoneField(raw.notesDone ?? raw.notes_done),
    laps: Array.isArray(raw.laps) ? (raw.laps as StudySession['laps']) : [],
    distractions: Array.isArray(raw.distractions)
      ? (raw.distractions as StudySession['distractions'])
      : [],
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
    deletedAt: typeof raw.deletedAt === 'string' ? raw.deletedAt : null,
    syncStatus: raw.syncStatus === 'synced' ? 'synced' : 'pending',
    deviceId: typeof raw.deviceId === 'string' ? raw.deviceId : '',
  };
}

async function teardownNamedApp(appName: string): Promise<void> {
  const existing = getApps().find((a) => a.name === appName);
  if (existing) {
    try {
      await deleteApp(existing);
    } catch {
      // ignore teardown errors
    }
  }
}

function createFirestoreInstance(app: FirebaseApp): Firestore {
  try {
    return initializeFirestore(app, {
      localCache: persistentLocalCache(),
    });
  } catch {
    return getFirestore(app);
  }
}

export class FirebaseSyncClient {
  private app: FirebaseApp | null = null;
  private db: Firestore | null = null;
  private roomId: string = '';
  private unsubscribers: Unsubscribe[] = [];
  private timerPushTimeout: ReturnType<typeof setTimeout> | null = null;
  private pendingTimer: ActiveTimerState | null = null;
  private status: FirebaseClientStatus = 'disconnected';
  private callbacks: FirebaseSyncCallbacks | null = null;

  getStatus(): FirebaseClientStatus {
    return this.status;
  }

  isConnected(): boolean {
    return this.db !== null && Boolean(this.roomId);
  }

  private setStatus(next: FirebaseClientStatus, error?: string): void {
    this.status = next;
    this.callbacks?.onStatusChange(next, error);
  }

  async start(
    config: FirebaseWebConfig,
    roomId: string,
    callbacks: FirebaseSyncCallbacks,
  ): Promise<void> {
    await this.stop();

    const trimmedRoom = roomId.trim();
    if (trimmedRoom.length < 16) {
      this.callbacks = callbacks;
      this.setStatus(
        'error',
        'Sync Room Key must be at least 16 characters',
      );
      return;
    }

    this.callbacks = callbacks;
    this.roomId = trimmedRoom;
    this.setStatus('connecting');

    try {
      await teardownNamedApp(SYNC_APP_NAME);
      const app = initializeApp(config, SYNC_APP_NAME);
      const db = createFirestoreInstance(app);
      this.app = app;
      this.db = db;

      const timerDocRef = doc(db, 'rooms', trimmedRoom, 'state', 'activeTimer');
      const unsubTimer = onSnapshot(
        timerDocRef,
        (snap) => {
          this.setStatus('connected');
          if (!snap.exists() || snap.metadata.hasPendingWrites) return;
          const normalized = normalizeRemoteTimer(
            snap.data() as Record<string, unknown>,
          );
          if (normalized) {
            void this.callbacks?.onRemoteTimer(normalized);
          }
        },
        (err) => {
          this.setStatus('error', err.message || 'Timer snapshot error');
        },
      );

      const cutoffDate = shiftLocalDateKey(getLocalDateKey(), -30);
      const sessionsCol = collection(db, 'rooms', trimmedRoom, 'sessions');
      const recentQuery = query(sessionsCol, where('date', '>=', cutoffDate));

      const unsubSessions = onSnapshot(
        recentQuery,
        (querySnap) => {
          this.setStatus('connected');
          if (querySnap.metadata.hasPendingWrites) return;
          const list: StudySession[] = [];
          querySnap.forEach((docSnap) => {
            list.push(
              normalizeRemoteSession(
                docSnap.id,
                docSnap.data() as Record<string, unknown>,
              ),
            );
          });
          if (list.length > 0) {
            void this.callbacks?.onRemoteSessions(list);
          }
        },
        (err) => {
          this.setStatus('error', err.message || 'Sessions snapshot error');
        },
      );

      this.unsubscribers = [unsubTimer, unsubSessions];
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      this.setStatus('error', msg);
    }
  }

  pushActiveTimer(state: ActiveTimerState): void {
    if (!this.db || !this.roomId) return;
    this.pendingTimer = state;

    if (this.timerPushTimeout !== null) {
      clearTimeout(this.timerPushTimeout);
    }

    this.timerPushTimeout = setTimeout(() => {
      this.timerPushTimeout = null;
      const toWrite = this.pendingTimer;
      this.pendingTimer = null;
      if (!toWrite || !this.db || !this.roomId) return;

      const timerDocRef = doc(
        this.db,
        'rooms',
        this.roomId,
        'state',
        'activeTimer',
      );
      void setDoc(timerDocRef, serializeTimerForFirestore(toWrite)).catch(
        (err: unknown) => {
          const msg = err instanceof Error ? err.message : String(err);
          this.setStatus('error', msg);
        },
      );
    }, 120);
  }

  async pushSession(session: StudySession): Promise<void> {
    if (!this.db || !this.roomId) return;
    const sessionDocRef = doc(
      this.db,
      'rooms',
      this.roomId,
      'sessions',
      session.id,
    );
    await setDoc(sessionDocRef, serializeSessionForFirestore(session));
  }

  async pullAllSessions(): Promise<StudySession[]> {
    if (!this.db || !this.roomId) {
      throw new Error('Cloud sync is not connected');
    }
    const sessionsCol = collection(this.db, 'rooms', this.roomId, 'sessions');
    const snap = await getDocs(sessionsCol);
    const list: StudySession[] = [];
    snap.forEach((docSnap) => {
      list.push(
        normalizeRemoteSession(
          docSnap.id,
          docSnap.data() as Record<string, unknown>,
        ),
      );
    });
    return list;
  }

  async testConnection(
    config: FirebaseWebConfig,
    roomId: string,
  ): Promise<{ ok: boolean; error?: string }> {
    const trimmedRoom = roomId.trim();
    if (trimmedRoom.length < 16) {
      return {
        ok: false,
        error: 'Sync Room Key must be at least 16 characters',
      };
    }

    let tempApp: FirebaseApp | null = null;
    try {
      await teardownNamedApp(TEST_APP_NAME);
      tempApp = initializeApp(config, TEST_APP_NAME);
      const tempDb = getFirestore(tempApp);
      const pingRef = doc(tempDb, 'rooms', trimmedRoom, 'state', 'ping');

      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Firestore ping timed out')), 10_000),
      );

      await Promise.race([
        (async () => {
          await setDoc(pingRef, {
            pingAtEpochMs: Date.now(),
            client: 'lapwork-windows',
          });
          await getDoc(pingRef);
        })(),
        timeoutPromise,
      ]);

      return { ok: true };
    } catch (err: unknown) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      };
    } finally {
      if (tempApp) {
        try {
          await deleteApp(tempApp);
        } catch {
          // ignore
        }
      }
    }
  }

  async stop(): Promise<void> {
    if (this.timerPushTimeout !== null) {
      clearTimeout(this.timerPushTimeout);
      this.timerPushTimeout = null;
    }
    this.pendingTimer = null;

    for (const unsub of this.unsubscribers) {
      try {
        unsub();
      } catch {
        // ignore
      }
    }
    this.unsubscribers = [];

    const appToDelete = this.app;
    this.app = null;
    this.db = null;
    this.roomId = '';

    if (appToDelete) {
      try {
        await deleteApp(appToDelete);
      } catch {
        // ignore
      }
    } else {
      await teardownNamedApp(SYNC_APP_NAME);
    }

    this.setStatus('disconnected');
  }
}

export const firebaseSyncClient = new FirebaseSyncClient();

export function getFirebaseSyncClient(): FirebaseSyncClient {
  return firebaseSyncClient;
}
