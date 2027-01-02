import { Annotator, COLORS, TOOL_KEYS, typeText, drawShapes, boundsOf, strokeOf } from './lib/annotate.js';
import { Cutout, drawPreview, drawMark } from './lib/cutout.js';
import { Edges, choose, same } from './lib/snap.js';
import { Camera, devices, CAMERA_FAILED } from './lib/camera.js';
import { icon, fillIcons } from './lib/icons.js';

const api = window.cropfold, $ = (id) => document.getElementById(id);
const shot = $('shot'), ink = $('ink'), ictx = ink.getContext('2d');
const shades = { t: $('sT'), l: $('sL'), r: $('sR'), b: $('sB') };
const selEl = $('sel'), hoverEl = $('hover'), dims = $('dims'), loupe = $('loupe'), hint = $('hint'), bar = $('bar'), modes = $('modes'), camEl = $('cam');
const lens = loupe.querySelector('canvas').getContext('2d');

let S = null;        // current capture
let pixels = null;   // Uint32 RGBA of the frozen screen
let sel = null;      // {x,y,w,h} in image pixels
let hot = null;      // window under the pointer
let drag = null;     // what the pointer is doing
let typing = null;
let busy = false;
let k = 1;           // image pixels per CSS pixel
let mouse = { x: 0, y: 0 };

// Alt held: outline the object under the pointer instead of the window
let snap = false, edges = null, picks = null, liked = null, asked = null;
let probes = 0, since = 0;     // answers to questions from an earlier capture are ignored
const known = new Map();       // window → objects met so far; the picture is frozen, so they stay true
function dropSnap() { snap = false; edges = picks = liked = asked = null; known.clear(); since = probes + 1; }

const notes = new Annotator({ unit: 1, source: () => shot, onChange: () => { paintInk(); syncBar(); }, onText: startText });

// Cut out: the marked object stays, everything else turns transparent
const cut = new Cutout({ onChange: () => { if (S) { paintInk(); syncBar(); } } });
let cutRect = null, cutImage = null, cutDraft = null, removing = false, brush = 11;
const hasCut = () => cut.marks.some((m) => !m.remove);
function dropCut() { cut.rest(); cutRect = cutImage = cutDraft = null; removing = false; }

fillIcons();
$('colors').innerHTML = COLORS.map((c) => `<button class="swatch" data-color="${c}" style="--c:${c}" aria-label="Colour ${c}"></button>`).join('');
$('sizes').innerHTML = [6, 10, 15].map((d, i) => `<button class="dot" data-size="${i + 1}" style="--d:${d}px" aria-label="Size ${i + 1}"></button>`).join('');
for (const b of bar.querySelectorAll('[data-tip]')) b.setAttribute('aria-label', b.dataset.tip.split('  ')[0]);

// ── receive a frozen screen

api.onShot((s) => {
  S = null; sel = null; hot = null; drag = null; busy = false; delete hint.dataset.snap; notes.reset(); dropCut(); dropSnap(); setTool(null);
  const src = s.data, buf = src.byteOffset % 4 ? src.slice() : src;
  pixels = new Uint32Array(buf.buffer, buf.byteOffset, s.width * s.height);
  for (let i = 0; i < pixels.length; i++) { const v = pixels[i]; pixels[i] = 0xff000000 | ((v & 0xff) << 16) | (v & 0xff00) | ((v >>> 16) & 0xff); } // BGRA → RGBA
  shot.width = ink.width = s.width; shot.height = ink.height = s.height;
  shot.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(pixels.buffer, pixels.byteOffset, pixels.byteLength), s.width, s.height), 0, 0);
  S = s; mouse = { ...s.cursor };
  notes.color = s.tool?.color || COLORS[0]; notes.size = [1, 2, 3].includes(s.tool?.size) ? s.tool.size : 2;
  markStyle();
  api.painted(s.id);
});
api.onShown((id) => {
  k = S.width / innerWidth;
  notes.opts.unit = Math.max(1, k);
  findHot(); syncBar(); layout();
  requestAnimationFrame(() => requestAnimationFrame(() => api.ready(id)));
});
api.onReset((keepShot) => {
  filming(false); camAt = null; say('');
  sel = null; hot = null; drag = null; typing = null; notes.reset(); dropCut(); dropSnap(); setTool(null);
  for (const t of document.querySelectorAll('.type-here')) t.remove();
  if (keepShot && S) { S.active = false; layout(); return; }
  // Drop the big buffers while idle.
  S = null; pixels = null; busy = false; shot.width = shot.height = ink.width = ink.height = 1;
  for (const el of [selEl, hoverEl, dims, loupe, hint, bar]) el.hidden = true;
});

// ── Screenshot or Video: the switch on top, the chosen one's tools under it

const recording = () => S?.mode === 'record';
const atOnce = () => S.instantCopy && !recording() && !drawing();
const usual = () => (recording() ? 'record' : 'copy');
function swap(mode) {
  if (!S || drag || busy || !S.canRecord || mode === S.mode) return;
  if (typing) typing.finish();
  api.setMode(mode);
}
api.onMode((mode) => { if (!S) return; S.mode = mode; say(''); setTool(null); findHot(); paintInk(); layout(); }); // drawings wait under Screenshot
api.onChoices((rec) => { if (S) { S.rec = rec; layout(); } });
api.onGo(() => { if (S && sel && !drag && recording()) finish('record'); }); // the recording shortcut, pressed again
function say(text) { $('say').textContent = text; $('say').hidden = !text; }
function faceBar() {
  const film = recording();
  modes.hidden = !S.canRecord;
  for (const b of modes.children) { const on = b.dataset.mode === S.mode; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); }
  $('shotRow').classList.toggle('away', film); $('recordRow').classList.toggle('away', !film);
  for (const b of bar.querySelectorAll('[data-rec]')) {
    const on = !!S.rec[b.dataset.rec]; if (b.dataset.is === String(on)) continue;
    b.dataset.is = on; b.querySelector('svg')?.remove(); b.insertAdjacentHTML('afterbegin', icon(on ? b.dataset.on : b.dataset.off)); b.classList.toggle('off', !on); b.setAttribute('aria-pressed', on);
  }
  const all = sel ? '' : ' screen';
  bar.querySelector('[data-act=copy] span').textContent = `Copy${all}`; bar.querySelector('[data-act=record] span').textContent = `Record${all}`;
  filming(film && S.rec.recCamera && !!sel && !busy);
}

// The camera, where it will be in the video. Drag it to another place.
const camera = new Camera(camEl, () => { say(CAMERA_FAILED); api.include({ recCamera: false }); });
let camOn = null, camAt = null; // camAt: how far from the area's left and bottom edge
function filming(on) {
  const id = on ? `on ${S.rec.recCameraId}` : null;
  camEl.hidden = !on || drag?.kind === 'new';
  if (on) placeCam();
  if (id === camOn) return;
  camOn = id;
  if (on) camera.start(S.rec.recCameraId); else camera.stop();
}
function placeCam() {
  const size = clamp(css(sel.h) * 0.36, 96, 220) - 12, low = css(sel.y + sel.h), at = camAt || { x: 26, y: 26 }; // the same size and place as in recorder.js
  const x = clamp(css(sel.x) + at.x, css(sel.x), Math.max(css(sel.x), css(sel.x + sel.w) - size)), y = clamp(low - at.y - size, css(sel.y), Math.max(css(sel.y), low - size));
  Object.assign(camEl.style, { width: `${size}px`, height: `${size}px`, left: `${x}px`, top: `${y}px` });
}
camEl.addEventListener('pointerdown', (e) => {
  if (e.button !== 0) return;
  camEl.setPointerCapture(e.pointerId);
  const from = { x: e.clientX - camEl.offsetLeft, y: e.clientY - camEl.offsetTop };
  camEl.onpointermove = (m) => { if (!sel) return; camAt = { x: m.clientX - from.x - css(sel.x), y: css(sel.y + sel.h) - (m.clientY - from.y) - camEl.offsetHeight }; placeCam(); };
  camEl.onpointerup = camEl.onpointercancel = () => { camEl.onpointermove = null; };
});

// ── geometry

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const css = (v) => v / k;
const toPx = (e) => ({ x: clamp(Math.round(e.clientX * k), 0, S.width), y: clamp(Math.round(e.clientY * k), 0, S.height) });
const norm = (a, b) => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });
const full = () => ({ x: 0, y: 0, w: S.width, h: S.height });
const box = (el, r) => { el.style.left = `${css(r.x)}px`; el.style.top = `${css(r.y)}px`; el.style.width = `${css(r.w)}px`; el.style.height = `${css(r.h)}px`; };

function findHot() {
  const p = { x: mouse.x * k, y: mouse.y * k };
  findWindow(p);
  if (!snap || !S.active) return;
  const win = hot;
  if (win.window != null && (asked?.x !== p.x || asked?.y !== p.y)) { asked = p; api.probe({ id: ++probes, window: win.window, x: Math.floor(p.x), y: Math.floor(p.y) }); }
  edges ||= new Edges(pixels, S.width, S.height);
  const items = [...known.get(win.window)?.values() || []].filter((i) => p.x >= i.x && p.y >= i.y && p.x < i.x + i.w && p.y < i.y + i.h);
  picks = choose({ items, drawn: edges.around(Math.floor(p.x), Math.floor(p.y), win, k), win, unit: k });
  const keep = liked ? picks.steps.findIndex((s) => same(s, liked)) : -1; // a size picked with the wheel stays while it fits
  if (keep >= 0) picks.at = keep; else liked = null;
  showPick(win);
}
function showPick(win) {
  const s = picks.steps[picks.at];
  hot = { ...(['window', 'drawn'].includes(s.kind) ? { x: s.x, y: s.y, w: s.w, h: s.h } : fit(edges.tidy(s))), window: win.window };
}
api.onObjects((m) => {
  if (!S || m.id < since) return;
  if (!known.has(m.window)) known.set(m.window, new Map());
  for (const i of m.items) known.get(m.window).set(`${i.x},${i.y},${i.w},${i.h},${i.kind}`, i);
  if (snap && !sel && !drag) { findHot(); layout(); }
});
function setSnap(on) {
  if (snap === on || !S) return;
  snap = on; liked = null; asked = null;
  if (!sel && !drag) { findHot(); layout(); }
}
function findWindow(p) {
  const w = S.windows.find((q) => p.x >= q.x && p.y >= q.y && p.x < q.x + q.width && p.y < q.y + q.height);
  if (!w) { hot = { ...full(), window: null }; return; }
  const x = clamp(w.x, 0, S.width), y = clamp(w.y, 0, S.height);
  hot = { x, y, w: clamp(w.x + w.width, 0, S.width) - x, h: clamp(w.y + w.height, 0, S.height) - y, window: w.index };
}

function layout() {
  if (!S) return;
  const picking = !sel;
  const r = sel || (S.active ? hot : null);
  const W = innerWidth, H = innerHeight;
  if (r) {
    const x = css(r.x), y = css(r.y), x2 = css(r.x + r.w), y2 = css(r.y + r.h);
    place(shades.t, 0, 0, W, y); place(shades.b, 0, y2, W, H - y2); place(shades.l, 0, y, x, y2 - y); place(shades.r, x2, y, W - x2, y2 - y);
  } else { place(shades.t, 0, 0, W, H); for (const s of [shades.b, shades.l, shades.r]) place(s, 0, 0, 0, 0); }
  hoverEl.hidden = !(picking && r); if (picking && r) box(hoverEl, r);
  selEl.hidden = picking; if (!picking) box(selEl, sel);
  selEl.classList.toggle('drawing', drawing()); selEl.classList.toggle('locked', !!cutRect); selEl.classList.toggle('live', drag?.kind === 'new');
  dims.hidden = !r;
  if (r) {
    dims.textContent = `${Math.round(r.w)} × ${Math.round(r.h)}`;
    const dy = css(r.y) - 30;
    dims.style.left = `${clamp(css(r.x) + 9, 9, W - 110)}px`; dims.style.top = `${dy < 4 ? css(r.y) + 8 : dy}px`;
  }
  const making = drag && drag.kind !== 'draw' && drag.kind !== 'cut';
  bar.hidden = !!making || busy || (picking && !S.active);
  faceBar();
  if (!bar.hidden) placeBar();
  hint.hidden = !(picking && S.active && !drag);
  const now = `${snap} ${S.mode} ${S.canRecord}`, tab = S.canRecord ? [['Tab', recording() ? 'screenshot' : 'video']] : [];
  if (!hint.hidden && hint.dataset.snap !== now) {
    hint.dataset.snap = now;
    hint.innerHTML = (snap ? [['Click', 'this object'], ['Scroll', 'larger or smaller'], ['Let go of Alt', 'windows'], ['Esc', 'cancel']]
      : recording() ? [['Drag', 'area to record'], ['Click', 'window'], ['Alt', 'snap to object'], ['Enter', 'whole screen'], ['L', 'last area'], ...tab, ['Esc', 'cancel']]
      : [['Drag', 'area'], ['Click', 'window'], ['Alt', 'snap to object'], ['Enter', 'whole screen'], ['L', 'last area'], ...tab, ['Esc', 'cancel']])
      .map(([key, does]) => `<span><kbd>${key}</kbd>${does}</span>`).join('');
  }
  drawLoupe();
}
function place(el, x, y, w, h) { el.style.cssText = `left:${x}px;top:${y}px;width:${Math.max(0, w)}px;height:${Math.max(0, h)}px`; }

function placeBar() {
  const W = innerWidth, H = innerHeight, bw = bar.offsetWidth, bh = bar.offsetHeight, most = 44 * 2 + 6 + 44; // with the colours
  let x = W / 2, top, down = false;                       // down: the bar hangs under the area
  if (!sel) top = H - 84 - bh;
  else {
    x = css(sel.x + sel.w / 2);
    const below = css(sel.y + sel.h) + 14, above = css(sel.y) - 14;
    if (below + most < H - 4) { top = below; down = true; }
    else if (above - most > 4) top = above - bh;
    else top = H - bh - 18;
  }
  bar.classList.toggle('down', down); bar.classList.toggle('tips-up', !down);
  bar.style.left = `${clamp(x - bw / 2, 8, Math.max(8, W - bw - 8))}px`; bar.style.top = `${top}px`;
}

function drawLoupe() {
  const show = S?.active && !bar.querySelector('.row:hover') && ((!sel && !busy) || drag?.kind === 'new' || drag?.kind === 'size');
  loupe.hidden = !show;
  if (!show) return;
  const px = clamp(Math.floor(mouse.x * k), 0, S.width - 1), py = clamp(Math.floor(mouse.y * k), 0, S.height - 1), n = 11, c = 132 / n;
  lens.imageSmoothingEnabled = false; lens.fillStyle = '#1E0E3E'; lens.fillRect(0, 0, 132, 132);
  lens.drawImage(shot, px - 5, py - 5, n, n, 0, 0, 132, 132);
  lens.strokeStyle = '#A855FF'; lens.lineWidth = 2; lens.strokeRect(5 * c, 5 * c, c, c);
  const hex = hexAt(px, py);
  loupe.querySelector('p i').style.background = hex; loupe.querySelector('p span').textContent = hex;
  const small = loupe.querySelector('small'); small.textContent = copied === hex ? 'Copied' : 'C copies colour'; small.hidden = !!drag;
  const x = mouse.x + 22 + 140 > innerWidth ? mouse.x - 162 : mouse.x + 22, y = mouse.y + 22 + 190 > innerHeight ? mouse.y - 200 : mouse.y + 22;
  loupe.style.left = `${x}px`; loupe.style.top = `${y}px`;
}
let copied = '';
const hexAt = (x, y) => { const v = pixels[y * S.width + x]; return '#' + [v & 255, (v >> 8) & 255, (v >> 16) & 255].map((n) => n.toString(16).padStart(2, '0')).join('').toUpperCase(); };

function paintInk() {
  ictx.clearRect(0, 0, ink.width, ink.height);
  if (sel && !recording()) { ictx.save(); ictx.beginPath(); ictx.rect(sel.x, sel.y, sel.w, sel.h); ictx.clip();
    if (cutRect && cut.result) drawPreview(ictx, cutImage, cut.result, cutRect, k);
    notes.draw(ictx);
    if (cutRect) { ictx.translate(cutRect.x, cutRect.y); if (cut.busy && !cut.result) cut.marks.forEach((m) => drawMark(ictx, m)); if (cutDraft) drawMark(ictx, cutDraft); }
    ictx.restore(); }
}

// ── pointer

addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('pointerdown', (e) => {
  if (!S || busy || e.target.closest?.('#bar, #cam')) return;
  mouse = { x: e.clientX, y: e.clientY };
  if (e.button === 2) { if (sel) { sel = null; notes.reset(); dropCut(); setTool(null); findHot(); paintInk(); layout(); } else api.cancel(); return; }
  if (e.button !== 0) return;
  if (typing) { typing.finish(); return; }
  if (!S.active) { S.active = true; api.claim(); }
  document.body.setPointerCapture(e.pointerId);
  const p = toPx(e), handle = e.target.dataset?.h;
  if (handle) drag = { kind: 'size', handle, from: { ...sel }, at: p };
  else if (sel && notes.tool === 'cutout' && inside(p)) {
    drag = { kind: 'cut' };
    cutDraft = { remove: removing || e.altKey, r: brush * k, pts: [[p.x - cutRect.x, p.y - cutRect.y]] }; paintInk();
  } else if (sel && drawing() && inside(p)) { drag = { kind: 'draw' }; notes.down(p); if (notes.tool === 'text') drag = null; }
  else if (sel && !recording() && inside(p) && grab(p)) drag = { kind: 'draw' };                 // picked up a drawing
  else if (sel && inside(p) && !cutRect) drag = { kind: 'move', from: { ...sel }, at: p };
  else { if (notes.shapes.length || cutRect) return; drag = { kind: 'press', at: p }; } // don't lose drawings to a stray click
  layout();
});
const grab = (p) => { notes.down(p); return !!notes.selected; };
const inside = (p) => p.x >= sel.x && p.y >= sel.y && p.x <= sel.x + sel.w && p.y <= sel.y + sel.h;

addEventListener('pointermove', (e) => {
  if (!S || busy) return;
  mouse = { x: e.clientX, y: e.clientY };
  if (!S.active && !sel) { S.active = true; api.claim(); }
  if (snap !== e.altKey) setSnap(e.altKey);
  const p = toPx(e);
  if (!drag) { if (!sel) { findHot(); layout(); } return; }
  if (drag.kind === 'press' && Math.hypot(p.x - drag.at.x, p.y - drag.at.y) > 4 * k) { drag.kind = 'new'; notes.reset(); }
  if (drag.kind === 'new') {
    let q = p;
    if (e.shiftKey) { const m = Math.max(Math.abs(p.x - drag.at.x), Math.abs(p.y - drag.at.y)); q = { x: drag.at.x + Math.sign(p.x - drag.at.x || 1) * m, y: drag.at.y + Math.sign(p.y - drag.at.y || 1) * m }; }
    sel = fit(norm(drag.at, q)); sel.window = windowFor(sel);
  }
  if (drag.kind === 'move') { sel.x = clamp(drag.from.x + p.x - drag.at.x, 0, S.width - sel.w); sel.y = clamp(drag.from.y + p.y - drag.at.y, 0, S.height - sel.h); paintInk(); }
  if (drag.kind === 'size') { resize(p); paintInk(); }
  if (drag.kind === 'cut') { cutDraft.pts.push([p.x - cutRect.x, p.y - cutRect.y]); paintInk(); return; }
  if (drag.kind === 'draw') { notes.move(p, e.shiftKey); return; }
  layout();
});
const fit = (r) => { const x = clamp(r.x, 0, S.width), y = clamp(r.y, 0, S.height); return { x, y, w: clamp(r.x + r.w, 0, S.width) - x, h: clamp(r.y + r.h, 0, S.height) - y }; };
const windowFor = (r) => { const x = r.x + r.w / 2, y = r.y + r.h / 2; return S.windows.find((q) => x >= q.x && y >= q.y && x < q.x + q.width && y < q.y + q.height)?.index ?? null; };
function resize(p) {
  const f = drag.from, h = drag.handle, dx = p.x - drag.at.x, dy = p.y - drag.at.y;
  let x1 = f.x, y1 = f.y, x2 = f.x + f.w, y2 = f.y + f.h;
  if (h.includes('w')) x1 += dx; if (h.includes('e')) x2 += dx; if (h.includes('n')) y1 += dy; if (h.includes('s')) y2 += dy;
  const r = fit(norm({ x: x1, y: y1 }, { x: x2, y: y2 }));
  if (r.w > 3 && r.h > 3) sel = { ...r, window: f.window };
}
addEventListener('pointerup', (e) => {
  if (!S || !drag) return;
  const was = drag; drag = null;
  if (was.kind === 'press') {
    if (sel) { sel = null; findHot(); }           // clicked outside: start over
    else if (hot) sel = { ...hot };
    if (sel && atOnce()) return void finish(usual());
  }
  if (was.kind === 'new') { if (sel.w < 3 || sel.h < 3) { sel = null; findHot(); } else if (atOnce()) return void finish(usual()); }
  if (was.kind === 'cut') { const m = cutDraft; cutDraft = null; if (m) cut.setMarks([...cut.marks, m]); }
  if (was.kind === 'draw') notes.up();
  startCut();
  layout();
});
addEventListener('dblclick', (e) => { if (sel && !recording() && !drawing() && !notes.selected && !e.target.closest('#bar') && inside(toPx(e))) finish('copy'); });
addEventListener('wheel', (e) => {
  if (!S || !snap || sel || drag || !picks || busy || !e.deltaY) return;
  const at = clamp(picks.at + (e.deltaY < 0 ? 1 : -1), 0, picks.steps.length - 1), win = { window: hot.window };
  picks.at = at; liked = picks.steps[at]; showPick(win); layout();
}, { passive: true });
addEventListener('wheel', (e) => { if (notes.tool === 'cutout') { brush = clamp(brush * (e.deltaY < 0 ? 1.15 : 1 / 1.15), 3, 60); return; } if (sel && (drawing() || notes.selected)) restyle({ size: clamp((notes.selected || notes).size + (e.deltaY < 0 ? 1 : -1), 1, 3) }); }, { passive: true });

// ── tools

const drawing = () => notes.tool !== 'select';

/** Cut out works on a fixed area. It can be chosen before there is one. */
function startCut() {
  if (!sel || notes.tool !== 'cutout' || cutRect) return;
  cutRect = { x: Math.round(sel.x), y: Math.round(sel.y), w: Math.max(1, Math.round(sel.w)), h: Math.max(1, Math.round(sel.h)) };
  sel = { ...sel, ...cutRect };
  cutImage = document.createElement('canvas'); cutImage.width = cutRect.w; cutImage.height = cutRect.h;
  cutImage.getContext('2d').drawImage(shot, cutRect.x, cutRect.y, cutRect.w, cutRect.h, 0, 0, cutRect.w, cutRect.h);
  cut.setImage(cutImage);
}
function setTool(t) {
  notes.tool = !t || notes.tool === t ? 'select' : t;
  notes.selected = null;
  for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === notes.tool);
  if (notes.tool === 'cutout') startCut();
  else if (cutRect && !cut.marks.length) dropCut(); // nothing marked: free the edges again
  if (S) { paintInk(); syncBar(); layout(); }
}
/** Colours and sizes show while drawing, or when a drawing is selected. */
function syncBar() {
  const was = $('styleRow').hidden, kind = notes.selected?.type || notes.tool;
  const cutting = kind === 'cutout';
  $('styleRow').hidden = kind === 'select'; $('colors').hidden = kind === 'blur' || cutting; $('styleGap').hidden = $('colors').hidden; $('sizes').hidden = cutting; $('cutOpts').hidden = !cutting;
  if (cutting) {
    $('cutSay').textContent = cut.error || (cut.busy ? 'Finding the edges…' : !cut.marks.length ? 'Circle the object, or paint over it' : removing ? 'Paint what should go' : 'Paint to add more');
    for (const b of document.querySelectorAll('[data-cut]')) b.classList.toggle('on', b.dataset.cut === (removing ? 'remove' : 'keep'));
  }
  document.querySelector('[data-act=undo]').disabled = !notes.undoStack.length && !(cutting && cut.marks.length);
  document.querySelector('[data-act=redo]').disabled = !notes.redoStack.length;
  markStyle();
  if (!bar.hidden) placeBar();
}
function markStyle() {
  const from = notes.selected || notes;
  for (const b of document.querySelectorAll('[data-color]')) b.classList.toggle('on', b.dataset.color === from.color);
  for (const b of document.querySelectorAll('#sizes [data-size]')) b.classList.toggle('on', +b.dataset.size === from.size);
}
function undo() { if (notes.tool === 'cutout' && cut.marks.length) cut.setMarks(cut.marks.slice(0, -1)); else notes.undo(); }
function restyle(p) { notes.restyle(p); markStyle(); }
function startText(shape) {
  typing = typeText({ shape, parent: document.body, place: (s) => ({ x: css(s.x), y: css(s.y), scale: 1 / k }), done: (t) => { typing = null; notes.addText(shape, t); } });
}
bar.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b || busy) return;
  if (typing) typing.finish();
  if (b.dataset.tool) setTool(b.dataset.tool);
  else if (b.dataset.menu) devices(b.dataset.menu).then((list) => api.pickDevice({ kind: b.dataset.menu, devices: list }));
  else if (b.dataset.color) restyle({ color: b.dataset.color });
  else if (b.dataset.size) restyle({ size: +b.dataset.size });
  else if (b.dataset.cut === 'reset') { removing = false; cut.setMarks([]); }
  else if (b.dataset.cut) { removing = b.dataset.cut === 'remove'; syncBar(); }
  else if (b.dataset.mode) swap(b.dataset.mode);
  else if (b.dataset.rec) { say(''); api.include({ [b.dataset.rec]: !S.rec[b.dataset.rec] }); }
  else if (b.dataset.act === 'undo') undo();
  else if (b.dataset.act === 'redo') notes.redo();
  else if (b.dataset.act) finish(b.dataset.act);
  b.blur();
});

// ── keyboard. Uses physical keys so it works with a Georgian (or any) layout.

addEventListener('keyup', (e) => { if (e.key === 'Alt') { e.preventDefault(); setSnap(false); } });
addEventListener('blur', () => setSnap(false));
addEventListener('keydown', (e) => {
  if (e.key === 'Alt') { e.preventDefault(); setSnap(true); return; } // also keeps Windows from opening a menu
  if (S && e.code === 'Escape') { e.preventDefault(); api.cancel(); return; }
  if (!S || busy) return;
  const c = e.code, ctrl = e.ctrlKey || e.metaKey;
  const go = (fn) => { e.preventDefault(); fn(); };
  if (c === 'Enter' || c === 'NumpadEnter') return go(() => { if (!sel) sel = { ...full(), window: null }; finish(usual()); });
  if (ctrl && c === 'KeyA') return go(() => { sel = { ...full(), window: null }; layout(); });
  if (c === 'Tab') return go(() => swap(recording() ? 'shot' : 'record'));
  if (!sel) {
    if (c === 'KeyC') return go(() => { const h = hexAt(clamp(Math.floor(mouse.x * k), 0, S.width - 1), clamp(Math.floor(mouse.y * k), 0, S.height - 1)); api.copyText(h); copied = h; drawLoupe(); });
    if (c === 'KeyL' && S.lastArea) return go(() => { sel = fit(S.lastArea); if (sel.w < 3 || sel.h < 3) { sel = null; return; } sel.window = windowFor(sel); startCut(); layout(); });
    return;
  }
  if (ctrl && !recording()) {
    if (c === 'KeyC') return go(() => finish(e.shiftKey ? 'path' : 'copy'));
    if (c === 'KeyS') return go(() => finish('save'));
    if (c === 'KeyP') return go(() => finish('pin'));
    if (c === 'KeyZ') return go(() => (e.shiftKey ? notes.redo() : undo()));
    if (c === 'KeyY') return go(() => notes.redo());
  }
  const step = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[c];
  if (step) return go(() => {
    if (cutRect) return; // the area is fixed while an object is being cut out of it
    const m = e.shiftKey ? 10 : 1, [dx, dy] = [step[0] * m, step[1] * m];
    if (ctrl) { sel.w = clamp(sel.w + dx, 1, S.width - sel.x); sel.h = clamp(sel.h + dy, 1, S.height - sel.y); }
    else { sel.x = clamp(sel.x + dx, 0, S.width - sel.w); sel.y = clamp(sel.y + dy, 0, S.height - sel.h); }
    paintInk(); layout();
  });
  if (ctrl || e.altKey || recording()) return;
  if (c === 'KeyV') return go(() => setTool('select'));
  if (c === 'Delete' || c === 'Backspace') return go(() => notes.remove());
  if (TOOL_KEYS[c]) return go(() => setTool(TOOL_KEYS[c]));
});

// ── done

/** Crop to the object, plus any drawings around it. */
function trimTo(b, r) {
  let x1 = r.x + b.x, y1 = r.y + b.y, x2 = x1 + b.w, y2 = y1 + b.h;
  for (const s of notes.shapes) { const q = boundsOf(s), g = strokeOf(s) * 2 + 2; x1 = Math.min(x1, q.x - g); y1 = Math.min(y1, q.y - g); x2 = Math.max(x2, q.x + q.w + g); y2 = Math.max(y2, q.y + q.h + g); }
  x1 = Math.max(r.x, Math.floor(x1)); y1 = Math.max(r.y, Math.floor(y1)); x2 = Math.min(r.x + r.w, Math.ceil(x2)); y2 = Math.min(r.y + r.h, Math.ceil(y2));
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}
const toPng = (c) => new Promise((ok, no) => c.toBlob((b) => (b ? b.arrayBuffer().then(ok, no) : no(new Error('The picture is too large to export.'))), 'image/png'));
async function finish(action) {
  if (busy || !S) return;
  sel ||= { ...full(), window: null }; // nothing picked: the whole screen
  if (typing) typing.finish();
  const cam = camEl.hidden ? null : { x: camEl.offsetLeft - 6, y: camEl.offsetTop - 6 }; // read before the preview goes away
  busy = true; layout();
  try {
    let r = { x: Math.round(sel.x), y: Math.round(sel.y), w: Math.max(1, Math.round(sel.w)), h: Math.max(1, Math.round(sel.h)) };
    const area = r, mine = S;
    if (action === 'record') { api.finish({ action, rect: r, cam, window: sel.window ?? null }); return; }
    let object = null;
    if (hasCut()) {
      await cut.done();
      if (S !== mine) return;
      if (!cut.result) { busy = false; if (notes.tool !== 'cutout') setTool('cutout'); layout(); return; } // say why, don't copy the wrong thing
      object = cut.result;
      r = trimTo(object.bounds, r);
    }
    const pic = document.createElement('canvas'); pic.width = r.w; pic.height = r.h;
    const x = pic.getContext('2d');
    if (object) x.drawImage(object.bitmap, cutRect.x - r.x, cutRect.y - r.y); else x.drawImage(shot, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
    const out = { action, rect: r, area, transparent: !!object, window: sel.window ?? null, tool: { color: notes.color, size: notes.size } };
    const shapes = structuredClone(notes.shapes);
    for (const s of shapes) { s.x -= r.x; s.x2 -= r.x; s.y -= r.y; s.y2 -= r.y; if (s.pts) for (const p of s.pts) { p[0] -= r.x; p[1] -= r.y; } }
    if (shapes.length) { const src = document.createElement('canvas'); src.width = r.w; src.height = r.h; src.getContext('2d').drawImage(pic, 0, 0); drawShapes(x, shapes, src); }
    out.png = await toPng(pic);
    api.finish(out);
  } catch (err) { console.error(err); busy = false; layout(); }
}
