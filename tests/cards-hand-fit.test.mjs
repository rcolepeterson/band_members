import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const cards = readFileSync(new URL('../cards/index.html', import.meta.url), 'utf8');

test('small hand cards cap at the 7-card layout size', () => {
  // A 3-card hand must not enlarge into the status line / controls
  // (Aaron field report, Dec 22 2026).
  assert.match(cards, /\.hand-card \{ flex: 1 1 0; min-width: 0; max-width: calc\(\(100% - 36px\) \/ 7\);/);
});

test('status line, hand, and controls own separate rows on phone', () => {
  assert.match(cards, /\.instruction \{ order: 0;/);
  assert.match(cards, /\.hand \{ order: 1;/);
  assert.match(cards, /\.hand-label \{ order: 2;/);
});
