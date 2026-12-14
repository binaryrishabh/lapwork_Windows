import { describe, expect, test } from 'bun:test';
import {
  captureLivePresenceSample,
  hasUpperBodyPresence,
  PresenceTracker,
  type PoseLandmarkPoint,
} from '../presenceService';

function buildEmptyPose(length = 33): PoseLandmarkPoint[] {
  return Array.from({ length }, () => ({ x: 0, y: 0, visibility: 0.05 }));
}

describe('Camera Presence Detection & Grace Tracker', () => {
  test('1. hasUpperBodyPresence detects seated user when looking down with shoulders visible', () => {
    expect(hasUpperBodyPresence(null)).toBe(false);
    expect(hasUpperBodyPresence([])).toBe(false);

    // Low visibility across all landmarks -> absent
    const occludedPose = buildEmptyPose();
    expect(hasUpperBodyPresence([occludedPose])).toBe(false);

    // Nose/eyes occluded (looking down at notebook), but left shoulder (11) has visibility 0.55 -> present
    const writingPose = buildEmptyPose();
    writingPose[11] = { x: 0.4, y: 0.8, visibility: 0.55 };
    expect(hasUpperBodyPresence([writingPose])).toBe(true);

    // Ear landmark (7) visible when sitting sideways -> present
    const sidewaysPose = buildEmptyPose();
    sidewaysPose[7] = { x: 0.5, y: 0.45, visibility: 0.42 };
    expect(hasUpperBodyPresence([sidewaysPose])).toBe(true);
  });

  test('2. PresenceTracker ignores brief 10s look-away, fires auto-pause once at 45s, and never auto-resumes', () => {
    const tracker = new PresenceTracker({ graceMs: 45_000 });
    const t0 = 1_700_000_000_000;

    // Initially present
    expect(tracker.update(true, t0)).toEqual({
      present: true,
      absentMs: 0,
      graceMs: 45_000,
      shouldAutoPause: false,
    });

    // Brief 10s absence -> does NOT trigger auto-pause
    expect(tracker.update(false, t0 + 3_000).shouldAutoPause).toBe(false);
    expect(tracker.update(false, t0 + 9_000).shouldAutoPause).toBe(false);
    expect(tracker.update(false, t0 + 13_000)).toEqual({
      present: false,
      absentMs: 10_000,
      graceMs: 45_000,
      shouldAutoPause: false,
    });

    // User returns to desk -> resets absence timer cleanly
    expect(tracker.update(true, t0 + 16_000)).toEqual({
      present: true,
      absentMs: 0,
      graceMs: 45_000,
      shouldAutoPause: false,
    });

    // User steps away continuously for full 45s grace period
    const awayStart = t0 + 20_000;
    expect(tracker.update(false, awayStart).shouldAutoPause).toBe(false);
    expect(tracker.update(false, awayStart + 42_000).shouldAutoPause).toBe(
      false,
    );

    const triggerUpdate = tracker.update(false, awayStart + 45_000);
    expect(triggerUpdate).toEqual({
      present: false,
      absentMs: 45_000,
      graceMs: 45_000,
      shouldAutoPause: true,
    });

    // Subsequent absent frames must NOT re-trigger auto-pause twice
    const repeatUpdate = tracker.update(false, awayStart + 48_000);
    expect(repeatUpdate.shouldAutoPause).toBe(false);
    expect(tracker.isTriggered()).toBe(true);

    // User returns -> returns present=true cleanly with no auto-resume signal
    const returnUpdate = tracker.update(true, awayStart + 60_000);
    expect(returnUpdate).toEqual({
      present: true,
      absentMs: 0,
      graceMs: 45_000,
      shouldAutoPause: false,
    });
    expect(tracker.isTriggered()).toBe(false);
  });

  test('3. captureLivePresenceSample grabs live frames via ImageCapture when hidden, closes ImageBitmap, and skips frozen fallback <video>', async () => {
    let closeCount = 0;
    let frameIndex = 0;
    const seatedPose = buildEmptyPose();
    seatedPose[11] = { x: 0.5, y: 0.7, visibility: 0.8 };
    const absentPose = buildEmptyPose();

    const fakeImageCapture = {
      grabFrame: async () => {
        frameIndex++;
        return {
          width: 320,
          height: 240,
          close: () => {
            closeCount++;
          },
        } as unknown as ImageBitmap;
      },
    };

    const tracker = new PresenceTracker({ graceMs: 45_000 });
    const t0 = 1_700_000_000_000;

    // Frame 1: user seated while mainWindow is hidden in System Tray (isDocumentHidden = true)
    const sample1 = await captureLivePresenceSample({
      imageCapture: fakeImageCapture,
      isDocumentHidden: true,
      detect: () => ({ landmarks: [seatedPose] }),
    });
    expect(sample1.source).toBe('image-capture');
    expect(sample1.present).toBe(true);
    expect(closeCount).toBe(1);
    expect(tracker.update(sample1.present!, t0).shouldAutoPause).toBe(false);

    // Frames 2..17 (45s absent while window remains hidden): fresh frames keep detecting absence cleanly
    let autoPaused = false;
    for (let sec = 3; sec <= 48; sec += 3) {
      const awaySample = await captureLivePresenceSample({
        imageCapture: fakeImageCapture,
        isDocumentHidden: true,
        detect: () => ({ landmarks: [absentPose] }),
      });
      expect(awaySample.source).toBe('image-capture');
      expect(awaySample.present).toBe(false);
      if (tracker.update(awaySample.present!, t0 + sec * 1000).shouldAutoPause) {
        autoPaused = true;
      }
    }
    expect(frameIndex).toBe(17);
    expect(closeCount).toBe(17);
    expect(autoPaused).toBe(true);

    // Fallback check: when ImageCapture is absent and hidden <video> freezes with identical timestamp + pixels, skip frozen frame
    const frozenImgData = {
      data: new Uint8ClampedArray(320 * 240 * 4).fill(42),
    } as unknown as ImageData;
    const fakeSurface = {
      canvas: { width: 320, height: 240 } as HTMLCanvasElement,
      ctx: {
        drawImage: () => {},
        getImageData: () => frozenImgData,
      } as unknown as CanvasRenderingContext2D,
    };
    const fakeVideo = {
      readyState: 4,
      videoWidth: 320,
      videoHeight: 240,
      currentTime: 12.5,
    };

    const fb1 = await captureLivePresenceSample({
      imageCapture: null,
      videoEl: fakeVideo,
      ensureSurface: () => fakeSurface,
      detect: () => ({ landmarks: [seatedPose] }),
      isDocumentHidden: true,
      lastFallbackVideoTime: -1,
      lastFallbackPixelSig: '',
    });
    expect(fb1.source).toBe('video-fallback');
    expect(fb1.present).toBe(true);

    const fb2 = await captureLivePresenceSample({
      imageCapture: null,
      videoEl: fakeVideo,
      ensureSurface: () => fakeSurface,
      detect: () => ({ landmarks: [seatedPose] }),
      isDocumentHidden: true,
      lastFallbackVideoTime: fb1.fallbackVideoTime,
      lastFallbackPixelSig: fb1.fallbackPixelSig,
    });
    expect(fb2.source).toBe('skipped-frozen');
    expect(fb2.present).toBeNull();
  });

  test('4. grabFrame timeout returns cleanly without hanging and closes late-resolved ImageBitmap + PoseLandmarkerResult', async () => {
    let lateBitmapClosed = false;
    let poseResultClosed = false;
    let resolveLateGrab!: (bmp: ImageBitmap) => void;
    const latePromise = new Promise<ImageBitmap>((resolve) => {
      resolveLateGrab = resolve;
    });

    const stalledCapture = {
      grabFrame: () => latePromise,
    };

    const timedOutSample = await captureLivePresenceSample({
      imageCapture: stalledCapture,
      grabFrameTimeoutMs: 25,
      detect: () => ({ landmarks: [] }),
    });
    expect(timedOutSample.present).toBeNull();
    expect(timedOutSample.source).toBe('none');

    // Late resolution must dispose the late ImageBitmap instead of leaking GPU memory
    resolveLateGrab({
      width: 320,
      height: 240,
      close: () => {
        lateBitmapClosed = true;
      },
    } as unknown as ImageBitmap);
    await new Promise((r) => setTimeout(r, 10));
    expect(lateBitmapClosed).toBe(true);

    // Normal frame must also call PoseLandmarkerResult.close() if present
    let frameClosed = false;
    const sampleWithClose = await captureLivePresenceSample({
      imageCapture: {
        grabFrame: async () =>
          ({
            width: 320,
            height: 240,
            close: () => {
              frameClosed = true;
            },
          }) as unknown as ImageBitmap,
      },
      detect: () => ({
        landmarks: [],
        close: () => {
          poseResultClosed = true;
        },
      }),
    });
    expect(sampleWithClose.present).toBe(false);
    expect(frameClosed).toBe(true);
    expect(poseResultClosed).toBe(true);
  });
});
