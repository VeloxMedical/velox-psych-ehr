/**
 * E-prescribing through DoseSpot (JumpStart: DoseSpot's prescribing screen opens inside the EHR by
 * single sign-on; patients, allergies and prescriptions are exchanged through DoseSpot's API v2).
 *
 * Modes (Settings → e-Prescribing): off · practice (a built-in stand-in for staging and training; never
 * in production) · staging (DoseSpot's test system; never with real patients, so not on the live site)
 * · production (DoseSpot live; only on the live site).
 *
 * VERIFY WITH THE DOSESPOT API GUIDE before go-live (DoseSpot sends it with the sandbox account; it is
 * not public). Each item below is isolated in this file:
 *   1. ssoCode / ssoVerify: phrase, hash order and padding rules
 *   2. token(): parameters of POST /webapi/v2/connect/token
 *   3. upsertPatient(): field names and enums (Gender, PrimaryPhoneType)
 *   4. pushAllergies(): path and fields (if DoseSpot rejects it, allergies are entered in DoseSpot)
 *   5. listPrescriptions(): path, query parameters and the response fields mapped in mapRx()
 *   6. STATUS: DoseSpot's prescription status codes
 */
import { createHash, randomBytes } from 'node:crypto';
import type pg from 'pg';
import { pool, HttpError } from './db.js';
import type { Db } from './db.js';
import { cfg, isStaging } from './config.js';
import { openSecret } from './localauth.js';

export type ErxMode = 'off' | 'practice' | 'staging' | 'production';
export type ErxSettings = { mode: ErxMode; clinicId: string; apiUserId: string; clinicKey?: string; subscriptionKey?: string; updatedAt?: string; updatedBy?: string };
const isLive = cfg.NODE_ENV === 'production' && !isStaging;
/** Which modes this deployment may use: practice and DoseSpot's test system only off the live site, DoseSpot live only on it. */
export const allowedModes = (): ErxMode[] => (isLive ? ['off', 'production'] : isStaging ? ['off', 'practice', 'staging'] : ['off', 'practice', 'staging', 'production']);

export async function getErx(db: Db): Promise<ErxSettings> {
  const v = (await db.query("SELECT value FROM settings WHERE key='erx'")).rows[0]?.value ?? {};
  const mode: ErxMode = allowedModes().includes(v.mode) ? v.mode : 'off';
  return { mode, clinicId: v.clinicId ?? '', apiUserId: v.apiUserId ?? '', clinicKey: v.clinicKey, subscriptionKey: v.subscriptionKey, updatedAt: v.updatedAt, updatedBy: v.updatedBy };
}
const secret = (s?: string) => (s ? openSecret(s) : '');
export const baseUrl = (m: ErxMode) => (m === 'production' ? 'https://my.dosespot.com' : m === 'staging' ? 'https://my.staging.dosespot.com' : `${cfg.APP_ORIGIN}/mock-dosespot`);
export const FRAME_ORIGINS = ['https://my.dosespot.com', 'https://my.staging.dosespot.com'];

/* ---------------------------------------------------------------- single sign-on (VERIFY 1) */

const ALNUM = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
export function phrase(n = 32) { const b = randomBytes(n); return Array.from(b, (x) => ALNUM[x % ALNUM.length]).join(''); }
const b64sha512 = (s: string) => createHash('sha512').update(s, 'utf8').digest('base64').replace(/==$/, '');
/** SingleSignOnCode: the random phrase followed by Base64(SHA-512(phrase + clinic key)), without a trailing "==". */
export const ssoCode = (p: string, clinicKey: string) => p + b64sha512(p + clinicKey);
/** SingleSignOnUserIdVerify: Base64(SHA-512(user id + first 22 characters of the phrase + clinic key)), without "==". */
export const ssoVerify = (p: string, userId: string, clinicKey: string) => b64sha512(userId + p.slice(0, 22) + clinicKey);

export function ssoUrl(s: ErxSettings, clinicianId: string, opts: { patientId?: string | number; refillsErrors?: boolean } = {}) {
  const key = secret(s.clinicKey);
  if (!s.clinicId || !key) throw new HttpError(503, 'e-Prescribing is not set up yet (clinic ID and key).');
  const p = phrase();
  const q = new URLSearchParams({ SingleSignOnClinicId: s.clinicId, SingleSignOnUserId: clinicianId, SingleSignOnPhraseLength: '32', SingleSignOnCode: ssoCode(p, key), SingleSignOnUserIdVerify: ssoVerify(p, clinicianId, key) });
  if (opts.patientId) q.set('PatientId', String(opts.patientId));
  if (opts.refillsErrors) q.set('RefillsErrors', '1');
  return `${baseUrl(s.mode)}/LoginSingleSignOn.aspx?${q}`;
}

/* ---------------------------------------------------------------- API (VERIFY 2-6) */

export type RxRow = { dosespotId: number; drug: string; directions: string; quantity: string; unit: string; refills: string; daysSupply: number | null; schedule: string; ndc: string; pharmacy: string; status: string; writtenAt: string | null; clinicianId: string; raw: any };
type PatientIn = { id: string; first: string; last: string; dob: string; sex: string; phone: string; addr: string; email?: string; mrn: string };
export type Addr = { street: string; street2: string; city: string; state: string; zip: string };

/** "100 Main St, Apt 2, Houston, TX 77083" → parts. Null if the city, state and ZIP can't be found. */
export function parseAddr(a: string): Addr | null {
  const m = /^(.*?),\s*([^,]+?),\s*([A-Za-z]{2})\s*(\d{5}(?:-?\d{4})?)\s*$/.exec(a.trim());
  if (!m) return null;
  const parts = m[1].split(',').map((x) => x.trim()).filter(Boolean);
  if (!parts.length) return null;
  return { street: parts[0], street2: parts.slice(1).join(', '), city: m[2], state: m[3].toUpperCase(), zip: m[4].replace('-', '') };
}
export function patientProblems(p: PatientIn) {
  const out: string[] = [];
  if (!parseAddr(p.addr)) out.push('the home address with city, state and ZIP');
  if (p.phone.replace(/\D/g, '').length < 10) out.push('a 10-digit phone number');
  if (!p.dob) out.push('date of birth');
  return out;
}
/** Status codes DoseSpot reports for a prescription (VERIFY 6). */
export const STATUS: Record<string, string> = { '1': 'Entered', '2': 'Printed', '3': 'Sending', '4': 'Sent', '5': 'Faxed', '6': 'Error', '7': 'Deleted', '8': 'Requested', '9': 'Edited', '10': 'EPCS error', '11': 'EPCS signed', '12': 'Ready to sign', '13': 'Pharmacy verified' };
const INACTIVE = new Set(['Deleted', 'Error', 'EPCS error']);
export const rxActive = (status: string) => !INACTIVE.has(status) && !/cancel|deleted|discontinu/i.test(status);
const SCHED: Record<string, string> = { '1': 'I', '2': 'II', '3': 'III', '4': 'IV', '5': 'V', I: 'I', II: 'II', III: 'III', IV: 'IV', V: 'V', CII: 'II', CIII: 'III', CIV: 'IV', CV: 'V' };

const pick = (o: any, ...k: string[]) => { for (const x of k) if (o?.[x] != null && o[x] !== '') return o[x]; return undefined; };
export function mapRx(r: any): RxRow {
  const st = pick(r, 'Status', 'PrescriptionStatus');
  return {
    dosespotId: Number(pick(r, 'PrescriptionId', 'Id')),
    drug: String(pick(r, 'DisplayName', 'DrugName', 'GenericProductName') ?? 'Medication'),
    directions: String(pick(r, 'Directions') ?? ''),
    quantity: String(pick(r, 'Quantity') ?? ''), unit: String(pick(r, 'DispenseUnitDescription', 'DispenseUnit') ?? ''),
    refills: String(pick(r, 'Refills') ?? ''), daysSupply: pick(r, 'DaysSupply') != null ? Number(pick(r, 'DaysSupply')) : null,
    schedule: SCHED[String(pick(r, 'Schedule', 'DEASchedule') ?? '').toUpperCase()] ?? '',
    ndc: String(pick(r, 'NDC') ?? ''), pharmacy: String(pick(r, 'PharmacyName', 'PharmacyId') ?? ''),
    status: STATUS[String(st)] ?? String(st ?? ''),
    writtenAt: pick(r, 'WrittenDate', 'DateWritten') ? new Date(pick(r, 'WrittenDate', 'DateWritten')).toISOString() : null,
    clinicianId: String(pick(r, 'PrescriberId', 'ClinicianId') ?? ''), raw: r,
  };
}

interface Api {
  upsertPatient(p: PatientIn, existing: number | null): Promise<number>;
  pushAllergies(dsId: number, allergies: { allergen: string; reaction: string; severity: string; kind: string }[]): Promise<boolean>;
  listPrescriptions(dsId: number, since: Date): Promise<RxRow[]>;
}

const tokens = new Map<string, { token: string; until: number }>();
class HttpApi implements Api {
  constructor(private s: ErxSettings) {}
  private get root() { return `${baseUrl(this.s.mode)}/webapi/v2`; }
  private async token() {
    const k = `${this.s.mode}|${this.s.clinicId}|${this.s.apiUserId}`, t = tokens.get(k);
    if (t && t.until > Date.now() + 60_000) return t.token;
    const key = secret(this.s.clinicKey);
    const r = await fetch(`${this.root}/connect/token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'Subscription-Key': secret(this.s.subscriptionKey) },
      body: new URLSearchParams({ grant_type: 'password', client_id: this.s.clinicId, client_secret: key, username: this.s.apiUserId, password: key, scope: 'api' }), signal: AbortSignal.timeout(20_000) });
    if (!r.ok) throw new HttpError(502, `DoseSpot sign-in failed (${r.status}). Check the clinic ID, key, subscription key and API user in Settings → e-Prescribing.`);
    const j: any = await r.json();
    tokens.set(k, { token: j.access_token, until: Date.now() + (Number(j.expires_in) || 600) * 1000 });
    return j.access_token as string;
  }
  private async call(method: string, path: string, body?: unknown) {
    const r = await fetch(`${this.root}/${path}`, { method, headers: { Authorization: `Bearer ${await this.token()}`, 'Subscription-Key': secret(this.s.subscriptionKey), 'Content-Type': 'application/json', Accept: 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    const j: any = await r.json().catch(() => ({}));
    if (!r.ok || (j?.Result && j.Result.ResultCode && j.Result.ResultCode !== 'OK')) {
      const e: any = new HttpError(502, `DoseSpot: ${j?.Result?.ResultDescription || `request failed (${r.status})`}`);
      e.dsStatus = r.status;
      throw e;
    }
    return j;
  }
  async upsertPatient(p: PatientIn, existing: number | null) {
    const a = parseAddr(p.addr)!;
    const body = { FirstName: p.first.slice(0, 35), LastName: p.last.slice(0, 35), DateOfBirth: p.dob, Gender: p.sex === 'M' ? 'Male' : p.sex === 'F' ? 'Female' : 'Unknown',
      Address1: a.street.slice(0, 35), Address2: a.street2.slice(0, 35), City: a.city.slice(0, 35), State: a.state, ZipCode: a.zip, PrimaryPhone: p.phone.replace(/\D/g, '').slice(-10), PrimaryPhoneType: 'Home',
      NonDoseSpotMedicalRecordNumber: p.mrn.slice(0, 35), Active: true, IsHospice: false };
    if (existing) { await this.call('PUT', `api/patients/${existing}`, body); return existing; }
    const j = await this.call('POST', 'api/patients', body);
    return Number(j.Id);
  }
  async pushAllergies(dsId: number, allergies: { allergen: string; reaction: string; severity: string; kind: string }[]) {
    try {
      for (const a of allergies) await this.call('POST', `api/patients/${dsId}/allergies`, { Name: a.allergen, Reaction: a.reaction, ReactionType: a.kind === 'drug' ? 'Allergy' : 'Intolerance', StatusType: 'Active', Severity: a.severity });
      return true;
    } catch (e: any) { if (e.dsStatus === 404 || e.dsStatus === 405) return false; throw e; }
  }
  async listPrescriptions(dsId: number, since: Date) {
    const q = new URLSearchParams({ startDate: since.toISOString().slice(0, 10), endDate: new Date(Date.now() + 864e5).toISOString().slice(0, 10) });
    const j = await this.call('GET', `api/patients/${dsId}/prescriptions?${q}`);
    return ((j.Items ?? j.Prescriptions ?? []) as any[]).map(mapRx).filter((r) => r.dosespotId);
  }
}

/** Practice mode: the same calls answered from this database (see routes/erx.ts for its prescribing screen). */
class PracticeApi implements Api {
  async upsertPatient(p: PatientIn, existing: number | null) {
    const data = { FirstName: p.first, LastName: p.last, DateOfBirth: p.dob, Gender: p.sex, Address: p.addr, Phone: p.phone, Mrn: p.mrn };
    if (existing && (await pool.query('UPDATE mock_dosespot_patients SET data=$2, updated_at=now() WHERE id=$1', [existing, data])).rowCount) return existing;
    return Number((await pool.query('INSERT INTO mock_dosespot_patients(data) VALUES ($1) RETURNING id', [data])).rows[0].id);
  }
  async pushAllergies(dsId: number, allergies: unknown[]) { await pool.query('UPDATE mock_dosespot_patients SET allergies=$2 WHERE id=$1', [dsId, JSON.stringify(allergies)]); return true; }
  async listPrescriptions(dsId: number) {
    return (await pool.query('SELECT id, clinician_id, data, created_at FROM mock_dosespot_rx WHERE patient_id=$1 ORDER BY id', [dsId])).rows
      .map((r) => mapRx({ ...r.data, PrescriptionId: Number(r.id), PrescriberId: Number(r.clinician_id), WrittenDate: r.data.WrittenDate ?? r.created_at }));
  }
}
export const api = (s: ErxSettings): Api => (s.mode === 'practice' ? new PracticeApi() : new HttpApi(s));

/* ---------------------------------------------------------------- patient sync */

/** Sends the patient and their allergies to DoseSpot. Returns DoseSpot's patient id and whether allergies went across. */
export async function preparePatient(c: pg.PoolClient, s: ErxSettings, pid: string) {
  const p = (await c.query('SELECT id, first_name, last_name, to_char(dob,\'YYYY-MM-DD\') dob, sex, phone, addr, mrn, dosespot_patient_id FROM patients WHERE id=$1 FOR UPDATE', [pid])).rows[0];
  if (!p) throw new HttpError(404, 'Patient not found');
  const pin: PatientIn = { id: p.id, first: p.first_name, last: p.last_name, dob: p.dob, sex: p.sex, phone: p.phone, addr: p.addr, mrn: p.mrn };
  const missing = patientProblems(pin);
  if (missing.length) throw new HttpError(400, `Before prescribing, add the patient's ${missing.join(', ')} on Edit demographics. DoseSpot and pharmacies need them.`);
  const A = api(s);
  const dsId = await A.upsertPatient(pin, p.dosespot_patient_id ? Number(p.dosespot_patient_id) : null);
  const allergies = (await c.query("SELECT allergen, reaction, severity, kind FROM patient_allergies WHERE patient_id=$1 AND status='active'", [pid])).rows;
  const allergiesSent = allergies.length ? await A.pushAllergies(dsId, allergies) : true;
  await c.query('UPDATE patients SET dosespot_patient_id=$2 WHERE id=$1', [pid, dsId]);
  return { dsId, allergiesSent };
}

/** Pulls the patient's prescriptions from DoseSpot into the chart and the medication list. */
export async function syncPatient(c: pg.PoolClient, s: ErxSettings, pid: string) {
  const p = (await c.query('SELECT dosespot_patient_id FROM patients WHERE id=$1 FOR UPDATE', [pid])).rows[0];
  if (!p?.dosespot_patient_id) return { added: 0, updated: 0 };
  const rows = await api(s).listPrescriptions(Number(p.dosespot_patient_id), new Date(Date.now() - 400 * 864e5));
  const pres = (await c.query('SELECT p.user_id, p.dosespot_user_id, u.name FROM erx_prescribers p JOIN users u ON u.id=p.user_id WHERE p.dosespot_user_id IS NOT NULL')).rows;
  let added = 0, updated = 0;
  for (const r of rows) {
    const who = pres.find((x) => String(x.dosespot_user_id) === r.clinicianId);
    const up = await c.query(`INSERT INTO prescriptions(patient_id,dosespot_id,prescriber_id,prescriber_name,drug,directions,quantity,unit,refills,days_supply,schedule,ndc,pharmacy,status,written_at,raw,synced_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,now())
      ON CONFLICT (dosespot_id) DO UPDATE SET status=EXCLUDED.status, pharmacy=EXCLUDED.pharmacy, raw=EXCLUDED.raw, synced_at=now()
      WHERE prescriptions.patient_id=EXCLUDED.patient_id RETURNING id, (xmax = 0) AS inserted`,
      [pid, r.dosespotId, who?.user_id ?? null, who?.name ?? '', r.drug, r.directions, r.quantity, r.unit, r.refills, r.daysSupply, r.schedule, r.ndc, r.pharmacy, r.status, r.writtenAt, r.raw]);
    if (!up.rowCount) continue; // belongs to another chart: never move it
    const rxId = up.rows[0].id;
    if (up.rows[0].inserted) added++; else updated++;
    const med = (await c.query('SELECT id, status FROM patient_medications WHERE prescription_id=$1', [rxId])).rows[0];
    if (!med && rxActive(r.status)) {
      await c.query(`INSERT INTO patient_medications(patient_id,name,directions,prescriber,start_date,schedule,source,prescription_id) VALUES ($1,$2,$3,$4,$5,$6,'prescribed',$7)`,
        [pid, r.drug.slice(0, 200), r.directions, who?.name ?? '', r.writtenAt ? r.writtenAt.slice(0, 10) : null, r.schedule, rxId]);
    } else if (med && med.status === 'active' && !rxActive(r.status)) {
      await c.query("UPDATE patient_medications SET status='discontinued', end_date=CURRENT_DATE, stop_reason=$2, updated_at=now() WHERE id=$1", [med.id, `Prescription ${r.status.toLowerCase()} in DoseSpot`]);
    }
  }
  await c.query('UPDATE patients SET dosespot_synced_at=now() WHERE id=$1', [pid]);
  return { added, updated };
}

/* ---------------------------------------------------------------- DEA numbers */

/** DEA registration number: 2 letters + 7 digits with the DEA check digit. */
export function validDea(dea: string) {
  const m = /^([A-Z])([A-Z9])(\d{7})$/.exec(dea.toUpperCase());
  if (!m) return false;
  const d = m[3].split('').map(Number);
  const sum = d[0] + d[2] + d[4] + 2 * (d[1] + d[3] + d[5]);
  return sum % 10 === d[6];
}
