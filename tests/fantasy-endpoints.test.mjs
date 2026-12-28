// Fantasy Band Game endpoint + scoring tests.
//
// Same strategy as tests/game-daily-endpoints.test.mjs: with
// NETLIFY_DATABASE_URL unset the handlers short-circuit with 503, which
// verifies the auth/validation/response layer without standing up
// Postgres. The pure scoring logic lives in netlify/functions/_fantasy.mjs
// and is tested directly here — including exclusivity helpers, the
// no-crowd-split final, and the strict Gold line.
//
// The SQL cross-check below reads sql/fantasy-migration-v1.sql from the
// repo root (same file Aaron runs in Neon's SQL editor) and verifies
// every column the functions use exists in the migration.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

import { DB_URL_ENV } from '../netlify/functions/_db.mjs';
import fantasyPlay from '../netlify/functions/fantasy_play.mjs';
import fantasyLeaderboard from '../netlify/functions/fantasy_leaderboard.mjs';
import fantasySettleTrigger from '../netlify/functions/fantasy_settle_trigger.mjs';
import { settleFantasyDay, settleFantasyCatchUp } from '../netlify/functions/fantasy_settle.mjs';
import {
  GOLD_LINE,
  GOLD_WINS,
  PLATINUM_WINS,
  SALARY_CAP,
  validateSlots,
  scoreLineup,
  connectionBonusFor,
  finalScoreFor,
  takenMemberIds,
  takenPicks,
  HISTORY_LIMIT,
  isWin,
  tierForWins,
  weekContaining,
  previousPacificDate,
} from '../netlify/functions/_fantasy.mjs';
import { POOL, POOL_BY_ID } from '../netlify/functions/_fantasy_pool.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = (p) => readFileSync(join(__dirname, '..', p), 'utf8');

function req(method, url, headers = {}, body) {
  const init = { method, headers: new Headers(headers) };
  if (body !== undefined) {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
    if (!init.headers.get('content-type') && typeof body !== 'string') {
      init.headers.set('content-type', 'application/json');
    }
  }
  return new Request(url, init);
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

// Pick the cheapest pool player eligible for each slot (deterministic,
// always under the cap, always distinct).
function sampleLineup() {
  const slots = {};
  const used = new Set();
  for (const slot of ['V', 'G', 'B', 'D']) {
    const pick = [...POOL]
      .filter((p) => p.eligible.includes(slot) && !used.has(p.member_id))
      .sort((a, b) => a.price - b.price || a.name.localeCompare(b.name))[0];
    slots[slot] = pick.member_id;
    used.add(pick.member_id);
  }
  // W: cheapest anyone not already used.
  slots.W = [...POOL]
    .filter((p) => !used.has(p.member_id))
    .sort((a, b) => a.price - b.price || a.name.localeCompare(b.name))[0].member_id;
  return slots;
}

// --- 503 without DB ------------------------------------------------------------

test('POST /api/fantasy-play 503s without DB before auth', withoutDb(async () => {
  const res = await fantasyPlay(
    req('POST', 'https://example.test/api/fantasy-play', {}, { slots: sampleLineup() }),
  );
  assert.equal(res.status, 503);
}));

test('GET /api/fantasy-play 503s without DB before auth', withoutDb(async () => {
  const res = await fantasyPlay(req('GET', 'https://example.test/api/fantasy-play'));
  assert.equal(res.status, 503);
}));

test('GET /api/fantasy-leaderboard 503s without DB', withoutDb(async () => {
  const res = await fantasyLeaderboard(req('GET', 'https://example.test/api/fantasy-leaderboard'));
  assert.equal(res.status, 503);
}));

test('POST /api/cron-fantasy-settle 401s without the admin token', withoutDb(async () => {
  const res = await fantasySettleTrigger(req('POST', 'https://example.test/api/cron-fantasy-settle'));
  assert.equal(res.status, 401);
}));

test('POST /api/cron-fantasy-settle 503s with admin token but no DB', async () => {
  const beforeDb = process.env[DB_URL_ENV];
  const beforeAdmin = process.env.ADMIN_TOKEN;
  delete process.env[DB_URL_ENV];
  process.env.ADMIN_TOKEN = 'test-admin-token';
  try {
    const res = await fantasySettleTrigger(
      req('POST', 'https://example.test/api/cron-fantasy-settle', { 'x-admin-token': 'test-admin-token' }),
    );
    assert.equal(res.status, 503);
  } finally {
    if (beforeDb !== undefined) process.env[DB_URL_ENV] = beforeDb;
    if (beforeAdmin !== undefined) process.env.ADMIN_TOKEN = beforeAdmin;
    else delete process.env.ADMIN_TOKEN;
  }
});

// --- Pool ----------------------------------------------------------------------

test('embedded pool is exactly the 100 locked players', () => {
  assert.equal(POOL.length, 100);
  assert.equal(POOL_BY_ID.size, 100);
  for (const p of POOL) {
    assert.ok(typeof p.member_id === 'string' && p.member_id.length > 0);
    assert.ok(typeof p.name === 'string' && p.name.length > 0);
    assert.ok(p.V > 0, `${p.name} needs V > 0`);
    assert.ok(Number.isInteger(p.price) && p.price % 5 === 0 && p.price >= 5 && p.price <= 50);
    assert.ok(Array.isArray(p.eligible) && p.eligible.length > 0);
    assert.ok(Array.isArray(p.all_bands) && p.all_bands.length > 0);
  }
  // The all-star five is illegal at $235 (spec §1).
  const top5 = [...POOL].sort((a, b) => b.price - a.price).slice(0, 5);
  assert.equal(top5.reduce((s, p) => s + p.price, 0), 235);
});

// --- Validation ------------------------------------------------------------------

test('a legal five passes validation under the cap', () => {
  const slots = sampleLineup();
  const check = validateSlots(slots);
  assert.equal(check.ok, true);
  assert.equal(check.picks.length, 5);
  assert.ok(check.capTotal <= SALARY_CAP);
});

test('five most expensive players fail the cap', () => {
  const top = [...POOL].sort((a, b) => b.price - a.price).slice(0, 5);
  // Force them into slots regardless of eligibility by testing the cap
  // through the cheapest legal assignment is impossible, so assert the
  // raw fact the validator relies on: their sum is over the cap.
  assert.ok(top.reduce((s, p) => s + p.price, 0) > SALARY_CAP);
  // And a lineup that IS over the cap via real slots fails with the message.
  // (Greedy most-expensive-first, skipping players already used, so the
  // duplicate check never fires before the cap check.)
  const expensive = {};
  const usedExp = new Set();
  for (const slot of ['V', 'G', 'B', 'D']) {
    const pick = [...POOL].filter((p) => p.eligible.includes(slot) && !usedExp.has(p.member_id))
      .sort((a, b) => b.price - a.price || a.name.localeCompare(b.name))[0];
    expensive[slot] = pick.member_id;
    usedExp.add(pick.member_id);
  }
  expensive.W = [...POOL].filter((p) => !usedExp.has(p.member_id))
    .sort((a, b) => b.price - a.price || a.name.localeCompare(b.name))[0].member_id;
  const check = validateSlots(expensive);
  assert.equal(check.ok, false);
  assert.match(check.error, /over the \$100 cap/);
});

test('the same musician twice fails', () => {
  const slots = sampleLineup();
  slots.W = slots.V;
  const check = validateSlots(slots);
  assert.equal(check.ok, false);
  assert.match(check.error, /cannot fill two slots/);
});

test('a player outside the pool fails', () => {
  const slots = sampleLineup();
  slots.V = '00000000-0000-0000-0000-000000000000';
  const check = validateSlots(slots);
  assert.equal(check.ok, false);
  assert.match(check.error, /not in the 100-player pool/);
});

test('slot eligibility is enforced (a vocalist-only player cannot play guitar)', () => {
  const vocalOnly = POOL.find((p) => p.eligible.length === 1 && p.eligible[0] === 'V');
  assert.ok(vocalOnly, 'pool has a vocalist-only player');
  const slots = sampleLineup();
  slots.G = vocalOnly.member_id;
  const check = validateSlots(slots);
  assert.equal(check.ok, false);
  assert.match(check.error, /cannot fill the Guitar slot/);
});

test('wild card accepts any pool member, including a W-only player', () => {
  const wOnly = POOL.find((p) => p.eligible.length === 1 && p.eligible[0] === 'W');
  assert.ok(wOnly, 'pool has a W-only player (Ray Manzarek)');
  const slots = sampleLineup();
  slots.W = wOnly.member_id;
  const check = validateSlots(slots);
  assert.equal(check.ok, true);
});

// --- Scoring ---------------------------------------------------------------------

test('connection bonus is +4 per shared-band pair, capped at +16', () => {
  // Synthetic five, all in one band: 10 pairs -> capped at +16.
  const fake = (id) => ({ member_id: id, name: id, V: 10, price: 10, all_bands: ['One Band'] });
  const picks = ['a', 'b', 'c', 'd', 'e'].map((id) => ({ slot: 'W', player: fake(id) }));
  const { bonus, pairs } = connectionBonusFor(picks);
  assert.equal(pairs.length, 10);
  assert.equal(bonus, 16);
  // No shared band at all -> 0.
  const loners = ['a', 'b', 'c', 'd', 'e'].map((id) => ({
    slot: 'W',
    player: { member_id: id, name: id, V: 10, price: 10, all_bands: [`Band ${id}`] },
  }));
  assert.equal(connectionBonusFor(loners).bonus, 0);
});

test('provisional score is sum(V) + connection bonus', () => {
  const { picks } = validateSlots(sampleLineup());
  const scored = scoreLineup(picks);
  const sumV = picks.reduce((s, p) => s + p.player.V, 0);
  assert.equal(scored.valueSum, Math.round(sumV * 100) / 100);
  assert.equal(scored.provisional, Math.round((sumV + scored.connectionBonus) * 100) / 100);
});

test('final equals provisional — crowd-split retired, shared picks score in full', () => {
  const { picks } = validateSlots(sampleLineup());
  assert.equal(finalScoreFor(picks).final, scoreLineup(picks).provisional);
});

test('two lineups sharing Freddie both settle at full value (deploy-day edge)', () => {
  const freddie = POOL.find((p) => p.name === 'Freddie Mercury');
  assert.ok(freddie);
  const used = new Set([freddie.member_id]);
  const cheapest = (slot) => [...POOL]
    .filter((p) => p.eligible.includes(slot) && !used.has(p.member_id))
    .sort((a, b) => a.price - b.price || a.name.localeCompare(b.name))[0];
  const fill = (slots) => {
    for (const slot of ['G', 'B', 'D']) {
      slots[slot] = cheapest(slot).member_id;
      used.add(slots[slot]);
    }
    slots.W = [...POOL]
      .filter((p) => !used.has(p.member_id))
      .sort((a, b) => a.price - b.price || a.name.localeCompare(b.name))[0].member_id;
    used.add(slots.W);
    return slots;
  };
  for (const slots of [fill({ V: freddie.member_id }), fill({ V: freddie.member_id })]) {
    const check = validateSlots(slots);
    assert.equal(check.ok, true, check.error);
    const { final, valueSum, connectionBonus } = finalScoreFor(check.picks);
    assert.equal(final, Math.round((valueSum + connectionBonus) * 100) / 100);
  }
});

test('takenMemberIds unions slots across rows, ids only', () => {
  const rows = [
    { slots: { V: 'a', G: 'b', B: 'c', D: 'd', W: 'e' } },
    { slots: { V: 'a', G: 'f', B: 'g', D: 'h', W: 'i' } },
    { slots: null },
    null,
  ];
  assert.deepEqual(takenMemberIds(rows).sort(), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
  assert.deepEqual(takenMemberIds([]), []);
});

test('takenPicks names which of a lineup is already off the board', () => {
  const { picks } = validateSlots(sampleLineup());
  const blocked = takenPicks(picks, [picks[1].player.member_id]);
  assert.equal(blocked.length, 1);
  assert.equal(blocked[0].player.member_id, picks[1].player.member_id);
  assert.equal(takenPicks(picks, []).length, 0);
});

// --- Gold line + tiers --------------------------------------------------------------

test('Gold line is 69 and a win is strictly greater', () => {
  assert.equal(GOLD_LINE, 69);
  assert.equal(isWin(69), false);
  assert.equal(isWin(69.01), true);
  assert.equal(isWin(68.99), false);
});

test('tiers: Gold at 10 wins, Platinum at 25, accumulating', () => {
  assert.equal(tierForWins(0), null);
  assert.equal(tierForWins(9), null);
  assert.equal(tierForWins(GOLD_WINS), 'Gold');
  assert.equal(tierForWins(24), 'Gold');
  assert.equal(tierForWins(PLATINUM_WINS), 'Platinum');
  assert.equal(tierForWins(100), 'Platinum');
});

// --- Dates --------------------------------------------------------------------------

test('Pacific week is Monday–Sunday', () => {
  // 2026-11-07 is a Saturday.
  assert.deepEqual(weekContaining('2026-11-07'), { start: '2026-11-02', end: '2026-11-08' });
  assert.deepEqual(weekContaining('2026-11-08'), { start: '2026-11-02', end: '2026-11-08' });
  assert.deepEqual(weekContaining('2026-11-09'), { start: '2026-11-09', end: '2026-11-15' });
});

test('previous Pacific date steps back one calendar day', () => {
  assert.equal(previousPacificDate('2026-11-07'), '2026-11-06');
  assert.equal(previousPacificDate('2026-03-01'), '2026-02-28');
});

// --- Wiring pins (exact-source) ---------------------------------------------------------

test('submit enforces one lineup per user per day with a 409', () => {
  const body = src('netlify/functions/fantasy_play.mjs');
  assert.ok(body.includes("unique (user_id, play_date)") || body.includes('on conflict (user_id, play_date)'));
  assert.ok(body.includes("conflict('you already submitted a lineup today'"));
});

test('settle refuses to settle a day that is not over yet', () => {
  const body = src('netlify/functions/fantasy_settle.mjs');
  assert.ok(body.includes('cannot settle a day that is not over yet'));
  assert.ok(body.includes('finalScoreFor'));
  assert.ok(body.includes('isWin('));
});

test('settle runs just after midnight Pacific via a UTC cron in the file', () => {
  const body = src('netlify/functions/fantasy_settle.mjs');
  // 08:05 UTC = 00:05 PST / 01:05 PDT — always after midnight Pacific.
  assert.ok(body.includes("schedule: '5 8 * * *'"));
});

test('leaderboard: unsettled rows carry no score; settled tiebreak bonus then earliest', () => {
  const body = src('netlify/functions/fantasy_leaderboard.mjs');
  assert.match(body, /order by \(l\.final_score is null\) asc,\s*l\.final_score desc,\s*l\.connection_bonus desc,\s*l\.submitted_at asc/);
  assert.ok(body.includes("scoreType: settled ? 'final' : 'submitted'"));
  assert.ok(body.includes('score: settled ? Number(r.final_score) : null'));
  assert.ok(body.includes('connectionBonus: settled ? r.connection_bonus : null'));
  assert.ok(!body.includes('provisional_score'), 'provisional score must not leave the server');
});

test('migration is idempotent and derives wins instead of counting them', () => {
  const sql = src('sql/fantasy-migration-v1.sql');
  assert.ok(sql.includes('create table if not exists fantasy_lineups'));
  assert.ok(sql.includes('create table if not exists fantasy_days'));
  assert.ok(sql.includes('unique (user_id, play_date)'));
  assert.match(sql, /create index if not exists/g);
  // No wins-counter table or column: wins are counted from won flags.
  // (The header comment may SAY "wins" — that is documentation, not schema.)
  assert.ok(!/create table if not exists \w*wins/i.test(sql));
  assert.ok(!/\bwins\s+(integer|int|bigint)\b/i.test(sql));
});

// --- Patch pins: pool sort + today-state URL --------------------------------

test('visiblePool filters to the active slot and sinks taken cards', () => {
  const body = src('fantasy/fantasy-game.mjs');
  const m = body.match(/function visiblePool\(\) \{([\s\S]*?)\n  \}/);
  assert.ok(m, 'visiblePool must exist in fantasy-game.mjs');
  assert.ok(m[1].includes('canFillSlot(p, state.activeSlot)'), 'pool filtered to the slot being filled');
  assert.ok(m[1].includes('sinkTaken(sortPool(list, state.sort), pickedIds(), state.taken)'),
    'taken cards sink below available ones');
});

test("today's state comes from /api/fantasy-play, never fantasy-today", () => {
  const page = src('fantasy/fantasy-game.mjs');
  assert.ok(
    page.includes("fetch('/api/fantasy-play'"),
    'loadToday must fetch /api/fantasy-play',
  );
  assert.ok(!page.includes('fantasy-today'), 'fantasy-today must not appear in the page');
  const fn = src('netlify/functions/fantasy_play.mjs');
  assert.ok(!fn.includes('fantasy-today'), 'fantasy-today must not appear in fantasy_play.mjs');
});

// --- Past games: history rides on fantasy-play GET -------------------------

test('historyEntry maps a settled win row with its frozen picks', async () => {
  const { historyEntry } = await import('../netlify/functions/fantasy_play.mjs');
  const five = [...POOL].slice(0, 5);
  const row = {
    play_date: '2026-11-07',
    provisional_score: 58.5,
    final_score: 72.4,
    won: true,
    picks: five.map((p, i) => ({
      slot: ['V', 'G', 'B', 'D', 'W'][i], member_id: p.member_id,
      name: p.name, V: p.V, price: p.price,
    })),
  };
  const entry = historyEntry(row);
  assert.equal(entry.date, '2026-11-07');
  assert.equal(entry.final, 72.4);
  assert.equal(entry.won, true);
  assert.equal(entry.settled, true);
  assert.equal(entry.picks.length, 5);
  assert.equal(entry.picks[0].name, five[0].name);
  assert.equal(entry.picks[0].slot, 'V');
});

test('historyEntry marks an unsettled day pending with a null final', async () => {
  const { historyEntry } = await import('../netlify/functions/fantasy_play.mjs');
  const p = POOL[0];
  const entry = historyEntry({
    play_date: '2026-11-06', provisional_score: 61, final_score: null, won: null,
    picks: [{ slot: 'V', member_id: p.member_id, name: p.name, V: p.V, price: p.price }],
  });
  assert.equal(entry.final, null);
  assert.equal(entry.won, null);
  assert.equal(entry.settled, false);
  assert.equal(entry.provisional, 61);
});

test('historyEntry resolves a pick name from the frozen pool when the snapshot lacks it', async () => {
  const { historyEntry } = await import('../netlify/functions/fantasy_play.mjs');
  const p = POOL.find((x) => x.name === 'Freddie Mercury');
  const entry = historyEntry({
    play_date: '2026-11-05', provisional_score: 50, final_score: 40, won: false,
    picks: [{ slot: 'V', member_id: p.member_id, V: p.V, price: p.price }],
  });
  assert.equal(entry.picks[0].name, 'Freddie Mercury');
  assert.equal(historyEntry(null), null);
});

test('fantasy-play GET embeds history capped at five, newest first, before today only', () => {
  const body = src('netlify/functions/fantasy_play.mjs');
  assert.ok(body.includes('history: (historyRows || []).map(historyEntry).filter(Boolean)'));
  assert.match(body, /where user_id = \$\{me\.id\} and play_date < \$\{today\}\s*order by play_date desc\s*limit \$\{HISTORY_LIMIT\}/);
  assert.equal(HISTORY_LIMIT, 5, 'past games capped at the most recent five');
});

// --- Compact-pass wiring pins -----------------------------------------------

test('rules live behind a toggle popover; page lands on the game', () => {
  const page = src('fantasy/index.html');
  assert.ok(!page.includes('<section class="fantasy-rules">'), 'inline rules section must be gone');
  assert.ok(page.includes('id="rules-popover"'), 'rules popover must exist');
  assert.ok(page.includes('id="rules-open-btn"'), 'a Rules button must open the rules');
  assert.ok(page.includes('Draft five. Beat 69.'), 'one short line up top');
  assert.ok(!page.includes('fantasy-help-v1'), 'rules must not auto-open on arrival');
  assert.ok(page.includes('First come, first served'), 'exclusivity rule is stated');
  assert.ok(!page.includes('Crowd-split'), 'crowd-split copy is retired');
  assert.ok(page.includes('Ten wins makes Gold, 25 makes Platinum.'));
});

test('leaderboard pills are compact, not full-width 44px tabs', () => {
  const page = src('fantasy/index.html');
  const m = page.match(/\.fantasy-board-tab\{([^}]*)\}/);
  assert.ok(m, 'fantasy-board-tab CSS must exist');
  assert.match(m[1], /min-height:28px/);
  assert.ok(!m[1].includes('flex:1'), 'pills must not stretch full width');
});

test('mini pool cards tap open into the big gold-framed card', () => {
  const page = src('fantasy/index.html');
  assert.ok(page.includes('grid-template-columns:repeat(6,minmax(0,1fr))'), '6 across on desktop');
  assert.ok(page.includes('grid-template-columns:repeat(5,minmax(0,1fr))'), '5 across on a phone');
  assert.ok(page.includes('id="card-popover"'), 'opened card lives in a popover');
  assert.ok(page.includes('.open-card{'), 'big gold-framed card styles');
  const client = src('fantasy/fantasy-game.mjs');
  assert.ok(client.includes('function openCard(p)'), 'tap opens the card');
  assert.ok(client.includes('Unavailable — already picked'), 'taken card add button disabled with reason');
  assert.ok(client.includes('Already picked — off the board today'));
  assert.ok(client.includes('already picked'), 'pool header counts available vs picked');
});

test('past-games section exists and is hidden for signed-out visitors', () => {
  const page = src('fantasy/index.html');
  assert.ok(page.includes('id="fantasy-past-games" hidden'), 'past games start hidden');
  assert.ok(page.includes('id="past-games-list"'));
  const client = src('fantasy/fantasy-game.mjs');
  assert.ok(client.includes("if (!isSignedIn() || !Array.isArray(history))"), 'signed-out visitors see no history');
  assert.ok(client.includes('renderHistory(data.history)'), 'history renders from the fantasy-play GET');
});

// --- Overhaul wiring: exclusivity, taken ids, no reveal --------------------

test('fantasy-play GET returns taken member ids only, never whose lineup', () => {
  const body = src('netlify/functions/fantasy_play.mjs');
  assert.ok(body.includes('takenMemberIds: takenMemberIds(takenRows)'));
  assert.ok(body.includes('select slots from fantasy_lineups where play_date = ${today}'));
  assert.ok(!body.includes('yesterday'), 'no yesterday-winner reveal');
});

test('submit is race-safe: advisory lock then insert-if-not-taken, one transaction', async () => {
  const body = src('netlify/functions/fantasy_play.mjs');
  assert.ok(body.includes('pg_advisory_xact_lock'), 'per-day advisory lock');
  assert.ok(body.includes('sql.transaction([lock, insert])'), 'lock and insert in one transaction');
  assert.ok(body.includes('where not exists'), 'insert refuses a taken member');
  assert.ok(body.includes('jsonb_each_text(l.slots)'), 'overlap checked against slot values');
  assert.ok(body.includes("code: 'member_taken'"), 'clear taken error for the page');
  assert.ok(body.includes('already picked today — off the board'));
});

test('insertLineupExclusive runs lock before insert inside the transaction', async () => {
  const { insertLineupExclusive } = await import('../netlify/functions/fantasy_play.mjs');
  const calls = [];
  const sql = (strings, ...values) => {
    const text = strings.join('?');
    calls.push(text);
    return { text, values };
  };
  sql.transaction = async (queries) => {
    calls.push('TRANSACTION');
    return queries.map((q, i) => (i === 1 ? [{ id: 'row-1' }] : [{ locked: true }]));
  };
  const inserted = await insertLineupExclusive(sql, {
    userId: 'u1', today: '2026-12-22',
    slotsJson: { V: 'a' }, picksJson: [], capTotal: 50,
    scored: { valueSum: 10, connectionBonus: 0, pairs: [], provisional: 10 },
    pickIds: ['a', 'b', 'c', 'd', 'e'],
  });
  assert.equal(inserted[0].id, 'row-1');
  assert.ok(calls[0].includes('pg_advisory_xact_lock'), 'lock query built first');
  assert.ok(calls[1].includes('insert into fantasy_lineups'), 'insert query built second');
  assert.equal(calls[2], 'TRANSACTION');
});

test('settle scores without crowd-split and writes empty shares', () => {
  const body = src('netlify/functions/fantasy_settle.mjs');
  assert.ok(body.includes('finalScoreFor(picks)'), 'no shares passed to scoring');
  assert.ok(!body.includes('count / total'), 'no pick-share computation');
  assert.ok(body.includes("shares = '{}'::jsonb"));
});

test('page: today rows say Submitted, past games slice to five, guests stay clean', () => {
  const client = src('fantasy/fantasy-game.mjs');
  assert.ok(client.includes("sc.textContent = 'Submitted'"));
  assert.ok(client.includes('history.slice(0, 5)'), 'client also caps past games at five');
  assert.ok(client.includes('loadPublicBoards'), 'guests get public boards, no error state');
  assert.ok(!client.includes('yesterdayWinner'), 'no winner reveal on the page');
});

// --- Nightly settle against a real Postgres -------------------------------------
// Regression (2026-12-25, Scott Smith): the overhaul's crowd-split removal
// deleted the block that built `parsed` in settleFantasyDay, but the scoring
// step still read it — every day WITH a lineup threw ReferenceError and
// nothing settled, while zero-lineup days settled fine and hid it. These
// tests run a real lineup through settleFantasyDay end to end (the gap the
// overhaul tests left: finalScoreFor units + zero-lineup days only).

async function makeFantasySql() {
  const db = new PGlite();
  await db.exec(`
    create table users (id uuid primary key);
    create table fantasy_lineups (
      id uuid primary key,
      user_id uuid not null references users(id) on delete cascade,
      play_date text not null,
      slots jsonb not null,
      picks jsonb not null default '[]'::jsonb,
      price_total integer not null check (price_total between 0 and 100),
      value_sum numeric(8,2) not null,
      connection_bonus integer not null default 0 check (connection_bonus between 0 and 16),
      pairs jsonb not null default '[]'::jsonb,
      provisional_score numeric(8,2) not null,
      final_score numeric(8,2),
      won boolean,
      cpu_best_score numeric(8,2),
      tier text,
      wins_earned integer,
      shares jsonb not null default '{}'::jsonb,
      submitted_at timestamptz not null default now(),
      settled_at timestamptz,
      unique (user_id, play_date)
    );
    create table fantasy_drafts (
      id uuid primary key,
      user_id uuid not null references users(id) on delete cascade,
      play_date text not null,
      seat integer not null,
      status text not null default 'drafting',
      state jsonb not null,
      cpu_lineups jsonb,
      cpu_best_score numeric(8,2),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      unique (user_id, play_date)
    );
    create table fantasy_days (
      play_date text primary key,
      lineups integer not null default 0,
      settled_at timestamptz,
      settled_by text,
      shares jsonb not null default '{}'::jsonb,
      winner_user_id uuid references users(id) on delete set null,
      winner_score numeric(8,2),
      created_at timestamptz not null default now()
    );
  `);
  const sql = async (strings, ...values) => {
    const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), '');
    return (await db.query(text, values)).rows;
  };
  sql.db = db;
  return sql;
}

function slotsByName(names) {
  const byName = (n) => {
    const p = POOL.find((x) => x.name === n);
    assert.ok(p, `pool has ${n}`);
    return p.member_id;
  };
  return { V: byName(names[0]), G: byName(names[1]), B: byName(names[2]), D: byName(names[3]), W: byName(names[4]) };
}

// Queen-heavy: value 57.77 + capped +16 connection bonus = 73.77, $90 — a win.
// Cheapest five: 33.80 + 4 = 37.80, $50 — a loss.
const WINNING_SLOTS = () => slotsByName(
  ['Freddie Mercury', 'Brian May', 'John Deacon', 'Roger Taylor (Queen)', 'Lindsey Buckingham'],
);

// Insert a lineup exactly as fantasy_play stores it: slots {V..W: member_id},
// picks [{slot, member_id, name, V, price}], provisional from scoreLineup.
async function insertLineup(sql, { id, userId, date, slots, submittedAt }) {
  const check = validateSlots(slots);
  assert.equal(check.ok, true, check.error);
  const scored = scoreLineup(check.picks);
  const picksJson = check.picks.map(({ slot, player }) => ({
    slot, member_id: player.member_id, name: player.name, V: player.V, price: player.price,
  }));
  await sql`insert into users (id) values (${userId}) on conflict (id) do nothing`;
  await sql`
    insert into fantasy_lineups
      (id, user_id, play_date, slots, picks, price_total, value_sum,
       connection_bonus, pairs, provisional_score, submitted_at)
    values (${id}, ${userId}, ${date},
            ${JSON.stringify(slots)}::jsonb, ${JSON.stringify(picksJson)}::jsonb,
            ${check.capTotal}, ${scored.valueSum}, ${scored.connectionBonus},
            ${JSON.stringify(scored.pairs)}::jsonb, ${scored.provisional},
            ${submittedAt})
  `;
  return scored;
}

test('settleFantasyDay settles a day WITH lineups: final, won, settled_at, winner', async () => {
  const sql = await makeFantasySql();
  try {
    const winnerId = '11111111-1111-4111-8111-111111111111';
    const loserId = '22222222-2222-4222-8222-222222222222';
    const winLineupId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const loseLineupId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
    await insertLineup(sql, {
      id: winLineupId, userId: winnerId, date: '2026-12-24',
      slots: WINNING_SLOTS(), submittedAt: '2026-12-24T18:00:00Z',
    });
    await insertLineup(sql, {
      id: loseLineupId, userId: loserId, date: '2026-12-24',
      slots: sampleLineup(), submittedAt: '2026-12-24T19:00:00Z',
    });

    const summary = await settleFantasyDay(sql, '2026-12-24', { today: '2026-12-25' });
    assert.equal(summary.date, '2026-12-24');
    assert.equal(summary.lineups, 2);
    assert.equal(summary.wins, 1);
    assert.equal(summary.winner.userId, winnerId);
    assert.equal(summary.winner.score, 73.77);

    const rows = await sql`select * from fantasy_lineups order by submitted_at asc`;
    assert.equal(Number(rows[0].final_score), 73.77);
    assert.equal(rows[0].won, true);
    assert.ok(rows[0].settled_at, 'winner settled_at written');
    assert.deepEqual(rows[0].shares, {});
    assert.equal(Number(rows[1].final_score), 37.8);
    assert.equal(rows[1].won, false);
    assert.ok(rows[1].settled_at, 'loser settled_at written');

    const days = await sql`select * from fantasy_days where play_date = ${'2026-12-24'}`;
    assert.equal(days.length, 1);
    assert.equal(days[0].lineups, 2);
    assert.equal(days[0].winner_user_id, winnerId);
    assert.equal(Number(days[0].winner_score), 73.77);
    assert.ok(days[0].settled_at);

    // Idempotent: a re-run recomputes the same finals, never double-counts.
    await settleFantasyDay(sql, '2026-12-24', { today: '2026-12-25' });
    const again = await sql`select final_score, won from fantasy_lineups order by submitted_at asc`;
    assert.deepEqual(again.map((r) => [Number(r.final_score), r.won]), [[73.77, true], [37.8, false]]);
  } finally {
    await sql.db.close();
  }
});

test('settleFantasyDay refuses a pick outside the frozen pool, naming the lineup', async () => {
  const sql = await makeFantasySql();
  try {
    const userId = '33333333-3333-4333-8333-333333333333';
    const lineupId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
    const bogusId = '99999999-9999-4999-8999-999999999999';
    const slots = WINNING_SLOTS();
    await insertLineup(sql, {
      id: lineupId, userId, date: '2026-12-24', slots,
      submittedAt: '2026-12-24T18:00:00Z',
    });
    // Corrupt one stored pick to a member_id the pool has never heard of.
    const rows = await sql`select picks from fantasy_lineups where id = ${lineupId}`;
    const picks = rows[0].picks;
    picks[0] = { ...picks[0], member_id: bogusId };
    await sql`update fantasy_lineups set picks = ${JSON.stringify(picks)}::jsonb where id = ${lineupId}`;

    await assert.rejects(
      settleFantasyDay(sql, '2026-12-24', { today: '2026-12-25' }),
      new RegExp(`lineup ${lineupId}.*not in the frozen pool: ${bogusId}`),
    );
    // Nothing was written: never a silent 0, the day stays pending.
    const after = await sql`select final_score, won, settled_at from fantasy_lineups where id = ${lineupId}`;
    assert.equal(after[0].final_score, null);
    assert.equal(after[0].won, null);
    assert.equal(after[0].settled_at, null);
    const days = await sql`select * from fantasy_days`;
    assert.equal(days.length, 0);
  } finally {
    await sql.db.close();
  }
});

test('catch-up settles an older unsettled day and yesterday, oldest first, never today', async () => {
  const sql = await makeFantasySql();
  try {
    // Scott's case, generalized: a Dec 24 band still pending on the
    // Dec 25 run, plus an even older missed day. Today's band must
    // stay pending — the day is not over.
    await insertLineup(sql, {
      id: 'dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      userId: '44444444-4444-4444-8444-444444444444',
      date: '2026-12-20', slots: sampleLineup(), submittedAt: '2026-12-20T18:00:00Z',
    });
    await insertLineup(sql, {
      id: 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee',
      userId: '55555555-5555-4555-8555-555555555555',
      date: '2026-12-24', slots: WINNING_SLOTS(), submittedAt: '2026-12-24T18:00:00Z',
    });
    await insertLineup(sql, {
      id: 'ffffffff-ffff-4fff-8fff-ffffffffffff',
      userId: '66666666-6666-4666-8666-666666666666',
      date: '2026-12-25', slots: sampleLineup(), submittedAt: '2026-12-25T18:00:00Z',
    });

    const summary = await settleFantasyCatchUp(sql, { today: '2026-12-25' });
    assert.deepEqual(summary.failures, []);
    assert.deepEqual(summary.settled.map((s) => s.date), ['2026-12-20', '2026-12-24']);

    const rows = await sql`
      select play_date, final_score, won, settled_at from fantasy_lineups order by play_date asc
    `;
    assert.equal(Number(rows[0].final_score), 37.8);
    assert.equal(rows[0].won, false);
    assert.ok(rows[0].settled_at, 'older missed day settled');
    assert.equal(Number(rows[1].final_score), 73.77);
    assert.equal(rows[1].won, true);
    assert.ok(rows[1].settled_at, "yesterday's pending band settled");
    assert.equal(rows[2].final_score, null, 'today never settles early');
    assert.equal(rows[2].settled_at, null);

    const days = await sql`select play_date, winner_score from fantasy_days order by play_date asc`;
    assert.deepEqual(days.map((d) => d.play_date), ['2026-12-20', '2026-12-24']);
    assert.equal(Number(days[1].winner_score), 73.77);
  } finally {
    await sql.db.close();
  }
});

test('catch-up reports a bad day but still settles the rest, incl. a zero-lineup yesterday', async () => {
  const sql = await makeFantasySql();
  try {
    const badLineupId = '12121212-1212-4121-8121-121212121212';
    await insertLineup(sql, {
      id: badLineupId,
      userId: '77777777-7777-4777-8777-777777777777',
      date: '2026-12-20', slots: WINNING_SLOTS(), submittedAt: '2026-12-20T18:00:00Z',
    });
    const rows = await sql`select picks from fantasy_lineups where id = ${badLineupId}`;
    const picks = rows[0].picks;
    picks[2] = { ...picks[2], member_id: '99999999-9999-4999-8999-999999999999' };
    await sql`update fantasy_lineups set picks = ${JSON.stringify(picks)}::jsonb where id = ${badLineupId}`;

    // Yesterday (2026-12-24) has zero lineups: it must still get its
    // fantasy_days audit row, and the bad older day must not block it.
    const summary = await settleFantasyCatchUp(sql, { today: '2026-12-25' });
    assert.deepEqual(summary.settled.map((s) => s.date), ['2026-12-24']);
    assert.equal(summary.settled[0].lineups, 0);
    assert.equal(summary.failures.length, 1);
    assert.equal(summary.failures[0].date, '2026-12-20');
    assert.match(summary.failures[0].error, new RegExp(`lineup ${badLineupId}`));

    const days = await sql`select play_date, lineups, winner_user_id from fantasy_days`;
    assert.equal(days.length, 1);
    assert.equal(days[0].play_date, '2026-12-24');
    assert.equal(days[0].lineups, 0);
    assert.equal(days[0].winner_user_id, null);
    const bad = await sql`select settled_at from fantasy_lineups where id = ${badLineupId}`;
    assert.equal(bad[0].settled_at, null, 'bad day stays pending for a human, not silently scored');
  } finally {
    await sql.db.close();
  }
});
