import { app } from "electron";
import fs from "fs";
import path from "path";
import http from "http";
import https from "https";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export const VOSK_MODEL_ID = "vosk-model-small-en-in-0.4";
export const VOSK_MODEL_ARCHIVE = `${VOSK_MODEL_ID}.tar.gz`;
export const VOSK_MODEL_URL = `https://alphacephei.com/vosk/models/${VOSK_MODEL_ID}.zip`;
const MIN_VALID_VOSK_BYTES = 10 * 1024 * 1024;

export const SILERO_MODEL_FILE = "silero_vad_v5.onnx";
export const SILERO_PRIMARY_URL =
  "https://cdn.jsdelivr.net/npm/@ricky0123/vad-web@0.0.22/dist/silero_vad_v5.onnx";
export const SILERO_FALLBACK_URL =
  "https://raw.githubusercontent.com/snakers4/silero-vad/master/src/silero_vad/data/silero_vad.onnx";
const MIN_VALID_SILERO_BYTES = 500 * 1024;

export const WHISPER_MODEL_ID = "onnx-community/whisper-base.en";
const WHISPER_HF_BASE =
  "https://huggingface.co/onnx-community/whisper-base.en/resolve/main";

interface WhisperManifestEntry {
  relPath: string;
  approxBytes: number;
  minBytes: number;
}

const WHISPER_FILES: WhisperManifestEntry[] = [
  { relPath: "config.json", approxBytes: 2197, minBytes: 200 },
  { relPath: "generation_config.json", approxBytes: 1556, minBytes: 100 },
  { relPath: "preprocessor_config.json", approxBytes: 339, minBytes: 50 },
  { relPath: "tokenizer.json", approxBytes: 2405679, minBytes: 500000 },
  { relPath: "tokenizer_config.json", approxBytes: 282662, minBytes: 10000 },
  { relPath: "vocab.json", approxBytes: 999186, minBytes: 100000 },
  { relPath: "added_tokens.json", approxBytes: 34604, minBytes: 1000 },
  { relPath: "normalizer.json", approxBytes: 52666, minBytes: 1000 },
  { relPath: "special_tokens_map.json", approxBytes: 2173, minBytes: 100 },
  {
    relPath: "onnx/encoder_model_quantized.onnx",
    approxBytes: 23201320,
    minBytes: 5 * 1024 * 1024,
  },
  {
    relPath: "onnx/decoder_model_merged_quantized.onnx",
    approxBytes: 53692803,
    minBytes: 10 * 1024 * 1024,
  },
];

const WHISPER_TOTAL_APPROX_BYTES = WHISPER_FILES.reduce(
  (sum, entry) => sum + entry.approxBytes,
  0,
);

const ALLOWED_ORT_FILES = new Set([
  "ort-wasm-simd-threaded.mjs",
  "ort-wasm-simd-threaded.wasm",
]);

const MAX_REDIRECTS = 8;
const PREFERRED_MODEL_PORT = 47831;

export type VoiceModelTarget = "silero" | "whisper" | "vosk";

export interface VoiceModelProgress {
  target?: VoiceModelTarget;
  stage: "downloading" | "preparing" | "ready";
  percent: number;
  downloadedMb: number;
  totalMb: number;
}

export interface VoiceModelStatus {
  ready: boolean;
  modelName: string;
  sizeMb: number;
}

export interface AllVoiceModelsStatus {
  silero: { ready: boolean; modelName: string; sizeMb: number };
  whisper: { ready: boolean; modelName: string; sizeMb: number };
  vosk: { ready: boolean; modelName: string; sizeMb: number };
}

let modelServer: http.Server | null = null;
let modelServerPort: number | null = null;
let serverStartPromise: Promise<string> | null = null;
let prepareVoskPromise: Promise<string> | null = null;
let prepareSileroPromise: Promise<string> | null = null;
let prepareWhisperPromise: Promise<string> | null = null;

function getModelsDir(): string {
  return path.join(app.getPath("userData"), "voice-models");
}

function getArchivePath(): string {
  return path.join(getModelsDir(), VOSK_MODEL_ARCHIVE);
}

function getSileroPath(): string {
  return path.join(getModelsDir(), SILERO_MODEL_FILE);
}

function getWhisperRootDir(): string {
  return path.join(getModelsDir(), "whisper");
}

function getWhisperModelDir(): string {
  return path.join(getWhisperRootDir(), "onnx-community", "whisper-base.en");
}

function resolveOrtWasmDir(): string | null {
  const candidates = [
    path.join(process.resourcesPath || "", "ort-wasm"),
    path.join(app.getAppPath(), "node_modules", "onnxruntime-web", "dist"),
    path.resolve(__dirname, "..", "node_modules", "onnxruntime-web", "dist"),
    path.resolve(process.cwd(), "node_modules", "onnxruntime-web", "dist"),
  ];
  for (const dir of candidates) {
    try {
      if (
        dir &&
        fs.existsSync(path.join(dir, "ort-wasm-simd-threaded.wasm")) &&
        fs.existsSync(path.join(dir, "ort-wasm-simd-threaded.mjs"))
      ) {
        return dir;
      }
    } catch {
      // keep searching
    }
  }
  return null;
}

function toMb(bytes: number): number {
  return Math.round((bytes / (1024 * 1024)) * 10) / 10;
}

function safeUnlink(filePath: string): void {
  try {
    if (fs.existsSync(filePath)) {
      fs.unlinkSync(filePath);
    }
  } catch {
    // ignore
  }
}

function safeRmDir(dirPath: string): void {
  try {
    if (fs.existsSync(dirPath)) {
      fs.rmSync(dirPath, { recursive: true, force: true });
    }
  } catch {
    // ignore
  }
}

export function getModelStatus(): VoiceModelStatus {
  const archivePath = getArchivePath();
  try {
    if (fs.existsSync(archivePath)) {
      const stat = fs.statSync(archivePath);
      if (stat.isFile() && stat.size >= MIN_VALID_VOSK_BYTES) {
        return {
          ready: true,
          modelName: VOSK_MODEL_ID,
          sizeMb: toMb(stat.size),
        };
      }
    }
  } catch {
    // ignore
  }
  return {
    ready: false,
    modelName: VOSK_MODEL_ID,
    sizeMb: 0,
  };
}

export function getSileroStatus(): VoiceModelStatus {
  const filePath = getSileroPath();
  try {
    if (fs.existsSync(filePath)) {
      const stat = fs.statSync(filePath);
      if (stat.isFile() && stat.size >= MIN_VALID_SILERO_BYTES) {
        return {
          ready: true,
          modelName: SILERO_MODEL_FILE,
          sizeMb: toMb(stat.size),
        };
      }
    }
  } catch {
    // ignore
  }
  return {
    ready: false,
    modelName: SILERO_MODEL_FILE,
    sizeMb: 0,
  };
}

export function getWhisperStatus(): VoiceModelStatus {
  const baseDir = getWhisperModelDir();
  try {
    let totalBytes = 0;
    for (const entry of WHISPER_FILES) {
      const full = path.join(baseDir, entry.relPath);
      if (!fs.existsSync(full)) {
        return { ready: false, modelName: WHISPER_MODEL_ID, sizeMb: 0 };
      }
      const stat = fs.statSync(full);
      if (!stat.isFile() || stat.size < entry.minBytes) {
        return { ready: false, modelName: WHISPER_MODEL_ID, sizeMb: 0 };
      }
      totalBytes += stat.size;
    }
    return {
      ready: true,
      modelName: WHISPER_MODEL_ID,
      sizeMb: toMb(totalBytes),
    };
  } catch {
    return {
      ready: false,
      modelName: WHISPER_MODEL_ID,
      sizeMb: 0,
    };
  }
}

export function getAllVoiceModelStatuses(): AllVoiceModelsStatus {
  return {
    silero: getSileroStatus(),
    whisper: getWhisperStatus(),
    vosk: getModelStatus(),
  };
}

function downloadFileWithRedirects(
  urlStr: string,
  destPath: string,
  onBytes: (downloadedBytes: number, totalBytes: number) => void,
  redirectCount = 0,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (redirectCount > MAX_REDIRECTS) {
      reject(new Error("Too many redirects while downloading model."));
      return;
    }

    const client = urlStr.startsWith("https:") ? https : http;
    const req = client.get(
      urlStr,
      {
        headers: {
          "User-Agent": "Lapwork-Desktop-Voice/3.4.1",
        },
      },
      (res) => {
        const status = res.statusCode ?? 0;

        if (
          status >= 300 &&
          status < 400 &&
          typeof res.headers.location === "string"
        ) {
          res.resume();
          const nextUrl = new URL(res.headers.location, urlStr).toString();
          downloadFileWithRedirects(
            nextUrl,
            destPath,
            onBytes,
            redirectCount + 1,
          )
            .then(resolve)
            .catch(reject);
          return;
        }

        if (status !== 200) {
          res.resume();
          reject(new Error(`Download failed with HTTP ${status} (${urlStr})`));
          return;
        }

        const totalBytes = Number(res.headers["content-length"] ?? 0) || 0;
        let downloadedBytes = 0;

        fs.mkdirSync(path.dirname(destPath), { recursive: true });
        const out = fs.createWriteStream(destPath);
        let settled = false;

        const fail = (err: Error) => {
          if (settled) return;
          settled = true;
          try {
            out.close();
          } catch {}
          safeUnlink(destPath);
          reject(err);
        };

        res.on("data", (chunk: Buffer) => {
          downloadedBytes += chunk.length;
          onBytes(downloadedBytes, totalBytes);
        });

        res.on("error", (err) => fail(err));
        out.on("error", (err) => fail(err));

        out.on("finish", () => {
          out.close((closeErr) => {
            if (closeErr) {
              fail(closeErr);
              return;
            }
            if (!settled) {
              settled = true;
              resolve();
            }
          });
        });

        res.pipe(out);
      },
    );

    req.setTimeout(90_000, () => {
      req.destroy(new Error("Download timed out."));
    });

    req.on("error", (err) => {
      safeUnlink(destPath);
      reject(err);
    });
  });
}

async function repackZipToTarGz(
  zipPath: string,
  tarGzPath: string,
  extractDir: string,
): Promise<void> {
  safeRmDir(extractDir);
  fs.mkdirSync(extractDir, { recursive: true });

  await execFileAsync(
    "tar.exe",
    ["-xf", zipPath, "-C", extractDir],
    { timeout: 120_000, windowsHide: true },
  );

  const entries = fs.readdirSync(extractDir);
  if (entries.length === 0) {
    throw new Error("Extracted model zip directory was empty.");
  }

  const folderName = entries.includes(VOSK_MODEL_ID) ? VOSK_MODEL_ID : entries[0];
  const extractedModelDir = path.join(extractDir, folderName);
  if (
    !fs.existsSync(extractedModelDir) ||
    !fs.statSync(extractedModelDir).isDirectory()
  ) {
    throw new Error("Model directory missing after extraction.");
  }

  const tmpTar = `${tarGzPath}.tmp`;
  safeUnlink(tmpTar);

  await execFileAsync(
    "tar.exe",
    ["-czf", tmpTar, "-C", extractDir, folderName],
    { timeout: 120_000, windowsHide: true },
  );

  const stat = fs.statSync(tmpTar);
  if (stat.size < MIN_VALID_VOSK_BYTES) {
    safeUnlink(tmpTar);
    throw new Error("Repacked Vosk model archive is unexpectedly small.");
  }

  safeUnlink(tarGzPath);
  fs.renameSync(tmpTar, tarGzPath);
}

export async function ensureModelReady(
  onProgress?: (progress: VoiceModelProgress) => void,
): Promise<string> {
  const existing = getModelStatus();
  const archivePath = getArchivePath();
  if (existing.ready) {
    onProgress?.({
      target: "vosk",
      stage: "ready",
      percent: 100,
      downloadedMb: existing.sizeMb,
      totalMb: existing.sizeMb,
    });
    return archivePath;
  }

  if (prepareVoskPromise) {
    return prepareVoskPromise;
  }

  prepareVoskPromise = (async () => {
    const modelsDir = getModelsDir();
    fs.mkdirSync(modelsDir, { recursive: true });

    const tmpZip = path.join(modelsDir, `${VOSK_MODEL_ID}.zip.tmp`);
    const extractDir = path.join(modelsDir, `${VOSK_MODEL_ID}.extract`);
    safeUnlink(tmpZip);
    safeRmDir(extractDir);

    let lastEmitAt = 0;
    try {
      await downloadFileWithRedirects(
        VOSK_MODEL_URL,
        tmpZip,
        (downloaded, total) => {
          const now = Date.now();
          if (now - lastEmitAt < 180 && downloaded < total) return;
          lastEmitAt = now;
          const totalBytes = total > 0 ? total : 36 * 1024 * 1024;
          const percent = Math.min(
            90,
            Math.max(1, Math.round((downloaded / totalBytes) * 90)),
          );
          onProgress?.({
            target: "vosk",
            stage: "downloading",
            percent,
            downloadedMb: toMb(downloaded),
            totalMb: toMb(totalBytes),
          });
        },
      );

      onProgress?.({
        target: "vosk",
        stage: "preparing",
        percent: 94,
        downloadedMb: toMb(fs.statSync(tmpZip).size),
        totalMb: toMb(fs.statSync(tmpZip).size),
      });

      await repackZipToTarGz(tmpZip, archivePath, extractDir);

      const finalStatus = getModelStatus();
      if (!finalStatus.ready) {
        throw new Error("Prepared Vosk model failed verification.");
      }

      onProgress?.({
        target: "vosk",
        stage: "ready",
        percent: 100,
        downloadedMb: finalStatus.sizeMb,
        totalMb: finalStatus.sizeMb,
      });

      return archivePath;
    } finally {
      safeUnlink(tmpZip);
      safeRmDir(extractDir);
    }
  })().finally(() => {
    prepareVoskPromise = null;
  });

  return prepareVoskPromise;
}

export async function ensureSileroModelReady(
  onProgress?: (progress: VoiceModelProgress) => void,
): Promise<string> {
  const existing = getSileroStatus();
  const destPath = getSileroPath();
  if (existing.ready) {
    onProgress?.({
      target: "silero",
      stage: "ready",
      percent: 100,
      downloadedMb: existing.sizeMb,
      totalMb: existing.sizeMb,
    });
    return destPath;
  }

  if (prepareSileroPromise) {
    return prepareSileroPromise;
  }

  prepareSileroPromise = (async () => {
    const modelsDir = getModelsDir();
    fs.mkdirSync(modelsDir, { recursive: true });
    const tmpPath = `${destPath}.tmp`;
    safeUnlink(tmpPath);

    const urls = [SILERO_PRIMARY_URL, SILERO_FALLBACK_URL];
    let lastError: unknown = null;

    for (const url of urls) {
      let lastEmitAt = 0;
      try {
        await downloadFileWithRedirects(url, tmpPath, (downloaded, total) => {
          const now = Date.now();
          if (now - lastEmitAt < 120 && downloaded < total) return;
          lastEmitAt = now;
          const totalBytes = total > 0 ? total : 2_327_524;
          const percent = Math.min(
            99,
            Math.max(1, Math.round((downloaded / totalBytes) * 100)),
          );
          onProgress?.({
            target: "silero",
            stage: "downloading",
            percent,
            downloadedMb: toMb(downloaded),
            totalMb: toMb(totalBytes),
          });
        });

        const stat = fs.statSync(tmpPath);
        if (!stat.isFile() || stat.size < MIN_VALID_SILERO_BYTES) {
          throw new Error("Downloaded Silero VAD file is invalid or truncated.");
        }

        safeUnlink(destPath);
        fs.renameSync(tmpPath, destPath);

        const finalStatus = getSileroStatus();
        onProgress?.({
          target: "silero",
          stage: "ready",
          percent: 100,
          downloadedMb: finalStatus.sizeMb,
          totalMb: finalStatus.sizeMb,
        });
        return destPath;
      } catch (err) {
        lastError = err;
        safeUnlink(tmpPath);
      }
    }

    throw lastError instanceof Error
      ? lastError
      : new Error("Failed to download Silero VAD model.");
  })().finally(() => {
    prepareSileroPromise = null;
  });

  return prepareSileroPromise;
}

export async function ensureWhisperModelReady(
  onProgress?: (progress: VoiceModelProgress) => void,
): Promise<string> {
  const existing = getWhisperStatus();
  const baseDir = getWhisperModelDir();
  if (existing.ready) {
    onProgress?.({
      target: "whisper",
      stage: "ready",
      percent: 100,
      downloadedMb: existing.sizeMb,
      totalMb: existing.sizeMb,
    });
    return baseDir;
  }

  if (prepareWhisperPromise) {
    return prepareWhisperPromise;
  }

  prepareWhisperPromise = (async () => {
    fs.mkdirSync(baseDir, { recursive: true });
    let completedBytes = 0;

    // Count already-cached valid files so resumed downloads are accurate.
    for (const entry of WHISPER_FILES) {
      const target = path.join(baseDir, entry.relPath);
      try {
        if (fs.existsSync(target)) {
          const st = fs.statSync(target);
          if (st.isFile() && st.size >= entry.minBytes) {
            completedBytes += st.size;
          }
        }
      } catch {
        // ignore
      }
    }

    let lastEmitAt = 0;
    for (const entry of WHISPER_FILES) {
      const target = path.join(baseDir, entry.relPath);
      let alreadyOk = false;
      try {
        if (fs.existsSync(target)) {
          const st = fs.statSync(target);
          alreadyOk = st.isFile() && st.size >= entry.minBytes;
        }
      } catch {
        alreadyOk = false;
      }
      if (alreadyOk) continue;

      const tmpPath = `${target}.tmp`;
      safeUnlink(tmpPath);
      const url = `${WHISPER_HF_BASE}/${entry.relPath}`;

      await downloadFileWithRedirects(url, tmpPath, (downloaded, total) => {
        const now = Date.now();
        if (now - lastEmitAt < 180 && downloaded < total) return;
        lastEmitAt = now;
        const aggregateDownloaded = Math.min(
          WHISPER_TOTAL_APPROX_BYTES,
          completedBytes + downloaded,
        );
        const percent = Math.min(
          99,
          Math.max(
            1,
            Math.round((aggregateDownloaded / WHISPER_TOTAL_APPROX_BYTES) * 100),
          ),
        );
        onProgress?.({
          target: "whisper",
          stage: "downloading",
          percent,
          downloadedMb: toMb(aggregateDownloaded),
          totalMb: toMb(WHISPER_TOTAL_APPROX_BYTES),
        });
      });

      const stat = fs.statSync(tmpPath);
      if (!stat.isFile() || stat.size < entry.minBytes) {
        safeUnlink(tmpPath);
        throw new Error(`Whisper model file failed validation: ${entry.relPath}`);
      }

      fs.mkdirSync(path.dirname(target), { recursive: true });
      safeUnlink(target);
      fs.renameSync(tmpPath, target);
      completedBytes += stat.size;
    }

    const finalStatus = getWhisperStatus();
    if (!finalStatus.ready) {
      throw new Error("Offline Whisper backup verification failed.");
    }

    onProgress?.({
      target: "whisper",
      stage: "ready",
      percent: 100,
      downloadedMb: finalStatus.sizeMb,
      totalMb: finalStatus.sizeMb,
    });

    return baseDir;
  })().finally(() => {
    prepareWhisperPromise = null;
  });

  return prepareWhisperPromise;
}

function serveFile(
  res: http.ServerResponse,
  filePath: string,
  contentType: string,
): void {
  try {
    const stat = fs.statSync(filePath);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": stat.size,
      "Cache-Control": "no-store",
    });
    fs.createReadStream(filePath).pipe(res);
  } catch {
    if (!res.headersSent) {
      res.writeHead(500);
      res.end("Failed to read model asset");
    }
  }
}

export async function startLocalModelServer(): Promise<string> {
  if (modelServer && modelServerPort) {
    return `http://127.0.0.1:${modelServerPort}/${VOSK_MODEL_ARCHIVE}`;
  }

  if (serverStartPromise) {
    return serverStartPromise;
  }

  serverStartPromise = (async () => {
    const srv = http.createServer((req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      res.setHeader("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
      res.setHeader("Access-Control-Allow-Headers", "*");

      if (req.method === "OPTIONS") {
        res.writeHead(204);
        res.end();
        return;
      }

      if (req.method !== "GET" && req.method !== "HEAD") {
        res.writeHead(405);
        res.end("Method Not Allowed");
        return;
      }

      const rawPath = (req.url || "/").split("?")[0];
      let decodedPath = "/";
      try {
        decodedPath = decodeURIComponent(rawPath);
      } catch {
        res.writeHead(400);
        res.end("Invalid URL");
        return;
      }

      if (decodedPath.includes("..") || decodedPath.includes("\\")) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }

      if (decodedPath === `/${VOSK_MODEL_ARCHIVE}`) {
        const archivePath = getArchivePath();
        if (!fs.existsSync(archivePath)) {
          res.writeHead(404);
          res.end("Vosk model not downloaded");
          return;
        }
        serveFile(res, archivePath, "application/gzip");
        return;
      }

      if (decodedPath === `/models/${SILERO_MODEL_FILE}`) {
        const sileroPath = getSileroPath();
        if (!fs.existsSync(sileroPath)) {
          res.writeHead(404);
          res.end("Silero VAD model not downloaded");
          return;
        }
        serveFile(res, sileroPath, "application/octet-stream");
        return;
      }

      if (decodedPath.startsWith("/ort-wasm/")) {
        const fileName = decodedPath.slice("/ort-wasm/".length);
        if (!ALLOWED_ORT_FILES.has(fileName)) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        const ortDir = resolveOrtWasmDir();
        if (!ortDir) {
          res.writeHead(404);
          res.end("ORT WASM runtime missing");
          return;
        }
        const filePath = path.join(ortDir, fileName);
        if (!fs.existsSync(filePath)) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        const mime = fileName.endsWith(".wasm")
          ? "application/wasm"
          : "application/javascript; charset=utf-8";
        serveFile(res, filePath, mime);
        return;
      }

      const hfPrefix = "/hf-models/";
      if (decodedPath.startsWith(hfPrefix)) {
        const subPath = decodedPath.slice(hfPrefix.length);
        const expectedPrefix = "onnx-community/whisper-base.en/";
        if (!subPath.startsWith(expectedPrefix)) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        const rel = subPath.slice(expectedPrefix.length);
        const allowed = WHISPER_FILES.some((entry) => entry.relPath === rel);
        if (!allowed) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        const baseDir = getWhisperModelDir();
        const resolved = path.resolve(baseDir, rel);
        if (!resolved.startsWith(path.resolve(baseDir) + path.sep)) {
          res.writeHead(403);
          res.end("Forbidden");
          return;
        }
        if (!fs.existsSync(resolved)) {
          res.writeHead(404);
          res.end("Whisper file missing");
          return;
        }
        const mime = rel.endsWith(".json")
          ? "application/json; charset=utf-8"
          : "application/octet-stream";
        serveFile(res, resolved, mime);
        return;
      }

      res.writeHead(404);
      res.end("Not Found");
    });

    const listenOnPort = (port: number) =>
      new Promise<number>((resolve, reject) => {
        const onErr = (err: Error) => {
          srv.removeListener("listening", onListen);
          reject(err);
        };
        const onListen = () => {
          srv.removeListener("error", onErr);
          const addr = srv.address();
          if (!addr || typeof addr === "string") {
            reject(new Error("Invalid loopback server address."));
            return;
          }
          resolve(addr.port);
        };
        srv.once("error", onErr);
        srv.once("listening", onListen);
        srv.listen(port, "127.0.0.1");
      });

    try {
      const boundPort = await listenOnPort(PREFERRED_MODEL_PORT).catch(() =>
        listenOnPort(0),
      );
      modelServer = srv;
      modelServerPort = boundPort;
      return `http://127.0.0.1:${boundPort}/${VOSK_MODEL_ARCHIVE}`;
    } catch (err) {
      try {
        srv.close();
      } catch {}
      throw err;
    }
  })().finally(() => {
    serverStartPromise = null;
  });

  return serverStartPromise;
}

export async function getHybridRuntimeUrls(options?: {
  downloadSileroIfMissing?: boolean;
  onProgress?: (progress: VoiceModelProgress) => void;
}): Promise<{
  baseUrl: string;
  sileroUrl: string | null;
  ortBaseUrl: string | null;
  hfModelRootUrl: string | null;
  voskUrl: string | null;
  statuses: AllVoiceModelsStatus;
}> {
  if (options?.downloadSileroIfMissing && !getSileroStatus().ready) {
    await ensureSileroModelReady(options.onProgress);
  }
  await startLocalModelServer();
  const port = modelServerPort;
  if (!port) {
    throw new Error("Local voice loopback server failed to bind.");
  }
  const baseUrl = `http://127.0.0.1:${port}`;
  const statuses = getAllVoiceModelStatuses();
  const hasOrt = Boolean(resolveOrtWasmDir());

  return {
    baseUrl,
    sileroUrl: statuses.silero.ready
      ? `${baseUrl}/models/${SILERO_MODEL_FILE}`
      : null,
    ortBaseUrl: hasOrt ? `${baseUrl}/ort-wasm/` : null,
    hfModelRootUrl: statuses.whisper.ready ? `${baseUrl}/hf-models/` : null,
    voskUrl: statuses.vosk.ready ? `${baseUrl}/${VOSK_MODEL_ARCHIVE}` : null,
    statuses,
  };
}

export function stopLocalModelServer(): void {
  if (modelServer) {
    try {
      modelServer.close();
    } catch {
      // ignore
    }
    modelServer = null;
    modelServerPort = null;
  }
}

export function deleteModel(): { success: boolean; error?: string } {
  try {
    safeUnlink(getArchivePath());
    safeUnlink(path.join(getModelsDir(), `${VOSK_MODEL_ID}.zip.tmp`));
    safeRmDir(path.join(getModelsDir(), `${VOSK_MODEL_ID}.extract`));
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export function deleteSileroModel(): { success: boolean; error?: string } {
  try {
    safeUnlink(getSileroPath());
    safeUnlink(`${getSileroPath()}.tmp`);
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}

export function deleteWhisperModel(): { success: boolean; error?: string } {
  try {
    safeRmDir(getWhisperRootDir());
    return { success: true };
  } catch (err: any) {
    return { success: false, error: err?.message || String(err) };
  }
}
