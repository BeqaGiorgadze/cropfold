'use strict';
// Runs as its own small process. Asks Windows (UI Automation, the interface
// screen readers use) which objects lie under a point: buttons, pictures,
// panels, video players. Apart from the app because another program can be slow
// to answer or hang, and that must never freeze a capture.
//
// in:  { probe: id, hwnd, x, y } | { forget: true }
// out: { id, hwnd, items: [{ x, y, w, h, kind }], more }   physical pixels, outermost first
//
// Only outlines and a kind leave this process, never names or text.

const koffi = require('koffi');
const ole32 = koffi.load('ole32.dll');
const CoInitializeEx = ole32.func('int32_t __stdcall CoInitializeEx(void *reserved, uint32_t flags)');
const CoCreateInstance = ole32.func('int32_t __stdcall CoCreateInstance(void *clsid, void *outer, uint32_t ctx, void *iid, void *out)');
const SysFreeString = koffi.load('oleaut32.dll').func('void __stdcall SysFreeString(uintptr_t s)');

const guid = (s) => {
  const h = s.replace(/-/g, ''), b = Buffer.from(h, 'hex');
  return Buffer.concat([b.subarray(0, 4).reverse(), b.subarray(4, 6).reverse(), b.subarray(6, 8).reverse(), b.subarray(8)]);
};
const P = 'uintptr_t', slot = Buffer.alloc(8);
const sig = {};
/** Call entry `n` of a COM object's method table. */
function call(obj, n, types, ...args) {
  const proto = sig[types.join()] ||= koffi.proto('__stdcall', `Com${Object.keys(sig).length}`, 'int32_t', [P, ...types]);
  const table = koffi.decode(BigInt(obj), 'uintptr_t');
  const fn = koffi.decode(BigInt(table) + BigInt(n * 8), 'uintptr_t');
  return koffi.call(BigInt(fn), proto, obj, ...args);
}
/** Same, for methods whose last argument receives a pointer. 0n when it failed. */
function ask(obj, n, types, ...args) {
  slot.fill(0);
  return call(obj, n, [...types, 'void *'], ...args, slot) < 0 ? 0n : slot.readBigUInt64LE();
}
const release = (obj) => { if (obj) call(obj, 2, []); };

const CHILDREN = 2, ELEMENT = 1;
const PROPS = { rect: 30001, type: 30003, className: 30012, id: 30011, typeName: 30004, offscreen: 30022, name: 30005 };
let uia = 0n, all = 0n, cache = 0n;

function start() {
  CoInitializeEx(null, 0);
  const make = (cls, iid) => { slot.fill(0); return CoCreateInstance(guid(cls), null, 1, guid(iid), slot) < 0 ? 0n : slot.readBigUInt64LE(); };
  uia = make('e22ad333-b25f-460c-83d0-0581107395c9', '34723aff-0c9d-49d0-9896-7ab52df8cd8a'); // Windows 8 and later
  if (uia) { call(uia, 61, ['uint32_t'], 1000); call(uia, 63, ['uint32_t'], 1500); }           // don't wait long for a stuck app
  else uia = make('ff48dba4-60ef-4201-aa87-54103eef594e', '30cbe57d-d9d0-452a-ab13-7ac5ac4825ee');
  if (!uia) throw new Error('UI Automation is not available');
  all = ask(uia, 21, []);
  cache = ask(uia, 20, []);
  for (const p of Object.values(PROPS)) call(cache, 3, ['int'], p);
  const raw = ask(uia, 17, []);
  if (raw) { call(cache, 9, [P], raw); release(raw); }
  call(cache, 7, ['int'], ELEMENT);
}

const box = Buffer.alloc(16), num = Buffer.alloc(4);
function text(el, n) {
  const s = ask(el, n, []);
  if (!s) return '';
  try { return koffi.decode(s, 'char16_t', -1).slice(0, 300); } catch { return ''; } finally { SysFreeString(s); }
}
const PLAYER = /(^|[\s_-])(video-?player|player|video-js|jwplayer|plyr|video-stream)([\s_-]|$)/i;
const NAMES = { 50020: 'text', 50006: 'image', 50030: 'page', 50032: 'window', 50000: 'control', 50005: 'control' };
const HOLDERS = new Set([50026, 50033, 50025, 50030]); // group, pane, custom, document

function read(el) {
  box.fill(0); num.fill(0);
  call(el, 75, ['void *'], box);
  const l = box.readInt32LE(0), t = box.readInt32LE(4), r = box.readInt32LE(8), b = box.readInt32LE(12);
  call(el, 53, ['void *'], num); const type = num.readInt32LE();
  num.fill(0); call(el, 70, ['void *'], num); const hidden = num.readInt32LE() !== 0;
  return { el, x: l, y: t, w: r - l, h: b - t, type, hidden, kind: null, kids: null, at: 0 };
}
/** Looked up only for objects under the pointer, as it takes a few more calls. */
function kindOf(n) {
  if (n.kind) return n.kind;
  let kind = NAMES[n.type] || 'group';
  if (HOLDERS.has(n.type) && n.type !== 50030) {
    if (/^video$/i.test(text(n.el, 54)) || /^video$/i.test(text(n.el, 62))) kind = 'video';
    else if (PLAYER.test(text(n.el, 62)) || PLAYER.test(text(n.el, 61)) || /\b(video|media) player\b/i.test(text(n.el, 55))) kind = 'player';
  }
  return (n.kind = kind);
}

const roots = new Map(); // window handle → its outermost object
function drop(n) { for (const k of n.kids || []) drop(k); release(n.el); n.el = 0n; n.kids = null; }
function forget() { for (const n of roots.values()) drop(n); roots.clear(); last = null; answer = ''; clearTimeout(timer); }

const has = (n, x, y) => x >= n.x && y >= n.y && x < n.x + n.w && y < n.y + n.h;

/** A big page or panel that claims to be empty is probably still being filled in. */
const unfinished = (n, root) => HOLDERS.has(n.type) && n.kind !== 'video' && n.kind !== 'player' && n.w * n.h > root.w * root.h * 0.12;

/** Read a node's children once. Large empty ones are asked again: browsers only
    start describing a page after the first question, so it fills in late. */
function kidsOf(n, root) {
  const now = Date.now();
  const mayGrow = n.kids && !n.kids.length && unfinished(n, root);
  if (n.kids && !(mayGrow && now - n.at > 120 && now - root.born < 6000)) return n.kids;
  n.at = now;
  const list = ask(n.el, 8, ['int', P, P], CHILDREN, all, cache);
  n.kids = [];
  if (!list) return n.kids;
  num.fill(0); call(list, 3, ['void *'], num);
  const count = Math.min(num.readInt32LE(), 1500);
  for (let i = 0; i < count; i++) { const el = ask(list, 4, ['int'], i); if (el) n.kids.push(read(el)); }
  release(list);
  return n.kids;
}

function probe({ probe: id, hwnd, x, y }) {
  let root = roots.get(hwnd);
  if (!root) {
    let el = ask(uia, 10, ['intptr_t', P], BigInt(hwnd), cache);
    if (!el) { const plain = ask(uia, 6, ['intptr_t'], BigInt(hwnd)); el = plain && ask(plain, 9, [P], cache); release(plain); }
    if (!el) return { id, hwnd, items: [], more: false };
    root = { ...read(el), born: Date.now() };
    roots.set(hwnd, root);
  }
  const items = [], until = Date.now() + 1200;
  let steps = 0, empty = false;
  const walk = (n, depth) => {
    if (depth > 90 || ++steps > 500 || Date.now() > until) return;
    const kids = kidsOf(n, root);
    if (!kids.length && (n === root || unfinished(n, root))) empty = true;
    for (const k of kids) {
      if (k.w <= 0 || k.h <= 0) { if (!k.hidden && k.type !== 50020) walk(k, depth + 4); continue; } // a box of no size can still hold things
      if (k.hidden || !has(k, x, y)) continue;
      items.push({ x: k.x, y: k.y, w: k.w, h: k.h, kind: kindOf(k) });
      walk(k, depth + 1);
    }
  };
  walk(root, 0);
  return { id, hwnd, items, more: empty && Date.now() - root.born < 2500 };
}

// Only the newest question matters: the pointer has already moved on from the others.
let next = null, last = null, timer = null, answer = '';
function work() {
  const q = next; next = null;
  if (!q) return;
  clearTimeout(timer);
  let a;
  try { a = probe(q); } catch (err) { a = { id: q.probe, hwnd: q.hwnd, items: [], more: false, error: String(err?.message || err) }; }
  const said = JSON.stringify(a);
  last = q;
  if (said !== answer) process.send(a); // asking again rarely changes anything
  answer = said;
  if (a.more) timer = setTimeout(() => { if (!next && last) { next = last; work(); } }, 180);
}

let broken = null;
try { start(); } catch (err) { broken = String(err?.message || err); }
process.on('message', (m) => {
  if (m.forget) { next = null; if (!broken) forget(); return; }
  if (broken) { process.send({ id: m.probe, hwnd: m.hwnd, items: [], more: false, error: broken }); return; }
  if (!next) setImmediate(work);
  next = m;
});
process.on('disconnect', () => process.exit(0));
