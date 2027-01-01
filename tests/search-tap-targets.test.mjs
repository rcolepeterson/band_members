// Search card tap targets + ghost lines (Aaron, 2026-12-21): the drawer
// row rule (width:100%) was swallowing the search submit button -- teal
// block, mag glass off-centre, input squeezed. Drawer scrollbar and the
// translucent card showed grey ghost lines over the band card behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const __dirname = dirname(fileURLToPath(import.meta.url));
const sigma = readFileSync(join(__dirname, '..', 'scripts/sigma-explorer.mjs'), 'utf8');

test('drawer row rule is scoped to direct rows, never the search form', () => {
  assert.match(sigma, /\.sigma-mobile-drawer>a,#\$\{STAGE_ID\} \.sigma-mobile-drawer>button\{/);
  assert.doesNotMatch(sigma, /\.sigma-mobile-drawer a,#\$\{STAGE_ID\} \.sigma-mobile-drawer button\{/);
});

test('search submit and field meet the 44px tap target', () => {
  assert.match(sigma, /height:44px;width:44px;min-height:44px/);
  assert.match(sigma, /\.sigma-prompt input\{[^}]*min-height:44px/);
  assert.match(sigma, /height:clamp\(52px,5\.4vw,58px\)/);
});

test('drawer is opaque with no ghost scrollbar or horizontal overflow', () => {
  assert.match(sigma, /\.sigma-mobile-drawer\{[^}]*background:rgba\(11,15,22,0\.96\)/);
  assert.match(sigma, /\.sigma-mobile-drawer\{[^}]*overflow-x:hidden/);
  assert.match(sigma, /\.sigma-mobile-drawer::\-webkit-scrollbar/);
  assert.match(sigma, /scrollbar-width:none/);
});

test('close, chips, arrows and expand are 44px targets; no shuffle', () => {
  assert.match(sigma, /\.sigma-drawer-close\{width:44px !important;height:44px;min-height:44px/);
  assert.match(sigma, /\.sigma-jump-chips button\{width:auto;flex:none;white-space:nowrap;min-height:44px/);
  assert.match(sigma, /\.sigma-jump-arrow\{display:none;width:36px;height:44px;min-height:44px/);
  assert.doesNotMatch(sigma, /sigma-jump-shuffle/);
  assert.match(sigma, /\.sigma-mobile-expand button\{[^}]*min-height:44px/);
});

test('no visible scrollbars on any card, band card included', () => {
  const graph = readFileSync(join(__dirname, '..', 'graph/index.html'), 'utf8');
  assert.match(sigma, /\.sigma-power-card::\-webkit-scrollbar/);
  assert.match(sigma, /\.sigma-mobile-drawer>\*\{min-width:0;max-width:100%/);
  assert.match(graph, /\.node-card::\-webkit-scrollbar/);
  assert.match(graph, /\.node-card \{[^}]*overflow-x: hidden;[^}]*scrollbar-width: none;/s);
});

test('scroll affordance is a fade edge, one long scroll, no inner members scroll', () => {
  const graph = readFileSync(join(__dirname, '..', 'graph/index.html'), 'utf8');
  assert.match(graph, /\.node-card\.can-scroll-down \{[^}]*mask-image: linear-gradient/s);
  assert.match(graph, /syncNodeCardScrollFade/);
  assert.match(graph, /\.node-card__chips \{[^}]*max-height: none;[^}]*overflow: visible;/s);
  assert.match(sigma, /\.sigma-mobile-drawer\.sigma-can-scroll\{[^}]*mask-image:linear-gradient/);
  assert.match(sigma, /syncDrawerScrollFade/);
});

test('no how-to on open; share/feedback never silent', () => {
  const graph = readFileSync(join(__dirname, '..', 'graph/index.html'), 'utf8');
  assert.match(graph, /manual-only/);
  assert.doesNotMatch(graph, /popover\.hidden = false;\n     \}/);
  assert.match(sigma, /shareGraphFallback/);
  assert.match(sigma, /Link copied/);
  assert.match(sigma, /Feedback form did not open/);
});
