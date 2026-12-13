import React, { useState } from 'react';
import { formatMs } from '../utils/formatTime';

export interface ChartBarPoint {
  key: string;
  label: string;
  shortLabel: string;
  totalMs: number;
  hours: number;
  sessionCount: number;
  targetHours?: number;
}

interface TimeChartProps {
  points: ChartBarPoint[];
  targetHours: number | null;
  periodLabel: string;
  hoveredIdx?: number | null;
  onHoveredIdxChange?: (idx: number | null) => void;
}

const SVG_WIDTH = 760;
const SVG_HEIGHT = 200;
const PAD_TOP = 16;
const PAD_BOTTOM = 28;
const PAD_LEFT = 40;
const PAD_RIGHT = 12;

const TimeChart: React.FC<TimeChartProps> = ({
  points,
  targetHours,
  periodLabel,
  hoveredIdx: controlledIdx,
  onHoveredIdxChange,
}) => {
  const [internalIdx, setInternalIdx] = useState<number | null>(null);
  const activeIdx =
    controlledIdx !== undefined ? controlledIdx : internalIdx;
  const setActiveIdx = (idx: number | null) => {
    setInternalIdx(idx);
    onHoveredIdxChange?.(idx);
  };

  const maxBarHours = points.reduce(
    (max, p) => (p.hours > max ? p.hours : max),
    0,
  );
  const maxAxisHours = Math.max(
    targetHours ? targetHours * 1.2 : 4,
    maxBarHours * 1.15,
    2,
  );
  const niceMax = Math.ceil(maxAxisHours);

  const plotW = SVG_WIDTH - PAD_LEFT - PAD_RIGHT;
  const plotH = SVG_HEIGHT - PAD_TOP - PAD_BOTTOM;

  const yTicks = [0, 0.5, 1].map((t) => ({
    value: Math.round(niceMax * t * 10) / 10,
    y: PAD_TOP + plotH * (1 - t),
  }));

  const targetY =
    targetHours && targetHours <= niceMax
      ? PAD_TOP + plotH * (1 - targetHours / niceMax)
      : null;

  const slotW = points.length > 0 ? plotW / points.length : plotW;
  const barW = Math.min(34, Math.max(8, slotW * 0.54));
  const hoveredPoint = activeIdx !== null ? points[activeIdx] : null;

  return (
    <div>
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          minHeight: 22,
          marginBottom: 'var(--s-2)',
        }}
      >
        <span className="chart-tooltip-inline">{periodLabel}</span>
        {hoveredPoint ? (
          <span className="chart-tooltip-inline num">
            <strong>{hoveredPoint.label}</strong> ·{' '}
            {formatMs(hoveredPoint.totalMs, true)} ({hoveredPoint.sessionCount}{' '}
            session{hoveredPoint.sessionCount === 1 ? '' : 's'})
          </span>
        ) : targetHours ? (
          <span className="chart-tooltip-inline num">
            Target {targetHours}h/day
          </span>
        ) : null}
      </div>

      <div className="time-chart-svg-wrap">
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          className="time-chart-svg"
          role="img"
          aria-label="Focus hours bar chart"
        >
          {yTicks.map((tick, idx) => (
            <g key={idx}>
              <line
                x1={PAD_LEFT}
                y1={tick.y}
                x2={SVG_WIDTH - PAD_RIGHT}
                y2={tick.y}
                className="chart-grid-line"
              />
              <text
                x={PAD_LEFT - 8}
                y={tick.y + 4}
                textAnchor="end"
                className="chart-axis-text num"
              >
                {tick.value}h
              </text>
            </g>
          ))}

          {targetY !== null && (
            <line
              x1={PAD_LEFT}
              y1={targetY}
              x2={SVG_WIDTH - PAD_RIGHT}
              y2={targetY}
              className="chart-target-line"
            />
          )}

          {points.map((pt, idx) => {
            const xCenter = PAD_LEFT + slotW * idx + slotW / 2;
            const barH = Math.max(
              pt.hours > 0 ? 4 : 0,
              (pt.hours / niceMax) * plotH,
            );
            const x = xCenter - barW / 2;
            const y = PAD_TOP + plotH - barH;
            const isHovered = activeIdx === idx;
            const showLabel =
              points.length <= 14 ||
              idx === 0 ||
              idx === points.length - 1 ||
              idx % 5 === 0;

            return (
              <g
                key={pt.key}
                tabIndex={0}
                role="button"
                aria-label={`${pt.label}: ${formatMs(pt.totalMs, true)}`}
                onMouseEnter={() => setActiveIdx(idx)}
                onMouseLeave={() => setActiveIdx(null)}
                onFocus={() => setActiveIdx(idx)}
                onBlur={() => setActiveIdx(null)}
              >
                <rect
                  x={PAD_LEFT + slotW * idx}
                  y={PAD_TOP}
                  width={slotW}
                  height={plotH}
                  fill="transparent"
                />
                {barH > 0 ? (
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={barH}
                    rx={2}
                    className={`chart-bar ${isHovered ? 'hovered' : ''}`}
                  />
                ) : (
                  <rect
                    x={x}
                    y={PAD_TOP + plotH - 2}
                    width={barW}
                    height={2}
                    rx={1}
                    className="chart-bar-empty"
                  />
                )}
                {showLabel && (
                  <text
                    x={xCenter}
                    y={SVG_HEIGHT - 6}
                    textAnchor="middle"
                    className={`chart-axis-text num ${isHovered ? 'active' : ''}`}
                  >
                    {pt.shortLabel}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
      </div>
    </div>
  );
};

export default TimeChart;
