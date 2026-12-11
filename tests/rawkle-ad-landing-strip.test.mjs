// Stripped Rawkle ad landings v2 (Paul + Aaron, 2026-12-10): normal
// masthead, prompt, board, one-tap keyboard; payoff after the solve.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFileSync(join(root, p), 'utf8');
const pages = [
  ['rawkle/pearl-jam/index.html', 'Pearl Jam', 'PE_RL J_M', 'pearl-jam'],
  ['rawkle/alice-in-chains/index.html', 'Alice in Chains', 'ALI_E IN _HAINS', 'alice-in-chains'],
];
for (const [path, answer, prefill, slug] of pages) {
  test(`${slug} landing is stripped and routed to its own board`, () => {
    const src = read(path);
    assert.ok(src.includes('<p class="prompt">Name this band 👇</p>'));
    assert.ok(src.includes('<p class="wordmark">Six Degrees of Rock</p>'));
    assert.ok(src.includes('<h1>RAWKLE</h1>'));
    assert.ok(src.includes('<p class="byline">Rawkle by Six Degrees</p>'));
    assert.ok(src.includes('class="mark"'));
    assert.ok(!src.includes('puzzle-line') && !src.includes('count-line'));
    assert.ok(!src.includes('How to play') && !src.includes('Practice round'));
    assert.ok(src.includes(`var PRACTICE_ANSWER = "${answer}";`));
    assert.ok(src.includes(`var PREFILL = "${prefill}";`));
    assert.ok(src.includes('gameQuery.set("ad", "1")'));
    assert.ok(!src.includes('PLAY NOW'));
    assert.ok(!src.includes('Play fullscreen'));
    assert.ok(!src.includes("doesn’t count") && !src.includes("doesn't count"));
    assert.ok(!src.includes('site-footer'));
    assert.ok(src.includes("<h2>You got it 🤘 Ready for today's band?</h2>"));
    assert.ok(src.includes(">Play Today's Rawkle</a>"));
    assert.ok(src.includes('fetch("/api/game-reminder-signup"'));
    assert.ok(src.includes('body.solved #game { display:none; }'));
    assert.ok(src.includes('typeof window.fbq === "function"'));
    assert.ok(src.includes('"RawkleAdSolve"'));
    assert.ok(!/fbq\(["']init["']/.test(src), 'no invented Meta dataset id');
  });
}
test('shared game strips only a valid ad board', () => {
  const src = read('rawkle/index.html');
  assert.ok(src.includes('body.ad-landing #help-overlay'));
  assert.ok(src.includes('body.ad-landing #toolbar'));
  assert.ok(src.includes('if (!hideHelp && !adLanding) openHelp();'));
  assert.ok(src.includes('adRequested = adQuery.get("ad") === "1";'));
  assert.ok(src.includes('if (!adLanding) endEl.classList.add("show");'));
  assert.ok(src.includes('current = adPattern.flat;'));
  assert.ok(src.includes('ri === 2 && !adLanding) rowEl.appendChild(makeKey("Enter"'));
  assert.ok(src.includes('ri === 2 && !adLanding) rowEl.appendChild(makeKey("⌫"'));
  assert.ok(src.includes('if (adLanding && (action === "enter" || action === "back")) return;'));
  assert.ok(src.includes('if (adLanding) { submitGuess(); return; }'));
});
