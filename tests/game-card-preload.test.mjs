// Share-card preload, every game (Aaron's all-games rule, 2026-11-29):
// Facebook's first scrape of a fresh result code used to hit the cold,
// heavy card render and time out, then cache the miss as a text-only
// preview. Cards got the cure 2026-10-30 (preloadResultCard in
// cards/index.html); Daily, Rawkle, and Fantasy get the same fire-and-
// forget warm-up here so the fix lands everywhere at once. Solo has no
// result-card endpoint and is out of scope.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

test('Daily preloads its card when results open', () => {
  const src = read('scripts/six-degrees-game.mjs');
  assert.ok(src.includes("'/api/daily-card?r=' + encodeURIComponent(code)"), 'daily card endpoint warmed');
  assert.ok(src.includes('function preloadDailyResultCard(code)'), 'preload helper exists');
  const results = src.slice(src.indexOf('function openDailyResults('), src.indexOf('function shouldAskForReminder()'));
  assert.ok(results.includes('preloadDailyResultCard(dailyResultCode({ date: run.chain_date, picks, won }))'), 'results open warms the same code the share link carries');
});

test('Rawkle preloads its card when the round ends', () => {
  const src = read('rawkle/index.html');
  assert.ok(src.includes('"/api/rawkle-card?r=" + encodeURIComponent(code)'), 'rawkle card endpoint warmed');
  assert.ok(src.includes('function preloadResultCard(code)'), 'preload helper exists');
  const finish = src.slice(src.indexOf('function finishRound()'), src.indexOf('function rawkleShareCode()'));
  assert.ok(finish.includes('preloadResultCard(rawkleShareCode())'), 'finishRound warms the share code');
});

test('Fantasy preloads its card when the settled result renders', () => {
  const src = read('fantasy/fantasy-game.mjs');
  assert.ok(src.includes("'/api/fantasy-card?r=' + encodeURIComponent(code)"), 'fantasy card endpoint warmed');
  assert.ok(src.includes('function preloadFantasyResultCard(code)'), 'preload helper exists');
  const share = src.slice(src.indexOf('function renderShareResults('), src.indexOf('function removeShareResults()'));
  assert.ok(share.includes('preloadFantasyResultCard(code)'), 'settled render warms the share code');
});

test('Cards still carries the original cure (all-games parity)', () => {
  const src = read('cards/index.html');
  assert.ok(src.includes("'/api/cards-card?r=' + encodeURIComponent(code)"), 'cards card endpoint warmed');
  assert.ok(src.includes('function preloadResultCard(code)'), 'cards preload helper exists');
});
