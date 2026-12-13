import { v4 as uuidv4 } from 'uuid';
import type {
  ActiveTimerState,
  ChapterItem,
  SessionUpdatePatch,
  StudySession,
} from '../types/study';
import type { PlatformAdapter } from './types';

const DEVICE_ID_SETTING_KEY = 'device_id';
const DEVICE_ID_STORAGE_KEY = 'lapwork:v3:deviceId';

let cachedDeviceId: string | null = null;

function assertSuccess(
  result: { success: boolean; error?: string } | undefined,
  action: string,
): void {
  if (result && !result.success) {
    throw new Error(result.error || `${action} failed`);
  }
}

export const electronAdapter: PlatformAdapter = {
  async getSessions(): Promise<StudySession[]> {
    return window.electronAPI.getSessions(false);
  },

  async getAllSessionsIncludingDeleted(): Promise<StudySession[]> {
    return window.electronAPI.getSessions(true);
  },

  async getSessionsByDate(dateKey: string): Promise<StudySession[]> {
    return window.electronAPI.getSessionsByDate(dateKey);
  },

  async saveSession(session: StudySession): Promise<void> {
    const res = await window.electronAPI.saveSession(session);
    assertSuccess(res, 'db:save-session');
  },

  async upsertSession(session: StudySession): Promise<void> {
    const res = await window.electronAPI.upsertSession(session);
    assertSuccess(res, 'db:upsert-session');
  },

  async updateSession(id: string, patch: SessionUpdatePatch): Promise<void> {
    const res = await window.electronAPI.updateSession(id, patch);
    assertSuccess(res, 'db:update-session');
  },

  async softDeleteSession(id: string): Promise<void> {
    const res = await window.electronAPI.softDeleteSession(id);
    assertSuccess(res, 'db:soft-delete-session');
  },

  async markSessionsSynced(ids: string[]): Promise<void> {
    const res = await window.electronAPI.markSessionsSynced(ids);
    assertSuccess(res, 'db:mark-sessions-synced');
  },

  async getActiveTimerState(): Promise<ActiveTimerState | null> {
    return window.electronAPI.getTimerState();
  },

  async saveActiveTimerState(state: ActiveTimerState): Promise<void> {
    const res = await window.electronAPI.saveTimerState(state);
    assertSuccess(res, 'timer-state:save');
  },

  async getSettings(): Promise<Record<string, string>> {
    return window.electronAPI.getSettings();
  },

  async setSetting(key: string, value: string): Promise<void> {
    const res = await window.electronAPI.setSetting(key, value);
    assertSuccess(res, 'settings:set');
  },

  async getChapters(): Promise<ChapterItem[]> {
    return window.electronAPI.getChapters();
  },

  async upsertChapter(chapter: ChapterItem): Promise<void> {
    const res = await window.electronAPI.upsertChapter(chapter);
    assertSuccess(res, 'chapters:upsert');
  },

  async saveChaptersBulk(chapters: ChapterItem[]): Promise<void> {
    const res = await window.electronAPI.saveChaptersBulk(chapters);
    assertSuccess(res, 'chapters:save-bulk');
  },

  async deleteChapter(id: string): Promise<void> {
    const res = await window.electronAPI.deleteChapter(id);
    assertSuccess(res, 'chapters:delete');
  },

  async getDeviceId(): Promise<string> {
    if (cachedDeviceId) return cachedDeviceId;

    const settings = await window.electronAPI.getSettings();
    if (settings[DEVICE_ID_SETTING_KEY]) {
      cachedDeviceId = settings[DEVICE_ID_SETTING_KEY];
      return cachedDeviceId;
    }

    let id: string | null = null;
    try {
      id = typeof localStorage !== 'undefined'
        ? localStorage.getItem(DEVICE_ID_STORAGE_KEY)
        : null;
    } catch {
      id = null;
    }

    if (!id) {
      id = `win-${uuidv4()}`;
    }

    cachedDeviceId = id;
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(DEVICE_ID_STORAGE_KEY, id);
      }
    } catch {
      // ignore localStorage errors
    }
    await window.electronAPI.setSetting(DEVICE_ID_SETTING_KEY, id);
    return id;
  },
};
