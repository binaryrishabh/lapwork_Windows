import React from 'react';
import ReactDOM from 'react-dom/client';
import MiniStopwatch from './Components/MiniStopwatch';
import './styles/theme.css';
import './mini.css';

function applyInitialMiniTheme() {
  try {
    const stored = localStorage.getItem('lapwork-theme');
    if (stored === 'light' || stored === 'dark') {
      document.documentElement.setAttribute('data-theme', stored);
      return;
    }
    const prefersLight =
      window.matchMedia &&
      window.matchMedia('(prefers-color-scheme: light)').matches;
    document.documentElement.setAttribute(
      'data-theme',
      prefersLight ? 'light' : 'dark',
    );
  } catch {
    document.documentElement.setAttribute('data-theme', 'dark');
  }
}

applyInitialMiniTheme();

const root = ReactDOM.createRoot(document.getElementById('mini-root')!);
root.render(
  <React.StrictMode>
    <MiniStopwatch />
  </React.StrictMode>,
);
