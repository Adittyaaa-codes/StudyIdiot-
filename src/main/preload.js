'use strict';

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('studyAPI', {
  getState: () => ipcRenderer.invoke('app:getState'),
  setWindowTitle: (title) => ipcRenderer.send('window:setTitle', title),
  toggleFullscreen: () => ipcRenderer.invoke('window:toggleFullscreen'),
  getFullscreen: () => ipcRenderer.invoke('window:getFullscreen'),

  startSession: (payload) => ipcRenderer.invoke('timer:start', payload),
  pauseSession: () => ipcRenderer.invoke('timer:pause'),
  resumeSession: () => ipcRenderer.invoke('timer:resume'),
  resetSession: () => ipcRenderer.invoke('timer:reset'),
  finishSession: () => ipcRenderer.invoke('timer:finish'),
  startQuickBreak: (breakMinutes) => ipcRenderer.invoke('timer:startQuickBreak', breakMinutes),
  endQuickBreak: () => ipcRenderer.invoke('timer:endQuickBreak'),
  resolveGap: (decision) => ipcRenderer.invoke('timer:resolveGap', decision),

  updateSettings: (settingsPatch) => ipcRenderer.invoke('settings:update', settingsPatch),
  addManualSession: (payload) => ipcRenderer.invoke('session:add', payload),
  updateManualSession: (payload) => ipcRenderer.invoke('session:update', payload),
  deleteSession: (sessionId) => ipcRenderer.invoke('session:delete', sessionId),
  exportCsv: () => ipcRenderer.invoke('history:exportCsv'),
  retrySave: () => ipcRenderer.invoke('storage:retrySave'),
  getDataLocation: () => ipcRenderer.invoke('storage:getDataLocation'),

  onStateUpdated: (handler) => {
    const listener = (_event, state) => handler(state);
    ipcRenderer.on('state:updated', listener);
    return () => ipcRenderer.removeListener('state:updated', listener);
  },
  onAlarmTrigger: (handler) => {
    const listener = (_event, payload) => handler(payload);
    ipcRenderer.on('alarm:trigger', listener);
    return () => ipcRenderer.removeListener('alarm:trigger', listener);
  },
  onFullscreenChanged: (handler) => {
    const listener = (_event, isFullscreen) => handler(isFullscreen);
    ipcRenderer.on('window:fullscreenChanged', listener);
    return () => ipcRenderer.removeListener('window:fullscreenChanged', listener);
  }
});
