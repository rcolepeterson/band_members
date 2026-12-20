// Wander: visited-band trail + listen list (scripts/wander.mjs).
//
// Pins the three things that must not drift:
//   1. The listen-link priority order (Aaron, 2026-12-02):
//      Spotify -> YouTube -> Apple Music -> Bandcamp.
//   2. The gap-label copy — substitutions are labelled honestly
//      ("No Spotify — here's their Bandcamp"), never hidden, and a band
//      with no listen badge reads "No streaming link yet".
//   3. The share-link round trip (?wander=Name1|Name2), including band
//      names that contain the separator or an ampersand.
//   4. The how-to-card direction copy (Aaron, 2026-12-03; two lines
//      since the 2026-12-04 finalize): Wander is explained on the
//      page's own first-visit guide — one card, not a separate
//      sequenced card. Auto-start is the rule — no tap needed to
//      begin recording the trail. The lines name what the user sees
//      (the saucer + count, no visible pill text) and say no account
//      is needed.
//   5. The Model 2 trail rule (Aaron, 2026-12-03): every band tap
//      joins the trail — travelling to a band AND tapping one in
//      place (including bands revealed by expanding a constellation).
//      Person/member taps never count; repeat taps dedupe.
// Plus structural guards: the module tag loads after the explorer, the
// page hook exists, and the Wander CSS keeps the 12px text floor.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  WANDER_LISTEN_PRIORITY,
  WANDER_TRAIL_MAX,
  pickListenLink,
  wanderListenLabel,
  addToTrail,
  removeFromTrail,
  isBandNode,
  wanderBandFromSelect,
  buildWanderShareUrl,
  parseWanderParam,
  WANDER_HOWTO_COPY,
} from '../scripts/wander.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = readFileSync(join(__dirname, '..', 'graph', 'index.html'), 'utf8');
const WANDER_SRC = readFileSync(join(__dirname, '..', 'scripts', 'wander.mjs'), 'utf8');

// --- priority order ---------------------------------------------------------

test('listen priority is Spotify, YouTube, Apple Music, Bandcamp', () => {
  assert.deepEqual(WANDER_LISTEN_PRIORITY, ['spotify', 'youtube', 'apple_music', 'bandcamp']);
});

test('pickListenLink prefers Spotify over everything else', () => {
  const pick = pickListenLink({
    bandcamp: 'https://x.bandcamp.com',
    apple_music: 'https://music.apple.com/x',
    youtube: 'https://youtube.com/@x',
    spotify: 'https://open.spotify.com/artist/x',
  });
  assert.deepEqual(pick, { platform: 'spotify', url: 'https://open.spotify.com/artist/x' });
});

test('pickListenLink falls through the priority order', () => {
  assert.equal(pickListenLink({ bandcamp: 'b', apple_music: 'a', youtube: 'y' }).platform, 'youtube');
  assert.equal(pickListenLink({ bandcamp: 'b', apple_music: 'a' }).platform, 'apple_music');
  assert.equal(pickListenLink({ bandcamp: 'b' }).platform, 'bandcamp');
});

test('pickListenLink ignores blank and non-listen links', () => {
  assert.equal(pickListenLink({ spotify: '   ', instagram: 'https://instagram.com/x' }), null);
  assert.equal(pickListenLink({ website: 'https://example.com' }), null);
  assert.equal(pickListenLink({}), null);
  assert.equal(pickListenLink(null), null);
  assert.equal(pickListenLink(undefined), null);
});

// --- gap-label copy (pinned verbatim) ---------------------------------------

test('listen labels: Spotify reads plain, substitutions name what we have', () => {
  assert.equal(wanderListenLabel({ platform: 'spotify', url: 'u' }), 'Listen on Spotify');
  assert.equal(wanderListenLabel({ platform: 'youtube', url: 'u' }), "No Spotify — here's their YouTube");
  assert.equal(wanderListenLabel({ platform: 'apple_music', url: 'u' }), "No Spotify — here's their Apple Music");
  assert.equal(wanderListenLabel({ platform: 'bandcamp', url: 'u' }), "No Spotify — here's their Bandcamp");
  assert.equal(wanderListenLabel(null), 'No streaming link yet');
});

// --- trail behaviour --------------------------------------------------------

test('addToTrail keeps first-visit order and dedupes revisits', () => {
  let trail = [];
  trail = addToTrail(trail, { id: 'Heart', name: 'Heart' });
  trail = addToTrail(trail, { id: 'War (Long Beach)', name: 'War', uuid: 'u1' });
  trail = addToTrail(trail, { id: 'Heart', name: 'Heart' });
  assert.deepEqual(trail.map(t => t.id), ['Heart', 'War (Long Beach)']);
  assert.equal(trail[1].uuid, 'u1');
});

test('addToTrail does not mutate its input and caps the trail', () => {
  const before = [{ id: 'A', name: 'A', uuid: null }];
  const after = addToTrail(before, { id: 'B', name: 'B' });
  assert.equal(before.length, 1);
  assert.equal(after.length, 2);

  let trail = [];
  for (let i = 0; i < WANDER_TRAIL_MAX + 5; i += 1) {
    trail = addToTrail(trail, { id: `Band ${i}`, name: `Band ${i}` });
  }
  assert.equal(trail.length, WANDER_TRAIL_MAX);
});

test('removeFromTrail drops one band and keeps the rest in order', () => {
  const trail = [
    { id: 'A', name: 'A', uuid: null },
    { id: 'B', name: 'B', uuid: null },
    { id: 'C', name: 'C', uuid: null },
  ];
  assert.deepEqual(removeFromTrail(trail, 'B').map(t => t.id), ['A', 'C']);
  assert.deepEqual(removeFromTrail(trail, 'missing').map(t => t.id), ['A', 'B', 'C']);
});

// --- Model 2 trail rule (Aaron, 2026-12-03) -----------------------------------
// The handler records wanderBandFromSelect(detail) through addToTrail;
// these pins compose the helpers the same way so the rule itself is
// covered, and a structural guard keeps the handler from regrowing a
// "must follow a travel" gate.

function recordSelect(trail, detail) {
  const bandId = wanderBandFromSelect(detail);
  return bandId ? addToTrail(trail, { id: bandId, name: bandId }) : trail;
}

test('Model 2: a band tap without any travel joins the trail', () => {
  // Aaron's scenario: expand Mammoth, tap a band never heard of.
  let trail = [];
  trail = recordSelect(trail, { id: 'Electric Son', type: 'band' });
  assert.deepEqual(trail.map(t => t.id), ['Electric Son']);
});

test('Model 2: person/member taps never join the trail', () => {
  let trail = [];
  trail = recordSelect(trail, { id: 'Some Singer', type: 'member' });
  trail = recordSelect(trail, { id: 'Some Drummer', type: 'person' });
  trail = recordSelect(trail, { id: 'No Type' });
  trail = recordSelect(trail, null);
  trail = recordSelect(trail, undefined);
  assert.deepEqual(trail, []);
});

test('Model 2: repeat taps on the same band dedupe, order is first-visit', () => {
  let trail = [];
  trail = recordSelect(trail, { id: 'Mammoth', type: 'band' });
  trail = recordSelect(trail, { id: 'Electric Son', type: 'band' });
  trail = recordSelect(trail, { id: 'Mammoth', type: 'band' });
  trail = recordSelect(trail, { id: 'Electric Son', type: 'band' });
  assert.deepEqual(trail.map(t => t.id), ['Mammoth', 'Electric Son']);
});

test('Model 2: search-travel still counts (travel anchors gate on band nodes)', () => {
  // The travel path records the anchor only when its node is a band.
  assert.equal(isBandNode({ id: 'Mammoth', type: 'band' }), true);
  assert.equal(isBandNode({ id: 'Some Singer', type: 'member' }), false);
  assert.equal(isBandNode(null), false);
  assert.equal(isBandNode(undefined), false);
  assert.equal(isBandNode({ id: 'Mystery' }), false);
  // And the travel listener is still wired to the pending-anchor record.
  assert.match(WANDER_SRC, /addEventListener\('rbft:sigma-travel'/, 'travel listener exists');
  assert.match(WANDER_SRC, /tryRecordPending\(\)/, 'travel path still records via lookup');
});

test('Model 2: the select handler records without requiring a preceding travel', () => {
  assert.match(WANDER_SRC, /wanderBandFromSelect\(detail\)/, 'handler uses the Model 2 decision helper');
  assert.doesNotMatch(
    WANDER_SRC,
    /!pendingAnchor \|\| detail\.id !== pendingAnchor/,
    'the old travel-first gate is gone'
  );
});

// --- share-link round trip ----------------------------------------------------

test('share URL carries plain band names in the wander param', () => {
  const url = buildWanderShareUrl('https://sixdegreesofrock.com', '/graph/', ['Heart', 'Pearl Jam']);
  assert.equal(url, 'https://sixdegreesofrock.com/graph/?wander=Heart|Pearl%20Jam');
  assert.deepEqual(parseWanderParam('?wander=Heart|Pearl%20Jam'), ['Heart', 'Pearl Jam']);
});

test('names containing the separator or an ampersand survive the round trip', () => {
  const names = ['Simon & Garfunkel', 'A|B', 'Hüsker Dü'];
  const url = buildWanderShareUrl('https://sixdegreesofrock.com', '/graph/', names);
  const search = url.slice(url.indexOf('?'));
  assert.deepEqual(parseWanderParam(search), names);
});

test('empty trail builds the bare graph URL; missing param parses empty', () => {
  assert.equal(buildWanderShareUrl('https://sixdegreesofrock.com', '/graph/', []), 'https://sixdegreesofrock.com/graph/');
  assert.deepEqual(parseWanderParam(''), []);
  assert.deepEqual(parseWanderParam('?anchor=Heart'), []);
  assert.deepEqual(parseWanderParam('?wander='), []);
});

// --- directions on the how-to card (copy pinned verbatim) --------------------

test('how-to direction copy is pinned verbatim (two lines)', () => {
  assert.deepEqual(WANDER_HOWTO_COPY, [
    'Your wander is already recording. Every band you tap or travel to joins the saucer up top — the number is your count.',
    "When you're done exploring, tap the saucer. You'll get your bands in order, each with a listen link. No account needed.",
  ]);
  // The old single line named a text label the pill doesn't show
  // ('Your wander' up top) — it must not come back.
  assert.doesNotMatch(WANDER_SRC, /turn it into a playlist/, 'old how-to line is gone');
});

test('Wander direction is static at first paint; module dedupes, never appends a second piece', () => {
  assert.match(WANDER_SRC, /getElementById\('graph-howto-wander-list'\)/, 'targets the Wander group list');
  assert.match(WANDER_SRC, /group\.hidden = false/, 'activation unhides the group');
  assert.match(WANDER_SRC, /if \(!list\.querySelector\('\.wander-howto-item'\)\)/,
    'append loop is fallback-only when static items are missing');
  assert.doesNotMatch(WANDER_SRC, /list\.querySelector\('\.wander-howto-item'\)\) return/,
    'static items do not early-return before unhiding');
  assert.match(INDEX_HTML, /id="graph-howto-popover"/, 'the how-to card exists on the page');
  for (const line of WANDER_HOWTO_COPY) {
    assert.ok(INDEX_HTML.includes(`<li class="wander-howto-item">${line}</li>`),
      `exact copy static in initial card: ${line}`);
  }
  assert.equal(INDEX_HTML.split('class="wander-howto-item"').length - 1, 2);
  assert.match(INDEX_HTML, /body\.rbft-sigma-boot \.graph-howto-wander\[hidden\]\{display:block\}/,
    'sigma boot shows complete group at first paint');
  assert.match(INDEX_HTML, /\.graph-howto-wander\[hidden\]\{display:none\}/,
    'SVG mode keeps Wander group hidden');
});

test('panel copy is pinned verbatim (2026-12-04 finalize)', () => {
  // Sub-copy: order, tap-name, tap-Listen, tap-× — the four things a
  // first-timer needs, in plain words.
  assert.match(
    WANDER_SRC,
    /The bands you visited, in the order you visited them\. Tap a name to go back to it\. Tap Listen to hear that band\. Tap × to remove one\./,
    'panel sub-copy'
  );
  // Honesty line: Listen opens a band page, not a song — said plainly
  // so the list never overpromises playback.
  assert.match(
    WANDER_SRC,
    /Listen opens the band's page on that service\. Work down the list top to bottom\./,
    'panel honesty line'
  );
  assert.match(WANDER_SRC, />Send this wander to someone</, 'share label');
  assert.match(
    WANDER_SRC,
    /No bands yet\. Tap any band in the graph and it will show up here\./,
    'empty state'
  );
  // Old copy is gone.
  assert.doesNotMatch(WANDER_SRC, /The bands you visited this session/, 'old sub-copy is gone');
  assert.doesNotMatch(WANDER_SRC, />Share this wander</, 'old share label is gone');
  assert.doesNotMatch(WANDER_SRC, /tap a band and it lands here/, 'old empty state is gone');
});

test('no standalone intro card remains', () => {
  assert.doesNotMatch(WANDER_SRC, /wander-intro/, 'module builds no intro card');
  assert.doesNotMatch(INDEX_HTML, /\.wander-intro/, 'page carries no intro card CSS');
});

// --- structural guards --------------------------------------------------------

test('the wander module loads after the explorer module, at end of body', () => {
  const sigmaTag = INDEX_HTML.indexOf('<script type="module" src="/scripts/sigma-explorer.mjs"></script>');
  const wanderTag = INDEX_HTML.indexOf('<script type="module" src="/scripts/wander.mjs"></script>');
  assert.ok(sigmaTag !== -1, 'sigma module tag exists');
  assert.ok(wanderTag !== -1, 'wander module tag exists');
  assert.ok(wanderTag > sigmaTag, 'wander loads after the explorer');
  assert.ok(wanderTag > INDEX_HTML.indexOf('<body>'), 'wander tag is inside body, not head');
});

test('the page exposes the band-links hook Wander reuses', () => {
  assert.match(INDEX_HTML, /window\.RBFT_BAND_LINKS_FOR = bandLinksForNode;/);
});

test('Wander CSS keeps the 12px text floor', () => {
  const start = INDEX_HTML.indexOf('button.wander-pill {');
  assert.ok(start !== -1, 'wander CSS block exists');
  // Bound the slice at the next section comment so the whole Wander
  // block (in-bar pill, panel, media queries) is covered and
  // unrelated CSS can't leak in.
  const endAt = INDEX_HTML.indexOf('/* Sign-up / signed-in UI', start);
  assert.ok(endAt !== -1, 'wander CSS block is complete');
  const css = INDEX_HTML.slice(start, endAt);
  const sizes = [...css.matchAll(/font-size:\s*([0-9.]+)(px|rem)/g)];
  assert.ok(sizes.length >= 5, 'wander CSS declares font sizes to check');
  for (const [, value, unit] of sizes) {
    const px = unit === 'px' ? Number(value) : Number(value) * 16;
    assert.ok(px >= 12, `wander font-size ${value}${unit} is below the 12px floor`);
  }
});

test('the pill sits inside the search pill, right of the burger', () => {
  // Aaron, 2026-12-03: v4 landed the pill OUTSIDE the search pill
  // ("SO close") — it belongs inside the form, as its last zone.
  assert.match(WANDER_SRC, /querySelector\('\.sigma-prompt form'\)/, 'pill targets the search form itself');
  assert.match(WANDER_SRC, /querySelector\('\.sigma-menu-toggle'\)/, 'pill anchors on the burger');
  assert.match(WANDER_SRC, /burger\.after\(pillEl\)/, 'pill inserts right of the burger, inside the form');
  // A bare <button> inside a form defaults to submit — the pill must
  // never run a search when tapped.
  assert.match(WANDER_SRC, /pillEl\.type = 'button'/, 'pill never submits the search form');
  // The old outside-the-pill row layout is gone from module and CSS.
  assert.doesNotMatch(WANDER_SRC, /wander-in-bar/, 'module no longer flags the prompt as a row');
  assert.doesNotMatch(INDEX_HTML, /wander-in-bar/, 'page carries no in-bar row CSS');
});

test('the pill is Aaron\'s own saucer vector with the count to its right, named by aria-label', () => {
  // Aaron, 2026-12-03: an icon takes way less space than a text label,
  // at every width — no phone/desktop label split. The icon is a UFO
  // (dome + wide flat disc), NO surrounding circle, silver like the
  // snowflake brand mark (.sigma-brand-mark #e8eef6), Aaron's OWN Corel
  // vector dropped in verbatim — "no redraw", viewBox cropped to the
  // saucer's bounding box in his original units.
  // Border cleanup (2026-12-11, Aaron's Dec 9 direction): 30px saucer,
  // EMPTY disc, count as a sibling span to the RIGHT, stroke weighted
  // 10 -> 20 units for the small size (the path itself unchanged).
  assert.match(WANDER_SRC, /class="wander-pill-icon"/, 'pill carries the UFO icon');
  const iconMatch = WANDER_SRC.match(/WANDER_PILL_ICON = '([^']+)'/);
  assert.ok(iconMatch, 'icon constant exists');
  const icon = iconMatch[1];
  assert.match(icon, /M4984\.13 950\.94c108\.41,12\.91 185\.54,41\.54 138\.58,78\.65/, 'Aaron\'s saucer path, verbatim (start)');
  assert.match(icon, /34\.04,-0\.77 103\.14,40\.95 119\.67,100\.39z/, 'Aaron\'s saucer path, verbatim (close)');
  assert.match(icon, /viewBox="4593\.63 844\.52 549\.12 278\.6"/, 'viewBox cropped to the saucer bbox in Aaron\'s units');
  assert.match(icon, /stroke-width="20"/, 'stroke weighted up for 30px, in his units');
  assert.match(icon, /<\/svg><span class="wander-pill-count"><\/span>$/, 'count is a sibling span to the RIGHT of the saucer');
  assert.doesNotMatch(icon, /<text/, 'the disc is empty — no count inside the SVG');
  assert.doesNotMatch(icon, /<circle/, 'no porthole dots');
  assert.doesNotMatch(icon, /<ellipse/, 'no redrawn disc — Aaron\'s path only');
  assert.doesNotMatch(icon, /r="10"/, 'no surrounding circle around the UFO');
  assert.doesNotMatch(WANDER_SRC, /stickman|stick figure/, 'the stickman is gone');
  assert.match(WANDER_SRC, /setAttribute\('aria-label', 'Your wander'\)/, 'aria-label names the button');
  assert.doesNotMatch(WANDER_SRC, /wander-pill-label/, 'no text label span remains');
  assert.doesNotMatch(WANDER_SRC, /wanderPillText/, 'no pill-text helper remains');
  assert.doesNotMatch(INDEX_HTML, /\.wander-pill-label/, 'no label CSS remains');
  assert.doesNotMatch(INDEX_HTML, /\.wander-pill-count \{ display: none/, 'count shows at every width');
  const iconAt = INDEX_HTML.indexOf('.wander-pill-icon {');
  assert.ok(iconAt !== -1, 'icon CSS exists');
  const iconRule = INDEX_HTML.slice(iconAt, INDEX_HTML.indexOf('}', iconAt));
  assert.match(iconRule, /color:\s*#e8eef6/, 'icon is silver like the snowflake brand mark');
  assert.match(iconRule, /width:\s*30px/, 'saucer at the approved 30px');
  // The saucer floats bare — the old bordered pill read as a circle
  // around it (Aaron, 2026-12-03). No border, no background, no radius.
  const pillAt = INDEX_HTML.indexOf('button.wander-pill {');
  assert.ok(pillAt !== -1, 'pill CSS exists');
  const pillRule = INDEX_HTML.slice(pillAt, INDEX_HTML.indexOf('}', pillAt));
  assert.match(pillRule, /border:\s*none/, 'pill carries no border (no circle)');
  assert.match(pillRule, /background:\s*none/, 'pill carries no background disc');
  assert.match(pillRule, /border-radius:\s*0/, 'pill radius explicitly zeroed (no circle)');
  assert.doesNotMatch(pillRule, /rgba\(39, 184, 255/, 'the old blue circle border is gone');
});

test('pill CSS keeps a 44px tap target inside the search pill', () => {
  const start = INDEX_HTML.indexOf('button.wander-pill {');
  assert.ok(start !== -1, 'pill CSS exists');
  const pillRule = INDEX_HTML.slice(start, INDEX_HTML.indexOf('}', start));
  assert.match(pillRule, /min-height:\s*44px/, 'pill target is at least 44px tall');
});
