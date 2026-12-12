import React, { useEffect, useState } from 'react';
import { useTheme } from './hooks/useTheme';
import {
  DEFAULT_WEEKDAY_GOAL_HOURS,
  DEFAULT_WEEKEND_GOAL_HOURS,
  useStudyStore,
} from './store/useStudyStore';
import { formatMs } from './utils/formatTime';
import { showToast } from './Components/Toast';
import {
  IconCheck,
  IconDatabase,
  IconMic,
  IconMoon,
  IconSun,
  IconTarget,
} from './Components/icons';

function Settings() {
  const { theme, setTheme } = useTheme();
  const settings = useStudyStore((s) => s.settings);
  const sessions = useStudyStore((s) => s.sessions);
  const deviceId = useStudyStore((s) => s.deviceId);
  const setSetting = useStudyStore((s) => s.setSetting);

  const [weekdayGoal, setWeekdayGoal] = useState(
    settings.weekday_goal_hours ?? String(DEFAULT_WEEKDAY_GOAL_HOURS),
  );
  const [weekendGoal, setWeekendGoal] = useState(
    settings.weekend_goal_hours ?? String(DEFAULT_WEEKEND_GOAL_HOURS),
  );
  const [wakeWord, setWakeWord] = useState(
    settings.voice_wake_word ?? 'timer',
  );
  const [ttsEnabled, setTtsEnabled] = useState(
    settings.voice_tts_enabled === 'true',
  );
  const [sheetsUrl, setSheetsUrl] = useState(
    settings.sheets_webhook_url ?? '',
  );
  const [firebaseRoomId, setFirebaseRoomId] = useState(
    settings.firebase_room_id ?? '',
  );
  const [firebaseConfig, setFirebaseConfig] = useState(
    settings.firebase_config_json ?? '',
  );

  useEffect(() => {
    setWeekdayGoal(
      settings.weekday_goal_hours ?? String(DEFAULT_WEEKDAY_GOAL_HOURS),
    );
    setWeekendGoal(
      settings.weekend_goal_hours ?? String(DEFAULT_WEEKEND_GOAL_HOURS),
    );
    setWakeWord(settings.voice_wake_word ?? 'timer');
    setTtsEnabled(settings.voice_tts_enabled === 'true');
    setSheetsUrl(settings.sheets_webhook_url ?? '');
    setFirebaseRoomId(settings.firebase_room_id ?? '');
    setFirebaseConfig(settings.firebase_config_json ?? '');
  }, [settings]);

  const totalStudyMs = sessions.reduce(
    (sum, s) => sum + (s.deletedAt ? 0 : Math.max(0, s.totalMs)),
    0,
  );
  const isElectron =
    typeof window !== 'undefined' && typeof window.electronAPI !== 'undefined';

  const saveTargets = async (e: React.FormEvent) => {
    e.preventDefault();
    const wd = Math.min(24, Math.max(0.5, Number(weekdayGoal) || DEFAULT_WEEKDAY_GOAL_HOURS));
    const we = Math.min(24, Math.max(0.5, Number(weekendGoal) || DEFAULT_WEEKEND_GOAL_HOURS));
    await setSetting('weekday_goal_hours', String(wd));
    await setSetting('weekend_goal_hours', String(we));
    showToast('Study targets saved', 'success');
  };

  const saveVoiceConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    await setSetting('voice_wake_word', wakeWord.trim() || 'timer');
    await setSetting('voice_tts_enabled', String(ttsEnabled));
    showToast('Voice settings saved', 'success');
  };

  const saveCloudConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    await setSetting('sheets_webhook_url', sheetsUrl.trim());
    await setSetting('firebase_room_id', firebaseRoomId.trim());
    await setSetting('firebase_config_json', firebaseConfig.trim());
    showToast('Sync configuration saved to SQLite', 'success');
  };

  return (
    <div className="page-container settings-page">
      <header className="page-header">
        <div>
          <h1 className="page-title">Settings</h1>
          <p className="page-subtitle">
            Preferences, GATE daily study targets, and sync readiness
          </p>
        </div>
      </header>

      <div className="settings-grid">
        {/* Appearance */}
        <section className="surface-card settings-card">
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">Appearance</h2>
              <p className="card-subheading">
                Switch between Obsidian Focus and Warm Paper themes
              </p>
            </div>
          </div>

          <div className="theme-choice-grid">
            <button
              type="button"
              className={`theme-choice-btn ${theme === 'dark' ? 'active' : ''}`}
              onClick={() => setTheme('dark')}
            >
              <IconMoon size={16} />
              <div>
                <strong>Obsidian Focus</strong>
                <span>Deep slate dark mode</span>
              </div>
              {theme === 'dark' && <IconCheck size={15} className="choice-check" />}
            </button>

            <button
              type="button"
              className={`theme-choice-btn ${theme === 'light' ? 'active' : ''}`}
              onClick={() => setTheme('light')}
            >
              <IconSun size={16} />
              <div>
                <strong>Warm Paper</strong>
                <span>Crisp daylight mode</span>
              </div>
              {theme === 'light' && <IconCheck size={15} className="choice-check" />}
            </button>
          </div>
        </section>

        {/* Study Targets */}
        <form className="surface-card settings-card" onSubmit={saveTargets}>
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">
                <IconTarget size={16} style={{ color: 'var(--accent-running)' }} />{' '}
                Study Targets
              </h2>
              <p className="card-subheading">
                Powers Focus Clock progress and Analytics goal hit rate
              </p>
            </div>
          </div>

          <div className="settings-form-row two-col">
            <label className="settings-field">
              <span>Weekday Goal (hours)</span>
              <input
                type="number"
                min={0.5}
                max={24}
                step={0.5}
                className="input-field mono"
                value={weekdayGoal}
                onChange={(e) => setWeekdayGoal(e.target.value)}
              />
            </label>

            <label className="settings-field">
              <span>Weekend Goal (hours)</span>
              <input
                type="number"
                min={0.5}
                max={24}
                step={0.5}
                className="input-field mono"
                value={weekendGoal}
                onChange={(e) => setWeekendGoal(e.target.value)}
              />
            </label>
          </div>

          <div className="settings-actions">
            <button type="submit" className="btn btn-sm btn-running">
              Save Targets
            </button>
          </div>
        </form>

        {/* Voice Control */}
        <form className="surface-card settings-card" onSubmit={saveVoiceConfig}>
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">
                <IconMic size={16} style={{ color: 'var(--accent-primary)' }} />{' '}
                Voice Control (Step 5 Ready)
              </h2>
              <p className="card-subheading">
                Configure wake word and spoken confirmation behavior
              </p>
            </div>
            <span className="status-tag">Preview</span>
          </div>

          <div className="settings-form-row">
            <label className="settings-field">
              <span>Wake Word</span>
              <input
                type="text"
                className="input-field"
                value={wakeWord}
                onChange={(e) => setWakeWord(e.target.value)}
                placeholder="timer"
              />
            </label>

            <label className="settings-toggle-row">
              <div>
                <strong>Spoken TTS Readout</strong>
                <span>Confirm voice actions aloud (e.g. "Subtracted 15 minutes")</span>
              </div>
              <input
                type="checkbox"
                checked={ttsEnabled}
                onChange={(e) => setTtsEnabled(e.target.checked)}
              />
            </label>
          </div>

          <div className="settings-actions">
            <button type="submit" className="btn btn-sm btn-surface">
              Save Voice Config
            </button>
          </div>
        </form>

        {/* Cloud & Google Sheets Sync */}
        <form className="surface-card settings-card" onSubmit={saveCloudConfig}>
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">Cloud & Google Sheets Sync</h2>
              <p className="card-subheading">
                Stored locally in SQLite for Steps 3–4 webhook and Firebase sync
              </p>
            </div>
            <span
              className={`status-tag ${
                sheetsUrl.trim() || firebaseRoomId.trim() ? 'configured' : ''
              }`}
            >
              {sheetsUrl.trim() || firebaseRoomId.trim()
                ? 'Configured'
                : 'Not Configured'}
            </span>
          </div>

          <div className="settings-form-row">
            <label className="settings-field">
              <span>Google Sheets Apps Script Webhook URL (Step 3)</span>
              <input
                type="url"
                className="input-field mono"
                value={sheetsUrl}
                onChange={(e) => setSheetsUrl(e.target.value)}
                placeholder="https://script.google.com/macros/s/.../exec"
              />
            </label>

            <label className="settings-field">
              <span>Firebase Sync Room ID (Step 4)</span>
              <input
                type="text"
                className="input-field mono"
                value={firebaseRoomId}
                onChange={(e) => setFirebaseRoomId(e.target.value)}
                placeholder="gate-cse-2027-main"
              />
            </label>

            <label className="settings-field">
              <span>Firebase Config JSON (Optional)</span>
              <textarea
                rows={3}
                className="input-field mono"
                value={firebaseConfig}
                onChange={(e) => setFirebaseConfig(e.target.value)}
                placeholder='{"apiKey":"...","databaseURL":"..."}'
              />
            </label>
          </div>

          <div className="settings-actions">
            <button type="submit" className="btn btn-sm btn-surface">
              Save Sync Config
            </button>
          </div>
        </form>

        {/* Data Summary */}
        <section className="surface-card settings-card settings-full-span">
          <div className="settings-card-header">
            <div>
              <h2 className="card-heading">
                <IconDatabase size={16} /> Local Storage & Device Summary
              </h2>
              <p className="card-subheading">
                All existing sessions remain intact inside your local database
              </p>
            </div>
            <span className="status-tag configured">
              {isElectron ? 'SQLite Active' : 'Web Fallback'}
            </span>
          </div>

          <div className="data-summary-grid">
            <div className="data-summary-cell">
              <span>Saved Sessions</span>
              <strong className="mono">{sessions.length}</strong>
            </div>
            <div className="data-summary-cell">
              <span>Cumulative Study</span>
              <strong className="mono">{formatMs(totalStudyMs, true)}</strong>
            </div>
            <div className="data-summary-cell">
              <span>Device ID</span>
              <strong className="mono">{deviceId || 'initializing...'}</strong>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}

export default Settings;
