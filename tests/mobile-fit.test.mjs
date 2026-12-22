import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { stretchPositionsY } from '../scripts/neighborhood-helpers.mjs';
const sigma = fs.readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');
const index = fs.readFileSync(new URL('../graph/index.html', import.meta.url), 'utf8');

test('stretchPositionsY spreads around centroid, factor<=1 is a no-op', () => {
  const pos = new Map([['a', { x: 0, y: 0 }], ['b', { x: 1, y: 10 }]]);
  assert.equal(stretchPositionsY(pos, 1.45), 1.45);
  assert.ok(Math.abs(pos.get('a').y - (5 - 7.25)) < 1e-9);
  assert.ok(Math.abs(pos.get('b').y - (5 + 7.25)) < 1e-9);
  assert.equal(stretchPositionsY(pos, 1), 1);
});

test('mobile landing fit reserves sane label allowance, not 96-150px per side', () => {
  assert.match(sigma, /const allowancePx = narrow\s*\n\s*\? 44/);
  assert.match(sigma, /margin: narrow \? 0\.04 : LANDING_MARGIN/);
  assert.doesNotMatch(sigma, /0\.32 \* area\.width/);
});

test('portrait stretch applies on narrow viewports in both render paths', () => {
  assert.equal((sigma.match(/^        stretchForPortrait\(positions\);/gm) || []).length, 2);
  assert.match(sigma, /Math\.min\(1\.45, Math\.max\(1, \(rect\.height \/ rect\.width\) \/ 1\.35\)\)/);
});

test('floater is slim Comet-pill height, breathing via offset with matching offset variable', () => {
  assert.match(sigma, /\.sigma-mobile-act\{flex:1;height:40px;/);
  assert.match(sigma, /bottom:calc\(18px \+ env\(safe-area-inset-bottom,0px\)\)/);
  assert.match(index, /--mobile-bottom-nav-h: calc\(76px \+ env\(safe-area-inset-bottom/);
  assert.doesNotMatch(sigma, /--mobile-bottom-nav-h,(86|106)px/);
});
