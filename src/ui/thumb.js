import { fillIcons } from './lib/icons.js';
const api = window.cropfold, card = document.getElementById('card'), msg = document.getElementById('msg');
fillIcons();
let timer = null, over = false;
const arm = (ms = 5000) => { clearTimeout(timer); timer = setTimeout(() => { if (!over) api.thumbAction('close'); }, ms); };
api.onThumb(({ src, width, height, action, transparent, saved }) => {
  markSaved(saved);
  card.classList.toggle('alpha', !!transparent);
  card.querySelector('img').src = src;
  msg.textContent = { copy: 'Copied', save: 'Saved', path: 'Path copied' }[action] || 'Captured';
  msg.title = `${width} × ${height}`;
  card.classList.remove('in'); void card.offsetWidth; card.classList.add('in');
  over = false; arm();
});
const saveButton = card.querySelector('[data-a=save]');
function markSaved(yes) { saveButton.classList.toggle('done', !!yes); saveButton.title = yes ? 'Show in folder' : 'Save'; }
api.onThumbSaved((folder) => { msg.textContent = `Saved to ${folder}`; markSaved(true); });
card.addEventListener('mouseenter', () => { over = true; clearTimeout(timer); });
card.addEventListener('mouseleave', () => { over = false; arm(2500); });
document.getElementById('pic').addEventListener('dragstart', (e) => { e.preventDefault(); api.drag(); });
document.getElementById('pic').addEventListener('dblclick', () => api.thumbAction('edit'));
addEventListener('keydown', (e) => { if (e.code === 'Escape') api.thumbAction('close'); });
card.addEventListener('click', (e) => {
  const a = e.target.closest('button')?.dataset.a; if (!a) return;
  if (a === 'copy') msg.textContent = 'Copied'; if (a === 'path') msg.textContent = 'Path copied';
  api.thumbAction(a);
});
