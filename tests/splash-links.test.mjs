// The splash is a destination now (constellation-first sky hero,
// 2026-12-02), but it is still the front door: every game and explore
// link that was on the list version must remain in the page, so the
// sky can never swallow a door. This test pins the full link set and
// the sky's own anchors (canvas hero + soundtrack asset) in root
// index.html.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SPLASH = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

const GAME_LINKS = [
  '/daily',
  '/rawkle',
  '/cards',
  '/fantasy',
  '/graph',
  '/genre-graph',
  '/hinge',
];

test('splash keeps every game and explore link', () => {
  for (const href of GAME_LINKS) {
    assert.ok(
      SPLASH.includes(`href="${href}"`),
      `Expected root index.html to link to ${href}.`
    );
  }
});

test('splash sky hero and soundtrack anchors are present', () => {
  assert.ok(SPLASH.includes('id="sky-hero"'), 'Expected the sky hero section.');
  assert.ok(SPLASH.includes('id="sky-canvas"'), 'Expected the sky canvas.');
  assert.ok(
    SPLASH.includes('/cards/audio/spallation.mp3'),
    'Expected the Spallation soundtrack asset reference.'
  );
  assert.ok(
    SPLASH.includes('/api/game-daily'),
    'Expected the sky to read today\'s pair from /api/game-daily.'
  );
});
