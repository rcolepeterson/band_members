// anchor-label-v1: the anchor's own label side.
//
// Ty Tabor anchored with King's X and every direct neighbour to his right
// printed Ty's name right of his node, over the threads (Aaron, 2026-12-12).
// The anchor ties with the hub and ties read right. Rule: all direct
// neighbours strictly right -> label left; all-left, both sides, a tied
// neighbour, and the orphan singleton keep the existing right. Label side
// only -- no node moves. Fixtures below carry the neighbour geometry of the
// named cases, not live layout output (the solver is untouched and its own
// tests pin positions).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { anchorLabelSide, outwardLabelBox } from '../scripts/neighborhood-helpers.mjs';

const EXPLORER = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');
const measureText = text => ({ width: text.length * 6 });

function anchorBox(neighborXs, label = 'Ty Tabor') {
  return outwardLabelBox({
    x: 300, y: 200, nodeSize: 8, label, hubX: 300, labelSize: 12, measureText,
    labelSide: anchorLabelSide({ anchorX: 300, neighborXs }),
  });
}

test("Ty Tabor / King's X: every neighbour right puts the anchor label left", () => {
  const box = anchorBox([430, 520, 610]);
  assert.equal(box.side, 'left');
  assert.equal(box.right, 300 - 8 - 3, 'label ends just left of the node');
  assert.ok(box.left < box.right);
});

test('all-left anchor keeps its label right, away from the constellation', () => {
  const box = anchorBox([60, 140, 210]);
  assert.equal(box.side, 'right');
  assert.equal(box.left, 300 + 8 + 3);
});

test('both sides unchanged: Ozzy Osbourne and Cream read right as before', () => {
  assert.equal(anchorBox([120, 480, 560], 'Ozzy Osbourne').side, 'right');
  assert.equal(anchorBox([150, 450], 'Cream').side, 'right');
  // A neighbour exactly on the anchor x is not "all right" either.
  assert.equal(anchorBox([300, 480]).side, 'right');
});

test('orphan singleton and missing geometry keep the pre-existing right', () => {
  assert.equal(anchorBox([]).side, 'right');
  assert.equal(anchorLabelSide({ anchorX: 300 }), 'right');
  assert.equal(anchorLabelSide({ anchorX: NaN, neighborXs: [500] }), 'right');
  assert.equal(anchorLabelSide(), 'right');
});

test('non-anchor nodes are untouched: no labelSide, outward rule as before', () => {
  const base = { y: 200, nodeSize: 8, label: 'X', hubX: 300, labelSize: 12, measureText };
  assert.equal(outwardLabelBox({ ...base, x: 100 }).side, 'left');
  assert.equal(outwardLabelBox({ ...base, x: 500 }).side, 'right');
  assert.equal(outwardLabelBox({ ...base, x: 300 }).side, 'right', 'a plain tie still reads right');
  assert.equal(outwardLabelBox({ ...base, x: 100, hubX: null }).side, 'right');
});

test('one shared decision: canvas, hover plate and blocker all call labelSideFor', () => {
  const draw = EXPLORER.slice(EXPLORER.indexOf('function drawOutwardLabel('), EXPLORER.indexOf('function drawHover('));
  const hover = EXPLORER.slice(EXPLORER.indexOf('function drawHover('), EXPLORER.indexOf('function reduceEdge('));
  const block = EXPLORER.slice(EXPLORER.indexOf('function updateLabelBlocking()'), EXPLORER.indexOf('function updateParallax()'));
  assert.match(draw, /labelSide: labelSideFor\(data\.key\)/);
  assert.match(hover, /labelSide: labelSideFor\(data\.key\)/);
  assert.match(block, /labelSide: labelSideFor\(candidate\.id\)/);
  // Only the anchor gets a preferred side; neighbours are the view graph's
  // direct ones. Thread avoidance (graph-fixes-v1) may then flip/dodge any
  // label, anchor included, via the shared placement.
  const side = EXPLORER.slice(EXPLORER.indexOf('function preferredLabelSideFor('), EXPLORER.indexOf('function preferredLabelSideFor(') + 700);
  assert.match(side, /nodeId !== state\.anchorId/);
  assert.match(side, /forEachNeighbor/);
  assert.match(side, /anchorLabelSide\(/);
});
