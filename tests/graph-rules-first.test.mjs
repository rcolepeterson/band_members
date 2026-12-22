// Rules first (Aaron, 2026-12-19): the existing How-to-explore card and
// the existing twinkling stars show right away on graph boot, while the
// graph data / constellation load behind them, so the page feels loaded
// immediately. Timing/order only -- same card, same words, same styling,
// same stars. The rejected instant-shell preview's new graphics must not
// creep back in through this change.
//
// The early boot script is exercised for real in a vm with a fake DOM:
// Aaron retired card-on-open 2026-12-21: land on the graph, directions
// in the profile card. Boot script only wires dismiss/reopen and marks
// the card manual-only; it never shows it, seen or not.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX = readFileSync(join(__dirname, '..', 'graph/index.html'), 'utf8');
const TWINKLE = readFileSync(join(__dirname, '..', 'scripts/twinkle-thinking.mjs'), 'utf8');
const WANDER = readFileSync(join(__dirname, '..', 'scripts/wander.mjs'), 'utf8');

const idx = (needle) => {
  const at = INDEX.indexOf(needle);
  assert.ok(at >= 0, `expected to find: ${needle}`);
  return at;
};

test('card markup + boot script sit at first paint, before the page chrome', () => {
  const bootShell = idx('class="rbft-boot-shell"');
  const card = idx('id="graph-howto-popover"');
  const bootScript = idx('Rules first (Aaron, 2026-12-19)');
  const twinkleTag = idx('<script type="module" src="/scripts/twinkle-thinking.mjs"></script>');
  const header = idx('<header');
  const main = idx('id="main-content"');
  const sigmaTag = idx('<script type="module" src="/scripts/sigma-explorer.mjs"></script>');
  assert.ok(bootShell < card, 'card right after the boot shell');
  assert.ok(card < bootScript, 'synchronous script right after the card markup');
  assert.ok(bootScript < twinkleTag, 'stars module fetched next, while the page parses');
  assert.ok(twinkleTag < header && twinkleTag < main,
    'card + stars are initiated before the rest of the page is parsed');
  assert.ok(twinkleTag < sigmaTag, 'twinkle still ahead of the explorer that imports it');
  // Exactly one card, one early script, one twinkle tag.
  assert.equal(INDEX.split('id="graph-howto-popover"').length - 1, 1);
  assert.equal(INDEX.split('__sdrGraphHowToBootWired').length - 1, 2,
    'set by the boot script, read by initGraphHowTo');
  assert.equal(INDEX.split('/scripts/twinkle-thinking.mjs"></script>').length - 1, 1);
});

test('the card is the existing card: copy and styling untouched', () => {
  for (const line of [
    '<h2>How to explore</h2>',
    '<li>Search for another band or musician.</li>',
    '<li>Short press a node to light up its threads and open its card. Threads light up gold for bands, blue for members.</li>',
    '<li>Long-press a node to travel to its constellation.</li>',
    '<li>Tap empty space to release the glow and close the card.</li>',
    '<li class="wander-howto-item">Your wander is already recording. Every band you tap or travel to joins the saucer up top — the number is your count.</li>',
    "<label class=\"graph-howto-noshow\"><input type=\"checkbox\" id=\"graph-howto-dismiss\" /> Don't show this again</label>",
    '<button class="graph-howto-gotit" type="button" id="graph-howto-close">Got it</button>',
  ]) assert.ok(INDEX.includes(line), `copy unchanged: ${line}`);
  assert.match(INDEX, /\.graph-howto-backdrop\{position:fixed;inset:0;background:rgba\(2,5,9,\.74\);z-index:600\}/);
  assert.match(INDEX, /\.graph-howto-card\{position:fixed;left:50%;top:50%;transform:translate\(-50%,-50%\);z-index:601;/);
});

test('Wander copy is static in the first-paint card; sigma shows it, SVG hides it', () => {
  const cardStart = idx('id="graph-howto-popover"');
  const bootScript = idx('Rules first (Aaron, 2026-12-19)');
  const wanderGroup = idx('id="graph-howto-wander" hidden');
  const lines = [
    'Your wander is already recording. Every band you tap or travel to joins the saucer up top — the number is your count.',
    "When you're done exploring, tap the saucer. You'll get your bands in order, each with a listen link. No account needed.",
  ];
  assert.ok(cardStart < wanderGroup && wanderGroup < bootScript,
    'complete Wander group is in the initial card markup, before the boot script');
  for (const line of lines) {
    assert.ok(INDEX.includes(`<li class="wander-howto-item">${line}</li>`),
      `exact static Wander copy: ${line}`);
    assert.ok(WANDER.includes(line), 'static copy matches pinned WANDER_HOWTO_COPY');
  }
  assert.equal(INDEX.split('class="wander-howto-item"').length - 1, 2,
    'exactly two static Wander items, no duplicate second piece');
  // Renderer is decided before first paint: sigma boot reveals the
  // already-complete group; without that class (SVG) [hidden] wins.
  assert.match(INDEX, /\.graph-howto-wander\[hidden\]\{display:none\}/);
  assert.match(INDEX, /body\.rbft-sigma-boot \.graph-howto-wander\[hidden\]\{display:block\}/);
  // Activation dedupes static items and still unhides the group; the
  // append loop is fallback-only when no static item exists.
  assert.match(WANDER, /if \(!list\.querySelector\('\.wander-howto-item'\)\) \{[\s\S]*?list\.appendChild\(item\);[\s\S]*?\}\s*group\.hidden = false;/);
  assert.doesNotMatch(WANDER, /if \(!group \|\| !list \|\| list\.querySelector\('\.wander-howto-item'\)\) return;/,
    'old early-return could leave static group hidden');
});

function runBootScript({ seen }) {
  const start = INDEX.indexOf('// Rules first (Aaron, 2026-12-19)');
  const scriptStart = INDEX.lastIndexOf('<script>', start) + '<script>'.length;
  const scriptEnd = INDEX.indexOf('</script>', start);
  const code = INDEX.slice(scriptStart, scriptEnd);

  const listeners = { document: {}, popover: {}, close: {}, dismiss: {} };
  const popover = {
    hidden: true,
    dataset: {},
    addEventListener: (type, fn) => { listeners.popover[type] = fn; },
  };
  const closeBtn = { addEventListener: (type, fn) => { listeners.close[type] = fn; } };
  const dismissBox = {
    checked: false,
    addEventListener: (type, fn) => { listeners.dismiss[type] = fn; },
  };
  const store = new Map(seen ? [['sdr-graph-howto-seen', '1']] : []);
  const sandbox = {
    window: {},
    document: {
      getElementById: (id) => ({
        'graph-howto-popover': popover,
        'graph-howto-close': closeBtn,
        'graph-howto-dismiss': dismissBox,
      }[id] || null),
      addEventListener: (type, fn) => { listeners.document[type] = fn; },
    },
    localStorage: {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
      removeItem: (k) => store.delete(k),
    },
  };
  vm.runInNewContext(code, sandbox);
  return { popover, dismissBox, listeners, store, sandbox };
}

test('boot script: no card on open, land on the graph (Aaron, 2026-12-21)', () => {
  const { popover, sandbox } = runBootScript({ seen: false });
  assert.equal(popover.hidden, true, 'card stays hidden at first paint');
  assert.equal(popover.dataset.bootHowTo, 'manual-only');
  assert.equal(sandbox.window.__sdrGraphHowToBootWired, true);
});

test('boot script: Don\'t-show state changes nothing, card never auto-opens', () => {
  const { popover } = runBootScript({ seen: true });
  assert.equal(popover.hidden, true, 'card stays hidden');
  assert.equal(popover.dataset.bootHowTo, 'manual-only');
});

test('manual open dismisses safely and sticks', () => {
  const { popover, dismissBox, listeners, store } = runBootScript({ seen: false });
  assert.equal(popover.hidden, true, 'hidden until opened from profile/footer');
  popover.hidden = false; // manual open via How to explore
  dismissBox.checked = true;
  listeners.dismiss.change();
  assert.equal(store.get('sdr-graph-howto-seen'), '1');
  listeners.close.click();
  assert.equal(popover.hidden, true, 'Got it closes the manually opened card');
  // initGraphHowTo must never auto-open; reopen is manual only.
  assert.match(INDEX, /Never auto-open \(Aaron, 2026-12-21\)/);
  assert.doesNotMatch(INDEX, /if \(!localStorage\.getItem\(KEY\)\) open\(\);/);
  const again = runBootScript({ seen: false });
  again.popover.hidden = false;
  again.listeners.popover.click({ target: again.popover });
  assert.equal(again.popover.hidden, true);
  const esc = runBootScript({ seen: false });
  esc.popover.hidden = false;
  esc.listeners.document.keydown({ key: 'Escape' });
  assert.equal(esc.popover.hidden, true);
});

test('boot stars start right away; travel fetches keep the 300ms beat', () => {
  const boot = TWINKLE.slice(TWINKLE.indexOf('// Boot shell:'));
  assert.doesNotMatch(boot, /delayMs|setTimeout/,
    'no waiting beat on boot -- stars are the something-is-happening signal');
  assert.match(boot, /bootCanvas\.classList\.add\('is-twinkling'\);\s*\n\s*stars\.start\(\);/);
  assert.match(boot, /rbft-sigma-chrome/, 'stars still stop when live chrome takes over');
  assert.match(boot, /governor-retry/, 'stars still never twinkle over the retry banner');
  // The live-stage thinking controller is untouched.
  assert.match(TWINKLE, /delayMs: 300,/);
  assert.match(TWINKLE, /prefers-reduced-motion: reduce/,
    'reduced motion still gets static stars');
});
