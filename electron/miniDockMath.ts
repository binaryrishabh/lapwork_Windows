export type MiniDockMode = 'docked' | 'floating';
export type MiniDockEdge = 'left' | 'right';

export interface WorkAreaRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MiniBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MiniDockPrefs {
  mode: MiniDockMode;
  edge: MiniDockEdge;
  dockedY: number | null;
  floatBounds: MiniBounds | null;
}

export const MINI_COLLAPSED_WIDTH = 108;
export const MINI_COLLAPSED_WIDE_WIDTH = 122;
export const MINI_COLLAPSED_HEIGHT = 40;
export const MINI_EXPANDED_WIDTH = 328;
export const MINI_EXPANDED_HEIGHT = 132;

export const MINI_FLOAT_MIN_WIDTH = 260;
export const MINI_FLOAT_MIN_HEIGHT = 108;
export const MINI_FLOAT_MAX_WIDTH = 480;
export const MINI_FLOAT_MAX_HEIGHT = 220;
export const MINI_FLOAT_DEFAULT_WIDTH = MINI_EXPANDED_WIDTH;
export const MINI_FLOAT_DEFAULT_HEIGHT = MINI_EXPANDED_HEIGHT;

export const MINI_EDGE_SNAP_THRESHOLD = 28;
export const MINI_DOCKED_RETAIN_THRESHOLD = 32;
export const MINI_UNDOCK_DRAG_THRESHOLD = 48;

export const DEFAULT_MINI_DOCK_PREFS: MiniDockPrefs = {
  mode: 'docked',
  edge: 'right',
  dockedY: null,
  floatBounds: null,
};

function clampInt(value: number, min: number, max: number): number {
  const safeMax = Math.max(min, Math.round(max));
  const safeMin = Math.round(min);
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded)) return safeMin;
  return Math.max(safeMin, Math.min(safeMax, rounded));
}

export function clampYToWorkArea(
  y: number,
  height: number,
  workArea: WorkAreaRect,
): number {
  const minY = Math.round(workArea.y);
  const maxY = Math.max(minY, Math.round(workArea.y + workArea.height - height));
  return clampInt(y, minY, maxY);
}

export function getDefaultDockedY(
  workArea: WorkAreaRect,
  referenceHeight = MINI_COLLAPSED_HEIGHT,
): number {
  // Default upper-right resting spot inside the top third of the active display workArea.
  const topThirdCeiling = Math.max(
    workArea.y,
    workArea.y + Math.floor(workArea.height / 3) - referenceHeight,
  );
  const rawPreferred = Math.round(
    workArea.y + Math.min(120, Math.max(24, workArea.height * 0.12)),
  );
  const capped = Math.min(rawPreferred, Math.max(workArea.y, topThirdCeiling));
  return clampYToWorkArea(capped, referenceHeight, workArea);
}

export function computeDockedBounds(opts: {
  workArea: WorkAreaRect;
  edge: MiniDockEdge;
  dockedY: number | null;
  expanded: boolean;
  wideClock?: boolean;
  promptExtraHeight?: number;
}): MiniBounds {
  const { workArea, edge, dockedY, expanded, wideClock, promptExtraHeight } = opts;
  const extra = expanded ? Math.max(0, Math.round(promptExtraHeight ?? 0)) : 0;
  const rawWidth = expanded
    ? MINI_EXPANDED_WIDTH
    : wideClock
      ? MINI_COLLAPSED_WIDE_WIDTH
      : MINI_COLLAPSED_WIDTH;
  const width = Math.min(Math.max(1, Math.round(workArea.width)), rawWidth);
  const rawHeight = (expanded ? MINI_EXPANDED_HEIGHT : MINI_COLLAPSED_HEIGHT) + extra;
  const height = Math.min(Math.max(1, Math.round(workArea.height)), rawHeight);

  const x =
    edge === 'left'
      ? Math.round(workArea.x)
      : Math.round(workArea.x + Math.max(0, workArea.width - width));

  const anchorY =
    dockedY !== null && Number.isFinite(dockedY)
      ? Math.round(dockedY)
      : getDefaultDockedY(workArea, MINI_COLLAPSED_HEIGHT);
  const y = clampYToWorkArea(anchorY, height, workArea);

  return { x, y, width, height };
}

export function clampFloatingSize(
  width: number | undefined,
  height: number | undefined,
  workArea: WorkAreaRect,
): { width: number; height: number } {
  const maxAllowedW = Math.min(
    MINI_FLOAT_MAX_WIDTH,
    Math.max(MINI_FLOAT_MIN_WIDTH, Math.round(workArea.width)),
  );
  const maxAllowedH = Math.min(
    MINI_FLOAT_MAX_HEIGHT,
    Math.max(MINI_FLOAT_MIN_HEIGHT, Math.round(workArea.height)),
  );
  const minAllowedW = Math.min(MINI_FLOAT_MIN_WIDTH, Math.round(workArea.width));
  const minAllowedH = Math.min(MINI_FLOAT_MIN_HEIGHT, Math.round(workArea.height));

  const targetW =
    typeof width === 'number' && Number.isFinite(width)
      ? width
      : MINI_FLOAT_DEFAULT_WIDTH;
  const targetH =
    typeof height === 'number' && Number.isFinite(height)
      ? height
      : MINI_FLOAT_DEFAULT_HEIGHT;

  return {
    width: clampInt(targetW, minAllowedW, maxAllowedW),
    height: clampInt(targetH, minAllowedH, maxAllowedH),
  };
}

export function clampFloatingBounds(
  bounds: Partial<MiniBounds> | null | undefined,
  workArea: WorkAreaRect,
  promptExtraHeight = 0,
): MiniBounds {
  const extra = Math.max(0, Math.round(promptExtraHeight));
  const sized = clampFloatingSize(bounds?.width, bounds?.height, workArea);
  const totalHeight = Math.min(
    Math.max(sized.height, Math.round(workArea.height)),
    sized.height + extra,
  );
  const width = Math.min(sized.width, Math.max(1, Math.round(workArea.width)));

  const defaultX = Math.round(workArea.x + Math.max(0, workArea.width - width - 16));
  const defaultY = getDefaultDockedY(workArea, totalHeight);

  const rawX =
    typeof bounds?.x === 'number' && Number.isFinite(bounds.x)
      ? bounds.x
      : defaultX;
  const rawY =
    typeof bounds?.y === 'number' && Number.isFinite(bounds.y)
      ? bounds.y
      : defaultY;

  const minX = Math.round(workArea.x);
  const maxX = Math.max(minX, Math.round(workArea.x + workArea.width - width));

  return {
    x: clampInt(rawX, minX, maxX),
    y: clampYToWorkArea(rawY, totalHeight, workArea),
    width,
    height: totalHeight,
  };
}

export function resolveDragMoveBounds(opts: {
  workArea: WorkAreaRect;
  rawX: number;
  rawY: number;
  width: number;
  height: number;
}): MiniBounds {
  const { workArea, rawX, rawY, width, height } = opts;
  const minX = Math.round(workArea.x);
  const maxX = Math.max(minX, Math.round(workArea.x + workArea.width - width));
  return {
    x: clampInt(rawX, minX, maxX),
    y: clampYToWorkArea(rawY, height, workArea),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function resolveDragDropDockState(opts: {
  bounds: MiniBounds;
  workArea: WorkAreaRect;
  previousMode: MiniDockMode;
  previousEdge: MiniDockEdge;
}): {
  mode: MiniDockMode;
  edge: MiniDockEdge;
  dockedY: number;
  floatBounds: MiniBounds | null;
} {
  const { bounds, workArea, previousMode } = opts;
  const distLeft = Math.max(0, Math.round(bounds.x - workArea.x));
  const distRight = Math.max(
    0,
    Math.round(workArea.x + workArea.width - (bounds.x + bounds.width)),
  );
  const closerEdge: MiniDockEdge = distLeft <= distRight ? 'left' : 'right';
  const minEdgeDist = Math.min(distLeft, distRight);

  const shouldSnap =
    minEdgeDist <= MINI_EDGE_SNAP_THRESHOLD ||
    (previousMode === 'docked' &&
      (minEdgeDist <= MINI_DOCKED_RETAIN_THRESHOLD ||
        minEdgeDist <= MINI_UNDOCK_DRAG_THRESHOLD));

  const clampedDockedY = clampYToWorkArea(
    bounds.y,
    MINI_COLLAPSED_HEIGHT,
    workArea,
  );

  if (shouldSnap) {
    return {
      mode: 'docked',
      edge: closerEdge,
      dockedY: clampedDockedY,
      floatBounds: null,
    };
  }

  return {
    mode: 'floating',
    edge: closerEdge,
    dockedY: clampedDockedY,
    floatBounds: clampFloatingBounds(bounds, workArea, 0),
  };
}

export function parseMiniDockMode(raw: unknown): MiniDockMode {
  return raw === 'floating' ? 'floating' : 'docked';
}

export function parseMiniDockEdge(raw: unknown): MiniDockEdge {
  return raw === 'left' ? 'left' : 'right';
}

export function parseMiniDockedY(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const num = Number(raw);
  return Number.isFinite(num) ? Math.round(num) : null;
}

export function parseMiniFloatBounds(raw: unknown): MiniBounds | null {
  if (!raw) return null;
  let obj: unknown = raw;
  if (typeof raw === 'string') {
    try {
      obj = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!obj || typeof obj !== 'object') return null;
  const candidate = obj as Record<string, unknown>;
  const x = Number(candidate.x);
  const y = Number(candidate.y);
  const width = Number(candidate.width);
  const height = Number(candidate.height);
  if (
    !Number.isFinite(x) ||
    !Number.isFinite(y) ||
    !Number.isFinite(width) ||
    !Number.isFinite(height)
  ) {
    return null;
  }
  return {
    x: Math.round(x),
    y: Math.round(y),
    width: Math.round(width),
    height: Math.round(height),
  };
}

export function sanitizeMiniDockPrefs(
  raw: Partial<Record<keyof MiniDockPrefs, unknown>>,
): MiniDockPrefs {
  return {
    mode: parseMiniDockMode(raw.mode),
    edge: parseMiniDockEdge(raw.edge),
    dockedY: parseMiniDockedY(raw.dockedY),
    floatBounds: parseMiniFloatBounds(raw.floatBounds),
  };
}
