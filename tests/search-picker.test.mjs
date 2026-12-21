// search-picker-v1: the proper graph search picker.
//
// Live diagnosis (2026-12-12): /api/graph-search returned UUIDs, types and
// cities, but the client mapped rows to NAMES ONLY -- Ozzy Osbourne the act
// and Ozzy Osbourne the person were identical unlabeled rows, and picking
// either re-searched by name and took the first hit. King's X only showed
// if the apostrophe was typed. These tests pin: one shared folded key for
// server suggestions and client exact submit, labelled collision rows, UUID
// selection wiring, exact multiples asking instead of guessing, No Rawk for
// non-exact Enter, and the 2026-11-18 ranking (War/Yes/X first).

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  normalizeSearchKey,
  exactSearchMatches,
  searchResultLabels,
} from '../scripts/search-picker.mjs';
import { searchNames } from '../netlify/functions/graph-search.mjs';

const EXPLORER = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');
const SEARCH = readFileSync(new URL('../netlify/functions/graph-search.mjs', import.meta.url), 'utf8');

const ROWS = [
  { id: 'kingsx-uuid', name: "King's X", type: 'band', city: 'Katy', state: 'TX', country: 'USA', contextBands: [], solo: false },
  { id: 'rem-uuid', name: 'R.E.M.', type: 'band', city: 'Athens', state: 'GA', country: 'USA', contextBands: [], solo: false },
  { id: 'acdc-uuid', name: 'AC/DC', type: 'band', city: 'Sydney', state: null, country: 'Australia', contextBands: [], solo: false },
  { id: 'husker-uuid', name: 'Hüsker Dü', type: 'band', city: 'Saint Paul', state: 'MN', country: 'USA', contextBands: [], solo: false },
  { id: 'ozzy-band-uuid', name: 'Ozzy Osbourne', type: 'band', city: 'Birmingham', state: null, country: 'England', contextBands: [], solo: true },
  { id: 'ozzy-person-uuid', name: 'Ozzy Osbourne', type: 'member', city: null, state: null, country: null, contextBands: ['Black Sabbath', 'Ozzy Osbourne'], solo: false },
  { id: 'fozzy-atl-uuid', name: 'Fozzy', type: 'band', city: 'Atlanta', state: 'GA', country: 'USA', contextBands: [], solo: false },
  { id: 'fozzy-other-uuid', name: 'Fozzy', type: 'band', city: 'Chicago', state: 'IL', country: 'USA', contextBands: [], solo: false },
  { id: 'roger-queen-uuid', name: 'Roger Taylor', type: 'member', city: null, state: null, country: null, contextBands: ['Queen'], solo: false },
  { id: 'roger-duran-uuid', name: 'Roger Taylor', type: 'member', city: null, state: null, country: null, contextBands: ['Duran Duran', 'Arcadia'], solo: false },
  { id: 'siggy-uuid', name: 'Siggy Sugarcube', type: 'band', city: null, state: null, country: null, contextBands: [], solo: false },
  { id: 'sweetwater-uuid', name: 'Sweetwater', type: 'band', city: null, state: null, country: null, contextBands: [], solo: false },
  { id: 'sweet-water-uuid', name: 'Sweet Water', type: 'band', city: 'Seattle', state: 'WA', country: 'USA', contextBands: [], solo: false },
  { id: 'nirvana-uuid', name: 'Nirvana', type: 'band', city: 'Aberdeen', state: 'WA', country: 'USA', contextBands: [], solo: false },
];

test("King's X: no apostrophe, straight, and curly all find and exact-match", () => {
  for (const typed of ['Kings X', "King's X", 'King’s X', 'kings x', 'King`s X']) {
    const suggestions = searchNames(ROWS, typed, 20);
    assert.equal(suggestions[0]?.id, 'kingsx-uuid', `suggestions for ${typed}`);
    assert.deepEqual(
      exactSearchMatches(suggestions, typed).map(r => r.id),
      ['kingsx-uuid'],
      `exact submit for ${typed}`,
    );
  }
  // And mid-type, before the name is complete.
  assert.ok(searchNames(ROWS, 'Kings', 20).some(r => r.id === 'kingsx-uuid'));
});

test('periods and slashes fold; diacritics still fold; spaces never do', () => {
  assert.equal(exactSearchMatches(searchNames(ROWS, 'REM', 20), 'REM')[0]?.id, 'rem-uuid');
  assert.equal(exactSearchMatches(searchNames(ROWS, 'ACDC', 20), 'ACDC')[0]?.id, 'acdc-uuid');
  assert.equal(exactSearchMatches(searchNames(ROWS, 'husker du', 20), 'husker du')[0]?.id, 'husker-uuid');
  // Sweet Water and Sweetwater are different bands: folding must not fuse them.
  assert.notEqual(normalizeSearchKey('Sweet Water'), normalizeSearchKey('Sweetwater'));
  assert.deepEqual(exactSearchMatches(ROWS, 'Sweet Water').map(r => r.id), ['sweet-water-uuid']);
  assert.equal(normalizeSearchKey('War & Peace'), normalizeSearchKey('War and Peace'));
  assert.equal(normalizeSearchKey('Jay-Z'), normalizeSearchKey('Jay Z'));
});

test('exact multiples return every twin, UUIDs intact -- never a silent first', () => {
  assert.deepEqual(
    exactSearchMatches(searchNames(ROWS, 'Ozzy Osbourne', 20), 'Ozzy Osbourne').map(r => r.id),
    ['ozzy-band-uuid', 'ozzy-person-uuid'],
  );
  assert.equal(exactSearchMatches(ROWS, 'Fozzy').length, 2);
  assert.equal(exactSearchMatches(ROWS, 'Roger Taylor').length, 2);
  // A folding-made collision is multiples too, not a coin flip.
  const folded = [...ROWS, { id: 'kingsx-twin', name: 'Kings X', type: 'band', contextBands: [], solo: false }];
  assert.deepEqual(
    exactSearchMatches(folded, "King's X").map(r => r.id).sort(),
    ['kingsx-twin', 'kingsx-uuid'],
  );
});

test('non-exact stays No Rawk: substring suggestions never exact-match', () => {
  assert.deepEqual(exactSearchMatches(searchNames(ROWS, 'sugar', 20), 'sugar'), []);
  assert.deepEqual(exactSearchMatches(searchNames(ROWS, 'Ozzy', 20), 'Ozzy'), []);
  assert.deepEqual(exactSearchMatches(ROWS, 'Kings'), []);
  assert.deepEqual(exactSearchMatches(ROWS, '!!!'), []);
});

test('labels: type always, context only on collision, stored name untouched', () => {
  const ozzy = searchResultLabels(exactSearchMatches(ROWS, 'Ozzy Osbourne'));
  assert.deepEqual(ozzy.map(l => `${l.name} — ${l.hint}`), [
    'Ozzy Osbourne — Solo · Birmingham, England',
    'Ozzy Osbourne — Person · Black Sabbath, Ozzy Osbourne',
  ]);
  const fozzy = searchResultLabels(exactSearchMatches(ROWS, 'Fozzy'));
  assert.deepEqual(fozzy.map(l => l.hint), ['Band · Atlanta, GA', 'Band · Chicago, IL']);
  const rogers = searchResultLabels(exactSearchMatches(ROWS, 'Roger Taylor'));
  assert.deepEqual(rogers.map(l => `${l.name} — ${l.hint}`), [
    'Roger Taylor — Person · Queen',
    'Roger Taylor — Person · Duran Duran, Arcadia',
  ]);
  // Unique rows: quiet type hint, no city clutter.
  assert.deepEqual(searchResultLabels([ROWS.at(-1)]), [{ name: 'Nirvana', hint: 'Band' }]);
});

test('ranking preserved: War, Yes and X stay first under the folded key', () => {
  const rows = [];
  for (let i = 0; i < 40; i += 1) {
    rows.push({ id: `war-sub-${i}`, name: `10 Ward ${i}`, type: 'band' });
    rows.push({ id: `yes-sub-${i}`, name: `Ayesha ${i}`, type: 'band' });
    rows.push({ id: `x-sub-${i}`, name: `Box ${i}`, type: 'band' });
  }
  rows.push(
    { id: 'war-uuid', name: 'War', type: 'band' },
    { id: 'yes-uuid', name: 'Yes', type: 'band' },
    { id: 'x-uuid', name: 'X', type: 'band' },
    { id: 'war-babies', name: 'War Babies', type: 'band' },
  );
  assert.equal(searchNames(rows, 'War', 20)[0].id, 'war-uuid');
  assert.equal(searchNames(rows, 'Yes', 20)[0].id, 'yes-uuid');
  assert.equal(searchNames(rows, 'X', 20)[0].id, 'x-uuid');
});

test('search payload: context sanitized, solo boolean, nothing else rides along', () => {
  const [row] = searchNames([{
    ...ROWS[5], bio: 'secret', memberships: [1], contextBands: ['Black Sabbath', 7, null, 'A', 'B', 'C'],
  }], 'Ozzy Osbourne', 20);
  assert.deepEqual(row.contextBands, ['Black Sabbath', 'A', 'B']);
  assert.equal(row.solo, false);
  assert.ok(!('bio' in row) && !('memberships' in row));
  // Context is derived in the cached build, and memberships invalidate it.
  assert.match(SEARCH, /'memberships'\]/);
  assert.match(SEARCH, /graph-search-names-v3/);
  assert.match(SEARCH, /lower\(p\.name\) = lower\(b\.name\)/, 'solo = the band name is one of its members');
});

test('client wiring: full objects, UUID pick, keyboard, multiples ask', () => {
  // Rows are objects end to end -- the names-only map is gone.
  assert.doesNotMatch(EXPLORER, /\.map\(result => result\.name \|\| result\.id\)/);
  assert.match(EXPLORER, /let suggestResults = \[\];/);
  assert.match(EXPLORER, /searchResultLabels\(suggestResults\)/);
  // A pick opens the exact row by UUID, never a fresh name search.
  const pick = EXPLORER.slice(EXPLORER.indexOf('function pickSuggestion'), EXPLORER.indexOf('function pickSuggestion') + 900);
  assert.match(pick, /governorOpenSearchResult\(picked\)/);
  const open = EXPLORER.slice(EXPLORER.indexOf('async function governorOpenSearchResult'));
  assert.match(open.slice(0, 1400), /anchorId: match\.id \|\| match\.name/);
  assert.match(open.slice(0, 1400), /governorHopsForAnchor\(match\.id \|\| match\.name, match\.type\)/,
    'person rows open at the member hop count, bands at one degree');
  // Exact multiples render the picker; non-exact keeps the miss event.
  const gov = EXPLORER.slice(EXPLORER.indexOf('async function governorExploreFor'), EXPLORER.indexOf('async function governorOpenSearchResult'));
  assert.match(gov, /exactSearchMatches\(results, rawQuery\)/);
  assert.match(gov, /reason: 'exact-multiples'/);
  assert.match(gov, /rbft:sigma-search-miss/);
  // Keyboard: arrows walk objects, Enter picks the highlighted row, Escape
  // dismisses; listbox/option + activedescendant stay.
  assert.match(EXPLORER, /pickSuggestion\(suggestResults\[suggestActive\]\)/);
  assert.match(EXPLORER, /event\.key === 'Escape'/);
  assert.match(EXPLORER, /role="listbox"/);
  assert.match(EXPLORER, /aria-activedescendant/);
  // Hint text clears the 12px legibility floor.
  const hint = EXPLORER.match(/\.sigma-suggest__hint\{[^}]*font-size:(\d+)px/);
  assert.ok(hint && Number(hint[1]) >= 12);
  // No auto-pick on a typed exact name.
  assert.doesNotMatch(EXPLORER, /suggestResults\.includes\(value\)/);
});

test('the context SQL runs on a real Postgres: solo flag and ranked band context', async () => {
  const { PGlite } = await import('@electric-sql/pglite');
  const { buildNamesPayload } = await import('../netlify/functions/graph-search.mjs');
  const db = new PGlite();
  await db.exec(`
    create table bands (id text primary key, name text, city text, state text, country text);
    create table band_members (id text primary key, name text, city text, state text, country text, instrument1 text);
    create table memberships (band_id text, member_id text, weight integer);
    insert into bands values
      ('b-ozzy','Ozzy Osbourne','Birmingham',null,'England'),
      ('b-sabbath','Black Sabbath','Birmingham',null,'England'),
      ('b-duran','Duran Duran','Birmingham',null,'England'),
      ('b-arcadia','Arcadia','London',null,'England'),
      ('b-queen','Queen','London',null,'England');
    insert into band_members values
      ('p-ozzy','Ozzy Osbourne',null,null,null,'vocals'),
      ('p-roger-d','Roger Taylor',null,null,null,'drums'),
      ('p-roger-q','Roger Taylor',null,null,null,'drums'),
      ('p-a','A',null,null,null,null),('p-b','B',null,null,null,null),('p-c','C',null,null,null,null);
    insert into memberships values
      ('b-ozzy','p-ozzy',1),('b-sabbath','p-ozzy',1),('b-sabbath','p-a',1),('b-sabbath','p-b',1),
      ('b-duran','p-roger-d',1),('b-duran','p-a',1),('b-duran','p-b',1),('b-duran','p-c',1),
      ('b-arcadia','p-roger-d',1),('b-queen','p-roger-q',1);
  `);
  const sql = async (strings, ...values) => {
    const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), '');
    return (await db.query(text, values)).rows;
  };
  const { names } = await buildNamesPayload(sql);
  const byId = new Map(names.map(r => [r.id, r]));
  assert.equal(byId.get('b-ozzy').solo, true, 'the act named for its own member is Solo');
  assert.equal(byId.get('b-sabbath').solo, false);
  assert.deepEqual(byId.get('p-roger-d').contextBands, ['Duran Duran', 'Arcadia'],
    'the bigger founding band leads the context');
  assert.deepEqual(byId.get('p-roger-q').contextBands, ['Queen']);
  assert.deepEqual(byId.get('p-c').contextBands, ['Duran Duran']);
  await db.close();
});
