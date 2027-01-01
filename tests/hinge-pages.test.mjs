import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { HINGES, HINGE_COLORS } from '../scripts/hinge-data.mjs';
import { HINGE_ORIGINALS } from '../netlify/functions/hinge_vote.mjs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
const published = HINGES.filter((h) => h.published);

test('hinge colors are locked: gold is always original, blue is always changed', () => {
  assert.equal(HINGE_COLORS.original, '#ffb454');
  assert.equal(HINGE_COLORS.changed, '#27b8ff');
  for (const h of published) {
    const html = read(`hinge/${h.slug}.html`);
    assert.match(html, /--hinge-original:#ffb454/);
    assert.match(html, /--hinge-changed:#27b8ff/);
    // No duplicate legend (Aaron, 2026-12-12): the first card of each
    // column already says Original / Changed, in the locked colors.
    assert.doesNotMatch(html, /<div class="legend">/);
    assert.match(html, /<div class="when">Original · /);
    assert.match(html, /<div class="when">Changed · /);
    // No per-album color overrides: era cards use the two locked classes only.
    assert.match(html, /class="fault-card left"/);
    assert.match(html, /class="fault-card right"/);
    assert.match(html, /class="fault-svg"/);
    assert.match(html, /class="fault-node delta"/);
    // Fault dots gold like the graph, same grid row as their boxes (Aaron, 2026-12-12).
    assert.match(html, /\.fault-node\{[^}]*background:var\(--hinge-original\)/);
    assert.match(html, /@media\(min-width:761px\)\{\.fault-row>\*\{grid-row:1\}\}/);
  }
});

test('launch set is exactly seven published hinges with complete data', () => {
  assert.equal(published.length, 7);
  const slugs = new Set(published.map((h) => h.slug));
  assert.equal(slugs.size, 7);
  for (const h of published) {
    assert.ok(h.original.label && h.original.date, `${h.slug} original`);
    assert.ok(h.changed.label && h.changed.date, `${h.slug} changed`);
    assert.ok(h.dials.length >= 3, `${h.slug} dials`);
    for (const d of h.dials) {
      assert.ok(d.original >= 0 && d.original <= 100);
      assert.ok(d.changed >= 0 && d.changed <= 100);
    }
    assert.ok(h.beats.length >= 4, `${h.slug} beats`);
    assert.ok(h.beats.some((b) => b.turning), `${h.slug} has a turning point`);
    assert.ok(h.graphLinks.length >= 3, `${h.slug} graph links`);
    assert.ok(h.sources.length >= 1, `${h.slug} sources`);
    assert.ok(h.delta >= 0 && h.delta <= 100);
  }
});

test('every published hinge page exists and links into the graph', () => {
  for (const h of published) {
    assert.ok(existsSync(new URL(`../hinge/${h.slug}.html`, import.meta.url)), h.slug);
    const html = read(`hinge/${h.slug}.html`);
    assert.match(html, /\/graph\/\?anchor=/);
    assert.match(html, /What the graph alone says/);
    assert.match(html, /What the story adds/);
    assert.match(html, /never a transcript/);
  }
});

test('hinge index lists all published hinges and carries the suggestion form', () => {
  const html = read('hinge/index.html');
  for (const h of published) assert.match(html, new RegExp(`/hinge/${h.slug}\\.html`));
  assert.match(html, /name="hinge-suggestion"/);
  assert.match(html, /data-netlify="true"/);
  assert.match(html, /netlify-honeypot="bot-field"/);
  for (const field of ['hinge-name', 'hinge-original', 'hinge-changed', 'hinge-why', 'hinge-email']) {
    assert.match(html, new RegExp(`name="${field}"`));
  }
  assert.match(html, /missing from the graph/);
  assert.match(html, /One new band each week/);
  // Index has no Original/Changed column cards, so it keeps the legend — once.
  assert.equal((html.match(/<div class="legend">/g) || []).length, 1);
  assert.match(html, /ORIGINAL — the side everyone knew/);
  assert.match(html, /CHANGED — the other side/);
});

test('sitemap and splash hub link the hinge pages', () => {
  const sitemap = read('sitemap.xml');
  assert.match(sitemap, /<loc>https:\/\/sixdegreesofrock\.com\/hinge\/<\/loc>/);
  for (const h of published) {
    assert.match(sitemap, new RegExp(`<loc>https://sixdegreesofrock\\.com/hinge/${h.slug}\\.html</loc>`));
  }
  const root = read('index.html');
  assert.match(root, /href="\/hinge"/);
  assert.match(root, /The Hinge/);
});

test('hinge pages keep the 12px font floor', () => {
  const files = ['hinge/index.html', ...published.map((h) => `hinge/${h.slug}.html`)];
  for (const f of files) {
    const html = read(f);
    for (const m of html.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) {
      assert.ok(Number(m[1]) >= 12, `${f} has font-size ${m[1]}px`);
    }
  }
});

test('your delta vote: draggable blue dots, hidden community node, cast button', () => {
  for (const h of published) {
    const html = read(`hinge/${h.slug}.html`);
    // One draggable blue slider per dial, gold stays locked markup.
    assert.equal((html.match(/class="dial-dot c"[^>]*role="slider"/g) || []).length, h.dials.length, h.slug);
    assert.equal((html.match(/class="dial-dot o"/g) || []).length, h.dials.length, h.slug);
    // Editorial tick + white community node present but hidden pre-vote.
    assert.equal((html.match(/class="dial-tick"/g) || []).length, h.dials.length, h.slug);
    assert.equal((html.match(/class="dial-dot w" hidden/g) || []).length, h.dials.length, h.slug);
    // Results hidden until you vote: readout empty + hidden, note says so.
    assert.match(html, /id="community-readout" hidden/);
    assert.match(html, /The community Δ is hidden until you vote/);
    assert.match(html, /id="cast-delta"[^>]*>Cast my Δ</);
    assert.match(html, /id="your-delta"/);
    // Vote wiring: POSTs to the function, remembers via localStorage.
    assert.match(html, /\/api\/hinge-vote/);
    assert.match(html, new RegExp(`hinge-vote:'\\+slug|hinge-vote:${h.slug}`));
  }
  // Index stays a read-only list: no vote UI there.
  assert.doesNotMatch(read('hinge/index.html'), /cast-delta/);
});

test('your delta vote backend: function, migration, originals in sync', () => {
  assert.ok(existsSync(new URL('../netlify/functions/hinge_vote.mjs', import.meta.url)));
  const fn = read('netlify/functions/hinge_vote.mjs');
  assert.match(fn, /path: '\/api\/hinge-vote'/);
  assert.match(fn, /on conflict \(slug, voter_token\)/);
  const sql = read('sql/hinge-votes-v1.sql');
  assert.match(sql, /create table if not exists hinge_votes/);
  assert.match(sql, /unique \(slug, voter_token\)/);
  // The function's allowlist must mirror the published hinge data,
  // or votes for a new hinge would 400 (or worse, score against
  // stale originals).
  assert.deepEqual(
    Object.keys(HINGE_ORIGINALS).sort(),
    published.map((h) => h.slug).sort()
  );
  for (const h of published) {
    assert.deepEqual(HINGE_ORIGINALS[h.slug], h.dials.map((d) => d.original), h.slug);
  }
});
