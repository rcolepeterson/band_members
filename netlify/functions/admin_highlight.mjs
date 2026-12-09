// POST /api/admin/highlight — write today's Blabbermouth highlight list
// for the rotating opening constellation.
//
// Admin-only: requires the ADMIN_TOKEN env var as the x-admin-token header
// (same pattern as admin_member_apply.mjs). No rate limit — the admin path
// is the trusted bulk path; the 10am routine writes once a day.
//
// Body: { items: [ { name, headline, articleUrl } ] } — the day's matched
// stories. Validation is shape-only (see _highlight.mjs): name non-empty,
// headline non-empty, articleUrl an http(s) URL on blabbermouth.net. Bad
// items fail that item only, never the batch. The write REPLACES the whole
// day's list (the routine re-matches the feed and re-posts the full list);
// an explicitly empty list clears the day. A non-empty list with zero
// accepted items writes nothing, so a bad post cannot wipe a good list.
//
// No database involved (Blobs only), so there is no DB gate here — unlike
// the band/member apply endpoints, this one does not need Neon at all.
// No notifications: a highlight write is an ops action, not a band edit.

import { getStore } from '@netlify/blobs';
import {
  ok,
  badRequest,
  unauthorized,
  serverError,
  methodNotAllowed,
} from './_db.mjs';
import { pacificDate } from './_daily.mjs';
import {
  HIGHLIGHT_STORE_NAME,
  MAX_HIGHLIGHT_ITEMS,
  writeHighlightList,
} from './_highlight.mjs';

const ADMIN_TOKEN_HEADER = 'x-admin-token';

function isAdminAuthorized(req) {
  const expected = process.env.ADMIN_TOKEN;
  if (!expected) return false;
  const provided = req.headers?.get?.(ADMIN_TOKEN_HEADER) || '';
  return provided === expected;
}

export default async (req) => {
  if (req.method !== 'POST') return methodNotAllowed();
  if (!isAdminAuthorized(req)) return unauthorized();

  let body;
  try {
    body = await req.json();
  } catch {
    return badRequest('request body must be JSON');
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return badRequest('request body must be a JSON object');
  }
  const items = body.items;
  if (!Array.isArray(items)) {
    return badRequest('items must be an array', { field: 'items' });
  }
  if (items.length > MAX_HIGHLIGHT_ITEMS) {
    return badRequest(
      `at most ${MAX_HIGHLIGHT_ITEMS} highlight items per request`,
      { field: 'items' },
    );
  }

  let store;
  try {
    store = getStore({ name: HIGHLIGHT_STORE_NAME, consistency: 'strong' });
  } catch (err) {
    return serverError('blobs unavailable', { message: String((err && err.message) || err) });
  }

  const date = pacificDate();
  let result;
  try {
    result = await writeHighlightList(store, date, items);
  } catch (err) {
    console.error('admin_highlight: write failed', err);
    return serverError('highlight write failed', {
      message: err && err.message ? String(err.message) : 'unknown',
    });
  }
  return ok({ date: result.date, count: result.count, written: result.written, results: result.results });
};

export const config = { path: '/api/admin/highlight', method: 'POST' };
