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
//   4. The first-visit intro card copy + its once-per-browser flag
//      (Aaron + Nova, 2026-12-02 voice call): the card explains Wander
//      on first landing, is dismissible, and never comes back once
//      dismissed. Auto-start is the rule — no tap needed to begin
//      recording the trail.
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
  wanderPillText,
  addToTrail,
  removeFromTrail,
  buildWanderShareUrl,
  parseWanderParam,
  WANDER_INTRO_SEEN_KEY,
  WANDER_INTRO_TITLE,
  WANDER_INTRO_COPY,
  wanderIntroSeen,
  markWanderIntroSeen,
  shouldShowWanderIntro,
} from '../scripts/wander.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = readFileSync(join(__dirname, '..', 'graph', 'index.html'), 'utf8');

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

test('pill text carries the trail count', () => {
  assert.equal(wanderPillText(0), 'Your wander · 0');
  assert.equal(wanderPillText(5), 'Your wander · 5');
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

// --- first-visit intro (copy pinned verbatim, once per browser) ---------------

function fakeStorage() {
  const map = new Map();
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)); },
  };
}

test('intro copy is pinned verbatim', () => {
  assert.equal(WANDER_INTRO_TITLE, 'Your wander');
  assert.equal(
    WANDER_INTRO_COPY,
    "Wander the graph — every band you visit joins your trail. When you're ready, tap 'Your wander' up top and we'll turn your trail into a playlist."
  );
});

test('intro shows on first visit and never again after dismissal', () => {
  const storage = fakeStorage();
  assert.equal(wanderIntroSeen(storage), false);
  assert.equal(shouldShowWanderIntro(storage), true);
  markWanderIntroSeen(storage);
  assert.equal(storage.getItem(WANDER_INTRO_SEEN_KEY), '1');
  assert.equal(wanderIntroSeen(storage), true);
  assert.equal(shouldShowWanderIntro(storage), false);
});

test('intro stays out of the way on a shared-link landing, flag untouched', () => {
  const storage = fakeStorage();
  assert.equal(shouldShowWanderIntro(storage, { seededFromLink: true }), false);
  assert.equal(wanderIntroSeen(storage), false);
  assert.equal(shouldShowWanderIntro(storage, { seededFromLink: false }), true);
});

test('intro flag helpers survive missing or throwing storage', () => {
  const broken = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('blocked'); },
  };
  assert.equal(wanderIntroSeen(broken), false);
  assert.equal(wanderIntroSeen(null), false);
  assert.equal(wanderIntroSeen(undefined), false);
  assert.doesNotThrow(() => markWanderIntroSeen(broken));
  assert.doesNotThrow(() => markWanderIntroSeen(null));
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
  const start = INDEX_HTML.indexOf('.wander-pill {');
  assert.ok(start !== -1, 'wander CSS block exists');
  // Bound the slice at the next section comment so the whole Wander
  // block (pill, panel, intro card, 900px media query) is covered and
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

test('intro card CSS exists with a 44px dismiss target', () => {
  const start = INDEX_HTML.indexOf('.wander-intro {');
  assert.ok(start !== -1, 'intro card CSS exists');
  const closeAt = INDEX_HTML.indexOf('.wander-intro-close {', start);
  assert.ok(closeAt !== -1, 'intro close-button CSS exists');
  const closeRule = INDEX_HTML.slice(closeAt, INDEX_HTML.indexOf('}', closeAt));
  assert.match(closeRule, /width:\s*44px/, 'intro close target is 44px wide');
  assert.match(closeRule, /height:\s*44px/, 'intro close target is 44px tall');
});
