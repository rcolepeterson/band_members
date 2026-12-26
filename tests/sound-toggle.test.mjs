import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const sigma = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');
const floater = readFileSync(new URL('../scripts/floater-nav.mjs', import.meta.url), 'utf8');
const engine = readFileSync(new URL('../scripts/sdr-sound.mjs', import.meta.url), 'utf8');

test('sound loads OFF by default, only explicit saved on counts', () => {
  assert.match(engine, /localStorage\.getItem\(KEY\) === 'on'/);
  assert.doesNotMatch(engine, /!== 'off'/);
  assert.match(sigma, /data-profile-sound role="menuitem" aria-pressed="false"/);
  assert.match(floater, /data-sdr-profile-sound aria-pressed="false"/);
});
test('ambient is the Spallation intro loop, not the synth pad (Aaron 2026-12-25)', () => {
  assert.match(engine, /spallation-intro\.mp3/);
  assert.match(engine, /LOOP_START = 0\.5, LOOP_END = 22\.4, LOOP_FADE = 0\.35/);
  assert.match(engine, /createBufferSource/);
  assert.doesNotMatch(engine, /110\.0|164\.81|createBiquadFilter/);
  assert.match(engine, /exponentialRampToValueAtTime\(LEVEL, t \+ 2\.5\)/);
  assert.doesNotMatch(engine, /\.loop\s*=|new Audio\(/);
  assert.match(engine, /already running/);
  assert.match(engine, /visibilitychange/);
});
test('no toast/status popup; On gold, Off plain, both surfaces', () => {
  assert.doesNotMatch(sigma, /Sound on\.|Sound off\./);
  assert.doesNotMatch(floater, /Sound on\.|Sound off\./);
  assert.match(sigma, /\[data-sound-state\]\.is-on\{color:#ffc978/);
  assert.match(floater, /\.sdr-floater-sound-state\.is-on \{ color:#ffc978/);
  assert.match(sigma, /classList\.toggle\('is-on', on\)/);
  assert.match(floater, /classList\.toggle\('is-on', on\)/);
});
test('toggle starts/stops ambient via shared engine; saved-on arms on gesture', () => {
  assert.match(sigma, /setSound\(turningOn\)/);
  assert.match(floater, /setSound\(turningOn\)/);
  assert.match(engine, /armSavedSound/);
  assert.match(sigma, /armSavedSound\(\)/);
  assert.match(floater, /armSavedSound\(\)/);
});
