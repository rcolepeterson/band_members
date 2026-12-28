// verify-refresh-v1: when a cached verification verdict must refresh
// on card open. Pure logic, mirrored inline in graph/index.html (the
// card code is a classic inline script and cannot import modules --
// same precedent as the license registry mirror; tests pin both
// copies to the same thresholds).
//
// Live defects Dec 27, 2026 after #645: the endpoint's degraded-cache
// 1h expiry was unreachable because the card UI returned early on any
// cached row and never POSTed. Iron Maiden stayed Provisional /
// 1 source / verified 1 day ago; Alice Cooper kept cached City 0.
//
// Refresh when the cached row is:
//   - stale: older than 24h, or
//   - degraded: exactly one source family present (a transport
//     failure may have been recorded as data) and older than 1h, or
//   - legacy: breakdown has no roster row (predates roster +
//     city-formation scoring) and older than 1h. Fresh verdicts
//     always carry a roster row, unverified when no evidence, so
//     legacy expiry cannot loop.

export const VERIFY_STALE_MS = 24 * 60 * 60 * 1000;
export const VERIFY_DEGRADED_MS = 60 * 60 * 1000;

export function verificationNeedsRefresh(verification, nowMs = Date.now()) {
  if (!verification || typeof verification.overall_score !== 'number') return false;
  const verifiedAtMs = new Date(verification.verified_at).getTime();
  if (!Number.isFinite(verifiedAtMs)) return true;
  const ageMs = nowMs - verifiedAtMs;
  const bd0 = verification.breakdown || {};
  if (bd0.roster && typeof verification.roster_count === 'number'
      && typeof bd0.roster.ours === 'number'
      && verification.roster_count !== bd0.roster.ours) return true;
  if (ageMs > VERIFY_STALE_MS) return true;
  if (ageMs <= VERIFY_DEGRADED_MS) return false;
  const sources = verification.sources || {};
  const hasMb = Boolean(sources.musicbrainz);
  const hasWiki = Boolean(sources.wikipedia);
  if (hasMb !== hasWiki) return true;
  if (!hasMb && !hasWiki) return true;
  const breakdown = verification.breakdown || {};
  if (!breakdown.roster) return true;
  // Roster filled/trimmed since verdict (SQL packets don't bump
  // bands.updated_at): status endpoint reports current roster_count.
  if (typeof verification.roster_count === 'number'
      && typeof breakdown.roster.ours === 'number'
      && verification.roster_count !== breakdown.roster.ours) return true;
  return false;
}
