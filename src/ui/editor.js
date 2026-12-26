import { Annotator, COLORS, TOOL_KEYS, typeText } from './lib/annotate.js';
import { compose, finishedSize, isCropped, loadBackground, paletteOf, paintMatch, toPng, DEFAULT_LOOK, WALLS, SOLIDS, FRAMES, RATIOS, TILTS } from './lib/compose.js';
import { Cutout, drawPreview, drawMark } from './lib/cutout.js';
import { fillIcons, icon } from './lib/icons.js';

const api = window.cropfold, $ = (id) => document.getElementById(id), all = (q) => document.querySelectorAll(q);
const stage = $('stage'), scroll = $('scroll'), board = $('board'), view = $('view'), vctx = view.getContext('2d');

let doc = null;      // { image, name, palette }
let look = { ...DEFAULT_LOOK };
let looks = [];
let wall = null;
let frame = null;    // last compose() result, for pointer mapping
let zoom = 1, typing = null, cropFrom = null, cropRect = null, pointer = false;
const open = new Map(); // name → doc, so switching between recents keeps your edits

const notes = new Annotator({ unit: 1, source: () => picture(), onChange: () => { syncCut(); draw(); later(drawLooks, 250); }, onText: startText });
notes.tool = 'select';

// Cut out. Each result is kept in doc.cuts and notes.cut says which one is in use, so undo just works.
const cut = new Cutout({ onChange: cutChanged });
let cutDraft = null, removing = false, bench = null, cutIds = 0;
const picture = () => doc.cuts.get(notes.cut)?.bitmap || doc.image;

fillIcons();
for (const b of all('[data-tip]:not([aria-label])')) if (!b.textContent.trim()) b.setAttribute('aria-label', b.dataset.tip.split('  ')[0]);

// ── panel

const mini = { // little drawings for the frame buttons
  none: '<rect x="4" y="4" width="26" height="16" rx="1.5" fill="currentColor" opacity=".35"/>',
  glass: '<rect x="2" y="2" width="30" height="20" rx="4" fill="currentColor" opacity=".18"/><rect x="5" y="5" width="24" height="14" rx="2" fill="currentColor" opacity=".45"/>',
  browser: '<rect x="3.5" y="3.5" width="27" height="17" rx="2" fill="none" stroke="currentColor"/><path d="M4 8.5h26" stroke="currentColor"/><rect x="11" y="5" width="12" height="2" rx="1" fill="currentColor"/>',
  window: '<rect x="3.5" y="3.5" width="27" height="17" rx="2" fill="none" stroke="currentColor"/><path d="M4 8.5h26M27 5l2 2M29 5l-2 2" stroke="currentColor"/>',
  phone: '<rect x="11.5" y="1.5" width="11" height="21" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="17" cy="4.2" r=".9" fill="currentColor"/>',
  tablet: '<rect x="5" y="2.5" width="24" height="19" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  laptop: '<rect x="7" y="3.5" width="20" height="13" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 19.5h28" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/>',
  monitor: '<rect x="5" y="2.5" width="24" height="14.5" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M17 17v4M12 21.5h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
};
mini['browser-dark'] = '<rect x="3" y="3" width="28" height="18" rx="2.5" fill="currentColor"/><rect x="11" y="5" width="12" height="2" rx="1" fill="var(--well)"/><rect x="4.5" y="9" width="25" height="10.5" rx="1" fill="var(--well)"/>';
mini['window-dark'] = '<rect x="3" y="3" width="28" height="18" rx="2.5" fill="currentColor"/><path d="M26.5 5l2 2M28.500 5l-2 2" stroke="var(--well)"/><rect x="4.500" y="9" width="25" height="10.5" rx="1" fill="var(--well)"/>';
$('frames').innerHTML = FRAMES.map(([id, name]) => `<button data-frame="${id}" title="${name}" aria-label="${name}"><svg width="34" height="24" viewBox="0 0 34 24">${mini[id]}</svg></button>`).join('');
$('bgs').innerHTML = `<button data-bg="none" class="nothing" title="No background" aria-label="No background"></button><button data-bg="match" title="Match the screenshot's colours" aria-label="Match the screenshot's colours"><canvas width="60" height="60"></canvas></button>`
  + WALLS.map((w) => `<button data-bg="wall:${w}" title="${w[0].toUpperCase() + w.slice(1)}" aria-label="${w}"></button>`).join('')
  + SOLIDS.map((c) => `<button data-bg="${c}" style="--c:${c}" title="${c}" aria-label="${c}"></button>`).join('')
  + `<button id="bgAdd" title="Use your own image" aria-label="Use your own image">${icon('plus', 16)}</button>`;
$('tilts').innerHTML = TILTS.map(([id, n]) => `<button data-tilt="${id}">${n}</button>`).join('');
$('ratios').innerHTML = RATIOS.map(([id, n]) => `<button data-ratio="${id}">${n}</button>`).join('');
$('colors').innerHTML = COLORS.map((c) => `<button class="swatch" data-color="${c}" style="--c:${c}" aria-label="Colour ${c}"></button>`).join('');
$('sizes').innerHTML = [6, 10, 15].map((d, i) => `<button class="dot" data-size="${i + 1}" style="--d:${d}px" aria-label="Size ${i + 1}"></button>`).join('');
(async () => { // small tiles instead of twelve full-size pictures
  for (const w of WALLS) {
    const img = await loadBackground({ bg: `wall:${w}` }), c = document.createElement('canvas');
    c.width = c.height = 80; const s = 80 / img.height;
    c.getContext('2d').drawImage(img, (80 - img.width * s) / 2, 0, img.width * s, 80);
    document.querySelector(`[data-bg="wall:${w}"]`).style.backgroundImage = `url(${c.toDataURL('image/jpeg', 0.85)})`;
  }
})();

const BUILT_IN = [
  { ...DEFAULT_LOOK },
  { ...DEFAULT_LOOK, bg: 'wall:ridge', frame: 'browser', pad: 7, radius: 10, shadow: 60 },
  { ...DEFAULT_LOOK, bg: 'wall:dusk', frame: 'glass', pad: 9, tilt: 'left', shadow: 75 },
  { ...DEFAULT_LOOK, bg: 'wall:plaster', frame: 'laptop', pad: 7, shadow: 45 },
  { ...DEFAULT_LOOK, bg: 'wall:tide', frame: 'phone', pad: 7, shadow: 65, ratio: '4:3' },
  { ...DEFAULT_LOOK, bg: 'none', frame: 'none', pad: 0, radius: 0, shadow: 0 },
];
const sameLook = (a, b) => ['bg', 'frame', 'pad', 'radius', 'shadow', 'ratio', 'tilt'].every((k) => a[k] === b[k]);

const timers = new Map();
function later(fn, ms) { clearTimeout(timers.get(fn)); timers.set(fn, setTimeout(fn, ms)); }

async function setLook(patch, { remember = true } = {}) {
  look = { ...look, ...patch };
  wall = await loadBackground(look);
  syncPanel(); draw();
  if (remember) later(rememberLook, 400);
}
const rememberLook = () => api.setSettings({ look });
function syncPanel() {
  const mark = (attr, v) => { for (const b of all(`[data-${attr}]`)) { const on = b.dataset[attr] === v; b.classList.toggle('on', on); b.setAttribute('aria-pressed', on); } };
  mark('frame', look.frame); mark('bg', look.bg); mark('tilt', look.tilt); mark('ratio', look.ratio);
  const custom = look.bg.startsWith('data:'); $('bgAdd').classList.toggle('on', custom); $('bgAdd').style.backgroundImage = custom ? `url(${look.bg})` : '';
  for (const id of ['pad', 'radius', 'shadow', 'focus']) { const el = $(id); el.value = look[id]; el.style.setProperty('--v', `${(look[id] / el.max) * 100}%`); el.nextElementSibling.textContent = Math.round(look[id]); }
  const fixed = ['phone', 'tablet', 'laptop', 'monitor'].includes(look.frame); $('radius').disabled = fixed; $('radius').parentElement.style.opacity = fixed ? 0.4 : 1;
  $('focusRow').hidden = !(doc && isCropped(current(), look));
  const named = /browser|window/.test(look.frame); $('label').hidden = !named; $('label').placeholder = look.frame.startsWith('browser') ? 'Address, like yoursite.com' : 'Window title';
  if (document.activeElement !== $('label')) $('label').value = look.label;
  all('#looks button[data-i]').forEach((b) => b.classList.toggle('on', sameLook(look, [...BUILT_IN, ...looks][b.dataset.i])));
}

async function drawLooks() {
  if (!doc) return;
  const box = $('looks'), list = [...BUILT_IN, ...looks];
  const tiles = [];
  for (let i = 0; i < list.length; i++) {
    const l = { ...DEFAULT_LOOK, ...list[i] }, d = current(), size = finishedSize(d, l);
    const scale = Math.min(1, 200 / Math.max(size.w, size.h * 1.35));
    const b = document.createElement('button'); b.dataset.i = i; b.setAttribute('aria-label', `Look ${i + 1}`);
    b.append(compose(d, l, { wall: await loadBackground(l), palette: doc.palette, scale }).canvas);
    if (i >= BUILT_IN.length) b.insertAdjacentHTML('beforeend', `<span class="kill" title="Remove this look">${icon('close', 12)}</span>`);
    tiles.push(b);
  }
  const add = document.createElement('button'); add.id = 'addLook'; add.title = 'Save the current look'; add.setAttribute('aria-label', 'Save the current look'); add.innerHTML = icon('plus', 18); tiles.push(add);
  box.replaceChildren(...tiles); syncPanel();
}

$('panel').addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (e.target.closest('.kill')) { looks.splice(d.i - BUILT_IN.length, 1); api.setSettings({ looks }); drawLooks(); return; }
  if (d.frame) setLook({ frame: d.frame });
  if (d.bg) setLook({ bg: d.bg, ...(d.bg !== 'none' && look.pad === 0 ? { pad: 8 } : {}) });
  if (d.tilt) setLook({ tilt: d.tilt });
  if (d.ratio) setLook({ ratio: d.ratio });
  if (d.i) { const { label, focus, ...rest } = [...BUILT_IN, ...looks][d.i]; setLook(rest); }
  if (b.id === 'bgAdd') $('bgFile').click();
  if (b.id === 'addLook') { if ([...BUILT_IN, ...looks].some((l) => sameLook(l, look))) return toast('This look is already here'); looks.push({ ...look }); api.setSettings({ looks }); drawLooks(); toast('Look saved'); }
});
for (const id of ['pad', 'radius', 'shadow', 'focus']) $(id).addEventListener('input', (e) => setLook({ [id]: +e.target.value }));
$('label').addEventListener('input', (e) => setLook({ label: e.target.value }));
$('bgFile').addEventListener('change', async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try { // shrink to a sensible size so it can be remembered between sessions
    const img = await createImageBitmap(f), s = Math.min(1, 2560 / Math.max(img.width, img.height)), c = document.createElement('canvas');
    c.width = img.width * s; c.height = img.height * s; c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    setLook({ bg: c.toDataURL('image/jpeg', 0.88), ...(look.pad === 0 ? { pad: 8 } : {}) });
  } catch { toast('That file is not an image Cropfold can read'); }
});

// ── drawing the preview

const current = () => ({ image: picture(), shapes: notes.shapes, crop: notes.extra });
/** While cutting out, show the whole picture with the rest ghosted, so more can be added. */
function working() {
  if (notes.tool !== 'cutout' || !(notes.cut || cut.result)) return current();
  if (!bench || bench.width !== doc.image.width || bench.height !== doc.image.height) { bench = document.createElement('canvas'); bench.width = doc.image.width; bench.height = doc.image.height; }
  const x = bench.getContext('2d'), kept = doc.cuts.get(notes.cut);
  x.drawImage(doc.image, 0, 0);
  drawPreview(x, doc.image, cut.result || kept, { x: 0, y: 0, w: bench.width, h: bench.height }, notes.opts.unit);
  return { image: bench, shapes: notes.shapes, crop: null };
}
function cutChanged() {
  if (!doc || notes.tool !== 'cutout') return;
  if (!cut.busy && cut.result && cut.marks.length && cut.marks !== doc.cuts.get(notes.cut)?.marks) {
    notes.commit(); doc.cuts.set(++cutIds, { ...cut.result, marks: cut.marks }); notes.cut = cutIds; notes.extra = cut.result.bounds; later(drawLooks, 250);
  }
  syncStyle(); draw();
}
/** After undo or redo, line the marks up with the cutout that is now in use. */
function syncCut() {
  if (!doc || notes.tool !== 'cutout' || pointer) return;
  const kept = doc.cuts.get(notes.cut);
  if ((kept?.marks || cut.marks) === cut.marks && (kept || !cut.marks.length)) return;
  cut.job++; cut.busy = false; cut.error = ''; cut.marks = kept?.marks || []; cut.result = kept ? { bitmap: kept.bitmap, bounds: kept.bounds } : null; syncStyle();
}
let queued = false;
function draw() { if (!queued) { queued = true; requestAnimationFrame(() => { queued = false; paint(); }); } }
function paint() {
  if (!doc) return;
  const dpr = devicePixelRatio, d = working(), size = finishedSize(d, look);
  const roomW = scroll.clientWidth - 112, roomH = scroll.clientHeight - 112;
  const fit = Math.min(roomW / size.w, roomH / size.h, 1 / dpr);
  const shown = fit * zoom, scale = Math.min(1, shown * dpr);
  frame = compose(d, look, { wall, palette: doc.palette, scale, overlay: (x) => { notes.draw(x); if (notes.tool === 'cutout') { if (cut.busy && !cut.result) cut.marks.forEach((m) => drawMark(x, m)); if (cutDraft) drawMark(x, cutDraft); } } });
  view.width = frame.canvas.width; view.height = frame.canvas.height;
  vctx.drawImage(frame.canvas, 0, 0);
  const full = { w: view.width / frame.scale, h: view.height / frame.scale };
  view.style.width = `${full.w * shown}px`; view.style.height = `${full.h * shown}px`;
  stage.classList.toggle('checker', look.bg === 'none');
  $('info').hidden = false; $('info').textContent = `${Math.round(full.w)} × ${Math.round(full.h)} at ${Math.round(shown * dpr * 100)}%`;
  $('undo').disabled = !notes.undoStack.length; $('redo').disabled = !notes.redoStack.length;
}
new ResizeObserver(draw).observe(stage);
matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', draw);

// ── opening pictures

async function openDoc({ png, shapes = [], name = 'Screenshot' }) {
  let image;
  try { image = await createImageBitmap(png instanceof Blob ? png : new Blob([png])); } catch { return toast('That file is not an image Cropfold can read'); }
  stash();
  doc = { image, name, palette: paletteOf(image), cuts: new Map() };
  notes.opts.unit = shapes[0]?.unit || Math.max(1, Math.max(image.width, image.height) / 1500);
  notes.reset(shapes, null);
  show();
}
function stash() {
  if (!doc) return;
  open.delete(doc.name); open.set(doc.name, { ...doc, shapes: notes.shapes, extra: notes.extra, cut: notes.cut, unit: notes.opts.unit });
  if (open.size > 12) open.delete(open.keys().next().value);
}
function show() {
  cut.rest(); cutDraft = null; removing = false;
  zoom = 1; document.body.classList.remove('blank'); $('empty').hidden = true; board.hidden = false;
  const c = document.querySelector('[data-bg="match"] canvas'); paintMatch(c.getContext('2d'), 60, 60, doc.palette);
  setTool('select'); draw(); drawLooks(); markRecent();
}
async function openRecent(file) {
  const name = file.replace(/\.\w+$/, '');
  if (doc?.name === name) return;
  const kept = open.get(name);
  if (kept) { stash(); doc = { image: kept.image, name, palette: kept.palette, cuts: kept.cuts }; notes.opts.unit = kept.unit; notes.reset(kept.shapes, kept.extra, kept.cut); show(); return; }
  try { const r = await fetch(`/captures/${encodeURIComponent(file)}`); if (!r.ok) throw 0; await openDoc({ png: await r.blob(), name }); }
  catch { toast('That screenshot is no longer kept'); loadRecents(); }
}
async function loadRecents() {
  const list = await api.recents(), nav = $('recents');
  nav.hidden = !list.length; stage.classList.toggle('has-recents', !!list.length);
  nav.innerHTML = '';
  for (const { name, time } of list) {
    const b = document.createElement('button'), img = new Image();
    b.dataset.name = name; b.title = name; img.alt = name; img.decoding = 'async'; img.loading = 'lazy'; img.draggable = false;
    img.src = `/thumbs/${encodeURIComponent(name)}?t=${Math.round(time)}`;
    b.append(img); b.onclick = () => openRecent(name); nav.append(b);
  }
  markRecent(); draw();
}
const markRecent = () => { for (const b of all('#recents button')) b.classList.toggle('on', b.dataset.name.replace(/\.\w+$/, '') === doc?.name); };
$('recents').addEventListener('wheel', (e) => { $('recents').scrollLeft += e.deltaY; }, { passive: true });

api.onOpen(async (d) => { try { await openDoc(d); } finally { api.editorOpened(); } });
api.onEditorShown(() => { draw(); requestAnimationFrame(() => requestAnimationFrame(() => api.editorDrawn())); });
api.onRecents(() => later(loadRecents, 120));
$('open').onclick = async () => { const f = await api.openDialog(); if (f) openDoc(f); };
$('capture').onclick = $('capture2').onclick = () => api.capture();
$('settings').onclick = () => api.openSettings();
addEventListener('paste', (e) => {
  if (e.target.matches?.('input,textarea')) return;
  const f = [...e.clipboardData.files].find((x) => x.type.startsWith('image/'));
  if (f) openDoc({ png: f, name: 'Pasted' }); else toast('There is no image on the clipboard');
});
stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('drop'); });
stage.addEventListener('dragleave', (e) => { if (!stage.contains(e.relatedTarget)) stage.classList.remove('drop'); });
stage.addEventListener('drop', (e) => { e.preventDefault(); stage.classList.remove('drop'); const f = e.dataTransfer.files[0]; if (f) openDoc({ png: f, name: f.name.replace(/\.\w+$/, '') }); });

// ── tools

function syncStyle() {
  const t = notes.selected?.type || notes.tool, cutting = t === 'cutout';
  $('style').hidden = !doc || t === 'select' || t === 'crop'; $('colors').hidden = t === 'blur' || cutting; $('styleGap').hidden = $('colors').hidden; $('sizes').hidden = cutting; $('cutOpts').hidden = !cutting;
  if (!cutting) return;
  $('cutSay').textContent = cut.error || (cut.busy ? 'Finding the edges…' : !cut.marks.length ? 'Circle the object, or paint over it' : removing ? 'Paint what should go' : 'Paint to add more');
  for (const b of all('[data-cut]')) b.classList.toggle('on', b.dataset.cut === (removing ? 'remove' : 'keep'));
}
function setTool(t) {
  const was = notes.tool;
  notes.tool = t; if (t !== 'select') notes.selected = null;
  for (const b of all('[data-tool]')) b.classList.toggle('on', b.dataset.tool === t);
  if (t === 'cutout' && doc) { if (cut.image !== doc.image) { cut.setImage(doc.image); const kept = doc.cuts.get(notes.cut); if (kept) { cut.marks = kept.marks; cut.result = { bitmap: kept.bitmap, bounds: kept.bounds }; } } }
  else if (was === 'cutout') { cut.rest(); cutDraft = null; removing = false; }
  syncStyle();
  board.className = ['select'].includes(t) ? '' : t === 'text' ? 'text' : 'draw';
  markStyle(); draw();
}
function markStyle() {
  const from = notes.selected || notes;
  for (const b of all('[data-color]')) b.classList.toggle('on', b.dataset.color === from.color);
  for (const b of all('[data-size]')) b.classList.toggle('on', +b.dataset.size === from.size);
}
$('tools').addEventListener('click', (e) => { const t = e.target.closest('[data-tool]')?.dataset.tool; if (t) setTool(t); });
$('undo').onclick = () => notes.undo(); $('redo').onclick = () => notes.redo();
$('style').addEventListener('click', (e) => {
  const d = e.target.closest('button')?.dataset; if (!d) return;
  if (d.cut === 'reset') { removing = false; if (notes.cut) { notes.commit(); notes.cut = 0; notes.extra = null; } cut.setMarks([]); draw(); later(drawLooks, 250); return; }
  if (d.cut) { removing = d.cut === 'remove'; syncStyle(); return; }
  notes.restyle(d.color ? { color: d.color } : { size: +d.size }); markStyle();
  api.setSettings({ tool: { color: notes.color, size: notes.size } });
});
function startText(shape) {
  typing = typeText({ shape, parent: board, done: (t) => { typing = null; notes.addText(shape, t); }, place: (s) => {
    const p = frame.toCanvas(s.x, s.y), r = view.clientWidth / view.width; return { x: p.x * r, y: p.y * r, scale: frame.scale * r };
  } });
}
const at = (e) => { const r = view.getBoundingClientRect(); return frame.toImage((e.clientX - r.left) * view.width / r.width, (e.clientY - r.top) * view.height / r.height); };
view.addEventListener('pointerdown', (e) => {
  if (!doc || e.button !== 0) return;
  if (typing) { typing.finish(); return; }
  view.setPointerCapture(e.pointerId); pointer = true;
  const p = at(e);
  if (notes.tool === 'crop') { cropFrom = p; return; }
  if (notes.tool === 'cutout') { cutDraft = { remove: removing || e.altKey, r: 11 * notes.opts.unit, pts: [[p.x, p.y]] }; draw(); return; }
  notes.down(p);
  if (notes.tool === 'text') pointer = false;
  if (notes.tool === 'select') { syncStyle(); markStyle(); }
});
view.addEventListener('pointermove', (e) => {
  if (!pointer) return;
  const p = at(e);
  if (cropFrom) {
    const b = notes.extra || { x: 0, y: 0, w: doc.image.width, h: doc.image.height }, cl = (q) => ({ x: Math.min(b.x + b.w, Math.max(b.x, q.x)), y: Math.min(b.y + b.h, Math.max(b.y, q.y)) });
    const a = cl(cropFrom), c = cl(p); cropRect = { x: Math.round(Math.min(a.x, c.x)), y: Math.round(Math.min(a.y, c.y)), w: Math.round(Math.abs(a.x - c.x)), h: Math.round(Math.abs(a.y - c.y)) };
    const r = view.clientWidth / view.width, A = frame.toCanvas(cropRect.x, cropRect.y), B = frame.toCanvas(cropRect.x + cropRect.w, cropRect.y + cropRect.h);
    Object.assign($('cropBox').style, { left: `${A.x * r}px`, top: `${A.y * r}px`, width: `${(B.x - A.x) * r}px`, height: `${(B.y - A.y) * r}px` });
    $('cropBox').hidden = false; board.classList.add('cropping');
    return;
  }
  if (cutDraft) { cutDraft.pts.push([p.x, p.y]); draw(); return; }
  notes.move(p, e.shiftKey);
});
addEventListener('pointerup', () => {
  if (!pointer) return; pointer = false;
  if (cutDraft) { const m = cutDraft; cutDraft = null; cut.setMarks([...cut.marks, m]); return; }
  if (cropFrom) {
    cropFrom = null; $('cropBox').hidden = true; board.classList.remove('cropping');
    if (cropRect && cropRect.w > 8 && cropRect.h > 8) { notes.commit(); notes.extra = cropRect; setTool('select'); later(drawLooks, 100); }
    cropRect = null; return;
  }
  notes.up();
});
view.addEventListener('dblclick', (e) => {
  const s = notes.tool === 'select' && notes.hit(at(e));
  if (s?.type === 'text') { const text = s.text; startText(s); s.text = ''; draw(); const el = document.querySelector('.type-here'); el.value = text; el.dispatchEvent(new Event('input')); s.text = text; }
});
scroll.addEventListener('wheel', (e) => { if (e.ctrlKey && doc) { e.preventDefault(); zoom = Math.min(8, Math.max(1, zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15))); draw(); } }, { passive: false });

// ── getting the picture out

async function exportAs(action) {
  if (!doc) return;
  if (typing) typing.finish();
  if (cut.busy) await cut.done();
  try {
    const c = compose(current(), look, { wall, palette: doc.palette }).canvas;
    const r = await api.exportImage({ action, png: await toPng(c), name: doc.name, transparent: look.bg === 'none' });
    if (r?.ok) toast({ copy: 'Copied', save: `Saved as ${r.file}`, 'save-as': `Saved as ${r.file}`, path: 'File path copied', pin: 'Pinned' }[action]);
  } catch (err) { toast(`Export failed: ${err.message}`); }
}
$('copy').onclick = () => exportAs('copy'); $('save').onclick = () => exportAs('save');
$('more').onclick = (e) => { e.stopPropagation(); $('menu').hidden = !$('menu').hidden; };
$('menu').onclick = (e) => { const x = e.target.dataset.x; if (x === 'folder') api.showInFolder(); else if (x) exportAs(x); };
addEventListener('click', () => { $('menu').hidden = true; });
let toastTimer;
function toast(t) { const el = $('toast'); el.textContent = t; el.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 2200); }

addEventListener('keydown', (e) => {
  if (e.target.matches?.('input[type=text],textarea')) return;
  const c = e.code, ctrl = e.ctrlKey || e.metaKey, go = (fn) => { e.preventDefault(); fn(); };
  if (ctrl) {
    if (c === 'KeyC') return go(() => exportAs('copy'));
    if (c === 'KeyS') return go(() => exportAs(e.shiftKey ? 'save-as' : 'save'));
    if (c === 'KeyO') return go(() => $('open').click());
    if (c === 'KeyZ') return go(() => (e.shiftKey ? notes.redo() : notes.undo()));
    if (c === 'KeyY') return go(() => notes.redo());
    if (c === 'Digit0') return go(() => { zoom = 1; draw(); });
    return;
  }
  if (!doc || e.altKey) return;
  if (c === 'Delete' || c === 'Backspace') return go(() => { if (notes.remove()) setTool('select'); });
  if (c === 'Escape') return go(() => { notes.selected = null; $('menu').hidden = true; setTool('select'); });
  if (c === 'KeyV') return go(() => setTool('select'));
  if (c === 'KeyC') return go(() => setTool('crop'));
  if (TOOL_KEYS[c]) return go(() => setTool(TOOL_KEYS[c]));
});

// ── start

document.body.classList.add('blank');
(async () => {
  const s = await api.getSettings();
  looks = s.looks || []; if (s.tool) { notes.color = s.tool.color; notes.size = [1, 2, 3].includes(s.tool.size) ? s.tool.size : 2; }
  await setLook({ ...DEFAULT_LOOK, ...s.look }, { remember: false });
  setTool('select');
  await loadRecents();
  await document.fonts.load('650 20px "Instrument Sans"');
  api.editorReady();
})();
