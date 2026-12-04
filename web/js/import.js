/* Admin → Import patients from TherapyNotes. Preview first; nothing is saved until "Import". */
import { $, esc, tag, api, toast } from './ui.js';

const I = { file: null, status: 'Active', rows: null, pick: new Set(), busy: false, result: null, err: '', filter: 'all', map: {}, names: new Map(), clin: [] };
const reset = () => Object.assign(I, { rows: null, pick: new Set(), result: null, err: '', map: {}, names: new Map(), clin: [] });
const ROLE = { MD: 'Psychiatrist', NP: 'Psychiatric NP', THER: 'Therapist' };
const fmtDob = (d) => (d ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : '');
const STAT = { ready: ['Ready', 'ok'], duplicate: ['Possible duplicate', 'wn'], error: ['Can’t import', 'rk'] };

export function importCard() {
  return `<div class="card" id="impCard">${body()}</div>`;
}
function body() {
  const R = I.rows, n = (st) => (R || []).filter((r) => r.status === st).length;
  const head = `<div class="row" style="margin-bottom:8px"><h2>Import patients from TherapyNotes</h2><span class="sp"></span><a class="note-s" href="/help.html#admin-import" target="_blank" rel="noopener">How to export from TherapyNotes</a></div>
  <p class="sub">In TherapyNotes, open <b>Patients</b>, filter to All Staff and <b>Active</b>, and choose <b>Export to Excel</b>. Do it again for <b>Inactive</b>. Import each file here. The file goes straight from this browser to PEHR, and nothing is saved until you choose Import.</p>
  <div class="row" style="flex-wrap:wrap;gap:10px"><label class="fl" style="min-width:260px"><span>TherapyNotes patient list (.xlsx or .csv)</span><input type="file" id="imp_file" accept=".xlsx,.csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv"></label>
  <label class="fl"><span>These patients are</span><select id="imp_status"><option value="Active" ${I.status === 'Active' ? 'selected' : ''}>Active</option><option value="Inactive" ${I.status === 'Inactive' ? 'selected' : ''}>Inactive</option></select></label>
  <button class="btn p" data-imp="preview" ${!I.file || I.busy ? 'disabled' : ''}>${I.busy && !R ? 'Reading…' : 'Preview'}</button>${I.file ? `<span class="note-s">${esc(I.file.name)}</span>` : ''}</div>
  ${I.err ? `<div class="msg r" style="margin-top:10px">${esc(I.err)}</div>` : ''}`;
  if (I.result) return head + `<div class="banner ok" style="margin-top:12px">Imported ${I.result.imported.length} patient${I.result.imported.length === 1 ? '' : 's'}${I.result.skipped ? ` · ${I.result.skipped} not imported` : ''}.</div>
  <div class="scroll" style="max-height:340px"><table><thead><tr><th>Row</th><th>Patient</th><th>MRN</th></tr></thead><tbody>${I.result.imported.map((p) => `<tr><td>${p.row}</td><td><button class="lnk" data-a="openPt" data-id="${p.id}">${esc(p.name)}</button></td><td>${esc(p.mrn)}</td></tr>`).join('')}</tbody></table></div>
  <p class="note-s">Each imported chart shows the TherapyNotes details PEHR has no field for (middle and preferred name, other phones, secondary insurance, comments) in a “From TherapyNotes” card. Allergies, medications and diagnoses aren't in the TherapyNotes patient list: reconcile them at each patient's first visit, and upload old notes under Documents → Prior records.</p>
  <div class="row"><button class="btn" data-imp="again">Import another file</button></div>`;
  if (!R) return head;
  const shown = R.filter((r) => I.filter === 'all' || r.status === I.filter || (I.filter === 'warn' && r.warnings.length));
  const picked = R.filter((r) => I.pick.has(r.row)).length;
  const names = [...I.names.entries()];
  const matchBox = names.length ? `<div class="banner in" style="margin-top:12px;display:block"><b>Match clinicians.</b> These names from TherapyNotes didn't match an active PEHR prescriber or therapist. Pick who each one is; it applies to every row with that name.
  <table data-nosort style="margin-top:8px"><tbody>${names.map(([k, v]) => `<tr><td style="width:40%">${esc(v.name)} <span class="note-s">(${v.rows} row${v.rows === 1 ? '' : 's'})</span></td><td><select data-impmap="${esc(k)}" aria-label="PEHR user for ${esc(v.name)}"><option value="">Leave blank</option>${I.clin.map((u) => `<option value="${u.id}" ${I.map[k] === u.id ? 'selected' : ''}>${esc(u.name)} · ${ROLE[u.role] || u.role}</option>`).join('')}</select>${I.map[k] ? ' ' + tag('Matched', 'ok') : ''}</td></tr>`).join('')}</tbody></table>
  ${!I.clin.length ? '<div class="msg r">No active prescribers or therapists are set up on this site. Add them under Users first, then choose Preview again.</div>' : ''}</div>` : '';
  return head + matchBox + `<div class="row" style="margin:12px 0 6px;flex-wrap:wrap;gap:8px"><b>${R.length} rows</b>${tag(`${n('ready')} ready`, 'ok')}${n('duplicate') ? tag(`${n('duplicate')} possible duplicates`, 'wn') : ''}${n('error') ? tag(`${n('error')} can’t import`, 'rk') : ''}${R.some((r) => r.warnings.length) ? tag(`${R.filter((r) => r.warnings.length).length} with notes`) : ''}
  <span class="sp"></span><label class="fl" style="flex-direction:row;align-items:center;gap:6px"><span>Show</span><select id="imp_filter">${[['all', 'All rows'], ['ready', 'Ready'], ['duplicate', 'Possible duplicates'], ['error', 'Can’t import'], ['warn', 'With notes']].map(([k, l]) => `<option value="${k}" ${I.filter === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label></div>
  <div class="scroll" style="max-height:520px"><table class="stack imp"><thead><tr><th data-nosort><input type="checkbox" id="imp_all" aria-label="Select all ready rows" ${picked && picked === R.filter((r) => r.status === 'ready').length ? 'checked' : ''}></th><th>Row</th><th>Status</th><th>Patient</th><th>DOB</th><th>Payer</th><th>Phone</th><th>Address</th><th>Care team</th><th>Notes</th></tr></thead>
  <tbody>${shown.map((r) => `<tr><td><input type="checkbox" data-improw="${r.row}" aria-label="Import row ${r.row}" ${I.pick.has(r.row) ? 'checked' : ''} ${r.status === 'error' ? 'disabled' : ''}></td><td>${r.row}</td><td>${tag(...STAT[r.status])}</td><td><b>${esc(r.name)}</b></td><td data-sort="${esc(r.dob)}">${fmtDob(r.dob)}</td><td>${esc(r.payer)}${r.member ? `<div class="note-s">${esc(r.member)}</div>` : ''}</td><td>${esc(r.phone)}</td><td>${esc(r.addr)}</td><td>${r.prescriber ? esc(r.prescriber) : ''}${r.therapist ? `<div class="note-s">${esc(r.therapist)}</div>` : ''}</td>
  <td class="imp-notes">${r.problems.map((p) => `<div class="msg r">${esc(p)}</div>`).join('')}${r.dupOf ? `<div><b>${esc(r.dupOf)}</b>. Leave it unticked to skip it.</div>` : ''}${r.warnings.map((w) => `<div class="note-s">• ${esc(w)}</div>`).join('')}</td></tr>`).join('') || '<tr><td colspan="10" class="empty">No rows match.</td></tr>'}</tbody></table></div>
  <div class="row" style="margin-top:12px"><button class="btn p" data-imp="commit" ${!picked || I.busy ? 'disabled' : ''}>${I.busy ? 'Importing…' : `Import ${picked} ${I.status.toLowerCase()} patient${picked === 1 ? '' : 's'}`}</button><button class="btn" data-imp="again">Cancel</button>
  <span class="note-s">Possible duplicates are left unticked. Tick one only if it's truly a different person.</span></div>`;
}
const draw = () => { const c = $('#impCard'); if (c) c.innerHTML = body(); };

async function send(path, extra = {}) {
  return api('POST', path, { fileName: I.file.name, dataUrl: I.file.dataUrl, status: I.status, map: I.map, ...extra });
}
async function preview() {
  I.busy = true; I.err = ''; draw();
  try {
    const r = await send('/api/admin/import/therapynotes/preview');
    const first = !I.rows, prev = I.pick;
    I.rows = r.rows; I.clin = r.clinicians || [];
    for (const u of r.unknownClinicians || []) I.names.set(u.key, { name: u.name, rows: u.rows });
    I.pick = new Set(r.rows.filter((x) => (first ? x.status === 'ready' : prev.has(x.row) && x.status !== 'error')).map((x) => x.row));
    if (first) I.filter = 'all';
    if (!r.rows.length) I.err = 'The file has headings but no patients.';
  } catch (e) { I.err = e.message; I.rows = null; }
  I.busy = false; draw();
}
async function commit() {
  const rows = [...I.pick];
  I.busy = true; I.err = ''; draw();
  try { I.result = await send('/api/admin/import/therapynotes', { rows }); I.rows = null; toast(`Imported ${I.result.imported.length} patients`); }
  catch (e) { I.err = e.message; }
  I.busy = false; draw();
}

export function initImport() {
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-imp]'); if (!b || b.disabled) return;
    const a = b.dataset.imp;
    if (a === 'preview') preview();
    else if (a === 'commit') commit();
    else if (a === 'again') { reset(); I.file = null; draw(); }
  });
  document.addEventListener('change', (e) => {
    const t = e.target;
    if (t.id === 'imp_file') {
      const f = t.files?.[0]; reset(); I.file = null;
      if (!f) return draw();
      if (f.size > 8 * 1024 * 1024) { I.err = 'The file is larger than 8 MB. Export active and inactive patients separately.'; return draw(); }
      const rd = new FileReader();
      rd.onload = () => { I.file = { name: f.name, dataUrl: String(rd.result) }; draw(); };
      rd.onerror = () => { I.err = 'The file could not be read.'; draw(); };
      rd.readAsDataURL(f);
    } else if (t.dataset.impmap !== undefined) { if (t.value) I.map[t.dataset.impmap] = t.value; else delete I.map[t.dataset.impmap]; preview(); }
    else if (t.id === 'imp_status') { I.status = t.value; draw(); }
    else if (t.id === 'imp_filter') { I.filter = t.value; draw(); }
    else if (t.id === 'imp_all') { I.pick = new Set(t.checked ? I.rows.filter((r) => r.status === 'ready').map((r) => r.row) : []); draw(); }
    else if (t.dataset.improw) { const n = +t.dataset.improw; t.checked ? I.pick.add(n) : I.pick.delete(n); draw(); }
  });
}

/* chart card: TherapyNotes details PEHR has no form field for */
const L = { middleName: 'Middle name', suffix: 'Suffix', preferredName: 'Preferred name', maritalStatus: 'Marital status', employmentStatus: 'Employment', relationshipToInsured: 'Relationship to insured', payerAsListed: 'Payer as listed', insuredIdAsListed: 'Insured\'s ID as listed', genderIdentity: 'Gender identity', sexualOrientation: 'Sexual orientation', race: 'Race', ethnicity: 'Ethnicity', languages: 'Languages', religion: 'Religious affiliation', textMessages: 'Text messages', clinicians: 'Clinicians', lastAppt: 'Last appointment', nextAppt: 'Next appointment', nextApptWith: 'Next appointment with', country: 'Country' };
const PH = { home: 'Home', mobile: 'Mobile', work: 'Work', other: 'Other' };
export function extCard(p) {
  const x = p?.ext; if (!x || !p.source) return '';
  const rows = Object.entries(L).filter(([k]) => x[k]).map(([k, l]) => [l, esc(x[k])]);
  const ph = x.phones || {};
  const phones = Object.keys(PH).filter((k) => ph[k]).map((k) => `${PH[k]}: ${esc(ph[k])}${ph[k + 'Msg'] ? ` <span class="note-s">(${esc(ph[k + 'Msg'])})</span>` : ''}`);
  if (phones.length) rows.splice(rows.filter(([l]) => /name|Suffix/.test(l)).length, 0, ['Phones', phones.join('<br>') + (ph.preferred ? `<div class="note-s">Preferred: ${esc(ph.preferred)}</div>` : '')]);
  if (x.otherCoverage?.length) rows.push(['Other coverage', x.otherCoverage.map((c) => `${esc(c.rank)}: ${esc(c.payer)}${c.id ? ' · ' + esc(c.id) : ''}`).join('<br>')]);
  return `<div class="card" style="margin-top:14px"><h2>From ${esc(p.source)}</h2><table data-nosort><tbody>${rows.map(([l, v]) => `<tr><td style="width:190px">${l}</td><td>${v}</td></tr>`).join('')}</tbody></table>${x.comments ? `<h3 style="margin:12px 0 6px">Comments</h3><div style="white-space:pre-wrap">${esc(x.comments)}</div>` : ''}<p class="note-s">Imported ${x.importedAt ? new Date(x.importedAt).toLocaleDateString() : ''}. Read-only copy of the ${esc(p.source)} record; update the chart's own fields with Edit demographics.</p></div>`;
}
