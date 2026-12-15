import { describe, expect, test } from 'bun:test';
import fs from 'fs';
import os from 'os';
import path from 'path';
import initSqlJs from 'sql.js';
import {
  buildSqlWasmCandidates,
  defaultDbFsOps,
  hasValidSqliteHeader,
  isNonEmptyDatabaseInstance,
  loadOrRecoverDatabase,
  openAndValidateSqlDatabase,
  readFileWithRetry,
  resolveSqlWasmBinary,
  saveDatabaseSafe,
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

    const packagedCandidates = buildSqlWasmCandidates({
      isPackaged: true,
      resourcesPath: 'C:\\Program Files\\lapwork\\resources',
      appPath: 'C:\\Program Files\\lapwork\\resources\\app.asar',
      execPath: 'C:\\Program Files\\lapwork\\lapwork.exe',
      dirName: 'C:\\Program Files\\lapwork\\resources\\app.asar\\electron',
    });

    expect(packagedCandidates.length).toBeGreaterThanOrEqual(3);
    for (const c of packagedCandidates) {
      expect(path.isAbsolute(c)).toBe(true);
      expect(c.toLowerCase()).not.toContain('system32');
    }
    expect(packagedCandidates[0]).toBe(
      path.resolve('C:\\Program Files\\lapwork\\resources', 'sql-wasm.wasm'),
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

    const result = await readFileWithRetry('C:\\fake\\lapwork.db', {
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
});
