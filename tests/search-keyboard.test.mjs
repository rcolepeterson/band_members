// Keyboard anchoring (Aaron, 2026-12-21): the search card must lift
// above the mobile keyboard instead of being covered by it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sigma = readFileSync(join(__dirname, '..', 'scripts/sigma-explorer.mjs'), 'utf8');

test('visualViewport inset is published as a CSS var', () => {
  assert.match(sigma, /setProperty\('--sigma-kb-inset'/);
  assert.match(sigma, /visualViewport\.addEventListener\('resize', syncKeyboardInset\)/);
  assert.match(sigma, /visualViewport\.addEventListener\('scroll', syncKeyboardInset\)/);
});

test('kb-open drawer lifts above keyboard and shrinks to visible strip', () => {
  assert.match(sigma, /\.sigma-kb-open \.sigma-mobile-drawer\{bottom:max\(calc\(var\(--sigma-kb-inset,0px\) \+ 10px\),calc\(var\(--mobile-bottom-nav-h,86px\) \+ 10px\)\)/);
  assert.match(sigma, /max-height:calc\(100dvh - var\(--sigma-kb-inset,0px\) - 64px\)/);
});

test('kb-open means a real keyboard, never mere focus (DT anchoring)', () => {
  assert.match(sigma, /classList\.toggle\('sigma-kb-open', inset > 120\)/);
  assert.doesNotMatch(sigma, /classList\.add\('sigma-kb-open'\)/);
});
