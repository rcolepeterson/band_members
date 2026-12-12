// Daily highlight store (rotating opening constellation, news-cycle v1).
//
// What this locks in:
//
//   1. Item validation: name/headline non-empty (with length caps),
//      articleUrl an http(s) URL on blabbermouth.net — nothing else.
//   2. List validation is per-item: one bad story fails that item only,
//      never the batch, and results stay aligned with the input by index.
//   3. Reads are defensive: a missing key, a malformed blob, or a store
//      error all read as "no highlight today" (null), never a throw.
//   4. Writes replace the whole day's list; an explicitly empty list
//      clears the day; a non-empty list with zero accepted items writes
//      nothing, so a bad post cannot wipe a good list.
//
// Pure logic + a mock Blobs store (get/setJSON) — no Neon, no network.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HIGHLIGHT_STORE_NAME,
  HIGHLIGHT_KEY_PREFIX,
  MAX_HIGHLIGHT_ITEMS,
  highlightKeyFor,
  validateHighlightItem,
  validateHighlightList,
  sanitizeHighlightList,
  readHighlightList,
  writeHighlightList,
} from '../netlify/functions/_highlight.mjs';

const GOOD = {
  name: 'Metallica',
  headline: 'METALLICA ANNOUNCE 2027 STADIUM TOUR',
  articleUrl: 'https://blabbermouth.net/news/metallica-announce-2027-stadium-tour',
};

function mockStore(initial = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    async get(key, opts) {
      assert.equal(opts?.type, 'json');
      return data.has(key) ? data.get(key) : null;
    },
    async setJSON(key, value) {
      data.set(key, value);
    },
  };
}

// ---------------------------------------------------------------------------
// Item validation
// ---------------------------------------------------------------------------

test('validateHighlightItem accepts a well-formed story', () => {
  const checked = validateHighlightItem(GOOD);
  assert.equal(checked.ok, true);
  assert.deepEqual(checked.item, GOOD);
});

test('validateHighlightItem trims whitespace and strips extra fields', () => {
  const checked = validateHighlightItem({
    ...GOOD,
    name: '  Metallica  ',
    headline: '  METALLICA ANNOUNCE 2027 STADIUM TOUR  ',
    articleUrl: '  https://blabbermouth.net/news/x  ',
    reason: 'tour',
    extra: 1,
  });
  assert.equal(checked.ok, true);
  assert.deepEqual(Object.keys(checked.item).sort(), ['articleUrl', 'headline', 'name']);
  assert.equal(checked.item.name, 'Metallica');
});

test('validateHighlightItem rejects a missing or blank name', () => {
  for (const name of [undefined, null, '', '   ', 42]) {
    const checked = validateHighlightItem({ ...GOOD, name });
    assert.equal(checked.ok, false, `name=${JSON.stringify(name)}`);
    assert.equal(checked.field, 'name');
  }
});

test('validateHighlightItem rejects a missing or blank headline', () => {
  const checked = validateHighlightItem({ ...GOOD, headline: '  ' });
  assert.equal(checked.ok, false);
  assert.equal(checked.field, 'headline');
});

test('validateHighlightItem rejects a name over the cap', () => {
  const checked = validateHighlightItem({ ...GOOD, name: 'x'.repeat(121) });
  assert.equal(checked.ok, false);
  assert.equal(checked.field, 'name');
});

test('validateHighlightItem rejects a headline over the cap', () => {
  const checked = validateHighlightItem({ ...GOOD, headline: 'x'.repeat(301) });
  assert.equal(checked.ok, false);
  assert.equal(checked.field, 'headline');
});

test('validateHighlightItem rejects article URLs off blabbermouth.net', () => {
  const bad = [
    'https://example.com/news/x',
    'https://blabbermouth.com/news/x',
    'https://evilblabbermouth.net/news/x',
    'https://blabbermouth.net.evil.com/news/x',
    'ftp://blabbermouth.net/news/x',
    'blabbermouth.net/news/x',
    '',
    null,
    42,
  ];
  for (const articleUrl of bad) {
    const checked = validateHighlightItem({ ...GOOD, articleUrl });
    assert.equal(checked.ok, false, `articleUrl=${JSON.stringify(articleUrl)}`);
    assert.equal(checked.field, 'articleUrl');
  }
});

test('validateHighlightItem accepts http and www.blabbermouth.net', () => {
  for (const articleUrl of [
    'http://blabbermouth.net/news/x',
    'https://www.blabbermouth.net/news/x',
  ]) {
    assert.equal(validateHighlightItem({ ...GOOD, articleUrl }).ok, true, articleUrl);
  }
});

test('validateHighlightItem rejects a non-object item', () => {
  for (const raw of [null, undefined, 'nope', 42, [GOOD]]) {
    assert.equal(validateHighlightItem(raw).ok, false);
  }
});

// ---------------------------------------------------------------------------
// List validation: per-item failure, never batch failure
// ---------------------------------------------------------------------------

test('validateHighlightList accepts good items and fails bad ones in place', () => {
  const { items, results } = validateHighlightList([
    GOOD,
    { ...GOOD, name: 'Slayer' },
    { name: '', headline: 'BAD', articleUrl: 'https://blabbermouth.net/news/bad' },
    { ...GOOD, name: 'Iron Maiden', articleUrl: 'https://example.com/nope' },
  ]);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map((item) => item.name), ['Metallica', 'Slayer']);
  assert.deepEqual(results.map((r) => r.action), ['accepted', 'accepted', 'failed', 'failed']);
  assert.deepEqual(results.map((r) => r.index), [0, 1, 2, 3]);
  assert.equal(results[2].field, 'name');
  assert.equal(results[3].field, 'articleUrl');
});

test('validateHighlightList treats a non-array as an empty list', () => {
  assert.deepEqual(validateHighlightList(null), { items: [], results: [] });
  assert.deepEqual(validateHighlightList({}), { items: [], results: [] });
});

test('MAX_HIGHLIGHT_ITEMS caps the day at 50 stories', () => {
  assert.equal(MAX_HIGHLIGHT_ITEMS, 50);
});

// ---------------------------------------------------------------------------
// Key + defensive reads
// ---------------------------------------------------------------------------

test('highlightKeyFor is one key per Pacific day in the game-daily store', () => {
  assert.equal(HIGHLIGHT_STORE_NAME, 'game-daily-cache');
  assert.equal(highlightKeyFor('2026-12-08'), `${HIGHLIGHT_KEY_PREFIX}2026-12-08`);
  assert.notEqual(highlightKeyFor('2026-12-08'), highlightKeyFor('2026-12-09'));
});

test('sanitizeHighlightList returns null for missing, empty, or all-bad data', () => {
  assert.equal(sanitizeHighlightList(null), null);
  assert.equal(sanitizeHighlightList(undefined), null);
  assert.equal(sanitizeHighlightList([]), null);
  assert.equal(sanitizeHighlightList('nope'), null);
  assert.equal(sanitizeHighlightList([{ name: '', headline: '', articleUrl: '' }]), null);
});

test('sanitizeHighlightList keeps only the valid items', () => {
  const cleaned = sanitizeHighlightList([GOOD, { ...GOOD, articleUrl: 'https://example.com/x' }]);
  assert.deepEqual(cleaned, [GOOD]);
});

test('readHighlightList round-trips a written list', async () => {
  const store = mockStore();
  await writeHighlightList(store, '2026-12-08', [GOOD]);
  assert.deepEqual(await readHighlightList(store, '2026-12-08'), [GOOD]);
});

test('readHighlightList returns null when the key is missing', async () => {
  assert.equal(await readHighlightList(mockStore(), '2026-12-08'), null);
});

test('readHighlightList returns null for a malformed stored value', async () => {
  const store = mockStore({ 'daily-highlight-2026-12-08': { nope: true } });
  assert.equal(await readHighlightList(store, '2026-12-08'), null);
});

test('readHighlightList returns null when the store throws', async () => {
  const store = { get: async () => { throw new Error('blobs down'); } };
  assert.equal(await readHighlightList(store, '2026-12-08'), null);
});

// ---------------------------------------------------------------------------
// Writes: replace the day, clear on empty, never wipe on all-bad
// ---------------------------------------------------------------------------

test('writeHighlightList replaces the whole day and reports per-item results', async () => {
  const store = mockStore();
  const result = await writeHighlightList(store, '2026-12-08', [
    GOOD,
    { ...GOOD, name: 'Slayer' },
    { name: '', headline: 'BAD', articleUrl: 'https://blabbermouth.net/news/bad' },
  ]);
  assert.equal(result.written, true);
  assert.equal(result.count, 2);
  assert.equal(result.date, '2026-12-08');
  assert.deepEqual(result.results.map((r) => r.action), ['accepted', 'accepted', 'failed']);
  assert.deepEqual(await readHighlightList(store, '2026-12-08'), [
    GOOD,
    { ...GOOD, name: 'Slayer' },
  ]);
});

test('writeHighlightList with an empty list clears the day', async () => {
  const store = mockStore();
  await writeHighlightList(store, '2026-12-08', [GOOD]);
  const result = await writeHighlightList(store, '2026-12-08', []);
  assert.equal(result.written, true);
  assert.equal(result.cleared, true);
  assert.equal(result.count, 0);
  assert.equal(await readHighlightList(store, '2026-12-08'), null);
});

test('writeHighlightList with zero accepted items writes nothing', async () => {
  const store = mockStore();
  await writeHighlightList(store, '2026-12-08', [GOOD]);
  const before = store.data.get('daily-highlight-2026-12-08');
  const result = await writeHighlightList(store, '2026-12-08', [
    { name: '', headline: 'BAD', articleUrl: 'https://blabbermouth.net/news/bad' },
  ]);
  assert.equal(result.written, false);
  assert.equal(result.count, 0);
  assert.deepEqual(store.data.get('daily-highlight-2026-12-08'), before);
});


test('readHighlightList falls back up to 3 days, never clears, respects explicit clear', async () => {
  const store = mockStore({ [highlightKeyFor('2026-12-09')]: [GOOD] });
  assert.deepEqual(await readHighlightList(store, '2026-12-12'), [GOOD], '3 days back');
  assert.equal(await readHighlightList(store, '2026-12-13'), null, 'not 4');
  assert.deepEqual(store.data.get(highlightKeyFor('2026-12-09')), [GOOD], 'read wrote/cleared nothing');
  const cleared = mockStore({ [highlightKeyFor('2026-12-12')]: [], [highlightKeyFor('2026-12-11')]: [GOOD] });
  assert.equal(await readHighlightList(cleared, '2026-12-12'), null, 'explicit clear respected that day');
  const month = mockStore({ [highlightKeyFor('2026-11-30')]: [GOOD] });
  assert.deepEqual(await readHighlightList(month, '2026-12-01'), [GOOD], 'month boundary');
});
