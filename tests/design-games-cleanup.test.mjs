// design-border-cleanup-v1, games slice: Daily/Solo, Rawkle, Cards,
// Fantasy share background-shift panels, 7% row lines, and borders only
// for selection/focus/state/inputs — without touching tiles, playing
// cards, game-state colors, the Fantasy pool, or the Rawkle ad landings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = (p) => readFileSync(join(root, p), 'utf8');
const games = {
  daily: src('daily/index.html'),
  board: src('scripts/six-degrees-game.mjs'),
  rawkle: src('rawkle/index.html'),
  cards: src('cards/index.html'),
  fantasy: src('fantasy/index.html'),
  fantasyJs: src('fantasy/fantasy-game.mjs'),
};
// The cleanup block in each file, from its marker to the end of the style.
function cleanupBlock(text) {
  const i = text.indexOf('design-border-cleanup-v1 games');
  assert.ok(i !== -1, 'cleanup marker must exist');
  // Later passes (daily-oneview-v1) append after the cleanup; stop there.
  return text.slice(i, i + 4000).split('daily-oneview-v1')[0];
}

test('every game carries the cleanup and its meta pixel', () => {
  for (const [name, text] of Object.entries(games)) {
    assert.ok(text.includes('design-border-cleanup-v1 games'), name);
  }
  for (const name of ['daily', 'rawkle', 'cards', 'fantasy']) {
    assert.ok(games[name].includes('<script src="/scripts/meta-pixel.js"></script>'), name);
  }
});

test('new cleanup CSS declares no text under 12px and no Hinge status colors', () => {
  for (const [name, text] of Object.entries(games)) {
    const block = cleanupBlock(text).split('</style>')[0];
    for (const m of block.matchAll(/font-size:\s*([0-9.]+)px/g)) {
      assert.ok(Number(m[1]) >= 12, `${name} font-size ${m[1]}px`);
    }
    assert.ok(!block.includes('#27b8ff'), `${name} Hinge blue`);
  }
});

test('Daily/Solo: borderless panels, state and Practice borders kept', () => {
  assert.ok(games.daily.includes('.game-modal-card{border:0}'));
  assert.ok(games.daily.includes('.game-mode:has(input:checked){border-color:rgba(82,174,182,.55)'));
  assert.ok(games.board.includes('.sd-mode[aria-current]{border-color:var(--color-primary)'));
  // Traffic lights and the amber Practice state border are not recolored.
  assert.ok(games.board.includes('.game-daily-option.is-good{border-color:var(--sd-good);background:var(--sd-good)'));
  assert.ok(games.board.includes('border:1px solid color-mix(in srgb,var(--sd-practice) 65%,transparent)'));
  assert.ok(!cleanupBlock(games.board).includes('.sd-practice-banner{'));
  assert.ok(games.board.includes('.sd-guest-btn{display:block;border-radius:999px;border:none;background:#e0a63a'));
});

test('Rawkle tiles, keyboard, gold controls, and ad landings preserved', () => {
  assert.ok(games.rawkle.includes('border: 2px solid var(--tile-border)'));
  assert.ok(games.rawkle.includes('.t.correct { background: var(--gold); border-color: var(--gold); color: #23160a; }'));
  assert.ok(games.rawkle.includes('.key.correct { background: var(--gold); color: #23160a; }'));
  assert.ok(games.rawkle.includes('body:not(.ad-landing) .btn.gold { background: var(--gold)'));
  assert.ok(games.rawkle.includes('Never miss a Rawkle'));
  for (const landing of ['rawkle/pearl-jam/index.html', 'rawkle/alice-in-chains/index.html']) {
    const text = src(landing);
    assert.ok(!text.includes('design-border-cleanup-v1'), landing);
    assert.ok(text.includes('<script src="/scripts/meta-pixel.js"></script>'), landing);
    assert.ok(text.includes('RawkleAdSolve'), landing);
  }
});

test('Cards keep card edges and gold Share / blue Deal; stats tabular right', () => {
  assert.ok(games.cards.includes('border: 1px solid var(--card-line);'));
  assert.ok(games.cards.includes('.hand-card.playable { border-color: var(--card-cyan); }'));
  assert.ok(games.cards.includes('.gameover-actions .deal-btn { border: 1px solid rgba(143,232,246,.55)'));
  assert.ok(games.cards.includes('.stats-strip strong { display: inline-block; min-width: 2ch; text-align: right; font-variant-numeric: tabular-nums; }'));
});

test('Fantasy real leaderboard: header, right tabular, em dash, Gold line 69', () => {
  assert.ok(games.fantasy.includes('.fantasy-board-num{text-align:right;font-variant-numeric:tabular-nums}'));
  assert.ok(games.fantasy.includes('grid-template-columns:minmax(0,1fr) 104px 64px'));
  assert.ok(games.fantasy.includes('border-top:1px solid rgba(245,194,107,.65);color:#f5c26b'));
  assert.ok(games.fantasyJs.includes("['Player', false], ['Connections', true], ['Score', true]"));
  assert.ok(games.fantasyJs.includes("e.connectionBonus == null ? '—'"));
  assert.ok(games.fantasyJs.includes("scoreValue == null ? '—' : scoreValue.toFixed(2)"));
  assert.ok(games.fantasyJs.includes('export const GOLD_LINE = 69;'));
  assert.ok(games.fantasyJs.includes("let goldLinePlaced = scope !== 'daily';"));
  // Pool-compact grid/sizing untouched, no repeat(n,1fr) blowout added.
  assert.ok(games.fantasy.includes('.fantasy-pool{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:var(--space-2)}'));
  assert.ok(!cleanupBlock(games.fantasy).includes('repeat('));
});

test('inputs keep a strong border in every game', () => {
  for (const name of ['daily', 'board', 'rawkle', 'cards', 'fantasy']) {
    assert.ok(cleanupBlock(games[name]).includes('rgba(225,244,255,.55)'), name);
  }
});
