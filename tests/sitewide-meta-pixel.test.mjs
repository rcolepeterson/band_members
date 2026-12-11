// Sitewide Meta Pixel (Aaron, 2026-12-10: "We might as well have all
// the datas when ever we want"). One shared loader, one dataset, every
// public page exactly once; framed and token-bearing loads never fire.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const count = (src, re) => (src.match(re) || []).length;
const PUBLIC = ['index.html', 'privacy.html', 'terms.html', 'graph/index.html',
  'genre-graph/index.html', 'daily/index.html', 'cards/index.html',
  'fantasy/index.html', 'rawkle/index.html', 'rawkle/pearl-jam/index.html',
  'rawkle/alice-in-chains/index.html', 'remind/index.html', 'hinge/index.html',
  'hinge/alice-in-chains.html', 'hinge/devin-townsend.html',
  'hinge/fleetwood-mac.html', 'hinge/metallica.html', 'hinge/pantera.html',
  'hinge/radiohead.html', 'hinge/robert-trujillo.html'];

test('every public page loads the shared loader once, in the head', () => {
  for (const p of PUBLIC) {
    const src = read(p);
    assert.equal(count(src, /<script src="\/scripts\/meta-pixel\.js"><\/script>/g), 1, p);
    assert.ok(src.indexOf('meta-pixel.js') < src.indexOf('</head>'), p);
    assert.ok(!src.includes('connect.facebook.net'), `${p}: no inline base code`);
    assert.ok(!src.includes("fbq('init'"), `${p}: loader owns init`);
  }
});
test('admin and the unlinked legacy copy carry no pixel', () => {
  for (const p of ['admin/audit.html', 'root-index-match-v1.html']) {
    assert.ok(!read(p).includes('meta-pixel.js'), p);
  }
});
test('loader: one dataset, id-only, one PageView, iframe and token guards', () => {
  const src = read('scripts/meta-pixel.js');
  assert.equal(count(src, /connect\.facebook\.net\/en_US\/fbevents\.js/g), 1);
  assert.equal(count(src, /fbq\('init', '4276429849244332'\)/g), 1);
  assert.equal(count(src, /fbq\('init'/g), 1);
  assert.equal(count(src, /fbq\('track', 'PageView'\)/g), 1);
  assert.ok(!/fbq\('init', '4276429849244332',/.test(src), 'no advanced matching');
  assert.ok(src.includes('if (window.top !== window.self) return;'));
  assert.ok(src.includes('(invite|match|token|code|confirm|email)='));
  assert.ok(src.indexOf('window.top !== window.self') < src.indexOf("fbq('init'"));
});
test('event map is only the verified actions, params allowlisted', () => {
  const src = read('scripts/meta-pixel.js');
  assert.ok(src.includes("account_signup: ['track', 'CompleteRegistration']"));
  assert.ok(src.includes("reminder_signup: ['track', 'Lead']"));
  assert.ok(src.includes("game_completed: ['trackCustom', 'GameCompleted']"));
  assert.ok(src.includes("params.status === 'already_on'"));
  for (const bad of ["'email'", "'answer'", "'query'", "'search'", "'user_id'", "'external_id'", "'name'"]) {
    assert.ok(!src.includes(bad), `allowlist must not carry ${bad}`);
  }
});
test('mirrors ride the GA helpers so once-guards cover Meta', () => {
  assert.ok(read('scripts/six-degrees-game.mjs').includes("window.metaPixelMirror(name, { game: 'daily', ...(params || {}) })"));
  assert.ok(read('cards/index.html').includes('window.metaPixelMirror(name, params)'));
  assert.ok(read('rawkle/index.html').includes('window.metaPixelMirror(name, params)'));
  const graph = read('graph/index.html');
  assert.ok(graph.includes("window.metaPixelMirror('account_signup'"));
  assert.ok(graph.includes("window.metaPixelMirror('reminder_signup'"));
  assert.ok(read('remind/index.html').includes("track('guest', data.status)"));
  assert.ok(read('scripts/build-hinge.mjs').includes('/scripts/meta-pixel.js'), 'regenerated Hinge keeps it');
});
test('privacy describes sitewide pixel, events, and token skip', () => {
  const src = read('privacy.html');
  assert.ok(src.includes('public pages load the Meta Pixel'));
  assert.ok(src.includes('finishing a game'));
  assert.ok(src.includes('private challenge links skip the pixel'));
  assert.ok(src.includes('Meta (the Pixel, on the public pages)'));
});
