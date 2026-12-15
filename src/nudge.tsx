import React from 'react';
import ReactDOM from 'react-dom/client';
import './styles/fonts.css';
import './styles/tokens.css';
import './nudge.css';
import StandaloneIdleNudge from './Components/StandaloneIdleNudge';

function applyInitialNudgeTheme() {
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

applyInitialNudgeTheme();

const rootEl = document.getElementById('nudge-root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <StandaloneIdleNudge />
    </React.StrictMode>,
  );
}
