import https from "node:https";
import { MsEdgeTTS, OUTPUT_FORMAT } from "msedge-tts";

export type NeuralTtsVoiceId =
  | "hi-IN-SwaraNeural"
  | "hi-IN-MadhurNeural"
  | "en-IN-NeerjaNeural"
  | "en-IN-PrabhatNeural";

export interface NeuralTtsSynthRequest {
  text: string;
  voice?: string;
  rate?: number;
}

export type NeuralTtsSynthResponse =
  | {
      ok: true;
      audioBase64: string;
      mimeType: "audio/mpeg";
      cached: boolean;
    }
  | {
      ok: false;
      error: string;
    };

export const DEFAULT_NEURAL_VOICE: NeuralTtsVoiceId = "hi-IN-SwaraNeural";
export const NEURAL_TTS_TIMEOUT_MS = 6000;
const MAX_CACHE_ENTRIES = 60;

// Shared IPv4 agent avoids Windows/ISP dual-stack IPv6 WebSocket handshake hangs
const ipv4Agent = new https.Agent({
  family: 4,
  keepAlive: false,
});

export function resolveEffectiveNeuralVoice(
  voice: NeuralTtsVoiceId,
  text: string,
): NeuralTtsVoiceId {
  // Microsoft returns 0 audio bytes when en-IN voices receive Devanagari script
  if (/[\u0900-\u097F]/.test(text)) {
    if (voice === "en-IN-NeerjaNeural") return "hi-IN-SwaraNeural";
    if (voice === "en-IN-PrabhatNeural") return "hi-IN-MadhurNeural";
  }
  return voice;
}

export const ALLOWED_NEURAL_VOICES = new Set<NeuralTtsVoiceId>([
  "hi-IN-SwaraNeural",
  "hi-IN-MadhurNeural",
  "en-IN-NeerjaNeural",
  "en-IN-PrabhatNeural",
]);

const audioCache = new Map<string, string>();

export function sanitizeNeuralVoice(raw?: string): NeuralTtsVoiceId {
  const cleaned = (raw || "").trim() as NeuralTtsVoiceId;
  return ALLOWED_NEURAL_VOICES.has(cleaned) ? cleaned : DEFAULT_NEURAL_VOICE;
}

export function formatProsodyRate(rate?: number): string {
  const safeRate =
    typeof rate === "number" && Number.isFinite(rate)
      ? Math.min(1.35, Math.max(0.85, rate))
      : 1.05;
  const pct = Math.round((safeRate - 1) * 100);
  return pct >= 0 ? `+${pct}%` : `${pct}%`;
}

function escapeXml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function touchCache(key: string): string | null {
  const hit = audioCache.get(key);
  if (!hit) return null;
  audioCache.delete(key);
  audioCache.set(key, hit);
  return hit;
}

function writeCache(key: string, base64: string): void {
  if (audioCache.has(key)) {
    audioCache.delete(key);
  }
  audioCache.set(key, base64);
  while (audioCache.size > MAX_CACHE_ENTRIES) {
    const oldest = audioCache.keys().next().value;
    if (oldest !== undefined) {
      audioCache.delete(oldest);
    } else {
      break;
    }
  }
}

export function getNeuralTtsCacheSize(): number {
  return audioCache.size;
}

export function clearNeuralTtsCache(): void {
  audioCache.clear();
}

export interface NeuralTtsClientLike {
  setMetadata: (voice: string, format: OUTPUT_FORMAT) => Promise<void>;
  toStream: (
    text: string,
    options?: { rate?: string },
  ) => { audioStream: NodeJS.ReadableStream };
  close: () => void;
}

export async function synthesizeNeuralTts(
  req: NeuralTtsSynthRequest,
  deps?: {
    createClient?: () => NeuralTtsClientLike;
    timeoutMs?: number;
  },
): Promise<NeuralTtsSynthResponse> {
  const cleanText = (req?.text || "").trim().slice(0, 500);
  if (!cleanText) {
    return { ok: false, error: "Empty TTS text" };
  }

  const requestedVoice = sanitizeNeuralVoice(req?.voice);
  const voice = resolveEffectiveNeuralVoice(requestedVoice, cleanText);
  const rateStr = formatProsodyRate(req?.rate);
  const cacheKey = `${voice}|${rateStr}|${cleanText}`;

  const cached = touchCache(cacheKey);
  if (cached) {
    return {
      ok: true,
      audioBase64: cached,
      mimeType: "audio/mpeg",
      cached: true,
    };
  }

  const totalBudgetMs = Math.max(200, deps?.timeoutMs ?? NEURAL_TTS_TIMEOUT_MS);
  const maxAttempts = !deps?.createClient && totalBudgetMs >= 2000 ? 2 : 1;
  const startedAtMs = Date.now();
  let lastError = "Neural TTS synthesis failed";

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const elapsedMs = Date.now() - startedAtMs;
    const remainingMs = totalBudgetMs - elapsedMs;
    if (attempt > 1 && remainingMs < 1500) {
      break;
    }
    const attemptTimeoutMs =
      attempt === 1
        ? totalBudgetMs
        : Math.max(1500, remainingMs);

    const tts: NeuralTtsClientLike = deps?.createClient
      ? deps.createClient()
      : new MsEdgeTTS({
          agent: ipv4Agent,
          connectionTimeoutMs: attemptTimeoutMs,
          synthesisTimeoutMs: attemptTimeoutMs,
        });

    let timeoutHandle: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    try {
      const audioBase64 = await new Promise<string>((resolve, reject) => {
        timeoutHandle = setTimeout(() => {
          if (settled) return;
          settled = true;
          try {
            tts.close();
          } catch {
            // ignore
          }
          reject(new Error(`Neural TTS timed out after ${attemptTimeoutMs}ms`));
        }, attemptTimeoutMs);

        void tts
          .setMetadata(voice, OUTPUT_FORMAT.AUDIO_24KHZ_48KBITRATE_MONO_MP3)
          .then(() => {
            if (settled) return;
            const { audioStream } = tts.toStream(escapeXml(cleanText), {
              rate: rateStr,
            });
            const chunks: Buffer[] = [];
            audioStream.on("data", (chunk: Buffer | Uint8Array | string) => {
              if (settled) return;
              chunks.push(
                Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array),
              );
            });
            audioStream.on("end", () => {
              if (settled) return;
              settled = true;
              const buf = Buffer.concat(chunks);
              if (buf.length === 0) {
                reject(new Error("Neural TTS returned empty audio"));
                return;
              }
              resolve(buf.toString("base64"));
            });
            audioStream.on("error", (err: unknown) => {
              if (settled) return;
              settled = true;
              reject(err instanceof Error ? err : new Error(String(err)));
            });
          })
          .catch((err: unknown) => {
            if (settled) return;
            settled = true;
            reject(err instanceof Error ? err : new Error(String(err)));
          });
      });

      writeCache(cacheKey, audioBase64);
      return {
        ok: true,
        audioBase64,
        mimeType: "audio/mpeg",
        cached: false,
      };
    } catch (err: unknown) {
      lastError = err instanceof Error ? err.message : String(err);
      if (attempt >= maxAttempts || /timed out/i.test(lastError)) {
        return {
          ok: false,
          error: lastError,
        };
      }
    } finally {
      if (timeoutHandle !== null) {
        clearTimeout(timeoutHandle);
        timeoutHandle = null;
      }
      try {
        tts.close();
      } catch {
        // ignore close errors
      }
    }
  }

  return {
    ok: false,
    error: lastError,
  };
}
