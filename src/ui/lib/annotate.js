// Annotation tools shared by the capture overlay and the editor.
// Shapes live in image pixels, so they stay sharp at any zoom or export size.

export const COLORS = ['#F5333F', '#FF9F0A', '#FFD60A', '#12B76A', '#2E6BFF', '#8B3DFF', '#FFFFFF', '#15181D'];
export const TOOL_KEYS = { KeyA: 'arrow', KeyL: 'line', KeyR: 'rect', KeyO: 'ellipse', KeyP: 'pen', KeyH: 'marker', KeyT: 'text', KeyN: 'step', KeyB: 'blur', KeyX: 'cutout' };

const FONT = '"Instrument Sans", "Segoe UI Variable", "Segoe UI", sans-serif';
const clone = (v) => structuredClone(v);
const isDark = (hex) => { const n = parseInt(hex.slice(1), 16); return ((n >> 16) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000 < 150; };

export const strokeOf = (s) => [0, 2.5, 4, 7][s.size] * s.unit;
export const fontOf = (s) => [0, 17, 24, 38][s.size] * s.unit;
export const stepRadius = (s) => [0, 13, 17, 25][s.size] * s.unit;

export class Annotator {
  /** @param {{unit:number, source:()=>CanvasImageSource, onChange:()=>void, onText:(shape:object)=>void}} opts */
  constructor(opts) {
    this.opts = opts;
    this.shapes = []; this.undoStack = []; this.redoStack = [];
    this.tool = null; this.color = COLORS[0]; this.size = 2;
    this.draft = null; this.selected = null; this.drag = null;
    this.extra = null; // editor keeps its crop here, so undo covers it
    this.cut = 0;      // and which cutout is in use
  }
  reset(shapes = [], extra = null, cut = 0) {
    this.shapes = clone(shapes); this.extra = extra; this.cut = cut; this.undoStack = []; this.redoStack = [];
    this.draft = this.selected = this.drag = null;
  }
  snapshot() { return clone({ shapes: this.shapes, extra: this.extra, cut: this.cut }); }
  commit() { this.undoStack.push(this.snapshot()); if (this.undoStack.length > 100) this.undoStack.shift(); this.redoStack = []; }
  restore(s) { this.shapes = s.shapes; this.extra = s.extra; this.cut = s.cut; this.selected = this.draft = null; this.opts.onChange(); }
  undo() { if (!this.undoStack.length) return false; this.redoStack.push(this.snapshot()); this.restore(this.undoStack.pop()); return true; }
  redo() { if (!this.redoStack.length) return false; this.undoStack.push(this.snapshot()); this.restore(this.redoStack.pop()); return true; }
  remove() { if (!this.selected) return false; this.commit(); this.shapes = this.shapes.filter((s) => s !== this.selected); this.selected = null; this.opts.onChange(); return true; }
  restyle(patch) {
    Object.assign(this, patch);
    if (this.selected) { this.commit(); Object.assign(this.selected, patch); }
    this.opts.onChange();
  }

  down(p) {
    const base = { type: this.tool, x: p.x, y: p.y, x2: p.x, y2: p.y, color: this.color, size: this.size, unit: this.opts.unit };
    if (this.tool === 'select') {
      this.selected = this.hit(p);
      if (this.selected) this.drag = { at: p, before: this.snapshot(), moved: false };
      this.opts.onChange();
      return;
    }
    if (this.tool === 'text') { const s = { ...base, text: '' }; s.y -= fontOf(s) * 0.6; this.opts.onText(s); return; }
    if (this.tool === 'step') {
      this.commit();
      this.shapes.push({ ...base, n: Math.max(0, ...this.shapes.filter((s) => s.type === 'step').map((s) => s.n)) + 1 });
      this.drag = { step: true };
      this.opts.onChange();
      return;
    }
    this.draft = this.tool === 'pen' || this.tool === 'marker' ? { ...base, pts: [[p.x, p.y]] } : base;
  }
  move(p, shift) {
    if (this.drag?.step) { const s = this.shapes.at(-1); s.x = p.x; s.y = p.y; this.opts.onChange(); return; }
    if (this.drag && this.selected) {
      const dx = p.x - this.drag.at.x, dy = p.y - this.drag.at.y;
      if (!dx && !dy) return;
      if (!this.drag.moved) { this.drag.moved = true; this.undoStack.push(this.drag.before); this.redoStack = []; }
      shiftShape(this.selected, dx, dy);
      this.drag.at = p;
      this.opts.onChange();
      return;
    }
    const d = this.draft;
    if (!d) return;
    if (d.pts) {
      if (shift && d.type === 'marker') d.pts = [d.pts[0], [p.x, d.pts[0][1]]];
      else d.pts.push([p.x, p.y]);
    } else {
      let { x, y } = p;
      if (shift) {
        const dx = x - d.x, dy = y - d.y;
        if (d.type === 'arrow' || d.type === 'line') {
          const a = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4), l = Math.hypot(dx, dy);
          x = d.x + Math.cos(a) * l; y = d.y + Math.sin(a) * l;
        } else { const m = Math.max(Math.abs(dx), Math.abs(dy)); x = d.x + Math.sign(dx || 1) * m; y = d.y + Math.sign(dy || 1) * m; }
      }
      d.x2 = x; d.y2 = y;
    }
    this.opts.onChange();
  }
  up() {
    this.drag = null;
    const d = this.draft; this.draft = null;
    if (!d) return;
    const big = d.pts ? d.pts.length > 1 : Math.hypot(d.x2 - d.x, d.y2 - d.y) > 4 * this.opts.unit;
    if (big) { this.commit(); this.shapes.push(d); }
    this.opts.onChange();
  }
  addText(shape, text) {
    const existing = this.shapes.includes(shape);
    if (!text.trim()) { if (existing) { this.commit(); this.shapes = this.shapes.filter((s) => s !== shape); } this.opts.onChange(); return; }
    this.commit();
    shape.text = text;
    if (!existing) this.shapes.push(shape);
    this.opts.onChange();
  }

  hit(p) {
    for (let i = this.shapes.length - 1; i >= 0; i--) if (hits(this.shapes[i], p)) return this.shapes[i];
    return null;
  }
  draw(ctx, { selection = true } = {}) {
    const list = this.draft ? [...this.shapes, this.draft] : this.shapes;
    drawShapes(ctx, list, this.opts.source());
    if (selection && this.selected) {
      const b = boundsOf(this.selected), g = 6 * this.opts.unit;
      ctx.save();
      ctx.strokeStyle = '#7A1FE0'; ctx.lineWidth = 1.5 * this.opts.unit; ctx.setLineDash([5 * this.opts.unit, 4 * this.opts.unit]);
      ctx.strokeRect(b.x - g, b.y - g, b.w + g * 2, b.h + g * 2);
      ctx.restore();
    }
  }
}

function shiftShape(s, dx, dy) {
  s.x += dx; s.y += dy; s.x2 += dx; s.y2 += dy;
  if (s.pts) for (const p of s.pts) { p[0] += dx; p[1] += dy; }
}

const measure = document.createElement('canvas').getContext('2d');
function textBox(s) {
  const f = fontOf(s); measure.font = `650 ${f}px ${FONT}`;
  const lines = s.text.split('\n');
  return { w: Math.max(...lines.map((l) => measure.measureText(l).width)), h: lines.length * f * 1.25, lines, f };
}
export function boundsOf(s) {
  if (s.pts) { const xs = s.pts.map((p) => p[0]), ys = s.pts.map((p) => p[1]); const x = Math.min(...xs), y = Math.min(...ys); return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y }; }
  if (s.type === 'text') { const b = textBox(s); return { x: s.x, y: s.y, w: b.w, h: b.h }; }
  if (s.type === 'step') { const r = stepRadius(s); return { x: s.x - r, y: s.y - r, w: r * 2, h: r * 2 }; }
  return { x: Math.min(s.x, s.x2), y: Math.min(s.y, s.y2), w: Math.abs(s.x2 - s.x), h: Math.abs(s.y2 - s.y) };
}
const segDist = (p, a, b, c, d) => { const l = (c - a) ** 2 + (d - b) ** 2; const t = l ? Math.max(0, Math.min(1, ((p.x - a) * (c - a) + (p.y - b) * (d - b)) / l)) : 0; return Math.hypot(p.x - a - t * (c - a), p.y - b - t * (d - b)); };
function hits(s, p) {
  const tol = strokeOf(s) / 2 + 7 * s.unit;
  if (s.type === 'arrow' || s.type === 'line') return segDist(p, s.x, s.y, s.x2, s.y2) < tol;
  if (s.pts) { const t = s.type === 'marker' ? tol + strokeOf(s) * 2 : tol; for (let i = 1; i < s.pts.length; i++) if (segDist(p, ...s.pts[i - 1], ...s.pts[i]) < t) return true; return false; }
  const b = boundsOf(s), g = 6 * s.unit;
  return p.x > b.x - g && p.y > b.y - g && p.x < b.x + b.w + g && p.y < b.y + b.h + g;
}

export function drawShapes(ctx, shapes, source) {
  // Blur sits under everything else so arrows and text stay readable on top of it.
  for (const s of shapes) if (s.type === 'blur') drawBlur(ctx, s, source);
  for (const s of shapes) if (s.type !== 'blur') drawShape(ctx, s);
}

const tiny = document.createElement('canvas');
function drawBlur(ctx, s, source) {
  const b = boundsOf(s);
  const x = Math.max(0, Math.round(b.x)), y = Math.max(0, Math.round(b.y));
  const w = Math.min(source.width - x, Math.round(b.w)), h = Math.min(source.height - y, Math.round(b.h));
  if (w < 2 || h < 2) return;
  // Averages into large blocks, so the original text cannot be read back.
  const block = Math.max(10 * s.unit, Math.min(w, h) / 5) * [0, 0.8, 1, 1.5][s.size];
  tiny.width = Math.max(1, Math.round(w / block)); tiny.height = Math.max(1, Math.round(h / block));
  const t = tiny.getContext('2d');
  t.imageSmoothingEnabled = true; t.imageSmoothingQuality = 'high';
  t.drawImage(source, x, y, w, h, 0, 0, tiny.width, tiny.height);
  ctx.save(); ctx.imageSmoothingEnabled = false;
  ctx.drawImage(tiny, x, y, w, h);
  ctx.restore();
}

function drawShape(ctx, s) {
  const w = strokeOf(s);
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = s.color; ctx.lineWidth = w; ctx.lineCap = ctx.lineJoin = 'round';
  switch (s.type) {
    case 'line': ctx.beginPath(); ctx.moveTo(s.x, s.y); ctx.lineTo(s.x2, s.y2); ctx.stroke(); break;
    case 'arrow': {
      const len = Math.hypot(s.x2 - s.x, s.y2 - s.y); if (len < 1) break;
      const a = Math.atan2(s.y2 - s.y, s.x2 - s.x), head = Math.min(len * 0.6, w * 3.6 + 6 * s.unit), half = head * 0.46;
      ctx.translate(s.x2, s.y2); ctx.rotate(a);
      // Tapered shaft into a solid head: reads clearly even when small.
      ctx.beginPath();
      ctx.moveTo(-len, -w * 0.22); ctx.lineTo(-head * 0.86, -w * 0.62); ctx.lineTo(-head, -half); ctx.lineTo(0, 0);
      ctx.lineTo(-head, half); ctx.lineTo(-head * 0.86, w * 0.62); ctx.lineTo(-len, w * 0.22); ctx.closePath();
      ctx.lineWidth = w * 0.45; ctx.fill(); ctx.stroke();
      break;
    }
    case 'rect': { const b = boundsOf(s); ctx.beginPath(); ctx.roundRect(b.x, b.y, b.w, b.h, Math.min(5 * s.unit, b.w / 2, b.h / 2)); ctx.stroke(); break; }
    case 'ellipse': { const b = boundsOf(s); ctx.beginPath(); ctx.ellipse(b.x + b.w / 2, b.y + b.h / 2, b.w / 2, b.h / 2, 0, 0, Math.PI * 2); ctx.stroke(); break; }
    case 'pen': case 'marker': {
      if (s.type === 'marker') { ctx.globalCompositeOperation = isDark(s.color) ? 'source-over' : 'multiply'; ctx.globalAlpha = 0.5; ctx.lineWidth = w * 4.5; ctx.lineCap = 'butt'; }
      ctx.beginPath(); ctx.moveTo(...s.pts[0]);
      for (let i = 1; i < s.pts.length - 1; i++) { const [x, y] = s.pts[i], [nx, ny] = s.pts[i + 1]; ctx.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2); }
      ctx.lineTo(...s.pts.at(-1)); ctx.stroke();
      break;
    }
    case 'text': {
      const { lines, f } = textBox(s);
      ctx.font = `650 ${f}px ${FONT}`; ctx.textBaseline = 'middle';
      ctx.strokeStyle = isDark(s.color) ? '#FFFFFF' : '#15181D'; ctx.lineWidth = f * 0.2;
      lines.forEach((l, i) => ctx.strokeText(l, s.x, s.y + f * 1.25 * (i + 0.5)));
      lines.forEach((l, i) => ctx.fillText(l, s.x, s.y + f * 1.25 * (i + 0.5)));
      break;
    }
    case 'step': {
      const r = stepRadius(s);
      ctx.beginPath(); ctx.arc(s.x, s.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = isDark(s.color) ? '#FFFFFF' : '#15181D'; ctx.lineWidth = r * 0.13; ctx.stroke();
      ctx.fillStyle = ctx.strokeStyle; ctx.font = `700 ${r * (s.n > 9 ? 0.95 : 1.15)}px ${FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'alphabetic';
      const m = ctx.measureText(String(s.n));
      ctx.fillText(String(s.n), s.x, s.y + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2);
      break;
    }
  }
  ctx.restore();
}

/** Inline text box. `place` maps image pixels to CSS pixels: {x, y, scale}. */
export function typeText({ shape, parent, place, done }) {
  const el = document.createElement('textarea');
  el.className = 'type-here'; el.value = shape.text; el.rows = 1; el.spellcheck = false; el.placeholder = 'Type';
  const p = place(shape), f = fontOf(shape) * p.scale;
  Object.assign(el.style, { left: `${p.x}px`, top: `${p.y}px`, font: `650 ${f}px/1.25 ${FONT}`, color: shape.color });
  const fit = () => { el.style.width = '0'; el.style.height = '0'; el.style.width = `${Math.max(f * 2.6, el.scrollWidth + f * 0.4)}px`; el.style.height = `${Math.max(f * 1.25, el.scrollHeight)}px`; };
  let over = false;
  const finish = () => { if (over) return; over = true; const v = el.value.replace(/\s+$/, ''); el.remove(); done(v); };
  el.addEventListener('input', fit);
  el.addEventListener('blur', finish);
  el.addEventListener('pointerdown', (e) => e.stopPropagation());
  el.addEventListener('keydown', (e) => { e.stopPropagation(); if (e.key === 'Escape' || (e.key === 'Enter' && !e.shiftKey)) { e.preventDefault(); finish(); } });
  parent.append(el); fit();
  setTimeout(() => el.focus(), 0);
  return { finish };
}
