import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { pool, tx, HttpError } from '../db.js';
import type { Db } from '../db.js';
import { audit } from '../audit.js';
import { requireRole, requireAdmin, CLINICAL } from '../auth.js';
import { cfg, isStaging } from '../config.js';
import { sealSecret, verifyPassword } from '../localauth.js';
import { KINDS, SEVERITIES, refreshSummary, startLists, loadMeds } from '../meds.js';
import { getErx, allowedModes, ssoUrl, preparePatient, syncPatient, validDea, ssoCode, ssoVerify, baseUrl, type ErxMode } from '../dosespot.js';
import { openSecret } from '../localauth.js';
import { parseRxterms, allergenSuggestions } from '../../../shared/drugs.js';

const searchCache = new Map<string, { at: number; v: any }>();
/** GET from the NLM Clinical Tables service, cached for a day. Null when it can't be reached. */
async function clinicalTables(path: string, q: Record<string, string>) {
  const url = `${cfg.DRUG_API_BASE}/${path}?${new URLSearchParams(q)}`;
  const c = searchCache.get(url);
  if (c && Date.now() - c.at < 864e5) return c.v;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { Accept: 'application/json' } });
    if (!r.ok) return null;
    const v = await r.json();
    if (searchCache.size > 5000) searchCache.clear();
    searchCache.set(url, { at: Date.now(), v });
    return v;
  } catch { return null; }
}

/**
 * Allergies, the medication list, e-prescribing (DoseSpot) and the EPCS access records.
 * Clinical staff (MD, NP, therapist) keep the lists; physicians and nurse practitioners with a DoseSpot
 * account prescribe. RNs only reach their assigned patients (access guard).
 */
const clinical = { preHandler: requireRole(...CLINICAL) };
const anyone = { preHandler: requireRole(...CLINICAL, 'BILL') };
const PRESCRIBERS = ['MD', 'NP'];
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a full date');
const t = (n: number) => z.string().trim().max(n).default('');

const Allergy = z.object({ allergen: z.string().trim().min(1, 'Enter the allergen').max(200), kind: z.enum(KINDS).default('drug'), code: z.string().trim().max(120).regex(/^((rxcui|class|other):.+)?$/).default(''), reaction: t(200), severity: z.enum(SEVERITIES).default('unknown'), onset: t(60), note: t(500) });
const Med = z.object({
  name: z.string().trim().min(1, 'Enter the medication').max(200), strength: t(60), form: t(60), route: t(60), directions: t(500), prn: z.boolean().default(false),
  indication: t(200), prescriber: t(120), start: ymd.or(z.literal('')).default(''), note: t(500), rxcui: z.string().trim().regex(/^\d{0,12}$/).default(''),
});

async function patientOf(c: Db, table: string, id: string) {
  const r = (await c.query(`SELECT * FROM ${table} WHERE id=$1 FOR UPDATE`, [id])).rows[0];
  if (!r) throw new HttpError(404, 'Not found');
  return r;
}
const same = (a: unknown, b: string) => new Date(a as string).toISOString() === new Date(b).toISOString();
const medLabel = (m: { name: string; strength?: string }) => [m.name, m.strength].filter(Boolean).join(' ');

/** Prescribers must re-enter their password to approve or change controlled-substance access. */
async function confirmPassword(userId: string, pw: string | undefined) {
  const u = (await pool.query('SELECT password_hash FROM users WHERE id=$1', [userId])).rows[0];
  if (u?.password_hash) { if (!pw || !(await verifyPassword(pw, u.password_hash))) throw new HttpError(403, 'Your password is not correct.'); return; }
  if (cfg.AUTH_MODE === 'local') throw new HttpError(403, 'Set a password on your account before approving controlled-substance access.');
}

async function prescriberRow(db: Db, userId: string) {
  return (await db.query(`SELECT u.id, u.name, u.role, u.npi, u.active, p.dosespot_user_id, p.dea_number, to_char(p.dea_expires,'YYYY-MM-DD') dea_expires, to_char(p.idp_done_on,'YYYY-MM-DD') idp_done_on, coalesce(p.epcs_status,'none') epcs_status, coalesce(p.license_no,'') license_no, coalesce(p.delegating_md,'') delegating_md, to_char(p.eprx_waiver_until,'YYYY-MM-DD') eprx_waiver_until, (coalesce(p.signature,'') <> '') has_signature
    FROM users u LEFT JOIN erx_prescribers p ON p.user_id=u.id WHERE u.id=$1`, [userId])).rows[0];
}
const deaCurrent = (r: any) => !!r?.dea_number && (!r.dea_expires || r.dea_expires >= new Date().toISOString().slice(0, 10));

/** What the signed-in user can do with e-prescribing. */
async function erxStatus(db: Db, user: { id: string; role: string }) {
  const s = await getErx(db);
  const me = PRESCRIBERS.includes(user.role) ? await prescriberRow(db, user.id) : null;
  return {
    mode: s.mode, enabled: s.mode !== 'off', practice: s.mode === 'practice',
    canPrescribe: s.mode !== 'off' && !!me?.dosespot_user_id,
    prescriber: me ? { dosespotUserId: me.dosespot_user_id, epcs: me.epcs_status, deaCurrent: deaCurrent(me), deaExpires: me.dea_expires } : null,
  };
}

export async function erxRoutes(app: FastifyInstance) {
  /* ------------------------------------------------------------ lists */
  app.get('/api/patients/:pid/meds', anyone, async (req) => {
    const { pid } = req.params as { pid: string };
    return { ...(await loadMeds(pool, pid)), erx: await erxStatus(pool, req.user!) };
  });
  /** Starts the lists from the admission notes (charts admitted before the lists existed). */
  app.post('/api/patients/:pid/meds/start', clinical, async (req) => {
    const { pid } = req.params as { pid: string };
    await tx(async (c) => {
      const p = (await c.query('SELECT allergy, meds, med_list FROM patients WHERE id=$1 FOR UPDATE', [pid])).rows[0];
      if (!p) throw new HttpError(404, 'Patient not found');
      if (p.med_list) throw new HttpError(409, 'The lists were already started.');
      const n = await startLists(c, pid, p.allergy, p.meds, 'admission', req.user!.id);
      await audit(c, req.actor, 'Medication and allergy lists started', `${n.allergies} allergies, ${n.meds} medications from the admission notes`, pid);
    });
    return loadMeds(pool, pid);
  });
  app.post('/api/patients/:pid/allergies', clinical, async (req) => {
    const { pid } = req.params as { pid: string };
    const b = Allergy.parse(req.body);
    await tx(async (c) => {
      const p = (await c.query('SELECT nka FROM patients WHERE id=$1 FOR UPDATE', [pid])).rows[0];
      if (!p) throw new HttpError(404, 'Patient not found');
      await c.query('INSERT INTO patient_allergies(patient_id,allergen,kind,reaction,severity,onset,note,code,created_by,updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$9)', [pid, b.allergen, b.kind, b.reaction, b.severity, b.onset, b.note, b.code, req.user!.id]);
      if (p.nka) await c.query('UPDATE patients SET nka=false WHERE id=$1', [pid]);
      await refreshSummary(c, pid);
      await audit(c, req.actor, 'Allergy added', `${b.allergen}${b.reaction ? ' · ' + b.reaction : ''} · ${b.severity}${p.nka ? ' · "no known allergies" cleared' : ''}`, pid);
    });
    return loadMeds(pool, pid);
  });
  app.put('/api/allergies/:id', clinical, async (req) => {
    const { id } = req.params as { id: string };
    const b = Allergy.extend({ status: z.enum(['active', 'inactive', 'error']), updatedAt: z.string() }).parse(req.body);
    const pid = await tx(async (c) => {
      const a = await patientOf(c, 'patient_allergies', id);
      if (!same(a.updated_at, b.updatedAt)) throw new HttpError(409, 'Someone else changed this allergy. It has been reloaded.');
      if (a.status === 'error') throw new HttpError(409, 'This entry was marked entered in error.');
      if (b.status === 'error' && !b.note) throw new HttpError(400, 'Say why this entry was made in error (note).');
      await c.query('UPDATE patient_allergies SET allergen=$2,kind=$3,reaction=$4,severity=$5,onset=$6,note=$7,status=$8,updated_by=$9,code=$10,updated_at=now() WHERE id=$1', [id, b.allergen, b.kind, b.reaction, b.severity, b.onset, b.note, b.status, req.user!.id, b.code]);
      await refreshSummary(c, a.patient_id);
      await audit(c, req.actor, b.status === 'error' ? 'Allergy marked entered in error' : 'Allergy changed', `${b.allergen} · ${b.status}${b.note ? ' · ' + b.note : ''}`, a.patient_id);
      return a.patient_id as string;
    });
    return loadMeds(pool, pid);
  });
  app.post('/api/patients/:pid/nka', clinical, async (req) => {
    const { pid } = req.params as { pid: string };
    const { nka } = z.object({ nka: z.boolean() }).parse(req.body);
    await tx(async (c) => {
      const n = (await c.query("SELECT count(*)::int n FROM patient_allergies WHERE patient_id=$1 AND status='active'", [pid])).rows[0].n;
      if (nka && n) throw new HttpError(409, 'This patient has active allergies. Mark them inactive or entered in error first.');
      await c.query('UPDATE patients SET nka=$2 WHERE id=$1', [pid, nka]);
      await refreshSummary(c, pid);
      await audit(c, req.actor, nka ? 'No known allergies confirmed' : 'No known allergies cleared', '', pid);
    });
    return loadMeds(pool, pid);
  });
  app.post('/api/patients/:pid/medications', clinical, async (req) => {
    const { pid } = req.params as { pid: string };
    const b = Med.parse(req.body);
    await tx(async (c) => {
      if (!(await c.query('SELECT 1 FROM patients WHERE id=$1 FOR UPDATE', [pid])).rowCount) throw new HttpError(404, 'Patient not found');
      await c.query(`INSERT INTO patient_medications(patient_id,name,strength,form,route,directions,prn,indication,prescriber,start_date,note,rxcui,created_by,updated_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13)`,
        [pid, b.name, b.strength, b.form, b.route, b.directions, b.prn, b.indication, b.prescriber, b.start || null, b.note, b.rxcui, req.user!.id]);
      await refreshSummary(c, pid);
      await audit(c, req.actor, 'Medication added', `${medLabel(b)}${b.directions ? ' · ' + b.directions : ''}`, pid);
    });
    return loadMeds(pool, pid);
  });
  app.put('/api/medications/:id', clinical, async (req) => {
    const { id } = req.params as { id: string };
    const b = Med.extend({ updatedAt: z.string() }).parse(req.body);
    const pid = await tx(async (c) => {
      const m = await patientOf(c, 'patient_medications', id);
      if (!same(m.updated_at, b.updatedAt)) throw new HttpError(409, 'Someone else changed this medication. It has been reloaded.');
      if (m.status !== 'active') throw new HttpError(409, 'Only active medications can be edited.');
      if (m.prescription_id && (m.name !== b.name)) throw new HttpError(409, 'The medication of a prescription is changed in DoseSpot, not here.');
      await c.query('UPDATE patient_medications SET name=$2,strength=$3,form=$4,route=$5,directions=$6,prn=$7,indication=$8,prescriber=$9,start_date=$10,note=$11,updated_by=$12,rxcui=$13,updated_at=now() WHERE id=$1',
        [id, b.name, b.strength, b.form, b.route, b.directions, b.prn, b.indication, b.prescriber, b.start || null, b.note, req.user!.id, b.rxcui]);
      await refreshSummary(c, m.patient_id);
      await audit(c, req.actor, 'Medication changed', `${medLabel(b)}${b.directions ? ' · ' + b.directions : ''}`, m.patient_id);
      return m.patient_id as string;
    });
    return loadMeds(pool, pid);
  });
  /** Discontinue, or mark entered in error. */
  app.post('/api/medications/:id/stop', clinical, async (req) => {
    const { id } = req.params as { id: string };
    const b = z.object({ status: z.enum(['discontinued', 'error']), date: ymd.or(z.literal('')).default(''), reason: z.string().trim().min(1, 'Enter the reason').max(300) }).parse(req.body);
    const pid = await tx(async (c) => {
      const m = await patientOf(c, 'patient_medications', id);
      if (m.status !== 'active') throw new HttpError(409, 'This medication is not active.');
      await c.query('UPDATE patient_medications SET status=$2, end_date=$3, stop_reason=$4, updated_by=$5, updated_at=now() WHERE id=$1', [id, b.status, b.status === 'error' ? null : b.date || new Date().toISOString().slice(0, 10), b.reason, req.user!.id]);
      await refreshSummary(c, m.patient_id);
      await audit(c, req.actor, b.status === 'error' ? 'Medication marked entered in error' : 'Medication discontinued', `${medLabel(m)} · ${b.reason}${m.prescription_id ? ' · the prescription itself is cancelled in DoseSpot' : ''}`, m.patient_id);
      return m.patient_id as string;
    });
    return loadMeds(pool, pid);
  });
  app.post('/api/patients/:pid/meds/reviewed', clinical, async (req) => {
    const { pid } = req.params as { pid: string };
    const { note } = z.object({ note: t(300) }).parse(req.body ?? {});
    await tx(async (c) => {
      const p = (await c.query('SELECT med_list FROM patients WHERE id=$1 FOR UPDATE', [pid])).rows[0];
      if (!p) throw new HttpError(404, 'Patient not found');
      if (!p.med_list) await refreshSummary(c, pid);
      await c.query('UPDATE patients SET meds_reviewed_at=now(), meds_reviewed_by=$2 WHERE id=$1', [pid, req.user!.id]);
      await audit(c, req.actor, 'Medications and allergies reviewed with the patient', note, pid);
    });
    return loadMeds(pool, pid);
  });

  /* ------------------------------------------------------------ pick lists: drug and allergen search */
  // Only what was typed is sent to the National Library of Medicine; no patient information.
  app.get('/api/drugs/search', { ...anyone, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const q = String((req.query as any).q ?? '').trim().slice(0, 60);
    if (q.length < 2) return { drugs: [], offline: false };
    const r = await clinicalTables('rxterms/v3/search', { terms: q, ef: 'STRENGTHS_AND_FORMS,RXCUIS', maxList: '15' });
    return r ? { drugs: parseRxterms(r), offline: false } : { drugs: [], offline: true };
  });
  app.get('/api/drugs/allergens', { ...anyone, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const q = String((req.query as any).q ?? '').trim().slice(0, 60);
    const local = allergenSuggestions(q);
    if (q.length < 3) return { allergens: local, offline: false };
    const r = await clinicalTables('drug_ingredients/v3/search', { terms: q, df: 'code,name', maxList: '10' });
    const ingredients = Array.isArray(r?.[3]) ? (r[3] as string[][]).map(([code, name]) => ({ name, kind: 'drug', code: 'rxcui:' + code, group: 'Drug ingredient' })) : [];
    return { allergens: [...local, ...ingredients.filter((i) => !local.some((l) => l.name.toLowerCase() === i.name.toLowerCase()))], offline: !r };
  });

  /* ------------------------------------------------------------ e-prescribing */
  const prescriber = async (req: FastifyRequest) => {
    const s = await getErx(pool);
    if (s.mode === 'off') throw new HttpError(409, 'e-Prescribing is not turned on (Settings → e-Prescribing).');
    if (!PRESCRIBERS.includes(req.user!.role)) throw new HttpError(403, 'Only physicians and nurse practitioners prescribe.');
    const me = await prescriberRow(pool, req.user!.id);
    if (!me?.dosespot_user_id) throw new HttpError(409, 'Your DoseSpot account is not linked yet. An administrator adds your DoseSpot clinician ID in Settings → e-Prescribing.');
    return { s, me };
  };
  app.post('/api/patients/:pid/erx/launch', clinical, async (req) => {
    const { pid } = req.params as { pid: string };
    const { s, me } = await prescriber(req);
    const r = await tx(async (c) => {
      const prep = await preparePatient(c, s, pid);
      await audit(c, req.actor, 'e-Prescribing opened', `DoseSpot ${s.mode === 'practice' ? '(practice)' : s.mode} patient ${prep.dsId}${prep.allergiesSent ? '' : ' · allergies not sent: enter them in DoseSpot'}`, pid);
      return prep;
    });
    return { url: ssoUrl(s, String(me.dosespot_user_id), { patientId: r.dsId }), allergiesSent: r.allergiesSent, practice: s.mode === 'practice' };
  });
  app.post('/api/patients/:pid/erx/sync', clinical, async (req) => {
    const { pid } = req.params as { pid: string };
    const s = await getErx(pool);
    if (s.mode === 'off') throw new HttpError(409, 'e-Prescribing is not turned on.');
    const n = await tx(async (c) => {
      const n = await syncPatient(c, s, pid);
      await refreshSummary(c, pid);
      if (n.added || n.updated) await audit(c, req.actor, 'Prescriptions updated from DoseSpot', `${n.added} new, ${n.updated} updated`, pid);
      return n;
    });
    return { ...n, ...(await loadMeds(pool, pid)) };
  });
  /** DoseSpot's own inbox (refill requests, transmission errors) for the signed-in prescriber. */
  app.post('/api/erx/inbox', clinical, async (req) => {
    const { s, me } = await prescriber(req);
    return { url: ssoUrl(s, String(me.dosespot_user_id), { refillsErrors: true }) };
  });
  app.get('/api/erx/status', anyone, async (req) => erxStatus(pool, req.user!));
  /** Texas PMP check before controlled-substance prescriptions (Health & Safety Code 481.0764). */
  app.post('/api/prescriptions/:id/pmp', { preHandler: requireRole('MD', 'NP') }, async (req) => {
    const { id } = req.params as { id: string };
    const { note } = z.object({ note: t(300) }).parse(req.body ?? {});
    const pid = await tx(async (c) => {
      const r = await patientOf(c, 'prescriptions', id);
      if (r.pmp_checked_at) throw new HttpError(409, 'A PMP check is already recorded for this prescription.');
      await c.query('UPDATE prescriptions SET pmp_checked_at=now(), pmp_checked_by=$2, pmp_note=$3 WHERE id=$1', [id, req.user!.id, note]);
      await audit(c, req.actor, 'Texas PMP check recorded', `${r.drug}${r.schedule ? ' · C-' + r.schedule : ''}${note ? ' · ' + note : ''}`, r.patient_id);
      return r.patient_id as string;
    });
    return loadMeds(pool, pid);
  });

  /* ------------------------------------------------------------ settings and prescribers (administrators) */
  app.get('/api/admin/erx', { preHandler: requireAdmin }, async () => {
    const s = await getErx(pool);
    const list = (await pool.query(`SELECT u.id, u.name, u.cred, u.role, u.npi, u.active, p.dosespot_user_id, p.dea_number, to_char(p.dea_expires,'YYYY-MM-DD') dea_expires, to_char(p.idp_done_on,'YYYY-MM-DD') idp_done_on, coalesce(p.epcs_status,'none') epcs_status, coalesce(p.license_no,'') license_no, coalesce(p.delegating_md,'') delegating_md, to_char(p.eprx_waiver_until,'YYYY-MM-DD') eprx_waiver_until, (coalesce(p.signature,'') <> '') has_signature
      FROM users u LEFT JOIN erx_prescribers p ON p.user_id=u.id WHERE u.role IN ('MD','NP') AND (u.active OR p.user_id IS NOT NULL) ORDER BY u.active DESC, u.name`)).rows;
    const log = (await pool.query(`SELECT l.user_id, l.action, l.by_name, l.by_registrant, l.round, l.note, l.at FROM epcs_access_log l ORDER BY l.at DESC LIMIT 300`)).rows;
    return {
      settings: { mode: s.mode, clinicId: s.clinicId, apiUserId: s.apiUserId, hasClinicKey: !!s.clinicKey, hasSubscriptionKey: !!s.subscriptionKey, updatedAt: s.updatedAt, updatedBy: s.updatedBy },
      modes: allowedModes(), environment: isStaging ? 'staging' : cfg.NODE_ENV === 'production' ? 'production' : 'development',
      prescribers: list.map((r) => ({ ...r, deaCurrent: deaCurrent(r), approvals: currentApprovals(log, r.id), log: log.filter((l) => l.user_id === r.id) })),
    };
  });
  app.put('/api/admin/erx', { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ mode: z.enum(['off', 'practice', 'staging', 'production']), clinicId: z.string().trim().regex(/^\d{0,12}$/, 'The clinic ID is a number').default(''),
      apiUserId: z.string().trim().regex(/^\d{0,12}$/, 'The API user ID is a number').default(''), clinicKey: z.string().trim().max(200).optional(), subscriptionKey: z.string().trim().max(200).optional() }).parse(req.body);
    if (!allowedModes().includes(b.mode as ErxMode)) throw new HttpError(400, b.mode === 'practice' || b.mode === 'staging' ? 'Practice and DoseSpot test modes are not available on the live site.' : 'DoseSpot live can only be used on the live site.');
    await tx(async (c) => {
      const cur = (await c.query("SELECT value FROM settings WHERE key='erx' FOR UPDATE")).rows[0]?.value ?? {};
      const v = { ...cur, mode: b.mode, clinicId: b.clinicId, apiUserId: b.apiUserId, updatedAt: new Date().toISOString(), updatedBy: req.user!.name };
      if (b.clinicKey) v.clinicKey = sealSecret(b.clinicKey);
      if (b.subscriptionKey) v.subscriptionKey = sealSecret(b.subscriptionKey);
      if ((b.mode === 'staging' || b.mode === 'production') && (!v.clinicId || !v.clinicKey || !v.subscriptionKey || !v.apiUserId)) throw new HttpError(400, 'DoseSpot needs the clinic ID, clinic key, subscription key and API user ID.');
      await c.query("INSERT INTO settings(key,value) VALUES ('erx',$1) ON CONFLICT (key) DO UPDATE SET value=$1", [v]);
      await audit(c, req.actor, 'e-Prescribing settings changed', `mode ${b.mode}${b.clinicId ? ' · clinic ' + b.clinicId : ''}${b.clinicKey ? ' · clinic key replaced' : ''}${b.subscriptionKey ? ' · subscription key replaced' : ''}`);
    });
    return { ok: true };
  });
  app.put('/api/admin/erx/prescribers/:uid', { preHandler: requireAdmin }, async (req) => {
    const { uid } = req.params as { uid: string };
    const b = z.object({ dosespotUserId: z.string().trim().regex(/^\d{0,12}$/, 'The DoseSpot clinician ID is a number').default(''), deaNumber: z.string().trim().toUpperCase().default(''),
      deaExpires: ymd.or(z.literal('')).default(''), idpDoneOn: ymd.or(z.literal('')).default(''), licenseNo: t(40), delegatingMd: t(300), eprxWaiverUntil: ymd.or(z.literal('')).default('') }).parse(req.body);
    if (b.deaNumber && !validDea(b.deaNumber)) throw new HttpError(400, 'That DEA number is not valid (2 letters and 7 digits, with a check digit).');
    await tx(async (c) => {
      const u = (await c.query("SELECT name, role FROM users WHERE id=$1", [uid])).rows[0];
      if (!u || !PRESCRIBERS.includes(u.role)) throw new HttpError(404, 'Prescriber not found (physicians and nurse practitioners only).');
      if (b.dosespotUserId && (await c.query('SELECT 1 FROM erx_prescribers WHERE dosespot_user_id=$1 AND user_id<>$2', [b.dosespotUserId, uid])).rowCount) throw new HttpError(409, 'That DoseSpot clinician ID belongs to another user.');
      const old = (await c.query('SELECT dea_number, epcs_status FROM erx_prescribers WHERE user_id=$1 FOR UPDATE', [uid])).rows[0];
      // A changed DEA number ends controlled-substance access until it is approved again
      const reset = old && old.dea_number && old.dea_number !== b.deaNumber && old.epcs_status !== 'none';
      await c.query(`INSERT INTO erx_prescribers(user_id,dosespot_user_id,dea_number,dea_expires,idp_done_on,updated_by,updated_at,license_no,delegating_md,eprx_waiver_until) VALUES ($1,$2,$3,$4,$5,$6,now(),$7,$8,$9)
        ON CONFLICT (user_id) DO UPDATE SET dosespot_user_id=$2, dea_number=$3, dea_expires=$4, idp_done_on=$5, updated_by=$6, updated_at=now(), license_no=$7, delegating_md=$8, eprx_waiver_until=$9${reset ? ", epcs_status='revoked'" : ''}`,
        [uid, b.dosespotUserId || null, b.deaNumber, b.deaExpires || null, b.idpDoneOn || null, req.user!.id, b.licenseNo, b.delegatingMd, b.eprxWaiverUntil || null]);
      if (reset) await logEpcs(c, uid, 'revoke', req.user!, false, 'DEA number changed');
      await audit(c, req.actor, 'Prescriber e-prescribing details changed', `${u.name}${b.dosespotUserId ? ' · DoseSpot ' + b.dosespotUserId : ''}${b.deaNumber ? ' · DEA ' + b.deaNumber.slice(0, 2) + '•••••' + b.deaNumber.slice(-2) : ''}${reset ? ' · controlled-substance access ended (DEA number changed)' : ''}`);
    });
    return { ok: true };
  });

  /**
   * Controlled-substance (EPCS) access, 21 CFR 1311.125: granting it takes two people other than the
   * prescriber, at least one of them a DEA registrant. Each signs with their password. Revoking is
   * immediate by one person. The log can't be changed or deleted.
   */
  app.post('/api/erx/epcs/:uid', { preHandler: requireRole('MD', 'NP', 'THER', 'FRONT', 'BILL') }, async (req) => {
    const { uid } = req.params as { uid: string };
    const b = z.object({ action: z.enum(['request', 'approve', 'revoke']), note: t(300), password: z.string().max(200).optional() }).parse(req.body);
    const me = req.user!;
    if (b.action === 'request' && !me.isAdmin) throw new HttpError(403, 'An administrator starts the approval.');
    if (b.action === 'approve' && !(me.isAdmin || PRESCRIBERS.includes(me.role))) throw new HttpError(403, 'Approvers are administrators, physicians or nurse practitioners.');
    if (b.action === 'revoke' && !(me.isAdmin || me.id === uid)) throw new HttpError(403, 'Administrators (or the prescriber) can end access.');
    if (b.action !== 'revoke' && me.id === uid) throw new HttpError(403, 'Prescribers cannot request or approve their own access.');
    if (b.action !== 'request') await confirmPassword(me.id, b.password);
    return tx(async (c) => {
      const p = await prescriberRow(c, uid);
      if (!p || !PRESCRIBERS.includes(p.role)) throw new HttpError(404, 'Prescriber not found.');
      if (b.action !== 'revoke') {
        if (!p.dosespot_user_id) throw new HttpError(409, 'Link the DoseSpot clinician ID first.');
        if (!deaCurrent(p)) throw new HttpError(409, 'The prescriber needs a current DEA registration on file.');
        if (!p.idp_done_on) throw new HttpError(409, 'Record the date DoseSpot identity proofing was completed first.');
      }
      const status = p.epcs_status;
      if (b.action === 'request') {
        if (status === 'pending' || status === 'approved') throw new HttpError(409, status === 'approved' ? 'Already approved.' : 'Already waiting for approval.');
        await c.query("UPDATE erx_prescribers SET epcs_status='pending', updated_at=now() WHERE user_id=$1", [uid]);
        await logEpcs(c, uid, 'request', me, false, b.note);
      } else if (b.action === 'approve') {
        if (status !== 'pending') throw new HttpError(409, 'There is no request waiting for approval.');
        const log = (await c.query('SELECT * FROM epcs_access_log WHERE user_id=$1 ORDER BY at', [uid])).rows;
        const round = currentRound(log), prior = log.filter((l) => l.round === round && l.action === 'approve');
        if (prior.some((l) => l.by_user === me.id)) throw new HttpError(409, 'You already approved this request. A second person must approve.');
        const meRow = await prescriberRow(c, me.id), registrant = PRESCRIBERS.includes(me.role) && deaCurrent(meRow);
        if (prior.length === 1 && !prior[0].by_registrant && !registrant) throw new HttpError(409, 'One of the two approvers must be a DEA-registered prescriber. Ask a physician or nurse practitioner with a current DEA registration to approve.');
        await logEpcs(c, uid, 'approve', me, registrant, b.note, round);
        if (prior.length === 1) await c.query("UPDATE erx_prescribers SET epcs_status='approved', updated_at=now() WHERE user_id=$1", [uid]);
      } else {
        if (status === 'none' || status === 'revoked') throw new HttpError(409, 'There is no access to end.');
        await c.query("UPDATE erx_prescribers SET epcs_status='revoked', updated_at=now() WHERE user_id=$1", [uid]);
        await logEpcs(c, uid, 'revoke', me, false, b.note);
      }
      const after = (await prescriberRow(c, uid)).epcs_status;
      await audit(c, req.actor, { request: 'EPCS access requested', approve: after === 'approved' ? 'EPCS access approved (second approval)' : 'EPCS access approved (first approval)', revoke: 'EPCS access ended' }[b.action], `${p.name}${b.note ? ' · ' + b.note : ''}`);
      return { status: after };
    });
  });

  /** Requests waiting for this user's approval (dashboard). */
  app.get('/api/erx/epcs/pending', anyone, async (req) => {
    const me = req.user!;
    if (!(me.isAdmin || PRESCRIBERS.includes(me.role))) return [];
    const rows = (await pool.query(`SELECT u.id, u.name, u.cred, u.role FROM erx_prescribers p JOIN users u ON u.id=p.user_id WHERE p.epcs_status='pending' AND u.id<>$1 AND u.active`, [me.id])).rows;
    const log = (await pool.query('SELECT * FROM epcs_access_log WHERE user_id = ANY($1) ORDER BY at', [rows.map((r) => r.id)])).rows;
    return rows.map((r) => {
      const mine = log.filter((l) => l.user_id === r.id), round = currentRound(mine), appr = mine.filter((l) => l.round === round && l.action === 'approve');
      return { id: r.id, name: r.name, cred: r.cred, approvals: appr.map((a) => ({ by: a.by_name, registrant: a.by_registrant })), approvedByMe: appr.some((a) => a.by_user === me.id) };
    }).filter((r) => !r.approvedByMe);
  });

  /* ------------------------------------------------------------ practice e-prescribing (never on the live site) */
  const practice = async (req: FastifyRequest, reply: FastifyReply) => {
    if ((await getErx(pool)).mode !== 'practice') return reply.code(404).send('Practice e-prescribing is off.');
    if (!req.user || !PRESCRIBERS.includes(req.user.role)) return reply.code(403).send('Sign in to the EHR as a prescriber.');
  };
  // the practice prescribing screen posts a plain HTML form (this plugin only)
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string', bodyLimit: 20_000 }, (_req, body, done) => done(null, Object.fromEntries(new URLSearchParams(String(body)))));
  const page = (reply: FastifyReply, title: string, body: string) => reply.header('Content-Type', 'text/html; charset=utf-8')
    .header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; frame-ancestors 'self'; form-action 'self'").header('X-Frame-Options', 'SAMEORIGIN')
    .send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title><style>body{font:15px system-ui,sans-serif;margin:0;padding:20px;background:#f4f6fb;color:#0b1f4b}h1{font-size:20px;margin:0 0 4px}.b{background:#fff3cd;border:1px solid #e0b100;padding:8px 12px;border-radius:8px;margin:0 0 14px}form,table{background:#fff;border:1px solid #d6dcea;border-radius:10px;padding:14px;width:100%;box-sizing:border-box;margin-bottom:14px}label{display:block;font-size:13px;margin:6px 0}input,select{font:inherit;padding:6px;width:100%;box-sizing:border-box}.g{display:grid;grid-template-columns:repeat(auto-fit,minmax(170px,1fr));gap:8px}button{font:inherit;padding:8px 16px;border-radius:8px;border:0;background:#0b1f4b;color:#fff;cursor:pointer}td,th{padding:4px 8px;text-align:left;border-bottom:1px solid #eee;font-size:14px}</style></head><body>${body}</body></html>`);
  const esc = (s: unknown) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));
  app.get('/mock-dosespot/LoginSingleSignOn.aspx', { preHandler: practice }, async (req, reply) => {
    const q = req.query as Record<string, string>;
    const s = await getErx(pool), key = s.clinicKey ? openSecret(s.clinicKey) : '';
    const code = q.SingleSignOnCode ?? '', p = code.slice(0, 32);
    if (q.SingleSignOnClinicId !== s.clinicId || code !== ssoCode(p, key) || q.SingleSignOnUserIdVerify !== ssoVerify(p, q.SingleSignOnUserId ?? '', key)) return page(reply.code(403), 'Sign-in failed', '<h1>Single sign-on failed</h1><p>The sign-in code did not match.</p>');
    const banner = '<div class="b"><b>Practice e-prescribing.</b> Nothing is sent to a pharmacy. DoseSpot\'s real screen replaces this one when e-Prescribing is connected.</div>';
    if (q.RefillsErrors) return page(reply, 'Inbox', `${banner}<h1>Notifications</h1><p>No refill requests or transmission errors.</p>`);
    const pt = (await pool.query('SELECT * FROM mock_dosespot_patients WHERE id=$1', [q.PatientId])).rows[0];
    if (!pt) return page(reply.code(404), 'Not found', '<h1>Patient not found</h1>');
    const rx = (await pool.query('SELECT * FROM mock_dosespot_rx WHERE patient_id=$1 ORDER BY id DESC', [pt.id])).rows;
    const al = (pt.allergies as any[]).map((a) => esc(a.allergen)).join(', ') || 'none sent';
    return page(reply, 'Prescribe', `${banner}<h1>${esc(pt.data.LastName)}, ${esc(pt.data.FirstName)}</h1><p>DOB ${esc(pt.data.DateOfBirth)} · Allergies: ${al}</p>
      <form method="post" action="/mock-dosespot/rx"><input type="hidden" name="patient" value="${pt.id}"><input type="hidden" name="clinician" value="${esc(q.SingleSignOnUserId)}">
      <div class="g"><label>Medication<input name="drug" required placeholder="e.g. Cephalexin 500 mg capsule"></label><label>Directions<input name="directions" required placeholder="1 capsule by mouth 4 times daily"></label>
      <label>Quantity<input name="qty" required inputmode="numeric" value="28"></label><label>Refills<input name="refills" value="0"></label><label>Days supply<input name="days" value="7"></label>
      <label>Controlled substance<select name="schedule"><option value="">No</option><option value="2">Schedule II</option><option value="3">Schedule III</option><option value="4">Schedule IV</option><option value="5">Schedule V</option></select></label>
      <label>Pharmacy<select name="pharmacy"><option>Practice Pharmacy, Houston TX</option><option>Example Drug Store #12, Katy TX</option></select></label></div>
      <p><button type="submit">Send prescription</button></p></form>
      <table><thead><tr><th>Written</th><th>Medication</th><th>Directions</th><th>Qty</th><th>Status</th></tr></thead><tbody>${rx.map((r) => `<tr><td>${new Date(r.created_at).toLocaleString('en-US', { timeZone: cfg.CLINIC_TZ })}</td><td>${esc(r.data.DisplayName)}</td><td>${esc(r.data.Directions)}</td><td>${esc(r.data.Quantity)}</td><td>${r.data.Status === 7 ? 'Deleted' : 'Sent'}</td></tr>`).join('') || '<tr><td colspan="5">No prescriptions yet.</td></tr>'}</tbody></table>`);
  });
  app.post('/mock-dosespot/rx', { preHandler: practice }, async (req, reply) => {
    const b = req.body as Record<string, string>;
    const pt = (await pool.query('SELECT id FROM mock_dosespot_patients WHERE id=$1', [b.patient])).rows[0];
    if (!pt || !b.drug) return reply.code(400).send('Missing fields');
    await pool.query('INSERT INTO mock_dosespot_rx(patient_id, clinician_id, data) VALUES ($1,$2,$3)', [pt.id, Number(b.clinician) || 0,
      { DisplayName: String(b.drug).slice(0, 200), Directions: String(b.directions ?? '').slice(0, 300), Quantity: String(b.qty ?? ''), DispenseUnitDescription: 'Each', Refills: String(b.refills ?? '0'), DaysSupply: Number(b.days) || null, Schedule: b.schedule || '', PharmacyName: String(b.pharmacy ?? ''), Status: 4 }]);
    // back to the prescribing screen through a fresh sign-in
    const s = await getErx(pool);
    return reply.redirect(ssoUrl(s, String(b.clinician), { patientId: pt.id }).replace(baseUrl('practice'), '/mock-dosespot'), 303);
  });
}

/* ---------------------------------------------------------------- EPCS log helpers */
type LogRow = { user_id: string; action: string; by_user?: string; by_name: string; by_registrant: boolean; round: number; note: string; at: string };
const currentRound = (log: LogRow[]) => log.filter((l) => l.action === 'request').length;
function currentApprovals(log: LogRow[], uid: string) {
  const mine = log.filter((l) => l.user_id === uid);
  const round = currentRound(mine);
  return mine.filter((l) => l.round === round && l.action === 'approve').map((l) => ({ by: l.by_name, registrant: l.by_registrant, at: l.at }));
}
async function logEpcs(c: Db, uid: string, action: 'request' | 'approve' | 'revoke', by: { id: string; name: string }, registrant: boolean, note: string, round?: number) {
  const r = round ?? (await c.query("SELECT count(*)::int n FROM epcs_access_log WHERE user_id=$1 AND action='request'", [uid])).rows[0].n + (action === 'request' ? 1 : 0);
  await c.query('INSERT INTO epcs_access_log(user_id,action,by_user,by_name,by_registrant,round,note) VALUES ($1,$2,$3,$4,$5,$6,$7)', [uid, action, by.id, by.name, registrant, r, note]);
}
