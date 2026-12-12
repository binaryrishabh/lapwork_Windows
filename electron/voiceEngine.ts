import { app } from "electron";
import { spawn, type ChildProcessWithoutNullStreams } from "child_process";
import fs from "fs";
import path from "path";

export type VoiceEngineStatus = "off" | "starting" | "listening" | "error";

export interface VoiceEngineEvent {
  type: "status" | "transcript" | "error";
  status?: VoiceEngineStatus;
  locale?: string;
  text?: string;
  confidence?: number;
  code?: string;
  message?: string;
}

export class VoiceEngineManager {
  private child: ChildProcessWithoutNullStreams | null = null;
  private status: VoiceEngineStatus = "off";
  private wakeWord: string = "timer";
  private extraTagsCsv: string = "";
  private locale: string | undefined;
  private lastError: string | undefined;
  private stdoutBuffer = "";
  private readonly onEvent: (event: VoiceEngineEvent) => void;

  constructor(onEvent: (event: VoiceEngineEvent) => void) {
    this.onEvent = onEvent;
  }

  private resolveScriptPath(): string | null {
    const candidates = app.isPackaged
      ? [
          path.join(process.resourcesPath, "windows-speech.ps1"),
          path.join(
            process.resourcesPath,
            "electron",
            "voice",
            "windows-speech.ps1",
          ),
          path.join(app.getAppPath(), "electron", "voice", "windows-speech.ps1"),
        ]
      : [
          path.join(app.getAppPath(), "electron", "voice", "windows-speech.ps1"),
          path.join(__dirname, "voice", "windows-speech.ps1"),
        ];

    for (const p of candidates) {
      try {
        if (fs.existsSync(p)) return p;
      } catch {
        // ignore
      }
    }
    return null;
  }

  getStatus() {
    return {
      status: this.status,
      wakeWord: this.wakeWord,
      locale: this.locale,
      error: this.lastError,
    };
  }

  private sanitizeExtraTagsCsv(extraTags?: string[]): string {
    if (!Array.isArray(extraTags) || extraTags.length === 0) return "";
    const seen = new Set<string>();
    const clean: string[] = [];
    for (const raw of extraTags) {
      if (typeof raw !== "string") continue;
      const normalized = raw
        .replace(/[^a-zA-Z0-9\s\-]/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      if (!normalized || normalized.length > 40) continue;
      const key = normalized.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      clean.push(normalized);
      if (clean.length >= 60) break;
    }
    return clean.join(",");
  }

  async start(options?: { wakeWord?: string; extraTags?: string[] }): Promise<{
    success: boolean;
    status: VoiceEngineStatus;
    error?: string;
  }> {
    if (process.platform !== "win32") {
      const msg = "Offline Windows Speech sidecar is only supported on Windows";
      this.status = "error";
      this.lastError = msg;
      this.onEvent({ type: "error", code: "UNSUPPORTED_OS", message: msg });
      return { success: false, status: "error", error: msg };
    }

    const nextWakeWord = (options?.wakeWord || "timer").trim() || "timer";
    const nextExtraTagsCsv = this.sanitizeExtraTagsCsv(options?.extraTags);

    if (
      this.child &&
      (this.status === "listening" || this.status === "starting") &&
      this.wakeWord === nextWakeWord &&
      this.extraTagsCsv === nextExtraTagsCsv
    ) {
      return { success: true, status: this.status };
    }

    await this.stop();

    const scriptPath = this.resolveScriptPath();
    if (!scriptPath) {
      const msg = "Speech sidecar script (windows-speech.ps1) not found";
      this.status = "error";
      this.lastError = msg;
      this.onEvent({ type: "error", code: "SCRIPT_MISSING", message: msg });
      return { success: false, status: "error", error: msg };
    }

    this.wakeWord = nextWakeWord;
    this.extraTagsCsv = nextExtraTagsCsv;
    this.locale = undefined;
    this.lastError = undefined;
    this.stdoutBuffer = "";
    this.status = "starting";
    this.onEvent({ type: "status", status: "starting" });

    try {
      const psExe = process.env.SystemRoot
        ? path.join(
            process.env.SystemRoot,
            "System32",
            "WindowsPowerShell",
            "v1.0",
            "powershell.exe",
          )
        : "powershell.exe";

      const psArgs = [
        "-NoProfile",
        "-NonInteractive",
        "-ExecutionPolicy",
        "Bypass",
        "-File",
        scriptPath,
        "-WakeWord",
        nextWakeWord,
        "-ParentPid",
        String(process.pid),
      ];
      if (nextExtraTagsCsv.length > 0) {
        psArgs.push("-ExtraTags", nextExtraTagsCsv);
      }

      const proc = spawn(
        fs.existsSync(psExe) ? psExe : "powershell.exe",
        psArgs,
        {
          windowsHide: true,
          stdio: ["pipe", "pipe", "pipe"],
        },
      );

      this.child = proc;

      proc.stdout.setEncoding("utf8");
      proc.stdout.on("data", (chunk: string) => {
        this.stdoutBuffer += chunk;
        const lines = this.stdoutBuffer.split(/\r?\n/);
        this.stdoutBuffer = lines.pop() ?? "";
        for (const rawLine of lines) {
          const line = rawLine.trim();
          if (!line) continue;
          this.handleSidecarLine(line);
        }
      });

      proc.stderr.setEncoding("utf8");
      proc.stderr.on("data", (chunk: string) => {
        const trimmed = chunk.trim();
        if (trimmed) {
          console.warn("[VOICE STDERR]", trimmed);
        }
      });

      proc.on("error", (err) => {
        this.child = null;
        this.status = "error";
        this.lastError = err.message || "Failed to launch PowerShell speech";
        this.onEvent({
          type: "error",
          code: "SPAWN_ERROR",
          message: this.lastError,
        });
      });

      proc.on("exit", () => {
        if (this.child === proc) {
          this.child = null;
          if (this.status !== "error" && this.status !== "off") {
            this.status = "off";
            this.onEvent({ type: "status", status: "off" });
          }
        }
      });

      return { success: true, status: this.status };
    } catch (err: any) {
      this.child = null;
      this.status = "error";
      this.lastError = err?.message || String(err);
      this.onEvent({
        type: "error",
        code: "START_FAILED",
        message: this.lastError,
      });
      return { success: false, status: "error", error: this.lastError };
    }
  }

  private handleSidecarLine(line: string) {
    try {
      const msg = JSON.parse(line) as {
        type?: string;
        locale?: string;
        text?: string;
        confidence?: number;
        code?: string;
        message?: string;
      };

      if (msg.type === "ready") {
        this.status = "listening";
        this.locale = msg.locale;
        this.lastError = undefined;
        this.onEvent({
          type: "status",
          status: "listening",
          locale: msg.locale,
        });
      } else if (msg.type === "transcript" && typeof msg.text === "string") {
        this.onEvent({
          type: "transcript",
          text: msg.text,
          confidence:
            typeof msg.confidence === "number" ? msg.confidence : undefined,
        });
      } else if (msg.type === "error") {
        this.status = "error";
        this.lastError = msg.message || "Speech engine error";
        this.onEvent({
          type: "error",
          code: msg.code,
          message: this.lastError,
        });
      }
    } catch {
      // Ignore non-JSON stdout noise
    }
  }

  async stop(): Promise<{ success: boolean }> {
    const proc = this.child;
    this.child = null;
    this.stdoutBuffer = "";

    if (proc) {
      try {
        if (proc.stdin.writable) {
          proc.stdin.write("quit\n");
          proc.stdin.end();
        }
      } catch {
        // ignore
      }

      setTimeout(() => {
        try {
          if (!proc.killed) {
            proc.kill();
          }
        } catch {
          // ignore
        }
      }, 250);
    }

    if (this.status !== "off") {
      this.status = "off";
      this.onEvent({ type: "status", status: "off" });
    }
    return { success: true };
  }

  /**
   * Synchronously terminates the speech sidecar during app quit so no orphan
   * timeout or child handle blocks process teardown or Squirrel/NSIS installs.
   */
  forceStopSync(): void {
    const proc = this.child;
    this.child = null;
    this.stdoutBuffer = "";
    this.status = "off";

    if (!proc) return;
    try {
      if (proc.stdin.writable) {
        proc.stdin.end("quit\n");
      }
    } catch {
      // ignore
    }
    try {
      if (!proc.killed) {
        proc.kill();
      }
    } catch {
      // ignore
    }
  }
}
