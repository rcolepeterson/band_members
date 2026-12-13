// Band-update notification orchestration — the "who gets emailed when a
// band changes" logic, shared by every write endpoint.
//
// The engagement loop: when a band is added or edited by someone, everyone
// who has "touched" that band gets at most one teaser email per 24 hours.
//
// "Touched" = created the band, edited it (bands.added_by / bands.edited_by
// plus the contributions log), or explicitly follows it (band_follows).
// The contributions table is the recipient source for creators/editors — no
// new tracking needed there; follows are the only new affordance (a "Follow
// this band" button on the band card, see follows.mjs).
//
// Rules (all enforced here, not in the callers):
//   - Never notify the actor about their own edit.
//   - Honor the per-user preference (notification_prefs.email_enabled and
//     unsubscribed_at). Default ON — the loop only works if people are in
//     it; opting out is one tap away (user card toggle, one-click footer
//     link).
//   - 24-hour cooldown per (band, user): band_notification_log is the clock.
//   - Daily global cap (DAILY_SEND_CAP) as backstop against the Resend free
//     tier quota (100/day) — a runaway bug must not burn the quota.
//
// Failure contract: notifyBandTouched() NEVER throws and NEVER blocks the
// write it follows. Every failure mode (mailer unconfigured, DB hiccup,
// Resend error) is caught and logged; the band write already committed and
// its HTTP response is unaffected. Callers await it (serverless invocations
// may freeze after the response, so fire-and-forget promises are unreliable)
// but treat the result as informational.

import { generateToken } from './_db.mjs';
import { isPlaceholderEmail } from './_oauth.mjs';
import {
  buildBandUpdateEmail,
  buildMemberUpdateEmail,
  isMailerConfigured,
  sendEmail as defaultSendEmail,
  SITE_URL,
} from './_mailer.mjs';

export const NOTIFY_COOLDOWN_HOURS = 24;

// Event types for granular preferences. Band events notify band followers;
// member events notify member followers.
export const EVENT_BAND_MEMBER_JOINED = 'band_member_joined';
export const EVENT_BAND_BADGE_ADDED = 'band_badge_added';
export const EVENT_BAND_EDITED = 'band_edited';
export const EVENT_MEMBER_BAND_CHANGED = 'member_band_changed';
export const EVENT_MEMBER_EDITED = 'member_edited';

// Maps event types to notification_prefs columns.
const EVENT_PREF_COLUMN = {
  [EVENT_BAND_MEMBER_JOINED]: 'notify_band_member_joined',
  [EVENT_BAND_BADGE_ADDED]: 'notify_band_badge_added',
  [EVENT_BAND_EDITED]: 'notify_band_edited',
  [EVENT_MEMBER_BAND_CHANGED]: 'notify_member_band_changed',
  [EVENT_MEMBER_EDITED]: 'notify_member_edited',
};

// --- What changed: public, plain-language change summaries ----------------
// Built only from facts each write path already knows. No account emails,
// no bio text, no raw IDs.
const BAND_FIELD_LABELS = {
  name: 'band name edited', city: 'city edited', state: 'state edited',
  country: 'country edited', genre: 'genre edited',
  years_active: 'years active edited', label: 'label edited',
  albums: 'albums edited', bio: 'bio edited',
};
const LINK_LABELS = {
  spotify: 'Spotify', apple_music: 'Apple Music', youtube: 'YouTube',
  bandcamp: 'Bandcamp', instagram: 'Instagram', tiktok: 'TikTok',
  facebook: 'Facebook', x: 'X', website: 'website',
};
function cleanNames(names) {
  return [...new Set((names || []).filter((n) => typeof n === 'string' && n.trim()).map((n) => n.trim()))];
}
function nameList(names, count, noun) {
  const shown = names.slice(0, 4);
  const rest = count - shown.length;
  if (!shown.length) return `${count} ${noun}${count === 1 ? '' : 's'}`;
  return shown.join(', ') + (rest > 0 ? ` and ${rest} more` : '');
}
export function describeBandEditChanges(changes = {}, linksChanged = {}) {
  const parts = Object.keys(changes || {}).map((k) => BAND_FIELD_LABELS[k]).filter(Boolean);
  for (const [platform, url] of Object.entries(linksChanged || {})) {
    const label = LINK_LABELS[platform] || platform;
    parts.push(url ? `${label} badge updated` : `${label} badge removed`);
  }
  return parts.join('; ') || 'band details edited';
}
export function describeMemberChanges({ addedNames = [], addedCount = 0, removedNames = [], removedCount = 0, updatedCount = 0, renames = [], instrumentCount = 0 } = {}) {
  const parts = [];
  if (addedCount) parts.push(`${nameList(cleanNames(addedNames), addedCount, 'member')} added to the lineup`);
  if (removedCount) parts.push(`${nameList(cleanNames(removedNames), removedCount, 'member')} removed from the lineup`);
  if (updatedCount) parts.push(`${updatedCount} membership${updatedCount === 1 ? '' : 's'} edited (tenure, weight, or role)`);
  for (const r of (renames || []).slice(0, 4)) {
    if (r && r.old_name && r.new_name && r.old_name !== r.new_name) parts.push(`${r.old_name} renamed to ${r.new_name}`);
  }
  if (instrumentCount) parts.push(`instruments edited for ${instrumentCount} musician${instrumentCount === 1 ? '' : 's'}`);
  return parts.join('; ') || 'lineup edited';
}

// Backstop under Resend's 100/day free tier. The per-band cooldown is the
// real throttle; this just keeps a bug from eating the whole quota.
export const DAILY_SEND_CAP = 90;

// One-click unsubscribe link. The token is a per-user random secret stored
// on notification_prefs — no login needed, and it can't be guessed. Served
// by unsubscribe.mjs at /api/unsubscribe.
export function unsubscribeUrlFor(token) {
  return `${SITE_URL}/api/unsubscribe?token=${encodeURIComponent(token)}`;
}

// Ensure the user has a notification_prefs row, creating it (with a fresh
// unsubscribe token) on first use. Existing users predate the table, so
// lazy creation here covers everyone — no backfill migration needed.
export async function ensureNotifyPrefs(sql, userId) {
  const rows = await sql`
    select user_id, email_enabled, unsubscribed_at, unsubscribe_token,
      notify_band_member_joined, notify_band_badge_added, notify_band_edited,
      notify_member_band_changed, notify_member_edited, email_onboarding
    from notification_prefs
    where user_id = ${userId}
    limit 1
  `;
  if (rows.length) {
    if (!rows[0].unsubscribe_token) {
      const token = generateToken();
      const updated = await sql`
        update notification_prefs
        set unsubscribe_token = ${token}, updated_at = now()
        where user_id = ${userId}
        returning user_id, email_enabled, unsubscribed_at, unsubscribe_token,
          notify_band_member_joined, notify_band_badge_added, notify_band_edited,
          notify_member_band_changed, notify_member_edited, email_onboarding
      `;
      return updated[0];
    }
    return rows[0];
  }
  const token = generateToken();
  const inserted = await sql`
    insert into notification_prefs (user_id, email_enabled, unsubscribe_token)
    values (${userId}, true, ${token})
    returning user_id, email_enabled, unsubscribed_at, unsubscribe_token,
      notify_band_member_joined, notify_band_badge_added, notify_band_edited,
      notify_member_band_changed, notify_member_edited, email_onboarding
  `;
  return inserted[0];
}

// Everyone who touched the band except the actor. Union of:
//   - bands.added_by / bands.edited_by (direct attribution columns)
//   - contributions rows for this band (add_band / edit_band /
//     edit_band_members actions). contributions.band_id is TEXT (legacy
//     free-form), so compare against the string form of the uuid.
//   - band_follows rows (explicit follows)
// Distinct users with their email addresses. Preference filtering happens
// in notifyBandTouched, not here, so this stays a pure recipient query.
export async function getTouchedRecipients(sql, bandId, actorUserId) {
  const bandIdStr = String(bandId);
  const rows = await sql`
    select distinct u.id, u.email, u.notify_email, u.name
    from users u
    where u.id <> ${actorUserId}
      and (
        u.id in (select added_by from bands where id = ${bandId} and added_by is not null)
        or u.id in (select edited_by from bands where id = ${bandId} and edited_by is not null)
        or u.id in (
          select user_id from contributions
          where band_id = ${bandIdStr}
            and action in ('add_band', 'edit_band', 'edit_band_members')
        )
        or u.id in (select user_id from band_follows where band_id = ${bandId})
      )
  `;
  return rows;
}

async function notifyOneRecipient(sql, bandId, bandName, recipient, mailer, eventType, actorName, changeSummary) {
  const prefs = await ensureNotifyPrefs(sql, recipient.id);
  if (!prefs.email_enabled || prefs.unsubscribed_at) {
    return { sent: false, reason: 'opted out' };
  }
  // OAuth rows without a real address (Instagram sign-ins) carry a synthetic
  // placeholder email that is not routable — never attempt to mail it. (A
  // bounce to a dead domain would only hurt sender reputation.)
  if (isPlaceholderEmail(recipient.email)) {
    return { sent: false, reason: 'no routable email address' };
  }
  // Granular event-type opt-out: skip if the user disabled this event type.
  if (eventType && EVENT_PREF_COLUMN[eventType]) {
    const col = EVENT_PREF_COLUMN[eventType];
    if (prefs[col] === false) {
      return { sent: false, reason: 'event type opted out' };
    }
  }
  const cooled = await sql`
    select 1 from band_notification_log
    where band_id = ${bandId}
      and user_id = ${recipient.id}
      and sent_at > now() - (${NOTIFY_COOLDOWN_HOURS} * interval '1 hour')
    limit 1
  `;
  if (cooled.length) {
    return { sent: false, reason: 'cooldown' };
  }
  const email = buildBandUpdateEmail({
    bandName,
    actorName,
    changeSummary,
    unsubscribeUrl: unsubscribeUrlFor(prefs.unsubscribe_token),
  });
  // Use notify_email override if set (e.g. Aaron's business email for
  // system notifications, separate from player sign-in email)
  const toEmail = recipient.notify_email || recipient.email;
  const result = await mailer.sendEmail({ to: toEmail, ...email });
  if (!result.ok) {
    console.warn('notify: send failed for user', recipient.id, result.error);
    return { sent: false, reason: 'send failed' };
  }
  await sql`
    insert into band_notification_log (band_id, user_id)
    values (${bandId}, ${recipient.id})
  `;
  return { sent: true };
}

export async function notifyBandTouched(
  sql,
  { bandId, bandName, actorUserId, mailer = { sendEmail: defaultSendEmail }, eventType = EVENT_BAND_EDITED, changeSummary = null }
) {
  try {
    if (!isMailerConfigured()) {
      return { ok: true, sent: 0, skipped: 'mailer not configured' };
    }
    const counted = await sql`
      select count(*)::int as n from band_notification_log
      where sent_at > now() - interval '24 hours'
    `;
    if (counted[0] && counted[0].n >= DAILY_SEND_CAP) {
      console.warn('notify: daily send cap reached, skipping');
      return { ok: true, sent: 0, skipped: 'daily cap' };
    }
    // Actor for the "Updated by ..." line. Display name only — account
    // emails never go in notification mail. A signed-in editor with no
    // display name (or a failed lookup) gets an honest generic label;
    // no actor at all means the admin-token path, labeled as tools,
    // never as an invented person.
    let actorName = actorUserId ? 'a signed-in Six Degrees editor' : 'Six Degrees admin tools';
    if (actorUserId) {
      try {
        const rows = await sql`select name from users where id = ${actorUserId} limit 1`;
        const name = rows.length && rows[0].name && rows[0].name.trim();
        if (name) actorName = name;
      } catch (err) {
        console.warn('notify: actor lookup failed', err && err.message);
      }
    }
    const recipients = await getTouchedRecipients(sql, bandId, actorUserId);
    // Parallel sends — each recipient is independent, and at hobby scale
    // the fan-out is a handful of emails. Individual failures are caught
    // per-recipient so one bad address can't sink the rest.
    const outcomes = await Promise.allSettled(
      recipients.map((r) =>
        notifyOneRecipient(sql, bandId, bandName, r, mailer, eventType, actorName, changeSummary).catch((err) => {
          console.warn('notify: recipient failed', r.id, err && err.message);
          return { sent: false, reason: 'error' };
        })
      )
    );
    const sent = outcomes.filter(
      (o) => o.status === 'fulfilled' && o.value && o.value.sent
    ).length;
    return { ok: true, sent };
  } catch (err) {
    console.warn('notifyBandTouched failed (non-fatal)', err && err.message);
    return { ok: false, sent: 0 };
  }
}

// --- Member notifications -------------------------------------------------
// Mirrors the band flow: users who follow a member get emailed when that
// member's bands change (career tracking) or their card is edited.

export async function getMemberFollowRecipients(sql, memberId, actorUserId) {
  const rows = await sql`
    select distinct u.id, u.email, u.notify_email, u.name
    from users u
    where u.id <> ${actorUserId}
      and u.id in (select user_id from member_follows where member_id = ${memberId})
  `;
  return rows;
}

async function notifyOneMemberRecipient(sql, memberId, memberName, recipient, mailer, eventType) {
  const prefs = await ensureNotifyPrefs(sql, recipient.id);
  if (!prefs.email_enabled || prefs.unsubscribed_at) {
    return { sent: false, reason: 'opted out' };
  }
  // Same placeholder-email guard as notifyOneRecipient: Instagram sign-ins
  // have no real address, so there is nothing to mail.
  if (isPlaceholderEmail(recipient.email)) {
    return { sent: false, reason: 'no routable email address' };
  }
  if (eventType && EVENT_PREF_COLUMN[eventType]) {
    const col = EVENT_PREF_COLUMN[eventType];
    if (prefs[col] === false) {
      return { sent: false, reason: 'event type opted out' };
    }
  }
  const cooled = await sql`
    select 1 from member_notification_log
    where member_id = ${memberId}
      and user_id = ${recipient.id}
      and sent_at > now() - (${NOTIFY_COOLDOWN_HOURS} * interval '1 hour')
    limit 1
  `;
  if (cooled.length) {
    return { sent: false, reason: 'cooldown' };
  }
  const eventLabels = {
    [EVENT_MEMBER_BAND_CHANGED]: 'joined a new band',
    [EVENT_MEMBER_EDITED]: 'was recently updated',
  };
  const email = buildMemberUpdateEmail({
    memberName,
    unsubscribeUrl: unsubscribeUrlFor(prefs.unsubscribe_token),
    eventLabel: eventLabels[eventType] || 'was recently updated',
  });
  const toEmail = recipient.notify_email || recipient.email;
  const result = await mailer.sendEmail({ to: toEmail, ...email });
  if (!result.ok) {
    console.warn('notify member: send failed for user', recipient.id, result.error);
    return { sent: false, reason: 'send failed' };
  }
  await sql`
    insert into member_notification_log (member_id, user_id)
    values (${memberId}, ${recipient.id})
  `;
  return { sent: true };
}

export async function notifyMemberTouched(
  sql,
  { memberId, memberName, actorUserId, mailer = { sendEmail: defaultSendEmail }, eventType = EVENT_MEMBER_EDITED }
) {
  try {
    if (!isMailerConfigured()) {
      return { ok: true, sent: 0, skipped: 'mailer not configured' };
    }
    const counted = await sql`
      select count(*)::int as n from member_notification_log
      where sent_at > now() - interval '24 hours'
    `;
    if (counted[0] && counted[0].n >= DAILY_SEND_CAP) {
      console.warn('notify member: daily send cap reached, skipping');
      return { ok: true, sent: 0, skipped: 'daily cap' };
    }
    const recipients = await getMemberFollowRecipients(sql, memberId, actorUserId);
    const outcomes = await Promise.allSettled(
      recipients.map((r) =>
        notifyOneMemberRecipient(sql, memberId, memberName, r, mailer, eventType).catch((err) => {
          console.warn('notify member: recipient failed', r.id, err && err.message);
          return { sent: false, reason: 'error' };
        })
      )
    );
    const sent = outcomes.filter(
      (o) => o.status === 'fulfilled' && o.value && o.value.sent
    ).length;
    return { ok: true, sent };
  } catch (err) {
    console.warn('notifyMemberTouched failed (non-fatal)', err && err.message);
    return { ok: false, sent: 0 };
  }
}

// Contributor thank-you email (Aaron, 2026-10-19): thanks the person who
// added or edited a band. Max once per 24h per contributor.
//
// Failure contract: never throws, never blocks the write. Returns { sent }.
export async function sendContributorThankYou(sql, {
  contributorId,
  contributorEmail,
  contributorName,
  bandName,
  action = 'added',
  mailer = null,
} = {}) {
  try {
    if (!contributorId || !contributorEmail) return { ok: true, sent: 0, skipped: 'no contributor' };
    const { isMailerConfigured, buildContributorThankYouEmail, sendEmail: defaultSendEmail } =
      await import('./_mailer.mjs');
    if (!isMailerConfigured()) {
      return { ok: true, sent: 0, skipped: 'mailer not configured' };
    }
    const send = mailer || defaultSendEmail;

    // 24h cooldown per contributor (not per band — one thank-you per day max).
    const recent = await sql`
      select 1 from contributor_thankyou_log
      where user_id = ${contributorId}
        and sent_at > now() - interval '24 hours'
      limit 1
    `;
    if (recent && recent.length) {
      return { ok: true, sent: 0, skipped: 'cooldown' };
    }

    const { subject, html, text } = buildContributorThankYouEmail({
      contributorName, bandName, action,
    });
    const result = await send({ to: contributorEmail, subject, html, text });
    if (result && result.ok !== false) {
      await sql`
        insert into contributor_thankyou_log (user_id, sent_at)
        values (${contributorId}, now())
      `;
      return { ok: true, sent: 1 };
    }
    return { ok: true, sent: 0, skipped: 'send failed' };
  } catch (err) {
    console.warn('sendContributorThankYou failed (non-fatal)', err && err.message);
    return { ok: false, sent: 0 };
  }
}
