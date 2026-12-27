// graph-footer-pills-v1 (Aaron, 2026-12-12): footer nav is small pills,
// counts in a hideable panel collapsed by default, Blabbermouth a quiet
// gold hyperlink (not a pill), present on deep links too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const EXPLORER = readFileSync(new URL('../scripts/sigma-explorer.mjs', import.meta.url), 'utf8');
const INDEX = readFileSync(new URL('../graph/index.html', import.meta.url), 'utf8');

test('counts panel collapsed by default, remembered, exact sentences inside', () => {
  assert.match(EXPLORER, /<div class="sigma-counts" id="sigma-counts" hidden>/);
  assert.match(EXPLORER, /rbft:graph-counts-open/);
  assert.match(EXPLORER, /You are viewing one region of a much larger music universe\./);
  assert.match(EXPLORER, /nodes in view, /);
  assert.match(EXPLORER, /just beyond this view/);
  assert.match(EXPLORER, /no shared members with what's on screen\./);
  assert.match(EXPLORER, /aria-expanded="false" aria-controls="sigma-counts"/);
  const counts = EXPLORER.slice(EXPLORER.indexOf('sigma-counts"'), EXPLORER.indexOf('opening-strip"'));
  for (const c of ['sigma-context','sigma-frontier','sigma-island__text','sigma-hub-groups__text','sigma-other-groups__text'])
    assert.ok(counts.includes(c), c);
});

test('home words are nav only, Expand never leaves, Expand out of the burger', () => {
  assert.match(EXPLORER, /expandBtn\.hidden = false;/); // footer-home-v1: Expand stays home
  assert.match(EXPLORER, /currentExpandMessage\.kind === 'island'/);
  assert.match(EXPLORER, /hubGroupButtonLabel\(info, NEIGHBORHOOD_BUDGET\.HUB_SATELLITE_CAP\)/);
  assert.match(EXPLORER, /'Show next members'/);
  assert.match(EXPLORER, /'Show next group'/);
  assert.match(EXPLORER, /aria-label="Know a connection\? Add it"/);
  assert.doesNotMatch(EXPLORER, /key: 'expand',/);
  assert.match(EXPLORER, /expandBtn\.addEventListener\('click'/);
  assert.match(EXPLORER, /\.sigma-footer-home\{display:grid;grid-template-columns:1fr 82px 1fr;width:min\(364px,100%\);/); // footer-home QA: Counts true centre
  assert.match(EXPLORER, /\.sigma-footer-word\{border:0;/);
});

test('Blabbermouth is the third home word, story or site, deep links included', () => {
  assert.match(INDEX, /#opening-strip-link \{\s*\n\s*min-width: 0;\s*\n\s*overflow: hidden;\s*\n\s*text-overflow: ellipsis;/);
  assert.match(INDEX, /link\.title = story\.headline;/);
  assert.match(INDEX, /Blabbermouth: \$\{story\.headline\}/);
  assert.match(EXPLORER, />Blabbermouth<\/a>/);
  assert.match(INDEX, /link\.href = 'https:\/\/blabbermouth\.net\/';/);
  assert.equal((INDEX.match(/fetchOpeningPick\(\{ advanceCycle: false \}\)/g) || []).length, 2,
    'governor and local deep links load the link without burning a cycle step');
  assert.match(INDEX, /const story = pick && pick\.source === 'highlight' \? pick\.story : null;/);
});

test('messages that must be seen open Counts without rewriting preference', () => {
  assert.ok((EXPLORER.match(/setCountsOpen\(true, false\)/g) || []).length >= 4);
});
