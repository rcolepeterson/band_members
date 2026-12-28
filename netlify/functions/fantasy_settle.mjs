// Fantasy Band Game — nightly settle.
//
// Scheduled: just after midnight Pacific, for the just-ended Pacific date.
// Netlify evaluates `config.schedule` in UTC (same as the site's other
// crons — see cron_verify_stale_bands.mjs, which accepts the same DST
// tradeoff): '5 8 * * *' is 00:05 PST in winter and 01:05 PDT in summer.
// Always after midnight Pacific, never before it — so the day being
// settled is always complete. No netlify.toml entry and no Netlify UI
// step: the schedule ships with the file, like every other cron here.
//
// What a settle does for one Pacific date:
//   1. final score per lineup = career value + connection bonus.
//      Crowd-split RETIRED 2026-12-22 (Aaron): shared picks score in
//      full. Deploy-day lineups submitted before exclusivity shipped
//      may share members — they settle as-is, nobody is invalidated.
//   2. win iff final > 69 (strictly greater); tier 'gold' = 1 win,
//      tier 'cpu' (beat Gold and the best CPU from the stored
//      draft) = 2 wins toward Gold 10 / Platinum 25
//   3. store final scores and win flags; record the day in
//      fantasy_days with its winner (highest final; ties: connection
//      bonus desc, earliest submission). The shares columns are kept
//      for schema compatibility and written empty.
//
// IDEMPOTENT by construction: a re-run recomputes from the stored lineups
// and overwrites the same columns in place. Career wins are DERIVED —
// fantasy_play counts stored won flags, never increments a counter — so
// re-settling a day can never double-count a win. A settle never settles
// today or a future date (the day must be over), and never touches any
// graph table (fantasy lives in its own tables; see fantasy-migration-v1.sql).
//
// SELF-HEALING CATCH-UP (2026-12-25): the scheduled run settles yesterday
// AND every earlier Pacific date that still has unsettled lineups, oldest
// first (settleFantasyCatchUp). A missed or failed night therefore heals
// itself on the next run instead of leaving a band "pending" forever —
// Scott Smith's 2026-12-24 band is the case this exists for. One bad day
// does not block the rest: failures are collected, later days still
// settle, and the cron then throws so the failure is loud, never silent.
//
// A stored pick whose member_id is not in the frozen pool should be
// impossible (fantasy_play validates against the pool at submit). If it
// ever happens, settleFantasyDay throws a clear error naming the lineup
// and writes nothing for that day — it never silently scores the pick 0.
//
// Manual runs: fantasy_settle_trigger.mjs (POST /api/cron-fantasy-settle,
// admin token, ?date=YYYY-MM-DD, ?dry=1) imports settleFantasyDay from
// here, so the cron and the manual path are the same code — the
// cron_verify_stale_bands pattern.

import { getSql, isDbConfigured } from './_db.mjs';
import { pacificDate, validChainDate } from './_daily.mjs';
import { poolPlayer } from './_fantasy_pool.mjs';
import {
  finalScoreFor,
  isWin,
  previousPacificDate,
} from './_fantasy.mjs';
import { tierForScore } from './_fantasy_cpu.mjs';

// Settle one Pacific date. Returns a summary; with { dryRun: true } it
// computes everything and writes nothing. Throws on a bad date or on
// trying to settle a day that is not over yet — the caller turns that
// into the HTTP error. `today` is injectable for tests and so the
// catch-up run judges every day against the same Pacific date.
export async function settleFantasyDay(
  sql,
  date,
  { dryRun = false, settledBy = 'cron', today = pacificDate() } = {},
) {
  const day = validChainDate(date);
  if (!day) throw new Error('settle needs a YYYY-MM-DD date');
  if (day >= today) throw new Error('cannot settle a day that is not over yet');

  const lineups = await sql`
    select l.*, d.cpu_best_score as draft_cpu_best_score
      from fantasy_lineups l
      left join fantasy_drafts d
        on d.user_id = l.user_id and d.play_date = l.play_date
     where l.play_date = ${day} order by l.submitted_at asc
  `;
  const total = (lineups || []).length;

  if (total === 0) {
    if (!dryRun) {
      await sql`
        insert into fantasy_days (play_date, lineups, settled_at, settled_by)
        values (${day}, 0, now(), ${settledBy})
        on conflict (play_date) do update
           set lineups = 0, settled_at = now(), settled_by = ${settledBy},
               winner_user_id = null, winner_score = null, shares = '{}'::jsonb
      `;
    }
    return { date: day, lineups: 0, wins: 0, winner: null, dryRun };
  }

  const shares = {}; // crowd-split retired: no shares are computed

  // Parse the stored lineups back into scoring picks. fantasy_play stores
  // picks as [{slot, member_id, name, V, price}]; scoring wants
  // [{slot, player}] with the player's V, price, and bands for the
  // connection bonus — all from the frozen pool, never the stored
  // snapshot, so settle scores exactly what submit validated. A
  // member_id outside the pool should be impossible; if one ever shows
  // up, fail the whole day loudly naming the lineup rather than
  // silently scoring that pick 0 (the day stays unsettled and the
  // catch-up retries it every night until a human looks).
  const parsed = lineups.map((row) => {
    const stored = Array.isArray(row.picks) ? row.picks : [];
    const picks = stored.map((pick) => {
      const player = pick && pick.member_id ? poolPlayer(pick.member_id) : null;
      if (!player) {
        throw new Error(
          `fantasy settle ${day}: lineup ${row.id} (user ${row.user_id}) has a pick `
          + `not in the frozen pool: ${(pick && pick.member_id) || '(missing member_id)'}`,
        );
      }
      return { slot: pick.slot, player };
    });
    if (picks.length !== 5) {
      throw new Error(
        `fantasy settle ${day}: lineup ${row.id} (user ${row.user_id}) has `
        + `${picks.length} stored picks, expected 5`,
      );
    }
    return { row, picks };
  });

  // Score every lineup, then rank for the winner.
  const scored = parsed.map(({ row, picks }) => {
    const result = finalScoreFor(picks);
    const won = isWin(result.final);
    // Two prizes: Gold = 1 win, Gold + beat best CPU = 2. The CPU
    // best comes from the stored draft; pre-CPU lineups have none
    // and settle as Gold-or-nothing exactly as before.
    const cpuBest = row.draft_cpu_best_score == null
      ? (row.cpu_best_score == null ? null : Number(row.cpu_best_score))
      : Number(row.draft_cpu_best_score);
    const t = tierForScore(result.final, cpuBest);
    return { row, picks, result, won, cpuBest, tier: t.tier, winsEarned: t.winsEarned };
  });
  const ranked = [...scored].sort((a, b) => {
    if (b.result.final !== a.result.final) return b.result.final - a.result.final;
    if (b.result.connectionBonus !== a.result.connectionBonus) {
      return b.result.connectionBonus - a.result.connectionBonus;
    }
    return new Date(a.row.submitted_at) - new Date(b.row.submitted_at);
  });
  const winner = ranked[0];
  const wins = scored.filter((s) => s.won).length;

  if (!dryRun) {
    for (const { row, result, won, cpuBest, tier, winsEarned } of scored) {
      await sql`
        update fantasy_lineups
           set final_score = ${result.final},
               won = ${won},
               cpu_best_score = ${cpuBest},
               tier = ${tier},
               wins_earned = ${winsEarned},
               shares = '{}'::jsonb,
               settled_at = now()
         where id = ${row.id}
      `;
    }
    await sql`
      insert into fantasy_days
        (play_date, lineups, settled_at, settled_by, shares, winner_user_id, winner_score)
      values (${day}, ${total}, now(), ${settledBy},
              ${JSON.stringify(shares)}::jsonb,
              ${winner.row.user_id}, ${winner.result.final})
      on conflict (play_date) do update
         set lineups = ${total}, settled_at = now(), settled_by = ${settledBy},
             shares = ${JSON.stringify(shares)}::jsonb,
             winner_user_id = ${winner.row.user_id},
             winner_score = ${winner.result.final}
    `;
  }

  return {
    date: day,
    lineups: total,
    wins,
    winner: { userId: winner.row.user_id, score: winner.result.final },
    dryRun,
  };
}

export const config = { schedule: '5 8 * * *' };

// The scheduled run: yesterday, plus every earlier Pacific date that
// still has unsettled lineups (a missed/failed night heals itself),
// oldest first. Yesterday is always included — even with zero lineups —
// so fantasy_days keeps its one-row-per-day audit record exactly as the
// old yesterday-only cron wrote it. Today and future dates are never
// touched (settleFantasyDay refuses them anyway). A day that throws is
// collected into `failures` and the run continues with the next day;
// the caller rethrows so the cron failure stays loud.
export async function settleFantasyCatchUp(
  sql,
  { today = pacificDate(), dryRun = false, settledBy = 'cron' } = {},
) {
  const day = validChainDate(today);
  if (!day) throw new Error('settle needs a YYYY-MM-DD date');
  const yesterday = previousPacificDate(day);

  const unsettled = await sql`
    select distinct play_date from fantasy_lineups
     where play_date < ${day} and settled_at is null
     order by play_date asc
  `;
  const dates = new Set([yesterday]);
  for (const row of unsettled || []) {
    const playDate = row.play_date instanceof Date
      ? row.play_date.toISOString().slice(0, 10)
      : String(row.play_date);
    if (validChainDate(playDate) && playDate < day) dates.add(playDate);
  }

  const settled = [];
  const failures = [];
  for (const date of [...dates].sort()) {
    try {
      settled.push(await settleFantasyDay(sql, date, { dryRun, settledBy, today: day }));
    } catch (err) {
      failures.push({ date, error: (err && err.message) || String(err) });
    }
  }
  return { today: day, settled, failures };
}

export default async () => {
  if (!isDbConfigured()) {
    console.log('[cron:fantasy-settle] db not configured, skipping');
    return;
  }
  try {
    const summary = await settleFantasyCatchUp(getSql());
    console.log(`[cron:fantasy-settle] complete: ${JSON.stringify(summary)}`);
    if (summary.failures.length) {
      throw new Error(
        `fantasy settle failed for ${summary.failures.map((f) => f.date).join(', ')}: `
        + summary.failures.map((f) => f.error).join('; '),
      );
    }
  } catch (err) {
    console.error('[cron:fantasy-settle] failed:', err && err.message);
    throw err;
  }
};
