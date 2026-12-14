import { describe, expect, test } from 'bun:test';
import { WindowModeStateMachine } from '../../../electron/windowModeState';

describe('WindowModeStateMachine (v3.8.2)', () => {
  test('1. Preserves wasMaximized across native minimize -> Mini -> restore to Full', () => {
    const sm = new WindowModeStateMachine();
    expect(sm.getMode()).toBe('full');
    sm.onMainMaximize();
    expect(sm.wasMainMaximized()).toBe(true);

    // Win32 fires spurious unmaximize once minimized/hidden: must NOT clear wasMaximized
    sm.onMainUnmaximize({ isMinimized: true, isVisible: false });
    expect(sm.wasMainMaximized()).toBe(true);

    // Native minimize event: mainWindow.isMinimized() is already true, isMaximized() is false
    expect(
      sm.handleMinimizeEvent({
        isVisible: false,
        isMinimized: true,
        isMaximized: false,
      }),
    ).toBe('enter-mini');
    const enter = sm.beginEnterMini({
      isVisible: false,
      isMinimized: true,
      isMaximized: false,
    });
    expect(sm.getMode()).toBe('mini');
    sm.endTransition(enter.seq);
    expect(sm.wasMainMaximized()).toBe(true);

    // Restore to full reads preserved wasMaximized and suppresses re-entrant restore() side effects
    const restore = sm.beginRestoreToFull();
    expect(restore.shouldMaximize).toBe(true);
    expect(sm.shouldIgnoreRestoreEvent()).toBe(true);
    expect(sm.getMode()).toBe('full');
    sm.endTransition(restore.seq);
    expect(sm.shouldIgnoreRestoreEvent()).toBe(false);
  });

  test('2. Guards minimizeMiniToTaskbar against synchronous restore() clearing minimize suppression', () => {
    const sm = new WindowModeStateMachine();
    sm.onMainMaximize();
    const enter = sm.beginEnterMini({
      isVisible: true,
      isMinimized: false,
      isMaximized: true,
    });
    sm.endTransition(enter.seq);

    // User clicks Minimize to Taskbar while mainWindow was previously hidden+minimized
    const tb = sm.beginMinimizeToTaskbar();
    expect(sm.getMode()).toBe('taskbar');

    // Synchronous showInactive() triggers Win32 on('restore') before minimize() runs:
    // MUST be ignored so suppressMinimizeNext stays intact!
    expect(sm.shouldIgnoreRestoreEvent()).toBe(true);

    // Next, mainWindow.minimize() fires synchronously: MUST resolve to 'taskbar', NOT 'enter-mini'
    expect(
      sm.handleMinimizeEvent({
        isVisible: true,
        isMinimized: true,
        isMaximized: false,
      }),
    ).toBe('taskbar');
    sm.endTransition(tb.seq);
    expect(sm.getMode()).toBe('taskbar');
    expect(sm.wasMainMaximized()).toBe(true);

    // Subsequent OS Taskbar icon click fires restore outside transition -> NOT ignored!
    expect(sm.shouldIgnoreRestoreEvent()).toBe(false);
    const restore = sm.beginRestoreToFull();
    expect(restore.shouldMaximize).toBe(true);
    sm.endTransition(restore.seq);
  });

  test('3. Ignores stale fallback timer clear after a newer transition starts', () => {
    const sm = new WindowModeStateMachine();
    const tb1 = sm.beginMinimizeToTaskbar();
    const restore = sm.beginRestoreToFull();
    expect(sm.getMode()).toBe('full');

    // Old 600ms taskbar guard timer firing late must NOT mutate newer 'full' transition
    sm.clearTaskbarMinimizeSuppression(tb1.seq);
    expect(sm.getSnapshot().transitionTarget).toBe('full');
    expect(sm.shouldIgnoreRestoreEvent()).toBe(true);

    sm.endTransition(restore.seq);
    expect(sm.shouldIgnoreRestoreEvent()).toBe(false);
  });

  test('4. Hide-to-tray ignores intermediate minimize events cleanly without corrupting maximized state', () => {
    const sm = new WindowModeStateMachine();
    sm.onMainMaximize();
    const tray = sm.beginHideToTray({
      isVisible: true,
      isMinimized: false,
      isMaximized: true,
    });
    expect(sm.getMode()).toBe('tray');
    expect(
      sm.handleMinimizeEvent({
        isVisible: false,
        isMinimized: true,
        isMaximized: false,
      }),
    ).toBe('ignore');
    sm.endTransition(tray.seq);
    expect(sm.wasMainMaximized()).toBe(true);
  });

  test('5. Topmost pulse runs only when OS focus() did not focus mainWindow', () => {
    const sm = new WindowModeStateMachine();
    expect(sm.shouldPulseTopmostForFocus(true)).toBe(false);
    expect(sm.shouldPulseTopmostForFocus(false)).toBe(true);
  });
});
