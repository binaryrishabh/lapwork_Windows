import { safeStorage } from "electron";

export const GEMINI_KEY_SETTING = "voice_gemini_api_key_enc";
export const GEMINI_MODEL_SETTING = "voice_gemini_model";
export const DEFAULT_GEMINI_MODEL = "gemini-2.5-flash";
const GEMINI_TIMEOUT_MS = 6000;

export type GeminiErrorCode =
  | "NO_KEY"
  | "AUTH"
  | "QUOTA"
  | "TIMEOUT"
  | "NETWORK"
  | "API_ERROR";

export interface GeminiBridgeDbHooks {
  getSetting: (key: string) => string | null;
  setSetting: (key: string, value: string) => void;
  deleteSetting: (key: string) => void;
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
  };
  tags: Array<{ code: string; label: string }>;
  canUndoDiscard?: boolean;
}

export interface GeminiConfigStatus {
  configured: boolean;
  maskedKey: string;
  model: string;
  encryptionAvailable: boolean;
}

function maskApiKey(key: string): string {
  const trimmed = key.trim();
  if (!trimmed) return "";
  if (trimmed.length <= 8) return "****";
  return `${trimmed.slice(0, 4)}...${trimmed.slice(-4)}`;
}

function encryptKey(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (safeStorage.isEncryptionAvailable()) {
    const cipher = safeStorage.encryptString(trimmed).toString("base64");
    return `enc:${cipher}`;
  }
  return `b64:${Buffer.from(trimmed, "utf8").toString("base64")}`;
}

function decryptKey(stored: string | null): string | null {
  if (!stored || typeof stored !== "string") return null;
  const val = stored.trim();
  if (!val) return null;
  try {
    if (val.startsWith("enc:")) {
      if (!safeStorage.isEncryptionAvailable()) return null;
      const buf = Buffer.from(val.slice(4), "base64");
      return safeStorage.decryptString(buf).trim() || null;
    }
    if (val.startsWith("b64:")) {
      return Buffer.from(val.slice(4), "base64").toString("utf8").trim() || null;
    }
    return val;
  } catch {
    return null;
  }
}

export function getGeminiConfigStatus(
  hooks: GeminiBridgeDbHooks,
): GeminiConfigStatus {
  const storedModel = hooks.getSetting(GEMINI_MODEL_SETTING);
  const model =
    storedModel && storedModel.trim() ? storedModel.trim() : DEFAULT_GEMINI_MODEL;
  const decrypted = decryptKey(hooks.getSetting(GEMINI_KEY_SETTING));
  return {
    configured: Boolean(decrypted),
    maskedKey: decrypted ? maskApiKey(decrypted) : "",
    model,
    encryptionAvailable: safeStorage.isEncryptionAvailable(),
  };
}

export function setGeminiConfig(
  hooks: GeminiBridgeDbHooks,
  options: { apiKey?: string; model?: string },
): GeminiConfigStatus {
  if (typeof options.apiKey === "string" && options.apiKey.trim()) {
    hooks.setSetting(GEMINI_KEY_SETTING, encryptKey(options.apiKey));
  }
  if (typeof options.model === "string" && options.model.trim()) {
    hooks.setSetting(GEMINI_MODEL_SETTING, options.model.trim());
  }
  return getGeminiConfigStatus(hooks);
}

export function clearGeminiKey(hooks: GeminiBridgeDbHooks): GeminiConfigStatus {
  hooks.deleteSetting(GEMINI_KEY_SETTING);
  return getGeminiConfigStatus(hooks);
}

function classifyHttpError(status: number, bodyText: string): {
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

  if (status === 400 && /api key/i.test(detail)) {
    return { errorCode: "AUTH", message: detail };
  }
  if (status === 401 || status === 403) {
    return { errorCode: "AUTH", message: detail };
  }
  if (status === 429) {
    return { errorCode: "QUOTA", message: detail };
  }
  return { errorCode: "API_ERROR", message: detail };
}

async function callGeminiEndpoint(
  apiKey: string,
  model: string,
  payload: Record<string, unknown>,
  timeoutMs = GEMINI_TIMEOUT_MS,
): Promise<{ ok: true; text: string; latencyMs: number } | { ok: false; errorCode: GeminiErrorCode; error: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const startedAt = Date.now();
  const safeModel = encodeURIComponent(model.replace(/^models\//, "").trim() || DEFAULT_GEMINI_MODEL);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${safeModel}:generateContent`;

  try {
    const response = await fetch(endpoint, {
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
        errorCode: "API_ERROR",
        error: "Gemini returned an empty response.",
      };
    }

    return { ok: true, text, latencyMs };
  } catch (err: any) {
    if (err?.name === "AbortError") {
      return {
        ok: false,
        errorCode: "TIMEOUT",
        error: `Gemini request timed out after ${timeoutMs}ms.`,
      };
    }
    return {
      ok: false,
      errorCode: "NETWORK",
      error: err?.message || "Network request to Gemini failed.",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function testGeminiKey(
  hooks: GeminiBridgeDbHooks,
  options?: { apiKey?: string; model?: string },
): Promise<{
  ok: boolean;
  latencyMs?: number;
  model: string;
  errorCode?: GeminiErrorCode;
  error?: string;
}> {
  const status = getGeminiConfigStatus(hooks);
  const model = options?.model?.trim() || status.model || DEFAULT_GEMINI_MODEL;
  const apiKey = options?.apiKey?.trim() || decryptKey(hooks.getSetting(GEMINI_KEY_SETTING));

  if (!apiKey) {
    return {
      ok: false,
      model,
      errorCode: "NO_KEY",
      error: "No Gemini API key configured.",
    };
  }

  const result = await callGeminiEndpoint(
    apiKey,
    model,
    {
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
    },
    GEMINI_TIMEOUT_MS,
  );

  if (result.ok) {
    return {
      ok: true,
      latencyMs: result.latencyMs,
      model,
    };
  }

  return {
    ok: false,
    model,
    errorCode: "errorCode" in result ? result.errorCode : "API_ERROR",
    error: "error" in result ? result.error : "Gemini connection failed.",
  };
}

function buildGeminiVoicePrompt(req: GeminiInterpretRequest): string {
  const tagList = req.tags
    .slice(0, 40)
    .map((t) => `${t.code} (${t.label})`)
    .join(", ");

  const undoLine = req.canUndoDiscard
    ? "A recent discard can currently be undone with undo_discard if the user says undo / wapas lao / restore."
    : "";

  return [
    "You are the strict offline-first voice intent router for Lapwork, a distraction-free desktop focus timer.",
    "The user may speak English, Hindi, or Hinglish (e.g. 'timer band karo', 'paanch minute aur add karo', 'naam change karke OS lecture 5 kar do', 'timer hatao', 'timer shuru karo').",
    `Wake word: "${req.wakeWord}". Current voice stage: "${req.wakeStage}".`,
    `Current timer state: status="${req.activeTimer.status}", title="${req.activeTimer.lectureName}", tag="${req.activeTimer.subject}", netMinutes=${req.activeTimer.netMinutes}.`,
    `Available tag codes: ${tagList || "General (General)"}.`,
    undoLine,
    "",
    "CRITICAL WAKE-WORD RULE:",
    req.wakeStage === "standby"
      ? `- Voice stage is STANDBY. Only execute a command if the speaker explicitly addresses "${req.wakeWord}" (or slight ASR variant like "tymer"/"hey ${req.wakeWord}").`
      : `- Voice stage is AWAKE. The user is actively giving a command and does NOT need to repeat "${req.wakeWord}".`,
    req.wakeStage === "standby"
      ? `- If speech is standby wake-word ONLY (e.g. "${req.wakeWord}", "hey ${req.wakeWord}"), output intent "wake".`
      : `- If speech is just "${req.wakeWord}" alone, output intent "wake".`,
    req.wakeStage === "standby"
      ? "- If the speech does NOT begin with or address the wake word (for instance background YouTube lecture audio, conversation, coughing, or random noise), MUST output intent \"ignored\" with reason \"no-wake-word\"."
      : "- If the speech is clearly unintelligible noise, silence, or unrelated background speech, output intent \"ignored\" with reason \"unrecognized\".",
    "",
    "Supported intents (pick exactly one):",
    '- "wake": wake word addressed alone.',
    '- "start": start session, optionally setting lectureName and subject.',
    '- "pause": pause/hold/ruk jao/break.',
    '- "resume": resume/continue/chalu karo.',
    '- "add": add minutes to active timer (required integer minutes 1..720).',
    '- "subtract": subtract/deduct minutes from active timer (required integer minutes 1..720).',
    '- "save": save and finish current session.',
    '- "next": save current session and immediately start next session (optional lectureName/subject).',
    '- "rename": change/rename current running or paused session title (lectureName) and/or tag (subject).',
    '- "discard": discard/delete/drop current unsaved session.',
    '- "undo_discard": undo the just-discarded session.',
    '- "total": speak today\'s total focus time or current timer status.',
    '- "open_window": open/show main window.',
    '- "hide_window": hide/minimize to tray.',
    '- "sleep_voice": stop waiting / go back to standby sleep.',
    '- "mic_off": turn microphone off completely.',
    '- "ignored": not a valid command.',
    "",
    'Return ONLY a single JSON object matching: {"intent":"...","transcript":"exact words heard","lectureName":"","subject":"","minutes":0,"reason":""}',
    "Rules:",
    "- Match subject strictly to one of the available tag codes when mentioned, or empty string if none mentioned.",
    "- Normalize lecture codes cleanly if spoken (e.g. 'lecture seven b' -> 'Lec 7B').",
    "- Never invent commands if audio is silence or background speech.",
  ]
    .filter(Boolean)
    .join("\n");
}

export async function interpretAudioWithGemini(
  hooks: GeminiBridgeDbHooks,
  req: GeminiInterpretRequest,
): Promise<{
  ok: boolean;
  rawText?: string;
  latencyMs?: number;
  errorCode?: GeminiErrorCode;
  error?: string;
}> {
  const status = getGeminiConfigStatus(hooks);
  const apiKey = decryptKey(hooks.getSetting(GEMINI_KEY_SETTING));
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

  return callGeminiEndpoint(
    apiKey,
    status.model || DEFAULT_GEMINI_MODEL,
    {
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
        maxOutputTokens: 256,
        responseMimeType: "application/json",
      },
    },
    GEMINI_TIMEOUT_MS,
  );
}
