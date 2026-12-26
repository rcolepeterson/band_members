// Graph fixes v1 (Aaron, 2026-12-19, DragonForce Expand report):
//   1. Famous duplicate keeps the plain name (prominence, not earliest).
//   2. A band opens with its card up.
//   3. Labels are click targets.
//   4. Labels dodge threads instead of printing under them.
//
// Server prominence runs the real _graph_view.mjs; client prominence runs
// normalizeNeonToRows extracted from graph/index.html by brace-matching,
// so the two hand-synced rules are pinned to the same answer. Label
// placement is pure helper geometry. Opening-card / label-click wiring is
// pinned by source assertions, same as sigma-explorer-wiring.test.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { buildMasterFromPayload, buildViewFromPayload } from '../netlify/functions/_graph_view.mjs';
import {
  chooseLabelPlacement,
  segmentIntersectsBox,
  resolveAnchor,
} from '../scripts/neighborhood-helpers.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const html = fs.readFileSync(path.join(root, 'graph/index.html'), 'utf8');
const explorer = fs.readFileSync(path.join(root, 'scripts/sigma-explorer.mjs'), 'utf8');

function extract(name) {
  const start = html.indexOf('function ' + name + '(');
  assert.ok(start >= 0, `function ${name} not found in index.html`);
  let depth = 0;
  let j = html.indexOf('{', start);
  for (; j < html.length; j++) {
    if (html[j] === '{') depth++;
    else if (html[j] === '}') { depth--; if (depth === 0) { j++; break; } }
  }
  return html.slice(start, j);
}

function extractConst(name) {
  const start = html.indexOf(`const ${name} = `);
  assert.ok(start >= 0, `const ${name} not found in index.html`);
  return html.slice(start, html.indexOf(';', start) + 1);
}

const clientFactory = new Function(
  [
    extract('normalizeIdentityKey'),
    extract('citiesMatch'),
    extract('normalizeLocationField'),
    extract('normalizeState'),
    extract('normalizeCountry'),
    extract('locationLabel'),
    extract('disambiguatedBandId'),
    extract('normalizeKey'),
    extractConst('PERSON_ID_SUFFIX'),
    extract('assignPersonNodeIds'),
    extract('normalizeNeonToRows'),
  ].join('\n') + '\n; return { normalizeNeonToRows };'
);
const { normalizeNeonToRows } = clientFactory();

// The Skid Row shape: Aberdeen created first with 3 chairs, Tom's River
// later with 22 chairs and official links, Dublin with 6.
function skidFixture() {
  const bands = [
    { id: 'skid-ab', name: 'Skid Row', city: 'Aberdeen', state: 'WA', country: 'USA', genre: 'Rock', created_at: '2026-07-16' },
    { id: 'skid-nj', name: 'Skid Row', city: "Tom's River", state: 'NJ', country: 'USA', genre: 'Metal', created_at: '2026-09-21' },
    { id: 'skid-dub', name: 'Skid Row', city: 'Dublin', state: '', country: 'IRL', genre: 'Rock', created_at: '2026-10-28' },
  ];
  const members = [];
  const memberships = [];
  const addChairs = (bandId, count, prefix) => {
    for (let i = 0; i < count; i++) {
      members.push({ id: `${prefix}${i}`, name: `${prefix} Member ${i}` });
      memberships.push({ id: `ms-${prefix}${i}`, band_id: bandId, member_id: `${prefix}${i}`, weight: 1, relation: 'member_of', tenure: '' });
    }
  };
  addChairs('skid-ab', 3, 'ab');
  addChairs('skid-nj', 22, 'nj');
  addChairs('skid-dub', 6, 'dub');
  const band_links = [
    { band_id: 'skid-nj', platform: 'spotify', url: 'https://example.invalid/nj' },
    { band_id: 'skid-nj', platform: 'instagram', url: 'https://example.invalid/nj2' },
  ];
  return { bands, members, memberships, band_links };
}

test('prominence: the famous twin keeps the plain name on the server', () => {
  const master = buildMasterFromPayload(skidFixture());
  const byUuid = new Map(master.nodes.filter(n => n.type === 'band').map(n => [n.uuid, n.id]));
  assert.equal(byUuid.get('skid-nj'), 'Skid Row', "Tom's River reads plain");
  assert.equal(byUuid.get('skid-ab'), 'Skid Row — Aberdeen, WA');
  assert.equal(byUuid.get('skid-dub'), 'Skid Row — Dublin, IRL');
});

test('prominence: client normalizeNeonToRows mints the identical ids', () => {
  const rows = normalizeNeonToRows(skidFixture());
  const sources = new Set(rows.map(r => r.source));
  assert.ok(sources.has('Skid Row'));
  assert.ok(sources.has('Skid Row — Aberdeen, WA'));
  assert.ok(sources.has('Skid Row — Dublin, IRL'));
  assert.ok(!sources.has("Skid Row — Tom's River, NJ"), 'the famous twin carries no city');
  // The NJ rows are the plain-named ones: 22 of them.
  assert.equal(rows.filter(r => r.source === 'Skid Row').length, 22);
});

test('prominence tie: earliest-created cluster keeps the plain name', () => {
  const fixture = skidFixture();
  // Equalize: strip NJ/Dublin chairs down by removing memberships is
  // messy; instead build two equal twins directly.
  const equal = {
    bands: [
      { id: 'e1', name: 'Echo', city: 'Seattle', state: 'WA', country: 'USA', created_at: '2020-01-01' },
      { id: 'e2', name: 'Echo', city: 'Portland', state: 'OR', country: 'USA', created_at: '2020-01-02' },
    ],
    members: [{ id: 'm1', name: 'Ann' }, { id: 'm2', name: 'Bob' }],
    memberships: [
      { id: 'x1', band_id: 'e1', member_id: 'm1', weight: 1 },
      { id: 'x2', band_id: 'e2', member_id: 'm2', weight: 1 },
    ],
    band_links: [],
  };
  const master = buildMasterFromPayload(equal);
  const ids = new Set(master.nodes.map(n => n.id));
  assert.ok(ids.has('Echo'), 'earliest wins the tie');
  assert.ok(ids.has('Echo — Portland, OR'));
  assert.ok(fixture.bands.length === 3);
});

test('old city-suffixed links still land on the band they named', () => {
  const view = buildViewFromPayload(skidFixture(), {
    anchor: "Skid Row — Tom's River, NJ", hops: 1, maxNodes: 100, satelliteCap: 30, minSeparation: 140,
  });
  assert.equal(view.anchor, 'Skid Row', 'suffixed NJ link resolves to the now-plain band');
  const aberdeen = buildViewFromPayload(skidFixture(), {
    anchor: 'Skid Row — Aberdeen, WA', hops: 1, maxNodes: 100, satelliteCap: 30, minSeparation: 140,
  });
  assert.equal(aberdeen.anchor, 'Skid Row — Aberdeen, WA');
  // Client resolver alias, same rule.
  const nodes = [
    { id: 'Skid Row', name: 'Skid Row', type: 'band', city: "Tom's River", state: 'NJ', country: 'USA' },
    { id: 'Skid Row — Aberdeen, WA', name: 'Skid Row', type: 'band', city: 'Aberdeen', state: 'WA', country: 'USA' },
  ];
  const resolved = resolveAnchor({ search: "?anchor=Skid%20Row%20%E2%80%94%20Tom's%20River%2C%20NJ", nodes, links: [] });
  assert.equal(resolved.anchorId, 'Skid Row');
});

// --- label placement -------------------------------------------------------

const measureText = text => ({ width: text.length * 6 });

test('segmentIntersectsBox: through, grazing, and clear', () => {
  const box = { left: 100, right: 200, top: 90, bottom: 110 };
  assert.equal(segmentIntersectsBox({ x1: 0, y1: 100, x2: 300, y2: 100 }, box), true);
  assert.equal(segmentIntersectsBox({ x1: 0, y1: 89, x2: 300, y2: 89 }, box), true, 'grazing counts');
  assert.equal(segmentIntersectsBox({ x1: 0, y1: 50, x2: 300, y2: 50 }, box), false);
  assert.equal(segmentIntersectsBox({ x1: 150, y1: 0, x2: 150, y2: 80 }, box), false, 'stops short');
});

test('chooseLabelPlacement: no thread, label keeps its outward spot', () => {
  const placement = chooseLabelPlacement({
    x: 500, y: 200, nodeSize: 8, label: 'Kreator', hubX: 300,
    labelSize: 12, measureText, segments: [], placedBoxes: [],
  });
  assert.equal(placement.side, 'right');
  assert.equal(placement.offsetY, 0);
  assert.equal(placement.threadHits, 0);
});

test('chooseLabelPlacement: thread through the outward side flips the label', () => {
  // Node right of hub (label prefers right); a horizontal thread runs
  // right through where the right-side label would print.
  const placement = chooseLabelPlacement({
    x: 500, y: 200, nodeSize: 8, label: 'Kreator', hubX: 300,
    labelSize: 12, measureText,
    segments: [{ x1: 500, y1: 200, x2: 900, y2: 200 }],
    placedBoxes: [],
  });
  assert.equal(placement.side, 'left');
  assert.equal(placement.offsetY, 0);
  assert.equal(placement.threadHits, 0);
});

test('chooseLabelPlacement: threads both sides dodge one line', () => {
  const placement = chooseLabelPlacement({
    x: 500, y: 200, nodeSize: 8, label: 'Arch Enemy', hubX: 300,
    labelSize: 12, measureText,
    segments: [
      { x1: 500, y1: 200, x2: 900, y2: 200 },
      { x1: 500, y1: 200, x2: 100, y2: 200 },
    ],
    placedBoxes: [],
  });
  assert.equal(placement.threadHits, 0);
  assert.notEqual(placement.offsetY, 0, 'dodged vertically');
});

test('chooseLabelPlacement: edge label flips inside viewport (Tarja clip)', () => {
  // Node near left edge, label prefers left and would clip; viewport
  // penalty flips it right even with a thread through the right side.
  const placement = chooseLabelPlacement({
    x: 60, y: 200, nodeSize: 6, label: 'Tarja Turunen', hubX: 300,
    labelSize: 14, measureText,
    segments: [{ x1: 60, y1: 200, x2: 390, y2: 200 }],
    placedBoxes: [], viewport: { width: 390, height: 844 },
  });
  assert.equal(placement.side, 'right');
  assert.ok(placement.box.left >= 0 && placement.box.right <= 390);
  assert.equal(placement.overflow, 0);
});

test('band priority: anchor, bands, then members; fit reserves band labels', () => {
  assert.match(explorer, /const tier = c => c\.id === state\.anchorId \? 0 : c\.entityType === 'band' \? 1 : 2;/);
  assert.match(explorer, /if \(n\.entityType !== 'band' && n\.id !== state\.anchorId\) continue;/);
  assert.match(explorer, /viewport: \{ width: originBox\.width, height: originBox\.height \}/);
  assert.match(explorer, /offscreen && candidate\.entityType !== 'band'/);
});

// --- wiring ----------------------------------------------------------------

test('opening card: card auto-opens on landing; reset/travel still open anchor card', () => {
  assert.match(explorer, /function openAnchorCardIfBand\(id\)/);
  // Person anchors (the rotating Blabbermouth opening pick names people:
  // Mike Ness, Joey Tempest) open their dominant band's card, never their
  // own -- Aaron, 2026-12-20, after two refreshes landed cardless.
  assert.match(explorer, /viewGraph\.forEachNeighbor\(id, neighbor => \{/);
  assert.match(explorer, /getNodeAttribute\(neighbor, 'entityType'\) !== 'band'\) return;/,
    'only band neighbours are card candidates');
  assert.match(explorer, /const degree = viewGraph\.degree\(neighbor\);/,
    'dominant band wins by threads on screen');
  assert.match(explorer, /highlightFrom\(best\);/);
  assert.match(explorer, /state\.openingCardPending = true; \/\/ landing: opening band card auto-opens/);
  assert.match(explorer, /if \(state\.openingCardPending\) \{[\s\S]{0,200}?openAnchorCardIfBand\(anchorId\);/,
    'governor boot opens the card in setGovernorView');
  assert.doesNotMatch(explorer, /openAnchorCardIfBand\(resolved\.anchorId\);/,
    'local first paint opens via openingCardPending, not a direct call');
  assert.match(explorer, /if \(!state\.governor\) openAnchorCardIfBand\(home\);/,
    'Reset reopens the opening band card');
});

test('label click target: findNodeNear falls through dot to label box', () => {
  const findNodeNear = explorer.slice(
    explorer.indexOf('function findNodeNear('),
    explorer.indexOf('function startDrag(')
  );
  assert.match(findNodeNear, /if \(closest\) return closest;/, 'dot hits win');
  assert.match(findNodeNear, /state\.labelBlocked\.has\(nodeId\)/, 'hidden labels are not targets');
  assert.match(findNodeNear, /labelSide: labelSideFor\(nodeId\)/);
  assert.match(findNodeNear, /labelOffsetY: labelOffsetYFor\(nodeId\)/);
  assert.match(explorer, /findNodeNear\(graphPos\.x, graphPos\.y, e\.pointerType, \{/,
    'pointerdown passes the viewport point');
});

test('label placement is shared by draw, hover, blocker and hit test', () => {
  assert.match(explorer, /chooseLabelPlacement\(\{/);
  const offsetUses = explorer.match(/labelOffsetY: labelOffsetYFor\(/g) || [];
  assert.ok(offsetUses.length >= 4, `draw/hover/blocker/hit share the placement, got ${offsetUses.length}`);
});

test('chooseLabelPlacement: overlap outweighs thread (SYL 3deg cull)', () => {
  // Placed label covers the preferred spot; a thread crosses the other
  // side. Old thread-heaviest score kept the overlapped spot and the
  // blocker culled the name. Now it flips across the thread instead.
  const placed = [{ left: 511, right: 600, top: 190, bottom: 210 }];
  const placement = chooseLabelPlacement({
    x: 500, y: 200, nodeSize: 8, label: 'Gene Hoglan', hubX: 300,
    labelSize: 12, measureText,
    segments: [{ x1: 500, y1: 200, x2: 100, y2: 200 }],
    placedBoxes: placed,
  });
  const overlap = Math.max(0, Math.min(placement.box.right, 600) - Math.max(placement.box.left, 511))
    * Math.max(0, Math.min(placement.box.bottom, 210) - Math.max(placement.box.top, 190));
  assert.equal(overlap, 0, 'label does not sit on the placed label');
});

test('chooseLabelPlacement: two-line dodge escapes a packed fan', () => {
  // Placed labels block node height and one line both ways; two lines
  // up/down is clear and must be reachable.
  const placed = [
    { left: 400, right: 700, top: 180, bottom: 220 },
  ];
  const placement = chooseLabelPlacement({
    x: 500, y: 200, nodeSize: 8, label: 'Fear Factory', hubX: 300,
    labelSize: 12, measureText, segments: [], placedBoxes: placed,
  });
  assert.ok(Math.abs(placement.offsetY) >= 34, `dodged two lines, got ${placement.offsetY}`);
});
