'use strict';
const {
  app, BrowserWindow, Tray, Menu, globalShortcut, ipcMain, screen, desktopCapturer,
  nativeImage, clipboard, ClipboardItem, shell, dialog, protocol, net, nativeTheme, powerMonitor,
} = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const { pathToFileURL } = require('url');
const native = require('./native');
const objects = require('./objects');
const settings = require('./settings');
const updates = require('./updates');

const ROOT = path.join(__dirname, '..', '..');
const UI = path.join(ROOT, 'src', 'ui');
const ASSETS = path.join(ROOT, 'assets');
const isWin = process.platform === 'win32';
const wantsCapture = (argv) => argv.includes('--capture');
const startedHidden = process.argv.includes('--hidden');

if (!app.requestSingleInstanceLock()) { app.quit(); return; }
app.setAppUserModelId('app.cropfold.desktop');
// Chromium pauses windows it believes nobody can see. The capture screens wait
// hidden and must wake at once, so none of that applies here.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

let tray = null;
let quitting = false;

// ───────────────────────── helpers

// A short activity log (times and steps only, never picture contents), so a
// missed shortcut can be traced. Tray menu → Copy problem report.
const activity = [];
function note(...parts) {
  activity.push(`${new Date().toISOString().slice(11, 23)} ${parts.join(' ')}`);
  if (activity.length > 300) activity.shift();
}
process.on('uncaughtException', (err) => { note('ERROR', err?.stack || err); console.error(err); });
process.on('unhandledRejection', (err) => { note('REJECTED', err?.stack || err); console.error(err); });

const webPreferences = {
  preload: path.join(ROOT, 'src', 'preload.js'),
  contextIsolation: true, sandbox: true, nodeIntegration: false,
  backgroundThrottling: false, spellcheck: false,
};

function lockDown(win) {
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
}

function isInside(parent, child) {
  const rel = path.relative(parent, child);
  return rel && !rel.startsWith('..') && !path.isAbsolute(rel);
}

const TYPES = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.html': 'text/html; charset=utf-8', '.css': 'text/css' };

// Everything is served from one origin so canvases can read the pictures back.
function servePages() {
  protocol.handle('app', async (req) => {
    const pathname = decodeURIComponent(new URL(req.url).pathname);
    const [, area, rest] = pathname.match(/^\/(assets|captures|thumbs)\/(.+)$/) || [];
    if (area === 'thumbs') return smallPicture(rest);
    const root = area === 'assets' ? ASSETS : area === 'captures' ? cacheDir() : UI;
    const file = path.join(root, rest || pathname);
    if (!isInside(root, file)) return new Response('', { status: 403 });
    try {
      const r = await net.fetch(pathToFileURL(file).toString());
      const headers = new Headers(r.headers), type = TYPES[path.extname(file).toLowerCase()];
      if (type) headers.set('content-type', type);
      // Lets Cut out use several processor cores.
      headers.set('cross-origin-opener-policy', 'same-origin');
      headers.set('cross-origin-embedder-policy', 'require-corp');
      headers.set('cross-origin-resource-policy', 'same-origin');
      return new Response(r.body, { status: r.status, headers });
    } catch { return new Response('', { status: 404 }); }
  });
}

async function smallPicture(name) {
  const dir = cacheDir(), file = path.join(dir, name);
  if (!isInside(dir, file)) return new Response('', { status: 403 });
  let img;
  try { img = await nativeImage.createThumbnailFromPath(file, { width: 256, height: 256 }); }
  catch { img = nativeImage.createFromPath(file); if (img.getSize().width > 256) img = img.resize({ width: 256 }); }
  return img.isEmpty() ? new Response('', { status: 404 }) : new Response(img.toPNG(), { headers: { 'content-type': 'image/png', 'cross-origin-resource-policy': 'same-origin' } });
}

const stamp = (d = new Date()) => {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
};

async function freshPath(dir, base, ext) {
  await fsp.mkdir(dir, { recursive: true });
  for (let i = 1; ; i++) {
    const p = path.join(dir, `${base}${i > 1 ? ` (${i})` : ''}.${ext}`);
    try { await fsp.access(p); } catch { return p; }
  }
}

function niceName(raw) {
  const s = String(raw || '').replace(/[^\p{L}\p{N} _-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
  return s ? s[0].toUpperCase() + s.slice(1) : 'Screenshot';
}

// Captures live in a private cache for recents, drag-out and "copy path".
// Nothing reaches the person's own folders until they press Save.
const cacheDir = () => path.join(app.getPath('userData'), 'Recent captures');
async function keep(buf, label) {
  const file = await freshPath(cacheDir(), `${niceName(label)} ${stamp()}`, 'png');
  await fsp.writeFile(file, buf);
  editor?.webContents.send('recents-changed');
  tidyCache().catch(() => {});
  return file;
}
async function saveTo(buf, name) {
  const file = await freshPath(settings.all().folder, name, 'png');
  await fsp.writeFile(file, buf);
  return file;
}
/** Keep the newest 30, and nothing older than a week. */
async function tidyCache() {
  const dir = cacheDir(), names = await fsp.readdir(dir).catch(() => []);
  const rows = await Promise.all(names.map(async (n) => ({ file: path.join(dir, n), time: (await fsp.stat(path.join(dir, n))).mtimeMs })));
  rows.sort((a, b) => b.time - a.time);
  const old = rows.filter((r, i) => i >= 30 || Date.now() - r.time > 7 * 864e5);
  await Promise.all(old.map((r) => fsp.rm(r.file, { force: true })));
}

async function copyImage(buf) {
  await clipboard.write([new ClipboardItem({ 'image/png': new Blob([buf], { type: 'image/png' }) })]);
}

function report(title, err) {
  console.error(title, err);
  dialog.showErrorBox(title, String(err?.message || err));
}

// ───────────────────────── capture overlays: one hidden window per display, kept warm

const overlays = new Map(); // display.id → { win, ready }
let session = null;         // { id, at, visible, windows }
let sessionId = 0;
let newsWaits = false;      // the update message steps aside during a capture

// A hair under solid. Browsers stop describing a page once a solid window covers
// them, and Alt needs that description. The eye cannot see the difference, and
// captures are cut from the frozen picture, not from this window.
const SOLID = isWin ? 0.997 : 1;

function physicalBounds(display) {
  if (isWin) return screen.dipToScreenRect(null, display.bounds);
  const f = display.scaleFactor, b = display.bounds;
  return { x: Math.round(b.x * f), y: Math.round(b.y * f), width: Math.round(b.width * f), height: Math.round(b.height * f) };
}

function placeOverlay(win, display) {
  win.setBounds(display.bounds);
  // Crossing to a screen with another scale factor can need a second pass.
  const b = win.getBounds();
  if (b.width !== display.bounds.width || b.height !== display.bounds.height || b.x !== display.bounds.x) win.setBounds(display.bounds);
}

function makeOverlay(display) {
  const win = new BrowserWindow({
    ...display.bounds, show: false, frame: false, resizable: false, movable: false, minimizable: false,
    maximizable: false, fullscreenable: false, skipTaskbar: true, hasShadow: false, thickFrame: false,
    roundedCorners: false, enableLargerThanScreen: true, backgroundColor: '#000000', title: 'Cropfold',
    webPreferences,
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  win.setMenu(null);
  lockDown(win);
  const entry = { win, display, ready: win.loadURL('app://ui/overlay.html') };
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); endCapture(); } });
  win.webContents.on('render-process-gone', () => { if (win.isDestroyed()) return; endCapture(); note('screen', display.id, 'crashed, replaced'); overlays.delete(display.id); win.destroy(); syncOverlays(); });
  placeOverlay(win, display);
  overlays.set(display.id, entry);
  return entry;
}

function syncOverlays() {
  const displays = screen.getAllDisplays();
  const ids = new Set(displays.map((d) => d.id));
  for (const [id, o] of overlays) if (!ids.has(id)) { overlays.delete(id); o.win.destroy(); }
  for (const d of displays) {
    const o = overlays.get(d.id);
    if (!o) makeOverlay(d);
    else { o.display = d; placeOverlay(o.win, d); }
  }
}

async function grabDisplay(display) {
  const phys = physicalBounds(display);
  if (native.available()) {
    try { return { data: native.grab(phys), width: phys.width, height: phys.height, phys }; }
    catch (err) { console.error('GDI capture failed, using the fallback', err); }
  }
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: phys.width, height: phys.height } });
  const src = sources.find((s) => s.display_id === String(display.id)) || sources[0];
  if (!src) throw new Error('Windows did not return a picture of this screen.');
  const { width, height } = src.thumbnail.getSize();
  return { data: src.thumbnail.toBitmap(), width, height, phys };
}

/** Every shortcut, tray click and button comes through here. A press must never be lost. */
function pressCapture(from) {
  if (session?.visible) { // already open: bring it back to the front in case something covered it
    note('press', from, 'already open');
    for (const o of overlays.values()) { o.win.setOpacity(SOLID); o.win.showInactive(); o.win.moveTop(); }
    overlays.get(session.active)?.win.focus();
    return;
  }
  if (session && Date.now() - session.at < 1200) { note('press', from, 'still opening'); return; }
  if (session) { note('press', from, 'last one got stuck, starting again'); replaceStuck(); endCapture(); }
  else note('press', from);
  startCapture();
}

/** Swap out capture screens that did not answer for fresh ones. */
function replaceStuck() {
  for (const [id, o] of overlays) if (session && o.painted !== session.id) {
    note('screen', id, 'did not answer, replaced');
    overlays.delete(id); o.win.destroy();
  }
}

async function startCapture(attempt = 1) {
  if (session) return;
  const id = ++sessionId;
  session = { id, at: Date.now(), visible: false, windows: [] };
  const took = () => `${Date.now() - session?.at}ms`;
  try {
    hideThumb();
    if (news?.isVisible()) { news.hide(); newsWaits = true; }
    syncOverlays();
    const entries = [...overlays.values()];
    const shots = await Promise.all(entries.map((o) => grabDisplay(o.display)));
    let windows = [];
    try { windows = native.listWindows(); } catch (err) { console.error('Window list failed', err); }
    session.windows = windows;
    objects.warm();
    note('grabbed', entries.map((o, i) => `${shots[i].width}x${shots[i].height}`).join(' + '), took());
    await Promise.race([Promise.all(entries.map((o) => o.ready)), new Promise((ok) => setTimeout(ok, 3000))]);
    if (session?.id !== id) return;
    const s = settings.all();
    const cursor = screen.getCursorScreenPoint();
    const active = screen.getDisplayNearestPoint(cursor).id;
    session.active = active;
    // The screen under the pointer goes first; the others follow a moment later.
    const order = entries.map((_, i) => i).sort((a, b) => (entries[b].display.id === active) - (entries[a].display.id === active));
    order.forEach((i) => {
      const o = entries[i];
      const { phys, ...shot } = shots[i];
      o.win.webContents.send('shot', {
        id, ...shot,
        active: o.display.id === active,
        cursor: { x: cursor.x - o.display.bounds.x, y: cursor.y - o.display.bounds.y },
        windows: windows.map((w, index) => ({ index, x: w.x - phys.x, y: w.y - phys.y, width: w.width, height: w.height })),
        lastArea: s.lastArea?.display === o.display.id ? s.lastArea.rect : null,
        instantCopy: s.instantCopy, look: s.look, tool: s.tool,
      });
    });
    // No answer: replace the screen and take the picture again, without needing another press.
    setTimeout(() => {
      if (session?.id !== id || session.visible) return;
      replaceStuck(); endCapture();
      if (attempt < 3) startCapture(attempt + 1); else note('gave up after', attempt, 'tries');
    }, attempt === 1 ? 1500 : 4000);
  } catch (err) {
    session = null;
    note('capture failed:', err?.message || err);
    report('Cropfold could not capture the screen', err);
  }
}

const entryFor = (wc) => [...overlays.values()].find((o) => o.win.webContents === wc);

ipcMain.on('overlay:painted', (e, id) => {
  const o = entryFor(e.sender);
  if (!o || session?.id !== id) return;
  o.painted = id;
  o.win.setOpacity(0);           // let the frozen frame land first, then reveal: no flash
  o.win.showInactive();
  o.win.moveTop();
  e.sender.send('shown', id);
  // "ready" is only a nicety. Show it regardless if it is late.
  setTimeout(() => reveal(o, id, 'without waiting'), 120);
});
ipcMain.on('overlay:ready', (e, id) => { const o = entryFor(e.sender); if (o) reveal(o, id, ''); });

function reveal(o, id, how) {
  if (session?.id !== id || o.revealed === id || o.win.isDestroyed()) return;
  o.revealed = id;
  o.win.setOpacity(SOLID);
  if (o.display.id !== session.active) return;
  session.visible = true;
  o.win.focus(); o.win.webContents.focus();
  note('open after', `${Date.now() - session.at}ms`, how);
}
ipcMain.on('overlay:claim', (e) => { // selection started here: clear it on the other screens
  for (const o of overlays.values()) if (o.win.webContents !== e.sender) o.win.webContents.send('reset', true);
  entryFor(e.sender)?.win.focus();
});
ipcMain.on('overlay:cancel', () => endCapture());

// Alt: which objects are under the pointer? Asked in screen pixels, answered in the overlay's.
ipcMain.on('overlay:probe', (e, q) => {
  const o = entryFor(e.sender), win = session?.windows[q.window];
  if (!o || !win?.hwnd) return;
  if (!session.probed) { session.probed = true; note('alt'); }
  const p = physicalBounds(o.display);
  probing = { wc: e.sender, x: p.x, y: p.y };
  objects.ask({ probe: q.id, hwnd: win.hwnd, x: Math.round(p.x + q.x), y: Math.round(p.y + q.y) });
});
let probing = null;
objects.start((m) => {
  if (!session || !probing || probing.wc.isDestroyed()) return;
  if (m.items.length && !session.described) { session.described = true; note('objects found'); }
  probing.wc.send('objects', { id: m.id, window: session.windows.findIndex((w) => w.hwnd === m.hwnd), items: m.items.map((i) => ({ ...i, x: i.x - probing.x, y: i.y - probing.y })) });
}, note);

function endCapture() {
  if (session) note('closed');
  for (const o of overlays.values()) { if (o.win.isDestroyed()) continue; if (o.win.isVisible()) o.win.hide(); o.win.webContents.send('reset', false); }
  session = null;
  if (newsWaits) { newsWaits = false; news?.showInactive(); }
  objects.rest();
}

ipcMain.on('overlay:finish', async (e, p) => {
  const o = entryFor(e.sender);
  if (!o || !session) return;
  const win = p.window != null ? session.windows[p.window] : null;
  const label = win ? native.appName(win.pid) : '';
  settings.set({ lastArea: { display: o.display.id, rect: p.area || p.rect }, tool: p.tool });
  endCapture();
  try { await deliver({ ...p, label, display: o.display }); }
  catch (err) { report('Cropfold could not finish that capture', err); }
});

async function deliver({ action, png, base, shapes, label, display, rect, transparent }) {
  const buf = Buffer.from(png);
  if (action === 'copy') await copyImage(buf); // first, so paste works right away
  const file = await keep(buf, label);
  const saved = action === 'save' ? await saveTo(buf, path.basename(file, '.png')) : null;
  if (action === 'path') await clipboard.writeText(file);
  if (action === 'edit') return openEditor({ png: base || png, shapes: shapes || [], name: path.basename(file, '.png') });
  if (action === 'pin') return makePin(buf, file, display, rect, transparent);
  if (settings.all().showThumb) showThumb({ file, saved, buf, action, display, transparent });
}

async function captureScreenNow() {
  note('press whole screen');
  if (session?.visible) return;
  if (session) { replaceStuck(); endCapture(); }
  try {
    const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
    const shot = await grabDisplay(display);
    if (native.available()) for (let i = 3; i < shot.data.length; i += 4) shot.data[i] = 255;
    const png = nativeImage.createFromBitmap(shot.data, { width: shot.width, height: shot.height }).toPNG();
    await deliver({ action: 'copy', png, label: 'Screen', display });
  } catch (err) { report('Cropfold could not capture the screen', err); }
}

// ───────────────────────── thumbnail after a capture

let thumb = null, thumbState = null;
const THUMB = { width: 292, height: 232 };

function ensureThumb() {
  if (thumb && !thumb.isDestroyed()) return thumb;
  thumb = new BrowserWindow({
    ...THUMB, show: false, frame: false, transparent: true, resizable: false, skipTaskbar: true, hasShadow: false,
    alwaysOnTop: true, thickFrame: false, roundedCorners: false, title: 'Cropfold', webPreferences,
  });
  // It must stay focusable: Windows discards clicks on windows that refuse focus.
  // showInactive() already keeps it from taking focus when it appears.
  thumb.setAlwaysOnTop(true, 'pop-up-menu');
  thumb.on('close', (e) => { if (!quitting) { e.preventDefault(); thumb.hide(); } });
  lockDown(thumb);
  thumb.ready = thumb.loadURL('app://ui/thumb.html');
  return thumb;
}
async function showThumb({ file, saved, buf, action, display, transparent }) {
  const win = ensureThumb();
  await win.ready;
  if (session) return; // another capture has already started
  const img = nativeImage.createFromBuffer(buf);
  const size = img.getSize();
  const scale = Math.min(1, 640 / size.width, 480 / size.height);
  const small = scale < 1 ? img.resize({ width: Math.max(1, Math.round(size.width * scale)), height: Math.max(1, Math.round(size.height * scale)), quality: 'good' }) : img;
  thumbState = { file, saved, transparent, icon: small.resize({ width: Math.min(160, small.getSize().width) }) };
  const a = display.workArea;
  win.setBounds({ x: a.x + a.width - THUMB.width - 8, y: a.y + a.height - THUMB.height - 8, ...THUMB });
  win.webContents.send('thumb', { src: small.toDataURL(), width: size.width, height: size.height, action, transparent, saved: !!saved });
  win.showInactive();
  watchThumb();
}
function hideThumb() { clearInterval(thumbTimer); if (thumb && !thumb.isDestroyed()) thumb.hide(); }

// The card always leaves by itself. The time is kept here, from where the
// pointer really is: the page can miss the pointer leaving, for example when a
// picture is dragged out. A pointer that only rests on the card does not hold it.
const STAY = 5000, AFTER = 2500, RESTING = 8000;
let thumbTimer = null, thumbUntil = 0, thumbMoved = 0; // moved: when the pointer last moved over the card
function watchThumb() {
  clearInterval(thumbTimer);
  thumbUntil = Date.now() + STAY;
  thumbMoved = 0;
  let last = screen.getCursorScreenPoint();
  thumbTimer = setInterval(() => {
    if (!thumb || thumb.isDestroyed() || !thumb.isVisible()) return clearInterval(thumbTimer);
    const now = Date.now(), p = screen.getCursorScreenPoint(), b = thumb.getBounds();
    const over = p.x >= b.x && p.y >= b.y && p.x < b.x + b.width && p.y < b.y + b.height;
    if (over && (p.x !== last.x || p.y !== last.y)) thumbMoved = now;
    last = p;
    if (over && now - thumbMoved < RESTING) thumbUntil = Math.max(thumbUntil, now + AFTER);
    if (now >= thumbUntil) { note('preview closed by itself'); hideThumb(); }
  }, 250);
}

ipcMain.on('thumb:drag', (e) => {
  if (!thumbState) return;
  e.sender.startDrag({ file: thumbState.file, icon: thumbState.icon }); // on Windows this returns once the picture is dropped
  thumbUntil = Date.now() + AFTER; thumbMoved = 0;
});
ipcMain.on('thumb:action', async (_e, action) => {
  if (!thumbState) return;
  const { file, transparent } = thumbState;
  try {
    if (action === 'copy' || action === 'path') {
      if (action === 'copy') await copyImage(await fsp.readFile(file)); else await clipboard.writeText(file);
      // Show "Copied" briefly, then get out of the way so the app you were in is ready for Ctrl+V.
      const mine = thumbState;
      setTimeout(() => { if (thumbState === mine) hideThumb(); }, 700);
      return;
    }
    if (action === 'save') {
      if (thumbState.saved) { shell.showItemInFolder(thumbState.saved); return hideThumb(); } // second press: show me where
      thumbState.saved = await saveTo(await fsp.readFile(file), path.basename(file, '.png'));
      thumb.webContents.send('thumb-saved', path.basename(settings.all().folder));
      return;
    }
    hideThumb();
    if (action === 'edit') openEditorFile(file);
    if (action === 'pin') makePin(await fsp.readFile(file), file, screen.getDisplayNearestPoint(screen.getCursorScreenPoint()), null, transparent);
    if (action === 'delete') { if (thumbState.saved) await shell.trashItem(thumbState.saved); await fsp.rm(file, { force: true }); editor?.webContents.send('recents-changed'); }
  } catch (err) { report('That did not work', err); }
});

// ───────────────────────── update message: a card in the corner that waits for an answer

let news = null;
async function showNews(kind, version) {
  if (session) { setTimeout(() => showNews(kind, version), 5000); return; } // never on top of a capture
  if (!news || news.isDestroyed()) {
    news = new BrowserWindow({
      width: 372, height: 178, show: false, frame: false, transparent: true, resizable: false, skipTaskbar: true, hasShadow: false,
      alwaysOnTop: true, thickFrame: false, roundedCorners: false, title: 'Cropfold update', webPreferences,
    });
    news.setAlwaysOnTop(true, 'pop-up-menu');
    lockDown(news);
    news.ready = news.loadURL('app://ui/news.html');
  }
  const win = news;
  await win.ready;
  if (win.isDestroyed()) return;
  const a = screen.getPrimaryDisplay().workArea, above = thumb?.isVisible() ? THUMB.height : 0;
  win.setBounds({ x: a.x + a.width - 380, y: a.y + a.height - 186 - above, width: 372, height: 178 });
  win.webContents.send('news', { kind, version });
  win.showInactive();
}
ipcMain.on('news:answer', (_e, answer) => {
  const win = news;
  if (answer === 'now') { updates.install(); setTimeout(() => { if (win && !win.isDestroyed()) win.destroy(); }, 15000); return; } // it says Updating… until Cropfold closes
  win?.destroy(); news = null;
  if (answer === 'later') updates.later();
});

// ───────────────────────── pinned images: float above everything as a reference

const pins = new Map();
function makePin(buf, file, display, rect, transparent = false) {
  const img = nativeImage.createFromBuffer(Buffer.from(buf));
  const px = img.getSize();
  const f = display.scaleFactor;
  let w = px.width / f, h = px.height / f;
  const a = display.workArea;
  const fit = Math.min(1, (a.width * 0.9) / w, (a.height * 0.9) / h);
  w = Math.max(48, Math.round(w * fit)); h = Math.max(32, Math.round(h * fit));
  const pos = rect
    ? { x: Math.round(display.bounds.x + rect.x / f), y: Math.round(display.bounds.y + rect.y / f) }
    : { x: Math.round(a.x + (a.width - w) / 2), y: Math.round(a.y + (a.height - h) / 2) };
  const win = new BrowserWindow({
    ...pos, width: w, height: h, frame: false, resizable: false, skipTaskbar: true, alwaysOnTop: true, show: false,
    thickFrame: false, minWidth: 24, minHeight: 24, title: 'Pinned screenshot', transparent, hasShadow: !transparent, webPreferences,
  });
  win.setAlwaysOnTop(true, 'floating');
  lockDown(win);
  const wcId = win.webContents.id;
  pins.set(wcId, { win, w, h, scale: 1, file, buf });
  win.on('closed', () => pins.delete(wcId));
  win.loadURL('app://ui/pin.html').then(() => { win.webContents.send('pin', Buffer.from(buf), transparent); win.show(); });
}
ipcMain.on('pin:move', (e, dx, dy) => {
  const p = pins.get(e.sender.id); if (!p) return;
  const b = p.win.getBounds();
  p.win.setBounds({ x: Math.round(b.x + dx), y: Math.round(b.y + dy), width: Math.round(p.w * p.scale), height: Math.round(p.h * p.scale) });
});
ipcMain.on('pin:scale', (e, factor) => {
  const p = pins.get(e.sender.id); if (!p) return;
  p.scale = Math.min(5, Math.max(0.15, p.scale * factor));
  const b = p.win.getBounds();
  const w = Math.max(24, Math.round(p.w * p.scale)), h = Math.max(24, Math.round(p.h * p.scale));
  p.win.setBounds({ x: Math.round(b.x + (b.width - w) / 2), y: Math.round(b.y + (b.height - h) / 2), width: w, height: h });
});
ipcMain.on('pin:action', async (e, action) => {
  const p = pins.get(e.sender.id); if (!p) return;
  const copy = () => copyImage(Buffer.from(p.buf)).catch((err) => report('Could not copy', err));
  const edit = () => { openEditor({ png: Buffer.from(p.buf), shapes: [], name: path.parse(p.file).name }); p.win.close(); };
  if (action === 'close') p.win.close();
  if (action === 'copy') copy();
  if (action === 'menu') Menu.buildFromTemplate([
    { label: 'Copy', click: copy },
    { label: 'Open in editor', click: edit },
    { label: 'Save', click: () => saveTo(Buffer.from(p.buf), path.parse(p.file).name).then((f) => shell.showItemInFolder(f)).catch((err) => report('Could not save', err)) },
    { type: 'separator' },
    { label: 'Unpin', click: () => p.win.close() },
  ]).popup({ window: p.win });
});

// ───────────────────────── editor

let editor = null, editorReady = null;
const barColors = () => (nativeTheme.shouldUseDarkColors ? { color: '#1B0D38', symbolColor: '#F5F0FF', height: 51 } : { color: '#FAF8FE', symbolColor: '#1B0B36', height: 51 });

function ensureEditor() {
  if (editor && !editor.isDestroyed()) return editorReady;
  editor = new BrowserWindow({
    width: 1280, height: 820, minWidth: 940, minHeight: 600, show: false, title: 'Cropfold',
    icon: path.join(ASSETS, 'icon.png'), titleBarStyle: 'hidden', titleBarOverlay: isWin ? barColors() : false,
    backgroundColor: barColors().color, webPreferences,
  });
  editor.setMenu(null);
  lockDown(editor);
  // Closing hides it, so the next open is instant.
  editor.on('close', (e) => { if (!quitting) { e.preventDefault(); editor.hide(); } });
  editorReady = new Promise((resolve) => ipcMain.once('editor:ready', resolve));
  editor.webContents.on('render-process-gone', () => { editor.destroy(); editor = null; });
  editor.loadURL('app://ui/editor.html');
  return editorReady;
}
nativeTheme.on('updated', () => { if (isWin && editor && !editor.isDestroyed()) editor.setTitleBarOverlay(barColors()); });

async function openEditor(doc) {
  await ensureEditor();
  if (doc) { // wait for the picture, so the window never flashes empty
    const opened = new Promise((ok) => { ipcMain.once('editor:opened', ok); setTimeout(ok, 4000); });
    editor.webContents.send('editor:open', doc);
    await opened;
  }
  if (editor.isMinimized()) editor.restore();
  if (doc && !editor.isVisible()) { // reveal it only once the picture is on screen
    editor.setOpacity(0);
    const drawn = new Promise((ok) => { ipcMain.once('editor:drawn', ok); setTimeout(ok, 700); });
    editor.show();
    editor.webContents.send('editor:shown');
    await drawn;
    editor.setOpacity(1);
  }
  editor.show();
  editor.focus();
}
async function openEditorFile(file) {
  try { await openEditor({ png: await fsp.readFile(file), shapes: [], name: path.parse(file).name }); }
  catch (err) { report('Could not open that image', err); }
}

ipcMain.handle('editor:export', async (_e, { action, png, name, transparent }) => {
  const buf = Buffer.from(png);
  const label = niceName(String(name || 'Screenshot').replace(/ styled.*$/, '').replace(/[ ]\d{4}-\d\d-\d\d.*$/, '')) + ' styled';
  if (action === 'copy') { await copyImage(buf); return { ok: true }; }
  if (action === 'pin') { const f = await keep(buf, label); makePin(buf, f, screen.getDisplayMatching(editor.getBounds()), null, transparent); return { ok: true }; }
  if (action === 'path') { const f = await keep(buf, label); await clipboard.writeText(f); return { ok: true, file: path.basename(f) }; }
  if (action === 'save') { const f = await saveTo(buf, `${label} ${stamp()}`); return { ok: true, file: path.basename(f) }; }
  if (action === 'save-as') {
    const r = await dialog.showSaveDialog(editor, {
      defaultPath: path.join(settings.all().folder, `${label} ${stamp()}.png`),
      filters: [{ name: 'PNG image', extensions: ['png'] }, { name: 'JPEG image', extensions: ['jpg'] }],
    });
    if (r.canceled) return { ok: false };
    const jpg = /\.jpe?g$/i.test(r.filePath);
    await fsp.writeFile(r.filePath, jpg ? nativeImage.createFromBuffer(buf).toJPEG(92) : buf);
    return { ok: true, file: path.basename(r.filePath) };
  }
  return { ok: false };
});
ipcMain.handle('editor:open-dialog', async () => {
  const r = await dialog.showOpenDialog(editor, { properties: ['openFile'], filters: [{ name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'webp', 'gif', 'bmp', 'avif'] }] });
  if (r.canceled) return null;
  return { png: await fsp.readFile(r.filePaths[0]), name: path.parse(r.filePaths[0]).name };
});
ipcMain.handle('recents', async () => {
  const dir = cacheDir();
  try {
    const names = (await fsp.readdir(dir)).filter((n) => /\.(png|jpe?g|webp)$/i.test(n));
    const rows = await Promise.all(names.map(async (name) => ({ name, time: (await fsp.stat(path.join(dir, name))).mtimeMs })));
    return rows.sort((a, b) => b.time - a.time).slice(0, 24);
  } catch { return []; }
});
ipcMain.on('show-in-folder', (_e, name) => {
  const dir = settings.all().folder;
  const file = name ? path.join(dir, name) : null;
  if (file && isInside(dir, file) && fs.existsSync(file)) shell.showItemInFolder(file);
  else { fs.mkdirSync(dir, { recursive: true }); shell.openPath(dir); }
});
ipcMain.on('capture', () => { const wasOpen = editor?.isVisible(); editor?.hide(); setTimeout(() => pressCapture('editor'), wasOpen ? 220 : 0); });
ipcMain.on('open-settings', () => openSettings());
ipcMain.handle('copy-text', (_e, text) => clipboard.writeText(String(text)));

// ───────────────────────── settings window + hotkeys

let settingsWin = null;
function openSettings() {
  if (settingsWin && !settingsWin.isDestroyed()) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 540, height: 700, resizable: false, maximizable: false, show: false, title: 'Cropfold settings',
    icon: path.join(ASSETS, 'icon.png'), backgroundColor: barColors().color, webPreferences,
  });
  settingsWin.setMenu(null);
  lockDown(settingsWin);
  settingsWin.once('ready-to-show', () => settingsWin.show());
  settingsWin.on('closed', () => { settingsWin = null; hotkeysPaused = false; registerHotkeys(); });
  settingsWin.loadURL('app://ui/settings.html');
}

let hotkeyState = {};
const HOTKEYS = { hotkeyArea: (k) => pressCapture(k), hotkeyAreaAlt: (k) => pressCapture(k), hotkeyScreen: () => captureScreenNow() };
function bindHotkey(key) {
  const keys = settings.all()[key];
  try { return globalShortcut.register(keys, () => HOTKEYS[key](keys)); } catch { return false; }
}
function registerHotkeys() {
  globalShortcut.unregisterAll();
  const s = settings.all();
  hotkeyState = {};
  for (const key of Object.keys(HOTKEYS)) if (s[key]) { hotkeyState[key] = bindHotkey(key); note('shortcut', s[key], hotkeyState[key] ? 'on' : 'taken by another app'); }
  buildTray();
  settingsWin?.webContents.send('settings-changed', view());
}
/** If another app was holding a shortcut and has let go, pick it up. */
let hotkeysPaused = false;
function retryHotkeys() {
  if (hotkeysPaused) return;
  let won = false;
  for (const key of Object.keys(hotkeyState)) if (!hotkeyState[key] && bindHotkey(key)) { hotkeyState[key] = won = true; note('shortcut', settings.all()[key], 'is free now, on'); }
  if (won) { buildTray(); settingsWin?.webContents.send('settings-changed', view()); }
}
const view = () => ({ ...settings.all(), hotkeyState, version: app.getVersion(), update: updates.state() });

ipcMain.handle('settings:get', () => view());
ipcMain.handle('settings:set', (_e, patch) => {
  const allowed = ['hotkeyArea', 'hotkeyAreaAlt', 'hotkeyScreen', 'instantCopy', 'showThumb', 'launchAtLogin', 'look', 'looks', 'tool', 'seenWelcome'];
  const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => allowed.includes(k)));
  settings.set(clean);
  if ('launchAtLogin' in clean && isWin) app.setLoginItemSettings({ openAtLogin: clean.launchAtLogin, args: ['--hidden'] });
  if (Object.keys(clean).some((k) => k.startsWith('hotkey'))) registerHotkeys();
  return view();
});
ipcMain.handle('settings:pick-folder', async () => {
  const r = await dialog.showOpenDialog(settingsWin, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.all().folder });
  if (!r.canceled) { settings.set({ folder: r.filePaths[0] }); }
  return view();
});
ipcMain.on('settings:update', () => (updates.state().step === 'ready' ? updates.install() : updates.look()));
ipcMain.on('settings:pause-hotkeys', (_e, yes) => { hotkeysPaused = yes; if (yes) globalShortcut.unregisterAll(); else registerHotkeys(); });

// ───────────────────────── tray

const pretty = (acc) => (acc || '').replace('Control', 'Ctrl').replace('PrintScreen', 'PrtSc').replace('Super', 'Win');
function problemReport() {
  const s = settings.all();
  return [`Cropfold ${app.getVersion()}, Windows ${process.getSystemVersion()}, fast capture ${native.available() ? 'on' : 'off'}`,
    ...screen.getAllDisplays().map((d) => `screen ${d.id}: ${d.size.width}x${d.size.height} at ${d.scaleFactor * 100}%`),
    `shortcuts: ${['hotkeyArea', 'hotkeyAreaAlt', 'hotkeyScreen'].map((k) => `${s[k] || 'none'} ${hotkeyState[k] ? 'on' : 'off'}`).join(', ')}`, '', ...activity].join('\n');
}
function updateItem() {
  const { step, version } = updates.state();
  if (step === 'off') return [];
  if (step === 'ready') return [{ label: `Update now to ${version}`, click: () => updates.install() }];
  if (step === 'loading') return [{ label: `Downloading ${version}…`, enabled: false }];
  if (step === 'looking') return [{ label: 'Checking for updates…', enabled: false }];
  return [{ label: 'Check for updates', click: () => { openSettings(); updates.look(); } }]; // Settings shows the answer
}
function buildTray() {
  if (!tray) return;
  const s = settings.all();
  const works = (k) => (s[k] && hotkeyState[k] ? pretty(s[k]) : '');
  const area = works('hotkeyArea') || works('hotkeyAreaAlt');
  tray.setToolTip(area ? `Cropfold: press ${area} to capture` : 'Cropfold');
  const item = (label, keys, click) => ({ label: keys ? `${label}\t${keys}` : label, click });
  tray.setContextMenu(Menu.buildFromTemplate([
    item('Capture area', area, () => setTimeout(() => pressCapture('tray menu'), 180)),
    item('Copy whole screen', works('hotkeyScreen'), () => setTimeout(captureScreenNow, 250)),
    { type: 'separator' },
    { label: 'Open editor', click: () => openEditor() },
    { label: 'Open save folder', click: () => { fs.mkdirSync(s.folder, { recursive: true }); shell.openPath(s.folder); } },
    { type: 'separator' },
    { label: 'Settings', click: openSettings },
    ...updateItem(),
    { label: 'Copy problem report', click: () => clipboard.writeText(problemReport()) },
    { label: 'Quit Cropfold', click: () => app.quit() },
  ]));
}

// ───────────────────────── start

app.on('second-instance', (_e, argv) => { if (wantsCapture(argv)) pressCapture('command'); else openEditor(); });
app.on('window-all-closed', () => { /* lives in the tray */ });
app.on('before-quit', () => { quitting = true; settings.flush(); });
app.on('will-quit', () => { globalShortcut.unregisterAll(); objects.stop(); });

app.whenReady().then(async () => {
  if (settings.moveIn()) {
    note('settings moved in from Cropmark');
    if (isWin) { // the old name's entry would start nothing
      app.setLoginItemSettings({ openAtLogin: false, name: 'app.cropmark.desktop' });
      if (settings.all().launchAtLogin) app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] });
    }
  }
  tidyCache().catch(() => {});
  servePages();
  Menu.setApplicationMenu(null);
  if (native.loadError()) console.error('Native capture is off:', native.loadError());
  try {
    tray = new Tray(path.join(ASSETS, isWin ? 'icon.ico' : 'tray.png'));
    tray.on('click', () => pressCapture('tray'));
  } catch (err) { console.error('No tray here', err.message); }
  registerHotkeys();
  syncOverlays();
  screen.on('display-added', syncOverlays);
  screen.on('display-removed', syncOverlays);
  screen.on('display-metrics-changed', () => { if (!session) syncOverlays(); });
  ensureThumb();
  setInterval(retryHotkeys, 15000);
  if (settings.all().ranVersion && settings.all().ranVersion !== app.getVersion()) setTimeout(() => showNews('done', app.getVersion()), 2500);
  settings.set({ ranVersion: app.getVersion() });
  updates.start({
    note,
    changed: () => { buildTray(); settingsWin?.webContents.send('settings-changed', view()); },
    ready: (version) => showNews('ready', version),
  });
  for (const ev of ['resume', 'unlock-screen']) powerMonitor.on(ev, () => { note(ev); updates.look(); if (!session && !hotkeysPaused) registerHotkeys(); syncOverlays(); });
  if (wantsCapture(process.argv)) pressCapture('command');
  else if (!startedHidden && !settings.all().seenWelcome) { openSettings(); settings.set({ seenWelcome: true }); }
  setTimeout(ensureEditor, 1200); // warm it up once the important parts are ready
});
