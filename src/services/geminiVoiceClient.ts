import type { VoiceCommand } from './voiceCommandParser';

export type GeminiVoiceCommandResult = VoiceCommand & {
  transcript?: string;
};

function extractJsonObject(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced && fenced[1] ? fenced[1].trim() : trimmed;
  const firstBrace = candidate.indexOf('{');
  const lastBrace = candidate.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return candidate.slice(firstBrace, lastBrace + 1);
  }
  return candidate;
}

function resolveCanonicalTagCode(
  rawSubject: unknown,
  availableTags: ReadonlyArray<{ code: string; label?: string }>,
): string | undefined {
  if (typeof rawSubject !== 'string') return undefined;
  const needle = rawSubject.trim().toLowerCase();
  if (!needle) return undefined;

  for (const tag of availableTags) {
    if (tag.code.toLowerCase() === needle) return tag.code;
  }
  for (const tag of availableTags) {
    if (tag.label && tag.label.toLowerCase() === needle) return tag.code;
  }
  for (const tag of availableTags) {
    if (
      tag.label &&
      (tag.label.toLowerCase().includes(needle) ||
        needle.includes(tag.label.toLowerCase()))
    ) {
      return tag.code;
    }
  }
  return undefined;
}

function clampMinutes(val: unknown): number | null {
  const n = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(n)) return null;
  const rounded = Math.round(n);
  if (rounded < 1 || rounded > 720) return null;
  return rounded;
}

const MAX_CHAINED_ACTIONS = 4;

function parseSingleActionObject(
  obj: any,
  transcript: string,
  availableTags: ReadonlyArray<{ code: string; label?: string }>,
  rawJson: string,
): GeminiVoiceCommandResult {
  if (!obj || typeof obj !== 'object') {
    return {
      type: 'ignored',
      reason: 'unrecognized',
      raw: transcript || rawJson,
      ...(transcript ? { transcript } : {}),
    };
  }

  const intent = String(obj.intent || '').trim().toLowerCase();
  const rawTitle =
    typeof obj.title === 'string'
      ? obj.title
      : typeof obj.lectureName === 'string'
        ? obj.lectureName
        : '';
  const lectureName = rawTitle.trim();
  const rawTag = obj.tag !== undefined ? obj.tag : obj.subject;
  const subject =
    rawTag === null || rawTag === 'null'
      ? undefined
      : resolveCanonicalTagCode(rawTag, availableTags);
  const attachTranscript = <T extends VoiceCommand>(cmd: T): GeminiVoiceCommandResult =>
    transcript ? { ...cmd, transcript } : cmd;

  switch (intent) {
    case 'wake':
      return attachTranscript({ type: 'wake' });
    case 'start':
      return attachTranscript({
        type: 'start',
        lectureName,
        ...(subject ? { subject } : {}),
      });
    case 'pause':
      return attachTranscript({ type: 'pause' });
    case 'resume':
      return attachTranscript({ type: 'resume' });
    case 'add': {
      const minutes = clampMinutes(obj.minutes);
      if (minutes === null) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      return attachTranscript({ type: 'add', minutes });
    }
    case 'subtract': {
      const minutes = clampMinutes(obj.minutes);
      if (minutes === null) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      return attachTranscript({ type: 'subtract', minutes });
    }
    case 'save':
      return attachTranscript({ type: 'save' });
    case 'next':
      return attachTranscript({
        type: 'next',
        lectureName,
        ...(subject ? { subject } : {}),
      });
    case 'rename':
      if (!lectureName && !subject) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      return attachTranscript({
        type: 'rename',
        lectureName,
        ...(subject ? { subject } : {}),
      });
    case 'discard':
    case 'delete':
    case 'delete_session':
      return attachTranscript({ type: 'discard' });
    case 'undo_discard':
      return attachTranscript({ type: 'undo_discard' });
    case 'total':
      return attachTranscript({ type: 'total' });
    case 'open_window':
      return attachTranscript({ type: 'open_window' });
    case 'hide_window':
      return attachTranscript({ type: 'hide_window' });
    case 'sleep_voice':
      return attachTranscript({ type: 'sleep_voice' });
    case 'mic_off':
      return attachTranscript({ type: 'mic_off' });
    case 'ignored': {
      const reason =
        obj.reason === 'no-wake-word' ? 'no-wake-word' : 'unrecognized';
      return {
        type: 'ignored',
        reason,
        raw: transcript || rawJson,
        ...(transcript ? { transcript } : {}),
      };
    }
    default:
      return {
        type: 'ignored',
        reason: 'unrecognized',
        raw: transcript || rawJson,
        ...(transcript ? { transcript } : {}),
      };
  }
}

/**
 * Parses either a single-intent JSON object OR a chained multi-step response
 * (`{ transcript, actions: [...] }`, capped at 4 ordered actions).
 */
export function parseGeminiVoiceActions(
  rawJson: string,
  availableTags: ReadonlyArray<{ code: string; label?: string }>,
): { transcript: string; actions: VoiceCommand[] } {
  const jsonSlice = extractJsonObject(rawJson || '');
  if (!jsonSlice) {
    return {
      transcript: '',
      actions: [{ type: 'ignored', reason: 'unrecognized', raw: rawJson }],
    };
  }

  let obj: any;
  try {
    obj = JSON.parse(jsonSlice);
  } catch {
    return {
      transcript: '',
      actions: [{ type: 'ignored', reason: 'unrecognized', raw: rawJson }],
    };
  }

  if (!obj || typeof obj !== 'object') {
    return {
      transcript: '',
      actions: [{ type: 'ignored', reason: 'unrecognized', raw: rawJson }],
    };
  }

  const transcript =
    typeof obj.transcript === 'string' ? obj.transcript.trim() : '';

  if (Array.isArray(obj.actions)) {
    const parsed = obj.actions
      .slice(0, MAX_CHAINED_ACTIONS)
      .map((item: unknown) =>
        parseSingleActionObject(item, transcript, availableTags, rawJson),
      );
    const executable = parsed.filter((cmd) => cmd.type !== 'ignored');
    if (executable.length > 0) {
      return { transcript, actions: executable };
    }
    const firstIgnored = parsed[0] || {
      type: 'ignored' as const,
      reason: 'unrecognized' as const,
      raw: transcript || rawJson,
      ...(transcript ? { transcript } : {}),
    };
    return { transcript, actions: [firstIgnored] };
  }

  const single = parseSingleActionObject(obj, transcript, availableTags, rawJson);
  return { transcript, actions: [single] };
}

/**
 * Strictly validates Gemini Flash JSON responses against Lapwork's allowed intents
 * and user tags. Never throws on malformed or fenced output.
 */
export function parseGeminiVoiceResponse(
  rawJson: string,
  availableTags: ReadonlyArray<{ code: string; label?: string }>,
): GeminiVoiceCommandResult {
  const { transcript, actions } = parseGeminiVoiceActions(rawJson, availableTags);
  const first = actions[0] || {
    type: 'ignored' as const,
    reason: 'unrecognized' as const,
    raw: transcript || rawJson,
  };
  return transcript ? { ...first, transcript } : first;
}

export async function interpretWithGeminiBridge(params: {
  wavBase64: string;
  wakeWord: string;
  wakeStage: 'standby' | 'awake';
  activeTimer: {
    status: 'idle' | 'running' | 'paused';
    lectureName: string;
    subject: string;
    netMinutes: number;
  };
  tags: Array<{ code: string; label: string }>;
  canUndoDiscard?: boolean;
}) {
  if (
    typeof window === 'undefined' ||
    !window.electronAPI?.voiceGeminiInterpret
  ) {
    return {
      ok: false as const,
      errorCode: 'API_ERROR' as const,
      error: 'Electron Gemini bridge unavailable.',
    };
  }

  const res = await window.electronAPI.voiceGeminiInterpret({
    wavBase64: params.wavBase64,
    wakeWord: params.wakeWord,
    wakeStage: params.wakeStage,
    activeTimer: params.activeTimer,
    tags: params.tags,
    canUndoDiscard: params.canUndoDiscard,
  });

  if (!res.ok || !res.rawText) {
    return {
      ok: false as const,
      errorCode: res.errorCode || ('API_ERROR' as const),
      error: res.error || 'Gemini interpretation failed.',
    };
  }

  const parsed = parseGeminiVoiceActions(res.rawText, params.tags);
  const primary = parsed.actions[0];
  const command: GeminiVoiceCommandResult | undefined = primary
    ? parsed.transcript
      ? { ...primary, transcript: parsed.transcript }
      : primary
    : undefined;
  return {
    ok: true as const,
    command,
    commands: parsed.actions,
    transcript: parsed.transcript,
    latencyMs: res.latencyMs ?? 0,
  };
}
