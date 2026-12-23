// Six Degrees ambient sound (Aaron, 2026-12-22): page loads OFF by
// default; user turns it on from Profile. Seamless by construction —
// continuous WebAudio oscillators, no audio file, no loop point, no
// stop/refresh seam. Quiet premium pad: low root + fifth + soft ninth
// through a slowly breathing lowpass. Starts only on a user gesture
// (toggle tap, or first tap when a saved "on" preference exists —
// browsers block audio before any gesture). No toast: the On state
// itself goes gold, Off stays plain.
const KEY = 'sdr-sound';
let ctx = null;
let master = null;
let nodes = [];
let armed = false;

export function soundOn() {
  try { return localStorage.getItem(KEY) === 'on'; } catch (_) { return false; }
}
export function setSound(on) {
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch (_) {}
  if (on) startAmbient(); else stopAmbient();
}
function ensureCtx() {
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  if (!ctx) ctx = new AC();
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}
export function startAmbient() {
  if (master) return true; // already running — never restart, no seam
  const ac = ensureCtx();
  if (!ac) return false;
  const t = ac.currentTime;
  master = ac.createGain();
  master.gain.setValueAtTime(0.0001, t);
  master.gain.exponentialRampToValueAtTime(0.04, t + 2.5); // slow fade-in
  const filter = ac.createBiquadFilter();
  filter.type = 'lowpass'; filter.frequency.value = 520; filter.Q.value = 0.4;
  filter.connect(master); master.connect(ac.destination);
  // A2 root, E3 fifth, B3 ninth, A3 octave shimmer — open, unresolved,
  // constellation-quiet. Slight detune pairs keep it alive, not static.
  const voices = [
    [110.0, 'sine', 0.50], [110.0, 'sine', 0.30, 4],
    [164.81, 'sine', 0.32], [164.81, 'triangle', 0.10, -5],
    [220.0, 'sine', 0.16], [246.94, 'sine', 0.12],
    [329.63, 'sine', 0.05],
  ];
  nodes = [master, filter];
  for (const [freq, type, level, detune = 0] of voices) {
    const osc = ac.createOscillator();
    osc.type = type; osc.frequency.value = freq; osc.detune.value = detune;
    const g = ac.createGain(); g.gain.value = level;
    osc.connect(g); g.connect(filter); osc.start(t);
    nodes.push(osc, g);
  }
  // Breathing: filter + master LFOs at incommensurate rates so the
  // swell never repeats on a perceptible cycle.
  for (const [rate, depth, param, base] of [
    [0.05, 140, filter.frequency, 520],
    [0.037, 0.008, master.gain, 0.04],
  ]) {
    const lfo = ac.createOscillator(); lfo.frequency.value = rate;
    const lg = ac.createGain(); lg.gain.value = depth;
    lfo.connect(lg); lg.connect(param); lfo.start(t);
    nodes.push(lfo, lg);
  }
  return true;
}
export function stopAmbient() {
  if (!ctx || !master) { master = null; nodes = []; return; }
  const t = ctx.currentTime;
  const dying = nodes; const m = master;
  master = null; nodes = [];
  try {
    m.gain.cancelScheduledValues(t);
    m.gain.setValueAtTime(Math.max(m.gain.value, 0.0001), t);
    m.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
  } catch (_) {}
  setTimeout(() => { for (const n of dying) { try { n.stop && n.stop(); } catch (_) {} try { n.disconnect(); } catch (_) {} } }, 1000);
}
export function playTone(freq, at = 0, dur = 0.12, peak = 0.025) {
  if (!soundOn()) return;
  const ac = ensureCtx(); if (!ac) return;
  const t = ac.currentTime + at;
  const osc = ac.createOscillator(); const g = ac.createGain();
  osc.type = 'sine'; osc.frequency.value = freq;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(peak, t + 0.012);
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(g); g.connect(ac.destination);
  osc.start(t); osc.stop(t + dur + 0.02);
}
// Saved "on" from a previous visit: show On, start on first gesture.
export function armSavedSound() {
  if (armed || !soundOn() || master) return;
  armed = true;
  const go = () => { if (soundOn()) startAmbient(); };
  window.addEventListener('pointerdown', go, { once: true });
  window.addEventListener('keydown', go, { once: true });
}
