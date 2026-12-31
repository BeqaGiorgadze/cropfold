'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');
const on = (channel) => (fn) => ipcRenderer.on(channel, (_e, ...args) => fn(...args));

contextBridge.exposeInMainWorld('cropfold', {
  // overlay
  onShot: on('shot'),
  onReset: on('reset'),
  onShown: on('shown'),
  painted: (id) => ipcRenderer.send('overlay:painted', id),
  ready: (id) => ipcRenderer.send('overlay:ready', id),
  claim: () => ipcRenderer.send('overlay:claim'),
  cancel: () => ipcRenderer.send('overlay:cancel'),
  finish: (payload) => ipcRenderer.send('overlay:finish', payload),
  probe: (question) => ipcRenderer.send('overlay:probe', question),
  onObjects: on('objects'),
  copyText: (text) => ipcRenderer.invoke('copy-text', text),

  // settings
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  pickFolder: () => ipcRenderer.invoke('settings:pick-folder'),
  update: () => ipcRenderer.send('settings:update'),
  pauseHotkeys: (yes) => ipcRenderer.send('settings:pause-hotkeys', yes),
  onSettings: on('settings-changed'),

  // thumbnail + pin
  onThumb: on('thumb'),
  onThumbSaved: on('thumb-saved'),
  thumbAction: (action) => ipcRenderer.send('thumb:action', action),
  drag: () => ipcRenderer.send('thumb:drag'),
  onNews: on('news'),
  answerNews: (answer) => ipcRenderer.send('news:answer', answer),
  onPin: on('pin'),
  pinMove: (dx, dy) => ipcRenderer.send('pin:move', dx, dy),
  pinScale: (factor) => ipcRenderer.send('pin:scale', factor),
  pinAction: (action) => ipcRenderer.send('pin:action', action),
  pathOf: (f) => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
});
