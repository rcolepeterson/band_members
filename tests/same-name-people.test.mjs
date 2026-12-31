// Same-name people (same-name-people-v1, Aaron 2026-12-20 23:51 PT).
//
// The live bug: after the Amy Lee split packet the DATA was correct --
// Amy Lee of Evanescence (Little Rock, vocals/piano, popularity 12.1) and
// Amy Lee the saxophonist (North Adams, MA, Coral Reefer Band) are two
// member records -- but the graph still showed ONE Amy Lee node bridging
// both bands, whichever Amy was chosen. Node ids are display names;
// bands got same-name city-cluster disambiguation, people only got the
// "(musician)" suffix when a BAND shared the name. Same-name people
// minted the identical id and fused. Class size live: 1,082 same-name
// groups, 2,237 people.
//
// The fix mirrors the band rule (Aaron, 2026-12-19: world-famous plain,
// others carry a differentiator): most prominent record (popularity_score,
// then distinct-band count) keeps the plain name; losers get
// "Name — City, State" with instrument / first-band / numeric fallbacks.
// These tests pin the governor (_graph_view.mjs), the client
// (normalizeNeonToRows + buildMasterGraph extracted from graph/index.html),
// search, and anchor resolution to the same answer.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import {
  buildMasterFromPayload,
  buildViewFromPayload,
  cacheKeyFor,
} from '../netlify/functions/_graph_view.mjs';
import { searchNames, SEARCH_RESULT_FIELDS } from '../netlify/functions/graph-search.mjs';
import {
  assignPersonNodeIds,
  resolveAnchor,
} from '../scripts/neighborhood-helpers.mjs';
import { exactSearchMatches, searchResultLabels } from '../scripts/search-picker.mjs';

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
function extractConstObject(name) {
  const start = html.indexOf(`const ${name}`);
  assert.ok(start >= 0, `${name} not found in index.html`);
  return html.slice(start, html.indexOf('};', start) + 2);
}

const client = new Function(
  [
    extractConstObject('LEGACY_COUNTRY_ALIASES'),
    extractConstObject('KNOWN_CITY_LOCATIONS'),
    ...['normalizeLocationField', 'normalizeState', 'normalizeCountry',
      'normalizeGenre', 'locationKey', 'locationLabel', 'parseLegacyScene',
      'normalizeKey', 'normalizeIdentityKey', 'citiesMatch',
      'disambiguatedBandId'].map(extract),
    extractConst('PERSON_ID_SUFFIX'),
    extract('personNodeId'),
    extract('displayNameForId'),
    extract('nodeName'),
    extract('assignPersonNodeIds'),
    extract('normalizeNeonToRows'),
    extract('buildMasterGraph'),
  ].join('\n') +
  '\n; return { assignPersonNodeIds, normalizeNeonToRows, buildMasterGraph };'
)();

// The Amy Lee shape exactly as Aaron reported it.
function amyFixture() {
  return {
    bands: [
      { id: 'b-ev', name: 'Evanescence', city: 'Little Rock', state: 'AR', country: 'USA', genre: 'Rock', created_at: '2020-01-01' },
      { id: 'b-cr', name: 'Coral Reefer Band', city: 'Key West', state: 'FL', country: 'USA', genre: 'Rock', created_at: '2020-01-02' },
    ],
    members: [
      { id: 'm-amy-sing', name: 'Amy Lee', city: 'Little Rock', state: 'AR', country: 'USA', instrument1: 'vocals', instrument2: 'piano', popularity_score: 12.1 },
      { id: 'm-amy-sax', name: 'Amy Lee', city: 'North Adams', state: 'MA', country: 'USA', instrument1: 'saxophone', instrument2: '', popularity_score: 0 },
      { id: 'm-ben', name: 'Ben Moody', city: 'Little Rock', state: 'AR', country: 'USA', instrument1: 'guitar', popularity_score: 5 },
    ],
    memberships: [
      { id: 'x1', band_id: 'b-ev', member_id: 'm-amy-sing', weight: 1, relation: 'member_of' },
      { id: 'x2', band_id: 'b-ev', member_id: 'm-ben', weight: 1, relation: 'member_of' },
      { id: 'x3', band_id: 'b-cr', member_id: 'm-amy-sax', weight: 2, relation: 'member_of' },
    ],
    band_links: [],
  };
}
const SAX_ID = 'Amy Lee — North Adams, MA';

test('governor: two Amy Lees are two nodes, singer plain, saxophonist suffixed', () => {
  const master = buildMasterFromPayload(amyFixture());
  const amys = master.nodes.filter(n => n.name === 'Amy Lee');
  assert.equal(amys.length, 2, 'no fused node');
  const singer = amys.find(n => n.uuid === 'm-amy-sing');
  const sax = amys.find(n => n.uuid === 'm-amy-sax');
  assert.equal(singer.id, 'Amy Lee', 'world-famous twin reads plain');
  assert.equal(singer.city, 'Little Rock');
  assert.equal(sax.id, SAX_ID);
  assert.equal(sax.city, 'North Adams');
  // Each Amy threads ONLY to her own band.
  const bandsOf = (id) => master.links.filter(l => l.target === id).map(l => l.source);
  assert.deepEqual(bandsOf('Amy Lee'), ['Evanescence']);
  assert.deepEqual(bandsOf(SAX_ID), ['Coral Reefer Band']);
  // Uuid aliases land on the exact twin.
  assert.equal(master.anchorAliases.get('m-amy-sing'), 'Amy Lee');
  assert.equal(master.anchorAliases.get('m-amy-sax'), SAX_ID);
});

test('governor views: Evanescence and Coral Reefer each show only their Amy', () => {
  const ev = buildViewFromPayload(amyFixture(), { anchor: 'Evanescence', hops: 2 });
  assert.ok(ev.nodes.some(n => n.id === 'Amy Lee'));
  assert.ok(!ev.nodes.some(n => n.id === SAX_ID), 'saxophonist not in Evanescence view');
  assert.ok(!ev.nodes.some(n => n.id === 'Coral Reefer Band'), 'no bridge to Coral Reefer');
  const cr = buildViewFromPayload(amyFixture(), { anchor: 'Coral Reefer Band', hops: 2 });
  assert.ok(cr.nodes.some(n => n.id === SAX_ID));
  assert.ok(!cr.nodes.some(n => n.id === 'Amy Lee'), 'singer not in Coral Reefer view');
  assert.ok(!cr.nodes.some(n => n.id === 'Evanescence'));
});

test('anchors: plain = singer, suffixed = saxophonist, city alias + uuid exact', () => {
  const f = amyFixture();
  assert.equal(buildViewFromPayload(f, { anchor: 'Amy Lee', hops: 1 }).anchor, 'Amy Lee');
  assert.equal(buildViewFromPayload(f, { anchor: SAX_ID, hops: 1 }).anchor, SAX_ID);
  assert.equal(
    buildViewFromPayload(f, { anchor: 'Amy Lee — Little Rock, AR', hops: 1 }).anchor,
    'Amy Lee', 'explicit city form for the plain winner still lands on her');
  assert.equal(buildViewFromPayload(f, { anchor: 'm-amy-sax', hops: 1 }).anchor, SAX_ID);
  assert.equal(buildViewFromPayload(f, { anchor: 'm-amy-sing', hops: 1 }).anchor, 'Amy Lee');
  // Local resolveAnchor agrees.
  const master = buildMasterFromPayload(f);
  const local = (q) => resolveAnchor({ search: `?anchor=${encodeURIComponent(q)}`, nodes: master.nodes, links: master.links }).anchorId;
  assert.equal(local('Amy Lee'), 'Amy Lee');
  assert.equal(local(SAX_ID), SAX_ID);
  assert.equal(local('Amy Lee — Little Rock, AR'), 'Amy Lee');
  assert.equal(local('m-amy-sax'), SAX_ID);
});

test('client parity: normalizeNeonToRows + buildMasterGraph mint identical ids', () => {
  const rows = client.normalizeNeonToRows(amyFixture());
  const byMember = new Map(rows.map(r => [r.memberUuid, r]));
  assert.equal(byMember.get('m-amy-sing').targetId, 'Amy Lee');
  assert.equal(byMember.get('m-amy-sax').targetId, SAX_ID);
  assert.equal(byMember.get('m-amy-sax').target, 'Amy Lee', 'display name stays plain');
  assert.equal(byMember.get('m-amy-sax').memberCity, 'North Adams');
  const graph = client.buildMasterGraph(rows);
  const amys = graph.nodes.filter(n => n.name === 'Amy Lee');
  assert.equal(amys.length, 2);
  const sax = amys.find(n => n.id === SAX_ID);
  assert.equal(sax.city, 'North Adams', 'card reads her own city, not the band\'s');
  assert.equal(sax.uuid, 'm-amy-sax');
  assert.equal(sax.instrument1, 'saxophone');
  const singer = amys.find(n => n.id === 'Amy Lee');
  assert.equal(singer.city, 'Little Rock');
  assert.equal(singer.uuid, 'm-amy-sing');
  // Card band lists (links by node id) show only own bands.
  const bandsOf = (id) => graph.links.filter(l => l.target === id).map(l => l.source);
  assert.deepEqual(bandsOf('Amy Lee'), ['Evanescence']);
  assert.deepEqual(bandsOf(SAX_ID), ['Coral Reefer Band']);
  // Governor/client id parity over the whole fixture.
  const serverIds = buildMasterFromPayload(amyFixture()).nodes.map(n => n.id).sort();
  assert.deepEqual(graph.nodes.map(n => n.id).sort(), serverIds);
});

test('assign parity: module and inline client copies agree on every fixture', () => {
  const members = [
    { id: 'a1', name: 'Alex Lee', city: 'Seattle', state: 'WA', country: 'USA', instrument1: 'guitar', popularity_score: 3 },
    { id: 'a2', name: 'Alex Lee', city: 'Seattle', state: 'WA', country: 'USA', instrument1: 'drums', popularity_score: 2 },
    { id: 'a3', name: 'Alex Lee', city: '', state: '', country: '', instrument1: 'bass', popularity_score: 1 },
    { id: 'a4', name: 'Alex Lee', city: '', state: '', country: '', instrument1: '', popularity_score: 0 },
    { id: 'a5', name: 'Alex Lee', city: '', state: '', country: '', instrument1: '', popularity_score: 0 },
  ];
  const options = {
    membershipCounts: new Map(members.map(m => [m.id, 1])),
    firstBandNames: new Map([['a4', 'Alpha'], ['a5', 'Alpha']]),
    bandNameKeys: new Set(),
    reservedIds: new Set(),
  };
  const fromModule = assignPersonNodeIds(members, options);
  const fromClient = client.assignPersonNodeIds(members, options);
  assert.deepEqual([...fromClient.entries()].sort(), [...fromModule.entries()].sort());
  const ids = [...fromModule.values()];
  assert.equal(new Set(ids).size, 5, 'five Alex Lees, five unique ids');
  assert.equal(fromModule.get('a1'), 'Alex Lee');
  assert.equal(fromModule.get('a2'), 'Alex Lee — Seattle, WA');
  assert.equal(fromModule.get('a3'), 'Alex Lee — bass', 'no city: instrument differentiates');
  // a4/a5: no city, no instrument, same first band -> band, then numeric.
  assert.equal(fromModule.get('a4'), 'Alex Lee — Alpha');
  assert.match(fromModule.get('a5'), /^Alex Lee — (Alpha · |2$)/);
  // Order-independent: shuffled input mints identical ids.
  const shuffled = assignPersonNodeIds([...members].reverse(), options);
  assert.deepEqual([...shuffled.entries()].sort(), [...fromModule.entries()].sort());
});

test('fallbacks: same city uses instrument, same everything uses numeric', () => {
  const sameCity = assignPersonNodeIds([
    { id: 's1', name: 'Sam Poe', city: 'Austin', state: 'TX', country: 'USA', instrument1: 'guitar', popularity_score: 9 },
    { id: 's2', name: 'Sam Poe', city: 'Austin', state: 'TX', country: 'USA', instrument1: 'drums', popularity_score: 1 },
  ], {});
  assert.equal(sameCity.get('s1'), 'Sam Poe');
  assert.equal(sameCity.get('s2'), 'Sam Poe — Austin, TX',
    'city suffix is free (winner is plain), so it is used first');
  const identical = assignPersonNodeIds([
    { id: 'i1', name: 'Sam Poe', city: 'Austin', state: 'TX', country: 'USA', instrument1: 'guitar', popularity_score: 9 },
    { id: 'i2', name: 'Sam Poe', city: 'Austin', state: 'TX', country: 'USA', instrument1: 'guitar', popularity_score: 8 },
    { id: 'i3', name: 'Sam Poe', city: 'Austin', state: 'TX', country: 'USA', instrument1: 'guitar', popularity_score: 7 },
  ], {
    firstBandNames: new Map([['i1', 'Alpha'], ['i2', 'Alpha'], ['i3', 'Alpha']]),
  });
  const ids = [...identical.values()];
  assert.equal(new Set(ids).size, 3, 'identical twins still get unique ids');
  assert.equal(identical.get('i1'), 'Sam Poe');
});

test('prominence: popularity primary, membership count breaks pop ties', () => {
  const byPop = assignPersonNodeIds([
    { id: 'p1', name: 'Jo Ray', city: 'Boise', state: 'ID', country: 'USA', instrument1: 'guitar', popularity_score: 0 },
    { id: 'p2', name: 'Jo Ray', city: 'Reno', state: 'NV', country: 'USA', instrument1: 'drums', popularity_score: 4 },
  ], { membershipCounts: new Map([['p1', 12], ['p2', 1]]) });
  assert.equal(byPop.get('p2'), 'Jo Ray', 'fame beats chair count');
  const byBands = assignPersonNodeIds([
    { id: 'p1', name: 'Jo Ray', city: 'Boise', state: 'ID', country: 'USA', instrument1: 'guitar', popularity_score: 0 },
    { id: 'p2', name: 'Jo Ray', city: 'Reno', state: 'NV', country: 'USA', instrument1: 'drums', popularity_score: 0 },
  ], { membershipCounts: new Map([['p1', 1], ['p2', 6]]) });
  assert.equal(byBands.get('p2'), 'Jo Ray', 'equal fame: more bands keeps plain');
});

test('single record unchanged; band collision keeps (musician), even in a group', () => {
  const single = assignPersonNodeIds([
    { id: 'u1', name: 'Unique Person', city: 'Seattle', state: 'WA', country: 'USA', instrument1: 'bass', popularity_score: 1 },
  ], {});
  assert.equal(single.get('u1'), 'Unique Person');
  const soloAct = assignPersonNodeIds([
    { id: 'j1', name: 'Jeremy Enigk', city: 'Seattle', state: 'WA', country: 'USA', instrument1: 'guitar', popularity_score: 8 },
  ], { bandNameKeys: new Set(['jeremy enigk']) });
  assert.equal(soloAct.get('j1'), 'Jeremy Enigk (musician)');
  const groupPlusBand = assignPersonNodeIds([
    { id: 'j1', name: 'Jeremy Enigk', city: 'Seattle', state: 'WA', country: 'USA', instrument1: 'guitar', popularity_score: 8 },
    { id: 'j2', name: 'Jeremy Enigk', city: 'Portland', state: 'OR', country: 'USA', instrument1: 'drums', popularity_score: 1 },
  ], { bandNameKeys: new Set(['jeremy enigk']), reservedIds: new Set(['Jeremy Enigk']) });
  assert.equal(groupPlusBand.get('j1'), 'Jeremy Enigk (musician)', 'band keeps plain');
  assert.equal(groupPlusBand.get('j2'), 'Jeremy Enigk — Portland, OR');
});

test('orphan same-name loser is her own node, addressable by uuid and id', () => {
  const f = amyFixture();
  f.memberships = f.memberships.filter(m => m.member_id !== 'm-amy-sax');
  const master = buildMasterFromPayload(f);
  assert.ok(master.nodes.some(n => n.id === SAX_ID && n.uuid === 'm-amy-sax'));
  assert.equal(buildViewFromPayload(f, { anchor: 'm-amy-sax', hops: 1 }).anchor, SAX_ID);
  assert.equal(buildViewFromPayload(f, { anchor: SAX_ID, hops: 1 }).nodes.length, 1);
});

test('search: both Amy Lees suggestible, labelled by band, city, instrument', () => {
  const rows = [
    { id: 'm-amy-sing', name: 'Amy Lee', type: 'member', city: 'Little Rock', state: 'AR', country: 'USA', instrument1: 'vocals', contextBands: ['Evanescence'], solo: false, bio: 'SECRET' },
    { id: 'm-amy-sax', name: 'Amy Lee', type: 'member', city: 'North Adams', state: 'MA', country: 'USA', instrument1: 'saxophone', contextBands: ['Coral Reefer Band'], solo: false },
  ];
  const results = searchNames(rows, 'Amy Lee', 20);
  assert.equal(results.length, 2);
  assert.deepEqual(Object.keys(results[0]).sort(), [...SEARCH_RESULT_FIELDS].sort());
  assert.ok(!JSON.stringify(results).includes('SECRET'));
  assert.equal(exactSearchMatches(results, 'Amy Lee').length, 2,
    'Enter on the plain name asks the picker, never silently picks one');
  const labels = searchResultLabels(results);
  assert.deepEqual(labels.map(l => l.hint), [
    'Person · Evanescence · Little Rock, AR · vocals',
    'Person · Coral Reefer Band · North Adams, MA · saxophone',
  ]);
});

test('cache namespace bumped so fused views retire', () => {
  assert.match(cacheKeyFor('v1', { anchor: 'Amy Lee' }),
    /^graph-view-people1-comet1-untangle1-fast1-fanrank2-v[0-9a-z]+-[0-9a-z]+$/);
});

test('constellation label: suffixed person id is the label at both draw sites', () => {
  const sites = explorer.match(/!master\.id\.endsWith\(PERSON_ID_SUFFIX\)\) return master\.id;/g) || [];
  assert.equal(sites.length, 2, 'local and governor draw loops both label twins by id');
  assert.match(explorer, /collidingMemberSuggestions/,
    'local typeahead offers colliding people as distinct rows');
});
