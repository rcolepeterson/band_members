// GET /api/daily-card?r=<code> — the picture in a shared 6° result's link preview.
//
// WHY THIS EXISTS (Cole, 2026-10-14: one-tap share)
//
// Facebook and Instagram drop any pre-filled text from a share, so a shared
// result used to arrive as a bare /game link and the player had to paste
// their score by hand. A link's preview is the one thing those apps always
// show, so the score now lives there: the share link carries a short result
// code (dailyResultCode in scripts/six-degrees-game.mjs), og_daily.js turns
// it into the preview title, and this draws the matching card: puzzle
// number, the result, one pick per move in that move's color, and the two
// bands.
//
// WHY IT IS CHEAP
//
// The score comes from the URL, so the only database read is the day's two
// band names (two tiny queries).
//
// Renders at 1x (1200x630 directly, no supersample, no downscale), like
// Cards' card since v15f. The old 2x supersample + pure-JS downscale cost
// ~5s a render live (measured 2026-12-01 and 2026-12-23) — past
// Facebook's first-scrape patience, so fresh shares kept posting
// text-only while Cards shared instantly. The preload at game-over
// doesn't save it: the CDN never serves a hit for these function
// responses (cache-status fwd=miss on every fetch), so the crawler
// always pays the full render. At 1x the same drawing serves in well
// under a second; only antialiasing softens slightly.
//
// Same renderer, font and never-error rule as game_share.mjs: any failure
// redirects to the static /game card, so a share always unfurls into
// something.
import { PassThrough } from 'node:stream';
import * as PImage from 'pureimage';

import { getSql, isDbConfigured } from './_db.mjs';
import { pacificDate } from './_daily.mjs';
import {
  WIDTH, HEIGHT, COLORS, FONT_FAMILY,
  ensureFont, measure, ellipsize,
} from './game_share.mjs';
import { DAILY_EPOCH } from '../../scripts/six-degrees-game.mjs';
import { parseDailyResultCode, dailyResultTitle } from '../../scripts/daily-result.mjs';

// Pick fills in brand colors (gold/silver/black), matching the board.
const STAR = {
  o: { fill: '#d9b36c', stroke: '#d9b36c' },
  s: { fill: '#c7ced8', stroke: '#c7ced8' },
  d: { fill: '#05080c', stroke: 'rgba(184,202,220,0.75)' },
};

const fallback = () =>
  new Response(null, {
    status: 302,
    headers: { location: '/game-og.png?v=3', 'cache-control': 'no-store' },
  });

// The puzzle date for a puzzle number (#1 is DAILY_EPOCH).
export function dailyDateForNumber(num) {
  const [y, m, d] = DAILY_EPOCH.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + num - 1)).toISOString().slice(0, 10);
}

// The pick silhouette, traced from Aaron's reference image (2026-12-23):
// a real Fender-style pick — domed top flowing into the shoulders, sides
// tapering to a soft point. The old bezier teardrop read as a map pin
// (Aaron, 2026-11-28). Normalized outline: x in [-1, 1] (half-widths),
// y in [-1.15, 1.15]. The same outline draws the in-game markers
// (pickSvg in scripts/six-degrees-game.mjs) — keep the two in step.
const PICK_OUTLINE = [
  [0.000,-1.150],[0.303,-1.127],[0.676,-1.012],[0.841,-0.896],[0.926,-0.792],
  [0.977,-0.676],[1.000,-0.561],[1.000,-0.457],[0.985,-0.341],[0.957,-0.225],
  [0.919,-0.110],[0.874,0.006],[0.830,0.110],[0.777,0.225],[0.714,0.341],
  [0.658,0.445],[0.592,0.561],[0.523,0.676],[0.443,0.792],[0.353,0.908],
  [0.260,1.012],[0.107,1.127],[0.000,1.150],[-0.107,1.127],[-0.260,1.012],
  [-0.353,0.908],[-0.443,0.792],[-0.523,0.676],[-0.592,0.561],[-0.658,0.445],
  [-0.714,0.341],[-0.777,0.225],[-0.830,0.110],[-0.874,0.006],[-0.919,-0.110],
  [-0.957,-0.225],[-0.985,-0.341],[-1.000,-0.457],[-1.000,-0.561],[-0.977,-0.676],
  [-0.926,-0.792],[-0.841,-0.896],[-0.676,-1.012],[-0.303,-1.127],
];

function drawPick(ctx, cx, cy, r, letter) {
  const style = STAR[letter] || STAR.s;
  ctx.beginPath();
  PICK_OUTLINE.forEach(([x, y], i) => {
    if (i === 0) ctx.moveTo(cx + x * r, cy + y * r);
    else ctx.lineTo(cx + x * r, cy + y * r);
  });
  ctx.closePath();
  ctx.fillStyle = style.fill;
  ctx.fill();
  ctx.strokeStyle = style.stroke;
  ctx.lineWidth = 3;
  ctx.stroke();
}

function centerText(ctx, text, size, y, color) {
  ctx.fillStyle = color;
  ctx.font = `${size}pt ${FONT_FAMILY}`;
  ctx.fillText(text, (WIDTH - measure(ctx, text, size)) / 2, y);
}

export async function renderDailyCard({ result, start, target, host = 'sixdegreesofrock.com' } = {}) {
  if (!result || !ensureFont()) return null;
  const img = PImage.make(WIDTH, HEIGHT);
  const ctx = img.getContext('2d');
  ctx.fillStyle = '#0c1a2e'; // midnight space blue (brand) — was COLORS.background #070b10
  ctx.fillRect(0, 0, WIDTH, HEIGHT);

  // Title and result: "6° Rock #14" then "Solved in 4 moves".
  const [head, score] = dailyResultTitle(result).split(' · ');
  centerText(ctx, head, 54, 150, COLORS.wordmark);
  centerText(ctx, score, 36, 222, result.won ? COLORS.gold : COLORS.muted);

  // One pick per move, shrinking to fit a long game.
  const n = result.kinds.length;
  if (n) {
    const gap = Math.min(96, (WIDTH - 180) / n);
    const r = Math.min(34, gap * 0.4);
    const left = (WIDTH - gap * (n - 1)) / 2;
    result.kinds.forEach((k, i) => drawPick(ctx, left + i * gap, 330, r, k));
  }

  // The two bands, when the day's chain could be looked up.
  if (start && target) {
    const line = ellipsize(ctx, `${start}  →  ${target}`, 26, WIDTH - 160);
    centerText(ctx, line, 26, 452, COLORS.label);
  }

  const stripTop = HEIGHT - 62;
  ctx.fillStyle = COLORS.strip;
  ctx.fillRect(0, stripTop, WIDTH, 62);
  centerText(ctx, `Play today’s puzzle · ${host}/game`, 16, stripTop + 39, COLORS.gold);

  const chunks = [];
  const sink = new PassThrough();
  sink.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
  await PImage.encodePNGToStream(img, sink);
  const png = Buffer.concat(chunks);
  return png.length ? png : null;
}

// The day's two band names. Only past and current days: a future number
// has no chain yet and must not deal one.
async function bandNamesFor(num) {
  if (!isDbConfigured()) return {};
  const date = dailyDateForNumber(num);
  if (date > pacificDate()) return {};
  const sql = getSql();
  const chains = await sql`select band_a, band_b from daily_chains where date = ${date} limit 1`;
  const chain = chains && chains[0];
  if (!chain) return {};
  const rows = await sql`select id, name from bands where id in (${chain.band_a}, ${chain.band_b})`;
  const name = new Map((rows || []).map((r) => [String(r.id), r.name]));
  return { start: name.get(String(chain.band_a)), target: name.get(String(chain.band_b)) };
}

export default async (req) => {
  try {
    const url = new URL(req.url);
    const result = parseDailyResultCode(url.searchParams.get('r'));
    if (!result) return fallback();
    let names = {};
    try { names = await bandNamesFor(result.num); } catch (error) {
      console.error('daily-card: band lookup failed', error && error.message);
    }
    const png = await renderDailyCard({ result, ...names, host: url.host });
    if (!png) return fallback();
    return new Response(png, {
      status: 200,
      headers: {
        'content-type': 'image/png',
        // A code always draws the same card; let the CDN keep it.
        'cache-control': 'public, max-age=86400, s-maxage=604800',
      },
    });
  } catch (error) {
    console.error('daily-card: falling back to the static card', error && error.message);
    return fallback();
  }
};

export const config = { path: '/api/daily-card' };
