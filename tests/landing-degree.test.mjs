import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { NEIGHBORHOOD_BUDGET } from '../scripts/neighborhood-helpers.mjs';

const GRAPH = fs.readFileSync(new URL('../graph/index.html', import.meta.url), 'utf8');
const EXPLORER = fs.readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');

// Aaron 2026-12-21: opening/highlight landing sticks to 1-2 degrees so
// folks can tell what's going on; expand to 3-4 stays deliberate.
test('landing cap is 2 degrees with a trimmed 24-node budget', () => {
  assert.equal(NEIGHBORHOOD_BUDGET.LANDING_MAX_DEGREE, 2);
  assert.equal(NEIGHBORHOOD_BUDGET.LANDING_MAX_NODES, 24);
  assert.ok(NEIGHBORHOOD_BUDGET.LANDING_MAX_NODES < NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES);
});

test('governor landing fetch caps hops at 2 and nodes at 24', () => {
  assert.match(GRAPH, /hops=\$\{Math\.min\(hops, 2\)\}&maxNodes=24/);
});

test('expand segments still reach 4 degrees', () => {
  assert.match(EXPLORER, /data-degree="4"/);
  assert.match(EXPLORER, /LANDING_MAX_DEGREE/);
});
