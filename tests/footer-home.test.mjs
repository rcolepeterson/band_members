// footer-home-v1 (Aaron, 2026-12-12): the graph footer feels like home.
//
// Three text-only words -- Expand gold, Counts grey, Blabbermouth white
// -- hold fixed grid columns in every constellation, so nothing moves
// when the view changes. The occasional moves (Members, Add it, Next
// group) take a conditional line ABOVE home; the legal line touches
// below. Expand is never hidden and never dead in a rendered view: a
// frontier expands, a proven-whole view (an island whoever the anchor
// is, or a multi-band region already fully on screen) opens a popup
// that says so. Blabbermouth is the day's story when the feeder has one
// and blabbermouth.net itself when it does not.
//
// expandHomeMessage lives in the explorer's GOVERNOR-SECTION (pure
// helpers, no DOM), so it is extracted and executed here exactly like
// graph-island.test.mjs does for isIslandView; the DOM/CSS wiring is
// covered by static assertions, the repo's standing pattern for this
// module.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const EXPLORER = readFileSync(join(ROOT, 'scripts', 'sigma-explorer.mjs'), 'utf8');
const INDEX_HTML = readFileSync(join(ROOT, 'graph', 'index.html'), 'utf8');

function loadGovernorHelpers() {
  const start = EXPLORER.indexOf('// GOVERNOR-SECTION-START');
  const end = EXPLORER.indexOf('// GOVERNOR-SECTION-END');
  assert.ok(start >= 0 && end > start, 'governor section markers must exist in sigma-explorer.mjs');
  const section = EXPLORER.slice(start, end).replace(/^export /gm, '');
  const factory = new Function(
    `${section}; return { expandHomeMessage, ISLAND_COPY, EXPAND_COMPLETE_COPY };`
  );
  return factory();
}

const { expandHomeMessage, ISLAND_COPY, EXPAND_COMPLETE_COPY } = loadGovernorHelpers();

const band = (name) => ({ id: name, name, type: 'band' });
const person = (name) => ({ id: name, name, type: 'person' });

const ISLAND = {
  kind: 'island',
  text: 'An island in the universe — no threads to other bands yet. This is the whole constellation.',
};
const COMPLETE = { kind: 'complete', text: 'Every connection in this region is on screen' };

// First rule body for an exact selector opener (no nested braces in any
// of the rules checked here) -- same helper as design-graph-cleanup.
function rule(src, opener) {
  const at = src.indexOf(opener);
  assert.ok(at !== -1, `rule exists: ${opener}`);
  // Skip template interpolations (${STAGE_ID}) in a selector list.
  let open = src.indexOf('{', at);
  while (open !== -1 && src[open - 1] === '$') open = src.indexOf('{', open + 1);
  return src.slice(open + 1, src.indexOf('}', open));
}

// The footer slice of the stage template, so order/class checks cannot
// be satisfied by a stray match elsewhere in the module.
function footerMarkup() {
  const at = EXPLORER.indexOf('<div class="sigma-footer">');
  assert.ok(at >= 0, 'footer exists in the stage template');
  const end = EXPLORER.indexOf('stage.hidden = false;', at);
  assert.ok(end > at, 'footer template ends before the stage is shown');
  return EXPLORER.slice(at, end);
}

// ---------------------------------------------------------------------------
// expandHomeMessage: only a proven-whole view gets a message
// ---------------------------------------------------------------------------

test('expandHomeMessage: the approved copy, exactly', () => {
  assert.equal(ISLAND_COPY, ISLAND.text);
  assert.equal(EXPAND_COMPLETE_COPY, COMPLETE.text);
  // The complete sentence is the Counts panel's existing frontier line,
  // not a second wording of the same state.
  assert.ok(EXPLORER.includes(`: '${COMPLETE.text}';`),
    'frontier line and Expand popup share one sentence');
});

test('expandHomeMessage: a band island -- one band, its members, nothing beyond', () => {
  assert.deepEqual(expandHomeMessage({
    anchorType: 'band',
    nodes: [band('Walk the Moon'), person('Nicholas Petricca'), person('Kevin Ray'),
      person('Sean Waugaman'), person('Eli Maiman')],
    frontier: [],
    truncated: false,
  }), ISLAND);
});

test('expandHomeMessage: a person island -- Dope standing in NSG is the same dead end', () => {
  // The shape isIslandView deliberately refuses (it stays band-only for
  // the card note and Add-it): a musician anchor whose whole component
  // holds one band. Expand still has nowhere to go, so home still
  // answers instead of hiding the word.
  assert.deepEqual(expandHomeMessage({
    anchorType: 'person',
    nodes: [person('Dope'), band('NSG'), person('NSG member B'), person('NSG member C')],
    frontier: [],
    truncated: false,
  }), ISLAND);
});

test('expandHomeMessage: a lone person and a lone band are islands too', () => {
  assert.deepEqual(expandHomeMessage({
    anchorType: 'person', nodes: [person('Dope')], frontier: [], truncated: false,
  }), ISLAND, 'no band at all is still the whole constellation');
  assert.deepEqual(expandHomeMessage({
    anchorType: 'band', nodes: [band('NSG')], frontier: [], truncated: false,
  }), ISLAND, 'a band with no members at all');
  // People with no band among them: bands <= 1, not bands === 1.
  assert.deepEqual(expandHomeMessage({
    anchorType: 'person',
    nodes: [person('Dope'), person('Someone Else')],
    frontier: [], truncated: false,
  }), ISLAND);
});

test('expandHomeMessage: a frontier means Expand still has real work -- null', () => {
  for (const view of [
    { anchorType: 'band', nodes: [band('NSG'), person('Dope')] },
    { anchorType: 'person', nodes: [person('Dope'), band('NSG')] },
    { anchorType: 'band', nodes: [band('A'), person('P'), band('B')] },
    { anchorType: 'person', nodes: [person('Dope')] },
  ]) {
    assert.equal(expandHomeMessage({ ...view, frontier: ['Just Beyond'], truncated: false }), null,
      `${view.anchorType} view with a frontier expands normally`);
  }
});

test('expandHomeMessage: a truncated view proves nothing -- null', () => {
  // A bigger budget may yet find more, island-shaped or not.
  assert.equal(expandHomeMessage({
    anchorType: 'band', nodes: [band('NSG'), person('Dope')], frontier: [], truncated: true,
  }), null);
  assert.equal(expandHomeMessage({
    anchorType: 'person', nodes: [person('Dope'), band('NSG')], frontier: [], truncated: true,
  }), null);
  assert.equal(expandHomeMessage({
    anchorType: 'band', nodes: [band('A'), person('P'), band('B')], frontier: [], truncated: true,
  }), null);
});

test('expandHomeMessage: a multi-band region fully on screen is complete, not an island', () => {
  assert.deepEqual(expandHomeMessage({
    anchorType: 'band',
    nodes: [band('A'), person('Shared'), band('B'), person('Only B')],
    frontier: [], truncated: false,
  }), COMPLETE);
  assert.deepEqual(expandHomeMessage({
    anchorType: 'person',
    nodes: [person('Shared'), band('A'), band('B'), band('C')],
    frontier: [], truncated: false,
  }), COMPLETE, 'a person anchor across three bands');
  assert.deepEqual(expandHomeMessage({
    anchorType: 'band', nodes: [band('A'), band('B')], frontier: [], truncated: false,
  }), COMPLETE, 'two bands is the boundary');
});

test('expandHomeMessage: unknown or missing pieces are null, never a guess', () => {
  assert.equal(expandHomeMessage(), null);
  assert.equal(expandHomeMessage({}), null);
  assert.equal(expandHomeMessage({
    anchorType: undefined, nodes: [band('NSG')], frontier: [], truncated: false,
  }), null, 'anchor not found in the view');
  assert.equal(expandHomeMessage({
    anchorType: 'scene', nodes: [band('NSG')], frontier: [], truncated: false,
  }), null, 'an anchor type the helper does not know');
  assert.equal(expandHomeMessage({
    anchorType: 'band', nodes: null, frontier: [], truncated: false,
  }), null);
  assert.equal(expandHomeMessage({
    anchorType: 'band', nodes: [], frontier: [], truncated: false,
  }), null, 'an empty view is not a whole constellation');
  assert.equal(expandHomeMessage({
    anchorType: 'band', nodes: 'NSG', frontier: [], truncated: false,
  }), null);
  assert.equal(expandHomeMessage({
    anchorType: 'band', nodes: [band('NSG')], frontier: null, truncated: false,
  }), null, 'no frontier proof');
  assert.equal(expandHomeMessage({
    anchorType: 'person', nodes: [person('Dope')], truncated: false,
  }), null, 'frontier missing outright');
  // Holes in the node list do not crash the count.
  assert.deepEqual(expandHomeMessage({
    anchorType: 'band', nodes: [null, band('NSG'), undefined], frontier: [], truncated: false,
  }), ISLAND);
});

// ---------------------------------------------------------------------------
// The home row: order, columns, colours, text only
// ---------------------------------------------------------------------------

test('home row: Expand, Counts, Blabbermouth, in that order, legal below', () => {
  const footer = footerMarkup();
  const at = (needle) => {
    const i = footer.indexOf(needle);
    assert.ok(i >= 0, `footer carries ${needle}`);
    return i;
  };
  const countsPanel = at('<div class="sigma-counts" id="sigma-counts" hidden>');
  const note = at('<p class="sigma-expand-note" id="sigma-expand-note"');
  const occasional = at('<div class="sigma-footer-occasional">');
  const home = at('<div class="sigma-footer-home">');
  const expand = at('>Expand</button>');
  const counts = at('>Counts</button>');
  const blabbermouth = at('>Blabbermouth</a>');
  const legal = at('<p class="sigma-legal">');
  assert.ok(countsPanel < note && note < occasional && occasional < home,
    'panels and the occasional line sit above home; the footer grows upward');
  assert.ok(home < expand && expand < counts && counts < blabbermouth && blabbermouth < legal,
    'Expand, Counts, Blabbermouth, then legal');
  // "news" dropped, and the words are the whole labels.
  assert.doesNotMatch(footer, /Blabbermouth news/);
  assert.match(footer, /aria-expanded="false" aria-controls="sigma-counts">Counts<\/button>/);
  assert.match(footer, /aria-controls="sigma-expand-note"/);
});

test('home row: fixed grid, Counts true centre, words never move', () => {
  const home = rule(EXPLORER, '.sigma-footer-home{');
  // QA tweak (2026-12-12): equal 1fr flanks around an 82px middle
  // column put Counts at the true centre; the first cut's 88px 88px 1fr
  // at min(340px,100%) did not.
  assert.match(home, /display:grid;/);
  assert.match(home, /grid-template-columns:1fr 82px 1fr;/);
  assert.match(home, /width:min\(364px,100%\);/);
  assert.match(home, /align-items:stretch/);
  assert.doesNotMatch(EXPLORER, /grid-template-columns:88px 88px 1fr/);
  assert.doesNotMatch(home, /margin/, 'no margin of its own -- legal touches it below');
  // The strip wrapper generates no box, so the link itself is column 3.
  assert.match(EXPLORER, /\.sigma-footer \.opening-strip\{display:contents\}/);
});

test('home words: gold, grey, white; text only, no pill, no caret', () => {
  assert.match(EXPLORER, /\.sigma-expand-pill\{color:#ffb454\}/, 'Expand gold, the action');
  assert.match(EXPLORER, /\.sigma-counts-toggle\{color:#93a1b2\}/, 'Counts grey');
  assert.match(EXPLORER, /\.sigma-footer #opening-strip-link\{color:#eaf4fb\}/, 'Blabbermouth white');

  const word = rule(EXPLORER, '.sigma-footer-word{');
  assert.match(word, /border:0;/);
  assert.match(word, /background:none;/);
  assert.match(word, /margin:0;/);
  assert.match(word, /font-size:14px;/);
  assert.match(word, /white-space:nowrap;/);
  assert.match(word, /align-items:flex-end;/, 'text rides the bottom of its target');
  assert.doesNotMatch(word, /border-radius|box-shadow/, 'no pill geometry');
  // The pills container and pill styling classes are gone. The one
  // pill-named class left, .sigma-expand-pill, is the retained JS hook
  // (stage.querySelector) and its rules carry colour only -- pinned
  // here so no pill geometry can creep back in under the old name.
  assert.doesNotMatch(EXPLORER, /sigma-footer-pills?\b/);
  assert.doesNotMatch(footerMarkup(), /class="[^"]*sigma-footer-pill/);
  assert.equal(rule(EXPLORER, '.sigma-expand-pill{'), 'color:#ffb454');
  assert.equal(rule(EXPLORER, '.sigma-expand-pill:hover{'), 'color:#ffc978');
  // No caret anywhere on the words: no glyph in the markup, no
  // pseudo-element drawing one, no caret class.
  assert.doesNotMatch(footerMarkup(), /[▾▸▼⌄˅›»]|caret/);
  assert.doesNotMatch(EXPLORER, /\.sigma-(footer-word|counts-toggle|expand-pill)::(before|after)/);
  // An outline is focus state only.
  assert.match(EXPLORER, /\.sigma-footer-word:focus-visible\{outline:2px solid rgba\(143,232,246,0\.8\);outline-offset:-2px\}/);
});

test('targets: 44px home with text at the bottom, 34px legal with text at the top, touching', () => {
  const homeWord = rule(EXPLORER, '.sigma-footer-home .sigma-footer-word{');
  assert.match(homeWord, /height:44px;/);
  assert.match(homeWord, /padding-left:4px;/, 'QA tweak: 4px side padding');
  assert.match(homeWord, /padding-right:4px/);
  assert.match(rule(EXPLORER, '.sigma-footer-word{'), /padding:0 10px 3px;/,
    '3px under the word, so the text sits at the bottom of the 44px target');

  assert.match(rule(EXPLORER, '.sigma-footer{'), /gap:0;/, 'no footer gap at all');
  const legal = rule(EXPLORER, '.sigma-footer .sigma-legal{');
  assert.match(legal, /margin:0;/, 'legal touches the home row');
  assert.match(legal, /height:34px;/);
  assert.match(legal, /display:flex;/);
  assert.match(legal, /align-items:flex-start;/);
  const legalTargets = rule(EXPLORER, '.sigma-footer .sigma-legal a,');
  assert.match(legalTargets, /height:34px;/);
  assert.match(legalTargets, /padding:3px 5px 0;/, 'text at the top of its own target');
  assert.match(legalTargets, /display:flex;/, 'QA tweak: legal links are flex');
  assert.match(legalTargets, /align-items:flex-start;/);
  assert.match(EXPLORER, /\.sigma-footer \.sigma-legal>span\{padding-top:3px\}/,
    'the separators line up with the words');
});

test('mobile: footer parks above the bottom nav, home/legal retire into it', () => {
  // bottom-nav-mobile-v1 (Aaron, 2026-12-20) supersedes the phone half
  // of footer-home-v1: Expand/Counts/Blabbermouth/legal live in the
  // two-tier bottom nav on phones. Desktop keeps the home row exactly.
  const mobileAt = EXPLORER.lastIndexOf('@media (max-width:720px){');
  const mobile = EXPLORER.slice(mobileAt, EXPLORER.indexOf('function injectStyles', mobileAt));
  assert.match(mobile, /\.sigma-footer\{bottom:calc\(var\(--mobile-bottom-nav-h,134px\) \+ 10px\)/,
    'occasional line + panels park 10px above the nav');
  assert.match(mobile, /\.sigma-footer-home\{display:none\}/,
    'home row and legal retire on phone only');
});

// ---------------------------------------------------------------------------
// The occasional line, Expand's popup, the sheet
// ---------------------------------------------------------------------------

test('occasional line: Members, Add it, Next group -- conditional, above home', () => {
  const footer = footerMarkup();
  const occasional = footer.slice(
    footer.indexOf('<div class="sigma-footer-occasional">'),
    footer.indexOf('<div class="sigma-footer-home">')
  );
  const members = occasional.indexOf('sigma-hub-groups__btn');
  const addIt = occasional.indexOf('sigma-island__btn');
  const nextGroup = occasional.indexOf('sigma-other-groups__btn');
  assert.ok(members >= 0 && members < addIt && addIt < nextGroup,
    'Members, Add it, Next group, all on the line above home');
  // Every one starts hidden and is a word, not a pill.
  for (const cls of ['sigma-hub-groups__btn', 'sigma-island__btn', 'sigma-other-groups__btn']) {
    assert.match(occasional, new RegExp(`class="sigma-footer-word ${cls}" hidden`), cls);
  }
  assert.match(occasional, /aria-label="Know a connection\? Add it">Add it<\/button>/);
  assert.match(rule(EXPLORER, '.sigma-footer-occasional .sigma-footer-word{'), /height:40px;/);
  assert.match(EXPLORER, /\.sigma-footer-word\[hidden\]\{display:none\}/,
    'a hidden occasional move takes no room');
  // Conditional wiring: Members only past one hub group, Add it only on
  // a band island, Next group only on an island or a filtered scene.
  assert.match(EXPLORER, /if \(!hubGroupsEl \|\| !info \|\| !info\.groupCount \|\| info\.groupCount <= 1\) \{/);
  assert.match(EXPLORER, /hubGroupsBtn\.textContent = hubGroupButtonLabel\(info, NEIGHBORHOOD_BUDGET\.HUB_SATELLITE_CAP\);/);
  assert.match(EXPLORER, /if \(islandBtn\) islandBtn\.hidden = !currentIsland;/);
  assert.equal(
    (EXPLORER.match(/otherGroupsBtn\.hidden = !\(\(currentExpandMessage && currentExpandMessage\.kind === 'island'\) \|\| graphFiltersActive\(\)\);/g) || []).length,
    2, 'governor and local paths agree on Next group');
  assert.match(EXPLORER, /'Next group'/);
});

test('Expand: always visible and enabled in a rendered view, popup toggles', () => {
  const footer = footerMarkup();
  const tag = footer.slice(
    footer.lastIndexOf('<button', footer.indexOf('sigma-expand-pill')),
    footer.indexOf('>Expand</button>')
  );
  assert.doesNotMatch(tag, /\bhidden\b|\bdisabled\b/, 'the word is in the template, live');
  assert.doesNotMatch(EXPLORER, /expandBtn\.hidden = true;/, 'nothing ever hides Expand');

  // updateChrome, the rendered-view path: message computed from the
  // view's own anchor/frontier/truncation, any old popup closed, the
  // word left visible and enabled.
  const chrome = EXPLORER.slice(
    EXPLORER.indexOf('currentExpandMessage = expandHomeMessage({'),
    EXPLORER.indexOf('expandBtn.hidden = false;') + 'expandBtn.hidden = false;'.length
  );
  assert.match(chrome, /anchorType: viewAnchor && viewAnchor\.type,/);
  assert.match(chrome, /nodes: view\.nodes,/);
  assert.match(chrome, /frontier: view\.frontier,/);
  assert.match(chrome, /truncated: view\.truncated,/);
  assert.match(chrome, /if \(expandNoteEl\) expandNoteEl\.hidden = true;/, 'a new view closes the old popup');
  assert.match(chrome, /expandBtn\.disabled = false;/);
  assert.match(chrome, /expandBtn\.setAttribute\('aria-disabled', 'false'\);/);
  assert.match(chrome, /expandBtn\.setAttribute\('aria-expanded', 'false'\);/);
  assert.match(chrome, /expandBtn\.hidden = false;$/);

  // The popup itself: Counts-style, above home, aria-live, gold on an
  // island; tapping Expand again puts it away, and the two panels
  // never stack.
  // twinkle-thinking-v1: the sentence lives in its own live span so the
  // quiet x beside it survives every message (tests/twinkle-thinking).
  assert.match(footer, /<p class="sigma-expand-note" id="sigma-expand-note" hidden><span class="sigma-expand-note__text" aria-live="polite"><\/span><button type="button" class="sigma-panel-close sigma-expand-note__close" aria-label="Close">&times;<\/button><\/p>/);
  assert.match(EXPLORER, /\.sigma-expand-note\[data-kind="island"\]\{color:#ffb454\}/);
  assert.match(EXPLORER, /if \(currentExpandMessage\) \{ toggleExpandNote\(\); return; \}/,
    'a whole view answers instead of re-fetching itself');
  const toggle = EXPLORER.slice(
    EXPLORER.indexOf('function toggleExpandNote() {'),
    EXPLORER.indexOf('function expand() {')
  );
  assert.match(toggle, /const open = expandNoteEl\.hidden;/);
  assert.match(toggle, /setCountsOpen\(false, false\);/, 'opening the popup closes Counts');
  assert.match(toggle, /expandNoteTextEl\.textContent = currentExpandMessage\.text;/);
  assert.match(toggle, /expandNoteEl\.dataset\.kind = currentExpandMessage\.kind;/);
  assert.match(toggle, /expandNoteEl\.hidden = !open;/, 'tap again puts it away');
  assert.match(toggle, /expandBtn\.setAttribute\('aria-expanded', String\(open\)\);/);
  assert.match(EXPLORER, /if \(open && expandNoteEl\) \{ expandNoteEl\.hidden = true;/,
    'opening Counts closes the popup');
});

test('Blabbermouth: story headline in title/aria only, site fallback otherwise', () => {
  // Template fallback first, so the word is never a dead link even
  // before the boot pick lands.
  assert.match(footerMarkup(),
    /<a class="sigma-footer-word" id="opening-strip-link" href="https:\/\/blabbermouth\.net\/" target="_blank" rel="noopener noreferrer">Blabbermouth<\/a>/);
  const render = INDEX_HTML.slice(
    INDEX_HTML.indexOf('function renderOpeningStrip(pick) {'),
    INDEX_HTML.indexOf('async function governorBoot()')
  );
  assert.match(render, /const story = pick && pick\.source === 'highlight' \? pick\.story : null;/);
  assert.match(render, /link\.href = story\.articleUrl;/);
  assert.match(render, /link\.title = story\.headline;/);
  assert.match(render, /link\.setAttribute\('aria-label', `Blabbermouth: \$\{story\.headline\}`\);/);
  assert.match(render, /\} else \{\s*\n\s*link\.href = 'https:\/\/blabbermouth\.net\/';/);
  assert.match(render, /link\.removeAttribute\('title'\);/);
  assert.match(render, /link\.removeAttribute\('aria-label'\);/);
  assert.match(render, /link\.hidden = false;\s*\n\s*strip\.hidden = false;/);
  assert.doesNotMatch(render, /textContent|innerHTML/,
    'feed text never becomes the label or HTML');
});

test('sheet open: narration stands down, the home words stay', () => {
  const hide = INDEX_HTML.slice(
    INDEX_HTML.indexOf('body.node-card-sheet-open .sigma-footer .sigma-counts,'),
    INDEX_HTML.indexOf('display: none !important;', INDEX_HTML.indexOf('body.node-card-sheet-open'))
  );
  for (const cls of ['sigma-counts', 'sigma-hint', 'sigma-context', 'sigma-frontier', 'sigma-island']) {
    assert.ok(hide.includes(`.sigma-footer .${cls}`), `${cls} hides with the narration`);
  }
  for (const cls of ['sigma-footer-home', 'sigma-footer-occasional', 'opening-strip',
                     'sigma-expand-pill', 'sigma-counts-toggle', 'sigma-legal']) {
    assert.ok(!hide.includes(cls), `${cls} stays while a sheet is open`);
  }
  assert.doesNotMatch(INDEX_HTML, /body\.node-card-sheet-open \.sigma-footer \.opening-strip/);
  // Staying means lifted with the footer, above the measured sheet.
  assert.match(INDEX_HTML,
    /body\.node-card-sheet-open \.sigma-footer \{[^}]*bottom: calc\(var\(--mobile-bottom-nav-h\) \+ var\(--sheet-height, var\(--peek-height\)\) \+ 20px\) !important;/);
});

test('Counts panel unchanged: collapsed by default, remembered, sentences inside', () => {
  assert.match(EXPLORER, /<div class="sigma-counts" id="sigma-counts" hidden>/);
  assert.match(EXPLORER, /rbft:graph-counts-open/);
  // twinkle-thinking-v1: the word opens remembered and closes through
  // the shared close, so a forced retry note never rewrites the choice.
  assert.match(EXPLORER, /if \(countsEl\.hidden\) setCountsOpen\(true\);\s*\n\s*else closeCountsPanel\(\);/);
  const footer = footerMarkup();
  const panel = footer.slice(
    footer.indexOf('<div class="sigma-counts"'),
    footer.indexOf('<p class="sigma-expand-note"')
  );
  for (const cls of ['sigma-counts__explore', 'sigma-context', 'sigma-frontier',
                     'sigma-island__text', 'sigma-hub-groups__text', 'sigma-other-groups__text']) {
    assert.ok(panel.includes(cls), `${cls} still lives in the panel`);
  }
});
