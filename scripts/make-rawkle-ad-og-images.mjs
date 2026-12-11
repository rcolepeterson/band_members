// Draws the link-preview cards for the Rawkle ad landing pages
// (1200x630): rawkle-green-river-og.png and rawkle-pearl-jam-og.png.
// Mirror of scripts/make-rawkle-og-image.mjs: same dark field, same
// panel, same vendored Lato (vendor/fonts/og/Lato-Medium.ttf), tiles
// as squircle paths (superellipse n=4), drawn at 2x and box-downscaled.
//
// The cards sell the puzzle, never the answer:
//   Green River — the __EE_ ___E_ board, E's in gold (four bands fit
//   those letters; the E's alone name no band).
//   Pearl Jam — the 5-3 board almost solved: six gold tiles, two
//   empty (both the letter A — PE_RL J_M). No letters on the tiles,
//   so the board teases without spelling the answer.
//   Alice in Chains — the 5-2-6 board almost solved: eleven gold
//   tiles, two empty (both the letter C — ALI_E IN _HAINS). Same
//   treatment: no letters on the tiles. Three rows, so it draws
//   smaller (48px tiles) to keep the foot clear.
// Regenerate:  node scripts/make-rawkle-ad-og-images.mjs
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
const DARK = '#1b2940';
const DARK_EDGE = 'rgba(148,190,233,0.45)';
const GOLD_INK = '#23160a';

const font = PImage.registerFont(join(ROOT, 'vendor/fonts/og/Lato-Medium.ttf'), 'Lato');
font.loadSync();

function text(ctx, str, size, y, color, cx) {
  ctx.fillStyle = color;
  ctx.font = `${size}pt Lato`;
  const w = ctx.measureText(str).width;
  ctx.fillText(str, cx - w / 2, y);
}

// Squircle tile outline: superellipse n=4, as on the board (CSS
// corner-shape: squircle) and in netlify/functions/rawkle_card.mjs.
function squirclePath(ctx, x, y, size, n = 4) {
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

async function writePng(img, outName) {
  const chunks = [];
  const sink = new PassThrough();
  sink.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
  await PImage.encodePNGToStream(downscale2x(img), sink);
  writeFileSync(join(ROOT, outName), Buffer.concat(chunks));
  console.log('wrote ' + outName);
}

// rows: array of rows; each row is an array of tiles: 'gold' (filled
// gold, no letter), { gold: 'E' } (gold with a letter), or 'empty'.
function drawCard({ line, rows, foot, outName, size = 56, gap = 12, y0 = 365 }) {
  const img = PImage.make(W * SUPER, H * SUPER);
  const ctx = img.getContext('2d');
  ctx.scale(SUPER, SUPER);

  ctx.fillStyle = BG;
  ctx.fillRect(0, 0, W, H);
  ctx.fillStyle = PANEL;
  ctx.fillRect(40, 40, W - 80, H - 80);

  text(ctx, 'SIX DEGREES OF ROCK', 26, 130, MUTED, W / 2);
  text(ctx, 'RAWKLE', 92, 245, TEXT, W / 2);
  text(ctx, line, 26, 315, MUTED, W / 2);

  let y = y0;
  for (const row of rows) {
    const rowW = row.length * size + (row.length - 1) * gap;
    let x = (W - rowW) / 2;
    for (const tile of row) {
      squirclePath(ctx, x, y, size);
      if (tile === 'gold') {
        ctx.fillStyle = GOLD;
        ctx.fill();
      } else if (tile && tile.gold) {
        ctx.fillStyle = GOLD;
        ctx.fill();
        ctx.fillStyle = GOLD_INK;
        ctx.font = '30pt Lato';
        const tw = ctx.measureText(tile.gold).width;
        ctx.fillText(tile.gold, x + size / 2 - tw / 2, y + size / 2 + 11);
      } else {
        ctx.fillStyle = DARK;
        ctx.fill();
      }
      ctx.strokeStyle = DARK_EDGE;
      ctx.lineWidth = 2;
      ctx.stroke();
      x += size + gap;
    }
    y += size + gap;
  }

  text(ctx, foot, 20, 565, GOLD, W / 2);
  return writePng(img, outName);
}

await drawCard({
  line: "Four bands fit. One's the answer.",
  rows: [
    ['empty', 'empty', { gold: 'E' }, { gold: 'E' }, 'empty'],
    ['empty', 'empty', 'empty', { gold: 'E' }, 'empty'],
  ],
  foot: 'sixdegreesofrock.com/rawkle/green-river',
  outName: 'rawkle-green-river-og.png',
});

await drawCard({
  line: 'You almost know this one. Finish it.',
  rows: [
    ['gold', 'gold', 'empty', 'gold', 'gold'],
    ['gold', 'empty', 'gold'],
  ],
  foot: 'sixdegreesofrock.com/rawkle/pearl-jam',
  outName: 'rawkle-pearl-jam-og.png',
});

await drawCard({
  line: 'You almost know this one. Finish it.',
  rows: [
    ['gold', 'gold', 'gold', 'empty', 'gold'],
    ['gold', 'gold'],
    ['empty', 'gold', 'gold', 'gold', 'gold', 'gold'],
  ],
  foot: 'sixdegreesofrock.com/rawkle/alice-in-chains',
  outName: 'rawkle-alice-in-chains-og.png',
  size: 48,
  gap: 10,
  y0: 360,
});
