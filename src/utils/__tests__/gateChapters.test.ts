import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { setPlatformAdapter } from '../../platform';
import {
  resetWebFallbackStorage,
  webFallbackAdapter,
} from '../../platform/webFallbackAdapter';
import {
  clearSheetsSyncDebounce,
  computeNetElapsedMs,
  createIdleTimerState,
  useStudyStore,
} from '../../store/useStudyStore';
import { computeSubjectChapterStats } from '../studyMetrics';
import {
  buildInitialSeededChapters,
  CHAPTERS_SEEDED_SETTING_KEY,
  GATE_DEFAULT_CHAPTERS,
  getChaptersForSubject,
  matchChapterInSubject,
  normalizeChapterSubjectCode,
} from '../gateChapters';

describe('Step 18 — Subject -> Chapter Catalog, Metrics & Store Lifecycle', () => {
  const resetState = () => {
    resetWebFallbackStorage();
    setPlatformAdapter(null);
    clearSheetsSyncDebounce();
    useStudyStore.getState().clearDiscardUndo();
    useStudyStore.setState({
      activeTimer: createIdleTimerState('', 0, 0),
      sessions: [],
      todaySessions: [],
      chapters: [],
      settings: {},
      deviceId: '',
      isHydrated: false,
      lastDiscardUndo: null,
      undoVault: [],
    });
  };

  beforeEach(resetState);
  afterEach(resetState);

  test('1. Idempotent GATE CS & IT seeding respects existing tags and never resurrects deleted defaults', async () => {
    const seeded1 = buildInitialSeededChapters([], false, '2026-12-13T00:00:00.000Z');
    expect(seeded1.didSeed).toBe(true);
    const totalExpected = Object.values(GATE_DEFAULT_CHAPTERS).reduce(
      (sum, list) => sum + list.length,
      0,
    );
    expect(seeded1.chapters.length).toBe(totalExpected);
    expect(normalizeChapterSubjectCode('ALGO')).toBe('Algo');
    expect(normalizeChapterSubjectCode('Algorithms')).toBe('Algo');
    expect(getChaptersForSubject(seeded1.chapters, 'EM').map((c) => c.name)).toEqual([
      'Linear Algebra',
      'Calculus',
      'Probability & Statistics',
    ]);
    expect(getChaptersForSubject(seeded1.chapters, 'Algo').length).toBe(6);

    // Delete Calculus after seeding -> re-seeding with flag=true MUST NOT resurrect Calculus
    const afterDelete = seeded1.chapters.filter((c) => c.name !== 'Calculus');
    const reseed = buildInitialSeededChapters(afterDelete, true);
    expect(reseed.didSeed).toBe(false);
    expect(reseed.chapters.some((c) => c.name === 'Calculus')).toBe(false);
  });

  test('2. matchChapterInSubject & resolveOrCreateChapter handle exact, fuzzy, and custom chapters', async () => {
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().setSetting(CHAPTERS_SEEDED_SETTING_KEY, 'false');
    await useStudyStore.getState().hydrate();

    const catalog = useStudyStore.getState().chapters;
    expect(matchChapterInSubject(catalog, 'EM', 'linear algebra')?.name).toBe(
      'Linear Algebra',
    );
    expect(matchChapterInSubject(catalog, 'DM', 'propositional logic')?.name).toBe(
      'Propositional & First-Order Logic',
    );
    expect(matchChapterInSubject(catalog, 'DBMS', 'normalization')?.name).toBe(
      'Normalization & Functional Dependencies',
    );

    const fuzzy = await useStudyStore
      .getState()
      .resolveOrCreateChapter('DM', 'propositional logic');
    expect(fuzzy?.name).toBe('Propositional & First-Order Logic');

    const customCreated = await useStudyStore
      .getState()
      .resolveOrCreateChapter('Algo', 'randomized algorithms');
    expect(customCreated?.name).toBe('Randomized Algorithms');
    expect(customCreated?.subject).toBe('Algo');

    if (customCreated) {
      await useStudyStore.getState().deleteChapter(customCreated.id);
    }
  });

  test('3. computeSubjectChapterStats aggregates exact study hours, video pace, and Unassigned bucket', async () => {
    const chapters = buildInitialSeededChapters([], false).chapters;
    const osChap = chapters.find((c) => c.subject === 'OS' && c.name === 'CPU Scheduling');
    expect(osChap).toBeDefined();
    const markedCatalog = chapters.map((c) =>
      c.id === osChap!.id ? { ...c, isDone: true } : c,
    );

    const sessions = [
      {
        id: 's1',
        name: 'OS Lec 1',
        subject: 'OS',
        chapter: 'CPU Scheduling',
        date: '2026-12-13',
        startedAt: '2026-12-13T10:00:00Z',
        endedAt: '2026-12-13T11:30:00Z',
        rawMs: 5_400_000,
        subtractedMs: 0,
        totalMs: 5_400_000, // 1h 30m study
        videoDurationSeconds: 3600, // 1h video => 1.50x pace
        note: '',
        createdAt: '2026-12-13T11:30:00Z',
        updatedAt: '2026-12-13T11:30:00Z',
        deletedAt: null,
        syncStatus: 'pending' as const,
        deviceId: 'test',
      },
      {
        id: 's2',
        name: 'OS Misc',
        subject: 'OS',
        chapter: null,
        date: '2026-12-13',
        startedAt: '2026-12-13T12:00:00Z',
        endedAt: '2026-12-13T12:30:00Z',
        rawMs: 1_800_000,
        subtractedMs: 0,
        totalMs: 1_800_000, // 30m unassigned
        note: '',
        createdAt: '2026-12-13T12:30:00Z',
        updatedAt: '2026-12-13T12:30:00Z',
        deletedAt: null,
        syncStatus: 'pending' as const,
        deviceId: 'test',
      },
    ];

    const groups = computeSubjectChapterStats(sessions, markedCatalog);
    const osGroup = groups.find((g) => g.subject === 'OS');
    expect(osGroup).toBeDefined();
    expect(osGroup!.totalStudySeconds).toBe(7200); // 2h total in OS
    expect(osGroup!.doneCount).toBe(1);

    const cpuRow = osGroup!.chapters.find((r) => r.name === 'CPU Scheduling');
    expect(cpuRow?.totalStudySeconds).toBe(5400);
    expect(cpuRow?.sessionCount).toBe(1);
    expect(cpuRow?.totalVideoSeconds).toBe(3600);
    expect(Math.round((cpuRow?.paceRatio ?? 0) * 100) / 100).toBe(1.5);
    expect(cpuRow?.isDone).toBe(true);

    const unassignedRow = osGroup!.chapters.find((r) => r.isUnassigned);
    expect(unassignedRow?.totalStudySeconds).toBe(1800);
    expect(unassignedRow?.sessionCount).toBe(1);
  });

  test('4. Store lifecycle: chapter survives save, discard+15s undo, resumeLastSession, clears on subject switch, and Done toggles', async () => {
    setPlatformAdapter(webFallbackAdapter);
    await useStudyStore.getState().hydrate();
    await useStudyStore.getState().resetTimer();
    for (const old of [...useStudyStore.getState().sessions]) {
      await useStudyStore.getState().deleteSavedSession(old.id);
    }

    const t0 = Date.now() - 600_000;
    await useStudyStore.getState().start('Lec 1', 'EM', t0);
    await useStudyStore.getState().setActiveChapter('Linear Algebra', t0 + 1000);
    expect(useStudyStore.getState().activeTimer.chapter).toBe('Linear Algebra');

    // Discard + 15s Undo preserves chapter
    const snap = await useStudyStore.getState().discardWithUndo(t0 + 20_000);
    expect(snap).not.toBeNull();
    expect(useStudyStore.getState().activeTimer.chapter).toBeNull();
    const restored = await useStudyStore.getState().undoLastDiscard(t0 + 25_000);
    expect(restored).toBe(true);
    expect(useStudyStore.getState().activeTimer.chapter).toBe('Linear Algebra');

    // Save + resumeLastSession preserves chapter cleanly
    const saved = await useStudyStore.getState().saveAndReset(t0 + 60_000);
    expect(saved?.chapter).toBe('Linear Algebra');
    useStudyStore.getState().clearDiscardUndo();

    const resumed = await useStudyStore.getState().resumeLastSession(t0 + 70_000);
    expect(resumed.ok).toBe(true);
    expect(useStudyStore.getState().activeTimer.chapter).toBe('Linear Algebra');
    expect(computeNetElapsedMs(useStudyStore.getState().activeTimer, t0 + 70_000)).toBe(
      saved!.totalMs,
    );

    // Switching Subject to OS clears incompatible EM chapter ("Linear Algebra")
    await useStudyStore.getState().setActiveTag('OS', t0 + 75_000);
    expect(useStudyStore.getState().activeTimer.subject).toBe('OS');
    expect(useStudyStore.getState().activeTimer.chapter).toBeNull();

    // toggleChapterDone toggles cleanly
    const targetChap = useStudyStore
      .getState()
      .chapters.find((c) => c.subject === 'EM' && c.name === 'Linear Algebra');
    expect(targetChap).toBeDefined();
    const nextDone = await useStudyStore
      .getState()
      .toggleChapterDone(targetChap!.id, true);
    expect(nextDone).toBe(true);
    expect(
      useStudyStore.getState().chapters.find((c) => c.id === targetChap!.id)?.isDone,
    ).toBe(true);
    await useStudyStore.getState().toggleChapterDone(targetChap!.id, false);

    // Clean up
    await useStudyStore.getState().resetTimer();
    await useStudyStore.getState().setSetting('last_subject', 'General');
    useStudyStore.getState().clearDiscardUndo();
  });
});
