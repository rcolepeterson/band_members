// Draws rawkle-og.png, the link-preview card for /rawkle (1200x630).
// Mirror of scripts/make-game-og-image.mjs: same dark field, same panel,
// same vendored Lato (vendor/fonts/og/Lato-Medium.ttf).
// The motif is the game's own board: one row of tiles in gold, blue and
// dark, under the wordmark. Static on purpose; a per-result card showing
// the player's own grid is /api/rawkle-card.
//
// Tiles are squircles (superellipse n=4, drawn as paths) matching the
// board's CSS corner-shape: squircle, and the card is drawn at 2x and
// box-downscaled so the curves anti-alias cleanly (2026-11-28).
//
// Regenerate:  node scripts/make-rawkle-og-image.mjs
import { writeFileSync } from 'node:fs';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import * as PImage from 'pureimage';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = 1200;
const H = 630;
const SUPER = 2;

const BG = '#05080d';
const PANEL = '#0b131c';
const TEXT = '#edf7ff';
const MUTED = '#9fb1c1';
const GOLD = '#ffb454';
const BLUE = '#27b8ff';
const DARK = '#1b2940';
const DARK_EDGE = 'rgba(148,190,233,0.45)';

const font = PImage.registerFont(join(ROOT, 'vendor/fonts/og/Lato-Medium.ttf'), 'Lato');
font.loadSync();

const img = PImage.make(W * SUPER, H * SUPER);
const ctx = img.getContext('2d');
ctx.scale(SUPER, SUPER);

ctx.fillStyle = BG;
ctx.fillRect(0, 0, W, H);
ctx.fillStyle = PANEL;
ctx.fillRect(40, 40, W - 80, H - 80);

function text(str, size, y, color, cx) {
  ctx.fillStyle = color;
  ctx.font = `${size}pt Lato`;
  const w = ctx.measureText(str).width;
  ctx.fillText(str, cx - w / 2, y);
}

// Squircle tile outline: superellipse n=4, as on the board (CSS
// corner-shape: squircle) and in netlify/functions/rawkle_card.mjs.
function squirclePath(x, y, size, n = 4) {
  const cx = x + size / 2, cy = y + size / 2, a = size / 2;
  const SEG = 96;
  ctx.beginPath();
  for (let i = 0; i <= SEG; i++) {
    const t = (i / SEG) * Math.PI * 2;
    const c = Math.cos(t), s = Math.sin(t);
    const px = cx + a * Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
    const py = cy + a * Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
    if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
  }
}

text('SIX DEGREES OF ROCK', 26, 150, MUTED, W / 2);
text('RAWKLE', 92, 270, TEXT, W / 2);
text('Guess the band. One famous band a day, six tries.', 26, 340, MUTED, W / 2);

// One row of tiles, gold / blue / dark — the board at a glance.
const tiles = [GOLD, BLUE, DARK, GOLD, BLUE, DARK, GOLD];
const size = 56;
const gap = 12;
const rowW = tiles.length * size + (tiles.length - 1) * gap;
let x = (W - rowW) / 2;
const y = 400;
tiles.forEach((color) => {
  squirclePath(x, y, size);
  ctx.fillStyle = color;
  ctx.fill();
  ctx.strokeStyle = DARK_EDGE;
  ctx.lineWidth = 2;
  ctx.stroke();
  x += size + gap;
});

ctx.fillStyle = GOLD;
ctx.font = '20pt Lato';
const foot = 'sixdegreesofrock.com/rawkle';
ctx.fillText(foot, W / 2 - ctx.measureText(foot).width / 2, 560);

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
writeFileSync(join(ROOT, 'rawkle-og.png'), Buffer.concat(chunks));
console.log('wrote rawkle-og.png');
