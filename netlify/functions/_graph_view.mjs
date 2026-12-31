// Server-side graph views (governor v1) — shared logic for
// graph-view.mjs (sync endpoint) and graph-view-background.mjs (worker).
//
// PURPOSE: compute one neighborhood view (nodes + links + positions) on the
// server from the /api/bands payload, so the phone downloads just that view
// instead of laying out the whole corpus. The layout code is NOT reimplemented
// here: polygonLayout / radialLayout / getNeighborhood / roleForNode /
// classifyNode are imported unchanged from scripts/, exactly as the client
// uses them (scripts/sigma-explorer.mjs renderNeighborhood). NO solver code
// is changed by this file, and 1-2 degree output is byte-identical to local
// compute because it IS local compute, run on the server.
//
// DEPENDENCY RULE: this module must stay free of @netlify/blobs and
// @neondatabase/serverless imports so tests can import it with plain node
// (no installed node_modules on the VM). Blobs/Neon access lives in the
// endpoint files, which pass `sql` / `store` in. The blob-key hash below
// mirrors netlify/functions/_graph_cache.mjs::blobKeyFor's algorithm; the
// api-bands blob key itself is computed by callers via _graph_cache so the
// two can never drift apart.
//
// MASTER-GRAPH ADAPTATION: mirrors graph/index.html buildMasterGraph() +
// normalizeNeonToRows() for ids/types:
//   - band node id = plain band name, UNLESS several bands share a normalized
//     name in different locations, in which case the most prominent location
//     cluster keeps the plain name and the rest get "Name — City, State" ids
//     (the client's disambiguatedBandId). Display name stays the plain name.
//     Prominence (Aaron, 2026-12-19: the world-famous Skid Row is Tom's
//     River, NJ, so it reads plain "Skid Row" and Aberdeen/Dublin carry the
//     city): roster size plus official-link count, summed over the cluster,
//     earliest-created only as the tiebreak. UUIDs already carry identity;
//     this decides only which twin a visitor reads unadorned.
//   - person node id = plain member name for a lone record (or the most
//     prominent of a same-name group: popularity_score, then distinct-band
//     count -- same-name-people-v1, assignPersonNodeIds in
//     scripts/neighborhood-helpers.mjs, mirrored in graph/index.html).
//     Same-name losers get "Name — City, State" (instrument / first band /
//     numeric fallbacks); a person who shares a BAND's name keeps the
//     "Name (musician)" winner form. Before this, two different Amy Lees
//     minted one id and fused into a single node bridging both bands.
//   - links: one per membership, source = band node id, target = person id.
//   - ORPHANS ARE FIRST-CLASS (orphan-anchor-v1, Aaron's standing rule):
//     bands/people with no memberships are still nodes, so a row search
//     suggests is an anchor the view can serve. Before this, nodes came
//     only from the memberships loop, so a zero-member band (Lou Reed solo,
//     2026-12-12) was suggested by /api/graph-search and then 404'd here as
//     an unknown anchor. An orphan whose display id is already taken (a
//     same-name band in the same location cluster)
//     adds no second node -- display ids stay unique, and its uuid aliases to that shared
//     node (anchorAliases) instead of 404'ing. This deliberately diverges from the
//     local buildMasterGraph, which still builds nodes from membership rows
//     only; governor is the default path, ?governor=0 keeps the old gap.
//   - NO bios and NO band_links are carried into views (the endpoint must
//     never return them); band genre is kept because the client node has it.
//     Band nodes carry linkCount (official-link COUNT only, no URLs) so
//     capped band fans rank by prominence (fan-prominence-v1).
// ORDER-INDEPENDENCE: bands are sorted by (created_at, id) before grouping
// and person city fallbacks pick the alphabetically-first band, so shuffled
// input produces identical node ids and identical positions (the layout
// modules already sort nodes/links internally).

import {
  buildAdjacency,
  getNeighborhood,
  radialLayout,
  roleForNode,
  classifyNode,
  normalizeAnchorKey,
  PERSON_ID_SUFFIX,
  assignPersonNodeIds,
} from '../../scripts/neighborhood-helpers.mjs';
import { polygonLayout } from '../../scripts/polygon-layout.mjs';

// --- Giant-view rule -------------------------------------------------------
// Sync functions time out (10s default / 26s Pro) while a giant layout can
// take ~180s (server-view-plan-back-v1.md: Matt Cameron 3-hop Expand). Any
// view matching this rule is NEVER laid out synchronously: the sync endpoint
// returns 202 {status:'computing'} and the background worker computes it.
// INTEGRATION NOTE (governor v1): only polygon views (hops <= 3) can hit the
// ~180s refine phase. Hops 4-6 use radialLayout, which has no refine phase
// and places nodes in linear time, so a deep radial view is laid out
// synchronously even at the 400-node budget. Forcing hops > 3 through the
// background worker would only add a retry round-trip for a fast layout.
export const GIANT_MAX_NODES = 100;
export const GIANT_MAX_HOPS = 3;
export function isGiantView({ nodeCount = 0, hops = 0 } = {}) {
  return hops <= GIANT_MAX_HOPS && nodeCount > GIANT_MAX_NODES;
}

// --- Param defaults / validation -------------------------------------------
export const VIEW_DEFAULTS = Object.freeze({
  hops: 2,
  maxNodes: 100,
  satelliteCap: 7,
  // FIRST-GROUP ORDERING (first-group-ordering-v1): the anchor's own
  // neighbors show 10; deeper nodes stay at satelliteCap (7). The hub cap
  // is its own param so the deeper cap is untouched.
  hubSatelliteCap: 10,
  // 0-based hub-group window into the anchor's ordered neighbors (see
  // getNeighborhood); clamped to the last group, never empty.
  hubGroup: 0,
  minSeparation: 140,
});
export const VIEW_LIMITS = Object.freeze({
  hops: [1, 6],
  maxNodes: [1, 400],
  satelliteCap: [1, 30],
  hubSatelliteCap: [1, 30],
  hubGroup: [0, 100],
  minSeparation: [1, 1000],
});

// Normalize raw (string-or-number) view params. Throws Error on any invalid
// value; callers map that to HTTP 400. `anchor` is required (non-empty).
export function normalizeViewParams(raw = {}) {
  const anchor = String(raw.anchor ?? '').trim();
  if (!anchor) throw new Error('anchor is required');
  const parse = (value, fallback, [lo, hi], name) => {
    if (value === undefined || value === null || value === '') return fallback;
    const n = Number(value);
    if (!Number.isInteger(n) || n < lo || n > hi) {
      throw new Error(`${name} must be an integer in ${lo}..${hi}`);
    }
    return n;
  };
  const satelliteCap = parse(raw.satelliteCap, VIEW_DEFAULTS.satelliteCap, VIEW_LIMITS.satelliteCap, 'satelliteCap');
  // FIRST-GROUP ORDERING FIX (CI: giant-rule test): an omitted hub cap must
  // never CLAMP an explicitly larger satelliteCap — the hub cap is a floor
  // of 10 for the default view, not a ceiling. Only an explicitly passed
  // hubSatelliteCap overrides the caller's satelliteCap.
  const hubSatelliteCap = (raw.hubSatelliteCap === undefined || raw.hubSatelliteCap === null || raw.hubSatelliteCap === '')
    ? Math.max(satelliteCap, VIEW_DEFAULTS.hubSatelliteCap)
    : parse(raw.hubSatelliteCap, VIEW_DEFAULTS.hubSatelliteCap, VIEW_LIMITS.hubSatelliteCap, 'hubSatelliteCap');
  // Solo-name person anchor: kind forces typed resolution server-side
  // (person/member -> person node even when a same-name band exists).
  const kindRaw = String(raw.kind ?? '').trim().toLowerCase();
  const kind = (kindRaw === 'person' || kindRaw === 'member') ? 'person'
    : kindRaw === 'band' ? 'band' : null;
  return {
    anchor,
    kind,
    hops: parse(raw.hops, VIEW_DEFAULTS.hops, VIEW_LIMITS.hops, 'hops'),
    maxNodes: parse(raw.maxNodes, VIEW_DEFAULTS.maxNodes, VIEW_LIMITS.maxNodes, 'maxNodes'),
    satelliteCap,
    hubSatelliteCap,
    hubGroup: parse(raw.hubGroup, VIEW_DEFAULTS.hubGroup, VIEW_LIMITS.hubGroup, 'hubGroup'),
    minSeparation: parse(raw.minSeparation, VIEW_DEFAULTS.minSeparation, VIEW_LIMITS.minSeparation, 'minSeparation'),
  };
}

// --- Cache keys ------------------------------------------------------------
// Same hash as _graph_cache.mjs::blobKeyFor (imul-31, base36). Exported so
// tests can assert a key embeds the version hash.
export function hashString(value) {
  let h = 0;
  const s = String(value ?? '');
  for (let i = 0; i < s.length; i++) {
    h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

// Deterministic key for one view. Includes EVERYTHING that affects positions:
// the data version (as its hash — no raw timestamps in the key beyond what
// the version string itself carries) plus anchor, hops, maxNodes, satelliteCap
// and minSeparation. Same inputs -> same key -> same cached positions.
// A data edit changes the version, so the old key is simply never served
// again (orphaned, never reused).
// NAMESPACE (orphan-anchor-v1): a 404 was never cached, so a formerly
// unknown orphan anchor computes fresh on its own -- but every view cached
// before orphans became nodes carries a stale totalNodes, and view blobs
// have no TTL (only the data version retires them). The 'orphan1' segment
// retires those views once, so Counts is right immediately after deploy
// instead of after the next data edit. Giant views recompute once through
// the background worker, the same as after any data-version change.
// NAMESPACE (fan-layout-v1): band -> members placement changed from the
// 360° polygon to the leaf fan, and the edge cap now keeps spanning-tree
// edges first. Positions change with no data edit, so the 'fan1' segment
// retires every polygon-era cached view once at deploy; giant views
// recompute once through the background worker, same as above.
// NAMESPACE (same-name-people-v1): same-name people split into distinct
// nodes, so every cached view that fused them (one Amy Lee bridging
// Evanescence and the Coral Reefer Band) is wrong with no data edit.
// The 'people1' segment retires those views once at deploy.
// NAMESPACE (comet-cap-v1): fan staircase offset now decays (bounded)
// instead of growing linearly with rank, so fan positions change with
// no data edit. The 'comet1' segment retires pre-cap cached views once
// at deploy, same as above.
// NAMESPACE (wedge-subtree v1+v2): wedge sectors changed band placement
// and the untangle pass rearranges whole constellations, so positions
// change with no data edit. The 'untangle1' segment retires pre-wedge
// cached views once at deploy, same as above.
// NAMESPACE (fast-layout-v1): delta-scored refine + hard budget change
// positions on large views; 'fast1' retires untangle1 views (some cached
// at 26 crossings after 30s computes) once at deploy.
// NAMESPACE (fan-prominence-v1): capped band fans now rank by prominence
// (roster + 3/official link) instead of founder-first, so WHICH bands a
// person's constellation shows changes with no data edit (Vivian Campbell
// gains Dio + Def Leppard). 'fanrank1' retires fast1 views once.
// NAMESPACE (fan-rank-v2): formal chairs earn a gated bonus over
// prominence (Clapton gains Cream in his hub), so WHICH bands show
// changes again with no data edit. 'fanrank2' retires fanrank1 views.
export function cacheKeyFor(version, params) {
  const p = normalizeViewParams(params);
  const versionHash = hashString(version);
  const paramsHash = hashString(JSON.stringify([
    p.anchor, p.kind, p.hops, p.maxNodes, p.satelliteCap, p.hubSatelliteCap, p.hubGroup, p.minSeparation,
  ]));
  return `graph-view-people1-comet1-untangle1-fast1-fanrank2-v${versionHash}-${paramsHash}`;
}

// --- Identity helpers (mirrors graph/index.html) ---------------------------
function normalizeIdentityKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}
// Client's normalizeKey (person-suffix decision): lowercase + whitespace only.
function normalizeKey(value) {
  return String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
}
function citiesMatch(a, b) {
  const ka = normalizeIdentityKey(a);
  const kb = normalizeIdentityKey(b);
  if (!ka || !kb) return true;
  const ta = ka.split(' ');
  const tb = kb.split(' ');
  const small = ta.length <= tb.length ? ta : tb;
  const bigSet = new Set(ta.length <= tb.length ? tb : ta);
  return small.every((token) => bigSet.has(token));
}
function locationLabel({ city, state, country }) {
  const c = String(city || '').trim();
  const s = String(state || '').trim();
  const co = String(country || '').trim();
  if (co === 'USA') {
    if (c && s) return `${c}, ${s}`;
    return c || s || 'USA';
  }
  if (c && co) return `${c}, ${co}`;
  return c || co || '';
}
function disambiguatedBandId(name, city, state, country) {
  const label = locationLabel({ city, state, country }) || 'Unknown location';
  return `${name} — ${label}`;
}

// --- Master graph ----------------------------------------------------------
export function buildMasterFromPayload(payload = {}) {
  const bands = [...(payload.bands || [])];
  const members = [...(payload.members || [])];
  const memberships = [...(payload.memberships || [])];
  const bandsById = new Map(bands.map((b) => [b.id, b]));
  const membersById = new Map(members.map((m) => [m.id, m]));

  // Deterministic band order (created_at, then id) so suffix assignment does
  // not depend on payload order.
  const orderedBands = bands.slice().sort((a, b) =>
    String(a.created_at || '').localeCompare(String(b.created_at || '')) ||
    String(a.id).localeCompare(String(b.id)));

  // Same-name band groups -> location clusters -> node ids.
  const bandNameKeys = new Set(bands.map((b) => normalizeKey(b.name)).filter(Boolean));
  const groups = new Map();
  for (const band of orderedBands) {
    const key = normalizeIdentityKey(band.name);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(band);
  }
  const memberCountByBandId = new Map();
  for (const m of memberships) {
    memberCountByBandId.set(m.band_id, (memberCountByBandId.get(m.band_id) || 0) + 1);
  }
  const linkCountByBandId = new Map();
  for (const link of payload.band_links || []) {
    linkCountByBandId.set(link.band_id, (linkCountByBandId.get(link.band_id) || 0) + 1);
  }
  const nodeIdByBandId = new Map();
  for (const group of groups.values()) {
    const clusters = [];
    for (const band of group) {
      const countryKey = normalizeIdentityKey(band.country);
      const cluster = clusters.find((c) => {
        const first = c[0];
        const firstCountry = normalizeIdentityKey(first.country);
        return citiesMatch(first.city, band.city) &&
          (firstCountry === countryKey || !firstCountry || !countryKey);
      });
      if (!cluster) { const next = [band]; clusters.push(next); }
      else cluster.push(band);
    }
    // Prominence decides the plain name (see header): each cluster scores
    // its bands' roster sizes plus 3 per official link (a verified badge
    // row is a fame signal a bare roster is not). Highest score keeps the
    // plain name; ties keep the earliest-created cluster, so equal twins
    // never flip between loads. Every band in the winning cluster shares
    // the plain id (same-name/same-place rows already merge to one node);
    // losing clusters carry their city.
    const clusterScore = (cluster) => cluster.reduce((sum, band) =>
      sum + (memberCountByBandId.get(band.id) || 0) +
        3 * (linkCountByBandId.get(band.id) || 0), 0);
    let winner = clusters[0];
    for (const cluster of clusters.slice(1)) {
      if (clusterScore(cluster) > clusterScore(winner)) winner = cluster;
    }
    for (const cluster of clusters) {
      for (const band of cluster) {
        nodeIdByBandId.set(band.id,
          (clusters.length < 2 || cluster === winner)
            ? band.name
            : disambiguatedBandId(band.name, band.city, band.state, band.country));
      }
    }
  }

  // Same-name people (same-name-people-v1): assign every member record
  // its node id up front -- winner plain, losers differentiator-suffixed
  // -- identically to graph/index.html normalizeNeonToRows. Membership
  // context (distinct-band count, alphabetically-first band name) feeds
  // prominence and the differentiator fallbacks; band node ids are
  // reserved so a person id can never collide with a band node.
  const memberBandIds = new Map();
  const firstBandNames = new Map();
  for (const m of memberships) {
    if (!memberBandIds.has(m.member_id)) memberBandIds.set(m.member_id, new Set());
    memberBandIds.get(m.member_id).add(m.band_id);
    const bandName = String((bandsById.get(m.band_id) || {}).name || '').trim();
    if (bandName && (!firstBandNames.has(m.member_id)
      || bandName.localeCompare(firstBandNames.get(m.member_id)) < 0)) {
      firstBandNames.set(m.member_id, bandName);
    }
  }
  const membershipCounts = new Map(
    [...memberBandIds.entries()].map(([id, set]) => [id, set.size]));
  const personIdByMemberId = assignPersonNodeIds(members, {
    membershipCounts,
    firstBandNames,
    bandNameKeys,
    reservedIds: new Set(nodeIdByBandId.values()),
  });
  const personNodeId = (member) => {
    if (member && personIdByMemberId.has(member.id)) return personIdByMemberId.get(member.id);
    const clean = String((member && member.name) || '').trim();
    if (!clean) return clean;
    if (clean.endsWith(PERSON_ID_SUFFIX)) return clean;
    return bandNameKeys.has(normalizeKey(clean)) ? clean + PERSON_ID_SUFFIX : clean;
  };

  // Official-link count per band NODE id (summed over same-name rows that
  // share the node), for capped-fan prominence ranking (fan-prominence-v1).
  const linkCountByNodeId = new Map();
  for (const band of bands) {
    const nodeId = nodeIdByBandId.get(band.id);
    if (!nodeId) continue;
    linkCountByNodeId.set(nodeId,
      (linkCountByNodeId.get(nodeId) || 0) + (linkCountByBandId.get(band.id) || 0));
  }
  const nodeMap = new Map();
  const links = [];
  // Per-person candidate band rows for the city/state/country fallback,
  // picked deterministically (alphabetically-first band node id).
  const personBandRows = new Map();
  for (const m of memberships) {
    const band = bandsById.get(m.band_id) || {};
    const member = membersById.get(m.member_id) || {};
    const bandNodeId = nodeIdByBandId.get(m.band_id) || band.name || '';
    const memberName = String(member.name || '').trim();
    if (!bandNodeId || !memberName) continue;
    const pid = personNodeId(member);
    if (!nodeMap.has(bandNodeId)) {
      nodeMap.set(bandNodeId, {
        id: bandNodeId,
        // Neon uuid, carried so the client can fetch the exact card and so
        // the server can resolve a uuid anchor back to this display id.
        // It is a single row's key, not corpus data, and carries no bio.
        uuid: band.id || '',
        name: band.name || bandNodeId,
        type: 'band',
        city: band.city || '',
        state: band.state || '',
        country: band.country || '',
        formedInCity: band.formed_in_city || '',
        formedInState: band.formed_in_state || '',
        formedInCountry: band.formed_in_country || '',
        alsoCities: Array.isArray(band.also_cities) ? band.also_cities : [],
        genre: band.genre || '',
        linkCount: linkCountByNodeId.get(bandNodeId) || 0,
      });
    }
    if (!personBandRows.has(pid)) personBandRows.set(pid, []);
    personBandRows.get(pid).push({ bandNodeId, band });
    if (!nodeMap.has(pid)) {
      nodeMap.set(pid, {
        id: pid,
        // Neon uuid, same purpose as on band nodes (see above).
        uuid: member.id || '',
        name: memberName,
        type: 'person',
        city: member.city || '',
        state: member.state || '',
        country: member.country || '',
        originCity: member.origin_city || '',
        originState: member.origin_state || '',
        originCountry: member.origin_country || '',
        alsoCities: Array.isArray(member.also_cities) ? member.also_cities : [],
        instrument1: member.instrument1 || '',
        instrument2: member.instrument2 || '',
        popularity_score: member.popularity_score != null ? Number(member.popularity_score) : 0,
      });
    }
    links.push({
      source: bandNodeId,
      target: pid,
      relation: (m.relation || 'member_of').trim ? String(m.relation || 'member_of').trim() : 'member_of',
      weight: Number(m.weight != null ? m.weight : 1),
    });
  }
  // ORPHANS (orphan-anchor-v1): every band/person row the memberships loop
  // did not reach becomes a node with no links, under the same deterministic
  // display id it would have had connected (nodeIdByBandId already covers
  // every named band; assignPersonNodeIds already suffixes same-name
  // losers and a person who shares a band's name, orphan band included).
  // Added AFTER the memberships loop and
  // only when the id is free, so a connected node is never overwritten and
  // a same-name/same-cluster orphan never creates a duplicate id. Bands run
  // in (created_at, id) order and people in id order, so which row wins a
  // shared id never depends on payload order. No bios, same fields as the
  // connected nodes above.
  for (const band of orderedBands) {
    const bandNodeId = nodeIdByBandId.get(band.id) || '';
    if (!bandNodeId || nodeMap.has(bandNodeId)) continue;
    nodeMap.set(bandNodeId, {
      id: bandNodeId,
      uuid: band.id || '',
      name: band.name || bandNodeId,
      type: 'band',
      city: band.city || '',
      state: band.state || '',
      country: band.country || '',
      formedInCity: band.formed_in_city || '',
      formedInState: band.formed_in_state || '',
      formedInCountry: band.formed_in_country || '',
      alsoCities: Array.isArray(band.also_cities) ? band.also_cities : [],
      genre: band.genre || '',
      linkCount: linkCountByNodeId.get(bandNodeId) || 0,
    });
  }
  const orderedMembers = members.slice().sort((a, b) =>
    String(a.id).localeCompare(String(b.id)));
  for (const member of orderedMembers) {
    const memberName = String(member.name || '').trim();
    if (!memberName) continue;
    const pid = personNodeId(member);
    if (!pid || nodeMap.has(pid)) continue;
    nodeMap.set(pid, {
      id: pid,
      uuid: member.id || '',
      name: memberName,
      type: 'person',
      city: member.city || '',
      state: member.state || '',
      country: member.country || '',
      originCity: member.origin_city || '',
      originState: member.origin_state || '',
      originCountry: member.origin_country || '',
      alsoCities: Array.isArray(member.also_cities) ? member.also_cities : [],
      instrument1: member.instrument1 || '',
      instrument2: member.instrument2 || '',
      popularity_score: member.popularity_score != null ? Number(member.popularity_score) : 0,
    });
  }
  // Person city fallback (client: the row's band location): deterministic
  // first band by node id, only when the member row itself has no location.
  for (const [pid, rows] of personBandRows) {
    const node = nodeMap.get(pid);
    if (!node || node.city || node.state || node.country) continue;
    const first = rows.slice().sort((a, b) => String(a.bandNodeId).localeCompare(String(b.bandNodeId)))[0];
    if (first) {
      node.city = first.band.city || '';
      node.state = first.band.state || '';
      node.country = first.band.country || '';
    }
  }
  // Person weight = minimum membership weight (buildMasterGraph's
  // personWeightMap); default 2.
  const minWeight = new Map();
  for (const link of links) {
    if (!minWeight.has(link.target) || link.weight < minWeight.get(link.target)) {
      minWeight.set(link.target, link.weight);
    }
  }
  const nodes = Array.from(nodeMap.values()).map((node) => {
    if (node.type !== 'person') return node;
    return { ...node, weight: minWeight.get(node.id) || 2 };
  });
  nodes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  links.sort((a, b) =>
    String(a.source).localeCompare(String(b.source)) ||
    String(a.target).localeCompare(String(b.target)));
  // Every row's uuid -> the display node that carries it. A node stores one
  // uuid, so a merged same-name row (orphan or connected) would otherwise
  // be suggested by search, offered by the groups tour, and then 404 here.
  // Server-internal only: layoutView never serializes the master, so this
  // map cannot ride along in a view response.
  const anchorAliases = new Map();
  for (const band of bands) {
    const id = nodeIdByBandId.get(band.id);
    if (band.id && id && nodeMap.has(id)) anchorAliases.set(String(band.id).trim().toLowerCase(), id);
  }
  for (const member of members) {
    const id = personNodeId(member);
    if (member.id && id && nodeMap.has(id)) anchorAliases.set(String(member.id).trim().toLowerCase(), id);
  }
  return { nodes, links, anchorAliases };
}

export function resolveAnchorId(masterNodes, anchor, anchorAliases = null, kind = null) {
  // Typed resolution first (solo-name-person-anchor-v1): ?person=Devin
  // Townsend must land on "Devin Townsend (musician)", not the solo band.
  if (kind === 'person' || kind === 'band') {
    const k = normalizeAnchorKey(anchor);
    for (const node of masterNodes) {
      if (!node || node.type !== kind) continue;
      if (normalizeAnchorKey(node.id) === k
        || normalizeAnchorKey(node.name) === k
        || normalizeAnchorKey(`${node.name || ''} (musician)`) === k) return node.id;
    }
  }
  const byId = new Map(masterNodes.map((n) => [n.id, n.id]));
  if (byId.has(anchor)) return anchor;
  const key = normalizeAnchorKey(anchor);
  for (const node of masterNodes) {
    if (normalizeAnchorKey(node.id) === key) return node.id;
  }
  // City-suffixed alias (prominence naming, 2026-12-19): an old link to
  // "Skid Row — Tom's River, NJ" names that band exactly and must keep
  // landing there now that it reads plain "Skid Row".
  for (const node of masterNodes) {
    // Bands and same-name-people winners alike: the explicit city form
    // aliases to the plain id (a loser's city form is its real id and
    // already matched above).
    if (!node || !node.name || !node.city) continue;
    const suffix = node.country && node.country !== 'USA'
      ? `${node.city}, ${node.country}`
      : node.state ? `${node.city}, ${node.state}` : node.city;
    if (normalizeAnchorKey(`${node.name} — ${suffix}`) === key) return node.id;
  }
  // INTEGRATION (governor v1): search results carry Neon uuids, while graph
  // display ids are names (city-suffixed for colliding bands). A uuid anchor
  // therefore resolves here to its display id, so a search selection can be
  // passed straight to /api/graph-view and to /api/graph-card with the same
  // key, including for colliding same-name bands where a plain name 404s.
  const uuidKey = String(anchor || '').trim().toLowerCase();
  if (uuidKey) {
    for (const node of masterNodes) {
      if (node.uuid && String(node.uuid).trim().toLowerCase() === uuidKey) return node.id;
    }
    // Merged same-name row: land on the shared display node, the same place
    // its plain name lands (orphan-anchor-v1).
    if (anchorAliases && anchorAliases.has(uuidKey)) return anchorAliases.get(uuidKey);
  }
  return null;
}

// Size of the connected component containing `anchorId`, by BFS over the
// full-master adjacency. This is what lets the client compute the
// other-groups count exactly (totalNodes - currentComponentNodeCount)
// without downloading any other component's nodes.
export function componentNodeCount(adjacency, anchorId) {
  if (!adjacency || !anchorId || !adjacency.has(anchorId)) return 0;
  const seen = new Set([anchorId]);
  const queue = [anchorId];
  // Index pointer, not queue.shift(): shift() is O(n) per pop, which made
  // this BFS quadratic over a ~31k-node component on every view compute.
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    for (const neighbor of adjacency.get(current) || []) {
      if (!seen.has(neighbor)) {
        seen.add(neighbor);
        queue.push(neighbor);
      }
    }
  }
  return seen.size;
}

function sortedObjectFromMap(map) {
  const out = {};
  for (const key of Array.from(map.keys()).sort((a, b) => String(a).localeCompare(String(b)))) {
    out[key] = map.get(key);
  }
  return out;
}

// Neighborhood selection + role/kind attachment, WITHOUT layout. This is the
// pure helper the sync endpoint uses to apply the giant rule BEFORE paying
// for a layout, and the helper tests use to assert the rule without running
// a ~180s layout. Returned `nodes` carry `role` (roleForNode vs the anchor,
// full master links) and `kind` (classifyNode, full master adjacency) so the
// client need not hold the full corpus to render identically.
const masterMemo = new WeakMap();
function masterAndAdjacency(payload) {
  let hit = masterMemo.get(payload);
  if (!hit) {
    const master = buildMasterFromPayload(payload);
    hit = { master, adjacency: buildAdjacency(master.nodes, master.links) };
    masterMemo.set(payload, hit);
  }
  return hit;
}

export function buildViewNodes(payload, rawParams) {
  const params = normalizeViewParams(rawParams);
  const { master, adjacency } = masterAndAdjacency(payload);
  const anchorId = resolveAnchorId(master.nodes, params.anchor, master.anchorAliases, params.kind);
  const empty = {
    anchor: params.anchor,
    anchorId: null,
    nodes: [],
    links: [],
    depths: {},
    depthsMap: new Map(),
    frontier: [],
    truncated: false,
    totalNodes: master.nodes.length,
    currentComponentNodeCount: 0,
    master,
    adjacency,
  };
  if (!anchorId) return empty;
  const view = getNeighborhood({
    nodes: master.nodes,
    links: master.links,
    anchorId,
    maxHops: params.hops,
    maxNodes: params.maxNodes,
    adjacency,
    maxSatellites: params.satelliteCap,
    hubSatellites: params.hubSatelliteCap,
    hubGroup: params.hubGroup,
  });
  const nodes = view.nodes.map((node) => ({
    ...node,
    // FIRST-GROUP ORDERING: view-layer per-band weight. The master node
    // carries the MINIMUM membership weight across all of a person's bands
    // (buildMasterFromPayload), which mis-renders a founder-elsewhere /
    // touring-here player. A view node instead carries the weight of the
    // membership edge that brought it into view (anchor edge for hop-1,
    // admitting parent edge deeper). The anchor itself has no admitting
    // edge and keeps the master weight. Sigma/governor rendering already
    // uses anchor-relative role and is unchanged by this.
    weight: node.type === 'person' && node.admittingWeight != null
      ? node.admittingWeight
      : node.weight,
    role: roleForNode(node, { anchorId, links: master.links }),
    // PARITY FIX (governor-node-parity-v1): the anchor's NATURAL kind,
    // not 'home-star'. classifyNode marks any anchor as home-star, and
    // the governor client used to trust that, rendering a non-Aaron
    // anchor as a tiny white label-free node. The home-star identity
    // belongs to the default anchor only and is re-applied client-side
    // via homeStarId (see governorDrawKind in sigma-explorer.mjs), which
    // is also the primary guard against stale cached views. Role still
    // uses anchorId — role is relative to the anchor, kind is not.
    kind: classifyNode(node, { anchorId: null, adjacency, links: master.links }),
  }));
  nodes.sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const links = view.links.slice().sort((a, b) =>
    String(a.source).localeCompare(String(b.source)) ||
    String(a.target).localeCompare(String(b.target)));
  return {
    anchor: anchorId,
    anchorId,
    nodes,
    links,
    depths: sortedObjectFromMap(view.depths),
    depthsMap: view.depths,
    frontier: view.frontier.slice().sort((a, b) => String(a).localeCompare(String(b))),
    truncated: view.truncated,
    hubGroupInfo: view.hubGroupInfo || null,
    totalNodes: master.nodes.length,
    currentComponentNodeCount: componentNodeCount(adjacency, anchorId),
    master,
    adjacency,
  };
}

// Layout step for an already-selected view. Polygon for hops <= 3 (client:
// polygonLayout minSeparation 140), radial for hops 4-6 (client:
// radialLayout spacing 190, full master adjacency + view depths — the exact
// arguments sigma-explorer.mjs passes, so output matches local compute).
export function layoutView(viewNodes, rawParams) {
  const params = normalizeViewParams(rawParams);
  if (!viewNodes.nodes.length) {
    return {
      anchor: params.anchor,
      hops: params.hops,
      maxNodes: params.maxNodes,
      satelliteCap: params.satelliteCap,
      hubSatelliteCap: params.hubSatelliteCap,
      hubGroup: params.hubGroup,
      minSeparation: params.minSeparation,
      nodes: [],
      links: [],
      positions: {},
      depths: {},
      frontier: [],
      truncated: false,
      hubGroupInfo: viewNodes.hubGroupInfo || null,
      totalNodes: viewNodes.totalNodes || 0,
      currentComponentNodeCount: 0,
    };
  }
  let positionsMap;
  if (params.hops <= 3) {
    positionsMap = polygonLayout({
      nodes: viewNodes.nodes,
      links: viewNodes.links,
      anchorId: viewNodes.anchorId,
      minSeparation: params.minSeparation,
      hops: params.hops,
      // Hard budget (Aaron 2026-12-26: max 5s load). Sync compute must
      // finish well inside the client timeout; layout phases return the
      // best valid layout they have when the budget runs out.
      budgetMs: 3000,
    });
  } else {
    positionsMap = radialLayout({
      nodes: viewNodes.nodes,
      links: viewNodes.links,
      anchorId: viewNodes.anchorId,
      depths: viewNodes.depthsMap,
      spacing: 190,
      adjacency: viewNodes.adjacency,
    });
  }
  const positions = {};
  for (const id of viewNodes.nodes.map((n) => n.id).sort((a, b) => String(a).localeCompare(String(b)))) {
    const p = positionsMap.get(id);
    if (p) positions[id] = { x: p.x, y: p.y };
  }
  return {
    anchor: viewNodes.anchorId,
    hops: params.hops,
    maxNodes: params.maxNodes,
    satelliteCap: params.satelliteCap,
    hubSatelliteCap: params.hubSatelliteCap,
    hubGroup: params.hubGroup,
    minSeparation: params.minSeparation,
    nodes: viewNodes.nodes,
    links: viewNodes.links,
    positions,
    depths: viewNodes.depths,
    frontier: viewNodes.frontier,
    truncated: viewNodes.truncated,
    hubGroupInfo: viewNodes.hubGroupInfo || null,
    totalNodes: viewNodes.totalNodes,
    currentComponentNodeCount: viewNodes.currentComponentNodeCount || 0,
  };
}

// Full view: selection + layout. Unknown anchor -> empty view (nodes []);
// the HTTP endpoint maps that to 404.
export function buildViewFromPayload(payload, rawParams) {
  const selected = buildViewNodes(payload, rawParams);
  return layoutView(selected, rawParams);
}

// Pure alias required by the background worker contract: the same function
// the HTTP handler and the tests use.
export const computeGraphView = buildViewFromPayload;

// --- Payload loading (shared by both endpoints) ----------------------------
// Verbatim copy of the queries in netlify/functions/bands_neon.mjs
// buildPayload (the /api/bands payload). Kept as a copy, NOT a divergent
// second implementation: bands_neon.mjs does not export its builder, and this
// file must not import other function files. If bands_neon.mjs changes its
// select list, update this function to match.
export async function buildApiBandsPayload(sql) {
  const [bands, members, memberships, band_links] = await Promise.all([
    sql`
      select id, name, city, state, country, genre, years_active, label, albums, bio, csv_origin, created_at,
             added_by
      from bands
      order by name
    `,
    sql`
      select id, name, city, state, country, instrument1, instrument2, years_active, bio,
             coalesce(popularity_score, 0) as popularity_score
      from band_members
      order by name
    `,
    sql`
      select id, band_id, member_id, tenure, weight, relation
      from memberships
    `,
    sql`
      select band_id, platform, url
      from band_links
    `,
  ]);
  return { ok: true, bands, members, memberships, band_links };
}

// Load the api-bands payload for a data version: prefer the Blobs copy
// (keyed by the caller via _graph_cache.blobKeyFor), fall back to Neon.
// `store` may be null (Blobs unavailable) -> straight to Neon.
// Warm-instance payload memo (fast-layout-v1): the api-bands payload is
// ~32MB of JSON; re-reading and re-parsing it from Blobs on every view
// cache-miss cost seconds before layout even started (fresh SYL/Anthem
// computes measured 7-20s live, Aaron's budget is 5s). One entry, keyed
// by the versioned bandsKey, so a data edit naturally misses and reloads.
let payloadMemo = { key: null, payload: null };
export async function loadApiBandsPayload({ sql, store, bandsKey }) {
  if (bandsKey && payloadMemo.key === bandsKey && payloadMemo.payload) {
    return payloadMemo.payload;
  }
  let payload = null;
  if (store && bandsKey) {
    try {
      const cached = await store.get(bandsKey, { type: 'json' });
      if (cached && Array.isArray(cached.bands)) payload = cached;
    } catch {
      // Blob read error -> fall through to Neon.
    }
  }
  if (!payload) payload = await buildApiBandsPayload(sql);
  if (bandsKey) payloadMemo = { key: bandsKey, payload };
  return payload;
}

// --- Background trigger ------------------------------------------------------
// Fire-and-forget invocation of the background worker. The worker is a
// Netlify background function, so the POST itself returns quickly (202) and
// the compute happens out of band; awaiting this fetch therefore never waits
// for the layout. Best-effort: returns false (never throws) when the trigger
// fails, and the caller must still serve the client (lazy 202 / local
// fallback). `origin` comes from the incoming request URL.
export async function triggerBackgroundCompute({ origin, params, version }) {
  try {
    if (!origin) return false;
    const url = new URL('/.netlify/functions/graph-view-background', origin).toString();
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...normalizeViewParams(params), version: version ?? null }),
    });
    return res.ok || res.status === 202;
  } catch {
    return false;
  }
}
