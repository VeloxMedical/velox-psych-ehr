/* Help page: search filter, current-section highlight in the contents, print. No inline scripts (CSP). */
const $ = (s) => document.querySelector(s), $$ = (s) => [...document.querySelectorAll(s)];
const sections = $$('.hc section'), links = $$('.toc a');
const norm = (t) => t.toLowerCase().replace(/\s+/g, ' ');
const text = new Map(sections.map((s) => [s, norm(s.textContent)]));

function filter(q) {
  q = norm(q.trim());
  let shown = 0;
  sections.forEach((s) => { const hit = !q || q.split(' ').every((w) => text.get(s).includes(w)); s.hidden = !hit; if (hit) shown++; });
  links.forEach((a) => { const s = document.getElementById(a.hash.slice(1)); const sec = s && (s.closest('section') || s); a.hidden = !!(sec && sec.hidden); });
  $('#hnone').hidden = shown > 0;
}
$('#hq').addEventListener('input', (e) => filter(e.target.value));
$('#hq').addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.target.value = ''; filter(''); } });
$('#hprint').addEventListener('click', () => { $('#hq').value = ''; filter(''); window.print(); });

function mark(id) {
  links.forEach((a) => a.classList.toggle('on', a.hash === '#' + id));
  // Keep the current entry visible by scrolling the contents list only (scrollIntoView would also move the page).
  const on = $('.toc a.on'), toc = $('.toc');
  if (on && toc) { const t = on.getBoundingClientRect().top - toc.getBoundingClientRect().top + toc.scrollTop; if (t < toc.scrollTop || t > toc.scrollTop + toc.clientHeight - on.offsetHeight) toc.scrollTop = t - toc.clientHeight / 3; }
}
const io = new IntersectionObserver((es) => { const v = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]; if (v) mark(v.target.id); }, { rootMargin: '-80px 0px -65% 0px' });
sections.forEach((s) => io.observe(s));

/* Arriving from the EHR's Help link: jump to the section (or the section holding a sub-anchor) and flash it. */
function arrive() {
  const id = decodeURIComponent(location.hash.slice(1)); if (!id) return;
  const el = document.getElementById(id); if (!el) return;
  const sec = el.closest('section') || el;
  if (sec.hidden) { $('#hq').value = ''; filter(''); }
  el.scrollIntoView({ block: 'start' }); mark(sec.id);
  sec.classList.add('flash'); setTimeout(() => sec.classList.remove('flash'), 2500);
}
window.addEventListener('hashchange', arrive);
arrive();
// Web fonts and images can arrive after the jump and reflow the page, so keep the section aligned
// for the first few seconds, until the reader scrolls on their own.
let userMoved = false;
['wheel', 'touchmove', 'keydown', 'mousedown'].forEach((e) => addEventListener(e, () => { userMoved = true; }, { once: true, passive: true }));
const realign = () => { const id = location.hash.slice(1), el = id && document.getElementById(decodeURIComponent(id)); if (el && !userMoved) el.scrollIntoView({ block: 'start' }); };
window.addEventListener('load', realign);
if (document.fonts) document.fonts.ready.then(realign);
if (window.ResizeObserver) { const ro = new ResizeObserver(realign); ro.observe($('#hc')); setTimeout(() => ro.disconnect(), 4000); }
