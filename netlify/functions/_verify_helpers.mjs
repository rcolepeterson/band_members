// Shared helpers for the cross-check feature (PR 4a).
//
// Why this file exists: verify_band.mjs is the HTTP endpoint (auth, DB
// I/O, caching); everything that's pure computation or external-API
// plumbing lives here instead, so it can be unit tested without a database
// or network access (tests mock fetchMusicBrainz/fetchWikipedia's
// dependency, the global fetch, not these functions themselves).
//
// Design note on "lock" vs "cross-check": per the product design, this is
// NOT a lock that blocks edits. It's a read-only verification RESULT
// (score + breakdown) computed by comparing our band row against
// MusicBrainz (primary, structured) and Wikipedia (secondary, fuzzy
// corroboration). Nothing here mutates band data.

// Transient MusicBrainz conditions: the service is up but shedding load, or we
// have been asked to slow down. Anything else is a real answer.
export const MB_RETRY_STATUSES = new Set([429, 502, 503, 504]);
// Iron Maiden, Dec 27 2026: MusicBrainz search shed load (503) for ~6s
// across four attempts before answering with a perfect match (Leyton,
// heavy metal, 1975). The old 600/1200ms ladder gave up inside the shed
// window and the Wikipedia-only result was cached as Provisional.
// Longer ladder; callers with a batch budget pass fewer retries.
export const MB_RETRY_DELAYS_MS = Object.freeze([1000, 2500, 5000]);
export const MB_MAX_RETRIES = MB_RETRY_DELAYS_MS.length;

function sleepMs(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const MUSICBRAINZ_USER_AGENT = 'bandmembers-bot/1.0 (https://sixdegreesofrock.com; vimana17@gmail.com)';
const WIKIPEDIA_USER_AGENT = MUSICBRAINZ_USER_AGENT;

// --- Normalization utilities -------------------------------------------------
// Kept pure and dependency-free so they're trivially testable and reusable
// between scoring and the live fetch helpers.

// Lowercase + trim + strip a leading "The " — the most common source of
// spurious name mismatches between our data, MusicBrainz, and Wikipedia
// (e.g. "The Melvins" vs "Melvins").
export function normalizeBandName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.trim().toLowerCase().replace(/^the\s+/, '');
}

// Wikipedia titles frequently carry a disambiguation suffix like
// " (band)" or " (American band)" — strip any trailing parenthetical
// before comparing names.
export function stripWikipediaDisambiguation(title) {
  if (typeof title !== 'string') return '';
  return title.replace(/\s*\([^)]*\)\s*$/, '').trim();
}

// Small ISO-3166 alpha-3 <-> alpha-2 lookup covering the top ~20 countries
// likely to appear in the source CSV (and a few more common ones for
// robustness). MusicBrainz's `country` field is alpha-2; our data stores
// alpha-3 (see bands_create.mjs's normalizeCountryCode). Not exhaustive —
// this is a hobby-scale app, not a full ISO table.
export const COUNTRY_ALPHA3_TO_ALPHA2 = {
  USA: 'US',
  GBR: 'GB',
  CAN: 'CA',
  AUS: 'AU',
  DEU: 'DE',
  IRL: 'IE',
  NOR: 'NO',
  SWE: 'SE',
  NZL: 'NZ',
  ZAF: 'ZA',
  FRA: 'FR',
  ITA: 'IT',
  ESP: 'ES',
  NLD: 'NL',
  JPN: 'JP',
  MEX: 'MX',
  BRA: 'BR',
  FIN: 'FI',
  DNK: 'DK',
  BEL: 'BE',
  CHE: 'CH',
  AUT: 'AT',
  PRT: 'PT',
  POL: 'PL',
  RUS: 'RU',
};
// Reverse lookup, derived rather than duplicated so the two tables can
// never drift apart.
export const COUNTRY_ALPHA2_TO_ALPHA3 = Object.fromEntries(
  Object.entries(COUNTRY_ALPHA3_TO_ALPHA2).map(([a3, a2]) => [a2, a3])
);

export function canonicalizeCountryCode(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toUpperCase();
  if (!trimmed) return '';
  if (trimmed.length === 3) return trimmed; // already alpha-3 (our schema)
  if (trimmed.length === 2) return COUNTRY_ALPHA2_TO_ALPHA3[trimmed] || trimmed;
  return trimmed;
}

// True if an alpha-3 (ours) and alpha-2 (MusicBrainz) code refer to the
// same country.
export function countryCodesMatch(alpha3, alpha2) {
  if (!alpha3 || !alpha2) return false;
  const mapped = COUNTRY_ALPHA3_TO_ALPHA2[alpha3.trim().toUpperCase()];
  return Boolean(mapped) && mapped === alpha2.trim().toUpperCase();
}

// Parse our free-form years_active string into { start, end, present }.
// Accepts: '1987-1994', '1987–1994' (en dash), '1987-', '1987', '1987-present'.
// `end` is null when open-ended; `present` is true when explicitly marked
// ongoing (trailing '-' or the literal word 'present').
export function parseYearsActive(raw) {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/–/g, '-'); // normalize en dash to hyphen
  if (!cleaned) return null;

  const rangeMatch = /^(\d{4})\s*-\s*(\d{4}|present)?$/i.exec(cleaned);
  if (rangeMatch) {
    const start = rangeMatch[1];
    const endRaw = rangeMatch[2];
    if (!endRaw) return { start, end: null, present: true };
    if (/present/i.test(endRaw)) return { start, end: null, present: true };
    return { start, end: endRaw, present: false };
  }

  const singleYear = /^(\d{4})$/.exec(cleaned);
  if (singleYear) return { start: singleYear[1], end: null, present: false };

  return null; // unparseable — caller treats as "no data"
}

// --- Levenshtein-ish edit distance -------------------------------------------
// Standard dynamic-programming edit distance. Used for fuzzy name scoring
// per the spec: "100 - edit distance * 10, floored at 0".
export function editDistance(a, b) {
  const s = String(a || '');
  const t = String(b || '');
  const m = s.length;
  const n = t.length;
  if (m === 0) return n;
  if (n === 0) return m;

  let prevRow = new Array(n + 1);
  let curRow = new Array(n + 1);
  for (let j = 0; j <= n; j++) prevRow[j] = j;

  for (let i = 1; i <= m; i++) {
    curRow[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = s[i - 1] === t[j - 1] ? 0 : 1;
      curRow[j] = Math.min(
        prevRow[j] + 1, // deletion
        curRow[j - 1] + 1, // insertion
        prevRow[j - 1] + cost // substitution
      );
    }
    [prevRow, curRow] = [curRow, prevRow];
  }
  return prevRow[n];
}

// Score a pair of normalized name strings 0-100. 100 on exact match,
// otherwise decays by 10 points per edit-distance unit, floored at 0.
export function scoreNameMatch(oursNormalized, theirsNormalized) {
  if (!oursNormalized || !theirsNormalized) return null;
  if (oursNormalized === theirsNormalized) return 100;
  const dist = editDistance(oursNormalized, theirsNormalized);
  return Math.max(0, 100 - dist * 10);
}

// --- External fetch helpers ---------------------------------------------------
// Both wrapped so verify_band.mjs (and tests) can mock the single
// `fetchImpl` dependency instead of the global fetch, and so 429s get a
// consistent, greppable log line.

function logIfRateLimited(serviceName, status) {
  if (status === 429) {
    // Explicit, greppable prefix per the task's production-logging ask.
    console.error(`external service rate limited: ${serviceName} returned 429`);
  }
}

// Search MusicBrainz for a band by name (+ optional country disambiguation)
// and return the best-matching artist object, or null if nothing usable
// came back. `fetchImpl` defaults to global fetch; tests inject a mock.
export async function fetchMusicBrainz(bandName, { country, places = [], fetchImpl = fetch, retries = MB_MAX_RETRIES } = {}) {
  const name = typeof bandName === 'string' ? bandName.trim() : '';
  if (!name) return { ok: false, error: 'no band name provided' };

  const alpha2 = country ? COUNTRY_ALPHA3_TO_ALPHA2[country.trim().toUpperCase()] : null;
  // Exact artist-field query first: unquoted terms let unrelated artists
  // sharing a word crowd the top 5. Plain-name fallback only when the
  // exact query legitimately finds nothing (never on transport failure).
  const queries = [`artist:"${name.replace(/"/g, '')}"`, name]
    .map(q => (alpha2 ? `${q} AND country:${alpha2}` : q));

  for (let qi = 0; qi < queries.length; qi += 1) {
    const url = `https://musicbrainz.org/ws/2/artist/?query=${encodeURIComponent(queries[qi])}&fmt=json&limit=10`;
    let res;
    let lastError = null;
    for (let attempt = 0; attempt <= retries; attempt += 1) {
      if (attempt > 0) await sleepMs(MB_RETRY_DELAYS_MS[attempt - 1] ?? 5000);
      try {
        res = await fetchImpl(url, { headers: { 'User-Agent': MUSICBRAINZ_USER_AGENT } });
      } catch (err) {
        lastError = `network error contacting musicbrainz: ${err && err.message ? err.message : err}`;
        res = null;
        continue;
      }
      logIfRateLimited('musicbrainz', res.status);
      if (res.ok) break;
      lastError = `musicbrainz returned ${res.status}`;
      if (!MB_RETRY_STATUSES.has(res.status)) return { ok: false, error: lastError };
      res = null;
    }
    if (!res) return { ok: false, error: lastError || 'musicbrainz unreachable' };

    let data;
    try {
      data = await res.json();
    } catch (err) {
      return { ok: false, error: 'musicbrainz returned invalid JSON' };
    }
    const artists = Array.isArray(data.artists) ? data.artists : [];
    if (!artists.length) continue; // try the looser query

    // Evaluate EVERY candidate, not just the first Group/Person: exact
    // name first, then type, country corroboration, and home/formation/
    // also-city area corroboration. Same-name bands stay separate
    // because area+country break ties toward OUR band's places; a
    // same-name band from another city scores lower, never merged.
    const oursNorm = normalizeBandName(name);
    const placeNames = (Array.isArray(places) ? places : [])
      .map(pl => (typeof pl === 'string' ? pl : pl && pl.city) || '')
      .map(c => c.trim().toLowerCase()).filter(Boolean);
    let best = null;
    for (const candidate of artists) {
      if (!candidate || !candidate.name) continue;
      const nameScore = scoreNameMatch(oursNorm, normalizeBandName(candidate.name));
      if (nameScore === null || nameScore < MB_NAME_QUALITY_FLOOR) continue;
      let total = nameScore;
      if (candidate.type === 'Group') total += 20;
      else if (candidate.type === 'Person') total += 10;
      if (alpha2 && candidate.country) total += candidate.country === alpha2 ? 15 : -20;
      const areas = [candidate['begin-area'] && candidate['begin-area'].name,
                     candidate.area && candidate.area.name]
        .filter(Boolean).map(a => a.toLowerCase());
      if (placeNames.some(pn => areas.some(a => a.includes(pn) || pn.includes(a)))) total += 20;
      total += (Number(candidate.score) || 0) / 10;
      if (!best || total > best.total) best = { candidate, total };
    }
    if (best) return { ok: true, artist: best.candidate };
    // Candidates existed but none plausible; looser query won't help.
    return { ok: true, artist: null };
  }
  return { ok: true, artist: null };
}

// Reject MusicBrainz candidates whose normalized-name score is below this
// floor. 40 is loose enough to accept small variants (typo, punctuation,
// missing "the") while rejecting completely different bands returned by
// MB's fuzzy search.
export const MB_NAME_QUALITY_FLOOR = 40;

// Reject Wikipedia summary-search fallbacks whose title shares no
// meaningful tokens with our band name. Wikipedia's search often returns
// unrelated but keyword-adjacent pages ("Christ on a Crutch" -> "Nate
// Mendel") which would otherwise silently poison the name score.
export function wikipediaTitleIsPlausibleMatch(bandName, title) {
  const stopwords = new Set(['the', 'a', 'an', 'and', 'of', 'in', 'on', 'to']);
  const tokenize = s => new Set(
    s.toLowerCase().split(/\W+/).filter(t => t && !stopwords.has(t))
  );
  const ours = tokenize(bandName || '');
  const theirs = tokenize(title || '');
  if (!ours.size || !theirs.size) return false;
  // Require at least one significant (non-stopword) token to overlap.
  for (const tok of ours) if (theirs.has(tok)) return true;
  return false;
}


// Parse the musical-artist infobox from section-0 wikitext: origin,
// genre list, years_active. The summary extract alone cannot answer
// genre/origin structured questions (Iron Maiden: infobox genre
// "Heavy metal", origin "London, England", while the extract says
// formed in Leyton — both true, different fields).
export function parseWikipediaInfobox(wikitext) {
  if (typeof wikitext !== 'string' || !/infobox/i.test(wikitext)) return null;
  const fields = {};
  let current = null;
  for (const line of wikitext.split('\n')) {
    const m = /^\|\s*([a-z_]+)\s*=\s*(.*)$/i.exec(line);
    if (m) { current = m[1].toLowerCase(); fields[current] = m[2]; }
    else if (current && /^\*/.test(line.trim())) fields[current] += '\n' + line.trim();
    else if (/^}}/.test(line.trim())) current = null;
  }
  const clean = raw => String(raw || '')
    .replace(/<!--[^]*?-->/g, ' ')
    .replace(/<ref[^>]*>[^]*?<\/ref>/g, ' ')
    .replace(/<ref[^>]*\/>/g, ' ')
    .replace(/\[\[[^\]|]*\|([^\]]+)\]\]/g, '$1')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/\{\{(?:flatlist|hlist|plainlist|ubl)\|?/gi, ' ')
    .replace(/\{\{[^}]*\}\}/g, ' ')
    .replace(/<br\s*\/?>/gi, ', ')
    .replace(/\s+/g, ' ')
    .trim();
  // verify-refresh-v1: infobox member fields carry template junk --
  // Rush current_members ends with {{small|(see [[List of Rush band
  // members|Band members section]])}}. The old listOf stripped only
  // list templates and bare }}, leaving "{{small" and "(see Band
  // members section...)" as fake roster names (Rush roster 6/8=75
  // instead of 6/6=100). Strip every non-list template whole
  // (innermost first, so nesting collapses), then drop any token
  // that is still template/see-section debris.
  const stripTemplates = raw => {
    let out = String(raw || '');
    for (let i = 0; i < 8; i++) {
      const next = out.replace(/\{\{(?!flatlist|hlist|plainlist|ubl\b)[^{}]*\}\}/gi, ' ');
      if (next === out) break;
      out = next;
    }
    return out;
  };
  const isJunkToken = x => !x || x.includes('{{') || x.includes('}}')
    || /^\(?\s*see\b/i.test(x) || /\bsection\)?$/i.test(x);
  const listOf = raw => clean(stripTemplates(raw)
      .replace(/\[\[[^\]|]*\|([^\]]+)\]\]/g, '$1')
      .replace(/\[\[([^\]]+)\]\]/g, '$1')
      .replace(/\{\{(?:flatlist|hlist|plainlist|ubl)\|/gi, '')
      .replace(/\}\}/g, '')
      .replace(/^\*\s*/gm, ', '))
    .split(/[,;|\n]/).map(x => x.replace(/^\*\s*/, '').trim())
    .filter(x => x && !isJunkToken(x));
  const memberList = raw => listOf(raw)
    .filter(x => !/^list of/i.test(x) && !/former members/i.test(x)
      && !/band members/i.test(x));
  const origin = clean(fields.origin);
  const genres = listOf(fields.genre);
  const years = clean(fields.years_active || fields.yearsactive);
  const currentMembers = memberList(fields.current_members);
  const pastMembers = memberList(fields.past_members);
  if (!origin && !genres.length && !years && !currentMembers.length) return null;
  return {
    origin: origin || null, genres, years_active: years || null,
    current_members: currentMembers, past_members: pastMembers,
  };
}

async function attachInfobox(page, fetchImpl) {
  if (!page || !page.title) return page;
  try {
    const url = `https://en.wikipedia.org/w/api.php?action=parse&page=${encodeURIComponent(page.title.replace(/\s+/g, '_'))}&prop=wikitext&section=0&format=json`;
    const res = await fetchImpl(url, { headers: { 'User-Agent': WIKIPEDIA_USER_AGENT } });
    if (!res.ok) return page;
    const data = await res.json();
    const text = data && data.parse && data.parse.wikitext && data.parse.wikitext['*'];
    const infobox = parseWikipediaInfobox(text);
    if (infobox) page.infobox = infobox;
  } catch { /* infobox is corroboration, never fatal */ }
  return page;
}

// Fetch a Wikipedia summary for a band. Tries the direct summary endpoint
// with a couple of common title guesses first (fast path, no search call
// needed for the common case), then falls back to the search API to find
// the right page. Returns { ok, page } where page is null if nothing found.
export async function fetchWikipedia(bandName, { fetchImpl = fetch } = {}) {
  const name = typeof bandName === 'string' ? bandName.trim() : '';
  if (!name) return { ok: false, error: 'no band name provided' };

  const directCandidates = [`${name} (band)`, name];

  for (const candidate of directCandidates) {
    const title = candidate.replace(/\s+/g, '_');
    const url = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title)}`;
    let res;
    try {
      res = await fetchImpl(url, { headers: { 'User-Agent': WIKIPEDIA_USER_AGENT } });
    } catch (err) {
      return { ok: false, error: `network error contacting wikipedia: ${err && err.message ? err.message : err}` };
    }
    logIfRateLimited('wikipedia', res.status);
    if (res.status === 429) return { ok: false, error: 'wikipedia rate limited' };
    if (res.ok) {
      let data;
      try {
        data = await res.json();
      } catch {
        continue;
      }
      // Disambiguation pages have no useful extract; skip them.
      // Also skip pages whose title Wikipedia silently redirected us to a
      // completely unrelated topic ("Alice_Mudgarden" -> "Sap (EP)",
      // "Bingo_Hand_Job" -> "R.E.M."). Wikipedia's summary endpoint chases
      // redirects server-side and returns the redirected page's title in
      // `data.title`, so we can detect these by checking the returned
      // title against our band name with the same plausibility filter we
      // use on the search fallback.
      if (data && data.type !== 'disambiguation' && data.extract) {
        const returnedTitle = data.title || '';
        if (wikipediaTitleIsPlausibleMatch(name, returnedTitle)) {
          return { ok: true, page: await attachInfobox(data, fetchImpl) };
        }
      }
    }
    // 404, unusable payload, or unrelated redirect target -> try next candidate.
  }

  // Fall back to the search API to find the right page title.
  const searchUrl = `https://en.wikipedia.org/w/api.php?action=query&format=json&list=search&srsearch=${encodeURIComponent(name + ' band')}&srlimit=3`;
  let searchRes;
  try {
    searchRes = await fetchImpl(searchUrl, { headers: { 'User-Agent': WIKIPEDIA_USER_AGENT } });
  } catch (err) {
    return { ok: false, error: `network error contacting wikipedia search: ${err && err.message ? err.message : err}` };
  }
  logIfRateLimited('wikipedia', searchRes.status);
  if (!searchRes.ok) return { ok: false, error: `wikipedia search returned ${searchRes.status}` };

  let searchData;
  try {
    searchData = await searchRes.json();
  } catch {
    return { ok: false, error: 'wikipedia search returned invalid JSON' };
  }

  const hits = searchData && searchData.query && Array.isArray(searchData.query.search) ? searchData.query.search : [];
  if (!hits.length) return { ok: true, page: null };

  // Wikipedia's search likes to return keyword-adjacent but unrelated
  // pages (e.g. searching "Christ on a Crutch band" returns "Nate Mendel"
  // because he played in that band once). Skip until we find a hit whose
  // title shares a significant token with our band name, or give up.
  const plausibleHit = hits.find(h => h && h.title && wikipediaTitleIsPlausibleMatch(name, h.title));
  if (!plausibleHit) return { ok: true, page: null };

  const topTitle = plausibleHit.title;
  const summaryUrl = `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(topTitle.replace(/\s+/g, '_'))}`;
  let summaryRes;
  try {
    summaryRes = await fetchImpl(summaryUrl, { headers: { 'User-Agent': WIKIPEDIA_USER_AGENT } });
  } catch (err) {
    return { ok: false, error: `network error contacting wikipedia: ${err && err.message ? err.message : err}` };
  }
  logIfRateLimited('wikipedia', summaryRes.status);
  if (!summaryRes.ok) return { ok: true, page: null };

  let summaryData;
  try {
    summaryData = await summaryRes.json();
  } catch {
    return { ok: true, page: null };
  }
  if (!summaryData || !summaryData.extract) return { ok: true, page: null };
  return { ok: true, page: await attachInfobox(summaryData, fetchImpl) };
}

// --- Scoring ------------------------------------------------------------------
//
// Overall philosophy per spec: each field gets an independent 0-100 score.
// A field only "contributes" to the overall average when there is
// comparable data on BOTH sides for at least one external source; fields
// where we have nothing, or where both external sources have nothing, are
// skipped (neutral, not penalized).

function tokenOverlapScore(a, b) {
  const at = new Set(a.toLowerCase().split(/\W+/).filter(Boolean));
  const bt = new Set(b.toLowerCase().split(/\W+/).filter(Boolean));
  if (!at.size || !bt.size) return 0;
  for (const tok of at) if (bt.has(tok)) return 40;
  return 0;
}

function scoreNameField(ours, mbArtist, wikiPage) {
  const oursNorm = normalizeBandName(ours);
  if (!oursNorm) return null; // no data on our side -> skip

  const result = { ours: ours || null, musicbrainz: null, wikipedia: null, notes: '' };
  const notes = [];
  const scores = [];

  if (mbArtist && mbArtist.name) {
    const mbNorm = normalizeBandName(mbArtist.name);
    const s = scoreNameMatch(oursNorm, mbNorm);
    if (s !== null) {
      scores.push(s);
      result.musicbrainz = mbArtist.name;
      notes.push(s === 100 ? 'exact match vs MusicBrainz' : `fuzzy match vs MusicBrainz (score ${s})`);
    }
  }
  if (wikiPage && wikiPage.title) {
    const wikiNorm = normalizeBandName(stripWikipediaDisambiguation(wikiPage.title));
    const s = scoreNameMatch(oursNorm, wikiNorm);
    if (s !== null) {
      scores.push(s);
      result.wikipedia = wikiPage.title;
      notes.push(s === 100 ? 'exact match vs Wikipedia title' : `fuzzy match vs Wikipedia title (score ${s})`);
    }
  }

  if (!scores.length) return null; // neither source had comparable data
  result.score = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
  result.notes = notes.join('; ');
  return result;
}

function scoreCountryField(ours, mbArtist) {
  const oursCode = canonicalizeCountryCode(ours);
  if (!oursCode) return null; // no data on our side

  const result = { ours: ours || null, musicbrainz: null, wikipedia: null, notes: '' };
  if (!mbArtist || !mbArtist.country) return null; // no comparable external data (wikipedia country not parsed per instructions)

  result.musicbrainz = mbArtist.country;
  const match = countryCodesMatch(oursCode, mbArtist.country);
  result.score = match ? 100 : 0;
  result.notes = match
    ? `matches MusicBrainz country code ${mbArtist.country}`
    : `our country (${oursCode}) does not match MusicBrainz (${mbArtist.country})`;
  return result;
}

// city-formation-v1 (Aaron, Dec 27): primary city = known-for/home
// city; formation city is first-class too. A source city matching
// EITHER scores full and the breakdown names which matched; an
// also-city (real relocation) match scores partial (50); no match 0.
// Symmetry: home and formation are treated equally in both directions.
export function bandCityPlaces(band) {
  const places = [];
  const push = (city, state, country, role) => {
    const c = typeof city === 'string' ? city.trim() : '';
    if (!c) return;
    if (places.some(p => p.city.toLowerCase() === c.toLowerCase() && p.role === role)) return;
    places.push({ city: c, state: state || '', country: country || '', role });
  };
  push(band && band.city, band && band.state, band && band.country, 'home');
  push(band && band.formed_in_city, band && band.formed_in_state, band && band.formed_in_country, 'formation');
  const also = Array.isArray(band && band.also_cities) ? band.also_cities : [];
  also.forEach(c => push(c && c.city, c && c.state, c && c.country, 'also'));
  return places;
}

export function scoreCityMatch(band, sourceCity) {
  const src = typeof sourceCity === 'string' ? sourceCity.trim().toLowerCase() : '';
  if (!src) return null;
  const places = bandCityPlaces(band);
  for (const role of ['home', 'formation', 'also']) {
    const hit = places.find(p => p.role === role && src.includes(p.city.toLowerCase()));
    if (hit) {
      return {
        score: role === 'also' ? 50 : 100,
        matched: role === 'home' ? `home city (${hit.city})`
          : role === 'formation' ? `formation city (${hit.city})`
          : `also-city (${hit.city})`,
        role,
        city: hit.city,
      };
    }
  }
  return { score: 0, matched: null, role: null, city: null };
}

function scoreCityField(band, mbArtist, wikiPage) {
  const places = bandCityPlaces(band);
  if (!places.length) return null;

  const mbAreas = [
    mbArtist && mbArtist['begin-area'] && mbArtist['begin-area'].name,
    mbArtist && mbArtist.area && mbArtist.area.name,
  ].filter(Boolean);
  const home = places.find(p => p.role === 'home');
  const formed = places.find(p => p.role === 'formation');
  const also = places.filter(p => p.role === 'also');
  const detailParts = [];
  if (home) detailParts.push(`${home.city} (home)`);
  if (formed) detailParts.push(`formed in ${formed.city}`);
  also.forEach(p => detailParts.push(`also ${p.city}`));
  const wikiOrigin = wikiPage && wikiPage.infobox && wikiPage.infobox.origin
    ? wikiPage.infobox.origin : null;
  const result = {
    ours: home ? home.city : places[0].city,
    ours_detail: detailParts.join(' \u00b7 '),
    musicbrainz: mbAreas[0] || null,
    wikipedia: wikiOrigin,
    wikipedia_mentions: null,
    matched: null,
    notes: '',
  };

  // Structured areas first (MusicBrainz begin-area/area, Wikipedia
  // infobox origin): matching home OR formation scores full, also-city
  // partial. Iron Maiden: MB begin-area Leyton = our home Leyton, 100;
  // Wikipedia infobox origin London is a different true fact (known-for
  // city candidate), reported, not a mismatch penalty by itself.
  let bestStructured = null;
  for (const [label, value] of [['MusicBrainz area', mbAreas[0]], ['MusicBrainz area', mbAreas[1]], ['Wikipedia infobox origin', wikiOrigin]]) {
    if (!value) continue;
    const m = scoreCityMatch(band, value);
    if (m && m.score > 0 && (!bestStructured || m.score > bestStructured.m.score)) {
      bestStructured = { label, value, m };
    }
  }
  if (bestStructured) {
    result.score = bestStructured.m.score;
    result.matched = bestStructured.m.matched;
    result.notes = `${bestStructured.label} "${bestStructured.value}" matches our ${bestStructured.m.matched}`;
    return result;
  }

  if (wikiPage && wikiPage.extract) {
    const extract = wikiPage.extract.toLowerCase();
    const hit = places.find(p => extract.includes(p.city.toLowerCase()));
    result.wikipedia_mentions = Boolean(hit);
    if (hit) {
      result.score = hit.role === 'also' ? 50 : 80;
      result.matched = hit.role === 'home' ? `home city (${hit.city})`
        : hit.role === 'formation' ? `formation city (${hit.city})`
        : `also-city (${hit.city})`;
      result.notes = `our ${result.matched} is mentioned in the Wikipedia extract (weaker signal)`;
      return result;
    }
  }

  if (mbAreas.length || wikiOrigin || (wikiPage && wikiPage.extract)) {
    result.score = 0;
    result.notes = 'none of our home/formation/also cities found in MusicBrainz area, Wikipedia infobox origin, or extract';
    return result;
  }
  return null;
}

// Genre aliases: abbreviations whose expansion is how sources phrase it.
// NWOBHM is the Iron Maiden case: sources say "new wave of British
// heavy metal", our data says "nwobhm" — same genre, scored as such.
export const GENRE_ALIASES = {
  nwobhm: 'new wave of british heavy metal',
  'new wave of british heavy metal': 'nwobhm',
};

export function normalizeGenre(raw) {
  return String(raw || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/\s+music$/, '')
    .replace(/[-_]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitGenres(raw) {
  return String(raw || '').split(/[,;]/).map(g => g.trim()).filter(Boolean);
}

function genrePairScore(oursNorm, theirsNorm) {
  if (!oursNorm || !theirsNorm) return 0;
  if (oursNorm === theirsNorm) return 100;
  if (GENRE_ALIASES[oursNorm] === theirsNorm || GENRE_ALIASES[theirsNorm] === oursNorm) return 100;
  if (theirsNorm.includes(oursNorm) || oursNorm.includes(theirsNorm)) return 80;
  return tokenOverlapScore(oursNorm, theirsNorm);
}

function scoreGenreField(ours, mbArtist, wikiPage) {
  const oursGenres = splitGenres(ours);
  if (!oursGenres.length) return null;

  const tags = mbArtist && Array.isArray(mbArtist.tags) ? mbArtist.tags.map(t => t.name).filter(Boolean) : [];
  const infoboxGenres = wikiPage && wikiPage.infobox && Array.isArray(wikiPage.infobox.genres)
    ? wikiPage.infobox.genres : [];
  const extract = wikiPage && wikiPage.extract ? wikiPage.extract.toLowerCase() : '';
  const result = {
    ours: String(ours).trim(),
    musicbrainz_tags: tags.length ? tags : null,
    wikipedia: infoboxGenres.length ? infoboxGenres : null,
    wikipedia_mentions: null,
    notes: '',
  };
  if (!tags.length && !infoboxGenres.length && !extract) return null;

  // Score EACH of our genres against every source, then average.
  // The old code searched the whole "heavy metal, nwobhm" string as one
  // substring, which no source ever contains — genre 0 for Maiden.
  const perGenre = oursGenres.map(g => {
    const gn = normalizeGenre(g);
    let best = 0;
    for (const t of tags) best = Math.max(best, genrePairScore(gn, normalizeGenre(t)));
    for (const t of infoboxGenres) best = Math.max(best, genrePairScore(gn, normalizeGenre(t)));
    if (extract) {
      const alias = GENRE_ALIASES[gn];
      if (extract.includes(gn) || (alias && extract.includes(alias))) best = Math.max(best, 60);
    }
    return { genre: g, score: best };
  });
  result.score = Math.round(perGenre.reduce((a, x) => a + x.score, 0) / perGenre.length);
  result.wikipedia_mentions = extract
    ? perGenre.some(x => extract.includes(normalizeGenre(x.genre)) || extract.includes(GENRE_ALIASES[normalizeGenre(x.genre)] || '\0'))
    : null;
  result.notes = perGenre.map(x => `${x.genre}: ${x.score}`).join('; ');
  return result;
}

function scoreYearsActiveField(ours, mbArtist, wikiPage) {
  const parsed = parseYearsActive(ours);
  if (!parsed) return null; // no usable data on our side

  const lifeSpan = mbArtist && mbArtist['life-span'] ? mbArtist['life-span'] : null;
  const result = {
    ours: ours || null,
    musicbrainz_life_span: lifeSpan ? { begin: lifeSpan.begin || null, end: lifeSpan.end || null } : null,
    wikipedia_mentions: null,
    notes: '',
  };

  if (lifeSpan && (lifeSpan.begin || lifeSpan.end || typeof lifeSpan.ended === 'boolean')) {
    const scores = [];
    const notes = [];

    if (parsed.start && lifeSpan.begin) {
      const oursYear = parseInt(parsed.start, 10);
      const mbYear = parseInt(String(lifeSpan.begin).slice(0, 4), 10);
      if (Number.isFinite(oursYear) && Number.isFinite(mbYear)) {
        const s = oursYear === mbYear ? 100 : Math.max(0, 100 - Math.abs(oursYear - mbYear) * 10);
        scores.push(s);
        notes.push(`start year ${s === 100 ? 'matches' : `off by ${Math.abs(oursYear - mbYear)}`}`);
      }
    }

    if (parsed.present || parsed.end === null) {
      // We believe the band is still active / open-ended.
      if (lifeSpan.ended === false) {
        scores.push(100);
        notes.push('both sources agree band is still active');
      } else if (lifeSpan.end) {
        // MB says it ended but we think it's ongoing -> mismatch.
        scores.push(0);
        notes.push('we show ongoing but MusicBrainz has an end date');
      }
    } else if (parsed.end && lifeSpan.end) {
      const oursYear = parseInt(parsed.end, 10);
      const mbYear = parseInt(String(lifeSpan.end).slice(0, 4), 10);
      if (Number.isFinite(oursYear) && Number.isFinite(mbYear)) {
        const s = oursYear === mbYear ? 100 : Math.max(0, 100 - Math.abs(oursYear - mbYear) * 10);
        scores.push(s);
        notes.push(`end year ${s === 100 ? 'matches' : `off by ${Math.abs(oursYear - mbYear)}`}`);
      }
    } else if (parsed.end && lifeSpan.ended === false) {
      // We show an end date but MB says still active -> mismatch.
      scores.push(0);
      notes.push('we show an end date but MusicBrainz shows the band as still active');
    }

    if (scores.length) {
      result.score = Math.round(scores.reduce((a, b) => a + b, 0) / scores.length);
      result.notes = notes.join('; ');
      return result;
    }
  }

  // Wikipedia infobox years_active is structured: parse and compare.
  const infoboxYears = wikiPage && wikiPage.infobox && wikiPage.infobox.years_active
    ? parseYearsActive(String(wikiPage.infobox.years_active).replace(/\s+/g, ''))
    : null;
  if (infoboxYears && parsed.start && infoboxYears.start) {
    const sameStart = parsed.start === infoboxYears.start;
    const bothPresent = Boolean(parsed.present && infoboxYears.present);
    const score = sameStart ? (bothPresent || parsed.end === infoboxYears.end ? 100 : 80) : 0;
    result.wikipedia = wikiPage.infobox.years_active;
    result.score = score;
    result.notes = sameStart
      ? `start year matches Wikipedia infobox (${wikiPage.infobox.years_active})`
      : `start year differs from Wikipedia infobox (${wikiPage.infobox.years_active})`;
    return result;
  }

  // Fall back to Wikipedia: does the extract mention our start year?
  if (wikiPage && wikiPage.extract && parsed.start) {
    const mentioned = wikiPage.extract.includes(parsed.start);
    result.wikipedia_mentions = mentioned;
    if (mentioned) {
      result.score = 50;
      result.notes = 'start year mentioned in Wikipedia extract (fallback signal)';
      return result;
    }
    result.score = 0;
    result.notes = 'start year not found in MusicBrainz life-span or Wikipedia extract';
    return result;
  }

  return null; // no comparable data anywhere -> skip
}


// Roster verification from sources we can legally use: Wikidata
// member-of (P527, CC0) keyed by MusicBrainz ID (P434) so same-name
// bands never cross-contaminate, plus Wikipedia infobox member lists.
// Google Knowledge Panel roster data is upstream of these; no Google
// API exposes it, and none is needed.
export async function fetchWikidataRoster(mbid, { fetchImpl = fetch } = {}) {
  if (!mbid) return { ok: true, members: [] };
  const query = `SELECT ?memberLabel ?start ?end WHERE {
    ?band wdt:P434 "${String(mbid).replace(/"/g, '')}".
    ?band p:P527 ?st. ?st ps:P527 ?member.
    OPTIONAL { ?st pq:P580 ?start } OPTIONAL { ?st pq:P582 ?end }
    SERVICE wikibase:label { bd:serviceParam wikibase:language "en" }
  }`;
  const url = `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;
  try {
    const res = await fetchImpl(url, { headers: { 'User-Agent': MUSICBRAINZ_USER_AGENT, Accept: 'application/sparql-results+json' } });
    if (!res.ok) return { ok: false, error: `wikidata returned ${res.status}` };
    const data = await res.json();
    const rows = data && data.results && Array.isArray(data.results.bindings) ? data.results.bindings : [];
    const members = rows.map(b => ({
      name: b.memberLabel && b.memberLabel.value,
      start: b.start ? String(b.start.value).slice(0, 4) : null,
      end: b.end ? String(b.end.value).slice(0, 4) : null,
    })).filter(m => m.name);
    return { ok: true, members };
  } catch (err) {
    return { ok: false, error: `network error contacting wikidata: ${err && err.message ? err.message : err}` };
  }
}

export function normalizePersonName(raw) {
  return String(raw || '').toLowerCase()
    .replace(/[\u2019']/g, "'")
    .replace(/\([^)]*\)/g, ' ')
    .replace(/"[^"]*"/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreRosterField(ourMembers, wikiPage, wikidataMembers) {
  const ours = (Array.isArray(ourMembers) ? ourMembers : [])
    .map(m => (typeof m === 'string' ? m : m && m.name)).filter(Boolean);
  if (!ours.length) return null;
  // verify-refresh-v1: junk names (template debris, "(see ... section)"
  // lines) normalize to '' or '{{small' and must never count as source
  // roster chairs. Drop empty/junk normalized keys on both sides.
  const cleanName = n => String(n || '').replace(/\{\{[^}]*\}\}/g, ' ').trim();
  const usable = n => {
    const key = normalizePersonName(cleanName(n));
    return key && !key.includes('{{') && !/^(see|list of)\b/.test(key)
      && !/\bsection$/.test(key) ? key : null;
  };
  const wikidataNames = new Map();
  for (const m of (wikidataMembers || [])) {
    const n = typeof m === 'string' ? m : m && m.name;
    const key = usable(n);
    if (key) wikidataNames.set(key, cleanName(n));
  }
  const infoboxNames = new Map();
  const infobox = wikiPage && wikiPage.infobox;
  for (const n of [...((infobox && infobox.current_members) || []), ...((infobox && infobox.past_members) || [])]) {
    const key = usable(n);
    if (key) infoboxNames.set(key, cleanName(n));
  }
  const sourceNames = new Map([...wikidataNames, ...infoboxNames]);
  if (!sourceNames.size) {
    // No roster evidence anywhere: say so, invent no number. The row
    // still ships (score null, excluded from overall) so a fresh
    // verdict is distinguishable from a pre-roster legacy cache row.
    return {
      ours: ours.length, source_total: 0, matched: 0,
      missing_from_graph: [], score: null, unverified: true,
      wikidata_count: 0, wikipedia_count: 0, sources_used: [],
      notes: 'no roster evidence in Wikidata or Wikipedia infobox',
    };
  }
  const ourKeys = new Set(ours.map(normalizePersonName));
  const matched = [...sourceNames.entries()].filter(([k]) => ourKeys.has(k));
  const missing = [...sourceNames.entries()].filter(([k]) => !ourKeys.has(k)).map(([, n]) => n);
  // Recall of the source roster: sources are incomplete (Wikidata
  // lacks Paul Todd/Simon Dawson for Maiden), so extra chairs in our
  // graph are reported, never penalized.
  const score = Math.round(100 * matched.length / sourceNames.size);
  return {
    ours: ours.length,
    source_total: sourceNames.size,
    matched: matched.length,
    missing_from_graph: missing,
    score,
    wikidata_count: wikidataNames.size,
    wikipedia_count: infoboxNames.size,
    sources_used: [
      ...(wikidataNames.size ? ['Wikidata'] : []),
      ...(infoboxNames.size ? ['Wikipedia'] : []),
    ],
    notes: missing.length
      ? `${matched.length}/${sourceNames.size} source roster in graph; missing: ${missing.join(', ')}`
      : `${matched.length}/${sourceNames.size} source roster in graph`,
  };
}

// Compute the full breakdown + overall score for a band against whatever
// external data was found. `band` is the DB row (name, city, country,
// genre, years_active, ...). `mbArtist` and `wikiPage` may be null when
// that source found nothing / failed.
export function scoreVerification(band, mbArtist, wikiPage, { ourMembers = null, wikidataMembers = null } = {}) {
  const breakdown = {};

  const name = scoreNameField(band.name, mbArtist, wikiPage);
  if (name) breakdown.name = name;

  const country = scoreCountryField(band.country, mbArtist);
  if (country) breakdown.country = country;

  const city = scoreCityField(band, mbArtist, wikiPage);
  if (city) breakdown.city = city;

  const genre = scoreGenreField(band.genre, mbArtist, wikiPage);
  if (genre) breakdown.genre = genre;

  const years = scoreYearsActiveField(band.years_active, mbArtist, wikiPage);
  if (years) breakdown.years_active = years;

  const roster = scoreRosterField(ourMembers, wikiPage, wikidataMembers);
  if (roster) breakdown.roster = roster;

  const contributing = Object.values(breakdown).filter(f => typeof f.score === 'number');
  const overall = contributing.length
    ? Math.round(contributing.reduce((sum, f) => sum + f.score, 0) / contributing.length)
    : 0;

  return { overall_score: overall, breakdown };
}
