// The camera in a circle. Painted on a canvas on purpose: Windows shows a <video> through
// the graphics card's own video layer, which ignores round corners and leaves a square.
export class Camera {
  constructor(canvas, onFail) {
    this.canvas = canvas; this.onFail = onFail; this.stream = null; this.turn = 0;
    this.video = document.createElement('video');
    this.video.muted = this.video.playsInline = true;
  }
  async start(id) {
    this.stop();
    const mine = ++this.turn;
    this.paint(mine);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: { ...(id ? { deviceId: { ideal: id } } : {}), width: { ideal: 640 }, height: { ideal: 480 } } });
      if (mine !== this.turn) { for (const t of stream.getTracks()) t.stop(); return; } // turned off meanwhile
      this.stream = this.video.srcObject = stream;
      await this.video.play();
    } catch (err) { if (mine === this.turn && err.name !== 'AbortError') this.onFail(`${err.name}: ${err.message}`); }
  }
  stop() {
    this.turn++;
    for (const t of this.stream?.getTracks() || []) t.stop();
    this.stream = this.video.srcObject = null;
  }
  paint(mine) {
    if (mine !== this.turn) return;
    requestAnimationFrame(() => this.paint(mine));
    const { canvas, video } = this, u = devicePixelRatio, size = Math.round(canvas.clientWidth * u), mid = size / 2, ctx = canvas.getContext('2d');
    if (!size) return;
    if (canvas.width !== size) canvas.width = canvas.height = size;
    ctx.clearRect(0, 0, size, size);
    const circle = (r, color) => { ctx.beginPath(); ctx.arc(mid, mid, r, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill(); };
    circle(mid, 'rgba(16,6,36,.35)'); circle(mid - u, '#fff'); circle(mid - 4 * u, '#12072A');
    const w = video.videoWidth, h = video.videoHeight, side = Math.min(w, h);
    if (!side) return;
    ctx.save();
    ctx.beginPath(); ctx.arc(mid, mid, mid - 4 * u, 0, Math.PI * 2); ctx.clip();
    ctx.translate(size, 0); ctx.scale(-1, 1); // like a mirror
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
    ctx.restore();
  }
}

/** Cameras or microphones, for the choice menu. */
export async function devices(kind) {
  const want = kind === 'mic' ? 'audioinput' : 'videoinput';
  return (await navigator.mediaDevices.enumerateDevices()).filter((v) => v.kind === want && v.deviceId && !['default', 'communications'].includes(v.deviceId))
    .map((v, i) => ({ id: v.deviceId, label: v.label || `${kind} ${i + 1}` }));
}
export const CAMERA_FAILED = 'The camera did not start. Another app may be using it, or Windows is blocking it.';
