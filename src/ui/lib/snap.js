// Chooses which object to outline while Alt is held, and finds edges in the picture.
// Rectangles are { x, y, w, h } in image pixels.

const area = (r) => r.w * r.h;
const holds = (r, x, y) => x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h;
const near = (a, b, d = 4) => Math.abs(a.x - b.x) <= d && Math.abs(a.y - b.y) <= d && Math.abs(a.x + a.w - b.x - b.w) <= d && Math.abs(a.y + a.h - b.y - b.h) <= d;
export const same = (a, b) => !!a && !!b && near(a, b);

function clip(r, to) {
  const x = Math.max(r.x, to.x), y = Math.max(r.y, to.y);
  return { ...r, x, y, w: Math.min(r.x + r.w, to.x + to.w) - x, h: Math.min(r.y + r.h, to.y + to.h) - y };
}

/**
 * items:  objects under the pointer as Windows describes them, any order
 * drawn:  rectangles found in the picture around the pointer
 * win:    the window under the pointer
 * unit:   image pixels per CSS pixel
 * Returns { steps, at }: every choice from small to large, and the best one.
 */
export function choose({ items, drawn, win, unit = 1 }) {
  const min = (r) => r.w >= 16 * unit && r.h >= 12 * unit;
  const whole = area(win) * 0.92;
  const steps = [];
  const add = (r) => {
    if (!min(r)) return;
    const twin = steps.find((s) => near(s, r));
    if (!twin) steps.push(r);
    else if (r.kind === 'video' || (r.kind === 'player' && twin.kind !== 'video')) twin.kind = r.kind;
  };
  for (const i of items) add(clip(i, win));
  // Windows is exact when it knows the object. Use the picture only where it is vague.
  const smallest = Math.min(Infinity, ...steps.filter((s) => s.kind !== 'page').map(area));
  if (smallest > area(win) * 0.35) for (const d of drawn) add(clip({ ...d, kind: 'drawn' }, win));
  steps.sort((a, b) => area(a) - area(b));
  steps.push({ ...win, kind: 'window' });
  if (steps.length > 1 && near(steps.at(-2), win)) steps.splice(-2, 1);
  return { steps, at: best(steps, whole, unit) };
}

function best(steps, whole, unit) {
  // A video wins over the buttons and captions lying on it.
  const film = steps.findIndex((s) => s.kind === 'video' && s.w >= 120 * unit && s.h >= 68 * unit);
  const player = steps.findLastIndex((s) => s.kind === 'player' && s.w >= 200 * unit && s.h >= 110 * unit && s.w > s.h * 0.5
    && (film < 0 ? area(s) < whole : area(s) <= area(steps[film]) * 1.35));
  if (player >= 0 && player >= film) return player;
  if (film >= 0) return film;
  for (let i = 0; i < steps.length - 1; i++) {
    const s = steps[i], up = steps[i + 1];
    if (s.kind === 'page' || area(s) >= whole) continue;
    if (s.w < 24 * unit || s.h < 18 * unit) continue;
    // The words on a button mean the button, a line of a paragraph means the paragraph.
    if (s.kind === 'text' && !['page', 'window'].includes(up.kind) && area(up) <= area(s) * 5 && area(up) < whole * 0.4) continue;
    return i;
  }
  const page = steps.findIndex((s) => s.kind === 'page');
  return page >= 0 ? page : steps.length - 1;
}

/** Straight edges in the frozen screen, counted once so any side can be checked instantly. */
export class Edges {
  constructor(pixels, width, height) {
    this.w = width; this.h = height;
    const v = this.v = new Uint16Array(width * (height + 1)); // v[y][x]: edges between x-1 and x, in rows above y
    const h = this.across = new Uint16Array((width + 1) * height); // same, sideways: edges between y-1 and y
    const T = 14;
    for (let y = 0; y < height; y++) {
      const row = y * width, hr = y * (width + 1);
      for (let x = 0; x < width; x++) {
        const p = pixels[row + x], r = p & 255, g = (p >> 8) & 255, b = (p >> 16) & 255;
        let e = 0;
        if (x) { const q = pixels[row + x - 1]; e = Math.abs(r - (q & 255)) + Math.abs(g - ((q >> 8) & 255)) + Math.abs(b - ((q >> 16) & 255)) > T ? 1 : 0; }
        v[row + width + x] = v[row + x] + e;
        e = 0;
        if (y) { const q = pixels[row - width + x]; e = Math.abs(r - (q & 255)) + Math.abs(g - ((q >> 8) & 255)) + Math.abs(b - ((q >> 16) & 255)) > T ? 1 : 0; }
        h[hr + x + 1] = h[hr + x] + e;
      }
    }
  }
  /** Share of a side that is a visible line, 0 to 1. */
  upright(x, y1, y2) { return x <= 0 || x >= this.w ? 0 : (this.v[y2 * this.w + x] - this.v[y1 * this.w + x]) / Math.max(1, y2 - y1); }
  level(y, x1, x2) { const r = y * (this.w + 1); return y <= 0 || y >= this.h ? 0 : (this.across[r + x2] - this.across[r + x1]) / Math.max(1, x2 - x1); }

  /** Rectangles drawn around a point, smallest first. */
  around(px, py, win, unit = 1) {
    const x1 = Math.max(0, win.x), y1 = Math.max(0, win.y), x2 = Math.min(this.w, win.x + win.w), y2 = Math.min(this.h, win.y + win.h);
    const reach = Math.round(14 * unit), most = 60;
    const list = (from, to, step, strength) => {
      const out = [];
      for (let p = from; p !== to && out.length < most; p += step) if (strength(p) >= 0.5 && strength(p + 2 * step) < 0.5 && strength(p + 3 * step) < 0.5) out.push(p);
      return out;
    };
    // A side must be a line for a little way beside the pointer, with calm just
    // outside it: that leaves out the texture inside photos and videos.
    const ya = Math.max(y1, py - reach), yb = Math.min(y2, py + reach), xa = Math.max(x1, px - reach), xb = Math.min(x2, px + reach);
    const L = list(px, x1 - 1, -1, (x) => this.upright(x, ya, yb)), R = list(px + 1, x2 + 1, 1, (x) => this.upright(x, ya, yb));
    const T = list(py, y1 - 1, -1, (y) => this.level(y, xa, xb)), B = list(py + 1, y2 + 1, 1, (y) => this.level(y, xa, xb));
    // The window's own border counts as a side too.
    L.push(x1); R.push(x2); T.push(y1); B.push(y2);
    const cut = Math.round(14 * unit), found = []; // corners may be round
    const side = (n) => Math.min(cut, n * 0.25) | 0, tip = Math.round(10 * unit), until = performance.now() + 25;
    // Drawn along its whole length, and still there close to both corners.
    const line = (f, p, a, b) => f(p, a, b) > 0.86 && (b - a < tip * 2 || (f(p, a, a + tip) > 0.5 && f(p, b - tip, b) > 0.5));
    const up = this.upright.bind(this), flat = this.level.bind(this);
    for (const l of L) for (const r of R) {
      if (performance.now() > until) break;
      const w = r - l; if (w < 40 * unit) continue;
      const cx = side(w);
      const tops = T.filter((t) => t === y1 || line(flat, t, l + cx, r - cx));
      if (!tops.length) continue;
      const lows = B.filter((b) => b === y2 || line(flat, b, l + cx, r - cx));
      for (const t of tops) for (const b of lows) {
        const h = b - t; if (h < 24 * unit) continue;
        const cy = side(h);
        if (l !== x1 && !line(up, l, t + cy, b - cy)) continue;
        if (r !== x2 && !line(up, r, t + cy, b - cy)) continue;
        if ((l === x1) + (r === x2) + (t === y1) + (b === y2) > 3) continue;
        found.push({ x: l, y: t, w, h });
      }
    }
    found.sort((a, b) => area(a) - area(b));
    const out = [];
    for (const f of found) if (out.length < 12 && !out.some((o) => near(o, f, 4 * unit))) out.push(f);
    return out;
  }

  /** Move each side by a pixel or two when the visible line is right beside it. */
  tidy(r) {
    let x1 = Math.round(r.x), y1 = Math.round(r.y), x2 = Math.round(r.x + r.w), y2 = Math.round(r.y + r.h);
    if (x2 - x1 < 12 || y2 - y1 < 12) return { ...r, x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
    const pull = (p, f) => { if (f(p) > 0.5) return p; for (const d of [1, -1, 2, -2]) if (f(p + d) > 0.85) return p + d; return p; };
    const [a, b, c, d] = [x1, x2, y1, y2];
    x1 = pull(a, (x) => this.upright(x, c, d)); x2 = pull(b, (x) => this.upright(x, c, d));
    y1 = pull(c, (y) => this.level(y, a, b)); y2 = pull(d, (y) => this.level(y, a, b));
    return { ...r, x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }
}
export { holds };
