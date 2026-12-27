// Twinkling-stars thinking + panel close (Aaron, 2026-12-12).
//
// "lets go with that" on the twinkle preview: nothing for 300ms, the old
// constellation fades out over 350ms while the header and the Expand /
// Counts / Blabbermouth home row stay lit and put, stars only while a
// fetch thinks (no nodes, threads, spinner, box, or text), a 400ms
// crossfade on arrival, and an error stops the stars immediately with
// the prior constellation and the existing retry state. Counts and
// Expand's island / whole-region popup each get a quiet grey x, and the
// x, the word again, an outside tap, and Escape all close them.
//
// The timing/race controller and the sky are pure, so they are exercised
// for real with fake timers; the stage wiring is pinned by source, the
// way the rest of the explorer's DOM behaviour is.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import {
  THINKING_TIMING,
  TWINKLE_STAR_COUNT,
  TWINKLE_PERIOD_MS,
  TWINKLE_FLOOR,
  twinkleStars,
  starBrightness,
  createThinkingController,
} from '../scripts/twinkle-thinking.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const EXPLORER = readFileSync(join(__dirname, '..', 'scripts/sigma-explorer.mjs'), 'utf8');
const INDEX_HTML = readFileSync(join(__dirname, '..', 'graph/index.html'), 'utf8');
const TWINKLE = readFileSync(join(__dirname, '..', 'scripts/twinkle-thinking.mjs'), 'utf8');

function harness() {
  const events = [];
  const timers = new Map();
  let nextId = 1;
  const controller = createThinkingController({
    onShow: () => events.push('show'),
    onArrival: () => events.push('arrival'),
    onHide: () => events.push('hide'),
    onRestore: () => events.push('restore'),
    setTimeoutFn: (fn, ms) => { const id = nextId++; timers.set(id, { fn, ms }); return id; },
    clearTimeoutFn: (id) => timers.delete(id),
  });
  // Run every timer currently scheduled for exactly `ms`, the way the
  // clock reaching that beat would.
  const run = (ms) => {
    for (const [id, timer] of [...timers]) {
      if (timer.ms === ms) { timers.delete(id); timer.fn(); }
    }
  };
  return { controller, events, timers, run };
}

test('timing: 300ms of nothing, 350ms out, 400ms arrival', () => {
  assert.deepEqual({ ...THINKING_TIMING }, { delayMs: 300, fadeOutMs: 350, arrivalMs: 400 });
  const { controller, events, timers, run } = harness();
  const token = controller.begin();
  assert.deepEqual(events, [], 'nothing shows at the start of a fetch');
  assert.deepEqual([...timers.values()].map(t => t.ms), [300], 'one beat, 300ms');
  run(300);
  assert.deepEqual(events, ['show']);
  assert.equal(controller.succeed(token), true);
  assert.deepEqual(events, ['show', 'arrival']);
  assert.deepEqual([...timers.values()].map(t => t.ms), [400], 'stars stop after the crossfade');
  run(400);
  assert.deepEqual(events, ['show', 'arrival', 'hide']);
});

test('a fetch that beats the 300ms beat never flashes, landed or failed', () => {
  for (const outcome of ['succeed', 'restore']) {
    const { controller, events, timers, run } = harness();
    const token = controller.begin();
    assert.equal(controller[outcome](token), true);
    run(300); run(400);
    assert.deepEqual(events, [], `${outcome} inside the beat paints nothing`);
    assert.equal(timers.size, 0);
  }
});

test('error stops the stars immediately: restore, no arrival, no timer', () => {
  const { controller, events, timers, run } = harness();
  const token = controller.begin();
  run(300);
  assert.equal(controller.restore(token), true);
  assert.deepEqual(events, ['show', 'restore']);
  assert.equal(timers.size, 0, 'nothing left to twinkle over the retry');
});

test('superseded fetches paint nothing: only the newest token may land or fail', () => {
  const { controller, events, run } = harness();
  const stale = controller.begin();
  const fresh = controller.begin();
  assert.equal(controller.isCurrent(stale), false);
  assert.equal(controller.succeed(stale), false);
  assert.equal(controller.restore(stale), false);
  run(300);
  assert.deepEqual(events, ['show'], 'one sky, for the fresh fetch');
  assert.equal(controller.restore(stale), false, 'a stale error cannot kill the fresh stars');
  assert.equal(controller.succeed(fresh), true);
  run(400);
  assert.deepEqual(events, ['show', 'arrival', 'hide']);
});

test('rapid travel keeps the stars up: no flash back, even mid-arrival', () => {
  const { controller, events, timers, run } = harness();
  controller.begin();
  run(300);
  const second = controller.begin(); // travel again while thinking
  assert.deepEqual(events, ['show', 'show'], 'stars simply stay');
  assert.equal(timers.size, 0, 'no second delay beat');
  controller.succeed(second);
  const third = controller.begin(); // and again during the crossfade
  assert.deepEqual(events, ['show', 'show', 'arrival', 'show']);
  assert.equal(timers.size, 0, 'the arrival hide is cancelled, not raced');
  controller.restore(third);
  assert.deepEqual(events.at(-1), 'restore');
});

test('the sky: 175 deterministic stars, own periods, silver first', () => {
  const stars = twinkleStars();
  assert.equal(stars.length, TWINKLE_STAR_COUNT);
  assert.equal(TWINKLE_STAR_COUNT, 175);
  assert.deepEqual(twinkleStars(), stars, 'same sky on boot, stage, and every visit');
  for (const star of stars) {
    assert.ok(star.x >= 0 && star.x <= 1 && star.y >= 0 && star.y <= 1);
    assert.ok(star.periodMs >= TWINKLE_PERIOD_MS.min && star.periodMs <= TWINKLE_PERIOD_MS.max);
    assert.ok(star.radius >= 0.5 && star.radius <= 1.6, 'pinpoints, like the CSS field');
  }
  assert.deepEqual({ ...TWINKLE_PERIOD_MS }, { min: 1100, max: 2600 });
  const byColor = new Map();
  for (const star of stars) byColor.set(star.color.join(','), (byColor.get(star.color.join(',')) || 0) + 1);
  assert.ok(byColor.get('219,230,242') > stars.length / 2, 'mostly silver');
  assert.ok(byColor.get('143,232,246') > 0, 'some constellation cyan');
  assert.ok(byColor.get('255,201,140') > 0 && byColor.get('255,201,140') < stars.length / 5, 'a few warm');
  assert.ok(new Set(stars.map(s => s.periodMs)).size > 150, 'individual clocks, not lockstep tiles');
});

test('brightness only: 22-100% of peak, reduced motion static at the middle', () => {
  for (const star of twinkleStars()) {
    let low = Infinity; let high = -Infinity;
    for (let t = 0; t <= star.periodMs; t += 25) {
      const value = starBrightness(star, t);
      low = Math.min(low, value); high = Math.max(high, value);
    }
    assert.ok(low >= star.peak * TWINKLE_FLOOR - 1e-9);
    assert.ok(high <= star.peak + 1e-9);
    assert.ok(high - low > star.peak * 0.6, 'it actually twinkles');
    const still = starBrightness(star, 0, true);
    assert.equal(starBrightness(star, 123456, true), still, 'reduced motion never moves');
    assert.ok(Math.abs(still - star.peak * 0.61) < 1e-9, 'mid-brightness');
  }
  assert.match(TWINKLE, /prefers-reduced-motion: reduce/);
  assert.match(TWINKLE, /Static stars at mid-brightness; the opacity fades in CSS stay/);
});

test('canvas overlay, honestly: the CSS field stays, its tiles cannot twinkle', () => {
  // The existing starfield is four tiled gradient layers; a layer can
  // only pulse as a whole tile. It stays visible underneath and the
  // canvas carries the individual stars.
  assert.match(EXPLORER, /\.sigma-starfield\{position:absolute;inset:-15%/);
  assert.match(TWINKLE, /four tiled\s*\n\/\/ CSS radial-gradient layers/);
  assert.match(EXPLORER, /<div class="sigma-starfield" aria-hidden="true"><\/div>\s*\n\s*<canvas class="sigma-twinkle-stars" aria-hidden="true"><\/canvas>\s*\n\s*<div class="sigma-canvas-host"><\/div>/);
  assert.match(EXPLORER, /\.sigma-twinkle-stars\{position:absolute;inset:0;width:100%;height:100%;\s*\n\s*pointer-events:none;opacity:0;transition:opacity \$\{THINKING_TIMING\.fadeOutMs\}ms ease\}/);
});

test('thinking CSS: constellation out, header and home row untouched, card dims', () => {
  const css = EXPLORER.slice(
    EXPLORER.indexOf('TWINKLING-STARS THINKING'),
    EXPLORER.indexOf('/* Fog:', EXPLORER.indexOf('TWINKLING-STARS THINKING')),
  );
  for (const layer of ['sigma-canvas-host', 'sigma-home-star', 'sigma-focus-ring',
                       'sigma-star-label', 'sigma-power-satellite']) {
    assert.ok(css.includes(`body.rbft-thinking #\${STAGE_ID} .${layer}`), `${layer} fades out`);
  }
  assert.match(css, /\{opacity:0;pointer-events:none\}/,
    'the invisible constellation takes no taps');
  assert.doesNotMatch(css, /\.sigma-hero|\.sigma-footer|\.sigma-wordmark/,
    'header and home row stay lit and put -- not in a single selector');
  assert.match(css, /body\.rbft-thinking \.node-card\.is-open[^\n]*\{\s*\n\s*opacity:\.42;/,
    'an open card dims; travel still closes it only on arrival');
  assert.match(css, /rbft-thinking-arrival[^\n]*\.sigma-twinkle-stars\{opacity:0;\s*\n\s*transition:opacity \$\{THINKING_TIMING\.arrivalMs\}ms ease\}/);
  assert.match(css, /rbft-thinking-snap[\s\S]*\{transition:none !important\}/,
    'an error snaps back with no fade');
  assert.doesNotMatch(css, /transform|translate|scale\(|camera/,
    'opacity only: no layout, solver, or camera change');
});

test('governor fetch: token first, stars stop before retry, draw before crossfade', () => {
  const load = EXPLORER.slice(
    EXPLORER.indexOf('async function governorLoadView('),
    EXPLORER.indexOf('function governorRetry() {'),
  );
  assert.match(load, /thinking\.begin\(\)/);
  assert.match(load, /if \(thinkingToken !== null && !thinking\.isCurrent\(thinkingToken\)\) return 'superseded';/);
  assert.ok(load.indexOf('thinking.restore(token);') < load.indexOf('governorShowRetry(pending, status);'),
    'stars stop before the retry state paints');
  assert.ok(load.indexOf('setGovernorView(view, { animate, fallbackHops: hops, fallbackMaxNodes: maxNodes })')
      < load.indexOf('thinking.succeed(token);'),
    'the real constellation is drawn, then crossfaded in');
  assert.match(load, /AbortSignal\.timeout\(timeoutMs\)/,
    'the budget timeout is the same error path (5s total, 202 poll only)');
  assert.equal((load.match(/return 'superseded';/g) || []).length, 5,
    'stale at entry, after fetch, after the 202 poll wait, after json, and in fail()');
  // Callers: a superseded travel/search fires no card side effects.
  assert.match(EXPLORER, /if \(moved === 'superseded'\) return;\s*\n\s*stage\.dispatchEvent\(/);
  assert.match(EXPLORER, /if \(moved === 'superseded'\) return \{ ok: false, reason: 'superseded' \};/);
});

test('submitted search thinks from the submit; typeahead never does', () => {
  const search = EXPLORER.slice(
    EXPLORER.indexOf('async function governorExploreFor('),
    EXPLORER.indexOf('async function governorOpenSearchResult('),
  );
  assert.match(search, /const token = thinking\.begin\(\);/);
  assert.match(search, /return governorOpenSearchResult\(match, token, waitStartedAt\);/,
    'one beat and one 5s wait budget for both fetches, not a fresh 300ms for the view');
  assert.match(search, /AbortSignal\.timeout\(GOVERNOR_SEARCH_FETCH_TIMEOUT_MS\)/,
    'the search hop is capped so it cannot starve the view fetch');
  assert.equal((search.match(/thinking\.restore\(token\);/g) || []).length, 3,
    'unavailable, picker, and miss all bring the sky back at once');
  // Exactly two begins in the explorer: the view fetch and the submit.
  assert.equal((EXPLORER.match(/thinking\.begin\(\)/g) || []).length, 2);
});

test('initial load: same stars under the boot wording, spinner removed', () => {
  assert.doesNotMatch(INDEX_HTML, /rbft-boot-shell__spinner|rbft-boot-spin/);
  assert.match(INDEX_HTML, /<canvas class="rbft-boot-shell__stars" aria-hidden="true"><\/canvas>\s*\n\s*<div class="rbft-boot-shell__inner">/);
  assert.match(INDEX_HTML, /Loading the bands&hellip;/);
  assert.match(INDEX_HTML, /Mapping the universe of rock&hellip;/);
  assert.match(INDEX_HTML, /\.rbft-boot-shell__stars \{[^}]*pointer-events: none;[^}]*transition: opacity 350ms ease;/);
  // Rules first (2026-12-19): right after the boot shell + rules card,
  // ahead of the explorer that imports it; never in head. Execution is
  // still deferred and in order -- the early tag only starts the fetch
  // while the rest of the page parses, and the boot stars no longer
  // wait the 300ms beat (tests/graph-rules-first.test.mjs).
  const twinkleTag = INDEX_HTML.indexOf('<script type="module" src="/scripts/twinkle-thinking.mjs"></script>');
  const sigmaTag = INDEX_HTML.indexOf('<script type="module" src="/scripts/sigma-explorer.mjs"></script>');
  assert.ok(twinkleTag > INDEX_HTML.indexOf('<body>') && twinkleTag < sigmaTag);
  assert.ok(twinkleTag > INDEX_HTML.indexOf("classList.add('rbft-sigma-boot')"),
    'after the synchronous boot script, per the module-order rule');
  assert.ok(twinkleTag < INDEX_HTML.indexOf('<header'),
    'fetched at first paint, not end of body');
  // Boot stars stop for the live chrome and for the retry banner alike.
  assert.match(TWINKLE, /rbft-sigma-chrome/);
  assert.match(TWINKLE, /document\.getElementById\('governor-retry'\)/);
});

test('panel close: quiet grey x, 44px invisible target, reserved padding', () => {
  assert.match(EXPLORER, /<button type="button" class="sigma-panel-close sigma-counts__close"\s*\n\s*aria-label="Close Counts">&times;<\/button>/);
  assert.match(EXPLORER, /class="sigma-panel-close sigma-expand-note__close" aria-label="Close">&times;<\/button>/);
  assert.match(EXPLORER, /\.sigma-panel-close\{position:absolute;top:0;right:0;width:44px;height:44px;\s*\n\s*border:0;margin:0;padding:0;background:none;color:#8b98a8;font:inherit;font-size:18px;/);
  assert.match(EXPLORER, /\.sigma-counts\{position:relative;[^}]*padding:14px 44px;/);
  assert.match(EXPLORER, /\.sigma-expand-note\{position:relative;[^}]*padding:12px 44px;/);
  // The approved colours stand: island gold, Counts sentences as they were.
  assert.match(EXPLORER, /\.sigma-expand-note\[data-kind="island"\]\{color:#ffb454\}/);
  assert.match(EXPLORER, /\.sigma-counts__explore\{margin:0;font-size:13px;color:#93a1b2\}/);
  assert.match(EXPLORER, /countsCloseEl\.addEventListener\('click', closeCountsPanel\)/);
  assert.match(EXPLORER, /expandNoteCloseEl\.addEventListener\('click', closeExpandNote\)/);
});

test('close ways: x, word again, outside tap, Escape; panels stay exclusive', () => {
  const outside = EXPLORER.slice(
    EXPLORER.indexOf('// Outside tap puts a footer panel away'),
    EXPLORER.indexOf('if (!actionRow.contains(event.target)) hideTip();'),
  );
  assert.match(outside, /!countsEl\.contains\(event\.target\)/);
  assert.match(outside, /!countsToggle\.contains\(event\.target\)|countsToggle\.contains\(event\.target\)/);
  assert.match(outside, /closeCountsPanel\(\);/);
  assert.match(outside, /!expandNoteEl\.contains\(event\.target\)/);
  assert.match(outside, /closeExpandNote\(\);/);
  assert.doesNotMatch(outside, /event\.preventDefault\(\)|event\.stopPropagation\(\)/,
    'the same tap still travels, retries, searches, and works the burger, filters, and card');
  const escape = EXPLORER.slice(
    EXPLORER.indexOf("doc.addEventListener('keydown'"),
    EXPLORER.indexOf("doc.addEventListener('pointerdown'"),
  );
  assert.match(escape, /closeCountsPanel\(\);\s*\n\s*closeExpandNote\(\);/);
  // Word again: Counts toggles through the shared close; Expand's popup
  // toggle is unchanged. Opening either still closes the other.
  assert.match(EXPLORER, /if \(countsEl\.hidden\) setCountsOpen\(true\);\s*\n\s*else closeCountsPanel\(\);/);
  assert.match(EXPLORER, /expandNoteEl\.hidden = !open;/);
  assert.match(EXPLORER, /if \(open && expandNoteEl\) \{ expandNoteEl\.hidden = true;/);
  assert.match(EXPLORER, /setCountsOpen\(false, false\);\s*\n\s*if \(expandNoteTextEl\)/);
});

test('remembered choice: normal close persists, forced retry never traps', () => {
  const close = EXPLORER.slice(
    EXPLORER.indexOf('function closeCountsPanel() {'),
    EXPLORER.indexOf('function closeExpandNote() {'),
  );
  assert.match(close, /setCountsOpen\(false, !countsForcedOpen\);/,
    'x, outside, and Escape remember a normal close exactly like the toggle');
  assert.doesNotMatch(close, /governorFailed|governorPending/,
    'closing the retry note leaves the failure and pending fetch standing');
  assert.match(EXPLORER, /countsForcedOpen = Boolean\(open && !persist\);/);
  assert.match(EXPLORER, /canvasHost\.addEventListener\('click', \(\) => \{\s*\n\s*if \(state\.governor && state\.governorFailed\) void governorRetry\(\);/,
    'tap-the-constellation retry still works with the note closed');
  assert.match(EXPLORER, /rbft:graph-counts-open/);
});
