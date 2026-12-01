/**
 * Faxed prescriptions (Fax.Plus stubbed). The API part needs TEST_FAX_DATABASE_URL pointing to an EMPTY
 * database. All data is fictional; nothing is faxed.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { PDFDocument } from 'pdf-lib';
import * as D from '../../shared/drugs.js';

describe('fax helpers', () => {
  it('spots controlled substances by name', () => {
    for (const n of ['Morphine sulfate ER', 'oxyCODONE', 'Norco', 'lorazepam', 'Tylenol with Codeine #3', 'tramadol HCl', 'zolpidem', 'pregabalin', 'Adderall XR', 'testosterone cypionate'])
      expect(D.controlledSchedule(n), n).not.toBe('');
    for (const n of ['cephalexin', 'mupirocin', 'metformin', 'promethazine', 'silver sulfadiazine', 'doxycycline', 'gabapentin'])
      expect(D.controlledSchedule(n), n).toBe('');
  });
  it('formats quantities, fax numbers and Fax.Plus results', () => {
    expect(D.qtyWords('40')).toBe('40 (forty)');
    expect(D.qtyWords('115')).toBe('115 (one hundred fifteen)');
    expect(D.qtyWords('2.5')).toBe('2.5');
    expect(D.e164('713-555-0100')).toBe('+17135550100');
    expect(D.e164('555-0100')).toBe('');
    expect(D.fmtPhone('+17135550100')).toBe('(713) 555-0100');
  });
});

const url = process.env.TEST_FAX_DATABASE_URL;
const d = url ? describe : describe.skip;
const MD = '00000000-0000-4000-8000-000000000001', NP = '00000000-0000-4000-8000-000000000002', RN = '00000000-0000-4000-8000-000000000003', BILL = '00000000-0000-4000-8000-000000000005';
// a tiny white PNG standing in for a drawn signature
const SIG = 'data:image/png;base64,' + 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

d('faxed prescriptions API', () => {
  let app: any, pool: any, F: any;
  const cookies: Record<string, string> = {};
  const as = (who: string) => async (method: string, u: string, body?: any) => {
    const r = await app.inject({ method, url: u, headers: { cookie: cookies[who], 'x-requested-with': 'velox', 'content-type': 'application/json' }, payload: body === undefined ? (method === 'GET' ? undefined : '{}') : JSON.stringify(body) });
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.rawPayload, headers: r.headers };
  };
  const md = as(MD), np = as(NP), rn = as(RN), bill = as(BILL);
  let pid = '', ph = '';
  const sent: { to: string; bytes: number; tag: string }[] = [];
  let next: 'ok' | 'fail' = 'ok', result: 'sending' | 'sent' | 'failed' = 'sent';

  beforeAll(async () => {
    Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: url, SESSION_KEY: randomBytes(32).toString('base64'), AUTH_MODE: 'dev', STORAGE_DRIVER: 'local', LOCAL_FILE_DIR: '/tmp/velox-test-files-fax', LOG_LEVEL: 'warn', APP_ORIGIN: 'http://localhost:8080' });
    pool = (await import('../src/db.js')).pool;
    await (await import('../src/migrate.js')).migrate(() => {});
    const { loadDemo } = await import('../src/demo.js');
    const c = await pool.connect();
    try { await c.query('BEGIN'); await loadDemo(c, { id: null, name: 'test', role: '', ip: '', ua: '' } as any); await c.query('COMMIT'); } finally { c.release(); }
    await pool.query('UPDATE users SET is_admin=true WHERE id=$1', [MD]);
    F = await import('../src/faxrx.js');
    F.setFaxApiForTests({
      async send(pdf: Buffer, to: string, tag: string) { if (next === 'fail') throw new Error('Fax.Plus 500: busy'); sent.push({ to, bytes: pdf.length, tag }); return 'fx' + sent.length; },
      async status() { return { status: result, error: result === 'failed' ? 'no answer' : '' }; },
    });
    app = await (await import('../src/server.js')).build();
    for (const id of [MD, NP, RN, BILL]) {
      const r = await app.inject({ method: 'POST', url: '/auth/dev-login', headers: { 'x-requested-with': 'velox', 'content-type': 'application/json' }, payload: JSON.stringify({ id }) });
      cookies[id] = String(r.headers['set-cookie']).split(';')[0];
    }
    pid = (await pool.query("SELECT id FROM patients WHERE last_name='Delgado'")).rows[0].id;
  }, 60000);
  afterAll(async () => { F?.setFaxApiForTests(null); await app?.close(); await pool?.end(); });

  const rx = (o: any = {}) => ({ drug: 'cephalexin', strength: '500 mg', form: 'Capsule', route: 'By mouth', rxcui: '309114', directions: 'Take 1 capsule by mouth 4 times daily for 10 days', quantity: '40', unit: 'capsules',
    refills: '0', daysSupply: 10, indication: 'F41.1 Generalized anxiety disorder', daw: false, note: '', pharmacyId: ph, setPreferred: true, prescriberId: MD, notControlled: true, ...o });

  it('reads Fax.Plus results', () => {
    expect(F.mapFaxStatus('success')).toEqual({ status: 'sent', error: '' });
    expect(F.mapFaxStatus('in_progress').status).toBe('sending');
    expect(F.mapFaxStatus('failed_user_busy')).toEqual({ status: 'failed', error: 'the line was busy' });
    expect(F.mapFaxStatus('failed_something_odd').error).toBe('something odd');
  });

  it('is off until an administrator turns it on; modes are limited per site', async () => {
    expect((await md('GET', '/api/fax/status')).body).toMatchObject({ mode: 'off', enabled: false, canSign: true, hasSignature: false });
    expect((await rn('PUT', '/api/admin/fax', { mode: 'practice' })).status).toBe(403);
    expect((await md('PUT', '/api/admin/fax', { mode: 'live', from: '7135550199' })).body.error).toMatch(/token/);
    expect((await md('PUT', '/api/admin/fax', { mode: 'test', token: 'pat_x', testTo: '' })).body.error).toMatch(/test fax number/);
    expect((await md('PUT', '/api/admin/fax', { mode: 'practice', from: '(713) 555-0199' })).status).toBe(200);
    const a = (await md('GET', '/api/admin/fax')).body;
    expect(a.settings).toMatchObject({ mode: 'practice', from: '+17135550199', hasToken: false });
    expect(JSON.stringify(a)).not.toContain('pat_x');
  });

  it('adds pharmacies only with a confirmed fax number', async () => {
    expect((await rn('POST', '/api/pharmacies', { name: 'Beechnut Pharmacy', fax: '713-555-0142', faxConfirm: '713-555-0143' })).body.error).toMatch(/do not match/);
    expect((await rn('POST', '/api/pharmacies', { name: 'Beechnut Pharmacy', fax: '555-0142', faxConfirm: '555-0142' })).body.error).toMatch(/10 digits/);
    const r = await rn('POST', '/api/pharmacies', { name: 'Beechnut Pharmacy', street: '100 Test St', city: 'Houston', zip: '77083', phone: '713-555-0141', fax: '713-555-0142', faxConfirm: '(713) 555-0142' });
    expect(r.status).toBe(200); ph = r.body.id;
    expect(r.body).toMatchObject({ fax: '+17135550142', faxShown: '(713) 555-0142' });
    expect((await md('POST', '/api/pharmacies', { name: 'Dup', fax: '7135550142', faxConfirm: '7135550142' })).status).toBe(409);
    expect((await rn('PUT', '/api/pharmacies/' + ph, { name: 'X', fax: '7135550142' })).status).toBe(403);
    expect((await bill('GET', '/api/pharmacies?q=beech')).body.map((x: any) => x.name)).toEqual(['Beechnut Pharmacy']);
  });

  it('refuses controlled substances and needs the attestation', async () => {
    const r = await md('POST', `/api/patients/${pid}/faxrx`, rx({ drug: 'oxycodone', strength: '5 mg' }));
    expect(r.status).toBe(400); expect(r.body.error).toMatch(/controlled substance/);
    expect((await md('POST', `/api/patients/${pid}/faxrx`, rx({ notControlled: false }))).body.error).toMatch(/controlled substance/);
    expect((await bill('POST', `/api/patients/${pid}/faxrx`, rx())).status).toBe(403);
  });

  it('a clinician prepares it; only the prescriber signs; signing needs password and signature', async () => {
    const r = await rn('POST', `/api/patients/${pid}/faxrx`, rx());
    expect(r.status).toBe(200);
    const id = r.body.id, row = r.body.prescriptions.find((x: any) => x.id === id);
    expect(row).toMatchObject({ channel: 'fax', status: 'Draft', drug: 'cephalexin', fax: { to: '+17135550142', preparedBy: expect.any(String) } });
    expect(r.body.pharmacyId).toBe(ph);
    const prev = await rn('GET', `/api/prescriptions/${id}/pdf`);
    expect(prev.status).toBe(200); expect(prev.headers['content-type']).toBe('application/pdf');
    expect((await PDFDocument.load(prev.body)).getPageCount()).toBe(1);
    expect((await rn('POST', `/api/prescriptions/${id}/sign`, { password: 'x' })).status).toBe(403); // a therapist can't sign
    expect((await np('POST', `/api/prescriptions/${id}/sign`, {})).body.error).toMatch(/Only/);
    expect((await md('POST', `/api/prescriptions/${id}/sign`, {})).body.error).toMatch(/signature/);
    expect((await md('POST', `/api/prescriptions/${id}/sign`, { signature: 'data:image/gif;base64,AAAA' })).status).toBe(400);
    const s = await md('POST', `/api/prescriptions/${id}/sign`, { signature: SIG, license: 'TX-Q1234' });
    expect(s.status).toBe(200);
    const done = s.body.prescriptions.find((x: any) => x.id === id);
    expect(done).toMatchObject({ status: 'Signed', fax: { status: 'sent', mode: 'practice', hasPdf: true } }); // practice: delivered at once
    expect(s.body.meds.find((m: any) => m.prescriptionId === id)).toMatchObject({ name: 'cephalexin', strength: '500 mg', source: 'prescribed', status: 'active' });
    expect((await pool.query('SELECT to_fax FROM mock_faxes')).rows).toEqual([{ to_fax: '+17135550142' }]);
    expect(sent).toEqual([]); // practice never reaches Fax.Plus
    expect((await md('GET', '/api/fax/status')).body).toMatchObject({ hasSignature: true, license: 'TX-Q1234' });
  });

  it('a signed prescription and its PDF are locked; void stops the medication', async () => {
    const id = (await pool.query("SELECT id FROM prescriptions WHERE status='Signed'")).rows[0].id;
    await expect(pool.query("UPDATE prescriptions SET quantity='400' WHERE id=$1", [id])).rejects.toThrow(/locked/);
    await expect(pool.query("UPDATE prescriptions SET status='Draft' WHERE id=$1", [id])).rejects.toThrow(/locked/);
    await expect(pool.query('DELETE FROM prescriptions WHERE id=$1', [id])).rejects.toThrow(/locked/);
    await expect(pool.query("UPDATE prescription_pdfs SET sha256='x' WHERE prescription_id=$1", [id])).rejects.toThrow(/locked/);
    const pdf1 = (await md('GET', `/api/prescriptions/${id}/pdf`)).body, pdf2 = (await bill('GET', `/api/prescriptions/${id}/pdf`)).body;
    expect(Buffer.compare(pdf1, pdf2)).toBe(0); // the stored document, not a rebuild
    expect((await rn('POST', `/api/prescriptions/${id}/void`, { reason: 'wrong strength' })).status).toBe(403);
    const v = await md('POST', `/api/prescriptions/${id}/void`, { reason: 'wrong strength' });
    expect(v.body.prescriptions.find((x: any) => x.id === id).fax.voided.reason).toBe('wrong strength');
    expect(v.body.meds.find((m: any) => m.prescriptionId === id).status).toBe('discontinued');
    await expect(pool.query("UPDATE prescriptions SET status='Signed' WHERE id=$1", [id])).rejects.toThrow(/locked/);
    const log = (await pool.query("SELECT action FROM audit_log WHERE action ILIKE '%prescription%' ORDER BY id")).rows.map((r: any) => r.action);
    expect(log).toEqual(expect.arrayContaining(['Prescription written (to fax)', 'Prescription signed', 'Prescription faxed', 'Prescription voided']));
  });

  it('test mode sends only to the test number; failures can be faxed again; status is checked', async () => {
    await md('PUT', '/api/admin/fax', { mode: 'test', token: 'pat_test_token', testTo: '281-555-0177', from: '7135550199' });
    const id = (await md('POST', `/api/patients/${pid}/faxrx`, rx({ drug: 'mupirocin', strength: '2 %', form: 'Ointment', quantity: '22', unit: 'grams' }))).body.id;
    next = 'fail';
    const s = await md('POST', `/api/prescriptions/${id}/sign`, {});
    expect(s.body.prescriptions.find((x: any) => x.id === id).fax).toMatchObject({ status: 'failed', error: expect.stringMatching(/busy/), mode: 'test' });
    next = 'ok'; result = 'sending';
    const r = await rn('POST', `/api/prescriptions/${id}/fax`);
    expect(r.body.prescriptions.find((x: any) => x.id === id).fax.status).toBe('sending');
    expect(sent.at(-1)).toMatchObject({ to: '+12815550177', tag: expect.stringMatching(/^Velox Rx [0-9A-F]{8}$/) }); // no patient name in Fax.Plus
    expect((await rn('POST', `/api/prescriptions/${id}/fax`)).status).toBe(409);
    result = 'sent';
    const c = await bill('POST', `/api/patients/${pid}/faxrx/check`);
    expect(c.body.prescriptions.find((x: any) => x.id === id).fax).toMatchObject({ status: 'sent', tries: 2 });
  });

  it('a nurse practitioner needs the delegating physician on the prescription', async () => {
    const id = (await rn('POST', `/api/patients/${pid}/faxrx`, rx({ drug: 'doxycycline hyclate', prescriberId: NP }))).body.id;
    expect((await np('POST', `/api/prescriptions/${id}/sign`, { signature: SIG })).body.error).toMatch(/delegating physician/);
    const ok = await np('POST', `/api/prescriptions/${id}/sign`, { signature: SIG, delegating: 'Elena Ruiz, MD · 13625 Beechnut St, Houston TX · (832) 802-0033' });
    expect(ok.body.prescriptions.find((x: any) => x.id === id).status).toBe('Signed');
    const pdf = (await np('GET', `/api/prescriptions/${id}/pdf`)).body as Buffer;
    expect(pdf.length).toBeGreaterThan(1500);
  });

  it('prints for an ink signature (any fax mode); records it as faxed by staff or given to the patient', async () => {
    await md('PUT', '/api/admin/fax', { mode: 'off' });
    expect((await rn('POST', `/api/patients/${pid}/faxrx`, rx({ drug: 'lorazepam', delivery: 'paper' }))).body.error).toMatch(/controlled substance/);
    expect((await rn('POST', `/api/patients/${pid}/faxrx`, rx({ delivery: 'faxplus' }))).body.error).toMatch(/turned off/);
    const r = await rn('POST', `/api/patients/${pid}/faxrx`, rx({ drug: 'silver sulfadiazine', strength: '1 %', form: 'Cream', unit: 'grams', quantity: '50', delivery: 'paper', pharmacyId: '' }));
    expect(r.body.error).toBeUndefined();
    const id = r.body.id, row = r.body.prescriptions.find((x: any) => x.id === id);
    expect(row).toMatchObject({ channel: 'paper', status: 'Printed', fax: { hasPdf: true, delivered: null, to: '' } });
    expect(r.body.meds.some((m: any) => m.prescriptionId === id)).toBe(false); // on the list once sent
    const dl = await bill('GET', `/api/prescriptions/${id}/pdf?download=1`);
    expect(dl.headers['content-disposition']).toMatch(/^attachment; filename="Rx-Delgado-\d{4}-\d{2}-\d{2}-silver-sulfadiazine\.pdf"$/);
    expect((await PDFDocument.load(dl.body)).getPageCount()).toBe(1);
    await expect(pool.query("UPDATE prescriptions SET quantity='500' WHERE id=$1", [id])).rejects.toThrow(/locked/); // the paper matches the record
    expect((await rn('POST', `/api/prescriptions/${id}/delivered`, { how: 'hand' })).body.error).toMatch(/ink/);
    expect((await rn('POST', `/api/prescriptions/${id}/delivered`, { how: 'fax', inkSigned: true })).body.error).toMatch(/No pharmacy/);
    const d = await rn('POST', `/api/prescriptions/${id}/delivered`, { how: 'hand', note: 'given to daughter', inkSigned: true });
    expect(d.body.error).toBeUndefined();
    expect(d.body.prescriptions.find((x: any) => x.id === id).fax.delivered).toMatchObject({ how: 'hand', note: 'given to daughter' });
    expect(d.body.meds.find((m: any) => m.prescriptionId === id)).toMatchObject({ name: 'silver sulfadiazine', source: 'prescribed', status: 'active' });
    expect((await rn('POST', `/api/prescriptions/${id}/delivered`, { how: 'hand', inkSigned: true })).status).toBe(409);
    expect((await rn('POST', `/api/prescriptions/${id}/void`, { reason: 'wrong strength' })).status).toBe(403); // sent: prescribers only
    expect((await md('POST', `/api/prescriptions/${id}/void`, { reason: 'wrong strength' })).body.meds.find((m: any) => m.prescriptionId === id).status).toBe('discontinued');
    // with a pharmacy: faxed by staff
    const id2 = (await rn('POST', `/api/patients/${pid}/faxrx`, rx({ drug: 'mupirocin', strength: '2 %', delivery: 'paper' }))).body.id;
    const d2 = await rn('POST', `/api/prescriptions/${id2}/delivered`, { how: 'fax', inkSigned: true });
    expect(d2.body.prescriptions.find((x: any) => x.id === id2).fax.delivered.how).toBe('fax');
    expect((await rn('POST', `/api/prescriptions/${id2}/fax`)).status).toBe(404); // Fax.Plus resend is for Fax.Plus prescriptions
    const log = (await pool.query("SELECT detail FROM audit_log WHERE action='Printed prescription sent' ORDER BY id DESC LIMIT 1")).rows[0].detail;
    expect(log).toMatch(/signed in ink by .* · faxed by staff to Beechnut Pharmacy \(\(713\) 555-0142\)/);
  });

  it('Schedule III–V: printed only, with every Texas element; Schedule II never', async () => {
    const cs = (o: any = {}) => rx({ drug: 'clonazepam', strength: '0.5 mg', form: 'Tablet', unit: 'tablets', quantity: '30', refills: '2', directions: 'Take 1 tablet by mouth twice daily as needed for anxiety', schedule: 'IV', notControlled: undefined, delivery: 'paper', csBasis: 'waiver', pmpChecked: true, ...o });
    // Schedule II: never printed or faxed
    expect((await md('POST', `/api/patients/${pid}/faxrx`, rx({ drug: 'Adderall XR', strength: '20 mg', schedule: 'II', notControlled: undefined, delivery: 'paper' }))).body.error).toMatch(/official Texas/);
    // controlled: not signed and faxed from the EHR
    expect((await md('POST', `/api/patients/${pid}/faxrx`, cs({ delivery: 'faxplus' }))).body.error).toMatch(/ink signature/);
    // the prescriber's DEA number and waiver must be on file
    expect((await md('POST', `/api/patients/${pid}/faxrx`, cs())).body.error).toMatch(/DEA number/);
    expect((await md('PUT', `/api/admin/erx/prescribers/${MD}`, { deaNumber: 'AB1234567' })).body.error).toMatch(/not valid/);
    expect((await md('PUT', `/api/admin/erx/prescribers/${MD}`, { deaNumber: 'AB1234563', licenseNo: 'Q1234' })).status).toBe(200);
    expect((await md('POST', `/api/patients/${pid}/faxrx`, cs())).body.error).toMatch(/waiver/);
    expect((await md('POST', `/api/patients/${pid}/faxrx`, cs({ csBasis: '' }))).body.error).toMatch(/Choose why/);
    const until = new Date(Date.now() + 200 * 864e5).toISOString().slice(0, 10);
    expect((await md('PUT', `/api/admin/erx/prescribers/${MD}`, { deaNumber: 'AB1234563', licenseNo: 'Q1234', eprxWaiverUntil: until })).status).toBe(200);
    // PMP check, refills, intended use
    expect((await md('POST', `/api/patients/${pid}/faxrx`, cs({ pmpChecked: false }))).body.error).toMatch(/Prescription Monitoring Program/);
    expect((await md('POST', `/api/patients/${pid}/faxrx`, cs({ refills: '6' }))).body.error).toMatch(/at most 5 refills/);
    expect((await md('POST', `/api/patients/${pid}/faxrx`, cs({ indication: '' }))).body.error).toMatch(/intended use/);
    // the schedule can't be hidden: the name is checked
    expect((await md('POST', `/api/patients/${pid}/faxrx`, cs({ schedule: 'none' }))).body.error).toMatch(/Schedule IV/);
    const ok = await md('POST', `/api/patients/${pid}/faxrx`, cs());
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const row = (await pool.query('SELECT schedule, cs_basis, pmp_checked_at, status FROM prescriptions WHERE id=$1', [ok.body.id])).rows[0];
    expect(row).toMatchObject({ schedule: 'IV', cs_basis: 'waiver', status: 'Printed' }); expect(row.pmp_checked_at).toBeTruthy();
    const pdf = await md('GET', `/api/prescriptions/${ok.body.id}/pdf`);
    const raw = (await pdf.body).toString('latin1');
    expect(pdf.status).toBe(200);
    const doc = await PDFDocument.load(pdf.body); expect(doc.getPageCount()).toBe(1);
    // text is in content streams; check via the API row and PDF size rather than parsing glyphs
    expect(raw.length).toBeGreaterThan(1500);
    // intended use withheld is allowed; Schedule V pregabalin needs no PMP check
    expect((await md('POST', `/api/patients/${pid}/faxrx`, cs({ drug: 'pregabalin', strength: '75 mg', schedule: 'V', pmpChecked: false, indication: '', indicationWithheld: true }))).status).toBe(200);
  });

  it('demo purge removes faxed prescriptions and their PDFs', async () => {
    const { purgeDemo } = await import('../src/demo.js');
    const c = await pool.connect();
    try { await c.query('BEGIN'); await purgeDemo(c, { id: null, name: 'test', role: '', ip: '', ua: '' } as any); await c.query('COMMIT'); } finally { c.release(); }
    expect((await pool.query('SELECT count(*)::int n FROM prescription_pdfs')).rows[0].n).toBe(0);
  });
});
