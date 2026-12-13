// PATCH /api/bands/:id/members — edit a band's membership roster (PR 3b
// write path): add members (existing-by-id or new-by-name), remove
// memberships, update tenure/weight/relation, rename a member (a
// member-level op that fans out across all of that person's bands), and
// overwrite a member's instruments.
//
// Route param extraction: same approach as bands_edit.mjs — prefer
// context.params.id, fall back to parsing the URL path.
//
// Auth: any signed-in user may ADD to any band's roster and edit tenure /
// weight / instruments. REMOVALS are gated (2026-12-12, Aaron): only the
// band's creator (bands.added_by) or an admin-token holder may delete a
// membership — the same rule as band links. Legacy bands with no creator
// are admin-only for removals. A request carrying an unauthorized removal
// is rejected whole (403) before anything is written, so a mixed
// add+remove edit never lands half-applied. Deleted rows are preserved
// in full in the contribution metadata, so any removal can be undone.
// Attribution is via `bands.edited_by` plus one contributions log entry per
// request (not per operation) capturing everything that changed.
//
// Every array in the request body is optional; the client only sends what
// actually changed. All operations for one request are applied in a single
// pass and logged as ONE contribution row so the audit trail reads as one
// coherent edit event rather than a flood of micro-events.
//
// Ordering rationale: we validate everything we can up front (band exists,
// membership ids belong to this band, referenced member ids exist, no name
// collisions) BEFORE writing anything, then perform all mutations across a
// minimal number of transactions. Because different operations need ids
// produced by earlier operations (e.g. an `add`-by-name member's freshly
// upserted id is needed for the membership insert), we follow the same
// two-transaction shape used in bands_create.mjs / seed_bands.mjs:
//   1. upsert-by-name members (for `add` entries with no id) + rename +
//      instrument overwrites — all row-level mutations that don't depend on
//      each other.
//   2. membership inserts (using ids resolved in step 1 or provided
//      directly), membership removals, membership updates, the
//      bands.edited_by touch, the contribution log entry, and the counter
//      increment.
//
// PR 4a note (passive cache invalidation): like bands_edit.mjs, this file
// makes no direct write to the `verifications` table. The bands.edited_by
// touch in step 2 goes through the same UPDATE-triggers-bands_set_updated_at
// path, so any roster edit here also bumps bands.updated_at and therefore
// silently invalidates that band's cached cross-check result (verify_band.mjs
// compares bands.updated_at against verifications.verified_at). No explicit
// invalidation code needed here.

import {
  getSql,
  isDbConfigured,
  ok,
  badRequest,
  unauthorized,
  forbidden,
  notFound,
  dbUnavailable,
  serverError,
  methodNotAllowed,
  extractBearerToken,
  findUserByToken,
} from './_db.mjs';
import { consume, tooManyRequests, LIMITS as RATE_LIMITS } from './_rate_limit.mjs';
import { requestHasAdminToken } from './_links.mjs';
import { notifyBandTouched, notifyMemberTouched, EVENT_BAND_MEMBER_JOINED, EVENT_MEMBER_BAND_CHANGED, describeMemberChanges } from './_notify.mjs';

const LIMITS = {
  memberName: 120,
  instrument: 120,
  tenure: 200,
};

function asTrimmedString(value) {
  return typeof value === 'string' ? value.trim() : '';
}

// Membership weight: 1 founder/core, 2 member, 3 touring. The client only
// ever sends 1/2/3 (its picker), but the endpoint clamps anything else
// into range rather than trusting it — and defaults to 2, the historical
// add weight, when the field is absent or unusable.
function clampWeight(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 2;
  return Math.min(3, Math.max(1, Math.trunc(n)));
}

// Removal gate, exported for tests. Mirrors canManageBandLinks: the
// band's creator, or an admin-token holder. bandAddedBy may be null for
// legacy rows — then only the admin token opens the gate.
export function canRemoveMemberships({ bandAddedBy, userId, req }) {
  if (requestHasAdminToken(req)) return true;
  if (userId && bandAddedBy && userId === bandAddedBy) return true;
  return false;
}

function extractBandId(req, context) {
  const fromContext = context && context.params && typeof context.params.id === 'string' ? context.params.id.trim() : '';
  if (fromContext) return fromContext;
  try {
    const pathname = new URL(req.url).pathname;
    const match = /\/api\/bands\/([^/]+)\/members\/?$/.exec(pathname);
    return match ? decodeURIComponent(match[1]) : '';
  } catch {
    return '';
  }
}

export default async (req, context) => {
  if (req.method !== 'PATCH') return methodNotAllowed();

  const token = extractBearerToken(req);
  if (!token) return unauthorized('missing bearer token');

  const bandId = extractBandId(req, context);
  if (!bandId) return badRequest('band id is required in the URL path', { field: 'id' });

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

  const add = Array.isArray(body.add) ? body.add : [];
  const remove = Array.isArray(body.remove) ? body.remove : [];
  const update = Array.isArray(body.update) ? body.update : [];
  const renameMember = Array.isArray(body.rename_member) ? body.rename_member : [];
  const memberInstruments = Array.isArray(body.member_instruments) ? body.member_instruments : [];

  if (!add.length && !remove.length && !update.length && !renameMember.length && !memberInstruments.length) {
    return badRequest('request body must include at least one of add/remove/update/rename_member/member_instruments');
  }

  const sql = getSql();

  try {
    const user = await findUserByToken(sql, token);
    if (!user) return unauthorized('invalid or revoked token');

    // Keyed on the user id, not the token: rotating a credential must not hand its
    // holder a fresh budget, and the counter table should never hold a live secret.
    // Placed after the token check so an invalid caller cannot spend a real user's
    // allowance by guessing at their id.
    const rl = await consume({ sql, bucket: `band-edit:user:${user.id}`, ...RATE_LIMITS.bandEdit });
    if (!rl.allowed) {
      return tooManyRequests(
        'That is a lot of edits in one hour. Try again shortly.',
        rl.retryAfterSeconds
      );
    }

    const bandRows = await sql`select id, name, added_by from bands where id = ${bandId} limit 1`;
    if (!bandRows.length) return notFound('no band with that id');
    const band = bandRows[0];

    // --- Removal gate (2026-12-12): before any validation or writes -----
    const removeIds = remove.filter(id => typeof id === 'string' && id.trim()).map(id => id.trim());
    if (removeIds.length && !canRemoveMemberships({ bandAddedBy: band.added_by, userId: user.id, req })) {
      return forbidden('only the band creator or an admin can remove members — additions stay open, so resend without the removal or flag it for review');
    }

    // --- Validate `add` entries -------------------------------------------
    const addById = [];
    const addByName = [];
    for (const entry of add) {
      if (!entry || typeof entry !== 'object') continue;
      const id = asTrimmedString(entry.id);
      const name = asTrimmedString(entry.name);
      // Weight is the edit dialog's founder/member/touring picker (1/2/3).
      const weight = clampWeight(entry.weight);
      // Tenure + instruments ride on the add entry too (Aaron, 2026-11-08):
      // a new row's date and instrument fields used to be silently dropped.
      const tenure = asTrimmedString(entry.tenure).slice(0, LIMITS.tenure);
      const instrument1 = asTrimmedString(entry.instrument1).slice(0, LIMITS.instrument);
      const instrument2 = asTrimmedString(entry.instrument2).slice(0, LIMITS.instrument);
      if (id) {
        addById.push({ id, weight, tenure, instrument1, instrument2 });
      } else if (name) {
        if (name.length > LIMITS.memberName) {
          return badRequest('member name is too long', { field: 'add' });
        }
        addByName.push({ name, weight, tenure, instrument1, instrument2 });
      }
      // silently skip fully-empty rows, matching bands_create's rule
    }
    if (addById.length) {
      const ids = addById.map(e => e.id);
      const found = await sql`select id from band_members where id = any(${ids}::uuid[])`;
      const foundSet = new Set(found.map(r => r.id));
      const missing = ids.filter(id => !foundSet.has(id));
      if (missing.length) {
        return badRequest('one or more referenced member ids do not exist', {
          field: 'add',
          missing_ids: missing,
        });
      }
    }

    // --- Validate `remove` ids belong to THIS band ------------------------
    // Full rows (plus the person's name) are captured here so the
    // contribution log preserves exactly what was deleted.
    const removedAuditRows = [];
    if (removeIds.length) {
      const rows = await sql`
        select m.id, m.band_id, m.member_id, m.tenure, m.weight, m.relation, bm.name as member_name
        from memberships m left join band_members bm on bm.id = m.member_id
        where m.id = any(${removeIds}::bigint[])`;
      const byId = new Map(rows.map(r => [String(r.id), r]));
      for (const id of removeIds) {
        const row = byId.get(id);
        if (!row) return badRequest(`membership ${id} does not exist`, { field: 'remove' });
        if (String(row.band_id) !== String(bandId)) {
          return badRequest(`membership ${id} does not belong to this band`, { field: 'remove' });
        }
        removedAuditRows.push(row);
      }
    }

    // --- Validate `update` entries belong to THIS band --------------------
    const updateEntries = [];
    for (const entry of update) {
      if (!entry || typeof entry !== 'object') continue;
      const membershipId = asTrimmedString(entry.membership_id);
      if (!membershipId) return badRequest('update entries require a membership_id', { field: 'update' });
      updateEntries.push({
        membershipId,
        tenure: 'tenure' in entry ? asTrimmedString(entry.tenure).slice(0, LIMITS.tenure) : undefined,
        weight: 'weight' in entry ? (Number.isFinite(Number(entry.weight)) ? Math.trunc(Number(entry.weight)) : undefined) : undefined,
        relation: 'relation' in entry ? (asTrimmedString(entry.relation) || 'member_of') : undefined,
      });
    }
    if (updateEntries.length) {
      const ids = updateEntries.map(e => e.membershipId);
      const rows = await sql`select id, band_id from memberships where id = any(${ids}::bigint[])`;
      const byId = new Map(rows.map(r => [String(r.id), r]));
      for (const e of updateEntries) {
        const row = byId.get(e.membershipId);
        if (!row) return badRequest(`membership ${e.membershipId} does not exist`, { field: 'update' });
        if (String(row.band_id) !== String(bandId)) {
          return badRequest(`membership ${e.membershipId} does not belong to this band`, { field: 'update' });
        }
      }
    }

    // --- Validate `rename_member` entries + collisions ---------------------
    const renameEntries = [];
    for (const entry of renameMember) {
      if (!entry || typeof entry !== 'object') continue;
      const memberId = asTrimmedString(entry.member_id);
      const newName = asTrimmedString(entry.new_name);
      if (!memberId || !newName) {
        return badRequest('rename_member entries require member_id and new_name', { field: 'rename_member' });
      }
      if (newName.length > LIMITS.memberName) {
        return badRequest('new_name is too long', { field: 'rename_member' });
      }
      renameEntries.push({ memberId, newName });
    }
    const renameLog = [];
    if (renameEntries.length) {
      const ids = renameEntries.map(e => e.memberId);
      const existingMembers = await sql`select id, name from band_members where id = any(${ids}::uuid[])`;
      const existingById = new Map(existingMembers.map(r => [r.id, r]));
      for (const e of renameEntries) {
        const existingMember = existingById.get(e.memberId);
        if (!existingMember) return badRequest(`member ${e.memberId} does not exist`, { field: 'rename_member' });
        const collision = await sql`
          select id from band_members where lower(name) = ${e.newName.toLowerCase()} and id <> ${e.memberId} limit 1
        `;
        if (collision.length) {
          return badRequest(`another member already has the name "${e.newName}"`, {
            status: 409,
            error_code: 'name_collision',
            field: 'rename_member',
            existing_member_id: collision[0].id,
          });
        }
        renameLog.push({ member_id: e.memberId, old_name: existingMember.name, new_name: e.newName });
      }
    }

    // --- Validate `member_instruments` entries ------------------------------
    const instrumentEntries = [];
    for (const entry of memberInstruments) {
      if (!entry || typeof entry !== 'object') continue;
      const memberId = asTrimmedString(entry.member_id);
      if (!memberId) return badRequest('member_instruments entries require member_id', { field: 'member_instruments' });
      instrumentEntries.push({
        memberId,
        instrument1: 'instrument1' in entry ? asTrimmedString(entry.instrument1).slice(0, LIMITS.instrument) : undefined,
        instrument2: 'instrument2' in entry ? asTrimmedString(entry.instrument2).slice(0, LIMITS.instrument) : undefined,
      });
    }
    if (instrumentEntries.length) {
      const ids = instrumentEntries.map(e => e.memberId);
      const found = await sql`select id from band_members where id = any(${ids}::uuid[])`;
      const foundSet = new Set(found.map(r => r.id));
      const missing = ids.filter(id => !foundSet.has(id));
      if (missing.length) {
        return badRequest('one or more member_instruments member ids do not exist', {
          field: 'member_instruments',
          missing_ids: missing,
        });
      }
    }

    // --- Transaction 1: resolve-by-name adds, renames, instrument overwrites
    // Member identity is UUID-based (2026-10-12): no unique index on lower(name).
    // Resolve each name to an existing member id first, inserting only when absent.
    const byNameIdByKey = new Map();
    if (addByName.length) {
      const addNames = [...new Set(addByName.map(e => e.name.toLowerCase()))];
      const existingMembers = await sql`
        select id, lower(name) as key from band_members where lower(name) = any(${addNames})
      `;
      for (const row of existingMembers) {
        if (!byNameIdByKey.has(row.key)) byNameIdByKey.set(row.key, row.id);
      }
      for (const e of addByName) {
        const key = e.name.toLowerCase();
        if (!byNameIdByKey.has(key)) {
          const rows = await sql`
            insert into band_members (name) values (${e.name})
            returning id, lower(name) as key
          `;
          if (rows[0]) byNameIdByKey.set(rows[0].key, rows[0].id);
        }
      }
    }
    const byNameResults = addByName.map(e => [{ id: byNameIdByKey.get(e.name.toLowerCase()) || null }]);

    // Resolve every `add` entry (by-id + by-name) to a concrete member id.
    // Moved ahead of Transaction 1 (it only depends on the upserts above):
    // the add-instrument overwrites below need the resolved ids, and the
    // already-linked check must run before them so a duplicate add never
    // overwrites a person's instruments on a link that was never made.
    const resolvedAdds = [
      ...addById.map(e => ({ memberId: e.id, name: null, weight: e.weight, tenure: e.tenure, instrument1: e.instrument1, instrument2: e.instrument2 })),
      ...addByName.map((e, i) => ({ memberId: byNameResults[i]?.[0]?.id || null, name: e.name, weight: e.weight, tenure: e.tenure, instrument1: e.instrument1, instrument2: e.instrument2 })),
    ];

    // --- Detect already-linked memberships for `add` (skip duplicates) ----
    const addMemberIds = resolvedAdds.map(a => a.memberId).filter(Boolean);
    let alreadyLinkedSet = new Set();
    if (addMemberIds.length) {
      const existingMemberships = await sql`
        select member_id from memberships where band_id = ${bandId} and member_id = any(${addMemberIds}::uuid[])
      `;
      alreadyLinkedSet = new Set(existingMemberships.map(r => r.member_id));
    }

    const renamePromises = renameEntries.map(e => sql`
      update band_members set name = ${e.newName} where id = ${e.memberId} returning id
    `);
    const instrumentPromises = instrumentEntries.map(e => {
      if (e.instrument1 !== undefined && e.instrument2 !== undefined) {
        return sql`update band_members set instrument1 = ${e.instrument1 || null}, instrument2 = ${e.instrument2 || null} where id = ${e.memberId} returning id, instrument1, instrument2`;
      }
      if (e.instrument1 !== undefined) {
        return sql`update band_members set instrument1 = ${e.instrument1 || null} where id = ${e.memberId} returning id, instrument1, instrument2`;
      }
      return sql`update band_members set instrument2 = ${e.instrument2 || null} where id = ${e.memberId} returning id, instrument1, instrument2`;
    });

    // Instruments typed on a new row (Aaron, 2026-11-08): a blank row's
    // instrument fields used to be silently dropped. Non-empty values now
    // overwrite that member's instruments in Transaction 1 — the same
    // person-level semantics as editing an existing row's instruments.
    // Already-linked members are excluded, and blank values are a no-op.
    const addInstrumentEntries = resolvedAdds
      .filter(a => a.memberId && !alreadyLinkedSet.has(a.memberId) && (a.instrument1 || a.instrument2))
      .map(a => ({ memberId: a.memberId, instrument1: a.instrument1 || undefined, instrument2: a.instrument2 || undefined }));
    const addInstrumentPromises = addInstrumentEntries.map(e => {
      if (e.instrument1 !== undefined && e.instrument2 !== undefined) {
        return sql`update band_members set instrument1 = ${e.instrument1}, instrument2 = ${e.instrument2} where id = ${e.memberId} returning id, instrument1, instrument2`;
      }
      if (e.instrument1 !== undefined) {
        return sql`update band_members set instrument1 = ${e.instrument1} where id = ${e.memberId} returning id, instrument1, instrument2`;
      }
      return sql`update band_members set instrument2 = ${e.instrument2} where id = ${e.memberId} returning id, instrument1, instrument2`;
    });

    const step1Queries = [...renamePromises, ...instrumentPromises, ...addInstrumentPromises];
    const step1Results = step1Queries.length ? await sql.transaction(step1Queries) : [];

    const renameResults = step1Results.slice(0, renamePromises.length);
    // Includes the add-instrument overwrites appended to step1Queries
    // above, so the response's instrument_changes covers them too.
    const instrumentResults = step1Results.slice(renamePromises.length);

    // --- Transaction 2: memberships (add/remove/update) + band touch +
    //     contribution log + counter increment -----------------------------
    const membershipInsertPromises = [];
    const alreadyLinked = [];
    const addedForLog = [];
    for (const a of resolvedAdds) {
      if (!a.memberId) continue;
      if (alreadyLinkedSet.has(a.memberId)) {
        alreadyLinked.push(a.memberId);
        continue;
      }
      membershipInsertPromises.push(sql`
        insert into memberships (band_id, member_id, weight, relation, tenure)
        values (${bandId}, ${a.memberId}, ${a.weight ?? 2}, 'member_of', ${a.tenure || null})
        on conflict (band_id, member_id) do nothing
        returning id, band_id, member_id, tenure, weight, relation
      `);
      addedForLog.push(a.name || a.memberId);
    }

    const removePromises = removeIds.map(id => sql`delete from memberships where id = ${id}::bigint returning id`);

    const updatePromises = updateEntries.map(e => {
      const sets = [];
      if (e.tenure !== undefined) sets.push(sql`tenure = ${e.tenure || null}`);
      if (e.weight !== undefined) sets.push(sql`weight = ${e.weight}`);
      if (e.relation !== undefined) sets.push(sql`relation = ${e.relation}`);
      if (!sets.length) return sql`select id, band_id, member_id, tenure, weight, relation from memberships where id = ${e.membershipId}::bigint`;
      const setClause = sets.reduce((acc, frag, i) => (i === 0 ? frag : sql`${acc}, ${frag}`));
      return sql`update memberships set ${setClause} where id = ${e.membershipId}::bigint returning id, band_id, member_id, tenure, weight, relation`;
    });

    const metadata = {
      added: addedForLog,
      already_linked: alreadyLinked,
      removed: removedAuditRows,
      removed_ids: removeIds,
      updated: updateEntries.map(e => e.membershipId),
      renamed: renameLog,
      instrument_changes: [...instrumentEntries, ...addInstrumentEntries],
    };

    const bandTouchPromise = sql`update bands set edited_by = ${user.id} where id = ${bandId}`;
    const contributionPromise = sql`
      insert into contributions (user_id, action, band_id, band_name, metadata)
      values (${user.id}, 'edit_band_members', ${bandId}, ${band.name}, ${JSON.stringify(metadata)}::jsonb)
    `;
    const counterPromise = sql`update users set bands_edited = bands_edited + 1, updated_at = now() where id = ${user.id}`;

    const step2Queries = [
      ...membershipInsertPromises,
      ...removePromises,
      ...updatePromises,
      bandTouchPromise,
      contributionPromise,
      counterPromise,
    ];
    const step2Results = await sql.transaction(step2Queries);

    const addedRows = step2Results.slice(0, membershipInsertPromises.length).filter(r => r && r.length).map(r => r[0]);
    const removedRows = step2Results.slice(
      membershipInsertPromises.length,
      membershipInsertPromises.length + removePromises.length
    );
    const removedIds = removedRows.filter(r => r && r.length).map(r => r[0].id);
    const updatedRows = step2Results.slice(
      membershipInsertPromises.length + removePromises.length,
      membershipInsertPromises.length + removePromises.length + updatePromises.length
    ).filter(r => r && r.length).map(r => r[0]);

    // Band-update notifications (Phase 2). Same contract as bands_edit.mjs:
    // actor excluded, 24h cooldown per recipient, best-effort.
    // Member changes get the dedicated event type so followers can opt out
    // of lineup noise while keeping other alerts.
    await notifyBandTouched(sql, {
      bandId,
      bandName: band.name,
      actorUserId: user.id,
      eventType: EVENT_BAND_MEMBER_JOINED,
      changeSummary: describeMemberChanges({
        // Names only where this path knows them; by-id adds fall back to a
        // count rather than putting a raw ID in an email.
        addedNames: resolvedAdds.filter((a) => addedRows.some((r) => r.member_id === a.memberId)).map((a) => a.name).filter(Boolean),
        addedCount: addedRows.length,
        removedNames: removedAuditRows.map((r) => r.member_name),
        removedCount: removedIds.length,
        updatedCount: updatedRows.length,
        renames: renameLog,
        instrumentCount: instrumentResults.filter((r) => r && r.length).length,
      }),
    });
    // Notify each added/removed member's followers (career tracking).
    // Member nodes are never deleted — this just tells followers about
    // the lineup change.
    const affectedMemberIds = [
      ...addedRows.map(r => r.member_id).filter(Boolean),
      ...removedAuditRows.map(r => r.member_id).filter(Boolean),
    ];
    for (const memberId of [...new Set(affectedMemberIds)]) {
      try {
        const memberRows = await sql`select name from band_members where id = ${memberId} limit 1`;
        const memberName = memberRows.length ? memberRows[0].name : 'A musician';
        await notifyMemberTouched(sql, {
          memberId,
          memberName,
          actorUserId: user.id,
          eventType: EVENT_MEMBER_BAND_CHANGED,
        });
      } catch (err) {
        console.warn('member notify failed for', memberId, err && err.message);
      }
    }

    return ok({
      added: addedRows,
      already_linked: alreadyLinked,
      removed: removedIds,
      updated: updatedRows,
      renames: renameLog,
      instrument_changes: instrumentResults.filter(r => r && r.length).map(r => r[0]),
    });
  } catch (err) {
    console.error('bands_edit_members failed', err);
    return serverError('could not edit band members', {
      message: err && err.message ? String(err.message) : 'unknown',
    });
  }
};

export const config = { path: '/api/bands/:id/members', method: 'PATCH' };
