export const SETUP_BUNDLE_PREFIX = 'LAPWORK_CFG_V1:';

export const ALLOWED_BUNDLE_KEYS = [
  'sheets_webhook_url',
  'sheets_webhook_secret',
  'sheets_auto_sync',
  'firebase_config_json',
  'firebase_room_id',
  'firebase_sync_enabled',
  'weekday_goal_hours',
  'weekend_goal_hours',
  'voice_wake_word',
  'voice_tts_enabled',
  'custom_tags_json',
] as const;

const ALLOWED_KEY_SET = new Set<string>(ALLOWED_BUNDLE_KEYS);

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function decodeUtf8Base64(b64: string): string {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

export function exportSetupBundle(settings: Record<string, string>): string {
  const payload: Record<string, string> = {};
  for (const key of ALLOWED_BUNDLE_KEYS) {
    const val = settings[key];
    if (typeof val === 'string' && val.length > 0) {
      payload[key] = val;
    }
  }
  return `${SETUP_BUNDLE_PREFIX}${encodeUtf8Base64(JSON.stringify(payload))}`;
}

export function parseSetupBundle(raw: string): Record<string, string> | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed.startsWith(SETUP_BUNDLE_PREFIX)) {
    return null;
  }

  const encoded = trimmed.slice(SETUP_BUNDLE_PREFIX.length).trim();
  if (!encoded) return null;

  try {
    const json = decodeUtf8Base64(encoded);
    const parsed = JSON.parse(json) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }

    const sanitized: Record<string, string> = {};
    for (const [key, val] of Object.entries(parsed as Record<string, unknown>)) {
      if (ALLOWED_KEY_SET.has(key) && typeof val === 'string') {
        sanitized[key] = val;
      }
    }

    return sanitized;
  } catch {
    return null;
  }
}
