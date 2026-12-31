'use strict';
// Thin Win32 layer: grabs screen pixels with GDI and lists windows so the
// overlay can snap to them. Everything here is optional; if it fails to load,
// main.js falls back to Electron's desktopCapturer and window snapping is off.

let api = null;

function load() {
  if (process.platform !== 'win32') return null;
  const koffi = require('koffi');
  const user32 = koffi.load('user32.dll');
  const gdi32 = koffi.load('gdi32.dll');
  const dwm = koffi.load('dwmapi.dll');
  const k32 = koffi.load('kernel32.dll');
  koffi.proto('bool __stdcall CropfoldEnumProc(intptr_t hwnd, intptr_t lParam)');
  return {
    EnumWindows: user32.func('bool __stdcall EnumWindows(CropfoldEnumProc *cb, intptr_t lParam)'),
    IsWindowVisible: user32.func('bool __stdcall IsWindowVisible(intptr_t hwnd)'),
    IsIconic: user32.func('bool __stdcall IsIconic(intptr_t hwnd)'),
    GetWindowLongPtrW: user32.func('intptr_t __stdcall GetWindowLongPtrW(intptr_t hwnd, int index)'),
    GetWindowTextW: user32.func('int __stdcall GetWindowTextW(intptr_t hwnd, void *buf, int max)'),
    GetClassNameW: user32.func('int __stdcall GetClassNameW(intptr_t hwnd, void *buf, int max)'),
    GetWindowRect: user32.func('bool __stdcall GetWindowRect(intptr_t hwnd, void *rect)'),
    GetWindowThreadProcessId: user32.func('uint32_t __stdcall GetWindowThreadProcessId(intptr_t hwnd, void *pid)'),
    DwmGetWindowAttribute: dwm.func('int32_t __stdcall DwmGetWindowAttribute(intptr_t hwnd, uint32_t attr, void *out, uint32_t size)'),
    GetDC: user32.func('intptr_t __stdcall GetDC(intptr_t hwnd)'),
    ReleaseDC: user32.func('int __stdcall ReleaseDC(intptr_t hwnd, intptr_t dc)'),
    CreateCompatibleDC: gdi32.func('intptr_t __stdcall CreateCompatibleDC(intptr_t dc)'),
    CreateCompatibleBitmap: gdi32.func('intptr_t __stdcall CreateCompatibleBitmap(intptr_t dc, int w, int h)'),
    SelectObject: gdi32.func('intptr_t __stdcall SelectObject(intptr_t dc, intptr_t obj)'),
    BitBlt: gdi32.func('bool __stdcall BitBlt(intptr_t dst, int x, int y, int w, int h, intptr_t src, int sx, int sy, uint32_t rop)'),
    GetDIBits: gdi32.func('int __stdcall GetDIBits(intptr_t dc, intptr_t bmp, uint32_t start, uint32_t lines, void *bits, void *info, uint32_t usage)'),
    DeleteObject: gdi32.func('bool __stdcall DeleteObject(intptr_t obj)'),
    DeleteDC: gdi32.func('bool __stdcall DeleteDC(intptr_t dc)'),
    OpenProcess: k32.func('intptr_t __stdcall OpenProcess(uint32_t access, bool inherit, uint32_t pid)'),
    OpenClipboard: user32.func('bool __stdcall OpenClipboard(intptr_t hwnd)'),
    EmptyClipboard: user32.func('bool __stdcall EmptyClipboard()'),
    SetClipboardData: user32.func('intptr_t __stdcall SetClipboardData(uint32_t format, intptr_t mem)'),
    CloseClipboard: user32.func('bool __stdcall CloseClipboard()'),
    GlobalAlloc: k32.func('intptr_t __stdcall GlobalAlloc(uint32_t flags, uintptr_t size)'),
    GlobalLock: k32.func('void *__stdcall GlobalLock(intptr_t mem)'),
    GlobalUnlock: k32.func('bool __stdcall GlobalUnlock(intptr_t mem)'),
    GlobalFree: k32.func('intptr_t __stdcall GlobalFree(intptr_t mem)'),
    RtlMoveMemory: k32.func('void __stdcall RtlMoveMemory(void *to, void *from, uintptr_t size)'),
    CloseHandle: k32.func('bool __stdcall CloseHandle(intptr_t h)'),
    QueryFullProcessImageNameW: k32.func('bool __stdcall QueryFullProcessImageNameW(intptr_t h, uint32_t flags, void *buf, void *size)'),
  };
}

let loadError = null;
try { api = load(); } catch (err) { loadError = err; }

const isZero = (v) => v === 0 || v === 0n || v == null;
const lowBits = (v) => Number(BigInt.asUintN(32, BigInt(v)));

/** Grab one rectangle of the virtual screen, in physical pixels. Returns BGRA. */
function grab({ x, y, width: w, height: h }) {
  const a = api;
  const src = a.GetDC(0);
  if (isZero(src)) throw new Error('GetDC failed');
  const mem = a.CreateCompatibleDC(src);
  const bmp = a.CreateCompatibleBitmap(src, w, h);
  let old = 0;
  try {
    old = a.SelectObject(mem, bmp);
    if (!a.BitBlt(mem, 0, 0, w, h, src, x, y, 0x00cc0020 /* SRCCOPY */)) throw new Error('BitBlt failed');
    a.SelectObject(mem, old); // GetDIBits needs the bitmap deselected
    const info = Buffer.alloc(52);
    info.writeUInt32LE(40, 0);
    info.writeInt32LE(w, 4);
    info.writeInt32LE(-h, 8); // top-down
    info.writeUInt16LE(1, 12);
    info.writeUInt16LE(32, 14);
    const bits = Buffer.from(new ArrayBuffer(w * h * 4));
    const got = a.GetDIBits(mem, bmp, 0, h, bits, info, 0);
    if (got !== h) throw new Error('GetDIBits returned ' + got);
    return bits;
  } finally {
    a.DeleteObject(bmp);
    a.DeleteDC(mem);
    a.ReleaseDC(0, src);
  }
}

const SKIP_CLASSES = new Set(['Progman', 'WorkerW', 'Windows.UI.Core.CoreWindow', 'XamlExplorerHostIslandWindow']);

/** Visible top-level windows, front to back, with their true visible bounds. */
function listWindows() {
  if (!api) return [];
  const a = api;
  const handles = [];
  a.EnumWindows((hwnd) => { handles.push(hwnd); return true; }, 0);
  const out = [];
  const rect = Buffer.alloc(16);
  const dword = Buffer.alloc(4);
  const text = Buffer.alloc(1024);
  const str = (n) => text.toString('utf16le', 0, Math.max(0, n) * 2);
  for (const hwnd of handles) {
    if (!a.IsWindowVisible(hwnd) || a.IsIconic(hwnd)) continue;
    const ex = lowBits(a.GetWindowLongPtrW(hwnd, -20));
    if (ex & 0x20) continue; // click-through overlays
    dword.writeUInt32LE(0);
    if (a.DwmGetWindowAttribute(hwnd, 14, dword, 4) === 0 && dword.readUInt32LE() !== 0) continue; // cloaked
    dword.writeUInt32LE(0);
    a.GetWindowThreadProcessId(hwnd, dword);
    const pid = dword.readUInt32LE();
    if (pid === process.pid) continue;
    const cls = str(a.GetClassNameW(hwnd, text, 256));
    if (SKIP_CLASSES.has(cls)) continue;
    // 9 = extended frame bounds: excludes the invisible resize border
    if (a.DwmGetWindowAttribute(hwnd, 9, rect, 16) !== 0 && !a.GetWindowRect(hwnd, rect)) continue;
    const l = rect.readInt32LE(0), t = rect.readInt32LE(4), r = rect.readInt32LE(8), b = rect.readInt32LE(12);
    if (r - l < 40 || b - t < 24) continue;
    const title = str(a.GetWindowTextW(hwnd, text, 500));
    out.push({ x: l, y: t, width: r - l, height: b - t, title, pid, hwnd: String(hwnd) });
  }
  return out;
}

/** "figma", "chrome"… used to give files a readable name. */
function appName(pid) {
  if (!api || !pid) return '';
  try {
    const h = api.OpenProcess(0x1000, false, pid);
    if (isZero(h)) return '';
    const buf = Buffer.alloc(2048);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(1024);
    const ok = api.QueryFullProcessImageNameW(h, 0, buf, size);
    api.CloseHandle(h);
    if (!ok) return '';
    const full = buf.toString('utf16le', 0, size.readUInt32LE() * 2);
    return full.split('\\').pop().replace(/\.exe$/i, '');
  } catch { return ''; }
}

/** Put a file on the clipboard, the way Explorer's Copy does. False when Windows refuses. */
function copyFile(file) {
  if (!api) return false;
  const head = Buffer.alloc(20); // DROPFILES: names start at 20, in UTF-16
  head.writeUInt32LE(20, 0); head.writeUInt32LE(1, 16);
  const data = Buffer.concat([head, Buffer.from(`${file}\0\0`, 'utf16le')]);
  const mem = api.GlobalAlloc(0x42, data.length);
  if (isZero(mem)) return false;
  api.RtlMoveMemory(api.GlobalLock(mem), data, data.length);
  api.GlobalUnlock(mem);
  let kept = false;
  if (api.OpenClipboard(0)) {
    api.EmptyClipboard();
    kept = !isZero(api.SetClipboardData(15 /* CF_HDROP */, mem));
    api.CloseClipboard();
  }
  if (!kept) api.GlobalFree(mem);
  return kept;
}

module.exports = { copyFile, available: () => !!api, loadError: () => loadError, grab, listWindows, appName };
