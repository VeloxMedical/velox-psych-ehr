/* Shared browser helpers for the staff app and the patient portal (no inline scripts: strict CSP). */
export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
export const opt = (list, cur, ph) => (ph ? `<option value="">${esc(ph)}</option>` : '') + list.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${esc(l)}</option>`; }).join('');
export const chipsH = (name, list, cur, type = 'radio', attr = '') => {
  const sel = Array.isArray(cur) ? cur : cur == null || cur === '' ? [] : [cur];
  return `<div class="chips">${list.map((o) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<label class="chip"><input type="${type}" name="${esc(name)}" value="${esc(v)}" ${sel.includes(v) ? 'checked' : ''} ${attr}><span>${esc(l)}</span></label>`; }).join('')}</div>`;
};
export const tag = (t, k = '') => `<span class="tag ${k}">${esc(t)}</span>`;
export const fmtTS = (s) => { if (!s) return '—'; const d = new Date(s); return isNaN(d) ? String(s) : d.toLocaleString('en-US', { month: 'numeric', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' }); };

/* ---------- API ---------- */
export class ApiError extends Error { constructor(status, msg, data) { super(msg); this.status = status; this.data = data; } }
let onSignedOut = () => { location.href = '/auth/login?back=' + encodeURIComponent(location.hash); };
export const setSignedOut = (fn) => { onSignedOut = fn; };
export let lastApi = Date.now();
export async function api(method, path, body) {
  if (body === undefined && method !== 'GET') body = {};
  let r;
  try { r = await fetch(path, { method, credentials: 'same-origin', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'velox' }, body: body === undefined ? undefined : JSON.stringify(body) }); }
  catch { throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.'); }
  lastApi = Date.now();
  const data = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
  if (r.status === 401) { onSignedOut(data?.error); throw new ApiError(401, data?.error || 'Signed out', data); }
  if (!r.ok) throw new ApiError(r.status, data?.error || `Request failed (${r.status})`, data);
  return data;
}

/* ---------- toast and modal ---------- */
let tt;
export function toast(m) { const t = $('#toast'); if (!t) return; t.textContent = m; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), 3600); }
export function modal(title, body, foot, wide) {
  const m = $('#mod'); m.classList.toggle('wide', !!wide);
  m.innerHTML = `<div class="mh"><h2>${title}</h2><span class="sp"></span><button class="btn s" data-a="close" aria-label="Close">Close</button></div><div id="mb">${body}</div>${foot ? `<div class="mf">${foot}</div>` : ''}`;
  $('#ov').classList.add('on'); m.scrollTop = 0;
  const f = m.querySelector('#mb input:not([type=hidden]),#mb select,#mb textarea'); if (f) f.focus({ preventScroll: true });
}
/** Raw modal used by the shared medication / e-prescribing modules (they bring their own heading and buttons). */
export function rawModal(html) { const m = $('#mod'); m.classList.remove('wide'); m.innerHTML = `<div id="mbody">${html}</div>`; $('#ov').classList.add('on'); const f = m.querySelector('input:not([type=hidden]),select,textarea'); if (f) try { f.focus({ preventScroll: true }); } catch {} }
export const closeM = () => { $('#ov')?.classList.remove('on'); const m = $('#mod'); if (m) { m.classList.remove('wide'); m.innerHTML = ''; } };
export const showErrors = (el, list, head = 'Complete before saving:') => { if (!el) return; el.innerHTML = list?.length ? `<div class="banner" style="display:block"><b>${esc(head)}</b><ul style="margin:6px 0 0;padding-left:18px">${list.map((m) => `<li>${esc(m)}</li>`).join('')}</ul></div>` : ''; if (list?.length) el.scrollIntoView({ block: 'nearest' }); };
export function copyText(t) { try { navigator.clipboard.writeText(t).then(() => toast('Copied'), () => toast('Copy blocked — select the text instead')); } catch { toast('Copy blocked — select the text instead'); } }

/* ---------- signature pad and images ---------- */
export function sigInit(c) {
  if (!c) return; const x = c.getContext('2d'); if (!x) return;
  const b = c.getBoundingClientRect(), dp = window.devicePixelRatio || 1;
  c.width = Math.max(1, b.width * dp); c.height = Math.max(1, b.height * dp); x.scale(dp, dp);
  x.lineWidth = 2.2; x.lineCap = 'round'; x.lineJoin = 'round'; x.strokeStyle = '#13222a'; delete c.dataset.drawn;
  let dn = false; const pt = (e) => { const r = c.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
  c.onpointerdown = (e) => { dn = true; try { c.setPointerCapture(e.pointerId); } catch {} const [a, b2] = pt(e); x.beginPath(); x.moveTo(a, b2); x.lineTo(a + 0.1, b2 + 0.1); x.stroke(); c.dataset.drawn = '1'; };
  c.onpointermove = (e) => { if (!dn) return; const [a, b2] = pt(e); x.lineTo(a, b2); x.stroke(); };
  c.onpointerup = c.onpointercancel = () => { dn = false; };
}
/** Signature as a small PNG data URL (white background), or '' if nothing was drawn. */
export function sigData(c) {
  if (!c || !c.dataset.drawn) return '';
  const o = document.createElement('canvas'); const w = Math.min(600, c.width), h = Math.round(c.height * (w / c.width));
  o.width = w; o.height = h; const g = o.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); g.drawImage(c, 0, 0, w, h);
  return o.toDataURL('image/png');
}
export async function shrinkImg(file) {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const sc = Math.min(1, 1200 / Math.max(img.width, img.height)); const c = document.createElement('canvas');
    c.width = Math.round(img.width * sc); c.height = Math.round(img.height * sc); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', 0.75);
  } finally { URL.revokeObjectURL(url); }
}
