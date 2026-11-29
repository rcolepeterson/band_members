// Compact results end screen (Aaron, 2026-11-06): the results card
// scrolled on phones — about 350px too tall. Nothing is removed, the
// card is tightened: stats and bars slim down, results-only card
// padding shrinks, and Share + Create-a-free-account sit side by side
// as smaller pills. Share text stays spoiler-free and every label
// stays put.
//
// 2026-11-25 no-scroll pass (Aaron): the card still scrolled on long
// chains (Share fell below the fold), so everything shrinks again in
// anticipation of the longest chain, and the results chains draw as
// board-style pill rows — played chain on top, reveal below — instead
// of the vertical timeline. See game-noscroll.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'scripts/six-degrees-game.mjs'), 'utf8');
const results = src.slice(src.indexOf('function openDailyResults('), src.indexOf('function shouldAskForReminder()'));

test('results chains are pill rows: played on top, reveal below, one format', () => {
  assert.ok(results.includes('c.appendChild(chainRowEl([start, ...mine], run.connections || {}));'), 'played chain is a pill row');
  assert.ok(results.includes('c.appendChild(chainRowEl(run.reveal_path.map('), 'reveal is a pill row too');
  assert.ok(!src.includes('function chainListEl('), 'vertical timeline is gone');
  assert.ok(src.includes('.sd-reveal-chain{display:flex;flex-wrap:wrap;'), 'pill rows wrap instead of scrolling');
});

test('Share and Create sit side by side as smaller pills', () => {
  assert.ok(src.includes('.sd-end-actions{display:flex;'), 'actions row is flex');
  assert.ok(results.includes('endActions.appendChild(shareBtn);'), 'Share goes in the row');
  assert.ok(results.includes('endActions.appendChild(guestBtn);'), 'Create goes in the same row');
  assert.ok(results.includes("endActions.after(el('<p class=\"sd-end-caption\">to save your streak and stats!</p>'));"), 'caption stays, right under the row');
  assert.ok(src.includes('.sd-end-actions .sd-primary,.sd-end-actions .sd-guest-btn{flex:1 1 0;'), 'both pills share the row equally');
  assert.ok(src.includes('min-height:38px;font-size:.9rem;'), 'end pills shrink again for no-scroll');
});

test('copy and chrome are untouched, results card is tighter', () => {
  assert.ok(src.includes('Share result'), 'Share keeps its label');
  assert.ok(src.includes('Create a free account'), 'Create keeps its label');
  assert.ok(src.includes("c.classList.add('sd-modal-card--results');"), 'results card carries its own class');
  assert.ok(src.includes('.sd-modal-card--results{padding:10px 12px 8px}'), 'results padding shrinks, other modals untouched (2026-11-25 no-scroll pass)');
  assert.ok(src.includes('.sd-modal-card--results h2{font-size:1.15rem;margin-bottom:4px}'), 'results title shrinks, other modals untouched (2026-11-25 no-scroll pass)');
  assert.ok(src.includes('.sd-stats-grid .sd-stat strong{font-size:1rem}'), 'stats numbers slim down');
  assert.ok(src.includes('.sd-stat strong{display:block;font-size:1.15rem;'), 'moves/shortest/time numbers slim down');
});
