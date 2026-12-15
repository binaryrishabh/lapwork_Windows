import { describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import initSqlJs from 'sql.js';
import {
  buildSqlWasmCandidates,
  defaultDbFsOps,
  formatIstDateKey,
  hasValidSqliteHeader,
  isGoogleDriveAvailable,
  isNonEmptyDatabaseInstance,
  listMirrorSnapshots,
  loadOrRecoverDatabase,
  MIRROR_LATEST_FILENAME,
  MirrorBackupScheduler,
  openAndValidateSqlDatabase,
  pruneOldMirrorSnapshots,
  readFileWithRetry,
  resolveDefaultMirrorBackupDir,
  resolveSqlWasmBinary,
  saveDatabaseSafe,
  writeMirrorBackup,
  writeMirrorBackupSync,
} from '../../../electron/dbStorage';

let cachedSql: any = null;
async function getSqlJs() {
  if (!cachedSql) {
    cachedSql = await initSqlJs();
  }
  return cachedSql;
}

function makeTestTempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'lapwork-dbstorage-test-'));
}

async function createSeededDbBuffer(sessionId = 'sess-1', sessionName = 'Test Session'): Promise<Buffer> {
  const SQL = await getSqlJs();
  const db = new SQL.Database();
  db.run(`CREATE TABLE sessions (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, date TEXT NOT NULL, total_ms INTEGER NOT NULL DEFAULT 0,
    note TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);
  db.run(
    `INSERT INTO sessions (id, name, date, total_ms, note, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [sessionId, sessionName, '2026-12-15', 60000, 'ok', '2026-12-15T00:00:00Z', '2026-12-15T00:00:00Z'],
  );
  const buf = Buffer.from(db.export());
  db.close();
  return buf;
}

describe('dbStorage (v3.8.4 startup resilience & non-clobber guard)', () => {
  test('1. Resolves sql-wasm.wasm via absolute paths independent of process.cwd()', () => {
    const cwdBefore = process.cwd();
    const unrelatedDir = path.resolve(os.tmpdir());

    const packagedRoot =
      process.platform === 'win32' ? 'C:\\Program Files\\lapwork' : '/opt/lapwork';
    const packagedResources = path.join(packagedRoot, 'resources');
    const packagedCandidates = buildSqlWasmCandidates({
      isPackaged: true,
      resourcesPath: packagedResources,
      appPath: path.join(packagedResources, 'app.asar'),
      execPath: path.join(
        packagedRoot,
        process.platform === 'win32' ? 'lapwork.exe' : 'lapwork',
      ),
      dirName: path.join(packagedResources, 'app.asar', 'electron'),
    });

    expect(packagedCandidates.length).toBeGreaterThanOrEqual(3);
    for (const c of packagedCandidates) {
      expect(path.isAbsolute(c)).toBe(true);
      expect(c.toLowerCase()).not.toContain('system32');
    }
    expect(packagedCandidates[0]).toBe(
      path.resolve(packagedResources, 'sql-wasm.wasm'),
    );

    // Even if process.cwd() were System32 or tmpdir, resolveSqlWasmBinary ignores cwd
    const realWasm = path.resolve(cwdBefore, 'node_modules', 'sql.js', 'dist', 'sql-wasm.wasm');
    const resolved = resolveSqlWasmBinary({
      isPackaged: false,
      appPath: cwdBefore,
      dirName: path.join(cwdBefore, 'electron'),
    });
    expect(resolved.wasmPath).toBe(realWasm);
    expect(resolved.wasmBinary).not.toBeNull();
    expect(resolved.wasmBinary!.byteLength).toBeGreaterThan(10000);
    expect(unrelatedDir).not.toBe('');
  });

  test('2. Retries transient EBUSY/EPERM/EACCES locks and succeeds once unlocked', async () => {
    let attempts = 0;
    const waits: number[] = [];
    const expected = Buffer.from('SQLite format 3\0payload');

    const result = await readFileWithRetry(path.join(os.tmpdir(), 'fake', 'lapwork.db'), {
      retryDelaysMs: [10, 20, 30, 40],
      sleep: async (ms) => {
        waits.push(ms);
      },
      readFileSync: () => {
        attempts += 1;
        if (attempts === 1) {
          const e: any = new Error('resource busy or locked');
          e.code = 'EBUSY';
          throw e;
        }
        if (attempts === 2) {
          const e: any = new Error('operation not permitted');
          e.code = 'EPERM';
          throw e;
        }
        if (attempts === 3) {
          const e: any = new Error('permission denied');
          e.code = 'EACCES';
          throw e;
        }
        return expected;
      },
    });

    expect(attempts).toBe(4);
    expect(waits).toEqual([10, 20, 30]);
    expect(result.equals(expected)).toBe(true);
  });

  test('3. Detects zero-filled / truncated SQLite files immediately instead of deferring failure', async () => {
    const SQL = await getSqlJs();
    const zeroFilled = Buffer.alloc(86016, 0);
    expect(hasValidSqliteHeader(zeroFilled)).toBe(false);
    expect(() => openAndValidateSqlDatabase(SQL, zeroFilled)).toThrow(
      /Invalid or truncated SQLite database header/,
    );

    const truncated = Buffer.from('SQLite format 3\0short');
    expect(hasValidSqliteHeader(truncated)).toBe(false);
    expect(() => openAndValidateSqlDatabase(SQL, truncated)).toThrow();
  });

  test('4. Data-protection guard strictly blocks saveDatabaseSafe from clobbering existing DB when init failed or readOnlyFallback', async () => {
    const tmpDir = makeTestTempDir();
    try {
      const dbPath = path.join(tmpDir, 'lapwork.db');
      const sentinelContent = Buffer.from('PREEXISTING_NON_EMPTY_HISTORY_BYTES');
      fs.writeFileSync(dbPath, sentinelContent);

      const SQL = await getSqlJs();
      const emptyDb = new SQL.Database();
      emptyDb.run('CREATE TABLE sessions (id TEXT PRIMARY KEY)');

      const resInitFailed = saveDatabaseSafe({
        db: emptyDb,
        dbPath,
        dbInitFailed: true,
        dbReadOnlyFallback: false,
      });
      expect(resInitFailed.saved).toBe(false);
      expect(resInitFailed.blocked).toBe(true);
      expect(resInitFailed.reason).toBe('db-init-failed');
      expect(fs.readFileSync(dbPath).equals(sentinelContent)).toBe(true);

      const resReadOnly = saveDatabaseSafe({
        db: emptyDb,
        dbPath,
        dbInitFailed: false,
        dbReadOnlyFallback: true,
      });
      expect(resReadOnly.saved).toBe(false);
      expect(resReadOnly.blocked).toBe(true);
      expect(resReadOnly.reason).toBe('db-read-only-fallback');
      expect(fs.readFileSync(dbPath).equals(sentinelContent)).toBe(true);

      emptyDb.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('5. Rolling .bak is created only for non-empty DB and automatically recovers zero-filled main DB while preserving .corrupt-*', async () => {
    const tmpDir = makeTestTempDir();
    try {
      const SQL = await getSqlJs();
      const dbPath = path.join(tmpDir, 'lapwork.db');
      const bakPath = `${dbPath}.bak`;

      // First: empty DB save writes lapwork.db but does NOT create .bak
      const emptyDb = new SQL.Database();
      emptyDb.run('CREATE TABLE sessions (id TEXT PRIMARY KEY)');
      expect(isNonEmptyDatabaseInstance(emptyDb)).toBe(false);
      const emptySave = saveDatabaseSafe({
        db: emptyDb,
        dbPath,
        dbInitFailed: false,
        dbReadOnlyFallback: false,
      });
      expect(emptySave.saved).toBe(true);
      expect(emptySave.backupUpdated).toBe(false);
      expect(fs.existsSync(bakPath)).toBe(false);
      emptyDb.close();

      // Second: seeded non-empty DB save writes both lapwork.db and lapwork.db.bak
      const seededBuf = await createSeededDbBuffer('real-sess-42', 'Linear Algebra');
      const seededDb = openAndValidateSqlDatabase(SQL, seededBuf);
      expect(isNonEmptyDatabaseInstance(seededDb)).toBe(true);
      const realSave = saveDatabaseSafe({
        db: seededDb,
        dbPath,
        dbInitFailed: false,
        dbReadOnlyFallback: false,
      });
      expect(realSave.saved).toBe(true);
      expect(realSave.backupUpdated).toBe(true);
      expect(fs.existsSync(bakPath)).toBe(true);
      seededDb.close();

      // Corrupt lapwork.db with 86,016 zero bytes (exact failure mode seen on Windows boot)
      const zeroCorrupt = Buffer.alloc(86016, 0);
      fs.writeFileSync(dbPath, zeroCorrupt);

      const logs: string[] = [];
      const recovered = await loadOrRecoverDatabase({
        SQL,
        dbPath,
        retryDelaysMs: [1, 1],
        sleep: async () => {},
        onLog: (m) => logs.push(m),
        now: () => 1700000000123,
      });

      expect(recovered.source).toBe('backup');
      expect(recovered.readOnlyFallback).toBe(false);
      expect(recovered.corruptBackupPath).toBe(`${dbPath}.corrupt-1700000000123`);
      expect(fs.existsSync(`${dbPath}.corrupt-1700000000123`)).toBe(true);
      expect(fs.readFileSync(`${dbPath}.corrupt-1700000000123`).equals(zeroCorrupt)).toBe(true);

      const rows = recovered.db.exec('SELECT id, name FROM sessions');
      expect(rows[0].values).toEqual([['real-sess-42', 'Linear Algebra']]);
      recovered.db.close();

      // Main DB on disk should now be healed as valid SQLite
      const healedBuf = fs.readFileSync(dbPath);
      expect(hasValidSqliteHeader(healedBuf)).toBe(true);
      const reopened = openAndValidateSqlDatabase(SQL, healedBuf);
      expect(reopened.exec('SELECT id FROM sessions')[0].values).toEqual([['real-sess-42']]);
      reopened.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('6. Persistent EBUSY lock during loadOrRecoverDatabase rejects without touching existing file on disk', async () => {
    const tmpDir = makeTestTempDir();
    try {
      const SQL = await getSqlJs();
      const dbPath = path.join(tmpDir, 'lapwork.db');
      const seededBuf = await createSeededDbBuffer('locked-1', 'Locked Session');
      fs.writeFileSync(dbPath, seededBuf);

      const lockedFsOps = {
        ...defaultDbFsOps,
        readFileSync: () => {
          const e: any = new Error('EBUSY locked by AV');
          e.code = 'EBUSY';
          throw e;
        },
      };

      let rejectedErr: unknown = null;
      try {
        await loadOrRecoverDatabase({
          SQL,
          dbPath,
          retryDelaysMs: [1, 1],
          sleep: async () => {},
          fsOps: lockedFsOps,
        });
      } catch (err) {
        rejectedErr = err;
      }
      expect(rejectedErr instanceof Error).toBe(true);
      expect((rejectedErr as Error).message).toMatch(/EBUSY/);

      // Original file on disk must remain byte-for-byte untouched
      expect(fs.readFileSync(dbPath).equals(seededBuf)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('7. v3.8.5 Mirror directory resolution prefers G:\\My Drive\\Lapwork-Backups when available and falls back to Documents', () => {
    const driveDir = resolveDefaultMirrorBackupDir({
      googleDriveRoot: 'G:\\My Drive',
      documentsDir: 'C:\\Users\\Test\\Documents',
      existsSync: (p) => p === 'G:\\My Drive',
    });
    expect(driveDir).toBe(path.join('G:\\My Drive', 'Lapwork-Backups'));
    expect(isGoogleDriveAvailable('G:\\My Drive', (p) => p === 'G:\\My Drive')).toBe(true);

    const docsDir = resolveDefaultMirrorBackupDir({
      googleDriveRoot: 'G:\\My Drive',
      documentsDir: 'C:\\Users\\Test\\Documents',
      existsSync: () => false,
    });
    expect(docsDir).toBe(path.join('C:\\Users\\Test\\Documents', 'Lapwork-Backups'));
    expect(isGoogleDriveAvailable('G:\\My Drive', () => false)).toBe(false);
  });

  test('8. v3.8.5 writeMirrorBackup writes atomic lapwork-latest.db + IST daily snapshot, prunes >14d files, and survives unwritable target', async () => {
    const tmpDir = makeTestTempDir();
    try {
      const mirrorDir = path.join(tmpDir, 'Lapwork-Backups');
      const dbBuf = await createSeededDbBuffer('mirror-1', 'Mirror Snapshot');

      // Pick a UTC time where IST is already next calendar date (2026-12-15T19:00:00Z == 2026-12-16 00:30 IST)
      const nowMs = Date.parse('2026-12-15T19:00:00Z');
      expect(formatIstDateKey(nowMs)).toBe('2026-12-16');

      fs.mkdirSync(mirrorDir, { recursive: true });
      fs.writeFileSync(path.join(mirrorDir, 'lapwork-2026-12-01.db'), dbBuf); // 15 days older than 2026-12-16 -> prune
      fs.writeFileSync(path.join(mirrorDir, 'lapwork-2026-12-02.db'), dbBuf); // exactly 14 days old -> keep
      fs.writeFileSync(path.join(mirrorDir, 'lapwork-2026-12-10.db'), dbBuf); // 6 days old -> keep

      const writeRes = await writeMirrorBackup({
        data: dbBuf,
        mirrorDir,
        nowMs,
        retentionDays: 14,
      });
      expect(writeRes.ok).toBe(true);
      expect(writeRes.latestPath).toBe(path.join(mirrorDir, MIRROR_LATEST_FILENAME));
      expect(writeRes.dailyPath).toBe(path.join(mirrorDir, 'lapwork-2026-12-16.db'));
      expect(fs.existsSync(writeRes.latestPath)).toBe(true);
      expect(fs.existsSync(writeRes.dailyPath)).toBe(true);
      expect(writeRes.prunedFiles).toEqual(['lapwork-2026-12-01.db']);
      expect(fs.existsSync(path.join(mirrorDir, 'lapwork-2026-12-01.db'))).toBe(false);
      expect(fs.existsSync(path.join(mirrorDir, 'lapwork-2026-12-02.db'))).toBe(true);

      const snapshots = listMirrorSnapshots(mirrorDir);
      expect(snapshots.map((s) => s.dateKey)).toEqual([
        '2026-12-16',
        '2026-12-10',
        '2026-12-02',
      ]);

      // Sync variant + explicit prune helper work identically
      const syncRes = writeMirrorBackupSync({
        data: dbBuf,
        mirrorDir,
        nowMs: nowMs + 60_000,
      });
      expect(syncRes.ok).toBe(true);
      expect(pruneOldMirrorSnapshots(mirrorDir, nowMs, 14)).toEqual([]);

      // Unwritable target returns ok:false cleanly without throwing
      const fileInsteadOfDir = path.join(tmpDir, 'not-a-directory');
      fs.writeFileSync(fileInsteadOfDir, 'block');
      const failRes = await writeMirrorBackup({
        data: dbBuf,
        mirrorDir: path.join(fileInsteadOfDir, 'child'),
        nowMs,
      });
      expect(failRes.ok).toBe(false);
      expect(typeof failRes.error).toBe('string');
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('9. v3.8.5 MirrorBackupScheduler enforces 10s high-value / 15m routine throttling and synchronous flush on quit', async () => {
    const tmpDir = makeTestTempDir();
    let virtualNow = Date.parse('2026-12-15T10:00:00Z');
    const mirrorDir = path.join(tmpDir, 'Lapwork-Backups');
    const results: Array<{ ok: boolean }> = [];
    const scheduler = new MirrorBackupScheduler(
      () => ({ enabled: true, mirrorDir }),
      (res) => results.push({ ok: res.ok }),
      () => virtualNow,
    );

    try {
      const dbBuf = await createSeededDbBuffer('sched-1', 'Scheduler Session');

      // First high-value save flushes immediately
      scheduler.notifySaved('high-value', dbBuf, true);
      await scheduler.flushAsyncNow();
      expect(results.length).toBe(1);
      expect(fs.existsSync(path.join(mirrorDir, MIRROR_LATEST_FILENAME))).toBe(true);

      // Burst 3s later is throttled/scheduled (not immediately executed synchronously)
      virtualNow += 3_000;
      scheduler.notifySaved('high-value', dbBuf, true);
      expect(scheduler.hasPendingMirror()).toBe(true);
      expect(results.length).toBe(1);

      // Routine save 60s later (< 15m) remains throttled until 15m elapses
      virtualNow += 60_000;
      scheduler.notifySaved('routine', dbBuf, true);
      expect(scheduler.hasPendingMirror()).toBe(true);
      expect(results.length).toBe(1);

      // Quit save forces immediate synchronous write even inside routine cooldown window
      virtualNow += 2_000;
      const quitBuf = await createSeededDbBuffer('sched-quit', 'Quit Flush');
      scheduler.notifySaved('quit', quitBuf, true);
      expect(results.length).toBe(2);
      expect(scheduler.hasPendingMirror()).toBe(false);

      const SQL = await getSqlJs();
      const restored = openAndValidateSqlDatabase(
        SQL,
        fs.readFileSync(path.join(mirrorDir, MIRROR_LATEST_FILENAME)),
      );
      expect(restored.exec('SELECT id, name FROM sessions')[0].values).toEqual([
        ['sched-quit', 'Quit Flush'],
      ]);
      restored.close();
    } finally {
      scheduler.dispose();
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('10. v3.8.5 3-tier loadOrRecoverDatabase automatically restores from mirror lapwork-latest.db and newest daily snapshot when primary & .bak are missing or zero-filled', async () => {
    const tmpDir = makeTestTempDir();
    try {
      const SQL = await getSqlJs();
      const dbPath = path.join(tmpDir, 'lapwork.db');
      const bakPath = `${dbPath}.bak`;
      const mirrorDir = path.join(tmpDir, 'Lapwork-Backups');

      const latestBuf = await createSeededDbBuffer('mirror-latest-99', 'Algorithms DP');
      const res = await writeMirrorBackup({
        data: latestBuf,
        mirrorDir,
        nowMs: Date.parse('2026-12-15T12:00:00Z'),
      });
      expect(res.ok).toBe(true);

      // Tier 3A: Corrupt both main DB and .bak -> auto-recovers from mirror lapwork-latest.db and heals main + .bak
      const zeroCorrupt = Buffer.alloc(86016, 0);
      fs.writeFileSync(dbPath, zeroCorrupt);
      fs.writeFileSync(bakPath, zeroCorrupt);

      const recA = await loadOrRecoverDatabase({
        SQL,
        dbPath,
        mirrorDir,
        retryDelaysMs: [1, 1],
        sleep: async () => {},
        now: () => 1700000001000,
      });
      expect(recA.source).toBe('mirror');
      expect(recA.readOnlyFallback).toBe(false);
      expect(recA.recoveredFromPath).toBe(path.join(mirrorDir, MIRROR_LATEST_FILENAME));
      expect(recA.db.exec('SELECT id, name FROM sessions')[0].values).toEqual([
        ['mirror-latest-99', 'Algorithms DP'],
      ]);
      recA.db.close();
      expect(hasValidSqliteHeader(fs.readFileSync(dbPath))).toBe(true);
      expect(hasValidSqliteHeader(fs.readFileSync(bakPath))).toBe(true);

      // Tier 3B: Corrupt lapwork-latest.db + delete main & .bak -> falls back cleanly to newest dated snapshot
      const dailyOnlyBuf = await createSeededDbBuffer('mirror-daily-77', 'Compiler Design');
      fs.writeFileSync(path.join(mirrorDir, 'lapwork-2026-12-14.db'), await createSeededDbBuffer('older', 'Old'));
      fs.writeFileSync(path.join(mirrorDir, 'lapwork-2026-12-15.db'), dailyOnlyBuf);
      fs.writeFileSync(path.join(mirrorDir, MIRROR_LATEST_FILENAME), zeroCorrupt);
      fs.unlinkSync(dbPath);
      fs.unlinkSync(bakPath);

      const recB = await loadOrRecoverDatabase({
        SQL,
        dbPath,
        mirrorDir,
        retryDelaysMs: [1, 1],
        sleep: async () => {},
        now: () => 1700000002000,
      });
      expect(recB.source).toBe('mirror');
      expect(recB.recoveredFromPath).toBe(path.join(mirrorDir, 'lapwork-2026-12-15.db'));
      expect(recB.db.exec('SELECT id, name FROM sessions')[0].values).toEqual([
        ['mirror-daily-77', 'Compiler Design'],
      ]);
      recB.db.close();
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
