import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type pg from 'pg';
import { pool, tx, HttpError } from '../db.js';
import type { Db } from '../db.js';
import { audit } from '../audit.js';
import { requireRole } from '../auth.js';
import { apptOut, patientFlags } from '../chart.js';
import { cfg } from '../config.js';
import { APPT, MODES, apptRef, openSlots, plusMin, fmtD, fmtT, today, addDays } from '../../../shared/psych.js';
import { ymd, hhmm, uuid, txt, Id, lockPatient, portalSettings, clinicTimeMs } from './common.js';

const SCHED = ['MD', 'NP', 'THER', 'FRONT'] as const;
const STATUSES = ['Requested', 'Scheduled', 'Checked in', 'In session', 'Completed', 'No-show', 'Cancelled'] as const;
const NEXT: Record<string, string[]> = {
  Requested: ['Scheduled', 'Cancelled'], Scheduled: ['Checked in', 'In session', 'No-show', 'Cancelled'], 'Checked in': ['In session', 'Completed', 'Scheduled', 'No-show'],
  'In session': ['Completed', 'Checked in'], Completed: ['In session'], 'No-show': ['Scheduled'], Cancelled: ['Scheduled'],
};
const Appt = z.object({
  pid: uuid, date: ymd, time: hhmm, dur: z.number().int().min(5).max(240).optional(), type: z.string().refine((t) => APPT.some((a) => a[0] === t), 'Choose an appointment type'),
  mode: z.enum(MODES as [string, ...string[]]), prov: uuid, reason: txt(300), force: z.boolean().default(false),
});

/** Overlapping appointments for a clinician (cancelled and no-show never block). */
export async function conflicts(c: Db, prov: string, date: string, time: string, dur: number, exceptId?: string) {
  const r = await c.query(`SELECT a.id, a.time, a.dur, p.first_name, p.last_name FROM appointments a JOIN patients p ON p.id = a.patient_id
     WHERE a.prov = $1 AND a.date = $2 AND a.status NOT IN ('Cancelled','No-show') AND ($3::uuid IS NULL OR a.id <> $3)`, [prov, date, exceptId ?? null]);
  const end = plusMin(time, dur);
  return r.rows.filter((a) => time < plusMin(a.time, a.dur) && a.time < end);
}
async function checkProv(c: Db, prov: string, type: string) {
  const u = (await c.query('SELECT role, active FROM users WHERE id=$1', [prov])).rows[0];
  if (!u?.active || !['MD', 'NP', 'THER'].includes(u.role)) throw new HttpError(400, 'Choose an active clinician');
  const kind = apptRef(type)[1];
  if (u.role === 'THER' && (kind === 'MED' || type === 'Initial psychiatric evaluation')) throw new HttpError(400, 'Medication visits and psychiatric evaluations must be booked with a prescriber');
}
export async function insertAppt(c: pg.PoolClient, a: { pid: string; date: string; time: string; dur: number; type: string; mode: string; prov: string; reason: string; status: string; source: 'Staff' | 'Portal' }, by: string | null) {
  const r = await c.query(`INSERT INTO appointments(patient_id,date,time,dur,type,mode,prov,status,source,reason,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
    [a.pid, a.date, a.time, a.dur, a.type, a.mode, a.prov, a.status, a.source, a.reason, by]);
  return r.rows[0];
}

export async function scheduleRoutes(app: FastifyInstance) {
  const sched = { preHandler: requireRole(...SCHED) };
  const view = { preHandler: requireRole(...SCHED, 'BILL') };

  app.get('/api/schedule', view, async (req) => {
    const q = z.object({ from: ymd.default(today()), to: ymd.optional(), prov: uuid.optional(), status: z.enum(['Requested']).optional() }).parse(req.query);
    const to = q.to ?? q.from;
    if (to < q.from || to > addDays(62, q.from)) throw new HttpError(400, 'Choose a range of at most two months');
    const r = await pool.query(
      `SELECT a.*, p.first_name, p.last_name, p.mrn, p.risk, p.payer, p.dob, p.part2, n.id note_id, n.status note_status
         FROM appointments a JOIN patients p ON p.id = a.patient_id LEFT JOIN notes n ON n.appt_id = a.id
        WHERE ($5::text IS NOT NULL OR (a.date BETWEEN $1 AND $2)) AND ($3::uuid IS NULL OR a.prov = $3) AND ($5::text IS NULL OR (a.status = $5 AND a.date >= $4))
        ORDER BY a.date, a.time`, [q.from, to, q.prov ?? null, today(), q.status ?? null]);
    const flags = await patientFlags(pool, r.rows.map((a) => a.patient_id));
    return r.rows.map((a) => ({ ...apptOut(a), patient: { first: a.first_name, last: a.last_name, mrn: a.mrn, risk: a.risk, payer: a.payer, dob: a.dob, part2: a.part2 }, noteId: a.note_id, noteStatus: a.note_status, flags: flags.get(a.patient_id) }));
  });

  app.get('/api/slots', sched, async (req) => {
    const q = z.object({ prov: uuid, date: ymd, dur: z.coerce.number().int().min(5).max(240) }).parse(req.query);
    const set = { ...(await portalSettings(pool)), minHours: 0, days: [0, 1, 2, 3, 4, 5, 6] };
    const appts = (await pool.query('SELECT time, dur, status FROM appointments WHERE prov=$1 AND date=$2', [q.prov, q.date])).rows;
    return openSlots(set, appts, q.date, q.dur, Date.now(), (d: string, t: string) => clinicTimeMs(d, t, cfg.CLINIC_TZ));
  });

  app.post('/api/appointments', sched, async (req) => {
    const b = Appt.parse(req.body);
    const dur = b.dur ?? Number(apptRef(b.type)[2]);
    return tx(async (c) => {
      const p = await lockPatient(c, b.pid);
      if (p.status !== 'Active') throw new HttpError(400, 'Reactivate this patient before scheduling');
      await checkProv(c, b.prov, b.type);
      const cf = await conflicts(c, b.prov, b.date, b.time, dur);
      if (cf.length && !b.force) throw new HttpError(409, `Overlaps ${cf.map((x) => `${x.first_name} ${x.last_name} at ${fmtT(x.time)}`).join(', ')}. Book anyway?`, { conflict: true });
      const a = await insertAppt(c, { ...b, dur, status: 'Scheduled', source: 'Staff' }, req.user!.id);
      await audit(c, req.actor, 'Appointment scheduled', `${b.type} ${fmtD(b.date)} ${fmtT(b.time)}`, b.pid);
      return apptOut(a);
    });
  });

  app.put('/api/appointments/:id', sched, async (req) => {
    const { id } = Id.parse(req.params);
    const b = Appt.omit({ pid: true }).parse(req.body);
    const dur = b.dur ?? Number(apptRef(b.type)[2]);
    return tx(async (c) => {
      const old = (await c.query('SELECT * FROM appointments WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!old) throw new HttpError(404, 'Appointment not found');
      if (['Completed', 'Cancelled', 'No-show'].includes(old.status)) throw new HttpError(409, `A ${old.status.toLowerCase()} appointment cannot be changed`);
      await checkProv(c, b.prov, b.type);
      const cf = await conflicts(c, b.prov, b.date, b.time, dur, id);
      if (cf.length && !b.force) throw new HttpError(409, `Overlaps ${cf.map((x) => `${x.first_name} ${x.last_name} at ${fmtT(x.time)}`).join(', ')}. Book anyway?`, { conflict: true });
      const r = await c.query('UPDATE appointments SET date=$2,time=$3,dur=$4,type=$5,mode=$6,prov=$7,reason=$8,updated_at=now() WHERE id=$1 RETURNING *', [id, b.date, b.time, dur, b.type, b.mode, b.prov, b.reason]);
      await audit(c, req.actor, 'Appointment changed', `${fmtD(old.date)} ${fmtT(old.time)} → ${fmtD(b.date)} ${fmtT(b.time)}`, old.patient_id);
      return apptOut(r.rows[0]);
    });
  });

  app.post('/api/appointments/:id/status', sched, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ status: z.enum(STATUSES), reason: txt(200) }).parse(req.body);
    return tx(async (c) => {
      const a = (await c.query('SELECT * FROM appointments WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!a) throw new HttpError(404, 'Appointment not found');
      if (a.status === b.status) return apptOut(a);
      if (!NEXT[a.status]?.includes(b.status)) throw new HttpError(409, `Cannot change a ${a.status.toLowerCase()} appointment to ${b.status.toLowerCase()}`);
      if (b.status === 'Scheduled' && a.status === 'Requested') {
        const cf = await conflicts(c, a.prov, a.date, a.time, a.dur, id);
        if (cf.length) throw new HttpError(409, 'That time is no longer open. Change the time, then approve.');
      }
      const r = await c.query('UPDATE appointments SET status=$2, reason=CASE WHEN $3 = \'\' THEN reason ELSE $3 END, updated_at=now() WHERE id=$1 RETURNING *', [id, b.status, b.reason]);
      await audit(c, req.actor, a.status === 'Requested' && b.status === 'Scheduled' ? 'Portal booking approved' : `Appointment ${b.status.toLowerCase()}`, `${a.type} ${fmtD(a.date)} ${fmtT(a.time)}${b.reason ? ' — ' + b.reason : ''}`, a.patient_id);
      return apptOut(r.rows[0]);
    });
  });
}
