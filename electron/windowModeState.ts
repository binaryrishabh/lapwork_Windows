export type AppWindowMode = "full" | "mini" | "taskbar" | "tray";

export interface WindowModeSnapshot {
  mode: AppWindowMode;
  wasMaximized: boolean;
  transitionTarget: AppWindowMode | null;
  suppressMinimizeNext: boolean;
  suppressRestoreSideEffects: boolean;
  transitionSeq: number;
}

/**
 * Pure state machine coordinating main/mini/taskbar/tray transitions so
 * Win32 ShowWindow/minimize/restore events cannot re-entrantly overwrite flags,
 * re-open Mini-Window during Minimize-to-Taskbar, or lose pre-minimize
 * maximized state.
 */
export class WindowModeStateMachine {
  private mode: AppWindowMode = "full";
  private wasMaximized = false;
  private transitionTarget: AppWindowMode | null = null;
  private suppressMinimizeNext = false;
  private suppressRestoreSideEffects = false;
  private transitionSeq = 0;

  getSnapshot(): WindowModeSnapshot {
    return {
      mode: this.mode,
      wasMaximized: this.wasMaximized,
      transitionTarget: this.transitionTarget,
      suppressMinimizeNext: this.suppressMinimizeNext,
      suppressRestoreSideEffects: this.suppressRestoreSideEffects,
      transitionSeq: this.transitionSeq,
    };
  }

  getMode(): AppWindowMode {
    return this.mode;
  }

  wasMainMaximized(): boolean {
    return this.wasMaximized;
  }

  setInitialMaximized(maximized: boolean): void {
    this.wasMaximized = Boolean(maximized);
  }

  onMainMaximize(): void {
    this.wasMaximized = true;
  }

  onMainUnmaximize(options?: {
    isMinimized?: boolean;
    isVisible?: boolean;
  }): void {
    // Win32 clears WS_MAXIMIZE when minimizing; ignore spurious unmaximize while minimized/hidden.
    if (options?.isMinimized || options?.isVisible === false) {
      return;
    }
    this.wasMaximized = false;
  }

  captureMaximizedIfVisible(
    isVisible: boolean,
    isMinimized: boolean,
    isMaximized: boolean,
  ): void {
    if (isVisible && !isMinimized) {
      this.wasMaximized = Boolean(isMaximized);
    }
  }

  shouldIgnoreRestoreEvent(): boolean {
    return (
      this.suppressRestoreSideEffects ||
      this.transitionTarget === "full" ||
      this.transitionTarget === "taskbar"
    );
  }

  beginRestoreToFull(): { seq: number; shouldMaximize: boolean } {
    this.transitionSeq += 1;
    this.transitionTarget = "full";
    this.suppressMinimizeNext = false;
    this.suppressRestoreSideEffects = true;
    this.mode = "full";
    return {
      seq: this.transitionSeq,
      shouldMaximize: this.wasMaximized,
    };
  }

  beginEnterMini(options?: {
    isVisible?: boolean;
    isMinimized?: boolean;
    isMaximized?: boolean;
  }): { seq: number } {
    this.transitionSeq += 1;
    this.captureMaximizedIfVisible(
      Boolean(options?.isVisible),
      Boolean(options?.isMinimized),
      Boolean(options?.isMaximized),
    );
    this.transitionTarget = "mini";
    this.suppressMinimizeNext = false;
    this.suppressRestoreSideEffects = false;
    this.mode = "mini";
    return { seq: this.transitionSeq };
  }

  beginMinimizeToTaskbar(): { seq: number } {
    this.transitionSeq += 1;
    this.transitionTarget = "taskbar";
    this.suppressMinimizeNext = true;
    this.suppressRestoreSideEffects = true;
    this.mode = "taskbar";
    return { seq: this.transitionSeq };
  }

  beginHideToTray(options?: {
    isVisible?: boolean;
    isMinimized?: boolean;
    isMaximized?: boolean;
  }): { seq: number } {
    this.transitionSeq += 1;
    this.captureMaximizedIfVisible(
      Boolean(options?.isVisible),
      Boolean(options?.isMinimized),
      Boolean(options?.isMaximized),
    );
    this.transitionTarget = "tray";
    this.suppressMinimizeNext = false;
    this.suppressRestoreSideEffects = false;
    this.mode = "tray";
    return { seq: this.transitionSeq };
  }

  endTransition(seq: number): void {
    if (seq !== this.transitionSeq) return;
    this.transitionTarget = null;
    this.suppressRestoreSideEffects = false;
  }

  clearTaskbarMinimizeSuppression(seq: number): void {
    if (seq !== this.transitionSeq) return;
    this.suppressMinimizeNext = false;
    if (this.transitionTarget === "taskbar") {
      this.transitionTarget = null;
      this.suppressRestoreSideEffects = false;
    }
  }

  handleMinimizeEvent(options?: {
    isVisible?: boolean;
    isMinimized?: boolean;
    isMaximized?: boolean;
  }): "taskbar" | "ignore" | "enter-mini" {
    if (this.suppressMinimizeNext || this.transitionTarget === "taskbar") {
      this.suppressMinimizeNext = false;
      this.transitionTarget = null;
      this.suppressRestoreSideEffects = false;
      this.mode = "taskbar";
      return "taskbar";
    }
    if (this.transitionTarget === "tray" || this.transitionTarget === "mini") {
      return "ignore";
    }
    this.captureMaximizedIfVisible(
      Boolean(options?.isVisible),
      Boolean(options?.isMinimized),
      Boolean(options?.isMaximized),
    );
    return "enter-mini";
  }

  /**
   * Determines whether mainWindow needs the background SetAlwaysOnTop pulse
   * after show()+focus(): skip if already focused so interactive Mini->Full clicks
   * avoid gratuitous DWM WS_EX_TOPMOST thrashing, while voice/background wake still
   * raises above foreign apps when OS Focus Steal Prevention blocks focus().
   */
  shouldPulseTopmostForFocus(isFocusedAfterFocusCall: boolean): boolean {
    return !isFocusedAfterFocusCall;
  }
}
