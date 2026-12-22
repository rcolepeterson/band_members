// One-view pass (Aaron, 2026-12-12): a Daily option fell below the fold
// on his Android. Rendered QA (stubbed runs, 360x600 through 420x800)
// showed the border cleanup's side padding narrowing the board into
// extra wraps on top of a full-size hero that short browser viewports
// could not afford. All-games pass in the same build: practice banner,
// Rawkle tile-fit row gaps, Cards short-portrait hand. Fantasy scrolls
// by design; Rawkle ad landings already fit.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const daily = readFileSync(join(root, 'daily/index.html'), 'utf8');
const game = readFileSync(join(root, 'scripts/six-degrees-game.mjs'), 'utf8');
const rawkle = readFileSync(join(root, 'rawkle/index.html'), 'utf8');
const cards = readFileSync(join(root, 'cards/index.html'), 'utf8');

test('Daily phones: compact hero, board width back, desktop untouched', () => {
  const block = daily.slice(daily.indexOf('daily-oneview-v1 (Aaron'));
  assert.ok(block.includes('@media (max-width:640px)'), 'phone-scoped');
  assert.ok(block.includes('.arena-degree{font-size:2.5rem}'), 'compact 6° mark');
  assert.ok(block.includes('.arena-eyebrow{display:none}'), 'no eyebrow on phones');
  assert.ok(block.includes('.game-result-card{margin-top:8px;padding:12px 10px}'), 'board width back');
  assert.ok(block.includes('@media (min-width:641px) and (max-height:860px)'), 'short desktop only');
  assert.ok(daily.includes('/scripts/meta-pixel.js'), 'Meta pixel stays');
});

test('Daily board: >=48px options, 2x2 only on short phones, noscroll intact', () => {
  assert.ok(game.includes('.sd-board .game-daily-option{min-height:50px;'), 'phone options stay big');
  assert.ok(game.includes('@media (max-width:640px) and (max-height:840px)'), 'short-viewport grid');
  assert.ok(game.includes('.sd-board .game-daily-options{grid-template-columns:1fr 1fr}'), 'four options 2x2');
  assert.ok(game.includes('.sd-board .game-daily-note:empty{display:none}'), 'empty note takes no room');
  assert.ok(game.includes('.sd-modal-card--results{padding:10px 12px 8px}'), 'results noscroll spacing untouched');
  assert.ok(!/daily-oneview-v1[\s\S]{0,3000}font-size:(?:[0-9]|1[01])px/.test(game), 'no new text under 12px');
});

test('long names and practice squeeze only their own board', () => {
  assert.ok(game.includes("card.classList.toggle('is-long-board'"), 'long board marked in paint');
  assert.ok(game.includes('run.start_band.name.length + run.target.name.length > 36'), 'pair length gate');
  assert.ok(game.includes('.sd-board.is-long-board .sd-via-name{display:none}'), 'chain via names yield, results keep them');
  assert.ok(game.includes('.sd-board.is-practice .sd-practice-foot{display:none}'), 'duplicate practice foot hidden on phones');
  assert.ok(game.includes('.sd-board.is-practice .sd-drawers{display:none}'), 'empty practice drawers hidden');
  assert.ok(daily.includes('body:has(.sd-board.is-practice) .arena-hero'), 'practice gets the hero room');
});

test('Rawkle tile fit subtracts row gaps and refits after first message', () => {
  assert.ok(rawkle.includes('window.innerHeight - reserve - chrome - 46 - (MAX_TRIES - 1) * gapIn'), 'row gaps in the math');
  const init = rawkle.slice(rawkle.indexOf('Fill every tile with a band'));
  assert.ok(init.slice(0, 220).includes('refit()'), 'two-line first-time message is measured');
  assert.ok(rawkle.includes('body:not(.ad-landing) .mark { width: 24px;'), 'short masthead, ad landing untouched');
});

test('Cards short portrait: stage cards capped by height, one-row hand label', () => {
  const block = cards.slice(cards.indexOf('daily-oneview-v1 (Aaron'));
  assert.ok(block.includes('@media (any-pointer: coarse) and (orientation: portrait) and (max-height: 700px)'), 'short portrait only');
  assert.ok(block.includes('max-width: min(148px, 19svh)'), 'stage cards height-capped');
  assert.ok(block.includes('.hand-label { flex-wrap: nowrap;'), 'hand label one row');
});

test('end of game fits the same view, footer included', () => {
  assert.ok(game.includes('.sd-finish-actions{flex-basis:100%;display:grid;grid-template-columns:1fr 1fr 1fr;'), 'three finish actions one row');
  assert.ok(game.includes('.sd-drawers{flex-direction:row;'), 'drawers side by side');
  assert.ok(game.includes("c.classList.add('sd-modal-card--results');"), 'results modal gets noscroll spacing');
  assert.ok(daily.includes('body:has(.sd-board.is-over) .arena-hero{display:none}'), 'finished board gets hero room');
  assert.ok(daily.includes('.arena-foot{padding:4px 8px 6px;'), 'footer compacts instead of scrolling');
  assert.ok(game.includes('Past days') && game.includes('Email me when it'), 'copy stays');
});
