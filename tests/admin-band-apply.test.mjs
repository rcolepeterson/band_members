// POST /api/admin/band-apply (admin_band_apply.mjs) — Option B bulk apply.
//
// Two layers, following the repo's conventions:
//   - Handler-level tests (auth / method / body shape / 503) need no DB:
//     auth runs before any DB touch, exactly like bands-write-endpoints.
//   - applyOneBand() tests run the real write path against pglite with a
//     real-Postgres schema subset, through the same Neon-shaped tagged
//     template the production code uses (see rate-limit.test.mjs /
//     apply-enrichments.test.mjs) — no mocks, no live Neon.
//   - Source-assertion tests pin the R8 rule: this endpoint must never call
//     the notify helpers (bulk applies do not email followers), and the
//     shared write helper must keep its contribution logging for signed-in
//     callers while skipping it for the actorless bulk path.
//
// sql.transaction in the harness is Promise.all over the query promises:
// it exercises the query sequence, not Neon atomicity — atomicity on Neon
// comes from the driver. A deploy-preview round-trip (POST a 2-band batch
// with a valid admin token, then re-POST it and expect created + exists)
// is still owed before the first real slice; see the ship handoff.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { PGlite } from '@electric-sql/pglite';

import { DB_URL_ENV } from '../netlify/functions/_db.mjs';
import adminBandApply, { applyOneBand } from '../netlify/functions/admin_band_apply.mjs';
import { createBandInNeon } from '../netlify/functions/_bands_write.mjs';

const FUNCTIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'netlify', 'functions');
const readFn = (name) => readFileSync(path.join(FUNCTIONS_DIR, name), 'utf8');

const TEST_ADMIN_TOKEN = 'test-admin-token';

// --- a Neon-shaped tagged template over pglite -------------------------------
async function makeSql() {
  const db = new PGlite();
  await db.exec(`
    create table users (
      id uuid primary key default gen_random_uuid(),
      email text,
      bands_added integer not null default 0,
      updated_at timestamptz not null default now()
    );
    create table bands (
      id uuid primary key default gen_random_uuid(),
      name text not null, city text, state text, country text, genre text,
      years_active text, label text, albums text, bio text,
      csv_origin boolean not null default false,
      added_by uuid references users(id) on delete set null,
      edited_by uuid references users(id) on delete set null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create table band_members (
      id uuid primary key default gen_random_uuid(),
      name text not null, city text, state text, country text,
      instrument1 text, instrument2 text, years_active text, bio text,
      popularity_score integer not null default 0,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create table memberships (
      id bigserial primary key,
      band_id uuid not null references bands(id) on delete cascade,
      member_id uuid not null references band_members(id) on delete cascade,
      tenure text, weight integer not null default 1,
      relation text not null default 'member_of',
      created_at timestamptz not null default now(),
      unique (band_id, member_id)
    );
    create table band_links (
      band_id uuid not null references bands(id) on delete cascade,
      platform text not null check (platform in ('spotify','apple_music','youtube','bandcamp','instagram','tiktok','facebook','x','website')),
      url text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key (band_id, platform)
    );
    create table contributions (
      id bigserial primary key,
      user_id uuid not null references users(id) on delete cascade,
      action text not null check (action in ('add_band','edit_band','edit_band_members','edit_person_bio')),
      band_id text, band_name text,
      metadata jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now()
    );
  `);
  const sql = async (strings, ...values) => {
    const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), '');
    return (await db.query(text, values)).rows;
  };
  // Transaction shim: exercises the query sequence, not Neon atomicity
  // (see the header comment).
  sql.transaction = async (queries) => Promise.all(queries);
  sql.db = db;
  return sql;
}

function req(method, headers = {}, body) {
  const init = { method, headers: new Headers(headers) };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!init.headers.get('content-type') && typeof body !== 'string') {
      init.headers.set('content-type', 'application/json');
    }
  }
  return new Request('https://example.test/api/admin/band-apply', init);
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

function withoutDb(fn) {
  return async () => {
    const before = process.env[DB_URL_ENV];
    delete process.env[DB_URL_ENV];
    try {
      await fn();
    } finally {
      if (before !== undefined) process.env[DB_URL_ENV] = before;
    }
  };
}

function withFakeDb(fn) {
  return async () => {
    const before = process.env[DB_URL_ENV];
    process.env[DB_URL_ENV] = 'postgresql://fake:fake@fake/fake';
    try {
      await fn();
    } finally {
      if (before === undefined) delete process.env[DB_URL_ENV];
      else process.env[DB_URL_ENV] = before;
    }
  };
}

const adminHeaders = { 'x-admin-token': TEST_ADMIN_TOKEN };

// ============================================================================
// Handler level: method, auth, body shape (no DB touched)
// ============================================================================

test('GET /api/admin/band-apply is rejected with 405', async () => {
  const r = await adminBandApply(req('GET'));
  assert.equal(r.status, 405);
});

test('PUT /api/admin/band-apply is rejected with 405', async () => {
  const r = await adminBandApply(req('PUT', adminHeaders));
  assert.equal(r.status, 405);
});

test('POST /api/admin/band-apply returns 401 when no admin token is provided',
  withoutDb(withAdminToken(async () => {
    const r = await adminBandApply(req('POST', {}, { bands: [] }));
    assert.equal(r.status, 401);
  }))
);

test('POST /api/admin/band-apply returns 401 for a wrong admin token',
  withoutDb(withAdminToken(async () => {
    const r = await adminBandApply(req('POST', { 'x-admin-token': 'nope' }, { bands: [] }));
    assert.equal(r.status, 401);
  }))
);

test('POST /api/admin/band-apply returns 503 when authorized but DB URL is missing',
  withoutDb(withAdminToken(async () => {
    const r = await adminBandApply(req('POST', adminHeaders, { bands: [{ name: 'X' }] }));
    assert.equal(r.status, 503);
  }))
);

test('POST /api/admin/band-apply returns 400 when body is not JSON',
  withFakeDb(withAdminToken(async () => {
    const r = await adminBandApply(
      req('POST', { ...adminHeaders, 'content-type': 'application/json' }, 'not json {')
    );
    assert.equal(r.status, 400);
  }))
);

test('POST /api/admin/band-apply returns 400 when bands is missing',
  withFakeDb(withAdminToken(async () => {
    const r = await adminBandApply(req('POST', adminHeaders, {}));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.field, 'bands');
  }))
);

test('POST /api/admin/band-apply returns 400 when bands is not an array',
  withFakeDb(withAdminToken(async () => {
    const r = await adminBandApply(req('POST', adminHeaders, { bands: 'nope' }));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.field, 'bands');
  }))
);

test('POST /api/admin/band-apply returns 400 when bands is empty',
  withFakeDb(withAdminToken(async () => {
    const r = await adminBandApply(req('POST', adminHeaders, { bands: [] }));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.field, 'bands');
  }))
);

test('POST /api/admin/band-apply returns 400 when bands exceeds 100 per request',
  withFakeDb(withAdminToken(async () => {
    const bands = Array.from({ length: 101 }, (_, i) => ({ name: `Band ${i}` }));
    const r = await adminBandApply(req('POST', adminHeaders, { bands }));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.field, 'bands');
  }))
);

// ============================================================================
// applyOneBand(): the real write path, against pglite
// ============================================================================

const bandRecord = (over = {}) => ({
  name: 'Supershit 666',
  city: 'Stockholm',
  state: '',
  country: 'SWE',
  genre: 'Rock',
  bio: 'A Swedish supergroup.',
  members: [
    { name: 'Ginger Wildheart', instrument1: 'Vocals, Guitar', weight: 1 },
    { name: 'Dregen', instrument1: 'Vocals, Guitar', weight: 1 },
  ],
  links: { spotify: 'https://open.spotify.com/artist/abc123' },
  ...over,
});

test('a valid band is created with a band_id, members, memberships and links', async () => {
  const sql = await makeSql();
  const result = await applyOneBand(sql, bandRecord());
  assert.equal(result.action, 'created');
  assert.ok(result.band_id, 'expected a band_id');
  assert.equal(result.name, 'Supershit 666');

  const [band] = await sql`select * from bands where id = ${result.band_id}`;
  assert.equal(band.bio, 'A Swedish supergroup.');
  assert.equal(band.added_by, null, 'admin bulk apply has no actor to attribute');

  const members = await sql`select * from band_members order by name`;
  assert.equal(members.length, 2);
  const memberships = await sql`select * from memberships where band_id = ${result.band_id}`;
  assert.equal(memberships.length, 2);
  assert.ok(memberships.every((m) => m.weight === 1));
  assert.ok(memberships.every((m) => m.relation === 'member_of'));

  const links = await sql`select * from band_links where band_id = ${result.band_id}`;
  assert.equal(links.length, 1);
  assert.equal(links[0].platform, 'spotify');
});

test('re-applying the same band returns exists with the existing band_id and writes no duplicate', async () => {
  const sql = await makeSql();
  const first = await applyOneBand(sql, bandRecord());
  assert.equal(first.action, 'created');

  const second = await applyOneBand(sql, bandRecord({
    links: { spotify: 'https://open.spotify.com/artist/xyz789' },
  }));
  assert.equal(second.action, 'exists');
  assert.equal(second.band_id, first.band_id);

  const bands = await sql`select count(*)::int as n from bands`;
  assert.equal(bands[0].n, 1, 're-apply must not insert a second band row');

  // The payload's links are still upserted on the exists path.
  const links = await sql`select * from band_links where band_id = ${first.band_id}`;
  assert.equal(links.length, 1);
  assert.equal(links[0].url, 'https://open.spotify.com/artist/xyz789');
});

test('an existing band keeps its bio unless force_bio is true', async () => {
  const sql = await makeSql();
  const first = await applyOneBand(sql, bandRecord());
  assert.equal(first.action, 'created');

  const unforced = await applyOneBand(sql, bandRecord({ bio: 'A rewritten bio.' }));
  assert.equal(unforced.action, 'exists');
  assert.equal(unforced.detail, undefined);
  const [kept] = await sql`select bio from bands where id = ${first.band_id}`;
  assert.equal(kept.bio, 'A Swedish supergroup.', 'bio must survive a re-apply without force_bio');

  const forced = await applyOneBand(sql, bandRecord({ bio: 'A rewritten bio.', force_bio: true }));
  assert.equal(forced.action, 'exists');
  assert.match(forced.detail, /force_bio/);
  const [changed] = await sql`select bio from bands where id = ${first.band_id}`;
  assert.equal(changed.bio, 'A rewritten bio.');
});

test('force_bio with an empty bio does not blank the existing bio', async () => {
  const sql = await makeSql();
  const first = await applyOneBand(sql, bandRecord());
  const forced = await applyOneBand(sql, bandRecord({ bio: '   ', force_bio: true }));
  assert.equal(forced.action, 'exists');
  const [kept] = await sql`select bio from bands where id = ${first.band_id}`;
  assert.equal(kept.bio, 'A Swedish supergroup.');
});

test('a bio containing a URL fails per-band validation and writes nothing', async () => {
  const sql = await makeSql();
  const result = await applyOneBand(sql, bandRecord({ bio: 'See https://example.com for more.' }));
  assert.equal(result.action, 'failed');
  assert.equal(result.error_code, 'validation');
  assert.match(result.detail, /bio/);
  const bands = await sql`select count(*)::int as n from bands`;
  assert.equal(bands[0].n, 0, 'a validation failure must not insert anything');
});

test('an itunes.apple.com link fails per-band validation (apple_music is music.apple.com only)', async () => {
  const sql = await makeSql();
  const result = await applyOneBand(sql, bandRecord({
    links: { apple_music: 'https://itunes.apple.com/us/artist/x/123' },
  }));
  assert.equal(result.action, 'failed');
  assert.equal(result.error_code, 'validation');
  assert.match(result.detail, /links\.apple_music/);
});

test('a referenced member id that does not exist fails per-band, it is not a batch failure', async () => {
  const sql = await makeSql();
  const result = await applyOneBand(sql, bandRecord({
    members: [{ id: '11111111-1111-1111-1111-111111111111', name: 'Ghost', weight: 1 }],
  }));
  assert.equal(result.action, 'failed');
  assert.equal(result.error_code, 'missing_member');
});

test('an explicit member id threads the membership to that person and creates no new person', async () => {
  const sql = await makeSql();
  const [seeded] = await sql`
    insert into band_members (name, instrument1) values ('Nicke Andersson', 'Drums') returning id`;
  const result = await applyOneBand(sql, bandRecord({
    members: [{ id: seeded.id, name: 'Nicke Andersson', instrument1: 'Drums', weight: 1 }],
  }));
  assert.equal(result.action, 'created');
  const memberships = await sql`select * from memberships where band_id = ${result.band_id}`;
  assert.equal(memberships.length, 1);
  assert.equal(memberships[0].member_id, seeded.id);
  const people = await sql`select count(*)::int as n from band_members`;
  assert.equal(people[0].n, 1, 'an explicit id must not create a second person row');
});

test('a by-name member matching a live person threads to that person (first match) and fills empty instruments', async () => {
  const sql = await makeSql();
  const [seeded] = await sql`
    insert into band_members (name) values ('Nicke Andersson') returning id`;
  const result = await applyOneBand(sql, bandRecord({
    members: [{ name: 'Nicke Andersson', instrument1: 'Drums', weight: 1 }],
  }));
  assert.equal(result.action, 'created');
  const memberships = await sql`select * from memberships where band_id = ${result.band_id}`;
  assert.equal(memberships[0].member_id, seeded.id);
  const people = await sql`select count(*)::int as n from band_members where lower(name) = 'nicke andersson'`;
  assert.equal(people[0].n, 1, 'by-name resolution must reuse the live person, not insert a duplicate');
  const [person] = await sql`select instrument1 from band_members where id = ${seeded.id}`;
  assert.equal(person.instrument1, 'Drums', 'empty instruments are filled from the payload');
});

test('a missing band name fails per-band validation', async () => {
  const sql = await makeSql();
  const result = await applyOneBand(sql, bandRecord({ name: '   ' }));
  assert.equal(result.action, 'failed');
  assert.equal(result.error_code, 'validation');
});

test('more than 50 members fails per-band validation', async () => {
  const sql = await makeSql();
  const members = Array.from({ length: 51 }, (_, i) => ({ name: `Member ${i}`, weight: 2 }));
  const result = await applyOneBand(sql, bandRecord({ members }));
  assert.equal(result.action, 'failed');
  assert.equal(result.error_code, 'validation');
});

test('one failed band does not stop the next band from applying', async () => {
  const sql = await makeSql();
  const bad = await applyOneBand(sql, bandRecord({ bio: 'See https://example.com.' }));
  assert.equal(bad.action, 'failed');
  const good = await applyOneBand(sql, bandRecord({ name: 'Thunder Express', city: 'Stockholm' }));
  assert.equal(good.action, 'created');
  assert.ok(good.band_id);
});

// ============================================================================
// _bands_write.mjs: the actorless bulk path must not break signed-in callers
// ============================================================================

test('createBandInNeon with a real userId still logs the add_band contribution and bumps the counter', async () => {
  const sql = await makeSql();
  const [user] = await sql`insert into users (email) values ('maintainer@example.com') returning id`;
  const result = await createBandInNeon(sql, {
    name: 'Diamond Dogs', city: 'Katrineholm', state: '', country: 'SWE',
    genre: 'Rock', years_active: '', label: '', albums: '', bio: '',
    members: [], links: {}, userId: user.id,
  });
  assert.equal(result.ok, true);
  const contributions = await sql`select * from contributions where user_id = ${user.id}`;
  assert.equal(contributions.length, 1);
  assert.equal(contributions[0].action, 'add_band');
  const [after] = await sql`select bands_added from users where id = ${user.id}`;
  assert.equal(after.bands_added, 1);
});

test('createBandInNeon with a null userId creates the band with added_by null and no contribution row', async () => {
  const sql = await makeSql();
  const result = await createBandInNeon(sql, {
    name: 'Diamond Dogs', city: 'Katrineholm', state: '', country: 'SWE',
    genre: 'Rock', years_active: '', label: '', albums: '', bio: '',
    members: [], links: {}, userId: null,
  });
  assert.equal(result.ok, true);
  const [band] = await sql`select * from bands where id = ${result.band.id}`;
  assert.equal(band.added_by, null);
  const contributions = await sql`select count(*)::int as n from contributions`;
  assert.equal(contributions[0].n, 0, 'no actor means no contribution row (user_id is NOT NULL)');
});

// ============================================================================
// Source assertions: route, shared helpers, R8 notification suppression
// ============================================================================

test('admin_band_apply.mjs mounts POST /api/admin/band-apply', () => {
  const src = readFn('admin_band_apply.mjs');
  assert.match(src, /export const config\s*=\s*\{\s*path:\s*['"]\/api\/admin\/band-apply['"]\s*,\s*method:\s*['"]POST['"]\s*\}/);
});

test('admin_band_apply.mjs reuses the shared create helper and the single-create validator', () => {
  const src = readFn('admin_band_apply.mjs');
  assert.match(src, /import\s*\{[^}]*createBandInNeon[^}]*\}\s*from\s*['"]\.\/_bands_write\.mjs['"]/);
  assert.match(src, /import\s*\{[^}]*validateCreateBody[^}]*\}\s*from\s*['"]\.\/bands_create\.mjs['"]/);
});

test('admin_band_apply.mjs never calls the notify helpers (R8: bulk applies do not email followers)', () => {
  const src = readFn('admin_band_apply.mjs');
  // Match call sites (name followed by `(`), not the header comment that
  // names these helpers to explain why they are deliberately not called.
  assert.doesNotMatch(src, /notifyBandTouched\s*\(/);
  assert.doesNotMatch(src, /notifyMemberTouched\s*\(/);
  assert.doesNotMatch(src, /sendContributorThankYou\s*\(/);
  assert.doesNotMatch(src, /import\s*\{[^}]*notify[^}]*\}\s*from\s*['"]\.\/_notify\.mjs['"]/);
});
