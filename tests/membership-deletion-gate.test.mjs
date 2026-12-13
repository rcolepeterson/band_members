// Membership-deletion gate (2026-12-12, Aaron): additions stay open to
// any signed-in user, but deleting a membership takes the band's creator
// (bands.added_by) or the admin token — the same rule as band links.
// Deleted rows are preserved in full in the contribution metadata.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canRemoveMemberships } from '../netlify/functions/bands_edit_members.mjs';

const src = readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'netlify', 'functions', 'bands_edit_members.mjs'),
  'utf8'
);
const reqWith = (headers = {}) => ({ headers: new Headers(headers) });

test('creator may remove; another signed-in user may not', () => {
  assert.equal(canRemoveMemberships({ bandAddedBy: 'u1', userId: 'u1', req: reqWith() }), true);
  assert.equal(canRemoveMemberships({ bandAddedBy: 'u1', userId: 'u2', req: reqWith() }), false);
});

test('legacy band with no creator is admin-only', () => {
  assert.equal(canRemoveMemberships({ bandAddedBy: null, userId: 'u1', req: reqWith() }), false);
  assert.equal(canRemoveMemberships({ bandAddedBy: null, userId: null, req: reqWith() }), false);
});

test('admin token opens the gate', () => {
  const old = process.env.ADMIN_TOKEN;
  process.env.ADMIN_TOKEN = 'test-admin-token';
  try {
    assert.equal(
      canRemoveMemberships({ bandAddedBy: null, userId: 'u2', req: reqWith({ 'x-admin-token': 'test-admin-token' }) }),
      true
    );
    assert.equal(
      canRemoveMemberships({ bandAddedBy: null, userId: 'u2', req: reqWith({ 'x-admin-token': 'wrong' }) }),
      false
    );
  } finally {
    if (old === undefined) delete process.env.ADMIN_TOKEN; else process.env.ADMIN_TOKEN = old;
  }
});

test('gate runs before any delete, and rejects the whole request', () => {
  const gate = src.indexOf('canRemoveMemberships({ bandAddedBy');
  const del = src.indexOf('delete from memberships');
  assert.ok(gate > -1 && del > -1 && gate < del);
  assert.match(src, /return forbidden\('only the band creator or an admin can remove members/);
});

test('deleted rows are preserved in full in the contribution metadata', () => {
  assert.match(src, /m\.member_id, m\.tenure, m\.weight, m\.relation, bm\.name as member_name/);
  assert.match(src, /removed: removedAuditRows/);
  assert.match(src, /removed_ids: removeIds/);
});

test('additions are not gated', () => {
  // The only forbidden() in the endpoint is the removal gate.
  assert.equal((src.match(/return forbidden\(/g) || []).length, 1);
});
