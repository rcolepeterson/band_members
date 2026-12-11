/* Meta Pixel, sitewide (2026-12-10). One verified dataset
   (4276429849244332, "Six Degrees of Rock Website"), one loader for
   every public page, so the id and the event rules live in one file.
   Id-only init: no contact data, automatic matching stays off.

   Two deliberate no-fire cases:
   - Framed pages. The Rawkle ad landings embed /rawkle/ in an iframe;
     the landing (top page) counts the visit and fires RawkleAdSolve,
     the framed game must not add a second PageView or a duplicate
     game event. Normal top-level Rawkle counts normally.
   - Token-bearing links (?invite= / ?match= challenge tokens, and
     token/code/confirm/email if one ever lands on a public page).
     A PageView carries the page URL, so those loads skip the pixel
     entirely rather than hand Meta a live token.

   window.metaPixelMirror(gaName, params) mirrors only the verified
   GA actions below, called from the same helpers that fire GA (so
   their once-per-run guards apply to Meta too):
     account_signup  -> CompleteRegistration (standard)
     reminder_signup -> Lead (standard; skipped when the server says
                        already_on, where the surface knows that)
     game_completed  -> GameCompleted (custom)
   RawkleAdSolve stays in the two ad landings, guarded there.
   Params pass an allowlist: game/mode/result/counts and campaign
   tags only -- never email, account ids, typed text, answers, or
   search queries, even if a future GA call grows such a field. */
(function () {
  if (window.top !== window.self) return;
  if (/[?&](invite|match|token|code|confirm|email)=/.test(location.search)) return;
  if (window.fbq) return;
  !function(f,b,e,v,n,t,s)
  {if(f.fbq)return;n=f.fbq=function(){n.callMethod?
  n.callMethod.apply(n,arguments):n.queue.push(arguments)};
  if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';
  n.queue=[];t=b.createElement(e);t.async=!0;
  t.src=v;s=b.getElementsByTagName(e)[0];
  s.parentNode.insertBefore(t,s)}(window, document,'script',
  'https://connect.facebook.net/en_US/fbevents.js');
  fbq('init', '4276429849244332');
  fbq('track', 'PageView');

  var EVENTS = {
    account_signup: ['track', 'CompleteRegistration'],
    reminder_signup: ['track', 'Lead'],
    game_completed: ['trackCustom', 'GameCompleted']
  };
  var ALLOWED = ['game', 'mode', 'method', 'where', 'result', 'status',
    'moves_count', 'moves_used', 'par', 'puzzle_id',
    'signup_source', 'signup_medium', 'signup_campaign'];
  window.metaPixelMirror = function (name, params) {
    try {
      var ev = EVENTS[name];
      if (!ev || typeof window.fbq !== 'function') return;
      params = params || {};
      if (name === 'reminder_signup' && params.status === 'already_on') return;
      var clean = {};
      ALLOWED.forEach(function (k) {
        var v = params[k];
        if (typeof v === 'number' && isFinite(v)) clean[k] = v;
        else if (typeof v === 'string' && v) clean[k] = v.slice(0, 80);
      });
      window.fbq(ev[0], ev[1], clean);
    } catch (e) { /* measurement must never break the page */ }
  };
})();
