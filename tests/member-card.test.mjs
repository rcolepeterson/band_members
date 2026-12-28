// member-card-v1 (Dec 27, 2026): Becky Baldwin clicked from Fury
// showed only "bass / BAND - 1 Fury" -- bio, links, other threads in
// API, not rendered, because card chips bypassed the governor
// graph-card bridge. ?anchor=Becky Baldwin opened Mercyful Fate's
// card. Phoenix search buried Alice Cooper's formation match under
// home-city bands at the cap. Pins: one enrichment path for sigma +
// chips, explicit person deep link opens the member card (rotating
// opening keeps dominant-band card), member provenance parity where
// attribution exists, place-role interleave parity.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { interleavePlaceMatches, searchResultLabels } from '../scripts/search-picker.mjs';
import { searchNames } from '../netlify/functions/graph-search.mjs';

const GRAPH = readFileSync(new URL('../graph/index.html', import.meta.url), 'utf8');
const EXPLORER = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');

const alice = {
  id: 'alice-uuid', name: 'Alice Cooper', type: 'band',
  city: 'Detroit', state: 'MI', country: 'USA',
  places: [
    { city: 'Phoenix', state: 'AZ', country: 'USA', role: 'formed' },
    { city: 'Los Angeles', state: 'CA', country: 'USA', role: 'also' },
  ],
};

test('Phoenix: formation match surfaces despite 25 home-city bands', () => {
  const home = Array.from({ length: 25 }, (_, i) => ({
    id: `phx-${i}`, name: `Home Band ${String(i).padStart(2, '0')}`,
    type: 'band', city: 'Phoenix', state: 'AZ', country: 'USA',
  }));
  const results = searchNames([...home, alice], 'Phoenix', 20);
  const names = results.map((r) => r.name);
  assert.ok(names.includes('Alice Cooper'), names.join(', '));
  assert.ok(names.indexOf('Alice Cooper') < 5, names.join(', '));
  const row = results.find((r) => r.name === 'Alice Cooper');
  assert.deepEqual(row.placeMatch, { role: 'formed', label: 'Phoenix, AZ' });
  assert.match(searchResultLabels(results)[names.indexOf('Alice Cooper')].hint,
    /formed in Phoenix, AZ/);
});

test('Detroit: home parity kept; name-prefix still leads', () => {
  const rows = [
    alice,
    { id: 'dp', name: 'Detroit Panthers', type: 'band', city: 'Detroit', state: 'MI', country: 'USA' },
    { id: 'mr', name: 'Mitch Ryder & the Detroit Wheels', type: 'band', city: 'Detroit', state: 'MI', country: 'USA' },
  ];
  const results = searchNames(rows, 'Detroit', 8);
  assert.equal(results[0].name, 'Detroit Panthers');
  assert.deepEqual(results.find((r) => r.name === 'Alice Cooper').placeMatch,
    { role: 'home', label: 'Detroit, MI' });
});

test('interleave round-robins roles, preserves bucket order', () => {
  const rows = [
    { name: 'H1', placeMatch: { role: 'home' } },
    { name: 'H2', placeMatch: { role: 'home' } },
    { name: 'H3', placeMatch: { role: 'home' } },
    { name: 'F1', placeMatch: { role: 'formed' } },
    { name: 'A1', placeMatch: { role: 'also' } },
  ];
  assert.deepEqual(interleavePlaceMatches(rows).map((r) => r.name),
    ['H1', 'F1', 'A1', 'H2', 'H3']);
  assert.deepEqual(interleavePlaceMatches([]), []);
});

test('same-name bands/people stay separate under place search', () => {
  const rows = [
    { id: 'skid-us', name: 'Skid Row', type: 'band', city: "Tom's River", state: 'NJ', country: 'USA' },
    { id: 'skid-ie', name: 'Skid Row', type: 'band', city: 'Dublin', state: null, country: 'IRL' },
    { id: 'roger-q', name: 'Roger Taylor', type: 'member', city: null, state: null, country: null, contextBands: ['Queen'] },
    { id: 'roger-d', name: 'Roger Taylor', type: 'member', city: null, state: null, country: null, contextBands: ['Duran Duran'] },
  ];
  assert.equal(searchNames(rows, 'Skid Row', 8).length, 2);
  assert.equal(searchNames(rows, 'Roger Taylor', 8).length, 2);
  assert.equal(searchNames(rows, 'Dublin', 8)[0].id, 'skid-ie');
});

test('one governor enrichment path: sigma bridge and chips share it', () => {
  assert.match(GRAPH, /async function enrichGovernorCard\(detail\)/);
  assert.match(GRAPH, /enrichGovernorCard\(detail\)\.then\(open\)/);
  assert.match(GRAPH, /function maybeEnrichGovernorNode\(node\)/);
  // Both select paths enrich (member chip from band, band chip from member).
  assert.equal((GRAPH.match(/maybeEnrichGovernorNode\(node\);/g) || []).length, 2);
  // Enriched nodes never refetch; re-populate only if still selected.
  assert.match(GRAPH, /node\.__cardEnriched/);
  assert.match(GRAPH, /target\.__cardEnriched = true/);
  assert.match(GRAPH, /nodeCardState\.node\.id === node\.id/);
  // Payload merge carries the full member surface.
  for (const field of ['bioSource', 'originCity', 'alsoCities', 'memberLinksByMemberId']) {
    assert.ok(GRAPH.includes(field), field);
  }
});

test('member card renders bio/credit, links, origin/also, all threads', () => {
  // Person branch of populateNodeCard (full-corpus + enriched governor).
  assert.match(GRAPH, /makeBioRow\(node\)/);
  assert.match(GRAPH, /memberLinksForNode\(node\)/);
  assert.match(GRAPH, /originLabel\(node\)/);
  assert.match(GRAPH, /alsoCitiesOf\(node\)/);
  assert.match(GRAPH, /getPersonBandsWithTenure\(node\.id\)/);
  assert.match(GRAPH, /appendTenureChip\(nodeCardConn, nodeName\(band\), tenure/);
});

test('member provenance parity where attribution exists, none invented', () => {
  assert.match(GRAPH, /provenance parity where data exists/);
  assert.match(GRAPH, /effectiveAttribution\(node\)\.source !== 'unverified'/);
});

test('explicit person deep link opens member card; opening keeps band card', () => {
  assert.match(EXPLORER, /state\.anchorSource === 'deep-link'/);
  // Dominant-band fallback remains for opening/default person anchors.
  assert.match(EXPLORER, /function openAnchorCardIfBand\(id\)/);
  assert.match(EXPLORER, /highlightFrom\(best\)/);
});
