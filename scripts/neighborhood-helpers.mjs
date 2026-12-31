// ---------------------------------------------------------------------------
// Sigma.js neighborhood explorer — pure logic layer.
//
// This module is the canonical, unit-tested source for the graph *data*
// decisions behind the Sigma migration (issue #80):
//
//   - RENDERER_FLAG / rendererFromSearch: the temporary feature flag that
//     chooses between the shipped SVG renderer and the new Sigma renderer.
//     Default stays 'svg' until interaction + performance parity is proven.
//   - NEIGHBORHOOD_BUDGET: the visible-node budget constants. 50K stored
//     records does not mean 50K rendered nodes; every view is capped.
//   - buildAdjacency / getNeighborhood: breadth-first traversal outward from
//     an anchor that stops at the node budget and reports the *frontier*
//     (adjacent-but-unrendered nodes) so the UI can offer "Expand this
//     constellation" instead of silently dropping the rest of the graph.
//   - resolveAnchor: deep/shared links win over the Aaron McRae fallback.
//   - classifyNode: the space-metaphor mapping (home star / solar system /
//     planet / moon / asteroid) used for Sigma node styling.
//   - toGraphologyGraph: adapter into a canonical Graphology graph. The
//     Graphology constructor is *injected* rather than imported so this file
//     stays dependency-free: the browser passes the CDN build, the test
//     suite passes the `graphology` devDependency.
//
// Deliberately framework-free and side-effect-free: no d3, no sigma, no DOM.
// index.html consumes it through a real `<script type="module">` (the Sigma
// path is a module, unlike the page's classic main script), so unlike
// scripts/location-helpers.mjs and scripts/graph-render-helpers.mjs there is
// NO hand-synced inline copy to keep in step. Keep it that way.
//
// Node/link shapes match buildMasterGraph() in index.html:
//   node = { id, type: 'band' | 'person', city, state, country, genre, ... }
//   link = { source: bandId, target: personId, relation, weight, yearsActive }
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Feature flag
// ---------------------------------------------------------------------------

export const RENDERER_FLAG = 'renderer';

// The renderer the page uses when no flag is present. Flipping this constant
// to 'sigma' is the ship switch for the migration; the SVG renderer stays
// reachable via ?renderer=svg until it is deleted.
// The constellation is now what a visitor gets. ?renderer=svg still reaches the
// original force-directed renderer -- kept deliberately as an escape hatch while
// the Sigma path settles in production, and because a few things only it can do
// (scene and genre filters, Recently-added) have not been rebuilt yet.
export const DEFAULT_RENDERER = 'sigma';

export const RENDERERS = ['svg', 'sigma'];

/**
 * Reads the renderer choice out of a location.search string.
 * Unknown values fall back to DEFAULT_RENDERER rather than throwing, so a
 * typo in a shared link still renders a graph.
 */
export function rendererFromSearch(search = '') {
  const raw = String(search || '');
  const query = raw.startsWith('?') ? raw.slice(1) : raw;
  const params = new URLSearchParams(query);
  const requested = (params.get(RENDERER_FLAG) || '').trim().toLowerCase();
  return RENDERERS.includes(requested) ? requested : DEFAULT_RENDERER;
}

// ---------------------------------------------------------------------------
// Visible-node budget
// ---------------------------------------------------------------------------

export const NEIGHBORHOOD_BUDGET = Object.freeze({
  // The anchor for direct/home visits when no deep link is present.
  DEFAULT_ANCHOR: 'Aaron McRae',
  // Opening view: anchor + immediate relationships, rendered first.
  OPENING_MAX_NODES: 60,
  // Landing cap (Aaron, 2026-12-21): the opening/highlight constellation
  // sticks to 1-2 degrees with a trimmed 24-node budget, so a dense hub
  // (Ellefson at 2 degrees = 60 truncated nodes) still reads on a phone.
  // Expand segments in the search card remain the deliberate way to
  // 3-4 degrees and to the fuller 2-degree budget.
  LANDING_MAX_DEGREE: 2,
  LANDING_MAX_NODES: 24,
  // Expanded neighborhood after the opening view settles.
  MAX_NODES: 100,
  // Hard ceiling on traversal depth regardless of the node budget.
  //
  // Two, not three. From a musician, two degrees is exactly one sentence: here is
  // the person, here are their bands, here are the people they played with. Three
  // begins pulling in those bandmates' OTHER bands, which is a second sentence and
  // the point where the opening view stops being about anyone in particular.
  //
  // From Aaron the difference is small in count -- 15 nodes at two degrees against
  // 18 at three -- so this is a change of meaning, not of weight. It is not a
  // performance measure and should not be sold as one. What it does buy is somewhere
  // for Expand to go: the first press now reveals the branch that used to be there
  // before anyone asked.
  //
  // One constant, so every fresh view agrees: opening, Reset, Travel, search and a
  // filter change all frame two degrees. Anything else would mean Reset could shrink
  // the view you were already looking at.
  MAX_HOPS: 2,
  // Cap on edges handed to Sigma. Dense hubs (a member in 12 bands) can
  // blow past the node cap in edges alone.
  MAX_EDGES: 400,
  // Ceilings for the deliberate "Expand this constellation" action. Expanding
  // pushes the horizon out one degree at a time and stops here, so exploring
  // never degenerates into rendering the whole corpus.
  EXPAND_MAX_HOPS: 6,
  EXPAND_MAX_NODES: 400,
  // Satellite cap: max connections shown per node in the initial view.
  // Super-connectors (Josh Freese: 30+ bands) would otherwise flood the
  // view. 5-7 keeps it readable; expand reveals more.
  SATELLITE_CAP: 7,
  // FIRST-GROUP ORDERING (first-group-ordering-v1): the anchor's own
  // neighbors show 10; deeper nodes stay at SATELLITE_CAP. The server
  // default matches (hubSatelliteCap 10 in _graph_view.mjs); the local
  // path passes this explicitly to getNeighborhood.
  HUB_SATELLITE_CAP: 10,
});

// NEXTGROUP-LABEL (Aaron, 2026-12-27, Rush field report): the hub
// member-group button read "Members 1/2" -- a cryptic fraction with the
// count sentence hidden inside the collapsed Counts panel, so Aaron
// asked where the next member group button had gone while it sat above
// the floater. The button now names the action and carries the counts
// itself: "Next members · 1–10 of 11", wrapping to "First members" on
// the last group. Stable-controls rule: the control explains itself
// without opening another panel.
export function hubGroupButtonLabel(info, capDefault = 10) {
  if (!info || !info.groupCount || info.groupCount <= 1) return '';
  const cap = info.cap || capDefault;
  const start = info.group * cap + 1;
  const end = Math.min(info.total, (info.group + 1) * cap);
  const action = info.group + 1 >= info.groupCount ? 'First members' : 'Next members';
  return `${action} · ${start}–${end} of ${info.total}`;
}

// ---------------------------------------------------------------------------
// Adjacency
// ---------------------------------------------------------------------------

export function linkEndpoints(link) {
  const source = typeof link.source === 'object' && link.source ? link.source.id : link.source;
  const target = typeof link.target === 'object' && link.target ? link.target.id : link.target;
  return [source, target];
}

/**
 * Undirected adjacency map: id -> Set(neighbor ids).
 * Band->member links are stored one way but traversed both ways: a member
 * bridges bands, which is the whole point of the tree.
 */
export function buildAdjacency(nodes = [], links = []) {
  const adjacency = new Map();
  nodes.forEach(node => adjacency.set(node.id, new Set()));
  links.forEach(link => {
    const [source, target] = linkEndpoints(link);
    if (!adjacency.has(source) || !adjacency.has(target)) return;
    adjacency.get(source).add(target);
    adjacency.get(target).add(source);
  });
  return adjacency;
}

/**
 * Partitions a graph into its connected components (undirected).
 *
 * A filtered scene can leave a handful of bands with no shared members with
 * the rest -- a BFS from any single anchor will never reach them, no matter
 * how many hops it is allowed. This exists so the UI can at least say so,
 * and point at where the rest of them are.
 *
 * Returns an array of arrays of node ids. Each component lists its ids in
 * the order the BFS first reached them; the components themselves are in no
 * particular order -- callers that care (largest first, etc.) sort the
 * result themselves.
 */
export function getConnectedComponents(nodes = [], links = [], adjacency = null) {
  const adj = adjacency || buildAdjacency(nodes, links);
  const seen = new Set();
  const components = [];
  nodes.forEach(node => {
    if (seen.has(node.id)) return;
    const component = [];
    const queue = [node.id];
    seen.add(node.id);
    while (queue.length) {
      const id = queue.shift();
      component.push(id);
      (adj.get(id) || new Set()).forEach(neighbor => {
        if (seen.has(neighbor)) return;
        seen.add(neighbor);
        queue.push(neighbor);
      });
    }
    components.push(component);
  });
  return components;
}

// ---------------------------------------------------------------------------
// Breadth-first neighborhood
// ---------------------------------------------------------------------------

/**
 * Collects a capped local neighborhood around `anchorId`.
 *
 * Traversal is breadth-first so nearer relationships always win over distant
 * ones: hop 1 is fully admitted before any hop-2 node is considered.
 *
 * FIRST-GROUP ORDERING (first-group-ordering-v1): within a parent's
 * neighbors, full members come before short-term members (isShortTermMembership
 * covers weight >= 3 AND touring/session/live/guest relations), founders
 * (weight 1) come first within full members, then popularity_score desc,
 * then degree desc, then name asc. Short-term members are still INCLUDED
 * in the neighborhood — they are ordered last, never dropped — so a touring
 * player stays in the constellation but never takes an opening slot.
 * "Famous-times" is approximated by full-member status + popularity here
 * because membership tenure data is empty in production; no era signal is
 * invented. Weight/role were previously NOT ordering inputs at all, which
 * is why founders lost opening slots to journeymen.
 *
 * FAN PROMINENCE (fan-prominence-v1, Aaron 2026-12-27 Vivian Campbell
 * field report): the founder-first rule above is for a BAND's member fan.
 * Applied to a PERSON's band fan it inverted fame: Vivian's weight-1
 * Clock/Trinity/Riverdogs filled the 7-cap and Dio + Def Leppard
 * (weight 2, his two biggest chairs) never rendered, though both sat in
 * his card. Band neighbors therefore rank by band prominence first --
 * roster degree + 3 per official link (the same prominence score that
 * decides plain-name twins), so a small-roster giant (Def Leppard:
 * 7 roster + 8 links = 31) beats an obscure founder band (Clock: 6 + 0).
 * Full-before-short-term and founder status break prominence ties only.
 * Member fans are unchanged.
 *
 * FAN RANK v2 (fan-rank-v2, Aaron 2026-12-31 Clapton field report):
 * prominence alone then buried founding/formal chairs under guest chairs
 * on huge-roster nodes -- Cream (weight 1, prominence 27) ranked 19th in
 * Eric Clapton's own fan, below weight-3 guest spots in Santana (95),
 * Guitar Heroes (71) and McCartney (46), whose roster degree is inflated
 * by the guest census itself. A formal chair therefore earns a bonus on
 * top of prominence: +25 founding (weight 1), +15 member (weight 2),
 * never for short-term chairs (weight >= 3 or a moon relation). The
 * bonus is gated on prominence >= 10 so it lifts established formal
 * bands without manufacturing prominence for thin nodes -- Vivian's
 * Clock/Trinity (prominence 6/8) stay cut exactly as v1 left them, and
 * Devin's Casualties/Punky Bruester (9/9) cannot displace Wildhearts.
 * Simulated on live data 2026-12-31: Clapton hub gains Cream (#4),
 * Bluesbreakers and Derek and the Dominos; Haynes gains Gov't Mule;
 * Devin keeps SYL/Vai/Gojira/Lamb/Wildhearts; Sklar/Kunkel unchanged
 * (uniform weight-2 chairs). Strict weight-tier ordering was rejected:
 * it buries famous guest chairs (Clapton's Beatles) under obscure
 * founding bands, the Vivian failure in reverse.
 *
 * HUB CAP: the anchor's own neighbors use `hubSatellites` (default: the
 * same as maxSatellites when not passed) and are pageable by `hubGroup`
 * (0-based; clamped to the last group, never empty). Deeper nodes always
 * use maxSatellites. Callers that want the hub cap bump (10) pass it
 * explicitly; bare-helper callers keep the old single-cap behavior.
 * Neighbors outside the selected hub slice stay out of this view entirely:
 * Expand goes deeper, Members goes wider, so a capped-out direct neighbor
 * must never be readmitted at a later hop through an alternate path.
 *
 * Returns:
 *   nodes     — the visible subgraph's nodes, each carrying `hop`,
 *               `admittingFrom` (the parent id that brought it into view)
 *               and `admittingWeight` (that membership edge's weight, so
 *               view-layer person weight is per-band, not the min across
 *               all of a person's bands)
 *   links     — links whose BOTH endpoints are visible (capped at MAX_EDGES)
 *   depths    — Map(id -> hop distance from the anchor)
 *   frontier  — adjacent-but-unrendered node ids, i.e. "there is more graph
 *               out there"; the UI turns these into expand affordances
 *   truncated — true when the budget (nodes or edges) stopped the traversal
 *   hubGroupInfo — { total, group, groupCount, cap } for the anchor's
 *               full ordered neighbor list, so the UI can cycle hub groups
 *               in place on the same anchor view
 */
export function getNeighborhood({
  nodes = [],
  links = [],
  anchorId,
  maxHops = NEIGHBORHOOD_BUDGET.MAX_HOPS,
  maxNodes = NEIGHBORHOOD_BUDGET.MAX_NODES,
  maxEdges = NEIGHBORHOOD_BUDGET.MAX_EDGES,
  adjacency = null,
  maxSatellites = Infinity,
  hubSatellites = null,
  hubGroup = 0,
} = {}) {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const empty = {
    nodes: [], links: [], depths: new Map(), frontier: [], truncated: false,
    hubGroupInfo: { total: 0, group: 0, groupCount: 1, cap: hubSatellites ?? maxSatellites },
  };
  if (!anchorId || !byId.has(anchorId)) return empty;

  const adj = adjacency || buildAdjacency(nodes, links);
  const degree = id => (adj.get(id) ? adj.get(id).size : 0);

  // Membership link between two node ids, either direction (links are
  // stored band -> person, adjacency is undirected).
  const linkByPair = new Map();
  links.forEach(link => {
    const [s, t] = linkEndpoints(link);
    if (s == null || t == null) return;
    linkByPair.set(`${s}|${t}`, link);
    linkByPair.set(`${t}|${s}`, link);
  });
  const linkBetween = (a, b) => linkByPair.get(`${a}|${b}`) || null;

  // Band prominence: roster size + 3 per official link (linkCount is
  // attached by both master builders; absent it, degree alone ranks).
  const bandProminence = id => degree(id) + 3 * (Number(byId.get(id)?.linkCount) || 0);

  // Fan rank v2: prominence plus the formal-chair bonus (see header).
  // The bonus reads the membership edge between this parent and band, so
  // the same band can rank as a founding chair in one person's fan and a
  // guest chair in another's.
  const bandFanScore = (parent, id) => {
    const prominence = bandProminence(id);
    if (prominence < 10) return prominence;
    const link = linkBetween(parent, id);
    if (!link || isShortTermMembership(link)) return prominence;
    const weight = Number(link.weight);
    if (weight === 1) return prominence + 25;
    if (weight === 2) return prominence + 15;
    return prominence;
  };

  // First-group ordering for one parent's neighbors (see header comment).
  const compareNeighbors = parent => (a, b) => {
    const linkA = linkBetween(parent, a);
    const linkB = linkBetween(parent, b);
    const shortA = linkA && isShortTermMembership(linkA) ? 1 : 0;
    const shortB = linkB && isShortTermMembership(linkB) ? 1 : 0;
    const founderA = linkA && Number(linkA.weight) === 1 ? 0 : 1;
    const founderB = linkB && Number(linkB.weight) === 1 ? 0 : 1;
    // A person's band fan ranks by fan score (fan-rank-v2: prominence
    // plus formal-chair bonus); a band's member fan keeps founders-first.
    if (byId.get(a)?.type === 'band' && byId.get(b)?.type === 'band') {
      return bandFanScore(parent, b) - bandFanScore(parent, a)
        || shortA - shortB
        || founderA - founderB
        || degree(b) - degree(a)
        || String(a).localeCompare(String(b));
    }
    if (shortA !== shortB) return shortA - shortB;
    if (founderA !== founderB) return founderA - founderB;
    const popA = byId.get(a)?.popularity_score || 0;
    const popB = byId.get(b)?.popularity_score || 0;
    return popB - popA || degree(b) - degree(a) || String(a).localeCompare(String(b));
  };

  const hubCap = hubSatellites ?? maxSatellites;
  // The anchor's FULL ordered neighbor list, before any group slicing, so
  // the UI knows how many hub groups exist. Computed once, not per hop.
  const hubOrdered = Array.from(adj.get(anchorId) || new Set()).sort(compareNeighbors(anchorId));
  const hubGroupCount = Math.max(1, Math.ceil(hubOrdered.length / hubCap));
  const hubGroupClamped = Math.min(Math.max(0, hubGroup | 0), hubGroupCount - 1);
  const hubGroupInfo = { total: hubOrdered.length, group: hubGroupClamped, groupCount: hubGroupCount, cap: hubCap };
  const selectedHubNeighbors = new Set(
    hubOrdered.slice(hubGroupClamped * hubCap, (hubGroupClamped + 1) * hubCap),
  );
  const hiddenHubNeighbors = new Set(
    hubOrdered.filter(neighbor => !selectedHubNeighbors.has(neighbor)),
  );

  const depths = new Map([[anchorId, 0]]);
  const visible = new Set([anchorId]);
  let frontierCandidates = new Set();
  let truncated = false;
  // id -> { from, weight } for the edge that admitted the node into view.
  const admitting = new Map();

  let currentLayer = [anchorId];
  const cappedNodes = new Set();
  for (let hop = 1; hop <= maxHops && currentLayer.length; hop += 1) {
    // Candidates for this hop, de-duplicated, ordered by the first-group
    // ordering (a stable, reproducible order — same anchor, same view).
    const candidates = [];
    const seenThisLayer = new Set();
    currentLayer.forEach(id => {
      // Satellite cap: limit how many neighbors each node contributes.
      // Without this, a super-connector (30+ bands) floods the view.
      // The anchor's slice is a hub-group window, not the first slice, so
      // groups cycle in place; deeper nodes always take the first slice.
      const ordered = Array.from(adj.get(id) || new Set())
        .filter(neighbor => !visible.has(neighbor) && !seenThisLayer.has(neighbor)
          && (id === anchorId || !hiddenHubNeighbors.has(neighbor)))
        .sort(compareNeighbors(id));
      const neighbors = id === anchorId
        ? ordered.slice(hubGroupClamped * hubCap, (hubGroupClamped + 1) * hubCap)
        : ordered.slice(0, maxSatellites);
      neighbors.forEach(neighbor => {
        seenThisLayer.add(neighbor);
        candidates.push({ id: neighbor, from: id });
      });
    });
    // Candidates are already per-node capped and sorted; sort globally so a
    // tight node budget keeps the prominent bands (fan-rank-v2 score, read
    // through the admitting parent's membership edge) and, for people, the
    // most-connected, exactly as degree did before.
    const candidateRank = ({ id, from }) => byId.get(id)?.type === 'band' ? bandFanScore(from, id) : degree(id);
    candidates.sort((a, b) => candidateRank(b) - candidateRank(a) || String(a.id).localeCompare(String(b.id)));

    const admitted = [];
    candidates.forEach(({ id, from }) => {
      if (visible.size >= maxNodes) {
        truncated = true;
        frontierCandidates.add(id);
        return;
      }
      visible.add(id);
      depths.set(id, hop);
      const link = linkBetween(from, id);
      admitting.set(id, { from, weight: link ? Number(link.weight) : null });
      admitted.push(id);
      // Track which nodes had their satellites capped. The anchor counts
      // as capped when more hub groups exist than the one shown, not just
      // when its neighbor count exceeds the cap.
      const totalNeighbors = (adj.get(from) || new Set()).size;
      const capFor = from === anchorId ? hubCap : maxSatellites;
      if (totalNeighbors > capFor) cappedNodes.add(from);
    });

    currentLayer = admitted;
    if (visible.size >= maxNodes) break;
  }

  // Anything adjacent to a visible node but not itself visible is frontier —
  // including the nodes one hop past maxHops, which are not "truncated by
  // budget" but are still more graph to explore.
  visible.forEach(id => {
    (adj.get(id) || new Set()).forEach(neighbor => {
      if (!visible.has(neighbor)) frontierCandidates.add(neighbor);
    });
  });

  const visibleLinks = links.filter(link => {
    const [source, target] = linkEndpoints(link);
    return visible.has(source) && visible.has(target);
  });
  // SPANNING-FIRST EDGE CAP (fan-layout-v1 rider, found in the 4° sandbox
  // test): slicing links in storage order can drop the very edge that
  // admitted a node, leaving it disconnected in the view (96 Journey
  // nodes piled at origin). When the cap bites, the admitting (spanning
  // tree) edges are kept first; the rest fill the remaining budget in
  // their original order. Under the cap nothing changes.
  let cappedLinks = visibleLinks;
  if (visibleLinks.length > maxEdges) {
    const spanning = new Set();
    admitting.forEach(({ from }, id) => {
      const link = linkBetween(from, id);
      if (link) spanning.add(link);
    });
    cappedLinks = [
      ...visibleLinks.filter(link => spanning.has(link)),
      ...visibleLinks.filter(link => !spanning.has(link)),
    ].slice(0, maxEdges);
  }
  if (cappedLinks.length < visibleLinks.length) truncated = true;
  // A view that filled its node budget while neighbors remain unrendered is
  // truncated even if the traversal stopped cleanly at a layer boundary --
  // the UI must still say "there is more graph beyond this view".
  if (visible.size >= maxNodes && frontierCandidates.size > 0) truncated = true;

  const resultNodes = Array.from(visible).map(id => ({
    ...byId.get(id),
    hop: depths.get(id),
    hasMoreSatellites: cappedNodes.has(id),
    admittingFrom: admitting.get(id)?.from ?? null,
    admittingWeight: admitting.get(id)?.weight ?? null,
  }));

  return {
    nodes: resultNodes,
    links: cappedLinks,
    depths,
    frontier: Array.from(frontierCandidates).filter(id => byId.has(id)),
    truncated,
    hubGroupInfo,
  };
}

// ---------------------------------------------------------------------------
// Anchor resolution
// ---------------------------------------------------------------------------

export const ANCHOR_PARAMS = ['node', 'band', 'member', 'person', 'anchor'];

/**
 * Decides which node the opening view is centered on.
 *
 * Precedence, highest first:
 *   1. A deep/shared link parameter (?band=, ?member=, ?node=, ...). Shared
 *      context is authoritative — someone who clicked a link about Mudhoney
 *      must land on Mudhoney, never on Aaron.
 *   2. An explicit runtime anchor (e.g. the node a search just selected).
 *   3. The rotating opening anchor (the Blabbermouth news cycle or today's
 *      daily-game band), passed in as `openingAnchor` by the boot path that
 *      resolved it. Beats the fallback, loses to a link or a runtime request.
 *   4. The Aaron McRae fallback for direct/home visits.
 *   5. The highest-degree node in the data, so a graph without Aaron in it
 *      (a filtered scene, a fresh database, a test fixture) still opens on
 *      something meaningful instead of nothing.
 *
 * Matching is case/whitespace-insensitive on node id (ids are names here).
 */
export function resolveAnchor({
  search = '',
  nodes = [],
  links = [],
  requested = null,
  openingAnchor = null,
  fallback = NEIGHBORHOOD_BUDGET.DEFAULT_ANCHOR,
  adjacency = null,
} = {}) {
  const byKey = new Map(nodes.map(node => [normalizeAnchorKey(node.id), node.id]));
  // Prominence naming (2026-12-19) can move the plain name to a different
  // twin than the one an old shared link meant, but a city-suffixed link
  // ("Skid Row — Tom's River, NJ") names its band exactly and must keep
  // landing there even when that band now reads plain. Register the
  // suffixed form as an alias for every band node that carries a city;
  // a real node id always wins over an alias.
  for (const node of nodes) {
    // A uuid anchor (search results carry Neon uuids) lands on its node.
    if (node && node.uuid) {
      const uuidKey = normalizeAnchorKey(node.uuid);
      if (uuidKey && !byKey.has(uuidKey)) byKey.set(uuidKey, node.id);
    }
    // Same-name people (same-name-people-v1): the winner reads plain, so
    // an explicit city-suffixed link to her ("Amy Lee — Little Rock, AR")
    // aliases to the plain id, exactly as for bands; a loser's suffixed
    // form is already its real id and wins above.
    if (!node || !node.name || !node.city) continue;
    const suffix = node.country && node.country !== 'USA'
      ? `${node.city}, ${node.country}`
      : node.state ? `${node.city}, ${node.state}` : node.city;
    const alias = normalizeAnchorKey(`${node.name} — ${suffix}`);
    if (!byKey.has(alias)) byKey.set(alias, node.id);
  }
  const match = value => {
    const key = normalizeAnchorKey(value);
    return key && byKey.has(key) ? byKey.get(key) : null;
  };
  // Solo-name person anchor (solo-name-person-anchor-v1, Aaron 2026-12-27):
  // a person who shares a band's name carries id "Name (musician)" while
  // the band keeps the plain name, so a plain-name match always lands on
  // the band. A typed parameter must resolve by TYPE: ?person= / ?member=
  // force the person node, ?band= forces the band node. ?anchor= / ?node=
  // keep the historical plain-name (band-first) resolution so existing
  // band share links never regress; musician DM links use ?person=.
  const matchTyped = (param, value) => {
    const key = normalizeAnchorKey(value);
    if (!key) return null;
    const want = (param === 'person' || param === 'member') ? 'person'
      : param === 'band' ? 'band' : null;
    if (!want) return match(value);
    for (const node of nodes) {
      if (!node || node.type !== want) continue;
      if (normalizeAnchorKey(node.id) === key
        || normalizeAnchorKey(node.name) === key
        || normalizeAnchorKey(`${node.name || ''} (musician)`) === key) return node.id;
    }
    // No node of the asked type: fall back to the plain match rather than
    // 404 a link whose type guess was wrong.
    return match(value);
  };

  const raw = String(search || '');
  const params = new URLSearchParams(raw.startsWith('?') ? raw.slice(1) : raw);
  // Remembered so a caller can tell the difference between "no link asked for
  // anything" and "a link asked for a band we do not have". Both used to land
  // silently on the fallback, which meant a shared link to a renamed or deleted
  // band opened on a stranger's node with no explanation -- the recipient cannot
  // tell that they were sent somewhere specific at all.
  let requestedByLink = null;
  for (const param of ANCHOR_PARAMS) {
    const asked = params.get(param);
    if (asked && String(asked).trim() && !requestedByLink) requestedByLink = String(asked).trim();
    const hit = matchTyped(param, asked);
    if (hit) return { anchorId: hit, source: 'deep-link', param, requestedByLink: null };
  }

  const runtime = match(requested);
  if (runtime) return { anchorId: runtime, source: 'requested', param: null, requestedByLink };

  // Rotating opening constellation (news-cycle v1): today's pick, resolved
  // by the boot path from /api/game-daily. Sits between the runtime request
  // and the Aaron fallback — a visitor who opened the front door with no
  // link lands on today's band, while a shared link still wins outright.
  // An opening name that is not in this graph (renamed band, stale list)
  // falls through to the fallback instead of landing on nothing.
  const opening = match(openingAnchor);
  if (opening) return { anchorId: opening, source: 'opening', param: null, requestedByLink };

  const fallbackHit = match(fallback);
  if (fallbackHit) return { anchorId: fallbackHit, source: 'fallback', param: null, requestedByLink };

  const adj = adjacency || buildAdjacency(nodes, links);
  let best = null;
  let bestDegree = -1;
  nodes.forEach(node => {
    const size = adj.get(node.id) ? adj.get(node.id).size : 0;
    if (size > bestDegree || (size === bestDegree && best && String(node.id).localeCompare(best) < 0)) {
      best = node.id;
      bestDegree = size;
    }
  });
  return best
    ? { anchorId: best, source: 'highest-degree', param: null, requestedByLink }
    : { anchorId: null, source: 'none', param: null, requestedByLink };
}

export function normalizeAnchorKey(value) {
  return String(value == null ? '' : value).trim().toLowerCase().replace(/\s+/g, ' ');
}

// ---------------------------------------------------------------------------
// Rotating opening constellation — news-cycle pick
// ---------------------------------------------------------------------------
//
// The opening anchor rotates through the day's Blabbermouth highlight list
// (see netlify/functions/_highlight.mjs): one band per /graph load, so a
// repeat visitor sees every story band across the day. The rotation is
// PER-VISITOR, kept in localStorage — no per-load server write (a Blobs
// counter per visit would race and write on every load).
//
// The cycle key carries the Pacific date from /api/game-daily, so the
// last-shown memory resets when the day rolls. The pick is RANDOM, avoiding
// the last shown index (Aaron, 2026-12-21: the old deterministic cycle
// started every fresh browser at index 0, so Nickelback greeted him six
// times in one day -- and every first-time visitor too). The stored value
// is only ever a small integer; anything else (missing key, garbage, a list
// that shrank below the stored index) reads as "no last shown".

export const HIGHLIGHT_CYCLE_KEY_PREFIX = 'sixdegrees-highlight-cycle:';

export function highlightCycleKey(date) {
  return `${HIGHLIGHT_CYCLE_KEY_PREFIX}${date || ''}`;
}

// Pure index math for the cycle: first load of the day starts at 0, each
// later load advances one step, wrapping to the start. Returns -1 when
// there is nothing to cycle through.
export function nextHighlightIndex({ length, lastIndex }) {
  const n = Number(length) || 0;
  if (n <= 0) return -1;
  const last = Number.isInteger(lastIndex) ? lastIndex : null;
  if (last === null || last < 0 || last >= n) return 0;
  return (last + 1) % n;
}

function readStoredCycleIndex(storage, key) {
  if (!storage || typeof storage.getItem !== 'function') return null;
  let raw = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (raw === null || raw === undefined) return null;
  const parsed = Number.parseInt(String(raw), 10);
  return Number.isInteger(parsed) ? parsed : null;
}

function writeStoredCycleIndex(storage, key, index) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(key, String(index));
  } catch {
    // Private mode / full storage: the cycle just restarts at 0 next load.
  }
}

// Random pick from today's highlight list, never repeating the last shown
// index when the list has more than one item. `storage` defaults to the
// browser's localStorage when available; tests pass a fake storage and a
// fake `random`. Missing/unusable storage still picks randomly -- it just
// cannot remember the last shown across loads.
export function pickHighlightItem(list, date, storage, random = Math.random) {
  const items = Array.isArray(list) ? list : [];
  if (!items.length) return null;
  const store = storage !== undefined
    ? storage
    : (typeof globalThis !== 'undefined' && globalThis.localStorage) || null;
  const key = highlightCycleKey(date);
  const lastIndex = readStoredCycleIndex(store, key);
  const rand = typeof random === 'function' ? random : Math.random;
  let index;
  if (items.length === 1) {
    index = 0;
  } else if (Number.isInteger(lastIndex) && lastIndex >= 0 && lastIndex < items.length) {
    // Uniform over every index except the last shown.
    const roll = Math.floor(rand() * (items.length - 1));
    index = roll >= lastIndex ? roll + 1 : roll;
  } else {
    index = Math.floor(rand() * items.length);
  }
  index = Math.min(Math.max(index, 0), items.length - 1);
  writeStoredCycleIndex(store, key, index);
  return { item: items[index], index };
}

// True when the URL carries a deep/shared link anchor (?node=, ?band=,
// ?member=, ?person=, ?anchor=). The boot paths use it to decide whether
// the rotating opening pick applies at all: a deep link always wins and
// must not burn a cycle step or show the article strip for a band the
// visitor is not looking at.
export function hasDeepLinkAnchor(search) {
  if (typeof search !== 'string' || !search) return false;
  const params = new URLSearchParams(search);
  return ANCHOR_PARAMS.some((param) => {
    const value = params.get(param);
    return Boolean(value && value.trim());
  });
}

// Resolve the opening pick from one /api/game-daily response. Priority:
// the highlight cycle (when a non-empty list exists) > today's daily-game
// band_a > null (the caller falls back to Aaron McRae). The returned story
// is the highlight item driving the anchor, or null for daily/Aaron picks
// (the article strip only shows for highlight-driven landings).
export function resolveOpeningPick({ highlight, bandAName, date, storage, random } = {}) {
  const picked = pickHighlightItem(highlight, date, storage, random);
  if (picked) {
    return { anchor: picked.item.name, story: picked.item, source: 'highlight' };
  }
  const band = typeof bandAName === 'string' ? bandAName.trim() : '';
  if (band) return { anchor: band, story: null, source: 'daily' };
  return null;
}

// ---------------------------------------------------------------------------
// Space metaphor → node styling
// ---------------------------------------------------------------------------

// Membership relations that mean "not a permanent member". A moon orbits a
// planet without being one: touring, session, live, guest, fill-in players.
//
// Kept as a fallback only. Nothing in the live data has ever populated it: every
// membership row, in the original CSV export and in Postgres alike, carries
// relation = 'member_of'. The role has always lived in the weight column
// instead, which is what the add-band form writes and what the pre-Sigma SVG
// renderer drew from.
export const MOON_RELATIONS = Object.freeze([
  'touring', 'tour', 'session', 'live', 'guest', 'fill-in', 'fill in', 'substitute', 'temporary',
]);

// Membership weight, as written by the add-band form's "Member weight" select:
//
//   1 — Founder / core member
//   2 — Member
//   3 — Touring member
//
// This is the field that actually distinguishes a founder from a hired hand, and
// it is populated: 492 memberships at weight 1 and 60 at weight 3 in production.
export const MEMBERSHIP_WEIGHT = Object.freeze({
  FOUNDER: 1,
  MEMBER: 2,
  TOURING: 3,
});

/**
 * Is this membership a short-term one — a moon rather than a planet?
 *
 * Either signal is enough, and the OR is deliberate.
 *
 * classifyNode used to test `relation` alone. Since every row in the graph says
 * 'member_of', `every(...)` was never true, no node was ever classified a moon,
 * and the touring tier silently disappeared when the renderer moved from SVG to
 * Sigma — the pre-Sigma renderer had read `weight`, where the role actually
 * lives. So weight has to be consulted.
 *
 * But weight cannot be consulted *instead*. normalizeNeonToRows defaults a null
 * weight to '1', so "no weight recorded" and "founder" arrive here as the same
 * value. A weight-first rule would therefore read an imported row that says
 * relation='touring' with no weight as a founding member — losing the only
 * signal that row actually carried. Checking both means neither source of truth
 * can be silently overridden by the other's default.
 */
export function isShortTermMembership(link) {
  if (!link) return false;
  const weight = Number(link.weight);
  if (Number.isFinite(weight) && weight >= MEMBERSHIP_WEIGHT.TOURING) return true;
  return MOON_RELATIONS.includes(String(link.relation || '').trim().toLowerCase());
}

// ---------------------------------------------------------------------------
// Membership role
//
// The role is a fact about a MEMBERSHIP, not about a person. Ben Weinman founded
// The Dillinger Escape Plan and joined Suicidal Tendencies as a player; one node
// cannot be both at once, and classifyNode's single `kind` forced exactly that
// collapse -- worse, `bandCount > 1` returned CONSTELLATION before role was ever
// consulted, so being in two bands erased the role entirely. 123 people in the
// live graph hold genuinely different roles in different bands: Stone Gossard
// founded Brad, Mother Love Bone, Pearl Jam and Temple of the Dog but played in
// Citizen Dick and Gossman Project, and all of it rendered as one identical dot.
//
// So role rides on the edge, and on the node only relative to the anchor.
// ---------------------------------------------------------------------------

export const MEMBERSHIP_ROLES = Object.freeze({
  FOUNDER: 'founder',
  MEMBER: 'member',
  TOURING: 'touring',
});

// Founder beats member beats touring. Used when a node has no single membership
// to speak for it -- a person shown while the anchor is another person -- where
// the honest summary is their strongest role rather than an arbitrary first row.
const ROLE_RANK = Object.freeze({ founder: 3, member: 2, touring: 1 });

/**
 * The role of ONE membership.
 *
 * Touring is checked first because isShortTermMembership consults both weight
 * and relation, and a row carrying relation='touring' with no weight would
 * otherwise read as a founder -- normalizeNeonToRows defaults a null weight to
 * '1', so "no weight recorded" and "founder" arrive indistinguishable (#115).
 * Founder is therefore a strict weight === 1, never <=, so an absent or
 * malformed weight lands on member rather than inventing a founder.
 */
export function roleFromMembership(link) {
  if (!link) return MEMBERSHIP_ROLES.MEMBER;
  if (isShortTermMembership(link)) return MEMBERSHIP_ROLES.TOURING;
  return Number(link.weight) === MEMBERSHIP_WEIGHT.FOUNDER
    ? MEMBERSHIP_ROLES.FOUNDER
    : MEMBERSHIP_ROLES.MEMBER;
}

export function strongestRole(links = []) {
  let best = null;
  for (const link of links) {
    const role = roleFromMembership(link);
    if (!best || ROLE_RANK[role] > ROLE_RANK[best]) best = role;
  }
  return best;
}

// A person's memberships (the links that point at them), indexed once per links
// array. roleForNode and classifyNode run for every node, and each used to
// filter the whole links list: nodes x links. At ~3,000 bands that was minutes
// of CPU on a phone before the homepage map appeared (Cole, 2026-10-08). The
// index is keyed on the array itself and rebuilt when its length changes
// (index.html pushes new memberships onto master.links after an edit).
const membershipIndexes = new WeakMap();
const NO_MEMBERSHIPS = Object.freeze([]);
function membershipsOf(id, links) {
  let cached = membershipIndexes.get(links);
  if (!cached || cached.length !== links.length) {
    const index = new Map();
    links.forEach(link => {
      const target = linkEndpoints(link)[1];
      if (!index.has(target)) index.set(target, []);
      index.get(target).push(link);
    });
    cached = { length: links.length, index };
    membershipIndexes.set(links, cached);
  }
  return cached.index.get(id) || NO_MEMBERSHIPS;
}

/**
 * The role to draw a person's node with, relative to the current anchor.
 *
 * When the anchor is a band this person belongs to, the answer is their role in
 * THAT band. Centre on Dillinger and Ben Weinman is a founder; centre on
 * Suicidal Tendencies and the same node is a member. That is the whole point:
 * the view already has an anchor, so the node does not have to average away a
 * career to fit one colour.
 *
 * Otherwise -- anchored on a person, or on a band this person is not in -- there
 * is no single membership to speak for the node, and it falls back to their
 * strongest role.
 *
 * Bands return null: role is a property of people, and a band keeps its own
 * colour.
 */
export function roleForNode(node, { anchorId = null, links = [] } = {}) {
  if (!node || node.type === 'band') return null;
  const memberships = membershipsOf(node.id, links);
  if (!memberships.length) return null;
  if (anchorId && anchorId !== node.id) {
    const toAnchor = memberships.filter(link => linkEndpoints(link)[0] === anchorId);
    if (toAnchor.length) return strongestRole(toAnchor);
  }
  return strongestRole(memberships);
}

// Node shape, the second visual channel beside role colour.
//
// The three treatments from the original design legend: a founding member is a
// solid disc, a long-time member a ringed circle with a dot in the centre, a
// touring player a hollow outline. SOLID is deliberately Sigma's own built-in
// 'circle' program, so bands, the home star's under-node, and anyone with no role
// in view all keep the default draw path and need no program registered.
//
// The mapping lives here rather than in the renderer because it is pure and the
// renderer cannot be imported outside a browser -- it needs a WebGL context.
export const NODE_TYPES = Object.freeze({
  SOLID: 'circle',
  RINGED: 'ringed',
  HOLLOW: 'hollow',
});

// Role -> treatment. A node with no role (a band, or a person with no membership
// in view) keeps the plain disc.
export function nodeTypeForRole(role) {
  if (role === MEMBERSHIP_ROLES.MEMBER) return NODE_TYPES.RINGED;
  if (role === MEMBERSHIP_ROLES.TOURING) return NODE_TYPES.HOLLOW;
  return NODE_TYPES.SOLID;
}

export const NODE_KINDS = Object.freeze({
  HOME_STAR: 'home-star',
  SOLAR_SYSTEM: 'solar-system',
  CONSTELLATION: 'constellation',
  PLANET: 'planet',
  MOON: 'moon',
  ASTEROID: 'asteroid',
});

// The anchor gets its own visual identity: a silver ringed star, not just a
// bigger dot. It is the one node every home visitor sees first, so it doubles
// as the legend for "this is where you are".
export const HOME_STAR_STYLE = Object.freeze({
  kind: NODE_KINDS.HOME_STAR,
  // Sigma custom node program name; renderer registers a ringed-star program.
  nodeType: 'ringed-star',
  color: '#dfe6ef',        // silver core
  ringColor: '#9fb0c4',    // outer ring
  haloColor: 'rgba(223,230,239,0.28)',
  sizeMultiplier: 2.2,
  ringTiltDeg: -18,
  label: 'You are here',
});

/**
 * Maps a node onto the space hierarchy for rendering.
 *
 *   home star     — the current anchor (silver ringed star)
 *   solar system  — a band
 *   constellation — a person in 2+ bands (the bridges that make paths work)
 *   planet        — a core member of a single band
 *   moon          — touring / session / short-term member only
 *   asteroid      — incomplete, unverified, disputed or orphaned record
 *
 * Asteroid wins over planet/moon/solar-system because "needs data" is the
 * state we most want visible; it is the invitation to contribute.
 */
export function classifyNode(node, { anchorId = null, adjacency = null, links = [] } = {}) {
  if (!node) return NODE_KINDS.ASTEROID;
  if (anchorId && node.id === anchorId) return NODE_KINDS.HOME_STAR;

  const degree = adjacency && adjacency.get(node.id) ? adjacency.get(node.id).size : null;

  if (node.type === 'band') {
    if (degree === 0) return NODE_KINDS.ASTEROID;
    return NODE_KINDS.SOLAR_SYSTEM;
  }

  const memberships = membershipsOf(node.id, links);
  if (!memberships.length) return NODE_KINDS.ASTEROID;

  const bandCount = new Set(memberships.map(link => linkEndpoints(link)[0])).size;
  if (bandCount > 1) return NODE_KINDS.CONSTELLATION;

  const everyMembershipIsTemporary = memberships.every(isShortTermMembership);
  if (everyMembershipIsTemporary) return NODE_KINDS.MOON;

  return NODE_KINDS.PLANET;
}

// ---------------------------------------------------------------------------
// Band and person identity
// ---------------------------------------------------------------------------

/**
 * The suffix that keeps a musician's node id distinct from a band of the same
 * name.
 *
 * Node identity here is the display name, and five acts in the data are both:
 * Jeremy Enigk, Ayron Jones, LL Cool J, Randy Hansen and Sir Mix-a-Lot each
 * have a band row and a person row joined by a real membership. A solo project
 * named after its artist IS a band -- whatever is in the band name field is a
 * band name -- so the band keeps the plain name and the person is suffixed.
 *
 * index.html carries a hand-synced inline copy of this constant and of
 * displayNameForId, because its main script is a classic script and cannot
 * import. tests/band-person-identity.test.mjs runs both against the same
 * inputs, so any drift surfaces there.
 */
export const PERSON_ID_SUFFIX = ' (musician)';

/**
 * The name a human should see for a node id.
 *
 * Ids reach the UI in places that never look up a node: the search datalist
 * offers frontier ids, and share posters read labels back off the graph.
 * Stripping is a pure string operation, so those paths do not need the node.
 */
export function displayNameForId(id) {
  const raw = String(id || '');
  return raw.endsWith(PERSON_ID_SUFFIX)
    ? raw.slice(0, -PERSON_ID_SUFFIX.length)
    : raw;
}

/** A node's display name, preferring the name it carries. */
export function nodeLabel(node) {
  if (!node) return '';
  if (typeof node === 'string') return displayNameForId(node);
  return node.name || displayNameForId(node.id);
}

/**
 * Same-name people (same-name-people-v1, Aaron 2026-12-20): node ids are
 * display names, so two DIFFERENT musicians who share a name (Amy Lee of
 * Evanescence, Little Rock, vocals/piano, vs Amy Lee the North Adams, MA
 * saxophonist) used to mint the identical id and fuse into one node
 * bridging both bands. Bands already solved this with city-cluster
 * disambiguation; people never got it -- personNodeId only suffixes a
 * person who collides with a BAND.
 *
 * The rule mirrors the band rule (Aaron, 2026-12-19: the world-famous
 * twin reads plain, the others carry a differentiator):
 *   - Group person records by normalized name. A lone record keeps the
 *     plain name, byte-identical to before (or "Name (musician)" when a
 *     band shares the name, exactly as before).
 *   - In a group, the most prominent record keeps the plain name.
 *     Prominence is lexicographic: popularity_score desc (the fame
 *     signal -- Amy Lee the singer scores 12.1, the saxophonist ~0),
 *     then distinct-band membership count desc, then a deterministic
 *     tiebreak (location, instrument, first band, uuid, all ascending,
 *     present-before-absent) so shuffled input mints identical ids.
 *   - Every other record gets "Name — <differentiator>": location label
 *     ("North Adams, MA") first; when the city is missing or that id is
 *     already taken, instrument, then first band name, then pairwise
 *     combinations, then a stable numeric ("Name — 2", "Name — 3", ...
 *     in prominence order). Ids are unique across the whole graph:
 *     plain/winner ids and caller-reserved ids (band node ids) are
 *     claimed before any differentiator is minted.
 *   - When a band also shares the name, the winner keeps the existing
 *     "Name (musician)" id and the losers take the differentiator form,
 *     so the band keeps the plain name and every id stays distinct.
 *
 * `members` are raw member records ({ id, name, city, state, country,
 * instrument1, popularity_score }); `membershipCounts` / `firstBandNames`
 * are Maps keyed by member id; `bandNameKeys` is a Set of normalizeKey'd
 * band names; `reservedIds` is a Set of ids already owned (band nodes).
 * Returns a Map member id -> node id. Pure and order-independent.
 *
 * graph/index.html carries a hand-synced inline copy (classic script,
 * cannot import); tests/same-name-people.test.mjs runs both copies and
 * the governor against the same fixtures, so drift surfaces there.
 */
export function assignPersonNodeIds(members, options) {
  members = members || [];
  options = options || {};
  const membershipCounts = options.membershipCounts || new Map();
  const firstBandNames = options.firstBandNames || new Map();
  const bandNameKeys = options.bandNameKeys || new Set();
  const reservedIds = options.reservedIds || new Set();
  const identityKey = (value) => String(value || '')
    .toLowerCase()
    .replace(/['\u2019]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
  const plainKey = (value) => String(value || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const clean = (value) => String(value || '').trim();
  const locationOf = (member) => {
    const city = clean(member && member.city);
    if (!city) return '';
    const state = clean(member && member.state);
    const country = clean(member && member.country);
    if (country === 'USA') return state ? `${city}, ${state}` : city;
    return country ? `${city}, ${country}` : city;
  };
  const groups = new Map();
  for (const member of members || []) {
    const name = clean(member && member.name);
    if (!name) continue;
    const key = identityKey(name);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(member);
  }
  const prominence = (a, b) => {
    const pop = (Number(b.popularity_score) || 0) - (Number(a.popularity_score) || 0);
    if (pop) return pop;
    const bands = (membershipCounts.get(b.id) || 0) - (membershipCounts.get(a.id) || 0);
    if (bands) return bands;
    for (const field of [
      (m) => locationOf(m),
      (m) => clean(m.instrument1),
      (m) => clean(firstBandNames.get(m.id)),
      (m) => clean(m.id),
    ]) {
      const av = field(a);
      const bv = field(b);
      if (!!av !== !!bv) return av ? -1 : 1;
      const cmp = av.localeCompare(bv);
      if (cmp) return cmp;
    }
    return 0;
  };
  const sortedGroups = [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([, group]) => group.slice().sort(prominence));
  const taken = new Set(reservedIds);
  const assigned = new Map();
  // Pass 1: every group's winner (or lone record) claims its plain id
  // before any differentiator is minted, so a loser can never steal
  // another group's plain name.
  for (const group of sortedGroups) {
    const winner = group[0];
    const name = clean(winner.name);
    const id = bandNameKeys.has(plainKey(name)) ? name + PERSON_ID_SUFFIX : name;
    assigned.set(winner.id, id);
    taken.add(id);
  }
  // Pass 2: differentiators for the rest, most prominent first.
  for (const group of sortedGroups) {
    for (const member of group.slice(1)) {
      const name = clean(member.name);
      const location = locationOf(member);
      const instrument = clean(member.instrument1);
      const firstBand = clean(firstBandNames.get(member.id));
      const candidates = [
        location,
        instrument,
        firstBand,
        location && instrument ? `${location} · ${instrument}` : '',
        instrument && firstBand ? `${instrument} · ${firstBand}` : '',
        location && firstBand ? `${location} · ${firstBand}` : '',
      ].filter(Boolean);
      let id = null;
      for (const candidate of candidates) {
        const candidateId = `${name} — ${candidate}`;
        if (!taken.has(candidateId)) { id = candidateId; break; }
      }
      for (let n = 2; !id; n++) {
        const candidateId = `${name} — ${n}`;
        if (!taken.has(candidateId)) id = candidateId;
      }
      assigned.set(member.id, id);
      taken.add(id);
    }
  }
  return assigned;
}

// ---------------------------------------------------------------------------
// Graphology adapter
// ---------------------------------------------------------------------------

/**
 * Is this link safe to write into `graph` as an edge?
 *
 * Exists because it was NOT shared, and the drift cost the site five broken
 * constellations. The canonical adapter below has always skipped self-loops;
 * the explorer's own view-graph writer checked hasNode and hasEdge and not
 * source === target. Graphology is constructed with allowSelfLoops: false, so
 * the first self-referential membership it met THREW, out of a forEach, out of
 * renderView, and out of the controller's init -- leaving nodes on screen with
 * only the handful of edges written before the throw, and no controller. That
 * is the "broken strings" bug: not an edge-resolution mistake, an exception.
 *
 * Self-referential memberships are real and legitimate in this data: a solo act
 * whose band name IS the artist's name (Jeremy Enigk, Sir Mix-a-Lot, Ayron
 * Jones, Randy Hansen, LL Cool J) collapses to one node, because node identity
 * here is the display name. A loop from that node to itself carries no
 * information a viewer could use, so the right handling is to skip the edge and
 * keep the node -- never to abort the drawing.
 *
 * One predicate, both writers, so this cannot drift a second time.
 */
export function canRenderEdge(graph, source, target) {
  if (!graph || source === undefined || target === undefined) return false;
  if (source === target) return false;
  if (!graph.hasNode(source) || !graph.hasNode(target)) return false;
  if (graph.hasEdge(source, target)) return false;
  return true;
}

/**
 * Builds a canonical Graphology graph from the master band/member data.
 *
 * `GraphConstructor` is injected (browser: CDN graphology; tests: the
 * devDependency) so this module never imports a graph library itself.
 *
 * Node attributes carry everything the Sigma renderer and the Six Degrees
 * feature need: entity type, space-metaphor kind, label, location, genre,
 * verification/claim status. Edges keep the membership relation and tenure,
 * which is what lets a shared member read as ONE user-facing degree while
 * the stored path remains Band -> Member -> Band.
 */
export function toGraphologyGraph({ nodes = [], links = [] } = {}, GraphConstructor, options = {}) {
  if (typeof GraphConstructor !== 'function') {
    throw new TypeError('toGraphologyGraph: a Graphology constructor must be provided.');
  }
  const graph = new GraphConstructor({ type: 'undirected', multi: false, allowSelfLoops: false });
  const adjacency = buildAdjacency(nodes, links);
  const anchorId = options.anchorId || null;

  nodes.forEach(node => {
    if (graph.hasNode(node.id)) return;
    graph.addNode(node.id, {
      label: nodeLabel(node),
      entityType: node.type,
      kind: classifyNode(node, { anchorId, adjacency, links }),
      // Two independent axes, so neither can erase the other. `kind` answers
      // how connected this node is and drives its SIZE; `role` answers what
      // they were and drives its COLOUR. Collapsing both into `kind` is what
      // made a founder of three bands and a session player who passed through
      // three bands render as the same purple dot.
      role: roleForNode(node, { anchorId, links }),
      city: node.city || '',
      state: node.state || '',
      country: node.country || '',
      genre: node.genre || '',
      instruments: [node.instrument1, node.instrument2].filter(Boolean),
      yearsActive: node.yearsActive || '',
      createdAt: node.createdAt || '',
      verified: Boolean(node.verified),
      claimed: Boolean(node.claimed),
      degree: adjacency.get(node.id) ? adjacency.get(node.id).size : 0,
    });
  });

  links.forEach(link => {
    const [source, target] = linkEndpoints(link);
    if (!canRenderEdge(graph, source, target)) return;
    graph.addEdge(source, target, {
      relation: link.relation || 'member',
      weight: Number(link.weight || 1),
      yearsActive: link.yearsActive || '',
      // The per-membership role. This is the one that is always true regardless
      // of where the camera is: the line from Dillinger to Ben Weinman is a
      // founder line and the line from Suicidal Tendencies to him is not, in the
      // same view, at the same time.
      role: roleFromMembership(link),
    });
  });

  return graph;
}

// ---------------------------------------------------------------------------
// Constellation relaxation
// ---------------------------------------------------------------------------

/**
 * Deterministic scatter, from a node's id.
 *
 * Perfect concentric rings read as a bullseye, not a constellation. Nudging each
 * node off its ring by a stable amount derived from its own name breaks that up
 * while keeping the layout reproducible -- the same view always looks the same,
 * and a shared link looks the same for everybody who opens it.
 */
export function scatterSeed(id) {
  let hash = 2166136261;
  const text = String(id);
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  // Two independent values in [-1, 1) from the one hash.
  const a = ((hash >>> 8) & 0xffff) / 32768 - 1;
  const b = ((hash >>> 20) & 0xfff) / 2048 - 1;
  return { angular: a, radial: b };
}

/**
 * Relaxes a seeded layout until nodes stop overlapping each other and the edges.
 *
 * Why a solver instead of more geometry rules: the constraints that matter are
 * "no two nodes touch" and "no edge passes through a node", and those are
 * properties of the whole drawing, not of any single placement rule. Successive
 * attempts to guarantee them by construction -- nested wedges, per-layer slots,
 * parent sectors -- each satisfied one constraint by breaking another. Stating
 * the constraints and letting a solver satisfy them directly is both simpler and
 * far more robust, and it happens to look better: the result keeps the organic,
 * scattered constellation feel rather than snapping to concentric rings.
 *
 * Forces, in order of authority:
 *   1. separation   nodes push each other apart when closer than minSeparation
 *   2. clearance    a node is pushed off any edge it is not part of
 *   3. radial       a soft pull back toward the node's hop radius, so distance
 *                   from the anchor still reads as degrees of separation
 *   4. cohesion     a soft pull toward the average of its neighbours, so bands
 *                   and their members stay visually grouped
 *
 * Fully deterministic: fixed iteration count, no randomness, no time-dependence.
 * The anchor never moves.
 *
 * Mutates and returns `positions`.
 */
/**
 * Relaxation passes to spend on a view of this size.
 *
 * A pass costs time in proportion to the node count, so a fixed count would make
 * the largest expansions the slowest interaction in the app. Budgeting keeps the
 * solve roughly constant-time: small views get plenty of passes, big ones get
 * enough to resolve their overlaps and no more.
 */
export function relaxIterations(nodeCount = 0) {
  if (!nodeCount) return 0;
  return Math.max(220, Math.min(900, Math.round(90000 / nodeCount)));
}

// How often the spatial index is rebuilt, in passes.
const REINDEX_EVERY = 4;
// Constraint slack, in layout units, at which a view counts as settled.
const TOLERANCE = 0.5;

/**
 * Do two line segments (p1-p2 and p3-p4) intersect at a point interior to both?
 * Endpoints touching does not count as a crossing.
 */
function segmentsCross(p1, p2, p3, p4) {
  const d1x = p2.x - p1.x;
  const d1y = p2.y - p1.y;
  const d2x = p4.x - p3.x;
  const d2y = p4.y - p3.y;
  const denom = d1x * d2y - d1y * d2x;
  if (Math.abs(denom) < 1e-9) return false; // Parallel or collinear.
  const t = ((p3.x - p1.x) * d2y - (p3.y - p1.y) * d2x) / denom;
  const u = ((p3.x - p1.x) * d1y - (p3.y - p1.y) * d1x) / denom;
  // Strictly interior: sharing an endpoint is not a crossing.
  return t > 1e-6 && t < 1 - 1e-6 && u > 1e-6 && u < 1 - 1e-6;
}

/**
 * Count edge-edge crossings in the current layout. Edges sharing an endpoint
 * never count.
 */
function countCrossings(positions, edgeList) {
  let count = 0;
  for (let i = 0; i < edgeList.length; i += 1) {
    const [a1, b1] = edgeList[i];
    const p1 = positions.get(a1);
    const p2 = positions.get(b1);
    if (!p1 || !p2) continue;
    for (let j = i + 1; j < edgeList.length; j += 1) {
      const [a2, b2] = edgeList[j];
      // Shared endpoint: not a crossing.
      if (a1 === a2 || a1 === b2 || b1 === a2 || b1 === b2) continue;
      const p3 = positions.get(a2);
      const p4 = positions.get(b2);
      if (!p3 || !p4) continue;
      if (segmentsCross(p1, p2, p3, p4)) count += 1;
    }
  }
  return count;
}

/**
 * Post-solver nudge pass: resolve edge-edge crossings by nudging endpoints.
 *
 * Only runs on sparse (1°/2°) views where empty space exists to nudge into.
 * For each crossing, tries small nudges of each of the four endpoints in
 * several directions, accepting the first nudge that:
 *   1. Reduces the total crossing count, AND
 *   2. Does not create a node-separation violation, AND
 *   3. Does not create a node-edge clearance violation.
 *
 * Conservative by design: limited attempts, small steps, verify-after-each.
 * If no safe nudge resolves a crossing, it is left alone.
 */
function nudgeCrossings({
  positions,
  edgeList,
  minSeparation,
  clampToBand,
  targetRadius,
}) {
  const ids = Array.from(positions.keys());
  if (ids.length < 2 || edgeList.length < 2) return;

  const NUDGE_DISTANCE = minSeparation * 0.25;
  const MAX_ATTEMPTS = 8;
  // Eight compass directions to try for each endpoint.
  const DIRECTIONS = [
    { x: 1, y: 0 }, { x: -1, y: 0 }, { x: 0, y: 1 }, { x: 0, y: -1 },
    { x: 0.7071, y: 0.7071 }, { x: -0.7071, y: 0.7071 },
    { x: 0.7071, y: -0.7071 }, { x: -0.7071, y: -0.7071 },
  ];

  // Check if moving a node to a new position violates separation or clearance.
  const isSafe = (nodeId, newX, newY) => {
    // 1. Node separation: no other node within minSeparation * 0.5 (the test floor).
    for (const otherId of ids) {
      if (otherId === nodeId) continue;
      const other = positions.get(otherId);
      const dist = Math.hypot(newX - other.x, newY - other.y);
      if (dist < minSeparation * 0.5) return false;
    }
    // 2. Edge clearance: node must not sit on an unrelated edge.
    const testPoint = { x: newX, y: newY };
    for (const [s, t] of edgeList) {
      if (s === nodeId || t === nodeId) continue;
      const a = positions.get(s);
      const b = positions.get(t);
      if (!a || !b) continue;
      // Temporarily use new position for the moving node if it's an endpoint.
      const pa = s === nodeId ? testPoint : a;
      const pb = t === nodeId ? testPoint : b;
      const clearance = straightDistance(testPoint, pa, pb);
      if (clearance < minSeparation * 0.25) return false;
    }
    return true;
  };

  let attempts = 0;
  let improved = true;

  // Keep trying while we're making progress and have attempts left.
  while (improved && attempts < MAX_ATTEMPTS) {
    improved = false;
    attempts += 1;

    const before = countCrossings(positions, edgeList);
    if (before === 0) break;

    // Find the first crossing and try to resolve it.
    let resolved = false;
    for (let i = 0; i < edgeList.length && !resolved; i += 1) {
      const [a1, b1] = edgeList[i];
      const p1 = positions.get(a1);
      const p2 = positions.get(b1);
      if (!p1 || !p2) continue;

      for (let j = i + 1; j < edgeList.length && !resolved; j += 1) {
        const [a2, b2] = edgeList[j];
        if (a1 === a2 || a1 === b2 || b1 === a2 || b1 === b2) continue;
        const p3 = positions.get(a2);
        const p4 = positions.get(b2);
        if (!p3 || !p4) continue;

        if (!segmentsCross(p1, p2, p3, p4)) continue;

        // Found a crossing. Try nudging each of the four endpoints.
        const endpoints = [a1, b1, a2, b2];
        for (const nodeId of endpoints) {
          if (resolved) break;
          const point = positions.get(nodeId);
          const origX = point.x;
          const origY = point.y;

          for (const dir of DIRECTIONS) {
            const newX = origX + dir.x * NUDGE_DISTANCE;
            const newY = origY + dir.y * NUDGE_DISTANCE;

            if (!isSafe(nodeId, newX, newY)) continue;

            // Try the nudge and check if crossings decreased.
            point.x = newX;
            point.y = newY;
            clampToBand(point, targetRadius.get(nodeId));

            const after = countCrossings(positions, edgeList);
            if (after < before) {
              resolved = true;
              improved = true;
              break;
            }
            // Revert: didn't help.
            point.x = origX;
            point.y = origY;
          }
        }
      }
    }
  }
}

export function relaxLayout({
  positions = new Map(),
  links = [],
  anchorId = null,
  minSeparation = 64,
  edgeClearance = 26,
  // Passes are budgeted per view rather than fixed: a pass costs time roughly in
  // proportion to the node count, so a constant count would make the biggest
  // expansions the slowest thing in the app. See relaxIterations.
  iterations = null,
  radialStiffness = 0.06,
  // A node may drift this far in or out of its seeded ring radius, as a
  // fraction. Enforced as a hard clamp, not a spring: "further from the anchor
  // means more degrees of separation" is the one thing the picture has to keep
  // saying, and a spring can be overpowered by a crowd of separation pushes.
  radialBand = 0.26,
  // Cohesion (pulling a node toward the average of its neighbours) is OFF by
  // default and probably should stay that way: the seed layout already places
  // children near their parents, and an attractive force that acts at every
  // distance beats separation, which only acts on contact. With it enabled, a
  // band's forty members were dragged onto the band faster than they could be
  // pushed apart -- the solver compressed the drawing instead of relaxing it.
  cohesion = 0,
  spacing = 150,
  // Maximum hop depth in this view. When provided and <= 2, a post-solver nudge
  // pass runs to resolve edge-edge crossings. Sparse 1°/2° views have empty
  // space to nudge into; dense 3°+ views do not, and the nudge creates more
  // violations than it fixes there. Null disables the nudge pass.
  maxDepth = null,
} = {}) {
  const ids = Array.from(positions.keys());
  if (ids.length < 2) return positions;
  const passes = iterations || relaxIterations(ids.length);

  const targetRadius = new Map();
  ids.forEach(id => {
    const point = positions.get(id);
    targetRadius.set(id, Math.hypot(point.x, point.y));
  });

  const neighbours = new Map(ids.map(id => [id, []]));
  const edgeList = [];
  links.forEach(link => {
    const [source, target] = linkEndpoints(link);
    if (!positions.has(source) || !positions.has(target) || source === target) return;
    neighbours.get(source).push(target);
    neighbours.get(target).push(source);
    edgeList.push([source, target]);
  });

  const clampToBand = (point, target) => {
    if (!target) return;
    const radius = Math.hypot(point.x, point.y);
    const low = target * (1 - radialBand);
    const high = target * (1 + radialBand);
    if (radius >= low && radius <= high) return;
    const wanted = radius < low ? low : high;
    const scale = wanted / (radius || 1e-6);
    point.x *= scale;
    point.y *= scale;
  };

  const cell = Math.max(minSeparation, edgeClearance) * 2;
  const key = (x, y) => `${Math.floor(x / cell)}:${Math.floor(y / cell)}`;
  const grid = new Map();
  // Worst constraint violation seen in a pass, used to stop early.
  let worstViolation = 0;

  // The last quarter of the passes is a SETTLE phase: separation and edge
  // clearance only, with the shaping forces switched off, so the drawing ends on
  // the constraints that matter rather than mid-tug-of-war with them.
  const settleFrom = Math.floor(passes * 0.6);

  for (let pass = 0; pass < passes; pass += 1) {
    const settling = pass >= settleFrom;
    worstViolation = 0;
    // Cooling: big corrections early, fine adjustments later -- but never so
    // gentle that a remaining overlap cannot be resolved before the last pass.
    const strength = 0.55 - 0.25 * (pass / passes);
    const shift = new Map(ids.map(id => [id, { x: 0, y: 0 }]));

    // Spatial index. Rebuilt every few passes rather than every pass: nodes move
    // a fraction of a cell per pass, and the cell is twice the largest constraint
    // distance, so a slightly stale index still finds every real interaction.
    if (pass % REINDEX_EVERY === 0) {
      grid.clear();
      ids.forEach(id => {
        const point = positions.get(id);
        const k = key(point.x, point.y);
        if (!grid.has(k)) grid.set(k, []);
        grid.get(k).push(id);
      });
    }

    // 1. Separation.
    ids.forEach(id => {
      const point = positions.get(id);
      const cx = Math.floor(point.x / cell);
      const cy = Math.floor(point.y / cell);
      for (let ox = -1; ox <= 1; ox += 1) {
        for (let oy = -1; oy <= 1; oy += 1) {
          const bucket = grid.get(`${cx + ox}:${cy + oy}`);
          if (!bucket) continue;
          bucket.forEach(other => {
            if (other === id) return;
            const b = positions.get(other);
            let dx = point.x - b.x;
            let dy = point.y - b.y;
            let distance = Math.hypot(dx, dy);
            if (distance >= minSeparation) return;
            if (distance < 1e-6) {
              // Exactly coincident: separate along a stable direction derived
              // from the ids rather than a random one.
              const seed = scatterSeed(id);
              dx = Math.cos(seed.angular * Math.PI);
              dy = Math.sin(seed.angular * Math.PI);
              distance = 1;
            }
            worstViolation = Math.max(worstViolation, minSeparation - distance);
            const push = ((minSeparation - distance) / distance) * 0.5 * strength;
            const s = shift.get(id);
            s.x += dx * push;
            s.y += dy * push;
          });
        }
      }
    });

    // 2. Edge clearance: push a node off any edge it is not an endpoint of, and
    // nudge that edge's endpoints the other way so the fix is shared.
    edgeList.forEach(([source, target]) => {
      const a = positions.get(source);
      const b = positions.get(target);
      const minX = Math.min(a.x, b.x) - edgeClearance;
      const maxX = Math.max(a.x, b.x) + edgeClearance;
      const minY = Math.min(a.y, b.y) - edgeClearance;
      const maxY = Math.max(a.y, b.y) + edgeClearance;
      for (let cx = Math.floor(minX / cell); cx <= Math.floor(maxX / cell); cx += 1) {
        for (let cy = Math.floor(minY / cell); cy <= Math.floor(maxY / cell); cy += 1) {
          const bucket = grid.get(`${cx}:${cy}`);
          if (!bucket) continue;
          bucket.forEach(id => {
            if (id === source || id === target) return;
            const point = positions.get(id);
            const vx = b.x - a.x;
            const vy = b.y - a.y;
            const len2 = vx * vx + vy * vy;
            if (!len2) return;
            let t = ((point.x - a.x) * vx + (point.y - a.y) * vy) / len2;
            t = Math.max(0, Math.min(1, t));
            const px = a.x + t * vx;
            const py = a.y + t * vy;
            let dx = point.x - px;
            let dy = point.y - py;
            let distance = Math.hypot(dx, dy);
            if (distance >= edgeClearance) return;
            if (distance < 1e-6) {
              // Sitting exactly on the line: step off it perpendicular.
              const norm = Math.hypot(vx, vy) || 1;
              dx = -vy / norm;
              dy = vx / norm;
              distance = 1;
            }
            // Edges get extra authority while settling: their endpoints keep
            // moving during the shaping phase, so clearance is the constraint
            // most likely to be left half-resolved at the end.
            worstViolation = Math.max(worstViolation, edgeClearance - distance);
            const push = ((edgeClearance - distance) / distance) * strength * (settling ? 1.6 : 1);
            const s = shift.get(id);
            s.x += dx * push;
            s.y += dy * push;
            // Endpoints yield a little, weighted by how close the crossing is to
            // each of them.
            const sa = shift.get(source);
            const sb = shift.get(target);
            sa.x -= dx * push * 0.25 * (1 - t);
            sa.y -= dy * push * 0.25 * (1 - t);
            sb.x -= dx * push * 0.25 * t;
            sb.y -= dy * push * 0.25 * t;
          });
        }
      }
    });

    // 3 + 4. Soft radial and cohesion pulls (skipped while settling).
    if (!settling) ids.forEach(id => {
      if (id === anchorId) return;
      const point = positions.get(id);
      const s = shift.get(id);
      const radius = Math.hypot(point.x, point.y) || 1e-6;
      const target = targetRadius.get(id);
      const radial = (target - radius) * radialStiffness;
      s.x += (point.x / radius) * radial;
      s.y += (point.y / radius) * radial;

      const group = neighbours.get(id);
      if (group && group.length) {
        let mx = 0;
        let my = 0;
        group.forEach(other => {
          const o = positions.get(other);
          mx += o.x;
          my += o.y;
        });
        mx /= group.length;
        my /= group.length;
        s.x += (mx - point.x) * cohesion;
        s.y += (my - point.y) * cohesion;
      }
    });

    // Apply, with a per-pass cap so one crowded spot cannot fling a node across
    // the view, then clamp back into the node's radial band.
    const maxStep = spacing * 0.4;
    ids.forEach(id => {
      if (id === anchorId) return;
      const point = positions.get(id);
      const s = shift.get(id);
      const magnitude = Math.hypot(s.x, s.y);
      const scale = magnitude > maxStep ? maxStep / magnitude : 1;
      point.x += s.x * scale;
      point.y += s.y * scale;
      clampToBand(point, targetRadius.get(id));
    });

    // Early exit. Once every constraint is satisfied there is nothing left for
    // more passes to do, and most views reach that state long before the
    // iteration ceiling -- which is what keeps this affordable in the browser.
    // Only checked once the shaping forces are out of the way, since they can
    // legitimately create a violation for separation to resolve.
    if (settling && worstViolation <= TOLERANCE) break;
  }

  enforceConstraints({
    positions,
    ids,
    edgeList,
    anchorId,
    minSeparation,
    // Edges are drawn straight, so this pass is the ONLY thing keeping a thread
    // off an unrelated node. Aim well past the strict minimum.
    clearance: minSeparation * 0.55,
    clampToBand,
    targetRadius,
  });

  // Post-solver nudge pass for sparse views only. In 1°/2° views there is empty
  // space to nudge into, so resolving an edge-edge crossing is a local fix. In
  // dense 3°+ views there is no empty space, and nudging creates more violations
  // than it resolves.
  if (maxDepth !== null && maxDepth <= 2) {
    nudgeCrossings({
      positions,
      edgeList,
      minSeparation,
      clampToBand,
      targetRadius,
    });
  }

  return positions;
}

/**
 * Final enforcement of the two constraints that matter, together.
 *
 * Running them one after the other does not work: pushing a node off a thread
 * can slide it into another node, and pushing nodes apart can slide one onto a
 * thread, so whichever ran last won and the other was left half-satisfied.
 * Interleaving them in one loop lets both converge, and gives separation the
 * slight edge within each round -- two merged nodes are a worse lie than a
 * thread passing close.
 */
function enforceConstraints({
  positions,
  ids,
  edgeList,
  anchorId,
  minSeparation,
  clearance,
  clampToBand,
  targetRadius,
  // Rounds cost time in proportion to node count squared, so budget them the
  // same way relaxIterations does: enough to converge, not enough to stall a
  // 400-node expansion.
  rounds = null,
}) {
  const passes = rounds || Math.max(24, Math.min(90, Math.round(12000 / Math.max(ids.length, 1))));
  const move = (id, dx, dy) => {
    if (id === anchorId) return;
    const point = positions.get(id);
    point.x += dx;
    point.y += dy;
    clampToBand(point, targetRadius.get(id));
  };

  for (let round = 0; round < passes; round += 1) {
    let worst = 0;

    // Nodes off each other.
    for (let i = 0; i < ids.length; i += 1) {
      for (let j = i + 1; j < ids.length; j += 1) {
        const a = positions.get(ids[i]);
        const b = positions.get(ids[j]);
        let dx = a.x - b.x;
        let dy = a.y - b.y;
        let distance = Math.hypot(dx, dy);
        if (distance >= minSeparation) continue;
        if (distance < 1e-6) {
          const seed = scatterSeed(ids[i]);
          dx = Math.cos(seed.angular * Math.PI);
          dy = Math.sin(seed.angular * Math.PI);
          distance = 1e-6;
        }
        worst = Math.max(worst, minSeparation - distance);
        const push = (minSeparation - distance) / distance / 2;
        move(ids[i], dx * push, dy * push);
        move(ids[j], -dx * push, -dy * push);
      }
    }

    // Nodes off threads they are not part of.
    edgeList.forEach(([source, target]) => {
      const a = positions.get(source);
      const b = positions.get(target);
      ids.forEach(id => {
        if (id === source || id === target) return;
        const point = positions.get(id);
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len2 = vx * vx + vy * vy;
        if (!len2) return;
        let t = ((point.x - a.x) * vx + (point.y - a.y) * vy) / len2;
        t = Math.max(0, Math.min(1, t));
        let dx = point.x - (a.x + t * vx);
        let dy = point.y - (a.y + t * vy);
        let distance = Math.hypot(dx, dy);
        // The anchor cannot move out of the way -- it is pinned at the centre --
        // so it gets a wider berth, and the thread's own endpoints do the moving.
        const isAnchor = id === anchorId;
        const required = isAnchor ? clearance * 1.6 : clearance;
        if (distance >= required) return;
        if (distance < 1e-6) {
          const norm = Math.hypot(vx, vy) || 1;
          dx = -vy / norm;
          dy = vx / norm;
          distance = 1e-6;
        }
        worst = Math.max(worst, required - distance);
        const push = (required - distance) / distance;
        // The node steps aside, and the thread's ends yield a little -- sharing
        // the correction converges faster than moving the node alone, which just
        // pushes it into whatever is behind it. For the pinned anchor the ends do
        // all of the yielding.
        const nodeShare = isAnchor ? 0 : 0.7;
        const endShare = isAnchor ? 0.5 : 0.15;
        move(id, dx * push * nodeShare, dy * push * nodeShare);
        move(source, -dx * push * endShare * (1 - t), -dy * push * endShare * (1 - t));
        move(target, -dx * push * endShare * t, -dy * push * endShare * t);
      });
    });

    if (worst <= TOLERANCE) break;
  }
}

/**
 * Last word on edge clearance.
 *
 * Same idea as enforceSeparation: one constraint, pushed until it holds. A node
 * lying on an edge it has nothing to do with is the single most misleading thing
 * this drawing can do -- it invents a band membership -- so it gets a dedicated
 * pass rather than being left to the balance of forces.
 */
function enforceEdgeClearance({
  positions,
  ids,
  edgeList,
  anchorId,
  clearance,
  clampToBand,
  targetRadius,
  rounds = 40,
}) {
  for (let round = 0; round < rounds; round += 1) {
    let worst = 0;
    edgeList.forEach(([source, target]) => {
      const a = positions.get(source);
      const b = positions.get(target);
      ids.forEach(id => {
        if (id === source || id === target) return;
        const point = positions.get(id);
        const vx = b.x - a.x;
        const vy = b.y - a.y;
        const len2 = vx * vx + vy * vy;
        if (!len2) return;
        let t = ((point.x - a.x) * vx + (point.y - a.y) * vy) / len2;
        t = Math.max(0, Math.min(1, t));
        let dx = point.x - (a.x + t * vx);
        let dy = point.y - (a.y + t * vy);
        let distance = Math.hypot(dx, dy);
        // The anchor cannot move out of the way -- it is pinned at the centre --
        // so it gets a wider berth, and the thread's own endpoints do the moving.
        const isAnchor = id === anchorId;
        const required = isAnchor ? clearance * 1.6 : clearance;
        if (distance >= required) return;
        if (distance < 1e-6) {
          const norm = Math.hypot(vx, vy) || 1;
          dx = -vy / norm;
          dy = vx / norm;
          distance = 1e-6;
        }
        worst = Math.max(worst, clearance - distance);
        const push = (clearance - distance) / distance;
        if (id !== anchorId) {
          point.x += dx * push * 0.8;
          point.y += dy * push * 0.8;
          clampToBand(point, targetRadius.get(id));
        }
      });
    });
    if (worst <= TOLERANCE) break;
  }
}

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/**
 * Deterministic radial layout for a capped neighborhood.
 *
 * The migration plan is explicit that we must not re-run a costly global
 * force simulation on every page load. For a 50-100 node local view we do not
 * need one: hop distance already carries the meaning, so the anchor sits at
 * the origin and each hop gets its own ring.
 *
 * Children are placed inside the angular wedge of the parent that first
 * reached them, which keeps a band and its members visually clustered -- the
 * solar-system reading -- instead of scattering members around the ring.
 * Same input, same coordinates, every time: no jitter, no randomness, so a
 * shared link looks identical to everybody who opens it.
 *
 * Returns Map(id -> { x, y, hop }).
 */
// Widest arc, in radians, that one branch may fan its children across. The
// anchor's ring gets the whole circle; deeper branches stay narrow and centred
// on their parent, so a member is always drawn outward from its band rather
// than swung around to the far side of it.
export const MAX_BRANCH_SPAN = Math.PI * 1.5;

// How much larger than its ring's nominal radius a single branch may push
// itself to fit its children, before it starts using sub-rings instead. A
// branch whose parent sits on a crowded ring inherits a very narrow sector, and
// the only geometrically honest answers are "further out" or "across more
// sub-rings" -- refusing both is what let children of adjacent members collide.
export const MAX_BRANCH_RADIUS_GROWTH = 6;

// Most sub-rings one branch may stagger its children across.
export const MAX_SUB_RINGS = 6;

// Widest slice of a ring one parent's children may occupy before they are moved
// into a local orbit around that parent instead.
export const WIDE_BLOCK_SPAN = Math.PI * 0.75;

// A parent needs at least this many children before its block is treated as
// crowded enough to become an orbit.
export const WIDE_BLOCK_MIN_CHILDREN = 8;

// Narrowest sector a branch may be given, in radians. Only a guard against
// division by zero: a genuinely tiny sector is respected, and the branch moves
// outward instead of spilling into its neighbours.
export const MIN_SECTOR_WIDTH = 0.004;

/**
 * The slice of angle each node on a ring owns: from the midpoint to its
 * counter-clockwise neighbour to the midpoint to its clockwise neighbour,
 * shrunk slightly for margin. A lone node on a ring owns the whole circle.
 *
 * Children placed inside their parent's sector cannot drift sideways past a
 * neighbouring band, which is what keeps membership edges from crossing over
 * unrelated nodes on the way out.
 */
export function sectorsForRing(ids = [], anglesByNode = new Map(), margin = 0.86) {
  const sectors = new Map();
  const ring = ids
    .filter(id => anglesByNode.has(id))
    .map(id => ({ id, angle: normalizeAngle(anglesByNode.get(id)) }))
    .sort((a, b) => a.angle - b.angle);
  if (!ring.length) return sectors;
  if (ring.length === 1) {
    sectors.set(ring[0].id, { center: ring[0].angle, width: Math.PI * 2 });
    return sectors;
  }
  ring.forEach((entry, index) => {
    const previous = ring[(index - 1 + ring.length) % ring.length];
    const next = ring[(index + 1) % ring.length];
    const gapBefore = normalizeAngle(entry.angle - previous.angle) || Math.PI * 2;
    const gapAfter = normalizeAngle(next.angle - entry.angle) || Math.PI * 2;
    // The SMALLER gap sets the width, not the average: a sector is centred on
    // its node, so a window sized by the average would reach past the closer
    // neighbour and let two branches interleave.
    //
    // The floor matters: two ring nodes at (nearly) the same angle would
    // otherwise hand a branch a zero-width sector, collapsing every child in it
    // onto a single point.
    const width = Math.max(Math.min(gapBefore, gapAfter) * margin, MIN_SECTOR_WIDTH);
    sectors.set(entry.id, { center: entry.angle, width });
  });
  return sectors;
}

export function normalizeAngle(angle) {
  const full = Math.PI * 2;
  return ((angle % full) + full) % full;
}

/**
 * Refine the angular positions of nodes on a ring to reduce edge-edge crossings.
 *
 * For each node, tries small angular shifts (within its slot) and keeps the
 * shift that minimizes the total crossing count with already-placed nodes.
 * This runs on the clean ring geometry before scatter, so moves are predictable
 * and the ring structure is preserved.
 *
 * Only adjusts angles, not radii. Deterministic: tries shifts in a fixed order.
 */
function refineRingAngles(positions, nodeAngles, ringIds, radius, links, linkEndpointsFn) {
  if (ringIds.length < 2) return;

  // Build edge list for crossing checks (only edges to already-placed nodes).
  const placedIds = new Set(positions.keys());
  const edges = [];
  links.forEach(link => {
    const [s, t] = linkEndpointsFn(link);
    if (placedIds.has(s) && placedIds.has(t)) {
      edges.push([s, t]);
    }
  });
  if (edges.length < 2) return;

  const countCross = () => {
    let c = 0;
    for (let i = 0; i < edges.length; i++) {
      const [a1, b1] = edges[i];
      const p1 = positions.get(a1), p2 = positions.get(b1);
      if (!p1 || !p2) continue;
      for (let j = i + 1; j < edges.length; j++) {
        const [a2, b2] = edges[j];
        if (a1 === a2 || a1 === b2 || b1 === a2 || b1 === b2) continue;
        const p3 = positions.get(a2), p4 = positions.get(b2);
        if (!p3 || !p4) continue;
        if (segmentsCross(p1, p2, p3, p4)) c++;
      }
    }
    return c;
  };

  // Try angular shifts for each node in the ring.
  // Shift amounts are fractions of the slot, tried in fixed order for determinism.
  // Larger shifts allowed: blocks can be pushed far from parent angle by the
  // monotone placement, so we need room to pull them back.
  const slot = (Math.PI * 2) / ringIds.length;
  const shifts = [0, 0.25, -0.25, 0.5, -0.5, 0.75, -0.75, 1.0, -1.0];
  
  // Multiple passes: one node's move can enable another's.
  for (let pass = 0; pass < 2; pass++) {
    let improved = false;
    for (const id of ringIds) {
      const baseAngle = nodeAngles.get(id);
      if (baseAngle === undefined) continue;
      
      const before = countCross();
      let bestAngle = baseAngle;
      let bestCount = before;
      
      for (const frac of shifts) {
        if (frac === 0) continue;
        const testAngle = baseAngle + frac * slot * 0.5;
        // Apply test position
        positions.set(id, {
          x: Math.cos(testAngle) * radius,
          y: Math.sin(testAngle) * radius,
          hop: positions.get(id).hop,
        });
        const after = countCross();
        if (after < bestCount) {
          bestCount = after;
          bestAngle = testAngle;
        }
      }
      
      // Restore best (or original). Note: we update positions but NOT nodeAngles.
      // nodeAngles drives the placement of deeper rings; keeping it stable
      // prevents the refinement from cascading into outer layers.
      if (bestAngle !== baseAngle) {
        positions.set(id, {
          x: Math.cos(bestAngle) * radius,
          y: Math.sin(bestAngle) * radius,
          hop: positions.get(id).hop,
        });
        improved = true;
      } else {
        // Restore original (last test left it moved)
        positions.set(id, {
          x: Math.cos(baseAngle) * radius,
          y: Math.sin(baseAngle) * radius,
          hop: positions.get(id).hop,
        });
      }
    }
    if (!improved) break;
  }

  // Swap phase: for each pair of nodes, try swapping their angular positions.
  // This fixes cases where two nodes are in the wrong order — shifts alone
  // can't fix an ordering problem.
  // Deterministic: pairs tried in sorted order.
  const sortedIds = [...ringIds].sort();
  for (let pass = 0; pass < 2; pass++) {
    let improved = false;
    for (let i = 0; i < sortedIds.length; i++) {
      for (let j = i + 1; j < sortedIds.length; j++) {
        const idA = sortedIds[i];
        const idB = sortedIds[j];
        const posA = positions.get(idA);
        const posB = positions.get(idB);
        if (!posA || !posB) continue;

        const before = countCross();
        if (before === 0) break;

        // Swap positions (save originals first)
        const ax = posA.x, ay = posA.y;
        const bx = posB.x, by = posB.y;
        posA.x = bx; posA.y = by;
        posB.x = ax; posB.y = ay;

        const after = countCross();
        if (after < before) {
          improved = true;
          // Keep the swap
        } else {
          // Revert to originals
          posA.x = ax; posA.y = ay;
          posB.x = bx; posB.y = by;
        }
      }
      if (countCross() === 0) break;
    }
    if (!improved) break;
  }
}

export function radialLayout({
  nodes = [],
  links = [],
  anchorId,
  depths = null,
  spacing = 100,
  adjacency = null,
  // Minimum arc length between two neighbours on the same ring, in layout
  // units. Each ring's radius is grown until its whole population fits at this
  // separation, so a crowded ring moves outward instead of packing tighter.
  //
  // Raised from 44 after the invariant sweep (scripts/layout-tune.mjs): more
  // room between neighbours is also more room for the chords that pass between
  // them, and since the camera frames whatever the layout produces, a larger
  // number costs nothing visually.
  minSeparation = 76,
  // How far nodes are nudged off their ring before relaxing, as a fraction of
  // their ring slot. 0 gives clean concentric rings; the default gives a
  // scattered constellation.
  scatter = 1,
  // Forwarded to relaxLayout: how far a node may drift in or out of its ring.
  radialBand = 0.26,
  // Whether to run the collision solver. Off only for tests that want to inspect
  // the raw seed.
  relax = true,
  // How many sub-rings a still-crowded branch may stagger across, and how far
  // apart those sub-rings sit (as a fraction of `spacing`).
  subRingSpacing = 0.34,
  // Fraction of its available angular gap a node actually uses for children,
  // leaving a little breathing room between neighbouring branches.
  sectorMargin = 0.78,
} = {}) {
  const positions = new Map();
  if (!anchorId || !nodes.length) return positions;

  const adj = adjacency || buildAdjacency(nodes, links);
  const hopOf = id => {
    if (depths && depths.has(id)) return depths.get(id);
    const node = nodes.find(n => n.id === id);
    return node && typeof node.hop === 'number' ? node.hop : 0;
  };

  const layers = new Map();
  nodes.forEach(node => {
    const hop = hopOf(node.id);
    if (!layers.has(hop)) layers.set(hop, []);
    layers.get(hop).push(node.id);
  });
  layers.forEach(ids => ids.sort((a, b) => String(a).localeCompare(String(b))));
  const sortedHops = Array.from(layers.keys()).filter(hop => hop > 0).sort((a, b) => a - b);

  // ----- 1. BFS tree -------------------------------------------------------
  // Each node is attached to the first node one hop closer to the anchor
  // (alphabetically, for determinism). Non-tree edges still exist in the data
  // -- a musician in three bands only gets one tree parent -- they are simply
  // not what drives placement.
  const parentOf = new Map();
  const childrenOf = new Map([[anchorId, []]]);
  sortedHops.forEach(hop => {
    (layers.get(hop) || []).forEach(id => {
      const parents = Array.from(adj.get(id) || []).filter(candidate => hopOf(candidate) === hop - 1);
      parents.sort((a, b) => String(a).localeCompare(String(b)));
      const parent = parents[0] || anchorId;
      parentOf.set(id, parent);
      if (!childrenOf.has(parent)) childrenOf.set(parent, []);
      childrenOf.get(parent).push(id);
      if (!childrenOf.has(id)) childrenOf.set(id, []);
    });
  });

  // ----- 2. Subtree weights ------------------------------------------------
  // Leaves weigh 1; a branch weighs the sum of its leaves. Weights decide how
  // much of the circle each branch is given, which is what makes per-node
  // spacing come out roughly uniform without any node drifting away from its
  // own band.
  const weightOf = new Map();
  [...sortedHops].reverse().concat([0]).forEach(hop => {
    (hop === 0 ? [anchorId] : layers.get(hop) || []).forEach(id => {
      const kids = childrenOf.get(id) || [];
      const weight = kids.reduce((sum, kid) => sum + (weightOf.get(kid) || 1), 0);
      weightOf.set(id, Math.max(1, weight));
    });
  });

  // ----- 3. Rings and placement --------------------------------------------
  //
  // Angles are allocated PER RING, uniformly, ordered by the angle of each
  // node's tree parent. That combination is what satisfies both properties that
  // fought each other through several rewrites:
  //
  //   SEPARATION  A ring of n nodes gives every node the same slot, 2*PI/n, and
  //               the ring's radius is grown until that slot is worth at least
  //               minSeparation of arc. So spacing is guaranteed by
  //               construction -- not inherited, not divided down, and immune to
  //               the cascade where two crowded nodes collapse together and
  //               every descendant collapses with them.
  //   LOCALITY    Ordering by parent angle keeps siblings contiguous and keeps
  //               each block in the same rotational order as the parents that
  //               spawned them, so a band and its members still read as one
  //               solar system and membership edges stay short.
  //
  // Residual long chords -- a musician in eight bands cannot be adjacent to all
  // of them -- are handled by bowing edges away from nodes, see
  // chooseEdgeCurvatures.
  const nodeAngles = new Map([[anchorId, 0]]);
  positions.set(anchorId, { x: 0, y: 0, hop: 0 });
  let previousRadius = 0;

  sortedHops.forEach(hop => {
    const ids = layers.get(hop) || [];
    if (!ids.length) return;

    // Ring radius: far enough out that every slot on it is worth minSeparation,
    // never inside the previous ring, and still reading as one more degree out.
    const slot = (Math.PI * 2) / ids.length;
    const radius = Math.max(
      spacing * hop,
      minSeparation / slot,
      previousRadius + spacing * 0.75
    );

    // Blocks, one per parent, sized by how many children that parent has and
    // placed as close to the parent's own angle as possible without overlapping
    // the block before it.
    //
    // Spreading a layer evenly around the whole ring gives every node the same
    // arc, but it also scatters one band's members across the entire circle --
    // and with STRAIGHT threads, the members on the far side are joined to their
    // band by lines that cut straight across the middle of the graph, through
    // the anchor and whatever else is in the way. Clustering each parent's
    // children in front of it keeps threads short and local, which is what makes
    // a band read as its own little system.
    const byParent = new Map();
    ids.forEach(id => {
      const parent = parentOf.get(id);
      if (!byParent.has(parent)) byParent.set(parent, []);
      byParent.get(parent).push(id);
    });
    byParent.forEach(kids => kids.sort((a, b) => String(a).localeCompare(String(b))));

    const parents = Array.from(byParent.keys()).sort(
      (a, b) =>
        (nodeAngles.has(a) ? nodeAngles.get(a) : 0) - (nodeAngles.has(b) ? nodeAngles.get(b) : 0) ||
        String(a).localeCompare(String(b))
    );

    // Monotone placement: each block starts at its parent's angle if it can, or
    // immediately after the previous block if not. Blocks therefore never
    // overlap, so every node keeps its full slot of arc.
    let cursor = null;
    parents.forEach(parent => {
      const kids = byParent.get(parent);
      const width = slot * kids.length;
      const parentAngle = nodeAngles.has(parent) ? nodeAngles.get(parent) : 0;
      const parentPoint = positions.get(parent);

      // A parent with a large share of the ring cannot have its children "in
      // front of it" -- a band with forty members would need most of the circle,
      // and its members would end up ringing the ANCHOR, joined back to their
      // band by long straight threads across the middle of the graph.
      //
      // So past a certain width, the children orbit their own band instead: a
      // compact local ring centred on the parent. Short threads, no crossings,
      // and it is exactly the solar system the space metaphor promises.
      // Only for a genuinely crowded parent: a layer with two or three nodes
      // gives each of them a huge nominal slot, and those should stay on the
      // ring where "one more degree out" still reads.
      if (
        kids.length >= WIDE_BLOCK_MIN_CHILDREN &&
        width > WIDE_BLOCK_SPAN &&
        parentPoint &&
        parent !== anchorId
      ) {
        const orbit = Math.max((kids.length * minSeparation) / (Math.PI * 2), spacing * 0.7);
        // The orbit is centred beyond the band, away from the anchor, so the
        // cluster still sits further out than the ring it came from -- distance
        // from the anchor has to keep meaning degrees of separation.
        const facing = Math.atan2(parentPoint.y, parentPoint.x);
        const centreX = parentPoint.x + Math.cos(facing) * orbit;
        const centreY = parentPoint.y + Math.sin(facing) * orbit;
        kids.forEach((id, index) => {
          const angle = facing + (index + 0.5) * ((Math.PI * 2) / kids.length);
          const x = centreX + Math.cos(angle) * orbit;
          const y = centreY + Math.sin(angle) * orbit;
          positions.set(id, { x, y, hop });
          nodeAngles.set(id, Math.atan2(y, x));
        });
        return;
      }

      const desired = parentAngle - width / 2;
      const start = cursor === null ? desired : Math.max(cursor, desired);
      cursor = start + width;
      kids.forEach((id, index) => {
        const angle = start + slot * (index + 0.5);
        positions.set(id, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius, hop });
        nodeAngles.set(id, angle);
      });
    });

    // The next ring must clear whatever this one ACTUALLY used, which is more
    // than its nominal radius once a crowded band's children have been moved out
    // into an orbit around it.
    previousRadius = ids.reduce((furthest, id) => {
      const point = positions.get(id);
      return point ? Math.max(furthest, Math.hypot(point.x, point.y)) : furthest;
    }, radius);
  });

  // Crossing-aware angular refinement for shallow views only.
  // After all rings are placed (but before scatter), try angular shifts on
  // rings 1-2 to reduce edge-edge crossings. Only runs when the view is
  // shallow (maxHop <= 2) so deeper-ring placement is never disrupted.
  const maxHop = Math.max(0, ...sortedHops);
  if (maxHop <= 2 && maxHop >= 1) {
    // Collect ring radii for refinement
    const ringRadii = new Map();
    positions.forEach((pt, id) => {
      if (pt.hop >= 1 && pt.hop <= 2) {
        const r = Math.hypot(pt.x, pt.y);
        if (!ringRadii.has(pt.hop) || r > ringRadii.get(pt.hop).maxR) {
          // Track approximate radius per hop (use max for safety)
          ringRadii.set(pt.hop, { maxR: r });
        }
      }
    });
    sortedHops.forEach(hop => {
      if (hop < 1 || hop > 2) return;
      const ids = layers.get(hop) || [];
      if (ids.length < 2) return;
      // Use the actual radius from a sample node
      const sample = positions.get(ids[0]);
      const radius = sample ? Math.hypot(sample.x, sample.y) : spacing * hop;
      refineRingAngles(positions, nodeAngles, ids, radius, links, linkEndpoints);
    });
  }

  // ----- 4. Scatter and relax ----------------------------------------------
  // The rings above are a SEED, not the finished drawing: they encode "distance
  // from the anchor means degrees of separation" and nothing else. Scattering
  // each node off its ring by a stable amount derived from its own id turns the
  // bullseye into a constellation, and relaxLayout then resolves whatever that
  // scatter (and the graph's own cross-links) would have overlapped.
  if (scatter > 0) {
    const slots = new Map();
    layers.forEach((ids, hop) => slots.set(hop, (Math.PI * 2) / Math.max(ids.length, 1)));
    positions.forEach((point, id) => {
      if (id === anchorId) return;
      const seed = scatterSeed(id);
      const radius = Math.hypot(point.x, point.y);
      const angle = Math.atan2(point.y, point.x);
      const slot = slots.get(point.hop) || 0;
      const nextAngle = angle + seed.angular * slot * scatter * 0.5;
      const nextRadius = radius * (1 + seed.radial * scatter * 0.18);
      point.x = Math.cos(nextAngle) * nextRadius;
      point.y = Math.sin(nextAngle) * nextRadius;
    });
  }

  if (relax) {
    // Maximum hop depth in this view: the nudge pass only runs on sparse 1°/2°
    // views where empty space exists to nudge into.
    let maxDepth = null;
    if (depths) {
      for (const hop of depths.values()) {
        if (maxDepth === null || hop > maxDepth) maxDepth = hop;
      }
    }
    relaxLayout({
      positions,
      links,
      anchorId,
      minSeparation,
      // Aiming well beyond the strict minimum: the solver has to satisfy many
      // constraints at once, so a generous target is what leaves every one of
      // them comfortably met at the end.
      edgeClearance: minSeparation * 2,
      spacing,
      radialBand,
      maxDepth,
    });
  }

  return positions;
}

/**
 * Distance from a point to a straight segment.
 */
export function straightDistance(p, a, b) {
  const vx = b.x - a.x;
  const vy = b.y - a.y;
  const len2 = vx * vx + vy * vy;
  let t = len2 ? ((p.x - a.x) * vx + (p.y - a.y) * vy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p.x - (a.x + t * vx), p.y - (a.y + t * vy));
}

/**
 * Largest distance from the anchor to any node in a layout, in layout units.
 * This is the radius the camera has to frame.
 */
export function layoutExtent(positions) {
  let extent = 0;
  positions.forEach(point => {
    extent = Math.max(extent, Math.sqrt(point.x * point.x + point.y * point.y));
  });
  return extent;
}

/**
 * Chooses a node-size multiplier that keeps nodes from touching ON SCREEN.
 *
 * Node radii are in screen pixels while the camera frames the whole layout, so
 * the pixels-per-layout-unit ratio depends on BOTH how big the neighborhood is
 * and how big the window is. A view that looks well spaced on a 1440x900
 * desktop can collide on a narrower or shorter window -- which is exactly how
 * the first-view overlap was reported.
 *
 * So: convert minSeparation (a layout-unit guarantee from radialLayout) into
 * pixels for this specific viewport, then size nodes to fit inside it with a
 * visible gap.
 *
 *   pixelsPerUnit = usableViewportRadius / layoutExtent
 *   separationPx  = minSeparation * pixelsPerUnit
 *   scale         = separationPx / (2 * maxNodeSize + gap)
 *
 * Clamped to `min`..1 so nodes never grow past their designed size and never
 * shrink below a tappable floor.
 */
export function viewportSizeScale({
  extent = 0,
  viewportWidth = 0,
  viewportHeight = 0,
  minSeparation = 44,
  maxNodeSize = 13,
  gap = 6,
  padding = 0.86,
  min = 0.6,
} = {}) {
  const usableRadius = (Math.min(viewportWidth, viewportHeight) / 2) * padding;
  if (!extent || !usableRadius) return 1;
  const pixelsPerUnit = usableRadius / extent;
  const separationPx = minSeparation * pixelsPerUnit;
  const scale = separationPx / (2 * maxNodeSize + gap);
  return Math.max(min, Math.min(1, scale));
}

/**
 * Camera ratio to open a view at.
 *
 * Fitting the whole neighborhood on screen is only the right move while the
 * result stays legible. Past that point -- a 220-node expansion on a phone --
 * fitting everything forces nodes below a usable size and they collide no matter
 * how small they are drawn. The honest answer is to stop fitting: keep a minimum
 * pixels-per-layout-unit and show a REGION, which is what the explorer is for
 * anyway. The frontier count and expand affordance already tell people there is
 * more graph beyond the edge of the screen.
 *
 * Returns a Sigma camera ratio: baseRatio when everything fits, smaller (zoomed
 * in) when fitting would cost legibility.
 */
export function framingRatio({
  extent = 0,
  viewportWidth = 0,
  viewportHeight = 0,
  minSeparation = 44,
  maxNodeSize = 13,
  // Breathing room between two adjacent node rims, in pixels. Generous on
  // purpose: selection grows a node by a quarter, and a gap of a pixel or two
  // reads as a collision anyway.
  gap = 10,
  padding = 0.86,
  baseRatio = 1.22,
} = {}) {
  const usableRadius = (Math.min(viewportWidth, viewportHeight) / 2) * padding;
  if (!extent || !usableRadius) return baseRatio;
  // Pixels per layout unit needed for two adjacent nodes to clear each other.
  const requiredPixelsPerUnit = (2 * maxNodeSize + gap) / minSeparation;
  const requiredRadius = extent * requiredPixelsPerUnit;
  if (requiredRadius <= usableRadius) return baseRatio;
  return baseRatio * (usableRadius / requiredRadius);
}

/**
 * Camera ratio + centre that frames a bounding box inside a viewport band
 * with breathing room on every side. Pure: every input explicit, so unit
 * tests own the math.
 *
 * The box is given in framed/camera units (the space camera x/y live in).
 * labelUnits expand it on every side before fitting, because label text
 * runs past node rims and a node-only fit clips names at the edges.
 *
 * Larger ratio = zoomed out (more visible). The returned ratio is the
 * SMALLEST zoom-out that still contains the box: the constellation is
 * maximized while keeping `margin` of every side clear. The caller picks
 * the centre from the returned x/y (the expanded box's centre).
 *
 * Returns null for degenerate input (empty box, no available space, bad
 * numbers) so the caller can fall back to its framed-centre fit state.
 */
/**
 * Aspect stretch for portrait skies (Aaron, 2026-12-21): the layout is
 * framed square, so on a phone the constellation occupied a thin band
 * mid-screen with huge empty sky above/below. Stretching positions
 * vertically around their centroid (cap 1.45) lets it fill the frame
 * between title and floater. Mutates the Map in place; returns factor.
 */
/**
 * Corner-to-corner portrait stretch factor (Aaron, 2026-12-22): wide,
 * sparse constellations (Unleashed/Nihilist) rendered as a thin band
 * mid-screen with labels clipping the edges and empty sky above/below.
 * Factor grows as the layout gets wider relative to the portrait frame:
 * square layout ~1.34x, wide band (h/w 0.25) capped 2.6x, tall layout
 * barely stretched. Square-root keeps dense views from distorting.
 */
export function portraitStretchFactor({ minX, minY, maxX, maxY, availW, availH } = {}) {
  const bw = maxX - minX, bh = maxY - minY;
  if (!(bw > 0) || !(bh > 0) || !(availW > 0) || !(availH > 0)) return 1;
  const target = availH / availW;
  const aspect = Math.max(bh / bw, 0.05);
  return Math.min(2.6, Math.max(1, Math.sqrt(target / aspect)));
}

/**
 * Rotate a wide layout 90° around its centroid (Aaron, 2026-12-22):
 * a wide constellation on a portrait phone can never fill the frame
 * corner-to-corner with its long axis horizontal -- it sits as a thin
 * band in empty sky. Turning the long axis vertical lets it breathe
 * top-to-bottom while labels fit side-to-side. Mutates in place.
 */
export function rotatePositions90(positions) {
  if (!positions) return false;
  let cx = 0, cy = 0, n = 0;
  positions.forEach(pt => {
    if (pt && Number.isFinite(pt.x) && Number.isFinite(pt.y)) { cx += pt.x; cy += pt.y; n++; }
  });
  if (!n) return false;
  cx /= n; cy /= n;
  positions.forEach(pt => {
    if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
    const dx = pt.x - cx, dy = pt.y - cy;
    pt.x = cx - dy;
    pt.y = cy + dx;
  });
  return true;
}

/**
 * Corner-to-corner landscape stretch factor (Aaron, 2026-12-22): the
 * desktop mirror of portraitStretchFactor. A square/dense layout fitted
 * into a wide window is height-bound and sits compressed mid-screen with
 * empty sky left/right. Stretching X by sqrt(target/aspect) spreads it
 * toward the corners; an already-wide sparse layout (Stratovarius) gets
 * factor 1 and renders as before. Cap 1.7 keeps dense views honest.
 */
export function landscapeStretchFactor({ minX, minY, maxX, maxY, availW, availH } = {}) {
  const bw = maxX - minX, bh = maxY - minY;
  if (!(bw > 0) || !(bh > 0) || !(availW > 0) || !(availH > 0)) return 1;
  const target = availW / availH;
  if (target <= 1.15) return 1;
  const aspect = Math.max(bw / bh, 0.05);
  return Math.min(1.7, Math.max(1, Math.sqrt(target / aspect)));
}

export function stretchPositionsX(positions, factor) {
  if (!positions || !(factor > 1)) return 1;
  let cx = 0, n = 0;
  positions.forEach(pt => { if (pt && Number.isFinite(pt.x)) { cx += pt.x; n++; } });
  if (!n) return 1;
  cx /= n;
  positions.forEach(pt => { if (pt && Number.isFinite(pt.x)) pt.x = cx + (pt.x - cx) * factor; });
  return factor;
}

export function stretchPositionsY(positions, factor) {
  if (!positions || !(factor > 1)) return 1;
  let cy = 0, n = 0;
  positions.forEach(pt => { if (pt && Number.isFinite(pt.y)) { cy += pt.y; n++; } });
  if (!n) return 1;
  cy /= n;
  positions.forEach(pt => { if (pt && Number.isFinite(pt.y)) pt.y = cy + (pt.y - cy) * factor; });
  return factor;
}

export function landingFit({
  minX, minY, maxX, maxY,
  labelUnitsX = 0, labelUnitsY = 0,
  perPixelX, perPixelY,
  currentRatio,
  availW, availH,
  margin = 0.10,
} = {}) {
  const bx0 = minX - labelUnitsX;
  const bx1 = maxX + labelUnitsX;
  const by0 = minY - labelUnitsY;
  const by1 = maxY + labelUnitsY;
  const bw = bx1 - bx0;
  const bh = by1 - by0;
  const aw = availW * (1 - 2 * margin);
  const ah = availH * (1 - 2 * margin);
  if (!(bw > 0) || !(bh > 0) || !(aw > 0) || !(ah > 0)) return null;
  if (![perPixelX, perPixelY, currentRatio].every(v => Number.isFinite(v) && v > 0)) return null;
  // Screen span of the box at ratio R: span = units * currentRatio / (perPixel * R).
  // Set span = available -> R = units * currentRatio / (perPixel * available).
  const rw = (bw * currentRatio) / (perPixelX * aw);
  const rh = (bh * currentRatio) / (perPixelY * ah);
  const ratio = Math.max(rw, rh);
  if (!Number.isFinite(ratio) || !(ratio > 0)) return null;
  return { x: (bx0 + bx1) / 2, y: (by0 + by1) / 2, ratio };
}

/**
 * Shrinks node radii as the visible count grows, so expanded views stay
 * legible instead of turning into overlapping blobs. Square-root scaling
 * because spacing shrinks roughly with the square root of the node count when
 * the camera frames a disc-shaped layout. Floored so nodes never become
 * untappable on a phone.
 */
export function densitySizeScale(visibleCount, baseline = NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES) {
  if (!visibleCount || visibleCount <= baseline) return 1;
  // Floor raised from 0.45 once framingRatio took over responsibility for
  // legibility: nodes should stay tappable, and the camera should zoom instead.
  return Math.max(0.6, Math.min(1, Math.sqrt(baseline / visibleCount)));
}

/**
 * The size multiplier actually used by the renderer: the stricter of the
 * density and viewport constraints, because either one alone can be the thing
 * that would make nodes touch.
 */
export function nodeSizeScale({ visibleCount = 0, ...viewport } = {}) {
  return Math.min(densitySizeScale(visibleCount), viewportSizeScale(viewport));
}

/**
 * Label visibility settings for a view of this size.
 *
 * Sigma hides a label when its node is drawn smaller than
 * labelRenderedSizeThreshold, which silently hid every moon and asteroid --
 * names appeared only on click. In a capped local view we WANT every name, so
 * the threshold follows the smallest node actually drawn, and label density is
 * relaxed for small views and tightened for crowded ones (where Sigma's own
 * overlap culling should do the thinning).
 */
export function labelSettings({ visibleCount = 0, smallestNodeSize = 4 } = {}) {
  const crowded = visibleCount > NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES;
  return {
    // Always show labels (2026-10-12): the size threshold was hiding touring
    // node labels at default zoom. Overlap culling handles clutter.
    labelRenderedSizeThreshold: 0,
    // Sigma's grid culling is deliberately switched off (a very high density
    // allowance). It thins labels by grid cell, which cannot prevent collisions
    // across cell boundaries and hid names that had room -- exactly the "a
    // couple of names are missing" report. The renderer's updateLabelBlocking()
    // owns the decision instead: it measures every label box and drops only the
    // ones that would actually overlap chrome or a bigger node's name.
    labelDensity: 1000,
    labelGridCellSize: crowded ? 90 : 55,
  };
}

/**
 * Outward label geometry (Sigma outward labels, 2026-11-07).
 *
 * One shared helper for a label's box, so the three places that need it —
 * updateLabelBlocking() measuring, the custom labelRenderer drawing, and
 * drawHover() placing its plate — can never drift apart. Two code paths that
 * can drift is exactly how the Van Halen cull and the footer-overprint bugs
 * happened; this collapses them into one function.
 *
 * Side is outward from the hub (the view anchor): a node left of the hub's
 * display x gets its label on the left, everything else on the right. A
 * missing hub reads right, the pre-outward behaviour; the anchor itself
 * carries an explicit labelSide from anchorLabelSide() below. Left/right only, node always at
 * one end of its label: a right label starts at node.x + nodeSize + 3, a left
 * label ends at node.x - nodeSize - 3. Baseline and vertical extent match
 * Sigma's default draw (y + labelSize/3, ascent 0.78, descent 0.24).
 *
 * Coordinates are viewport/display coordinates (the space Sigma draws in),
 * NOT graph coordinates. `measureText` is injected so the helper stays pure
 * and unit-testable: pass a canvas context's measureText in production.
 */
/**
 * Which side the ANCHOR's own label sits on (anchor-label-v1).
 *
 * The anchor ties with the hub (it IS the hub), and ties read right -- fine
 * when its constellation spreads both ways, wrong when every direct
 * neighbour sits to its right: the name then prints over its own threads
 * (Ty Tabor anchored, King's X and everyone else to his right, Aaron
 * 2026-12-12: "Ty should be on the left side of his node").
 *
 * One narrow rule: all direct neighbours strictly right -> label LEFT.
 * Everything else keeps the pre-existing right -- all-left (the label
 * already points away), both sides, a neighbour exactly on the anchor's x,
 * and the orphan singleton with no neighbours at all. Label side only; no
 * node moves, so the layout lock is untouched.
 */
export function anchorLabelSide({ anchorX, neighborXs = [] } = {}) {
  const xs = (Array.isArray(neighborXs) ? neighborXs : []).filter(Number.isFinite);
  if (!Number.isFinite(anchorX) || !xs.length) return 'right';
  return xs.every(x => x > anchorX) ? 'left' : 'right';
}

export function outwardLabelBox({ x, y, nodeSize, label, hubX, labelSize, measureText, labelSide, labelOffsetY = 0 }) {
  // labelSide is the shared placement decision (chooseLabelPlacement, with
  // anchorLabelSide as its preferred side for the anchor), passed by the
  // canvas draw, hover plate, blocker and hit test alike; unset reads
  // outward from the hub as before. labelOffsetY is that same decision's
  // vertical dodge when both sides at node height have a thread through
  // them. One box, every consumer, so measure/draw/click cannot drift.
  const side = labelSide === 'left' || labelSide === 'right'
    ? labelSide
    : hubX !== null && hubX !== undefined && x < hubX ? 'left' : 'right';
  const textWidth = measureText(label).width;
  const baseline = y + (Number(labelOffsetY) || 0) + labelSize / 3;
  const top = baseline - labelSize * 0.78;
  const bottom = baseline + labelSize * 0.24;
  if (side === 'left') {
    const right = x - nodeSize - 3;
    return { left: right - textWidth, right, top, bottom, side, baseline };
  }
  const left = x + nodeSize + 3;
  return { left, right: left + textWidth, top, bottom, side, baseline };
}

/**
 * Does a straight thread segment pass through a label box? Liang-Barsky
 * clipping against the box expanded by `pad` px, so a thread grazing the
 * text edge counts as through it. Pure; viewport coordinates.
 */
export function segmentIntersectsBox(segment, box, pad = 2) {
  if (!segment || !box) return false;
  const x1 = Number(segment.x1), y1 = Number(segment.y1);
  const x2 = Number(segment.x2), y2 = Number(segment.y2);
  if (![x1, y1, x2, y2].every(Number.isFinite)) return false;
  const left = box.left - pad, right = box.right + pad;
  const top = box.top - pad, bottom = box.bottom + pad;
  const dx = x2 - x1, dy = y2 - y1;
  let t0 = 0, t1 = 1;
  const clip = (p, q) => {
    if (p === 0) return q >= 0;
    const r = q / p;
    if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; }
    else { if (r < t0) return false; if (r < t1) t1 = r; }
    return true;
  };
  return clip(-dx, x1 - left) && clip(dx, right - x1) &&
    clip(-dy, y1 - top) && clip(dy, bottom - y1) && t0 <= t1;
}

/**
 * Label placement that keeps threads off the text (Aaron, 2026-12-19:
 * "band names are on the left and a thread goes right through them").
 *
 * Candidates, in preference order: preferred side at node height, other
 * side at node height, then preferred/other side dodged one, then two
 * lines up/down (Strapping Young Lad 3deg, Aaron 2026-12-26: 80 nodes,
 * 16 labels culled -- one line of dodge was not enough room in the fan).
 * Each candidate is scored by overlap with already placed label boxes
 * and other nodes' discs (weighted heaviest: an overlapped label is
 * culled by the blocker and the name is GONE, while a thread through
 * text is merely ugly), then thread segments through its box, then its
 * preference rank. The old thread-heaviest score chose thread-free
 * spots on top of placed labels and let the blocker delete the name.
 * Lowest score wins; ties
 * keep the earlier (more outward, less dodged) candidate, so a label with
 * no thread through it never moves from today's outward spot. Label-only:
 * no node moves, so the 1-2 degree layout lock is untouched.
 *
 * `segments` are viewport-space thread endpoints; `placedBoxes` are label
 * boxes already chosen for bigger nodes. Returns { side, offsetY, box,
 * threadHits }.
 */
export function chooseLabelPlacement({
  x, y, nodeSize, label, hubX, labelSize, measureText, preferredSide,
  segments = [], placedBoxes = [], viewport = null, nodes = [],
} = {}) {
  const preferred = preferredSide === 'left' || preferredSide === 'right'
    ? preferredSide
    : hubX !== null && hubX !== undefined && x < hubX ? 'left' : 'right';
  const other = preferred === 'left' ? 'right' : 'left';
  const dodge = labelSize + 5;
  const candidates = [
    { side: preferred, offsetY: 0 },
    { side: other, offsetY: 0 },
    { side: preferred, offsetY: -dodge },
    { side: preferred, offsetY: dodge },
    { side: other, offsetY: -dodge },
    { side: other, offsetY: dodge },
    { side: preferred, offsetY: -2 * dodge },
    { side: preferred, offsetY: 2 * dodge },
    { side: other, offsetY: -2 * dodge },
    { side: other, offsetY: 2 * dodge },
  ];
  const overlapArea = (a, b) => {
    const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
    const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
    return w > 0 && h > 0 ? w * h : 0;
  };
  let best = null;
  candidates.forEach((candidate, rank) => {
    const box = outwardLabelBox({
      x, y, nodeSize, label, hubX, labelSize, measureText,
      labelSide: candidate.side, labelOffsetY: candidate.offsetY,
    });
    let threadHits = 0;
    for (const segment of segments) {
      if (segmentIntersectsBox(segment, box)) threadHits += 1;
    }
    let overlap = 0;
    for (const placed of placedBoxes) overlap += overlapArea(box, placed);
    // Other nodes' discs under the text (the label's own node sits at
    // x,y and is excluded by position): a name printed across a node
    // reads as that node's name.
    let nodeHits = 0;
    for (const node of nodes) {
      if (Math.abs(node.x - x) < 0.01 && Math.abs(node.y - y) < 0.01) continue;
      const cx = Math.max(box.left, Math.min(node.x, box.right));
      const cy = Math.max(box.top, Math.min(node.y, box.bottom));
      if (Math.hypot(node.x - cx, node.y - cy) < (node.r || 0)) nodeHits += 1;
    }
    // Off-screen text is the worst outcome (Aaron, 2026-12-23: Tarja
    // Turunen / Matthias Landes clipped at the left edge). A label that
    // would run past the viewport flips inside even across a thread;
    // overflow pixels outweigh thread hits so the flip always wins.
    let overflow = 0;
    if (viewport && viewport.width > 0 && viewport.height > 0) {
      overflow = Math.max(0, -box.left) + Math.max(0, box.right - viewport.width)
        + Math.max(0, -box.top) + Math.max(0, box.bottom - viewport.height);
    }
    const score = overflow * 10000000 + overlap * 100 + nodeHits * 500 + threadHits * 10 + rank;
    if (!best || score < best.score) {
      best = { ...candidate, box, threadHits, nodeHits, overflow, score };
    }
  });
  const { score, ...placement } = best;
  return placement;
}

/**
 * Band-to-band degrees for the Six Degrees feature.
 *
 * The stored path alternates Band -> Member -> Band, so the user-facing
 * degree count is the number of *shared members* along it, i.e. half the
 * edge count. "Band A -> Aaron McRae -> Band B" is 1 degree, matching the
 * Kevin Bacon game. A person-to-person or mixed path falls back to counting
 * membership hops.
 */
export function pathToUserFacingDegrees(path = []) {
  if (!Array.isArray(path) || path.length < 2) return 0;
  return Math.ceil((path.length - 1) / 2);
}
