// city-formation-v1: home/formation symmetry, member origin mirror,
// badge cosmetics (empty bar, mid-bio source strip, no-source label).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { scoreCityMatch, bandCityPlaces, scoreVerification } from '../netlify/functions/_verify_helpers.mjs';
import { stripBioSuffix, effectiveAttribution } from '../scripts/license-registry.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const graph = readFileSync(join(root, 'graph/index.html'), 'utf8');
const api = readFileSync(join(root, 'netlify/functions/bands_neon.mjs'), 'utf8');
const card = readFileSync(join(root, 'netlify/functions/graph-card.mjs'), 'utf8');
const sql = readFileSync(join(root, 'sql/city-formation-v1.sql'), 'utf8');

const alice = {
  name: 'Alice Cooper', city: 'Detroit', state: 'MI', country: 'USA',
  formed_in_city: 'Phoenix', formed_in_state: 'AZ', formed_in_country: 'USA',
  also_cities: [{ city: 'Los Angeles', state: 'CA', country: 'USA' }],
};

test('Alice Cooper: MusicBrainz Phoenix matches formation, City 100', () => {
  const r = scoreVerification(alice,
    { name: 'Alice Cooper', country: 'US', 'begin-area': { name: 'Phoenix' } }, null);
  assert.equal(r.breakdown.city.score, 100);
  assert.equal(r.breakdown.city.matched, 'formation city (Phoenix)');
  assert.match(r.breakdown.city.ours_detail, /Detroit \(home\)/);
  assert.match(r.breakdown.city.ours_detail, /formed in Phoenix/);
});

test('home match scores full and names home; also-city partial 50; no match 0', () => {
  assert.deepEqual(scoreCityMatch(alice, 'Detroit'),
    { score: 100, matched: 'home city (Detroit)', role: 'home', city: 'Detroit' });
  assert.equal(scoreCityMatch(alice, 'Los Angeles').score, 50);
  assert.match(scoreCityMatch(alice, 'Los Angeles').matched, /also-city/);
  assert.equal(scoreCityMatch(alice, 'Chicago').score, 0);
  assert.equal(scoreCityMatch(alice, ''), null);
});

test('places: home, formation, also — deduped, null-safe', () => {
  assert.deepEqual(bandCityPlaces(alice).map(p => p.role), ['home', 'formation', 'also']);
  assert.deepEqual(bandCityPlaces({ city: 'Seattle' }).map(p => p.role), ['home']);
  assert.deepEqual(bandCityPlaces({}), []);
  assert.deepEqual(bandCityPlaces(null), []);
});

test('mid-bio and mixed-source sentences strip only the source sentence', () => {
  assert.equal(
    stripBioSuffix('Bio text. Source: Wikipedia. More Cowbell paragraph.'),
    'Bio text. More Cowbell paragraph.');
  assert.equal(stripBioSuffix('Bio text. Source: Wikipedia and Discogs.'), 'Bio text.');
  assert.equal(stripBioSuffix('Bio text. Source: Wikipedia/Blabbermouth.'), 'Bio text.');
  assert.equal(stripBioSuffix('No source here.'), 'No source here.');
  assert.equal(effectiveAttribution({ bio: 'x. Source: Wikipedia. y.' }).source, 'wikipedia');
});

test('badge bar cannot render empty: [hidden] beats display:flex', () => {
  assert.ok(graph.includes('.node-card__provenance-badge[hidden] { display: none; }'));
});

test('no-source verification is not labelled Verified', () => {
  assert.ok(graph.includes("'Checked'"));
  assert.ok(graph.includes('no sources'));
});

test('card display: formed-in / from / also, search + scene symmetry', () => {
  assert.ok(graph.includes('formed in ${formed}'));
  assert.ok(graph.includes('from ${origin}'));
  assert.ok(graph.includes('function nodePlaces(node)'));
  assert.ok(graph.includes('nodeMatchesScene(node, currentScene)'));
  assert.ok(graph.includes('nodePlacesSearchText(node)'));
  assert.ok(graph.includes("makeCardRow('Also'"));
});

test('API carries formation + origin, tolerant pre-migration', () => {
  assert.ok(api.includes('formed_in_city, formed_in_state, formed_in_country, also_cities'));
  assert.ok(api.includes('origin_city, origin_state, origin_country, also_cities'));
  assert.ok(api.includes('formed_in|origin_|also_cities'));
  assert.ok(card.includes("'formed_in_city'"));
  assert.ok(card.includes("'origin_city'"));
  assert.ok(card.includes("'also_cities'"));
});

test('SQL: additive, identity untouched, Alice packet, coverage', () => {
  assert.ok(sql.includes('add column if not exists formed_in_city text'));
  assert.ok(sql.includes('add column if not exists origin_city text'));
  assert.ok(sql.includes("also_cities jsonb not null default '[]'::jsonb"));
  assert.ok(!/drop index|alter table bands drop|set city =/i.test(sql));
  assert.ok(sql.includes("formed_in_city = 'Phoenix'"));
  assert.ok(sql.includes("city = 'Detroit'"));
  assert.ok(sql.includes('formed_in_known'));
});
