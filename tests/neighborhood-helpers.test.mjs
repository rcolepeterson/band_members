// Tests for the Sigma neighborhood explorer's pure logic layer (issue #80).
//
// What this locks in:
//
//   1. The renderer feature flag defaults to the shipped SVG renderer, so
//      merging the Sigma work cannot change what a normal visitor sees.
//   2. Breadth-first neighborhoods respect the visible-node budget, admit
//      nearer relationships before distant ones, and report a frontier so
//      the UI can say "there is more graph" instead of silently truncating.
//   3. Deep/shared links beat the Aaron McRae fallback anchor. This is the
//      shared-context guarantee from the migration plan.
//   4. The space metaphor mapping: home star / solar system / constellation /
//      planet / moon / asteroid.
//   5. The Graphology adapter produces a graph whose shortest paths translate
//      into user-facing degrees where a shared member counts as ONE.
//
// Pure logic — no DOM, no sigma, no d3. Graphology comes from the
// devDependency; the browser gets the same major version from the CDN.

import test from 'node:test';
import assert from 'node:assert/strict';
import Graph from 'graphology';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { bidirectional } from 'graphology-shortest-path/unweighted.js';

import {
  RENDERER_FLAG,
  DEFAULT_RENDERER,
  rendererFromSearch,
  NEIGHBORHOOD_BUDGET,
  buildAdjacency,
  getNeighborhood,
  getConnectedComponents,
  resolveAnchor,
  hasDeepLinkAnchor,
  HIGHLIGHT_CYCLE_KEY_PREFIX,
  highlightCycleKey,
  nextHighlightIndex,
  pickHighlightItem,
  resolveOpeningPick,
  classifyNode,
  NODE_KINDS,
  HOME_STAR_STYLE,
  toGraphologyGraph,
  canRenderEdge,
  pathToUserFacingDegrees,
  linkEndpoints,
} from '../scripts/neighborhood-helpers.mjs';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

// Aaron bridges two bands; each band has other members; one of those members
// bridges out to a third band, giving us hop 1/2/3 to traverse. Plus one
// orphan band and one touring-only member for the classification tests.
function fixture() {
  const nodes = [
    { id: 'Aaron McRae', type: 'person', city: 'Seattle', country: 'US' },
    { id: 'Band Alpha', type: 'band', city: 'Seattle', country: 'US', genre: 'Post-punk' },
    { id: 'Band Beta', type: 'band', city: 'Tacoma', country: 'US', genre: 'Punk' },
    { id: 'Band Gamma', type: 'band', city: 'Olympia', country: 'US', genre: 'Punk' },
    { id: 'Dana Lee', type: 'person', city: 'Seattle', country: 'US' },
    { id: 'Kim Park', type: 'person', city: 'Tacoma', country: 'US' },
    { id: 'Sam Cruz', type: 'person', city: 'Olympia', country: 'US' },
    { id: 'Tour Guy', type: 'person', city: 'Portland', country: 'US' },
    { id: 'Orphan Band', type: 'band', city: '', country: '' },
  ];
  const links = [
    { source: 'Band Alpha', target: 'Aaron McRae', relation: 'member', weight: 1 },
    { source: 'Band Beta', target: 'Aaron McRae', relation: 'member', weight: 1 },
    { source: 'Band Alpha', target: 'Dana Lee', relation: 'member', weight: 1 },
    { source: 'Band Beta', target: 'Kim Park', relation: 'member', weight: 1 },
    { source: 'Band Beta', target: 'Tour Guy', relation: 'touring', weight: 1 },
    { source: 'Band Gamma', target: 'Kim Park', relation: 'member', weight: 1 },
    { source: 'Band Gamma', target: 'Sam Cruz', relation: 'member', weight: 1 },
  ];
  return { nodes, links };
}

// A wide star: one anchor band with many members, used for budget tests.
function wideFixture(memberCount) {
  const nodes = [{ id: 'Hub Band', type: 'band' }];
  const links = [];
  for (let i = 0; i < memberCount; i += 1) {
    const id = `Member ${String(i).padStart(3, '0')}`;
    nodes.push({ id, type: 'person' });
    links.push({ source: 'Hub Band', target: id, relation: 'member', weight: 1 });
  }
  return { nodes, links };
}

// ---------------------------------------------------------------------------
// 1. Feature flag
// ---------------------------------------------------------------------------

test('the constellation is what a visitor gets by default', () => {
  assert.equal(RENDERER_FLAG, 'renderer');
  assert.equal(DEFAULT_RENDERER, 'sigma');
  assert.equal(rendererFromSearch(''), 'sigma');
  // A shared deep link with no renderer named still opens the constellation.
  assert.equal(rendererFromSearch('?band=Nirvana'), 'sigma');
});

test('the original renderer stays reachable, and unknown values fall back', () => {
  // ?renderer=svg is a deliberate escape hatch: it is the only way to reach the
  // scene and genre filters and Recently-added until those are rebuilt on the
  // Sigma path, and it is what to reach for if the constellation misbehaves in
  // production.
  assert.equal(rendererFromSearch('?renderer=svg'), 'svg');
  assert.equal(rendererFromSearch('?renderer=sigma'), 'sigma');
  assert.equal(rendererFromSearch('renderer=SIGMA'), 'sigma');
  assert.equal(rendererFromSearch('?renderer=webgl2000'), 'sigma');
  assert.equal(rendererFromSearch('?renderer='), 'sigma');
});

// ---------------------------------------------------------------------------
// 2. Neighborhood traversal + budget
// ---------------------------------------------------------------------------

test('budget constants keep the opening view small', () => {
  assert.equal(NEIGHBORHOOD_BUDGET.DEFAULT_ANCHOR, 'Aaron McRae');
  assert.ok(NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES <= NEIGHBORHOOD_BUDGET.MAX_NODES);
  assert.ok(NEIGHBORHOOD_BUDGET.MAX_NODES <= 100, 'visible node budget must stay at or under 100');
  assert.ok(NEIGHBORHOOD_BUDGET.MAX_HOPS <= 3);
  // Two exactly: the opening view is 'this person, their bands, their bandmates'.
  // Three pulled in the bandmates' other bands, which made the first frame about
  // nobody in particular. Pinned rather than bounded, because drifting back to
  // three would restore that quietly.
  assert.equal(NEIGHBORHOOD_BUDGET.MAX_HOPS, 2);
  // And Expand must still have somewhere to go from there.
  assert.ok(NEIGHBORHOOD_BUDGET.EXPAND_MAX_HOPS > NEIGHBORHOOD_BUDGET.MAX_HOPS);
});

test('one hop from the anchor returns only the anchor and its bands', () => {
  const { nodes, links } = fixture();
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 1 });
  assert.deepEqual(view.nodes.map(n => n.id).sort(), ['Aaron McRae', 'Band Alpha', 'Band Beta']);
  // Only links with BOTH endpoints visible are rendered.
  assert.equal(view.links.length, 2);
  view.links.forEach(link => {
    const [source, target] = linkEndpoints(link);
    assert.ok(view.nodes.some(n => n.id === source));
    assert.ok(view.nodes.some(n => n.id === target));
  });
});

test('hop depth is recorded per node and matches relationship distance', () => {
  const { nodes, links } = fixture();
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 3 });
  const hop = id => view.nodes.find(n => n.id === id).hop;
  assert.equal(hop('Aaron McRae'), 0);
  assert.equal(hop('Band Alpha'), 1);
  assert.equal(hop('Band Beta'), 1);
  assert.equal(hop('Dana Lee'), 2);
  assert.equal(hop('Kim Park'), 2);
  assert.equal(hop('Band Gamma'), 3);
  assert.equal(view.depths.get('Band Gamma'), 3);
});

test('nodes beyond maxHops are frontier, not rendered', () => {
  const { nodes, links } = fixture();
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 2 });
  const ids = view.nodes.map(n => n.id);
  assert.ok(!ids.includes('Band Gamma'));
  assert.ok(view.frontier.includes('Band Gamma'), 'Band Gamma should be offered as expandable');
  // Disconnected records never appear, in either list.
  assert.ok(!ids.includes('Orphan Band'));
  assert.ok(!view.frontier.includes('Orphan Band'));
});

test('the node budget caps the visible graph and flags truncation', () => {
  const { nodes, links } = wideFixture(500);
  const view = getNeighborhood({ nodes, links, anchorId: 'Hub Band', maxHops: 3, maxNodes: 60 });
  assert.equal(view.nodes.length, 60);
  assert.equal(view.truncated, true);
  assert.ok(view.frontier.length > 0, 'unrendered neighbors must be reported as frontier');
  assert.ok(view.nodes.some(n => n.id === 'Hub Band'));
});

test('the edge budget caps rendered links', () => {
  const { nodes, links } = wideFixture(500);
  const view = getNeighborhood({ nodes, links, anchorId: 'Hub Band', maxNodes: 100, maxEdges: 25 });
  assert.equal(view.links.length, 25);
  assert.equal(view.truncated, true);
});

test('nearer hops are admitted before farther ones under a tight budget', () => {
  const { nodes, links } = fixture();
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 3, maxNodes: 3 });
  assert.deepEqual(view.nodes.map(n => n.id).sort(), ['Aaron McRae', 'Band Alpha', 'Band Beta']);
  assert.equal(view.truncated, true);
});

test('a missing or unknown anchor yields an empty view rather than throwing', () => {
  const { nodes, links } = fixture();
  assert.equal(getNeighborhood({ nodes, links, anchorId: 'Nobody At All' }).nodes.length, 0);
  assert.equal(getNeighborhood({ nodes, links }).nodes.length, 0);
  assert.equal(getNeighborhood({}).nodes.length, 0);
});

test('traversal is reproducible for the same anchor and budget', () => {
  const { nodes, links } = wideFixture(200);
  const a = getNeighborhood({ nodes, links, anchorId: 'Hub Band', maxNodes: 40 });
  const b = getNeighborhood({ nodes, links, anchorId: 'Hub Band', maxNodes: 40 });
  assert.deepEqual(a.nodes.map(n => n.id), b.nodes.map(n => n.id));
});

test('buildAdjacency treats membership links as bidirectional', () => {
  const { nodes, links } = fixture();
  const adjacency = buildAdjacency(nodes, links);
  assert.ok(adjacency.get('Aaron McRae').has('Band Alpha'));
  assert.ok(adjacency.get('Band Alpha').has('Aaron McRae'));
  assert.equal(adjacency.get('Orphan Band').size, 0);
});

// ---------------------------------------------------------------------------
// 3. Anchor resolution
// ---------------------------------------------------------------------------

test('direct visits fall back to Aaron McRae', () => {
  const { nodes, links } = fixture();
  const resolved = resolveAnchor({ search: '', nodes, links });
  assert.equal(resolved.anchorId, 'Aaron McRae');
  assert.equal(resolved.source, 'fallback');
});

test('a shared/deep link overrides the fallback anchor', () => {
  const { nodes, links } = fixture();
  for (const param of ['band', 'member', 'node', 'person', 'anchor']) {
    const resolved = resolveAnchor({ search: `?${param}=Band%20Gamma`, nodes, links });
    assert.equal(resolved.anchorId, 'Band Gamma', `?${param}= should win`);
    assert.equal(resolved.source, 'deep-link');
  }
});

test('deep-link matching ignores case and stray whitespace', () => {
  const { nodes, links } = fixture();
  assert.equal(resolveAnchor({ search: '?band=  band   beta ', nodes, links }).anchorId, 'Band Beta');
});

test('a deep link to an unmapped band does not silently hijack the anchor', () => {
  const { nodes, links } = fixture();
  const resolved = resolveAnchor({ search: '?band=Not In The Tree', nodes, links });
  assert.equal(resolved.anchorId, 'Aaron McRae');
  assert.equal(resolved.source, 'fallback');
});

test('a runtime request (search selection) beats the fallback but loses to a deep link', () => {
  const { nodes, links } = fixture();
  assert.equal(resolveAnchor({ nodes, links, requested: 'Band Gamma' }).source, 'requested');
  assert.equal(
    resolveAnchor({ search: '?band=Band Alpha', nodes, links, requested: 'Band Gamma' }).anchorId,
    'Band Alpha'
  );
});

test('a graph without Aaron opens on its highest-degree node', () => {
  const { nodes, links } = fixture();
  const withoutAaron = {
    nodes: nodes.filter(n => n.id !== 'Aaron McRae'),
    links: links.filter(l => linkEndpoints(l)[1] !== 'Aaron McRae'),
  };
  const resolved = resolveAnchor({ nodes: withoutAaron.nodes, links: withoutAaron.links });
  assert.equal(resolved.source, 'highest-degree');
  assert.ok(['Band Beta', 'Band Gamma'].includes(resolved.anchorId));
  assert.equal(resolveAnchor({ nodes: [], links: [] }).anchorId, null);
});

// ---------------------------------------------------------------------------
// 4. Space metaphor
// ---------------------------------------------------------------------------

test('the anchor is a silver ringed home star', () => {
  const { nodes, links } = fixture();
  const adjacency = buildAdjacency(nodes, links);
  const aaron = nodes.find(n => n.id === 'Aaron McRae');
  assert.equal(
    classifyNode(aaron, { anchorId: 'Aaron McRae', adjacency, links }),
    NODE_KINDS.HOME_STAR
  );
  assert.equal(HOME_STAR_STYLE.kind, NODE_KINDS.HOME_STAR);
  assert.equal(HOME_STAR_STYLE.nodeType, 'ringed-star');
  assert.ok(HOME_STAR_STYLE.sizeMultiplier > 1, 'the home star must read as the biggest node');
  assert.ok(HOME_STAR_STYLE.ringColor, 'the home star needs a ring colour');
});

test('bands are solar systems and multi-band members are constellations', () => {
  const { nodes, links } = fixture();
  const adjacency = buildAdjacency(nodes, links);
  const kindOf = id => classifyNode(nodes.find(n => n.id === id), { adjacency, links });
  assert.equal(kindOf('Band Alpha'), NODE_KINDS.SOLAR_SYSTEM);
  // Aaron is in two bands, so away from the anchor seat he is a bridge.
  assert.equal(kindOf('Aaron McRae'), NODE_KINDS.CONSTELLATION);
  assert.equal(kindOf('Kim Park'), NODE_KINDS.CONSTELLATION);
});

test('single-band members are planets and touring-only members are moons', () => {
  const { nodes, links } = fixture();
  const adjacency = buildAdjacency(nodes, links);
  const kindOf = id => classifyNode(nodes.find(n => n.id === id), { adjacency, links });
  assert.equal(kindOf('Dana Lee'), NODE_KINDS.PLANET);
  assert.equal(kindOf('Tour Guy'), NODE_KINDS.MOON);
});

test('orphaned and unlinked records are asteroids', () => {
  const { nodes, links } = fixture();
  const adjacency = buildAdjacency(nodes, links);
  const kindOf = id => classifyNode(nodes.find(n => n.id === id), { adjacency, links });
  assert.equal(kindOf('Orphan Band'), NODE_KINDS.ASTEROID);
  assert.equal(classifyNode({ id: 'Ghost', type: 'person' }, { adjacency, links }), NODE_KINDS.ASTEROID);
  assert.equal(classifyNode(null), NODE_KINDS.ASTEROID);
});

// ---------------------------------------------------------------------------
// 5. Graphology adapter + Six Degrees translation
// ---------------------------------------------------------------------------

test('the Graphology adapter carries typed node and edge attributes', () => {
  const { nodes, links } = fixture();
  const graph = toGraphologyGraph({ nodes, links }, Graph, { anchorId: 'Aaron McRae' });
  assert.equal(graph.order, nodes.length);
  assert.equal(graph.size, links.length);

  const alpha = graph.getNodeAttributes('Band Alpha');
  assert.equal(alpha.entityType, 'band');
  assert.equal(alpha.kind, NODE_KINDS.SOLAR_SYSTEM);
  assert.equal(alpha.genre, 'Post-punk');
  assert.equal(alpha.label, 'Band Alpha');
  assert.equal(graph.getNodeAttribute('Aaron McRae', 'kind'), NODE_KINDS.HOME_STAR);
  assert.equal(graph.getEdgeAttribute('Band Beta', 'Tour Guy', 'relation'), 'touring');
});

test('the adapter is idempotent about duplicate ids and self links', () => {
  const nodes = [{ id: 'Dup', type: 'band' }, { id: 'Dup', type: 'band' }, { id: 'P', type: 'person' }];
  const links = [
    { source: 'Dup', target: 'P', relation: 'member' },
    { source: 'Dup', target: 'P', relation: 'member' },
    { source: 'Dup', target: 'Dup', relation: 'member' },
    { source: 'Dup', target: 'Missing', relation: 'member' },
  ];
  const graph = toGraphologyGraph({ nodes, links }, Graph);
  assert.equal(graph.order, 2);
  assert.equal(graph.size, 1);
});

test('the adapter requires an injected Graphology constructor', () => {
  assert.throws(() => toGraphologyGraph(fixture(), null), TypeError);
});

test('a shared member reads as one user-facing degree', () => {
  const { nodes, links } = fixture();
  const graph = toGraphologyGraph({ nodes, links }, Graph);
  const path = bidirectional(graph, 'Band Alpha', 'Band Beta');
  // Stored path is Band -> Member -> Band ...
  assert.deepEqual(path, ['Band Alpha', 'Aaron McRae', 'Band Beta']);
  // ... but the Kevin Bacon-style count is 1.
  assert.equal(pathToUserFacingDegrees(path), 1);
});

test('two shared members read as two degrees, and identity as zero', () => {
  const { nodes, links } = fixture();
  const graph = toGraphologyGraph({ nodes, links }, Graph);
  assert.equal(pathToUserFacingDegrees(bidirectional(graph, 'Band Alpha', 'Band Gamma')), 2);
  assert.equal(pathToUserFacingDegrees(['Band Alpha']), 0);
  assert.equal(pathToUserFacingDegrees([]), 0);
  assert.equal(pathToUserFacingDegrees(null), 0);
});

test('a disconnected pair has no path, which the UI must report as undocumented', () => {
  const { nodes, links } = fixture();
  const graph = toGraphologyGraph({ nodes, links }, Graph);
  assert.equal(bidirectional(graph, 'Band Alpha', 'Orphan Band'), null);
});

// ---------------------------------------------------------------------------
// 6. Radial layout
// ---------------------------------------------------------------------------

test('the anchor sits at the origin and hops land on their own ring', async () => {
  const { radialLayout } = await import('../scripts/neighborhood-helpers.mjs');
  const { nodes, links } = fixture();
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 3 });
  // Rings are the SEED of the layout, not the finished drawing: scatter and the
  // relax solver deliberately pull nodes off their nominal ring to break up the
  // bullseye look. This test owns the seed's ring structure, so it asks for the
  // raw seed; the relaxed output's ring behaviour is asserted below.
  const positions = radialLayout({
    nodes: view.nodes,
    links: view.links,
    anchorId: 'Aaron McRae',
    depths: view.depths,
    spacing: 100,
    scatter: 0,
    relax: false,
  });

  assert.deepEqual(positions.get('Aaron McRae'), { x: 0, y: 0, hop: 0 });
  const radius = id => {
    const p = positions.get(id);
    return Math.round(Math.sqrt(p.x * p.x + p.y * p.y));
  };
  assert.equal(radius('Band Alpha'), 100);
  assert.equal(radius('Band Beta'), 100);
  assert.equal(radius('Dana Lee'), 200);
  assert.equal(radius('Band Gamma'), 300);

  // The finished layout keeps the anchor pinned and every node in the
  // neighbourhood of its seed ring -- drifting by design, but bounded, so hop
  // order still reads outward from the centre.
  const relaxed = radialLayout({
    nodes: view.nodes,
    links: view.links,
    anchorId: 'Aaron McRae',
    depths: view.depths,
    spacing: 100,
    radialBand: 0.26,
  });
  assert.deepEqual(relaxed.get('Aaron McRae'), { x: 0, y: 0, hop: 0 });
  relaxed.forEach((point, id) => {
    if (id === 'Aaron McRae') return;
    const seeded = Math.sqrt(positions.get(id).x ** 2 + positions.get(id).y ** 2);
    const actual = Math.sqrt(point.x ** 2 + point.y ** 2);
    // Band-orbit children are placed around their band rather than the anchor,
    // so they are exempt from the radial band; this fixture has none, but the
    // bound is stated generously so it tests the clamp, not the fixture.
    assert.ok(
      Math.abs(actual - seeded) <= seeded * 0.5 + 100,
      `${id} drifted from ${Math.round(seeded)} to ${Math.round(actual)}`,
    );
  });
});

test('layout positions every visible node exactly once and is deterministic', async () => {
  const { radialLayout } = await import('../scripts/neighborhood-helpers.mjs');
  const { nodes, links } = wideFixture(80);
  const view = getNeighborhood({ nodes, links, anchorId: 'Hub Band', maxNodes: 60 });
  const args = { nodes: view.nodes, links: view.links, anchorId: 'Hub Band', depths: view.depths };
  const a = radialLayout(args);
  const b = radialLayout(args);
  assert.equal(a.size, view.nodes.length);
  view.nodes.forEach(node => assert.ok(a.has(node.id), `${node.id} needs a position`));
  a.forEach((point, id) => assert.deepEqual(point, b.get(id)));
  // No two nodes stacked on the exact same coordinate.
  const seen = new Set([...a.values()].map(p => `${p.x.toFixed(4)},${p.y.toFixed(4)}`));
  assert.equal(seen.size, a.size);
});

test('members cluster inside their band wedge rather than scattering', async () => {
  const { radialLayout } = await import('../scripts/neighborhood-helpers.mjs');
  const { nodes, links } = fixture();
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 2 });
  const positions = radialLayout({
    nodes: view.nodes,
    links: view.links,
    anchorId: 'Aaron McRae',
    depths: view.depths,
  });
  const angle = id => Math.atan2(positions.get(id).y, positions.get(id).x);
  const gap = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
  // Dana Lee is Band Alpha's member: she must be angularly nearer to Alpha
  // than to Beta.
  assert.ok(
    gap(angle('Dana Lee'), angle('Band Alpha')) < gap(angle('Dana Lee'), angle('Band Beta'))
  );
});

test('layout of an empty or anchorless view is empty, not a crash', async () => {
  const { radialLayout } = await import('../scripts/neighborhood-helpers.mjs');
  assert.equal(radialLayout({}).size, 0);
  assert.equal(radialLayout({ nodes: fixture().nodes }).size, 0);
});

test('expansion ceilings exist and sit above the opening budget', () => {
  assert.ok(NEIGHBORHOOD_BUDGET.EXPAND_MAX_HOPS > NEIGHBORHOOD_BUDGET.MAX_HOPS);
  assert.ok(NEIGHBORHOOD_BUDGET.EXPAND_MAX_NODES > NEIGHBORHOOD_BUDGET.MAX_NODES);
  // Expansion must stay a bounded series of steps, not a route to the corpus.
  assert.ok(NEIGHBORHOOD_BUDGET.EXPAND_MAX_NODES <= 500);
  assert.ok(NEIGHBORHOOD_BUDGET.EXPAND_MAX_HOPS <= 6);
});

test('expanding the hop radius reveals more of the graph', () => {
  const { nodes, links } = fixture();
  const near = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 2, maxNodes: 100 });
  const far = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 3, maxNodes: 100 });
  assert.ok(far.nodes.length > near.nodes.length, 'one more degree must add nodes');
  // Yesterday's frontier is today's view: what the expand button promised is
  // exactly what the wider horizon delivers.
  near.frontier.forEach(id => {
    assert.ok(far.nodes.some(node => node.id === id), `${id} should be revealed by expanding`);
  });
});

test('a hub band with 40 members leaves every member clearly separated', async () => {
  const { radialLayout } = await import('../scripts/neighborhood-helpers.mjs');
  const { nodes, links } = wideFixture(40);
  nodes.push({ id: 'Aaron McRae', type: 'person' });
  links.push({ source: 'Hub Band', target: 'Aaron McRae', relation: 'member' });
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 2, maxNodes: 100 });
  const positions = radialLayout({
    nodes: view.nodes,
    links: view.links,
    anchorId: 'Aaron McRae',
    depths: view.depths,
    spacing: 110,
  });
  // Whether the layout answers crowding by moving the ring outward or by
  // staggering sub-rings is an implementation choice; the guarantee is spacing.
  const points = [...positions.values()];
  let closest = Infinity;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      closest = Math.min(closest, Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y));
    }
  }
  assert.ok(closest > 20, `closest pair was ${closest.toFixed(1)} apart`);
});

// A scene-shaped fixture: a chain of bands, each with its own members, linked
// by shared musicians. Deep and wide enough to reproduce the expanded-view
// crowding that a real scene produces at 4+ degrees.
function sceneFixture({ bands = 30, perBand = 12 } = {}) {
  const nodes = [{ id: 'Aaron McRae', type: 'person' }];
  const links = [];
  for (let b = 0; b < bands; b += 1) {
    const bandId = `Band ${String(b).padStart(2, '0')}`;
    nodes.push({ id: bandId, type: 'band' });
    for (let m = 0; m < perBand; m += 1) {
      const memberId = `Member ${b}-${m}`;
      nodes.push({ id: memberId, type: 'person' });
      links.push({ source: bandId, target: memberId, relation: 'member' });
      // Every band's first member also plays in the next band: the bridge
      // that makes the graph deep instead of a bag of stars.
      if (m === 0 && b > 0) {
        links.push({ source: `Band ${String(b - 1).padStart(2, '0')}`, target: memberId, relation: 'member' });
      }
    }
  }
  links.push({ source: 'Band 00', target: 'Aaron McRae', relation: 'member' });
  return { nodes, links };
}

function closestPair(positions) {
  const points = [...positions.entries()];
  let closest = Infinity;
  let pair = null;
  for (let i = 0; i < points.length; i += 1) {
    for (let j = i + 1; j < points.length; j += 1) {
      const dx = points[i][1].x - points[j][1].x;
      const dy = points[i][1].y - points[j][1].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist < closest) {
        closest = dist;
        pair = [points[i][0], points[j][0]];
      }
    }
  }
  return { closest, pair };
}

test('expanded views never stack two nodes on the same coordinates', async () => {
  const { radialLayout } = await import('../scripts/neighborhood-helpers.mjs');
  const { nodes, links } = sceneFixture();
  // The exact shape of the reported bug: expand out to 4-6 degrees with a
  // raised node budget and watch band members land on top of each other.
  for (const [maxHops, maxNodes] of [[3, 100], [4, 160], [5, 220], [6, 400]]) {
    const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops, maxNodes });
    const positions = radialLayout({
      nodes: view.nodes,
      links: view.links,
      anchorId: 'Aaron McRae',
      depths: view.depths,
      spacing: 110,
    });
    const coords = new Set([...positions.values()].map(p => `${p.x.toFixed(3)},${p.y.toFixed(3)}`));
    assert.equal(
      coords.size,
      positions.size,
      `duplicate coordinates at ${maxHops} hops / ${maxNodes} nodes`
    );
    const { closest, pair } = closestPair(positions);
    assert.ok(
      closest > 24,
      `at ${maxHops} hops / ${view.nodes.length} nodes the closest pair (${pair}) was ${closest.toFixed(1)} apart`
    );
  }
});

test('a crowded layer moves outward instead of packing tighter', async () => {
  const { radialLayout, WIDE_BLOCK_MIN_CHILDREN } = await import('../scripts/neighborhood-helpers.mjs');
  // A wide, shallow scene: the anchor plays in many bands, each with few enough
  // members that no band trips the orbit rule (see the next test). sceneFixture
  // cannot express this -- it chains bands into a deep line, so its layers never
  // hold more than one band's worth of people, and any layer big enough to
  // crowd is also a band big enough to orbit.
  const perBand = WIDE_BLOCK_MIN_CHILDREN - 5;
  const bandCount = 12;
  const nodes = [{ id: 'Aaron McRae', type: 'person' }];
  const links = [];
  for (let b = 0; b < bandCount; b += 1) {
    const bandId = `Band ${String(b).padStart(2, '0')}`;
    nodes.push({ id: bandId, type: 'band' });
    links.push({ source: bandId, target: 'Aaron McRae', relation: 'member' });
    for (let m = 0; m < perBand; m += 1) {
      const memberId = `Member ${b}-${m}`;
      nodes.push({ id: memberId, type: 'person' });
      links.push({ source: bandId, target: memberId, relation: 'member' });
    }
  }
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 4, maxNodes: 200 });
  const spacing = 110;
  const minSeparation = 76;
  // Ring radii are a seed-time decision, so this asserts the seed. Whether the
  // relaxed drawing keeps nodes apart is measured on live data in
  // tests/layout-invariants.test.mjs.
  const positions = radialLayout({
    nodes: view.nodes,
    links: view.links,
    anchorId: 'Aaron McRae',
    depths: view.depths,
    spacing,
    minSeparation,
    scatter: 0,
    relax: false,
  });
  const radiusOf = id => {
    const p = positions.get(id);
    return Math.sqrt(p.x * p.x + p.y * p.y);
  };
  const layerRadius = hop => {
    const ids = view.nodes.filter(node => node.hop === hop).map(node => node.id);
    return ids.length ? Math.min(...ids.map(radiusOf)) : null;
  };

  // A layer whose population cannot fit on its nominal ring at minSeparation
  // must start further out, rather than squeezing its members together.
  const hops = [...new Set(view.nodes.map(n => n.hop))].filter(h => h > 0).sort((a, b) => a - b);
  const crowded = hops.filter(hop => {
    const population = view.nodes.filter(n => n.hop === hop).length;
    const nominalCircumference = 2 * Math.PI * spacing * hop;
    return population * minSeparation > nominalCircumference;
  });
  assert.ok(crowded.length, 'fixture should produce at least one crowded layer');
  crowded.forEach(hop => {
    const population = view.nodes.filter(n => n.hop === hop).length;
    const needed = (population * minSeparation) / (2 * Math.PI);
    assert.ok(
      layerRadius(hop) >= Math.min(needed, spacing * hop) - 1,
      `hop ${hop} (${population} nodes) should sit out at ~${Math.round(needed)}, got ${Math.round(layerRadius(hop))}`,
    );
  });

  // And rings must stay ordered: no outer layer inside an inner one.
  for (let i = 1; i < hops.length; i += 1) {
    assert.ok(
      layerRadius(hops[i]) > layerRadius(hops[i - 1]),
      `hop ${hops[i]} must sit outside hop ${hops[i - 1]}`,
    );
  }
});

test('a band too wide for its wedge orbits its own children instead', async () => {
  // The other half of the crowding strategy, and the reason the test above has
  // to use small bands. A band with many members would otherwise claim a huge
  // angular wedge of the anchor ring and shove the rest of the graph aside, so
  // past WIDE_BLOCK_SPAN its members become a compact local ring around the
  // band itself -- which means they legitimately sit INSIDE their nominal hop
  // ring, close to their band.
  const { radialLayout, WIDE_BLOCK_MIN_CHILDREN } = await import('../scripts/neighborhood-helpers.mjs');
  const { nodes, links } = sceneFixture({ bands: 2, perBand: 40 });
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 4, maxNodes: 200 });
  const positions = radialLayout({
    nodes: view.nodes,
    links: view.links,
    anchorId: 'Aaron McRae',
    depths: view.depths,
    spacing: 110,
    scatter: 0,
    relax: false,
  });
  const bandIds = view.nodes.filter(n => n.hop === 1).map(n => n.id);
  const adjacency = new Map(view.nodes.map(n => [n.id, []]));
  view.links.forEach(l => {
    const s = typeof l.source === 'object' ? l.source.id : l.source;
    const t2 = typeof l.target === 'object' ? l.target.id : l.target;
    adjacency.get(s)?.push(t2);
    adjacency.get(t2)?.push(s);
  });
  const orbited = bandIds.filter(id => {
    const kids = (adjacency.get(id) || []).filter(k => view.nodes.find(n => n.id === k && n.hop === 2));
    return kids.length >= WIDE_BLOCK_MIN_CHILDREN;
  });
  assert.ok(orbited.length, 'fixture should produce at least one wide band');

  orbited.forEach(bandId => {
    const band = positions.get(bandId);
    const kids = (adjacency.get(bandId) || []).filter(k => view.nodes.find(n => n.id === k && n.hop === 2));
    const distanceToBand = kids.map(k => {
      const p = positions.get(k);
      return Math.sqrt((p.x - band.x) ** 2 + (p.y - band.y) ** 2);
    });
    const distanceToAnchor = kids.map(k => {
      const p = positions.get(k);
      return Math.sqrt(p.x ** 2 + p.y ** 2);
    });
    const meanToBand = distanceToBand.reduce((a, b) => a + b, 0) / kids.length;
    const meanToAnchor = distanceToAnchor.reduce((a, b) => a + b, 0) / kids.length;
    assert.ok(
      meanToBand < meanToAnchor,
      `${bandId}'s members should cluster around it (${Math.round(meanToBand)}) `
      + `rather than around the anchor (${Math.round(meanToAnchor)})`,
    );
  });
});

test('node sizes shrink with view density but stay tappable', async () => {
  const { densitySizeScale } = await import('../scripts/neighborhood-helpers.mjs');
  // Opening-sized views are drawn at full size.
  assert.equal(densitySizeScale(17), 1);
  assert.equal(densitySizeScale(NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES), 1);
  // Bigger views shrink, but only down to the floor -- and the floor is reached
  // well before the maximum view size, so this is monotonic non-increasing
  // rather than strictly decreasing.
  const at100 = densitySizeScale(100);
  const at220 = densitySizeScale(220);
  const at400 = densitySizeScale(400);
  assert.ok(at100 < 1, 'a 100-node view is drawn smaller than an opening view');
  assert.ok(at220 <= at100 && at400 <= at220, 'never grows as the view fills up');
  // The floor was raised from 0.45 to 0.6 when framingRatio took over
  // responsibility for legibility: nodes stay tappable and the camera zooms
  // instead of the glyphs shrinking away.
  assert.equal(densitySizeScale(100000), 0.6);
  assert.ok(at400 >= 0.6);
  assert.equal(densitySizeScale(0), 1);
});

// ---------------------------------------------------------------------------
// 7. Screen-space sizing and labels
// ---------------------------------------------------------------------------

test('node sizing accounts for the window, not just the node count', async () => {
  const { viewportSizeScale, nodeSizeScale } = await import('../scripts/neighborhood-helpers.mjs');
  const view = { extent: 330, minSeparation: 44, maxNodeSize: 13 };
  const wide = viewportSizeScale({ ...view, viewportWidth: 1440, viewportHeight: 900 });
  const narrow = viewportSizeScale({ ...view, viewportWidth: 1056, viewportHeight: 700 });
  const phone = viewportSizeScale({ ...view, viewportWidth: 390, viewportHeight: 640 });
  // The reported bug: the same 17-node view collided on a smaller window
  // because nothing shrank. Smaller windows must now shrink nodes.
  assert.ok(narrow < wide || wide === 1, 'a narrower window must not scale up');
  assert.ok(phone < narrow, 'a phone must shrink more than a laptop');
  assert.ok(phone >= 0.4, 'never below the tappable floor');
  // A big window with a small graph leaves nodes at their designed size.
  assert.equal(viewportSizeScale({ ...view, viewportWidth: 2560, viewportHeight: 1440 }), 1);
  // Degenerate inputs are safe.
  assert.equal(viewportSizeScale({}), 1);
  assert.equal(viewportSizeScale({ extent: 0, viewportWidth: 800, viewportHeight: 600 }), 1);
});

test('the applied scale is the stricter of density and viewport', async () => {
  const { nodeSizeScale, densitySizeScale, viewportSizeScale } = await import(
    '../scripts/neighborhood-helpers.mjs'
  );
  const args = {
    visibleCount: 220,
    extent: 900,
    viewportWidth: 1056,
    viewportHeight: 700,
    maxNodeSize: 13,
  };
  const combined = nodeSizeScale(args);
  assert.equal(
    combined,
    Math.min(densitySizeScale(220), viewportSizeScale(args)),
    'whichever constraint is tighter must win'
  );
  assert.ok(combined <= 1);
});

test('labels are not withheld from the smallest nodes', async () => {
  const { labelSettings } = await import('../scripts/neighborhood-helpers.mjs');
  // The bug: a fixed threshold of 7 hid every moon (5px) and asteroid (4px),
  // so those names only appeared on click.
  const opening = labelSettings({ visibleCount: 17, smallestNodeSize: 4 });
  assert.ok(
    opening.labelRenderedSizeThreshold < 4,
    'the threshold must sit below the smallest drawn node'
  );
  assert.ok(opening.labelDensity > 1, 'a small view should show every name it can');
  // Scaled-down nodes lower the threshold with them.
  const scaled = labelSettings({ visibleCount: 17, smallestNodeSize: 1.8 });
  assert.ok(scaled.labelRenderedSizeThreshold < 1.8);
  assert.ok(scaled.labelRenderedSizeThreshold >= 0);
  // Thinning is NOT handed to Sigma's grid culling any more, in any view. That
  // culling drops labels per grid cell, which cannot prevent collisions across
  // cell boundaries and hid names that had room -- the "a couple of names are
  // missing" report. The renderer's updateLabelBlocking() owns the decision now:
  // it measures every label box and drops only the ones that would really
  // overlap the chrome or a bigger node's name.
  const crowded = labelSettings({ visibleCount: 300, smallestNodeSize: 3 });
  assert.equal(crowded.labelDensity, opening.labelDensity);
  assert.ok(crowded.labelDensity >= 1000, 'grid culling should be effectively off');
});

test('layoutExtent measures the radius the camera must frame', async () => {
  const { layoutExtent, radialLayout } = await import('../scripts/neighborhood-helpers.mjs');
  assert.equal(layoutExtent(new Map()), 0);
  const { nodes, links } = fixture();
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 3 });
  const positions = radialLayout({
    nodes: view.nodes,
    links: view.links,
    anchorId: 'Aaron McRae',
    depths: view.depths,
    spacing: 110,
  });
  const extent = layoutExtent(positions);
  const maxRadius = Math.max(
    ...[...positions.values()].map(p => Math.sqrt(p.x * p.x + p.y * p.y))
  );
  assert.equal(Math.round(extent), Math.round(maxRadius));
  assert.ok(extent > 0);
});

// ---------------------------------------------------------------------------
// 8. Nodes must not sit on unrelated edges
// ---------------------------------------------------------------------------

// Distance from point p to segment a-b.
function segmentDistance(p, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  let t = len2 ? ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

// The worst node-to-unrelated-edge distance in a laid-out view, in layout units.
function worstEdgeClearance(view, positions) {
  const incident = new Map(view.nodes.map(node => [node.id, new Set()]));
  view.links.forEach(link => {
    const [source, target] = linkEndpoints(link);
    if (incident.has(source)) incident.get(source).add(link);
    if (incident.has(target)) incident.get(target).add(link);
  });
  let worst = { clearance: Infinity, node: null, edge: null };
  view.nodes.forEach(node => {
    const point = positions.get(node.id);
    view.links.forEach(link => {
      if (incident.get(node.id).has(link)) return;
      const [source, target] = linkEndpoints(link);
      const a = positions.get(source);
      const b = positions.get(target);
      if (!a || !b) return;
      const clearance = segmentDistance(point, a, b);
      if (clearance < worst.clearance) {
        worst = { clearance, node: node.id, edge: `${source} -- ${target}` };
      }
    });
  });
  return worst;
}

// Node-to-edge clearance now lives in tests/layout-invariants.test.mjs, which
// measures the distance to the CURVE Sigma actually draws (curvature is chosen
// per edge) across the whole shape/anchor/budget matrix. A straight-line check
// here would both duplicate and contradict it.

test('every node is placed inside its parent branch, so no edge crosses the middle', async () => {
  const { radialLayout } = await import('../scripts/neighborhood-helpers.mjs');
  const { nodes, links } = sceneFixture({ bands: 12, perBand: 6 });
  const view = getNeighborhood({ nodes, links, anchorId: 'Aaron McRae', maxHops: 4, maxNodes: 200 });
  const positions = radialLayout({
    nodes: view.nodes,
    links: view.links,
    anchorId: 'Aaron McRae',
    depths: view.depths,
    spacing: 110,
  });
  // No membership edge should pass close to the anchor at the centre: that was
  // the symptom of a member being placed on the far side of the graph from its
  // own band.
  const anchor = positions.get('Aaron McRae');
  const incidentToAnchor = new Set();
  view.links.forEach(link => {
    const [source, target] = linkEndpoints(link);
    if (source === 'Aaron McRae' || target === 'Aaron McRae') incidentToAnchor.add(link);
  });
  view.links.forEach(link => {
    if (incidentToAnchor.has(link)) return;
    const [source, target] = linkEndpoints(link);
    const a = positions.get(source);
    const b = positions.get(target);
    if (!a || !b) return;
    assert.ok(
      segmentDistance(anchor, a, b) > 40,
      `${source} -- ${target} passes too close to the anchor`
    );
  });
});

test('framing fits the view when legible and zooms in when it is not', async () => {
  const { framingRatio } = await import('../scripts/neighborhood-helpers.mjs');
  const base = 1.22;
  // A small neighborhood on a desktop: fit it, at the label-headroom ratio.
  assert.equal(
    framingRatio({ extent: 330, viewportWidth: 1440, viewportHeight: 900, baseRatio: base }),
    base
  );
  // The same neighborhood on a phone cannot be fitted legibly, so zoom in.
  const phone = framingRatio({ extent: 330, viewportWidth: 390, viewportHeight: 844, baseRatio: base });
  assert.ok(phone < base, 'a phone should zoom in rather than shrink nodes to fit');
  assert.ok(phone > 0);
  // A big expanded view zooms in further than a small one on the same screen.
  const small = framingRatio({ extent: 400, viewportWidth: 1280, viewportHeight: 620, baseRatio: base });
  const large = framingRatio({ extent: 2000, viewportWidth: 1280, viewportHeight: 620, baseRatio: base });
  assert.ok(large < small);
  // Degenerate inputs fall back to the base ratio rather than dividing by zero.
  assert.equal(framingRatio({}), base);
  assert.equal(framingRatio({ extent: 0, viewportWidth: 800, viewportHeight: 600 }), base);
});

test('landing fit frames the box with breathing room, maximized', async () => {
  const { landingFit } = await import('../scripts/neighborhood-helpers.mjs');
  const base = {
    perPixelX: 0.01, perPixelY: 0.01, currentRatio: 1,
    availW: 800, availH: 400, margin: 0.10,
  };
  // Box 2 wide x 1 tall, centred: both dimensions bind at the same ratio.
  assert.deepEqual(
    landingFit({ minX: -1, maxX: 1, minY: -0.5, maxY: 0.5, ...base }),
    { x: 0, y: 0, ratio: 0.3125 }
  );
  // A tall box: height binds, width gets extra breathing room.
  assert.deepEqual(
    landingFit({ minX: -0.5, maxX: 0.5, minY: -1, maxY: 1, ...base }),
    { x: 0, y: 0, ratio: 0.625 }
  );
  // Labels expand the box on every side and move its centre with it.
  assert.deepEqual(
    landingFit({
      minX: 2, maxX: 6, minY: -1, maxY: 1,
      labelUnitsX: 0.5, labelUnitsY: 0.25,
      perPixelX: 0.01, perPixelY: 0.01, currentRatio: 1,
      availW: 800, availH: 400, margin: 0,
    }),
    { x: 4, y: 0, ratio: 0.625 }
  );
  // Margin shrinks the available band, so the ratio zooms out to compensate.
  assert.equal(
    landingFit({
      minX: 2, maxX: 6, minY: -1, maxY: 1,
      labelUnitsX: 0.5, labelUnitsY: 0.25,
      perPixelX: 0.01, perPixelY: 0.01, currentRatio: 1,
      availW: 800, availH: 400, margin: 0.10,
    }).ratio,
    0.78125
  );
  // Degenerate inputs return null so the caller can fall back.
  assert.equal(landingFit({ minX: 1, maxX: 1, minY: 0, maxY: 1, ...base }), null);
  assert.equal(landingFit({ minX: 0, maxX: 1, minY: 0, maxY: 1, availW: 0, availH: 400 }), null);
  assert.equal(landingFit({ minX: 0, maxX: 1, minY: 0, maxY: 1, ...base, perPixelX: 0 }), null);
});

// --- a link that asks for a band we do not have ------------------------------
//
// A shared link is the main way people arrive, so a stale one -- a band since
// renamed, merged or deleted -- has to be distinguishable from no link at all.
// Both used to land silently on the fallback anchor, which meant the recipient
// opened on a stranger's node with no way to tell they had been sent somewhere.

test('an unknown name in a link is reported, not swallowed', () => {
  const nodes = [{ id: 'Aaron McRae' }, { id: 'Mudhoney' }];
  const r = resolveAnchor({ search: '?anchor=Band+That+Does+Not+Exist', nodes, links: [] });
  assert.equal(r.anchorId, 'Aaron McRae', 'still opens on something rather than nothing');
  assert.equal(r.source, 'fallback');
  assert.equal(r.requestedByLink, 'Band That Does Not Exist',
    'the name the link asked for must survive so the page can say it');
});

test('a link that resolves reports nothing to apologise for', () => {
  const nodes = [{ id: 'Aaron McRae' }, { id: 'Mudhoney' }];
  const r = resolveAnchor({ search: '?anchor=Mudhoney', nodes, links: [] });
  assert.equal(r.anchorId, 'Mudhoney');
  assert.equal(r.source, 'deep-link');
  assert.equal(r.requestedByLink, null);
});

test('no link at all is not treated as a failed one', () => {
  // The distinction that matters: arriving at the bare site must not raise the
  // "we could not find that" prompt at every visitor who typed the domain.
  const nodes = [{ id: 'Aaron McRae' }];
  for (const search of ['', '?', '?anchor=', '?renderer=svg']) {
    const r = resolveAnchor({ search, nodes, links: [] });
    assert.equal(r.requestedByLink, null, `"${search}" should not look like a failed request`);
  }
});

test('a legacy spelling that misses is reported too', () => {
  // ?band= / ?member= / ?node= / ?person= are all still accepted inbound, so a
  // stale link in any of those shapes has to behave the same as ?anchor=.
  const nodes = [{ id: 'Aaron McRae' }];
  const r = resolveAnchor({ search: '?band=Gone+Band', nodes, links: [] });
  assert.equal(r.requestedByLink, 'Gone Band');
});

// ---------------------------------------------------------------------------
// 9. Connected components -- disconnected filtered scenes
// ---------------------------------------------------------------------------
//
// A scene filter narrows the graph to whatever bands share that city, which
// can easily leave two eras (or two cliques) of a scene with no shared
// members at all. getNeighborhood() only ever finds the anchor's own group;
// getConnectedComponents() is what lets the UI notice the others exist.

test('the fixture graph is two components: the main cluster and the orphan band', () => {
  const { nodes, links } = fixture();
  const components = getConnectedComponents(nodes, links);
  assert.equal(components.length, 2);
  const sizes = components.map(c => c.length).sort((a, b) => a - b);
  assert.deepEqual(sizes, [1, 8]);
  const orphanComponent = components.find(c => c.includes('Orphan Band'));
  assert.deepEqual(orphanComponent, ['Orphan Band']);
});

test('a small fully connected graph is a single component', () => {
  const nodes = [{ id: 'X' }, { id: 'Y' }, { id: 'Z' }];
  const links = [{ source: 'X', target: 'Y' }, { source: 'Y', target: 'Z' }];
  const components = getConnectedComponents(nodes, links);
  assert.equal(components.length, 1);
  assert.equal(components[0].length, 3);
});

test('three disjoint groups report as three components, every node accounted for once', () => {
  const nodes = [
    { id: 'A1' }, { id: 'A2' }, { id: 'A3' },
    { id: 'B1' }, { id: 'B2' },
    { id: 'C1' },
  ];
  const links = [
    { source: 'A1', target: 'A2' },
    { source: 'A2', target: 'A3' },
    { source: 'B1', target: 'B2' },
  ];
  const components = getConnectedComponents(nodes, links);
  assert.equal(components.length, 3);
  assert.deepEqual(components.map(c => c.length).sort((a, b) => a - b), [1, 2, 3]);
  assert.deepEqual(components.flat().sort(), nodes.map(n => n.id).sort());
});

test('nodes with no links at all are each their own singleton component', () => {
  const nodes = [{ id: 'Lonely One' }, { id: 'Lonely Two' }];
  const components = getConnectedComponents(nodes, []);
  assert.equal(components.length, 2);
  assert.deepEqual(components.map(c => c.length), [1, 1]);
});

test('accepts a precomputed adjacency map instead of rebuilding one', () => {
  // The Sigma renderer already has one in scope on every setGraph() call, and
  // rebuilding it again for this would be wasted work on a filter change.
  const nodes = [{ id: 'A' }, { id: 'B' }, { id: 'C' }];
  const links = [{ source: 'A', target: 'B' }];
  const adjacency = buildAdjacency(nodes, links);
  const components = getConnectedComponents(nodes, links, adjacency);
  assert.equal(components.length, 2);
});

// ---------------------------------------------------------------------------
// Self-referential memberships must never abort a drawing.
//
// The bug: a solo act whose band name IS the artist's name collapses to a
// single node, because node identity in this graph is the display name. Five
// of them exist in production — Jeremy Enigk, Sir Mix-a-Lot, Ayron Jones,
// Randy Hansen, LL Cool J — and every one of them produced a self-loop.
// Graphology is built with allowSelfLoops: false, so addEdge THREW. The throw
// escaped a forEach, escaped renderView, and escaped the controller's init,
// leaving nodes on screen with only the edges written before the bad one.
// Every constellation within two hops of those five names lost its strings.
// ---------------------------------------------------------------------------

const soloActFixture = () => ({
  // "Jeremy Enigk" is both a band (the solo project) and the person.
  nodes: [
    { id: 'Sunny Day Real Estate', type: 'band' },
    { id: 'Jeremy Enigk', type: 'band' },
    { id: 'Nate Mendel', type: 'person' },
    { id: 'Foo Fighters', type: 'band' },
  ],
  links: [
    { source: 'Sunny Day Real Estate', target: 'Jeremy Enigk' },
    // The poison row: the solo project's membership points back at itself.
    { source: 'Jeremy Enigk', target: 'Jeremy Enigk' },
    { source: 'Sunny Day Real Estate', target: 'Nate Mendel' },
    { source: 'Foo Fighters', target: 'Nate Mendel' },
  ],
});

test('canRenderEdge rejects exactly the four things that cannot be drawn', () => {
  const graph = new Graph({ type: 'undirected', multi: false, allowSelfLoops: false });
  ['a', 'b'].forEach(id => graph.addNode(id));

  assert.equal(canRenderEdge(graph, 'a', 'b'), true, 'a normal link is renderable');
  assert.equal(canRenderEdge(graph, 'a', 'a'), false, 'a self-loop is the production bug');
  assert.equal(canRenderEdge(graph, 'a', 'missing'), false, 'an endpoint outside the view is not renderable');
  assert.equal(canRenderEdge(null, 'a', 'b'), false, 'no graph, nothing to add to');

  graph.addEdge('a', 'b');
  assert.equal(canRenderEdge(graph, 'a', 'b'), false, 'a duplicate would throw on a non-multi graph');
  assert.equal(canRenderEdge(graph, 'b', 'a'), false, 'undirected: reversed is still a duplicate');
});

test('a solo act does not take the whole graph down with it', () => {
  const fixture = soloActFixture();
  let graph;
  assert.doesNotThrow(() => {
    graph = toGraphologyGraph(fixture, Graph);
  }, 'A self-referential membership must be skipped, not thrown on.');

  // The node survives — it is a real band and a real person, and dropping it
  // would silently delete an artist from the map.
  assert.ok(graph.hasNode('Jeremy Enigk'), 'the solo act keeps its node');
  assert.equal(graph.hasEdge('Jeremy Enigk', 'Jeremy Enigk'), false, 'the loop itself is not drawn');
});

test('every other edge in the view survives the poison row', () => {
  // This is the actual regression: not the missing loop, but the 13 strings
  // that vanished with it. The order matters — the bad row sits in the middle,
  // so a throw would take the links after it and leave the ones before.
  const graph = toGraphologyGraph(soloActFixture(), Graph);
  assert.equal(graph.size, 3, 'expected all three real memberships, minus the loop');
  [
    ['Sunny Day Real Estate', 'Jeremy Enigk'],
    ['Sunny Day Real Estate', 'Nate Mendel'],
    ['Foo Fighters', 'Nate Mendel'],
  ].forEach(([a, b]) => {
    assert.ok(graph.hasEdge(a, b), `expected the ${a} - ${b} string to survive`);
  });
});

test('the graph is still built with self-loops forbidden', () => {
  // The alternative fix was allowSelfLoops: true, which would draw a circle
  // from a node to itself. It carries no information a viewer can use, and it
  // would put one on five artists. Skipping the edge is the deliberate choice;
  // this test states it so the constructor option is not "fixed" later.
  assert.match(
    readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'neighborhood-helpers.mjs'), 'utf8'),
    /allowSelfLoops: false/,
    'Self-loops stay forbidden; the writer skips them instead.'
  );
});

test('classifyNode stays fast at full scale and sees links added after load', () => {
  // The homepage classifies every node against every link. It used to filter
  // the whole links list per node (nodes x links): minutes on a phone at
  // ~3,000 bands. Memberships are now indexed once per links array.
  const nodes = [];
  const links = [];
  for (let b = 0; b < 3000; b += 1) {
    nodes.push({ id: `Band ${b}`, type: 'band' });
    for (let m = 0; m < 5; m += 1) {
      const id = `Person ${b}-${m}`;
      nodes.push({ id, type: 'member' });
      links.push({ source: `Band ${b}`, target: id, relation: 'member' });
    }
  }
  const adjacency = buildAdjacency(nodes, links);
  const started = Date.now();
  nodes.forEach(node => classifyNode(node, { adjacency, links }));
  assert.ok(Date.now() - started < 1000, `classified ${nodes.length} nodes in ${Date.now() - started}ms`);

  // index.html pushes a new membership onto master.links after an edit.
  const person = nodes.find(n => n.id === 'Person 0-0');
  assert.notEqual(classifyNode(person, { adjacency, links }), NODE_KINDS.CONSTELLATION);
  links.push({ source: 'Band 1', target: 'Person 0-0', relation: 'member' });
  assert.equal(classifyNode(person, { adjacency, links }), NODE_KINDS.CONSTELLATION);
});

// ---------------------------------------------------------------------------
// Rotating opening constellation — news-cycle v1
// ---------------------------------------------------------------------------
//
// What this locks in:
//
//   1. The opening tier in resolveAnchor: the rotating pick (Blabbermouth
//      highlight cycle, or today's daily-game band) beats the Aaron
//      fallback and loses to a deep link and to a runtime request. An
//      opening name that is not in this graph falls through to the
//      fallback instead of landing on nothing.
//   2. The per-visitor cycle: first load of the day starts at index 0,
//      each later load advances one step, wrapping to the start; a new day
//      starts at 0 again. Garbage or out-of-range stored values read as 0.
//      Missing or broken storage degrades to index 0, never a throw.
//   3. The pick priority: a non-empty highlight list wins over today's
//      daily band_a, which wins over nothing (Aaron fallback). The story
//      travels with a highlight pick and is null otherwise.

function fakeStorage(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => { data.set(key, String(value)); },
  };
}

const HIGHLIGHT_LIST = [
  { name: 'Band Alpha', headline: 'BAND ALPHA ANNOUNCE TOUR', articleUrl: 'https://blabbermouth.net/news/band-alpha-tour' },
  { name: 'Band Beta', headline: 'BAND BETA NEW ALBUM', articleUrl: 'https://blabbermouth.net/news/band-beta-album' },
  { name: 'Band Gamma', headline: 'BAND GAMMA REUNITE', articleUrl: 'https://blabbermouth.net/news/band-gamma-reunion' },
];

test('the rotating opening anchor beats the Aaron fallback', () => {
  const { nodes, links } = fixture();
  const resolved = resolveAnchor({ nodes, links, openingAnchor: 'Band Gamma' });
  assert.equal(resolved.anchorId, 'Band Gamma');
  assert.equal(resolved.source, 'opening');
});

test('the rotating opening anchor loses to a deep link', () => {
  const { nodes, links } = fixture();
  const resolved = resolveAnchor({ search: '?band=Band Alpha', nodes, links, openingAnchor: 'Band Gamma' });
  assert.equal(resolved.anchorId, 'Band Alpha');
  assert.equal(resolved.source, 'deep-link');
});

test('the rotating opening anchor loses to a runtime request', () => {
  const { nodes, links } = fixture();
  const resolved = resolveAnchor({ nodes, links, requested: 'Band Beta', openingAnchor: 'Band Gamma' });
  assert.equal(resolved.anchorId, 'Band Beta');
  assert.equal(resolved.source, 'requested');
});

test('an opening anchor not in the graph falls through to Aaron', () => {
  const { nodes, links } = fixture();
  const resolved = resolveAnchor({ nodes, links, openingAnchor: 'Not In The Tree' });
  assert.equal(resolved.anchorId, 'Aaron McRae');
  assert.equal(resolved.source, 'fallback');
});

test('opening-anchor matching ignores case and stray whitespace', () => {
  const { nodes, links } = fixture();
  const resolved = resolveAnchor({ nodes, links, openingAnchor: '  band   gamma ' });
  assert.equal(resolved.anchorId, 'Band Gamma');
  assert.equal(resolved.source, 'opening');
});

test('a deep link to a missing band still lands on the opening anchor (and reports the miss)', () => {
  const { nodes, links } = fixture();
  const resolved = resolveAnchor({ search: '?band=Not In The Tree', nodes, links, openingAnchor: 'Band Gamma' });
  assert.equal(resolved.anchorId, 'Band Gamma');
  assert.equal(resolved.source, 'opening');
  assert.equal(resolved.requestedByLink, 'Not In The Tree');
});

test('hasDeepLinkAnchor spots every anchor param and nothing else', () => {
  assert.equal(hasDeepLinkAnchor(''), false);
  assert.equal(hasDeepLinkAnchor('?renderer=svg'), false);
  assert.equal(hasDeepLinkAnchor('?foo=bar'), false);
  assert.equal(hasDeepLinkAnchor('?band='), false);
  assert.equal(hasDeepLinkAnchor('?band=  '), false);
  for (const param of ['node', 'band', 'member', 'person', 'anchor']) {
    assert.equal(hasDeepLinkAnchor(`?${param}=Band%20Gamma`), true, `?${param}=`);
  }
});

test('nextHighlightIndex starts at 0, advances, and wraps', () => {
  assert.equal(nextHighlightIndex({ length: 0, lastIndex: null }), -1);
  assert.equal(nextHighlightIndex({ length: 9, lastIndex: null }), 0);
  assert.equal(nextHighlightIndex({ length: 9, lastIndex: 0 }), 1);
  assert.equal(nextHighlightIndex({ length: 9, lastIndex: 8 }), 0);
  assert.equal(nextHighlightIndex({ length: 3, lastIndex: 2 }), 0);
});

test('nextHighlightIndex treats garbage or out-of-range stored values as 0', () => {
  assert.equal(nextHighlightIndex({ length: 3, lastIndex: 99 }), 0);
  assert.equal(nextHighlightIndex({ length: 3, lastIndex: -1 }), 0);
  assert.equal(nextHighlightIndex({ length: 3, lastIndex: 'banana' }), 0);
  assert.equal(nextHighlightIndex({ length: 3, lastIndex: 1.5 }), 0);
});

test('highlightCycleKey is one key per Pacific day', () => {
  assert.equal(highlightCycleKey('2026-12-08'), `${HIGHLIGHT_CYCLE_KEY_PREFIX}2026-12-08`);
  assert.notEqual(highlightCycleKey('2026-12-08'), highlightCycleKey('2026-12-09'));
});

test('pickHighlightItem returns null for an empty list', () => {
  assert.equal(pickHighlightItem([], '2026-12-08', fakeStorage()), null);
  assert.equal(pickHighlightItem(null, '2026-12-08', fakeStorage()), null);
  assert.equal(pickHighlightItem('nope', '2026-12-08', fakeStorage()), null);
});

test('the cycle advances one step per load and wraps', () => {
  const storage = fakeStorage();
  const picks = [];
  for (let i = 0; i < 4; i += 1) {
    picks.push(pickHighlightItem(HIGHLIGHT_LIST, '2026-12-08', storage));
  }
  assert.deepEqual(picks.map((p) => p.index), [0, 1, 2, 0]);
  assert.deepEqual(picks.map((p) => p.item.name), ['Band Alpha', 'Band Beta', 'Band Gamma', 'Band Alpha']);
  assert.equal(storage.data.get('sixdegrees-highlight-cycle:2026-12-08'), '0');
});

test('a new day starts the cycle at index 0 again', () => {
  const storage = fakeStorage();
  pickHighlightItem(HIGHLIGHT_LIST, '2026-12-08', storage);
  pickHighlightItem(HIGHLIGHT_LIST, '2026-12-08', storage);
  const nextDay = pickHighlightItem(HIGHLIGHT_LIST, '2026-12-09', storage);
  assert.equal(nextDay.index, 0);
  assert.equal(nextDay.item.name, 'Band Alpha');
});

test('a garbage stored value reads as index 0', () => {
  const storage = fakeStorage({ 'sixdegrees-highlight-cycle:2026-12-08': 'banana' });
  const picked = pickHighlightItem(HIGHLIGHT_LIST, '2026-12-08', storage);
  assert.equal(picked.index, 0);
});

test('a stored index past a shrunken list reads as index 0', () => {
  const storage = fakeStorage({ 'sixdegrees-highlight-cycle:2026-12-08': '8' });
  const picked = pickHighlightItem(HIGHLIGHT_LIST, '2026-12-08', storage);
  assert.equal(picked.index, 0);
});

test('a missing or broken storage degrades to index 0 without throwing', () => {
  assert.equal(pickHighlightItem(HIGHLIGHT_LIST, '2026-12-08', null).index, 0);
  assert.equal(pickHighlightItem(HIGHLIGHT_LIST, '2026-12-08', undefined).index, 0);
  const broken = {
    getItem: () => { throw new Error('denied'); },
    setItem: () => { throw new Error('denied'); },
  };
  assert.equal(pickHighlightItem(HIGHLIGHT_LIST, '2026-12-08', broken).index, 0);
});

test('resolveOpeningPick prefers the highlight cycle over the daily band', () => {
  const storage = fakeStorage();
  const picked = resolveOpeningPick({
    highlight: HIGHLIGHT_LIST,
    bandAName: 'Band Beta',
    date: '2026-12-08',
    storage,
  });
  assert.equal(picked.anchor, 'Band Alpha');
  assert.equal(picked.source, 'highlight');
  assert.deepEqual(picked.story, HIGHLIGHT_LIST[0]);
});

test('resolveOpeningPick advances the cycle across loads', () => {
  const storage = fakeStorage();
  const first = resolveOpeningPick({ highlight: HIGHLIGHT_LIST, bandAName: 'Band Beta', date: '2026-12-08', storage });
  const second = resolveOpeningPick({ highlight: HIGHLIGHT_LIST, bandAName: 'Band Beta', date: '2026-12-08', storage });
  assert.equal(first.anchor, 'Band Alpha');
  assert.equal(second.anchor, 'Band Beta');
});

test('resolveOpeningPick falls back to the daily band when the list is empty', () => {
  for (const highlight of [[], null, undefined]) {
    const picked = resolveOpeningPick({ highlight, bandAName: 'Band Beta', date: '2026-12-08', storage: fakeStorage() });
    assert.equal(picked.anchor, 'Band Beta');
    assert.equal(picked.source, 'daily');
    assert.equal(picked.story, null);
  }
});

test('resolveOpeningPick returns null when there is no highlight and no daily band', () => {
  assert.equal(resolveOpeningPick({ highlight: null, bandAName: null, date: '2026-12-08', storage: fakeStorage() }), null);
  assert.equal(resolveOpeningPick({ highlight: [], bandAName: '   ', date: '2026-12-08', storage: fakeStorage() }), null);
  assert.equal(resolveOpeningPick({}, ), null);
});
