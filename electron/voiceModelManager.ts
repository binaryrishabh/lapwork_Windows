import { app } from "electron";
import { execFile } from "child_process";
import fs from "fs";
import http from "http";
import https from "https";
import path from "path";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export const VOSK_MODEL_NAME = "vosk-model-small-en-in-0.4";
export const VOSK_MODEL_ARCHIVE_NAME = `${VOSK_MODEL_NAME}.tar.gz`;
export const VOSK_MODEL_ZIP_URL =
  "https://alphacephei.com/vosk/models/vosk-model-small-en-in-0.4.zip";

const MIN_VALID_MODEL_BYTES = 10 * 1024 * 1024; // 10 MB sanity floor
const PREFERRED_MODEL_PORT = 47831;

export interface VoiceModelProgress {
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

let inFlightPrepare: Promise<string> | null = null;
let modelHttpServer: http.Server | null = null;
let modelHttpPort: number | null = null;

export function getModelsDir(): string {
  return path.join(app.getPath("userData"), "voice-models");
}

export function getModelArchivePath(): string {
  return path.join(getModelsDir(), VOSK_MODEL_ARCHIVE_NAME);
}

export function getModelStatus(): VoiceModelStatus {
  const archivePath = getModelArchivePath();
  try {
    const stat = fs.statSync(archivePath);
    if (stat.isFile() && stat.size >= MIN_VALID_MODEL_BYTES) {
      return {
        ready: true,
        modelName: VOSK_MODEL_NAME,
        sizeMb: Math.round((stat.size / (1024 * 1024)) * 10) / 10,
      };
    }
  } catch {
    // Model not downloaded yet
  }
  return {
    ready: false,
    modelName: VOSK_MODEL_NAME,
    sizeMb: 0,
  };
}

function resolveTarExecutable(): string {
  if (process.platform === "win32" && process.env.SystemRoot) {
    const sysTar = path.join(process.env.SystemRoot, "System32", "tar.exe");
    if (fs.existsSync(sysTar)) return sysTar;
  }
  return process.platform === "win32" ? "tar.exe" : "tar";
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
            "User-Agent": "Lapwork-Desktop-VoskModelDownloader",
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
              reject(new Error("Too many redirects while downloading voice model"));
              return;
            }
            const nextUrl = new URL(res.headers.location, parsed).toString();
            visit(nextUrl, hopsRemaining - 1);
            return;
          }

          if (code < 200 || code >= 300) {
            res.resume();
            reject(new Error(`HTTP ${code} downloading en-IN speech model`));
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
            if (now - lastEmitMs >= 120) {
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
        req.destroy(new Error("Timed out downloading en-IN speech model"));
      });
      req.on("error", reject);
    };

    visit(urlStr, maxHops);
  });
}

function findModelRootName(extractDir: string): string {
  const entries = fs.readdirSync(extractDir, { withFileTypes: true });
  const dirs = entries.filter((e) => e.isDirectory());

  // Official alphacephei archives unpack into a single folder (vosk-model-small-en-in-0.4)
  if (dirs.length === 1 && entries.length === 1) {
    return dirs[0].name;
  }

  // Fallback: wrap loose root files inside MODEL_NAME folder so Vosk's stripFirstComponent=true works cleanly
  const wrappedDir = path.join(extractDir, VOSK_MODEL_NAME);
  fs.mkdirSync(wrappedDir, { recursive: true });
  for (const entry of entries) {
    if (entry.name === VOSK_MODEL_NAME) continue;
    fs.renameSync(
      path.join(extractDir, entry.name),
      path.join(wrappedDir, entry.name),
    );
  }
  return VOSK_MODEL_NAME;
}

export async function ensureModelReady(
  onProgress?: (progress: VoiceModelProgress) => void,
): Promise<string> {
  const existing = getModelStatus();
  if (existing.ready) {
    onProgress?.({
      stage: "ready",
      percent: 100,
      downloadedMb: existing.sizeMb,
      totalMb: existing.sizeMb,
    });
    return getModelArchivePath();
  }

  if (inFlightPrepare) {
    return inFlightPrepare;
  }

  inFlightPrepare = (async () => {
    const modelsDir = getModelsDir();
    fs.mkdirSync(modelsDir, { recursive: true });

    const archivePath = getModelArchivePath();
    const tmpWorkDir = path.join(modelsDir, `.tmp-${Date.now()}`);
    const zipPath = path.join(tmpWorkDir, `${VOSK_MODEL_NAME}.zip`);
    const extractDir = path.join(tmpWorkDir, "extracted");
    const tmpTarGz = path.join(modelsDir, `${VOSK_MODEL_ARCHIVE_NAME}.tmp`);

    fs.mkdirSync(extractDir, { recursive: true });

    try {
      let lastKnownTotalMb = 36;
      onProgress?.({
        stage: "downloading",
        percent: 0,
        downloadedMb: 0,
        totalMb: lastKnownTotalMb,
      });

      await downloadFileWithRedirects(
        VOSK_MODEL_ZIP_URL,
        zipPath,
        (downloadedBytes, totalBytes) => {
          const downloadedMb =
            Math.round((downloadedBytes / (1024 * 1024)) * 10) / 10;
          const totalMb =
            totalBytes > 0
              ? Math.round((totalBytes / (1024 * 1024)) * 10) / 10
              : Math.max(36, Math.ceil(downloadedMb));
          lastKnownTotalMb = totalMb;
          const rawPct =
            totalBytes > 0
              ? Math.round((downloadedBytes / totalBytes) * 85)
              : Math.min(80, Math.round((downloadedMb / 36) * 80));
          onProgress?.({
            stage: "downloading",
            percent: Math.max(1, Math.min(85, rawPct)),
            downloadedMb,
            totalMb,
          });
        },
      );

      const zipStat = fs.statSync(zipPath);
      if (!zipStat.isFile() || zipStat.size < MIN_VALID_MODEL_BYTES) {
        throw new Error(
          `Downloaded model archive is incomplete (${zipStat.size} bytes)`,
        );
      }

      onProgress?.({
        stage: "preparing",
        percent: 90,
        downloadedMb: lastKnownTotalMb,
        totalMb: lastKnownTotalMb,
      });

      const tarExe = resolveTarExecutable();
      await execFileAsync(tarExe, ["-xf", zipPath, "-C", extractDir], {
        windowsHide: true,
        timeout: 120_000,
      });

      const topFolder = findModelRootName(extractDir);

      onProgress?.({
        stage: "preparing",
        percent: 95,
        downloadedMb: lastKnownTotalMb,
        totalMb: lastKnownTotalMb,
      });

      if (fs.existsSync(tmpTarGz)) {
        fs.unlinkSync(tmpTarGz);
      }

      await execFileAsync(
        tarExe,
        ["-czf", tmpTarGz, "-C", extractDir, topFolder],
        {
          windowsHide: true,
          timeout: 120_000,
        },
      );

      const tarStat = fs.statSync(tmpTarGz);
      if (!tarStat.isFile() || tarStat.size < MIN_VALID_MODEL_BYTES) {
        throw new Error(
          `Prepared tar.gz voice model is invalid (${tarStat.size} bytes)`,
        );
      }

      if (fs.existsSync(archivePath)) {
        fs.unlinkSync(archivePath);
      }
      fs.renameSync(tmpTarGz, archivePath);

      const finalMb =
        Math.round((tarStat.size / (1024 * 1024)) * 10) / 10;
      onProgress?.({
        stage: "ready",
        percent: 100,
        downloadedMb: finalMb,
        totalMb: finalMb,
      });

      return archivePath;
    } finally {
      try {
        fs.rmSync(tmpWorkDir, { recursive: true, force: true });
      } catch {}
      try {
        if (fs.existsSync(tmpTarGz)) {
          fs.unlinkSync(tmpTarGz);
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

export async function startLocalModelServer(): Promise<string> {
  const status = getModelStatus();
  if (!status.ready) {
    throw new Error("Offline en-IN speech model is not prepared yet.");
  }

  if (modelHttpServer && modelHttpServer.listening && modelHttpPort) {
    return `http://127.0.0.1:${modelHttpPort}/${VOSK_MODEL_ARCHIVE_NAME}`;
  }

  const archivePath = getModelArchivePath();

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

      const urlPath = (req.url || "/").split("?")[0];
      if (
        (req.method !== "GET" && req.method !== "HEAD") ||
        urlPath !== `/${VOSK_MODEL_ARCHIVE_NAME}`
      ) {
        res.writeHead(404);
        res.end("Not Found");
        return;
      }

      let stat: fs.Stats;
      try {
        stat = fs.statSync(archivePath);
      } catch {
        res.writeHead(404);
        res.end("Model Missing");
        return;
      }

      res.writeHead(200, {
        "Content-Type": "application/gzip",
        "Content-Length": stat.size,
        "Cache-Control": "public, max-age=31536000",
      });

      if (req.method === "HEAD") {
        res.end();
        return;
      }

      const stream = fs.createReadStream(archivePath);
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
      if (modelHttpServer === server) {
        modelHttpServer = null;
        modelHttpPort = null;
      }
      reject(err);
    });

    server.on("listening", () => {
      const addr = server.address();
      if (!addr || typeof addr === "string") {
        server.close();
        reject(new Error("Failed to resolve loopback port for model server"));
        return;
      }
      modelHttpServer = server;
      modelHttpPort = addr.port;
      resolve(`http://127.0.0.1:${addr.port}/${VOSK_MODEL_ARCHIVE_NAME}`);
    });

    server.listen(PREFERRED_MODEL_PORT, "127.0.0.1");
  });
}

export function stopLocalModelServer(): void {
  if (!modelHttpServer) return;
  try {
    modelHttpServer.close();
  } catch {}
  modelHttpServer = null;
  modelHttpPort = null;
}

export function deleteModel(): { success: boolean; error?: string } {
  stopLocalModelServer();
  try {
    const archivePath = getModelArchivePath();
    if (fs.existsSync(archivePath)) {
      fs.unlinkSync(archivePath);
    }
    return { success: true };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || String(err),
    };
  }
}
