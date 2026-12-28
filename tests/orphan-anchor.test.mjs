// Orphan anchors (orphan-anchor-v1, 2026-12-12).
//
// The live bug: Aaron searched Lou Reed, search suggested the zero-member
// solo band row first, and /api/graph-view 404'd it as an unknown anchor --
// buildMasterFromPayload only created nodes inside the memberships loop, so
// a band (or person) with no memberships did not exist in the view master
// at all. Counts then showed the retry error over the prior constellation,
// still carrying that prior view's other-groups sentence.
//
// Orphans are first-class (Aaron's standing rule): every band/person row is
// a node, a singleton view is one node with no links and no frontier, and
// the groups tour's orphan uuid anchors resolve instead of 404'ing.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  cacheKeyFor,
  buildMasterFromPayload,
  buildViewFromPayload,
} from '../netlify/functions/_graph_view.mjs';
import { groupsFromApiBandsPayload } from '../netlify/functions/graph-groups.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const EXPLORER = readFileSync(join(ROOT, 'scripts', 'sigma-explorer.mjs'), 'utf8');

// Same extraction as graph-governor-client.test.mjs: the explorer imports
// sigma/graphology, so only its self-contained governor section runs here.
function loadGovernorSection() {
  const start = EXPLORER.indexOf('// GOVERNOR-SECTION-START');
  const end = EXPLORER.indexOf('// GOVERNOR-SECTION-END');
  assert.ok(start >= 0 && end > start, 'governor section markers must exist');
  const section = EXPLORER.slice(start, end).replace(/^export /gm, '');
  return new Function(`${section}; return { isIslandView, governorOtherGroups };`)();
}
const G = loadGovernorSection();

const B = (id, name, city, state = '', country = 'USA', created_at = '2020-01-01') =>
  ({ id, name, city, state, country, genre: 'Rock', years_active: '', label: '', albums: '', bio: 'SECRET-BAND-BIO', csv_origin: '', created_at, added_by: null });
const M = (id, name, popularity_score = 0) =>
  ({ id, name, city: '', state: '', country: '', instrument1: 'guitar', instrument2: '', years_active: '', bio: 'SECRET-MEMBER-BIO', popularity_score });
const MS = (id, band_id, member_id, weight = 2) =>
  ({ id, band_id, member_id, tenure: '', weight, relation: 'member_of' });

// The Lou Reed shape, fictionalised: "Solo Act" is a zero-member band whose
// name a connected person also carries; "Lone Person" has no memberships;
// the Portland Echo is a zero-member twin of a connected Seattle Echo; and
// one collision row (a second Seattle Alpha) shares a display id that is
// already taken; a second Ann is a same-name person who, since
// same-name-people-v1, gets her own suffixed node instead of merging.
function fixture() {
  return {
    ok: true,
    bands: [
      B('b-alpha', 'Alpha', 'Seattle', 'WA', 'USA', '2020-01-01'),
      B('b-alpha-2', 'Alpha', 'Seattle', 'WA', 'USA', '2020-01-02'),
      B('b-echo-sea', 'Echo', 'Seattle', 'WA', 'USA', '2020-01-03'),
      B('b-echo-pdx', 'Echo', 'Portland', 'OR', 'USA', '2020-01-04'),
      B('b-solo', 'Solo Act', 'Brooklyn', 'NY', 'USA', '2020-01-05'),
    ],
    members: [
      M('m-ann', 'Ann', 90),
      M('m-ann-2', 'Ann', 5),
      M('m-eve', 'Eve', 30),
      M('m-lone', 'Lone Person', 10),
      M('m-solo', 'Solo Act', 40),
    ],
    memberships: [
      MS('ms1', 'b-alpha', 'm-ann', 1),
      MS('ms2', 'b-alpha', 'm-solo', 2),
      MS('ms3', 'b-echo-sea', 'm-eve', 1),
    ],
    band_links: [],
  };
}

// 10 database rows, 9 display nodes: the same-city Alpha twin merges into
// the id that already exists; the second Ann splits (same-name-people-v1).
const DISPLAY_NODES = 9;

test('orphan band: uuid anchor returns a one-node view, not an unknown anchor', () => {
  const view = buildViewFromPayload(fixture(), { anchor: 'b-solo', hops: 1 });
  assert.equal(view.anchor, 'Solo Act');
  assert.equal(view.nodes.length, 1);
  const [node] = view.nodes;
  assert.equal(node.type, 'band');
  assert.equal(node.uuid, 'b-solo');
  assert.equal(node.city, 'Brooklyn');
  assert.equal(node.state, 'NY');
  assert.equal(node.genre, 'Rock');
  assert.equal(node.kind, 'asteroid', 'an unlinked record classifies as an asteroid');
  assert.equal(node.role, null);
  assert.deepEqual(view.links, []);
  assert.deepEqual(view.frontier, []);
  assert.equal(view.truncated, false);
  assert.equal(view.currentComponentNodeCount, 1);
  assert.equal(view.totalNodes, DISPLAY_NODES);
  assert.deepEqual(view.positions, { 'Solo Act': { x: 0, y: 0 } });
  assert.deepEqual(view.depths, { 'Solo Act': 0 });
  assert.ok(!JSON.stringify(view).includes('SECRET'), 'no bios ride along');
});

test('orphan band: plain name and deep radial hops serve the same singleton', () => {
  const byName = buildViewFromPayload(fixture(), { anchor: 'Solo Act', hops: 2 });
  assert.deepEqual(byName.nodes.map((n) => n.id), ['Solo Act']);
  const radial = buildViewFromPayload(fixture(), { anchor: 'b-solo', hops: 5 });
  assert.deepEqual(radial.nodes.map((n) => n.id), ['Solo Act']);
  assert.deepEqual(radial.positions, { 'Solo Act': { x: 0, y: 0 } });
  assert.equal(radial.currentComponentNodeCount, 1);
});

test('orphan band: the connected person who shares its name keeps the (musician) id', () => {
  const view = buildViewFromPayload(fixture(), { anchor: 'm-solo', hops: 1 });
  assert.equal(view.anchor, 'Solo Act (musician)');
  assert.ok(view.nodes.some((n) => n.id === 'Alpha'), 'the person is still connected');
});

test('orphan band: a zero-member twin keeps its city-suffixed id and is addressable', () => {
  const view = buildViewFromPayload(fixture(), { anchor: 'b-echo-pdx', hops: 1 });
  assert.equal(view.anchor, 'Echo — Portland, OR');
  assert.equal(view.nodes.length, 1);
  assert.equal(view.nodes[0].name, 'Echo');
});

test('orphan person: uuid anchor returns a one-node view with the default weight', () => {
  const view = buildViewFromPayload(fixture(), { anchor: 'm-lone', hops: 2 });
  assert.equal(view.anchor, 'Lone Person');
  assert.equal(view.nodes.length, 1);
  assert.equal(view.nodes[0].type, 'person');
  assert.equal(view.nodes[0].weight, 2);
  assert.deepEqual(view.frontier, []);
  assert.equal(view.currentComponentNodeCount, 1);
  assert.deepEqual(view.positions, { 'Lone Person': { x: 0, y: 0 } });
});

test('collisions: an orphan whose display id is taken adds no duplicate node', () => {
  const master = buildMasterFromPayload(fixture());
  const ids = master.nodes.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length, 'display ids stay unique');
  assert.equal(ids.length, DISPLAY_NODES);
  assert.equal(master.nodes.find((n) => n.id === 'Alpha').uuid, 'b-alpha',
    'the connected Alpha is never overwritten by its orphan twin');
  assert.equal(master.nodes.find((n) => n.id === 'Ann').uuid, 'm-ann');
  // Order-independence holds with orphans in the master.
  const f = fixture();
  const reversed = buildMasterFromPayload({
    ...f,
    bands: [...f.bands].reverse(),
    members: [...f.members].reverse(),
    memberships: [...f.memberships].reverse(),
  });
  assert.deepEqual(reversed.nodes, master.nodes);
  assert.deepEqual(reversed.links, master.links);
});

test('connected views are unchanged apart from the honest total', () => {
  const view = buildViewFromPayload(fixture(), { anchor: 'Alpha', hops: 2 });
  assert.deepEqual(view.nodes.map((n) => n.id).sort(),
    ['Alpha', 'Ann', 'Solo Act (musician)']);
  assert.equal(view.links.length, 2);
  assert.equal(view.currentComponentNodeCount, 3);
  assert.equal(view.totalNodes, DISPLAY_NODES);
  assert.deepEqual(Object.keys(view.positions).sort(), view.nodes.map((n) => n.id).sort());
});

test('unknown anchor is still an empty view (the endpoint 404 shape)', () => {
  const view = buildViewFromPayload(fixture(), { anchor: 'Nobody Here', hops: 2 });
  assert.deepEqual(view.nodes, []);
  assert.equal(view.totalNodes, DISPLAY_NODES);
});

test('cache namespace retires views cached before orphans became nodes', () => {
  const key = cacheKeyFor('bands:2026-12-12T00:00:00.000Z:5', { anchor: 'Alpha' });
  assert.match(key, /^graph-view-people1-comet1-untangle1-fast1-fanrank1-v[0-9a-z]+-[0-9a-z]+$/);
});

test('island UI: a singleton band is an island, a singleton person is not', () => {
  const band = buildViewFromPayload(fixture(), { anchor: 'b-solo', hops: 1 });
  assert.equal(G.isIslandView({
    anchorType: 'band', nodes: band.nodes, frontier: band.frontier, truncated: band.truncated,
  }), true, 'Expand answers with the island disclosure instead of sitting dead');
  const person = buildViewFromPayload(fixture(), { anchor: 'm-lone', hops: 2 });
  assert.equal(G.isIslandView({
    anchorType: 'person', nodes: person.nodes, frontier: person.frontier, truncated: person.truncated,
  }), false);
});

test('groups tour: every orphan group anchor the tour can offer resolves to a view', () => {
  const f = fixture();
  const groups = groupsFromApiBandsPayload(f);
  // Groups count database rows (10), views count display nodes (9): the
  // merged same-city Alpha row is the whole difference, stated not hidden.
  assert.equal(groups.totalNodes, 10);
  const orphanAnchors = groups.groups
    .filter((g) => g.nodeCount === 1)
    .map((g) => g.anchorId);
  assert.ok(orphanAnchors.includes('b-solo') && orphanAnchors.includes('m-lone'));
  for (const group of groups.groups) {
    assert.ok(buildViewFromPayload(f, { anchor: group.anchorId, hops: 1 }).nodes.length >= 1,
      `${group.anchorId} must not 404 out of the tour`);
  }
  // The merged Alpha row aliases to the shared display node; the second
  // Ann resolves to her own suffixed node (same-name-people-v1). The
  // alias map never serializes.
  assert.equal(buildViewFromPayload(f, { anchor: 'b-alpha-2', hops: 1 }).anchor, 'Alpha');
  assert.equal(buildViewFromPayload(f, { anchor: 'm-ann-2', hops: 1 }).anchor, 'Ann — guitar');
  assert.ok(!('anchorAliases' in buildViewFromPayload(f, { anchor: 'b-solo', hops: 1 })));
});

test('other-groups: a uuid match excludes the current group, counts stay in display nodes', () => {
  // Row sums (10) exceed the view total (9) by the merged Alpha; the
  // sentence must still add up against the Counts total above it.
  const result = G.governorOtherGroups({
    totalNodes: DISPLAY_NODES,
    groups: [
      { anchorId: 'b-alpha', nodeCount: 3 },
      { anchorId: 'b-echo-sea', nodeCount: 2 },
      { anchorId: 'b-solo', nodeCount: 1 },
      { anchorId: 'm-lone', nodeCount: 1 },
      { anchorId: 'b-alpha-2', nodeCount: 1 },
      { anchorId: 'm-ann-2', nodeCount: 1 },
      { anchorId: 'b-echo-pdx', nodeCount: 1 },
    ],
    viewNodeIds: ['Solo Act', 'b-solo'],
    currentAnchorId: 'Solo Act',
    currentComponentNodeCount: 1,
    visitedAnchorIds: [],
  });
  assert.equal(result.current.anchorId, 'b-solo');
  assert.equal(result.otherGroupCount, 6, 'the current group never counts itself');
  assert.equal(result.otherNodeCount, DISPLAY_NODES - 1,
    'never the row sum, which would exceed the Counts total');
  assert.equal(result.nextAnchorId, 'b-alpha');
});

test('wiring: view uuids reach the groups math and a retry clears stale Counts rows', () => {
  assert.match(EXPLORER,
    /viewNodeIds: view\.nodes\.flatMap\(node => \[node\.id, node\.uuid\]\.filter\(Boolean\)\)/);
  const retry = EXPLORER.slice(EXPLORER.indexOf('function governorShowRetry'));
  const body = retry.slice(0, retry.indexOf('\n  }'));
  for (const el of ['otherGroupsEl', 'otherGroupsBtn', 'islandEl', 'islandBtn', 'hubGroupsEl', 'hubGroupsBtn']) {
    assert.match(body, new RegExp(`${el}\\.hidden = true`), `${el} must hide on retry`);
  }
});
