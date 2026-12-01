/* Medications tab (allergies, medication list, prescriptions), e-prescribing through DoseSpot,
   and the e-Prescribing settings and EPCS approvals for administrators. */
import * as D from '/shared/drugs.js';
import { faxrx } from './faxrx.js';

export function meds(h) {
  const { $, $$, esc, tag, INP, SEL, TXT, V, api, modal, closeModal, toast, ask, render, fmtD, fmtTS, S, R, me, isAdmin, canChart, refreshChart, curP, icdName } = h;
  const OTHER = '__other';
  /** A dropdown with an "Other…" choice that reveals a text box (values outside the list keep working). */
  const selOther = (n, list, v, label, otherLabel = 'Other…') => {
    const opts = list.map((x) => (Array.isArray(x) ? x : [x, x]));
    const cur = v ? (opts.some(([k]) => k === v) ? v : OTHER) : '';
    return `<label>${esc(label)}<select name="${n}" data-other="${n}_o">${[['', '—'], ...opts, [OTHER, otherLabel]].map(([k, l]) => `<option value="${esc(k)}" ${k === cur ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>
      <input name="${n}_o" value="${cur === OTHER ? esc(v) : ''}" maxlength="120" placeholder="Type it" ${cur === OTHER ? '' : 'hidden'} style="margin-top:4px"></label>`;
  };
  const valOther = (n) => (V(n) === OTHER ? V(n + '_o') : V(n));
  document.addEventListener('change', (e) => { const o = e.target.dataset?.other; if (o) { const box = $(`[name="${o}"]`); if (box) { box.hidden = e.target.value !== OTHER; if (!box.hidden) box.focus(); } } });
  const KIND = [['drug', 'Drug'], ['food', 'Food'], ['environment', 'Environment (latex, tape…)'], ['other', 'Other']];
  const SEV = [['unknown', 'Unknown'], ['mild', 'Mild'], ['moderate', 'Moderate'], ['severe', 'Severe']];
  const sevTag = (s) => (s === 'severe' ? tag('Severe', 'r') : s === 'moderate' ? tag('Moderate', 'y') : s === 'mild' ? tag('Mild', '') : '');
  const rxChannel = (m) => ((S.md?.prescriptions || []).find((r) => r.id === m.prescriptionId) || {}).channel;
  const srcTag = (m) => (m.source === 'prescribed' ? ({ fax: tag('Faxed Rx', 'b'), paper: tag('Printed Rx', 'b') }[rxChannel(m)] || tag('e-Rx', 'b')) : m.source === 'admission' ? tag('From admission', '') : m.source === 'referral' ? tag('From referral', '') : '');
  const ctl = (s) => (s ? tag('C-' + s, 'r') : '');
  const isRx = () => ['MD', 'NP'].includes(me()?.role);

  async function load(pid) { const [r] = await Promise.all([api('GET', `/api/patients/${pid}/meds`), S.faxS ? null : FX.loadStatus()]); S.md = { pid, ...r }; }
  const keep = (pid, r) => { S.md = { pid, erx: S.md?.erx, ...r }; };
  const use = async (pid, p) => { keep(pid, await p); await refreshChart(pid); };

  function tab(p) {
    if (S.md?.pid !== p.id) { setTimeout(async () => { await load(p.id); if (R.tab === 'meds' && R.pid === p.id) render(); }); return '<div class="card empty">Loading medications…</div>'; }
    const M = S.md, E = M.erx || {}, edit = canChart() && p.status !== 'Discharged';
    const act = M.meds.filter((m) => m.status === 'active'), old = M.meds.filter((m) => m.status !== 'active');
    const allAct = M.allergies.filter((a) => a.status === 'active'), allOld = M.allergies.filter((a) => a.status !== 'active');
    const head = `<div class="top" style="margin-bottom:12px"><div class="sub" style="max-width:620px">${M.reviewed ? `Reviewed with the patient ${fmtTS(M.reviewed.at)} by ${esc(M.reviewed.by || '')}.` : 'Not yet reviewed with the patient in the EHR.'}
      ${E.enabled ? (E.practice ? ' ' + tag('Practice e-prescribing', 'y') : '') : ' e-Prescribing is not turned on.'}</div>
      <div class="acts">${edit ? `<button class="btn" data-act="mdReviewed">Reviewed with patient</button>` : ''}
      ${E.canPrescribe && M.dosespot.patientId ? '<button class="btn" data-act="mdSync">Update from DoseSpot</button>' : ''}
      ${E.canPrescribe ? '<button class="btn" data-act="mdInbox">DoseSpot inbox</button>' : ''}
      ${edit && M.medList && p.status !== 'Discharged' ? '<button class="btn" data-act="fxNew">Write a prescription</button>' : ''}
      ${E.canPrescribe && p.status !== 'Discharged' ? '<button class="btn p" data-act="mdPrescribe">Prescribe</button>' : E.enabled && isRx() && !E.canPrescribe ? '<span class="sub">Your DoseSpot account is not linked yet.</span>' : ''}</div></div>`;
    const legacy = M.legacy ? `<div class="msg y"><b>Allergies and medications were recorded as notes at admission.</b> Start the lists from them, then check each entry.
      <div style="margin-top:6px"><b>Allergies:</b> ${esc(M.legacy.allergy || '—')}<br><b>Medications:</b> <span style="white-space:pre-wrap">${esc(M.legacy.meds || '—')}</span></div>
      ${edit ? '<div class="acts" style="margin-top:8px"><button class="btn sm p" data-act="mdStart">Start the lists from these notes</button></div>' : ''}</div>` : '';
    const allergyRows = (L) => L.map((a) => `<tr><td><b>${a.status === 'error' ? '<s>' : ''}${esc(a.allergen)}${a.status === 'error' ? '</s>' : ''}</b>${a.note ? `<div class="sub">${esc(a.note)}</div>` : ''}</td><td>${esc((KIND.find((k) => k[0] === a.kind) || [])[1] || a.kind)}</td><td>${esc(a.reaction || '—')}</td><td>${sevTag(a.severity) || '<span class="sub">unknown</span>'}</td>
      <td>${a.status === 'active' ? '' : tag(a.status === 'error' ? 'Entered in error' : 'Inactive', '')} ${a.source !== 'entered' ? tag('From ' + a.source, '') : ''}</td><td class="num nw">${edit && a.status !== 'error' ? `<button class="btn sm" data-act="mdAlEdit" data-id="${esc(a.id)}">Edit</button>` : ''}</td></tr>`).join('');
    const allergies = `<div class="card flush"><div class="top" style="padding:14px 18px 0;margin:0"><h2 style="margin:0">Allergies ${allAct.length ? `<span class="sub">${allAct.length} active</span>` : M.nka ? tag('No known allergies', 'g') : M.medList ? tag('Not recorded', 'y') : ''}</h2>
      <div class="acts">${edit && !allAct.length && M.medList ? `<button class="btn sm" data-act="mdNka" data-on="${M.nka ? '0' : '1'}">${M.nka ? 'Clear "no known allergies"' : 'No known allergies'}</button>` : ''}${edit && M.medList ? '<button class="btn sm p" data-act="mdAlAdd">Add allergy</button>' : ''}</div></div>
      ${allAct.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Allergen</th><th>Type</th><th>Reaction</th><th>Severity</th><th></th><th></th></tr></thead><tbody>${allergyRows(allAct)}</tbody></table></div>` : `<p class="sub" style="padding:0 18px 12px">${M.nka ? 'The patient confirmed no known allergies.' : 'No allergies listed.'}</p>`}
      ${allOld.length ? `<details style="padding:0 18px 12px"><summary class="sub" style="cursor:pointer">Inactive and entered in error (${allOld.length})</summary><table class="stack"><tbody>${allergyRows(allOld)}</tbody></table></details>` : ''}</div>`;
    const medRows = (L) => L.map((m) => `<tr><td><b>${m.status === 'error' ? '<s>' : ''}${esc([m.name, m.strength].filter(Boolean).join(' '))}${m.status === 'error' ? '</s>' : ''}</b> ${ctl(m.schedule)} ${srcTag(m)}<div class="sub">${esc([m.form, m.route].filter(Boolean).join(' · '))}</div></td>
      <td>${esc(m.directions || '—')}${m.prn ? ' ' + tag('PRN', '') : ''}${m.indication ? `<div class="sub">for ${esc(m.indication)}</div>` : ''}</td><td>${esc(m.prescriber || '—')}</td><td class="nw">${m.start ? fmtD(m.start) : '—'}${m.end ? ` – ${fmtD(m.end)}` : ''}</td>
      <td>${m.status === 'active' ? '' : `${tag(m.status === 'error' ? 'Entered in error' : 'Discontinued', '')}<div class="sub">${esc(m.stopReason)}</div>`}</td>
      <td class="num nw">${edit && m.status === 'active' ? `<button class="btn sm" data-act="mdMedEdit" data-id="${esc(m.id)}">Edit</button><button class="btn sm" data-act="mdMedStop" data-id="${esc(m.id)}">Stop</button>` : ''}</td></tr>`).join('');
    const medsCard = `<div class="card flush"><div class="top" style="padding:14px 18px 0;margin:0"><h2 style="margin:0">Medications <span class="sub">${act.length} active</span></h2>${edit && M.medList ? '<div class="acts"><button class="btn sm p" data-act="mdMedAdd">Add medication</button></div>' : ''}</div>
      ${act.length ? `<div class="scroll"><table class="stack"><thead><tr><th>Medication</th><th>Directions</th><th>Prescriber</th><th>Dates</th><th></th><th></th></tr></thead><tbody>${medRows(act)}</tbody></table></div>` : '<p class="sub" style="padding:0 18px 12px">No active medications listed.</p>'}
      ${old.length ? `<details style="padding:0 18px 12px"><summary class="sub" style="cursor:pointer">Discontinued and entered in error (${old.length})</summary><table class="stack"><tbody>${medRows(old)}</tbody></table></details>` : ''}</div>`;
    const sub = [M.prescriptions.some((r) => r.channel === 'dosespot') && `DoseSpot${M.dosespot.syncedAt ? ' updated ' + fmtTS(M.dosespot.syncedAt) : ''}`, M.prescriptions.some((r) => r.channel === 'fax') && 'faxed', M.prescriptions.some((r) => r.channel === 'paper') && 'printed'].filter(Boolean).join(' · ');
    const rx = M.prescriptions.length ? `<div class="card flush"><h2>Prescriptions <span class="sub">${esc(sub)}</span></h2><div class="scroll"><table class="stack"><thead><tr><th>Written</th><th>Medication</th><th>Quantity</th><th>Pharmacy</th><th>Status</th><th>Texas PMP</th><th></th></tr></thead><tbody>${M.prescriptions.map((r) => `<tr>
      <td class="nw">${r.writtenAt ? fmtTS(r.writtenAt) : r.fax ? `<span class="sub">not signed</span>` : '—'}<div class="sub">${esc(r.prescriber)}</div></td><td><b>${esc([r.drug, r.strength, r.form].filter(Boolean).join(' '))}</b> ${ctl(r.schedule)} ${r.channel === 'fax' ? tag('Fax', '') : r.channel === 'paper' ? tag('Paper', '') : ''}<div class="sub">${esc(r.directions)}</div></td>
      <td>${esc([r.quantity, r.unit].filter(Boolean).join(' '))}${r.refills ? `<div class="sub">${esc(r.refills)} refill${r.refills === '1' ? '' : 's'}</div>` : ''}${r.daysSupply ? `<div class="sub">${r.daysSupply} days</div>` : ''}</td>
      <td>${esc(r.pharmacy || '—')}${r.fax ? `<div class="sub">fax ${esc(D.fmtPhone(r.fax.to))}</div>` : ''}</td><td>${r.fax ? FX.statusCell(r) : esc(r.status || '—')}</td>
      <td>${r.schedule ? (r.pmp ? `${tag('Checked', 'g')}<div class="sub">${fmtTS(r.pmp.at)} · ${esc(r.pmp.by || '')}</div>` : isRx() ? `<button class="btn sm" data-act="mdPmp" data-id="${esc(r.id)}">Record check</button>` : tag('Not recorded', 'y')) : '<span class="sub">—</span>'}</td>
      <td class="num nw">${r.fax ? FX.actionsCell(r) : ''}</td></tr>`).join('')}</tbody></table></div></div>` : '';
    const alerts = M.alerts?.length ? `<div class="msg r"><b>Check these medications:</b><ul>${M.alerts.map((a) => `<li>${esc(a.text)}</li>`).join('')}</ul></div>` : '';
    setTimeout(() => FX.watch(p.id));
    return head + legacy + alerts + allergies + medsCard + rx;
  }

  /* ---------------------------------------------------------------- forms */
  const alForm = (a) => {
    const rx = String(a?.reaction || '').split(/,\s*/).filter(Boolean), known = rx.filter((x) => D.REACTIONS.includes(x)), other = rx.filter((x) => !D.REACTIONS.includes(x)).join(', ');
    modal(`<h2>${a?.id ? 'Edit allergy' : 'Add allergy'}</h2>
    <div class="fr"><label style="position:relative">Allergen *<input name="al_name" value="${esc(a?.allergen || '')}" maxlength="200" autocomplete="off" placeholder="Type to search: penicillin, sulfa, latex, tape…"><input type="hidden" name="al_code" value="${esc(a?.code || '')}"><div id="alres" class="pick" hidden></div></label>${SEL('al_kind', KIND, a?.kind || 'drug', 'Type')}</div>
    <fieldset class="ckgrid"><legend>Reaction</legend>${D.REACTIONS.map((r) => `<label class="ck"><input type="checkbox" name="al_rx" value="${esc(r)}" ${known.includes(r) ? 'checked' : ''}> ${esc(r)}</label>`).join('')}${INP('al_reac', other, 'Other reaction', 'text', 'maxlength="120"')}</fieldset>
    <div class="fr">${SEL('al_sev', SEV, a?.severity || 'unknown', 'Severity')}${INP('al_onset', a?.onset || '', 'Onset', 'text', 'maxlength="60" placeholder="e.g. childhood, 2019"')}${a?.id ? SEL('al_status', [['active', 'Active'], ['inactive', 'Inactive (no longer applies)'], ['error', 'Entered in error']], a.status, 'Status') : ''}</div>
    ${INP('al_note', a?.note || '', a?.id ? 'Note (required for entered in error)' : 'Note', 'text', 'maxlength="500"')}
    <div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="mdAlSave" data-id="${esc(a?.id || '')}">Save</button></div>`);
  };
  const prescribers = () => (h.users() || []).filter((u) => ['MD', 'NP'].includes(u.role) && u.active !== false).map((u) => [u.name, `${u.name}${u.cred ? ', ' + u.cred : ''}`]);
  const medForm = (m) => {
    S.mdPick = null;
    const p = curP(), dx = (p?.dx || []).map((c) => [`${c} ${icdName(c)}`.trim(), `${c} ${icdName(c)}`.trim()]);
    modal(`<h2>${m?.id ? 'Edit medication' : 'Add medication'}</h2><p class="sub">${m?.prescriptionId ? 'Prescribed through DoseSpot: the medication itself is changed there; here you can update the details the chart shows.' : 'A medication the patient takes (reported by the patient, another prescriber or the pharmacy). To write a new prescription, use Prescribe.'}</p>
    <label style="position:relative">Medication *<input name="mm_name" value="${esc(m?.name || '')}" maxlength="200" autocomplete="off" placeholder="Type to search: metformin, Keflex, silver sulfadiazine…" ${m?.prescriptionId ? 'readonly' : ''}><input type="hidden" name="mm_rxcui" value="${esc(m?.rxcui || '')}"><div id="mmres" class="pick" hidden></div></label>
    <div id="mmstr" class="chips" hidden></div>
    <div class="fr">${INP('mm_str', m?.strength || '', 'Strength', 'text', 'maxlength="60" placeholder="500 mg"')}${selOther('mm_form', D.FORMS, m?.form || '', 'Form')}${selOther('mm_route', D.ROUTES, m?.route || '', 'Route')}</div>
    <div class="fr">${INP('mm_dir', m?.directions || '', 'Directions', 'text', 'maxlength="500" placeholder="1 tablet twice daily with meals"')}<label class="ck" style="align-self:end"><input type="checkbox" name="mm_prn" ${m?.prn ? 'checked' : ''}> As needed (PRN)</label></div>
    <div class="chips" aria-label="Add a frequency">${D.FREQ.map((f) => `<button type="button" class="chipbtn" data-act="mdFreq" data-f="${esc(f)}">${esc(f)}</button>`).join('')}</div>
    <div class="fr">${selOther('mm_ind', dx, m?.indication || '', 'Reason / indication', 'Other reason…')}${selOther('mm_pres', prescribers(), m?.prescriber || '', 'Prescriber', 'Outside prescriber…')}${INP('mm_start', m?.start || '', 'Started', 'date')}</div>
    ${INP('mm_note', m?.note || '', 'Note', 'text', 'maxlength="500"')}
    <div id="mmwarn"></div>
    <div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="mdMedSave" data-id="${esc(m?.id || '')}">Save</button></div>`);
  };
  const FX = faxrx(h, { selOther, valOther, use: (pid, pr) => use(pid, pr), keep: (pid, r) => keep(pid, r), prescribers });
  const medBody = () => ({ name: V('mm_name'), strength: V('mm_str'), form: valOther('mm_form'), route: valOther('mm_route'), directions: V('mm_dir'), prn: !!$('[name="mm_prn"]')?.checked, indication: valOther('mm_ind'), prescriber: valOther('mm_pres'), start: V('mm_start'), note: V('mm_note'), rxcui: V('mm_rxcui') });

  // search-as-you-type for drugs and allergens
  let tq = null, seq = 0;
  const pickList = (box, items, render1) => { box.innerHTML = items.length ? items.map(render1).join('') : ''; box.hidden = !items.length; };
  document.addEventListener('input', (e) => {
    const n = e.target.name;
    if (n === 'mm_name') {
      const box = $('#mmres'), q = e.target.value.trim(); $('[name="mm_rxcui"]').value = ''; S.mdPick = null; $('#mmstr').hidden = true;
      clearTimeout(tq); const my = ++seq;
      if (q.length < 2) { box.hidden = true; return; }
      tq = setTimeout(async () => {
        const r = await api('GET', '/api/drugs/search?q=' + encodeURIComponent(q)).catch(() => ({ drugs: [], offline: true }));
        if (my !== seq || !$('#mmres')) return;
        S.mdDrugs = r.drugs;
        if (r.offline) { box.innerHTML = '<div class="sub" style="padding:8px">The drug list can\'t be reached right now. Type the name; it will be saved as typed.</div>'; box.hidden = false; return; }
        pickList(box, r.drugs, (d, i) => `<button type="button" class="pickitem" data-act="mdDrug" data-i="${i}"><b>${esc(d.name)}</b> <span class="sub">${esc(d.route || '')}${d.strengths.length ? ` · ${d.strengths.length} strength${d.strengths.length === 1 ? '' : 's'}` : ''}</span></button>`);
      }, 250);
    }
    if (n === 'al_name') {
      const box = $('#alres'), q = e.target.value.trim(); $('[name="al_code"]').value = '';
      clearTimeout(tq); const my = ++seq;
      if (q.length < 2) { box.hidden = true; return; }
      tq = setTimeout(async () => {
        const r = await api('GET', '/api/drugs/allergens?q=' + encodeURIComponent(q)).catch(() => ({ allergens: D.allergenSuggestions(q) }));
        if (my !== seq || !$('#alres')) return;
        S.mdAllergens = r.allergens;
        pickList(box, r.allergens, (a, i) => `<button type="button" class="pickitem" data-act="mdAllergen" data-i="${i}"><b>${esc(a.name)}</b> <span class="sub">${esc(a.group)}</span></button>`);
      }, 250);
    }
  });
  document.addEventListener('click', (e) => { if (!e.target.closest?.('.pick') && !e.target.closest?.('input[name="mm_name"],input[name="al_name"]')) $$('.pick').forEach((b) => { b.hidden = true; }); });
  const setOther = (n, v) => { const sel = $(`[name="${n}"]`); if (!sel) return; const has = [...sel.options].some((o) => o.value === v); sel.value = v ? (has ? v : OTHER) : ''; const box = $(`[name="${n}_o"]`); box.hidden = sel.value !== OTHER; box.value = has ? '' : v; };

  /* ---------------------------------------------------------------- prescribing window */
  function erxWindow(url, practice, allergiesSent) {
    const M = S.md, al = M.allergies.filter((a) => a.status === 'active'), act = M.meds.filter((m) => m.status === 'active');
    modal(`<div class="erx-win"><div class="top" style="margin:0 0 8px"><h2 style="margin:0">Prescribe${practice ? ' ' + tag('Practice: nothing is sent to a pharmacy', 'y') : ''}</h2><button class="btn p" data-act="mdErxDone">Done: update the chart</button></div>
      ${allergiesSent ? '' : '<div class="msg y">The allergies could not be sent to DoseSpot. Enter them in DoseSpot before prescribing so it can check for allergic reactions.</div>'}
      <div class="erx-grid"><aside class="erx-side"><h3>Allergies</h3>${al.length ? `<ul>${al.map((a) => `<li><b>${esc(a.allergen)}</b>${a.reaction ? ' · ' + esc(a.reaction) : ''} ${sevTag(a.severity)}</li>`).join('')}</ul>` : `<p class="sub">${M.nka ? 'No known allergies' : 'None listed'}</p>`}
      <h3>Active medications</h3>${act.length ? `<ul>${act.map((m) => `<li>${esc([m.name, m.strength].filter(Boolean).join(' '))}${m.directions ? `<div class="sub">${esc(m.directions)}</div>` : ''}</li>`).join('')}</ul>` : '<p class="sub">None listed</p>'}</aside>
      <iframe class="erx-frame" title="DoseSpot prescribing" src="${esc(url)}" referrerpolicy="no-referrer"></iframe></div></div>`);
  }

  /* ---------------------------------------------------------------- settings (administrators) */
  const MODE_L = { off: 'Off', practice: 'Practice (training; nothing is sent)', staging: 'DoseSpot test system', production: 'DoseSpot (live)' };
  const EPCS_L = { none: ['Not set up', ''], pending: ['Waiting for approval', 'y'], approved: ['Approved', 'g'], revoked: ['Ended', 'r'] };
  function settingsCard() { return erxCard() + FX.settingsCard(); }
  function erxCard() {
    if (!isAdmin() || !S.erxAdmin) return '';
    const A = S.erxAdmin, s = A.settings, today = new Date().toISOString().slice(0, 10), soon = new Date(Date.now() + 60 * 864e5).toISOString().slice(0, 10);
    const dea = (p) => (p.dea_number ? `${esc(p.dea_number.slice(0, 2))}•••••${esc(p.dea_number.slice(-2))}<div class="sub">${p.dea_expires ? (p.dea_expires < today ? tag('Expired ' + fmtD(p.dea_expires), 'r') : p.dea_expires < soon ? tag('Expires ' + fmtD(p.dea_expires), 'y') : 'expires ' + fmtD(p.dea_expires)) : 'no expiry date'}</div>` : '<span class="sub">none</span>');
    return `<div class="card" style="margin-top:16px"><div class="top" style="margin:0"><h2 style="margin:0">e-Prescribing (DoseSpot)</h2><button class="btn sm" data-act="mdSetEdit">Connection</button></div>
      <p class="sub">${esc(MODE_L[s.mode])}${s.clinicId ? ' · clinic ' + esc(s.clinicId) : ''}${s.updatedAt ? ` · changed ${fmtTS(s.updatedAt)} by ${esc(s.updatedBy || '')}` : ''}. Prescribers open DoseSpot from the patient's Medications tab. <a href="/help.html#erx" target="_blank" rel="noopener">Set-up guide</a></p>
      <div class="scroll"><table class="stack"><thead><tr><th>Prescriber</th><th>DoseSpot ID</th><th>DEA</th><th>Identity proofing</th><th>Controlled substances (EPCS)</th><th></th></tr></thead><tbody>${A.prescribers.map((p) => {
        const e = EPCS_L[p.epcs_status] || EPCS_L.none, mine = p.id === me()?.id;
        return `<tr><td><b>${esc(p.name)}</b> <span class="sub">${esc(p.role)}${p.active ? '' : ' · inactive'}</span></td><td>${p.dosespot_user_id ? esc(p.dosespot_user_id) : '<span class="sub">not linked</span>'}</td><td>${dea(p)}</td><td>${p.idp_done_on ? fmtD(p.idp_done_on) : '<span class="sub">not done</span>'}</td>
        <td>${tag(e[0], e[1])}${p.epcs_status === 'pending' ? `<div class="sub">${p.approvals.length} of 2 approvals${p.approvals.map((a) => ` · ${esc(a.by)}${a.registrant ? ' (DEA)' : ''}`).join('')}</div>` : ''}${p.log.length ? `<details class="sub"><summary>History</summary>${p.log.map((l) => `${fmtTS(l.at)} · ${esc(l.action)} · ${esc(l.by_name)}${l.by_registrant ? ' (DEA)' : ''}${l.note ? ' · ' + esc(l.note) : ''}`).join('<br>')}</details>` : ''}</td>
        <td class="nw"><button class="btn sm" data-act="mdPrEdit" data-id="${esc(p.id)}">Edit</button>${['none', 'revoked'].includes(p.epcs_status) && !mine ? `<button class="btn sm" data-act="mdEpcs" data-id="${esc(p.id)}" data-a="request">Request EPCS</button>` : ''}${p.epcs_status === 'pending' && !mine ? `<button class="btn sm p" data-act="mdEpcs" data-id="${esc(p.id)}" data-a="approve">Approve</button>` : ''}${['pending', 'approved'].includes(p.epcs_status) ? `<button class="btn sm d" data-act="mdEpcs" data-id="${esc(p.id)}" data-a="revoke">End</button>` : ''}</td></tr>`;
      }).join('') || '<tr><td colspan="6" class="sub">No physicians or nurse practitioners yet.</td></tr>'}</tbody></table></div></div>`;
  }
  function pendingCard() {
    const L = S.epcsPending || [];
    if (!L.length) return '';
    return `<div class="msg y"><b>Controlled-substance prescribing waiting for your approval</b><ul>${L.map((p) => `<li>${esc(p.name)}${p.cred ? ', ' + esc(p.cred) : ''} · ${p.approvals.length} of 2 approvals ${p.approvals.map((a) => '(' + esc(a.by) + ')').join(' ')} <button class="btn sm p" data-act="mdEpcs" data-id="${esc(p.id)}" data-a="approve">Review and approve</button></li>`).join('')}</ul></div>`;
  }
  const reloadAdmin = async () => { if (isAdmin()) S.erxAdmin = await api('GET', '/api/admin/erx'); S.epcsPending = await api('GET', '/api/erx/epcs/pending').catch(() => []); await FX.reloadAdmin().catch(() => {}); };

  const actions = {
    ...FX.actions,
    mdStart: () => ask('Create the allergy and medication lists from the admission notes? Each line becomes an entry to check and complete (type, reaction, severity, strength, directions).', async () => { closeModal(); await use(R.pid, api('POST', `/api/patients/${R.pid}/meds/start`)); render(); toast('Lists started. Check each entry.'); }, 'Start lists'),
    mdReviewed: () => modal(`<h2>Reviewed with the patient</h2><p class="sub">Records that the allergies and medications were reviewed with the patient or caregiver today (medication reconciliation).</p>${INP('md_rnote', '', 'Note (optional)', 'text', 'maxlength="300" placeholder="e.g. reviewed bottles with daughter"')}<div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="mdReviewedGo">Save</button></div>`),
    mdReviewedGo: async () => { await use(R.pid, api('POST', `/api/patients/${R.pid}/meds/reviewed`, { note: V('md_rnote') })); closeModal(); render(); toast('Review recorded'); },
    mdNka: async (t) => { await use(R.pid, api('POST', `/api/patients/${R.pid}/nka`, { nka: t.dataset.on === '1' })); render(); },
    mdAlAdd: () => alForm(null),
    mdAlEdit: (t) => alForm(S.md.allergies.find((a) => a.id === t.dataset.id)),
    mdAlSave: async (t) => {
      const reaction = [...$$('[name="al_rx"]:checked').map((x) => x.value), ...V('al_reac').split(/,\s*/).filter(Boolean)].join(', ');
      const b = { allergen: V('al_name'), kind: V('al_kind'), code: V('al_code'), reaction, severity: V('al_sev'), onset: V('al_onset'), note: V('al_note') };
      if (!b.allergen) { toast('Enter the allergen'); return; }
      const id = t.dataset.id;
      if (id) { const a = S.md.allergies.find((x) => x.id === id); if (V('al_status') === 'error' && !b.note) { toast('Add a note saying why it was entered in error'); return; } await use(R.pid, api('PUT', '/api/allergies/' + id, { ...b, status: V('al_status'), updatedAt: a.updatedAt })); }
      else await use(R.pid, api('POST', `/api/patients/${R.pid}/allergies`, b));
      closeModal(); render(); toast('Allergy saved');
    },
    mdMedAdd: () => medForm(null),
    mdDrug: (t) => {
      const d = S.mdDrugs[+t.dataset.i]; S.mdPick = d;
      $('[name="mm_name"]').value = d.name; $('#mmres').hidden = true; setOther('mm_route', d.route);
      const box = $('#mmstr');
      if (d.strengths.length === 1) actions.mdStrength({ dataset: { i: '0' } });
      box.innerHTML = d.strengths.length ? `<span class="sub">Strength:</span> ${d.strengths.map((x, i) => `<button type="button" class="chipbtn" data-act="mdStrength" data-i="${i}">${esc(x.label)}</button>`).join('')}` : ''; box.hidden = !d.strengths.length;
    },
    mdStrength: (t) => { const x = S.mdPick.strengths[+t.dataset.i]; $('[name="mm_str"]').value = x.strength; $('[name="mm_rxcui"]').value = x.rxcui; if (x.form) setOther('mm_form', x.form); $$('#mmstr .chipbtn').forEach((b, i) => b.classList.toggle('on', i === +t.dataset.i)); },
    mdFreq: (t) => { const f = t.dataset.f, el = $('[name="mm_dir"]'); if (f === 'as needed') { $('[name="mm_prn"]').checked = true; } el.value = (el.value.trim() + ' ' + f).trim(); el.focus(); },
    mdAllergen: (t) => { const a = S.mdAllergens[+t.dataset.i]; $('[name="al_name"]').value = a.name; $('[name="al_code"]').value = a.code; $('[name="al_kind"]').value = a.kind; $('#alres').hidden = true; },
    mdMedEdit: (t) => medForm(S.md.meds.find((m) => m.id === t.dataset.id)),
    mdMedSave: async (t) => {
      const b = medBody(); if (!b.name) { toast('Enter the medication'); return; }
      const id = t.dataset.id;
      if (!t.dataset.force) { // allergy conflicts and duplicates: warn once, then allow
        const w = [...D.allergyConflicts(S.md.allergies, b).map((c) => `The patient is allergic to <b>${esc(c.allergen)}</b> (${esc(c.why)}).`), ...D.duplicates(S.md.meds, { ...b, id }).map((d) => `<b>${esc(d.name)}</b> is already on the list; this may be the same drug.`)];
        if (w.length) { $('#mmwarn').innerHTML = `<div class="msg r"><ul>${w.map((x) => `<li>${x}</li>`).join('')}</ul>Check before saving. Select <b>Save anyway</b> to add it.</div>`; t.dataset.force = '1'; t.textContent = 'Save anyway'; return; }
      }
      if (id) await use(R.pid, api('PUT', '/api/medications/' + id, { ...b, updatedAt: S.md.meds.find((m) => m.id === id).updatedAt }));
      else await use(R.pid, api('POST', `/api/patients/${R.pid}/medications`, b));
      closeModal(); render(); toast('Medication saved');
    },
    mdMedStop: (t) => { const m = S.md.meds.find((x) => x.id === t.dataset.id); modal(`<h2>Stop ${esc(m.name)}</h2>${m.prescriptionId ? '<div class="msg y">This only updates the chart. To cancel the prescription at the pharmacy, cancel it in DoseSpot.</div>' : ''}
      ${SEL('ms_kind', [['discontinued', 'Discontinued'], ['error', 'Entered in error']], 'discontinued', 'What happened')}<div class="fr">${INP('ms_date', new Date().toISOString().slice(0, 10), 'Stopped on', 'date')}${INP('ms_reason', '', 'Reason *', 'text', 'maxlength="300" placeholder="e.g. course completed, side effects, duplicate"')}</div>
      <div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="mdMedStopGo" data-id="${esc(m.id)}">Save</button></div>`); },
    mdMedStopGo: async (t) => { const reason = V('ms_reason'); if (!reason) { toast('Enter the reason'); return; } await use(R.pid, api('POST', `/api/medications/${t.dataset.id}/stop`, { status: V('ms_kind'), date: V('ms_date'), reason })); closeModal(); render(); },
    mdPrescribe: async () => { const r = await api('POST', `/api/patients/${R.pid}/erx/launch`); erxWindow(r.url, r.practice, r.allergiesSent); },
    mdErxDone: async () => { $('#mbody').innerHTML = '<h2>Updating the chart…</h2>'; try { const r = await api('POST', `/api/patients/${R.pid}/erx/sync`); keep(R.pid, r); await refreshChart(R.pid); closeModal(); render(); toast(r.added ? `${r.added} new prescription${r.added === 1 ? '' : 's'} added to the chart` : 'Chart is up to date'); } catch (e) { closeModal(); throw e; } },
    mdSync: async () => { const r = await api('POST', `/api/patients/${R.pid}/erx/sync`); keep(R.pid, r); await refreshChart(R.pid); render(); toast(r.added ? `${r.added} new prescription${r.added === 1 ? '' : 's'}` : 'Up to date'); },
    mdInbox: async () => { const r = await api('POST', '/api/erx/inbox'); modal(`<div class="erx-win"><div class="top" style="margin:0 0 8px"><h2 style="margin:0">DoseSpot inbox</h2><button class="btn" data-act="closeModal">Close</button></div><iframe class="erx-frame" style="width:100%" title="DoseSpot notifications" src="${esc(r.url)}" referrerpolicy="no-referrer"></iframe></div>`); },
    mdPmp: (t) => modal(`<h2>Texas PMP check</h2><p class="sub">Texas requires checking the Prescription Monitoring Program (PMP AWARxE) before prescribing opioids, benzodiazepines, barbiturates or carisoprodol. Record that you checked it for this prescription.</p>${INP('pm_note', '', 'Note (optional)', 'text', 'maxlength="300" placeholder="e.g. no other active controlled prescriptions"')}<div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="mdPmpGo" data-id="${esc(t.dataset.id)}">I checked the PMP</button></div>`),
    mdPmpGo: async (t) => { await use(R.pid, api('POST', `/api/prescriptions/${t.dataset.id}/pmp`, { note: V('pm_note') })); closeModal(); render(); toast('PMP check recorded'); },
    // settings
    mdSetEdit: () => { const A = S.erxAdmin, s = A.settings; modal(`<h2>e-Prescribing connection</h2><p class="sub">DoseSpot gives you the clinic ID, clinic key, subscription key and the ID of the API user when the account is set up. Keys are stored encrypted and never shown again; leave a key blank to keep the saved one. ${A.environment === 'production' ? 'This is the live site: only DoseSpot live can be used here.' : 'This is not the live site: use Practice or DoseSpot\'s test system, with demo patients only.'}</p>
      ${SEL('es_mode', A.modes.map((m) => [m, MODE_L[m]]), s.mode, 'Mode')}<div class="fr">${INP('es_clinic', s.clinicId, 'Clinic ID', 'text', 'inputmode="numeric"')}${INP('es_user', s.apiUserId, 'API user (clinician) ID', 'text', 'inputmode="numeric"')}</div>
      <div class="fr">${INP('es_key', '', 'Clinic key' + (s.hasClinicKey ? ' (saved)' : ''), 'password', 'autocomplete="new-password"')}${INP('es_sub', '', 'Subscription key' + (s.hasSubscriptionKey ? ' (saved)' : ''), 'password', 'autocomplete="new-password"')}</div>
      <div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="mdSetSave">Save</button></div>`); },
    mdSetSave: async () => { await api('PUT', '/api/admin/erx', { mode: V('es_mode'), clinicId: V('es_clinic'), apiUserId: V('es_user'), clinicKey: V('es_key') || undefined, subscriptionKey: V('es_sub') || undefined }); await reloadAdmin(); closeModal(); render(); toast('Saved'); },
    mdPrEdit: (t) => { const p = S.erxAdmin.prescribers.find((x) => x.id === t.dataset.id); modal(`<h2>${esc(p.name)}: e-prescribing</h2>
      <div class="fr">${INP('ep_ds', p.dosespot_user_id || '', 'DoseSpot clinician ID', 'text', 'inputmode="numeric"')}${INP('ep_idp', p.idp_done_on || '', 'Identity proofing completed', 'date')}</div>
      <div class="fr">${INP('ep_dea', p.dea_number || '', 'DEA registration number', 'text', 'maxlength="9" autocomplete="off" style="text-transform:uppercase"')}${INP('ep_exp', p.dea_expires || '', 'DEA expires', 'date')}</div>
      <p class="sub">Changing the DEA number ends controlled-substance access until it is approved again.</p>
      <h3>Faxed prescriptions</h3><div class="fr">${INP('ep_lic', p.license_no || '', p.role === 'NP' ? 'Prescriptive authority / license no.' : 'Texas license no.', 'text', 'maxlength="40"')}${p.role === 'NP' ? INP('ep_dlg', p.delegating_md || '', 'Delegating physician: name, address, phone', 'text', 'maxlength="300"') : ''}</div>
      <h3>Printed controlled-substance prescriptions (Texas)</h3><div class="fr">${INP('ep_waiver', p.eprx_waiver_until || '', 'Texas e-prescribing waiver valid through', 'date')}</div>
      <p class="sub">Texas requires controlled substances to be e-prescribed. A prescriber with a waiver from their licensing board (TMB for physicians, BON for nurse practitioners; renewed yearly) may print Schedule III–V prescriptions for an ink signature. Leave blank if there is no waiver. Schedule II can never be printed: it needs an official Texas prescription form or EPCS.</p>
      <p class="sub">Signature: ${p.has_signature ? 'saved (the prescriber can redraw it when signing)' : 'not drawn yet; the prescriber draws it the first time they sign a faxed prescription'}.</p>
      <div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="mdPrSave" data-id="${esc(p.id)}">Save</button></div>`); },
    mdPrSave: async (t) => { await api('PUT', '/api/admin/erx/prescribers/' + t.dataset.id, { dosespotUserId: V('ep_ds'), deaNumber: V('ep_dea').toUpperCase(), deaExpires: V('ep_exp'), idpDoneOn: V('ep_idp'), licenseNo: V('ep_lic'), delegatingMd: V('ep_dlg'), eprxWaiverUntil: V('ep_waiver') }); await reloadAdmin(); closeModal(); render(); toast('Saved'); },
    mdEpcs: (t) => {
      const a = t.dataset.a, p = (S.erxAdmin?.prescribers || []).find((x) => x.id === t.dataset.id) || (S.epcsPending || []).find((x) => x.id === t.dataset.id);
      const txt = { request: `Start the approval for ${esc(p.name)} to prescribe controlled substances (EPCS). Two people other than the prescriber then approve, at least one of them a DEA-registered physician or nurse practitioner. Also turn on EPCS for this prescriber in DoseSpot once approved.`,
        approve: `You confirm that ${esc(p.name)}'s identity was proofed through DoseSpot, the DEA registration on file is current, and they should be able to prescribe controlled substances. Sign with your password.`,
        revoke: `End ${esc(p.name)}'s controlled-substance access now. Also turn off EPCS for them in DoseSpot.` }[a];
      modal(`<h2>${{ request: 'Request EPCS access', approve: 'Approve EPCS access', revoke: 'End EPCS access' }[a]}</h2><p>${txt}</p>${INP('ex_note', '', 'Note' + (a === 'revoke' ? ' (reason)' : ' (optional)'), 'text', 'maxlength="300"')}${a === 'approve' ? INP('ex_pw', '', 'Your password', 'password', 'autocomplete="current-password"') : ''}
        <div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn ${a === 'revoke' ? 'd' : 'p'}" data-act="mdEpcsGo" data-id="${esc(p.id)}" data-a="${a}">${{ request: 'Request', approve: 'Approve', revoke: 'End access' }[a]}</button></div>`);
    },
    mdEpcsGo: async (t) => { const a = t.dataset.a; const r = await api('POST', '/api/erx/epcs/' + t.dataset.id, { action: a, note: V('ex_note'), password: V('ex_pw') || undefined }); await reloadAdmin(); closeModal(); render(); toast(a === 'request' ? 'Request started. Two approvals are needed.' : r.status === 'approved' ? 'EPCS access approved. Turn on EPCS for this prescriber in DoseSpot.' : r.status === 'pending' ? 'Approval recorded. One more approval is needed.' : 'Access ended. Turn off EPCS in DoseSpot too.'); },
  };
  return { tab, load, actions, settingsCard, pendingCard, reloadAdmin };
}
