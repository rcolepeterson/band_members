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
  assert.match(rawkle, /--sdr-floater-reserve/);
  assert.match(rawkle, /window\.innerHeight - reserve - chrome/);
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
  assert.match(t, /panel === 'howto'/);
});
test('games Profile sheet mirrors the graph profile card (Aaron 2026-12-22)', () => {
  const html = floaterHtml('/daily/');
  for (const label of ['Sign in', 'Claim your node', 'How to explore',
    'Share this game', 'Send feedback', 'Instagram', 'TikTok', 'YouTube',
    'Sound', 'Privacy Policy', 'Terms'])
    assert.ok(html.includes(label), label);
  assert.match(html, /href="\/\?panel=howto"/);
  assert.match(html, /instagram\.com\/sixdegreesofrock/);
  assert.match(html, /tiktok\.com\/@sixdegreesofrock/);
  assert.match(html, /youtube\.com\/@SixDegreesofRock/);
  assert.match(html, /data-sdr-profile-action="share"/);
  assert.match(html, /data-sdr-profile-action="feedback"/);
  assert.match(html, /data-sdr-profile-sound aria-pressed=/);
  const nav = readFileSync(new URL('../scripts/floater-nav.mjs', import.meta.url), 'utf8');
  /* Actions act in place, never silent: native share/clipboard,
     page feedback form or mailto, shared sdr-sound preference. */
  assert.match(nav, /navigator\.share/);
  assert.match(nav, /clipboard\.writeText/);
  assert.match(nav, /openFeedbackPopover/);
  assert.match(nav, /mailto:aaron@sixdegreesofrock\.com/);
  assert.match(nav, /from '\.\/sdr-sound\.mjs'/); // shared engine, default off
  /* Sheet fits/scrolls above the floater, never under it. */
  assert.match(FLOATER_CSS, /\.sdr-floater-profile \{ max-height: min\(78dvh, calc\(100dvh - var\(--sdr-floater-reserve\) - 14px\)\);/);
  assert.match(FLOATER_CSS, /overscroll-behavior: contain/);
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
