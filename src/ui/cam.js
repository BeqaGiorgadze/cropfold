// The camera in a circle. Painted on a canvas on purpose: Windows shows a <video> through
// the graphics card's own video layer, which ignores round corners and leaves a square.
const api = window.cropfold, canvas = document.querySelector('canvas'), ctx = canvas.getContext('2d');
const video = document.createElement('video');
video.muted = video.playsInline = true;
let stream = null;

function paint() {
  const size = Math.round(canvas.clientWidth * devicePixelRatio), mid = size / 2, u = devicePixelRatio;
  if (canvas.width !== size) canvas.width = canvas.height = size;
  ctx.clearRect(0, 0, size, size);
  const circle = (r, color) => { ctx.beginPath(); ctx.arc(mid, mid, r, 0, Math.PI * 2); ctx.fillStyle = color; ctx.fill(); };
  circle(mid, 'rgba(16,6,36,.35)'); circle(mid - u, '#fff'); circle(mid - 4 * u, '#12072A');
  const w = video.videoWidth, h = video.videoHeight, side = Math.min(w, h);
  if (side) {
    ctx.save();
    ctx.beginPath(); ctx.arc(mid, mid, mid - 4 * u, 0, Math.PI * 2); ctx.clip();
    ctx.translate(size, 0); ctx.scale(-1, 1); // like a mirror
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size);
    ctx.restore();
  }
  requestAnimationFrame(paint);
}
paint();

api.onCam(async (id) => {
  for (const t of stream?.getTracks() || []) t.stop();
  try {
    stream = video.srcObject = await navigator.mediaDevices.getUserMedia({ video: { ...(id ? { deviceId: { ideal: id } } : {}), width: { ideal: 640 }, height: { ideal: 480 } } });
    await video.play();
  } catch (err) { if (err.name !== 'AbortError') api.camFail(`${err.name}: ${err.message}`); }
});
