/* Faxed prescriptions (Fax.Plus): write one on the Medications tab, the prescriber signs with their
   password and saved signature, the EHR faxes the signed PDF to the pharmacy. Fax.Plus: non-controlled drugs only. Schedule III–V: printed for an ink signature with the Texas-required elements; Schedule II never. */
import * as D from '/shared/drugs.js';

export function faxrx(h, m) {
  const { $, $$, esc, tag, INP, SEL, V, api, modal, closeModal, toast, render, fmtTS, S, R, me, isAdmin, curP, icdName } = h;
  const { selOther, valOther, use, keep, prescribers } = m;
  const UNITS = ['tablets', 'capsules', 'mL', 'grams', 'tubes', 'patches', 'units', 'each', 'packets', 'bottles'];
  const MODE_L = { off: 'Off', practice: 'Practice (nothing is faxed)', test: 'Test (every fax goes to your test number)', live: 'Live (faxes go to the pharmacy)' };
  const isRx = () => ['MD', 'NP'].includes(me()?.role);

  async function loadStatus() { S.faxS = await api('GET', '/api/fax/status').catch(() => ({ enabled: false })); }
  const banner = () => (S.faxS?.mode === 'practice' ? tag('Practice: nothing is faxed', 'y') : S.faxS?.mode === 'test' ? tag(`Test: faxed to ${S.faxS.testTo} only`, 'y') : '');

  /* ---------------------------------------------------------------- the Prescriptions rows */
  function statusCell(r) {
    const F = r.fax;
    if (F.voided) return `${tag('Voided', '')}<div class="sub">${fmtTS(F.voided.at)} · ${esc(F.voided.by || '')}<br>${esc(F.voided.reason)}</div>`;
    if (r.channel === 'paper') {
      if (F.delivered) return `${tag({ fax: 'Faxed by staff', hand: 'Given to patient', mail: 'Mailed' }[F.delivered.how], 'g')}<div class="sub">${fmtTS(F.delivered.at)} · ${esc(F.delivered.by || '')}${F.delivered.note ? '<br>' + esc(F.delivered.note) : ''}</div>`;
      return `${tag('Printed: sign in ink, then send', 'y')}<div class="sub">printed ${fmtTS(F.printedAt)}</div>`;
    }
    if (r.status === 'Draft') return `${tag('Waiting for signature', 'y')}<div class="sub">by ${esc(r.prescriber)}${F.preparedBy ? ` · prepared by ${esc(F.preparedBy)}` : ''}</div>`;
    const how = F.mode !== 'live' ? ` ${tag(F.mode === 'practice' ? 'Practice' : 'Test', 'y')}` : '';
    if (F.status === 'sent') return `${tag('Faxed', 'g')}${how}<div class="sub">delivered ${fmtTS(F.sentAt)}</div>`;
    if (F.status === 'sending') return `${tag('Sending…', 'b')}${how}`;
    if (F.status === 'failed') return `${tag('Fax failed', 'r')}${how}<div class="sub">${esc(F.error)}</div>`;
    return tag('Signed', '');
  }
  function actionsCell(r) {
    const F = r.fax, b = [];
    if (F.hasPdf || r.status === 'Draft') b.push(`<a class="btn sm" href="/api/prescriptions/${esc(r.id)}/pdf" target="_blank" rel="noopener">${r.status === 'Draft' ? 'Preview' : 'View'}</a>`);
    if (F.hasPdf) b.push(`<a class="btn sm" href="/api/prescriptions/${esc(r.id)}/pdf?download=1" download>Download</a>`);
    if (r.channel === 'paper' && r.status === 'Printed' && !F.delivered && h.canChart()) b.push(`<button class="btn sm p" data-act="fxDelivered" data-id="${esc(r.id)}">Record as sent</button>`);
    if (r.status === 'Draft' && r.prescriberId === me()?.id) b.push(`<button class="btn sm p" data-act="fxSign" data-id="${esc(r.id)}">Sign and fax</button>`);
    if (r.status === 'Signed' && F.status === 'failed' && h.canChart()) b.push(`<button class="btn sm" data-act="fxResend" data-id="${esc(r.id)}">Fax again</button>`);
    if (!F.voided && (r.status === 'Signed' || F.delivered ? isRx() : h.canChart())) b.push(`<button class="btn sm" data-act="fxVoid" data-id="${esc(r.id)}">Void</button>`);
    return b.join('');
  }
  let poll = null;
  /** While a fax is being sent, ask Fax.Plus again every 20 seconds (only while this tab is open). */
  function watch(pid) {
    clearTimeout(poll);
    if (!(S.md?.prescriptions || []).some((r) => r.fax?.status === 'sending')) return;
    poll = setTimeout(async () => {
      if (R.tab !== 'meds' || R.pid !== pid || S.md?.pid !== pid || $('#mbody:not(:empty)')) { if (R.tab === 'meds' && R.pid === pid) watch(pid); return; }
      try { keep(pid, await api('POST', `/api/patients/${pid}/faxrx/check`)); render(); } catch { /* try later */ }
      watch(pid);
    }, 20000);
  }

  /* ---------------------------------------------------------------- write */
  async function form() {
    S.fxPh = await api('GET', '/api/pharmacies');
    S.mdPick = null;
    const p = curP(), dx = (p?.dx || []).map((c) => [`${c} ${icdName(c)}`.trim(), `${c} ${icdName(c)}`.trim()]);
    const pres = prescribers(), mine = isRx() ? me().name : '', fx = !!S.faxS?.enabled, ds = !!S.md.erx?.canPrescribe;
    const dv = (v, title, sub, on, dis) => `<label class="ck" style="align-items:flex-start;margin:4px 0"><input type="radio" name="fx_dv" value="${v}" ${on ? 'checked' : ''} ${dis ? 'disabled' : ''}> <span><b>${title}</b><br><span class="sub">${sub}</span></span></label>`;
    modal(`<h2>Write a prescription</h2>
      <fieldset style="margin-bottom:10px"><legend>How will it reach the pharmacy?</legend>
        ${dv('faxplus', 'Fax it through Fax.Plus ' + banner(), fx ? `${isRx() ? 'You sign' : 'The prescriber signs'} in the EHR with a password; the EHR faxes it and tracks delivery.` : 'Not turned on (Settings → Faxed prescriptions).', fx, !fx)}
        ${dv('paper', 'Print it for an ink signature', 'Download the prescription, the prescriber signs it by hand, then you fax it yourself or give it to the patient, and record that here.', !fx, false)}
        ${ds ? `<div class="acts" style="margin:6px 0 0 24px"><button type="button" class="btn sm" data-act="mdPrescribe">e-Prescribe in DoseSpot instead</button> <span class="sub">The normal way for controlled substances (EPCS).</span></div>` : '<p class="sub" style="margin:6px 0 0 24px">Controlled substances are normally e-prescribed through DoseSpot (Texas requires it unless an exception applies).</p>'}
      </fieldset>
      <label style="position:relative">Medication *<input name="mm_name" maxlength="200" autocomplete="off" placeholder="Type to search: sertraline, hydroxyzine, trazodone…"><input type="hidden" name="mm_rxcui"><div id="mmres" class="pick" hidden></div></label>
      <div id="mmstr" class="chips" hidden></div><div id="fxctl"></div>
      <div class="fr">${INP('mm_str', '', 'Strength', 'text', 'maxlength="60" placeholder="500 mg"')}${selOther('mm_form', D.FORMS, '', 'Form')}${selOther('mm_route', D.ROUTES, '', 'Route')}</div>
      <div class="fr">${INP('mm_dir', '', 'Directions (Sig) *', 'text', 'maxlength="500" placeholder="Take 1 capsule by mouth 4 times daily for 10 days"')}<label class="ck" style="align-self:end"><input type="checkbox" name="mm_prn"> As needed</label></div>
      <div class="chips" aria-label="Add a frequency">${D.FREQ.map((f) => `<button type="button" class="chipbtn" data-act="mdFreq" data-f="${esc(f)}">${esc(f)}</button>`).join('')}</div>
      <div class="fr">${INP('fx_qty', '', 'Quantity *', 'text', 'inputmode="decimal" maxlength="7" placeholder="40"')}${selOther('fx_unit', UNITS, 'tablets', 'Unit')}${SEL('fx_ref', Array.from({ length: 12 }, (_, i) => [String(i), String(i)]), '0', 'Refills')}${INP('fx_days', '', 'Days supply', 'number', 'min="1" max="365"')}</div>
      <div class="fr">${selOther('mm_ind', dx, dx[0]?.[0] || '', 'For (indication)', 'Other reason…')}<label class="ck" style="align-self:end"><input type="checkbox" name="fx_daw"> Dispense as written (no generic)</label></div>
      ${INP('fx_note', '', 'Note to the pharmacy', 'text', 'maxlength="300"')}
      <div class="fr"><label><span id="fxphl">Pharmacy *</span><select name="fx_ph">${phOptions(S.md.pharmacyId)}</select></label>${SEL('fx_pres', pres, pres.some(([k]) => k === mine) ? mine : '', 'Prescriber *')}</div>
      <div class="acts"><button type="button" class="btn sm" data-act="fxPhNew">Add a pharmacy</button><label class="ck"><input type="checkbox" name="fx_pref" ${S.md.pharmacyId ? '' : 'checked'}> Make it the patient's pharmacy</label></div>
      <div id="fxphnew"></div>
      <div class="fr" style="margin-top:8px">${SEL('fx_sch', [['', '— choose —'], ['none', 'No — not a controlled substance'], ['III', 'Yes — Schedule III'], ['IV', 'Yes — Schedule IV'], ['V', 'Yes — Schedule V'], ['II', 'Yes — Schedule II']], '', 'Controlled substance? *')}</div>
      <div id="fxcs"></div>
      <div id="mmwarn"></div>
      <div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="fxSave" id="fxgo"></button></div>`);
    dvChanged();
  }
  const dvOf = () => $('[name="fx_dv"]:checked')?.value || 'paper';
  function dvChanged() {
    const paper = dvOf() === 'paper', go = $('#fxgo'); if (!go) return;
    go.textContent = paper ? 'Print for signature' : isRx() && V('fx_pres') === me().name ? 'Next: review and sign' : 'Save for the prescriber to sign';
    $('#fxphl').textContent = paper ? 'Pharmacy (optional)' : 'Pharmacy *';
    const first = $('[name="fx_ph"] option'); if (first) first.textContent = paper ? '— none: give it to the patient —' : '— choose —';
  }
  document.addEventListener('change', (e) => { if (['fx_dv', 'fx_pres'].includes(e.target.name)) dvChanged(); });
  function phOptions(sel) {
    return `<option value="">— choose —</option>${(S.fxPh || []).map((x) => `<option value="${esc(x.id)}" ${x.id === sel ? 'selected' : ''}>${esc(x.name)} · ${esc([x.city, x.faxShown && 'fax ' + x.faxShown].filter(Boolean).join(' · '))}</option>`).join('')}`;
  }
  const phForm = (x) => `<div class="fr">${INP('ph_name', x?.name || '', 'Pharmacy name *', 'text', 'maxlength="200"')}${INP('ph_phone', x?.phone || '', 'Phone', 'tel', 'maxlength="30"')}</div>
    <div class="fr">${INP('ph_street', x?.street || '', 'Street', 'text', 'maxlength="200" data-addr="ph" autocomplete="off"')}${INP('ph_city', x?.city || '', 'City', 'text', 'maxlength="80"')}${INP('ph_state', x?.state || 'TX', 'State', 'text', 'maxlength="2"')}${INP('ph_zip', x?.zip || '', 'ZIP', 'text', 'maxlength="10"')}</div>
    <div class="fr">${INP('ph_fax', x?.faxShown || '', 'Fax number *', 'tel', 'maxlength="30" autocomplete="off"')}${INP('ph_fax2', '', x ? 'New fax number again (only to change it)' : 'Fax number again *', 'tel', 'maxlength="30" autocomplete="off"')}${INP('ph_ncpdp', x?.ncpdp || '', 'NCPDP ID', 'text', 'maxlength="7" inputmode="numeric"')}</div>
    <p class="sub">Check the fax number with the pharmacy: a wrong number sends patient information to a stranger.</p>`;
  const phBody = () => ({ name: V('ph_name'), phone: V('ph_phone'), street: V('ph_street'), city: V('ph_city'), state: V('ph_state'), zip: V('ph_zip'), fax: V('ph_fax'), faxConfirm: V('ph_fax2'), ncpdp: V('ph_ncpdp') });
  const body = () => ({
    drug: V('mm_name'), strength: V('mm_str'), form: valOther('mm_form'), route: valOther('mm_route'), rxcui: V('mm_rxcui'),
    directions: [V('mm_dir'), $('[name="mm_prn"]')?.checked && !/as needed/i.test(V('mm_dir')) ? 'as needed' : ''].filter(Boolean).join(' '),
    quantity: V('fx_qty'), unit: valOther('fx_unit'), refills: V('fx_ref'), daysSupply: V('fx_days') ? Number(V('fx_days')) : null, indication: valOther('mm_ind'),
    daw: !!$('[name="fx_daw"]')?.checked, note: V('fx_note'), pharmacyId: V('fx_ph'), setPreferred: !!$('[name="fx_pref"]')?.checked,
    prescriberId: ((h.users() || []).find((u) => u.name === V('fx_pres')) || {}).id, schedule: V('fx_sch') || undefined, delivery: dvOf(),
    csBasis: V('fx_basis'), pmpChecked: !!$('[name="fx_pmp"]')?.checked, indicationWithheld: !!$('[name="fx_iw"]')?.checked,
  });
  // controlled-substance notice as the name is typed or picked
  document.addEventListener('input', (e) => { if (e.target.name === 'mm_name' && $('#fxctl')) ctlNote(); });
  document.addEventListener('click', (e) => { if (e.target.closest?.('[data-act="mdDrug"],[data-act="mdStrength"]') && $('#fxctl')) setTimeout(() => { ctlNote(); unitFromForm(); }); });
  document.addEventListener('change', (e) => { if (e.target.name === 'mm_form' && $('#fxctl')) unitFromForm(); });
  /** The dispense unit follows the dosage form (capsules for a capsule…), unless it was changed by hand. */
  const UNIT_OF = [[/tablet/i, 'tablets'], [/capsule/i, 'capsules'], [/solution|suspension|liquid|syrup|drops|elixir/i, 'mL'], [/cream|ointment|gel|paste/i, 'grams'], [/patch/i, 'patches'], [/powder|packet/i, 'packets']];
  function unitFromForm() {
    const f = valOther('mm_form'), u = (UNIT_OF.find(([re]) => re.test(f)) || [])[1], sel = $('[name="fx_unit"]');
    if (!u || !sel || sel.dataset.touched) return;
    sel.value = u; const box = $('[name="fx_unit_o"]'); if (box) box.hidden = true;
  }
  document.addEventListener('change', (e) => { if (e.target.name === 'fx_unit') e.target.dataset.touched = '1'; });
  /** The schedule follows the drug name; controlled substances get the Texas written-prescription panel. */
  function ctlNote() {
    const s = D.controlledSchedule(V('mm_name')), sel = $('[name="fx_sch"]');
    if (sel && s && sel.value !== s) sel.value = s;
    $('#fxctl').innerHTML = s ? `<div class="msg y">This is a <b>Schedule ${s} controlled substance</b>.</div>` : '';
    csPanel();
  }
  function csPanel() {
    const box = $('#fxcs'); if (!box) return;
    const sch = V('fx_sch'), cs = ['III', 'IV', 'V'].includes(sch), fp = $('[name="fx_dv"][value="faxplus"]'), go = $('#fxgo');
    if (fp) { fp.disabled = cs || sch === 'II' || !S.faxS?.enabled; if (cs && fp.checked) { $('[name="fx_dv"][value="paper"]').checked = true; dvChanged(); } }
    if (go) go.disabled = sch === 'II';
    if (sch === 'II') { box.innerHTML = '<div class="msg r"><b>Schedule II can\'t be printed from the EHR.</b> In Texas a written Schedule II prescription (stimulants such as Adderall, Vyvanse or methylphenidate, and opioids) must be on an official Texas State Board of Pharmacy prescription form. E-prescribe it in DoseSpot (EPCS), or write it on your official form.</div>'; return; }
    if (!cs) { box.innerHTML = ''; return; }
    if (box.dataset.sch === sch && box.innerHTML) return;
    box.dataset.sch = sch;
    const pmp = D.pmpRequired(V('mm_name'));
    box.innerHTML = `<div class="card" style="margin:8px 0;padding:12px"><b>Written Schedule ${sch} prescription (Texas)</b>
      <p class="sub" style="margin:4px 0 8px">It's printed for the prescriber's <b>ink signature on the date issued</b>, then faxed to the pharmacy or given to the patient. The printout includes everything Texas and the DEA require: the patient's name, address and date of birth; drug, strength, dosage form, directions; quantity in numbers and words; refills (at most 5, within 6 months); intended use; and the prescriber's name, address, phone and DEA number.</p>
      ${SEL('fx_basis', [['', '— choose —'], ...D.CS_BASIS], '', 'Why it is written instead of e-prescribed *')}
      <label class="ck" style="margin-top:8px"><input type="checkbox" name="fx_pmp"> <span>I checked the Texas Prescription Monitoring Program (PMP AWARxE) for this patient${pmp ? ' — <b>required for this drug</b>' : ''}</span></label>
      <label class="ck"><input type="checkbox" name="fx_iw"> <span>Leave the intended use off — stating it isn't in the patient's best interest</span></label></div>`;
  }
  document.addEventListener('change', (e) => { if (e.target.name === 'fx_sch' && $('#fxcs')) { $('#fxcs').dataset.sch = ''; csPanel(); } });

  /* ---------------------------------------------------------------- sign */
  function sigPad() {
    const c = $('#rxsig'); if (!c) return;
    const r = c.getBoundingClientRect(), g = c.getContext && c.getContext('2d'); if (!g) return;
    c.width = r.width * 2; c.height = r.height * 2; g.scale(2, 2); g.fillStyle = '#fff'; g.fillRect(0, 0, r.width, r.height); g.lineWidth = 2.2; g.lineCap = 'round'; g.strokeStyle = '#111'; c.dataset.drawn = '';
    let down = false;
    c.onpointerdown = (e) => { down = true; try { c.setPointerCapture(e.pointerId); } catch { /* */ } g.beginPath(); g.moveTo(e.offsetX, e.offsetY); };
    c.onpointermove = (e) => { if (!down) return; g.lineTo(e.offsetX, e.offsetY); g.stroke(); c.dataset.drawn = '1'; };
    c.onpointerup = c.onpointerleave = () => { down = false; };
  }
  function signDialog(r) {
    const F = S.faxS, needSig = !F.hasSignature;
    modal(`<h2>Sign and fax ${banner()}</h2>
      <div class="msg"><b>${esc([r.drug, r.strength, r.form].filter(Boolean).join(' '))}</b><br>${esc(r.directions)}<br>Dispense ${esc(D.qtyWords(r.quantity))} ${esc(r.unit || '')} · ${esc(r.refills || '0')} refills${r.fax?.daw ? ' · dispense as written' : ''}
        <br>To <b>${esc(r.pharmacy)}</b> · fax ${esc(D.fmtPhone(r.fax?.to))}${S.faxS.mode === 'test' ? ` <span class="sub">(test mode: sent to ${esc(S.faxS.testTo)})</span>` : ''}</div>
      <p><a href="/api/prescriptions/${esc(r.id)}/pdf" target="_blank" rel="noopener">Preview the prescription</a></p>
      ${needSig ? `<div class="f"><span>Your signature (saved for your future faxed prescriptions)</span><canvas id="rxsig" class="sigpad" aria-label="Signature pad"></canvas></div><div class="acts" style="margin:6px 0"><button class="btn sm" data-act="fxSigClear">Clear</button></div>`
        : `<p class="sub">Your saved signature is used${F.signatureAt ? ` (drawn ${fmtTS(F.signatureAt)})` : ''}. <button class="btn sm" data-act="fxSigRedo">Draw it again</button></p><div id="fxsigbox"></div>`}
      <div class="fr">${INP('fx_lic', F.license, me().role === 'NP' ? 'Prescriptive authority / license no.' : 'Texas license no.', 'text', 'maxlength="40"')}${me().role === 'NP' ? INP('fx_dlg', F.delegating, 'Delegating physician: name, address, phone *', 'text', 'maxlength="300"') : ''}</div>
      ${INP('fx_pw', '', 'Your password *', 'password', 'autocomplete="current-password"')}
      <p class="sub">By signing you authorize this prescription and its fax to the pharmacy above. It can't be changed afterwards (void it and write a new one).</p>
      <div class="acts end"><button class="btn" data-act="closeModal">Not now</button><button class="btn p" data-act="fxSignGo" data-id="${esc(r.id)}">Sign and fax</button></div>`);
    if (needSig) sigPad();
  }
  const rxOf = (id) => S.md.prescriptions.find((x) => x.id === id);

  /* ---------------------------------------------------------------- settings (administrators) */
  function settingsCard() {
    if (!isAdmin() || !S.faxAdmin) return '';
    const s = S.faxAdmin.settings, L = S.faxAdmin.pharmacies || [];
    return `<div class="card" style="margin-top:16px"><div class="top" style="margin:0"><h2 style="margin:0">Faxed prescriptions (Fax.Plus)</h2><div class="acts"><button class="btn sm" data-act="fxSetEdit">Connection</button><button class="btn sm" data-act="fxPhAdd">Add pharmacy</button></div></div>
      <p class="sub">${esc(MODE_L[s.mode])}${s.fromShown ? ' · sent from ' + esc(s.fromShown) : ''}${s.mode === 'test' ? ' · test number ' + esc(s.testToShown) : ''}${s.updatedAt ? ` · changed ${fmtTS(s.updatedAt)} by ${esc(s.updatedBy || '')}` : ''}. ${S.faxAdmin.sent30} delivered in the last 30 days. Fax.Plus: non-controlled drugs only; Schedule III–V are printed for an ink signature. <a href="/help.html#faxrx" target="_blank" rel="noopener">Set-up guide</a></p>
      <div class="scroll"><table class="stack"><thead><tr><th>Pharmacy</th><th>Address</th><th>Phone</th><th>Fax</th><th></th></tr></thead><tbody>${L.map((x) => `<tr><td><b>${esc(x.name)}</b>${x.active ? '' : ' ' + tag('Inactive', '')}</td><td>${esc(x.addr || '—')}</td><td>${esc(x.phone || '—')}</td><td class="nw">${esc(x.faxShown)}</td><td class="num"><button class="btn sm" data-act="fxPhEdit" data-id="${esc(x.id)}">Edit</button></td></tr>`).join('') || '<tr><td colspan="5" class="sub">No pharmacies yet. They can also be added while writing a prescription.</td></tr>'}</tbody></table></div></div>`;
  }
  const reloadAdmin = async () => { if (!isAdmin()) return; const [a, p] = await Promise.all([api('GET', '/api/admin/fax'), api('GET', '/api/pharmacies?all=1')]); S.faxAdmin = { ...a, pharmacies: p }; };

  const actions = {
    fxNew: async () => { await loadStatus(); await form(); },
    fxPhNew: () => { const box = $('#fxphnew'); if (box.innerHTML) { box.innerHTML = ''; return; } box.innerHTML = `<div class="card" style="margin:8px 0;padding:12px">${phForm(null)}<div class="acts end"><button type="button" class="btn sm p" data-act="fxPhNewGo">Save pharmacy</button></div></div>`; },
    fxPhNewGo: async () => { const x = await api('POST', '/api/pharmacies', phBody()); S.fxPh = [...S.fxPh, x].sort((a, b) => a.name.localeCompare(b.name)); $('[name="fx_ph"]').innerHTML = phOptions(x.id); $('#fxphnew').innerHTML = ''; toast('Pharmacy added'); },
    fxSave: async (t) => {
      const b = body();
      if (!b.drug) { toast('Enter the medication'); return; }
      if (!b.directions || !b.quantity) { toast('Enter the directions and the quantity'); return; }
      if (!b.schedule) { toast('Say whether it is a controlled substance'); return; }
      if (b.schedule === 'II') { toast('Schedule II must be e-prescribed in DoseSpot or written on an official Texas form'); return; }
      if (['III', 'IV', 'V'].includes(b.schedule)) {
        if (!b.csBasis) { toast('Choose why it is written instead of e-prescribed'); return; }
        if (Number(b.refills) > 5) { toast('Schedule III–V: at most 5 refills'); return; }
        if (D.pmpRequired(b.drug) && !b.pmpChecked) { toast('Check the Texas PMP first, then confirm it'); return; }
        if (!b.indication && !b.indicationWithheld) { toast('Enter the intended use, or check that it is left off'); return; }
      }
      if (!b.prescriberId) { toast('Choose the prescriber'); return; }
      if (!b.pharmacyId && b.delivery !== 'paper') { toast('Choose the pharmacy to fax it to'); return; }
      if (!t.dataset.force) {
        const med = { name: b.drug, strength: b.strength, rxcui: b.rxcui };
        const w = [...D.allergyConflicts(S.md.allergies, med).map((c) => `The patient is allergic to <b>${esc(c.allergen)}</b> (${esc(c.why)}).`), ...D.duplicates(S.md.meds, med).map((d) => `<b>${esc(d.name)}</b> is already on the medication list.`)];
        if (w.length) { $('#mmwarn').innerHTML = `<div class="msg r"><ul>${w.map((x) => `<li>${x}</li>`).join('')}</ul>Check before continuing. Select <b>Continue anyway</b> to go on.</div>`; t.dataset.force = '1'; t.textContent = 'Continue anyway'; return; }
      }
      const r = await api('POST', `/api/patients/${R.pid}/faxrx`, b);
      keep(R.pid, r);
      if (b.delivery === 'paper') {
        closeModal(); render();
        const a = document.createElement('a'); a.href = `/api/prescriptions/${r.id}/pdf?download=1`; a.download = ''; document.body.appendChild(a); a.click(); a.remove();
        toast(b.schedule && b.schedule !== 'none' ? 'Printed. The prescriber signs it in ink today; fax it to the pharmacy or give it to the patient, then select Record as sent.' : 'Printed. The prescriber signs it in ink; fax it or give it to the patient, then select Record as sent.'); return;
      }
      if (b.prescriberId === me()?.id) signDialog(rxOf(r.id)); else { closeModal(); render(); toast(`Saved. ${V('fx_pres') || 'The prescriber'} signs it from the patient's Medications tab.`); }
    },
    fxSign: async (t) => { await loadStatus(); S.fxPh = await api('GET', '/api/pharmacies?all=1'); signDialog(rxOf(t.dataset.id)); },
    fxSigClear: () => sigPad(),
    fxSigRedo: () => { $('#fxsigbox').innerHTML = '<div class="f"><span>New signature</span><canvas id="rxsig" class="sigpad" aria-label="Signature pad"></canvas></div><div class="acts" style="margin:6px 0"><button class="btn sm" data-act="fxSigClear">Clear</button></div>'; sigPad(); },
    fxSignGo: async (t) => {
      const c = $('#rxsig'), drawn = c && c.dataset.drawn;
      if (!S.faxS.hasSignature && !drawn) { toast('Draw your signature'); return; }
      if (!V('fx_pw')) { toast('Enter your password'); return; }
      const b = { password: V('fx_pw'), license: V('fx_lic'), ...(me().role === 'NP' ? { delegating: V('fx_dlg') } : {}), ...(drawn ? { signature: c.toDataURL('image/png') } : {}) };
      t.disabled = true; t.textContent = 'Signing and faxing…';
      try { await use(R.pid, api('POST', `/api/prescriptions/${t.dataset.id}/sign`, b)); } finally { t.disabled = false; t.textContent = 'Sign and fax'; }
      await loadStatus(); closeModal(); render();
      const r = rxOf(t.dataset.id);
      toast(r?.fax?.status === 'failed' ? 'Signed, but the fax failed. See the Prescriptions list.' : 'Signed. The fax is on its way.'); watch(R.pid);
    },
    fxDelivered: (t) => { const r = rxOf(t.dataset.id); modal(`<h2>Record as sent</h2><p><b>${esc([r.drug, r.strength].filter(Boolean).join(' '))}</b>, printed ${fmtTS(r.fax.printedAt)} for ${esc(r.prescriber)}.</p>
      ${SEL('fd_how', [...(r.fax.to ? [['fax', `Faxed to ${r.pharmacy} (${D.fmtPhone(r.fax.to)}) by staff`]] : []), ['hand', 'Given to the patient or caregiver'], ['mail', 'Mailed']], r.fax.to ? 'fax' : 'hand', 'What happened')}
      ${INP('fd_note', '', 'Note (optional)', 'text', 'maxlength="300" placeholder="e.g. fax confirmation page filed; given to daughter"')}
      <label class="ck"><input type="checkbox" name="fd_ink"> ${esc(r.prescriber)} signed it in ink</label>
      <p class="sub">It is then added to the medication list. A faxed copy must show it was faxed (tick the "FAXED" box on the page).</p>
      <div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="fxDeliveredGo" data-id="${esc(r.id)}">Save</button></div>`); },
    fxDeliveredGo: async (t) => { if (!$('[name="fd_ink"]')?.checked) { toast('Confirm that the prescriber signed it in ink'); return; } await use(R.pid, api('POST', `/api/prescriptions/${t.dataset.id}/delivered`, { how: V('fd_how'), note: V('fd_note'), inkSigned: true })); closeModal(); render(); toast('Recorded; added to the medication list'); },
    fxResend: async (t) => { await use(R.pid, api('POST', `/api/prescriptions/${t.dataset.id}/fax`)); render(); toast('Sending again'); watch(R.pid); },
    fxVoid: (t) => { const r = rxOf(t.dataset.id), sent = r.status === 'Signed' || r.fax?.delivered; modal(`<h2>Void this prescription</h2><p><b>${esc([r.drug, r.strength].filter(Boolean).join(' '))}</b>${r.status === 'Signed' ? ` was faxed to ${esc(r.pharmacy)}.` : r.channel === 'paper' ? (sent ? ' was printed and sent.' : ' was printed but not sent: destroy the paper copy.') : ' (not signed yet).'}</p>
      ${sent ? `<div class="msg y">Voiding only updates the chart. <b>Call the pharmacy${r.fax?.pharmacyPhone ? ' (' + esc(r.fax.pharmacyPhone) + ')' : ''}</b> to cancel it there. The medication is stopped on the list.</div>` : ''}
      ${INP('fv_reason', '', 'Reason *', 'text', 'maxlength="300" placeholder="e.g. wrong strength, sent to the wrong pharmacy"')}<div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn d" data-act="fxVoidGo" data-id="${esc(r.id)}">Void</button></div>`); },
    fxVoidGo: async (t) => { const reason = V('fv_reason'); if (reason.length < 3) { toast('Enter the reason'); return; } await use(R.pid, api('POST', `/api/prescriptions/${t.dataset.id}/void`, { reason })); closeModal(); render(); toast('Voided'); },
    // settings
    fxSetEdit: () => { const A = S.faxAdmin, s = A.settings; modal(`<h2>Faxed prescriptions: Fax.Plus</h2><p class="sub">Fax.Plus's API needs the Enterprise plan (with its HIPAA agreement). Create a personal access token in Fax.Plus → Settings → Integrations with the fax scopes, and type it here: it is stored encrypted and never shown again. Leave it blank to keep the saved one.
        ${A.modes.includes('live') && !A.modes.includes('practice') ? 'This is the live site: only Off or Live.' : 'This is not the live site: use Practice, or Test to send real faxes to your own fax number only.'}</p>
      ${SEL('fs_mode', A.modes.map((x) => [x, MODE_L[x]]), s.mode, 'Mode')}<div class="fr">${INP('fs_from', s.fromShown, 'Our Fax.Plus number (sends from)', 'tel')}${A.modes.includes('test') ? INP('fs_test', s.testToShown, 'Test fax number (test mode)', 'tel') : ''}</div>
      ${INP('fs_token', '', 'Personal access token' + (s.hasToken ? ' (saved)' : ''), 'password', 'autocomplete="new-password"')}
      <div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="fxSetSave">Save</button></div>`); },
    fxSetSave: async () => { await api('PUT', '/api/admin/fax', { mode: V('fs_mode'), from: V('fs_from'), testTo: V('fs_test'), token: V('fs_token') || undefined }); await reloadAdmin(); closeModal(); render(); toast('Saved'); },
    fxPhAdd: () => modal(`<h2>Add pharmacy</h2>${phForm(null)}<div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="fxPhSave">Save</button></div>`),
    fxPhEdit: (t) => { const x = S.faxAdmin.pharmacies.find((y) => y.id === t.dataset.id); modal(`<h2>Edit pharmacy</h2>${phForm(x)}<label class="ck"><input type="checkbox" name="ph_active" ${x.active ? 'checked' : ''}> Active</label><div class="acts end"><button class="btn" data-act="closeModal">Cancel</button><button class="btn p" data-act="fxPhSave" data-id="${esc(x.id)}">Save</button></div>`); },
    fxPhSave: async (t) => {
      const b = phBody(), id = t.dataset.id;
      if (id) await api('PUT', '/api/pharmacies/' + id, { ...b, faxConfirm: b.faxConfirm || undefined, active: !!$('[name="ph_active"]')?.checked });
      else await api('POST', '/api/pharmacies', b);
      await reloadAdmin(); closeModal(); render(); toast('Saved');
    },
  };
  return { loadStatus, statusCell, actionsCell, watch, settingsCard, reloadAdmin, actions, banner };
}
