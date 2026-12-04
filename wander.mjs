// Wander — a session trail of the bands you visited in the graph,
// turned into a listen list.
//
// Cole's idea (2026-12-02): wander band to band, then one button turns
// the bands you visited into a playlist. Aaron's refinement: not all
// bands are on Spotify — "we don't have x but we have y" — so each row
// carries the best listen link we have, and the substitution is labelled
// honestly instead of hidden.
//
// How it hooks in (no sigma-explorer changes):
//   - Every band you touch joins the trail (Model 2, Aaron 2026-12-03):
//     travels arrive as `rbft:sigma-travel` (anchorId) on every travel
//     path, and `rbft:sigma-select` fires on every deliberate tap with
//     the node type — so travelling to a band AND tapping one in place
//     (including bands revealed by expanding a constellation) both
//     count. Person/member taps and anchors are skipped. Bands you
//     don't want can be deleted from the panel later.
//   - Listen links reuse the band card's own data: the page hook
//     `window.RBFT_BAND_LINKS_FOR` (bandLinksForNode) when it has the
//     band, else the same /api/graph-card fetch the card bridge makes.
//     No new endpoint, nothing stored server-side — the trail lives in
//     this module for the session, and shared links carry plain band
//     names in the URL (`?wander=Name1|Name2`).
//   - The pill — a UFO icon (no circle, silver like the snowflake
//     brand mark) plus the trail count (Aaron, 2026-12-03: an icon
//     takes way less space than text) — is inserted INSIDE the sigma
//     hero's search pill once the
//     explorer boots, right of the burger, so the magnifier stays
//     immediately after the typed text. In SVG-renderer mode there is
//     no sigma hero and no travel events, so Wander stays off.
//   - The trail records automatically from the first travel — no tap
//     needed to start. The explanation rides on the page's own
//     first-visit guide (#graph-howto-popover) as two of its direction
//     lines — one card, not a separate sequenced card (Aaron,
//     2026-12-03) — so it inherits that card's seen behaviour.
//
// The pure helpers at the top are unit-tested (tests/wander.test.mjs);
// the DOM wiring below only runs in a browser.

// ---------------------------------------------------------------------------
// Pure helpers (tested)
// ---------------------------------------------------------------------------

// Listen-link priority, Aaron's order (2026-12-02). First platform with a
// stored URL wins; the row label says when Spotify is the missing one.
export const WANDER_LISTEN_PRIORITY = ['spotify', 'youtube', 'apple_music', 'bandcamp'];

export const WANDER_PLATFORM_LABELS = {
  spotify: 'Spotify',
  youtube: 'YouTube',
  apple_music: 'Apple Music',
  bandcamp: 'Bandcamp',
};

// Hard cap so a marathon session can't grow an unshareable URL.
export const WANDER_TRAIL_MAX = 50;

// Picks the best listen link from a band's { platform: url } map.
// Returns { platform, url } or null when the band has no listen badge.
export function pickListenLink(links) {
  if (!links || typeof links !== 'object') return null;
  for (const platform of WANDER_LISTEN_PRIORITY) {
    const url = links[platform];
    if (typeof url === 'string' && url.trim()) {
      return { platform, url: url.trim() };
    }
  }
  return null;
}

// The row's listen label. Copy is pinned by tests so it can't drift:
// Spotify present reads plain; a substitution names what we DO have;
// no listen badge at all says so.
export function wanderListenLabel(pick) {
  if (!pick) return 'No streaming link yet';
  const label = WANDER_PLATFORM_LABELS[pick.platform] || pick.platform;
  if (pick.platform === 'spotify') return `Listen on ${label}`;
  return `No Spotify — here's their ${label}`;
}

// Adds a band to the trail. Dedupes by id (falling back to name) and
// keeps first-visit order — revisiting a band doesn't move it. Returns a
// new array; the input is not mutated.
export function addToTrail(trail, entry) {
  const list = Array.isArray(trail) ? trail.slice() : [];
  if (!entry || (!entry.id && !entry.name)) return list;
  const key = entry.id || entry.name;
  if (list.some(item => (item.id || item.name) === key)) return list;
  if (list.length >= WANDER_TRAIL_MAX) return list;
  list.push({
    id: entry.id || entry.name,
    name: entry.name || entry.id,
    uuid: entry.uuid || null,
  });
  return list;
}

export function removeFromTrail(trail, key) {
  const list = Array.isArray(trail) ? trail : [];
  return list.filter(item => (item.id || item.name) !== key);
}

// A graph node row is a band only when its type says so — person/member
// nodes never join the trail.
export function isBandNode(node) {
  return !!node && node.type === 'band';
}

// Model 2 (Aaron, 2026-12-03): a band tap joins the trail whether or
// not it followed a travel — tapping a band in an expanded view is
// how you collect bands you've never heard of to check out later.
// `rbft:sigma-select` detail carries { id, type }; returns the band id
// to record, or null for person/member taps and malformed details.
export function wanderBandFromSelect(detail) {
  if (!detail || !detail.id) return null;
  return detail.type === 'band' ? detail.id : null;
}

// Shared-link format: ?wander=Name1|Name2 — plain band names (the
// graph-card name fallback resolves them; city-suffixed display ids
// would 404 there). Each name is percent-encoded so names containing
// "|" or "&" survive the round trip.
export function buildWanderShareUrl(origin, pathname, names) {
  const base = `${origin || ''}${pathname || '/graph/'}`;
  const list = (Array.isArray(names) ? names : []).filter(n => typeof n === 'string' && n.trim());
  if (!list.length) return base;
  return `${base}?wander=${list.map(n => encodeURIComponent(n.trim())).join('|')}`;
}

export function parseWanderParam(search) {
  // Deliberately NOT URLSearchParams: it percent-decodes the whole value
  // up front, which would turn an encoded "|" inside a band name back
  // into a separator before the split. Split the RAW value on literal
  // "|", then decode each name.
  try {
    const query = String(search || '').replace(/^\?/, '');
    for (const pair of query.split('&')) {
      const eq = pair.indexOf('=');
      if (eq === -1 || pair.slice(0, eq) !== 'wander') continue;
      const raw = pair.slice(eq + 1);
      if (!raw) return [];
      return raw
        .split('|')
        .map(part => {
          try { return decodeURIComponent(part).trim(); } catch (e) { return part.trim(); }
        })
        .filter(Boolean)
        .slice(0, WANDER_TRAIL_MAX);
    }
    return [];
  } catch (e) {
    return [];
  }
}

// Wander directions ride on the page's own first-visit guide
// (#graph-howto-popover) as two of its direction lines — one card, not
// a separate sequenced card (Aaron, 2026-12-03). The lines are appended
// to the card's list when Wander activates, so they inherit the card's
// styling and its existing seen behaviour (shows on arrival until
// "Don't show this again"; reopenable from the footer link). Copy is
// pinned by tests. Two lines (Aaron, 2026-12-04 finalize): the pill has
// no visible text — it is the saucer with a count in the disc — so the
// directions name what the user sees, and state that recording is
// already on (no start button, no account).
export const WANDER_HOWTO_COPY = [
  'Your wander is already recording. Every band you tap or travel to joins the saucer up top — the number is your count.',
  "When you're done exploring, tap the saucer. You'll get your bands in order, each with a listen link. No account needed.",
];

// ---------------------------------------------------------------------------
// Browser wiring
// ---------------------------------------------------------------------------

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  initWander();
}

function initWander() {
  let trail = [];
  const linksCache = new Map(); // trail key -> { platform: url } | null (null = fetch failed)
  let pillEl = null;
  let panelEl = null;
  let backdropEl = null;
  let pendingAnchor = null; // anchorId from the latest travel event
  let pendingTimer = null;
  let panelOpen = false;
  let seededFromLink = false;

  // --- node lookup ---------------------------------------------------------
  // The page master (local mode, or governor's view-local master) and the
  // sigma module's current view both carry node rows keyed by display id.
  function lookupNode(id) {
    if (!id) return null;
    const pools = [];
    try {
      const master = window.RBFT_MASTER_GRAPH;
      if (master && Array.isArray(master.nodes)) pools.push(master.nodes);
    } catch (e) {}
    try {
      const view = window.RBFT_SIGMA && window.RBFT_SIGMA.state && window.RBFT_SIGMA.state.view;
      if (view && Array.isArray(view.nodes)) pools.push(view.nodes);
    } catch (e) {}
    for (const pool of pools) {
      const hit = pool.find(n => n && (n.id === id || n.name === id));
      if (hit) return hit;
    }
    return null;
  }

  function recordBand(id, node) {
    const found = node || lookupNode(id);
    const entry = {
      id,
      name: (found && (found.name || found.id)) || id,
      uuid: (found && found.uuid) || null,
    };
    const next = addToTrail(trail, entry);
    if (next.length !== trail.length) {
      trail = next;
      renderPill();
      if (panelOpen) renderPanelRows();
    }
  }

  // Records the pending travel anchor when a lookup can prove it's a band.
  // Returns true when recorded (or when the anchor is provably a person).
  function tryRecordPending() {
    if (!pendingAnchor) return true;
    const node = lookupNode(pendingAnchor);
    if (!node) return false;
    if (isBandNode(node)) recordBand(pendingAnchor, node);
    pendingAnchor = null;
    return true;
  }

  // --- trail capture -------------------------------------------------------
  // Every travel path dispatches rbft:sigma-travel, then highlightFrom
  // dispatches rbft:sigma-select with the node type. The reset path
  // dispatches travel with NO following select, so a lookup (immediate +
  // one delayed retry for the async governor go-home) covers that case.
  // Model 2 (Aaron, 2026-12-03): a band select records the band even
  // when no travel preceded it — tapping a band in an expanded view
  // collects it for the playlist. Person selects never record.
  window.addEventListener('rbft:sigma-travel', (event) => {
    const anchorId = event && event.detail && event.detail.anchorId;
    if (!anchorId) return;
    pendingAnchor = anchorId;
    if (pendingTimer) window.clearTimeout(pendingTimer);
    if (!tryRecordPending()) {
      pendingTimer = window.setTimeout(() => { tryRecordPending(); pendingAnchor = null; }, 1600);
    }
    // Travelling retires the panel: the view it described just changed.
    if (panelOpen) closePanel();
  });

  window.addEventListener('rbft:sigma-select', (event) => {
    const detail = event && event.detail;
    const bandId = wanderBandFromSelect(detail);
    if (bandId) recordBand(bandId);
    // A select matching the pending travel anchor retires the pending
    // lookup (the band is recorded above; a person anchor resolves to
    // "not a band" and is dropped). A select for any other node leaves
    // the pending travel alone — its lookup/retry still runs.
    if (pendingAnchor && detail && detail.id === pendingAnchor) {
      pendingAnchor = null;
      if (pendingTimer) window.clearTimeout(pendingTimer);
    }
  });

  // Landing anchor: the band you open on is wander stop #1. Governor
  // announces it via rbft:governor-view-ready, but at dispatch time the
  // controller's state.view may not carry the nodes yet (the view is
  // applied right after), so both paths funnel into one retrying seed:
  // poll until the anchor resolves to a band node, then stop. A person
  // landing anchor (e.g. a ?member= link) resolves too — and is skipped.
  let landingSeeded = false;
  function trySeedLanding(anchorId) {
    if (landingSeeded || !anchorId) return false;
    const node = lookupNode(anchorId);
    if (!node) return false;
    landingSeeded = true;
    if (isBandNode(node)) recordBand(anchorId, node);
    return true;
  }
  window.addEventListener('rbft:governor-view-ready', (event) => {
    const anchor = event && event.detail && event.detail.anchor;
    if (anchor) trySeedLanding(anchor);
  });
  (function seedLandingAnchor(attemptsLeft) {
    if (landingSeeded) return;
    const state = window.RBFT_SIGMA && window.RBFT_SIGMA.state;
    const anchorId = state && state.anchorId;
    if (anchorId && trySeedLanding(anchorId)) return;
    if (attemptsLeft > 0) {
      window.setTimeout(() => seedLandingAnchor(attemptsLeft - 1), 500);
    }
  })(30);

  // Shared link: seed the trail from ?wander= and open the panel so the
  // recipient sees the list they were sent.
  const sharedNames = parseWanderParam(window.location.search);
  if (sharedNames.length) {
    seededFromLink = true;
    for (const name of sharedNames) {
      trail = addToTrail(trail, { id: name, name });
    }
  }

  // --- pill ----------------------------------------------------------------
  // The pill lives INSIDE the search pill itself (the form IS the
  // pill), as its last zone, right of the burger (Aaron, 2026-12-03:
  // v4 landed it outside the search pill — "SO close"). The form's
  // other zones are untouched, so the magnifier stays immediately
  // after the typed text. The button is the saucer with the trail
  // count INSIDE its disc (Aaron's own artwork, 2026-12-03: wide flat
  // saucer, dome on top, the number centered in the disc below the
  // dome). The UFO itself: Aaron, 2026-12-03: "we are traveling the
  // stars" — dome + disc, no surrounding circle, silver like the
  // snowflake brand mark (the .wander-pill-icon color in the page CSS
  // matches .sigma-brand-mark's #e8eef6).
  // The saucer is Aaron's OWN Corel vector, dropped in verbatim
  // (2026-12-03: "no redraw") — his path, his proportions, his line
  // weight (stroke-width 10 in his units, 0.64x his snowflake's
  // 15.62), viewBox cropped to the saucer's bounding box in his
  // original units (disc 537.12 wide = 1.258x his bar's 426.86
  // height). The page CSS sizes it at that same proportion of the
  // live bar. The count is an SVG <text> in the disc (class
  // wander-pill-count, so renderPill() finds it the same way it
  // found the old span), centered at the disc's optical center in
  // his units; his disc is wide enough for 1-, 2- and 3-digit
  // counts at that size. The count's y is the alphabetic baseline
  // anchor: y=1024 is where Aaron drew the digit's ink center (the
  // disc's optical center, ~10 units above its geometric center
  // 1034), and dy="0.375em" drops the baseline by half the cap
  // height so the INK centers there on any font. (v10 used
  // dominant-baseline="central", whose landing spot drifts with
  // each font's x-height — on Aaron's phone the digit read low,
  // 2026-12-03. Alphabetic + dy is font-robust: cap heights run
  // 0.71-0.75em across sans fonts, so the ink center holds within
  // ~2 units of 1024 everywhere.)
  // The how-to card names it for sighted users; the aria-label
  // carries the name for everyone else.
  const WANDER_PILL_ICON = '<svg class="wander-pill-icon" viewBox="4593.63 844.52 549.12 278.6" fill="none" stroke="currentColor" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4984.13 950.94c108.41,12.91 185.54,41.54 138.58,78.65 -35.98,28.43 -102.06,22.77 -129.94,46.64 -51.59,44.19 -147.19,51.56 -208.78,26.95 -23.61,-9.44 -40.37,-32.48 -56.69,-37.5 -35.76,-11 -113.39,-12.29 -127.67,-56.98 10.41,-33.04 73.64,-52.26 153.28,-60.5 8.89,-45.48 73.54,-96.8 111.53,-97.67 34.04,-0.77 103.14,40.95 119.67,100.39z"/><text class="wander-pill-count" x="4868" y="1024" dy="0.375em" text-anchor="middle" font-size="97" fill="currentColor" stroke="none"></text></svg>';

  function renderPill() {
    if (!pillEl) return;
    const count = pillEl.querySelector('.wander-pill-count');
    if (count) count.textContent = `${trail.length}`;
  }

  function insertPill(form) {
    if (pillEl || !form) return;
    pillEl = document.createElement('button');
    // type="button" is load-bearing now that the pill lives inside
    // the search form: a bare <button> in a form defaults to submit,
    // and tapping Wander must never run a search.
    pillEl.type = 'button';
    pillEl.className = 'wander-pill';
    pillEl.id = 'wander-pill';
    pillEl.setAttribute('aria-label', 'Your wander');
    pillEl.setAttribute('aria-haspopup', 'dialog');
    pillEl.setAttribute('aria-expanded', 'false');
    pillEl.setAttribute('aria-controls', 'wander-panel');
    pillEl.innerHTML = WANDER_PILL_ICON;
    pillEl.addEventListener('click', () => {
      if (panelOpen) closePanel(); else openPanel();
    });
    // Last zone of the pill, right of the burger. The suggestion
    // dropdown is absolutely positioned, so it doesn't care that the
    // pill now sits before it in the form's child order.
    const burger = form.querySelector('.sigma-menu-toggle');
    if (burger) burger.after(pillEl); else form.appendChild(pillEl);
    renderPill();
    addHowtoDirection();
    if (seededFromLink) openPanel();
  }

  function watchForHero() {
    const form = document.querySelector('.sigma-prompt form');
    if (form) { insertPill(form); return; }
    const observer = new MutationObserver(() => {
      const found = document.querySelector('.sigma-prompt form');
      if (found) {
        observer.disconnect();
        insertPill(found);
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    // SVG-renderer mode never builds a sigma hero; stop watching after a
    // generous window so the observer doesn't live forever.
    window.setTimeout(() => observer.disconnect(), 30000);
  }

  // --- directions on the how-to card ---------------------------------------
  // Two more lines in the page's own first-visit guide, styled by the
  // card itself. Added only when Wander activates (sigma mode), so the
  // SVG renderer never describes a pill it doesn't have. The card's
  // seen behaviour is the page's own — nothing Wander-specific to store.
  function addHowtoDirection() {
    const list = document.querySelector('#graph-howto-popover .graph-howto-card ul');
    if (!list || list.querySelector('.wander-howto-item')) return;
    for (const line of WANDER_HOWTO_COPY) {
      const item = document.createElement('li');
      item.className = 'wander-howto-item';
      item.textContent = line;
      list.appendChild(item);
    }
  }

  // --- panel ---------------------------------------------------------------
  function ensurePanel() {
    if (panelEl) return;
    backdropEl = document.createElement('div');
    backdropEl.className = 'wander-backdrop';
    backdropEl.hidden = true;
    backdropEl.addEventListener('click', closePanel);
    document.body.appendChild(backdropEl);

    panelEl = document.createElement('div');
    panelEl.className = 'wander-panel';
    panelEl.id = 'wander-panel';
    panelEl.setAttribute('role', 'dialog');
    panelEl.setAttribute('aria-modal', 'false');
    panelEl.setAttribute('aria-label', 'Your wander');
    panelEl.hidden = true;
    panelEl.innerHTML = `
      <button class="wander-panel-close" type="button" aria-label="Close your wander">&times;</button>
      <div class="wander-panel-title">Your wander</div>
      <p class="wander-panel-copy">The bands you visited, in the order you visited them. Tap a name to go back to it. Tap Listen to hear that band. Tap × to remove one.</p>
      <p class="wander-panel-copy">Listen opens the band's page on that service. Work down the list top to bottom.</p>
      <div class="wander-rows" id="wander-rows"></div>
      <div class="wander-panel-footer">
        <label class="wander-share-label" for="wander-share-url">Send this wander to someone</label>
        <div class="wander-share-row">
          <input id="wander-share-url" type="text" readonly />
          <button class="wander-copy-btn" type="button" id="wander-copy-btn">Copy link</button>
        </div>
        <div class="wander-panel-actions">
          <button class="wander-clear-btn" type="button" id="wander-clear-btn">Clear list</button>
          <span class="wander-feedback" id="wander-feedback" aria-live="polite"></span>
        </div>
      </div>`;
    document.body.appendChild(panelEl);

    panelEl.querySelector('.wander-panel-close').addEventListener('click', closePanel);
    panelEl.querySelector('#wander-copy-btn').addEventListener('click', copyShareLink);
    panelEl.querySelector('#wander-clear-btn').addEventListener('click', () => {
      trail = [];
      renderPill();
      renderPanelRows();
      setFeedback('List cleared.');
    });
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && panelOpen) closePanel();
    });
  }

  function setFeedback(text) {
    const el = panelEl && panelEl.querySelector('#wander-feedback');
    if (el) el.textContent = text;
  }

  function shareUrl() {
    return buildWanderShareUrl(
      window.location.origin,
      window.location.pathname,
      trail.map(item => item.name)
    );
  }

  async function copyShareLink() {
    const url = shareUrl();
    const input = panelEl.querySelector('#wander-share-url');
    if (input) input.value = url;
    try {
      await navigator.clipboard.writeText(url);
      setFeedback('Link copied — send it to someone.');
    } catch (e) {
      if (input) {
        input.focus();
        input.select();
        try { document.execCommand('copy'); setFeedback('Link copied — send it to someone.'); }
        catch (err) { setFeedback('Copy the link above.'); }
      }
    }
  }

  function openPanel() {
    ensurePanel();
    panelOpen = true;
    backdropEl.hidden = false;
    panelEl.hidden = false;
    if (pillEl) pillEl.setAttribute('aria-expanded', 'true');
    renderPanelRows();
    const closeBtn = panelEl.querySelector('.wander-panel-close');
    if (closeBtn) closeBtn.focus();
  }

  function closePanel() {
    panelOpen = false;
    if (backdropEl) backdropEl.hidden = true;
    if (panelEl) panelEl.hidden = true;
    if (pillEl) {
      pillEl.setAttribute('aria-expanded', 'false');
      pillEl.focus();
    }
  }

  // Listen links for one trail band: the page's in-memory badge map when
  // it has the band (local mode, or governor bands whose card was
  // fetched), else the same /api/graph-card fetch the card bridge makes.
  // Cached per band so reopening the panel doesn't refetch.
  async function linksForBand(entry) {
    const key = entry.id || entry.name;
    if (linksCache.has(key)) return linksCache.get(key);
    let links = null;
    try {
      const node = lookupNode(entry.id) || lookupNode(entry.name);
      if (node && typeof window.RBFT_BAND_LINKS_FOR === 'function') {
        const fromPage = window.RBFT_BAND_LINKS_FOR(node);
        if (fromPage && Object.keys(fromPage).length) links = fromPage;
      }
      if (!links) {
        let cardId = entry.uuid || (node && node.uuid) || null;
        if (!cardId) {
          // Shared-link entries arrive with only a plain name. graph-card's
          // name fallback is unreachable today (its uuid query throws
          // first), so resolve name -> uuid through graph-search — the
          // same id the card bridge prefers — and fetch by uuid.
          const sres = await fetch(`/api/graph-search?q=${encodeURIComponent(entry.name)}`, {
            signal: AbortSignal.timeout(5000),
          });
          if (sres.ok) {
            const sdata = await sres.json();
            const results = Array.isArray(sdata.results) ? sdata.results : [];
            const hit = results.find(r => r && r.type === 'band' && r.name === entry.name)
              || results.find(r => r && r.type === 'band');
            if (hit && hit.id) {
              cardId = hit.id;
              entry.uuid = hit.id;
            }
          }
        }
        if (!cardId) {
          linksCache.set(key, null);
          return null;
        }
        const res = await fetch(`/api/graph-card?type=band&id=${encodeURIComponent(cardId)}`, {
          signal: AbortSignal.timeout(5000),
        });
        if (res.ok) {
          const payload = await res.json();
          const map = {};
          (Array.isArray(payload.links) ? payload.links : []).forEach(link => {
            if (link && link.platform && link.url) map[link.platform] = link.url;
          });
          links = map;
          // Remember the uuid the server resolved, so later lookups and
          // re-shares stay exact for same-name bands.
          if (payload.entity && payload.entity.id && !entry.uuid) {
            entry.uuid = payload.entity.id;
          }
        }
      }
    } catch (e) {
      links = null;
    }
    linksCache.set(key, links);
    return links;
  }

  function renderPanelRows() {
    if (!panelEl) return;
    const rowsEl = panelEl.querySelector('#wander-rows');
    const shareInput = panelEl.querySelector('#wander-share-url');
    if (shareInput) shareInput.value = shareUrl();
    if (!rowsEl) return;
    rowsEl.innerHTML = '';

    if (!trail.length) {
      const empty = document.createElement('p');
      empty.className = 'wander-empty';
      empty.textContent = 'No bands yet. Tap any band in the graph and it will show up here.';
      rowsEl.appendChild(empty);
      return;
    }

    for (const entry of trail) {
      const row = document.createElement('div');
      row.className = 'wander-row';

      const nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'wander-row-name';
      nameBtn.textContent = entry.name;
      nameBtn.setAttribute('aria-label', `Travel to ${entry.name}`);
      nameBtn.addEventListener('click', () => {
        const controller = window.RBFT_SIGMA;
        if (controller && typeof controller.travelTo === 'function') {
          closePanel();
          controller.travelTo(entry.id);
        }
      });
      row.appendChild(nameBtn);

      const listenEl = document.createElement('span');
      listenEl.className = 'wander-row-listen';
      listenEl.textContent = 'Finding listen link…';
      row.appendChild(listenEl);

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'wander-row-remove';
      removeBtn.innerHTML = '&times;';
      removeBtn.setAttribute('aria-label', `Remove ${entry.name} from your wander`);
      removeBtn.addEventListener('click', () => {
        trail = removeFromTrail(trail, entry.id || entry.name);
        renderPill();
        renderPanelRows();
      });
      row.appendChild(removeBtn);

      rowsEl.appendChild(row);

      // Resolve the listen link without blocking the rest of the list.
      linksForBand(entry).then((links) => {
        if (!row.isConnected) return;
        const pick = pickListenLink(links || {});
        listenEl.innerHTML = '';
        if (pick) {
          const anchor = document.createElement('a');
          anchor.className = 'wander-listen-link';
          anchor.href = pick.url;
          anchor.target = '_blank';
          anchor.rel = 'noopener';
          anchor.textContent = wanderListenLabel(pick);
          listenEl.appendChild(anchor);
        } else {
          const gap = document.createElement('span');
          gap.className = 'wander-gap-label';
          gap.textContent = wanderListenLabel(null);
          listenEl.appendChild(gap);
        }
      });
    }
  }

  watchForHero();
}
