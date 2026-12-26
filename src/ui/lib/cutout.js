// Page side of "Cut out": keeps the marks, talks to the worker, draws the preview.

export class Cutout {
  /** onChange(state) runs when a result, a wait or an error comes in. */
  constructor({ onChange }) { this.onChange = onChange; this.worker = null; this.id = 0; this.job = 0; this.clear(); }
  clear() { this.image = null; this.marks = []; this.result = null; this.busy = false; this.error = ''; this.waiters?.splice(0).forEach((f) => f()); this.waiters = []; }

  /** Start reading the picture early, so the first mark is answered quickly. */
  setImage(image) {
    this.clear(); this.image = image; this.id++;
    clearTimeout(this.sleep);
    if (!this.worker) {
      this.worker = new Worker(new URL('./cutout-worker.js', import.meta.url), { type: 'module' });
      this.worker.onmessage = (e) => this.answer(e.data);
      this.worker.onerror = (e) => this.answer({ id: this.id, job: this.job, error: e.message || 'Cut out could not start' });
    }
    const id = this.id;
    createImageBitmap(image).then((bitmap) => { if (id === this.id && this.worker) { this.worker.postMessage({ type: 'image', id, bitmap }, [bitmap]); this.sent = id; if (this.held) { this.held = false; this.ask(); } } });
  }
  setMarks(marks) {
    this.marks = marks; this.error = '';
    if (!marks.some((m) => !m.remove)) { this.job++; this.result = null; this.settle(); return; }
    this.busy = true;
    if (this.sent === this.id) this.ask(); else this.held = true;
    this.onChange();
  }
  ask() { this.worker.postMessage({ type: 'marks', id: this.id, job: ++this.job, marks: this.marks }); }
  answer(m) {
    if (m.id !== this.id || (m.job !== this.job && !(m.error && m.job === 0))) { m.bitmap?.close(); return; }
    if (m.error) { this.error = 'Cut out did not work on this picture'; this.settle(); return; }
    this.result = m.empty ? null : { bitmap: m.bitmap, bounds: m.bounds };
    if (m.empty) this.error = 'Nothing found there. Try circling the whole object.';
    if (m.final) this.settle(); else this.onChange();
  }
  settle() { this.busy = false; this.waiters.splice(0).forEach((f) => f()); this.onChange(); }
  done() { return this.busy ? new Promise((ok) => this.waiters.push(ok)) : Promise.resolve(); }
  /** Give the memory back a little while after the last use. */
  rest(ms = 60000) { this.id++; this.clear(); clearTimeout(this.sleep); this.sleep = setTimeout(() => { this.worker?.terminate(); this.worker = null; this.sent = 0; }, ms); }
}

let tile = null;
function checker(ctx, unit) {
  const s = Math.max(4, Math.round(8 * unit));
  if (tile?.width !== s * 2) { tile = document.createElement('canvas'); tile.width = tile.height = s * 2; const x = tile.getContext('2d'); x.fillStyle = '#FFFFFF'; x.fillRect(0, 0, s * 2, s * 2); x.fillStyle = '#D5D9DF'; x.fillRect(0, 0, s, s); x.fillRect(s, s, s, s); }
  return ctx.createPattern(tile, 'repeat');
}
/** Object at full strength, the rest ghosted over a checkerboard so it can still be added. */
export function drawPreview(ctx, original, result, r, unit) {
  if (!result) return;
  ctx.save(); ctx.fillStyle = checker(ctx, unit); ctx.fillRect(r.x, r.y, r.w, r.h);
  ctx.globalAlpha = 0.16; ctx.drawImage(original, r.x, r.y); ctx.globalAlpha = 1;
  ctx.drawImage(result.bitmap, r.x, r.y); ctx.restore();
}
export function drawMark(ctx, m) {
  ctx.save(); ctx.globalAlpha = 0.55; ctx.strokeStyle = m.remove ? '#2E3440' : '#A855FF'; ctx.lineWidth = m.r * 2; ctx.lineCap = ctx.lineJoin = 'round';
  ctx.beginPath(); m.pts.forEach(([x, y], i) => ctx[i ? 'lineTo' : 'moveTo'](x, y)); if (m.pts.length === 1) ctx.lineTo(m.pts[0][0] + 0.1, m.pts[0][1]); ctx.stroke(); ctx.restore();
}
