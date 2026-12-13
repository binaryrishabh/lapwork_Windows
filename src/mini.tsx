import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/fonts.css';
import './styles/tokens.css';
import './mini.css';
import MiniStopwatch from './Components/MiniStopwatch';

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

const rootEl = document.getElementById('mini-root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <MiniStopwatch />
    </React.StrictMode>,
  );
}
