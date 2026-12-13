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
export const NEURAL_TTS_TIMEOUT_MS = 3000;
const MAX_CACHE_ENTRIES = 60;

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

  const voice = sanitizeNeuralVoice(req?.voice);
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

  const timeoutMs = Math.max(200, deps?.timeoutMs ?? NEURAL_TTS_TIMEOUT_MS);
  const tts: NeuralTtsClientLike = deps?.createClient
    ? deps.createClient()
    : new MsEdgeTTS({
        connectionTimeoutMs: timeoutMs,
        synthesisTimeoutMs: timeoutMs,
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
        reject(new Error(`Neural TTS timed out after ${timeoutMs}ms`));
      }, timeoutMs);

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
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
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
