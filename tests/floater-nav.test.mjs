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
  assert.match(FLOATER_CSS, /--sdr-floater-reserve: calc\(84px/);
  assert.match(FLOATER_CSS, /body \{ padding-bottom: var\(--sdr-floater-reserve\) !important;/);
  assert.match(FLOATER_CSS, /position: fixed/);
});
test('full-viewport shells shrink by the reserve, not under the floater', () => {
  // Rawkle board+keyboard shell and ad-landing iframe shell
  assert.match(FLOATER_CSS, /\.wrap:has\(#keyboard\), main:has\(#game-frame\)/);
  assert.match(FLOATER_CSS, /height: calc\(100dvh - var\(--sdr-floater-reserve\)\) !important/);
  // Daily/Fantasy arena, Cards phone table
  assert.match(FLOATER_CSS, /\.arena, \.front-door/);
  assert.match(FLOATER_CSS, /\.table-shell \{ height: calc\(100svh - var\(--sdr-floater-reserve\)\) !important; \}/);
});
test('rawkle tiles refit above the floater; no floater inside ad iframe', () => {
  const rawkle = readFileSync(new URL('../rawkle/index.html', import.meta.url), 'utf8');
  // rawkle-collision-v1: tiles size from the measured shell (already
  // shrunk by the reserve), never by parsing the reserve var — it
  // holds a calc() expression and parseFloat reads it as NaN -> 0.
  assert.match(rawkle, /wrap\.clientHeight - chrome - \(MAX_TRIES - 1\) \* gapIn/);
  assert.ok(!rawkle.includes('getPropertyValue("--sdr-floater-reserve")'),
    'reserve var is calc(); do not parseFloat it');
  // The floater's synthetic resize must refit even though the window
  // size does not change when the shell shrinks.
  assert.match(rawkle, /addEventListener\("resize", function \(\) \{ setTileSize\(\); \}\)/);
  const nav = readFileSync(new URL('../scripts/floater-nav.mjs', import.meta.url), 'utf8');
  assert.match(nav, /window\.self === window\.top/);
  assert.match(nav, /dispatchEvent\(new Event\('resize'\)\)/);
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

test('modals clear floater with sticky Play; genre chart+hint fit above it', () => {
  assert.match(FLOATER_CSS, /max-height: calc\(100dvh - var\(--sdr-floater-reserve\) - 32px\) !important/);
  assert.match(FLOATER_CSS, /\.rules-play, \.overlay \.sheet \.btn\.gold \{\s+position: sticky; bottom: 10px;/);
  assert.match(FLOATER_CSS, /scroll-padding-bottom: 84px/);
  assert.match(FLOATER_CSS, /\.rules-sheet \.rules-play \{ background: rgba\(38,27,12,\.97\); \}/);
  /* Cards How to play: one phone view, no scroll (Aaron 2026-12-22). */
  assert.match(FLOATER_CSS, /\.rules-steps li \{ padding: 5px 0 !important; font-size: \.82rem !important;/);
  /* Fantasy rules fit + scroll-page scrim (Aaron 2026-12-22). */
  assert.match(FLOATER_CSS, /\.fantasy-rules \{ font-size: \.82rem !important;/);
  assert.match(FLOATER_CSS, /body::after \{ content: ""; position: fixed;/);
  /* Hinge quake line stays uninterrupted; Δ note wraps in the card
     column clear of it (Aaron 2026-12-22). No opaque backing. */
  assert.doesNotMatch(FLOATER_CSS, /\.fault-note \{ background:/);
  assert.match(FLOATER_CSS, /\.fault \.fault-note \{ margin-left: calc\(50% \+ 42px\);/);
  assert.match(FLOATER_CSS, /\.fault \.fault-note \{ margin-left: 52px; width: auto; \}/);
  assert.match(FLOATER_CSS, /\.rules-sheet \.rules-play, \.rules-card \.rules-play \{ position: static; \}/);
  assert.match(FLOATER_CSS, /\.chart-scroll, \.desc-rail \{\s+max-height: calc\(76dvh - var\(--sdr-floater-reserve\)\) !important; \}/);
});
