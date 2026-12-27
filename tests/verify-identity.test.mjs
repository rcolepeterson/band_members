// verify-identity-v1 regression tests (Iron Maiden, Dec 27 2026).
// Maiden cached at Provisional 58, Wikipedia-only: MusicBrainz search
// shed load (503) past the old retry ladder, the degraded one-source
// result was persisted, and genre "heavy metal, nwobhm" was searched
// as one substring no source contains. Fixes are general, no band
// special cases; same-name bands must stay separate.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  fetchMusicBrainz,
  parseWikipediaInfobox,
  scoreVerification,
  splitGenres,
} from '../netlify/functions/_verify_helpers.mjs';

const fakeJson = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body,
});

const maidenBand = {
  name: 'Iron Maiden', city: 'Leyton', country: 'GBR',
  genre: 'heavy metal, nwobhm', years_active: '1975-present',
};
const maidenMb = {
  id: 'mb-maiden', name: 'Iron Maiden', type: 'Group', country: 'GB', score: 100,
  'begin-area': { name: 'Leyton' }, area: { name: 'United Kingdom' },
  'life-span': { begin: '1975-12-25', ended: null },
  tags: [{ name: 'rock' }, { name: 'heavy metal' }, { name: 'metal' }],
};
const maidenWiki = {
  title: 'Iron Maiden',
  extract: 'Iron Maiden are an English heavy metal band formed in Leyton, East London, in 1975. As pioneers of the new wave of British heavy metal movement, they released Platinum albums.',
  infobox: { origin: 'London, England', genres: ['Heavy metal'], years_active: '1975–present' },
};

test('Iron Maiden fixture scores Solid-range with both sources', () => {
  const r = scoreVerification(maidenBand, maidenMb, maidenWiki);
  assert.equal(r.breakdown.name.score, 100);
  assert.equal(r.breakdown.country.score, 100);
  assert.equal(r.breakdown.city.score, 100);
  assert.match(r.breakdown.city.matched, /home city \(Leyton\)/);
  assert.ok(r.breakdown.genre.score >= 80, `genre ${r.breakdown.genre.score}`);
  assert.equal(r.breakdown.years_active.score, 100);
  assert.ok(r.overall_score >= 85, `overall ${r.overall_score} should be Solid`);
});

test('Maiden Wikipedia-only still scores genre and city honestly', () => {
  const r = scoreVerification(maidenBand, null, maidenWiki);
  assert.ok(r.breakdown.genre.score > 0, 'multi-genre string must not score 0');
  assert.equal(r.breakdown.city.score, 80); // Leyton mentioned; infobox origin London reported
  assert.equal(r.breakdown.city.wikipedia, 'London, England');
});

test('splitGenres splits multi-genre strings', () => {
  assert.deepEqual(splitGenres('heavy metal, nwobhm'), ['heavy metal', 'nwobhm']);
  assert.deepEqual(splitGenres('grunge'), ['grunge']);
  assert.deepEqual(splitGenres(''), []);
});

test('parseWikipediaInfobox reads origin, hlist genres, years', () => {
  const text = `{{Infobox musical artist
| name = Example
| origin = [[London]], England
| genre = {{hlist|[[Heavy metal music|Heavy metal]]|[[NWOBHM]]}}
| years_active = 1975–present
}}`;
  const box = parseWikipediaInfobox(text);
  assert.equal(box.origin, 'London, England');
  assert.deepEqual(box.genres, ['Heavy metal', 'NWOBHM']);
  assert.match(box.years_active, /1975/);
});

test('fetchMusicBrainz rides out 503 load-shedding', async () => {
  let calls = 0;
  const fetchImpl = async () => {
    calls += 1;
    if (calls <= 2) return fakeJson(503, { error: 'busy' });
    return fakeJson(200, { artists: [maidenMb] });
  };
  const r = await fetchMusicBrainz('Iron Maiden', { country: 'GBR', fetchImpl });
  assert.equal(r.ok, true);
  assert.equal(r.artist.id, 'mb-maiden');
  assert.equal(calls, 3);
});

test('same-name candidates: area corroboration picks our city, never merges', async () => {
  const fetchImpl = async () => fakeJson(200, { artists: [
    { id: 'skidrow-nj', name: 'Skid Row', type: 'Group', country: 'US', score: 100, 'begin-area': { name: 'Toms River' } },
    { id: 'skidrow-ie', name: 'Skid Row', type: 'Group', country: 'IE', score: 95, 'begin-area': { name: 'Dublin' } },
  ] });
  const ie = await fetchMusicBrainz('Skid Row', {
    country: 'IRL', places: [{ city: 'Dublin', role: 'home' }], fetchImpl,
  });
  assert.equal(ie.artist.id, 'skidrow-ie');
  const us = await fetchMusicBrainz('Skid Row', {
    country: 'USA', places: [{ city: 'Toms River', role: 'home' }], fetchImpl,
  });
  assert.equal(us.artist.id, 'skidrow-nj');
});

test('Sweet Water vs Sweetwater stay distinct identities', async () => {
  const fetchImpl = async () => fakeJson(200, { artists: [
    { id: 'sweetwater-la', name: 'Sweetwater', type: 'Group', country: 'US', score: 100, 'begin-area': { name: 'Los Angeles' } },
    { id: 'sweet-water-sea', name: 'Sweet Water', type: 'Group', country: 'US', score: 98, 'begin-area': { name: 'Seattle' } },
  ] });
  const r = await fetchMusicBrainz('Sweet Water', {
    country: 'USA', places: [{ city: 'Seattle', role: 'home' }], fetchImpl,
  });
  assert.equal(r.artist.id, 'sweet-water-sea');
});

test('famous-band fixtures stay high (Metallica, Alice Cooper formation match)', () => {
  const metallica = scoreVerification(
    { name: 'Metallica', city: 'San Francisco', formed_in_city: 'Los Angeles', country: 'USA', genre: 'heavy metal, thrash metal', years_active: '1981-present' },
    { id: 'm', name: 'Metallica', type: 'Group', country: 'US', 'begin-area': { name: 'Los Angeles' }, 'life-span': { begin: '1981', ended: false }, tags: [{ name: 'heavy metal' }, { name: 'thrash metal' }] },
    { title: 'Metallica', extract: 'Metallica is an American heavy metal band formed in Los Angeles in 1981.', infobox: { origin: 'Los Angeles, California, U.S.', genres: ['Heavy metal', 'thrash metal'], years_active: '1981–present' } },
  );
  assert.ok(metallica.overall_score >= 85, `Metallica ${metallica.overall_score}`);
  assert.match(metallica.breakdown.city.matched, /formation city/);

  const alice = scoreVerification(
    { name: 'Alice Cooper', city: 'Detroit', formed_in_city: 'Phoenix', country: 'USA', genre: 'hard rock', years_active: '1964-present' },
    { id: 'a', name: 'Alice Cooper', type: 'Group', country: 'US', 'begin-area': { name: 'Phoenix' }, tags: [{ name: 'hard rock' }] },
    { title: 'Alice Cooper', extract: 'Alice Cooper is an American rock band formed in Phoenix, Arizona.', infobox: { origin: 'Phoenix, Arizona, U.S.', genres: ['Hard rock'], years_active: '1964–present' } },
  );
  assert.equal(alice.breakdown.city.score, 100);
  assert.match(alice.breakdown.city.matched, /formation city \(Phoenix\)/);
});

test('roster field: Wikidata roster recall, extras not penalized, holes named', () => {
  const ours = ['Steve Harris', 'Dave Murray', 'Paul Todd', 'Simon Dawson', 'Bruce Dickinson'];
  const wd = [{ name: 'Steve Harris' }, { name: 'Dave Murray' }, { name: 'Bruce Dickinson' }, { name: 'Michael Kenney' }];
  const r = scoreVerification(maidenBand, maidenMb, maidenWiki, { ourMembers: ours, wikidataMembers: wd });
  assert.ok(r.breakdown.roster);
  assert.deepEqual(r.breakdown.roster.missing_from_graph, ['Michael Kenney']);
  assert.ok(r.breakdown.roster.score < 100);
  const full = scoreVerification(maidenBand, maidenMb, maidenWiki, {
    ourMembers: [...ours, 'Michael Kenney'], wikidataMembers: wd,
  });
  assert.equal(full.breakdown.roster.score, 100);
});
