/* Intake / consent forms and rating scales, shared by the staff app and the patient portal.
   The server re-validates every form and re-scores every scale; this only guides the person filling it in. */
import { FORMS, ASSESS, PRACTICE, formRef, itemQ, ageOf, fmtD, today } from '/shared/psych.js';
const UETA = 'An electronic signature has the same effect as a handwritten signature (Texas Uniform Electronic Transactions Act, Bus. &amp; Com. Code ch. 322).';
const letterhead = () => `<div class="lh"><b>${esc(PRACTICE.dba)}</b><span>${esc(PRACTICE.addr)} · Tel ${esc(PRACTICE.phone)} · Fax ${esc(PRACTICE.fax)}</span></div>`;
import { $, $$, esc, opt, chipsH, modal, closeM, showErrors, sigInit, sigData, toast } from './ui.js';

export const SIGNERS = ['Patient', 'Parent', 'Managing conservator', 'Guardian', 'Legally authorized representative'];
const pname = (p) => `${p.first} ${p.last}`;

function fieldH(f, p, x) {
  const pre = f.pre ? f.pre(p, x) : ''; const req = f.req ? ' req' : '';
  if (f.t === 'p') return `<p class="fp">${f.x}</p>`; // trusted text from the form definition
  if (f.t === 'ack') return `<label class="ack"><input type="checkbox" data-ff="${f.k}"><span>${esc(f.l)}</span></label>`;
  if (f.t === 'init') return `<div class="init"><input type="text" data-ff="${f.k}" maxlength="4" aria-label="Initials: ${esc(f.l)}" placeholder="Initials"><span>${esc(f.l)}</span></div>`;
  if (f.t === 'yn') return `<div class="fld"><div class="lab${req}">${esc(f.l)}</div>${chipsH('ff_' + f.k, ['No', 'Yes'], '', 'radio', `data-ff="${f.k}"`)}</div>`;
  if (f.t === 'multi') return `<div class="fld"><div class="lab${req}">${esc(f.l)}</div>${chipsH('ff_' + f.k, f.o, [], 'checkbox', `data-ff="${f.k}" data-m="1"`)}</div>`;
  if (f.t === 'sel') { const o = typeof f.o === 'function' ? f.o(p, x) : f.o; return `<label class="fl fld"><span class="${req.trim()}">${esc(f.l)}</span><select data-ff="${f.k}">${opt(o, pre, 'Select…')}</select></label>`; }
  if (f.t === 'area') return `<label class="fl fld"><span class="${req.trim()}">${esc(f.l)}</span><textarea data-ff="${f.k}">${esc(pre)}</textarea></label>`;
  return `<label class="fl fld"><span class="${req.trim()}">${esc(f.l)}</span><input type="${f.t === 'date' ? 'date' : 'text'}" data-ff="${f.k}" value="${esc(pre)}"></label>`;
}

/**
 * Opens a form for signing. o: { p, x: {meds, dx}, staffName, portal, save: async ({form, data, signer, sig, via}) => void, onDone }
 */
export function formOpen(fid, o) {
  const F = formRef(fid), p = o.p, minor = ageOf(p.dob) < 18;
  modal(esc(F.title), `<div class="banner in">${esc(pname(p))} · DOB ${fmtD(p.dob)}${p.mrn ? ' · MRN ' + esc(p.mrn) : ''} · ${esc(PRACTICE.dba)}</div><p class="fbasis">${esc(F.basis)}${F.link ? ` · <a href="${esc(F.link[1])}" target="_blank" rel="noopener">${esc(F.link[0])}</a>` : ''}</p>
   ${F.secs.map((sec) => `<div class="fsec"><h3>${esc(sec.h)}</h3>${sec.f.map((f) => fieldH(f, p, o.x || {})).join('')}</div>`).join('')}
   <div class="fsec"><h3>${F.prov ? 'Provider signature' : F.staff ? 'Staff attestation' : 'Signature'}</h3>
   ${F.prov ? `<p class="fp">Signed by <b>${esc(o.staffName || '')}</b>. By signing I attest that this document is accurate and complete to the best of my knowledge.</p><div class="row" style="margin:12px 0 6px"><span class="lab req" style="font-size:13px;color:var(--mute);font-weight:600">Sign below with finger, stylus or mouse</span><span class="sp"></span><button class="btn s" data-a="sigClear">Clear</button></div><canvas id="sigc" aria-label="Signature pad"></canvas>` : F.staff ? `<p class="fp">Recorded by ${esc(o.staffName || '')} on ${fmtD(today())}.</p>` : `<div class="fgrid"><label class="fl"><span class="req">Signed by</span><select id="sg_type">${opt(SIGNERS, minor ? 'Parent' : 'Patient')}</select></label><label class="fl"><span class="req">Printed name</span><input id="sg_name" type="text" value="${minor ? '' : esc(pname(p))}"></label><label class="fl"><span>Relationship to patient (if not patient)</span><input id="sg_rel" type="text"></label></div>
   <div class="row" style="margin:12px 0 6px"><span class="lab req" style="font-size:13px;color:var(--mute);font-weight:600">Sign below with finger, stylus or mouse</span><span class="sp"></span><button class="btn s" data-a="sigClear">Clear</button></div><canvas id="sigc" aria-label="Signature pad"></canvas>
   ${o.portal ? '' : '<div class="chips" style="margin-top:10px"><label class="chip"><input type="checkbox" id="sg_paper"><span>Signed on paper — the paper copy is in the chart</span></label></div>'}`}
   ${F.cosign && !F.prov ? `<p class="note-s">After the patient signs, the ${F.cosign === 'rx' ? 'prescriber' : 'clinician'} adds a provider signature.</p>` : ''}<p class="note-s">Date: ${fmtD(today())}. ${UETA}</p></div><div id="ferr"></div>`,
  `<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="formSave">${F.staff && !F.prov ? 'Save' : 'Sign and save'}</button>`, true);
  sigInit($('#sigc'));
  FORM.cur = { fid, o };
}

export const FORM = { cur: null };
function readForm(F) {
  const d = {}, miss = [];
  for (const sec of F.secs) for (const f of sec.f) {
    if (f.t === 'p') continue;
    if (f.t === 'ack') { d[f.k] = !!$(`[data-ff="${f.k}"]`)?.checked; if (f.req && !d[f.k]) miss.push(f.l); }
    else if (f.t === 'multi') { d[f.k] = $$(`input[name="ff_${f.k}"]:checked`).map((i) => i.value); if (f.req && !d[f.k].length) miss.push(f.l); }
    else if (f.t === 'yn') { const c = $(`input[name="ff_${f.k}"]:checked`); d[f.k] = c ? c.value : ''; if (f.req && !d[f.k]) miss.push(f.l); }
    else { d[f.k] = ($(`[data-ff="${f.k}"]`)?.value || '').trim(); if (f.req && !d[f.k]) miss.push(f.l); }
  }
  return { d, miss };
}
export async function formSave() {
  const { fid, o } = FORM.cur, F = formRef(fid); const { d, miss } = readForm(F);
  if (fid === 'medc' && d.med === 'Other — enter below' && !d.medother) miss.push('Other medication name');
  if (fid === 'roi' && (d.info || []).includes('All health information') && !d.i_mh) miss.push('Initials for mental health records (needed when releasing all health information)');
  if (fid === 'roi' && d.exp === 'On the date below' && !d.expdate) miss.push('Expiration date');
  if (fid === 'minor' && d.who && d.who.startsWith('Minor alone') && !(d.basis || []).length) miss.push('Family Code §32.004 basis for minor self-consent');
  let signer = { type: 'Patient', name: '', rel: '' }, sig = '', via = o.portal ? 'portal' : 'staff';
  if (F.prov) {
    signer = undefined; sig = sigData($('#sigc')); if (!sig) miss.push('Provider signature'); // the server fills in the clinician's name and credentials
  } else if (!F.staff) {
    signer = { type: $('#sg_type').value, name: $('#sg_name').value.trim(), rel: $('#sg_rel').value.trim() };
    if (!signer.name) miss.push('Printed name of signer');
    if (signer.type !== 'Patient' && !signer.rel) miss.push('Relationship to patient');
    sig = sigData($('#sigc'));
    if ($('#sg_paper')?.checked) via = 'paper'; else if (!sig) miss.push('Signature');
  }
  if (miss.length) { showErrors($('#ferr'), miss); return; }
  let saved;
  try { saved = await o.save({ form: fid, data: d, signer, sig, via }); }
  catch (e) { if (e.data?.issues) { showErrors($('#ferr'), e.data.issues); return; } throw e; }
  closeM(); toast(`${F.title} saved`); o.onDone?.(fid, d, saved);
}

/** Read-only view of a signed form (data comes from the server). */
export function formView(r, p, { canRevoke = false, sigUrl = '', canCosign = false, cosignUrl = '' } = {}) {
  const F = formRef(r.form);
  const val = (f) => { const v = r.data[f.k]; if (f.t === 'ack') return v ? '✓ Acknowledged' : '—'; if (Array.isArray(v)) return v.join(', ') || '—'; if (f.t === 'date' && v) return fmtD(v); return v || '—'; };
  const sg = r.signer || {}, when = (t) => new Date(t).toLocaleString();
  const viaTxt = { staff: F.prov ? 'e-signed in the EHR' : 'signed in clinic', portal: 'e-signed in the patient portal', paper: 'paper copy' }[r.via] || r.via;
  const provLine = (x) => `${esc(x.name || '')}${x.rel ? ', ' + esc(x.rel) : ''}${x.npi ? ' · NPI ' + esc(x.npi) : ''}${x.license ? ' · License ' + esc(x.license) : ''}`;
  const cos = F.cosign ? `<div class="fsec"><h3>Provider signature</h3>${r.cosignAt ? `<p class="fp">${provLine(r.cosign || {})} · ${esc(when(r.cosignAt))} · e-signed</p>${cosignUrl ? `<img class="sigimg" alt="Provider signature" src="${esc(cosignUrl)}">` : ''}` : `<p class="fp"><span class="tag wn">Provider signature pending</span> ${F.cosign === 'rx' ? 'A prescriber' : 'A clinician'} countersigns this form.</p>`}</div>` : '';
  modal(esc(F.title), `<div class="printable">${letterhead()}<h2 class="ptitle">${esc(F.title)}</h2><div class="banner in">${esc(pname(p))} · DOB ${fmtD(p.dob)} · MRN ${esc(p.mrn)}</div><p class="fbasis">${esc(F.basis)}</p>${r.status !== 'Signed' ? `<div class="banner">This form was ${esc(r.status.toLowerCase())} ${r.endedAt ? 'on ' + fmtD(String(r.endedAt).slice(0, 10)) : ''}${r.endedBy ? ' — ' + esc(r.endedBy) : ''}.</div>` : ''}
   ${Object.keys(r.data || {}).length ? F.secs.map((sec) => `<div class="fsec"><h3>${esc(sec.h)}</h3>${sec.f.filter((f) => f.t === 'p').map((f) => `<p class="fp pr-only">${f.x}</p>`).join('')}<dl class="fview">${sec.f.filter((f) => f.t !== 'p').map((f) => `<dt>${esc(f.l)}</dt><dd>${esc(val(f))}</dd>`).join('')}</dl></div>`).join('') : '<p class="sub">Signed paper copy on file — no electronic answers recorded.</p>'}
   <div class="fsec"><h3>${F.prov ? 'Provider signature' : 'Signature'}</h3><p class="fp">${F.prov ? provLine(sg) : `${esc(sg.name || '')} · ${esc(sg.type || '')}${sg.rel ? ' (' + esc(sg.rel) + ')' : ''}`} · ${esc(when(r.at))} · ${esc(viaTxt)}${sg.witness && r.via === 'staff' && !F.prov ? ' · witnessed by ' + esc(sg.witness) : ''}</p>${sigUrl ? `<img class="sigimg" alt="Signature" src="${esc(sigUrl)}">` : ''}</div>${cos}
   <p class="note-s">${UETA}</p></div>`,
  `${canRevoke && r.status === 'Signed' && !F.prov ? `<button class="btn r" data-a="formRevoke" data-id="${esc(r.id)}">Record revocation</button>` : ''}${canCosign && F.cosign && !r.cosignAt && r.status === 'Signed' ? `<button class="btn p" data-a="cosignOpen" data-id="${esc(r.id)}">Add provider signature</button>` : ''}<button class="btn" data-a="formPrint">Print / save PDF</button><button class="btn p" data-a="close">Close</button>`, true);
}
/** Countersignature pad for the prescriber / clinician. save(sigDataUrl) posts it. */
export function cosignOpen(r, p, who, save) {
  const F = formRef(r.form);
  modal('Provider signature', `<div class="banner in">${esc(F.title)} · ${esc(pname(p))} · signed by ${esc(r.signer?.name || '')} on ${fmtD(String(r.at).slice(0, 10))}</div>
   <p class="fp">I, <b>${esc(who)}</b>, reviewed this form with the patient${r.form === 'medc' ? ', explained the medication, its benefits, risks, side effects and alternatives,' : ''} and answered their questions.</p>
   <div class="row" style="margin:12px 0 6px"><span class="lab req" style="font-size:13px;color:var(--mute);font-weight:600">Sign below</span><span class="sp"></span><button class="btn s" data-a="sigClear">Clear</button></div><canvas id="sigc" aria-label="Signature pad"></canvas><p class="note-s">${UETA}</p><div id="ferr"></div>`,
   '<button class="btn" data-a="close">Later</button><button class="btn p" data-a="cosignSave">Sign</button>', true);
  sigInit($('#sigc'));
  COSIGN.cur = { r, save };
}
export const COSIGN = { cur: null };
export async function cosignSave() {
  const sig = sigData($('#sigc')); if (!sig) { showErrors($('#ferr'), ['Signature']); return; }
  await COSIGN.cur.save(sig); closeM(); toast('Provider signature added');
}

/* ---------- rating scales ---------- */
export const ASM = { cur: null };
export function assessOpen(type, p, save) {
  const A = ASSESS[type];
  ASM.cur = { type, p, save };
  modal(`${esc(A.name)} — ${esc(pname(p))}`, `<p class="sub">${esc(A.head)}</p>${A.items.map((it, i) => `<div class="q"><p><b>${i + 1}.</b> ${esc(itemQ(it))}</p><div class="chips">${(it.o || A.opts).map(([l, v]) => `<label class="chip ${type === 'CSSRS' && v ? 'rkc' : ''}"><input type="radio" name="aq${i}" data-aq="${i}" value="${v}"><span>${esc(l)}${type === 'CSSRS' ? '' : ' · ' + v}</span></label>`).join('')}</div></div>`).join('')}<div id="ares" class="banner in" style="margin-top:14px">Answer all items to score.</div>`,
  `<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="assessSave">Save</button>`);
}
export function assessScore() {
  const { type, p } = ASM.cur, A = ASSESS[type];
  const a = A.items.map((_, i) => { const c = $(`input[name=aq${i}]:checked`); return c ? +c.value : null; }); const done = a.every((v) => v !== null);
  const s = A.score(a.map((v) => v || 0), p);
  const el = $('#ares'); if (el) { el.className = 'banner ' + (s.lvl >= 3 ? '' : s.lvl === 2 ? 'wn' : 'in'); el.innerHTML = `${done ? '' : 'Partial · '}<b>${s.s}${type === 'CSSRS' ? '' : ' / ' + A.max}</b> · ${esc(s.band)}${s.flag ? ' · ' + esc(s.flag) : ''}`; }
  return { a, done, s };
}
export async function assessSave() {
  const { a, done } = assessScore(); if (!done) { toast('Answer every item first.'); return; }
  const { type, save } = ASM.cur; await save(type, a);
}
