// Fantasy CPU draft tests (Aaron, 2026-12-28).
//
// Locked design: live turn-by-turn draft vs three CPUs (value /
// connection / star), snake order, player seat rotates by date,
// CPU picks off the player's board inside the draft only. Two
// prizes: beat Gold 69 = 1 win; beat Gold and the best CPU = 2.
//
// Tuning reference (sim 2026-12-28, 4,000 drafts, connection-hunter
// player): beat Gold 64.7%, beat best CPU + Gold 30.9%, best-CPU
// median 74.2. The distribution test below is a wide-band guard,
// not the tuning sim itself.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { PGlite } from '@electric-sql/pglite';

import {
  seatForDate,
  draftersForDate,
  pickOrder,
  createDraft,
  applyPlayerPick,
  applyPlayerRescue,
  hasLegalPick,
  minCompletionCost,
  availablePlayers,
  cpuResults,
  cpuBestScore,
  tierForScore,
  publicDraft,
} from '../netlify/functions/_fantasy_cpu.mjs';
import { POOL, poolPlayer } from '../netlify/functions/_fantasy_pool.mjs';
import { SLOTS, validateSlots, scoreLineup } from '../netlify/functions/_fantasy.mjs';
import { settleFantasyDay, settleFantasyCatchUp } from '../netlify/functions/fantasy_settle.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = (p) => readFileSync(join(__dirname, '..', p), 'utf8');
const byName = (n) => POOL.find((p) => p.name === n);

// Passive hero: cheapest legal pick each turn. Completes any draft
// the CPUs leave legal, which is the point — CPUs must never strand
// themselves or the player.
function playOut(state, heroPick) {
  let guard = 0;
  while (state.status === 'drafting' && guard++ < 30) {
    const choice = heroPick(state);
    if (!choice) {
      const rescue = applyPlayerRescue(state);
      assert.equal(rescue.ok, true, rescue.error);
      continue;
    }
    const r = applyPlayerPick(state, choice.slot, choice.player.member_id);
    assert.equal(r.ok, true, r.error);
  }
  assert.equal(state.status, 'complete');
  return state;
}

function cheapestHero(state) {
  const available = availablePlayers(state);
  const open = SLOTS.filter((s) => !state.picks.player[s]);
  const ranked = [];
  for (const slot of open) {
    for (const player of available) {
      if (slot !== 'W' && !player.eligible.includes(slot)) continue;
      ranked.push({ slot, player });
    }
  }
  ranked.sort((a, b) => a.player.price - b.player.price);
  for (const c of ranked) {
    const trial = JSON.parse(JSON.stringify(state));
    if (applyPlayerPick(trial, c.slot, c.player.member_id).ok) return c;
  }
  return null;
}

test('seat rotates by date, same for everyone that day', () => {
  const seats = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']
    .map(seatForDate);
  assert.equal(new Set(seats).size, 4, 'four straight days, four seats');
  assert.equal(seatForDate('2026-12-28'), seatForDate('2026-12-28'));
  const drafters = draftersForDate('2026-12-28');
  assert.equal(drafters.length, 4);
  assert.deepEqual(
    drafters.filter((d) => d.id !== 'player').map((d) => d.personality),
    ['value', 'connection', 'star'],
  );
});

test('pick order snakes: 20 picks, five per drafter, rounds flip', () => {
  const order = pickOrder('2026-12-29');
  assert.equal(order.length, 20);
  for (const id of ['player', 'cpu-value', 'cpu-connection', 'cpu-star']) {
    assert.equal(order.filter((x) => x === id).length, 5, id);
  }
  assert.deepEqual(order.slice(4, 8), [...order.slice(0, 4)].reverse());
  assert.deepEqual(order.slice(8, 12), order.slice(0, 4));
});

test('CPUs ahead of the player seat pick at draft start; unavailable excluded', () => {
  // Find a date where the player is not first.
  const date = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']
    .find((d) => seatForDate(d) > 0);
  const schmit = byName('Timothy B. Schmit');
  const state = createDraft(date, [schmit.member_id]);
  assert.equal(state.log.length, seatForDate(date), 'CPUs before the seat have picked');
  assert.equal(state.order[state.turn], 'player');
  assert.ok(!state.log.some((e) => e.member_id === schmit.member_id),
    'a real submitted pick is off the board for CPUs too');
});

test('a full draft completes legal for all four drafters, 20 distinct musicians', () => {
  for (const date of ['2026-12-28', '2027-01-05', '2027-02-14', '2027-03-01']) {
    const state = playOut(createDraft(date, []), cheapestHero);
    const all = [];
    for (const d of state.drafters) {
      const check = validateSlots(state.picks[d.id]);
      assert.equal(check.ok, true, `${date} ${d.id}: ${check.error}`);
      all.push(...Object.values(state.picks[d.id]));
    }
    assert.equal(new Set(all).size, 20, `${date}: exclusivity inside the draft`);
  }
});

test('same date and same player picks replay identical CPU picks', () => {
  const a = playOut(createDraft('2027-01-10', []), cheapestHero);
  const b = playOut(createDraft('2027-01-10', []), cheapestHero);
  assert.deepEqual(a.log, b.log);
  assert.equal(cpuBestScore(a), cpuBestScore(b));
});

test('player pick validation: CPU-taken, ineligible, filled slot, cap trap', () => {
  const date = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31']
    .find((d) => seatForDate(d) > 0);
  const state = createDraft(date, []);
  const cpuPickEntry = state.log[0];
  const taken = applyPlayerPick(state, 'W', cpuPickEntry.member_id);
  assert.equal(taken.ok, false);
  assert.match(taken.error, /already drafted/);

  const vocalistOnly = POOL.find((p) => p.eligible.length === 1 && p.eligible[0] === 'V'
    && !state.log.some((e) => e.member_id === p.member_id));
  const ineligible = applyPlayerPick(state, 'G', vocalistOnly.member_id);
  assert.equal(ineligible.ok, false);
  assert.match(ineligible.error, /cannot fill/);

  // Cap trap: hand the player four expensive picks, then a fifth
  // that cannot fit must refuse with the legal-completion message.
  const trap = createDraft('2027-01-10', []);
  trap.picks.player = {
    V: byName('Chris Cornell').member_id, // $45
    G: byName('Mike McCready').member_id, // $50
    B: null, D: null, W: null,
  };
  trap.turn = trap.order.indexOf('player');
  const bass = POOL.filter((p) => p.eligible.includes('B'))
    .sort((a, b) => b.price - a.price)[0];
  const refused = applyPlayerPick(trap, 'B', bass.member_id);
  assert.equal(refused.ok, false);
  assert.match(refused.error, /no legal way/);
});

test('minCompletionCost finds the cheapest legal fill or Infinity', () => {
  assert.equal(minCompletionCost([], POOL), 0);
  const bassOnly = minCompletionCost(['B'], POOL);
  assert.equal(bassOnly, 10, 'John Deacon $10');
  assert.equal(minCompletionCost(['B'], []), Infinity);
  const two = minCompletionCost(['B', 'D'], POOL);
  assert.ok(two >= 20 && two <= 30, `distinct cheap fill, got ${two}`);
});

test('dead-end rescue swaps the priciest pick, only when no legal pick exists', () => {
  const state = createDraft('2027-01-10', []);
  // Not dead-ended yet: rescue refuses, drafted picks lock.
  assert.equal(applyPlayerRescue(state).ok, false);
  // Strand the player: $95 spent, drums open, cheapest drummer $10.
  state.picks.player = {
    V: byName('Chris Cornell').member_id, // $45
    G: byName('Stone Gossard').member_id, // $45
    B: byName('John Deacon').member_id, // $10 -> $100, D+W open
    D: null,
    W: byName('Lindsey Buckingham').member_id, // $10 -> over, fix below
  };
  state.picks.player.W = null;
  state.picks.player.B = byName('Geddy Lee').member_id; // $15: total $105? no: 45+45+15=105
  state.picks.player.G = byName('Jimmy Page').member_id; // $40: total 45+40+15=100, D+W open, $0 left
  state.turn = state.order.indexOf('player');
  state.status = 'drafting';
  assert.equal(hasLegalPick(state, 'player'), false);
  const rescue = applyPlayerRescue(state);
  assert.equal(rescue.ok, true, rescue.error);
  assert.equal(hasLegalPick(state, 'player'), true);
});

test('two prizes: Gold 1 win, Gold + best CPU 2, CPU under 69 still needs Gold', () => {
  assert.deepEqual(tierForScore(70, 68), { tier: 'cpu', winsEarned: 2, gold: true, beatCpus: true });
  assert.equal(tierForScore(75, 74).tier, 'cpu');
  assert.equal(tierForScore(75, 74).winsEarned, 2);
  assert.equal(tierForScore(70, 74).tier, 'gold');
  assert.equal(tierForScore(68, 60).tier, null, 'beating weak CPUs without Gold pays nothing');
  assert.equal(tierForScore(69, 60).winsEarned, 0, 'exactly 69 does not beat Gold');
  assert.equal(tierForScore(70, null).tier, 'gold', 'pre-CPU lineups settle as before');
});

test('publicDraft hides CPU scores until submit', () => {
  const state = playOut(createDraft('2027-01-10', []), cheapestHero);
  const view = publicDraft(state);
  assert.equal(view.status, 'complete');
  assert.ok(!JSON.stringify(view).includes('"score"'), 'no CPU score in the draft view');
  assert.equal(view.drafters.length, 4);
  const results = cpuResults(state);
  assert.equal(results.length, 3);
  assert.ok(results[0].score >= results[1].score && results[1].score >= results[2].score);
});

test('best-CPU distribution sits in the tuned band (wide guard)', () => {
  const bests = [];
  for (let i = 0; i < 160; i++) {
    const date = new Date(Date.UTC(2027, 0, 1 + i)).toISOString().slice(0, 10);
    const state = playOut(createDraft(date, []), cheapestHero);
    bests.push(cpuBestScore(state));
  }
  const sorted = [...bests].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  assert.ok(median >= 70 && median <= 78, `best-CPU median ${median} (tuned 74.2)`);
});

test('migration v2 is idempotent and ordered before the functions that need it', () => {
  const sql = src('sql/fantasy-migration-v2.sql');
  assert.ok(sql.includes('create table if not exists fantasy_drafts'));
  assert.ok(sql.includes('unique (user_id, play_date)'));
  assert.ok(sql.includes('add column if not exists cpu_best_score'));
  assert.ok(sql.includes('add column if not exists tier'));
  assert.ok(sql.includes('add column if not exists wins_earned'));
  assert.ok(sql.includes('RUN THIS FIRST'));
});

test('wiring: draft panel, two-prize rules, submit requires the drafted band', () => {
  const page = src('fantasy/index.html');
  assert.ok(page.includes('id="draft-panel"'));
  assert.ok(page.includes('Draft against three CPUs'));
  assert.ok(page.includes('Two prizes'));
  assert.ok(page.includes('grid-template-columns:repeat(4,minmax(0,1fr))'),
    'drafter chips use minmax(0,1fr) — grid blowout rule');
  const client = src('fantasy/fantasy-game.mjs');
  assert.ok(client.includes("action: 'start'"));
  assert.ok(client.includes("action: 'pick'"));
  assert.ok(client.includes('revealCpuPicks'));
  assert.ok(client.includes('BEAT CPUS'));
  const fn = src('netlify/functions/fantasy_play.mjs');
  assert.ok(fn.includes("code: 'draft_incomplete'"));
  assert.ok(fn.includes('that band is not the band you drafted'));
  assert.ok(fn.includes('cpuResult: result'));
  const settle = src('netlify/functions/fantasy_settle.mjs');
  assert.ok(settle.includes('tierForScore(result.final, cpuBest)'));
  assert.ok(settle.includes('wins_earned = ${winsEarned}'));
});

// --- Real Postgres: migrations v1+v2, settle with tier, catch-up -------------
async function makeSql() {
  const db = new PGlite();
  await db.exec(`
    create table users (id uuid primary key);
  `);
  // The exact files Aaron runs in Neon, twice each: idempotent.
  for (let i = 0; i < 2; i++) {
    // PGlite has no pgcrypto extension; gen_random_uuid() is core
    // Postgres, so strip only that line — everything else runs
    // exactly as Aaron pastes it into Neon.
    await db.exec(src('sql/fantasy-migration-v1.sql')
      .replace('create extension if not exists pgcrypto;', ''));
    await db.exec(src('sql/fantasy-migration-v2.sql')
      .replace('create extension if not exists pgcrypto;', ''));
  }
  const sql = async (strings, ...values) => {
    const text = strings.reduce((acc, s, i) => acc + s + (i < values.length ? `$${i + 1}` : ''), '');
    return (await db.query(text, values)).rows;
  };
  sql.db = db;
  return sql;
}

async function insertLineupWithDraft(sql, { userId, date, slots, cpuBest }) {
  const check = validateSlots(slots);
  assert.equal(check.ok, true, check.error);
  const scored = scoreLineup(check.picks);
  const picksJson = check.picks.map(({ slot, player }) => ({
    slot, member_id: player.member_id, name: player.name, V: player.V, price: player.price,
  }));
  await sql`insert into users (id) values (${userId}) on conflict (id) do nothing`;
  await sql`
    insert into fantasy_lineups
      (user_id, play_date, slots, picks, price_total, value_sum,
       connection_bonus, pairs, provisional_score)
    values (${userId}, ${date}, ${JSON.stringify(slots)}::jsonb,
            ${JSON.stringify(picksJson)}::jsonb, ${check.capTotal},
            ${scored.valueSum}, ${scored.connectionBonus},
            ${JSON.stringify(scored.pairs)}::jsonb, ${scored.provisional})
  `;
  if (cpuBest != null) {
    await sql`
      insert into fantasy_drafts (user_id, play_date, seat, status, state, cpu_best_score)
      values (${userId}, ${date}, 0, 'complete', '{}'::jsonb, ${cpuBest})
    `;
  }
  return scored.provisional;
}

const QUEEN = () => ({
  V: byName('Freddie Mercury').member_id,
  G: byName('Brian May').member_id,
  B: byName('John Deacon').member_id,
  D: byName('Roger Taylor (Queen)').member_id,
  W: byName('Lindsey Buckingham').member_id,
}); // 73.77, a Gold win

test('settle writes tier and wins_earned from the stored draft (PGlite)', async () => {
  const sql = await makeSql();
  try {
    const cpuWinner = '11111111-1111-4111-8111-111111111111';
    const goldOnly = '22222222-2222-4222-8222-222222222222';
    const score = await insertLineupWithDraft(sql,
      { userId: cpuWinner, date: '2026-12-28', slots: QUEEN(), cpuBest: 70 });
    await insertLineupWithDraft(sql,
      { userId: goldOnly, date: '2026-12-28', slots: QUEEN(), cpuBest: 80 });
    assert.ok(score > 69 && score < 80, `fixture score ${score}`);
    const summary = await settleFantasyDay(sql, '2026-12-28', { today: '2026-12-29' });
    assert.equal(summary.lineups, 2);
    const rows = await sql`
      select user_id, won, tier, wins_earned, cpu_best_score
        from fantasy_lineups order by user_id
    `;
    assert.equal(rows[0].tier, 'cpu');
    assert.equal(Number(rows[0].wins_earned), 2);
    assert.equal(Number(rows[0].cpu_best_score), 70);
    assert.equal(rows[1].tier, 'gold');
    assert.equal(Number(rows[1].wins_earned), 1);
    // Re-settle is idempotent: same tier, no double-counted wins.
    await settleFantasyDay(sql, '2026-12-28', { today: '2026-12-29' });
    const again = await sql`select sum(wins_earned) as total from fantasy_lineups`;
    assert.equal(Number(again[0].total), 3);
  } finally {
    await sql.db.close();
  }
});

test('catch-up still self-heals an older unsettled CPU day (PGlite)', async () => {
  const sql = await makeSql();
  try {
    const user = '33333333-3333-4333-8333-333333333333';
    await insertLineupWithDraft(sql,
      { userId: user, date: '2026-12-26', slots: QUEEN(), cpuBest: 70 });
    const summary = await settleFantasyCatchUp(sql, { today: '2026-12-29' });
    assert.equal(summary.failures.length, 0);
    const rows = await sql`
      select tier, wins_earned, settled_at from fantasy_lineups where user_id = ${user}
    `;
    assert.equal(rows[0].tier, 'cpu');
    assert.equal(Number(rows[0].wins_earned), 2);
    assert.ok(rows[0].settled_at);
  } finally {
    await sql.db.close();
  }
});
