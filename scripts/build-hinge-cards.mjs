// Generate 1080x1350 static post cards (HTML) from hinge-data.mjs.
// Render to PNG with scripts/render-hinge-cards.py (Playwright).
// Cards are share assets, NOT shipped to the site — they live in
// ~/workspace/your_files/hinge-cards/ for posting.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HINGES, HINGE_COLORS, deltaOf } from './hinge-data.mjs';

const OUT = process.argv[2] || '/tmp/hinge-cards-html';
const GOLD = HINGE_COLORS.original;
const BLUE = HINGE_COLORS.changed;
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

mkdirSync(OUT, { recursive: true });
for (const h of HINGES.filter((x) => x.published)) {
  const dials = h.dials.slice(0, 3).map((d) => {
    const lo = Math.min(d.original, d.changed);
    const span = Math.abs(d.original - d.changed);
    return `<div class="dial"><div class="dial-head"><span>${esc(d.label)}</span><span>Δ ${span}</span></div><div class="track"><div class="span" style="left:${lo}%;width:${span}%"></div><div class="dot o" style="left:${d.original}%"></div><div class="dot c" style="left:${d.changed}%"></div></div></div>`;
  }).join('');
  const beats = h.beats.filter((b) => b.turning).slice(0, 2).map((b) => `<div class="beat"><strong>${esc(b.title)}.</strong> ${esc(b.text)}</div>`).join('');
  const html = `<!doctype html><html><head><meta charset="utf-8"><link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;600;700;800&display=swap" rel="stylesheet"><style>
  *{box-sizing:border-box;margin:0} body{width:1080px;height:1350px;background:radial-gradient(900px 600px at 50% -100px,rgba(39,120,190,.28),transparent 62%),linear-gradient(180deg,#060b16,#02040a);color:#e8eef6;font-family:Archivo,system-ui,sans-serif;padding:64px 72px;display:flex;flex-direction:column}
  .kicker{display:flex;justify-content:space-between;font-size:24px;letter-spacing:.22em;color:${GOLD};font-weight:800}
  .kicker span:last-child{color:#9fb2c6}
  h1{font-size:72px;line-height:1.05;margin:28px 0 10px}
  .head{font-size:34px;line-height:1.35;color:#9fb2c6}
  .eras{display:grid;grid-template-columns:1fr 1fr;gap:20px;margin-top:36px}
  .era{border-radius:20px;padding:26px;background:rgba(13,24,40,.85);border:1px solid rgba(148,190,233,.25)}
  .era.o{border-top:8px solid ${GOLD}} .era.c{border-top:8px solid ${BLUE}}
  .when{font-size:22px;letter-spacing:.14em;color:#7d93ab;text-transform:uppercase}
  .era h2{font-size:34px;line-height:1.2;margin:10px 0 8px}
  .era p{font-size:24px;line-height:1.45;color:#9fb2c6}
  .core{display:flex;align-items:center;gap:18px;margin:26px 0 6px}
  .core .line{flex:1;height:4px;background:linear-gradient(90deg,${GOLD},${BLUE})}
  .core .pill{border:3px solid ${GOLD};color:${GOLD};border-radius:999px;padding:16px 30px;font-weight:900;font-size:26px;text-align:center}
  .delta{text-align:center;font-size:28px;font-weight:800;margin-top:8px}
  .dials{margin-top:26px;display:grid;gap:18px}
  .dial-head{display:flex;justify-content:space-between;font-size:23px;color:#9fb2c6}
  .track{position:relative;height:16px;background:rgba(148,190,233,.12);border:1px solid rgba(148,190,233,.25);border-radius:999px;margin-top:7px}
  .span{position:absolute;top:50%;height:4px;transform:translateY(-50%);background:linear-gradient(90deg,${GOLD},${BLUE})}
  .dot{position:absolute;top:50%;width:20px;height:20px;border-radius:50%;border:3px solid #fff;transform:translate(-50%,-50%)}
  .dot.o{background:${GOLD}} .dot.c{background:${BLUE}}
  .beats{margin-top:30px;display:grid;gap:16px}
  .beat{font-size:25px;line-height:1.5;color:#dbeafe;border-left:5px solid ${GOLD};padding-left:18px}
  .foot{margin-top:auto;display:flex;justify-content:space-between;align-items:center;border-top:1px solid rgba(148,190,233,.25);padding-top:24px;font-size:25px}
  .foot b{color:${GOLD}} .foot span{color:#7d93ab}
  </style></head><body>
  <div class="kicker"><span>SIX DEGREES OF RAWK</span><span>THE HINGE</span></div>
  <h1>${esc(h.name)}</h1>
  <div class="head">${esc(h.headline)}</div>
  <div class="eras">
    <div class="era o"><div class="when">Original · ${esc(h.original.date)}</div><h2>${esc(h.original.label)}</h2><p>${esc(h.original.blurb)}</p></div>
    <div class="era c"><div class="when">Changed · ${esc(h.changed.date)}</div><h2>${esc(h.changed.label)}</h2><p>${esc(h.changed.blurb)}</p></div>
  </div>
  <svg width="936" height="46" viewBox="0 0 936 46" style="margin:26px 0 6px"><polyline points="0,23 90,8 180,38 270,10 360,36 450,12 540,38 630,8 720,36 810,12 936,23" fill="none" stroke="${GOLD}" stroke-width="4" stroke-linejoin="round"/></svg>
  <div class="core"><div class="line"></div><div class="pill">${esc(h.name.toUpperCase())}</div><div class="line"></div></div>
  <div class="delta">Δ ${deltaOf(h)} — how far the vibe traveled</div>
  <div class="dials">${dials}</div>
  <div class="beats">${beats}</div>
  <div class="foot"><b>Full story + graph → link in bio</b><span>sixdegreesofrock.com/hinge/${h.slug}.html</span></div>
  </body></html>`;
  writeFileSync(join(OUT, `${h.slug}.html`), html);
}
console.log(`Wrote cards to ${OUT}`);
