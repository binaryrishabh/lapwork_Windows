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
});
