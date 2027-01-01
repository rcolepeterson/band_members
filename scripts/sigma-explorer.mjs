// ---------------------------------------------------------------------------
// Sigma.js neighborhood explorer — browser renderer (issue #80).
//
// This is the Sigma/WebGL rendering path for the band tree. It is OFF by
// default: the page keeps shipping the SVG renderer until this one reaches
// interaction and performance parity. Opt in with ?renderer=sigma
// (see rendererFromSearch / DEFAULT_RENDERER in neighborhood-helpers.mjs).
//
// What it renders: a capped local neighborhood, not the whole tree.
//   - Home/direct visits anchor on Aaron McRae, drawn as a silver ringed
//     star ("you are here").
//   - A shared/deep link (?band=, ?member=, ?node=) overrides that anchor.
//   - Breadth-first traversal outward until the visible-node budget is hit
//     (~60 opening, 100 expanded), with the unrendered frontier surfaced as
//     an explicit "Expand this constellation" action so nobody mistakes the
//     opening view for the entire universe.
//   - Layout is the deterministic radial layout from neighborhood-helpers:
//     no force simulation on load, identical coordinates for everybody who
//     opens the same link.
//
// Edges are drawn STRAIGHT, like the lines between stars in a constellation.
// Curved edges were tried and rejected: bowed threads pile up and fight each
// other wherever several cross. That puts the whole burden of keeping threads
// off unrelated nodes on the layout solver (see relaxLayout), which is where it
// belongs anyway.
//
// Interaction contract carried over from the SVG renderer (do not regress):
//   - Click a band   -> electric blue (#27b8ff) glow on its members + edges.
//   - Click a member -> amber/gold (#ffb454) glow on their bands + edges.
//   - Click empty space -> clear the selection.
//   - Pan (drag), zoom (wheel/pinch), tap to select. 2.5D only: NO camera
//     rotation, NO orbit, NO CAD-style pilot mode. Depth comes from scale,
//     glow, halo and fog, not from a third axis.
//
// Deps come from the CDN as ES modules via the import map in index.html,
// mirroring how the page already loads d3 from a CDN script tag; package.json
// pins the same versions so the test suite and the browser agree.
// ---------------------------------------------------------------------------

import Graph from 'graphology';
import Sigma, { createNodeBorderProgram } from 'sigma';

import {
  rendererFromSearch,
  resolveAnchor,
  getNeighborhood,
  getConnectedComponents,
  buildAdjacency,
  radialLayout,
  classifyNode,
  toGraphologyGraph,
  canRenderEdge,
  nodeLabel,
  displayNameForId,
  PERSON_ID_SUFFIX,
  NEIGHBORHOOD_BUDGET,
  NODE_KINDS,
  NODE_TYPES,
  nodeTypeForRole,
  MEMBERSHIP_ROLES,
  roleForNode,
  roleFromMembership,
  HOME_STAR_STYLE,
  linkEndpoints,
  normalizeAnchorKey,
  nodeSizeScale,
  layoutExtent,
  labelSettings,
  outwardLabelBox,
  chooseLabelPlacement,
  anchorLabelSide,
  landingFit,
  stretchPositionsY,
  stretchPositionsX,
  portraitStretchFactor,
  landscapeStretchFactor,
  rotatePositions90,
  hubGroupButtonLabel,
} from './neighborhood-helpers.mjs';
import { polygonLayout, declutterLabels } from './polygon-layout.mjs';
import { soundOn, setSound, playTone as sdrTone, armSavedSound } from './sdr-sound.mjs';
import {
  POWER_USER_SATELLITES,
  POWER_USER_SATELLITE_DISPLAY_PX,
  POWER_USER_SATELLITE_OFFSET_PX,
  satelliteForAnchor,
  satelliteScreenPosition,
  clampSatelliteLabelX,
  contributionCardRows,
  jwstIconSvg,
} from './power-user-satellite.mjs';
import { POWER_USER_CONTRIBUTIONS_BY_SATELLITE } from './power-user-contributions.mjs';
import {
  normalizeSearchKey,
  exactSearchMatches,
  searchResultLabels,
  exactPlaceMatchForNode,
  interleavePlaceMatches,
} from './search-picker.mjs';
import {
  THINKING_TIMING,
  createThinkingController,
  mountTwinkleStars,
} from './twinkle-thinking.mjs';

// ---------------------------------------------------------------------------
// GOVERNOR SECTION START — client governor layer (?governor=1).
//
// The governor is a LAYER, not a rewrite: with the flag off, every function
// below is inert and the full-corpus path runs exactly as before. With the
// flag on, the page never downloads /api/bands; it fetches one server-computed
// view at a time (/api/graph-view) plus names (/api/graph-search), single
// cards (/api/graph-card) and the group list (/api/graph-groups).
//
// The helpers in this section are deliberately self-contained (no module
// state, no DOM, no imports beyond literals): tests/graph-governor-client.
// test.mjs extracts this section and executes it in Node, because this
// module's sigma/graphology imports cannot run under node --test.
//
// GOVERNOR SECTION START / END markers delimit exactly that testable block.
// ---------------------------------------------------------------------------
// GOVERNOR-SECTION-START

// The governor is OFF by default. ONE-LINE FLIP: change GOVERNOR_DEFAULT to
// true to make governor the default after Aaron's verification.
export const GOVERNOR_DEFAULT = true;

// ?governor=1 (or =true) enables governor mode. =0, =false, absent, or any
// other value disables it — except that an absent value follows
// GOVERNOR_DEFAULT, so flipping the default flips the no-flag behaviour too.
export function governorFromSearch(search = '', defaultOn = GOVERNOR_DEFAULT) {
  const raw = String(search || '');
  const query = raw.startsWith('?') ? raw.slice(1) : raw;
  let value = null;
  try {
    value = new URLSearchParams(query).get('governor');
  } catch (e) {
    return false;
  }
  if (value == null) return Boolean(defaultOn);
  const normalized = String(value).trim().toLowerCase();
  if (normalized === '1' || normalized === 'true') return true;
  return false;
}

// Landing anchor for governor boot, mirroring resolveAnchor's parameter
// order (node, band, member, person, anchor). The page cannot know a node's
// type before its first fetch, so the hop count comes from the parameter
// that named it: ?band= opens at 1 hop (band + members only, matching
// initialHopsForAnchor for a band); every other form opens at 2 hops (the
// member default, and the default anchor Aaron McRae is a member). A
// ?node=/?anchor= link to a band therefore opens one degree wider than the
// local path would; the module corrects later navigation from the view's
// own anchor type.
export function governorLandingParams(search = '') {
  const raw = String(search || '');
  const query = raw.startsWith('?') ? raw.slice(1) : raw;
  let params = null;
  try {
    params = new URLSearchParams(query);
  } catch (e) {
    params = null;
  }
  const order = ['node', 'band', 'member', 'person', 'anchor'];
  if (params) {
    for (const param of order) {
      const value = params.get(param);
      if (value && String(value).trim()) {
        return { anchor: String(value).trim(), hops: param === 'band' ? 1 : 2, param };
      }
    }
  }
  return { anchor: 'Aaron McRae', hops: 2, param: null };
}

export function governorViewUrl(anchorId, hops, maxNodes, satelliteCap = 7) {
  return `/api/graph-view?anchor=${encodeURIComponent(anchorId)}` +
    `&hops=${encodeURIComponent(hops)}&maxNodes=${encodeURIComponent(maxNodes)}` +
    `&satelliteCap=${encodeURIComponent(satelliteCap)}`;
}

export function governorSearchUrl(query, limit = 20) {
  return `/api/graph-search?q=${encodeURIComponent(query)}&limit=${encodeURIComponent(limit)}`;
}

export function governorCardUrl(type, id) {
  return `/api/graph-card?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`;
}

export function governorGroupsUrl() {
  return '/api/graph-groups';
}

// Expand parameter derivation, mirroring expand() exactly: one more degree
// AND a bigger budget, each capped, so expanding stays a series of readable
// steps rather than an escape hatch to the whole corpus.
export function governorExpandParams({
  maxHops,
  maxNodes,
  expandMaxHops = 6,
  expandMaxNodes = 400,
  openingMaxNodes = 60,
} = {}) {
  const nextHops = Math.min(maxHops + 1, expandMaxHops);
  const nextNodes = Math.min(maxNodes + openingMaxNodes, expandMaxNodes);
  return { nextHops, nextNodes, changed: nextHops !== maxHops || nextNodes !== maxNodes };
}

// Island detection, shared by both render modes. A band is an island when
// the view centred on it IS its whole connected component and that component
// holds no second band -- every member belongs to this band alone, so Expand
// has nothing to find at any depth (Walk the Moon: 4 members, none in any
// other band, component = 5 nodes). The frontier is the proof: it lists the
// component's nodes just beyond the current view, so an empty frontier with
// no truncation means the component is fully on screen and the band count
// in the view is the band count in the component. Anything short of that
// proof -- a musician anchor, a frontier still holding nodes, a truncated
// view -- is NOT called an island, because it might stop being one on the
// next Expand.
export function isIslandView({ anchorType, nodes, frontier, truncated } = {}) {
  if (anchorType !== 'band') return false;
  if (!Array.isArray(nodes) || !Array.isArray(frontier)) return false;
  if (truncated) return false;
  if (frontier.length !== 0) return false;
  let bands = 0;
  for (const node of nodes) {
    if (node && node.type === 'band') bands += 1;
  }
  return bands === 1;
}

// footer-home-v1 (Aaron, 2026-12-12): Expand keeps its home in every
// state. A frontier (or a truncated view, where a bigger budget may yet
// find more) means the button does its normal job and this returns null.
// Only a proven-complete view gets a message: one band or none is an
// island whoever the anchor is -- person-Dope standing in NSG is the same
// dead end as NSG itself -- and a multi-band component already fully on
// screen gets the Counts panel's existing sentence. isIslandView above
// stays band-only on purpose: it also drives the band card note and the
// Add-it edit flow, which are band moves.
export const ISLAND_COPY = 'An island in the universe — no threads to other bands yet. This is the whole constellation.';
export const EXPAND_COMPLETE_COPY = 'Every connection in this region is on screen';
export function expandHomeMessage({ anchorType, nodes, frontier, truncated } = {}) {
  if (anchorType !== 'band' && anchorType !== 'person') return null;
  if (!Array.isArray(nodes) || !nodes.length || !Array.isArray(frontier)) return null;
  if (truncated || frontier.length !== 0) return null;
  const bands = nodes.filter(node => node && node.type === 'band').length;
  return bands <= 1
    ? { kind: 'island', text: ISLAND_COPY }
    : { kind: 'complete', text: EXPAND_COMPLETE_COPY };
}

// Other-groups math for governor mode, where the client never sees the full
// corpus. The groups endpoint returns ALL groups including the current one,
// so the client finds the current group and treats the rest as "other".
//
// Current-group rule, in order: (1) the group whose anchorId is the current
// anchor; (2) the group whose anchorId is one of the view's node ids;
// (3) the group whose anchorId is the view's own anchor. If none matches,
// the view payload's currentComponentNodeCount (when the server supplies
// it) still pins the other-count as totalNodes minus that count, with all
// listed groups treated as other. If neither is available the row is hidden
// (showRow false) rather than showing a wrong count — a capped view may
// legitimately not contain the group's representative node.
//
// Tour order is the groups endpoint's own order (nodeCount desc, anchorId
// asc): the next group is the first other group not yet visited this tour;
// once every other group has been visited the tour restarts (restarted
// true) instead of going quiet.
export function governorOtherGroups({
  totalNodes,
  groups = [],
  viewNodeIds = [],
  currentAnchorId = null,
  viewAnchorId = null,
  currentComponentNodeCount = null,
  visitedAnchorIds = [],
} = {}) {
  const list = Array.isArray(groups) ? groups : [];
  const inView = new Set(viewNodeIds);
  const visited = new Set(visitedAnchorIds);
  const matched =
    list.find(group => group && group.anchorId === currentAnchorId) ||
    list.find(group => group && inView.has(group.anchorId)) ||
    (viewAnchorId ? list.find(group => group && group.anchorId === viewAnchorId) : undefined) ||
    null;
  const others = matched ? list.filter(group => group !== matched) : list.slice();
  // ORPHAN-ANCHOR (2026-12-12): node counts come from the VIEW, never from
  // summing the groups list. /api/graph-groups counts database rows; a view
  // counts display nodes, and same-name rows that merge into one display
  // node make the row sum larger -- summing it would print more "more
  // nodes" than the Counts total it sits under. The server's component
  // count is in display nodes, so it wins when present; the matched
  // group's own count is only the fallback. Matching still decides which
  // group is current, so the group count excludes it.
  const currentCount = currentComponentNodeCount != null
    ? currentComponentNodeCount
    : (matched ? matched.nodeCount : null);
  const showRow = Boolean(matched || currentCount != null);
  const otherNodeCount = currentCount != null && totalNodes != null && Number.isFinite(Number(totalNodes))
    ? totalNodes - currentCount
    : others.reduce((sum, group) => sum + (Number(group.nodeCount) || 0), 0);
  let unvisited = others.filter(group => group && !visited.has(group.anchorId));
  let restarted = false;
  if (showRow && !unvisited.length && others.length) {
    restarted = true;
    unvisited = others;
  }
  return {
    current: matched,
    others,
    otherNodeCount,
    otherGroupCount: others.length,
    showRow,
    restarted,
    nextAnchorId: showRow && unvisited.length ? unvisited[0].anchorId : null,
  };
}

// Chrome counts fragment for a governor view: the view's node count against
// the SERVER's totalNodes — never the view length as the total, which would
// claim the visible constellation is the whole universe.
export function governorChromeText({ viewNodeCount, totalNodes, hops }) {
  return `${viewNodeCount} of ${totalNodes} nodes in view, ` +
    `${hops} ${hops === 1 ? 'degree' : 'degrees'} out`;
}

// Payload-bound assertion: a governor view carries only its own nodes,
// links, positions, depths and frontier — never corpus fields. This tests
// the SHAPE the client accepts, not a live server.
export function governorViewPayloadOk(view) {
  if (!view || typeof view !== 'object') return false;
  // An anchor view always contains at least the anchor itself; an empty
  // node list is the server's unknown-anchor shape, which the endpoint
  // maps to 404 — it must never render as an empty constellation.
  if (!Array.isArray(view.nodes) || !view.nodes.length) return false;
  if (!Array.isArray(view.links)) return false;
  if (!Array.isArray(view.frontier)) return false;
  if (typeof view.positions !== 'object' || view.positions == null) return false;
  if (typeof view.depths !== 'object' || view.depths == null) return false;
  if (typeof view.anchor !== 'string' || !view.anchor) return false;
  if (!Number.isFinite(Number(view.totalNodes))) return false;
  // Corpus fields must never ride along with a view payload.
  if ('bands' in view || 'allNodes' in view || 'master' in view || 'corpus' in view) return false;
  return true;
}

// Endpoint failure taxonomy for governor mode. There is no local corpus to
// fall back to, so every failure class lands in the same non-blocking retry
// state — never a blank or broken graph, never a silent wrong corpus.
export function governorFailureKind(status) {
  if (status === 202) return 'computing';
  if (status === 404) return 'not-found';
  return 'retry';
}

export function governorRetryMessage(kind) {
  if (kind === 'not-found') return 'Not in the graph yet — tap to retry.';
  return 'Constellation loading — tap to retry.';
}

// View-fetch wait budget (Aaron, 2026-12-26: max 5s load; SYL degree tap
// sat behind an 8s abort while the pill already claimed the wider view).
// One attempt gets at most 4.5s; the ONLY automatic second attempt is a
// poll after the server explicitly answered 202 {status:'computing'}
// (giant view, background worker running) -- a slow or timed-out compute
// is never blindly retried, it lands in the retry state. The poll waits
// GOVERNOR_COMPUTING_POLL_DELAY_MS and then gets only whatever of the 5s
// total budget remains, so the visitor's whole wait stays <= 5s either
// way. governorViewAttemptTimeoutMs returns 0 when no budget remains.
export const GOVERNOR_VIEW_BUDGET_MS = 5000;
export const GOVERNOR_VIEW_FETCH_TIMEOUT_MS = 4500;
export const GOVERNOR_COMPUTING_POLL_DELAY_MS = 1200;
// A submitted search shares the same 5s budget as the view fetch it
// leads to (the deadline rides through governorOpenSearchResult), and
// the search hop itself is capped so it cannot starve the view fetch.
export const GOVERNOR_SEARCH_FETCH_TIMEOUT_MS = 2000;
export function governorViewAttemptTimeoutMs(elapsedMs) {
  const elapsed = Math.max(0, Number(elapsedMs) || 0);
  const remaining = GOVERNOR_VIEW_BUDGET_MS - elapsed;
  if (remaining <= 0) return 0;
  return Math.min(remaining, GOVERNOR_VIEW_FETCH_TIMEOUT_MS);
}

// PARITY FIX (governor-node-parity-v1): the kind a governor view node is
// drawn with. The silver ringed star belongs to ONE musician — the
// project's default anchor (Aaron McRae, homeStarId) — never to
// "wherever the camera happens to be". The server's classifyNode marks
// ANY anchor as 'home-star', so a governor view for Metallica arrived
// with kind 'home-star'; trusting it made the center render as a tiny
// white node with its label blanked by reduceNode, and the Aaron-only DOM
// overlay never labelled it. Legacy renderNeighborhood never had this
// bug: it overrides home-star to homeStarId only and otherwise calls
// classifyNode with no anchor, i.e. the natural kind.
//
// This helper restores exactly that rule in governor mode, and it is the
// primary guard: it works even against a stale cached view that still
// carries the old server home-star kind. A non-home-star server kind is
// kept as-is (it was computed against the full corpus); only a
// home-star kind for a non-home-star node, or a missing kind, falls
// back to the natural kind computed from the view's own links — the
// same computation classifyNode with anchorId null would give.
export function governorDrawKind({ nodeId, homeStarId, serverKind, node, links = [] } = {}) {
  if (nodeId && homeStarId && nodeId === homeStarId) return 'home-star';
  if (serverKind && serverKind !== 'home-star') return serverKind;
  const list = Array.isArray(links) ? links : [];
  const endpoint = (value) => (value && typeof value === 'object' ? value.id : value);
  if (node && node.type === 'band') {
    const degree = list.filter((link) => endpoint(link.source) === nodeId || endpoint(link.target) === nodeId).length;
    return degree === 0 ? 'asteroid' : 'solar-system';
  }
  const memberships = list.filter((link) => endpoint(link.target) === nodeId);
  if (!memberships.length) return 'asteroid';
  const bandCount = new Set(memberships.map((link) => endpoint(link.source))).size;
  if (bandCount > 1) return 'constellation';
  const moonRelations = ['touring', 'tour', 'session', 'live', 'guest', 'fill-in', 'fill in', 'substitute', 'temporary'];
  const everyShortTerm = memberships.every((link) => {
    const weight = Number(link.weight);
    if (Number.isFinite(weight) && weight >= 3) return true;
    return moonRelations.includes(String(link.relation || '').trim().toLowerCase());
  });
  if (everyShortTerm) return 'moon';
  return 'planet';
}

// Mobile bottom-nav (bottom-nav-mobile-v1, Aaron 2026-12-20): the degree
// segments set the horizon directly instead of Expand's one-step walk.
// Budget mirrors Expand's own steps from the opening view (+60 nodes per
// degree, capped at the Expand ceiling), so tapping 3° lands on the same
// budget three Expand presses would have reached. Degrees are clamped to
// the segment set the pill offers (1-4); production Expand itself still
// walks to 6, and a view already beyond 4 keeps its degree -- the pill
// simply shows 4° as the nearest segment (see updateMobileNav).
export function mobileDegreeBudget(degree) {
  const deg = Math.max(1, Math.min(4, Math.round(Number(degree) || 1)));
  return { degree: deg, maxNodes: Math.min(60 * deg, 400) };
}

// Anchor history for the mobile Back button: a stack of prior anchors.
// Pushing the anchor you are already on (Expand, hub-group cycle, a
// re-render) is a no-op, and the stack is capped so a long session does
// not grow it without bound. Returns a NEW stack; the caller owns it.
export function pushAnchorHistory(stack, previousAnchorId, nextAnchorId, cap = 50) {
  const list = Array.isArray(stack) ? stack.slice() : [];
  if (!previousAnchorId || !nextAnchorId || previousAnchorId === nextAnchorId) return list;
  if (list[list.length - 1] !== previousAnchorId) list.push(previousAnchorId);
  return list.slice(-Math.max(1, cap));
}

// GOVERNOR-SECTION-END

// ---------------------------------------------------------------------------
// Visual language
// ---------------------------------------------------------------------------

// Highlight hues are copied from the SVG renderer's CSS (.band-highlight /
// .member-highlight in index.html) so the two renderers cannot drift apart.
export const BAND_HIGHLIGHT_COLOR = '#27b8ff';   // electric blue
export const MEMBER_HIGHLIGHT_COLOR = '#ffb454'; // amber / gold

const KIND_STYLE = {
  [NODE_KINDS.HOME_STAR]: { color: HOME_STAR_STYLE.color, size: 22 },
  [NODE_KINDS.SOLAR_SYSTEM]: { color: '#8fe8f6', size: 13 },
  [NODE_KINDS.CONSTELLATION]: { color: '#c9b6ff', size: 10 },
  [NODE_KINDS.PLANET]: { color: '#9fb8cc', size: 7 },
  [NODE_KINDS.MOON]: { color: '#7d8ea0', size: 5 },
  [NODE_KINDS.ASTEROID]: { color: '#5c6472', size: 4 },
};

// Role colours. Hue carries the role because brightness does not: a founder and
// a plain member drawn in the same hue at different lightness are
// indistinguishable once they are intermixed around a band, which is how they
// actually appear. The reference point is the one distinction that already works
// in this app -- gold strings for members, blue strings for bands -- where the
// hue changes, not the weight.
//
// Nothing here is invented. Gold is the existing MEMBER_HIGHLIGHT_COLOR family,
// lavender is the existing constellation colour, slate is the existing moon
// colour, and bands keep their cyan so a person can never be mistaken for one.
//
// Size is deliberately NOT set here. `kind` owns size (how connected) and `role`
// owns colour (what they were); keeping the two axes on separate channels is the
// entire point, since a founder of one band and a founder of six should differ.
const ROLE_STYLE = {
  [MEMBERSHIP_ROLES.FOUNDER]: { color: '#ffc65c' },
  [MEMBERSHIP_ROLES.MEMBER]: { color: '#c9b6ff' },
  [MEMBERSHIP_ROLES.TOURING]: { color: '#7d8ea0' },
};

// Threads are NOT coloured by role.
//
// #119 coloured them per membership at rest, and that broke the one distinction
// the app already had: a thread glows gold when a MEMBER is clicked and electric
// blue when a BAND is clicked. Painting founder threads gold at rest gave gold
// two meanings at once -- "founding member" and "this is what you selected" --
// and a colour that means two things means neither.
//
// So every thread stays one quiet blue-grey until a click, and gold and blue
// belong to selection alone. Role lives on the NODES, where it has three hues of
// its own and competes with nothing.
//
// The role attribute is still carried on every edge. It costs nothing to keep, it
// is what a legend or a "show only founders" filter would read, and deriving it
// at render time later would mean plumbing weight through the view builder a
// second time.

// Node treatments: solid, ringed, hollow.
//
// The three shapes from the original design legend --
//
//   Founding band member   solid filled circle
//   Long time band member  ringed circle, dot in the centre
//   Short term / touring   hollow outline
//
// -- which were never built, because a border needs a WebGL node program and the
// vendored Sigma bundle exported none. @sigma/node-border is the official one and
// now rides inside that bundle (see scripts/vendor-libs.mjs).
//
// This is a SECOND channel on top of hue, not a replacement for it, and it earns
// its keep in exactly the case hue cannot cover: a click sets every highlighted
// node to one colour, so gold-means-founder disappears the moment gold also means
// selected. Shape survives that, because the border programs read the `color`
// attribute the highlight overwrites and keep their geometry regardless.
//
// Ring gaps are painted in the stage background (#04070b, the dark theme's
// --color-bg) rather than left transparent: these are opaque WebGL discs, and a
// "transparent" band would show the node's own fill through it and read as solid.
const STAGE_BG = '#04070b';

// Sizes are fractions of the node radius, drawn outside in.
const RINGED_PROGRAM = createNodeBorderProgram({
  borders: [
    // Outer ring in the node's colour.
    { color: { attribute: 'color' }, size: { value: 0.28 } },
    // Gap, so the ring reads as a ring and not a thick edge.
    { color: { value: STAGE_BG }, size: { value: 0.26 } },
    // Centre dot, the rest of the way in.
    { color: { attribute: 'color' }, size: { fill: true } },
  ],
});

const HOLLOW_PROGRAM = createNodeBorderProgram({
  borders: [
    // A thin outline and nothing else. Deliberately the lightest visual mass of
    // the three: a touring stint should recede next to a founder.
    { color: { attribute: 'color' }, size: { value: 0.3 } },
    { color: { value: STAGE_BG }, size: { fill: true } },
  ],
});

// Hover styling. Sigma's default hover draws a WHITE rounded plate behind the
// node and its label, which is jarring on a dark starfield and washes the label
// out. This is the same idea done in the theme's own colours: a dark plate so
// threads passing behind the text do not run through the letters, a thin cyan
// edge, and a soft glow on the node itself.
// Nearly opaque on purpose: the node's ordinary label is drawn UNDER this plate,
// and at 0.88 it ghosted through as a second set of letters.
const HOVER_PLATE_FILL = 'rgba(9,12,18,0.985)';
const HOVER_PLATE_EDGE = 'rgba(143,232,246,0.45)';
const HOVER_LABEL_COLOR = '#e8f6fa';
const HOVER_GLOW = 'rgba(143,232,246,0.30)';

/**
 * The secondary actions, as one quiet row of pills under the search field --
 * the shape of a fresh browser home page: wordmark, search, a row of shortcuts.
 *
 * Each carries a one-word label and a sentence explaining it, shown in a
 * popover on hover, on keyboard focus, and on tap. One word alone is not
 * self-explanatory ("Reset" resets WHAT?), and a title attribute is invisible
 * to touch, so the sentence is part of the control rather than a nicety.
 *
 * `target` names an existing control in index.html: these pills drive the
 * page's real buttons rather than reimplementing their behaviour, so the two
 * paths cannot drift apart. `action` names a Sigma-side function instead.
 */
const STAGE_ACTIONS = [
  {
    key: 'game',
    label: 'Game',
    detail: 'Play the Six Degrees game: connect two bands through shared members.',
    target: '#mobile-game-open-btn',
  },
  // Expand lives in the footer pill row only (graph-footer-pills-v1):
  // it is the main nav move, not a burger-menu icon.
  {
    key: 'reset',
    label: 'Reset',
    // Deliberately does not name the default anchor. Every visitor sees this
    // copy, and naming one person makes a shared tool read as somebody's
    // personal page.
    detail: 'Start over from the beginning, back to the view you opened with.',
    action: 'home',
  },
  {
    key: 'filter',
    label: 'Filter',
    detail: 'Narrow the tree to one scene, one genre, or the most recently added bands.',
    action: 'filters',
  },
  {
    key: 'add',
    label: 'Add',
    detail: 'Add a band and its line-up to the tree. Requires signing in.',
    target: '#add-band-btn',
  },
  {
    key: 'share',
    label: 'Share',
    detail: 'Copy a link to this exact view, or post it.',
    target: '#share-graph-btn',
  },
  {
    key: 'feedback',
    label: 'Feedback',
    detail: 'Tell us what is broken, missing or wrong. It reaches a person.',
    target: '#send-feedback-btn',
  },
];

// One icon per action, for the hamburger menu (redesign/mobile-
// hamburger-nav, now at every viewport): a stack of small circles has no
// room for a printed word, so the icon has to carry the meaning the label
// used to carry on the old desktop pill row. Each button still keeps the
// word too -- see ICON_LABEL_MARKUP below -- just visually hidden, so
// nothing about accessibility changes.
//
// Same stroke language as the sign-in/add-band icons already in index.html's
// (retired) hamburger sheet: 1.8px stroke, round caps/joins, 24x24 viewBox.
// "add" reuses that exact path for the same reason those two already shared
// one: it is the same plus-sign action wherever it appears.
const ACTION_ICON_PATHS = {
  expand: '<path d="M4 14v4a2 2 0 0 0 2 2h4M20 10V6a2 2 0 0 0-2-2h-4M4 10V6a2 2 0 0 1 2-2h4M20 14v4a2 2 0 0 1-2 2h-4"/>',
  reset: '<path d="M3 11a9 9 0 1 1 2.6 6.4"/><path d="M3 4v7h7"/>',
  filter: '<path d="M4 5h16l-6.5 7.5V19l-3 1.5v-8Z"/>',
  add: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  share: '<path d="M4 12v6a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-6"/><polyline points="16 7 12 3 8 7"/><line x1="12" y1="3" x2="12" y2="15"/>',
  feedback: '<path d="M21 15a2 2 0 0 1-2 2H8l-4 4V5a2 2 0 0 1 2-2h13a2 2 0 0 1 2 2Z"/>',
};

function actionIconSvg(key) {
  // The game icon is text (6*), not a stroke path, so it gets its own SVG
  // with a filled text element instead of the stroked path treatment.
  if (key === 'game') {
    return `<svg class="sigma-action-icon" width="18" height="18" viewBox="0 0 24 24" fill="currentColor" `
      + `aria-hidden="true"><text x="12" y="18.5" text-anchor="middle" font-size="19" font-weight="800">6*</text></svg>`;
  }
  const path = ACTION_ICON_PATHS[key];
  if (!path) return '';
  return `<svg class="sigma-action-icon" width="18" height="18" viewBox="0 0 24 24" fill="none" `
    + `stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" `
    + `aria-hidden="true">${path}</svg>`;
}

// Filter-as-you-type only kicks in at three characters: one or two match far
// too much of the corpus to be useful (a lone "h" once fanned hundreds of
// rows across the constellation).
const MIN_SUGGEST_CHARS = 3;
// Even at three characters some queries ("the") match a huge slice of the
// universe, so the typed dropdown shows a capped, ranked handful: prefix
// matches first, then substring matches, each alphabetical.
const MAX_TYPEAHEAD_SUGGESTIONS = 8;
// Diacritic-insensitive search: "husker du" must find "Hüsker Dü".
// NFD decomposes accented characters into base letter + combining marks;
// stripping the U+0300–U+036F mark range folds ü→u, é→e, ñ→n, etc.
function foldDiacritics(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

const SMALLEST_NODE_SIZE = Math.min(...Object.values(KIND_STYLE).map(style => style.size));
const LARGEST_NODE_SIZE = Math.max(...Object.values(KIND_STYLE).map(style => style.size));

const EDGE_COLOR = 'rgba(150,170,190,0.22)';
// Narrow viewports draw the same constellation heavier than desktop: a small
// view's sizeScale sits near 1 while a crowded desktop view sits near the 0.6
// floor, so identical nodes render nearly twice as large on a phone — and the
// camera fit compounds it. This factor pulls narrow views back to the thinner,
// mellower desktop feel (2026-10-24, Aaron). 0.65 lands a phone's gold band
// node at ~8.5px radius, matching a crowded desktop view, while staying above
// the smallest tappable sizes. Labels are untouched. The 540-wide capture
// browser counts as narrow, so post images lighten slightly too — Aaron sees
// that at approval time.
const MOBILE_WEIGHT_FACTOR = 0.65;
const MOBILE_EDGE_COLOR = 'rgba(150,170,190,0.07)'; // graph-home-v1: lighter mobile threads (Aaron)
const NARROW_VIEWPORT_PX = 720;
const DIM_LABEL_COLOR = 'rgba(150,163,178,0.75)';
// How much a selected node grows. Used both when drawing and when framing.
const HIGHLIGHT_GROWTH = 1.25;
// Dimmed nodes must be OPAQUE. A translucent fill let highlighted edges show
// straight through them, which read as two nodes overlapping (reported from
// the first preview) rather than as one dimmed node behind a gold thread.
const DIM_NODE_COLOR = '#4e5865';
const STAGE_ID = 'sigma-stage';
const TIP_ID = 'sigma-action-tip';
// Set on <body> while the Sigma renderer owns the screen, so the page's own
// toolbar, hero and stats badge can step aside for the minimal chrome. Removed
// again by destroy(), which matters because the flag is switchable at runtime.
const BODY_ACTIVE_CLASS = 'rbft-sigma-chrome';

const EXPLORE_COPY = 'You are viewing one region of a much larger music universe.';
// Shown while the view is centred on the home star, which is where every visitor
// who has not followed a shared link begins.
//
// Landing a stranger on one specific musician is only charming if they are told
// why -- the Tom-from-Myspace trick works because Tom introduced himself. Without
// this, the opening view reads as "here is a person you have never heard of".
// First person, because it is his site and his node. The name comes from the
// home star rather than being written in, so changing the default anchor cannot
// leave the copy claiming to be someone else.
//
// The last sentence names Travel. Travel is the primary way to move through this
// graph -- clicking a node re-centres the view on it -- and until now no copy
// anywhere said so. The opening story pointed only at the search field, which
// teaches a visitor exactly one way in and leaves the other 3,000 nodes looking
// like decoration. "Click any band or musician" matches the phrasing the legacy
// selection panel already uses, so the site says it one way.
const introCopy = (name) => {
  const first = String(name || '').trim().split(/\s+/)[0] || 'I';
  return `<strong class="sigma-intro__hello">Hey, I&rsquo;m ${escapeHtml(first)}.</strong> `
    + `I built this site &mdash; you&rsquo;re starting on my node. `
    + `Search for a band or artist above to find your place in the band universe. `
    + `Click any band or musician to travel there.`;
};

// Base camera ratio for a freshly framed view. Comfortably above 1 because Sigma
// frames NODES, and a node's label extends well past it -- at 1.0 every name
// near the edge was cut off, and at 1.22 the longest ones still were.
// framingRatio() reduces this (zooms in) when fitting the whole view would push
// nodes into each other.
const FRAMED_RATIO = 1.5;

// ---------------------------------------------------------------------------
// Stage chrome
// ---------------------------------------------------------------------------

const STAGE_CSS = `
#${STAGE_ID}{position:absolute;inset:0;overflow:hidden}
#${STAGE_ID}[hidden]{display:none}
#${STAGE_ID} .sigma-canvas-host{position:absolute;inset:0;touch-action:none}
/* Parallax starfield: the 2.5D depth cue that replaces literal 3D. Two
   static radial-gradient layers at different scales read as near and far
   stars; the camera-driven translate in updateParallax() separates them. */
#${STAGE_ID} .sigma-starfield{position:absolute;inset:-15%;pointer-events:none;
  background-image:
    radial-gradient(1.5px 1.5px at 20% 30%, rgba(255,255,255,0.55) 50%, transparent 51%),
    radial-gradient(1px 1px at 70% 20%, rgba(255,255,255,0.4) 50%, transparent 51%),
    radial-gradient(1px 1px at 45% 75%, rgba(255,255,255,0.35) 50%, transparent 51%),
    radial-gradient(2px 2px at 85% 60%, rgba(255,255,255,0.3) 50%, transparent 51%);
  background-size:340px 340px,220px 220px,180px 180px,420px 420px;
  will-change:transform}
/* TWINKLING-STARS THINKING (Aaron, 2026-12-12): a fetch that outlasts the
   300ms beat fades the whole old constellation out over 350ms -- nodes,
   threads, labels, home star, focus ring, satellite -- and only stars
   remain: the CSS field above plus this canvas of individually twinkling
   stars (the gradient tiles cannot twinkle one star at a time; see
   scripts/twinkle-thinking.mjs). No spinner, box, or text. Header and the
   Expand / Counts / Blabbermouth home row are NOT in these selectors, so
   they stay lit and put; an open card (which travel only closes on
   arrival) dims instead of vanishing. Arrival is a 400ms crossfade;
   an error snaps everything back with no transition at all. The canvas
   never takes a pointer event, and the invisible constellation stops
   taking them while it is gone, so nobody taps a node they cannot see. */
#${STAGE_ID} .sigma-twinkle-stars{position:absolute;inset:0;width:100%;height:100%;
  pointer-events:none;opacity:0;transition:opacity ${THINKING_TIMING.fadeOutMs}ms ease}
#${STAGE_ID} .sigma-canvas-host,#${STAGE_ID} .sigma-home-star,#${STAGE_ID} .sigma-focus-ring,
#${STAGE_ID} .sigma-star-label,#${STAGE_ID} .sigma-power-satellite{
  transition:opacity ${THINKING_TIMING.fadeOutMs}ms ease}
body.rbft-thinking #${STAGE_ID} .sigma-twinkle-stars{opacity:1}
body.rbft-thinking #${STAGE_ID} .sigma-canvas-host,body.rbft-thinking #${STAGE_ID} .sigma-home-star,
body.rbft-thinking #${STAGE_ID} .sigma-focus-ring,body.rbft-thinking #${STAGE_ID} .sigma-star-label,
body.rbft-thinking #${STAGE_ID} .sigma-power-satellite{opacity:0;pointer-events:none}
body.rbft-thinking .node-card.is-open,body.rbft-thinking #${STAGE_ID} .sigma-power-card{
  opacity:.42;transition:opacity ${THINKING_TIMING.fadeOutMs}ms ease}
body.rbft-thinking-arrival #${STAGE_ID} .sigma-twinkle-stars{opacity:0;
  transition:opacity ${THINKING_TIMING.arrivalMs}ms ease}
body.rbft-thinking-arrival #${STAGE_ID} .sigma-canvas-host,
body.rbft-thinking-arrival #${STAGE_ID} .sigma-home-star,
body.rbft-thinking-arrival #${STAGE_ID} .sigma-focus-ring,
body.rbft-thinking-arrival #${STAGE_ID} .sigma-star-label,
body.rbft-thinking-arrival #${STAGE_ID} .sigma-power-satellite{opacity:1;
  transition:opacity ${THINKING_TIMING.arrivalMs}ms ease}
body.rbft-thinking-arrival .node-card.is-open,
body.rbft-thinking-arrival #${STAGE_ID} .sigma-power-card{opacity:1;
  transition:opacity ${THINKING_TIMING.arrivalMs}ms ease}
body.rbft-thinking-snap #${STAGE_ID} .sigma-twinkle-stars,
body.rbft-thinking-snap #${STAGE_ID} .sigma-canvas-host,
body.rbft-thinking-snap #${STAGE_ID} .sigma-home-star,
body.rbft-thinking-snap #${STAGE_ID} .sigma-focus-ring,
body.rbft-thinking-snap #${STAGE_ID} .sigma-star-label,
body.rbft-thinking-snap #${STAGE_ID} .sigma-power-satellite,
body.rbft-thinking-snap #${STAGE_ID} .sigma-power-card,
body.rbft-thinking-snap .node-card.is-open{transition:none !important}
/* Fog: fades the edge of the rendered region so the graph looks like it
   continues past the viewport instead of stopping at a hard boundary. */
#${STAGE_ID} .sigma-fog{position:absolute;inset:0;pointer-events:none;
  background:radial-gradient(circle at center, transparent 52%, rgba(8,11,17,0.72) 100%)}
/* The silver ringed home star. Drawn as a DOM overlay tracking the anchor's
   viewport position rather than a custom WebGL program: one node, no shader
   maintenance, and it can carry a text label. */
#${STAGE_ID} .sigma-home-star{position:absolute;pointer-events:none;transform:translate(-50%,-50%);
  width:76px;height:76px;display:flex;align-items:center;justify-content:center}
/* The hidden attribute must win over the display rules above and below.
   Without this, a view that Aaron is not part of still painted his star over
   whatever sat at the centre of the screen -- a phantom "you are here". */
#${STAGE_ID} .sigma-home-star[hidden],
#${STAGE_ID} .sigma-focus-ring[hidden]{display:none}
#${STAGE_ID} .sigma-home-star::before{content:'';position:absolute;inset:0;border-radius:50%;
  background:radial-gradient(circle, ${HOME_STAR_STYLE.haloColor} 0%, transparent 68%)}
#${STAGE_ID} .sigma-home-star .ring{position:absolute;left:0;right:0;top:50%;height:26px;
  margin-top:-13px;border:1.6px solid ${HOME_STAR_STYLE.ringColor};border-radius:50%;
  transform:rotate(${HOME_STAR_STYLE.ringTiltDeg}deg);box-shadow:0 0 10px rgba(159,176,196,0.45)}
#${STAGE_ID} .sigma-home-star .core{position:relative;width:16px;height:16px;border-radius:50%;
  background:${HOME_STAR_STYLE.color};box-shadow:0 0 18px 4px rgba(223,230,239,0.65)}
#${STAGE_ID} .sigma-star-label{position:absolute;z-index:3;pointer-events:none;
  transform:translateX(-50%);white-space:nowrap;letter-spacing:0.02em;
  /* A halo rather than a plate, so a thread passing behind the name reads as
     behind it without putting a box on the starfield. */
  text-shadow:0 0 7px rgba(8,11,17,0.97),0 0 14px rgba(8,11,17,0.9),0 0 22px rgba(8,11,17,0.7)}
#${STAGE_ID} .sigma-star-label[hidden]{display:none}
/* Gold, and bigger than a node label: this is the one fixed point in the
   galaxy, and it should read as a different kind of thing from the band and
   musician names around it. */
#${STAGE_ID} .sigma-home-label{font-size:14px;color:#ffc978;font-weight:500}
#${STAGE_ID} .sigma-focus-ring{position:absolute;pointer-events:none;transform:translate(-50%,-50%);
  width:58px;height:58px}
/* JWST power-user satellite (v1). A DOM overlay on its OWN contributor
   layer — never a graphology node, so the view graph, the layout solver,
   node counts, and every game solver never see it. Fixed display size
   (a regular member-satellite size); it does not vary with music weight.
   Clicking it opens the contributions card; it has NO edge to any node. */
#${STAGE_ID} .sigma-power-satellite{position:absolute;z-index:4;cursor:grab;touch-action:none;
  width:${POWER_USER_SATELLITE_DISPLAY_PX}px;height:${POWER_USER_SATELLITE_DISPLAY_PX}px;
  transform:translate(-50%,-50%);background:transparent;border:0;padding:0}
#${STAGE_ID} .sigma-power-satellite[hidden]{display:none}
#${STAGE_ID} .sigma-power-satellite svg{width:100%;height:100%;display:block;filter:drop-shadow(0 0 6px rgba(240,182,74,0.45))}
#${STAGE_ID} .sigma-power-satellite-label{font-size:12px;color:#f0b64a;font-weight:500}
#${STAGE_ID} .sigma-power-card{position:absolute;right:16px;bottom:96px;z-index:12;
  width:min(320px,86vw);max-height:min(62vh,480px);overflow-y:auto;
  padding:14px 16px;background:rgba(11,15,22,0.96);color:#e6ecf3;
  border:1px solid rgba(240,182,74,0.35);border-radius:12px; corner-shape: squircle;
  box-shadow:0 18px 44px rgba(0,0,0,0.55);font-size:14px;line-height:1.35}
#${STAGE_ID} .sigma-power-card[hidden]{display:none}
#${STAGE_ID} .sigma-power-card__close{position:absolute;top:6px;right:8px;background:transparent;
  border:0;color:rgba(255,255,255,0.55);font-size:20px;line-height:1;cursor:pointer;padding:4px 6px;border-radius:6px corner-shape: squircle;}
#${STAGE_ID} .sigma-power-card__close:hover{color:#fff;background:rgba(255,255,255,0.08)}
#${STAGE_ID} .sigma-power-card__name{font-size:16px;font-weight:600;margin:0 24px 2px 0}
#${STAGE_ID} .sigma-power-card__sub{font-size:12px;color:#f0b64a;margin:0 0 10px}
#${STAGE_ID} .sigma-power-card__note{font-size:12px;color:rgba(230,236,243,0.65);margin:0 0 10px}
#${STAGE_ID} .sigma-power-card__list{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:10px}
#${STAGE_ID} .sigma-power-card__item{border-top:1px solid rgba(255,255,255,0.10);padding-top:10px}
#${STAGE_ID} .sigma-power-card__item-title{font-weight:600}
#${STAGE_ID} .sigma-power-card__item-meta{font-size:12px;color:rgba(230,236,243,0.65)}
#${STAGE_ID} .sigma-power-card__item-desc{font-size:13px;color:#e6ecf3;margin-top:2px}
#${STAGE_ID} .sigma-focus-ring .ring{position:absolute;inset:0;border-radius:50%;
  border:1.4px solid rgba(143,232,246,0.75);box-shadow:0 0 14px rgba(143,232,246,0.35)}
/* When the home star and the current focus are near each other, Aaron's name
   would print across the focus ring; positionOverlays() flips it above his star. */
/* A relocated panel has lost the button it used to hang below, so it is centred
   on screen as a dialog instead. clampPopover() sets an inline left offset to
   keep a bottom-anchored popover on screen; that offset is meaningless here, so
   the centring has to win over it. */
#${STAGE_ID} > .share-popover{position:fixed;left:50% !important;top:50%;
  transform:translate(-50%,-50%);z-index:12;max-height:86vh;overflow-y:auto;
  margin:0;width:min(560px,92vw)}
@media (max-width:720px){
  #${STAGE_ID} > .share-popover{width:94vw;max-height:82vh}
}

/* left/top are set by positionFilters() from the Filter pill's own rect, the
   same way the shortcut popover is placed. They used to be
   left:50%;top:calc(100% + 10px), which reads like "hang below my trigger" but
   this panel is a child of the STAGE, not of the pill row -- so 100% meant the
   full height of a 100dvh stage and the panel opened just below the bottom of
   the window. It was doing everything else correctly, entirely off screen. */
#${STAGE_ID} .sigma-filters{position:absolute;width:min(420px,92vw);z-index:8;padding:16px 18px 18px;
  border-radius:var(--radius-card,12px); corner-shape: squircle;border:1px solid rgba(143,232,246,0.3);background:rgba(9,12,18,0.97);
  box-shadow:0 18px 44px rgba(3,6,10,0.7);display:flex;flex-direction:column;gap:12px;
  text-align:left}
/* On a phone, centred as a fixed modal instead -- same treatment as
   .share-popover above, and for the same reason. positionFilters() anchors
   this panel to the Filter control's own rect; on a phone that control lives
   inside the hamburger sheet (redesign/mobile-hamburger-nav), which CLOSES
   the instant Filter is tapped, so the rect it was positioned from describes
   a trigger that is about to vanish. The computed top routinely landed the
   panel mostly below the visible screen, unreachable. !important because
   positionFilters() always writes an inline style regardless of viewport
   width; only outranking that unconditionally keeps it from winning back. */
@media (max-width:720px){
  #${STAGE_ID} .sigma-filters{position:fixed !important;left:50% !important;
    top:50% !important;transform:translate(-50%,-50%) !important;
    width:94vw;max-height:82vh;overflow-y:auto}
}
#${STAGE_ID} .sigma-filters[hidden]{display:none}
#${STAGE_ID} .sigma-filters__title{margin:0;font-size:14px;color:#e6f1f8;letter-spacing:0.01em}
#${STAGE_ID} .sigma-filters__close{position:absolute;top:8px;right:10px;width:28px;height:28px;
  border:0;background:none;color:#93a1b2;font-size:20px;line-height:1;cursor:pointer;padding:0}
#${STAGE_ID} .sigma-filters__close:hover{color:#e6f1f8}
#${STAGE_ID} .sigma-filters__slot label{display:block;margin-bottom:5px;font-size:12px;color:#93a1b2}
#${STAGE_ID} .sigma-filters__slot select{width:100%;min-height:42px;margin:0;
  border-radius:var(--radius-control,8px); corner-shape: squircle;border:1px solid rgba(190,206,224,0.24);background:rgba(14,19,26,0.92);
  color:#e2ecf5;font-size:14px;padding:0 10px}
#${STAGE_ID} .sigma-filters__row{display:flex;gap:8px;flex-wrap:wrap}
#${STAGE_ID} .sigma-filters__row button{flex:1;min-width:130px;min-height:42px;margin:0;
  border-radius:999px;border:1px solid rgba(190,206,224,0.24);background:rgba(14,19,26,0.9);
  color:#c3d0de;font-size:13px;cursor:pointer}
#${STAGE_ID} .sigma-filters__row button:hover{color:#eaf4fb;border-color:rgba(143,232,246,0.6)}
#${STAGE_ID} .sigma-filters__row button[aria-pressed="true"]{color:#0b1016;
  background:rgba(143,232,246,0.9);border-color:rgba(143,232,246,0.9)}
/* A dot on the Filter circle when anything is filtering, so a narrowed tree
   is never a mystery -- the count in the footer tells you how many nodes,
   but not why. A small badge on the circle's corner: there is no trailing
   edge of a pill row to hug any more. */
#${STAGE_ID} .sigma-action[data-active="true"]::after{content:'';width:6px;height:6px;
  position:absolute;top:1px;right:1px;border-radius:50%;background:#8fe8f6}

/* Threads and nodes pass under the chrome, since the starfield is the whole
   page. These gradients sink the graph slightly behind the hero and the footer
   so text never has a node label sitting in the middle of it. Deliberately soft
   and short: a hard band would rebuild the seam that full-bleed removes. */
#${STAGE_ID} .sigma-scrim{position:absolute;left:0;right:0;z-index:3;pointer-events:none}
#${STAGE_ID} .sigma-scrim--top{top:0;height:clamp(140px,22vh,210px);
  background:linear-gradient(180deg,rgba(6,9,14,0.92) 0%,rgba(6,9,14,0.72) 45%,rgba(6,9,14,0) 100%)}
#${STAGE_ID} .sigma-scrim--bottom{bottom:0;height:clamp(90px,14vh,140px);
  background:linear-gradient(0deg,rgba(6,9,14,0.9) 0%,rgba(6,9,14,0.6) 50%,rgba(6,9,14,0) 100%)}

/* The hero: wordmark, search, and one quiet row of shortcut pills, stacked at
   the top of the starfield. This is the shape of a fresh browser home page, and
   the reason the graph itself gets the whole rest of the screen. */
#${STAGE_ID} .sigma-hero{position:absolute;left:50%;top:clamp(16px,3.4vh,40px);
  transform:translateX(-50%);width:min(620px,92vw);display:flex;flex-direction:column;
  align-items:center;gap:clamp(10px,1.6vh,16px);z-index:4}
#${STAGE_ID} .sigma-wordmark{margin:0;font-size:clamp(15px,2.2vw,26px);font-weight:400;
  letter-spacing:0.18em;text-transform:uppercase;color:#dbe6f2;text-align:center;
  text-shadow:0 0 10px rgba(8,11,17,0.95),0 0 20px rgba(8,11,17,0.8)}
/* Daily pill REMOVED 2026-10-24 (migration): the graph page carries no game
   promotion. The pill, its hover/focus rules, and the suggestion-overlay rule
   below all go with it. */
/* (Daily-note rules removed with the pill, 2026-10-24 migration.) */
/* The shortcut row stays deliberately quiet -- hairline border, no fill -- so
   the constellation is the only bright thing until someone reaches for a
   control.

   A sibling of .sigma-hero in the markup, not a child -- see the long comment
   at the template literal for why (short version: .sigma-hero has a
   transform, which breaks position:fixed on any descendant, which the mobile
   sheet below needs). Centred the same way the hero centres itself (left:50%
   + translateX(-50%)) so it still reads as attached to it visually. top is
   set from JS (positionActionsRow(), called whenever the hero's own size
   changes) rather than guessed here, because the hero's height is not a
   fixed number -- it is type set in clamp()/vw units. */
/* One chrome at every scale: the actions live behind the hamburger in a
   stack of icon circles anchored near it -- on a phone AND a desktop.
   (As above, so below: the same control at every viewport, per the brand.)

   A sibling of .sigma-hero, NOT a child of it -- deliberately. .sigma-hero
   carries transform:translateX(-50%) to centre itself, and a transform on
   an ancestor makes any position:fixed descendant fix itself against THAT
   box instead of the real viewport (CSS containing-block rules). */
#${STAGE_ID} .sigma-actions{
  display:none;
  position:fixed;left:auto;bottom:auto;
  transform:none;width:auto;z-index:16;
  flex-direction:column;gap:10px;
  max-height:70vh;overflow-y:auto;
  margin:0;padding:2px;background:none;border:0;box-shadow:none;border-radius:0;
  backdrop-filter:none}
#${STAGE_ID} .sigma-actions.is-open{display:flex}
/* The hamburger's three bars, and the morph into a close X while the menu
   is open -- so the affordance reads as a toggle, not a one-way door. */
#${STAGE_ID} .sigma-menu-toggle-icon{
  position:relative;display:block;width:18px;height:2px;
  background:currentColor;border-radius:999px;
  transition:background 120ms ease}
#${STAGE_ID} .sigma-menu-toggle-icon::before,
#${STAGE_ID} .sigma-menu-toggle-icon::after{
  content:'';position:absolute;left:0;width:18px;height:2px;
  background:currentColor;border-radius:999px;
  transition:transform 160ms ease,top 160ms ease}
#${STAGE_ID} .sigma-menu-toggle-icon::before{top:-6px}
#${STAGE_ID} .sigma-menu-toggle-icon::after{top:6px}
#${STAGE_ID} .sigma-menu-toggle[aria-expanded="true"] .sigma-menu-toggle-icon{background:transparent}
#${STAGE_ID} .sigma-menu-toggle[aria-expanded="true"] .sigma-menu-toggle-icon::before{top:0;transform:rotate(45deg)}
#${STAGE_ID} .sigma-menu-toggle[aria-expanded="true"] .sigma-menu-toggle-icon::after{top:0;transform:rotate(-45deg)}
/* Icon markup exists in every button (see actionIconSvg()) so the menu is
   icon-first without a second template; the printed word stays available
   to assistive tech through each button's aria-label. */
#${STAGE_ID} .sigma-action-icon{display:block}
#${STAGE_ID} .sigma-action{position:relative;width:44px;height:44px;min-height:0;flex:none;
  margin:0;padding:0;border-radius:50%;display:flex;align-items:center;justify-content:center;
  border:1px solid rgba(190,206,224,0.22);background:rgba(10,14,20,0.55);
  color:#c3d0de;cursor:pointer;backdrop-filter:blur(6px);
  transition:color 140ms ease,border-color 140ms ease,background 140ms ease}
#${STAGE_ID} .sigma-action:hover{color:#eaf4fb;border-color:rgba(143,232,246,0.6);
  background:rgba(143,232,246,0.14)}
#${STAGE_ID} .sigma-action:focus-visible{outline:2px solid rgba(143,232,246,0.8);outline-offset:2px}
#${STAGE_ID} .sigma-action[aria-expanded="true"]{color:#eaf4fb;border-color:rgba(143,232,246,0.6)}
/* The word is never shown visually -- the menu is icon circles -- so it is
   hidden here rather than per-breakpoint. */
#${STAGE_ID} .sigma-actions .sigma-action-label{display:none}
/* One popover element, moved to whichever pill is being hovered, focused or
   tapped. A title attribute would have been invisible on touch. */
#${STAGE_ID} .sigma-tip{position:absolute;z-index:17;
  /* max-content so the sentence sets its own width up to the cap; without it the
     popover shrank to the space left of wherever it was previously placed. */
  width:max-content;max-width:min(280px,80vw);
  padding:9px 12px;border-radius:var(--radius-card,12px); corner-shape: squircle;border:1px solid rgba(143,232,246,0.34);
  background:rgba(9,12,18,0.97);color:#dce9f3;font-size:13px;line-height:1.4;
  box-shadow:0 10px 30px rgba(3,6,10,0.7);pointer-events:none}
#${STAGE_ID} .sigma-tip[hidden]{display:none}
/* The running commentary sits at the bottom, out of the hero's way.
   footer-home-v1: no footer gap at all -- the panels above carry their
   own 8px, the home row and legal line touch (see .sigma-legal), and
   chromeInsets() measures the real element, so every pixel given back
   here is graph. */
#${STAGE_ID} .sigma-footer{position:absolute;left:50%;bottom:calc(clamp(10px,1.6vh,18px) + env(safe-area-inset-bottom,0px));
  transform:translateX(-50%);width:min(620px,92vw);display:flex;flex-direction:column;
  align-items:center;gap:0;text-align:center;z-index:4}
#${STAGE_ID} .sigma-prompt{width:100%;display:flex;flex-direction:column;gap:10px}
/* The form IS the pill at every viewport: one bordered control with four
   zones (logo, field, search, menu), not separate pills in a row.
   height:clamp(44px,5.4vw,58px): the 44px floor keeps the phone tap target,
   the vw scaling keeps the desktop presence -- the same rule at every
   scale, per the brand. */
#${STAGE_ID} .sigma-prompt form{
  display:flex;gap:6px;align-items:center;
  position:relative;
  height:clamp(52px,5.4vw,58px);box-sizing:border-box;
  margin:0;padding:0 4px;
  /* An input, so the border stays -- .5 cyan measures ~4.1:1 on this
     fill, over the 3:1 floor (the old .38 sat just under it). */
  border-radius:999px;border:1px solid rgba(143,232,246,0.5);
  background:rgba(10,14,20,0.86);box-shadow:0 8px 28px rgba(4,7,12,0.55);
  backdrop-filter:blur(6px);
  transition:border-color 140ms ease, box-shadow 140ms ease}
#${STAGE_ID} .sigma-prompt form:focus-within{outline:none;border-color:rgba(143,232,246,0.75);
  box-shadow:0 8px 28px rgba(4,7,12,0.55),0 0 0 3px rgba(143,232,246,0.18)}
/* Custom suggestion dropdown. The native datalist popup is drawn by the
   browser and on Android Chrome it lands on top of the keyboard, blocking
   typing. Ours is capped at 38vh and scrolls internally, so it always parks
   above the keys. Absolutely positioned against the form (the pill), which
   is position:relative above. */
#${STAGE_ID} .sigma-suggest{
  position:absolute;top:calc(100% + 8px);left:8px;right:8px;z-index:30;
  max-height:min(38vh,340px);overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;scrollbar-width:none;
  margin:0;padding:6px;box-sizing:border-box;
  background:rgba(10,14,20,0.97);border:1px solid rgba(143,232,246,0.38);
  border-radius:14px; corner-shape: squircle;box-shadow:0 12px 32px rgba(4,7,12,0.6)}
#${STAGE_ID} .sigma-suggest[hidden]{display:none}
/* The doubled class below is load-bearing: #stage .sigma-prompt button turns
   EVERY button in the prompt into a 36px icon circle, and it outranks a single
   class -- without this, the rows render as 36px boxes with the names
   overflowing into each other (seen on Android 2026-09-27). */
#${STAGE_ID} .sigma-suggest .sigma-suggest__item{
  display:block;width:100%;box-sizing:border-box;text-align:left;
  margin:0;padding:10px 14px;min-height:44px;border:0;border-radius:8px; corner-shape: squircle;background:none;cursor:pointer;
  color:#e8eef6;font:inherit;font-size:15px;line-height:1.3}
#${STAGE_ID} .sigma-suggest .sigma-suggest__item:hover{background:rgba(143,232,246,0.10)}
#${STAGE_ID} .sigma-suggest .sigma-suggest__item[aria-selected="true"]{background:rgba(143,232,246,0.16)}
/* The quiet picker hint (search-picker-v1): type, plus city or band context
   only when the name collides. Muted, same line, no pill or border. */
#${STAGE_ID} .sigma-suggest .sigma-suggest__hint{color:#93a1b2;font-size:13px}
/* The brand mark: a fixed 36px circle like the buttons, so the four zones
   share one rhythm. Decorative (aria-hidden in the template). */
#${STAGE_ID} .sigma-brand-mark{display:inline-flex;align-items:center;justify-content:center;
  flex:none;width:44px;height:44px;margin:0;color:#e8eef6}
/* min-height:0 is load-bearing, not decorative: the page's global form
   styling (input,select,textarea{...min-height:48px}) is written for
   stacked fields with a label above, and nothing else in this rule
   overrides it -- without this, the field renders at 48px inside a 44px
   pill regardless of height:100%, since min-height wins as a floor.

   padding-right leaves the native search-clear "x" room to sit without
   crowding the search icon beside it. It is drawn by Chrome/Safari itself
   (for any type="search" field with text) and is not fully stylable: it at
   least responds to being REPOSITIONED via padding -- tried hiding it
   outright first (-webkit-search-cancel-button, appearance:none,
   -webkit-textfield-decoration-container) and only the "x" ever responded,
   and hiding it lost the tap-to-clear a phone keyboard doesn't
   otherwise offer. */
#${STAGE_ID} .sigma-prompt input{
  flex:1;min-width:0;width:auto;height:100%;min-height:44px;margin:0;
  padding:0 28px 0 4px;border:0;border-radius:0;background:transparent;box-shadow:none;
  -webkit-appearance:none;appearance:none;
  color:#e8eef6;
  /* Never below 16px: iOS Safari zooms the whole page when a focused input's
     text is smaller than that, which yanks the constellation off screen. */
  font-size:clamp(16px,1.7vw,18px);line-height:1.2}
#${STAGE_ID} .sigma-prompt input::placeholder{color:#93a1b2;
  /* The full "who's your favorite band?" has to fit on a 3-generations-old
     iPhone (390px) -- and even the 375px holdouts: the field only offers
     ~187px of text room there, so the placeholder alone eases down a touch
     on narrow screens -- one rule at every scale, per the brand. The input
     itself stays 16px: iOS Safari zooms the whole page when a focused
     input's text is smaller than that. Placeholder and typed value never
     show together, so the difference is invisible in practice. */
  font-size:clamp(12px,3.15vw,16px)}
#${STAGE_ID} .sigma-prompt input:focus{outline:none}
/* Both buttons share this: a borderless 36px circle centred in the pill
   (a few px of breathing room top/bottom, rather than the circle's own
   edge touching the pill's border), icon-only.

   The toggle is listed explicitly, not just via "button": the generic
   "#stage .sigma-prompt button" shape also matches it (it IS a <button>
   in .sigma-prompt), and an explicit class keeps this rule winning
   regardless of source order. */
#${STAGE_ID} .sigma-prompt button,
#${STAGE_ID} .sigma-prompt .sigma-menu-toggle{
  display:inline-flex;align-items:center;justify-content:center;
  height:44px;width:44px;min-height:44px;padding:0;margin:0;flex:none;
  border:0;background:none;border-radius:50%;color:#c3d0de;cursor:pointer;
  transition:color 140ms ease,background 140ms ease}
#${STAGE_ID} .sigma-prompt button:hover,
#${STAGE_ID} .sigma-prompt button:focus-visible,
#${STAGE_ID} .sigma-prompt .sigma-menu-toggle:hover,
#${STAGE_ID} .sigma-prompt .sigma-menu-toggle:focus-visible{color:#eaf4fb;background:rgba(143,232,246,0.16)}
/* The magnifier is the search button: it wears the constellation's blue
   (#8fe8f6, the thread/node blue) so it reads as "go", not as chrome. */
#${STAGE_ID} .sigma-prompt button[type="submit"]{color:#8fe8f6}
#${STAGE_ID} .sigma-prompt button[type="submit"]:hover,
#${STAGE_ID} .sigma-prompt button[type="submit"]:focus-visible{color:#c3f2fb;background:rgba(143,232,246,0.16)}
/* The submit is always the magnifier icon; the "Explore" word lives in the
   button's aria-label instead of on screen, at every viewport. */
#${STAGE_ID} .sigma-submit-label{display:none}
#${STAGE_ID} .sigma-prompt .sigma-submit-icon{display:block}
#${STAGE_ID} .sigma-prompt button:focus-visible{outline:2px solid rgba(143,232,246,0.8);
  outline-offset:2px}
#${STAGE_ID} .sigma-footer .sigma-hint{margin:0 0 8px;font-size:13px;color:#93a1b2}
/* The greeting is in the gold of his star label, so the voice and the node the
   visitor is looking at are visibly the same thing. */
#${STAGE_ID} .sigma-intro__hello{color:#ffc978;font-weight:500}
#${STAGE_ID} .sigma-footer .sigma-frontier{font-size:12px;color:#8b98a8}
/* Legal line (footer-home-v1): no group space at all -- the words sit
   directly under the home row (Aaron: "eliminate space between the 3 and
   privacy"). The tap targets meet but never overlap: the home row's text
   rides the bottom of its 44px targets, the legal text the top of its
   own 34px targets, so the visible gap is a few pixels while every
   target stays whole and in its own strip. */
#${STAGE_ID} .sigma-footer .sigma-legal{margin:0;height:34px;display:flex;align-items:flex-start;
  justify-content:center;font-size:12px;line-height:1.2;color:#8b98a8}
#${STAGE_ID} .sigma-footer .sigma-legal a,#${STAGE_ID} .sigma-footer .sigma-howto-link{
  box-sizing:border-box;height:34px;padding:3px 5px 0;display:flex;align-items:flex-start;color:#9fb0c2;text-decoration:none}
#${STAGE_ID} .sigma-footer .sigma-legal>span{padding-top:3px}
#${STAGE_ID} .sigma-footer .sigma-legal a:hover{color:#d6e4f2;text-decoration:underline}
#${STAGE_ID} .sigma-footer .sigma-howto-link{background:none;border:0;font:inherit;font-size:12px;cursor:pointer}
#${STAGE_ID} .sigma-footer .sigma-howto-link:hover{color:#d6e4f2;text-decoration:underline}
#${STAGE_ID} .sigma-context{margin:0;font-size:12px;color:#9aa7b6;line-height:1.45}
#${STAGE_ID} .sigma-context strong{color:#dfe6ef;font-weight:500}
/* Disconnected-scene disclosure: a filtered scene can leave a handful of
   bands with no shared members with what's on screen, and no "Expand" will
   ever reach them. This says so and offers a one-click jump, rather than
   quietly implying the view is complete. */
#${STAGE_ID} .sigma-other-groups{margin:0;font-size:12px;color:#8b98a8;display:flex;
  flex-wrap:wrap;justify-content:center;align-items:baseline;gap:6px}
#${STAGE_ID} .sigma-other-groups[hidden]{display:none}
#${STAGE_ID} .sigma-other-groups__btn{border:0;background:none;padding:0;margin:0;
  font:inherit;color:#8fe8f6;text-decoration:underline;text-underline-offset:2px;
  cursor:pointer}
#${STAGE_ID} .sigma-other-groups__btn:hover{color:#c3f2fb}
#${STAGE_ID} .sigma-other-groups__btn:focus-visible{outline:2px solid rgba(143,232,246,0.8);
  outline-offset:2px}
/* Island disclosure: a band whose members play nowhere else has nothing to
   expand into, and silence reads as a hang -- the visitor cannot tell an
   island from a stalled fetch. This row names it, in the universe's own
   terms, and turns the dead end into the contribution on-ramp: the "Add it"
   button opens the same edit flow the band card's pencil opens. */
#${STAGE_ID} .sigma-island{margin:0;font-size:13px;color:#ffb454;display:flex;
  flex-wrap:wrap;justify-content:center;align-items:baseline;gap:6px}
#${STAGE_ID} .sigma-island[hidden]{display:none}
#${STAGE_ID} .sigma-island__text{transition:color .35s ease}
#${STAGE_ID} .sigma-island__btn{border:0;background:none;padding:0;margin:0;
  font:inherit;color:#8fe8f6;text-decoration:underline;text-underline-offset:2px;
  cursor:pointer;transition:color .35s ease}
#${STAGE_ID} .sigma-island__btn:hover{color:#c3f2fb}
#${STAGE_ID} .sigma-island__btn:focus-visible{outline:2px solid rgba(143,232,246,0.8);
  outline-offset:2px}
/* Expand's answer on an island: the row brightens instead of the view
   silently re-rendering the same handful of nodes. */
#${STAGE_ID} .sigma-island--pulse .sigma-island__text{color:#ffe2ae}
#${STAGE_ID} .sigma-island--pulse .sigma-island__btn{color:#eaf4fb}
/* FOOTER ORDER: the hub member-group row is the featured constellation nav
   and sits ABOVE the other-groups row: in-view navigation comes first, the
   leave-view jump second. Its button is larger and gold (#ffb454, the
   site's MEMBER_HIGHLIGHT_COLOR gold) so it reads as the featured nav. */
#${STAGE_ID} .sigma-hub-groups{margin:0;font-size:12px;color:#8b98a8;display:flex;
  flex-wrap:wrap;justify-content:center;align-items:baseline;gap:6px}
#${STAGE_ID} .sigma-hub-groups[hidden]{display:none}
#${STAGE_ID} .sigma-hub-groups__btn{border:0;background:none;padding:0;margin:0;
  font-size:14px;color:#ffb454;text-decoration:underline;text-underline-offset:2px;
  cursor:pointer}
#${STAGE_ID} .sigma-hub-groups__btn:hover{color:#ffc978}
#${STAGE_ID} .sigma-hub-groups__btn:focus-visible{outline:2px solid rgba(255,180,84,0.8);
  outline-offset:2px}

/* footer-home-v1 (Aaron, 2026-12-12, supersedes the pills): three words,
   text only, one row -- "I like when all the buttons stay and don go
   away. Make everything feel like home and nothing changed." Expand,
   Counts and Blabbermouth hold fixed grid columns in every state, so
   their centres never move; the occasional moves (Members, Add it, Next
   group) take a line ABOVE, and the bottom-anchored footer grows upward.
   Gold points at the action (Expand #ffb454), Counts grey, Blabbermouth
   white. No boxes, pills, separators or caret -- an outline is focus
   state only. Counts keeps its panel exactly as it was. */
#${STAGE_ID} .sigma-counts{position:relative;display:flex;flex-direction:column;align-items:center;gap:8px;margin-bottom:8px;
  background:rgba(16,22,32,0.82);border-radius:14px;padding:14px 44px;max-width:100%;box-sizing:border-box}
/* Panel close (2026-12-12): a quiet grey x in the top-right corner of
   Counts and of Expand's island / whole-region popup. The 44px target is
   invisible; both panels reserve 44px of side padding (symmetric, so the
   centred text stays centred) and text can never run under it. */
#${STAGE_ID} .sigma-panel-close{position:absolute;top:0;right:0;width:44px;height:44px;
  border:0;margin:0;padding:0;background:none;color:#8b98a8;font:inherit;font-size:18px;
  line-height:1;cursor:pointer;display:flex;align-items:center;justify-content:center}
#${STAGE_ID} .sigma-panel-close:hover{color:#eaf4fb}
#${STAGE_ID} .sigma-panel-close:focus-visible{outline:2px solid rgba(143,232,246,0.8);outline-offset:-2px}
#${STAGE_ID} .sigma-counts[hidden]{display:none}
#${STAGE_ID} .sigma-counts__explore{margin:0;font-size:13px;color:#93a1b2}
/* Expand's answer when there is nowhere to go: a focused Counts-style
   popup above the home row, never a disappearing button. */
#${STAGE_ID} .sigma-expand-note{position:relative;margin:0 0 8px;background:rgba(16,22,32,0.92);border-radius:14px;
  padding:12px 44px;max-width:min(440px,100%);box-sizing:border-box;font-size:13px;line-height:1.45;color:#d6e4f2}
#${STAGE_ID} .sigma-expand-note[hidden]{display:none}
#${STAGE_ID} .sigma-expand-note[data-kind="island"]{color:#ffb454}
#${STAGE_ID} .sigma-footer-occasional{display:flex;flex-wrap:nowrap;justify-content:center;align-items:stretch;gap:4px;max-width:100%}
#${STAGE_ID} .sigma-footer-home{display:grid;grid-template-columns:1fr 82px 1fr;width:min(364px,100%);align-items:stretch}
#${STAGE_ID} .sigma-footer .opening-strip{display:contents}
#${STAGE_ID} .sigma-footer-word{border:0;margin:0;padding:0 10px 3px;box-sizing:border-box;background:none;
  display:flex;align-items:flex-end;justify-content:center;font:inherit;font-size:14px;line-height:1.2;
  white-space:nowrap;cursor:pointer;text-decoration:none}
#${STAGE_ID} .sigma-footer-home .sigma-footer-word{height:44px;padding-left:4px;padding-right:4px}
#${STAGE_ID} .sigma-footer-occasional .sigma-footer-word{height:40px;padding-bottom:5px}
#${STAGE_ID} .sigma-footer-word:hover{text-decoration:underline;text-underline-offset:3px}
/* NEXTGROUP-LABEL: the member-group move is underlined at rest so it
   reads as the action it is, not as footer commentary. */
#${STAGE_ID} .sigma-footer-occasional .sigma-hub-groups__btn{text-decoration:underline;text-underline-offset:3px}
#${STAGE_ID} .sigma-footer-word:focus-visible{outline:2px solid rgba(143,232,246,0.8);outline-offset:-2px}
#${STAGE_ID} .sigma-footer-word[hidden]{display:none}
#${STAGE_ID} .sigma-footer-word:disabled{opacity:.45;cursor:default;text-decoration:none}
#${STAGE_ID} .sigma-expand-pill{color:#ffb454}
#${STAGE_ID} .sigma-expand-pill:hover{color:#ffc978}
#${STAGE_ID} .sigma-counts-toggle{color:#93a1b2}
#${STAGE_ID} .sigma-counts-toggle:hover{color:#c3d2e0}
#${STAGE_ID} .sigma-counts-toggle[aria-expanded="true"]{color:#eaf4fb}
#${STAGE_ID} .sigma-footer #opening-strip-link{color:#eaf4fb}
#${STAGE_ID} .sigma-footer #opening-strip-link:hover{color:#ffffff}
#${STAGE_ID} .sigma-hub-groups__btn{color:#ffb454}
#${STAGE_ID} .sigma-island__btn,#${STAGE_ID} .sigma-other-groups__btn{color:#8fe8f6}
/* --------------------------------------------------------------------------
   The page's own chrome, stood down while Sigma is rendering.

   Both renderers share index.html, and its toolbar, hero and stats badge were
   built for the SVG path: with the Sigma stage on top, the visitor saw two sets
   of controls for one graph. These rules retire the duplicates for as long as
   the Sigma flag is on; destroy() removes the body class, so switching back
   restores everything.
   -------------------------------------------------------------------------- */
body.${BODY_ACTIVE_CLASS} .hero,
body.${BODY_ACTIVE_CLASS} .graph-overlay-top,
body.${BODY_ACTIVE_CLASS} .graph-stats-badge,
body.${BODY_ACTIVE_CLASS} .graph-panel-head,
body.${BODY_ACTIVE_CLASS} .graph-version-pill,
/* Anchored to the page's Sign-up button, which is now hidden, so it floated
   over the hero pointing at nothing. */
body.${BODY_ACTIVE_CLASS} .welcome-nudge{display:none !important}
/* The account strip in the site header STAYS: it is the one place that shows who
   you are signed in as and how to sign out, and it sits top-right exactly where
   a search homepage puts the avatar. It is why there is no Sign-in pill in the
   shortcut row -- two entry points for one action is worse than none. */
body.${BODY_ACTIVE_CLASS} .site-header{position:fixed;top:0;right:0;left:auto;width:auto;
  z-index:6;background:none;border:none;box-shadow:none;padding:10px 14px}
body.${BODY_ACTIVE_CLASS} .site-header .header-inner{padding:0;max-width:none}
/* The stage is fixed to the viewport, so the page behind it must not scroll a
   dark panel out from under the constellation. */
body.${BODY_ACTIVE_CLASS} .graph-panel{min-height:100dvh}

/* The node card, docked. Clicking a band or musician now flies the camera AND
   opens its card in one action, so the card cannot be anchored to the node any
   more: it would ride along with the flight and land under the hero or the
   footer. Docked bottom-right it is always in the same place, clear of the
   centred constellation and clear of the footer's commentary. Fixed rather than
   absolute because the starfield is the whole page.
   The mobile bottom-sheet rules below 700px still win -- they are !important and
   a corner card on a phone would cover the graph it describes. */
@media (min-width:701px){
  body.${BODY_ACTIVE_CLASS} .node-card{position:fixed;z-index:13;
    right:clamp(16px,2vw,28px);bottom:clamp(16px,2.4vh,28px);left:auto;top:auto;
    transform:none;width:min(330px,32vw);min-width:0;max-width:none;
    max-height:min(56vh,520px)}
  /* The tail is a pointer at a node this card no longer sits beside. */
  body.${BODY_ACTIVE_CLASS} .node-card__tail{display:none}
  body.${BODY_ACTIVE_CLASS} .node-card.node-card--below{transform:none}
}

/* Mobile bottom nav (bottom-nav-mobile-v1): desktop never sees it. The
   two tiers live in the max-width:720px block below; this base rule is
   the whole desktop story, so desktop chrome is byte-for-byte the old
   footer home row. */
/* graph-home-v1 (Aaron, 2026-12-21): Instagram-style floating nav, exactly
   5 buttons, same on mobile and desktop. Clean title up top, no search
   bar; cards pop over the graph; grey/charcoal, hairline borders. */
#${STAGE_ID} .sigma-hero .sigma-prompt{display:none}
#${STAGE_ID} .sigma-wordmark{font-weight:300;letter-spacing:0.34em;font-size:clamp(13px,1.6vw,18px);color:#e8e8e8}
#${STAGE_ID} .sigma-footer-home,#${STAGE_ID} .sigma-footer .sigma-legal{display:none}
#${STAGE_ID} .sigma-footer{bottom:calc(var(--mobile-bottom-nav-h,76px) + 8px)}
#${STAGE_ID} .sigma-menu-toggle{display:none !important}
#${STAGE_ID} .sigma-mobile-nav{position:absolute;left:50%;transform:translateX(-50%);
  bottom:calc(18px + env(safe-area-inset-bottom,0px));z-index:15;width:min(372px,94vw);
  display:block;padding:4px;border-radius:999px;background:rgba(11,17,24,0.92);
  border:1px solid rgba(143,232,246,0.18);box-shadow:0 14px 36px rgba(0,0,0,0.5);
  backdrop-filter:blur(10px);transition:transform 200ms ease}
#${STAGE_ID}.sigma-kb-open .sigma-mobile-nav{transform:translate(-50%,140%)}
#${STAGE_ID} .sigma-mobile-pill{display:none}
#${STAGE_ID} .sigma-mobile-actions{display:flex;gap:2px}
#${STAGE_ID} .sigma-mobile-act{flex:1;height:40px;box-sizing:border-box;display:flex;flex-direction:column;
  align-items:center;justify-content:center;gap:1px;margin:0;padding:5px 2px;position:relative;
  background:none;border:1px solid transparent;border-radius:999px;color:#e8eef6;
  font:inherit;font-size:12px;cursor:pointer}
#${STAGE_ID} .sigma-mobile-act svg{stroke-width:1.5;height:19px;width:21px;flex:none}
#${STAGE_ID} .sigma-mobile-act:active,#${STAGE_ID} .sigma-mobile-act[aria-expanded="true"]{color:#ffb454;border-color:rgba(255,180,84,0.35)}
#${STAGE_ID} .sigma-mobile-act[data-mobile-act="home"]{color:#ffb454}
#${STAGE_ID} .sigma-mobile-badge{position:absolute;top:2px;right:calc(50% - 24px);min-width:20px;
  box-sizing:border-box;text-align:center;background:#ffb454;color:#1a1206;font-size:12px;font-weight:700;
  line-height:1.35;border-radius:999px;padding:0 5px}
#${STAGE_ID} .sigma-mobile-badge[hidden]{display:none}
#${STAGE_ID} .sigma-mobile-drawer{position:absolute;left:50%;transform:translateX(-50%);
  width:min(420px,94vw);z-index:16;bottom:calc(var(--mobile-bottom-nav-h,76px) + 10px);
  display:flex;flex-direction:column;background:rgba(11,15,22,0.96);color:var(--color-text,#e6ecf3);
  border:0;border-radius:var(--radius-card,12px);corner-shape:squircle;padding:10px;box-sizing:border-box;
  box-shadow:0 18px 44px rgba(0,0,0,0.55),0 2px 6px rgba(0,0,0,0.35);backdrop-filter:blur(8px);max-height:min(72dvh,640px);overflow-y:auto;overflow-x:hidden;
  overscroll-behavior:contain;scrollbar-width:none;-ms-overflow-style:none}
#${STAGE_ID} .sigma-mobile-drawer::-webkit-scrollbar,#${STAGE_ID} .sigma-suggest::-webkit-scrollbar,#${STAGE_ID} .sigma-jump-chips::-webkit-scrollbar{display:none;width:0;height:0}
/* No visible scrollbars anywhere (Aaron, 2026-12-21 DT screenshots):
   cards still scroll by wheel/touch, the bar itself never shows, and
   nothing inside a card may widen it into a horizontal scroll. */
#${STAGE_ID} .sigma-mobile-drawer,#${STAGE_ID} .sigma-suggest,#${STAGE_ID} .sigma-actions,
#${STAGE_ID} .sigma-power-card,#${STAGE_ID} .sigma-power-card__list,#${STAGE_ID} .sigma-filters{
  scrollbar-width:none;-ms-overflow-style:none;overflow-x:hidden}
#${STAGE_ID} .sigma-mobile-drawer::-webkit-scrollbar,#${STAGE_ID} .sigma-suggest::-webkit-scrollbar,
#${STAGE_ID} .sigma-actions::-webkit-scrollbar,#${STAGE_ID} .sigma-power-card::-webkit-scrollbar,
#${STAGE_ID} .sigma-power-card__list::-webkit-scrollbar,#${STAGE_ID} .sigma-filters::-webkit-scrollbar{
  display:none;width:0;height:0}
#${STAGE_ID} .sigma-mobile-drawer>*{min-width:0;max-width:100%;box-sizing:border-box}
#${STAGE_ID} .sigma-search-counts{overflow-wrap:anywhere}
#${STAGE_ID} .sigma-jump-label{flex-wrap:wrap;gap:4px}
#${STAGE_ID} .sigma-mobile-drawer.sigma-can-scroll{
  -webkit-mask-image:linear-gradient(to bottom,#000 calc(100% - 40px),transparent);
  mask-image:linear-gradient(to bottom,#000 calc(100% - 40px),transparent)}
#${STAGE_ID} .sigma-search-slot,#${STAGE_ID} .sigma-search-slot .sigma-prompt{width:100%;box-sizing:border-box}
#${STAGE_ID}.sigma-kb-open .sigma-mobile-drawer{bottom:max(calc(var(--sigma-kb-inset,0px) + 10px),calc(var(--mobile-bottom-nav-h,76px) + 10px));
  max-height:calc(100dvh - var(--sigma-kb-inset,0px) - 64px)}
#${STAGE_ID} .sigma-mobile-drawer[hidden]{display:none}
#${STAGE_ID} .sigma-mobile-drawer>a,#${STAGE_ID} .sigma-mobile-drawer>button{
  display:flex;align-items:center;gap:12px;width:100%;box-sizing:border-box;margin:0;
  padding:11px 12px;border:0;border-bottom:1px solid rgba(255,255,255,0.06);border-radius:0;
  background:none;color:#e8e8e8;font:inherit;font-size:15px;text-align:left;text-decoration:none;cursor:pointer;min-height:0}
#${STAGE_ID} .sigma-mobile-drawer>a:last-child,#${STAGE_ID} .sigma-mobile-drawer>button:last-child{border-bottom:0}
#${STAGE_ID} .sigma-mobile-drawer .sigma-mobile-drawer__hint{margin-left:auto;font-size:12px;color:#9c9c9c;text-align:right}
#${STAGE_ID} [data-sound-state].is-on{color:#ffc978;text-shadow:0 0 12px rgba(255,201,120,.55)}
#${STAGE_ID} .sigma-game-icon{flex:none;width:34px;height:34px;display:flex;align-items:center;justify-content:center;color:#c9c9c9}
#${STAGE_ID} .sigma-game-name{display:flex;flex-direction:column;gap:1px}
#${STAGE_ID} .sigma-game-desc{font-size:12px;color:#9c9c9c}
/* Game name glows gold on rollover -- name text only, icon and
   description stay grey (desc carries its own colour above). */
#${STAGE_ID} #sigma-mobile-games>a:hover .sigma-game-name,
#${STAGE_ID} #sigma-mobile-games>a:focus-visible .sigma-game-name,
#${STAGE_ID} #sigma-mobile-more>button:hover,#${STAGE_ID} #sigma-mobile-more>a:hover,
#${STAGE_ID} #sigma-mobile-more>button:focus-visible,#${STAGE_ID} #sigma-mobile-more>a:focus-visible{
  color:#ffc978;text-shadow:0 0 12px rgba(255,201,120,0.55)}
#${STAGE_ID} #sigma-mobile-more>button:hover .sigma-game-desc,
#${STAGE_ID} #sigma-mobile-more>button:hover .sigma-mobile-drawer__hint{color:#9c9c9c;text-shadow:none}
#${STAGE_ID} .sigma-game-name{transition:color 140ms ease,text-shadow 140ms ease}
#${STAGE_ID} .sigma-rawkle-tiles{display:flex;gap:2px}
#${STAGE_ID} .sigma-rawkle-tiles span{width:15px;height:18px;display:flex;align-items:center;justify-content:center;
  background:#262628;border:1px solid rgba(255,255,255,0.14);color:#e8e8e8;font-size:12px;font-weight:600}
#${STAGE_ID} .sigma-drawer-head{position:relative;display:flex;align-items:center;justify-content:center;padding:2px 12px 8px;color:#e8eef6;font-size:15px;text-align:center}
#${STAGE_ID} .sigma-drawer-head .sigma-drawer-close{position:absolute;right:0;top:50%;transform:translateY(-50%)}
#${STAGE_ID} .sigma-drawer-close{width:44px !important;height:44px;min-height:44px;padding:0 !important;border:0 !important;background:none;font-size:18px !important;color:#9c9c9c !important;display:flex;align-items:center;justify-content:center;cursor:pointer}
#${STAGE_ID} .sigma-search-counts{padding:10px 12px 2px;font-size:13px;color:#9fb0c3;text-align:center;margin:0}
#${STAGE_ID} .sigma-search-credit{padding:2px 12px 10px;font-size:12px;color:#9fb0c3;text-align:center;margin:0}
#${STAGE_ID} .sigma-search-credit a{display:inline;width:auto;padding:0;border:0;font-size:12px;color:#e8eef6;text-decoration:underline;text-underline-offset:2px}
#${STAGE_ID} .sigma-jump{padding:10px 12px 4px;border-top:1px solid rgba(143,232,246,0.14)}
#${STAGE_ID} .sigma-jump-label{font-size:13px;color:#9fb0c3;display:flex;justify-content:center;align-items:center;text-align:center}
#${STAGE_ID} .sigma-jump-label a{display:inline;width:auto;padding:0;border:0;font-size:13px;color:#e8eef6;text-decoration:underline;text-underline-offset:2px}
#${STAGE_ID} .sigma-jump-row{display:flex;align-items:center;gap:2px}
#${STAGE_ID} .sigma-jump-arrow{display:none;width:36px;height:44px;min-height:44px;flex:none;align-items:center;justify-content:center;margin:0;padding:0;border:0;background:none;color:#8fe8f6;font:inherit;font-size:22px;line-height:1;cursor:pointer}
#${STAGE_ID} .sigma-jump-arrow:disabled{opacity:.3;cursor:default}
@media (min-width:721px){#${STAGE_ID} .sigma-jump-row.has-overflow .sigma-jump-arrow{display:inline-flex}#${STAGE_ID} .sigma-jump-row{gap:6px}#${STAGE_ID} #sigma-search-card .sigma-jump-chips{flex:1;min-width:0;margin-right:0;padding-right:2px}}
#${STAGE_ID} .sigma-jump-chips{display:flex;flex-wrap:nowrap;gap:6px;margin-top:8px;overflow-x:auto;overflow-y:hidden;scrollbar-width:none;-webkit-overflow-scrolling:touch;padding:2px 22px 6px 2px;margin-right:-22px}
#${STAGE_ID} .sigma-jump-chips button{width:auto;flex:none;white-space:nowrap;min-height:44px;padding:7px 14px;background:none;color:#e8eef6;font:inherit;cursor:pointer;border:1px solid rgba(143,232,246,0.22) !important;border-radius:999px;font-size:13px}
#${STAGE_ID} .sigma-search-expand{display:flex;flex-direction:column;align-items:center;gap:6px;padding:8px 12px;font-size:13px;color:#9fb0c3;text-align:center}
#${STAGE_ID} .sigma-mobile-expand{display:flex;gap:2px;background:rgba(39,184,255,0.08);border-radius:999px;padding:3px}
#${STAGE_ID} .sigma-mobile-expand button{width:auto;min-width:44px;border:0 !important;background:none;color:#9fb0c3;font:inherit;font-size:13px;padding:6px 10px;margin:0;border-radius:999px;cursor:pointer;min-height:44px}
#${STAGE_ID} .sigma-mobile-expand button[aria-pressed="true"]{background:#ffb454;color:#1a1206;font-weight:600}
/* Degree pending (2026-12-26, SYL): aria-pressed always names the degree
   actually rendered; the segment a fetch is heading for pulses instead of
   claiming the view early. On failure the pulse clears and the pressed
   segment never moved, so pill and constellation cannot disagree. */
#${STAGE_ID} .sigma-mobile-expand button.is-pending{color:#ffc978;box-shadow:inset 0 0 0 1px rgba(255,201,120,0.65);animation:sigma-degree-pending 900ms ease-in-out infinite}
@keyframes sigma-degree-pending{0%,100%{opacity:.45}50%{opacity:1}}
@media (prefers-reduced-motion:reduce){#${STAGE_ID} .sigma-mobile-expand button.is-pending{animation:none;opacity:.75}}
#${STAGE_ID} .sigma-profile-legal{padding:8px 12px 4px;font-size:12px;color:#8a8a8a;text-align:center}
#${STAGE_ID} .sigma-profile-legal a{display:inline;width:auto;padding:0;border:0;font-size:12px;color:#8a8a8a}
/* Search card never scrolls (Aaron, 2026-12-21): smaller Jump-to pills,
   tighter gaps top to bottom, whole card fits above the floater on
   mobile + DT. Tap targets stay 40px+ on pills/shuffle/expand, 44px
   close. Keyboard-open keeps its scroll fallback for the shrunken
   visible strip (rule below re-caps height only while typing). */
#${STAGE_ID} #sigma-search-card{padding:8px 14px 18px;max-height:none;overflow-y:visible;scroll-padding-bottom:18px}
#${STAGE_ID} #sigma-search-card .sigma-search-head{justify-content:flex-end;padding:0 0 4px;min-height:28px}
#${STAGE_ID} #sigma-search-card .sigma-search-head .sigma-drawer-close{position:static;transform:none;width:44px;height:28px;min-height:28px}
#${STAGE_ID} #sigma-search-card .sigma-search-counts{padding:12px 12px 0;line-height:1.45}
#${STAGE_ID} #sigma-search-card .sigma-jump{padding:12px 12px 4px}
#${STAGE_ID} #sigma-search-card .sigma-jump-chips{gap:5px;margin-top:6px}
#${STAGE_ID} #sigma-search-card .sigma-jump-chips button{min-height:40px;padding:5px 11px;font-size:12.5px}
#${STAGE_ID} #sigma-search-card .sigma-search-expand{padding:12px 12px 6px;gap:8px}
#${STAGE_ID} #sigma-search-card .sigma-mobile-expand button{min-height:40px;min-width:42px;padding:5px 9px}
#${STAGE_ID}.sigma-kb-open #sigma-search-card{max-height:calc(100dvh - var(--sigma-kb-inset,0px) - 24px);overflow-y:auto}
#${STAGE_ID} #sigma-search-card.sigma-can-scroll{-webkit-mask-image:none;mask-image:none}
#${STAGE_ID} .sigma-mobile-toast{position:absolute;left:50%;transform:translateX(-50%);z-index:17;
  bottom:calc(var(--mobile-bottom-nav-h,76px) + 10px);display:block;max-width:86%;width:max-content;
  background:rgba(32,32,34,0.97);border:1px solid rgba(255,201,120,0.4);border-radius:12px;padding:10px 16px;
  font-size:13px;color:#e8e8e8;box-shadow:0 18px 44px rgba(0,0,0,0.55);pointer-events:none}
#${STAGE_ID} .sigma-mobile-toast[hidden]{display:none}

@media (max-width:720px){
  #${STAGE_ID} .sigma-hero{width:min(94vw,620px);gap:8px}
  #${STAGE_ID} .sigma-prompt{gap:8px}
  /*
    Phone chrome: the pill, the hamburger and the circle menu are the SAME
    as a desktop's now (see the base rules above -- one chrome at every
    scale, per the brand). What stays phone-specific here is only sizing
    and the footer narration: a phone has room for one sentence, and the
    introduction is the one that earns it.
  */
  #${STAGE_ID} .sigma-expand{right:12px;bottom:20px}
  /*
    The footer keeps the introduction and the group jump. Nothing else.

    A phone has room for one sentence of narration, and the introduction is the
    one that earns it: it explains why a stranger is standing on Aaron's node.
    The rest is desktop commentary -- the centred-on readout, the frontier
    count, and the sentence in front of "Show next group" -- which described the
    view to someone who could already see all of it.

    The BUTTON survives without its sentence, because jumping to a
    disconnected group is an action, not a description. The island
    sentence hides the same way and its "Add it" button survives for the
    same reason; the band card carries the full island sentence on a phone.
  */
  #${STAGE_ID} .sigma-footer .sigma-hint{font-size:12px}
  /* bottom-nav-mobile-v1 (Aaron, 2026-12-20, Comet two-tier mockup v9):
     on a phone the footer home row and legal line retire into the
     bottom nav -- Expand becomes the degree segments in the context
     pill, Counts and Blabbermouth move into the More drawer, Privacy /
     Terms / How to explore with them. Nothing is deleted: the footer
     element stays as the occasional-moves line (Members / Add it /
     Next group) plus the Counts and Expand-note panels, parked 10px
     above the nav so chromeInsets() frames the graph clear of both.
     Desktop keeps footer-home-v1 exactly as it was. */
  #${STAGE_ID} .sigma-footer{bottom:calc(var(--mobile-bottom-nav-h,134px) + 10px);width:min(94vw,620px)}
  #${STAGE_ID} .sigma-footer-home{display:none}
  #${STAGE_ID} .sigma-footer .sigma-legal{display:none}
  /* Brand inset to the search pill's arc centre: the pill is 44px tall
     on a phone, so its end arcs centre 22px in; 24px at mockup scale.
     The wordmark left-aligns over the left arc; Sign in (page header)
     mirrors it over the right arc from graph/index.html. */
  #${STAGE_ID} .sigma-wordmark{align-self:center;text-align:center;padding-left:0}
  /* Two tiers, 10px rhythm throughout (mockup v3/v9): context pill,
     action row, and the bio card 10px above the pill (page CSS). */
  /* floater base rules above own the nav at every viewport */
  /* Keyboard up: the nav slides under it and the bio card does NOT bump
     up over the graph (Aaron, mockup v4). Search stays pinned at top. */
  /* graph-home-v1: floater/drawer/toast styles are base rules now */
}
`;

function injectStyles(doc) {
  if (doc.getElementById('sigma-explorer-styles')) return;
  const style = doc.createElement('style');
  style.id = 'sigma-explorer-styles';
  style.textContent = STAGE_CSS;
  doc.head.appendChild(style);
}

function buildStage(doc, mount) {
  let stage = doc.getElementById(STAGE_ID);
  if (!stage) {
    stage = doc.createElement('div');
    stage.id = STAGE_ID;
    mount.appendChild(stage);
  }
  stage.innerHTML = `
    <div class="sigma-starfield" aria-hidden="true"></div>
    <canvas class="sigma-twinkle-stars" aria-hidden="true"></canvas>
    <div class="sigma-canvas-host"></div>
    <div class="sigma-fog" aria-hidden="true"></div>
    <div class="sigma-scrim sigma-scrim--top" aria-hidden="true"></div>
    <div class="sigma-scrim sigma-scrim--bottom" aria-hidden="true"></div>
    <div class="sigma-home-star" hidden><span class="ring"></span><span class="core"></span></div>
    <div class="sigma-focus-ring" hidden><span class="ring"></span></div>
    <!-- JWST power-user satellite (v1): a DOM overlay on its own contributor
         layer, NOT a graph node. It renders only in the view of its current
         band, has no edge, and opens the contributions card below. -->
    <button type="button" class="sigma-power-satellite" data-jwst-satellite hidden
            aria-label="Power user satellite — open contributions"></button>
    <span class="sigma-star-label sigma-power-satellite-label" hidden></span>
    <div class="sigma-power-card" role="dialog" aria-label="Power user contributions" hidden>
      <button type="button" class="sigma-power-card__close" data-jwst-card-close aria-label="Close contributions">&times;</button>
      <p class="sigma-power-card__name" data-jwst-card-name></p>
      <p class="sigma-power-card__sub">JWST satellite · Power user · Contributions</p>
      <p class="sigma-power-card__note">Newest first, scroll for history. Contributions are real bugs, nav issues, or whole-graph enhancements that were documented and fixed — routine member adds and card edits do not count.</p>
      <ul class="sigma-power-card__list" data-jwst-card-list></ul>
    </div>
    <!-- The labels are siblings of the overlays they name, not children. Inside,
         they inherited the star's zoom scaling: the text grew with the zoom, and
         its distance from the star grew with it too, so the name drifted away
         from the thing it labels. Positioned independently they hold one size
         and one gap at every zoom level. -->
    <span class="sigma-star-label sigma-home-label" hidden></span>
    <div class="sigma-hero">
      <h1 class="sigma-wordmark">Six Degrees of Rock</h1>
    <div class="sigma-prompt">
      <form autocomplete="off">
        <!-- Brand mark: the Six Degrees constellation, drawn inline so it
             rides with the pill at every scale with no extra request.
             Decorative -- the wordmark above already names the site. -->
        <!-- Aaron's hub-and-spoke constellation mark, from his pill artwork:
             hollow center ring, six spokes, six satellite rings. Decorative --
             the wordmark above already names the site. -->
        <span class="sigma-brand-mark" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" stroke-linecap="round" aria-hidden="true">
            <circle cx="12" cy="12" r="3.5" stroke-width="1.8"/>
            <g stroke-width="1.2">
              <line x1="12" y1="8.5" x2="12" y2="4.85"/>
              <line x1="15.03" y1="10.25" x2="18.19" y2="8.43"/>
              <line x1="15.03" y1="13.75" x2="18.19" y2="15.57"/>
              <line x1="12" y1="15.5" x2="12" y2="19.15"/>
              <line x1="8.97" y1="13.75" x2="5.81" y2="15.57"/>
              <line x1="8.97" y1="10.25" x2="5.81" y2="8.43"/>
            </g>
            <g stroke-width="1.2">
              <circle cx="12" cy="2.6" r="2"/>
              <circle cx="20.14" cy="7.3" r="2.4"/>
              <circle cx="20.14" cy="16.7" r="2.2"/>
              <circle cx="12" cy="21.4" r="2.3"/>
              <circle cx="3.86" cy="16.7" r="2"/>
              <circle cx="3.86" cy="7.3" r="2.1"/>
            </g>
          </svg>
        </span>
        <input type="search" name="favorite-band" placeholder="who&rsquo;s your favorite band?"
               aria-label="Search any band or artist to open their corner of the music universe"
               role="combobox" aria-expanded="false" aria-controls="sigma-search-suggest"
               aria-autocomplete="list" />
        <!-- aria-label carries the accessible name unconditionally: the button
             is icon-only at every viewport (see the CSS), so the name can't
             depend on the visible content. -->
        <button type="submit" aria-label="Explore">
          <svg class="sigma-submit-icon" width="18" height="18" viewBox="0 0 24 24" fill="none"
               stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"
               aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>
          <span class="sigma-submit-label">Explore</span>
        </button>
        <!-- Collapses .sigma-actions into a menu -- at every viewport, per
             the brand: the same pill on a phone and a desktop.
             type="button", not "submit" -- it must never trigger the form's
             own submit just for living inside it. Placed inside the form
             (rather than beside it, absolutely positioned over a reserved
             gap, which is how this used to work) so it can share the same
             bordered pill as the field and the search icon, per the mockup:
             one continuous control, not three separate circles in a row. -->
        <button type="button" class="sigma-menu-toggle" id="sigma-menu-toggle"
                aria-label="Open graph actions" aria-expanded="false" aria-controls="sigma-actions-panel">
          <span class="sigma-menu-toggle-icon" aria-hidden="true"></span>
        </button>
        <!-- Custom suggestion dropdown, positioned against the pill (the form
             is position:relative). Replaces the native datalist, whose popup
             the browser draws over the phone keyboard. -->
        <div class="sigma-suggest" id="sigma-search-suggest" role="listbox"
             aria-label="Band and musician suggestions" hidden></div>
      </form>
    </div>
    <!-- Daily pill REMOVED 2026-10-24 (migration): the graph page carries no
         game promotion. The burger 6* icon points back to the splash hub. -->
    </div>
    <!--
      A sibling of .sigma-hero, NOT a child of it -- deliberately. .sigma-hero
      carries transform:translateX(-50%) to centre itself, and a transform on
      an ancestor makes any position:fixed descendant fix itself against THAT
      box instead of the real viewport (CSS containing-block rules) -- this
      stack of circles IS position:fixed, anchored near the hamburger via
      positionActionsRow(). Caught visually in the
      redesign/mobile-hamburger-nav pass, not by any of the structural tests,
      which is why this comment exists: nothing else currently guards against
      it moving back in.

      Each button carries BOTH an icon and the printed word, but only the
      icon is ever shown: the menu is icon circles at every viewport (see
      the CSS). aria-label is set explicitly rather than left to infer from
      content, since the visible content is not the words.
    -->
    <div class="sigma-actions" id="sigma-actions-panel" role="group" aria-label="Graph actions">
      ${STAGE_ACTIONS.map(item => `
        <button type="button" class="sigma-action" data-key="${item.key}"
                aria-label="${escapeHtml(item.label)}" aria-describedby="${TIP_ID}">${actionIconSvg(item.key)}<span class="sigma-action-label">${escapeHtml(item.label)}</span></button>`).join('')}
    </div>
    <div class="sigma-tip" id="${TIP_ID}" role="tooltip" hidden></div>
    <!-- The page's own scene and genre <select> elements are MOVED in here at
         boot (see RELOCATED_FILTERS). They keep their existing change handlers,
         so there is one filtering implementation rather than a second one that
         drifts. Recently-added and Clear press the page's chips for the same
         reason. -->
    <div class="sigma-filters" role="dialog" aria-label="Filter the tree" hidden>
      <button type="button" class="sigma-filters__close" data-filter-action="close"
              aria-label="Close filters">&times;</button>
      <p class="sigma-filters__title">Filter the tree</p>
      <div class="sigma-filters__slot" data-slot="scene"></div>
      <div class="sigma-filters__slot" data-slot="genre"></div>
      <div class="sigma-filters__row">
        <button type="button" data-filter-action="recent" aria-pressed="false">Recently added</button>
        <button type="button" data-filter-action="clear">Clear all</button>
      </div>
    </div>
    <div class="sigma-footer">
      <!-- Aaron's introduction, only while centred on his node. The generic
           explore line lives in the Counts panel below. -->
      <p class="sigma-hint" hidden></p>
      <!-- COUNTS (graph-footer-pills-v1): every count sentence, exact copy
           and real numbers, hideable and collapsed by default at every
           viewport. The choice is remembered in localStorage. -->
      <div class="sigma-counts" id="sigma-counts" hidden>
        <button type="button" class="sigma-panel-close sigma-counts__close"
                aria-label="Close Counts">&times;</button>
        <p class="sigma-counts__explore">${EXPLORE_COPY}</p>
        <p class="sigma-context" aria-live="polite"></p>
        <span class="sigma-frontier"></span>
        <p class="sigma-island" hidden>
          <span class="sigma-island__text">An island in the universe — no threads to other bands yet. This is the whole constellation.</span>
        </p>
        <p class="sigma-hub-groups" hidden>
          <span class="sigma-hub-groups__text"></span>
        </p>
        <p class="sigma-other-groups" hidden>
          <span class="sigma-other-groups__text"></span>
        </p>
      </div>
      <!-- Expand's popup when the view is already whole (island or fully
           expanded): the button stays home and explains itself. -->
      <p class="sigma-expand-note" id="sigma-expand-note" hidden><span class="sigma-expand-note__text" aria-live="polite"></span><button type="button" class="sigma-panel-close sigma-expand-note__close" aria-label="Close">&times;</button></p>
      <!-- The occasional moves, a line above home: present only when they
           apply, and the three words below never move for them. -->
      <div class="sigma-footer-occasional">
        <button type="button" class="sigma-footer-word sigma-hub-groups__btn" hidden></button>
        <button type="button" class="sigma-footer-word sigma-island__btn" hidden
                aria-label="Know a connection? Add it">Add it</button>
        <button type="button" class="sigma-footer-word sigma-other-groups__btn" hidden></button>
      </div>
      <!-- HOME (footer-home-v1, Aaron, 2026-12-12): three words, text only,
           same places in every constellation. Expand is never hidden -- an
           island or a whole region opens the popup above instead.
           Blabbermouth is the day's story when the feeder has one (headline
           in title/aria-label only) and blabbermouth.net itself when it does
           not, so the word is never a dead link. -->
      <div class="sigma-footer-home">
        <button type="button" class="sigma-footer-word sigma-expand-pill"
                aria-expanded="false" aria-controls="sigma-expand-note"
                aria-label="Expand — push the horizon out one degree and pull in the bands just beyond this view">Expand</button>
        <button type="button" class="sigma-footer-word sigma-counts-toggle"
                aria-expanded="false" aria-controls="sigma-counts">Counts</button>
        <div class="opening-strip" id="opening-strip">
          <a class="sigma-footer-word" id="opening-strip-link" href="https://blabbermouth.net/" target="_blank" rel="noopener noreferrer">Blabbermouth</a>
        </div>
      </div>
      <p class="sigma-legal"><a href="/privacy.html">Privacy</a><span aria-hidden="true"> &middot; </span><a href="/terms.html">Terms</a><span aria-hidden="true"> &middot; </span><button type="button" class="sigma-howto-link">How to explore</button></p>
    </div>
    <!-- graph-home-v1 (Aaron, 2026-12-21): floating 5-button nav, same
         mobile + desktop. Search / saucer playlist / home / games /
         profile. Cards pop over the graph; graph never moves. -->
    <nav class="sigma-mobile-nav" aria-label="Graph navigation">
      <div class="sigma-mobile-actions">
        <button type="button" class="sigma-mobile-act" data-mobile-act="search" aria-expanded="false" aria-controls="sigma-search-card" aria-label="Search"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/></svg>Search</button>
        <button type="button" class="sigma-mobile-act" data-mobile-act="wander" aria-label="Saucer — your playlist"><span class="sigma-mobile-badge" hidden></span><svg width="24" height="21" viewBox="0 0 28 24" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><path d="M9 11.5a5 4.6 0 0 1 10 0"/><circle cx="14" cy="8.6" r="1" fill="currentColor" stroke="none"/><ellipse cx="14" cy="13.5" rx="12.5" ry="4"/><circle cx="7.5" cy="13.8" r=".9" fill="currentColor" stroke="none"/><circle cx="14" cy="15" r=".9" fill="currentColor" stroke="none"/><circle cx="20.5" cy="13.8" r=".9" fill="currentColor" stroke="none"/><path d="M9.5 19.5h.01M14 20.8h.01M18.5 19.5h.01" stroke-width="2.2"/></svg>Saucer</button>
        <button type="button" class="sigma-mobile-act" data-mobile-act="home" aria-label="Home — back to the graph"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11.5 12 4l8 7.5"/><path d="M6.5 10v9h11v-9"/></svg>Home</button>
        <button type="button" class="sigma-mobile-act" data-mobile-act="games" aria-expanded="false" aria-controls="sigma-mobile-games" aria-label="Games"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><rect x="3" y="7" width="18" height="11" rx="5.5"/><line x1="8" y1="10.5" x2="8" y2="15"/><line x1="5.8" y1="12.7" x2="10.2" y2="12.7"/><circle cx="16" cy="11.4" r=".7" fill="currentColor"/><circle cx="18.2" cy="14" r=".7" fill="currentColor"/></svg>Games</button>
        <button type="button" class="sigma-mobile-act" data-mobile-act="more" aria-expanded="false" aria-controls="sigma-mobile-more" aria-label="Profile"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><circle cx="12" cy="9.5" r="3"/><path d="M6 19c1.4-2.6 3.6-3.9 6-3.9s4.6 1.3 6 3.9"/></svg>Profile</button>
      </div>
    </nav>
    <div class="sigma-mobile-drawer" id="sigma-search-card" role="dialog" aria-label="Search" hidden>
      <div class="sigma-drawer-head sigma-search-head"><button type="button" class="sigma-drawer-close" data-drawer-close aria-label="Close search">&#8964;</button></div>
      <div class="sigma-search-slot"></div>
      <p class="sigma-search-counts" data-search-counts></p>
      <p class="sigma-search-credit">Today&rsquo;s constellation via <a data-mobile-more="blabbermouth" href="https://blabbermouth.net/" target="_blank" rel="noopener noreferrer">Blabbermouth</a></p>
      <div class="sigma-jump">
        <div class="sigma-jump-label"><span>Jump to a band &middot; <a href="https://www.loudwire.com/" target="_blank" rel="noopener noreferrer">Loudwire</a> picks</span></div>
        <div class="sigma-jump-row" data-jump-row>
          <button type="button" class="sigma-jump-arrow" data-jump-prev aria-label="Previous Loudwire picks">&#8249;</button>
          <div class="sigma-jump-chips" data-jump-chips></div>
          <button type="button" class="sigma-jump-arrow" data-jump-next aria-label="More Loudwire picks">&#8250;</button>
        </div>
      </div>
      <div class="sigma-search-expand"><span>Expand</span>
        <div class="sigma-mobile-expand" role="group" aria-label="Expand degree">
          <button type="button" data-degree="1" aria-pressed="false">1&deg;</button>
          <button type="button" data-degree="2" aria-pressed="false">2&deg;</button>
          <button type="button" data-degree="3" aria-pressed="false">3&deg;</button>
          <button type="button" data-degree="4" aria-pressed="false">4&deg;</button>
        </div>
      </div>
    </div>
    <div class="sigma-mobile-drawer" id="sigma-mobile-games" role="menu" aria-label="Games" hidden>
      <div class="sigma-drawer-head"><span>Games</span><button type="button" class="sigma-drawer-close" data-drawer-close aria-label="Close games">&#8964;</button></div>
      <a href="/rawkle" role="menuitem"><span class="sigma-game-icon"><span class="sigma-rawkle-tiles" aria-hidden="true"><span>R</span><span>A</span><span>W</span></span></span><span class="sigma-game-name">Rawkle<span class="sigma-game-desc">Name the band in six tries</span></span></a>
      <a href="/daily" role="menuitem"><span class="sigma-game-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="5" cy="12" r="2.4"/><circle cx="19" cy="12" r="2.4"/><path d="M7.4 12h9.2"/></svg></span><span class="sigma-game-name">Daily Chain<span class="sigma-game-desc" data-daily-pair>Connect today&rsquo;s two bands</span></span></a>
      <a href="/cards" role="menuitem"><span class="sigma-game-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><rect x="4" y="6" width="12" height="15" rx="2"/><path d="M8 6V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-2"/></svg></span><span class="sigma-game-name">The Card Game<span class="sigma-game-desc">Six Degrees, dealt as cards</span></span></a>
      <a href="/fantasy" role="menuitem"><span class="sigma-game-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5l2.5 5.2 5.7.7-4.2 3.9 1.1 5.6L12 16.2l-5.1 2.7L8 13.3 3.8 9.4l5.7-.7z"/></svg></span><span class="sigma-game-name">Fantasy<span class="sigma-game-desc">Draft 5 picks &middot; $100 cap</span></span></a>
      <a href="/hinge" role="menuitem"><span class="sigma-game-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="2.2"/><path d="M12 9.8V4M12 14.2V20M9.8 12H4M14.2 12H20"/></svg></span><span class="sigma-game-name">The Hinge<span class="sigma-game-desc">Who connects two bands?</span></span></a>
      <a href="/genre-graph" role="menuitem"><span class="sigma-game-icon"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true"><circle cx="6" cy="6" r="2"/><circle cx="18" cy="8" r="2"/><circle cx="10" cy="18" r="2"/><path d="M7.8 7l8.2.7M7 7.8l2 8.2M16.5 9.7l-5 6.6"/></svg></span><span class="sigma-game-name">Genre Graph<span class="sigma-game-desc">Explore by sound</span></span></a>
    </div>
    <div class="sigma-mobile-drawer" id="sigma-mobile-more" role="menu" aria-label="Profile" hidden>
      <div class="sigma-drawer-head"><span>Profile</span><button type="button" class="sigma-drawer-close" data-drawer-close aria-label="Close profile">&#8964;</button></div>
      <button type="button" data-mobile-more="account" role="menuitem">Sign in</button>
      <button type="button" data-profile-claim role="menuitem"><span class="sigma-game-name">Claim your node<span class="sigma-game-desc">In a band? Add or edit your bands yourself</span></span></button>
      <button type="button" class="sigma-howto-link" role="menuitem">How to explore</button>
      <button type="button" data-profile-action="share" role="menuitem">Share this graph</button>
      <button type="button" data-profile-action="feedback" role="menuitem">Send feedback</button>
      <a href="https://www.instagram.com/sixdegreesofrock" target="_blank" rel="noopener noreferrer" role="menuitem">Instagram</a>
      <a href="https://www.tiktok.com/@sixdegreesofrock" target="_blank" rel="noopener noreferrer" role="menuitem">TikTok</a>
      <a href="https://www.youtube.com/@SixDegreesofRock" target="_blank" rel="noopener noreferrer" role="menuitem">YouTube</a>
      <button type="button" data-profile-sound role="menuitem" aria-pressed="false">Sound<span class="sigma-mobile-drawer__hint" data-sound-state>Off</span></button>
      <p class="sigma-profile-legal"><a href="/privacy.html">Privacy Policy</a> &middot; <a href="/terms.html">Terms</a></p>
    </div>
    <div class="sigma-mobile-toast" role="status" hidden></div>
  `;
  stage.hidden = false;
  return stage;
}

// ---------------------------------------------------------------------------
// Controller
// ---------------------------------------------------------------------------

/**
 * Boots the Sigma explorer over a master graph ({ nodes, links }).
 *
 * `mount` defaults to .graph-stage. The SVG renderer's <svg> is hidden while
 * the Sigma path owns the stage, and restored if this controller is killed —
 * the feature flag has to be reversible in a live tab.
 */

/**
 * Pull a touring hub's satellites toward the hub after the radial layout.
 *
 * When anchored on a band, a hired gun's other bands (Josh Freese → A Perfect
 * Circle, etc.) would otherwise spray across the constellation and dominate
 * it. This tucks them in around the hub so the band stays the focus.
 *
 * The hub is anyone with a TOURING membership in the anchor band -- and ALL
 * of their satellites cluster in, not just touring edges. Josh may be a full
 * member of A Perfect Circle, but on Weezer's constellation he's the hired
 * gun, so APC tucks in with the rest.
 *
 * Only the far endpoint moves, and only when it's farther out than the hub.
 * The anchor's own ring is never touched.
 *
 * Hop distances come from the depths map (same source radialLayout uses),
 * falling back to node.hop. `factor` is how much of the hub-to-satellite
 * distance survives: 0.45 pulls satellites 55% closer to their hub.
 */
/**
 * Graph-based collision resolution: operates directly on viewGraph node
 * positions after rendering. Pushes apart overlapping nodes.
 */
function resolveGraphCollisions(graph, anchorId) {
  const MIN_SEPARATION = 140;
  const ITERATIONS = 120;
  const DAMPING = 0.6;

  const ids = [];
  try {
    graph.forEachNode((nodeId) => {
      if (nodeId !== anchorId) ids.push(nodeId);
    });
  } catch (e) { return; }

  for (let iter = 0; iter < ITERATIONS; iter++) {
    let moved = false;

    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        let ax, ay, bx, by;
        try {
          ax = graph.getNodeAttribute(ids[i], 'x');
          ay = graph.getNodeAttribute(ids[i], 'y');
          bx = graph.getNodeAttribute(ids[j], 'x');
          by = graph.getNodeAttribute(ids[j], 'y');
        } catch (e) { continue; }

        if (ax == null || ay == null || bx == null || by == null) continue;

        const dx = bx - ax;
        const dy = by - ay;
        const dist = Math.hypot(dx, dy);

        if (dist < MIN_SEPARATION && dist > 0.01) {
          const push = (MIN_SEPARATION - dist) / 2 * DAMPING;
          const ux = dx / dist;
          const uy = dy / dist;
          try {
            graph.setNodeAttribute(ids[i], 'x', ax - ux * push);
            graph.setNodeAttribute(ids[i], 'y', ay - uy * push);
            graph.setNodeAttribute(ids[j], 'x', bx + ux * push);
            graph.setNodeAttribute(ids[j], 'y', by + uy * push);
          } catch (e) { continue; }
          moved = true;
        } else if (dist <= 0.01) {
          const angle = (i * 2.399963) % (Math.PI * 2);
          try {
            graph.setNodeAttribute(ids[j], 'x', bx + Math.cos(angle) * MIN_SEPARATION * DAMPING);
            graph.setNodeAttribute(ids[j], 'y', by + Math.sin(angle) * MIN_SEPARATION * DAMPING);
          } catch (e) { continue; }
          moved = true;
        }
      }
    }
    if (!moved) break;
  }
}

function clusterTouringSatellites(positions, links, nodes, depths, anchorId, factor = 0.45) {
  const hopOf = id => {
    if (depths && depths instanceof Map && depths.has(id)) return depths.get(id);
    const node = Array.isArray(nodes) ? nodes.find(n => n.id === id) : null;
    // Unknown hop: treat as far out (Infinity) so the satellite still pulls
    // in. Returning 0 would look "closer than the hub" and skip it.
    return node && typeof node.hop === 'number' ? node.hop : Infinity;
  };
  if (!Array.isArray(links)) return;
  // Hubs: member nodes with a sprawling network in this view. A hired gun like
  // Josh Freese connects to 20+ bands; left alone, his satellites spray across
  // the anchor band's constellation and he renders as a giant. We detect hubs
  // by degree, not by the TOURING tag, so this works even when the membership
  // tier isn't set in the data.
  const degree = new Map();
  links.forEach(link => {
    const [a, b] = linkEndpoints(link);
    degree.set(a, (degree.get(a) || 0) + 1);
    degree.set(b, (degree.get(b) || 0) + 1);
  });
  const nodeById = new Map((Array.isArray(nodes) ? nodes : []).map(n => [n.id, n]));
  const hubs = new Set();
  degree.forEach((d, id) => {
    if (id === anchorId) return;
    if (d < 8) return;
    const node = nodeById.get(id);
    if (node && node.type === 'band') return; // bands are never hubs
    hubs.add(id);
  });
  if (!hubs.size) return;
  const nodeIds = new Set(nodeById.keys());
  links.forEach(link => {
    const [a, b] = linkEndpoints(link);
    let hubId = null;
    let satId = null;
    if (hubs.has(a) && b !== anchorId) { hubId = a; satId = b; }
    else if (hubs.has(b) && a !== anchorId) { hubId = b; satId = a; }
    if (!hubId || !nodeIds.has(satId)) return;
    // Only pull satellites sitting farther out than their hub.
    if (hopOf(satId) <= hopOf(hubId)) return;
    // Leaf satellites only (2026-12-26, SYL): a satellite with its own
    // members/threads in view is structural -- pulling it 55% toward
    // the hub crushed Gene Hoglan's bands into the centre (crossings
    // 40->84 at 3deg, label pileup). True leaves (a hired gun's
    // otherwise-unconnected bands) still hug the hub.
    if ((degree.get(satId) || 0) > 1) return;
    const hub = positions.get(hubId);
    const sat = positions.get(satId);
    if (!hub || !sat) return;
    positions.set(satId, {
      ...sat,
      x: hub.x + (sat.x - hub.x) * factor,
      y: hub.y + (sat.y - hub.y) * factor,
    });
  });
}

export function initSigmaExplorer({
  // Reassigned by setGraph() when the page applies a filter.
  master,
  mount = null,
  doc = typeof document !== 'undefined' ? document : null,
  search = typeof window !== 'undefined' ? window.location.search : '',
  // Injectable so the address-bar sync is testable, and so a document without a
  // window (jsdom fragments, tests) simply skips it.
  win = typeof window !== 'undefined' ? window : null,
  SigmaConstructor = Sigma,
  GraphConstructor = Graph,
  // GOVERNOR LANDING BOOT ONLY (governor-landing-footer-v1): when true,
  // skip the local renderNeighborhood first paint. That first paint builds
  // a view from the view-only master, so its footer is always "19 of 19"
  // with an empty frontier — and if setGovernorView does not stick, that
  // wrong footer is the one that persists for the whole visit (the live
  // 2026-11-02 bug: fresh ?governor=1 landing stayed at 19 of 19 for
  // minutes across refreshes, while travel views showed the correct
  // 19 of 35140 footer). With the first paint skipped, the boot footer
  // can only ever come from setGovernorView's server view. Legacy and
  // travel paths pass nothing here and paint exactly as before.
  skipFirstPaint = false,
  // ROTATING OPENING CONSTELLATION (news-cycle v1): the opening anchor the
  // boot path resolved for today (highlight cycle > daily band_a), passed
  // through to resolveAnchor at the first paint. Null means "no pick" and
  // the Aaron fallback is unchanged. The governor path still resolves it
  // here (against the view-only master, which contains the anchor node) so
  // state.openingAnchorId — and therefore goHome() — lands on today's
  // band instead of Aaron.
  openingAnchor = null,
} = {}) {
  if (!doc || !master || !Array.isArray(master.nodes) || !master.nodes.length) return null;

  const host = mount || doc.querySelector('.graph-stage');
  if (!host) return null;

  injectStyles(doc);
  const stage = buildStage(doc, host);
  // HIGHLIGHT STRIP (highlight-strip-bottom-v1): the strip lives in the
  // footer template built above, but renderOpeningStrip ran during the
  // boot pick — before this stage existed. Re-apply the stored pick now
  // that the element is in the DOM. No stored pick yet leaves the
  // template's blabbermouth.net fallback in place (footer-home-v1).
  if (win && typeof win.renderOpeningStrip === 'function' && win.__openingStripPick !== undefined) {
    win.renderOpeningStrip(win.__openingStripPick);
  }
  const canvasHost = stage.querySelector('.sigma-canvas-host');
  const starfield = stage.querySelector('.sigma-starfield');
  // Twinkling-stars thinking (2026-12-12). The controller owns the 300ms
  // beat, the race token, and which outcome may paint; this wiring owns
  // only the body classes the CSS fades on. Body, not stage, because the
  // open node card lives outside the stage and dims with the rest.
  const twinkleStars = mountTwinkleStars(stage.querySelector('.sigma-twinkle-stars'), win);
  const thinking = createThinkingController({
    onShow: () => {
      doc.body.classList.remove('rbft-thinking-arrival', 'rbft-thinking-snap');
      doc.body.classList.add('rbft-thinking');
      twinkleStars.start();
    },
    onArrival: () => {
      doc.body.classList.remove('rbft-thinking');
      doc.body.classList.add('rbft-thinking-arrival');
    },
    onHide: () => {
      doc.body.classList.remove('rbft-thinking-arrival');
      twinkleStars.stop();
    },
    onRestore: () => {
      // Error: stars stop immediately and the prior constellation is
      // simply back -- the snap class kills every transition for one
      // reflow, so even a mid-fade failure never twinkles over the retry.
      twinkleStars.stop();
      doc.body.classList.add('rbft-thinking-snap');
      doc.body.classList.remove('rbft-thinking', 'rbft-thinking-arrival');
      void stage.offsetWidth;
      doc.body.classList.remove('rbft-thinking-snap');
    },
  });
  const homeStarEl = stage.querySelector('.sigma-home-star');
  const focusRingEl = stage.querySelector('.sigma-focus-ring');
  // JWST power-user satellite (v1): DOM overlay, never a graph node.
  const powerSatelliteEl = stage.querySelector('[data-jwst-satellite]');
  const powerSatelliteLabelEl = stage.querySelector('.sigma-power-satellite-label');
  const powerCardEl = stage.querySelector('.sigma-power-card');
  const powerCardNameEl = stage.querySelector('[data-jwst-card-name]');
  const powerCardListEl = stage.querySelector('[data-jwst-card-list]');
  const powerCardCloseEl = stage.querySelector('[data-jwst-card-close]');
  if (powerSatelliteEl) powerSatelliteEl.innerHTML = jwstIconSvg();
  // JWST satellite drag (offset-fix follow-up): session-only, following
  // the draggable-nodes v3 pattern — >=10px movement = a drag (moves,
  // suppresses the card), <10px + release = a tap (opens the card).
  // The drag adjusts the screen-space offset from the hub for THIS
  // SESSION ONLY: it is kept in memory keyed by satellite id, it
  // survives anchor travel within the session, and it is NOT persisted
  // — a reload resets to the default 7 o'clock offset. It never touches
  // the graph, the solver, or any node position.
  const POWER_SAT_DRAG_THRESHOLD_PX = 10;
  const powerSatelliteDragById = new Map();
  let powerSatelliteDragged = false;
  let powerSatelliteDragStart = null;
  // Shared placement for the satellite button + label, used both by
  // positionOverlays (default offset + session drag) and by drag moves.
  // The icon keeps the 24px stage clamp; the label gets its own clamp
  // so it stays fully in view near a stage edge (stage overflow:hidden
  // would otherwise clip it).
  function placePowerSatelliteAt(cx, cy, hostRect) {
    const clampedX = Math.max(24, Math.min(cx, Math.max(24, hostRect.width - 24)));
    const clampedY = Math.max(24, Math.min(cy, Math.max(24, hostRect.height - 24)));
    powerSatelliteEl.style.left = `${clampedX}px`;
    powerSatelliteEl.style.top = `${clampedY}px`;
    powerSatelliteEl.style.transform = 'translate(-50%,-50%)';
    if (powerSatelliteLabelEl) {
      const labelW = powerSatelliteLabelEl.offsetWidth || 104;
      powerSatelliteLabelEl.style.left = `${clampSatelliteLabelX(clampedX, labelW, hostRect.width)}px`;
      powerSatelliteLabelEl.style.top = `${clampedY + POWER_USER_SATELLITE_DISPLAY_PX / 2 + 7}px`;
    }
    return { x: clampedX, y: clampedY };
  }
  let powerCardSatellite = null;
  function closePowerCard() {
    powerCardSatellite = null;
    if (powerCardEl) powerCardEl.hidden = true;
  }
  function openPowerCard(satellite) {
    if (!satellite || !powerCardEl) return;
    powerCardSatellite = satellite;
    const contributions = POWER_USER_CONTRIBUTIONS_BY_SATELLITE[satellite.id] || [];
    const rows = contributionCardRows(satellite, contributions);
    if (powerCardNameEl) powerCardNameEl.textContent = `${satellite.displayName} — Power user`;
    if (powerCardListEl) {
      powerCardListEl.innerHTML = rows.length
        ? rows.map((row) => {
            const meta = [row.type, row.band, row.date, row.status].filter(Boolean).join(' · ');
            const desc = row.description ? `<p class="sigma-power-card__item-desc">${escapeHtml(row.description)}</p>` : '';
            const fix = row.fixLink ? `<p class="sigma-power-card__item-meta"><a href="${escapeHtml(row.fixLink)}">Fix</a></p>` : '';
            return `<li class="sigma-power-card__item"><div class="sigma-power-card__item-title">${escapeHtml(row.title)}</div><div class="sigma-power-card__item-meta">${escapeHtml(meta)}</div>${desc}${fix}</li>`;
          }).join('')
        : '<li class="sigma-power-card__item"><div class="sigma-power-card__item-title">No contributions yet</div><p class="sigma-power-card__item-desc">Contributions appear here when a documented bug, nav issue, or whole-graph enhancement is fixed.</p></li>';
    }
    powerCardEl.hidden = false;
  }
  if (powerSatelliteEl) {
    // Drag the satellite like any other node: press-drag past the
    // threshold moves it (session-only offset, see above); a plain tap
    // opens the card. A drag release must never open the card — the
    // flag below is set on a dragged pointerup and consumed by click.
    // No preventDefault() on pointerdown: it would break the click that
    // a tap needs. Prevention happens in pointermove, once past threshold.
    powerSatelliteEl.addEventListener('pointerdown', (event) => {
      if (event.pointerType === 'mouse' && event.button !== 0) return;
      powerSatelliteDragStart = {
        startX: event.clientX, startY: event.clientY,
        lastX: event.clientX, lastY: event.clientY,
        dragged: false,
      };
      try { powerSatelliteEl.setPointerCapture(event.pointerId); } catch (_) {}
      powerSatelliteEl.style.cursor = 'grabbing';
    });
    powerSatelliteEl.addEventListener('pointermove', (event) => {
      if (!powerSatelliteDragStart) return;
      const total = Math.hypot(
        event.clientX - powerSatelliteDragStart.startX,
        event.clientY - powerSatelliteDragStart.startY,
      );
      if (!powerSatelliteDragStart.dragged && total < POWER_SAT_DRAG_THRESHOLD_PX) return;
      powerSatelliteDragStart.dragged = true;
      const dx = event.clientX - powerSatelliteDragStart.lastX;
      const dy = event.clientY - powerSatelliteDragStart.lastY;
      powerSatelliteDragStart.lastX = event.clientX;
      powerSatelliteDragStart.lastY = event.clientY;
      const satellite = satelliteForAnchor(state.anchorId, POWER_USER_SATELLITES);
      if (satellite) {
        const prev = powerSatelliteDragById.get(satellite.id) || { x: 0, y: 0 };
        powerSatelliteDragById.set(satellite.id, { x: prev.x + dx, y: prev.y + dy });
      }
      const hostRect = canvasHost.getBoundingClientRect();
      const cur = powerSatelliteEl.getBoundingClientRect();
      placePowerSatelliteAt(cur.left + cur.width / 2 + dx, cur.top + cur.height / 2 + dy, hostRect);
      event.preventDefault();
    });
    const endPowerSatelliteDrag = () => {
      if (!powerSatelliteDragStart) return;
      if (powerSatelliteDragStart.dragged) powerSatelliteDragged = true;
      powerSatelliteDragStart = null;
      powerSatelliteEl.style.cursor = 'grab';
    };
    powerSatelliteEl.addEventListener('pointerup', endPowerSatelliteDrag);
    powerSatelliteEl.addEventListener('pointercancel', endPowerSatelliteDrag);
    powerSatelliteEl.addEventListener('click', (event) => {
      event.stopPropagation();
      if (powerSatelliteDragged) { powerSatelliteDragged = false; return; }
      const satellite = satelliteForAnchor(state.anchorId, POWER_USER_SATELLITES);
      if (satellite) openPowerCard(satellite);
    });
  }
  if (powerCardCloseEl) powerCardCloseEl.addEventListener('click', closePowerCard);
  const contextEl = stage.querySelector('.sigma-context');
  const hintEl = stage.querySelector('.sigma-hint');
  const frontierEl = stage.querySelector('.sigma-frontier');
  const islandEl = stage.querySelector('.sigma-island');
  const islandBtn = stage.querySelector('.sigma-island__btn');
  const otherGroupsEl = stage.querySelector('.sigma-other-groups');
  const otherGroupsTextEl = stage.querySelector('.sigma-other-groups__text');
  const otherGroupsBtn = stage.querySelector('.sigma-other-groups__btn');
  // FIRST-GROUP ORDERING: hub member-group row (see stage markup).
  const hubGroupsEl = stage.querySelector('.sigma-hub-groups');
  const hubGroupsTextEl = stage.querySelector('.sigma-hub-groups__text');
  const hubGroupsBtn = stage.querySelector('.sigma-hub-groups__btn');
  const countsEl = stage.querySelector('.sigma-counts');
  const countsToggle = stage.querySelector('.sigma-counts-toggle');
  const expandNoteEl = stage.querySelector('.sigma-expand-note');
  const expandNoteTextEl = stage.querySelector('.sigma-expand-note__text');
  // Counts panel: collapsed by default, the visitor's choice remembered.
  // persist=false is for messages that must be seen (retry, search miss):
  // the panel opens for the moment without rewriting their preference.
  // countsForcedOpen remembers that distinction so dismissing a forced
  // message (x, outside tap, Escape, or the word itself) does not rewrite
  // the preference either -- closing the retry note is not a vote about
  // Counts, and it must never trap anyone: governorFailed and the pending
  // fetch stand, so tapping the constellation still retries.
  let countsForcedOpen = false;
  function setCountsOpen(open, persist = true) {
    if (!countsEl || !countsToggle) return;
    countsForcedOpen = Boolean(open && !persist);
    countsEl.hidden = !open;
    countsToggle.setAttribute('aria-expanded', String(Boolean(open)));
    if (open && expandNoteEl) { expandNoteEl.hidden = true; const b = stage.querySelector('.sigma-expand-pill'); if (b) b.setAttribute('aria-expanded', 'false'); }
    if (persist) {
      try { window.localStorage.setItem('rbft:graph-counts-open', open ? '1' : '0'); } catch (e) { /* private mode */ }
    }
    updateLabelBlocking();
  }
  // The one user-close for Counts, shared by the x, the word, an outside
  // tap, and Escape: a normal close is remembered exactly like the toggle
  // always was; a forced message closes without touching the preference.
  function closeCountsPanel() {
    if (!countsEl || countsEl.hidden) return;
    setCountsOpen(false, !countsForcedOpen);
  }
  function closeExpandNote() {
    if (!expandNoteEl || expandNoteEl.hidden) return;
    expandNoteEl.hidden = true;
    const b = stage.querySelector('.sigma-expand-pill');
    if (b) b.setAttribute('aria-expanded', 'false');
    updateLabelBlocking();
  }
  if (countsToggle) {
    let remembered = null;
    try { remembered = window.localStorage.getItem('rbft:graph-counts-open'); } catch (e) { /* private mode */ }
    if (remembered === '1' && countsEl) {
      countsEl.hidden = false;
      countsToggle.setAttribute('aria-expanded', 'true');
    }
    countsToggle.addEventListener('click', () => {
      if (countsEl.hidden) setCountsOpen(true);
      else closeCountsPanel();
    });
  }
  const countsCloseEl = stage.querySelector('.sigma-counts__close');
  if (countsCloseEl) countsCloseEl.addEventListener('click', closeCountsPanel);
  const expandNoteCloseEl = stage.querySelector('.sigma-expand-note__close');
  if (expandNoteCloseEl) expandNoteCloseEl.addEventListener('click', closeExpandNote);
  // Whether a scene/genre/recent filter is narrowing the tree -- read from
  // the page, same rule as syncFilterState(), so the two cannot drift.
  function graphFiltersActive() {
    const recentChip = doc.querySelector('.tool-chip[data-action="recent"]');
    const scene = doc.querySelector('#scene-filter');
    const genre = doc.querySelector('#genre-filter');
    return Boolean(
      (recentChip && recentChip.getAttribute('aria-pressed') === 'true') ||
      (scene && scene.value && scene.value !== 'all') ||
      (genre && genre.value && genre.value !== 'all')
    );
  }
  // The page's Add / Share / Feedback panels live INSIDE the toolbar that stands
  // down for the Sigma chrome, so hiding the toolbar hid the panels too and the
  // new pills opened nothing. They are moved onto the stage for the duration and
  // put back by destroy(), which keeps their existing handlers intact -- listeners
  // are bound to the elements, not to where they sit in the tree.
  const RELOCATED_PANELS = ['#add-band-popover', '#share-popover', '#feedback-popover'];
  // The page's real filter widgets, moved into the stage's filter panel. Moving
  // them rather than rebuilding them keeps their existing change handlers -- and
  // therefore one filtering implementation instead of two that drift apart.
  const RELOCATED_FILTERS = [
    { slot: 'scene', selector: '#scene-filter', label: 'Scene' },
    { slot: 'genre', selector: '#genre-filter', label: 'Genre' },
  ];
  const relocated = [];

  RELOCATED_PANELS.forEach(selector => {
    const panel = doc.querySelector(selector);
    if (!panel || !panel.parentNode) return;
    relocated.push({ panel, parent: panel.parentNode, next: panel.nextSibling });
    stage.appendChild(panel);
  });

  // Node ids whose label would collide with the chrome. See updateLabelBlocking.
  const homeLabelEl = stage.querySelector('.sigma-home-label');

  // Lives in the page's .graph-stage rather than this stage, so it is looked up
  // from the document.
  const nodeCardEl = doc.querySelector('.node-card');
  const heroEl = stage.querySelector('.sigma-hero');
  const footerEl = stage.querySelector('.sigma-footer');
  const filterPanel = stage.querySelector('.sigma-filters');
  RELOCATED_FILTERS.forEach(({ slot, selector, label }) => {
    const field = doc.querySelector(selector);
    const target = filterPanel.querySelector(`[data-slot="${slot}"]`);
    if (!field || !target || !field.parentNode) return;
    relocated.push({ panel: field, parent: field.parentNode, next: field.nextSibling });
    const caption = doc.createElement('label');
    caption.textContent = label;
    caption.setAttribute('for', field.id);
    target.appendChild(caption);
    target.appendChild(field);
  });

  const actionRow = stage.querySelector('.sigma-actions');
  const menuToggle = stage.querySelector('.sigma-menu-toggle');
  const actionButtons = new Map(
    [...stage.querySelectorAll('.sigma-action')].map(el => [el.dataset.key, el])
  );
  const tip = stage.querySelector(`#${TIP_ID}`);
  const expandBtn = stage.querySelector('.sigma-expand-pill');
  const form = stage.querySelector('.sigma-prompt form');
  const input = stage.querySelector('.sigma-prompt input');
  const suggestBox = stage.querySelector('#sigma-search-suggest');
  // The full result objects currently offered in the custom suggestion
  // dropdown (UUID, type, city, band context -- never names alone, or a
  // same-name row cannot be told apart or opened exactly), and which row
  // the arrow keys have highlighted (-1 = none).
  let suggestResults = [];
  let suggestActive = -1;
  let suggestBlurTimer = null;

  const svg = doc.getElementById('graph-svg');
  const svgDisplayBefore = svg ? svg.style.display : null;
  if (svg) svg.style.display = 'none';
  // Retires the page's duplicate controls for as long as this renderer is up.
  doc.body.classList.add(BODY_ACTIVE_CLASS);

  // Reassignable, not const: setGraph() swaps all five when a filter changes.
  let adjacency = buildAdjacency(master.nodes, master.links);
  let masterById = new Map(master.nodes.map(node => [node.id, node]));
  // Computed once: updateChrome() runs on every view change, and this does not.
  let bandNames = master.nodes.filter(node => node.type === 'band').map(node => node.id);
  // Pre-computed once: every band's display name, for filter-as-you-type search.
  // The suggestion list only holds 800 options, so without this, bands N-Z
  // would never appear as suggestions (e.g. typing "weezer" would never
  // suggest Weezer).
  const allBandDisplayNames = [...new Set(bandNames.map(displayNameForId))];
  // Diacritic-folded twin of the list above: per-keystroke matching compares
  // folded strings so "husker du" matches "Hüsker Dü". Folded once here, not
  // per keystroke, because NFD over 6,000 names on every input event is waste.
  const foldedBandDisplayNames = allBandDisplayNames.map(name => normalizeSearchKey(name));
  // Member (musician) names for the suggestion dropdown: same treatment as
  // bands above, so typing "chris sh" suggests Chris Shinn. (2026-10-12)
  const allMemberDisplayNames = [...new Set(
  master.nodes.filter(node => node.type === 'person').map(node => displayNameForId(node.id))
  )];
  const foldedMemberDisplayNames = allMemberDisplayNames.map(name => normalizeSearchKey(name));
  // Same-name people (same-name-people-v1): the deduped name list above
  // would offer ONE "Amy Lee" row that cannot say which Amy. People whose
  // plain name collides get object rows instead (localId + city /
  // instrument / own bands, exactly the governor picker shape), and the
  // plain-name string row is suppressed for that name.
  const personNameCounts = new Map();
  for (const node of master.nodes) {
    if (node.type !== 'person') continue;
    const key = normalizeSearchKey(node.name || displayNameForId(node.id));
    personNameCounts.set(key, (personNameCounts.get(key) || 0) + 1);
  }
  // Solo-name collisions (Devin Townsend band vs person, Jeremy Enigk):
  // the plain name is two nodes, so both get labeled object rows resolving
  // by localId, exactly like same-name people. Server picker already does
  // this; the local path used to offer two identical plain strings.
  const bandNameKeys = new Set(master.nodes
    .filter(node => node.type === 'band')
    .map(node => normalizeSearchKey(node.name || displayNameForId(node.id))));
  const soloNameKeys = new Set(master.nodes
    .filter(node => node.type === 'person'
      && bandNameKeys.has(normalizeSearchKey(node.name || displayNameForId(node.id))))
    .map(node => normalizeSearchKey(node.name || displayNameForId(node.id))));
  const collidingMemberSuggestions = master.nodes
    .filter(node => node.type === 'person'
      && (personNameCounts.get(normalizeSearchKey(node.name || displayNameForId(node.id))) > 1
        || soloNameKeys.has(normalizeSearchKey(node.name || displayNameForId(node.id)))))
    .map(node => ({
      localId: node.id,
      name: node.name || displayNameForId(node.id),
      type: 'member',
      city: node.city || null,
      state: node.state || null,
      country: node.country || null,
      instrument1: node.instrument1 || null,
      contextBands: [...new Set(
        master.links
          .filter(link => linkEndpoints(link)[1] === node.id)
          .map(link => {
            const band = masterById.get(linkEndpoints(link)[0]);
            return band ? (band.name || displayNameForId(band.id)) : null;
          })
          .filter(Boolean)
      )].sort().slice(0, 3),
      solo: false,
    }));
  const foldedCollidingMemberNames = collidingMemberSuggestions
    .map(entry => normalizeSearchKey(entry.name));
  const collidingMemberIds = new Set(collidingMemberSuggestions.map(entry => entry.localId));
  const collidingBandSuggestions = master.nodes
    .filter(node => node.type === 'band'
      && soloNameKeys.has(normalizeSearchKey(node.name || displayNameForId(node.id))))
    .map(node => ({
      localId: node.id,
      name: node.name || displayNameForId(node.id),
      type: 'band',
      city: node.city || null,
      state: node.state || null,
      country: node.country || null,
      solo: true,
    }));
  const foldedCollidingBandNames = collidingBandSuggestions
    .map(entry => normalizeSearchKey(entry.name));
  // Also computed once per filter, not per view: which nodes can reach which
  // others depends on the filtered graph's shape, not on where the anchor is.
  let components = getConnectedComponents(master.nodes, master.links, adjacency);

  // The silver ringed star belongs to ONE musician -- the project's default
  // anchor -- not to "wherever the camera happens to be". Someone who lands on
  // a shared Mudhoney link and then wanders into Aaron's corner should still
  // see him as the distinctive star. The current focus gets a quieter cyan
  // focus ring instead (see positionOverlays).
  const homeStarNode = master.nodes.find(
    node => normalizeAnchorKey(node.id) === normalizeAnchorKey(NEIGHBORHOOD_BUDGET.DEFAULT_ANCHOR)
  );
  const homeStarId = homeStarNode ? homeStarNode.id : null;

  // Canonical Graphology graph for the whole data set. Sigma only ever gets
  // the capped view graph; this one backs traversal, expansion and (next
  // milestone) Six Degrees shortest paths.
  const canonical = toGraphologyGraph(master, GraphConstructor);

  const state = {
    displacedAnchorId: null,
    labelBlocked: new Set(),
    labelPlacements: new Map(), // id -> {side, offsetY} thread-avoiding placement
    labelPlacementKey: '',
    openingCardPending: false,
    anchorId: null,
    anchorSource: 'none',
    maxNodes: NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES,
    maxHops: NEIGHBORHOOD_BUDGET.MAX_HOPS,
    view: null,
    selection: null,          // { id, type }
    highlightNodes: new Set(),
    highlightEdges: new Set(),
    highlightColor: null,
    // Sigma node sizes are in screen pixels while the camera fits the whole
    // view, so a 200-node neighborhood draws the same size dots at a much
    // tighter spacing than a 40-node one. Scaling size with density keeps the
    // gaps between nodes readable as views grow.
    sizeScale: 1,
    isNarrowViewport: false, // set by applySizeScale; reduceEdge reads it
    layoutExtent: 0,
    // Exposed so scripts/layout-audit.mjs can catch a phantom overlay: a star
    // drawn for a node that is not in the current view.
    homeStarId: null,
    // Which component's node ids (as its componentKey()) "Show next group"
    // has already sent the visitor to this filter, so repeated clicks tour
    // every disconnected group instead of ping-ponging between the two
    // largest. Reset whenever setGraph() changes the filtered graph.
    visitedComponentKeys: new Set(),
    // The anchor "Show next group" jumps to, recomputed on every render.
    nextGroupAnchor: null,
    // GOVERNOR (flag-gated layer; inert when false): the client holds one
    // server view at a time, never the corpus. governorTotalNodes is the
    // server's universe size for chrome counts; governorGroups is the cached
    // /api/graph-groups list; governorVisitedGroupAnchors tours it.
    governor: governorFromSearch(search),
    governorTotalNodes: null,
    governorCurrentComponentNodeCount: null,
    governorGroups: [],
    governorVisitedGroupAnchors: new Set(),
    governorFailed: false,
    governorPending: null,
    governorSearchTimer: null,
    governorFiltersDisabled: false,
    // FIRST-GROUP ORDERING: which hub-group window of the anchor's ordered
    // neighbors is shown (0-based; server-clamped). Reset on every anchor
    // change; Expand keeps it (same anchor). hubGroupInfo arrives with the
    // view (server) or from the local traversal.
    hubGroup: 0,
    hubGroupInfo: null,
  };

  state.homeStarId = homeStarId;

  const viewGraph = new GraphConstructor({ type: 'undirected', multi: false, allowSelfLoops: false });

  const renderer = new SigmaConstructor(viewGraph, canvasHost, {
    // The two border programs from the design legend. 'circle' is Sigma's own and
    // stays the default, so a node with no `type` renders exactly as before --
    // bands, the home star's tiny under-node, and anyone with no role in view.
    nodeProgramClasses: {
      [NODE_TYPES.RINGED]: RINGED_PROGRAM,
      [NODE_TYPES.HOLLOW]: HOLLOW_PROGRAM,
    },
    // 2.5D contract: pan and zoom only. Sigma's camera rotation stays off.
    enableCameraRotation: false,
    // Deliberately tiny: framingRatio() zooms in hard on big views, and a floor
    // here would silently cap that zoom and let nodes touch again.
    minCameraRatio: 0.005,
    maxCameraRatio: 4,
    labelFont: 'Satoshi, system-ui, sans-serif',
    labelColor: { color: '#c8d3e0' },
    // Overwritten per view by applyLabelSettings(); these are the opening
    // defaults so the very first frame is not label-less.
    ...labelSettings({ visibleCount: 0, smallestNodeSize: SMALLEST_NODE_SIZE }),
    // Per-node label colour, so dimmed nodes keep their NAME while losing
    // emphasis. Stripping labels on dim made names appear only on click.
    labelColor: { attribute: 'labelColor', color: '#c8d3e0' },
    defaultEdgeColor: EDGE_COLOR,
    hideEdgesOnMove: true,
    hideLabelsOnMove: true,
    // Replaces the white default hover plate; see drawHover.
    defaultDrawNodeHover: drawHover,
    // Outward labels (2026-11-07): replaces Sigma's always-right default label
    // draw; see drawOutwardLabel. NOTE: Sigma 3.0.3 has no `labelRenderer`
    // setting — the hook is `defaultDrawNodeLabel` (same (context, data,
    // settings) signature). The plan-back's `labelRenderer` name was wrong.
    defaultDrawNodeLabel: drawOutwardLabel,
    nodeReducer: (id, attrs) => reduceNode(id, attrs),
    edgeReducer: (edge, attrs) => reduceEdge(edge, attrs),
  });

  // -- reducers -------------------------------------------------------------

  function reduceNode(id, attrs) {
    const style = KIND_STYLE[attrs.kind] || KIND_STYLE[NODE_KINDS.PLANET];
    // Size from kind, colour from role. A person whose role is known overrides
    // the kind colour, which is what lets a founder read as a founder even when
    // they are a constellation -- `bandCount > 1` used to win outright and paint
    // every multi-band musician the same purple regardless of what they did.
    const roleStyle = attrs.role ? ROLE_STYLE[attrs.role] : null;
    const res = {
      ...attrs,
      size: (attrs.size || style.size) * state.sizeScale,
      // Aaron's gold/blue scheme (2026-10-12): attrs.color set in addNode wins;
      // fall back to role/style only when not set.
      color: attrs.color || (roleStyle && roleStyle.color) || style.color,
    };
    // The anchor's visual identity is the DOM ringed star overlay; the WebGL
    // node underneath is kept tiny and label-free so they don't fight.
    if (attrs.kind === NODE_KINDS.HOME_STAR) {
      res.size = 6;
      res.color = HOME_STAR_STYLE.color;
      res.label = '';
      return res;
    }
    // A name that would be drawn across the wordmark, the search field or the
    // footer is dropped: chrome text wins over a node label. Computed from
    // geometry in updateLabelBlocking(), not from what is currently drawn, so it
    // cannot oscillate frame to frame.
    if (state.labelBlocked.has(id)) res.label = '';
    if (state.highlightNodes.size) {
      if (state.highlightNodes.has(id) || id === (state.selection && state.selection.id)) {
        res.color = state.highlightColor;
        res.size = res.size * HIGHLIGHT_GROWTH;
        res.zIndex = 2;
      } else {
        // Dim, but keep the name: a highlight should answer "who else is
        // connected", not blank out the rest of the constellation.
        res.color = DIM_NODE_COLOR;
        res.labelColor = DIM_LABEL_COLOR;
      }
    }
    return res;
  }

  // The hub for outward labels is the view anchor (state.anchorId), NOT the
  // home star: Aaron's node sits wherever the layout puts him, while the
  // constellation is organised around the anchor. Returned in VIEWPORT pixels:
  // getNodeDisplayData() reports framed-graph coordinates (unit square), NOT
  // screen pixels, so the anchor's graph position goes through
  // graphToViewport() — the same conversion the blocker uses for every node.
  // Live lookup per call — a single matrix multiply — so a label never draws
  // with a stale hub x after a camera move: labels draw during the render
  // pass, before afterRender would refresh a per-frame cache, so a cache
  // would lag one frame. No anchor, or the anchor not in this view, -> null
  // -> every label reads right, which is the pre-outward behaviour.
  function hubViewportX() {
    if (!state.anchorId || !viewGraph.hasNode(state.anchorId)) return null;
    const point = renderer.graphToViewport({
      x: viewGraph.getNodeAttribute(state.anchorId, 'x'),
      y: viewGraph.getNodeAttribute(state.anchorId, 'y'),
    });
    return point ? point.x : null;
  }

  // Preferred label side before thread avoidance: the anchor keeps its
  // anchor-label-v1 rule (left only when every neighbour sits right);
  // every other node prefers outward from the hub. Graph coordinates
  // decide -- the camera never rotates, so graph left/right is screen
  // left/right.
  function preferredLabelSideFor(nodeId) {
    if (!nodeId || nodeId !== state.anchorId || !viewGraph.hasNode(nodeId)) return undefined;
    const neighborXs = [];
    viewGraph.forEachNeighbor(nodeId, neighbor => {
      neighborXs.push(viewGraph.getNodeAttribute(neighbor, 'x'));
    });
    return anchorLabelSide({
      anchorX: viewGraph.getNodeAttribute(nodeId, 'x'),
      neighborXs,
    });
  }

  // The shared label placement (2026-12-19): side + vertical dodge chosen
  // by updateLabelBlocking() so no thread runs through the text, starting
  // from the preferred side above. Canvas draw, hover plate, blocker and
  // the label hit test all read this one decision, so the box measured,
  // drawn and clicked is the same box. Before the first blocking pass
  // there is no placement yet and the preferred side stands alone.
  function labelPlacementFor(nodeId) {
    return state.labelPlacements.get(nodeId) || null;
  }
  function labelSideFor(nodeId) {
    const placement = labelPlacementFor(nodeId);
    return placement ? placement.side : preferredLabelSideFor(nodeId);
  }
  function labelOffsetYFor(nodeId) {
    const placement = labelPlacementFor(nodeId);
    return placement ? placement.offsetY : 0;
  }

  /**
   * Outward label draw (2026-11-07): Sigma's `defaultDrawNodeLabel`.
   *
   * Same geometry as Sigma's default drawDiscNodeLabel, except the side comes
   * from outwardLabelBox() — left of the hub the name runs left, ending at
   * node.x - size - 3, instead of always starting at node.x + size + 3. The
   * box the blocker measures and the box drawn here are the same object from
   * the same helper, so measure and draw cannot drift. Colour resolution is
   * copied from the default (per-node labelColor attribute, so dimmed nodes
   * keep their name at DIM_LABEL_COLOR) and the font/baseline are identical.
   * The anchor's own DOM label is untouched; the anchor node's canvas label
   * takes labelSideFor() -- left only when every neighbour sits right.
   */
  function drawOutwardLabel(context, data, settings) {
    if (!data.label) return;
    const size = settings.labelSize || 12;
    const font = settings.labelFont || 'Satoshi, system-ui, sans-serif';
    const weight = settings.labelWeight || 'normal';
    const color = settings.labelColor.attribute
      ? data[settings.labelColor.attribute] || settings.labelColor.color || '#000'
      : settings.labelColor.color;
    context.fillStyle = color;
    context.font = `${weight} ${size}px ${font}`;
    const box = outwardLabelBox({
      x: data.x,
      y: data.y,
      nodeSize: data.size,
      label: data.label,
      hubX: hubViewportX(),
      labelSide: labelSideFor(data.key),
      labelOffsetY: labelOffsetYFor(data.key),
      labelSize: size,
      measureText: text => context.measureText(text),
    });
    context.textAlign = box.side === 'left' ? 'right' : 'left';
    context.fillText(data.label, box.side === 'left' ? box.right : box.left, box.baseline);
    context.textAlign = 'left';
  }

  /**
   * Draws the hover treatment for a node: a dark rounded plate behind the label,
   * a hairline cyan edge, and a soft glow behind the node.
   *
   * Signature is Sigma's `defaultDrawNodeHover(context, data, settings)`.
   * Inner function (not module-level) because the plate must follow the
   * outward label: the side comes from outwardLabelBox() via the live hub x,
   * the same helper the blocker and the label renderer use.
   */
  function drawHover(context, data, settings) {
    const size = settings.labelSize || 12;
    const font = settings.labelFont || 'Satoshi, system-ui, sans-serif';
    const weight = settings.labelWeight || 'normal';
    const label = data.label;

    context.font = `${weight} ${size}px ${font}`;

    // Glow behind the node, so hovering reads as "this one" even without a label.
    context.beginPath();
    context.fillStyle = HOVER_GLOW;
    context.arc(data.x, data.y, data.size + 7, 0, Math.PI * 2);
    context.closePath();
    context.fill();

    if (!label) return;

    const width = context.measureText(label).width;
    const paddingX = 10;
    const paddingY = 6;
    const plateHeight = size + paddingY * 2;
    // The plate mirrors the right-side plate around the label box: 3px past
    // the label on the node side, 2*paddingX - 3 past it on the far side, so
    // the underlying label is covered completely whichever side it sits on.
    // (Right side: plate [box.left - 3, box.right + 2*paddingX - 3] — the
    // exact geometry the old code had. Left side is the mirror image.)
    const box = outwardLabelBox({
      x: data.x,
      y: data.y,
      nodeSize: data.size,
      label,
      hubX: hubViewportX(),
      labelSide: labelSideFor(data.key),
      labelOffsetY: labelOffsetYFor(data.key),
      labelSize: size,
      measureText: text => context.measureText(text),
    });
    const left = box.side === 'left'
      ? box.right + 3 - width - paddingX * 2
      : box.left - 3;
    const top = data.y + labelOffsetYFor(data.key) - plateHeight / 2;
    const radius = plateHeight / 2;

    context.beginPath();
    context.fillStyle = HOVER_PLATE_FILL;
    context.strokeStyle = HOVER_PLATE_EDGE;
    context.lineWidth = 1;
    // Rounded rectangle; roundRect is not available everywhere, so it is drawn by
    // hand from arcs.
    const right = left + width + paddingX * 2;
    const bottom = top + plateHeight;
    context.moveTo(left + radius, top);
    context.lineTo(right - radius, top);
    context.arcTo(right, top, right, top + radius, radius);
    context.lineTo(right, bottom - radius);
    context.arcTo(right, bottom, right - radius, bottom, radius);
    context.lineTo(left + radius, bottom);
    context.arcTo(left, bottom, left, bottom - radius, radius);
    context.lineTo(left, top + radius);
    context.arcTo(left, top, left + radius, top, radius);
    context.closePath();
    context.fill();
    context.stroke();

    context.fillStyle = HOVER_LABEL_COLOR;
    if (box.side === 'left') {
      context.textAlign = 'right';
      context.fillText(label, right - paddingX - 2, data.y + labelOffsetYFor(data.key) + size / 3);
    } else {
      context.textAlign = 'left';
      context.fillText(label, left + paddingX + 2, data.y + labelOffsetYFor(data.key) + size / 3);
    }
    context.textAlign = 'left';
  }

  function reduceEdge(edge, attrs) {
    // One quiet colour at rest, for every thread whatever its role. Gold and
    // electric blue are reserved for selection: gold when a member is clicked,
    // electric blue when a band is clicked.
    //
    // Touring threads are the exception: a hired gun's starburst (Josh Freese
    // and a dozen bands) should whisper, not shout. Thinner and more
    // transparent at rest, sunk even further when another selection dims the
    // graph -- but fully present when the touring member is the selection.
    const isTouring = attrs.role === MEMBERSHIP_ROLES.TOURING;
    // Narrow viewports thin the lines with the nodes (see
    // MOBILE_WEIGHT_FACTOR). Selection stays full-weight: it is transient,
    // and focus should still pop against the thinned rest.
    const w = state.isNarrowViewport ? MOBILE_WEIGHT_FACTOR : 1;
    if (!state.highlightEdges.size) {
      return isTouring
        ? { ...attrs, color: state.isNarrowViewport ? 'rgba(125,142,160,0.16)' : 'rgba(125,142,160,0.28)', size: (state.isNarrowViewport ? 0.45 : 0.6) * w }
        : { ...attrs, color: state.isNarrowViewport ? MOBILE_EDGE_COLOR : EDGE_COLOR, size: (state.isNarrowViewport ? 0.7 : 1) * w };
    }
    if (state.highlightEdges.has(edge)) {
      return { ...attrs, color: state.highlightColor, size: 2.2, zIndex: 1 };
    }
    return isTouring
      ? { ...attrs, color: 'rgba(120,134,150,0.05)', size: 0.5 * w }
      : { ...attrs, color: 'rgba(120,134,150,0.10)', size: 0.8 * w };
  }

  // -- sizing ---------------------------------------------------------------

  // How far out to sit for the current view: fit everything when that is
  // legible, otherwise show a region at a usable scale and let people pan.
  /**
   * How much of the canvas the chrome is sitting on, top and bottom, in pixels.
   *
   * The starfield is the whole page, so the hero and footer float over the
   * drawing. Framing to the full viewport therefore aimed the graph at a
   * rectangle whose top and bottom strips are occupied: nodes landed under the
   * wordmark and the footer, and their names had to be suppressed to avoid
   * printing through the text. Measuring the chrome instead lets the graph be
   * framed into the space that is actually free.
   */
  function chromeInsets() {
    const host = canvasHost.getBoundingClientRect();
    const MARGIN = 12;
    const measure = el => {
      if (!el || el.hidden) return 0;
      const r = el.getBoundingClientRect();
      return r.width && r.height ? r : 0;
    };
    const hero = measure(heroEl);
    const footer = measure(footerEl);
    let bottom = footer ? Math.max(0, host.bottom - footer.top) + MARGIN : 0;
    // Mobile (Aaron, 2026-12-20): the constellation lives in the sky
    // ABOVE the bio card. The two-tier bottom nav and the open card are
    // chrome too -- framing must clear them, not centre behind them.
    // Card hidden: only the nav claims space, graph reclaims the rest.
    // Desktop untouched (card docks to the side there).
    // Floater claims bottom space on desktop too (Aaron, 2026-12-22):
    // corner-to-corner fit otherwise drops bottom nodes behind the pill.
    const nav = measure(stage.querySelector('.sigma-mobile-nav'));
    if (nav) bottom = Math.max(bottom, Math.max(0, host.bottom - nav.top) + MARGIN);
    if (host.width > 0 && host.width <= NARROW_VIEWPORT_PX) {
      if (nodeCardEl && nodeCardEl.classList.contains('is-open')
          && !nodeCardEl.classList.contains('node-card--nav-hidden')) {
        const card = measure(nodeCardEl);
        if (card) bottom = Math.max(bottom, Math.max(0, host.bottom - card.top) + 28);
      }
    }
    return {
      top: hero ? Math.max(0, hero.bottom - host.top) + MARGIN : 0,
      bottom,
    };
  }

  /** The rectangle the graph is allowed to occupy, in canvas pixels. */
  function safeArea() {
    const host = canvasHost.getBoundingClientRect();
    const insets = chromeInsets();
    // Never let the chrome claim so much that there is nothing left to draw in;
    // a very short window keeps a usable band in the middle.
    // Card open on mobile: the free sky above it can be well under 45%
    // of the screen; flooring there inflated the band and framed the
    // constellation behind the card (Aaron, 2026-12-21). Trust the
    // measured insets then, with a lower sanity floor.
    const cardOpen = host.width > 0 && host.width <= NARROW_VIEWPORT_PX
      && nodeCardEl && nodeCardEl.classList.contains('is-open')
      && !nodeCardEl.classList.contains('node-card--nav-hidden');
    const height = Math.max(host.height * (cardOpen ? 0.30 : 0.45), host.height - insets.top - insets.bottom);
    const top = Math.min(insets.top, Math.max(0, host.height - height));
    return { width: host.width, height, top, hostHeight: host.height };
  }

  /**
   * Camera y shift, in framed graph units, that puts the middle of the drawing in
   * the middle of the space the chrome leaves free rather than the middle of the
   * window.
   *
   * Converted through viewportToFramedGraph rather than derived from the ratio,
   * because that mapping already accounts for the current zoom and for Sigma's
   * own framing of the graph into a unit square.
   */
  function cameraOffsetY(targetRatio = null) {
    const area = safeArea();
    const deltaPx = (area.top + area.height / 2) - area.hostHeight / 2;
    if (!deltaPx) return 0;
    const from = renderer.viewportToFramedGraph({ x: 0, y: 0 });
    const to = renderer.viewportToFramedGraph({ x: 0, y: 100 });
    let perPixel = (to.y - from.y) / 100;
    if (!Number.isFinite(perPixel) || !perPixel) return 0;
    // The mapping above describes the CURRENT zoom, but callers apply this shift
    // in the same setState as a new ratio. Framed units per pixel scale with the
    // ratio, so without this the shift was computed at the wrong zoom and
    // overshot -- by half again as much on a short window.
    const current = renderer.getCamera().getState().ratio || 1;
    if (targetRatio && Number.isFinite(targetRatio) && current) {
      perPixel *= targetRatio / current;
    }
    // Moving the camera's centre UP in framed space moves the drawing DOWN on
    // screen, hence the negation.
    return -deltaPx * perPixel;
  }

  /**
   * The ratio at which a view counts as "fitted".
   *
   * Deliberately NOT loosened to make the whole drawing fit the band between the
   * hero and the footer, which was the obvious next move and measured worse:
   * zooming out to clear the chrome pulls the nodes closer together, so labels
   * start colliding with EACH OTHER instead. On a 1440x900 window that traded 2
   * hidden names for 5. The graph is centred in the band instead, and the few
   * names that still land under the chrome are dropped by updateLabelBlocking().
   */
  function fitRatio() {
    return FRAMED_RATIO;
  }

  // Landing fit (2026-10-24, Aaron's call): every landing frames the whole
  // current view -- nodes AND labels -- inside the free band with breathing
  // room, so the constellation never arrives clipped at the screen edges.
  // Manual zoom-in is the visitor's choice after landing; the first land
  // itself always shows the whole constellation, crowded views included
  // (they land small; zoom in for detail). This supersedes the old
  // legibility-region framing, which showed a clipped region whenever the
  // view looked crowded.
  //
  // Margin is 10% of each band dimension -- about half the margins in
  // Aaron's 2026-10-24 reference screenshot, so the constellation is
  // maximized while keeping clear breathing room. Labels get their own
  // allowance (12% of the shorter band side, clamped 48..120px per side)
  // because label text runs past node rims and the old node-only fit
  // clipped names at the edges.
  // Desktop corner-to-corner (Aaron, 2026-12-22): 3.5% margin with
  // measured label widths (below) replaces the old 10% + flat 48-120px
  // allowance that left bigger constellations compressed mid-screen.
  const LANDING_MARGIN = 0.035;

  // Camera state { x, y, ratio } that frames the current view, or null when
  // the view can't be measured yet (no display data). The caller falls back
  // to the framed-centre fit state on null.
  // Portrait aspect stretch: narrow skies get vertical spread so the
  // constellation fills the frame (see stretchPositionsY).
  function stretchForPortrait(positions) {
    const rect = canvasHost.getBoundingClientRect();
    if (!(rect.width > 0)) return;
    // Desktop corner-to-corner (Aaron, 2026-12-22): wide windows get the
    // landscape mirror -- square/dense layouts stretch X toward the
    // corners instead of sitting compressed height-bound mid-screen.
    // Already-wide sparse layouts get factor 1 (unchanged).
    if (rect.width > NARROW_VIEWPORT_PX) {
      let dMinX = Infinity, dMinY = Infinity, dMaxX = -Infinity, dMaxY = -Infinity;
      positions.forEach(pt => {
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
        dMinX = Math.min(dMinX, pt.x); dMaxX = Math.max(dMaxX, pt.x);
        dMinY = Math.min(dMinY, pt.y); dMaxY = Math.max(dMaxY, pt.y);
      });
      const dArea = safeArea();
      const dFactor = landscapeStretchFactor({
        minX: dMinX, minY: dMinY, maxX: dMaxX, maxY: dMaxY,
        availW: dArea.width, availH: dArea.height,
      });
      stretchPositionsX(positions, dFactor);
      return;
    }
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    positions.forEach(pt => {
      if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
      minX = Math.min(minX, pt.x); maxX = Math.max(maxX, pt.x);
      minY = Math.min(minY, pt.y); maxY = Math.max(maxY, pt.y);
    });
    const area = safeArea();
    // Wide layout on a portrait sky: turn the long axis vertical first,
    // then stretch what remains. Recompute bounds after rotation.
    if ((maxX - minX) > (maxY - minY) * 1.3) {
      rotatePositions90(positions);
      minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
      positions.forEach(pt => {
        if (!pt || !Number.isFinite(pt.x) || !Number.isFinite(pt.y)) return;
        minX = Math.min(minX, pt.x); maxX = Math.max(maxX, pt.x);
        minY = Math.min(minY, pt.y); maxY = Math.max(maxY, pt.y);
      });
    }
    const factor = portraitStretchFactor({
      minX, minY, maxX, maxY, availW: area.width, availH: area.height,
    });
    stretchPositionsY(positions, factor);
  }

  function landingFitState() {
    renderer.refresh();
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    let count = 0;
    const fitNodes = [];
    viewGraph.forEachNode((id, attrs) => {
      const d = renderer.getNodeDisplayData(id);
      if (!d || !Number.isFinite(d.x) || !Number.isFinite(d.y)) return;
      count++;
      fitNodes.push({ id, x: d.x, y: d.y, size: d.size || 4, label: attrs.label || '', entityType: attrs.entityType });
      if (d.x < minX) minX = d.x;
      if (d.x > maxX) maxX = d.x;
      if (d.y < minY) minY = d.y;
      if (d.y > maxY) maxY = d.y;
    });
    if (!count || !(maxX > minX) || !(maxY > minY)) return null;
    const area = safeArea();
    const camera = renderer.getCamera();
    const currentRatio = camera.getState().ratio || 1;
    const from = renderer.viewportToFramedGraph({ x: 0, y: 0 });
    const toX = renderer.viewportToFramedGraph({ x: 100, y: 0 });
    const toY = renderer.viewportToFramedGraph({ x: 0, y: 100 });
    const perPixelX = Math.abs((toX.x - from.x) / 100);
    const perPixelY = Math.abs((toY.y - from.y) / 100);
    if (!(perPixelX > 0) || !(perPixelY > 0) || !(currentRatio > 0)) return null;
    // Mobile fit (Aaron, 2026-12-21): the old phone allowance reserved
    // 96-150px PER SIDE for labels -- on a 390px screen that left ~62px
    // for the constellation itself, a tiny knot in a sea of sky with
    // labels dwarfing it. Reserve a sane 44px horizontally (edge names
    // may kiss the edge; label blocking drops true collisions) and
    // 24px vertically, with a 4% margin instead of 10%, so the
    // constellation fills the frame between title and floater.
    const narrow = area.width <= NARROW_VIEWPORT_PX;
    // Corner-to-corner label fit (Aaron, 2026-12-22): on every screen
    // expand the fit box by each label's MEASURED width on its outward
    // side, so long edge names (Fredrik Folkare, Robert Sennebäck) land
    // fully inside the frame instead of clipping, while the constellation
    // still fills the width between them. The old flat 44px allowance
    // was the earlier pull-back compromise; measured widths replace it.
    const labelSizePx = renderer.getSetting('labelSize') || 12;
    const measureCtx = doc.createElement('canvas').getContext('2d');
    if (measureCtx) {
      measureCtx.font = `${renderer.getSetting('labelWeight') || 'normal'} ${labelSizePx}px `
        + `${renderer.getSetting('labelFont') || 'sans-serif'}`;
    }
    const hubNode = fitNodes.find(n => n.id === state.anchorId);
    const hubX = hubNode ? hubNode.x : (minX + maxX) / 2;
    const expandedBox = zoomScale => {
      let bx0 = minX, bx1 = maxX, by0 = minY, by1 = maxY;
      if (!measureCtx) return { bx0, bx1, by0, by1 };
      for (const n of fitNodes) {
        if (!n.label) continue;
        // Band priority (Aaron, 2026-12-23): the fit reserves full
        // measured room for BAND names (and the anchor) so they always
        // land inside; member names yield -- placement flips them
        // inside the viewport or blocking thins them -- instead of
        // shrinking the whole constellation for an edge member.
        if (n.entityType !== 'band' && n.id !== state.anchorId) continue;
        const w = measureCtx.measureText(n.label).width + n.size + 3;
        const side = labelSideFor(n.id) || (n.x < hubX ? 'left' : 'right');
        if (side === 'left') bx0 = Math.min(bx0, n.x - w * perPixelX * zoomScale);
        else bx1 = Math.max(bx1, n.x + w * perPixelX * zoomScale);
        // Flip-safe: thread avoidance can flip an edge label to the other
        // side after the fit (Ellefson, 2026-12-22). Reserve room on the
        // opposite side too when the node sits within a label-width of
        // that edge, so a flip can never clip.
        const unit = perPixelX * zoomScale;
        if ((n.x - minX) / unit < w) bx0 = Math.min(bx0, n.x - w * unit);
        if ((maxX - n.x) / unit < w) bx1 = Math.max(bx1, n.x + w * unit);
        by0 = Math.min(by0, n.y - labelSizePx * perPixelY * zoomScale);
        by1 = Math.max(by1, n.y + labelSizePx * perPixelY * zoomScale);
      }
      return { bx0, bx1, by0, by1 };
    };
    // Label allowance is screen pixels; convert at the current zoom, fit,
    // then convert once more at the fitted zoom -- one refinement pass, so
    // the allowance is right at the zoom the visitor actually lands on.
    const fitWithAllowance = zoomScale => {
      const box = expandedBox(zoomScale);
      return landingFit({
        minX: box.bx0, minY: box.by0, maxX: box.bx1, maxY: box.by1,
        labelUnitsX: 0,
        labelUnitsY: 0,
        perPixelX, perPixelY,
        currentRatio,
        availW: area.width,
        availH: area.height,
        margin: narrow ? 0.02 : LANDING_MARGIN,
      });
    };
    // Iterate to convergence: with measured label widths the allowance
    // is a large fraction of a phone screen, so two passes under-zoom
    // and edge names still clip (Cro-Mags, 2026-12-22). The fixed point
    // converges geometrically; 8 passes lands within a pixel.
    let fit = fitWithAllowance(1);
    if (!fit) return null;
    for (let i = 0; i < 8; i++) {
      const next = fitWithAllowance(fit.ratio / currentRatio);
      if (!next) break;
      const done = Math.abs(next.ratio - fit.ratio) < fit.ratio * 0.001;
      fit = next;
      if (done) break;
    }
    return { x: fit.x, y: fit.y, ratio: fit.ratio };
  }

  // Node radii are screen pixels, so how close nodes look depends on the
  // window as much as on the node count. Recomputed per view AND on resize.
  function applySizeScale(visibleCount = state.view ? state.view.nodes.length : 0) {
    // Full canvas, for the same reason as framedRatio: sizing to the band shrank
    // nodes and pulled their labels closer together.
    const rect = canvasHost.getBoundingClientRect();
    state.sizeScale = nodeSizeScale({
      visibleCount,
      extent: state.layoutExtent,
      viewportWidth: rect.width,
      viewportHeight: rect.height,
      maxNodeSize: LARGEST_NODE_SIZE,
    });
    // Narrow viewports get the desktop feel (see MOBILE_WEIGHT_FACTOR).
    // Cached here so reduceEdge reads it without measuring per edge, and
    // recomputed on every resize alongside sizeScale. A zero width means
    // pre-layout, not narrow — fall back to desktop weight until resize.
    state.isNarrowViewport = rect.width > 0 && rect.width <= NARROW_VIEWPORT_PX;
    if (state.isNarrowViewport) state.sizeScale *= MOBILE_WEIGHT_FACTOR;
    // Label thresholds follow the smallest node ACTUALLY drawn, so shrinking
    // nodes never silently costs a name.
    const labels = labelSettings({
      visibleCount,
      smallestNodeSize: SMALLEST_NODE_SIZE * state.sizeScale,
    });
    Object.entries(labels).forEach(([key, value]) => renderer.setSetting(key, value));
    renderer.refresh();
  }

  // -- view assembly --------------------------------------------------------


  // Bands open at 1 hop (band + members only) for a clean first view.
  // Members open at 2 hops. Expand adds more from there.
  function initialHopsForAnchor(anchorId) {
    try {
      const node = masterById.get(anchorId);
      if (node && node.type === 'band') return 1;
    } catch (e) {}
    return Math.min(NEIGHBORHOOD_BUDGET.MAX_HOPS, NEIGHBORHOOD_BUDGET.LANDING_MAX_DEGREE);
  }

  function renderNeighborhood({ anchorId, maxNodes = state.maxNodes, animate = true }) {
    const view = getNeighborhood({
      nodes: master.nodes,
      links: master.links,
      anchorId,
      maxHops: state.maxHops,
      maxNodes,
      adjacency,
      maxSatellites: NEIGHBORHOOD_BUDGET.SATELLITE_CAP,
      hubSatellites: NEIGHBORHOOD_BUDGET.HUB_SATELLITE_CAP,
      hubGroup: state.hubGroup ?? 0,
    });
    if (!view.nodes.length) return false;
    // FIRST-GROUP ORDERING: view-layer per-band weight, mirroring the
    // server (see _graph_view.mjs buildViewNodes). Sigma drawing itself
    // uses anchor-relative role, not weight; this keeps the local view
    // nodes honest for anything that does read weight.
    view.nodes.forEach(node => {
      if (node.type === 'person' && node.admittingWeight != null) node.weight = node.admittingWeight;
    });
    state.hubGroupInfo = view.hubGroupInfo || null;
    if (view.hubGroupInfo) state.hubGroup = view.hubGroupInfo.group;

    // Layout selection: polygon for 2° and 3° views, ring for 4-6°.
    // Polygon beats ring for ALL views on live data (Home 2° 0 vs ring 3,
    // CH 2° 0 vs ring 4, FF 2° 27 vs ring 61, Suicidal 2° 23 vs ring 33).
    // 3° also benefits (Home 3° 0 vs ring 14, Buckcherry 3° 2 vs ring 6).
    // 4-6° stay on ring: polygon would be too slow and messiness is
    // expected for deep-diving exploration.
    let positions;
    if (state.maxHops <= 3) {
      positions = polygonLayout({
        nodes: view.nodes,
        links: view.links,
        anchorId,
        minSeparation: 140,
        hops: state.maxHops,
        budgetMs: 2800,
      });
    } else {
      positions = radialLayout({
        nodes: view.nodes,
        links: view.links,
        anchorId,
        depths: view.depths,
        spacing: 190,
        adjacency,
      });
    }

    // When anchored on a BAND, a hired gun's satellite bands cluster around
    // him instead of spraying across the constellation: Josh Freese's 20
    // other bands hug his node so Weezer's own constellation stays the focus.
    // When anchored on a MEMBER, their connections ARE the focus and spread
    // normally. The band is the focus unless you nav to a member specifically.
    const anchor = masterById.get(anchorId);
    const anchorIsBand = anchor && anchor.type === 'band';
    if (anchorIsBand) {
      try {
        clusterTouringSatellites(positions, view.links, view.nodes, view.depths, anchorId);
      } catch (e) {
        // Clustering is a visual enhancement -- it must never break the render.
        console.warn('Satellite clustering skipped:', e);
      }
    }
    // Corner-to-corner portrait fill for EVERY anchor (person landings
    // rendered as thin bands too, Aaron 2026-12-22).
    try { stretchForPortrait(positions); } catch (e) { /* visual only */ }
    // Declutter in final screen geometry (after cluster + aspect
    // stretch): label boxes are what Aaron reads (2026-12-26 SYL).
    try { declutterLabels(positions, view.nodes, view.links, anchorId, 140); } catch (e) { /* visual only */ }

    viewGraph.clear();
    view.nodes.forEach(node => {
      const point = positions.get(node.id) || { x: 0, y: 0, hop: node.hop || 0 };
      const kind =
        node.id === homeStarId
          ? NODE_KINDS.HOME_STAR
          : classifyNode(masterById.get(node.id) || node, { adjacency, links: master.links });
      const style = KIND_STYLE[kind] || KIND_STYLE[NODE_KINDS.PLANET];
      // Role is computed against the CURRENT anchor, which is why it is computed
      // here and re-computed on every travel rather than once at load: centring
      // on Dillinger makes Ben Weinman a founder, centring on Suicidal
      // Tendencies makes the same node a member. It reads master.links, not
      // view.links, so a role is not decided by which memberships happen to have
      // survived the neighbourhood budget.
      const role = roleForNode(masterById.get(node.id) || node, {
        anchorId,
        links: master.links,
      });
      // On band constellations, a sprawling member shrinks to a regular planet:
      // the band is the focus, not the hired gun. Josh Freese stops rendering
      // as a giant hub and reads as what he is on this constellation -- a
      // player. Detected by kind size (not the TOURING tag) so it works even
      // when the membership tier isn't set in the data. Member-anchored views
      // are untouched: there, the person IS the focus and keeps their size.
      const hubShrink =
        anchorIsBand &&
        node.id !== anchorId &&
        node.type !== 'band' &&
        style.size >= KIND_STYLE[NODE_KINDS.CONSTELLATION].size;
      // Capped super-connectors grow to signal "there's more" — like a band
      // node, they visually promise expansion.
      const cappedGrow = node.hasMoreSatellites && !hubShrink;
      const nodeSize = hubShrink
        ? KIND_STYLE[NODE_KINDS.PLANET].size
        : cappedGrow
          ? KIND_STYLE[NODE_KINDS.CONSTELLATION].size
          : style.size;
      // Aaron's graph color scheme (2026-10-12): bands render gold, members
      // render blue with three size tiers by role — founder=large,
      // member=medium, touring=just a circle. This replaces the kind-based
      // coloring so the node type is readable at a glance.
      // NOTE: node.type is unreliable on view nodes; use master data.
      const masterNode = masterById.get(node.id);
      const isBandNode = (masterNode && masterNode.type === 'band') || node.type === 'band';
      const nodeColor = isBandNode
        ? '#ffb454'  // gold for bands
        : '#27b8ff'; // blue for members
      const roleSize = !isBandNode
        ? (role === MEMBERSHIP_ROLES.FOUNDER
            ? KIND_STYLE[NODE_KINDS.CONSTELLATION].size  // large
            : role === MEMBERSHIP_ROLES.TOURING
              ? KIND_STYLE[NODE_KINDS.MOON].size        // hollow circle, label-readable
              : KIND_STYLE[NODE_KINDS.PLANET].size)     // medium
        : nodeSize;
      viewGraph.addNode(node.id, {
        // The label is the display NAME, not the id: a musician who shares a
        // band's name carries a suffixed id and must still read as himself.
        // Exception: when several bands -- or several PEOPLE
        // (same-name-people-v1) -- share one name, the colliding nodes'
        // ids carry a differentiator suffix while their names stay plain
        // — render the suffixed id so the twins are distinguishable.
        label: (() => {
          const master = masterById.get(node.id);
          // Same-name bands AND same-name people (same-name-people-v1):
          // a suffixed id ("Skid Row — Aberdeen, WA", "Amy Lee — North
          // Adams, MA") is the label, so twins in one view are tellable
          // apart. The "(musician)" id is not a differentiator a visitor
          // needs -- that person still reads as himself.
          if (master && master.name && master.id !== master.name
            && !master.id.endsWith(PERSON_ID_SUFFIX)) return master.id;
          return nodeLabel(node);
        })(),
        x: point.x,
        y: point.y,
        hop: point.hop,
        kind,
        role,
        // The shape channel. Sigma picks the node program off `type`, and it is
        // set here rather than in reduceNode because a program change is a
        // different draw call, not a per-frame style tweak.
        //
        // The home star is forced plain. Its visual identity is the DOM ringed-star
        // overlay and the WebGL node beneath it is deliberately tiny and
        // label-free; giving that a ring of its own would put two different rings
        // on one node at two different radii.
        type: kind === NODE_KINDS.HOME_STAR ? NODE_TYPES.SOLID : nodeTypeForRole(role),
        entityType: node.type,
        size: roleSize,
        color: nodeColor,
      });
    });
    view.links.forEach(link => {
      const [source, target] = linkEndpoints(link);
      // Shared with toGraphologyGraph, because this check being local is what
      // broke the site: this writer never tested source === target, viewGraph
      // forbids self-loops, and a solo act whose band name IS their own name
      // (Jeremy Enigk, Sir Mix-a-Lot, Ayron Jones, Randy Hansen, LL Cool J)
      // collapses to exactly that. The throw escaped this forEach and killed
      // the rest of renderView, so every constellation within two hops of one
      // of those five names drew its nodes, whatever edges happened to precede
      // the bad one, and then stopped -- no layout, no chrome, no controller.
      if (!canRenderEdge(viewGraph, source, target)) return;
      // weight rides along because the role is derived from it, and because an
      // edge that has lost its weight cannot be re-classified later.
      viewGraph.addEdge(source, target, {
        size: 1,
        relation: link.relation || 'member',
        weight: Number(link.weight || 1),
        role: roleFromMembership(link),
      });
    });

    // Auto thread-collision v4: push apart overlapping nodes directly on
    // the rendered graph. Runs once synchronously -- not per-frame -- so
    // nodes stay where they land and manual drags aren't fought.
    // The anchor never moves.
    try {
      resolveGraphCollisions(viewGraph, anchorId);
    } catch (e) {
      console.warn('Graph collision cleanup skipped:', e);
    }

    state.layoutExtent = layoutExtent(positions);
    applySizeScale(view.nodes.length);
    state.anchorId = anchorId;
    state.view = view;
    state.maxNodes = maxNodes;
    clearHighlight();
    updateChrome();
    // Every landing frames the whole current view with breathing room --
    // see landingFitState. Animated and static landings agree; the only
    // zoom-in is the visitor's own. When the fit can't be measured, fall
    // back to the framed-centre fit state.
    const fit = landingFitState();
    const fitState = fit
      ? { x: fit.x, y: fit.y + cameraOffsetY(fit.ratio), ratio: fit.ratio, angle: 0 }
      : { x: 0.5, y: 0.5 + cameraOffsetY(fitRatio()), ratio: fitRatio(), angle: 0 };
    if (animate) {
      const camera = renderer.getCamera();
      if (typeof camera.animate === 'function') camera.animate(fitState, { duration: 520 }, positionOverlays);
      else camera.setState(fitState);
      positionOverlays();
    } else {
      renderer.getCamera().setState(fitState);
      positionOverlays();
    }
    // Governor boot lands here, not in first paint: the opening band's
    // card goes up with the constellation (see openAnchorCardIfBand).
    // One-shot -- Expand/travel/search manage their own cards after.
    if (state.openingCardPending) {
      state.openingCardPending = false;
      openAnchorCardIfBand(anchorId);
    }
    return true;
  }

  // The busiest node among `ids` -- the most useful place to land in a
  // narrowed graph, whether that narrowing came from a filter or from
  // jumping into a disconnected group. Shared by setGraph() and the
  // "Show next group" handler so there is one definition of "busiest".
  function highestDegreeNode(ids) {
    let best = null;
    let bestDegree = -1;
    ids.forEach(id => {
      const neighbours = adjacency.get(id);
      // buildAdjacency stores a Set per node, so this is .size -- reading
      // .length gave undefined, every comparison was false, and no anchor was
      // ever chosen, so a filtered graph silently did nothing.
      const degree = neighbours ? neighbours.size : 0;
      if (degree > bestDegree) { best = id; bestDegree = degree; }
    });
    return best;
  }

  // A stable identity for a component that does not depend on traversal
  // order -- the same disconnected group produces the same key every time
  // it is recomputed, so "already shown this filter" can be tracked by key
  // rather than by object identity.
  function componentKey(ids) {
    return ids.length ? ids.slice().sort()[0] : '';
  }

  // Whether the current view is an island band's whole component, as last
  // computed by updateChrome(). expand() reads it to answer with the island
  // disclosure instead of re-rendering an identical view.
  let currentIsland = false;
  // footer-home-v1: Expand's message for a proven-whole view (island for
  // either anchor, or a fully expanded region), null while a frontier or
  // truncation means Expand still has real work. See expandHomeMessage().
  let currentExpandMessage = null;

  function updateChrome() {
    const view = state.view;
    const anchor = masterById.get(state.anchorId);
    const kindWord = anchor && anchor.type === 'band' ? 'band' : 'musician';
    // GOVERNOR: chrome counts use the server's totalNodes, never the view
    // length as the total (the view IS master in governor mode, so the old
    // master.nodes.length read would claim the constellation is the universe).
    const chromeTotal = state.governor && state.governorTotalNodes != null
      ? state.governorTotalNodes
      : master.nodes.length;
    contextEl.innerHTML = `Centered on <strong>${escapeHtml(state.anchorId)}</strong> — ` +
      `${view.nodes.length} of ${chromeTotal} nodes in view, ` +
      `${state.maxHops} ${state.maxHops === 1 ? 'degree' : 'degrees'} out from this ${kindWord}.`;

    const remaining = view.frontier.length;
    frontierEl.textContent = remaining
      ? `${remaining} connected ${remaining === 1 ? 'node' : 'nodes'} just beyond this view`
      : 'Every connection in this region is on screen';
    // Island disclosure: when the anchor band's whole component is on
    // screen and holds no second band, the footer says so outright -- the
    // alternative is a visitor tapping Expand, watching nothing change, and
    // blaming their connection. The state is also published for the page:
    // the band card shows the same disclosure when it opens on this band.
    const viewAnchor = view.nodes.find(node => node.id === state.anchorId);
    currentIsland = isIslandView({
      anchorType: viewAnchor && viewAnchor.type,
      nodes: view.nodes,
      frontier: view.frontier,
      truncated: view.truncated,
    });
    if (islandEl) islandEl.hidden = !currentIsland;
    if (islandBtn) islandBtn.hidden = !currentIsland;
    stage.dispatchEvent(new CustomEvent('rbft:sigma-island', {
      bubbles: true,
      detail: { anchorId: state.anchorId, island: currentIsland },
    }));
    // footer-home-v1: Expand never leaves home and is never dead in a
    // rendered view. A frontier expands; a whole view (island for a band
    // OR a person anchor, or every connection already on screen) opens
    // the popup that says so. A new view closes any popup the old one left.
    currentExpandMessage = expandHomeMessage({
      anchorType: viewAnchor && viewAnchor.type,
      nodes: view.nodes,
      frontier: view.frontier,
      truncated: view.truncated,
    });
    if (expandNoteEl) expandNoteEl.hidden = true;
    expandBtn.disabled = false;
    expandBtn.setAttribute('aria-disabled', 'false');
    expandBtn.setAttribute('aria-expanded', 'false');
    expandBtn.hidden = false;

    // "Expand" only ever finds more of the anchor's own component. A filtered
    // scene can leave other bands with no shared members with it at all --
    // invisible forever, no matter how far this expands -- so that has to be
    // said explicitly rather than left for "frontier: none" to imply falsely
    // that the view is complete.
    // GOVERNOR: other groups come from the cached /api/graph-groups list
    // (all groups including the current one), not from locally computed
    // components — the client never holds the corpus to compute them from.
    // See governorOtherGroups() for the current-group rule and tour order.
    if (state.governor) {
      const grouped = governorOtherGroups({
        totalNodes: chromeTotal,
        groups: state.governorGroups,
        // Groups anchor on database uuids, view nodes on display names --
        // pass both, or no group ever matches and the current group counts
        // itself among the "separate groups" (orphan-anchor-v1).
        viewNodeIds: view.nodes.flatMap(node => [node.id, node.uuid].filter(Boolean)),
        currentAnchorId: state.anchorId,
        viewAnchorId: state.view && state.view.anchorId ? state.view.anchorId : null,
        currentComponentNodeCount: state.governorCurrentComponentNodeCount,
        visitedAnchorIds: [...state.governorVisitedGroupAnchors],
      });
      if (grouped.showRow && grouped.others.length) {
        if (grouped.current) state.governorVisitedGroupAnchors.add(grouped.current.anchorId);
        if (grouped.restarted && grouped.current) {
          state.governorVisitedGroupAnchors = new Set([grouped.current.anchorId]);
        }
        state.nextGroupAnchor = grouped.nextAnchorId;
        otherGroupsTextEl.textContent =
          `${grouped.otherNodeCount} more ${grouped.otherNodeCount === 1 ? 'node' : 'nodes'} in ` +
          `${grouped.otherGroupCount} separate ${grouped.otherGroupCount === 1 ? 'group' : 'groups'} — ` +
          `no shared members with what's on screen.`;
        otherGroupsBtn.textContent = grouped.otherGroupCount === 1 ? 'That group' : 'Next group';
        otherGroupsBtn.setAttribute('aria-label', grouped.otherGroupCount === 1 ? 'Show that group' : 'Show next group');
        // The jump pill is for islands and filtered scenes only; the count
        // sentence stays in Counts either way.
        otherGroupsBtn.hidden = !((currentExpandMessage && currentExpandMessage.kind === 'island') || graphFiltersActive());
        otherGroupsEl.hidden = false;
      } else {
        state.nextGroupAnchor = null;
        otherGroupsEl.hidden = true;
        otherGroupsBtn.hidden = true;
      }
    } else {
    const currentComponent = components.find(ids => ids.includes(state.anchorId));
    const currentKey = currentComponent ? componentKey(currentComponent) : null;
    if (currentKey) state.visitedComponentKeys.add(currentKey);
    let otherComponents = currentKey ? components.filter(ids => componentKey(ids) !== currentKey) : [];
    if (otherComponents.length) {
      let unvisited = otherComponents.filter(ids => !state.visitedComponentKeys.has(componentKey(ids)));
      if (!unvisited.length) {
        // Toured every other group already -- start the loop over rather than
        // going quiet once the tour is done.
        state.visitedComponentKeys = new Set([currentKey]);
        unvisited = otherComponents;
      }
      // Randomized, not largest-first: every tap is a surprise jump to another
      // corner of the universe. The visited-component tracking above still
      // tours each group exactly once per loop, so nothing repeats until the
      // full tour is done.
      const nextGroup = unvisited[Math.floor(Math.random() * unvisited.length)];
      state.nextGroupAnchor = highestDegreeNode(nextGroup);

      const otherNodeCount = otherComponents.reduce((sum, ids) => sum + ids.length, 0);
      const otherGroupCount = otherComponents.length;
      otherGroupsTextEl.textContent =
        `${otherNodeCount} more ${otherNodeCount === 1 ? 'node' : 'nodes'} in ` +
        `${otherGroupCount} separate ${otherGroupCount === 1 ? 'group' : 'groups'} — ` +
        `no shared members with what's on screen.`;
      otherGroupsBtn.textContent = otherGroupCount === 1 ? 'That group' : 'Next group';
      otherGroupsBtn.setAttribute('aria-label', otherGroupCount === 1 ? 'Show that group' : 'Show next group');
      otherGroupsBtn.hidden = !((currentExpandMessage && currentExpandMessage.kind === 'island') || graphFiltersActive());
      otherGroupsEl.hidden = false;
    } else {
      state.nextGroupAnchor = null;
      otherGroupsEl.hidden = true;
      otherGroupsBtn.hidden = true;
    }
    } // end non-governor other-groups branch

    // FIRST-GROUP ORDERING: hub member-group row, rendered from the same
    // state both paths maintain (server hubGroupInfo in governor mode,
    // local traversal info otherwise). Never a navigation: the button
    // cycles the group and re-renders this anchor view in place.
    updateHubGroupsRow();

    if (homeStarId) {
      homeLabelEl.textContent =
        homeStarId === state.anchorId ? `${homeStarId} — you are here` : homeStarId;
    }

    // His introduction while the view is centred on him, the generic explainer
    // once the visitor has gone somewhere of their own choosing. Keyed on the
    // anchor rather than on "first visit" so it also comes back with Reset,
    // which is the other way to end up on his node.
    if (hintEl) {
      const onHomeStar = Boolean(homeStarId) && homeStarId === state.anchorId;
      hintEl.innerHTML = onHomeStar ? introCopy(homeStarId) : '';
      hintEl.hidden = !onHomeStar;
      // The class is what lets the phone keep the introduction and drop the
      // generic commentary. Both live in this one element, so without a marker
      // CSS cannot tell "Hey, I'm Aaron" from "You are viewing one region of a
      // much larger music universe" -- and hiding the element outright would
      // take the introduction with it.
      hintEl.classList.toggle('sigma-hint--intro', onHomeStar);
    }
    positionOverlays();
    updateMobileNav();

    stage.dispatchEvent(new CustomEvent('rbft:sigma-view', {
      bubbles: true,
      detail: { anchorId: state.anchorId, nodes: state.view.nodes.length },
    }));
    // NOT syncAddressBar() -- see below. The address bar is written once, for the
    // view the visitor opened with, and then left alone: a refresh should return
    // you to where you came in, not to the last node you happened to click.
    // Share builds its link from the live view instead (see shareableUrl).
    // The footer's text just changed, and a longer context line makes it taller.
    // That moves the zone labels are measured against, so the blocking has to be
    // recomputed here as well as per frame -- Sigma does not draw a frame when
    // only the DOM chrome moved, so waiting for afterRender left a label sitting
    // across the footer with nothing to correct it.
    updateLabelBlocking();
  }

  /**
   * Keeps the address bar pointing at the current view.
   *
   * Three things depend on it: copying the URL out of the bar, reloading without
   * losing your place, and Share -- which reads the query string to build the
   * link it hands to someone else. replaceState rather than pushState, so
   * exploring does not bury the visitor's previous page under a hundred history
   * entries; travel is not navigation.
   */
  // Called ONCE, after the opening view is drawn, to canonicalise the link the
  // visitor arrived on -- ?band= / ?member= / ?node= / ?person= all collapse to a
  // single ?anchor=. It is deliberately not called again: travelling used to
  // rewrite the URL, which made a refresh reopen the last node clicked and left
  // no way back to the start short of pressing Reset. Aaron is the opening view
  // again, and the ringed star is his alone.
  function syncAddressBar() {
    if (!win || !win.history || typeof win.history.replaceState !== 'function') return;
    try {
      const url = new URL(win.location.href);
      // One canonical parameter for the anchor. The other accepted spellings
      // (?band=, ?member=, ?node=, ?person=) are inbound-only, and are cleared
      // so a stale one cannot contradict the view being shown.
      const INBOUND_ANCHOR_KEYS = ['band', 'member', 'node', 'person', 'anchor'];
      // Only a visitor who arrived on a link that named a node gets a canonical
      // ?anchor= written back. A plain visit to / stays / : Aaron is the opening
      // view because he is the home star, not because the visitor asked for him,
      // and stamping his name into the address bar made the site's own front
      // door look like a deep link to one musician (and got copied around as
      // one). Shared links such as /?anchor=KISS are still canonicalised and
      // preserved, so Share, reload-in-place and the previews keep working.
      const arrivedAnchored = INBOUND_ANCHOR_KEYS.some(key => url.searchParams.has(key));
      ['band', 'member', 'node', 'person'].forEach(key => url.searchParams.delete(key));
      if (arrivedAnchored) {
        // Solo-name person anchor: a person landing canonicalises to
        // ?person=<plain name>, never ?anchor= (which resolves band-first
        // for a same-name solo band). Bands keep ?anchor= unchanged.
        const anchorNode = master.nodes.find(node => node.id === state.anchorId);
        if ((anchorNode && anchorNode.type === 'person')
          || / \(musician\)$/.test(String(state.anchorId || ''))) {
          url.searchParams.set('person',
            String(state.anchorId).replace(/ \(musician\)$/, ''));
        } else {
          url.searchParams.set('anchor', state.anchorId);
        }
      } else {
        url.searchParams.delete('anchor');
      }
      win.history.replaceState(win.history.state, '', url);
    } catch (error) {
      // A malformed or opaque location is not worth breaking exploration over.
    }
  }

  // -- camera ---------------------------------------------------------------

  // Keeps the two DOM overlays glued to their WebGL nodes. Called from
  // afterRender, so it runs with the camera in its final state for the frame.
  function positionOverlays() {
    const ratio = renderer.getCamera().getState().ratio || 1;
    const place = (el, id, scale) => {
      if (!id || !viewGraph.hasNode(id)) {
        el.hidden = true;
        return null;
      }
      const point = renderer.graphToViewport({
        x: viewGraph.getNodeAttribute(id, 'x'),
        y: viewGraph.getNodeAttribute(id, 'y'),
      });
      el.hidden = false;
      el.style.left = `${point.x}px`;
      el.style.top = `${point.y}px`;
      el.style.transform = `translate(-50%,-50%) scale(${scale.toFixed(3)})`;
      return point;
    };

    /**
     * Puts a label just outside the overlay it names, in unscaled screen space.
     *
     * GAP is measured from the overlay's drawn edge rather than from its centre,
     * so the name sits the same short distance from the star whether the camera
     * is zoomed in on a phone or framing the whole neighbourhood.
     */
    const placeLabel = (labelEl, point, overlayEl, scale, above) => {
      if (!point || !labelEl.textContent) {
        labelEl.hidden = true;
        return;
      }
      const GAP = 7;
      const radius = (overlayEl.offsetHeight * scale) / 2;
      labelEl.hidden = false;
      labelEl.style.left = `${point.x}px`;
      labelEl.style.top = above
        ? `${point.y - radius - GAP - labelEl.offsetHeight}px`
        : `${point.y + radius + GAP}px`;
    };

    const zoomScale = Math.max(0.55, Math.min(1.9, 1 / ratio));
    const homeScale = zoomScale * HOME_STAR_STYLE.sizeMultiplier * 0.5;
    const homePoint = place(homeStarEl, homeStarId, homeScale);
    // The ring marks a node the visitor CLICKED, not merely the node the view
    // happens to be centred on.
    //
    // Anchored to state.anchorId it appeared without anyone asking: on a shared
    // link (the way most visitors arrive), after a search, and after a filter
    // displaced the anchor. That put two ringed, glowing objects on screen in the
    // same visual language -- Aaron's Saturn star and this -- both saying "look
    // here", and neither of them clicked. On page load Aaron should be the only
    // node wearing the rings.
    //
    // state.selection is the right signal because it is set ONLY by
    // highlightFrom, which runs when a node is clicked, and cleared by
    // clearHighlight -- which every non-click path already calls: first paint,
    // explore/search, a filter change, Reset, and a click on empty space.
    const clickedId = state.selection ? state.selection.id : null;
    const focusPoint = place(
      focusRingEl,
      clickedId && clickedId !== homeStarId ? clickedId : null,
      zoomScale
    );

    // Aaron is often one hop from whatever a visitor searched for, which put his
    // name and the focus label on top of each other. Flip his above the star
    // when the two overlays are close.
    const crowded =
      !!homePoint &&
      !!focusPoint &&
      Math.hypot(homePoint.x - focusPoint.x, homePoint.y - focusPoint.y) < 120;
    // Only the home star is labelled. The focus ring used to carry the anchor's
    // name too, which printed it twice -- Sigma already draws that node's label,
    // and the footer says "Centered on ..." as well.
    placeLabel(homeLabelEl, homePoint, homeStarEl, homeScale, crowded);

    // JWST power-user satellite (v1). It is NOT a graph node: it is placed
    // here, in screen space, at a fixed offset from the anchor's viewport
    // point, and only when the current anchor is the satellite's current
    // band. It is never added to viewGraph, never counted, never laid out,
    // and never given an edge — so the solver, counts, and games cannot
    // see it. When the anchor moves away, the satellite (and its card)
    // hide; when the anchor returns, they can show again.
    if (powerSatelliteEl) {
      const satellite = satelliteForAnchor(state.anchorId, POWER_USER_SATELLITES);
      if (!satellite || !viewGraph.hasNode(state.anchorId)) {
        powerSatelliteEl.hidden = true;
        if (powerSatelliteLabelEl) powerSatelliteLabelEl.hidden = true;
        if (powerCardSatellite) closePowerCard();
      } else {
        const anchorPoint = renderer.graphToViewport({
          x: viewGraph.getNodeAttribute(state.anchorId, 'x'),
          y: viewGraph.getNodeAttribute(state.anchorId, 'y'),
        });
        const drag = powerSatelliteDragById.get(satellite.id) || { x: 0, y: 0 };
        const satPoint = satelliteScreenPosition(anchorPoint, POWER_USER_SATELLITE_OFFSET_PX, drag);
        const hostRect = canvasHost.getBoundingClientRect();
        powerSatelliteEl.hidden = false;
        if (powerSatelliteLabelEl) {
          powerSatelliteLabelEl.textContent = `${satellite.displayName} · Power user`;
          powerSatelliteLabelEl.hidden = false;
        }
        placePowerSatelliteAt(satPoint.x, satPoint.y, hostRect);
        powerSatelliteEl.setAttribute('aria-label', `${satellite.displayName} — power user satellite, open contributions`);
      }
    }
  }

  // One canvas context, reused, for measuring label widths.
  const labelMetrics = doc.createElement('canvas').getContext('2d');

  /**
   * Works out which node labels would be drawn across the chrome, and asks for a
   * refresh when that set changes.
   *
   * Measured for EVERY labelled node rather than for the labels Sigma currently
   * displays: suppressing a label removes it from the displayed set, so reading
   * that set would make the answer depend on the previous frame and oscillate.
   * Geometry does not move when a label is hidden, so this is stable.
   *
   * Boxes come from outwardLabelBox() — the same helper the label renderer
   * draws with — so a label's measured box and its drawn box agree by
   * construction. Side is outward from the anchor: left of the hub the name
   * runs left, otherwise right (baseline y + labelSize/3 either way).
   */
  function updateLabelBlocking() {
    const zones = [];
    // Relative to the CANVAS, not the stage. graphToViewport returns coordinates
    // in the renderer's own container, and the stage wrapper sits ~280px down the
    // page inside .graph-stage -- converting the chrome into stage space shifted
    // every zone by that much, so the zones sat where nothing was drawn (one had
    // a negative top) and labels printed across the footer unchallenged.
    const originBox = canvasHost.getBoundingClientRect();
    const addZone = el => {
      if (!el || el.hidden) return;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      zones.push({
        left: r.left - originBox.left,
        right: r.right - originBox.left,
        top: r.top - originBox.top,
        bottom: r.bottom - originBox.top,
      });
    };
    addZone(heroEl);
    addZone(footerEl);
    addZone(homeLabelEl);
    // The node card is docked over the constellation while it is open, so it is
    // chrome for as long as it is up. Without this a name could hide underneath
    // it and look culled for no reason -- the same fault as the hero and footer,
    // just with a box that comes and goes.
    if (nodeCardEl && !nodeCardEl.hidden && nodeCardEl.classList.contains('is-open')) {
      addZone(nodeCardEl);
    }

    const size = renderer.getSetting('labelSize') || 12;
    labelMetrics.font = `${renderer.getSetting('labelWeight') || 'normal'} ${size}px `
      + `${renderer.getSetting('labelFont') || 'sans-serif'}`;

    const hits = (a, b) =>
      Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 &&
      Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;

    // The hub x comes from the anchor's graph position, once per frame — the
    // blocker and the label renderer both feed the same helper, so the box
    // measured here is the box drawn there.
    const hubX = hubViewportX();

    const candidates = [];
    const pointById = new Map();
    viewGraph.forEachNode((id, attrs) => {
      const display = renderer.getNodeDisplayData(id);
      if (!display) return;
      // graphToViewport, NOT display.x/display.y: getNodeDisplayData reports
      // framed-graph coordinates (unit square), while the label is drawn at
      // viewport pixels — feeding framed coords into a pixel box made every
      // label collide with the chrome and get blocked (verified 2026-11-07:
      // 2 labels survived out of 45). graphToViewport is exactly what Sigma's
      // label pass draws at (data.x / data.y in the label renderer), so the
      // measured box and the drawn box agree.
      const point = renderer.graphToViewport({ x: attrs.x, y: attrs.y });
      pointById.set(id, point);
      if (!attrs.label) return;
      candidates.push({ id, label: attrs.label, point, size: display.size, entityType: attrs.entityType });
    });

    // Band priority (Aaron, 2026-12-23): anchor first, then BAND nodes,
    // then members; bigger nodes first within a tier, id breaks ties so
    // the same view always resolves the same way. Bands are placed (and
    // keep their names) before any member label is considered.
    const tier = c => c.id === state.anchorId ? 0 : c.entityType === 'band' ? 1 : 2;
    candidates.sort((a, b) => tier(a) - tier(b) || b.size - a.size || (a.id < b.id ? -1 : 1));

    // Thread-avoiding placement (2026-12-19): each label picks the side /
    // vertical dodge with no thread through its text, preferring today's
    // outward spot. Placement depends only on relative geometry, so it is
    // cached on a pan-invariant key (positions relative to the anchor,
    // rounded): panning never recomputes, zooming/dragging/travelling does.
    const anchorPoint = pointById.get(state.anchorId) || { x: 0, y: 0 };
    const placementKey = [
      state.anchorId, size, Math.round(originBox.width), Math.round(originBox.height),
      ...candidates.map(c =>
        `${c.id}:${Math.round(c.point.x - anchorPoint.x)},${Math.round(c.point.y - anchorPoint.y)},${c.size.toFixed(1)},${c.label}`),
    ].join('|');
    let placementsChanged = false;
    if (placementKey !== state.labelPlacementKey) {
      const segments = [];
      viewGraph.forEachEdge((edge, attrs, source, target) => {
        const a = pointById.get(source);
        const b = pointById.get(target);
        if (a && b) segments.push({ x1: a.x, y1: a.y, x2: b.x, y2: b.y });
      });
      const placements = new Map();
      const placedBoxes = [];
      for (const candidate of candidates) {
        const placement = chooseLabelPlacement({
          x: candidate.point.x,
          y: candidate.point.y,
          nodeSize: candidate.size,
          label: candidate.label,
          hubX,
          labelSize: size,
          measureText: text => labelMetrics.measureText(text),
          preferredSide: preferredLabelSideFor(candidate.id),
          segments,
          placedBoxes,
          nodes: candidates.map(c => ({ x: c.point.x, y: c.point.y, r: c.size })),
          viewport: { width: originBox.width, height: originBox.height },
        });
        placements.set(candidate.id, { side: placement.side, offsetY: placement.offsetY });
        placedBoxes.push(placement.box);
      }
      placementsChanged =
        placements.size !== state.labelPlacements.size ||
        [...placements].some(([id, placement]) => {
          const before = state.labelPlacements.get(id);
          return !before || before.side !== placement.side ||
            before.offsetY !== placement.offsetY;
        });
      state.labelPlacements = placements;
      state.labelPlacementKey = placementKey;
    }

    for (const candidate of candidates) {
      candidate.box = outwardLabelBox({
        x: candidate.point.x,
        y: candidate.point.y,
        nodeSize: candidate.size,
        label: candidate.label,
        hubX,
        labelSide: labelSideFor(candidate.id),
        labelOffsetY: labelOffsetYFor(candidate.id),
        labelSize: size,
        measureText: text => labelMetrics.measureText(text),
      });
    }

    const blocked = new Set();
    const placed = [];
    candidates.forEach(candidate => {
      // Edge clip: a member label still running off-screen after the
      // flip-inside placement yields (thins) rather than printing half
      // a name; band labels are never thinned for the edge -- the fit
      // reserved their room, and Aaron's priority keeps them readable.
      const offscreen = candidate.box.left < -1 || candidate.box.top < -1
        || candidate.box.right > originBox.width + 1
        || candidate.box.bottom > originBox.height + 1;
      if (offscreen && candidate.entityType !== 'band'
        && candidate.id !== state.anchorId) {
        blocked.add(candidate.id);
        return;
      }
      // Chrome first: no label may print across the wordmark, field or footer.
      if (zones.some(zone => hits(candidate.box, zone))) {
        blocked.add(candidate.id);
        return;
      }
      // A selected node always keeps its name: it is the thing being read.
      const selected = state.selection && state.selection.id === candidate.id;
      if (!selected && placed.some(box => hits(candidate.box, box))) {
        blocked.add(candidate.id);
        return;
      }
      placed.push(candidate.box);
    });

    const changed = placementsChanged ||
      blocked.size !== state.labelBlocked.size ||
      [...blocked].some(id => !state.labelBlocked.has(id));
    if (!changed) return;
    state.labelBlocked = blocked;
    // refresh() re-runs the reducers, which is what applies the suppression.
    // skipIndexation because nothing about the graph's structure changed.
    renderer.refresh({ skipIndexation: true });
  }

  function updateParallax() {
    const camera = renderer.getCamera().getState();
    const drift = 40;
    starfield.style.transform =
      `translate(${(-camera.x * drift).toFixed(1)}px, ${(-camera.y * drift).toFixed(1)}px)`;
  }

  // -- selection / highlighting --------------------------------------------

  function clearHighlight() {
    state.selection = null;
    state.highlightNodes = new Set();
    state.highlightEdges = new Set();
    state.highlightColor = null;
    renderer.refresh();
  }

  function highlightFrom(id) {
    if (!viewGraph.hasNode(id)) return;
    const entityType = viewGraph.getNodeAttribute(id, 'entityType');
    // Band click -> its members in gold.
    // Member click -> their bands in blue.
    state.highlightColor = entityType === 'band' ? MEMBER_HIGHLIGHT_COLOR : BAND_HIGHLIGHT_COLOR;
    state.selection = { id, type: entityType };
    state.highlightNodes = new Set([id]);
    state.highlightEdges = new Set();
    viewGraph.forEachNeighbor(id, neighbor => state.highlightNodes.add(neighbor));
    viewGraph.forEachEdge(id, edge => state.highlightEdges.add(edge));
    renderer.refresh();
    // Let the page's existing card/panel code react without this module
    // reaching into it.
    stage.dispatchEvent(
      new CustomEvent('rbft:sigma-select', { bubbles: true, detail: { id, type: entityType } })
    );
  }

  // Opening card (Aaron, 2026-12-19): "The graph used to open a band with
  // the card so folks knew the cards existed." A band anchor -- opening
  // constellation, deep link, Reset, next group -- opens with its card up,
  // exactly as search/travel already did.
  // Person anchors open a band card too (Aaron, 2026-12-20): the rotating
  // opening pick is usually a PERSON (the Blabbermouth highlight names
  // Mike Ness, Joey Tempest, ...), so the front door landed on a band
  // constellation with no card at all. The person's dominant band in this
  // view -- most threads on screen, name order breaks ties -- gets the
  // card, never the person's own. Search/travel to a person is untouched:
  // those paths highlight the person directly and never call this.
  // highlightFrom is the one path that glows threads AND dispatches
  // rbft:sigma-select, which the page turns into the card.
  function openAnchorCardIfBand(id) {
    if (!id || !viewGraph.hasNode(id)) return false;
    if (viewGraph.getNodeAttribute(id, 'entityType') === 'band') {
      highlightFrom(id);
      return true;
    }
    // member-card-v1: an EXPLICIT person deep link (?anchor=Becky
    // Baldwin, ?member=, ?person=) asked for that musician -- her own
    // card opens, not her dominant band's. The rotating opening pick
    // (source 'opening') and default anchor keep Aaron's 2026-12-20
    // dominant-band card; only a link naming the person overrides it.
    if (state.anchorSource === 'deep-link') {
      highlightFrom(id);
      return true;
    }
    let best = null;
    let bestDegree = -1;
    viewGraph.forEachNeighbor(id, neighbor => {
      if (viewGraph.getNodeAttribute(neighbor, 'entityType') !== 'band') return;
      const degree = viewGraph.degree(neighbor);
      if (degree > bestDegree
        || (degree === bestDegree && best && String(neighbor).localeCompare(best) < 0)) {
        best = neighbor;
        bestDegree = degree;
      }
    });
    if (!best) return false;
    highlightFrom(best);
    return true;
  }

  function exploreFor(rawQuery) {
    const query = normalizeAnchorKey(rawQuery);
    if (!query) return { ok: false, reason: 'empty' };
    // GOVERNOR: search resolves through /api/graph-search and the view
    // through /api/graph-view; the local corpus below does not exist.
    if (state.governor) return governorExploreFor(rawQuery);
    // Exact match only, through the shared folded key: "husker du" finds
    // "Hüsker Dü", "Kings X" finds King's X. No substring fallback — typing
    // a band name that isn't in the tree (e.g. "sugar") must not redirect to
    // an unrelated node that merely contains the text (e.g. Siggy
    // Sugarcube). The miss path below fires rbft:sigma-search-miss, which
    // opens the add-band card instead. Folding can also make two nodes
    // exact-equal; that is a picker choice, never a silent first hit.
    const matches = exactSearchMatches(master.nodes, rawQuery);
    if (matches.length > 1) {
      renderSuggestions(matches.map(node => ({
        localId: node.id,
        name: node.name || displayNameForId(node.id),
        type: node.type === 'band' ? 'band' : 'member',
        city: node.city || null,
        state: node.state || null,
        country: node.country || null,
        instrument1: node.instrument1 || null,
        // Same-name people must be tellable apart in the picker
        // (same-name-people-v1): her own bands, from the local links --
        // the governor picker gets the same context from graph-search.
        contextBands: node.type === 'band' ? [] : [...new Set(
          master.links
            .filter(link => linkEndpoints(link)[1] === node.id)
            .map(link => {
              const band = masterById.get(linkEndpoints(link)[0]);
              return band ? (band.name || displayNameForId(band.id)) : null;
            })
            .filter(Boolean)
        )].sort().slice(0, 3),
        solo: false,
      })));
      return { ok: false, reason: 'exact-multiples' };
    }
    const partial = matches[0];
    if (!partial) {
      // Terse on purpose: the "No Rawk Found" panel makes the offer to add the
      // band, and two copies of the same sentence on one screen read as a fault.
      contextEl.innerHTML =
        `No match for <strong>${escapeHtml(rawQuery)}</strong> in the tree yet.`;
      setCountsOpen(true, false);
      stage.dispatchEvent(
        new CustomEvent('rbft:sigma-search-miss', { bubbles: true, detail: { query: rawQuery } })
      );
      return { ok: false, reason: 'not-found' };
    }
    return exploreLocalNode(partial);
  }

  function exploreLocalNode(partial) {
    state.anchorSource = 'requested';
    // A new anchor starts from the standard horizon: expansions belong to the
    // view they were performed in, not to every later destination.
    state.maxHops = initialHopsForAnchor(partial.id);
    state.hubGroup = 0;
    renderNeighborhood({ anchorId: partial.id, maxNodes: NEIGHBORHOOD_BUDGET.MAX_NODES });
    // Searching is navigation: the open card described the view we just left,
    // so close it first, then open the card for the new anchor -- the same
    // close-then-highlight ordering travelTo() uses for node clicks. Without
    // this the old band's card stayed open over the new band's view.
    stage.dispatchEvent(
      new CustomEvent('rbft:sigma-travel', { bubbles: true, detail: { anchorId: partial.id } })
    );
    highlightFrom(partial.id);
    return { ok: true, anchorId: partial.id };
  }

  // Expand's answer when there is nowhere to go: the focused popup above
  // the home row, Counts-style, carrying the island sentence or the
  // whole-region sentence. Tapping Expand again puts it away; opening it
  // closes Counts so the two panels never stack.
  function toggleExpandNote() {
    if (!expandNoteEl || !currentExpandMessage) return;
    const open = expandNoteEl.hidden;
    if (open) {
      setCountsOpen(false, false);
      if (expandNoteTextEl) expandNoteTextEl.textContent = currentExpandMessage.text;
      expandNoteEl.dataset.kind = currentExpandMessage.kind;
    }
    expandNoteEl.hidden = !open;
    expandBtn.setAttribute('aria-expanded', String(open));
    updateLabelBlocking();
  }

  function expand() {
    // A proven-whole view: nothing beyond this constellation, so Expand
    // answers with its popup rather than fetching (or re-rendering) the
    // identical view and reading as a hang.
    if (currentExpandMessage) { toggleExpandNote(); return; }
    // GOVERNOR: Expand is another /api/graph-view fetch (hops+1, bigger
    // budget, both capped) — never a local traversal of a corpus that is
    // not on the phone.
    if (state.governor) { void governorExpand(); return; }
    // The deliberate "explore beyond this view" step. Raising the node budget
    // alone does nothing once a view has exhausted its hop radius, so this
    // pushes the horizon out one degree AND raises the budget -- both capped,
    // so expanding stays a series of readable steps rather than an escape
    // hatch to the whole 50K corpus.
    const nextHops = Math.min(state.maxHops + 1, NEIGHBORHOOD_BUDGET.EXPAND_MAX_HOPS);
    const nextNodes = Math.min(
      state.maxNodes + NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES,
      NEIGHBORHOOD_BUDGET.EXPAND_MAX_NODES
    );
    if (nextHops === state.maxHops && nextNodes === state.maxNodes) return;
    state.maxHops = nextHops;
    renderNeighborhood({ anchorId: state.anchorId, maxNodes: nextNodes, animate: false });
  }

  // -- governor layer -------------------------------------------------------
  //
  // Flag-gated; every function here returns early or is never called when
  // state.governor is false, so the local path above is untouched. In
  // governor mode there is NO local corpus: search, travel, Expand and
  // Show-next-group all fetch from the endpoints, and any failure lands in
  // the non-blocking retry state (governorShowRetry) — never a blank graph
  // and never a silent fetch of /api/bands, which would defeat the payload
  // bound the governor exists to enforce.
  //
  // setGovernorView deliberately re-states the node/edge drawing loop from
  // renderNeighborhood instead of refactoring it into a shared helper:
  // the non-governor render path must stay byte-identical in behaviour
  // (1–2° layout lock), and the shared pieces — Sigma setup, the stage,
  // clusterTouringSatellites, resolveGraphCollisions, the camera fit — ARE
  // reused. Only the position source differs (server positions, not a local
  // layout), and the post-passes run in exactly the local order: cluster
  // (band anchors only) before drawing, collisions after drawing.
  //
  // Roles/kinds in governor views come from the server, which computed them
  // against the full corpus before sending the view; the local computation
  // from view links is only a fallback for views that lack them.

  // Degree-pill truth (2026-12-26, SYL): state.maxHops/maxNodes describe
  // the RENDERED view only -- setGovernorView writes them when a view
  // lands, and no caller writes them before a fetch any more. The degree
  // a fetch is heading for lives here instead, purely as a pending mark:
  // the target segment pulses (is-pending) while aria-pressed stays on
  // the rendered degree, and failure simply clears the mark, leaving the
  // pill exactly where the constellation is. Keyed by thinking token so
  // a superseded fetch can never clear a newer fetch's mark.
  let governorPendingDegree = null; // { hops, token, anchorId }
  function syncDegreePending() {
    stage.querySelectorAll('.sigma-mobile-expand button').forEach(button => {
      const pending = Boolean(governorPendingDegree)
        && Number(button.dataset.degree) === Math.min(governorPendingDegree.hops, 4);
      button.classList.toggle('is-pending', pending);
      if (pending) button.setAttribute('aria-busy', 'true');
      else button.removeAttribute('aria-busy');
    });
  }
  function setDegreePending(hops, token, anchorId) {
    governorPendingDegree = { hops, token, anchorId };
    syncDegreePending();
  }
  function clearDegreePending(token = null) {
    if (token !== null && governorPendingDegree && governorPendingDegree.token !== token) return;
    governorPendingDegree = null;
    syncDegreePending();
  }

  function governorShowRetry(pending, status) {
    state.governorFailed = true;
    state.governorPending = pending || null;
    const kind = governorFailureKind(status == null ? null : status);
    contextEl.textContent = governorRetryMessage(kind);
    frontierEl.textContent = 'Tap the constellation to retry.';
    // The constellation behind the message is the PRIOR view, so its Counts
    // rows must not sit under the error as if they described the failed
    // anchor (2026-12-12: a Lou Reed 404 kept the previous view's
    // other-groups sentence). A successful retry re-runs updateChrome,
    // which shows whichever rows the new view earns.
    if (otherGroupsEl) otherGroupsEl.hidden = true;
    if (otherGroupsBtn) otherGroupsBtn.hidden = true;
    if (islandEl) islandEl.hidden = true;
    if (islandBtn) islandBtn.hidden = true;
    if (hubGroupsEl) hubGroupsEl.hidden = true;
    if (hubGroupsBtn) hubGroupsBtn.hidden = true;
    if (expandNoteEl) expandNoteEl.hidden = true;
    // The pill reverts to the rendered degree with the retry state: the
    // pending mark is already cleared by the caller, and this repaint
    // (updateMobileNav reads state.maxHops, which only a landed view
    // writes) guarantees no optimistic degree survives a failure.
    if (state.view) updateMobileNav();
    setCountsOpen(true, false);
    expandBtn.disabled = true;
    expandBtn.setAttribute('aria-disabled', 'true');
  }

  async function governorLoadView({ anchorId, hops, maxNodes, hubGroup, animate = true, thinkingToken = null, waitStartedAt = null }) {
    // FIRST-GROUP ORDERING: hubGroup rides the URL as its own param (the
    // tested governorViewUrl shape is unchanged); the hub cap rides the
    // server default (hubSatelliteCap 10). A new anchor resets hubGroup
    // at the caller by passing 0 explicitly; Expand keeps it (same
    // anchor). state.hubGroup itself is only written when a view lands,
    // like state.maxHops -- a failed fetch must not move either one.
    const group = hubGroup != null ? hubGroup : (state.hubGroup ?? 0);
    const pending = { kind: 'view', anchorId, hops, maxNodes, hubGroup: group, animate };
    // TWINKLING STARS (2026-12-12): every governor fetch thinks the same
    // way -- travel, search, Expand, members group, next group, home,
    // retry. A submitted search hands in the token it began with, so the
    // 300ms beat runs from the submit, not from the second fetch. Only
    // the newest token may land or fail: a superseded fetch returns
    // 'superseded' and paints nothing, so rapid travel can never land a
    // stale constellation, flash a stale retry, or close the new card.
    if (thinkingToken !== null && !thinking.isCurrent(thinkingToken)) return 'superseded';
    const token = thinkingToken !== null ? thinkingToken : thinking.begin();
    // The degree this fetch is heading for pulses on the pill; the
    // pressed segment stays on the rendered degree until the view lands
    // (2026-12-26, SYL -- see governorPendingDegree above).
    setDegreePending(hops, token, anchorId);
    const fail = (status) => {
      if (!thinking.isCurrent(token)) return 'superseded';
      // Stars stop first, immediately; the prior constellation and the
      // existing retry state are what the visitor sees. Never twinkle
      // over an error, timeout included. The pending degree mark clears
      // with it, so the pill reverts to the rendered degree.
      thinking.restore(token);
      clearDegreePending(token);
      governorShowRetry(pending, status);
      return false;
    };
    // Wait budget (2026-12-26): the whole load -- fetch, one 202 poll,
    // body parse -- stays inside GOVERNOR_VIEW_BUDGET_MS. A timed-out or
    // failed compute is never blindly retried; only an explicit 202
    // {status:'computing'} (giant view, background worker already
    // running) earns one poll after a short delay, with whatever budget
    // remains. A second 202 is the retry state, same as before.
    // A submitted search hands in its submit time, so search + view
    // together stay inside the one 5s budget.
    const startedAt = waitStartedAt != null ? waitStartedAt : Date.now();
    const viewUrl = governorViewUrl(anchorId, hops, maxNodes, NEIGHBORHOOD_BUDGET.SATELLITE_CAP) +
      `&hubGroup=${encodeURIComponent(group)}`;
    let response = null;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const timeoutMs = governorViewAttemptTimeoutMs(Date.now() - startedAt);
      if (timeoutMs <= 0) return fail(null);
      try {
        response = await fetch(viewUrl, { signal: AbortSignal.timeout(timeoutMs) });
      } catch (e) {
        return fail(null);
      }
      if (!thinking.isCurrent(token)) return 'superseded';
      if (response.status !== 202 || attempt > 0) break;
      // Computing: wait, then poll once -- but only if the wait itself
      // leaves budget for the poll; otherwise the retry state now beats
      // a poll that cannot finish inside the budget.
      const elapsed = Date.now() - startedAt;
      if (governorViewAttemptTimeoutMs(elapsed + GOVERNOR_COMPUTING_POLL_DELAY_MS) <= 0) break;
      await new Promise(resolve => setTimeout(resolve, GOVERNOR_COMPUTING_POLL_DELAY_MS));
      if (!thinking.isCurrent(token)) return 'superseded';
    }
    if (!response.ok || response.status === 202) {
      return fail(response.status);
    }
    let view = null;
    try {
      view = await response.json();
    } catch (e) {
      return fail(null);
    }
    if (!thinking.isCurrent(token)) return 'superseded';
    if (!view || view.ok === false || !governorViewPayloadOk(view)) {
      return fail(response.status);
    }
    // Draw the real constellation while it is still faded out, then let
    // the controller crossfade it in. A load that beat the 300ms beat
    // never showed stars, so succeed() changes nothing -- no flash. One
    // that lands mid fade-out simply reverses the fade from wherever it
    // had reached, over the 400ms arrival.
    const landed = setGovernorView(view, { animate, fallbackHops: hops, fallbackMaxNodes: maxNodes });
    if (landed === false) { thinking.restore(token); clearDegreePending(token); return false; }
    // The view is rendered: state.maxHops/maxNodes now describe it
    // (setGovernorView wrote them from the payload), so the pending mark
    // clears and the pill's pressed segment -- repainted by
    // updateChrome inside setGovernorView -- is the landed degree.
    // hubGroup likewise settles here: the server's clamped group when it
    // sent one, else the group this fetch actually asked for.
    if (!view.hubGroupInfo) state.hubGroup = group;
    clearDegreePending(token);
    // Paint now, card or no card: the draw above mutates the graph and
    // sets the camera, but an explicit refresh guarantees a frame with
    // the new view instead of waiting on the next interaction/resize
    // (2026-12-26: SYL only appeared once the search card closed).
    renderer.refresh();
    thinking.succeed(token);
    return landed;
  }

  function governorRetry() {
    const pending = state.governorPending;
    if (!pending) return;
    if (pending.kind === 'view') return governorLoadView(pending);
  }

  function governorHopsForAnchor(anchorId, typeHint) {
    try {
      if (masterById.has(anchorId)) return initialHopsForAnchor(anchorId);
    } catch (e) {}
    return typeHint === 'band' ? 1 : Math.min(NEIGHBORHOOD_BUDGET.MAX_HOPS, NEIGHBORHOOD_BUDGET.LANDING_MAX_DEGREE);
  }

  function governorRefreshGroups() {
    fetch(governorGroupsUrl(), { signal: AbortSignal.timeout(8000) })
      .then(response => {
        if (!response.ok) return null;
        return response.json();
      })
      .then(data => {
        if (data && Array.isArray(data.groups)) {
          state.governorGroups = data.groups;
          if (state.view) updateChrome();
        }
      })
      .catch(() => {
        // Groups are advisory: a failed groups fetch hides the other-groups
        // row (updateChrome's showRow false) rather than showing a count.
      });
  }

  function setGovernorView(view, { groups, animate = true, fallbackHops = null, fallbackMaxNodes = null } = {}) {
    if (!governorViewPayloadOk(view)) {
      governorShowRetry({
        kind: 'view',
        anchorId: (view && view.anchor) || state.anchorId,
        hops: (view && view.hops) || state.maxHops,
        maxNodes: (view && view.maxNodes) || state.maxNodes,
        animate,
      }, null);
      return false;
    }
    const anchorId = view.anchor;
    const hops = view.hops != null ? view.hops
      : (fallbackHops != null ? fallbackHops : state.maxHops);

    // Depths and positions arrive as plain objects; the local path uses Maps.
    const depthsMap = new Map();
    Object.entries(view.depths || {}).forEach(([id, hop]) => depthsMap.set(id, Number(hop)));
    const nodes = view.nodes.map(node => {
      const hop = depthsMap.has(node.id) ? depthsMap.get(node.id)
        : (typeof node.hop === 'number' ? node.hop : 0);
      depthsMap.set(node.id, hop);
      return { ...node, hop };
    });
    const links = Array.isArray(view.links) ? view.links : [];
    const positions = new Map();
    Object.entries(view.positions || {}).forEach(([id, point]) => {
      positions.set(id, {
        x: Number(point && point.x) || 0,
        y: Number(point && point.y) || 0,
        hop: depthsMap.get(id) || 0,
      });
    });
    nodes.forEach(node => {
      if (!positions.has(node.id)) positions.set(node.id, { x: 0, y: 0, hop: node.hop || 0 });
    });

    // Build the working graph FROM THE VIEW ONLY — never the corpus.
    master = { nodes, links };
    adjacency = buildAdjacency(nodes, links);
    masterById = new Map(nodes.map(node => [node.id, node]));
    bandNames = nodes.filter(node => node.type === 'band').map(node => node.id);
    components = getConnectedComponents(nodes, links, adjacency);
    state.visitedComponentKeys = new Set();
    state.governorTotalNodes = Number(view.totalNodes);
    state.governorCurrentComponentNodeCount = Number.isFinite(Number(view.currentComponentNodeCount))
      ? Number(view.currentComponentNodeCount)
      : null;
    // An empty groups array is the timed-out groups fetch, not a real
    // "zero groups" answer: treating it as applied would hide the
    // other-groups row forever on boot (the travel path, which passes no
    // groups, retries via governorRefreshGroups). Only a non-empty list
    // counts as applied; otherwise retry the fetch, which re-runs
    // updateChrome when the groups arrive.
    if (Array.isArray(groups) && groups.length) state.governorGroups = groups;
    else if (!state.governorGroups.length) governorRefreshGroups();

    const anchorNode = masterById.get(anchorId);
    const anchorIsBand = anchorNode && anchorNode.type === 'band';
    if (anchorIsBand) {
      try {
        clusterTouringSatellites(positions, links, nodes, depthsMap, anchorId);
      } catch (e) {
        console.warn('Satellite clustering skipped:', e);
      }
    }
    try { stretchForPortrait(positions); } catch (e) { /* visual only */ }
    try { declutterLabels(positions, nodes, links, anchorId, 140); } catch (e) { /* visual only */ }

    // Draw loop, same shape as renderNeighborhood's (see the block comment
    // above for why it is re-stated rather than shared). One deliberate
    // difference: the server already attached role/kind computed from the
    // FULL corpus, which is more correct than anything recomputable from
    // view links alone — so server values win when present, and the local
    // computation is only the fallback for a view that lacks them.
    viewGraph.clear();
    nodes.forEach(node => {
      const point = positions.get(node.id) || { x: 0, y: 0, hop: node.hop || 0 };
      // PARITY FIX: never trust a server 'home-star' kind for a node
      // that is not the home-star node — see governorDrawKind.
      const kind = governorDrawKind({
        nodeId: node.id,
        homeStarId,
        serverKind: node.kind,
        node,
        links: master.links,
      });
      const style = KIND_STYLE[kind] || KIND_STYLE[NODE_KINDS.PLANET];
      const role = node.role || roleForNode(masterById.get(node.id) || node, {
        anchorId,
        links: master.links,
      });
      const hubShrink =
        anchorIsBand &&
        node.id !== anchorId &&
        node.type !== 'band' &&
        style.size >= KIND_STYLE[NODE_KINDS.CONSTELLATION].size;
      const cappedGrow = node.hasMoreSatellites && !hubShrink;
      const nodeSize = hubShrink
        ? KIND_STYLE[NODE_KINDS.PLANET].size
        : cappedGrow
          ? KIND_STYLE[NODE_KINDS.CONSTELLATION].size
          : style.size;
      const masterNode = masterById.get(node.id);
      const isBandNode = (masterNode && masterNode.type === 'band') || node.type === 'band';
      const nodeColor = isBandNode ? '#ffb454' : '#27b8ff';
      const roleSize = !isBandNode
        ? (role === MEMBERSHIP_ROLES.FOUNDER
            ? KIND_STYLE[NODE_KINDS.CONSTELLATION].size
            : role === MEMBERSHIP_ROLES.TOURING
              ? KIND_STYLE[NODE_KINDS.MOON].size
              : KIND_STYLE[NODE_KINDS.PLANET].size)
        : nodeSize;
      viewGraph.addNode(node.id, {
        label: (() => {
          const master = masterById.get(node.id);
          // Same-name bands AND same-name people (same-name-people-v1):
          // a suffixed id ("Skid Row — Aberdeen, WA", "Amy Lee — North
          // Adams, MA") is the label, so twins in one view are tellable
          // apart. The "(musician)" id is not a differentiator a visitor
          // needs -- that person still reads as himself.
          if (master && master.name && master.id !== master.name
            && !master.id.endsWith(PERSON_ID_SUFFIX)) return master.id;
          return nodeLabel(node);
        })(),
        x: point.x,
        y: point.y,
        hop: point.hop,
        kind,
        role,
        type: kind === NODE_KINDS.HOME_STAR ? NODE_TYPES.SOLID : nodeTypeForRole(role),
        entityType: node.type,
        size: roleSize,
        color: nodeColor,
      });
    });
    links.forEach(link => {
      const [source, target] = linkEndpoints(link);
      if (!canRenderEdge(viewGraph, source, target)) return;
      viewGraph.addEdge(source, target, {
        size: 1,
        relation: link.relation || 'member',
        weight: Number(link.weight || 1),
        role: roleFromMembership(link),
      });
    });

    try {
      resolveGraphCollisions(viewGraph, anchorId);
    } catch (e) {
      console.warn('Graph collision cleanup skipped:', e);
    }

    state.layoutExtent = layoutExtent(positions);
    applySizeScale(nodes.length);
    state.anchorId = anchorId;
    state.view = {
      nodes,
      links,
      depths: depthsMap,
      frontier: Array.isArray(view.frontier) ? view.frontier : [],
      truncated: Boolean(view.truncated),
      anchorId,
    };
    state.maxNodes = view.maxNodes != null ? view.maxNodes
      : (fallbackMaxNodes != null ? fallbackMaxNodes : state.maxNodes);
    state.maxHops = hops;
    if (!state.openingAnchorId) state.openingAnchorId = anchorId;
    // FIRST-GROUP ORDERING: the server clamps hubGroup; trust its info so
    // a stale group index can never render an empty hub window.
    state.hubGroupInfo = view.hubGroupInfo || null;
    if (view.hubGroupInfo) state.hubGroup = view.hubGroupInfo.group;
    state.governorFailed = false;
    state.governorPending = null;

    // Governor degradation, stated rather than silent: scene, genre and
    // Recently-added filter client-side on the full corpus, which governor
    // mode deliberately does not download. The controls are disabled (the
    // setGraph guard below is the backstop for any other path that tries).
    if (!state.governorFiltersDisabled) {
      state.governorFiltersDisabled = true;
      const scene = doc.querySelector('#scene-filter');
      if (scene) scene.disabled = true;
      const genre = doc.querySelector('#genre-filter');
      if (genre) genre.disabled = true;
      const recentBtn = filterPanel.querySelector('[data-filter-action="recent"]');
      if (recentBtn) recentBtn.disabled = true;
    }

    clearHighlight();
    updateChrome();
    const fit = landingFitState();
    const fitState = fit
      ? { x: fit.x, y: fit.y + cameraOffsetY(fit.ratio), ratio: fit.ratio, angle: 0 }
      : { x: 0.5, y: 0.5 + cameraOffsetY(fitRatio()), ratio: fitRatio(), angle: 0 };
    if (animate) {
      const camera = renderer.getCamera();
      if (typeof camera.animate === 'function') camera.animate(fitState, { duration: 520 }, positionOverlays);
      else camera.setState(fitState);
      positionOverlays();
    } else {
      renderer.getCamera().setState(fitState);
      positionOverlays();
    }
    // Governor boot lands here, not in first paint: the opening band's
    // card goes up with the constellation (see openAnchorCardIfBand).
    // One-shot -- Expand/travel/search manage their own cards after.
    if (state.openingCardPending) {
      state.openingCardPending = false;
      openAnchorCardIfBand(anchorId);
    }
    return true;
  }

  async function governorExploreFor(rawQuery) {
    const query = normalizeAnchorKey(rawQuery);
    if (!query) return { ok: false, reason: 'empty' };
    // A submitted search thinks from the submit (2026-12-12); the token
    // rides into the view fetch below. Typeahead suggestions deliberately
    // never begin one -- typing must not fade the constellation away.
    const token = thinking.begin();
    const waitStartedAt = Date.now();
    let results = null;
    try {
      const response = await fetch(governorSearchUrl(rawQuery),
        { signal: AbortSignal.timeout(GOVERNOR_SEARCH_FETCH_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`graph-search ${response.status}`);
      const data = await response.json();
      results = data && Array.isArray(data.results) ? data.results : [];
    } catch (e) {
      if (!thinking.isCurrent(token)) return { ok: false, reason: 'superseded' };
      thinking.restore(token);
      clearDegreePending();
      contextEl.innerHTML = 'Search is unavailable right now — try again in a moment.';
      setCountsOpen(true, false);
      hideSuggestions();
      return { ok: false, reason: 'search-unavailable' };
    }
    if (!thinking.isCurrent(token)) return { ok: false, reason: 'superseded' };
    // Exact match only, through the shared folded key the server ranked with
    // (scripts/search-picker.mjs): diacritics and punctuation fold, so
    // "Kings X", "King's X" and the curly-apostrophe form all exact-match
    // King's X. No substring fallback to an unrelated node that merely
    // contains the text -- a non-exact Enter is No Rawk, exactly as before.
    const matches = exactSearchMatches(results, rawQuery);
    if (matches.length > 1) {
      // Exact multiples (Ozzy Osbourne the act + the person, same-name
      // bands, or two names folding equal): the picker asks, with labelled
      // rows. Silently taking the first is what made person and second
      // rows unreachable (2026-12-12).
      thinking.restore(token); // a picker, not a constellation: sky back at once
      clearDegreePending();
      input.focus(); // before rendering: the focus handler hides the box
      renderSuggestions(matches);
      return { ok: false, reason: 'exact-multiples', results: matches };
    }
    const match = matches[0];
    if (!match) {
      thinking.restore(token);
      clearDegreePending();
      contextEl.innerHTML =
        `No match for <strong>${escapeHtml(rawQuery)}</strong> in the tree yet.`;
      setCountsOpen(true, false);
      stage.dispatchEvent(
        new CustomEvent('rbft:sigma-search-miss', { bubbles: true, detail: { query: rawQuery } })
      );
      return { ok: false, reason: 'not-found' };
    }
    return governorOpenSearchResult(match, token, waitStartedAt);
  }

  // Open ONE picked search result by its UUID -- never by re-resolving its
  // plain name, which cannot tell same-name rows apart. A band opens at one
  // degree, a person at the member default (governorHopsForAnchor).
  async function governorOpenSearchResult(match, thinkingToken = null, waitStartedAt = null) {
    state.anchorSource = 'requested';
    // Same card-covering trap as the degree segments (2026-12-26): a
    // search result opened from inside the search card landed centred
    // behind the opaque sheet. Collapse it so the arrival paints in the
    // open; the exact-multiples picker never reaches here, so it keeps
    // its card. closeMobileDrawers is hoisted from the mobile section;
    // this only runs on a user pick/submit, after init.
    closeMobileDrawers();
    // INTEGRATION (governor v1): search results carry Neon uuids in `id`,
    // and /api/graph-view resolves a uuid anchor server-side to its graph
    // display id (see _graph_view.mjs resolveAnchorId), returning that
    // display id as view.anchor. Passing the uuid — not the plain name —
    // is what makes colliding same-name bands addressable: a plain name
    // cannot address a city-suffixed display id and would 404 into the
    // retry state instead of landing on the wrong twin.
    const hops = governorHopsForAnchor(match.id || match.name, match.type);
    const moved = await governorLoadView({
      anchorId: match.id || match.name,
      hops,
      maxNodes: NEIGHBORHOOD_BUDGET.MAX_NODES,
      hubGroup: 0,
      animate: true,
      thinkingToken,
      waitStartedAt,
    });
    if (moved === 'superseded') return { ok: false, reason: 'superseded' };
    // state.anchorId is now the server-resolved display id (view.anchor),
    // which is what the view graph and the card actually key on.
    const resolvedId = state.anchorId;
    stage.dispatchEvent(
      new CustomEvent('rbft:sigma-travel', { bubbles: true, detail: { anchorId: resolvedId } })
    );
    if (moved) highlightFrom(resolvedId);
    return { ok: true, anchorId: resolvedId };
  }

  async function governorTravelTo(node) {
    state.anchorSource = 'requested';
    let typeHint = null;
    try {
      if (viewGraph.hasNode(node)) typeHint = viewGraph.getNodeAttribute(node, 'entityType');
    } catch (e) {}
    const hops = governorHopsForAnchor(node, typeHint);
    const moved = await governorLoadView({
      anchorId: node,
      hops,
      maxNodes: NEIGHBORHOOD_BUDGET.MAX_NODES,
      hubGroup: 0,
      animate: true,
    });
    if (moved === 'superseded') return;
    stage.dispatchEvent(
      new CustomEvent('rbft:sigma-travel', { bubbles: true, detail: { anchorId: node } })
    );
    if (moved) highlightFrom(node);
  }

  async function governorExpand() {
    const { nextHops, nextNodes, changed } = governorExpandParams({
      maxHops: state.maxHops,
      maxNodes: state.maxNodes,
    });
    if (!changed) return;
    // No optimistic state write: state.maxHops/maxNodes keep describing
    // the rendered view until setGovernorView lands the wider one; the
    // target degree pulses as pending meanwhile (governorLoadView).
    await governorLoadView({
      anchorId: state.anchorId,
      hops: nextHops,
      maxNodes: nextNodes,
      animate: false,
    });
  }

  async function governorGoHome(home) {
    const hops = governorHopsForAnchor(home, null);
    const moved = await governorLoadView({
      anchorId: home,
      hops: Math.min(hops, NEIGHBORHOOD_BUDGET.LANDING_MAX_DEGREE),
      maxNodes: NEIGHBORHOOD_BUDGET.LANDING_MAX_NODES,
      hubGroup: 0,
      animate: true,
    });
    if (moved && moved !== 'superseded') openAnchorCardIfBand(state.anchorId);
  }

  async function showNextGovernorGroup() {
    const target = state.nextGroupAnchor;
    if (!target) return;
    const hops = governorHopsForAnchor(target, null);
    const moved = await governorLoadView({
      anchorId: target,
      hops,
      maxNodes: NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES,
      hubGroup: 0,
      animate: true,
    });
    if (moved && moved !== 'superseded') {
      stage.dispatchEvent(
        new CustomEvent('rbft:sigma-travel', { bubbles: true, detail: { anchorId: state.anchorId } })
      );
      openAnchorCardIfBand(state.anchorId);
    }
  }

  // -- wiring ---------------------------------------------------------------

  /**
   * Travels to a node: it becomes the centre of a fresh neighbourhood, and stays
   * highlighted so the connections that brought you there still read.
   *
   * This is what makes the graph feel like a place rather than a picture. Mike
   * McCready sits 6 degrees from Aaron and Pearl Jam sits 7, so reaching Pearl
   * Jam by expanding would mean pulling in hundreds of nodes to show one band;
   * travelling to Mike puts it one hop away. Clicking is how you cross the
   * galaxy, one star at a time.
   */
  function travelTo(node) {
    if (!node) return;
    // Clicking the current centre is not travel -- just re-assert the highlight,
    // so a second click on the anchor does not re-render the same view.
    if (node === state.anchorId) {
      highlightFrom(node);
      return;
    }
    // GOVERNOR: travel is a /api/graph-view fetch for the tapped node.
    if (state.governor) { void governorTravelTo(node); return; }
    state.anchorSource = 'requested';
    state.maxHops = initialHopsForAnchor(node);
    state.hubGroup = 0;
    const moved = renderNeighborhood({
      anchorId: node,
      maxNodes: NEIGHBORHOOD_BUDGET.MAX_NODES,
    });
    // renderNeighborhood clears the highlight as part of drawing a new view;
    // re-applying it after the fact is what keeps the clicked node lit on
    // arrival, which is the difference between travelling and being teleported.
    // Travel is announced BEFORE the highlight, and the order is the whole bug:
    // the page closes any open card on travel, because the view that card
    // described is gone. Highlighting dispatches rbft:sigma-select, which opens
    // the card for the clicked node -- so announcing travel afterwards closed the
    // card that had just been opened, and only a SECOND click (which is not
    // travel, so it only re-highlights) could make it stick. Stale card closes
    // first, new card opens second.
    stage.dispatchEvent(
      new CustomEvent('rbft:sigma-travel', { bubbles: true, detail: { anchorId: node } })
    );
    if (moved !== false) highlightFrom(node);
  }

  // Draggable nodes v3: press-drag moves a single node. Neighbors stay put,
  // edges stretch. Custom hit detection with forgiving grab radius.
  // Focus gestures (2026-11-04): <10px movement + quick release = short
  // press (focus in place: glow + card, no travel); holding past
  // LONG_PRESS_MS = long-press (travel). >=10px = drag (moves, suppresses
  // both). Double-click does not travel: double-tap is the mobile zoom
  // gesture, and one rule everywhere beats a second nav gesture that
  // works only on desktop. Positions are session-only: navigating resets
  // the layout.
  const DRAG_THRESHOLD_PX = 10;
  const LONG_PRESS_MS = 500;
  const GRAB_RADIUS_TOUCH_PX = 25; // fat fingers need forgiveness
  const GRAB_RADIUS_MOUSE_PX = 10; // hover already expands nodes on desktop
  let dragState = null;
  let suppressNextClick = false;
  const activePointers = new Set();

  function pointerToGraph(clientX, clientY) {
    try {
      const rect = canvasHost.getBoundingClientRect();
      return renderer.viewportToGraph({
        x: clientX - rect.left,
        y: clientY - rect.top,
      });
    } catch (err) { return null; }
  }

  function findNodeNear(graphX, graphY, pointerType, viewportPoint = null) {
    // Nearest node within grab radius (screen space converted to graph).
    // Touch gets a forgiving radius; mouse is precise (hover expands nodes).
    const grabPx = pointerType === 'touch' ? GRAB_RADIUS_TOUCH_PX : GRAB_RADIUS_MOUSE_PX;
    let ratio = 1;
    try { ratio = renderer.getCamera().ratio || 1; } catch (err) {}
    const threshold = grabPx * ratio;
    let closest = null;
    let closestDist = threshold;
    try {
      viewGraph.forEachNode((nodeId) => {
        let x, y;
        try {
          x = viewGraph.getNodeAttribute(nodeId, 'x');
          y = viewGraph.getNodeAttribute(nodeId, 'y');
        } catch (err) { return; }
        if (x == null || y == null) return;
        const dist = Math.hypot(x - graphX, y - graphY);
        if (dist < closestDist) {
          closestDist = dist;
          closest = nodeId;
        }
      });
    } catch (err) {}
    if (closest) return closest;
    // Label hit target (2026-12-19): the name is the readable target, and
    // at Expand density the dot alone is a 10px mouse target -- clicking
    // "Kreator" missed the dot, read as empty space, and no card opened.
    // A visible (unblocked) label's box, padded a few px, hits its node;
    // the same outwardLabelBox placement the renderer draws, so what you
    // click is what you see. Dot hits above always win; among overlapping
    // label boxes the nearest node centre wins.
    if (!viewportPoint) return null;
    const pad = pointerType === 'touch' ? 8 : 4;
    const size = renderer.getSetting('labelSize') || 12;
    labelMetrics.font = `${renderer.getSetting('labelWeight') || 'normal'} ${size}px `
      + `${renderer.getSetting('labelFont') || 'sans-serif'}`;
    const hubX = hubViewportX();
    let labelHit = null;
    let labelHitDist = Infinity;
    try {
      viewGraph.forEachNode((nodeId, attrs) => {
        if (!attrs.label || state.labelBlocked.has(nodeId)) return;
        const display = renderer.getNodeDisplayData(nodeId);
        if (!display) return;
        const point = renderer.graphToViewport({ x: attrs.x, y: attrs.y });
        const box = outwardLabelBox({
          x: point.x,
          y: point.y,
          nodeSize: display.size,
          label: attrs.label,
          hubX,
          labelSide: labelSideFor(nodeId),
          labelOffsetY: labelOffsetYFor(nodeId),
          labelSize: size,
          measureText: text => labelMetrics.measureText(text),
        });
        if (viewportPoint.x < box.left - pad || viewportPoint.x > box.right + pad ||
            viewportPoint.y < box.top - pad || viewportPoint.y > box.bottom + pad) return;
        const dist = Math.hypot(point.x - viewportPoint.x, point.y - viewportPoint.y);
        if (dist < labelHitDist) {
          labelHitDist = dist;
          labelHit = nodeId;
        }
      });
    } catch (err) {}
    return labelHit;
  }

  // Single-node drag: only the grabbed node moves. Neighbors stay put,
  // edges stretch to show the connections are still there.

  function startDrag(nodeId, clientX, clientY, pointerId, pointerType) {
    const graphPos = pointerToGraph(clientX, clientY);
    if (!graphPos) return false;
    // Mobile: no node dragging (Aaron, 2026-12-21) -- pan/zoom only,
    // nodes flew when trying to pan. Tap and long-press still tracked;
    // the camera stays enabled so the gesture pans the sky instead.
    // Desktop mouse drag stays.
    const noNodeDrag = state.isNarrowViewport || pointerType === 'touch';

    dragState = {
      nodeId,
      pointerId,
      noNodeDrag,
      origin: {
        x: viewGraph.getNodeAttribute(nodeId, 'x'),
        y: viewGraph.getNodeAttribute(nodeId, 'y'),
      },
      startClient: { x: clientX, y: clientY },
      lastGraph: graphPos,
      dragged: false,
      longPress: false,
      longPressTimer: null,
    };

    // A hold is the nav gesture, but travel waits for release: firing it
    // mid-press would re-render while the camera is disabled for the drag
    // and the pointer is still down. The timer only arms the flag; endDrag
    // does the travelling.
    dragState.longPressTimer = setTimeout(() => {
      if (!dragState || dragState.dragged || dragState.longPress) return;
      dragState.longPress = true;
      dragState.longPressTimer = null;
      suppressNextClick = true;
    }, LONG_PRESS_MS);

    if (!noNodeDrag) {
      try { renderer.getCamera().disable(); } catch (err) {}
    }
    return true;
  }

  function moveDrag(clientX, clientY) {
    if (!dragState) return;

    const dx = clientX - dragState.startClient.x;
    const dy = clientY - dragState.startClient.y;
    if (!dragState.dragged && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
    dragState.dragged = true;
    // A real drag cancels the hold: dragging a node must never travel.
    if (dragState.longPressTimer) {
      clearTimeout(dragState.longPressTimer);
      dragState.longPressTimer = null;
    }
    // Mobile pan: node stays put, camera (still enabled) does the moving.
    if (dragState.noNodeDrag) return;

    const graphPos = pointerToGraph(clientX, clientY);
    if (!graphPos) return;

    const deltaX = graphPos.x - dragState.lastGraph.x;
    const deltaY = graphPos.y - dragState.lastGraph.y;
    dragState.lastGraph = graphPos;

    try {
      const id = dragState.nodeId;
      const curX = viewGraph.getNodeAttribute(id, 'x');
      const curY = viewGraph.getNodeAttribute(id, 'y');
      if (curX != null && curY != null) {
        viewGraph.setNodeAttribute(id, 'x', curX + deltaX);
        viewGraph.setNodeAttribute(id, 'y', curY + deltaY);
      }
      renderer.refresh();
    } catch (err) { /* ignore transient errors during drag */ }
  }

  // Pinch guard (Aaron, 2026-12-21): first finger on a node starts a drag
  // and disables the camera; a second finger is a pinch, not a drag --
  // cancel the drag, put the node back, hand the camera to Sigma's pinch.
  // Without this the node was dragged across a zooming/flipping view and
  // the constellation collapsed into a line.
  function cancelDragForPinch() {
    if (!dragState) return;
    if (dragState.longPressTimer) clearTimeout(dragState.longPressTimer);
    try {
      if (dragState.origin && dragState.origin.x != null) {
        viewGraph.setNodeAttribute(dragState.nodeId, 'x', dragState.origin.x);
        viewGraph.setNodeAttribute(dragState.nodeId, 'y', dragState.origin.y);
      }
      renderer.refresh();
    } catch (err) {}
    try { renderer.getCamera().enable(); } catch (err) {}
    dragState = null;
    suppressNextClick = true;
    setTimeout(() => { suppressNextClick = false; }, 250);
  }

  function endDrag() {
    if (!dragState) return;
    try { renderer.getCamera().enable(); } catch (err) {}
    if (dragState.longPressTimer) {
      clearTimeout(dragState.longPressTimer);
      dragState.longPressTimer = null;
    }
    // A hold past LONG_PRESS_MS travels: the hold, not the release, is
    // the nav gesture. Travel on release keeps the camera enabled and
    // the pointer up before the view re-renders.
    if (dragState.longPress) {
      const nodeId = dragState.nodeId;
      dragState = null;
      if (nodeId) travelTo(nodeId);
      return;
    }
    if (dragState.dragged) {
      suppressNextClick = true;
      setTimeout(() => { suppressNextClick = false; }, 100);
    } else {
      // Short press (not a drag, not a hold): focus in place. highlightFrom
      // glows the node's threads, dims the rest, and opens its card via
      // rbft:sigma-select -- no travel, no re-render, no layout change.
      // This bypasses Sigma's clickNode event, which was unreliable with
      // the custom pointer handling. findNodeNear already did the hit
      // detection on pointerdown. suppressNextClick keeps clickNode from
      // re-firing the same focus (and its governor card fetch) right after.
      const tappedId = dragState.nodeId;
      dragState = null;
      suppressNextClick = true;
      setTimeout(() => { suppressNextClick = false; }, 100);
      if (tappedId) highlightFrom(tappedId);
      return;
    }
    dragState = null;
  }

  // Pointer events on the canvas host: unified mouse/touch handling.
  canvasHost.addEventListener('pointerdown', (e) => {
    activePointers.add(e.pointerId);
    if (activePointers.size > 1) { cancelDragForPinch(); return; }
    if (dragState) return; // already dragging
    // Only left button / touch contact.
    if (e.pointerType === 'mouse' && e.button !== 0) return;

    const graphPos = pointerToGraph(e.clientX, e.clientY);
    if (!graphPos) return;

    const rect = canvasHost.getBoundingClientRect();
    const nodeId = findNodeNear(graphPos.x, graphPos.y, e.pointerType, {
      x: e.clientX - rect.left,
      y: e.clientY - rect.top,
    });
    if (!nodeId) return; // pressed empty space: let it pan normally

    if (startDrag(nodeId, e.clientX, e.clientY, e.pointerId, e.pointerType)) {
      // No preventDefault() here: it would block the compatibility mouse events
      // Sigma uses for clickNode detection, breaking tap-to-travel. Drag
      // prevention happens in pointermove once movement exceeds the threshold.
      // Mobile pan: no capture either, Sigma needs the moves to pan.
      if (!dragState.noNodeDrag) {
        try { canvasHost.setPointerCapture(e.pointerId); } catch (err) {}
      }
    }
  });

  canvasHost.addEventListener('pointermove', (e) => {
    if (!dragState || activePointers.size > 1) return;
    if (dragState.pointerId != null && e.pointerId !== dragState.pointerId) return;
    if (!dragState.noNodeDrag) e.preventDefault();
    moveDrag(e.clientX, e.clientY);
  });

  canvasHost.addEventListener('pointerup', (e) => {
    activePointers.delete(e.pointerId);
    if (!dragState) return;
    try { canvasHost.releasePointerCapture(e.pointerId); } catch (err) {}
    endDrag();
  });

  canvasHost.addEventListener('pointercancel', (e) => {
    activePointers.delete(e.pointerId);
    endDrag();
  });

  // Fallback path for taps the custom pointer handling did not already
  // serve: a tap focuses, exactly like endDrag's short-press path. Travel
  // lives only on the long-press, so no Sigma event may travel on its own.
  renderer.on('clickNode', ({ node }) => {
    if (suppressNextClick) return;
    highlightFrom(node);
  });
  // Double-click does not travel: double-tap is the mobile zoom gesture,
  // and one rule everywhere beats a desktop-only second nav gesture. A
  // double-click is just two focuses on the same node.
  renderer.on('doubleClickNode', ({ node }) => {
    if (suppressNextClick) return;
    highlightFrom(node);
  });
  // Empty-space tap: release the focus glow AND tell the page to close
  // the card, so the view is free for the next node (focus ruling,
  // 2026-11-04). The module clears the glow; the page owns the card.
  renderer.on('clickStage', () => {
    clearHighlight();
    closePowerCard();
    stage.dispatchEvent(new CustomEvent('rbft:sigma-stage-tap', { bubbles: true }));
  });
  // afterRender fires once per painted frame, with the camera in its final
  // state for that frame -- the only place the DOM home-star overlay can be
  // kept exactly on top of its WebGL node during pans, zooms and animated
  // camera flights.
  renderer.on('afterRender', () => {
    positionOverlays();
    updateLabelBlocking();
    updateParallax();
  });

  renderer.on('resize', () => {
    applySizeScale();
    // The pill rewraps on a narrow window, which moves the toggle, and the
    // menu is anchored to the toggle -- so re-anchor on resize.
    positionFilters();
    positionActionsRow();
  });

  // Any reflow of the chrome moves the zones labels are measured against.
  const chromeObserver = typeof ResizeObserver === 'function'
    ? new ResizeObserver(() => updateLabelBlocking())
    : null;
  if (chromeObserver) {
    [heroEl, footerEl, homeLabelEl, nodeCardEl].forEach(el => { if (el) chromeObserver.observe(el); });
  }

  // Closing the card is a class change, not a resize, so the size observer above
  // can miss it and leave a zone standing where there is no longer a card.
  let cardWasOpenForFit = false;
  const cardStateObserver = nodeCardEl && typeof MutationObserver === 'function'
    ? new MutationObserver(() => {
        updateLabelBlocking();
        // Card arriving after landing (card-on-open) shrinks the free
        // sky on mobile: reframe above it. Hide/reopen via the nav
        // chevron reframes in setMobileCardHidden; this covers opens
        // and closes from selection/travel.
        const open = nodeCardEl.classList.contains('is-open')
          && !nodeCardEl.classList.contains('node-card--nav-hidden');
        if (open !== cardWasOpenForFit) {
          cardWasOpenForFit = open;
          if (state.isNarrowViewport && state.view) {
            if (typeof requestAnimationFrame === 'function') requestAnimationFrame(reframeForCardChange);
            else reframeForCardChange();
          }
        }
      })
    : null;
  if (cardStateObserver) {
    cardStateObserver.observe(nodeCardEl, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    hideSuggestions();
    exploreFor(input.value);
  });

  /**
   * Renders the custom suggestion dropdown. It replaces the native datalist,
   * whose popup the browser draws over the phone keyboard -- this one is
   * capped at 38vh and scrolls internally (see the .sigma-suggest CSS).
   */
  function renderSuggestions(results) {
    clearTimeout(suggestBlurTimer);
    suggestResults = (Array.isArray(results) ? results : [])
      .map(result => (typeof result === 'string' ? { name: result } : result))
      .filter(result => result && (result.name || result.id));
    suggestActive = -1;
    input.removeAttribute('aria-activedescendant');
    if (!suggestResults.length) {
      hideSuggestions();
      return;
    }
    const labels = searchResultLabels(suggestResults);
    suggestBox.innerHTML = labels
      .map((label, i) =>
        `<button type="button" role="option" id="sigma-suggest-${i}" ` +
        `aria-selected="false" class="sigma-suggest__item" data-idx="${i}">` +
        `${escapeHtml(label.name)}` +
        (label.hint ? ` <span class="sigma-suggest__hint">— ${escapeHtml(label.hint)}</span>` : '') +
        `</button>`)
      .join('');
    suggestBox.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function hideSuggestions() {
    suggestBox.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    suggestActive = -1;
    // The offered list dies with the box (2026-11-18): a stale list must
    // never be pickable or arrow-walkable after the dropdown closes.
    suggestResults = [];
  }

  function syncSuggestActive() {
    const rows = suggestBox.querySelectorAll('.sigma-suggest__item');
    rows.forEach((row, i) => {
      const on = i === suggestActive;
      row.setAttribute('aria-selected', String(on));
      if (on) {
        input.setAttribute('aria-activedescendant', row.id);
        row.scrollIntoView({ block: 'nearest' });
      }
    });
    if (suggestActive < 0) input.removeAttribute('aria-activedescendant');
  }

  function pickSuggestion(result) {
    if (!result) return;
    const picked = typeof result === 'string' ? { name: result } : result;
    if (!picked.name && !picked.id) return;
    input.value = picked.name || picked.id;
    hideSuggestions();
    input.blur();
    // The exact row, by UUID (or by local node id off the governor path) --
    // never a fresh search by plain name, which lands on the first twin.
    if (state.governor && picked.id) { void governorOpenSearchResult(picked); return; }
    if (picked.localId) {
      const node = master.nodes.find(entry => entry.id === picked.localId);
      if (node) { exploreLocalNode(node); return; }
    }
    exploreFor(picked.name);
  }

  // A tap on a row picks it. mousedown + preventDefault keeps focus in the
  // field so the blur handler below cannot hide the box before the tap lands.
  suggestBox.addEventListener('mousedown', event => {
    const btn = event.target.closest('[data-idx]');
    if (!btn) return;
    event.preventDefault();
    pickSuggestion(suggestResults[Number(btn.dataset.idx)]);
  });

  // Tapping a suggestion used to only fill the field -- the browser never
  // submitted. If the field's value is a complete suggestion, treat the pick
  // as the search itself: go there immediately instead of making the visitor
  // find the magnifier. Two ways to go: tap a suggestion, or tap blue.
  // Tapping the search field no longer opens the browse list: the dropdown
  // appears only once the visitor types (3+ characters, ranked and capped).
  // The empty-field list fanned hundreds of rows across the constellation
  // on every tap.
  input.addEventListener('focus', () => {
    hideSuggestions();
  });
  input.addEventListener('input', () => {
    const value = input.value.trim();
    if (!value) {
      hideSuggestions();
      return;
    }
    // No auto-pick on a typed exact name (search-picker-v1): the name may
    // be several nodes, and only an explicit row pick or Enter may choose.
    // Dropdown etiquette: below three characters the query matches too much
    // of the corpus to offer anything useful, so the list stays hidden until
    // the visitor has typed enough to mean it.
    if (value.length < MIN_SUGGEST_CHARS) {
      hideSuggestions();
      return;
    }
    // GOVERNOR: suggestions come from /api/graph-search (debounced), not
    // from the local name lists — there is no corpus on the phone to rank.
    if (state.governor) {
      clearTimeout(state.governorSearchTimer);
      state.governorSearchTimer = setTimeout(() => {
        fetch(governorSearchUrl(value), { signal: AbortSignal.timeout(8000) })
          .then(response => {
            if (!response.ok) throw new Error(`graph-search ${response.status}`);
            return response.json();
          })
          .then(data => {
            if (input.value.trim() !== value) return; // a newer keystroke owns the box
            const results = (data && Array.isArray(data.results) ? data.results : [])
              .filter(result => result && (result.name || result.id));
            renderSuggestions(results.slice(0, MAX_TYPEAHEAD_SUGGESTIONS));
          })
          .catch(() => hideSuggestions());
      }, 200);
      return;
    }
    // Filter-as-you-type: the suggestion list only holds 800 of 6,245 bands,
    // so a static alphabetical slice hides N-Z entirely. Rebuild the options
    // from the query so "weezer" always offers Weezer, "nirv" offers Nirvana.
    // Ranked, not just alphabetical: prefix matches read as the answer, and
    // the list is capped because even a three-letter query like "the" matches
    // a huge slice of the universe.
    const query = normalizeSearchKey(value);
    const starts = [];
    const contains = [];
    for (let i = 0; i < allBandDisplayNames.length; i++) {
      if (soloNameKeys.has(normalizeSearchKey(allBandDisplayNames[i]))) continue;
      const folded = foldedBandDisplayNames[i];
      if (folded.startsWith(query)) starts.push(allBandDisplayNames[i]);
      else if (folded.includes(query)) contains.push(allBandDisplayNames[i]);
    }
    // Also match musician names (2026-10-12): members share the dropdown.
    for (let i = 0; i < allMemberDisplayNames.length; i++) {
      // A colliding plain name is offered as its distinct object rows
      // below, never as one ambiguous string row.
      if (personNameCounts.get(normalizeSearchKey(allMemberDisplayNames[i])) > 1) continue;
      if (soloNameKeys.has(normalizeSearchKey(allMemberDisplayNames[i]))) continue;
      if (collidingMemberIds.has(allMemberDisplayNames[i])) continue;
      const folded = foldedMemberDisplayNames[i];
      if (folded.startsWith(query)) starts.push(allMemberDisplayNames[i]);
      else if (folded.includes(query)) contains.push(allMemberDisplayNames[i]);
    }
    for (let i = 0; i < collidingMemberSuggestions.length; i++) {
      const folded = foldedCollidingMemberNames[i];
      if (folded.startsWith(query)) starts.push(collidingMemberSuggestions[i]);
      else if (folded.includes(query)) contains.push(collidingMemberSuggestions[i]);
    }
    for (let i = 0; i < collidingBandSuggestions.length; i++) {
      const folded = foldedCollidingBandNames[i];
      if (folded.startsWith(query)) starts.push(collidingBandSuggestions[i]);
      else if (folded.includes(query)) contains.push(collidingBandSuggestions[i]);
    }
    const alpha = (a, b) => String(a && a.name ? a.name : a)
      .localeCompare(String(b && b.name ? b.name : b), undefined, { sensitivity: 'base', numeric: true });
    // verify-refresh-v1: exact-city matches (home/formation/origin/
    // also) surface between name-prefix and name-substring, labelled
    // with their relationship -- Detroit finds Alice Cooper (home),
    // Phoenix finds her formed-there. Exact city only, no substring.
    const placeMatches = [];
    const seenPlaceIds = new Set();
    for (const node of master.nodes) {
      const pm = exactPlaceMatchForNode(node, value);
      if (!pm || seenPlaceIds.has(node.id)) continue;
      seenPlaceIds.add(node.id);
      placeMatches.push({
        localId: node.id,
        name: node.name || displayNameForId(node.id),
        type: node.type === 'person' ? 'member' : 'band',
        city: node.city || null, state: node.state || null, country: node.country || null,
        placeMatch: pm,
      });
    }
    // member-card-v1: role interleave, mirroring graph-search -- home
    // matches must not starve formation matches at the cap (Phoenix).
    placeMatches.sort(alpha);
    renderSuggestions([...starts.sort(alpha), ...interleavePlaceMatches(placeMatches), ...contains.sort(alpha)]
      .slice(0, MAX_TYPEAHEAD_SUGGESTIONS));
  });
  // Arrow keys walk the rows, Enter picks the highlighted one (a plain Enter
  // with nothing highlighted still submits the form), Escape dismisses.
  input.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      hideSuggestions();
      return;
    }
    if (suggestBox.hidden || !suggestResults.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const dir = event.key === 'ArrowDown' ? 1 : -1;
      suggestActive = suggestActive < 0
        ? (dir > 0 ? 0 : suggestResults.length - 1)
        : (suggestActive + dir + suggestResults.length) % suggestResults.length;
      syncSuggestActive();
    } else if (event.key === 'Enter' && suggestActive >= 0) {
      event.preventDefault();
      pickSuggestion(suggestResults[suggestActive]);
    }
  });
  // Tapping anywhere else dismisses. The small delay is belt-and-braces: row
  // taps are already handled on mousedown above, but a slow tap should never
  // strand an open box over the constellation.
  input.addEventListener('blur', () => {
    suggestBlurTimer = setTimeout(hideSuggestions, 120);
  });
  // -- shortcut row ---------------------------------------------------------

  /**
   * Returns the constellation to its opening state: the default anchor at the
   * centre, budgets back to the opening view. "Reset" on its own is ambiguous,
   * which is exactly why the pill carries a sentence.
   */
  function goHome() {
    state.anchorSource = 'default';
    if (!state.governor) {
      state.maxHops = initialHopsForAnchor(homeStarId);
      state.hubGroup = 0;
    }
    clearHighlight();
    // The view they OPENED with, which is not necessarily the default anchor.
    // Most visitors arrive on a link shared by another user, so for them
    // "start over" means the band in that link -- sending them to the project's
    // default anchor instead would drop them somewhere they have never been.
    const home = state.openingAnchorId || homeStarId || NEIGHBORHOOD_BUDGET.DEFAULT_ANCHOR;
    // GOVERNOR: Reset re-fetches the opening view instead of traversing
    // locally (the travel event below is shared by both paths).
    if (state.governor) void governorGoHome(home);
    else renderNeighborhood({
      anchorId: home,
      maxNodes: NEIGHBORHOOD_BUDGET.LANDING_MAX_NODES,
      animate: true,
    });
    // Resetting is navigation too: retire any open card, since the view it
    // described is gone -- then the opening band's card goes back up, the
    // same opening state a fresh visit gets (2026-12-19). Travel first,
    // highlight second, or the close would kill the card just opened.
    stage.dispatchEvent(
      new CustomEvent('rbft:sigma-travel', { bubbles: true, detail: { anchorId: home } })
    );
    if (!state.governor) openAnchorCardIfBand(home);
  }

  /**
   * Positions the shared popover under a pill, clamped to stay on screen -- the
   * end pills of a centred row would otherwise push it off the edge.
   */
  function showTip(button) {
    const item = STAGE_ACTIONS.find(entry => entry.key === button.dataset.key);
    if (!item) return;
    tip.textContent = item.detail;
    tip.hidden = false;
    const stageBox = stage.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    const width = tip.offsetWidth;
    const margin = 10;
    let left = box.left - stageBox.left + box.width / 2 - width / 2;
    left = Math.max(margin, Math.min(left, stageBox.width - width - margin));
    tip.style.left = `${left}px`;
    tip.style.top = `${box.bottom - stageBox.top + 8}px`;
    button.setAttribute('aria-expanded', 'true');
  }

  // Under the Filter pill, clamped inside the stage. Measured after the panel is
  // visible, because a hidden element has no width to centre.
  function positionFilters() {
    const button = actionButtons.get('filter');
    if (!button || !filterPanel || filterPanel.hidden) return;
    const stageBox = stage.getBoundingClientRect();
    const box = button.getBoundingClientRect();
    const width = filterPanel.offsetWidth;
    const margin = 10;
    let left = box.left - stageBox.left + box.width / 2 - width / 2;
    left = Math.max(margin, Math.min(left, stageBox.width - width - margin));
    filterPanel.style.left = `${left}px`;
    filterPanel.style.top = `${box.bottom - stageBox.top + 10}px`;
  }

  /**
   * Sits the actions row where its own layout needs it to be. .sigma-actions
   * is a SIBLING of .sigma-hero, not a child of it (see the CSS comment on
   * .sigma-actions for why), so it no longer inherits a position from
   * whatever it would otherwise be laid out inside of -- the (closed, until
   * now) menu's own trigger. It needs a real measurement: the toggle moves
   * whenever the header itself is resized.
   *
   * One function, not two: there is exactly one place a resize has to
   * remember to call -- see the 'resize' listener below, and
   * toggleActionsMenu(), which also calls this right before opening so the
   * circles are never stale from a scroll or an orientation change since
   * the last resize.
   */
  function positionActionsRow() {
    const stageBox = stage.getBoundingClientRect();
    if (!menuToggle) return;
    const toggleBox = menuToggle.getBoundingClientRect();
    actionRow.style.top = `${toggleBox.bottom - stageBox.top + 10}px`;
    actionRow.style.right = `${stageBox.right - toggleBox.right}px`;
    actionRow.style.left = 'auto';
  }

  function hideTip() {
    tip.hidden = true;
    actionButtons.forEach(button => button.removeAttribute('aria-expanded'));
  }

  /**
   * Opens or closes the filter panel, and keeps the pill's state dot honest.
   */
  function toggleFilters(force = null) {
    const open = force === null ? filterPanel.hidden : force;
    filterPanel.hidden = !open;
    const pill = actionButtons.get('filter');
    if (pill) pill.setAttribute('aria-expanded', String(open));
    if (open) {
      syncFilterState();
      positionFilters();
    }
  }

  /**
   * Reflects the page's filter state in the panel and on the pill.
   *
   * Read from the page rather than tracked here: the same filters can be changed
   * from the SVG renderer's own controls, from Reset view, or by a country chip,
   * and a second copy of that state would drift.
   */
  function syncFilterState() {
    const recentChip = doc.querySelector('.tool-chip[data-action="recent"]');
    const recentOn = recentChip ? recentChip.getAttribute('aria-pressed') === 'true' : false;
    const recentBtn = filterPanel.querySelector('[data-filter-action="recent"]');
    if (recentBtn) {
      recentBtn.setAttribute('aria-pressed', String(recentOn));
      // The page disables Recently-added when the data carries no timestamps.
      recentBtn.disabled = !recentChip || recentChip.disabled;
    }
    const scene = doc.querySelector('#scene-filter');
    const genre = doc.querySelector('#genre-filter');
    const active =
      recentOn ||
      (scene && scene.value && scene.value !== 'all') ||
      (genre && genre.value && genre.value !== 'all');
    const pill = actionButtons.get('filter');
    if (pill) pill.setAttribute('data-active', String(Boolean(active)));
  }

  /**
   * Opens or closes the actions menu -- the hamburger in the pill, at every
   * viewport. force:false from the shared dismiss handlers below closes it
   * wherever it was opened from.
   */
  function toggleActionsMenu(force = null) {
    const open = force === null ? !actionRow.classList.contains('is-open') : force;
    // Measured fresh right before showing, same reasoning as
    // positionFilters() being called from toggleFilters(): the toggle's rect
    // can be stale from a scroll or a device rotation since the last resize.
    if (open) positionActionsRow();
    actionRow.classList.toggle('is-open', open);
    if (menuToggle) menuToggle.setAttribute('aria-expanded', String(open));
    if (!open) hideTip();
  }

  if (menuToggle) {
    menuToggle.addEventListener('click', event => {
      // Same stopPropagation reasoning as the action pills below: without it,
      // the click that opens the sheet also reaches the page's own
      // outside-click handler and closes something else in the same tick.
      event.stopPropagation();
      toggleActionsMenu();
    });
  }

  filterPanel.addEventListener('click', event => {
    const button = event.target.closest('[data-filter-action]');
    if (!button) return;
    // The page closes its popovers on any outside click; this panel is outside
    // them, so the press must not travel (same trap as the pills).
    event.stopPropagation();
    const action = button.dataset.filterAction;
    if (action === 'close') return toggleFilters(false);
    // Recently-added and Clear press the page's own chips, so the behaviour and
    // the mutual exclusions stay in one place.
    const selector = action === 'recent'
      ? '.tool-chip[data-action="recent"]'
      : '.tool-chip[data-action="clear"]';
    const chip = doc.querySelector(selector);
    if (chip) chip.click();
    syncFilterState();
  });
  // A change to either select re-filters through the page's own handler; this
  // only needs to catch up the pill's dot.
  filterPanel.addEventListener('change', () => syncFilterState());

  /** Runs a pill's action: a Sigma function, or the page's own button. */
  function runAction(item) {
    if (item.action === 'expand') return expand();
    if (item.action === 'home') return goHome();
    if (item.action === 'filters') return toggleFilters();
    if (!item.target) return;
    const target = doc.querySelector(item.target);
    if (target) target.click();
  }

  actionButtons.forEach((button, key) => {
    const item = STAGE_ACTIONS.find(entry => entry.key === key);
    if (!item) return;
    // Hover and keyboard focus reveal the explanation; a tap runs the action, so
    // touch users get the sentence from the pill they are already pressing --
    // pointerdown shows it, and it stays up briefly after the action fires.
    button.addEventListener('pointerenter', () => { if (!button.disabled) showTip(button); });
    button.addEventListener('pointerleave', hideTip);
    button.addEventListener('focus', () => showTip(button));
    button.addEventListener('blur', hideTip);
    button.addEventListener('click', event => {
      // stopPropagation is load-bearing. The page closes its popovers on any
      // click outside them; without this, the pill's own click carried on
      // bubbling to that handler and shut the panel in the same tick it opened,
      // so Add / Share / Feedback appeared to do nothing at all.
      event.stopPropagation();
      hideTip();
      runAction(item);
      // A tap on any action closes the menu it was opened from.
      toggleActionsMenu(false);
    });
  });

  // FIRST-GROUP ORDERING: hub member-group footer row. Hidden unless the
  // anchor has more than one hub group. The count text is the anchor's
  // full ordered neighbor list (not the capped window), so group 2 is
  // reachable, not implied complete.
  function updateHubGroupsRow() {
    const info = state.hubGroupInfo;
    if (!hubGroupsEl || !info || !info.groupCount || info.groupCount <= 1) {
      if (hubGroupsEl) hubGroupsEl.hidden = true;
      if (hubGroupsBtn) hubGroupsBtn.hidden = true;
      return;
    }
    const cap = info.cap || NEIGHBORHOOD_BUDGET.HUB_SATELLITE_CAP;
    const start = info.group * cap + 1;
    const end = Math.min(info.total, (info.group + 1) * cap);
    hubGroupsTextEl.textContent =
      `Members ${start}–${end} of ${info.total} for ${state.anchorId} — ` +
      `group ${info.group + 1} of ${info.groupCount}.`;
    hubGroupsBtn.textContent = hubGroupButtonLabel(info, NEIGHBORHOOD_BUDGET.HUB_SATELLITE_CAP);
    hubGroupsBtn.setAttribute('aria-label', info.group + 1 >= info.groupCount
      ? 'Back to first members'
      : 'Show next members');
    hubGroupsBtn.hidden = false;
    hubGroupsEl.hidden = false;
  }

  // One tap, same anchor, same hops: the next hub-group window replaces
  // this one in place. Wraps to group 1 after the last group. This is NOT
  // the disconnected-components "Show next group" jump above.
  function cycleHubGroup() {
    const info = state.hubGroupInfo;
    if (!info || !info.groupCount || info.groupCount <= 1) return;
    const next = (info.group + 1) % info.groupCount;
    if (state.governor) {
      void governorLoadView({
        anchorId: state.anchorId,
        hops: state.maxHops,
        maxNodes: state.maxNodes,
        hubGroup: next,
        animate: false,
      });
      return;
    }
    state.hubGroup = next;
    renderNeighborhood({ anchorId: state.anchorId, animate: false });
  }

  hubGroupsBtn.addEventListener('click', () => { cycleHubGroup(); });
  if (expandBtn) expandBtn.addEventListener('click', () => { expand(); });

  // -- mobile bottom nav (bottom-nav-mobile-v1) ---------------------------
  // DOM exists at every viewport; CSS shows it only at <=720px, so every
  // handler here is inert on desktop. The nav never owns state the graph
  // does not already have: degree segments fetch/render through the same
  // paths Expand uses (state.maxHops is written only by a landed view),
  // Wander/Sign in press the page's own controls, and Back is an anchor
  // stack fed by updateChrome.
  const mobileNavEl = stage.querySelector('.sigma-mobile-nav');
  const mobileCtxEl = stage.querySelector('.sigma-mobile-ctx');
  const mobileToastEl = stage.querySelector('.sigma-mobile-toast');
  const mobileDrawers = {
    search: stage.querySelector('#sigma-search-card'),
    games: stage.querySelector('#sigma-mobile-games'),
    more: stage.querySelector('#sigma-mobile-more'),
  };
  // graph-home-v1: the search form moves into the search card (handlers
  // ride along); the top keeps only the clean title.
  const searchSlot = stage.querySelector('.sigma-search-slot');
  const promptEl = stage.querySelector('.sigma-prompt');
  if (searchSlot && promptEl) searchSlot.appendChild(promptEl);
  let mobileAnchorHistory = [];
  let mobileLastAnchorId = null;
  let mobileSuppressHistory = false;
  let mobileToastTimer = null;
  let mobileWanderObserved = null;

  function mobileToast(message) {
    if (!mobileToastEl) return;
    mobileToastEl.textContent = message;
    mobileToastEl.hidden = false;
    if (mobileToastTimer) clearTimeout(mobileToastTimer);
    mobileToastTimer = setTimeout(() => { mobileToastEl.hidden = true; }, 3200);
  }

  function syncMobileWanderBadge() {
    const badge = stage.querySelector('.sigma-mobile-badge');
    if (!badge) return;
    const pill = doc.querySelector('#wander-pill');
    const count = pill ? pill.querySelector('.wander-pill-count') : null;
    const text = count ? count.textContent.trim() : '';
    badge.textContent = text;
    badge.hidden = !text || text === '0';
    // The trail count changes without a view change (travel appends to
    // it), so watch the pill's own count node once it exists.
    if (pill && mobileWanderObserved !== pill && typeof MutationObserver !== 'undefined') {
      mobileWanderObserved = pill;
      new MutationObserver(syncMobileWanderBadge)
        .observe(pill, { childList: true, characterData: true, subtree: true });
    }
  }

  function syncMobileSignIn() {
    const button = stage.querySelector('[data-mobile-more="account"]');
    if (!button) return;
    const headerUser = doc.querySelector('#header-user');
    const signedIn = Boolean(headerUser && !headerUser.hidden);
    const label = signedIn ? 'Account' : 'Sign in';
    if (button.dataset.label !== label) {
      button.dataset.label = label;
      button.textContent = label;
      button.setAttribute('aria-label', label);
    }
  }

  // Called from updateChrome on every view change: context pill text,
  // segment pressed state, Back availability, wander badge, and the
  // anchor-history push (previous anchor, once, when the anchor moves).
  function updateMobileNav() {
    if (!mobileNavEl || !state.view) return;
    if (mobileLastAnchorId && state.anchorId !== mobileLastAnchorId && !mobileSuppressHistory) {
      mobileAnchorHistory = pushAnchorHistory(
        mobileAnchorHistory, mobileLastAnchorId, state.anchorId);
    }
    mobileSuppressHistory = false;
    mobileLastAnchorId = state.anchorId;
    if (mobileCtxEl) {
      mobileCtxEl.innerHTML = `<b>${escapeHtml(state.anchorId || '')}</b> ` +
        `<span>&middot; ${state.maxHops}&deg; &middot; ${state.view.nodes.length} nodes</span>`;
      mobileCtxEl.setAttribute('aria-label',
        `Show the card for ${state.anchorId || 'this constellation'}`);
    }
    stage.querySelectorAll('.sigma-mobile-expand button').forEach(button => {
      const degree = Number(button.dataset.degree);
      // A view expanded past 4° (desktop Expand walks to 6) shows 4° as
      // the nearest segment rather than none.
      button.setAttribute('aria-pressed',
        String(degree === Math.min(state.maxHops, 4)));
    });
    const backButton = stage.querySelector('[data-mobile-act="back"]');
    if (backButton) {
      // Visual only, never aria-disabled/disabled: the button must stay
      // tappable so it can explain itself (stable-controls rule).
      backButton.classList.toggle('is-unavailable', mobileAnchorHistory.length === 0);
    }
    const countsLine = stage.querySelector('[data-search-counts]');
    if (countsLine) {
      const ctx = stage.querySelector('.sigma-context');
      countsLine.textContent = (ctx && ctx.textContent.trim())
        || `${state.view.nodes.length} nodes in this constellation`;
    }
    const blabbermouth = stage.querySelector('[data-mobile-more="blabbermouth"]');
    const stripLink = doc.querySelector('#opening-strip-link');
    if (blabbermouth && stripLink && stripLink.href) blabbermouth.href = stripLink.href;
    syncMobileWanderBadge();
    syncMobileSignIn();
  }

  function setMobileDegree(degree) {
    const { degree: deg, maxNodes } = mobileDegreeBudget(degree);
    if (!state.anchorId) return;
    // state.maxHops is the RENDERED degree (only a landed view writes
    // it), so "already there" and the island check below read the truth
    // even while another degree fetch is still in flight.
    if (deg === state.maxHops && state.maxNodes >= maxNodes) {
      mobileToast(`Already ${deg} degree${deg === 1 ? '' : 's'} out.`);
      return;
    }
    // A proven-whole view explains itself instead of fetching the same
    // constellation wider -- Expand's own popup, same as the footer word.
    if (deg > state.maxHops && currentExpandMessage) { toggleExpandNote(); return; }
    // Re-tapping the degree already in flight for this anchor: the fetch
    // is already heading there, so just get the card out of its way.
    if (state.governor && governorPendingDegree
        && governorPendingDegree.hops === deg
        && governorPendingDegree.anchorId === state.anchorId) {
      closeMobileDrawers();
      return;
    }
    // The segments live inside the search card, an opaque sheet over the
    // sky (94vw, up to 72dvh) that the camera fit does not reserve space
    // for -- a degree change used to land centred behind it and only
    // "render" when Aaron closed the card by hand (2026-12-26, SYL).
    // Like the Jump-to chips, a degree tap is a view change: collapse
    // the card first so the thinking stars, the arrival, and any retry
    // state all happen in the open. The pending segment stays marked if
    // the card is reopened mid-load; aria-pressed stays on the rendered
    // degree until the new view lands.
    closeMobileDrawers();
    if (input && doc.activeElement === input) input.blur();
    if (state.governor) {
      // No optimistic state.maxHops/maxNodes write (the SYL mismatch):
      // governorLoadView marks deg pending and setGovernorView writes
      // state from the landed payload; on timeout/failure the pill
      // never moved and the retry state shows in the open sky.
      void governorLoadView({
        anchorId: state.anchorId, hops: deg, maxNodes, animate: false,
      });
      return;
    }
    state.maxHops = deg;
    state.maxNodes = maxNodes;
    renderNeighborhood({ anchorId: state.anchorId, maxNodes, animate: false });
  }

  function mobileGoBack() {
    const target = mobileAnchorHistory[mobileAnchorHistory.length - 1];
    if (!target) {
      mobileToast('No previous constellation yet — tap a band or musician to travel, then Back retraces your steps.');
      return;
    }
    state.anchorSource = 'requested';
    if (state.governor) {
      const hops = governorHopsForAnchor(target, null);
      // Nothing is written before the view lands -- not maxHops/maxNodes
      // (pill truth), not hubGroup, not the history stack: a failed or
      // superseded Back leaves the rendered view and the stack exactly
      // as they were, so Back can simply be tapped again. The landing's
      // own history push (updateMobileNav) is undone by restoring the
      // snapshot minus the consumed target.
      const historyBefore = mobileAnchorHistory;
      void governorLoadView({
        anchorId: target, hops, maxNodes: NEIGHBORHOOD_BUDGET.MAX_NODES,
        hubGroup: 0, animate: true,
      }).then(moved => {
        if (moved && moved !== 'superseded') {
          mobileAnchorHistory = historyBefore.slice(0, -1);
          mobileSuppressHistory = false;
          stage.dispatchEvent(new CustomEvent('rbft:sigma-travel', {
            bubbles: true, detail: { anchorId: target },
          }));
          openAnchorCardIfBand(target);
        }
      });
      return;
    }
    mobileAnchorHistory = mobileAnchorHistory.slice(0, -1);
    mobileSuppressHistory = true;
    state.hubGroup = 0;
    state.maxHops = initialHopsForAnchor(target);
    const moved = renderNeighborhood({
      anchorId: target, maxNodes: NEIGHBORHOOD_BUDGET.MAX_NODES,
    });
    stage.dispatchEvent(new CustomEvent('rbft:sigma-travel', {
      bubbles: true, detail: { anchorId: target },
    }));
    if (moved !== false) openAnchorCardIfBand(target);
  }

  // Fade-edge scroll affordance (no scrollbar): class on while the sheet
  // has more below the cut; dropped at the bottom so it never lies.
  function syncDrawerScrollFade(drawer) {
    if (!drawer) return;
    const more = drawer.scrollHeight - drawer.scrollTop - drawer.clientHeight > 4;
    drawer.classList.toggle('sigma-can-scroll', more);
  }
  Object.values(mobileDrawers).forEach(drawer => {
    if (drawer) drawer.addEventListener('scroll', () => syncDrawerScrollFade(drawer), { passive: true });
  });
  function closeMobileDrawers() {
    Object.entries(mobileDrawers).forEach(([key, drawer]) => {
      if (drawer) drawer.hidden = true;
      const button = stage.querySelector(`[data-mobile-act="${key}"]`);
      if (button) button.setAttribute('aria-expanded', 'false');
    });
  }

  function toggleMobileDrawer(key) {
    const drawer = mobileDrawers[key];
    if (!drawer) return;
    const open = drawer.hidden;
    closeMobileDrawers();
    drawer.hidden = !open;
    if (open && typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => syncDrawerScrollFade(drawer));
    }
    const button = stage.querySelector(`[data-mobile-act="${key}"]`);
    if (button) button.setAttribute('aria-expanded', String(open));
  }

  // Sign in / Account press the page header's own control, whichever
  // state it is in, so auth has one implementation. If neither is up
  // yet (session still resolving), the button stays and says so.
  function mobileSignIn() {
    const signInBtn = doc.querySelector('#sign-in-btn');
    if (signInBtn && !signInBtn.hidden) { signInBtn.click(); return; }
    const headerUser = doc.querySelector('#header-user');
    const initials = doc.querySelector('#header-user-initials');
    if (headerUser && !headerUser.hidden && initials) { initials.click(); return; }
    mobileToast('Sign-in is still loading — give it a second and tap again.');
  }

  // Bio card hide/show (mockup v6): the card is a tool. A \u2304 in its
  // corner hides it for graph real estate; tapping the anchor name in
  // the context pill brings it back. A fresh selection or travel always
  // un-hides -- a new card must never arrive invisible.
  // Card hide/reopen changes the free sky: gently reframe into it
  // (existing 520ms landing animation, no jump).
  let graphPointerDown = false;
  canvasHost.addEventListener('pointerdown', () => { graphPointerDown = true; }, { passive: true });
  ['pointerup', 'pointercancel', 'pointerleave'].forEach(type =>
    canvasHost.addEventListener(type, () => { graphPointerDown = false; }, { passive: true }));
  function reframeForCardChange() {
    if (!state.isNarrowViewport) return;
    // Never fight a pan in progress: if a finger is down, the visitor
    // owns the camera (Aaron, 2026-12-21 -- panning up above the card
    // snapped back behind it).
    if (graphPointerDown) return;
    const fit = landingFitState();
    if (!fit) return;
    // Centre in the free sky above the card, not mid-screen: landingFit
    // centres the bbox on the camera, so the chrome offset every other
    // fit path applies must be added here too. Without it the
    // constellation framed partly behind the open card.
    const framed = { x: fit.x, y: fit.y + cameraOffsetY(fit.ratio), ratio: fit.ratio, angle: 0 };
    const camera = renderer.getCamera();
    if (typeof camera.animate === 'function') camera.animate(framed, { duration: 520 }, positionOverlays);
    else camera.setState(framed);
  }
  function setMobileCardHidden(hidden) {
    const was = nodeCardEl && nodeCardEl.classList.contains('node-card--nav-hidden');
    if (nodeCardEl) nodeCardEl.classList.toggle('node-card--nav-hidden', Boolean(hidden));
    doc.body.classList.toggle('node-card-nav-hidden', Boolean(hidden));
    if (Boolean(was) !== Boolean(hidden)) {
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(reframeForCardChange);
      else reframeForCardChange();
    }
  }
  if (nodeCardEl && !nodeCardEl.querySelector('.node-card__nav-hide')) {
    const hideButton = doc.createElement('button');
    hideButton.type = 'button';
    hideButton.className = 'node-card__nav-hide';
    hideButton.textContent = '\u2304';
    hideButton.setAttribute('aria-label', 'Hide card');
    hideButton.addEventListener('click', event => {
      event.stopPropagation();
      setMobileCardHidden(true);
      mobileToast('Card hidden — tap the name in the pill to bring it back.');
    });
    nodeCardEl.appendChild(hideButton);
  }
  stage.addEventListener('rbft:sigma-select', () => setMobileCardHidden(false));
  stage.addEventListener('rbft:sigma-travel', () => setMobileCardHidden(false));

  if (mobileCtxEl) {
    mobileCtxEl.addEventListener('click', event => {
      event.stopPropagation();
      closeMobileDrawers();
      if (nodeCardEl && nodeCardEl.classList.contains('node-card--nav-hidden')) {
        setMobileCardHidden(false);
        return;
      }
      if (nodeCardEl && nodeCardEl.classList.contains('is-open')) {
        setMobileCardHidden(true);
        return;
      }
      if (!openAnchorCardIfBand(state.anchorId)) {
        mobileToast('No card for this constellation yet.');
      }
    });
  }
  stage.querySelectorAll('.sigma-mobile-expand button').forEach(button => {
    button.addEventListener('click', event => {
      event.stopPropagation();
      setMobileDegree(Number(button.dataset.degree));
    });
  });
  stage.querySelectorAll('[data-mobile-act]').forEach(button => {
    button.addEventListener('click', event => {
      event.stopPropagation();
      const act = button.dataset.mobileAct;
      if (act === 'games' || act === 'more' || act === 'search') {
        toggleMobileDrawer(act);
        if (act === 'search' && mobileDrawers.search && !mobileDrawers.search.hidden) {
          renderJumpChips();
          if (input) input.focus();
        }
        if (act === 'games') loadDailyPair();
        return;
      }
      closeMobileDrawers();
      if (act === 'home') goHome();
      else if (act === 'wander') {
        const pill = doc.querySelector('#wander-pill');
        if (pill) pill.click();
        else mobileToast('Wander wakes up once you start travelling the graph.');
      }
    });
  });
  // Games floater jump-back (Aaron, 2026-12-22): /?panel=search|saucer|
  // games|profile lands on the graph with that card open; panel=howto
  // (games Profile parity) opens How to explore directly.
  try {
    const panel = new URLSearchParams(win.location.search).get('panel');
    const actFor = { search: 'search', saucer: 'wander', games: 'games', profile: 'more' }[panel];
    if (actFor) {
      const btn = stage.querySelector(`[data-mobile-act="${actFor}"]`);
      if (btn) setTimeout(() => btn.click(), 350);
    } else if (panel === 'howto') {
      const link = stage.querySelector('#sigma-mobile-more .sigma-howto-link');
      if (link) setTimeout(() => link.click(), 350);
    }
  } catch { /* panel param is best-effort */ }
  stage.querySelectorAll('[data-mobile-more]').forEach(item => {
    item.addEventListener('click', event => {
      const key = item.dataset.mobileMore;
      closeMobileDrawers();
      if (key === 'counts') {
        event.stopPropagation();
        if (countsEl && countsEl.hidden) setCountsOpen(true);
        else closeCountsPanel();
      } else if (key === 'account') {
        event.stopPropagation();
        mobileSignIn();
      }
    });
  });

  // graph-home-v1 profile/search card wiring: proxy existing controls.
  stage.querySelectorAll('[data-drawer-close]').forEach(btn =>
    btn.addEventListener('click', () => closeMobileDrawers()));
  const claimBtn = stage.querySelector('[data-profile-claim]');
  if (claimBtn) claimBtn.addEventListener('click', event => {
    // stopPropagation is load-bearing (same trap as the action pills):
    // the page closes popovers on outside click, so a bubbling profile
    // click shut Share/Feedback/Add in the tick it opened -- silent fail.
    event.stopPropagation();
    closeMobileDrawers();
    const add = doc.querySelector('#add-band-btn');
    if (add) add.click(); else mobileSignIn();
    setTimeout(() => {
      const pop = doc.querySelector('#add-band-popover');
      const auth = doc.querySelector('#auth-popover, .auth-popover');
      if ((!pop || pop.hidden) && (!auth || auth.hidden)) {
        mobileToast('Sign in first, then claim your node from Profile.');
      }
    }, 80);
  });
  // Share/Feedback: never silent. Open the page popover; verify it
  // actually showed; fall back to native share / clipboard with a toast.
  async function shareGraphFallback() {
    const url = win && win.location ? win.location.href : 'https://sixdegreesofrock.com/';
    try {
      if (win && win.navigator && win.navigator.share) {
        await win.navigator.share({ title: 'Six Degrees of Rock', url });
        mobileToast('Shared — thank you, R A W K');
        return;
      }
      throw new Error('no native share');
    } catch (err) {
      if (err && err.name === 'AbortError') return; // user cancelled: not a failure
      try {
        await win.navigator.clipboard.writeText(url);
        mobileToast('Link copied — paste it anywhere.');
      } catch (_) {
        mobileToast(`Copy this link: ${url}`);
      }
    }
  }
  stage.querySelectorAll('[data-profile-action]').forEach(btn =>
    btn.addEventListener('click', event => {
      event.stopPropagation();
      closeMobileDrawers();
      const key = btn.dataset.profileAction;
      const target = stage.querySelector(`.sigma-action[data-key="${key}"]`);
      if (target) target.click();
      setTimeout(() => {
        const pop = doc.querySelector(key === 'share' ? '#share-popover' : '#feedback-popover');
        if (pop && !pop.hidden) return; // popover is the feedback
        if (key === 'share') shareGraphFallback();
        else mobileToast('Feedback form did not open — tap Send feedback again, or message @sixdegreesofrock.');
      }, 80);
    }));
  // Sound (Aaron, 2026-12-22): loads OFF by default, user turns it on.
  // Seamless ambient pad from sdr-sound.mjs (continuous oscillators, no
  // loop seam). No toast popup — On goes gold, Off stays plain.
  const uiTick = () => { if (soundOn()) sdrTone(660, 0, 0.07, 0.015); };
  stage.querySelectorAll('.sigma-mobile-nav button').forEach(btn =>
    btn.addEventListener('click', uiTick));
  const soundBtn = stage.querySelector('[data-profile-sound]');
  if (soundBtn) {
    const applySound = () => {
      const on = soundOn();
      soundBtn.setAttribute('aria-pressed', String(on));
      const st = soundBtn.querySelector('[data-sound-state]');
      if (st) { st.textContent = on ? 'On' : 'Off'; st.classList.toggle('is-on', on); }
      stage.dispatchEvent(new CustomEvent('rbft:sound', { bubbles: true, detail: { on } }));
    };
    soundBtn.addEventListener('click', event => {
      event.stopPropagation();
      const turningOn = !soundOn();
      setSound(turningOn);
      applySound();
      if (turningOn) { sdrTone(523.25, 0, 0.12, 0.03); sdrTone(783.99, 0.09, 0.16, 0.03); }
    });
    applySound();
    armSavedSound();
  }
  // Loudwire Jump-to: well-known bands in one peek-scroll row (Aaron,
  // 2027-01-01: no Shuffle -- mobile swipes the peeking pill, desktop
  // gets arrows when the row overflows). Tap jumps the graph.
  const JUMP_POOL = ['Metallica','Pearl Jam','Alice in Chains','Black Sabbath','Led Zeppelin','Foo Fighters','Soundgarden','Pantera','Tool','Deftones','Queens of the Stone Age','Mastodon','Gojira','Ghost','Slipknot','Iron Maiden','Judas Priest','Motorhead','Rush','The Cure','Nirvana','Smashing Pumpkins','Nine Inch Nails','Faith No More'];
  function renderJumpChips() {
    const wrap = stage.querySelector('[data-jump-chips]');
    if (!wrap) return;
    const picks = [...JUMP_POOL].sort(() => Math.random() - 0.5);
    wrap.innerHTML = '';
    picks.forEach(name => {
      const chip = doc.createElement('button');
      chip.type = 'button'; chip.textContent = name;
      chip.addEventListener('click', () => {
        closeMobileDrawers();
        if (input) { input.value = name; }
        const form = stage.querySelector('.sigma-prompt form');
        if (form) form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      });
      wrap.appendChild(chip);
    });
    wrap.scrollLeft = 0;
    syncJumpArrows();
  }
  const jumpRow = stage.querySelector('[data-jump-row]');
  const jumpPrev = stage.querySelector('[data-jump-prev]');
  const jumpNext = stage.querySelector('[data-jump-next]');
  function syncJumpArrows() {
    const wrap = stage.querySelector('[data-jump-chips]');
    if (!wrap || !jumpRow) return;
    const overflow = wrap.scrollWidth > wrap.clientWidth + 4;
    jumpRow.classList.toggle('has-overflow', overflow);
    if (jumpPrev) jumpPrev.disabled = wrap.scrollLeft <= 4;
    if (jumpNext) jumpNext.disabled =
      wrap.scrollLeft + wrap.clientWidth >= wrap.scrollWidth - 4;
  }
  const jumpWrap = stage.querySelector('[data-jump-chips]');
  if (jumpWrap) jumpWrap.addEventListener('scroll', syncJumpArrows, { passive: true });
  if (jumpPrev) jumpPrev.addEventListener('click', () => {
    if (jumpWrap) jumpWrap.scrollBy({ left: -240, behavior: 'smooth' });
  });
  if (jumpNext) jumpNext.addEventListener('click', () => {
    if (jumpWrap) jumpWrap.scrollBy({ left: 240, behavior: 'smooth' });
  });
  if (win) win.addEventListener('resize', syncJumpArrows);
  let dailyPairLoaded = false;
  function loadDailyPair() {
    if (dailyPairLoaded || !win || !win.fetch) return;
    dailyPairLoaded = true;
    win.fetch('/api/game-daily').then(r => r.ok ? r.json() : null).then(data => {
      const el = stage.querySelector('[data-daily-pair]');
      if (el && data && data.band_a && data.band_b) {
        el.textContent = `Connect ${data.band_a.name} to ${data.band_b.name}`;
      }
    }).catch(() => {});
  }

  // Keyboard (mockup v4/v5): search is pinned at the top and never
  // moves; the keyboard covers the bottom nav and bio instead of
  // bumping either up over the graph. Tapping the constellation
  // dismisses it (blur), so tap-through travel keeps working.
  // kb-open means a REAL keyboard (visualViewport inset), never mere
  // focus: on desktop, focusing the input used to add the class with a
  // 0px inset, dropping the search card on top of the floater and sliding
  // the floater away -- anchoring depended on where you clicked
  // (Aaron, 2026-12-21). The card now anchors above the floater always.
  let syncKeyboardInset = null;
  if (input) {
    input.addEventListener('focus', () => { if (syncKeyboardInset) syncKeyboardInset(); });
    input.addEventListener('blur', () => { if (syncKeyboardInset) syncKeyboardInset(); });
  }
  canvasHost.addEventListener('pointerdown', () => {
    if (input && doc.activeElement === input) input.blur();
  });
  if (win && win.visualViewport) {
    // Anchor open cards above the keyboard (Aaron, 2026-12-21): the
    // drawer is bottom-anchored to the layout viewport, so without this
    // the keyboard covers Jump-to/Expand. Publish the keyboard inset
    // as a CSS var; the kb-open drawer rule lifts + shrinks the card
    // into the visible strip and it scrolls internally.
    syncKeyboardInset = () => {
      const vv = win.visualViewport;
      const inset = Math.max(0, win.innerHeight - vv.height - vv.offsetTop);
      stage.style.setProperty('--sigma-kb-inset', `${Math.round(inset)}px`);
      stage.classList.toggle('sigma-kb-open', inset > 120);
    };
    win.visualViewport.addEventListener('resize', syncKeyboardInset);
    win.visualViewport.addEventListener('scroll', syncKeyboardInset);
    syncKeyboardInset();
  }

  // The island row's "Know a connection? Add it": the edit flow lives in
  // the page (the same popover the band card's pencil opens), so the stage
  // announces the intent and lets the page answer it.
  if (islandBtn) {
    islandBtn.addEventListener('click', () => {
      stage.dispatchEvent(new CustomEvent('rbft:sigma-island-add', {
        bubbles: true,
        detail: { anchorId: state.anchorId },
      }));
    });
  }

  // Jumps to the busiest node of another disconnected group in this filter.
  // Reuses the exact same anchor-and-BFS render path a node click uses --
  // rendering every group at once is the bigger change this defers.
  otherGroupsBtn.addEventListener('click', () => {
    // GOVERNOR: the next group comes from the cached groups list and its
    // view from /api/graph-view — same button, same tour semantics.
    if (state.governor) { void showNextGovernorGroup(); return; }
    if (!state.nextGroupAnchor) return;
    state.hubGroup = 0;
    const target = state.nextGroupAnchor;
    renderNeighborhood({
      anchorId: target,
      maxNodes: NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES,
      animate: true,
    });
    stage.dispatchEvent(
      new CustomEvent('rbft:sigma-travel', { bubbles: true, detail: { anchorId: target } })
    );
    openAnchorCardIfBand(target);
  });

  // GOVERNOR retry: while a view fetch has failed, tapping the (empty)
  // constellation retries the pending fetch. Gated on governorFailed, so
  // this listener is inert in the local path.
  canvasHost.addEventListener('click', () => {
    if (state.governor && state.governorFailed) void governorRetry();
  });

  // Escape closes the popover, and so does a press anywhere else -- without
  // this, a tap-opened popover on a phone has no way out.
  doc.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    hideTip();
    toggleFilters(false);
    toggleActionsMenu(false);
    // Escape also puts the footer panels away (2026-12-12): Counts through
    // the same remembered close as its x, and Expand's island /
    // whole-region popup. They are exclusive, so at most one is up.
    closeCountsPanel();
    closeExpandNote();
    closeMobileDrawers();
  });
  doc.addEventListener('pointerdown', event => {
    // Outside tap puts a footer panel away (2026-12-12) -- and ONLY that:
    // no preventDefault, no stopPropagation, so the same tap still travels
    // a node, retries a failed constellation, focuses search, opens the
    // burger or filters, or works the card exactly as it did before. The
    // panel and its own word are excluded; the word's click is the toggle.
    if (countsEl && !countsEl.hidden
        && !countsEl.contains(event.target)
        && !(countsToggle && countsToggle.contains(event.target))) {
      closeCountsPanel();
    }
    if (expandNoteEl && !expandNoteEl.hidden
        && !expandNoteEl.contains(event.target)
        && !(expandBtn && expandBtn.contains(event.target))) {
      closeExpandNote();
    }
    if (mobileNavEl && !mobileNavEl.contains(event.target)
        && !Object.values(mobileDrawers).some(drawer => drawer && drawer.contains(event.target))) {
      closeMobileDrawers();
    }
    if (!actionRow.contains(event.target)) hideTip();
    if (!actionRow.contains(event.target) && !filterPanel.contains(event.target)) {
      toggleFilters(false);
    }
    // The toggle button itself is excluded so its own click (handled above,
    // which runs first and already flipped the state) is not immediately
    // undone by this same pointerdown bubbling up.
    if (
      !actionRow.contains(event.target) &&
      !(menuToggle && menuToggle.contains(event.target))
    ) {
      toggleActionsMenu(false);
    }
  });

  /**
   * Hides pills whose page-side control is not available -- Sign in, once the
   * visitor is signed in. Watched rather than read once, because signing in
   * happens without a reload.
   */
  function syncActionAvailability() {
    STAGE_ACTIONS.filter(item => item.hideWhenSignedIn).forEach(item => {
      const button = actionButtons.get(item.key);
      const target = item.target ? doc.querySelector(item.target) : null;
      // offsetParent is null for a control the page has hidden.
      const available = !!target && (!!target.offsetParent || target.getClientRects().length > 0);
      if (button) button.hidden = !available;
    });
  }

  syncActionAvailability();
  // First paint: the 'resize' listener above keeps this correct afterwards,
  // but nothing has fired it yet on initial load.
  positionActionsRow();
  const authObserver = typeof MutationObserver === 'function'
    ? new MutationObserver(syncActionAvailability)
    : null;
  if (authObserver) {
    const header = doc.querySelector('.site-header');
    if (header) authObserver.observe(header, { attributes: true, subtree: true, childList: true });
  }

  /**
   * Replaces the graph being explored -- the page calls this every time a filter
   * changes, with the same filtered {nodes, links} the SVG renderer draws.
   *
   * The anchor is preserved when it survives the filter, because a filter should
   * narrow what you are looking at rather than move you somewhere else. When it
   * does not survive, the default anchor is tried, then the most connected node
   * left, so a filtered view still opens somewhere meaningful instead of nowhere.
   */
  function setGraph(next) {
    // GOVERNOR backstop: the page hands filtered graphs here on every
    // filter change, but governor mode holds one server view, not a corpus
    // to filter. Re-rendering locally would discard the server positions;
    // narrowing the view's nodes would silently show wrong filtered results.
    // With no filter active the current view already stands, so this is a
    // no-op success; with a filter active the visitor gets the reason, not
    // a narrowed constellation that pretends to be filtered. (The filter
    // controls themselves are also disabled by setGovernorView.)
    if (state.governor) {
      const sceneEl = doc.querySelector('#scene-filter');
      const genreEl = doc.querySelector('#genre-filter');
      const recentChip = doc.querySelector('.tool-chip[data-action="recent"]');
      const recentOn = recentChip ? recentChip.getAttribute('aria-pressed') === 'true' : false;
      const filtersActive = recentOn ||
        (sceneEl && sceneEl.value && sceneEl.value !== 'all') ||
        (genreEl && genreEl.value && genreEl.value !== 'all');
      if (filtersActive) {
        contextEl.textContent = 'Scene, genre and Recently-added need the full graph, ' +
          'which governor mode does not download. Clear the filters to keep exploring this constellation.';
        setCountsOpen(true, false);
      }
      return true;
    }
    if (!next || !Array.isArray(next.nodes)) return false;
    if (!next.nodes.length) {
      // An empty result is a real outcome of a narrow filter, not a failure.
      contextEl.textContent = 'No bands match these filters.';
      frontierEl.textContent = '';
      otherGroupsEl.hidden = true;
      otherGroupsBtn.hidden = true;
      setCountsOpen(true, false);
      viewGraph.clear();
      renderer.refresh();
      state.view = { nodes: [], links: [], frontier: [], depths: new Map() };
      return true;
    }

    master = next;
    adjacency = buildAdjacency(master.nodes, master.links);
    masterById = new Map(master.nodes.map(node => [node.id, node]));
    bandNames = master.nodes.filter(node => node.type === 'band').map(node => node.id);
    components = getConnectedComponents(master.nodes, master.links, adjacency);
    // A new filter is a new graph -- which groups have already been shown by
    // "Show next group" resets with it.
    state.visitedComponentKeys = new Set();

    let anchorId = masterById.has(state.anchorId) ? state.anchorId : null;

    // A filter that excludes where you were standing moves you somewhere else,
    // which is unavoidable -- but clearing it should put you back rather than
    // leaving you on a node you never chose. The displaced anchor is remembered
    // for exactly that.
    if (!anchorId && !state.displacedAnchorId) state.displacedAnchorId = state.anchorId;
    if (anchorId && state.displacedAnchorId && masterById.has(state.displacedAnchorId)) {
      anchorId = state.displacedAnchorId;
      state.displacedAnchorId = null;
    }

    if (!anchorId && masterById.has(NEIGHBORHOOD_BUDGET.DEFAULT_ANCHOR)) {
      anchorId = NEIGHBORHOOD_BUDGET.DEFAULT_ANCHOR;
    }
    // Most connected survivor: the busiest node is the most useful place to
    // land in a narrowed graph.
    if (!anchorId) anchorId = highestDegreeNode(master.nodes.map(node => node.id));
    if (!anchorId) return false;

    state.maxHops = initialHopsForAnchor(anchorId);
    clearHighlight();
    return renderNeighborhood({
      anchorId,
      maxNodes: NEIGHBORHOOD_BUDGET.OPENING_MAX_NODES,
      animate: false,
    });
  }

  // -- first paint ----------------------------------------------------------

  // Rotating opening constellation (news-cycle v1): the boot path resolves
  // today's pick (highlight cycle > daily band_a) and hands it in as
  // openingAnchor; it sits between a runtime request and the Aaron
  // fallback in resolveAnchor. Local boot without a pick passes null and
  // the fallback is unchanged.
  const resolved = resolveAnchor({ search, nodes: master.nodes, links: master.links, adjacency, openingAnchor });
  state.anchorSource = resolved.source;
  if (!resolved.anchorId) return null;
  state.openingAnchorId = resolved.anchorId;
  // Open at the depth this anchor gets everywhere else (a band: 1 hop). The
  // page's filter setup calls setGraph right after, which uses
  // initialHopsForAnchor; starting at the default 2 hops made /?anchor=<band>
  // draw a big view and then snap to the small one (Cole, 2026-10-11).
  state.maxHops = initialHopsForAnchor(resolved.anchorId);
  state.openingCardPending = true; // landing: opening band card auto-opens with the constellation (Aaron, 2026-12-26; reverses 2026-12-21 suppression)
  if (skipFirstPaint) {
    // Governor boot: do NOT paint a local view. The caller (bootFromPage)
    // applies the server view via setGovernorView immediately after init,
    // and that call is the only footer writer on boot. Painting locally
    // first would put a wrong "19 of 19" footer on screen that can stick
    // if the server-view application is skipped or fails silently.
    state.anchorId = resolved.anchorId;
  } else {
    renderNeighborhood({
      anchorId: resolved.anchorId,
      maxNodes: NEIGHBORHOOD_BUDGET.LANDING_MAX_NODES,
      animate: false,
    });
    // renderNeighborhood consumes openingCardPending and opens the card.
  }
  // The one and only write: canonicalise the link this visit arrived on. From
  // here the address bar stays put, so a refresh returns to this view.
  syncAddressBar();

  // A link asked for a band we do not have. Say so, rather than opening on the
  // fallback as though nothing was requested -- the recipient of a stale shared
  // link would otherwise land on a stranger's node with no way to tell they had
  // been sent somewhere specific. Reuses the same prompt a failed search raises,
  // which already offers to add the missing band.
  if (resolved.requestedByLink) {
    stage.dispatchEvent(
      new CustomEvent('rbft:sigma-search-miss', {
        bubbles: true,
        detail: { query: resolved.requestedByLink, fromLink: true },
      })
    );
  }

  return {
    stage,
    renderer,
    canonical,
    state,
    exploreFor,
    travelTo,
    setGraph,
    // GOVERNOR entry point (see the task contract): renders a server view
    // with the local post-passes, and the retry for a failed view fetch.
    setGovernorView,
    governorRetry,
    expand,
    // NOTE (governor-boot-blank-fix-v1): a bare `flyTo,` shorthand used to
    // sit here, but no flyTo function exists in this file — it was deleted
    // in the 2026-10-24 upload (a320068 -> 022a3d4) while its uses were
    // removed, and the return line was left behind. Evaluating this object
    // therefore threw ReferenceError: flyTo is not defined on EVERY init,
    // so bootFromPage never received a controller and never called
    // setGovernorView. Plain mode and pre-#495 governor mode only looked
    // fine because the local first paint ran BEFORE this return and left a
    // constellation on screen; #495's skipFirstPaint removed that paint,
    // turning the latent throw into a blank stage with a generic footer
    // and no retry. No caller uses controller.flyTo anywhere in the repo,
    // so removing the dead shorthand (not restoring a dead function) is
    // the fix; it changes no rendering path.
    highlightFrom,
    clearHighlight,
    destroy() {
      thinking.dispose();
      twinkleStars.stop();
      doc.body.classList.remove('rbft-thinking', 'rbft-thinking-arrival', 'rbft-thinking-snap');
      renderer.kill();
      if (authObserver) authObserver.disconnect();
      if (chromeObserver) chromeObserver.disconnect();
      if (cardStateObserver) cardStateObserver.disconnect();
      // Panels go home before the stage is dropped, or they would be removed
      // with it and the SVG renderer would come back without them.
      relocated.forEach(({ panel, parent, next }) => {
        panel.hidden = true;
        parent.insertBefore(panel, next);
      });
      stage.remove();
      // Hand the page's own toolbar, hero and badge back, so switching the flag
      // off at runtime leaves a working SVG renderer rather than a bare page.
      doc.body.classList.remove(BODY_ACTIVE_CLASS);
      if (svg) svg.style.display = svgDisplayBefore || '';
    },
  };
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// Auto-boot behind the feature flag
// ---------------------------------------------------------------------------

// index.html publishes its master graph on window and fires
// 'rbft:graph-ready' once /api/bands (or the CSV fallback) has been adapted by
// buildMasterGraph(). We wait for that instead of re-fetching, so both
// renderers always show the same data.
export function bootFromPage(win = typeof window !== 'undefined' ? window : null) {
  if (!win || rendererFromSearch(win.location.search) !== 'sigma') return;
  const start = () => {
    const master = win.RBFT_MASTER_GRAPH;
    if (!master) return false;
    win.RBFT_SIGMA = initSigmaExplorer({ master, search: win.location.search, win, openingAnchor: win.RBFT_OPENING_ANCHOR || null });
    return Boolean(win.RBFT_SIGMA);
  };
  // GOVERNOR boot: the page never publishes a full master graph, so the
  // normal graph-ready path must not run. Instead the page stores the
  // landing view on win.RBFT_GOVERNOR_VIEW (+ groups) and fires
  // 'rbft:governor-view-ready' once fetched. The stored-view check first
  // covers the race where the fetch already resolved before this module
  // executed (the classic page script runs before deferred modules).
  // GOVERNOR LANDING BOOT (governor-landing-footer-v1): init must NOT
  // paint a local view first. The old sequence painted the view-only
  // master locally (footer "19 of 19", empty frontier) and then relied on
  // setGovernorView to correct it; on the live 2026-11-02 landing that
  // correction never stuck, so the wrong footer persisted for minutes
  // across refreshes while travel views (which never paint locally)
  // showed the correct footer. With skipFirstPaint, the boot footer can
  // only come from setGovernorView's server view.
  if (governorFromSearch(win.location.search)) {
    const startGovernor = () => {
      const view = win.RBFT_GOVERNOR_VIEW;
      if (!view || !Array.isArray(view.nodes) || !view.nodes.length) return false;
      const groups = Array.isArray(win.RBFT_GOVERNOR_GROUPS) ? win.RBFT_GOVERNOR_GROUPS : [];
      const controller = initSigmaExplorer({
        master: { nodes: view.nodes, links: view.links || [] },
        search: win.location.search,
        win,
        skipFirstPaint: true,
        // Rotating opening constellation (news-cycle v1): the boot path set
        // win.RBFT_OPENING_ANCHOR when today's pick resolved.
        openingAnchor: win.RBFT_OPENING_ANCHOR || null,
      });
      if (!controller) return false;
      win.RBFT_SIGMA = controller;
      controller.setGovernorView(view, { groups, animate: false });
      return true;
    };
    if (!startGovernor()) win.addEventListener('rbft:governor-view-ready', startGovernor, { once: true });
    return;
  }
  if (!start()) win.addEventListener('rbft:graph-ready', start, { once: true });
}

bootFromPage();
