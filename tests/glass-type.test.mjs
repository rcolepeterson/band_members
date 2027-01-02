import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';

// glass-type-v1: surface/type only. The override sheet must never carry
// geometry, so card/nav sizes and breathing room cannot change.
const css = readFileSync(new URL('../vendor/glass-type.css', import.meta.url), 'utf8');
const rules = css.replace(/\/\*[\s\S]*?\*\//g, '');

test('glass-type.css carries no geometry properties', () => {
  assert.doesNotMatch(rules, /(^|[;{])\s*(width|height|min-width|max-width|min-height|max-height|padding|margin|font-size|line-height|position|top|left|right|bottom|gap|inset)\s*:/m);
});

test('glass-type fonts are self-hosted and present', () => {
  for (const f of ['space-grotesk.woff2', 'jetbrains-mono.woff2']) {
    assert.ok(existsSync(new URL(`../vendor/fonts/${f}`, import.meta.url)), f);
    assert.match(css, new RegExp(f.replace('.', '\\.')));
  }
});

test('every card/nav surface loads glass-type.css', () => {
  const pages = ['graph/index.html', 'fantasy/index.html', 'daily/index.html',
    'cards/index.html', 'rawkle/index.html', 'hinge/index.html',
    'genre-graph/index.html', 'index.html'];
  for (const p of pages) {
    const html = readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');
    assert.match(html, /\/vendor\/glass-type\.css/, p);
  }
});

test('glass-type-v2: no glass panels, type only', () => {
  assert.doesNotMatch(rules, /backdrop-filter/);
  assert.doesNotMatch(rules, /text-shadow/);
  assert.doesNotMatch(rules, /box-shadow/);
  // No translucent panel backgrounds (the one background allowed is the
  // opaque gold verified dot).
  for (const m of rules.matchAll(/background\s*:\s*([^;!]+)/g)) {
    assert.match(m[1].trim(), /^#ffb454$/, m[0]);
  }
});

test('glass-type-v2: band title and member names take Space Grotesk', () => {
  assert.match(rules, /\.node-card__name/);
  assert.match(rules, /\.member-chip/);
  assert.match(rules, /provenance-grade-dot/);
});
