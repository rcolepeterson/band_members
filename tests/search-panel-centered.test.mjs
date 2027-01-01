// Search panel centered redesign (Aaron, 2027-01-01): everything
// centered, Blabbermouth credit closes the top half under the counts
// line, Loudwire linked opening the bottom half, no Shuffle, peek-
// scroll pills (desktop arrows on overflow), Expand centered above
// its pill, Brand Proof colorway, saucer only in the main nav.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sigma = readFileSync(join(__dirname, '..', 'scripts/sigma-explorer.mjs'), 'utf8');
const graph = readFileSync(join(__dirname, '..', 'graph/index.html'), 'utf8');
const floater = readFileSync(join(__dirname, '..', 'scripts/floater-nav.mjs'), 'utf8');

test('credit rides under counts, before Jump-to; Loudwire hot-linked', () => {
  const counts = sigma.indexOf('data-search-counts');
  const credit = sigma.indexOf('sigma-search-credit', counts);
  const jump = sigma.indexOf('sigma-jump-label', credit);
  assert.ok(counts < credit && credit < jump);
  assert.match(sigma, /href="https:\/\/www\.loudwire\.com\/"[^>]*>Loudwire<\/a> picks/);
  assert.doesNotMatch(sigma, />Shuffle<|data-jump-shuffle/);
});

test('centered: head, counts, credit, jump label, expand column', () => {
  assert.match(sigma, /\.sigma-drawer-head\{[^}]*justify-content:center/);
  assert.match(sigma, /\.sigma-search-counts\{[^}]*text-align:center/);
  assert.match(sigma, /\.sigma-search-credit\{[^}]*text-align:center/);
  assert.match(sigma, /\.sigma-jump-label\{[^}]*justify-content:center/);
  assert.match(sigma, /\.sigma-search-expand\{display:flex;flex-direction:column;align-items:center/);
});

test('pills peek-scroll; desktop arrows only on overflow', () => {
  assert.match(sigma, /\.sigma-jump-chips\{display:flex;flex-wrap:nowrap;[^}]*overflow-x:auto/);
  assert.match(sigma, /margin-right:-22px/);
  assert.match(sigma, /@media \(min-width:721px\)\{[\s\S]*?\.sigma-jump-row\.has-overflow \.sigma-jump-arrow\{display:inline-flex\}/);
  assert.match(sigma, /data-jump-prev/);
  assert.match(sigma, /data-jump-next/);
});

test('Brand Proof colorway on panel, nav, and game floater', () => {
  assert.match(sigma, /\.sigma-mobile-drawer\{[^}]*background:rgba\(11,15,22,0\.96\);color:var\(--color-text,#e6ecf3\)/s);
  assert.match(sigma, /\.sigma-mobile-nav\{[^}]*background:rgba\(11,17,24,0\.92\)/s);
  assert.doesNotMatch(sigma, /#202022|rgba\(28,28,30/);
  assert.match(floater, /background: rgba\(11,17,24,\.92\)/);
  assert.match(floater, /background: #0b1118/);
  assert.doesNotMatch(floater, /28,28,30|#232326/);
});

test('saucer out of search bar at every width, nav keeps it', () => {
  assert.match(graph, /#sigma-stage \.sigma-prompt button\.wander-pill \{ display: none; \}/);
  assert.match(sigma, /data-mobile-act="wander"/);
});

test('v2: no Search heading; chevron has its own clear row', () => {
  assert.doesNotMatch(sigma, /sigma-drawer-head"><span>Search<\/span>/);
  assert.match(sigma, /sigma-drawer-head sigma-search-head/);
  assert.match(sigma, /\.sigma-search-head\{justify-content:flex-end;padding:0 0 4px;min-height:28px\}/);
});

test('v2: search panel and band card share exact surface tokens', () => {
  assert.match(sigma, /\.sigma-mobile-drawer\{[\s\S]*?background:rgba\(11,15,22,0\.96\);color:var\(--color-text,#e6ecf3\);[\s\S]*?border:0;border-radius:var\(--radius-card,12px\);corner-shape:squircle;[\s\S]*?box-shadow:0 18px 44px rgba\(0,0,0,0\.55\),0 2px 6px rgba\(0,0,0,0\.35\);backdrop-filter:blur\(8px\)/);
  assert.match(graph, /\.node-card \{[\s\S]*?background: rgba\(11, 15, 22, 0\.96\);[\s\S]*?border: 0;\s+border-radius: var\(--radius-card\); corner-shape: squircle;\s+box-shadow: 0 18px 44px rgba\(0, 0, 0, 0\.55\), 0 2px 6px rgba\(0, 0, 0, 0\.35\);\s+backdrop-filter: blur\(8px\);/);
});

test('v2: desktop arrow lanes reserved, pills cannot slide under arrows', () => {
  assert.match(sigma, /@media \(min-width:721px\)\{[\s\S]*?\.sigma-jump-row\{gap:6px\}[\s\S]*?#sigma-search-card \.sigma-jump-chips\{flex:1;min-width:0;margin-right:0;padding-right:2px\}/);
});

test('v2: taller card, Expand unclipped with keyboard open', () => {
  assert.match(sigma, /#sigma-search-card\{padding:8px 14px 18px/);
  assert.match(sigma, /#sigma-search-card\.sigma-can-scroll\{-webkit-mask-image:none;mask-image:none\}/);
});
