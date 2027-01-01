// The Hinge — "Your Δ" votes (Aaron, 2026-12-31).
//
// Each hinge detail page lets a visitor drag the blue (changed-side)
// dots to where they think the sound landed, then cast their Δ.
// Like a Facebook poll, the community result is hidden until you
// vote — the page only fetches it after a vote (or on a return visit
// with a stored vote), so the numbers are never in the page pre-vote.
//
// No account: the page mints a random voter token once and keeps it
// in localStorage. One row per (slug, token); re-voting upserts, so
// changing your mind updates the average without double-counting.
//
// Community Δ = average of each voter's individual Δ (computed here,
// server-side, from the editorial originals — never trusted from the
// client). The white node position per dial = average of that dial.
//
// HINGE_ORIGINALS below mirrors scripts/hinge-data.mjs (published
// hinges only). It is duplicated rather than imported because
// functions bundle from netlify/functions/; tests/hinge-pages.test.mjs
// asserts the two stay in sync, so adding a hinge means updating
// both and CI will say so if you forget.

import { getSql, isDbConfigured, ok, badRequest, methodNotAllowed, dbUnavailable, serverError } from './_db.mjs';
import { consume, clientIp, tooManyRequests } from './_rate_limit.mjs';

export const config = { path: '/api/hinge-vote' };

export const HINGE_ORIGINALS = {
  'devin-townsend': [98, 96, 18, 95],
  'metallica': [82, 78, 35, 88],
  'robert-trujillo': [94, 28, 52, 72],
  'pantera': [90, 35, 40, 85],
  'radiohead': [85, 20, 80, 90],
  'fleetwood-mac': [95, 30, 90, 25],
  'alice-in-chains': [92, 88, 30, 85],
};

const DIAL_COUNT = 4;

// Canonical schema lives in sql/hinge-votes-v1.sql (run in Neon first).
// This create-if-missing mirrors _rate_limit.mjs: a deploy that lands
// before the SQL runs should degrade, not break the vote button.
async function ensureTable(sql) {
  await sql`
    create table if not exists hinge_votes (
      slug        text not null,
      voter_token text not null,
      dial_1      integer not null check (dial_1 between 0 and 100),
      dial_2      integer not null check (dial_2 between 0 and 100),
      dial_3      integer not null check (dial_3 between 0 and 100),
      dial_4      integer not null check (dial_4 between 0 and 100),
      delta       integer not null check (delta between 0 and 100),
      created_at  timestamptz not null default now(),
      updated_at  timestamptz not null default now(),
      unique (slug, voter_token)
    )
  `;
}

async function communityStats(sql, slug) {
  const rows = await sql`
    select count(*)::int as votes,
           avg(dial_1) as d1, avg(dial_2) as d2,
           avg(dial_3) as d3, avg(dial_4) as d4,
           avg(delta) as community_delta
      from hinge_votes
     where slug = ${slug}
  `;
  const r = rows[0] || {};
  const votes = Number(r.votes || 0);
  if (!votes) return { slug, votes: 0, averages: null, communityDelta: null };
  return {
    slug,
    votes,
    averages: [r.d1, r.d2, r.d3, r.d4].map((v) => Math.round(Number(v) * 10) / 10),
    communityDelta: Math.round(Number(r.community_delta)),
  };
}

function validDials(dials) {
  return Array.isArray(dials)
    && dials.length === DIAL_COUNT
    && dials.every((v) => Number.isInteger(v) && v >= 0 && v <= 100);
}

export default async (req) => {
  if (!isDbConfigured()) return dbUnavailable();
  const sql = getSql();

  try {
    if (req.method === 'GET') {
      const slug = new URL(req.url).searchParams.get('slug') || '';
      if (!HINGE_ORIGINALS[slug]) return badRequest('unknown hinge');
      await ensureTable(sql);
      return ok(await communityStats(sql, slug));
    }

    if (req.method === 'POST') {
      // Anonymous endpoint, so the budget is per IP. Honest use is a
      // handful of votes (one per hinge, plus the odd change of mind);
      // a script minting tokens to stuff a Δ hits this quickly.
      const gate = await consume({
        sql,
        bucket: `hinge-vote:${clientIp(req)}`,
        limit: 60,
        windowSeconds: 3600,
      });
      if (!gate.allowed) return tooManyRequests('too many votes — try again later', gate.retryAfterSeconds);

      let body;
      try { body = await req.json(); } catch { return badRequest('invalid json'); }
      const slug = typeof body?.slug === 'string' ? body.slug : '';
      const token = typeof body?.token === 'string' ? body.token.trim() : '';
      const dials = body?.dials;

      if (!HINGE_ORIGINALS[slug]) return badRequest('unknown hinge');
      if (token.length < 16 || token.length > 128) return badRequest('invalid voter token');
      if (!validDials(dials)) return badRequest('dials must be 4 integers, 0-100');

      const originals = HINGE_ORIGINALS[slug];
      const delta = Math.round(
        dials.reduce((s, v, i) => s + Math.abs(originals[i] - v), 0) / DIAL_COUNT
      );

      await ensureTable(sql);
      await sql`
        insert into hinge_votes (slug, voter_token, dial_1, dial_2, dial_3, dial_4, delta)
        values (${slug}, ${token}, ${dials[0]}, ${dials[1]}, ${dials[2]}, ${dials[3]}, ${delta})
        on conflict (slug, voter_token) do update set
          dial_1 = excluded.dial_1,
          dial_2 = excluded.dial_2,
          dial_3 = excluded.dial_3,
          dial_4 = excluded.dial_4,
          delta = excluded.delta,
          updated_at = now()
      `;
      return ok({ ...(await communityStats(sql, slug)), yourDelta: delta });
    }

    return methodNotAllowed();
  } catch (error) {
    console.error('hinge_vote failed', error && error.message ? error.message : error);
    return serverError('vote failed');
  }
};
