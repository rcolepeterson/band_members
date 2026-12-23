// Share cards render at 1x, every game (Aaron's all-games rule): the old
// 2x supersample + pure-JS downscale cost ~5s a render live (measured
// 2026-12-01 and 2026-12-23) — past Facebook's first-scrape patience, so
// fresh Daily/Rawkle/Fantasy shares kept posting text-only while Cards
// (1x since v15f, 2026-10-30) shared instantly. The game-over preload
// (game-card-preload.test.mjs) doesn't save a slow render: the CDN never
// serves a hit for these function responses, so the crawler always pays
// the full draw. Daily's picks also carry the traced Fender silhouette
// (Aaron's reference, 2026-12-23) on the card and the in-game markers;
// the old bezier teardrop read as a map pin.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');

const CARD_FUNCTIONS = [
  'netlify/functions/daily_card.mjs',
  'netlify/functions/rawkle_card.mjs',
  'netlify/functions/fantasy_card.mjs',
  'netlify/functions/cards_card.mjs',
];

test('every share card renders at 1x — no supersample, no downscale', () => {
  for (const file of CARD_FUNCTIONS) {
    const src = read(file);
    assert.ok(src.includes('PImage.make(WIDTH, HEIGHT)'), `${file} draws at final size`);
    assert.ok(!src.includes('WIDTH * SUPER'), `${file} must not supersample`);
    assert.ok(!src.includes('downscale2x('), `${file} must not downscale`);
    assert.ok(!src.includes('ctx.scale('), `${file} must not scale the canvas`);
  }
});

test('Daily picks are the traced Fender silhouette, card and in-game', () => {
  const card = read('netlify/functions/daily_card.mjs');
  assert.ok(card.includes('const PICK_OUTLINE = ['), 'card carries the traced outline');
  assert.ok(card.includes('[0.977,-0.676]'), 'outline is the traced shape, not a redraw');
  const game = read('scripts/six-degrees-game.mjs');
  assert.ok(game.includes('M12.0 1.9L15.2 2.2L19.1 3.4'), 'in-game markers carry the same outline');
  assert.ok(!game.includes('M12 2.5c-5.2'), 'map-pin teardrop is gone');
});

test('rendered cards are 1200x630 PNGs', async () => {
  const { renderDailyCard } = await import('../netlify/functions/daily_card.mjs');
  const { renderRawkleCard } = await import('../netlify/functions/rawkle_card.mjs');
  const { renderFantasyCard } = await import('../netlify/functions/fantasy_card.mjs');
  const cards = [
    ['daily', await renderDailyCard({ result: { num: 84, won: true, kinds: ['s', 'o', 'o', 'o'] }, start: 'Whitesnake', target: 'Gorillaz' })],
    ['rawkle', await renderRawkleCard({ result: { num: 62, won: true, rows: [['a', 'b', 'a', 'a'], ['g', 'g', 'g', 'g']] } })],
    ['fantasy', await renderFantasyCard({ result: { date: '20261223', finalScore: 72.4, won: true, picks: [1, 2, 3, 4, 5] } })],
  ];
  for (const [name, png] of cards) {
    assert.ok(Buffer.isBuffer(png), `${name}: expected a Buffer`);
    assert.equal(png.readUInt32BE(16), 1200, `${name}: width`);
    assert.equal(png.readUInt32BE(20), 630, `${name}: height`);
  }
});
