import { app } from "electron";
import fs from "fs";
import http from "http";
import https from "https";
import path from "path";

export const PRESENCE_MODEL_FILE_NAME = "pose_landmarker_lite.task";
export const PRESENCE_MODEL_URL =
  "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";

const MIN_VALID_MODEL_BYTES = 1 * 1024 * 1024; // ~5.5 MB expected; reject tiny error responses
const EXPECTED_SIZE_MB = 5.5;
const PREFERRED_PRESENCE_PORT = 47832;

const ALLOWED_WASM_FILES = new Map<string, string>([
  ["vision_wasm_internal.js", "application/javascript; charset=utf-8"],
  ["vision_wasm_internal.wasm", "application/wasm"],
  ["vision_wasm_module_internal.js", "application/javascript; charset=utf-8"],
  ["vision_wasm_module_internal.wasm", "application/wasm"],
]);

export interface PresenceModelProgress {
  stage: "downloading" | "ready";
  percent: number;
  downloadedMb: number;
  totalMb: number;
}

export interface PresenceModelStatus {
  ready: boolean;
  sizeMb: number;
}

let inFlightPrepare: Promise<string> | null = null;
let presenceHttpServer: http.Server | null = null;
let presenceHttpPort: number | null = null;

export function getPresenceModelsDir(): string {
  return path.join(app.getPath("userData"), "presence-models");
}

export function getPresenceModelPath(): string {
  return path.join(getPresenceModelsDir(), PRESENCE_MODEL_FILE_NAME);
}

export function getPresenceModelStatus(): PresenceModelStatus {
  const modelPath = getPresenceModelPath();
  try {
    const stat = fs.statSync(modelPath);
    if (stat.isFile() && stat.size >= MIN_VALID_MODEL_BYTES) {
      return {
        ready: true,
        sizeMb: Math.round((stat.size / (1024 * 1024)) * 10) / 10,
      };
    }
  } catch {
    // Model not downloaded yet
  }
  return {
    ready: false,
    sizeMb: 0,
  };
}

function resolveMediaPipeWasmDir(): string | null {
  const candidates = app.isPackaged
    ? [
        path.join(process.resourcesPath, "mediapipe-wasm"),
        path.join(path.dirname(app.getPath("exe")), "resources", "mediapipe-wasm"),
      ]
    : [
        path.join(
          app.getAppPath(),
          "node_modules",
          "@mediapipe",
          "tasks-vision",
          "wasm",
        ),
        path.join(
          __dirname,
          "..",
          "node_modules",
          "@mediapipe",
          "tasks-vision",
          "wasm",
        ),
      ];

  for (const dir of candidates) {
    try {
      if (
        fs.existsSync(dir) &&
        fs.existsSync(path.join(dir, "vision_wasm_internal.wasm"))
      ) {
        return dir;
      }
    } catch {
      // Try next candidate
    }
  }
  return null;
}

function downloadFileWithRedirects(
  urlStr: string,
  destPath: string,
  onProgress: (downloadedBytes: number, totalBytes: number) => void,
  maxHops = 6,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const visit = (currentUrl: string, hopsRemaining: number) => {
      let parsed: URL;
      try {
        parsed = new URL(currentUrl);
      } catch (err) {
        reject(err);
        return;
      }

      const transport = parsed.protocol === "http:" ? http : https;
      const req = transport.get(
        parsed,
        {
          headers: {
            "User-Agent": "Lapwork-Desktop-PresenceModelDownloader",
          },
          timeout: 30_000,
        },
        (res) => {
          const code = res.statusCode ?? 0;
          if (
            (code === 301 ||
              code === 302 ||
              code === 303 ||
              code === 307 ||
              code === 308) &&
            res.headers.location
          ) {
            res.resume();
            if (hopsRemaining <= 0) {
              reject(
                new Error("Too many redirects while downloading pose model"),
              );
              return;
            }
            const nextUrl = new URL(res.headers.location, parsed).toString();
            visit(nextUrl, hopsRemaining - 1);
            return;
          }

          if (code < 200 || code >= 300) {
            res.resume();
            reject(new Error(`HTTP ${code} downloading offline pose model`));
            return;
          }

          const totalBytes = Number(res.headers["content-length"] || 0);
          let downloadedBytes = 0;
          let lastEmitMs = 0;

          const out = fs.createWriteStream(destPath);
          let settled = false;

          const fail = (err: Error) => {
            if (settled) return;
            settled = true;
            try {
              out.close();
            } catch {}
            reject(err);
          };

          res.on("data", (chunk: Buffer) => {
            downloadedBytes += chunk.length;
            const now = Date.now();
            if (now - lastEmitMs >= 100) {
              lastEmitMs = now;
              onProgress(downloadedBytes, totalBytes);
            }
          });

          res.on("error", fail);
          out.on("error", fail);

          out.on("finish", () => {
            if (settled) return;
            settled = true;
            onProgress(downloadedBytes, totalBytes || downloadedBytes);
            resolve();
          });

          res.pipe(out);
        },
      );

      req.on("timeout", () => {
        req.destroy(new Error("Timed out downloading offline pose model"));
      });
      req.on("error", reject);
    };

    visit(urlStr, maxHops);
  });
}

export async function ensurePresenceModelReady(
  onProgress?: (progress: PresenceModelProgress) => void,
): Promise<string> {
  const existing = getPresenceModelStatus();
  if (existing.ready) {
    onProgress?.({
      stage: "ready",
      percent: 100,
      downloadedMb: existing.sizeMb,
      totalMb: existing.sizeMb,
    });
    return getPresenceModelPath();
  }

  if (inFlightPrepare) {
    return inFlightPrepare;
  }

  inFlightPrepare = (async () => {
    const modelsDir = getPresenceModelsDir();
    fs.mkdirSync(modelsDir, { recursive: true });

    const targetPath = getPresenceModelPath();
    const tmpPath = path.join(
      modelsDir,
      `${PRESENCE_MODEL_FILE_NAME}.tmp-${Date.now()}`,
    );

    try {
      onProgress?.({
        stage: "downloading",
        percent: 0,
        downloadedMb: 0,
        totalMb: EXPECTED_SIZE_MB,
      });

      await downloadFileWithRedirects(
        PRESENCE_MODEL_URL,
        tmpPath,
        (downloadedBytes, totalBytes) => {
          const downloadedMb =
            Math.round((downloadedBytes / (1024 * 1024)) * 10) / 10;
          const totalMb =
            totalBytes > 0
              ? Math.round((totalBytes / (1024 * 1024)) * 10) / 10
              : Math.max(EXPECTED_SIZE_MB, Math.ceil(downloadedMb * 10) / 10);
          const pct =
            totalBytes > 0
              ? Math.round((downloadedBytes / totalBytes) * 99)
              : Math.min(95, Math.round((downloadedMb / EXPECTED_SIZE_MB) * 95));
          onProgress?.({
            stage: "downloading",
            percent: Math.max(1, Math.min(99, pct)),
            downloadedMb,
            totalMb,
          });
        },
      );

      const stat = fs.statSync(tmpPath);
      if (!stat.isFile() || stat.size < MIN_VALID_MODEL_BYTES) {
        throw new Error(
          `Downloaded pose model is invalid or incomplete (${stat.size} bytes)`,
        );
      }

      if (fs.existsSync(targetPath)) {
        fs.unlinkSync(targetPath);
      }
      fs.renameSync(tmpPath, targetPath);

      const finalMb = Math.round((stat.size / (1024 * 1024)) * 10) / 10;
      onProgress?.({
        stage: "ready",
        percent: 100,
        downloadedMb: finalMb,
        totalMb: finalMb,
      });

      return targetPath;
    } finally {
      try {
        if (fs.existsSync(tmpPath)) {
          fs.unlinkSync(tmpPath);
        }
      } catch {}
    }
  })();

  try {
    return await inFlightPrepare;
  } finally {
    inFlightPrepare = null;
  }
}

export async function startLocalPresenceServer(): Promise<{
  modelUrl: string;
  wasmRootUrl: string;
}> {
  const status = getPresenceModelStatus();
  if (!status.ready) {
    throw new Error("Offline pose detection model is not downloaded yet.");
  }

  const wasmDir = resolveMediaPipeWasmDir();
  if (!wasmDir) {
    throw new Error(
      "Offline MediaPipe WASM runtime files are missing from app resources.",
    );
  }

  if (presenceHttpServer && presenceHttpServer.listening && presenceHttpPort) {
    return {
      modelUrl: `http://127.0.0.1:${presenceHttpPort}/${PRESENCE_MODEL_FILE_NAME}`,
      wasmRootUrl: `http://127.0.0.1:${presenceHttpPort}/wasm`,
    };
  }

  const modelPath = getPresenceModelPath();

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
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

      let filePath: string | null = null;
      let contentType = "application/octet-stream";

      if (rawPath === `/${PRESENCE_MODEL_FILE_NAME}`) {
        filePath = modelPath;
        contentType = "application/octet-stream";
      } else if (rawPath.startsWith("/wasm/")) {
        const requestedName = rawPath.slice("/wasm/".length);
        const allowedMime = ALLOWED_WASM_FILES.get(requestedName);
        if (allowedMime) {
          filePath = path.join(wasmDir, requestedName);
          contentType = allowedMime;
        }
      }

      if (!filePath) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(filePath);
        if (!stat.isFile()) {
          throw new Error("Not a file");
        }
      } catch {
        res.writeHead(404);
        res.end("File Missing");
        return;
      }

      res.writeHead(200, {
        "Content-Type": contentType,
        "Content-Length": stat.size,
        "Cache-Control": "public, max-age=31536000",
      });

      if (req.method === "HEAD") {
        res.end();
        return;
      }

      const stream = fs.createReadStream(filePath);
      stream.on("error", () => {
        if (!res.headersSent) {
          res.writeHead(500);
        }
        res.end();
      });
      stream.pipe(res);
    });

    let fellBackToEphemeral = false;

    server.on("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" && !fellBackToEphemeral) {
        fellBackToEphemeral = true;
        server.listen(0, "127.0.0.1");
        return;
      }
      if (presenceHttpServer === server) {
        presenceHttpServer = null;
        presenceHttpPort = null;
      }
      reject(err);
    });

    server.on("listening", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(
          new Error("Failed to resolve loopback port for presence server"),
        );
        return;
      }
      presenceHttpServer = server;
      presenceHttpPort = addr.port;
      resolve({
        modelUrl: `http://127.0.0.1:${addr.port}/${PRESENCE_MODEL_FILE_NAME}`,
        wasmRootUrl: `http://127.0.0.1:${addr.port}/wasm`,
      });
    });

    server.listen(PREFERRED_PRESENCE_PORT, "127.0.0.1");
  });
}

export function stopLocalPresenceServer(): void {
  if (!presenceHttpServer) return;
  try {
    presenceHttpServer.close();
  } catch {}
  presenceHttpServer = null;
  presenceHttpPort = null;
}

export function deletePresenceModel(): { success: boolean; error?: string } {
  stopLocalPresenceServer();
  try {
    const modelPath = getPresenceModelPath();
    if (fs.existsSync(modelPath)) {
      fs.unlinkSync(modelPath);
    }
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || String(err),
    };
  }
}
