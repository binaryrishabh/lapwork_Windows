import {
  addDaysToDateKeyIST,
  buildGateStagingPayload,
  formatDateIST,
  formatTimeHHMMIST,
  getSavedSessionDateIST,
  type StagingSessionLike,
} from "../src/utils/gateStagingPayload";
import type { SafeStorageLike } from "./geminiVoiceBridge";

export const STAGING_ENABLED_SETTING = "staging_sync_enabled";
export const STAGING_WEBHOOK_URL_SETTING = "staging_webhook_url";
export const STAGING_PUSH_TIME_SETTING = "staging_push_time_ist";
export const STAGING_PUSH_EMPTY_DAYS_SETTING = "staging_push_empty_days";
export const STAGING_SECRET_SETTING = "staging_webhook_secret";
export const DEFAULT_STAGING_PUSH_TIME_IST = "23:55";

const BACKOFF_MINUTES = [2, 5, 15, 30] as const;
const DEFAULT_LOOKBACK_DAYS = 3;
const REQUEST_TIMEOUT_MS = 20_000;

export interface StagingPushLogRow {
  date: string;
  status: "success" | "manual_partial" | "failed" | string;
  pushedAt: string | null;
  sessionsPushed: number;
  lastError: string | null;
  pushedSessionIds?: string[];
}

export interface StagingStatusSnapshot {
  enabled: boolean;
  webhookUrl: string;
  pushTimeIst: string;
  pushEmptyDays: boolean;
  hasSecret: boolean;
  nextScheduledPushIst: string | null;
  lastPushedDate: string | null;
  lastPushedAt: string | null;
  lastSessionsPushed: number;
  lastError: string | null;
  recentLogs: StagingPushLogRow[];
}

export interface StagingPushResult {
  ok: boolean;
  date?: string;
  sessionsPushed?: number;
  activeSessionRunning?: boolean;
  pong?: boolean;
  error?: string;
}

export interface StagingLogEntryLike {
  date: string;
  status: string;
  pushedAt?: string | null;
  sessionsPushed?: number;
  lastError?: string | null;
}

export interface ComputeDueStagingDatesInput {
  enabled: boolean;
  webhookUrl: string;
  pushTimeIst: string;
  pushEmptyDays: boolean;
  nowMs: number;
  logsByDate: Record<string, StagingLogEntryLike | undefined>;
  sessionCountsByDate: Record<string, number | undefined>;
  backoffUntilByDate?: Record<string, number | undefined>;
  lookbackDays?: number;
}

export interface StagingSchedulerHooks {
  getSetting: (key: string) => string | null;
  setSetting: (key: string, value: string) => void;
  deleteSetting: (key: string) => void;
  getAllSessions: () => StagingSessionLike[];
  getActiveSessionRunning: () => boolean;
  getPushLogs: (limit?: number) => StagingPushLogRow[];
  upsertPushLog: (entry: StagingPushLogRow) => void;
  safeStorage?: SafeStorageLike | null;
  onStatusUpdated?: (
    status: StagingStatusSnapshot,
    notify?: { date: string; sessionsPushed: number; isAuto: boolean },
  ) => void;
  logInfo?: (message: string) => void;
  fetchImpl?: typeof fetch;
}

export function isValidAppsScriptWebhookUrl(rawUrl?: string | null): boolean {
  if (typeof rawUrl !== "string") return false;
  const trimmed = rawUrl.trim();
  return (
    trimmed.startsWith("https://script.google.com/macros/s/") &&
    trimmed.endsWith("/exec")
  );
}

export function normalizePushTimeIst(raw?: string | null): string {
  if (typeof raw !== "string") return DEFAULT_STAGING_PUSH_TIME_IST;
  const trimmed = raw.trim();
  const match = /^(\d{1,2}):(\d{2})$/.exec(trimmed);
  if (!match) return DEFAULT_STAGING_PUSH_TIME_IST;
  const hh = Number(match[1]);
  const mm = Number(match[2]);
  if (!Number.isInteger(hh) || !Number.isInteger(mm)) {
    return DEFAULT_STAGING_PUSH_TIME_IST;
  }
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59) {
    return DEFAULT_STAGING_PUSH_TIME_IST;
  }
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export function computeDueStagingDates(
  input: ComputeDueStagingDatesInput,
): string[] {
  if (!input.enabled || !isValidAppsScriptWebhookUrl(input.webhookUrl)) {
    return [];
  }

  const nowDateIst = formatDateIST(input.nowMs);
  const nowHHMM = formatTimeHHMMIST(input.nowMs);
  if (!nowDateIst || !nowHHMM) return [];

  const targetHHMM = normalizePushTimeIst(input.pushTimeIst);
  const lookbackDays = Math.max(0, Math.round(input.lookbackDays ?? DEFAULT_LOOKBACK_DAYS));
  const due: string[] = [];

  const isInBackoff = (dateKey: string): boolean => {
    const until = input.backoffUntilByDate?.[dateKey];
    return typeof until === "number" && until > input.nowMs;
  };

  // Catch up missed past days first (chronological order: oldest -> yesterday)
  for (let offset = lookbackDays; offset >= 1; offset--) {
    const pastDate = addDaysToDateKeyIST(nowDateIst, -offset);
    const savedCount = input.sessionCountsByDate[pastDate] ?? 0;
    const existingLog = input.logsByDate[pastDate];
    if (savedCount > 0 && existingLog?.status !== "success" && !isInBackoff(pastDate)) {
      due.push(pastDate);
    }
  }

  // Push today once current IST clock hits pushTimeIst (e.g. 23:55)
  if (nowHHMM >= targetHHMM) {
    const todayCount = input.sessionCountsByDate[nowDateIst] ?? 0;
    const todayLog = input.logsByDate[nowDateIst];
    const hasWork = input.pushEmptyDays || todayCount > 0;
    if (hasWork && todayLog?.status !== "success" && !isInBackoff(nowDateIst)) {
      due.push(nowDateIst);
    }
  }

  return due;
}

export function computeNextScheduledPushIst(input: {
  enabled: boolean;
  webhookUrl: string;
  pushTimeIst: string;
  nowMs: number;
  logsByDate:
    | Map<string, StagingPushLogRow>
    | Record<string, StagingPushLogRow | undefined>;
}): string | null {
  if (!input.enabled || !isValidAppsScriptWebhookUrl(input.webhookUrl)) {
    return null;
  }
  const todayIst = formatDateIST(input.nowMs);
  const nowHHMM = formatTimeHHMMIST(input.nowMs);
  const targetHHMM = normalizePushTimeIst(input.pushTimeIst);
  if (!todayIst || !nowHHMM) return null;

  const todayLog =
    input.logsByDate instanceof Map
      ? input.logsByDate.get(todayIst)
      : input.logsByDate[todayIst];
  const todayFinalized = todayLog?.status === "success";
  return nowHHMM < targetHHMM && !todayFinalized
    ? `${todayIst} ${targetHHMM} IST`
    : `${addDaysToDateKeyIST(todayIst, 1)} ${targetHHMM} IST`;
}

function isDpapiAvailable(safeStorage?: SafeStorageLike | null): boolean {
  try {
    return Boolean(safeStorage?.isEncryptionAvailable());
  } catch {
    return false;
  }
}

function encryptSecret(raw: string, safeStorage?: SafeStorageLike | null): string {
  const trimmed = raw.trim();
  if (safeStorage && isDpapiAvailable(safeStorage)) {
    return `enc:${safeStorage.encryptString(trimmed).toString("base64")}`;
  }
  return `b64:${Buffer.from(trimmed, "utf8").toString("base64")}`;
}

function decryptSecret(
  stored: string | null,
  safeStorage?: SafeStorageLike | null,
): string {
  if (!stored || typeof stored !== "string") return "";
  const val = stored.trim();
  if (!val) return "";
  try {
    if (val.startsWith("enc:")) {
      if (!safeStorage || !isDpapiAvailable(safeStorage)) return "";
      const buf = Buffer.from(val.slice(4), "base64");
      return safeStorage.decryptString(buf).trim();
    }
    if (val.startsWith("b64:")) {
      return Buffer.from(val.slice(4), "base64").toString("utf8").trim();
    }
    return val;
  } catch {
    return "";
  }
}

export async function sendStagingRequest(
  webhookUrl: string,
  payload: Record<string, unknown>,
  fetchImpl: typeof fetch = fetch,
): Promise<{ ok: boolean; data?: Record<string, any>; error?: string }> {
  const trimmedUrl = (webhookUrl || "").trim();
  if (!isValidAppsScriptWebhookUrl(trimmedUrl)) {
    return {
      ok: false,
      error:
        "Invalid Apps Script URL — must start with https://script.google.com/macros/s/ and end with /exec",
    };
  }

  try {
    const response = await fetchImpl(trimmedUrl, {
      method: "POST",
      headers: {
        "Content-Type": "text/plain;charset=utf-8",
      },
      body: JSON.stringify(payload),
      redirect: "follow",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    const contentType = (response.headers?.get?.("content-type") || "").toLowerCase();
    const rawText = await response.text();
    const trimmedBody = rawText.trim();

    if (
      contentType.includes("text/html") ||
      trimmedBody.startsWith("<")
    ) {
      return {
        ok: false,
        error:
          "Webhook returned HTML — verify Apps Script is deployed as 'Anyone' with /exec URL",
      };
    }

    let parsed: Record<string, any> | null = null;
    try {
      parsed = JSON.parse(trimmedBody) as Record<string, any>;
    } catch {
      return {
        ok: false,
        error: response.ok
          ? "Webhook returned non-JSON response"
          : `HTTP ${response.status} from Apps Script webhook`,
      };
    }

    if (!parsed || typeof parsed !== "object") {
      return { ok: false, error: "Empty response from Apps Script webhook" };
    }

    if (parsed.ok !== true) {
      return {
        ok: false,
        data: parsed,
        error:
          typeof parsed.error === "string" && parsed.error.trim()
            ? parsed.error.trim()
            : `Apps Script error (${response.status})`,
      };
    }

    return { ok: true, data: parsed };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      error:
        /timeout|abort/i.test(message)
          ? "Request to Google Apps Script timed out"
          : message || "Network error reaching Google Apps Script",
    };
  }
}

export class StagingSyncScheduler {
  private readonly hooks: StagingSchedulerHooks;
  private intervalHandle: ReturnType<typeof setInterval> | null = null;
  private bootTimerHandle: ReturnType<typeof setTimeout> | null = null;
  private inFlightTick: Promise<void> | null = null;
  private readonly failureCountByDate = new Map<string, number>();
  private readonly backoffUntilByDate = new Map<string, number>();

  constructor(hooks: StagingSchedulerHooks) {
    this.hooks = hooks;
  }

  start(): void {
    this.stop();
    this.bootTimerHandle = setTimeout(() => {
      this.bootTimerHandle = null;
      void this.runTick("boot");
    }, 10_000);
    this.intervalHandle = setInterval(() => {
      void this.runTick("interval");
    }, 60_000);
  }

  stop(): void {
    if (this.bootTimerHandle !== null) {
      clearTimeout(this.bootTimerHandle);
      this.bootTimerHandle = null;
    }
    if (this.intervalHandle !== null) {
      clearInterval(this.intervalHandle);
      this.intervalHandle = null;
    }
  }

  onPowerResume(): void {
    // Laptop woke from sleep / unlock: clear transient backoff and check catch-up immediately
    this.backoffUntilByDate.clear();
    void this.runTick("resume");
  }

  resetBackoff(): void {
    this.failureCountByDate.clear();
    this.backoffUntilByDate.clear();
  }

  hasSecret(): boolean {
    return decryptSecret(this.hooks.getSetting(STAGING_SECRET_SETTING), this.hooks.safeStorage).length > 0;
  }

  saveSecret(rawSecret: string): { ok: boolean; hasSecret: boolean } {
    const trimmed = (rawSecret || "").trim();
    if (!trimmed) {
      this.hooks.deleteSetting(STAGING_SECRET_SETTING);
      this.resetBackoff();
      this.emitStatus();
      return { ok: true, hasSecret: false };
    }
    const encrypted = encryptSecret(trimmed, this.hooks.safeStorage);
    this.hooks.setSetting(STAGING_SECRET_SETTING, encrypted);
    this.resetBackoff();
    this.emitStatus();
    return { ok: true, hasSecret: true };
  }

  getStatus(nowMs: number = Date.now()): StagingStatusSnapshot {
    const enabled = this.hooks.getSetting(STAGING_ENABLED_SETTING) === "true";
    const webhookUrl = (this.hooks.getSetting(STAGING_WEBHOOK_URL_SETTING) || "").trim();
    const pushTimeIst = normalizePushTimeIst(
      this.hooks.getSetting(STAGING_PUSH_TIME_SETTING),
    );
    const pushEmptyDays =
      this.hooks.getSetting(STAGING_PUSH_EMPTY_DAYS_SETTING) === "true";
    const recentLogs = this.hooks.getPushLogs(14);
    const logsByDate = new Map(recentLogs.map((l) => [l.date, l]));

    const nextScheduledPushIst = computeNextScheduledPushIst({
      enabled,
      webhookUrl,
      pushTimeIst,
      nowMs,
      logsByDate,
    });

    const latestCompleted =
      recentLogs.find(
        (l) => l.status === "success" || l.status === "manual_partial",
      ) ?? null;
    const latestWithError =
      recentLogs[0]?.status === "failed" ? recentLogs[0].lastError ?? null : null;

    return {
      enabled,
      webhookUrl,
      pushTimeIst,
      pushEmptyDays,
      hasSecret: this.hasSecret(),
      nextScheduledPushIst,
      lastPushedDate: latestCompleted?.date ?? null,
      lastPushedAt: latestCompleted?.pushedAt ?? null,
      lastSessionsPushed: latestCompleted?.sessionsPushed ?? 0,
      lastError: latestWithError,
      recentLogs,
    };
  }

  async testConnection(): Promise<StagingPushResult> {
    const webhookUrl = (this.hooks.getSetting(STAGING_WEBHOOK_URL_SETTING) || "").trim();
    const secret = decryptSecret(
      this.hooks.getSetting(STAGING_SECRET_SETTING),
      this.hooks.safeStorage,
    );
    const res = await sendStagingRequest(
      webhookUrl,
      { action: "ping", secret },
      this.hooks.fetchImpl ?? fetch,
    );
    if (!res.ok) {
      return { ok: false, error: res.error };
    }
    if (res.data?.pong !== true) {
      return {
        ok: false,
        error:
          "Webhook responded ok without pong: true — verify staging Apps Script ping handler",
      };
    }
    return { ok: true, pong: true };
  }

  async pushDate(
    dateIst?: string,
    options?: { isAuto?: boolean; nowMs?: number },
  ): Promise<StagingPushResult> {
    const nowMs = options?.nowMs ?? Date.now();
    const isAuto = Boolean(options?.isAuto);
    const targetDateIst =
      (dateIst || "").trim() || formatDateIST(nowMs);
    const webhookUrl = (this.hooks.getSetting(STAGING_WEBHOOK_URL_SETTING) || "").trim();

    if (!isValidAppsScriptWebhookUrl(webhookUrl)) {
      const error =
        "Invalid Apps Script URL — must start with https://script.google.com/macros/s/ and end with /exec";
      return { ok: false, date: targetDateIst, error };
    }

    const pushTimeIst = normalizePushTimeIst(
      this.hooks.getSetting(STAGING_PUSH_TIME_SETTING),
    );
    const secret = decryptSecret(
      this.hooks.getSetting(STAGING_SECRET_SETTING),
      this.hooks.safeStorage,
    );
    const allSessions = this.hooks.getAllSessions();
    const activeSessionRunning = this.hooks.getActiveSessionRunning();

    const matchedIds: string[] = [];
    for (const s of allSessions) {
      if (!s || s.deletedAt || s.deleted_at) continue;
      if (getSavedSessionDateIST(s) === targetDateIst && s.id) {
        matchedIds.push(String(s.id));
      }
    }

    const payload = buildGateStagingPayload({
      targetDateIst,
      sessions: allSessions,
      activeSessionRunning,
      lockedAtMs: nowMs,
      secret,
      triggerLabel: isAuto ? `${pushTimeIst} IST` : "manual push IST",
    });

    const res = await sendStagingRequest(
      webhookUrl,
      payload as unknown as Record<string, unknown>,
      this.hooks.fetchImpl ?? fetch,
    );

    if (!res.ok) {
      const prevFail = this.failureCountByDate.get(targetDateIst) ?? 0;
      const nextFail = prevFail + 1;
      const delayMin =
        BACKOFF_MINUTES[Math.min(prevFail, BACKOFF_MINUTES.length - 1)];
      this.failureCountByDate.set(targetDateIst, nextFail);
      this.backoffUntilByDate.set(targetDateIst, nowMs + delayMin * 60_000);

      const errorMsg = res.error || "Staging push failed";
      this.hooks.upsertPushLog({
        date: targetDateIst,
        status: "failed",
        pushedAt: null,
        sessionsPushed: payload.sessions.length,
        lastError: errorMsg,
        pushedSessionIds: matchedIds,
      });
      this.emitStatus();
      return {
        ok: false,
        date: targetDateIst,
        sessionsPushed: payload.sessions.length,
        activeSessionRunning,
        error: errorMsg,
      };
    }

    this.failureCountByDate.delete(targetDateIst);
    this.backoffUntilByDate.delete(targetDateIst);
    const nowDateIst = formatDateIST(nowMs);
    const nowHHMM = formatTimeHHMMIST(nowMs);
    const isFinalizedPush =
      isAuto || targetDateIst < nowDateIst || nowHHMM >= pushTimeIst;
    const finalStatus: StagingPushLogRow["status"] = isFinalizedPush
      ? "success"
      : "manual_partial";
    const pushedAtIso = new Date(nowMs).toISOString();
    this.hooks.upsertPushLog({
      date: targetDateIst,
      status: finalStatus,
      pushedAt: pushedAtIso,
      sessionsPushed: payload.sessions.length,
      lastError: null,
      pushedSessionIds: matchedIds,
    });

    const notify = {
      date: targetDateIst,
      sessionsPushed: payload.sessions.length,
      isAuto,
    };
    this.emitStatus(notify);
    return {
      ok: true,
      date: targetDateIst,
      sessionsPushed: payload.sessions.length,
      activeSessionRunning,
    };
  }

  async runTick(
    reason: "boot" | "interval" | "resume" | "settings" = "interval",
    nowMs: number = Date.now(),
  ): Promise<string[]> {
    if (this.inFlightTick) {
      await this.inFlightTick;
      return [];
    }

    const pushedDates: string[] = [];
    this.inFlightTick = (async () => {
      try {
        const enabled = this.hooks.getSetting(STAGING_ENABLED_SETTING) === "true";
        const webhookUrl = (this.hooks.getSetting(STAGING_WEBHOOK_URL_SETTING) || "").trim();
        if (!enabled || !isValidAppsScriptWebhookUrl(webhookUrl)) return;

        const pushTimeIst = normalizePushTimeIst(
          this.hooks.getSetting(STAGING_PUSH_TIME_SETTING),
        );
        const pushEmptyDays =
          this.hooks.getSetting(STAGING_PUSH_EMPTY_DAYS_SETTING) === "true";

        const logs = this.hooks.getPushLogs(30);
        const logsByDate: Record<string, StagingLogEntryLike> = {};
        for (const l of logs) {
          logsByDate[l.date] = l;
        }

        const sessions = this.hooks.getAllSessions();
        const sessionCountsByDate: Record<string, number> = {};
        for (const s of sessions) {
          if (!s || s.deletedAt || s.deleted_at) continue;
          const dateKey = getSavedSessionDateIST(s);
          if (!dateKey) continue;
          sessionCountsByDate[dateKey] = (sessionCountsByDate[dateKey] ?? 0) + 1;
        }

        const backoffObj: Record<string, number> = {};
        for (const [k, v] of this.backoffUntilByDate.entries()) {
          backoffObj[k] = v;
        }

        const dueDates = computeDueStagingDates({
          enabled,
          webhookUrl,
          pushTimeIst,
          pushEmptyDays,
          nowMs,
          logsByDate,
          sessionCountsByDate,
          backoffUntilByDate: backoffObj,
        });

        for (const d of dueDates) {
          this.hooks.logInfo?.(`[STAGING] Auto-pushing ${d} (${reason})`);
          const res = await this.pushDate(d, { isAuto: true, nowMs });
          if (res.ok) {
            pushedDates.push(d);
          } else {
            this.hooks.logInfo?.(
              `[STAGING] Auto-push ${d} failed: ${res.error || "unknown error"}`,
            );
          }
        }
      } catch (err: unknown) {
        this.hooks.logInfo?.(
          `[STAGING] Tick failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      } finally {
        this.inFlightTick = null;
      }
    })();

    await this.inFlightTick;
    return pushedDates;
  }

  private emitStatus(notify?: {
    date: string;
    sessionsPushed: number;
    isAuto: boolean;
  }): void {
    try {
      this.hooks.onStatusUpdated?.(this.getStatus(), notify);
    } catch {
      // ignore renderer emit failures
    }
  }
}
