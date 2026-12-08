// Shared "create a band in Neon" write path, used by bands_create.mjs
// (the new POST /api/bands endpoint), bands.mjs's legacy POST branch
// (the migration bridge — see the big comment block in bands.mjs), and
// admin_band_apply.mjs (the admin bulk-apply endpoint, Option B).
//
// Why factor this out instead of duplicating: bands.mjs's legacy POST needs
// to perform EXACTLY the same DB write bands_create.mjs does (insert band +
// upsert members + insert memberships + log one contribution + bump the
// counter), just fed from a different input shape (the old submission draft
// vs. the new { name, members: [...] } body). Duplicating the transaction
// logic in two files would be a correctness hazard: the two copies WILL
// drift, and a future schema change would need to be applied twice. Instead,
// both callers normalize their own input into the same internal shape and
// call `createBandInNeon()`.
//
// This module does NOT do request/response handling (no Response objects,
// no method checks) — it's pure DB logic so it can be called from either
// endpoint's request lifecycle. Callers are responsible for auth, body
// validation shape, and translating errors into HTTP responses.

// Input shape expected by createBandInNeon():
// {
//   name, city, state, country, genre, years_active, label, albums, bio,
//   members: [ { id?, name?, instrument1, instrument2, tenure, weight, relation } ],
//   userId,       // signed-in actor id, or null for admin bulk apply (no
//                 // contribution row, no counter bump, added_by stays null)
// }
//
// Returns one of:
//   { conflict: true, existingBandId, existingName, existingCity, existingCountry }
//   { missingMemberIds: [...] }
//   { ok: true, band, memberIds, membershipsCreated }

// ---------------------------------------------------------------------------
// Band identity: name + city (+country).
//
// Two records with the same band name are the SAME band only when their
// locations also match. Same name + different city (Skid Row in Toms River,
// NJ vs. Skid Row in Aberdeen, WA) are different bands and must both be
// creatable. This is the shared rule — index.html mirrors it for the
// add-band dialog's client-side duplicate check (see the "Mirrors
// _bands_write.mjs" comment there), so keep the two in sync.
// ---------------------------------------------------------------------------

// Lowercase, drop apostrophes, fold every other non-alphanumeric run to a
// single space: "Tom's River, NJ" and "Toms River NJ" become "toms river nj".
export function normalizeIdentityKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

// City is a soft attribute: users type "Seattle" where the data says
// "Seattle, WA". Two cities match when the smaller token set is fully
// contained in the larger one. A blank city on either side is conservative
// (treated as a match) so missing data can never silently fork a band.
export function citiesMatch(a, b) {
  const ka = normalizeIdentityKey(a);
  const kb = normalizeIdentityKey(b);
  if (!ka || !kb) return true;
  const ta = ka.split(' ');
  const tb = kb.split(' ');
  const [small, big] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  const bigSet = new Set(big);
  return small.every((token) => bigSet.has(token));
}

// Compact identity key for the SQL pre-filter: lowercase with EVERY
// non-alphanumeric stripped ("Sweet  Water" and "Sweet-Water" both become
// "sweetwater"). The pre-filter must be at least as permissive as
// normalizeIdentityKey, otherwise a spacing/punctuation variant slips past
// the candidate query and the pairwise sameBandIdentity check below never
// sees it (that's how the Sep-2026 Sweet Water duplicate got in).
export function compactIdentityKey(value) {
  return String(value || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

// Full identity comparison for { name, city, country } shapes.
export function sameBandIdentity(a, b) {
  if (!a || !b) return false;
  if (normalizeIdentityKey(a.name) !== normalizeIdentityKey(b.name)) return false;
  const ca = normalizeIdentityKey(a.country);
  const cb = normalizeIdentityKey(b.country);
  if (ca && cb && ca !== cb) return false;
  return citiesMatch(a.city, b.city);
}

export async function createBandInNeon(sql, input) {
  const { name, city, state, country, genre, years_active, label, albums, bio, members, userId } = input;
  // Phase 3: optional { platform: url } map, already validated by the
  // caller (bands_create.mjs). Written in transaction 2 so the band and
  // its links commit atomically. Absent for seed_bands.mjs callers.
  const links = input.links || {};

  // Conflict check: same normalized name AND same location. A name match in
  // a different city is a different band — allowed through. The pre-filter
  // compares compact keys (see compactIdentityKey) so punctuation/spacing
  // variants can't dodge the candidate query; the pairwise
  // sameBandIdentity check below then applies the full name+city+country
  // rule to whatever the pre-filter returns.
  const candidates = await sql`
    select id, name, city, country from bands
    where regexp_replace(lower(name), '[^a-z0-9]', '', 'g') = ${compactIdentityKey(name)}
  `;
  const clash = candidates.find((row) =>
    sameBandIdentity({ name, city, country }, { name: row.name, city: row.city, country: row.country })
  );
  if (clash) {
    return {
      conflict: true,
      existingBandId: clash.id,
      existingName: clash.name,
      existingCity: clash.city,
      existingCountry: clash.country,
    };
  }

  // Validate any member `id` references up front so we can fail cleanly
  // before building a transaction array.
  const idRefs = members.filter(m => m.id).map(m => m.id);
  if (idRefs.length) {
    const found = await sql`select id from band_members where id = any(${idRefs}::uuid[])`;
    const foundSet = new Set(found.map(r => r.id));
    const missing = idRefs.filter(id => !foundSet.has(id));
    if (missing.length) {
      return { missingMemberIds: missing };
    }
  }

  // --- Transaction 1: insert the band + upsert any new-by-name members ---
  const bandInsertPromise = sql`
    insert into bands (name, city, state, country, genre, years_active, label, albums, bio, csv_origin, added_by, edited_by)
    values (${name}, ${city || null}, ${state || null}, ${country || null}, ${genre || null},
            ${years_active || null}, ${label || null}, ${albums || null}, ${bio || null}, false, ${userId}, ${userId})
    returning id, name, city, state, country, genre, years_active, label, albums, bio, csv_origin, added_by, edited_by, created_at, updated_at
  `;

  const newByNameEntries = members.filter(m => !m.id && m.name);
  // Member identity is UUID-based (2026-10-12): no unique index on lower(name),
  // so resolve by explicit id first, then by name lookup, then insert.
  // If m.id is set (UI disambiguation), use it directly.
  const memberIdByKey = new Map();
  if (newByNameEntries.length) {
    const names = [...new Set(newByNameEntries.map(m => m.name.toLowerCase()))];
    const existing = await sql`
      select id, lower(name) as key from band_members where lower(name) = any(${names})
    `;
    // If multiple people share a name, prefer the one already linked to this
    // band's scene, else the first match (preserves old auto-thread behavior).
    for (const row of existing) {
      if (!memberIdByKey.has(row.key)) memberIdByKey.set(row.key, row.id);
    }
    const toInsert = newByNameEntries.filter(m => !memberIdByKey.has(m.name.toLowerCase()));
    for (const m of toInsert) {
      const rows = await sql`
        insert into band_members (name, instrument1, instrument2)
        values (${m.name}, ${m.instrument1 || null}, ${m.instrument2 || null})
        returning id, lower(name) as key
      `;
      if (rows[0] && !memberIdByKey.has(rows[0].key)) memberIdByKey.set(rows[0].key, rows[0].id);
    }
    // Fill in instruments on the matched existing records if empty (old upsert behavior).
    for (const m of newByNameEntries) {
      const id = memberIdByKey.get(m.name.toLowerCase());
      if (id && (m.instrument1 || m.instrument2)) {
        await sql`
          update band_members set
            instrument1 = coalesce(nullif(instrument1, ''), ${m.instrument1 || null}),
            instrument2 = coalesce(nullif(instrument2, ''), ${m.instrument2 || null})
          where id = ${id}
        `;
      }
    }
  }

  const [bandRows] = await sql.transaction([bandInsertPromise]);
  const band = bandRows[0];

  const resolvedMemberIds = [];
  for (const m of members) {
    if (m.id) {
      resolvedMemberIds.push(m.id);
    } else if (m.name) {
      resolvedMemberIds.push(memberIdByKey.get(m.name.toLowerCase()) || null);
    } else {
      resolvedMemberIds.push(null);
    }
  }

  // --- Transaction 2: memberships + contribution + counter increment -----
  const membershipPromises = [];
  const memberNamesForLog = [];
  for (let i = 0; i < members.length; i++) {
    const memberId = resolvedMemberIds[i];
    if (!memberId) continue;
    const m = members[i];
    membershipPromises.push(sql`
      insert into memberships (band_id, member_id, tenure, weight, relation)
      values (${band.id}, ${memberId}, ${m.tenure || null}, ${m.weight}, ${m.relation})
      on conflict (band_id, member_id) do nothing
      returning id, band_id, member_id, tenure, weight, relation
    `);
    memberNamesForLog.push(m.name || memberId);
  }

  const metadata = { member_count: memberNamesForLog.length, member_names: memberNamesForLog };

  // Phase 3: link upserts join the same atomic transaction. Non-empty
  // values upsert; a null value would delete — no rows exist yet on
  // create, so nulls are filtered here (defensive; the caller omits them).
  const linkPromises = Object.entries(links)
    .filter(([, url]) => url)
    .map(([platform, url]) => sql`
      insert into band_links (band_id, platform, url)
      values (${band.id}, ${platform}, ${url})
      on conflict (band_id, platform)
      do update set url = excluded.url, updated_at = now()
    `);

  // Audit queries (contribution log + per-user counter) exist only when
  // there is an actor to attribute the create to. The admin bulk-apply
  // path (admin_band_apply.mjs, Option B) passes userId null: there is no
  // contributor to thank, and contributions.user_id is NOT NULL, so
  // building these queries with a null user would fail the transaction.
  // Bands applied without an actor land with added_by null — the same
  // shape as seed_bands.mjs imports — so later link edits need the admin
  // token, which the bulk path holds. Signed-in callers (bands_create.mjs,
  // bands.mjs) always pass a userId and are unaffected.
  const tx2Queries = [...membershipPromises, ...linkPromises];
  if (userId) {
    tx2Queries.push(sql`
      insert into contributions (user_id, action, band_id, band_name, metadata)
      values (${userId}, 'add_band', ${band.id}, ${band.name}, ${JSON.stringify(metadata)}::jsonb)
      returning id
    `);
    tx2Queries.push(sql`
      update users set bands_added = bands_added + 1, updated_at = now()
      where id = ${userId}
      returning bands_added
    `);
  }

  const txResults = tx2Queries.length ? await sql.transaction(tx2Queries) : [];

  const membershipResultSets = membershipPromises.length ? txResults.slice(0, membershipPromises.length) : [];
  const membershipsCreated = membershipResultSets.filter(rows => rows && rows.length).length;

  return {
    ok: true,
    band,
    memberIds: resolvedMemberIds.filter(Boolean),
    membershipsCreated,
  };
}
