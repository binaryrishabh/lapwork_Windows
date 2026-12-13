import type {
  ActiveTimerState,
  ChapterItem,
  SessionUpdatePatch,
  StudySession,
} from '../types/study';

export interface PlatformAdapter {
  getSessions(): Promise<StudySession[]>;
  getAllSessionsIncludingDeleted(): Promise<StudySession[]>;
  getSessionsByDate(dateKey: string): Promise<StudySession[]>;
  saveSession(session: StudySession): Promise<void>;
  upsertSession(session: StudySession): Promise<void>;
  updateSession(id: string, patch: SessionUpdatePatch): Promise<void>;
  softDeleteSession(id: string): Promise<void>;
  markSessionsSynced(ids: string[]): Promise<void>;
  getActiveTimerState(): Promise<ActiveTimerState | null>;
  saveActiveTimerState(state: ActiveTimerState): Promise<void>;
  getSettings(): Promise<Record<string, string>>;
  setSetting(key: string, value: string): Promise<void>;
  getDeviceId(): Promise<string>;
  getChapters?: () => Promise<ChapterItem[]>;
  upsertChapter?: (chapter: ChapterItem) => Promise<void>;
  saveChaptersBulk?: (chapters: ChapterItem[]) => Promise<void>;
  deleteChapter?: (id: string) => Promise<void>;
}
