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

import { DB_URL_ENV } from '../netlify/functions/_db.mjs';
import fantasyPlay from '../netlify/functions/fantasy_play.mjs';
import fantasyLeaderboard from '../netlify/functions/fantasy_leaderboard.mjs';
import fantasySettleTrigger from '../netlify/functions/fantasy_settle_trigger.mjs';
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
