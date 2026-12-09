// Phase 3b: social/streaming links for members (member badges).
//
// Mirrors tests/phase3-links.test.mjs in three layers:
//   1. _links.mjs member pure units — write-query building, diffing,
//      standalone write.
//   2. Handler tests — bands_neon 5th array, migrate member_links
//      table/index/trigger, graph-card memberCard links, and
//      admin_member_apply (auth/method/body via the handler, applyOneMember
//      via pglite with a real-Postgres schema subset).
//   3. Client tests — buildMemberLinksMap + memberLinksForNode extracted
//      from graph/index.html by brace-matching (the exact code that
//      ships), plus structural guards that the person card wires the
//      member map and the governor fold seeds it.
//
// R8 note: like admin_band_apply, this endpoint must never call the notify
// helpers — source assertions pin that below.

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

// --- server: pure units (no DB, no stub needed) ------------------------------
import {
  memberLinkWriteQueries,
  writeMemberLinks,
  diffMemberLinks,
} from '../netlify/functions/_links.mjs';

// --- server: handlers, via the neon stub ------------------------------------
// register() must run before the handler modules load, so they are
// imported dynamically here (static imports above are stub-independent).
register('./helpers/neon-stub-hook.mjs', import.meta.url);
const { __setNeonStubState, freshStubState, neon } = await import('./helpers/neon-stub.mjs');
const { default: bandsNeon } = await import('../netlify/functions/bands_neon.mjs');
const { default: migrate } = await import('../netlify/functions/migrate.mjs');
const { handleGraphCard } = await import('../netlify/functions/graph-card.mjs');
// The stub tag dereferences the CURRENT stub state on every call.
const stubSql = neon('postgresql://fake:fake@fake/fake');
const { default: adminMemberApply, applyOneMember } = await import(
  '../netlify/functions/admin_member_apply.mjs'
);

const FUNCTIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'netlify', 'functions');
const readFn = (name) => readFileSync(path.join(FUNCTIONS_DIR, name), 'utf8');

const TEST_ADMIN_TOKEN = 'test-admin-token';
const MEMBER_ID = '11111111-1111-4111-8111-111111111111';
const MEMBER_ID_2 = '22222222-2222-4222-8222-222222222222';

// Env for the stub-driven handler tests (same values as phase3-links).
process.env.NETLIFY_DATABASE_URL = 'postgresql://fake:fake@fake/fake';
process.env.ADMIN_TOKEN = TEST_ADMIN_TOKEN;

// --- client: extract the exact shipping functions from index.html ------------
const html = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'graph', 'index.html'),
  'utf8'
);

function extract(name) {
  const start = html.indexOf('function ' + name + '(');
  assert.ok(start >= 0, `function ${name} not found in index.html`);
  let depth = 0;
  let j = html.indexOf('{', start);
  for (; j < html.length; j++) {
    if (html[j] === '{') depth++;
    else if (html[j] === '}') {
      depth--;
      if (depth === 0) { j++; break; }
    }
  }
  return html.slice(start, j);
}

// Minimal DOM stub, same shape as phase3-links.test.mjs.
function makeStubDocument() {
  function makeEl(tag) {
    const el = {
      tagName: String(tag).toUpperCase(),
      children: [],
      className: '',
      href: '',
      target: '',
      rel: '',
      title: '',
      _attrs: {},
      appendChild(child) { this.children.push(child); return child; },
      setAttribute(k, v) { this._attrs[k] = v; },
      getAttribute(k) { return this._attrs[k]; },
    };
    let text = '';
    Object.defineProperty(el, 'textContent', {
      get() { return text; },
      set(v) { text = String(v); el.children = []; },
    });
    let markup = '';
    Object.defineProperty(el, 'innerHTML', {
      get() { return markup; },
      set(v) { markup = String(v); },
    });
    return el;
  }
  return { createElement: makeEl };
}

// memberLinksForNode closes over nodeName, findRawMemberByName, and the
// memberLinksByMemberId binding on the page; the factory passes test
// doubles for all three so the extracted shipping code runs as-is.
const memberClientFactory = new Function(
  'document', 'nodeName', 'findRawMemberByName', 'memberLinksByMemberId',
  [
    extract('bandPlatformLabel'),
    extract('bandBadgeSvgFor'),
    extract('renderBandNameLink'),
    extract('renderBandBadges'),
    extract('buildMemberLinksMap'),
    extract('memberLinksForNode'),
  ].join('\n') +
  `\n; return {
    bandPlatformLabel, bandBadgeSvgFor, renderBandNameLink, renderBandBadges,
    buildMemberLinksMap, memberLinksForNode,
  };`
);

function memberClientFns({ rawMembers = [], linkMap = new Map() } = {}) {
  const nodeName = (node) => node.name;
  const findRawMemberByName = (name) =>
    rawMembers.find((m) => m.name === name) || null;
  return memberClientFactory(makeStubDocument(), nodeName, findRawMemberByName, linkMap);
}

// ============================================================================
// 1. _links.mjs member units
// ============================================================================

describe('memberLinkWriteQueries', () => {
  // Recording tag: captures the FULL query text (all literal chunks joined,
  // so clauses after an interpolation — e.g. on conflict — are visible),
  // resolves empty rows.
  function recordingSql() {
    const calls = [];
    const tag = (strings, ...values) => {
      calls.push(String(strings.join('<?>')).replace(/\s+/g, ' ').trim().toLowerCase());
      return Promise.resolve([{}]);
    };
    tag.transaction = (queries) => Promise.all(queries);
    tag.calls = calls;
    return tag;
  }

  it('upserts each non-empty platform into member_links', async () => {
    const sql = recordingSql();
    const queries = memberLinkWriteQueries(sql, MEMBER_ID, {
      spotify: 'https://open.spotify.com/artist/x',
      website: 'https://member.example',
    });
    assert.equal(queries.length, 2);
    await sql.transaction(queries);
    assert.ok(sql.calls.some((c) => c.startsWith('insert into member_links')));
    assert.ok(sql.calls.every((c) => c.includes('on conflict (member_id, platform)')));
    assert.ok(!sql.calls.some((c) => c.includes('band_links')), 'must not touch band_links');
  });

  it('deletes null-valued platforms', async () => {
    const sql = recordingSql();
    const queries = memberLinkWriteQueries(sql, MEMBER_ID, { spotify: null, x: '' });
    assert.equal(queries.length, 2);
    await sql.transaction(queries);
    assert.ok(sql.calls.every((c) => c.startsWith('delete from member_links')));
  });

  it('skips unknown platforms defensively', () => {
    const sql = recordingSql();
    const queries = memberLinkWriteQueries(sql, MEMBER_ID, {
      myspace: 'https://myspace.com/x',
      spotify: 'https://open.spotify.com/artist/x',
    });
    assert.equal(queries.length, 1);
  });

  it('writeMemberLinks is a no-op for an empty map', async () => {
    const sql = recordingSql();
    await writeMemberLinks(sql, MEMBER_ID, {});
    assert.equal(sql.calls.length, 0);
    await writeMemberLinks(sql, MEMBER_ID, null);
    assert.equal(sql.calls.length, 0);
  });
});

describe('diffMemberLinks', () => {
  it('returns only the platforms that changed', () => {
    const current = [
      { platform: 'spotify', url: 'https://open.spotify.com/artist/x' },
      { platform: 'x', url: 'https://x.com/old' },
    ];
    assert.deepEqual(
      diffMemberLinks(current, {
        spotify: 'https://open.spotify.com/artist/x', // unchanged
        x: 'https://x.com/new', // changed
        youtube: 'https://youtube.com/@y', // added
      }),
      { x: 'https://x.com/new', youtube: 'https://youtube.com/@y' }
    );
  });

  it('marks removals as null and ignores unknown platforms', () => {
    assert.deepEqual(
      diffMemberLinks(
        [{ platform: 'spotify', url: 'https://open.spotify.com/artist/x' }],
        { spotify: null, myspace: 'https://myspace.com/x' }
      ),
      { spotify: null }
    );
  });
});

// ============================================================================
// 2. Handler tests through the neon stub
// ============================================================================

describe('bands_neon read path', () => {
  it('returns member_links as a fifth array alongside band_links', async () => {
    const state = freshStubState({
      bands: [{ id: 'band-1', name: 'Test Band' }],
      members: [],
      memberships: [],
      linkRows: [
        { band_id: 'band-1', platform: 'spotify', url: 'https://open.spotify.com/artist/abc' },
      ],
      memberLinkRows: [
        { member_id: MEMBER_ID, platform: 'website', url: 'https://member.example' },
        { member_id: MEMBER_ID, platform: 'instagram', url: 'https://instagram.com/member' },
      ],
    });
    __setNeonStubState(state);
    const res = await bandsNeon(new Request('https://example.test/api/bands', { method: 'GET' }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.band_links, state.linkRows);
    assert.deepEqual(body.member_links, state.memberLinkRows);
  });
});

describe('migrate', () => {
  it('creates the member_links table + index + trigger idempotently', async () => {
    const state = freshStubState();
    __setNeonStubState(state);
    const res = await migrate(
      new Request('https://example.test/api/migrate', {
        method: 'POST',
        headers: new Headers({ 'x-admin-token': 'test-admin-token' }),
      })
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.ok(body.steps.includes('table member_links ready'));
    assert.ok(body.steps.includes('index member_links_member_id_idx ready'));
    assert.ok(body.steps.includes('trigger member_links_set_updated_at ready'));
    // Band table still created in the same run.
    assert.ok(body.steps.includes('table band_links ready'));
  });
});

describe('graph-card memberCard', () => {
  const MEMBER = {
    id: MEMBER_ID, name: 'Test Member', city: 'Seattle', state: 'WA', country: 'USA',
    instrument1: 'Guitar', instrument2: null, years_active: '1990–present',
    bio: 'Test bio.', popularity_score: 5,
  };

  it('returns the member links instead of a hardcoded empty array', async () => {
    const state = freshStubState({
      members: [MEMBER],
      currentMemberLinks: [
        { platform: 'website', url: 'https://member.example' },
        { platform: 'spotify', url: 'https://open.spotify.com/artist/x' },
      ],
    });
    __setNeonStubState(state);
    const res = await handleGraphCard(
      new Request(`https://example.test/api/graph-card?type=member&id=${MEMBER_ID}`, { method: 'GET' }),
      { sql: stubSql }
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.type, 'member');
    assert.deepEqual(body.links, state.currentMemberLinks);
  });

  it('returns an empty links array for a member with no links', async () => {
    const state = freshStubState({ members: [MEMBER], currentMemberLinks: [] });
    __setNeonStubState(state);
    const res = await handleGraphCard(
      new Request(`https://example.test/api/graph-card?type=member&id=${MEMBER_ID}`, { method: 'GET' }),
      { sql: stubSql }
    );
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.links, []);
  });
});

// ============================================================================
// 2b. admin_member_apply — handler level + applyOneMember via pglite
// ============================================================================

function req(method, headers = {}, body) {
  const init = { method, headers: new Headers(headers) };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!init.headers.get('content-type') && typeof body !== 'string') {
      init.headers.set('content-type', 'application/json');
    }
  }
  return new Request('https://example.test/api/admin/member-apply', init);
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
    const before = process.env.NETLIFY_DATABASE_URL;
    delete process.env.NETLIFY_DATABASE_URL;
    try {
      await fn();
    } finally {
      if (before !== undefined) process.env.NETLIFY_DATABASE_URL = before;
    }
  };
}

function withFakeDb(fn) {
  return async () => {
    const before = process.env.NETLIFY_DATABASE_URL;
    process.env.NETLIFY_DATABASE_URL = 'postgresql://fake:fake@fake/fake';
    try {
      await fn();
    } finally {
      if (before === undefined) delete process.env.NETLIFY_DATABASE_URL;
      else process.env.NETLIFY_DATABASE_URL = before;
    }
  };
}

const adminHeaders = { 'x-admin-token': TEST_ADMIN_TOKEN };

describe('admin_member_apply handler', () => {
  it('GET is rejected with 405', async () => {
    const r = await adminMemberApply(req('GET'));
    assert.equal(r.status, 405);
  });

  it('POST returns 401 when no admin token is provided', withoutDb(withAdminToken(async () => {
    const r = await adminMemberApply(req('POST', {}, { members: [] }));
    assert.equal(r.status, 401);
  })));

  it('POST returns 401 for a wrong admin token', withoutDb(withAdminToken(async () => {
    const r = await adminMemberApply(req('POST', { 'x-admin-token': 'nope' }, { members: [] }));
    assert.equal(r.status, 401);
  })));

  it('POST returns 503 when authorized but DB URL is missing', withoutDb(withAdminToken(async () => {
    const r = await adminMemberApply(req('POST', adminHeaders, { members: [{ id: MEMBER_ID }] }));
    assert.equal(r.status, 503);
  })));

  it('POST returns 400 when body is not JSON', withFakeDb(withAdminToken(async () => {
    const r = await adminMemberApply(
      req('POST', { ...adminHeaders, 'content-type': 'application/json' }, 'not json {')
    );
    assert.equal(r.status, 400);
  })));

  it('POST returns 400 when members is missing', withFakeDb(withAdminToken(async () => {
    const r = await adminMemberApply(req('POST', adminHeaders, {}));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.field, 'members');
  })));

  it('POST returns 400 when members is not an array', withFakeDb(withAdminToken(async () => {
    const r = await adminMemberApply(req('POST', adminHeaders, { members: 'nope' }));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.field, 'members');
  })));

  it('POST returns 400 when members is empty', withFakeDb(withAdminToken(async () => {
    const r = await adminMemberApply(req('POST', adminHeaders, { members: [] }));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.field, 'members');
  })));

  it('POST returns 400 when members exceeds 100 per request', withFakeDb(withAdminToken(async () => {
    const members = Array.from({ length: 101 }, (_, i) => ({ id: MEMBER_ID, links: {} }));
    const r = await adminMemberApply(req('POST', adminHeaders, { members }));
    assert.equal(r.status, 400);
    const body = await r.json();
    assert.equal(body.field, 'members');
  })));
});

// --- pglite harness for applyOneMember (mirrors admin-band-apply.test.mjs) ---
async function makeSql() {
  const db = new PGlite();
  await db.exec(`
    create table band_members (
      id uuid primary key default gen_random_uuid(),
      name text not null, city text, state text, country text,
      instrument1 text, instrument2 text, years_active text, bio text,
      popularity_score integer not null default 0,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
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
  const sql = async (strings, ...values) => {
    const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), '');
    return (await db.query(text, values)).rows;
  };
  // Transaction shim: exercises the query sequence, not Neon atomicity
  // (see the header comment in admin-band-apply.test.mjs).
  sql.transaction = async (queries) => Promise.all(queries);
  sql.db = db;
  return sql;
}

async function seedMember(sql, id, name) {
  await sql`insert into band_members (id, name) values (${id}, ${name})`;
}

describe('applyOneMember', () => {
  it('upserts links for an existing member id', async () => {
    const sql = await makeSql();
    await seedMember(sql, MEMBER_ID, 'Test Member');
    const result = await applyOneMember(sql, {
      id: MEMBER_ID,
      links: {
        website: 'https://member.example',
        spotify: 'https://open.spotify.com/artist/x',
      },
    });
    assert.equal(result.action, 'updated');
    assert.equal(result.id, MEMBER_ID);
    assert.equal(result.name, 'Test Member');
    const rows = await sql`select platform, url from member_links where member_id = ${MEMBER_ID} order by platform`;
    assert.deepEqual(rows, [
      { platform: 'spotify', url: 'https://open.spotify.com/artist/x' },
      { platform: 'website', url: 'https://member.example' },
    ]);
  });

  it('re-POSTing the same body is a no-op, not a duplicate', async () => {
    const sql = await makeSql();
    await seedMember(sql, MEMBER_ID, 'Test Member');
    const body = { id: MEMBER_ID, links: { x: 'https://x.com/member' } };
    const first = await applyOneMember(sql, body);
    const second = await applyOneMember(sql, body);
    assert.equal(first.action, 'updated');
    assert.equal(second.action, 'updated');
    const rows = await sql`select platform from member_links where member_id = ${MEMBER_ID}`;
    assert.equal(rows.length, 1);
  });

  it('an empty-string link deletes that platform', async () => {
    const sql = await makeSql();
    await seedMember(sql, MEMBER_ID, 'Test Member');
    await applyOneMember(sql, { id: MEMBER_ID, links: { x: 'https://x.com/member' } });
    const result = await applyOneMember(sql, { id: MEMBER_ID, links: { x: '' } });
    assert.equal(result.action, 'updated');
    const rows = await sql`select platform from member_links where member_id = ${MEMBER_ID}`;
    assert.equal(rows.length, 0);
  });

  it('fails missing_member for an unknown id', async () => {
    const sql = await makeSql();
    const result = await applyOneMember(sql, { id: MEMBER_ID, links: { x: 'https://x.com/member' } });
    assert.equal(result.action, 'failed');
    assert.equal(result.error_code, 'missing_member');
  });

  it('fails missing_id when no id is given — a name alone never resolves', async () => {
    const sql = await makeSql();
    await seedMember(sql, MEMBER_ID, 'Test Member');
    const result = await applyOneMember(sql, {
      name: 'Test Member',
      links: { x: 'https://x.com/member' },
    });
    assert.equal(result.action, 'failed');
    assert.equal(result.error_code, 'missing_id');
    const rows = await sql`select platform from member_links`;
    assert.equal(rows.length, 0, 'no name lookup may write anything');
  });

  it('fails invalid_id for a malformed id', async () => {
    const sql = await makeSql();
    const result = await applyOneMember(sql, { id: 'not-a-uuid', links: {} });
    assert.equal(result.action, 'failed');
    assert.equal(result.error_code, 'invalid_id');
  });

  it('fails validation for an unknown platform or wrong-domain URL', async () => {
    const sql = await makeSql();
    await seedMember(sql, MEMBER_ID, 'Test Member');
    const badPlatform = await applyOneMember(sql, {
      id: MEMBER_ID,
      links: { myspace: 'https://myspace.com/x' },
    });
    assert.equal(badPlatform.action, 'failed');
    assert.equal(badPlatform.error_code, 'validation');
    const badDomain = await applyOneMember(sql, {
      id: MEMBER_ID,
      links: { spotify: 'https://youtube.com/@x' },
    });
    assert.equal(badDomain.action, 'failed');
    assert.equal(badDomain.error_code, 'validation');
    const rows = await sql`select platform from member_links`;
    assert.equal(rows.length, 0, 'failed validations write nothing');
  });

  it('a name in the record is ignored — the id decides, never the name', async () => {
    const sql = await makeSql();
    await seedMember(sql, MEMBER_ID, 'Test Member');
    await seedMember(sql, MEMBER_ID_2, 'Other Member');
    const result = await applyOneMember(sql, {
      id: MEMBER_ID,
      name: 'Other Member',
      links: { x: 'https://x.com/member' },
    });
    assert.equal(result.action, 'updated');
    assert.equal(result.name, 'Test Member');
    const rows = await sql`select member_id from member_links`;
    assert.deepEqual(rows, [{ member_id: MEMBER_ID }]);
  });

  it('a failed member never fails the batch (per-record result)', async () => {
    const sql = await makeSql();
    await seedMember(sql, MEMBER_ID, 'Test Member');
    const results = [];
    for (const record of [
      { id: MEMBER_ID, links: { x: 'https://x.com/member' } },
      { id: MEMBER_ID_2, links: { x: 'https://x.com/other' } },
    ]) {
      results.push(await applyOneMember(sql, record));
    }
    assert.equal(results[0].action, 'updated');
    assert.equal(results[1].action, 'failed');
    assert.equal(results[1].error_code, 'missing_member');
  });
});

// ============================================================================
// 3. Client tests (extracted from graph/index.html)
// ============================================================================

describe('buildMemberLinksMap', () => {
  it('folds link rows into member_id -> { platform: url }', () => {
    const { buildMemberLinksMap } = memberClientFns();
    const map = buildMemberLinksMap([
      { member_id: 'm1', platform: 'spotify', url: 'https://open.spotify.com/artist/x' },
      { member_id: 'm1', platform: 'website', url: 'https://x.example' },
      { member_id: 'm2', platform: 'youtube', url: 'https://youtube.com/@y' },
    ]);
    assert.deepEqual(map.get('m1'), {
      spotify: 'https://open.spotify.com/artist/x',
      website: 'https://x.example',
    });
    assert.deepEqual(map.get('m2'), { youtube: 'https://youtube.com/@y' });
    assert.equal(map.get('m3'), undefined);
  });

  it('skips malformed rows and handles empty input', () => {
    const { buildMemberLinksMap } = memberClientFns();
    const map = buildMemberLinksMap([null, {}, { member_id: 'm1' }, { platform: 'x' }]);
    assert.equal(map.size, 0);
    assert.equal(buildMemberLinksMap(null).size, 0);
    assert.equal(buildMemberLinksMap([]).size, 0);
  });
});

describe('memberLinksForNode', () => {
  const LINKS = {
    spotify: 'https://open.spotify.com/artist/x',
    website: 'https://member.example',
  };

  it('returns the member map entry for a person node via uuid', () => {
    const linkMap = new Map([[MEMBER_ID, LINKS]]);
    const { memberLinksForNode } = memberClientFns({ linkMap });
    assert.deepEqual(
      memberLinksForNode({ type: 'person', uuid: MEMBER_ID, name: 'Test Member' }),
      LINKS
    );
  });

  it('falls back to the members payload by name when no uuid is present', () => {
    const linkMap = new Map([[MEMBER_ID, LINKS]]);
    const { memberLinksForNode } = memberClientFns({
      rawMembers: [{ id: MEMBER_ID, name: 'Test Member' }],
      linkMap,
    });
    assert.deepEqual(
      memberLinksForNode({ type: 'person', name: 'Test Member' }),
      LINKS
    );
  });

  it('returns {} for band nodes, unknown members, and members with no links', () => {
    const linkMap = new Map([[MEMBER_ID, LINKS]]);
    const { memberLinksForNode } = memberClientFns({
      rawMembers: [{ id: MEMBER_ID, name: 'Test Member' }],
      linkMap,
    });
    assert.deepEqual(memberLinksForNode({ type: 'band', name: 'Test Band' }), {});
    assert.deepEqual(memberLinksForNode({ type: 'person', name: 'Nobody Here' }), {});
    assert.deepEqual(
      memberLinksForNode({ type: 'person', uuid: MEMBER_ID_2, name: 'Other Member' }),
      {}
    );
    assert.deepEqual(memberLinksForNode(null), {});
  });

  it('feeds the same badge renderers as the band card', () => {
    const linkMap = new Map([[MEMBER_ID, LINKS]]);
    const fns = memberClientFns({ linkMap });
    const doc = makeStubDocument();
    const el = doc.createElement('div');
    fns.renderBandBadges(
      el,
      fns.memberLinksForNode({ type: 'person', uuid: MEMBER_ID, name: 'Test Member' }),
      ['spotify', 'apple_music', 'youtube', 'bandcamp', 'instagram', 'tiktok', 'facebook', 'x']
    );
    assert.equal(el.children.length, 1);
    assert.equal(el.children[0].getAttribute('aria-label'), 'Spotify');
    const nameEl = doc.createElement('div');
    fns.renderBandNameLink(nameEl, 'Test Member', LINKS.website);
    assert.equal(nameEl.children.length, 1);
    assert.equal(nameEl.children[0].href, 'https://member.example');
  });
});

describe('member card wiring (structural guards)', () => {
  it('loadGraphData folds member_links and resets the map on CSV fallback', () => {
    assert.ok(
      html.includes('memberLinksByMemberId = buildMemberLinksMap(data.member_links)'),
      'loadGraphData must fold data.member_links'
    );
    assert.ok(
      html.includes('memberLinksByMemberId = new Map();'),
      'CSV fallback must reset the member map'
    );
  });

  it('populateNodeCard reads member links for person nodes', () => {
    assert.ok(
      html.includes("node.type === 'band' ? bandLinksForNode(node) : memberLinksForNode(node)"),
      'populateNodeCard must pick the link map by node type'
    );
  });

  it('governor card fold seeds the member map from graph-card payloads', () => {
    assert.ok(
      html.includes("if (type === 'member' && Array.isArray(payload.links))"),
      'governor fold must mirror the band fold for members'
    );
    assert.ok(
      html.includes('memberLinksByMemberId.set(entity.id, badgeMap)'),
      'governor fold must seed memberLinksByMemberId'
    );
  });
});

describe('admin_member_apply source assertions', () => {
  it('never calls the notify helpers (R8: bulk applies do not email followers)', () => {
    const src = readFn('admin_member_apply.mjs');
    assert.doesNotMatch(src, /notifyBandTouched\s*\(/);
    assert.doesNotMatch(src, /notifyMemberTouched\s*\(/);
    assert.doesNotMatch(src, /import\s*\{[^}]*notify[^}]*\}\s*from\s*['"]\.\/_notify\.mjs['"]/);
  });

  it('never resolves a member by name', () => {
    const src = readFn('admin_member_apply.mjs');
    assert.ok(!src.includes('where name ='), 'no name lookup may exist in this endpoint');
    assert.ok(!src.includes('lower(name)'), 'no lower(name) first-match may exist in this endpoint');
  });

  it('declares the /api/admin/member-apply POST route', () => {
    const src = readFn('admin_member_apply.mjs');
    assert.ok(src.includes("path: '/api/admin/member-apply'"));
    assert.ok(src.includes("method: 'POST'"));
  });
});
