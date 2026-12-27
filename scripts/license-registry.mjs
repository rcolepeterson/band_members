// license-attribution-v1: source -> license registry, stored once,
// rendered everywhere (bio credit line + provenance card license row).
// Terms verified 2026-12-27; see ship prep license-registry.md.
// graph/index.html carries an inline mirror of this table (its card
// code is a classic inline script); tests/license-attribution.test.mjs
// pins the two copies to the same source vocabulary and badges.

export const LICENSE_REGISTRY = {
  wikipedia: {
    label: 'Wikipedia',
    license: 'CC BY-SA 4.0',
    licenseBadge: 'CC BY-SA',
    licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
    creditPrefix: 'Bio',
    thirdParty: true,
  },
  wikidata: {
    label: 'Wikidata',
    license: 'CC0',
    licenseBadge: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    creditPrefix: 'Data',
    thirdParty: true,
    // Structured data only; other-namespace text is CC BY-SA and is
    // never used or badged here.
    scope: 'structured-data-only',
  },
  musicbrainz: {
    label: 'MusicBrainz',
    license: 'CC0',
    licenseBadge: 'CC0',
    licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/',
    creditPrefix: 'Data',
    thirdParty: true,
    // Core data only. Supplementary data (annotations/tags/ratings)
    // is CC BY-NC-SA 3.0 and must never carry the CC0 badge.
    scope: 'core-data-only',
  },
  discogs: {
    label: 'Discogs',
    license: null, // credit-only, no license badge
    licenseBadge: null,
    licenseUrl: null,
    creditPrefix: 'Data provided by',
    thirdParty: true,
    provenanceOnly: true,
  },
  'hand-built': {
    label: 'Six Degrees',
    license: null,
    licenseBadge: null,
    licenseUrl: null,
    thirdParty: false,
  },
  user: {
    label: 'Contributor',
    license: null,
    licenseBadge: null,
    licenseUrl: null,
    thirdParty: false,
  },
  unverified: {
    label: 'Source unverified',
    license: null,
    licenseBadge: null,
    licenseUrl: null,
    thirdParty: false,
  },
};

export const BIO_SOURCES = Object.keys(LICENSE_REGISTRY);

const WIKI_SUFFIX_RE = /\s*source:\s*wikipedia\.?\s*$/i;
// city-formation-v1: source sentence may sit mid-bio or name extra
// sources; strip the whole sentence wherever it sits (render-time).
const WIKI_SOURCE_SENTENCE_RE = /[ \t]*source:\s*wikipedia\b[^.\n]*\.?[ \t]*/gi;

export function hasWikiSuffix(bio) {
  return /source:\s*wikipedia\b/i.test(String(bio || ''));
}

// Render-time only: stored bios are never destructively edited in v1.
export function stripBioSuffix(bio) {
  return String(bio || '')
    .replace(WIKI_SOURCE_SENTENCE_RE, ' ')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Effective attribution for a node/row. An explicit bio_source wins.
// The only inference allowed is the bio's own in-text "Source:
// Wikipedia" suffix — evidence inside the record itself. Unknown
// stays unverified; never relabelled.
export function effectiveAttribution(record) {
  const r = record || {};
  const source = BIO_SOURCES.includes(r.bioSource || r.bio_source)
    ? (r.bioSource || r.bio_source)
    : null;
  if (source && source !== 'unverified') {
    return {
      source,
      sourceUrl: r.bioSourceUrl || r.bio_source_url || null,
      license: r.bioLicense || r.bio_license || LICENSE_REGISTRY[source].license,
      attributedAt: r.bioAttributedAt || r.bio_attributed_at || null,
      inferredFromSuffix: false,
    };
  }
  if (hasWikiSuffix(r.bio)) {
    return {
      source: 'wikipedia',
      sourceUrl: r.bioSourceUrl || r.bio_source_url || null,
      license: 'CC BY-SA 4.0',
      attributedAt: r.bioAttributedAt || r.bio_attributed_at || null,
      inferredFromSuffix: true,
    };
  }
  return { source: 'unverified', sourceUrl: null, license: null, attributedAt: null, inferredFromSuffix: false };
}

// Credit line model, or null when no third-party credit is owed
// (hand-built/user/unverified/discogs-provenance-only).
export function creditLine(record) {
  const attr = effectiveAttribution(record);
  const reg = LICENSE_REGISTRY[attr.source];
  if (!reg || !reg.thirdParty || reg.provenanceOnly) return null;
  return {
    text: `${reg.creditPrefix}: ${reg.label}, ${reg.licenseBadge}`,
    source: attr.source,
    sourceUrl: attr.sourceUrl,
    licenseBadge: reg.licenseBadge,
    licenseUrl: reg.licenseUrl,
  };
}

// Verification grade for the one badge. Conflicts outrank score.
export function verificationGrade(verification) {
  if (!verification || typeof verification.overall_score !== 'number') return null;
  const conflicts = Array.isArray(verification.conflicts) ? verification.conflicts : [];
  const score = verification.overall_score;
  if (conflicts.length || score < 40) return 'Conflict';
  if (score >= 85) return 'Solid';
  if (score >= 60) return 'Good';
  return 'Provisional';
}

export function sourceCount(verification) {
  const s = (verification && verification.sources) || {};
  return ['musicbrainz', 'wikipedia', 'wikidata', 'discogs']
    .filter(k => s[k] && (s[k].url || s[k].mbid || s[k].title)).length;
}
