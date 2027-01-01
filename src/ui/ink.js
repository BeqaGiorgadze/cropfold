// The see-through sheet over the screen while recording. What is drawn here is
// on the screen, so the recording picks it up like anything else.
import { Annotator, COLORS, TOOL_KEYS, typeText, boundsOf } from './lib/annotate.js';
import { choose } from './lib/snap.js';

const api = window.cropfold, $ = (id) => document.getElementById(id);
const canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d'), frame = $('frame'), count = $('count');
let area = null, k = 1, typing = null, told = '';
let hot = null, mouse = null, probes = 0, held = null; // spotlight: the object under the pointer, and a drag that starts there
let quiet = null, resting = false; // its outline is on the recording too, so it goes away once the pointer rests

const notes = new Annotator({ unit: 1, source: () => canvas, onChange: paint, onText: (shape) => {
  typing = typeText({ shape, parent: document.body, place: (s) => ({ x: s.x / k, y: s.y / k, scale: 1 / k }), done: (t) => { typing = null; notes.addText(shape, t); } });
} });
notes.tool = null; notes.color = COLORS[0];

const does = {
  setup(m) {
    canvas.width = m.width; canvas.height = m.height; area = m.area;
    k = m.width / innerWidth; notes.opts.unit = Math.max(1, k);
    Object.assign(frame.style, { left: `${area.x / k}px`, top: `${area.y / k}px`, width: `${area.w / k}px`, height: `${area.h / k}px` });
    frame.classList.toggle('full', m.full); frame.hidden = false;
    count.style.left = `${(area.x + area.w / 2) / k}px`; count.style.top = `${(area.y + area.h / 2) / k}px`;
  },
  state({ state }) { frame.classList.toggle('wait', state === 'setup' || state === 'starting'); frame.classList.toggle('paused', state === 'paused'); },
  count({ n }) { count.hidden = !n; count.textContent = n; frame.classList.toggle('wait', !!n); },
  tool({ tool }) { typing?.finish(); notes.up(); notes.tool = tool; hot = held = null; document.body.classList.toggle('draws', !!tool); paint(); if (tool === 'spot' && mouse) look(); },
  style({ color, size }) { if (color) notes.color = color; if (size) notes.size = size; },
  undo() { typing?.finish(); notes.undo(); },
  clear() { typing?.finish(); if (notes.shapes.length) { notes.commit(); notes.shapes = []; paint(); } },
  /** The highlight off, the other drawings stay. */
  dark() { const rest = notes.shapes.filter((s) => s.type !== 'spot'); if (rest.length !== notes.shapes.length) { notes.commit(); notes.shapes = rest; } hot = null; paint(); },
  reset() { typing?.finish(); notes.reset(); paint(); },
  objects(m) {
    if (m.id !== probes || notes.tool !== 'spot') return;
    if (!m.win) hot = null;
    else {
      const { steps, at } = choose({ items: m.items, drawn: [], win: m.win, unit: k });
      hot = inArea(steps[at]);
    }
    paint();
  },
};
api.onInk((m) => does[m.do](m));

function inArea(r) {
  const x = Math.max(r.x, area.x), y = Math.max(r.y, area.y), w = Math.min(r.x + r.w, area.x + area.w) - x, h = Math.min(r.y + r.h, area.y + area.h) - y;
  return w > 8 && h > 8 ? { x, y, w, h } : null;
}

const lit = () => notes.shapes.some((s) => s.type === 'spot');
/** Right click: takes away the highlight or the last drawing. With nothing left, it gives the mouse back. */
function takeBack() {
  if (typing) return typing.finish();
  if (notes.draft) { notes.draft = held = null; return paint(); }
  const last = notes.shapes.findLast((s) => s.type !== 'spot');
  if (notes.tool === 'spot' && lit()) return does.dark();
  if (notes.tool === 'spot' || !last) return api.ink('tool', null);
  notes.commit(); notes.shapes = notes.shapes.filter((s) => s !== last); paint();
}

// ── painting

const round = (r, g) => { ctx.beginPath(); ctx.roundRect(r.x - g, r.y - g, r.w + g * 2, r.h + g * 2, Math.min(10 * notes.opts.unit, (r.w + g * 2) / 2, (r.h + g * 2) / 2)); };
function paint() {
  if (!area) return;
  const u = notes.opts.unit, now = performance.now();
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.save(); ctx.beginPath(); ctx.rect(area.x, area.y, area.w, area.h); ctx.clip();
  const drawnNow = notes.draft?.type === 'spot' ? [notes.draft] : notes.shapes.filter((s) => s.type === 'spot');
  if (drawnNow.length) {
    // Dim everything, then clear the objects again.
    const t = Math.min(1, Math.max(...drawnNow.map((s) => (now - (s.born || 0)) / 200)));
    ctx.fillStyle = `rgba(16,6,36,${0.6 * t})`; ctx.fillRect(area.x, area.y, area.w, area.h);
    for (const s of drawnNow) { ctx.globalCompositeOperation = 'destination-out'; ctx.fillStyle = '#000'; round(boundsOf(s), 4 * u); ctx.fill(); }
    ctx.globalCompositeOperation = 'source-over';
    for (const s of drawnNow) { ctx.strokeStyle = s.color; ctx.lineWidth = 3 * u; round(boundsOf(s), 5.5 * u); ctx.stroke(); }
    if (t < 1) requestAnimationFrame(paint);
  }
  notes.draw(ctx);
  if (notes.tool === 'spot' && hot && !resting && !notes.draft) { ctx.strokeStyle = notes.color; ctx.lineWidth = 2 * u; ctx.setLineDash([7 * u, 5 * u]); round(hot, 3 * u); ctx.stroke(); }
  ctx.restore();
  const has = { any: notes.shapes.length > 0, lit: lit() }, state = JSON.stringify(has);
  if (state !== told) { told = state; api.ink('marks', has); }
}

// ── pointer

const at = (e) => ({ x: Math.max(area.x, Math.min(e.clientX * k, area.x + area.w)), y: Math.max(area.y, Math.min(e.clientY * k, area.y + area.h)) });
const inside = (e) => { const x = e.clientX * k, y = e.clientY * k; return x >= area.x && y >= area.y && x <= area.x + area.w && y <= area.y + area.h; };
let looking = null;
function look() { // at most a few questions a second
  if (looking) return;
  looking = setTimeout(() => { looking = null; if (notes.tool === 'spot' && mouse && !notes.draft) api.ink('probe', { id: ++probes, ...mouse }); }, 60);
}
addEventListener('contextmenu', (e) => e.preventDefault());
addEventListener('pointerdown', (e) => {
  if (!area || !notes.tool) return;
  if (e.button === 2) return takeBack();
  if (e.button !== 0 || !inside(e)) return;
  if (typing) return typing.finish();
  document.body.setPointerCapture(e.pointerId);
  const p = at(e);
  held = notes.tool === 'spot' ? p : null;
  notes.down(p);
});
addEventListener('pointermove', (e) => {
  if (!area) return;
  mouse = at(e);
  if (notes.tool === 'spot' && !held) { resting = false; clearTimeout(quiet); quiet = setTimeout(() => { resting = true; paint(); }, 900); }
  if (notes.draft || notes.drag) notes.move(mouse, e.shiftKey);
  else if (notes.tool === 'spot') look();
});
addEventListener('pointerup', () => {
  if (!held) return notes.up();
  // Spotlight: a drag marks that box, a click marks the object under the pointer. One at a time.
  const d = notes.draft, p = held; held = null; notes.draft = null;
  if (!d) return;
  const spots = notes.shapes.filter((s) => s.type === 'spot'), others = notes.shapes.filter((s) => s.type !== 'spot');
  let r = boundsOf(d);
  if (Math.hypot(r.w, r.h) < 8 * k) {
    const on = spots.some((s) => { const b = boundsOf(s); return p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h; });
    r = on ? null : hot; // a click on the lit object turns the light off
    if (!r && !spots.length) return paint();
  }
  notes.commit();
  notes.shapes = r ? [{ ...d, x: r.x, y: r.y, x2: r.x + r.w, y2: r.y + r.h, born: spots.length ? 0 : performance.now() }, ...others] : others;
  hot = null; resting = true; clearTimeout(quiet); probes++; paint();
});

// ── keys, while a drawing tool is in use

addEventListener('keydown', (e) => {
  const c = e.code, ctrl = e.ctrlKey || e.metaKey, go = (fn) => { e.preventDefault(); fn(); };
  if (c === 'Escape' && notes.tool === 'spot') return go(() => { does.dark(); api.ink('tool', null); });
  if (c === 'Escape' || (!ctrl && c === 'KeyV')) return go(() => api.ink('tool', null));
  if (ctrl && c === 'KeyZ') return go(() => (e.shiftKey ? notes.redo() : notes.undo()));
  if (ctrl && c === 'KeyY') return go(() => notes.redo());
  if (c === 'Delete' || c === 'Backspace') return go(does.clear);
  if (ctrl || e.altKey || e.repeat) return;
  const tool = c === 'KeyS' ? 'spot' : TOOL_KEYS[c];
  if (tool && !['blur', 'cutout'].includes(tool) && tool !== notes.tool) go(() => api.ink('tool', tool));
});
