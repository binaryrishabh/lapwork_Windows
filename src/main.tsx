import React from 'react';
import ReactDOM from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import './styles/fonts.css';
import './styles/tokens.css';
import './App.css';
import App from './App';

function applyInitialTheme() {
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

applyInitialTheme();

const rootEl = document.getElementById('root');
if (rootEl) {
  ReactDOM.createRoot(rootEl).render(
    <React.StrictMode>
      <HashRouter>
        <App />
      </HashRouter>
    </React.StrictMode>,
  );
}
