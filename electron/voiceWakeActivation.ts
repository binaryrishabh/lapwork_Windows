export type VoiceWakeWindowMode = 'main' | 'mini';

export interface VoiceWakeActivationDecision {
  action: 'keep_mini' | 'reveal_main' | 'noop';
  mode: VoiceWakeWindowMode;
  revealedMini: boolean;
  revealedMain: boolean;
}

/**
 * Pure decision helper for voice wake activation:
 * - Case B: If Mini-Window is already visible, keep it topmost without popping Main.
 * - Case A: If both Main and Mini are hidden (Tray Standby / minimized), reveal Main.
 * - Otherwise Main is already visible.
 */
export function decideVoiceWakeWindowAction(state: {
  isMainVisible: boolean;
  isMiniVisible: boolean;
  isMainMinimized?: boolean;
}): VoiceWakeActivationDecision {
  if (state.isMiniVisible) {
    return {
      action: 'keep_mini',
      mode: 'mini',
      revealedMini: false,
      revealedMain: false,
    };
  }
  if (!state.isMainVisible || state.isMainMinimized) {
    return {
      action: 'reveal_main',
      mode: 'main',
      revealedMini: false,
      revealedMain: true,
    };
  }
  return {
    action: 'noop',
    mode: 'main',
    revealedMini: false,
    revealedMain: false,
  };
}
