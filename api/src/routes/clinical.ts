import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type pg from 'pg';
import { pool, tx, HttpError } from '../db.js';
import { audit, type Actor } from '../audit.js';
import { requireRole, CLINICAL } from '../auth.js';
import { patientOut, consentsOf, activeMeds, activeDx, formOut } from '../chart.js';
import { saveDataUrl } from '../storage.js';
import { DX, ASSESS, LABTESTS, FORMS, formRef, scoreAssessment, validateForm, today, fmtD, portalSignable, canCosign } from '../../../shared/psych.js';
import { ymd, txt, uuid, Id, Pid, lockPatient, addTask } from './common.js';

const clinical = { preHandler: requireRole(...CLINICAL) };
const formsRoles = { preHandler: requireRole(...CLINICAL, 'FRONT') };
const CLIN_ROLES = ['MD', 'NP', 'THER'];
/** Signature block for a clinician: name and credentials from the user record, never from the browser. */
async function providerSigner(c: pg.PoolClient, uid: string | null, name: string) {
  const u = uid ? (await c.query('SELECT name, cred, npi, license_no FROM users WHERE id=$1', [uid])).rows[0] : null;
  return { type: 'Provider', name: u?.name ?? name, rel: u?.cred ?? '', npi: u?.npi ?? '', license: u?.license_no ?? '' };
}
export const SIGNER_TYPES = ['Patient', 'Parent', 'Managing conservator', 'Guardian', 'Legally authorized representative'] as const;

/** Records a scored assessment and opens a follow-up task when a safety item is positive. Shared with the portal. */
export async function recordAssessment(c: pg.PoolClient, pid: string, type: string, answers: number[], via: 'staff' | 'portal', by: { id: string | null; name: string }, actor: Actor, date = today()) {
  const p = (await c.query('SELECT * FROM patients WHERE id=$1', [pid])).rows[0];
  let s: any; try { s = scoreAssessment(type, answers, patientOut(p)); } catch (e: any) { throw new HttpError(400, e.message); }
  const r = await c.query('INSERT INTO assessments(patient_id,type,date,score,band,lvl,answers,via,by_user,by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id, type, date, score, band, lvl, via, by_name',
    [pid, type, date, s.s, s.band, s.lvl, answers, via, by.id, by.name]);
  if (type === 'PHQ9' && answers[8] > 0) await addTask(c, 'High risk follow-up', pid, `${via === 'portal' ? 'Portal ' : ''}PHQ-9: item 9 positive (thoughts of self-harm) — contact patient today and complete C-SSRS`);
  if (type === 'CSSRS' && s.lvl === 3) await addTask(c, 'High risk follow-up', pid, 'C-SSRS high risk — immediate safety evaluation');
  await audit(c, actor, 'Assessment recorded', `${ASSESS[type as keyof typeof ASSESS].name}: ${s.s} (${s.band})${via === 'portal' ? ' via portal' : ''}`, pid);
  return { ...r.rows[0], s: r.rows[0].score, flag: s.flag || '' };
}

/** Validates and stores a signed form. Earlier signed copies of the same single-instance form are superseded. Shared with the portal. */
export async function recordForm(c: pg.PoolClient, pid: string, formId: string, input: any, signer: { type: string; name: string; rel: string; witness?: string }, sigDataUrl: string, via: 'staff' | 'portal' | 'paper', by: { id: string | null; name: string }, actor: Actor) {
  const F: any = formRef(formId);
  if (!F) throw new HttpError(400, 'Unknown form');
  const p = await lockPatient(c, pid);
  const x = { meds: await activeMeds(c, pid), dx: (await activeDx(c, pid)).map((d: any) => d.code) };
  const po = patientOut(p, { consents: await consentsOf(c, pid) });
  // A paper copy holds the answers and the signature; the electronic record only notes that it is on file.
  const { data, missing } = via === 'paper' ? { data: {}, missing: [] as string[] } : validateForm(F, input, po, x);
  if (F.prov) {
    // Provider documents are written and e-signed by the clinician in the staff app only.
    if (!CLIN_ROLES.includes(actor.role) || via !== 'staff') throw new HttpError(403, 'Provider documents are completed and signed by a clinician');
    if (!sigDataUrl) missing.push('Provider signature');
  } else if (!F.staff && via !== 'paper') {
    if (!signer.name.trim()) missing.push('Printed name of signer');
    if (signer.type !== 'Patient' && !signer.rel.trim()) missing.push('Relationship to patient');
    if (!sigDataUrl) missing.push('Signature');
  }
  if (missing.length) throw new HttpError(422, 'Complete the required items', { issues: missing });
  if (F.id === 'medc' && !['MD', 'NP'].includes(actor.role) && via === 'staff') throw new HttpError(403, 'Medication consent is reviewed with the patient by the prescriber');
  const sigFile = sigDataUrl ? await saveDataUrl(c, pid, 'signature', sigDataUrl, by.id) : null;
  if (!F.multi) await c.query("UPDATE forms SET status='Superseded', ended_at=now(), ended_by=$3 WHERE patient_id=$1 AND key=$2 AND status='Signed'", [pid, F.key, by.name]);
  const provSigner = F.prov ? await providerSigner(c, by.id, by.name) : null;
  const r = await c.query('INSERT INTO forms(patient_id,form,key,data,signer,sig_file,via,by_user,by_name) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING *',
    [pid, F.id, F.key, data, provSigner ?? (F.staff ? { type: 'Staff', name: by.name, rel: '' } : { type: signer.type, name: signer.name.trim().slice(0, 120), rel: signer.rel.trim().slice(0, 60), witness: signer.witness }), sigFile, via, by.id, by.name]);
  // A portal request for this form is fulfilled however it ends up signed.
  await c.query('UPDATE form_requests SET done_at=now(), form_id=$3 WHERE patient_id=$1 AND form=$2 AND done_at IS NULL AND cancelled_at IS NULL', [pid, F.id, r.rows[0].id]);
  if (F.cosign && via !== 'paper') await addTask(c, 'Provider signature needed', pid, `${F.title} signed by ${via === 'portal' ? 'patient in the portal' : 'patient'} — ${F.cosign === 'rx' ? 'prescriber' : 'clinician'} to countersign`, { formId: r.rows[0].id });
  if (F.id === 'part2' && !p.part2) await c.query('UPDATE patients SET part2=true, version=version+1 WHERE id=$1', [pid]);
  if (F.id === 'intake' && data.safe === 'Yes') await addTask(c, 'High risk follow-up', pid, 'Intake: patient reports recent thoughts of harming self or others — clinician to assess today');
  await audit(c, actor, F.prov ? 'Provider document signed' : 'Form signed', `${F.title}${via === 'portal' ? ' (portal)' : via === 'paper' ? ' (paper copy)' : ''}`, pid);
  return formOut(r.rows[0]);
}

const Problem = z.object({ id: z.string().max(40), dx: z.string().max(10), goal: z.string().trim().min(1).max(300), objs: z.array(z.string().trim().max(300)).max(10), ints: z.array(z.string().trim().max(80)).max(12), freq: txt(40), target: ymd.or(z.literal('')).default('') });

export async function clinicalRoutes(app: FastifyInstance) {
  /* diagnoses */
  app.post('/api/patients/:pid/dx', clinical, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ code: z.string().refine((c) => DX.some((d) => d[0] === c), 'Choose a diagnosis from the list') }).parse(req.body);
    return tx(async (c) => {
      await lockPatient(c, pid);
      const rank = (await c.query('SELECT coalesce(max(rank),0)+1 r FROM diagnoses WHERE patient_id=$1 AND resolved_at IS NULL', [pid])).rows[0].r;
      const r = await c.query('INSERT INTO diagnoses(patient_id,code,rank,added_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id, code', [pid, b.code, rank, req.user!.id]);
      if (!r.rowCount) throw new HttpError(409, 'That diagnosis is already on the problem list');
      await audit(c, req.actor, 'Diagnosis added', b.code, pid);
      return r.rows[0];
    });
  });
  app.post('/api/dx/:id/resolve', clinical, async (req) => {
    const { id } = Id.parse(req.params);
    return tx(async (c) => {
      const r = await c.query('UPDATE diagnoses SET resolved_at=now() WHERE id=$1 AND resolved_at IS NULL RETURNING patient_id, code', [id]);
      if (!r.rowCount) throw new HttpError(404, 'Diagnosis not found');
      await audit(c, req.actor, 'Diagnosis resolved', r.rows[0].code, r.rows[0].patient_id);
      return { ok: true };
    });
  });
  app.put('/api/patients/:pid/dx/order', clinical, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ ids: z.array(uuid).max(40) }).parse(req.body);
    return tx(async (c) => {
      for (const [i, id] of b.ids.entries()) await c.query('UPDATE diagnoses SET rank=$3 WHERE id=$1 AND patient_id=$2', [id, pid, i + 1]);
      await audit(c, req.actor, 'Diagnoses reordered', '', pid); return { ok: true };
    });
  });

  /* measurement-based care */
  app.post('/api/patients/:pid/assessments', clinical, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ type: z.enum(Object.keys(ASSESS) as [string, ...string[]]), answers: z.array(z.number().int().min(0).max(4)).max(20), date: ymd.default(today()) }).parse(req.body);
    if (b.date > today()) throw new HttpError(400, 'Date cannot be in the future');
    return tx((c) => recordAssessment(c, pid, b.type, b.answers, 'staff', { id: req.user!.id, name: req.actor.name }, req.actor, b.date));
  });
  app.post('/api/patients/:pid/labs', clinical, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ test: z.string().trim().min(1).max(80), testOther: txt(80), value: z.string().trim().min(1, 'Enter the result').max(120), date: ymd }).parse(req.body);
    if (b.date > today()) throw new HttpError(400, 'Date cannot be in the future');
    const test = b.test === 'Other' ? b.testOther : b.test;
    if (!test || (b.test !== 'Other' && !LABTESTS.includes(b.test))) throw new HttpError(400, 'Choose a test, or Other and type its name');
    return tx(async (c) => {
      await lockPatient(c, pid);
      const r = await c.query('INSERT INTO labs(patient_id,test,value,date,by_user) VALUES ($1,$2,$3,$4,$5) RETURNING id, test, value, date', [pid, test, b.value, b.date, req.user!.id]);
      await audit(c, req.actor, 'Lab result recorded', `${test} ${fmtD(b.date)}`, pid);
      return r.rows[0];
    });
  });

  /* treatment plan */
  app.put('/api/patients/:pid/plan', clinical, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ start: ymd, review: ymd, problems: z.array(Problem).min(1, 'Add at least one problem').max(10), sig: z.object({ pt: ymd.or(z.literal('')).default(''), cl: ymd.or(z.literal('')).default(''), part: z.boolean().default(false) }) }).parse(req.body);
    if (b.review < b.start) throw new HttpError(400, 'Review date must be after the start date');
    return tx(async (c) => {
      await lockPatient(c, pid);
      const sig = { ...b.sig, clBy: b.sig.cl ? req.actor.name : '' };
      await c.query(`INSERT INTO treatment_plans(patient_id,start,review,problems,sig,updated_by) VALUES ($1,$2,$3,$4,$5,$6)
        ON CONFLICT (patient_id) DO UPDATE SET start=EXCLUDED.start, review=EXCLUDED.review, problems=EXCLUDED.problems, sig=EXCLUDED.sig, updated_by=EXCLUDED.updated_by, updated_at=now()`,
        [pid, b.start, b.review, JSON.stringify(b.problems), sig, req.user!.id]);
      await audit(c, req.actor, 'Treatment plan saved', `${b.problems.length} problem(s), review ${fmtD(b.review)}`, pid);
      return { start: b.start, review: b.review, problems: b.problems, sig };
    });
  });

  /* intake and consent forms */
  app.post('/api/patients/:pid/forms', formsRoles, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({
      form: z.enum(FORMS.map((f: any) => f.id) as [string, ...string[]]), data: z.record(z.string(), z.unknown()).default({}),
      signer: z.object({ type: z.enum(SIGNER_TYPES).default('Patient'), name: txt(120), rel: txt(60) }).default({ type: 'Patient', name: '', rel: '' }),
      sig: z.string().max(400_000).default(''), via: z.enum(['staff', 'paper']).default('staff'),
    }).parse(req.body);
    return tx((c) => recordForm(c, pid, b.form, b.data, { ...b.signer, witness: req.actor.name }, b.sig, b.via, { id: req.user!.id, name: req.actor.name }, req.actor));
  });
  app.post('/api/forms/:id/revoke', formsRoles, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ reason: z.string().trim().min(1, 'Enter how the revocation was received').max(200) }).parse(req.body);
    return tx(async (c) => {
      const f = (await c.query('SELECT * FROM forms WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!f) throw new HttpError(404, 'Form not found');
      if (f.status !== 'Signed') throw new HttpError(409, 'Only a current signed form can be revoked');
      const r = await c.query("UPDATE forms SET status='Revoked', ended_at=now(), ended_by=$2 WHERE id=$1 RETURNING *", [id, `${req.actor.name} — ${b.reason}`]);
      await audit(c, req.actor, 'Consent revoked', `${formRef(f.form)?.title ?? f.form}: ${b.reason}`, f.patient_id);
      return formOut(r.rows[0]);
    });
  });
  app.get('/api/forms/:id', formsRoles, async (req) => {
    const { id } = Id.parse(req.params);
    const f = (await pool.query('SELECT * FROM forms WHERE id=$1', [id])).rows[0];
    if (!f) throw new HttpError(404, 'Form not found');
    await tx((c) => audit(c, req.actor, 'Form opened', formRef(f.form)?.title ?? f.form, f.patient_id));
    return formOut(f);
  });

  /** Provider countersignature on a patient-signed form (medication consent, controlled substance agreement, ...). Added once; then locked. */
  app.post('/api/forms/:id/cosign', clinical, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ sig: z.string().min(30, 'Sign in the box first').max(400_000) }).parse(req.body);
    return tx(async (c) => {
      const f = (await c.query('SELECT * FROM forms WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!f) throw new HttpError(404, 'Form not found');
      const F: any = formRef(f.form);
      if (!F?.cosign) throw new HttpError(400, 'This form does not take a provider signature');
      if (!canCosign(F, req.actor.role)) throw new HttpError(403, F.cosign === 'rx' ? 'A prescriber (MD, DO or NP) signs this form' : 'A clinician signs this form');
      if (f.status !== 'Signed') throw new HttpError(409, 'Only a current signed form can be countersigned');
      if (f.cosign_at) throw new HttpError(409, 'This form already has a provider signature');
      const file = await saveDataUrl(c, f.patient_id, 'signature', b.sig, req.user!.id);
      const who = await providerSigner(c, req.user!.id, req.actor.name);
      const r = await c.query('UPDATE forms SET cosign=$2, cosign_sig_file=$3, cosign_at=now() WHERE id=$1 RETURNING *', [id, who, file]);
      await c.query("UPDATE tasks SET done=true, done_by=$2, done_at=now() WHERE NOT done AND type='Provider signature needed' AND data->>'formId'=$1", [id, req.user!.id]);
      await audit(c, req.actor, 'Form countersigned', F.title, f.patient_id);
      return formOut(r.rows[0]);
    });
  });

  /* forms sent to the patient portal for e-signature */
  app.post('/api/patients/:pid/form-requests', formsRoles, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ forms: z.array(z.string().max(20)).min(1, 'Choose at least one form').max(20), note: txt(200) }).parse(req.body);
    return tx(async (c) => {
      await lockPatient(c, pid);
      const acct = (await c.query('SELECT status FROM portal_accounts WHERE patient_id=$1', [pid])).rows[0];
      if (!acct || acct.status === 'disabled') throw new HttpError(409, 'This patient has no portal account. Send a portal invite first (Patient portal tab).');
      const sent: string[] = [];
      for (const fid of [...new Set(b.forms)]) {
        const F: any = formRef(fid);
        if (!portalSignable(F)) throw new HttpError(400, `${F?.title ?? fid} is completed with the clinician, not in the portal`);
        const r = await c.query('INSERT INTO form_requests(patient_id,form,note,by_user,by_name) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING RETURNING id', [pid, F.id, b.note, req.user!.id, req.actor.name]);
        if (r.rowCount) sent.push(F.title);
      }
      if (sent.length) await audit(c, req.actor, 'Forms sent to portal', sent.join(', '), pid);
      return { sent: sent.length, activated: acct.status === 'active' };
    });
  });
  app.post('/api/form-requests/:id/cancel', formsRoles, async (req) => {
    const { id } = Id.parse(req.params);
    return tx(async (c) => {
      const r = await c.query('UPDATE form_requests SET cancelled_at=now(), cancelled_by=$2 WHERE id=$1 AND done_at IS NULL AND cancelled_at IS NULL RETURNING patient_id, form', [id, req.actor.name]);
      if (!r.rowCount) throw new HttpError(404, 'Request not found or already completed');
      await audit(c, req.actor, 'Portal form request cancelled', formRef(r.rows[0].form)?.title ?? r.rows[0].form, r.rows[0].patient_id);
      return { ok: true };
    });
  });
}
