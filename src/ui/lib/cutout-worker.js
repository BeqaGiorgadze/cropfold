// Finds the marked object and returns it on a transparent background.
// Runs MobileSAM on this computer; nothing is sent anywhere.
import * as ort from '../vendor/ort.wasm.bundle.min.mjs';

ort.env.wasm.wasmPaths = { wasm: new URL('../vendor/ort-wasm-simd-threaded.wasm', import.meta.url).href };
ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) >> 1)) : 1;
ort.env.logLevel = 'error';

const N = 256;                 // side of the model's mask grid
let encoder, decoder, pic = null, latest = 0, chain = Promise.resolve();

const load = (() => { let p; return () => (p ||= (async () => {
  const opt = { executionProviders: ['wasm'], graphOptimizationLevel: 'all' };
  const get = async (n) => new Uint8Array(await (await fetch(`/assets/models/mobile-sam-${n}.onnx`)).arrayBuffer());
  decoder = await ort.InferenceSession.create(await get('decoder'), opt);
  encoder = await ort.InferenceSession.create(await get('encoder'), opt);
})()); })();

onmessage = ({ data: m }) => {
  if (m.type === 'image') {
    chain = chain.then(async () => {
      const c = new OffscreenCanvas(m.bitmap.width, m.bitmap.height), x = c.getContext('2d', { willReadFrequently: true });
      x.drawImage(m.bitmap, 0, 0); m.bitmap.close();
      pic = { id: m.id, w: c.width, h: c.height, canvas: c, px: x.getImageData(0, 0, c.width, c.height).data, items: new Map() };
      await load();
      pic.whole = await encode({ x: 0, y: 0, w: c.width, h: c.height });
    }).catch(fail(m.id, 0));
  } else {
    latest = m.job;
    chain = chain.then(() => (m.job === latest && pic?.id === m.id ? solve(m) : null)).catch(fail(m.id, m.job));
  }
};
const fail = (id, job) => (err) => { console.error(err); postMessage({ id, job, error: String(err?.message || err) }); };

async function encode(r) {
  const s = 1024 / Math.max(r.w, r.h), w = Math.max(1, Math.round(r.w * s)), h = Math.max(1, Math.round(r.h * s));
  const c = new OffscreenCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingQuality = 'high'; x.drawImage(pic.canvas, r.x, r.y, r.w, r.h, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, f = new Float32Array(w * h * 3);
  for (let i = 0, j = 0; i < d.length; i += 4) { f[j++] = d[i]; f[j++] = d[i + 1]; f[j++] = d[i + 2]; }
  const out = await encoder.run({ input_image: new ort.Tensor('float32', f, [h, w, 3]) });
  return { ...r, s, gw: w / 4, gh: h / 4, embed: out.image_embeddings };
}

async function decode(v, pts, box, prior) {
  const p = pts.map(([x, y, l]) => [(x - v.x) * v.s, (y - v.y) * v.s, l]);
  if (box) p.push([(box.x - v.x) * v.s, (box.y - v.y) * v.s, 2], [(box.x + box.w - v.x) * v.s, (box.y + box.h - v.y) * v.s, 3]);
  else p.push([0, 0, -1]);
  const out = await decoder.run({
    image_embeddings: v.embed,
    point_coords: new ort.Tensor('float32', p.flatMap((q) => [q[0], q[1]]), [1, p.length, 2]),
    point_labels: new ort.Tensor('float32', p.map((q) => q[2]), [1, p.length]),
    mask_input: new ort.Tensor('float32', prior || new Float32Array(N * N), [1, 1, N, N]),
    has_mask_input: new ort.Tensor('float32', [prior ? 1 : 0], [1]),
    orig_im_size: new ort.Tensor('float32', [N, N], [2]),
  });
  return Float32Array.from(out.low_res_masks.data);
}

// ── turning marks into prompts

const boundsOf = (pts) => { let a = 1e9, b = 1e9, c = -1e9, d = -1e9; for (const [x, y] of pts) { a = Math.min(a, x); b = Math.min(b, y); c = Math.max(c, x); d = Math.max(d, y); } return { x: a, y: b, w: c - a, h: d - b }; };
function areaOf(pts) { let s = 0; for (let i = 0; i < pts.length; i++) { const [a, b] = pts[i], [c, d] = pts[(i + 1) % pts.length]; s += a * d - c * b; } return Math.abs(s) / 2; }

/** Did the person circle it, or paint over it? */
export function isLoop(pts) {
  if (pts.length < 8) return false;
  const b = boundsOf(pts), diag = Math.hypot(b.w, b.h), [f, l] = [pts[0], pts[pts.length - 1]];
  let len = 0; for (let i = 1; i < pts.length; i++) len += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
  return Math.hypot(f[0] - l[0], f[1] - l[1]) < diag * 0.35 && areaOf(pts) > b.w * b.h * 0.42 && len < (b.w + b.h) * 2 * 1.45;
}
function along(pts, n) {
  if (pts.length <= n) return pts;
  return Array.from({ length: n }, (_, i) => pts[Math.round((i + 0.5) * (pts.length - 1) / n)]);
}

async function solve({ id, job, marks }) {
  if (!marks.some((m) => !m.remove)) return postMessage({ id, job, final: true, empty: true });
  for (const sharp of [false, true]) {
    const seen = new Map();
    for (const m of marks) {
      const key = JSON.stringify([m.pts, sharp]);
      if (!pic.items.has(key)) pic.items.set(key, await find(m, sharp));
      seen.set(m, pic.items.get(key));
      if (job !== latest) return;
    }
    const out = paint(marks, seen);
    postMessage({ id, job, final: sharp, ...out }, out.bitmap ? [out.bitmap] : []);
  }
}

function around(o, share) {
  const pad = Math.max(o.w, o.h) * share + 8, x = Math.max(0, Math.floor(o.x - pad)), y = Math.max(0, Math.floor(o.y - pad));
  return { x, y, w: Math.min(pic.w, Math.ceil(o.x + o.w + pad)) - x, h: Math.min(pic.h, Math.ceil(o.y + o.h + pad)) - y };
}

/** Circled: try a few readings of the circle and keep the shape that fills it best. */
async function fillLoop(m, b, v) {
  const c = new OffscreenCanvas(N, N), x = c.getContext('2d', { willReadFrequently: true }), k = v.s / 4;
  x.beginPath(); m.pts.forEach(([p, q], i) => x[i ? 'lineTo' : 'moveTo']((p - v.x) * k, (q - v.y) * k)); x.closePath(); x.fill();
  const ring = x.getImageData(0, 0, N, N).data, cx = b.x + b.w / 2, cy = b.y + b.h / 2;
  const middle = [[cx, cy, 1]], spreadOut = [...middle, ...[[-1, 0], [1, 0], [0, -1], [0, 1]].map(([i, j]) => [cx + i * b.w * 0.27, cy + j * b.h * 0.27, 1])];
  let best = null, top = -1;
  for (const pts of [[], middle, spreadOut]) {
    const first = await decode(v, pts, b);
    for (const g of pts.length ? [first, await decode(v, pts, b, first)] : [first]) {
      const t = tidy(g, v, m, true); let both = 0, any = 0;
      for (let i = 0; i < N * N; i++) { const p = t.grid[i] > 0, q = ring[i * 4 + 3] > 127; both += p && q; any += p || q; }
      if (any && both / any > top + 0.015) { top = both / any; best = t; }
    }
  }
  return best;
}

/** Painted: a few points first, then twice more with the whole stroke. Far steadier than one go. */
async function settle(v, pts) {
  let g = await decode(v, pts.length > 4 ? [pts[1], pts[pts.length >> 1], pts[pts.length - 2]] : pts, null);
  for (let i = 0; i < 2; i++) g = await decode(v, pts, null, g);
  return g;
}

async function find(m, sharp) {
  const loop = isLoop(m.pts), b = boundsOf(m.pts);
  const pts = loop ? [] : along(m.pts, 7).map(([x, y]) => [x, y, 1]);
  if (!sharp) return loop ? fillLoop(m, b, pic.whole) : tidy(await settle(pic.whole, pts), pic.whole, m, false);
  if (loop) { // a circle already says where to look, so go straight to a close view of it
    const r = around(b, 0.14);
    return r.w * r.h > pic.w * pic.h * 0.7 ? pic.items.get(JSON.stringify([m.pts, false])) : fillLoop(m, b, await encode(r));
  }
  const rough = pic.items.get(JSON.stringify([m.pts, false]));
  const o = rough && spread(rough);
  if (!o) return rough;
  // Look again, closer: the object fills the model's view, so edges get far more detail.
  const r = around(o, 0.12);
  if (r.w * r.h > pic.w * pic.h * 0.7) return rough;
  const v = await encode(r), prior = new Float32Array(N * N).fill(-10);
  for (let j = 0; j < v.gh; j++) for (let i = 0; i < v.gw; i++) prior[j * N + i] = Math.max(-10, Math.min(10, sample(rough, r.x + (i + 0.5) * 4 / v.s, r.y + (j + 0.5) * 4 / v.s)));
  const fine = tidy(await decode(v, pts, o, prior), v, m, false);
  let both = 0, any = 0; // trust the close look only if it agrees on what the object is
  for (let j = 0; j < v.gh; j += 2) for (let i = 0; i < v.gw; i += 2) { const p = fine.grid[j * N + i] > 0, q = prior[j * N + i] > 0; both += p && q; any += p || q; }
  return any && both / any > 0.78 ? fine : rough;
}

/** Drop stray specks, fill pinholes, and stay inside the loop if there was one. */
function tidy(grid, v, m, loop) {
  const W = Math.ceil(v.gw), H = Math.ceil(v.gh);
  if (loop) {
    const c = new OffscreenCanvas(N, N), x = c.getContext('2d', { willReadFrequently: true }), k = v.s / 4;
    x.beginPath(); m.pts.forEach(([a, b], i) => x[i ? 'lineTo' : 'moveTo']((a - v.x) * k, (b - v.y) * k)); x.closePath();
    const b = boundsOf(m.pts); x.lineJoin = 'round'; x.lineWidth = Math.max(b.w, b.h) * k * 0.16; x.fill(); x.stroke();
    const d = x.getImageData(0, 0, N, N).data; for (let i = 0; i < N * N; i++) if (d[i * 4 + 3] < 128) grid[i] = Math.min(grid[i], -8);
  }
  const label = (inside) => {
    const seen = new Int32Array(N * N), sizes = [0], edge = [false], stack = [];
    for (let j = 0; j < H; j++) for (let i = 0; i < W; i++) {
      const at = j * N + i; if (seen[at] || (grid[at] > 0) !== inside) continue;
      const n = sizes.push(0) - 1; edge.push(false); stack.push(at); seen[at] = n;
      while (stack.length) {
        const q = stack.pop(), a = q % N, b = (q / N) | 0; sizes[n]++;
        if (!a || !b || a === W - 1 || b === H - 1) edge[n] = true;
        for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const p = (b + db) * N + a + da; if (a + da >= 0 && b + db >= 0 && a + da < W && b + db < H && !seen[p] && (grid[p] > 0) === inside) { seen[p] = n; stack.push(p); } }
      }
    }
    return { seen, sizes, edge };
  };
  const on = label(true), big = Math.max(...on.sizes);
  for (let i = 0; i < N * N; i++) if (on.seen[i] && on.sizes[on.seen[i]] < big * 0.06) grid[i] = -4;
  const off = label(false);
  for (let i = 0; i < N * N; i++) if (off.seen[i] && !off.edge[off.seen[i]] && off.sizes[off.seen[i]] < big * 0.015) grid[i] = 4;
  return { ...v, grid, embed: null };
}

function sample(v, x, y) {
  const gx = Math.max(0, Math.min(v.gw - 1.001, (x - v.x) * v.s / 4 - 0.5)), gy = Math.max(0, Math.min(v.gh - 1.001, (y - v.y) * v.s / 4 - 0.5));
  const i = gx | 0, j = gy | 0, a = gx - i, b = gy - j, g = v.grid, o = j * N + i, r = i + 1 < N ? 1 : 0, d = j + 1 < N ? N : 0;
  return (g[o] * (1 - a) + g[o + r] * a) * (1 - b) + (g[o + d] * (1 - a) + g[o + d + r] * a) * b;
}
function spread(v) {
  let a = 1e9, b = 1e9, c = -1, d = -1;
  for (let j = 0; j < v.gh; j++) for (let i = 0; i < v.gw; i++) if (v.grid[j * N + i] > 0) { a = Math.min(a, i); b = Math.min(b, j); c = Math.max(c, i); d = Math.max(d, j); }
  const k = 4 / v.s; return c < 0 ? null : { x: v.x + a * k, y: v.y + b * k, w: (c - a + 1) * k, h: (d - b + 1) * k };
}

// ── edges and colour

function blur(src, w, h, r) { // box blur, running sums
  const t = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) { let s = 0, n = 0; const o = y * w; for (let x = 0; x < Math.min(r, w); x++) { s += src[o + x]; n++; } for (let x = 0; x < w; x++) { if (x + r < w) { s += src[o + x + r]; n++; } if (x - r - 1 >= 0) { s -= src[o + x - r - 1]; n--; } t[o + x] = s / n; } }
  for (let x = 0; x < w; x++) { let s = 0, n = 0; for (let y = 0; y < Math.min(r, h); y++) { s += t[y * w + x]; n++; } for (let y = 0; y < h; y++) { if (y + r < h) { s += t[(y + r) * w + x]; n++; } if (y - r - 1 >= 0) { s -= t[(y - r - 1) * w + x]; n--; } out[y * w + x] = s / n; } }
  return out;
}

/** Soft mask for one object, snapped to the real edges in the picture (colour guided filter). */
function matte(v, alpha) {
  const o = spread(v); if (!o) return;
  const step = 4 / v.s, m = Math.ceil(step * 4 + 6);
  const X = Math.max(0, Math.floor(o.x - m)), Y = Math.max(0, Math.floor(o.y - m)), W = Math.min(pic.w, Math.ceil(o.x + o.w + m)) - X, H = Math.min(pic.h, Math.ceil(o.y + o.h + m)) - Y;
  const q = Math.max(1, Math.sqrt((W * H) / 700000)), w = Math.max(2, Math.round(W / q)), h = Math.max(2, Math.round(H / q)), n = w * h, qx = W / w, qy = H / h;
  const I = [0, 1, 2].map(() => new Float32Array(n)), p = new Float32Array(n);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    const sx = Math.min(pic.w - 1, X + ((i + 0.5) * qx | 0)), sy = Math.min(pic.h - 1, Y + ((j + 0.5) * qy | 0)), s = (sy * pic.w + sx) * 4, at = j * w + i;
    I[0][at] = pic.px[s] / 255; I[1][at] = pic.px[s + 1] / 255; I[2][at] = pic.px[s + 2] / 255; p[at] = sample(v, sx + 0.5, sy + 0.5) > 0 ? 1 : 0;
  }
  const r = Math.max(2, Math.round(Math.max(1.5, step * 1.1) / q)), eps = 2e-4, f = (a) => blur(a, w, h, r), mul = (a, b) => { const c = new Float32Array(n); for (let i = 0; i < n; i++) c[i] = a[i] * b[i]; return c; };
  const mi = I.map(f), mp = f(p), ip = I.map((c) => f(mul(c, p)));
  const V = [[0, 0], [0, 1], [0, 2], [1, 1], [1, 2], [2, 2]].map(([a, b]) => f(mul(I[a], I[b])));
  const A = [0, 1, 2, 3].map(() => new Float32Array(n));
  for (let i = 0; i < n; i++) {
    const [a, b, c] = [mi[0][i], mi[1][i], mi[2][i]], P = mp[i];
    const rr = V[0][i] - a * a + eps, rg = V[1][i] - a * b, rb = V[2][i] - a * c, gg = V[3][i] - b * b + eps, gb = V[4][i] - b * c, bb = V[5][i] - c * c + eps;
    const c0 = ip[0][i] - a * P, c1 = ip[1][i] - b * P, c2 = ip[2][i] - c * P;
    const k0 = gg * bb - gb * gb, k1 = gb * rb - rg * bb, k2 = rg * gb - gg * rb, det = rr * k0 + rg * k1 + rb * k2;
    const x = (k0 * c0 + k1 * c1 + k2 * c2) / det, y = (k1 * c0 + (rr * bb - rb * rb) * c1 + (rb * rg - rr * gb) * c2) / det, z = (k2 * c0 + (rb * rg - rr * gb) * c1 + (rr * gg - rg * rg) * c2) / det;
    A[0][i] = x; A[1][i] = y; A[2][i] = z; A[3][i] = P - x * a - y * b - z * c;
  }
  const B = A.map(f), near = blur(p, w, h, r * 2);
  for (let j = 0; j < H; j++) {
    const fy = Math.max(0, Math.min(h - 1.001, (j + 0.5) / qy - 0.5)), y0 = fy | 0, ty = fy - y0, row = (Y + j) * pic.w + X;
    for (let i = 0; i < W; i++) {
      const fx = Math.max(0, Math.min(w - 1.001, (i + 0.5) / qx - 0.5)), x0 = fx | 0, tx = fx - x0, at = y0 * w + x0, s = (row + i) * 4;
      const nr = near[at]; if (nr < 0.002) continue;
      let a = 1;
      if (nr < 0.998) {
        const w0 = (1 - tx) * (1 - ty), w1 = tx * (1 - ty), w2 = (1 - tx) * ty, w3 = tx * ty, g = (c) => c[at] * w0 + c[at + 1] * w1 + c[at + w] * w2 + c[at + w + 1] * w3;
        a = g(B[0]) * pic.px[s] / 255 + g(B[1]) * pic.px[s + 1] / 255 + g(B[2]) * pic.px[s + 2] / 255 + g(B[3]);
        a = Math.max(0, Math.min(1, (a - 0.18) / 0.64));
      }
      const u = Math.round(a * 255); if (u > alpha[row + i]) alpha[row + i] = u;
    }
  }
}

/** Apply the marks in order: Keep adds an object, Remove takes one away. */
function paint(marks, seen) {
  const { w, h, px } = pic, alpha = new Uint8ClampedArray(w * h);
  for (const m of marks) {
    const v = seen.get(m);
    if (!m.remove) { if (v) matte(v, alpha); continue; }
    // Remove what is under the stroke. If that turns out to be nearly everything,
    // the person meant just the painted bit, so only the stroke itself goes.
    const under = new Uint8ClampedArray(w * h); if (v) matte(v, under);
    let had = 0, hit = 0; for (let i = 0; i < alpha.length; i++) if (alpha[i] > 127) { had++; if (under[i] > 127) hit++; }
    const c = new OffscreenCanvas(w, h), x = c.getContext('2d', { willReadFrequently: true }), loop = isLoop(m.pts); x.lineCap = x.lineJoin = 'round';
    x.lineWidth = m.r * 2; x.beginPath(); m.pts.forEach(([a, b], i) => x[i ? 'lineTo' : 'moveTo'](a, b)); if (m.pts.length === 1) x.lineTo(m.pts[0][0] + 0.1, m.pts[0][1]);
    const whole = hit > had * 0.6;
    if (loop) { if (whole || !v) x.fill(); } else x.stroke();
    const d = x.getImageData(0, 0, w, h).data;
    for (let i = 0; i < alpha.length; i++) { const gone = Math.max(d[i * 4 + 3], whole ? 0 : under[i]); if (gone) alpha[i] = alpha[i] * (255 - gone) / 255; }
  }
  const out = new Uint8ClampedArray(w * h * 4); let a = w, b = h, c = -1, d = -1;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, v = alpha[i]; if (v < 4) continue;
    if (v > 24) { if (x < a) a = x; if (x > c) c = x; if (y < b) b = y; if (y > d) d = y; }
    let R = px[i * 4], G = px[i * 4 + 1], B = px[i * 4 + 2];
    if (v < 245) { // take the old background's tint out of soft edge pixels
      let n = 0, r = 0, g = 0, l = 0;
      for (let q = Math.max(0, y - 3); q <= Math.min(h - 1, y + 3); q++) for (let p = Math.max(0, x - 3); p <= Math.min(w - 1, x + 3); p++) { const k = q * w + p; if (alpha[k] >= 245) { n++; r += px[k * 4]; g += px[k * 4 + 1]; l += px[k * 4 + 2]; } }
      if (n) { R = r / n; G = g / n; B = l / n; }
    }
    out[i * 4] = R; out[i * 4 + 1] = G; out[i * 4 + 2] = B; out[i * 4 + 3] = v;
  }
  if (c < 0) return { empty: true };
  const cv = new OffscreenCanvas(w, h); cv.getContext('2d').putImageData(new ImageData(out, w, h), 0, 0);
  return { bitmap: cv.transferToImageBitmap(), bounds: { x: a, y: b, w: c - a + 1, h: d - b + 1 } };
}
