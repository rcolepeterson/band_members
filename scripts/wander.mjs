// Wander — a session trail of the bands you travelled to in the graph,
// turned into a listen list.
//
// Cole's idea (2026-12-02): wander band to band, then one button turns
// the bands you visited into a playlist. Aaron's refinement: not all
// bands are on Spotify — "we don't have x but we have y" — so each row
// carries the best listen link we have, and the substitution is labelled
// honestly instead of hidden.
//
// How it hooks in (no sigma-explorer changes):
//   - Travels arrive as `rbft:sigma-travel` (anchorId) on every travel
//     path; the `rbft:sigma-select` that follows carries the node type,
//     so only BAND anchors join the trail (person anchors are skipped).
//   - Listen links reuse the band card's own data: the page hook
//     `window.RBFT_BAND_LINKS_FOR` (bandLinksForNode) when it has the
//     band, else the same /api/graph-card fetch the card bridge makes.
//     No new endpoint, nothing stored server-side — the trail lives in
//     this module for the session, and shared links carry plain band
//     names in the URL (`?wander=Name1|Name2`).
//   - The pill ("Your wander · N") is inserted into the sigma hero's
//     search row once the explorer boots. In SVG-renderer mode there is
//     no sigma hero and no travel events, so Wander simply stays off.
//   - The trail records automatically from the first travel — no tap
//     needed to start. A first-visit intro card (once per browser,
//     localStorage flag) explains that when a visitor first lands —
//     sequenced after the page's own how-to card so the two never stack.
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

export function wanderPillText(count) {
  return `Your wander · ${count}`;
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

// First-visit intro card (Aaron + Nova, 2026-12-02 voice call): explains
// Wander once, when a visitor first lands on the graph. Copy is pinned
// by tests. Shown once per browser — the localStorage flag is set when
// the card is dismissed, so a visitor who leaves without reading it
// still gets the explanation next time.
export const WANDER_INTRO_SEEN_KEY = 'rbft-wander-intro-seen';
export const WANDER_INTRO_TITLE = 'Your wander';
export const WANDER_INTRO_COPY = "Wander the graph — every band you visit joins your trail. When you're ready, tap 'Your wander' up top and we'll turn your trail into a playlist.";

export function wanderIntroSeen(storage) {
  try {
    return !!storage && storage.getItem(WANDER_INTRO_SEEN_KEY) === '1';
  } catch (e) {
    return false;
  }
}

export function markWanderIntroSeen(storage) {
  try {
    if (storage) storage.setItem(WANDER_INTRO_SEEN_KEY, '1');
  } catch (e) {}
}

// A shared-link landing already opens the panel with the sent list, so
// the intro stays out of the way that visit (flag untouched — a later
// plain visit still gets the explanation).
export function shouldShowWanderIntro(storage, opts) {
  if (opts && opts.seededFromLink) return false;
  return !wanderIntroSeen(storage);
}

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
  let introEl = null;
  let introDismissed = false;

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

  function nodeIsBand(node) {
    return !!node && node.type === 'band';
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
    if (nodeIsBand(node)) recordBand(pendingAnchor, node);
    pendingAnchor = null;
    return true;
  }

  // --- trail capture -------------------------------------------------------
  // Every travel path dispatches rbft:sigma-travel, then highlightFrom
  // dispatches rbft:sigma-select with the node type. The reset path
  // dispatches travel with NO following select, so a lookup (immediate +
  // one delayed retry for the async governor go-home) covers that case.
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
    if (!detail || !pendingAnchor || detail.id !== pendingAnchor) return;
    if (detail.type === 'band') recordBand(detail.id);
    pendingAnchor = null;
    if (pendingTimer) window.clearTimeout(pendingTimer);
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
    if (nodeIsBand(node)) recordBand(anchorId, node);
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
  function renderPill() {
    if (!pillEl) return;
    const label = pillEl.querySelector('.wander-pill-label');
    if (label) label.textContent = wanderPillText(trail.length);
    pillEl.setAttribute('aria-label', `Open your wander list, ${trail.length} band${trail.length === 1 ? '' : 's'} visited`);
  }

  function insertPill(hero) {
    if (pillEl || !hero) return;
    pillEl = document.createElement('button');
    pillEl.type = 'button';
    pillEl.className = 'wander-pill';
    pillEl.id = 'wander-pill';
    pillEl.setAttribute('aria-haspopup', 'dialog');
    pillEl.setAttribute('aria-expanded', 'false');
    pillEl.setAttribute('aria-controls', 'wander-panel');
    pillEl.innerHTML = '<span class="wander-pill-dot" aria-hidden="true"></span><span class="wander-pill-label"></span>';
    pillEl.addEventListener('click', () => {
      if (panelOpen) closePanel(); else openPanel();
    });
    hero.appendChild(pillEl);
    renderPill();
    if (seededFromLink) openPanel();
    showIntro();
  }

  function watchForHero() {
    const hero = document.querySelector('.sigma-hero');
    if (hero) { insertPill(hero); return; }
    const observer = new MutationObserver(() => {
      const found = document.querySelector('.sigma-hero');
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
      <p class="wander-panel-copy">The bands you travelled to this session, in order. Tap a name to jump back to it; tap a listen link to hear them.</p>
      <div class="wander-rows" id="wander-rows"></div>
      <div class="wander-panel-footer">
        <label class="wander-share-label" for="wander-share-url">Share this wander</label>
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
      empty.textContent = 'No bands yet — travel to a band and it lands here.';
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

  // --- first-visit intro ---------------------------------------------------
  // A small glass card at the bottom of the screen, shown once per
  // browser. It never blocks the graph: there is no backdrop, and any
  // tap outside it (or Escape, or its ×) dismisses it — the tap that
  // dismisses still lands on whatever was tapped.
  //
  // Sequenced after the page's own first-visit guide (#graph-howto-
  // popover): while that card is up, the intro waits. Two stacked
  // intros would bury this one under the how-to backdrop (and its
  // outside-tap dismissal would eat the tap meant for "Got it"), so
  // the intro appears only once the how-to is dismissed — or right
  // away when the how-to isn't showing.
  function showIntro() {
    if (introEl || introDismissed) return;
    if (!shouldShowWanderIntro(window.localStorage, { seededFromLink })) return;
    const howto = document.getElementById('graph-howto-popover');
    if (howto && !howto.hidden) {
      const observer = new MutationObserver(() => {
        if (howto.hidden) {
          observer.disconnect();
          showIntro();
        }
      });
      observer.observe(howto, { attributes: true, attributeFilter: ['hidden'] });
      return;
    }
    introEl = document.createElement('div');
    introEl.className = 'wander-intro';
    introEl.id = 'wander-intro';
    introEl.setAttribute('role', 'note');
    introEl.setAttribute('aria-label', 'About your wander');
    introEl.innerHTML = `
      <button class="wander-intro-close" type="button" aria-label="Dismiss wander intro">&times;</button>
      <div class="wander-intro-title"></div>
      <p class="wander-intro-copy"></p>`;
    introEl.querySelector('.wander-intro-title').textContent = WANDER_INTRO_TITLE;
    introEl.querySelector('.wander-intro-copy').textContent = WANDER_INTRO_COPY;
    introEl.querySelector('.wander-intro-close').addEventListener('click', dismissIntro);
    document.body.appendChild(introEl);
    document.addEventListener('pointerdown', introOutsideTap, true);
    document.addEventListener('keydown', introEscape);
  }

  function introOutsideTap(event) {
    if (introEl && !introEl.contains(event.target)) dismissIntro();
  }

  function introEscape(event) {
    if (event.key === 'Escape') dismissIntro();
  }

  function dismissIntro() {
    introDismissed = true;
    markWanderIntroSeen(window.localStorage);
    document.removeEventListener('pointerdown', introOutsideTap, true);
    document.removeEventListener('keydown', introEscape);
    if (introEl) {
      introEl.remove();
      introEl = null;
    }
  }

  watchForHero();
}
