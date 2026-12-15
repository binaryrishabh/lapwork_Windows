// electron/preload.cjs
const { contextBridge, ipcRenderer } = require("electron");

function subscribeChannel(channel, callback) {
  const listener = (_event, data) => callback(data);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld("electronAPI", {
  getAppVersion: () => ipcRenderer.invoke("app:get-version"),
  getPlatform: () => process.platform,

  onGlobalShortcut: (callback) =>
    ipcRenderer.on("global-shortcut", (_event, key) => callback(key)),
  removeGlobalShortcutListener: () =>
    ipcRenderer.removeAllListeners("global-shortcut"),

  saveSession: (session) => ipcRenderer.invoke("db:save-session", session),
  upsertSession: (session) => ipcRenderer.invoke("db:upsert-session", session),
  getSessions: (includeDeleted = false) =>
    ipcRenderer.invoke("db:get-sessions", includeDeleted),
  deleteSession: (id) => ipcRenderer.invoke("db:delete-session", id),
  getSessionsByDate: (date) =>
    ipcRenderer.invoke("db:get-sessions-by-date", date),
  updateSession: (id, patch) =>
    ipcRenderer.invoke("db:update-session", id, patch),
  softDeleteSession: (id) =>
    ipcRenderer.invoke("db:soft-delete-session", id),
  markSessionsSynced: (ids) =>
    ipcRenderer.invoke("db:mark-sessions-synced", ids),
  getSettings: () => ipcRenderer.invoke("settings:get-all"),
  setSetting: (key, value) => ipcRenderer.invoke("settings:set", key, value),
  getChapters: () => ipcRenderer.invoke("chapters:get-all"),
  upsertChapter: (chapter) => ipcRenderer.invoke("chapters:upsert", chapter),
  saveChaptersBulk: (chapters) =>
    ipcRenderer.invoke("chapters:save-bulk", chapters),
  deleteChapter: (id) => ipcRenderer.invoke("chapters:delete", id),
  getTimerState: () => ipcRenderer.invoke("timer-state:get"),
  saveTimerState: (payload) => ipcRenderer.invoke("timer-state:save", payload),

  updateRunningState: (snapshotOrRunning, elapsedMs) =>
    ipcRenderer.send("update-running-state", snapshotOrRunning, elapsedMs),

  onBeforeClose: (callback) => ipcRenderer.on("before-close", () => callback()),
  removeBeforeCloseListener: () =>
    ipcRenderer.removeAllListeners("before-close"),
  confirmQuit: () => ipcRenderer.invoke("confirm-quit"),
  getIsRunning: () => ipcRenderer.invoke("get-is-running"),

  onGetStopwatchState: (callback) =>
    ipcRenderer.on("get-stopwatch-state", () => callback()),
  removeGetStopwatchStateListener: () =>
    ipcRenderer.removeAllListeners("get-stopwatch-state"),
  onStopwatchStateUpdate: (callback) =>
    ipcRenderer.on("stopwatch-state-update", (_event, data) => callback(data)),
  removeStopwatchStateListener: () =>
    ipcRenderer.removeAllListeners("stopwatch-state-update"),

  restoreMainWindow: () => ipcRenderer.invoke("restore-main-window"),
  minimizeMiniToTaskbar: () => ipcRenderer.invoke("mini-minimize-to-taskbar"),
  sendStopwatchCommand: (command) => ipcRenderer.send("mini-command", command),
  minimizeToTray: () => ipcRenderer.invoke("minimize-to-tray"),
  sendElapsedToMain: (elapsedMs) =>
    ipcRenderer.send("sync-elapsed-to-main", elapsedMs),

  onSyncElapsedFromMini: (callback) =>
    ipcRenderer.on("sync-elapsed-from-mini", (_event, elapsedMs) =>
      callback(elapsedMs),
    ),
  removeSyncElapsedFromMiniListener: () =>
    ipcRenderer.removeAllListeners("sync-elapsed-from-mini"),
  restoreMainWindowAndClose: () =>
    ipcRenderer.invoke("restore-main-window-and-close"),
  resizeMiniWindow: (width, height) =>
    ipcRenderer.invoke("resize-mini-window", width, height),

  sendDistractionWithName: (name) =>
    ipcRenderer.send("distraction-stop-with-name", name),
  onDistractionStopWithName: (callback) =>
    ipcRenderer.on("distraction-stop-with-name", (_event, name) =>
      callback(name),
    ),
  removeDistractionStopWithNameListener: () =>
    ipcRenderer.removeAllListeners("distraction-stop-with-name"),

  onWindowBlur: (callback) => ipcRenderer.on("window-blur", () => callback()),
  removeWindowBlurListener: () => ipcRenderer.removeAllListeners("window-blur"),
  onWindowFocus: (callback) => ipcRenderer.on("window-focus", () => callback()),
  removeWindowFocusListener: () =>
    ipcRenderer.removeAllListeners("window-focus"),
  focusMiniWindow: () => ipcRenderer.send("focus-mini-window"),
  setMiniMaxSize: (width, height) =>
    ipcRenderer.invoke("set-mini-max-size", width, height),
  setMiniMinSize: (width, height) =>
    ipcRenderer.invoke("set-mini-min-size", width, height),
  getMiniDockState: () => ipcRenderer.invoke("mini:get-dock-state"),
  setMiniDockExpanded: (expanded) =>
    ipcRenderer.invoke("mini:set-dock-expanded", expanded),
  setMiniDockWideClock: (wide) =>
    ipcRenderer.invoke("mini:set-dock-wide-clock", wide),
  toggleMiniDockMode: () => ipcRenderer.invoke("mini:toggle-dock-mode"),
  startMiniDrag: () => ipcRenderer.invoke("mini:drag-start"),
  moveMiniDrag: () => ipcRenderer.send("mini:drag-move"),
  endMiniDrag: () => ipcRenderer.invoke("mini:drag-end"),
  onMiniDockState: (callback) => subscribeChannel("mini:dock-state", callback),

  checkForUpdates: () => ipcRenderer.invoke("check-for-updates"),
  getUpdateState: () => ipcRenderer.invoke("get-update-state"),
  onUpdateChecking: (callback) =>
    subscribeChannel("update-checking", callback),
  onUpdateAvailable: (callback) =>
    subscribeChannel("update-available", callback),
  onUpdateProgress: (callback) =>
    subscribeChannel("update-progress", callback),
  onUpdateDownloaded: (callback) =>
    subscribeChannel("update-downloaded", callback),
  onUpdateNotAvailable: (callback) =>
    subscribeChannel("update-not-available", callback),
  onUpdateError: (callback) => subscribeChannel("update-error", callback),
  installUpdateAndRestart: () => ipcRenderer.send("install-update-and-restart"),
  downloadUpdate: () => ipcRenderer.send("download-update"),

  voiceStart: (options) => ipcRenderer.invoke("voice:start", options),
  voiceStop: () => ipcRenderer.invoke("voice:stop"),
  voiceStatus: () => ipcRenderer.invoke("voice:status"),
  onVoiceEvent: (callback) =>
    ipcRenderer.on("voice:event", (_event, data) => callback(data)),
  removeVoiceEventListener: () => ipcRenderer.removeAllListeners("voice:event"),
  onVoiceToggleRequest: (callback) =>
    ipcRenderer.on("voice:toggle-request", () => callback()),
  removeVoiceToggleRequestListener: () =>
    ipcRenderer.removeAllListeners("voice:toggle-request"),

  voiceGetModelStatus: () => ipcRenderer.invoke("voice:get-model-status"),
  voicePrepareModel: () => ipcRenderer.invoke("voice:prepare-model"),
  voiceDeleteModel: () => ipcRenderer.invoke("voice:delete-model"),
  onVoiceModelProgress: (callback) =>
    subscribeChannel("voice:model-progress", callback),
  voiceGetAllModelStatuses: () =>
    ipcRenderer.invoke("voice:get-all-model-statuses"),
  voicePrepareSilero: () => ipcRenderer.invoke("voice:prepare-silero"),
  voiceDeleteSilero: () => ipcRenderer.invoke("voice:delete-silero"),
  voicePrepareWhisper: () => ipcRenderer.invoke("voice:prepare-whisper"),
  voiceDeleteWhisper: () => ipcRenderer.invoke("voice:delete-whisper"),
  voicePrepareHybridRuntime: (options) =>
    ipcRenderer.invoke("voice:prepare-hybrid-runtime", options),
  voiceGetGeminiConfig: () => ipcRenderer.invoke("voice:get-gemini-config"),
  voiceSetGeminiConfig: (options) =>
    ipcRenderer.invoke("voice:set-gemini-config", options),
  voiceClearGeminiKey: () => ipcRenderer.invoke("voice:clear-gemini-key"),
  voiceGetApiKeyPool: () => ipcRenderer.invoke("voice:get-api-key-pool"),
  voiceAddApiKey: (options) => ipcRenderer.invoke("voice:add-api-key", options),
  voiceRemoveApiKey: (options) =>
    ipcRenderer.invoke("voice:remove-api-key", options),
  voiceResetKeyCooldowns: () =>
    ipcRenderer.invoke("voice:reset-key-cooldowns"),
  voiceTestGeminiKey: (options) =>
    ipcRenderer.invoke("voice:test-gemini-key", options),
  voiceGeminiInterpret: (req) =>
    ipcRenderer.invoke("voice:gemini-interpret", req),
  synthesizeNeuralTts: (req) => ipcRenderer.invoke("tts:synthesize-neural", req),

  presenceGetModelStatus: () =>
    ipcRenderer.invoke("presence:get-model-status"),
  presencePrepareModel: () => ipcRenderer.invoke("presence:prepare-model"),
  presenceDeleteModel: () => ipcRenderer.invoke("presence:delete-model"),
  onPresenceModelProgress: (callback) =>
    subscribeChannel("presence:model-progress", callback),
  appOpenMainFromPresencePause: () =>
    ipcRenderer.invoke("app:open-main-from-presence-pause"),

  appGetIdleNudgeConfig: () => ipcRenderer.invoke("app:get-idle-nudge-config"),
  appGetIdleNudgeStatus: () => ipcRenderer.invoke("app:get-idle-nudge-status"),
  getMiniNudgeState: () => ipcRenderer.invoke("idle-nudge-get-mini-state"),
  getMainNudgeState: () => ipcRenderer.invoke("idle-nudge-get-main-state"),
  getNudgeState: () => ipcRenderer.invoke("nudge:get-state"),
  setMainNudgeHover: (hovering) =>
    ipcRenderer.invoke("idle-nudge-set-main-hover", hovering),
  setNudgeSnoozeOpen: (open) =>
    ipcRenderer.invoke("nudge:set-snooze-open", open),
  focusNudgeWindow: () => ipcRenderer.invoke("nudge:focus-window"),
  appSetIdleNudgeConfig: (patch) =>
    ipcRenderer.invoke("app:set-idle-nudge-config", patch),
  snoozeIdleNudge: (minutes) =>
    ipcRenderer.invoke("idle-nudge-snooze", minutes),
  clearIdleNudgeSnooze: () => ipcRenderer.invoke("idle-nudge-clear-snooze"),
  dismissIdleNudge: (reason) =>
    ipcRenderer.invoke("idle-nudge-dismiss", reason),
  setIdleNudgeInteracting: (interacting) =>
    ipcRenderer.invoke("idle-nudge-set-interacting", interacting),
  resizeMiniForSnooze: (expanded) =>
    ipcRenderer.invoke("mini-resize-for-snooze", expanded),
  resizeMiniForPrompt: (expanded, extraHeight = 76) =>
    ipcRenderer.invoke("app:resize-mini-prompt", expanded, extraHeight),
  testIdleNudgeNow: () => ipcRenderer.invoke("idle-nudge-test"),
  onMiniNudgeState: (callback) =>
    subscribeChannel("mini-nudge-state", callback),
  onMainNudgeState: (callback) =>
    subscribeChannel("main-nudge-state", callback),
  onNudgeState: (callback) => subscribeChannel("nudge:state", callback),

  appGetLaunchMode: () => ipcRenderer.invoke("app:get-launch-mode"),
  appGetLoginItem: () => ipcRenderer.invoke("app:get-login-item"),
  appSetLoginItem: (enabled) =>
    ipcRenderer.invoke("app:set-login-item", enabled),
  appGetWakeStartup: () => ipcRenderer.invoke("app:get-wake-startup"),
  appSetWakeStartup: (enabled) =>
    ipcRenderer.invoke("app:set-wake-startup", enabled),
  appRevealFromVoice: () => ipcRenderer.invoke("app:reveal-from-voice"),
  appVoiceWakeActivate: () => ipcRenderer.invoke("app:voice-wake-activate"),
  voiceSetPowerSaveBlocker: (enabled) =>
    ipcRenderer.invoke("voice:set-power-save-blocker", enabled),
  appOpenMainFromVoice: () => ipcRenderer.invoke("app:open-main-from-voice"),
  appMinimizeFromVoice: () => ipcRenderer.invoke("app:minimize-from-voice"),
  onWindowVisibilityChanged: (callback) =>
    subscribeChannel("app:window-visibility-changed", callback),
  appSendWindowToBack: () => ipcRenderer.invoke("app:send-window-to-back"),
  appHideToTrayFromVoice: () =>
    ipcRenderer.invoke("app:hide-to-tray-from-voice"),
  appToggleMiniWindow: () => ipcRenderer.invoke("app:toggle-mini-window"),
  appSetMiniWindowMode: (enabled) =>
    ipcRenderer.invoke("app:set-mini-window-mode", enabled),
  appSetTitlebarTheme: (theme) =>
    ipcRenderer.invoke("app:set-titlebar-theme", theme),
  appGetCloseToTray: () => ipcRenderer.invoke("app:get-close-to-tray"),
  appSetCloseToTray: (enabled) =>
    ipcRenderer.invoke("app:set-close-to-tray", enabled),
  onPowerResume: (callback) => subscribeChannel("system:power-resume", callback),

  stagingTestConnection: () => ipcRenderer.invoke("staging:test-connection"),
  stagingPushDate: (dateIst) =>
    ipcRenderer.invoke("staging:push-date", dateIst),
  stagingGetStatus: () => ipcRenderer.invoke("staging:get-status"),
  stagingSaveSecret: (secret) =>
    ipcRenderer.invoke("staging:save-secret", secret),
  stagingHasSecret: () => ipcRenderer.invoke("staging:has-secret"),
  onStagingStatusUpdated: (callback) =>
    subscribeChannel("staging:status-updated", callback),

  dbGetMirrorBackupStatus: () =>
    ipcRenderer.invoke("db:get-mirror-backup-status"),
  dbMirrorBackupNow: () => ipcRenderer.invoke("db:mirror-backup-now"),
  dbOpenMirrorBackupFolder: () =>
    ipcRenderer.invoke("db:open-mirror-backup-folder"),
  dbChooseMirrorBackupDir: () =>
    ipcRenderer.invoke("db:choose-mirror-backup-dir"),
  dbRestoreFromMirrorDialog: () =>
    ipcRenderer.invoke("db:restore-from-mirror-dialog"),
  onMirrorBackupStatusUpdated: (callback) =>
    subscribeChannel("db:mirror-backup-status-updated", callback),
});
