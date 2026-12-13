export const GEMINI_KEY_SETTING = "voice_gemini_api_key_enc";
export const GEMINI_KEYS_POOL_SETTING = "voice_gemini_api_keys_pool_enc";
export const GEMINI_MODEL_SETTING = "voice_gemini_model";
export const GEMINI_ENDPOINT_MODE_SETTING = "voice_gemini_endpoint_mode";
export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
export const MAX_GEMINI_KEY_POOL_SIZE = 5;
export const FALLBACK_GEMINI_MODELS = [
  "gemini-2.5-flash-lite",
  "gemini-3.5-flash",
] as const;
export const MAX_GEMINI_ROTATION_ATTEMPTS = 3;
export const MAX_QUOTA_COOLDOWN_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_DAILY_QUOTA_COOLDOWN_MS = 12 * 60 * 60 * 1000;
export const DEFAULT_RPM_COOLDOWN_MS = 60 * 1000;
export const DAILY_QUOTA_THRESHOLD_MS = 10 * 60 * 1000;
export const DEPRECATED_GEMINI_MODELS = new Set<string>([
  "gemini-2.5-flash",
  "gemini-1.5-flash",
  "gemini-1.5-flash-lite",
  "gemini-1.5-flash-8b",
  "gemini-2.0-flash",
]);
const GEMINI_TIMEOUT_MS = 10000;

export type GeminiEndpointMode = "developer" | "vertex_express";
export type GeminiFetchLike = typeof fetch;

export type GeminiErrorCode =
  | "NO_KEY"
  | "AUTH"
  | "QUOTA"
  | "SERVER"
  | "TIMEOUT"
  | "NETWORK"
  | "API_ERROR";

export interface SafeStorageLike {
  isEncryptionAvailable: () => boolean;
  encryptString: (plainText: string) => Buffer;
  decryptString: (encrypted: Buffer) => string;
}

export interface GeminiBridgeDbHooks {
  getSetting: (key: string) => string | null;
  setSetting: (key: string, value: string) => void;
  deleteSetting: (key: string) => void;
  safeStorage?: SafeStorageLike | null;
}

export interface GeminiInterpretRequest {
  wavBase64: string;
  wakeWord: string;
  wakeStage: "standby" | "awake";
  activeTimer: {
    status: "idle" | "running" | "paused";
    lectureName: string;
    subject: string;
    netMinutes: number;
    timerMode?: "stopwatch" | "pomodoro";
    focusPhase?: "focus" | "overtime";
    onBreak?: boolean;
    breakRemainingMinutes?: number;
  };
  tags: Array<{ code: string; label: string }>;
  subjectChapters?: string[];
  canUndoDiscard?: boolean;
}

export interface GeminiConfigStatus {
  configured: boolean;
  maskedKey: string;
  model: string;
  endpointMode: GeminiEndpointMode;
  encryptionAvailable: boolean;
  poolSize?: number;
}

export interface GeminiApiKeyPoolEntryView {
  id: string;
  label: string;
  maskedKey: string;
  status: "active" | "ready" | "cooldown";
  cooldownUntilMs: number | null;
  lastError?: string;
}

interface StoredGeminiPoolEntry {
  id: string;
  label: string;
  encryptedKey: string;
  endpointMode?: GeminiEndpointMode;
  createdAt: string;
}

interface CooldownEntry {
  untilMs: number;
  lastError: string;
  isAuthError?: boolean;
}

const endpointCache = new WeakMap<GeminiBridgeDbHooks, GeminiEndpointMode>();
const poolCooldownCache = new WeakMap<
  GeminiBridgeDbHooks,
  Map<string, CooldownEntry>
>();
const activePoolKeyCache = new WeakMap<GeminiBridgeDbHooks, string>();

function getCooldownMap(hooks: GeminiBridgeDbHooks): Map<string, CooldownEntry> {
  let map = poolCooldownCache.get(hooks);
  if (!map) {
    map = new Map<string, CooldownEntry>();
    poolCooldownCache.set(hooks, map);
  }
  return map;
}

function makeCooldownKey(keyId: string, model: string): string {
  return `${keyId}::${normalizeGeminiModelId(model)}`;
}

function generatePoolKeyId(indexHint: number): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `gk_${Date.now().toString(36)}_${indexHint}_${rand}`;
}

export function parseGeminiRetryDelayMs(errorBodyOrMsg: string): {
  delayMs: number;
  isDailyQuota: boolean;
} {
  const text = String(errorBodyOrMsg || "");
  const isDailyHint =
    /free_tier_requests|PerDay|RequestsPerDay|GenerateRequestsPerDay|daily/i.test(
      text,
    );

  // Match phrases like "Please retry in 17h19m15.32s" / "retry in 45.2s" / "1h 5m"
  let parsedMs = 0;
  const hmsMatch = text.match(
    /(?:retry\s+in\s+|"retryDelay"\s*:\s*")((?:\d+\s*d)?\s*(?:\d+\s*h)?\s*(?:\d+\s*m(?!s))?\s*(?:\d+(?:\.\d+)?\s*s)?)/i,
  );
  if (hmsMatch && hmsMatch[1]) {
    const seg = hmsMatch[1];
    const d = seg.match(/(\d+)\s*d/i);
    const h = seg.match(/(\d+)\s*h/i);
    const m = seg.match(/(\d+)\s*m(?!s)/i);
    const s = seg.match(/(\d+(?:\.\d+)?)\s*s/i);
    const totalMs =
      (d ? Number(d[1]) * 86_400_000 : 0) +
      (h ? Number(h[1]) * 3_600_000 : 0) +
      (m ? Number(m[1]) * 60_000 : 0) +
      (s ? Math.ceil(Number(s[1]) * 1000) : 0);
    if (Number.isFinite(totalMs) && totalMs > 0) {
      parsedMs = Math.min(MAX_QUOTA_COOLDOWN_MS, totalMs);
    }
  }

  if (parsedMs > 0) {
    const isDaily = isDailyHint || parsedMs >= DAILY_QUOTA_THRESHOLD_MS;
    return {
      delayMs: Math.min(
        MAX_QUOTA_COOLDOWN_MS,
        Math.max(DEFAULT_RPM_COOLDOWN_MS, parsedMs),
      ),
      isDailyQuota: isDaily,
    };
  }

  if (isDailyHint) {
    return {
      delayMs: DEFAULT_DAILY_QUOTA_COOLDOWN_MS,
      isDailyQuota: true,
    };
  }

  return {
    delayMs: DEFAULT_RPM_COOLDOWN_MS,
    isDailyQuota: false,
  };
}

/**
 * Accepts both AIza... and AQ.... (Google AI Studio / Vertex Express) keys;
 * only checks non-empty trimmed length.
 */
export function validateGeminiApiKey(rawKey: unknown): string | null {
  if (typeof rawKey !== "string") return null;
  const trimmed = rawKey.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Trims whitespace and strips a leading `models/` prefix if present.
 */
export function normalizeGeminiModelId(rawModel: unknown): string {
  if (typeof rawModel !== "string") return DEFAULT_GEMINI_MODEL;
  const cleaned = rawModel.trim().replace(/^models\//i, "").trim();
  return cleaned || DEFAULT_GEMINI_MODEL;
}

export function buildGeminiEndpointUrl(
  model: string,
  mode: GeminiEndpointMode,
): string {
  const safeModel = encodeURIComponent(normalizeGeminiModelId(model));
  if (mode === "vertex_express") {
    return `https://aiplatform.googleapis.com/v1/publishers/google/models/${safeModel}:generateContent`;
  }
  return `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent`;
}

function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function isDpapiAvailable(hooks: GeminiBridgeDbHooks): boolean {
  try {
    return Boolean(hooks.safeStorage?.isEncryptionAvailable());
  } catch {
    return false;
  }
}

function encryptKey(rawKey: string, hooks: GeminiBridgeDbHooks): string {
  const trimmed = rawKey.trim();
  if (hooks.safeStorage && isDpapiAvailable(hooks)) {
    const cipher = hooks.safeStorage.encryptString(trimmed).toString("base64");
    return `enc:${cipher}`;
  }
  return `b64:${Buffer.from(trimmed, "utf8").toString("base64")}`;
}

function decryptKey(
  stored: string | null,
  hooks: GeminiBridgeDbHooks,
): string | null {
  if (!stored || typeof stored !== "string") return null;
  const val = stored.trim();
  if (!val) return null;
  try {
    if (val.startsWith("enc:")) {
      if (!hooks.safeStorage || !isDpapiAvailable(hooks)) return null;
      const buf = Buffer.from(val.slice(4), "base64");
      return hooks.safeStorage.decryptString(buf).trim() || null;
    }
    if (val.startsWith("b64:")) {
      return Buffer.from(val.slice(4), "base64").toString("utf8").trim() || null;
    }
    return val;
  } catch {
    return null;
  }
}

function readEndpointMode(hooks: GeminiBridgeDbHooks): {
  mode: GeminiEndpointMode;
  explicit: boolean;
} {
  const mem = endpointCache.get(hooks);
  if (mem) {
    return { mode: mem, explicit: true };
  }
  const stored = hooks.getSetting(GEMINI_ENDPOINT_MODE_SETTING);
  if (stored === "vertex_express" || stored === "developer") {
    endpointCache.set(hooks, stored);
    return { mode: stored, explicit: true };
  }
  return { mode: "developer", explicit: false };
}

function persistEndpointMode(
  hooks: GeminiBridgeDbHooks,
  mode: GeminiEndpointMode,
): void {
  endpointCache.set(hooks, mode);
  hooks.setSetting(GEMINI_ENDPOINT_MODE_SETTING, mode);
}

function resolveConfiguredModel(hooks: GeminiBridgeDbHooks): string {
  const storedRaw = hooks.getSetting(GEMINI_MODEL_SETTING);
  if (!storedRaw || !storedRaw.trim()) {
    return DEFAULT_GEMINI_MODEL;
  }
  const normalized = normalizeGeminiModelId(storedRaw);
  if (DEPRECATED_GEMINI_MODELS.has(normalized.toLowerCase())) {
    hooks.setSetting(GEMINI_MODEL_SETTING, DEFAULT_GEMINI_MODEL);
    return DEFAULT_GEMINI_MODEL;
  }
  if (normalized !== storedRaw.trim()) {
    hooks.setSetting(GEMINI_MODEL_SETTING, normalized);
  }
  return normalized;
}

function readStoredPool(hooks: GeminiBridgeDbHooks): StoredGeminiPoolEntry[] {
  const rawPool = hooks.getSetting(GEMINI_KEYS_POOL_SETTING);
  let entries: StoredGeminiPoolEntry[] = [];
  if (rawPool && rawPool.trim()) {
    try {
      const parsed = JSON.parse(rawPool);
      if (Array.isArray(parsed)) {
        entries = parsed
          .filter(
            (e: any) =>
              e &&
              typeof e.id === "string" &&
              typeof e.encryptedKey === "string" &&
              e.encryptedKey.trim().length > 0,
          )
          .slice(0, MAX_GEMINI_KEY_POOL_SIZE)
          .map((e: any, idx: number) => ({
            id: e.id,
            label:
              typeof e.label === "string" && e.label.trim()
                ? e.label.trim()
                : `Key ${idx + 1}`,
            encryptedKey: e.encryptedKey,
            ...(e.endpointMode === "developer" || e.endpointMode === "vertex_express"
              ? { endpointMode: e.endpointMode as GeminiEndpointMode }
              : {}),
            createdAt:
              typeof e.createdAt === "string"
                ? e.createdAt
                : new Date().toISOString(),
          }));
      }
    } catch {
      entries = [];
    }
  }

  // Zero-loss migration: if pool is empty and legacy single key exists, promote it as Key 1
  if (entries.length === 0) {
    const legacyEnc = hooks.getSetting(GEMINI_KEY_SETTING);
    const legacyPlain = decryptKey(legacyEnc, hooks);
    if (legacyEnc && legacyPlain) {
      const storedEp = hooks.getSetting(GEMINI_ENDPOINT_MODE_SETTING);
      const endpointMode =
        storedEp === "developer" || storedEp === "vertex_express"
          ? storedEp
          : undefined;
      entries = [
        {
          id: "gk_legacy_1",
          label: "Key 1",
          encryptedKey: legacyEnc,
          ...(endpointMode ? { endpointMode } : {}),
          createdAt: new Date().toISOString(),
        },
      ];
      hooks.setSetting(GEMINI_KEYS_POOL_SETTING, JSON.stringify(entries));
    }
  }

  return entries;
}

function writeStoredPool(
  hooks: GeminiBridgeDbHooks,
  entries: StoredGeminiPoolEntry[],
): void {
  const trimmed = entries.slice(0, MAX_GEMINI_KEY_POOL_SIZE);
  if (trimmed.length === 0) {
    hooks.deleteSetting(GEMINI_KEYS_POOL_SETTING);
    hooks.deleteSetting(GEMINI_KEY_SETTING);
    hooks.deleteSetting(GEMINI_ENDPOINT_MODE_SETTING);
    endpointCache.delete(hooks);
    activePoolKeyCache.delete(hooks);
    return;
  }
  hooks.setSetting(GEMINI_KEYS_POOL_SETTING, JSON.stringify(trimmed));
  // Keep legacy key synced to Key 1 cleanly
  hooks.setSetting(GEMINI_KEY_SETTING, trimmed[0].encryptedKey);
  if (trimmed[0].endpointMode) {
    hooks.setSetting(GEMINI_ENDPOINT_MODE_SETTING, trimmed[0].endpointMode);
    endpointCache.set(hooks, trimmed[0].endpointMode);
  }
}

function getActiveModelCooldown(
  hooks: GeminiBridgeDbHooks,
  keyId: string,
  model: string,
  nowMs: number,
): CooldownEntry | null {
  const map = getCooldownMap(hooks);
  const authEntry = map.get(`${keyId}::__auth__`);
  if (authEntry) {
    if (authEntry.untilMs > nowMs) return authEntry;
    map.delete(`${keyId}::__auth__`);
  }
  const cKey = makeCooldownKey(keyId, model);
  const entry = map.get(cKey);
  if (!entry) return null;
  if (entry.untilMs <= nowMs) {
    map.delete(cKey);
    return null;
  }
  return entry;
}

function setModelCooldown(
  hooks: GeminiBridgeDbHooks,
  keyId: string,
  model: string,
  untilMs: number,
  lastError: string,
  isAuthError = false,
): void {
  const map = getCooldownMap(hooks);
  if (isAuthError) {
    map.set(`${keyId}::__auth__`, { untilMs, lastError, isAuthError: true });
    return;
  }
  map.set(makeCooldownKey(keyId, model), { untilMs, lastError });
}

export function getGeminiApiKeyPool(
  hooks: GeminiBridgeDbHooks,
  nowMs: number = Date.now(),
): GeminiApiKeyPoolEntryView[] {
  const model = resolveConfiguredModel(hooks);
  const stored = readStoredPool(hooks);
  const preferredActiveId = activePoolKeyCache.get(hooks);

  const decryptedRows = stored
    .map((entry) => {
      const plain = decryptKey(entry.encryptedKey, hooks);
      return plain ? { entry, plain } : null;
    })
    .filter((x): x is { entry: StoredGeminiPoolEntry; plain: string } => x !== null);

  let chosenActiveId: string | null = null;
  if (preferredActiveId) {
    const prefOk = decryptedRows.some(
      (r) =>
        r.entry.id === preferredActiveId &&
        !getActiveModelCooldown(hooks, r.entry.id, model, nowMs),
    );
    if (prefOk) chosenActiveId = preferredActiveId;
  }
  if (!chosenActiveId) {
    const firstReady = decryptedRows.find(
      (r) => !getActiveModelCooldown(hooks, r.entry.id, model, nowMs),
    );
    chosenActiveId = firstReady ? firstReady.entry.id : null;
  }

  return decryptedRows.map(({ entry, plain }) => {
    const cd = getActiveModelCooldown(hooks, entry.id, model, nowMs);
    const status: GeminiApiKeyPoolEntryView["status"] = cd
      ? "cooldown"
      : entry.id === chosenActiveId
        ? "active"
        : "ready";
    return {
      id: entry.id,
      label: entry.label,
      maskedKey: maskApiKey(plain),
      status,
      cooldownUntilMs: cd ? cd.untilMs : null,
      ...(cd?.lastError ? { lastError: cd.lastError } : {}),
    };
  });
}

export function addGeminiApiKeyToPool(
  hooks: GeminiBridgeDbHooks,
  options: { apiKey: string; label?: string },
  nowMs: number = Date.now(),
): {
  ok: boolean;
  duplicate?: boolean;
  error?: string;
  pool: GeminiApiKeyPoolEntryView[];
  config: GeminiConfigStatus;
} {
  const validKey = validateGeminiApiKey(options.apiKey);
  if (!validKey) {
    return {
      ok: false,
      error: "Please enter a non-empty Gemini API key.",
      pool: getGeminiApiKeyPool(hooks, nowMs),
      config: getGeminiConfigStatus(hooks, nowMs),
    };
  }

  const stored = readStoredPool(hooks);
  for (const existing of stored) {
    const dec = decryptKey(existing.encryptedKey, hooks);
    if (dec && dec === validKey) {
      return {
        ok: false,
        duplicate: true,
        error: `This API key is already saved as ${existing.label}.`,
        pool: getGeminiApiKeyPool(hooks, nowMs),
        config: getGeminiConfigStatus(hooks, nowMs),
      };
    }
  }

  if (stored.length >= MAX_GEMINI_KEY_POOL_SIZE) {
    return {
      ok: false,
      error: `Key pool is limited to ${MAX_GEMINI_KEY_POOL_SIZE} keys. Remove an old key first.`,
      pool: getGeminiApiKeyPool(hooks, nowMs),
      config: getGeminiConfigStatus(hooks, nowMs),
    };
  }

  const customLabel =
    typeof options.label === "string" && options.label.trim()
      ? options.label.trim().slice(0, 32)
      : `Key ${stored.length + 1}`;
  const entry: StoredGeminiPoolEntry = {
    id: generatePoolKeyId(stored.length + 1),
    label: customLabel,
    encryptedKey: encryptKey(validKey, hooks),
    createdAt: new Date(nowMs).toISOString(),
  };

  writeStoredPool(hooks, [...stored, entry]);
  return {
    ok: true,
    pool: getGeminiApiKeyPool(hooks, nowMs),
    config: getGeminiConfigStatus(hooks, nowMs),
  };
}

export function removeGeminiApiKeyFromPool(
  hooks: GeminiBridgeDbHooks,
  id: string,
  nowMs: number = Date.now(),
): {
  ok: boolean;
  pool: GeminiApiKeyPoolEntryView[];
  config: GeminiConfigStatus;
} {
  const stored = readStoredPool(hooks);
  const next = stored.filter((e) => e.id !== id);
  const map = getCooldownMap(hooks);
  for (const k of Array.from(map.keys())) {
    if (k.startsWith(`${id}::`)) {
      map.delete(k);
    }
  }
  if (activePoolKeyCache.get(hooks) === id) {
    activePoolKeyCache.delete(hooks);
  }
  writeStoredPool(hooks, next);
  return {
    ok: next.length < stored.length,
    pool: getGeminiApiKeyPool(hooks, nowMs),
    config: getGeminiConfigStatus(hooks, nowMs),
  };
}

export function resetGeminiKeyCooldowns(
  hooks: GeminiBridgeDbHooks,
  nowMs: number = Date.now(),
): GeminiApiKeyPoolEntryView[] {
  poolCooldownCache.delete(hooks);
  return getGeminiApiKeyPool(hooks, nowMs);
}

export function getGeminiConfigStatus(
  hooks: GeminiBridgeDbHooks,
  nowMs: number = Date.now(),
): GeminiConfigStatus {
  const model = resolveConfiguredModel(hooks);
  const stored = readStoredPool(hooks);
  const validEntries = stored
    .map((entry) => ({
      entry,
      plain: decryptKey(entry.encryptedKey, hooks),
    }))
    .filter((r): r is { entry: StoredGeminiPoolEntry; plain: string } =>
      Boolean(r.plain),
    );
  const preferredId = activePoolKeyCache.get(hooks);
  const preferred =
    (preferredId
      ? validEntries.find(
          (r) =>
            r.entry.id === preferredId &&
            !getActiveModelCooldown(hooks, r.entry.id, model, nowMs),
        )
      : undefined) ||
    validEntries.find(
      (r) => !getActiveModelCooldown(hooks, r.entry.id, model, nowMs),
    ) ||
    validEntries[0];

  const { mode } = readEndpointMode(hooks);
  return {
    configured: Boolean(preferred),
    maskedKey: preferred ? maskApiKey(preferred.plain) : "",
    model,
    endpointMode: preferred?.entry.endpointMode || mode,
    encryptionAvailable: isDpapiAvailable(hooks),
    poolSize: validEntries.length,
  };
}

export function setGeminiConfig(
  hooks: GeminiBridgeDbHooks,
  options: { apiKey?: string; model?: string },
): GeminiConfigStatus {
  const validKey = validateGeminiApiKey(options.apiKey);
  if (validKey) {
    const stored = readStoredPool(hooks);
    const first: StoredGeminiPoolEntry = {
      id: stored[0]?.id || "gk_legacy_1",
      label: stored[0]?.label || "Key 1",
      encryptedKey: encryptKey(validKey, hooks),
      createdAt: stored[0]?.createdAt || new Date().toISOString(),
    };
    const next = stored.length > 0 ? [first, ...stored.slice(1)] : [first];
    hooks.setSetting(GEMINI_KEY_SETTING, first.encryptedKey);
    // Clear previous key's detected endpoint so next test/call auto-detects cleanly
    endpointCache.delete(hooks);
    hooks.deleteSetting(GEMINI_ENDPOINT_MODE_SETTING);
    const map = getCooldownMap(hooks);
    for (const k of Array.from(map.keys())) {
      if (k.startsWith(`${first.id}::`)) {
        map.delete(k);
      }
    }
    writeStoredPool(hooks, next);
  }
  if (typeof options.model === "string") {
    const cleanedModel = normalizeGeminiModelId(options.model);
    hooks.setSetting(GEMINI_MODEL_SETTING, cleanedModel);
  }
  return getGeminiConfigStatus(hooks);
}

export function clearGeminiKey(hooks: GeminiBridgeDbHooks): GeminiConfigStatus {
  hooks.deleteSetting(GEMINI_KEY_SETTING);
  hooks.deleteSetting(GEMINI_KEYS_POOL_SETTING);
  endpointCache.delete(hooks);
  poolCooldownCache.delete(hooks);
  activePoolKeyCache.delete(hooks);
  hooks.deleteSetting(GEMINI_ENDPOINT_MODE_SETTING);
  return getGeminiConfigStatus(hooks);
}

function classifyHttpError(
  status: number,
  bodyText: string,
): {
  errorCode: GeminiErrorCode;
  message: string;
} {
  let detail = `Gemini API error (${status})`;
  try {
    const json = JSON.parse(bodyText);
    if (json?.error?.message) {
      detail = String(json.error.message);
    }
  } catch {
    // ignore JSON parse errors on error body
  }

  if (status === 400 && /api key|key not valid|invalid/i.test(detail)) {
    return { errorCode: "AUTH", message: detail };
  }
  if (status === 401 || status === 403) {
    return { errorCode: "AUTH", message: detail };
  }
  if (status === 429) {
    return { errorCode: "QUOTA", message: detail };
  }
  if (status >= 500) {
    return { errorCode: "SERVER", message: detail };
  }
  return { errorCode: "API_ERROR", message: detail };
}

type EndpointCallResult = {
  ok: boolean;
  text?: string;
  latencyMs?: number;
  endpointMode: GeminiEndpointMode;
  httpStatus?: number;
  errorCode?: GeminiErrorCode;
  error?: string;
  rawErrorBody?: string;
};

async function callSingleGeminiEndpoint(
  apiKey: string,
  model: string,
  mode: GeminiEndpointMode,
  payload: Record<string, unknown>,
  timeoutMs = GEMINI_TIMEOUT_MS,
  fetchImpl: GeminiFetchLike = fetch,
): Promise<EndpointCallResult> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  const endpoint = buildGeminiEndpointUrl(model, mode);

  try {
    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    });

    const latencyMs = Date.now() - startedAt;
    const rawBody = await response.text();

    if (!response.ok) {
      const classified = classifyHttpError(response.status, rawBody);
      return {
        ok: false,
        endpointMode: mode,
        httpStatus: response.status,
        errorCode: classified.errorCode,
        error: classified.message,
        rawErrorBody: rawBody,
      };
    }

    const parsed = JSON.parse(rawBody);
    const parts = parsed?.candidates?.[0]?.content?.parts;
    const text = Array.isArray(parts)
      ? parts
          .map((p: any) => (typeof p?.text === "string" ? p.text : ""))
          .join("")
          .trim()
      : "";

    if (!text) {
      return {
        ok: false,
        endpointMode: mode,
        errorCode: "API_ERROR",
        error: "Gemini returned an empty response.",
      };
    }

    return { ok: true, text, latencyMs, endpointMode: mode };
  } catch (err: any) {
    if (err?.name === "AbortError") {
      return {
        ok: false,
        endpointMode: mode,
        errorCode: "TIMEOUT",
        error: `Gemini request timed out after ${timeoutMs}ms.`,
      };
    }
    return {
      ok: false,
      endpointMode: mode,
      errorCode: "NETWORK",
      error: err?.message || "Network request to Gemini failed.",
    };
  } finally {
    clearTimeout(timer);
  }
}

function shouldRetryVertexExpress(
  apiKey: string,
  firstResult: EndpointCallResult,
): boolean {
  if (!apiKey.startsWith("AQ.")) return false;
  return (
    firstResult.httpStatus === 400 ||
    firstResult.httpStatus === 401 ||
    firstResult.httpStatus === 403
  );
}

export async function testGeminiKey(
  hooks: GeminiBridgeDbHooks,
  options?: { apiKey?: string; model?: string; fetchImpl?: GeminiFetchLike },
): Promise<{
  ok: boolean;
  latencyMs?: number;
  model: string;
  endpointMode?: GeminiEndpointMode;
  errorCode?: GeminiErrorCode;
  error?: string;
}> {
  const status = getGeminiConfigStatus(hooks);
  const model =
    typeof options?.model === "string" && options.model.trim()
      ? normalizeGeminiModelId(options.model)
      : status.model || DEFAULT_GEMINI_MODEL;
  const storedPool = readStoredPool(hooks);
  const poolFirstPlain = storedPool
    .map((e) => decryptKey(e.encryptedKey, hooks))
    .find((k): k is string => Boolean(k));
  const apiKey =
    validateGeminiApiKey(options?.apiKey) ||
    poolFirstPlain ||
    decryptKey(hooks.getSetting(GEMINI_KEY_SETTING), hooks);

  if (!apiKey) {
    return {
      ok: false,
      model,
      errorCode: "NO_KEY",
      error: "No Gemini API key configured.",
    };
  }

  const testPayload = {
    contents: [
      {
        role: "user",
        parts: [{ text: 'Respond with valid JSON: {"ok":true}' }],
      },
    ],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 32,
      responseMimeType: "application/json",
    },
  };

  const fetchImpl = options?.fetchImpl ?? fetch;

  // 1) Always probe Gemini Developer API first during connection test
  const devResult = await callSingleGeminiEndpoint(
    apiKey,
    model,
    "developer",
    testPayload,
    GEMINI_TIMEOUT_MS,
    fetchImpl,
  );

  if (devResult.ok) {
    persistEndpointMode(hooks, "developer");
    return {
      ok: true,
      latencyMs: devResult.latencyMs,
      model,
      endpointMode: "developer",
    };
  }

  // 2) For AQ. keys failing 400/401/403 on Developer API, automatically try Vertex Express
  if (shouldRetryVertexExpress(apiKey, devResult)) {
    const vertexResult = await callSingleGeminiEndpoint(
      apiKey,
      model,
      "vertex_express",
      testPayload,
      GEMINI_TIMEOUT_MS,
      fetchImpl,
    );

    if (vertexResult.ok) {
      persistEndpointMode(hooks, "vertex_express");
      return {
        ok: true,
        latencyMs: vertexResult.latencyMs,
        model,
        endpointMode: "vertex_express",
      };
    }

    return {
      ok: false,
      model,
      errorCode: vertexResult.errorCode || "API_ERROR",
      error: vertexResult.error || "Gemini Vertex Express connection failed.",
    };
  }

  return {
    ok: false,
    model,
    errorCode: devResult.errorCode || "API_ERROR",
    error: devResult.error || "Gemini connection failed.",
  };
}

function buildGeminiVoicePrompt(req: GeminiInterpretRequest): string {
  const tagList = req.tags
    .slice(0, 40)
    .map((t) => `${t.code} (${t.label})`)
    .join(", ");

  const chaptersLine =
    Array.isArray(req.subjectChapters) && req.subjectChapters.length > 0
      ? `Active subject (${req.activeTimer.subject || "General"}) chapters: ${req.subjectChapters.slice(0, 20).join(", ")}.`
      : "";

  const undoLine = req.canUndoDiscard
    ? "A recent discard can currently be undone with undo_discard if the user says undo / wapas lao / restore."
    : "";

  return [
    "You are the strict, app-wide voice intent router for Lapwork, a desktop & mobile focus studio.",
    "The user may speak English, Hindi, or Hinglish naturally (including phonetic slips like 'स्टार्टस' -> analytics, 'टॉपिक' -> topic/tag, 'लेक्चर' -> Lecture, 'लीनियर अलजेब्रा' -> Linear Algebra).",
    `Wake word: "${req.wakeWord}". Current voice stage: "${req.wakeStage}".`,
    `Current timer state: status="${req.activeTimer.status}", timerMode="${req.activeTimer.timerMode || "stopwatch"}", focusPhase="${req.activeTimer.focusPhase || "focus"}", onBreak=${Boolean(req.activeTimer.onBreak)}${req.activeTimer.onBreak && req.activeTimer.breakRemainingMinutes !== undefined ? ` (${req.activeTimer.breakRemainingMinutes}m left)` : ""}, currentTitle="${req.activeTimer.lectureName}", currentTag="${req.activeTimer.subject}", netMinutes=${req.activeTimer.netMinutes}.`,
    `Available tag codes: ${tagList || "General (General)"}.`,
    chaptersLine,
    undoLine,
    "",
    "CRITICAL WAKE-WORD RULE:",
    req.wakeStage === "standby"
      ? `- Voice stage is STANDBY. Wake word is "${req.wakeWord}" (English "Timer", Hindi "टाइमर", or tiny ASR slip "tymer"). You MUST ONLY execute commands when the speaker EXPLICITLY spoke the wake word "${req.wakeWord}" / "टाइमर" (either standalone "${req.wakeWord}" -> [{"intent":"wake"}], OR one-shot "${req.wakeWord} <command>" in the same utterance -> [{"intent":"wake"}, ...actions])${req.canUndoDiscard ? `, OR explicitly said "undo" / "वापस लाओ" / "ग़लती से हो गया" to restore the active undo snapshot` : ""}.`
      : `- Voice stage is AWAKE. The user is actively giving a command and does NOT need to repeat "${req.wakeWord}".`,
    req.wakeStage === "standby"
      ? `- STRICT STANDBY BLOCK: If the speaker did NOT actually say "${req.wakeWord}" / "टाइमर" in this audio clip${req.canUndoDiscard ? " (and did not say undo)" : ""}, NEVER output wake, start, pause, resume, rename, set_tag, set_video_length, navigate, set_theme, app_action, or any executable command — even if background speech or lecture audio contains words like "start", "pause", "stop", "lecture", "delete", or "save". You MUST return {"transcript":"...","actions":[{"intent":"none","reason":"no-wake-word"}]}.`
      : `- If speech is just "${req.wakeWord}" alone, output intent "wake".`,
    req.wakeStage === "awake"
      ? "- If audio is silence, noise, or clearly unrelated background speech with NO app command, return {\"transcript\":\"...\",\"actions\":[{\"intent\":\"none\"}]}."
      : "",
    "",
    "CRITICAL SEPARATION: TOPIC/TAG (`set_tag`) VS SESSION TITLE (`rename`):",
    '- Use `"set_tag"` (`{"intent":"set_tag","tag":"CODE"}`) when changing ONLY the Subject/Topic dropdown (e.g. "change topic to Engineering Mathematics", "टॉपिक इंजीनियरिंग मैथमेटिक्स कर दो", "सब्जेक्ट OS लगा दो", "switch tag to DSA"). NEVER overwrite session title for a topic/subject change!',
    '- Use `"rename"` (`{"intent":"rename","title":"CLEAN_TITLE","tag":null}`) when changing ONLY the session title/name (e.g. "rename to Lecture 2013E", "इसका नाम 101E रख दो", "लेक्चर का नाम लेक्चर 2013 ई रख दो"). Set `"tag": null` unless user ALSO asked to switch topic.',
    '- If the user asks for BOTH in one sentence (e.g. "टॉपिक OS कर दो और नाम Lecture 2013E रख दो"), emit TWO chained actions: `[{"intent":"set_tag","tag":"OS"},{"intent":"rename","title":"Lecture 2013E","tag":null}]`.',
    "",
    "CLEAN TITLE EXTRACTION & ALPHANUMERIC CODES:",
    "- Strip ALL command wrapper words from `title`: NEVER include 'ka naam', 'naam', 'ye wala', 'rakh do', 'kar do', 'set kar do', 'daal do', 'the session to', 'rename to'.",
    "- Collapse accidental word repeats ('Lecture Lecture 2013E' -> 'Lecture 2013E').",
    "- Preserve ALL multi-digit numbers and compact trailing letters without spaces: 'लेक्चर 2013 ई रख दो' -> 'Lecture 2013E', 'ये वाला 2013 एफ कर दो' -> '2013F', '101 ई' -> '101E', '7 ई' -> '7E', '9 आई' -> '9I'. NEVER drop digits!",
    "- NEVER invent or prepend an unspoken subject/tag prefix (no 'OS Lecture 5E' when user said 'Start lecture 5E'; return `\"tag\": null`).",
    "",
    "Supported intents (single or up to 4 in `actions[]`):",
    '- "wake": wake word addressed alone.',
    '- "start": start timer/session, optional cleaned `title` and explicit `tag` (else `null`).',
    '- "pause": pause/hold/ruk jao/rok do/pause the session.',
    '- "resume": resume active paused timer (or start if idle).',
    '- "resume_last_session": reopen & continue the most recently saved session (e.g. "resume last session", "पिछला वाला सेशन रिज्यूम कर दो", "pichla session continue karo", "last session wapas chalu karo").',
    '- "add": add minutes (`minutes`: 1..720).',
    '- "subtract": subtract minutes (`minutes`: 1..720).',
    '- "save": save and finish current session.',
    '- "next": save current session and start next (optional `title` and `tag`).',
    '- "set_tag": change active Topic/Subject dropdown ONLY (`tag` matched strictly from Available tag codes).',
    '- "set_chapter": assign or clear Chapter (`chapter`: clean name in English matching Active subject chapters when close or `null` to clear, optional `subject`: tag code if also mentioned, `target`: "active"|"last_saved"). Examples: "चैप्टर लीनियर अलजेब्रा कर दो" -> `{"intent":"set_chapter","chapter":"Linear Algebra","target":"active"}`; "पिछले सेशन का चैप्टर CPU Scheduling कर दो" -> `{"intent":"set_chapter","chapter":"CPU Scheduling","target":"last_saved"}`; "चैप्टर हटा दो" -> `{"intent":"set_chapter","chapter":null,"target":"active"}`. Chainable: "OS में CPU Scheduling शुरू करो" -> `[{"intent":"set_tag","tag":"OS"},{"intent":"set_chapter","chapter":"CPU Scheduling","target":"active"},{"intent":"start","title":"","tag":null}]`.',
    '- "mark_chapter_done": toggle completion check (`chapter`?: clean name or `null` for active chapter, `subject`?: tag code or `null`, `done`: boolean). Examples: "लीनियर अलजेब्रा डन मार्क कर दो" -> `{"intent":"mark_chapter_done","chapter":"Linear Algebra","done":true}`; "ये चैप्टर पूरा हो गया" -> `{"intent":"mark_chapter_done","chapter":null,"done":true}`; "लीनियर अलजेब्रा अनडन कर दो" -> `{"intent":"mark_chapter_done","chapter":"Linear Algebra","done":false}`.',
    '- "rename": change active session title ONLY (cleaned `title`, `tag: null` unless explicitly spoken).',
    '- "set_video_length": log or clear lecture video duration (`durationSeconds`: integer seconds or `null` to clear, `target`: "active"|"last_saved"). Examples: "इस लेक्चर की वीडियो लेंथ 1 घंटा 45 मिनट डाल दो" -> `{"intent":"set_video_length","durationSeconds":6300,"target":"active"}`; "वीडियो लेंथ 90 मिनट कर दो" -> `5400`; "ये वीडियो 2 घंटे 10 मिनट की है" -> `7800`; "पिछले लेक्चर की वीडियो लेंथ 1 घंटा 20 मिनट कर दो" -> `{"intent":"set_video_length","durationSeconds":4800,"target":"last_saved"}`; "वीडियो लेंथ हटा दो" -> `{"intent":"set_video_length","durationSeconds":null,"target":"active"}`. Chainable with start/rename/set_tag!',
    '- "discard": discard active unsaved running/paused session ONLY when user says an explicit unambiguous session-discard phrase ("delete session", "delete the session", "delete this session", "discard session", "discard the session", "cancel session", "session delete kar do", "session hata do", "isko delete kar do"). STRICT ANTI-DISCARD GUARD: NEVER emit "discard" for casual filler, half-heard lecture words, or ambiguous short Hindi phrases ("theek hai", "theek hai jo ho rahi hai", "chhod do", "hata", "band", "rehne do"). If uncertain, return {"intent":"none"}.',
    '- "undo_discard": undo recent discard/save OR restore from persistent 2-slot Undo Vault ("undo", "last undo kar do", "undo last session", "discarded session wapas lao", "पिछला अनडू कर दो", "पिछला डिस्कार्ड वापस लाओ", "वापस लाओ", "ग़लती से हो गया", "restore").',
    '- "navigate": open screen/tab (`target`: "focus"|"history"|"analytics"|"settings", optional `settingsTab`: "general"|"voice"|"guard"|"sync"|"updates"). E.g. "स्टार्टस / स्टैट्स ओपन करो" -> target:"analytics"; "वॉइस सेटिंग्स खोलो" -> target:"settings", settingsTab:"voice".',
    '- "set_theme": switch appearance (`theme`: "dark"|"light"|"toggle"). E.g. "डार्क मोड से लाइट मोड कर दो" -> theme:"light".',
    '- "app_action": global action (`action`: "sync_now"|"open_mini_window"|"close_mini_window"|"toggle_mini_window"|"camera_guard_on"|"camera_guard_off"|"mute_tts"|"unmute_tts"). E.g. "mini window kholo" / "मिनी विंडो खोलो" -> "open_mini_window"; "mini window band karo" / "main window kholo" / "बड़ी विंडो खोलो" -> "close_mini_window".',
    '- "query_stats": speak live stats without leaving screen (`scope`: "today"|"week"|"streak"|"active"|"chapter", optional `chapter`: string | null). E.g. "आज कितनी पढ़ाई हुई?" -> scope:"today"; "मेरी स्ट्रीक कितनी है?" -> scope:"streak"; "अभी कितना टाइम हो गया?" -> scope:"active"; "लीनियर अलजेब्रा में कितने घंटे लगे?" -> `{"intent":"query_stats","scope":"chapter","chapter":"Linear Algebra"}`; "इस चैप्टर में कितना टाइम हो गया?" -> `{"intent":"query_stats","scope":"chapter","chapter":null}`.',
    '- "set_timer_mode": switch focus pacing (`timerMode`: "stopwatch"|"pomodoro", optional `preset`: "classic"|"deep"|"ultradian"|"custom", optional integers `focusMinutes` 5..180, `shortBreakMinutes` 1..45, `longBreakMinutes` 5..60, `roundsBeforeLong` 1..8, optional booleans `autoStartBreak`, `flowOvertimeEnabled`). Presets: 25/5="classic", 50/10="deep", 90/20="ultradian". Examples: "50 10 पोमोडोरो लगाओ" -> `{"intent":"set_timer_mode","timerMode":"pomodoro","preset":"deep"}`; "90 20 अल्ट्राडियन शुरू करो" -> chain set_timer_mode(ultradian) + start; "कस्टम 45 15 लगाओ" -> preset:"custom", focusMinutes:45, shortBreakMinutes:15; "स्टॉपवॉच मोड लगाओ" -> timerMode:"stopwatch"; "फ्लो ओवरटाइम बंद कर दो" -> timerMode:"pomodoro", flowOvertimeEnabled:false.',
    '- "break_control": manage dedicated study breaks (`action`: "save_and_take_break"|"start_break"|"pause_break"|"resume_break"|"extend_break"|"skip_break"|"break_status", optional `minutes`: integer 1..60). Examples: "सेव करके ब्रेक ले लो" / "save and take a break" -> action:"save_and_take_break"; "10 मिनट का ब्रेक लो" -> action:"start_break", minutes:10; "ब्रेक पाज़ करो" -> action:"pause_break"; "ब्रेक फिर से शुरू करो" -> action:"resume_break"; "ब्रेक 5 मिनट बढ़ाओ" -> action:"extend_break", minutes:5; "ब्रेक खत्म करो" / "back to study" -> action:"skip_break"; "ब्रेक में कितना टाइम बचा है?" -> action:"break_status".',
    '- "micro_break_control": manage Guided Micro-Breaks (`action`: "enable"|"disable"|"start_now"|"postpone"|"skip", optional `intervalMinutes`: 20|25|30|45, optional `durationSeconds`: 20|30|60, optional `postponeMinutes`: integer). Examples: "माइक्रो ब्रेक ऑन करो" -> action:"enable"; "हर 30 मिनट में माइक्रो ब्रेक लगाओ" -> action:"enable", intervalMinutes:30; "माइक्रो ब्रेक 5 मिनट टाल दो" -> action:"postpone", postponeMinutes:5; "माइक्रो ब्रेक अभी शुरू करो" -> action:"start_now"; "माइक्रो ब्रेक स्किप करो" -> action:"skip".',
    '- "set_daily_goal": update today/active daily study goal (`minutes`: integer 15..960). Examples: "आज का गोल 8 घंटे कर दो" -> `{"intent":"set_daily_goal","minutes":480}`; "set daily goal to 6 hours 30 minutes" -> `{"intent":"set_daily_goal","minutes":390}`.',
    '- "toggle_zen_mode": enter/exit distraction-free Zen Focus view (`enabled`: boolean | "toggle"). Examples: "ज़ेन मोड ऑन करो" -> `{"intent":"toggle_zen_mode","enabled":true}`; "zen mode band karo" -> `{"intent":"toggle_zen_mode","enabled":false}`; "toggle zen mode" -> `{"intent":"toggle_zen_mode","enabled":"toggle"}`.',
    '- "idle_nudge_control": configure Smart Idle Blink Nudge (`action`: "enable"|"disable"|"snooze", optional `minutes` clamped 1..120 for snooze). Examples: "आइडल नज बंद कर दो" -> action:"disable"; "नज को 30 मिनट के लिए स्नूज़ कर दो" -> `{"intent":"idle_nudge_control","action":"snooze","minutes":30}`.',
    '- "set_tts_voice": change AI reply voice or language (optional `voice`: "hi-IN-SwaraNeural"|"hi-IN-MadhurNeural"|"en-IN-NeerjaNeural"|"en-IN-PrabhatNeural", optional `language`: "auto"|"hindi"|"english"). Examples: "मेल वॉइस कर दो" -> voice:"hi-IN-MadhurNeural"; "इंग्लिश आवाज़ लगा दो" -> voice:"en-IN-NeerjaNeural", language:"english"; "हिंदी आवाज़ कर दो" -> voice:"hi-IN-SwaraNeural", language:"hindi".',
    '- "open_window": restore and bring the main desktop window cleanly to the foreground.',
    '- "minimize_window": minimize the visible window cleanly WITHOUT hiding to System Tray (Full Window -> Mini-Window; Mini-Window -> Taskbar keeping its Taskbar icon visible). Use for "minimize", "minimize window", "minimize kar do", "मिनिमाइज़ कर दो", "window minimize karo", "chota kar do". NEVER emit "hide_window" when the user says "minimize" without "to tray"!',
    '- "send_to_back": send the visible Lapwork window (Full or Mini) cleanly behind the active app without minimizing or closing (e.g. "back pe chale jao", "peeche jao", "peeche bhej do", "send to back", "go behind", "background mein jao").',
    '- "hide_window": hide both Full & Mini windows to System Tray Standby while keeping voice listening ON (use ONLY for "hide window", "hide", "tray mein chhupa do", "minimize to tray", "quit", "quit app", "close", "exit", "band karo", "app band karo", "isko band karo"). CRITICAL: For "Timer discard and quit" (or "discard and close"), ALWAYS emit `[{"intent":"wake"},{"intent":"discard"},{"intent":"hide_window"}]` — NEVER emit "mic_off" and NEVER stop listening on quit/close!',
    '- "push_staging_log": push saved study sessions for today (or optional `dateIst` YYYY-MM-DD) to the `GATE CSE Auto-Log (Raw)` Google Sheet (NEVER stops active running timer). Examples: "आज का लॉग शीट में पुश कर दो" -> `{"intent":"push_staging_log"}`; "push today\'s log to sheet" -> `{"intent":"push_staging_log"}`; "staging sheet sync kar do" -> `{"intent":"push_staging_log"}`.',
    '- "sleep_voice": return voice assistant to Standby.',
    '- "mic_off": turn voice microphone off completely ONLY when explicitly asked to mute/stop the microphone ("mic off", "stop listening", "mute mic", "turn off mic", "voice off"). NEVER use "mic_off" for "quit" or "close"!',
    '- "none": speech is not an app command (use strictly for Standby speech without wake word or background speech).',
    "",
    "OUTPUT FORMAT (JSON ONLY):",
    '- Single OR multi-step chained request: {"transcript":"exact words heard in clean English/Latin script","actions":[{"intent":"..."}]}',
    '- (Single-action flat object `{"intent":"...","transcript":"..."}` is also valid.)',
    "Rules:",
    "- Always fill `transcript` with the exact words spoken (in clean Latin/English script).",
    "- Match `tag` strictly to Available tag codes ONLY when explicitly spoken, otherwise `null`.",
    "- Never invent commands for background lecture speech or silence.",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function interpretAudioWithGemini(
  hooks: GeminiBridgeDbHooks,
  req: GeminiInterpretRequest,
  options?: {
    fetchImpl?: GeminiFetchLike;
    retryDelayMs?: number;
    nowMs?: number;
  },
): Promise<{
  ok: boolean;
  rawText?: string;
  latencyMs?: number;
  endpointMode?: GeminiEndpointMode;
  usedModel?: string;
  usedKeyId?: string;
  errorCode?: GeminiErrorCode;
  error?: string;
}> {
  const status = getGeminiConfigStatus(hooks);
  const nowMs = options?.nowMs ?? Date.now();
  const storedPool = readStoredPool(hooks);
  const poolKeys = storedPool
    .map((entry) => ({
      entry,
      apiKey: decryptKey(entry.encryptedKey, hooks),
    }))
    .filter((r): r is { entry: StoredGeminiPoolEntry; apiKey: string } =>
      Boolean(r.apiKey),
    );

  if (poolKeys.length === 0) {
    return {
      ok: false,
      errorCode: "NO_KEY",
      error: "No Gemini API key configured.",
    };
  }

  if (!req.wavBase64 || typeof req.wavBase64 !== "string") {
    return {
      ok: false,
      errorCode: "API_ERROR",
      error: "Missing audio payload.",
    };
  }

  const primaryModel = normalizeGeminiModelId(status.model || DEFAULT_GEMINI_MODEL);
  const modelOrder = [
    primaryModel,
    ...FALLBACK_GEMINI_MODELS.filter(
      (m) => m.toLowerCase() !== primaryModel.toLowerCase(),
    ),
  ];

  // Candidate routes: first rotate all healthy keys on primary model, then fallback models
  const candidateRoutes: Array<{
    keyEntry: StoredGeminiPoolEntry;
    apiKey: string;
    model: string;
  }> = [];
  for (const modelName of modelOrder) {
    for (const pk of poolKeys) {
      if (!getActiveModelCooldown(hooks, pk.entry.id, modelName, nowMs)) {
        candidateRoutes.push({
          keyEntry: pk.entry,
          apiKey: pk.apiKey,
          model: modelName,
        });
      }
    }
  }

  if (candidateRoutes.length === 0) {
    return {
      ok: false,
      errorCode: "QUOTA",
      error: "All configured Gemini API keys are temporarily in quota/error cooldown.",
    };
  }

  const payload = {
    contents: [
      {
        role: "user",
        parts: [
          { text: buildGeminiVoicePrompt(req) },
          {
            inlineData: {
              mimeType: "audio/wav",
              data: req.wavBase64,
            },
          },
        ],
      },
    ],
    generationConfig: {
      temperature: 0,
      maxOutputTokens: 512,
      responseMimeType: "application/json",
    },
  };

  const fetchImpl = options?.fetchImpl ?? fetch;
  const retryDelayMs = options?.retryDelayMs ?? 350;
  const maxAttempts = Math.min(MAX_GEMINI_ROTATION_ATTEMPTS, candidateRoutes.length);
  let attemptsMade = 0;

  let lastResult: EndpointCallResult | null = null;
  let lastEndpointMode: GeminiEndpointMode = readEndpointMode(hooks).mode;

  for (let i = 0; i < candidateRoutes.length; i++) {
    if (attemptsMade >= maxAttempts) break;
    const route = candidateRoutes[i];
    if (
      getActiveModelCooldown(hooks, route.keyEntry.id, route.model, nowMs)
    ) {
      continue;
    }
    attemptsMade += 1;

    const cachedState = readEndpointMode(hooks);
    const keyExplicit =
      Boolean(route.keyEntry.endpointMode) ||
      (i === 0 && cachedState.explicit && route.keyEntry.id === poolKeys[0].entry.id);
    const targetMode: GeminiEndpointMode =
      route.keyEntry.endpointMode ||
      (route.keyEntry.id === poolKeys[0].entry.id ? cachedState.mode : "developer");

    const callWithSingleTransientRetry = async (
      apiKeyToUse: string,
      modelToUse: string,
      epMode: GeminiEndpointMode,
    ): Promise<EndpointCallResult> => {
      const first = await callSingleGeminiEndpoint(
        apiKeyToUse,
        modelToUse,
        epMode,
        payload,
        GEMINI_TIMEOUT_MS,
        fetchImpl,
      );
      const networkOnline =
        typeof navigator === "undefined" || navigator.onLine !== false;
      if (
        !first.ok &&
        networkOnline &&
        (first.errorCode === "TIMEOUT" || first.errorCode === "SERVER")
      ) {
        if (retryDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        }
        return callSingleGeminiEndpoint(
          apiKeyToUse,
          modelToUse,
          epMode,
          payload,
          GEMINI_TIMEOUT_MS,
          fetchImpl,
        );
      }
      return first;
    };

    let result = await callWithSingleTransientRetry(
      route.apiKey,
      route.model,
      targetMode,
    );

    if (
      !result.ok &&
      !keyExplicit &&
      targetMode === "developer" &&
      shouldRetryVertexExpress(route.apiKey, result)
    ) {
      const vertexResult = await callWithSingleTransientRetry(
        route.apiKey,
        route.model,
        "vertex_express",
      );
      result = vertexResult;
      if (vertexResult.ok) {
        route.keyEntry.endpointMode = "vertex_express";
        writeStoredPool(hooks, storedPool);
        if (route.keyEntry.id === poolKeys[0].entry.id) {
          persistEndpointMode(hooks, "vertex_express");
        }
      }
    }

    lastResult = result;
    lastEndpointMode = result.endpointMode;

    if (result.ok) {
      activePoolKeyCache.set(hooks, route.keyEntry.id);
      return {
        ok: true,
        rawText: result.text,
        latencyMs: result.latencyMs,
        endpointMode: result.endpointMode,
        usedModel: route.model,
        usedKeyId: route.keyEntry.id,
      };
    }

    if (result.errorCode === "QUOTA") {
      const parsed = parseGeminiRetryDelayMs(
        `${result.error || ""} ${result.rawErrorBody || ""}`,
      );
      setModelCooldown(
        hooks,
        route.keyEntry.id,
        route.model,
        nowMs + parsed.delayMs,
        result.error || "Quota limit reached (429)",
      );
      continue;
    }

    if (result.errorCode === "AUTH") {
      setModelCooldown(
        hooks,
        route.keyEntry.id,
        route.model,
        nowMs + MAX_QUOTA_COOLDOWN_MS,
        result.error || "Invalid API key",
        true,
      );
      continue;
    }

    // Non-rotatable error (NETWORK / TIMEOUT after retry / API_ERROR): return cleanly
    break;
  }

  return {
    ok: false,
    endpointMode: lastEndpointMode,
    errorCode: lastResult?.errorCode || "API_ERROR",
    error: lastResult?.error || "Gemini request failed.",
  };
}
