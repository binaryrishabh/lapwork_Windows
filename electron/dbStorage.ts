import fs from "fs";
import path from "path";

export const SQLITE_HEADER_MAGIC = Buffer.from("SQLite format 3\0", "ascii");
export const MIN_SQLITE_FILE_BYTES = 100;
export const DEFAULT_STARTUP_RETRY_DELAYS_MS = [150, 300, 500, 750, 1000];
export const DEFAULT_WRITE_RETRY_DELAYS_MS = [50, 150, 300];
export const MIRROR_BACKUP_ENABLED_SETTING = "mirror_backup_enabled";
export const MIRROR_BACKUP_DIR_SETTING = "mirror_backup_dir";
export const MIRROR_LATEST_FILENAME = "lapwork-latest.db";
export const MIRROR_RETENTION_DAYS = 14;
export const MIRROR_HIGH_VALUE_MIN_INTERVAL_MS = 10_000;
export const MIRROR_ROUTINE_MIN_INTERVAL_MS = 15 * 60 * 1000;
export const DEFAULT_GOOGLE_DRIVE_ROOT = "G:\\My Drive";
const IST_OFFSET_MS = 330 * 60 * 1000;
const MIRROR_SNAPSHOT_FILE_RE = /^lapwork-(\d{4}-\d{2}-\d{2})\.db$/;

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
    const integrityRes = candidate.exec("PRAGMA integrity_check(1);");
    const integrityVal = String(
      integrityRes?.[0]?.values?.[0]?.[0] ?? "",
    ).trim().toLowerCase();
    if (integrityVal !== "ok") {
      throw new Error(
        `SQLite integrity_check failed: ${integrityVal || "empty"}`,
      );
    }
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
  | "mirror"
  | "fresh"
  | "fresh-after-corrupt";

export interface LoadOrRecoverResult {
  db: any;
  source: DbLoadSource;
  readOnlyFallback: boolean;
  corruptBackupPath: string | null;
  recoveredFromPath?: string | null;
}

export function formatIstDateKey(nowMs: number = Date.now()): string {
  const d = new Date(nowMs + IST_OFFSET_MS);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseDateKeyUtcMs(dateKey: string): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

export function isGoogleDriveAvailable(
  googleDriveRoot: string = DEFAULT_GOOGLE_DRIVE_ROOT,
  existsSync: (p: string) => boolean = fs.existsSync,
): boolean {
  try {
    return Boolean(googleDriveRoot && existsSync(googleDriveRoot));
  } catch {
    return false;
  }
}

export function resolveDefaultMirrorBackupDir(opts?: {
  googleDriveRoot?: string;
  documentsDir?: string;
  existsSync?: (p: string) => boolean;
}): string {
  const driveRoot = opts?.googleDriveRoot ?? DEFAULT_GOOGLE_DRIVE_ROOT;
  const existsSync = opts?.existsSync ?? fs.existsSync;
  if (isGoogleDriveAvailable(driveRoot, existsSync)) {
    return path.join(driveRoot, "Lapwork-Backups");
  }
  const docs = opts?.documentsDir?.trim() || process.env.USERPROFILE || ".";
  return path.join(docs, "Lapwork-Backups");
}

export interface MirrorSnapshotEntry {
  dateKey: string;
  fileName: string;
  fullPath: string;
}

export function listMirrorSnapshots(
  mirrorDir: string,
  readdirSync: (p: string) => string[] = fs.readdirSync,
): MirrorSnapshotEntry[] {
  if (!mirrorDir) return [];
  try {
    const entries = readdirSync(mirrorDir);
    const matches: MirrorSnapshotEntry[] = [];
    for (const fileName of entries) {
      const m = MIRROR_SNAPSHOT_FILE_RE.exec(fileName);
      if (!m) continue;
      matches.push({
        dateKey: m[1],
        fileName,
        fullPath: path.join(mirrorDir, fileName),
      });
    }
    matches.sort((a, b) => b.dateKey.localeCompare(a.dateKey));
    return matches;
  } catch {
    return [];
  }
}

export function pruneOldMirrorSnapshots(
  mirrorDir: string,
  nowMs: number = Date.now(),
  retentionDays: number = MIRROR_RETENTION_DAYS,
  opts?: {
    readdirSync?: (p: string) => string[];
    unlinkSync?: (p: string) => void;
  },
): string[] {
  const readdirSync = opts?.readdirSync ?? fs.readdirSync;
  const unlinkSync = opts?.unlinkSync ?? fs.unlinkSync;
  const todayIst = formatIstDateKey(nowMs);
  const todayUtcMs = parseDateKeyUtcMs(todayIst);
  const snapshots = listMirrorSnapshots(mirrorDir, readdirSync);
  const pruned: string[] = [];

  for (const snap of snapshots) {
    const snapUtcMs = parseDateKeyUtcMs(snap.dateKey);
    if (!Number.isFinite(snapUtcMs)) continue;
    const ageDays = Math.floor((todayUtcMs - snapUtcMs) / 86_400_000);
    if (ageDays > retentionDays) {
      try {
        unlinkSync(snap.fullPath);
        pruned.push(snap.fileName);
      } catch {
        // ignore locked/synced file prune errors cleanly
      }
    }
  }
  return pruned;
}

export interface MirrorWriteResult {
  ok: boolean;
  mirrorDir: string;
  latestPath: string;
  dailyPath: string;
  snapshotCount: number;
  lastBackupAt: string | null;
  prunedFiles: string[];
  error?: string;
}

function buildMirrorPaths(mirrorDir: string, nowMs: number) {
  const todayIst = formatIstDateKey(nowMs);
  return {
    latestPath: path.join(mirrorDir, MIRROR_LATEST_FILENAME),
    dailyPath: path.join(mirrorDir, `lapwork-${todayIst}.db`),
  };
}

export async function writeMirrorBackup(opts: {
  data: Uint8Array;
  mirrorDir: string;
  nowMs?: number;
  retentionDays?: number;
  fsOps?: DbFsOps;
  mkdirSync?: (p: string, options: { recursive: boolean }) => void;
  readdirSync?: (p: string) => string[];
}): Promise<MirrorWriteResult> {
  const nowMs = opts.nowMs ?? Date.now();
  const fsOps = opts.fsOps ?? defaultDbFsOps;
  const mkdirSync = opts.mkdirSync ?? fs.mkdirSync;
  const readdirSync = opts.readdirSync ?? fs.readdirSync;
  const { latestPath, dailyPath } = buildMirrorPaths(opts.mirrorDir, nowMs);

  try {
    if (!hasValidSqliteHeader(opts.data)) {
      return {
        ok: false,
        mirrorDir: opts.mirrorDir,
        latestPath,
        dailyPath,
        snapshotCount: listMirrorSnapshots(opts.mirrorDir, readdirSync).length,
        lastBackupAt: null,
        prunedFiles: [],
        error: "Invalid SQLite buffer",
      };
    }
    mkdirSync(opts.mirrorDir, { recursive: true });
    await writeFileAtomicWithFsync(latestPath, opts.data, { fsOps });
    await writeFileAtomicWithFsync(dailyPath, opts.data, { fsOps });
    const prunedFiles = pruneOldMirrorSnapshots(
      opts.mirrorDir,
      nowMs,
      opts.retentionDays ?? MIRROR_RETENTION_DAYS,
      { readdirSync, unlinkSync: fsOps.unlinkSync },
    );
    const snapshotCount = listMirrorSnapshots(opts.mirrorDir, readdirSync).length;
    return {
      ok: true,
      mirrorDir: opts.mirrorDir,
      latestPath,
      dailyPath,
      snapshotCount,
      lastBackupAt: new Date(nowMs).toISOString(),
      prunedFiles,
    };
  } catch (err) {
    return {
      ok: false,
      mirrorDir: opts.mirrorDir,
      latestPath,
      dailyPath,
      snapshotCount: listMirrorSnapshots(opts.mirrorDir, readdirSync).length,
      lastBackupAt: null,
      prunedFiles: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export function writeMirrorBackupSync(opts: {
  data: Uint8Array;
  mirrorDir: string;
  nowMs?: number;
  retentionDays?: number;
  fsOps?: DbFsOps;
  mkdirSync?: (p: string, options: { recursive: boolean }) => void;
  readdirSync?: (p: string) => string[];
}): MirrorWriteResult {
  const nowMs = opts.nowMs ?? Date.now();
  const fsOps = opts.fsOps ?? defaultDbFsOps;
  const mkdirSync = opts.mkdirSync ?? fs.mkdirSync;
  const readdirSync = opts.readdirSync ?? fs.readdirSync;
  const { latestPath, dailyPath } = buildMirrorPaths(opts.mirrorDir, nowMs);

  try {
    if (!hasValidSqliteHeader(opts.data)) {
      return {
        ok: false,
        mirrorDir: opts.mirrorDir,
        latestPath,
        dailyPath,
        snapshotCount: listMirrorSnapshots(opts.mirrorDir, readdirSync).length,
        lastBackupAt: null,
        prunedFiles: [],
        error: "Invalid SQLite buffer",
      };
    }
    mkdirSync(opts.mirrorDir, { recursive: true });
    writeFileAtomicWithFsyncSync(latestPath, opts.data, fsOps);
    writeFileAtomicWithFsyncSync(dailyPath, opts.data, fsOps);
    const prunedFiles = pruneOldMirrorSnapshots(
      opts.mirrorDir,
      nowMs,
      opts.retentionDays ?? MIRROR_RETENTION_DAYS,
      { readdirSync, unlinkSync: fsOps.unlinkSync },
    );
    const snapshotCount = listMirrorSnapshots(opts.mirrorDir, readdirSync).length;
    return {
      ok: true,
      mirrorDir: opts.mirrorDir,
      latestPath,
      dailyPath,
      snapshotCount,
      lastBackupAt: new Date(nowMs).toISOString(),
      prunedFiles,
    };
  } catch (err) {
    return {
      ok: false,
      mirrorDir: opts.mirrorDir,
      latestPath,
      dailyPath,
      snapshotCount: listMirrorSnapshots(opts.mirrorDir, readdirSync).length,
      lastBackupAt: null,
      prunedFiles: [],
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function loadOrRecoverDatabase(opts: {
  SQL: any;
  dbPath: string;
  mirrorDir?: string | null;
  mirrorDirs?: string[];
  retryDelaysMs?: number[];
  fsOps?: DbFsOps;
  readdirSync?: (p: string) => string[];
  sleep?: (ms: number) => Promise<void>;
  onLog?: (msg: string) => void;
  now?: () => number;
}): Promise<LoadOrRecoverResult> {
  const { SQL, dbPath } = opts;
  const fsOps = opts.fsOps ?? defaultDbFsOps;
  const readdirSync = opts.readdirSync ?? fs.readdirSync;
  const retryDelaysMs = opts.retryDelaysMs ?? DEFAULT_STARTUP_RETRY_DELAYS_MS;
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const bakPath = `${dbPath}.bak`;

  const candidateMirrorDirs: string[] = [];
  for (const rawDir of [opts.mirrorDir, ...(opts.mirrorDirs || [])]) {
    const clean = typeof rawDir === "string" ? rawDir.trim() : "";
    if (clean && !candidateMirrorDirs.includes(clean)) {
      candidateMirrorDirs.push(clean);
    }
  }

  const tryValidatePath = async (
    filePath: string,
    label: string,
  ): Promise<{ db: any; buffer: Buffer; sourcePath: string } | null> => {
    if (!fsOps.existsSync(filePath)) return null;
    try {
      const buf = await readFileWithRetry(filePath, {
        retryDelaysMs,
        readFileSync: fsOps.readFileSync,
        sleep,
      });
      const validDb = openAndValidateSqlDatabase(SQL, buf);
      return { db: validDb, buffer: buf, sourcePath: filePath };
    } catch (err) {
      opts.onLog?.(
        `${label} (${filePath}) unreadable/invalid: ${err instanceof Error ? err.stack || err.message : String(err)}`,
      );
      return null;
    }
  };

  const tryLoadTier2OrTier3 = async (): Promise<{
    db: any;
    buffer: Buffer;
    tierSource: "backup" | "mirror";
    recoveredFromPath: string;
  } | null> => {
    // Tier 2: Local .bak
    const bak = await tryValidatePath(bakPath, "Backup DB");
    if (bak) {
      return {
        db: bak.db,
        buffer: bak.buffer,
        tierSource: "backup",
        recoveredFromPath: bak.sourcePath,
      };
    }

    // Tier 3: Mirror dir (<mirrorDir>\lapwork-latest.db then newest lapwork-YYYY-MM-DD.db)
    for (const dir of candidateMirrorDirs) {
      const latestPath = path.join(dir, MIRROR_LATEST_FILENAME);
      const latest = await tryValidatePath(latestPath, "Mirror latest DB");
      if (latest) {
        return {
          db: latest.db,
          buffer: latest.buffer,
          tierSource: "mirror",
          recoveredFromPath: latest.sourcePath,
        };
      }
      const snapshots = listMirrorSnapshots(dir, readdirSync);
      for (const snap of snapshots) {
        const snapValid = await tryValidatePath(
          snap.fullPath,
          `Mirror snapshot (${snap.dateKey})`,
        );
        if (snapValid) {
          return {
            db: snapValid.db,
            buffer: snapValid.buffer,
            tierSource: "mirror",
            recoveredFromPath: snapValid.sourcePath,
          };
        }
      }
    }

    return null;
  };

  const healPrimaryAndBak = async (buffer: Buffer) => {
    await writeFileAtomicWithFsync(dbPath, buffer, {
      fsOps,
      retryDelaysMs,
      sleep,
    });
    try {
      await writeFileAtomicWithFsync(bakPath, buffer, {
        fsOps,
        retryDelaysMs,
        sleep,
      });
    } catch {
      // Primary is already safely healed
    }
  };

  const mainExists = fsOps.existsSync(dbPath);
  if (!mainExists) {
    const recovered = await tryLoadTier2OrTier3();
    if (recovered) {
      opts.onLog?.(
        `Main DB missing at ${dbPath}; recovered cleanly from ${recovered.tierSource} (${recovered.recoveredFromPath})`,
      );
      await healPrimaryAndBak(recovered.buffer);
      return {
        db: recovered.db,
        source: recovered.tierSource,
        readOnlyFallback: false,
        corruptBackupPath: null,
        recoveredFromPath: recovered.recoveredFromPath,
      };
    }
    return {
      db: new SQL.Database(),
      source: "fresh",
      readOnlyFallback: false,
      corruptBackupPath: null,
      recoveredFromPath: null,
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
      recoveredFromPath: dbPath,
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

    const recovered = await tryLoadTier2OrTier3();
    if (recovered) {
      opts.onLog?.(
        `Recovered DB from ${recovered.tierSource} (${recovered.recoveredFromPath}) after preserving corrupt DB at ${corruptBackupPath}`,
      );
      await healPrimaryAndBak(recovered.buffer);
      return {
        db: recovered.db,
        source: recovered.tierSource,
        readOnlyFallback: false,
        corruptBackupPath,
        recoveredFromPath: recovered.recoveredFromPath,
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
      recoveredFromPath: null,
    };
  }
}

export type MirrorSavePriority = "high-value" | "routine" | "boot" | "quit";

export class MirrorBackupScheduler {
  private lastSuccessAtMs = 0;
  private hasPending = false;
  private latestData: Uint8Array | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private timerDueAtMs = 0;
  private inFlight: Promise<MirrorWriteResult | null> | null = null;
  private lastResult: MirrorWriteResult | null = null;

  constructor(
    private readonly getConfig: () => { enabled: boolean; mirrorDir: string },
    private readonly onResult?: (res: MirrorWriteResult) => void,
    private readonly nowFn: () => number = () => Date.now(),
  ) {}

  public getLastResult(): MirrorWriteResult | null {
    return this.lastResult;
  }

  public getLastSuccessAtMs(): number {
    return this.lastSuccessAtMs;
  }

  public hasPendingMirror(): boolean {
    return this.hasPending;
  }

  public clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
      this.timerDueAtMs = 0;
    }
  }

  public notifySaved(
    priority: MirrorSavePriority,
    data: Uint8Array,
    isNonEmpty: boolean,
  ): void {
    const cfg = this.getConfig();
    if (!cfg.enabled || !cfg.mirrorDir || !isNonEmpty) return;

    this.latestData = data;
    this.hasPending = true;
    const now = this.nowFn();

    if (priority === "quit") {
      this.clearTimer();
      const res = writeMirrorBackupSync({
        data,
        mirrorDir: cfg.mirrorDir,
        nowMs: now,
      });
      this.recordResult(res, now);
      return;
    }

    if (priority === "boot") {
      if (this.lastSuccessAtMs === 0) {
        this.clearTimer();
        void this.flushAsyncNow();
      }
      return;
    }

    const minIntervalMs =
      priority === "high-value"
        ? MIRROR_HIGH_VALUE_MIN_INTERVAL_MS
        : MIRROR_ROUTINE_MIN_INTERVAL_MS;
    const elapsed = this.lastSuccessAtMs > 0 ? now - this.lastSuccessAtMs : minIntervalMs;

    if (elapsed >= minIntervalMs && !this.inFlight) {
      this.clearTimer();
      void this.flushAsyncNow();
      return;
    }

    const waitMs = Math.max(50, minIntervalMs - Math.max(0, elapsed));
    const desiredDueAt = now + waitMs;
    if (this.timer === null || desiredDueAt < this.timerDueAtMs) {
      this.clearTimer();
      this.timerDueAtMs = desiredDueAt;
      this.timer = setTimeout(() => {
        this.timer = null;
        this.timerDueAtMs = 0;
        void this.flushAsyncNow();
      }, waitMs);
    }
  }

  public async flushAsyncNow(overrideData?: Uint8Array): Promise<MirrorWriteResult | null> {
    if (overrideData) {
      this.latestData = overrideData;
      this.hasPending = true;
    }
    if (this.inFlight) {
      return this.inFlight;
    }
    const cfg = this.getConfig();
    const payload = this.latestData;
    if (!cfg.mirrorDir || !payload) {
      return null;
    }
    const now = this.nowFn();
    const run = writeMirrorBackup({
      data: payload,
      mirrorDir: cfg.mirrorDir,
      nowMs: now,
    }).then((res) => {
      this.recordResult(res, this.nowFn(), this.latestData === payload);
      return res;
    });
    this.inFlight = run;
    try {
      return await run;
    } finally {
      if (this.inFlight === run) {
        this.inFlight = null;
      }
    }
  }

  private recordResult(
    res: MirrorWriteResult,
    completedAtMs: number,
    clearPending = true,
  ): void {
    this.lastResult = res;
    if (res.ok) {
      this.lastSuccessAtMs = completedAtMs;
      if (clearPending) {
        this.hasPending = false;
      }
    }
    try {
      this.onResult?.(res);
    } catch {
      // ignore notification errors
    }
  }

  public dispose(): void {
    this.clearTimer();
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
  exportedData?: Uint8Array;
  isNonEmpty?: boolean;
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
  const nonEmpty = isNonEmptyDatabaseInstance(db);
  if (nonEmpty) {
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
    exportedData: data,
    isNonEmpty: nonEmpty,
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
