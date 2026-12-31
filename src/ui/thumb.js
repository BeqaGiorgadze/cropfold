import { fillIcons } from './lib/icons.js';
const api = window.cropfold, card = document.getElementById('card'), msg = document.getElementById('msg');
fillIcons();
api.onThumb(({ src, width, height, action, transparent, length, saved }) => {
  markSaved(saved);
  card.classList.toggle('alpha', !!transparent);
  card.classList.toggle('film', !!length); document.getElementById('length').textContent = length || '';
  card.querySelector('img').src = src;
  msg.textContent = { copy: 'Copied', save: 'Saved', path: 'Path copied', video: 'Recorded' }[action] || 'Captured';
  msg.title = `${width} × ${height}`;
  letGo(); card.classList.remove('back', 'gone'); card.style.transform = card.style.opacity = '';
  card.classList.remove('in'); void card.offsetWidth; card.classList.add('in');
});
const saveButton = card.querySelector('[data-a=save]');
function markSaved(yes) { saveButton.classList.toggle('done', !!yes); saveButton.title = yes ? 'Show in folder' : 'Save'; }
api.onThumbSaved((folder) => { msg.textContent = `Saved to ${folder}`; markSaved(true); });

// Pull the card to the right to dismiss it. Pull the picture any other way to drag the file out.
let pull = null, justPulled = false, leaving = null;
function letGo() { pull = null; clearTimeout(leaving); leaving = null; }
card.addEventListener('dragstart', (e) => e.preventDefault());
card.addEventListener('pointerdown', (e) => {
  justPulled = false;
  if (e.button !== 0 || leaving) return;
  pull = { id: e.pointerId, x: e.clientX, y: e.clientY, pic: !!e.target.closest('#pic'), kind: '', dx: 0, trail: [] };
});
addEventListener('pointermove', (e) => {
  if (!pull || e.pointerId !== pull.id) return;
  if (!(e.buttons & 1)) return drop(); // the release happened somewhere we could not see
  const dx = e.clientX - pull.x, dy = e.clientY - pull.y;
  if (!pull.kind) {
    if (Math.hypot(dx, dy) < 7) return;
    if (dx > Math.abs(dy)) { pull.kind = 'swipe'; card.setPointerCapture(pull.id); card.classList.remove('in', 'back'); }
    else if (pull.pic) { letGo(); justPulled = true; api.drag(); return; }
    else { letGo(); return; }
  }
  justPulled = true;
  pull.dx = Math.max(0, dx);
  pull.trail.push({ x: e.clientX, t: e.timeStamp }); if (pull.trail.length > 6) pull.trail.shift();
  card.style.transform = `translateX(${pull.dx}px)`;
  card.style.opacity = Math.max(0.25, 1 - pull.dx / 280);
});
function drop() {
  if (!pull) return;
  const { kind, dx, trail } = pull; pull = null;
  if (kind !== 'swipe') return;
  const a = trail[0], b = trail.at(-1), speed = b.t > a.t ? (b.x - a.x) / (b.t - a.t) : 0; // px per ms
  if (dx > 70 || (dx > 20 && speed > 0.5)) {
    card.classList.add('gone'); card.style.transform = 'translateX(300px)'; card.style.opacity = 0;
    leaving = setTimeout(() => { leaving = null; api.thumbAction('close'); }, 150);
  } else { card.classList.add('back'); card.style.transform = card.style.opacity = ''; }
}
addEventListener('pointerup', drop);
addEventListener('pointercancel', drop);
addEventListener('keydown', (e) => { if (e.code === 'Escape') api.thumbAction('close'); });
card.addEventListener('click', (e) => {
  if (justPulled) return; // a swipe that began on a button is not a press
  const a = e.target.closest('button')?.dataset.a; if (!a) return;
  if (a === 'copy') msg.textContent = 'Copied'; if (a === 'path') msg.textContent = 'Path copied';
  api.thumbAction(a);
});
