import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { HINGES, HINGE_COLORS, deltaOf } from '../scripts/hinge-data.mjs';

// Design border cleanup (Aaron approved Dec 11, 2026): spacing + background
// shifts group the Hinge, a neutral spine carries the structure, and borders
// mean only state/focus/inputs. Gold/blue meanings stay locked.
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const published = HINGES.filter((h) => h.published);
const files = ['hinge/index.html', ...published.map((h) => `hinge/${h.slug}.html`)];
const generator = read('scripts/build-hinge.mjs');
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

test('locked colors: gold #ffb454 original, blue #27b8ff changed, everywhere', () => {
  assert.equal(HINGE_COLORS.original, '#ffb454');
  assert.equal(HINGE_COLORS.changed, '#27b8ff');
  for (const f of files) {
    const html = read(f);
    assert.match(html, /--hinge-original:#ffb454/, f);
    assert.match(html, /--hinge-changed:#27b8ff/, f);
    assert.match(html, /\.legend \.o\{color:var\(--hinge-original\)\}/, f);
    assert.match(html, /\.legend \.c\{color:var\(--hinge-changed\)\}/, f);
    // Era row label colors, never swapped.
    assert.match(html, /\.fault-card\.left \.when\{color:var\(--hinge-original\)\}/, f);
    assert.match(html, /\.fault-card\.right \.when\{color:var\(--hinge-changed\)\}/, f);
    assert.match(html, /\.dial-dot\.o\{background:var\(--hinge-original\)\}/, f);
    assert.match(html, /\.dial-dot\.c\{background:var\(--hinge-changed\)\}/, f);
  }
});

test('fault-line spine is neutral, not gold, blue, or a gold-blue gradient', () => {
  for (const src of [generator, ...files.map(read)]) {
    assert.match(src, /--spine:rgba\(237,247,255,\.22\)/);
    assert.match(src, /\.fault-svg polyline\{[^}]*stroke:var\(--spine\)/);
    assert.doesNotMatch(src, /\.fault-svg polyline\{[^}]*(hinge-original|hinge-changed|gradient)/);
    assert.doesNotMatch(src, /\.hinge-core \.line\{[^}]*gradient/);
  }
});

test('cards and badges are borderless background shifts; 24px groups, 7% lines', () => {
  for (const f of files) {
    const html = read(f);
    assert.match(html, /--line:rgba\(255,255,255,\.07\)/, f);
    assert.match(html, /\.fault-row\{[^}]*margin-bottom:24px/, f);
    for (const sel of ['.fault-card', '.payoff', '.links', '.suggest', '.hinge-card', '.era']) {
      const rule = html.match(new RegExp(`\\${sel}\\{[^}]*\\}`))?.[0] ?? '';
      assert.match(rule, /border:0/, `${f} ${sel}: ${rule}`);
      assert.match(rule, /background:var\(--(panel|panel-solid)\)/, `${f} ${sel}`);
    }
    // No box/edge border markers left on cards, legend, or pills.
    assert.doesNotMatch(html, /border-(left|right|top):4px/, f);
    assert.doesNotMatch(html, /\.fault-card[^{]*\{[^}]*border:1px/, f);
    assert.doesNotMatch(html, /\.legend span\{[^}]*border:1px/, f);
    assert.doesNotMatch(html, /\.(home-link|suggest-pill|back-link)\{[^}]*border:1px/, f);
    // Δ badge: neutral background shift, no border, not gold (gold = original).
    for (const sel of ['\\.fault-node\\.delta', '\\.tl-delta']) {
      const rule = html.match(new RegExp(`${sel}\\{[^}]*\\}`))?.[0] ?? '';
      assert.match(rule, /background:var\(--shift-strong\)/, `${f} ${sel}`);
      assert.match(rule, /border:0/, `${f} ${sel}`);
      assert.doesNotMatch(rule, /hinge-original|hinge-changed/, `${f} ${sel}`);
    }
    // Leftover lines are the 7% token; inputs/focus keep real borders.
    assert.match(html, /footer\{[^}]*border-top:1px solid var\(--line\)/, f);
    assert.match(html, /\.field input,\.field textarea\{[^}]*border:1px solid var\(--input-border\)/, f);
    assert.match(html, /--input-border:rgba\(225,244,255,\.55\)/, f);
    assert.match(html, /:focus-visible\{outline:2px solid var\(--focus\)/, f);
    // Quiet 12px uppercase labels; grids cannot blow out.
    assert.match(html, /\.fault-card \.when\{font-size:12px;letter-spacing:\.08em;[^}]*text-transform:uppercase/, f);
    assert.match(html, /grid-template-columns:minmax\(0,1fr\) 84px minmax\(0,1fr\)/, f);
    assert.match(html, /grid-template-columns:52px minmax\(0,1fr\)/, f);
  }
});

test('generator emits the meta pixel and every generated page carries it once', () => {
  assert.match(generator, /<script src="\/scripts\/meta-pixel\.js"><\/script>/);
  for (const f of files) {
    assert.equal(read(f).match(/\/scripts\/meta-pixel\.js/g)?.length, 1, f);
  }
});

test('full copy kept: every tagline, full Pantera glam text, order and deltas', () => {
  const index = read('hinge/index.html');
  const newestFirst = [...published].reverse();
  let at = -1;
  for (const h of newestFirst) {
    assert.ok(index.includes(esc(h.headline)), `tagline ${h.slug}`);
    assert.ok(index.includes(`${esc(h.original.label)} → ${esc(h.changed.label)}`), h.slug);
    assert.ok(index.includes(`Δ${deltaOf(h)}`), h.slug);
    const pos = index.indexOf(`/hinge/${h.slug}.html`);
    assert.ok(pos > at, `newest-first order at ${h.slug}`);
    at = pos;
    assert.ok(read(`hinge/${h.slug}.html`).includes(esc(h.headline)), h.slug);
  }
  assert.deepEqual(newestFirst.map((h) => deltaOf(h)), [50, 60, 60, 66, 44, 45, 75]);
  const pantera = read('hinge/pantera.html');
  assert.ok(pantera.includes('The glam era — Metal Magic / Projects in the Jungle / I Am the Night'));
  assert.ok(index.includes('The glam era — Metal Magic / Projects in the Jungle / I Am the Night'));
  assert.ok(pantera.includes('Texas glam, chasing the hair-metal trend. Three albums, little success.'));
  // Suggest pill/dialog/form and the generic graph button survive.
  assert.match(index, /id="suggest-open"/);
  assert.match(index, /<dialog id="suggest-dialog"/);
  assert.match(index, /<a class="home-link" href="\/graph\/">Open the graph<\/a>/);
});

test('no text under 12px in the hinge CSS', () => {
  for (const src of [generator, ...files.map(read)]) {
    for (const m of src.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
      assert.ok(Number(m[1]) >= 12, `font-size ${m[1]}px`);
    }
  }
});
