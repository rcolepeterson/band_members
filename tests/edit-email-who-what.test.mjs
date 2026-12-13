import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildBandUpdateEmail } from '../netlify/functions/_mailer.mjs';
import { describeBandEditChanges, describeMemberChanges, notifyBandTouched } from '../netlify/functions/_notify.mjs';

test('email carries who and what, escaped', () => {
  const e = buildBandUpdateEmail({ bandName: 'Quiet Riot', unsubscribeUrl: 'https://x/u', actorName: 'Scott Smith', changeSummary: 'Randy <Rhoads> added to the lineup' });
  assert.match(e.text, /Updated by Scott Smith\./);
  assert.match(e.text, /What changed: Randy <Rhoads> added to the lineup\./);
  assert.match(e.html, /Randy &lt;Rhoads&gt;/);
});
test('band edit summary: fields, bio without text, badges', () => {
  assert.equal(
    describeBandEditChanges({ bio: { old: 'a', new: 'secret long bio' }, genre: {} }, { spotify: 'https://open.spotify.com/x', x: null }),
    'bio edited; genre edited; Spotify badge updated; X badge removed');
  assert.doesNotMatch(describeBandEditChanges({ bio: { new: 'secret' } }), /secret/);
});
test('member summary: named adds/removes, counts, rename, instruments', () => {
  const s = describeMemberChanges({
    addedNames: ['Randy Rhoads'], addedCount: 2,
    removedNames: ['Old Guy'], removedCount: 1,
    updatedCount: 3,
    renames: [{ old_name: 'Bob', new_name: 'Robert' }],
    instrumentCount: 1,
  });
  assert.match(s, /Randy Rhoads and 1 more added/);
  assert.match(s, /Old Guy removed/);
  assert.match(s, /3 memberships edited/);
  assert.match(s, /Bob renamed to Robert/);
  assert.match(s, /instruments edited for 1 musician/);
  assert.equal(describeMemberChanges({ addedCount: 1 }), '1 member added to the lineup');
});
test('admin-token edit is labeled tools, never a person or email', async () => {
  process.env.RESEND_API_KEY = 're_test';
  const sent = [];
  const sql = (strings) => {
    const t = strings.join('?');
    if (t.includes('select count(*)')) return Promise.resolve([{ n: 0 }]);
    if (t.includes('from users u')) return Promise.resolve([{ id: 'u1', email: 'a@x.com', name: 'A' }]);
    if (t.includes('from notification_prefs')) return Promise.resolve([{ user_id: 'u1', email_enabled: true, unsubscribed_at: null, unsubscribe_token: 't' }]);
    if (t.includes('band_notification_log')) return Promise.resolve([]);
    throw new Error(t);
  };
  const r = await notifyBandTouched(sql, { bandId: 'b', bandName: 'Sweet Water', actorUserId: null,
    changeSummary: 'Spotify badge updated', mailer: { async sendEmail(m) { sent.push(m); return { ok: true }; } } });
  assert.equal(r.sent, 1);
  assert.match(sent[0].text, /Updated by Six Degrees admin tools\./);
  assert.match(sent[0].text, /What changed: Spotify badge updated\./);
});
test('every band write path passes a change summary; no email selected for actor', () => {
  for (const f of ['bands.mjs','bands_create.mjs','bands_edit.mjs','bands_edit_members.mjs']) {
    assert.match(readFileSync(new URL(`../netlify/functions/${f}`, import.meta.url), 'utf8'), /changeSummary:/, f);
  }
  const notify = readFileSync(new URL('../netlify/functions/_notify.mjs', import.meta.url), 'utf8');
  assert.doesNotMatch(notify, /select name, email from users/);
});
