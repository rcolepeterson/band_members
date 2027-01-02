// Twinkling-stars thinking state (Aaron, 2026-12-12): while a constellation
// fetch is in flight the old constellation fades away and ONLY stars remain
// -- no nodes, threads, spinner, box, or text. Fast loads never flash.
//
// Why a canvas overlay instead of twinkling the site's existing starfield:
// the existing field (.sigma-starfield in sigma-explorer.mjs) is four tiled
// CSS radial-gradient layers. A gradient layer can only change brightness
// as a whole tile -- every star in the layer would pulse in lockstep, which
// reads as a breathing wallpaper, not twinkling. Individual stars need
// individual clocks, so this draws them. The existing starfield stays
// visible underneath (the sky keeps its identity); these stars match its
// style -- small, mostly silver, some cyan, a few warm -- and the same
// deterministic sky is used on the boot shell and the live stage, so the
// sky a visitor waits under is the sky they keep waiting under.
//
// This module is dependency-free and DOM-light: the timing/race controller
// and the star field are pure and unit-tested; only mountTwinkleStars and
// the boot-shell auto-start at the bottom touch the browser.

export const THINKING_TIMING = Object.freeze({
  // Nothing at all for the first beat, so a fast fetch never flashes.
  delayMs: 300,
  // Old constellation out / stars in.
  fadeOutMs: 350,
  // Stars settle out as the real constellation lands.
  arrivalMs: 400,
});

export const TWINKLE_STAR_COUNT = 175;
export const TWINKLE_PERIOD_MS = Object.freeze({ min: 1100, max: 2600 });
// Each star breathes between 22% and 100% of its own peak; reduced motion
// parks it at the midpoint of that range.
export const TWINKLE_FLOOR = 0.22;

// Silver first (the existing field is white-silver), then the constellation
// cyan, then a few warm stars. [r, g, b, cumulative share]
const STAR_COLORS = [
  [219, 230, 242, 0.70],
  [143, 232, 246, 0.92],
  [255, 201, 140, 1.00],
];

// Small deterministic PRNG (mulberry32): the same sky on the boot shell,
// the live stage, and every visit -- a sky that reshuffles per fetch would
// announce itself as a loading graphic.
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * The thinking sky: normalized positions (0..1, so one field fits a phone
 * and a desktop), each star with its own period and phase. Brightness is
 * the only thing that ever changes -- no drift, no movement.
 */
export function twinkleStars(count = TWINKLE_STAR_COUNT, seed = 20261212) {
  const random = mulberry32(seed);
  return Array.from({ length: count }, () => {
    const roll = random();
    const [r, g, b] = STAR_COLORS.find(([, , , share]) => roll <= share) || STAR_COLORS[0];
    return {
      x: random(),
      y: random(),
      // Mostly pinpoints like the CSS field (1-2px), a few slightly larger.
      radius: 0.5 + random() * random() * 1.1,
      color: [r, g, b],
      peak: 0.32 + random() * 0.6,
      periodMs: TWINKLE_PERIOD_MS.min
        + random() * (TWINKLE_PERIOD_MS.max - TWINKLE_PERIOD_MS.min),
      phase: random() * Math.PI * 2,
    };
  });
}

/** One star's alpha at a moment. Reduced motion: static mid-brightness. */
export function starBrightness(star, timeMs, reducedMotion = false) {
  const mid = (TWINKLE_FLOOR + 1) / 2;
  if (reducedMotion) return star.peak * mid;
  const swing = (1 - TWINKLE_FLOOR) / 2;
  const wave = Math.sin(star.phase + (timeMs / star.periodMs) * Math.PI * 2);
  return star.peak * (mid + swing * wave);
}

/**
 * Timing and race control for one thinking surface.
 *
 * begin() hands back a token; only the newest token may show, land, or
 * restore anything, so a superseded fetch (rapid travel, a search overtaken
 * by an Expand) can neither paint its stale view's arrival nor stomp the
 * newer fetch's stars. A fetch that resolves inside the delay beat shows
 * nothing at all. A new begin() while stars are already up (or still
 * settling out) keeps them up with no flash back to the old constellation.
 *
 * Callbacks: onShow (fade the constellation out, stars in), onArrival
 * (crossfade to the landed constellation; stars keep twinkling through
 * it), onHide (arrival finished, stop the stars), onRestore (error --
 * stars stop immediately and the prior constellation returns at once).
 */
export function createThinkingController({
  onShow = () => {},
  onArrival = () => {},
  onHide = () => {},
  onRestore = () => {},
  timing = THINKING_TIMING,
  setTimeoutFn = (fn, ms) => setTimeout(fn, ms),
  clearTimeoutFn = (id) => clearTimeout(id),
} = {}) {
  let generation = 0;
  let visible = false;
  let delayTimer = null;
  let arrivalTimer = null;

  const clearTimers = () => {
    if (delayTimer !== null) clearTimeoutFn(delayTimer);
    if (arrivalTimer !== null) clearTimeoutFn(arrivalTimer);
    delayTimer = null;
    arrivalTimer = null;
  };
  const isCurrent = (token) => token === generation;

  return {
    begin() {
      generation += 1;
      const token = generation;
      clearTimers();
      if (visible) {
        // Rapid travel: the stars are already the whole screen (or mid
        // arrival). Stay there -- flashing the old constellation back for
        // another delay beat would read as a glitch, not as thinking.
        onShow();
      } else {
        delayTimer = setTimeoutFn(() => {
          delayTimer = null;
          if (!isCurrent(token)) return;
          visible = true;
          onShow();
        }, timing.delayMs);
      }
      return token;
    },
    isCurrent,
    /** The fetch landed. Fast loads (stars never shown) change nothing. */
    succeed(token) {
      if (!isCurrent(token)) return false;
      clearTimers();
      if (!visible) return true;
      onArrival();
      arrivalTimer = setTimeoutFn(() => {
        arrivalTimer = null;
        if (!isCurrent(token)) return;
        visible = false;
        onHide();
      }, timing.arrivalMs);
      return true;
    },
    /**
     * Error, timeout, or a search that ends in a miss/picker instead of a
     * constellation: never twinkle over the outcome. The prior
     * constellation returns immediately, mid-fade included.
     */
    restore(token) {
      if (!isCurrent(token)) return false;
      clearTimers();
      if (!visible) return true;
      visible = false;
      onRestore();
      return true;
    },
    dispose() {
      generation += 1;
      clearTimers();
      visible = false;
    },
  };
}

/**
 * Draw the sky on a canvas. start() twinkles (or paints once, static, for
 * reduced motion); stop() cancels the frame loop and clears. The canvas
 * itself is pointer-events:none in CSS on both surfaces, so it can never
 * eat a node tap, a retry tap, or anything else.
 */
export function mountTwinkleStars(canvas, win = typeof window !== 'undefined' ? window : null) {
  if (!canvas || !win) return { start() {}, stop() {} };
  const ctx = canvas.getContext('2d');
  if (!ctx) return { start() {}, stop() {} };
  // Density normalize (Aaron, 2027-01-01): a fixed 175 stars is ~4x
  // denser (brighter) on a phone than on desktop. Scale count by area
  // against a 1600x900 desktop reference; desktop sky unchanged.
  const rect0 = canvas.getBoundingClientRect();
  const areaScale = Math.min(1, (rect0.width * rect0.height) / (1600 * 900));
  const stars = twinkleStars(Math.max(40, Math.round(TWINKLE_STAR_COUNT * areaScale)));
  let frame = null;
  let running = false;

  const reducedMotion = () => Boolean(
    win.matchMedia && win.matchMedia('(prefers-reduced-motion: reduce)').matches
  );

  function size() {
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, win.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(rect.width * dpr));
    const height = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }
    return { width, height, dpr };
  }

  function draw(timeMs) {
    const { width, height, dpr } = size();
    const reduced = reducedMotion();
    ctx.clearRect(0, 0, width, height);
    for (const star of stars) {
      const [r, g, b] = star.color;
      ctx.fillStyle = `rgba(${r},${g},${b},${starBrightness(star, timeMs, reduced).toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(star.x * width, star.y * height, star.radius * dpr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // A static (reduced-motion) sky is painted once, so a resize repaints
  // it; a twinkling one resizes on its next frame anyway.
  if (win.addEventListener) win.addEventListener('resize', () => { if (running && reducedMotion()) draw(0); });

  return {
    start() {
      if (running) return;
      running = true;
      if (reducedMotion()) {
        // Static stars at mid-brightness; the opacity fades in CSS stay.
        draw(0);
        return;
      }
      const tick = (timeMs) => {
        if (!running) return;
        draw(timeMs);
        frame = win.requestAnimationFrame(tick);
      };
      frame = win.requestAnimationFrame(tick);
    },
    stop() {
      running = false;
      if (frame !== null) win.cancelAnimationFrame(frame);
      frame = null;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
    },
  };
}

// ---------------------------------------------------------------------------
// Boot shell: the same stars under the existing boot wording, spinner gone.
// The shell is page markup (graph/index.html) shown before the explorer
// module mounts; this module's tag sits right after the boot shell and
// rules card, ahead of the explorer that imports it -- one module
// instance either way. On boot the stars start right away (Aaron,
// 2026-12-19: with the rules card up at first paint, the twinkle is how
// the visitor knows something is actually happening while the graph
// loads behind it), stop the moment the live chrome takes over, and
// never twinkle over the boot retry banner; removing the banner (the
// retry tap) starts them again for the new attempt. The 300ms no-flash
// beat above still governs travel/search fetches on the live stage --
// only the boot wait is gone.
// ---------------------------------------------------------------------------
if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const bootCanvas = document.querySelector('.rbft-boot-shell__stars');
  if (bootCanvas && document.body.classList.contains('rbft-sigma-boot')) {
    const stars = mountTwinkleStars(bootCanvas, window);
    const sync = () => {
      const done = document.body.classList.contains('rbft-sigma-chrome');
      const failed = Boolean(document.getElementById('governor-retry'));
      if (done || failed) {
        bootCanvas.classList.remove('is-twinkling');
        stars.stop();
        if (done) observer.disconnect();
        return;
      }
      // Right away, no beat: boot is the one wait the visitor is
      // guaranteed to sit through, card up, graph loading behind it.
      if (!bootCanvas.classList.contains('is-twinkling')) {
        bootCanvas.classList.add('is-twinkling');
        stars.start();
      }
    };
    const observer = new MutationObserver(sync);
    observer.observe(document.body, { attributes: true, attributeFilter: ['class'], childList: true });
    sync();
  }
}
