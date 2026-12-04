/**
 * Psychiatric workflows against a real PostgreSQL database: demo data, role-filtered charts, notes and signing,
 * psychotherapy-note privacy, assessments, forms, scheduling, Stedi (simulated) eligibility → claim → 277CA → 835,
 * the patient portal, the AI scribe stand-in, the webhook guard and the go-live purge.
 * Set TEST_DATABASE_URL to an EMPTY database. Skipped otherwise. All data is fictional.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';

const url = process.env.TEST_DATABASE_URL;
const d = url ? describe : describe.skip;
const ADMIN = '00000000-0000-4000-8000-0000000000a1';
const SIG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

d('psychiatric EHR workflows', () => {
  let app: any, pool: any, D: any, ip = 1;
  const client = () => {
    let cookies: Record<string, string> = {}; const addr = `10.1.0.${ip++}`;
    const fn = async (method: string, path: string, body?: any, headers: Record<string, string> = {}) => {
      const r = await app.inject({ method, url: path, remoteAddress: addr, headers: { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; '), 'x-requested-with': 'velox', ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers }, payload: body === undefined ? undefined : JSON.stringify(body) });
      for (const sc of ([] as string[]).concat((r.headers['set-cookie'] as any) ?? [])) { const [kv] = sc.split(';'); const i = kv.indexOf('='); cookies[kv.slice(0, i)] = kv.slice(i + 1); }
      return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
    };
    return fn;
  };
  const as = async (uid: string) => { const c = client(); expect((await c('POST', '/auth/dev-login', { id: uid })).status).toBe(200); return c; };
  let admin: any, md: any, ther: any, front: any, bill: any, np: any, pid: Record<string, string> = {};

  beforeAll(async () => {
    Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: url, SESSION_KEY: randomBytes(32).toString('base64'), AUTH_MODE: 'dev', STORAGE_DRIVER: 'local', LOCAL_FILE_DIR: '/tmp/pehr-test-files', LOG_LEVEL: 'warn', STEDI_MODE: 'simulate', STEDI_WEBHOOK_SECRET: 'webhook-secret-for-tests-000000', AI_PROVIDER: 'simulate', APP_ORIGIN: 'http://localhost' });
    pool = (await import('../src/db.js')).pool;
    await (await import('../src/migrate.js')).migrate(() => {});
    await pool.query(`INSERT INTO users(id,name,cred,role,is_admin) VALUES ($1,'Test Admin','MD','MD',true) ON CONFLICT DO NOTHING`, [ADMIN]);
    D = (await import('../src/demo.js')).DEMO_IDS;
    app = await (await import('../src/server.js')).build();
    admin = await as(ADMIN);
    const r = await admin('POST', '/api/admin/demo/load');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.patients).toBe(6);
    [md, ther, front, bill, np] = await Promise.all([as(D.md), as(D.ther), as(D.front), as(D.bill), as(D.np)]);
    for (const p of (await md('GET', '/api/patients')).body) pid[p.first] = p.id;
  });
  afterAll(async () => { await app?.close(); await pool?.end(); });

  it('boots the client and the dashboard', async () => {
    const me = await md('GET', '/api/me');
    expect(me.body.user.role).toBe('MD');
    expect(me.body.stedi.mode).toBe('simulate');
    const dash = await md('GET', '/api/dashboard');
    expect(dash.body.appts.length).toBeGreaterThanOrEqual(6);
    expect(dash.body.counts.tasks).toBeGreaterThan(0);
  });

  it('filters the chart by role', async () => {
    const full = (await md('GET', `/api/patients/${pid.Keisha}`)).body;
    expect(full.notes.some((n: any) => n.status === 'draft')).toBe(true);
    expect(full.assess.length).toBeGreaterThan(0);
    const b = (await bill('GET', `/api/patients/${pid.Keisha}`)).body;
    expect(b.notes.every((n: any) => n.status === 'signed')).toBe(true);
    expect(b.notes[0].data.mse_mood).toBeUndefined();
    expect(b.assess).toEqual([]);
    const f = (await front('GET', `/api/patients/${pid.Keisha}`)).body;
    expect(f.notes).toEqual([]);
    expect(f.claims.length).toBeGreaterThan(0);
    expect((await bill('PUT', `/api/patients/${pid.Keisha}`, {})).status).toBe(403);
  });

  it('writes, validates and signs a therapy note; keeps the psychotherapy note private', async () => {
    const appts = (await ther('GET', '/api/schedule')).body;
    const a = appts.find((x: any) => x.pid === pid.Maria);
    const n = (await ther('POST', `/api/patients/${pid.Maria}/notes`, { type: 'THER', apptId: a.id })).body;
    expect(n.data.mode).toBe('Telehealth — video');
    let s = await ther('POST', `/api/notes/${n.id}/sign`, { version: n.version, attest: true });
    expect(s.status).toBe(422);
    expect(s.body.issues.join(' ')).toMatch(/Mental status/);
    const data = { ...n.data, stype: 'Individual', start: '09:00', end: '09:56', tele_loc: 'Home', focus: ['Depression'], modality: ['CBT'], progress: 'Some progress',
      mse_app: 'Casually dressed', mse_mood: 'Depressed', mse_orient: 'Alert and oriented x4', risk_si: 'Denies', risk_hi: 'Denies', risk_level: 'Low', bogus: 'dropped' };
    const saved = await ther('PUT', `/api/notes/${n.id}`, { version: n.version, data, psynote: 'Private process notes — transference themes.' });
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect(saved.body.data.bogus).toBeUndefined();
    expect(saved.body.cpt).toEqual(['90837']);
    expect(saved.body.issues).toEqual([]);
    // Someone else cannot edit the draft or read the psychotherapy note.
    expect((await md('PUT', `/api/notes/${n.id}`, { version: saved.body.version, data })).status).toBe(403);
    expect((await md('GET', `/api/notes/${n.id}`)).body.psy).toEqual({ mine: false, exists: true });
    s = await ther('POST', `/api/notes/${n.id}/sign`, { version: saved.body.version, attest: true });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.status).toBe('signed');
    expect(s.body.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(s.body.text).not.toContain('transference');
    expect(s.body.psy).toEqual({ mine: true, text: 'Private process notes — transference themes.' });
    // Locked: no edits, addenda only; DB trigger also blocks direct updates.
    expect((await ther('PUT', `/api/notes/${n.id}`, { version: s.body.version, data })).status).toBe(409);
    expect((await ther('POST', `/api/notes/${n.id}/addenda`, { text: 'Patient called after session; no safety concerns.' })).status).toBe(200);
    await expect(pool.query("UPDATE notes SET note_text='x' WHERE id=$1", [n.id])).rejects.toThrow(/locked/);
    const cl = (await bill('GET', `/api/billing/claims?pid=${pid.Maria}&status=All`)).body.find((x: any) => x.noteId === n.id);
    expect(cl.status).toBe('Ready');
    expect(cl.pos).toBe('10'); expect(cl.mod).toBe('95');
    expect(cl.charge).toBe(180);
  });

  it('requires a safety plan when SI is present and flags high risk', async () => {
    const n = (await md('POST', `/api/patients/${pid.Darnell}/notes`, { type: 'MED' })).body;
    const data = { ...n.data, mode: 'In person', mdm: 'Moderate', mse_app: 'Casually dressed', mse_mood: 'Depressed', mse_orient: 'Alert and oriented x4', risk_si: 'Active, without plan', risk_hi: 'Denies', risk_level: 'High' };
    const sv = await md('PUT', `/api/notes/${n.id}`, { version: n.version, data });
    expect(sv.body.issues.join(' ')).toMatch(/Safety plan/);
    const sv2 = await md('PUT', `/api/notes/${n.id}`, { version: sv.body.version, data: { ...data, risk_sp: true, risk_988: true } });
    expect(sv2.body.issues).toEqual([]);
    expect((await md('POST', `/api/notes/${n.id}/sign`, { version: sv2.body.version, attest: true })).status).toBe(200);
    const chart = (await md('GET', `/api/patients/${pid.Darnell}`)).body;
    expect(chart.patient.risk).toBe('High');
    expect((await md('GET', '/api/tasks')).body.some((t: any) => t.pid === pid.Darnell && t.type === 'High risk follow-up')).toBe(true);
  });

  it('blocks therapists from medication notes and enforces the PMP check', async () => {
    expect((await ther('POST', `/api/patients/${pid.Maria}/notes`, { type: 'MED' })).status).toBe(403);
    const n = (await np('POST', `/api/patients/${pid.Keisha}/notes`, { type: 'MED' })).body;
    const sv = await np('PUT', `/api/notes/${n.id}`, { version: n.version, data: { ...n.data, mode: 'In person', mdm: 'Low' } });
    expect(sv.body.issues.join(' ')).toMatch(/Texas PMP/);
  });

  it('scores assessments on the server and opens a task for PHQ-9 item 9', async () => {
    const r = await md('POST', `/api/patients/${pid.Thomas}/assessments`, { type: 'PHQ9', answers: [2, 2, 2, 2, 1, 1, 1, 1, 1] });
    expect(r.body.score).toBe(13); expect(r.body.band).toBe('Moderate');
    expect(r.body.flag).toMatch(/C-SSRS/);
    expect((await md('POST', `/api/patients/${pid.Thomas}/assessments`, { type: 'PHQ9', answers: [9, 0] })).status).toBe(400);
    expect((await front('POST', `/api/patients/${pid.Thomas}/assessments`, { type: 'GAD7', answers: [0, 0, 0, 0, 0, 0, 0] })).status).toBe(403);
  });

  it('signs and supersedes consent forms; signed forms are immutable', async () => {
    const tele = { emergency: 'x' };
    const miss = await front('POST', `/api/patients/${pid.Priya}/forms`, { form: 'tele', data: tele, signer: { type: 'Patient', name: '', rel: '' } });
    expect(miss.status).toBe(422);
    const fdef = (await import('../../shared/psych.js')).formRef('tele') as any;
    const data: any = {};
    for (const s of fdef.secs) for (const f of s.f) { if (f.t === 'ack') data[f.k] = true; else if (f.t === 'sel') data[f.k] = (typeof f.o === 'function' ? f.o({}, {}) : f.o)[0]; else if (f.t === 'yn') data[f.k] = 'Yes'; else if (f.t === 'multi') data[f.k] = [f.o[0]]; else if (f.t !== 'p') data[f.k] = f.t === 'date' ? '2026-01-01' : 'Test'; }
    const ok = await front('POST', `/api/patients/${pid.Priya}/forms`, { form: 'tele', data, signer: { type: 'Patient', name: 'Priya Natarajan', rel: '' }, sig: SIG });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    const again = await front('POST', `/api/patients/${pid.Priya}/forms`, { form: 'tele', data, signer: { type: 'Patient', name: 'Priya Natarajan', rel: '' }, sig: SIG });
    const forms = (await front('GET', `/api/patients/${pid.Priya}`)).body.forms.filter((f: any) => f.key === 'tele');
    expect(forms.map((f: any) => f.status).sort()).toEqual(['Signed', 'Superseded']);
    await expect(pool.query("UPDATE forms SET data='{}' WHERE id=$1", [again.body.id])).rejects.toThrow(/locked/);
    expect((await front('POST', `/api/forms/${again.body.id}/revoke`, { reason: 'Patient request by phone' })).body.status).toBe('Revoked');
  });

  const fill = async (fid: string, x: any = {}) => {
    const fdef = (await import('../../shared/psych.js')).formRef(fid) as any, data: any = {};
    for (const s of fdef.secs) for (const f of s.f) {
      if (f.t === 'p') continue;
      if (f.t === 'ack') data[f.k] = true; else if (f.t === 'sel') data[f.k] = (typeof f.o === 'function' ? f.o({}, x) : f.o)[0]; else if (f.t === 'yn') data[f.k] = 'No';
      else if (f.t === 'multi') data[f.k] = [f.o[0]]; else if (f.t === 'date') data[f.k] = '2026-11-02'; else if (f.t === 'init') data[f.k] = 'AB'; else data[f.k] = 'Test entry';
    }
    return data;
  };

  it('e-signs new patient forms, countersigns once, and only clinicians sign provider documents', async () => {
    const sh = await import('../../shared/psych.js');
    // every patient form and provider document validates with complete answers
    for (const F of sh.FORMS as any[]) { const { missing } = sh.validateForm(F, await fill(F.id, { meds: [{ name: 'Sertraline', strength: '50 mg' }] }), {}, { meds: [{ name: 'Sertraline', strength: '50 mg' }], dx: [] }); expect(missing, F.id).toEqual([]); }
    // controlled substance agreement: patient signs, front desk cannot countersign, prescriber countersigns once
    const csa = await front('POST', `/api/patients/${pid.Priya}/forms`, { form: 'csa', data: await fill('csa'), signer: { type: 'Patient', name: 'Priya Natarajan', rel: '' }, sig: SIG });
    expect(csa.status, JSON.stringify(csa.body)).toBe(200);
    expect(csa.body.cosignAt).toBeNull();
    expect((await md('GET', '/api/tasks')).body.some((t: any) => t.type === 'Provider signature needed' && t.pid === pid.Priya)).toBe(true);
    expect((await front('POST', `/api/forms/${csa.body.id}/cosign`, { sig: SIG })).status).toBe(403);
    expect((await ther('POST', `/api/forms/${csa.body.id}/cosign`, { sig: SIG })).status).toBe(403);
    const cs = await np('POST', `/api/forms/${csa.body.id}/cosign`, { sig: SIG });
    expect(cs.status, JSON.stringify(cs.body)).toBe(200);
    expect(cs.body.cosign.type).toBe('Provider'); expect(cs.body.cosignFile).toBeTruthy();
    expect((await md('POST', `/api/forms/${csa.body.id}/cosign`, { sig: SIG })).status).toBe(409);
    await expect(pool.query("UPDATE forms SET cosign='{}' WHERE id=$1", [csa.body.id])).rejects.toThrow(/locked/);
    expect((await md('GET', '/api/tasks')).body.some((t: any) => t.type === 'Provider signature needed' && t.pid === pid.Priya)).toBe(false);
    // provider document: front desk refused; clinician signs with name and credentials from the server
    const exc = await fill('excuse');
    expect((await front('POST', `/api/patients/${pid.Priya}/forms`, { form: 'excuse', data: exc, sig: SIG })).status).toBe(403);
    expect((await ther('POST', `/api/patients/${pid.Priya}/forms`, { form: 'excuse', data: exc, sig: '' })).status).toBe(422);
    const doc = await ther('POST', `/api/patients/${pid.Priya}/forms`, { form: 'excuse', data: exc, signer: { type: 'Patient', name: 'Spoofed', rel: '' }, sig: SIG });
    expect(doc.status, JSON.stringify(doc.body)).toBe(200);
    expect(doc.body.signer.type).toBe('Provider'); expect(doc.body.signer.name).not.toBe('Spoofed');
    expect(doc.body.signer.rel).toBe('LCSW');
  });

  it('telehealth: Doxy.me room links are checked; outside documents upload', async () => {
    const who = (await md('GET', '/api/me')).body.user.isAdmin ? md : admin;
    expect((await front('PUT', '/api/admin/telehealth', { vendor: 'doxy', plan: 'free', baa: true })).status).toBe(403);
    expect((await who('PUT', '/api/admin/telehealth', { vendor: 'doxy', plan: 'clinic', baa: true })).body.error).toMatch(/subdomain/);
    const t = await who('PUT', '/api/admin/telehealth', { vendor: 'doxy', plan: 'clinic', subdomain: 'veloxpsych', baa: true });
    expect(t.status, JSON.stringify(t.body)).toBe(200); expect(t.body.baaOn).toBeTruthy();
    expect((await ther('PUT', '/api/me/room', { url: 'https://zoom.us/j/123' })).body.error).toMatch(/Doxy.me/);
    expect((await ther('PUT', '/api/me/room', { url: 'https://doxy.me/dr-hale' })).body.error).toMatch(/letters and numbers/);
    expect((await ther('PUT', '/api/me/room', { url: 'https://veloxpsych.doxy.me/drhale' })).status).toBe(200);
    expect((await ther('PUT', '/api/me/room', { url: 'https://doxy.me/drhale' })).status).toBe(200);
    const rooms = (await who('GET', '/api/admin/telehealth')).body.rooms;
    expect(rooms.find((r: any) => r.room === 'https://doxy.me/drhale').problem).toBe('');
    // outside documents: front desk uploads a signed official form; billing can't open it
    const pdf = 'data:application/pdf;base64,' + Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF').toString('base64');
    expect((await front('POST', `/api/patients/${pid.Priya}/documents`, { title: 'FMLA WH-380-E', category: 'Nope', dataUrl: pdf })).status).toBe(400);
    const up = await front('POST', `/api/patients/${pid.Priya}/documents`, { title: 'FMLA WH-380-E signed', category: 'FMLA / leave certification', docDate: '2026-11-30', dataUrl: pdf });
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const docs = (await md('GET', `/api/patients/${pid.Priya}`)).body.documents;
    expect(docs[0]).toMatchObject({ title: 'FMLA WH-380-E signed', category: 'FMLA / leave certification', docDate: '2026-11-30', type: 'application/pdf' });
    expect((await bill('GET', `/api/files/${up.body.id}`)).status).toBe(403);
    expect((await md('GET', `/api/files/${up.body.id}`)).status).toBe(200);
  });

  it('imports a TherapyNotes patient list: preview, duplicates, problems, then only the rows chosen', async () => {
    const ExcelJS = (await import('exceljs')).default;
    const H = ['Last Name', 'First Name', 'Middle Name', 'Suffix', 'Preferred Name', 'Pronouns', 'DOB', 'Address Line 1', 'Address Line 2', 'City', 'State', 'Postal Code', 'Country', 'Email', 'Preferred Phone', 'Home Number', 'Home Messages', 'Mobile Number', 'Mobile Messages', 'Work Number', 'Work Messages', 'Other Number', 'Other Messages', 'Administrative Sex', 'Marital Status', 'Employment Status', 'Last Appt', 'Next Appt', 'Next Appt With', 'Relationship to Insured', 'Payer', "Insured's ID", 'Secondary Payer', "Secondary Insured's ID", 'Tertiary Payer', "Tertiary Insured's ID", 'Quaternary Payer', "Quaternary Insured's ID", 'Clinicians', 'Gender Identity', 'Sexual Orientation', 'Race', 'Ethnicity', 'Languages', 'Religious Affiliation', 'Text Messages', 'Comments'];
    const row = (o: Record<string, unknown>) => H.map((h) => o[h] ?? '');
    const wb = new ExcelJS.Workbook(); const ws = wb.addWorksheet('Patients List'); ws.addRow(H);
    ws.addRow(row({ 'Last Name': 'Testimport', 'First Name': 'Ana', 'Middle Name': 'Q', 'Preferred Name': 'Annie', DOB: new Date(Date.UTC(1984, 6, 4)), 'Address Line 1': '500 Elm St Apt 12', 'Address Line 2': 'C/O Rosa Diaz', City: 'Houston', State: 'Texas', 'Postal Code': 77002, Email: 'ana@example.com', 'Preferred Phone': 'Mobile', 'Mobile Number': '832.555.0199', 'Home Number': '713-555-0100', 'Administrative Sex': 'Female', Payer: 'Blue Cross Blue Shield of Texas', "Insured's ID": 'XYZ 123456', 'Secondary Payer': 'Medicaid', "Secondary Insured's ID": '555', Clinicians: 'Adaeze Rivera, MD; Marcus Hale, LCSW', Languages: 'Spanish, English', Comments: 'Prefers afternoons' }));
    ws.addRow(row({ 'Last Name': 'Natarajan', 'First Name': 'Priya', DOB: '5/15/2001' }));
    ws.addRow(row({ 'Last Name': 'Nodob', 'First Name': 'Sam' }));
    ws.addRow(row({ 'Last Name': 'Testimport', 'First Name': 'Ben', DOB: '1990-02-30' }));
    ws.addRow(row({ 'Last Name': 'Testimport', 'First Name': 'Cal', DOB: '03/09/92', Payer: 'Acme Health', "Insured's ID": 'A1', Clinicians: 'Nobody Known', 'Next Appt': '12/20/2026 10:00 AM' }));
    const dataUrl = 'data:application/vnd.openxmlformats-officedocument.spreadsheetml.sheet;base64,' + Buffer.from(await wb.xlsx.writeBuffer()).toString('base64');
    const body = { fileName: 'TN patients.xlsx', dataUrl, status: 'Active' };
    expect((await md('POST', '/api/admin/import/therapynotes/preview', body)).status).toBe(403);
    const pv = await admin('POST', '/api/admin/import/therapynotes/preview', body);
    expect(pv.status, JSON.stringify(pv.body)).toBe(200);
    const R = Object.fromEntries(pv.body.rows.map((r: any) => [r.row, r]));
    expect(R[2]).toMatchObject({ status: 'ready', dob: '1984-07-04', payer: 'BCBS of Texas', member: 'XYZ123456', phone: '(832) 555-0199', addr: '500 Elm St Apt 12, C/O Rosa Diaz, Houston, TX 77002', prescriber: 'Dr. Adaeze Rivera (demo)', therapist: 'Marcus Hale (demo)' });
    expect(R[3]).toMatchObject({ status: 'duplicate' }); expect(R[3].dupOf).toMatch(/Already in PEHR/);
    expect(R[4].status).toBe('error'); expect(R[4].problems[0]).toMatch(/Date of birth is missing/);
    expect(R[5].status).toBe('error');
    expect(R[6]).toMatchObject({ status: 'ready', dob: '1992-03-09', payer: 'Self-pay', member: '' });
    expect(R[6].warnings.join(' ')).toMatch(/Acme Health.*Self-pay/); expect(R[6].warnings.join(' ')).toMatch(/Nobody Known/); expect(R[6].warnings.join(' ')).toMatch(/isn't booked/);
    expect(pv.body.unknownClinicians).toEqual([{ key: 'nobody known', name: 'Nobody Known', rows: 1 }]);
    const npId = pv.body.clinicians.find((u: any) => u.role === 'NP').id;
    const mp = await admin('POST', '/api/admin/import/therapynotes/preview', { ...body, map: { 'nobody known': npId } });
    expect(mp.body.unknownClinicians).toEqual([]);
    expect(mp.body.rows.find((r: any) => r.row === 6).prescriber).toBe('Grace Ellis (demo)');
    expect((await admin('POST', '/api/admin/import/therapynotes', { ...body, rows: [2, 4] })).status).toBe(400);
    const go = await admin('POST', '/api/admin/import/therapynotes', { ...body, rows: [2, 6] });
    expect(go.status, JSON.stringify(go.body)).toBe(200);
    expect(go.body.imported).toHaveLength(2);
    const ch = (await md('GET', `/api/patients/${go.body.imported[0].id}`)).body.patient;
    expect(ch).toMatchObject({ first: 'Ana', last: 'Testimport', lang: 'Spanish', status: 'Active', source: 'TherapyNotes', addrParts: { line1: '500 Elm St', unit: 'Apt 12', line2: 'C/O Rosa Diaz', state: 'TX', zip: '77002' } });
    expect(ch.ext).toMatchObject({ middleName: 'Q', preferredName: 'Annie', comments: 'Prefers afternoons', phones: { home: '(713) 555-0100' }, otherCoverage: [{ rank: 'Secondary', payer: 'Medicaid', id: '555' }] });
    const again = await admin('POST', '/api/admin/import/therapynotes/preview', body);
    expect(again.body.rows.find((r: any) => r.row === 2).status).toBe('duplicate');
    const bad = await admin('POST', '/api/admin/import/therapynotes/preview', { ...body, dataUrl: 'data:text/plain;base64,' + Buffer.from('hello').toString('base64') });
    expect(bad.status).toBe(400);
    const csv = 'Last Name,First Name,DOB,Payer,Insured\'s ID\nCsvperson,Dee,1/2/1970,Aetna,W99\n';
    const pc = await admin('POST', '/api/admin/import/therapynotes/preview', { fileName: 'x.csv', dataUrl: 'data:text/csv;base64,' + Buffer.from(csv).toString('base64') });
    expect(pc.body.rows[0]).toMatchObject({ status: 'ready', dob: '1970-01-02', payer: 'Aetna', member: 'W99' });
  });

  it('addresses: lookup, structured parts with unit and C/O, one-line address kept for prescriptions', async () => {
    const sh = await import('../../shared/psych.js');
    expect(sh.composeAddr({ line1: '1200 Main St', unit: '4B', line2: 'C/O Jane Doe', city: 'Houston', state: 'tx', zip: '77002' })).toBe('1200 Main St # 4B, C/O Jane Doe, Houston, TX 77002');
    expect(sh.composeAddr({ line1: '1200 Main St', unit: 'Suite 210', line2: '', city: 'Houston', state: 'TX', zip: '77002' })).toBe('1200 Main St Suite 210, Houston, TX 77002');
    expect(sh.splitAddr('1200 Main St Apt 4, C/O Jane Doe, Houston, TX 77002')).toMatchObject({ line1: '1200 Main St', unit: 'Apt 4', line2: 'C/O Jane Doe', city: 'Houston', state: 'TX', zip: '77002' });
    expect((await md('GET', '/api/me')).body.addressLookup).toBe(true);
    const hits = (await front('GET', '/api/address/suggest?q=13625%20Beech')).body;
    expect(hits[0]).toMatchObject({ line1: '13625 Beechnut St', city: 'Houston', state: 'TX', zip: '77083' });
    expect((await front('GET', '/api/address/suggest?q=ab')).body).toEqual([]);
    const pt = (await front('GET', `/api/patients/${pid.Priya}`)).body.patient;
    const parts = { line1: '13625 Beechnut St', unit: 'Suite C', line2: 'C/O Velox', city: 'Houston', state: 'TX', zip: '77083', verified: true };
    const r = await front('PUT', `/api/patients/${pid.Priya}`, { ...pt, addrParts: parts, addr: 'ignored', prescriber: pt.prescriber || null, therapist: pt.therapist || null });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.patient.addr).toBe('13625 Beechnut St Suite C, C/O Velox, Houston, TX 77083');
    expect(r.body.patient.addrParts).toMatchObject({ unit: 'Suite C', line2: 'C/O Velox', verified: true });
    const bad = await front('PUT', `/api/patients/${pid.Priya}`, { ...r.body.patient, addrParts: { ...parts, zip: '7708' }, prescriber: pt.prescriber || null, therapist: pt.therapist || null });
    expect(bad.status).toBe(400);
  });

  it('schedules with conflict detection and status transitions', async () => {
    const day = (await import('../../shared/psych.js')).addDays(10);
    const b = { pid: pid.Aiden, date: day, time: '09:00', type: 'Medication management', mode: 'In person', prov: D.np };
    const a = await front('POST', '/api/appointments', b);
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    const c = await front('POST', '/api/appointments', { ...b, pid: pid.Thomas, time: '09:15' });
    expect(c.status).toBe(409); expect(c.body.conflict).toBe(true);
    expect((await front('POST', '/api/appointments', { ...b, prov: D.ther })).status).toBe(400); // therapist cannot do med visits
    expect((await front('POST', `/api/appointments/${a.body.id}/status`, { status: 'Completed' })).status).toBe(409);
    expect((await front('POST', `/api/appointments/${a.body.id}/status`, { status: 'Checked in' })).body.status).toBe('Checked in');
    const slots = (await front('GET', `/api/slots?prov=${D.np}&date=${day}&dur=30`)).body;
    expect(slots).not.toContain('09:00');
  });

  it('runs eligibility → claim → 277CA → 835 → patient balance (simulated Stedi)', async () => {
    await admin('PUT', '/api/admin/stedi', { ...(await admin('GET', '/api/admin/stedi')).body, npi: '1234567893', autoPost: true });
    const e = await front('POST', `/api/patients/${pid.Maria}/eligibility`, {});
    expect(e.body.status).toBe('Active'); expect(e.body.simulated).toBe(true);
    const ready = (await bill('GET', `/api/billing/claims?pid=${pid.Maria}&status=Ready`)).body[0];
    const pre = await bill('GET', `/api/claims/${ready.id}`);
    expect(pre.body.errors).toEqual([]);
    expect(pre.body.payload.billing.patientControlNumber).toBe(pre.body.pcn);
    expect((await md('POST', `/api/claims/${ready.id}/submit`, {})).status).toBe(403);
    let s = await bill('POST', `/api/claims/${ready.id}/submit`, {});
    if (s.status === 409) s = await bill('POST', `/api/claims/${ready.id}/submit`, { acceptWarnings: true });
    expect(s.status, JSON.stringify(s.body)).toBe(200);
    expect(s.body.status).toBe('Accepted');
    const before = (await bill('GET', `/api/patients/${pid.Maria}/balance`)).body.bal;
    const era = await bill('POST', '/api/billing/simulate-era', {});
    expect(era.body.claims).toBeGreaterThanOrEqual(1);
    const after = (await bill('GET', `/api/billing/claims?pid=${pid.Maria}&status=All`)).body.find((x: any) => x.id === ready.id);
    expect(after.status).toBe('Paid');
    expect(after.paid + after.pt).toBeCloseTo(after.allowed, 2);
    expect((await bill('GET', `/api/patients/${pid.Maria}/balance`)).body.bal).toBeCloseTo(before + after.pt, 2);
    const pay = await front('POST', `/api/patients/${pid.Maria}/payments`, { amount: after.pt, method: 'Card' });
    expect(pay.status).toBe(200);
    await expect(pool.query('DELETE FROM ledger WHERE patient_id=$1', [pid.Maria])).rejects.toThrow(/ledger/);
    const st = await bill('POST', `/api/claims/${ready.id}/status-check`, {});
    expect(st.body.code).toBe('F1:65');
  });

  it('corrects a denied claim back to ready', async () => {
    const den = (await bill('GET', '/api/billing/claims?status=Denied')).body[0];
    const r = await bill('POST', `/api/claims/${den.id}/correct`, {});
    expect(r.body.status).toBe('Ready');
  });

  it('rejects unauthenticated Stedi webhooks', async () => {
    const c = client();
    expect((await c('POST', '/api/stedi/webhook', { event: {} }, { 'x-requested-with': '' })).status).toBe(401);
    expect((await c('POST', '/api/stedi/webhook', { event: {} }, { 'x-velox-webhook-secret': 'wrong-secret-wrong-secret-xx' })).status).toBe(401);
    expect((await c('POST', '/api/stedi/webhook', { detail: { foo: 1 } }, { 'x-velox-webhook-secret': 'webhook-secret-for-tests-000000' })).body.ignored).toBe(true);
  });

  it('parses Stedi 277CA and 835 shapes', async () => {
    const S = await import('../src/stedi.js');
    const r277 = { transactions: [{ payers: [{ claimStatusTransactions: [{ claimStatusDetails: [{ patientClaimStatusDetails: [{ claims: [
      { claimStatus: { patientAccountNumber: 'PABC', informationClaimStatuses: [{ statusInformationActionCode: 'U', informationStatuses: [{ healthCareClaimStatusCategoryCode: 'A7', statusCode: '164', statusCodeValue: 'Entity contract/member number' }] }] } },
      { claimStatus: { patientAccountNumber: 'PDEF', informationClaimStatuses: [{ statusInformationActionCode: 'WQ', informationStatuses: [{ healthCareClaimStatusCategoryCode: 'A2', statusCode: '20', statusCodeValue: 'Accepted for processing.' }] }] } }] }] }] }] }] }] };
    expect(S.parse277(r277)).toEqual([{ pcn: 'PABC', status: 'Rejected', code: 'A7:164', text: 'Entity contract/member number' }, { pcn: 'PDEF', status: 'Accepted', code: 'A2:20', text: 'Accepted for processing.' }]);
    const e = S.parse835({ transactions: [{ payer: { name: 'BCBS' }, paymentAndRemitReassociationDetails: { checkOrEFTTraceNumber: 'T1' }, financialInformation: { totalActualProviderPaymentAmount: '93.60' },
      detailInfo: [{ paymentInfo: [{ claimPaymentInfo: { patientControlNumber: 'PXYZ', claimStatusCode: '1', totalClaimChargeAmount: '180', claimPaymentAmount: '93.60', patientResponsibilityAmount: '30' }, claimAdjustments: [{ claimAdjustmentGroupCode: 'PR', adjustmentReasonCode1: '3', adjustmentAmount1: '30' }] }] }] }] });
    expect(e).toMatchObject({ payer: 'BCBS', trace: 'T1', total: 93.6 });
    expect(e.lines[0]).toMatchObject({ pcn: 'PXYZ', paid: 93.6, pt: 30, allowed: 123.6, status: 'Processed' });
    expect(S.parseElig({ plans: [{ name: 'PPO', statuses: [{ status: 'ACTIVE_COVERAGE' }], benefits: { coPayment: [{ amount: '30.00', service: 'MH' }], deductible: [{ amount: '1500', remaining: '200' }] } }] })).toMatchObject({ status: 'Active', copay: 30, dedRem: 200 });
  });

  it('drafts from a transcript with the AI scribe stand-in, never filling risk or diagnoses', async () => {
    const n = (await md('POST', `/api/patients/${pid.Thomas}/notes`, { type: 'MED' })).body;
    expect((await md('POST', `/api/notes/${n.id}/scribe`, { transcript: 'x'.repeat(50) })).status).toBe(400);
    const v = (await md('PUT', `/api/notes/${n.id}`, { version: n.version, data: { ...n.data, ai_consent: true } })).body.version;
    const r = await md('POST', `/api/notes/${n.id}/scribe`, { transcript: "I've been feeling much better, sleep is okay but I forgot a couple of doses and gained some weight. Sometimes I think everyone would be better off dead without me." });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.fields.response).toBe('Much improved');
    expect(r.body.fields.risk_si).toBeUndefined();
    expect(r.body.suggestions.risk).toMatch(/self-harm/);
    expect(v).toBeGreaterThan(n.version);
  });

  it('runs the patient portal: invite, activate, forms, questionnaire, booking, messages', async () => {
    const inv = await front('POST', `/api/patients/${pid.Aiden}/portal/invite`, { email: 'aiden.park@example.com' });
    expect(inv.body.code).toMatch(/^[A-Z2-9]{8}$/);
    const p = client();
    expect((await p('GET', '/api/portal/me')).status).toBe(401);
    expect((await p('POST', '/api/portal/activate', { code: inv.body.code, dob: '2006-02-21', email: 'aiden.park@example.com', password: 'blue harbor lantern 42' })).status).toBe(400);
    const act = await p('POST', '/api/portal/activate', { code: inv.body.code, dob: '2006-02-20', email: 'aiden.park@example.com', password: 'blue harbor lantern 42' });
    expect(act.status, JSON.stringify(act.body)).toBe(200);
    const me = (await p('GET', '/api/portal/me')).body;
    expect(me.patient.first).toBe('Aiden');
    expect(me.qDue).toContain('PHQ9');
    // A staff session cookie is not a portal session, and a portal session is not a staff session.
    expect((await front('GET', '/api/portal/me')).status).toBe(401);
    expect((await p('GET', `/api/patients/${pid.Aiden}`)).status).toBe(401);
    const q = await p('POST', '/api/portal/assessments', { type: 'GAD7', answers: [1, 1, 1, 1, 0, 0, 0] });
    expect(q.body.score).toBe(4);
    expect((await p('POST', '/api/portal/forms', { form: 'medc', data: {}, signer: { type: 'Patient', name: 'A', rel: '' }, sig: SIG })).status).toBe(403);
    expect((await p('POST', '/api/portal/forms', { form: 'excuse', data: {}, signer: { type: 'Patient', name: 'A', rel: '' }, sig: SIG })).status).toBe(403);
    expect((await front('POST', `/api/patients/${pid.Aiden}/form-requests`, { forms: ['medc'] })).status).toBe(400);
    const sent = await front('POST', `/api/patients/${pid.Aiden}/form-requests`, { forms: ['rights', 'attend'], note: 'Before Thursday' });
    expect(sent.body.sent).toBe(2);
    expect((await front('POST', `/api/patients/${pid.Aiden}/form-requests`, { forms: ['rights'] })).body.sent).toBe(0);
    const me2 = (await p('GET', '/api/portal/me')).body;
    expect(me2.missing).toEqual(expect.arrayContaining(['rights', 'attend']));
    expect(me2.requested.find((r: any) => r.form === 'rights').note).toBe('Before Thursday');
    expect((await p('POST', '/api/portal/forms', { form: 'rights', data: await fill('rights'), signer: { type: 'Patient', name: 'Aiden Park', rel: '' }, sig: SIG })).status).toBe(200);
    expect((await p('GET', '/api/portal/me')).body.missing).not.toContain('rights');
    const reqs = (await front('GET', `/api/patients/${pid.Aiden}`)).body.formRequests;
    expect(reqs.map((r: any) => r.form)).toEqual(['attend']);
    expect((await front('POST', `/api/form-requests/${reqs[0].id}/cancel`)).status).toBe(200);
    expect((await p('GET', '/api/portal/me')).body.requested).toEqual([]);
    // booking: find the first open slot with the NP in the window
    const sh = await import('../../shared/psych.js');
    let slot: string | undefined, date = '';
    for (let i = 2; i < 20 && !slot; i++) { date = sh.addDays(i); slot = (await p('GET', `/api/portal/slots?prov=${D.np}&date=${date}&type=${encodeURIComponent('Medication management')}`)).body[0]; }
    expect(slot).toBeTruthy();
    const bk = await p('POST', '/api/portal/appointments', { prov: D.np, date, time: slot, type: 'Medication management', mode: 'Telehealth — video' });
    expect(bk.status, JSON.stringify(bk.body)).toBe(200); expect(bk.body.source).toBe('Portal');
    expect((await p('POST', '/api/portal/appointments', { prov: D.np, date, time: slot, type: 'Medication management', mode: 'In person' })).status).toBe(409);
    expect((await p('POST', '/api/portal/messages', { text: 'Can I get a refill?' })).status).toBe(200);
    const tasks = (await front('GET', '/api/tasks')).body.filter((t: any) => t.pid === pid.Aiden).map((t: any) => t.type);
    expect(tasks).toEqual(expect.arrayContaining(['Online booking', 'Portal message']));
    expect((await p('POST', `/api/portal/appointments/${bk.body.id}/cancel`, {})).status).toBe(200);
    // disabling access ends the session
    await front('POST', `/api/patients/${pid.Aiden}/portal/disable`, {});
    expect((await p('GET', '/api/portal/me')).status).toBe(401);
  });

  it('locks the portal account after repeated bad passwords', async () => {
    const p = client();
    for (let i = 0; i < 5; i++) expect((await p('POST', '/api/portal/login', { email: 'maria.delgado@example.com', password: 'wrong password ' + i })).status).toBe(401);
    expect((await p('POST', '/api/portal/login', { email: 'maria.delgado@example.com', password: 'VeloxPortal!2026' })).status).toBe(423);
    await front('POST', `/api/patients/${pid.Maria}/portal/unlock`, {});
    expect((await p('POST', '/api/portal/login', { email: 'maria.delgado@example.com', password: 'VeloxPortal!2026' })).status).toBe(200);
  });

  it('keeps an intact audit chain and shows reports', async () => {
    expect((await admin('GET', '/api/audit/verify')).body.ok).toBe(true);
    const r = await bill('GET', '/api/reports');
    expect(r.status).toBe(200); expect(r.body.cpt.length).toBeGreaterThan(0);
  });

  it('purges all demo data for go-live and refuses to load it again', async () => {
    expect((await admin('POST', '/api/admin/demo/purge', { confirm: 'nope' })).status).toBe(400);
    const r = await admin('POST', '/api/admin/demo/purge', { confirm: 'PURGE' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.status.demoPatients).toBe(0);
    expect((await pool.query('SELECT count(*)::int n FROM notes')).rows[0].n).toBe(0);
    expect((await admin('POST', '/api/admin/demo/load')).status).toBe(409);
    expect((await admin('GET', '/api/audit/verify')).body.ok).toBe(true);
  });
});
