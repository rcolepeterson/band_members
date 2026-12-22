// Shared floating toolbar for game + genre-graph pages (Aaron, 2026-12-22):
// same slim 5-button floater as the graph home, so no game is a dead end.
// Search/Saucer/Home jump to the graph (panel param opens the right card),
// Games opens a sheet listing every game, Profile opens sign-in/claim/legal.
const GAMES = [
  ['Rawkle', '/rawkle/', 'Name the band in six tries'],
  ['Daily Chain', '/daily/', 'Connect two bands'],
  ['Cards', '/cards/', 'Six Degrees, dealt as cards'],
  ['Fantasy', '/fantasy/', 'Draft 5 picks · $100 cap'],
  ['The Hinge', '/hinge/', 'Who connects two bands?'],
  ['Genre Graph', '/genre-graph/', 'Every genre, threaded'],
];
const ICONS = {
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5 5"/>',
  saucer: '<path d="M9 11.5a5 4.6 0 0 1 10 0"/><circle cx="14" cy="8.6" r="1" fill="currentColor" stroke="none"/><ellipse cx="14" cy="13.5" rx="12.5" ry="4"/><circle cx="7.5" cy="13.8" r=".9" fill="currentColor" stroke="none"/><circle cx="14" cy="15" r=".9" fill="currentColor" stroke="none"/><circle cx="20.5" cy="13.8" r=".9" fill="currentColor" stroke="none"/><path d="M9.5 19.5h.01M14 20.8h.01M18.5 19.5h.01" stroke-width="2.2"/>',
  home: '<path d="m4 11 8-7 8 7"/><path d="M6.5 9.5V20h11V9.5"/>',
  games: '<rect x="3" y="8" width="18" height="10" rx="5"/><path d="M8 11v4M6 13h4"/><circle cx="16" cy="11.5" r=".9" fill="currentColor" stroke="none"/><circle cx="18.5" cy="14" r=".9" fill="currentColor" stroke="none"/>',
  profile: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c1.4-3.2 4-4.8 7-4.8s5.6 1.6 7 4.8"/>',
};
function icon(name) {
  const vb = name === 'saucer' ? '0 0 28 24' : '0 0 24 24';
  return `<svg width="21" height="19" viewBox="${vb}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;
}
export function floaterHtml(pathname = '/') {
  const here = pathname.endsWith('/') ? pathname : pathname + '/';
  const gameRows = GAMES.map(([name, href, desc]) =>
    `<a class="sdr-floater-row${here.startsWith(href) ? ' is-here' : ''}" href="${href}"><span class="sdr-floater-row-name">${name}</span><span class="sdr-floater-row-desc">${desc}</span></a>`).join('');
  return `
  <div class="sdr-floater-sheet" data-sdr-sheet="games" hidden>
    <div class="sdr-floater-sheet-head">Games</div>${gameRows}
  </div>
  <div class="sdr-floater-sheet" data-sdr-sheet="profile" hidden>
    <div class="sdr-floater-sheet-head">Profile</div>
    <a class="sdr-floater-row" href="/?panel=profile"><span class="sdr-floater-row-name">Sign in</span><span class="sdr-floater-row-desc">On the graph home</span></a>
    <a class="sdr-floater-row" href="/?panel=profile"><span class="sdr-floater-row-name">Claim your node</span><span class="sdr-floater-row-desc">In a band? Add or edit your bands yourself</span></a>
    <div class="sdr-floater-legal"><a href="/privacy.html">Privacy Policy</a> · <a href="/terms.html">Terms</a></div>
  </div>
  <nav class="sdr-floater" aria-label="Six Degrees">
    <a href="/?panel=search">${icon('search')}<span>Search</span></a>
    <a href="/?panel=saucer">${icon('saucer')}<span>Saucer</span></a>
    <a href="/">${icon('home')}<span>Home</span></a>
    <button type="button" data-sdr-toggle="games" aria-expanded="false">${icon('games')}<span>Games</span></button>
    <button type="button" data-sdr-toggle="profile" aria-expanded="false">${icon('profile')}<span>Profile</span></button>
  </nav>`;
}
export const FLOATER_CSS = `
  body { padding-bottom: 104px !important; }
  .sdr-floater, .sdr-floater-sheet { box-sizing: border-box; }
  .sdr-floater { position: fixed; left: 50%; transform: translateX(-50%);
    bottom: calc(18px + env(safe-area-inset-bottom, 0px)); z-index: 9990;
    width: min(372px, calc(100vw - 24px)); display: flex; justify-content: space-around;
    background: rgba(28,28,30,.92); backdrop-filter: blur(14px);
    border: 1px solid rgba(255,255,255,.09); border-radius: 999px;
    padding: 5px 6px; box-shadow: 0 10px 34px rgba(0,0,0,.5);
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif; }
  .sdr-floater a, .sdr-floater button { flex: 1; min-height: 40px; display: flex;
    flex-direction: column; align-items: center; justify-content: center; gap: 1px;
    color: #d8d8dc; background: none; border: 0; cursor: pointer;
    font-size: 10.5px; font-weight: 600; text-decoration: none; border-radius: 999px; }
  .sdr-floater a:hover, .sdr-floater button:hover,
  .sdr-floater button[aria-expanded="true"] { color: #ffc978; }
  .sdr-floater-sheet { position: fixed; left: 50%; transform: translateX(-50%);
    bottom: calc(84px + env(safe-area-inset-bottom, 0px)); z-index: 9989;
    width: min(372px, calc(100vw - 24px)); max-height: min(70dvh, 520px); overflow-y: auto;
    background: #232326; color: #eee; border: 1px solid rgba(255,255,255,.09);
    border-radius: 22px; padding: 14px 10px 10px; box-shadow: 0 16px 44px rgba(0,0,0,.55);
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif; scrollbar-width: none; }
  .sdr-floater-sheet::-webkit-scrollbar { display: none; }
  .sdr-floater-sheet-head { font-size: 13px; font-weight: 700; letter-spacing: .04em;
    padding: 2px 12px 8px; color: #fff; }
  .sdr-floater-row { display: flex; flex-direction: column; gap: 1px; padding: 9px 12px;
    border-radius: 14px; text-decoration: none; }
  .sdr-floater-row:hover { background: rgba(255,255,255,.05); }
  .sdr-floater-row-name { font-size: 15px; font-weight: 650; color: #f2f2f4; }
  .sdr-floater-row:hover .sdr-floater-row-name { color: #ffc978; text-shadow: 0 0 12px rgba(255,201,120,.55); }
  .sdr-floater-row.is-here .sdr-floater-row-name { color: #ffc978; }
  .sdr-floater-row-desc { font-size: 12.5px; color: #a7a7ad; }
  /* Make room: dialogs/modals clear the floater instead of sliding under it. */
  .feedback-card, .rules-card, .rules-sheet, .options-sheet, .inspect-sheet,
  .gameover-card, .overlay .sheet {
    max-height: calc(100dvh - 118px) !important; overflow-y: auto !important;
    margin-bottom: 86px !important; scrollbar-width: none; }
  .sdr-floater-legal { font-size: 11.5px; color: #8b8b91; padding: 10px 12px 4px; }
  .sdr-floater-legal a { color: #a7a7ad; text-decoration: none; }
`;
if (typeof document !== 'undefined' && !document.querySelector('.sdr-floater')) {
  const style = document.createElement('style');
  style.textContent = FLOATER_CSS;
  document.head.appendChild(style);
  const wrap = document.createElement('div');
  wrap.innerHTML = floaterHtml(location.pathname);
  document.body.append(...wrap.childNodes);
  const sheets = document.querySelectorAll('[data-sdr-sheet]');
  const toggles = document.querySelectorAll('[data-sdr-toggle]');
  const closeAll = () => {
    sheets.forEach(s => { s.hidden = true; });
    toggles.forEach(t => t.setAttribute('aria-expanded', 'false'));
  };
  toggles.forEach(t => t.addEventListener('click', e => {
    e.stopPropagation();
    const sheet = document.querySelector(`[data-sdr-sheet="${t.dataset.sdrToggle}"]`);
    const open = sheet.hidden;
    closeAll();
    sheet.hidden = !open;
    t.setAttribute('aria-expanded', String(open));
  }));
  document.addEventListener('click', e => {
    if (!e.target.closest('.sdr-floater-sheet')) closeAll();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeAll(); });
}
