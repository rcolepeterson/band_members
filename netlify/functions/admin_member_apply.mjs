// POST /api/admin/member-apply — attach social/streaming links to
// reviewed member (person) records (member badges, mirroring the band
// suite in admin_band_apply.mjs).
//
// Admin-only: requires the ADMIN_TOKEN env var as the x-admin-token header
// (same pattern as admin_band_apply.mjs). No rate limit — the admin path
// is the trusted bulk path; the CLI paces itself in slices instead.
//
// Body: { members: [ { id, links: {...} } ] } — links is the same
// { platform: url } map validateLinksInput accepts (the nine platforms in
// _links.mjs); null/empty-string values delete that platform's link.
//
// Per-member semantics (designed for resume — re-POSTing an applied batch
// is safe):
//   - id is REQUIRED and must already exist in band_members. This endpoint
//     attaches links ONLY — it never creates members, and it never
//     resolves a member by name. That kills the first-match threading
//     risk outright: the trap that bit the Roxie apply (first-name-only
//     'Shane' would have threaded to Sudden Rush's Shane) cannot happen
//     here, because there is no name lookup at all.
//   - valid id + valid links -> updated (upsert semantics; re-POSTing the
//     same body is a no-op, not a duplicate).
//   - unknown id -> failed with error_code 'missing_member'.
//   - malformed id (not a UUID) -> failed with error_code 'invalid_id'.
//   - validation failure -> failed with error_code 'validation' + detail.
//   - server error -> failed with error_code 'server_error' + detail.
//     A failed member never fails the batch.
//   - No bio handling, no force_bio, no membership changes.
//
// R8 — NOTIFICATIONS ARE DELIBERATELY NOT SENT by this endpoint, same as
// admin_band_apply.mjs: bulk applies are announced by the person running
// them, not by the endpoint (Resend daily cap 90).

import {
  getSql,
  isDbConfigured,
  ok,
  badRequest,
  unauthorized,
  dbUnavailable,
  methodNotAllowed,
} from './_db.mjs';
import { normalizeLinksInput, memberLinkWriteQueries } from './_links.mjs';

const ADMIN_TOKEN_HEADER = 'x-admin-token';
const MAX_MEMBERS_PER_REQUEST = 100;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isAdminAuthorized(req) {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) return false;
  const provided = req.headers?.get?.(ADMIN_TOKEN_HEADER) || '';
  return provided === expected;
}

// Apply links to one reviewed member record. Pure DB logic (no
// Request/Response) so tests can drive it against pglite without a live
// Neon connection. Returns { id, name?, action, error_code?, detail? }.
export async function applyOneMember(sql, record) {
  const id = record && typeof record.id === 'string' ? record.id.trim() : '';
  if (!id) {
    return { id: null, action: 'failed', error_code: 'missing_id', detail: 'member id is required' };
  }
  if (!UUID_RE.test(id)) {
    return { id, action: 'failed', error_code: 'invalid_id', detail: 'member id must be a UUID' };
  }

  const normalized = normalizeLinksInput(record.links);
  if (!normalized.ok) {
    return {
      id,
      action: 'failed',
      error_code: 'validation',
      detail: normalized.field
        ? `${normalized.error} (field: ${normalized.field})`
        : normalized.error,
    };
  }

  try {
    const existing = await sql`
      select id, name from band_members where id = ${id} limit 1
    `;
    if (!existing || !existing.length) {
      return { id, action: 'failed', error_code: 'missing_member', detail: 'no member with that id exists' };
    }
    const name = existing[0].name ?? null;

    const linkQueries = memberLinkWriteQueries(sql, id, normalized.links);
    if (linkQueries.length) await sql.transaction(linkQueries);

    return { id, name, action: 'updated' };
  } catch (err) {
    // Per-member failure only — never fail the batch. No record body is
    // logged (it is caller data, not diagnostics).
    console.error('admin_member_apply: member failed', id, err);
    return {
      id,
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
  const members = body.members;
  if (!Array.isArray(members) || members.length === 0) {
    return badRequest('members must be a non-empty array', { field: 'members' });
  }
  if (members.length > MAX_MEMBERS_PER_REQUEST) {
    return badRequest(
      `at most ${MAX_MEMBERS_PER_REQUEST} members per request — split the batch into slices`,
      { field: 'members' }
    );
  }

  const sql = getSql();
  const results = [];
  for (const record of members) {
    results.push(await applyOneMember(sql, record));
  }
  return ok({ results });
};

export const config = { path: '/api/admin/member-apply', method: 'POST' };
