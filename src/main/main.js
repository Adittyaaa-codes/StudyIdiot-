'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, Menu, Notification, dialog, ipcMain, powerMonitor } = require('electron');

const logic = require('../shared/time-logic');
const { StudyStorage } = require('./storage');

const APP_USER_MODEL_ID = 'com.studyidiot.app';
app.setAppUserModelId(APP_USER_MODEL_ID);

const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
  return;
}

let mainWindow = null;
let storage = null;
let store = null;
let pendingGap = null;
let loadWarning = null;
let blockedOverwrite = false;
let saveError = null;
let lastNotificationNote = null;
let pomodoroNextRound = 1;
let forceClose = false;
let closingPromptOpen = false;
let monitorInterval = null;
let retrySaveInterval = null;
let lastPersistMs = 0;

function getIconPath() {
  return path.join(__dirname, '../../assets/icon.png');
}

function getWinIconPath() {
  return path.join(__dirname, '../../assets/icon.ico');
}

function getPublicState() {
  return {
    sessions: store.sessions,
    activeSession: store.activeSession,
    settings: store.settings,
    pomodoroNextRound,
    pendingGap,
    loadWarning,
    blockedOverwrite,
    saveError,
    lastNotificationNote,
    dataDir: storage.dataDir
  };
}

function broadcastState() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('state:updated', getPublicState());
  }
}

function showDesktopNotification(title, body) {
  try {
    if (Notification.isSupported()) {
      const notif = new Notification({
        title,
        body,
        icon: getIconPath()
      });
      notif.on('click', () => {
        if (mainWindow) {
          if (mainWindow.isMinimized()) mainWindow.restore();
          mainWindow.show();
          mainWindow.focus();
        }
      });
      notif.show();
    }
  } catch (_) {
    // Non-fatal if OS notification subsystem rejects
  }
}

function triggerAlarm(sound, reason) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('alarm:trigger', { sound, reason });
  }
}

function persistStore(forceImmediate = true) {
  const now = Date.now();
  if (!forceImmediate && now - lastPersistMs < 2000) {
    return { ok: true };
  }
  const result = storage.save(store);
  lastPersistMs = now;
  if (result.ok) {
    saveError = null;
    stopRetrySaveTimer();
  } else {
    saveError = result.error;
    startRetrySaveTimer();
  }
  return result;
}

function startRetrySaveTimer() {
  if (retrySaveInterval) return;
  retrySaveInterval = setInterval(() => {
    const result = storage.save(store);
    if (result.ok) {
      saveError = null;
      stopRetrySaveTimer();
      broadcastState();
    } else {
      saveError = result.error;
    }
  }, 5000);
}

function stopRetrySaveTimer() {
  if (retrySaveInterval) {
    clearInterval(retrySaveInterval);
    retrySaveInterval = null;
  }
}

function recordFocusSegments(activeSession, endMs) {
  if (!activeSession || activeSession.phase !== 'focus') {
    return { savedCount: 0, ignoredTooShort: false };
  }
  const segments = logic.finalizeActiveSegments(activeSession, endMs);
  const totalMs = logic.sumSegmentsMs(segments);
  if (totalMs < logic.MIN_SESSION_MS) {
    return { savedCount: 0, ignoredTooShort: true };
  }
  const records = logic.buildSavedSessionRecords({
    sourceSessionId: activeSession.sessionId,
    mode: activeSession.mode,
    subject: activeSession.subject,
    segments,
    source: 'timer'
  });
  const merged = logic.mergeSessionsWithoutDuplicates(
    store.sessions,
    records,
    store.recordedSourceIds
  );
  store.sessions = merged.sessions;
  store.recordedSourceIds = merged.recordedSourceIds;
  return { savedCount: merged.addedCount, ignoredTooShort: false };
}

function completeActiveSessionAt(completionMs) {
  const active = store.activeSession;
  if (!active) return;

  if (active.mode === 'timer') {
    recordFocusSegments(active, completionMs);
    store.activeSession = null;
    persistStore(true);
    showDesktopNotification(
      'StudyIdiot — Timer Complete',
      active.subject ? `Finished "${active.subject}".` : 'Your study countdown has ended.'
    );
    triggerAlarm(store.settings.alarmSound, 'timer-complete');
    broadcastState();
    return;
  }

  if (active.mode === 'pomodoro') {
    const pom = active.pomodoro || store.settings.pomodoro;
    if (active.phase === 'focus') {
      recordFocusSegments(active, completionMs);
      const isLongBreak = pom.round % pom.roundsBeforeLongBreak === 0;
      const breakMinutes = isLongBreak ? pom.longBreakMinutes : pom.shortBreakMinutes;
      const breakPhase = isLongBreak ? 'longBreak' : 'break';
      const now = Date.now();

      // Breaks start automatically
      store.activeSession = {
        sessionId: crypto.randomUUID(),
        mode: 'pomodoro',
        phase: breakPhase,
        status: 'running',
        subject: active.subject || '',
        targetDurationMs: breakMinutes * 60 * 1000,
        segments: [],
        currentRunStartMs: now,
        lastHeartbeatMs: now,
        startedAtMs: now,
        pomodoro: { ...pom }
      };
      persistStore(true);
      showDesktopNotification(
        `StudyIdiot — Focus Round ${pom.round} Complete`,
        `Starting ${isLongBreak ? 'long' : 'short'} break (${breakMinutes}m).`
      );
      triggerAlarm(store.settings.alarmSound, 'pomodoro-focus-complete');
      broadcastState();
      return;
    }

    // Break ended: next focus round waits for user to press Start
    const nextRound = active.phase === 'longBreak' ? 1 : (pom.round % pom.roundsBeforeLongBreak) + 1;
    pomodoroNextRound = nextRound;
    store.activeSession = null;
    persistStore(true);
    showDesktopNotification(
      'StudyIdiot — Break Complete',
      `Ready for Focus Round ${nextRound}. Press Start when ready.`
    );
    triggerAlarm(store.settings.alarmSound, 'pomodoro-break-complete');
    broadcastState();
  }
}

function completeQuickBreak(nowMs, notifyUser = true) {
  const active = store.activeSession;
  if (!active || !active.quickBreak) return;

  const breakEndMs = active.quickBreak.endsAtMs;
  const resumed = logic.endQuickBreak(active, breakEndMs);
  const gapInfo = logic.detectUnexpectedGap(resumed, nowMs);

  if (gapInfo.hasGap) {
    store.activeSession = resumed;
    pendingGap = gapInfo;
    persistStore(true);
    broadcastState();
    return;
  }

  resumed.lastHeartbeatMs = nowMs;
  store.activeSession = resumed;

  const targetEndMs = logic.computeTargetEndTimeMs(resumed);
  if (targetEndMs !== null && nowMs >= targetEndMs) {
    completeActiveSessionAt(targetEndMs);
    return;
  }

  persistStore(true);
  if (notifyUser) {
    showDesktopNotification(
      'StudyIdiot — Break Complete',
      'Resuming your study timer.'
    );
    triggerAlarm(store.settings.alarmSound, 'quick-break-complete');
  }
  broadcastState();
}

function checkTimerAndGaps() {
  if (!store || !store.activeSession) return;
  if (pendingGap) return;

  const active = store.activeSession;
  if (active.quickBreak) {
    const now = Date.now();
    if (now >= active.quickBreak.endsAtMs) {
      completeQuickBreak(now, true);
    } else {
      active.quickBreak.lastHeartbeatMs = now;
      persistStore(false);
    }
    return;
  }

  if (active.status !== 'running') return;

  const now = Date.now();
  const gapInfo = logic.detectUnexpectedGap(active, now);
  if (gapInfo.hasGap) {
    pendingGap = gapInfo;
    broadcastState();
    return;
  }

  const targetEndMs = logic.computeTargetEndTimeMs(active);
  if (targetEndMs !== null && now >= targetEndMs) {
    completeActiveSessionAt(targetEndMs);
    return;
  }

  // Continuous heartbeat save for crash recovery
  active.lastHeartbeatMs = now;
  persistStore(false);
}

function startMonitorLoop() {
  if (monitorInterval) clearInterval(monitorInterval);
  monitorInterval = setInterval(checkTimerAndGaps, 1000);
}

function createWindow() {
  Menu.setApplicationMenu(null);

  mainWindow = new BrowserWindow({
    width: 1080,
    height: 760,
    minWidth: 780,
    minHeight: 600,
    title: 'StudyIdiot',
    icon: getWinIconPath(),
    autoHideMenuBar: true,
    backgroundColor: '#0d111a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));

  mainWindow.on('enter-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:fullscreenChanged', true);
    }
  });

  mainWindow.on('leave-full-screen', () => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('window:fullscreenChanged', false);
    }
  });

  mainWindow.on('close', async (event) => {
    if (forceClose) return;
    if (!store || !store.activeSession) return;

    event.preventDefault();
    if (closingPromptOpen) return;
    closingPromptOpen = true;

    try {
      const active = store.activeSession;
      const now = Date.now();

      if (active.phase !== 'focus') {
        const { response } = await dialog.showMessageBox(mainWindow, {
          type: 'question',
          title: 'Break in Progress',
          message: 'A Pomodoro break is currently running.',
          detail: 'Breaks do not count as study time. Do you want to end the break and close StudyIdiot?',
          buttons: ['End Break & Close', 'Cancel'],
          defaultId: 1,
          cancelId: 1
        });
        if (response === 0) {
          store.activeSession = null;
          persistStore(true);
          forceClose = true;
          mainWindow.close();
        }
        return;
      }

      const elapsedMs = logic.computeActiveElapsedMs(active, now);
      const elapsedText = logic.formatDurationClock(elapsedMs, true);
      const underMinNote = elapsedMs < logic.MIN_SESSION_MS
        ? ' (Sessions under 1 minute are not saved.)'
        : '';

      const { response } = await dialog.showMessageBox(mainWindow, {
        type: 'question',
        title: 'Active Study Session',
        message: `You have an active study session (${elapsedText}).`,
        detail: `Do you want to save your progress before closing?${underMinNote}`,
        buttons: ['Save & Close', 'Discard', 'Cancel'],
        defaultId: 0,
        cancelId: 2
      });

      if (response === 0) {
        recordFocusSegments(active, now);
        store.activeSession = null;
        const res = persistStore(true);
        if (!res.ok) {
          await dialog.showMessageBox(mainWindow, {
            type: 'error',
            title: 'Save Failed',
            message: 'Could not save your study session to disk.',
            detail: `${res.error}\n\nYour session has been kept in memory so nothing is lost.`
          });
          broadcastState();
          return;
        }
        forceClose = true;
        mainWindow.close();
      } else if (response === 1) {
        store.activeSession = null;
        persistStore(true);
        forceClose = true;
        mainWindow.close();
      }
    } finally {
      closingPromptOpen = false;
    }
  });

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.on('second-instance', () => {
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  }
});

app.whenReady().then(() => {
  const dataDir = path.join(app.getPath('appData'), 'StudyIdiot');
  storage = new StudyStorage(dataDir);
  const loaded = storage.load();
  store = loaded.store;
  loadWarning = loaded.warning;
  blockedOverwrite = loaded.blockedOverwrite;

  if (store.activeSession && store.activeSession.quickBreak) {
    const now = Date.now();
    if (now < store.activeSession.quickBreak.endsAtMs) {
      store.activeSession.quickBreak.lastHeartbeatMs = now;
      persistStore(true);
    } else {
      completeQuickBreak(now, false);
    }
  } else if (store.activeSession && store.activeSession.status === 'running') {
    const now = Date.now();
    const gapInfo = logic.detectUnexpectedGap(store.activeSession, now);
    if (gapInfo.hasGap) {
      pendingGap = gapInfo;
    } else {
      const targetEndMs = logic.computeTargetEndTimeMs(store.activeSession);
      if (targetEndMs !== null && now >= targetEndMs) {
        completeActiveSessionAt(targetEndMs);
      } else {
        store.activeSession.lastHeartbeatMs = now;
        persistStore(true);
      }
    }
  }

  powerMonitor.on('suspend', () => {
    if (store && store.activeSession && store.activeSession.status === 'running' && !pendingGap) {
      store.activeSession.lastHeartbeatMs = Date.now();
      persistStore(true);
    }
  });

  powerMonitor.on('resume', () => {
    checkTimerAndGaps();
  });

  registerIpcHandlers();
  createWindow();
  startMonitorLoop();
});

app.on('window-all-closed', () => {
  if (monitorInterval) clearInterval(monitorInterval);
  stopRetrySaveTimer();
  app.quit();
});

function registerIpcHandlers() {
  ipcMain.handle('app:getState', () => {
    return getPublicState();
  });

  ipcMain.on('window:setTitle', (_event, title) => {
    if (mainWindow && !mainWindow.isDestroyed() && typeof title === 'string') {
      mainWindow.setTitle(title);
    }
  });

  ipcMain.handle('window:toggleFullscreen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    const next = !mainWindow.isFullScreen();
    mainWindow.setFullScreen(next);
    return next;
  });

  ipcMain.handle('window:getFullscreen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return false;
    return mainWindow.isFullScreen();
  });

  ipcMain.handle('timer:start', (_event, payload) => {
    const now = Date.now();
    pendingGap = null;
    const mode = payload && payload.mode ? payload.mode : 'timer';
    const subject = payload && typeof payload.subject === 'string' ? payload.subject.trim() : '';

    if (mode === 'timer') {
      const durationMs = Math.max(1000, Number(payload.durationMs) || 0);
      store.activeSession = {
        sessionId: crypto.randomUUID(),
        mode: 'timer',
        phase: 'focus',
        status: 'running',
        subject,
        targetDurationMs: durationMs,
        segments: [],
        currentRunStartMs: now,
        lastHeartbeatMs: now,
        startedAtMs: now
      };
    } else if (mode === 'pomodoro') {
      const pom = store.settings.pomodoro;
      store.activeSession = {
        sessionId: crypto.randomUUID(),
        mode: 'pomodoro',
        phase: 'focus',
        status: 'running',
        subject,
        targetDurationMs: pom.focusMinutes * 60 * 1000,
        segments: [],
        currentRunStartMs: now,
        lastHeartbeatMs: now,
        startedAtMs: now,
        pomodoro: {
          round: pomodoroNextRound,
          focusMinutes: pom.focusMinutes,
          shortBreakMinutes: pom.shortBreakMinutes,
          longBreakMinutes: pom.longBreakMinutes,
          roundsBeforeLongBreak: pom.roundsBeforeLongBreak
        }
      };
    } else {
      store.activeSession = {
        sessionId: crypto.randomUUID(),
        mode: 'stopwatch',
        phase: 'focus',
        status: 'running',
        subject,
        targetDurationMs: null,
        segments: [],
        currentRunStartMs: now,
        lastHeartbeatMs: now,
        startedAtMs: now
      };
    }

    persistStore(true);
    broadcastState();
    return getPublicState();
  });

  ipcMain.handle('timer:pause', () => {
    if (!store.activeSession || store.activeSession.status !== 'running') {
      return getPublicState();
    }
    store.activeSession = logic.pauseActiveSession(store.activeSession, Date.now());
    persistStore(true);
    broadcastState();
    return getPublicState();
  });

  ipcMain.handle('timer:resume', () => {
    if (!store.activeSession || store.activeSession.status !== 'paused') {
      return getPublicState();
    }
    store.activeSession = logic.resumeActiveSession(store.activeSession, Date.now());
    persistStore(true);
    broadcastState();
    return getPublicState();
  });

  ipcMain.handle('timer:reset', () => {
    pendingGap = null;
    if (store.activeSession && store.activeSession.mode === 'pomodoro') {
      pomodoroNextRound = 1;
    }
    store.activeSession = null;
    persistStore(true);
    broadcastState();
    return getPublicState();
  });

  ipcMain.handle('timer:finish', () => {
    if (!store.activeSession) {
      return { state: getPublicState(), savedCount: 0, ignoredTooShort: false };
    }
    const now = Date.now();
    const active = store.activeSession;
    let outcome = { savedCount: 0, ignoredTooShort: false };

    if (active.phase === 'focus') {
      outcome = recordFocusSegments(active, now);
    }
    if (active.mode === 'pomodoro') {
      pomodoroNextRound = 1;
    }
    pendingGap = null;
    store.activeSession = null;
    persistStore(true);
    broadcastState();
    return { state: getPublicState(), ...outcome };
  });

  ipcMain.handle('timer:startQuickBreak', (_event, breakMinutes) => {
    if (
      !store.activeSession ||
      store.activeSession.mode !== 'timer' ||
      store.activeSession.status !== 'running' ||
      store.activeSession.quickBreak
    ) {
      return getPublicState();
    }
    const mins = Number(breakMinutes);
    if (![5, 10, 15].includes(mins)) {
      return getPublicState();
    }
    store.activeSession = logic.startQuickBreak(store.activeSession, mins, Date.now());
    persistStore(true);
    broadcastState();
    return getPublicState();
  });

  ipcMain.handle('timer:endQuickBreak', () => {
    if (!store.activeSession || !store.activeSession.quickBreak) {
      return getPublicState();
    }
    store.activeSession = logic.endQuickBreak(store.activeSession, Date.now());
    persistStore(true);
    broadcastState();
    return getPublicState();
  });

  ipcMain.handle('timer:resolveGap', (_event, decision) => {
    if (!store.activeSession || !pendingGap) {
      pendingGap = null;
      broadcastState();
      return getPublicState();
    }
    const now = Date.now();
    const resolved = logic.resolveUnexpectedGap(store.activeSession, decision, now);
    pendingGap = null;
    store.activeSession = resolved;

    if (resolved && resolved.status === 'running') {
      const targetEndMs = logic.computeTargetEndTimeMs(resolved);
      if (targetEndMs !== null && now >= targetEndMs) {
        completeActiveSessionAt(targetEndMs);
        return getPublicState();
      }
    } else if (resolved && resolved.status === 'paused' && resolved.targetDurationMs > 0) {
      const elapsed = logic.computeActiveElapsedMs(resolved, now);
      if (elapsed >= resolved.targetDurationMs) {
        completeActiveSessionAt(resolved.lastHeartbeatMs || now);
        return getPublicState();
      }
    }

    persistStore(true);
    broadcastState();
    return getPublicState();
  });

  ipcMain.handle('settings:update', (_event, patch) => {
    if (!patch || typeof patch !== 'object') return getPublicState();
    if (patch.theme === 'light' || patch.theme === 'dark') {
      store.settings.theme = patch.theme;
    }
    if (typeof patch.alarmSound === 'string') {
      store.settings.alarmSound = patch.alarmSound;
    }
    if (patch.pomodoro && typeof patch.pomodoro === 'object') {
      const p = patch.pomodoro;
      store.settings.pomodoro = {
        focusMinutes: clampNumber(p.focusMinutes, 1, 180, store.settings.pomodoro.focusMinutes),
        shortBreakMinutes: clampNumber(p.shortBreakMinutes, 1, 60, store.settings.pomodoro.shortBreakMinutes),
        longBreakMinutes: clampNumber(p.longBreakMinutes, 1, 90, store.settings.pomodoro.longBreakMinutes),
        roundsBeforeLongBreak: clampNumber(p.roundsBeforeLongBreak, 1, 12, store.settings.pomodoro.roundsBeforeLongBreak)
      };
    }
    persistStore(true);
    broadcastState();
    return getPublicState();
  });

  ipcMain.handle('session:add', (_event, payload) => {
    const startMs = Number(payload.startMs);
    const endMs = Number(payload.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return { ok: false, error: 'End time must be after start time.' };
    }
    if (endMs - startMs < logic.MIN_SESSION_MS) {
      return { ok: false, error: 'Sessions under 1 minute are ignored.' };
    }
    const sourceSessionId = `manual-${crypto.randomUUID()}`;
    const records = logic.buildSavedSessionRecords({
      sourceSessionId,
      mode: payload.mode || 'manual',
      subject: payload.subject || '',
      segments: [{ startMs, endMs }],
      source: 'manual'
    });
    const merged = logic.mergeSessionsWithoutDuplicates(
      store.sessions,
      records,
      store.recordedSourceIds
    );
    store.sessions = merged.sessions;
    store.recordedSourceIds = merged.recordedSourceIds;
    const res = persistStore(true);
    broadcastState();
    return { ok: res.ok, error: res.error, state: getPublicState() };
  });

  ipcMain.handle('session:update', (_event, payload) => {
    const existingIdx = store.sessions.findIndex((s) => s.id === payload.id);
    if (existingIdx === -1) {
      return { ok: false, error: 'Session not found.' };
    }
    const startMs = Number(payload.startMs);
    const endMs = Number(payload.endMs);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
      return { ok: false, error: 'End time must be after start time.' };
    }
    if (endMs - startMs < logic.MIN_SESSION_MS) {
      return { ok: false, error: 'Sessions under 1 minute cannot be saved.' };
    }

    const oldSession = store.sessions[existingIdx];
    const remaining = store.sessions.filter((s) => s.id !== payload.id);
    const newSourceId = `edited-${crypto.randomUUID()}`;
    const records = logic.buildSavedSessionRecords({
      sourceSessionId: newSourceId,
      mode: payload.mode || oldSession.mode || 'manual',
      subject: payload.subject != null ? payload.subject : oldSession.subject,
      segments: [{ startMs, endMs }],
      source: oldSession.source || 'manual'
    });
    const merged = logic.mergeSessionsWithoutDuplicates(
      remaining,
      records,
      store.recordedSourceIds
    );
    store.sessions = merged.sessions;
    store.recordedSourceIds = merged.recordedSourceIds;
    const res = persistStore(true);
    broadcastState();
    return { ok: res.ok, error: res.error, state: getPublicState() };
  });

  ipcMain.handle('session:delete', (_event, sessionId) => {
    store.sessions = store.sessions.filter((s) => s.id !== sessionId);
    const res = persistStore(true);
    broadcastState();
    return { ok: res.ok, error: res.error, state: getPublicState() };
  });

  ipcMain.handle('history:exportCsv', async () => {
    if (!mainWindow || mainWindow.isDestroyed()) return { ok: false, canceled: true };
    const todayKey = logic.toLocalDateKey(Date.now());
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      title: 'Export Study History to CSV',
      defaultPath: `studyidiot-history-${todayKey}.csv`,
      filters: [{ name: 'CSV Files', extensions: ['csv'] }]
    });
    if (canceled || !filePath) {
      return { ok: false, canceled: true };
    }
    try {
      const csv = logic.sessionsToCsv(store.sessions);
      fs.writeFileSync(filePath, '\uFEFF' + csv, 'utf8');
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    }
  });

  ipcMain.handle('storage:retrySave', () => {
    const res = persistStore(true);
    broadcastState();
    return { ok: res.ok, error: res.error, state: getPublicState() };
  });

  ipcMain.handle('storage:getDataLocation', () => {
    return storage.dataDir;
  });
}

function clampNumber(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.round(n)));
}
