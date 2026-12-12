import React from 'react';
import { IconSun, IconMoon } from './icons';

interface ThemeToggleProps {
  theme: 'dark' | 'light';
  onToggle: () => void;
  className?: string;
}

const ThemeToggle: React.FC<ThemeToggleProps> = ({
  theme,
  onToggle,
  className = 'rail-btn',
}) => {
  const isDark = theme === 'dark';

  return (
    <button
      type="button"
      onClick={onToggle}
      className={className}
      title={isDark ? 'Switch to Warm Paper (Light)' : 'Switch to Obsidian Focus (Dark)'}
      aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
    >
      {isDark ? <IconSun size={18} /> : <IconMoon size={18} />}
      <span className="rail-tooltip">
        {isDark ? 'Light mode' : 'Dark mode'}
      </span>
    </button>
  );
};

export default ThemeToggle;
