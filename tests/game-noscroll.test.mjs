// No-scroll pass (Aaron, 2026-11-25): the Daily results card put Share
// below the fold on long chains, and the board's chain row scrolled
// sideways. Direction: no scroll anywhere — genuinely shrink
// everything in anticipation of the longest chain. The board chain
// row wraps; the results chains draw as the same pill rows (played
// chain on top, reveal below); pill text comes down near connector
// size and the spaces between pills, arrows and connector names
// tighten up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = readFileSync(join(root, 'scripts/six-degrees-game.mjs'), 'utf8');
const results = src.slice(src.indexOf('function openDailyResults('), src.indexOf('function shouldAskForReminder()'));

test('board chain row wraps instead of scrolling sideways', () => {
  const boardRow = src.match(/\.sd-board \.game-chain-pills\{[^}]*\}/);
  assert.ok(boardRow, 'board chain row rule exists');
  assert.ok(!boardRow[0].includes('nowrap'), 'no nowrap on the board row');
  assert.ok(!boardRow[0].includes('overflow-x'), 'no sideways scroll on the board row');
  assert.ok(src.includes('.game-chain-pills{display:flex;gap:3px;align-items:center;margin:10px 0;flex-wrap:wrap}'), 'base row wraps with tightened gap');
  assert.ok(!src.includes('box.scrollLeft'), 'no scroll-centering left to fight the wrap');
});

test('pill text and connector spacing tighten to connector size', () => {
  assert.ok(src.includes('.game-chain-pill{padding:3px 8px;'), 'pill padding tightens');
  assert.match(src, /\.game-chain-pill\{[^}]*font-size:\.68rem;/, 'pill text at connector size (.68rem)');
  assert.ok(src.includes('.sd-via{display:inline-flex;flex-direction:column;align-items:center;gap:1px;line-height:1.1;max-width:84px;'), 'connectors narrow');
  assert.ok(src.includes('.sd-board .game-chain-pill{flex:none;max-width:132px}'), 'board pills narrow, names still wrap inside');
});

test('results card: pill-row chains, shrunk chrome, nothing removed', () => {
  assert.ok(results.includes('c.appendChild(chainRowEl([start, ...mine], run.connections || {}));'), 'played chain on top');
  assert.ok(results.includes('c.appendChild(chainRowEl(run.reveal_path.map('), 'reveal right below it');
  assert.ok(results.includes('(!won || counts.hops > par)'), 'shortest chain shows on losses and long-way-round wins (Aaron, 2026-11-29)');
  assert.ok(!src.includes('function chainListEl('), 'vertical timeline deleted');
  assert.ok(!src.includes('.sd-chain-list'), 'timeline CSS deleted');
  assert.ok(src.includes('.sd-modal-card--results{padding:10px 12px 8px}'), 'card padding shrinks');
  assert.ok(src.includes('.sd-result-stats{display:flex;flex-wrap:wrap;justify-content:center;gap:12px 24px;margin:5px 0 6px}'), 'stat row margins shrink');
  assert.ok(src.includes('.sd-dist{display:flex;flex-direction:column;gap:2px;margin:2px 0}'), 'histogram rows tighten');
  assert.ok(src.includes('.sd-end-actions{display:flex;gap:8px;margin-top:8px}'), 'Share row tucks up');
  assert.ok(src.includes('Share result') && src.includes('Create a free account'), 'both end pills stay');
});

test('give-up board reveal uses the same pill-row format', () => {
  const giveup = src.slice(src.indexOf('function paintDailyGiveUp('), src.indexOf('function paintDailyGiveUp(') + 1500);
  assert.ok(giveup.includes('finish.appendChild(chainRowEl(run.reveal_path.map('), 'board answer is a pill row');
});
