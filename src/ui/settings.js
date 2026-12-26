const api = window.cropfold, $ = (id) => document.getElementById(id);
const pretty = (a) => (a || '').replace('Control', 'Ctrl').replace('PrintScreen', 'PrtSc').replace('Super', 'Win').split('+').join(' + ');
let S = null, rec = null;
function show(s) {
  S = s;
  const live = ['hotkeyArea', 'hotkeyAreaAlt'].find((k) => s[k] && s.hotkeyState[k]);
  $('lead').textContent = live ? `Press ${pretty(s[live])} to capture` : 'Pick a shortcut to start capturing';
  $('sub').textContent = 'Cropfold waits in the tray, next to the clock.';
  for (const b of document.querySelectorAll('.key')) {
    const k = b.dataset.key; if (rec === b) continue;
    b.textContent = s[k] ? pretty(s[k]) : 'Not set'; b.className = `key${s[k] ? '' : ' none'}`;
    const n = document.querySelector(`[data-note="${k}"]`), bad = s[k] && s.hotkeyState[k] === false;
    n.textContent = bad ? 'Another app is holding this key. Quit Lightshot or turn off PrtSc for Snipping Tool, or pick another.' : ''; n.className = bad ? 'bad' : '';
  }
  for (const i of document.querySelectorAll('[data-set]')) i.checked = !!s[i.dataset.set];
  $('folder').textContent = '\u200E' + s.folder; $('folder').title = s.folder; showUpdate(s);
}
function showUpdate({ version, update: { step, version: next } }) {
  const say = { idle: 'You have the newest version.', looking: 'Checking for updates…', loading: `Downloading ${next}…`, ready: `Version ${next} is ready.`, failed: 'Could not check for updates.' }[step];
  $('ver').textContent = `Cropfold ${version}${say ? `. ${say}` : ''}`;
  const b = $('update'); b.hidden = step === 'off'; b.disabled = step === 'looking' || step === 'loading';
  b.textContent = step === 'ready' ? 'Update now' : 'Check for updates';
}
$('update').onclick = () => api.update();
api.getSettings().then(show); api.onSettings(show);
for (const i of document.querySelectorAll('[data-set]')) i.onchange = () => api.setSettings({ [i.dataset.set]: i.checked }).then(show);
$('pick').onclick = () => api.pickFolder().then(show);

function stop() { if (!rec) return; rec = null; api.pauseHotkeys(false); show(S); }
for (const b of document.querySelectorAll('.key')) b.onclick = () => { if (rec) return stop(); rec = b; b.className = 'key rec'; b.textContent = 'Press keys'; b.title = 'Esc cancels, Backspace clears'; api.pauseHotkeys(true); };
const NAMES = { PrintScreen: 'PrintScreen', Space: 'Space', Insert: 'Insert', Home: 'Home', End: 'End', PageUp: 'PageUp', PageDown: 'PageDown', Backquote: '`', Minus: '-', Equal: '=', BracketLeft: '[', BracketRight: ']', Comma: ',', Period: '.', Slash: '/', Semicolon: ';', Quote: "'", Backslash: '\\' };
function read(e) {
  if (!rec) return; e.preventDefault(); e.stopPropagation();
  const c = e.code;
  if (e.type === 'keyup' && c !== 'PrintScreen') return; // Windows only reports PrtSc on release
  if (c === 'Escape') return stop();
  const key = rec.dataset.key, save = (v) => { rec = null; api.setSettings({ [key]: v }).then(show); };
  if (c === 'Backspace') return save('');
  const main = NAMES[c] || (/^Key[A-Z]$/.test(c) ? c[3] : /^Digit\d$/.test(c) ? c[5] : /^F\d+$/.test(c) ? c : null);
  const mods = [e.ctrlKey && 'Control', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  if (!main) { rec.textContent = mods.length ? `${pretty(mods.join('+'))} + …` : 'Press keys'; return; }
  if (!mods.filter((m) => m !== 'Shift').length && !/^(F\d+|PrintScreen|Insert)$/.test(main)) { rec.textContent = 'Add Ctrl or Alt'; return; }
  save([...mods, main].join('+'));
}
addEventListener('keydown', read, true); addEventListener('keyup', read, true); addEventListener('blur', stop);
