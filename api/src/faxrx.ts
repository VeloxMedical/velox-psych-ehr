import { createHash, randomBytes } from 'node:crypto';
import { PDFDocument, StandardFonts, rgb, degrees } from 'pdf-lib';
import type { Db } from './db.js';
import { HttpError } from './db.js';
import { cfg, isStaging } from './config.js';
import { openSecret } from './localauth.js';
import { qtyWords, fmtPhone, CS_BASIS } from '../../shared/drugs.js';

/**
 * Faxing prescriptions to the pharmacy through Fax.Plus (https://apidoc.fax.plus).
 * Modes: off · practice (nothing leaves the EHR) · test (real faxes, but only to the test number;
 * not on the live site) · live (live site only). Non-controlled drugs only: in Texas controlled
 * substances must be prescribed electronically (EPCS, through DoseSpot).
 *
 * VERIFY against a live Fax.Plus Enterprise account:
 *  1. Upload returns {path}; send takes files:[path] and returns {ids:{"+1…": "<id>"}}.
 *  2. After sending, GET outbox/{id} answers 404 and the result is at GET faxes/{id} (same id).
 */
export type FaxMode = 'off' | 'practice' | 'test' | 'live';
const isLive = cfg.NODE_ENV === 'production' && !isStaging;
export const allowedFaxModes = (): FaxMode[] => (isLive ? ['off', 'live'] : isStaging ? ['off', 'practice', 'test'] : ['off', 'practice', 'test', 'live']);
export const FAXPLUS = 'https://restapi.fax.plus/v3';

export interface FaxSettings { mode: FaxMode; token?: string; from: string; testTo: string; updatedAt?: string; updatedBy?: string }
export async function getFax(db: Db): Promise<FaxSettings> {
  const v = (await db.query("SELECT value FROM settings WHERE key='fax'")).rows[0]?.value ?? {};
  const mode: FaxMode = allowedFaxModes().includes(v.mode) ? v.mode : 'off';
  return { mode, token: v.token, from: v.from ?? '', testTo: v.testTo ?? '', updatedAt: v.updatedAt, updatedBy: v.updatedBy };
}

export type Delivery = 'sending' | 'sent' | 'failed';
export interface FaxApi { send(pdf: Buffer, to: string, tag: string): Promise<string>; status(id: string): Promise<{ status: Delivery; error: string }> }

async function call(token: string, method: string, path: string, body?: BodyInit, json = true) {
  const r = await fetch(FAXPLUS + path, {
    method, body, signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(json && body ? { 'Content-Type': 'application/json' } : {}) },
  });
  const text = await r.text();
  let j: any = null;
  try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  return { status: r.status, j };
}
const faxErr = (r: { status: number; j: any }) => `Fax.Plus ${r.status}${r.j?.description ? ': ' + r.j.description : r.j?.error ? ': ' + r.j.error : ''}`;

export class FaxPlusApi implements FaxApi {
  constructor(private token: string, private from: string) {}
  async send(pdf: Buffer, to: string, tag: string) {
    const fd = new FormData();
    fd.append('fax_file', new Blob([new Uint8Array(pdf)], { type: 'application/pdf' }), 'prescription.pdf');
    const up = await call(this.token, 'POST', '/accounts/self/files', fd, false);
    if (up.status >= 300 || !up.j?.path) throw new HttpError(502, `The fax could not be uploaded (${faxErr(up)}).`);
    // No patient details in the Fax.Plus comment: only our own reference
    const body = { from: this.from || 'no_number', to: [to], files: [up.j.path], comment: { text: tag, tags: ['velox-rx'] },
      options: { enhancement: true, retry: { count: 2, delay: 5 } }, return_ids: true };
    const r = await call(this.token, 'POST', '/accounts/self/outbox', JSON.stringify(body));
    const id = r.j?.ids?.[to] ?? (r.j?.ids ? Object.values(r.j.ids)[0] : '');
    if (r.status >= 300 || !id) throw new HttpError(502, `The fax could not be sent (${faxErr(r)}).`);
    return String(id);
  }
  async status(id: string) {
    const o = await call(this.token, 'GET', `/accounts/self/outbox/${encodeURIComponent(id)}`);
    if (o.status === 200) return { status: 'sending' as Delivery, error: '' };
    const f = await call(this.token, 'GET', `/accounts/self/faxes/${encodeURIComponent(id)}`);
    if (f.status === 200) return mapFaxStatus(String(f.j?.status ?? ''));
    if (f.status === 404 && o.status === 404) return { status: 'sending' as Delivery, error: '' }; // not filed yet
    throw new HttpError(502, `The fax status could not be checked (${faxErr(f)}).`);
  }
}
export function mapFaxStatus(s: string): { status: Delivery; error: string } {
  if (s === 'success') return { status: 'sent', error: '' };
  if (s === 'in_progress' || s === '') return { status: 'sending', error: '' };
  const why: Record<string, string> = { partially_sent: 'only part of the fax went through', insufficient_credit: 'the Fax.Plus account is out of credit', failed_user_busy: 'the line was busy',
    failed_no_answer: 'no answer', failed_invalid_number_format: 'the fax number is not valid' };
  return { status: 'failed', error: why[s] ?? (s.replace(/^failed_?/, '').replace(/_/g, ' ') || 'failed') };
}

/** Practice: the fax is recorded here, nothing leaves the EHR. */
export class PracticeFax implements FaxApi {
  constructor(private db: Db) {}
  async send(pdf: Buffer, to: string) {
    const id = 'practice-' + randomBytes(8).toString('hex');
    const pages = (await PDFDocument.load(pdf)).getPageCount();
    await this.db.query('INSERT INTO mock_faxes(id,to_fax,pages,bytes) VALUES ($1,$2,$3,$4)', [id, to, pages, pdf.length]);
    return id;
  }
  async status(id: string) { return (await this.db.query('SELECT 1 FROM mock_faxes WHERE id=$1', [id])).rowCount ? { status: 'sent' as Delivery, error: '' } : { status: 'failed' as Delivery, error: 'not found' }; }
}

let testApi: FaxApi | null = null;
/** Tests replace the Fax.Plus client. */
export const setFaxApiForTests = (a: FaxApi | null) => { testApi = a; };
export function faxApi(db: Db, s: FaxSettings, mode = s.mode): FaxApi {
  if (mode === 'practice') return new PracticeFax(db);
  if (testApi) return testApi;
  if (!s.token) throw new HttpError(400, 'Fax.Plus is not set up: an administrator adds the access token in Settings → Faxed prescriptions.');
  return new FaxPlusApi(openSecret(s.token), s.from);
}
/** Where a fax actually goes: in test mode always the test number. */
export const destination = (s: FaxSettings, pharmacyFax: string, mode = s.mode) => (mode === 'test' ? s.testTo : pharmacyFax);

/* ---------------------------------------------------------------- the prescription document */

export interface RxDoc {
  clinic: { name: string; addr: string; phone: string; fax: string };
  patient: { name: string; dob: string; addr: string; phone: string };
  allergies: string;
  drug: string; strength: string; form: string; route: string; directions: string; quantity: string; unit: string; refills: string; daysSupply: number | null;
  indication: string; daw: boolean; note: string;
  /** Schedule III–V written prescription (Texas): schedule, why it is on paper, waiver, intended use withheld, PMP check */
  controlled?: { schedule: string; basis: string; waiverUntil: string; indicationWithheld: boolean; pmpCheckedAt: Date | null } | null;
  pharmacy: { name: string; addr: string; phone: string; fax: string } | null;
  /** Printed for a handwritten signature (then faxed by staff or given to the patient) instead of signed in the EHR */
  wet?: boolean;
  prescriber: { name: string; cred: string; role: string; npi: string; license: string; delegating: string; signature: string; dea?: string };
  preparedBy: string; signedAt: Date; timeZone: string; reference: string; watermark: string;
}
const safe = (s: string) => String(s ?? '').normalize('NFC').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/[^\x20-\x7E\xA0-\xFF]/g, '?');
const usd = (s: string) => (/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(0, 4)}` : s);

export async function rxPdf(o: RxDoc) {
  const doc = await PDFDocument.create();
  doc.setTitle('Prescription'); doc.setProducer('Velox Psych EHR'); doc.setCreator('Velox Psych EHR');
  const f = await doc.embedFont(StandardFonts.Helvetica), b = await doc.embedFont(StandardFonts.HelveticaBold);
  const W = 612, H = 792, M = 54, page = doc.addPage([W, H]);
  let y = H - M;
  const text = (s: string, x: number, yy: number, size = 10, font = f, color = rgb(0, 0, 0)) => page.drawText(safe(s), { x, y: yy, size, font, color });
  const wrap = (s: string, width: number, size = 10, font = f) => {
    const out: string[] = [];
    for (const para of safe(s).split('\n')) { let line = ''; for (const w of para.split(' ')) { const t = line ? line + ' ' + w : w; if (font.widthOfTextAtSize(t, size) > width && line) { out.push(line); line = w; } else line = t; } out.push(line); }
    return out;
  };
  const rule = () => { page.drawLine({ start: { x: M, y }, end: { x: W - M, y }, thickness: 0.6, color: rgb(0.6, 0.6, 0.6) }); y -= 14; };
  const row = (k: string, v: string, size = 10) => { const L = wrap(v || '-', W - 2 * M - 120, size); L.forEach((l, i) => { if (i === 0) text(k, M, y, 9, b, rgb(0.25, 0.25, 0.25)); text(l, M + 120, y, size); y -= size + 3; }); y -= 2; };

  // practice: the clinic, the site where the prescription was issued
  const cs = o.controlled;
  const title = o.wet ? 'PRESCRIPTION' : 'FAXED PRESCRIPTION';
  text(o.clinic.name, M, y, 15, b); text(title, W - M - b.widthOfTextAtSize(title, 12), y + 2, 12, b); y -= 15;
  text([o.clinic.addr, o.clinic.phone && 'Tel ' + o.clinic.phone, o.clinic.fax && 'Fax ' + fmtPhone(o.clinic.fax)].filter(Boolean).join('  ·  '), M, y, 9); y -= 10;
  if (cs) {
    y -= 4; page.drawRectangle({ x: M, y: y - 4, width: W - 2 * M, height: 16, color: rgb(0.92, 0.92, 0.92) });
    text(`SCHEDULE ${cs.schedule} CONTROLLED SUBSTANCE`, M + 6, y, 10, b); y -= 18;
  }
  rule();
  const when = new Intl.DateTimeFormat('en-US', { timeZone: o.timeZone, dateStyle: 'medium', timeStyle: 'short' }).format(o.signedAt);
  row('Date issued', when);
  row('Patient', o.patient.name);
  row('Date of birth', usd(o.patient.dob));
  row('Address', o.patient.addr);
  if (o.patient.phone) row('Phone', o.patient.phone);
  row('Allergies', o.allergies);
  y -= 4; rule();

  // the drug
  text('Rx', M, y - 4, 22, b);
  const drug = [o.drug, o.strength, o.form].filter(Boolean).join(' ');
  wrap(drug, W - 2 * M - 40, 13, b).forEach((l) => { text(l, M + 40, y, 13, b); y -= 16; });
  y -= 4;
  row('Directions (Sig)', [o.directions, o.route && `(${o.route})`].filter(Boolean).join(' '));
  row('Dispense', [qtyWords(o.quantity), o.unit].filter(Boolean).join(' ') + (o.daysSupply ? `  ·  ${o.daysSupply}-day supply` : ''));
  row('Refills', (o.refills && o.refills !== '0' ? qtyWords(o.refills) : '0 (zero)') + (cs ? '  ·  not to be filled or refilled more than 6 months after the date issued' : ''));
  row('Substitution', o.daw ? 'DISPENSE AS WRITTEN (brand medically necessary)' : 'Substitution permitted');
  if (cs) row('Intended use', cs.indicationWithheld ? "Withheld - not in the patient's best interest (Tex. Health & Safety Code 481.074(k))" : o.indication || '-');
  else if (o.indication) row('For (indication)', o.indication);
  if (o.note) row('Note to pharmacy', o.note);
  y -= 4; rule();

  // prescriber, signature
  row('Prescriber', [o.prescriber.name, o.prescriber.cred].filter(Boolean).join(', '));
  if (cs) row('DEA registration no.', o.prescriber.dea || '');
  if (o.prescriber.npi) row('NPI', o.prescriber.npi);
  if (o.prescriber.license) row(o.prescriber.role === 'NP' ? 'Prescriptive auth. no.' : 'Texas license no.', o.prescriber.license);
  if (o.prescriber.delegating) row('Delegating physician', o.prescriber.delegating);
  row('Address / phone', [o.clinic.addr, o.clinic.phone].filter(Boolean).join('  ·  '));
  if (o.preparedBy) row('Prepared by (agent)', o.preparedBy);
  y -= 4;
  text(o.wet ? 'Signature (ink)' : 'Signature', M, y - 30, 9, b, rgb(0.25, 0.25, 0.25));
  const m = o.wet ? null : /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/.exec(o.prescriber.signature);
  if (m) {
    const img = await doc.embedPng(Buffer.from(m[1], 'base64'));
    const s = Math.min(220 / img.width, 54 / img.height);
    page.drawImage(img, { x: M + 120, y: y - 50, width: img.width * s, height: img.height * s });
  }
  page.drawLine({ start: { x: M + 120, y: y - 52 }, end: { x: M + 380, y: y - 52 }, thickness: o.wet ? 1 : 0.6 });
  if (o.wet) text('Date', M + 400, y - 30, 9, b, rgb(0.25, 0.25, 0.25)), page.drawLine({ start: { x: M + 430, y: y - 52 }, end: { x: W - M, y: y - 52 }, thickness: 1 });
  y -= 64;
  wrap(o.wet ? `Valid only with the prescriber's handwritten signature above${cs ? ', signed on the date issued (21 CFR 1306.05)' : ''}. Prepared ${when} in the Velox Psych EHR.`
    : `Electronically signed by ${[o.prescriber.name, o.prescriber.cred].filter(Boolean).join(', ')} on ${when}, after re-entering their password. Faxed by the prescriber's office through the Velox Psych EHR.`, W - 2 * M - 120, 8)
    .forEach((l) => { text(l, M + 120, y, 8, f, rgb(0.3, 0.3, 0.3)); y -= 10; });
  y -= 6; rule();

  // to the pharmacy
  if (o.pharmacy) row(o.wet ? 'Pharmacy' : 'Faxed to', [o.pharmacy.name, o.pharmacy.addr, o.pharmacy.phone && 'Tel ' + o.pharmacy.phone, o.pharmacy.fax && 'Fax ' + fmtPhone(o.pharmacy.fax)].filter(Boolean).join('  ·  '));
  else { row('Pharmacy', ' '); page.drawLine({ start: { x: M + 120, y: y + 4 }, end: { x: W - M, y: y + 4 }, thickness: 0.6 }); y -= 6; }
  if (cs) {
    const why = CS_BASIS.find(([k]) => k === cs.basis)?.[1] ?? cs.basis;
    row('Written, not e-prescribed', why.replace(/§/g, 'Tex. Health & Safety Code ') + (cs.basis === 'waiver' && cs.waiverUntil ? ` - waiver valid through ${usd(cs.waiverUntil)}` : ''), 9);
    if (cs.pmpCheckedAt) row('Texas PMP', `Checked by the prescriber's office on ${new Intl.DateTimeFormat('en-US', { timeZone: o.timeZone, dateStyle: 'medium' }).format(cs.pmpCheckedAt)}`, 9);
  }
  if (o.wet) { // Texas: a faxed prescription must say it was faxed
    y -= 4;
    page.drawRectangle({ x: M + 120, y: y - 2, width: 9, height: 9, borderWidth: 0.8, borderColor: rgb(0, 0, 0) });
    text('FAXED to the pharmacy above on ____________ by ______________________', M + 136, y, 9);
    y -= 16;
  }
  const foot = `${o.wet ? 'If faxed, this prescription is valid only at the pharmacy it was faxed to.' : 'This prescription was transmitted by fax to the pharmacy named above only and is valid only there.'} Questions: call ${o.clinic.phone || 'the office'}. Reference ${o.reference}. CONFIDENTIAL: this fax contains protected health information. If you received it in error, notify the sender and destroy it.`;
  wrap(foot, W - 2 * M, 8).forEach((l, i) => text(l, M, M + 26 - i * 10, 8, f, rgb(0.3, 0.3, 0.3)));
  if (o.watermark) {
    const size = Math.min(40, 440 / b.widthOfTextAtSize(safe(o.watermark), 1)); // fits across the page
    for (const yy of [250, 520]) page.drawText(safe(o.watermark), { x: 70, y: yy, size, font: b, color: rgb(0.85, 0.1, 0.1), opacity: 0.25, rotate: degrees(25) });
  }
  const pdf = Buffer.from(await doc.save());
  return { pdf, sha256: createHash('sha256').update(pdf).digest('hex') };
}
