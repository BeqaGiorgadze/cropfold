'use strict';
// Starts objects-helper.js when a capture opens and passes questions to it.
// If Windows or the other app does not answer, the overlay still finds edges
// from the picture, so nothing here ever blocks or reports an error to the person.
const path = require('path');
const { fork } = require('child_process');

let child = null, reply = null, log = () => {}, idle = null, waiting = null, fails = 0, told = '';

function ensure() {
  clearTimeout(idle);
  if (child || process.platform !== 'win32' || fails >= 3) return child;
  child = fork(path.join(__dirname, 'objects-helper.js'), [], { stdio: 'ignore', windowsHide: true });
  const mine = child;
  child.on('message', (m) => {
    if (mine !== child) return;
    clearTimeout(waiting); waiting = null;
    if (m.error && m.error !== told) log('objects:', told = m.error);
    reply?.(m);
  });
  child.on('error', (err) => gone(mine, err.message));
  child.on('exit', (code) => gone(mine, `closed ${code}`));
  return child;
}
function gone(which, why) {
  if (which !== child) return;
  child = null; clearTimeout(waiting); waiting = null; fails++;
  log('objects: helper', why);
}
function send(m) { try { child?.send(m, () => {}); } catch { /* it has just closed; the next capture starts another */ } }

module.exports = {
  start(onReply, note) { reply = onReply; log = note; },
  warm() { fails = 0; ensure(); },
  ask(question) {
    if (!ensure()) return;
    send(question);
    // Stuck on an app that hangs: end it, the next question starts a new one.
    waiting ||= setTimeout(() => { const c = child; gone(c, 'was stuck, restarted'); c?.kill(); }, 6000);
  },
  /** What was read so far may have moved. */
  forget() { if (child) send({ forget: true }); },
  /** Capture over: let go of everything, and leave memory after two quiet minutes. */
  rest() {
    if (!child) return;
    send({ forget: true });
    clearTimeout(waiting); waiting = null; clearTimeout(idle);
    idle = setTimeout(() => { const c = child; child = null; c?.kill(); }, 120000);
  },
  stop() { const c = child; child = null; c?.kill(); },
};
