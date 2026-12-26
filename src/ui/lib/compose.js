// Turns a screenshot + annotations + a "look" into the finished picture.
// Used by the editor preview, by export, and by Shift+Enter in the overlay.
import { drawShapes } from './annotate.js';

export const DEFAULT_LOOK = { bg: 'match', frame: 'none', pad: 8, radius: 14, shadow: 55, ratio: 'auto', tilt: 'flat', label: '', focus: 50 };

export const WALLS = ['ridge', 'silk', 'bloom', 'tide', 'ember', 'moss', 'dusk', 'mat', 'plaster', 'neon', 'fog', 'ink'];
export const SOLIDS = ['#FFFFFF', '#EEF0F3', '#15181D', '#7A1FE0', '#2E6BFF', '#12B76A', '#FFB000'];
export const FRAMES = [
  ['none', 'None'], ['glass', 'Glass edge'], ['browser', 'Browser'], ['browser-dark', 'Browser, dark'], ['window', 'Window'], ['window-dark', 'Window, dark'],
  ['phone', 'Phone'], ['tablet', 'Tablet'], ['laptop', 'Laptop'], ['monitor', 'Monitor'],
];
export const RATIOS = [['auto', 'Auto'], ['16:9', '16:9'], ['4:3', '4:3'], ['1:1', '1:1'], ['4:5', '4:5'], ['9:16', '9:16']];
export const TILTS = [['flat', 'Flat'], ['left', 'Left'], ['right', 'Right'], ['back', 'Back']];

const canvas = (w, h) => { const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h)); return c; };
const rr = (ctx, x, y, w, h, r) => { ctx.beginPath(); ctx.roundRect(x, y, w, h, typeof r === 'number' ? Math.max(0, Math.min(r, w / 2, h / 2)) : r); };

// ── backgrounds

const wallCache = new Map();
export async function loadBackground(look) {
  if (look.bg.startsWith('wall:')) {
    if (!wallCache.has(look.bg)) wallCache.set(look.bg, fetch(`/assets/backgrounds/${look.bg.slice(5)}.jpg`).then((r) => r.blob()).then(createImageBitmap));
    return wallCache.get(look.bg);
  }
  if (look.bg.startsWith('data:')) {
    if (!wallCache.has(look.bg)) wallCache.set(look.bg, fetch(look.bg).then((r) => r.blob()).then(createImageBitmap));
    return wallCache.get(look.bg);
  }
  return null;
}

/** Pick a few strong colours out of the screenshot for the "Match" background. */
export function paletteOf(image) {
  const n = 48, c = canvas(n, n), x = c.getContext('2d', { willReadFrequently: true });
  x.drawImage(image, 0, 0, n, n);
  const d = x.getImageData(0, 0, n, n).data, bins = new Map();
  let sum = 0, seen = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    seen++;
    const [h, s, l] = hsl(d[i], d[i + 1], d[i + 2]);
    sum += l;
    if (s < 0.18 || l < 0.12 || l > 0.93) continue;
    const k = Math.round(h * 18) % 18, b = bins.get(k) || { w: 0, h: 0, s: 0 };
    const w = s * (1 - Math.abs(l - 0.5));
    b.w += w; b.h += h * w; b.s += s * w; bins.set(k, b);
  }
  const top = [...bins.values()].filter((b) => b.w > 1.2).sort((a, b) => b.w - a.w).slice(0, 3).map((b) => [b.h / b.w * 360, Math.min(0.82, Math.max(0.45, b.s / b.w))]);
  const dark = sum / Math.max(1, seen) < 0.42;
  if (!top.length) return dark ? ['#3A4250', '#566074', '#262C38', '#6C7690'] : ['#C9CFDA', '#E3E6EC', '#AEB7C6', '#D5DAE3'];
  while (top.length < 3) { const [h, s] = top[top.length - 1]; top.push([(h + (top.length === 1 ? 34 : -52) + 360) % 360, s * 0.9]); }
  const L = dark ? [0.42, 0.58, 0.3, 0.5] : [0.72, 0.82, 0.62, 0.76];
  return [top[0], top[1], top[2], top[0]].map(([h, s], i) => `hsl(${h.toFixed(0)} ${(s * 100).toFixed(0)}% ${(L[i] * 100).toFixed(0)}%)`);
}
function hsl(r, g, b) {
  r /= 255; g /= 255; b /= 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 2, d = mx - mn;
  if (!d) return [0, 0, l];
  const s = l > 0.5 ? d / (2 - mx - mn) : d / (mx + mn);
  const h = (mx === r ? (g - b) / d + (g < b ? 6 : 0) : mx === g ? (b - r) / d + 2 : (r - g) / d + 4) / 6;
  return [h, s, l];
}
export function paintMatch(ctx, w, h, [a, b, c, d]) {
  ctx.fillStyle = a; ctx.fillRect(0, 0, w, h);
  const blob = (x, y, r, color) => {
    const g = ctx.createRadialGradient(x * w, y * h, 0, x * w, y * h, r * Math.max(w, h));
    const clear = color.startsWith('#') ? color + '00' : color.replace(')', ' / 0)');
    g.addColorStop(0, color); g.addColorStop(1, clear);
    ctx.fillStyle = g; ctx.fillRect(0, 0, w, h);
  };
  blob(0.1, 0.05, 0.75, b); blob(0.95, 0.2, 0.7, c); blob(0.7, 1.05, 0.75, d); blob(0.05, 0.95, 0.6, c);
}

// ── frames. Each returns { canvas, at:{x,y,w,h,sx,sy,sw,sh} } where `at` says
// which part of the content landed where, so pointer positions can be mapped back.

const clampRatio = (cw, ch, lo, hi) => { // crop from the top when the shape is out of range
  const r = cw / ch;
  if (r < lo) return { sw: cw, sh: cw / lo };
  if (r > hi) return { sw: ch * hi, sh: ch };
  return { sw: cw, sh: ch };
};
/** Screens that are too wide for a device get more page below them instead of losing their sides. */
function extend(content, hi) {
  const cw = content.width, ch = content.height;
  if (cw / ch <= hi) return content;
  const c = canvas(cw, cw / hi), x = c.getContext('2d');
  x.drawImage(content, 0, ch - 1, cw, 1, 0, ch - 1, cw, c.height - ch + 1); // carry the last row down
  x.drawImage(content, 0, 0);
  return c;
}
export const isCropped = (doc, look) => { const c = doc.crop || { w: doc.image.width, h: doc.image.height }; return look.frame === 'phone' && c.w / c.h > 0.6; };

function frameIt(content, look) {
  if (look.frame === 'laptop') content = extend(content, 1.7);
  if (look.frame === 'monitor') content = extend(content, 2.4);
  if (look.frame === 'tablet') content = extend(content, 1.5);
  const cw = content.width, ch = content.height;
  const u = Math.max(cw, ch * 0.7) / 1000;
  const rad = (look.radius / 1000) * Math.max(cw, ch);
  const whole = { sx: 0, sy: 0, sw: cw, sh: ch };
  const put = (ctx, at, r) => { ctx.save(); rr(ctx, at.x, at.y, at.w, at.h, r); ctx.clip(); ctx.imageSmoothingQuality = 'high'; ctx.drawImage(content, at.sx, at.sy, at.sw, at.sh, at.x, at.y, at.w, at.h); ctx.restore(); };
  const [kind, tone] = look.frame.split('-');
  const dark = tone === 'dark';

  if (kind === 'glass') {
    const b = 13 * u, c = canvas(cw + b * 2, ch + b * 2), x = c.getContext('2d');
    rr(x, 0, 0, c.width, c.height, rad + b); x.fillStyle = 'rgba(255,255,255,.38)'; x.fill();
    x.lineWidth = Math.max(1, 1.2 * u); x.strokeStyle = 'rgba(255,255,255,.55)'; rr(x, x.lineWidth / 2, x.lineWidth / 2, c.width - x.lineWidth, c.height - x.lineWidth, rad + b); x.stroke();
    const at = { x: b, y: b, w: cw, h: ch, ...whole };
    x.save(); x.globalCompositeOperation = 'destination-out'; rr(x, b, b, cw, ch, rad); x.fill(); x.restore();
    put(x, at, rad);
    return { canvas: c, at };
  }
  if (kind === 'browser' || kind === 'window') {
    const web = kind === 'browser', bar = (web ? 46 : 36) * u, c = canvas(cw, ch + bar), x = c.getContext('2d');
    const r = Math.max(rad, 6 * u);
    const at = { x: 0, y: bar, w: cw, h: ch, ...whole };
    x.save(); rr(x, 0, 0, c.width, c.height, r); x.clip();
    x.fillStyle = dark ? '#24272D' : '#F1F3F5'; x.fillRect(0, 0, c.width, bar);
    x.drawImage(content, 0, bar);
    x.fillStyle = dark ? 'rgba(255,255,255,.07)' : 'rgba(20,24,29,.1)'; x.fillRect(0, bar - Math.max(1, u), c.width, Math.max(1, u));
    const ink = dark ? '#9AA2AE' : '#7B838E', mid = bar / 2;
    x.strokeStyle = x.fillStyle = ink; x.lineWidth = 1.5 * u; x.lineCap = x.lineJoin = 'round';
    const label = (look.label || '').trim();
    if (web) {
      const chev = (px, dir) => { x.beginPath(); x.moveTo(px + 3.5 * u * dir, mid - 6 * u); x.lineTo(px - 3 * u * dir, mid); x.lineTo(px + 3.5 * u * dir, mid + 6 * u); x.stroke(); };
      chev(24 * u, 1); x.globalAlpha = 0.45; chev(48 * u, -1); x.globalAlpha = 1;
      x.beginPath(); x.arc(74 * u, mid, 6 * u, -0.4, Math.PI * 1.55); x.stroke();
      const pw = Math.min(cw * 0.5, 460 * u), px = (cw - pw) / 2, ph = 27 * u;
      rr(x, px, mid - ph / 2, pw, ph, ph / 2); x.fillStyle = dark ? '#15171B' : '#FFFFFF'; x.fill();
      if (label) { x.fillStyle = dark ? '#C9CED6' : '#4A515B'; x.font = `500 ${13.5 * u}px "Instrument Sans","Segoe UI",sans-serif`; x.textAlign = 'center'; x.textBaseline = 'middle'; x.fillText(label, cw / 2, mid + 0.5 * u, pw - 24 * u); }
      x.fillStyle = ink; for (let i = 0; i < 3; i++) { x.beginPath(); x.arc(cw - 24 * u, mid + (i - 1) * 5.5 * u, 1.6 * u, 0, 7); x.fill(); }
    } else {
      if (label) { x.fillStyle = dark ? '#C9CED6' : '#4A515B'; x.font = `500 ${13 * u}px "Instrument Sans","Segoe UI",sans-serif`; x.textBaseline = 'middle'; x.fillText(label, 16 * u, mid + 0.5 * u, cw - 160 * u); }
      const g = 5 * u;
      x.beginPath(); x.moveTo(cw - 112 * u - g, mid); x.lineTo(cw - 112 * u + g, mid); x.stroke();
      x.strokeRect(cw - 68 * u - g, mid - g, g * 2, g * 2);
      x.beginPath(); x.moveTo(cw - 24 * u - g, mid - g); x.lineTo(cw - 24 * u + g, mid + g); x.moveTo(cw - 24 * u + g, mid - g); x.lineTo(cw - 24 * u - g, mid + g); x.stroke();
    }
    x.restore();
    return { canvas: c, at };
  }
  if (kind === 'phone' || kind === 'tablet') {
    const phone = kind === 'phone';
    const { sw, sh } = clampRatio(cw, ch, phone ? 0.455 : 0.68, phone ? 0.58 : 1.5);
    const small = Math.min(sw, sh), bez = small * (phone ? 0.034 : 0.04), rim = small * (phone ? 0.012 : 0.008), e = bez + rim, key = small * 0.012;
    const c = canvas(sw + e * 2 + key * 2, sh + e * 2), x = c.getContext('2d');
    const scr = small * (phone ? 0.115 : 0.035);
    x.fillStyle = '#2B2E34';
    if (phone) { rr(x, c.width - key * 2, c.height * 0.27, key * 2, c.height * 0.1, key); x.fill(); rr(x, 0, c.height * 0.2, key * 2, c.height * 0.065, key); x.fill(); rr(x, 0, c.height * 0.285, key * 2, c.height * 0.065, key); x.fill(); }
    const g = x.createLinearGradient(0, 0, c.width, c.height);
    g.addColorStop(0, '#8A9099'); g.addColorStop(0.25, '#3A3E46'); g.addColorStop(0.6, '#555B65'); g.addColorStop(1, '#23262B');
    rr(x, key, 0, c.width - key * 2, c.height, scr + e); x.fillStyle = g; x.fill();
    rr(x, key + rim, rim, sw + bez * 2, sh + bez * 2, scr + bez); x.fillStyle = '#08090B'; x.fill();
    const at = { x: key + e, y: e, w: sw, h: sh, sx: (cw - sw) * ((look.focus ?? 50) / 100), sy: 0, sw, sh };
    put(x, at, scr);
    if (phone) { x.beginPath(); x.arc(c.width / 2, e + small * 0.052, small * 0.02, 0, 7); x.fillStyle = '#08090B'; x.fill(); x.beginPath(); x.arc(c.width / 2, e + small * 0.052, small * 0.009, 0, 7); x.fillStyle = '#1C2740'; x.fill(); }
    else { x.beginPath(); x.arc(c.width / 2, rim + bez / 2, small * 0.006, 0, 7); x.fillStyle = '#1C2740'; x.fill(); }
    return { canvas: c, at };
  }
  if (kind === 'laptop' || kind === 'monitor') {
    const lap = kind === 'laptop';
    const { sw, sh } = clampRatio(cw, ch, 1.4, lap ? 1.8 : 2.4);
    const bez = sw * (lap ? 0.017 : 0.013), top = lap ? sw * 0.024 : bez, r = sw * 0.016;
    const lidW = sw + bez * 2, lidH = sh + top + bez * (lap ? 1.3 : 1.2);
    const over = lap ? sw * 0.085 : 0, deck = lap ? sw * 0.026 : 0, neck = lap ? 0 : sw * 0.105, foot = lap ? 0 : sw * 0.012;
    const c = canvas(lidW + over * 2, lidH + deck + neck + foot), x = c.getContext('2d'), lx = over;
    if (!lap) {
      const nw = sw * 0.15, fw = sw * 0.27, mid = c.width / 2;
      const ng = x.createLinearGradient(0, lidH, 0, lidH + neck); ng.addColorStop(0, '#7E848D'); ng.addColorStop(0.35, '#B5BAC2'); ng.addColorStop(1, '#C9CDD4');
      x.fillStyle = ng; x.beginPath(); x.moveTo(mid - nw / 2, lidH - 2); x.lineTo(mid + nw / 2, lidH - 2); x.lineTo(mid + nw * 0.56, lidH + neck); x.lineTo(mid - nw * 0.56, lidH + neck); x.fill();
      rr(x, mid - fw / 2, lidH + neck, fw, foot, [foot * 0.7, foot * 0.7, foot * 0.25, foot * 0.25]); x.fillStyle = '#A9AFB8'; x.fill();
    }
    rr(x, lx, 0, lidW, lidH, lap ? [r + bez, r + bez, 0, 0] : r); x.fillStyle = '#3B3F46'; x.fill();
    const hair = Math.max(1, sw * 0.0016);
    rr(x, lx + hair, hair, lidW - hair * 2, lidH - hair * (lap ? 1 : 2), lap ? [r + bez, r + bez, 0, 0] : r); x.fillStyle = '#0B0C0E'; x.fill();
    const at = { x: lx + bez, y: top, w: sw, h: sh, sx: (cw - sw) / 2, sy: 0, sw, sh };
    put(x, at, lap ? [r * 0.6, r * 0.6, 0, 0] : r * 0.35);
    if (lap) {
      x.beginPath(); x.arc(c.width / 2, top / 2, sw * 0.0032, 0, 7); x.fillStyle = '#26324B'; x.fill();
      const dg = x.createLinearGradient(0, lidH, 0, lidH + deck); dg.addColorStop(0, '#E4E7EB'); dg.addColorStop(0.35, '#BFC4CC'); dg.addColorStop(1, '#7F858F');
      rr(x, 0, lidH, c.width, deck, [deck * 0.12, deck * 0.12, deck * 0.95, deck * 0.95]); x.fillStyle = dg; x.fill();
      rr(x, c.width / 2 - sw * 0.075, lidH, sw * 0.15, deck * 0.36, [0, 0, deck * 0.32, deck * 0.32]); x.fillStyle = '#9BA1AB'; x.fill();
    }
    return { canvas: c, at };
  }
  const c = canvas(cw, ch), at = { x: 0, y: 0, w: cw, h: ch, ...whole };
  put(c.getContext('2d'), at, rad);
  return { canvas: c, at };
}

// ── tilt: a real perspective warp, done on the GPU

const POSES = { left: { ry: 20, rx: 5, rz: -2.5 }, right: { ry: -20, rx: 5, rz: 2.5 }, back: { ry: 0, rx: -30, rz: 0 } };
function corners(w, h, pose) {
  const rad = Math.PI / 180, [cx, sx, cy, sy, cz, sz] = [Math.cos(pose.rx * rad), Math.sin(pose.rx * rad), Math.cos(pose.ry * rad), Math.sin(pose.ry * rad), Math.cos(pose.rz * rad), Math.sin(pose.rz * rad)];
  const dist = Math.max(w, h) * 1.9;
  return [[-w / 2, -h / 2], [w / 2, -h / 2], [w / 2, h / 2], [-w / 2, h / 2]].map(([x, y]) => {
    let X = x * cz - y * sz, Y = x * sz + y * cz, Z = 0;
    [X, Z] = [X * cy + Z * sy, -X * sy + Z * cy];
    [Y, Z] = [Y * cx - Z * sx, Y * sx + Z * cx];
    const q = dist / (dist + Z);
    return [X * q, Y * q];
  });
}
/** 3×3 homography taking the unit square to four points. */
function squareTo(p) {
  const [[x0, y0], [x1, y1], [x2, y2], [x3, y3]] = p;
  const dx1 = x1 - x2, dx2 = x3 - x2, dx3 = x0 - x1 + x2 - x3, dy1 = y1 - y2, dy2 = y3 - y2, dy3 = y0 - y1 + y2 - y3;
  const den = dx1 * dy2 - dx2 * dy1, g = (dx3 * dy2 - dx2 * dy3) / den, h = (dx1 * dy3 - dx3 * dy1) / den;
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h, 1];
}
const invert = ([a, b, c, d, e, f, g, h, i]) => { const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, D = a * A + b * B + c * C; return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map((v) => v / D); };
const apply = (m, x, y) => { const w = m[6] * x + m[7] * y + m[8]; return { x: (m[0] * x + m[1] * y + m[2]) / w, y: (m[3] * x + m[4] * y + m[5]) / w }; };

let gl = null, prog = null;
function warp(src, m, w, h) {
  if (!gl || gl.isContextLost()) {
    gl = canvas(1, 1).getContext('webgl2', { premultipliedAlpha: true, preserveDrawingBuffer: true, antialias: false });
    if (!gl) return null;
    const sh = (t, s) => { const o = gl.createShader(t); gl.shaderSource(o, s); gl.compileShader(o); return o; };
    prog = gl.createProgram();
    gl.attachShader(prog, sh(gl.VERTEX_SHADER, '#version 300 es\nvoid main(){vec2 p=vec2(gl_VertexID&1,gl_VertexID>>1);gl_Position=vec4(p*2.-1.,0.,1.);}'));
    // Work backwards from each output pixel; soften the outline over one pixel.
    gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, `#version 300 es
      precision highp float; uniform sampler2D t; uniform mat3 inv; uniform float H; out vec4 o;
      void main(){ vec3 q=inv*vec3(gl_FragCoord.x,H-gl_FragCoord.y,1.); vec2 uv=q.xy/q.z; vec2 f=fwidth(uv);
        vec2 e=smoothstep(vec2(0.),f,uv)*smoothstep(vec2(0.),f,1.-uv); o=texture(t,uv)*e.x*e.y; }`));
    gl.linkProgram(prog);
  }
  const max = gl.getParameter(gl.MAX_TEXTURE_SIZE);
  if (Math.max(w, h, src.width, src.height) > max) return null;
  gl.canvas.width = w; gl.canvas.height = h; gl.viewport(0, 0, w, h);
  gl.useProgram(prog);
  const tex = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, src);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const ani = gl.getExtension('EXT_texture_filter_anisotropic');
  if (ani) gl.texParameterf(gl.TEXTURE_2D, ani.TEXTURE_MAX_ANISOTROPY_EXT, Math.min(8, gl.getParameter(ani.MAX_TEXTURE_MAX_ANISOTROPY_EXT)));
  gl.uniformMatrix3fv(gl.getUniformLocation(prog, 'inv'), true, m);
  gl.uniform1f(gl.getUniformLocation(prog, 'H'), h);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
  gl.deleteTexture(tex);
  return gl.canvas;
}

// ── the whole picture

const parseRatio = (r) => { const [a, b] = r.split(':').map(Number); return a / b; };

/**
 * @param {object} doc   { image, shapes, crop }
 * @param {object} look  see DEFAULT_LOOK
 * @param {object} env   { wall, palette, scale, overlay(ctx) }
 * @returns {{canvas, toImage(x,y), toCanvas(x,y), scale}} the maps are in canvas pixels
 */
export function compose(doc, look, { wall = null, palette, scale: k = 1, overlay } = {}) {
  const crop = doc.crop || { x: 0, y: 0, w: doc.image.width, h: doc.image.height };
  const content = canvas(crop.w * k, crop.h * k), x = content.getContext('2d');
  const fx = content.width / crop.w, fy = content.height / crop.h;
  x.imageSmoothingQuality = 'high';
  x.setTransform(fx, 0, 0, fy, -crop.x * fx, -crop.y * fy);
  x.drawImage(doc.image, 0, 0);
  if (overlay) overlay(x); else drawShapes(x, doc.shapes || [], doc.image);

  const { canvas: framed, at } = frameIt(content, look);
  let body = framed, bx = 0, by = 0, bw = framed.width, bh = framed.height, hom = null;
  if (POSES[look.tilt]) {
    const q = corners(framed.width, framed.height, POSES[look.tilt]);
    const minX = Math.min(...q.map((p) => p[0])) - 1, minY = Math.min(...q.map((p) => p[1])) - 1;
    bw = Math.ceil(Math.max(...q.map((p) => p[0])) - minX) + 1; bh = Math.ceil(Math.max(...q.map((p) => p[1])) - minY) + 1;
    const m = squareTo(q.map(([a, b]) => [a - minX, b - minY]));
    const warped = warp(framed, invert(m), bw, bh);
    if (warped) { body = warped; hom = { m, inv: invert(m) }; } else { bw = framed.width; bh = framed.height; }
  }

  const bare = look.bg === 'none' && look.pad === 0;
  const pad = (look.pad / 100) * Math.max(bw, bh);
  let W = bw + pad * 2, H = bh + pad * 2;
  if (look.ratio !== 'auto') { const r = parseRatio(look.ratio); if (W / H < r) W = H * r; else H = W / r; }
  const out = canvas(W, H), c = out.getContext('2d');
  W = out.width; H = out.height;
  if (wall) { const s = Math.max(W / wall.width, H / wall.height); c.imageSmoothingQuality = 'high'; c.drawImage(wall, (W - wall.width * s) / 2, (H - wall.height * s) / 2, wall.width * s, wall.height * s); }
  else if (look.bg === 'match') paintMatch(c, W, H, palette || paletteOf(doc.image));
  else if (look.bg.startsWith('#')) { c.fillStyle = look.bg; c.fillRect(0, 0, W, H); }

  bx = (W - bw) / 2; by = (H - bh) / 2;
  if (!hom) { bx = Math.round(bx); by = Math.round(by); }
  if (look.shadow > 0 && !bare) {
    const size = Math.max(bw, bh), s = look.shadow / 100;
    // Drawn far off-canvas so only the shadow lands, never a second copy of the picture.
    const far = W * 2 + bw;
    const cast = (alpha, blur, dy) => { c.save(); c.shadowColor = `rgba(8,12,22,${alpha * s})`; c.shadowBlur = blur; c.shadowOffsetX = far; c.shadowOffsetY = dy; c.drawImage(body, bx - far, by); c.restore(); };
    cast(0.5, size * 0.075 * (0.4 + s * 0.6), size * 0.028 * s);
    cast(0.34, size * 0.012, size * 0.004);
  }
  c.drawImage(body, bx, by);

  const toImage = (px, py) => {
    let X = px - bx, Y = py - by;
    if (hom) { const p = apply(hom.inv, X, Y); X = p.x * framed.width; Y = p.y * framed.height; }
    return { x: crop.x + (at.sx + (X - at.x) * (at.sw / at.w)) / fx, y: crop.y + (at.sy + (Y - at.y) * (at.sh / at.h)) / fy };
  };
  const toCanvas = (ix, iy) => {
    let X = at.x + ((ix - crop.x) * fx - at.sx) * (at.w / at.sw), Y = at.y + ((iy - crop.y) * fy - at.sy) * (at.h / at.sh);
    if (hom) { const p = apply(hom.m, X / framed.width, Y / framed.height); X = p.x; Y = p.y; }
    return { x: X + bx, y: Y + by };
  };
  return { canvas: out, toImage, toCanvas, scale: fx };
}

/** Finished size at 100%, without drawing anything big. */
export function finishedSize(doc, look) {
  const k = 0.1, r = compose({ ...doc, shapes: [] }, { ...look, bg: '#000000', shadow: 0 }, { scale: k });
  return { w: r.canvas.width / k, h: r.canvas.height / k };
}

export const toPng = (c) => new Promise((ok, no) => c.toBlob((b) => (b ? b.arrayBuffer().then(ok, no) : no(new Error('The picture is too large to export.'))), 'image/png'));
