import {
  normalizeVideoDurationSeconds,
  parseVideoLengthInput,
} from '../utils/videoLength';
import type {
  VoiceAppActionKind,
  VoiceAppTarget,
  VoiceCommand,
  VoiceSettingsTabTarget,
  VoiceStatsScope,
} from './voiceCommandParser';

export type GeminiVoiceCommandResult = VoiceCommand & {
  transcript?: string;
};

const DEVANAGARI_TITLE_MAP: Array<[RegExp, string]> = [
  [/लेक्चर/g, 'Lecture'],
  [/चैप्टर|अध्याय/g, 'Chapter'],
  [/सेशन/g, 'Session'],
  [/टॉपिक/g, 'Topic'],
  [/ये\s+वाला|यह\s+वाला|इसका\s+नाम|का\s+नाम|की\s+नाम|रख\s+दो|कर\s+दो|सेट\s+कर\s+दो|डाल\s+दो|बना\s+दो|नाम/g, ' '],
  [/आई/g, 'I'],
  [/ई/g, 'E'],
  [/एफ/g, 'F'],
  [/एच/g, 'H'],
  [/ए/g, 'A'],
  [/बी/g, 'B'],
  [/सी/g, 'C'],
  [/डी/g, 'D'],
  [/जी/g, 'G'],
];

/**
 * Deterministically strips stray Hindi/Hinglish/English command wrappers,
 * collapses duplicate structural prefixes ("Lecture Lecture 2013E"), and
 * compacts alphanumeric codes ("2013 e" -> "2013E") without losing digits.
 */
export function sanitizeVoiceTitle(rawTitle: string): string {
  let clean = (rawTitle || '').trim();
  if (!clean) return '';

  for (const [pattern, replacement] of DEVANAGARI_TITLE_MAP) {
    clean = clean.replace(pattern, ` ${replacement} `);
  }

  clean = clean
    .replace(/["""'.,!?;:|]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  // Strip repeated leading command wrapper phrases
  let changed = true;
  while (changed) {
    const next = clean
      .replace(
        /^(?:(?:lecture|lec|session)\s+ka\s+naam|iska\s+naam|session\s+name|change\s+(?:the\s+)?(?:name|title)\s+to|rename\s+(?:this\s+|the\s+)?(?:session\s+)?to|set\s+(?:the\s+)?title\s+to|title\s+to|the\s+session\s+to|ye\s+wala|yeh\s+wala|ka\s+naam|ki\s+naam|naam)\s+/i,
        '',
      )
      .trim();
    changed = next !== clean;
    clean = next;
  }

  // Strip repeated trailing Hindi/Hinglish/English filler phrases
  changed = true;
  while (changed) {
    const next = clean
      .replace(
        /\s+(?:set\s+kar\s+do|rakh\s+do|kar\s+do|daal\s+do|dal\s+do|bana\s+do|karo|rakhna|naam|please|now)$/i,
        '',
      )
      .trim();
    changed = next !== clean;
    clean = next;
  }

  // Collapse accidentally repeated structural prefixes ("Lecture Lecture 2013E" -> "Lecture 2013E")
  clean = clean.replace(
    /\b(lecture|lec|chapter|chap|session|part|unit|module)\s+\1\b/gi,
    (_m, word: string) =>
      word.charAt(0).toUpperCase() + word.slice(1).toLowerCase(),
  );

  // Normalize structural prefix capitalization when leading
  clean = clean.replace(
    /^(lecture|chapter|session|module|part|unit)\b/i,
    (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
  );

  // Compact digit + single trailing letter codes ("2013 e" -> "2013E", "101 f" -> "101F")
  clean = clean.replace(
    /\b(\d{1,5})\s*([a-zA-Z])(?=$|[\s,.;:!?)])/g,
    (_m, digits: string, letter: string) => `${digits}${letter.toUpperCase()}`,
  );

  return clean.replace(/\s+/g, ' ').trim();
}

function normalizeNavTarget(raw: unknown): VoiceAppTarget | null {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return null;
  if (clean === 'focus' || clean === 'stopwatch' || clean === 'timer' || clean === 'home') {
    return 'focus';
  }
  if (clean === 'history') return 'history';
  if (clean === 'analytics' || clean === 'stats' || clean === 'stat' || clean === 'starts') {
    return 'analytics';
  }
  if (clean === 'settings' || clean === 'setting') return 'settings';
  return null;
}

function normalizeSettingsTab(raw: unknown): VoiceSettingsTabTarget | undefined {
  const clean = String(raw || '').trim().toLowerCase();
  if (!clean) return undefined;
  if (clean === 'general') return 'general';
  if (clean === 'voice') return 'voice';
  if (clean === 'guard' || clean === 'focus-guard' || clean === 'focus_guard') {
    return 'guard';
  }
  if (clean === 'sync' || clean === 'data') return 'sync';
  if (clean === 'updates' || clean === 'update') return 'updates';
  return undefined;
}

function normalizeAppAction(raw: unknown): VoiceAppActionKind | null {
  const clean = String(raw || '').trim().toLowerCase();
  switch (clean) {
    case 'sync_now':
    case 'toggle_mini_window':
    case 'open_mini_window':
    case 'close_mini_window':
    case 'camera_guard_on':
    case 'camera_guard_off':
    case 'mute_tts':
    case 'unmute_tts':
      return clean;
    default:
      return null;
  }
}

function normalizeStatsScope(raw: unknown): VoiceStatsScope {
  const clean = String(raw || '').trim().toLowerCase();
  if (clean === 'week' || clean === 'weekly') return 'week';
  if (clean === 'streak') return 'streak';
  if (clean === 'active' || clean === 'current') return 'active';
  if (clean === 'chapter' || clean === 'topic_hours') return 'chapter';
  return 'today';
}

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

function isAllowedGeminiDiscardTranscript(transcript?: string): boolean {
  const clean = (transcript || '')
    .toLowerCase()
    .replace(/[.,!?;:"'()[\]{}]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return true;
  if (
    /\b(?:theek hai|thik hai|chhod do|chodo|rehne do|rahne do)\b/i.test(clean)
  ) {
    return false;
  }
  if (/\b(?:discard|delete|cancel)\b/i.test(clean)) {
    return true;
  }
  if (/(?:session|isko|timer).*(?:hata|hat[aeo]|khatam)/i.test(clean)) {
    return true;
  }
  return false;
}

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
  const lectureName = sanitizeVoiceTitle(rawTitle);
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
    case 'resume_last_session':
    case 'resume_last':
      return attachTranscript({ type: 'resume_last_session' });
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
    case 'set_tag': {
      const resolvedTag =
        subject || resolveCanonicalTagCode(rawTitle, availableTags);
      if (!resolvedTag) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      return attachTranscript({
        type: 'set_tag',
        subject: resolvedTag,
      });
    }
    case 'set_chapter': {
      const target: 'active' | 'last_saved' =
        obj.target === 'last_saved' || obj.target === 'last'
          ? 'last_saved'
          : 'active';
      const rawChap = obj.chapter;
      const chapter =
        rawChap === null || rawChap === 'null'
          ? null
          : typeof rawChap === 'string' && rawChap.trim()
            ? rawChap.trim()
            : null;
      return attachTranscript({
        type: 'set_chapter',
        chapter,
        ...(subject ? { subject } : {}),
        target,
      });
    }
    case 'mark_chapter_done': {
      const rawChap = obj.chapter;
      const chapter =
        rawChap === null || rawChap === 'null'
          ? null
          : typeof rawChap === 'string' && rawChap.trim()
            ? rawChap.trim()
            : null;
      const done = obj.done === undefined ? true : Boolean(obj.done);
      return attachTranscript({
        type: 'mark_chapter_done',
        chapter,
        ...(subject ? { subject } : {}),
        done,
      });
    }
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
    case 'set_video_length': {
      const target: 'active' | 'last_saved' =
        obj.target === 'last_saved' || obj.target === 'last'
          ? 'last_saved'
          : 'active';
      const rawSec =
        obj.durationSeconds !== undefined ? obj.durationSeconds : obj.seconds;
      let durationSeconds: number | null = null;

      if (
        rawSec === null ||
        rawSec === 0 ||
        obj.minutes === null ||
        obj.minutes === 0
      ) {
        durationSeconds = null;
      } else if (rawSec !== undefined) {
        if (typeof rawSec === 'string') {
          durationSeconds =
            parseVideoLengthInput(rawSec) ?? normalizeVideoDurationSeconds(rawSec);
        } else {
          durationSeconds = normalizeVideoDurationSeconds(rawSec);
        }
      } else if (obj.minutes !== undefined) {
        const mins = Number(obj.minutes);
        durationSeconds =
          Number.isFinite(mins) && mins > 0
            ? normalizeVideoDurationSeconds(mins * 60)
            : null;
      } else if (typeof obj.duration === 'string') {
        durationSeconds = parseVideoLengthInput(obj.duration);
      }

      const explicitlyCleared =
        rawSec === null ||
        rawSec === 0 ||
        obj.minutes === null ||
        obj.minutes === 0 ||
        rawSec === 'null';
      if (durationSeconds === null && !explicitlyCleared) {
        // Still allow explicit set_video_length clear when duration fields are omitted cleanly if clear action
        if (
          rawSec === undefined &&
          obj.minutes === undefined &&
          obj.duration === undefined
        ) {
          durationSeconds = null;
        }
      }
      return attachTranscript({
        type: 'set_video_length',
        durationSeconds,
        target,
      });
    }
    case 'discard':
    case 'delete':
    case 'delete_session': {
      if (!isAllowedGeminiDiscardTranscript(transcript)) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      return attachTranscript({ type: 'discard' });
    }
    case 'undo_discard':
    case 'undo':
      return attachTranscript({ type: 'undo_discard' });
    case 'total':
      return attachTranscript({ type: 'total' });
    case 'navigate': {
      const target = normalizeNavTarget(obj.target);
      if (!target) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      const settingsTab = normalizeSettingsTab(obj.settingsTab);
      return attachTranscript({
        type: 'navigate',
        target,
        ...(settingsTab ? { settingsTab } : {}),
      });
    }
    case 'set_theme': {
      const themeRaw = String(obj.theme || '').trim().toLowerCase();
      const theme =
        themeRaw === 'dark' || themeRaw === 'light' || themeRaw === 'toggle'
          ? themeRaw
          : null;
      if (!theme) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      return attachTranscript({ type: 'set_theme', theme });
    }
    case 'app_action': {
      const action = normalizeAppAction(obj.action);
      if (!action) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      return attachTranscript({ type: 'app_action', action });
    }
    case 'query_stats': {
      const scope = normalizeStatsScope(obj.scope);
      const rawChap = obj.chapter;
      const chapter =
        typeof rawChap === 'string' && rawChap.trim()
          ? rawChap.trim()
          : null;
      return attachTranscript({
        type: 'query_stats',
        scope,
        ...(scope === 'chapter' ? { chapter } : {}),
      });
    }
    case 'set_timer_mode': {
      const modeRaw = String(obj.timerMode || obj.mode || '')
        .trim()
        .toLowerCase();
      const presetRaw = String(obj.preset || '').trim().toLowerCase();
      const preset =
        presetRaw === 'classic' ||
        presetRaw === 'deep' ||
        presetRaw === 'ultradian' ||
        presetRaw === 'custom'
          ? presetRaw
          : undefined;
      const timerMode =
        modeRaw === 'stopwatch' || modeRaw === 'flowtime'
          ? 'stopwatch'
          : modeRaw === 'pomodoro' || preset !== undefined
            ? 'pomodoro'
            : null;
      if (!timerMode) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      const focusMinutes =
        typeof obj.focusMinutes === 'number' && Number.isFinite(obj.focusMinutes)
          ? Math.min(180, Math.max(5, Math.round(obj.focusMinutes)))
          : undefined;
      const shortBreakMinutes =
        typeof obj.shortBreakMinutes === 'number' &&
        Number.isFinite(obj.shortBreakMinutes)
          ? Math.min(45, Math.max(1, Math.round(obj.shortBreakMinutes)))
          : undefined;
      const longBreakMinutes =
        typeof obj.longBreakMinutes === 'number' &&
        Number.isFinite(obj.longBreakMinutes)
          ? Math.min(60, Math.max(5, Math.round(obj.longBreakMinutes)))
          : undefined;
      const roundsBeforeLong =
        typeof obj.roundsBeforeLong === 'number' &&
        Number.isFinite(obj.roundsBeforeLong)
          ? Math.min(8, Math.max(1, Math.round(obj.roundsBeforeLong)))
          : undefined;
      return attachTranscript({
        type: 'set_timer_mode',
        timerMode,
        ...(preset ? { preset } : {}),
        ...(focusMinutes !== undefined ? { focusMinutes } : {}),
        ...(shortBreakMinutes !== undefined ? { shortBreakMinutes } : {}),
        ...(longBreakMinutes !== undefined ? { longBreakMinutes } : {}),
        ...(roundsBeforeLong !== undefined ? { roundsBeforeLong } : {}),
        ...(typeof obj.autoStartBreak === 'boolean'
          ? { autoStartBreak: obj.autoStartBreak }
          : {}),
        ...(typeof obj.flowOvertimeEnabled === 'boolean'
          ? { flowOvertimeEnabled: obj.flowOvertimeEnabled }
          : {}),
      });
    }
    case 'break_control': {
      const actRaw = String(obj.action || '')
        .trim()
        .toLowerCase();
      const validActions = new Set([
        'save_and_take_break',
        'start_break',
        'pause_break',
        'resume_break',
        'extend_break',
        'skip_break',
        'break_status',
      ]);
      if (!validActions.has(actRaw)) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      const mins =
        typeof obj.minutes === 'number' && Number.isFinite(obj.minutes)
          ? Math.min(60, Math.max(1, Math.round(obj.minutes)))
          : undefined;
      return attachTranscript({
        type: 'break_control',
        action: actRaw as
          | 'save_and_take_break'
          | 'start_break'
          | 'pause_break'
          | 'resume_break'
          | 'extend_break'
          | 'skip_break'
          | 'break_status',
        ...(mins !== undefined ? { minutes: mins } : {}),
      });
    }
    case 'micro_break_control': {
      const actRaw = String(obj.action || '')
        .trim()
        .toLowerCase();
      const validActions = new Set([
        'enable',
        'disable',
        'start_now',
        'postpone',
        'skip',
      ]);
      if (!validActions.has(actRaw)) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      const intervalMinutes =
        typeof obj.intervalMinutes === 'number' &&
        [20, 25, 30, 45].includes(Math.round(obj.intervalMinutes))
          ? Math.round(obj.intervalMinutes)
          : undefined;
      const durationSeconds =
        typeof obj.durationSeconds === 'number' &&
        [20, 30, 60].includes(Math.round(obj.durationSeconds))
          ? Math.round(obj.durationSeconds)
          : undefined;
      const postponeMinutes =
        typeof obj.postponeMinutes === 'number' &&
        Number.isFinite(obj.postponeMinutes)
          ? Math.min(30, Math.max(1, Math.round(obj.postponeMinutes)))
          : undefined;
      return attachTranscript({
        type: 'micro_break_control',
        action: actRaw as 'enable' | 'disable' | 'start_now' | 'postpone' | 'skip',
        ...(intervalMinutes !== undefined ? { intervalMinutes } : {}),
        ...(durationSeconds !== undefined ? { durationSeconds } : {}),
        ...(postponeMinutes !== undefined ? { postponeMinutes } : {}),
      });
    }
    case 'set_daily_goal': {
      let mins: number | null = null;
      if (typeof obj.minutes === 'number' && Number.isFinite(obj.minutes)) {
        mins = Math.round(obj.minutes);
      } else if (typeof obj.hours === 'number' && Number.isFinite(obj.hours)) {
        mins = Math.round(obj.hours * 60);
      }
      if (mins === null || mins <= 0) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      return attachTranscript({
        type: 'set_daily_goal',
        minutes: Math.min(960, Math.max(15, mins)),
      });
    }
    case 'toggle_zen_mode': {
      const enabled: boolean | 'toggle' =
        obj.enabled === true || obj.enabled === 'true'
          ? true
          : obj.enabled === false || obj.enabled === 'false'
            ? false
            : 'toggle';
      return attachTranscript({ type: 'toggle_zen_mode', enabled });
    }
    case 'idle_nudge_control': {
      const actRaw = String(obj.action || '')
        .trim()
        .toLowerCase();
      if (actRaw !== 'enable' && actRaw !== 'disable' && actRaw !== 'snooze') {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      const mins =
        typeof obj.minutes === 'number' && Number.isFinite(obj.minutes)
          ? Math.min(120, Math.max(1, Math.round(obj.minutes)))
          : undefined;
      return attachTranscript({
        type: 'idle_nudge_control',
        action: actRaw,
        ...(actRaw === 'snooze' ? { minutes: mins ?? 30 } : {}),
      });
    }
    case 'set_tts_voice': {
      const rawVoice = String(obj.voice || '').trim();
      const validVoices = new Set([
        'hi-IN-SwaraNeural',
        'hi-IN-MadhurNeural',
        'en-IN-NeerjaNeural',
        'en-IN-PrabhatNeural',
      ]);
      const voice = validVoices.has(rawVoice)
        ? (rawVoice as
            | 'hi-IN-SwaraNeural'
            | 'hi-IN-MadhurNeural'
            | 'en-IN-NeerjaNeural'
            | 'en-IN-PrabhatNeural')
        : undefined;
      const rawLang = String(obj.language || '')
        .trim()
        .toLowerCase();
      const language =
        rawLang === 'auto' || rawLang === 'hindi' || rawLang === 'english'
          ? rawLang
          : undefined;
      if (!voice && !language) {
        return {
          type: 'ignored',
          reason: 'unrecognized',
          raw: transcript || rawJson,
          ...(transcript ? { transcript } : {}),
        };
      }
      return attachTranscript({
        type: 'set_tts_voice',
        ...(voice ? { voice } : {}),
        ...(language ? { language } : {}),
      });
    }
    case 'open_window':
      return attachTranscript({ type: 'open_window' });
    case 'minimize_window':
    case 'minimize':
      return attachTranscript({ type: 'minimize_window' });
    case 'send_to_back':
    case 'send_back':
    case 'send_window_to_back':
    case 'go_behind':
      return attachTranscript({ type: 'send_to_back' });
    case 'hide_window':
    case 'quit':
    case 'quit_app':
    case 'close':
    case 'close_window':
    case 'exit':
    case 'hide':
    case 'minimize_to_tray':
      return attachTranscript({ type: 'hide_window' });
    case 'push_staging_log': {
      const dateIst =
        typeof obj.dateIst === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateIst.trim())
          ? obj.dateIst.trim()
          : undefined;
      return attachTranscript({
        type: 'push_staging_log',
        ...(dateIst ? { dateIst } : {}),
      });
    }
    case 'sleep_voice':
      return attachTranscript({ type: 'sleep_voice' });
    case 'mic_off':
      return attachTranscript({ type: 'mic_off' });
    case 'none':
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
    let executable = parsed.filter((cmd) => cmd.type !== 'ignored');
    const cleanTx = transcript.toLowerCase();
    const looksLikeExplicitMinimizeOnly =
      /\bminimize\b/i.test(cleanTx) &&
      !/\b(?:to\s+tray|tray|quit|exit|band\s*karo|hide)\b/i.test(cleanTx) &&
      !/\b(?:mic|microphone|listening|mute|voice\s*off)\b/i.test(cleanTx) &&
      !/\bmini\s*window\b/i.test(cleanTx);
    const looksLikeQuitHide =
      (/\b(?:quit|exit|band\s*karo|hide)\b/i.test(cleanTx) ||
        /\bminimize\s+to\s+tray\b/i.test(cleanTx)) &&
      !/\b(?:mic|microphone|listening|mute|voice\s*off)\b/i.test(cleanTx) &&
      !/\bmini\s*window\b/i.test(cleanTx);
    if (looksLikeExplicitMinimizeOnly && executable.length > 0) {
      executable = executable.map((cmd) =>
        cmd.type === 'mic_off' || cmd.type === 'hide_window'
          ? { type: 'minimize_window', ...(transcript ? { transcript } : {}) }
          : cmd,
      );
    } else if (looksLikeQuitHide && executable.length > 0) {
      executable = executable.map((cmd) =>
        cmd.type === 'mic_off'
          ? { type: 'hide_window', ...(transcript ? { transcript } : {}) }
          : cmd,
      );
      if (
        executable.some((cmd) => cmd.type === 'discard') &&
        !executable.some((cmd) => cmd.type === 'hide_window')
      ) {
        executable = [
          ...executable.slice(0, MAX_CHAINED_ACTIONS - 1),
          { type: 'hide_window', ...(transcript ? { transcript } : {}) },
        ];
      }
    }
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

  let single = parseSingleActionObject(obj, transcript, availableTags, rawJson);
  const cleanSingleTx = transcript.toLowerCase();
  if (
    (single.type === 'mic_off' || single.type === 'hide_window') &&
    /\bminimize\b/i.test(cleanSingleTx) &&
    !/\b(?:to\s+tray|tray|quit|exit|band\s*karo|hide)\b/i.test(cleanSingleTx) &&
    !/\b(?:mic|microphone|listening|mute|voice\s*off)\b/i.test(cleanSingleTx) &&
    !/\bmini\s*window\b/i.test(cleanSingleTx)
  ) {
    single = { type: 'minimize_window', ...(transcript ? { transcript } : {}) };
  } else if (
    single.type === 'mic_off' &&
    (/\b(?:quit|exit|band\s*karo|hide)\b/i.test(cleanSingleTx) ||
      /\bminimize\s+to\s+tray\b/i.test(cleanSingleTx)) &&
    !/\b(?:mic|microphone|listening|mute|voice\s*off)\b/i.test(cleanSingleTx)
  ) {
    single = { type: 'hide_window', ...(transcript ? { transcript } : {}) };
  }
  if (
    single.type === 'discard' &&
    /\b(?:discard|delete(?:\s+(?:the|this))?\s+session)\b.*\b(?:and|&|then|aur)\b.*\b(?:quit|close|hide|minimize|band\s*karo)\b/i.test(
      cleanSingleTx,
    )
  ) {
    return {
      transcript,
      actions: [
        single,
        { type: 'hide_window', ...(transcript ? { transcript } : {}) },
      ],
    };
  }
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
    timerMode?: 'stopwatch' | 'pomodoro';
    focusPhase?: 'focus' | 'overtime';
    onBreak?: boolean;
    breakRemainingMinutes?: number;
  };
  tags: Array<{ code: string; label: string }>;
  subjectChapters?: string[];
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
    subjectChapters: params.subjectChapters,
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
