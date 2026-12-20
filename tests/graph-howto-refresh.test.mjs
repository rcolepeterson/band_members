// Graph "How to explore" refresh (2026-12-12, approved preview).
//
// The card inherited the graph page's form globals -- label uppercase,
// input full-width/48px -- so the checkbox was huge and "Don't show
// this again" wrapped over three lines. Refresh = games' rules-card
// pattern + Dec 11 cleanup tokens: borderless #0e1521, The moves /
// Wander quiet groups, 15px checkbox sentence case, full-width Got it,
// max-height + internal scroll. Copy, key, and behavior unchanged.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const INDEX = readFileSync(join(ROOT, 'graph', 'index.html'), 'utf8');
const WANDER = readFileSync(join(ROOT, 'scripts', 'wander.mjs'), 'utf8');

function rule(src, opener) {
  const at = src.indexOf(opener);
  assert.ok(at !== -1, `rule exists: ${opener}`);
  const open = src.indexOf('{', at);
  return src.slice(open + 1, src.indexOf('}', open));
}

test('card: borderless, gold kept, 480px, capped height with internal scroll', () => {
  const card = rule(INDEX, '.graph-howto-card{');
  assert.match(card, /background:#0e1521/);
  assert.match(card, /border:0/);
  assert.match(card, /width:min\(92vw,480px\)/);
  assert.match(card, /max-height:calc\(100dvh - 32px\)/);
  assert.match(card, /overflow:auto/);
  assert.doesNotMatch(card, /rgba\(255,180,84,0\.35\)/, 'gold box border is gone');
  assert.match(rule(INDEX, '.graph-howto-card h2{'), /color:#ffb454/);
});

test('groups: quiet 12px labels, Wander static complete in sigma, hidden in SVG', () => {
  assert.match(rule(INDEX, '.graph-howto-group-label{'), /font-size:12px/);
  assert.match(rule(INDEX, '.graph-howto-wander{'), /background:rgba\(255,255,255,\.05\)/);
  assert.match(rule(INDEX, '.graph-howto-wander{'), /margin-top:24px/);
  assert.match(INDEX, /<p class="graph-howto-group-label">The moves<\/p>/);
  assert.match(INDEX, /id="graph-howto-wander" hidden/);
  assert.match(INDEX, /<p class="graph-howto-group-label">Wander<\/p>/);
  assert.match(INDEX, /id="graph-howto-wander-list"/);
  assert.match(INDEX, /body\.rbft-sigma-boot \.graph-howto-wander\[hidden\]\{display:block\}/);
  assert.equal(INDEX.split('class="wander-howto-item"').length - 1, 2,
    'both Wander lines are static in the initial card');
});

test('checkbox overrides the page form globals; Got it is full-width primary', () => {
  const noshow = rule(INDEX, '.graph-howto-noshow{');
  assert.match(noshow, /text-transform:none/);
  assert.match(noshow, /letter-spacing:normal/);
  assert.match(noshow, /font-size:13px/);
  const input = rule(INDEX, '.graph-howto-noshow input{');
  assert.match(input, /width:15px;height:15px/);
  assert.match(input, /min-height:0/);
  assert.match(input, /margin:0;padding:0/);
  const gotit = rule(INDEX, '.graph-howto-gotit{');
  assert.match(gotit, /width:100%/);
  assert.match(gotit, /min-height:52px/);
  assert.match(gotit, /background:#ffb454/);
  assert.doesNotMatch(INDEX, /graph-howto-row/, 'old unbalanced row is gone');
});

test('copy, key, and behavior unchanged; Wander retargeted to its group', () => {
  for (const line of [
    'Search for another band or musician.',
    'Short press a node to light up its threads and open its card. Threads light up gold for bands, blue for members.',
    'Long-press a node to travel to its constellation.',
    'Tap empty space to release the glow and close the card.',
    "Members: more of this band's members, without leaving this view.",
    'Expand: go one degree deeper.',
    'Next group: jump to another part of the graph.',
    "Don't show this again",
  ]) assert.ok(INDEX.includes(line), `copy kept: ${line}`);
  assert.match(INDEX, /const KEY = 'sdr-graph-howto-seen'/);
  assert.match(WANDER, /getElementById\('graph-howto-wander-list'\)/);
  assert.match(WANDER, /group\.hidden = false/);
  assert.doesNotMatch(WANDER, /#graph-howto-popover \.graph-howto-card ul/);
});
