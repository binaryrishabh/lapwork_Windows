import fs from "fs";
import path from "path";

export const SQLITE_HEADER_MAGIC = Buffer.from("SQLite format 3\0", "ascii");
export const MIN_SQLITE_FILE_BYTES = 100;
export const DEFAULT_STARTUP_RETRY_DELAYS_MS = [150, 300, 500, 750, 1000];
export const DEFAULT_WRITE_RETRY_DELAYS_MS = [50, 150, 300];

const TRANSIENT_FS_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);

export interface WasmResolutionInput {
  isPackaged: boolean;
  resourcesPath?: string;
  appPath?: string;
  execPath?: string;
  dirName?: string;
  existsSync?: (p: string) => boolean;
  readFileSync?: (p: string) => Buffer;
  resolveModulePath?: () => string | null;
}

export interface WasmResolutionResult {
  wasmPath: string | null;
  wasmBinary: Uint8Array | null;
  searchedPaths: string[];
}

export interface DbFsOps {
  existsSync: (p: string) => boolean;
  statSync: (p: string) => { size: number };
  readFileSync: (p: string) => Buffer;
  copyFileSync: (src: string, dest: string) => void;
  renameSync: (oldPath: string, newPath: string) => void;
  unlinkSync: (p: string) => void;
  openSync: (p: string, flags: string) => number;
  writeSync: (
    fd: number,
    buffer: Uint8Array,
    offset?: number,
    length?: number,
    position?: number | null,
  ) => number;
  fsyncSync: (fd: number) => void;
  closeSync: (fd: number) => void;
}

export const defaultDbFsOps: DbFsOps = {
  existsSync: (p) => fs.existsSync(p),
  statSync: (p) => fs.statSync(p),
  readFileSync: (p) => fs.readFileSync(p),
  copyFileSync: (src, dest) => fs.copyFileSync(src, dest),
  renameSync: (oldPath, newPath) => fs.renameSync(oldPath, newPath),
  unlinkSync: (p) => fs.unlinkSync(p),
  openSync: (p, flags) => fs.openSync(p, flags),
  writeSync: (fd, buffer, offset, length, position) =>
    fs.writeSync(fd, buffer, offset, length, position),
  fsyncSync: (fd) => fs.fsyncSync(fd),
  closeSync: (fd) => fs.closeSync(fd),
};

export function isTransientFsError(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  return typeof code === "string" && TRANSIENT_FS_CODES.has(code);
}

export function hasValidSqliteHeader(
  buf: Uint8Array | Buffer | null | undefined,
): boolean {
  if (!buf || buf.length < MIN_SQLITE_FILE_BYTES) {
    return false;
  }
  for (let i = 0; i < SQLITE_HEADER_MAGIC.length; i++) {
    if (buf[i] !== SQLITE_HEADER_MAGIC[i]) {
      return false;
    }
  }
  return true;
}

/**
 * Build explicit absolute candidate paths for sql-wasm.wasm without ever
 * relying on process.cwd() (which on Windows startup is C:\Windows\System32).
 */
export function buildSqlWasmCandidates(input: WasmResolutionInput): string[] {
  const rawCandidates: Array<string | null | undefined> = [];
  const resourcesPath = input.resourcesPath || "";
  const appPath = input.appPath || "";
  const execPath = input.execPath || "";
  const dirName = input.dirName || "";

  if (input.isPackaged) {
    if (resourcesPath) {
      rawCandidates.push(path.join(resourcesPath, "sql-wasm.wasm"));
      rawCandidates.push(
        path.join(
          resourcesPath,
          "app.asar.unpacked",
          "node_modules",
          "sql.js",
          "dist",
          "sql-wasm.wasm",
        ),
      );
    }
    if (appPath) {
      rawCandidates.push(
        path.join(appPath, "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
      );
    }
    if (execPath) {
      rawCandidates.push(
        path.join(path.dirname(execPath), "resources", "sql-wasm.wasm"),
      );
    }
    if (dirName) {
      rawCandidates.push(
        path.resolve(dirName, "..", "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
      );
    }
  } else {
    if (appPath) {
      rawCandidates.push(
        path.join(appPath, "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
      );
    }
    if (dirName) {
      rawCandidates.push(
        path.resolve(dirName, "..", "node_modules", "sql.js", "dist", "sql-wasm.wasm"),
      );
      rawCandidates.push(
        path.resolve(
          dirName,
          "..",
          "..",
          "node_modules",
          "sql.js",
          "dist",
          "sql-wasm.wasm",
        ),
      );
    }
    if (input.resolveModulePath) {
      try {
        rawCandidates.push(input.resolveModulePath());
      } catch {
        // ignore resolution failure
      }
    }
  }

  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const candidate of rawCandidates) {
    if (!candidate || !path.isAbsolute(candidate)) continue;
    const resolved = path.resolve(candidate);
    if (!seen.has(resolved)) {
      seen.add(resolved);
      normalized.push(resolved);
    }
  }
  return normalized;
}

export function resolveSqlWasmBinary(
  input: WasmResolutionInput,
): WasmResolutionResult {
  const existsSync = input.existsSync ?? fs.existsSync;
  const readFileSync = input.readFileSync ?? fs.readFileSync;
  const searchedPaths = buildSqlWasmCandidates(input);

  for (const candidate of searchedPaths) {
    try {
      if (!existsSync(candidate)) continue;
      const buf = readFileSync(candidate);
      if (buf && buf.byteLength > 0) {
        return {
          wasmPath: candidate,
          wasmBinary: buf,
          searchedPaths,
        };
      }
    } catch {
      // continue to next candidate
    }
  }

  return {
    wasmPath: null,
    wasmBinary: null,
    searchedPaths,
  };
}

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function readFileWithRetry(
  filePath: string,
  opts?: {
    retryDelaysMs?: number[];
    readFileSync?: (p: string) => Buffer;
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<Buffer> {
  const delays = opts?.retryDelaysMs ?? DEFAULT_STARTUP_RETRY_DELAYS_MS;
  const readFileSync = opts?.readFileSync ?? fs.readFileSync;
  const sleep = opts?.sleep ?? defaultSleep;

  let lastError: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt++) {
    try {
      return readFileSync(filePath);
    } catch (err) {
      lastError = err;
      if (!isTransientFsError(err) || attempt >= delays.length) {
        throw err;
      }
      await sleep(delays[attempt]);
    }
  }
  throw lastError;
}

/**
 * sql.js defers parsing the SQLite header until the first SQL statement, so
 * constructing `new SQL.Database(buffer)` alone does not detect zero-filled or
 * corrupt files. Force immediate validation inside this helper.
 */
export function openAndValidateSqlDatabase(
  SQL: any,
  buffer: Uint8Array | Buffer,
): any {
  if (!hasValidSqliteHeader(buffer)) {
    throw new Error(
      `Invalid or truncated SQLite database header (length=${buffer ? buffer.length : 0})`,
    );
  }
  const candidate = new SQL.Database(buffer);
  try {
    candidate.exec("PRAGMA schema_version;");
    candidate.run("PRAGMA foreign_keys = ON");
    return candidate;
  } catch (err) {
    try {
      candidate.close?.();
    } catch {
      // ignore close error on invalid db
    }
    throw err;
  }
}

function writeAllAndFsync(
  filePath: string,
  data: Uint8Array,
  fsOps: DbFsOps,
): void {
  const fd = fsOps.openSync(filePath, "w");
  try {
    let offset = 0;
    while (offset < data.length) {
      const written = fsOps.writeSync(
        fd,
        data,
        offset,
        data.length - offset,
        null,
      );
      if (written <= 0) {
        throw new Error(`Short write to ${filePath}`);
      }
      offset += written;
    }
    fsOps.fsyncSync(fd);
  } finally {
    fsOps.closeSync(fd);
  }
}

export async function writeFileAtomicWithFsync(
  targetPath: string,
  data: Uint8Array,
  opts?: {
    fsOps?: DbFsOps;
    retryDelaysMs?: number[];
    sleep?: (ms: number) => Promise<void>;
  },
): Promise<void> {
  const fsOps = opts?.fsOps ?? defaultDbFsOps;
  const delays = opts?.retryDelaysMs ?? DEFAULT_WRITE_RETRY_DELAYS_MS;
  const sleep = opts?.sleep ?? defaultSleep;
  const tempPath = `${targetPath}.${process.pid}.tmp`;

  writeAllAndFsync(tempPath, data, fsOps);

  let renamed = false;
  let lastErr: unknown = null;
  try {
    for (let attempt = 0; attempt <= delays.length; attempt++) {
      try {
        fsOps.renameSync(tempPath, targetPath);
        renamed = true;
        break;
      } catch (err) {
        lastErr = err;
        if (!isTransientFsError(err) || attempt >= delays.length) {
          break;
        }
        await sleep(delays[attempt]);
      }
    }

    if (!renamed) {
      fsOps.copyFileSync(tempPath, targetPath);
      const fd = fsOps.openSync(targetPath, "r+");
      try {
        fsOps.fsyncSync(fd);
      } finally {
        fsOps.closeSync(fd);
      }
      renamed = true;
    }
  } finally {
    try {
      if (fsOps.existsSync(tempPath)) {
        fsOps.unlinkSync(tempPath);
      }
    } catch {
      // ignore temp cleanup failure
    }
  }

  if (!renamed && lastErr) {
    throw lastErr;
  }
}

export function writeFileAtomicWithFsyncSync(
  targetPath: string,
  data: Uint8Array,
  fsOps: DbFsOps = defaultDbFsOps,
): void {
  const tempPath = `${targetPath}.${process.pid}.tmp`;
  writeAllAndFsync(tempPath, data, fsOps);

  let renamed = false;
  let lastErr: unknown = null;
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        fsOps.renameSync(tempPath, targetPath);
        renamed = true;
        break;
      } catch (err) {
        lastErr = err;
        if (!isTransientFsError(err)) {
          break;
        }
      }
    }

    if (!renamed) {
      fsOps.copyFileSync(tempPath, targetPath);
      try {
        const fd = fsOps.openSync(targetPath, "r+");
        try {
          fsOps.fsyncSync(fd);
        } finally {
          fsOps.closeSync(fd);
        }
      } catch {
        // copy already succeeded; ignore r+ fsync error on platforms that disallow it
      }
      renamed = true;
    }
  } finally {
    try {
      if (fsOps.existsSync(tempPath)) {
        fsOps.unlinkSync(tempPath);
      }
    } catch {
      // ignore temp cleanup failure
    }
  }

  if (!renamed && lastErr) {
    throw lastErr;
  }
}

function preserveCorruptDbFile(
  dbPath: string,
  fsOps: DbFsOps,
  nowMs: number,
): string | null {
  if (!fsOps.existsSync(dbPath)) return null;
  const corruptPath = `${dbPath}.corrupt-${nowMs}`;
  // Copy first so evidence is preserved even if rename/unlink fails under a lock.
  fsOps.copyFileSync(dbPath, corruptPath);
  try {
    fsOps.unlinkSync(dbPath);
  } catch {
    // If unlink fails, try rename over or leave caller to guard against clobbering.
    try {
      fsOps.renameSync(dbPath, `${dbPath}.corrupt-${nowMs}-moved`);
      return `${dbPath}.corrupt-${nowMs}-moved`;
    } catch {
      return corruptPath;
    }
  }
  return corruptPath;
}

export type DbLoadSource =
  | "main"
  | "backup"
  | "fresh"
  | "fresh-after-corrupt";

export interface LoadOrRecoverResult {
  db: any;
  source: DbLoadSource;
  readOnlyFallback: boolean;
  corruptBackupPath: string | null;
}

export async function loadOrRecoverDatabase(opts: {
  SQL: any;
  dbPath: string;
  retryDelaysMs?: number[];
  fsOps?: DbFsOps;
  sleep?: (ms: number) => Promise<void>;
  onLog?: (msg: string) => void;
  now?: () => number;
}): Promise<LoadOrRecoverResult> {
  const { SQL, dbPath } = opts;
  const fsOps = opts.fsOps ?? defaultDbFsOps;
  const retryDelaysMs = opts.retryDelaysMs ?? DEFAULT_STARTUP_RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const bakPath = `${dbPath}.bak`;

  const tryLoadBackup = async (): Promise<{
    db: any;
    buffer: Buffer;
  } | null> => {
    if (!fsOps.existsSync(bakPath)) return null;
    try {
      const bakBuf = await readFileWithRetry(bakPath, {
        retryDelaysMs,
        readFileSync: fsOps.readFileSync,
        sleep,
      });
      const bakDb = openAndValidateSqlDatabase(SQL, bakBuf);
      return { db: bakDb, buffer: bakBuf };
    } catch (bakErr) {
      opts.onLog?.(
        `Backup DB (${bakPath}) unreadable/invalid: ${bakErr instanceof Error ? bakErr.stack || bakErr.message : String(bakErr)}`,
      );
      return null;
    }
  };

  const mainExists = fsOps.existsSync(dbPath);
  if (!mainExists) {
    const recovered = await tryLoadBackup();
    if (recovered) {
      opts.onLog?.(
        `Main DB missing at ${dbPath}; recovered cleanly from ${bakPath}`,
      );
      await writeFileAtomicWithFsync(dbPath, recovered.buffer, {
        fsOps,
        retryDelaysMs,
        sleep,
      });
      return {
        db: recovered.db,
        source: "backup",
        readOnlyFallback: false,
        corruptBackupPath: null,
      };
    }
    return {
      db: new SQL.Database(),
      source: "fresh",
      readOnlyFallback: false,
      corruptBackupPath: null,
    };
  }

  // Read main DB with bounded transient-lock retry. If reading itself fails
  // (e.g. persistent EBUSY/EPERM lock), propagate so caller enters read-only
  // fallback and NEVER overwrites the existing file on disk.
  const mainBuffer = await readFileWithRetry(dbPath, {
    retryDelaysMs,
    readFileSync: fsOps.readFileSync,
    sleep,
  });

  try {
    const validDb = openAndValidateSqlDatabase(SQL, mainBuffer);
    return {
      db: validDb,
      source: "main",
      readOnlyFallback: false,
      corruptBackupPath: null,
    };
  } catch (corruptErr) {
    opts.onLog?.(
      `DB corrupt/unreadable at ${dbPath}: ${corruptErr instanceof Error ? corruptErr.stack || corruptErr.message : String(corruptErr)}`,
    );

    let corruptBackupPath: string | null = null;
    try {
      corruptBackupPath = preserveCorruptDbFile(dbPath, fsOps, now());
      opts.onLog?.(`Preserved corrupt DB copy at ${corruptBackupPath}`);
    } catch (preserveErr) {
      opts.onLog?.(
        `Failed to preserve corrupt DB ${dbPath}; blocking writes to prevent data loss: ${preserveErr instanceof Error ? preserveErr.stack || preserveErr.message : String(preserveErr)}`,
      );
      throw preserveErr;
    }

    const recovered = await tryLoadBackup();
    if (recovered) {
      opts.onLog?.(
        `Recovered DB from ${bakPath} after preserving corrupt DB at ${corruptBackupPath}`,
      );
      await writeFileAtomicWithFsync(dbPath, recovered.buffer, {
        fsOps,
        retryDelaysMs,
        sleep,
      });
      return {
        db: recovered.db,
        source: "backup",
        readOnlyFallback: false,
        corruptBackupPath,
      };
    }

    // If the corrupt original is still sitting at dbPath (unlink failed),
    // do not allow saveDatabase() to overwrite it.
    const originalStillAtDbPath =
      fsOps.existsSync(dbPath) && fsOps.statSync(dbPath).size > 0;
    return {
      db: new SQL.Database(),
      source: "fresh-after-corrupt",
      readOnlyFallback: originalStillAtDbPath,
      corruptBackupPath,
    };
  }
}

export function isNonEmptyDatabaseInstance(db: any): boolean {
  if (!db) return false;
  const tables = ["sessions", "chapters", "laps", "distractions", "app_settings"];
  for (const table of tables) {
    try {
      const res = db.exec(`SELECT 1 FROM ${table} LIMIT 1`);
      if (Array.isArray(res) && res.length > 0 && res[0].values?.length > 0) {
        return true;
      }
    } catch {
      // table may not exist yet
    }
  }
  return false;
}

export interface SaveDatabaseResult {
  saved: boolean;
  blocked: boolean;
  backupUpdated: boolean;
  reason?: string;
}

export function saveDatabaseSafe(opts: {
  db: any;
  dbPath: string;
  dbInitFailed: boolean;
  dbReadOnlyFallback: boolean;
  fsOps?: DbFsOps;
}): SaveDatabaseResult {
  const { db, dbPath, dbInitFailed, dbReadOnlyFallback } = opts;
  const fsOps = opts.fsOps ?? defaultDbFsOps;

  if (!db) {
    return {
      saved: false,
      blocked: true,
      backupUpdated: false,
      reason: "no-db-instance",
    };
  }
  if (dbInitFailed || dbReadOnlyFallback) {
    return {
      saved: false,
      blocked: true,
      backupUpdated: false,
      reason: dbInitFailed ? "db-init-failed" : "db-read-only-fallback",
    };
  }

  const data = Buffer.from(db.export());
  if (!hasValidSqliteHeader(data)) {
    throw new Error("Refusing to write invalid SQLite export buffer");
  }

  writeFileAtomicWithFsyncSync(dbPath, data, fsOps);

  let backupUpdated = false;
  if (isNonEmptyDatabaseInstance(db)) {
    try {
      writeFileAtomicWithFsyncSync(`${dbPath}.bak`, data, fsOps);
      backupUpdated = true;
    } catch {
      // Non-fatal: primary DB was already safely fsynced and written
    }
  }

  return {
    saved: true,
    blocked: false,
    backupUpdated,
  };
}

export function hasNonEmptyFileOnDisk(
  filePath: string,
  fsOps: Pick<DbFsOps, "existsSync" | "statSync"> = defaultDbFsOps,
): boolean {
  try {
    return fsOps.existsSync(filePath) && fsOps.statSync(filePath).size > 0;
  } catch {
    return false;
  }
}
