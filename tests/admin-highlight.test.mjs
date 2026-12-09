// POST /api/admin/highlight — write today's Blabbermouth highlight list
// (rotating opening constellation, news-cycle v1).
//
// What this locks in:
//
//   1. Method + auth: only POST with the admin token gets through (same
//      pattern as admin_member_apply.mjs / admin_band_apply.mjs).
//   2. Body shape: a JSON object with an `items` array, at most 50 items.
//   3. The handler delegates the write to writeHighlightList in
//      _highlight.mjs (the per-item validation and the never-wipe-on-all-bad
//      rule live there — see highlight-store.test.mjs), against the
//      game-daily-cache Blobs store.
//   4. No database involved: unlike the band/member apply endpoints this
//      one never touches Neon, so there is no DB gate here.
//
// Handler level only: the Blobs store is not available in plain node, so
// the happy path (a write reaching Blobs) is pinned by source assertion +
// the _highlight tests, not by a live write. A valid authed request in
// this environment answers 500 (blobs unavailable), never a write.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import adminHighlight from '../netlify/functions/admin_highlight.mjs';

const TEST_ADMIN_TOKEN = 'test-admin-token';

function req(method, headers = {}, body) {
  const init = { method, headers: new Headers(headers) };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!init.headers.get('content-type') && typeof body !== 'string') {
      init.headers.set('content-type', 'application/json');
    }
  }
  return new Request('https://example.test/api/admin/highlight', init);
}

function withAdminToken(fn) {
  return async () => {
    const before = process.env.ADMIN_TOKEN;
    process.env.ADMIN_TOKEN = TEST_ADMIN_TOKEN;
    try {
      await fn();
    } finally {
      if (before === undefined) delete process.env.ADMIN_TOKEN;
      else process.env.ADMIN_TOKEN = before;
    }
  };
}

const adminHeaders = { 'x-admin-token': TEST_ADMIN_TOKEN };

const GOOD_ITEMS = [
  {
    name: 'Metallica',
    headline: 'METALLICA ANNOUNCE 2027 STADIUM TOUR',
    articleUrl: 'https://blabbermouth.net/news/metallica-announce-2027-stadium-tour',
  },
];

// ---------------------------------------------------------------------------
// Method + auth (no store touched)
// ---------------------------------------------------------------------------

test('GET /api/admin/highlight is rejected with 405', async () => {
  const r = await adminHighlight(req('GET'));
  assert.equal(r.status, 405);
});

test('POST without an admin token is rejected with 401', async () => {
  const r = await adminHighlight(req('POST', {}, { items: GOOD_ITEMS }));
  assert.equal(r.status, 401);
});

test('POST with the wrong admin token is rejected with 401', async () => {
  const r = await adminHighlight(req('POST', { 'x-admin-token': 'wrong' }, { items: GOOD_ITEMS }));
  assert.equal(r.status, 401);
});

test('POST with no ADMIN_TOKEN configured is rejected with 401', async () => {
  const before = process.env.ADMIN_TOKEN;
  delete process.env.ADMIN_TOKEN;
  try {
    const r = await adminHighlight(req('POST', adminHeaders, { items: GOOD_ITEMS }));
    assert.equal(r.status, 401);
  } finally {
    if (before !== undefined) process.env.ADMIN_TOKEN = before;
  }
});

// ---------------------------------------------------------------------------
// Body shape (authed, no store touched)
// ---------------------------------------------------------------------------

test('POST with a non-JSON body is rejected with 400', withAdminToken(async () => {
  const r = await adminHighlight(req('POST', adminHeaders, '{not json'));
  assert.equal(r.status, 400);
}));

test('POST with a non-object body is rejected with 400', withAdminToken(async () => {
  const r = await adminHighlight(req('POST', adminHeaders, [GOOD_ITEMS[0]]));
  assert.equal(r.status, 400);
}));

test('POST without an items array is rejected with 400', withAdminToken(async () => {
  const r = await adminHighlight(req('POST', adminHeaders, { items: 'nope' }));
  assert.equal(r.status, 400);
  const body = await r.json();
  assert.equal(body.field, 'items');
}));

test('POST with more than 50 items is rejected with 400', withAdminToken(async () => {
  const items = Array.from({ length: 51 }, (_, i) => ({ ...GOOD_ITEMS[0], name: `Band ${i}` }));
  const r = await adminHighlight(req('POST', adminHeaders, { items }));
  assert.equal(r.status, 400);
  const body = await r.json();
  assert.equal(body.field, 'items');
}));

// ---------------------------------------------------------------------------
// Store unavailable in plain node: a valid authed request 500s, never writes
// ---------------------------------------------------------------------------

test('POST with a valid body but no Blobs context answers 500', withAdminToken(async () => {
  const r = await adminHighlight(req('POST', adminHeaders, { items: GOOD_ITEMS }));
  assert.equal(r.status, 500);
  const body = await r.json();
  assert.equal(body.ok, false);
}));

// ---------------------------------------------------------------------------
// Source pins: the handler delegates to the shared highlight store module
// ---------------------------------------------------------------------------

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(join(__dirname, '..', 'netlify', 'functions', 'admin_highlight.mjs'), 'utf8');

test('admin_highlight.mjs mounts POST /api/admin/highlight', () => {
  assert.match(src, /path: '\/api\/admin\/highlight'/);
  assert.match(src, /method: 'POST'/);
});

test('admin_highlight.mjs writes through writeHighlightList in _highlight.mjs', () => {
  assert.match(src, /from '\.\/_highlight\.mjs'/);
  assert.match(src, /writeHighlightList\(store, date, items\)/);
  assert.match(src, /HIGHLIGHT_STORE_NAME/);
});

test('admin_highlight.mjs has no database gate (Blobs only, no Neon)', () => {
  assert.doesNotMatch(src, /getSql|isDbConfigured|dbUnavailable/);
});
