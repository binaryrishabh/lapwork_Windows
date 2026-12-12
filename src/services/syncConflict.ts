import type { ActiveTimerState, StudySession } from '../types/study';

export interface FirebaseWebConfig {
  apiKey: string;
  projectId: string;
  appId: string;
  authDomain?: string;
  storageBucket?: string;
  messagingSenderId?: string;
  measurementId?: string;
  databaseURL?: string;
}

export type SessionMergeDecision = 'accept-remote' | 'keep-local' | 'noop';

export function shouldAcceptRemoteTimer(
  local: ActiveTimerState,
  remote: ActiveTimerState,
  localDeviceId: string,
): boolean {
  // Reject echo from our own device unless remote carries a strictly newer version
  if (
    localDeviceId &&
    remote.updatedByDeviceId === localDeviceId &&
    remote.version <= local.version
  ) {
    return false;
  }

  if (remote.updatedAtEpochMs > local.updatedAtEpochMs) {
    return true;
  }
  if (remote.updatedAtEpochMs < local.updatedAtEpochMs) {
    return false;
  }

  if (remote.version > local.version) {
    return true;
  }
  if (remote.version < local.version) {
    return false;
  }

  return remote.updatedByDeviceId > local.updatedByDeviceId;
}

function compareIsoTimestamps(a?: string, b?: string): number {
  const sa = a || '';
  const sb = b || '';
  if (sa === sb) return 0;

  const ta = Date.parse(sa);
  const tb = Date.parse(sb);
  if (Number.isFinite(ta) && Number.isFinite(tb)) {
    if (ta > tb) return 1;
    if (ta < tb) return -1;
    return 0;
  }

  return sa > sb ? 1 : -1;
}

export function resolveSessionMerge(
  local: StudySession | undefined,
  remote: StudySession,
): SessionMergeDecision {
  if (!local) {
    return remote.deletedAt ? 'noop' : 'accept-remote';
  }

  const cmp = compareIsoTimestamps(remote.updatedAt, local.updatedAt);
  if (cmp > 0) return 'accept-remote';
  if (cmp < 0) return 'keep-local';
  return 'noop';
}

function tryParseConfigObject(text: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(text);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
    return null;
  } catch {
    return null;
  }
}

export function parseFirebaseConfig(rawInput: string): FirebaseWebConfig | null {
  const trimmed = (rawInput || '').trim();
  if (!trimmed) return null;

  let obj = tryParseConfigObject(trimmed);

  if (!obj) {
    // Support pasting JS snippet directly from Firebase Console
    let normalized = trimmed
      .replace(/^\s*(?:export\s+)?(?:const|let|var)\s+\w+\s*=\s*/, '')
      .replace(/;\s*$/, '')
      // Remove full-line comments safely
      .replace(/^\s*\/\/.*$/gm, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      // Quote unquoted JS object keys
      .replace(/([{,]\s*)([A-Za-z_$][\w$]*)\s*:/g, '$1"$2":')
      // Convert single-quoted string literals to double-quoted
      .replace(/:\s*'([^'\\]*(?:\\.[^'\\]*)*)'/g, ': "$1"')
      // Remove trailing commas before closing brace/bracket
      .replace(/,\s*([}\]])/g, '$1')
      .trim();

    obj = tryParseConfigObject(normalized);
  }

  if (!obj) return null;

  const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim() : '';
  const projectId =
    typeof obj.projectId === 'string' ? obj.projectId.trim() : '';
  const appId = typeof obj.appId === 'string' ? obj.appId.trim() : '';

  if (!apiKey || !projectId || !appId) {
    return null;
  }

  const config: FirebaseWebConfig = { apiKey, projectId, appId };
  if (typeof obj.authDomain === 'string' && obj.authDomain.trim()) {
    config.authDomain = obj.authDomain.trim();
  }
  if (typeof obj.storageBucket === 'string' && obj.storageBucket.trim()) {
    config.storageBucket = obj.storageBucket.trim();
  }
  if (
    typeof obj.messagingSenderId === 'string' &&
    obj.messagingSenderId.trim()
  ) {
    config.messagingSenderId = obj.messagingSenderId.trim();
  }
  if (typeof obj.measurementId === 'string' && obj.measurementId.trim()) {
    config.measurementId = obj.measurementId.trim();
  }
  if (typeof obj.databaseURL === 'string' && obj.databaseURL.trim()) {
    config.databaseURL = obj.databaseURL.trim();
  }

  return config;
}

const ROOM_ID_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function generateSyncRoomId(): string {
  const bytes = new Uint8Array(24);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) {
      bytes[i] = Math.floor(Math.random() * 256);
    }
  }
  let suffix = '';
  for (let i = 0; i < bytes.length; i++) {
    suffix += ROOM_ID_ALPHABET[bytes[i] % ROOM_ID_ALPHABET.length];
  }
  return `lw-${suffix}`;
}
