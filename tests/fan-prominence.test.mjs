// Fan prominence (fan-prominence-v1) — Aaron 2026-12-27 field report:
// Vivian Campbell's constellation showed Clock/Trinity/Riverdogs but not
// Dio or Def Leppard. Cause: capped fans ranked founder-first (weight 1)
// for BOTH directions, so his weight-1 obscure bands filled the 7-cap and
// his weight-2 biggest chairs were cut. Band fans now rank by prominence
// (roster degree + 3 per official link); member fans keep founders-first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getNeighborhood } from '../scripts/neighborhood-helpers.mjs';
import { buildViewNodes, cacheKeyFor } from '../netlify/functions/_graph_view.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));

// Vivian Campbell's real chairs, 2026-12-27 live data:
// [band, weight, roster, official links]
const VIVIAN_BANDS = [
  ['Thin Lizzy', 2, 15, 7],
  ['The Dudes of Wrath', 2, 8, 0],
  ['Whitesnake', 2, 33, 6],
  ['Dio', 2, 23, 7],
  ['Def Leppard', 2, 7, 8],
  ['The Hippies From Hell', 2, 8, 1],
  ['Shadow King', 2, 4, 3],
  ['Riverdogs', 1, 4, 4],
  ['Sweet Savage', 1, 4, 3],
  ['Last in Line', 1, 5, 4],
  ['Trinity', 1, 5, 1],
  ['Clock', 1, 6, 0],
  ["Hear 'n Aid", 1, 40, 1],
  ['Vivian Campbell', 1, 8, 0],
];

function vivianFixture() {
  const nodes = [{ id: 'Vivian Campbell (musician)', type: 'person', popularity_score: 22.9 }];
  const links = [];
  for (const [band, weight, roster, linkCount] of VIVIAN_BANDS) {
    nodes.push({ id: band, type: 'band', linkCount });
    links.push({ source: band, target: 'Vivian Campbell (musician)', relation: 'member_of', weight });
    for (let i = 1; i < roster; i += 1) {
      const filler = `${band} member ${i}`;
      nodes.push({ id: filler, type: 'person', popularity_score: 0 });
      links.push({ source: band, target: filler, relation: 'member_of', weight: 2 });
    }
  }
  return { nodes, links };
}

test('fan prominence: Dio and Def Leppard make Vivian\'s capped band fan from Sweet Savage', () => {
  const view = getNeighborhood({
    ...vivianFixture(),
    anchorId: 'Sweet Savage',
    maxHops: 2,
    maxNodes: 100,
    maxSatellites: 7,
    hubSatellites: 10,
  });
  const hop2Bands = view.nodes.filter(n => n.hop === 2 && n.type === 'band').map(n => n.id);
  assert.equal(hop2Bands.length, 7);
  assert.ok(hop2Bands.includes('Dio'), `Dio missing from ${hop2Bands}`);
  assert.ok(hop2Bands.includes('Def Leppard'), `Def Leppard missing from ${hop2Bands}`);
  assert.ok(hop2Bands.includes('Whitesnake'));
  assert.ok(hop2Bands.includes('Thin Lizzy'));
  // The obscure founder bands that used to fill the cap are the ones cut.
  assert.ok(!hop2Bands.includes('Clock'));
  assert.ok(!hop2Bands.includes('Trinity'));
});

test('fan prominence: person hub group 0 leads with the famous bands', () => {
  const view = getNeighborhood({
    ...vivianFixture(),
    anchorId: 'Vivian Campbell (musician)',
    maxHops: 1,
    maxNodes: 100,
    maxSatellites: 7,
    hubSatellites: 10,
    hubGroup: 0,
  });
  const hop1 = view.nodes.filter(n => n.hop === 1).map(n => n.id);
  assert.equal(hop1.length, 10);
  for (const band of ['Dio', 'Def Leppard', 'Whitesnake', 'Thin Lizzy']) {
    assert.ok(hop1.includes(band), `${band} missing from hub group ${hop1}`);
  }
  assert.equal(view.hubGroupInfo.total, 14);
});

test('fan prominence: small-roster giant beats big-roster obscurity via links', () => {
  // Def Leppard shape (7 roster, 8 links = 31) vs Dudes of Wrath shape
  // (8 roster, 0 links = 8): degree alone would rank the obscure band
  // first and cut Def Leppard at a tight cap.
  const nodes = [
    { id: 'Player', type: 'person' },
    { id: 'Small Giant', type: 'band', linkCount: 8 },
    { id: 'Big Obscure', type: 'band', linkCount: 0 },
  ];
  const links = [
    { source: 'Small Giant', target: 'Player', relation: 'member_of', weight: 2 },
    { source: 'Big Obscure', target: 'Player', relation: 'member_of', weight: 1 },
  ];
  for (let i = 1; i < 7; i += 1) {
    nodes.push({ id: `SG ${i}`, type: 'person' });
    links.push({ source: 'Small Giant', target: `SG ${i}`, relation: 'member_of', weight: 2 });
  }
  for (let i = 1; i < 8; i += 1) {
    nodes.push({ id: `BO ${i}`, type: 'person' });
    links.push({ source: 'Big Obscure', target: `BO ${i}`, relation: 'member_of', weight: 2 });
  }
  const view = getNeighborhood({
    nodes, links, anchorId: 'Player', maxHops: 1, maxNodes: 100,
    maxSatellites: 7, hubSatellites: 1, hubGroup: 0,
  });
  assert.deepEqual(view.nodes.filter(n => n.hop === 1).map(n => n.id), ['Small Giant']);
});

test('fan prominence: server attaches linkCount and selects famous bands', () => {
  const bands = VIVIAN_BANDS.map(([name], i) => ({ id: `b${i}`, name, created_at: '2020-01-01' }));
  const members = [{ id: 'm-viv', name: 'Vivian Campbell', popularity_score: 22.9 }];
  const memberships = [];
  const band_links = [];
  VIVIAN_BANDS.forEach(([name, weight, roster, linkCount], i) => {
    memberships.push({ band_id: `b${i}`, member_id: 'm-viv', weight, relation: 'member_of' });
    for (let j = 1; j < roster; j += 1) {
      members.push({ id: `m${i}-${j}`, name: `${name} member ${j}`, popularity_score: 0 });
      memberships.push({ band_id: `b${i}`, member_id: `m${i}-${j}`, weight: 2, relation: 'member_of' });
    }
    for (let j = 0; j < linkCount; j += 1) {
      band_links.push({ band_id: `b${i}`, platform: 'website', url: 'https://example.com' });
    }
  });
  const view = buildViewNodes(
    { bands, members, memberships, band_links },
    { anchor: 'Sweet Savage', hops: 2, maxNodes: 100, satelliteCap: 7 },
  );
  const ids = view.nodes.map(n => n.id);
  assert.ok(ids.includes('Dio'), `Dio missing from server view ${ids}`);
  assert.ok(ids.includes('Def Leppard'), `Def Leppard missing from server view ${ids}`);
  const dio = view.nodes.find(n => n.id === 'Dio');
  assert.equal(dio.linkCount, 7);
  // Count only: no link URLs ride along in the view.
  assert.ok(!JSON.stringify(view.nodes).includes('example.com'));
});

test('fan prominence: cache namespace retires pre-fix views', () => {
  assert.match(
    cacheKeyFor('v1', { anchor: 'Sweet Savage' }),
    /^graph-view-people1-comet1-untangle1-fast1-fanrank2-v[0-9a-z]+-[0-9a-z]+$/,
  );
});

test('fan prominence: client master carries linkCount like the server', () => {
  const page = readFileSync(join(__dirname, '../graph/index.html'), 'utf8');
  assert.match(page, /bandLinkCount: linkCountByNodeId\.get\(/);
  assert.match(page, /linkCount: Number\(row\.bandLinkCount\) \|\| 0/);
});

// Fan rank v2 (Aaron 2026-12-31): Clapton's founding Cream (weight 1,
// prominence 27) ranked 19th under weight-3 guest chairs on huge-roster
// nodes. Formal chairs earn a gated bonus: +25 weight 1, +15 weight 2,
// prominence >= 10 only, never short-term.
const CLAPTON_BANDS = [
  // [band, weight, roster, official links] -- live 2026-12-31 shapes
  ['Santana', 3, 77, 6],
  ['Guitar Heroes', 3, 65, 2],
  ['Paul McCartney', 3, 22, 8],
  ['Roger Waters', 3, 19, 7],
  ['The Who', 3, 17, 7],
  ['The Rolling Stones', 3, 12, 8],
  ['The Beatles', 3, 10, 8],
  ['Eric Clapton', 1, 7, 8],
  ['Phil Collins', 3, 7, 8],
  ['John Mayall & the Bluesbreakers', 2, 22, 2],
  ['Cream', 1, 3, 8],
  ['Derek and the Dominos', 1, 6, 3],
  ['Blind Faith', 1, 4, 3],
  ['The Yardbirds', 2, 14, 1],
  ['The Roosters', 1, 5, 0],
];

function claptonFixture() {
  const nodes = [{ id: 'Eric Clapton (musician)', type: 'person' }];
  const links = [];
  for (const [band, weight, roster, linkCount] of CLAPTON_BANDS) {
    nodes.push({ id: band, type: 'band', linkCount });
    links.push({ source: band, target: 'Eric Clapton (musician)', relation: 'member_of', weight });
    for (let i = 1; i < roster; i += 1) {
      const filler = `${band} member ${i}`;
      nodes.push({ id: filler, type: 'person' });
      links.push({ source: band, target: filler, relation: 'member_of', weight: 2 });
    }
  }
  return { nodes, links };
}

test('fan rank v2: Cream and Dominos make Clapton hub, thin founding band stays cut', () => {
  const view = getNeighborhood({
    ...claptonFixture(),
    anchorId: 'Eric Clapton (musician)',
    maxHops: 1, maxNodes: 100, maxSatellites: 7, hubSatellites: 10, hubGroup: 0,
  });
  const hop1 = view.nodes.filter(n => n.hop === 1).map(n => n.id);
  assert.equal(hop1.length, 10);
  assert.ok(hop1.includes('Cream'), `Cream missing from ${hop1}`);
  assert.ok(hop1.includes('Derek and the Dominos'), `Dominos missing from ${hop1}`);
  assert.ok(hop1.includes('John Mayall & the Bluesbreakers'));
  // Gate: prominence 5 founding band earns no bonus and stays cut,
  // the Vivian Clock/Trinity protection.
  assert.ok(!hop1.includes('The Roosters'));
});
