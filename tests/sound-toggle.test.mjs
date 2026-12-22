import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');

test('sound toggle drives a real WebAudio engine, not just localStorage', () => {
  assert.match(src, /win\.AudioContext \|\| win\.webkitAudioContext/);
  assert.match(src, /createOscillator\(\)/);
  assert.match(src, /data-profile-sound/);
});

test('turning sound on chimes, off plays a low note, both toast', () => {
  assert.match(src, /playTone\(523\.25/);
  assert.match(src, /playTone\(392/);
  assert.match(src, /mobileToast\(turningOn \? 'Sound on\.' : 'Sound off\.'\)/);
});

test('floater taps tick only when sound is on', () => {
  assert.match(src, /const uiTick = \(\) => \{ if \(soundOn\(\)\) playTone/);
  assert.match(src, /sigma-mobile-nav button/);
});
