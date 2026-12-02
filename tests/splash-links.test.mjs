// Splash Sky V2 (2026-12-02): the sky is the page and the seven
// doors are labelled nodes in the constellation — but the splash is
// still the front door. This test pins that every game/explore link
// exists BOTH as a sky node and in the fallback list markup (the
// no-canvas / no-JS front door), so the sky can never swallow a door.
// It also pins the sky's own anchors: canvas, node layer, Daily
// subline hook, soundtrack asset, and the /api/game-daily read.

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

const NODE_LABELS = [
  'Daily Chain',
  'Rawkle',
  'Card Game',
  'Fantasy',
  'Bands Connections',
  'Genre Graph',
  'The Hinge',
];

test('splash keeps every game and explore link', () => {
  for (const href of GAME_LINKS) {
    assert.ok(
      SPLASH.includes(`href="${href}"`),
      `Expected root index.html to link to ${href}.`
    );
  }
});

test('every door exists as a sky node AND in the fallback list', () => {
  for (const href of GAME_LINKS) {
    const occurrences = SPLASH.split(`href="${href}"`).length - 1;
    assert.ok(
      occurrences >= 2,
      `Expected ${href} in both a sky node and the fallback list (found ${occurrences}).`
    );
  }
  const nodeCount = (SPLASH.match(/class="sky-node[ "]/g) || []).length;
  assert.equal(nodeCount, 7, `Expected exactly 7 sky nodes, found ${nodeCount}.`);
  for (const label of NODE_LABELS) {
    assert.ok(
      SPLASH.includes(`node-label">${label}<`),
      `Expected a sky node labelled "${label}".`
    );
  }
});

test('fallback list and sky gate are present', () => {
  assert.ok(SPLASH.includes('id="fallback-list"'), 'Expected the fallback list.');
  assert.ok(SPLASH.includes('sky-live'), 'Expected the sky-live canvas gate.');
  assert.ok(SPLASH.includes('id="daily-node-sub"'), 'Expected the Daily node subline hook.');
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
