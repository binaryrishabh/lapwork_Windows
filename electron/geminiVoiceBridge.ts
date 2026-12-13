export const GEMINI_KEY_SETTING = "voice_gemini_api_key_enc";
export const GEMINI_MODEL_SETTING = "voice_gemini_model";
export const GEMINI_ENDPOINT_MODE_SETTING = "voice_gemini_endpoint_mode";
export const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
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
}

const endpointCache = new WeakMap<GeminiBridgeDbHooks, GeminiEndpointMode>();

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

export function getGeminiConfigStatus(
  hooks: GeminiBridgeDbHooks,
): GeminiConfigStatus {
  const model = resolveConfiguredModel(hooks);
  const decrypted = decryptKey(hooks.getSetting(GEMINI_KEY_SETTING), hooks);
  const { mode } = readEndpointMode(hooks);
  return {
    configured: Boolean(decrypted),
    maskedKey: decrypted ? maskApiKey(decrypted) : "",
    model,
    endpointMode: mode,
    encryptionAvailable: isDpapiAvailable(hooks),
  };
}

export function setGeminiConfig(
  hooks: GeminiBridgeDbHooks,
  options: { apiKey?: string; model?: string },
): GeminiConfigStatus {
  const validKey = validateGeminiApiKey(options.apiKey);
  if (validKey) {
    hooks.setSetting(GEMINI_KEY_SETTING, encryptKey(validKey, hooks));
    // Clear previous key's detected endpoint so next test/call auto-detects cleanly
    endpointCache.delete(hooks);
    hooks.deleteSetting(GEMINI_ENDPOINT_MODE_SETTING);
  }
  if (typeof options.model === "string") {
    const cleanedModel = normalizeGeminiModelId(options.model);
    hooks.setSetting(GEMINI_MODEL_SETTING, cleanedModel);
  }
  return getGeminiConfigStatus(hooks);
}

export function clearGeminiKey(hooks: GeminiBridgeDbHooks): GeminiConfigStatus {
  hooks.deleteSetting(GEMINI_KEY_SETTING);
  endpointCache.delete(hooks);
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
  const apiKey =
    validateGeminiApiKey(options?.apiKey) ||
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
    '- "open_window": restore/maximize main desktop window.',
    '- "hide_window": hide/minimize both Full & Mini windows to System Tray Standby while keeping voice listening ON (ALWAYS use "hide_window" for "quit", "quit app", "close", "exit", "hide", "hide window", "minimize to tray", "band karo", "app band karo", "isko band karo"). CRITICAL: For "Timer discard and quit" (or "discard and close"), ALWAYS emit `[{"intent":"wake"},{"intent":"discard"},{"intent":"hide_window"}]` — NEVER emit "mic_off" and NEVER stop listening on quit/close!',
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
  options?: { fetchImpl?: GeminiFetchLike; retryDelayMs?: number },
): Promise<{
  ok: boolean;
  rawText?: string;
  latencyMs?: number;
  endpointMode?: GeminiEndpointMode;
  errorCode?: GeminiErrorCode;
  error?: string;
}> {
  const status = getGeminiConfigStatus(hooks);
  const apiKey = decryptKey(hooks.getSetting(GEMINI_KEY_SETTING), hooks);
  if (!apiKey) {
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

  const model = status.model || DEFAULT_GEMINI_MODEL;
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
  const { mode: cachedMode, explicit } = readEndpointMode(hooks);

  const callWithSingleTransientRetry = async (
    targetMode: GeminiEndpointMode,
  ): Promise<EndpointCallResult> => {
    const first = await callSingleGeminiEndpoint(
      apiKey,
      model,
      targetMode,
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
        apiKey,
        model,
        targetMode,
        payload,
        GEMINI_TIMEOUT_MS,
        fetchImpl,
      );
    }
    return first;
  };

  const primaryResult = await callWithSingleTransientRetry(cachedMode);

  if (primaryResult.ok) {
    return {
      ok: true,
      rawText: primaryResult.text,
      latencyMs: primaryResult.latencyMs,
      endpointMode: cachedMode,
    };
  }

  // If user never clicked "Test Connection" with an AQ. key yet, seamlessly auto-detect & cache Vertex Express
  if (!explicit && cachedMode === "developer" && shouldRetryVertexExpress(apiKey, primaryResult)) {
    const vertexResult = await callWithSingleTransientRetry("vertex_express");
    if (vertexResult.ok) {
      persistEndpointMode(hooks, "vertex_express");
      return {
        ok: true,
        rawText: vertexResult.text,
        latencyMs: vertexResult.latencyMs,
        endpointMode: "vertex_express",
      };
    }
    return {
      ok: false,
      endpointMode: "vertex_express",
      errorCode: vertexResult.errorCode || "API_ERROR",
      error: vertexResult.error || "Gemini request failed.",
    };
  }

  return {
    ok: false,
    endpointMode: cachedMode,
    errorCode: primaryResult.errorCode || "API_ERROR",
    error: primaryResult.error || "Gemini request failed.",
  };
}
