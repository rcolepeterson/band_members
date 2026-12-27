// graph-home-v1 (Aaron, 2026-12-21): Instagram-style floating nav,
// exactly 5 buttons -- Search / Saucer / Home / Games / Profile --
// same on mobile and desktop, superseding the two-tier bottom nav.
// Clean title up top, no search bar (search lives in its card with
// counts, Loudwire Jump-to, Blabbermouth credit, Expand 1-4); cards
// pop over the graph; profile holds Sign in, Claim your node, socials,
// Sound, and the legal line under Sound.
//
// Pure helpers live in the explorer's GOVERNOR-SECTION and are extracted
// and executed here, the repo's standing pattern for this module; DOM /
// CSS wiring is covered by static assertions.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const EXPLORER = readFileSync(join(ROOT, 'scripts', 'sigma-explorer.mjs'), 'utf8');
const INDEX_HTML = readFileSync(join(ROOT, 'graph', 'index.html'), 'utf8');

function loadHelpers() {
  const start = EXPLORER.indexOf('// GOVERNOR-SECTION-START');
  const end = EXPLORER.indexOf('// GOVERNOR-SECTION-END');
  assert.ok(start >= 0 && end > start, 'governor section markers exist');
  const section = EXPLORER.slice(start, end).replace(/^export /gm, '');
  const factory = new Function(
    `${section}; return { mobileDegreeBudget, pushAnchorHistory };`
  );
  return factory();
}

const { mobileDegreeBudget, pushAnchorHistory } = loadHelpers();

test('degree segments budget like Expand steps from the opening view', () => {
  assert.deepEqual(mobileDegreeBudget(1), { degree: 1, maxNodes: 60 });
  assert.deepEqual(mobileDegreeBudget(2), { degree: 2, maxNodes: 120 });
  assert.deepEqual(mobileDegreeBudget(3), { degree: 3, maxNodes: 180 });
  assert.deepEqual(mobileDegreeBudget(4), { degree: 4, maxNodes: 240 });
  // Clamped to the segment set; junk reads as 1.
  assert.equal(mobileDegreeBudget(6).degree, 4);
  assert.equal(mobileDegreeBudget(0).degree, 1);
  assert.equal(mobileDegreeBudget('nope').degree, 1);
});

test('anchor history pushes previous anchors once, capped', () => {
  assert.deepEqual(pushAnchorHistory([], 'A', 'B'), ['A']);
  assert.deepEqual(pushAnchorHistory(['A'], 'B', 'C'), ['A', 'B']);
  // Same anchor (Expand, hub cycle, re-render) is not navigation.
  assert.deepEqual(pushAnchorHistory(['A'], 'B', 'B'), ['A']);
  assert.deepEqual(pushAnchorHistory([], null, 'B'), []);
  assert.deepEqual(pushAnchorHistory(['A', 'B'], 'B', 'C'), ['A', 'B']);
  const capped = pushAnchorHistory(['1', '2', '3'], '4', '5', 3);
  assert.deepEqual(capped, ['2', '3', '4']);
  // Input stack is not mutated.
  const input = ['A'];
  pushAnchorHistory(input, 'B', 'C');
  assert.deepEqual(input, ['A']);
});


test('nav markup: floating 5 buttons, search/saucer/home/games/profile', () => {
  const navAt = EXPLORER.indexOf('<nav class="sigma-mobile-nav"');
  assert.ok(navAt !== -1, 'floater exists');
  const nav = EXPLORER.slice(navAt, EXPLORER.indexOf('</nav>', navAt));
  const acts = [...nav.matchAll(/data-mobile-act="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(acts, ['search', 'wander', 'home', 'games', 'more']);
  assert.match(nav, /class="sigma-mobile-badge"/, 'saucer count badge');
  assert.match(nav, /aria-label="Saucer/, 'saucer label');
  assert.match(nav, /aria-label="Profile"/, 'profile circle');
  const searchAt = EXPLORER.indexOf('id="sigma-search-card"');
  const search = EXPLORER.slice(searchAt, EXPLORER.indexOf('id="sigma-mobile-games"', searchAt));
  for (const deg of [1, 2, 3, 4]) {
    assert.match(search, new RegExp(`data-degree="${deg}"`), `segment ${deg}`);
  }
  assert.match(search, /data-search-counts/, 'counts live in search card');
  assert.match(search, /Loudwire picks/, 'Jump-to is Loudwire');
  assert.match(search, /data-mobile-more="blabbermouth"/, 'Blabbermouth credit in card');
});

test('cards: games descriptions, Daily Connect, profile claim + legal', () => {
  for (const href of ['/daily', '/rawkle', '/cards', '/fantasy', '/hinge']) {
    assert.match(EXPLORER, new RegExp(`href="${href}"`), href);
  }
  assert.match(EXPLORER, /sigma-rawkle-tiles/, 'Rawkle monochrome tiles');
  assert.match(EXPLORER, /data-daily-pair/, 'Daily Connect X to Y slot');
  assert.match(EXPLORER, /Connect \$\{data\.band_a\.name\} to/, 'Daily pair from API');
  for (const desc of ['dealt as cards', 'Draft 5 picks', 'Who connects two bands']) {
    assert.match(EXPLORER, new RegExp(desc), desc);
  }
  const moreAt = EXPLORER.indexOf('id="sigma-mobile-more"');
  const more = EXPLORER.slice(moreAt, EXPLORER.indexOf('sigma-mobile-toast', moreAt));
  assert.match(more, /data-mobile-more="account"/, 'Sign in in profile');
  assert.match(more, /Claim your node/, 'claim encouragement');
  assert.match(more, /Add or edit your bands/, 'add/edit copy');
  assert.match(more, /data-profile-sound/, 'Sound row');
  assert.match(more, /sigma-profile-legal/, 'legal line under Sound');
  assert.match(more, /href="\/privacy\.html"/);
  assert.match(more, /href="\/terms\.html"/);
  assert.ok(more.indexOf('data-mobile-more="account"') < more.indexOf('Claim your node'),
    'claim sits under Sign in');
  assert.ok(more.indexOf('data-profile-sound') < more.indexOf('sigma-profile-legal'),
    'legal line under Sound');
});

test('degree tap collapses the search card so the view lands in the open', () => {
  // 2026-12-26 (SYL): the segments live in the opaque search sheet, the
  // camera fit reserves no space for it, and the degree change landed
  // centred behind the card -- it only "rendered" once Aaron closed the
  // card by hand. A degree tap is a view change, like the Jump-to chips:
  // collapse first, then fetch/render.
  const degree = EXPLORER.slice(
    EXPLORER.indexOf('function setMobileDegree('),
    EXPLORER.indexOf('function mobileGoBack()'),
  );
  const closeAt = degree.indexOf('closeMobileDrawers();');
  assert.ok(closeAt >= 0, 'degree change closes the drawers');
  assert.ok(closeAt < degree.indexOf('void governorLoadView({'),
    'card collapses before the fetch, so stars/arrival/retry are visible');
  assert.ok(closeAt < degree.indexOf('renderNeighborhood({ anchorId: state.anchorId, maxNodes'),
    'local path collapses too');
  // No-change taps keep the card: already-there toast and the island
  // explanation return before the collapse.
  assert.ok(degree.indexOf('Already ${deg} degree') < closeAt);
  assert.ok(degree.indexOf('toggleExpandNote(); return;') < closeAt);
  // Pending segment pulses while aria-pressed stays on the rendered
  // degree; reduced motion parks the pulse.
  assert.match(EXPLORER, /button\.is-pending\{[^}]*animation:sigma-degree-pending/);
  assert.match(EXPLORER, /@media \(prefers-reduced-motion:reduce\)\{#\$\{STAGE_ID\} \.sigma-mobile-expand button\.is-pending\{animation:none/);
  // Search-result travel from inside the card collapses it too; the
  // exact-multiples picker (which needs the card) never reaches there.
  const open = EXPLORER.slice(
    EXPLORER.indexOf('async function governorOpenSearchResult('),
    EXPLORER.indexOf('async function governorTravelTo('),
  );
  assert.match(open, /closeMobileDrawers\(\);/);
});

test('floater both viewports; clean title; no top search bar', () => {
  assert.match(EXPLORER, /\.sigma-mobile-nav\{position:absolute;left:50%/);
  assert.match(EXPLORER, /width:min\(372px,94vw\)/, 'floater capped width');
  assert.match(EXPLORER, /\.sigma-hero \.sigma-prompt\{display:none\}/, 'top search retired');
  assert.match(EXPLORER, /searchSlot\.appendChild\(promptEl\)/, 'search form moves into card');
  assert.match(EXPLORER, /\.sigma-wordmark\{font-weight:300;letter-spacing:0\.34em/, 'thin title');
  assert.match(INDEX_HTML, /#sign-in-btn \{ display: none !important; \}/,
    'top Sign in retired into profile card');
  assert.match(INDEX_HTML, /node-card__news/, 'news badge on band card');
  assert.match(INDEX_HTML, /Not in the news \(yet\)/, 'small-band fallback');
});

test('floater rhythm: card dock clears the floater', () => {
  assert.match(INDEX_HTML, /--mobile-bottom-nav-h: calc\(76px \+ env\(safe-area-inset-bottom/);
  assert.match(INDEX_HTML,
    /\.node-card \{\s*\n\s*bottom: var\(--mobile-bottom-nav-h\) !important;/);
});

test('keyboard covers floater, bio does not bump, canvas tap blurs search', () => {
  assert.match(EXPLORER, /\.sigma-kb-open \.sigma-mobile-nav\{transform:translate\(-50%,140%\)\}/);
  assert.match(EXPLORER, /input\.addEventListener\('focus'/);
  assert.match(EXPLORER, /canvasHost\.addEventListener\('pointerdown'/);
  assert.match(EXPLORER, /doc\.activeElement === input\) input\.blur\(\)/);
  assert.match(EXPLORER, /visualViewport/);
});

test('bio hide chevron, pill name brings it back, new selection un-hides', () => {
  assert.match(EXPLORER, /node-card__nav-hide/);
  assert.match(EXPLORER, /node-card--nav-hidden/);
  assert.match(EXPLORER, /addEventListener\('rbft:sigma-select', \(\) => setMobileCardHidden\(false\)\)/);
  assert.match(INDEX_HTML, /\.node-card\.node-card--nav-hidden/);
  assert.match(INDEX_HTML, /\.node-card__nav-hide \{ display: none; \}/,
    'desktop card has no hide chevron');
});


test('saucer/home/profile press existing controls', () => {
  assert.match(EXPLORER, /doc\.querySelector\('#wander-pill'\)/, 'saucer = wander playlist');
  assert.match(EXPLORER, /doc\.querySelector\('#sign-in-btn'\)/, 'profile sign-in proxy');
  assert.match(EXPLORER, /if \(act === 'home'\) goHome\(\);/, 'home returns to graph');
  assert.match(EXPLORER, /doc\.querySelector\('#add-band-btn'\)/, 'claim routes to add/edit');
});

test('floater text respects the 12px floor', () => {
  const navCss = EXPLORER.slice(EXPLORER.indexOf('.sigma-mobile-nav{position:absolute;left:50%'),
    EXPLORER.indexOf('@media (max-width:720px){'));
  for (const match of navCss.matchAll(/font-size:(\d+(?:\.\d+)?)px/g)) {
    assert.ok(Number(match[1]) >= 12, `font-size ${match[1]}px below floor`);
  }
});

test('v2: mobile fit clears nav + open card (graph above the bio card)', () => {
  // chromeInsets claims the bottom nav and the open, unhidden card as
  // chrome on narrow viewports only; desktop framing untouched.
  assert.match(EXPLORER, /host\.width <= NARROW_VIEWPORT_PX/);
  assert.match(EXPLORER, /stage\.querySelector\('\.sigma-mobile-nav'\)/);
  assert.match(EXPLORER, /nodeCardEl\.classList\.contains\('is-open'\)/);
  assert.match(EXPLORER, /node-card--nav-hidden/);
  // Card hide/reopen and card-on-open arrival reframe gently.
  assert.match(EXPLORER, /function reframeForCardChange\(\)/);
  assert.match(EXPLORER, /cardWasOpenForFit/);
});
