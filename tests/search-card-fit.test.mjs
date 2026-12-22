// Search card fits without scrolling (Aaron, 2026-12-21): smaller
// Jump-to pills, tighter gaps, no scroll on mobile or DT. Keyboard-open
// keeps its capped scroll fallback for the shrunken visible strip.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sigma = readFileSync(join(__dirname, '..', 'scripts/sigma-explorer.mjs'), 'utf8');

test('search card does not scroll outside keyboard-open', () => {
  assert.match(sigma, /#sigma-search-card\{padding:6px 10px 4px;max-height:none;overflow-y:visible\}/);
});

test('keyboard-open search card still caps above the keyboard and can scroll', () => {
  assert.match(sigma, /\.sigma-kb-open #sigma-search-card\{max-height:calc\(100dvh - var\(--sigma-kb-inset,0px\) - 64px\);overflow-y:auto\}/);
});

test('pills, shuffle and expand are smaller but stay 40px targets', () => {
  assert.match(sigma, /#sigma-search-card \.sigma-jump-chips button\{min-height:40px;padding:5px 11px/);
  assert.match(sigma, /#sigma-search-card \.sigma-jump-shuffle\{min-height:40px/);
  assert.match(sigma, /#sigma-search-card \.sigma-mobile-expand button\{min-height:40px;min-width:42px/);
});

test('gaps tightened top to bottom', () => {
  assert.match(sigma, /#sigma-search-card \.sigma-drawer-head\{padding:0 12px 2px\}/);
  assert.match(sigma, /#sigma-search-card \.sigma-jump-chips\{gap:5px;margin-top:3px\}/);
  assert.match(sigma, /#sigma-search-card \.sigma-search-expand\{padding:4px 12px 1px\}/);
});
