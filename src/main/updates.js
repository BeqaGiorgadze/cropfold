'use strict';
// Keeps Cropfold current. New versions come from the GitHub releases of this
// repository. They download in the background, then a message offers Update now.
// Whoever picks Later is asked again the next day, and quitting installs it too.
const { app } = require('electron');

const EVERY = 3600e3, AGAIN = 24 * 3600e3; // look every hour; after Later, ask again in a day
let updater = null, note = () => {}, changed = () => {}, ready = () => {};
let state = { step: 'off', version: '' };  // off, waiting, idle, looking, loading, ready, failed

function set(step, version = state.version) {
  if (step === state.step && version === state.version) return;
  state = { step, version };
  note('update', step, version);
  changed();
}

function start(options) {
  ({ note, changed, ready } = options);
  if (process.platform !== 'win32' || !app.isPackaged) return;
  updater = require('electron-updater').autoUpdater;
  updater.autoDownload = true;
  updater.autoInstallOnAppQuit = true;
  updater.logger = null;
  updater.on('checking-for-update', () => set('looking', ''));
  updater.on('update-not-available', () => set('idle', ''));
  updater.on('update-available', (i) => set('loading', i.version));
  updater.on('update-downloaded', (i) => { set('ready', i.version); ready(i.version); });
  updater.on('error', (err) => { note('update error:', String(err?.message || err).split('\n')[0].slice(0, 200)); if (state.step !== 'ready') set('failed', ''); });
  set('waiting');
  setTimeout(look, 20000);
  setInterval(look, EVERY);
}

function look() {
  if (!updater || ['looking', 'loading', 'ready'].includes(state.step)) return;
  updater.checkForUpdates().catch(() => {}); // the error event has already noted it
}

/** Closes Cropfold, installs without any windows, and opens it again. */
function install() {
  if (state.step !== 'ready') return;
  note('update installing', state.version);
  updater.quitAndInstall(true, true);
}

let asking = null;
function later() {
  if (state.step !== 'ready') return;
  clearTimeout(asking);
  asking = setTimeout(() => ready(state.version), AGAIN);
}

module.exports = { start, look, install, later, state: () => state };
