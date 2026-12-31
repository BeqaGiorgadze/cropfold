'use strict';
const { app } = require('electron');
const fs = require('fs');
const path = require('path');

const file = () => path.join(app.getPath('userData'), 'settings.json');

const defaults = () => ({
  hotkeyArea: 'PrintScreen',
  hotkeyAreaAlt: 'Alt+Q',
  hotkeyScreen: 'Control+PrintScreen',
  hotkeyRecord: 'Alt+Shift+R',
  instantCopy: false,
  showThumb: true,
  launchAtLogin: false,
  folder: app.getPath('desktop'), // where the Save button puts files
  recSound: true, recMic: false, recMicId: '', recCamera: false, recCameraId: '',
  recCountdown: true,
  recSmooth: false,  // 60 pictures a second instead of 30
  tool: { color: '#F5333F', size: 2 },
  lastArea: null,
  seenWelcome: false,
  ranVersion: '',    // to say so once after an update
});

/** The app was called Cropmark up to 0.3. Bring its settings and recent captures along, once. */
function moveIn() {
  const old = path.join(app.getPath('appData'), 'Cropmark'), here = app.getPath('userData');
  if (fs.existsSync(file()) || !fs.existsSync(path.join(old, 'settings.json'))) return false;
  try {
    fs.mkdirSync(here, { recursive: true });
    const shots = 'Recent captures';
    if (fs.existsSync(path.join(old, shots)) && !fs.existsSync(path.join(here, shots))) fs.cpSync(path.join(old, shots), path.join(here, shots), { recursive: true });
    fs.copyFileSync(path.join(old, 'settings.json'), file());
    return true;
  } catch (err) { console.error('Could not bring the Cropmark settings along', err); return false; }
}

let data = null;
function all() {
  if (!data) {
    let saved = {};
    try { saved = JSON.parse(fs.readFileSync(file(), 'utf8')); } catch { /* first run */ }
    data = { ...defaults(), ...saved };
    // 0.1 kept every capture in Pictures\Cropmark. Now only Save writes files, to the desktop.
    if (saved.folder === path.join(app.getPath('pictures'), 'Cropmark')) data.folder = defaults().folder;
  }
  return data;
}
let timer = null;
function flush() {
  clearTimeout(timer); timer = null;
  if (!data) return;
  try {
    fs.mkdirSync(path.dirname(file()), { recursive: true });
    fs.writeFileSync(file() + '.tmp', JSON.stringify(data, null, 2));
    fs.renameSync(file() + '.tmp', file());
  } catch (err) { console.error('Could not write settings', err); }
}
function set(patch) {
  Object.assign(all(), patch);
  clearTimeout(timer);
  timer = setTimeout(flush, 250);
  return data;
}
module.exports = { all, set, flush, moveIn };
