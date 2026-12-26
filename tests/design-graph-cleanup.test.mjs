// Design border cleanup, graph slice (2026-12-11): node cards, graph
// footer/chrome, Wander UFO.
//
// The rules (approved previews, Dec 11): 24px between groups, grouping
// by background shift instead of a box border, one divider per level,
// leftover row lines 1px at 7% horizontal only, borders only for
// state/focus and inputs (inputs >=3:1), quiet 12px uppercase labels,
// no text under 12px, status colours never the Hinge gold #ffb454 /
// blue #27b8ff meanings (footer-home-v1, 2026-12-12, later moved the
// footer gold onto Expand, the action; Blabbermouth is white and always
// present, story or site). Solver/layout/camera/labels and all card
// data and logic are untouched -- these tests pin the chrome so a
// later edit can't quietly re-box it.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = readFileSync(join(ROOT, 'graph', 'index.html'), 'utf8');
const EXPLORER = readFileSync(join(ROOT, 'scripts', 'sigma-explorer.mjs'), 'utf8');
const WANDER = readFileSync(join(ROOT, 'scripts', 'wander.mjs'), 'utf8');

// First rule body for an exact selector opener (no nested braces in
// any of the rules checked here).
function rule(src, opener) {
  const at = src.indexOf(opener);
  assert.ok(at !== -1, `rule exists: ${opener}`);
  const open = src.indexOf('{', at);
  return src.slice(open + 1, src.indexOf('}', open));
}

test('node card: no box border, 24px groups, background shifts, 7% row lines', () => {
  const card = rule(INDEX, '\n.node-card {');
  assert.match(card, /border: 0;/, 'card shell carries no box border');
  // Dark in both themes, so the tokens re-pin dark locally.
  assert.match(card, /--cleanup-row-line: rgba\(255,255,255,\.07\);/);
  assert.match(card, /--cleanup-shift: rgba\(255,255,255,\.05\);/);
  // The page tokens flip with the theme for surfaces that do.
  assert.match(INDEX, /--cleanup-row-line: rgba\(0,0,0,\.07\);/, 'light theme gets a dark 7% line');

  assert.match(rule(INDEX, '.node-card__header {'), /margin-bottom: 24px;/);
  const rows = rule(INDEX, '.node-card__rows {');
  assert.match(rows, /background: var\(--cleanup-shift\);/, 'info rows are one shifted group');
  assert.doesNotMatch(rows, /border:/, 'no box around the rows');
  assert.match(
    INDEX,
    /\.node-card__rows > :nth-child\(n\+3\) \{ border-top: 1px solid var\(--cleanup-row-line\); \}/,
    'leftover lines: 1px, 7%, horizontal, between rows only'
  );
  const conn = rule(INDEX, '.node-card__connections {');
  assert.match(conn, /margin-top: 24px;/);
  assert.match(conn, /background: var\(--cleanup-shift\);/);
  assert.doesNotMatch(conn, /border-top/, 'the old divider line is gone');

  for (const sel of ['.node-card__chip {', '.social-badge {', '.verification-chip {',
                     '.node-card__verify-details .verify-field {', '.node-card__tail {']) {
    assert.match(rule(INDEX, sel), /border: 0;/, `${sel} is borderless at rest`);
  }
  assert.doesNotMatch(rule(INDEX, '.node-card__chip-years {'), /border-left/,
    'no vertical divider inside a tenure chip');
  // Member pill collisions (Aaron, 2026-12-26): name one line, long
  // tenure wraps inside the pill / own line, pill never wider than card.
  assert.match(rule(INDEX, '.node-card__chip {'), /max-width: 100%;/);
  assert.match(rule(INDEX, '.node-card__chip--with-tenure {'), /flex-wrap: wrap;/);
  assert.match(rule(INDEX, '.node-card__chip-name {'), /white-space: nowrap;/);
  const years = rule(INDEX, '.node-card__chip-years {');
  assert.match(years, /white-space: normal;/);
  assert.match(years, /min-width: 0;/);
  assert.doesNotMatch(years, /white-space: nowrap;/);
  // Borders mean state: focus outlines survive the cleanup.
  for (const sel of ['.node-card__chip:focus-visible', '.social-badge:focus-visible',
                     '.node-card__follow:focus-visible']) {
    assert.match(INDEX, new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{[^}]*outline: 2px'),
      `${sel} keeps a focus outline`);
  }
  // Quiet labels stay 12px uppercase.
  for (const sel of ['.node-card__rows > .k {', '.node-card__row-label {']) {
    const r = rule(INDEX, sel);
    assert.match(r, /font-size: 12px;/);
    assert.match(r, /text-transform: uppercase;/);
    assert.match(r, /letter-spacing: 0\.08em;/);
  }
  // Peek keeps its compact rhythm (200px cap was sized for it).
  assert.match(INDEX, /\.node-card\.is-open\.node-card--peek \.node-card__connections \{ margin-top: 0; \}/);
});

test('Follow: real control, cyan-teal dot + word, logic and copy untouched', () => {
  const follow = rule(INDEX, '.node-card__follow {');
  assert.match(follow, /border: 0;/);
  assert.match(follow, /background: rgba\(143, 232, 246, 0\.13\);/, 'cyan-teal background shift');
  assert.match(follow, /color: #8fe8f6;/);
  assert.doesNotMatch(follow, /#ffb454|#27b8ff/i, 'never the Hinge gold/blue meanings');
  assert.match(INDEX, /\.node-card__follow::before \{[^}]*border-radius: 50%;/,
    'the dot is a pseudo-element, so textContent stays the plain word');
  assert.doesNotMatch(rule(INDEX, '.node-card__follow.is-following {'), /#ffb454|#c9a96a/i,
    'following state is cyan-teal too, not gold');
  // The control itself: band + member, signed-in, hidden states, copy.
  assert.match(INDEX, /function renderFollowAffordance\(node\) \{/);
  assert.match(INDEX, /const followText = isMember \? 'Follow' : 'Follow this band';/);
  assert.match(INDEX, /const followingText = 'Following';/);
  assert.match(INDEX, /\.node-card__follow\[hidden\] \{ display: none; \}/);
  // Name-as-website-link and badges are still the card's own.
  assert.match(INDEX, /renderBandNameLink\(nodeCardName, nodeName\(node\), cardLinks\.website\);/);
});

test('footer: text-only home row, Blabbermouth white, story-or-site, approved copy', () => {
  // footer-home-v1 (Aaron, 2026-12-12) supersedes the quiet 13px gold
  // strip under the pills: the strip wrapper is now display:contents in
  // the explorer so the link itself holds the third grid column, and
  // the page rule keeps only the one-line guarantee.
  const strip = rule(INDEX, '.opening-strip {');
  assert.match(strip, /justify-content: center;/);
  assert.match(strip, /text-align: center;/);
  assert.match(strip, /margin: 0;/);
  assert.match(strip, /flex-wrap: nowrap;/);
  assert.doesNotMatch(strip, /background|border(?!-box)/, 'no pill or box around the strip');
  assert.doesNotMatch(strip, /#ffb454/, 'the footer gold moved to Expand, the action');
  assert.match(EXPLORER, /\.sigma-footer \.opening-strip\{display:contents\}/,
    'the link itself holds the home-row grid column');
  assert.match(EXPLORER, /\.sigma-footer-word\{[^}]*font-size:14px;/,
    'home words at 14px, above the 12px legibility floor');
  assert.match(EXPLORER, /\.sigma-expand-pill\{color:#ffb454\}/, 'Expand gold');
  assert.match(EXPLORER, /\.sigma-counts-toggle\{color:#93a1b2\}/, 'Counts grey');
  assert.match(EXPLORER, /\.sigma-footer #opening-strip-link\{color:#eaf4fb\}/, 'Blabbermouth white');
  assert.match(EXPLORER, />Blabbermouth<\/a>/, 'fixed word every day, "news" dropped');
  assert.doesNotMatch(EXPLORER, /Blabbermouth news/);
  assert.doesNotMatch(EXPLORER, /opening-strip-headline/, 'no daily headline visible');
  // No story gate any more: a highlight story when the feeder has one,
  // blabbermouth.net itself otherwise -- never a missing or dead word.
  assert.match(INDEX, /const story = pick && pick\.source === 'highlight' \? pick\.story : null;/);
  assert.match(INDEX, /link\.href = 'https:\/\/blabbermouth\.net\/';/);
  assert.doesNotMatch(INDEX, /strip\.hidden = true;/);
  // No footer gap and no legal group space: the home row and the legal
  // line touch, targets meeting but never overlapping.
  assert.match(EXPLORER, /\.sigma-footer\{[^}]*gap:0;/);
  assert.match(EXPLORER, /\.sigma-footer \.sigma-legal\{margin:0;height:34px;/);
  // Approved copy exactly -- the preview's anchor-neutral rewording
  // was NOT adopted.
  assert.doesNotMatch(EXPLORER + INDEX, /more of this view, without leaving it/);
  assert.match(EXPLORER, /How to explore<\/button>/);
});

test('search input keeps a >=3:1 border; pixel tag and module placement intact', () => {
  // rgba(143,232,246,0.5) over the rgba(10,14,20) fill measures ~4.1:1.
  assert.match(EXPLORER, /border-radius:999px;border:1px solid rgba\(143,232,246,0\.5\);/);
  assert.match(rule(INDEX, '.wander-share-row input {'),
    /border: 1px solid rgba\(225, 244, 255, 0\.55\);/, 'Wander share input keeps its border');
  assert.ok(INDEX.includes('<script src="/scripts/meta-pixel.js"></script>'),
    'meta-pixel script tag preserved exactly');
  const head = INDEX.slice(0, INDEX.indexOf('</head>'));
  assert.doesNotMatch(head, /<script type="module"/, 'no module tags in head');
});

test('Wander UFO: 30px verbatim saucer, empty disc, count right, 44px target', () => {
  const icon = WANDER.match(/WANDER_PILL_ICON = '([^']+)'/)[1];
  assert.match(icon, /M4984\.13 950\.94c108\.41,12\.91 185\.54,41\.54 138\.58,78\.65/,
    "Aaron's Corel path, verbatim (start)");
  assert.match(icon, /34\.04,-0\.77 103\.14,40\.95 119\.67,100\.39z/,
    "Aaron's Corel path, verbatim (close)");
  assert.match(icon, /viewBox="4593\.63 844\.52 549\.12 278\.6"/, 'live viewBox kept');
  assert.match(icon, /stroke-width="20"/, 'only the stroke weighted up for 30px');
  assert.doesNotMatch(icon, /<text/, 'disc stays empty');
  assert.match(icon, /<\/svg><span class="wander-pill-count"><\/span>$/,
    'count to the RIGHT of the saucer');
  const pill = rule(INDEX, 'button.wander-pill {');
  assert.match(pill, /min-height: 44px;/, 'tap target at least 44px tall');
  assert.match(pill, /min-width: 44px;/, 'tap target at least 44px wide');
  assert.match(pill, /flex: none;/, 'the saucer never shrinks for the count');
  assert.match(rule(INDEX, '.wander-pill-icon {'), /width: 30px;/);
  const count = rule(INDEX, '.wander-pill-count {');
  assert.match(count, /white-space: nowrap;/, 'two digits stay on one line');
  assert.match(count, /font-variant-numeric: tabular-nums;/);
  // The input is the only flexible zone, so the search pill gives up
  // the room a two-digit count needs (trail cap 50 = two digits max).
  assert.match(EXPLORER, /\.sigma-prompt input\{\s*\n\s*flex:1;min-width:0;/);
  assert.match(WANDER, /export const WANDER_TRAIL_MAX = 50;/);
  assert.match(WANDER, /count\.textContent = `\$\{trail\.length\}`;/, 'renderPill logic untouched');
});

test('Wander panel: space and shifts, 7% rows, no divider above the footer', () => {
  assert.match(rule(INDEX, '.wander-panel {'), /border: 0;/);
  assert.match(INDEX, /\.wander-row \+ \.wander-row \{ border-top: 1px solid var\(--cleanup-row-line\); \}/);
  const foot = rule(INDEX, '.wander-panel-footer {');
  assert.match(foot, /margin-top: 24px;/);
  assert.doesNotMatch(foot, /border/);
  const label = rule(INDEX, '.wander-share-label {');
  assert.match(label, /font-size: 12px;/);
  assert.match(label, /text-transform: uppercase;/);
});

test('no text under 12px in the cleanup rules', () => {
  const sels = ['.node-card__follow {', '.wander-pill-count {', '.wander-share-label {',
                '.node-card__rows > .k {', '.node-card__row-label {', '.opening-strip {'];
  for (const sel of sels) {
    for (const [, v, unit] of rule(INDEX, sel).matchAll(/font-size:\s*([0-9.]+)(px|rem)/g)) {
      const px = unit === 'px' ? Number(v) : Number(v) * 16;
      assert.ok(px >= 12, `${sel} font-size ${v}${unit} is under the 12px floor`);
    }
  }
});
