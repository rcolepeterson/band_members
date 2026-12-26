// Six Degrees ambient sound (Aaron, 2026-12-25): the intro to
// "Spallation" by Black Box Recovery Unit (Aaron's band) loops quietly
// under the graph and games, replacing the synth pad — Aaron heard the
// pad as "a fog horn in the distance" and asked for the Spallation
// intro he'd expected. Same loop the splash hub already runs
// (0.5s–22.4s, 0.35s crossfade back into the near-silent swell), at
// background level instead of splash level. Page loads OFF by
// default; user turns it on from Profile. Starts only on a user
// gesture (toggle tap, or first tap when a saved "on" preference
// exists — browsers block audio before any gesture). No toast: the
// On state itself goes gold, Off stays plain. Band-card music links
// are external and untouched; the loop pauses while the tab is
// hidden so it never doubles up behind another tab's music.
const KEY = 'sdr-sound';
const LOOP_SRC = '/cards/audio/spallation-intro.mp3';
const LOOP_START = 0.5, LOOP_END = 22.4, LOOP_FADE = 0.35;
const LOOP_LEN = LOOP_END - LOOP_START;
const LEVEL = 0.14; // background: splash runs this loop at 0.3
let ctx = null;
let master = null;
let buffer = null;
let loading = null;
let sources = [];
let loopTimer = null;
let generation = 0; // bumped on stop; stale schedules/fetch check it
let armed = false;
let visibilityWired = false;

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
function loadBuffer(ac) {
  if (buffer) return Promise.resolve(buffer);
  if (!loading) {
    loading = fetch(LOOP_SRC)
      .then((r) => { if (!r.ok) throw new Error('loop fetch ' + r.status); return r.arrayBuffer(); })
      .then((buf) => ac.decodeAudioData(buf))
      .then((decoded) => { buffer = decoded; return decoded; })
      .catch((err) => { loading = null; throw err; });
  }
  return loading;
}
function scheduleLoop(ac, at, gen) {
  if (gen !== generation || !master || !buffer) return;
  const src = ac.createBufferSource();
  src.buffer = buffer;
  const g = ac.createGain();
  g.gain.setValueAtTime(0, at);
  g.gain.linearRampToValueAtTime(1, at + LOOP_FADE);
  g.gain.setValueAtTime(1, at + LOOP_LEN - LOOP_FADE);
  g.gain.linearRampToValueAtTime(0, at + LOOP_LEN);
  src.connect(g); g.connect(master);
  src.start(at, LOOP_START, LOOP_LEN);
  sources.push(src);
  src.onended = () => { sources = sources.filter((s) => s !== src); };
  const nextAt = at + LOOP_LEN - LOOP_FADE;
  loopTimer = setTimeout(() => scheduleLoop(ac, nextAt, gen),
    Math.max(0, (nextAt - ac.currentTime) * 1000 - 60));
}
export function startAmbient() {
  if (master) return true; // already running — never restart, no seam
  const ac = ensureCtx();
  if (!ac) return false;
  const gen = generation;
  const t = ac.currentTime;
  master = ac.createGain();
  master.gain.setValueAtTime(0.0001, t);
  master.gain.exponentialRampToValueAtTime(LEVEL, t + 2.5); // slow fade-in
  master.connect(ac.destination);
  wireVisibility();
  loadBuffer(ac).then(() => {
    if (gen !== generation || !master) return; // toggled off mid-load
    scheduleLoop(ac, ac.currentTime + 0.05, gen);
  }).catch(() => { if (gen === generation) stopAmbient(); });
  return true;
}
export function stopAmbient() {
  generation++;
  if (loopTimer) { clearTimeout(loopTimer); loopTimer = null; }
  if (!ctx || !master) { master = null; sources = []; return; }
  const t = ctx.currentTime;
  const dying = sources; const m = master;
  master = null; sources = [];
  try {
    m.gain.cancelScheduledValues(t);
    m.gain.setValueAtTime(Math.max(m.gain.value, 0.0001), t);
    m.gain.exponentialRampToValueAtTime(0.0001, t + 0.8);
  } catch (_) {}
  setTimeout(() => {
    for (const s of dying) { try { s.stop(); } catch (_) {} try { s.disconnect(); } catch (_) {} }
    try { m.disconnect(); } catch (_) {}
  }, 1000);
}
// Hidden tab: suspend so the loop never plays behind a band-card
// link's music in another tab; visible again + still On: resume.
function wireVisibility() {
  if (visibilityWired) return;
  visibilityWired = true;
  document.addEventListener('visibilitychange', () => {
    if (!ctx || !master) return;
    if (document.hidden) ctx.suspend();
    else if (soundOn()) ctx.resume();
  });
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
