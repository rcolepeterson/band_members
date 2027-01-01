// Fantasy Band Game — pure-function tests (node --test).
// Imports the scoring/draft-rule functions from the page's own module
// (../fantasy/fantasy-game.mjs) and the shipped pool data, so the tests
// verify the exact code and data that ship.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  GOLD_LINE, SALARY_CAP,
  connectionPairs, connectionBonus, provisionalScore, finalScore,
  isWin, capTotal, movePick, removePick, canFillSlot, validateDraft,
  canSubmit, sortLeaderboard, normalizeLeaderboard, playsLine, displayBands, leadBand,
  miniBandLine, tierFor,
  winsToNextTier, SLOTS, initials, sortPool, sinkTaken, surname,
} from '../fantasy/fantasy-game.mjs';

const pool = JSON.parse(readFileSync(new URL('../fantasy/pool.json', import.meta.url), 'utf8'));
const byId = Object.fromEntries(pool.map((p) => [p.member_id, p]));
const byName = Object.fromEntries(pool.map((p) => [p.name, p]));
const pick = (name) => byName[name];

// --- connection pairs -----------------------------------------------------

test('connectionPairs finds a shared band and names it', () => {
  const pairs = connectionPairs([
    pick('Chris Cornell'), pick('Eddie Vedder'), pick('John Bonham'),
  ]);
  // Cornell + Vedder share Temple of the Dog; Bonham shares nothing here.
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].a, 'Chris Cornell');
  assert.equal(pairs[0].b, 'Eddie Vedder');
  assert.equal(pairs[0].band, 'Temple of the Dog');
});

test('connectionPairs is empty when nobody played together', () => {
  const pairs = connectionPairs([
    pick('John Bonham'), pick('Neil Peart'), pick('Freddie Mercury'),
  ]);
  assert.deepEqual(pairs, []);
});

test('connectionPairs counts each pair once and picks the first shared band alphabetically', () => {
  // Page + Plant share Led Zeppelin, Jimmy Page & Robert Plant and more.
  const pairs = connectionPairs([pick('Jimmy Page'), pick('Robert Plant')]);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].band, 'Jimmy Page & Robert Plant');
});

test('connectionBonus is +4 a pair, capped at +16', () => {
  assert.equal(connectionBonus([]), 0);
  assert.equal(connectionBonus([1, 2, 3].map((i) => ({ a: `a${i}`, b: `b${i}`, band: 'X' }))), 12);
  const ten = Array.from({ length: 10 }, (_, i) => ({ a: `a${i}`, b: `b${i}`, band: 'X' }));
  assert.equal(connectionBonus(ten), 16);
});

// --- provisional score ------------------------------------------------------

test('provisionalScore is sum(V) + bonus', () => {
  // Pearl Jam core: Vedder 21.16 + McCready 36.16 + Gossard 27.36 +
  // Ament 28.16 + Cameron 32.73 = 145.57. Every pair shares Pearl Jam
  // (10 pairs) so the bonus caps at +16, not +40.
  const five = ['Eddie Vedder', 'Mike McCready', 'Stone Gossard', 'Jeff Ament', 'Matt Cameron'].map(pick);
  const prov = provisionalScore(five);
  assert.equal(prov.value, 145.57);
  assert.equal(prov.pairs.length, 10);
  assert.equal(prov.connectionBonus, 16);
  assert.equal(prov.total, 161.57);
});

test('provisionalScore of five loners is just sum(V)', () => {
  const five = ['John Bonham', 'Neil Peart', 'Freddie Mercury', 'Jimi Hendrix', 'Lemmy Kilmister'].map(pick);
  const prov = provisionalScore(five);
  assert.equal(prov.pairs.length, 0);
  assert.equal(prov.connectionBonus, 0);
  assert.equal(prov.total, 63.07); // 15.11 + 6.95 + 10 + 16.6 + 14.41, rounded
});

// --- final score (crowd-split retired 2026-12-22) -------------------------

test('finalScore is career value + connection bonus, exactly the projection', () => {
  const five = ['Eddie Vedder', 'Mike McCready', 'Stone Gossard', 'Jeff Ament', 'Matt Cameron'].map(pick);
  const f = finalScore(five);
  assert.equal(f.final, 161.57);
  assert.equal(f.final, provisionalScore(five).total);
  assert.equal(f.win, true);
});

test('finalScore never waters a pick down, however shared', () => {
  // A lone pick keeps its full V; there is no shares argument anymore.
  const f = finalScore([pick('Neil Peart')]);
  assert.equal(f.final, pick('Neil Peart').V);
  assert.equal(f.crowdDelta, undefined);
});

test('win is strictly greater than 69', () => {
  assert.equal(isWin(69), false);
  assert.equal(isWin(69.01), true);
  assert.equal(isWin(68.99), false);
});

// --- cap and draft rules ----------------------------------------------------

test('capTotal sums prices; the all-star five cost $235', () => {
  const five = ['Mike McCready', 'Matt Cameron', 'Chris Cornell', 'Stone Gossard', 'Duff McKagan'].map(pick);
  assert.equal(capTotal(five), 235);
  assert.ok(capTotal(five) > SALARY_CAP);
});

test('movePick moves a player to the second slot — never duplicates', () => {
  let slots = { V: null, G: null, B: null, D: null, W: null };
  const cobain = pick('Kurt Cobain').member_id; // eligible G + V
  slots = movePick(slots, 'V', cobain);
  assert.equal(slots.V, cobain);
  slots = movePick(slots, 'G', cobain); // last choice wins
  assert.equal(slots.G, cobain);
  assert.equal(slots.V, null);
  const filled = Object.values(slots).filter(Boolean);
  assert.equal(new Set(filled).size, filled.length);
});

test('removePick clears only that slot', () => {
  const id = pick('Flea').member_id;
  const slots = removePick({ V: null, G: null, B: id, D: null, W: null }, 'B');
  assert.deepEqual(slots, { V: null, G: null, B: null, D: null, W: null });
});

test('canFillSlot: named slots need the letter, wild card takes anyone', () => {
  assert.equal(canFillSlot(pick('Neil Peart'), 'D'), true);
  assert.equal(canFillSlot(pick('Neil Peart'), 'V'), false);
  assert.equal(canFillSlot(pick('Neil Peart'), 'W'), true);
  assert.equal(canFillSlot(pick('Ray Manzarek'), 'W'), true);
  assert.equal(canFillSlot(pick('Ray Manzarek'), 'G'), false);
  assert.equal(canFillSlot(pick('Kurt Cobain'), 'G'), true);
  assert.equal(canFillSlot(pick('Kurt Cobain'), 'V'), true);
  assert.equal(canFillSlot(pick('Kurt Cobain'), 'B'), false);
});

test('validateDraft rejects an incomplete draft', () => {
  const slots = { V: pick('Robert Plant').member_id, G: null, B: null, D: null, W: null };
  const v = validateDraft(slots, byId);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /five slots/);
});

test('validateDraft rejects an over-cap draft', () => {
  const slots = {
    V: pick('Chris Cornell').member_id, // 45
    G: pick('Mike McCready').member_id, // 50
    B: pick('Jeff Ament').member_id, // 45
    D: pick('Matt Cameron').member_id, // 50
    W: pick('Dave Grohl').member_id, // 45
  };
  const v = validateDraft(slots, byId);
  assert.equal(v.ok, false);
  assert.equal(v.total, 235);
  assert.match(v.errors.join(' '), /over the \$100 cap/);
});

test('validateDraft rejects a player in a slot they cannot play', () => {
  const slots = {
    V: pick('Neil Peart').member_id, // drums only
    G: pick('Jimmy Page').member_id,
    B: pick('Flea').member_id,
    D: pick('John Bonham').member_id,
    W: pick('Dave Grohl').member_id,
  };
  const v = validateDraft(slots, byId);
  assert.equal(v.ok, false);
  assert.match(v.errors.join(' '), /cannot play Vocalist/);
});

test('validateDraft accepts a legal $100-or-less draft', () => {
  // Plant 30 + Page 40 + Newsted 25 ... over; use a cheap legal five:
  // Roth 15 + EVH 15 + Deacon 10 + Peart 10 + Buckingham 10 = 60.
  const slots = {
    V: pick('David Lee Roth').member_id,
    G: pick('Edward Van Halen').member_id,
    B: pick('John Deacon').member_id,
    D: pick('Neil Peart').member_id,
    W: pick('Lindsey Buckingham').member_id,
  };
  const v = validateDraft(slots, byId);
  assert.equal(v.ok, true);
  assert.equal(v.total, 60);
});

test('canSubmit (ghosted-submit rule): false until five filled within $100', () => {
  const empty = { V: null, G: null, B: null, D: null, W: null };
  assert.equal(canSubmit(empty, byId), false);
  const four = {
    V: pick('David Lee Roth').member_id, G: pick('Edward Van Halen').member_id,
    B: pick('John Deacon').member_id, D: pick('Neil Peart').member_id, W: null,
  };
  assert.equal(canSubmit(four, byId), false);
  const legal = { ...four, W: pick('Lindsey Buckingham').member_id };
  assert.equal(canSubmit(legal, byId), true);
  const over = {
    V: pick('Chris Cornell').member_id, G: pick('Mike McCready').member_id,
    B: pick('Jeff Ament').member_id, D: pick('Matt Cameron').member_id,
    W: pick('Dave Grohl').member_id,
  };
  assert.equal(canSubmit(over, byId), false);
});

// --- leaderboard order ------------------------------------------------------

test('sortLeaderboard: unsettled Submitted rows sink, ordered by submission', () => {
  const entries = [
    { name: 'SubmittedLate', score: null, connectionBonus: null, submittedAt: '2026-11-07T18:00:00Z' },
    { name: 'Settled', score: 60, connectionBonus: 4, submittedAt: '2026-11-07T20:00:00Z' },
    { name: 'SubmittedEarly', score: null, connectionBonus: null, submittedAt: '2026-11-07T09:00:00Z' },
  ];
  assert.deepEqual(
    sortLeaderboard(entries).map((e) => e.name),
    ['Settled', 'SubmittedEarly', 'SubmittedLate'],
  );
});

test('sortLeaderboard: score desc, then connection bonus, then earliest submission', () => {
  const entries = [
    { name: 'Late', score: 70, connectionBonus: 8, submittedAt: '2026-11-07T18:00:00Z' },
    { name: 'Early', score: 70, connectionBonus: 8, submittedAt: '2026-11-07T09:00:00Z' },
    { name: 'Connected', score: 70, connectionBonus: 16, submittedAt: '2026-11-07T19:00:00Z' },
    { name: 'Top', score: 71, connectionBonus: 0, submittedAt: '2026-11-07T19:00:00Z' },
    { name: 'Bottom', score: 60, connectionBonus: 16, submittedAt: '2026-11-07T08:00:00Z' },
  ];
  const ranked = sortLeaderboard(entries).map((e) => e.name);
  assert.deepEqual(ranked, ['Top', 'Connected', 'Early', 'Late', 'Bottom']);
});

// --- card display -----------------------------------------------------------

test('playsLine comes from real slot eligibility', () => {
  assert.equal(playsLine(pick('Jason Newsted')), 'Bass · Vocals');
  assert.equal(playsLine(pick('Kurt Cobain')), 'Guitar · Vocals');
  assert.equal(playsLine(pick('John Paul Jones')), 'Bass · Guitar');
  assert.equal(playsLine(pick('Neil Peart')), 'Drums');
  // Wild-card-only Ray Manzarek (keyboards) shows his instrument.
  assert.equal(playsLine(pick('Ray Manzarek')), 'Keyboards');
});

test('displayBands appends Newsted (Founder) as a 4th line', () => {
  const lines = displayBands(pick('Jason Newsted'));
  assert.equal(lines.length, 4);
  assert.equal(lines[3], 'Newsted (Founder)');
  assert.deepEqual(lines.slice(0, 3), [
    'Metallica (Member)', 'Echobrain (Founder)', 'Flotsam and Jetsam (Founder)',
  ]);
});

test('displayBands does not duplicate an own band already in the top 3', () => {
  const lines = displayBands(pick('Stevie Nicks'));
  assert.equal(lines.length, 3);
  assert.ok(lines.includes('Stevie Nicks (Founder)'));
});

test('displayBands appends an own band for exactly one player in the pool', () => {
  const appended = pool.filter((p) => displayBands(p).length > (p.top3 || []).length).map((p) => p.name);
  assert.deepEqual(appended, ['Jason Newsted']);
});

// Aaron, 2026-12-25: Cornell's mini card read "Alice Mudgarden"
// (all_bands is alphabetical) while the opened card leads with
// Soundgarden. "SG should be the main band on the small card. MG
// was a one off." The mini face leads with the big card's band.
test('mini lead band is the main band, not the alphabetical first', () => {
  assert.equal(miniBandLine(pick('Chris Cornell')), 'Soundgarden +3');
  assert.equal(miniBandLine(pick('Layne Staley')), 'Alice in Chains +6');
  assert.equal(miniBandLine(pick('Kurt Cobain')), 'Nirvana +6');
  assert.equal(miniBandLine(pick('Robert Plant')), 'Led Zeppelin +11');
});

test('mini lead band matches the opened card lead for every player', () => {
  for (const p of pool) {
    const bigLead = displayBands(p)[0].replace(/ \([^)]*\)$/, '');
    assert.equal(leadBand(p), bigLead, `${p.name}: mini lead must match big-card lead`);
    assert.ok(miniBandLine(p).startsWith(bigLead), `${p.name}: mini line starts with ${bigLead}`);
  }
  // The alphabetical-first bug misled most of the pool; pin the
  // scale so a data reorder can't quietly bring it back.
  const changed = pool.filter((p) => leadBand(p) !== (p.all_bands || [])[0]);
  assert.equal(changed.length, 74);
});

// Aaron's rulings, 2026-12-25: "Flea - RHCP, Mike - PJ, Sammy -
// VH." Their top3 order in pool.json puts the ruled band first, so
// the mini card and the opened card lead with the same band. It is
// display order only: V, price, and all_bands (the connection
// bonus input) are pinned unchanged.
test("Aaron's lead-band rulings: Flea RHCP, McCready Pearl Jam, Hagar Van Halen", () => {
  const rulings = [
    ['Flea', 'Red Hot Chili Peppers +5', 'Red Hot Chili Peppers (Member)', 21.38, 35],
    ['Mike McCready', 'Pearl Jam +8', 'Pearl Jam (Founder)', 36.16, 50],
    ['Sammy Hagar', 'Van Halen +5', 'Van Halen (Member)', 17.38, 30],
  ];
  for (const [name, mini, big, v, price] of rulings) {
    const p = pick(name);
    assert.equal(miniBandLine(p), mini, `${name} mini card`);
    assert.equal(displayBands(p)[0], big, `${name} opened card`);
    assert.equal(p.V, v, `${name} value unchanged`);
    assert.equal(p.price0, price, `${name} price unchanged`);
  }
});

test('renderPool uses miniBandLine, never all_bands[0]', () => {
  const game = readFileSync(new URL('../fantasy/fantasy-game.mjs', import.meta.url), 'utf8');
  const poolBody = game.slice(game.indexOf('function renderPool()'), game.indexOf('function connectionNote'));
  assert.ok(poolBody.includes('band.textContent = miniBandLine(p)'), 'mini face shows the main band');
  assert.ok(!poolBody.includes('bands[0]'), 'alphabetical first band is gone from the mini face');
});

// --- tiers ------------------------------------------------------------------

test('tiers: Gold at 10 wins, Platinum at 25', () => {
  assert.equal(tierFor(0), null);
  assert.equal(tierFor(9), null);
  assert.equal(tierFor(10), 'Gold');
  assert.equal(tierFor(24), 'Gold');
  assert.equal(tierFor(25), 'Platinum');
  assert.equal(winsToNextTier(0), 10);
  assert.equal(winsToNextTier(10), 15);
  assert.equal(winsToNextTier(25), 0);
});

// --- shipped pool data ------------------------------------------------------

test('pool.json: 100 players, 20 per primary slot, unique ids', () => {
  assert.equal(pool.length, 100);
  const bySlot = {};
  for (const p of pool) bySlot[p.slot] = (bySlot[p.slot] || 0) + 1;
  assert.deepEqual(bySlot, { V: 20, G: 20, B: 20, D: 20, W: 20 });
  assert.equal(new Set(pool.map((p) => p.member_id)).size, 100);
});

test('pool.json: prices in $5 steps; top-5 sum is $235', () => {
  for (const p of pool) {
    assert.equal(p.price0 % 5, 0, `${p.name} price ${p.price0} is not a $5 step`);
    assert.ok(p.price0 >= 5 && p.price0 <= 50, `${p.name} price ${p.price0} out of range`);
  }
  const top5 = [...pool].map((p) => p.price0).sort((a, b) => b - a).slice(0, 5);
  assert.deepEqual(top5, [50, 50, 45, 45, 45]);
  assert.equal(top5.reduce((a, b) => a + b, 0), 235);
});

test('pool.json: every row has the fields the page needs', () => {
  for (const p of pool) {
    for (const key of ['name', 'V', 'price0', 'top3', 'all_bands', 'eligible', 'member_id', 'inst', 'slot']) {
      assert.ok(key in p, `${p.name} missing ${key}`);
    }
    assert.ok(p.V > 0, `${p.name} has no value`);
    assert.ok(Array.isArray(p.top3) && p.top3.length >= 1, `${p.name} has no top bands`);
    assert.ok((p.eligible || []).every((letter) => ['V', 'G', 'B', 'D', 'W'].includes(letter)));
  }
});

test('pool.json: the two Roger Taylors are separate nodes with separate prices', () => {
  const queen = pick('Roger Taylor (Queen)');
  const duran = pick('Roger Taylor (Duran Duran)');
  assert.notEqual(queen.member_id, duran.member_id);
  assert.equal(queen.price0, 25);
  assert.equal(duran.price0, 20);
  assert.deepEqual(queen.all_bands, ['Band Aid 30', 'Hale & Pace and the Stonkers', 'Queen', 'Queen + Paul Rodgers', 'The Cross']);
  assert.deepEqual(duran.all_bands, ['Arcadia', 'Duran Duran']);
});

test('GOLD_LINE is the locked 69', () => {
  assert.equal(GOLD_LINE, 69);
  assert.equal(SLOTS.length, 5);
});

// --- normalizeLeaderboard: the pills regression ---------------------------
// fantasy-play GET returns leaderboard as an OBJECT {scope, date, total,
// entries}; loadToday used to hand that object straight to
// sortLeaderboard, whose [...entries] threw "entries is not iterable"
// — loadToday's catch wrote "Leaderboard unavailable" into BOTH boards
// and loadWeekly() never ran, so the pills looked dead.

test('normalizeLeaderboard unwraps the fantasy-play GET object shape', () => {
  const entries = [
    { name: 'A', score: 50, connectionBonus: 4, submittedAt: '2026-11-08T10:00:00Z' },
    { name: 'B', score: 72.4, connectionBonus: 8, submittedAt: '2026-11-08T09:00:00Z' },
  ];
  const shaped = { scope: 'daily', date: '2026-11-08', total: 2, entries };
  assert.deepEqual(normalizeLeaderboard(shaped), entries);
});

test('normalizeLeaderboard passes an entries array through untouched', () => {
  const entries = [{ name: 'A', score: 50 }];
  assert.equal(normalizeLeaderboard(entries), entries);
});

test('normalizeLeaderboard tolerates null, undefined, and objects without entries', () => {
  assert.deepEqual(normalizeLeaderboard(null), []);
  assert.deepEqual(normalizeLeaderboard(undefined), []);
  assert.deepEqual(normalizeLeaderboard({}), []);
  assert.deepEqual(normalizeLeaderboard({ scope: 'daily', total: 0 }), []);
  assert.deepEqual(normalizeLeaderboard('nope'), []);
});

test('the old repro now sorts fine: GET-shaped daily board ranks by score', () => {
  // The exact shape fantasy-play GET returns, with the weekly board's
  // different entries beside it — the two boards must come out different.
  const daily = normalizeLeaderboard({
    scope: 'daily', date: '2026-11-08', total: 2,
    entries: [
      { name: 'Low', score: 41.57, connectionBonus: 0, submittedAt: '2026-11-07T10:00:00Z' },
      { name: 'High', score: 72.4, connectionBonus: 12, submittedAt: '2026-11-08T10:00:00Z' },
    ],
  });
  const weekly = normalizeLeaderboard([
    { name: 'Week', score: 60.1, connectionBonus: 4, submittedAt: '2026-11-02T10:00:00Z' },
  ]);
  const rankedDaily = sortLeaderboard(daily);
  assert.equal(rankedDaily[0].name, 'High');
  assert.equal(rankedDaily[1].name, 'Low');
  assert.notDeepEqual(
    sortLeaderboard(weekly).map((e) => e.name),
    rankedDaily.map((e) => e.name),
  );
});

test('sortLeaderboard never sees a bare object from the page anymore', () => {
  // Pin the call sites: loadToday, loadWeekly, and the submit handler
  // all normalize before rendering — no renderBoards call passes a
  // raw data.leaderboard object.
  const body = readFileSync(new URL('../fantasy/fantasy-game.mjs', import.meta.url), 'utf8');
  assert.ok(body.includes('renderBoards(normalizeLeaderboard(data.leaderboard))'));
  assert.ok(body.includes("renderBoards(normalizeLeaderboard(data.leaderboard || data.entries || data), 'weekly')"));
  assert.ok(body.includes('renderBoards(normalizeLeaderboard(data.leaderboard))'));
  assert.ok(!body.includes('renderBoards(data.leaderboard || [])'), 'the throwing call site must be gone');
});

// --- overhaul: mini cards, taken sinking -----------------------------------

test('initials builds the card monogram', () => {
  assert.equal(initials('Layne Staley'), 'LS');
  assert.equal(initials('St. Vincent'), 'V');
  assert.equal(initials('Flea'), 'F');
});

// Aaron, 2026-12-22 (fantasy-card-fit-v1): mini pool cards dropped
// the monogram badge — name + band line (2 lines max) + price +
// points — because long names spilled over the card edge and the
// cards ran too long. The opened big card keeps its badge.
test('mini pool face has no badge and clamps name/band inside the card', () => {
  const game = readFileSync(new URL('../fantasy/fantasy-game.mjs', import.meta.url), 'utf8');
  const poolBody = game.slice(game.indexOf('function renderPool()'), game.indexOf('function connectionNote'));
  assert.ok(!poolBody.includes('card-mono'), 'mini card must not render the monogram badge');
  assert.ok(poolBody.includes('card.append(name, band)'), 'mini face is name + band, then tag/foot');
  const openBody = game.slice(game.indexOf('function openCard(p)'), game.indexOf('function closeCard()'));
  assert.ok(openBody.includes("mono.className = 'card-mono'"), 'opened card keeps its badge');

  const page = readFileSync(new URL('../fantasy/index.html', import.meta.url), 'utf8');
  const bandRule = page.match(/\.fantasy-card-band\{[^}]+\}/)[0];
  assert.match(bandRule, /-webkit-line-clamp:2/, 'band line caps at 2 lines with ellipsis');
  assert.match(bandRule, /overflow-wrap:break-word/, 'long band words break inside the card');
  const nameRule = page.match(/\.fantasy-card-name\{[^}]+\}/)[0];
  assert.match(nameRule, /overflow-wrap:break-word/, 'long surnames break inside the card, never spill');
  assert.match(nameRule, /-webkit-line-clamp:3/, 'name caps at 3 lines on the phone face');
  assert.ok(!/overflow-wrap:normal/.test(nameRule), 'the spilling overflow-wrap:normal is gone');
});

test('sortPool defaults to best value and supports the sandbox orders', () => {
  const cheap = { name: 'Cheap', V: 10, price0: 10, member_id: 'a' };
  const star = { name: 'Star', V: 18, price0: 45, member_id: 'b' };
  assert.deepEqual(sortPool([star, cheap], 'value').map((p) => p.name), ['Cheap', 'Star']);
  assert.deepEqual(sortPool([cheap, star], 'pts').map((p) => p.name), ['Star', 'Cheap']);
  assert.deepEqual(sortPool([star, cheap], 'priceAsc').map((p) => p.name), ['Cheap', 'Star']);
});

test('sinkTaken: available first, your picks next, already-picked last', () => {
  const mk = (id) => ({ member_id: id, name: id });
  const list = [mk('taken1'), mk('free1'), mk('mine'), mk('free2'), mk('taken2')];
  const out = sinkTaken(list, new Set(['mine']), new Set(['taken1', 'taken2']));
  assert.deepEqual(out.map((p) => p.member_id), ['free1', 'free2', 'mine', 'taken1', 'taken2']);
});

test('surname: chip-short last name, particles and parentheticals handled', () => {
  assert.equal(surname('Lindsey Buckingham'), 'Buckingham');
  assert.equal(surname('Edward Van Halen'), 'Van Halen');
  assert.equal(surname('Roger Taylor (Duran Duran)'), 'Taylor');
  assert.equal(surname('Roger Taylor (Queen)'), 'Taylor');
  assert.equal(surname('Tom DeLonge'), 'DeLonge');
  assert.equal(surname(''), '');
});
