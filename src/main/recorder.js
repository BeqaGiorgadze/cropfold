'use strict';
// Screen recording. Three windows take part:
//  ink  covers the screen. Drawings live here, so they simply become part of the picture.
//       Clicks fall through it unless a drawing tool is in use.
//  bar  the controls. It also makes the video, and is hidden from the recording itself.
//  cam  the round camera picture. Part of the recording.
const { BrowserWindow, Menu, desktopCapturer, globalShortcut, ipcMain, powerSaveBlocker, screen, session } = require('electron');
const fsp = require('fs/promises');
const os = require('os');
const path = require('path');
const native = require('./native');
const objects = require('./objects');
const settings = require('./settings');

const isWin = process.platform === 'win32';
// Windows 10 2004 and later can leave a window out of recordings. Before that it would show as a black box.
const canHide = !isWin || +os.release().split('.')[2] >= 19041;
const SOLID = isWin ? 0.997 : 1; // see main.js: browsers pause pages under a fully solid window
const KEYS = { 'Alt+1': 'arrow', 'Alt+2': 'line', 'Alt+3': 'rect', 'Alt+4': 'ellipse', 'Alt+5': 'pen', 'Alt+6': 'marker', 'Alt+7': 'text', 'Alt+8': 'step', 'Alt+9': 'spot', 'Alt+0': null };
const SAVED = ['recMic', 'recMicId', 'recSound', 'recCamera', 'recCameraId'];

let r = null;      // the recording in progress
let app = null;    // { webPreferences, lockDown, physicalBounds, note, report, dir, name, changed, pick, done }
const RUNNING = ['recording', 'paused'];

const alive = (w) => w && !w.isDestroyed();
const live = () => !!r && RUNNING.includes(r.state);

function start(tools) {
  app = tools;
  tidy().catch(() => {});
  session.defaultSession.setDisplayMediaRequestHandler(async (req, answer) => {
    const mine = r;
    const sources = mine ? await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 0, height: 0 } }).catch(() => []) : [];
    const video = sources.find((s) => s.display_id === String(mine?.display.id)) || (screen.getAllDisplays().length === 1 ? sources[0] : null);
    if (!video) return answer({});
    answer({ video, ...(isWin && req.audioRequested ? { audio: 'loopback' } : {}) });
  });
}

/** Recordings nobody saved are kept for 30 days. */
async function tidy() {
  for (const n of await fsp.readdir(app.dir()).catch(() => [])) {
    const file = path.join(app.dir(), n), age = Date.now() - (await fsp.stat(file)).mtimeMs;
    if (age > 30 * 864e5 || n.endsWith('.part')) await fsp.rm(file, { force: true });
  }
}

/** Even sides for the video format, and not smaller than video chips accept. */
function shape(rect, phys) {
  const side = (at, size, min, all) => {
    size = Math.min(Math.max(Math.round(size), min), all); size -= size % 2;
    return [Math.max(0, Math.min(Math.round(at), all - size)), size];
  };
  const [x, w] = side(rect.x, rect.w, 160, phys.width), [y, h] = side(rect.y, rect.h, 120, phys.height);
  return { x, y, w, h };
}

const shared = { frame: false, transparent: true, resizable: false, skipTaskbar: true, hasShadow: false, alwaysOnTop: true, thickFrame: false, roundedCorners: false, show: false, minimizable: false, maximizable: false, fullscreenable: false };

async function open(display, rect, label, { go = false, cam = null } = {}) {
  if (r) return;
  const phys = app.physicalBounds(display), area = shape(rect, phys), k = phys.width / display.bounds.width;
  const mine = r = { state: 'setup', display, phys, area, k, label, tool: null, moved: null, go, spot: cam };
  const full = area.w >= phys.width - 1 && area.h >= phys.height - 1;
  app.note('record: setting up', `${area.w}x${area.h}`);

  const ink = r.ink = new BrowserWindow({ ...shared, ...display.bounds, enableLargerThanScreen: true, movable: false, title: 'Cropfold drawing', webPreferences: app.webPreferences });
  ink.setAlwaysOnTop(true, 'screen-saver');
  ink.setIgnoreMouseEvents(true);
  app.lockDown(ink);
  // Owned by the drawing window, so it always stays above it.
  const bar = r.bar = new BrowserWindow({ ...shared, width: 640, height: 100, parent: ink, title: 'Cropfold recording', webPreferences: app.webPreferences });
  bar.setAlwaysOnTop(true, 'screen-saver', 1);
  if (canHide) bar.setContentProtection(true);
  app.lockDown(bar);
  bar.on('moved', () => { if (mine === r) { const b = bar.getBounds(); r.moved = { x: b.x + b.width / 2, y: b.y + b.height }; } });
  for (const w of [ink, bar]) {
    w.on('close', (e) => { if (mine === r && !mine.closing) { e.preventDefault(); if (live()) stop(); else close(); } });
    w.webContents.on('render-process-gone', () => { if (mine !== r) return; app.note('record: a window crashed'); close(); app.report('The recording stopped', new Error('Something went wrong inside Cropfold. The recording could not be kept.')); });
  }
  await Promise.all([ink.loadURL('app://ui/ink.html'), bar.loadURL('app://ui/recbar.html')]);
  if (mine !== r) return;
  ink.setBounds(display.bounds);
  ink.webContents.send('ink', { do: 'setup', width: phys.width, height: phys.height, area, full });
  ink.showInactive();
  ink.setOpacity(SOLID);
  bar.webContents.send('rec', { do: 'setup', area, phys: { w: phys.width, h: phys.height }, fps: settings.all().recSmooth ? 60 : 30, style: settings.all().tool, isWin, ...choices() });
  if (settings.all().recCamera) camera(true);
  app.changed();
}
const choices = () => Object.fromEntries(SAVED.map((k) => [k, settings.all()[k]]));
const choose = (v) => settings.set(Object.fromEntries(Object.entries(v).filter(([k]) => SAVED.includes(k))));
const tell = (m) => { if (alive(r?.bar)) r.bar.webContents.send('rec', m); };
const draw = (m) => { if (alive(r?.ink)) r.ink.webContents.send('ink', m); };

/** The bar sits below the area, above it, or inside at the bottom when there is no room. */
function placeBar(w, h) {
  if (!alive(r?.bar)) return;
  const { display, area, k } = r, a = display.workArea, b = display.bounds;
  const cx = b.x + (area.x + area.w / 2) / k, top = b.y + area.y / k, low = b.y + (area.y + area.h) / k;
  let x = cx, y = low + 12 + h;
  if (y > a.y + a.height) y = top - 14;
  if (y - h < a.y) y = Math.min(low, a.y + a.height) - 18;
  if (r.moved) { x = r.moved.x; y = r.moved.y; }
  x = Math.max(a.x + 4, Math.min(x - w / 2, a.x + a.width - w - 4));
  r.bar.setBounds({ x: Math.round(x), y: Math.round(y - h), width: Math.ceil(w), height: Math.ceil(h) });
  if (!r.bar.isVisible()) { r.bar.showInactive(); if (canHide) r.bar.setContentProtection(true); }
}

function camera(on) {
  if (!r) return;
  if (!on) { if (alive(r.cam)) r.cam.destroy(); r.cam = null; return; }
  if (alive(r.cam)) { r.cam.webContents.send('cam', settings.all().recCameraId); return; }
  const { area, k, display } = r, size = Math.round(Math.max(96, Math.min(220, (area.h / k) * 0.36)));
  const cam = r.cam = new BrowserWindow({
    ...shared, width: size, height: size, parent: r.ink, title: 'Cropfold camera', webPreferences: app.webPreferences,
    x: Math.round(display.bounds.x + (r.spot?.x ?? area.x / k + 20)), y: Math.round(display.bounds.y + (r.spot?.y ?? (area.y + area.h) / k - size - 20)),
  });
  cam.setAlwaysOnTop(true, 'screen-saver');
  app.lockDown(cam);
  cam.loadURL('app://ui/cam.html').then(() => { if (alive(cam)) { cam.webContents.send('cam', settings.all().recCameraId); cam.showInactive(); } });
}

// ───────────────────────── steps

function begin() { // asking Windows for the screen needs a click, which this stands in for
  if (r?.state !== 'setup') return;
  r.state = 'starting';
  r.bar.webContents.executeJavaScript('begin()', true).catch((err) => app.note('record: could not begin', err?.message));
}
async function count() { // the bar has the picture and sound ready
  const mine = r;
  r.state = 'counting';
  for (let n = settings.all().recCountdown ? 3 : 0; n > 0; n--) {
    draw({ do: 'count', n }); tell({ do: 'count', n });
    await new Promise((ok) => setTimeout(ok, 1000));
    if (mine !== r || r.state !== 'counting') return;
  }
  draw({ do: 'count', n: 0 });
  await new Promise((ok) => setTimeout(ok, 120)); // let the number leave the screen
  if (mine === r && r.state === 'counting') tell({ do: 'go' });
}
function setTool(tool) {
  if (!live() || !alive(r.ink)) return;
  r.tool = r.tool === tool ? null : tool;
  r.ink.setIgnoreMouseEvents(!r.tool);
  r.ink.setOpacity(SOLID);
  if (r.tool) { r.ink.focus(); r.ink.webContents.focus(); } else if (r.ink.isFocused()) r.ink.blur();
  if (r.tool === 'spot') objects.warm(); else objects.rest();
  draw({ do: 'tool', tool: r.tool }); tell({ do: 'tool', tool: r.tool });
}
/** From a shortcut or the bar: the same one again puts the tool down. For the highlight it turns the light off. */
function pickTool(tool) {
  if (tool === 'spot' && r?.lit) { draw({ do: 'dark' }); if (r.tool === 'spot') setTool(null); return; }
  setTool(tool === r?.tool ? null : tool);
}
function stop() {
  if (!r) return Promise.resolve();
  if (!live()) { if (r.state !== 'finishing') close(); return Promise.resolve(); }
  const mine = r;
  if (r.tool) setTool(null);
  tell({ do: 'stop' });
  return new Promise((ok) => { mine.over = ok; });
}
/** The shortcut: starts, then stops. */
function toggle() { if (r?.state === 'setup') begin(); else stop(); }

function close() {
  const mine = r;
  if (!mine) return;
  mine.closing = true; r = null;
  for (const k of [...Object.keys(KEYS), ...Object.keys(MORE)]) globalShortcut.unregister(k);
  if (mine.awake != null) powerSaveBlocker.stop(mine.awake);
  objects.rest();
  for (const w of [mine.cam, mine.bar, mine.ink]) if (alive(w)) w.destroy();
  if (mine.out) dropFile(mine.out);
  mine.over?.();
  app.changed();
}
const MORE = { 'Alt+Shift+P': () => tell({ do: 'pause' }), 'Alt+Backspace': () => draw({ do: 'undo' }), 'Alt+Delete': () => draw({ do: 'clear' }) };
function bindKeys() {
  if (!live()) return;
  const add = (k, fn) => { try { if (!globalShortcut.isRegistered(k)) globalShortcut.register(k, fn); } catch { /* taken by another app: the buttons still work */ } };
  for (const [k, tool] of Object.entries(KEYS)) add(k, () => pickTool(tool));
  for (const [k, fn] of Object.entries(MORE)) add(k, fn);
}

// ───────────────────────── the video file, written as it is made

const queue = (out, fn) => (out.last = out.last.then(fn));
async function dropFile(out) { try { await out.last; } catch { /* already failing */ } await out.handle.close().catch(() => {}); await fsp.rm(out.part, { force: true }).catch(() => {}); }
const fromBar = (e) => (r && alive(r.bar) && r.bar.webContents === e.sender ? r : null);

ipcMain.handle('rec:open', async (e) => {
  const mine = fromBar(e); if (!mine) throw new Error('closed');
  if (mine.out) { const old = mine.out; mine.out = null; await dropFile(old); }
  await fsp.mkdir(app.dir(), { recursive: true });
  const file = path.join(app.dir(), `${app.name(mine.label)}.mp4`), part = `${file}.part`;
  const handle = await fsp.open(part, 'w');
  if (mine !== r) { await handle.close(); await fsp.rm(part, { force: true }); throw new Error('closed'); }
  mine.out = { file, part, handle, last: Promise.resolve() };
});
ipcMain.handle('rec:write', async (e, position, data) => {
  const out = fromBar(e)?.out; if (!out) throw new Error('closed');
  await queue(out, async () => { for (let done = 0; done < data.length;) done += (await out.handle.write(data, done, data.length - done, position + done)).bytesWritten; });
});
ipcMain.handle('rec:done', async (e, info) => {
  const mine = fromBar(e); if (!mine?.out) throw new Error('closed');
  const { file, part, handle, last } = mine.out;
  await last; await handle.close(); await fsp.rename(part, file);
  mine.out = null;
  app.note('record: finished', `${info.width}x${info.height}`, `${Math.round(info.duration)}s`, info.codec, `${info.missed} missed`);
  const { display } = mine;
  close();
  app.done({ file, display, ...info });
});

ipcMain.on('rec:do', (e, what, v) => {
  const mine = fromBar(e); if (!mine) return;
  if (what === 'size') placeBar(v.w, v.h);
  if (what === 'loaded' && mine.go) begin();
  if (what === 'begin') begin();
  if (what === 'close') { app.note('record: closed without a video'); close(); }
  if (what === 'area') { close(); app.pick(); }
  if (what === 'ready') { app.note('record: ready', v); count(); }
  if (what === 'back') { mine.state = 'setup'; app.note('record:', v); app.changed(); }
  if (what === 'state') {
    mine.state = v;
    if (v === 'recording' && mine.awake == null) mine.awake = powerSaveBlocker.start('prevent-display-sleep');
    if (v === 'recording' || v === 'paused') bindKeys();
    if (v === 'starting') { if (mine.tool) { mine.state = 'recording'; setTool(null); mine.state = 'starting'; } draw({ do: 'reset' }); }
    draw({ do: 'state', state: v });
    app.note('record:', v); app.changed();
  }
  if (what === 'fail') { app.note('record failed:', v); close(); app.report('The recording stopped', new Error(v)); }
  if (what === 'tool') pickTool(v);
  if (what === 'style') { settings.set({ tool: { ...settings.all().tool, ...v } }); draw({ do: 'style', ...v }); }
  if (what === 'undo' || what === 'clear') draw({ do: what });
  if (what === 'set') {
    choose(v);
    if ('recCamera' in v || 'recCameraId' in v) camera(settings.all().recCamera);
    tell({ do: 'choices', ...choices() });
  }
  if (what === 'menu') deviceMenu(mine.bar, v, () => { if (mine !== r) return; if (v.kind === 'camera') camera(true); tell({ do: 'choices', ...choices() }); });
});
ipcMain.on('cam:fail', (_e, why) => { if (r) { app.note('record: camera', why); settings.set({ recCamera: false }); camera(false); tell({ do: 'choices', ...choices(), say: 'The camera did not start. Another app may be using it, or Windows is blocking it.' }); } });

/** A menu of microphones or cameras. Picking one also turns it on. */
function deviceMenu(window, v, done) {
  const key = v.kind === 'mic' ? 'recMicId' : 'recCameraId', on = v.kind === 'mic' ? 'recMic' : 'recCamera', now = settings.all()[key];
  Menu.buildFromTemplate([{ id: '', label: 'Windows default' }, ...v.devices].map((d) => ({
    label: d.label, type: 'radio', checked: d.id === now, click: () => { settings.set({ [key]: d.id, [on]: true }); done(); },
  }))).popup({ window });
}

// ───────────────────────── drawing window

let windows = [], looked = 0, forgot = 0, asked = null;
ipcMain.on('ink:do', (e, what, v) => {
  if (!r || !alive(r.ink) || r.ink.webContents !== e.sender) return;
  if (what === 'tool') setTool(v);
  if (what === 'stop') stop();
  if (what === 'marks') { r.lit = v.lit; tell({ do: 'marks', ...v }); }
  if (what === 'probe' && r.tool === 'spot') {
    const now = Date.now(), x = Math.round(r.phys.x + v.x), y = Math.round(r.phys.y + v.y);
    if (now - looked > 400) { looked = now; try { windows = native.listWindows(); } catch { windows = []; } }
    const win = windows.find((w) => x >= w.x && y >= w.y && x < w.x + w.width && y < w.y + w.height);
    asked = null;
    if (!win?.hwnd) return draw({ do: 'objects', id: v.id, win: null, items: [] });
    if (now - forgot > 1500) { forgot = now; objects.forget(); } // pages scroll and change while recording
    asked = { id: v.id, win };
    objects.ask({ probe: v.id, hwnd: win.hwnd, x, y });
  }
});
/** Answers from objects.js, when no capture is open. */
function onObjects(m) {
  if (!r || !asked || asked.id !== m.id) return;
  const rel = (o) => ({ x: o.x - r.phys.x, y: o.y - r.phys.y });
  draw({ do: 'objects', id: m.id, win: { ...rel(asked.win), w: asked.win.width, h: asked.win.height }, items: m.items.map((i) => ({ ...i, ...rel(i) })) });
}

module.exports = { start, open, choices, choose, deviceMenu, toggle, stop, bindKeys, onObjects, busy: () => !!r, live, state: () => r?.state || '' };
