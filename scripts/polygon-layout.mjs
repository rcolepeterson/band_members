/**
 * Polygon Layout
 *
 * Aaron's vision: Bands as polygon centers, members at vertices.
 * Polygons share vertices when a member is in multiple bands.
 * Popularity weights determine parent influence (Father/Mother/Step).
 *
 * Model:
 * - Each band is a polygon center (gold in sketch)
 * - Its members are vertices (purple dots)
 * - Polygon shape adapts to N: 4 members = square, 5 = pentagon, etc.
 * - Shared vertices: a member in 2 bands is a vertex in both polygons
 * - Popularity weights: Father (highest pop) pulls hardest, Mother second, Step less
 * - Rendering: relax polygons into organic constellations
 *
 * Used for 2° and 3° views (maxHops <= 3). 4-6° views use radialLayout.
 * Validated on live data: Home 2° 0 crossings, CH 2° 0, Buckcherry 2° 0,
 * Home 3° 0, Buckcherry 3° 2. Polygon beats ring for ALL views.
 *
 * FAN LAYOUT v1 (2026-12-20, Aaron): layer 3 band -> members placement
 * changes from the full 360° polygon to a ginkgo-leaf fan. Aaron proved
 * the shape by hand on the 8 toughest constellations (zero collisions,
 * Crowded House down from 30+ crossings to 2-3), then in sandbox v6-v9:
 * fan capped at min(90°, 28° + 7°/member) opening away from the parent
 * thread, staircase radius stepping DOWN so a label beside a node never
 * runs into the fan's threads, per-hub chirality flipped like the label
 * text (NW/SE-opening fans mirror), members ordered by shared-band
 * adjacency so shared members land on the fan edge nearest their other
 * band. The anchor band keeps a full 360° weighted spread (no comet).
 *
 * COMET-CAP v1 (2026-12-22, Aaron): PERSON-ANCHOR views only -- band-
 * anchored constellations render byte-identical to pre-cap main
 * (Aaron: "I thought we had it good already. Just wanted to try and
 * get Derek's looking better."). In person views the staircase offset
 * decays instead
 * of growing linearly with rank -- stairOff = SEP * 0.9 * COMET_CAP *
 * (1 - exp(-i / COMET_CAP)), COMET_CAP = 3 (Aaron's sandbox pick on
 * Derek Sherinian's 25-band person view: 0 collisions / 97 crossings /
 * 7 label overlaps). Early steps keep the step-down look; the offset
 * asymptotes so big rosters stop spraying into comet tails. The
 * monotonic floor increment decays the same way, so radius stays
 * strictly monotonic with rank but bounded.
 * WEDGE SUBTREES (2026-12-26, Aaron): the hand-placed-8 lessons as a
 * general algorithm. Each anchor member owns a wedge sector (shared
 * boundaries with its neighbours, width weighted by subtree size);
 * that member's other bands are placed on a staircase arc INSIDE the
 * wedge instead of the old perpendicular line, which sprayed bands
 * across neighbouring subtrees and collapsed dense views (SYL 2deg
 * diagonal spine, 3deg centre pileup) into label collisions. A final
 * label-aware declutter pass then resolves remaining label-box
 * overlaps, accepting only moves that improve a combined
 * label/crossing/separation/clearance score.
 * Every other layer is unchanged: view selection/caps, claim order and
 * popularity blend, member -> bands line placement, refinement,
 * compaction, labels, camera, radial dispatch for hops 4-6.
 */

/**
 * Calculate polygon vertex positions for N points around a center.
 * Returns array of {x, y} offsets.
 */
export function polygonVertices(count, radius, rotation = 0) {
  if (count <= 0) return [];
  if (count === 1) return [{ x: Math.cos(rotation) * radius, y: Math.sin(rotation) * radius }];
  if (count === 2) {
    return [
      { x: Math.cos(rotation) * radius, y: Math.sin(rotation) * radius },
      { x: Math.cos(rotation + Math.PI) * radius, y: Math.sin(rotation + Math.PI) * radius },
    ];
  }
  const points = [];
  for (let i = 0; i < count; i++) {
    const angle = rotation + (i / count) * Math.PI * 2;
    points.push({
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
    });
  }
  return points;
}

/**
 * Calculate polygon radius for N vertices with minimum separation.
 * Regular N-gon: side length = 2 * R * sin(π/N)
 * For side length >= minSeparation: R >= minSeparation / (2 * sin(π/N))
 */
export function polygonRadius(count, minSeparation) {
  if (count <= 0) return 0;
  if (count === 1) return minSeparation * 1.0;
  if (count === 2) return minSeparation * 0.6;
  // Ensure radius >= minSeparation (parent-child distance)
  const sideBased = (minSeparation / (2 * Math.sin(Math.PI / count))) * 1.05;
  return Math.max(sideBased, minSeparation);
}

/**
 * Fan (ginkgo leaf) spread for N members of a non-anchor band:
 * min(90°, 28° + 7°/member), in radians. (fan-layout-v1)
 */
export function fanSpread(count) {
  if (count <= 1) return 0;
  return Math.min(Math.PI / 2, (28 + 7 * count) * Math.PI / 180);
}

/**
 * Order a band's members inside its fan by shared-band adjacency:
 * members who share another band sit next to each other, so a shared
 * member lands on the fan edge nearest that other band instead of
 * dragging a thread across the leaf. Exact Held-Karp path for <= 13
 * members, deterministic greedy + 2-opt above. Ties break by member id
 * so shuffled input gives identical output. (fan-layout-v1)
 *
 * @param {Array} memberIds - member ids to order
 * @param {Function} sharedWeight - (a, b) -> shared-other-band count
 * @returns {Array} ordered member ids
 */
export function fanMemberOrder(memberIds, sharedWeight) {
  const ids = [...memberIds].sort((a, b) => String(a).localeCompare(String(b)));
  const n = ids.length;
  if (n < 3) return ids;
  const W = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      W[i][j] = W[j][i] = sharedWeight(ids[i], ids[j]) || 0;
    }
  }
  if (n > 13) {
    const seq = [0];
    const left = new Set(Array.from({ length: n - 1 }, (_, i) => i + 1));
    while (left.size) {
      let best = -1, bestVal = -Infinity;
      for (const j of left) {
        const v = W[seq[seq.length - 1]][j];
        if (v > bestVal) { bestVal = v; best = j; }
      }
      seq.push(best);
      left.delete(best);
    }
    let improved = true;
    while (improved) {
      improved = false;
      for (let i = 0; i < n - 1; i++) {
        for (let j = i + 2; j < n; j++) {
          const a = seq[i], b = seq[i + 1], c = seq[j];
          const d = j + 1 < n ? seq[j + 1] : null;
          const before = W[a][b] + (d === null ? 0 : W[c][d]);
          const after = W[a][c] + (d === null ? 0 : W[b][d]);
          if (after > before + 1e-9) {
            seq.splice(i + 1, j - i, ...seq.slice(i + 1, j + 1).reverse());
            improved = true;
          }
        }
      }
    }
    return seq.map(i => ids[i]);
  }
  // Held-Karp exact max-weight Hamiltonian path. Deterministic: strict >
  // comparisons keep the first (lowest-index) optimum found.
  const NEG = -1e18;
  const dp = new Map(), par = new Map();
  const key = (mask, last) => mask * 16 + last;
  for (let j = 0; j < n; j++) dp.set(key(1 << j, j), 0);
  for (let mask = 0; mask < (1 << n); mask++) {
    for (let last = 0; last < n; last++) {
      const cur = dp.get(key(mask, last));
      if (cur === undefined) continue;
      for (let nxt = 0; nxt < n; nxt++) {
        if (mask & (1 << nxt)) continue;
        const nm = mask | (1 << nxt);
        const val = cur + W[last][nxt];
        if (val > (dp.get(key(nm, nxt)) ?? NEG)) {
          dp.set(key(nm, nxt), val);
          par.set(key(nm, nxt), last);
        }
      }
    }
  }
  const full = (1 << n) - 1;
  let last = 0, bestVal = NEG;
  for (let j = 0; j < n; j++) {
    const v = dp.get(key(full, j)) ?? NEG;
    if (v > bestVal) { bestVal = v; last = j; }
  }
  const seq = [last];
  let mask = full;
  while (mask & (mask - 1)) {
    const prev = par.get(key(mask, last));
    seq.push(prev);
    mask ^= 1 << last;
    last = prev;
  }
  seq.reverse();
  return seq.map(i => ids[i]);
}

/**
 * Fan vertex offsets for a band's members, in fanMemberOrder sequence.
 *
 * - Non-anchor band: spread min(90°, 28° + 7°/member) centered on
 *   `direction` (away from the parent thread).
 * - Anchor band: full 360° spread (Aaron: compact constellation, not a
 *   comet), sectors weighted by each member's subtree proxy weight.
 * - Staircase radius grows along the sweep; read in the direction labels
 *   stack, it steps DOWN (longest spoke leads), so a label beside a node
 *   sits in empty canvas instead of across a sibling thread.
 * - Per-hub chirality (Aaron, DragonForce Kreator/Skid Row leaves): a fan
 *   opening NW or SE (cos(dir)*sin(dir) > 0, screen coords y-down) sweeps
 *   the opposite rotational way from a fan opening NE or SW — flipped
 *   like the label text flips on the left side of a node. The anchor's
 *   full spread keeps the base sweep.
 * - Spoke length grows with member weight (bridge members with big
 *   subtrees get room); radius is monotonic with rank regardless.
 *
 * @param {number} count - member count
 * @param {number} minSeparation
 * @param {number} direction - fan center angle, radians
 * @param {Object} [opts] - { anchor, weights } weights per member (default 1)
 * @returns {Array} {x, y} offsets in member order
 */
export const COMET_CAP = 3;

export function fanVertices(count, minSeparation, direction, { anchor = false, weights = null, cometCap = COMET_CAP } = {}) {
  if (count <= 0) return [];
  const w = weights && weights.length === count ? weights : new Array(count).fill(1);
  const totalW = w.reduce((s, v) => s + Math.max(v, 0.01), 0);
  const used = anchor ? Math.PI * 2 : fanSpread(count);
  const flip = !anchor && Math.cos(direction) * Math.sin(direction) > 0;
  const sgn = flip ? -1 : 1;
  const vertices = [];
  let angle = direction + sgn * used / 2;
  let prevRadius = 0;
  for (let i = 0; i < count; i++) {
    const sector = count === 1 ? 0 : used * Math.max(w[i], 0.01) / totalW;
    const mid = count === 1 ? direction : angle - sgn * sector / 2;
    angle -= sgn * sector;
    // Spoke: base grows with the member's subtree weight; staircase step
    // per rank gives each horizontal label its own band. Monotonic with
    // rank so the step-down read never reverses mid-fan.
    const base = minSeparation * (3.0 + 0.45 * Math.sqrt(Math.max(0, w[i] - 1)));
    // Comet-cap: bounded staircase (see header). i=0 keeps offset 0 and
    // the first step is ~0.77x the old linear step, so small fans barely
    // move; rank 10+ leaves pull in from ~9 SEP of stair to ~2.6 SEP.
    const stairOff = Number.isFinite(cometCap)
      ? minSeparation * 0.9 * cometCap * (1 - Math.exp(-i / cometCap))
      : i * minSeparation * 0.9;
    const floorStep = i === 0 ? 0 : minSeparation * 0.35 * (Number.isFinite(cometCap) ? Math.exp(-(i - 1) / cometCap) : 1);
    const radius = Math.max(base + stairOff, prevRadius + floorStep);
    prevRadius = radius;
    vertices.push({ x: Math.cos(mid) * radius, y: Math.sin(mid) * radius });
  }
  return vertices;
}


/**
 * Wedge arc vertices for a member's other bands (wedge-subtree v1).
 * Bands sit on a staircase arc inside the member's sector: sector
 * boundaries are shared with neighbouring subtrees, so a band never
 * lands in another member's wedge. Radius grows until adjacent bands
 * clear ~1.6 minSeparations of chord inside the sector, and steps out
 * per rank so horizontal labels each own a band (staircase fan).
 * Sub-sectors are weighted by each band's subtree size.
 */
export function wedgeVertices(count, minSeparation, direction, { sectorWidth = null, weights = null } = {}) {
  if (count <= 0) return [];
  const w = weights && weights.length === count ? weights : new Array(count).fill(1);
  const spreadCap = sectorWidth && sectorWidth > 0
    ? Math.min(sectorWidth * 0.94, Math.PI * 1.05)
    : Math.min(Math.PI * 0.85, (40 + 16 * count) * Math.PI / 180);
  const spacing = minSeparation * 1.6;
  let radius = minSeparation * (2.3 + 0.3 * Math.sqrt(count));
  if (count > 1 && spreadCap > 0.05) {
    const needed = spacing / (2 * Math.sin(spreadCap / (2 * (count - 1))));
    radius = Math.max(radius, Math.min(needed, minSeparation * 9));
  }
  const totalW = w.reduce((sum, v) => sum + Math.max(v, 0.01), 0);
  const vertices = [];
  let angle = direction + spreadCap / 2;
  let prevRadius = 0;
  for (let i = 0; i < count; i++) {
    const sector = count === 1 ? 0 : spreadCap * Math.max(w[i], 0.01) / totalW;
    const mid = count === 1 ? direction : angle - sector / 2;
    angle -= sector;
    const r = Math.max(radius + i * minSeparation * 0.45, prevRadius + (i ? minSeparation * 0.3 : 0));
    prevRadius = r;
    vertices.push({ x: Math.cos(mid) * r, y: Math.sin(mid) * r });
  }
  return vertices;
}

/**
 * Label-aware declutter (wedge-subtree v1): resolve estimated label-box
 * overlaps left by placement/refinement. Label boxes are estimated in
 * layout units from the fitted scale (bbox -> ~1250x760px), side away
 * from the anchor. Iterations push overlapping pairs apart mostly
 * vertically with a weak spring home; an iteration is kept only if the
 * combined score (label overlap + crossings + separation + node-edge
 * clearance) improves, so declutter can never trade readable names for
 * a crossing pileup or a node on a foreign thread. Anchor never moves.
 */
export function declutterLabels(positions, nodes, links, anchorId, minSeparation) {
  const ids = [...positions.keys()];
  if (ids.length < 3) return 0;
  const nameOf = new Map((nodes || []).map(n => [n.id, n.name || n.id]));
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  positions.forEach(pt => {
    minX = Math.min(minX, pt.x); maxX = Math.max(maxX, pt.x);
    minY = Math.min(minY, pt.y); maxY = Math.max(maxY, pt.y);
  });
  const unitPerPx = Math.max((maxX - minX) / 1250, (maxY - minY) / 760, 0.5);
  const anchorPos = positions.get(anchorId) || { x: 0, y: 0 };
  const home = new Map(ids.map(id => [id, { ...positions.get(id) }]));
  const boxOf = id => {
    const pt = positions.get(id);
    const w = (String(nameOf.get(id) || id).length * 6.8 + 18) * unitPerPx;
    const h = 16 * unitPerPx;
    const left = pt.x < anchorPos.x;
    return {
      x0: left ? pt.x - w - 8 * unitPerPx : pt.x + 8 * unitPerPx,
      x1: left ? pt.x - 8 * unitPerPx : pt.x + 8 * unitPerPx + w,
      y0: pt.y - h / 2, y1: pt.y + h / 2,
    };
  };
  const score = () => {
    let overlap = 0;
    const boxes = ids.map(boxOf);
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const ox = Math.min(boxes[i].x1, boxes[j].x1) - Math.max(boxes[i].x0, boxes[j].x0);
        const oy = Math.min(boxes[i].y1, boxes[j].y1) - Math.max(boxes[i].y0, boxes[j].y0);
        if (ox > 0 && oy > 0) overlap += (ox * oy) / (unitPerPx * unitPerPx);
      }
    }
    let close = 0;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = positions.get(ids[i]), b = positions.get(ids[j]);
        const d = Math.hypot(a.x - b.x, a.y - b.y);
        if (d < minSeparation * 0.85) close += (minSeparation * 0.85 - d) / unitPerPx;
      }
    }
    let clearance = 0;
    const clearDist = minSeparation * 0.4;
    for (const link of links || []) {
      const aId = typeof link.source === 'object' ? link.source.id : link.source;
      const bId = typeof link.target === 'object' ? link.target.id : link.target;
      const p1 = positions.get(aId), p2 = positions.get(bId);
      if (!p1 || !p2) continue;
      const dx = p2.x - p1.x, dy = p2.y - p1.y;
      const lenSq = dx * dx + dy * dy;
      if (lenSq < 1e-9) continue;
      for (const nid of ids) {
        if (nid === aId || nid === bId) continue;
        const np = positions.get(nid);
        let t = ((np.x - p1.x) * dx + (np.y - p1.y) * dy) / lenSq;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(np.x - (p1.x + t * dx), np.y - (p1.y + t * dy));
        if (d < clearDist) clearance += (clearDist - d) / unitPerPx;
      }
    }
    return overlap + countCrossings(positions, links) * 5000 + close * 8 + clearance * 200;
  };
  let best = score();
  let stepScale = 1;
  for (let iter = 0; iter < 90 && stepScale > 0.03; iter++) {
    const snapshot = new Map(ids.map(id => [id, { ...positions.get(id) }]));
    const boxes = new Map(ids.map(id => [id, boxOf(id)]));
    const push = new Map(ids.map(id => [id, { x: 0, y: 0 }]));
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = boxes.get(ids[i]), b = boxes.get(ids[j]);
        const ox = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0);
        const oy = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
        const pa = positions.get(ids[i]), pb = positions.get(ids[j]);
        const nodeDist = Math.hypot(pa.x - pb.x, pa.y - pb.y);
        if (ox > 0 && oy > 0) {
          const dy = (oy / 2 + 1) * (pa.y <= pb.y ? -1 : 1);
          push.get(ids[i]).y += dy;
          push.get(ids[j]).y -= dy;
          if (ox < oy * 2) {
            const dx = (ox / 4) * (pa.x <= pb.x ? -1 : 1);
            push.get(ids[i]).x += dx;
            push.get(ids[j]).x -= dx;
          }
        } else if (nodeDist < minSeparation * 0.85 && nodeDist > 0.01) {
          const need = (minSeparation * 0.85 - nodeDist) / 2;
          const ux = (pb.x - pa.x) / nodeDist, uy = (pb.y - pa.y) / nodeDist;
          push.get(ids[i]).x -= ux * need; push.get(ids[i]).y -= uy * need;
          push.get(ids[j]).x += ux * need; push.get(ids[j]).y += uy * need;
        }
      }
    }
    let moved = false;
    for (const id of ids) {
      if (id === anchorId) continue;
      const pt = positions.get(id), pu = push.get(id), hm = home.get(id);
      const dx = pu.x * stepScale + (hm.x - pt.x) * 0.015;
      const dy = pu.y * stepScale + (hm.y - pt.y) * 0.015;
      const cap = minSeparation * 0.6;
      const len = Math.hypot(dx, dy);
      const k = len > cap ? cap / len : 1;
      if (Math.abs(dx * k) > 0.05 || Math.abs(dy * k) > 0.05) moved = true;
      pt.x += dx * k; pt.y += dy * k;
    }
    if (!moved) break;
    const next = score();
    if (next < best - 0.5) {
      best = next;
    } else {
      snapshot.forEach((pt, id) => positions.set(id, pt));
      stepScale *= 0.5;
    }
  }
  return best;
}

/**
 * Untangle pass (wedge-subtree v2, 2026-12-26, Aaron): Aaron hand-placed
 * Strapping Young Lad 3deg in the sandbox from 43 crossings to 5 -- the
 * middle is genuinely connected (Tenet/Zimmers Hole shared by Gene+Jed+
 * Byron, Death/Death To All sharing six members), so placement alone
 * cannot finish the job; the constellation has to be rearranged as a
 * whole. His moves, generalized: rotate a member's whole subtree around
 * the anchor to reorder sectors, swap same-layer subtrees, flip a fan's
 * chirality, pull shared bands toward the barycenter of their members,
 * and stratify by radius. This pass runs those moves as a deterministic
 * annealer (seeded from the sorted node ids, so the same view always
 * lands in the same place) scored on crossings first, then label
 * overlaps, node separation, node-on-thread clearance and thread
 * length, with incremental delta scoring so it stays fast. It only
 * ever keeps a result that beats the incoming layout on that score
 * without adding crossings, and it skips views that are already clean
 * (or too large to anneal inside a render), so good constellations
 * render byte-identical to before.
 */
export function untangleLayout(positions, nodes, links, anchorId, minSeparation = 140, opts = {}) {
  const SEP = minSeparation;
  const ids = nodes.map(n => n.id).filter(id => positions.has(id));
  if (ids.length < 12 || ids.length > 170) return 0;
  const idx = new Map(ids.map((id, i) => [id, i]));
  const nameLen = nodes.map(n => String(n.name || n.id).length);
  const X = new Float64Array(ids.length), Y = new Float64Array(ids.length);
  ids.forEach((id, i) => { const p = positions.get(id); X[i] = p.x; Y[i] = p.y; });
  const anchorI = idx.get(anchorId);
  if (anchorI === undefined) return 0;
  const edges = [];
  const adj = ids.map(() => []);
  for (const l of links || []) {
    const a = idx.get(typeof l.source === 'object' ? l.source.id : l.source);
    const b = idx.get(typeof l.target === 'object' ? l.target.id : l.target);
    if (a === undefined || b === undefined || a === b) continue;
    const ei = edges.length; edges.push([a, b]); adj[a].push(b); adj[b].push(a);
  }
  if (!edges.length) return 0;
  // BFS depth + tree descendants
  const depth = new Int16Array(ids.length).fill(-1); depth[anchorI] = 0;
  let frontier = [anchorI];
  for (let h = 1; frontier.length; h++) { const nx = []; for (const i of frontier) for (const nb of adj[i]) if (depth[nb] < 0) { depth[nb] = h; nx.push(nb); } frontier = nx; }
  const treeParent = new Int32Array(ids.length).fill(-1);
  ids.forEach((id, i) => {
    if (i === anchorI || depth[i] <= 0) return;
    const ps = adj[i].filter(x => depth[x] === depth[i] - 1).sort((a, b) => String(ids[a]).localeCompare(String(ids[b])));
    if (ps.length) treeParent[i] = ps[0];
  });
  const descendants = ids.map((_, i) => [i]);
  [...ids.keys()].sort((a, b) => depth[b] - depth[a]).forEach(i => {
    const p = treeParent[i]; if (p >= 0) descendants[p].push(...descendants[i].filter(x => x !== i));
  });
  descendants.forEach((v, i) => { descendants[i] = [...new Set(v)]; });
  const incident = ids.map(() => []);
  edges.forEach(([a, b], ei) => { incident[a].push(ei); incident[b].push(ei); });
  // label scale fixed from starting bbox
  let minX = 1e18, minY = 1e18, maxX = -1e18, maxY = -1e18;
  for (let i = 0; i < ids.length; i++) { minX = Math.min(minX, X[i]); maxX = Math.max(maxX, X[i]); minY = Math.min(minY, Y[i]); maxY = Math.max(maxY, Y[i]); }
  const upp = Math.max((maxX - minX) / 1250, (maxY - minY) / 760, 0.5);
  const labelW = ids.map((_, i) => (nameLen[i] * 6.8 + 18) * upp);
  const labelH = 16 * upp;
  const segCross = (a, b, c, d) => {
    const p1x = X[a], p1y = Y[a], p2x = X[b], p2y = Y[b], p3x = X[c], p3y = Y[c], p4x = X[d], p4y = Y[d];
    const den = (p4y - p3y) * (p2x - p1x) - (p4x - p3x) * (p2y - p1y);
    if (Math.abs(den) < 1e-9) return false;
    const ua = ((p4x - p3x) * (p1y - p3y) - (p4y - p3y) * (p1x - p3x)) / den;
    // Margin must be tiny: SYL's crossings happen right at hubs and
    // near-coincident shared bands (Death/Death To All 3.6px apart), so
    // ua/ub land at 0.004-0.008. A 0.01 margin made the annealer blind
    // to 24 of 26 live crossings (it counted 2, Aaron saw ~7 rendered).
    if (ua <= 0.0005 || ua >= 0.9995) return false;
    const ub = ((p2x - p1x) * (p1y - p3y) - (p2y - p1y) * (p1x - p3x)) / den;
    return ub > 0.0005 && ub < 0.9995;
  };
  // partial score over elements touching `moved` set (Set of node idx)
  function partialScore(moved) {
    let cr = 0, lab = 0, close = 0, len = 0, clear = 0;
    const seenEdgePair = new Set();
    for (const i of moved) {
      for (const ei of incident[i]) {
        const [a, b] = edges[ei];
        len += Math.hypot(X[a] - X[b], Y[a] - Y[b]) / SEP;
        for (let ej = 0; ej < edges.length; ej++) {
          if (ej === ei) continue;
          const key = ei < ej ? ei * 100000 + ej : ej * 100000 + ei;
          if (seenEdgePair.has(key)) continue; seenEdgePair.add(key);
          const [c, d] = edges[ej];
          if (a === c || a === d || b === c || b === d) continue;
          if (segCross(a, b, c, d)) cr++;
        }
      }
      // label + close vs all others (count each pair once via i<j or j not moved)
      const ax = X[anchorI];
      const iLeft = X[i] < ax;
      const ix0 = iLeft ? X[i] - labelW[i] - 8 * upp : X[i] + 8 * upp;
      const ix1 = iLeft ? X[i] - 8 * upp : X[i] + 8 * upp + labelW[i];
      for (let j = 0; j < ids.length; j++) {
        if (j === i) continue;
        if (moved.has(j) && j < i) continue;
        const d = Math.hypot(X[i] - X[j], Y[i] - Y[j]);
        if (d < SEP * 0.85) close += (SEP * 0.85 - d) / SEP;
        const jLeft = X[j] < ax;
        const jx0 = jLeft ? X[j] - labelW[j] - 8 * upp : X[j] + 8 * upp;
        const jx1 = jLeft ? X[j] - 8 * upp : X[j] + 8 * upp + labelW[j];
        const ox = Math.min(ix1, jx1) - Math.max(ix0, jx0);
        if (ox > 0) {
          const oy = labelH - Math.abs(Y[i] - Y[j]);
          if (oy > 0) lab += Math.min(ox, oy) / labelH;
        }
      }
      // node-edge clearance: moved node vs foreign edges
      const clearDist = SEP * 0.38;
      for (let ei = 0; ei < edges.length; ei++) {
        const [a, b] = edges[ei];
        if (a === i || b === i) continue;
        const dx = X[b] - X[a], dy = Y[b] - Y[a];
        const lenSq = dx * dx + dy * dy; if (lenSq < 1e-9) continue;
        let t = ((X[i] - X[a]) * dx + (Y[i] - Y[a]) * dy) / lenSq;
        t = Math.max(0, Math.min(1, t));
        const d = Math.hypot(X[i] - (X[a] + t * dx), Y[i] - (Y[a] + t * dy));
        if (d < clearDist) clear += (clearDist - d) / SEP;
      }
    }
    return { total: cr * 400 + lab * 10 + close * 45 + len * 0.35 + clear * 30, cr, lab };
  }
  const allMoved = new Set(ids.keys());
  const initial = partialScore(allMoved);
  // Gate: nothing to fix
  if (initial.cr < 2 && initial.lab < 4) return 0;
  const iters = opts.iters || Math.round(Math.min(22000, Math.max(6000, 1400000 / Math.max(40, edges.length))));
  const untangleDeadline = opts.deadline || Infinity;
  const untangleStart = Date.now();
  const untangleSpan = Number.isFinite(untangleDeadline) ? Math.max(1, untangleDeadline - untangleStart) : 0;
  let seed = 2166136261;
  for (const id of [...ids].sort()) { const s = String(id); for (let i = 0; i < s.length; i++) { seed ^= s.charCodeAt(i); seed = Math.imul(seed, 16777619); } }
  seed = (seed >>> 0) || 123456789;
  const rnd = () => { seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  let curTotal = initial.total, curCr = initial.cr;
  let bestTotal = initial.total, bestCr = initial.cr;
  let bestX = Float64Array.from(X), bestY = Float64Array.from(Y);
  const movable = ids.map((_, i) => i).filter(i => i !== anchorI && depth[i] > 0);
  const roots = ids.map((_, i) => i).filter(i => depth[i] === 1 || depth[i] === 2);
  const byDepth = new Map();
  ids.forEach((_, i) => { if (depth[i] > 0) { if (!byDepth.has(depth[i])) byDepth.set(depth[i], []); byDepth.get(depth[i]).push(i); } });
  const depthKeys = [...byDepth.keys()];
  for (let it = 0; it < iters; it++) {
    if ((it & 127) === 0 && Date.now() > untangleDeadline) break;
    const wallFrac = untangleSpan ? Math.min(1, (Date.now() - untangleStart) / untangleSpan) : 0;
    const T = 8 * Math.pow(0.02, Math.max(it / iters, wallFrac)) + 0.01;
    const kind = rnd();
    let moved = null;
    const saved = [];
    const save = i => saved.push([i, X[i], Y[i]]);
    if (kind < 0.30 && roots.length) {
      const root = roots[Math.floor(rnd() * roots.length)];
      const group = descendants[root].filter(i => i !== anchorI);
      const ang = (rnd() - 0.5) * (it < iters * 0.5 ? 1.2 : 0.35);
      const cos = Math.cos(ang), sin = Math.sin(ang);
      moved = new Set(group);
      group.forEach(i => { save(i); const dx = X[i] - X[anchorI], dy = Y[i] - Y[anchorI]; X[i] = X[anchorI] + dx * cos - dy * sin; Y[i] = Y[anchorI] + dx * sin + dy * cos; });
    } else if (kind < 0.45) {
      const pool = byDepth.get(depthKeys[Math.floor(rnd() * depthKeys.length)]) || [];
      if (pool.length < 2) continue;
      const a = pool[Math.floor(rnd() * pool.length)], b = pool[Math.floor(rnd() * pool.length)];
      if (a === b) continue;
      const ga = descendants[a], gb = descendants[b];
      if (ga.some(i => gb.includes(i))) continue;
      const dx = X[b] - X[a], dy = Y[b] - Y[a];
      moved = new Set([...ga, ...gb]);
      ga.forEach(i => { save(i); X[i] += dx; Y[i] += dy; });
      gb.forEach(i => { save(i); X[i] -= dx; Y[i] -= dy; });
    } else if (kind < 0.78) {
      const i = movable[Math.floor(rnd() * movable.length)];
      const nbs = adj[i]; if (!nbs.length) continue;
      moved = new Set([i]); save(i);
      let bx = 0, by = 0; nbs.forEach(nb => { bx += X[nb]; by += Y[nb]; }); bx /= nbs.length; by /= nbs.length;
      const mode = rnd();
      if (mode < 0.5) { const k = 0.25 + rnd() * 0.6; X[i] += (bx - X[i]) * k + (rnd() - 0.5) * SEP * 0.5; Y[i] += (by - Y[i]) * k + (rnd() - 0.5) * SEP * 0.5; }
      else if (mode < 0.8) {
        const dx = X[i] - X[anchorI], dy = Y[i] - Y[anchorI]; const r = Math.hypot(dx, dy) || 1;
        const nr = Math.max(SEP * 1.2, r + (rnd() - 0.5) * SEP * 2.2);
        X[i] = X[anchorI] + dx / r * nr; Y[i] = Y[anchorI] + dy / r * nr;
      } else {
        const ang = (rnd() - 0.5) * 0.7; const cos = Math.cos(ang), sin = Math.sin(ang);
        const dx = X[i] - X[anchorI], dy = Y[i] - Y[anchorI];
        X[i] = X[anchorI] + dx * cos - dy * sin; Y[i] = Y[anchorI] + dx * sin + dy * cos;
      }
    } else if (roots.length) {
      const root = roots[Math.floor(rnd() * roots.length)];
      const group = descendants[root].filter(i => i !== anchorI && i !== root);
      if (!group.length) continue;
      let ux = X[root] - X[anchorI], uy = Y[root] - Y[anchorI];
      const ul = Math.hypot(ux, uy) || 1; ux /= ul; uy /= ul;
      moved = new Set(group);
      group.forEach(i => { save(i); const dx = X[i] - X[anchorI], dy = Y[i] - Y[anchorI]; const dot = dx * ux + dy * uy; X[i] = X[anchorI] + 2 * dot * ux - dx; Y[i] = Y[anchorI] + 2 * dot * uy - dy; });
    }
    if (!moved || !moved.size) continue;
    // delta: score after vs before for moved-touching elements.
    // Recompute before by temporarily restoring.
    const after = partialScore(moved);
    const afterXY = saved.map(([i]) => [i, X[i], Y[i]]);
    saved.forEach(([i, x, y]) => { X[i] = x; Y[i] = y; });
    const before = partialScore(moved);
    const delta = after.total - before.total;
    if (delta <= 0 || rnd() < Math.exp(-delta / T)) {
      afterXY.forEach(([i, x, y]) => { X[i] = x; Y[i] = y; });
      curTotal += delta; curCr += after.cr - before.cr;
      if (curCr < bestCr || (curCr === bestCr && curTotal < bestTotal)) {
        bestTotal = curTotal; bestCr = curCr;
        bestX = Float64Array.from(X); bestY = Float64Array.from(Y);
      }
    }
    // else stay restored
  }
  if (bestCr >= initial.cr && bestTotal >= initial.total - 0.5) return 0;
  ids.forEach((id, i) => { const p = positions.get(id); p.x = bestX[i]; p.y = bestY[i]; });
  return initial.cr - bestCr;
}

/**
 * Get popularity weight for a band.
 * Returns 0-1 weight based on popularity_score.
 * Higher popularity = higher weight = more pull on shared vertices.
 */
export function popularityWeight(popularityScore, maxPopularity = 100) {
  if (!popularityScore || popularityScore <= 0) return 0.1; // Minimum weight
  return Math.min(popularityScore / maxPopularity, 1.0);
}

/**
 * Polygon layout.
 * 
 * @param {Object} params
 * @param {Array} params.nodes - Array of {id, name, type, popularity_score}
 * @param {Array} params.links - Array of {source, target}
 * @param {string} params.anchorId - ID of anchor node
 * @param {number} params.minSeparation - Minimum distance between nodes
 * @param {number} [params.hops] - View hops; only used by the gated sole-band seed below
 * @returns {Map} positions - Map of id -> {x, y}
 */
export function polygonLayout({ nodes, links, anchorId, minSeparation = 30, hops, budgetMs = Infinity }) {
  // HARD BUDGET (Aaron 2026-12-26: max 5s load). Layout phases share one
  // deadline; refine gets the first slice, untangle the remainder. A phase
  // that runs out of time returns the valid layout it has so far instead
  // of blocking the render (SYL 3deg refine alone was 6.7s, governor sync
  // compute timed out at 30s and the degree pill lied about the view).
  // Opt-in: governor + client pass budgetMs explicitly; direct calls stay
  // deterministic (a wall-clock deadline is load-dependent by nature).
  const layoutStart = Date.now();
  const layoutDeadline = layoutStart + Math.max(300, budgetMs);
  // ORDER-INDEPENDENCE: Sort nodes and links by ID before processing.
  // The live site builds the graph in a different order than test harnesses
  // (API order vs internal graph order). Without sorting, the same graph
  // gives different layouts depending on input order — my test said Home=1
  // crossing, live showed 7, both deterministic but different.
  // Sorting ensures identical input → identical output regardless of
  // the order the caller passes nodes/links in.
  const sortedNodes = [...nodes].sort((a, b) => String(a.id).localeCompare(String(b.id)));
  const sortedLinks = [...links].sort((a, b) => {
    const aSrc = typeof a.source === 'object' ? a.source.id : a.source;
    const aTgt = typeof a.target === 'object' ? a.target.id : a.target;
    const bSrc = typeof b.source === 'object' ? b.source.id : b.source;
    const bTgt = typeof b.target === 'object' ? b.target.id : b.target;
    const srcCmp = String(aSrc).localeCompare(String(bSrc));
    if (srcCmp !== 0) return srcCmp;
    return String(aTgt).localeCompare(String(bTgt));
  });
  // Use sorted arrays from here on
  nodes = sortedNodes;
  links = sortedLinks;

  const positions = new Map();
  const nodeMap = new Map(nodes.map(n => [n.id, n]));
  // Track claim popularity: for each node, the max popularity of bands that placed it
  // Higher popularity = stronger claim = more pull on shared vertices
  const claimPopularity = new Map();
  // Wedge sectors owned by anchor members (shared boundaries).
  const wedgeSectors = new Map();
  
  // Build adjacency: node -> list of neighbors
  const adjacency = new Map();
  links.forEach(link => {
    const a = typeof link.source === 'object' ? link.source.id : link.source;
    const b = typeof link.target === 'object' ? link.target.id : link.target;
    if (!adjacency.has(a)) adjacency.set(a, []);
    if (!adjacency.has(b)) adjacency.set(b, []);
    adjacency.get(a).push(b);
    adjacency.get(b).push(a);
  });
  
  // SOLE-BAND SEED (sole-band-layout-v1, Aaron's explicit layout-lock
  // exception 2026-12-12). One shape only: a person anchor at hops <= 2
  // with exactly one visible band and an ODD number of other visible
  // members in that band. Line placement centers a lone band on the
  // anchor (offset 0), so the band then has no parent direction
  // (atan2(0, 0) = 0), an odd polygon puts one member due west, and
  // separation pushes the anchor west onto that member's edge -- a false
  // connection the zero-crossings metric cannot see, because a node on a
  // line is not a crossing (Acey Slade / Preston Nash, and roughly half
  // of default person anchors). Seeding the sole band one minSeparation
  // east restores the real parent-west direction and the existing
  // +PI/N gap rotation. Everything else -- band anchors, multi-band
  // people, even counts, hops >= 3, callers that pass no hops -- takes
  // the untouched path and is position-identical.
  const soleBandShape = (() => {
    if (nodeMap.get(anchorId)?.type !== 'person') return false;
    // Unique ids: duplicate membership rows exist live (Twasmonaut), and
    // counting list entries would flip an even band odd and move a view
    // this gate promises to leave alone.
    const anchorNeighbors = [...new Set(adjacency.get(anchorId) || [])].filter(id => nodeMap.has(id));
    if (anchorNeighbors.length !== 1) return false;
    const bandId = anchorNeighbors[0];
    if (nodeMap.get(bandId)?.type !== 'band') return false;
    const otherMembers = [...new Set(adjacency.get(bandId) || [])]
      .filter(id => id !== anchorId && nodeMap.has(id));
    return otherMembers.length % 2 === 1;
  })();
  const soleBandSeed = soleBandShape && Number(hops) <= 2;

  // BFS from anchor, placing polygons
  const visited = new Set();
  const queue = [{ id: anchorId, x: 0, y: 0, parentX: 0, parentY: 0 }];
  positions.set(anchorId, { x: 0, y: 0 });
  visited.add(anchorId);
  // Anchor has no claim popularity (it's the root)
  claimPopularity.set(anchorId, 0);
  
  while (queue.length > 0) {
    const current = queue.shift();
    const currentPos = positions.get(current.id);
    const neighbors = adjacency.get(current.id) || [];
    const unvisited = neighbors.filter(n => !visited.has(n));
    
    if (unvisited.length === 0) continue;
    
    // Calculate placement for unvisited neighbors around current
    // KEY DISTINCTION (Aaron's clarification):
    // - When current is a BAND, neighbors are MEMBERS → use POLYGON placement
    //   (members form polygon around band: 4=square, 5=pentagon, etc.)
    // - When current is a MEMBER (like Aaron), neighbors are BANDS → use LINE placement
    //   (bands in a line perpendicular to parent direction, spacing 2.5x).
    //   Line placement is the only topology achieving 0 crossings for Home.
    //   Polygon placement for hubs was tested and made things worse.
    const N = unvisited.length;
    const currentNode = nodeMap.get(current.id);
    const isBand = currentNode?.type === 'band';
    let radius, vertices;
    if (isBand) {
      // BAND → MEMBERS: leaf fan placement (fan-layout-v1, Aaron
      // 2026-12-20). Replaces the full 360° polygon: fan capped at
      // min(90°, 28° + 7°/member) opening AWAY from the parent thread,
      // staircase radius stepping down, per-hub chirality flipped like
      // the label text, members ordered by shared-band adjacency. The
      // anchor band keeps a full weighted spread (no comet).
      const isAnchorBand = current.id === anchorId;
      const direction = isAnchorBand
        ? -Math.PI / 2
        : Math.atan2(currentPos.y - current.parentY, currentPos.x - current.parentX);
      // Shared-band adjacency: two members who share another band belong
      // next to each other in the fan.
      const memberBands = new Map();
      unvisited.forEach(memberId => {
        const bands = new Set();
        (adjacency.get(memberId) || []).forEach(otherId => {
          if (otherId !== current.id && nodeMap.get(otherId)?.type === 'band') bands.add(otherId);
        });
        memberBands.set(memberId, bands);
      });
      const ordered = fanMemberOrder(unvisited, (a, b) => {
        let shared = 0;
        memberBands.get(a).forEach(bandId => { if (memberBands.get(b).has(bandId)) shared++; });
        return shared;
      });
      unvisited.length = 0;
      ordered.forEach(id => unvisited.push(id));
      // Subtree proxy weight: a member's other bands are the branches
      // that will grow off this spoke, so bridge members get more room.
      const weights = ordered.map(id => 1 + (memberBands.get(id)?.size || 0));
      // Comet-cap scope: person-anchor views only (Aaron 2026-12-22).
      // Band-anchored views keep the linear staircase byte-identical.
      // Sole-band person views also keep it: compressing that fan pulls
      // a member onto the anchor->band thread (sole-band clearance gate).
      const personAnchor = nodeMap.get(anchorId)?.type === 'person';
      if (isAnchorBand) {
        // Record each member's wedge sector (same weighted subdivision
        // fanVertices uses, direction -PI/2, full 360deg): neighbours
        // share the boundary angle, and the member's other bands are
        // placed inside this sector by wedgeVertices.
        const totalW = weights.reduce((sum, v) => sum + Math.max(v, 0.01), 0);
        let edge = direction + Math.PI;
        ordered.forEach((memberId, i) => {
          const sector = Math.PI * 2 * Math.max(weights[i], 0.01) / totalW;
          wedgeSectors.set(memberId, { mid: edge - sector / 2, width: sector });
          edge -= sector;
        });
      }
      // Dense non-anchor fans need a longer spoke or adjacent members
      // land inside one label width of each other (SYL 3deg centre).
      // Band-anchor views only: person views keep comet-cap geometry
      // (sole-band clearance gate).
      const fanScale = (isAnchorBand || personAnchor) ? 1 : 1 + Math.min(0.5, Math.max(0, N - 6) * 0.06);
      vertices = fanVertices(N, minSeparation * fanScale, direction, {
        anchor: isAnchorBand, weights,
        cometCap: personAnchor && !soleBandShape ? COMET_CAP : Infinity,
      });
      radius = minSeparation;
    } else {
      // MEMBER → BANDS: Circle placement with LARGE radius
      // Give bands plenty of room so their member-polygons don't overlap
      // Radius scales with N to keep bands separated
      // ORDER BANDS: Place bands that share members ADJACENT, not opposite
      // This prevents shared vertices (like Matt) from having edges that cross
      // e.g., BBRU and Ka-Chunk share Matt, so they should be adjacent, not opposite corners
      radius = Math.max(minSeparation * 2, N * minSeparation * 0.5);
      const dxToParent = current.parentX - currentPos.x;
      const dyToParent = current.parentY - currentPos.y;
      const angleToParent = Math.atan2(dyToParent, dxToParent);
      const rotation = angleToParent + Math.PI / N;
      // Sort unvisited bands: group bands that share members
      // Build a map of band -> set of its members (from links)
      const bandMembers = new Map();
      unvisited.forEach(bandId => {
        const members = new Set();
        links.forEach(l => {
          const a = typeof l.source === 'object' ? l.source.id : l.source;
          const b = typeof l.target === 'object' ? l.target.id : l.target;
          if (a === bandId) members.add(b);
          if (b === bandId) members.add(a);
        });
        bandMembers.set(bandId, members);
      });
      // Order bands by greedy: start with first, then pick next band sharing most members with previous
      const ordered = [];
      const remaining = new Set(unvisited);
      let currentBand = unvisited[0];
      ordered.push(currentBand);
      remaining.delete(currentBand);
      while (remaining.size > 0) {
        let bestNext = null;
        let bestShared = -1;
        for (const candidate of remaining) {
          const prevMembers = bandMembers.get(ordered[ordered.length - 1]);
          const candMembers = bandMembers.get(candidate);
          let shared = 0;
          candMembers.forEach(m => { 
            // Exclude anchor (Aaron is in all bands, so he doesn't count for adjacency)
            // Only count NON-ANCHOR shared members (like Matt, Shane)
            if (m !== anchorId && prevMembers.has(m)) shared++; 
          });
          if (shared > bestShared) {
            bestShared = shared;
            bestNext = candidate;
          }
        }
        if (bestNext) {
          ordered.push(bestNext);
          remaining.delete(bestNext);
        } else {
          // Fallback: just take first remaining
          const first = [...remaining][0];
          ordered.push(first);
          remaining.delete(first);
        }
      }
      // LINE placement (original V6 - Aaron approved)
      // Polygon placement for hubs was tested and made things worse:
      // Polygon for N>4 bands → Home 0→1, CH 0→2, FF 27→36, Suicidal 23→31.
      // Polygon around hub members puts bands on opposite sides, causing crossings.
      // Line placement is better even for hubs — the refinement handles it.
      //
      // Polygon beats ring for ALL views (even hub-heavy: FF 27 vs ring 61,
      // Suicidal 23 vs ring 33). No view-level selection needed.
      
      // Line direction: perpendicular to parent direction (original V6)
      const lineDirX = Math.cos(rotation + Math.PI / 2);
      const lineDirY = Math.sin(rotation + Math.PI / 2);
      const spacing = minSeparation * 2.5; // Original V6 spacing
      const startOffset = -((N - 1) / 2) * spacing;
      const lineVertices = [];
      for (let i = 0; i < N; i++) {
        const offset = startOffset + i * spacing;
        lineVertices.push({
          x: lineDirX * offset,
          y: lineDirY * offset,
        });
      }
      // Reorder unvisited to match ordered, and use line vertices
      unvisited.length = 0;
      ordered.forEach(id => unvisited.push(id));
      if (soleBandSeed && current.id === anchorId) {
        vertices = [{ x: minSeparation, y: 0 }];
      } else if (current.id !== anchorId) {
        // Wedge subtree: bands on a staircase arc inside this member's
        // sector (shared boundaries), opening outward from the parent.
        // The old perpendicular line sprayed bands across neighbouring
        // subtrees (SYL diagonal spine / centre pileup).
        const sector = wedgeSectors.get(current.id);
        const outward = sector ? sector.mid
          : Math.atan2(currentPos.y - current.parentY, currentPos.x - current.parentX);
        const bandWeights = ordered.map(bandId =>
          Math.sqrt(Math.max(1, (bandMembers.get(bandId)?.size || 1))));
        vertices = wedgeVertices(N, minSeparation, outward, {
          sectorWidth: sector ? sector.width : null,
          weights: bandWeights,
        });
      } else {
        vertices = lineVertices;
      }
    }
    
    unvisited.forEach((neighborId, index) => {
      const vertex = vertices[index] || { x: 0, y: 0 };
      const x = currentPos.x + vertex.x;
      const y = currentPos.y + vertex.y;
      
      // Check if neighbor is already placed (shared vertex)
      if (positions.has(neighborId)) {
        // SHARED VERTEX: Node is in multiple contexts
        // FIX FOR CH TOPOLOGY: Distinguish shared BANDS from shared MEMBERS.
        // - Shared MEMBER (person in multiple bands, e.g., Matt in BBRU/Ka-Chunk):
        //   Blend by popularity — the member is pulled between their bands.
        // - Shared BAND (band with multiple members, e.g., Split Enz with Neil + Tim Finn):
        //   DON'T blend — keep first placement. The band was placed when visiting
        //   its first member (highest-degree member visited first). Blending pulls
        //   it between members, landing in crossing positions. First placement wins.
        const neighborNode = nodeMap.get(neighborId);
        const neighborIsBand = neighborNode?.type === 'band';
        if (neighborIsBand) {
          // Shared band: keep original position, do not blend
          return;
        }
        // Shared MEMBER: blend by popularity (original logic)
        // Popularity-weighted position: blend existing position with new ideal position
        // Father (higher popularity) pulls harder than Mother/Step (lower popularity)
        const currentNode = nodeMap.get(current.id);
        const currentPop = currentNode?.popularity_score || 0;
        const existingPop = claimPopularity.get(neighborId) || 0;
        const existingPos = positions.get(neighborId);
        
        // If current band is more popular, pull toward new position
        // If current band is less popular, keep mostly at existing position
        // Weight: currentPop / (currentPop + existingPop) determines pull strength
        const totalPop = currentPop + existingPop;
        let pull = 0.5; // Default: equal pull (meet in middle)
        if (totalPop > 0) {
          pull = currentPop / totalPop;
          // pull = 0.5 means equal popularity, meet in middle
          // pull > 0.5 means current band is more popular, move toward new position
          // pull < 0.5 means current band is less popular, stay near existing
        }
        // If both have 0 popularity, pull = 0.5 (meet in middle) — this is the fix
        // Previously, 0/0 would keep existing position, stranding shared vertices on one side
        const newX = existingPos.x * (1 - pull) + x * pull;
        const newY = existingPos.y * (1 - pull) + y * pull;
        positions.set(neighborId, { x: newX, y: newY });
        // Update claim popularity to max (strongest band wins)
        claimPopularity.set(neighborId, Math.max(existingPop, currentPop));
        return;
      }
      
      // First-time placement
      positions.set(neighborId, { x, y });
      visited.add(neighborId);
      // Record claim popularity from current band
      const currentNode = nodeMap.get(current.id);
      claimPopularity.set(neighborId, currentNode?.popularity_score || 0);
      queue.push({ id: neighborId, x, y, parentX: currentPos.x, parentY: currentPos.y });
    });
  }
  
  // Place any unvisited nodes (disconnected components)
  // DETERMINISTIC: Use node index for angle, not Math.random().
  // Math.random() made the layout non-deterministic: same input gave
  // 1-7 crossings across runs for CH. Deterministic placement ensures
  // everyone sees the same layout, and tests are reproducible.
  let disconnectedIndex = 0;
  const disconnectedCount = nodes.filter(n => !positions.has(n.id)).length;
  nodes.forEach(node => {
    if (!positions.has(node.id)) {
      // Deterministic angle: spread disconnected nodes evenly around circle
      const angle = (disconnectedIndex / Math.max(1, disconnectedCount)) * Math.PI * 2;
      const dist = 500 + (disconnectedIndex % 5) * 50; // Deterministic variation
      positions.set(node.id, {
        x: Math.cos(angle) * dist,
        y: Math.sin(angle) * dist,
      });
      disconnectedIndex++;
    }
  });
  
  // REFINEMENT: separation + crossing reduction
  // This is the polygon equivalent of the ring layout's refineRingAngles + relaxLayout
  refinePolygon(positions, links, minSeparation, { deadline: layoutStart + Math.max(300, budgetMs) * 0.55 });

  // COMPACTION: pull nodes toward centroid to tighten the layout.
  // The camera auto-fits the graph bounds, so absolute scale is invisible —
  // only the SHAPE matters. This reduces empty space while preserving
  // zero crossings and minimum separation. (Aaron, 2026-10-15: Home was
  // too spread out; radius reduction had no visual effect due to auto-fit.)
  compactPolygon(positions, links, minSeparation);

  // Label-aware declutter last: placement/refinement/compaction optimise
  // nodes and crossings, not the text boxes Aaron actually reads.
  declutterLabels(positions, nodes, links, anchorId, minSeparation);

  // Untangle last (wedge-subtree v2): whole-constellation rearrangement
  // moves Aaron proved by hand on Strapping Young Lad (43 -> 5 crossings;
  // the annealer reaches 0 on the same view). Gated inside: clean views
  // and oversized views return untouched.
  try { untangleLayout(positions, nodes, links, anchorId, minSeparation, { deadline: layoutDeadline }); } catch (e) { /* visual only */ }

  return positions;
}

/**
 * Compaction pass: pull nodes toward the centroid to tighten the layout.
 * Preserves zero crossings and minimum separation — only accepts moves that
 * don't increase crossings and don't violate minSeparation.
 * The camera auto-fits graph bounds, so this changes the visible SHAPE
 * (less empty space), not just the absolute scale.
 */
export function compactPolygon(positions, links, minSeparation) {
  const ids = [...positions.keys()];
  if (ids.length < 3) return;

  const getId = (l, key) => typeof l[key] === 'object' ? l[key].id : l[key];

  // Helper: count crossings (reuse the module's countCrossings if available)
  const countX = () => {
    let c = 0;
    for (let i = 0; i < links.length; i++) {
      for (let j = i + 1; j < links.length; j++) {
        const a1 = positions.get(getId(links[i], 'source'));
        const a2 = positions.get(getId(links[i], 'target'));
        const b1 = positions.get(getId(links[j], 'source'));
        const b2 = positions.get(getId(links[j], 'target'));
        if (!a1 || !a2 || !b1 || !b2) continue;
        // Skip if they share an endpoint
        const idsA = [getId(links[i], 'source'), getId(links[i], 'target')];
        const idsB = [getId(links[j], 'source'), getId(links[j], 'target')];
        if (idsA.some(id => idsB.includes(id))) continue;
        if (segmentsIntersect(a1, a2, b1, b2)) c++;
      }
    }
    return c;
  };

  const minDist = () => {
    let m = Infinity;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = positions.get(ids[i]), b = positions.get(ids[j]);
        m = Math.min(m, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    return m;
  };

  // Don't try to compact if there are already crossings — that's Phase 5's job
  const startCrossings = countX();
  if (startCrossings > 0) return;

  // Build neighbor map for band-aware compaction
  const neighbors = new Map();
  for (const id of ids) neighbors.set(id, []);
  for (const l of links) {
    const a = getId(l, 'source'), b = getId(l, 'target');
    if (neighbors.has(a) && neighbors.has(b)) {
      neighbors.get(a).push(b);
      neighbors.get(b).push(a);
    }
  }

  for (let iter = 0; iter < 20; iter++) {
    // Compute global centroid for a gentle bias term
    let gcx = 0, gcy = 0;
    for (const id of ids) {
      const p = positions.get(id);
      gcx += p.x; gcy += p.y;
    }
    gcx /= ids.length; gcy /= ids.length;

    let moved = false;
    for (const id of ids) {
      const p = positions.get(id);
      const nbrs = neighbors.get(id);
      if (!nbrs || nbrs.length === 0) continue;

      // Pull toward centroid of NEIGHBORS (not global centroid).
      // This keeps members near their bands while tightening the overall shape.
      // (Aaron, 2026-10-15: global pull ripped Elijah/Cameron away from their bands.)
      let nx = 0, ny = 0, valid = 0;
      for (const nid of nbrs) {
        const np = positions.get(nid);
        if (np) { nx += np.x; ny += np.y; valid++; }
      }
      if (valid === 0) continue;
      nx /= valid; ny /= valid;

      // Blend in 25% global-centroid pull so peripheral bands (e.g. Ka-Chunk
      // whose neighbors are also peripheral) still drift toward center.
      // (Aaron, 2026-10-15: Ka-Chunk too far right.)
      const bx = nx * 0.75 + gcx * 0.25;
      const by = ny * 0.75 + gcy * 0.25;

      const dx = bx - p.x, dy = by - p.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 1) continue;

      // Try moving 15% closer to neighbor-centroid
      const step = 0.15;
      const tx = p.x + dx * step, ty = p.y + dy * step;
      const ox = p.x, oy = p.y;
      p.x = tx; p.y = ty;

      // Accept only if no new crossings and no separation violation
      if (countX() === 0 && minDist() >= minSeparation * 0.95) {
        moved = true;
      } else {
        p.x = ox; p.y = oy; // revert
      }
    }
    if (!moved) break;
  }
}

/**
 * Check if two line segments intersect (interior crossing, not endpoint touch).
 */
function segmentsIntersect(p1, p2, p3, p4) {
  const d = (p4.y - p3.y) * (p2.x - p1.x) - (p4.x - p3.x) * (p2.y - p1.y);
  if (Math.abs(d) < 1e-9) return false; // Parallel
  const ua = ((p4.x - p3.x) * (p1.y - p3.y) - (p4.y - p3.y) * (p1.x - p3.x)) / d;
  const ub = ((p2.x - p1.x) * (p1.y - p3.y) - (p2.y - p1.y) * (p1.x - p3.x)) / d;
  return ua > 0.01 && ua < 0.99 && ub > 0.01 && ub < 0.99;
}

/**
 * Count edge-edge crossings in the current layout.
 */
function countCrossings(positions, links) {
  let crossings = 0;
  for (let i = 0; i < links.length; i++) {
    for (let j = i + 1; j < links.length; j++) {
      const l1 = links[i];
      const l2 = links[j];
      const a1 = typeof l1.source === 'object' ? l1.source.id : l1.source;
      const b1 = typeof l1.target === 'object' ? l1.target.id : l1.target;
      const a2 = typeof l2.source === 'object' ? l2.source.id : l2.source;
      const b2 = typeof l2.target === 'object' ? l2.target.id : l2.target;
      if (a1 === a2 || a1 === b2 || b1 === a2 || b1 === b2) continue; // Shared endpoint
      const p1 = positions.get(a1);
      const p2 = positions.get(b1);
      const p3 = positions.get(a2);
      const p4 = positions.get(b2);
      if (p1 && p2 && p3 && p4 && segmentsIntersect(p1, p2, p3, p4)) crossings++;
    }
  }
  return crossings;
}

/**
 * Refine polygon layout: enforce separation and reduce crossings.
 * 
 * Phase 1: Separation — push nodes apart if too close
 * Phase 2: Crossing reduction — try small nudges to resolve crossings
 * 
 * @param {Map} positions - Map of id -> {x, y} (mutated in place)
 * @param {Array} links - Array of {source, target}
 * @param {number} minSeparation - Minimum distance between nodes
 */
export function refinePolygon(positions, links, minSeparation, opts = {}) {
  const ids = [...positions.keys()];
  const deadline = opts.deadline || Infinity;
  const overBudget = () => Date.now() > deadline;
  // Delta crossing scoring: candidate moves touch 1-2 nodes, so only edge
  // pairs incident to a moved node can change. Full countCrossings per
  // candidate made Phase 2b O(pairs x candidates x E^2) -- 6.7s on SYL 3deg.
  const edgeList = [];
  const incidentEdges = new Map();
  for (const l of links || []) {
    const a = typeof l.source === 'object' ? l.source.id : l.source;
    const b = typeof l.target === 'object' ? l.target.id : l.target;
    if (!positions.has(a) || !positions.has(b) || a === b) continue;
    const ei = edgeList.length; edgeList.push([a, b]);
    if (!incidentEdges.has(a)) incidentEdges.set(a, []);
    if (!incidentEdges.has(b)) incidentEdges.set(b, []);
    incidentEdges.get(a).push(ei); incidentEdges.get(b).push(ei);
  }
  function crossingsTouching(movedIds) {
    const seen = new Set(); let cr = 0;
    for (const id of movedIds) {
      for (const ei of incidentEdges.get(id) || []) {
        const [a1, b1] = edgeList[ei];
        for (let ej = 0; ej < edgeList.length; ej++) {
          if (ej === ei) continue;
          const key = ei < ej ? ei * 100000 + ej : ej * 100000 + ei;
          if (seen.has(key)) continue; seen.add(key);
          const [a2, b2] = edgeList[ej];
          if (a1 === a2 || a1 === b2 || b1 === a2 || b1 === b2) continue;
          if (segmentsIntersect(positions.get(a1), positions.get(b1), positions.get(a2), positions.get(b2))) cr++;
        }
      }
    }
    return cr;
  }
  
  // Phase 1: Separation — iterate until all nodes are at least minSeparation apart
  // Or max iterations reached
  for (let iter = 0; iter < 100 && !overBudget(); iter++) {
    let moved = false;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = positions.get(ids[i]);
        const b = positions.get(ids[j]);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist < minSeparation && dist > 0.001) {
          // Push apart along the line connecting them
          const push = (minSeparation - dist) / 2;
          const ux = dx / dist;
          const uy = dy / dist;
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
          moved = true;
        } else if (dist <= 0.001) {
          // Coincident nodes: push apart in DETERMINISTIC direction.
          // Math.random() made layout non-deterministic (CH: 1-7 crossings across runs).
          // Fixed angle 0 (horizontal) ensures same input → same output.
          const angle = 0;
          const push = minSeparation / 2;
          a.x -= Math.cos(angle) * push;
          a.y -= Math.sin(angle) * push;
          b.x += Math.cos(angle) * push;
          b.y += Math.sin(angle) * push;
          moved = true;
        }
      }
    }
    if (!moved) break; // All separated
  }
  
  // Phase 2: Crossing reduction — try nudges to reduce crossings
  // Try small nudges in 8 directions for each endpoint of crossing edges
  // Use multiple nudge distances: try small first, then larger if needed
  // Also try "flip" moves: mirror shared vertices across anchor to opposite side
  // (Aaron's insight: Matt on left of anchor eliminates crossings)
  const nudgeDists = [minSeparation * 0.2, minSeparation * 0.4, minSeparation * 0.6];
  const directions = [
    { dx: 1, dy: 0 }, { dx: -1, dy: 0 }, { dx: 0, dy: 1 }, { dx: 0, dy: -1 },
    { dx: 0.707, dy: 0.707 }, { dx: -0.707, dy: 0.707 },
    { dx: 0.707, dy: -0.707 }, { dx: -0.707, dy: -0.707 },
  ];
  
  let currentCrossings = countCrossings(positions, links);
  
  // Phase 2a: Try "side flip" moves for nodes — move to opposite side of anchor
  // This helps shared vertices that are stranded on the wrong side
  // e.g., Matt between BBRU (right) and Ka-Chunk (left) should be on left
  // Instead of mirroring (too aggressive), try positions on opposite side at various distances
  const anchorId = ids[0]; // First node is anchor (placed at 0,0 initially)
  const anchorPos = positions.get(anchorId);
  const anchorX = anchorPos ? anchorPos.x : 0;
  const anchorY = anchorPos ? anchorPos.y : 0;
  for (const id of ids) {
    if (overBudget()) return;
    if (id === anchorId) continue;
    const pos = positions.get(id);
    if (!pos) continue;
    const origX = pos.x;
    const origY = pos.y;
    const touchBefore2a = crossingsTouching([id]);
    // Vector from anchor to node
    const dx = origX - anchorX;
    const dy = origY - anchorY;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) continue;
    // Try positions on opposite side: rotate 180° around anchor, at same distance
    // Also try 90° rotations and different distances
    const candidates = [];
    // Opposite side, same distance
    candidates.push({ x: anchorX - dx, y: anchorY - dy });
    // Opposite side, 0.7x distance (closer to anchor)
    candidates.push({ x: anchorX - dx * 0.7, y: anchorY - dy * 0.7 });
    // Opposite side, 1.3x distance (farther from anchor)
    candidates.push({ x: anchorX - dx * 1.3, y: anchorY - dy * 1.3 });
    // Perpendicular positions (90° rotation)
    candidates.push({ x: anchorX - dy, y: anchorY + dx });
    candidates.push({ x: anchorX + dy, y: anchorY - dx });
    
    let bestCrossings = currentCrossings;
    let bestPos = null;
    for (const cand of candidates) {
      pos.x = cand.x;
      pos.y = cand.y;
      // Check separation — allow more violation here, Phase 3 will fix it
      // We prioritize crossing reduction over strict separation in this phase
      let valid = true;
      for (const otherId of ids) {
        if (otherId === id) continue;
        const other = positions.get(otherId);
        const d = Math.hypot(pos.x - other.x, pos.y - other.y);
        if (d < minSeparation * 0.5) { // Allow up to 50% violation for crossing fix
          valid = false;
          break;
        }
      }
      if (valid) {
        const newCrossings = currentCrossings - touchBefore2a + crossingsTouching([id]);
        if (newCrossings < bestCrossings) {
          bestCrossings = newCrossings;
          bestPos = { x: cand.x, y: cand.y };
        }
      }
    }
    if (bestPos) {
      pos.x = bestPos.x;
      pos.y = bestPos.y;
      currentCrossings = bestCrossings;
    } else {
      // Revert
      pos.x = origX;
      pos.y = origY;
    }
  }
  
  // Phase 2b: Coordinated pair moves — try moving two nodes together
  // Aaron's insight: Matt left + Shane up together = 0 crossings
  // Single-node moves can't find this because moving Matt alone violates separation
  // or moving Shane alone doesn't help. Together, they make room for each other.
  if (currentCrossings > 0 && ids.length <= 45) {
    for (let i = 0; i < ids.length && currentCrossings > 0 && !overBudget(); i++) {
      for (let j = i + 1; j < ids.length && currentCrossings > 0; j++) {
        const id1 = ids[i];
        const id2 = ids[j];
        if (id1 === anchorId || id2 === anchorId) continue;
        const pos1 = positions.get(id1);
        const pos2 = positions.get(id2);
        if (!pos1 || !pos2) continue;
        const orig1X = pos1.x, orig1Y = pos1.y;
        const orig2X = pos2.x, orig2Y = pos2.y;
        const touchBefore2b = crossingsTouching([id1, id2]);
        
        // Try: move id1 to opposite side, move id2 up (north) by minSeparation
        // This is the Matt-left + Shane-up pattern
        const dx1 = orig1X - anchorX;
        const dy1 = orig1Y - anchorY;
        const candidates1 = [
          { x: anchorX - dx1, y: anchorY - dy1 }, // Opposite side
          { x: anchorX - dx1 * 0.7, y: anchorY - dy1 * 0.7 },
        ];
        const upMoves = [
          { dx: 0, dy: -minSeparation * 0.5 },
          { dx: 0, dy: -minSeparation },
          { dx: 0, dy: minSeparation * 0.5 },
          { dx: 0, dy: minSeparation },
        ];
        
        let bestPairCrossings = currentCrossings;
        let bestPair = null;
        for (const c1 of candidates1) {
          for (const up of upMoves) {
            pos1.x = c1.x;
            pos1.y = c1.y;
            pos2.x = orig2X + up.dx;
            pos2.y = orig2Y + up.dy;
            // Check separation for both nodes (allow 50% violation)
            let valid = true;
            for (const otherId of ids) {
              if (otherId === id1 || otherId === id2) continue;
              const other = positions.get(otherId);
              const d1 = Math.hypot(pos1.x - other.x, pos1.y - other.y);
              const d2 = Math.hypot(pos2.x - other.x, pos2.y - other.y);
              if (d1 < minSeparation * 0.5 || d2 < minSeparation * 0.5) {
                valid = false;
                break;
              }
            }
            // Also check distance between the pair
            const pairDist = Math.hypot(pos1.x - pos2.x, pos1.y - pos2.y);
            if (pairDist < minSeparation * 0.5) valid = false;
            
            if (valid) {
              const newCrossings = currentCrossings - touchBefore2b + crossingsTouching([id1, id2]);
              if (newCrossings < bestPairCrossings) {
                bestPairCrossings = newCrossings;
                bestPair = { x1: c1.x, y1: c1.y, x2: orig2X + up.dx, y2: orig2Y + up.dy };
              }
            }
          }
        }
        if (bestPair) {
          pos1.x = bestPair.x1;
          pos1.y = bestPair.y1;
          pos2.x = bestPair.x2;
          pos2.y = bestPair.y2;
          currentCrossings = bestPairCrossings;
        } else {
          pos1.x = orig1X;
          pos1.y = orig1Y;
          pos2.x = orig2X;
          pos2.y = orig2Y;
        }
      }
    }
  }
  
  for (let iter = 0; iter < 50 && currentCrossings > 0 && !overBudget(); iter++) {
    let improved = false;
    // Try nudging each node
    for (const id of ids) {
      const pos = positions.get(id);
      const origX = pos.x;
      const origY = pos.y;
      const touchBeforeNudge = crossingsTouching([id]);

      // Try each nudge distance
      for (const nudgeDist of nudgeDists) {
        for (const dir of directions) {
          pos.x = origX + dir.dx * nudgeDist;
          pos.y = origY + dir.dy * nudgeDist;
          
          // Check if this nudge is valid (no separation violation)
          let valid = true;
          for (const otherId of ids) {
            if (otherId === id) continue;
            const other = positions.get(otherId);
            const d = Math.hypot(pos.x - other.x, pos.y - other.y);
            if (d < minSeparation * 0.9) { // Stricter: allow only 10% violation during crossing fix
              valid = false;
              break;
            }
          }
          
          if (valid) {
            const newCrossings = currentCrossings - touchBeforeNudge + crossingsTouching([id]);
            if (newCrossings < currentCrossings) {
              currentCrossings = newCrossings;
              improved = true;
              break; // Keep this nudge, move to next node
            }
          }
          
          // Revert
          pos.x = origX;
          pos.y = origY;
        }
        if (improved) break; // Found good nudge at this distance
      }
      if (improved) break; // Restart from top after improvement
    }
    
    if (!improved) break; // No improvement found
  }
  
  // Phase 3: Final separation pass — ensure min distance after crossing fixes
  // FIX 2: Balance separation vs crossings with a combined score.
  // Previously: revert if crossings increase (prioritize crossings over separation).
  // This left severe separation violations (e.g., Krist/Dave at 15.9 vs target 30).
  //
  // New logic: Use a weighted score that balances both.
  // Score = crossings * 100 + (separation violations * 50) + (total violation distance)
  // Accept a move if it reduces total score, even if crossings increase by 1
  // but violations decrease significantly.
  // A severe violation (< 0.6 * minSeparation) is worth +1 crossing to fix.
  let finalCrossings = countCrossings(positions, links);
  
  // Helper: count separation violations and total violation distance
  function separationStats(positions, minSep) {
    let violations = 0;
    let totalViolation = 0;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = positions.get(ids[i]);
        const b = positions.get(ids[j]);
        const d = Math.hypot(b.x - a.x, b.y - a.y);
        if (d < minSep) {
          violations++;
          totalViolation += (minSep - d);
        }
      }
    }
    return { violations, totalViolation };
  }
  
  function combinedScore(crossings, stats) {
    // Crossings weighted at 300 — best tradeoff found.
    // Weight 100: Nirvana 2 crossings, 16.5 minDist, 1 violation
    // Weight 300: Nirvana 2 crossings, 25.2 minDist, 2 violations (BEST)
    // Weight 1000: Nirvana 4 crossings, 9.6 minDist, 4 violations (WORST - too conservative)
    // Weight 300 gives best separation while keeping crossings at 2.
    return crossings * 300 + stats.violations * 50 + stats.totalViolation;
  }
  
  let currentStats = separationStats(positions, minSeparation);
  let currentScore = combinedScore(finalCrossings, currentStats);
  
  for (let iter = 0; iter < 100 && !overBudget(); iter++) {
    let moved = false;
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = positions.get(ids[i]);
        const b = positions.get(ids[j]);
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const dist = Math.hypot(dx, dy);
        if (dist < minSeparation && dist > 0.001) {
          // Try pushing apart
          const push = (minSeparation - dist) / 2;
          const ux = dx / dist;
          const uy = dy / dist;
          const origAx = a.x, origAy = a.y, origBx = b.x, origBy = b.y;
          const touchBefore3 = crossingsTouching([ids[i], ids[j]]);
          a.x -= ux * push;
          a.y -= uy * push;
          b.x += ux * push;
          b.y += uy * push;
          const newCrossings = finalCrossings - touchBefore3 + crossingsTouching([ids[i], ids[j]]);
          const newStats = separationStats(positions, minSeparation);
          const newScore = combinedScore(newCrossings, newStats);
          
          if (newScore < currentScore) {
            // Accept: total score improved (even if crossings increased by 1)
            finalCrossings = newCrossings;
            currentStats = newStats;
            currentScore = newScore;
            moved = true;
          } else {
            // Revert: this push made overall score worse
            a.x = origAx; a.y = origAy;
            b.x = origBx; b.y = origBy;
          }
        }
      }
    }
    if (!moved) break;
  }
  
  // Phase 4: Final crossing reduction — after separation pass
  // Separation may have introduced new crossings. Run a final crossing-reduction
  // pass to clean them up, but only accept moves that don't violate separation
  // by more than 10% (to avoid undoing the separation work).
  let phase4Crossings = countCrossings(positions, links);
  for (let iter = 0; iter < 30 && phase4Crossings > 0 && !overBudget(); iter++) {
    let improved = false;
    for (const id of ids) {
      const pos = positions.get(id);
      const origX = pos.x;
      const origY = pos.y;
      const touchBefore4 = crossingsTouching([id]);
      for (const nudgeDist of [minSeparation * 0.2, minSeparation * 0.4]) {
        for (const dir of [
          { dx: 1, dy: 0 }, { dx: -1, dy: 0 }, { dx: 0, dy: 1 }, { dx: 0, dy: -1 },
          { dx: 0.707, dy: 0.707 }, { dx: -0.707, dy: 0.707 },
          { dx: 0.707, dy: -0.707 }, { dx: -0.707, dy: -0.707 },
        ]) {
          pos.x = origX + dir.dx * nudgeDist;
          pos.y = origY + dir.dy * nudgeDist;
          // Check separation (allow 10% violation)
          let valid = true;
          for (const otherId of ids) {
            if (otherId === id) continue;
            const other = positions.get(otherId);
            const d = Math.hypot(pos.x - other.x, pos.y - other.y);
            if (d < minSeparation * 0.9) {
              valid = false;
              break;
            }
          }
          if (valid) {
            const newCrossings = phase4Crossings - touchBefore4 + crossingsTouching([id]);
            if (newCrossings < phase4Crossings) {
              phase4Crossings = newCrossings;
              improved = true;
              break;
            }
          }
          pos.x = origX;
          pos.y = origY;
        }
        if (improved) break;
      }
      if (improved) break;
    }
    if (!improved) break;
  }

  // Phase 5: Exhaustive grid search for nodes stuck in remaining crossings
  // OR separation violations. Phases 1-4 are greedy/local and can get stuck
  // in local minima. If crossings remain OR nodes are closer than minSeparation
  // (which would trigger the collision pass and risk new crossings),
  // grid-search each involved node's position space.
  // (Proven: Home 2° has a valid 0-crossing position at Matt=(160,0) that
  // greedy never finds. Aaron's manual drags confirm zero is achievable.)
  //
  // PERFORMANCE GUARD: Grid search is O(candidates × grid_cells × score_cost).
  // On large views (3°+ with 40+ nodes) this freezes the page. Skip Phase 5
  // when the node count exceeds the threshold — Phases 1-4 still run.
  const PHASE5_MAX_NODES = 35;
  let phase5Crossings = countCrossings(positions, links);
  // Check separation violations too
  let minDist5 = Infinity;
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      const a = positions.get(ids[i]), b = positions.get(ids[j]);
      minDist5 = Math.min(minDist5, Math.hypot(a.x - b.x, a.y - b.y));
    }
  }
  if ((phase5Crossings > 0 || minDist5 < minSeparation) && ids.length <= PHASE5_MAX_NODES) {
    // Find nodes involved in crossings OR separation violations
    const involved = new Set();
    const si = (p1, p2, p3, p4) => {
      const d = (p4.y - p3.y) * (p2.x - p1.x) - (p4.x - p3.x) * (p2.y - p1.y);
      if (Math.abs(d) < 1e-9) return false;
      const ua = ((p4.x - p3.x) * (p1.y - p3.y) - (p4.y - p3.y) * (p1.x - p3.x)) / d;
      const ub = ((p2.x - p1.x) * (p1.y - p3.y) - (p2.y - p1.y) * (p1.x - p3.x)) / d;
      return ua > 0.01 && ua < 0.99 && ub > 0.01 && ub < 0.99;
    };
    for (let i = 0; i < links.length; i++) {
      for (let j = i + 1; j < links.length; j++) {
        const l1 = links[i], l2 = links[j];
        const a1 = typeof l1.source === 'object' ? l1.source.id : l1.source;
        const b1 = typeof l1.target === 'object' ? l1.target.id : l1.target;
        const a2 = typeof l2.source === 'object' ? l2.source.id : l2.source;
        const b2 = typeof l2.target === 'object' ? l2.target.id : l2.target;
        if (a1 === a2 || a1 === b2 || b1 === a2 || b1 === b2) continue;
        const p1 = positions.get(a1), p2 = positions.get(b1);
        const p3 = positions.get(a2), p4 = positions.get(b2);
        if (p1 && p2 && p3 && p4 && si(p1, p2, p3, p4)) {
          involved.add(a1); involved.add(b1); involved.add(a2); involved.add(b2);
        }
      }
    }
    // Also add nodes in separation violation
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const a = positions.get(ids[i]), b = positions.get(ids[j]);
        if (Math.hypot(a.x - b.x, a.y - b.y) < minSeparation) {
          involved.add(ids[i]); involved.add(ids[j]);
        }
      }
    }
    // Only move non-anchor person nodes (bands and anchor stay fixed)
    // Note: nodeMap not in scope here; use positions order — anchor is ids[0]
    const anchorId5 = ids[0];
    // We need node types; reconstruct from links: bands appear as polygon centers.
    // Simpler: skip ids[0] (anchor) and try others; bands will naturally be
    // rejected if moving them doesn't help (their edges are structural).
    // To be safe, only try person nodes: detect via links (persons have degree
    // patterns, but we can't know type here). Instead, try all non-anchor and
    // let the crossing count decide.
    const candidates = [...involved].filter(id => id !== anchorId5).sort();
    // Bounding box of current layout, expanded
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const id of ids) {
      const p = positions.get(id);
      minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
      minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y);
    }
    const pad = minSeparation * 2;
    minX -= pad; maxX += pad; minY -= pad; maxY += pad;
    const step = minSeparation * 0.35; // ~49px fine grid (v2.1: coarser grid couldn't separate overlapping nodes)
    // Combined score: crossings dominate, but separation violations count too.
    // This lets Phase 5 fix separation (to make collision a no-op) without
    // introducing crossings.
    const scoreOf = () => {
      const c = countCrossings(positions, links);
      let v = 0;
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = positions.get(ids[i]), b = positions.get(ids[j]);
          if (Math.hypot(a.x - b.x, a.y - b.y) < minSeparation) v++;
        }
      }
      // DRAFTING RULE (v4, Aaron): dimension lines stay outside the part.
      // Penalize edges passing too close to nodes they don't connect to.
      // This routes long edges around clusters instead of through them.
      let clearance = 0;
      const clearanceDist = minSeparation * 0.5;
      for (const link of links) {
        const aId = typeof link.source === 'object' ? link.source.id : link.source;
        const bId = typeof link.target === 'object' ? link.target.id : link.target;
        const p1 = positions.get(aId), p2 = positions.get(bId);
        if (!p1 || !p2) continue;
        for (const nid of ids) {
          if (nid === aId || nid === bId) continue;
          const np = positions.get(nid);
          // Distance from point to segment
          const dx = p2.x - p1.x, dy = p2.y - p1.y;
          const lenSq = dx * dx + dy * dy;
          if (lenSq < 1e-9) continue;
          let t = ((np.x - p1.x) * dx + (np.y - p1.y) * dy) / lenSq;
          t = Math.max(0, Math.min(1, t));
          const projX = p1.x + t * dx, projY = p1.y + t * dy;
          const dist = Math.hypot(np.x - projX, np.y - projY);
          if (dist < clearanceDist) clearance++;
        }
      }
      return c * 1000 + v * 10 + clearance;
    };
    // Iterate until convergence: fixing one crossing may create another.
    // Recompute involved set each iteration to catch new crossings.
    for (let p5iter = 0; p5iter < 5 && !overBudget(); p5iter++) {
      const iterScore = scoreOf();
      if (iterScore === 0) break;
      let iterImproved = false;
      // Recompute involved for this iteration
      const involvedIter = new Set();
      for (let i = 0; i < links.length; i++) {
        for (let j = i + 1; j < links.length; j++) {
          const l1 = links[i], l2 = links[j];
          const a1 = typeof l1.source === 'object' ? l1.source.id : l1.source;
          const b1 = typeof l1.target === 'object' ? l1.target.id : l1.target;
          const a2 = typeof l2.source === 'object' ? l2.source.id : l2.source;
          const b2 = typeof l2.target === 'object' ? l2.target.id : l2.target;
          if (a1 === a2 || a1 === b2 || b1 === a2 || b1 === b2) continue;
          const p1 = positions.get(a1), p2 = positions.get(b1);
          const p3 = positions.get(a2), p4 = positions.get(b2);
          if (p1 && p2 && p3 && p4 && si(p1, p2, p3, p4)) {
            involvedIter.add(a1); involvedIter.add(b1); involvedIter.add(a2); involvedIter.add(b2);
          }
        }
      }
      for (let i = 0; i < ids.length; i++) {
        for (let j = i + 1; j < ids.length; j++) {
          const a = positions.get(ids[i]), b = positions.get(ids[j]);
          if (Math.hypot(a.x - b.x, a.y - b.y) < minSeparation) {
            involvedIter.add(ids[i]); involvedIter.add(ids[j]);
          }
        }
      }
      const candidatesIter = [...involvedIter].filter(id => id !== anchorId5).sort();
      for (const id of candidatesIter) {
        if (overBudget()) break;
        const pos = positions.get(id);
        const origX = pos.x, origY = pos.y;
        let bestX = origX, bestY = origY, bestS = scoreOf();
        if (bestS === 0) continue;
        for (let gx = minX; gx <= maxX && !overBudget(); gx += step) {
          for (let gy = minY; gy <= maxY; gy += step) {
            pos.x = gx; pos.y = gy;
            const s = scoreOf();
            if (s < bestS) {
              bestS = s; bestX = gx; bestY = gy;
              if (s === 0) break;
            }
          }
          if (bestS === 0) break;
        }
        if (bestX !== origX || bestY !== origY) iterImproved = true;
        pos.x = bestX; pos.y = bestY;
      }
      phase5Crossings = countCrossings(positions, links);
      if (!iterImproved) break;
    }
    // Fallback: if still stuck with violations, try FAR placement.
    // Grid search is bounded; some nodes (e.g., overlapping bands sharing
    // neighbors) need to go far outside to untangle. (Aaron's principle:
    // the spanning member goes far so others can nest inside.)
    let finalScore = scoreOf();
    if (finalScore > 0 && finalScore < 1000) {
      // Only violations remain (no crossings). Try far positions.
      const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
      const farDist = Math.max(maxX - minX, maxY - minY) * 1.5 + minSeparation * 3;
      const stuck = [...involved].filter(id => id !== anchorId5).sort();
      for (const id of stuck) {
        if (scoreOf() === 0) break;
        const pos = positions.get(id);
        const origX = pos.x, origY = pos.y;
        let bestX = origX, bestY = origY, bestS = scoreOf();
        for (let angle = 0; angle < Math.PI * 2; angle += Math.PI / 8) {
          const fx = cx + Math.cos(angle) * farDist;
          const fy = cy + Math.sin(angle) * farDist;
          pos.x = fx; pos.y = fy;
          const s = scoreOf();
          if (s < bestS) {
            bestS = s; bestX = fx; bestY = fy;
            if (s === 0) break;
          }
        }
        pos.x = bestX; pos.y = bestY;
      }
    }
  }
}
