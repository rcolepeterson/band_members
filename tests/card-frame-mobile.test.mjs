// Band card open on mobile (Aaron, 2026-12-21): constellation frames in
// the visible sky above the card, not mid-screen behind it, and panning
// up above the card is not fought by a reframe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sigma = readFileSync(join(__dirname, '..', 'scripts/sigma-explorer.mjs'), 'utf8');

test('card reframe centres in free sky via cameraOffsetY, like other fits', () => {
  const fn = sigma.slice(sigma.indexOf('function reframeForCardChange()'));
  assert.match(fn.slice(0, 900), /y: fit\.y \+ cameraOffsetY\(fit\.ratio\)/);
});

test('safe-area floor drops when the card is open on mobile', () => {
  assert.match(sigma, /host\.height \* \(cardOpen \? 0\.30 : 0\.45\)/);
});

test('mobile has no node dragging: pan/zoom only, desktop drag stays', () => {
  assert.match(sigma, /const noNodeDrag = state\.isNarrowViewport \|\| pointerType === 'touch'/);
  assert.match(sigma, /if \(dragState\.noNodeDrag\) return;/);
  assert.match(sigma, /if \(!noNodeDrag\) \{\s*\n\s*try \{ renderer\.getCamera\(\)\.disable\(\);/);
});

test('reframe never fights a pan in progress', () => {
  assert.match(sigma, /if \(graphPointerDown\) return;/);
  assert.match(sigma, /canvasHost\.addEventListener\('pointerdown'/);
});
