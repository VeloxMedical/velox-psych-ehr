/* Searchable patient picker. Renders a text box plus a hidden input whose id the form reads
   (so `$('#ap_p').value` is still the chosen patient id). Type a name, MRN, phone or DOB. */
import { esc, api } from './ui.js';

const label = (p) => `${p.last}, ${p.first}`;
const dob = (d) => (d ? `${String(d).slice(5, 7)}/${String(d).slice(8, 10)}/${String(d).slice(0, 4)}` : '');
const norm = (s) => String(s || '').toLowerCase();
/** 03/04/1977 or 3/4/77 → 1977-03-04 so the server can match a DOB. */
const isoDob = (q) => { const m = q.trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/); if (!m) return q.trim(); let y = +m[3]; if (m[3].length === 2) y += y > +String(new Date().getFullYear()).slice(2) ? 1900 : 2000; return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`; };

let getList = () => [];
const found = new Map(); // patients returned by server searches, by id

export function ptPicker(id, list, selected = '') {
  const p = list.find((x) => x.id === selected);
  return `<div class="ptpick" data-ptpick="${id}"><input type="hidden" id="${id}" value="${p ? esc(p.id) : ''}">
  <input type="text" id="${id}_q" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${id}_list" autocomplete="off" placeholder="Type a name, MRN, phone or DOB" value="${p ? esc(`${label(p)} · ${p.mrn}`) : ''}">
  <ul class="ptpick-list" id="${id}_list" role="listbox" hidden></ul></div>`;
}

function matches(q) {
  const t = norm(q).trim(); if (!t) return [];
  const words = t.split(/[\s,]+/).filter(Boolean), d = isoDob(q), digits = t.replace(/\D/g, '');
  const all = new Map(getList().map((p) => [p.id, p])); for (const [k, v] of found) if (!all.has(k)) all.set(k, v);
  return [...all.values()].filter((p) => {
    const hay = norm(`${p.first} ${p.last} ${p.last}, ${p.first} ${p.mrn}`);
    return words.every((w) => hay.includes(w)) || String(p.dob).startsWith(d) || (digits.length >= 4 && String(p.phone || '').replace(/\D/g, '').includes(digits));
  }).sort((a, b) => (label(a) < label(b) ? -1 : 1)).slice(0, 30);
}

function show(box, q) {
  const ul = box.querySelector('ul'), inp = box.querySelector('input[type=text]');
  const hits = matches(q);
  ul.innerHTML = hits.length ? hits.map((p, i) => `<li role="option" id="${box.dataset.ptpick}_o${i}" data-pid="${esc(p.id)}" class="${i === 0 ? 'on' : ''}"><b>${esc(label(p))}</b><span>DOB ${dob(p.dob)} · ${esc(p.mrn)}${p.status === 'Inactive' ? ' · Inactive' : ''}</span></li>`).join('')
    : `<li class="none">${q.trim().length < 2 ? 'Keep typing…' : 'No matching patient'}</li>`;
  ul.hidden = !q.trim(); inp.setAttribute('aria-expanded', String(!ul.hidden));
}
function choose(box, li) {
  const all = [...getList(), ...found.values()], p = all.find((x) => x.id === li.dataset.pid); if (!p) return;
  box.querySelector('input[type=hidden]').value = p.id;
  box.querySelector('input[type=text]').value = `${label(p)} · ${p.mrn}`;
  box.querySelector('ul').hidden = true;
  box.querySelector('input[type=hidden]').dispatchEvent(new Event('change', { bubbles: true }));
}

export function initPtPicker(listFn) {
  getList = listFn;
  let timer, seq = 0;
  document.addEventListener('input', (e) => {
    const box = e.target.closest?.('[data-ptpick]'); if (!box || e.target.type !== 'text') return;
    box.querySelector('input[type=hidden]').value = '';
    const q = e.target.value; show(box, q);
    clearTimeout(timer);
    if (q.trim().length < 2) return;
    timer = setTimeout(async () => {
      const my = ++seq;
      try {
        const rows = await api('GET', `/api/patients?status=All&q=${encodeURIComponent(isoDob(q))}`);
        for (const p of rows) found.set(p.id, p);
        if (my === seq && e.target.value === q && document.activeElement === e.target) show(box, q);
      } catch { /* the local list still works */ }
    }, 250);
  });
  document.addEventListener('keydown', (e) => {
    const box = e.target.closest?.('[data-ptpick]'); if (!box || e.target.type !== 'text') return;
    const ul = box.querySelector('ul'), opts = [...ul.querySelectorAll('li[data-pid]')], cur = opts.findIndex((o) => o.classList.contains('on'));
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault(); if (ul.hidden) return show(box, e.target.value);
      const n = opts.length ? (cur + (e.key === 'ArrowDown' ? 1 : -1) + opts.length) % opts.length : -1;
      opts.forEach((o, i) => o.classList.toggle('on', i === n)); if (n >= 0) { opts[n].scrollIntoView({ block: 'nearest' }); e.target.setAttribute('aria-activedescendant', opts[n].id); }
    } else if (e.key === 'Enter' && !ul.hidden && opts[cur]) { e.preventDefault(); choose(box, opts[cur]); }
    else if (e.key === 'Escape' && !ul.hidden) { e.preventDefault(); e.stopPropagation(); ul.hidden = true; }
  }, true);
  document.addEventListener('mousedown', (e) => {
    const li = e.target.closest?.('.ptpick-list li[data-pid]');
    if (li) { e.preventDefault(); choose(li.closest('[data-ptpick]'), li); return; }
    document.querySelectorAll('.ptpick-list').forEach((u) => { if (!u.closest('[data-ptpick]').contains(e.target)) u.hidden = true; });
  });
  document.addEventListener('focusin', (e) => { const box = e.target.closest?.('[data-ptpick]'); if (box && e.target.type === 'text' && !box.querySelector('input[type=hidden]').value) e.target.select?.(); });
}
