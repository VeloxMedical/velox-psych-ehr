/* Busy buttons, app-wide.
 *
 * Any server request (fetch) that starts within a moment of a button click or a form
 * submit marks that button busy: it is disabled, shows a spinner and is announced as busy
 * to screen readers until every request it started has finished. Requests the button's
 * handler chains one after another keep it busy throughout. It works for every page that
 * loads this script, for every button, including ones added later; no per-button code.
 *
 * Background requests (address suggestions, patient search while typing, keep-alive,
 * health checks) are not started by a click, so they never touch a button.
 * Opt a button out with data-nobusy.
 */
(() => {
  if (window.__veloxBusy) return;
  window.__veloxBusy = true;

  const WINDOW_MS = 1200;   // a request this soon after a click belongs to that button
  const SETTLE_MS = 120;    // brief wait so a chained follow-up request doesn't flicker the button
  const SEL = 'button, input[type=submit], input[type=button], a.btn, [role=button]';
  let armed = null, armedAt = 0;
  const state = new WeakMap(); // button -> { n, timer, wasDisabled }

  const st = document.createElement('style');
  st.textContent = `
  .is-busy{position:relative;cursor:progress!important;pointer-events:none}
  .is-busy::before{content:"";display:inline-block;width:.9em;height:.9em;margin:0 .45em -.12em 0;border:2px solid currentColor;border-right-color:transparent;border-radius:50%;animation:vbspin .7s linear infinite;box-sizing:border-box;vertical-align:baseline}
  .is-busy[disabled]{opacity:.85}
  @keyframes vbspin{to{transform:rotate(360deg)}}
  @media (prefers-reduced-motion:reduce){.is-busy::before{animation-duration:2s}}`;
  (document.head || document.documentElement).appendChild(st);

  const arm = (el) => { if (!el || el.hasAttribute('data-nobusy')) return; armed = el; armedAt = Date.now(); };

  // Capture phase: runs before the app's own click handlers. A busy button swallows clicks.
  document.addEventListener('click', (e) => {
    const b = e.target.closest?.(SEL);
    if (!b) return;
    if (b.classList.contains('is-busy')) { e.preventDefault(); e.stopImmediatePropagation(); return; }
    arm(b);
  }, true);
  document.addEventListener('submit', (e) => {
    const f = e.target;
    arm(e.submitter || f.querySelector('button[type=submit], button:not([type]), input[type=submit]'));
  }, true);

  function start(b) {
    let s = state.get(b);
    if (!s) { s = { n: 0, timer: 0, wasDisabled: b.disabled }; state.set(b, s); }
    clearTimeout(s.timer);
    if (s.n++ === 0 && !b.classList.contains('is-busy')) {
      s.wasDisabled = !!b.disabled;
      b.classList.add('is-busy'); b.setAttribute('aria-busy', 'true');
      if ('disabled' in b) b.disabled = true;
    }
  }
  function finish(b) {
    const s = state.get(b); if (!s) return;
    s.n = Math.max(0, s.n - 1);
    if (b === armed || armed === null) { armed = b; armedAt = Date.now(); } // a chained request right after this one stays with b
    if (s.n) return;
    s.timer = setTimeout(() => {
      if (s.n) return;
      b.classList.remove('is-busy'); b.removeAttribute('aria-busy');
      if ('disabled' in b && !s.wasDisabled) b.disabled = false;
      state.delete(b);
      if (armed === b) armed = null;
    }, SETTLE_MS);
  }

  const orig = window.fetch.bind(window);
  window.fetch = function (input, init) {
    const b = armed && Date.now() - armedAt < WINDOW_MS && armed.isConnected ? armed : null;
    if (!b) return orig(input, init);
    start(b);
    let p;
    try { p = orig(input, init); } catch (err) { finish(b); throw err; }
    // Finish once the body has been read, not just when headers arrive.
    return p.then((r) => {
      const done = () => finish(b);
      try {
        const wrap = (fn) => function (...a) { return fn.apply(this, a).finally(done); };
        let read = false;
        for (const m of ['json', 'text', 'blob', 'arrayBuffer', 'formData']) {
          const f = r[m]; if (typeof f !== 'function') continue;
          r[m] = function (...a) { read = true; return wrap(f).apply(r, a); };
        }
        setTimeout(() => { if (!read) done(); }, 0); // callers that never read the body
      } catch { done(); }
      return r;
    }, (err) => { finish(b); throw err; });
  };
})();
