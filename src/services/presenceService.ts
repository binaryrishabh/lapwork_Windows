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
      runningMode: 'IMAGE',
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

type ImageCaptureLike = {
  grabFrame: () => Promise<ImageBitmap>;
};

type ImageCaptureCtor = new (track: MediaStreamTrack) => ImageCaptureLike;

export function getSamplePixelSignature(data: Uint8ClampedArray): string {
  if (!data || data.length === 0) return '';
  const step = Math.max(4, Math.floor(data.length / 64));
  let hash = 2166136261;
  for (let i = 0; i < data.length; i += step) {
    hash ^= data[i];
    hash = Math.imul(hash, 16777619);
  }
  return `${data.length}:${hash >>> 0}`;
}

export interface LiveFrameGrabOptions {
  imageCapture?: ImageCaptureLike | null;
  grabFrameTimeoutMs?: number;
  videoEl?: Pick<
    HTMLVideoElement,
    'readyState' | 'videoWidth' | 'videoHeight' | 'currentTime'
  > | null;
  ensureSurface?: (
    width: number,
    height: number,
  ) => { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null;
  detect: (
    image: TexImageSource,
  ) => {
    landmarks?: ReadonlyArray<ReadonlyArray<PoseLandmarkPoint>>;
    close?: () => void;
  } | null;
  isDocumentHidden?: boolean;
  lastFallbackVideoTime?: number;
  lastFallbackPixelSig?: string;
}

export interface LiveFrameGrabResult {
  present: boolean | null;
  source: 'image-capture' | 'video-fallback' | 'skipped-frozen' | 'none';
  fallbackVideoTime: number;
  fallbackPixelSig: string;
}

const DEFAULT_GRAB_FRAME_TIMEOUT_MS = 2500;

async function grabFrameWithTimeout(
  capture: ImageCaptureLike,
  timeoutMs: number,
): Promise<ImageBitmap | null> {
  const safeTimeoutMs = Math.max(20, timeoutMs);
  let timedOut = false;
  let timerId: ReturnType<typeof setTimeout> | null = null;
  const grabPromise = capture.grabFrame().then((bmp) => {
    if (timedOut) {
      try {
        bmp?.close?.();
      } catch {}
      return null;
    }
    return bmp;
  });
  const timeoutPromise = new Promise<null>((resolve) => {
    timerId = setTimeout(() => {
      timedOut = true;
      resolve(null);
    }, safeTimeoutMs);
  });
  try {
    return await Promise.race([grabPromise, timeoutPromise]);
  } finally {
    if (timerId !== null) {
      clearTimeout(timerId);
    }
  }
}

export async function captureLivePresenceSample(
  opts: LiveFrameGrabOptions,
): Promise<LiveFrameGrabResult> {
  let bitmap: ImageBitmap | null = null;
  let present: boolean | null = null;
  let source: LiveFrameGrabResult['source'] = 'none';
  let fallbackVideoTime = opts.lastFallbackVideoTime ?? -1;
  let fallbackPixelSig = opts.lastFallbackPixelSig ?? '';

  try {
    if (opts.imageCapture) {
      try {
        bitmap = await grabFrameWithTimeout(
          opts.imageCapture,
          opts.grabFrameTimeoutMs ?? DEFAULT_GRAB_FRAME_TIMEOUT_MS,
        );
        if (bitmap) {
          const surface = opts.ensureSurface?.(
            bitmap.width || 320,
            bitmap.height || 240,
          );
          if (surface) {
            surface.ctx.drawImage(
              bitmap,
              0,
              0,
              surface.canvas.width,
              surface.canvas.height,
            );
            const imgData = surface.ctx.getImageData(
              0,
              0,
              surface.canvas.width,
              surface.canvas.height,
            );
            const res = opts.detect(imgData);
            try {
              present = hasUpperBodyPresence(res?.landmarks);
            } finally {
              try {
                res?.close?.();
              } catch {}
            }
          } else {
            const res = opts.detect(bitmap);
            try {
              present = hasUpperBodyPresence(res?.landmarks);
            } finally {
              try {
                res?.close?.();
              } catch {}
            }
          }
          source = 'image-capture';
        }
      } catch {
        present = null;
      }
    }

    if (present === null && opts.videoEl && opts.videoEl.readyState >= 2) {
      const w = opts.videoEl.videoWidth || 320;
      const h = opts.videoEl.videoHeight || 240;
      const surface = opts.ensureSurface?.(w, h);
      if (surface) {
        surface.ctx.drawImage(opts.videoEl as HTMLVideoElement, 0, 0, w, h);
        const imgData = surface.ctx.getImageData(0, 0, w, h);
        const curTime = opts.videoEl.currentTime;
        const pixelSig = getSamplePixelSignature(imgData.data);
        const isHiddenFrozen =
          Boolean(opts.isDocumentHidden) &&
          fallbackPixelSig !== '' &&
          pixelSig === fallbackPixelSig &&
          curTime === fallbackVideoTime;
        fallbackVideoTime = curTime;
        fallbackPixelSig = pixelSig;

        if (isHiddenFrozen) {
          return {
            present: null,
            source: 'skipped-frozen',
            fallbackVideoTime,
            fallbackPixelSig,
          };
        }
        const res = opts.detect(imgData);
        try {
          present = hasUpperBodyPresence(res?.landmarks);
        } finally {
          try {
            res?.close?.();
          } catch {}
        }
        source = 'video-fallback';
      } else {
        const res = opts.detect(opts.videoEl as HTMLVideoElement);
        try {
          present = hasUpperBodyPresence(res?.landmarks);
        } finally {
          try {
            res?.close?.();
          } catch {}
        }
        source = 'video-fallback';
      }
    }
  } finally {
    if (bitmap) {
      try {
        bitmap.close();
      } catch {}
    }
  }

  return {
    present,
    source,
    fallbackVideoTime,
    fallbackPixelSig,
  };
}

class PresenceMonitorService {
  private mediaStream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private captureCanvas: HTMLCanvasElement | null = null;
  private captureCtx: CanvasRenderingContext2D | null = null;
  private imageCapture: ImageCaptureLike | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private sampling = false;
  private active = false;
  private startSeq = 0;
  private lastFallbackVideoTime = -1;
  private lastFallbackPixelSig = '';
  private callbacks: PresenceMonitorCallbacks | null = null;
  private tracker = new PresenceTracker();

  isRunning(): boolean {
    return this.active;
  }

  private ensureCanvasContext(
    width: number,
    height: number,
  ): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D } | null {
    if (typeof document === 'undefined') return null;
    if (!this.captureCanvas) {
      this.captureCanvas = document.createElement('canvas');
    }
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    if (this.captureCanvas.width !== w || this.captureCanvas.height !== h) {
      this.captureCanvas.width = w;
      this.captureCanvas.height = h;
    }
    if (!this.captureCtx) {
      this.captureCtx = this.captureCanvas.getContext('2d', {
        willReadFrequently: true,
      });
    }
    if (!this.captureCtx) return null;
    return { canvas: this.captureCanvas, ctx: this.captureCtx };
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
    this.lastFallbackVideoTime = -1;
    this.lastFallbackPixelSig = '';
    this.sampling = false;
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

      const videoTracks = stream.getVideoTracks();
      const primaryTrack = videoTracks[0] ?? null;
      for (const track of videoTracks) {
        track.addEventListener('ended', () => {
          if (!this.active || seq !== this.startSeq) return;
          const cb = this.callbacks;
          void this.stop({ silentStatus: true }).then(() => {
            cb?.onStatus?.('camera_busy', 'Camera stream disconnected or claimed by another app.');
          });
        });
      }

      // Primary: direct hardware ImageCapture.grabFrame() keeps delivering fresh frames even when mainWindow is hidden to System Tray
      this.imageCapture = null;
      const CaptureCtor =
        typeof globalThis !== 'undefined'
          ? ((globalThis as unknown as { ImageCapture?: ImageCaptureCtor }).ImageCapture ??
              null)
          : null;
      if (CaptureCtor && primaryTrack) {
        try {
          this.imageCapture = new CaptureCtor(primaryTrack);
        } catch {
          this.imageCapture = null;
        }
      }

      // Attach <video> fallback cleanly (and keep stream active across drivers)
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
          if (this.imageCapture) {
            resolve();
          } else {
            reject(new Error('Failed to initialize camera video element.'));
          }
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

      const sampleFrame = async () => {
        if (!this.active || seq !== this.startSeq || this.sampling) {
          return;
        }
        this.sampling = true;

        try {
          const grabbed = await captureLivePresenceSample({
            imageCapture: this.imageCapture,
            videoEl: this.videoEl,
            ensureSurface: (w, h) => this.ensureCanvasContext(w, h),
            detect: (img) => landmarker.detect(img),
            isDocumentHidden:
              typeof document !== 'undefined' ? document.hidden : false,
            lastFallbackVideoTime: this.lastFallbackVideoTime,
            lastFallbackPixelSig: this.lastFallbackPixelSig,
          });
          this.lastFallbackVideoTime = grabbed.fallbackVideoTime;
          this.lastFallbackPixelSig = grabbed.fallbackPixelSig;

          if (
            grabbed.present === null ||
            !this.active ||
            seq !== this.startSeq
          ) {
            return;
          }

          const update = this.tracker.update(grabbed.present, Date.now());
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
        } catch {
          // Single-frame inference hiccup should not false-pause
        } finally {
          this.sampling = false;
        }
      };

      this.pollTimer = setInterval(() => {
        void sampleFrame();
      }, PRESENCE_POLL_INTERVAL_MS);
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
    this.sampling = false;
    const cb = this.callbacks;

    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }

    this.imageCapture = null;
    this.captureCtx = null;
    this.captureCanvas = null;
    this.lastFallbackVideoTime = -1;
    this.lastFallbackPixelSig = '';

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
