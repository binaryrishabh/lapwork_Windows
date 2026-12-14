import { describe, expect, test } from 'bun:test';
import {
  clampFloatingBounds,
  computeDockedBounds,
  getDefaultDockedY,
  MINI_COLLAPSED_HEIGHT,
  MINI_COLLAPSED_WIDE_WIDTH,
  MINI_COLLAPSED_WIDTH,
  MINI_EXPANDED_HEIGHT,
  MINI_EXPANDED_WIDTH,
  MINI_FLOAT_MAX_HEIGHT,
  MINI_FLOAT_MAX_WIDTH,
  MINI_FLOAT_MIN_HEIGHT,
  MINI_FLOAT_MIN_WIDTH,
  parseMiniFloatBounds,
  resolveDragDropDockState,
  sanitizeMiniDockPrefs,
  type WorkAreaRect,
} from '../../../electron/miniDockMath';

describe('Edge-Docked & Floating Mini-Window Math (v3.8.1)', () => {
  const workArea: WorkAreaRect = { x: 0, y: 0, width: 1920, height: 1032 };
  const secondaryWorkArea: WorkAreaRect = { x: -1920, y: 40, width: 1920, height: 1040 };

  test('1. Collapsed edge strip defaults to upper-right 108x40 (or 122x40 for H:MM:SS / +MM:SS)', () => {
    const defaultY = getDefaultDockedY(workArea);
    expect(defaultY >= workArea.y).toBe(true);
    expect(
      defaultY + MINI_COLLAPSED_HEIGHT <=
        workArea.y + Math.floor(workArea.height / 3),
    ).toBe(true);

    const compactRight = computeDockedBounds({
      workArea,
      edge: 'right',
      dockedY: null,
      expanded: false,
      wideClock: false,
    });
    expect(compactRight).toEqual({
      x: 1920 - MINI_COLLAPSED_WIDTH,
      y: defaultY,
      width: 108,
      height: 40,
    });

    const wideLeft = computeDockedBounds({
      workArea: secondaryWorkArea,
      edge: 'left',
      dockedY: 180,
      expanded: false,
      wideClock: true,
    });
    expect(wideLeft).toEqual({
      x: -1920,
      y: 180,
      width: MINI_COLLAPSED_WIDE_WIDTH,
      height: MINI_COLLAPSED_HEIGHT,
    });
    expect(wideLeft.width).toBe(122);
  });

  test('2. Expanded docked mini opens inward at 328x132 and grows for prompts without escaping workArea', () => {
    const expandedRight = computeDockedBounds({
      workArea,
      edge: 'right',
      dockedY: 120,
      expanded: true,
    });
    expect(expandedRight).toEqual({
      x: 1920 - MINI_EXPANDED_WIDTH,
      y: 120,
      width: 328,
      height: 132,
    });

    // When docked near the bottom of screen, prompt expansion clamps cleanly upward inside workArea
    const expandedNearBottom = computeDockedBounds({
      workArea,
      edge: 'left',
      dockedY: 980,
      expanded: true,
      promptExtraHeight: 96,
    });
    expect(expandedNearBottom.x).toBe(0);
    expect(expandedNearBottom.width).toBe(328);
    expect(expandedNearBottom.height).toBe(MINI_EXPANDED_HEIGHT + 96);
    expect(
      expandedNearBottom.y + expandedNearBottom.height <=
        workArea.y + workArea.height,
    ).toBe(true);
  });

  test('3. Drag drop snaps within 28px of left/right edge, retains dock along edge, and undocks to floating beyond 48px', () => {
    // Dragging floating mini within 25px of left edge snaps to left-docked
    const snapLeft = resolveDragDropDockState({
      bounds: { x: 25, y: 210, width: 328, height: 132 },
      workArea,
      previousMode: 'floating',
      previousEdge: 'right',
    });
    expect(snapLeft.mode).toBe('docked');
    expect(snapLeft.edge).toBe('left');
    expect(snapLeft.dockedY).toBe(210);

    // Dragging vertically along right edge (30px away) retains docked right mode
    const retainRight = resolveDragDropDockState({
      bounds: { x: 1920 - 328 - 30, y: 500, width: 328, height: 132 },
      workArea,
      previousMode: 'docked',
      previousEdge: 'right',
    });
    expect(retainRight.mode).toBe('docked');
    expect(retainRight.edge).toBe('right');
    expect(retainRight.dockedY).toBe(500);

    // Dragging >48px away from both edges undocks to floating mode
    const undocked = resolveDragDropDockState({
      bounds: { x: 640, y: 340, width: 328, height: 132 },
      workArea,
      previousMode: 'docked',
      previousEdge: 'right',
    });
    expect(undocked.mode).toBe('floating');
    expect(undocked.floatBounds).toEqual({
      x: 640,
      y: 340,
      width: 328,
      height: 132,
    });

    // Floating mini dropped at 35px from right edge (>28px threshold) remains floating
    const stayFloating = resolveDragDropDockState({
      bounds: { x: 1920 - 328 - 35, y: 300, width: 328, height: 132 },
      workArea,
      previousMode: 'floating',
      previousEdge: 'right',
    });
    expect(stayFloating.mode).toBe('floating');
  });

  test('4. Floating bounds enforce [260..480] x [108..220], preserve prompt expansion headroom, and sanitize DB prefs', () => {
    const tooSmall = clampFloatingBounds(
      { x: -100, y: -50, width: 120, height: 40 },
      workArea,
    );
    expect(tooSmall).toEqual({
      x: 0,
      y: 0,
      width: MINI_FLOAT_MIN_WIDTH,
      height: MINI_FLOAT_MIN_HEIGHT,
    });

    const tooLarge = clampFloatingBounds(
      { x: 1800, y: 950, width: 900, height: 500 },
      workArea,
    );
    expect(tooLarge.width).toBe(MINI_FLOAT_MAX_WIDTH);
    expect(tooLarge.height).toBe(MINI_FLOAT_MAX_HEIGHT);
    expect(tooLarge.x + tooLarge.width <= workArea.width).toBe(true);
    expect(tooLarge.y + tooLarge.height <= workArea.height).toBe(true);

    const parsed = parseMiniFloatBounds(
      JSON.stringify({ x: 400.4, y: 220.6, width: 360, height: 150 }),
    );
    expect(parsed).toEqual({ x: 400, y: 221, width: 360, height: 150 });
    expect(parseMiniFloatBounds('{bad-json')).toBeNull();

    expect(
      sanitizeMiniDockPrefs({
        mode: 'invalid',
        edge: 'top',
        dockedY: 'NaN',
        floatBounds: 'not-json',
      }),
    ).toEqual({
      mode: 'docked',
      edge: 'right',
      dockedY: null,
      floatBounds: null,
    });
  });
});
