// GET /api/graph-search?q=<text>&limit=<1..50, default 20> — governor
// search endpoint: NAMES ONLY.
//
// Why this exists: the governor must NOT download the full /api/bands
// corpus (~8 MB) to the phone just so the visitor can search. This endpoint
// answers "which nodes match this text?" with the smallest payload that can
// answer it: ids, display names, entity types, and locations. The client then
// fetches exactly one full card (graph-card.mjs) and exactly one
// neighborhood view for the node the visitor picks.
//
// instrument1 rides along (same-name-people-v1) so two same-name people
// are tellable apart in the picker by instrument as well as city/bands.
// What is deliberately NOT here: bio, links, popularity_score, genre,
// label, albums, years_active, created_at, added_by — none of those columns
// are selected, and searchNames() allowlist-maps every row to the public
// fields, so even a cached payload carrying extra fields could not leak
// them into a response. Tests assert this on rows that DO carry those
// fields. The one membership-derived extra (search-picker-v1) is picker
// context: up to three band NAMES for a person and a solo boolean for a
// band -- public graph facts the constellation itself draws, no tenure,
// no ids beyond the row's own.
//
// Flow (mirrors _graph_cache.mjs, but the cached object is the names list,
// not a servable response, because each request filters + limits it):
//   1. Cheap getDataVersion over the tables that feed the names list
//      (bands, band_members, and -- since picker context rides along --
//      memberships; a membership edit can change a person's band context
//      or a band's solo flag, so it must invalidate the cache).
//   2. Serve the Blobs-cached names payload keyed by that version
//      (prefix 'graph-search-names', same blobKeyFor + 24h-meta freshness
//      pattern as serveCachedGraph) when present and fresh.
//   3. Otherwise build from Neon: one UNION ALL select of id, name, city,
//      state, country (+ a 'band'/'member' type literal) ordered by name,
//      then save the payload + meta back to Blobs best-effort.
//   4. Filter server-side on name AND on id (band ids for colliding names
//      carry a city suffix and therefore differ from the plain name — a
//      query for the suffixed form must still match), compared through the
//      shared normalizeSearchKey (scripts/search-picker.mjs: diacritics and
//      punctuation fold, so "Kings X" finds King's X), ranked exact-first,
//      then name-prefix, then substring (see searchNames), then clamp limit
//      and slice.
//
// Cache headers: public, 60s fresh like bands_neon; the Blobs version key
// (not the CDN TTL) is the staleness guard, so a names edit surfaces as
// soon as the version changes.
// Public, no auth — same trust level as /api/bands.

import {
  getSql,
  isDbConfigured,
  dbUnavailable,
  methodNotAllowed,
  serverError,
} from './_db.mjs';
import {
  getDataVersion,
  blobKeyFor,
  MAX_BLOB_AGE_MS,
  getGraphStore,
} from './_graph_cache.mjs';
import { normalizeSearchKey } from '../../scripts/search-picker.mjs';

// Tables whose changes invalidate the names payload. Memberships joined in
// search-picker-v1: they carry no names of their own, but the picker context
// (a person's bands, a band's solo flag) is derived from them.
export const SEARCH_TABLES = ['bands', 'band_members', 'memberships'];
// v2: payload rows gained contextBands + solo; a v1 blob must never serve
// the new picker rows without them. v3: rows gained instrument1
// (same-name-people-v1 picker disambiguation).
export const SEARCH_BLOB_PREFIX = 'graph-search-names-v3';

// Same values as bands_neon.mjs BANDS_CACHE_CONTROL (kept as a local
// constant so this file does not import the whole bands endpoint).
export const SEARCH_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=3600';
export const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 50;

// The ONLY fields a search result may carry. searchNames() maps through
// this list, so extra columns on a cached/Neon row can never leak out.
export const SEARCH_RESULT_FIELDS = ['id', 'name', 'type', 'city', 'state', 'country', 'instrument1', 'contextBands', 'solo'];

/**
 * Clamp a raw `limit` query value into [1, 50]; anything missing or
 * non-numeric becomes the default 20.
 */
export function parseSearchLimit(raw) {
  if (raw === null || raw === undefined || raw === '') return DEFAULT_LIMIT;
  const n = Math.floor(Number(raw));
  if (!Number.isFinite(n)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, n));
}

/**
 * Pure search over a names payload: folded-key match on name OR id
 * (normalizeSearchKey -- the same key the client's exact submit uses),
 * ranked in tiers and capped at `limit`. Tier 0: exact name (or exact
 * id). Tier 1: name starts with the query. Tier 2: any other substring
 * match on name or id. Payload order is preserved inside each tier.
 * Every result is allowlist-mapped to SEARCH_RESULT_FIELDS — no bio,
 * links, memberships, popularity_score, genre, label, or albums, even if
 * the input rows have them.
 *
 * Why tiers (2026-11-18): the old single-pass scan returned the first
 * `limit` substring matches in alphabetical payload order, so a short
 * exact name was buried under every earlier substring match and never
 * reached the cap — searching "War" returned 10 Minute Warning, 8th
 * Dwarf, Alan Ward... and never War itself ("No Rawk Found"). Yes and X
 * failed the same way. Exact-first ranking fixes the whole class.
 */
export function searchNames(entries = [], q = '', limit = DEFAULT_LIMIT) {
  const needle = normalizeSearchKey(q);
  if (!needle) return [];
  const capped = parseSearchLimit(limit);
  const tiers = [[], [], []];
  for (const row of entries) {
    const name = String(row?.name ?? '');
    const id = String(row?.id ?? '');
    // Keys ride in the cached payload (buildNamesPayload) so a request does
    // not re-fold 35k names; rows without them (tests, old shapes) fold here.
    const keyName = typeof row?.nameKey === 'string' ? row.nameKey : normalizeSearchKey(name);
    const keyId = typeof row?.idKey === 'string' ? row.idKey : normalizeSearchKey(id);
    let tier = -1;
    if (keyName === needle || keyId === needle) tier = 0;
    else if (keyName.startsWith(needle)) tier = 1;
    else if (keyName.includes(needle) || keyId.includes(needle)) tier = 2;
    if (tier < 0) continue;
    tiers[tier].push({
      id,
      name,
      type: row?.type === 'member' ? 'member' : 'band',
      city: row?.city ?? null,
      state: row?.state ?? null,
      country: row?.country ?? null,
      instrument1: typeof row?.instrument1 === 'string' && row.instrument1 ? row.instrument1 : null,
      // Picker context only, sanitized here so a cached row can never push
      // anything but band-name strings and a boolean into a response.
      contextBands: Array.isArray(row?.contextBands)
        ? row.contextBands.filter((band) => typeof band === 'string' && band).slice(0, 3)
        : [],
      solo: row?.solo === true,
    });
  }
  return tiers[0].concat(tiers[1], tiers[2]).slice(0, capped);
}
/**
 * Build the full names payload from Neon. One UNION ALL: bands and members
 * share exactly the columns the response needs, plus a type literal.
 * Ordered by name (ties by type, then id, so the order is deterministic).
 */
export async function buildNamesPayload(sql) {
  // Picker context (search-picker-v1), derived in the one cached build so a
  // request never pays for it:
  //   - a person's contextBands: at most three band names, founding/original
  //     memberships (weight 1) first, then the bigger band (more members --
  //     Duran Duran outranks a side project), then name for determinism.
  //   - a band's solo flag: the band's own name is one of its members
  //     (Ozzy Osbourne the act vs Ozzy Osbourne the person). A same-name
  //     person who is NOT a member does not make a band solo.
  const rows = await sql`
    select b.id, b.name, b.city, b.state, b.country, null as instrument1, 'band' as type,
           '[]'::jsonb as "contextBands",
           exists (
             select 1 from memberships m
             join band_members p on p.id = m.member_id
             where m.band_id = b.id and lower(p.name) = lower(b.name)
           ) as solo
    from bands b
    union all
    select p.id, p.name, p.city, p.state, p.country, p.instrument1, 'member' as type,
           coalesce((
             select jsonb_agg(ctx.name order by ctx.weight, ctx.members desc, ctx.name)
             from (
               select b2.name, min(m2.weight) as weight,
                      (select count(*) from memberships m3 where m3.band_id = b2.id) as members
               from memberships m2
               join bands b2 on b2.id = m2.band_id
               where m2.member_id = p.id
               group by b2.id, b2.name
               order by min(m2.weight), members desc, b2.name
               limit 3
             ) ctx
           ), '[]'::jsonb) as "contextBands",
           false as solo
    from band_members p
    order by name, type, id
  `;
  return {
    version: null, // filled in by the caller, which owns the version query
    names: (rows || []).map((row) => ({
      id: row.id,
      name: row.name,
      type: row.type,
      city: row.city ?? null,
      state: row.state ?? null,
      country: row.country ?? null,
      instrument1: row.instrument1 ?? null,
      contextBands: Array.isArray(row.contextBands) ? row.contextBands : [],
      solo: row.solo === true,
      // Cache-internal folded keys; searchNames allowlist-maps them out of
      // every response.
      nameKey: normalizeSearchKey(row.name),
      idKey: normalizeSearchKey(row.id),
    })),
  };
}
function jsonResponse(status, body, cacheControl = 'no-store') {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': cacheControl,
    },
  });
}

function metaKeyFor(prefix) {
  return `${prefix}-meta`;
}

/**
 * Testable handler: `req` is a Request (only .url and .method are read);
 * pass `sql` and `store` in tests, omit them in production (the default
 * export supplies the real ones). A `store` of null means "no Blobs, Neon
 * every time"; undefined means "resolve the real graph-cache store".
 */
export async function handleGraphSearch(req, { sql, store } = {}) {
  if (req.method && req.method !== 'GET') return methodNotAllowed();

  const url = new URL(req.url);
  const q = url.searchParams.get('q') ?? '';
  if (!q.trim()) {
    return jsonResponse(400, { ok: false, error: 'q is required' });
  }
  const limit = parseSearchLimit(url.searchParams.get('limit'));

  let activeStore = store;
  if (activeStore === undefined) {
    try {
      activeStore = getGraphStore();
    } catch {
      activeStore = null;
    }
  }

  // Cheap version query first; on failure fall through to Neon with a null
  // version (the response still answers, it just cannot be cached by key).
  let version = null;
  try {
    version = await getDataVersion(sql, SEARCH_TABLES);
  } catch {
    version = null;
  }

  const key = version ? blobKeyFor(SEARCH_BLOB_PREFIX, version) : null;
  let names = null;

  if (activeStore && key) {
    try {
      const [cached, metaRaw] = await Promise.all([
        activeStore.get(key, { type: 'json' }),
        activeStore.get(metaKeyFor(SEARCH_BLOB_PREFIX), { type: 'json' }),
      ]);
      const builtAt = metaRaw && typeof metaRaw.builtAt === 'number' ? metaRaw.builtAt : 0;
      const fresh = Date.now() - builtAt < MAX_BLOB_AGE_MS;
      if (cached && Array.isArray(cached.names) && fresh) {
        names = cached.names;
      }
    } catch {
      // Any Blob read error -> rebuild from Neon below.
    }
  }

  if (!names) {
    const payload = await buildNamesPayload(sql);
    payload.version = version;
    names = payload.names;
    if (activeStore && key) {
      try {
        await Promise.all([
          activeStore.setJSON(key, payload),
          activeStore.setJSON(metaKeyFor(SEARCH_BLOB_PREFIX), { version, builtAt: Date.now() }),
        ]);
      } catch {
        // Best effort only; the response is what matters.
      }
    }
  }

  return jsonResponse(200, {
    ok: true,
    version,
    results: searchNames(names, q, limit),
  }, SEARCH_CACHE_CONTROL);
}

export default async (req) => {
  if (req.method !== 'GET') return methodNotAllowed();
  if (!isDbConfigured()) return dbUnavailable();
  const sql = getSql();
  try {
    return await handleGraphSearch(req, { sql });
  } catch (err) {
    console.error('graph-search GET failed', err);
    return serverError('could not search', {
      message: err && err.message ? String(err.message) : 'unknown',
    });
  }
};

export const config = { path: '/api/graph-search', method: 'GET' };
