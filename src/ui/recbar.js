// The recording controls, and the recording itself: takes the live screen, cuts
// out the area, mixes the sound and writes an MP4 to disk as it goes.
import { COLORS } from './lib/annotate.js';
import { icon, fillIcons } from './lib/icons.js';
import { Output, StreamTarget, NullTarget, Mp4OutputFormat, CanvasSource, AudioSampleSource, AudioSample, canEncodeVideo, canEncodeAudio } from './vendor/mediabunny.min.mjs';

const api = window.cropfold, $ = (id) => document.getElementById(id), all = (q) => [...document.querySelectorAll(q)];
let S = null, state = 'setup', tool = null, style = { color: COLORS[0], size: 2 };
let take = null; // what one recording needs; replaced by Start over

fillIcons();
$('colors').innerHTML = COLORS.map((c) => `<button class="swatch" data-color="${c}" style="--c:${c}" aria-label="Colour ${c}"></button>`).join('');
$('sizes').innerHTML = [6, 10, 15].map((d, i) => `<button class="dot" data-size="${i + 1}" style="--d:${d}px" aria-label="Size ${i + 1}"></button>`).join('');
for (const b of all('[data-say]')) b.setAttribute('aria-label', b.dataset.say.split('  ')[0]);

// ── what the bar shows

function show() {
  const running = ['recording', 'paused', 'finishing'].includes(state);
  $('setup').hidden = running; $('run').hidden = !running; $('style').hidden = !running || !tool;
  $('run').classList.toggle('paused', state === 'paused');
  for (const b of all('#setup button')) b.disabled = state !== 'setup' && b.dataset.do !== 'close';
  for (const b of all('#run button')) b.disabled = state === 'finishing';
  for (const b of all('[data-set]')) face(b, S[b.dataset.set], b.dataset.set === 'recCamera' ? 'the camera' : '');
  for (const b of all('[data-mute]')) { const g = take?.gains[b.dataset.mute]; b.hidden = !g; if (g) face(b, g.on, b.dataset.mute === 'mic' ? 'the microphone' : 'computer sound'); }
  for (const b of all('[data-tool]')) b.classList.toggle('on', (b.dataset.tool || null) === tool);
  for (const b of all('[data-color]')) b.classList.toggle('on', b.dataset.color === style.color);
  for (const b of all('[data-size]')) if (b.classList.contains('dot')) b.classList.toggle('on', +b.dataset.size === style.size);
  for (const b of all('[data-do=undo], [data-do=clear]')) b.disabled = !marks || state === 'finishing';
  const p = document.querySelector('[data-cmd=pause]'), paused = state === 'paused';
  p.innerHTML = icon(paused ? 'play' : 'pause'); p.dataset.say = `${paused ? 'Continue' : 'Pause'}  Alt+Shift+P`; p.setAttribute('aria-label', paused ? 'Continue' : 'Pause');
  p.classList.toggle('on', paused);
}
function face(b, on, what) {
  b.querySelector('svg')?.remove(); b.insertAdjacentHTML('afterbegin', icon(on ? b.dataset.on : b.dataset.off)); b.classList.toggle('off', !on);
  if (what) { b.dataset.say = `Turn ${what} ${on ? 'off' : 'on'}`; b.setAttribute('aria-label', b.dataset.say); } else b.setAttribute('aria-pressed', on);
}
let marks = false, lit = false, warning = '';
const SPOT = document.querySelector('[data-tool=spot]').dataset.say;
function tip(text, bad) { $('tip').textContent = text || ''; $('tip').className = `${text ? 'on' : ''} ${bad ? 'bad' : ''}`; }
function warn(text) { warning = text; tip(text, true); }
/** With nothing pointed at: a warning, or how to take a drawing away. */
function resting() {
  if (warning) tip(warning, true);
  else if (state !== 'recording' && state !== 'paused') tip('');
  else if (tool === 'spot') tip(lit ? 'Esc or right click turns the highlight off' : 'Click an object, or drag a box');
  else if (lit) tip('Alt+9 turns the highlight off');
  else tip(tool ? (marks ? 'Right click removes the last one. Esc gives the mouse back' : 'Esc gives the mouse back') : '');
}
document.addEventListener('pointerover', (e) => { const say = e.target.closest?.('[data-say]')?.dataset.say; if (say) tip(say); else if (['recording', 'paused'].includes(state)) resting(); else tip(warning, true); });
document.documentElement.addEventListener('pointerleave', () => { if (['recording', 'paused'].includes(state)) resting(); else tip(warning, true); });
new ResizeObserver(() => { const b = $('wrap').getBoundingClientRect(); if (S) api.rec('size', { w: b.width, h: b.height }); }).observe($('wrap'));

const time = (s) => { const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, p = (n) => String(n).padStart(2, '0'); return h ? `${h}:${p(m)}:${p(Math.floor(s) % 60)}` : `${m}:${p(Math.floor(s) % 60)}`; };

document.addEventListener('click', async (e) => {
  const b = e.target.closest('button'); if (!b) return;
  const d = b.dataset;
  if (d.set) { warning = ''; tip(''); api.rec('set', { [d.set]: !S[d.set] }); }
  else if (d.menu) {
    const kind = d.menu === 'mic' ? 'audioinput' : 'videoinput';
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((v) => v.kind === kind && v.deviceId && !['default', 'communications'].includes(v.deviceId));
    api.rec('menu', { kind: d.menu, devices: devices.map((v, i) => ({ id: v.deviceId, label: v.label || `${d.menu} ${i + 1}` })) });
  } else if (d.tool != null) { api.rec('tool', d.tool || null); }
  else if (d.color) { style.color = d.color; api.rec('style', { color: d.color }); show(); }
  else if (d.size && b.classList.contains('dot')) { style.size = +d.size; api.rec('style', { size: style.size }); show(); }
  else if (d.mute) { const g = take.gains[d.mute]; g.on = !g.on; g.node.gain.value = g.on ? 1 : 0; show(); }
  else if (d.cmd) commands[d.cmd]();
  else if (d.do) api.rec(d.do);
});
addEventListener('keydown', (e) => { if (e.code === 'Escape') { if (tool) api.rec('tool', null); else if (['setup', 'counting'].includes(state)) api.rec('close'); } });

const commands = {
  pause() { if (state === 'recording') { take.pausedAt = performance.now(); enter('paused'); } else if (state === 'paused') { take.away += performance.now() - take.pausedAt; enter('recording'); } },
  stop() { if (['recording', 'paused'].includes(state)) finish(); },
  async restart() { if (!['recording', 'paused'].includes(state)) return; const old = take; enter('starting'); await old.output.cancel().catch(() => {}); prepare(old); },
  discard() { state = 'closed'; take?.output.cancel().catch(() => {}); api.rec('close'); },
};
function enter(s) { state = s; api.rec('state', s); show(); }

api.onRec((m) => {
  if (m.do === 'setup') {
    S = m; style = { ...style, ...m.style };
    $('dims').textContent = `${m.area.w} × ${m.area.h}`;
    api.rec('style', style);
    show(); $('wrap').getBoundingClientRect(); const b = $('wrap').getBoundingClientRect(); api.rec('size', { w: b.width, h: b.height });
    encoder = pickEncoder(); encoder.catch(() => {});
  }
  if (m.do === 'choices') { const { say, ...rest } = m; delete rest.do; Object.assign(S, rest); if (say) warn(say); show(); }
  if (m.do === 'count') tip(`Starting in ${m.n}`);
  if (m.do === 'go') { tip(''); take.t0 = performance.now(); enter('recording'); }
  if (m.do === 'tool') { tool = m.tool; show(); resting(); }
  if (m.do === 'marks') { marks = m.any; lit = m.lit; document.querySelector('[data-tool=spot]').dataset.say = lit ? 'Turn the highlight off  Alt+9' : SPOT; show(); resting(); }
  if (m.do === 'pause' || m.do === 'stop') commands[m.do]();
});

// ── choosing how to make the video

let encoder = null;
const even = (n) => Math.max(2, Math.floor(n / 2) * 2);
/** H.264 plays everywhere. Tried out for real, because a video chip can promise a size and then refuse it. */
async function pickEncoder() {
  const { w, h } = S.area, small = Math.min(1, 4096 / w, 4096 / h, Math.sqrt((3840 * 2160) / (w * h)));
  const width = even(w * small), height = even(h * small);
  const bitrate = Math.round(Math.min(45e6, Math.max(2.5e6, width * height * S.fps * 0.1)));
  for (const codec of ['avc', 'vp9', 'vp8']) for (const hardwareAcceleration of ['no-preference', 'prefer-software']) {
    const how = { codec, bitrate, bitrateMode: 'variable', latencyMode: 'realtime', keyFrameInterval: 2, hardwareAcceleration };
    if (await canEncodeVideo(codec, { width, height, bitrate, frameRate: S.fps, bitrateMode: 'variable', latencyMode: 'realtime', hardwareAcceleration }).catch(() => false) && await tryOut(how, width, height)) return { how, width, height };
  }
  throw new Error('This computer has no way to make a video.');
}
async function tryOut(how, width, height) {
  const canvas = new OffscreenCanvas(width, height); canvas.getContext('2d').fillRect(0, 0, width, height);
  const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new NullTarget() });
  try {
    const src = new CanvasSource(canvas, how); output.addVideoTrack(src);
    const run = (async () => { await output.start(); for (let i = 0; i < 4; i++) await src.add(i / S.fps, 1 / S.fps); await output.finalize(); return true; })();
    return await Promise.race([run, new Promise((ok) => setTimeout(() => ok(false), 5000))]);
  } catch (err) { console.warn('encoder refused', how.codec, how.hardwareAcceleration, err); output.cancel().catch(() => {}); return false; }
}

// ── one recording

const why = (err) => `${err?.name || 'Error'}: ${err?.message || err}`;
/** Called by the app right after Record is pressed. */
window.begin = async function begin() {
  if (state !== 'setup') return;
  enter('starting'); warning = ''; tip('Getting ready');
  const streams = [];
  const giveUp = (text, err) => { for (const s of streams) for (const t of s.getTracks()) t.stop(); state = 'setup'; show(); warn(text); api.rec('back', `${text} ${err ? why(err) : ''}`); api.rec('state', 'setup'); };
  // Ask for the screen first, while the click still counts.
  const video = { frameRate: { ideal: S.fps, max: S.fps }, width: { ideal: S.phys.w, max: S.phys.w }, height: { ideal: S.phys.h, max: S.phys.h }, cursor: 'always' };
  const quiet = { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2 };
  let display, silent = '';
  try { display = await navigator.mediaDevices.getDisplayMedia({ video, audio: S.recSound && S.isWin ? quiet : false }); }
  catch (err) {
    if (!S.recSound || !S.isWin) return giveUp('Windows did not share the screen. Try again.', err);
    try { display = await navigator.mediaDevices.getDisplayMedia({ video, audio: false }); silent = 'Computer sound is not available, so it is not recorded.'; }
    catch (err2) { return giveUp('Windows did not share the screen. Try again.', err2); }
  }
  streams.push(display);
  let mic = null;
  if (S.recMic) {
    try { mic = await navigator.mediaDevices.getUserMedia({ audio: S.recMicId ? { deviceId: { ideal: S.recMicId } } : true }); streams.push(mic); }
    catch (err) { return giveUp(err.name === 'NotFoundError' ? 'No microphone found. Connect one, or turn Microphone off.' : 'The microphone is blocked. Allow it in Windows Settings, Privacy, Microphone.', err); }
  }
  let audio = null, gains = {};
  const sounds = [['mic', mic], ['sound', display.getAudioTracks().length ? display : null]].filter(([, s]) => s);
  if (sounds.length) {
    audio = new AudioContext({ sampleRate: 48000 });
    const mix = audio.createMediaStreamDestination();
    for (const [name, s] of sounds) { const node = audio.createGain(); audio.createMediaStreamSource(new MediaStream(s.getAudioTracks())).connect(node).connect(mix); gains[name] = { node, on: true }; }
    await audio.resume(); audio.mixed = mix.stream.getAudioTracks()[0];
  }
  const track = display.getVideoTracks()[0];
  track.addEventListener('ended', () => { if (['recording', 'paused'].includes(state)) finish(); }); // the screen was unplugged
  const source = { streams, audio, gains, latest: null, silent };
  readFrames(track, source);
  if (audio) readSound(audio.mixed, source);
  await prepare({ source, gains });
};

/** A fresh file and encoder on the running picture and sound. */
async function prepare({ source, gains }) {
  try {
    const { how, width, height } = await encoder;
    let audioCodec = null;
    if (source.audio) for (const c of ['aac', 'opus']) if (!audioCodec && await canEncodeAudio(c, { numberOfChannels: 2, sampleRate: 48000, bitrate: 160000 }).catch(() => false)) audioCodec = c;
    await api.recOpen();
    const canvas = new OffscreenCanvas(width, height), ctx = canvas.getContext('2d', { alpha: false });
    ctx.imageSmoothingQuality = 'high';
    const output = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(new WritableStream({ write: (c) => api.recWrite(c.position, c.data) }), { chunked: true, chunkSize: 2 ** 21 }) });
    const picture = new CanvasSource(canvas, how), sound = audioCodec ? new AudioSampleSource({ codec: audioCodec, bitrate: 160000 }) : null;
    output.addVideoTrack(picture, { frameRate: S.fps }); if (sound) output.addAudioTrack(sound);
    await output.start();
    for (let i = 0; !source.latest && i < 100; i++) await new Promise((ok) => setTimeout(ok, 50));
    if (!source.latest) throw new Error('Windows did not send a picture of the screen.');
    take = { source, gains, output, picture, sound, canvas, ctx, width, height, codec: `${how.codec}${audioCodec ? `+${audioCodec}` : ''}`, t0: 0, away: 0, pausedAt: 0, frame: -1, missed: 0, adding: false, heard: 0, poster: null };
    state = 'counting'; show(); marks = false;
    if (source.silent) warn(source.silent);
    api.rec('ready', `${width}x${height} ${take.codec} ${how.hardwareAcceleration} sound: ${Object.keys(gains).join('+') || 'none'}`);
  } catch (err) { fail(err); }
}
const elapsed = (t = take) => ((state === 'paused' || t.end ? t.end || t.pausedAt : performance.now()) - t.t0 - t.away) / 1000;

async function readFrames(track, source) {
  const reader = new MediaStreamTrackProcessor({ track, maxBufferSize: 2 }).readable.getReader();
  for (;;) { const { value, done } = await reader.read(); if (done) break; source.latest?.close(); source.latest = value; }
}
async function readSound(track, source) {
  const reader = new MediaStreamTrackProcessor({ track }).readable.getReader();
  for (;;) {
    const { value, done } = await reader.read(); if (done) break;
    const t = take;
    if (state !== 'recording' || t?.source !== source || !t.sound) { value.close(); continue; }
    const sample = new AudioSample(value), due = elapsed() - sample.duration;
    // Follow the sound card's own count. Step ahead only after a pause or a gap.
    if (due - t.heard > (t.settled ? 0.08 : 0.005)) t.heard = Math.max(t.heard, due);
    t.settled = true;
    sample.setTimestamp(Math.max(0, t.heard)); t.heard += sample.duration;
    try { await t.sound.add(sample); } catch (err) { if (t === take && state === 'recording') fail(err); }
    sample.close();
  }
}

function drawFrame(t) {
  const f = t.source.latest, a = S.area, sx = f.displayWidth / S.phys.w, sy = f.displayHeight / S.phys.h;
  t.ctx.drawImage(f, a.x * sx, a.y * sy, a.w * sx, a.h * sy, 0, 0, t.width, t.height);
}
/** A steady number of pictures a second, whether or not the screen changed: editors like that best. */
function tick() {
  const t = take;
  if (state !== 'recording' || !t) return;
  const now = elapsed(), i = Math.floor(now * S.fps);
  $('time').lastElementChild.textContent = time(now);
  if (i <= t.frame || t.adding) return;
  drawFrame(t);
  if (!t.poster && i >= S.fps / 3) t.poster = posterOf(t);
  if (t.frame >= 0) t.missed += i - t.frame - 1;
  const at = t.frame < 0 ? 0 : i / S.fps;
  t.frame = i; t.adding = true;
  t.picture.add(at, 1 / S.fps).then(() => { t.adding = false; }, (err) => { if (t === take && state === 'recording') fail(err); });
}
setInterval(tick, 7);

async function posterOf(t) {
  const s = Math.min(1, 640 / t.width, 480 / t.height), c = new OffscreenCanvas(Math.max(1, Math.round(t.width * s)), Math.max(1, Math.round(t.height * s))), x = c.getContext('2d');
  x.imageSmoothingQuality = 'high'; x.drawImage(t.canvas, 0, 0, c.width, c.height);
  return new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer());
}
const letGo = (source) => { for (const s of source.streams) for (const t of s.getTracks()) t.stop(); source.audio?.close(); };
async function finish() {
  const t = take;
  t.end = state === 'paused' ? t.pausedAt : performance.now();
  const duration = Math.max(1 / S.fps, elapsed(t));
  enter('finishing'); tip('Finishing the video');
  try {
    if (t.frame < 0) { drawFrame(t); await t.picture.add(0, 1 / S.fps); }
    t.poster ||= posterOf(t);
    const poster = await t.poster;
    letGo(t.source);
    await t.output.finalize();
    await api.recDone({ duration, width: t.width, height: t.height, codec: t.codec, missed: t.missed, poster });
  } catch (err) { fail(err); }
}
function fail(err) { console.error(err); state = 'failed'; if (take) { letGo(take.source); take.output.cancel().catch(() => {}); } api.rec('fail', why(err)); }
