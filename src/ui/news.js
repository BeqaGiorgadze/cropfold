const api = window.cropfold, $ = (id) => document.getElementById(id);
let kind = '', timer = null;
api.onNews((n) => {
  kind = n.kind; clearTimeout(timer);
  const ready = kind === 'ready';
  $('title').textContent = ready ? 'A new update is here' : 'Cropfold is updated';
  $('text').textContent = ready ? `Cropfold ${n.version} is ready. Updating takes a few seconds.` : `You now have version ${n.version}.`;
  $('now').hidden = !ready; $('now').disabled = false; $('now').textContent = 'Update now';
  $('later').textContent = ready ? 'Later' : 'Close';
  $('card').classList.remove('in'); void $('card').offsetWidth; $('card').classList.add('in');
  if (!ready) timer = setTimeout(close, 8000);
});
const close = () => api.answerNews(kind === 'ready' ? 'later' : 'close');
$('now').onclick = () => { $('now').disabled = true; $('now').textContent = 'Updating…'; api.answerNews('now'); };
$('later').onclick = close;
addEventListener('keydown', (e) => { if (e.code === 'Escape') close(); });
