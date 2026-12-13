import React, { useEffect, useMemo, useRef, useState } from 'react';
import { getLocalDateKey, type StudySession } from '../types/study';
import { formatFullDate, formatMs } from '../utils/formatTime';
import type { DailyAggregate } from '../utils/studyMetrics';

interface ContributionGraphProps {
  byDate: Map<string, DailyAggregate>;
  selectedDate: string | null;
  onSelectDate: (dateKey: string | null) => void;
  dailyGoalMs: number;
  sessions?: StudySession[];
}

interface GridCell {
  dateKey: string;
  totalMs: number;
  count: number;
  level: 0 | 1 | 2 | 3 | 4;
  isToday: boolean;
  isFuture: boolean;
}

const MONTH_NAMES = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

function computeLevel(ms: number, referenceMaxMs: number): 0 | 1 | 2 | 3 | 4 {
  if (ms <= 0) return 0;
  const ratio = ms / Math.max(referenceMaxMs, 3_600_000);
  if (ratio < 0.25) return 1;
  if (ratio < 0.5) return 2;
  if (ratio < 0.85) return 3;
  return 4;
}

const ContributionGraph: React.FC<ContributionGraphProps> = ({
  byDate,
  selectedDate,
  onSelectDate,
  dailyGoalMs,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const cellRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const [isMobile, setIsMobile] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 600 : false,
  );
  const [hovered, setHovered] = useState<{
    cell: GridCell;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    const onResize = () => setIsMobile(window.innerWidth < 600);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const weekCount = isMobile ? 17 : 52;

  const { weeks, monthLabels } = useMemo(() => {
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const todayKey = getLocalDateKey(today);

    const endSaturday = new Date(today);
    endSaturday.setDate(today.getDate() + (6 - today.getDay()));

    const startSunday = new Date(endSaturday);
    startSunday.setDate(endSaturday.getDate() - (weekCount * 7 - 1));

    let maxObservedMs = dailyGoalMs;
    byDate.forEach((agg) => {
      if (agg.totalMs > maxObservedMs) maxObservedMs = agg.totalMs;
    });
    const scaleMaxMs = Math.max(
      dailyGoalMs,
      Math.min(maxObservedMs, dailyGoalMs * 1.4),
    );

    const weeksArr: GridCell[][] = [];
    const labels: Array<{ weekIndex: number; label: string }> = [];
    let lastMonth = -1;

    const cursor = new Date(startSunday);
    for (let w = 0; w < weekCount; w++) {
      const col: GridCell[] = [];
      for (let d = 0; d < 7; d++) {
        const key = getLocalDateKey(cursor);
        const isFuture = cursor > today;
        const agg = byDate.get(key);
        const totalMs = !isFuture && agg ? agg.totalMs : 0;
        const count = !isFuture && agg ? agg.count : 0;

        if (d === 0) {
          const m = cursor.getMonth();
          if (m !== lastMonth) {
            labels.push({ weekIndex: w, label: MONTH_NAMES[m] });
            lastMonth = m;
          }
        }

        col.push({
          dateKey: key,
          totalMs,
          count,
          level: isFuture ? 0 : computeLevel(totalMs, scaleMaxMs),
          isToday: key === todayKey,
          isFuture,
        });
        cursor.setDate(cursor.getDate() + 1);
      }
      weeksArr.push(col);
    }

    return { weeks: weeksArr, monthLabels: labels };
  }, [byDate, dailyGoalMs, weekCount]);

  const showCellTooltip = (el: HTMLButtonElement, cell: GridCell) => {
    if (cell.isFuture || !containerRef.current) return;
    const containerRect = containerRef.current.getBoundingClientRect();
    const cellRect = el.getBoundingClientRect();
    setHovered({
      cell,
      x: cellRect.left - containerRect.left + cellRect.width / 2,
      y: cellRect.top - containerRect.top,
    });
  };

  const handleCellKeyDown = (
    e: React.KeyboardEvent<HTMLButtonElement>,
    wIdx: number,
    dIdx: number,
  ) => {
    let nextW = wIdx;
    let nextD = dIdx;
    if (e.key === 'ArrowRight') nextW += 1;
    else if (e.key === 'ArrowLeft') nextW -= 1;
    else if (e.key === 'ArrowDown') nextD += 1;
    else if (e.key === 'ArrowUp') nextD -= 1;
    else return;

    if (nextD < 0) {
      nextD = 6;
      nextW -= 1;
    } else if (nextD > 6) {
      nextD = 0;
      nextW += 1;
    }

    if (nextW < 0 || nextW >= weeks.length) return;
    const candidate = weeks[nextW]?.[nextD];
    if (!candidate || candidate.isFuture) return;
    e.preventDefault();
    const btn = cellRefs.current.get(candidate.dateKey);
    btn?.focus();
  };

  return (
    <div className="heatmap-wrapper" ref={containerRef}>
      <div className="heatmap-scroll">
        <div>
          <div className="heatmap-months" aria-hidden="true">
            <span className="heatmap-day-spacer" />
            <div className="heatmap-months-track">
              {monthLabels.map((m) => (
                <span
                  key={`${m.weekIndex}-${m.label}`}
                  className="heatmap-month-label"
                  style={{ left: `${(m.weekIndex / weekCount) * 100}%` }}
                >
                  {m.label}
                </span>
              ))}
            </div>
          </div>

          <div className="heatmap-body">
            <div className="heatmap-day-labels" aria-hidden="true">
              <span />
              <span>Mon</span>
              <span />
              <span>Wed</span>
              <span />
              <span>Fri</span>
              <span />
            </div>

            <div className="heatmap-grid" role="grid" aria-label="Study activity heatmap">
              {weeks.map((col, wIdx) => (
                <div key={wIdx} className="heatmap-week">
                  {col.map((cell, dIdx) => {
                    const isSelected = selectedDate === cell.dateKey;
                    return (
                      <button
                        key={cell.dateKey}
                        ref={(el) => {
                          if (el) cellRefs.current.set(cell.dateKey, el);
                          else cellRefs.current.delete(cell.dateKey);
                        }}
                        type="button"
                        disabled={cell.isFuture}
                        className={`heatmap-cell level-${cell.level} ${
                          cell.isToday ? 'is-today' : ''
                        } ${isSelected ? 'is-selected' : ''} ${
                          cell.isFuture ? 'is-future' : ''
                        }`}
                        onMouseEnter={(e) =>
                          showCellTooltip(e.currentTarget, cell)
                        }
                        onMouseLeave={() => setHovered(null)}
                        onFocus={(e) => showCellTooltip(e.currentTarget, cell)}
                        onBlur={() => setHovered(null)}
                        onKeyDown={(e) => handleCellKeyDown(e, wIdx, dIdx)}
                        onClick={() => {
                          if (!cell.isFuture) {
                            onSelectDate(isSelected ? null : cell.dateKey);
                          }
                        }}
                        aria-label={`${formatFullDate(cell.dateKey)}: ${formatMs(cell.totalMs, true)}`}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>

      <div className="heatmap-footer">
        <span>
          {selectedDate
            ? `Filtering: ${formatFullDate(selectedDate)}`
            : 'Click any day to open that day in History'}
        </span>
        <div className="heatmap-legend">
          <span>Less</span>
          {[0, 1, 2, 3, 4].map((lvl) => (
            <span
              key={lvl}
              className="heatmap-legend-cell"
              style={{ background: `var(--heat-${lvl})` }}
            />
          ))}
          <span>More</span>
        </div>
      </div>

      {hovered && (
        <div
          className="heatmap-tooltip num"
          style={{
            left: `${Math.min(Math.max(hovered.x, 90), 680)}px`,
            top: `${Math.max(hovered.y - 4, 8)}px`,
          }}
        >
          <strong>{formatFullDate(hovered.cell.dateKey)}</strong> ·{' '}
          {hovered.cell.totalMs > 0
            ? `${formatMs(hovered.cell.totalMs, true)} (${hovered.cell.count} session${hovered.cell.count === 1 ? '' : 's'})`
            : 'No sessions'}
        </div>
      )}
    </div>
  );
};

export default ContributionGraph;
