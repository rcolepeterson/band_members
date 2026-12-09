// POST /api/admin/refresh-graph — rebuildBands() (admin_refresh_graph.mjs).
//
// Regression test for Dec 8, 2026: rebuildBands built the api-bands payload
// with only four selects (bands, members, memberships, band_links) while
// bands_neon.mjs buildPayload had grown a fifth (member_links). The refresh
// therefore overwrote the current-version blob with a payload missing the
// member_links key, and /api/bands served that stale shape until the data
// version changed again — so member badges never rendered even though
// /api/graph-card already returned the links.
//
// This test drives the real rebuildBands against pglite with a real-Postgres
// schema subset (same harness shape as admin-band-apply.test.mjs) and pins:
//   - the stored payload carries member_links rows;
//   - the rows count includes them;
//   - the payload key set matches bands_neon.mjs buildPayload exactly, so
//     the two builders cannot drift silently again;
//   - the version string covers member_links (BANDS_TABLES).

import test from 'node:test';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';

import { rebuildBands } from '../netlify/functions/admin_refresh_graph.mjs';

// --- Neon-shaped tagged template over pglite (see admin-band-apply.test.mjs)
// --- with sql.unsafe support: getDataVersion interpolates table names via
// --- sql.unsafe(), which the real Neon driver inlines raw; here an
// --- { __unsafe } marker does the same.
function makeSql(db) {
  const tag = async (strings, ...values) => {
    let text = '';
    const params = [];
    strings.forEach((s, i) => {
      text += s;
      if (i < values.length) {
        const v = values[i];
        if (v && typeof v === 'object' && '__unsafe' in v) text += v.__unsafe;
        else {
          params.push(v);
          text += `$${params.length}`;
        }
      }
    });
    return (await db.query(text, params)).rows;
  };
  tag.unsafe = (s) => ({ __unsafe: s });
  tag.transaction = async (queries) => Promise.all(queries);
  tag.db = db;
  return tag;
}

function makeMockStore() {
  const data = {};
  return {
    data,
    sets: [],
    async get(key) {
      const v = data[key];
      return v === undefined ? null : JSON.parse(JSON.stringify(v));
    },
    async setJSON(key, value) {
      this.sets.push(key);
      data[key] = JSON.parse(JSON.stringify(value));
    },
  };
}

async function makeDb() {
  const db = new PGlite();
  await db.exec(`
    create table bands (
      id uuid primary key default gen_random_uuid(),
      name text not null, city text, state text, country text, genre text,
      years_active text, label text, albums text, bio text,
      csv_origin boolean not null default false,
      added_by uuid,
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
      created_at timestamptz not null default now()
    );
    create table band_links (
      band_id uuid not null references bands(id) on delete cascade,
      platform text not null check (platform in ('spotify','apple_music','youtube','bandcamp','instagram','tiktok','facebook','x','website')),
      url text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key (band_id, platform)
    );
    create table member_links (
      member_id uuid not null references band_members(id) on delete cascade,
      platform text not null check (platform in ('spotify','apple_music','youtube','bandcamp','instagram','tiktok','facebook','x','website')),
      url text not null,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key (member_id, platform)
    );
  `);
  return db;
}

test('rebuildBands stores member_links and matches the live /api/bands payload shape', async () => {
  const db = await makeDb();
  const sql = makeSql(db);
  const store = makeMockStore();

  const { rows: [{ id: band_id }] } = await db.query(
    `insert into bands (name, city) values ('Test Band', 'Seattle') returning id`);
  const { rows: [{ id: member_id }] } = await db.query(
    `insert into band_members (name, city) values ('Test Person', 'Seattle') returning id`);
  await db.query(
    `insert into memberships (band_id, member_id, weight) values ($1, $2, 1)`,
    [band_id, member_id]);
  await db.query(
    `insert into band_links (band_id, platform, url) values ($1, 'spotify', 'https://open.spotify.com/artist/test')`,
    [band_id]);
  await db.query(
    `insert into member_links (member_id, platform, url) values
       ($1, 'website', 'https://example.com'),
       ($1, 'instagram', 'https://www.instagram.com/testperson')`,
    [member_id]);

  const result = await rebuildBands(sql, store);

  // Rows: 1 band + 1 member + 1 membership + 1 band_link + 2 member_links.
  assert.equal(result.rows, 6);

  const payload = store.data[result.key];
  assert.ok(payload, 'payload stored under the returned key');
  assert.equal(payload.ok, true);
  // The two builders must stay in sync: exact key set of buildPayload.
  assert.deepEqual(
    Object.keys(payload).sort(),
    ['band_links', 'bands', 'member_links', 'members', 'memberships', 'ok']);
  assert.equal(payload.bands.length, 1);
  assert.equal(payload.members.length, 1);
  assert.equal(payload.memberships.length, 1);
  assert.equal(payload.band_links.length, 1);
  assert.equal(payload.member_links.length, 2);
  const byPlatform = Object.fromEntries(payload.member_links.map((r) => [r.platform, r.url]));
  assert.equal(byPlatform.website, 'https://example.com');
  assert.equal(byPlatform.instagram, 'https://www.instagram.com/testperson');
  assert.equal(payload.member_links[0].member_id, member_id);

  // Meta tracks the version that covers member_links.
  const meta = store.data['api-bands-meta'];
  assert.ok(meta.version.includes('member_links:'), `version covers member_links: ${meta.version}`);
  assert.ok(typeof meta.builtAt === 'number');
});

test('rebuildBands with no member links stores an empty member_links array (not a missing key)', async () => {
  const db = await makeDb();
  const sql = makeSql(db);
  const store = makeMockStore();

  await db.query(`insert into bands (name, city) values ('Lonely Band', 'Tacoma')`);

  const result = await rebuildBands(sql, store);
  const payload = store.data[result.key];
  assert.deepEqual(payload.member_links, []);
  assert.equal(result.rows, 1);
});
