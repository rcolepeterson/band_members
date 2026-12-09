// Daily highlight — the rotating opening constellation's news list.
//
// The 10am routine reads the Blabbermouth RSS feed, matches story subjects
// against live graph band/person names (major stories only: album, tour,
// reunion, death, lineup change), and writes that day's list here. The
// graph's opening anchor then rotates through the list, one band per load
// (see pickHighlightItem / resolveOpeningPick in
// scripts/neighborhood-helpers.mjs).
//
// Storage: one Blobs key per Pacific day in the same 'game-daily-cache'
// store the daily chain already uses — no new store, no migration, no
// scheduled function. The list is read fresh on every GET /api/game-daily
// (never baked into the cached chain object), so a mid-day write shows up
// on the next load.
//
// Shape: [{ name, headline, articleUrl }] — name is the graph band/person
// the story anchors on, headline is Blabbermouth's headline verbatim (used
// as the trigger and shown in the article strip, never republished), and
// articleUrl is the Blabbermouth article to link out to. Validation is
// shape-only: the routine (Nova) is responsible for matching names to the
// live graph before writing.

export const HIGHLIGHT_STORE_NAME = 'game-daily-cache';
export const HIGHLIGHT_KEY_PREFIX = 'daily-highlight-';
export const MAX_HIGHLIGHT_ITEMS = 50;
export const MAX_NAME_LENGTH = 120;
export const MAX_HEADLINE_LENGTH = 300;

export function highlightKeyFor(date) {
  return `${HIGHLIGHT_KEY_PREFIX}${date}`;
}

function asNonEmptyString(value, maxLength) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > maxLength) return null;
  return trimmed;
}

function asBlabbermouthUrl(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  let url = null;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = url.hostname.toLowerCase();
  if (host !== 'blabbermouth.net' && host !== 'www.blabbermouth.net') return null;
  return trimmed;
}

// Validate one highlight item. Returns { ok: true, item } or
// { ok: false, error, field } — the caller decides what a failure means.
export function validateHighlightItem(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'highlight item must be an object' };
  }
  const name = asNonEmptyString(raw.name, MAX_NAME_LENGTH);
  if (!name) {
    return { ok: false, error: 'name must be a non-empty string (max 120 chars)', field: 'name' };
  }
  const headline = asNonEmptyString(raw.headline, MAX_HEADLINE_LENGTH);
  if (!headline) {
    return { ok: false, error: 'headline must be a non-empty string (max 300 chars)', field: 'headline' };
  }
  const articleUrl = asBlabbermouthUrl(raw.articleUrl);
  if (!articleUrl) {
    return {
      ok: false,
      error: 'articleUrl must be an http(s) URL on blabbermouth.net',
      field: 'articleUrl',
    };
  }
  return { ok: true, item: { name, headline, articleUrl } };
}

// Validate a whole list. Bad items fail that item only, never the batch —
// one malformed story must not drop the other eight. Returns
// { items, results } where results is one entry per input item:
// { index, action: 'accepted' | 'failed', error?, field? }.
export function validateHighlightList(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const items = [];
  const results = [];
  list.forEach((entry, index) => {
    const checked = validateHighlightItem(entry);
    if (checked.ok) {
      items.push(checked.item);
      results.push({ index, action: 'accepted' });
    } else {
      results.push({ index, action: 'failed', error: checked.error, field: checked.field });
    }
  });
  return { items, results };
}

// Defensive re-validation for reads: the stored value is trusted input
// (only the admin endpoint writes it), but a hand-edited or half-written
// blob must never break the public response. Returns the validated array,
// or null when there is nothing usable.
export function sanitizeHighlightList(raw) {
  if (!Array.isArray(raw) || raw.length === 0) return null;
  const { items } = validateHighlightList(raw);
  return items.length ? items : null;
}

// Read today's list. Returns the validated array or null (missing key,
// malformed blob, or store error all read as "no highlight today" — the
// caller falls back to the daily band, never to an error page).
export async function readHighlightList(store, date) {
  try {
    const raw = await store.get(highlightKeyFor(date), { type: 'json' });
    return sanitizeHighlightList(raw);
  } catch {
    return null;
  }
}

// Write a list for a date. Returns { date, count, results, written }.
// An explicitly empty list clears the day (written: true, count: 0). A
// non-empty list with zero accepted items is NOT written — the previous
// day's list (if any) stays put and the caller sees written: false.
export async function writeHighlightList(store, date, rawItems) {
  const { items, results } = validateHighlightList(rawItems);
  if (Array.isArray(rawItems) && rawItems.length === 0) {
    await store.setJSON(highlightKeyFor(date), []);
    return { date, count: 0, results, written: true, cleared: true };
  }
  if (!items.length) {
    return { date, count: 0, results, written: false };
  }
  await store.setJSON(highlightKeyFor(date), items);
  return { date, count: items.length, results, written: true };
}
