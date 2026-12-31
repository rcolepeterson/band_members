// Polygon invariants for the gated sole-band seed (sole-band-layout-v1).
//
// The radial helper in layout-invariants.test.mjs never exercised the
// production polygon solver, which is how this shipped: a person anchor
// with one visible band and an odd number of other members was pushed
// onto a member's edge, scoring zero crossings the whole time (a node on
// a line is not a crossing). These tests run polygonLayout itself.
//
// FAN LAYOUT v1 (2026-12-20): the leaf fan opens away from the anchor, so
// the sole-band shape is now clear at EVERY hop count — the old fixture
// premise (hops=3 reproduces the bug, clearance <= 5) no longer holds and
// was replaced with the same clearance/separation gates at hops 2 and 3.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { polygonLayout } from '../scripts/polygon-layout.mjs';

const SEP = 140;

function star(otherCount, { anchor = 'Anchor', band = 'Band', prefix = 'M' } = {}) {
  const nodes = [{ id: anchor, type: 'person' }, { id: band, type: 'band' }];
  const links = [{ source: band, target: anchor }];
  for (let i = 0; i < otherCount; i++) {
    nodes.push({ id: `${prefix}${i}`, type: 'person' });
    links.push({ source: band, target: `${prefix}${i}` });
  }
  return { nodes, links };
}

function multiBand() {
  const nodes = [{ id: 'Anchor', type: 'person' }];
  const links = [];
  for (const [band, members] of [['B1', 3], ['B2', 4], ['B3', 2]]) {
    nodes.push({ id: band, type: 'band' });
    links.push({ source: band, target: 'Anchor' });
    for (let i = 0; i < members; i++) {
      nodes.push({ id: `${band}m${i}`, type: 'person' });
      links.push({ source: band, target: `${band}m${i}` });
    }
  }
  nodes.push({ id: 'Shared', type: 'person' });
  links.push({ source: 'B1', target: 'Shared' }, { source: 'B2', target: 'Shared' });
  return { nodes, links };
}

function segDist(p, a, b) {
  const dx = b.x - a.x, dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
}

function metrics(pos, links) {
  const ids = [...pos.keys()];
  let clearance = Infinity, separation = Infinity, crossings = 0;
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++)
      separation = Math.min(separation,
        Math.hypot(pos.get(ids[i]).x - pos.get(ids[j]).x, pos.get(ids[i]).y - pos.get(ids[j]).y));
  for (const id of ids)
    for (const l of links) {
      if (id === l.source || id === l.target) continue;
      clearance = Math.min(clearance, segDist(pos.get(id), pos.get(l.source), pos.get(l.target)));
    }
  const orient = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
  for (let i = 0; i < links.length; i++)
    for (let j = i + 1; j < links.length; j++) {
      const [a, b, c, d] = [links[i].source, links[i].target, links[j].source, links[j].target];
      if (new Set([a, b, c, d]).size < 4) continue;
      const [p1, p2, p3, p4] = [pos.get(a), pos.get(b), pos.get(c), pos.get(d)];
      if (orient(p1, p2, p3) * orient(p1, p2, p4) < 0 &&
          orient(p3, p4, p1) * orient(p3, p4, p2) < 0) crossings++;
    }
  return { clearance, separation, crossings };
}

const asObject = (pos) => Object.fromEntries([...pos].sort(([a], [b]) => a.localeCompare(b)));
const lay = (g, anchorId, hops) =>
  polygonLayout({ ...g, anchorId, minSeparation: SEP, ...(hops === undefined ? {} : { hops }) });

for (const n of [1, 3, 5, 7, 9, 11]) {
  test(`polygon sole-band: ${n} other members, anchor clear of every edge`, () => {
    const g = star(n);
    // Fan layout: clear at 3 hops too, not just behind the seed gate.
    const at3 = metrics(lay(g, 'Anchor', 3), g.links);
    assert.equal(at3.crossings, 0);
    assert.ok(at3.clearance > 15, `hops=3 node-edge clearance ${at3.clearance}`);
    const pos = lay(g, 'Anchor', 2);
    const m = metrics(pos, g.links);
    assert.equal(m.crossings, 0);
    assert.ok(m.clearance > 20, `node-edge clearance ${m.clearance}`);
    // Compaction already traded a few units of the 140 floor before this
    // fix; the gate must not trade more.
    assert.ok(m.separation >= 130, `separation ${m.separation}`);
    assert.equal(pos.size, g.nodes.length);
  });
}

test('polygon sole-band: deterministic and input-order independent', () => {
  const g = star(7);
  const shuffled = { nodes: [...g.nodes].reverse(), links: [...g.links].reverse() };
  assert.deepEqual(asObject(lay(g, 'Anchor', 2)), asObject(lay(g, 'Anchor', 2)));
  assert.deepEqual(asObject(lay(g, 'Anchor', 2)), asObject(lay(shuffled, 'Anchor', 2)));
});

test('unaffected controls are position-identical with or without hops', () => {
  const controls = [
    ['even one-band 2', star(2), 'Anchor'],
    ['even one-band 4', star(4), 'Anchor'],
    ['even one-band 6', star(6), 'Anchor'],
    ['no other members', star(0), 'Anchor'],
    ['band anchor odd', star(7), 'Band'],
    ['band anchor even', star(6), 'Band'],
    ['multi-band person', multiBand(), 'Anchor'],
  ];
  for (const [name, g, anchor] of controls) {
    assert.deepEqual(asObject(lay(g, anchor, 2)), asObject(lay(g, anchor, undefined)), name);
    assert.deepEqual(asObject(lay(g, anchor, 1)), asObject(lay(g, anchor, undefined)), name);
  }
  // The affected shape at 3 hops keeps the locked behaviour exactly.
  const g = star(7);
  assert.deepEqual(asObject(lay(g, 'Anchor', 3)), asObject(lay(g, 'Anchor', undefined)));
  assert.notDeepEqual(asObject(lay(g, 'Anchor', 2)), asObject(lay(g, 'Anchor', undefined)));
});

test('named shapes: Acey fixed, Ty/Cream/Ozzy/Home controls unchanged', () => {
  const acey = star(7, { anchor: 'Acey Slade', band: 'Dope', prefix: 'DopeM' });
  // Fan layout clearance is 26 here (polygon seed gave >50); the standing
  // sole-band gate is >20, same as the star shapes above.
  assert.ok(metrics(lay(acey, 'Acey Slade', 2), acey.links).clearance > 20);
  // Ty: King's X with two others is even -- the label fix owns Ty, not this.
  const ty = star(2, { anchor: 'Ty Tabor', band: "King's X", prefix: 'KX' });
  assert.deepEqual(asObject(lay(ty, 'Ty Tabor', 2)), asObject(lay(ty, 'Ty Tabor', undefined)));
  const cream = star(2, { anchor: 'Ginger Baker', band: 'Cream', prefix: 'C' });
  assert.deepEqual(asObject(lay(cream, 'Cream', 1)), asObject(lay(cream, 'Cream', undefined)));
  const home = multiBand();
  assert.deepEqual(asObject(lay(home, 'Anchor', 2)), asObject(lay(home, 'Anchor', undefined)));
});

test('duplicate membership links do not flip an even band odd', () => {
  const g = star(4);
  g.links.push({ source: 'Band', target: 'M0' }); // live Twasmonaut shape
  assert.deepEqual(asObject(lay(g, 'Anchor', 2)), asObject(lay(g, 'Anchor', undefined)));
});

test('wiring: server and client pass hops, cache namespace retired', () => {
  const server = readFileSync(new URL('../netlify/functions/_graph_view.mjs', import.meta.url), 'utf8');
  const client = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');
  assert.match(server, /hops: params\.hops,[\s\S]*?budgetMs: 3000,[\s\S]*?\}\);/);
  assert.match(server, /graph-view-people1-comet1-untangle1-fast1-fanrank2-v/);
  assert.match(client, /hops: state\.maxHops,/);
});
