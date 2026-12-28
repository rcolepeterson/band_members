// Fantasy Band Game — CPU draft (Aaron, 2026-12-28).
//
// Live turn-by-turn draft against three CPUs so the day feels like a
// real match: the player picks one open slot, the CPUs pick between
// turns, and CPU picks come off the player's board (exclusivity inside
// this draft only — CPU picks never block another real player).
// Pick order snakes; the player's seat rotates by date (same seat for
// everyone that day, so days stay comparable).
//
// Two prizes (Aaron, locked 2026-12-28): beat the Gold line 69, and
// the top tier — beat the best CPU's actual score (and Gold). CPU
// personalities: value drafter, connection hunter (Scott-style band
// cores), star chaser. Seeded by date: the day's CPUs are consistent,
// their picks adapt to who is still on the board.
//
// Pure logic, no DB access — fantasy_play.mjs stores the draft state
// this module produces. Deterministic noise (hash of date + drafter +
// turn + musician) means a resumed draft replays identically and no
// RNG state has to be stored.
//
// Tuning (sim 2026-12-28, 4,000 drafts vs a connection-hunter
// player with human noise): beat Gold 64.7%, beat best CPU + Gold
// 30.9%, best-CPU median 74.2 — Aaron's 69+5 instinct. Connection
// CPU is the boss (median 73.9); value/star medians ~66.

import { POOL, poolPlayer } from './_fantasy_pool.mjs';
import { GOLD_LINE, SALARY_CAP, SLOTS, scoreLineup, round2 } from './_fantasy.mjs';

export const CPU_PERSONALITIES = [
  { id: 'value', name: 'Value', blurb: 'points per dollar, no sentiment' },
  { id: 'connection', name: 'Connection', blurb: 'builds band cores, Scott-style' },
  { id: 'star', name: 'Star', blurb: 'biggest names the cap allows' },
];

// Noise per personality (lognormal sigma). Connection runs tighter
// than the human model (0.25 in the Dec 27 sim) so best-of-three is a
// real target; value/star keep human-level noise.
const NOISE = { value: 0.22, connection: 0.10, star: 0.22 };

// Connectivity: how many other pool members share a band with each
// player — the connection hunter's taste for future pairs.
const CONNECTIVITY = new Map();
for (const p of POOL) {
  let n = 0;
  for (const q of POOL) {
    if (q.member_id === p.member_id) continue;
    if ((p.all_bands || []).some((b) => (q.all_bands || []).includes(b))) n += 1;
  }
  CONNECTIVITY.set(p.member_id, n);
}

// --- deterministic noise -----------------------------------------------------
// FNV-1a hash -> uniform -> Box-Muller gaussian. Same inputs, same
// noise, on every server and every resume.
function hashString(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

function gaussian(seed) {
  const u1 = (hashString(`${seed}|a`) + 1) / 4294967297;
  const u2 = (hashString(`${seed}|b`) + 1) / 4294967297;
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

function noiseFor(date, drafterId, turn, memberId, sigma) {
  return Math.exp(sigma * gaussian(`${date}|${drafterId}|${turn}|${memberId}`));
}

// --- seats and order -----------------------------------------------------------
// Player seat rotates by date: day-number mod 4, same for everyone
// that day. CPUs take the other seats in personality order.
export function seatForDate(date) {
  const day = Math.floor(Date.parse(`${date}T12:00:00Z`) / 86400000);
  return ((day % 4) + 4) % 4;
}

// Drafters in seat order: [{ id: 'player' } | { id, personality, name }].
export function draftersForDate(date) {
  const seat = seatForDate(date);
  const drafters = [];
  let cpu = 0;
  for (let s = 0; s < 4; s++) {
    if (s === seat) {
      drafters.push({ id: 'player', name: 'You', seat: s });
    } else {
      const p = CPU_PERSONALITIES[cpu++];
      drafters.push({ id: `cpu-${p.id}`, personality: p.id, name: `CPU · ${p.name}`, seat: s });
    }
  }
  return drafters;
}

// Snake order over 5 rounds: round 0 seats 0-3, round 1 seats 3-0, ...
// Returns drafter ids in pick order (20 picks).
export function pickOrder(date) {
  const drafters = draftersForDate(date);
  const order = [];
  for (let round = 0; round < 5; round++) {
    const seats = round % 2 === 0 ? [0, 1, 2, 3] : [3, 2, 1, 0];
    for (const s of seats) order.push(drafters[s].id);
  }
  return order;
}

// --- feasibility ---------------------------------------------------------------
// Cheapest legal completion cost for `openSlots` from `available`
// (pool players), distinct musicians. Exact via DP over slot subsets
// on the cheapest candidates per slot (an optimal fill never needs
// worse than the 5th-cheapest eligible for a slot — at most 4 cheaper
// ones can be taken by the other slots; 8 kept for margin).
// Returns Infinity when no legal completion exists.
export function minCompletionCost(openSlots, available) {
  if (!openSlots.length) return 0;
  const candById = new Map();
  for (const slot of openSlots) {
    const eligible = available
      .filter((p) => slot === 'W' || p.eligible.includes(slot))
      .sort((a, b) => a.price - b.price)
      .slice(0, 8);
    if (!eligible.length) return Infinity;
    for (const p of eligible) candById.set(p.member_id, p);
  }
  const cands = [...candById.values()];
  const full = (1 << openSlots.length) - 1;
  let dp = new Array(full + 1).fill(Infinity);
  dp[0] = 0;
  for (const p of cands) {
    const next = [...dp];
    for (let mask = 0; mask <= full; mask++) {
      if (dp[mask] === Infinity) continue;
      for (let i = 0; i < openSlots.length; i++) {
        if (mask & (1 << i)) continue;
        const slot = openSlots[i];
        if (slot !== 'W' && !p.eligible.includes(slot)) continue;
        const m2 = mask | (1 << i);
        next[m2] = Math.min(next[m2], dp[mask] + p.price);
      }
    }
    dp = next;
  }
  return dp[full];
}

// --- draft state -----------------------------------------------------------------
// state: {
//   date, seat, drafters, order, turn (index into order),
//   unavailable: [member_id]  // real submitted lineups at draft start
//   picks: { drafterId: { V: id|null, G, B, D, W } },
//   log: [{ turn, drafter, slot, member_id, name, price }],
//   status: 'drafting' | 'complete',
// }
export function createDraft(date, unavailableIds = []) {
  const drafters = draftersForDate(date);
  const picks = {};
  for (const d of drafters) picks[d.id] = { V: null, G: null, B: null, D: null, W: null };
  const state = {
    date,
    seat: seatForDate(date),
    drafters,
    order: pickOrder(date),
    turn: 0,
    unavailable: [...new Set(unavailableIds)],
    picks,
    log: [],
    status: 'drafting',
  };
  return advanceCpus(state);
}

export function draftedIds(state) {
  const ids = new Set();
  for (const slots of Object.values(state.picks)) {
    for (const id of Object.values(slots)) if (id) ids.add(id);
  }
  return ids;
}

export function availablePlayers(state) {
  const gone = draftedIds(state);
  for (const id of state.unavailable) gone.add(id);
  return POOL.filter((p) => !gone.has(p.member_id));
}

function spentBy(state, drafterId) {
  return SLOTS.reduce((sum, s) => {
    const id = state.picks[drafterId][s];
    return sum + (id ? poolPlayer(id).price : 0);
  }, 0);
}

function openSlotsOf(state, drafterId) {
  return SLOTS.filter((s) => !state.picks[drafterId][s]);
}

// Would drafting `player` into `slot` leave drafter able to complete
// a legal lineup under the cap? (The cap trap: never strand a slot.)
// CPUs use a stressed check: other drafters will take cheap fillers
// before this drafter picks again, so the cheapest eligible players
// for the remaining slots are assumed gone. Without it a CPU can
// strand its last slot (cheap guitarists are scarce: three at $15
// or less in the whole pool). The player gets the exact check —
// star picks stay legal — plus a rescue swap if they strand anyway.
export function pickKeepsLegal(state, drafterId, slot, player, { stress = 0 } = {}) {
  const remaining = openSlotsOf(state, drafterId).filter((s) => s !== slot);
  const budget = SALARY_CAP - spentBy(state, drafterId) - player.price;
  if (budget < 0) return false;
  if (!remaining.length) return true;
  let rest = availablePlayers(state).filter((p) => p.member_id !== player.member_id);
  if (stress > 0) {
    const assumedGone = new Set();
    for (const s of remaining) {
      rest
        .filter((p) => s === 'W' || p.eligible.includes(s))
        .sort((a, b) => a.price - b.price)
        .slice(0, stress)
        .forEach((p) => assumedGone.add(p.member_id));
    }
    rest = rest.filter((p) => !assumedGone.has(p.member_id));
  }
  return minCompletionCost(remaining, rest) <= budget;
}

function utility(state, drafter, slot, player) {
  const mine = SLOTS.map((s) => state.picks[drafter.id][s])
    .filter(Boolean)
    .map((id) => poolPlayer(id));
  const newPairs = mine.filter((m) =>
    (m.all_bands || []).some((b) => (player.all_bands || []).includes(b))).length;
  let u;
  if (drafter.personality === 'value') {
    u = player.V / player.price ** 0.65;
  } else if (drafter.personality === 'connection') {
    u = (player.V + 4 * newPairs + 0.35 * Math.min(CONNECTIVITY.get(player.member_id) || 0, 12))
      / player.price ** 0.8;
  } else { // star
    u = player.V ** 1.3 / player.price ** 0.35;
  }
  // Budget pacing: penalize picks above a fair share of what's left,
  // so the cap gets spent across five slots instead of blown early.
  const slotsLeft = openSlotsOf(state, drafter.id).length;
  const fair = (SALARY_CAP - spentBy(state, drafter.id)) / Math.max(slotsLeft, 1);
  const pacing = drafter.personality === 'star' ? 0.6 : 1.2;
  if (player.price > fair) u *= (fair / player.price) ** pacing;
  return u * noiseFor(state.date, drafter.id, state.turn, player.member_id, NOISE[drafter.personality]);
}

// One CPU pick: best utility over every open slot x available player
// that keeps a legal completion possible. Deterministic.
export function cpuPick(state, drafter) {
  const available = availablePlayers(state);
  const remainingAfter = openSlotsOf(state, drafter.id).length - 1;
  const stress = remainingAfter <= 2 ? 2 : 1;
  // Rank by utility first, then legality-check in order: the best
  // legal pick is the first that passes, and the expensive
  // feasibility DP only runs until then.
  const ranked = [];
  for (const slot of openSlotsOf(state, drafter.id)) {
    for (const player of available) {
      if (slot !== 'W' && !player.eligible.includes(slot)) continue;
      ranked.push({ slot, player, u: utility(state, drafter, slot, player) });
    }
  }
  ranked.sort((a, b) => b.u - a.u);
  for (const choice of ranked) {
    if (pickKeepsLegal(state, drafter.id, choice.slot, choice.player, { stress })) {
      return choice;
    }
  }
  return null; // dead end — caller rescues
}

// Any legal pick at all for this drafter right now?
export function hasLegalPick(state, drafterId) {
  const available = availablePlayers(state);
  for (const slot of openSlotsOf(state, drafterId)) {
    for (const player of available) {
      if (slot !== 'W' && !player.eligible.includes(slot)) continue;
      if (pickKeepsLegal(state, drafterId, slot, player)) return true;
    }
  }
  return false;
}

// Dead-end rescue (should be rare with stressed feasibility): swap
// the most expensive drafted pick for the cheapest legal replacement
// in that slot, freeing budget to fill the open slot this same turn.
// Two changes, one turn, both logged. Returns the open-slot choice.
function cpuRescue(state, drafter) {
  const filled = SLOTS.filter((s) => state.picks[drafter.id][s])
    .sort((a, b) => poolPlayer(state.picks[drafter.id][b]).price
      - poolPlayer(state.picks[drafter.id][a]).price);
  for (const dropSlot of filled) {
    const dropped = poolPlayer(state.picks[drafter.id][dropSlot]);
    const replacements = availablePlayers(state)
      .filter((p) => dropSlot === 'W' || p.eligible.includes(dropSlot))
      .filter((p) => p.price < dropped.price)
      .sort((a, b) => b.V - a.V);
    for (const replacement of replacements) {
      state.picks[drafter.id][dropSlot] = replacement.member_id;
      const choice = cpuPick(state, drafter);
      if (choice && choice.player.member_id !== replacement.member_id) {
        state.log.push({
          turn: state.turn, drafter: drafter.id, slot: dropSlot,
          member_id: replacement.member_id, name: replacement.name,
          price: replacement.price, swapFor: dropped.member_id,
        });
        return choice;
      }
      state.picks[drafter.id][dropSlot] = dropped.member_id;
    }
  }
  return null;
}

// Player dead-end rescue: same swap, on request, without consuming
// the turn. Only available when no legal pick exists — drafted
// picks otherwise lock. Returns { ok, swapped } or { ok: false }.
export function applyPlayerRescue(state) {
  if (state.status !== 'drafting' || state.order[state.turn] !== 'player') {
    return { ok: false, error: 'it is not your pick' };
  }
  if (hasLegalPick(state, 'player')) {
    return { ok: false, error: 'you still have a legal pick — drafted picks lock' };
  }
  const filled = SLOTS.filter((s) => state.picks.player[s])
    .sort((a, b) => poolPlayer(state.picks.player[b]).price
      - poolPlayer(state.picks.player[a]).price);
  for (const dropSlot of filled) {
    const dropped = poolPlayer(state.picks.player[dropSlot]);
    const replacements = availablePlayers(state)
      .filter((p) => dropSlot === 'W' || p.eligible.includes(dropSlot))
      .filter((p) => p.price < dropped.price)
      .sort((a, b) => b.V - a.V);
    for (const replacement of replacements) {
      state.picks.player[dropSlot] = replacement.member_id;
      if (hasLegalPick(state, 'player')) {
        const entry = {
          turn: state.turn, drafter: 'player', slot: dropSlot,
          member_id: replacement.member_id, name: replacement.name,
          price: replacement.price, swapFor: dropped.member_id,
        };
        state.log.push(entry);
        return { ok: true, state, swapped: entry };
      }
      state.picks.player[dropSlot] = dropped.member_id;
    }
  }
  return { ok: false, error: 'no swap can save this draft' };
}

function applyPick(state, drafterId, slot, player) {
  state.picks[drafterId][slot] = player.member_id;
  state.log.push({
    turn: state.turn,
    drafter: drafterId,
    slot,
    member_id: player.member_id,
    name: player.name,
    price: player.price,
  });
  state.turn += 1;
  if (state.turn >= state.order.length) state.status = 'complete';
}

// Run CPU turns until the player's turn or the draft ends. Mutates
// and returns state (callers persist it whole).
export function advanceCpus(state) {
  while (state.status === 'drafting') {
    const drafterId = state.order[state.turn];
    if (drafterId === 'player') break;
    const drafter = state.drafters.find((d) => d.id === drafterId);
    let choice = cpuPick(state, drafter);
    if (!choice) choice = cpuRescue(state, drafter);
    if (!choice) { state.status = 'complete'; break; }
    applyPick(state, drafterId, choice.slot, choice.player);
  }
  return state;
}

// Player pick. Returns { ok: true, state, cpuPicks: [log entries made
// after the player's pick] } or { ok: false, error }.
export function applyPlayerPick(state, slot, memberId) {
  if (state.status !== 'drafting') return { ok: false, error: 'today\u2019s draft is already complete' };
  if (state.order[state.turn] !== 'player') return { ok: false, error: 'it is not your pick' };
  if (!SLOTS.includes(slot)) return { ok: false, error: 'pick a slot: V, G, B, D, or W' };
  if (state.picks.player[slot]) return { ok: false, error: 'that slot is already filled — drafted picks lock' };
  const player = poolPlayer(memberId);
  if (!player) return { ok: false, error: 'that musician is not in the 100-player pool' };
  if (slot !== 'W' && !player.eligible.includes(slot)) {
    return { ok: false, error: `${player.name} cannot fill that slot` };
  }
  if (state.unavailable.includes(player.member_id)) {
    return { ok: false, error: `${player.name} was already picked today — off the board` };
  }
  if (draftedIds(state).has(player.member_id)) {
    return { ok: false, error: `${player.name} is already drafted in this match` };
  }
  if (!pickKeepsLegal(state, 'player', slot, player)) {
    return {
      ok: false,
      error: `${player.name} at $${player.price} would leave no legal way to fill the rest under the $100 cap — pick cheaper here`,
    };
  }
  const before = state.log.length;
  applyPick(state, 'player', slot, player);
  advanceCpus(state);
  return { ok: true, state, cpuPicks: state.log.slice(before + 1) };
}

// --- results ---------------------------------------------------------------------
export function lineupScore(slots) {
  const picks = SLOTS.map((slot) => ({ slot, player: poolPlayer(slots[slot]) }));
  return scoreLineup(picks).provisional;
}

// The three CPU lineups with scores, best first.
export function cpuResults(state) {
  return state.drafters
    .filter((d) => d.id !== 'player')
    .map((d) => {
      const slots = state.picks[d.id];
      return {
        id: d.id,
        personality: d.personality,
        name: d.name,
        slots,
        picks: SLOTS.map((slot) => {
          const p = poolPlayer(slots[slot]);
          return { slot, member_id: p.member_id, name: p.name, V: p.V, price: p.price };
        }),
        score: lineupScore(slots),
      };
    })
    .sort((a, b) => b.score - a.score);
}

export function cpuBestScore(state) {
  const results = cpuResults(state);
  return results.length ? results[0].score : null;
}

// Two prizes: beat Gold 69 = 1 win; beat Gold AND the best CPU = 2.
// If the best CPU lands under 69, the top tier still requires Gold.
export function tierForScore(score, cpuBest) {
  const s = Number(score);
  if (!(s > GOLD_LINE)) return { tier: null, winsEarned: 0, gold: false, beatCpus: false };
  const beatCpus = cpuBest != null && s > Number(cpuBest);
  return beatCpus
    ? { tier: 'cpu', winsEarned: 2, gold: true, beatCpus: true }
    : { tier: 'gold', winsEarned: 1, gold: true, beatCpus: false };
}

// Public draft view for the page: turn, seats, picks so far, log.
// CPU lineups/scores are NOT revealed here — that is the submit
// result. (CPU picks themselves are on the board, greyed, by design.)
export function publicDraft(state) {
  if (!state) return null;
  return {
    date: state.date,
    seat: state.seat,
    status: state.status,
    turn: state.turn,
    round: Math.min(5, Math.floor(state.turn / 4) + 1),
    yourTurn: state.status === 'drafting' && state.order[state.turn] === 'player',
    deadEnd: state.status === 'drafting'
      && state.order[state.turn] === 'player'
      && !hasLegalPick(state, 'player'),
    drafters: state.drafters.map((d) => ({
      id: d.id,
      name: d.name,
      personality: d.personality || null,
      seat: d.seat,
      picks: SLOTS.filter((s) => state.picks[d.id][s]).map((s) => {
        const p = poolPlayer(state.picks[d.id][s]);
        return { slot: s, member_id: p.member_id, name: p.name, price: p.price };
      }),
      spent: spentBy(state, d.id),
    })),
    slots: { ...state.picks.player },
    log: state.log,
    unavailable: state.unavailable,
  };
}

export { round2 };
