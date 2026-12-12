import React from 'react';
import { formatHoursDecimal, formatMs } from '../utils/formatTime';
import { IconClock, IconFlame, IconTarget, IconBarChart } from './icons';

export interface AnalyticsSummary {
  totalMs: number;
  dailyAvgMs: number;
  bestDayMs: number;
  bestDayLabel: string;
  currentStreak: number;
  longestStreak: number;
  goalHitRate: number;
  goalDaysMet: number;
  totalPeriodDays: number;
}

interface StatsCardsProps {
  summary: AnalyticsSummary;
}

const StatsCards: React.FC<StatsCardsProps> = ({ summary }) => {
  const cards = [
    {
      label: 'Total Focus',
      value: formatHoursDecimal(summary.totalMs),
      sub: formatMs(summary.totalMs, true),
      icon: <IconClock size={16} />,
      accent: 'running',
    },
    {
      label: 'Daily Average',
      value: formatHoursDecimal(summary.dailyAvgMs),
      sub: `${summary.totalPeriodDays} day window`,
      icon: <IconBarChart size={16} />,
      accent: 'primary',
    },
    {
      label: 'Best Day',
      value: formatMs(summary.bestDayMs, true),
      sub: summary.bestDayLabel || 'No activity yet',
      icon: <IconTarget size={16} />,
      accent: 'paused',
    },
    {
      label: 'Streak',
      value: `${summary.currentStreak}d`,
      sub: `Best ${summary.longestStreak}d`,
      icon: <IconFlame size={16} />,
      accent: 'paused',
    },
    {
      label: 'Goal Hit Rate',
      value: `${summary.goalHitRate}%`,
      sub: `${summary.goalDaysMet} / ${summary.totalPeriodDays} days`,
      icon: <IconTarget size={16} />,
      accent: summary.goalHitRate >= 70 ? 'running' : 'idle',
    },
  ];

  return (
    <div className="analytics-kpi-grid">
      {cards.map((card) => (
        <div key={card.label} className="surface-card analytics-kpi-card">
          <div className="analytics-kpi-top">
            <span className="analytics-kpi-label">{card.label}</span>
            <span className={`analytics-kpi-icon accent-${card.accent}`}>
              {card.icon}
            </span>
          </div>
          <div className="analytics-kpi-value mono">{card.value}</div>
          <div className="analytics-kpi-sub">{card.sub}</div>
        </div>
      ))}
    </div>
  );
};

export default StatsCards;
