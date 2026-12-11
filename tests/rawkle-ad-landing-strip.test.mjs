// Stripped Rawkle ad landings v3 (Paul + Aaron, 2026-12-10): normal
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
    assert.ok(src.includes('border:0; background:transparent;'), 'iframe itself transparent');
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
test('ad frame is seamless: no ghosted rectangle', () => {
  const src = read('rawkle/index.html');
  // Landing page owns the background; the framed game must not repaint
  // its html/body gradients or its clipped star layer in ad mode.
  assert.ok(src.includes('html.ad-landing, body.ad-landing { background: transparent; }'));
  assert.ok(src.includes('body.ad-landing .stars { display: none; }'));
  assert.ok(src.includes('document.documentElement.classList.add("ad-landing");'));
  // Normal Rawkle keeps its own background and stars.
  assert.ok(src.includes('html { background: var(--bg-deep); }'));
  assert.ok(src.includes('.stars {'));
});

// Meta Pixel (2026-12-10): verified dataset 4276429849244332, ad
// landings only. The framed game carries no pixel, so PageView cannot
// double-fire from the iframe.
const count = (src, re) => (src.match(re) || []).length;
for (const [path, , , slug] of pages) {
  test(`${slug} loads the Meta pixel exactly once, no user data`, () => {
    const src = read(path);
    assert.equal(count(src, /connect\.facebook\.net\/en_US\/fbevents\.js/g), 1);
    assert.equal(count(src, /fbq\('init', '4276429849244332'\)/g), 1);
    assert.equal(count(src, /fbq\('init'/g), 1, 'one init, no second dataset');
    assert.equal(count(src, /fbq\('track', 'PageView'\)/g), 1);
    // Base code sits in the head, before the body.
    assert.ok(src.indexOf("fbq('init'") < src.indexOf('</head>'));
    // No advanced matching: init takes the id only, and no contact
    // fields ride along anywhere in fbq calls.
    assert.ok(!/fbq\('init', '4276429849244332',/.test(src));
    assert.ok(!/fbq\([^)]*(email|external_id)/.test(src));
    // Solve hook: validated (same-origin, this frame, exact answer),
    // guarded to the first win, game + page only.
    assert.equal(count(src, /"RawkleAdSolve"/g), 1);
    assert.ok(src.includes('window.fbq("trackCustom", "RawkleAdSolve", { game: "rawkle", page: PAGE })'));
    assert.ok(src.includes('if (solved || e.origin !== location.origin || e.source !== frame.contentWindow) return;'));
    assert.ok(src.includes('e.data.answer !== PRACTICE_ANSWER'));
    assert.ok(src.includes('gtag("event", "ad_landing_solve"'));
  });
}
test('no Meta pixel on normal Rawkle or the rest of the site shell', () => {
  for (const p of ['rawkle/index.html', 'index.html', 'graph/index.html', 'daily/index.html', 'cards/index.html', 'fantasy/index.html', 'remind/index.html']) {
    const src = read(p);
    assert.ok(!src.includes('connect.facebook.net'), p);
    assert.ok(!src.includes('4276429849244332'), p);
    assert.ok(!/fbq\(/.test(src), p);
  }
});
test('privacy policy describes GA and the ad-landing-only pixel', () => {
  const src = read('privacy.html');
  assert.ok(src.includes('Last updated: December 10, 2026'));
  assert.ok(src.includes('Google Analytics 4'));
  assert.ok(src.includes('Meta Pixel, on two ad pages only'));
  assert.ok(src.includes('/rawkle/pearl-jam/') && src.includes('/rawkle/alice-in-chains/'));
  assert.ok(src.includes('first-party cookie'));
  assert.ok(src.includes('automatic matching of your contact details is turned off'));
  assert.ok(!src.includes('share it with advertisers'), 'old inaccurate claim gone');
});
