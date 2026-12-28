// Solo-name person anchor (Aaron, 2026-12-27): ?person=Devin Townsend
// landed on his same-name solo BAND, never the person. Typed params now
// resolve by type; ?anchor= keeps historical band-first resolution so
// existing band share links do not regress.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveAnchor } from '../scripts/neighborhood-helpers.mjs';
import {
  normalizeViewParams,
  cacheKeyFor,
  resolveAnchorId,
  buildViewNodes,
} from '../netlify/functions/_graph_view.mjs';

const nodes = [
  { id: 'Devin Townsend', name: 'Devin Townsend', type: 'band' },
  { id: 'Devin Townsend (musician)', name: 'Devin Townsend', type: 'person' },
  { id: 'Strapping Young Lad', name: 'Strapping Young Lad', type: 'band' },
  { id: 'Jeremy Enigk', name: 'Jeremy Enigk', type: 'band' },
  { id: 'Jeremy Enigk (musician)', name: 'Jeremy Enigk', type: 'person' },
  { id: 'Sunny Day Real Estate', name: 'Sunny Day Real Estate', type: 'band' },
  { id: 'Aaron McRae', name: 'Aaron McRae', type: 'person' },
];
const links = [
  { source: 'Devin Townsend', target: 'Devin Townsend (musician)' },
  { source: 'Strapping Young Lad', target: 'Devin Townsend (musician)' },
  { source: 'Jeremy Enigk', target: 'Jeremy Enigk (musician)' },
  { source: 'Sunny Day Real Estate', target: 'Jeremy Enigk (musician)' },
];
const resolve = search => resolveAnchor({ search, nodes, links }).anchorId;

test('person/member params force the person over a same-name band', () => {
  assert.equal(resolve('?person=Devin%20Townsend'), 'Devin Townsend (musician)');
  assert.equal(resolve('?member=Devin%20Townsend'), 'Devin Townsend (musician)');
  assert.equal(resolve('?person=Jeremy%20Enigk'), 'Jeremy Enigk (musician)');
});

test('band param forces the band; anchor/node keep band-first history', () => {
  assert.equal(resolve('?band=Devin%20Townsend'), 'Devin Townsend');
  assert.equal(resolve('?anchor=Devin%20Townsend'), 'Devin Townsend');
  assert.equal(resolve('?node=Devin%20Townsend'), 'Devin Townsend');
  assert.equal(resolve('?anchor=Strapping%20Young%20Lad'), 'Strapping Young Lad');
  assert.equal(resolve('?anchor=Aaron%20McRae'), 'Aaron McRae');
  assert.equal(resolve('?person=Aaron%20McRae'), 'Aaron McRae');
});

test('server kind resolution mirrors the client', () => {
  assert.equal(resolveAnchorId(nodes, 'Devin Townsend', null, 'person'),
    'Devin Townsend (musician)');
  assert.equal(resolveAnchorId(nodes, 'Devin Townsend', null, 'band'),
    'Devin Townsend');
  assert.equal(resolveAnchorId(nodes, 'Devin Townsend', null, null),
    'Devin Townsend');
  const p = normalizeViewParams({ anchor: 'Devin Townsend', kind: 'member' });
  assert.equal(p.kind, 'person');
  assert.notEqual(
    cacheKeyFor('v1', { anchor: 'Devin Townsend', kind: 'person' }),
    cacheKeyFor('v1', { anchor: 'Devin Townsend' }));
});

test('buildViewNodes person kind centers the person', () => {
  const payload = {
    bands: [
      { id: 'b1', name: 'Devin Townsend' },
      { id: 'b2', name: 'Strapping Young Lad' },
    ],
    members: [{ id: 'm1', name: 'Devin Townsend' }],
    memberships: [
      { band_id: 'b1', member_id: 'm1', weight: 1 },
      { band_id: 'b2', member_id: 'm1', weight: 1 },
    ],
    band_links: [],
  };
  const view = buildViewNodes(payload,
    { anchor: 'Devin Townsend', kind: 'person', hops: 2, maxNodes: 24 });
  assert.equal(view.anchorId, 'Devin Townsend (musician)');
  const bandView = buildViewNodes(payload,
    { anchor: 'Devin Townsend', hops: 2, maxNodes: 24 });
  assert.equal(bandView.anchorId, 'Devin Townsend');
});

test('normalization and share emit ?person= for person landings', () => {
  const sigma = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');
  assert.match(sigma, /searchParams\.set\('person'/);
  const index = readFileSync(new URL('../graph/index.html', import.meta.url), 'utf8');
  assert.match(index, /kept\.set\('person'/);
  assert.match(index, /anchorKind = 'person'/);
  assert.match(index, /&kind=\$\{anchorKind\}/);
});

test('OG person card cache is shortened, strip uses person param', () => {
  const og = readFileSync(new URL('../netlify/functions/og_image.mjs', import.meta.url), 'utf8');
  assert.match(og, /max-age=600, s-maxage=3600, stale-while-revalidate=86400/);
  assert.match(og, /stripParam/);
});
