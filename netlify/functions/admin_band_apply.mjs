// POST /api/admin/band-apply — bulk-apply reviewed band records (Option B,
// api-apply-design-2026-12-04 §5).
//
// Admin-only: requires the ADMIN_TOKEN env var as the x-admin-token header
// (same pattern as admin_refresh_graph.mjs). No rate limit — the admin path
// is the trusted bulk path; the CLI paces itself in slices instead.
//
// Body: { bands: [ full band records ] } — the same shape validateCreateBody
// accepts (name, city, state, country, genre, years_active, label, albums,
// bio, members[{ id? | name, instrument1?, instrument2?, tenure?, weight,
// relation? }], links{...}), plus an optional per-band force_bio flag.
//
// Per-band semantics (designed for resume — re-POSTing an applied batch is
// safe):
//   - valid + new identity -> created (band_id returned)
//   - same normalized name + city + country already live -> exists, with
//     existing_band_id; nothing is overwritten except: the payload's links
//     are upserted, and the bio is overwritten ONLY when that band's
//     payload says force_bio:true (and the payload bio is non-empty).
//   - validation failure / missing member id / server error -> failed with
//     error_code + detail. A failed band never fails the batch.
//   - members: explicit member UUIDs thread to that person (this is what
//     kills the R2 first-match risk for reviewed threads); new-by-name
//     members resolve by lower(name) first-match, exactly as create does
//     today — the review Space, not first-match, decides flagged names.
//
// R8 — NOTIFICATIONS ARE DELIBERATELY NOT SENT by this endpoint.
// bands_create's notifyBandTouched + contributor thank-you are skipped, and
// so is the member-join fan-out (notifyMemberTouched, which
// bands_edit_members.mjs fires): a fresh band has no followers to notify,
// but every threaded member DOES have followers, and a 500-band apply
// would email each of them once per new band — hundreds of "joined a new
// band" emails against the Resend daily cap (90). Bulk applies are
// announced by the person running them, not by the endpoint. If per-band
// notifications are ever wanted here, add them as an explicit opt-in flag
// with a per-batch cap — never silently.
//
// Write shape: createBandInNeon reuses the shared two-transaction shape
// (band + member upserts, then memberships + links); with no actor
// (userId null) the contribution/counter audit queries are skipped — see
// _bands_write.mjs. A crash between the two transactions leaves a band
// with no memberships, same narrow window as single create, recoverable
// via the roster edit endpoint.

import {
  getSql,
  isDbConfigured,
  ok,
  badRequest,
  unauthorized,
  dbUnavailable,
  methodNotAllowed,
} from './_db.mjs';
import { validateCreateBody } from './bands_create.mjs';
import { createBandInNeon } from './_bands_write.mjs';
import { bandLinkWriteQueries } from './_links.mjs';

const ADMIN_TOKEN_HEADER = 'x-admin-token';
const MAX_BANDS_PER_REQUEST = 100;

function isAdminAuthorized(req) {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) return false;
  const provided = req.headers?.get?.(ADMIN_TOKEN_HEADER) || '';
  return provided === expected;
}

function recordName(record) {
  if (record && typeof record === 'object' && typeof record.name === 'string' && record.name.trim()) {
    return record.name.trim();
  }
  return null;
}

// Apply one reviewed band record. Pure DB logic (no Request/Response) so
// tests can drive it against pglite without a live Neon connection.
// Returns { name, action, band_id?, error_code?, detail? }.
export async function applyOneBand(sql, record) {
  const name = recordName(record);
  const validated = validateCreateBody(record);
  if (!validated.ok) {
    return {
      name,
      action: 'failed',
      error_code: 'validation',
      detail: validated.field
        ? `${validated.error} (field: ${validated.field})`
        : validated.error,
    };
  }
  const data = validated.data;
  const forceBio = record && record.force_bio === true;

  try {
    const result = await createBandInNeon(sql, { ...data, userId: null });

    if (result.conflict) {
      // Exists: upsert the payload's links, overwrite the bio only on an
      // explicit force_bio, and report — never an error, so re-POSTing an
      // applied batch resumes cleanly.
      const existingBandId = result.existingBandId;
      const linkQueries = bandLinkWriteQueries(sql, existingBandId, data.links);
      if (linkQueries.length) await sql.transaction(linkQueries);
      let detail;
      if (forceBio && data.bio) {
        await sql`update bands set bio = ${data.bio}, updated_at = now() where id = ${existingBandId}`;
        detail = 'bio overwritten (force_bio)';
      }
      return {
        name,
        action: 'exists',
        band_id: existingBandId,
        ...(detail ? { detail } : {}),
      };
    }

    if (result.missingMemberIds) {
      return {
        name,
        action: 'failed',
        error_code: 'missing_member',
        detail: `one or more referenced member ids do not exist: ${result.missingMemberIds.join(', ')}`,
      };
    }

    return { name, action: 'created', band_id: result.band.id };
  } catch (err) {
    // Per-band failure only — never fail the batch. No record body is
    // logged (it is caller data, not diagnostics).
    console.error('admin_band_apply: band failed', name, err);
    return {
      name,
      action: 'failed',
      error_code: 'server_error',
      detail: err && err.message ? String(err.message) : 'unknown',
    };
  }
}

export default async (req) => {
  if (req.method !== 'POST') return methodNotAllowed();
  if (!isAdminAuthorized(req)) return unauthorized();
  if (!isDbConfigured()) return dbUnavailable();

  let body;
  try {
    body = await req.json();
  } catch {
    return badRequest('request body must be JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return badRequest('request body must be a JSON object');
  }
  const bands = body.bands;
  if (!Array.isArray(bands) || bands.length === 0) {
    return badRequest('bands must be a non-empty array', { field: 'bands' });
  }
  if (bands.length > MAX_BANDS_PER_REQUEST) {
    return badRequest(
      `at most ${MAX_BANDS_PER_REQUEST} bands per request — split the batch into slices`,
      { field: 'bands' }
    );
  }

  const sql = getSql();
  const results = [];
  for (const record of bands) {
    results.push(await applyOneBand(sql, record));
  }
  return ok({ results });
};

export const config = { path: '/api/admin/band-apply', method: 'POST' };
