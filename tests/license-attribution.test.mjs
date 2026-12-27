// license-attribution-v1: registry, credit line, grade, SQL packet,
// API select, and card UI wiring. Attribution must never be invented:
// unknown bios stay unverified; only an explicit bio_source or the
// bio's own in-text suffix may produce a credit line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  LICENSE_REGISTRY, BIO_SOURCES, effectiveAttribution, creditLine,
  stripBioSuffix, verificationGrade, sourceCount,
} from '../scripts/license-registry.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const graph = readFileSync(join(root, 'graph/index.html'), 'utf8');
const api = readFileSync(join(root, 'netlify/functions/bands_neon.mjs'), 'utf8');
const sql = readFileSync(join(root, 'sql/license-attribution-v1.sql'), 'utf8');

test('registry vocabulary matches SQL check constraint', () => {
  for (const src of BIO_SOURCES) assert.ok(sql.includes(`'${src}'`), src);
});

test('discogs is credit-only, never license-badged', () => {
  assert.equal(LICENSE_REGISTRY.discogs.licenseBadge, null);
  assert.equal(creditLine({ bio: 'x', bioSource: 'discogs' }), null);
});

test('musicbrainz/wikidata badges are scoped CC0', () => {
  assert.equal(LICENSE_REGISTRY.musicbrainz.scope, 'core-data-only');
  assert.equal(LICENSE_REGISTRY.wikidata.scope, 'structured-data-only');
});

test('explicit wikipedia source produces linked credit model', () => {
  const c = creditLine({ bio: 'Bio text.', bioSource: 'wikipedia', bioSourceUrl: 'https://en.wikipedia.org/wiki/X' });
  assert.equal(c.text, 'Bio: Wikipedia, CC BY-SA');
  assert.equal(c.sourceUrl, 'https://en.wikipedia.org/wiki/X');
  assert.match(c.licenseUrl, /by-sa\/4\.0/);
});

test('in-text suffix is the only allowed inference', () => {
  const attr = effectiveAttribution({ bio: 'Text. Source: Wikipedia.' });
  assert.equal(attr.source, 'wikipedia');
  assert.equal(attr.inferredFromSuffix, true);
  assert.equal(stripBioSuffix('Text. Source: Wikipedia.'), 'Text.');
});

test('unknown bio stays unverified with no credit line', () => {
  assert.equal(effectiveAttribution({ bio: 'Probably from somewhere.' }).source, 'unverified');
  assert.equal(creditLine({ bio: 'Probably from somewhere.' }), null);
  assert.equal(creditLine({ bio: 'x', bioSource: 'hand-built' }), null);
  assert.equal(creditLine({ bio: 'x', bioSource: 'user' }), null);
});

test('grades: Solid/Good/Provisional/Conflict, conflicts outrank score', () => {
  assert.equal(verificationGrade({ overall_score: 100 }), 'Solid');
  assert.equal(verificationGrade({ overall_score: 85 }), 'Solid');
  assert.equal(verificationGrade({ overall_score: 60 }), 'Good');
  assert.equal(verificationGrade({ overall_score: 59 }), 'Provisional');
  assert.equal(verificationGrade({ overall_score: 39 }), 'Conflict');
  assert.equal(verificationGrade({ overall_score: 100, conflicts: [{ type: 'x' }] }), 'Conflict');
  assert.equal(verificationGrade(null), null);
});

test('source count counts linked sources only', () => {
  assert.equal(sourceCount({ sources: { musicbrainz: { url: 'u' }, wikipedia: { url: 'u' } } }), 2);
  assert.equal(sourceCount({ sources: {} }), 0);
});

test('graph card: one badge, credit line, license row, no text-link toggle', () => {
  assert.ok(graph.includes('node-card__provenance-badge'));
  assert.ok(graph.includes('bio-credit-line'));
  assert.ok(graph.includes('verify-license-row'));
  assert.ok(graph.includes('makeBioRow(node)'));
  assert.ok(!graph.includes("nodeCardVerifyToggle.textContent = 'Show verification details'"));
  assert.ok(graph.includes('Bio source unverified'));
  // inline registry mirror carries same vocabulary
  for (const src of BIO_SOURCES) assert.ok(graph.includes(`${src}:`) || graph.includes(`'${src}':`), src);
});

test('api selects attribution fields and tolerates missing columns', () => {
  assert.ok(api.includes('bio_source, bio_source_url, bio_license, bio_attributed_at'));
  assert.ok(api.includes('attribution columns missing, serving without them'));
});

test('sql is idempotent and backfills suffix evidence only', () => {
  assert.ok(sql.includes('add column if not exists bio_source'));
  assert.ok(sql.includes("bio ~* 'source:[[:space:]]*wikipedia"));
  assert.ok(!/update bands\s+set bio_source = 'wikipedia'[^;]*where bio_source is null\s*;/i.test(sql));
});
