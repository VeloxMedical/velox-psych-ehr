import { suggestAddresses, lookupAllowed, addressLookupOn } from '../address.js';
import type { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import { z } from 'zod';
import { pool, tx, HttpError } from '../db.js';
import { audit, type Actor } from '../audit.js';
import { cfg } from '../config.js';
import { hashPassword, verifyPassword, passwordProblem } from '../localauth.js';
import { saveDataUrl } from '../storage.js';
import { patientOut, consentsOf, activeMeds, balanceOf, apptOut } from '../chart.js';
import { recordForm, recordAssessment, SIGNER_TYPES } from './clinical.js';
import { conflicts, insertAppt } from './schedule.js';
import { codeHash } from './patients.js';
import { PAYERS, MODES, APPT, apptRef, portalMissing, portalSignable, formRef, qDue, openSlots, today, addDays, fmtD, fmtT, composeAddr } from '../../../shared/psych.js';
import { ymd, hhmm, uuid, txt, Id, portalSettings, practice, addTask, clinicTimeMs, AddrParts } from './common.js';

/**
 * Patient portal. A separate encrypted cookie (psession) holds only the patient id and the account epoch;
 * staff sessions and portal sessions never mix. Every action is audited as the patient.
 */
type Ctx = { pid: string; p: any; actor: Actor };
declare module 'fastify' { interface FastifyRequest { portal?: Ctx } }

const MAX_FAILS = 5, LOCK_MIN = 15;
const fail = (msg = 'Email or password is not correct.') => new HttpError(401, msg);

export async function portalRoutes(app: FastifyInstance) {
  const enabled = async () => { if (cfg.PORTAL_ENABLED !== 'true' || !(await portalSettings(pool)).on) throw new HttpError(404, 'The patient portal is not available.'); };

  const requirePatient = async (req: FastifyRequest, reply: FastifyReply) => {
    await enabled();
    const s = req.psession; const pid = s.get('pid');
    if (!pid) return reply.code(401).send({ error: 'Please sign in to the patient portal.' });
    const now = Date.now();
    if (now - (s.get('last') ?? 0) > cfg.PORTAL_IDLE_MINUTES * 60_000 || now - (s.get('iat') ?? 0) > 8 * 3_600_000) { s.delete(); return reply.code(401).send({ error: 'You were signed out after a period of inactivity.' }); }
    const r = await pool.query("SELECT p.*, a.epoch a_epoch, a.status a_status FROM patients p JOIN portal_accounts a ON a.patient_id = p.id WHERE p.id = $1", [pid]);
    const p = r.rows[0];
    if (!p || p.a_status !== 'active' || p.a_epoch !== s.get('epoch') || p.status !== 'Active') { s.delete(); return reply.code(401).send({ error: 'Please sign in to the patient portal.' }); }
    s.set('last', now);
    req.portal = { pid, p, actor: { id: null, name: `Patient portal — ${p.first_name} ${p.last_name}`, role: 'PATIENT', ip: req.ip, ua: req.headers['user-agent'] } };
  };
  const pat = { preHandler: requirePatient };
  app.get('/api/portal/address/suggest', pat, async (req) => {
    const { q } = z.object({ q: z.string().max(200).default('') }).parse(req.query);
    if (!lookupAllowed('p:' + req.ip)) throw new HttpError(429, 'Too many address lookups; type your address.');
    try { return await suggestAddresses(q); } catch (e) { req.log.warn({ err: e }, 'address lookup failed'); return []; }
  });
  const strict = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
  const start = (req: FastifyRequest, pid: string, epoch: number) => { const s = req.psession; s.set('pid', pid); s.set('epoch', epoch); s.set('iat', Date.now()); s.set('last', Date.now()); };

  app.get('/api/portal/config', async () => {
    const [st, pr] = await Promise.all([portalSettings(pool), practice(pool)]);
    return { on: cfg.PORTAL_ENABLED === 'true' && st.on, addressLookup: addressLookupOn(), practice: { name: pr.dba, phone: pr.phone, addr: pr.addr }, payers: PAYERS, idleMinutes: cfg.PORTAL_IDLE_MINUTES, env: cfg.APP_ENV };
  });

  app.post('/api/portal/activate', strict, async (req) => {
    await enabled();
    const b = z.object({ code: z.string().trim().min(6).max(20), dob: ymd, email: z.string().trim().toLowerCase().email().max(120), password: z.string().max(128) }).parse(req.body);
    const prob = passwordProblem(b.password, b.email); if (prob) throw new HttpError(400, prob);
    const hash = await hashPassword(b.password);
    return tx(async (c) => {
      const a = (await c.query('SELECT a.*, p.dob, p.first_name, p.last_name FROM portal_accounts a JOIN patients p ON p.id=a.patient_id WHERE a.code_hash=$1 FOR UPDATE OF a', [codeHash(b.code)])).rows[0];
      if (!a || a.status === 'disabled' || !a.code_expires || a.code_expires < today()) throw new HttpError(400, 'That invitation code is not valid or has expired. Call the clinic for a new one.');
      if (a.locked_until && new Date(a.locked_until) > new Date()) throw new HttpError(423, 'Too many attempts. Try again in 15 minutes or call the clinic.');
      if (a.dob !== b.dob) {
        const f = a.failed + 1;
        await c.query('UPDATE portal_accounts SET failed=$2, locked_until=$3 WHERE patient_id=$1', [a.patient_id, f, f >= MAX_FAILS ? new Date(Date.now() + LOCK_MIN * 60_000) : null]);
        await audit(c, { id: null, name: 'Patient portal', role: 'PATIENT', ip: req.ip }, 'Portal activation failed', 'Date of birth did not match', a.patient_id);
        throw new HttpError(400, 'The date of birth does not match our records.');
      }
      const dup = await c.query('SELECT 1 FROM portal_accounts WHERE lower(email)=$1 AND patient_id<>$2', [b.email, a.patient_id]);
      if (dup.rowCount) throw new HttpError(409, 'That email is already used by another portal account. Call the clinic.');
      const r = await c.query("UPDATE portal_accounts SET email=$2, password_hash=$3, status='active', code_hash=NULL, code_expires=NULL, failed=0, locked_until=NULL, epoch=epoch+1, last_login_at=now() WHERE patient_id=$1 RETURNING epoch", [a.patient_id, b.email, hash]);
      await audit(c, { id: null, name: `Patient portal — ${a.first_name} ${a.last_name}`, role: 'PATIENT', ip: req.ip, ua: req.headers['user-agent'] }, 'Portal account activated', '', a.patient_id);
      start(req, a.patient_id, r.rows[0].epoch);
      return { ok: true };
    });
  });

  app.post('/api/portal/login', strict, async (req) => {
    await enabled();
    const b = z.object({ email: z.string().trim().toLowerCase().max(120), password: z.string().max(128) }).parse(req.body);
    const a = (await pool.query("SELECT a.*, p.first_name, p.last_name, p.status p_status FROM portal_accounts a JOIN patients p ON p.id=a.patient_id WHERE lower(a.email)=$1", [b.email])).rows[0];
    const ok = await verifyPassword(b.password, a?.password_hash);
    if (!a) throw fail();
    const actor = { id: null, name: `Patient portal — ${a.first_name} ${a.last_name}`, role: 'PATIENT', ip: req.ip, ua: req.headers['user-agent'] };
    if (a.locked_until && new Date(a.locked_until) > new Date()) throw new HttpError(423, 'Too many attempts. Try again in 15 minutes or call the clinic.');
    if (!ok || a.status !== 'active' || a.p_status !== 'Active') {
      await tx(async (c) => {
        const f = a.failed + 1;
        await c.query('UPDATE portal_accounts SET failed=$2, locked_until=$3 WHERE patient_id=$1', [a.patient_id, f, f >= MAX_FAILS ? new Date(Date.now() + LOCK_MIN * 60_000) : null]);
        await audit(c, actor, f >= MAX_FAILS ? 'Portal account locked' : 'Portal sign-in failed', '', a.patient_id);
      });
      throw fail();
    }
    await tx(async (c) => { await c.query('UPDATE portal_accounts SET failed=0, locked_until=NULL, last_login_at=now() WHERE patient_id=$1', [a.patient_id]); await audit(c, actor, 'Portal sign-in', '', a.patient_id); });
    start(req, a.patient_id, a.epoch);
    return { ok: true };
  });

  app.post('/api/portal/logout', async (req) => {
    const pid = req.psession.get('pid');
    if (pid) await tx((c) => audit(c, { id: null, name: 'Patient portal', role: 'PATIENT', ip: req.ip }, 'Portal sign-out', '', pid));
    req.psession.delete(); return { ok: true };
  });

  /** Someone without an account asks to become a patient. Creates a front-desk task only — no chart. */
  app.post('/api/portal/request', strict, async (req) => {
    await enabled();
    const b = z.object({ name: z.string().trim().min(3).max(120), dob: ymd, phone: z.string().trim().regex(/^[\d\s()+.-]{10,20}$/, 'Enter a phone number'), email: z.union([z.literal(''), z.string().trim().email().max(120)]).default(''), payer: z.string().max(80), mode: z.enum(MODES as [string, ...string[]]), reason: txt(500) }).parse(req.body);
    if (b.dob > today()) throw new HttpError(400, 'Date of birth is not valid');
    await tx(async (c) => { await addTask(c, 'New patient request', null, `DOB ${fmtD(b.dob)} · ${b.phone}${b.email ? ' · ' + b.email : ''} · ${PAYERS.includes(b.payer) ? b.payer : 'Insurance not listed'} · prefers ${b.mode}${b.reason ? ' — ' + b.reason : ''}`, { req: b }, b.name); });
    return { ok: true };
  });

  app.get('/api/portal/me', pat, async (req) => {
    const { pid, p } = req.portal!;
    const [consents, meds, bal, appts, msgs, assess, st, pr, clin, forms] = await Promise.all([
      consentsOf(pool, pid), activeMeds(pool, pid), balanceOf(pool, pid),
      pool.query("SELECT a.*, u.name prov_name, u.cred prov_cred, u.room_url FROM appointments a JOIN users u ON u.id=a.prov WHERE a.patient_id=$1 AND a.date >= $2 ORDER BY a.date, a.time", [pid, addDays(-30)]),
      pool.query('SELECT id, sender, by_name, text, at FROM portal_messages WHERE patient_id=$1 ORDER BY at DESC LIMIT 100', [pid]),
      pool.query("SELECT type, date FROM assessments WHERE patient_id=$1", [pid]),
      portalSettings(pool), practice(pool),
      pool.query("SELECT id, name, cred, role FROM users WHERE active AND role IN ('MD','NP','THER') ORDER BY name"),
      pool.query("SELECT id, form, key, status, at, signer FROM forms WHERE patient_id=$1 AND status='Signed' ORDER BY at DESC", [pid]),
    ]);
    const reqs = (await pool.query('SELECT form, note FROM form_requests WHERE patient_id=$1 AND done_at IS NULL AND cancelled_at IS NULL ORDER BY at', [pid])).rows.filter((r) => portalSignable(formRef(r.form)));
    const po = patientOut(p, { consents });
    const apptsOut = appts.rows.map((a) => ({ ...apptOut(a), provName: `${a.prov_name}${a.prov_cred ? ', ' + a.prov_cred : ''}`, room: a.mode === 'Telehealth — video' && a.date === today() && ['Scheduled', 'Checked in', 'In session'].includes(a.status) ? a.room_url : '' }));
    return {
      patient: { first: p.first_name, last: p.last_name, dob: p.dob, phone: p.phone, email: p.email, addr: p.addr, addrParts: p.addr_parts ?? null, payer: p.payer, member: p.member, prescriber: p.prescriber, therapist: p.therapist, cardFront: !!p.card_front, cardBack: !!p.card_back, sex: p.sex, part2: p.part2 },
      missing: [...new Set([...portalMissing(po, { appts: apptsOut, meds }), ...reqs.map((r) => formRef(r.form)!.key)])], requested: reqs.map((r) => ({ form: r.form, note: r.note })), qDue: qDue(assess.rows), balance: bal, appts: apptsOut, messages: msgs.rows.map((m) => ({ ...m, by_name: m.sender === 'staff' ? m.by_name : 'You' })),
      signed: forms.rows.map((f) => ({ id: f.id, form: f.form, key: f.key, at: f.at })),
      settings: { approve: st.approve, window: st.window, minHours: st.minHours, types: st.types, days: st.days }, practice: { name: pr.dba, phone: pr.phone, addr: pr.addr },
      clinicians: clin.rows.map((u) => ({ id: u.id, name: `${u.name}${u.cred ? ', ' + u.cred : ''}`, role: u.role })), meds: meds.map((m: any) => ({ name: m.name, strength: m.strength })),
    };
  });

  app.post('/api/portal/forms', pat, async (req) => {
    const { pid, p, actor } = req.portal!;
    const b = z.object({ form: z.string().max(20), data: z.record(z.string(), z.unknown()).default({}), signer: z.object({ type: z.enum(SIGNER_TYPES).default('Patient'), name: txt(120), rel: txt(60) }), sig: z.string().max(400_000) }).parse(req.body);
    if (!portalSignable(formRef(b.form))) throw new HttpError(403, 'This form is completed with your clinician at the visit');
    return tx(async (c) => {
      const f = await recordForm(c, pid, b.form, b.data, b.signer, b.sig, 'portal', { id: null, name: `${p.first_name} ${p.last_name} (portal)` }, actor);
      const meds = await activeMeds(c, pid);
      const appts = (await c.query('SELECT mode, date, status FROM appointments WHERE patient_id=$1', [pid])).rows;
      const left = portalMissing(patientOut(p, { consents: await consentsOf(c, pid) }), { appts, meds });
      if (!left.length && !(await c.query("SELECT 1 FROM tasks WHERE patient_id=$1 AND type='Intake completed online' AND NOT done", [pid])).rowCount)
        await addTask(c, 'Intake completed online', pid, 'Patient finished all intake forms in the portal — review before the visit');
      return { form: f, left };
    });
  });

  app.post('/api/portal/assessments', pat, async (req) => {
    const { pid, p, actor } = req.portal!;
    const b = z.object({ type: z.enum(['PHQ9', 'GAD7']), answers: z.array(z.number().int().min(0).max(3)).max(10) }).parse(req.body);
    return tx(async (c) => { const r = await recordAssessment(c, pid, b.type, b.answers, 'portal', { id: null, name: `${p.first_name} ${p.last_name} (portal)` }, actor); return { type: r.type, score: r.score, band: r.band, crisis: b.type === 'PHQ9' && b.answers[8] > 0 }; });
  });

  /* online scheduling */
  app.get('/api/portal/slots', pat, async (req) => {
    const q = z.object({ prov: uuid, date: ymd, type: z.string().max(80) }).parse(req.query);
    const st = await portalSettings(pool);
    if (!st.types.includes(q.type)) throw new HttpError(400, 'That visit type cannot be booked online');
    if (q.date < today() || q.date > addDays(st.window)) return [];
    const u = (await pool.query('SELECT role FROM users WHERE id=$1 AND active', [q.prov])).rows[0];
    if (!u || !['MD', 'NP', 'THER'].includes(u.role) || (u.role === 'THER' && apptRef(q.type)[1] !== 'THER' && q.type !== 'Therapy intake')) return [];
    const appts = (await pool.query('SELECT time, dur, status FROM appointments WHERE prov=$1 AND date=$2', [q.prov, q.date])).rows;
    return openSlots(st, appts, q.date, Number(apptRef(q.type)[2]), Date.now(), (d: string, t: string) => clinicTimeMs(d, t, cfg.CLINIC_TZ));
  });

  /** Days with open times for a visit type: [{ date, times: { "09:00": clinicianId } }] (first 10 days that have openings). */
  app.get('/api/portal/availability', pat, async (req) => {
    const q = z.object({ type: z.string().max(80), prov: z.union([z.literal('any'), uuid]).default('any') }).parse(req.query);
    const st = await portalSettings(pool);
    if (!st.types.includes(q.type)) throw new HttpError(400, 'That visit type cannot be booked online');
    const kind = apptRef(q.type)[1], dur = Number(apptRef(q.type)[2]);
    const roles = kind === 'THER' || q.type === 'Therapy intake' ? ['THER'] : ['MD', 'NP'];
    const provs = (await pool.query('SELECT id FROM users WHERE active AND role = ANY($1) AND ($2::uuid IS NULL OR id = $2)', [roles, q.prov === 'any' ? null : q.prov])).rows.map((r) => r.id);
    if (!provs.length) return [];
    const appts = (await pool.query("SELECT prov, date, time, dur, status FROM appointments WHERE prov = ANY($1) AND date BETWEEN $2 AND $3", [provs, today(), addDays(st.window)])).rows;
    const out: { date: string; times: Record<string, string> }[] = [];
    for (let i = 0; i <= st.window && out.length < 10; i++) {
      const d = addDays(i), times: Record<string, string> = {};
      for (const pv of provs) for (const t of openSlots(st, appts.filter((a) => a.prov === pv && a.date === d), d, dur, Date.now(), (dd: string, tt: string) => clinicTimeMs(dd, tt, cfg.CLINIC_TZ))) if (!times[t]) times[t] = pv;
      if (Object.keys(times).length) out.push({ date: d, times });
    }
    return out;
  });

  app.post('/api/portal/appointments', pat, async (req) => {
    const { pid, p, actor } = req.portal!;
    const b = z.object({ prov: uuid, date: ymd, time: hhmm, type: z.string().refine((t) => APPT.some((a) => a[0] === t)), mode: z.enum(MODES as [string, ...string[]]), reason: txt(300) }).parse(req.body);
    const st = await portalSettings(pool);
    if (!st.types.includes(b.type)) throw new HttpError(400, 'That visit type cannot be booked online');
    const dur = Number(apptRef(b.type)[2]);
    return tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(727010)'); // serialise online bookings so two patients cannot take the same slot
      const appts = (await c.query('SELECT time, dur, status FROM appointments WHERE prov=$1 AND date=$2', [b.prov, b.date])).rows;
      const open = b.date >= today() && b.date <= addDays(st.window) ? openSlots(st, appts, b.date, dur, Date.now(), (d: string, t: string) => clinicTimeMs(d, t, cfg.CLINIC_TZ)) : [];
      if (!open.includes(b.time) || (await conflicts(c, b.prov, b.date, b.time, dur)).length) throw new HttpError(409, 'That time was just taken. Please choose another.');
      const status = st.approve ? 'Requested' : 'Scheduled';
      const a = await insertAppt(c, { pid, date: b.date, time: b.time, dur, type: b.type, mode: b.mode, prov: b.prov, reason: b.reason, status, source: 'Portal' }, null);
      const prov = (await c.query('SELECT name FROM users WHERE id=$1', [b.prov])).rows[0]?.name ?? '';
      await addTask(c, st.approve ? 'Online booking request' : 'Online booking', pid, `${b.type} · ${fmtD(b.date)} ${fmtT(b.time)} with ${prov} · ${b.mode}${st.approve ? ' — confirm on the schedule' : ''}`, { appt: a.id });
      await audit(c, actor, st.approve ? 'Portal booking requested' : 'Portal booking', `${b.type} ${fmtD(b.date)} ${fmtT(b.time)}`, pid);
      return apptOut(a);
    });
  });

  app.post('/api/portal/appointments/:id/cancel', pat, async (req) => {
    const { pid, actor } = req.portal!;
    const { id } = Id.parse(req.params);
    const st = await portalSettings(pool);
    return tx(async (c) => {
      const a = (await c.query('SELECT a.*, u.name prov_name FROM appointments a JOIN users u ON u.id=a.prov WHERE a.id=$1 AND a.patient_id=$2 FOR UPDATE OF a', [id, pid])).rows[0];
      if (!a || !['Requested', 'Scheduled'].includes(a.status)) throw new HttpError(404, 'Appointment not found');
      if (clinicTimeMs(a.date, a.time, cfg.CLINIC_TZ) - Date.now() < st.minHours * 3600_000 && a.status === 'Scheduled') throw new HttpError(409, `Appointments within ${st.minHours} hours must be cancelled by phone. Please call the clinic.`);
      await c.query("UPDATE appointments SET status='Cancelled', reason='Cancelled by patient (portal)', updated_at=now() WHERE id=$1", [id]);
      await addTask(c, 'Online cancellation', pid, `${a.type} · ${fmtD(a.date)} ${fmtT(a.time)} with ${a.prov_name} cancelled by patient`, { appt: id });
      await audit(c, actor, 'Portal cancellation', `${a.type} ${fmtD(a.date)} ${fmtT(a.time)}`, pid);
      return { ok: true };
    });
  });

  app.post('/api/portal/messages', { ...pat, config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req) => {
    const { pid, p, actor } = req.portal!;
    const b = z.object({ text: z.string().trim().min(1, 'Type a message').max(2000) }).parse(req.body);
    return tx(async (c) => {
      const r = await c.query("INSERT INTO portal_messages(patient_id,sender,by_name,text) VALUES ($1,'patient',$2,$3) RETURNING id, sender, text, at", [pid, `${p.first_name} ${p.last_name}`, b.text]);
      await addTask(c, 'Portal message', pid, '“' + b.text.slice(0, 160) + (b.text.length > 160 ? '…' : '') + '”', { msg: r.rows[0].id });
      await audit(c, actor, 'Portal message received', '', pid);
      return { ...r.rows[0], by_name: 'You' };
    });
  });

  app.put('/api/portal/profile', pat, async (req) => {
    const { pid, p, actor } = req.portal!;
    const b0 = z.object({ phone: z.string().trim().regex(/^[\d\s()+.-]{0,20}$/), addr: txt(200), addrParts: AddrParts.optional(), payer: z.string().max(80), member: z.string().trim().max(40).regex(/^[\w-]*$/) }).parse(req.body);
    const b = { ...b0, addr: b0.addrParts ? composeAddr(b0.addrParts) : b0.addr };
    if (!PAYERS.includes(b.payer)) throw new HttpError(400, 'Choose your insurance from the list');
    if (b.payer !== 'Self-pay' && !b.member) throw new HttpError(400, 'Enter your member ID');
    return tx(async (c) => {
      const ch = [b.phone !== p.phone && 'phone', b.addr !== p.addr && 'address', b.payer !== p.payer && `insurance → ${b.payer}`, b.member !== p.member && 'member ID'].filter(Boolean) as string[];
      if (!ch.length) return { ok: true, changed: [] };
      await c.query('UPDATE patients SET phone=$2, addr=$3, payer=$4, member=$5, addr_parts=coalesce($6, addr_parts), version=version+1, updated_at=now() WHERE id=$1', [pid, b.phone, b.addr, b.payer, b.member, b.addrParts ?? null]);
      if (b.payer !== p.payer || b.member !== p.member) await addTask(c, 'Insurance update', pid, 'Patient updated in portal: ' + ch.join(', ') + ' — verify eligibility');
      await audit(c, actor, 'Portal profile updated', ch.join(', '), pid);
      return { ok: true, changed: ch };
    });
  });

  app.post('/api/portal/card', pat, async (req) => {
    const { pid, actor } = req.portal!;
    const b = z.object({ side: z.enum(['front', 'back']), dataUrl: z.string().max(6_000_000) }).parse(req.body);
    return tx(async (c) => {
      const id = await saveDataUrl(c, pid, 'card', b.dataUrl, null);
      await c.query(`UPDATE patients SET card_${b.side === 'front' ? 'front' : 'back'}=$2, updated_at=now() WHERE id=$1`, [pid, id]);
      await addTask(c, 'Insurance update', pid, `Patient uploaded the ${b.side} of their insurance card`);
      await audit(c, actor, 'Insurance card uploaded (portal)', b.side, pid);
      return { ok: true };
    });
  });

  app.post('/api/portal/password', { ...pat, ...strict }, async (req) => {
    const { pid, actor } = req.portal!;
    const b = z.object({ current: z.string().max(128), next: z.string().max(128) }).parse(req.body);
    const a = (await pool.query('SELECT email, password_hash FROM portal_accounts WHERE patient_id=$1', [pid])).rows[0];
    if (!(await verifyPassword(b.current, a.password_hash))) throw new HttpError(403, 'Your current password is not correct.');
    const prob = passwordProblem(b.next, a.email); if (prob) throw new HttpError(400, prob);
    const hash = await hashPassword(b.next);
    return tx(async (c) => {
      const r = await c.query('UPDATE portal_accounts SET password_hash=$2, epoch=epoch+1 WHERE patient_id=$1 RETURNING epoch', [pid, hash]);
      await audit(c, actor, 'Portal password changed', '', pid);
      req.psession.set('epoch', r.rows[0].epoch);
      return { ok: true };
    });
  });
}
