import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, tx, HttpError } from '../db.js';
import type { Db } from '../db.js';
import { audit } from '../audit.js';
import { requireRole, requireAdmin, CLINICAL } from '../auth.js';
import { cfg } from '../config.js';
import { sealSecret, verifyPassword } from '../localauth.js';
import { loadMeds } from '../meds.js';
import { getFax, allowedFaxModes, faxApi, destination, rxPdf, type FaxMode, type FaxSettings } from '../faxrx.js';
import { controlledSchedule, e164, fmtPhone, pmpRequired, CS_BASIS, deaValid } from '../../../shared/drugs.js';
import { PRACTICE, today } from '../../../shared/psych.js';
import { practice } from './common.js';

/**
 * Prescriptions faxed to the pharmacy (Fax.Plus). Clinical staff may prepare one; only the prescriber
 * signs it, with their password and their saved signature (Texas: an electronic replica of the manual
 * signature, authorized for each use). Signed prescriptions are locked; the PDF is kept as sent.
 * Controlled substances are refused: in Texas they must be e-prescribed (DoseSpot EPCS).
 */
const clinical = { preHandler: requireRole(...CLINICAL) };
const anyone = { preHandler: requireRole(...CLINICAL, 'BILL') };
const prescriber = { preHandler: requireRole('MD', 'NP') };
const t = (n: number) => z.string().trim().max(n).default('');
const SIG = /^data:image\/png;base64,[A-Za-z0-9+/=]{60,400000}$/;

const Pharmacy = z.object({
  name: z.string().trim().min(1, 'Enter the pharmacy name').max(200), street: t(200), city: t(80), state: z.string().trim().toUpperCase().regex(/^([A-Z]{2})?$/, 'Use the 2-letter state').default('TX'),
  zip: z.string().trim().regex(/^(\d{5}(-\d{4})?)?$/, 'ZIP is 5 digits').default(''), phone: t(30), fax: z.string().trim().max(30), faxConfirm: z.string().trim().max(30).optional(), ncpdp: z.string().trim().regex(/^(\d{7})?$/, 'NCPDP ID is 7 digits').default(''), note: t(300),
});
const Rx = z.object({
  drug: z.string().trim().min(1, 'Enter the medication').max(200), strength: t(60), form: t(60), route: t(60), rxcui: z.string().trim().regex(/^\d{0,12}$/).default(''),
  directions: z.string().trim().min(1, 'Enter the directions').max(500), quantity: z.string().trim().regex(/^\d{1,4}(\.\d{1,2})?$/, 'Enter the quantity as a number'), unit: t(40),
  refills: z.string().trim().regex(/^(\d|1[0-1])?$/, 'Refills: 0 to 11').default('0'), daysSupply: z.coerce.number().int().min(1).max(365).nullable().default(null),
  indication: t(200), daw: z.boolean().default(false), note: t(300), pharmacyId: z.string().uuid('Choose the pharmacy').or(z.literal('')).default(''), setPreferred: z.boolean().default(false),
  delivery: z.enum(['faxplus', 'paper']).default('faxplus'),
  prescriberId: z.string().uuid('Choose the prescriber'),
  // the prescriber's answer: not controlled, or its DEA schedule (checked against the drug name too)
  schedule: z.enum(['none', 'II', 'III', 'IV', 'V'], { message: 'Say whether this is a controlled substance.' }).optional(),
  notControlled: z.boolean().optional(),
  csBasis: z.string().max(20).default(''), pmpChecked: z.boolean().default(false), indicationWithheld: z.boolean().default(false),
}).transform((b) => ({ ...b, schedule: b.schedule ?? (b.notControlled ? 'none' as const : undefined) }))
  .refine((b) => b.schedule, { message: 'Say whether this is a controlled substance.', path: ['schedule'] });

const addr = (r: { street?: string; city?: string; state?: string; zip?: string }) => [r.street, [r.city, r.state].filter(Boolean).join(', ') + (r.zip ? ' ' + r.zip : '')].filter((x) => x && x.trim()).join(', ');
const pharmacyOut = (r: any) => ({ id: r.id, name: r.name, street: r.street, city: r.city, state: r.state, zip: r.zip, phone: r.phone, fax: r.fax, faxShown: fmtPhone(r.fax), ncpdp: r.ncpdp, note: r.note, active: r.active, addr: addr(r) });

async function confirmPassword(userId: string, pw: string | undefined) {
  const u = (await pool.query('SELECT password_hash FROM users WHERE id=$1', [userId])).rows[0];
  if (u?.password_hash) { if (!pw || !(await verifyPassword(pw, u.password_hash))) throw new HttpError(403, 'Your password is not correct.'); return; }
  if (cfg.AUTH_MODE === 'local') throw new HttpError(403, 'Set a password on your account before signing prescriptions.');
  // single sign-on accounts without a local password: the current session is the authentication
}
function guardControlled(drug: string) {
  if (controlledSchedule(drug)) throw new HttpError(400, `${drug} looks like a controlled substance. Controlled substances can't be signed and faxed from the EHR: e-prescribe them in DoseSpot (EPCS), or print a Schedule III–V prescription for an ink signature when Texas allows a written one.`);
}
const CII_MSG = 'Schedule II drugs (stimulants such as Adderall, Vyvanse, methylphenidate; opioids) can\'t be printed from the EHR. In Texas a written Schedule II prescription must be on an official Texas State Board of Pharmacy prescription form, so e-prescribe it in DoseSpot (EPCS) or use your official form.';
/** Which schedule applies: the prescriber's answer, checked against the drug name. */
function scheduleOf(b: { drug: string; schedule?: string }) {
  const detected = controlledSchedule(b.drug), said = b.schedule === 'none' ? '' : (b.schedule ?? '');
  if (detected && !said) throw new HttpError(400, `${b.drug} is a Schedule ${detected} controlled substance. Choose its schedule.`);
  return said || detected;
}
async function needMode(db: Db) {
  const s = await getFax(db);
  if (s.mode === 'off') throw new HttpError(400, 'Faxed prescriptions are turned off. An administrator turns them on in Settings.');
  return s;
}

/** Builds the PDF for a prescription row (signed: with the signature; otherwise a marked preview). */
async function buildPdf(c: Db, r: any, signedAt: Date, mode: FaxMode | 'manual', preview: boolean) {
  // one at a time: c may be a transaction's client
  const p = await c.query("SELECT first_name, last_name, to_char(dob,'YYYY-MM-DD') dob, addr, phone, nka, is_demo FROM patients WHERE id=$1", [r.patient_id]);
  const al = await c.query("SELECT allergen, reaction FROM patient_allergies WHERE patient_id=$1 AND status='active' ORDER BY allergen", [r.patient_id]);
  const clinic = { rows: [await practice(c)] as any[] };
  const pr = await c.query("SELECT u.name, u.cred, u.role, u.npi, e.signature, e.license_no, e.delegating_md, e.dea_number, to_char(e.eprx_waiver_until,'YYYY-MM-DD') waiver FROM users u LEFT JOIN erx_prescribers e ON e.user_id=u.id WHERE u.id=$1", [r.prescriber_id]);
  const ph = r.pharmacy_id ? await c.query('SELECT * FROM pharmacies WHERE id=$1', [r.pharmacy_id]) : { rows: [] as any[] };
  const prep = await c.query('SELECT name, cred FROM users WHERE id=$1', [r.prepared_by]);
  const P = p.rows[0], C = clinic.rows[0]?.value ?? {}, U = pr.rows[0], F = ph.rows[0], fs = await getFax(c);
  const A = al.rows.length ? al.rows.map((a) => a.allergen + (a.reaction ? ` (${a.reaction})` : '')).join('; ') : P.nka ? 'No known drug allergies' : 'Not recorded';
  const prepared = prep.rows[0] && r.prepared_by !== r.prescriber_id ? [prep.rows[0].name, prep.rows[0].cred].filter(Boolean).join(', ') : '';
  const wet = r.channel === 'paper';
  const watermark = preview ? 'DRAFT - NOT SIGNED' : P.is_demo ? 'SAMPLE PATIENT - NOT VALID' : wet ? '' : mode === 'practice' ? 'PRACTICE - NOT VALID' : mode === 'test' ? 'TEST - NOT VALID' : '';
  return rxPdf({
    clinic: { name: C.dba || PRACTICE.dba, addr: C.addr || PRACTICE.addr, phone: C.phone || PRACTICE.phone, fax: fs.from || C.fax || PRACTICE.fax },
    patient: { name: `${P.first_name} ${P.last_name}`, dob: P.dob, addr: P.addr, phone: P.phone }, allergies: A,
    drug: r.drug, strength: r.strength, form: r.form, route: r.route, directions: r.directions, quantity: r.quantity, unit: r.unit, refills: r.refills, daysSupply: r.days_supply,
    indication: r.indication, daw: r.daw, note: r.pharmacy_note,
    controlled: r.schedule ? { schedule: r.schedule, basis: r.cs_basis, waiverUntil: U.waiver ?? '', indicationWithheld: r.indication_withheld, pmpCheckedAt: r.pmp_checked_at } : null,
    pharmacy: F ? { name: F.name, addr: addr(F), phone: F.phone, fax: F.fax } : null, wet,
    prescriber: { name: U.name, cred: U.cred, role: U.role, npi: U.npi, license: U.license_no ?? '', delegating: U.delegating_md ?? '', signature: preview ? '' : U.signature ?? '', dea: r.schedule ? U.dea_number ?? '' : '' },
    preparedBy: prepared, signedAt, timeZone: cfg.CLINIC_TZ, reference: String(r.id).slice(0, 8).toUpperCase(), watermark,
  });
}

/** Sends (or resends) the signed fax; records the outcome. Runs after the signature is committed. */
async function sendFax(rid: string, actor: any) {
  const r = (await pool.query("SELECT r.*, p.is_demo FROM prescriptions r JOIN patients p ON p.id=r.patient_id WHERE r.id=$1", [rid])).rows[0];
  const s: FaxSettings = await getFax(pool);
  const mode = r.fax_mode as FaxMode;
  const doc = (await pool.query('SELECT pdf FROM prescription_pdfs WHERE prescription_id=$1', [rid])).rows[0];
  const to = destination(s, r.pharmacy_fax, mode);
  try {
    if (s.mode !== mode) throw new HttpError(409, `Faxing is now set to ${s.mode}; this prescription was signed in ${mode} mode. Void it and write it again.`);
    if (mode === 'live' && r.is_demo) throw new HttpError(400, 'Demo patients are never faxed on the live site.');
    if (!to) throw new HttpError(400, 'Set the test fax number in Settings → Faxed prescriptions.');
    const id = await faxApi(pool, s, mode).send(doc.pdf, to, `Velox Rx ${String(rid).slice(0, 8).toUpperCase()}`);
    await tx(async (c) => {
      await c.query("UPDATE prescriptions SET fax_status='sending', fax_id=$2, fax_error='', fax_tries=fax_tries+1 WHERE id=$1", [rid, id]);
      await audit(c, actor, 'Prescription faxed', `${r.drug} ${r.strength} · to ${fmtPhone(to)}${mode !== 'live' ? ` (${mode})` : ''} · Fax.Plus ${id}`, r.patient_id);
    });
  } catch (e: any) {
    await tx(async (c) => {
      await c.query("UPDATE prescriptions SET fax_status='failed', fax_error=$2, fax_tries=fax_tries+1 WHERE id=$1", [rid, String(e.message).slice(0, 300)]);
      await audit(c, actor, 'Prescription fax failed', `${r.drug} ${r.strength} · ${String(e.message).slice(0, 200)}`, r.patient_id);
    });
  }
  return checkFax(rid);
}
async function checkFax(rid: string) {
  const r = (await pool.query('SELECT id, patient_id, fax_status, fax_id, fax_mode, drug FROM prescriptions WHERE id=$1', [rid])).rows[0];
  if (r?.fax_status !== 'sending' || !r.fax_id) return;
  try {
    const s = await getFax(pool);
    const st = await faxApi(pool, s, r.fax_mode).status(r.fax_id);
    if (st.status === 'sending') return;
    await tx(async (c) => {
      await c.query(`UPDATE prescriptions SET fax_status=$2, fax_error=$3, fax_sent_at=CASE WHEN $2='sent' THEN now() ELSE fax_sent_at END WHERE id=$1 AND fax_status='sending'`, [rid, st.status, st.error]);
      await audit(c, { id: null, name: 'Fax.Plus', role: '', ip: '' } as any, st.status === 'sent' ? 'Prescription fax delivered' : 'Prescription fax failed', `${r.drug}${st.error ? ' · ' + st.error : ''}`, r.patient_id);
    });
  } catch { /* checked again next time */ }
}

/** Texas and DEA rules for a written Schedule III–V prescription (Health & Safety Code §§481.074(k), 481.0755; 21 CFR 1306.05). */
async function checkControlled(c: Db, pid: string, b: any, sch: string) {
  const miss: string[] = [];
  const e = (await c.query("SELECT dea_number, dea_expires, to_char(eprx_waiver_until,'YYYY-MM-DD') waiver FROM erx_prescribers WHERE user_id=$1", [b.prescriberId])).rows[0];
  if (!e?.dea_number) throw new HttpError(400, "The prescriber's DEA number isn't on file. An administrator adds it in Settings → e-Prescribing → the prescriber.");
  if (!deaValid(e.dea_number)) throw new HttpError(400, "The prescriber's DEA number on file isn't valid. Check it in Settings → e-Prescribing.");
  if (e.dea_expires && new Date(e.dea_expires) < new Date(new Date().toDateString())) throw new HttpError(400, "The prescriber's DEA registration on file has expired.");
  if (!CS_BASIS.some(([k]) => k === b.csBasis)) throw new HttpError(400, 'Choose why this controlled substance is written on paper instead of e-prescribed (Texas requires e-prescribing unless an exception applies).');
  if (b.csBasis === 'waiver' && !(e.waiver && e.waiver >= today())) throw new HttpError(400, "No current Texas e-prescribing waiver is on file for this prescriber. Add the waiver's expiration date in Settings → e-Prescribing, or choose another reason.");
  const p = (await c.query('SELECT addr, dob FROM patients WHERE id=$1', [pid])).rows[0];
  if (!String(p?.addr ?? '').trim()) miss.push("the patient's address (Demographics)");
  if (!p?.dob) miss.push("the patient's date of birth");
  if (!b.indication && !b.indicationWithheld) miss.push('the intended use (or check that it is withheld in the patient\'s best interest)');
  if (!/^\d{1,4}$/.test(b.quantity)) miss.push('a whole-number quantity');
  if (Number(b.refills || 0) > 5) throw new HttpError(400, 'Schedule III–V prescriptions may have at most 5 refills, within 6 months of the date issued.');
  if (pmpRequired(b.drug) && !b.pmpChecked) throw new HttpError(400, `Texas requires checking the Prescription Monitoring Program before prescribing ${b.drug}. Check the PMP, then confirm it.`);
  if (miss.length) throw new HttpError(400, `A written controlled-substance prescription needs ${miss.join(', ')}.`);
  if (!b.pharmacyId && b.csBasis === 'outofstate') throw new HttpError(400, 'Choose the out-of-state pharmacy.');
}

export async function faxRxRoutes(app: FastifyInstance) {
  /* ------------------------------------------------------------ pharmacies */
  app.get('/api/pharmacies', anyone, async (req) => {
    const { q = '', all = '' } = req.query as Record<string, string>;
    const r = await pool.query(`SELECT * FROM pharmacies WHERE ($2 = '1' OR active) AND ($1 = '' OR name ILIKE '%'||$1||'%' OR city ILIKE $1||'%' OR zip LIKE $1||'%' OR fax LIKE '%'||regexp_replace($1,'\\D','','g')||'%' AND length(regexp_replace($1,'\\D','','g')) >= 4)
      ORDER BY active DESC, lower(name) LIMIT 200`, [String(q).trim().slice(0, 60), all]);
    return r.rows.map(pharmacyOut);
  });
  app.post('/api/pharmacies', clinical, async (req) => {
    const b = Pharmacy.parse(req.body);
    const fax = e164(b.fax);
    if (!fax) throw new HttpError(400, 'Enter the pharmacy fax number (10 digits).');
    if (e164(b.faxConfirm ?? '') !== fax) throw new HttpError(400, 'The two fax numbers do not match. A wrong number sends patient information to a stranger: check it with the pharmacy.');
    return tx(async (c) => {
      if ((await c.query('SELECT 1 FROM pharmacies WHERE fax=$1 AND active', [fax])).rowCount) throw new HttpError(409, 'A pharmacy with that fax number is already listed.');
      const r = (await c.query(`INSERT INTO pharmacies(name,street,city,state,zip,phone,fax,ncpdp,note,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [b.name, b.street, b.city, b.state, b.zip, b.phone, fax, b.ncpdp, b.note, req.user!.id])).rows[0];
      await audit(c, req.actor, 'Pharmacy added', `${b.name} · fax ${fmtPhone(fax)}`);
      return pharmacyOut(r);
    });
  });
  app.put('/api/pharmacies/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string };
    const b = Pharmacy.extend({ active: z.boolean().default(true) }).parse(req.body);
    const fax = e164(b.fax);
    if (!fax) throw new HttpError(400, 'Enter the pharmacy fax number (10 digits).');
    return tx(async (c) => {
      const old = (await c.query('SELECT * FROM pharmacies WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!old) throw new HttpError(404, 'Pharmacy not found');
      if (fax !== old.fax && e164(b.faxConfirm ?? '') !== fax) throw new HttpError(400, 'Type the new fax number twice to change it.');
      const r = (await c.query(`UPDATE pharmacies SET name=$2,street=$3,city=$4,state=$5,zip=$6,phone=$7,fax=$8,ncpdp=$9,note=$10,active=$11,updated_at=now() WHERE id=$1 RETURNING *`,
        [id, b.name, b.street, b.city, b.state, b.zip, b.phone, fax, b.ncpdp, b.note, b.active])).rows[0];
      await audit(c, req.actor, 'Pharmacy changed', `${b.name}${fax !== old.fax ? ` · fax ${fmtPhone(old.fax)} → ${fmtPhone(fax)}` : ''}${b.active !== old.active ? (b.active ? ' · reactivated' : ' · deactivated') : ''}`);
      return pharmacyOut(r);
    });
  });

  /* ------------------------------------------------------------ status for the Medications tab */
  app.get('/api/fax/status', anyone, async (req) => {
    const s = await getFax(pool), me = req.user!;
    const e = (await pool.query('SELECT signature, license_no, delegating_md, signature_at FROM erx_prescribers WHERE user_id=$1', [me.id])).rows[0];
    return { mode: s.mode, enabled: s.mode !== 'off', testTo: s.mode === 'test' ? fmtPhone(s.testTo) : '', canSign: ['MD', 'NP'].includes(me.role),
      hasSignature: !!e?.signature, signatureAt: e?.signature_at ?? null, license: e?.license_no ?? '', delegating: e?.delegating_md ?? '', needsDelegating: me.role === 'NP' && !e?.delegating_md };
  });

  /* ------------------------------------------------------------ write, sign, send */
  app.post('/api/patients/:pid/faxrx', clinical, async (req) => {
    const { pid } = req.params as { pid: string };
    const b = Rx.parse(req.body);
    const sch = scheduleOf(b);
    if (sch === 'II') throw new HttpError(400, CII_MSG);
    if (sch && b.delivery !== 'paper') throw new HttpError(400, 'Controlled substances are printed for the prescriber\'s ink signature, not signed and faxed from the EHR (DEA requires a manual signature on a paper or faxed prescription).');
    const paper = b.delivery === 'paper';
    const s = paper ? null : await needMode(pool);
    if (!paper && !b.pharmacyId) throw new HttpError(400, 'Choose the pharmacy to fax it to.');
    const id = await tx(async (c) => {
      const p = (await c.query("SELECT status FROM patients WHERE id=$1", [pid])).rows[0];
      if (!p) throw new HttpError(404, 'Patient not found');
      if (p.status === 'Discharged') throw new HttpError(409, 'The patient is discharged.');
      const pr = (await c.query("SELECT name, cred FROM users WHERE id=$1 AND role IN ('MD','NP') AND active", [b.prescriberId])).rows[0];
      if (!pr) throw new HttpError(400, 'Choose an active physician or nurse practitioner as the prescriber.');
      const ph = b.pharmacyId ? (await c.query('SELECT * FROM pharmacies WHERE id=$1 AND active', [b.pharmacyId])).rows[0] : null;
      if (b.pharmacyId && !ph) throw new HttpError(400, 'Choose the pharmacy.');
      if (sch) await checkControlled(c, pid, b, sch);
      const r = (await c.query(`INSERT INTO prescriptions(patient_id,channel,prescriber_id,prescriber_name,drug,strength,form,route,rxcui,directions,quantity,unit,refills,days_supply,indication,daw,pharmacy_note,pharmacy_id,pharmacy,pharmacy_fax,prepared_by,status,fax_mode,
          schedule,cs_basis,indication_withheld,pmp_checked_at,pmp_checked_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,'Draft',$22,$23,$24,$25,$26,$27) RETURNING *`,
        [pid, paper ? 'paper' : 'fax', b.prescriberId, [pr.name, pr.cred].filter(Boolean).join(', '), b.drug, b.strength, b.form, b.route, b.rxcui, b.directions, b.quantity, b.unit, b.refills || '0', b.daysSupply,
          sch && b.indicationWithheld ? '' : b.indication, b.daw, b.note, ph?.id ?? null, ph?.name ?? '', ph?.fax ?? '', req.user!.id, paper ? 'manual' : s!.mode,
          sch, sch ? b.csBasis : '', !!sch && b.indicationWithheld, sch && b.pmpChecked ? new Date() : null, sch && b.pmpChecked ? req.user!.id : null])).rows[0];
      if (b.setPreferred && ph) await c.query('UPDATE patients SET pharmacy_id=$2 WHERE id=$1', [pid, ph.id]);
      if (paper) {
        // printed now: the document is kept and the prescription locked, so the paper matches the record
        const at = new Date();
        const { pdf, sha256 } = await buildPdf(c, r, at, 'manual', false);
        await c.query("UPDATE prescriptions SET status='Printed', printed_at=$2, printed_by=$3 WHERE id=$1", [r.id, at, req.user!.id]);
        await c.query('INSERT INTO prescription_pdfs(prescription_id,pdf,sha256) VALUES ($1,$2,$3)', [r.id, pdf, sha256]);
        await audit(c, req.actor, sch ? 'Controlled substance prescription printed for signature' : 'Prescription printed for signature', `${b.drug} ${b.strength}${sch ? ` · Schedule ${sch} · ${CS_BASIS.find(([k]) => k === b.csBasis)?.[0] ?? ''}${b.pmpChecked ? ' · PMP checked' : ''}` : ''} · qty ${b.quantity} · prescriber ${pr.name}${ph ? ' · ' + ph.name : ''} · PDF sha256 ${sha256.slice(0, 16)}`, pid);
      } else {
        await audit(c, req.actor, 'Prescription written (to fax)', `${b.drug} ${b.strength} · qty ${b.quantity} · ${ph.name} · prescriber ${pr.name}${b.prescriberId === req.user!.id ? '' : ' (waiting for signature)'}`, pid);
      }
      return r.id as string;
    });
    return { id, ...(await loadMeds(pool, pid)) };
  });

  /** A printed prescription, signed in ink, was faxed by staff, handed to the patient or caregiver, or mailed. */
  app.post('/api/prescriptions/:id/delivered', clinical, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ how: z.enum(['fax', 'hand', 'mail']), note: t(300), inkSigned: z.literal(true, { message: 'Confirm that the prescriber signed it in ink.' }) }).parse(req.body);
    const pid = await tx(async (c) => {
      const r = (await c.query("SELECT * FROM prescriptions WHERE id=$1 AND channel='paper' FOR UPDATE", [id])).rows[0];
      if (!r) throw new HttpError(404, 'Not found');
      if (r.status !== 'Printed') throw new HttpError(409, 'This prescription was voided.');
      if (r.fax_status === 'sent') throw new HttpError(409, 'Already recorded as sent.');
      if (b.how === 'fax' && !r.pharmacy_id) throw new HttpError(400, 'No pharmacy is on this prescription. Record it as given to the patient, or void it and write it again with the pharmacy.');
      await c.query("UPDATE prescriptions SET fax_status='sent', fax_sent_at=now(), delivered_how=$2, delivered_note=$3, delivered_by=$4 WHERE id=$1", [id, b.how, b.note, req.user!.id]);
      await c.query(`INSERT INTO patient_medications(patient_id,name,strength,form,route,directions,indication,prescriber,start_date,rxcui,source,prescription_id,created_by,updated_by)
        SELECT $1,$2,$3,$4,$5,$6,$7,$8,current_date,$9,'prescribed',$10::uuid,$11,$11 WHERE NOT EXISTS (SELECT 1 FROM patient_medications WHERE prescription_id=$10::uuid)`,
        [r.patient_id, r.drug, r.strength, r.form, r.route, r.directions, r.indication, r.prescriber_name, r.rxcui, id, req.user!.id]);
      await c.query('UPDATE patients SET med_list=true WHERE id=$1', [r.patient_id]);
      const how = { fax: `faxed by staff to ${r.pharmacy} (${fmtPhone(r.pharmacy_fax)})`, hand: 'given to the patient or caregiver', mail: 'mailed' }[b.how];
      await audit(c, req.actor, 'Printed prescription sent', `${r.drug} ${r.strength} · signed in ink by ${r.prescriber_name} · ${how}${b.note ? ' · ' + b.note : ''}`, r.patient_id);
      return r.patient_id as string;
    });
    return loadMeds(pool, pid);
  });

  app.get('/api/prescriptions/:id/pdf', anyone, async (req, reply) => {
    const { id } = req.params as { id: string };
    const r = (await pool.query("SELECT r.*, p.last_name FROM prescriptions r JOIN patients p ON p.id=r.patient_id WHERE r.id=$1 AND r.channel IN ('fax','paper')", [id])).rows[0];
    if (!r) throw new HttpError(404, 'Not found');
    const dl = (req.query as Record<string, string>).download === '1';
    let pdf: Buffer;
    if (r.signed_at || r.printed_at) pdf = (await pool.query('SELECT pdf FROM prescription_pdfs WHERE prescription_id=$1', [id])).rows[0].pdf;
    else pdf = (await buildPdf(pool, r, new Date(), r.fax_mode, true)).pdf;
    await tx((c) => audit(c, req.actor, dl ? 'Prescription PDF downloaded' : 'Prescription PDF viewed', r.drug, r.patient_id));
    const when = new Date(r.printed_at || r.signed_at || Date.now()).toISOString().slice(0, 10);
    const name = `Rx-${String(r.last_name).replace(/[^A-Za-z]/g, '').slice(0, 20)}-${when}-${String(r.drug).replace(/[^A-Za-z0-9]+/g, '-').slice(0, 30)}.pdf`;
    return reply.header('Content-Type', 'application/pdf').header('Content-Disposition', `${dl ? 'attachment' : 'inline'}; filename="${name}"`).header('Cache-Control', 'no-store').send(pdf);
  });

  app.post('/api/prescriptions/:id/sign', prescriber, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ password: z.string().max(200).optional(), signature: z.string().regex(SIG, 'Draw your signature').optional(), license: z.string().trim().max(40).optional(), delegating: z.string().trim().max(300).optional() }).parse(req.body);
    const me = req.user!;
    await confirmPassword(me.id, b.password);
    const pid = await tx(async (c) => {
      const r = (await c.query("SELECT * FROM prescriptions WHERE id=$1 AND channel='fax' FOR UPDATE", [id])).rows[0];
      if (!r) throw new HttpError(404, 'Not found');
      if (r.status !== 'Draft') throw new HttpError(409, `This prescription is ${r.status.toLowerCase()}.`);
      if (r.prescriber_id !== me.id) throw new HttpError(403, `Only ${r.prescriber_name} can sign this prescription.`);
      guardControlled(r.drug);
      const s = await getFax(c);
      if (s.mode === 'off') throw new HttpError(400, 'Faxed prescriptions are turned off.');
      if (s.mode !== r.fax_mode) await c.query('UPDATE prescriptions SET fax_mode=$2 WHERE id=$1', [id, s.mode]), (r.fax_mode = s.mode);
      if ((await c.query('SELECT 1 FROM pharmacies WHERE id=$1 AND active AND fax=$2', [r.pharmacy_id, r.pharmacy_fax])).rowCount === 0) throw new HttpError(409, 'The pharmacy was changed or removed since this was written. Void it and write it again.');
      await c.query('INSERT INTO erx_prescribers(user_id, updated_by) VALUES ($1,$1) ON CONFLICT (user_id) DO NOTHING', [me.id]);
      if (b.signature) await c.query('UPDATE erx_prescribers SET signature=$2, signature_at=now(), updated_at=now() WHERE user_id=$1', [me.id, b.signature]);
      if (b.license !== undefined) await c.query('UPDATE erx_prescribers SET license_no=$2 WHERE user_id=$1', [me.id, b.license]);
      if (b.delegating !== undefined) await c.query('UPDATE erx_prescribers SET delegating_md=$2 WHERE user_id=$1', [me.id, b.delegating]);
      const e = (await c.query('SELECT signature, delegating_md FROM erx_prescribers WHERE user_id=$1', [me.id])).rows[0];
      if (!e.signature) throw new HttpError(400, 'Draw your signature first. It is saved for your future faxed prescriptions.');
      if (me.role === 'NP' && !e.delegating_md) throw new HttpError(400, "Texas requires the delegating physician's name, address and phone on a nurse practitioner's prescription. Enter it before signing.");
      const at = new Date();
      const { pdf, sha256 } = await buildPdf(c, r, at, r.fax_mode, false);
      await c.query("UPDATE prescriptions SET status='Signed', signed_by=$2, signed_at=$3, written_at=$3 WHERE id=$1", [id, me.id, at]);
      await c.query('INSERT INTO prescription_pdfs(prescription_id,pdf,sha256) VALUES ($1,$2,$3)', [id, pdf, sha256]);
      await c.query(`INSERT INTO patient_medications(patient_id,name,strength,form,route,directions,indication,prescriber,start_date,rxcui,source,prescription_id,created_by,updated_by)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'prescribed',$11,$12,$12)`, [r.patient_id, r.drug, r.strength, r.form, r.route, r.directions, r.indication, r.prescriber_name, at.toISOString().slice(0, 10), r.rxcui, id, me.id]);
      await c.query('UPDATE patients SET med_list=true WHERE id=$1', [r.patient_id]);
      await audit(c, req.actor, 'Prescription signed', `${r.drug} ${r.strength} · qty ${r.quantity}, ${r.refills} refills · ${r.pharmacy} · PDF sha256 ${sha256.slice(0, 16)}${b.signature ? ' · signature updated' : ''}`, r.patient_id);
      return r.patient_id as string;
    });
    await sendFax(id, req.actor);
    return loadMeds(pool, pid);
  });

  app.post('/api/prescriptions/:id/fax', clinical, async (req) => {
    const { id } = req.params as { id: string };
    const r = (await pool.query("SELECT patient_id, status, fax_status FROM prescriptions WHERE id=$1 AND channel='fax'", [id])).rows[0];
    if (!r) throw new HttpError(404, 'Not found');
    if (r.status !== 'Signed') throw new HttpError(409, r.status === 'Draft' ? 'The prescriber has not signed it yet.' : 'This prescription was voided.');
    if (!['failed', ''].includes(r.fax_status)) throw new HttpError(409, r.fax_status === 'sent' ? 'It was already delivered.' : 'It is still being sent.');
    await sendFax(id, req.actor);
    return loadMeds(pool, r.patient_id);
  });

  app.post('/api/patients/:pid/faxrx/check', anyone, async (req) => {
    const { pid } = req.params as { pid: string };
    const L = (await pool.query("SELECT id FROM prescriptions WHERE patient_id=$1 AND channel='fax' AND fax_status='sending' AND written_at > now() - interval '3 days'", [pid])).rows;
    for (const r of L) await checkFax(r.id);
    return loadMeds(pool, pid);
  });

  app.post('/api/prescriptions/:id/void', clinical, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ reason: z.string().trim().min(3, 'Enter the reason').max(300) }).parse(req.body);
    const me = req.user!;
    const pid = await tx(async (c) => {
      const r = (await c.query("SELECT * FROM prescriptions WHERE id=$1 AND channel IN ('fax','paper') FOR UPDATE", [id])).rows[0];
      if (!r) throw new HttpError(404, 'Not found');
      if (r.status === 'Voided') throw new HttpError(409, 'Already voided.');
      if ((r.status === 'Signed' || r.fax_status === 'sent') && !['MD', 'NP'].includes(me.role)) throw new HttpError(403, 'Only a physician or nurse practitioner can void a prescription that was sent.');
      await c.query("UPDATE prescriptions SET status='Voided', voided_at=now(), voided_by=$2, void_reason=$3 WHERE id=$1", [id, me.id, b.reason]);
      await c.query("UPDATE patient_medications SET status='discontinued', end_date=current_date, stop_reason=$2, updated_by=$3, updated_at=now() WHERE prescription_id=$1 AND status='active'", [id, 'Prescription voided: ' + b.reason, me.id]);
      const was = r.status === 'Signed' ? `was faxed to ${r.pharmacy}` : r.channel === 'paper' ? (r.fax_status === 'sent' ? `printed and ${r.delivered_how === 'fax' ? 'faxed by staff' : r.delivered_how === 'hand' ? 'given to the patient' : 'mailed'}` : 'printed, not sent') : 'draft';
      await audit(c, req.actor, 'Prescription voided', `${r.drug} ${r.strength} · ${was} · ${b.reason}`, r.patient_id);
      return r.patient_id as string;
    });
    return loadMeds(pool, pid);
  });

  /* ------------------------------------------------------------ settings (administrators) */
  app.get('/api/admin/fax', { preHandler: requireAdmin }, async () => {
    const s = await getFax(pool);
    const sent = (await pool.query("SELECT count(*)::int n FROM prescriptions WHERE channel='fax' AND fax_status='sent' AND written_at > now() - interval '30 days'")).rows[0].n;
    return { settings: { mode: s.mode, from: s.from, fromShown: fmtPhone(s.from), testTo: s.testTo, testToShown: fmtPhone(s.testTo), hasToken: !!s.token, updatedAt: s.updatedAt, updatedBy: s.updatedBy }, modes: allowedFaxModes(), sent30: sent };
  });
  app.put('/api/admin/fax', { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ mode: z.enum(['off', 'practice', 'test', 'live']), from: t(30), testTo: t(30), token: z.string().trim().max(400).optional() }).parse(req.body);
    if (!allowedFaxModes().includes(b.mode)) throw new HttpError(400, b.mode === 'live' ? 'Live faxing can only be used on the live site.' : 'Practice and test faxing are not available on the live site.');
    const from = b.from ? e164(b.from) : '', testTo = b.testTo ? e164(b.testTo) : '';
    if (b.from && !from) throw new HttpError(400, 'The sending fax number is not a US fax number.');
    if (b.testTo && !testTo) throw new HttpError(400, 'The test fax number is not a US fax number.');
    await tx(async (c) => {
      const cur = (await c.query("SELECT value FROM settings WHERE key='fax' FOR UPDATE")).rows[0]?.value ?? {};
      const v = { ...cur, mode: b.mode, from, testTo, updatedAt: new Date().toISOString(), updatedBy: req.user!.name };
      if (b.token) v.token = sealSecret(b.token);
      if ((b.mode === 'test' || b.mode === 'live') && !v.token) throw new HttpError(400, 'Fax.Plus needs the personal access token (Fax.Plus → Settings → Integrations).');
      if (b.mode === 'test' && !testTo) throw new HttpError(400, 'Test mode sends every fax to one number of yours: enter the test fax number.');
      await c.query("INSERT INTO settings(key,value) VALUES ('fax',$1) ON CONFLICT (key) DO UPDATE SET value=$1", [v]);
      await audit(c, req.actor, 'Fax settings changed', `mode ${b.mode}${from ? ' · from ' + fmtPhone(from) : ''}${testTo ? ' · test to ' + fmtPhone(testTo) : ''}${b.token ? ' · access token replaced' : ''}`);
    });
    return { ok: true };
  });
}
