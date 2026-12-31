// Capped-member Expand regression (capped-member-expand-v1).
// Expand goes deeper and Members goes wider: a direct neighbor outside the
// selected hub slice must not sneak back in at a later hop through a cycle.

import test from 'node:test';
import assert from 'node:assert/strict';
import { getNeighborhood } from '../scripts/neighborhood-helpers.mjs';
import { cacheKeyFor } from '../netlify/functions/_graph_view.mjs';

function nevermoreFixture() {
  const nodes = [
    { id: 'Nevermore', type: 'band' },
    { id: 'Van Williams', type: 'person', popularity_score: 100 },
    { id: 'Curran Murphy', type: 'person', popularity_score: 99 },
    { id: 'Pure Sweet Hell', type: 'band' },
    { id: 'Genuine Deeper', type: 'person', popularity_score: 10 },
    { id: 'Far Band', type: 'band' },
  ];
  const links = [
    { source: 'Nevermore', target: 'Van Williams', relation: 'member_of', weight: 2 },
    { source: 'Nevermore', target: 'Curran Murphy', relation: 'member_of', weight: 3 },
    { source: 'Pure Sweet Hell', target: 'Van Williams', relation: 'member_of', weight: 1 },
    { source: 'Pure Sweet Hell', target: 'Curran Murphy', relation: 'member_of', weight: 1 },
    { source: 'Pure Sweet Hell', target: 'Genuine Deeper', relation: 'member_of', weight: 2 },
    { source: 'Far Band', target: 'Genuine Deeper', relation: 'member_of', weight: 2 },
  ];
  for (let i = 1; i <= 9; i += 1) {
    const id = `Opening ${String(i).padStart(2, '0')}`;
    nodes.push({ id, type: 'person', popularity_score: 95 - i });
    links.push({ source: 'Nevermore', target: id, relation: 'member_of', weight: 2 });
  }
  for (let i = 1; i <= 4; i += 1) {
    const id = `Later ${i}`;
    nodes.push({ id, type: 'person', popularity_score: 70 - i });
    links.push({ source: 'Nevermore', target: id, relation: 'member_of', weight: 2 });
  }
  return { nodes, links };
}

const bandView = (overrides = {}) => getNeighborhood({
  ...nevermoreFixture(), anchorId: 'Nevermore', maxHops: 6, maxNodes: 100,
  maxSatellites: 7, hubSatellites: 10, hubGroup: 0, ...overrides,
});
const byId = view => new Map(view.nodes.map(node => [node.id, node]));

test('band group 1 expanded to max hops excludes every capped direct member', () => {
  const view = bandView();
  const nodes = byId(view);
  assert.deepEqual(view.hubGroupInfo, { total: 15, group: 0, groupCount: 2, cap: 10 });
  assert.equal(view.nodes.filter(node => node.hop === 1).length, 10);
  for (const id of ['Later 1', 'Later 2', 'Later 3', 'Later 4', 'Curran Murphy']) {
    assert.equal(nodes.has(id), false, id);
    assert.equal(view.frontier.includes(id), true, `${id} remains frontier`);
  }
  assert.equal(view.links.some(link => link.source === 'Curran Murphy' || link.target === 'Curran Murphy'), false);
  // Genuinely deeper nodes on the same alternate path still arrive normally.
  assert.equal(nodes.get('Pure Sweet Hell').hop, 2);
  assert.equal(nodes.get('Genuine Deeper').hop, 3);
  assert.equal(nodes.get('Genuine Deeper').admittingFrom, 'Pure Sweet Hell');
  assert.equal(nodes.get('Far Band').hop, 4);
});

test('hidden direct neighbors do not consume a deeper satellite slot', () => {
  const view = bandView({ maxSatellites: 1 });
  assert.equal(byId(view).has('Curran Murphy'), false);
  assert.equal(byId(view).get('Genuine Deeper')?.hop, 3);
});

test('band group 2 keeps Curran direct and bars group 1 members deeper', () => {
  const view = bandView({ hubGroup: 1 });
  const nodes = byId(view);
  assert.deepEqual(view.hubGroupInfo, { total: 15, group: 1, groupCount: 2, cap: 10 });
  assert.equal(nodes.get('Curran Murphy').hop, 1);
  assert.equal(nodes.get('Curran Murphy').admittingFrom, 'Nevermore');
  assert.equal(nodes.get('Curran Murphy').admittingWeight, 3);
  // Pure Sweet Hell is genuinely hop 2 via Curran, but Van is a hidden
  // direct Nevermore member in this slice and cannot return at hop 3.
  assert.equal(nodes.get('Pure Sweet Hell').hop, 2);
  assert.equal(nodes.has('Van Williams'), false);
});

test('person anchors get the same capped-direct protection', () => {
  const nodes = [{ id: 'Anchor Person', type: 'person' }, { id: 'Bridge Person', type: 'person' }];
  const links = [];
  for (let i = 1; i <= 12; i += 1) {
    const id = `Band ${String(i).padStart(2, '0')}`;
    // Band prominence (fan-prominence-v1) orders a person's band fan:
    // linkCount descending keeps Band 01 first and Band 12 capped out.
    nodes.push({ id, type: 'band', linkCount: 12 - i });
    links.push({ source: id, target: 'Anchor Person', relation: 'member_of', weight: 2 });
  }
  links.push(
    { source: 'Band 01', target: 'Bridge Person', relation: 'member_of', weight: 2 },
    { source: 'Band 12', target: 'Bridge Person', relation: 'member_of', weight: 2 },
  );
  const base = { nodes, links, anchorId: 'Anchor Person', maxHops: 6, maxNodes: 100, maxSatellites: 7, hubSatellites: 10 };
  const first = getNeighborhood({ ...base, hubGroup: 0 });
  assert.equal(byId(first).get('Bridge Person').hop, 2);
  assert.equal(byId(first).has('Band 12'), false);
  const second = getNeighborhood({ ...base, hubGroup: 1 });
  assert.equal(byId(second).get('Band 12').hop, 1);
  assert.equal(byId(second).get('Band 12').admittingFrom, 'Anchor Person');
  assert.equal(byId(second).has('Band 01'), false);
});

test('uncapped and island views are unchanged', () => {
  const uncapped = getNeighborhood({
    ...nevermoreFixture(), anchorId: 'Nevermore', maxHops: 6, maxNodes: 100,
  });
  assert.equal(byId(uncapped).get('Curran Murphy').hop, 1);
  assert.equal(uncapped.hubGroupInfo.groupCount, 1);

  const island = getNeighborhood({
    nodes: [{ id: 'Alone', type: 'band' }], links: [], anchorId: 'Alone',
    maxHops: 6, maxSatellites: 7, hubSatellites: 10,
  });
  assert.deepEqual(island.nodes.map(node => node.id), ['Alone']);
  assert.deepEqual(island.frontier, []);
  assert.deepEqual(island.hubGroupInfo, { total: 0, group: 0, groupCount: 1, cap: 10 });
});

test('node budget truncation never substitutes a capped direct member', () => {
  const view = bandView({ maxNodes: 12 });
  assert.equal(view.nodes.length, 12);
  assert.equal(view.truncated, true);
  assert.equal(byId(view).has('Curran Murphy'), false);
});

test('cache namespace retires pre-fix expanded views', () => {
  assert.match(
    cacheKeyFor('data-version', { anchor: 'Nevermore', hops: 3 }),
    /^graph-view-people1-comet1-untangle1-fast1-fanrank2-v[0-9a-z]+-[0-9a-z]+$/,
  );
});
