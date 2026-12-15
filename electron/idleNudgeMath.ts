import type { MiniBounds, WorkAreaRect } from "./miniDockMath";
import type { AppWindowMode } from "./windowModeState";

export const STANDALONE_NUDGE_WIDTH = 256;
export const STANDALONE_NUDGE_HEIGHT = 80;
export const STANDALONE_NUDGE_SNOOZE_HEIGHT = 126;
export const STANDALONE_NUDGE_MARGIN = 16;

export const MINI_NUDGE_BASE_EXTRA_HEIGHT = 76;
export const MINI_NUDGE_SNOOZE_EXTRA_HEIGHT = 108;

export type IdleNudgeSurfaceTarget = "mini" | "standalone";

/**
 * Routes the Idle Blink Nudge strictly:
 * - Attached on Mini-Window ONLY when Mini-Window is ALREADY open (`windowMode === 'mini'`).
 * - Standalone compact floating window in ALL other states (`full`, `taskbar`, `tray`, or closed Mini).
 * Never opens Mini-Window automatically.
 */
export function resolveIdleNudgeTarget(input: {
  windowMode: AppWindowMode;
  isMiniWindowOpen: boolean;
}): IdleNudgeSurfaceTarget {
  if (input.windowMode === "mini" && input.isMiniWindowOpen) {
    return "mini";
  }
  return "standalone";
}

/**
 * Computes bottom-right bounds (256x80 default, 256x126 when Snooze picker is open)
 * clamped safely inside the active display's workArea.
 */
export function computeStandaloneNudgeBounds(opts: {
  workArea: WorkAreaRect;
  snoozeOpen?: boolean;
}): MiniBounds {
  const { workArea, snoozeOpen } = opts;
  const rawWidth = STANDALONE_NUDGE_WIDTH;
  const rawHeight = snoozeOpen
    ? STANDALONE_NUDGE_SNOOZE_HEIGHT
    : STANDALONE_NUDGE_HEIGHT;

  const width = Math.min(rawWidth, Math.max(1, Math.round(workArea.width)));
  const height = Math.min(rawHeight, Math.max(1, Math.round(workArea.height)));

  const minX = Math.round(workArea.x);
  const maxX = Math.max(minX, Math.round(workArea.x + workArea.width - width));
  const minY = Math.round(workArea.y);
  const maxY = Math.max(minY, Math.round(workArea.y + workArea.height - height));

  const rawX = Math.round(
    workArea.x + workArea.width - width - STANDALONE_NUDGE_MARGIN,
  );
  const rawY = Math.round(
    workArea.y + workArea.height - height - STANDALONE_NUDGE_MARGIN,
  );

  return {
    x: Math.max(minX, Math.min(maxX, rawX)),
    y: Math.max(minY, Math.min(maxY, rawY)),
    width,
    height,
  };
}
