// verify-refresh-v1 regression tests (live defects Dec 27, 2026 after #645).
// 1. Card-open re-verification never fired for cached rows (Maiden
//    Provisional/1 source, Alice cached City 0).
// 2. Roster parser junk: Rush "{{small" + "(see Band members
//    section...)" scored roster 6/8=75 instead of 6/6=100.
// 3. Roster evidence never rendered (raw "roster", Ours/MB --/Wiki --).
// 4. Detroit search: home-city Alice Cooper crowded out by name matches.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  parseWikipediaInfobox,
  scoreVerification,
} from '../netlify/functions/_verify_helpers.mjs';
import { searchNames, exactPlaceMatch } from '../netlify/functions/graph-search.mjs';
import { verificationNeedsRefresh } from '../scripts/verify-refresh.mjs';
import { searchResultLabels, exactPlaceMatchForNode } from '../scripts/search-picker.mjs';

const graphHtml = readFileSync(new URL('../graph/index.html', import.meta.url), 'utf8');
const NOW = Date.parse('2026-12-27T16:00:00Z');
const hoursAgo = (h) => new Date(NOW - h * 3600 * 1000).toISOString();

// --- 1. Refresh decision ---------------------------------------------------

const maidenCached = {
  overall_score: 58, verified_at: hoursAgo(25),
  sources: { musicbrainz: null, wikipedia: { title: 'Iron Maiden', url: 'x' } },
  breakdown: { city: { score: 80 } },
};
const aliceCached = {
  overall_score: 75, verified_at: hoursAgo(2),
  sources: {
    musicbrainz: { mbid: 'm', url: 'x' },
    wikipedia: { title: 'Alice Cooper (band)', url: 'y' },
  },
  breakdown: { city: { score: 0 } }, // no roster row: legacy
};
const rushFresh = {
  overall_score: 96, verified_at: hoursAgo(0.2),
  sources: {
    musicbrainz: { mbid: 'm', url: 'x' },
    wikipedia: { title: 'Rush (band)', url: 'y' },
  },
  breakdown: { roster: { score: 100, source_total: 6, matched: 6 } },
};

test('Maiden degraded cached row refreshes on card open', () => {
  assert.equal(verificationNeedsRefresh(maidenCached, NOW), true);
  // Degraded but only 30 minutes old: no storm, wait out the hour.
  assert.equal(verificationNeedsRefresh({ ...maidenCached, verified_at: hoursAgo(0.5) }, NOW), false);
});

test('Alice legacy cached row (City 0, no roster) refreshes after 1h', () => {
  assert.equal(verificationNeedsRefresh(aliceCached, NOW), true);
});

test('fresh complete verdict does not refresh; stale >24h does', () => {
  assert.equal(verificationNeedsRefresh(rushFresh, NOW), false);
  assert.equal(verificationNeedsRefresh({ ...rushFresh, verified_at: hoursAgo(25) }, NOW), true);
  assert.equal(verificationNeedsRefresh(null, NOW), false);
});

test('graph UI wires refresh into cached-row card open, once per session', () => {
  assert.match(graphHtml, /function verificationNeedsRefresh\(/);
  assert.match(graphHtml, /function maybeRefreshVerification\(/);
  assert.match(graphHtml, /if \(!maybeRefreshVerification\(node, bandId, verification\)\)/);
  assert.match(graphHtml, /verifyInFlightOrDone\.has\(bandId\)/);
  assert.match(graphHtml, /Refreshing verification/);
  // Partial results never overwrite the cached verdict.
  assert.match(graphHtml, /if \(body\.partial\)/);
  // Inline mirror thresholds match scripts/verify-refresh.mjs.
  assert.match(graphHtml, /ageMs > 24 \* 60 \* 60 \* 1000/);
  assert.match(graphHtml, /ageMs <= 60 \* 60 \* 1000/);
});

// --- 2. Roster parser junk -------------------------------------------------

const rushWikitext = `{{Infobox musical artist
| name = Rush
| origin = [[Toronto]], Ontario, Canada
| genre = {{flatlist|
* [[Progressive rock]]
* [[Hard rock]]
* [[Heavy metal music|Heavy metal]]
}}
| years_active = 1968–present
| current_members = {{flatlist|
* [[Geddy Lee]]
* [[Alex Lifeson]]
* [[Anika Nilles]]
* [[Loren Gold]]
* {{small|(see [[List of Rush band members|Band members section]])}}
}}
| past_members = {{flatlist|
* [[John Rutsey]]
* [[Neil Peart]]
}}
}}`;

test('Rush infobox parse emits no template/see-section junk', () => {
  const box = parseWikipediaInfobox(rushWikitext);
  assert.deepEqual(box.current_members, ['Geddy Lee', 'Alex Lifeson', 'Anika Nilles', 'Loren Gold']);
  assert.deepEqual(box.past_members, ['John Rutsey', 'Neil Peart']);
  assert.ok(!JSON.stringify(box).includes('{{small'));
  assert.ok(!JSON.stringify(box).includes('Band members section'));
});

test('Rush roster scores 6/6=100, not 6/8=75', () => {
  const band = { name: 'Rush', city: 'Toronto', country: 'CAN', genre: 'progressive rock, rock', years_active: '1968-present' };
  const mb = {
    id: 'mb-rush', name: 'Rush', type: 'Group', country: 'CA', score: 100,
    'begin-area': { name: 'Toronto' }, area: { name: 'Canada' },
    'life-span': { begin: '1968-08', ended: null },
    tags: [{ name: 'progressive rock' }, { name: 'rock' }],
  };
  const wiki = {
    title: 'Rush (band)', extract: 'Rush is a Canadian rock band formed in Toronto in 1968.',
    infobox: parseWikipediaInfobox(rushWikitext),
  };
  const ours = ['Geddy Lee', 'Alex Lifeson', 'Anika Nilles', 'Loren Gold', 'John Rutsey',
    'Neil Peart', 'Jeff Jones', 'Joe Perna', 'Lindy Young', 'Ben Mink', 'Mitch Bossi'];
  const r = scoreVerification(band, mb, wiki, { ourMembers: ours, wikidataMembers: [] });
  assert.equal(r.breakdown.roster.source_total, 6);
  assert.equal(r.breakdown.roster.matched, 6);
  assert.equal(r.breakdown.roster.score, 100);
  assert.equal(r.breakdown.roster.wikipedia_count, 6);
  assert.deepEqual(r.breakdown.roster.sources_used, ['Wikipedia']);
});

test('junk roster names dropped in scorer even from other sources', () => {
  const r = scoreVerification(
    { name: 'X', city: 'Y', country: 'USA', genre: 'rock', years_active: '2000-present' },
    null, null,
    {
      ourMembers: ['Real Person'],
      wikidataMembers: [{ name: 'Real Person' }, { name: '{{small' }, { name: '(see Band members section)' }, { name: '' }],
    },
  );
  assert.equal(r.breakdown.roster.source_total, 1);
  assert.equal(r.breakdown.roster.score, 100);
  assert.equal(r.breakdown.roster.wikidata_count, 1);
});

test('no roster evidence: unverified row, no invented number', () => {
  const r = scoreVerification(
    { name: 'Black Box Recovery Unit', city: 'Bellevue', country: 'USA', genre: 'Good', years_active: '2025' },
    null, null,
    { ourMembers: ['Aaron McRae'], wikidataMembers: [] },
  );
  assert.equal(r.breakdown.roster.score, null);
  assert.equal(r.breakdown.roster.unverified, true);
  assert.equal(r.breakdown.roster.source_total, 0);
});

// --- 3. Roster evidence render ---------------------------------------------

test('provenance panel renders Roster label, counts, missing, sources', () => {
  assert.match(graphHtml, /roster: 'Roster'/);
  assert.match(graphHtml, /source roster in graph/);
  assert.match(graphHtml, /field\.wikidata_count/);
  assert.match(graphHtml, /field\.wikipedia_count/);
  assert.match(graphHtml, /missing_from_graph/);
  assert.match(graphHtml, /unverified \\u2014 no roster source checked yet/);
});

// --- 4. Detroit / Phoenix exact-place search -------------------------------

const aliceRow = {
  id: 'alice-uuid', name: 'Alice Cooper', type: 'band',
  city: 'Detroit', state: 'MI', country: 'USA',
  places: [
    { city: 'Phoenix', state: 'AZ', country: 'USA', role: 'formed' },
    { city: 'Los Angeles', state: 'CA', country: 'USA', role: 'also' },
  ],
};
// Payload order is name order (buildNamesPayload), as live.
const detroitRows = [
  aliceRow,
  { id: 'dp', name: 'Detroit Panthers', type: 'band', city: 'Detroit', state: 'MI', country: 'USA' },
  { id: 'mr', name: 'Mitch Ryder & the Detroit Wheels', type: 'band', city: 'Detroit', state: 'MI', country: 'USA' },
  { id: 'nd', name: 'Nick Detroit', type: 'member', city: null, state: null, country: null },
  { id: 'dc', name: 'The Detroit Cobras', type: 'band', city: 'Detroit', state: 'MI', country: 'USA' },
  { id: 'de', name: 'The Detroit Emeralds', type: 'band', city: 'Detroit', state: 'MI', country: 'USA' },
];

test('Detroit search surfaces Alice Cooper home match in top suggestions', () => {
  const results = searchNames(detroitRows, 'Detroit', 8);
  const names = results.map((r) => r.name);
  assert.ok(names.slice(0, 8).includes('Alice Cooper'), names.join(', '));
  const alice = results.find((r) => r.name === 'Alice Cooper');
  assert.deepEqual(alice.placeMatch, { role: 'home', label: 'Detroit, MI' });
  // Name-prefix still leads; exact-place above name-substring.
  assert.equal(results[0].name, 'Detroit Panthers');
  assert.ok(names.indexOf('Alice Cooper') < names.indexOf('Mitch Ryder & the Detroit Wheels'));
  const labels = searchResultLabels(results);
  assert.match(labels[names.indexOf('Alice Cooper')].hint, /home in Detroit, MI/);
});

test('Phoenix search finds Alice Cooper formed-there; Los Angeles also-city', () => {
  const phx = searchNames([aliceRow], 'Phoenix', 8);
  assert.equal(phx.length, 1);
  assert.deepEqual(phx[0].placeMatch, { role: 'formed', label: 'Phoenix, AZ' });
  assert.match(searchResultLabels(phx)[0].hint, /formed in Phoenix, AZ/);
  const la = searchNames([aliceRow], 'Los Angeles', 8);
  assert.deepEqual(la[0].placeMatch, { role: 'also', label: 'Los Angeles, CA' });
  // Exact city only: substring of a city never place-matches.
  assert.equal(searchNames([aliceRow], 'Detro', 8).length, 0);
  assert.equal(exactPlaceMatch(aliceRow, 'detroit mi').role, 'home');
});

test('name search unchanged; same-name bands stay separate', () => {
  const rows = [
    { id: 'skid-us', name: 'Skid Row', type: 'band', city: "Tom's River", state: 'NJ', country: 'USA' },
    { id: 'skid-ie', name: 'Skid Row', type: 'band', city: 'Dublin', state: null, country: 'IRL' },
    { id: 'skid-wa', name: 'Skid Row', type: 'band', city: 'Aberdeen', state: 'WA', country: 'USA' },
    { id: 'sweet-water', name: 'Sweet Water', type: 'band', city: 'Seattle', state: 'WA', country: 'USA' },
    { id: 'sweetwater', name: 'Sweetwater', type: 'band', city: 'Woodstock', state: 'NY', country: 'USA' },
  ];
  assert.equal(searchNames(rows, 'Skid Row', 8).length, 3);
  assert.equal(searchNames(rows, 'Sweet Water', 8)[0].id, 'sweet-water');
  assert.equal(searchNames(rows, 'Sweetwater', 8)[0].id, 'sweetwater');
  const dublin = searchNames(rows, 'Dublin', 8);
  assert.equal(dublin.length, 1);
  assert.equal(dublin[0].id, 'skid-ie');
});

test('local-corpus exact place match mirrors server roles', () => {
  const node = {
    id: 'Alice Cooper', name: 'Alice Cooper', type: 'band',
    city: 'Detroit', state: 'MI', country: 'USA',
    formedInCity: 'Phoenix', formedInState: 'AZ', formedInCountry: 'USA',
    alsoCities: [{ city: 'Los Angeles', state: 'CA', country: 'USA' }],
  };
  assert.deepEqual(exactPlaceMatchForNode(node, 'Detroit'), { role: 'home', label: 'Detroit, MI' });
  assert.deepEqual(exactPlaceMatchForNode(node, 'Phoenix'), { role: 'formed', label: 'Phoenix, AZ' });
  assert.equal(exactPlaceMatchForNode(node, 'Detro'), null);
});

test('King Diamond shape: low roster score carries the missing-names hole list', () => {
  // Aaron screenshot Dec 27: roster 33, Ours 6, MusicBrainz --,
  // Wikipedia --, Solid verified just now. "King Diamond roster
  // hurts" -- a score with no missing names shown reads as a verdict
  // on the graph instead of a hole list. Fixture shape: 6 of 18
  // source roster in graph = 33, 12 missing named.
  const source = [
    'King Diamond', 'Andy LaRocque', 'Michael Denner', 'Timi Hansen',
    'Mikkey Dee', 'Pete Blakk', 'Hal Patino', 'Snowy Shaw',
    'Herb Simonsen', 'Chris Estes', 'Darrin Anthony', 'John Luke Hebert',
    'Glen Drover', 'David Harbour', 'Matt Thompson', 'Mike Wead',
    'Pontus Egberg', 'Livia Zita',
  ];
  const ours = source.slice(0, 6);
  const r = scoreVerification(
    { name: 'King Diamond', city: 'Copenhagen', country: 'DNK', genre: 'heavy metal', years_active: '1985-present' },
    null, null,
    { ourMembers: ours, wikidataMembers: source.map((name) => ({ name })) },
  );
  assert.equal(r.breakdown.roster.ours, 6);
  assert.equal(r.breakdown.roster.source_total, 18);
  assert.equal(r.breakdown.roster.matched, 6);
  assert.equal(r.breakdown.roster.score, 33);
  assert.equal(r.breakdown.roster.missing_from_graph.length, 12);
  assert.ok(r.breakdown.roster.missing_from_graph.includes('Hal Patino'));
  assert.match(r.breakdown.roster.notes, /missing: Hal Patino/);
  // Panel renders the hole list, not just the score.
  assert.match(graphHtml, /Missing<\/span>/);
  assert.match(graphHtml, /missing\.join\(', '\)/);
});

// --- 5. Maiden exact fixture + refresh-in-flight race (Dec 27) -------------
// Aaron signed-in open fired the POST; fresh verdict landed overall 99
// (City/Genre/Years 100, Roster 95) at 2026-12-28T00:42:45Z, but the
// panel he read still showed City 80 / Genre 0 / Years 50. Scoring was
// already correct; a repopulate during refresh resurrected the old
// clickable badge because in-flight and done shared one guard set.

test('Maiden exact inputs score City/Genre/Years 100', () => {
  const band = {
    name: 'Iron Maiden', city: 'Leyton', country: 'GBR',
    genre: 'heavy metal, nwobhm', years_active: '1975-present',
  };
  const mb = {
    id: 'ca891d65-d9b0-4258-89f7-e6ba29d83767', name: 'Iron Maiden',
    type: 'Group', country: 'GB', score: 100,
    'begin-area': { name: 'Leyton' }, area: { name: 'United Kingdom' },
    'life-span': { begin: '1975-12-25', ended: null },
    tags: [{ name: 'heavy metal' }, { name: 'nwobhm' },
      { name: 'new wave of british heavy metal' }],
  };
  const wiki = {
    title: 'Iron Maiden',
    extract: 'Iron Maiden are an English heavy metal band formed in Leyton, East London, in 1975.',
    infobox: parseWikipediaInfobox(`{{Infobox musical artist
| name = Iron Maiden
| origin = [[London]], England
| genre = [[Heavy metal music|Heavy metal]]
| years_active = 1975–present
| current_members = {{flatlist|
* [[Steve Harris]]
* [[Dave Murray]]
}}
}}`),
  };
  const r = scoreVerification(band, mb, wiki, { ourMembers: ['Steve Harris', 'Dave Murray'], wikidataMembers: [] });
  assert.equal(r.breakdown.city.score, 100);
  assert.match(r.breakdown.city.matched, /home city \(Leyton\)/);
  assert.equal(r.breakdown.genre.score, 100);
  assert.equal(r.breakdown.years_active.score, 100);
});

test('refresh in-flight state survives repopulate; partial retries', () => {
  assert.match(graphHtml, /const verifyInFlight = new Set\(\)/);
  assert.match(graphHtml, /if \(verifyInFlight\.has\(bandId\)\) \{\s*renderProvenanceBadge\(node, verification, true\);/);
  assert.match(graphHtml, /verifyRetryAfter\.set\(bandId, Date\.now\(\) \+ 60 \* 1000\)/);
  assert.match(graphHtml, /verifyInFlight\.delete\(bandId\)/);
  // Done only on success, never at trigger time.
  assert.doesNotMatch(graphHtml, /async function triggerAutoVerify\(node, bandId, user\) \{\s*verifyInFlightOrDone\.add/);
  // Panel updates by node id, not object reference.
  assert.match(graphHtml, /nodeCardState\.node\.id === node\.id\) \{\s*const panelWasOpen/);
  // Pending panel labels previous scores honestly.
  assert.match(graphHtml, /scores below are the previous verdict/);
});

test('King Diamond Dec 27: roster filled 6->21 after verdict forces refresh', () => {
  const v = { overall_score: 87, verified_at: new Date(Date.now() - 30 * 60 * 1000).toISOString(),
    sources: { musicbrainz: {}, wikipedia: {} },
    breakdown: { roster: { ours: 6, score: 33 } }, roster_count: 21 };
  assert.equal(verificationNeedsRefresh(v), true);
  assert.equal(verificationNeedsRefresh({ ...v, roster_count: 6 }), false);
  assert.match(graphHtml, /verification\.roster_count !== breakdown\.roster\.ours/);
});
