// GET /api/bands — public read endpoint serving the band/member/membership
// graph from Neon Postgres.
//
// This is the PR 3a read path: the client's loadGraphData() (index.html)
// tries this endpoint first and falls back to the CSV if it fails for any
// reason (network error, non-2xx, or an empty payload before the one-time
// seed has run). See index.html's loadGraphData() for the fallback logic.
//
// Why a separate file from bands.mjs: bands.mjs is the legacy Netlify Blobs
// endpoint mounted at the default `/.netlify/functions/bands` path (no
// `config.path` export there). This file mounts at `/api/bands` via
// `config.path` below, so the two coexist without any routing conflict —
// Netlify Functions v2 routes by `config.path`, not by filename. bands.mjs
// is left untouched and stays live as the write path (POST) and the fallback
// data source for two weeks per the migration plan.
//
// Scope of PR 3a: read-only. Writes (adding/editing a band through this new
// schema) land in PR 3b. A POST here deliberately returns 405 so the route
// shape is locked in now without committing to write semantics yet.
//
// PR 3b update: this file now declares `config.method: 'GET'` so it can
// coexist on the same /api/bands path with bands_create.mjs (POST) and
// bands_edit.mjs (PATCH /api/bands/:id) without route ambiguity — Netlify
// Functions v2 dispatches by (path, method) when multiple functions share a
// path but declare disjoint methods. The `req.method !== 'GET'` guard below
// is kept anyway as defense in depth (e.g. local dev quirks, future method
// additions to this same file).
//
// No auth: this is public graph data, same trust level as the CSV file it
// replaces.

import {
  getSql,
  isDbConfigured,
  dbUnavailable,
  serverError,
  methodNotAllowed,
} from './_db.mjs';
import {
  BANDS_TABLES,
  serveCachedGraph,
} from './_graph_cache.mjs';

export default async (req) => {
  if (req.method !== 'GET') return methodNotAllowed();

  if (!isDbConfigured()) return dbUnavailable();

  const sql = getSql();

  // The full graph payload, byte-for-byte what this endpoint served before
  // the Blobs version cache (2026-10-10). Extracted unchanged into a builder
  // so serveCachedGraph can run it only when the data version changed.
  const buildPayloadWithAttribution = async () => {
    // Three independent selects rather than one big join: the client wants
    // nodes (bands, members) and edges (memberships) as separate arrays
    // anyway (see normalizeNeonToRows() in index.html), and keeping them
    // separate avoids repeating every band/member column once per
    // membership row over the wire.
    const [bands, members, memberships, band_links, member_links] = await Promise.all([
      // created_at powers the client's Recently-added filter. Selected for
      // every band rather than pushed down as a `where created_at > ...`
      // clause: the client already holds the whole graph in memory and
      // filters scene/genre/search there, so a server-side window would give
      // it a graph it couldn't un-filter without a second round trip.
      // license-attribution-v1: bio attribution fields ride the same
      // payload (read-only, no user data). If the Neon migration has
      // not run yet the columns do not exist; the catch below retries
      // without them so deploy order can never break /api/bands.
      sql`
        select id, name, city, state, country, genre, years_active, label, albums, bio, csv_origin, created_at,
               formed_in_city, formed_in_state, formed_in_country, also_cities,
               bio_source, bio_source_url, bio_license, bio_attributed_at,
               -- Phase 3: creator id, so the edit panel can show the link
               -- fields only to the band's creator (server still enforces).
               added_by
        from bands
        order by name
      `,
      sql`
        select id, name, city, state, country, instrument1, instrument2, years_active, bio,
               origin_city, origin_state, origin_country, also_cities,
               bio_source, bio_source_url, bio_license, bio_attributed_at,
               coalesce(popularity_score, 0) as popularity_score
        from band_members
        order by name
      `,
      sql`
        select id, band_id, member_id, tenure, weight, relation
        from memberships
      `,
      // Phase 3: one row per (band, platform) holding the band's official
      // social/streaming links. A separate array rather than a join: the
      // client folds it into a per-band lookup in loadGraphData() instead
      // of repeating link columns once per membership row over the wire.
      sql`
        select band_id, platform, url
        from band_links
      `,
      // Member badges: one row per (member, platform), mirroring
      // band_links. The client folds it into a per-member lookup for the
      // person card, same shape as the band side.
      sql`
        select member_id, platform, url
        from member_links
      `,
    ]);
    return { ok: true, bands, members, memberships, band_links, member_links };
  };

  const buildPayload = async () => {
    try {
      return await buildPayloadWithAttribution();
    } catch (err) {
      const msg = String((err && err.message) || err || '');
      if (!/bio_source|bio_license|bio_attributed|formed_in|origin_|also_cities/.test(msg)) throw err;
      console.warn('bands_neon: attribution columns missing, serving without them', msg);
      const [bands, members, memberships, band_links, member_links] = await Promise.all([
        sql`select id, name, city, state, country, genre, years_active, label, albums, bio, csv_origin, created_at, added_by from bands order by name`,
        sql`select id, name, city, state, country, instrument1, instrument2, years_active, bio, coalesce(popularity_score, 0) as popularity_score from band_members order by name`,
        sql`select id, band_id, member_id, tenure, weight, relation from memberships`,
        sql`select band_id, platform, url from band_links`,
        sql`select member_id, platform, url from member_links`,
      ]);
      return { ok: true, bands, members, memberships, band_links, member_links };
    }
  };

  const toResponse = (payload) => new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': BANDS_CACHE_CONTROL,
      'netlify-cdn-cache-control': BANDS_CDN_CACHE_CONTROL,
    },
  });

  try {
    // Neon transfer (2026-10-10): serve the saved Blobs copy when the data
    // version is unchanged, instead of re-reading ~8 MB from Neon on every
    // CDN refresh. Falls back to the queries above on any Blob error.
    return await serveCachedGraph({
      sql,
      tables: BANDS_TABLES,
      prefix: 'api-bands',
      buildPayload,
      toResponse,
    });
  } catch (err) {
    console.error('bands_neon GET failed', err);
    return serverError('could not load bands', {
      message: err && err.message ? String(err.message) : 'unknown',
    });
  }
};

// Netlify Functions v2 route config: mount at /api/bands for the client's
// new read path. Does NOT collide with bands.mjs, which has no `config`
// export and therefore only serves the legacy `/.netlify/functions/bands`
// path.
// Browsers: 60s fresh, then up to an hour of "serve the old copy while
// fetching a new one".
export const BANDS_CACHE_CONTROL = 'public, max-age=60, stale-while-revalidate=3600';
// Netlify's CDN: 1 hour (2026-10-10; was 10 minutes from 2026-10-09). Every
// CDN refresh is a full read of the graph from Neon (~8 MB raw), and the
// project hit Neon's monthly transfer limit. 600s allowed ~144 reads a day;
// 3600s allows ~24. Others may see an edit up to ~an hour late; the editor
// still sees their own change at once (the ?v= bypass above). Only the CDN
// is longer, so no phone holds an old copy any longer than before.
export const BANDS_CDN_CACHE_CONTROL = 'public, max-age=3600, stale-while-revalidate=3600, durable';

export const config = { path: '/api/bands', method: 'GET' };
