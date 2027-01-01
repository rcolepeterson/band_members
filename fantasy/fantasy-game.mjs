// Fantasy Band Game — overhaul v1 (Aaron, 2026-12-22): the approved
// sandbox design and rules on the live page. Land on the game, mini
// pool cards filtered to the slot being filled, tap opens the big
// gold-framed card, midnight sky. Same bmft-user bearer token, same
// copy-first-then-share, same /?signin=game sign-in handoff.
//
// RULES: projected = final = sum(V) + connection bonus (+4 per pair
// sharing at least one band, capped +16). Win iff final > 69.
// EXCLUSIVITY: a member in any submitted lineup today is off the board
// for everyone else today (greyed, sunk, unaddable; server-enforced).
// Crowd-split is retired. No lineup is ever revealed: today's board
// rows say Submitted, scores show after settle.
// (design-border-cleanup-v1 games: borders only for state/inputs.)
// FIREWALL: this page only READS pool data. Fantasy value, price and
//   results never feed back into graph weight, ordering or node size.
//
// The pure functions below are exported so tests/fantasy-scoring.test.mjs
// can import them under node --test. The DOM wiring at the bottom only
// runs in a browser (guarded by typeof document).

import { fantasyResultCode } from '../scripts/fantasy-result.mjs';

export const GOLD_LINE = 69;
export const SALARY_CAP = 100;
export const CONNECTION_PER_PAIR = 4;
export const CONNECTION_CAP = 16;
export const WINS_GOLD = 10;
export const WINS_PLATINUM = 25;
export const SLOTS = ['V', 'G', 'B', 'D', 'W'];
export const SLOT_LABELS = {
  V: 'Vocalist',
  G: 'Guitar',
  B: 'Bass',
  D: 'Drums',
  W: 'Wild card',
};
export const SLOT_LETTER_WORDS = { V: 'Vocals', G: 'Guitar', B: 'Bass', D: 'Drums' };

// --- pure scoring ---------------------------------------------------------

// Every unordered pair among the picks that share at least one band.
// picks: [{ name, all_bands: [...] }]. band = first shared band, alphabetical
// so the result is stable regardless of all_bands order.
export function connectionPairs(picks) {
  const pairs = [];
  for (let i = 0; i < picks.length; i++) {
    for (let j = i + 1; j < picks.length; j++) {
      const a = picks[i];
      const b = picks[j];
      const shared = (a.all_bands || []).filter((band) => (b.all_bands || []).includes(band)).sort();
      if (shared.length) pairs.push({ a: a.name, b: b.name, band: shared[0] });
    }
  }
  return pairs;
}

export function connectionBonus(pairs) {
  return Math.min(CONNECTION_PER_PAIR * pairs.length, CONNECTION_CAP);
}

// Projected score: sum(V) + connection bonus. This is also the final
// score at settle — crowd-split retired 2026-12-22.
export function provisionalScore(picks) {
  const pairs = connectionPairs(picks);
  const bonus = connectionBonus(pairs);
  const value = picks.reduce((sum, p) => sum + (p.V || 0), 0);
  return { value: round2(value), connectionBonus: bonus, pairs, total: round2(value + bonus) };
}

// Final score at settle: career value + connection bonus, exactly the
// projected score. No crowd-split, no shares.
export function finalScore(picks) {
  const prov = provisionalScore(picks);
  return { ...prov, final: prov.total, win: prov.total > GOLD_LINE };
}

export function isWin(final) {
  return final > GOLD_LINE;
}

// Last name for the drafter chips, where a full name cannot fit a
// phone-width chip. Keeps particles (Van Halen, DeLonge is one word).
export function surname(name) {
  const clean = String(name || '').replace(/\s*\([^)]*\)\s*$/, '').trim();
  const parts = clean.split(/\s+/);
  if (parts.length >= 3 && /^(van|von|de|di|le)$/i.test(parts[parts.length - 2])) {
    return parts.slice(-2).join(' ');
  }
  return parts[parts.length - 1] || clean;
}

export function capTotal(picks) {
  return picks.reduce((sum, p) => sum + (p.price0 || 0), 0);
}

// --- draft rules ----------------------------------------------------------

// slots: { V: member_id|null, G, B, D, W }. W accepts ANY pool member;
// V/G/B/D accept only players whose eligible includes that letter.
// Picking a player for a second slot MOVES them there (last choice wins).
export function movePick(slots, slot, memberId) {
  const next = { ...slots };
  for (const s of SLOTS) if (next[s] === memberId) next[s] = null;
  next[slot] = memberId;
  return next;
}

export function removePick(slots, slot) {
  return { ...slots, [slot]: null };
}

export function canFillSlot(player, slot) {
  if (slot === 'W') return true;
  return (player.eligible || []).includes(slot);
}

// Full validation of a draft against the pool. Returns { ok, errors[] }.
export function validateDraft(slots, poolById) {
  const errors = [];
  const picked = SLOTS.map((s) => slots[s]).filter(Boolean);
  if (picked.length < SLOTS.length) errors.push('Fill all five slots before submitting.');
  if (new Set(picked).size !== picked.length) errors.push('One musician fills exactly one slot.');
  for (const s of SLOTS) {
    const id = slots[s];
    if (!id) continue;
    const player = poolById[id];
    if (!player) { errors.push(`Unknown player in the ${SLOT_LABELS[s]} slot.`); continue; }
    if (!canFillSlot(player, s)) errors.push(`${player.name} cannot play ${SLOT_LABELS[s]}.`);
  }
  const total = picked.reduce((sum, id) => sum + ((poolById[id] && poolById[id].price0) || 0), 0);
  if (total > SALARY_CAP) errors.push(`$${total} is $${total - SALARY_CAP} over the $100 cap.`);
  return { ok: errors.length === 0, errors, total };
}

// Submit button stays ghosted/disabled until all five slots are filled AND
// total price is <= $100.
export function canSubmit(slots, poolById) {
  return validateDraft(slots, poolById).ok;
}

// Leaderboard order: settled entries by final score desc, connection
// bonus desc, earliest submission; unsettled (Submitted, score null)
// below them by submission time — never ranked by a hidden score.
export function sortLeaderboard(entries) {
  return [...entries].sort((a, b) => {
    const aSettled = a.score != null;
    const bSettled = b.score != null;
    if (aSettled !== bSettled) return aSettled ? -1 : 1;
    if (aSettled && b.score !== a.score) return b.score - a.score;
    if ((b.connectionBonus || 0) !== (a.connectionBonus || 0)) return (b.connectionBonus || 0) - (a.connectionBonus || 0);
    const ta = Date.parse(a.submittedAt || 0) || 0;
    const tb = Date.parse(b.submittedAt || 0) || 0;
    return ta - tb;
  });
}

// Normalize whatever a leaderboard payload looks like into an entries
// array. fantasy-play GET returns leaderboard as an OBJECT
// {scope, date, total, entries}; fantasy-leaderboard GET returns the
// entries at the top level; older call sites passed an array straight
// through. Passing the object to sortLeaderboard used to throw
// "entries is not iterable", which killed loadToday before loadWeekly
// ever ran — the pills looked dead. Everything else is [].
export function normalizeLeaderboard(input) {
  if (Array.isArray(input)) return input;
  if (input && Array.isArray(input.entries)) return input.entries;
  return [];
}

// --- card display ---------------------------------------------------------

// Plays line from real slot eligibility, e.g. "Bass · Vocals". A player
// whose eligibility is wild-card only (Ray Manzarek, keyboards) shows
// their instrument instead — "Keyboards" is not a draft slot.
export function playsLine(player) {
  const words = (player.eligible || [])
    .filter((letter) => SLOT_LETTER_WORDS[letter])
    .map((letter) => SLOT_LETTER_WORDS[letter]);
  if (words.length) return words.join(' · ');
  const inst = String(player.inst || '').split('/')[0].trim();
  return inst ? titleCase(inst) : 'Wild card';
}

// Top-3 bands as "Band (Role)" lines. General rule: if a player's own
// band is in all_bands but not in top3, append it as "(Founder)". "Own
// band" is eponymous: the band name equals the player's name (Stevie
// Nicks — already in her top3, so nothing appends) or the player's
// surname (Newsted — Jason Newsted's band "Newsted" is not his full
// name, so a same-name-only check would miss it). In the v1 pool that
// fires for Jason Newsted only: his 4th line reads "Newsted (Founder)".
export function displayBands(player) {
  const lines = (player.top3 || []).map(([/* value */, band, role]) => `${band} (${role})`);
  const topNames = (player.top3 || []).map(([, band]) => band);
  const surname = String(player.name || '').trim().split(/\s+/).pop();
  const own = (player.all_bands || []).find(
    (band) => !topNames.includes(band) && (band === player.name || band === surname),
  );
  if (own) lines.push(`${own} (Founder)`);
  return lines;
}

// The player's main band: the band the opened big card leads with
// (displayBands()[0], i.e. top3[0] — top3 is ordered by band value
// and founder/member weight). all_bands is alphabetical, so its
// first entry is often a one-off side project: Chris Cornell's mini
// card read "Alice Mudgarden" while his big card leads with
// Soundgarden (Aaron, 2026-12-25: "SG should be the main band on
// the small card. MG was a one off."). The mini face must lead with
// this band, never all_bands[0]. Three top3 orders in pool.json are
// Aaron's explicit rulings, not formula order (2026-12-25): Flea
// leads Red Hot Chili Peppers, Mike McCready Pearl Jam, Sammy Hagar
// Van Halen — display order only, no value or price moves with it.
export function leadBand(player) {
  const top = (player.top3 || [])[0];
  if (top && top[1]) return top[1];
  return (player.all_bands || [])[0] || null;
}

// Mini-card band line: main band + "+N" for the remaining bands in
// all_bands. Falls back to the plays line when a player has no
// bands at all (none in the v1 pool).
export function miniBandLine(player) {
  const lead = leadBand(player);
  if (!lead) return playsLine(player);
  const total = (player.all_bands || []).length;
  return total > 1 ? `${lead} +${total - 1}` : lead;
}

export function tierFor(wins) {
  if (wins >= WINS_PLATINUM) return 'Platinum';
  if (wins >= WINS_GOLD) return 'Gold';
  return null;
}

export function winsToNextTier(wins) {
  if (wins >= WINS_PLATINUM) return 0;
  if (wins >= WINS_GOLD) return WINS_PLATINUM - wins;
  return WINS_GOLD - wins;
}

export function round2(n) {
  return Math.round(n * 100) / 100;
}

function titleCase(s) {
  return s.replace(/\b\w/g, (c) => c.toUpperCase());
}

// Monogram for the opened card ("LS" for Layne Staley). The mini
// pool face drops the badge (Aaron, 2026-12-22) — name, band line,
// price and points only, so the cards run shorter.
export function initials(name) {
  const parts = String(name || '').replace(/^St\.\s*/, '').split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

// Pool sort orders from the sandbox toolbar. Default: best value.
export function sortPool(list, sort) {
  const by = {
    value: (a, b) => (b.V / b.price0) - (a.V / a.price0) || a.name.localeCompare(b.name),
    pts: (a, b) => b.V - a.V || a.price0 - b.price0 || a.name.localeCompare(b.name),
    priceAsc: (a, b) => a.price0 - b.price0 || a.name.localeCompare(b.name),
    priceDesc: (a, b) => b.price0 - a.price0 || a.name.localeCompare(b.name),
    name: (a, b) => a.name.localeCompare(b.name),
  };
  return [...list].sort(by[sort] || by.value);
}

// Available first, your own picks next, already-picked sunk last —
// sort order kept inside each group (sandbox rule).
export function sinkTaken(list, pickedIds, takenIds) {
  const rank = (p) => (pickedIds.has(p.member_id) ? 1 : takenIds.has(p.member_id) ? 2 : 0);
  return list
    .map((p, i) => ({ p, i, r: rank(p) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.p);
}

// --- share text (Daily's copy-first-then-share pattern) -------------------

export function fantasyShareText({ date, picks, provisional, final, win, tier, handle }) {
  const lines = picks.map((p) => `${p.name} — $${p.price0}`);
  const scoreLine = tier === 'cpu'
    ? `I beat the CPUs — ${final ?? provisional} (Gold line is 69).`
    : final != null
      ? (win ? `I beat the Gold line — ${final} (line is 69).` : `Scored ${final} — the Gold line is 69.`)
      : `Score ${provisional} — Gold line is 69, CPUs revealed at submit.`;
  return [
    `Fantasy Band Game — ${date}`,
    ...lines,
    scoreLine,
    `${handle || 'a rawker'} · sixdegreesofrock.com/fantasy`,
  ].join('\n');
}

// Share text for a SETTLED day: title line with date and final score,
// won/beat-the-Gold-line line, then the five pick names.
export function fantasyResultsShareText({ date, picks, finalScore, win, tier, handle }) {
  const scoreLine = tier === 'cpu'
    ? `I beat the CPUs — ${finalScore} (Gold line is 69).`
    : win
      ? `I beat the Gold line — ${finalScore} (line is 69).`
      : `Scored ${finalScore} — the Gold line is 69.`;
  return [
    `Fantasy Band Game — ${date} · ${finalScore}`,
    scoreLine,
    ...picks.map((p) => p.name),
    `${handle || 'a rawker'} · sixdegreesofrock.com/fantasy`,
  ].join('\n');
}

// --- browser wiring (skipped under node) ----------------------------------

if (typeof document !== 'undefined') {
  initFantasyPage();
}

function pacificDateStr(d = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(d);
}

function authToken() {
  try {
    const raw = localStorage.getItem('bmft-user');
    const p = raw && JSON.parse(raw);
    return p && typeof p.token === 'string' ? p.token : '';
  } catch { return ''; }
}

function isSignedIn() {
  try {
    const raw = localStorage.getItem('bmft-user');
    const p = raw && JSON.parse(raw);
    return !!(p && typeof p.token === 'string' && p.token.length >= 8 && p.email);
  } catch { return false; }
}

function myHandle() {
  try {
    const raw = localStorage.getItem('bmft-user');
    const p = raw && JSON.parse(raw);
    return (p && (p.handle || p.name)) || '';
  } catch { return ''; }
}

async function initFantasyPage() {
  const today = pacificDateStr();
  const state = {
    pool: [],
    byId: {},
    slots: { V: null, G: null, B: null, D: null, W: null },
    activeSlot: 'V',
    query: '',
    sort: 'value',
    taken: new Set(), // off the board: real picks + CPU picks + snapshot
    realTaken: new Set(), // submitted by real players today
    cpuTaken: new Map(), // member_id -> CPU drafter name
    draft: null, // server CPU-draft state (publicDraft shape)
    cpuResult: null, // reveal after submit
    swapSlot: null, // drafted pick taken mid-draft: slot open for swap
    revealing: false, // CPU picks animating in
    submitted: null, // server lineup once submitted / loaded
    todayData: null,
  };
  const $ = (id) => document.getElementById(id);
  const els = {
    date: $('fantasy-date'), player: $('arena-player'), signinNote: $('fantasy-signin-note'),
    capFill: $('cap-fill'), capText: $('cap-text'), capSub: $('cap-sub'),
    provTotal: $('prov-total'), scoreFill: $('score-fill'), scoreSub: $('score-sub'),
    pairs: $('fantasy-pairs'), submit: $('fantasy-submit'), submitNote: $('submit-note'),
    status: $('fantasy-status'), slots: $('fantasy-slots'),
    pool: $('fantasy-pool'), poolFor: $('pool-for'), poolCount: $('pool-count'),
    search: $('fantasy-search'), sort: $('fantasy-sort'),
    result: $('fantasy-result'), card: $('fantasy-card'), shareBtn: $('fantasy-share'),
    copyBtn: $('fantasy-copy'), boardDaily: $('board-daily'), boardWeekly: $('board-weekly'),
    boardTabs: document.querySelectorAll('[data-board-scope]'),
    career: $('fantasy-career'),
    pastGames: $('fantasy-past-games'), pastList: $('past-games-list'),
    pastEmpty: $('past-games-empty'),
    cardPopover: $('card-popover'), cardTitle: $('card-title'), cardDetail: $('card-detail'),
    draftPanel: $('draft-panel'), draftTurn: $('draft-turn'), draftSub: $('draft-sub'),
    drafters: $('drafters'), draftActions: $('draft-actions'),
    draftStart: $('draft-start'), draftRescue: $('draft-rescue'),
  };
  const locked = () => !!state.submitted;

  if (isSignedIn()) {
    const handle = myHandle();
    if (handle && els.player) {
      els.player.hidden = false;
      els.player.innerHTML = '';
      const strong = document.createElement('strong');
      strong.textContent = handle;
      els.player.append('Playing as ', strong);
    }
  } else if (els.signinNote) {
    els.signinNote.hidden = false;
  }
  if (els.date) els.date.textContent = new Date(`${today}T12:00:00`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });

  try {
    const res = await fetch('./pool.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`pool.json HTTP ${res.status}`);
    state.pool = await res.json();
  } catch (err) {
    console.error('fantasy pool failed to load', err);
    if (els.status) els.status.textContent = 'The player pool could not be loaded. Check your connection and reload.';
    return;
  }
  state.byId = Object.fromEntries(state.pool.map((p) => [p.member_id, p]));

  try {
    const saved = JSON.parse(localStorage.getItem('sdr-fantasy-draft') || 'null');
    if (saved && saved.date === today && saved.slots) {
      const clean = { V: null, G: null, B: null, D: null, W: null };
      for (const s of SLOTS) if (saved.slots[s] && state.byId[saved.slots[s]]) clean[s] = saved.slots[s];
      state.slots = clean;
      const firstEmpty = SLOTS.find((s) => !clean[s]);
      if (firstEmpty) state.activeSlot = firstEmpty;
    }
  } catch {}

  renderAll();

  // Signed-in: today's state (lineup, taken members, career, history).
  // Signed-out: draft locally, public boards only — taken-greying and
  // history are signed-in surfaces, and guests never see an error.
  if (isSignedIn()) {
    loadToday().catch(() => { renderBoardsUnavailable(); loadPublicBoards().catch(() => {}); });
  } else {
    loadPublicBoards().catch(() => renderBoardsUnavailable());
  }

  async function loadToday() {
    const res = await fetch('/api/fantasy-play', {
      headers: { authorization: `Bearer ${authToken()}` },
    });
    if (!res.ok) throw new Error(`fantasy-play HTTP ${res.status}`);
    const data = await res.json();
    state.todayData = data;
    if (Array.isArray(data.takenMemberIds)) state.realTaken = new Set(data.takenMemberIds);
    state.draft = data.draft || null;
    state.cpuResult = data.cpuResult || null;
    syncTaken();
    if (data.lineup) {
      state.submitted = data;
      const slotsMap = data.lineup.slots || data.lineup;
      state.slots = { V: null, G: null, B: null, D: null, W: null, ...slotsMap };
    } else if (state.draft) {
      state.slots = { V: null, G: null, B: null, D: null, W: null, ...state.draft.slots };
      const firstEmpty = SLOTS.find((s2) => !state.slots[s2]);
      if (firstEmpty) state.activeSlot = firstEmpty;
      detectSwapSlot();
    } else {
      clearTakenPicks();
    }
    renderResult();
    renderCareer();
    renderHistory(data.history);
    renderBoards(normalizeLeaderboard(data.leaderboard));
    renderAll();
    loadWeekly().catch(() => {});
  }

  // A local draft built before someone else took a pick: reopen those
  // slots and say so, instead of failing at submit.
  function clearTakenPicks() {
    const cleared = [];
    for (const s of SLOTS) {
      const id = state.slots[s];
      if (id && state.taken.has(id)) {
        cleared.push(state.byId[id] ? state.byId[id].name : 'A pick');
        state.slots[s] = null;
      }
    }
    if (cleared.length) {
      const firstEmpty = SLOTS.find((s) => !state.slots[s]);
      if (firstEmpty) state.activeSlot = firstEmpty;
      saveDraft();
      if (els.status) els.status.textContent = `${cleared.join(', ')} came off the board — already picked today. Slot reopened.`;
    }
    return cleared;
  }

  // Off-the-board set = real submitted picks + CPU picks in this
  // draft + the unavailable snapshot from draft start.
  function syncTaken() {
    state.cpuTaken = new Map();
    if (state.draft) {
      for (const d of state.draft.drafters) {
        if (d.id === 'player') continue;
        for (const pick of d.picks) state.cpuTaken.set(pick.member_id, d.name);
      }
    }
    state.taken = new Set([
      ...state.realTaken,
      ...state.cpuTaken.keys(),
      ...((state.draft && state.draft.unavailable) || []),
    ]);
  }

  // A drafted pick another real player submitted mid-draft: that one
  // slot reopens for a swap at submit time. CPUs do not re-pick.
  function detectSwapSlot() {
    state.swapSlot = null;
    if (!state.draft || state.draft.status !== 'complete' || state.submitted) return;
    for (const s2 of SLOTS) {
      const id = state.draft.slots[s2];
      if (id && state.realTaken.has(id) && state.slots[s2] === id) {
        state.swapSlot = s2;
        state.activeSlot = s2;
        if (els.status) {
          const name = state.byId[id] ? state.byId[id].name : 'A pick';
          els.status.textContent = `${name} was submitted by another player while you drafted — swap that one slot, then submit.`;
        }
        return;
      }
    }
  }

  async function loadPublicBoards() {
    const [daily, weekly] = await Promise.all([
      fetch(`/api/fantasy-leaderboard?scope=daily&date=${today}`).then((r) => (r.ok ? r.json() : null)),
      fetch(`/api/fantasy-leaderboard?scope=weekly&date=${today}`).then((r) => (r.ok ? r.json() : null)),
    ]);
    if (daily) renderBoards(normalizeLeaderboard(daily.entries || daily));
    if (weekly) renderBoards(normalizeLeaderboard(weekly.entries || weekly), 'weekly');
  }

  async function loadWeekly() {
    const res = await fetch(`/api/fantasy-leaderboard?scope=weekly&date=${today}`);
    if (!res.ok) return;
    const data = await res.json();
    renderBoards(normalizeLeaderboard(data.leaderboard || data.entries || data), 'weekly');
  }

  function saveDraft() {
    try { localStorage.setItem('sdr-fantasy-draft', JSON.stringify({ date: today, slots: state.slots })); } catch {}
  }

  function pickedPlayers() {
    return SLOTS.map((s) => state.slots[s]).filter(Boolean).map((id) => state.byId[id]).filter(Boolean);
  }
  function pickedIds() {
    return new Set(Object.values(state.slots).filter(Boolean));
  }
  function slotOf(memberId) {
    return SLOTS.find((s) => state.slots[s] === memberId) || null;
  }
  function isTaken(p) {
    return state.taken.has(p.member_id) && !pickedIds().has(p.member_id);
  }
  // Cap room for the active slot, counting a swap of its current pick.
  function remainingForActive() {
    const current = state.slots[state.activeSlot];
    const spent = capTotal(pickedPlayers()) - (current ? state.byId[current].price0 : 0);
    return SALARY_CAP - spent;
  }

  function renderAll() {
    renderDraftPanel();
    renderSlots();
    renderPool();
    renderScores();
    renderSubmit();
  }

  function renderDraftPanel() {
    if (!els.draftPanel) return;
    if (!isSignedIn()) { els.draftPanel.hidden = true; return; }
    els.draftPanel.hidden = false;
    const d = state.draft;
    const setTurn = (main, sub) => {
      if (els.draftTurn) els.draftTurn.textContent = main;
      if (els.draftSub) els.draftSub.textContent = sub || '';
    };
    if (state.submitted) {
      const r = state.cpuResult;
      setTurn(
        r && r.tier === 'cpu' ? 'You beat the CPUs.'
          : r && r.gold ? 'You beat the Gold line.'
          : 'Band submitted.',
        r ? `Best CPU band scored ${r.cpuBest.toFixed(2)}. Full reveal below.` : 'Locked for today.',
      );
    } else if (!d) {
      setTurn('Draft against three CPUs.',
        'You pick, they pick, order flips every round. Beat 69 for a win — beat their best band and it counts double.');
    } else if (d.status === 'complete') {
      setTurn(state.swapSlot ? 'One swap, then submit.' : 'Draft complete.',
        'Submit to reveal the CPU bands and claim your tier.');
    } else if (state.revealing) {
      setTurn('CPUs are picking…', 'Their picks come off your board.');
    } else if (d.deadEnd) {
      setTurn('No legal pick left under the cap.',
        'Swap out your priciest pick for a cheaper one and keep drafting.');
    } else {
      setTurn(`Your pick — round ${d.round} of 5.`,
        `Seat ${d.seat + 1} of 4 today. Drafted picks lock.`);
    }
    if (els.drafters) {
      els.drafters.innerHTML = '';
      const rows = d ? d.drafters : [
        { id: 'player', name: 'You', picks: [], spent: 0 },
        { id: 'cpu-value', name: 'CPU · Value', picks: [], spent: 0 },
        { id: 'cpu-connection', name: 'CPU · Connection', picks: [], spent: 0 },
        { id: 'cpu-star', name: 'CPU · Star', picks: [], spent: 0 },
      ];
      for (const row of rows) {
        const cell = document.createElement('div');
        cell.className = `drafter${row.id === 'player' ? ' is-you' : ''}`;
        const name = document.createElement('div');
        name.className = 'drafter-name';
        // Chip text stays short enough to fit a phone chip whole —
        // no truncated labels (Aaron, 2026-12-31).
        name.textContent = row.name.replace('CPU · ', '').replace('Connection', 'Connect');
        const meta = document.createElement('div');
        meta.className = 'drafter-meta';
        meta.textContent = `${row.picks.length}/5 · $${row.spent}`;
        const last = document.createElement('div');
        last.className = 'drafter-last';
        const lastPick = row.picks[row.picks.length - 1];
        last.textContent = lastPick ? surname(lastPick.name) : 'No pick yet';
        last.title = lastPick ? `Last pick: ${lastPick.name}` : '';
        cell.append(name, meta, last);
        els.drafters.appendChild(cell);
      }
    }
    if (els.draftActions) {
      const showStart = !d && !state.submitted;
      const showRescue = !!(d && d.deadEnd && !state.submitted);
      els.draftActions.hidden = !(showStart || showRescue);
      if (els.draftStart) els.draftStart.hidden = !showStart;
      if (els.draftRescue) els.draftRescue.hidden = !showRescue;
    }
  }

  function renderSlots() {
    if (!els.slots) return;
    els.slots.innerHTML = '';
    for (const s of SLOTS) {
      const id = state.slots[s];
      const player = id ? state.byId[id] : null;
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `fantasy-slot${state.activeSlot === s && !locked() ? ' is-active' : ''}${player ? ' is-filled' : ''}`;
      btn.setAttribute('aria-pressed', state.activeSlot === s ? 'true' : 'false');
      btn.setAttribute('aria-label', `${SLOT_LABELS[s]}${player ? `: ${player.name}` : ': empty, tap to fill'}`);
      const label = document.createElement('span');
      label.className = 'fantasy-slot-label';
      label.textContent = s === 'W' ? 'Wild' : SLOT_LABELS[s];
      btn.appendChild(label);
      if (!player) {
        const empty = document.createElement('span');
        empty.className = 'fantasy-slot-empty';
        const plus = document.createElement('span');
        plus.className = 'plus';
        plus.textContent = '+';
        empty.append(plus, 'Tap to pick');
        btn.appendChild(empty);
      } else {
        const name = document.createElement('span');
        name.className = 'fantasy-slot-name';
        name.textContent = player.name;
        const meta = document.createElement('span');
        meta.className = 'fantasy-slot-meta';
        const price = document.createElement('b');
        price.textContent = `$${player.price0}`;
        meta.append(price, ` · ${player.V}pts`);
        btn.append(name, meta);
        if (!locked() && !state.draft) {
          const remove = document.createElement('span');
          remove.className = 'fantasy-slot-remove';
          remove.dataset.remove = s;
          remove.setAttribute('role', 'button');
          remove.setAttribute('aria-label', `Remove ${player.name}`);
          remove.textContent = '×';
          btn.appendChild(remove);
        }
      }
      btn.addEventListener('click', (e) => {
        const rm = e.target.closest ? e.target.closest('[data-remove]') : null;
        if (rm) { removePick(s); return; }
        if (locked()) {
          if (els.status) els.status.textContent = 'Band submitted — locked for the day.';
          return;
        }
        if (state.draft && state.slots[s] && state.swapSlot !== s) {
          if (els.status) els.status.textContent = 'Drafted picks lock — fill an open slot.';
          return;
        }
        state.activeSlot = s;
        renderAll();
      });
      els.slots.appendChild(btn);
    }
  }

  function removePick(slot) {
    if (locked() || state.draft) return;
    state.slots = removePickPure(state.slots, slot);
    state.activeSlot = slot;
    saveDraft();
    renderAll();
  }
  // Alias so the pure export and the wiring helper don't collide.
  function removePickPure(slots, slot) { return { ...slots, [slot]: null }; }

  // Pool filtered to the slot being filled; wild card shows everybody.
  function visiblePool() {
    const q = state.query.trim().toLowerCase();
    const list = state.pool.filter((p) => {
      if (!canFillSlot(p, state.activeSlot)) return false;
      if (q && !(p.name.toLowerCase().includes(q) || (p.all_bands || []).some((b) => b.toLowerCase().includes(q)))) return false;
      return true;
    });
    return sinkTaken(sortPool(list, state.sort), pickedIds(), state.taken);
  }

  function renderPool() {
    if (!els.pool) return;
    if (els.poolFor) els.poolFor.textContent = `· ${SLOT_LABELS[state.activeSlot]}`;
    const list = visiblePool();
    const picked = pickedIds();
    const takenCount = list.filter((p) => isTaken(p)).length;
    const availCount = list.filter((p) => !isTaken(p) && !picked.has(p.member_id)).length;
    const remaining = remainingForActive();
    const anyAffordable = list.some((p) => !isTaken(p) && !picked.has(p.member_id) && p.price0 <= remaining);
    if (els.poolCount) {
      els.poolCount.textContent = `${availCount} available`
        + (takenCount ? ` · ${takenCount} already picked` : '')
        + (state.activeSlot === 'W' ? ' — wild card takes anyone' : '')
        + (!locked() && !state.slots[state.activeSlot] && availCount && !anyAffordable
          ? ` · nobody fits the remaining $${remaining} — swap a pick cheaper`
          : '');
    }
    els.pool.innerHTML = '';
    if (!list.length) {
      const empty = document.createElement('p');
      empty.className = 'fantasy-empty';
      empty.textContent = 'Nobody matches that search in this slot. Clear it and the pool comes back.';
      els.pool.appendChild(empty);
      return;
    }
    for (const p of list) {
      const inBand = picked.has(p.member_id);
      const taken = isTaken(p);
      const afford = p.price0 <= remaining;
      const card = document.createElement('button');
      card.type = 'button';
      card.className = `fantasy-card-player${inBand ? ' is-picked' : ''}${taken ? ' is-taken' : ''}${!afford && !inBand && !taken ? ' is-unaffordable' : ''}`;
      card.setAttribute('aria-label', `${p.name}, ${miniBandLine(p)}, $${p.price0}, ${p.V} points${taken ? '. Already picked, unavailable.' : inBand ? '. In your band.' : '. Tap to open.'}`);
      const name = document.createElement('span');
      name.className = 'fantasy-card-name';
      name.textContent = p.name;
      const band = document.createElement('span');
      band.className = 'fantasy-card-band';
      band.textContent = miniBandLine(p);
      card.append(name, band);
      const tagText = inBand ? 'In your band'
        : state.cpuTaken.has(p.member_id) ? state.cpuTaken.get(p.member_id)
        : taken ? 'Picked' : !afford ? 'Over cap' : '';
      if (tagText) {
        const tag = document.createElement('span');
        tag.className = 'card-tag';
        tag.textContent = tagText;
        card.appendChild(tag);
      }
      const foot = document.createElement('span');
      foot.className = 'card-foot';
      const price = document.createElement('span');
      price.className = 'fantasy-card-price';
      price.textContent = `$${p.price0}`;
      const pts = document.createElement('span');
      pts.className = 'card-pts';
      // Abbreviated unit so the exact value fits a 360px card
      // ("36.16pt", not a wrapped "36.16 / pts"). Full value is in
      // the aria-label and on the opened card.
      pts.textContent = `${p.V}pt`;
      foot.append(price, pts);
      card.appendChild(foot);
      card.addEventListener('click', () => openCard(p));
      els.pool.appendChild(card);
    }
  }

  function connectionNote(p) {
    const mates = pickedPlayers()
      .filter((m) => m.member_id !== p.member_id)
      .filter((m) => (m.all_bands || []).some((b) => (p.all_bands || []).includes(b)));
    if (!mates.length) return '';
    return `Connects with ${mates.map((m) => m.name).join(', ')} in your band — +${mates.length * CONNECTION_PER_PAIR} bonus.`;
  }

  // Tap a mini card and it opens, card-game style: big gold-framed
  // card with bands, cap cost, points, connection note, Add button.
  function openCard(p) {
    if (!els.cardPopover || !els.cardDetail) return;
    const inSlot = slotOf(p.member_id);
    const taken = isTaken(p);
    const afford = p.price0 <= remainingForActive();
    const fits = canFillSlot(p, state.activeSlot);
    const draftTurn = !isSignedIn() || (state.draft && state.draft.yourTurn && !state.revealing)
      || (state.draft && state.draft.status === 'complete' && state.swapSlot === state.activeSlot);
    const canAdd = !locked() && !inSlot && !taken && afford && fits && draftTurn;
    if (els.cardTitle) els.cardTitle.textContent = `Filling ${SLOT_LABELS[state.activeSlot]}`;
    els.cardDetail.innerHTML = '';

    const big = document.createElement('div');
    big.className = 'open-card';
    const mono = document.createElement('span');
    mono.className = 'card-mono';
    mono.setAttribute('aria-hidden', 'true');
    mono.textContent = initials(p.name);
    const role = document.createElement('div');
    role.className = 'oc-role';
    role.textContent = playsLine(p);
    const name = document.createElement('div');
    name.className = 'oc-name';
    name.textContent = p.name;
    const bands = document.createElement('div');
    bands.className = 'oc-bands';
    bands.textContent = displayBands(p).join(' · ');
    const stats = document.createElement('div');
    stats.className = 'oc-stats';
    for (const [value, label] of [[`$${p.price0}`, 'Cap cost'], [`${p.V}`, 'Projected pts']]) {
      const cell = document.createElement('div');
      const b = document.createElement('b');
      b.textContent = value;
      const span = document.createElement('span');
      span.textContent = label;
      cell.append(b, span);
      stats.appendChild(cell);
    }
    big.append(mono, role, name, bands, stats);
    if (taken || inSlot) {
      const status = document.createElement('div');
      status.className = `oc-status${taken ? ' taken' : ''}`;
      status.textContent = taken
        ? (state.cpuTaken.has(p.member_id)
          ? `Drafted by ${state.cpuTaken.get(p.member_id)} — off your board`
          : 'Already picked — off the board today')
        : `In your band · ${SLOT_LABELS[inSlot]}`;
      big.appendChild(status);
    }
    const note = document.createElement('p');
    note.className = 'detail-note';
    note.textContent = connectionNote(p)
      || 'No bandmates in your lineup yet — the +4-a-pair bonus is where cheap picks pay off.';
    const actions = document.createElement('div');
    actions.className = 'detail-actions';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'add-btn';
    btn.textContent = inSlot && !state.draft ? 'Remove from your band'
      : inSlot ? 'In your band — drafted picks lock'
      : locked() ? 'Band locked'
      : taken ? 'Unavailable — already picked'
      : !fits ? `Doesn't play ${SLOT_LABELS[state.activeSlot].toLowerCase()}`
      : !afford ? 'Over the remaining cap'
      : isSignedIn() && !state.draft ? 'Start the draft first'
      : state.draft && state.draft.status === 'complete' && state.swapSlot !== state.activeSlot
        ? 'Draft complete — submit your band'
      : `${state.slots[state.activeSlot] ? 'Swap into' : 'Draft into'} ${SLOT_LABELS[state.activeSlot]}`;
    btn.disabled = !(canAdd || (inSlot && !locked() && !state.draft));
    btn.addEventListener('click', () => {
      if (inSlot) { removePick(inSlot); closeCard(); }
      else if (canAdd) { draftPlayer(p); closeCard(); }
    });
    actions.appendChild(btn);
    els.cardDetail.append(big, note, actions);
    els.cardPopover.hidden = false;
    window.__cardOpen = true;
    document.body.style.overflow = 'hidden';
    const closer = els.cardPopover.querySelector('.feedback-close');
    if (closer) closer.focus();
  }

  function closeCard() {
    if (!els.cardPopover) return;
    els.cardPopover.hidden = true;
    window.__cardOpen = false;
    document.body.style.overflow = '';
  }
  window.__closeCard = closeCard;
  if (els.cardPopover) {
    els.cardPopover.querySelectorAll('[data-card-close]').forEach((el) => {
      el.addEventListener('click', closeCard);
    });
  }

  async function draftAction(payload) {
    const res = await fetch('/api/fantasy-play', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    return { res, data };
  }

  // Reveal CPU picks one by one so the board visibly shrinks.
  async function revealCpuPicks(picks) {
    if (!picks || !picks.length) return;
    state.revealing = true;
    renderAll();
    for (const pick of picks) {
      const drafter = state.draft.drafters.find((d) => d.id === pick.drafter);
      if (els.status) {
        els.status.textContent = `${drafter ? drafter.name : 'CPU'} drafted ${pick.name} (${SLOT_LABELS[pick.slot]}).`;
      }
      await new Promise((r) => setTimeout(r, 650));
    }
    state.revealing = false;
    if (els.status && state.draft && state.draft.status === 'drafting') {
      els.status.textContent = 'Your pick.';
    }
    renderAll();
  }

  async function startDraft() {
    if (els.status) els.status.textContent = 'Starting today\u2019s draft…';
    try {
      const { res, data } = await draftAction({ action: 'start' });
      if (!res.ok || !data.draft) throw new Error(data.error || 'start failed');
      const initialCpuPicks = data.draft.log.filter((e) => e.drafter !== 'player');
      state.draft = data.draft;
      state.slots = { V: null, G: null, B: null, D: null, W: null, ...data.draft.slots };
      const firstEmpty = SLOTS.find((s2) => !state.slots[s2]);
      if (firstEmpty) state.activeSlot = firstEmpty;
      syncTaken();
      renderAll();
      await revealCpuPicks(initialCpuPicks);
    } catch (err) {
      console.error('fantasy draft start failed', err);
      if (els.status) els.status.textContent = 'Could not start the draft — check your connection and try again.';
    }
  }

  async function rescueDraft() {
    try {
      const { res, data } = await draftAction({ action: 'rescue' });
      if (!res.ok || !data.draft) throw new Error(data.error || 'rescue failed');
      state.draft = data.draft;
      state.slots = { V: null, G: null, B: null, D: null, W: null, ...data.draft.slots };
      syncTaken();
      if (els.status && data.swapped) {
        els.status.textContent = `Swapped in ${data.swapped.name}. Your pick.`;
      }
      renderAll();
    } catch (err) {
      console.error('fantasy draft rescue failed', err);
      if (els.status) els.status.textContent = 'That swap could not be made. Try again in a moment.';
    }
  }

  async function draftPlayer(p) {
    if (locked() || state.revealing) return;
    if (isTaken(p)) {
      if (els.status) els.status.textContent = `${p.name} was already picked — off the board today.`;
      return;
    }
    if (!canFillSlot(p, state.activeSlot)) {
      if (els.status) els.status.textContent = `${p.name} cannot play ${SLOT_LABELS[state.activeSlot]}.`;
      return;
    }
    // Signed-out: local browsing draft, unchanged. Sign-in starts
    // the real CPU draft.
    if (!isSignedIn()) {
      state.slots = movePick(state.slots, state.activeSlot, p.member_id);
      saveDraft();
      if (els.status) els.status.textContent = '';
      const nextEmpty = SLOTS.find((s2) => !state.slots[s2]);
      if (nextEmpty) state.activeSlot = nextEmpty;
      renderAll();
      return;
    }
    if (!state.draft) {
      if (els.status) els.status.textContent = 'Start today\u2019s draft first — the CPUs are waiting.';
      return;
    }
    // Swap exception: drafted pick taken mid-draft, replace that slot.
    if (state.draft.status === 'complete') {
      if (state.swapSlot === state.activeSlot) {
        state.slots = { ...state.slots, [state.activeSlot]: p.member_id };
        state.swapSlot = null;
        if (els.status) els.status.textContent = 'Swap made. Submit when ready.';
        renderAll();
      }
      return;
    }
    if (!state.draft.yourTurn) return;
    const slot = state.activeSlot;
    try {
      const { res, data } = await draftAction({ action: 'pick', slot, member_id: p.member_id });
      if (!res.ok) {
        if (data.draft) { state.draft = data.draft; syncTaken(); }
        if (els.status) els.status.textContent = data.error || 'That pick could not be made.';
        renderAll();
        return;
      }
      state.draft = data.draft;
      state.slots = { V: null, G: null, B: null, D: null, W: null, ...data.draft.slots };
      const nextEmpty = SLOTS.find((s2) => !state.slots[s2]);
      if (nextEmpty) state.activeSlot = nextEmpty;
      syncTaken();
      renderAll();
      await revealCpuPicks(data.cpuPicks);
      if (state.draft.status === 'complete' && els.status) {
        els.status.textContent = capTotal(pickedPlayers()) <= SALARY_CAP
          ? "That's five, under the cap. Submit to reveal the CPU bands."
          : "That's five — but over the cap.";
      }
    } catch (err) {
      console.error('fantasy draft pick failed', err);
      if (els.status) els.status.textContent = 'Could not reach the server — your draft is saved. Try that pick again.';
    }
  }

  function renderScores() {
    const picks = pickedPlayers();
    const total = capTotal(picks);
    const prov = provisionalScore(picks);
    if (els.capText) {
      els.capText.innerHTML = '';
      els.capText.append(`$${total} `);
      const of = document.createElement('span');
      of.className = 'of';
      of.textContent = '/ $100';
      els.capText.appendChild(of);
      els.capText.classList.toggle('over', total > SALARY_CAP);
    }
    if (els.capFill) {
      els.capFill.style.width = `${Math.min(100, total)}%`;
      els.capFill.classList.toggle('over', total > SALARY_CAP);
    }
    if (els.capSub) {
      els.capSub.textContent = total > SALARY_CAP
        ? `$${total - SALARY_CAP} over cap`
        : `$${SALARY_CAP - total} left`;
    }
    if (els.provTotal) els.provTotal.textContent = picks.length ? prov.total.toFixed(2) : '0';
    if (els.scoreFill) els.scoreFill.style.width = `${Math.min(100, (prov.total / 90) * 100)}%`;
    if (els.scoreSub) {
      if (!picks.length) {
        els.scoreSub.innerHTML = 'Gold line <b>69</b> to win';
      } else {
        const bonusText = prov.connectionBonus ? `+${prov.connectionBonus}` : 'pts';
        const tail = picks.length === 5
          ? (prov.total > GOLD_LINE ? ' · clears Gold' : ` · ${(GOLD_LINE - prov.total).toFixed(1)} short`)
          : '';
        els.scoreSub.textContent = `${prov.value.toFixed(2)} ${bonusText}${tail}`;
      }
    }
    if (els.pairs) {
      els.pairs.innerHTML = '';
      if (!prov.pairs.length) {
        const li = document.createElement('li');
        li.className = 'hint';
        li.textContent = 'Bandmates in your lineup add +4 a pair, up to +16.';
        els.pairs.appendChild(li);
      } else {
        const byBand = {};
        for (const pair of prov.pairs) byBand[pair.band] = (byBand[pair.band] || 0) + 1;
        for (const [band, count] of Object.entries(byBand)) {
          const li = document.createElement('li');
          li.className = 'link-chip';
          li.textContent = `${band} link ×${count} · +${count * CONNECTION_PER_PAIR}`;
          els.pairs.appendChild(li);
        }
        if (prov.connectionBonus >= CONNECTION_CAP) {
          const li = document.createElement('li');
          li.className = 'hint';
          li.textContent = 'Connection bonus capped at +16.';
          els.pairs.appendChild(li);
        }
      }
    }
  }

  function renderSubmit() {
    if (!els.submit) return;
    const check = validateDraft(state.slots, state.byId);
    const filled = SLOTS.filter((s) => state.slots[s]).length;
    const total = capTotal(pickedPlayers());
    const draftReady = !isSignedIn()
      || (state.draft && state.draft.status === 'complete' && !state.swapSlot);
    els.submit.disabled = !check.ok || locked() || !draftReady || state.revealing;
    els.submit.textContent = locked() ? 'Band submitted' : 'Submit band';
    if (els.submitNote) {
      els.submitNote.textContent = locked()
        ? 'Locked for today. The CPU reveal is below; the board settles tonight.'
        : isSignedIn() && !state.draft
          ? 'Start the draft above. One band a day, locked once submitted.'
          : isSignedIn() && state.draft && state.draft.status !== 'complete'
            ? 'Finish the draft — five picks, CPUs between turns.'
            : state.swapSlot ? 'Swap the taken pick, then submit.'
            : filled < 5 ? 'Fill all five slots to submit. One band a day, locked once submitted.'
            : total > SALARY_CAP ? 'Over the $100 cap — swap somebody cheaper to submit.'
            : 'Under the cap with five drafted. Submitting locks it and reveals the CPUs.';
    }
  }

  function renderResult() {
    if (!els.result || !state.todayData) return;
    const d = state.todayData;
    const slotsMap = d.lineup && (d.lineup.slots || d.lineup);
    const picks = SLOTS.map((s2) => slotsMap && slotsMap[s2]).filter(Boolean).map((id) => state.byId[id]).filter(Boolean);
    if (!picks.length) return;
    const prov = d.provisional != null ? Number(d.provisional) : provisionalScore(picks).total;
    const score = d.settled && d.final != null ? Number(d.final) : prov;
    const r = state.cpuResult;
    els.result.hidden = false;
    const title = els.result.querySelector('[data-result-title]');
    const body = els.result.querySelector('[data-result-body]');
    if (body) body.innerHTML = '';
    const addP = (text) => {
      if (!body) return;
      const p = document.createElement('p');
      p.textContent = text;
      body.appendChild(p);
    };
    if (r) {
      if (title) {
        title.textContent = r.tier === 'cpu'
          ? `You beat the CPUs — ${score.toFixed(2)}`
          : r.gold ? `You beat the Gold line — ${score.toFixed(2)}`
          : `${score.toFixed(2)} — the Gold line is 69`;
      }
      const f = finalScore(picks);
      addP(`Career value ${f.value.toFixed(2)} + connection bonus ${f.connectionBonus} = ${score.toFixed(2)}. `
        + (r.tier === 'cpu'
          ? `Best CPU band: ${r.cpuBest.toFixed(2)}. Two wins today.`
          : r.gold
            ? `Best CPU band: ${r.cpuBest.toFixed(2)} — they take the top tier today. One win.`
            : `Best CPU band: ${r.cpuBest.toFixed(2)}.`));
      if (body) {
        const list = document.createElement('ul');
        list.className = 'cpu-results';
        for (const cpu of r.cpus) {
          const li = document.createElement('li');
          li.className = 'cpu-result';
          const head = document.createElement('div');
          head.className = 'cpu-result-head';
          const name = document.createElement('span');
          name.className = 'cpu-result-name';
          name.textContent = cpu.name;
          const sc = document.createElement('span');
          sc.className = 'cpu-result-score';
          sc.textContent = cpu.score.toFixed(2);
          head.append(name, sc);
          const picksLine = document.createElement('p');
          picksLine.className = 'cpu-result-picks';
          picksLine.textContent = cpu.picks.map((cp) => `${cp.name} $${cp.price}`).join(' · ');
          li.append(head, picksLine);
          list.appendChild(li);
        }
        body.appendChild(list);
      }
      renderShareResults(picks, { final: score, tier: r.tier });
    } else if (d.settled && d.final != null) {
      const final = Number(d.final);
      const f = finalScore(picks);
      const win = isWin(final);
      if (title) title.textContent = win ? `You beat the Gold line — ${final.toFixed(2)}` : `Settled at ${final.toFixed(2)} — the Gold line is 69`;
      addP(`Career value ${f.value.toFixed(2)} + connection bonus ${f.connectionBonus} = ${final.toFixed(2)}.`);
      renderShareResults(picks, { final });
    } else {
      if (title) title.textContent = `Projected score ${prov.toFixed(2)} — settles tonight`;
      addP('Your band is in for today. That projected score is your final score when the day settles.');
      removeShareResults();
    }
    renderBandCard(picks, d);
  }

  // Preload the result-card image so Facebook's scraper gets the
  // cached image instead of timing out on the cold render (all-games
  // rule, 2026-11-29). Fire-and-forget; failures swallowed.
  const preloadedFantasyCards = new Set();
  function preloadFantasyResultCard(code) {
    try {
      if (!code) return;
      const url = '/api/fantasy-card?r=' + encodeURIComponent(code);
      if (preloadedFantasyCards.has(url)) return;
      preloadedFantasyCards.add(url);
      let retried = false;
      const attempt = () => {
        fetch(url).then((res) => {
          if ((!res || !res.ok) && !retried) { retried = true; setTimeout(attempt, 3000); }
        }).catch(() => {
          if (!retried) { retried = true; setTimeout(attempt, 3000); }
        });
      };
      attempt();
    } catch {}
  }

  function renderShareResults(picks, f) {
    if (!els.result) return;
    const old = els.result.querySelector('[data-share-results]');
    const code = fantasyResultCode({
      date: today,
      finalScore: f.final,
      won: isWin(f.final),
      tier: f.tier || null,
      picks: picks.map((p) => p.member_id),
    });
    if (!code) { if (old) old.remove(); return; }
    preloadFantasyResultCard(code);
    const text = fantasyResultsShareText({
      date: today, picks, finalScore: f.final, win: isWin(f.final),
      tier: f.tier || null, handle: myHandle(),
    });
    const url = `https://sixdegreesofrock.com/fantasy?s=1&r=${code}`;
    let btn = old;
    if (!btn) {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tool-chip';
      btn.setAttribute('data-share-results', '');
      btn.textContent = 'Share results';
      const body = els.result.querySelector('[data-result-body]');
      if (body) body.after(btn);
      else els.result.appendChild(btn);
    }
    btn.onclick = () => shareResults(text, url);
  }

  function removeShareResults() {
    const old = els.result && els.result.querySelector('[data-share-results]');
    if (old) old.remove();
  }

  async function shareResults(text, url) {
    const copied = await copyText(text);
    try {
      if (navigator.share) {
        await navigator.share({ text, url });
        if (els.status) els.status.textContent = 'Shared!';
        return;
      }
    } catch {}
    if (els.status) els.status.textContent = copied
      ? 'Shared! If the app dropped the text, just paste — it is copied.'
      : 'Copy the card below and paste it where you share.';
  }

  function renderBandCard(picks, d) {
    if (!els.card) return;
    const prov = provisionalScore(picks);
    const final = d && d.settled && d.final != null ? d.final : null;
    const win = final != null ? final > GOLD_LINE : null;
    const text = fantasyShareText({
      date: today, picks, provisional: prov.total, final, win,
      tier: state.cpuResult ? state.cpuResult.tier : null, handle: myHandle(),
    });
    els.card.hidden = false;
    const pre = els.card.querySelector('[data-card-text]');
    if (pre) pre.textContent = text;
    if (els.shareBtn) els.shareBtn.onclick = () => shareBandCard(text);
    if (els.copyBtn) els.copyBtn.onclick = async () => {
      await copyText(text);
      if (els.status) els.status.textContent = 'Band card copied — paste it anywhere.';
    };
  }

  async function copyText(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
      return true;
    } catch { return false; }
  }

  async function shareBandCard(text) {
    const copied = await copyText(text);
    try {
      if (navigator.share) {
        await navigator.share({ text, url: 'https://sixdegreesofrock.com/fantasy?s=1' });
        if (els.status) els.status.textContent = 'Shared!';
        return;
      }
    } catch {}
    if (els.status) els.status.textContent = copied
      ? 'Shared! If the app dropped the text, just paste — it is copied.'
      : 'Copy the card below and paste it where you share.';
  }

  function renderCareer() {
    const d = state.todayData;
    if (!els.career || !d || !d.career) return;
    const wins = d.career.wins || 0;
    const tier = tierFor(wins);
    els.career.hidden = false;
    const winsEl = els.career.querySelector('[data-career-wins]');
    if (winsEl) winsEl.textContent = String(wins);
    const el = els.career.querySelector('[data-career-text]');
    if (el) {
      el.innerHTML = '';
      const b = document.createElement('b');
      b.textContent = tier ? `${tier} tier.` : 'Gold at 10 wins.';
      el.append(b, tier
        ? (winsToNextTier(wins) === 0 ? ' Top tier reached.' : ` ${winsToNextTier(wins)} more to Platinum.`)
        : ` Platinum at 25 — ${winsToNextTier(wins)} to go.`);
    }
    const bar = els.career.querySelector('[data-career-bar]');
    if (bar) {
      const pct = wins >= WINS_PLATINUM ? 100
        : wins >= WINS_GOLD ? ((wins - WINS_GOLD) / (WINS_PLATINUM - WINS_GOLD)) * 100
        : (wins / WINS_GOLD) * 100;
      bar.style.width = `${Math.min(100, pct)}%`;
    }
  }

  // Today's rows say Submitted with no score; settled rows show the
  // final score and WIN/LOSS. Nobody's lineup is ever hinted at.
  function renderBoards(entries, scope = 'daily') {
    const target = scope === 'weekly' ? els.boardWeekly : els.boardDaily;
    if (!target) return;
    target.innerHTML = '';
    const ranked = sortLeaderboard(normalizeLeaderboard(entries));
    if (!ranked.length) {
      const li = document.createElement('li');
      li.className = 'fantasy-board-empty';
      li.textContent = scope === 'weekly' ? 'No drafts this week yet.' : 'No drafts today yet — yours could be the first.';
      target.appendChild(li);
      return;
    }
    let goldLinePlaced = scope !== 'daily';
    const placeGoldLine = () => {
      const li = document.createElement('li');
      li.className = 'fantasy-gold-line';
      li.textContent = `Gold line ${GOLD_LINE}`;
      target.appendChild(li);
      goldLinePlaced = true;
    };
    ranked.forEach((e, i) => {
      const settled = e.score != null && !Number.isNaN(Number(e.score));
      if (!goldLinePlaced && settled && Number(e.score) <= GOLD_LINE) placeGoldLine();
      const li = document.createElement('li');
      const rank = document.createElement('span');
      rank.className = 'board-rank';
      rank.textContent = String(i + 1);
      const who = document.createElement('span');
      who.className = 'board-who';
      who.textContent = e.name || 'A rawker';
      if (scope === 'weekly' && e.playDate) {
        const small = document.createElement('small');
        try {
          small.textContent = new Date(`${e.playDate}T12:00:00`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
        } catch { small.textContent = e.playDate; }
        who.appendChild(small);
      }
      li.append(rank, who);
      if (settled && e.won != null) {
        const wl = document.createElement('span');
        wl.className = `board-wl ${e.won ? 'w' : 'l'}`;
        wl.textContent = e.won ? 'WIN' : 'LOSS';
        li.appendChild(wl);
      }
      const sc = document.createElement('span');
      if (settled) {
        sc.className = 'board-sc';
        sc.textContent = Number(e.score).toFixed(2);
      } else {
        sc.className = 'board-sc submitted';
        sc.textContent = 'Submitted';
      }
      li.appendChild(sc);
      target.appendChild(li);
    });
    if (!goldLinePlaced && ranked.some((e) => e.score != null)) placeGoldLine();
  }

  // Past games: most recent five, signed-in only.
  function renderHistory(history) {
    if (!els.pastGames) return;
    if (!isSignedIn() || !Array.isArray(history)) {
      els.pastGames.hidden = true;
      return;
    }
    els.pastGames.hidden = false;
    if (els.pastList) els.pastList.innerHTML = '';
    const recent = history.slice(0, 5);
    if (!recent.length) {
      if (els.pastEmpty) els.pastEmpty.hidden = false;
      return;
    }
    if (els.pastEmpty) els.pastEmpty.hidden = true;
    for (const game of recent) {
      const li = document.createElement('li');
      li.className = 'fantasy-past-game';
      const head = document.createElement('div');
      head.className = 'fantasy-past-head';
      const date = document.createElement('span');
      date.className = 'fantasy-past-date';
      try {
        date.textContent = new Date(`${game.date}T12:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      } catch { date.textContent = game.date; }
      const final = game.final != null ? Number(game.final) : null;
      const stamp = document.createElement('span');
      stamp.className = `fantasy-past-stamp${final == null ? ' is-pending' : game.won ? ' is-win' : ' is-loss'}`;
      stamp.textContent = final == null ? 'PENDING'
        : game.tier === 'cpu' ? 'BEAT CPUS' : game.won ? 'WIN' : 'LOSS';
      const score = document.createElement('span');
      score.className = 'fantasy-past-score';
      score.textContent = final != null ? final.toFixed(2) : Number(game.provisional || 0).toFixed(2);
      head.append(date, stamp, score);
      const picks = document.createElement('ul');
      picks.className = 'fantasy-past-picks';
      const names = document.createElement('li');
      names.textContent = (game.picks || []).map((p) => p.name || 'Unknown musician').join(' · ');
      picks.appendChild(names);
      li.append(head, picks);
      els.pastList.appendChild(li);
    }
  }

  function renderBoardsUnavailable() {
    for (const target of [els.boardDaily, els.boardWeekly]) {
      if (!target) continue;
      target.innerHTML = '';
      const li = document.createElement('li');
      li.className = 'fantasy-board-empty';
      li.textContent = 'Leaderboard unavailable right now — your draft still works.';
      target.appendChild(li);
    }
  }

  if (els.search) {
    els.search.addEventListener('input', () => { state.query = els.search.value; renderPool(); });
  }
  if (els.sort) {
    els.sort.addEventListener('change', () => { state.sort = els.sort.value; renderPool(); });
  }
  if (els.boardTabs) {
    els.boardTabs.forEach((tab) => {
      tab.addEventListener('click', () => {
        els.boardTabs.forEach((t) => {
          t.classList.toggle('is-active', t === tab);
          t.setAttribute('aria-pressed', t === tab ? 'true' : 'false');
        });
        const scope = tab.dataset.boardScope;
        if (els.boardDaily) els.boardDaily.hidden = scope !== 'daily';
        if (els.boardWeekly) els.boardWeekly.hidden = scope !== 'weekly';
      });
    });
  }
  if (els.draftStart) els.draftStart.addEventListener('click', startDraft);
  if (els.draftRescue) els.draftRescue.addEventListener('click', rescueDraft);
  if (els.submit) {
    els.submit.addEventListener('click', async () => {
      const check = validateDraft(state.slots, state.byId);
      if (!check.ok) {
        if (els.status) els.status.textContent = check.errors.join(' ');
        return;
      }
      if (!isSignedIn()) {
        try { sessionStorage.setItem('sdr_pending_fantasy', '1'); } catch {}
        saveDraft();
        window.location.href = '/?signin=game';
        return;
      }
      els.submit.disabled = true;
      if (els.status) els.status.textContent = 'Submitting your band…';
      try {
        const res = await fetch('/api/fantasy-play', {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${authToken()}` },
          body: JSON.stringify({ slots: { ...state.slots } }),
        });
        const data = await res.json().catch(() => ({}));
        if (!res.ok) {
          // Exclusivity race lost (or another clear server refusal):
          // show the server's words, grey the taken picks, reopen
          // those slots so the band can be fixed and resubmitted.
          if (Array.isArray(data.takenMemberIds)) state.realTaken = new Set(data.takenMemberIds);
          syncTaken();
          detectSwapSlot();
          const cleared = state.swapSlot ? [state.swapSlot] : clearTakenPicks();
          if (els.status) {
            els.status.textContent = data.error
              || 'That band could not be submitted. Check your picks and try again.';
          }
          if (!cleared.length && data.code === 'member_taken') {
            loadToday().catch(() => {});
          }
          renderAll();
          return;
        }
        state.cpuResult = data.cpuResult || null;
        state.submitted = { lineup: { ...state.slots }, provisional: data.provisional };
        state.todayData = { ...state.todayData, lineup: { ...state.slots }, provisional: data.provisional, settled: false };
        for (const id of Object.values(state.slots)) if (id) state.taken.add(id);
        try { localStorage.removeItem('sdr-fantasy-draft'); } catch {}
        if (els.status) els.status.textContent = '';
        renderResult();
        renderAll();
        loadToday().catch(() => {});
      } catch (err) {
        console.error('fantasy submit failed', err);
        els.submit.disabled = false;
        if (els.status) els.status.textContent = 'Could not reach the server — your band is saved on this device. Try submitting again in a moment.';
      }
    });
  }
}
