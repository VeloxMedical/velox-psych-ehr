/* Sortable tables, everywhere in the app.
   Any <table> with a <thead> gets clickable column headers: first click sorts ascending, the next
   click descending. The choice is remembered per table (by its card heading and column names) and
   re-applied whenever the table is drawn again, so it stays put when the list refreshes.
   Opt out with <table data-nosort> or <th data-nosort>; give a cell an exact sort value with
   <td data-sort="...">. Rows that span the whole table (detail rows) stay under the row above. */

const STORE = 'vpe.sort';
let mem = {};
const load = () => { try { return JSON.parse(localStorage.getItem(STORE) || '{}'); } catch { return mem; } };
const save = (s) => { mem = s; try { localStorage.setItem(STORE, JSON.stringify(s)); } catch { /* storage blocked: keep in memory */ } };

const headTexts = (t) => [...t.tHead.rows[0].cells].map((th) => th.textContent.trim());
function tableKey(t) {
  const card = t.closest('.card, .pcard, #mod, section');
  const h = card?.querySelector('h1, h2, h3, .mh')?.textContent.trim() || '';
  return `${location.pathname}|${h}|${headTexts(t).join('·')}`;
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
/** A comparable value for a cell: [kind, value]. Empty cells sort last either way. */
export function valueOf(td) {
  if (!td) return ['e', ''];
  const raw = (td.dataset.sort ?? td.textContent).trim();
  if (!raw || raw === '—' || raw === '-') return ['e', ''];
  let m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:,?\s+(\d{1,2}):(\d{2})(?::\d{2})?\s*([AP]M)?)?/i.exec(raw);
  if (m) {
    let h = +(m[4] || 0); if (m[6]) h = (h % 12) + (/p/i.test(m[6]) ? 12 : 0);
    return ['n', Date.UTC(+m[3], +m[1] - 1, +m[2], h, +(m[5] || 0))];
  }
  m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw); if (m) return ['n', Date.UTC(+m[1], +m[2] - 1, +m[3])];
  m = /^([A-Z][a-z]{2})[a-z]*\.? (\d{1,2}),? (\d{4})/.exec(raw); if (m && m[1].toLowerCase() in MONTHS) return ['n', Date.UTC(+m[3], MONTHS[m[1].toLowerCase()], +m[2])];
  m = /^(\d{1,2}):(\d{2})\s*([AP]M)\b/i.exec(raw); if (m) return ['n', ((+m[1] % 12) + (/p/i.test(m[3]) ? 12 : 0)) * 60 + +m[2]];
  m = /^(\()?(-)?\$?(-)?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?\)?%?(?:\s|$)/.exec(raw);
  if (m) { const n = parseFloat(m[4].replace(/,/g, '') + (m[5] || '')); return ['n', m[1] || m[2] || m[3] ? -n : n]; }
  return ['s', raw.toLowerCase()];
}
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });
export function cmp(a, b) {
  if (a[0] === 'e' || b[0] === 'e') return a[0] === b[0] ? 0 : a[0] === 'e' ? 1 : -1;
  if (a[0] === 'n' && b[0] === 'n') return a[1] - b[1];
  return collator.compare(String(a[1]), String(b[1]));
}

let busy = false;
function sortTable(t, label, dir) {
  const body = t.tBodies[0]; if (!body) return;
  const ths = [...t.tHead.rows[0].cells], col = ths.findIndex((th) => th.dataset.label === label);
  ths.forEach((th, i) => {
    if (!th.classList.contains('sortable')) return;
    th.setAttribute('aria-sort', i === col ? (dir === 'asc' ? 'ascending' : 'descending') : 'none');
    th.querySelector('.si').textContent = i === col ? (dir === 'asc' ? '▲' : '▼') : '';
  });
  if (col < 0) return;
  const width = ths.length, groups = [];
  for (const tr of body.rows) {
    const full = tr.cells.length === 1 && (tr.cells[0].colSpan || 1) >= width;
    if (full && groups.length) groups[groups.length - 1].rows.push(tr);
    else groups.push({ rows: [tr], v: valueOf(tr.cells[col]), i: groups.length });
  }
  if (groups.length < 2) return;
  groups.sort((a, b) => { const c = cmp(a.v, b.v); const d = (a.v[0] === 'e' || b.v[0] === 'e') ? c : dir === 'asc' ? c : -c; return d || a.i - b.i; });
  busy = true;
  const frag = document.createDocumentFragment();
  groups.forEach((g) => g.rows.forEach((r) => frag.append(r)));
  body.append(frag);
  queueMicrotask(() => { busy = false; });
}

function apply(t) {
  const st = load()[t.dataset.sortKey];
  if (st) sortTable(t, st.col, st.dir);
}

const seen = new WeakSet();
function enhance(t) {
  if (seen.has(t) || t.hasAttribute('data-nosort') || !t.tHead?.rows.length || !t.tBodies.length) return;
  seen.add(t);
  t.dataset.sortKey = tableKey(t);
  for (const th of t.tHead.rows[0].cells) {
    const label = th.textContent.trim();
    if (!label || th.hasAttribute('data-nosort')) continue;
    th.dataset.label = label; th.classList.add('sortable'); th.tabIndex = 0; th.setAttribute('aria-sort', 'none'); th.title = 'Sort by ' + label;
    const si = document.createElement('span'); si.className = 'si'; si.setAttribute('aria-hidden', 'true'); th.append(si);
    const go = () => {
      const all = load(), cur = all[t.dataset.sortKey];
      const dir = cur && cur.col === label && cur.dir === 'asc' ? 'desc' : 'asc';
      all[t.dataset.sortKey] = { col: label, dir }; save(all);
      sortTable(t, label, dir);
    };
    th.addEventListener('click', (e) => { if (!e.target.closest('a, button, input, select, label')) go(); });
    th.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
  }
  apply(t);
}

/** Watch the page: new tables get sortable headers; a table whose rows are redrawn gets its sort back. */
export function initSortableTables(root = document.body) {
  let queued = false; const redraw = new Set();
  const run = () => {
    queued = false;
    root.querySelectorAll('table').forEach(enhance);
    redraw.forEach((t) => { if (t.isConnected) apply(t); }); redraw.clear();
  };
  new MutationObserver((muts) => {
    if (busy) return;
    for (const m of muts) {
      const t = m.target.closest?.('table');
      if (t && seen.has(t) && m.target.closest('tbody')) redraw.add(t);
    }
    if (!queued) { queued = true; requestAnimationFrame(run); }
  }).observe(root, { childList: true, subtree: true });
  run();
}
