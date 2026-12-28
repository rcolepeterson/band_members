// Shared graph-search normalization and picker labels (search-picker-v1).
//
// ONE key function for the server's suggestion ranking
// (netlify/functions/graph-search.mjs searchNames) and the client's
// exact-match submit (scripts/sigma-explorer.mjs governorExploreFor), so a
// name the dropdown can find is a name Enter can exact-match -- and vice
// versa. Before this, the server compared raw lowercase strings and the
// client folded diacritics only, so "Kings X" never found King's X unless
// the apostrophe was typed (Aaron, 2026-12-12).
//
// Folding rules, deliberately narrow:
//   - Diacritics fold (Hüsker Dü -> husker du), as before.
//   - Apostrophes in every common form (straight, curly U+2018/U+2019,
//     backtick, acute, prime, modifier letter) are REMOVED, not spaced:
//     King's X -> "kings x", never "king s x".
//   - Periods and slashes are removed too: R.E.M. -> "rem", AC/DC -> "acdc".
//     A space that was already there stays ("St. Vincent" -> "st vincent").
//   - "&" reads as the word "and" (War & Peace = War and Peace).
//   - Every other punctuation run (hyphens included) becomes one space:
//     Jay-Z -> "jay z".
//   - Spaces themselves are NEVER removed: Sweet Water and Sweetwater are
//     different bands and must stay different keys. Leading "The" is not
//     touched either -- it is part of the name people type.
//
// Folding can make two distinct nodes exact-equal (a hypothetical "Kings X"
// beside King's X). That is not resolved here and must never be resolved
// silently: exactSearchMatches() returns ALL of them and the picker asks.

export function normalizeSearchKey(value) {
  return String(value == null ? '' : value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/['\u2018\u2019`\u00b4\u2032\u02bc./\\]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

/**
 * Every result whose name OR id exact-matches the query after folding.
 * Exact only -- no substring, ever (Aaron's 2026-09-28 rule: typing
 * "sugar" must not jump to Siggy Sugarcube; the No Rawk card opens).
 * Returns the full result objects, UUIDs intact, in server rank order.
 */
export function exactSearchMatches(results = [], query = '') {
  const needle = normalizeSearchKey(query);
  if (!needle) return [];
  return (Array.isArray(results) ? results : []).filter(result => result && (
    normalizeSearchKey(result.name) === needle ||
    normalizeSearchKey(result.id) === needle
  ));
}

function locationHint(result) {
  const city = String(result?.city || '').trim();
  const state = String(result?.state || '').trim();
  const country = String(result?.country || '').trim();
  if (city && state) return `${city}, ${state}`;
  if (city && country && country !== 'USA' && country !== 'US') return `${city}, ${country}`;
  return city || state || country || '';
}

/**
 * Quiet picker labels for a result list: the plain stored name, an em dash,
 * and a muted hint. Disambiguation lives HERE and only here (Aaron,
 * 2026-11-28) -- stored names and graph labels stay plain.
 *
 * Every row carries its type (Band / Solo / Person): a consistent quiet hint
 * reads cleaner than rows that grow a hint only sometimes, and it answers
 * "is this the band or the musician?" before the tap. Rows whose folded name
 * collides with another row in the same list add the context that actually
 * separates them -- a band's city, a person's best-known bands (server-ranked,
 * at most two shown). Unique rows stay uncluttered.
 *
 * Solo is the server's call (graph-search.mjs: a band row whose own name is
 * one of its members), never guessed here from the name's shape.
 */
export function searchResultLabels(results = []) {
  const list = Array.isArray(results) ? results : [];
  const counts = new Map();
  for (const result of list) {
    const key = normalizeSearchKey(result?.name);
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return list.map(result => {
    const name = String(result?.name || result?.id || '');
    if (!result?.type) return { name, hint: '' };
    const person = result.type === 'member' || result.type === 'person';
    const hint = [person ? 'Person' : result.solo ? 'Solo' : 'Band'];
    // verify-refresh-v1: an exact-city match names its relationship --
    // "Band · home in Detroit, MI", "Band · formed in Phoenix, AZ" --
    // so a city search result never reads as a name coincidence.
    const pm = result.placeMatch;
    if (pm && pm.label) {
      const rel = {
        home: `home in ${pm.label}`,
        formed: `formed in ${pm.label}`,
        origin: `from ${pm.label}`,
        based: `based in ${pm.label}`,
        also: `also in ${pm.label}`,
      }[pm.role];
      if (rel) hint.push(rel);
    }
    if (counts.get(normalizeSearchKey(result.name)) > 1) {
      if (person) {
        // Same-name people (same-name-people-v1): bands first (the name a
        // fan recognizes), then city and instrument -- "Person ·
        // Evanescence · Little Rock, AR · vocals" vs "Person · Coral
        // Reefer Band · North Adams, MA · saxophone". Any one of the
        // three separates most twins; together they separate all of them.
        const bands = Array.isArray(result.contextBands)
          ? result.contextBands.filter(Boolean).slice(0, 2).join(', ') : '';
        if (bands) hint.push(bands);
        const where = locationHint(result);
        if (where) hint.push(where);
        const instrument = String(result.instrument1 || '').trim();
        if (instrument) hint.push(instrument);
      } else {
        const extra = locationHint(result);
        if (extra) hint.push(extra);
      }
    }
    return { name, hint: hint.join(' · ') };
  });
}

/**
 * verify-refresh-v1: exact-city match for a local-corpus node (the
 * non-governor suggestion path), mirroring graph-search.mjs
 * exactPlaceMatch. Home/formation/origin/also places, exact city or
 * "city state" only -- never substring. Returns { role, label }.
 */
export function exactPlaceMatchForNode(node, query) {
  const needle = normalizeSearchKey(query);
  if (!needle || !node) return null;
  const places = [];
  const push = (city, state, country, role) => {
    const c = String(city || '').trim();
    if (!c) return;
    const st = String(state || '').trim();
    const co = String(country || '').trim();
    const label = st ? `${c}, ${st}` : (co && co !== 'USA' && co !== 'US' ? `${c}, ${co}` : c);
    if (places.some((x) => normalizeSearchKey(x.label) === normalizeSearchKey(label))) return;
    places.push({ role, label, city: c, state: st, country: co });
  };
  const person = node.type === 'person' || node.type === 'member';
  push(node.city, node.state, node.country, person ? 'based' : 'home');
  push(node.formedInCity, node.formedInState, node.formedInCountry, 'formed');
  push(node.originCity, node.originState, node.originCountry, 'origin');
  for (const c of (Array.isArray(node.alsoCities) ? node.alsoCities : [])) {
    if (c && c.city) push(c.city, c.state, c.country, 'also');
  }
  const order = { home: 0, formed: 1, origin: 1, based: 2, also: 3 };
  const matches = places.filter((pl) => [
    normalizeSearchKey(pl.city),
    normalizeSearchKey(pl.label),
    pl.state ? normalizeSearchKey(`${pl.city} ${pl.state}`) : '',
    pl.country ? normalizeSearchKey(`${pl.city} ${pl.country}`) : '',
  ].includes(needle));
  if (!matches.length) return null;
  matches.sort((a, b) => (order[a.role] ?? 9) - (order[b.role] ?? 9));
  return { role: matches[0].role, label: matches[0].label };
}

/**
 * member-card-v1: interleave exact-place matches by relationship role.
 * Sorting home before formed buried Alice Cooper under every Phoenix
 * home-city band before the suggestion cap (live Dec 27, 2026), while
 * Detroit surfaced her -- formation and home are first-class equals
 * (Aaron symmetry rule), so neither role may starve the other.
 * Round-robin across role buckets (home, formed, origin, based, also),
 * preserving each bucket's incoming (name) order. Pure; shared by the
 * governor endpoint and the local-corpus suggestion path.
 */
export function interleavePlaceMatches(rows = []) {
  const buckets = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const role = row?.placeMatch?.role || 'also';
    if (!buckets.has(role)) buckets.set(role, []);
    buckets.get(role).push(row);
  }
  const order = ['home', 'formed', 'origin', 'based', 'also'];
  const roles = [...order.filter((r) => buckets.has(r)),
    ...[...buckets.keys()].filter((r) => !order.includes(r))];
  const out = [];
  let round = 0;
  while (out.length < (rows?.length || 0)) {
    let progressed = false;
    for (const role of roles) {
      const bucket = buckets.get(role);
      if (round < bucket.length) { out.push(bucket[round]); progressed = true; }
    }
    if (!progressed) break;
    round += 1;
  }
  return out;
}
