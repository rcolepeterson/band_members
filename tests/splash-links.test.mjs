// Splash Sky V2 (2026-12-02): the sky is the page and the seven
// doors are labelled nodes in the constellation — but the splash is
// still the front door. This test pins that every game/explore link
// exists BOTH as a sky node and in the fallback list markup (the
// no-canvas / no-JS front door), so the sky can never swallow a door.
// It also pins the sky's own anchors: canvas, node layer, Daily
// subline hook, soundtrack asset, and the /api/game-daily read.
// V2.1 (2026-12-02): tap a door node for its description popover.
// Pins the popover card + hooks, that every node carries popover
// copy, and that each description matches the fallback list copy
// word-for-word (each string must occur at least twice: node data
// attribute + fallback row), so the two can never drift apart.
// V3 (2026-12-03): full-screen stars, no header or footer bars —
// the title floats over the sky (sky-title).
// V4 (2026-12-03): the footer INFO (follow links + footer line) is
// back, floating over the stars in the footer area (.sky-foot) —
// still no bands. Pins keep the info present and the bars gone.
// Gold footer (Aaron, 2026-12-12): five small site-gold platform
// logos centered, TikTok + YouTube added, duplicate home / Daily
// footer links removed, Sound a grey word that is gold only on.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const SPLASH = readFileSync(join(__dirname, '..', 'index.html'), 'utf8');

const GAME_LINKS = [
  '/daily',
  '/rawkle',
  '/cards',
  '/fantasy',
  '/graph',
  '/genre-graph',
  '/hinge',
];

const NODE_LABELS = [
  'Daily Chain',
  'Rawkle',
  'Card Game',
  'Fantasy',
  'Bands Connections',
  'Genre Graph',
  'The Hinge',
];

test('splash keeps every game and explore link', () => {
  for (const href of GAME_LINKS) {
    assert.ok(
      SPLASH.includes(`href="${href}"`),
      `Expected root index.html to link to ${href}.`
    );
  }
});

test('every door exists as a sky node AND in the fallback list', () => {
  for (const href of GAME_LINKS) {
    const occurrences = SPLASH.split(`href="${href}"`).length - 1;
    assert.ok(
      occurrences >= 2,
      `Expected ${href} in both a sky node and the fallback list (found ${occurrences}).`
    );
  }
  const nodeCount = (SPLASH.match(/class="sky-node[ "]/g) || []).length;
  assert.equal(nodeCount, 7, `Expected exactly 7 sky nodes, found ${nodeCount}.`);
  for (const label of NODE_LABELS) {
    assert.ok(
      SPLASH.includes(`node-label">${label}<`),
      `Expected a sky node labelled "${label}".`
    );
  }
});

test('fallback list and sky gate are present', () => {
  assert.ok(SPLASH.includes('id="fallback-list"'), 'Expected the fallback list.');
  assert.ok(SPLASH.includes('sky-live'), 'Expected the sky-live canvas gate.');
  assert.ok(SPLASH.includes('id="daily-node-sub"'), 'Expected the Daily node subline hook.');
});

// Popover copy, verbatim from the fallback list rows (raw HTML form).
const POP_DESCS = [
  'Connect today&rsquo;s two bands in as few moves as you can. A new chain every day &mdash; beat par, beat your best, beat the tree.',
  'Guess the band in 6 tries. One Gold-or-Platinum band a day &mdash; same band for everyone, new one at midnight Pacific.',
  '52 band cards, one shared musician at a time. Play a card that connects to the table &mdash; or draw until one does. Solo against the table first, then phone-to-phone: live rooms and async challenges.',
  'Draft five musicians under $100, score them on career value and the connections between them, and beat 69 to win the day. Free to start, no ads.',
  'The full constellation &mdash; more than 35,000 connections between bands and musicians, linked by who played with whom. Find the threads you didn&rsquo;t know existed.',
  'Follow the sound &mdash; a family tree of music itself. Watch genres branch and split across a century, and see where the stuff you love came from.',
  'Same thread, opposite universe. The biggest vibe changes in rock &mdash; The Black Album to Load, Strapping Young Lad to Ocean Machine &mdash; with the story of what happened in between. One new hinge a week.',
];

test('game-node popover card and hooks are present', () => {
  assert.ok(SPLASH.includes('id="sky-pop"'), 'Expected the popover card element.');
  assert.ok(SPLASH.includes('id="sky-pop-name"'), 'Expected the popover name hook.');
  assert.ok(SPLASH.includes('id="sky-pop-pair"'), 'Expected the popover Daily pair hook.');
  assert.ok(SPLASH.includes('id="sky-pop-desc"'), 'Expected the popover description hook.');
  assert.ok(SPLASH.includes('id="sky-pop-link"'), 'Expected the popover tap-through link.');
  assert.ok(SPLASH.includes('id="sky-pop-close"'), 'Expected the popover close button.');
  assert.ok(SPLASH.includes('function showPop('), 'Expected the showPop wiring.');
  assert.ok(SPLASH.includes('function hidePop('), 'Expected the hidePop wiring.');
  assert.ok(
    SPLASH.includes("getAttribute('data-pop-desc')"),
    'Expected the popover to read per-node description copy.'
  );
  assert.ok(
    SPLASH.includes('e.detail === 0'),
    'Expected keyboard Enter (click detail 0) to keep navigating.'
  );
});

test('every sky node carries popover copy matching the fallback list', () => {
  for (const attr of ['data-pop-title=', 'data-pop-desc=', 'data-pop-cta=']) {
    const count = SPLASH.split(attr).length - 1;
    assert.equal(count, 7, `Expected ${attr} on all 7 sky nodes, found ${count}.`);
  }
  for (const desc of POP_DESCS) {
    const occurrences = SPLASH.split(desc).length - 1;
    assert.ok(
      occurrences >= 2,
      `Expected popover copy to match fallback copy (found ${occurrences}x): ${desc.slice(0, 40)}…`
    );
  }
});

test('V4: footer info floats over the sky — no header or footer bands', () => {
  assert.ok(!SPLASH.includes('class="topbar"'), 'Header bar markup must stay gone.');
  assert.ok(!SPLASH.includes('class="follow-strip"'), 'Follow strip band markup must stay gone.');
  assert.ok(!SPLASH.includes('<footer'), 'Footer band markup must stay gone.');
  assert.ok(SPLASH.includes('class="sky-title"'), 'Expected the floating sky title.');
  assert.ok(
    SPLASH.includes('html.sky-live .sky-title'),
    'Expected the title to float over the live sky.'
  );
  assert.ok(
    SPLASH.includes('html.sky-live .sky-hero'),
    'Expected the full-viewport sky rule.'
  );
  // The footer INFO is back, floating (.sky-foot):
  assert.ok(SPLASH.includes('class="sky-foot"'), 'Expected the floating footer info block.');
  assert.ok(
    SPLASH.includes('href="https://www.instagram.com/sixdegreesofrock"'),
    'Expected the Instagram follow link.'
  );
  assert.ok(SPLASH.includes('id="email-link"'), 'Expected the Email follow link hook.');
  assert.ok(
    SPLASH.includes('href="https://www.facebook.com/groups/3634155073429202"'),
    'Expected the Facebook Group follow link.'
  );
  assert.ok(
    SPLASH.includes('Every band is closer than you think.'),
    'Expected the footer slogan.'
  );
  const footFloat = SPLASH.match(/html\.sky-live \.sky-foot \{([^}]*)\}/);
  assert.ok(footFloat, 'Expected the footer info to float over the live sky.');
  assert.ok(
    footFloat[1].includes('position: fixed'),
    'Expected the floating footer info to be fixed over the star field.'
  );
  // No band styling returns: the .sky-foot container rule carries no background.
  const footRule = SPLASH.match(/\.sky-foot \{([^}]*)\}/);
  assert.ok(footRule, 'Expected a .sky-foot rule.');
  assert.ok(
    !/background/.test(footRule[1]),
    'Footer container must not regain a background band.'
  );
});

test('splash sky hero and soundtrack anchors are present', () => {
  assert.ok(SPLASH.includes('id="sky-hero"'), 'Expected the sky hero section.');
  assert.ok(SPLASH.includes('id="sky-canvas"'), 'Expected the sky canvas.');
  assert.ok(
    SPLASH.includes('/cards/audio/spallation.mp3'),
    'Expected the Spallation soundtrack asset reference.'
  );
  assert.ok(
    SPLASH.includes('/api/game-daily'),
    'Expected the sky to read today\'s pair from /api/game-daily.'
  );
});

test('gold footer: five small gold logos centered, duplicates gone', () => {
  const foot = SPLASH.slice(SPLASH.indexOf('class="sky-foot"'), SPLASH.indexOf('</div>\n    </div>', SPLASH.indexOf('class="sky-foot"')));
  const labels = [...foot.matchAll(/class="social"[^>]*aria-label="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(labels, ['Instagram', 'TikTok', 'YouTube', 'Facebook Group', 'Email']);
  for (const href of [
    'https://www.instagram.com/sixdegreesofrock',
    'https://www.tiktok.com/@sixdegreesofrock',
    'https://www.youtube.com/@SixDegreesofRock',
    'https://www.facebook.com/groups/3634155073429202',
  ]) assert.ok(foot.includes(`href="${href}"`), `Expected ${href}.`);
  assert.ok(foot.includes('id="email-link" href="#"'), 'Email stays tap-assembled.');
  assert.ok(!foot.includes('sixdegreesofrock.com</a>'), 'Duplicate home link stays gone.');
  assert.ok(!foot.includes('Daily Chain &amp; games'), 'Duplicate Daily link stays gone.');
  assert.ok(!foot.includes('s-name') && !foot.includes('s-sub'), 'No pill names or subtitles.');
  assert.ok(foot.includes('<span class="f-mark">6*</span> <span class="f-slogan">&middot; Every band is closer than you think.</span>'));
  assert.match(SPLASH, /\.social-row \{ display: flex; gap: 2px; justify-content: center; flex-wrap: nowrap; \}/);
  const social = SPLASH.match(/a\.social \{([^}]*)\}/)[1];
  assert.ok(social.includes('width: 44px') && social.includes('height: 44px'));
  assert.ok(social.includes('background: none') && social.includes('border: none'));
  assert.ok(social.includes('color: var(--gold)'));
  assert.match(SPLASH, /--gold: #ffb454;/);
  assert.match(SPLASH, /a\.social svg \{[^}]*width: 16px; height: 16px;[^}]*color: var\(--gold\);/s);
  assert.match(SPLASH, /a\.social:hover svg, a\.social:focus-visible svg \{ color: #ffd9a0; \}/);
  assert.match(SPLASH, /\.sky-foot-line \.f-slogan \{ display: none; \}/);
  const sound = SPLASH.match(/\.sky-sound \{([^}]*)\}/)[1];
  assert.ok(sound.includes('background: none') && sound.includes('border: none'));
  assert.ok(sound.includes('color: var(--ink-faint)') && sound.includes('min-height: 44px'));
  assert.ok(SPLASH.includes('.sky-sound[aria-pressed="true"] { color: var(--gold); }'));
  assert.ok(SPLASH.includes("var parts = ['aaron', 'sixdegreesofrock', 'com'];"));
});
