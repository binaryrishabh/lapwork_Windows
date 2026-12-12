import { describe, expect, test } from 'bun:test';
import {
  exportSetupBundle,
  parseSetupBundle,
  SETUP_BUNDLE_PREFIX,
} from '../configBundle';

describe('1-Click Setup Bundle (configBundle)', () => {
  test('1. Round-trip encode/decode preserves sync & preference keys including Unicode and JSON strings', () => {
    const inputSettings: Record<string, string> = {
      sheets_webhook_url: 'https://script.google.com/macros/s/demo/exec',
      sheets_webhook_secret: 'sec—✓-unicode-42',
      sheets_auto_sync: 'true',
      firebase_config_json: JSON.stringify({
        apiKey: 'AIzaTest123',
        projectId: 'lapwork-gate',
        appId: '1:123:web:abc',
      }),
      firebase_room_id: 'lw-AbCdEfGhIjKlMnOpQrStUvWx',
      firebase_sync_enabled: 'true',
      weekday_goal_hours: '5.5',
      weekend_goal_hours: '10',
      voice_wake_word: 'timer',
      voice_tts_enabled: 'true',
      custom_tags_json: JSON.stringify([
        { code: 'Py', label: 'Python', colorToken: 'subject-os', custom: true },
      ]),
      // Unlisted / internal keys must NOT be exported
      device_id: 'win-private-id',
      sheets_pending_dates: '["2026-12-12"]',
    };

    const bundle = exportSetupBundle(inputSettings);
    expect(bundle.startsWith(SETUP_BUNDLE_PREFIX)).toBe(true);

    const decoded = parseSetupBundle(bundle);
    expect(decoded).not.toBeNull();
    expect(decoded).toEqual({
      sheets_webhook_url: inputSettings.sheets_webhook_url,
      sheets_webhook_secret: inputSettings.sheets_webhook_secret,
      sheets_auto_sync: 'true',
      firebase_config_json: inputSettings.firebase_config_json,
      firebase_room_id: inputSettings.firebase_room_id,
      firebase_sync_enabled: 'true',
      weekday_goal_hours: '5.5',
      weekend_goal_hours: '10',
      voice_wake_word: 'timer',
      voice_tts_enabled: 'true',
      custom_tags_json: inputSettings.custom_tags_json,
    });
    expect(decoded?.device_id).toBeUndefined();
    expect(decoded?.sheets_pending_dates).toBeUndefined();
  });

  test('2. Rejects malformed inputs and strips unknown/injected keys on decode', () => {
    expect(parseSetupBundle('')).toBeNull();
    expect(parseSetupBundle('WRONG_PREFIX:abc')).toBeNull();
    expect(parseSetupBundle(`${SETUP_BUNDLE_PREFIX}!!!not-base64!!!`)).toBeNull();

    // Base64 of JSON array -> invalid
    const arrayB64 = btoa('["a","b"]');
    expect(parseSetupBundle(`${SETUP_BUNDLE_PREFIX}${arrayB64}`)).toBeNull();

    // Base64 containing an unknown/non-string key -> strips disallowed entries
    const mixedJson = JSON.stringify({
      voice_wake_word: 'timer',
      injected_evil_key: 'bad',
      weekday_goal_hours: 99, // non-string ignored
    });
    const mixedB64 = btoa(mixedJson);
    expect(parseSetupBundle(`${SETUP_BUNDLE_PREFIX}${mixedB64}`)).toEqual({
      voice_wake_word: 'timer',
    });
  });
});
