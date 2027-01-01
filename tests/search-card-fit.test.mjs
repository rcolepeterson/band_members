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
  assert.match(sigma, /#sigma-search-card\{padding:8px 14px 18px;max-height:none;overflow-y:visible;scroll-padding-bottom:18px\}/);
});

test('keyboard-open search card still caps above the keyboard and can scroll', () => {
  assert.match(sigma, /\.sigma-kb-open #sigma-search-card\{max-height:calc\(100dvh - var\(--sigma-kb-inset,0px\) - 24px\);overflow-y:auto\}/);
});

test('pills and expand are smaller but stay 40px targets; no shuffle (2027-01-01)', () => {
  assert.match(sigma, /#sigma-search-card \.sigma-jump-chips button\{min-height:40px;padding:5px 11px/);
  assert.doesNotMatch(sigma, /sigma-jump-shuffle|data-jump-shuffle/);
  assert.match(sigma, /#sigma-search-card \.sigma-mobile-expand button\{min-height:40px;min-width:42px/);
});

test('gaps tightened top to bottom', () => {
  assert.match(sigma, /#sigma-search-card \.sigma-search-head\{justify-content:flex-end;padding:0 0 4px;min-height:28px\}/);
  assert.match(sigma, /#sigma-search-card \.sigma-jump-chips\{gap:5px;margin-top:6px\}/);
  assert.match(sigma, /#sigma-search-card \.sigma-search-expand\{padding:12px 12px 6px;gap:8px\}/);
});
