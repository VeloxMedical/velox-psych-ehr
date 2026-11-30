/**
 * Allergies, medication list, e-prescribing (practice mode standing in for DoseSpot) and EPCS access.
 * The API part needs TEST_ERX_DATABASE_URL pointing to an EMPTY database. All data is fictional.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';
import { splitAllergies, splitMeds, allergySummary, isNka } from '../src/meds.js';
import * as D from '../../shared/drugs.js';
// @ts-expect-error plain JavaScript test helper
import { startStub } from '../../tests/drug-stub.mjs';

describe('allergy and medication text', () => {
  it('splits admission notes into entries', () => {
    expect(splitAllergies('Penicillin - hives; Sulfa (rash), latex')).toEqual([{ allergen: 'Penicillin', reaction: 'hives' }, { allergen: 'Sulfa', reaction: 'rash' }, { allergen: 'latex', reaction: '' }]);
    expect(splitAllergies('NKDA')).toEqual([]);
    expect(isNka('No known allergies')).toBe(true);
    expect(splitMeds('1. Metformin 500 mg BID\n- Lisinopril 10 mg daily; aspirin 81')).toEqual(['Metformin 500 mg BID', 'Lisinopril 10 mg daily', 'aspirin 81']);
    expect(allergySummary([{ allergen: 'Penicillin', reaction: 'hives', severity: 'severe', status: 'active' }, { allergen: 'Codeine', reaction: '', severity: 'unknown', status: 'inactive' }], false)).toBe('Penicillin (hives, severe)');
    expect(allergySummary([], true)).toBe('NKDA');
    expect(allergySummary([], false)).toBe('Not recorded');
  });
});

describe('drug and allergen pick lists', () => {
  it('reads RxTerms search results into names, routes, strengths and forms', () => {
    const r = D.parseRxterms([2, ['METFORMIN (Oral Pill)', 'Keflex (Oral Pill)'], { STRENGTHS_AND_FORMS: [[' 500 mg Tab', '1000 mg Tab ER'], ['500 mg Cap']], RXCUIS: [['861007', '861010'], ['309113']] }, [['METFORMIN (Oral Pill)'], ['Keflex (Oral Pill)']]]);
    expect(r[0]).toMatchObject({ name: 'metformin', route: 'By mouth', strengths: [{ strength: '500 mg', form: 'Tablet', rxcui: '861007' }, { strength: '1000 mg ER', form: 'Tablet' }] });
    expect(r[1]).toMatchObject({ name: 'Keflex', strengths: [{ form: 'Capsule' }] });
    expect(D.splitDisplay('SILVER SULFADIAZINE (Topical)')).toEqual({ name: 'silver sulfadiazine', route: 'Topical' });
    expect(D.parseRxterms(null)).toEqual([]);
  });
  it('flags medications that conflict with allergies, and duplicates', () => {
    const A = [{ allergen: 'Penicillin', kind: 'other', status: 'active' }, { allergen: 'Sulfa', kind: 'drug', status: 'active' }, { allergen: 'Codeine', kind: 'drug', status: 'active' },
      { allergen: 'ACE inhibitors (lisinopril…)', code: 'class:ACE inhibitors (lisinopril…)', kind: 'drug', status: 'active' }, { allergen: 'Morphine', kind: 'drug', status: 'inactive' }];
    const c = (name: string) => D.allergyConflicts(A, { name }).map((x: any) => x.allergen);
    expect(c('Amoxicillin')).toEqual(['Penicillin']);
    expect(c('silver sulfadiazine')).toEqual(['Sulfa']);
    expect(c('Codeine sulfate')).toEqual(['Codeine']); // "sulfate" is not sulfa
    expect(c('Lisinopril')).toEqual(['ACE inhibitors (lisinopril…)']);
    expect(c('Morphine')).toEqual([]); // inactive allergy
    expect(c('Metformin')).toEqual([]);
    const meds = [{ id: 'a', name: 'metformin', rxcui: '861007', status: 'active' }, { id: 'b', name: 'Metformin ER', status: 'active' }, { id: 'c', name: 'lisinopril', status: 'active' }];
    expect(D.duplicates(meds, { name: 'metformin', rxcui: '861007' }).map((m: any) => m.id)).toEqual(['a', 'b']);
    expect(D.chartAlerts(A, meds).map((x: any) => x.kind)).toEqual(['allergy', 'duplicate']);
    expect(D.allergenSuggestions('sulf').map((x: any) => x.name)).toEqual(['Sulfonamide antibiotics (sulfa)']);
    expect(D.allergenSuggestions('tape')).toEqual([{ name: 'Adhesive tape', kind: 'environment', code: 'other:Adhesive tape', group: 'Environment' }]);
  });
});

const url = process.env.TEST_ERX_DATABASE_URL;
const d = url ? describe : describe.skip;
const MD = '00000000-0000-4000-8000-000000000001', NP = '00000000-0000-4000-8000-000000000002', RN = '00000000-0000-4000-8000-000000000003', BILL = '00000000-0000-4000-8000-000000000005';

d('medications and e-prescribing API', () => {
  let app: any, pool: any;
  const cookies: Record<string, string> = {};
  const as = (who: string) => async (method: string, u: string, body?: any, form = false) => {
    const r = await app.inject({ method, url: u, headers: { cookie: cookies[who], 'x-requested-with': 'velox', 'content-type': form ? 'application/x-www-form-urlencoded' : 'application/json' },
      payload: body === undefined ? (method === 'GET' ? undefined : '{}') : form ? new URLSearchParams(body).toString() : JSON.stringify(body) });
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.payload, headers: r.headers };
  };
  const md = as(MD), np = as(NP), rn = as(RN), bill = as(BILL);
  let pid = '', jenkins = '', stub: any, stubDown = false;

  beforeAll(async () => {
    stub = await startStub(0, { fail: () => stubDown });
    Object.assign(process.env, { DRUG_API_BASE: `http://127.0.0.1:${stub.port}` });
    Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: url, SESSION_KEY: randomBytes(32).toString('base64'), AUTH_MODE: 'dev', STORAGE_DRIVER: 'local', LOCAL_FILE_DIR: '/tmp/velox-test-files-erx', LOG_LEVEL: 'warn', APP_ORIGIN: 'http://localhost:8080' });
    pool = (await import('../src/db.js')).pool;
    await (await import('../src/migrate.js')).migrate(() => {});
    const { loadDemo } = await import('../src/demo.js');
    const c = await pool.connect();
    try { await c.query('BEGIN'); await loadDemo(c, { id: null, name: 'test', role: '', ip: '', ua: '' } as any); await c.query('COMMIT'); } finally { c.release(); }
    await pool.query('UPDATE users SET is_admin=true WHERE id=$1', [MD]);
    app = await (await import('../src/server.js')).build();
    for (const id of [MD, NP, RN, BILL]) {
      const r = await app.inject({ method: 'POST', url: '/auth/dev-login', headers: { 'x-requested-with': 'velox', 'content-type': 'application/json' }, payload: JSON.stringify({ id }) });
      cookies[id] = String(r.headers['set-cookie']).split(';')[0];
    }
    // An older chart whose allergies and medications are still free text.
    jenkins = (await pool.query("INSERT INTO patients(mrn,first_name,last_name,dob,allergy,meds,med_list) VALUES ('VPM-LEGACY','Olive','Jenkins','1948-02-02','Codeine - nausea','Sertraline 50 mg daily',false) RETURNING id")).rows[0].id;
  });
  afterAll(async () => { await app?.close(); await pool?.end(); stub?.srv.close(); });

  it('SSO codes, addresses, DEA numbers and DoseSpot prescriptions', async () => {
    const D = await import('../src/dosespot.js');
    const code = D.ssoCode('A'.repeat(32), 'key');
    expect(code.startsWith('A'.repeat(32))).toBe(true);
    expect(code.endsWith('==')).toBe(false);
    expect(D.ssoVerify('A'.repeat(32), '123', 'key')).toBe(D.ssoVerify('A'.repeat(22) + 'B'.repeat(10), '123', 'key')); // only the first 22 characters count
    expect(D.parseAddr('100 Example St, Apt 2, Houston, TX 77083')).toEqual({ street: '100 Example St', street2: 'Apt 2', city: 'Houston', state: 'TX', zip: '77083' });
    expect(D.parseAddr('Houston TX')).toBeNull();
    expect(D.validDea('AB1234563')).toBe(true);
    expect(D.validDea('AB1234567')).toBe(false);
    expect(D.validDea('A1234563')).toBe(false);
    expect(D.mapRx({ PrescriptionId: 55, DisplayName: 'Oxycodone 5 mg tablet', Status: 4, Schedule: '2', Quantity: 12, WrittenDate: '2026-11-20T10:00:00Z', PrescriberId: 9 }))
      .toMatchObject({ dosespotId: 55, drug: 'Oxycodone 5 mg tablet', status: 'Sent', schedule: 'II', quantity: '12', clinicianId: '9' });
    expect(D.rxActive('Deleted')).toBe(false);
    expect(D.rxActive('Pharmacy verified')).toBe(true);
  });

  it('admission starts the lists from the allergy and medication notes', async () => {
    const r = await md('POST', '/api/patients', { first: 'Rhea', last: 'Testcase', dob: '1950-04-04', sex: 'Female', allergy: 'Penicillin - hives; latex', meds: 'Metformin 500 mg twice daily\nLisinopril 10 mg daily', addr: '12 Sample Rd, Katy, TX 77494', phone: '713-555-0142', setting: '12', primaryRn: RN });
    expect(r.status).toBe(200);
    pid = r.body.id;
    expect(r.body).toMatchObject({ medList: true, allergy: 'Penicillin (hives); latex' });
    const m = (await md('GET', `/api/patients/${pid}/meds`)).body;
    expect(m.allergies.map((a: any) => [a.allergen, a.reaction, a.source])).toEqual([['Penicillin', 'hives', 'admission'], ['latex', '', 'admission']]);
    expect(m.meds.map((x: any) => x.name)).toEqual(['Lisinopril 10 mg daily', 'Metformin 500 mg twice daily']);
    expect(m.legacy).toBeNull();
    expect(m.erx).toMatchObject({ enabled: false, canPrescribe: false });
  });

  it('keeps allergies: add, edit, entered in error, no known allergies', async () => {
    let m = (await md('POST', `/api/patients/${pid}/allergies`, { allergen: 'Sulfamethoxazole', kind: 'drug', reaction: 'rash', severity: 'moderate' })).body;
    const sulfa = m.allergies.find((a: any) => a.allergen === 'Sulfamethoxazole');
    expect((await md('PUT', `/api/allergies/${sulfa.id}`, { ...sulfa, status: 'active', updatedAt: '2000-01-01T00:00:00Z' })).status).toBe(409);
    expect((await md('PUT', `/api/allergies/${sulfa.id}`, { ...sulfa, status: 'error', note: '', updatedAt: sulfa.updatedAt })).status).toBe(400);
    m = (await md('PUT', `/api/allergies/${sulfa.id}`, { ...sulfa, status: 'error', note: 'wrong patient', updatedAt: sulfa.updatedAt })).body;
    expect(m.allergies.find((a: any) => a.id === sulfa.id).status).toBe('error');
    expect((await md('POST', `/api/patients/${pid}/nka`, { nka: true })).status).toBe(409); // still has active allergies
    expect((await bill('POST', `/api/patients/${pid}/allergies`, { allergen: 'X' })).status).toBe(403);
    const chart = (await md('GET', '/api/patients/' + pid)).body;
    expect(chart.patient.allergy).toBe('Penicillin (hives); latex');
  });

  it('keeps medications: add, edit, discontinue, reviewed; demographics edits do not overwrite the lists', async () => {
    let m = (await rn('POST', `/api/patients/${pid}/medications`, { name: 'Silver sulfadiazine', strength: '1%', form: 'cream', route: 'topical', directions: 'Apply to wound daily', indication: 'wound' })).body;
    const ssd = m.meds.find((x: any) => x.name === 'Silver sulfadiazine');
    m = (await rn('PUT', `/api/medications/${ssd.id}`, { ...ssd, directions: 'Apply twice daily', updatedAt: ssd.updatedAt })).body;
    expect(m.meds.find((x: any) => x.id === ssd.id).directions).toBe('Apply twice daily');
    expect((await rn('POST', `/api/medications/${ssd.id}/stop`, { status: 'discontinued' })).status).toBe(400);
    m = (await rn('POST', `/api/medications/${ssd.id}/stop`, { status: 'discontinued', reason: 'wound healed' })).body;
    expect(m.meds.find((x: any) => x.id === ssd.id)).toMatchObject({ status: 'discontinued', stopReason: 'wound healed' });
    m = (await rn('POST', `/api/patients/${pid}/meds/reviewed`, { note: 'with daughter' })).body;
    expect(m.reviewed.by).toMatch(/^Marcus/);
    const ch = (await md('GET', '/api/patients/' + pid)).body;
    const put = await md('PUT', '/api/patients/' + pid, { first: 'Rhea', last: 'Testcase', dob: '1950-04-04', sex: 'Female', allergy: 'NKDA', meds: '', addr: ch.patient.addr, phone: ch.patient.phone, version: ch.patient.version });
    expect(put.status, JSON.stringify(put.body)).toBe(200);
    expect(put.body.patient.allergy).toBe('Penicillin (hives); latex');
  });

  it('older charts start the lists from their notes, once', async () => {
    let m = (await md('GET', `/api/patients/${jenkins}/meds`)).body;
    expect(m.medList).toBe(false);
    expect(m.legacy.allergy).toBeTruthy();
    m = (await md('POST', `/api/patients/${jenkins}/meds/start`)).body;
    expect(m.medList).toBe(true);
    expect((await md('POST', `/api/patients/${jenkins}/meds/start`)).status).toBe(409);
  });

  it('settings and prescriber details are for administrators; DEA numbers are checked', async () => {
    expect((await np('GET', '/api/admin/erx')).status).toBe(403);
    expect((await md('PUT', '/api/admin/erx', { mode: 'staging', clinicId: '123' })).status).toBe(400); // keys needed
    expect((await md('PUT', '/api/admin/erx', { mode: 'practice', clinicId: '9001', apiUserId: '1', clinicKey: 'practice-clinic-key' })).status).toBe(200);
    const s = (await md('GET', '/api/admin/erx')).body;
    expect(s.settings).toMatchObject({ mode: 'practice', clinicId: '9001', hasClinicKey: true });
    expect(JSON.stringify(s)).not.toContain('practice-clinic-key');
    expect((await md('PUT', `/api/admin/erx/prescribers/${MD}`, { dosespotUserId: '1001', deaNumber: 'AB1234567' })).status).toBe(400);
    expect((await md('PUT', `/api/admin/erx/prescribers/${MD}`, { dosespotUserId: '1001', deaNumber: 'AB1234563', deaExpires: '2099-01-31', idpDoneOn: '2026-11-01' })).status).toBe(200);
    expect((await md('PUT', `/api/admin/erx/prescribers/${NP}`, { dosespotUserId: '1001' })).status).toBe(409); // ID already used
    expect((await md('PUT', `/api/admin/erx/prescribers/${RN}`, { dosespotUserId: '1003' })).status).toBe(404); // not a prescriber
  });

  let rxId = '';
  it('prescribes in practice mode and brings prescriptions back to the chart', async () => {
    expect((await rn('POST', `/api/patients/${pid}/erx/launch`)).status).toBe(403);
    expect((await np('POST', `/api/patients/${pid}/erx/launch`)).status).toBe(409); // not linked
    const noAddr = (await md('POST', '/api/patients', { first: 'No', last: 'Address', dob: '1960-01-01', sex: 'Male', allergy: 'NKDA', setting: '12', primaryRn: RN })).body.id;
    const bad = await md('POST', `/api/patients/${noAddr}/erx/launch`);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatch(/home address/);
    const L = await md('POST', `/api/patients/${pid}/erx/launch`);
    expect(L.status).toBe(200);
    expect(L.body).toMatchObject({ practice: true, allergiesSent: true });
    const u = new URL(L.body.url);
    expect(u.pathname).toBe('/mock-dosespot/LoginSingleSignOn.aspx');
    const page = await md('GET', u.pathname + u.search);
    expect(page.status).toBe(200);
    expect(page.body).toMatch(/Testcase, Rhea/);
    expect(page.body).toMatch(/Penicillin/); // allergies went across
    expect(page.headers['content-security-policy']).toMatch(/frame-ancestors 'self'/);
    expect((await md('GET', u.pathname + u.search.replace(/SingleSignOnUserIdVerify=[^&]+/, 'SingleSignOnUserIdVerify=x'))).status).toBe(403);
    const dsPatient = u.searchParams.get('PatientId')!;
    const sent = await md('POST', '/mock-dosespot/rx', { patient: dsPatient, clinician: '1001', drug: 'Cephalexin 500 mg capsule', directions: '1 capsule 4 times daily', qty: '28', refills: '0', days: '7', schedule: '' }, true);
    expect(sent.status).toBe(303);
    await md('POST', '/mock-dosespot/rx', { patient: dsPatient, clinician: '1001', drug: 'Tramadol 50 mg tablet', directions: '1 tablet every 6 hours as needed', qty: '12', refills: '0', days: '3', schedule: '4' }, true);
    const S1 = (await md('POST', `/api/patients/${pid}/erx/sync`)).body;
    expect(S1).toMatchObject({ added: 2, updated: 0 });
    expect(S1.prescriptions.map((r: any) => [r.drug, r.schedule, r.prescriber.startsWith('Dr') || r.prescriber.length > 0])).toEqual([['Tramadol 50 mg tablet', 'IV', true], ['Cephalexin 500 mg capsule', '', true]]);
    expect(S1.meds.filter((m: any) => m.source === 'prescribed').map((m: any) => m.name).sort()).toEqual(['Cephalexin 500 mg capsule', 'Tramadol 50 mg tablet']);
    expect((await md('POST', `/api/patients/${pid}/erx/sync`)).body).toMatchObject({ added: 0, updated: 2 });
    rxId = S1.prescriptions[0].id;
    // a prescription deleted in DoseSpot is discontinued on the chart
    await pool.query("UPDATE mock_dosespot_rx SET data = data || '{\"Status\": 7}' WHERE data->>'DisplayName' LIKE 'Cephalexin%'");
    const S2 = (await md('POST', `/api/patients/${pid}/erx/sync`)).body;
    expect(S2.meds.find((m: any) => m.name.startsWith('Cephalexin'))).toMatchObject({ status: 'discontinued', stopReason: 'Prescription deleted in DoseSpot' });
    expect((await md('POST', '/api/erx/inbox')).body.url).toMatch(/RefillsErrors=1/);
  });

  it('records the Texas PMP check for controlled prescriptions', async () => {
    expect((await rn('POST', `/api/prescriptions/${rxId}/pmp`, {})).status).toBe(403);
    const r = await md('POST', `/api/prescriptions/${rxId}/pmp`, { note: 'no other controlled prescriptions' });
    expect(r.body.prescriptions.find((x: any) => x.id === rxId).pmp.by).toBeTruthy();
    expect((await md('POST', `/api/prescriptions/${rxId}/pmp`, {})).status).toBe(409);
  });

  it('EPCS access needs two approvers other than the prescriber, one a DEA registrant', async () => {
    const go = (who: any, action: string, uid = NP) => who('POST', `/api/erx/epcs/${uid}`, { action, note: 'test' });
    expect((await go(md, 'request')).status).toBe(409); // NP not linked yet
    expect((await md('PUT', `/api/admin/erx/prescribers/${NP}`, { dosespotUserId: '1002', deaNumber: 'MN3421562', deaExpires: '2099-01-31', idpDoneOn: '2026-11-02' })).status).toBe(200);
    expect((await go(np, 'request')).status).toBe(403); // not an administrator (and it's their own)
    expect((await go(md, 'request')).body.status).toBe('pending');
    expect((await go(np, 'approve')).status).toBe(403); // their own
    expect((await go(rn, 'approve')).status).toBe(403); // therapist, not an administrator
    expect((await go(md, 'approve')).body.status).toBe('pending'); // first approval, by a DEA registrant
    expect((await go(md, 'approve')).status).toBe(409); // same person twice
    await pool.query('UPDATE users SET is_admin=true WHERE id=$1', [BILL]); (await import('../src/auth.js')).forgetUser(BILL);
    const b2 = await go(bill, 'approve'); expect(b2.body.status, JSON.stringify(b2.body)).toBe('approved');
    expect((await np('GET', '/api/erx/status')).body.prescriber).toMatchObject({ epcs: 'approved', deaCurrent: true });
    // two non-registrants are not enough
    expect((await go(md, 'revoke')).body.status).toBe('revoked');
    expect((await go(md, 'request')).body.status).toBe('pending');
    await pool.query('UPDATE users SET is_admin=true WHERE id=$1', [RN]); (await import('../src/auth.js')).forgetUser(RN);
    expect((await go(bill, 'approve')).body.status).toBe('pending');
    const no = await go(rn, 'approve');
    expect(no.status).toBe(409);
    expect(no.body.error).toMatch(/DEA-registered/);
    expect((await np('GET', '/api/erx/epcs/pending')).body).toEqual([]); // not shown to the prescriber
    expect((await md('GET', '/api/erx/epcs/pending')).body).toEqual([expect.objectContaining({ id: NP, approvals: [expect.objectContaining({ registrant: false })] })]);
    expect((await go(md, 'approve')).body.status).toBe('approved');
    // a changed DEA number ends access
    expect((await md('PUT', `/api/admin/erx/prescribers/${NP}`, { dosespotUserId: '1002', deaNumber: 'MN3421574', deaExpires: '2099-01-31', idpDoneOn: '2026-11-02' })).status).toBe(200);
    expect((await np('GET', '/api/erx/status')).body.prescriber.epcs).toBe('revoked');
    // the log can't be changed
    await expect(pool.query("UPDATE epcs_access_log SET note='x'")).rejects.toThrow(/cannot be changed/);
    await expect(pool.query('DELETE FROM epcs_access_log')).rejects.toThrow(/cannot be changed/);
    const log = (await pool.query('SELECT action, by_registrant FROM epcs_access_log WHERE user_id=$1 ORDER BY at', [NP])).rows.map((r: any) => r.action);
    expect(log).toEqual(['request', 'approve', 'approve', 'revoke', 'request', 'approve', 'approve', 'revoke']);
  });

  it('searches drugs and allergens through the server, and shows conflicts on the chart', async () => {
    const s1 = (await rn('GET', '/api/drugs/search?q=metf')).body;
    expect(s1.offline).toBe(false);
    expect(s1.drugs.map((d: any) => `${d.name} · ${d.route}`)).toEqual(['metformin · By mouth', 'metformin · By mouth']);
    expect(s1.drugs[0].strengths[0]).toMatchObject({ strength: '500 mg', form: 'Tablet', rxcui: '861007' });
    const a1 = (await rn('GET', '/api/drugs/allergens?q=sulfa')).body;
    expect(a1.allergens.map((a: any) => a.name)).toEqual(['Sulfonamide antibiotics (sulfa)', 'Sulfamethoxazole']);
    expect(a1.allergens[1].code).toBe('rxcui:10180');
    stubDown = true;
    expect((await rn('GET', '/api/drugs/search?q=zzzz')).body).toEqual({ drugs: [], offline: true });
    expect((await rn('GET', '/api/drugs/allergens?q=latex')).body).toMatchObject({ allergens: [{ name: 'Latex' }], offline: true });
    stubDown = false;
    // coded entries, and a conflict on the chart
    await rn('POST', `/api/patients/${pid}/allergies`, { allergen: 'Sulfonamide antibiotics (sulfa)', code: 'class:Sulfonamide antibiotics (sulfa)', kind: 'drug', reaction: 'Hives, Rash', severity: 'moderate' });
    const m = (await rn('POST', `/api/patients/${pid}/medications`, { name: 'silver sulfadiazine', strength: '1 %', form: 'Cream', route: 'Topical', rxcui: '106848' })).body;
    expect(m.meds.find((x: any) => x.name === 'silver sulfadiazine').rxcui).toBe('106848');
    expect(m.allergies.find((a: any) => a.code.startsWith('class:Sulfonamide')).reaction).toBe('Hives, Rash');
    expect(m.alerts.some((a: any) => a.kind === 'allergy' && /silver sulfadiazine: patient is allergic to Sulfonamide/.test(a.text))).toBe(true);
    expect((await rn('POST', `/api/patients/${pid}/allergies`, { allergen: 'X', code: 'bogus' })).status).toBe(400);
  });

  it('records each step in the audit log', async () => {
    const r = (await pool.query("SELECT DISTINCT action FROM audit_log WHERE action ~ '(Allerg|Medication|e-Prescribing|Prescriptions|PMP|EPCS|Prescriber|allergies)'")).rows.map((x: any) => x.action);
    expect(r).toEqual(expect.arrayContaining(['Allergy added', 'Allergy marked entered in error', 'Medication added', 'Medication changed', 'Medication discontinued', 'Medications and allergies reviewed with the patient',
      'Medication and allergy lists started', 'e-Prescribing settings changed', 'Prescriber e-prescribing details changed', 'e-Prescribing opened', 'Prescriptions updated from DoseSpot', 'Texas PMP check recorded',
      'EPCS access requested', 'EPCS access approved (first approval)', 'EPCS access approved (second approval)', 'EPCS access ended']));
  });
});
