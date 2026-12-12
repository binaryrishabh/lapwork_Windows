import type { PoseLandmarker } from '@mediapipe/tasks-vision';

export type PresenceStatus =
  | 'off'
  | 'starting'
  | 'watching'
  | 'paused_away'
  | 'camera_busy'
  | 'error';

export const PRESENCE_POLL_INTERVAL_MS = 3000;
export const DEFAULT_PRESENCE_GRACE_SECONDS = 45;
export const PRESENCE_MIN_VISIBILITY = 0.35;

// Nose (0), eyes (2, 5), ears (7, 8), shoulders (11, 12)
// Reliably detects seated user even when looking down writing notes or turned sideways
export const UPPER_BODY_LANDMARK_INDICES = [0, 2, 5, 7, 8, 11, 12] as const;

export interface PoseLandmarkPoint {
  x: number;
  y: number;
  z?: number;
  visibility?: number;
}

export function hasUpperBodyPresence(
  landmarks?: ReadonlyArray<ReadonlyArray<PoseLandmarkPoint>> | null,
  minVisibility: number = PRESENCE_MIN_VISIBILITY,
): boolean {
  if (!landmarks || landmarks.length === 0) {
    return false;
  }

  for (const pose of landmarks) {
    if (!Array.isArray(pose) || pose.length === 0) continue;
    for (const idx of UPPER_BODY_LANDMARK_INDICES) {
      const lm = pose[idx];
      if (!lm) continue;
      if (typeof lm.visibility !== 'number' || lm.visibility >= minVisibility) {
        return true;
      }
    }
  }

  return false;
}

export interface PresenceTrackerUpdate {
  present: boolean;
  absentMs: number;
  graceMs: number;
  shouldAutoPause: boolean;
}

export class PresenceTracker {
  private graceMs: number;
  private firstAbsentAtMs: number | null = null;
  private triggered = false;

  constructor(options?: { graceMs?: number }) {
    this.graceMs = this.clampGraceMs(
      options?.graceMs ?? DEFAULT_PRESENCE_GRACE_SECONDS * 1000,
    );
  }

  private clampGraceMs(ms: number): number {
    if (!Number.isFinite(ms)) return DEFAULT_PRESENCE_GRACE_SECONDS * 1000;
    return Math.min(600_000, Math.max(5_000, Math.round(ms)));
  }

  setGraceMs(graceMs: number): void {
    this.graceMs = this.clampGraceMs(graceMs);
  }

  getGraceMs(): number {
    return this.graceMs;
  }

  isTriggered(): boolean {
    return this.triggered;
  }

  getAbsentDurationMs(nowMs: number = Date.now()): number {
    if (this.firstAbsentAtMs === null) return 0;
    return Math.max(0, nowMs - this.firstAbsentAtMs);
  }

  reset(): void {
    this.firstAbsentAtMs = null;
    this.triggered = false;
  }

  update(present: boolean, nowMs: number = Date.now()): PresenceTrackerUpdate {
    if (present) {
      this.firstAbsentAtMs = null;
      this.triggered = false;
      return {
        present: true,
        absentMs: 0,
        graceMs: this.graceMs,
        shouldAutoPause: false,
      };
    }

    if (this.firstAbsentAtMs === null) {
      this.firstAbsentAtMs = nowMs;
    }

    const absentMs = Math.max(0, nowMs - this.firstAbsentAtMs);
    if (!this.triggered && absentMs >= this.graceMs) {
      this.triggered = true;
      return {
        present: false,
        absentMs,
        graceMs: this.graceMs,
        shouldAutoPause: true,
      };
    }

    return {
      present: false,
      absentMs,
      graceMs: this.graceMs,
      shouldAutoPause: false,
    };
  }
}

export interface PresenceMonitorStartOptions {
  modelUrl: string;
  wasmRootUrl: string;
  deviceId?: string;
  graceSeconds: number;
}

export interface PresenceMonitorCallbacks {
  onStatus?: (status: PresenceStatus, error?: string) => void;
  onAutoPause?: (subtractedSeconds: number) => void;
  onPresenceSample?: (present: boolean, absentSeconds: number) => void;
}

let cachedLandmarker: PoseLandmarker | null = null;
let cachedConfigKey: string | null = null;
let landmarkerLoadPromise: Promise<PoseLandmarker> | null = null;

async function loadPoseLandmarker(
  modelUrl: string,
  wasmRootUrl: string,
): Promise<PoseLandmarker> {
  const configKey = `${wasmRootUrl}::${modelUrl}`;
  if (cachedLandmarker && cachedConfigKey === configKey) {
    return cachedLandmarker;
  }
  if (landmarkerLoadPromise && cachedConfigKey === configKey) {
    return landmarkerLoadPromise;
  }

  if (cachedLandmarker && cachedConfigKey !== configKey) {
    try {
      cachedLandmarker.close();
    } catch {}
    cachedLandmarker = null;
  }

  cachedConfigKey = configKey;
  landmarkerLoadPromise = (async () => {
    const vision = await import('@mediapipe/tasks-vision');
    const fileset = await vision.FilesetResolver.forVisionTasks(wasmRootUrl);
    const landmarker = await vision.PoseLandmarker.createFromOptions(fileset, {
      baseOptions: {
        modelAssetPath: modelUrl,
        delegate: 'CPU',
      },
      runningMode: 'VIDEO',
      numPoses: 1,
      minPoseDetectionConfidence: 0.4,
      minPosePresenceConfidence: 0.4,
      minTrackingConfidence: 0.4,
    });
    cachedLandmarker = landmarker;
    return landmarker;
  })();

  try {
    return await landmarkerLoadPromise;
  } catch (err) {
    if (cachedConfigKey === configKey) {
      cachedLandmarker = null;
      cachedConfigKey = null;
    }
    throw err;
  } finally {
    landmarkerLoadPromise = null;
  }
}

export function releaseCachedPresenceModel(): void {
  if (cachedLandmarker) {
    try {
      cachedLandmarker.close();
    } catch {}
    cachedLandmarker = null;
  }
  cachedConfigKey = null;
  landmarkerLoadPromise = null;
}

function classifyCameraError(err: unknown): {
  status: 'camera_busy' | 'error';
  message: string;
} {
  const name =
    err && typeof err === 'object' && 'name' in err
      ? String((err as { name?: unknown }).name || '')
      : '';
  const msg = err instanceof Error ? err.message : String(err || '');

  if (name === 'NotReadableError' || name === 'TrackStartError' || name === 'AbortError') {
    return {
      status: 'camera_busy',
      message: 'Camera is busy or in use by another app.',
    };
  }
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      status: 'error',
      message: 'Camera permission denied. Allow webcam access in Windows Settings.',
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      status: 'error',
      message: 'No webcam found.',
    };
  }
  if (name === 'OverconstrainedError') {
    return {
      status: 'error',
      message: 'Selected camera is unavailable. Switch to System Default in Settings.',
    };
  }
  return {
    status: 'error',
    message: msg || 'Failed to start camera presence guard.',
  };
}

class PresenceMonitorService {
  private mediaStream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private active = false;
  private startSeq = 0;
  private lastVideoTimestampMs = 0;
  private callbacks: PresenceMonitorCallbacks | null = null;
  private tracker = new PresenceTracker();

  isRunning(): boolean {
    return this.active;
  }

  async start(
    options: PresenceMonitorStartOptions,
    callbacks: PresenceMonitorCallbacks,
  ): Promise<void> {
    await this.stop({ silentStatus: true });

    if (
      typeof navigator === 'undefined' ||
      !navigator.mediaDevices?.getUserMedia
    ) {
      callbacks.onStatus?.('error', 'Webcam API is unavailable in this environment.');
      return;
    }

    const seq = ++this.startSeq;
    const graceSeconds =
      options.graceSeconds === 30 ||
      options.graceSeconds === 45 ||
      options.graceSeconds === 60
        ? options.graceSeconds
        : DEFAULT_PRESENCE_GRACE_SECONDS;

    this.callbacks = callbacks;
    this.tracker = new PresenceTracker({ graceMs: graceSeconds * 1000 });
    this.lastVideoTimestampMs = 0;
    callbacks.onStatus?.('starting');

    try {
      const landmarker = await loadPoseLandmarker(
        options.modelUrl,
        options.wasmRootUrl,
      );
      if (seq !== this.startSeq) return;

      const videoConstraints: MediaTrackConstraints = {
        width: { ideal: 320 },
        height: { ideal: 240 },
        frameRate: { ideal: 5, max: 10 },
      };
      if (options.deviceId && options.deviceId.trim()) {
        videoConstraints.deviceId = { exact: options.deviceId.trim() };
      }

      const stream = await navigator.mediaDevices.getUserMedia({
        video: videoConstraints,
        audio: false,
      });

      if (seq !== this.startSeq) {
        for (const t of stream.getTracks()) {
          try {
            t.stop();
          } catch {}
        }
        return;
      }

      this.mediaStream = stream;

      for (const track of stream.getVideoTracks()) {
        track.addEventListener('ended', () => {
          if (!this.active || seq !== this.startSeq) return;
          const cb = this.callbacks;
          void this.stop({ silentStatus: true }).then(() => {
            cb?.onStatus?.('camera_busy', 'Camera stream disconnected or claimed by another app.');
          });
        });
      }

      const video = document.createElement('video');
      video.playsInline = true;
      video.muted = true;
      video.width = 320;
      video.height = 240;
      video.srcObject = stream;
      this.videoEl = video;

      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => resolve(), 3000);
        const onReady = () => {
          window.clearTimeout(timer);
          resolve();
        };
        const onErr = () => {
          window.clearTimeout(timer);
          reject(new Error('Failed to initialize camera video element.'));
        };
        video.addEventListener('loadeddata', onReady, { once: true });
        video.addEventListener('error', onErr, { once: true });
      });

      await video.play().catch(() => {});
      if (seq !== this.startSeq) {
        await this.stop({ silentStatus: true });
        return;
      }

      this.active = true;
      this.callbacks?.onStatus?.('watching');

      const sampleFrame = () => {
        if (
          !this.active ||
          seq !== this.startSeq ||
          !this.videoEl ||
          this.videoEl.readyState < 2
        ) {
          return;
        }

        const rawNow = Math.round(
          typeof performance !== 'undefined' ? performance.now() : Date.now(),
        );
        const monotonicTs = Math.max(this.lastVideoTimestampMs + 1, rawNow);
        this.lastVideoTimestampMs = monotonicTs;

        let present = true;
        try {
          const result = landmarker.detectForVideo(this.videoEl, monotonicTs);
          present = hasUpperBodyPresence(result?.landmarks);
        } catch {
          // Single-frame inference hiccup should not false-pause
          return;
        }

        const update = this.tracker.update(present, Date.now());
        this.callbacks?.onPresenceSample?.(
          update.present,
          Math.round(update.absentMs / 1000),
        );

        if (update.shouldAutoPause) {
          const cb = this.callbacks;
          void this.stop({ silentStatus: true }).then(() => {
            cb?.onStatus?.('paused_away');
            cb?.onAutoPause?.(graceSeconds);
          });
        }
      };

      this.pollTimer = setInterval(sampleFrame, PRESENCE_POLL_INTERVAL_MS);
    } catch (err) {
      if (seq !== this.startSeq) return;
      const classified = classifyCameraError(err);
      const cb = this.callbacks;
      await this.stop({ silentStatus: true });
      cb?.onStatus?.(classified.status, classified.message);
    }
  }

  async stop(options?: { silentStatus?: boolean }): Promise<void> {
    this.startSeq++;
    this.active = false;
    const cb = this.callbacks;

    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    if (this.videoEl) {
      try {
        this.videoEl.pause();
        this.videoEl.srcObject = null;
      } catch {}
      this.videoEl = null;
    }

    if (this.mediaStream) {
      for (const track of this.mediaStream.getTracks()) {
        try {
          track.stop();
        } catch {}
      }
      this.mediaStream = null;
    }

    this.tracker.reset();

    if (!options?.silentStatus) {
      cb?.onStatus?.('off');
      this.callbacks = null;
    }
  }
}

const singletonPresenceService = new PresenceMonitorService();

export function getPresenceMonitorService(): PresenceMonitorService {
  return singletonPresenceService;
}
