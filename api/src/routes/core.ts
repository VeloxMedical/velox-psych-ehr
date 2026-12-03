import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pool, tx, HttpError } from '../db.js';
import { audit, verifyChain } from '../audit.js';
import { requireUser, requireRole, requireAdmin, CLINICAL } from '../auth.js';
import { cfg } from '../config.js';
import { apptOut, patientFlags } from '../chart.js';
import { demoStatus, loadDemo, purgeDemo, removePurgedBlobs } from '../demo.js';
import { draftFromTranscript, speechToken } from '../scribe.js';
import { suggestAddresses, lookupAllowed, addressLookupOn } from '../address.js';
import { APPT, TIMES, today, addDays, roomProblem, TELE_VENDORS } from '../../../shared/psych.js';
import { ymd, hhmm, txt, Id, uuid, practice, portalSettings, aiSettings, teleSettings, putSetting, DEFAULT_PRACTICE } from './common.js';

export async function coreRoutes(app: FastifyInstance) {
  /** Everything the web client needs at start-up. */
  app.get('/api/me', { preHandler: requireUser }, async (req) => {
    const u = req.user!;
    const [users, pr, portal, ai, demo, me, tele] = await Promise.all([
      pool.query("SELECT id, name, cred, role, active, is_demo FROM users WHERE role IN ('MD','NP','THER','FRONT','BILL') ORDER BY active DESC, lower(name)"),
      practice(pool), portalSettings(pool), aiSettings(pool), demoStatus(pool),
      pool.query('SELECT room_url, npi, (SELECT count(*)::int FROM passkeys WHERE user_id=$1) passkeys FROM users WHERE id=$1', [u.id]), teleSettings(pool),
    ]);
    return {
      user: { ...u, roomUrl: me.rows[0]?.room_url ?? '', npi: me.rows[0]?.npi ?? '', passkeys: me.rows[0]?.passkeys ?? 0 },
      users: users.rows.map((x) => ({ id: x.id, name: x.name, cred: x.cred, role: x.role, active: x.active, isDemo: x.is_demo })),
      practice: pr, portal, telehealth: tele, addressLookup: addressLookupOn(), ai: { ...ai, provider: cfg.AI_PROVIDER, speech: !!(cfg.SPEECH_KEY && cfg.SPEECH_REGION) },
      stedi: { mode: cfg.STEDI_MODE }, portalEnabled: cfg.PORTAL_ENABLED === 'true',
      authMode: cfg.AUTH_MODE, idleMinutes: cfg.SESSION_IDLE_MINUTES, tz: cfg.CLINIC_TZ, env: cfg.APP_ENV, version: cfg.APP_VERSION, demo, today: today(),
    };
  });

  app.put('/api/me/room', { preHandler: requireRole(...CLINICAL) }, async (req) => {
    const b = z.object({ url: z.union([z.literal(''), z.string().trim().url().max(300).startsWith('https://', 'Video room links must start with https://')]) }).parse(req.body);
    const bad = roomProblem(b.url, await teleSettings(pool)); if (bad) throw new HttpError(400, bad);
    await tx(async (c) => { await c.query('UPDATE users SET room_url=$2 WHERE id=$1', [req.user!.id, b.url]); await audit(c, req.actor, 'Video room link updated'); });
    return { ok: true };
  });

  app.get('/api/dashboard', { preHandler: requireUser }, async (req) => {
    const u = req.user!, T = today(), clin = ['MD', 'NP', 'THER'].includes(u.role);
    const [appts, tasks, drafts, reqs, claims, msgs] = await Promise.all([
      pool.query(`SELECT a.*, p.first_name, p.last_name, p.mrn, p.risk, p.payer, p.part2, n.id note_id, n.status note_status FROM appointments a JOIN patients p ON p.id=a.patient_id LEFT JOIN notes n ON n.appt_id = a.id
                   WHERE a.date=$1 AND a.status <> 'Cancelled' ORDER BY a.time`, [T]),
      pool.query('SELECT count(*)::int n FROM tasks WHERE NOT done AND ($1 = false OR type IN (\'Claim rejected\',\'Claim denied\',\'Insurance update\'))', [u.role === 'BILL']),
      clin ? pool.query(`SELECT n.id, n.type, n.date, n.prov, n.patient_id, p.first_name, p.last_name FROM notes n JOIN patients p ON p.id=n.patient_id WHERE n.status='draft' AND (n.prov=$1 OR $2) ORDER BY n.date`, [u.id, ['MD', 'NP'].includes(u.role)]) : Promise.resolve({ rows: [] as any[] }),
      pool.query("SELECT count(*)::int n FROM appointments WHERE status='Requested' AND date >= $1", [T]),
      pool.query("SELECT count(*) FILTER (WHERE status='Ready')::int ready, coalesce(sum(charge) FILTER (WHERE status='Ready'),0) ready_amt, count(*) FILTER (WHERE status IN ('Rejected','Denied'))::int problems FROM claims"),
      pool.query("SELECT count(*)::int n FROM portal_messages WHERE sender='patient' AND read_at IS NULL"),
    ]);
    const flags = await patientFlags(pool, appts.rows.map((a) => a.patient_id));
    const out: any = {
      appts: appts.rows.map((a) => ({ ...apptOut(a), patient: { first: a.first_name, last: a.last_name, mrn: a.mrn, risk: a.risk, payer: a.payer, part2: a.part2 }, noteId: a.note_id, noteStatus: a.note_status, flags: flags.get(a.patient_id) })),
      counts: { tasks: tasks.rows[0].n, drafts: drafts.rows.length, requests: reqs.rows[0].n, ready: claims.rows[0].ready, readyAmt: Number(claims.rows[0].ready_amt), claimProblems: claims.rows[0].problems, unread: msgs.rows[0].n },
      drafts: drafts.rows.map((n) => ({ id: n.id, type: n.type, date: n.date, prov: n.prov, pid: n.patient_id, patient: `${n.first_name} ${n.last_name}` })),
      risk: [], monitoring: [], plans: [],
    };
    if (clin) {
      const [risk, plans, act] = await Promise.all([
        pool.query(`SELECT p.id, p.first_name, p.last_name, p.risk, (SELECT band FROM assessments a WHERE a.patient_id=p.id AND a.type='CSSRS' ORDER BY date DESC, created_at DESC LIMIT 1) cssrs
                      FROM patients p WHERE p.status='Active' AND p.risk IN ('High','Moderate') ORDER BY p.risk = 'High' DESC, p.last_name`),
        pool.query("SELECT tp.patient_id, tp.review, p.first_name, p.last_name FROM treatment_plans tp JOIN patients p ON p.id=tp.patient_id WHERE p.status='Active' AND tp.review <= $1 ORDER BY tp.review", [addDays(14)]),
        pool.query("SELECT DISTINCT p.id, p.first_name, p.last_name FROM patients p JOIN patient_medications m ON m.patient_id=p.id AND m.status='active' WHERE p.status='Active'"),
      ]);
      out.risk = risk.rows.map((p) => ({ id: p.id, name: `${p.first_name} ${p.last_name}`, risk: p.risk, cssrs: p.cssrs }));
      out.plans = plans.rows.map((p) => ({ pid: p.patient_id, name: `${p.first_name} ${p.last_name}`, review: p.review }));
      const mf = await patientFlags(pool, act.rows.map((p) => p.id));
      out.monitoring = act.rows.flatMap((p) => (mf.get(p.id)?.overdue ?? []).map((m) => ({ pid: p.id, name: `${p.first_name} ${p.last_name}`, ...m }))).slice(0, 12);
    }
    return out;
  });

  /* inbox / tasks */
  const taskRoles = { preHandler: requireRole('MD', 'NP', 'THER', 'FRONT', 'BILL') };
  app.get('/api/tasks', taskRoles, async (req) => {
    const q = z.object({ done: z.enum(['0', '1']).default('0') }).parse(req.query);
    const billing = req.user!.role === 'BILL';
    const r = await pool.query(`SELECT t.*, p.first_name, p.last_name, p.mrn, u.name done_name FROM tasks t LEFT JOIN patients p ON p.id=t.patient_id LEFT JOIN users u ON u.id=t.done_by
      WHERE t.done = $1 AND ($2 = false OR t.type IN ('Claim rejected','Claim denied','Insurance update')) ORDER BY t.created_at DESC LIMIT 300`, [q.done === '1', billing]);
    return r.rows.map((t) => ({ id: t.id, type: t.type, pid: t.patient_id, patient: t.patient_id ? `${t.first_name} ${t.last_name}` : t.who, mrn: t.mrn, text: t.text, data: t.data, done: t.done, doneBy: t.done_name, doneAt: t.done_at, at: t.created_at }));
  });
  app.post('/api/tasks', taskRoles, async (req) => {
    const b = z.object({ pid: uuid.nullable().default(null), type: z.string().trim().min(1).max(60), text: z.string().trim().min(1).max(500) }).parse(req.body);
    return tx(async (c) => { const r = await c.query('INSERT INTO tasks(type,patient_id,text,data) VALUES ($1,$2,$3,$4) RETURNING id', [b.type, b.pid, b.text, { by: req.actor.name }]); await audit(c, req.actor, 'Task created', b.type, b.pid); return { id: r.rows[0].id }; });
  });
  app.post('/api/tasks/:id/done', taskRoles, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ done: z.boolean().default(true) }).parse(req.body ?? {});
    return tx(async (c) => {
      const r = await c.query('UPDATE tasks SET done=$2, done_by=CASE WHEN $2 THEN $3::uuid END, done_at=CASE WHEN $2 THEN now() END WHERE id=$1 RETURNING type, patient_id', [id, b.done, req.user!.id]);
      if (!r.rowCount) throw new HttpError(404, 'Task not found');
      await audit(c, req.actor, b.done ? 'Task completed' : 'Task reopened', r.rows[0].type, r.rows[0].patient_id); return { ok: true };
    });
  });

  /* AI scribe */
  app.post('/api/notes/:id/scribe', { preHandler: requireRole(...CLINICAL), config: { rateLimit: { max: 20, timeWindow: '10 minutes' } } }, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ transcript: z.string().trim().min(40, 'The transcript is too short to draft from').max(60000) }).parse(req.body);
    const ai = await aiSettings(pool);
    if (!ai.on) throw new HttpError(403, 'AI drafting is turned off in Admin → AI scribe');
    const n = (await pool.query('SELECT * FROM notes WHERE id=$1', [id])).rows[0];
    if (!n) throw new HttpError(404, 'Note not found');
    if (n.status !== 'draft' || n.prov !== req.user!.id) throw new HttpError(403, 'Only the author of a draft can use the AI scribe');
    if (!n.data.ai_consent) throw new HttpError(400, 'Record the patient’s consent to AI-assisted documentation first');
    const r = await draftFromTranscript(n.type, b.transcript);
    await tx((c) => audit(c, req.actor, 'AI draft generated', `${Object.keys(r.fields).length} field(s) · ${r.provider}`, n.patient_id));
    return r;
  });
  app.post('/api/scribe/token', { preHandler: requireRole(...CLINICAL), config: { rateLimit: { max: 30, timeWindow: '10 minutes' } } }, async () => speechToken());

  /* practice, portal and AI settings */
  app.put('/api/admin/practice', { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ legal: z.string().trim().min(1).max(120), dba: z.string().trim().min(1).max(120), addr: z.string().trim().min(1).max(200), phone: z.string().trim().min(7).max(30), fax: txt(30) }).parse(req.body);
    return tx(async (c) => { const v = { ...DEFAULT_PRACTICE, ...(await practice(c)), ...b }; await putSetting(c, 'practice', v); await audit(c, req.actor, 'Practice settings updated'); return v; });
  });
  app.put('/api/admin/portal', { preHandler: requireAdmin }, async (req) => {
    const b = z.object({
      on: z.boolean(), approve: z.boolean(), window: z.number().int().min(1).max(90), minHours: z.number().int().min(0).max(168), start: hhmm, end: hhmm, lunchS: hhmm, lunchE: hhmm,
      days: z.array(z.number().int().min(0).max(6)).max(7), types: z.array(z.string().refine((t) => APPT.some((a) => a[0] === t))).max(APPT.length),
    }).parse(req.body);
    if (b.end <= b.start || b.lunchE < b.lunchS) throw new HttpError(400, 'Check the booking hours');
    if (!TIMES.includes(b.start)) throw new HttpError(400, 'Start time must be on the quarter hour');
    return tx(async (c) => { await putSetting(c, 'portal', b); await audit(c, req.actor, 'Portal settings updated', `${b.on ? 'on' : 'off'}${b.approve ? ', staff approval' : ', instant booking'}`); return b; });
  });
  app.get('/api/address/suggest', { preHandler: requireUser }, async (req) => {
    const { q } = z.object({ q: z.string().max(200).default('') }).parse(req.query);
    if (!lookupAllowed('u:' + req.user!.id)) throw new HttpError(429, 'Too many address lookups; type the address.');
    try { return await suggestAddresses(q); } catch (e) { req.log.warn({ err: e }, 'address lookup failed'); return []; }
  });
  app.put('/api/admin/telehealth', { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ vendor: z.enum(TELE_VENDORS.map(([k]) => k) as [string, ...string[]]), plan: z.enum(['free', 'pro', 'clinic', 'other']),
      subdomain: z.string().trim().toLowerCase().regex(/^([a-z0-9-]{2,40})?$/, 'Subdomain: letters, numbers and dashes only').default(''), baa: z.boolean(), passcode: z.boolean().default(false) }).parse(req.body);
    if (b.vendor === 'doxy' && b.plan === 'clinic' && !b.subdomain) throw new HttpError(400, 'Enter the clinic subdomain from Doxy.me (the part before .doxy.me).');
    return tx(async (c) => {
      const old = await teleSettings(c);
      const v = { ...b, subdomain: b.vendor === 'doxy' ? b.subdomain : '', baaOn: b.baa ? (old.baa ? old.baaOn : today()) : '', baaBy: b.baa ? (old.baa ? old.baaBy : req.actor.name) : '' };
      await putSetting(c, 'telehealth', v);
      const bad = (await c.query("SELECT name, room_url FROM users WHERE active AND room_url <> ''")).rows.filter((u) => roomProblem(u.room_url, v)).map((u) => u.name);
      await audit(c, req.actor, 'Telehealth settings updated', `${TELE_VENDORS.find(([k]) => k === b.vendor)?.[1]} · ${b.plan}${b.subdomain ? ' · ' + b.subdomain : ''} · BAA ${b.baa ? 'confirmed' : 'not confirmed'}`);
      return { ...v, roomsToFix: bad };
    });
  });
  app.get('/api/admin/telehealth', { preHandler: requireAdmin }, async () => {
    const t = await teleSettings(pool);
    const rooms = (await pool.query("SELECT name, cred, role, room_url FROM users WHERE active AND role IN ('MD','NP','THER') ORDER BY lower(name)")).rows
      .map((u) => ({ name: u.name, cred: u.cred, role: u.role, room: u.room_url, problem: u.room_url ? roomProblem(u.room_url, t) : 'No room link yet' }));
    return { settings: t, rooms };
  });
  app.put('/api/admin/ai', { preHandler: requireAdmin }, async (req) => {
    const b = z.object({ on: z.boolean(), keep: z.boolean() }).parse(req.body);
    return tx(async (c) => { await putSetting(c, 'ai', b); await audit(c, req.actor, 'AI scribe settings updated', `drafting ${b.on ? 'on' : 'off'}, transcripts ${b.keep ? 'kept' : 'deleted at signing'}`); return b; });
  });

  /* audit log */
  app.get('/api/audit', { preHandler: requireAdmin }, async (req) => {
    const q = z.object({ pid: uuid.optional(), q: txt(80), before: z.coerce.number().int().optional() }).parse(req.query);
    const r = await pool.query(`SELECT a.id, a.ts, a.user_name, a.role, a.action, a.detail, a.patient_id, a.ip, p.first_name, p.last_name, p.mrn
       FROM audit_log a LEFT JOIN patients p ON p.id = a.patient_id
      WHERE ($1::uuid IS NULL OR a.patient_id = $1) AND ($2 = '' OR a.action ILIKE $3 OR a.user_name ILIKE $3 OR a.detail ILIKE $3) AND ($4::bigint IS NULL OR a.id < $4)
      ORDER BY a.id DESC LIMIT 200`, [q.pid ?? null, q.q, `%${q.q}%`, q.before ?? null]);
    await tx((c) => audit(c, req.actor, 'Audit log viewed', q.pid ? 'patient filter' : q.q ? `search "${q.q}"` : ''));
    return r.rows.map((a) => ({ ...a, patient: a.patient_id ? `${a.first_name ?? ''} ${a.last_name ?? ''} (${a.mrn ?? 'deleted'})`.trim() : '' }));
  });
  app.get('/api/audit/verify', { preHandler: requireAdmin }, async () => verifyChain());

  /* demo data */
  app.get('/api/admin/demo', { preHandler: requireAdmin }, async () => demoStatus(pool));
  app.post('/api/admin/demo/load', { preHandler: requireAdmin }, async (req) => {
    const r = await tx((c) => loadDemo(c, req.actor));
    return { ...r, status: await demoStatus(pool) };
  });
  app.post('/api/admin/demo/purge', { preHandler: requireAdmin }, async (req) => {
    if ((req.body as any)?.confirm !== 'PURGE') throw new HttpError(400, 'Type PURGE to confirm.');
    const { blobKeys, ...counts } = await tx((c) => purgeDemo(c, req.actor));
    const failed = await removePurgedBlobs(blobKeys);
    if (failed.length) req.log.warn({ count: failed.length }, 'demo purge: some files could not be deleted from storage');
    return { ...counts, filesDeleted: blobKeys.length - failed.length, status: await demoStatus(pool) };
  });

  /* reports */
  app.get('/api/reports', { preHandler: requireRole('MD', 'NP', 'BILL', 'FRONT') }, async (req) => {
    const q = z.object({ from: ymd.default(addDays(-30)), to: ymd.default(today()) }).parse(req.query);
    if (q.to < q.from) throw new HttpError(400, 'The end date is before the start date');
    const P = [q.from, q.to];
    const [visits, cpt, money, noShow, phq, payers, ar] = await Promise.all([
      pool.query(`SELECT u.name, u.cred, n.type, count(*)::int n FROM notes n JOIN users u ON u.id=n.prov WHERE n.status='signed' AND n.date BETWEEN $1 AND $2 GROUP BY 1,2,3 ORDER BY 1`, P),
      pool.query(`SELECT code, count(*)::int n FROM claims c JOIN notes n ON n.id=c.note_id, unnest(c.cpt) code WHERE n.date BETWEEN $1 AND $2 AND c.status <> 'Void' GROUP BY 1 ORDER BY 2 DESC`, P),
      pool.query(`SELECT coalesce(sum(c.charge),0) charges, coalesce(sum(c.paid),0) paid, coalesce(sum(c.pt),0) pt FROM claims c JOIN notes n ON n.id=c.note_id WHERE n.date BETWEEN $1 AND $2 AND c.status <> 'Void'`, P),
      pool.query(`SELECT count(*) FILTER (WHERE status='No-show')::int noshow, count(*) FILTER (WHERE status IN ('Completed','No-show'))::int total, count(*) FILTER (WHERE source='Portal')::int portal FROM appointments WHERE date BETWEEN $1 AND $2`, P),
      pool.query(`WITH f AS (SELECT DISTINCT ON (patient_id) patient_id, score FROM assessments WHERE type='PHQ9' ORDER BY patient_id, date, created_at),
                       l AS (SELECT DISTINCT ON (patient_id) patient_id, score, date FROM assessments WHERE type='PHQ9' ORDER BY patient_id, date DESC, created_at DESC)
                  SELECT count(*)::int patients, count(*) FILTER (WHERE f.score >= 10 AND l.score < 10)::int remission, count(*) FILTER (WHERE l.score <= f.score * 0.5)::int response
                    FROM f JOIN l USING (patient_id) WHERE l.date BETWEEN $1 AND $2 AND f.score >= 10`, P),
      pool.query(`SELECT c.payer, count(*)::int n, coalesce(sum(c.charge),0) charges, coalesce(sum(c.paid),0) paid, count(*) FILTER (WHERE c.status='Denied')::int denied FROM claims c JOIN notes n ON n.id=c.note_id WHERE n.date BETWEEN $1 AND $2 AND c.status <> 'Void' GROUP BY 1 ORDER BY 3 DESC`, P),
      pool.query(`SELECT coalesce(sum(charge) FILTER (WHERE status IN ('Ready','Submitted','Accepted','ERA received')),0) open, coalesce(sum(charge) FILTER (WHERE status IN ('Rejected','Denied')),0) problem FROM claims`),
    ]);
    await tx((c) => audit(c, req.actor, 'Reports viewed', `${q.from} – ${q.to}`));
    const n = (x: any) => Number(x);
    return {
      from: q.from, to: q.to, visits: visits.rows.map((r) => ({ prov: `${r.name}${r.cred ? ', ' + r.cred : ''}`, type: r.type, n: r.n })), cpt: cpt.rows,
      money: { charges: n(money.rows[0].charges), paid: n(money.rows[0].paid), pt: n(money.rows[0].pt) }, appts: noShow.rows[0], phq9: phq.rows[0],
      payers: payers.rows.map((r) => ({ ...r, charges: n(r.charges), paid: n(r.paid) })), claimsAR: { open: n(ar.rows[0].open), problem: n(ar.rows[0].problem) },
    };
  });

}
