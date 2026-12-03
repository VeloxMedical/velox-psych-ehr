/* Velox Psych EHR — patient portal. Separate session cookie from staff; every action is audited as the patient. */
import { ASSESS, APPT, apptRef, formByKey, formRef, fmtD, fmtT, today, setTimeZone } from '/shared/psych.js';
import { $, $$, esc, opt, api, toast, modal, closeM, showErrors, copyText, sigInit, shrinkImg, setSignedOut } from './js/ui.js';
import { formOpen, formSave, assessOpen, assessScore, assessSave } from './js/forms.js';
import { addrFields, readAddr, addrProblems, partsOf, composeAddr, initAddressLookup } from './js/address.js';

const S = { stage: 'login', view: 'home', cfg: null, me: null, pb: {}, avail: null, card: {}, msg: '', err: '' };
setSignedOut((msg) => { const was = !!S.me; S.me = null; S.stage = 'login'; if (was) S.err = msg || 'Please sign in again.'; render(); });
const LOGO_F = '<div class="authlogo"><img class="lfull" src="/img/velox-logo-blue.jpg" alt="Velox"><span>Psychiatric · Patient portal</span></div>';
const LOGO = '<div class="logo"><img class="lmark" src="/img/velox-mark-white.png" alt="Velox"><span>Velox Psychiatric<small>Patient portal</small></span></div>';
const dayLong = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const fmtTS = (s) => new Date(s).toLocaleString('en-US', { month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' });

async function load() { S.me = await api('GET', '/api/portal/me'); }
function render() {
  const el = $('#portal');
  if (!S.cfg) { el.innerHTML = ''; return; }
  if (!S.cfg.on) { el.innerHTML = `<div class="auth" style="position:static;min-height:100vh"><div class="authcard">${LOGO_F}<h1>Patient portal</h1><p class="sub">The patient portal is not available right now. Please call ${esc(S.cfg.practice.phone)}.</p></div></div>`; return; }
  if (!S.me) return renderAuth(el);
  const m = S.me, todo = m.missing.length + m.qDue.length;
  const tabs = [['home', 'Home'], ['appts', 'Appointments'], ['forms', 'Forms'], ['msgs', 'Messages'], ['profile', 'Profile']];
  const V = { home: pHome, appts: pAppts, forms: pForms, msgs: pMsgs, profile: pProfile }[S.view] || pHome;
  el.innerHTML = `<header class="phead">${LOGO}<nav class="pnav">${tabs.map(([k, l]) => `<button class="${S.view === k ? 'on' : ''}" data-a="pv" data-v="${k}">${l}${k === 'forms' && todo ? ` <span class="tag rk">${todo}</span>` : ''}</button>`).join('')}</nav><button class="btn s acct" data-a="logout">Sign out</button></header><main class="pmain">${V(m)}</main>`;
}
function renderAuth(el) {
  const err = S.err ? `<div class="banner">${esc(S.err)}</div>` : S.msg ? `<div class="banner ok">${esc(S.msg)}</div>` : '';
  let h = '';
  if (S.stage === 'login') h = `<h1>Patient portal sign-in</h1><p class="sub">Complete your intake forms before your visit, book appointments and message your care team.</p>${err}<form data-form="login"><label class="fl"><span>Email</span><input id="pl_email" type="email" autocomplete="username" required></label><label class="fl"><span>Password</span><input id="pl_pw" type="password" autocomplete="current-password" required></label><button class="btn p">Sign in</button></form>
   <div class="row" style="margin-top:14px"><button class="lnk" data-a="stage" data-v="activate">Have an invite code? Activate your account</button></div><div class="row" style="margin-top:8px"><button class="lnk" data-a="stage" data-v="newreq">New patient? Request an appointment</button></div><p class="note-s" style="margin-top:12px">Forgot your password? Call the clinic at ${esc(S.cfg.practice.phone)} for a new invite code.</p>`;
  else if (S.stage === 'activate') h = `<h1>Activate your account</h1><p class="sub">Use the invite code the clinic gave you. We’ll confirm your date of birth.</p>${err}<form data-form="activate"><label class="fl"><span>Email</span><input id="pa_email" type="email" autocomplete="email" required></label><label class="fl"><span>Invite code</span><input id="pa_code" type="text" autocapitalize="characters" placeholder="XXXX-XXXX" required></label><label class="fl"><span>Date of birth</span><input id="pa_dob" type="date" required></label><label class="fl"><span>Create password</span><input id="pa_pw" type="password" autocomplete="new-password" required></label><label class="fl"><span>Confirm password</span><input id="pa_pw2" type="password" autocomplete="new-password" required></label><p class="note-s">At least 12 characters. A short phrase of a few words is easiest to remember.</p><button class="btn p">Activate</button></form><button class="lnk" style="margin-top:12px" data-a="stage" data-v="login">Back to sign in</button>`;
  else h = `<h1>Request a new-patient appointment</h1><p class="sub">Tell us a little about you. Our front desk will call within one business day to schedule and send your portal invite.</p>${err}<form data-form="newreq"><div class="fgrid"><label class="fl"><span class="req">Full name</span><input id="pn_name" type="text" autocomplete="name" required></label><label class="fl"><span class="req">Date of birth</span><input id="pn_dob" type="date" required></label><label class="fl"><span class="req">Phone</span><input id="pn_phone" type="tel" autocomplete="tel" required></label><label class="fl"><span>Email</span><input id="pn_email" type="email" autocomplete="email"></label><label class="fl"><span>Insurance</span><select id="pn_payer">${opt(S.cfg.payers, '', 'Select…')}</select></label><label class="fl"><span>Preferred visit</span><select id="pn_mode">${opt(['In person', 'Telehealth — video'], 'In person')}</select></label></div><label class="fl"><span class="req">What would you like help with?</span><textarea id="pn_reason" maxlength="500" required></textarea></label>
   <div class="crisis" style="font-size:14px">If you are in crisis, call or text 988, or call 911. Do not use this form for emergencies.</div><button class="btn p">Send request</button></form><button class="lnk" style="margin-top:12px" data-a="stage" data-v="login">Back to sign in</button>`;
  el.innerHTML = `<div class="auth" style="position:static;min-height:100vh"><div class="authcard">${LOGO_F}${h}${S.cfg.env === 'staging' ? '<div class="demo"><b>Staging</b> — demo sign-in: <code>maria.delgado@example.com</code> / <code>VeloxPortal!2026</code>. Activate Priya Natarajan with invite code <code>DEMO2026</code>, DOB 05/15/2001.</div>' : ''}<p style="margin:16px 0 0"><a href="/" class="note-s">Staff sign-in</a></p></div></div>`;
}
const upcoming = (m) => m.appts.filter((a) => a.date >= today() && ['Scheduled', 'Requested', 'Checked in'].includes(a.status));
function pHome(m) {
  const nx = upcoming(m)[0], todo = [...m.missing.map((k) => [formByKey(k).title, 'pForm', formByKey(k).id]), ...m.qDue.map((t) => [ASSESS[t].name + ' questionnaire', 'pQ', t])];
  return `<h1 style="margin-bottom:4px">Hi, ${esc(m.patient.first)}</h1><p class="sub" style="margin-top:0">${esc(m.practice.name)} · ${esc(m.practice.phone)}</p>
  <div class="pcard"><h2>Next appointment</h2>${nx ? `<p style="font:700 22px 'Inter Tight',sans-serif;margin:0">${dayLong(nx.date)} · ${fmtT(nx.time)}</p><p class="sub">${esc(nx.type)} with ${esc(nx.provName)} · ${esc(nx.mode)}${nx.status === 'Requested' ? ' · <span class="tag wn">Waiting for clinic to confirm</span>' : ''}</p>${nx.mode !== 'In person' ? (nx.room ? `<p><a class="btn p" href="${esc(nx.room)}" target="_blank" rel="noopener">Join video visit</a></p><p class="note-s">${/doxy\.me/i.test(nx.room) ? 'The link opens your clinician’s Doxy.me waiting room in your browser — no app or account needed. Type your name, allow the camera and microphone, and wait: your clinician will start the call. ' : ''}Join from a private place, a few minutes early. Chrome, Safari, Edge or Firefox work best. Have your phone nearby in case video drops.</p>` : '<p class="note-s">Your video link appears here on the day of your visit.</p>') : `<p class="note-s">${esc(m.practice.addr)}</p>`}` : '<p class="sub">No upcoming appointments.</p>'}<button class="btn p" data-a="pv" data-v="appts">${nx ? 'Manage appointments' : 'Book an appointment'}</button></div>
  <div class="pcard"><h2>Before your visit</h2>${todo.map(([l, a, v]) => `<div class="check"><span class="dot">!</span><span style="flex:1">${esc(l)}</span><button class="btn s p" data-a="${a}" data-v="${v}">Start</button></div>`).join('') || '<div class="check"><span class="dot ok">✓</span><span>You’re all set. Thank you for completing your forms.</span></div>'}
  ${todo.length > 1 ? `<button class="btn p" data-a="pPacket" style="margin-top:12px">Complete everything (${todo.length})</button>` : ''}</div>
  ${m.balance > 0 ? `<div class="pcard"><h2>Balance</h2><p style="font:700 22px 'Inter Tight',sans-serif;margin:0">$${m.balance.toFixed(2)}</p><p class="note-s">Call ${esc(m.practice.phone)} to pay by card.</p></div>` : ''}
  <div class="pcard"><h2>Need help now?</h2><p class="crisis" style="margin:0">In an emergency call 911. For a mental health crisis call or text 988, 24/7. Portal messages are answered during business hours.</p></div>`;
}
function pForms(m) {
  return `<h1>Forms</h1><div class="pcard"><h2>To do</h2>${[...m.missing.map((k) => `<div class="check"><span class="dot">!</span><span style="flex:1">${esc(formByKey(k).title)}${(() => { const q = (m.requested || []).find((x) => x.form === formByKey(k).id); return q ? `<br><span class="note-s">Sent by your care team${q.note ? ' — ' + esc(q.note) : ''}</span>` : ''; })()}</span><button class="btn s p" data-a="pForm" data-v="${formByKey(k).id}">Sign</button></div>`), ...m.qDue.map((t) => `<div class="check"><span class="dot">!</span><span style="flex:1">${esc(ASSESS[t].name)} questionnaire</span><button class="btn s p" data-a="pQ" data-v="${t}">Start</button></div>`)].join('') || '<p class="sub">Nothing to do right now.</p>'}</div>
  <div class="pcard"><h2>Completed</h2>${m.signed.length ? m.signed.map((f) => `<div class="check"><span class="dot ok">✓</span><span style="flex:1">${esc(formRef(f.form)?.title || f.form)}<br><span class="note-s">Signed ${fmtTS(f.at)}</span></span></div>`).join('') : '<p class="sub">No forms signed yet.</p>'}<p class="note-s">Need a copy of a signed form? Send us a message.</p></div>
  <div class="pcard"><h2>Optional</h2>${[['roi', 'Authorization to share records with another provider'], ['recreq', 'Request a copy of my records'], ['ecomm', 'Email and text message preferences'], ['amend', 'Ask for a correction to my record']].map(([f, l]) => `<div class="check"><span style="flex:1">${l}</span><button class="btn s" data-a="pForm" data-v="${f}">Open</button></div>`).join('')}<p class="note-s">You sign forms here with your finger, a stylus or a mouse. An electronic signature has the same effect as a handwritten one.</p></div>`;
}
function pAppts(m) {
  const st = m.settings, up = upcoming(m), pb = S.pb;
  const list = up.length ? up.map((a) => { const canCx = a.status === 'Requested' || new Date(a.date + 'T' + a.time + ':00') - Date.now() >= st.minHours * 3600000; return `<div class="check"><span style="flex:1"><b>${fmtD(a.date)} · ${fmtT(a.time)}</b> — ${esc(a.type)}<br><span class="note-s">${esc(a.provName)} · ${esc(a.mode)}${a.status === 'Requested' ? ' · waiting for confirmation' : ''}</span></span>${canCx ? `<button class="btn s r" data-a="pCancel" data-id="${a.id}">Cancel</button>` : '<span class="note-s">Call to change</span>'}</div>`; }).join('') : '<p class="sub">No upcoming appointments.</p>';
  const provs = pb.type ? m.clinicians.filter((c) => (apptRef(pb.type)[1] === 'THER' || pb.type === 'Therapy intake' ? c.role === 'THER' : ['MD', 'NP'].includes(c.role))) : [];
  const days = S.avail || [], sel = days.find((x) => x.date === pb.date);
  return `<h1>Appointments</h1><div class="pcard"><h2>Upcoming</h2>${list}</div>
  <div class="pcard"><h2>Book an appointment</h2>
  <div class="fld"><div class="lab">Visit type</div><div class="chips">${st.types.map((t) => `<label class="chip"><input type="radio" name="pb_type" data-pb="type" value="${esc(t)}" ${pb.type === t ? 'checked' : ''}><span>${esc(t)} · ${apptRef(t)[2]} min</span></label>`).join('')}</div></div>
  ${pb.type ? `<div class="fld"><div class="lab">How would you like to meet?</div><div class="chips">${['In person', 'Telehealth — video'].map((x) => `<label class="chip"><input type="radio" name="pb_mode" data-pb="mode" value="${x}" ${pb.mode === x ? 'checked' : ''}><span>${x === 'In person' ? 'In person' : 'Video visit'}</span></label>`).join('')}</div></div>
  <div class="fld"><div class="lab">Clinician</div><div class="chips">${[['any', 'First available'], ...provs.map((c) => [c.id, c.name + (c.id === m.patient.prescriber || c.id === m.patient.therapist ? ' (your clinician)' : '')])].map(([v, l]) => `<label class="chip"><input type="radio" name="pb_prov" data-pb="prov" value="${esc(v)}" ${pb.prov === v ? 'checked' : ''}><span>${esc(l)}</span></label>`).join('')}</div></div>` : ''}
  ${pb.type && pb.mode && pb.prov ? (S.avail === null ? '<p class="sub">Finding open times…</p>' : days.length ? `<div class="fld"><div class="lab">Day</div><div class="slots">${days.map((d) => `<label class="chip"><input type="radio" name="pb_date" data-pb="date" value="${d.date}" ${pb.date === d.date ? 'checked' : ''}><span>${new Date(d.date + 'T12:00:00').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}</span></label>`).join('')}</div></div>` : '<p class="banner wn">No open times in the next few weeks. Please message us or call.</p>') : ''}
  ${sel ? `<div class="fld"><div class="lab">Time</div><div class="slots">${Object.keys(sel.times).sort().map((t) => `<label class="chip"><input type="radio" name="pb_time" data-pb="time" value="${t}" ${pb.time === t ? 'checked' : ''}><span>${fmtT(t)}</span></label>`).join('')}</div></div>` : ''}
  ${sel && pb.time ? `<label class="fl fld"><span>Reason for visit (optional)</span><input id="pb_reason" type="text" maxlength="140" placeholder="e.g. medication follow-up, sleep is worse"></label><div class="banner in">${esc(pb.type)} · ${dayLong(pb.date)} at ${fmtT(pb.time)} with ${esc(m.clinicians.find((c) => c.id === sel.times[pb.time])?.name || '')} · ${pb.mode === 'In person' ? 'In person' : 'Video'}</div><button class="btn p" data-a="pBook">${st.approve ? 'Request this time' : 'Book appointment'}</button>${st.approve ? '<p class="note-s">The clinic will confirm your request.</p>' : ''}` : ''}
  <p class="note-s">Appointments can be booked ${st.minHours} hours to ${st.window} days ahead. To cancel within ${st.minHours} hours, call ${esc(m.practice.phone)}.</p></div>`;
}
function pMsgs(m) {
  const L = [...m.messages].reverse();
  return `<h1>Messages</h1><div class="pcard"><div style="max-height:460px;overflow:auto" id="pthread">${L.map((x) => `<div class="msg ${x.sender === 'patient' ? 'me' : 'them'}">${esc(x.text)}<small>${esc(x.by_name)} · ${fmtTS(x.at)}</small></div>`).join('') || '<p class="sub">No messages yet.</p>'}</div>
  <label class="fl" style="margin-top:12px"><span>New message to your care team</span><textarea id="pm_txt" maxlength="2000"></textarea></label><div class="row" style="margin-top:8px"><button class="btn p" data-a="pSend">Send</button><span class="note-s">Answered within 1–2 business days. Not for emergencies — call 988 or 911.</span></div></div>`;
}
function pProfile(m) {
  const p = m.patient;
  return `<h1>Profile</h1><div class="pcard"><h2>Contact</h2><div class="fgrid"><label class="fl"><span>Phone</span><input id="pp_phone" type="tel" value="${esc(p.phone)}"></label></div>${addrFields('pa', partsOf(p))}<div id="pp_err"></div><p class="note-s">Email: ${esc(p.email || '—')} (call the clinic to change your sign-in email)</p></div>
  <div class="pcard"><h2>Insurance</h2><div class="fgrid"><label class="fl"><span>Health plan</span><select id="pp_payer">${opt(S.cfg.payers, p.payer)}</select></label><label class="fl"><span>Member ID</span><input id="pp_mem" type="text" value="${esc(p.member)}"></label></div>
  <div class="fgrid" style="margin-top:12px">${['front', 'back'].map((k) => `<div class="fl"><span>Insurance card — ${k} ${p['card' + (k === 'front' ? 'Front' : 'Back')] ? '<span class="tag ok">On file</span>' : ''}</span><input type="file" accept="image/*" data-card="${k}">${S.card[k] ? '<span class="note-s">Ready to upload — select Save changes</span>' : ''}</div>`).join('')}</div></div>
  <button class="btn p" data-a="pSaveProfile">Save changes</button>
  <div class="pcard" style="margin-top:14px"><h2>Password</h2><div class="fgrid"><label class="fl"><span>Current password</span><input id="pp_cur" type="password" autocomplete="current-password"></label><label class="fl"><span>New password</span><input id="pp_new" type="password" autocomplete="new-password"></label><label class="fl"><span>Confirm</span><input id="pp_new2" type="password" autocomplete="new-password"></label></div><div id="pperr"></div><button class="btn" data-a="pPw" style="margin-top:10px">Change password</button></div>`;
}
function crisisModal() { modal('Your safety matters', `<div class="crisis"><p style="margin:0 0 8px"><b>If you are in danger right now, call 911 or go to the nearest emergency room.</b></p><p style="margin:0">You can call or text <b>988</b> (Suicide &amp; Crisis Lifeline) any time, 24/7, for free.</p></div><p>Your answers were sent to your care team, and someone from Velox will contact you. This portal is not monitored around the clock.</p>`, '<button class="btn p" data-a="close">I understand</button>'); }

const QUEUE = { forms: [], q: [] };
const patientForForms = () => ({ ...S.me.patient, mrn: '', consents: {} });
function openForm(fid) {
  formOpen(fid, { p: patientForForms(), x: { meds: S.me.meds, dx: [] }, portal: true, save: (b) => api('POST', '/api/portal/forms', { form: b.form, data: b.data, signer: b.signer, sig: b.sig }),
    onDone: async (f, d) => { await load(); render(); if (f === 'intake' && d.safe === 'Yes') { QUEUE.forms = []; QUEUE.q = []; crisisModal(); return; } next(); } });
}
function openQ(t) {
  assessOpen(t, patientForForms(), async (type, answers) => {
    const r = await api('POST', '/api/portal/assessments', { type, answers }); closeM(); await load(); render();
    if (r.crisis) { QUEUE.forms = []; QUEUE.q = []; crisisModal(); return; }
    toast('Thank you — sent to your care team'); next();
  });
}
function next() { if (QUEUE.forms.length) { const f = QUEUE.forms.shift(); setTimeout(() => openForm(f), 250); return; } if (QUEUE.q.length) { const t = QUEUE.q.shift(); setTimeout(() => openQ(t), 250); } }
async function loadAvail() { const pb = S.pb; if (!(pb.type && pb.mode && pb.prov)) return; S.avail = null; render(); S.avail = await api('GET', `/api/portal/availability?type=${encodeURIComponent(pb.type)}&prov=${encodeURIComponent(pb.prov)}`); render(); }

const A = {
  close: closeM, pv: (el) => { S.view = el.dataset.v; render(); window.scrollTo(0, 0); }, stage: (el) => { S.stage = el.dataset.v; S.err = ''; S.msg = ''; render(); },
  logout: async () => { await api('POST', '/api/portal/logout', {}).catch(() => {}); S.me = null; S.stage = 'login'; S.msg = 'You are signed out.'; render(); },
  pForm: (el) => openForm(el.dataset.v), pQ: (el) => openQ(el.dataset.v), formSave, assessSave, sigClear: () => sigInit($('#sigc')),
  pPacket: () => { closeM(); QUEUE.forms = S.me.missing.map((k) => formByKey(k).id); QUEUE.q = [...S.me.qDue]; next(); },
  pBook: async () => {
    const pb = S.pb, sel = S.avail.find((d) => d.date === pb.date), prov = sel.times[pb.time];
    let a; try { a = await api('POST', '/api/portal/appointments', { prov, date: pb.date, time: pb.time, type: pb.type, mode: pb.mode, reason: ($('#pb_reason')?.value || '').trim() }); }
    catch (e) { if (e.status === 409) { toast(e.message); delete pb.time; await loadAvail(); return; } throw e; }
    S.pb = {}; S.avail = null; await load(); S.view = 'home'; render();
    const miss = S.me.missing.length;
    modal(a.status === 'Requested' ? 'Request sent' : 'You’re booked', `<p><b>${esc(a.type)}</b><br>${dayLong(a.date)} at ${fmtT(a.time)} · ${a.mode === 'In person' ? esc(S.me.practice.addr) : 'Video visit'}</p>${a.status === 'Requested' ? '<p class="sub">The clinic will confirm your request and you’ll see it update here.</p>' : ''}${miss ? `<div class="banner wn">Please complete ${miss} intake form${miss > 1 ? 's' : ''} before your visit.</div>` : ''}`, `${miss ? '<button class="btn p" data-a="pPacket">Complete forms now</button>' : ''}<button class="btn" data-a="close">Done</button>`);
  },
  pCancel: (el) => { const a = S.me.appts.find((x) => x.id === el.dataset.id); modal('Cancel appointment?', `<p>${esc(a.type)} on ${fmtD(a.date)} at ${fmtT(a.time)} with ${esc(a.provName)}.</p>`, `<button class="btn" data-a="close">Keep it</button><button class="btn r" data-a="pCancelGo" data-id="${a.id}">Cancel appointment</button>`); },
  pCancelGo: async (el) => { await api('POST', `/api/portal/appointments/${el.dataset.id}/cancel`, {}); closeM(); await load(); render(); toast('Appointment cancelled'); },
  pSend: async () => { const t = $('#pm_txt').value.trim(); if (!t) return; await api('POST', '/api/portal/messages', { text: t }); await load(); render(); toast('Message sent'); },
  pSaveProfile: async () => {
    const v = (k) => $('#pp_' + k).value.trim(), ad = readAddr('pa'), ap = addrProblems(ad, false);
    if (ap.length) { showErrors($('#pp_err'), ap, 'Check your address'); return; }
    await api('PUT', '/api/portal/profile', { phone: v('phone'), addr: ad ? composeAddr(ad) : '', addrParts: ad ?? undefined, payer: v('payer'), member: v('mem') });
    for (const [side, dataUrl] of Object.entries(S.card)) await api('POST', '/api/portal/card', { side, dataUrl });
    S.card = {}; await load(); render(); toast('Saved');
  },
  pPw: async () => { if ($('#pp_new').value !== $('#pp_new2').value) { showErrors($('#pperr'), ['Passwords do not match'], 'Not changed'); return; } try { await api('POST', '/api/portal/password', { current: $('#pp_cur').value, next: $('#pp_new').value }); } catch (e) { showErrors($('#pperr'), [e.message], 'Not changed'); return; } toast('Password changed'); render(); },
};
async function submit(form) {
  const v = (k) => ($('#' + k)?.value || '').trim(); S.err = ''; S.msg = '';
  try {
    if (form === 'login') { await api('POST', '/api/portal/login', { email: v('pl_email'), password: $('#pl_pw').value }); await load(); S.view = 'home'; }
    else if (form === 'activate') { if ($('#pa_pw').value !== $('#pa_pw2').value) throw new Error('Passwords do not match.'); await api('POST', '/api/portal/activate', { code: v('pa_code').replace(/[^A-Za-z0-9]/g, ''), dob: v('pa_dob'), email: v('pa_email'), password: $('#pa_pw').value }); await load(); S.view = 'home'; }
    else if (form === 'newreq') { await api('POST', '/api/portal/request', { name: v('pn_name'), dob: v('pn_dob'), phone: v('pn_phone'), email: v('pn_email'), payer: v('pn_payer'), mode: v('pn_mode'), reason: v('pn_reason') }); S.stage = 'login'; S.msg = 'Thank you. Our front desk will call you within one business day.'; }
  } catch (e) { S.err = e.message; }
  render();
}
let busy = false;
async function run(fn) { if (busy) return; busy = true; try { await fn(); } catch (e) { if (e?.status !== 401) toast(e?.message || 'Something went wrong'); } finally { busy = false; } }
document.addEventListener('click', (e) => { const el = e.target.closest('[data-a]'); if (!el || el.disabled) return; const f = A[el.dataset.a]; if (f) { e.preventDefault(); run(() => f(el)); } });
document.addEventListener('submit', (e) => { const f = e.target.dataset.form; if (!f) return; e.preventDefault(); run(() => submit(f)); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeM(); });
$('#ov').addEventListener('click', (e) => { if (e.target.id === 'ov') closeM(); });
document.addEventListener('change', (e) => run(async () => {
  const t = e.target;
  if (t.dataset.aq !== undefined) { assessScore(); return; }
  if (t.dataset.pb) {
    const k = t.dataset.pb; S.pb[k] = t.value;
    if (k === 'type') { const m = S.me; S.pb = { type: t.value }; const provs = m.clinicians.filter((c) => (apptRef(t.value)[1] === 'THER' || t.value === 'Therapy intake' ? c.role === 'THER' : ['MD', 'NP'].includes(c.role))); const mine = provs.find((c) => c.id === m.patient.prescriber || c.id === m.patient.therapist); S.pb.prov = mine ? mine.id : 'any'; S.avail = null; }
    if (k === 'mode' || k === 'prov' || k === 'type') { delete S.pb.date; delete S.pb.time; if (S.pb.mode) { await loadAvail(); return; } }
    if (k === 'date') delete S.pb.time;
    render(); return;
  }
  if (t.dataset.card && t.files?.[0]) { try { S.card[t.dataset.card] = await shrinkImg(t.files[0]); toast('Card image ready — select Save changes'); render(); } catch { toast('Could not read that image'); } }
}));

/* idle sign-out after the portal timeout (the server enforces it too) */
let lastAct = Date.now();
['pointerdown', 'keydown'].forEach((ev) => document.addEventListener(ev, () => { lastAct = Date.now(); }, { passive: true, capture: true }));
setInterval(() => { if (S.me && S.cfg && Date.now() - lastAct > S.cfg.idleMinutes * 60_000) { A.logout().then(() => { S.msg = ''; S.err = `You were signed out after ${S.cfg.idleMinutes} minutes of inactivity.`; render(); }); } }, 15_000);

(async () => {
  try { S.cfg = await api('GET', '/api/portal/config'); initAddressLookup('/api/portal/address/suggest', !!S.cfg.addressLookup); } catch (e) { $('#portal').innerHTML = `<div class="auth" style="position:static;min-height:100vh"><div class="authcard">${LOGO_F}<p>${esc(e.message)}</p></div></div>`; return; }
  try { await load(); } catch { S.me = null; S.err = ''; }
  render();
})();
export { copyText, APPT };
