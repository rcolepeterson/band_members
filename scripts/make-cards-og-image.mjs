// Draws cards-og.png, the link-preview card for /cards (1200x630) — the
// baseline card a shared Cards result falls back to when the per-result
// render (netlify/functions/cards_card.mjs) can't draw.
//
// Same midnight star-sky design as the dynamic card: gradient sky,
// seeded stars, two faint constellations, the 6* wordmark, a fan of
// four card backs, the tagline, footer strip. The backs carry squircle
// corners (superellipse arcs, n=4) matching the in-game cards' CSS
// corner-shape: squircle (2026-11-28). Drawn at 2x and box-downscaled
// so the curves anti-alias cleanly; this is a committed asset rendered
// offline, so the dynamic card's 1x scrape-patience budget doesn't apply.
//
// Regenerate:  node scripts/make-cards-og-image.mjs
import { writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as PImage from 'pureimage';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = 1200;
const H = 630;
const SUPER = 2;

const GOLD = '#d9b36c';
const WORDMARK = '#e9eef6';
const STRIP = '#0a1016';

const font = PImage.registerFont(join(ROOT, 'vendor/fonts/og/Lato-Medium.ttf'), 'Lato');
font.loadSync();

const img = PImage.make(W * SUPER, H * SUPER);
const ctx = img.getContext('2d');
ctx.scale(SUPER, SUPER);

// Deterministic starfield (same generator as cards_card.mjs, fixed seed).
function starsFor(code) {
  let seed = 2166136261;
  for (let i = 0; i < code.length; i++) {
    seed ^= code.charCodeAt(i);
    seed = Math.imul(seed, 16777619);
  }
  const rand = () => {
    seed = Math.imul(seed, 1664525) + 1013904223;
    return ((seed >>> 0) / 4294967296);
  };
  const stars = [];
  for (let i = 0; i < 400; i++) {
    const roll = rand();
    stars.push({
      x: rand() * W,
      y: rand() * (H - 62),
      r: roll < 0.7 ? 1 : (roll < 0.95 ? 2 : 3),
      a: 0.35 + rand() * 0.65,
      gold: rand() < 0.15,
    });
  }
  return stars;
}

const CONSTELLATIONS = [
  [[90, 90], [150, 60], [210, 100], [260, 70], [310, 110]],
  [[900, 500], [960, 470], [1010, 510], [1060, 480], [1110, 520]],
];

// Squircle-cornered rectangle: straight edges, corners as superellipse
// arcs (n=4) of radius r — the path form of CSS corner-shape: squircle.
function squircleRectPath(x, y, w, h, r, n = 4) {
  const SEG = 16;
  const corners = [
    { cx: x + w - r, cy: y + r, a0: -Math.PI / 2 },
    { cx: x + w - r, cy: y + h - r, a0: 0 },
    { cx: x + r, cy: y + h - r, a0: Math.PI / 2 },
    { cx: x + r, cy: y + r, a0: Math.PI },
  ];
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  for (const c of corners) {
    for (let i = 0; i <= SEG; i++) {
      const t = c.a0 + (i / SEG) * (Math.PI / 2);
      const co = Math.cos(t), si = Math.sin(t);
      const px = c.cx + r * Math.sign(co) * Math.pow(Math.abs(co), 2 / n);
      const py = c.cy + r * Math.sign(si) * Math.pow(Math.abs(si), 2 / n);
      ctx.lineTo(px, py);
    }
  }
  ctx.closePath();
}

function centerText(text, size, y, color) {
  ctx.font = `${size}pt Lato`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  ctx.fillText(text, W / 2, y);
}

// Centered text with letter tracking (the wordmark line's wide spacing).
function trackedText(text, size, y, color, tracking) {
  ctx.font = `${size}pt Lato`;
  ctx.textBaseline = 'middle';
  ctx.fillStyle = color;
  const widths = [...text].map((ch) => ctx.measureText(ch).width);
  const total = widths.reduce((a, b) => a + b, 0) + tracking * (text.length - 1);
  let x = (W - total) / 2;
  [...text].forEach((ch, i) => {
    ctx.fillText(ch, x, y);
    x += widths[i] + tracking;
  });
}

// One card back, rotated about its center: squircle corners, gold
// border + inner hairline (mirrors cards_card.mjs at static size).
function drawCardBack(cx, cy, w, h, angleDeg) {
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate((angleDeg * Math.PI) / 180);
  squircleRectPath(-w / 2, -h / 2, w, h, 14);
  ctx.fillStyle = '#0e1a28';
  ctx.fill();
  ctx.strokeStyle = GOLD;
  ctx.lineWidth = 2;
  ctx.stroke();
  squircleRectPath(-w / 2 + 6, -h / 2 + 6, w - 12, h - 12, 8);
  ctx.strokeStyle = 'rgba(217,179,108,0.35)';
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.font = '35pt Lato';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = GOLD;
  ctx.fillText('6*', 0, 2);
  ctx.restore();
}

// Midnight sky: vertical gradient, deep blue up top fading to near-black.
const sky = ctx.createLinearGradient(0, 0, 0, H);
sky.addColorStop(0, '#122640');
sky.addColorStop(0.48, '#0a1524');
sky.addColorStop(1, '#05090f');
ctx.fillStyle = sky;
ctx.fillRect(0, 0, W, H);

for (const s of starsFor('cards-og')) {
  ctx.fillStyle = s.gold
    ? `rgba(217,179,108,${s.a.toFixed(2)})`
    : `rgba(219,230,242,${s.a.toFixed(2)})`;
  ctx.fillRect(s.x, s.y, s.r, s.r);
}

ctx.strokeStyle = 'rgba(127,178,217,0.32)';
ctx.lineWidth = 1;
for (const group of CONSTELLATIONS) {
  ctx.beginPath();
  group.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.stroke();
  ctx.fillStyle = 'rgba(219,230,242,0.5)';
  for (const [x, y] of group) ctx.fillRect(x - 1, y - 1, 3, 3);
}

centerText('6*', 96, 100, GOLD);
trackedText('6* CARD GAME', 20, 160, GOLD, 7);

// Fan sized/placed to the original static card (Aaron, 2026-11-28:
// keep the fade, shrink the fan back) — bottom edge clears the
// tagline with the original's breathing room.
const fanCards = [
  { cx: 481, angle: -14 },
  { cx: 568, angle: -5 },
  { cx: 656, angle: 5 },
  { cx: 743, angle: 14 },
];
for (const c of fanCards) drawCardBack(c.cx, 285, 138, 193, c.angle);

centerText('It’s Uno with bands. Match by shared members instead of colors.', 30, 478, WORDMARK);

const stripTop = H - 62;
ctx.fillStyle = STRIP;
ctx.fillRect(0, stripTop, W, 62);
centerText('Play the card game · sixdegreesofrock.com/cards', 16, stripTop + 39, GOLD);

// 2x2 box-filter downscale, same as game_share.mjs's downscale2x.
function downscale2x(src) {
  const dw = src.width / 2;
  const dh = src.height / 2;
  const dst = PImage.make(dw, dh);
  const s = src.data;
  const d = dst.data;
  const sw = src.width;
  for (let yy = 0; yy < dh; yy++) {
    for (let xx = 0; xx < dw; xx++) {
      const di = (yy * dw + xx) * 4;
      const s00 = ((yy * 2) * sw + xx * 2) * 4;
      const s10 = s00 + 4;
      const s01 = s00 + sw * 4;
      const s11 = s01 + 4;
      d[di] = (s[s00] + s[s10] + s[s01] + s[s11]) >> 2;
      d[di + 1] = (s[s00 + 1] + s[s10 + 1] + s[s01 + 1] + s[s11 + 1]) >> 2;
      d[di + 2] = (s[s00 + 2] + s[s10 + 2] + s[s01 + 2] + s[s11 + 2]) >> 2;
      d[di + 3] = (s[s00 + 3] + s[s10 + 3] + s[s01 + 3] + s[s11 + 3]) >> 2;
    }
  }
  return dst;
}

const chunks = [];
const sink = new PassThrough();
sink.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
await PImage.encodePNGToStream(downscale2x(img), sink);
writeFileSync(join(ROOT, 'cards-og.png'), Buffer.concat(chunks));
console.log('wrote cards-og.png');
