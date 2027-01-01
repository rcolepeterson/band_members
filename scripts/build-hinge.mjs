// Build the static /hinge pages from scripts/hinge-data.mjs.
// Run: node scripts/build-hinge.mjs
// Output: FLAT hinge/index.html + hinge/<slug>.html (no nested subfolders —
// GitHub UI uploads flatten nested folders, verified 2026-12-01).
// Weekly workflow: add/edit an entry in hinge-data.mjs, flip published,
// re-run this, ship the hinge/ folder zip (plus sitemap/root when they change).
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HINGES, HINGE_COLORS, deltaOf } from './hinge-data.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GOLD = HINGE_COLORS.original;
const BLUE = HINGE_COLORS.changed;

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const anchorHref = (a) => `/graph/?anchor=${encodeURIComponent(a)}`;

const GA = `  <script async src="https://www.googletagmanager.com/gtag/js?id=G-E2SNSPFHGB"></script>
  <script>
    window.dataLayer = window.dataLayer || [];
    function gtag(){dataLayer.push(arguments);}
    gtag('js', new Date());
    var gaConfig = {};
    if (/[?&]ga_debug=1\\b/.test(location.search)) gaConfig.debug_mode = true;
    try {
      if (/[?&]internal=1\\b/.test(location.search)) localStorage.setItem('sdr-internal', '1');
      if (/[?&]internal=0\\b/.test(location.search)) localStorage.removeItem('sdr-internal');
      if (localStorage.getItem('sdr-internal') === '1') gaConfig.traffic_type = 'internal';
    } catch (e) {}
    if (/[?&]s=1\\b/.test(location.search)) {
      gaConfig.page_location = location.origin + location.pathname + '?utm_source=share&utm_medium=social';
    }
    gtag('config', 'G-E2SNSPFHGB', gaConfig);
  </script>
  <script src="/scripts/meta-pixel.js"></script>`;

const CSS = `
    :root{
      --bg:#04070d; --bg-deep:#02040a; --panel:#0d131e; --panel-solid:#121b29; --shift:#121b29; --shift-strong:#1a2739;
      --line:rgba(255,255,255,.07); --spine:rgba(237,247,255,.22); --focus:#8fe8f6; --input-border:rgba(225,244,255,.55);
      --hairline:rgba(148,190,233,.16); --hairline-strong:rgba(148,190,233,.32);
      --ink:#e8eef6; --ink-dim:#9fb2c6; --ink-faint:#7d93ab;
      --hinge-original:${GOLD}; --hinge-changed:${BLUE};
      --radius:14px;
    }
    *{box-sizing:border-box}
    html{background:var(--bg-deep)}
    body{margin:0;color:var(--ink);font-family:"Archivo",system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:antialiased;min-height:100vh;
      background:radial-gradient(1100px 620px at 50% -140px,rgba(39,120,190,.20),transparent 62%),radial-gradient(700px 480px at 88% 30%,rgba(255,180,84,.05),transparent 60%),linear-gradient(180deg,#060b16 0%,var(--bg) 34%,var(--bg-deep) 100%)}
    a{color:var(--hinge-changed)}
    :focus-visible{outline:2px solid var(--focus);outline-offset:3px}
    .wrap{max-width:1080px;margin:0 auto;padding:14px 20px 40px}
    .topbar{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap;border-bottom:1px solid var(--line);padding-bottom:16px}
    .crumb{font-size:12px;letter-spacing:.08em;color:var(--ink-faint);text-transform:uppercase}
    .crumb a{color:var(--ink-dim);text-decoration:none}
    .home-link{font-size:13px;font-weight:700;text-decoration:none;border:0;border-radius:999px;padding:8px 14px;color:var(--ink);background:var(--shift)}
    .topbar-right{display:flex;gap:8px;align-items:center;flex:none}
    .suggest-pill{font-size:13px;font-weight:800;border:0;border-radius:999px;padding:8px 14px;color:var(--hinge-original);background:rgba(255,180,84,.13);cursor:pointer;font-family:inherit}
    dialog#suggest-dialog{border:0;box-shadow:0 24px 80px rgba(0,0,0,.5);border-radius:20px;background:#0b1026;color:var(--ink);max-width:min(520px,92vw);width:100%;padding:22px}
    dialog#suggest-dialog::backdrop{background:rgba(2,6,18,.72)}
    .dialog-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px}
    .dialog-head h2{margin:0;font-size:22px}
    .dialog-close{border:0;background:var(--shift-strong);color:var(--ink);border-radius:999px;width:34px;height:34px;font-size:16px;cursor:pointer;flex:none}
    .back-link{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:800;text-decoration:none;border:0;border-radius:999px;padding:8px 14px;color:var(--ink);background:var(--shift);margin:16px 0 14px}
    .more-hinges{margin-top:24px}
    .more-hinges h3{font-size:15px;margin:0 0 10px}
    .more-list{display:grid;gap:8px}
    .more-list a:hover{background:var(--shift-strong)}
    .more-list a{display:flex;align-items:center;gap:10px;text-decoration:none;border:0;border-radius:14px;padding:12px 16px;color:var(--ink);font-size:14px;font-weight:700;background:var(--panel);min-width:0}
    .more-list a .m-delta{margin-left:auto;font-weight:900;color:var(--ink);background:var(--shift-strong);border-radius:999px;padding:5px 10px;font-size:13px;flex:none;font-variant-numeric:tabular-nums}
    .more-list a .m-head{font-weight:500;color:var(--ink-dim);font-size:12px}
    h1{font-size:clamp(26px,4vw,36px);line-height:1.08;margin:10px 0 6px;letter-spacing:.01em}
    .lede{font-size:16px;line-height:1.6;color:var(--ink-dim);max-width:44em;margin:0}
    .legend{display:flex;gap:10px;flex-wrap:wrap;margin:16px 0 0}
    .legend span{font-size:12px;font-weight:800;letter-spacing:.08em;border-radius:999px;padding:8px 13px;border:0;background:var(--panel)}
    .legend .o{color:var(--hinge-original)}
    .legend .c{color:var(--hinge-changed)}
    .grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.15fr);gap:24px;margin-top:22px;align-items:start}
    .hinge-col{position:sticky;top:18px}
    .col-label{font-size:12px;letter-spacing:.08em;font-weight:800;text-transform:uppercase}
    .col-label.o{color:var(--hinge-original)} .col-label.c{color:var(--hinge-changed)}
    .era{border-radius:var(--radius);padding:16px;margin-top:10px;background:var(--panel);border:0;min-width:0}
    .era.original .when{color:var(--hinge-original)}
    .era.changed .when{color:var(--hinge-changed)}
    .era .when{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-faint)}
    .era h2{font-size:20px;margin:6px 0 8px;line-height:1.25}
    .era ul{margin:0;padding:0;list-style:none}
    .era li{font-size:13px;line-height:1.5;color:var(--ink-dim);padding:5px 0;border-top:1px solid var(--line)}
    .era p{font-size:14px;line-height:1.6;color:var(--ink-dim);margin:10px 0 0}
    .hinge-core{display:flex;align-items:center;gap:10px;margin:14px 0}
    .hinge-core .line{flex:1;height:2px;background:var(--spine)}
    .hinge-core .core{min-width:68px;min-height:68px;border-radius:999px;background:var(--shift-strong);border:0;color:var(--ink);display:flex;align-items:center;justify-content:center;font-weight:900;font-size:12px;text-align:center;line-height:1.15;padding:10px 14px;flex:none;max-width:180px}
    .hinge-delta{text-align:center;font-size:13px;font-weight:800;color:var(--ink);letter-spacing:.04em}
    .delta-note{text-align:center;font-size:12px;color:var(--ink-faint);margin-top:4px}
    .dials{margin-top:4px;display:grid;gap:8px}
    .dial-head{display:flex;justify-content:space-between;font-size:12px;color:var(--ink-dim)}
    .dial-track{position:relative;height:12px;background:rgba(148,190,233,.10);border:0;border-radius:999px;margin-top:3px}
    .dial-span{position:absolute;top:50%;height:3px;transform:translateY(-50%);background:linear-gradient(90deg,var(--hinge-original),var(--hinge-changed))}
    .dial-dot{position:absolute;top:50%;width:14px;height:14px;border-radius:50%;border:0;box-shadow:0 0 0 2px var(--bg);transform:translate(-50%,-50%)}
    .dial-dot.o{background:var(--hinge-original)} .dial-dot.c{background:var(--hinge-changed)}
    /* YOUR Δ (Aaron, 2026-12-31): blue dot drags, tick marks our
       editorial call, white dot is the community average — hidden
       until you vote, like a Facebook poll. */
    .dial-track{touch-action:none}
    .dial-dot.c{width:18px;height:18px;cursor:grab;touch-action:none;z-index:2}
    .dial-dot.c:active{cursor:grabbing}
    .dial-dot.c:focus-visible{outline:2px solid var(--ink);outline-offset:2px}
    .dial-dot.w{background:#fff;box-shadow:0 0 0 2px #17130a;z-index:1}
    .dial-dot.w[hidden]{display:none}
    .dial-tick{position:absolute;top:50%;width:2px;height:16px;background:var(--ink-dim);transform:translate(-50%,-50%);border-radius:1px}
    .vote-box{margin-top:14px;border-top:1px solid var(--line);padding-top:12px}
    .vote-readout{font-size:14px;color:var(--ink-dim);line-height:1.55;margin:0 0 12px}
    .vote-readout strong{color:var(--ink)}
    .vote-btn{display:inline-block;padding:9px 24px;border-radius:999px;border:0;background:var(--hinge-original);color:#17130a;font-weight:800;font-size:13px;cursor:pointer;font-family:inherit}
    .vote-btn:disabled{opacity:.6;cursor:default}
    .vote-status{font-size:12px;color:var(--ink-faint);margin:8px 0 0}
    .vote-status:empty{display:none}
    .dials-payoff .fault-card,.dials-payoff .payoff{align-self:start}
    .community-readout{font-weight:700;color:var(--ink)}
    .beats{margin-top:10px}
    .beat{display:flex;gap:12px}
    .beat-rail{display:flex;flex-direction:column;align-items:center}
    .beat-dot{width:13px;height:13px;border-radius:50%;background:var(--hinge-changed);border:0;box-shadow:0 0 0 4px var(--bg);flex:none}
    .beat.turning .beat-dot{width:17px;height:17px;background:var(--hinge-original);box-shadow:0 0 0 4px rgba(255,180,84,.22)}
    .beat-line{width:3px;flex:1;min-height:16px;background:var(--spine);border-radius:2px}
    .beat-body{padding-bottom:18px}
    .beat-body h3{font-size:15px;margin:0 0 4px;line-height:1.35}
    .beat-body p{font-size:14px;line-height:1.65;color:var(--ink-dim);margin:0}
    .turning-tag{font-size:12px;letter-spacing:.12em;color:var(--hinge-original);font-weight:800}
    .payoff{margin-top:8px;border:0;border-radius:var(--radius);padding:16px;background:var(--panel-solid);min-width:0}
    .payoff h3{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-faint);margin:0 0 8px}
    .payoff p{font-size:14px;line-height:1.65;margin:0 0 8px}
    .payoff p:last-child{margin-bottom:0}
    .links{margin-top:24px;border:0;border-radius:var(--radius);padding:16px;background:var(--panel)}
    .links h3{font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-faint);margin:0 0 10px}
    .links a{display:inline-block;font-size:13px;font-weight:700;text-decoration:none;border:0;border-radius:999px;padding:8px 13px;margin:0 6px 8px 0;color:var(--ink);background:var(--shift-strong)}
    .sources{font-size:12px;color:var(--ink-faint);line-height:1.7;margin-top:16px}
    .card-list{display:grid;gap:24px;margin-top:24px}
    .hinge-card{display:flex;gap:14px;align-items:center;border:0;border-radius:var(--radius);padding:16px;background:var(--panel);min-width:0;text-decoration:none;color:var(--ink)}
    .hinge-card:hover{background:var(--shift)}
    .swatches{display:flex;flex:none}
    .swatches i{width:24px;height:40px;display:block}
    .swatches i:first-child{background:var(--hinge-original);border-radius:7px 0 0 7px}
    .swatches i:last-child{background:var(--hinge-changed);border-radius:0 7px 7px 0}
    .hinge-card h2{font-size:17px;margin:0 0 3px}
    .hinge-card p{font-size:13px;color:var(--ink-dim);margin:0;line-height:1.5}
    .hinge-card .delta{margin-left:auto;font-weight:900;color:var(--ink);background:var(--shift-strong);border-radius:999px;padding:6px 11px;font-size:15px;flex:none}
    .suggest{margin-top:24px;border:0;border-radius:var(--radius);padding:20px;background:var(--panel-solid)}
    .suggest h2{font-size:20px;margin:0 0 6px}
    .suggest p{font-size:14px;line-height:1.65;color:var(--ink-dim);margin:0 0 14px}
    .field{margin-bottom:12px}
    .field label{display:block;font-size:12px;letter-spacing:.08em;text-transform:uppercase;color:var(--ink-dim);margin-bottom:5px}
    .field input,.field textarea{width:100%;padding:10px 12px;border:1px solid var(--input-border);border-radius:10px;background:#0b111b;color:var(--ink);font-size:14px;font-family:inherit}
    .field textarea{min-height:80px;resize:vertical}
    .honeypot{position:absolute;left:-10000px;width:1px;height:1px;overflow:hidden}
    .submit{width:100%;min-height:50px;border-radius:999px;border:0;background:var(--hinge-original);color:#17130a;font-weight:800;font-size:14px;cursor:pointer}
    .submit:disabled{opacity:.6}
    #suggest-status{font-size:13px;min-height:1.2em;margin:0 0 10px}
    #suggest-status.is-success{color:#9befcf} #suggest-status.is-error{color:#ff9b9b}
    footer{margin-top:36px;border-top:1px solid var(--line);padding-top:16px;font-size:12px;color:var(--ink-faint);line-height:1.7}
    @media(max-width:760px){.grid{grid-template-columns:1fr}.hinge-col{position:static}}
    @media(max-height:1050px){.hinge-col{position:static}}
    /* FAULT-LINE LOOK (Aaron, 2026-12-09): the jagged line down the middle
       IS the hinge. Eras, beats and hinges hang off it as nodes; the Δ
       badge is a node on the crack. Graph colors, no list rows. */
    .fault{position:relative;margin-top:14px}
    .fault-svg{position:absolute;left:50%;top:0;width:60px;height:100%;margin-left:-30px;z-index:0}
    .fault-svg polyline{fill:none;stroke:var(--spine);stroke-width:3;stroke-linejoin:round;stroke-linecap:round}
    .fault-row{display:grid;grid-template-columns:minmax(0,1fr) 84px minmax(0,1fr);align-items:center;column-gap:0;row-gap:12px;margin-bottom:24px;position:relative;z-index:1}
    .fault-card{border-radius:16px;padding:20px;background:var(--panel);border:0;min-width:0;overflow-wrap:break-word}
    .fault-card.left{grid-column:1}
    .fault-card.right{grid-column:3}
    /* era row only: locked label colors, gold=original / blue=changed */
    .fault>.fault-row:first-of-type .fault-card.left .when{color:var(--hinge-original)}
    .fault>.fault-row:first-of-type .fault-card.right .when{color:var(--hinge-changed)}
    .fault-card h2{font-size:17px;margin:4px 0 6px;line-height:1.25}
    .fault-card .when{font-size:12px;letter-spacing:.08em;font-weight:800;text-transform:uppercase;color:var(--ink-faint)}
    .fault-card ul{margin:0;padding:0;list-style:none}
    .fault-card li{font-size:13px;line-height:1.45;color:var(--ink-dim);padding:3px 0;border-top:1px solid var(--line)}
    .fault-card p{font-size:13px;line-height:1.5;color:var(--ink-dim);margin:6px 0 0}
    .fault-card .tags{font-size:12px;color:var(--ink-dim);margin:6px 0 0;line-height:1.45}
    .fault-card .beat-title{font-size:14px;margin:0 0 3px;line-height:1.3}
    .fault-node{grid-column:2;justify-self:center;width:14px;height:14px;border-radius:50%;background:var(--hinge-original);border:0;box-shadow:0 0 0 6px var(--bg);flex:none}
    .fault-node.o{background:var(--hinge-original)}
    .fault-node.delta{width:64px;height:64px;background:var(--shift-strong);border:0;box-shadow:0 0 0 6px var(--bg);color:var(--ink);font-variant-numeric:tabular-nums;display:flex;align-items:center;justify-content:center;font-weight:900;font-size:18px}
    .fault-full{grid-column:1 / -1}
    .fault-note{text-align:center;font-size:12px;color:var(--ink-faint);margin:-12px 0 24px;position:relative;z-index:1}
    .tl-card h2{font-size:17px;margin:0 0 3px}
    .tl-card p{font-size:13px;color:var(--ink-dim);margin:0;line-height:1.5}
    .tl-card .tl-head{font-weight:500;color:var(--ink-dim);font-size:12px}
    .tl-head-row{display:flex;justify-content:space-between;align-items:flex-start;gap:10px}
    .tl-delta{flex:none;background:var(--shift-strong);border:0;color:var(--ink);font-weight:900;font-size:14px;border-radius:999px;padding:6px 11px;font-variant-numeric:tabular-nums}
    @media(min-width:761px){.fault-row>*{grid-row:1}}
    @media(max-width:760px){
      .fault-svg{left:26px;margin-left:-30px}
      .fault-row{grid-template-columns:52px minmax(0,1fr)}
      .fault-card{padding:16px}
      .fault-card.left,.fault-card.right{grid-column:2}
      .fault-node{grid-column:1;grid-row:1}
      .fault-node.delta{width:52px;height:52px;font-size:15px}
      .fault-full{grid-column:2}
      .dials-payoff .payoff{grid-column:2;margin-top:10px}
    }
`;

function head({ title, description, url }) {
  return `<!doctype html>
<html lang="en">
<head>
${GA}
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="color-scheme" content="dark" />
  <meta name="description" content="${esc(description)}" />
  <meta property="og:title" content="${esc(title)}" />
  <meta property="og:description" content="${esc(description)}" />
  <meta property="og:image" content="https://sixdegreesofrock.com/og-image.png" />
  <meta property="og:url" content="${esc(url)}" />
  <meta name="twitter:card" content="summary_large_image" />
  <link rel="icon" href="/favicon.ico?v=4" sizes="any" />
  <link rel="icon" type="image/svg+xml" href="/favicon.svg?v=4" />
  <link rel="icon" type="image/png" href="/favicon-32.png?v=4" sizes="32x32" />
  <link rel="icon" type="image/png" href="/favicon-96.png?v=4" sizes="96x96" />
  <link rel="icon" type="image/png" href="/favicon-16.png?v=4" sizes="16x16" />
  <link rel="apple-touch-icon" href="/apple-touch-icon.png?v=4" sizes="180x180" />
  <link rel="manifest" href="/site.webmanifest?v=4" />
  <title>${esc(title)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700;800&display=swap" rel="stylesheet" />
  <style>${CSS}</style>
</head>`;
}

function dialHtml(d, i) {
  const lo = Math.min(d.original, d.changed);
  const span = Math.abs(d.original - d.changed);
  // Gold = original, locked. Blue = changed side, draggable (Your Δ);
  // the tick keeps our editorial call visible after a drag. White =
  // community average, hidden until the visitor votes.
  return `<div class="dial" data-dial="${i}" data-original="${d.original}" data-editorial="${d.changed}">
      <div class="dial-head"><span>${esc(d.label)}</span><span class="dial-span-label">Δ ${span}</span></div>
      <div class="dial-track"><div class="dial-span" style="left:${lo}%;width:${span}%"></div><div class="dial-tick" style="left:${d.changed}%" title="Our call"></div><div class="dial-dot o" style="left:${d.original}%"></div><div class="dial-dot w" hidden></div><div class="dial-dot c" style="left:${d.changed}%" role="slider" tabindex="0" aria-label="${esc(d.label)} — drag to your call" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${d.changed}"></div></div>
    </div>`;
}

// Inline Your Δ vote script for detail pages. Results are fetched
// ONLY after voting (or on a return visit with a stored vote), so
// the community numbers are never in the page before a vote.
function voteScript(h) {
  return `<script>
(function(){
  var slug=${JSON.stringify(h.slug)};
  var editorialDelta=${deltaOf(h)};
  var dials=[].slice.call(document.querySelectorAll('.dial'));
  var values=dials.map(function(d){return Number(d.getAttribute('data-editorial'));});
  var originals=dials.map(function(d){return Number(d.getAttribute('data-original'));});
  var yourDeltaEl=document.getElementById('your-delta');
  var hiddenNote=document.getElementById('vote-hidden-note');
  var btn=document.getElementById('cast-delta');
  var status=document.getElementById('vote-status');
  var communityEl=document.getElementById('community-readout');
  function yourDelta(){return Math.round(values.reduce(function(s,v,i){return s+Math.abs(originals[i]-v);},0)/values.length);}
  function render(i){
    var d=dials[i],track=d.querySelector('.dial-track'),span=d.querySelector('.dial-span'),
        blue=d.querySelector('.dial-dot.c'),label=d.querySelector('.dial-span-label');
    blue.style.left=values[i]+'%';
    blue.setAttribute('aria-valuenow',values[i]);
    var lo=Math.min(originals[i],values[i]),w=Math.abs(originals[i]-values[i]);
    span.style.left=lo+'%';span.style.width=w+'%';
    label.textContent='Δ '+w;
    yourDeltaEl.textContent='Δ'+yourDelta();
  }
  function renderAll(){values.forEach(function(_,i){render(i);});}
  function setFromEvent(i,e){
    var rect=dials[i].querySelector('.dial-track').getBoundingClientRect();
    var pct=(e.clientX-rect.left)/rect.width*100;
    values[i]=Math.max(0,Math.min(100,Math.round(pct)));
    render(i);
  }
  dials.forEach(function(d,i){
    var track=d.querySelector('.dial-track'),blue=d.querySelector('.dial-dot.c'),dragging=false;
    track.addEventListener('pointerdown',function(e){
      dragging=true;track.setPointerCapture(e.pointerId);setFromEvent(i,e);e.preventDefault();
    });
    track.addEventListener('pointermove',function(e){if(dragging)setFromEvent(i,e);});
    track.addEventListener('pointerup',function(){dragging=false;});
    track.addEventListener('pointercancel',function(){dragging=false;});
    blue.addEventListener('keydown',function(e){
      var step=e.shiftKey?10:1;
      if(e.key==='ArrowLeft'||e.key==='ArrowDown'){values[i]=Math.max(0,values[i]-step);}
      else if(e.key==='ArrowRight'||e.key==='ArrowUp'){values[i]=Math.min(100,values[i]+step);}
      else return;
      e.preventDefault();render(i);
    });
  });
  function token(){
    var t=null;
    try{t=localStorage.getItem('hinge-voter-token');}catch(e){}
    if(!t){
      var bytes=new Uint8Array(24);crypto.getRandomValues(bytes);
      t=[].map.call(bytes,function(b){return ('0'+b.toString(16)).slice(-2);}).join('');
      try{localStorage.setItem('hinge-voter-token',t);}catch(e){}
    }
    return t;
  }
  function reveal(stats){
    if(!stats||!stats.votes)return;
    dials.forEach(function(d,i){
      var white=d.querySelector('.dial-dot.w');
      white.style.left=stats.averages[i]+'%';
      white.hidden=false;
    });
    communityEl.textContent='Editorial Δ'+editorialDelta+' · Community Δ'+stats.communityDelta+' ('+stats.votes+(stats.votes===1?' vote':' votes')+')';
    communityEl.hidden=false;
    hiddenNote.hidden=true;
    btn.textContent='Update my Δ';
  }
  function fetchStats(){
    return fetch('/api/hinge-vote?slug='+encodeURIComponent(slug))
      .then(function(r){return r.json();})
      .then(function(data){if(data&&data.ok)reveal(data);})
      .catch(function(){});
  }
  btn.addEventListener('click',function(){
    btn.disabled=true;status.textContent='Casting…';
    fetch('/api/hinge-vote',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({slug:slug,token:token(),dials:values})})
      .then(function(r){return r.json();})
      .then(function(data){
        btn.disabled=false;
        if(data&&data.ok){
          try{localStorage.setItem('hinge-vote:'+slug,JSON.stringify(values));}catch(e){}
          reveal(data);
          status.textContent='Your Δ'+data.yourDelta+' is in. Drag and re-cast any time to change it.';
        }else{
          status.textContent='That did not go through — try again in a moment.';
        }
      })
      .catch(function(){btn.disabled=false;status.textContent='That did not go through — try again in a moment.';});
  });
  // Return visit: restore your dots, then (and only then) load results.
  var stored=null;
  try{stored=JSON.parse(localStorage.getItem('hinge-vote:'+slug)||'null');}catch(e){}
  if(Array.isArray(stored)&&stored.length===values.length){
    values=stored.map(function(v){return Math.max(0,Math.min(100,Math.round(v)));});
    renderAll();
    fetchStats();
  }else{
    renderAll();
  }
})();
</script>`;
}

function eraHtml(e, cls, legend) {
  return `<div class="era ${cls}">
      <div class="when">${esc(legend)} · ${esc(e.date)}</div>
      <h2>${esc(e.label)}</h2>
      <ul>${e.tags.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>
      <p>${esc(e.blurb)}</p>
    </div>`;
}

// Jagged polyline for the fault spine: one zigzag vertex per row.
function faultSvg(rows) {
  const pts = [];
  for (let i = 0; i < rows; i++) {
    const y = rows === 1 ? 500 : Math.round((i / (rows - 1)) * 1000);
    const x = i % 2 === 0 ? 18 : 42;
    pts.push(`${i === 0 || i === rows - 1 ? 30 : x},${y}`);
  }
  return `<svg class="fault-svg" viewBox="0 0 60 1000" preserveAspectRatio="none" aria-hidden="true"><polyline points="${pts.join(' ')}" /></svg>`;
}

function hingePage(h, published) {
  const title = `The Hinge: ${h.name} — Six Degrees of Rock`;
  const url = `https://sixdegreesofrock.com/hinge/${h.slug}.html`;
  // TIGHT LAYOUT (Aaron, 2026-12-09): eras share one row, beats pair up
  // two per row, so dials + payoff clear the fold. One beat per side.
  const beatInner = (b) => `<h3 class="beat-title">${esc(b.title)}${b.turning ? ' <span class="turning-tag">TURNING POINT</span>' : ''}</h3><p>${esc(b.text)}</p>`;
  const beatRows = [];
  for (let i = 0; i < h.beats.length; i += 2) {
    const a = h.beats[i];
    const b = h.beats[i + 1];
    const turning = a.turning || (b && b.turning);
    beatRows.push(`<div class="fault-row"><div class="fault-card left">${beatInner(a)}</div><div class="fault-node${turning ? ' o' : ''}"></div>${b ? `<div class="fault-card right">${beatInner(b)}</div>` : '<div></div>'}</div>`);
  }
  const faultRows = 1 + beatRows.length + 1; // eras + beat pairs + dials/payoff — line ends at the payoff, not the footer
  return `${head({ title, description: h.headline, url })}
<body>
<div class="wrap">
  <div class="topbar">
    <div class="crumb"><a href="/">Six Degrees of Rock</a> · <a href="/hinge/">The Hinge</a> · ${esc(h.name)}</div>
    <a class="home-link" href="/graph/">Open the graph</a>
  </div>
  <a class="back-link" href="/hinge/">← All hinges</a>
  <h1>${esc(h.name)}</h1>
  <p class="lede">${esc(h.headline)}</p>
  <div class="fault">
    ${faultSvg(faultRows)}
    <div class="fault-row"><div class="fault-card left"><div class="when">Original · ${esc(h.original.date)}</div><h2>${esc(h.original.label)}</h2><p class="tags">${h.original.tags.map(esc).join(' · ')}</p><p>${esc(h.original.blurb)}</p></div><div class="fault-node delta">Δ${deltaOf(h)}</div><div class="fault-card right"><div class="when">Changed · ${esc(h.changed.date)}</div><h2>${esc(h.changed.label)}</h2><p class="tags">${h.changed.tags.map(esc).join(' · ')}</p><p>${esc(h.changed.blurb)}</p></div></div>
    <div class="fault-note">Δ ${deltaOf(h)} — how far the vibe traveled. Δ is our editorial score — the average movement across the dials below. <span class="community-readout" id="community-readout" hidden></span></div>
    ${beatRows.join('\n')}
    <div class="fault-row dials-payoff"><div class="fault-card left"><div class="dials">${h.dials.map(dialHtml).join('\n')}</div>
      <div class="vote-box">
        <p class="vote-readout">Drag the blue dots to where <strong>you</strong> think the sound landed. Your Δ: <strong id="your-delta">Δ${deltaOf(h)}</strong>. <span id="vote-hidden-note">The community Δ is hidden until you vote.</span></p>
        <button class="vote-btn" id="cast-delta" type="button">Cast my Δ</button>
        <p class="vote-status" id="vote-status" role="status"></p>
      </div></div><div class="fault-node o"></div><div class="payoff">
        <h3>Why this isn’t just a connection</h3>
        <p><strong>What the graph alone says:</strong> ${esc(h.payoff.graphSays)}</p>
        <p><strong>What the story adds:</strong> ${esc(h.payoff.storyAdds)}</p>
      </div></div>
  </div>
  <div class="links">
    <h3>Branch off in the graph</h3>
    ${h.graphLinks.map((l) => `<a href="${anchorHref(l.anchor)}">${esc(l.label)}</a>`).join('')}
  </div>
  <div class="more-hinges">
    <h3>More hinges</h3>
    <div class="more-list">
    ${published.filter((o) => o.slug !== h.slug).map((o) => `<a href="/hinge/${o.slug}.html"><span>${esc(o.name)}<br><span class="m-head">${esc(o.headline)}</span></span><span class="m-delta">Δ ${deltaOf(o)}</span></a>`).join('\n')}
    </div>
    <p><a href="/hinge/">← Back to all hinges</a></p>
  </div>
  <p class="sources">Sources: ${h.sources.map((s) => `<a href="${esc(s.url)}">${esc(s.label)}</a>`).join(' · ')}. Story text is our original summary of the widely retold version — never a transcript. <a href="/hinge/#suggest">Suggest the next hinge</a>.</p>
  <footer>Six Degrees of Rock — Global to local, connected. <a href="/hinge/">All hinges</a> · <a href="/graph/">Bands Connections</a> · <a href="/daily/">Daily Chain</a></footer>
</div>
${voteScript(h)}
<script type="module" src="/scripts/floater-nav.mjs"></script>
</body>
</html>
`;
}

function indexPage(published) {
  const title = 'The Hinge — Six Degrees of Rock';
  const url = 'https://sixdegreesofrock.com/hinge/';
  const newestFirst = [...published].reverse();
  const rows = newestFirst.map((h, i) => {
    const side = i % 2 === 0 ? 'left' : 'right';
    return `<div class="fault-row"><div class="fault-card tl-card ${side}"><a href="/hinge/${h.slug}.html" style="text-decoration:none;color:inherit;display:block"><div class="tl-head-row"><h2>${esc(h.name)}</h2><span class="tl-delta">Δ${deltaOf(h)}</span></div><p>${esc(h.original.label)} → ${esc(h.changed.label)}</p><p class="tl-head">${esc(h.headline)}</p></a></div><div class="fault-node o"></div><div></div></div>`;
  }).join('\n');
  return `${head({ title, description: 'The Hinge: a weekly story about one band that changed its sound completely. One side is the old sound, the other is the new sound — the band is the hinge in the middle.', url })}
<body>
<!-- Netlify form registration: this hidden duplicate lets Netlify register
     the "hinge-suggestion" form at deploy time. The visible form below
     POSTs urlencoded to the site root with form-name=hinge-suggestion. -->
<form name="hinge-suggestion" data-netlify="true" netlify-honeypot="bot-field" hidden>
  <input type="text" name="hinge-name" />
  <input type="text" name="hinge-original" />
  <input type="text" name="hinge-changed" />
  <textarea name="hinge-why"></textarea>
  <input type="email" name="hinge-email" />
</form>
<div class="wrap">
  <div class="topbar">
    <div class="crumb"><a href="/">Six Degrees of Rock</a> · The Hinge</div>
    <div class="topbar-right">
      <a class="home-link" href="/graph/">Open the graph</a>
      <button class="suggest-pill" type="button" id="suggest-open">Suggest a hinge</button>
    </div>
  </div>
  <h1>The Hinge</h1>
  <p class="lede">A weekly story about one band that changed its sound completely. You don’t play it — you read it. One side is the old sound. The other side is the new sound. The band is the hinge in the middle. One new band each week.</p>
  <div class="legend"><span class="o">● ORIGINAL — the side everyone knew</span><span class="c">● CHANGED — the other side</span></div>
  <div class="fault">
    ${faultSvg(newestFirst.length)}
    ${rows}
  </div>
  <p class="fault-note">One new hinge a week — the line keeps growing.</p>

  <dialog id="suggest-dialog" aria-labelledby="suggest-title">
    <div class="dialog-head">
      <h2 id="suggest-title">Suggest a hinge</h2>
      <button class="dialog-close" type="button" id="suggest-close" aria-label="Close">✕</button>
    </div>
    <p>Know a band or artist who flipped? Tell us the two eras. Suggestions feed the weekly queue — and if the band or musician you name is missing from the graph, they go on the sweep list to be added.</p>
    <form id="suggest-form" name="hinge-suggestion" method="POST" data-netlify="true" netlify-honeypot="bot-field" action="/hinge/?suggested=thanks">
      <input type="hidden" name="form-name" value="hinge-suggestion" />
      <p class="honeypot" aria-hidden="true"><label>Don’t fill this out: <input name="bot-field" /></label></p>
      <div class="field"><label for="hinge-name">Band or artist</label><input id="hinge-name" name="hinge-name" type="text" required placeholder="e.g. David Bowie" /></div>
      <div class="field"><label for="hinge-original">Original side — the one everyone knew</label><input id="hinge-original" name="hinge-original" type="text" required placeholder="Album / era + year" /></div>
      <div class="field"><label for="hinge-changed">Changed side</label><input id="hinge-changed" name="hinge-changed" type="text" required placeholder="Album / era + year" /></div>
      <div class="field"><label for="hinge-why">What’s the story? (the turning point)</label><textarea id="hinge-why" name="hinge-why" required placeholder="What happened between the two sides?"></textarea></div>
      <div class="field"><label for="hinge-email">Your email (optional)</label><input id="hinge-email" name="hinge-email" type="email" autocomplete="email" placeholder="you@example.com" /></div>
      <p id="suggest-status" aria-live="polite"></p>
      <button class="submit" type="submit" id="suggest-submit">Send suggestion</button>
    </form>
  </dialog>
  <footer>Six Degrees of Rock — Global to local, connected. <a href="/graph/">Bands Connections</a> · <a href="/daily/">Daily Chain</a> · <a href="/genre-graph/">Genre Graph</a></footer>
</div>
<script>
(function(){
  var form=document.getElementById('suggest-form');
  var statusEl=document.getElementById('suggest-status');
  var btn=document.getElementById('suggest-submit');
  var dlg=document.getElementById('suggest-dialog');
  var openBtn=document.getElementById('suggest-open');
  var closeBtn=document.getElementById('suggest-close');
  if(openBtn&&dlg) openBtn.addEventListener('click',function(){ dlg.showModal(); });
  if(closeBtn&&dlg) closeBtn.addEventListener('click',function(){ dlg.close(); });
  if(dlg) dlg.addEventListener('click',function(ev){ if(ev.target===dlg) dlg.close(); });
  if(!form) return;
  form.addEventListener('submit',function(ev){
    ev.preventDefault();
    btn.disabled=true;
    statusEl.className=''; statusEl.textContent='Sending…';
    var data=new URLSearchParams(new FormData(form)).toString();
    fetch('/',{method:'POST',headers:{'Content-Type':'application/x-www-form-urlencoded'},body:data})
      .then(function(r){ if(!r.ok) throw new Error('bad status'); statusEl.className='is-success'; statusEl.textContent='Thanks — your hinge is in the queue. If they’re missing from the graph, they’re on the sweep list now.'; form.reset(); })
      .catch(function(){ statusEl.className='is-error'; statusEl.textContent='Couldn’t send right now. Check your connection and try again.'; })
      .finally(function(){ btn.disabled=false; });
  });
})();
</script>
<script type="module" src="/scripts/floater-nav.mjs"></script>
</body>
</html>
`;
}

const published = HINGES.filter((h) => h.published);
mkdirSync(join(ROOT, 'hinge'), { recursive: true });
writeFileSync(join(ROOT, 'hinge', 'index.html'), indexPage(published));
for (const h of published) {
  writeFileSync(join(ROOT, 'hinge', `${h.slug}.html`), hingePage(h, published));
}
console.log(`Built /hinge index + ${published.length} hinge pages: ${published.map((h) => h.slug).join(', ')}`);
