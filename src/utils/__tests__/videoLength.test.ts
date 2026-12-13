import { describe, expect, test } from 'bun:test';
import {
  formatVideoLength,
  formatVideoLengthForSpeech,
  MAX_VIDEO_DURATION_SECONDS,
  parseVideoLengthInput,
} from '../videoLength';

describe('Lecture Video Length parsing & formatting', () => {
  test('parses natural durations, clock values, Hindi labels, and clear inputs cleanly', () => {
    expect(parseVideoLengthInput('1h 45m')).toBe(6300);
    expect(parseVideoLengthInput('1 hr 45 min')).toBe(6300);
    expect(parseVideoLengthInput('90m')).toBe(5400);
    expect(parseVideoLengthInput('90')).toBe(5400);
    expect(parseVideoLengthInput('1:45')).toBe(6300);
    expect(parseVideoLengthInput('1:45:30')).toBe(6330);
    expect(parseVideoLengthInput('45m 30s')).toBe(2730);
    expect(parseVideoLengthInput('2 hours 10 min')).toBe(7800);
    expect(parseVideoLengthInput('2 hours')).toBe(7200);
    expect(parseVideoLengthInput('1 घंटा 45 मिनट')).toBe(6300);

    // Clear / empty / zero / invalid
    expect(parseVideoLengthInput('0')).toBeNull();
    expect(parseVideoLengthInput('')).toBeNull();
    expect(parseVideoLengthInput('   ')).toBeNull();
    expect(parseVideoLengthInput('clear')).toBeNull();
    expect(parseVideoLengthInput('-15m')).toBeNull();
    expect(parseVideoLengthInput('1:99')).toBeNull();

    // Bounded to MAX_VIDEO_DURATION_SECONDS (24h)
    expect(parseVideoLengthInput('30h')).toBe(MAX_VIDEO_DURATION_SECONDS);
  });

  test('formats compact display & TTS labels cleanly', () => {
    expect(formatVideoLength(6300)).toBe('1h 45m');
    expect(formatVideoLength(2700)).toBe('45m');
    expect(formatVideoLength(7200)).toBe('2h');
    expect(formatVideoLength(2730)).toBe('45m 30s');
    expect(formatVideoLength(null)).toBe('');
    expect(formatVideoLength(0)).toBe('');

    expect(formatVideoLengthForSpeech(6300)).toBe('1 hour 45 minutes');
    expect(formatVideoLengthForSpeech(7200)).toBe('2 hours');
    expect(formatVideoLengthForSpeech(2700)).toBe('45 minutes');
  });
});
