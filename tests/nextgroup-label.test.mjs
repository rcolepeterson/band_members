// nextgroup-v1 (Aaron, 2026-12-27, Rush field report): Rush showed 8
// members with no visible next-group control while the roster said 11.
// Live check: the button existed ("Members 1/2", gold, above the
// floater) and cycling reached Anika Nilles; Iron Maiden cycles 3
// groups; Metallica (9 members, one group) correctly shows none. The
// defect was discoverability -- a cryptic fraction, counts hidden in
// the collapsed Counts panel. The button now names the action and
// carries the counts itself.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { hubGroupButtonLabel } from '../scripts/neighborhood-helpers.mjs';

const EXPLORER = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');

test('Rush: 11 members, cap 10 -- next then first', () => {
  assert.equal(
    hubGroupButtonLabel({ total: 11, group: 0, groupCount: 2, cap: 10 }),
    'Next members · 1–10 of 11');
  assert.equal(
    hubGroupButtonLabel({ total: 11, group: 1, groupCount: 2, cap: 10 }),
    'First members · 11–11 of 11');
});

test('Iron Maiden: 24 members, three groups', () => {
  assert.equal(
    hubGroupButtonLabel({ total: 24, group: 0, groupCount: 3, cap: 10 }),
    'Next members · 1–10 of 24');
  assert.equal(
    hubGroupButtonLabel({ total: 24, group: 1, groupCount: 3, cap: 10 }),
    'Next members · 11–20 of 24');
  assert.equal(
    hubGroupButtonLabel({ total: 24, group: 2, groupCount: 3, cap: 10 }),
    'First members · 21–24 of 24');
});

test('Metallica: one group -- no label, button stays hidden', () => {
  assert.equal(hubGroupButtonLabel({ total: 9, group: 0, groupCount: 1, cap: 10 }), '');
  assert.equal(hubGroupButtonLabel(null), '');
  assert.equal(hubGroupButtonLabel({}), '');
});

test('cap falls back to the hub default when info omits it', () => {
  assert.equal(
    hubGroupButtonLabel({ total: 11, group: 0, groupCount: 2 }),
    'Next members · 1–10 of 11');
});

test('button is underlined at rest and wired to the label helper', () => {
  assert.match(EXPLORER,
    /\.sigma-footer-occasional \.sigma-hub-groups__btn\{text-decoration:underline/);
  assert.match(EXPLORER,
    /hubGroupsBtn\.textContent = hubGroupButtonLabel\(info, NEIGHBORHOOD_BUDGET\.HUB_SATELLITE_CAP\);/);
  // Aria still names the move for screen readers.
  assert.match(EXPLORER, /'Back to first members'/);
  assert.match(EXPLORER, /'Show next members'/);
});
