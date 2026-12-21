// bottom-nav-mobile-v1 (Aaron, 2026-12-20): Comet two-tier bottom nav
// for the graph on phones. Context pill (anchor · degree · nodes +
// Expand segments 1-4) over Back / Home / Wander / Games / Sign in /
// More. Mobile ONLY: desktop keeps footer-home-v1 untouched. Search
// stays pinned at top; the keyboard covers nav + bio, neither bumps
// up; the bio card docks 10px above the pill and hides via its chevron,
// returning via the pill name. Unavailable actions stay and explain
// themselves (stable-controls rule).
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

test('nav markup: context pill, 1-4 segments, six actions in order', () => {
  const navAt = EXPLORER.indexOf('<nav class="sigma-mobile-nav"');
  assert.ok(navAt !== -1, 'mobile nav exists');
  const nav = EXPLORER.slice(navAt, EXPLORER.indexOf('</nav>', navAt));
  assert.match(nav, /class="sigma-mobile-ctx"/, 'context pill name button');
  for (const deg of [1, 2, 3, 4]) {
    assert.match(nav, new RegExp(`data-degree="${deg}"`), `segment ${deg}`);
  }
  const acts = [...nav.matchAll(/data-mobile-act="(\w+)"/g)].map(m => m[1]);
  assert.deepEqual(acts, ['back', 'home', 'wander', 'games', 'signin', 'more']);
  assert.match(nav, /class="sigma-mobile-badge"/, 'wander count badge');
});

test('drawers: games list and more drawer carry the retired footer words', () => {
  for (const href of ['/daily', '/rawkle', '/cards', '/fantasy', '/hinge']) {
    assert.match(EXPLORER, new RegExp(`href="${href}"`), href);
  }
  const moreAt = EXPLORER.indexOf('id="sigma-mobile-more"');
  const more = EXPLORER.slice(moreAt, EXPLORER.indexOf('</div>', moreAt));
  assert.match(more, /sigma-howto-link/, 'How to explore rides the page delegation');
  assert.match(more, /href="\/privacy\.html"/);
  assert.match(more, /href="\/terms\.html"/);
  assert.match(more, /data-mobile-more="counts"/, 'Counts moved, not deleted');
  assert.match(more, /data-mobile-more="blabbermouth"/, 'Blabbermouth moved, not deleted');
  assert.match(more, /data-mobile-more="account"/);
});

test('desktop untouched: nav hidden by default, shown only <=720px', () => {
  assert.match(EXPLORER, /#\$\{STAGE_ID\} \.sigma-mobile-nav\{display:none\}/);
  const mobileAt = EXPLORER.lastIndexOf('@media (max-width:720px){');
  const mobile = EXPLORER.slice(mobileAt, EXPLORER.indexOf('function injectStyles', mobileAt));
  assert.match(mobile, /\.sigma-mobile-nav\{position:absolute/);
  assert.match(mobile, /\.sigma-footer-home\{display:none\}/,
    'footer home/legal retire on phone only');
  // The desktop footer home row itself still exists in markup + base CSS.
  assert.match(EXPLORER, /<div class="sigma-footer-home">/);
  assert.match(EXPLORER, /\.sigma-footer-home\{display:grid/);
});

test('10px rhythm: pill-to-actions gap and card dock above the pill', () => {
  const mobileAt = EXPLORER.lastIndexOf('@media (max-width:720px){');
  const mobile = EXPLORER.slice(mobileAt, EXPLORER.indexOf('function injectStyles', mobileAt));
  assert.match(mobile, /flex-direction:column;gap:10px/);
  assert.match(INDEX_HTML, /--mobile-bottom-nav-h: calc\(134px \+ env\(safe-area-inset-bottom/);
  assert.match(INDEX_HTML,
    /\.node-card \{\s*\n\s*bottom: var\(--mobile-bottom-nav-h\) !important;/);
});

test('keyboard covers nav, bio does not bump, canvas tap blurs search', () => {
  assert.match(EXPLORER, /\.sigma-kb-open \.sigma-mobile-nav\{transform:translateY\(120%\)\}/);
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

test('back explains itself with no history; wander/signin press page controls', () => {
  assert.match(EXPLORER, /No previous constellation yet/);
  assert.match(EXPLORER, /doc\.querySelector\('#wander-pill'\)/);
  assert.match(EXPLORER, /doc\.querySelector\('#sign-in-btn'\)/);
  assert.match(EXPLORER, /win\.location\.assign\('\/'\)/, 'Home is the main page');
  assert.match(INDEX_HTML,
    /#sigma-stage \.sigma-prompt button\.wander-pill \{ display: none; \}/,
    'search-pill saucer retires on phone, element stays for the nav to press');
});

test('brand and sign-in inset to the search pill arc centres', () => {
  const mobileAt = EXPLORER.lastIndexOf('@media (max-width:720px){');
  const mobile = EXPLORER.slice(mobileAt, EXPLORER.indexOf('function injectStyles', mobileAt));
  assert.match(mobile, /\.sigma-wordmark\{align-self:flex-start;text-align:left;padding-left:24px\}/);
  assert.match(INDEX_HTML, /padding: 6px calc\(3vw \+ 10px\) 0 0/);
});

test('mobile nav text respects the 12px floor', () => {
  const mobileAt = EXPLORER.lastIndexOf('@media (max-width:720px){');
  const mobile = EXPLORER.slice(mobileAt, EXPLORER.indexOf('function injectStyles', mobileAt));
  const navCss = mobile.slice(mobile.indexOf('.sigma-mobile-nav{position'));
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
