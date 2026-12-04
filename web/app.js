/* Velox Psych EHR — staff web client. Talks only to the Velox API; the server enforces roles, validation,
   note locking, coding and the audit log. Strict CSP: no inline scripts or handlers (data-a / data-act delegation). */
import {
  TPL, DX, dxName, MEDS, ASSESS, MSE, SI, HI, RF, PF, TELE_VENDORS, DEFAULT_TELE, roomProblem, OFFICIAL_FORMS, DOC_CATS, FORMS, PATIENT_FORMS, PROVIDER_DOCS, portalSignable, canCosign, formRef, formByKey, CONSENTS, MODES, POS, FEES, APPT, apptRef, TIMES, PAYERS, LANGS, CREDS, ROLES,
  LABTESTS, CARC, CLAIM_ST, ENR, DEFAULT_PORTAL, setTimeZone, today, nowTime, addDays, since, ageOf, fmtD, fmtT, mins, plusMin, money, medClass, medSchedule, pmpRequired, interactions,
  monitoring, cptFor, noteIssues, noteText, elevated, missingForms, reqForms,
} from '/shared/psych.js';
import { $, $$, esc, opt, chipsH, tag, fmtTS, api, toast, modal, rawModal, closeM, showErrors, copyText, sigInit } from './js/ui.js';
import { initSortableTables } from './js/sort.js';
import { importCard, initImport, extCard } from './js/import.js';
import { ptPicker, initPtPicker } from './js/ptpick.js';
import { addrFields, readAddr, addrProblems, partsOf, composeAddr, initAddressLookup } from './js/address.js';
import { formOpen, formSave, formView, cosignOpen, cosignSave, assessOpen, assessScore, assessSave, FORM, ASM } from './js/forms.js';
import { meds as medsModule } from './meds.js';

/* ---------- state ---------- */
const S = { view: 'dashboard', tab: 'summary', pid: null, noteId: null, day: today(), schedView: (() => { try { return localStorage.getItem('vpe.schedView') || 'day'; } catch { return 'day'; } })(), provFilter: '', ptq: '', pstatus: 'Active', showDone: false, billTab: 'claims', billF: 'Open', auditQ: '' };
const ROLE_LABEL = { MD: 'Psychiatrist', NP: 'Psychiatric NP', THER: 'Therapist', FRONT: 'Front desk', BILL: 'Billing' };
const me = () => S.me?.user;
const isAdmin = () => !!me()?.isAdmin;
const R = () => { const u = me() || {}, ro = u.role; return { user: u.name, uid: u.id, role: ro, clin: ['MD', 'NP', 'THER'].includes(ro), rx: ['MD', 'NP'].includes(ro), psy: ['MD', 'NP', 'THER'].includes(ro), sched: ['MD', 'NP', 'THER', 'FRONT'].includes(ro), bill: ['BILL', 'FRONT', 'MD', 'NP'].includes(ro), billAct: ['BILL', 'FRONT'].includes(ro), front: ro === 'FRONT', admin: !!u.isAdmin, label: ROLE_LABEL[ro] || ro }; };
const U = (id) => S.users.find((u) => u.id === id);
const uname = (id) => { const u = U(id); return u ? `${u.name}${u.cred ? ', ' + u.cred : ''}` : '—'; };
const clinicians = (roles = ['MD', 'NP', 'THER']) => S.users.filter((u) => u.active && roles.includes(u.role));
const pname = (p) => (p ? `${p.first} ${p.last}` : '—');
const P = () => S.chart?.patient;
const riskTag = (r) => (r === 'High' ? '<span class="tag rk">High risk</span>' : r === 'Moderate' ? '<span class="tag wn">Moderate risk</span>' : '');
const lvlTag = (l, t) => `<span class="tag ${['ok', 'mu', 'wn', 'rk'][l] || 'mu'}">${esc(t)}</span>`;
const allergyTag = (p) => { const a = (p.allergy || '').trim(); return !a || /^(nka|nkda)$/i.test(a) ? '<span class="tag ok">NKA</span>' : `<span class="tag rk">Allergies: ${esc(a)}</span>`; };
const OT = (l) => l.concat(['Other']);
const restricted = (w) => `<div class="card empty">${esc(w)} is not available for the ${esc(R().label)} role.</div>`;
const eligTag = (e, payer) => { if (payer === 'Self-pay') return '<span class="tag mu">Self-pay</span>'; if (!e || since(e.date) > 30) return null; return e.status === 'Active' ? `<span class="tag ok">Eligible · ${fmtD(e.date)}</span>` : e.status === 'Inactive' ? '<span class="tag rk">Coverage inactive</span>' : '<span class="tag rk">Eligibility error</span>'; };

/* ---------- WEHR-style helpers for the shared medication / e-prescribing modules ---------- */
const optW = (o, cur) => { const [v, l] = Array.isArray(o) ? o : [o, o]; return `<option value="${esc(v)}" ${String(v) === String(cur ?? '') ? 'selected' : ''}>${esc(l)}</option>`; };
const wrap = (label, ctl) => (label ? `<label class="f">${esc(label)}${ctl}</label>` : ctl);
const SEL = (n, opts, cur, label, x = '') => wrap(label, `<select name="${n}" ${x}>${opts.map((o) => optW(o, cur)).join('')}</select>`);
const INP = (n, val, label, type = 'text', x = '') => wrap(label, `<input name="${n}" type="${type}" value="${esc(val ?? '')}" ${x}>`);
const TXT = (n, val, label, x = '') => wrap(label, `<textarea name="${n}" ${x}>${esc(val ?? '')}</textarea>`);
const V = (n) => { const e = $(`[name="${n}"]`); if (!e) return ''; return e.type === 'checkbox' ? e.checked : e.value.trim(); };
let confirmFn = null;
const ask = (msg, yes, label = 'Confirm') => { confirmFn = yes; rawModal(`<h2>Please confirm</h2><p>${esc(msg)}</p><div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="yes">${esc(label)}</button></div>`); };
let _md = null;
const MD = () => {
  if (!_md) {
    _md = medsModule({ $, $$, esc, tag, INP, SEL, TXT, V, api, modal: rawModal, closeModal: closeM, toast, ask, render, fmtD, fmtTS, S, R: S, me, isAdmin, canChart: () => R().clin, curP: P, icdName: dxName, users: () => S.users, refreshChart: (pid) => refreshChart(pid) });
    Object.assign(ACT, _md.actions);
  }
  return _md;
};
const ACT = { closeModal: closeM, yes: async () => { const f = confirmFn; confirmFn = null; if (f) await f(); } };

/* ---------- data loading ---------- */
async function refreshChart(pid = S.pid) { S.chart = await api('GET', `/api/patients/${pid}?refresh=1`); if (S.note) S.note = S.chart.notes.find((n) => n.id === S.note.id) || null; }
async function ensure(v) {
  const r = R();
  if (v === 'dashboard') S.dash = await api('GET', '/api/dashboard');
  else if (v === 'schedule') { const [f, t] = schedRange(); S.sched = await api('GET', `/api/schedule?from=${f}&to=${t}`); }
  else if (v === 'patients') S.list = await api('GET', `/api/patients?status=${S.pstatus}&q=${encodeURIComponent(S.ptq)}`);
  else if (v === 'chart' && S.pid && S.chart?.patient?.id !== S.pid) S.chart = await api('GET', `/api/patients/${S.pid}`);
  else if (v === 'inbox') S.tasks = await api('GET', `/api/tasks?done=${S.showDone ? 1 : 0}`);
  else if (v === 'billing' && r.bill) [S.claims, S.bsum, S.eras, S.bal] = await Promise.all([api('GET', `/api/billing/claims?status=${encodeURIComponent(S.billF)}`), api('GET', '/api/billing/summary'), api('GET', '/api/billing/eras'), api('GET', '/api/billing/balances')]);
  else if (v === 'reports') S.reports = await api('GET', `/api/reports?from=${S.repFrom || addDays(-90)}&to=${S.repTo || today()}`);
  else if (v === 'admin' && r.admin) [S.adminUsers, S.stediAdmin, S.audit, S.teleAdmin] = await Promise.all([api('GET', '/api/admin/users'), api('GET', '/api/admin/stedi'), api('GET', `/api/audit?q=${encodeURIComponent(S.auditQ)}`), api('GET', '/api/admin/telehealth')]);
}
async function go(v, opts = {}) {
  S.view = v; if (opts.tab) S.tab = opts.tab;
  if (location.hash.slice(1) !== v) try { history.replaceState(null, '', '#' + v); } catch { location.hash = v; }
  await ensure(v); render(); window.scrollTo(0, 0);
}
async function openPt(id, tab) { S.pid = id; S.tab = tab || 'summary'; S.chart = null; S.note = null; await go('chart'); }
async function openNote(id, pid) {
  if (pid && pid !== S.chart?.patient?.id) { S.pid = pid; S.chart = await api('GET', `/api/patients/${pid}`); }
  let n = S.chart?.notes.find((x) => x.id === id);
  if (!n) { const x = await api('GET', `/api/notes/${id}`); S.pid = x.pid; S.chart = await api('GET', `/api/patients/${x.pid}`); n = S.chart.notes.find((y) => y.id === id) || x; }
  S.note = n; S.noteId = id; S.view = 'note'; try { history.replaceState(null, '', '#note'); } catch {} render(); window.scrollTo(0, 0);
}

/* ---------- shell ---------- */
const NAV = [['dashboard', 'Dashboard', () => 1], ['schedule', 'Schedule', (r) => r.sched || r.bill], ['patients', 'Patients', () => 1], ['inbox', 'Inbox', () => 1], ['billing', 'Billing', (r) => r.bill], ['reports', 'Reports', (r) => r.rx || r.bill], ['admin', 'Admin', () => 1]];
function shell() {
  const r = R(), c = S.dash?.counts || {};
  $('#nav').innerHTML = NAV.filter((n) => n[2](r)).map(([k, l]) => `<a href="#${k}" data-a="go" data-v="${k}" class="${S.view === k || (k === 'patients' && ['chart', 'note'].includes(S.view)) ? 'on' : ''}">${l}${k === 'inbox' && c.tasks ? `<span class="ct">${c.tasks}</span>` : ''}${k === 'dashboard' && c.drafts && r.clin ? `<span class="ct">${c.drafts}</span>` : ''}</a>`).join('');
  $('#who').innerHTML = `<div><b>${esc(r.user)}</b>${esc(r.label)}${r.admin ? ' · Admin' : ''}${S.me.env === 'staging' ? ' <span class="envtag">STAGING</span>' : ''}</div><a class="btn s acct" id="helpLink" href="${helpUrl()}" target="_blank" rel="noopener" title="Help for this screen (F1)">Help</a><button class="btn s acct" data-a="acct">Account</button><button class="btn s acct" data-a="logout">Sign out</button>`;
}
/** The help section for the screen in front of the user (Help button and F1). */
function helpAnchor() {
  if (S.view === 'chart') return 'chart-' + ({ bill: 'billing' }[S.tab] || S.tab || 'summary');
  if (S.view === 'note') return 'notes';
  if (S.view === 'admin') return R().admin ? 'admin-users' : 'roles';
  return { dashboard: 'dashboard', schedule: 'schedule-views', patients: 'patients', inbox: 'inbox', billing: 'billing', reports: 'reports' }[S.view] || 'getting-started';
}
const helpUrl = () => '/help.html#' + helpAnchor();
document.addEventListener('keydown', (e) => { if (e.key === 'F1' && S.me) { e.preventDefault(); window.open(helpUrl(), 'velox-help', 'noopener'); } });
function render() {
  shell();
  const V = { dashboard: vDash, schedule: vSched, patients: vPatients, chart: vChart, note: vNote, inbox: vInbox, billing: vBilling, reports: vReports, admin: vAdmin }[S.view] || vDash;
  const demo = S.me.demo?.demoPatients ? `<div class="banner wn demo-banner"><span><b>Demo data is loaded.</b> ${S.me.demo.demoPatients} fictional patients (MRN DEMO-…) are here for training. ${isAdmin() ? 'Purge them in Admin before go-live.' : 'An administrator removes them before go-live.'}</span></div>` : '';
  $('#main').innerHTML = (['dashboard', 'admin'].includes(S.view) ? demo : '') + V();
  if (S.view === 'note') updPreview();
}

/* ---------- Dashboard ---------- */
/** One-time suggestion to add a passkey after signing in with a code (local accounts, supported browsers). */
function pkNudge() {
  let off = false; try { off = localStorage.getItem('vpe.pkNudge') === 'off'; } catch { /* storage blocked */ }
  if (off || S.me.authMode !== 'local' || me().passkeys || !window.SimpleWebAuthnBrowser?.browserSupportsWebAuthn?.()) return '';
  return '<div class="banner in"><span><b>Sign in faster with a passkey.</b> Use Face ID, a fingerprint or this device’s PIN instead of typing the 6-digit code. Your authenticator app stays as a backup.</span><button class="btn s p" data-a="passkeys">Set up a passkey</button> <button class="btn s" data-a="pkNudgeOff">Not now</button></div>';
}
function vDash() {
  const r = R(), D = S.dash || { appts: [], counts: {}, drafts: [], risk: [], monitoring: [], plans: [] }, c = D.counts, h = new Date().getHours();
  const st = [[D.appts.length, "Today's appointments", 'schedule'], ...(c.requests && r.sched ? [[c.requests, 'Online booking requests', 'schedule', 'rk']] : []),
    ...(r.clin ? [[c.drafts, 'Unsigned notes', '#unsigned', c.drafts ? 'rk' : ''], [D.risk.length, 'Patients flagged for risk', '#risk', D.risk.length ? 'rk' : '']] : []), [c.tasks, 'Open inbox items', 'inbox'],
    ...(r.bill ? [[c.ready, 'Claims ready to submit', 'billing'], [c.claimProblems, 'Rejected or denied claims', 'billing', c.claimProblems ? 'rk' : '']] : [])];
  return `<div class="top"><div><h1>Good ${h < 12 ? 'morning' : h < 17 ? 'afternoon' : 'evening'}, ${esc((r.user || '').split(',')[0].replace(' (demo)', ''))}</h1><div class="sub">${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })} · ${esc(S.me.practice.dba)}</div></div>
  <div class="row">${r.sched ? '<button class="btn" data-a="newAppt">New appointment</button>' : ''}${r.sched ? '<button class="btn p" data-a="newPt">New patient intake</button>' : ''}</div></div>
  ${pkNudge()}<div class="stats">${st.map(([n, l, to, cl]) => `<div class="card stat ${cl || ''}" data-a="${to.startsWith('#') ? 'jump' : 'go'}" data-v="${to}" role="button" tabindex="0"><b>${n ?? 0}</b><span>${l}</span></div>`).join('')}</div>
  <div class="grid g2"><div class="card"><div class="row" style="margin-bottom:6px"><h2>Today's schedule</h2><span class="sp"></span><button class="btn s" data-a="go" data-v="schedule">Full schedule</button></div>${schedList(D.appts)}</div>
  <div class="grid" style="align-content:start">
  ${r.clin ? `<div class="card" id="risk"><h2>Clinical alerts</h2>
   ${D.risk.map((p) => `<div class="banner ${p.risk === 'High' ? '' : 'wn'}"><b>${esc(p.name)}</b> ${riskTag(p.risk)}<span>Last C-SSRS: ${esc(p.cssrs || 'none on file')}</span><span class="sp"></span><button class="btn s" data-a="openPt" data-id="${p.id}">Open chart</button></div>`).join('')}
   ${D.monitoring.map((m) => `<div class="banner wn"><span><b>${esc(m.name)}</b> — ${esc(m.test)} ${m.st === 'Never done' ? 'never documented' : 'overdue'} (${esc(m.med)})</span><span class="sp"></span><button class="btn s" data-a="openPt" data-id="${m.pid}" data-tab="labs">Review</button></div>`).join('')}
   ${D.plans.map((p) => `<div class="banner in"><span><b>${esc(p.name)}</b> — treatment plan review ${since(p.review) > 0 ? 'overdue since ' + fmtD(p.review) : 'due ' + fmtD(p.review)}</span><span class="sp"></span><button class="btn s" data-a="openPt" data-id="${p.pid}" data-tab="plan">Open plan</button></div>`).join('')}
   ${!D.risk.length && !D.monitoring.length && !D.plans.length ? '<div class="empty">No alerts.</div>' : ''}</div>
  <div class="card" id="unsigned"><h2>Unsigned notes</h2>${D.drafts.length ? `<table class="stack"><thead><tr><th>Date</th><th>Patient</th><th>Note</th><th>Clinician</th><th></th></tr></thead><tbody>${D.drafts.map((n) => `<tr><td>${fmtD(n.date)} ${since(n.date) >= 1 ? `<span class="tag rk">${since(n.date)}d</span>` : ''}</td><td>${esc(n.patient)}</td><td>${TPL[n.type].short}</td><td>${esc(uname(n.prov))}</td><td>${n.prov === r.uid ? `<button class="btn s p" data-a="openNote" data-id="${n.id}" data-pid="${n.pid}">Finish</button>` : ''}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">All notes signed.</div>'}</div>` : ''}
  ${r.bill && !r.clin ? `<div class="card"><h2>Billing queue</h2><p class="sub">${c.ready} claims ready (${money(c.readyAmt)}) · ${c.claimProblems} rejected or denied</p><button class="btn p" data-a="go" data-v="billing">Open billing</button></div>` : ''}
  </div></div>`;
}

function schedList(list) {
  if (!list?.length) return '<div class="empty">No appointments.</div>';
  const r = R();
  return `<ul class="sched">${list.map((a) => {
    const p = a.patient, f = a.flags || { missing: [] }, ty = apptRef(a.type)[1];
    const canNote = r.clin && (ty !== 'MED' || r.rx) && a.prov === r.uid;
    const stTag = a.status === 'Completed' ? 'ok' : a.status === 'No-show' || a.status === 'Cancelled' ? 'rk' : ['Checked in', 'In session', 'Requested'].includes(a.status) ? 'wn' : 'mu';
    const open = !['Completed', 'Cancelled', 'No-show'].includes(a.status);
    return `<li><div class="t">${fmtT(a.time)}<small>${a.dur} min</small></div>
    <div><button class="lnk" data-a="openPt" data-id="${a.pid}">${esc(pname(p))}</button> ${riskTag(p.risk)} ${p.part2 && r.clin ? '<span class="tag mu">Part 2</span>' : ''}<div class="sub">${esc(a.type)} · ${esc(uname(a.prov))}</div>
    <div class="row" style="margin-top:6px"><span class="tag ${stTag}">${esc(a.status)}</span><span class="tag mu">${esc(a.mode)}</span>${a.source === 'Portal' ? '<span class="tag">Booked online</span>' : ''}${(r.sched || r.bill) && open ? eligTag(f.elig, p.payer) || `<button class="tag wn" style="border:0;cursor:pointer" data-a="eligCheck" data-pid="${a.pid}">Verify eligibility</button>` : ''}${a.reason ? `<span class="note-s">“${esc(a.reason)}”</span>` : ''}
    ${r.clin ? `${f.phqDue ? `<button class="tag wn" style="border:0;cursor:pointer" data-a="assess" data-t="PHQ9" data-pid="${a.pid}">PHQ-9 due</button>` : ''}${f.aimsDue ? `<button class="tag wn" style="border:0;cursor:pointer" data-a="assess" data-t="AIMS" data-pid="${a.pid}">AIMS due</button>` : ''}` : ''}${f.missing?.length && (r.sched) ? `<button class="tag rk" style="border:0;cursor:pointer" data-a="packet" data-pid="${a.pid}">${f.missing.length} form${f.missing.length > 1 ? 's' : ''} due</button>` : ''}</div></div>
    <div class="acts">${a.status === 'Requested' && r.sched ? `<button class="btn s p" data-a="apSt" data-id="${a.id}" data-v="Scheduled">Confirm</button><button class="btn s r" data-a="apSt" data-id="${a.id}" data-v="Cancelled">Decline</button>` : ''}${a.status === 'Scheduled' && r.sched ? `<button class="btn s" data-a="apSt" data-id="${a.id}" data-v="Checked in">Check in</button>` : ''}
    ${a.mode !== 'In person' && open && r.clin && a.prov === r.uid ? '<button class="btn s" data-a="video">Launch video</button>' : ''}
    ${canNote && !['No-show', 'Cancelled', 'Requested'].includes(a.status) ? (a.noteId ? `<button class="btn s ${a.noteStatus === 'draft' ? 'p' : ''}" data-a="openNote" data-id="${a.noteId}" data-pid="${a.pid}">${a.noteStatus === 'draft' ? 'Continue note' : 'View note'}</button>` : `<button class="btn s p" data-a="noteFromAppt" data-id="${a.id}" data-pid="${a.pid}" data-type="${esc(a.type)}">Start note</button>`) : ''}
    ${['Scheduled', 'Checked in'].includes(a.status) && r.sched ? `<button class="btn s" data-a="apSt" data-id="${a.id}" data-v="No-show">No-show</button><button class="btn s" data-a="apEdit" data-id="${a.id}">Change</button><button class="btn s r" data-a="apSt" data-id="${a.id}" data-v="Cancelled">Cancel</button>` : ''}</div></li>`;
  }).join('')}</ul>`;
}

/* ---------- Schedule ---------- */
const dow = (d) => new Date(d + 'T12:00:00Z').getUTCDay();
const WD = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
/** Date range loaded for the current schedule view: one day, a Sun–Sat week, or the 6-week grid around a month. */
function schedRange() {
  if (S.schedView === 'week') { const s = addDays(-dow(S.day), S.day); return [s, addDays(6, s)]; }
  if (S.schedView === 'month') { const first = S.day.slice(0, 8) + '01', s = addDays(-dow(first), first); return [s, addDays(41, s)]; }
  return [S.day, S.day];
}
const dLabel = (d, o) => new Date(d + 'T12:00:00Z').toLocaleDateString('en-US', { timeZone: 'UTC', ...o });
function schedTitle() {
  if (S.schedView === 'week') { const [a, b] = schedRange(); return `Week of ${dLabel(a, { month: 'short', day: 'numeric' })} – ${dLabel(b, { month: 'short', day: 'numeric', year: 'numeric' })}`; }
  if (S.schedView === 'month') return dLabel(S.day.slice(0, 8) + '01', { month: 'long', year: 'numeric' });
  return `${dLabel(S.day, { weekday: 'long', month: 'long', day: 'numeric' })}${S.day === today() ? ' · Today' : ''}`;
}
const apptCls = (a) => (a.status === 'Cancelled' || a.status === 'No-show' ? 'x' : a.status === 'Completed' ? 'ok' : a.status === 'Requested' ? 'rq' : ['Checked in', 'In session'].includes(a.status) ? 'wn' : '');
/** Compact appointment chip for week/month cells; opens that day in day view, where all actions are. */
const apptChip = (a, withType) => `<button class="cal-a ${apptCls(a)}${a.patient.risk === 'High' ? ' hr' : ''}" data-a="schedDay" data-d="${a.date}" title="${esc(`${fmtT(a.time)} · ${pname(a.patient)} · ${a.type} · ${uname(a.prov)} · ${a.status}`)}"><b>${fmtT(a.time)}</b> ${esc(a.patient.last)}${withType ? `<small>${esc(a.type)} · ${esc(uname(a.prov))}</small>` : ''}</button>`;
function weekGrid(list) {
  const [s] = schedRange(), days = [...Array(7)].map((_, i) => addDays(i, s));
  return `<div class="cal wk">${days.map((d) => { const L = list.filter((a) => a.date === d); return `<div class="cal-d${d === today() ? ' td' : ''}"><button class="cal-h" data-a="schedDay" data-d="${d}"><span>${WD[dow(d)]}</span> <b>${+d.slice(8)}</b>${L.length ? `<small>${L.length} appt${L.length > 1 ? 's' : ''}</small>` : ''}</button>${L.map((a) => apptChip(a, true)).join('') || '<div class="note-s cal-e">—</div>'}</div>`; }).join('')}</div>`;
}
function monthGrid(list) {
  const [s] = schedRange(), mo = S.day.slice(0, 7), MAX = 3;
  return `<div class="cal mo">${WD.map((w) => `<div class="cal-w">${w}</div>`).join('')}${[...Array(42)].map((_, i) => { const d = addDays(i, s), L = list.filter((a) => a.date === d); return `<div class="cal-d${d.slice(0, 7) !== mo ? ' out' : ''}${d === today() ? ' td' : ''}"><button class="cal-h" data-a="schedDay" data-d="${d}"><b>${+d.slice(8)}</b>${L.length ? `<span class="mo-n" aria-label="${L.length} appointment${L.length > 1 ? 's' : ''}">${L.length}</span>` : ''}</button>${L.slice(0, MAX).map((a) => apptChip(a, false)).join('')}${L.length > MAX ? `<button class="lnk cal-more" data-a="schedDay" data-d="${d}">+${L.length - MAX} more</button>` : ''}</div>`; }).join('')}</div>`;
}
function vSched() {
  const r = R(); if (!r.sched && !r.bill) return restricted('Scheduling');
  const f = S.provFilter, v = S.schedView || 'day', list = (S.sched || []).filter((a) => !f || a.prov === f);
  const unit = { day: 'day', week: 'week', month: 'month' }[v];
  const counted = list.filter((a) => !['Cancelled', 'No-show'].includes(a.status) && (v !== 'month' || a.date.slice(0, 7) === S.day.slice(0, 7))).length;
  return `<div class="top"><div><h1>Schedule</h1><div class="sub">${schedTitle()}${v !== 'day' ? ` · ${counted} appointment${counted !== 1 ? 's' : ''}` : ''}</div></div>
  <div class="row"><div class="seg" role="group" aria-label="Schedule view">${[['day', 'Day'], ['week', 'Week'], ['month', 'Month']].map(([k, l]) => `<button class="btn${v === k ? ' on' : ''}" data-a="schedView" data-v="${k}" aria-pressed="${v === k}">${l}</button>`).join('')}</div>
  <button class="btn" data-a="day" data-v="-1" aria-label="Previous ${unit}">‹ Prev</button><button class="btn" data-a="day" data-v="0">Today</button><button class="btn" data-a="day" data-v="1" aria-label="Next ${unit}">Next ›</button><input type="date" id="dayPick" value="${S.day}" style="width:auto">
  ${(r.sched || r.bill) && v === 'day' ? '<button class="btn" data-a="eligDay">Verify eligibility for this day</button>' : ''}<select id="provF" style="width:auto">${opt(clinicians().map((u) => [u.id, uname(u.id)]), f, 'All clinicians')}</select>${r.sched ? '<button class="btn p" data-a="newAppt">New appointment</button>' : ''}</div></div>
  ${v === 'week' ? weekGrid(list) : v === 'month' ? monthGrid(list) : `<div class="card">${schedList(list)}</div>`}
  <p class="note-s">${v === 'day' ? 'Check-in shows screenings due (PHQ-9 every 30 days, AIMS every 6 months on antipsychotics) and missing intake forms. Telehealth visits bill POS 10 with modifier 95 (video) or 93 (audio-only).' : 'Click a day or an appointment to open that day, where you can check in, start notes, change or cancel. Red edge = high-risk patient; faded = cancelled or no-show; dashed = online request awaiting confirmation.'}</p>`;
}

/* ---------- Patients ---------- */
function ptRows() {
  const L = S.list || [];
  if (!L.length) return '<tr><td colspan="6" class="empty">No matching patients.</td></tr>';
  return L.map((p) => `<tr><td><button class="lnk" data-a="openPt" data-id="${p.id}">${esc(p.last)}, ${esc(p.first)}</button> ${riskTag(p.risk)} ${p.status === 'Inactive' ? '<span class="tag mu">Inactive</span>' : ''}</td><td>${fmtD(p.dob)} (${ageOf(p.dob)})</td><td>${esc(p.mrn)}</td><td>${esc(p.payer)}</td><td>${esc(uname(p.prescriber))}${p.therapist ? '<br><span class="sub">' + esc(uname(p.therapist)) + '</span>' : ''}</td><td>${p.nextAppt ? fmtD(p.nextAppt.slice(0, 10)) + ' ' + fmtT(p.nextAppt.slice(11)) : '—'}</td></tr>`).join('');
}
function vPatients() {
  return `<div class="top"><div><h1>Patients</h1><div class="sub">${(S.list || []).length} ${S.pstatus === 'All' ? '' : S.pstatus.toLowerCase() + ' '}patients${S.ptq ? ' matching' : ''}</div></div>${R().sched ? '<button class="btn p" data-a="newPt">New patient intake</button>' : ''}</div>
  <div class="card"><div class="row" style="margin-bottom:10px"><input id="ptq" type="search" placeholder="Search name, MRN, phone or DOB (YYYY-MM-DD)" aria-label="Search patients" style="max-width:420px" value="${esc(S.ptq)}"><select id="pstatus" style="width:auto">${opt([['Active', 'Active'], ['Inactive', 'Inactive'], ['All', 'All']], S.pstatus)}</select></div>
  <table class="stack"><thead><tr><th>Patient</th><th>DOB (age)</th><th>MRN</th><th>Payer</th><th>Care team</th><th>Next visit</th></tr></thead><tbody id="ptlist">${ptRows()}</tbody></table></div>`;
}

/* ---------- Chart ---------- */
const TABS = [['summary', 'Summary', () => 1], ['notes', 'Notes', (r) => r.clin || r.role === 'BILL'], ['dx', 'Diagnoses', (r) => r.clin], ['meds', 'Medications', (r) => r.clin || r.role === 'BILL'], ['assess', 'Assessments', (r) => r.clin], ['plan', 'Treatment plan', (r) => r.clin], ['labs', 'Labs & monitoring', (r) => r.clin], ['docs', 'Consents & documents', (r) => r.sched], ['portal', 'Patient portal', (r) => r.sched], ['bill', 'Billing', (r) => r.bill]];
const ctx = () => ({ appts: S.chart.appts, meds: S.chart.meds });
function vChart() {
  const C = S.chart, p = C?.patient; if (!p) return '<div class="card empty">Loading chart…</div>';
  const r = R(), tabs = TABS.filter((t) => t[2](r)); if (!tabs.find((t) => t[0] === S.tab)) S.tab = 'summary';
  const T = { summary: tSummary, notes: tNotes, dx: tDx, meds: (pp) => MD().tab({ ...pp, status: pp.status === 'Inactive' ? 'Discharged' : 'Active' }), assess: tAssess, plan: tPlan, labs: tLabs, docs: tDocs, bill: tBill, portal: tPortal }[S.tab];
  const allowed = Object.keys(TPL).filter((k) => r.clin && (k !== 'MED' || r.rx));
  const mon = r.clin ? monitoring(C.meds, C.labs, C.assess) : [];
  return `<div class="card"><div class="pthead"><div><h1>${esc(pname(p))}</h1><div class="facts"><span><b>${ageOf(p.dob)}</b> y · ${esc(p.sex)}${p.pron ? ' · ' + esc(p.pron) : ''}</span><span>DOB <b>${fmtD(p.dob)}</b></span><span>MRN <b>${esc(p.mrn)}</b></span><span>${esc(p.payer)}</span><span>${esc(p.lang)}</span>${p.status === 'Inactive' ? '<span class="tag mu">Inactive</span>' : ''}</div></div>
  <div class="row">${riskTag(p.risk)}${allergyTag(p)}${p.part2 ? '<span class="tag wn">42 CFR Part 2</span>' : ''}</div><span class="sp"></span>
  <div class="row">${p.status === 'Active' ? allowed.map((k) => `<button class="btn s p" data-a="newNote" data-t="${k}">+ ${TPL[k].short}</button>`).join('') : ''}${r.sched ? `<button class="btn s p" data-a="editPt">Edit demographics</button>` : ''}</div></div></div>
  ${p.part2 && r.clin ? '<div class="banner wn" style="margin-top:12px">This record contains substance use disorder treatment information protected by 42 CFR Part 2. Redisclosure requires the patient’s written consent.</div>' : ''}
  <div class="chartwrap"><nav class="vtabs" role="tablist" aria-label="Chart sections">${tabs.map(([k, l]) => `<button role="tab" aria-selected="${S.tab === k}" class="${S.tab === k ? 'on' : ''}" data-a="tab" data-v="${k}">${l}${k === 'notes' && r.clin && C.notes.some((n) => n.status === 'draft') ? '<span class="ct">!</span>' : ''}${k === 'labs' && mon.some((m) => m.st === 'Overdue' || m.st === 'Never done') ? '<span class="ct">!</span>' : ''}${k === 'portal' && C.msgs?.some((m) => m.sender === 'patient' && !m.read_at) ? '<span class="ct">!</span>' : ''}</button>`).join('')}</nav><div class="chartbody">${T(p)}</div></div>`;
}
const lastAs = (type) => S.chart.assess.filter((a) => a.type === type).slice(-1)[0];
const tSummary = (p) => tSummary0(p) + extCard(p);
function tSummary0(p) {
  const r = R(), C = S.chart;
  const appts = C.appts.filter((a) => a.date >= today() && !['Cancelled', 'No-show'].includes(a.status)).sort((a, b) => (a.date + a.time < b.date + b.time ? -1 : 1)).map((a) => ({ ...a, patient: p, flags: null }));
  const mf = missingForms(p, ctx());
  const missing = mf.length && r.sched ? `<div class="banner"><span>Missing required forms: ${mf.map((k) => esc(formByKey(k)?.title || k)).join(', ')}</span><button class="btn s p" data-a="packet" data-pid="${p.id}">Start intake packet</button></div>` : '';
  if (!r.clin) return `${missing}<div class="grid g2"><div class="card"><h2>Demographics & coverage</h2><table><tbody><tr><td>Phone</td><td>${esc(p.phone)}</td></tr><tr><td>Email</td><td>${esc(p.email)}</td></tr><tr><td>Address</td><td>${esc(p.addr)}</td></tr><tr><td>Payer</td><td>${esc(p.payer)}</td></tr><tr><td>Member ID</td><td>${esc(p.member)}</td></tr><tr><td>Prescriber</td><td>${esc(uname(p.prescriber))}</td></tr><tr><td>Therapist</td><td>${esc(p.therapist ? uname(p.therapist) : '—')}</td></tr><tr><td>Balance</td><td>${money(p.bal)}</td></tr></tbody></table></div><div class="card"><h2>Upcoming appointments</h2>${schedList(appts)}</div></div>`;
  const ms = C.meds, mon = monitoring(ms, C.labs, C.assess).filter((m) => m.st !== 'Current'), warn = interactions(ms.map((m) => m.name));
  const phq = C.assess.filter((a) => a.type === 'PHQ9');
  const mbc = phq.length >= 2 ? (() => { const a = phq[0].s, b = phq[phq.length - 1].s, pc = a ? Math.round(((a - b) / a) * 100) : 0; return `PHQ-9 ${a} → ${b} (${pc >= 0 ? pc + '% reduction' : Math.abs(pc) + '% increase'})${pc >= 50 ? ' · treatment response' : ''}${b < 5 ? ' · remission' : ''}`; })() : '';
  return `${missing}${warn.map((w) => `<div class="banner wn">${esc(w)}</div>`).join('')}<div class="grid g2">
  <div class="card"><h2>Problem list</h2>${C.dx.map((d, i) => `<div style="padding:4px 0"><b>${esc(d.code)}</b> ${esc(dxName(d.code))} ${i === 0 ? '<span class="tag">Primary</span>' : ''}</div>`).join('') || '<div class="empty">No diagnoses.</div>'}
  <h2 style="margin:16px 0 8px">Active medications</h2>${ms.map((m) => `<div style="padding:4px 0"><b>${esc(m.name)} ${esc(m.strength)}</b> — ${esc(m.directions)} ${m.schedule ? `<span class="tag wn">${esc(m.schedule)}</span>` : ''}</div>`).join('') || '<div class="empty">None.</div>'}</div>
  <div class="card"><h2>Measurement-based care</h2>${mbc ? `<div class="banner ok">${mbc}</div>` : ''}${Object.keys(ASSESS).map((t) => { const l = lastAs(t); return `<div class="barrow"><span>${esc(ASSESS[t].name.split(' ')[0])}</span>${l ? `<div class="barw"><div class="bar l${l.lvl}" style="width:${Math.max(3, (l.s / ASSESS[t].max) * 100)}%"></div></div><span>${l.s} · ${esc(l.band)}<br><span class="note-s">${fmtD(l.date)}${l.via === 'portal' ? ' · portal' : ''}</span></span>` : `<span class="note-s">Not on file</span><button class="btn s" data-a="assess" data-t="${t}" data-pid="${p.id}">Administer</button>`}</div>`; }).join('')}</div>
  <div class="card"><h2>Monitoring due</h2>${mon.length ? mon.map((m) => `<div class="row" style="padding:4px 0"><span>${esc(m.test)}</span>${lvlTag(m.st === 'Due soon' ? 1 : 3, m.st)}<span class="note-s">for ${esc(m.med)}${m.last ? ' · last ' + fmtD(m.last) : ''}</span></div>`).join('') : '<div class="empty">All monitoring current.</div>'}</div>
  <div class="card"><h2>Recent notes</h2>${C.notes.slice(0, 5).map((n) => `<div class="row" style="padding:4px 0"><span>${fmtD(n.date)}</span><button class="lnk" data-a="openNote" data-id="${n.id}">${TPL[n.type].short}</button><span class="note-s">${esc(uname(n.prov))}</span>${n.status === 'draft' ? '<span class="tag rk">Unsigned</span>' : ''}</div>`).join('') || '<div class="empty">No notes yet.</div>'}
  <h2 style="margin:16px 0 8px">Upcoming appointments</h2>${appts.slice(0, 3).map((a) => `<div class="row" style="padding:4px 0"><span>${fmtD(a.date)} ${fmtT(a.time)}</span><span>${esc(a.type)}</span><span class="note-s">${esc(uname(a.prov))} · ${esc(a.mode)}</span></div>`).join('') || '<div class="empty">None scheduled.</div>'}</div></div>`;
}
function tNotes() {
  const L = S.chart.notes;
  return `<div class="card"><table class="stack"><thead><tr><th>Date</th><th>Note</th><th>Clinician</th><th>Codes</th><th>Status</th><th></th></tr></thead><tbody>${L.map((n) => `<tr><td>${fmtD(n.date)}</td><td>${TPL[n.type].name}</td><td>${esc(uname(n.prov))}</td><td>${(n.status === 'signed' ? n.cpt : cptFor(n)).join(', ') || '—'}</td><td>${n.status === 'signed' ? '<span class="tag ok">Signed</span>' : '<span class="tag rk">Draft</span>'}${(n.addenda || []).length ? ' <span class="tag mu">Addendum</span>' : ''}</td><td><button class="btn s" data-a="openNote" data-id="${n.id}">${n.status === 'draft' && n.prov === R().uid ? 'Edit' : 'View'}</button></td></tr>`).join('') || '<tr><td colspan="6" class="empty">No notes.</td></tr>'}</tbody></table></div>`;
}
function tDx() {
  const L = S.chart.dx;
  return `<div class="card"><h2>Diagnoses</h2><table class="stack"><thead><tr><th>Code</th><th>Description</th><th></th></tr></thead><tbody>${L.map((d, i) => `<tr><td><b>${esc(d.code)}</b></td><td>${esc(dxName(d.code))} ${i === 0 ? '<span class="tag">Primary</span>' : ''}</td><td class="n">${i ? `<button class="btn s" data-a="dxPri" data-id="${d.id}">Make primary</button>` : ''} <button class="btn s r" data-a="dxDel" data-id="${d.id}">Resolve</button></td></tr>`).join('') || '<tr><td colspan="3" class="empty">No active diagnoses.</td></tr>'}</tbody></table>
  <div class="row" style="margin-top:14px"><select id="dxAdd" style="max-width:520px">${opt(DX.filter((d) => !L.find((x) => x.code === d[0])).map((d) => [d[0], d[0] + ' — ' + d[1]]), '', 'Add diagnosis…')}</select><button class="btn p" data-a="dxAdd">Add</button></div></div>`;
}
function tAssess(p) {
  return `<div class="card"><h2>Administer</h2><div class="row">${Object.entries(ASSESS).map(([k, a]) => `<button class="btn" data-a="assess" data-t="${k}" data-pid="${p.id}">${esc(a.name)}</button>`).join('')}</div></div>
  <div class="grid g2" style="margin-top:14px">${Object.entries(ASSESS).map(([k, a]) => { const h = S.chart.assess.filter((x) => x.type === k); if (!h.length) return ''; return `<div class="card"><h2>${esc(a.name)}</h2>${h.map((x) => `<div class="barrow"><span>${fmtD(x.date)}</span><div class="barw"><div class="bar l${x.lvl}" style="width:${Math.max(3, (x.s / a.max) * 100)}%"></div></div><span>${x.s} · ${esc(x.band)}${x.via === 'portal' ? ' <span class="note-s">portal</span>' : ''}</span></div>`).join('')}</div>`; }).join('')}</div>`;
}
const GOALS = ['Reduce depressive symptoms (PHQ-9 below 10)', 'Reduce anxiety (GAD-7 below 10)', 'Maintain mood stability without hospitalization', 'Reduce trauma symptoms and improve daily functioning', 'Maintain abstinence from non-prescribed substances', 'Improve attention and task completion', 'Reduce compulsive behaviors and obsessional distress', 'Eliminate self-harm behaviors', 'Improve medication adherence', 'Improve sleep to 7+ hours most nights'];
const OBJS = ['Attend scheduled sessions at least 90% of the time', 'Take medication as prescribed daily', 'Complete behavioral activation log 5 of 7 days', 'Identify and challenge 2 negative thoughts per week', 'Practice breathing / relaxation daily', 'Use grounding skills when triggered', 'Complete exposure hierarchy steps weekly', 'Use safety plan when distressed', 'Attend all MAT visits', 'Negative UDS for non-prescribed substances', 'Use planner for school / work tasks daily'];
const INTS = ['CBT', 'DBT', 'ACT', 'TF-CBT', 'Exposure / ERP', 'Motivational interviewing', 'Mindfulness', 'Family therapy', 'Group therapy', 'Medication management', 'Psychoeducation', 'Case management', 'Peer support'];
function tPlan() {
  const pl = S.chart.plan;
  if (!pl) return `<div class="card"><h2>No treatment plan yet</h2><p class="sub">Most payers, including Texas Medicaid, expect an individualized plan with measurable goals, reviewed at least every 90 days.</p><button class="btn p" data-a="probAdd">Create treatment plan</button></div>`;
  const dd = since(pl.review);
  return `<div class="card"><div class="row"><h2>Treatment plan</h2><span class="note-s">Started ${fmtD(pl.start)}</span>${dd > 0 ? `<span class="tag rk">Review overdue ${dd} days</span>` : dd > -14 ? `<span class="tag wn">Review due ${fmtD(pl.review)}</span>` : `<span class="tag ok">Next review ${fmtD(pl.review)}</span>`}<span class="sp"></span><button class="btn" data-a="planReview">Mark reviewed (+90 days)</button><button class="btn p" data-a="probAdd">Add problem</button></div></div>
  ${pl.problems.map((pr, i) => `<div class="card" style="margin-top:12px"><div class="row"><h3>Problem ${i + 1}: ${esc(pr.dx)} ${esc(dxName(pr.dx))}</h3><span class="sp"></span>${pl.problems.length > 1 ? `<button class="btn s r" data-a="probDel" data-id="${esc(pr.id)}">Remove</button>` : ''}</div>
  <p style="margin:8px 0"><b>Goal:</b> ${esc(pr.goal)}</p><div class="fgrid"><div><div class="note-s">Objectives</div>${pr.objs.map((o) => `<div>• ${esc(o)}</div>`).join('')}</div><div><div class="note-s">Interventions</div>${esc(pr.ints.join(', '))}</div><div><div class="note-s">Frequency · target</div>${esc(pr.freq)} · ${fmtD(pr.target)}</div></div></div>`).join('')}
  <div class="card" style="margin-top:12px"><h3 style="margin-bottom:8px">Signatures</h3><div class="chips">${[['part', 'Patient participated in developing plan'], ['pt', 'Patient signed'], ['cl', 'Clinician signed']].map(([k, l]) => `<label class="chip"><input type="checkbox" data-plansig="${k}" ${pl.sig?.[k] ? 'checked' : ''}><span>${l}${pl.sig?.[k] && pl.sig[k] !== true ? ' · ' + fmtD(pl.sig[k]) : ''}</span></label>`).join('')}</div>${pl.sig?.clBy ? `<p class="note-s">Clinician signature: ${esc(pl.sig.clBy)}</p>` : ''}</div>`;
}
function tLabs() {
  const C = S.chart, mon = monitoring(C.meds, C.labs, C.assess), labs = [...C.labs].reverse();
  return `<div class="grid g2"><div class="card"><h2>Medication monitoring</h2>${mon.length ? `<table class="stack"><thead><tr><th>Test</th><th>For</th><th>Every</th><th>Last</th><th>Status</th></tr></thead><tbody>${mon.map((m) => `<tr><td>${esc(m.test)}</td><td>${esc(m.med)}</td><td>${m.days} days</td><td>${fmtD(m.last)}</td><td>${lvlTag(m.st === 'Current' ? 0 : m.st === 'Due soon' ? 2 : 3, m.st)}</td></tr>`).join('')}</tbody></table><p class="note-s">Default intervals follow common APA / ADA guidance; adjust to your protocols.</p>` : '<div class="empty">No monitored medications.</div>'}</div>
  <div class="card"><div class="row" style="margin-bottom:8px"><h2>Results</h2><span class="sp"></span><button class="btn p" data-a="labAdd">Add result</button></div><table class="stack"><thead><tr><th>Date</th><th>Test</th><th>Result</th></tr></thead><tbody>${labs.map((l) => `<tr><td>${fmtD(l.date)}</td><td>${esc(l.test)}</td><td>${esc(l.value)}</td></tr>`).join('') || '<tr><td colspan="3" class="empty">No results.</td></tr>'}</tbody></table></div></div>`;
}
const medsNoConsent = (p) => { const f = S.chart.forms.filter((x) => x.form === 'medc' && x.status === 'Signed'); if (p.consents.medc && !f.some((x) => Object.keys(x.data || {}).length)) return []; return S.chart.meds.filter((m) => !f.some((x) => String(x.data?.med || '').startsWith(m.name))); };
function tDocs(p) {
  const C = S.chart, r = R(), req = reqForms(p, ctx()), miss = missingForms(p, ctx()), nc = r.clin ? medsNoConsent(p) : [];
  const reqs = C.formRequests || [], pending = C.forms.filter((x) => x.status === 'Signed' && formRef(x.form)?.cosign && !x.cosignAt && x.via !== 'paper');
  const row = (F) => {
    const on = p.consents[F.key], last = C.forms.find((x) => x.form === F.id && x.status === 'Signed'), isReq = req.includes(F.key), asked = reqs.find((x) => x.form === F.id);
    const cos = last && F.cosign && last.via !== 'paper' ? (last.cosignAt ? `<div class="note-s">Provider signed ${new Date(last.cosignAt).toLocaleDateString('en-US')}</div>` : '<div><span class="tag wn">Provider signature pending</span></div>') : '';
    return `<tr><td><b>${esc(F.title)}</b> ${isReq ? '<span class="tag mu">Required</span>' : ''}${F.cosign ? `<span class="tag mu">${F.cosign === 'rx' ? 'Prescriber' : 'Clinician'} countersigns</span>` : ''}<div class="note-s">${esc(F.basis)}${F.link ? ` · <a href="${esc(F.link[1])}" target="_blank" rel="noopener">${esc(F.link[0])}</a>` : ''}</div></td>
    <td>${on ? `<span class="tag ok">On file · ${fmtD(on)}</span>${last?.via === 'paper' ? '<div class="note-s">Paper copy</div>' : last?.via === 'portal' ? '<div class="note-s">E-signed in portal</div>' : ''}` : isReq ? '<span class="tag rk">Missing</span>' : '<span class="tag mu">Not on file</span>'}${asked ? '<div><span class="tag">Sent to portal</span></div>' : ''}${cos}</td>
    <td class="n"><button class="btn s p" data-a="formOpen" data-f="${F.id}">${on && !F.multi ? 'Re-sign' : F.multi && on ? 'Add another' : 'Fill & sign'}</button>${portalSignable(F) && !asked ? ` <button class="btn s" data-a="sendPortal" data-f="${F.id}" title="Ask the patient to e-sign in the patient portal">Send to portal</button>` : ''}${last ? ` <button class="btn s" data-a="formView" data-id="${last.id}">View</button>` : ''}${!on && !F.staff ? ` <button class="btn s" data-a="paperOnFile" data-f="${F.id}" title="Signed paper copy is in the chart">Paper on file</button>` : ''}</td></tr>`;
  };
  const provDocs = C.forms.filter((x) => formRef(x.form)?.prov), patForms = C.forms.filter((x) => !formRef(x.form)?.prov);
  const hist = (L) => `<table class="stack"><thead><tr><th>Signed</th><th>Form</th><th>Signer</th><th>Status</th><th></th></tr></thead><tbody>${L.map((x) => `<tr><td>${fmtTS(x.at)}</td><td>${esc(formRef(x.form)?.title || x.form)}${x.form === 'medc' && x.data?.med ? '<div class="note-s">' + esc(x.data.med === 'Other — enter below' ? x.data.medother : x.data.med) + '</div>' : ''}${['roi', 'part2', 'psyn', 'coc'].includes(x.form) && x.data?.to ? '<div class="note-s">To: ' + esc(x.data.to) + '</div>' : ''}</td><td>${esc(x.signer?.name || '')}<div class="note-s">${esc(x.signer?.type || '')} · ${esc(x.via)}${x.cosignAt ? ' · countersigned by ' + esc(x.cosign?.name || '') : ''}</div></td><td>${x.status === 'Signed' ? (formRef(x.form)?.cosign && !x.cosignAt && x.via !== 'paper' ? '<span class="tag wn">Awaiting provider</span>' : '<span class="tag ok">Signed</span>') : `<span class="tag mu">${esc(x.status)}${x.endedAt ? ' ' + new Date(x.endedAt).toLocaleDateString('en-US') : ''}</span>`}</td><td class="n"><button class="btn s" data-a="formView" data-id="${x.id}">View</button></td></tr>`).join('')}</tbody></table>`;
  return `${miss.length ? `<div class="banner"><span>Missing required forms: ${miss.map((k) => esc(formByKey(k)?.title || k)).join(', ')}</span><button class="btn s p" data-a="packet" data-pid="${p.id}">Start intake packet</button>${miss.some((k) => portalSignable(formByKey(k))) ? ` <button class="btn s" data-a="sendPortal" data-f="${miss.filter((k) => portalSignable(formByKey(k))).map((k) => formByKey(k).id).join(',')}">Send missing to portal</button>` : ''}</div>` : '<div class="banner ok">All required intake and consent forms are on file.</div>'}
  ${pending.length ? `<div class="banner wn"><span>Provider signature needed: ${pending.map((x) => esc(formRef(x.form).title)).join(', ')}</span>${pending.filter((x) => canCosign(formRef(x.form), r.role)).map((x) => `<button class="btn s p" data-a="cosignOpen" data-id="${x.id}">Sign ${esc(formRef(x.form).title.split(' ').slice(0, 3).join(' '))}</button>`).join(' ')}</div>` : ''}
  ${reqs.length ? `<div class="banner in"><span>Waiting for the patient to e-sign in the portal: ${reqs.map((x) => `${esc(formRef(x.form)?.title || x.form)} <button class="lnk" data-a="reqCancel" data-id="${x.id}" aria-label="Cancel request">cancel</button>`).join(' · ')}</span></div>` : ''}
  ${nc.length ? `<div class="banner wn">No signed medication consent for: ${nc.map((m) => esc(m.name)).join(', ')}</div>` : ''}
  ${p.part2 && !p.consents.part2c ? '<div class="banner">Part 2 record without a Part 2 consent on file — do not disclose SUD records.</div>' : ''}
  <div class="card"><div class="row" style="margin-bottom:8px"><h2>Patient forms</h2><span class="sp"></span><button class="btn" data-a="sendPortal" data-f="">Send forms to portal…</button><button class="btn p" data-a="packet" data-pid="${p.id}">Start intake packet</button></div>
  <p class="note-s" style="margin-top:0">Patients e-sign on this screen (tablet or signature pad), or in the patient portal from any phone or computer. Texas HHSC does not publish one required intake packet for private outpatient practices; each form follows the rule named under it. Have your healthcare attorney review the wording before go-live.</p>
  <table class="stack"><thead><tr><th>Form</th><th>Status</th><th></th></tr></thead><tbody>${PATIENT_FORMS.map(row).join('')}</tbody></table>
  <div class="chips" style="margin-top:14px"><label class="chip"><input type="checkbox" id="part2" ${p.part2 ? 'checked' : ''}><span>Record contains 42 CFR Part 2–protected SUD treatment information</span></label></div></div>
  <div class="card" style="margin-top:14px"><h2>Provider documents</h2><p class="note-s" style="margin-top:0">Written and e-signed by the clinician. Print or save as PDF from the document view to give to the patient or fax.</p>
  <table class="stack"><tbody>${PROVIDER_DOCS.map((F) => `<tr><td><b>${esc(F.title)}</b><div class="note-s">${esc(F.basis)}</div></td><td class="n">${r.clin ? `<button class="btn s p" data-a="formOpen" data-f="${F.id}">Write & sign</button>` : '<span class="note-s">Clinicians only</span>'}</td></tr>`).join('')}</tbody></table>
  ${provDocs.length ? `<h3 style="margin:14px 0 6px">Signed provider documents</h3>${hist(provDocs)}` : ''}</div>
  <div class="card" style="margin-top:14px"><h2>Official forms & outside documents</h2><p class="note-s" style="margin-top:0">Court and federal forms must be completed on the agency’s own form, so they are linked here, not copied. Complete and sign the official form, then upload the signed copy below so it stays in the chart.</p>
  ${OFFICIAL_FORMS.map((g) => `<h3 style="margin:12px 0 6px">${esc(g.group)}</h3><ul class="olinks">${g.items.map(([t, u, n]) => `<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a><div class="note-s">${esc(n)}</div></li>`).join('')}</ul>`).join('')}
  ${C.documents ? `<h3 style="margin:14px 0 6px">Uploaded documents</h3>${C.documents.length ? `<table class="stack"><thead><tr><th>Document</th><th>Category</th><th>Date</th><th></th></tr></thead><tbody>${C.documents.map((d) => `<tr><td><b>${esc(d.title)}</b><div class="note-s">${d.type === 'application/pdf' ? 'PDF' : 'Image'} · ${Math.max(1, Math.round(d.size / 1024))} KB · added ${fmtTS(d.at)}</div></td><td>${esc(d.category)}</td><td>${d.docDate ? fmtD(d.docDate) : '—'}</td><td class="n"><a class="btn s" href="/api/files/${d.id}" target="_blank" rel="noopener">View</a></td></tr>`).join('')}</tbody></table>` : '<div class="empty">No uploaded documents.</div>'}
  <div class="fgrid" style="margin-top:12px"><label class="fl"><span class="req">Document name</span><input id="doc_title" type="text" maxlength="120" placeholder="e.g. FMLA WH-380-E signed"></label><label class="fl"><span class="req">Category</span><select id="doc_cat">${opt(DOC_CATS.map((c) => [c, c]), DOC_CATS[0])}</select></label><label class="fl"><span>Document date</span><input id="doc_date" type="date"></label><label class="fl"><span class="req">File (PDF, JPEG or PNG, up to 10 MB)</span><input id="doc_file" type="file" accept="application/pdf,image/jpeg,image/png,image/webp"></label></div><div id="doc_err"></div><div class="row" style="margin-top:8px"><button class="btn p" data-a="docUpload">Upload</button></div>` : ''}</div>
  <div class="card" style="margin-top:14px"><h2>Signed form history</h2>${patForms.length ? hist(patForms) : '<div class="empty">No signed forms yet.</div>'}</div>`;
}
function tPortal(p) {
  const C = S.chart, a = C.portal, msgs = C.msgs || [], pl = C.appts.filter((x) => x.source === 'Portal'), online = C.forms.filter((f) => f.via === 'portal');
  const status = !a ? '<span class="tag mu">Not invited</span>' : a.status === 'active' ? '<span class="tag ok">Active</span>' : a.status === 'invited' ? `<span class="tag wn">Invited · code expires ${fmtD(a.codeExpires)}</span>` : '<span class="tag mu">Disabled</span>';
  return `<div class="grid g2"><div class="card"><h2>Portal access</h2><p>${status}${a?.locked ? ' <span class="tag rk">Locked</span>' : ''}</p>${a ? `<p class="note-s">${esc(a.email || '')}${a.lastLogin ? ' · last sign-in ' + fmtTS(a.lastLogin) : ''}</p>` : ''}
  <div class="row">${!a || a.status !== 'active' ? `<button class="btn p" data-a="pInvite">${a ? 'Send new invite code' : 'Invite to portal'}</button>` : '<button class="btn" data-a="pInvite">Reset access (new invite)</button>'}${a && a.status !== 'disabled' ? '<button class="btn r" data-a="pDisable">Disable access</button>' : ''}${a?.locked ? '<button class="btn" data-a="pUnlock">Unlock</button>' : ''}</div>
  <p class="note-s">Patients activate at <b>${esc(location.origin)}/portal.html</b> with the invite code and their date of birth. Missing intake forms and due questionnaires appear in their portal automatically.</p></div>
  <div class="card"><div class="row" style="margin-bottom:8px"><h2>Messages</h2><span class="sp"></span>${a && a.status === 'active' ? `<button class="btn s p" data-a="replyMsg" data-pid="${p.id}">New message</button>` : ''}</div><div style="max-height:300px;overflow:auto">${msgs.map((m) => `<div class="msg ${m.sender === 'staff' ? 'me' : 'them'}">${esc(m.text)}<small>${esc(m.by_name)} · ${fmtTS(m.at)}</small></div>`).join('') || '<p class="empty">No messages.</p>'}</div></div>
  <div class="card"><h2>Online activity</h2>${pl.map((x) => `<div class="row" style="padding:4px 0"><span>${fmtD(x.date)} ${fmtT(x.time)}</span><span>${esc(x.type)}</span><span class="tag ${x.status === 'Requested' ? 'wn' : x.status === 'Cancelled' ? 'rk' : 'mu'}">${esc(x.status)}</span></div>`).join('')}${online.map((f) => `<div class="row" style="padding:4px 0"><span>${fmtTS(f.at)}</span><span>Signed ${esc(formRef(f.form)?.title || f.form)}</span></div>`).join('')}${!pl.length && !online.length ? '<p class="empty">No online bookings or forms yet.</p>' : ''}</div>
  <div class="card"><h2>Insurance card</h2><div class="fgrid">${[['front', p.cardFront], ['back', p.cardBack]].map(([k, id]) => `<div class="fl"><span>${k === 'front' ? 'Front' : 'Back'}</span>${id ? `<img class="cardimg" alt="Insurance card ${k}" src="/api/files/${esc(id)}">` : '<span class="note-s">Not on file</span>'}${R().sched ? `<input type="file" accept="image/*" data-card="${k}">` : ''}</div>`).join('')}</div></div></div>`;
}
function eligSummaryH(e) {
  if (!e) return '<p class="sub">Not verified yet.</p>';
  if (e.status !== 'Active') return `<div class="banner">${esc(e.status === 'Error' ? 'Payer returned an error' : 'Coverage inactive')}: ${esc(e.msg || '')}</div><p class="note-s">Checked ${fmtD(e.date)} · trace ${esc(e.traceId || '')}</p>`;
  return `<div class="banner ok" style="display:block"><b>Active coverage</b> · ${esc(e.plan || '')}</div><table><tbody><tr><td>Mental health copay</td><td class="n">${e.copay ? money(e.copay) : '—'}</td></tr><tr><td>Coinsurance</td><td class="n">${e.coins ? Math.round(e.coins * 100) + '%' : '—'}</td></tr><tr><td>Deductible remaining</td><td class="n">${e.ded ? money(e.dedRem) + ' of ' + money(e.ded) : '—'}</td></tr>${e.oopRem != null ? `<tr><td>Out-of-pocket remaining</td><td class="n">${money(e.oopRem)}</td></tr>` : ''}</tbody></table>${(e.limits || []).map((l) => `<div class="banner wn" style="margin-top:8px">${esc(l)}</div>`).join('')}<p class="note-s">Checked ${fmtD(e.date)}${e.dos ? ' for DOS ' + fmtD(e.dos) : ''} · Stedi trace ${esc(e.traceId || '')}${e.simulated ? ' · simulated response' : ''}</p>`;
}
const cTag = (c) => `<span class="tag ${{ Paid: 'ok', Denied: 'rk', Rejected: 'rk', Ready: 'wn', Accepted: '', Submitted: 'mu', 'ERA received': '', 'Self-pay': 'mu', Void: 'mu' }[c.status] ?? 'mu'}">${esc(c.status)}</span>`;
function claimTable(L, showPt = true) {
  const r = R(); if (!L.length) return '<div class="empty">No claims.</div>';
  return `<div class="scroll"><table class="stack"><thead><tr><th>DOS</th>${showPt ? '<th>Patient / payer</th>' : '<th>Payer</th>'}<th>CPT</th><th>ICD-10</th><th class="n">Charge</th><th class="n">Paid</th><th class="n">Patient</th><th>Status</th><th></th></tr></thead><tbody>${L.map((c) => `<tr><td>${fmtD(c.dos)}<div class="note-s">${esc((c.provName || '').split(',')[0])}</div></td>
  ${showPt ? `<td><button class="lnk" data-a="openPt" data-id="${c.pid}" data-tab="bill">${esc(c.patient)}</button><div class="note-s">${esc(c.payer)}</div></td>` : `<td>${esc(c.payer)}</td>`}<td>${c.cpt.map((x) => x + (c.mod && x !== '90785' ? '-' + c.mod : '')).join(', ')}<div class="note-s">POS ${esc(c.pos)}</div></td><td>${c.dx.join(', ')}</td><td class="n">${money(c.charge)}</td><td class="n">${c.paid != null ? money(c.paid) : '—'}</td><td class="n">${c.pt != null ? money(c.pt) : '—'}</td>
  <td>${cTag(c)}${c.ack?.status === 'Rejected' ? `<div class="note-s" style="color:var(--rk)">277CA ${esc(c.ack.code)}: ${esc(c.ack.text)}</div>` : ''}${c.denial ? `<div class="note-s" style="color:var(--rk)">${esc(c.denial)}</div>` : ''}${c.stedi?.simulated ? '<div class="note-s">simulated</div>' : ''}</td>
  <td class="n">${r.billAct ? `${c.status === 'Ready' ? `<button class="btn s p" data-a="clmSubmit" data-id="${c.id}">Submit</button> ` : ''}${['Rejected', 'Denied'].includes(c.status) ? `<button class="btn s p" data-a="clmResub" data-id="${c.id}" data-pid="${c.pid}">Fix &amp; resubmit</button> ` : ''}${['Submitted', 'Accepted', 'ERA received', 'Paid', 'Denied', 'Rejected'].includes(c.status) ? `<button class="btn s" data-a="clmStatus" data-id="${c.id}">Status</button> ` : ''}${['Ready', 'Rejected', 'Denied'].includes(c.status) ? `<button class="btn s r" data-a="clmVoid" data-id="${c.id}">Void</button> ` : ''}` : ''}${c.eraId ? `<button class="btn s" data-a="eraView" data-id="${c.eraId}">ERA</button> ` : ''}<button class="btn s" data-a="clmJson" data-id="${c.id}">837P</button></td></tr>`).join('')}</tbody></table></div>`;
}
function tBill(p) {
  const C = S.chart, dosOf = (c) => C.notes.find((n) => n.id === c.noteId)?.date || String(c.createdAt).slice(0, 10);
  const L = C.claims.map((c) => ({ ...c, dos: dosOf(c), patient: pname(p), provName: uname(C.notes.find((n) => n.id === c.noteId)?.prov) }));
  return `<div class="grid g2"><div class="card"><div class="row" style="margin-bottom:8px"><h2>Eligibility</h2><span class="sp"></span>${p.payer !== 'Self-pay' ? `<button class="btn s p" data-a="eligCheck" data-pid="${p.id}">Verify eligibility</button>` : ''}</div><p class="sub" style="margin-top:0">${esc(p.payer)} · Member ${esc(p.member || '—')}</p>${p.payer === 'Self-pay' ? '<p class="sub">Self-pay patient.</p>' : eligSummaryH(p.elig)}</div>
  <div class="card"><div class="row" style="margin-bottom:8px"><h2>Patient balance</h2><span class="sp"></span>${R().billAct ? `<button class="btn s p" data-a="payRec" data-pid="${p.id}" data-bal="${p.bal}">Record payment</button>` : ''}<button class="btn s" data-a="ledger" data-pid="${p.id}">Ledger</button></div><p style="font:700 28px 'Inter Tight',sans-serif;margin:0">${money(p.bal || 0)}</p></div></div>
  <div class="card" style="margin-top:14px"><h2>Claims</h2>${claimTable(L, false)}</div>`;
}

/* ---------- Note editor ---------- */
const othH = (k, d) => `<input type="text" class="oth" data-f="${k}_o" value="${esc(d[k + '_o'] || '')}" placeholder="Type your own — none of the options apply" aria-label="Other, describe">`;
const detH = (k, d) => `<input type="text" data-f="${k}_d" value="${esc(d[k + '_d'] || '')}" placeholder="Details: amount, frequency, last use" aria-label="Additional details">`;
function fieldH(f, d, n) {
  const req = f.req ? ' req' : '';
  if (f.t === 'mse') return `<div class="row" style="margin-bottom:12px"><button class="btn s" data-a="mseWnl">Set all within normal limits</button><span class="note-s">then tap anything abnormal</span></div>${MSE.map(([k, l, o, m]) => (m ? '' : `<div class="fld"><div class="lab ${['mse_app', 'mse_mood', 'mse_orient'].includes(k) ? 'req' : ''}">${l}</div>${chipsH(k, OT(o), d[k], 'radio', `data-f="${k}"`)}${othH(k, d)}</div>`)).join('')}
  <div class="fld"><div class="lab">Thought content</div>${chipsH('mse_cont', OT(MSE[7][2]), d.mse_cont, 'checkbox', 'data-f="mse_cont" data-m="1"')}${othH('mse_cont', d)}</div><label class="fl"><span>Mood in patient’s words</span><input type="text" data-f="mse_quote" value="${esc(d.mse_quote || '')}"></label>`;
  if (f.t === 'risk') return `<div class="fld"><div class="lab req">Suicidal ideation</div>${chipsH('risk_si', SI, d.risk_si, 'radio', 'data-f="risk_si"')}</div><div class="fld"><div class="lab req">Homicidal ideation</div>${chipsH('risk_hi', HI, d.risk_hi, 'radio', 'data-f="risk_hi"')}</div>
  <div class="fld"><div class="lab">Risk factors</div>${chipsH('risk_f', OT(RF), d.risk_f, 'checkbox', 'data-f="risk_f" data-m="1"')}${othH('risk_f', d)}</div><div class="fld"><div class="lab">Protective factors</div>${chipsH('risk_p', OT(PF), d.risk_p, 'checkbox', 'data-f="risk_p" data-m="1"')}${othH('risk_p', d)}</div>
  <div class="fld"><div class="lab req">Overall risk level</div>${chipsH('risk_level', ['Low', 'Moderate', 'High'], d.risk_level, 'radio', 'data-f="risk_level"')}</div>
  <div class="chips"><label class="chip"><input type="checkbox" data-f="risk_sp" ${d.risk_sp ? 'checked' : ''}><span>Safety plan reviewed / updated</span></label><label class="chip"><input type="checkbox" data-f="risk_988" ${d.risk_988 ? 'checked' : ''}><span>988 &amp; crisis resources provided</span></label><button class="btn s" data-a="assess" data-t="CSSRS" data-pid="${n.pid}">Run C-SSRS screen</button></div>`;
  if (f.t === 'dx') { const codes = [...new Set([...S.chart.dx.map((x) => x.code), ...(d.dx || [])])]; return `<div class="fld"><div class="lab req">${esc(f.l)} — tap to include on this claim</div><div class="chips">${codes.map((c) => `<label class="chip"><input type="checkbox" data-f="dx" data-m="1" value="${esc(c)}" ${(d.dx || []).includes(c) ? 'checked' : ''}><span>${esc(c)} ${esc(dxName(c))}</span></label>`).join('')}</div></div><select data-a2="dxNote" style="max-width:520px">${opt(DX.filter((x) => !codes.includes(x[0])).map((x) => [x[0], x[0] + ' — ' + x[1]]), '', 'Add another diagnosis…')}</select>`; }
  if (f.t === 'medrev') { const ms = S.chart.meds; return `${ms.length ? `<div class="fgrid">${ms.map((m) => `<div class="fl fld"><span>${esc(m.name)} ${esc(m.strength)} <span class="note-s">${esc(m.directions)}</span></span><select data-f="mr_${m.id}" aria-label="${esc(m.name)} decision">${opt(['Continue', 'Increase dose', 'Decrease dose', 'Discontinue', 'Hold', 'Refill sent', 'Other'], d['mr_' + m.id], 'Decision…')}</select>${othH('mr_' + m.id, d)}</div>`).join('')}</div>` : '<div class="empty">No active medications.</div>'}
  <div class="row" style="margin:10px 0">${R().rx ? '<button class="btn s p" data-a="tabMeds">Prescribe / change medication</button>' : ''}${interactions(ms.map((m) => m.name)).map((w) => `<span class="tag wn">${esc(w)}</span>`).join('')}</div>${pmpRequired(ms) ? '<div class="banner wn">Opioid or benzodiazepine on the med list — Texas law requires a PMP (AwareRx) check before prescribing.</div>' : ''}`; }
  if (f.t === 'seg') return `<div class="fld"><div class="lab${req}">${esc(f.l)}</div>${chipsH(f.k, ['mode', 'mdm', 'ptype', 'evalcpt', 'stype'].includes(f.k) ? f.o : OT(f.o), d[f.k], 'radio', `data-f="${f.k}"`)}${othH(f.k, d)}${f.det ? `<div style="margin-top:8px">${detH(f.k, d)}</div>` : ''}${f.help ? `<div class="note-s" style="margin-top:6px">${esc(f.help)}</div>` : ''}</div>`;
  if (f.t === 'multi') return `<div class="fld"><div class="lab${req}">${esc(f.l)}</div>${chipsH(f.k, f.o.includes('Other') ? f.o : OT(f.o), d[f.k], 'checkbox', `data-f="${f.k}" data-m="1"`)}${othH(f.k, d)}</div>`;
  if (f.t === 'chk') return `<div class="fld chips"><label class="chip"><input type="checkbox" data-f="${f.k}" ${d[f.k] ? 'checked' : ''}><span>${esc(f.l)}</span></label></div>`;
  if (f.t === 'sel' && f.det) return `<div class="fld"><div class="lab">${esc(f.l)}</div><div class="subrow"><div class="fl"><select data-f="${f.k}" aria-label="${esc(f.l)}">${opt(OT(f.o), d[f.k], 'Select…')}</select>${othH(f.k, d)}</div>${detH(f.k, d)}</div></div>`;
  if (f.t === 'sel') return `<div class="fl fld"><span class="${req.trim()}">${esc(f.l)}</span><select data-f="${f.k}" aria-label="${esc(f.l)}">${opt(OT(f.o), d[f.k], 'Select…')}</select>${othH(f.k, d)}</div>`;
  if (f.t === 'area') return f.x === 'private' ? (n.prov === R().uid ? `<div class="priv"><div class="lab" style="font-size:13px;margin-bottom:6px">${esc(f.l)}</div><textarea data-f="psynote">${esc(S.psyText ?? '')}</textarea></div>` : '<div class="priv note-s">Psychotherapy notes are visible only to the authoring clinician.</div>') : `<label class="fl fld"><span class="${req.trim()}">${esc(f.l)}</span><textarea data-f="${f.k}">${esc(d[f.k] || '')}</textarea></label>`;
  const ty = f.t === 'num' ? 'number' : f.t === 'time' ? 'time' : 'text';
  return `<label class="fl fld"><span class="${req.trim()}">${esc(f.l)}</span><input type="${ty}" data-f="${f.k}" value="${esc(d[f.k] || '')}" ${f.ph ? `placeholder="${esc(f.ph)}"` : ''} ${ty === 'number' ? 'inputmode="numeric" min="0"' : ''}></label>`;
}
function vNote() {
  const n = S.note; if (!n) return vChart();
  const p = P(), T = TPL[n.type], r = R();
  if (n.status === 'signed') return noteView(n);
  if (!r.clin) return restricted('Clinical documentation');
  if (n.prov !== r.uid) return `<div class="top"><div><button class="lnk" data-a="openPt" data-id="${p.id}">‹ ${esc(pname(p))}</button><h1 style="margin-top:6px">${T.name}</h1><div class="sub">Draft by ${esc(uname(n.prov))} · ${fmtD(n.date)}</div></div></div><div class="card empty">Only the author can edit or sign this draft.</div>`;
  if (S.psyNoteId !== n.id) { S.psyNoteId = n.id; S.psyText = n.psy?.mine ? n.psy.text : ''; }
  return `<div class="top"><div><button class="lnk" data-a="openPt" data-id="${p.id}">‹ ${esc(pname(p))}</button><h1 style="margin-top:6px">${T.name}</h1><div class="sub">${fmtD(n.date)} · ${esc(uname(n.prov))} · ${riskTag(p.risk)} ${allergyTag(p)} <span class="saving" id="saving">${S.saveState || ''}</span></div></div>
  <div class="row"><button class="btn r" data-a="delNote">Delete draft</button><button class="btn" data-a="saveNote">Save draft</button></div></div>
  <div class="editor"><div>${sessionCard(n, p)}${T.secs.map((s) => { const inner = ['Session', 'Visit', 'Vitals'].includes(s.t) ? `<div class="fgrid" style="grid-template-columns:repeat(auto-fill,minmax(min(100%,240px),1fr))">${s.f.filter((f) => ['time', 'num', 'text', 'sel'].includes(f.t)).map((f) => fieldH(f, n.data, n)).join('')}</div>${s.f.filter((f) => !['time', 'num', 'text', 'sel'].includes(f.t)).map((f) => fieldH(f, n.data, n)).join('')}` : s.f.map((f) => fieldH(f, n.data, n)).join(''); return `<section class="card sec"><h2>${esc(s.t)}</h2>${inner}</section>`; }).join('')}</div>
  <aside class="pv"><div class="card" id="pv"></div></aside></div>`;
}
function updPreview() {
  const n = S.note, el = $('#pv'); if (!n || !el || n.status !== 'draft') return;
  const d = n.data, p = P(), I = noteIssues(n, { patient: p, meds: S.chart.meds }), c = cptFor(n), pm = POS[d.mode] || ['—', ''];
  const ban = [];
  if (elevated(d)) ban.push('<div class="banner">Elevated risk documented. Complete a C-SSRS screen and safety plan, and consider a higher level of care.</div>');
  if (d.risk_level === 'High') ban.push('<div class="banner">High risk — document disposition and notify the care team.</div>');
  if (d.firearm === 'Yes — unsecured') ban.push('<div class="banner wn">Unsecured firearm access — provide lethal means counseling.</div>');
  if (n.type === 'MED' && (d.adher === 'Stopped on own' || d.adher === 'Frequently missing')) ban.push('<div class="banner wn">Adherence concern — consider barriers, cost, side effects.</div>');
  el.innerHTML = `${ban.join('')}<h2>Billing preview</h2><div class="row" style="margin:8px 0 4px">${c.length ? c.map((x) => `<span class="tag">${x}${pm[1] && x !== '90785' ? '-' + pm[1] : ''}</span>`).join('') : '<span class="tag mu">No billable code yet</span>'}<span class="tag mu">POS ${pm[0]}</span></div>
  <div class="note-s" style="margin-bottom:6px">${(d.dx || []).join(', ') || 'No diagnosis selected'} · charge ${money(c.reduce((x, k) => x + (FEES[k] || 0), 0))}${(n.type === 'THER' || n.type === 'CRISIS') && mins(d.start, d.end) > 0 ? ` · ${mins(d.start, d.end)} min` : ''}</div>
  <h2 style="margin-top:14px">${I.length ? `Required to sign (${I.length})` : 'Ready to sign'}</h2>${I.length ? `<ul class="chk">${I.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : '<p class="banner ok" style="margin-top:8px">All required elements are documented.</p>'}
  <button class="btn p" style="width:100%" data-a="sign" ${I.length ? 'disabled' : ''}>Sign and lock note</button>
  <h2 style="margin:16px 0 8px">Note preview</h2><pre class="narr" id="narrTxt">${esc(noteText(n, { patient: p, meds: S.chart.meds, provName: uname(n.prov) }))}</pre><button class="btn s" data-a="copyNarr" style="margin-top:8px">Copy note text</button>`;
}
function noteView(n) {
  const p = P(), r = R(), cl = S.chart.claims.find((c) => c.noteId === n.id);
  return `<div class="top"><div><button class="lnk" data-a="openPt" data-id="${p.id}">‹ ${esc(pname(p))}</button><h1 style="margin-top:6px">${TPL[n.type].name}</h1><div class="sub">Signed by ${esc(uname(n.signedBy))} · ${fmtTS(n.signedAt)} · locked · sha256 ${esc((n.sha256 || '').slice(0, 12))}</div></div><div class="row">${r.clin ? '<button class="btn" data-a="addend">Add addendum</button>' : ''}<button class="btn" data-a="copyNarr">Copy note text</button></div></div>
  <div class="editor"><div class="card">${n.text ? `<pre class="narr" id="narrTxt" style="max-height:none">${esc(n.text)}</pre>` : '<p class="sub">Clinical content is not shown for your role.</p>'}${(n.addenda || []).map((a) => `<div class="banner in" style="margin-top:10px;display:block"><b>Addendum · ${esc(a.by)} · ${fmtTS(a.at)}</b><br>${esc(a.text)}</div>`).join('')}
  ${n.psy ? (n.psy.mine ? `<div class="priv" style="margin-top:12px"><b>Psychotherapy notes (private)</b><p style="white-space:pre-wrap">${esc(n.psy.text || '—')}</p></div>` : n.psy.exists ? '<div class="priv note-s" style="margin-top:12px">Psychotherapy notes on file — visible only to the author.</div>' : '') : ''}</div>
  <aside class="card"><h2>Claim</h2>${cl ? `<div class="row" style="margin:8px 0">${cl.cpt.map((c) => `<span class="tag">${c}${cl.mod && c !== '90785' ? '-' + cl.mod : ''}</span>`).join('')}<span class="tag mu">POS ${esc(cl.pos)}</span></div><p class="sub">${cl.dx.join(', ')} · ${money(cl.charge)} · ${esc(cl.payer)}</p>${cTag(cl)}${cl.denial ? `<p class="banner" style="margin-top:8px">${esc(cl.denial)}</p>` : ''}` : `<p class="sub">${n.cpt?.length ? n.cpt.join(', ') : 'No billable service.'}</p>`}</aside></div>`;
}
function sessionCard(n, p) {
  const d = n.data, tele = (d.mode || '').startsWith('Telehealth'), room = me().roomUrl;
  const teleH = tele ? `<h3 style="margin-bottom:8px">Telehealth visit</h3><div class="video"><div class="row"><b>${esc(d.mode.replace('Telehealth — ', ''))} visit with ${esc(pname(p))}</b><span class="sp"></span>${room ? `<a class="btn s p" href="${esc(room)}" target="_blank" rel="noopener">Open video room</a>` : '<span class="note-s" style="color:#cfe6ea">Add your video room link under Account</span>'}</div><span class="note-s" style="color:#cfe6ea">Video runs in your HIPAA video service; documentation stays here.</span></div>
  <div class="fgrid" style="margin-top:12px"><label class="fl"><span class="req">Patient location right now (address)</span><input type="text" data-f="tele_loc" data-addr-single autocomplete="off" value="${esc(d.tele_loc || '')}" placeholder="Needed to send help in an emergency"></label></div>
  <div class="chips" style="margin:10px 0 4px">${p.consents.tele ? '<span class="tag ok">Telehealth consent on file</span>' : `<label class="chip"><input type="checkbox" data-f="tele_vc" ${d.tele_vc ? 'checked' : ''}><span>Verbal telehealth consent obtained today</span></label>`}<label class="chip"><input type="checkbox" data-f="tele_ec" ${d.tele_ec ? 'checked' : ''}><span>Emergency contact confirmed</span></label><label class="chip"><input type="checkbox" data-f="tele_priv" ${d.tele_priv ? 'checked' : ''}><span>Patient in a private setting</span></label></div>` : '';
  const timer = n.type === 'THER' || n.type === 'CRISIS' ? `<div class="row" style="margin-top:10px"><button class="btn s" data-a="sesStart">${d.start ? 'Restart timer' : 'Start session timer'}</button><button class="btn s" data-a="sesEnd" ${d.start ? '' : 'disabled'}>End session</button><span class="note-s">${d.start ? `Started ${fmtT(d.start)}${d.end ? ` · ended ${fmtT(d.end)} (${mins(d.start, d.end)} min)` : ''}` : 'Sets start and end times for time-based billing codes'}</span></div>` : '';
  const aiOn = S.me.ai.on && S.me.ai.provider !== 'off';
  const ai = aiOn ? `<h3 style="margin:${tele || timer ? '16px' : '0'} 0 8px">AI scribe</h3>
  <div class="chips"><label class="chip"><input type="checkbox" data-f="ai_consent" ${d.ai_consent ? 'checked' : ''}><span>Patient agreed to AI-assisted note taking for this session</span></label></div>
  ${d.ai_consent ? `<div class="row" style="margin:10px 0">${S.me.ai.speech ? `${SCRIBE.on ? '<button class="btn r" data-a="scribeStop">Stop listening</button>' : `<button class="btn p" data-a="scribeStart" data-v="mic">Start listening</button>${canShareTab() && tele ? '<button class="btn" data-a="scribeStart" data-v="call" title="Transcribe both sides of a telehealth call: pick the Doxy.me tab and keep Share tab audio on">Include the video call</button>' : ''}`}<span>${SCRIBE.on ? `<span class="rec">${SCRIBE.call ? 'Listening to you and the video call' : 'Listening'}</span>` : '<span class="note-s">Not listening</span>'}</span><span class="sp"></span>${SCRIBE.on && SCRIBE.call ? '<span class="note-s">Speakers are labeled automatically. Use headphones so your microphone doesn’t pick up the patient twice.</span>' : `<span class="note-s">Speaking now:</span>${chipsH('spk', ['Clinician', 'Patient'], SCRIBE.spk, 'radio', 'data-spk="1"')}`}` : '<span class="note-s">Live transcription is not configured on this server. Paste or type the transcript below.</span>'}</div>
  <div id="txlive" class="live"></div><label class="fl"><span>Session transcript (editable — paste one here if recorded elsewhere)</span><textarea id="tx" class="txbox" data-f="transcript" placeholder="Transcript appears here as you talk…">${esc(d.transcript || '')}</textarea></label>
  <div class="row" style="margin-top:10px"><button class="btn p" data-a="scribeGen" ${S.aiBusy ? 'disabled' : ''}>${S.aiBusy ? 'Drafting…' : 'Draft note from transcript'}</button><button class="btn s" data-a="txClear">Clear transcript</button><span class="note-s">${S.me.ai.keep ? 'Transcript is kept with the signed note.' : 'Transcript is deleted when the note is signed.'}${S.me.ai.provider === 'simulate' ? ' · Simulated AI (staging): keyword matching only.' : ''}</span></div>
  <div id="aiout">${d.aiUsed ? `<div class="banner wn" style="margin-top:12px;display:block"><b>AI draft applied to ${(d.aiFilled || []).length} fields.</b> Review every section, correct anything wrong, then confirm below.${d.aiRisk ? `<br><b>Risk statements heard (not filled in):</b> ${esc(d.aiRisk)}` : ''}${(d.aiDx || []).length ? `<br><b>Diagnosis ideas (not applied):</b> ${d.aiDx.map((x) => esc(x + ' ' + dxName(x))).join('; ')}` : ''}</div><div class="chips"><label class="chip"><input type="checkbox" data-f="aiReviewed" ${d.aiReviewed ? 'checked' : ''}><span>I reviewed and edited the AI-drafted content</span></label></div>` : ''}</div>` : ''}` : '';
  if (!tele && !aiOn && !timer) return '';
  return `<section class="card sec scribe">${teleH}${timer}${ai}</section>`;
}

/* note saving: debounced autosave, one request at a time */
let saveT = null, saving = null, pending = false, psyDirty = false;
const setSaving = (t) => { S.saveState = t; const el = $('#saving'); if (el) el.textContent = t; };
function queueSave() { pending = true; setSaving('Unsaved changes'); clearTimeout(saveT); saveT = setTimeout(() => saveNote().catch(fail), 1200); }
async function saveNote() {
  clearTimeout(saveT);
  if (saving) { await saving; if (!pending) return; }
  const n = S.note; if (!n || n.status !== 'draft' || !pending) return;
  pending = false; setSaving('Saving…');
  const body = { version: n.version, data: n.data }; if (psyDirty && n.type === 'THER') { body.psynote = S.psyText ?? ''; }
  saving = api('PUT', `/api/notes/${n.id}`, body).then((r) => { if (S.note?.id === r.id) { S.note.version = r.version; if (body.psynote !== undefined) psyDirty = false; } setSaving('Saved'); }).catch((e) => { pending = true; setSaving('Not saved'); throw e; }).finally(() => { saving = null; });
  await saving;
  if (pending) return saveNote();
}

/* ---------- AI scribe: live transcription via Azure AI Speech (optional) ---------- */
// Microphone only: the clinician marks who is speaking. "Include the video call": the browser shares the
// telehealth tab's audio (Chrome / Edge on a computer), so the patient's side is transcribed straight from
// the call and each side is labeled automatically. Nothing is recorded; audio streams to Azure Speech.
const SCRIBE = { on: false, spk: 'Patient', recs: [], call: false, stream: null };
const canShareTab = () => !!navigator.mediaDevices?.getDisplayMedia && !/iPhone|iPad|Android/i.test(navigator.userAgent);
async function scribeStart(el) {
  const n = S.note; if (!n) return;
  const call = el?.dataset?.v === 'call';
  let stream = null;
  if (call) {
    if (!canShareTab()) { toast('Capturing the video call works in Chrome or Edge on a computer'); return; }
    // ask first, while the click still counts as the user's action
    try { stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }, preferCurrentTab: false, selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude', systemAudio: 'exclude' }); }
    catch { toast('Sharing was cancelled'); return; }
    if (!stream.getAudioTracks().length) { stream.getTracks().forEach((t) => t.stop()); modal('No call audio was shared', '<p>Select <b>Include the video call</b> again, choose the <b>Chrome tab</b> with the Doxy.me call (not a window or the whole screen), and keep <b>Share tab audio</b> turned on.</p>', '<button class="btn p" data-a="close">OK</button>'); return; }
  }
  try {
    if (!window.SpeechSDK) { await new Promise((res, rej) => { const sc = document.createElement('script'); sc.src = '/vendor/speech-sdk.js'; sc.onload = res; sc.onerror = () => rej(new Error('The speech library could not be loaded.')); document.head.append(sc); }); }
    const t = await api('POST', '/api/scribe/token');
    const SDK = window.SpeechSDK;
    const make = (audio, label) => {
      const cfgS = SDK.SpeechConfig.fromAuthorizationToken(t.token, t.region); cfgS.speechRecognitionLanguage = 'en-US';
      const rec = new SDK.SpeechRecognizer(cfgS, audio), who = () => label || SCRIBE.spk;
      rec.recognizing = (_s, e) => { const el2 = $('#txlive'); if (el2) el2.textContent = `${who()}: ${e.result.text}`; };
      rec.recognized = (_s, e) => { if (e.result.reason !== SDK.ResultReason.RecognizedSpeech || !e.result.text.trim() || S.note?.id !== n.id) return; n.data.transcript = (n.data.transcript || '') + `[${fmtT(nowTime())}] ${who()}: ${e.result.text.trim()}\n`; const tx = $('#tx'); if (tx) { tx.value = n.data.transcript; tx.scrollTop = tx.scrollHeight; } const el2 = $('#txlive'); if (el2) el2.textContent = ''; queueSave(); };
      rec.canceled = () => { if (SCRIBE.on) { scribeStop(); toast('Listening stopped'); } };
      return rec;
    };
    const recs = [make(SDK.AudioConfig.fromDefaultMicrophoneInput(), call ? 'Clinician' : null)];
    if (call) recs.push(make(SDK.AudioConfig.fromStreamInput(new MediaStream(stream.getAudioTracks())), 'Patient'));
    await Promise.all(recs.map((rec) => new Promise((res, rej) => rec.startContinuousRecognitionAsync(res, rej))));
    SCRIBE.renew = setInterval(async () => { try { const x = await api('POST', '/api/scribe/token'); recs.forEach((rec) => { rec.authorizationToken = x.token; }); } catch { /* retried next time */ } }, 8 * 60_000);
    if (stream) stream.getAudioTracks()[0].addEventListener('ended', () => { if (SCRIBE.on) { scribeStop(); toast('Call audio sharing stopped'); } });
    Object.assign(SCRIBE, { recs, on: true, call, stream }); render();
  } catch (e) { stream?.getTracks().forEach((tr) => tr.stop()); throw e; }
}
async function scribeStop() {
  const { recs, stream } = SCRIBE; clearInterval(SCRIBE.renew);
  Object.assign(SCRIBE, { on: false, recs: [], call: false, stream: null });
  await Promise.all(recs.map((r) => new Promise((res) => r.stopContinuousRecognitionAsync(res, res))));
  stream?.getTracks().forEach((t) => t.stop()); render();
}

/* ---------- Inbox ---------- */
function vInbox() {
  const r = R(), L = S.tasks || [];
  return `<div class="top"><div><h1>Inbox</h1><div class="sub">Safety follow-ups, refills, results, portal messages, bookings, insurance changes and claim problems</div></div><label class="chip"><input type="checkbox" id="showDone" ${S.showDone ? 'checked' : ''}><span>Show completed</span></label></div>
  <div class="card"><div class="row" style="margin-bottom:10px"><span class="sp"></span><button class="btn s" data-a="taskNew">New task</button></div><table class="stack"><thead><tr><th>Type</th><th>Patient</th><th>Detail</th><th></th></tr></thead><tbody>${L.map((t) => `<tr><td><span class="tag ${t.type.includes('risk') ? 'rk' : ['Refill request', 'Claim rejected', 'Claim denied'].includes(t.type) ? 'wn' : ''}">${esc(t.type)}</span><div class="note-s">${fmtTS(t.at)}</div></td><td>${t.pid ? `<button class="lnk" data-a="openPt" data-id="${t.pid}">${esc(t.patient)}</button>` : esc(t.patient || 'New patient')}</td><td>${esc(t.text)}${t.done ? `<div class="note-s">Done by ${esc(t.doneBy || '')} · ${fmtTS(t.doneAt)}</div>` : ''}</td>
  <td class="n">${t.done ? `<button class="btn s" data-a="taskDone" data-id="${t.id}" data-v="0">Reopen</button>` : `${t.type === 'Portal message' && r.sched ? `<button class="btn s p" data-a="replyMsg" data-pid="${t.pid}" data-task="${t.id}">Reply</button> ` : ''}${t.type === 'New patient request' && r.sched ? `<button class="btn s p" data-a="npCreate" data-task="${t.id}">Create patient</button> ` : ''}${t.type === 'Refill request' && r.rx ? `<button class="btn s p" data-a="openPt" data-id="${t.pid}" data-tab="meds">Review refill</button> ` : ''}${['Claim rejected', 'Claim denied'].includes(t.type) && r.bill ? '<button class="btn s p" data-a="go" data-v="billing">Open billing</button> ' : ''}${['Online booking request'].includes(t.type) && r.sched ? '<button class="btn s p" data-a="go" data-v="schedule">Open schedule</button> ' : ''}${t.type === 'Provider signature needed' && r.clin ? `<button class="btn s p" data-a="openPt" data-id="${t.pid}" data-tab="docs">Sign</button> ` : ''}<button class="btn s" data-a="taskDone" data-id="${t.id}">Mark done</button>`}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">Inbox is clear.</td></tr>'}</tbody></table></div>`;
}

/* ---------- Billing ---------- */
function vBilling() {
  const r = R(); if (!r.bill) return restricted('Billing');
  const sum = S.bsum || { byStatus: [] }, by = (s) => sum.byStatus.find((x) => x.status === s) || { n: 0, amt: 0 }, sim = sum.mode === 'simulate';
  const inProc = ['Submitted', 'Accepted', 'ERA received'].reduce((x, s) => x + by(s).amt, 0), probs = by('Rejected').n + by('Denied').n;
  const tabs = `<div class="chips" style="margin-bottom:12px">${[['claims', 'Claims'], ['eras', 'ERAs / remittance'], ['bal', 'Patient balances']].map(([k, l]) => `<label class="chip"><input type="radio" name="billTab" data-billtab="${k}" ${S.billTab === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>`;
  let body = '';
  if (S.billTab === 'claims') body = `<div class="card"><div class="chips" style="margin-bottom:10px">${['Open', 'All', ...CLAIM_ST].map((s) => `<label class="chip"><input type="radio" name="billF" data-billf="${s}" ${S.billF === s ? 'checked' : ''}><span>${s}</span></label>`).join('')}</div>${claimTable(S.claims || [])}</div>`;
  else if (S.billTab === 'eras') body = `<div class="card">${(S.eras || []).length ? `<table class="stack"><thead><tr><th>Received</th><th>Payer</th><th>Trace #</th><th class="n">Claims</th><th class="n">Paid</th><th>Posted</th><th></th></tr></thead><tbody>${S.eras.map((e) => `<tr><td>${fmtD(e.date)}${e.simulated ? '<div class="note-s">simulated</div>' : ''}</td><td>${esc(e.payer)}</td><td>${esc(e.trace)}</td><td class="n">${e.lines.length}</td><td class="n">${money(e.total)}</td><td>${e.posted ? '<span class="tag ok">Posted</span>' : '<span class="tag wn">Not posted</span>'}</td><td class="n"><button class="btn s" data-a="eraView" data-id="${e.id}">View</button>${e.posted || !r.billAct ? '' : ` <button class="btn s p" data-a="eraPost" data-id="${e.id}">Post</button>`}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No ERAs yet. Submit claims, then check for payer responses.</div>'}</div>`;
  else body = `<div class="card"><table class="stack"><thead><tr><th>Patient</th><th>Payer</th><th class="n">Balance</th><th></th></tr></thead><tbody>${(S.bal || []).map((p) => `<tr><td><button class="lnk" data-a="openPt" data-id="${p.id}" data-tab="bill">${esc(p.name)}</button><div class="note-s">${esc(p.mrn)}</div></td><td>${esc(p.payer)}</td><td class="n">${money(p.bal)}</td><td class="n">${r.billAct ? `<button class="btn s p" data-a="payRec" data-pid="${p.id}" data-bal="${p.bal}">Record payment</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No patient balances.</td></tr>'}</tbody></table></div>`;
  return `<div class="top"><div><h1>Billing</h1><div class="sub">Clearinghouse: Stedi · ${sim ? '<span class="tag wn">Simulated payer responses (staging / training)</span>' : sum.mode === 'test' ? '<span class="tag wn">Stedi test mode</span>' : '<span class="tag ok">Production</span>'}</div></div>${r.billAct ? `<div class="row"><button class="btn" data-a="stediCheck">${sim ? 'Simulate payer responses (835)' : 'Check for payer responses'}</button><button class="btn p" data-a="clmSubmitAll" ${by('Ready').n ? '' : 'disabled'}>Submit ${by('Ready').n} ready claim${by('Ready').n !== 1 ? 's' : ''} to Stedi</button></div>` : ''}</div>
  <div class="stats"><div class="card stat" data-a="billF" data-v="Ready" role="button" tabindex="0"><b>${money(by('Ready').amt)}</b><span>Ready to submit · ${by('Ready').n}</span></div><div class="card stat" data-a="billF" data-v="Accepted" role="button" tabindex="0"><b>${money(inProc)}</b><span>In process</span></div><div class="card stat" data-a="billF" data-v="Paid" role="button" tabindex="0"><b>${by('Paid').n}</b><span>Paid claims</span></div><div class="card stat ${probs ? 'rk' : ''}" data-a="billF" data-v="Rejected" role="button" tabindex="0"><b>${probs}</b><span>Rejected or denied</span></div><div class="card stat" data-a="billTabGo" data-v="bal" role="button" tabindex="0"><b>${money(sum.patientAR)}</b><span>Patient balances</span></div><div class="card stat" data-a="billTabGo" data-v="eras" role="button" tabindex="0"><b>${sum.unpostedEras}</b><span>ERAs not posted</span></div></div>
  ${tabs}${body}<p class="note-s">Production: claims go to Stedi with an idempotency key; Stedi’s webhook delivers 277CA acknowledgments and 835 ERAs to the server, which posts payments automatically when auto-post is on (Admin → Clearinghouse).</p>`;
}

/* ---------- Reports ---------- */
function vReports() {
  const x = S.reports; if (!x) return '<div class="card empty">Loading…</div>';
  const maxV = Math.max(1, ...x.visits.map((v) => v.n)), maxC = Math.max(1, ...x.cpt.map((c) => c.n)), a = x.appts;
  const byProv = {}; x.visits.forEach((v) => { byProv[v.prov] = (byProv[v.prov] || 0) + v.n; });
  const csv = ['Provider,Note type,Signed visits'].concat(x.visits.map((v) => `"${v.prov}",${v.type},${v.n}`)).join('\n');
  return `<div class="top"><div><h1>Reports</h1><div class="sub">${fmtD(x.from)} – ${fmtD(x.to)}</div></div><div class="row"><input type="date" id="repFrom" value="${x.from}" style="width:auto"><input type="date" id="repTo" value="${x.to}" style="width:auto"><button class="btn" data-a="repRun">Run</button></div></div>
  <div class="stats"><div class="card stat"><b>${x.visits.reduce((s, v) => s + v.n, 0)}</b><span>Signed visits</span></div><div class="card stat"><b>${a.total ? Math.round((a.noshow / a.total) * 100) : 0}%</b><span>No-show rate (${a.noshow} of ${a.total})</span></div><div class="card stat"><b>${a.portal}</b><span>Booked online</span></div><div class="card stat"><b>${money(x.money.charges)}</b><span>Charges</span></div><div class="card stat"><b>${money(x.money.paid)}</b><span>Insurance paid</span></div><div class="card stat"><b>${x.phq9.response} / ${x.phq9.patients}</b><span>PHQ-9 response (≥50% drop) · ${x.phq9.remission} remission</span></div></div>
  <div class="grid g2"><div class="card"><div class="row" style="margin-bottom:8px"><h2>Visits by clinician</h2><span class="sp"></span><button class="btn s" data-a="copy" data-v="${esc(csv)}">Copy CSV</button></div>${Object.entries(byProv).map(([pv, n]) => `<div class="barrow" style="grid-template-columns:minmax(0,190px) minmax(0,1fr) 60px"><span>${esc(pv)}</span><div class="barw"><div class="bar" style="width:${(n / maxV) * 100}%"></div></div><span class="n">${n}</span></div>`).join('') || '<div class="empty">No signed visits.</div>'}</div>
  <div class="card"><h2>CPT mix</h2>${x.cpt.map((c) => `<div class="barrow"><span>${esc(c.code)}</span><div class="barw"><div class="bar" style="width:${(c.n / maxC) * 100}%"></div></div><span>${c.n}</span></div>`).join('') || '<div class="empty">No claims.</div>'}</div>
  <div class="card"><h2>Payer mix</h2><table class="stack"><thead><tr><th>Payer</th><th class="n">Claims</th><th class="n">Charges</th><th class="n">Paid</th><th class="n">Denied</th></tr></thead><tbody>${x.payers.map((p) => `<tr><td>${esc(p.payer)}</td><td class="n">${p.n}</td><td class="n">${money(p.charges)}</td><td class="n">${money(p.paid)}</td><td class="n">${p.denied}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No claims.</td></tr>'}</tbody></table></div>
  <div class="card"><h2>Accounts receivable</h2><table><tbody><tr><td>Claims in process</td><td class="n">${money(x.claimsAR.open)}</td></tr><tr><td>Rejected / denied (work these)</td><td class="n">${money(x.claimsAR.problem)}</td></tr><tr><td>Patient responsibility billed (period)</td><td class="n">${money(x.money.pt)}</td></tr></tbody></table></div></div>`;
}

/* ---------- Admin ---------- */
const FEATS = [['Sign-in & access control', 'Unique accounts, scrypt-hashed passwords, required authenticator-app two-step verification or passkeys, lockout, automatic sign-out after inactivity, sessions ended on password or role change'], ['Role-based access', 'Psychiatrist, nurse practitioner, therapist, front desk and billing roles; prescribing limited to MD / DO / PMHNP; administrators manage users'], ['Audit trail', 'Hash-chained, tamper-evident log of sign-ins, chart and note opens, signing, prescriptions, consents, portal activity, settings and claims'], ['Note locking & addenda', 'Signed notes and their SHA-256 hash are locked by database triggers; corrections go in dated addenda'], ['Psychotherapy notes separation', 'Stored apart from the record, author-only, never released with the chart or shown to billing (HIPAA 45 CFR 164.501)'], ['42 CFR Part 2', 'SUD record flag, Part 2 consent tracking, redisclosure banner'], ['Suicide risk workflow', 'Required SI/HI screen, C-SSRS, safety-plan hard stop when SI/HI present, high-risk follow-up tasks, risk flags on schedule'], ['Controlled substances', 'Schedule flags, Texas PMP hard stop for opioids / benzodiazepines, EPCS two-person approval'], ['Measurement-based care', 'PHQ-9, GAD-7, C-SSRS, AUDIT-C, AIMS scored on the server, trends and response/remission'], ['Medication monitoring', 'Lithium, valproate, antipsychotic metabolic, clozapine ANC, stimulant vitals'], ['Treatment plans', 'Measurable goals, objectives, interventions, 90-day review alerts, signatures'], ['Patient portal & online scheduling', 'Invite code + DOB activation, intake forms and questionnaires, self-booking from open slots (instant or staff-confirmed), cancellations, secure messages, insurance card upload'], ['Telehealth', 'Per-visit patient location, consent and emergency-contact checks, clinician video room link, session timer, POS 10 with modifier 95/93'], ['AI scribe', 'Consent each session, live transcription (Azure AI Speech), AI-drafted fields for clinician review; risk and diagnoses never auto-filled; transcript deleted at signing by default'], ['Clearinghouse', 'Stedi eligibility (270/271), 837P claims, 277CA, claim status (276/277), 835 ERA auto-posting'], ['Prescriptions', 'DoseSpot e-prescribing with EPCS; non-controlled prescriptions faxed through Fax.Plus; Schedule III–V printed for an ink signature with every Texas and DEA element (DEA number, patient address and DOB, quantity in words, refills ≤ 5, intended use, e-prescribing exception, PMP check); Schedule II never printed'], ['Telehealth', 'Doxy.me (or Zoom for Healthcare, VSee) room links per clinician, checked against the practice’s vendor; BAA status; patients join from the portal on the day of the visit'], ['E-signature', '22 patient forms e-signed in clinic or in the patient portal (send any form to the portal), prescriber / clinician countersignature, clinician-signed letters and discharge summaries, print or save as PDF; signed records locked by database triggers (Texas UETA)']];
function vAdmin() {
  const r = R(), m = S.me;
  if (!r.admin) return `<div class="top"><div><h1>Admin & compliance</h1><div class="sub">Compliance overview</div></div></div><div class="banner in">User management and settings are available to administrators.</div><div class="card"><h2>Psychiatric requirements covered</h2><table class="stack"><tbody>${FEATS.map(([a, b]) => `<tr><td><b>${a}</b></td><td>${b}</td></tr>`).join('')}</tbody></table></div>`;
  const users = `<div class="card"><div class="row" style="margin-bottom:10px"><h2>Users</h2><span class="sp"></span>${m.authMode === 'local' ? '<button class="btn p" data-a="uNew">Add user</button>' : `<span class="note-s">${m.authMode === 'entra' ? 'Users come from Microsoft Entra ID (app roles Psych.*)' : 'Development sign-in: add users in local sign-in mode'}</span>`}</div>
  <div class="scroll"><table class="stack"><thead><tr><th>Name</th><th>Username</th><th>Role</th><th>Status</th><th>Two-step</th><th>Last sign-in</th><th></th></tr></thead><tbody>${(S.adminUsers || []).map((u) => `<tr><td><b>${esc(u.name)}</b><div class="note-s">${esc(u.cred || '')}${u.npi ? ' · NPI ' + esc(u.npi) : ''}${u.isDemo ? ' · demo account' : ''}</div></td><td>${esc(u.username || '')}</td><td>${tag(ROLE_LABEL[u.role] || u.role)}${u.isAdmin ? ' ' + tag('Admin', 'wn') : ''}</td><td>${!u.active ? tag('Deactivated', 'mu') : u.locked ? tag('Locked', 'rk') : u.mustChange ? tag('Temp password', 'wn') : tag('Active', 'ok')}</td><td>${u.mfa ? tag('Authenticator', 'ok') : tag('Not set up', 'mu')}${u.passkeys ? ' ' + tag(`Passkeys: ${u.passkeys}`) : ''}</td><td>${u.lastLogin ? fmtTS(u.lastLogin) : 'Never'}</td>
  <td class="n"><button class="btn s" data-a="uEdit" data-id="${u.id}">Edit</button> ${m.authMode === 'local' ? `<button class="btn s" data-a="uMenu" data-id="${u.id}">Security…</button>` : ''}</td></tr>`).join('')}</tbody></table></div></div>`;
  const ps = { ...DEFAULT_PORTAL, ...m.portal };
  const portalCard = `<div class="card"><h2>Patient portal & online scheduling</h2><div class="fgrid"><label class="fl"><span>Portal</span><select data-ps="on">${opt([['1', 'On'], ['0', 'Off']], ps.on ? '1' : '0')}</select></label><label class="fl"><span>When a patient books</span><select data-ps="approve">${opt([['0', 'Book instantly'], ['1', 'Request — staff confirm']], ps.approve ? '1' : '0')}</select></label><label class="fl"><span>Booking window</span><select data-ps="window">${opt([[14, '2 weeks'], [21, '3 weeks'], [30, '30 days'], [60, '60 days']], ps.window)}</select></label><label class="fl"><span>Minimum notice</span><select data-ps="minHours">${opt([[2, '2 hours'], [24, '24 hours'], [48, '48 hours']], ps.minHours)}</select></label><label class="fl"><span>Office opens</span><select data-ps="start">${opt(TIMES.filter((t) => t < '12:00').map((t) => [t, fmtT(t)]), ps.start)}</select></label><label class="fl"><span>Office closes</span><select data-ps="end">${opt(TIMES.filter((t) => t >= '12:00').concat(['19:00']).map((t) => [t, fmtT(t)]), ps.end)}</select></label><label class="fl"><span>Lunch starts</span><select data-ps="lunchS">${opt(TIMES.map((t) => [t, fmtT(t)]), ps.lunchS)}</select></label><label class="fl"><span>Lunch ends</span><select data-ps="lunchE">${opt(TIMES.map((t) => [t, fmtT(t)]), ps.lunchE)}</select></label></div>
  <div class="fld" style="margin-top:12px"><div class="lab">Days open for booking</div><div class="chips">${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d, i) => `<label class="chip"><input type="checkbox" data-ps="days" value="${i}" ${ps.days.includes(i) ? 'checked' : ''}><span>${d}</span></label>`).join('')}</div></div>
  <div class="fld"><div class="lab">Visit types patients can book</div><div class="chips">${APPT.filter((a) => a[1] !== 'CRISIS').map((a) => `<label class="chip"><input type="checkbox" data-ps="types" value="${esc(a[0])}" ${ps.types.includes(a[0]) ? 'checked' : ''}><span>${esc(a[0])}</span></label>`).join('')}</div></div><p class="note-s">Open times come from each clinician’s existing appointments. Portal link: <a href="/portal.html" target="_blank" rel="noopener">${esc(location.origin)}/portal.html</a>${m.portalEnabled ? '' : ' · <b>The portal is turned off on this server (PORTAL_ENABLED=false).</b>'}</p></div>`;
  const aiCard = `<div class="card"><h2>AI scribe</h2><div class="fgrid"><label class="fl"><span>AI-assisted note drafting</span><select data-ai="on">${opt([['1', 'Enabled'], ['0', 'Disabled']], m.ai.on ? '1' : '0')}</select></label><label class="fl"><span>Session transcripts</span><select data-ai="keep">${opt([['0', 'Delete when the note is signed'], ['1', 'Keep with the signed note']], m.ai.keep ? '1' : '0')}</select></label></div><p class="note-s">Provider on this server: <b>${esc({ off: 'not configured', simulate: 'simulated (staging)', anthropic: 'Anthropic Claude API' }[m.ai.provider])}</b> · live transcription: <b>${m.ai.speech ? 'Azure AI Speech' : 'not configured'}</b>. The AI drafts; the clinician reviews, edits and signs. Risk and diagnoses are offered as suggestions only. Production use requires a signed BAA with each vendor.</p></div>`;
  const pr = m.practice;
  const practiceCard = `<div class="card"><h2>Practice</h2><div class="fgrid"><label class="fl"><span>Legal name</span><input id="pr_legal" type="text" value="${esc(pr.legal)}"></label><label class="fl"><span>Doing business as</span><input id="pr_dba" type="text" value="${esc(pr.dba)}"></label><label class="fl"><span>Address</span><input id="pr_addr" type="text" value="${esc(pr.addr)}" data-addr-single autocomplete="off"></label><label class="fl"><span>Phone</span><input id="pr_phone" type="text" value="${esc(pr.phone)}"></label><label class="fl"><span>Fax</span><input id="pr_fax" type="text" value="${esc(pr.fax || '')}"></label></div><div class="row" style="margin-top:10px"><button class="btn p" data-a="practiceSave">Save</button></div></div>`;
  const sec = `<div class="card"><h2>Security</h2><table><tbody><tr><td>Sign-in</td><td>${esc({ local: 'Velox accounts (password + authenticator app or passkey)', entra: 'Microsoft Entra ID', dev: 'Development sign-in (never with real data)' }[m.authMode])}</td></tr><tr><td>Automatic sign-out</td><td>${m.idleMinutes} minutes of inactivity</td></tr><tr><td>Account lockout</td><td>5 failed attempts · 15 minutes</td></tr><tr><td>Passwords</td><td>At least 12 characters, common and personal passwords blocked, stored as scrypt hashes</td></tr><tr><td>Version</td><td>${esc(String(m.version).slice(0, 12))} · ${esc(m.env)}</td></tr></tbody></table><p class="note-s">Session policy is set in the server configuration (Key Vault / App Service settings) so it cannot be weakened from the browser.</p></div>`;
  const golive = `<div class="card"><h2>Demo data & go-live</h2>${m.demo.goLive ? `<p class="sub">Demo data was purged for go-live on ${fmtD(String(m.demo.goLive.at).slice(0, 10))} by ${esc(m.demo.goLive.by)}.</p>` : `<p class="sub">${m.demo.demoPatients ? `${m.demo.demoPatients} demo patients are loaded.` : 'No demo data loaded.'} Purging removes every demo patient, note, claim, form and demo user, then locks demo loading for good.</p><div class="row">${!m.demo.demoPatients && !m.demo.realPatients ? '<button class="btn" data-a="demoLoad">Load demo data</button>' : ''}${m.demo.demoPatients ? '<button class="btn r" data-a="demoPurge">Purge demo data for go-live</button>' : ''}</div>`}</div>`;
  return `<div class="top"><div><h1>Admin & compliance</h1><div class="sub">Users, settings, integrations and the audit log</div></div></div>
  <div class="grid">${users}<div class="grid g2">${sec}${golive}</div>${importCard()}<div class="grid g2">${practiceCard}${aiCard}</div>${portalCard}${teleCard()}${stediCard()}${MD().pendingCard()}${MD().settingsCard()}
  <div class="card"><h2>Psychiatric requirements covered</h2><table class="stack"><thead><tr><th>Area</th><th>How it works here</th></tr></thead><tbody>${FEATS.map(([a, b]) => `<tr><td><b>${a}</b></td><td>${b}</td></tr>`).join('')}</tbody></table></div>
  <div class="card"><div class="row" style="margin-bottom:10px"><h2>Audit log</h2><span class="sp"></span><input id="auditQ" type="search" placeholder="Filter by user, action or detail" aria-label="Filter audit log" style="max-width:320px" value="${esc(S.auditQ)}"><button class="btn" data-a="auditVerify">Verify chain</button><button class="btn" data-a="auditCsv">Copy CSV</button></div><div class="scroll"><table class="stack"><thead><tr><th>Time</th><th>User</th><th>Action</th><th>Detail</th><th>Patient</th></tr></thead><tbody id="auditBody">${auditRows()}</tbody></table></div><p class="note-s">Latest 200 matching events. Each entry is chained to the one before it with SHA-256; “Verify chain” recomputes the whole log.</p></div></div>`;
}
const auditRows = () => (S.audit || []).map((a) => `<tr><td style="white-space:nowrap">${fmtTS(a.ts)}</td><td>${esc(a.user_name)}${a.role ? `<div class="note-s">${esc(a.role)}</div>` : ''}</td><td>${esc(a.action)}</td><td>${esc(a.detail)}</td><td>${a.patient_id ? `<button class="lnk" data-a="openPt" data-id="${a.patient_id}">${esc(a.patient)}</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="5" class="empty">No matching events.</td></tr>';
function teleCard() {
  const T = S.teleAdmin; if (!T) return '';
  const t = { ...DEFAULT_TELE, ...T.settings }, doxy = t.vendor === 'doxy';
  return `<div class="card"><h2>Telehealth video</h2><div class="fgrid"><label class="fl"><span>Video service</span><select id="tv_vendor">${opt(TELE_VENDORS, t.vendor)}</select></label>
  <label class="fl"><span>Plan</span><select id="tv_plan">${opt(doxy ? [['free', 'Doxy.me Free (individual BAA)'], ['pro', 'Doxy.me Pro'], ['clinic', 'Doxy.me Clinic (one BAA covers the practice)']] : [['other', 'Healthcare plan with a BAA']], doxy ? t.plan : 'other')}</select></label>
  ${doxy ? `<label class="fl"><span>Clinic subdomain (Clinic plan)</span><input id="tv_sub" type="text" value="${esc(t.subdomain)}" placeholder="veloxpsych → veloxpsych.doxy.me"></label>` : ''}</div>
  <div class="chips" style="margin-top:10px"><label class="chip"><input type="checkbox" id="tv_baa" ${t.baa ? 'checked' : ''}><span>Business associate agreement signed with ${esc(TELE_VENDORS.find(([k]) => k === t.vendor)?.[1] || 'the vendor')}${t.baa && t.baaOn ? ` · confirmed ${fmtD(t.baaOn)} by ${esc(t.baaBy)}` : ''}</span></label>${doxy ? `<label class="chip"><input type="checkbox" id="tv_pass" ${t.passcode ? 'checked' : ''}><span>Room passcodes on (paid plans)</span></label>` : ''}<button class="btn" data-a="teleSave">Save</button></div>
  ${!t.baa ? '<div class="banner wn" style="margin-top:10px">No BAA confirmed: don’t hold telehealth visits with real patients until the business associate agreement is signed.</div>' : ''}
  <table class="stack" style="margin-top:10px"><thead><tr><th>Clinician</th><th>Room link</th><th></th></tr></thead><tbody>${T.rooms.map((u) => `<tr><td>${esc(u.name)}${u.cred ? ', ' + esc(u.cred) : ''}</td><td>${u.room ? `<a href="${esc(u.room)}" target="_blank" rel="noopener">${esc(u.room)}</a>` : '—'}</td><td>${u.problem ? `<span class="tag wn">${esc(u.problem)}</span>` : '<span class="tag ok">Ready</span>'}</td></tr>`).join('')}</tbody></table>
  <p class="note-s">${doxy ? 'Doxy.me set-up: each clinician signs up at doxy.me with their work email, generates the BAA under Settings (or the practice signs one Clinic BAA), picks a room name with letters and numbers only, and pastes the room link under Account → My video room link. Patients join from the portal on the day of the visit; no app or account needed. Never put patient names in a room name. ' : ''}Telehealth claims: POS 10 (patient at home) or 02, modifier 95 for video, 93 for audio-only. <a href="/help.html#telehealth-setup" target="_blank" rel="noopener">Set-up guide</a></p></div>`;
}
function stediCard() {
  const st = S.stediAdmin; if (!st) return '';
  return `<div class="card"><h2>Clearinghouse — Stedi</h2><p class="sub">Mode on this server: <b>${esc({ simulate: 'Simulated payer responses (staging / training)', test: 'Stedi test key', production: 'Production — live payers' }[st.mode])}</b> · API key ${st.keySet ? 'configured' : 'not set'} · webhook secret ${st.webhookSet ? 'configured' : 'not set'}</p>
  <div class="fgrid"><label class="fl"><span>Billing provider (legal name)</span><input type="text" id="st_name" value="${esc(st.name)}"></label><label class="fl"><span>Billing NPI (Type 2)</span><input type="text" inputmode="numeric" maxlength="10" id="st_npi" value="${esc(st.npi)}"></label><label class="fl"><span>Tax ID (EIN)</span><input type="text" id="st_ein" value="${esc(st.ein)}"></label><label class="fl"><span>Taxonomy</span><input type="text" id="st_tax" value="${esc(st.taxonomy)}"></label><label class="fl"><span>Phone (10 digits)</span><input type="text" id="st_phone" value="${esc(st.phone)}"></label><label class="fl"><span>Auto-post ERAs</span><select id="st_auto">${opt([['1', 'Yes'], ['0', 'No — review first']], st.autoPost ? '1' : '0')}</select></label><label class="fl"><span>Street</span><input type="text" id="st_l1" data-addr="st" autocomplete="off" value="${esc(st.addr.line1)}"></label><label class="fl"><span>City</span><input type="text" id="st_city" value="${esc(st.addr.city)}"></label><label class="fl"><span>State</span><input type="text" id="st_state" maxlength="2" value="${esc(st.addr.state)}"></label><label class="fl"><span>ZIP</span><input type="text" id="st_zip" value="${esc(st.addr.zip)}"></label></div>
  ${!st.npi ? '<div class="banner wn" style="margin-top:10px">Enter Velox Psychiatric’s Type 2 billing NPI before submitting claims.</div>' : st.npi === '1999999984' ? '<div class="banner wn" style="margin-top:10px">Billing NPI is Stedi’s documentation example (demo data). Replace it with Velox Psychiatric’s Type 2 NPI before production.</div>' : ''}
  <h3 style="margin:16px 0 8px">Payers</h3><div class="scroll"><table class="stack"><thead><tr><th>Payer</th><th>Stedi payer ID</th><th>Claims enrollment</th><th>ERA (835) enrollment</th></tr></thead><tbody>${st.payerList.map((nm) => { const pi = st.payers[nm] || { id: '', claims: 'Not started', era: 'Not started' }; return `<tr><td>${esc(nm)}</td><td><input type="text" style="max-width:140px" data-stp="${esc(nm)}|id" value="${esc(pi.id)}" placeholder="Look up"></td><td><select data-stp="${esc(nm)}|claims">${opt(ENR, pi.claims)}</select></td><td><select data-stp="${esc(nm)}|era">${opt(ENR, pi.era)}</select></td></tr>`; }).join('')}</tbody></table></div>
  <h3 style="margin:16px 0 8px">Fee schedule</h3><div class="fgrid" style="grid-template-columns:repeat(auto-fill,minmax(110px,1fr))">${st.feeCodes.map((c) => `<label class="fl"><span>${c}</span><input type="number" min="0" step="1" data-fee="${c}" value="${st.fees[c] ?? 0}"></label>`).join('')}</div>
  <div class="row" style="margin-top:12px"><button class="btn p" data-a="stediSave">Save clearinghouse settings</button><span class="note-s">Webhook URL for Stedi: <code>${esc(st.webhookUrl)}</code> (send the shared secret in the <code>X-Velox-Webhook-Secret</code> header).</span></div>
  <p class="note-s">Confirm each payer ID in the <a href="https://www.stedi.com/healthcare/network" target="_blank" rel="noopener">Stedi Payer Network</a>. ERAs always need enrollment with the payer; some payers also require claims enrollment.</p></div>`;
}

/* ---------- modals and actions ---------- */
function ptModal(p0, prefill = {}) {
  const p = p0 || { first: '', last: '', dob: '', sex: 'Unknown', pron: '', phone: '', email: '', addr: '', lang: 'English', payer: '', member: '', allergy: '', prescriber: '', therapist: '', part2: false, ...prefill };
  const edit = !!p0;
  modal(edit ? 'Edit demographics' : 'New patient intake', `<div class="fgrid"><label class="fl"><span class="req">First name</span><input id="f_first" type="text" value="${esc(p.first)}"></label><label class="fl"><span class="req">Last name</span><input id="f_last" type="text" value="${esc(p.last)}"></label><label class="fl"><span class="req">Date of birth</span><input id="f_dob" type="date" value="${esc(p.dob)}"></label>
  <label class="fl"><span>Sex assigned at birth</span><select id="f_sex">${opt(['Female', 'Male', 'Other', 'Unknown'], p.sex)}</select></label><label class="fl"><span>Pronouns</span><select id="f_pron">${opt(['she/her', 'he/him', 'they/them', 'other'], p.pron, '—')}</select></label><label class="fl"><span>Phone</span><input id="f_phone" type="tel" value="${esc(p.phone)}"></label><label class="fl"><span>Email</span><input id="f_email" type="email" value="${esc(p.email)}"></label>
  <label class="fl"><span>Preferred language</span><select id="f_lang">${opt(LANGS, p.lang)}</select></label><label class="fl"><span class="req">Payer</span><select id="f_payer">${opt(PAYERS, p.payer, 'Select…')}</select></label><label class="fl"><span>Member ID</span><input id="f_mem" type="text" value="${esc(p.member)}"></label>
  <label class="fl"><span>Prescriber</span><select id="f_prov">${opt(clinicians(['MD', 'NP']).map((u) => [u.id, uname(u.id)]), p.prescriber, 'None')}</select></label><label class="fl"><span>Therapist</span><select id="f_ther">${opt(clinicians().map((u) => [u.id, uname(u.id)]), p.therapist, 'None')}</select></label>
  ${edit ? `<label class="fl"><span>Status</span><select id="f_status">${opt(['Active', 'Inactive'], p.status)}</select></label>` : `<label class="fl"><span>Allergies (comma separated)</span><input id="f_all" type="text" placeholder="NKA, or e.g. Penicillin - hives"></label>`}</div>
  ${addrFields('fa', partsOf(p))}
  ${edit ? '' : `<label class="fl fld" style="margin-top:12px"><span>Current medications (one per line, optional)</span><textarea id="f_meds" placeholder="Sertraline 50 mg daily"></textarea></label>
  <div class="fld"><div class="lab">Intake screenings to administer next</div><div class="chips">${['PHQ9', 'GAD7', 'CSSRS', 'AUDITC'].map((k) => `<label class="chip"><input type="checkbox" data-scr="${k}" ${R().clin ? 'checked' : ''} ${R().clin ? '' : 'disabled'}><span>${esc(ASSESS[k].name)}</span></label>`).join('')}</div>${R().clin ? '' : '<p class="note-s">A clinician administers screenings.</p>'}</div>`}<div id="perr"></div>`,
  `<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="ptSave" data-dup="0">${edit ? 'Save' : 'Create patient'}</button>`, true);
}
async function savePatient(patch) {
  const p = P();
  const body = { first: p.first, last: p.last, dob: p.dob, sex: p.sex || 'Unknown', pron: p.pron, phone: p.phone, email: p.email, addr: p.addr, addrParts: p.addrParts ?? undefined, lang: p.lang, payer: p.payer, member: p.member, prescriber: p.prescriber || null, therapist: p.therapist || null, part2: p.part2, status: p.status, version: p.version, ...patch };
  S.chart = await api('PUT', `/api/patients/${p.id}`, body);
}
function apptModal(a) {
  const edit = !!a, list = S.list || [];
  modal(edit ? 'Change appointment' : 'New appointment', `<div class="fgrid">${edit ? `<div class="fl"><span>Patient</span><b>${esc(pname(a.patient || P()))}</b></div>` : `<div class="fl"><label class="req" for="ap_p_q">Patient</label>${ptPicker('ap_p', S.view === 'chart' && S.chart?.patient && !list.some((p) => p.id === S.pid) ? [...list, S.chart.patient] : list, S.view === 'chart' ? S.pid : '')}</div>`}<label class="fl"><span>Date</span><input id="ap_d" type="date" value="${edit ? a.date : S.view === 'schedule' ? S.day : today()}"></label><label class="fl"><span>Time</span><select id="ap_t">${opt(TIMES.map((t) => [t, fmtT(t)]), edit ? a.time : '09:00')}</select></label>
  <label class="fl"><span>Visit type</span><select id="ap_ty">${opt(APPT.map((x) => [x[0], `${x[0]} · ${x[2]} min`]), edit ? a.type : 'Medication management')}</select></label><label class="fl"><span>Clinician</span><select id="ap_pv">${opt(clinicians().map((u) => [u.id, uname(u.id)]), edit ? a.prov : S.provFilter || (R().clin ? R().uid : clinicians()[0]?.id))}</select></label><label class="fl"><span>Reason (optional)</span><input id="ap_r" type="text" maxlength="300" value="${esc(edit ? a.reason : '')}"></label></div>
  <div class="fld" style="margin-top:12px"><div class="lab">Mode</div>${chipsH('ap_m', MODES, edit ? a.mode : 'In person', 'radio')}</div><div id="apslots" class="note-s"></div><div id="aperr"></div>`,
  `<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="apSave" data-id="${edit ? a.id : ''}">${edit ? 'Save' : 'Book'}</button>`);
}
const nextAppt = (pid) => (S.chart?.patient?.id === pid ? S.chart.appts : []).filter((a) => a.date >= today() && ['Scheduled', 'Requested', 'Checked in'].includes(a.status)).sort((a, b) => (a.date < b.date ? -1 : 1))[0];
function eligModal(pid, p) {
  const nx = nextAppt(pid);
  modal('Verify eligibility', `<div class="banner in">${esc(pname(p))} · ${esc(p.payer)} · Member ${esc(p.member || 'missing')} · DOB ${fmtD(p.dob)}</div><div class="fgrid"><label class="fl"><span>Date of service</span><input id="el_dos" type="date" value="${nx ? nx.date : today()}"></label></div><div id="el_out" style="margin-top:12px">${p.elig ? eligSummaryH(p.elig) : ''}</div><input type="hidden" id="el_pid" value="${esc(pid)}">`,
  `<button class="btn" data-a="close">Close</button><button class="btn p" data-a="eligRun">Check with payer</button>`);
}
async function packet(pid) {
  if (S.chart?.patient?.id !== pid) { S.pid = pid; S.chart = await api('GET', `/api/patients/${pid}`); }
  S.tab = 'docs'; if (S.view !== 'chart') await go('chart'); else render();
  const p = P(), q = missingForms(p, ctx()).filter((k) => k !== 'medc').map((k) => formByKey(k).id);
  if (R().rx) medsNoConsent(p).forEach(() => q.push('medc'));
  if (!q.length) { toast('All required forms are on file'); return; }
  S.fq = q.slice(1); openForm(q[0]); toast(`Intake packet: ${q.length} form${q.length > 1 ? 's' : ''}`);
}
function openForm(fid) {
  const p = P();
  formOpen(fid, {
    p, x: { meds: S.chart.meds, dx: S.chart.dx.map((d) => d.code) }, staffName: `${me().name}${me().cred ? ', ' + me().cred : ''}`,
    save: (b) => api('POST', `/api/patients/${p.id}/forms`, b),
    onDone: async (f, d, saved) => {
      await refreshChart(p.id); render(); if (f === 'intake' && d.safe === 'Yes') toast('Safety concern on intake — clinician alerted');
      if (saved && formRef(f).cosign && saved.via !== 'paper' && canCosign(formRef(f), R().role)) { setTimeout(() => openCosign(saved), 250); return; }
      nextQueued();
    },
  });
}
function openCosign(r) {
  const p = P();
  cosignOpen(r, p, `${me().name}${me().cred ? ', ' + me().cred : ''}`, async (sig) => { await api('POST', `/api/forms/${r.id}/cosign`, { sig }); await refreshChart(p.id); render(); setTimeout(nextQueued, 250); });
}
function nextQueued() {
  if (S.fq?.length) { const f = S.fq.shift(); setTimeout(() => openForm(f), 250); return; }
  if (S.afterForms?.length) { const [t, ...rest] = S.afterForms; S.afterForms = rest; setTimeout(() => openAssess(t, P()), 250); }
}
function openAssess(type, p) {
  assessOpen(type, p, async (t, answers) => {
    const r = await api('POST', `/api/patients/${p.id}/assessments`, { type: t, answers });
    closeM();
    if (S.note && S.note.status === 'draft' && t === 'CSSRS' && r.lvl >= 2 && !S.note.data.risk_level) { S.note.data.risk_level = r.lvl === 3 ? 'High' : 'Moderate'; queueSave(); }
    if (S.chart?.patient?.id === p.id) await refreshChart(p.id);
    if (['dashboard', 'schedule'].includes(S.view)) await ensure(S.view);
    render();
    if (t === 'PHQ9' && answers[8] > 0) { toast('PHQ-9 item 9 positive — opening C-SSRS'); S.afterForms = (S.afterForms || []).filter((x) => x !== 'CSSRS'); setTimeout(() => openAssess('CSSRS', p), 300); return; }
    toast(`${ASSESS[t].name}: ${r.score} · ${r.band}`); nextQueued();
  });
}
async function patientFor(pid) { if (S.chart?.patient?.id === pid) return S.chart.patient; const c = await api('GET', `/api/patients/${pid}`); return c.patient; }
async function submitClaim(id, acceptWarnings = false) {
  try { return await api('POST', `/api/claims/${id}/submit`, { acceptWarnings }); }
  catch (e) {
    if (e.status === 422 && e.data?.issues) { modal('Fix before submitting', `<div class="banner" style="display:block"><ul style="margin:0;padding-left:18px">${e.data.issues.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div>`, '<button class="btn p" data-a="close">OK</button>'); return null; }
    if (e.status === 409 && e.data?.warnings) { modal('Review before submitting', `<div class="banner wn" style="display:block"><ul style="margin:0;padding-left:18px">${e.data.warnings.map((i) => `<li>${esc(i)}</li>`).join('')}</ul></div><p class="sub">Submit anyway?</p>`, `<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="clmSubmitGo" data-id="${esc(id)}">Submit anyway</button>`); return null; }
    throw e;
  }
}
const reloadBilling = async () => { if (S.view === 'billing') await ensure('billing'); else if (S.view === 'chart') await refreshChart(); render(); };
function uModal(u) {
  const edit = !!u; u = u || { name: '', cred: '', role: 'THER', isAdmin: false, active: true, username: '', npi: '', taxonomy: '', licenseNo: '', roomUrl: '' };
  modal(edit ? 'Edit user' : 'Add user', `<div class="fgrid"><label class="fl"><span class="req">Full name</span><input id="uu_name" type="text" value="${esc(u.name)}"></label><label class="fl"><span>Credentials</span><select id="uu_cred">${opt(CREDS.includes(u.cred) || !u.cred ? CREDS : [...CREDS, u.cred], u.cred, '—')}</select></label>${edit ? '' : '<label class="fl"><span class="req">Username</span><input id="uu_user" type="text" autocapitalize="none" placeholder="first initial + last name"></label>'}
  <label class="fl"><span class="req">Role</span><select id="uu_role">${opt(Object.entries(ROLES), u.role)}</select></label><label class="fl"><span>NPI</span><input id="uu_npi" type="text" inputmode="numeric" maxlength="10" value="${esc(u.npi)}"></label><label class="fl"><span>Taxonomy</span><input id="uu_tax" type="text" maxlength="10" value="${esc(u.taxonomy)}"></label><label class="fl"><span>Texas license number</span><input id="uu_lic" type="text" value="${esc(u.licenseNo)}"></label><label class="fl"><span>Video room link (https)</span><input id="uu_room" type="url" value="${esc(u.roomUrl)}"></label></div>
  <div class="chips" style="margin-top:12px"><label class="chip"><input type="checkbox" id="uu_admin" ${u.isAdmin ? 'checked' : ''}><span>Administrator</span></label>${edit ? `<label class="chip"><input type="checkbox" id="uu_active" ${u.active ? 'checked' : ''}><span>Active</span></label>` : ''}</div>
  <p class="note-s">Psychiatrist / NP: notes, prescribing, billing view. Therapist: therapy notes and private psychotherapy notes, no prescribing. Front desk: scheduling, demographics, consents, portal, payments. Billing: claims and signed notes, never psychotherapy notes. Administrator: users, settings and the audit log.</p><div id="uerr"></div>`,
  `<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="uSave" data-id="${edit ? u.id : ''}">${edit ? 'Save' : 'Create user'}</button>`, true);
}
const showTemp = (t, username) => modal('Temporary password', `<p>Give this to ${esc(username)} in person or by phone. They must change it at first sign-in and then set up their authenticator app.</p><div class="secret">${esc(t)}</div>`, `<button class="btn" data-a="copy" data-v="${esc(t)}">Copy</button><button class="btn p" data-a="close">Done</button>`);
function pkModal(L) {
  modal('Passkeys', `<p class="sub">A passkey lets you finish signing in with Face ID, a fingerprint or your device PIN instead of the 6-digit code. Your authenticator app keeps working as a backup.</p>${L.length ? `<table><thead><tr><th>Name</th><th>Added</th><th>Last used</th><th></th></tr></thead><tbody>${L.map((k) => `<tr><td>${esc(k.name)}</td><td>${fmtTS(k.createdAt)}</td><td>${k.lastUsedAt ? fmtTS(k.lastUsedAt) : '—'}</td><td class="n"><button class="btn s r" data-a="pkDel" data-id="${esc(k.id)}">Remove</button></td></tr>`).join('')}</tbody></table>` : '<p class="empty">No passkeys yet.</p>'}<label class="fl" style="margin-top:12px"><span>Name for a new passkey</span><input id="pk_name" type="text" maxlength="60" placeholder="e.g. Work laptop"></label>`,
  '<button class="btn" data-a="close">Close</button><button class="btn p" data-a="pkAdd">Add a passkey on this device</button>');
}

const A = {
  close: () => { closeM(); S.fq = null; }, go: (el) => go(el.dataset.v), jump: (el) => { const t = document.querySelector(el.dataset.v); if (t) t.scrollIntoView({ behavior: 'smooth' }); },
  openPt: (el) => openPt(el.dataset.id, el.dataset.tab), tab: async (el) => { if (S.view === 'note') { await saveNote(); S.view = 'chart'; } S.tab = el.dataset.v; render(); }, tabMeds: async () => { await saveNote(); S.view = 'chart'; S.tab = 'meds'; render(); },
  newPt: async () => { if (!S.list) S.list = await api('GET', '/api/patients?status=Active'); ptModal(); }, editPt: () => ptModal(P()),
  ptSave: async (el) => {
    const v = (k) => ($('#f_' + k)?.value || '').trim(), edit = S.view === 'chart' && $('#f_status');
    if (!v('first') || !v('last') || !v('dob') || !v('payer')) { showErrors($('#perr'), ['First name, last name, date of birth and payer are required.']); return; }
    const ad = readAddr('fa'), ap = addrProblems(ad, false); if (ap.length) { showErrors($('#perr'), ap, 'Check the address'); return; }
    const b = { first: v('first'), last: v('last'), dob: v('dob'), sex: v('sex') || 'Unknown', pron: v('pron'), phone: v('phone'), email: v('email'), addr: ad ? composeAddr(ad) : '', addrParts: ad, lang: v('lang'), payer: v('payer'), member: v('mem'), prescriber: v('prov') || null, therapist: v('ther') || null };
    if (edit) { await savePatient({ ...b, status: v('status') }); closeM(); render(); toast('Saved'); return; }
    let r;
    try { r = await api('POST', '/api/patients', { ...b, allergy: v('all'), meds: v('meds'), confirmDuplicate: el.dataset.dup === '1' }); }
    catch (e) { if (e.status === 409 && e.data?.duplicate) { showErrors($('#perr'), [e.message + ' Select Create patient again to create a second chart anyway.'], 'Possible duplicate'); el.dataset.dup = '1'; return; } throw e; }
    const scr = $$('[data-scr]').filter((c) => c.checked).map((c) => c.dataset.scr);
    if (S.npTask) { await api('POST', `/api/tasks/${S.npTask}/done`, {}); S.npTask = null; }
    closeM(); toast(`Patient created · MRN ${r.mrn}`); S.afterForms = scr; await openPt(r.id, 'docs');
    if (missingForms(P(), ctx()).length) await packet(r.id); else nextQueued();
  },
  newAppt: async () => { if (!S.list) S.list = await api('GET', '/api/patients?status=Active'); apptModal(); },
  apEdit: async (el) => { const a = (S.sched || S.dash?.appts || []).find((x) => x.id === el.dataset.id) || S.chart?.appts.find((x) => x.id === el.dataset.id); apptModal(a); },
  apSave: async (el) => {
    const id = el.dataset.id, mode = $('input[name=ap_m]:checked')?.value || 'In person';
    const b = { date: $('#ap_d').value || today(), time: $('#ap_t').value, type: $('#ap_ty').value, mode, prov: $('#ap_pv').value, reason: $('#ap_r').value.trim(), force: el.dataset.force === '1' };
    if (!id && !$('#ap_p').value) { showErrors($('#aperr'), ['Choose a patient.']); return; }
    try { if (id) await api('PUT', `/api/appointments/${id}`, b); else await api('POST', '/api/appointments', { ...b, pid: $('#ap_p').value }); }
    catch (e) { if (e.status === 409 && e.data?.conflict) { showErrors($('#aperr'), [e.message], 'Time conflict'); el.dataset.force = '1'; el.textContent = 'Book anyway'; return; } throw e; }
    closeM(); toast(id ? 'Appointment changed' : 'Appointment booked'); if (S.view === 'chart') await refreshChart(); else await ensure(S.view); render();
  },
  apSt: async (el) => {
    await api('POST', `/api/appointments/${el.dataset.id}/status`, { status: el.dataset.v });
    if (S.view === 'chart') await refreshChart(); else await ensure(S.view);
    render(); toast(`Appointment ${el.dataset.v.toLowerCase()}`);
  },
  day: async (el) => {
    const v = +el.dataset.v;
    if (!v) S.day = today();
    else if (S.schedView === 'month') { const [y, m] = S.day.split('-').map(Number); S.day = new Date(Date.UTC(y, m - 1 + v, 1)).toISOString().slice(0, 10); }
    else S.day = addDays(S.schedView === 'week' ? 7 * v : v, S.day);
    await ensure('schedule'); render();
  },
  schedView: async (el) => { S.schedView = el.dataset.v; try { localStorage.setItem('vpe.schedView', S.schedView); } catch {} await ensure('schedule'); render(); },
  schedDay: async (el) => { S.day = el.dataset.d; S.schedView = 'day'; try { localStorage.setItem('vpe.schedView', 'day'); } catch {} await ensure('schedule'); render(); },
  video: () => { const room = me().roomUrl; if (room) window.open(room, '_blank', 'noopener'); else modal('Video room', '<p>Add your HIPAA video room link (Doxy.me, Zoom for Healthcare, VSee) under Account first. The visit bills POS 10 with modifier 95, and telehealth consent must be on file or documented verbally.</p>', '<button class="btn p" data-a="acct">Open Account</button>'); },
  noteFromAppt: async (el) => { let t = apptRef(el.dataset.type)[1]; if (t === 'MED' && !R().rx) t = 'THER'; if (t === 'EVAL' && el.dataset.type === 'Therapy intake') t = 'EVAL'; const n = await api('POST', `/api/patients/${el.dataset.pid}/notes`, { type: t, apptId: el.dataset.id }); await openNote(n.id, el.dataset.pid); },
  newNote: async (el) => { const n = await api('POST', `/api/patients/${S.pid}/notes`, { type: el.dataset.t }); await refreshChart(); await openNote(n.id); },
  openNote: (el) => openNote(el.dataset.id, el.dataset.pid),
  saveNote: async () => { pending = true; await saveNote(); toast('Draft saved'); },
  delNote: () => modal('Delete draft?', '<p>The draft will be removed. Signed notes can never be deleted.</p>', '<button class="btn" data-a="close">Keep</button><button class="btn r" data-a="delGo">Delete draft</button>'),
  delGo: async () => { clearTimeout(saveT); pending = false; const n = S.note; await api('DELETE', `/api/notes/${n.id}`); closeM(); S.note = null; await refreshChart(n.pid); S.view = 'chart'; S.tab = 'notes'; render(); toast('Draft deleted'); },
  sign: () => { const n = S.note; modal('Sign and lock note', `<p>Signing locks this ${esc(TPL[n.type].name.toLowerCase())} for ${esc(pname(P()))}. Changes after signing are made by addendum.</p><div class="chips"><label class="chip"><input type="checkbox" id="attest"><span>I attest that I personally performed and documented this service.</span></label></div><div id="serr"></div>`, '<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="signGo">Sign</button>'); },
  signGo: async () => {
    if (!$('#attest')?.checked) { toast('Check the attestation to sign.'); return; }
    if (SCRIBE.on) await scribeStop();
    pending = true; await saveNote();
    try { await api('POST', `/api/notes/${S.note.id}/sign`, { version: S.note.version, attest: true }); }
    catch (e) { if (e.data?.issues) { showErrors($('#serr'), e.data.issues, 'The server needs these before signing:'); return; } throw e; }
    closeM(); await refreshChart(); render(); toast('Note signed and claim created');
  },
  mseWnl: () => { MSE.forEach(([k, , o, m]) => { S.note.data[k] = m ? [o[0]] : o[0]; }); queueSave(); render(); },
  copyNarr: () => copyText($('#narrTxt')?.textContent || ''), copy: (el) => copyText(el.dataset.v),
  addend: () => modal('Add addendum', '<label class="fl"><span>Addendum text</span><textarea id="adtxt" maxlength="4000"></textarea></label>', '<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="addGo">Sign addendum</button>'),
  addGo: async () => { const t = $('#adtxt').value.trim(); if (!t) return; await api('POST', `/api/notes/${S.note.id}/addenda`, { text: t }); closeM(); await refreshChart(); render(); toast('Addendum added'); },
  sesStart: () => { S.note.data.start = nowTime(); S.note.data.end = ''; queueSave(); render(); },
  sesEnd: () => { const d = S.note.data; d.end = nowTime(); if (mins(d.start, d.end) < 1) d.end = plusMin(d.start, 1); queueSave(); render(); },
  scribeStart, scribeStop, txClear: () => { S.note.data.transcript = ''; queueSave(); render(); },
  scribeGen: async () => {
    const n = S.note; if ((n.data.transcript || '').trim().length < 40) { toast('The transcript is too short to draft from'); return; }
    pending = true; await saveNote(); S.aiBusy = true; render();
    try {
      const r = await api('POST', `/api/notes/${n.id}/scribe`, { transcript: n.data.transcript });
      Object.assign(n.data, r.fields, { aiUsed: true, aiReviewed: false, aiFilled: Object.keys(r.fields), aiRisk: r.suggestions.risk, aiDx: r.suggestions.dx });
      queueSave(); toast(Object.keys(r.fields).length ? `AI filled ${Object.keys(r.fields).length} fields — review before signing` : 'Nothing in the transcript matched note fields');
    } finally { S.aiBusy = false; render(); }
  },
  assess: async (el) => { const p = await patientFor(el.dataset.pid); openAssess(el.dataset.t, p); }, assessSave,
  dxAdd: async () => { const c = $('#dxAdd').value; if (!c) return; await api('POST', `/api/patients/${S.pid}/dx`, { code: c }); await refreshChart(); render(); },
  dxDel: async (el) => { await api('POST', `/api/dx/${el.dataset.id}/resolve`); await refreshChart(); render(); },
  dxPri: async (el) => { const ids = [el.dataset.id, ...S.chart.dx.map((d) => d.id).filter((x) => x !== el.dataset.id)]; await api('PUT', `/api/patients/${S.pid}/dx/order`, { ids }); await refreshChart(); render(); },
  probAdd: () => { const ds = S.chart.dx; if (!ds.length) { toast('Add a diagnosis to the chart first.'); return; } modal('Add treatment plan problem', `<div class="fgrid"><label class="fl"><span>Problem (diagnosis)</span><select id="pr_dx">${opt(ds.map((d) => [d.code, d.code + ' — ' + dxName(d.code)]), ds[0].code)}</select></label><label class="fl"><span>Goal</span><select id="pr_g">${opt(GOALS, GOALS[0])}</select></label><label class="fl"><span>Frequency</span><select id="pr_f">${opt(['Weekly', 'Every 2 weeks', 'Monthly', 'Every 3 months'], 'Weekly')}</select></label><label class="fl"><span>Target</span><select id="pr_t">${opt([['30', '30 days'], ['60', '60 days'], ['90', '90 days'], ['180', '180 days']], '90')}</select></label></div>
   <div class="fld" style="margin-top:12px"><div class="lab">Measurable objectives</div>${chipsH('pr_o', OBJS, [], 'checkbox')}</div><label class="fl fld"><span>Custom objective</span><input id="pr_oc" type="text"></label><label class="fl fld"><span>Custom goal (replaces the goal above)</span><input id="pr_gc" type="text"></label><div class="fld"><div class="lab">Interventions</div>${chipsH('pr_i', INTS, [], 'checkbox')}</div>`, '<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="probSave">Add to plan</button>', true); },
  probSave: async () => {
    const objs = $$('input[name=pr_o]:checked').map((i) => i.value); if ($('#pr_oc').value.trim()) objs.push($('#pr_oc').value.trim());
    const pl = S.chart.plan || { start: today(), review: addDays(90), problems: [], sig: {} };
    const pr = { id: 'pr' + Date.now().toString(36), dx: $('#pr_dx').value, goal: $('#pr_gc').value.trim() || $('#pr_g').value, objs, ints: $$('input[name=pr_i]:checked').map((i) => i.value), freq: $('#pr_f').value, target: addDays(+$('#pr_t').value) };
    await api('PUT', `/api/patients/${S.pid}/plan`, { start: pl.start, review: pl.review, problems: [...pl.problems, pr], sig: { pt: pl.sig?.pt || '', cl: pl.sig?.cl || '', part: !!pl.sig?.part } });
    closeM(); await refreshChart(); render(); toast('Treatment plan saved');
  },
  probDel: async (el) => { const pl = S.chart.plan; await api('PUT', `/api/patients/${S.pid}/plan`, { start: pl.start, review: pl.review, problems: pl.problems.filter((x) => x.id !== el.dataset.id), sig: { pt: pl.sig?.pt || '', cl: pl.sig?.cl || '', part: !!pl.sig?.part } }); await refreshChart(); render(); },
  planReview: async () => { const pl = S.chart.plan; await api('PUT', `/api/patients/${S.pid}/plan`, { start: pl.start, review: addDays(90), problems: pl.problems, sig: { pt: pl.sig?.pt || '', cl: pl.sig?.cl || '', part: !!pl.sig?.part } }); await refreshChart(); render(); toast('Next review set for ' + fmtD(addDays(90))); },
  labAdd: () => modal('Add lab / monitoring result', `<div class="fgrid"><label class="fl"><span>Test</span><select id="lb_t">${opt(LABTESTS, LABTESTS[0])}</select></label><label class="fl"><span>If Other: test name</span><input id="lb_o" type="text"></label><label class="fl"><span class="req">Result</span><input id="lb_v" type="text" placeholder="e.g. 0.8 mEq/L"></label><label class="fl"><span>Date</span><input id="lb_d" type="date" value="${today()}"></label></div><div id="lerr"></div>`, '<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="labSave">Save</button>'),
  labSave: async () => { try { await api('POST', `/api/patients/${S.pid}/labs`, { test: $('#lb_t').value, testOther: $('#lb_o').value.trim(), value: $('#lb_v').value.trim(), date: $('#lb_d').value || today() }); } catch (e) { showErrors($('#lerr'), [e.message]); return; } closeM(); await refreshChart(); render(); toast('Result saved'); },
  formOpen: (el) => openForm(el.dataset.f), formSave, sigClear: () => sigInit($('#sigc')),
  formView: async (el) => { const r = S.chart.forms.find((x) => x.id === el.dataset.id); formView(r, P(), { canRevoke: R().sched, sigUrl: r.sigFile ? `/api/files/${r.sigFile}` : '', canCosign: canCosign(formRef(r.form), R().role), cosignUrl: r.cosignFile ? `/api/files/${r.cosignFile}` : '' }); },
  cosignOpen: (el) => { const r = S.chart.forms.find((x) => x.id === el.dataset.id); if (r) openCosign(r); }, cosignSave,
  formPrint: () => window.print(),
  docUpload: async () => {
    const f = $('#doc_file').files?.[0], title = $('#doc_title').value.trim(), miss = [];
    if (title.length < 2) miss.push('Document name'); if (!f) miss.push('File'); if (miss.length) { showErrors($('#doc_err'), miss); return; }
    if (f.size > 10 * 1024 * 1024) { showErrors($('#doc_err'), ['The file is larger than 10 MB'], 'Not uploaded'); return; }
    const dataUrl = await new Promise((ok, no) => { const rd = new FileReader(); rd.onload = () => ok(rd.result); rd.onerror = no; rd.readAsDataURL(f); });
    await api('POST', `/api/patients/${P().id}/documents`, { title, category: $('#doc_cat').value, docDate: $('#doc_date').value, dataUrl });
    await refreshChart(); render(); toast('Document uploaded');
  },
  sendPortal: (el) => {
    const pre = (el.dataset.f || '').split(',').filter(Boolean), list = PATIENT_FORMS.filter(portalSignable), asked = new Set((S.chart.formRequests || []).map((x) => x.form));
    modal('Send forms to the patient portal', `<p class="sub">The patient sees these under <b>Forms → To do</b> and e-signs from any phone or computer. Each one is checked off here automatically when signed.</p>
      ${S.chart.portal?.status && S.chart.portal.status !== 'disabled' ? '' : '<div class="banner wn">This patient may not have a portal account yet. Send a portal invite from the Patient portal tab first.</div>'}
      <div class="chips" style="flex-direction:column;align-items:stretch">${list.map((F) => `<label class="chip"><input type="checkbox" name="sp_f" value="${F.id}" ${pre.includes(F.id) ? 'checked' : ''} ${asked.has(F.id) ? 'disabled' : ''}><span>${esc(F.title)}${asked.has(F.id) ? ' · already sent' : ''}</span></label>`).join('')}</div>
      <label class="fl" style="margin-top:12px"><span>Note to patient (optional)</span><input id="sp_note" type="text" maxlength="200" placeholder="e.g. Please complete before Thursday’s visit"></label><div id="sp_err"></div>`,
      '<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="sendPortalGo">Send</button>', true);
  },
  sendPortalGo: async () => {
    const forms = $$('input[name="sp_f"]:checked').map((i) => i.value); if (!forms.length) { showErrors($('#sp_err'), ['Choose at least one form']); return; }
    const r = await api('POST', `/api/patients/${P().id}/form-requests`, { forms, note: $('#sp_note').value.trim() });
    closeM(); await refreshChart(); render(); toast(r.sent ? `Sent ${r.sent} form${r.sent > 1 ? 's' : ''} to the portal${r.activated ? '' : ' — the patient must activate their portal account to see them'}` : 'Those forms were already waiting in the portal');
  },
  reqCancel: (el) => ask('Cancel this portal request? The form will no longer appear in the patient’s to-do list.', async () => { closeM(); await api('POST', `/api/form-requests/${el.dataset.id}/cancel`); await refreshChart(); render(); toast('Request cancelled'); }, 'Cancel request'),
  formRevoke: (el) => modal('Record revocation', '<p>The patient revoked this consent. Record how you received it (written revocation is required for most authorizations).</p><label class="fl"><span class="req">How it was received</span><input id="rv_r" type="text" placeholder="e.g. written request dated 11/30"></label>', `<button class="btn" data-a="close">Cancel</button><button class="btn r" data-a="formRevokeGo" data-id="${el.dataset.id}">Record revocation</button>`),
  formRevokeGo: async (el) => { const reason = $('#rv_r').value.trim(); if (!reason) { toast('Enter how the revocation was received'); return; } await api('POST', `/api/forms/${el.dataset.id}/revoke`, { reason }); closeM(); await refreshChart(); render(); toast('Revocation recorded'); },
  paperOnFile: async (el) => { const p = P(); await api('POST', `/api/patients/${p.id}/forms`, { form: el.dataset.f, via: 'paper', signer: { type: 'Patient', name: pname(p), rel: '' } }); await refreshChart(); render(); toast('Paper copy recorded'); },
  packet: (el) => packet(el.dataset.pid),
  taskDone: async (el) => { await api('POST', `/api/tasks/${el.dataset.id}/done`, { done: el.dataset.v !== '0' }); await ensure('inbox'); S.dash = await api('GET', '/api/dashboard'); render(); },
  taskNew: async () => { if (!S.list) S.list = await api('GET', '/api/patients?status=Active'); modal('New task', `<div class="fgrid"><label class="fl"><span>Type</span><select id="tk_t">${opt(['Refill request', 'Lab result', 'Prior authorization', 'Care coordination', 'Call patient', 'Records request', 'Other'], 'Call patient')}</select></label><label class="fl"><span>Patient (optional)</span><select id="tk_p">${opt(S.list.map((p) => [p.id, `${p.last}, ${p.first} · ${p.mrn}`]), S.pid || '', 'None')}</select></label></div><label class="fl" style="margin-top:10px"><span class="req">Detail</span><textarea id="tk_x" maxlength="500"></textarea></label>`, '<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="taskSave">Create</button>'); },
  taskSave: async () => { const text = $('#tk_x').value.trim(); if (!text) { toast('Enter the detail'); return; } await api('POST', '/api/tasks', { type: $('#tk_t').value, pid: $('#tk_p').value || null, text }); closeM(); await ensure('inbox'); render(); },
  replyMsg: async (el) => { const L = await api('GET', `/api/patients/${el.dataset.pid}/messages`); modal('Message the patient', `<div style="max-height:260px;overflow:auto">${L.slice(-8).map((m) => `<div class="msg ${m.sender === 'staff' ? 'me' : 'them'}">${esc(m.text)}<small>${esc(m.by_name)} · ${fmtTS(m.at)}</small></div>`).join('') || '<p class="empty">No messages yet.</p>'}</div><label class="fl" style="margin-top:10px"><span>Reply (the patient sees this in the portal)</span><textarea id="rp_txt" maxlength="2000"></textarea></label><p class="note-s">Do not send urgent clinical instructions by portal message — call the patient.</p>`, `<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="replyGo" data-pid="${el.dataset.pid}" data-task="${el.dataset.task || ''}">Send</button>`); },
  replyGo: async (el) => { const t = $('#rp_txt').value.trim(); if (!t) return; await api('POST', `/api/patients/${el.dataset.pid}/messages`, { text: t }); if (el.dataset.task) await api('POST', `/api/tasks/${el.dataset.task}/done`, {}); closeM(); toast('Message sent to the portal'); if (S.view === 'chart') await refreshChart(); else await ensure(S.view); render(); },
  npCreate: async (el) => { const t = (S.tasks || []).find((x) => x.id === el.dataset.task), q = t?.data?.req || {}; S.npTask = t?.id; const [first, ...rest] = String(q.name || '').split(' '); if (!S.list) S.list = await api('GET', '/api/patients?status=Active'); ptModal(null, { first: first || '', last: rest.join(' '), dob: q.dob || '', phone: q.phone || '', email: q.email || '', payer: PAYERS.includes(q.payer) ? q.payer : '' }); },
  pInvite: async () => { const p = P(); const r = await api('POST', `/api/patients/${p.id}/portal/invite`, { email: p.email || '' }); await refreshChart(); render(); const link = location.origin + '/portal.html';
    modal('Portal invite', `<p>Give ${esc(pname(p))} this code. They open the patient portal, choose “Activate your account”, and enter the code with their date of birth. The code expires ${fmtD(r.expires)}.</p><p class="note-s">Invite code</p><div class="secret">${esc(r.code.slice(0, 4) + '-' + r.code.slice(4))}</div><p class="note-s" style="margin-top:10px">Portal link</p><div class="secret" style="font-size:12px;letter-spacing:0">${esc(link)}</div><p class="note-s">The code is shown only now. Read it to the patient or text it from the clinic phone.</p>`, `<button class="btn" data-a="copy" data-v="${esc(`Velox Psychiatric patient portal: ${link}  Invite code: ${r.code}`)}">Copy invite text</button><button class="btn p" data-a="close">Done</button>`); },
  pDisable: async () => { await api('POST', `/api/patients/${S.pid}/portal/disable`); await refreshChart(); render(); toast('Portal access disabled'); },
  pUnlock: async () => { await api('POST', `/api/patients/${S.pid}/portal/unlock`); await refreshChart(); render(); toast('Portal account unlocked'); },
  eligCheck: async (el) => { const p = await patientFor(el.dataset.pid); if (p.payer === 'Self-pay') { toast('Self-pay patient'); return; } eligModal(el.dataset.pid, p); },
  eligRun: async (el) => { el.disabled = true; el.textContent = 'Checking…'; try { const e = await api('POST', `/api/patients/${$('#el_pid').value}/eligibility`, { dos: $('#el_dos').value || today() }); $('#el_out').innerHTML = eligSummaryH(e); el.textContent = 'Run again'; if (S.view === 'chart') { await refreshChart(); } else if (['schedule', 'dashboard'].includes(S.view)) await ensure(S.view); render(); $('#ov').classList.add('on'); } finally { el.disabled = false; } },
  eligDay: async () => { const L = [...new Map((S.sched || []).filter((a) => !['Cancelled', 'No-show'].includes(a.status) && a.patient.payer !== 'Self-pay').map((a) => [a.pid, a])).values()]; let ok = 0, n = 0; for (const a of L) { try { const e = await api('POST', `/api/patients/${a.pid}/eligibility`, { dos: S.day }); n++; if (e.status === 'Active') ok++; } catch {} } await ensure('schedule'); render(); toast(`Verified ${n} patient${n !== 1 ? 's' : ''}: ${ok} active`); },
  clmSubmit: async (el) => { if (await submitClaim(el.dataset.id)) { toast('Claim submitted'); await reloadBilling(); } },
  clmSubmitGo: async (el) => { closeM(); if (await submitClaim(el.dataset.id, true)) { toast('Claim submitted'); await reloadBilling(); } },
  clmSubmitAll: async () => { const L = (await api('GET', '/api/billing/claims?status=Ready')); let ok = 0, skip = 0; for (const c of L) { try { await api('POST', `/api/claims/${c.id}/submit`, { acceptWarnings: true }); ok++; } catch { skip++; } } toast(`${ok} submitted${skip ? ` · ${skip} need fixes (open each to see why)` : ''}`); await reloadBilling(); },
  clmResub: async (el) => { const p = await patientFor(el.dataset.pid); const c = (S.claims || S.chart?.claims || []).find((x) => x.id === el.dataset.id); modal('Fix and resubmit', `${c?.ack?.code ? `<p>277CA: <b>${esc(c.ack.code)}</b> ${esc(c.ack.text)}</p>` : ''}${c?.denial ? `<p>Denial: <b>${esc(c.denial)}</b></p>` : ''}<div class="fgrid"><label class="fl"><span>Member ID</span><input id="rs_mem" type="text" value="${esc(p.member)}"></label><label class="fl"><span>Payer</span><select id="rs_payer">${opt(PAYERS, p.payer)}</select></label></div><p class="note-s">Updating these also updates the patient’s demographics. Re-verify eligibility after changing coverage.</p>`, `<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="clmResubGo" data-id="${el.dataset.id}" data-pid="${el.dataset.pid}">Save and resubmit</button>`); },
  clmResubGo: async (el) => { const pid = el.dataset.pid; if (S.chart?.patient?.id !== pid) S.chart = await api('GET', `/api/patients/${pid}`); S.pid = pid; const mem = $('#rs_mem').value.trim(), payer = $('#rs_payer').value; if (mem !== P().member || payer !== P().payer) await savePatient({ member: mem, payer }); const c = await api('POST', `/api/claims/${el.dataset.id}/correct`); closeM(); if (c.status === 'Ready' && (await submitClaim(c.id))) toast('Claim corrected and resubmitted'); else toast('Claim corrected'); await reloadBilling(); },
  clmVoid: (el) => modal('Void claim', '<label class="fl"><span class="req">Reason</span><input id="vd_r" type="text" maxlength="200"></label>', `<button class="btn" data-a="close">Cancel</button><button class="btn r" data-a="clmVoidGo" data-id="${el.dataset.id}">Void claim</button>`),
  clmVoidGo: async (el) => { const reason = $('#vd_r').value.trim(); if (!reason) { toast('Enter a reason'); return; } await api('POST', `/api/claims/${el.dataset.id}/void`, { reason }); closeM(); await reloadBilling(); toast('Claim voided'); },
  clmStatus: async (el) => { const r = await api('POST', `/api/claims/${el.dataset.id}/status-check`); modal('Claim status (276/277)', `<p><b>${esc(r.code)}</b> — ${esc(r.text)}</p>${r.simulated ? '<p class="note-s">Simulated response.</p>' : ''}`, '<button class="btn p" data-a="close">OK</button>'); },
  clmJson: async (el) => { const r = await api('GET', `/api/claims/${el.dataset.id}`); const j = JSON.stringify(r.payload, null, 2); modal('837P claim — Stedi JSON', `${r.errors.length ? `<div class="banner">${r.errors.map(esc).join('<br>')}</div>` : ''}${r.warnings.length ? `<div class="banner wn">${r.warnings.map(esc).join('<br>')}</div>` : ''}<p class="note-s">POST https://claims.us.stedi.com/2025-03-07/professional-claim-submissions · patient control number ${esc(r.pcn)}${r.claim.stedi?.id ? ' · Stedi ID ' + esc(r.claim.stedi.id) : ''}</p><pre class="code">${esc(j)}</pre>${r.claim.ack ? `<p class="note-s">277CA ${esc(r.claim.ack.status)} ${esc(r.claim.ack.code)} · ${fmtTS(r.claim.ack.at)}</p>` : ''}`, `<button class="btn" data-a="copy" data-v="${esc(j)}">Copy JSON</button><button class="btn p" data-a="close">Close</button>`, true); },
  stediCheck: async () => { const sim = S.bsum?.mode === 'simulate'; try { const r = sim ? await api('POST', '/api/billing/simulate-era') : await api('POST', '/api/billing/poll'); toast(sim ? `${r.eras} ERA${r.eras !== 1 ? 's' : ''} for ${r.claims} claim${r.claims !== 1 ? 's' : ''}` : `${r.found} transaction(s) found, ${r.processed} applied`); } catch (e) { if (e.status === 409) { toast(e.message); return; } throw e; } await reloadBilling(); },
  eraView: async (el) => { if (!S.eras) S.eras = await api('GET', '/api/billing/eras'); const e = S.eras.find((x) => x.id === el.dataset.id); if (!e) return;
    modal('835 ERA — ' + esc(e.payer), `<p class="sub">Received ${fmtD(e.date)} · trace ${esc(e.trace)} · total paid <b>${money(e.total)}</b>${e.simulated ? ' · simulated' : ''}</p><div class="scroll"><table class="stack"><thead><tr><th>Patient / DOS</th><th class="n">Charge</th><th class="n">Allowed</th><th class="n">Paid</th><th class="n">Patient</th><th>Adjustments</th></tr></thead><tbody>${e.lines.map((l) => `<tr><td>${esc(l.patient)}<div class="note-s">${l.dos ? fmtD(l.dos) + ' · ' + l.cpt.join(', ') : esc(l.pcn)}</div></td><td class="n">${money(l.charge)}</td><td class="n">${money(l.allowed)}</td><td class="n">${money(l.paid)}</td><td class="n">${money(l.pt)}</td><td>${l.adj.map((a) => `<div><b>${esc(a.group)}-${esc(a.code)}</b> ${money(a.amount)} <span class="note-s">${esc(CARC[a.code] || '')}</span></div>`).join('')}</td></tr>`).join('')}</tbody></table></div><p class="note-s">CO = contractual obligation (write off) · PR = patient responsibility (bill patient). ${e.posted ? 'Posted ' + fmtTS(e.posted_at) : ''}</p>`, `${e.posted || !R().billAct ? '' : `<button class="btn p" data-a="eraPost" data-id="${e.id}">Post payments</button>`}<button class="btn" data-a="close">Close</button>`, true); },
  eraPost: async (el) => { const r = await api('POST', `/api/eras/${el.dataset.id}/post`); closeM(); toast(`ERA posted: ${r.posted} claim(s)${r.unmatched ? `, ${r.unmatched} unmatched` : ''}`); await reloadBilling(); },
  billF: async (el) => { S.billF = el.dataset.v; S.billTab = 'claims'; await ensure('billing'); render(); }, billTabGo: (el) => { S.billTab = el.dataset.v; render(); },
  payRec: (el) => modal('Record patient payment', `<p class="sub">Current balance ${money(+el.dataset.bal || 0)}</p><div class="fgrid"><label class="fl"><span>Amount</span><input id="py_amt" type="number" inputmode="decimal" min="0" step="0.01" value="${Math.max(0, +el.dataset.bal || 0).toFixed(2)}"></label><label class="fl"><span>Method</span><select id="py_m">${opt(['Card', 'Cash', 'Check', 'HSA/FSA', 'Write-off', 'Refund', 'Other'], 'Card')}</select></label><label class="fl"><span>Reference</span><input id="py_ref" type="text" placeholder="Last 4 or check #"></label></div>`, `<button class="btn" data-a="close">Cancel</button><button class="btn p" data-a="payGo" data-pid="${el.dataset.pid}">Record</button>`),
  payGo: async (el) => { const amt = Math.round((+$('#py_amt').value || 0) * 100) / 100; if (amt <= 0) { toast('Enter an amount'); return; } const m = $('#py_m').value; await api('POST', `/api/patients/${el.dataset.pid}/payments`, { kind: m === 'Write-off' ? 'adjustment' : 'payment', amount: amt, method: m, ref: $('#py_ref').value.trim() }); closeM(); toast('Payment recorded'); await reloadBilling(); },
  ledger: async (el) => { const r = await api('GET', `/api/patients/${el.dataset.pid}/balance`); modal('Patient ledger', `<table class="stack"><thead><tr><th>Date</th><th>Entry</th><th>Reference</th><th class="n">Amount</th></tr></thead><tbody>${r.rows.map((x) => `<tr><td>${fmtD(x.date)}</td><td>${esc({ patient_resp: 'Patient responsibility (ERA)', self_pay: 'Self-pay charge', payment: 'Payment · ' + x.method, adjustment: 'Adjustment · ' + x.method }[x.kind])}</td><td>${esc(x.ref)}</td><td class="n">${money(x.amount)}</td></tr>`).join('') || '<tr><td colspan="4" class="empty">No entries.</td></tr>'}</tbody></table><p><b>Balance ${money(r.bal)}</b></p>`, '<button class="btn p" data-a="close">Close</button>', true); },
  repRun: async () => { S.repFrom = $('#repFrom').value; S.repTo = $('#repTo').value; await ensure('reports'); render(); },
  practiceSave: async () => { const v = (k) => $('#pr_' + k).value.trim(); S.me.practice = await api('PUT', '/api/admin/practice', { legal: v('legal'), dba: v('dba'), addr: v('addr'), phone: v('phone'), fax: v('fax') }); toast('Practice settings saved'); render(); },
  stediSave: async () => { const st = S.stediAdmin, v = (k) => $('#st_' + k).value.trim(); const payers = {}; for (const nm of st.payerList) payers[nm] = { id: $(`[data-stp="${CSS.escape(nm)}|id"]`).value.trim(), claims: $(`[data-stp="${CSS.escape(nm)}|claims"]`).value, era: $(`[data-stp="${CSS.escape(nm)}|era"]`).value }; const fees = {}; $$('[data-fee]').forEach((i) => { fees[i.dataset.fee] = +i.value || 0; });
    await api('PUT', '/api/admin/stedi', { name: v('name'), npi: v('npi'), taxonomy: v('tax').toUpperCase(), ein: v('ein'), phone: v('phone').replace(/\D/g, ''), addr: { line1: v('l1'), city: v('city'), state: v('state').toUpperCase(), zip: v('zip') }, autoPost: v('auto') === '1', payers, fees }); S.stediAdmin = await api('GET', '/api/admin/stedi'); render(); toast('Clearinghouse settings saved'); },
  demoLoad: async () => { const r = await api('POST', '/api/admin/demo/load'); S.me = await api('GET', '/api/me'); S.users = S.me.users; toast(`Loaded ${r.patients} demo patients`); await go('dashboard'); },
  demoPurge: () => modal('Purge demo data for go-live?', '<p>This permanently removes every demo patient, note, claim, form, message and demo user. Demo data can never be loaded again afterwards. Real patients are not touched.</p><label class="fl"><span>Type <b>PURGE</b> to confirm</span><input id="pg_c" type="text" autocomplete="off"></label>', '<button class="btn" data-a="close">Cancel</button><button class="btn r" data-a="demoPurgeGo">Purge demo data</button>'),
  demoPurgeGo: async () => { const r = await api('POST', '/api/admin/demo/purge', { confirm: $('#pg_c').value.trim() }); closeM(); S.me = await api('GET', '/api/me'); S.users = S.me.users; toast(`Purged ${r.patients} demo patients`); await go('admin'); },
  auditVerify: async () => { const r = await api('GET', '/api/audit/verify'); modal('Audit chain', r.ok ? `<div class="banner ok">Intact — ${r.rows} entries verified.</div>` : `<div class="banner">Broken at entry ${r.brokenAt}. Contact your administrator and preserve the database.</div>`, '<button class="btn p" data-a="close">OK</button>'); },
  auditCsv: () => copyText(['Time,User,Role,Action,Detail,Patient'].concat((S.audit || []).map((a) => [a.ts, a.user_name, a.role, a.action, a.detail, a.patient].map((x) => `"${String(x ?? '').replace(/"/g, '""')}"`).join(','))).join('\n')),
  uNew: () => uModal(), uEdit: (el) => uModal(S.adminUsers.find((u) => u.id === el.dataset.id)),
  uSave: async (el) => {
    const id = el.dataset.id, b = { name: $('#uu_name').value.trim(), cred: $('#uu_cred').value, role: $('#uu_role').value, isAdmin: $('#uu_admin').checked, active: id ? $('#uu_active').checked : true, npi: $('#uu_npi').value.trim(), taxonomy: $('#uu_tax').value.trim(), licenseNo: $('#uu_lic').value.trim(), roomUrl: $('#uu_room').value.trim() };
    try {
      if (id) { S.adminUsers = await api('PUT', `/api/admin/users/${id}`, b); closeM(); toast('User saved'); }
      else { const r = await api('POST', '/api/admin/users', { ...b, username: $('#uu_user').value.trim().toLowerCase() }); S.adminUsers = r.users; const nu = r.users.find((u) => u.username === $('#uu_user').value.trim().toLowerCase()); if (nu && (b.npi || b.taxonomy || b.licenseNo || b.roomUrl)) S.adminUsers = await api('PUT', `/api/admin/users/${nu.id}`, { ...b, active: true }); showTemp(r.tempPassword, b.name); }
    } catch (e) { showErrors($('#uerr'), [e.message]); return; }
    S.me = await api('GET', '/api/me'); S.users = S.me.users; render(); if (!id) $('#ov').classList.add('on');
  },
  uMenu: (el) => { const u = S.adminUsers.find((x) => x.id === el.dataset.id); modal(`Security — ${esc(u.name)}`, `<p class="sub">${u.locked ? 'Account is locked after failed sign-ins. ' : ''}${u.mustChange ? 'Temporary password not yet changed. ' : ''}${u.mfa ? 'Authenticator enrolled.' : 'No authenticator yet.'}</p>`, `${u.locked ? `<button class="btn" data-a="uAct" data-k="unlock" data-id="${u.id}">Unlock</button>` : ''}<button class="btn" data-a="uAct" data-k="reset-mfa" data-id="${u.id}">Reset authenticator &amp; passkeys</button><button class="btn r" data-a="uAct" data-k="reset-password" data-id="${u.id}">Reset password</button><button class="btn" data-a="close">Close</button>`); },
  uAct: async (el) => { const k = el.dataset.k, r = await api('POST', `/api/admin/users/${el.dataset.id}/${k}`); if (k === 'reset-password') { S.adminUsers = r.users; showTemp(r.tempPassword, r.username); } else { S.adminUsers = r; closeM(); toast(k === 'unlock' ? 'Account unlocked' : 'Authenticator reset — they set it up again at next sign-in'); } render(); if (k === 'reset-password') $('#ov').classList.add('on'); },
  acct: () => { const u = me(); modal('Account', `<p><b>${esc(u.name)}</b>${u.cred ? ', ' + esc(u.cred) : ''} · ${esc(ROLE_LABEL[u.role])}${u.isAdmin ? ' · Administrator' : ''}</p>${R().clin ? `<label class="fl"><span>My video room link (${esc(TELE_VENDORS.find(([k]) => k === (S.me.telehealth?.vendor || 'doxy'))?.[1] || 'video service')})</span><input id="ac_room" type="url" value="${esc(u.roomUrl || '')}" placeholder="${S.me.telehealth?.vendor === 'doxy' || !S.me.telehealth ? (S.me.telehealth?.subdomain ? `https://${esc(S.me.telehealth.subdomain)}.doxy.me/yourroom` : 'https://doxy.me/yourroom') : 'https://'}"></label><p class="note-s" style="margin:4px 0 0">Patients see this link in the portal on the day of a video visit. Room names: letters and numbers only, never a patient’s name.</p><div id="roomerr"></div><div class="row" style="margin-top:8px"><button class="btn" data-a="roomSave">Save room link</button>${u.roomUrl ? '<button class="btn" data-a="video">Test my room</button>' : ''}</div>` : ''}
    ${S.me.authMode === 'local' ? `<h3 style="margin:16px 0 8px">Change password</h3><div class="fgrid"><label class="fl"><span>Current password</span><input id="ac_cur" type="password" autocomplete="current-password"></label><label class="fl"><span>New password (12+ characters)</span><input id="ac_new" type="password" autocomplete="new-password"></label></div><div id="acerr"></div><div class="row" style="margin-top:8px"><button class="btn" data-a="pwSave">Change password</button><button class="btn" data-a="passkeys">Passkeys…</button></div>` : ''}<p class="note-s" style="margin-top:14px"><a href="/help.html" target="_blank" rel="noopener">User guide</a></p>`, '<button class="btn" data-a="close">Close</button><button class="btn r" data-a="logout">Sign out</button>'); },
  roomSave: async () => { const url = $('#ac_room').value.trim(), bad = roomProblem(url, { ...DEFAULT_TELE, ...S.me.telehealth }); if (bad) { showErrors($('#roomerr'), [bad], 'Not saved'); return; } await api('PUT', '/api/me/room', { url }); S.me.user.roomUrl = url; toast('Room link saved'); },
  teleSave: async () => { const r = await api('PUT', '/api/admin/telehealth', { vendor: $('#tv_vendor').value, plan: $('#tv_plan').value, subdomain: $('#tv_sub')?.value.trim() || '', baa: $('#tv_baa').checked, passcode: !!$('#tv_pass')?.checked }); S.me.telehealth = r; S.teleAdmin = await api('GET', '/api/admin/telehealth'); render(); toast(r.roomsToFix?.length ? `Saved. Room links to fix: ${r.roomsToFix.join(', ')}` : 'Telehealth settings saved'); },
  pwSave: async () => { try { await api('POST', '/api/me/password', { current: $('#ac_cur').value, password: $('#ac_new').value }); } catch (e) { showErrors($('#acerr'), [e.message], 'Not changed'); return; } closeM(); toast('Password changed'); },
  pkNudgeOff: () => { try { localStorage.setItem('vpe.pkNudge', 'off'); } catch { /* */ } render(); },
  passkeys: async () => { const r = await api('GET', '/api/me/passkeys'); pkModal(r.passkeys); },
  pkAdd: async () => { const W = window.SimpleWebAuthnBrowser; if (!W?.browserSupportsWebAuthn()) { toast('This browser does not support passkeys.'); return; } const name = $('#pk_name').value.trim() || 'Passkey'; const optionsJSON = await api('POST', '/api/me/passkeys/options', {}); let response; try { response = await W.startRegistration({ optionsJSON }); } catch (e) { toast(e?.name === 'NotAllowedError' ? 'Passkey setup was cancelled.' : 'Passkey setup failed: ' + e.message); return; } const r = await api('POST', '/api/me/passkeys', { name, response }); S.me.user.passkeys = r.passkeys.length; pkModal(r.passkeys); if (S.view === 'dashboard') render(); toast('Passkey added'); },
  pkDel: async (el) => { const r = await api('DELETE', `/api/me/passkeys/${el.dataset.id}`); pkModal(r.passkeys); },
  logout: async () => { try { await saveNote(); } catch {} const r = await api('POST', '/auth/logout', {}).catch(() => ({ redirect: '/signed-out.html' })); location.href = r.redirect || '/signed-out.html'; },
};

/* ---------- events ---------- */
let busy = false;
function fail(e) { if (e?.status === 401) return; if (e?.status === 409 && S.pid && ['chart', 'note'].includes(S.view)) refreshChart().then(render).catch(() => {}); toast(e?.message || 'Something went wrong'); }
async function run(fn) { if (busy) return; busy = true; document.body.classList.add('busy'); try { await fn(); } catch (e) { fail(e); } finally { busy = false; document.body.classList.remove('busy'); } }
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-a]');
  if (el && !el.disabled) { const f = A[el.dataset.a] || (el.dataset.a === 'assessSave' ? assessSave : el.dataset.a === 'formSave' ? formSave : null); if (f) { e.preventDefault(); run(() => f(el)); return; } }
  const t = e.target.closest('[data-act]'); if (t) { const f = ACT[t.dataset.act] || (MD(), ACT[t.dataset.act]); if (f) { if (t.tagName === 'BUTTON' || t.tagName === 'A') e.preventDefault(); run(() => f(t, e)); } }
});
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('#ov').classList.contains('on')) A.close(); if ((e.key === 'Enter' || e.key === ' ') && e.target.matches('[role=button][data-a]')) { e.preventDefault(); e.target.click(); } });
$('#ov').addEventListener('click', (e) => { if (e.target.id === 'ov') A.close(); });
let ptqT;
async function onField(e) {
  const t = e.target;
  if (t.id === 'ptq') { S.ptq = t.value; clearTimeout(ptqT); ptqT = setTimeout(() => run(async () => { await ensure('patients'); const tb = $('#ptlist'); if (tb) tb.innerHTML = ptRows(); }), 300); return; }
  if (t.id === 'auditQ') { S.auditQ = t.value; clearTimeout(ptqT); ptqT = setTimeout(() => run(async () => { S.audit = await api('GET', `/api/audit?q=${encodeURIComponent(S.auditQ)}`); const tb = $('#auditBody'); if (tb) tb.innerHTML = auditRows(); }), 400); return; }
  if (e.type !== 'change' && !t.dataset.f) return;
  if (t.id === 'pstatus') { S.pstatus = t.value; await ensure('patients'); render(); return; }
  if (t.id === 'provF') { S.provFilter = t.value; render(); return; }
  if (t.id === 'tv_vendor' && S.teleAdmin) { S.teleAdmin.settings = { ...S.teleAdmin.settings, vendor: t.value, plan: t.value === 'doxy' ? 'free' : 'other' }; render(); return; }
  if (t.id === 'dayPick' && t.value) { S.day = t.value; await ensure('schedule'); render(); return; }
  if (t.id === 'showDone') { S.showDone = t.checked; await ensure('inbox'); render(); return; }
  if (t.id === 'part2') { await savePatient({ part2: t.checked }); render(); toast('Part 2 flag ' + (t.checked ? 'on' : 'off')); return; }
  if (t.dataset.billf !== undefined) { S.billF = t.dataset.billf; await ensure('billing'); render(); return; }
  if (t.dataset.billtab) { S.billTab = t.dataset.billtab; render(); return; }
  if (t.dataset.plansig) { const pl = S.chart.plan, sig = { pt: pl.sig?.pt || '', cl: pl.sig?.cl || '', part: !!pl.sig?.part }; sig[t.dataset.plansig] = t.dataset.plansig === 'part' ? t.checked : t.checked ? today() : ''; await api('PUT', `/api/patients/${S.pid}/plan`, { start: pl.start, review: pl.review, problems: pl.problems, sig }); await refreshChart(); render(); return; }
  if (t.dataset.aq !== undefined) { assessScore(); return; }
  if (t.dataset.spk) { SCRIBE.spk = t.value; return; }
  if (t.dataset.card && t.files?.[0]) { const { shrinkImg } = await import('./js/ui.js'); const dataUrl = await shrinkImg(t.files[0]); await api('POST', `/api/patients/${S.pid}/card`, { side: t.dataset.card, dataUrl }); await refreshChart(); render(); toast('Card image saved'); return; }
  if (t.dataset.ps) { const k = t.dataset.ps, st = { ...DEFAULT_PORTAL, ...S.me.portal }; if (k === 'days' || k === 'types') st[k] = $$(`input[data-ps="${k}"]`).filter((i) => i.checked).map((i) => (k === 'days' ? +i.value : i.value)); else if (['window', 'minHours'].includes(k)) st[k] = +t.value; else if (['on', 'approve'].includes(k)) st[k] = t.value === '1'; else st[k] = t.value; S.me.portal = await api('PUT', '/api/admin/portal', st); toast('Portal settings saved'); return; }
  if (t.dataset.ai) { const ai = { on: S.me.ai.on, keep: S.me.ai.keep, [t.dataset.ai]: t.value === '1' }; const r = await api('PUT', '/api/admin/ai', ai); Object.assign(S.me.ai, r); toast('AI scribe settings saved'); return; }
  if (t.dataset.a2 === 'dxNote' && t.value) { const n = S.note; n.data.dx = [...new Set([...(n.data.dx || []), t.value])]; queueSave(); render(); return; }
  const k = t.dataset.f; if (!k || S.view !== 'note') return;
  const n = S.note; if (!n || n.status !== 'draft') return;
  if (k === 'psynote') { S.psyText = t.value; psyDirty = true; queueSave(); return; }
  if (t.dataset.m) n.data[k] = $$(`input[data-f="${k}"]`).filter((i) => i.checked).map((i) => i.value);
  else if (t.type === 'checkbox') n.data[k] = t.checked; else n.data[k] = t.value;
  queueSave();
  if (['mode', 'ai_consent', 'stype'].includes(k) && e.type === 'change') { render(); return; }
  updPreview();
}
document.addEventListener('change', (e) => run(() => onField(e)));
document.addEventListener('input', (e) => { const t = e.target; if (t.matches('input[type=text],input[type=number],input[type=search],input[type=time],textarea') && (t.dataset.f || t.id === 'ptq' || t.id === 'auditQ')) onField(e).catch(fail); });
window.addEventListener('hashchange', () => { const h = location.hash.slice(1); if (NAV.find((n) => n[0] === h) && h !== S.view) run(() => go(h)); });
window.addEventListener('beforeunload', (e) => { if (pending) { saveNote().catch(() => {}); e.preventDefault(); } });

/* idle sign-out (the server enforces it too) */
let lastAct = Date.now();
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => { lastAct = Date.now(); }, { passive: true, capture: true }));
setInterval(() => { if (S.me && Date.now() - lastAct > S.me.idleMinutes * 60_000) { A.logout(); } }, 20_000);

/* ---------- start ---------- */
(async () => {
  try {
    S.me = await api('GET', '/api/me'); S.users = S.me.users; setTimeZone(S.me.tz);
    const h = location.hash.slice(1); const v = NAV.find((n) => n[0] === h) ? h : 'dashboard';
    initAddressLookup('/api/address/suggest', !!S.me.addressLookup);
    initPtPicker(() => S.list || []);
    if (S.me.user?.isAdmin) initImport();
    S.dash = await api('GET', '/api/dashboard').catch(() => null);
    await go(v);
  } catch (e) { if (e?.status !== 401) $('#main').innerHTML = `<div class="card"><h2>Could not start</h2><p>${esc(e?.message || e)}</p></div>`; }
})();
initSortableTables();
export { S, R, ROLES, MEDS, medClass, medSchedule, CONSENTS };
