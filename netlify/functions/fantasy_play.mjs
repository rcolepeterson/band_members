// Fantasy Band Game — submit a lineup / read today's state.
//
// POST /api/fantasy-play (auth) — CPU draft actions { action:
//   'start' | 'pick' | 'rescue', slot?, member_id? } and submit
//   { slots: { V, G, B, D, W: member_id }, guest_session_id? }.
//   Submit requires a completed draft and the drafted band (one
//   swap exception for a pick taken mid-draft; see below). The
//   response carries cpuResult: score vs Gold 69 vs the three CPUs,
//   revealed immediately — scoring is deterministic.
//   Validates the five picks server-side against the embedded 100-player
//   pool (all in pool, all distinct, slot-eligible, $100 cap) and stores
//   one lineup per user per Pacific day. A second submit the same day
//   returns 409 — the same one-play-per-day rule as Daily Chain
//   (game_daily_play.mjs). The server recomputes the provisional score;
//   the client's score is never trusted.
//   EXCLUSIVITY (Aaron, 2026-12-22): a member already in a submitted
//   lineup today cannot be submitted by anyone else today — 409 with
//   the taken names. The check and the insert run in one transaction
//   under a per-day advisory lock, so two simultaneous submits cannot
//   both take the same member.
//   -> { ok, date, lineup, provisional, valueSum, connectionBonus,
//        pairs, capTotal, submittedAt }
//
// GET /api/fantasy-play (auth) — today's state, served at /api/fantasy-play
//   from this same function:
//   the user's lineup if any, provisional, final + win if settled, the
//   day leaderboard (today's rows say Submitted — no score until the
//   day settles), career wins + tier, whether today is settled, and
//   `takenMemberIds`: the union of today's submitted member ids, IDs
//   ONLY, never whose lineup — the page greys those cards out. It also
//   carries `history`: the user's most recent 5 past lineups.
//   -> { ok, date, settled, lineup, provisional, final, won,
//        leaderboard, history, career, takenMemberIds }
//
// Auth mirrors Daily Chain exactly (game_daily_play.mjs, 2026-10-08):
// signed-in bearer token first; no token? a guest_session_id (POST body,
// or ?guest_session_id= on GET) resolves to — or creates — a guest user
// row, so fantasy is playable without signing in, and a guest's career
// wins persist under the same guest id. No bearer and no guest id -> 401.
// This is the deliberate choice: same as Daily, not signed-in-only.

import {
  getSql,
  isDbConfigured,
  ok,
  badRequest,
  unauthorized,
  conflict,
  serverError,
  dbUnavailable,
  methodNotAllowed,
  extractBearerToken,
  findUserByToken,
  generateToken,
} from './_db.mjs';
import { pacificDate } from './_daily.mjs';
import { clientIp, consume, tooManyRequests } from './_rate_limit.mjs';
import { ensureHandle } from './me_handle.mjs';
import {
  GOLD_LINE,
  GOLD_WINS,
  PLATINUM_WINS,
  SALARY_CAP,
  validateSlots,
  scoreLineup,
  tierForWins,
  takenMemberIds,
  HISTORY_LIMIT,
} from './_fantasy.mjs';
import { loadLeaderboardEntries } from './fantasy_leaderboard.mjs';
import { poolPlayer } from './_fantasy_pool.mjs';
import {
  createDraft,
  applyPlayerPick,
  applyPlayerRescue,
  publicDraft,
  cpuResults,
  cpuBestScore,
  tierForScore,
  draftedIds,
} from './_fantasy_cpu.mjs';

// Resolve the caller the Daily way: bearer token, else guest_session_id.
async function resolvePlayer(sql, req, body) {
  const me = await findUserByToken(sql, extractBearerToken(req));
  if (me) return me;
  const params = new URL(req.url).searchParams;
  const guestSessionId =
    (body && body.guest_session_id) || params.get('guest_session_id') || '';
  if (
    typeof guestSessionId !== 'string' ||
    guestSessionId.length < 8 ||
    guestSessionId.length > 64
  ) {
    return null;
  }
  const existing = await sql`
    select * from users where guest_session_id = ${guestSessionId} limit 1
  `.catch(() => []);
  if (existing && existing[0]) return existing[0];
  // Create a guest user row. Credits start at 50 (same as new users).
  // Token, email, name are NOT NULL — generate placeholders for guests.
  const guestToken = generateToken();
  const guestEmail = `guest_${guestSessionId}@guest.local`;
  const rows = await sql`
    insert into users (is_guest, guest_session_id, credits, token, email, name)
    values (true, ${guestSessionId}, 50, ${guestToken}, ${guestEmail}, 'Guest')
    returning *
  `.catch(() => []);
  return (rows && rows[0]) || null;
}

function publicLineup(row) {
  if (!row) return null;
  return {
    play_date: row.play_date,
    slots: row.slots,
    picks: row.picks,
    capTotal: row.price_total,
    valueSum: Number(row.value_sum),
    connectionBonus: row.connection_bonus,
    pairs: row.pairs || [],
    provisional: Number(row.provisional_score),
    final: row.final_score == null ? null : Number(row.final_score),
    won: row.won,
    cpuBestScore: row.cpu_best_score == null ? null : Number(row.cpu_best_score),
    tier: row.tier || null,
    winsEarned: row.wins_earned == null ? null : Number(row.wins_earned),
    submittedAt: row.submitted_at,
    settledAt: row.settled_at,
  };
}

// One past game for the "Your past games" list: date, final (or
// provisional while unsettled), WIN/LOSS, and the five picks in slot
// order. Picks come from the row's frozen snapshot (name/V/price were
// stored at submit time); a pick missing its name falls back to the
// frozen embedded pool, which never changes under v1.
export function historyEntry(row) {
  if (!row) return null;
  const picks = (row.picks || []).map((p) => {
    const pool = p.member_id ? poolPlayer(p.member_id) : null;
    return {
      slot: p.slot,
      member_id: p.member_id,
      name: p.name || (pool && pool.name) || 'Unknown musician',
      V: p.V,
      price: p.price,
    };
  });
  return {
    date: row.play_date,
    provisional: Number(row.provisional_score),
    final: row.final_score == null ? null : Number(row.final_score),
    won: row.won,
    settled: row.final_score != null,
    cpuBestScore: row.cpu_best_score == null ? null : Number(row.cpu_best_score),
    tier: row.tier || null,
    winsEarned: row.wins_earned == null ? null : Number(row.wins_earned),
    picks,
  };
}

async function careerFor(sql, userId) {
  // Wins are derived from lineup rows: 1 for beating Gold, 2 for
  // beating Gold and the best CPU (pre-CPU rows fall back to won).
  const rows = await sql`
    select coalesce(sum(coalesce(wins_earned,
             case when won then 1 else 0 end)), 0) as wins
      from fantasy_lineups where user_id = ${userId}
  `.catch(() => []);
  const wins = Number((rows && rows[0] && rows[0].wins) || 0);
  return {
    wins,
    tier: tierForWins(wins),
    winsToGold: Math.max(0, GOLD_WINS - wins),
    winsToPlatinum: Math.max(0, PLATINUM_WINS - wins),
  };
}


// Race-safe exclusive insert. One transaction: first take a per-day
// advisory lock (held to commit), THEN insert only if none of the five
// members is already in someone else's lineup today. Two statements,
// not one CTE: under READ COMMITTED the insert statement gets a fresh
// snapshot after the lock wait, so it sees the winner's committed row.
// A single-statement check-then-insert would snapshot before the lock
// and both racers could pass. Returns the inserted rows ([] if the
// insert was refused — taken member, or the user's own duplicate).
export async function insertLineupExclusive(sql, {
  userId, today, slotsJson, picksJson, capTotal, scored, pickIds,
  cpuBest = null, tier = null, winsEarned = null,
}) {
  const lock = sql`
    select pg_advisory_xact_lock(hashtext(${'fantasy-day:' + today}))
  `;
  const insert = sql`
    insert into fantasy_lineups
      (user_id, play_date, slots, picks, price_total, value_sum,
       connection_bonus, pairs, provisional_score,
       cpu_best_score, tier, wins_earned)
    select ${userId}, ${today},
           ${JSON.stringify(slotsJson)}::jsonb,
           ${JSON.stringify(picksJson)}::jsonb,
           ${capTotal}, ${scored.valueSum},
           ${scored.connectionBonus},
           ${JSON.stringify(scored.pairs)}::jsonb,
           ${scored.provisional},
           ${cpuBest}, ${tier}, ${winsEarned}
     where not exists (
       select 1
         from fantasy_lineups l
         cross join jsonb_each_text(l.slots) as kv
        where l.play_date = ${today}
          and l.user_id <> ${userId}
          and kv.value = any(${pickIds}::text[])
     )
    on conflict (user_id, play_date) do nothing
    returning *
  `;
  if (typeof sql.transaction === 'function') {
    const [, inserted] = await sql.transaction([lock, insert]);
    return inserted || [];
  }
  // Non-Neon fallback (tests / local stubs): sequential, same checks.
  await lock;
  return (await insert) || [];
}


// --- CPU draft (Aaron, 2026-12-28) ------------------------------------------
// Draft state is server-side (fantasy_drafts, migration v2): start
// once, pick one open slot per turn, CPUs pick between turns. An
// abandoned draft resumes where it left off — there is no restart,
// so nobody can fish for a better board. Board availability at
// draft start = pool minus real submitted lineups; CPU picks block
// only inside this draft, never another real player.

async function loadDraftRow(sql, userId, today) {
  const rows = await sql`
    select * from fantasy_drafts
     where user_id = ${userId} and play_date = ${today}
     limit 1
  `.catch(() => []);
  return (rows && rows[0]) || null;
}

// Persist a mutated draft state, guarded by the turn + log length it
// was read at, so a double-tap or second tab cannot apply two picks
// to the same turn. Returns false when the guard loses the race.
async function saveDraftState(sql, row, state, beforeTurn, beforeLogLength) {
  const complete = state.status === 'complete';
  const rows = await sql`
    update fantasy_drafts
       set state = ${JSON.stringify(state)}::jsonb,
           status = ${state.status},
           cpu_lineups = ${complete ? JSON.stringify(cpuResults(state)) : null}::jsonb,
           cpu_best_score = ${complete ? cpuBestScore(state) : null},
           updated_at = now()
     where id = ${row.id}
       and (state->>'turn')::int = ${beforeTurn}
       and jsonb_array_length(state->'log') = ${beforeLogLength}
    returning id
  `.catch(() => []);
  return !!(rows && rows[0]);
}

// The reveal: player score vs Gold vs the three CPUs. Shown
// immediately at submit (scoring is deterministic) and on later
// loads once a lineup exists. CPU lineups reveal; real players'
// lineups never do.
function cpuResultFor(state, score) {
  if (!state || state.status !== 'complete') return null;
  const cpus = cpuResults(state);
  const cpuBest = cpus.length ? cpus[0].score : null;
  const t = tierForScore(score, cpuBest);
  return {
    score,
    goldLine: GOLD_LINE,
    gold: t.gold,
    beatCpus: t.beatCpus,
    tier: t.tier,
    winsEarned: t.winsEarned,
    cpuBest,
    cpus,
  };
}

export default async (req) => {
  if (req.method !== 'GET' && req.method !== 'POST') return methodNotAllowed();
  if (!isDbConfigured()) return dbUnavailable();
  const sql = getSql();
  const today = pacificDate();

  let body = null;
  if (req.method === 'POST') {
    try {
      body = await req.json();
    } catch (_) {
      return badRequest('expected a JSON body');
    }
  }

  const me = await resolvePlayer(sql, req, body);
  if (!me) return unauthorized('sign in (or play as a guest) to play fantasy');

  // Per-user budget, same shape as Daily play (300/hr). The 409 below
  // makes submit-abuse moot, but the read side still wants a ceiling.
  const budget = await consume({
    sql,
    bucket: `fantasy-play:uid:${me.id}`,
    limit: 300,
    windowSeconds: 3600,
  });
  if (!budget.allowed) {
    return tooManyRequests('Too many fantasy requests. Try again shortly.', budget.retryAfterSeconds);
  }

  // --- GET: today's state ---------------------------------------------------
  if (req.method === 'GET') {
    const rows = await sql`
      select * from fantasy_lineups
       where user_id = ${me.id} and play_date = ${today}
       limit 1
    `.catch(() => []);
    const lineup = rows && rows[0];
    const dayRows = await sql`
      select settled_at from fantasy_days where play_date = ${today} limit 1
    `.catch(() => []);
    const settled = !!(dayRows && dayRows[0] && dayRows[0].settled_at);
    const [entries, total] = await loadLeaderboardEntries(sql, { start: today, end: today });
    // Past games: this user's lineups before today, newest first.
    // No new table, no new endpoint — the history rides on today's
    // state, which the page already fetches. The existing
    // (user_id, play_date desc) index serves this query.
    const historyRows = await sql`
      select * from fantasy_lineups
       where user_id = ${me.id} and play_date < ${today}
       order by play_date desc
       limit ${HISTORY_LIMIT}
    `.catch(() => []);
    // Today's taken members: union of every submitted lineup's picks.
    // IDs only — never whose lineup, so no band can be reconstructed.
    const takenRows = await sql`
      select slots from fantasy_lineups where play_date = ${today}
    `.catch(() => []);
    const draftRow = await loadDraftRow(sql, me.id, today);
    const draftState = draftRow ? draftRow.state : null;
    return ok({
      date: today,
      settled,
      goldLine: GOLD_LINE,
      lineup: publicLineup(lineup),
      provisional: lineup ? Number(lineup.provisional_score) : null,
      final: lineup && lineup.final_score != null ? Number(lineup.final_score) : null,
      won: lineup ? lineup.won : null,
      leaderboard: { scope: 'daily', date: today, total, entries },
      history: (historyRows || []).map(historyEntry).filter(Boolean),
      career: await careerFor(sql, me.id),
      takenMemberIds: takenMemberIds(takenRows),
      draft: publicDraft(draftState),
      cpuResult: lineup && draftState
        ? cpuResultFor(draftState, Number(lineup.final_score ?? lineup.provisional_score))
        : null,
    });
  }

  // --- POST: CPU draft actions ----------------------------------------------
  // { action: 'start' } — begin (or resume) today's draft. CPUs ahead
  // of the player's seat pick immediately. Starting twice returns the
  // same draft: no restart, no fishing.
  // { action: 'pick', slot, member_id } — one open slot; the response
  // carries the CPU picks made after it, in order, for the page to
  // reveal one by one.
  // { action: 'rescue' } — dead-end swap only (no legal pick left).
  const action = body && body.action;
  if (action === 'start' || action === 'pick' || action === 'rescue') {
    const existingLineup = await sql`
      select * from fantasy_lineups
       where user_id = ${me.id} and play_date = ${today}
       limit 1
    `.catch(() => []);
    if (existingLineup && existingLineup[0]) {
      return conflict('you already submitted a lineup today', {
        lineup: publicLineup(existingLineup[0]),
      });
    }
    let draftRow = await loadDraftRow(sql, me.id, today);
    if (action === 'start') {
      if (!draftRow) {
        const takenRows = await sql`
          select slots from fantasy_lineups where play_date = ${today}
        `.catch(() => []);
        const state = createDraft(today, takenMemberIds(takenRows));
        await sql`
          insert into fantasy_drafts (user_id, play_date, seat, status, state)
          values (${me.id}, ${today}, ${state.seat}, ${state.status},
                  ${JSON.stringify(state)}::jsonb)
          on conflict (user_id, play_date) do nothing
        `.catch(() => []);
        draftRow = await loadDraftRow(sql, me.id, today);
        if (!draftRow) return serverError('could not start today\u2019s draft');
      }
      return ok({ date: today, draft: publicDraft(draftRow.state) });
    }
    if (!draftRow) {
      return conflict('start today\u2019s draft first', { code: 'no_draft' });
    }
    const state = draftRow.state;
    const beforeTurn = state.turn;
    const beforeLogLength = state.log.length;
    const result = action === 'pick'
      ? applyPlayerPick(state, body.slot, body.member_id)
      : applyPlayerRescue(state);
    if (!result.ok) return badRequest(result.error);
    const saved = await saveDraftState(sql, draftRow, state, beforeTurn, beforeLogLength);
    if (!saved) {
      const fresh = await loadDraftRow(sql, me.id, today);
      return conflict('that pick already landed — here is the current draft', {
        code: 'draft_moved',
        draft: fresh ? publicDraft(fresh.state) : null,
      });
    }
    return ok({
      date: today,
      draft: publicDraft(state),
      cpuPicks: result.cpuPicks || [],
      swapped: result.swapped || null,
    });
  }

  // --- POST: submit today's lineup ------------------------------------------
  const check = validateSlots(body && body.slots);
  if (!check.ok) {
    return badRequest(check.error, check.capTotal ? { capTotal: check.capTotal, cap: SALARY_CAP } : {});
  }
  const { picks, capTotal } = check;
  const scored = scoreLineup(picks);

  // One lineup per user per Pacific day (Daily's rule). The unique
  // (user_id, play_date) index is the backstop; this read gives the
  // friendly 409 with the existing lineup attached.
  const existing = await sql`
    select * from fantasy_lineups
     where user_id = ${me.id} and play_date = ${today}
     limit 1
  `.catch(() => []);
  if (existing && existing[0]) {
    return conflict('you already submitted a lineup today', { lineup: publicLineup(existing[0]) });
  }


  // The submitted band must be the drafted band. The one exception:
  // a drafted pick another real player submitted while this draft
  // was running — that slot (only that slot) may swap to a musician
  // nobody drafted and nobody submitted. CPUs do not re-pick; the
  // tier is scored against the same CPU lineups.
  const draftRow = await loadDraftRow(sql, me.id, today);
  if (!draftRow || draftRow.state.status !== 'complete') {
    return conflict('finish today\u2019s CPU draft before submitting', {
      code: 'draft_incomplete',
      draft: draftRow ? publicDraft(draftRow.state) : null,
    });
  }
  const draftState = draftRow.state;
  const liveTakenRows = await sql`
    select slots from fantasy_lineups where play_date = ${today}
  `.catch(() => []);
  const liveTaken = new Set(takenMemberIds(liveTakenRows));
  const cpuDrafted = draftedIds(draftState);
  for (const { slot, player } of picks) {
    const draftedId = draftState.picks.player[slot];
    if (player.member_id === draftedId) continue;
    if (!liveTaken.has(draftedId)) {
      return badRequest('that band is not the band you drafted — drafted picks lock');
    }
    if (cpuDrafted.has(player.member_id) || liveTaken.has(player.member_id)) {
      return badRequest(`${player.name} is not available as a swap — already drafted or picked today`);
    }
  }
  const result = cpuResultFor(draftState, scored.provisional);

  await ensureHandle(sql, me).catch(() => null);

  const slotsJson = {};
  for (const { slot, player } of picks) slotsJson[slot] = player.member_id;
  const picksJson = picks.map(({ slot, player }) => ({
    slot,
    member_id: player.member_id,
    name: player.name,
    V: player.V,
    price: player.price,
  }));

  const pickIds = picks.map(({ player }) => player.member_id);
  let inserted;
  try {
    inserted = await insertLineupExclusive(sql, {
      userId: me.id, today, slotsJson, picksJson, capTotal, scored, pickIds,
      cpuBest: result.cpuBest, tier: result.tier, winsEarned: result.winsEarned,
    });
  } catch (err) {
    console.error('fantasy-play: insert failed', err && err.message);
    return serverError('could not save the lineup');
  }
  if (!inserted || !inserted[0]) {
    // Refused: either this user already submitted today, or a pick was
    // taken by an earlier (or simultaneous winning) submit.
    const rows = await sql`
      select * from fantasy_lineups
       where user_id = ${me.id} and play_date = ${today}
       limit 1
    `.catch(() => []);
    if (rows && rows[0]) {
      return conflict('you already submitted a lineup today', {
        lineup: publicLineup(rows[0]),
      });
    }
    const takenRows = await sql`
      select slots from fantasy_lineups where play_date = ${today}
    `.catch(() => []);
    const taken = new Set(takenMemberIds(takenRows));
    const blocked = picks.filter(({ player }) => taken.has(player.member_id));
    const names = blocked.map(({ player }) => player.name).join(', ');
    return conflict(
      names
        ? `${names} ${blocked.length === 1 ? 'was' : 'were'} already picked today — off the board. Swap ${blocked.length === 1 ? 'them' : 'those picks'} out and submit again.`
        : 'one of your picks was already picked today — off the board. Swap them out and submit again.',
      {
        code: 'member_taken',
        takenMemberIds: [...taken],
        blockedMemberIds: blocked.map(({ player }) => player.member_id),
      },
    );
  }

  const row = inserted[0];
  return ok({
    date: today,
    lineup: publicLineup(row),
    provisional: scored.provisional,
    valueSum: scored.valueSum,
    connectionBonus: scored.connectionBonus,
    pairs: scored.pairs,
    capTotal,
    cpuResult: result,
  });
};

export const config = { path: '/api/fantasy-play' };
