import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import type pg from 'pg';
import { pool, tx, HttpError } from '../db.js';
import { audit } from '../audit.js';
import { cfg } from '../config.js';
import { requireRole, CLINICAL } from '../auth.js';
import { noteOut, patientOut, consentsOf, activeMeds, activeDx } from '../chart.js';
import { stediSettings } from '../stedi.js';
import { TPL, POS, DX, cptFor, noteIssues, noteText, cleanNoteData, elevated, today, fmtD, r2 } from '../../../shared/psych.js';
import { uuid, Id, Pid, lockPatient, aiSettings, addTask } from './common.js';

const clinical = { preHandler: requireRole(...CLINICAL) };
const TYPES = ['EVAL', 'MED', 'THER', 'CRISIS'] as const;

async function lockNote(c: pg.PoolClient, id: string) {
  const n = (await c.query('SELECT * FROM notes WHERE id=$1 FOR UPDATE', [id])).rows[0];
  if (!n) throw new HttpError(404, 'Note not found');
  return n;
}
async function psyOf(c: pg.PoolClient | pg.Pool, id: string) {
  return (await c.query('SELECT author, text FROM psychotherapy_notes WHERE note_id=$1', [id])).rows[0] ?? null;
}

/** Signs a note: server-side validation, coding, the locked narrative and its hash, then the claim. Exported for the demo loader. */
export async function signNote(c: pg.PoolClient, n: any, signer: { id: string; role: string; name: string }, actor: any) {
  if (n.status === 'signed') throw new HttpError(409, 'This note is already signed');
  if (n.prov !== signer.id) throw new HttpError(403, 'Only the note’s author can sign it');
  if (n.type === 'MED' && !['MD', 'NP'].includes(signer.role)) throw new HttpError(403, 'Medication management notes are signed by an MD or NP');
  if (n.type === 'EVAL' && String(n.data.evalcpt || '').startsWith('90792') && !['MD', 'NP'].includes(signer.role)) throw new HttpError(403, '90792 (with medical services) requires a prescriber — choose 90791');
  const p = await lockPatient(c, n.patient_id);
  const [consents, meds] = await Promise.all([consentsOf(c, p.id), activeMeds(c, p.id)]);
  const patient = patientOut(p, { consents });
  const issues = noteIssues(n, { patient, meds });
  if (issues.length) throw new HttpError(422, 'Complete the required items before signing', { issues });
  const ai = await aiSettings(c);
  const data = { ...n.data }; if (!ai.keep) delete data.transcript;
  const cpt = cptFor({ type: n.type, data });
  const at = new Date();
  const text = noteText({ type: n.type, data, date: n.date }, { patient, meds, provName: signer.name, signed: { by: signer.name, at: at.toLocaleString('en-US', { timeZone: cfg.CLINIC_TZ }) } });
  const sha = createHash('sha256').update(text).digest('hex');
  const r = await c.query(`UPDATE notes SET data=$2, status='signed', cpt=$3, signed_by=$4, signed_at=$5, note_text=$6, note_sha256=$7, version=version+1, updated_at=now() WHERE id=$1 RETURNING *`,
    [n.id, data, cpt, signer.id, at, text, sha]);

  // Diagnoses used in the note join the problem list.
  for (const [i, code] of (data.dx || []).entries())
    if (DX.some((d) => d[0] === code)) await c.query('INSERT INTO diagnoses(patient_id,code,rank,added_by) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING', [p.id, code, i + 1, signer.id]);
  // Risk flag on the chart follows the latest signed assessment; high risk opens a follow-up task.
  let risk = p.risk;
  if (data.risk_level === 'High' || elevated(data)) risk = data.risk_level === 'High' ? 'High' : risk === 'High' ? 'High' : 'Moderate';
  else if (data.risk_level === 'Moderate') risk = p.risk === 'High' ? 'High' : 'Moderate';
  else if (data.risk_level === 'Low' && !elevated(data)) risk = 'Low';
  if (risk !== p.risk) { await c.query('UPDATE patients SET risk=$2, version=version+1, updated_at=now() WHERE id=$1', [p.id, risk]); await audit(c, actor, 'Risk level changed', `${p.risk} → ${risk}`, p.id); }
  if (data.risk_level === 'High') await addTask(c, 'High risk follow-up', p.id, 'High suicide/violence risk documented — confirm safety plan and 24–72 h follow-up');
  if (n.appt_id) await c.query("UPDATE appointments SET status='Completed', updated_at=now() WHERE id=$1 AND status NOT IN ('Cancelled','No-show')", [n.appt_id]);

  // Claim (or self-pay charge) for billable notes.
  if (cpt.length) {
    const st = await stediSettings(c);
    const [pos, mod] = POS[data.mode as keyof typeof POS] ?? ['11', ''];
    const charge = r2(cpt.reduce((s: number, x: string) => s + (st.fees[x] ?? 0), 0));
    const self = p.payer === 'Self-pay';
    const cl = await c.query(`INSERT INTO claims(note_id,patient_id,payer,member,pos,modifier,cpt,dx,charge,status) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
      [n.id, p.id, p.payer, p.member, pos, mod, cpt, (data.dx || []).slice(0, 12), charge, self ? 'Self-pay' : 'Ready']);
    if (self && charge > 0) await c.query("INSERT INTO ledger(patient_id,kind,amount,claim_id,ref,date,by_user) VALUES ($1,'self_pay',$2,$3,$4,$5,$6)", [p.id, charge, cl.rows[0].id, cpt.join(', '), n.date, signer.id]);
  }
  await audit(c, actor, 'Note signed', `${TPL[n.type as keyof typeof TPL].name} ${fmtD(n.date)} · CPT ${cpt.join(', ') || 'none'} · sha256 ${sha.slice(0, 12)}`, p.id);
  return r.rows[0];
}

export async function noteRoutes(app: FastifyInstance) {
  app.post('/api/patients/:pid/notes', clinical, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ type: z.enum(TYPES), apptId: uuid.nullable().default(null) }).parse(req.body);
    const u = req.user!;
    if (b.type === 'MED' && u.role === 'THER') throw new HttpError(403, 'Medication management notes are written by an MD or NP');
    return tx(async (c) => {
      const p = await lockPatient(c, pid);
      let date = today(), mode = '';
      if (b.apptId) {
        const a = (await c.query('SELECT * FROM appointments WHERE id=$1 AND patient_id=$2', [b.apptId, pid])).rows[0];
        if (!a) throw new HttpError(404, 'Appointment not found');
        const ex = (await c.query('SELECT id FROM notes WHERE appt_id=$1', [b.apptId])).rows[0];
        if (ex) return { id: ex.id, existing: true };
        date = a.date; mode = a.mode;
      }
      const dx = (await activeDx(c, pid)).map((d: any) => d.code).slice(0, 4);
      const data: any = { mode, dx };
      if (b.type === 'MED') data.ptype = (await c.query("SELECT 1 FROM notes WHERE patient_id=$1 AND status='signed' AND type IN ('EVAL','MED')", [pid])).rowCount ? 'Established' : 'New patient';
      if (b.type === 'EVAL') data.evalcpt = u.role === 'THER' ? '90791 — without medical services' : '90792 — with medical services';
      if (b.type === 'THER') data.stype = 'Individual';
      const r = await c.query('INSERT INTO notes(patient_id,appt_id,type,date,prov,data,created_by) VALUES ($1,$2,$3,$4,$5,$6,$5) RETURNING *', [pid, b.apptId, b.type, date, u.id, data]);
      if (b.apptId) await c.query("UPDATE appointments SET status='In session', updated_at=now() WHERE id=$1 AND status IN ('Scheduled','Checked in')", [b.apptId]);
      await audit(c, req.actor, 'Note started', TPL[b.type].name, p.id);
      return noteOut(r.rows[0], u, null);
    });
  });

  app.get('/api/notes/:id', { preHandler: requireRole(...CLINICAL, 'BILL') }, async (req) => {
    const { id } = Id.parse(req.params);
    const n = (await pool.query('SELECT * FROM notes WHERE id=$1', [id])).rows[0];
    if (!n) throw new HttpError(404, 'Note not found');
    if (req.user!.role === 'BILL' && n.status !== 'signed') throw new HttpError(403, 'Billing can open signed notes only');
    const add = await pool.query('SELECT at, by_name, text FROM addenda WHERE note_id=$1 ORDER BY at', [id]);
    await tx((c) => audit(c, req.actor, 'Note opened', `${n.type} ${fmtD(n.date)}`, n.patient_id));
    return { ...noteOut(n, req.user, req.user!.role === 'BILL' ? null : await psyOf(pool, id)), addenda: add.rows.map((a) => ({ at: a.at, by: a.by_name, text: a.text })) };
  });

  app.put('/api/notes/:id', clinical, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ version: z.number().int(), data: z.record(z.string(), z.unknown()), psynote: z.string().max(20000).optional(), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional() }).parse(req.body);
    return tx(async (c) => {
      const n = await lockNote(c, id);
      if (n.status === 'signed') throw new HttpError(409, 'Signed notes are locked. Add an addendum instead.');
      if (n.prov !== req.user!.id) throw new HttpError(403, 'Only the note’s author can edit this draft');
      if (n.version !== b.version) throw new HttpError(409, 'This draft was saved from another window. Reload it before editing.');
      if (b.date && (b.date > today() || n.appt_id)) throw new HttpError(400, n.appt_id ? 'The date of service comes from the appointment' : 'Date of service cannot be in the future');
      const data = cleanNoteData(n.type, b.data);
      const r = await c.query('UPDATE notes SET data=$2, date=coalesce($3,date), version=version+1, updated_at=now() WHERE id=$1 RETURNING *', [id, data, b.date ?? null]);
      if (b.psynote !== undefined) {
        if (n.type !== 'THER') throw new HttpError(400, 'Psychotherapy notes belong to therapy notes');
        await c.query(`INSERT INTO psychotherapy_notes(note_id,author,text) VALUES ($1,$2,$3) ON CONFLICT (note_id) DO UPDATE SET text=EXCLUDED.text, updated_at=now() WHERE psychotherapy_notes.author=$2`, [id, req.user!.id, b.psynote]);
      }
      const out = r.rows[0];
      return { ...noteOut(out, req.user, await psyOf(c, id)), issues: noteIssues(out, { patient: { consents: await consentsOf(c, n.patient_id) }, meds: await activeMeds(c, n.patient_id) }), cpt: cptFor(out) };
    });
  });

  app.post('/api/notes/:id/sign', clinical, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ version: z.number().int(), attest: z.literal(true, { message: 'Confirm the attestation to sign' }) }).parse(req.body);
    return tx(async (c) => {
      const n = await lockNote(c, id);
      if (n.version !== b.version) throw new HttpError(409, 'Save your latest changes before signing');
      const signed = await signNote(c, n, { id: req.user!.id, role: req.user!.role, name: req.actor.name }, req.actor);
      return noteOut(signed, req.user, await psyOf(c, id));
    });
  });

  app.delete('/api/notes/:id', clinical, async (req) => {
    const { id } = Id.parse(req.params);
    return tx(async (c) => {
      const n = await lockNote(c, id);
      if (n.status === 'signed') throw new HttpError(409, 'Signed notes cannot be deleted');
      if (n.prov !== req.user!.id) throw new HttpError(403, 'Only the note’s author can discard this draft');
      await c.query('DELETE FROM psychotherapy_notes WHERE note_id=$1', [id]);
      await c.query('DELETE FROM notes WHERE id=$1', [id]);
      await audit(c, req.actor, 'Draft note discarded', `${n.type} ${fmtD(n.date)}`, n.patient_id);
      return { ok: true };
    });
  });

  app.post('/api/notes/:id/addenda', clinical, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ text: z.string().trim().min(1, 'Type the addendum').max(4000) }).parse(req.body);
    return tx(async (c) => {
      const n = await lockNote(c, id);
      if (n.status !== 'signed') throw new HttpError(409, 'Edit the draft instead — addenda are for signed notes');
      const r = await c.query('INSERT INTO addenda(note_id,by_user,by_name,text) VALUES ($1,$2,$3,$4) RETURNING at, by_name, text', [id, req.user!.id, req.actor.name, b.text]);
      await audit(c, req.actor, 'Addendum added', `${n.type} ${fmtD(n.date)}`, n.patient_id);
      return { at: r.rows[0].at, by: r.rows[0].by_name, text: r.rows[0].text };
    });
  });

  /** Drafts waiting for the signed-in clinician (and, for prescribers, everyone's). */
  app.get('/api/drafts', clinical, async (req) => {
    const r = await pool.query(`SELECT n.id, n.type, n.date, n.prov, n.patient_id, p.first_name, p.last_name, p.mrn FROM notes n JOIN patients p ON p.id=n.patient_id
      WHERE n.status='draft' AND (n.prov=$1 OR $2) ORDER BY n.date`, [req.user!.id, ['MD', 'NP'].includes(req.user!.role)]);
    return r.rows.map((x) => ({ id: x.id, type: x.type, date: x.date, prov: x.prov, pid: x.patient_id, patient: `${x.first_name} ${x.last_name}`, mrn: x.mrn }));
  });
}
