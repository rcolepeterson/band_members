// Fan (ginkgo leaf) layout tests (fan-layout-v1, Aaron 2026-12-20).
//
// Layer 3 band -> members placement changed from the full 360° polygon
// to a leaf fan: spread capped at min(90°, 28° + 7°/member), opening away
// from the parent thread, staircase radius stepping down, per-hub
// chirality flipped like the label text, members ordered by shared-band
// adjacency. These tests pin that discipline directly on the exported
// helpers and end-to-end through polygonLayout, including crossings on
// fixture graphs shaped like the sandbox bands (shared members, bridge
// hubs, the Finn-style cycle).

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  polygonLayout,
  fanSpread,
  fanVertices,
  fanMemberOrder,
  COMET_CAP,
  wedgeVertices,
  declutterLabels,
  untangleLayout,
} from '../scripts/polygon-layout.mjs';

const SEP = 140;
const DEG = Math.PI / 180;

function angleOf(v) { return Math.atan2(v.y, v.x); }
function radiusOf(v) { return Math.hypot(v.x, v.y); }
function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

test('fan spread caps at 90 degrees and grows 28 + 7 per member', () => {
  assert.equal(fanSpread(1), 0);
  assert.ok(Math.abs(fanSpread(2) - 42 * DEG) < 1e-9);
  assert.ok(Math.abs(fanSpread(5) - 63 * DEG) < 1e-9);
  assert.ok(Math.abs(fanSpread(9) - 90 * DEG) < 1e-9);
  assert.ok(Math.abs(fanSpread(30) - 90 * DEG) < 1e-9);
});

test('non-anchor fan stays inside its spread cap and opens away from parent', () => {
  // Parent west of the band -> fan opens east (direction 0).
  for (const n of [2, 3, 5, 7, 12]) {
    const vs = fanVertices(n, SEP, 0);
    const cap = fanSpread(n) / 2;
    for (const v of vs) {
      assert.ok(Math.abs(angleDiff(angleOf(v), 0)) <= cap + 1e-9,
        `n=${n} member outside fan cap`);
      assert.ok(v.x > 0, `n=${n} fan must open away from parent (east)`);
    }
  }
  // Parent north-east -> fan opens south-west.
  const dir = Math.PI * 0.75;
  for (const v of fanVertices(6, SEP, dir)) {
    assert.ok(Math.abs(angleDiff(angleOf(v), dir)) <= fanSpread(6) / 2 + 1e-9);
  }
});

test('staircase radius is monotonic with rank (step-down read)', () => {
  for (const dir of [0, Math.PI / 4, Math.PI / 2, Math.PI, -Math.PI / 3]) {
    const vs = fanVertices(8, SEP, dir, { weights: [3, 1, 2, 1, 1, 4, 1, 1] });
    for (let i = 1; i < vs.length; i++) {
      assert.ok(radiusOf(vs[i]) > radiusOf(vs[i - 1]),
        `dir=${dir} rank ${i} radius must exceed rank ${i - 1}`);
    }
  }
});

test('per-hub chirality: NW/SE fans mirror NE/SW fans', () => {
  // NE opening (dir -45° in screen coords, y down): base sweep, angles
  // decrease along the member sequence.
  const ne = fanVertices(6, SEP, -Math.PI / 4);
  const neAngles = ne.map(angleOf);
  for (let i = 1; i < neAngles.length; i++) {
    assert.ok(angleDiff(neAngles[i], neAngles[i - 1]) < 0, 'NE fan sweeps one way');
  }
  // SE opening (dir +45°): mirrored sweep, angles increase.
  const se = fanVertices(6, SEP, Math.PI / 4);
  const seAngles = se.map(angleOf);
  for (let i = 1; i < seAngles.length; i++) {
    assert.ok(angleDiff(seAngles[i], seAngles[i - 1]) > 0, 'SE fan sweeps the mirrored way');
  }
  // NW opening (dir 225°/-135°): mirrored like SE.
  const nw = fanVertices(6, SEP, -3 * Math.PI / 4);
  const nwAngles = nw.map(angleOf);
  for (let i = 1; i < nwAngles.length; i++) {
    assert.ok(angleDiff(nwAngles[i], nwAngles[i - 1]) > 0, 'NW fan mirrors');
  }
  // SW opening (dir 135°): base sweep like NE.
  const sw = fanVertices(6, SEP, 3 * Math.PI / 4);
  const swAngles = sw.map(angleOf);
  for (let i = 1; i < swAngles.length; i++) {
    assert.ok(angleDiff(swAngles[i], swAngles[i - 1]) < 0, 'SW fan keeps base sweep');
  }
  // Either way the staircase grows along the sweep, so read against the
  // sweep (the label-stack direction) it steps down.
  for (const vs of [ne, se, nw, sw]) {
    for (let i = 1; i < vs.length; i++) assert.ok(radiusOf(vs[i]) > radiusOf(vs[i - 1]));
  }
});

test('anchor band keeps a full weighted spread (no comet)', () => {
  const vs = fanVertices(6, SEP, -Math.PI / 2, { anchor: true, weights: [4, 1, 1, 1, 1, 1] });
  const angles = vs.map(angleOf).sort((a, b) => a - b);
  // Members reach all around the anchor: max angular gap well under 180°.
  let maxGap = 0;
  for (let i = 0; i < angles.length; i++) {
    const next = angles[(i + 1) % angles.length] + (i === angles.length - 1 ? Math.PI * 2 : 0);
    maxGap = Math.max(maxGap, next - angles[i]);
  }
  assert.ok(maxGap < Math.PI, `anchor spread leaves a comet gap of ${maxGap / DEG}°`);
});

test('fan member order puts shared-band members adjacent', () => {
  // A-B share a band, C-D share a band, no other sharing.
  const shared = (a, b) => (
    (['A', 'B'].includes(a) && ['A', 'B'].includes(b)) ||
    (['C', 'D'].includes(a) && ['C', 'D'].includes(b)) ? 1 : 0
  );
  const order = fanMemberOrder(['D', 'B', 'E', 'A', 'C'], shared);
  const pos = id => order.indexOf(id);
  assert.equal(Math.abs(pos('A') - pos('B')), 1, 'A and B adjacent');
  assert.equal(Math.abs(pos('C') - pos('D')), 1, 'C and D adjacent');
  // Deterministic under shuffled input.
  assert.deepEqual(fanMemberOrder(['C', 'A', 'E', 'B', 'D'], shared), order);
});

test('fan member order handles large fans deterministically', () => {
  const ids = Array.from({ length: 20 }, (_, i) => `M${String(i).padStart(2, '0')}`);
  const shared = (a, b) => (Math.abs(Number(a.slice(1)) - Number(b.slice(1))) === 1 ? 1 : 0);
  const order = fanMemberOrder([...ids].reverse(), shared);
  assert.equal(order.length, 20);
  assert.deepEqual([...order].sort(), ids);
  assert.deepEqual(fanMemberOrder(ids, shared), order);
});

// --- End-to-end through polygonLayout -------------------------------------

function crossings(positions, links) {
  let cr = 0;
  for (let i = 0; i < links.length; i++) {
    for (let j = i + 1; j < links.length; j++) {
      const a = links[i], b = links[j];
      if (a.source === b.source || a.source === b.target ||
          a.target === b.source || a.target === b.target) continue;
      const p1 = positions.get(a.source), p2 = positions.get(a.target);
      const p3 = positions.get(b.source), p4 = positions.get(b.target);
      if (!p1 || !p2 || !p3 || !p4) continue;
      const d = (p4.y - p3.y) * (p2.x - p1.x) - (p4.x - p3.x) * (p2.y - p1.y);
      if (Math.abs(d) < 1e-9) continue;
      const ua = ((p4.x - p3.x) * (p1.y - p3.y) - (p4.y - p3.y) * (p1.x - p3.x)) / d;
      const ub = ((p2.x - p1.x) * (p1.y - p3.y) - (p2.y - p1.y) * (p1.x - p3.x)) / d;
      if (ua > 0.01 && ua < 0.99 && ub > 0.01 && ub < 0.99) cr++;
    }
  }
  return cr;
}

function graph(bands) {
  const nodes = [], links = [], seen = new Set();
  for (const [band, members] of Object.entries(bands)) {
    if (!seen.has(band)) { nodes.push({ id: band, type: 'band' }); seen.add(band); }
    for (const m of members) {
      if (!seen.has(m)) { nodes.push({ id: m, type: 'person' }); seen.add(m); }
      links.push({ source: band, target: m });
    }
  }
  return { nodes, links };
}

const FIXTURES = {
  // Finn-style cycle: three shared members across three bands (K3,3 core)
  // plus leaves — the Crowded House shape. Pure crossing floor is 2.
  finn: {
    anchor: 'AnchorBand',
    bands: {
      AnchorBand: ['Neil', 'Tim', 'Nick', 'Mark', 'Paul'],
      SplitEnz: ['Neil', 'Tim', 'Noel', 'Eddie', 'Mal'],
      SplitEndz: ['Neil', 'Tim', 'Noel'],
      ThaNineez: ['Neil', 'Tim', 'Noel'],
      FinnBrothers: ['Neil', 'Tim'],
      SoloNeil: ['Neil', 'Liam'],
    },
    maxCrossings: 4,
  },
  // Bridge hubs: two members each carrying several bands (Journey shape).
  bridges: {
    anchor: 'AnchorBand',
    bands: {
      AnchorBand: ['Neal', 'Deen', 'Gregg', 'Ross', 'Arnel'],
      Santana: ['Neal', 'Gregg', 'Carlos', 'Jose'],
      BadEnglish: ['Deen', 'Neal', 'John', 'Ricky'],
      Hardline: ['Deen', 'Johnny', 'Joey'],
      TheStorm: ['Gregg', 'Ross', 'Kevin'],
    },
    maxCrossings: 2,
  },
  // Plain tree of bands sharing single members (DragonForce shape).
  tree: {
    anchor: 'AnchorBand',
    bands: {
      AnchorBand: ['Herman', 'Sam', 'Alissa', 'ZP', 'Frederic'],
      ArchEnemy: ['Alissa', 'Michael', 'Jeff', 'Daniel'],
      SkidRow: ['ZP', 'Dave', 'Rachel', 'Scotti'],
      Kreator: ['Frederic', 'Mille', 'Sami', 'Ventor'],
    },
    maxCrossings: 0,
  },
};

for (const [name, fx] of Object.entries(FIXTURES)) {
  test(`fan layout crossings on ${name} fixture <= ${fx.maxCrossings}`, () => {
    const { nodes, links } = graph(fx.bands);
    const positions = polygonLayout({
      nodes, links, anchorId: fx.anchor, minSeparation: SEP, hops: 3,
    });
    assert.equal(positions.size, nodes.length, 'every node placed');
    const cr = crossings(positions, links);
    assert.ok(cr <= fx.maxCrossings, `${name}: ${cr} crossings > ${fx.maxCrossings}`);
  });

  test(`fan layout deterministic and order-independent on ${name}`, () => {
    const { nodes, links } = graph(fx.bands);
    const a = polygonLayout({ nodes, links, anchorId: fx.anchor, minSeparation: SEP, hops: 3 });
    const b = polygonLayout({
      nodes: [...nodes].reverse(), links: [...links].reverse(),
      anchorId: fx.anchor, minSeparation: SEP, hops: 3,
    });
    for (const id of a.keys()) {
      assert.ok(Math.abs(a.get(id).x - b.get(id).x) < 1e-9, `${id} x differs`);
      assert.ok(Math.abs(a.get(id).y - b.get(id).y) < 1e-9, `${id} y differs`);
    }
  });
}

test('sole-band person anchor: fan opens away, anchor clear of edges', () => {
  for (const n of [2, 3, 4, 5, 6, 7]) {
    const nodes = [{ id: 'Anchor', type: 'person' }, { id: 'Band', type: 'band' }];
    const links = [{ source: 'Band', target: 'Anchor' }];
    for (let i = 0; i < n; i++) {
      nodes.push({ id: `M${i}`, type: 'person' });
      links.push({ source: 'Band', target: `M${i}` });
    }
    const positions = polygonLayout({ nodes, links, anchorId: 'Anchor', minSeparation: SEP, hops: 2 });
    const anchor = positions.get('Anchor');
    // No member edge passes through the anchor point.
    for (let i = 0; i < n; i++) {
      const band = positions.get('Band'), m = positions.get(`M${i}`);
      const dx = m.x - band.x, dy = m.y - band.y;
      const lenSq = dx * dx + dy * dy;
      let t = lenSq ? ((anchor.x - band.x) * dx + (anchor.y - band.y) * dy) / lenSq : 0;
      t = Math.max(0, Math.min(1, t));
      const dist = Math.hypot(anchor.x - (band.x + t * dx), anchor.y - (band.y + t * dy));
      assert.ok(dist > SEP * 0.25, `n=${n} M${i} edge passes ${dist} from anchor`);
    }
  }
});

test('comet-cap: staircase offset is bounded, small fans barely move', () => {
  const vs = fanVertices(30, SEP, 0);
  const radii = vs.map(radiusOf);
  // Bounded: rank 29 radius stays under base + asymptote + floor tail,
  // far below the old linear stair (base + 29 * SEP * 0.9).
  const oldLinear = SEP * 3.0 + 29 * SEP * 0.9;
  assert.ok(radii[29] < oldLinear * 0.45,
    `rank 29 radius ${radii[29]} must be comet-capped vs old ${oldLinear}`);
  // Still strictly monotonic (step-down read preserved).
  for (let i = 1; i < radii.length; i++) assert.ok(radii[i] > radii[i - 1]);
  // First steps keep most of the old step-down spacing.
  assert.ok(radii[1] - radii[0] > SEP * 0.5, 'first step keeps step-down look');
  assert.equal(COMET_CAP, 3);
});

test('comet-cap scope: person-anchor only, band views keep linear stair', () => {
  // Same graph, two anchors: band anchor fan radii follow the old linear
  // staircase exactly (fanVertices cometCap Infinity == pre-cap formula);
  // person anchor compresses.
  const linear = fanVertices(12, SEP, 0, { cometCap: Infinity }).map(radiusOf);
  for (let i = 0; i < 12; i++) {
    const expected = Math.max(SEP * 3.0 + i * SEP * 0.9, (i ? linear[i - 1] : 0) + (i ? SEP * 0.35 : 0));
    assert.ok(Math.abs(linear[i] - expected) < 1e-9, `linear rank ${i}`);
  }
  const capped = fanVertices(12, SEP, 0).map(radiusOf);
  assert.ok(capped[11] < linear[11] * 0.6, 'person fan tail compresses');
  // End-to-end: band-anchored fixture positions unchanged in shape --
  // anchor band members keep linear radii ordering/spacing via polygonLayout
  // is covered by fixture crossing tests; person anchor differs.
  const g = graph({
    BandA: ['Anchor', 'M1', 'M2', 'M3', 'M4', 'M5', 'M6', 'M7', 'M8'],
    BandB: ['Anchor', 'N1', 'N2', 'N3', 'N4', 'N5', 'N6', 'N7', 'N8'],
  });
  const personPos = polygonLayout({ ...g, anchorId: 'Anchor', minSeparation: SEP, hops: 2 });
  const extent = pos => Math.max(...[...pos.values()].map(p => Math.hypot(p.x, p.y)));
  assert.ok(extent(personPos) > 0);
});


// Wedge subtrees (2026-12-26, Aaron hand-placed-8 lessons whole-graph):
// member's other bands on a staircase arc inside the member's sector.
test('wedge vertices stay inside sector, staircase radius monotonic', () => {
  const sector = 120 * DEG;
  const vs = wedgeVertices(8, SEP, Math.PI, { sectorWidth: sector });
  for (const v of vs) {
    assert.ok(Math.abs(angleDiff(angleOf(v), Math.PI)) <= sector / 2 + 1e-9,
      'band inside wedge sector (shared boundary)');
  }
  const radii = vs.map(radiusOf);
  for (let i = 1; i < radii.length; i++) assert.ok(radii[i] > radii[i - 1], 'staircase steps out');
  for (let i = 1; i < vs.length; i++) {
    const d = Math.hypot(vs[i].x - vs[i - 1].x, vs[i].y - vs[i - 1].y);
    assert.ok(d >= SEP * 1.2, `adjacent wedge chord ${d}`);
  }
});

test('declutter resolves label overlap without moving anchor', () => {
  const nodes = [
    { id: 'Anchor Band', name: 'Anchor Band', type: 'band' },
    { id: 'Long Member Name One', name: 'Long Member Name One', type: 'person' },
    { id: 'Long Member Name Two', name: 'Long Member Name Two', type: 'person' },
    { id: 'Far', name: 'Far', type: 'person' },
  ];
  const links = [
    { source: 'Anchor Band', target: 'Long Member Name One' },
    { source: 'Anchor Band', target: 'Long Member Name Two' },
    { source: 'Anchor Band', target: 'Far' },
  ];
  const positions = new Map([
    ['Anchor Band', { x: 0, y: 0 }],
    ['Long Member Name One', { x: 600, y: 0 }],
    ['Long Member Name Two', { x: 610, y: 8 }],
    ['Far', { x: -900, y: 700 }],
  ]);
  declutterLabels(positions, nodes, links, 'Anchor Band', SEP);
  assert.deepEqual(positions.get('Anchor Band'), { x: 0, y: 0 });
  const a = positions.get('Long Member Name One'), b = positions.get('Long Member Name Two');
  assert.ok(Math.abs(a.y - b.y) > 20, `labels separated vertically (${a.y}, ${b.y})`);
});


// Untangle pass (wedge-subtree v2, 2026-12-26): Aaron hand-placed
// Strapping Young Lad 3deg from 43 crossings to 5 in the sandbox; the
// annealer generalizes his whole-constellation moves (subtree rotation,
// same-layer swap, fan flip, barycenter pull, radius stratify).
test('untangle rearranges a tangled shared-middle constellation', () => {
  // SYL shape: four anchor members, bands shared across members in the
  // middle, leaf fans sharing members between adjacent bands.
  const bands = {
    AnchorBand: ['Gene', 'Jed', 'Byron', 'Devin'],
    Tenet: ['Gene', 'Jed', 'Byron', 'Glen', 'Steve'],
    Zimmers: ['Gene', 'Jed', 'Byron', 'Chris', 'Wheeler'],
    Fear: ['Gene', 'Byron', 'Dino', 'Burton', 'Raymond'],
    Death: ['Gene', 'Scott', 'DiGiorgio', 'Sean', 'Paul'],
    DeathToAll: ['Gene', 'Scott', 'DiGiorgio', 'Sean', 'Max'],
    Scar: ['Jed', 'Joey', 'Henry', 'Kris'],
    Vimic: ['Jed', 'Joey', 'Kalen', 'Matthew'],
    City: ['Byron', 'Burton', 'Ian', 'Bob'],
    Ayreon: ['Devin', 'Arjen', 'James', 'Ed'],
    Vai: ['Devin', 'Bozzio', 'Stevens'],
  };
  const g = graph(bands);
  const pos = polygonLayout({ ...g, anchorId: 'AnchorBand', minSeparation: SEP, hops: 3 });
  const cr = crossings(pos, g.links);
  assert.ok(cr <= 3, `untangled crossings ${cr} (Aaron hand target: 5 on live SYL)`);
  assert.deepEqual(pos.get('AnchorBand'), { x: 0, y: 0 }, 'anchor never moves');
  // Deterministic: same input, same constellation.
  const pos2 = polygonLayout({ ...g, anchorId: 'AnchorBand', minSeparation: SEP, hops: 3 });
  assert.deepEqual([...pos2.entries()], [...pos.entries()]);
});

test('untangle leaves a clean constellation untouched', () => {
  const g = graph({
    AnchorBand: ['A', 'B', 'C', 'D'],
    BandA: ['A', 'A1', 'A2'],
    BandB: ['B', 'B1', 'B2'],
    BandC: ['C', 'C1', 'C2'],
    BandD: ['D', 'D1', 'D2'],
  });
  const pos = polygonLayout({ ...g, anchorId: 'AnchorBand', minSeparation: SEP, hops: 3 });
  const before = new Map([...pos].map(([k, v]) => [k, { ...v }]));
  const reduced = untangleLayout(pos, g.nodes, g.links, 'AnchorBand', SEP);
  assert.equal(reduced, 0);
  assert.deepEqual([...pos.entries()], [...before.entries()]);
});

// Hard budget (fast-layout-v1, Aaron 2026-12-26: max 5s load): a large
// tangled view must return a complete valid layout inside its budget
// instead of blocking on refine/untangle (SYL 3deg was 8.1s local, 30s+
// governor sync compute, degree pill showing a view that never landed).
test('polygonLayout honors its hard time budget on a large tangled view', () => {
  const bands = { AnchorBand: [] };
  for (let m = 0; m < 6; m++) bands.AnchorBand.push('Member' + m);
  for (let b = 0; b < 18; b++) {
    bands['Band' + b] = ['Member' + (b % 6), 'Member' + ((b + 1) % 6),
      'Leaf' + b + 'a', 'Leaf' + b + 'b', 'Leaf' + ((b + 7) % 18) + 'a'];
  }
  const g = graph(bands);
  const t0 = Date.now();
  const pos = polygonLayout({ ...g, anchorId: 'AnchorBand', minSeparation: SEP, hops: 3, budgetMs: 900 });
  const ms = Date.now() - t0;
  assert.equal(pos.size, g.nodes.length, 'every node placed');
  assert.ok(ms < 2500, `layout returned in ${ms}ms (budget 900ms, placement overhead allowed)`);
});
