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
}

const SVG_WIDTH = 760;
const SVG_HEIGHT = 240;
const PAD_TOP = 20;
const PAD_BOTTOM = 32;
const PAD_LEFT = 40;
const PAD_RIGHT = 16;

const TimeChart: React.FC<TimeChartProps> = ({
  points,
  targetHours,
  periodLabel,
}) => {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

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

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((t) => ({
    value: Math.round(niceMax * t * 10) / 10,
    y: PAD_TOP + plotH * (1 - t),
  }));

  const targetY =
    targetHours && targetHours <= niceMax
      ? PAD_TOP + plotH * (1 - targetHours / niceMax)
      : null;

  const slotW = points.length > 0 ? plotW / points.length : plotW;
  const barW = Math.min(34, Math.max(8, slotW * 0.56));

  const hoveredPoint = hoveredIdx !== null ? points[hoveredIdx] : null;

  return (
    <div className="time-chart-box">
      <div className="time-chart-header">
        <div>
          <h3 className="card-heading">Focus Hours Trend</h3>
          <p className="card-subheading">{periodLabel}</p>
        </div>

        {hoveredPoint ? (
          <div className="chart-hover-readout mono">
            <span>{hoveredPoint.label}</span>
            <strong>{formatMs(hoveredPoint.totalMs, true)}</strong>
            <span className="muted">
              ({hoveredPoint.sessionCount} session
              {hoveredPoint.sessionCount === 1 ? '' : 's'})
            </span>
          </div>
        ) : targetHours ? (
          <div className="chart-target-legend mono">
            <span className="chart-target-dash" />
            Target {targetHours}h/day
          </div>
        ) : null}
      </div>

      <div className="time-chart-svg-wrap">
        <svg
          viewBox={`0 0 ${SVG_WIDTH} ${SVG_HEIGHT}`}
          className="time-chart-svg"
          role="img"
          aria-label="Focus hours bar chart"
        >
          {/* Y-axis gridlines */}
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
                className="chart-axis-text mono"
              >
                {tick.value}h
              </text>
            </g>
          ))}

          {/* Target dashed reference line */}
          {targetY !== null && (
            <line
              x1={PAD_LEFT}
              y1={targetY}
              x2={SVG_WIDTH - PAD_RIGHT}
              y2={targetY}
              className="chart-target-line"
            />
          )}

          {/* Bars */}
          {points.map((pt, idx) => {
            const xCenter = PAD_LEFT + slotW * idx + slotW / 2;
            const barH = Math.max(
              pt.hours > 0 ? 4 : 0,
              (pt.hours / niceMax) * plotH,
            );
            const x = xCenter - barW / 2;
            const y = PAD_TOP + plotH - barH;
            const isHovered = hoveredIdx === idx;
            const hitTarget = pt.targetHours ? pt.hours >= pt.targetHours : false;

            const showLabel =
              points.length <= 14 ||
              idx === 0 ||
              idx === points.length - 1 ||
              idx % 5 === 0;

            return (
              <g
                key={pt.key}
                className="chart-bar-group"
                onMouseEnter={() => setHoveredIdx(idx)}
                onMouseLeave={() => setHoveredIdx(null)}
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
                    rx={Math.min(6, barW / 2)}
                    className={`chart-bar ${hitTarget ? 'hit' : ''} ${
                      isHovered ? 'hovered' : ''
                    }`}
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
                    y={SVG_HEIGHT - 8}
                    textAnchor="middle"
                    className={`chart-axis-text ${isHovered ? 'active' : ''}`}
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
