import {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  dialog,
  globalShortcut,
  powerMonitor,
  powerSaveBlocker,
  safeStorage,
  shell,
} from "electron";
import path from "path";
import fs from "fs";
import os from "os";
import { autoUpdater } from "electron-updater";
import {
  DEFAULT_GOOGLE_DRIVE_ROOT,
  hasNonEmptyFileOnDisk,
  isGoogleDriveAvailable,
  isNonEmptyDatabaseInstance,
  isTransientFsError,
  listMirrorSnapshots,
  loadOrRecoverDatabase,
  MIRROR_BACKUP_DIR_SETTING,
  MIRROR_BACKUP_ENABLED_SETTING,
  MIRROR_LATEST_FILENAME,
  MirrorBackupScheduler,
  type MirrorSavePriority,
  openAndValidateSqlDatabase,
  resolveDefaultMirrorBackupDir,
  resolveSqlWasmBinary,
  saveDatabaseSafe,
  writeFileAtomicWithFsyncSync,
} from "./dbStorage";
import { VoiceEngineManager } from "./voiceEngine";
import {
  deleteModel,
  deleteSileroModel,
  deleteWhisperModel,
  ensureModelReady,
  ensureSileroModelReady,
  ensureWhisperModelReady,
  getAllVoiceModelStatuses,
  getHybridRuntimeUrls,
  getModelStatus,
  startLocalModelServer,
  stopLocalModelServer,
} from "./voiceModelManager";
import {
  addGeminiApiKeyToPool,
  clearGeminiKey,
  GEMINI_KEY_SETTING,
  GEMINI_KEYS_POOL_SETTING,
  getGeminiApiKeyPool,
  getGeminiConfigStatus,
  interpretAudioWithGemini,
  removeGeminiApiKeyFromPool,
  resetGeminiKeyCooldowns,
  setGeminiConfig,
  testGeminiKey,
  type GeminiBridgeDbHooks,
  type GeminiInterpretRequest,
} from "./geminiVoiceBridge";
import {
  deletePresenceModel,
  ensurePresenceModelReady,
  getPresenceModelStatus,
  startLocalPresenceServer,
  stopLocalPresenceServer,
} from "./presenceModelManager";
import {
  IdleNudgeManager,
  type IdleNudgePayload,
} from "./idleNudgeManager";
import {
  computeStandaloneNudgeBounds,
  MINI_NUDGE_BASE_EXTRA_HEIGHT,
  resolveIdleNudgeTarget,
  STANDALONE_NUDGE_HEIGHT,
  STANDALONE_NUDGE_SNOOZE_HEIGHT,
  STANDALONE_NUDGE_WIDTH,
} from "./idleNudgeMath";
import {
  synthesizeNeuralTts,
  type NeuralTtsSynthRequest,
} from "./neuralTtsService";
import {
  decideVoiceWakeWindowAction,
} from "./voiceWakeActivation";
import {
  STAGING_ENABLED_SETTING,
  STAGING_PUSH_EMPTY_DAYS_SETTING,
  STAGING_PUSH_TIME_SETTING,
  STAGING_SECRET_SETTING,
  STAGING_WEBHOOK_URL_SETTING,
  StagingSyncScheduler,
  type StagingPushLogRow,
} from "./stagingSyncScheduler";
import {
  clampFloatingBounds,
  computeDockedBounds,
  MINI_COLLAPSED_HEIGHT,
  MINI_EXPANDED_HEIGHT,
  MINI_EXPANDED_WIDTH,
  MINI_FLOAT_MAX_HEIGHT,
  MINI_FLOAT_MAX_WIDTH,
  MINI_FLOAT_MIN_HEIGHT,
  MINI_FLOAT_MIN_WIDTH,
  parseMiniDockEdge,
  parseMiniDockedY,
  parseMiniDockMode,
  parseMiniFloatBounds,
  resolveDragDropDockState,
  resolveDragMoveBounds,
  type MiniBounds,
  type MiniDockEdge,
  type MiniDockMode,
  type MiniDockPrefs,
} from "./miniDockMath";
import { WindowModeStateMachine } from "./windowModeState";

let stagingSyncScheduler: StagingSyncScheduler | null = null;
let lastMirrorFailureLogAtMs = 0;

function getMirrorSidecarPath(): string {
  try {
    return path.join(app.getPath("userData"), "mirror-backup-config.json");
  } catch {
    return path.join(os.tmpdir(), "lapwork-mirror-backup-config.json");
  }
}

function readMirrorSidecar(): { enabled?: boolean; dir?: string } {
  try {
    const p = getMirrorSidecarPath();
    if (!fs.existsSync(p)) return {};
    const parsed = JSON.parse(fs.readFileSync(p, "utf-8"));
    return {
      enabled: typeof parsed?.enabled === "boolean" ? parsed.enabled : undefined,
      dir: typeof parsed?.dir === "string" ? parsed.dir.trim() : undefined,
    };
  } catch {
    return {};
  }
}

function writeMirrorSidecar(cfg: { enabled: boolean; dir: string }): void {
  try {
    const p = getMirrorSidecarPath();
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, JSON.stringify(cfg), "utf-8");
  } catch {
    // non-fatal
  }
}

function resolveDefaultMirrorDirForRuntime(): string {
  if (!app.isPackaged) {
    // Keep dev runs strictly isolated from Rishabh's live G:\My Drive\Lapwork-Backups
    try {
      return path.join(app.getPath("userData"), "Lapwork-Backups");
    } catch {
      return path.join(os.tmpdir(), "Lapwork-Backups-Dev");
    }
  }
  let docsDir = "";
  try {
    docsDir = app.getPath("documents");
  } catch {
    docsDir = "";
  }
  return resolveDefaultMirrorBackupDir({ documentsDir: docsDir });
}

function getDbSettingRaw(key: string): string | null {
  if (!db) return null;
  let stmt: any = null;
  try {
    stmt = db.prepare("SELECT value FROM app_settings WHERE key = ?");
    stmt.bind([key]);
    if (stmt.step()) {
      const row = stmt.getAsObject();
      return typeof row.value === "string" ? row.value : String(row.value ?? "");
    }
    return null;
  } catch {
    return null;
  } finally {
    if (stmt) stmt.free();
  }
}

function resolveActiveMirrorBackupConfig(): {
  enabled: boolean;
  mirrorDir: string;
  defaultDir: string;
  customDir: string;
  isGoogleDriveDetected: boolean;
} {
  const defaultDir = resolveDefaultMirrorDirForRuntime();
  const sidecar = readMirrorSidecar();
  const dbEnabled = getDbSettingRaw(MIRROR_BACKUP_ENABLED_SETTING);
  const dbDir = getDbSettingRaw(MIRROR_BACKUP_DIR_SETTING);

  const enabled =
    dbEnabled !== null
      ? dbEnabled !== "false"
      : sidecar.enabled !== undefined
        ? sidecar.enabled
        : true;
  const customDir =
    dbDir !== null
      ? dbDir.trim()
      : sidecar.dir
        ? sidecar.dir.trim()
        : "";
  const mirrorDir = customDir || defaultDir;

  return {
    enabled,
    mirrorDir,
    defaultDir,
    customDir,
    isGoogleDriveDetected: isGoogleDriveAvailable(DEFAULT_GOOGLE_DRIVE_ROOT),
  };
}

function buildMirrorStatusSnapshot() {
  const cfg = resolveActiveMirrorBackupConfig();
  const latestPath = path.join(cfg.mirrorDir, MIRROR_LATEST_FILENAME);
  const snapshots = listMirrorSnapshots(cfg.mirrorDir);
  let latestExists = false;
  let latestSizeBytes = 0;
  let latestMtimeIso: string | null = null;
  try {
    if (fs.existsSync(latestPath)) {
      const st = fs.statSync(latestPath);
      if (st.isFile() && st.size > 0) {
        latestExists = true;
        latestSizeBytes = st.size;
        latestMtimeIso = st.mtime.toISOString();
      }
    }
  } catch {
    // ignore
  }
  const lastRes = mirrorBackupScheduler.getLastResult();
  const lastSuccessMs = mirrorBackupScheduler.getLastSuccessAtMs();
  const lastBackupAt =
    lastSuccessMs > 0
      ? new Date(lastSuccessMs).toISOString()
      : latestMtimeIso;

  return {
    enabled: cfg.enabled,
    dir: cfg.mirrorDir,
    defaultDir: cfg.defaultDir,
    customDir: cfg.customDir,
    isGoogleDriveDetected: cfg.isGoogleDriveDetected,
    lastBackupAt,
    lastBackupError: lastRes && !lastRes.ok ? lastRes.error || "Backup failed" : null,
    snapshotCount: snapshots.length,
    latestExists,
    latestSizeBytes,
  };
}

const mirrorBackupScheduler = new MirrorBackupScheduler(
  () => {
    const cfg = resolveActiveMirrorBackupConfig();
    return { enabled: cfg.enabled, mirrorDir: cfg.mirrorDir };
  },
  (res) => {
    if (!res.ok) {
      const now = Date.now();
      if (now - lastMirrorFailureLogAtMs > 15 * 60 * 1000) {
        lastMirrorFailureLogAtMs = now;
        writeCrashLog(`[DB-MIRROR] Mirror backup skipped/failed (${res.mirrorDir}): ${res.error || "Unknown error"}`);
      }
    }
    safeSend(mainWindow, "db:mirror-backup-status-updated", buildMirrorStatusSnapshot());
  },
);

const isHiddenVoiceLaunch =
  app.commandLine.hasSwitch("hidden") ||
  process.argv.includes("--hidden") ||
  process.argv.includes("--hidden-voice");

declare global {
  namespace Electron {
    interface App {
      isQuitting?: boolean;
    }
  }
}

function resolveLogDir(): string {
  try {
    const userData = app.getPath("userData");
    if (userData) {
      if (!fs.existsSync(userData)) {
        fs.mkdirSync(userData, { recursive: true });
      }
      return userData;
    }
  } catch {
    // ignore and fall back to temp dir
  }
  try {
    return app.getPath("temp");
  } catch {
    return os.tmpdir();
  }
}

// ===== CRASH LOGGING =====
function writeCrashLog(message: string) {
  try {
    const logDir = resolveLogDir();
    const logPath = path.join(logDir, "crash.log");
    fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${message}\n`);
  } catch {
    /* ignore */
  }
}

process.on("uncaughtException", (error) => {
  const msg = `Uncaught exception: ${error?.stack || String(error)}`;
  console.error("[MAIN]", msg);
  writeCrashLog(msg);
});

process.on("unhandledRejection", (reason) => {
  const msg = `Unhandled rejection: ${reason instanceof Error ? reason.stack : String(reason)}`;
  console.error("[MAIN]", msg);
  writeCrashLog(msg);
});

app.disableHardwareAcceleration();
app.commandLine.appendSwitch("autoplay-policy", "no-user-gesture-required");
app.commandLine.appendSwitch("disable-renderer-backgrounding");
app.commandLine.appendSwitch("disable-background-timer-throttling");
app.commandLine.appendSwitch("disable-backgrounding-occluded-windows");
app.commandLine.appendSwitch(
  "disable-features",
  "CalculateNativeWinOcclusion",
);

if (process.platform === "win32") {
  app.setAppUserModelId("com.lapwork.app");
}

const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", (_event, commandLine) => {
    const isHiddenSecond =
      Array.isArray(commandLine) &&
      (commandLine.includes("--hidden") ||
        commandLine.includes("--hidden-voice"));
    if (!isHiddenSecond) {
      bringMainWindowToFront(mainWindow);
    }
  });
}

app.on("web-contents-created", (_event, contents) => {
  if (app.isPackaged) {
    contents.on("before-input-event", (event, input) => {
      if (
        input.key === "F12" ||
        (input.control && input.shift && input.key === "I")
      ) {
        event.preventDefault();
      }
    });
  }
});

let mainWindow: BrowserWindow | null = null;
let miniWindow: BrowserWindow | null = null;
let nudgeWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let db: any = null;
let SQL: any = null;
let dbInitFailed = false;
let dbReadOnlyFallback = false;
let lastDbDiagnostics = {
  dbPath: "",
  wasmPath: "",
  searchedWasmPaths: [] as string[],
};
let isRunning = false;
let currentTimerStatus: "idle" | "running" | "paused" = "idle";
let currentOnBreak = false;
const windowModeState = new WindowModeStateMachine();
let taskbarGuardTimer: ReturnType<typeof setTimeout> | null = null;
let mainLoopWatchdog: ReturnType<typeof setInterval> | null = null;
let lastMainLoopLagDiagnosticAt = 0;

function notifyWindowVisibility(
  mode: "full" | "mini" | "taskbar" | "tray",
): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  safeSend(mainWindow, "app:window-visibility-changed", {
    mode,
    timestampMs: Date.now(),
  });
}
let closeToTrayEnabled = true;
const INK_RULE_THEME = {
  light: { canvas: "#F3F5F1", surface: "#FCFDFB", ink2: "#434E48" },
  dark: { canvas: "#131715", surface: "#1B201D", ink2: "#ACB6B0" },
} as const;
let activeWindowTheme: "light" | "dark" = "dark";
const MINI_BASE_WIDTH = MINI_EXPANDED_WIDTH;
const MINI_BASE_HEIGHT = MINI_EXPANDED_HEIGHT;
const MINI_EDGE_MARGIN = 16;

let miniDockPrefs: MiniDockPrefs = {
  mode: "docked",
  edge: "right",
  dockedY: null,
  floatBounds: null,
};
let miniDockExpanded = false;
let miniDockWideClock = false;
let miniPromptExtraHeight = 0;
let miniIsDragging = false;
let miniIsResizing = false;
let miniInternalBoundsUpdate = false;
let miniResizeEndTimer: ReturnType<typeof setTimeout> | null = null;
let miniFloatSaveTimer: ReturnType<typeof setTimeout> | null = null;
let miniMainNudgeHover = false;
let miniDragSession: {
  startCursorX: number;
  startCursorY: number;
  startWinX: number;
  startWinY: number;
  width: number;
  height: number;
} | null = null;

let mainWindowUnresponsive = false;
let mainWindowLastUnresponsiveAt = 0;
let rendererVoiceStateSummary = "off";

function getAppMetricsSummary(): Array<{
  pid: number;
  type: string;
  cpu: number;
  workingSetMb: number;
}> {
  try {
    return app.getAppMetrics().map((m) => ({
      pid: m.pid,
      type: m.type,
      cpu: Math.round((m.cpu?.percentCPUUsage || 0) * 10) / 10,
      workingSetMb: Math.round((m.memory?.workingSetSize || 0) / 1024),
    }));
  } catch {
    return [];
  }
}

export interface MiniDockStatePayload {
  mode: MiniDockMode;
  edge: MiniDockEdge;
  expanded: boolean;
  dockedY: number | null;
  floatBounds: MiniBounds | null;
  promptActive: boolean;
}

async function writeFreezeDiagnostic(
  eventName: string,
  extra?: Record<string, unknown>,
): Promise<void> {
  try {
    const logDir = resolveLogDir();
    const logPath = path.join(logDir, "freeze-diagnostics.log");
    let memInfo: unknown = null;
    try {
      memInfo = await process.getProcessMemoryInfo();
    } catch {
      memInfo = null;
    }
    const miniVisible = Boolean(
      miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible(),
    );
    const entry = {
      ts: new Date().toISOString(),
      event: eventName,
      mode: currentTimerStatus,
      onBreak: currentOnBreak,
      voice: rendererVoiceStateSummary,
      mini: {
        visible: miniVisible,
        dockMode: miniDockPrefs.mode,
        dockEdge: miniDockPrefs.edge,
        expanded: miniDockExpanded,
      },
      windowMode: windowModeState.getSnapshot(),
      memInfo,
      appMetrics: getAppMetricsSummary(),
      ...(extra ? { extra } : {}),
    };
    fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`);
    const raw = fs.readFileSync(logPath, "utf8");
    const lines = raw.split(/\r?\n/).filter(Boolean);
    if (lines.length > 200) {
      fs.writeFileSync(logPath, `${lines.slice(-200).join("\n")}\n`, "utf8");
    }
  } catch {
    /* ignore diagnostic errors */
  }
}

function getMiniDisplay(): Electron.Display {
  try {
    if (miniWindow && !miniWindow.isDestroyed()) {
      return screen.getDisplayMatching(miniWindow.getBounds());
    }
    if (mainWindow && !mainWindow.isDestroyed()) {
      return screen.getDisplayMatching(mainWindow.getBounds());
    }
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  } catch {
    return screen.getPrimaryDisplay();
  }
}

function saveMiniDockPrefsToDb(prefs: MiniDockPrefs, immediate = false): void {
  const persist = () => {
    try {
      if (!db) return;
      const nowIso = new Date().toISOString();
      db.run(
        "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
        ["mini_dock_mode", prefs.mode, nowIso],
      );
      db.run(
        "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
        ["mini_dock_edge", prefs.edge, nowIso],
      );
      db.run(
        "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
        [
          "mini_dock_y",
          prefs.dockedY === null ? "" : String(Math.round(prefs.dockedY)),
          nowIso,
        ],
      );
      db.run(
        "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
        [
          "mini_float_bounds",
          prefs.floatBounds ? JSON.stringify(prefs.floatBounds) : "",
          nowIso,
        ],
      );
      saveDatabase();
    } catch {}
  };

  if (miniFloatSaveTimer !== null) {
    clearTimeout(miniFloatSaveTimer);
    miniFloatSaveTimer = null;
  }
  if (immediate) {
    persist();
  } else {
    miniFloatSaveTimer = setTimeout(() => {
      miniFloatSaveTimer = null;
      persist();
    }, 300);
  }
}

function isMiniPromptCurrentlyActive(): boolean {
  return (
    miniPromptExtraHeight > 0 ||
    (latestNudgePayload.active && idleNudgeManager.getActiveTarget() === "mini")
  );
}

function getMiniDockStatePayload(): MiniDockStatePayload {
  const promptActive = isMiniPromptCurrentlyActive();
  const expanded =
    miniDockPrefs.mode === "floating" || miniDockExpanded || promptActive;
  return {
    mode: miniDockPrefs.mode,
    edge: miniDockPrefs.edge,
    expanded,
    dockedY: miniDockPrefs.dockedY,
    floatBounds: miniDockPrefs.floatBounds,
    promptActive,
  };
}

function broadcastMiniDockState(): void {
  safeSend(miniWindow, "mini:dock-state", getMiniDockStatePayload());
}

function applyMiniLayout(): void {
  if (!miniWindow || miniWindow.isDestroyed()) return;
  if (miniIsDragging || miniIsResizing) {
    broadcastMiniDockState();
    return;
  }
  const disp = getMiniDisplay();
  const promptActive = isMiniPromptCurrentlyActive();
  const effectiveExtra = promptActive
    ? Math.max(64, Math.min(180, Math.round(miniPromptExtraHeight || MINI_NUDGE_BASE_EXTRA_HEIGHT)))
    : 0;
  const effectiveExpanded =
    miniDockPrefs.mode === "floating" || miniDockExpanded || promptActive;

  miniInternalBoundsUpdate = true;
  try {
    if (miniDockPrefs.mode === "docked") {
      const bounds = computeDockedBounds({
        workArea: disp.workArea,
        edge: miniDockPrefs.edge,
        dockedY: miniDockPrefs.dockedY,
        expanded: effectiveExpanded,
        wideClock: miniDockWideClock,
        promptExtraHeight: effectiveExtra,
      });
      if (miniWindow.isResizable()) {
        miniWindow.setResizable(false);
      }
      miniWindow.setMinimumSize(1, 1);
      miniWindow.setMaximumSize(4000, 4000);
      miniWindow.setBounds(bounds);
      miniWindow.setMinimumSize(bounds.width, bounds.height);
      miniWindow.setMaximumSize(bounds.width, bounds.height);
    } else {
      const bounds = clampFloatingBounds(
        miniDockPrefs.floatBounds,
        disp.workArea,
        effectiveExtra,
      );
      const minW = Math.min(MINI_FLOAT_MIN_WIDTH, disp.workArea.width);
      const minH = Math.min(
        MINI_FLOAT_MIN_HEIGHT + effectiveExtra,
        disp.workArea.height,
      );
      const maxW = Math.min(MINI_FLOAT_MAX_WIDTH, disp.workArea.width);
      const maxH = Math.min(
        MINI_FLOAT_MAX_HEIGHT + effectiveExtra,
        disp.workArea.height,
      );
      miniWindow.setMinimumSize(1, 1);
      miniWindow.setMaximumSize(4000, 4000);
      miniWindow.setBounds(bounds);
      miniWindow.setMinimumSize(minW, minH);
      miniWindow.setMaximumSize(Math.max(minW, maxW), Math.max(minH, maxH));
      if (!miniWindow.isResizable()) {
        miniWindow.setResizable(true);
      }
    }
  } catch {
    /* ignore transient disposal errors */
  } finally {
    setImmediate(() => {
      miniInternalBoundsUpdate = false;
    });
  }
  broadcastMiniDockState();
}

function applyWindowThemeColors(theme: "light" | "dark"): void {
  activeWindowTheme = theme;
  const c = INK_RULE_THEME[theme];
  if (mainWindow && !mainWindow.isDestroyed()) {
    try {
      mainWindow.setBackgroundColor(c.canvas);
      if (process.platform === "win32") {
        mainWindow.setTitleBarOverlay({
          color: c.canvas,
          symbolColor: c.ink2,
          height: 48,
        });
      }
    } catch {}
  }
  if (miniWindow && !miniWindow.isDestroyed()) {
    try {
      miniWindow.setBackgroundColor(c.surface);
    } catch {}
  }
  if (nudgeWindow && !nudgeWindow.isDestroyed()) {
    try {
      nudgeWindow.setBackgroundColor(c.surface);
      safeSend(nudgeWindow, "nudge:state", {
        ...latestStandaloneNudgePayload,
        theme,
      });
    } catch {}
  }
}

function resizeMiniPromptHeight(expanded: boolean, extraHeight = 80): boolean {
  try {
    if (!expanded) {
      miniPromptExtraHeight = 0;
    } else {
      miniPromptExtraHeight = Math.max(
        48,
        Math.min(180, Math.round(extraHeight || 88)),
      );
    }
    if (miniWindow && !miniWindow.isDestroyed()) {
      applyMiniLayout();
    }
    return true;
  } catch {
    return false;
  }
}
let shownTrayStandbyBalloon = false;
let isInstallingUpdate = false;
let isManualUpdateCheck = false;
let isDownloadingUpdate = false;
let currentUpdateStatus:
  | "idle"
  | "checking"
  | "available"
  | "downloading"
  | "ready"
  | "up-to-date"
  | "error" = "idle";
let activeDownloadInfo: { version: string; releaseNotes?: string } | null = null;
let lastDownloadPercent = 0;
let downloadedUpdateInfo: { version: string; releaseNotes?: string } | null =
  null;
let updateStartupTimer: NodeJS.Timeout | null = null;
let updateInterval: NodeJS.Timeout | null = null;

function isNewerUpdateVersion(
  candidate: string | undefined,
  baseline: string | undefined,
): boolean {
  if (!candidate || !baseline) return false;
  const parse = (raw: string) => {
    const cleaned = raw.trim().replace(/^v/i, "");
    const [core, pre = ""] = cleaned.split("-", 2);
    const parts = core.split(".").map((n) => Number.parseInt(n, 10));
    if (parts.length < 3 || parts.some((n) => !Number.isFinite(n) || n < 0)) {
      return null;
    }
    return { major: parts[0], minor: parts[1], patch: parts[2], pre };
  };
  const a = parse(candidate);
  const b = parse(baseline);
  if (!a || !b) return false;
  if (a.major !== b.major) return a.major > b.major;
  if (a.minor !== b.minor) return a.minor > b.minor;
  if (a.patch !== b.patch) return a.patch > b.patch;
  if (a.pre === "" && b.pre !== "") return true;
  if (a.pre !== "" && b.pre === "") return false;
  return a.pre > b.pre;
}

function formatReleaseNotes(notes: unknown): string | undefined {
  if (typeof notes === "string") {
    const trimmed = notes.trim();
    return trimmed || undefined;
  }
  if (Array.isArray(notes)) {
    const joined = notes
      .map((entry) =>
        entry && typeof entry === "object" && "note" in entry
          ? String((entry as { note?: unknown }).note ?? "").trim()
          : "",
      )
      .filter(Boolean)
      .join("\n");
    return joined || undefined;
  }
  return undefined;
}

function safeSend(
  win: BrowserWindow | null | undefined,
  channel: string,
  ...args: any[]
) {
  try {
    if (
      win === mainWindow &&
      mainWindowUnresponsive &&
      channel !== "app:window-visibility-changed"
    ) {
      return;
    }
    if (
      win &&
      !win.isDestroyed() &&
      win.webContents &&
      !win.webContents.isDestroyed()
    ) {
      win.webContents.send(channel, ...args);
    }
  } catch (e) {
    /* ignore */
  }
}

const voiceEngine = new VoiceEngineManager((event) => {
  safeSend(mainWindow, "voice:event", event);
  safeSend(miniWindow, "voice:event", event);
});

let latestNudgePayload: IdleNudgePayload = {
  active: false,
  durationMs: 0,
  idleMinutes: 0,
};

let latestMainNudgePayload: IdleNudgePayload = {
  active: false,
  durationMs: 0,
  idleMinutes: 0,
};

let latestStandaloneNudgePayload: IdleNudgePayload = {
  active: false,
  durationMs: 0,
  idleMinutes: 0,
};

let standaloneNudgeSnoozeOpen = false;

let latestMiniSnapshot: Record<string, any> | null = null;
let voicePowerSaveBlockerId: number | null = null;

function setVoicePowerSaveBlocked(enabled: boolean): boolean {
  try {
    if (enabled) {
      if (
        voicePowerSaveBlockerId === null ||
        !powerSaveBlocker.isStarted(voicePowerSaveBlockerId)
      ) {
        voicePowerSaveBlockerId = powerSaveBlocker.start(
          "prevent-app-suspension",
        );
      }
      return true;
    }
    if (voicePowerSaveBlockerId !== null) {
      if (powerSaveBlocker.isStarted(voicePowerSaveBlockerId)) {
        powerSaveBlocker.stop(voicePowerSaveBlockerId);
      }
      voicePowerSaveBlockerId = null;
    }
    return false;
  } catch {
    return false;
  }
}

let miniTopmostWatchdog: ReturnType<typeof setInterval> | null = null;
let bringFrontResetTimer: ReturnType<typeof setTimeout> | null = null;
let miniSentToBack = false;

function stopMiniTopmostWatchdog(): void {
  if (miniTopmostWatchdog !== null) {
    clearInterval(miniTopmostWatchdog);
    miniTopmostWatchdog = null;
  }
}

function enforceMiniAlwaysOnTop(
  win: BrowserWindow | null = miniWindow,
  opts?: { allowMoveTop?: boolean },
): void {
  if (
    miniSentToBack ||
    miniIsDragging ||
    miniIsResizing ||
    !win ||
    win.isDestroyed() ||
    !win.isVisible() ||
    win.isMinimized()
  ) {
    return;
  }
  try {
    if (!win.isAlwaysOnTop()) {
      win.setAlwaysOnTop(true, "screen-saver", 1);
    }
    if (opts?.allowMoveTop && !win.isFocused()) {
      win.moveTop();
    }
  } catch {
    // ignore transient window disposal errors
  }
}

function startMiniTopmostWatchdog(win: BrowserWindow | null = miniWindow): void {
  stopMiniTopmostWatchdog();
  if (
    miniSentToBack ||
    !win ||
    win.isDestroyed() ||
    !win.isVisible() ||
    win.isMinimized()
  ) {
    return;
  }
  miniTopmostWatchdog = setInterval(() => {
    if (
      miniSentToBack ||
      !miniWindow ||
      miniWindow.isDestroyed() ||
      !miniWindow.isVisible() ||
      miniWindow.isMinimized()
    ) {
      stopMiniTopmostWatchdog();
      return;
    }
    enforceMiniAlwaysOnTop(miniWindow, { allowMoveTop: false });
  }, 3000);
}

function isCursorOverMiniBounds(): boolean {
  if (!miniWindow || miniWindow.isDestroyed() || !miniWindow.isVisible()) {
    return false;
  }
  try {
    const b = miniWindow.getBounds();
    const pt = screen.getCursorScreenPoint();
    return (
      pt.x >= b.x &&
      pt.x <= b.x + b.width &&
      pt.y >= b.y &&
      pt.y <= b.y + b.height
    );
  } catch {
    return false;
  }
}

function getNudgeDisplay(): Electron.Display {
  try {
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized()
    ) {
      return screen.getDisplayMatching(mainWindow.getBounds());
    }
    return screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  } catch {
    return screen.getPrimaryDisplay();
  }
}

function applyStandaloneNudgeBounds(): void {
  if (!nudgeWindow || nudgeWindow.isDestroyed()) return;
  try {
    const disp = getNudgeDisplay();
    const bounds = computeStandaloneNudgeBounds({
      workArea: disp.workArea,
      snoozeOpen: standaloneNudgeSnoozeOpen,
    });
    nudgeWindow.setMinimumSize(1, 1);
    nudgeWindow.setMaximumSize(4000, 4000);
    nudgeWindow.setBounds(bounds);
    nudgeWindow.setMinimumSize(bounds.width, bounds.height);
    nudgeWindow.setMaximumSize(bounds.width, bounds.height);
  } catch {}
}

function isCursorOverNudgeBounds(): boolean {
  if (!nudgeWindow || nudgeWindow.isDestroyed() || !nudgeWindow.isVisible()) {
    return false;
  }
  try {
    const b = nudgeWindow.getBounds();
    const pt = screen.getCursorScreenPoint();
    return (
      pt.x >= b.x &&
      pt.x <= b.x + b.width &&
      pt.y >= b.y &&
      pt.y <= b.y + b.height
    );
  } catch {
    return false;
  }
}

async function createNudgeWindow(): Promise<void> {
  if (nudgeWindow && !nudgeWindow.isDestroyed()) return;

  const disp = getNudgeDisplay();
  const initialBounds = computeStandaloneNudgeBounds({
    workArea: disp.workArea,
    snoozeOpen: standaloneNudgeSnoozeOpen,
  });

  const nudgeIcon = loadAppIcon("window");
  const win = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth: STANDALONE_NUDGE_WIDTH,
    minHeight: STANDALONE_NUDGE_HEIGHT,
    maxWidth: STANDALONE_NUDGE_WIDTH,
    maxHeight: STANDALONE_NUDGE_SNOOZE_HEIGHT,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: false,
    transparent: false,
    backgroundColor: INK_RULE_THEME[activeWindowTheme].surface,
    show: false,
    roundedCorners: true,
    ...(nudgeIcon ? { icon: nudgeIcon } : {}),
    webPreferences: {
      preload: path.join(app.getAppPath(), "electron", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      webSecurity: false,
      allowRunningInsecureContent: false,
    },
  });

  nudgeWindow = win;
  try {
    win.webContents.setBackgroundThrottling(false);
  } catch {}

  let readyResolve: (() => void) | null = null;
  const readyPromise = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });
  const readyFallbackTimer = setTimeout(() => {
    if (readyResolve) {
      readyResolve();
      readyResolve = null;
    }
  }, 1500);

  const isDev = !app.isPackaged;
  if (isDev) {
    win.loadURL("http://localhost:5173/nudge.html");
  } else {
    win.loadFile(path.join(app.getAppPath(), "dist", "nudge.html"));
  }

  win.once("ready-to-show", () => {
    clearTimeout(readyFallbackTimer);
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {}
    if (readyResolve) {
      readyResolve();
      readyResolve = null;
    }
  });

  win.webContents.on("did-finish-load", () => {
    safeSend(win, "nudge:state", {
      ...latestStandaloneNudgePayload,
      theme: activeWindowTheme,
    });
  });

  win.on("close", (event) => {
    if (app.isQuitting || isInstallingUpdate) return;
    event.preventDefault();
    try {
      win.hide();
    } catch {}
  });

  win.on("closed", () => {
    clearTimeout(readyFallbackTimer);
    if (readyResolve) {
      readyResolve();
      readyResolve = null;
    }
    if (nudgeWindow === win) {
      nudgeWindow = null;
    }
  });

  await readyPromise;
}

async function showStandaloneNudgeWindow(): Promise<void> {
  if (!nudgeWindow || nudgeWindow.isDestroyed()) {
    await createNudgeWindow();
  }
  if (!nudgeWindow || nudgeWindow.isDestroyed()) return;
  applyStandaloneNudgeBounds();
  try {
    nudgeWindow.setAlwaysOnTop(true, "screen-saver", 1);
    if (!nudgeWindow.isVisible()) {
      nudgeWindow.showInactive();
    }
    nudgeWindow.moveTop();
  } catch {}
}

function hideStandaloneNudgeWindow(): void {
  standaloneNudgeSnoozeOpen = false;
  latestStandaloneNudgePayload = { active: false, durationMs: 0, idleMinutes: 0 };
  if (nudgeWindow && !nudgeWindow.isDestroyed()) {
    safeSend(nudgeWindow, "nudge:state", {
      ...latestStandaloneNudgePayload,
      theme: activeWindowTheme,
    });
    try {
      if (nudgeWindow.isVisible()) {
        nudgeWindow.hide();
      }
    } catch {}
  }
}

const idleNudgeManager = new IdleNudgeManager({
  getTimerStatus: () => currentTimerStatus,
  isMainWindowFocused: () =>
    Boolean(
      mainWindow &&
        !mainWindow.isDestroyed() &&
        mainWindow.isVisible() &&
        !mainWindow.isMinimized() &&
        mainWindow.isFocused(),
    ),
  isCursorOverMiniWindow: isCursorOverMiniBounds,
  isCursorOverStandaloneNudge: isCursorOverNudgeBounds,
  showNudgeSurface: async (payload) => {
    const isMiniOpen = Boolean(
      miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible(),
    );
    const target = resolveIdleNudgeTarget({
      windowMode: windowModeState.getMode(),
      isMiniWindowOpen: isMiniOpen,
    });

    // Zero duplicate overlay inside mainWindow on desktop
    latestMainNudgePayload = { active: false, durationMs: 0, idleMinutes: 0 };
    safeSend(mainWindow, "main-nudge-state", latestMainNudgePayload);

    if (target === "mini" && miniWindow && !miniWindow.isDestroyed()) {
      hideStandaloneNudgeWindow();
      miniPromptExtraHeight = Math.max(
        miniPromptExtraHeight,
        MINI_NUDGE_BASE_EXTRA_HEIGHT,
      );
      latestNudgePayload = { ...payload, target: "mini" };
      applyMiniLayout();
      enforceMiniAlwaysOnTop(miniWindow, { allowMoveTop: true });
      startMiniTopmostWatchdog(miniWindow);
      safeSend(miniWindow, "mini-nudge-state", latestNudgePayload);
      return "mini";
    }

    // Never open Mini-Window when Mini-Window is not already open!
    latestNudgePayload = { active: false, durationMs: 0, idleMinutes: 0 };
    safeSend(miniWindow, "mini-nudge-state", latestNudgePayload);

    standaloneNudgeSnoozeOpen = false;
    latestStandaloneNudgePayload = {
      ...payload,
      target: "standalone",
      theme: activeWindowTheme,
    };
    await showStandaloneNudgeWindow();
    safeSend(nudgeWindow, "nudge:state", latestStandaloneNudgePayload);
    return "standalone";
  },
  hideStandaloneNudgeWindow: () => {
    hideStandaloneNudgeWindow();
  },
  sendNudgePayload: (payload) => {
    latestMainNudgePayload = { active: false, durationMs: 0, idleMinutes: 0 };
    safeSend(mainWindow, "main-nudge-state", latestMainNudgePayload);

    if (!payload.active) {
      miniMainNudgeHover = false;
      latestNudgePayload = { active: false, durationMs: 0, idleMinutes: 0 };
      latestStandaloneNudgePayload = {
        active: false,
        durationMs: 0,
        idleMinutes: 0,
      };
      standaloneNudgeSnoozeOpen = false;
      if (miniPromptExtraHeight > 0) {
        miniPromptExtraHeight = 0;
      }
      if (miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible()) {
        if (miniDockPrefs.mode === "docked" && !isCursorOverMiniBounds()) {
          miniDockExpanded = false;
        }
        applyMiniLayout();
      }
      safeSend(miniWindow, "mini-nudge-state", latestNudgePayload);
      safeSend(nudgeWindow, "nudge:state", {
        ...latestStandaloneNudgePayload,
        theme: activeWindowTheme,
      });
      return;
    }

    if (payload.target === "mini") {
      latestNudgePayload = payload;
      safeSend(miniWindow, "mini-nudge-state", payload);
      return;
    }

    latestStandaloneNudgePayload = { ...payload, theme: activeWindowTheme };
    safeSend(nudgeWindow, "nudge:state", latestStandaloneNudgePayload);
  },
});

function resolveAppIconPath(kind: "window" | "tray" = "window"): string {
  const names =
    process.platform === "win32"
      ? kind === "tray"
        ? ["tray-icon.png", "icon.ico", "icon.png"]
        : ["icon.ico", "icon.png"]
      : ["icon.png"];

  const dirs = app.isPackaged
    ? [
        process.resourcesPath,
        path.join(process.resourcesPath, "app.asar.unpacked", "build"),
        path.join(app.getAppPath(), "build"),
        path.join(path.dirname(app.getPath("exe")), "resources"),
      ]
    : [path.join(app.getAppPath(), "build")];

  for (const dir of dirs) {
    for (const fileName of names) {
      const candidate = path.join(dir, fileName);
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }

  return path.join(dirs[0], names[0]);
}

function loadAppIcon(kind: "window" | "tray" = "window") {
  try {
    const iconPath = resolveAppIconPath(kind);
    if (!fs.existsSync(iconPath)) return undefined;
    const img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) return img;
  } catch {
    // ignore invalid icon path
  }
  return undefined;
}

function applySchemaAndMigrations(targetDb: any): void {
  targetDb.run("PRAGMA foreign_keys = ON");

  targetDb.run(`CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, date TEXT NOT NULL, total_ms INTEGER NOT NULL DEFAULT 0,
    note TEXT DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  )`);

  targetDb.run(`CREATE TABLE IF NOT EXISTS laps (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, number INTEGER NOT NULL, lap_time_ms INTEGER NOT NULL,
    split_ms INTEGER NOT NULL, note TEXT DEFAULT '', flagged INTEGER DEFAULT 0, timestamp TEXT NOT NULL
  )`);

  targetDb.run(`CREATE TABLE IF NOT EXISTS distractions (
    id TEXT PRIMARY KEY, session_id TEXT NOT NULL, name TEXT DEFAULT '', start_ms INTEGER NOT NULL,
    duration_ms INTEGER NOT NULL DEFAULT 0, note TEXT DEFAULT '', timestamp TEXT NOT NULL
  )`);

  // Non-destructive v3 column migrations on sessions
  const existingColumns = new Set<string>();
  const colStmt = targetDb.prepare("PRAGMA table_info(sessions)");
  try {
    while (colStmt.step()) {
      const row = colStmt.getAsObject();
      if (typeof row.name === "string") {
        existingColumns.add(row.name);
      }
    }
  } finally {
    colStmt.free();
  }

  const sessionMigrations: Array<[string, string]> = [
    ["subject", "TEXT NOT NULL DEFAULT 'General'"],
    ["started_at", "TEXT NOT NULL DEFAULT ''"],
    ["ended_at", "TEXT NOT NULL DEFAULT ''"],
    ["raw_ms", "INTEGER NOT NULL DEFAULT 0"],
    ["subtracted_ms", "INTEGER NOT NULL DEFAULT 0"],
    ["deleted_at", "TEXT DEFAULT NULL"],
    ["sync_status", "TEXT NOT NULL DEFAULT 'pending'"],
    ["device_id", "TEXT NOT NULL DEFAULT ''"],
    ["video_duration_seconds", "INTEGER DEFAULT NULL"],
    ["chapter", "TEXT DEFAULT NULL"],
    ["subtracted_seconds", "INTEGER NOT NULL DEFAULT 0"],
    ["item_type", "TEXT DEFAULT NULL"],
    ["notes_done", "INTEGER DEFAULT NULL"],
  ];

  for (const [col, def] of sessionMigrations) {
    if (!existingColumns.has(col)) {
      targetDb.run(`ALTER TABLE sessions ADD COLUMN ${col} ${def}`);
    }
  }

  targetDb.run(
    "UPDATE sessions SET raw_ms = total_ms WHERE raw_ms = 0 AND total_ms > 0",
  );

  targetDb.run(`CREATE TABLE IF NOT EXISTS staging_push_log (
    date TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    pushed_at TEXT,
    sessions_pushed INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    pushed_session_ids TEXT
  )`);

  targetDb.run(`CREATE TABLE IF NOT EXISTS app_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);

  targetDb.run(`CREATE TABLE IF NOT EXISTS active_timer_state (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    payload TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);

  targetDb.run(`CREATE TABLE IF NOT EXISTS chapters (
    id TEXT PRIMARY KEY,
    subject TEXT NOT NULL,
    name TEXT NOT NULL,
    is_done INTEGER NOT NULL DEFAULT 0,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`);

  try {
    targetDb.run(
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_chapters_subject_name_ci ON chapters (LOWER(subject), LOWER(name))`,
    );
  } catch {
    // ignore if pre-existing duplicates prevent index creation
  }
}

function syncMainPrefsFromDb(targetDb: any): void {
  try {
    const nudgeStmt = targetDb.prepare(
      "SELECT key, value FROM app_settings WHERE key IN ('close_to_tray', 'idle_nudge_enabled', 'idle_nudge_first_minutes', 'idle_nudge_repeat_minutes', 'app_theme', 'mini_dock_mode', 'mini_dock_edge', 'mini_dock_y', 'mini_float_bounds')",
    );
    const cfgPatch: Record<string, any> = {};
    let storedTheme: string | null = null;
    while (nudgeStmt.step()) {
      const row = nudgeStmt.getAsObject();
      const k = String(row.key ?? "");
      const v = String(row.value ?? "");
      if (k === "close_to_tray") {
        closeToTrayEnabled = v !== "false";
      } else if (k === "idle_nudge_enabled") {
        cfgPatch.enabled = v !== "false";
      } else if (k === "idle_nudge_first_minutes") {
        cfgPatch.firstMinutes = Number(v);
      } else if (k === "idle_nudge_repeat_minutes") {
        cfgPatch.repeatMinutes = Number(v);
      } else if (k === "app_theme") {
        storedTheme = v;
      } else if (k === "mini_dock_mode") {
        miniDockPrefs.mode = parseMiniDockMode(v);
      } else if (k === "mini_dock_edge") {
        miniDockPrefs.edge = parseMiniDockEdge(v);
      } else if (k === "mini_dock_y") {
        miniDockPrefs.dockedY = parseMiniDockedY(v);
      } else if (k === "mini_float_bounds") {
        miniDockPrefs.floatBounds = parseMiniFloatBounds(v);
      }
    }
    nudgeStmt.free();
    idleNudgeManager.configure(cfgPatch);
    if (storedTheme === "light" || storedTheme === "dark") {
      activeWindowTheme = storedTheme;
    } else {
      activeWindowTheme = nativeTheme.shouldUseDarkColors ? "dark" : "light";
    }
  } catch {
    closeToTrayEnabled = true;
    activeWindowTheme = nativeTheme.shouldUseDarkColors ? "dark" : "light";
  }
}

// ===== DATABASE FUNCTIONS =====
async function initDatabase() {
  dbInitFailed = false;
  dbReadOnlyFallback = false;
  let dbPath = "";

  try {
    const sqlModule: any = await import("sql.js");
    const initSqlJs = sqlModule.default || sqlModule;

    let resolvedModuleWasm: string | null = null;
    const wasmResolution = resolveSqlWasmBinary({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      appPath: app.getAppPath(),
      execPath: app.getPath("exe"),
      dirName: __dirname,
      resolveModulePath: () => {
        try {
          resolvedModuleWasm = require.resolve("sql.js/dist/sql-wasm.wasm");
          return resolvedModuleWasm;
        } catch {
          return null;
        }
      },
    });

    lastDbDiagnostics = {
      dbPath: "",
      wasmPath: wasmResolution.wasmPath || "",
      searchedWasmPaths: wasmResolution.searchedPaths,
    };

    if (!wasmResolution.wasmBinary || !wasmResolution.wasmPath) {
      throw new Error(
        `sql-wasm.wasm not found (cwd=${process.cwd()}, searched=${wasmResolution.searchedPaths.join(", ")})`,
      );
    }

    const resolvedWasmPath = wasmResolution.wasmPath;
    console.log("[DB] WASM found at:", resolvedWasmPath);
    SQL = await initSqlJs({
      wasmBinary: wasmResolution.wasmBinary,
      locateFile: () => resolvedWasmPath,
    });

    dbPath = getDbPath();
    lastDbDiagnostics.dbPath = dbPath;

    const sidecar = readMirrorSidecar();
    const defaultMirrorDir = resolveDefaultMirrorDirForRuntime();
    const recoveryMirrorDirs = [
      sidecar.dir || "",
      defaultMirrorDir,
      app.isPackaged ? path.join(DEFAULT_GOOGLE_DRIVE_ROOT, "Lapwork-Backups") : "",
    ].filter(Boolean);

    const loaded = await loadOrRecoverDatabase({
      SQL,
      dbPath,
      mirrorDirs: recoveryMirrorDirs,
      onLog: (msg) => writeCrashLog(`[DB] ${msg}`),
    });

    db = loaded.db;
    dbReadOnlyFallback = loaded.readOnlyFallback;

    if (loaded.source === "backup" || loaded.source === "mirror") {
      console.warn(
        `[DB] Recovered local storage from ${loaded.source} (${loaded.recoveredFromPath || ""}) for ${dbPath}`,
      );
    } else if (loaded.source === "fresh-after-corrupt") {
      console.warn(
        `[DB] Initialized fresh storage after preserving corrupt file at ${loaded.corruptBackupPath}`,
      );
    }

    applySchemaAndMigrations(db);
    syncMainPrefsFromDb(db);

    const activeMirrorCfg = resolveActiveMirrorBackupConfig();
    writeMirrorSidecar({
      enabled: activeMirrorCfg.enabled,
      dir: activeMirrorCfg.customDir,
    });

    let sessionCount = 0;
    try {
      const cntRes = db.exec("SELECT COUNT(*) FROM sessions");
      sessionCount = Number(cntRes?.[0]?.values?.[0]?.[0] ?? 0);
    } catch {
      sessionCount = 0;
    }

    saveDatabase("boot");
    console.log(
      `[DB] Ready (source=${loaded.source}, sessions=${sessionCount}, readOnlyFallback=${dbReadOnlyFallback}, dbPath=${dbPath})`,
    );
  } catch (err) {
    dbInitFailed = true;
    dbReadOnlyFallback = dbPath ? hasNonEmptyFileOnDisk(dbPath) : false;
    if (db) {
      try {
        db.close?.();
      } catch {
        // ignore
      }
      db = null;
    }
    throw err;
  }
}

function getDbPath(): string {
  let userData: string;
  try {
    userData = app.getPath("userData");
  } catch {
    // Only fall back to temp if Electron cannot resolve userData at all
    return path.join(app.getPath("temp"), "lapwork.db");
  }
  if (!fs.existsSync(userData)) {
    fs.mkdirSync(userData, { recursive: true });
  }
  return app.isPackaged
    ? path.join(userData, "lapwork.db")
    : path.join(userData, "lapwork-dev.db");
}

function saveDatabase(priority: MirrorSavePriority = "routine") {
  if (!db || dbInitFailed || dbReadOnlyFallback) return;
  const dbPath = getDbPath();
  const res = saveDatabaseSafe({
    db,
    dbPath,
    dbInitFailed,
    dbReadOnlyFallback,
  });
  if (res.blocked) {
    console.warn(`[DB] saveDatabase blocked (${res.reason}) to protect ${dbPath}`);
    return;
  }
  if (res.saved && res.exportedData) {
    mirrorBackupScheduler.notifySaved(
      priority,
      res.exportedData,
      Boolean(res.isNonEmpty),
    );
  }
}

function closeMiniWindowCleanly(): void {
  stopMiniTopmostWatchdog();
  miniIsDragging = false;
  miniIsResizing = false;
  miniDragSession = null;
  if (miniWindow && !miniWindow.isDestroyed()) {
    try {
      miniWindow.close();
    } catch {}
  }
}

function hideMainToTray(showBalloon = false): void {
  closeMiniWindowCleanly();
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const { seq } = windowModeState.beginHideToTray({
    isVisible: mainWindow.isVisible(),
    isMinimized: mainWindow.isMinimized(),
    isMaximized: mainWindow.isMaximized(),
  });
  try {
    try {
      mainWindow.webContents.setBackgroundThrottling(false);
    } catch {}
    mainWindow.hide();
    notifyWindowVisibility("tray");
  } finally {
    windowModeState.endTransition(seq);
  }
  if (idleNudgeManager.isNudgeActive()) {
    void idleNudgeManager.handoffActiveSurface();
  }
  if (showBalloon && !shownTrayStandbyBalloon && tray) {
    shownTrayStandbyBalloon = true;
    try {
      tray.displayBalloon({
        title: "lapwork",
        content:
          "Lapwork is running in System Tray — say 'Timer' anytime, or right-click tray icon to Quit",
        noSound: true,
      });
    } catch {}
  }
}

function bringMainWindowToFront(win: BrowserWindow | null = mainWindow): boolean {
  if (!win || win.isDestroyed()) return false;
  miniSentToBack = false;
  closeMiniWindowCleanly();
  if (taskbarGuardTimer !== null) {
    clearTimeout(taskbarGuardTimer);
    taskbarGuardTimer = null;
  }
  const { seq, shouldMaximize } = windowModeState.beginRestoreToFull();
  try {
    win.setSkipTaskbar(false);
    if (win.isMinimized()) {
      win.restore();
    }
    // Explicitly call show() even if SW_RESTORE made isVisible() true so
    // Aura/Chromium compositor wakes cleanly from 0-1 Hz hidden/occluded throttling.
    win.show();
    if (shouldMaximize && !win.isMaximized()) {
      win.maximize();
    }
    try {
      win.webContents.setBackgroundThrottling(false);
      win.webContents.invalidate();
    } catch {}
    try {
      win.moveTop();
      app.focus({ steal: true });
      win.focus();
    } catch {
      try {
        win.focus();
      } catch {}
    }
    if (
      process.platform === "win32" &&
      windowModeState.shouldPulseTopmostForFocus(win.isFocused())
    ) {
      try {
        win.setAlwaysOnTop(true, "screen-saver", 1);
        win.moveTop();
        app.focus({ steal: true });
        win.focus();
      } catch {}
      if (bringFrontResetTimer !== null) {
        clearTimeout(bringFrontResetTimer);
      }
      bringFrontResetTimer = setTimeout(() => {
        bringFrontResetTimer = null;
        if (!win.isDestroyed()) {
          try {
            win.setAlwaysOnTop(false);
          } catch {}
        }
      }, 120);
    } else if (bringFrontResetTimer !== null) {
      clearTimeout(bringFrontResetTimer);
      bringFrontResetTimer = null;
      try {
        if (win.isAlwaysOnTop()) {
          win.setAlwaysOnTop(false);
        }
      } catch {}
    }
  } finally {
    windowModeState.endTransition(seq);
  }
  notifyWindowVisibility("full");
  if (idleNudgeManager.isNudgeActive()) {
    void idleNudgeManager.handoffActiveSurface();
  }
  return true;
}

function sendWindowToBack(): { ok: boolean; target: "main" | "mini" | "none" } {
  if (
    miniWindow &&
    !miniWindow.isDestroyed() &&
    miniWindow.isVisible() &&
    !miniWindow.isMinimized()
  ) {
    miniSentToBack = true;
    stopMiniTopmostWatchdog();
    try {
      miniWindow.setAlwaysOnTop(false);
      miniWindow.blur();
    } catch {}
    return { ok: true, target: "mini" };
  }
  if (
    mainWindow &&
    !mainWindow.isDestroyed() &&
    mainWindow.isVisible() &&
    !mainWindow.isMinimized()
  ) {
    if (bringFrontResetTimer !== null) {
      clearTimeout(bringFrontResetTimer);
      bringFrontResetTimer = null;
    }
    try {
      mainWindow.setAlwaysOnTop(false);
      mainWindow.blur();
    } catch {}
    return { ok: true, target: "main" };
  }
  return { ok: false, target: "none" };
}

function restoreMainWindowState() {
  bringMainWindowToFront(mainWindow);
}

async function enterMiniWindowMode(options?: {
  focus?: boolean;
}): Promise<boolean> {
  miniSentToBack = false;
  miniDockExpanded =
    miniDockPrefs.mode === "floating" || isMiniPromptCurrentlyActive();
  const { seq } = windowModeState.beginEnterMini(
    mainWindow && !mainWindow.isDestroyed()
      ? {
          isVisible: mainWindow.isVisible(),
          isMinimized: mainWindow.isMinimized(),
          isMaximized: mainWindow.isMaximized(),
        }
      : undefined,
  );
  try {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.hide();
    }
    if (!miniWindow || miniWindow.isDestroyed()) {
      await createMiniWindow({ focus: options?.focus ?? false });
    } else if (!miniWindow.isVisible()) {
      applyMiniLayout();
      if (options?.focus) {
        miniWindow.show();
        miniWindow.focus();
      } else {
        miniWindow.showInactive();
      }
      enforceMiniAlwaysOnTop(miniWindow, { allowMoveTop: true });
      startMiniTopmostWatchdog(miniWindow);
    } else {
      applyMiniLayout();
      enforceMiniAlwaysOnTop(miniWindow, { allowMoveTop: true });
      startMiniTopmostWatchdog(miniWindow);
    }
    if (windowModeState.getSnapshot().transitionSeq !== seq) {
      return false;
    }
  } finally {
    windowModeState.endTransition(seq);
  }
  notifyWindowVisibility("mini");
  if (idleNudgeManager.isNudgeActive()) {
    void idleNudgeManager.handoffActiveSurface();
  }
  return true;
}

function minimizeMiniToTaskbar(): void {
  const { seq } = windowModeState.beginMinimizeToTaskbar();
  if (taskbarGuardTimer !== null) {
    clearTimeout(taskbarGuardTimer);
  }
  taskbarGuardTimer = setTimeout(() => {
    taskbarGuardTimer = null;
    windowModeState.clearTaskbarMinimizeSuppression(seq);
  }, 600);
  closeMiniWindowCleanly();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.setSkipTaskbar(false);
    if (!mainWindow.isVisible()) {
      // showInactive() on a previously minimized hidden window fires synchronous
      // restore before minimize(); windowModeState.shouldIgnoreRestoreEvent()
      // prevents restore from clearing suppressMinimizeNext or recreating Mini.
      mainWindow.showInactive();
    }
    mainWindow.minimize();
    if (windowModeState.getSnapshot().suppressMinimizeNext && mainWindow.isMinimized()) {
      windowModeState.clearTaskbarMinimizeSuppression(seq);
      notifyWindowVisibility("taskbar");
    }
  }
  windowModeState.endTransition(seq);
  if (idleNudgeManager.isNudgeActive()) {
    void idleNudgeManager.handoffActiveSurface();
  }
}

function exitMiniWindowMode(): boolean {
  restoreMainWindowState();
  return false;
}

async function setMiniWindowMode(
  enabled: boolean,
  options?: { focus?: boolean },
): Promise<boolean> {
  return enabled ? enterMiniWindowMode(options) : exitMiniWindowMode();
}

async function toggleMiniWindowMode(options?: {
  focus?: boolean;
}): Promise<boolean> {
  const isMiniOpen = Boolean(
    miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible(),
  );
  return setMiniWindowMode(!isMiniOpen, options);
}

// ===== TRAY =====
function createTray() {
  try {
    const rawIcon = loadAppIcon("tray") || loadAppIcon("window");
    if (!rawIcon || rawIcon.isEmpty()) return;

    const icon =
      process.platform === "win32"
        ? rawIcon
        : rawIcon.resize({ width: 16, height: 16 });
    if (icon.isEmpty()) return;

    tray = new Tray(icon);
    updateTrayMenu();
    tray.setToolTip("lapwork");

    tray.on("click", () => {
      restoreMainWindowState();
    });
  } catch (error) {
    console.error("Tray creation failed:", error);
  }
}

function updateTrayMenu() {
  if (!tray) return;
  const contextMenu = Menu.buildFromTemplate([
    {
      label: isRunning ? "Pause Focus" : "Start / Resume Focus",
      click: () => safeSend(mainWindow, "global-shortcut", "toggle"),
    },
    {
      label: "Subtract 15m",
      click: () => safeSend(mainWindow, "global-shortcut", "subtract-15"),
    },
    {
      label: "Save Session",
      click: () => safeSend(mainWindow, "global-shortcut", "save"),
    },
    { type: "separator" },
    {
      label: "Show Window",
      click: () => {
        restoreMainWindowState();
      },
    },
    { type: "separator" },
    {
      label: "Quit Lapwork",
      click: () => {
        app.isQuitting = true;
        app.quit();
      },
    },
  ]);
  tray.setContextMenu(contextMenu);
}

function mapSessionRow(s: Record<string, any>) {
  const totalMs = Number(s.total_ms ?? 0);
  const subtractedMs = Number(s.subtracted_ms ?? 0);
  const rawMs =
    Number(s.raw_ms ?? 0) > 0 || subtractedMs < 0 || totalMs === 0
      ? Number(s.raw_ms ?? 0)
      : totalMs;
  const rawVideoSec = s.video_duration_seconds ?? s.videoDurationSeconds;
  const parsedVideoSec =
    rawVideoSec !== null &&
    rawVideoSec !== undefined &&
    rawVideoSec !== "" &&
    Number.isFinite(Number(rawVideoSec)) &&
    Number(rawVideoSec) > 0
      ? Math.min(86400, Math.round(Number(rawVideoSec)))
      : null;

  const cleanChapter =
    typeof s.chapter === "string" && s.chapter.trim()
      ? s.chapter.trim()
      : null;

  const VALID_ITEM_TYPES = new Set([
    "Lecture",
    "Annotated Notes",
    "PYQ",
    "HW",
    "Revision",
  ]);
  const rawItemType = s.item_type ?? s.itemType;
  const cleanItemType =
    typeof rawItemType === "string" && VALID_ITEM_TYPES.has(rawItemType.trim())
      ? rawItemType.trim()
      : null;
  const rawNotesDone = s.notes_done ?? s.notesDone;
  const cleanNotesDone =
    rawNotesDone === 1 || rawNotesDone === true
      ? true
      : rawNotesDone === 0 || rawNotesDone === false
        ? false
        : null;
  const subtractedSeconds = Math.max(
    0,
    Math.round(Number(s.subtracted_seconds ?? s.subtractedSeconds ?? 0) || 0),
  );

  const session: Record<string, any> = {
    ...s,
    subject: typeof s.subject === "string" && s.subject ? s.subject : "General",
    chapter: cleanChapter,
    startedAt: typeof s.started_at === "string" ? s.started_at : "",
    endedAt: typeof s.ended_at === "string" ? s.ended_at : "",
    rawMs,
    subtractedMs: Number(s.subtracted_ms ?? 0),
    subtractedSeconds,
    subtracted_seconds: subtractedSeconds,
    totalMs,
    videoDurationSeconds: parsedVideoSec,
    video_duration_seconds: parsedVideoSec,
    itemType: cleanItemType,
    item_type: cleanItemType,
    notesDone: cleanNotesDone,
    notes_done: cleanNotesDone,
    createdAt: typeof s.created_at === "string" ? s.created_at : "",
    updatedAt: typeof s.updated_at === "string" ? s.updated_at : "",
    deletedAt: s.deleted_at ?? null,
    syncStatus: s.sync_status === "synced" ? "synced" : "pending",
    deviceId: typeof s.device_id === "string" ? s.device_id : "",
    laps: [] as any[],
    distractions: [] as any[],
  };

  let lstmt: any = null;
  let dstmt: any = null;
  try {
    lstmt = db.prepare(
      "SELECT * FROM laps WHERE session_id = ? ORDER BY number ASC",
    );
    lstmt.bind([session.id]);
    while (lstmt.step()) {
      const l = lstmt.getAsObject();
      session.laps.push({
        ...l,
        time: l.lap_time_ms,
        split: l.split_ms,
        flagged: l.flagged === 1,
      });
    }
    dstmt = db.prepare(
      "SELECT * FROM distractions WHERE session_id = ? ORDER BY start_ms ASC",
    );
    dstmt.bind([session.id]);
    while (dstmt.step()) {
      const d = dstmt.getAsObject();
      session.distractions.push({
        ...d,
        startMs: d.start_ms,
        durationMs: d.duration_ms,
      });
    }
  } finally {
    if (lstmt) lstmt.free();
    if (dstmt) dstmt.free();
  }

  return session;
}

function querySessions(
  whereClause: string,
  orderClause: string,
  params: any[] = [],
  errorTag = "querySessions",
) {
  if (!db) return [];
  let stmt: any = null;
  try {
    const sessions: any[] = [];
    stmt = db.prepare(
      `SELECT * FROM sessions WHERE ${whereClause} ORDER BY ${orderClause}`,
    );
    if (params.length > 0) {
      stmt.bind(params);
    }
    while (stmt.step()) {
      sessions.push(mapSessionRow(stmt.getAsObject()));
    }
    return sessions;
  } catch (error: any) {
    writeCrashLog(`${errorTag} failed: ${error?.stack || String(error)}`);
    return [];
  } finally {
    if (stmt) stmt.free();
  }
}

function upsertSessionRecord(session: any) {
  if (!db) return { success: false, error: "Database not initialized" };
  try {
    const nowIso = new Date().toISOString();
    const totalMs = Math.round(session.totalMs ?? session.total_ms ?? 0);
    const rawMs =
      session.rawMs !== undefined
        ? Math.round(session.rawMs)
        : session.raw_ms !== undefined
          ? Math.round(session.raw_ms)
          : totalMs;
    const subtractedMs = Math.round(
      session.subtractedMs ?? session.subtracted_ms ?? 0,
    );

    db.run("BEGIN TRANSACTION");
    if (Array.isArray(session.laps)) {
      db.run("DELETE FROM laps WHERE session_id = ?", [session.id]);
    }
    if (Array.isArray(session.distractions)) {
      db.run("DELETE FROM distractions WHERE session_id = ?", [session.id]);
    }

    const rawVideoSec =
      session.videoDurationSeconds ?? session.video_duration_seconds;
    const videoDurationSeconds =
      rawVideoSec !== null &&
      rawVideoSec !== undefined &&
      rawVideoSec !== "" &&
      Number.isFinite(Number(rawVideoSec)) &&
      Number(rawVideoSec) > 0
        ? Math.min(86400, Math.round(Number(rawVideoSec)))
        : null;

    const cleanChapter =
      typeof session.chapter === "string" && session.chapter.trim()
        ? session.chapter.trim()
        : null;

    const subtractedSeconds = Math.max(
      0,
      Math.round(
        Number(session.subtractedSeconds ?? session.subtracted_seconds ?? 0) || 0,
      ),
    );
    const VALID_ITEM_TYPES = new Set([
      "Lecture",
      "Annotated Notes",
      "PYQ",
      "HW",
      "Revision",
    ]);
    const rawItemType = session.itemType ?? session.item_type;
    const itemType =
      typeof rawItemType === "string" && VALID_ITEM_TYPES.has(rawItemType.trim())
        ? rawItemType.trim()
        : null;
    const rawNotesDone = session.notesDone ?? session.notes_done;
    const notesDone =
      rawNotesDone === true || rawNotesDone === 1
        ? 1
        : rawNotesDone === false || rawNotesDone === 0
          ? 0
          : null;

    db.run(
      `INSERT OR REPLACE INTO sessions (
        id, name, subject, chapter, date, started_at, ended_at,
        raw_ms, subtracted_ms, subtracted_seconds, total_ms, note,
        video_duration_seconds, item_type, notes_done,
        created_at, updated_at, deleted_at, sync_status, device_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        session.id,
        session.name || "Untitled Session",
        session.subject || "General",
        cleanChapter,
        session.date,
        session.startedAt ?? session.started_at ?? "",
        session.endedAt ?? session.ended_at ?? "",
        rawMs,
        subtractedMs,
        subtractedSeconds,
        totalMs,
        session.note || "",
        videoDurationSeconds,
        itemType,
        notesDone,
        session.createdAt || session.created_at || nowIso,
        session.updatedAt || session.updated_at || nowIso,
        session.deletedAt ?? session.deleted_at ?? null,
        session.syncStatus ?? session.sync_status ?? "pending",
        session.deviceId ?? session.device_id ?? "",
      ],
    );

    for (const lap of session.laps || []) {
      db.run(
        `INSERT OR REPLACE INTO laps (id, session_id, number, lap_time_ms, split_ms, note, flagged, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          lap.id,
          session.id,
          lap.number,
          Math.round(lap.time || 0),
          Math.round(lap.split || 0),
          lap.note || "",
          lap.flagged ? 1 : 0,
          lap.timestamp,
        ],
      );
    }
    for (const d of session.distractions || []) {
      db.run(
        `INSERT OR REPLACE INTO distractions (id, session_id, name, start_ms, duration_ms, note, timestamp) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          d.id,
          session.id,
          d.name || "",
          Math.round(d.startMs || 0),
          Math.round(d.durationMs || 0),
          d.note || "",
          d.timestamp,
        ],
      );
    }
    db.run("COMMIT");
    saveDatabase("high-value");
    return { success: true };
  } catch (error: any) {
    try {
      db.run("ROLLBACK");
    } catch {}
    return { success: false, error: error.message };
  }
}

// ===== IPC HANDLERS =====
function setupIpcHandlers() {
  ipcMain.handle("db:save-session", async (_event, session: any) => {
    return upsertSessionRecord(session);
  });

  ipcMain.handle("db:upsert-session", async (_event, session: any) => {
    return upsertSessionRecord(session);
  });

  ipcMain.handle(
    "db:get-sessions",
    (_event, includeDeleted: boolean = false) => {
      return querySessions(
        includeDeleted ? "1 = 1" : "deleted_at IS NULL",
        "date DESC, created_at DESC",
        [],
        "db:get-sessions",
      );
    },
  );

  ipcMain.handle("db:get-sessions-by-date", (_event, date: string) => {
    return querySessions(
      "deleted_at IS NULL AND date LIKE ?",
      "created_at DESC",
      [date + "%"],
      "db:get-sessions-by-date",
    );
  });

  ipcMain.handle(
    "db:update-session",
    (_event, id: string, patch: Record<string, any> = {}) => {
      if (!db) return { success: false, error: "Database not initialized" };
      if (!id) return { success: false, error: "Missing session id" };
      try {
        const nowIso = new Date().toISOString();
        const updates: string[] = [];
        const params: any[] = [];

        if (patch.name !== undefined) {
          updates.push("name = ?");
          params.push(String(patch.name));
        }
        if (patch.subject !== undefined) {
          updates.push("subject = ?");
          params.push(String(patch.subject));
        }
        if (patch.chapter !== undefined) {
          const cleanChap =
            typeof patch.chapter === "string" && patch.chapter.trim()
              ? patch.chapter.trim()
              : null;
          updates.push("chapter = ?");
          params.push(cleanChap);
        }
        if (patch.note !== undefined) {
          updates.push("note = ?");
          params.push(String(patch.note));
        }
        const totalMs = patch.totalMs ?? patch.total_ms;
        if (totalMs !== undefined) {
          updates.push("total_ms = ?");
          params.push(Math.max(0, Math.round(Number(totalMs) || 0)));
        }
        const rawMs = patch.rawMs ?? patch.raw_ms;
        if (rawMs !== undefined) {
          updates.push("raw_ms = ?");
          params.push(Math.max(0, Math.round(Number(rawMs) || 0)));
        }
        const subtractedMs = patch.subtractedMs ?? patch.subtracted_ms;
        if (subtractedMs !== undefined) {
          updates.push("subtracted_ms = ?");
          params.push(Math.round(Number(subtractedMs) || 0));
        }
        const subtractedSeconds =
          patch.subtractedSeconds ?? patch.subtracted_seconds;
        if (subtractedSeconds !== undefined) {
          updates.push("subtracted_seconds = ?");
          params.push(Math.max(0, Math.round(Number(subtractedSeconds) || 0)));
        }
        const hasItemTypePatch =
          patch.itemType !== undefined || patch.item_type !== undefined;
        if (hasItemTypePatch) {
          const VALID_ITEM_TYPES = new Set([
            "Lecture",
            "Annotated Notes",
            "PYQ",
            "HW",
            "Revision",
          ]);
          const rawItemType = patch.itemType ?? patch.item_type;
          const cleanItemType =
            typeof rawItemType === "string" &&
            VALID_ITEM_TYPES.has(rawItemType.trim())
              ? rawItemType.trim()
              : null;
          updates.push("item_type = ?");
          params.push(cleanItemType);
        }
        const hasNotesDonePatch =
          patch.notesDone !== undefined || patch.notes_done !== undefined;
        if (hasNotesDonePatch) {
          const rawNotesDone = patch.notesDone ?? patch.notes_done;
          const cleanNotesDone =
            rawNotesDone === true || rawNotesDone === 1
              ? 1
              : rawNotesDone === false || rawNotesDone === 0
                ? 0
                : null;
          updates.push("notes_done = ?");
          params.push(cleanNotesDone);
        }
        const hasVideoPatch =
          patch.videoDurationSeconds !== undefined ||
          patch.video_duration_seconds !== undefined;
        if (hasVideoPatch) {
          const rawVid =
            patch.videoDurationSeconds ?? patch.video_duration_seconds;
          const cleanVid =
            rawVid !== null &&
            rawVid !== "" &&
            Number.isFinite(Number(rawVid)) &&
            Number(rawVid) > 0
              ? Math.min(86400, Math.round(Number(rawVid)))
              : null;
          updates.push("video_duration_seconds = ?");
          params.push(cleanVid);
        }

        updates.push("updated_at = ?");
        params.push(nowIso);
        updates.push("sync_status = 'pending'");
        params.push(id);

        db.run(
          `UPDATE sessions SET ${updates.join(", ")} WHERE id = ?`,
          params,
        );
        saveDatabase("high-value");
        return { success: true };
      } catch (error: any) {
        return { success: false, error: error.message };
      }
    },
  );

  ipcMain.handle("db:soft-delete-session", (_event, id: string) => {
    if (!db) return { success: false, error: "Database not initialized" };
    try {
      const nowIso = new Date().toISOString();
      db.run(
        "UPDATE sessions SET deleted_at = ?, updated_at = ?, sync_status = 'pending' WHERE id = ?",
        [nowIso, nowIso, id],
      );
      saveDatabase("high-value");
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("db:mark-sessions-synced", (_event, ids: string[]) => {
    if (!db) return { success: false, error: "Database not initialized" };
    if (!Array.isArray(ids) || ids.length === 0) return { success: true };
    try {
      db.run("BEGIN TRANSACTION");
      for (const id of ids) {
        db.run("UPDATE sessions SET sync_status = 'synced' WHERE id = ?", [id]);
      }
      db.run("COMMIT");
      saveDatabase("high-value");
      return { success: true };
    } catch (error: any) {
      try {
        db.run("ROLLBACK");
      } catch {}
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("settings:get-all", () => {
    if (!db) return {};
    let stmt: any = null;
    try {
      const settings: Record<string, string> = {};
      stmt = db.prepare("SELECT key, value FROM app_settings");
      while (stmt.step()) {
        const row = stmt.getAsObject();
        if (
          typeof row.key === "string" &&
          row.key !== GEMINI_KEY_SETTING &&
          row.key !== GEMINI_KEYS_POOL_SETTING &&
          row.key !== STAGING_SECRET_SETTING
        ) {
          settings[row.key] = String(row.value ?? "");
        }
      }
      return settings;
    } catch (error: any) {
      writeCrashLog(`settings:get-all failed: ${error?.stack || String(error)}`);
      return {};
    } finally {
      if (stmt) stmt.free();
    }
  });

  ipcMain.handle("settings:set", (_event, key: string, value: string) => {
    if (!db) return { success: false, error: "Database not initialized" };
    try {
      const k = String(key);
      const v = String(value ?? "");
      if (k === "close_to_tray") {
        closeToTrayEnabled = v !== "false";
      } else if (k === "idle_nudge_enabled") {
        idleNudgeManager.configure({ enabled: v !== "false" });
      } else if (k === "idle_nudge_first_minutes") {
        idleNudgeManager.configure({ firstMinutes: Number(v) });
      } else if (k === "idle_nudge_repeat_minutes") {
        idleNudgeManager.configure({ repeatMinutes: Number(v) });
      }
      const nowIso = new Date().toISOString();
      db.run(
        "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
        [k, v, nowIso],
      );
      const isHighValueSetting =
        k === "custom_tags_json" ||
        k.startsWith("staging_") ||
        k.startsWith("sheets_") ||
        k.startsWith("firebase_") ||
        k.startsWith("voice_") ||
        k.startsWith("tts_") ||
        k.startsWith("mirror_backup_") ||
        k.startsWith("weekday_goal") ||
        k.startsWith("weekend_goal");
      if (k === MIRROR_BACKUP_ENABLED_SETTING || k === MIRROR_BACKUP_DIR_SETTING) {
        const cfg = resolveActiveMirrorBackupConfig();
        writeMirrorSidecar({ enabled: cfg.enabled, dir: cfg.customDir });
      }
      saveDatabase(isHighValueSetting ? "high-value" : "routine");
      if (
        (k === MIRROR_BACKUP_ENABLED_SETTING && v !== "false") ||
        k === MIRROR_BACKUP_DIR_SETTING
      ) {
        try {
          const data = Buffer.from(db.export());
          void mirrorBackupScheduler.flushAsyncNow(data);
        } catch {
          // non-fatal
        }
      }
      if (
        k === STAGING_ENABLED_SETTING ||
        k === STAGING_WEBHOOK_URL_SETTING ||
        k === STAGING_PUSH_TIME_SETTING ||
        k === STAGING_PUSH_EMPTY_DAYS_SETTING
      ) {
        stagingSyncScheduler?.resetBackoff();
        if (stagingSyncScheduler) {
          safeSend(mainWindow, "staging:status-updated", {
            status: stagingSyncScheduler.getStatus(),
          });
          if (k === STAGING_ENABLED_SETTING && v === "true") {
            void stagingSyncScheduler.runTick("settings");
          }
        }
      }
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("chapters:get-all", () => {
    if (!db) return [];
    let stmt: any = null;
    try {
      const rows: any[] = [];
      stmt = db.prepare(
        "SELECT id, subject, name, is_done, sort_order, created_at, updated_at FROM chapters ORDER BY subject ASC, sort_order ASC, created_at ASC",
      );
      while (stmt.step()) {
        const r = stmt.getAsObject();
        rows.push({
          id: String(r.id),
          subject: String(r.subject || "General"),
          name: String(r.name || ""),
          isDone: Number(r.is_done ?? 0) === 1,
          sortOrder: Number(r.sort_order ?? 0),
          createdAt: String(r.created_at ?? ""),
          updatedAt: String(r.updated_at ?? ""),
        });
      }
      return rows.filter((c) => c.name.trim().length > 0);
    } catch (error: any) {
      writeCrashLog(`chapters:get-all failed: ${error?.stack || String(error)}`);
      return [];
    } finally {
      if (stmt) stmt.free();
    }
  });

  ipcMain.handle("chapters:upsert", (_event, chapter: any) => {
    if (!db) return { success: false, error: "Database not initialized" };
    if (!chapter || !chapter.id || !chapter.name) {
      return { success: false, error: "Invalid chapter payload" };
    }
    try {
      const nowIso = new Date().toISOString();
      const subject = String(chapter.subject || "General").trim() || "General";
      const name = String(chapter.name).trim();
      db.run(
        `DELETE FROM chapters WHERE LOWER(subject) = LOWER(?) AND LOWER(name) = LOWER(?) AND id != ?`,
        [subject, name, String(chapter.id)],
      );
      db.run(
        `INSERT OR REPLACE INTO chapters (id, subject, name, is_done, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          String(chapter.id),
          subject,
          name,
          chapter.isDone ? 1 : 0,
          Math.round(Number(chapter.sortOrder ?? 0)),
          String(chapter.createdAt || nowIso),
          String(chapter.updatedAt || nowIso),
        ],
      );
      saveDatabase("high-value");
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("chapters:save-bulk", (_event, list: any[]) => {
    if (!db) return { success: false, error: "Database not initialized" };
    if (!Array.isArray(list) || list.length === 0) return { success: true };
    try {
      const nowIso = new Date().toISOString();
      db.run("BEGIN TRANSACTION");
      for (const chapter of list) {
        if (!chapter || !chapter.id || !chapter.name) continue;
        const subject = String(chapter.subject || "General").trim() || "General";
        const name = String(chapter.name).trim();
        db.run(
          `INSERT OR IGNORE INTO chapters (id, subject, name, is_done, sort_order, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
          [
            String(chapter.id),
            subject,
            name,
            chapter.isDone ? 1 : 0,
            Math.round(Number(chapter.sortOrder ?? 0)),
            String(chapter.createdAt || nowIso),
            String(chapter.updatedAt || nowIso),
          ],
        );
      }
      db.run("COMMIT");
      saveDatabase("high-value");
      return { success: true };
    } catch (error: any) {
      try {
        db.run("ROLLBACK");
      } catch {}
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("chapters:delete", (_event, id: string) => {
    if (!db) return { success: false, error: "Database not initialized" };
    try {
      db.run("DELETE FROM chapters WHERE id = ?", [String(id)]);
      saveDatabase("high-value");
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("timer-state:get", () => {
    if (!db) return null;
    let stmt: any = null;
    try {
      stmt = db.prepare("SELECT payload FROM active_timer_state WHERE id = 1");
      if (stmt.step()) {
        const row = stmt.getAsObject();
        if (typeof row.payload === "string" && row.payload) {
          return JSON.parse(row.payload);
        }
      }
      return null;
    } catch (error: any) {
      writeCrashLog(`timer-state:get failed: ${error?.stack || String(error)}`);
      return null;
    } finally {
      if (stmt) stmt.free();
    }
  });

  ipcMain.handle("timer-state:save", (_event, payload: unknown) => {
    if (!db) return { success: false, error: "Database not initialized" };
    try {
      const nowIso = new Date().toISOString();
      const serialized =
        typeof payload === "string" ? payload : JSON.stringify(payload);
      db.run(
        "INSERT OR REPLACE INTO active_timer_state (id, payload, updated_at) VALUES (1, ?, ?)",
        [serialized, nowIso],
      );
      saveDatabase();
      return { success: true };
    } catch (error: any) {
      return { success: false, error: error.message };
    }
  });

  ipcMain.handle("db:get-mirror-backup-status", () => {
    return buildMirrorStatusSnapshot();
  });

  ipcMain.handle("db:mirror-backup-now", async () => {
    if (!db || dbInitFailed || dbReadOnlyFallback) {
      return {
        ok: false,
        error: "Database unavailable or read-only.",
        status: buildMirrorStatusSnapshot(),
      };
    }
    try {
      const data = Buffer.from(db.export());
      const res = await mirrorBackupScheduler.flushAsyncNow(data);
      const status = buildMirrorStatusSnapshot();
      return {
        ok: Boolean(res?.ok),
        error: res?.ok ? undefined : res?.error || "Mirror backup failed.",
        status,
      };
    } catch (err: any) {
      return {
        ok: false,
        error: err?.message || String(err),
        status: buildMirrorStatusSnapshot(),
      };
    }
  });

  ipcMain.handle("db:open-mirror-backup-folder", async () => {
    try {
      const cfg = resolveActiveMirrorBackupConfig();
      fs.mkdirSync(cfg.mirrorDir, { recursive: true });
      const errMsg = await shell.openPath(cfg.mirrorDir);
      if (errMsg) {
        return { ok: false, error: errMsg, dir: cfg.mirrorDir };
      }
      return { ok: true, dir: cfg.mirrorDir };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err) };
    }
  });

  ipcMain.handle("db:choose-mirror-backup-dir", async () => {
    if (!db) return { ok: false, error: "Database not initialized" };
    try {
      const cfg = resolveActiveMirrorBackupConfig();
      const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const defaultPath = fs.existsSync(cfg.mirrorDir)
        ? cfg.mirrorDir
        : cfg.defaultDir;
      const opts: Electron.OpenDialogOptions = {
        title: "Choose local mirror backup folder",
        defaultPath,
        properties: ["openDirectory", "createDirectory"],
      };
      const picked = parentWin
        ? await dialog.showOpenDialog(parentWin, opts)
        : await dialog.showOpenDialog(opts);
      if (picked.canceled || !picked.filePaths || picked.filePaths.length === 0) {
        return { ok: false, canceled: true, status: buildMirrorStatusSnapshot() };
      }
      const nextDir = picked.filePaths[0].trim();
      const nowIso = new Date().toISOString();
      db.run(
        "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
        [MIRROR_BACKUP_DIR_SETTING, nextDir, nowIso],
      );
      writeMirrorSidecar({ enabled: cfg.enabled, dir: nextDir });
      saveDatabase("high-value");
      const exported = Buffer.from(db.export());
      await mirrorBackupScheduler.flushAsyncNow(exported);
      return { ok: true, dir: nextDir, status: buildMirrorStatusSnapshot() };
    } catch (err: any) {
      return { ok: false, error: err?.message || String(err), status: buildMirrorStatusSnapshot() };
    }
  });

  ipcMain.handle("db:restore-from-mirror-dialog", async () => {
    if (!SQL) {
      return { ok: false, error: "SQLite engine unavailable." };
    }
    try {
      const cfg = resolveActiveMirrorBackupConfig();
      const parentWin = mainWindow && !mainWindow.isDestroyed() ? mainWindow : undefined;
      const defaultPath = fs.existsSync(cfg.mirrorDir)
        ? cfg.mirrorDir
        : path.dirname(getDbPath());
      const dialogOpts: Electron.OpenDialogOptions = {
        title: "Restore Lapwork backup (.db)",
        defaultPath,
        filters: [{ name: "SQLite Database", extensions: ["db"] }],
        properties: ["openFile"],
      };
      const picked = parentWin
        ? await dialog.showOpenDialog(parentWin, dialogOpts)
        : await dialog.showOpenDialog(dialogOpts);
      if (picked.canceled || !picked.filePaths || picked.filePaths.length === 0) {
        return { ok: false, canceled: true };
      }

      const chosenPath = picked.filePaths[0];
      const buf = fs.readFileSync(chosenPath);
      const restoredDb = openAndValidateSqlDatabase(SQL, buf);
      applySchemaAndMigrations(restoredDb);

      const dbPath = getDbPath();
      if (fs.existsSync(dbPath)) {
        try {
          fs.copyFileSync(dbPath, `${dbPath}.pre-restore-${Date.now()}`);
        } catch {
          // non-fatal
        }
      }

      const oldDb = db;
      db = restoredDb;
      dbInitFailed = false;
      dbReadOnlyFallback = false;
      if (oldDb) {
        try {
          oldDb.close?.();
        } catch {
          // ignore
        }
      }

      const exported = Buffer.from(db.export());
      writeFileAtomicWithFsyncSync(dbPath, exported);
      try {
        writeFileAtomicWithFsyncSync(`${dbPath}.bak`, exported);
      } catch {
        // non-fatal
      }

      syncMainPrefsFromDb(db);
      const nextMirrorCfg = resolveActiveMirrorBackupConfig();
      writeMirrorSidecar({
        enabled: nextMirrorCfg.enabled,
        dir: nextMirrorCfg.customDir,
      });

      let sessionCount = 0;
      try {
        const cntRes = db.exec("SELECT COUNT(*) FROM sessions WHERE deleted_at IS NULL");
        sessionCount = Number(cntRes?.[0]?.values?.[0]?.[0] ?? 0);
      } catch {
        sessionCount = 0;
      }

      writeCrashLog(`[DB] Manually restored database from ${chosenPath} (sessions=${sessionCount})`);
      return {
        ok: true,
        filePath: chosenPath,
        sessionCount,
        status: buildMirrorStatusSnapshot(),
      };
    } catch (err: any) {
      return {
        ok: false,
        error: err?.message || "Invalid or unreadable SQLite backup file.",
      };
    }
  });

  ipcMain.handle("get-is-running", () => isRunning);

  ipcMain.handle("db:delete-session", (_event, id: string) => {
    if (!db) return { success: false, error: "Database not initialized" };
    try {
      db.run("BEGIN TRANSACTION");
      db.run("DELETE FROM laps WHERE session_id = ?", [id]);
      db.run("DELETE FROM distractions WHERE session_id = ?", [id]);
      db.run("DELETE FROM sessions WHERE id = ?", [id]);
      db.run("COMMIT");
      saveDatabase("high-value");
      return { success: true };
    } catch (e: any) {
      try {
        db.run("ROLLBACK");
      } catch {}
      return { success: false, error: e.message };
    }
  });

  ipcMain.on(
    "update-running-state",
    (_event, snapshotOrRunning: any, legacyElapsedMs?: number) => {
      const payload =
        snapshotOrRunning && typeof snapshotOrRunning === "object"
          ? {
              status:
                snapshotOrRunning.status === "running" ||
                snapshotOrRunning.status === "paused"
                  ? snapshotOrRunning.status
                  : "idle",
              elapsedMs: Number.isFinite(snapshotOrRunning.elapsedMs)
                ? snapshotOrRunning.elapsedMs
                : 0,
              lectureName:
                typeof snapshotOrRunning.lectureName === "string"
                  ? snapshotOrRunning.lectureName
                  : "",
              subject:
                typeof snapshotOrRunning.subject === "string"
                  ? snapshotOrRunning.subject
                  : "General",
              chapter:
                typeof snapshotOrRunning.chapter === "string" &&
                snapshotOrRunning.chapter.trim()
                  ? snapshotOrRunning.chapter.trim()
                  : null,
              subtractedMs: Number.isFinite(snapshotOrRunning.subtractedMs)
                ? snapshotOrRunning.subtractedMs
                : 0,
              voiceWakeStage:
                snapshotOrRunning.voiceWakeStage === "standby" ||
                snapshotOrRunning.voiceWakeStage === "awake"
                  ? snapshotOrRunning.voiceWakeStage
                  : "off",
              voiceStatus:
                snapshotOrRunning.voiceStatus === "starting" ||
                snapshotOrRunning.voiceStatus === "listening" ||
                snapshotOrRunning.voiceStatus === "error"
                  ? snapshotOrRunning.voiceStatus
                  : "off",
              voiceFeedback:
                typeof snapshotOrRunning.voiceFeedback === "string"
                  ? snapshotOrRunning.voiceFeedback
                  : null,
              mode:
                snapshotOrRunning.mode === "pomodoro"
                  ? "pomodoro"
                  : "stopwatch",
              phase:
                snapshotOrRunning.phase === "pomodoro" ||
                snapshotOrRunning.phase === "overtime" ||
                snapshotOrRunning.phase === "break"
                  ? snapshotOrRunning.phase
                  : "stopwatch",
              targetMs: Number.isFinite(snapshotOrRunning.targetMs)
                ? snapshotOrRunning.targetMs
                : 0,
              round: Number.isFinite(snapshotOrRunning.round)
                ? snapshotOrRunning.round
                : 0,
              roundsBeforeLong: Number.isFinite(
                snapshotOrRunning.roundsBeforeLong,
              )
                ? snapshotOrRunning.roundsBeforeLong
                : 0,
              breakRemainingSec: Number.isFinite(
                snapshotOrRunning.breakRemainingSec,
              )
                ? snapshotOrRunning.breakRemainingSec
                : 0,
              onBreak: Boolean(snapshotOrRunning.onBreak),
              microBreak:
                snapshotOrRunning.microBreak &&
                typeof snapshotOrRunning.microBreak === "object"
                  ? snapshotOrRunning.microBreak
                  : null,
              flowOfferMinutes:
                typeof snapshotOrRunning.flowOfferMinutes === "number" &&
                Number.isFinite(snapshotOrRunning.flowOfferMinutes)
                  ? snapshotOrRunning.flowOfferMinutes
                  : null,
              undoHint:
                snapshotOrRunning.undoHint &&
                typeof snapshotOrRunning.undoHint === "object"
                  ? snapshotOrRunning.undoHint
                  : null,
              receivedAt: Date.now(),
            }
          : {
              status: snapshotOrRunning ? "running" : "idle",
              elapsedMs: Number.isFinite(legacyElapsedMs)
                ? (legacyElapsedMs as number)
                : 0,
              lectureName: "",
              subject: "General",
              subtractedMs: 0,
              voiceWakeStage: "off",
              voiceStatus: "off",
              voiceFeedback: null,
              mode: "stopwatch",
              phase: "stopwatch",
              targetMs: 0,
              round: 0,
              roundsBeforeLong: 0,
              breakRemainingSec: 0,
              onBreak: false,
              receivedAt: Date.now(),
            };

      const newRunning = payload.status === "running";
      if (payload.status !== currentTimerStatus) {
        currentTimerStatus = payload.status;
        idleNudgeManager.onTimerStatusChanged(payload.status);
      }
      if (payload.onBreak !== currentOnBreak) {
        currentOnBreak = payload.onBreak;
        idleNudgeManager.onBreakStateChanged(payload.onBreak);
      }
      if (newRunning !== isRunning) {
        isRunning = newRunning;
        updateTrayMenu();
      }
      rendererVoiceStateSummary = `${payload.voiceStatus}:${payload.voiceWakeStage}`;
      latestMiniSnapshot = payload;
      safeSend(miniWindow, "stopwatch-state-update", payload);
    },
  );

  ipcMain.handle("confirm-quit", () => {
    app.isQuitting = true;
    app.quit();
  });

  ipcMain.on("mini-command", (_event, command: string) => {
    const allowed = new Set([
      "toggle",
      "start",
      "pause",
      "subtract-15",
      "save",
      "skip-break",
      "take-break",
      "micro-start",
      "micro-postpone",
      "micro-skip",
      "flow-break",
      "flow-dismiss",
      "mini-undo",
    ]);
    const normalized =
      command === "space"
        ? "toggle"
        : command === "ctrl+s"
          ? "save"
          : command;
    if (allowed.has(normalized)) {
      safeSend(mainWindow, "global-shortcut", normalized);
    }
  });

  ipcMain.handle("minimize-to-tray", () => {
    hideMainToTray(false);
  });

  ipcMain.on("sync-elapsed-to-main", (_event, elapsedMs: number) =>
    safeSend(
      mainWindow,
      "sync-elapsed-from-mini",
      Number.isFinite(elapsedMs) ? elapsedMs : 0,
    ),
  );
  ipcMain.on("distraction-stop-with-name", (_event, name: string) =>
    safeSend(mainWindow, "distraction-stop-with-name", name),
  );

  ipcMain.handle("restore-main-window", () => {
    exitMiniWindowMode();
  });
  ipcMain.handle("mini-minimize-to-taskbar", () => {
    minimizeMiniToTaskbar();
  });
  ipcMain.handle("restore-main-window-and-close", () => {
    restoreMainWindowState();
    safeSend(mainWindow, "before-close");
  });

  ipcMain.handle("resize-mini-window", (_event, w: number, h: number) => {
    try {
      if (
        miniWindow &&
        !miniWindow.isDestroyed() &&
        Number.isFinite(w) &&
        Number.isFinite(h)
      )
        miniWindow.setSize(Math.round(w), Math.round(h));
    } catch (e) {}
  });
  ipcMain.handle("set-mini-max-size", (_event, w: number, h: number) => {
    try {
      if (
        miniWindow &&
        !miniWindow.isDestroyed() &&
        Number.isFinite(w) &&
        Number.isFinite(h)
      ) {
        const [minW, minH] = miniWindow.getMinimumSize();
        miniWindow.setMaximumSize(Math.max(w, minW), Math.max(h, minH));
      }
    } catch (e) {}
  });
  ipcMain.handle("set-mini-min-size", (_event, w: number, h: number) => {
    try {
      if (
        miniWindow &&
        !miniWindow.isDestroyed() &&
        Number.isFinite(w) &&
        Number.isFinite(h)
      ) {
        const [maxW, maxH] = miniWindow.getMaximumSize();
        miniWindow.setMinimumSize(Math.min(w, maxW), Math.min(h, maxH));
      }
    } catch (e) {}
  });
  ipcMain.on("focus-mini-window", () => {
    if (miniWindow && !miniWindow.isDestroyed()) miniWindow.focus();
  });

  ipcMain.handle("mini:get-dock-state", () => getMiniDockStatePayload());

  ipcMain.handle(
    "mini:set-dock-expanded",
    (_event, expanded: boolean | { expanded?: boolean }) => {
      const flag =
        typeof expanded === "object" && expanded !== null
          ? Boolean(expanded.expanded)
          : Boolean(expanded);
      if (miniDockPrefs.mode === "floating") {
        miniDockExpanded = true;
      } else {
        miniDockExpanded = flag || isMiniPromptCurrentlyActive();
      }
      applyMiniLayout();
      return getMiniDockStatePayload();
    },
  );

  ipcMain.handle("mini:set-dock-wide-clock", (_event, wide: boolean) => {
    const flag = Boolean(wide);
    if (flag !== miniDockWideClock) {
      miniDockWideClock = flag;
      if (
        miniDockPrefs.mode === "docked" &&
        !miniDockExpanded &&
        !isMiniPromptCurrentlyActive()
      ) {
        applyMiniLayout();
      }
    }
    return { ok: true };
  });

  ipcMain.handle("mini:toggle-dock-mode", () => {
    const disp = getMiniDisplay();
    if (miniDockPrefs.mode === "docked") {
      const currentDockedBounds = computeDockedBounds({
        workArea: disp.workArea,
        edge: miniDockPrefs.edge,
        dockedY: miniDockPrefs.dockedY,
        expanded: true,
        promptExtraHeight: 0,
      });
      const fallbackFloatX =
        miniDockPrefs.edge === "right"
          ? disp.workArea.x +
            Math.max(0, disp.workArea.width - MINI_BASE_WIDTH - 20)
          : disp.workArea.x + 20;
      const nextFloatBounds = clampFloatingBounds(
        miniDockPrefs.floatBounds ?? {
          x: fallbackFloatX,
          y: currentDockedBounds.y,
          width: MINI_BASE_WIDTH,
          height: MINI_BASE_HEIGHT,
        },
        disp.workArea,
        0,
      );
      miniDockPrefs = {
        ...miniDockPrefs,
        mode: "floating",
        floatBounds: nextFloatBounds,
      };
      miniDockExpanded = true;
    } else {
      const b =
        miniWindow && !miniWindow.isDestroyed()
          ? miniWindow.getBounds()
          : clampFloatingBounds(miniDockPrefs.floatBounds, disp.workArea, 0);
      const distLeft = Math.max(0, b.x - disp.workArea.x);
      const distRight = Math.max(
        0,
        disp.workArea.x + disp.workArea.width - (b.x + b.width),
      );
      const closerEdge: MiniDockEdge = distLeft <= distRight ? "left" : "right";
      const maxDockY = Math.max(
        disp.workArea.y,
        disp.workArea.y + disp.workArea.height - MINI_COLLAPSED_HEIGHT,
      );
      const clampedY = Math.min(
        maxDockY,
        Math.max(disp.workArea.y, Math.round(b.y)),
      );
      miniDockPrefs = {
        ...miniDockPrefs,
        mode: "docked",
        edge: closerEdge,
        dockedY: clampedY,
      };
      miniDockExpanded = isCursorOverMiniBounds() || isMiniPromptCurrentlyActive();
    }
    saveMiniDockPrefsToDb(miniDockPrefs, true);
    applyMiniLayout();
    return getMiniDockStatePayload();
  });

  ipcMain.handle("mini:drag-start", () => {
    if (!miniWindow || miniWindow.isDestroyed()) return { ok: false };
    try {
      const b = miniWindow.getBounds();
      const pt = screen.getCursorScreenPoint();
      miniIsDragging = true;
      miniDragSession = {
        startCursorX: pt.x,
        startCursorY: pt.y,
        startWinX: b.x,
        startWinY: b.y,
        width: b.width,
        height: b.height,
      };
      return { ok: true };
    } catch {
      miniIsDragging = false;
      miniDragSession = null;
      return { ok: false };
    }
  });

  ipcMain.on("mini:drag-move", () => {
    if (!miniIsDragging || !miniDragSession || !miniWindow || miniWindow.isDestroyed()) {
      return;
    }
    try {
      const pt = screen.getCursorScreenPoint();
      const rawX = miniDragSession.startWinX + (pt.x - miniDragSession.startCursorX);
      const rawY = miniDragSession.startWinY + (pt.y - miniDragSession.startCursorY);
      const disp = screen.getDisplayNearestPoint(pt);
      const moved = resolveDragMoveBounds({
        workArea: disp.workArea,
        rawX,
        rawY,
        width: miniDragSession.width,
        height: miniDragSession.height,
      });
      miniInternalBoundsUpdate = true;
      miniWindow.setBounds(moved);
      setImmediate(() => {
        miniInternalBoundsUpdate = false;
      });
    } catch {}
  });

  ipcMain.handle("mini:drag-end", () => {
    if (!miniWindow || miniWindow.isDestroyed()) {
      miniIsDragging = false;
      miniDragSession = null;
      return getMiniDockStatePayload();
    }
    const wasDragging = miniIsDragging;
    miniIsDragging = false;
    miniDragSession = null;
    if (!wasDragging) {
      return getMiniDockStatePayload();
    }
    try {
      const b = miniWindow.getBounds();
      const disp = screen.getDisplayMatching(b);
      const dropped = resolveDragDropDockState({
        bounds: b,
        workArea: disp.workArea,
        previousMode: miniDockPrefs.mode,
        previousEdge: miniDockPrefs.edge,
      });
      if (dropped.mode === "docked") {
        miniDockPrefs = {
          ...miniDockPrefs,
          mode: "docked",
          edge: dropped.edge,
          dockedY: dropped.dockedY,
        };
      } else {
        const promptExtra = isMiniPromptCurrentlyActive()
          ? Math.max(64, miniPromptExtraHeight || MINI_NUDGE_BASE_EXTRA_HEIGHT)
          : 0;
        const baseH = Math.max(MINI_FLOAT_MIN_HEIGHT, b.height - promptExtra);
        miniDockPrefs = {
          mode: "floating",
          edge: dropped.edge,
          dockedY: dropped.dockedY,
          floatBounds: clampFloatingBounds(
            { x: b.x, y: b.y, width: b.width, height: baseH },
            disp.workArea,
            0,
          ),
        };
        miniDockExpanded = true;
      }
      saveMiniDockPrefsToDb(miniDockPrefs, true);
      applyMiniLayout();
      enforceMiniAlwaysOnTop(miniWindow, { allowMoveTop: false });
    } catch {}
    return getMiniDockStatePayload();
  });

  ipcMain.handle(
    "voice:start",
    async (_event, options?: { wakeWord?: string; extraTags?: string[] }) => {
      return voiceEngine.start(options);
    },
  );
  ipcMain.handle("voice:stop", async () => {
    return voiceEngine.stop();
  });
  ipcMain.handle("voice:status", () => {
    return voiceEngine.getStatus();
  });

  ipcMain.handle("voice:get-model-status", () => {
    return getModelStatus();
  });

  ipcMain.handle("voice:prepare-model", async () => {
    try {
      await ensureModelReady((progress) => {
        safeSend(mainWindow, "voice:model-progress", progress);
        safeSend(miniWindow, "voice:model-progress", progress);
      });
      const modelUrl = await startLocalModelServer();
      return {
        ok: true,
        modelUrl,
        status: getModelStatus(),
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      return {
        ok: false,
        error: msg,
        status: getModelStatus(),
      };
    }
  });

  ipcMain.handle("voice:delete-model", () => {
    return deleteModel();
  });

  const geminiDbHooks: GeminiBridgeDbHooks = {
    safeStorage,
    getSetting: (key: string) => {
      if (!db) return null;
      let stmt: any = null;
      try {
        stmt = db.prepare("SELECT value FROM app_settings WHERE key = ?");
        stmt.bind([key]);
        if (stmt.step()) {
          const row = stmt.getAsObject();
          return typeof row.value === "string" ? row.value : String(row.value ?? "");
        }
        return null;
      } catch {
        return null;
      } finally {
        if (stmt) stmt.free();
      }
    },
    setSetting: (key: string, value: string) => {
      if (!db) return;
      const nowIso = new Date().toISOString();
      db.run(
        "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
        [key, value, nowIso],
      );
      saveDatabase("high-value");
    },
    deleteSetting: (key: string) => {
      if (!db) return;
      db.run("DELETE FROM app_settings WHERE key = ?", [key]);
      saveDatabase("high-value");
    },
  };
  const getGeminiDbHooks = (): GeminiBridgeDbHooks => geminiDbHooks;

  ipcMain.handle("voice:get-all-model-statuses", () => {
    return getAllVoiceModelStatuses();
  });

  ipcMain.handle("voice:prepare-silero", async () => {
    try {
      await ensureSileroModelReady((progress) => {
        safeSend(mainWindow, "voice:model-progress", progress);
        safeSend(miniWindow, "voice:model-progress", progress);
      });
      const runtime = await getHybridRuntimeUrls({ downloadSileroIfMissing: false });
      return { ok: true, sileroUrl: runtime.sileroUrl, statuses: runtime.statuses };
    } catch (err: any) {
      return {
        ok: false,
        error: err?.message || String(err),
        statuses: getAllVoiceModelStatuses(),
      };
    }
  });

  ipcMain.handle("voice:delete-silero", () => {
    return deleteSileroModel();
  });

  ipcMain.handle("voice:prepare-whisper", async () => {
    try {
      await ensureWhisperModelReady((progress) => {
        safeSend(mainWindow, "voice:model-progress", progress);
        safeSend(miniWindow, "voice:model-progress", progress);
      });
      const runtime = await getHybridRuntimeUrls({ downloadSileroIfMissing: false });
      return {
        ok: true,
        hfModelRootUrl: runtime.hfModelRootUrl,
        ortBaseUrl: runtime.ortBaseUrl,
        statuses: runtime.statuses,
      };
    } catch (err: any) {
      return {
        ok: false,
        error: err?.message || String(err),
        statuses: getAllVoiceModelStatuses(),
      };
    }
  });

  ipcMain.handle("voice:delete-whisper", () => {
    return deleteWhisperModel();
  });

  ipcMain.handle(
    "voice:prepare-hybrid-runtime",
    async (_event, options?: { downloadSileroIfMissing?: boolean }) => {
      try {
        const runtime = await getHybridRuntimeUrls({
          downloadSileroIfMissing: Boolean(options?.downloadSileroIfMissing),
          onProgress: (progress) => {
            safeSend(mainWindow, "voice:model-progress", progress);
            safeSend(miniWindow, "voice:model-progress", progress);
          },
        });
        return { ok: true, ...runtime };
      } catch (err: any) {
        return {
          ok: false,
          error: err?.message || String(err),
          statuses: getAllVoiceModelStatuses(),
        };
      }
    },
  );

  ipcMain.handle("voice:get-gemini-config", () => {
    return getGeminiConfigStatus(getGeminiDbHooks());
  });

  ipcMain.handle(
    "voice:set-gemini-config",
    (_event, options: { apiKey?: string; model?: string }) => {
      return setGeminiConfig(getGeminiDbHooks(), options || {});
    },
  );

  ipcMain.handle("voice:clear-gemini-key", () => {
    return clearGeminiKey(getGeminiDbHooks());
  });

  ipcMain.handle("voice:get-api-key-pool", () => {
    return getGeminiApiKeyPool(getGeminiDbHooks());
  });

  ipcMain.handle(
    "voice:add-api-key",
    (_event, options: { apiKey: string; label?: string }) => {
      return addGeminiApiKeyToPool(getGeminiDbHooks(), options);
    },
  );

  ipcMain.handle("voice:remove-api-key", (_event, options: { id: string }) => {
    return removeGeminiApiKeyFromPool(getGeminiDbHooks(), options?.id || "");
  });

  ipcMain.handle("voice:reset-key-cooldowns", () => {
    return resetGeminiKeyCooldowns(getGeminiDbHooks());
  });

  ipcMain.handle(
    "voice:test-gemini-key",
    async (_event, options?: { apiKey?: string; model?: string }) => {
      return testGeminiKey(getGeminiDbHooks(), options);
    },
  );

  ipcMain.handle(
    "voice:gemini-interpret",
    async (_event, req: GeminiInterpretRequest) => {
      return interpretAudioWithGemini(getGeminiDbHooks(), req);
    },
  );

  ipcMain.handle(
    "tts:synthesize-neural",
    async (_event, req: NeuralTtsSynthRequest) => {
      return synthesizeNeuralTts(req);
    },
  );

  const queryStagingLogs = (limit: number = 14): StagingPushLogRow[] => {
    if (!db) return [];
    let stmt: any = null;
    try {
      const rows: StagingPushLogRow[] = [];
      stmt = db.prepare(
        "SELECT date, status, pushed_at, sessions_pushed, last_error, pushed_session_ids FROM staging_push_log ORDER BY date DESC LIMIT ?",
      );
      stmt.bind([Math.max(1, Math.min(60, Math.round(limit)))]);
      while (stmt.step()) {
        const r = stmt.getAsObject();
        let parsedIds: string[] = [];
        if (typeof r.pushed_session_ids === "string" && r.pushed_session_ids) {
          try {
            const p = JSON.parse(r.pushed_session_ids);
            if (Array.isArray(p)) parsedIds = p.map(String);
          } catch {}
        }
        rows.push({
          date: String(r.date ?? ""),
          status: String(r.status ?? "failed"),
          pushedAt: typeof r.pushed_at === "string" && r.pushed_at ? r.pushed_at : null,
          sessionsPushed: Math.max(0, Math.round(Number(r.sessions_pushed ?? 0) || 0)),
          lastError:
            typeof r.last_error === "string" && r.last_error ? r.last_error : null,
          pushedSessionIds: parsedIds,
        });
      }
      return rows;
    } catch (error: any) {
      writeCrashLog(`queryStagingLogs failed: ${error?.stack || String(error)}`);
      return [];
    } finally {
      if (stmt) stmt.free();
    }
  };

  stagingSyncScheduler = new StagingSyncScheduler({
    safeStorage,
    getSetting: geminiDbHooks.getSetting,
    setSetting: geminiDbHooks.setSetting,
    deleteSetting: geminiDbHooks.deleteSetting,
    getAllSessions: () =>
      querySessions("deleted_at IS NULL", "created_at ASC", [], "staging:getAllSessions"),
    getActiveSessionRunning: () => {
      if (!db) return Boolean(isRunning);
      let stmt: any = null;
      try {
        stmt = db.prepare("SELECT payload FROM active_timer_state WHERE id = 1");
        if (stmt.step()) {
          const row = stmt.getAsObject();
          if (typeof row.payload === "string" && row.payload.trim()) {
            const parsed = JSON.parse(row.payload);
            if (parsed?.status === "running") return true;
            if (parsed?.status === "idle" || parsed?.status === "paused") return false;
          }
        }
      } catch {
        // fallback to in-memory running flag
      } finally {
        if (stmt) stmt.free();
      }
      return Boolean(isRunning);
    },
    getPushLogs: queryStagingLogs,
    upsertPushLog: (entry: StagingPushLogRow) => {
      if (!db) return;
      try {
        db.run(
          `INSERT OR REPLACE INTO staging_push_log (
            date, status, pushed_at, sessions_pushed, last_error, pushed_session_ids
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            entry.date,
            entry.status,
            entry.pushedAt ?? null,
            Math.max(0, Math.round(entry.sessionsPushed || 0)),
            entry.lastError ?? null,
            JSON.stringify(entry.pushedSessionIds ?? []),
          ],
        );
        saveDatabase();
      } catch (error: any) {
        writeCrashLog(`upsertPushLog failed: ${error?.stack || String(error)}`);
      }
    },
    onStatusUpdated: (status, notify) => {
      safeSend(mainWindow, "staging:status-updated", { status, notify });
    },
    logInfo: (msg) => {
      console.log(msg);
    },
  });

  ipcMain.handle("staging:test-connection", async () => {
    if (!stagingSyncScheduler) {
      return { ok: false, error: "Staging scheduler not initialized" };
    }
    return stagingSyncScheduler.testConnection();
  });

  ipcMain.handle("staging:push-date", async (_event, dateIst?: string) => {
    if (!stagingSyncScheduler) {
      return { ok: false, error: "Staging scheduler not initialized" };
    }
    return stagingSyncScheduler.pushDate(dateIst, { isAuto: false });
  });

  ipcMain.handle("staging:get-status", () => {
    if (!stagingSyncScheduler) {
      return {
        enabled: false,
        webhookUrl: "",
        pushTimeIst: "23:55",
        pushEmptyDays: false,
        hasSecret: false,
        nextScheduledPushIst: null,
        lastPushedDate: null,
        lastPushedAt: null,
        lastSessionsPushed: 0,
        lastError: null,
        recentLogs: [],
      };
    }
    return stagingSyncScheduler.getStatus();
  });

  ipcMain.handle("staging:save-secret", (_event, secret: string) => {
    if (!stagingSyncScheduler) {
      return { ok: false, hasSecret: false };
    }
    return stagingSyncScheduler.saveSecret(secret);
  });

  ipcMain.handle("staging:has-secret", () => {
    return {
      hasSecret: stagingSyncScheduler ? stagingSyncScheduler.hasSecret() : false,
    };
  });

  ipcMain.handle("presence:get-model-status", () => {
    return getPresenceModelStatus();
  });

  ipcMain.handle("presence:prepare-model", async () => {
    try {
      await ensurePresenceModelReady((progress) => {
        safeSend(mainWindow, "presence:model-progress", progress);
      });
      const { modelUrl, wasmRootUrl } = await startLocalPresenceServer();
      return {
        ok: true,
        modelUrl,
        wasmRootUrl,
        status: getPresenceModelStatus(),
      };
    } catch (err: any) {
      const msg = err?.message || String(err);
      return {
        ok: false,
        error: msg,
        status: getPresenceModelStatus(),
      };
    }
  });

  ipcMain.handle("presence:delete-model", () => {
    return deletePresenceModel();
  });

  ipcMain.handle("app:get-idle-nudge-config", () => {
    return idleNudgeManager.getStatus();
  });

  ipcMain.handle("app:get-idle-nudge-status", () => {
    return idleNudgeManager.getDetailedStatus();
  });

  ipcMain.handle("idle-nudge-get-mini-state", () => {
    return latestNudgePayload;
  });

  ipcMain.handle("idle-nudge-get-main-state", () => {
    return latestMainNudgePayload;
  });

  ipcMain.handle("nudge:get-state", () => {
    return {
      ...latestStandaloneNudgePayload,
      theme: activeWindowTheme,
    };
  });

  ipcMain.handle("nudge:set-snooze-open", (_event, open: boolean) => {
    standaloneNudgeSnoozeOpen = Boolean(open);
    idleNudgeManager.setInteracting(standaloneNudgeSnoozeOpen);
    applyStandaloneNudgeBounds();
    return { ok: true };
  });

  ipcMain.handle("nudge:focus-window", () => {
    if (nudgeWindow && !nudgeWindow.isDestroyed() && nudgeWindow.isVisible()) {
      try {
        nudgeWindow.focus();
      } catch {}
    }
    return { ok: true };
  });

  ipcMain.handle("idle-nudge-set-main-hover", (_event, hovering: boolean) => {
    miniMainNudgeHover = Boolean(hovering);
    return { ok: true };
  });

  ipcMain.handle(
    "app:set-idle-nudge-config",
    (
      _event,
      patch: { enabled?: boolean; firstMinutes?: number; repeatMinutes?: number },
    ) => {
      const next = idleNudgeManager.configure(patch || {});
      const nowIso = new Date().toISOString();
      try {
        if (db) {
          db.run(
            "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
            ["idle_nudge_enabled", String(next.enabled), nowIso],
          );
          db.run(
            "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
            ["idle_nudge_first_minutes", String(next.firstMinutes), nowIso],
          );
          db.run(
            "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
            ["idle_nudge_repeat_minutes", String(next.repeatMinutes), nowIso],
          );
          saveDatabase();
        }
      } catch {}
      return idleNudgeManager.getStatus();
    },
  );

  ipcMain.handle("idle-nudge-snooze", (_event, minutes: number = 60) => {
    return idleNudgeManager.snooze(minutes);
  });

  ipcMain.handle("idle-nudge-clear-snooze", () => {
    return idleNudgeManager.clearSnooze();
  });

  ipcMain.handle(
    "idle-nudge-dismiss",
    (_event, reason?: "acknowledged" | "ignored") => {
      idleNudgeManager.dismiss(reason === "ignored" ? "ignored" : "acknowledged");
      return { ok: true };
    },
  );

  ipcMain.handle(
    "idle-nudge-set-interacting",
    (_event, interacting: boolean) => {
      idleNudgeManager.setInteracting(Boolean(interacting));
      return { ok: true };
    },
  );

  ipcMain.handle("mini-resize-for-snooze", (_event, expanded: boolean) => {
    const ok = resizeMiniPromptHeight(Boolean(expanded), 80);
    return { ok };
  });

  ipcMain.handle(
    "app:resize-mini-prompt",
    (_event, expanded: boolean, extraHeight = 80) => {
      const ok = resizeMiniPromptHeight(Boolean(expanded), extraHeight);
      return { ok };
    },
  );

  ipcMain.handle("idle-nudge-test", async () => {
    await idleNudgeManager.testBlinkNow();
    return { ok: true };
  });

  const readDbSettingValue = (key: string): string | null => {
    if (!db) return null;
    try {
      const stmt = db.prepare("SELECT value FROM app_settings WHERE key = ?");
      stmt.bind([key]);
      let found: string | null = null;
      if (stmt.step()) {
        const row = stmt.getAsObject();
        if (row.value !== undefined && row.value !== null) {
          found = String(row.value);
        }
      }
      stmt.free();
      return found;
    } catch {
      return null;
    }
  };

  const getLaunchAtStartupState = () => {
    const isPackagedWin = app.isPackaged && process.platform === "win32";
    const launchVal = readDbSettingValue("launch_at_startup");
    const legacyVal = readDbSettingValue("voice_wake_on_startup");
    let dbEnabled = isPackagedWin;
    if (launchVal !== null) {
      dbEnabled = launchVal !== "false";
    } else if (legacyVal !== null && !isPackagedWin) {
      dbEnabled = legacyVal === "true";
    }

    let osEnabled = dbEnabled;
    if (
      app.isPackaged &&
      (process.platform === "win32" || process.platform === "darwin")
    ) {
      try {
        const loginSettings = app.getLoginItemSettings({
          path: process.execPath,
          args: ["--hidden"],
        });
        const legacyLogin = app.getLoginItemSettings({
          path: process.execPath,
          args: ["--hidden-voice"],
        });
        const defaultSettings = app.getLoginItemSettings();
        osEnabled =
          launchVal !== null
            ? dbEnabled
            : Boolean(
                loginSettings.openAtLogin ||
                  legacyLogin.openAtLogin ||
                  defaultSettings.openAtLogin ||
                  dbEnabled,
              );
      } catch {}
    }
    return {
      enabled: osEnabled,
      packaged: app.isPackaged,
    };
  };

  const setLaunchAtStartupState = (enabled: boolean) => {
    const flag = Boolean(enabled);
    const nowIso = new Date().toISOString();
    try {
      if (db) {
        db.run(
          "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
          ["launch_at_startup", flag ? "true" : "false", nowIso],
        );
        db.run(
          "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
          ["voice_wake_on_startup", flag ? "true" : "false", nowIso],
        );
        saveDatabase();
      }
      if (
        app.isPackaged &&
        (process.platform === "win32" || process.platform === "darwin")
      ) {
        app.setLoginItemSettings({
          openAtLogin: flag,
          path: process.execPath,
          args: flag ? ["--hidden"] : [],
        });
      }
      return { ok: true, enabled: flag };
    } catch (err: any) {
      return { ok: false, enabled: flag, error: err?.message || String(err) };
    }
  };

  ipcMain.handle("app:get-launch-mode", () => ({
    hiddenVoice: isHiddenVoiceLaunch,
    hidden: isHiddenVoiceLaunch,
  }));

  ipcMain.handle("app:get-login-item", () => getLaunchAtStartupState());
  ipcMain.handle("app:set-login-item", (_event, enabled: boolean) =>
    setLaunchAtStartupState(enabled),
  );
  ipcMain.handle("app:get-wake-startup", () => getLaunchAtStartupState());
  ipcMain.handle("app:set-wake-startup", (_event, enabled: boolean) =>
    setLaunchAtStartupState(enabled),
  );

  ipcMain.handle("app:get-close-to-tray", () => ({
    enabled: closeToTrayEnabled,
  }));

  ipcMain.handle("app:set-close-to-tray", (_event, enabled: boolean) => {
    const flag = Boolean(enabled);
    closeToTrayEnabled = flag;
    const nowIso = new Date().toISOString();
    try {
      if (db) {
        db.run(
          "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
          ["close_to_tray", flag ? "true" : "false", nowIso],
        );
        saveDatabase();
      }
      return { ok: true, enabled: flag };
    } catch (err: any) {
      return { ok: false, enabled: flag, error: err?.message || String(err) };
    }
  });

  const handleVoiceWakeActivation = () => {
    const isMainVisible =
      Boolean(mainWindow) &&
      !mainWindow!.isDestroyed() &&
      mainWindow!.isVisible() &&
      !mainWindow!.isMinimized();
    const isMiniVisible =
      Boolean(miniWindow) &&
      !miniWindow!.isDestroyed() &&
      miniWindow!.isVisible() &&
      !miniWindow!.isMinimized();

    const isMainMinimized = Boolean(
      mainWindow && !mainWindow.isDestroyed() && mainWindow.isMinimized(),
    );

    const decision = decideVoiceWakeWindowAction({
      isMainVisible,
      isMiniVisible,
      isMainMinimized,
    });

    if (decision.action === "keep_mini") {
      miniSentToBack = false;
      enforceMiniAlwaysOnTop(miniWindow);
      startMiniTopmostWatchdog(miniWindow);
      safeSend(mainWindow, "get-stopwatch-state");
    } else if (decision.action === "reveal_main") {
      bringMainWindowToFront(mainWindow);
    }

    return {
      mode: decision.mode,
      revealedMini: decision.revealedMini,
      revealedMain: decision.revealedMain,
    };
  };

  ipcMain.handle("app:reveal-from-voice", () => handleVoiceWakeActivation());

  ipcMain.handle("app:voice-wake-activate", () =>
    handleVoiceWakeActivation(),
  );

  ipcMain.handle("app:send-window-to-back", () => sendWindowToBack());

  ipcMain.handle("voice:set-power-save-blocker", (_event, enabled: boolean) => {
    const active = setVoicePowerSaveBlocked(Boolean(enabled));
    return { ok: true, active };
  });

  ipcMain.handle("app:open-main-from-voice", () => {
    bringMainWindowToFront(mainWindow);
    return { ok: true };
  });

  ipcMain.handle("app:minimize-from-voice", async () => {
    if (miniWindow && !miniWindow.isDestroyed() && miniWindow.isVisible()) {
      minimizeMiniToTaskbar();
      return { ok: true, mode: "taskbar" as const };
    }
    if (
      mainWindow &&
      !mainWindow.isDestroyed() &&
      mainWindow.isVisible() &&
      !mainWindow.isMinimized()
    ) {
      await enterMiniWindowMode({ focus: false });
      return { ok: true, mode: "mini" as const };
    }
    return { ok: true, mode: "unchanged" as const };
  });

  ipcMain.handle(
    "app:open-main-from-presence-pause",
    () => {
      bringMainWindowToFront(mainWindow);
      return { ok: true };
    },
  );

  ipcMain.handle("app:hide-to-tray-from-voice", () => {
    hideMainToTray(false);
    return { ok: true };
  });

  ipcMain.handle("app:toggle-mini-window", async () => {
    const visible = await toggleMiniWindowMode({ focus: false });
    return { visible };
  });

  ipcMain.handle("app:set-mini-window-mode", async (_event, enabled: boolean) => {
    const visible = await setMiniWindowMode(Boolean(enabled), { focus: false });
    return { visible };
  });

  ipcMain.handle(
    "app:set-titlebar-theme",
    (_event, requestedTheme: "light" | "dark") => {
      const next: "light" | "dark" =
        requestedTheme === "light" ? "light" : "dark";
      applyWindowThemeColors(next);
      if (db) {
        try {
          db.run(
            "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
            ["app_theme", next, new Date().toISOString()],
          );
          saveDatabase();
        } catch {}
      }
      return { ok: true };
    },
  );

  ipcMain.handle("app:get-version", () => app.getVersion());

  ipcMain.handle("get-update-state", () => ({
    status: currentUpdateStatus,
    version: isDownloadingUpdate
      ? activeDownloadInfo?.version
      : downloadedUpdateInfo?.version,
    releaseNotes: isDownloadingUpdate
      ? activeDownloadInfo?.releaseNotes
      : downloadedUpdateInfo?.releaseNotes,
    percent: isDownloadingUpdate ? lastDownloadPercent : undefined,
  }));

  ipcMain.handle("check-for-updates", async () => {
    if (!app.isPackaged) {
      return {
        ok: false,
        packaged: false,
        message: "Auto-update checks run in installed builds only.",
      };
    }

    if (isDownloadingUpdate) {
      isManualUpdateCheck = true;
      safeSend(mainWindow, "update-available", {
        version: activeDownloadInfo?.version ?? "",
        releaseNotes: activeDownloadInfo?.releaseNotes,
      });
      if (lastDownloadPercent > 0) {
        safeSend(mainWindow, "update-progress", {
          percent: lastDownloadPercent,
          version: activeDownloadInfo?.version,
        });
      }
      return { ok: true, packaged: true, downloading: true };
    }

    isManualUpdateCheck = true;
    try {
      await autoUpdater.checkForUpdates();
      return { ok: true, packaged: true };
    } catch (err: any) {
      const message = err?.message || String(err);
      if (isManualUpdateCheck) {
        isManualUpdateCheck = false;
        currentUpdateStatus = downloadedUpdateInfo ? "ready" : "error";
        if (downloadedUpdateInfo) {
          safeSend(mainWindow, "update-downloaded", downloadedUpdateInfo);
        } else {
          safeSend(mainWindow, "update-error", { message });
        }
      }
      return { ok: false, packaged: true, message };
    }
  });

  ipcMain.on("install-update-and-restart", () => {
    if (isInstallingUpdate) return;
    isInstallingUpdate = true;
    app.isQuitting = true;

    try {
      saveDatabase("quit");
    } catch (err) {
      writeCrashLog(`Pre-update DB save failed: ${err}`);
    }
    mirrorBackupScheduler.dispose();

    voiceEngine.forceStopSync();

    try {
      if (miniWindow && !miniWindow.isDestroyed()) {
        miniWindow.destroy();
        miniWindow = null;
      }
    } catch {}
    try {
      if (nudgeWindow && !nudgeWindow.isDestroyed()) {
        nudgeWindow.destroy();
        nudgeWindow = null;
      }
    } catch {}

    try {
      if (tray) {
        tray.destroy();
        tray = null;
      }
    } catch {}

    setImmediate(() => {
      autoUpdater.quitAndInstall(true, true);
    });
  });

  ipcMain.on("download-update", () => {
    if (isDownloadingUpdate) {
      return;
    }
    if (downloadedUpdateInfo) {
      safeSend(mainWindow, "update-downloaded", downloadedUpdateInfo);
      return;
    }
    autoUpdater.downloadUpdate().catch((err) => {
      console.warn("[UPDATER] Download failed:", err);
      writeCrashLog(`Download update failed: ${err}`);
      isDownloadingUpdate = false;
      if (isManualUpdateCheck) {
        isManualUpdateCheck = false;
        safeSend(mainWindow, "update-error", {
          message: err.message || String(err),
        });
      }
    });
  });
}

function attachRenderGuards(win: BrowserWindow, label: "main" | "mini" = "main") {
  let failures = 0;
  const MAX_FAILURES = 5;

  const handleFailure = () => {
    failures++;
    if (failures > MAX_FAILURES) {
      dialog.showErrorBox(
        "lapwork",
        "The app's interface keeps failing to load. Please reinstall the app.",
      );
      return;
    }
    if (!win.isDestroyed()) win.reload();
  };

  win.on("unresponsive", () => {
    if (label === "main" || win === mainWindow) {
      mainWindowUnresponsive = true;
      mainWindowLastUnresponsiveAt = Date.now();
    }
    void writeFreezeDiagnostic("window-unresponsive", { label });
  });

  win.on("responsive", () => {
    const stalledMs =
      (label === "main" || win === mainWindow) && mainWindowLastUnresponsiveAt > 0
        ? Date.now() - mainWindowLastUnresponsiveAt
        : 0;
    if (label === "main" || win === mainWindow) {
      mainWindowUnresponsive = false;
      mainWindowLastUnresponsiveAt = 0;
    }
    void writeFreezeDiagnostic("window-responsive", { label, stalledMs });
  });

  win.webContents.on("did-fail-load", (_event, errorCode, errorDescription) => {
    if (errorCode === -3) return; // aborted nav, not a real failure
    writeCrashLog(`Window failed to load: ${errorCode} - ${errorDescription}`);
    handleFailure();
  });

  win.webContents.on("render-process-gone", (_event, details) => {
    if (label === "main" || win === mainWindow) {
      mainWindowUnresponsive = false;
    }
    writeCrashLog(`Render process gone: ${details.reason}`);
    void writeFreezeDiagnostic("render-process-gone", {
      label,
      reason: details.reason,
      exitCode: details.exitCode,
    });
    handleFailure();
  });

  win.webContents.on("did-finish-load", () => {
    if (label === "main" || win === mainWindow) {
      mainWindowUnresponsive = false;
      mainWindowLastUnresponsiveAt = 0;
    }
    try {
      win.webContents.setBackgroundThrottling(false);
    } catch {}
    failures = 0;
  });
}

// ===== MINI WINDOW =====
async function createMiniWindow(options?: { focus?: boolean }) {
  const focusOnShow = options?.focus !== false;
  if (miniWindow && !miniWindow.isDestroyed()) {
    if (focusOnShow) miniWindow.focus();
    return;
  }

  const disp = getMiniDisplay();
  const promptActive = isMiniPromptCurrentlyActive();
  const effectiveExpanded =
    miniDockPrefs.mode === "floating" || miniDockExpanded || promptActive;
  const effectiveExtra = promptActive
    ? Math.max(64, Math.min(180, Math.round(miniPromptExtraHeight || MINI_NUDGE_BASE_EXTRA_HEIGHT)))
    : 0;
  const initialBounds =
    miniDockPrefs.mode === "floating"
      ? clampFloatingBounds(miniDockPrefs.floatBounds, disp.workArea, effectiveExtra)
      : computeDockedBounds({
          workArea: disp.workArea,
          edge: miniDockPrefs.edge,
          dockedY: miniDockPrefs.dockedY,
          expanded: effectiveExpanded,
          wideClock: miniDockWideClock,
          promptExtraHeight: effectiveExtra,
        });

  const miniIcon = loadAppIcon("window");
  const win = new BrowserWindow({
    x: initialBounds.x,
    y: initialBounds.y,
    width: initialBounds.width,
    height: initialBounds.height,
    minWidth:
      miniDockPrefs.mode === "floating"
        ? Math.min(MINI_FLOAT_MIN_WIDTH, disp.workArea.width)
        : initialBounds.width,
    minHeight:
      miniDockPrefs.mode === "floating"
        ? Math.min(MINI_FLOAT_MIN_HEIGHT + effectiveExtra, disp.workArea.height)
        : initialBounds.height,
    maxWidth:
      miniDockPrefs.mode === "floating"
        ? Math.min(MINI_FLOAT_MAX_WIDTH, disp.workArea.width)
        : initialBounds.width,
    maxHeight:
      miniDockPrefs.mode === "floating"
        ? Math.min(MINI_FLOAT_MAX_HEIGHT + effectiveExtra, disp.workArea.height)
        : initialBounds.height,
    frame: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    resizable: miniDockPrefs.mode === "floating",
    transparent: false,
    backgroundColor: INK_RULE_THEME[activeWindowTheme].surface,
    show: false,
    roundedCorners: miniDockPrefs.mode === "floating",
    ...(miniIcon ? { icon: miniIcon } : {}),
    webPreferences: {
      preload: path.join(app.getAppPath(), "electron", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      webSecurity: false,
      allowRunningInsecureContent: false,
    },
  });

  miniWindow = win;
  try {
    win.webContents.setBackgroundThrottling(false);
  } catch {}
  attachRenderGuards(win, "mini");

  let readyResolve: (() => void) | null = null;
  const readyPromise = new Promise<void>((resolve) => {
    readyResolve = resolve;
  });
  const readyFallbackTimer = setTimeout(() => {
    if (readyResolve) {
      readyResolve();
      readyResolve = null;
    }
  }, 1500);

  const isDev = !app.isPackaged;
  if (isDev) {
    win.loadURL("http://localhost:5173/mini.html");
  } else {
    win.loadFile(path.join(app.getAppPath(), "dist", "mini.html"));
  }

  win.once("ready-to-show", () => {
    clearTimeout(readyFallbackTimer);
    applyMiniLayout();
    if (focusOnShow) {
      win.show();
      win.focus();
    } else {
      win.showInactive();
    }
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {}
    enforceMiniAlwaysOnTop(win, { allowMoveTop: true });
    startMiniTopmostWatchdog(win);
    safeSend(win, "mini:dock-state", getMiniDockStatePayload());
    if (latestMiniSnapshot) {
      safeSend(win, "stopwatch-state-update", latestMiniSnapshot);
    }
    safeSend(mainWindow, "get-stopwatch-state");
    if (latestNudgePayload.active) {
      safeSend(win, "mini-nudge-state", latestNudgePayload);
    }
    if (readyResolve) {
      readyResolve();
      readyResolve = null;
    }
  });

  win.webContents.on("did-finish-load", () => {
    safeSend(win, "mini:dock-state", getMiniDockStatePayload());
    if (latestMiniSnapshot) {
      safeSend(win, "stopwatch-state-update", latestMiniSnapshot);
    }
    safeSend(mainWindow, "get-stopwatch-state");
    if (latestNudgePayload.active) {
      safeSend(win, "mini-nudge-state", latestNudgePayload);
    }
  });

  win.on("show", () => {
    miniSentToBack = false;
    enforceMiniAlwaysOnTop(win, { allowMoveTop: true });
    startMiniTopmostWatchdog(win);
  });
  win.on("restore", () => {
    miniSentToBack = false;
    enforceMiniAlwaysOnTop(win, { allowMoveTop: true });
    startMiniTopmostWatchdog(win);
  });
  win.on("moved", () => {
    if (
      miniIsDragging ||
      miniInternalBoundsUpdate ||
      win.isDestroyed() ||
      !win.isVisible() ||
      win.isMinimized()
    ) {
      return;
    }
    try {
      const b = win.getBounds();
      const d = screen.getDisplayMatching(b);
      const wa = d.workArea;
      const maxX = Math.max(wa.x, wa.x + wa.width - b.width);
      const maxY = Math.max(wa.y, wa.y + wa.height - b.height);
      const clampedX = Math.min(maxX, Math.max(wa.x, b.x));
      const clampedY = Math.min(maxY, Math.max(wa.y, b.y));
      if (Math.abs(clampedX - b.x) > 2 || Math.abs(clampedY - b.y) > 2) {
        miniInternalBoundsUpdate = true;
        win.setPosition(clampedX, clampedY);
        setImmediate(() => {
          miniInternalBoundsUpdate = false;
        });
      }
    } catch {}
  });
  win.on("resize", () => {
    if (
      miniInternalBoundsUpdate ||
      miniDockPrefs.mode !== "floating" ||
      miniIsDragging ||
      win.isDestroyed()
    ) {
      return;
    }
    miniIsResizing = true;
    if (miniResizeEndTimer !== null) {
      clearTimeout(miniResizeEndTimer);
    }
    miniResizeEndTimer = setTimeout(() => {
      miniResizeEndTimer = null;
      miniIsResizing = false;
    }, 250);
    try {
      const b = win.getBounds();
      const d = screen.getDisplayMatching(b);
      const extra = isMiniPromptCurrentlyActive()
        ? Math.max(64, Math.min(180, Math.round(miniPromptExtraHeight || MINI_NUDGE_BASE_EXTRA_HEIGHT)))
        : 0;
      const baseH = Math.max(MINI_FLOAT_MIN_HEIGHT, b.height - extra);
      const clamped = clampFloatingBounds(
        { x: b.x, y: b.y, width: b.width, height: baseH },
        d.workArea,
        0,
      );
      miniDockPrefs = {
        ...miniDockPrefs,
        floatBounds: clamped,
      };
      saveMiniDockPrefsToDb(miniDockPrefs, false);
    } catch {}
  });
  win.on("blur", () => {
    safeSend(win, "window-blur");
  });
  win.on("focus", () => safeSend(win, "window-focus"));
  win.on("hide", () => {
    stopMiniTopmostWatchdog();
  });
  win.on("minimize", () => {
    stopMiniTopmostWatchdog();
  });
  win.on("closed", () => {
    clearTimeout(readyFallbackTimer);
    if (readyResolve) {
      readyResolve();
      readyResolve = null;
    }
    stopMiniTopmostWatchdog();
    miniIsDragging = false;
    miniIsResizing = false;
    miniDragSession = null;
    miniPromptExtraHeight = 0;
    miniDockExpanded = false;
    miniWindow = null;
    if (
      !app.isQuitting &&
      !isInstallingUpdate &&
      idleNudgeManager.isNudgeActive() &&
      idleNudgeManager.getActiveTarget() === "mini"
    ) {
      void idleNudgeManager.handoffActiveSurface();
    }
  });

  await readyPromise;
}

// ===== MAIN WINDOW =====
function createWindow() {
  const winIcon = loadAppIcon("window");
  const primaryWorkArea = screen.getPrimaryDisplay().workAreaSize;
  const winW = Math.min(1180, primaryWorkArea.width);
  const winH = Math.min(740, primaryWorkArea.height);
  const minW = Math.min(880, primaryWorkArea.width);
  const minH = Math.min(600, primaryWorkArea.height);
  const themeColors = INK_RULE_THEME[activeWindowTheme];

  mainWindow = new BrowserWindow({
    width: winW,
    height: winH,
    minWidth: minW,
    minHeight: minH,
    center: true,
    title: "lapwork",
    show: false,
    autoHideMenuBar: true,
    backgroundColor: themeColors.canvas,
    ...(process.platform === "win32"
      ? {
          titleBarStyle: "hidden" as const,
          titleBarOverlay: {
            color: themeColors.canvas,
            symbolColor: themeColors.ink2,
            height: 48,
          },
        }
      : {}),
    ...(winIcon ? { icon: winIcon } : {}),
    webPreferences: {
      preload: path.join(app.getAppPath(), "electron", "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      backgroundThrottling: false,
      webSecurity: false,
      allowRunningInsecureContent: false,
    },
  });
  mainWindow.setMenuBarVisibility(false);
  if (winIcon && process.platform === "win32") {
    mainWindow.setIcon(winIcon);
  }

  attachRenderGuards(mainWindow);
  try {
    mainWindow.webContents.setBackgroundThrottling(false);
  } catch {}

  const isDev = !app.isPackaged;
  if (isDev) {
    mainWindow.loadURL("http://localhost:5173");
    mainWindow.webContents.openDevTools({ mode: "detach" });
  } else {
    mainWindow.loadFile(path.join(app.getAppPath(), "dist", "index.html"));
  }

  mainWindow.once("ready-to-show", () => {
    if (isHiddenVoiceLaunch) {
      windowModeState.setInitialMaximized(false);
      const { seq } = windowModeState.beginHideToTray();
      windowModeState.endTransition(seq);
      try {
        mainWindow?.webContents.setBackgroundThrottling(false);
      } catch {}
      notifyWindowVisibility("tray");
    } else {
      windowModeState.setInitialMaximized(false);
      mainWindow?.show();
    }
  });

  mainWindow.webContents.once("did-finish-load", () => {
    if (isHiddenVoiceLaunch) {
      try {
        mainWindow?.webContents.setBackgroundThrottling(false);
      } catch {}
      notifyWindowVisibility("tray");
    }
  });

  mainWindow.on("show", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    mainWindowUnresponsive = false;
    try {
      mainWindow.webContents.setBackgroundThrottling(false);
      mainWindow.webContents.invalidate();
    } catch {}
    if (
      !windowModeState.shouldIgnoreRestoreEvent() &&
      windowModeState.getMode() !== "taskbar" &&
      !mainWindow.isMinimized()
    ) {
      notifyWindowVisibility("full");
    }
  });

  mainWindow.on("maximize", () => {
    windowModeState.onMainMaximize();
  });

  mainWindow.on("unmaximize", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    windowModeState.onMainUnmaximize({
      isMinimized: mainWindow.isMinimized(),
      isVisible: mainWindow.isVisible(),
    });
  });

  mainWindow.on("focus", () => {
    mainWindowUnresponsive = false;
  });

  mainWindow.on("restore", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (windowModeState.shouldIgnoreRestoreEvent()) {
      return;
    }
    bringMainWindowToFront(mainWindow);
  });

  mainWindow.on("minimize", () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const action = windowModeState.handleMinimizeEvent({
      isVisible: mainWindow.isVisible(),
      isMinimized: mainWindow.isMinimized(),
      isMaximized: mainWindow.isMaximized(),
    });
    if (action === "taskbar") {
      if (taskbarGuardTimer !== null) {
        clearTimeout(taskbarGuardTimer);
        taskbarGuardTimer = null;
      }
      notifyWindowVisibility("taskbar");
      return;
    }
    if (action === "ignore") {
      return;
    }
    void enterMiniWindowMode({ focus: false });
  });

  mainWindow.on("close", (event) => {
    if (app.isQuitting || isInstallingUpdate) {
      return;
    }
    event.preventDefault();
    if (closeToTrayEnabled) {
      hideMainToTray(true);
      return;
    }
    safeSend(mainWindow, "before-close");
  });

  mainWindow.on("closed", () => {
    mainWindow = null;
  });
}

// ===== APP LIFECYCLE =====
app.whenReady().then(async () => {
  if (!gotTheLock) {
    app.quit();
    return;
  }
  try {
    if (process.platform === "win32") {
      app.setAppUserModelId("com.lapwork.app");
    } else if (process.platform === "darwin") {
      const icon = loadAppIcon("window");
      if (icon && !icon.isEmpty() && app.dock) app.dock.setIcon(icon);
    }

    try {
      let lastInitErr: unknown = null;
      const bootRetryDelays = isHiddenVoiceLaunch ? [400, 800, 1200] : [300, 700];
      for (let attempt = 0; attempt <= bootRetryDelays.length; attempt++) {
        try {
          await initDatabase();
          lastInitErr = null;
          break;
        } catch (err) {
          lastInitErr = err;
          if (!isTransientFsError(err) || attempt >= bootRetryDelays.length) {
            throw err;
          }
          await new Promise((r) => setTimeout(r, bootRetryDelays[attempt]));
        }
      }
      if (lastInitErr) throw lastInitErr;
    } catch (err) {
      const errDetail = err instanceof Error ? err.stack || err.message : String(err);
      writeCrashLog(
        `DB init failed completely (cwd=${process.cwd()}, hidden=${isHiddenVoiceLaunch}, dbPath=${lastDbDiagnostics.dbPath}, wasmPath=${lastDbDiagnostics.wasmPath}, searched=${lastDbDiagnostics.searchedWasmPaths.join(";")}): ${errDetail}`,
      );
      dialog.showErrorBox(
        "lapwork",
        "Couldn't set up local storage — opening without saved history.",
      );
    }

    // Default Windows startup auto-launch in Tray Standby (--hidden) on packaged Windows builds
    if (app.isPackaged && process.platform === "win32" && db) {
      try {
        const stmt = db.prepare(
          "SELECT value FROM app_settings WHERE key = 'launch_at_startup'",
        );
        let launchPref: string | null = null;
        if (stmt.step()) {
          launchPref = String(stmt.getAsObject().value ?? "");
        }
        stmt.free();
        const shouldAutoLaunch = launchPref === null ? true : launchPref !== "false";
        if (launchPref === null) {
          const nowIso = new Date().toISOString();
          db.run(
            "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
            ["launch_at_startup", "true", nowIso],
          );
          db.run(
            "INSERT OR REPLACE INTO app_settings (key, value, updated_at) VALUES (?, ?, ?)",
            ["voice_wake_on_startup", "true", nowIso],
          );
          saveDatabase();
        }
        app.setLoginItemSettings({
          openAtLogin: shouldAutoLaunch,
          path: process.execPath,
          args: shouldAutoLaunch ? ["--hidden"] : [],
        });
      } catch (err) {
        console.warn("[STARTUP] Failed to sync Windows login item:", err);
      }
    }

    setupIpcHandlers();
    createWindow();
    createTray();
    idleNudgeManager.start();
    stagingSyncScheduler?.start();

    let lastWatchdogTick = Date.now();
    mainLoopWatchdog = setInterval(() => {
      const now = Date.now();
      const lagMs = now - lastWatchdogTick - 1000;
      lastWatchdogTick = now;
      if (lagMs > 1000 && now - lastMainLoopLagDiagnosticAt >= 15_000) {
        lastMainLoopLagDiagnosticAt = now;
        void writeFreezeDiagnostic("main-loop-lag", { lagMs });
      }
    }, 1000);
    mainLoopWatchdog.unref?.();

    try {
      globalShortcut.register("CommandOrControl+Shift+V", () => {
        safeSend(mainWindow, "voice:toggle-request");
      });
    } catch (err) {
      console.warn("[HOTKEY] Failed to register Ctrl+Shift+V:", err);
    }

    let lastResumeSignalMs = 0;
    const notifyPowerResume = () => {
      const now = Date.now();
      if (now - lastResumeSignalMs < 1500) return;
      lastResumeSignalMs = now;
      safeSend(mainWindow, "system:power-resume");
      stagingSyncScheduler?.onPowerResume();
    };
    powerMonitor.on("resume", notifyPowerResume);
    powerMonitor.on("unlock-screen", notifyPowerResume);

    if (app.isPackaged) {
      // --------------- AUTO-UPDATER (SILENT BACKGROUND) ---
      autoUpdater.autoDownload = true;
      autoUpdater.autoInstallOnAppQuit = true;

      autoUpdater.on("checking-for-update", () => {
        console.log("[UPDATER] Checking for updates...");
        if (!downloadedUpdateInfo && !isDownloadingUpdate) {
          currentUpdateStatus = "checking";
        }
        if (isManualUpdateCheck && !downloadedUpdateInfo && !isDownloadingUpdate) {
          safeSend(mainWindow, "update-checking", {});
        }
      });

      autoUpdater.on("update-available", (info) => {
        console.log("[UPDATER] Update available:", info.version);
        const releaseNotes = formatReleaseNotes(info.releaseNotes);
        const supersedesReady =
          !downloadedUpdateInfo ||
          isNewerUpdateVersion(info.version, downloadedUpdateInfo.version);

        if (!supersedesReady && downloadedUpdateInfo) {
          if (isManualUpdateCheck) {
            isManualUpdateCheck = false;
            safeSend(mainWindow, "update-downloaded", downloadedUpdateInfo);
          }
          return;
        }

        isDownloadingUpdate = true;
        lastDownloadPercent = 0;
        activeDownloadInfo = {
          version: info.version,
          releaseNotes,
        };
        currentUpdateStatus = "downloading";
        if (isManualUpdateCheck) {
          safeSend(mainWindow, "update-available", activeDownloadInfo);
        }
      });

      autoUpdater.on("download-progress", (progress) => {
        if (!isDownloadingUpdate) return;
        currentUpdateStatus = "downloading";
        lastDownloadPercent = Math.round(progress.percent);
        if (isManualUpdateCheck) {
          safeSend(mainWindow, "update-progress", {
            percent: lastDownloadPercent,
            version: activeDownloadInfo?.version,
          });
        }
      });

      autoUpdater.on("update-downloaded", (info) => {
        console.log("[UPDATER] Update downloaded:", info.version);
        const payload = {
          version: info.version,
          releaseNotes: formatReleaseNotes(info.releaseNotes),
        };
        isDownloadingUpdate = false;
        activeDownloadInfo = null;
        lastDownloadPercent = 100;
        downloadedUpdateInfo = payload;
        currentUpdateStatus = "ready";
        isManualUpdateCheck = false;
        safeSend(mainWindow, "update-downloaded", payload);
      });

      autoUpdater.on("update-not-available", () => {
        console.log("[UPDATER] Already on latest version.");
        isDownloadingUpdate = false;
        activeDownloadInfo = null;
        if (!downloadedUpdateInfo) {
          currentUpdateStatus = "up-to-date";
        }
        const wasManual = isManualUpdateCheck;
        isManualUpdateCheck = false;
        if (wasManual) {
          if (downloadedUpdateInfo) {
            safeSend(mainWindow, "update-downloaded", downloadedUpdateInfo);
          } else {
            safeSend(mainWindow, "update-not-available", {
              version: app.getVersion(),
            });
          }
        }
      });

      autoUpdater.on("error", (err) => {
        console.warn("[UPDATER] Error:", err);
        writeCrashLog(`Updater error: ${err}`);
        isDownloadingUpdate = false;
        activeDownloadInfo = null;
        currentUpdateStatus = downloadedUpdateInfo ? "ready" : "error";
        const wasManual = isManualUpdateCheck;
        isManualUpdateCheck = false;
        if (wasManual && !downloadedUpdateInfo) {
          safeSend(mainWindow, "update-error", {
            message: err?.message || String(err),
          });
        }
      });

      // Initial background check 5s after window loads so startup remains instant
      if (mainWindow) {
        mainWindow.webContents.once("did-finish-load", () => {
          updateStartupTimer = setTimeout(() => {
            updateStartupTimer = null;
            if (!isDownloadingUpdate) {
              autoUpdater.checkForUpdates().catch((err) => {
                console.warn("[UPDATER] Initial update check failed:", err);
              });
            }
          }, 5000);
        });
      }

      // Silent periodic background check every 4 hours (still discovers newer releases after dismissal)
      updateInterval = setInterval(
        () => {
          if (
            isDownloadingUpdate ||
            currentUpdateStatus === "checking" ||
            currentUpdateStatus === "downloading"
          ) {
            return;
          }
          autoUpdater.checkForUpdates().catch((err) => {
            console.warn("[UPDATER] Periodic update check failed:", err);
          });
        },
        4 * 60 * 60 * 1000,
      );
    }
  } catch (err) {
    const msg = `Startup failed: ${err instanceof Error ? err.stack : String(err)}`;
    console.error("[MAIN]", msg);
    writeCrashLog(msg);
  }
});

app.on("before-quit", () => {
  app.isQuitting = true;
  idleNudgeManager.stop();
  stagingSyncScheduler?.stop();
  setVoicePowerSaveBlocked(false);
  voiceEngine.forceStopSync();
  stopLocalModelServer();
  stopLocalPresenceServer();
  if (updateStartupTimer) {
    clearTimeout(updateStartupTimer);
    updateStartupTimer = null;
  }
  if (updateInterval) {
    clearInterval(updateInterval);
    updateInterval = null;
  }
  stopMiniTopmostWatchdog();
  if (bringFrontResetTimer !== null) {
    clearTimeout(bringFrontResetTimer);
    bringFrontResetTimer = null;
  }
  if (taskbarGuardTimer !== null) {
    clearTimeout(taskbarGuardTimer);
    taskbarGuardTimer = null;
  }
  if (mainLoopWatchdog !== null) {
    clearInterval(mainLoopWatchdog);
    mainLoopWatchdog = null;
  }
  try {
    if (miniWindow && !miniWindow.isDestroyed()) {
      miniWindow.destroy();
      miniWindow = null;
    }
  } catch {}
  try {
    if (nudgeWindow && !nudgeWindow.isDestroyed()) {
      nudgeWindow.destroy();
      nudgeWindow = null;
    }
  } catch {}
  try {
    if (tray) {
      tray.destroy();
      tray = null;
    }
  } catch {}

  if (miniFloatSaveTimer !== null) {
    saveMiniDockPrefsToDb(miniDockPrefs, true);
  }
  if (miniResizeEndTimer !== null) {
    clearTimeout(miniResizeEndTimer);
    miniResizeEndTimer = null;
  }
  if (db) {
    try {
      saveDatabase("quit");
    } catch (err) {
      writeCrashLog(
        `Final save on quit failed: ${err instanceof Error ? err.stack : String(err)}`,
      );
    }
    mirrorBackupScheduler.dispose();

    try {
      db.close();
    } catch {}
    db = null;
  } else {
    mirrorBackupScheduler.dispose();
  }
});

app.on("will-quit", () => {
  try {
    globalShortcut.unregisterAll();
  } catch {
    // ignore
  }
});
