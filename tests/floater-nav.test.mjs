import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { floaterHtml, FLOATER_CSS } from '../scripts/floater-nav.mjs';

test('floater has exactly 5 buttons: Search Saucer Home Games Profile', () => {
  const html = floaterHtml('/rawkle/');
  for (const label of ['Search', 'Saucer', 'Home', 'Games', 'Profile'])
    assert.match(html, new RegExp(`<span>${label}</span>`));
  assert.match(html, /href="\/\?panel=search"/);
  assert.match(html, /href="\/\?panel=saucer"/);
  assert.match(html, /href="\/"/);
});
test('games sheet lists every game + genre graph, current highlighted', () => {
  const html = floaterHtml('/rawkle/');
  for (const href of ['/rawkle/', '/daily/', '/cards/', '/fantasy/', '/hinge/', '/genre-graph/'])
    assert.ok(html.includes(`href="${href}"`), href);
  assert.match(html, /is-here" href="\/rawkle\/"/);
});
test('room is reserved so boards are not covered', () => {
  assert.match(FLOATER_CSS, /body \{ padding-bottom: 104px !important; \}/);
  assert.match(FLOATER_CSS, /position: fixed/);
});
test('every game + genre page loads the shared floater', () => {
  const pages = ['rawkle/index.html', 'rawkle/alice-in-chains/index.html',
    'rawkle/pearl-jam/index.html', 'daily/index.html', 'cards/index.html',
    'fantasy/index.html', 'genre-graph/index.html',
    ...readdirSync(new URL('../hinge/', import.meta.url))
      .filter(f => f.endsWith('.html')).map(f => `hinge/${f}`)];
  for (const page of pages) {
    const t = readFileSync(new URL(`../${page}`, import.meta.url), 'utf8');
    assert.ok(t.includes('/scripts/floater-nav.mjs'), page);
  }
});
test('graph opens the requested panel on jump-back', () => {
  const t = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');
  assert.match(t, /panel=search\|saucer/);
  assert.match(t, /profile: 'more'/);
});
