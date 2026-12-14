import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { setPlatformAdapter, type PlatformAdapter } from '../../platform';
import {
  clearSheetsSyncDebounce,
  createIdleTimerState,
  useStudyStore,
} from '../../store/useStudyStore';
import type {
  ActiveTimerState,
  SessionUpdatePatch,
  StudySession,
} from '../../types/study';
import {
  getActiveTagsFromSettings,
  getPresetPackTags,
  getSubjectMeta,
} from '../subjects';

function createMemoryTagAdapter() {
  const settings = new Map<string, string>();
  const adapter: PlatformAdapter = {
    async getSessions() {
      return [];
    },
    async getAllSessionsIncludingDeleted() {
      return [];
    },
    async getSessionsByDate() {
      return [];
    },
    async saveSession(_s: StudySession) {},
    async upsertSession(_s: StudySession) {},
    async updateSession(_id: string, _patch: SessionUpdatePatch) {},
    async softDeleteSession(_id: string) {},
    async markSessionsSynced(_ids: string[]) {},
    async getActiveTimerState() {
      return null;
    },
    async saveActiveTimerState(_st: ActiveTimerState) {},
    async getSettings() {
      return Object.fromEntries(settings.entries());
    },
    async setSetting(key: string, value: string) {
      settings.set(key, value);
    },
    async getDeviceId() {
      return 'test-device';
    },
  };
  return { adapter, settings };
}

describe('Universal Custom Tags & Preset Packs', () => {
  let mem: ReturnType<typeof createMemoryTagAdapter>;

  beforeEach(async () => {
    mem = createMemoryTagAdapter();
    setPlatformAdapter(mem.adapter);
    clearSheetsSyncDebounce();
    useStudyStore.setState({
      activeTimer: createIdleTimerState('', 0, 0),
      sessions: [],
      todaySessions: [],
      settings: {},
      deviceId: '',
      isHydrated: false,
    });
    await useStudyStore.getState().hydrate();
  });

  afterEach(() => {
    clearSheetsSyncDebounce();
    setPlatformAdapter(null);
  });

  test('1. Default settings merge Focus and GATE presets and preserve historical tag badges', () => {
    const defaults = getActiveTagsFromSettings(undefined);
    expect(defaults.some((t) => t.code === 'Work' && t.label === 'Deep Work')).toBe(
      true,
    );
    expect(defaults.some((t) => t.code === 'EM' && t.label === 'Engg. Math')).toBe(
      true,
    );

    // Focusing down to Focus pack still resolves historical GATE or custom codes cleanly
    const focusOnly = getPresetPackTags('focus');
    expect(focusOnly.some((t) => t.code === 'Work')).toBe(true);
    expect(focusOnly.some((t) => t.code === 'EM')).toBe(false);

    const legacyGateMeta = getSubjectMeta('EM', focusOnly);
    expect(legacyGateMeta.code).toBe('EM');
    expect(legacyGateMeta.colorToken).toBe('subject-em');

    const legacyCustomMeta = getSubjectMeta('SysDesign', focusOnly);
    expect(legacyCustomMeta.code).toBe('SysDesign');
    expect(legacyCustomMeta.colorToken.startsWith('subject-')).toBe(true);
  });

  test('2. Store custom tag creation, removal, and preset switching preserve custom tags in custom_tags_json', async () => {
    await useStudyStore.getState().addCustomTag({
      code: 'Sys',
      label: 'System Design',
      colorToken: 'subject-cn',
      custom: true,
    });

    let active = getActiveTagsFromSettings(
      useStudyStore.getState().settings.custom_tags_json,
    );
    expect(active[0]).toEqual({
      code: 'Sys',
      label: 'System Design',
      colorToken: 'subject-cn',
      custom: true,
    });

    // Switching preset pack preserves custom tags
    await useStudyStore.getState().applyTagPreset('focus');
    active = getActiveTagsFromSettings(
      useStudyStore.getState().settings.custom_tags_json,
    );
    expect(active.some((t) => t.code === 'Sys' && t.custom)).toBe(true);
    expect(active.some((t) => t.code === 'Work')).toBe(true);
    expect(active.some((t) => t.code === 'EM')).toBe(false);

    await useStudyStore.getState().removeCustomTag('Sys');
    active = getActiveTagsFromSettings(
      useStudyStore.getState().settings.custom_tags_json,
    );
    expect(active.some((t) => t.code === 'Sys')).toBe(false);
    expect(mem.settings.get('custom_tags_json')).toBeDefined();
  });

  test('3. Add, rename, and remove of both custom and default tags survive full store re-initialization (hydrate) while leaving session history untouched', async () => {
    const historicalSession: StudySession = {
      id: 'hist-1',
      name: 'Lec 1 Processes',
      date: '2026-12-10',
      subject: 'OS',
      startedAt: '2026-12-10T09:00:00.000Z',
      endedAt: '2026-12-10T10:00:00.000Z',
      rawMs: 3600_000,
      subtractedMs: 0,
      totalMs: 3600_000,
      note: '',
      createdAt: '2026-12-10T10:00:00.000Z',
      syncStatus: 'synced',
      updatedAt: '2026-12-10T10:00:00.000Z',
      deviceId: 'test-device',
    };
    const origGetSessions = mem.adapter.getSessions;
    const origGetByDate = mem.adapter.getSessionsByDate;
    mem.adapter.getSessions = async () => [historicalSession];
    mem.adapter.getSessionsByDate = async () => [historicalSession];

    try {
      await useStudyStore.getState().addCustomTag({
        code: 'MLOps',
        label: 'ML Pipelines',
        colorToken: 'subject-dl',
        custom: true,
      });
      await useStudyStore.getState().renameTag('MLOps', 'ML Systems');
      await useStudyStore.getState().renameTag('Work', 'Core Work');
      await useStudyStore.getState().removeCustomTag('OS');

      // Simulate full window reload / app restart: wipe in-memory Zustand state cleanly and re-hydrate
      useStudyStore.setState({
        activeTimer: createIdleTimerState('', 0, 0),
        sessions: [],
        todaySessions: [],
        settings: {},
        deviceId: '',
        isHydrated: false,
      });
      await useStudyStore.getState().hydrate();

      const reloaded = getActiveTagsFromSettings(
        useStudyStore.getState().settings.custom_tags_json,
      );
      expect(reloaded.find((t) => t.code === 'MLOps')?.label).toBe('ML Systems');
      expect(reloaded.find((t) => t.code === 'Work')?.label).toBe('Core Work');
      expect(reloaded.some((t) => t.code === 'OS')).toBe(false);

      // Historical session preserves exact stored subject string and still resolves fallback badge metadata
      const sessionsAfterReload = useStudyStore.getState().sessions;
      expect(sessionsAfterReload[0]?.subject).toBe('OS');
      const fallbackMeta = getSubjectMeta(sessionsAfterReload[0].subject, reloaded);
      expect(fallbackMeta.code).toBe('OS');
    } finally {
      mem.adapter.getSessions = origGetSessions;
      mem.adapter.getSessionsByDate = origGetByDate;
    }
  });

  test('4. Rapid concurrent tag mutations serialize cleanly without clobbering earlier changes', async () => {
    const delayedMem = createMemoryTagAdapter();
    const baseSetSetting = delayedMem.adapter.setSetting.bind(delayedMem.adapter);
    let writeCount = 0;
    delayedMem.adapter.setSetting = async (key: string, value: string) => {
      writeCount += 1;
      const delayMs = writeCount === 1 ? 25 : 5;
      await new Promise((r) => setTimeout(r, delayMs));
      await baseSetSetting(key, value);
    };
    setPlatformAdapter(delayedMem.adapter);

    await Promise.all([
      useStudyStore.getState().addCustomTag({
        code: 'Rust',
        label: 'Rust Lang',
        colorToken: 'subject-cd',
        custom: true,
      }),
      useStudyStore.getState().renameTag('Rust', 'Systems Rust'),
      useStudyStore.getState().removeCustomTag('EM'),
      useStudyStore.getState().removeCustomTag('COA'),
    ]);

    const persisted = getActiveTagsFromSettings(
      delayedMem.settings.get('custom_tags_json'),
    );
    expect(persisted.find((t) => t.code === 'Rust')?.label).toBe('Systems Rust');
    expect(persisted.some((t) => t.code === 'EM')).toBe(false);
    expect(persisted.some((t) => t.code === 'COA')).toBe(false);
  });
});
