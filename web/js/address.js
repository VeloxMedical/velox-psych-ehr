/* Address entry with lookup.
   addrFields(prefix, parts) draws: Street address (with suggestions as you type), Apt / Suite / Unit,
   Address line 2 (C/O, building, PO box) — both free text, City, State, ZIP. Picking a suggestion fills
   street, city, state and ZIP and moves to Apt / Suite / Unit; everything stays editable, and typing
   without picking a suggestion is always allowed.
   Any other street input can opt in with data-addr="<prefix>" (fills <prefix>_city/_state/_zip) or
   data-addr-single (fills the whole one-line address). */
import { US_STATES, composeAddr, splitAddr } from '/shared/psych.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const field = (prefix, k) => document.getElementById(`${prefix}_${k}`) || document.querySelector(`[name="${prefix}_${k}"]`);

/** Parts for a patient: saved parts, else the old one-line address split for editing. */
export const partsOf = (p) => p?.addrParts || splitAddr(p?.addr || '');

export function addrFields(prefix, a = {}, { required = false, label = 'Home address' } = {}) {
  const st = (a.state || 'TX').toUpperCase(), r = required ? ' class="req"' : '';
  return `<fieldset class="addrf" id="${prefix}_box"><legend>${esc(label)}</legend>
  <div class="fgrid">
    <label class="fl addr-street"><span${r}>Street address</span><input id="${prefix}_line1" type="text" maxlength="120" value="${esc(a.line1)}" data-addr="${prefix}" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="${prefix}_sug" placeholder="Start typing: number and street"><ul class="addr-sug" id="${prefix}_sug" role="listbox" hidden></ul></label>
    <label class="fl"><span>Apt / Suite / Unit</span><input id="${prefix}_unit" type="text" maxlength="30" value="${esc(a.unit)}" placeholder="Apt 4B, Suite 210" autocomplete="address-line2"></label>
    <label class="fl addr-wide"><span>Address line 2 (C/O, building, PO box)</span><input id="${prefix}_line2" type="text" maxlength="120" value="${esc(a.line2)}" placeholder="C/O Jane Doe"></label>
    <label class="fl"><span${r}>City</span><input id="${prefix}_city" type="text" maxlength="60" value="${esc(a.city)}" autocomplete="address-level2"></label>
    <label class="fl"><span${r}>State</span><select id="${prefix}_state" autocomplete="address-level1">${US_STATES.map((s) => `<option${s === st ? ' selected' : ''}>${s}</option>`).join('')}</select></label>
    <label class="fl"><span${r}>ZIP</span><input id="${prefix}_zip" type="text" maxlength="10" inputmode="numeric" value="${esc(a.zip)}" autocomplete="postal-code"></label>
  </div><input type="hidden" id="${prefix}_verified" value="${a.verified ? '1' : ''}"></fieldset>`;
}

/** Read the parts back; null when nothing was entered. */
export function readAddr(prefix) {
  const v = (k) => (field(prefix, k)?.value || '').trim();
  const a = { line1: v('line1'), unit: v('unit'), line2: v('line2'), city: v('city'), state: v('state').toUpperCase(), zip: v('zip'), verified: v('verified') === '1' };
  if (!a.line1 && !a.unit && !a.line2 && !a.city && !a.zip) return null;
  return a;
}
/** What is missing or wrong, as short labels for the form's error list. */
export function addrProblems(a, required) {
  if (!a) return required ? ['Home address'] : [];
  const out = [];
  if (!a.line1) out.push('Street address'); if (!a.city) out.push('City'); if (!/^[A-Z]{2}$/.test(a.state)) out.push('State');
  if (!/^\d{5}(-?\d{4})?$/.test(a.zip)) out.push('ZIP (5 digits)');
  return out;
}
export { composeAddr };

/** Turn on suggestions for every data-addr / data-addr-single input on the page (call once). */
export function initAddressLookup(url, enabled) {
  if (!enabled) return;
  let timer = 0, seq = 0, box = null, input = null, hits = [], active = -1;
  const close = () => { if (box) { box.hidden = true; box.innerHTML = ''; } input?.setAttribute('aria-expanded', 'false'); hits = []; active = -1; };
  const listFor = (el) => {
    let ul = el.parentElement.querySelector('.addr-sug');
    if (!ul) { ul = document.createElement('ul'); ul.className = 'addr-sug'; ul.setAttribute('role', 'listbox'); ul.hidden = true; ul.id = (el.id || el.name || 'a') + '_sug'; el.after(ul); el.setAttribute('aria-controls', ul.id); el.setAttribute('role', 'combobox'); el.autocomplete = 'off'; }
    return ul;
  };
  const pick = (h) => {
    const el = input; if (!el || !h) return;
    if (el.hasAttribute('data-addr-single')) { el.value = h.label; el.dispatchEvent(new Event('input', { bubbles: true })); el.dispatchEvent(new Event('change', { bubbles: true })); close(); return; }
    const p = el.dataset.addr;
    el.value = h.line1;
    const set = (k, val) => { const f = field(p, k); if (f && val) { f.value = val; f.dispatchEvent(new Event('change', { bubbles: true })); } };
    set('city', h.city); set('state', h.state); set('zip', h.zip);
    const ver = field(p, 'verified'); if (ver) ver.value = '1';
    close();
    (field(p, 'unit') || field(p, 'city'))?.focus();
  };
  const show = () => {
    if (!box) return;
    box.innerHTML = hits.map((h, i) => `<li role="option" id="${box.id}_${i}" data-i="${i}"${i === active ? ' aria-selected="true" class="on"' : ''}>${esc(h.label)}</li>`).join('') + '<li class="addr-own" data-i="-1">Keep what I typed</li>';
    box.hidden = !hits.length; input.setAttribute('aria-expanded', hits.length ? 'true' : 'false');
    if (active >= 0) input.setAttribute('aria-activedescendant', `${box.id}_${active}`); else input.removeAttribute('aria-activedescendant');
  };
  document.addEventListener('input', (e) => {
    const el = e.target; if (!(el instanceof HTMLInputElement) || !(el.hasAttribute('data-addr') || el.hasAttribute('data-addr-single'))) return;
    if (e.isTrusted === false) return;
    input = el; box = listFor(el);
    if (el.dataset.addr) { const ver = field(el.dataset.addr, 'verified'); if (ver) ver.value = ''; }
    clearTimeout(timer);
    const q = el.value.trim(); if (q.length < 4 || !/\d/.test(q)) { close(); return; }
    timer = setTimeout(async () => {
      const my = ++seq;
      try { const r = await fetch(`${url}?q=${encodeURIComponent(q)}`, { credentials: 'same-origin', headers: { 'x-requested-with': 'velox' } }); if (!r.ok) return; const L = await r.json(); if (my !== seq || input !== el) return; hits = L; active = -1; show(); } catch { /* lookup is optional */ }
    }, 280);
  });
  document.addEventListener('keydown', (e) => {
    if (!box || box.hidden || e.target !== input) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); active = Math.min(hits.length - 1, active + 1); show(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); active = Math.max(-1, active - 1); show(); }
    else if (e.key === 'Enter' && active >= 0) { e.preventDefault(); pick(hits[active]); }
    else if (e.key === 'Escape') { close(); }
  });
  document.addEventListener('mousedown', (e) => {
    const li = e.target.closest?.('.addr-sug li');
    if (li) { e.preventDefault(); const i = +li.dataset.i; if (i >= 0) pick(hits[i]); else close(); return; }
    if (box && !e.target.closest?.('.addr-sug') && e.target !== input) close();
  });
  document.addEventListener('focusout', (e) => { if (e.target === input) setTimeout(() => { if (document.activeElement !== input) close(); }, 150); });
}
