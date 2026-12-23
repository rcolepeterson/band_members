import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stretchPositionsY, stretchPositionsX, portraitStretchFactor, landscapeStretchFactor, rotatePositions90 } from '../scripts/neighborhood-helpers.mjs';
const sigma = fs.readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');
const index = fs.readFileSync(new URL('../graph/index.html', import.meta.url), 'utf8');

test('stretchPositionsY spreads around centroid, factor<=1 is a no-op', () => {
  const pos = new Map([['a', { x: 0, y: 0 }], ['b', { x: 1, y: 10 }]]);
  assert.equal(stretchPositionsY(pos, 1.45), 1.45);
  assert.ok(Math.abs(pos.get('a').y - (5 - 7.25)) < 1e-9);
  assert.ok(Math.abs(pos.get('b').y - (5 + 7.25)) < 1e-9);
  assert.equal(stretchPositionsY(pos, 1), 1);
});

test('mobile landing fit expands box by measured label widths, corner to corner', () => {
  assert.match(sigma, /measureCtx\.measureText\(n\.label\)\.width/);
  assert.match(sigma, /labelUnitsX: 0,/);
  assert.match(sigma, /const LANDING_MARGIN = 0\.035;/);
  assert.match(sigma, /margin: narrow \? 0\.02 : LANDING_MARGIN/);
  assert.doesNotMatch(sigma, /0\.32 \* area\.width/);
});

test('portraitStretchFactor: wide band stretches hard, square moderate, tall barely', () => {
  const wide = portraitStretchFactor({ minX: 0, minY: 0, maxX: 100, maxY: 25, availW: 390, availH: 700 });
  const square = portraitStretchFactor({ minX: 0, minY: 0, maxX: 100, maxY: 100, availW: 390, availH: 700 });
  const tall = portraitStretchFactor({ minX: 0, minY: 0, maxX: 100, maxY: 180, availW: 390, availH: 700 });
  assert.equal(wide, 2.6);
  assert.ok(square > 1.25 && square < 1.45, `square ${square}`);
  assert.ok(tall >= 1 && tall < 1.1, `tall ${tall}`);
  assert.equal(portraitStretchFactor({}), 1);
});

test('portrait stretch applies on narrow viewports in both render paths, every anchor', () => {
  assert.equal((sigma.match(/try \{ stretchForPortrait\(positions\); \}/g) || []).length, 2);
  assert.match(sigma, /portraitStretchFactor\(\{/);
});

test('floater is slim Comet-pill height, breathing via offset with matching offset variable', () => {
  assert.match(sigma, /\.sigma-mobile-act\{flex:1;height:40px;/);
  assert.match(sigma, /bottom:calc\(18px \+ env\(safe-area-inset-bottom,0px\)\)/);
  assert.match(index, /--mobile-bottom-nav-h: calc\(76px \+ env\(safe-area-inset-bottom/);
  assert.doesNotMatch(sigma, /--mobile-bottom-nav-h,(86|106)px/);
});

test('rotatePositions90 turns wide layout vertical around centroid', () => {
  const pos = new Map([['a', { x: 0, y: 0 }], ['b', { x: 100, y: 10 }]]);
  assert.equal(rotatePositions90(pos), true);
  const dx = Math.abs(pos.get('b').x - pos.get('a').x);
  const dy = Math.abs(pos.get('b').y - pos.get('a').y);
  assert.ok(dy > dx * 5, `dx ${dx} dy ${dy}`);
  assert.match(sigma, /rotatePositions90\(positions\)/);
});

test('landscapeStretchFactor: sparse wide unchanged, square spreads, tall capped', () => {
  const sparse = landscapeStretchFactor({ minX: 0, minY: 0, maxX: 300, maxY: 100, availW: 1280, availH: 720 });
  const square = landscapeStretchFactor({ minX: 0, minY: 0, maxX: 100, maxY: 100, availW: 1280, availH: 720 });
  const tall = landscapeStretchFactor({ minX: 0, minY: 0, maxX: 60, maxY: 100, availW: 1920, availH: 950 });
  assert.equal(sparse, 1);
  assert.ok(square > 1.25 && square < 1.45, `square ${square}`);
  assert.equal(tall, 1.7);
  assert.equal(landscapeStretchFactor({ minX: 0, minY: 0, maxX: 100, maxY: 100, availW: 800, availH: 800 }), 1);
  assert.equal(landscapeStretchFactor({}), 1);
  const pos = new Map([['a', { x: 0, y: 0 }], ['b', { x: 10, y: 1 }]]);
  assert.equal(stretchPositionsX(pos, 1.5), 1.5);
  assert.ok(Math.abs(pos.get('a').x - -2.5) < 1e-9);
  assert.match(sigma, /landscapeStretchFactor\(\{/);
  assert.match(sigma, /stretchPositionsX\(positions, dFactor\)/);
});
