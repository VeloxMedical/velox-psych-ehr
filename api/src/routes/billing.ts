import type { FastifyInstance, FastifyBaseLogger } from 'fastify';
import { z } from 'zod';
import { timingSafeEqual, createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { pool, tx, HttpError } from '../db.js';
import { audit, type Actor } from '../audit.js';
import { requireRole, requireAdmin } from '../auth.js';
import { cfg } from '../config.js';
import { claimOut, lastElig, patientOut } from '../chart.js';
import {
  stediSettings, simulated, checkEligibility, validateClaim, claimPayload, submitClaim, claimStatusCheck, simulateAck, simulateAdjudication,
  eventInfo, fetchReport, parse277, parse835, pollTransactions, pcnFor, DEFAULT_STEDI,
} from '../stedi.js';
import { CARC, CLAIM_ST, ENR, PAYERS, FEES, today, money, r2 } from '../../../shared/psych.js';
import { ymd, txt, Id, Pid, lockPatient, putSetting, getSetting, addTask } from './common.js';

const BILLERS = ['BILL', 'FRONT', 'MD', 'NP'] as const;
const SYSTEM: Actor = { id: null, name: 'Stedi clearinghouse', role: '' };

async function lockClaim(c: pg.PoolClient, id: string) {
  const x = (await c.query('SELECT * FROM claims WHERE id=$1 FOR UPDATE', [id])).rows[0];
  if (!x) throw new HttpError(404, 'Claim not found');
  return x;
}
async function claimCtx(c: pg.PoolClient | pg.Pool, cl: any) {
  const [p, n] = await Promise.all([
    c.query('SELECT * FROM patients WHERE id=$1', [cl.patient_id]),
    c.query('SELECT n.date, n.prov, u.name, u.cred, u.npi, u.taxonomy FROM notes n JOIN users u ON u.id = n.prov WHERE n.id=$1', [cl.note_id]),
  ]);
  const nr = n.rows[0];
  return { p: p.rows[0], dos: nr.date as string, prov: { name: `${nr.name}${nr.cred ? ', ' + nr.cred : ''}`, npi: nr.npi, taxonomy: nr.taxonomy }, elig: await lastElig(c, cl.patient_id) };
}
const claimByPcn = async (c: pg.PoolClient, pcn: string) =>
  (await c.query("SELECT * FROM claims WHERE 'P' || upper(substr(replace(id::text,'-',''),1,19)) = upper($1) FOR UPDATE", [pcn])).rows[0];

/** 277CA results: accepted claims wait for the ERA; rejected claims go back to the work queue. */
export async function apply277(c: pg.PoolClient, items: ReturnType<typeof parse277>, source: string) {
  let n = 0;
  for (const it of items) {
    const cl = await claimByPcn(c, it.pcn); if (!cl || !['Submitted', 'Accepted', 'Rejected'].includes(cl.status)) continue;
    const status = it.status === 'Rejected' ? 'Rejected' : cl.status === 'Rejected' ? 'Rejected' : 'Accepted';
    await c.query('UPDATE claims SET status=$2, ack=$3, updated_at=now() WHERE id=$1', [cl.id, status, { ...it, at: new Date().toISOString(), source }]);
    if (status === 'Rejected') await addTask(c, 'Claim rejected', cl.patient_id, `${cl.payer}: ${it.code} ${it.text}`.trim(), { claim: cl.id });
    await audit(c, SYSTEM, `Claim ${status.toLowerCase()} (277CA)`, `${cl.cpt.join(', ')} · ${it.code} ${it.text}`.trim(), cl.patient_id); n++;
  }
  return n;
}
/** Stores an 835 and, when auto-posting is on, posts it to the claims and patient balances. */
export async function storeEra(c: pg.PoolClient, transactionId: string, e: ReturnType<typeof parse835>, raw: unknown, sim: boolean, autoPost: boolean, by: Actor) {
  const ins = await c.query(`INSERT INTO eras(transaction_id,payer,trace,date,total,lines,raw,simulated) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT (transaction_id) DO NOTHING RETURNING id`,
    [transactionId, e.payer, e.trace, today(), e.total, JSON.stringify(e.lines), raw ?? null, sim]);
  if (!ins.rowCount) return null; // already received
  const id = ins.rows[0].id;
  for (const l of e.lines) { const cl = await claimByPcn(c, l.pcn); if (cl && ['Submitted', 'Accepted'].includes(cl.status)) await c.query("UPDATE claims SET status='ERA received', era_id=$2, updated_at=now() WHERE id=$1", [cl.id, id]); }
  await audit(c, by, 'ERA received', `${e.payer} · trace ${e.trace} · ${money(e.total)} · ${e.lines.length} claim(s)`);
  if (autoPost) await postEra(c, id, by);
  return id;
}
export async function postEra(c: pg.PoolClient, eraId: string, by: Actor) {
  const era = (await c.query('SELECT * FROM eras WHERE id=$1 FOR UPDATE', [eraId])).rows[0];
  if (!era) throw new HttpError(404, 'ERA not found');
  if (era.posted) throw new HttpError(409, 'This ERA is already posted');
  let posted = 0, unmatched = 0;
  for (const l of era.lines) {
    const cl = await claimByPcn(c, l.pcn);
    if (!cl || ['Paid', 'Denied', 'Void', 'Self-pay'].includes(cl.status)) { unmatched++; continue; }
    const denied = l.status === 'Denied';
    const denial = denied ? l.adj.filter((a: any) => a.group !== 'PR').map((a: any) => `${a.group}-${a.code} ${CARC[a.code as keyof typeof CARC] ?? ''}`.trim()).join('; ') : '';
    await c.query("UPDATE claims SET status=$2, allowed=$3, paid=$4, pt=$5, adj=$6, era_id=$7, denial=$8, updated_at=now() WHERE id=$1", [cl.id, denied ? 'Denied' : 'Paid', l.allowed, l.paid, l.pt, JSON.stringify(l.adj), eraId, denial]);
    if (l.pt > 0) await c.query("INSERT INTO ledger(patient_id,kind,amount,claim_id,ref,by_user) VALUES ($1,'patient_resp',$2,$3,$4,$5)", [cl.patient_id, l.pt, cl.id, `${era.payer} ERA ${era.trace}`, by.id]);
    if (denied) await addTask(c, 'Claim denied', cl.patient_id, `${cl.payer}: ${denial || 'denied'}`, { claim: cl.id });
    await audit(c, by, denied ? 'Claim denied (835)' : 'Payment posted (835)', `${cl.cpt.join(', ')} · paid ${money(l.paid)} · patient ${money(l.pt)}`, cl.patient_id); posted++;
  }
  await c.query('UPDATE eras SET posted=true, posted_at=now(), posted_by=$2 WHERE id=$1', [eraId, by.id]);
  return { posted, unmatched };
}

/** Handles one inbound Stedi transaction (277 or 835). Idempotent. */
export async function processTransaction(transactionId: string, type: string, log?: FastifyBaseLogger) {
  if (type === '277') {
    const r = await fetchReport(transactionId, '277');
    const items = parse277(r);
    return tx((c) => apply277(c, items, transactionId));
  }
  if (type === '835') {
    const seen = (await pool.query('SELECT 1 FROM eras WHERE transaction_id=$1', [transactionId])).rowCount;
    if (seen) return 0;
    const r = await fetchReport(transactionId, '835');
    const e = parse835(r);
    return tx(async (c) => { const st = await stediSettings(c); return (await storeEra(c, transactionId, e, r, false, st.autoPost, SYSTEM)) ? 1 : 0; });
  }
  log?.info({ type }, 'stedi: ignored transaction type');
  return 0;
}

const safeEq = (a: string, b: string) => { const x = createHash('sha256').update(a).digest(), y = createHash('sha256').update(b).digest(); return timingSafeEqual(x, y); };

export async function billingRoutes(app: FastifyInstance) {
  const billers = { preHandler: requireRole(...BILLERS) };
  const billing = { preHandler: requireRole('BILL', 'FRONT') };

  app.post('/api/patients/:pid/eligibility', billers, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ dos: ymd.default(today()) }).parse(req.body ?? {});
    return tx(async (c) => {
      const p = await lockPatient(c, pid);
      const r = await checkEligibility(c, p, b.dos, req.user!.id);
      await audit(c, req.actor, 'Eligibility checked', `${p.payer}: ${r.summary.status}${r.summary.simulated ? ' (simulated)' : ''}`, pid);
      return r.summary;
    });
  });

  app.get('/api/billing/claims', billers, async (req) => {
    const q = z.object({ status: z.enum([...CLAIM_ST, 'Open', 'All'] as unknown as [string, ...string[]]).default('Open'), pid: z.string().uuid().optional() }).parse(req.query);
    const r = await pool.query(`SELECT c.*, p.first_name, p.last_name, p.mrn, n.date dos, u.name prov_name FROM claims c JOIN patients p ON p.id=c.patient_id JOIN notes n ON n.id=c.note_id JOIN users u ON u.id=n.prov
      WHERE ($1='All' OR ($1='Open' AND c.status NOT IN ('Paid','Void','Self-pay')) OR c.status=$1) AND ($2::uuid IS NULL OR c.patient_id=$2) ORDER BY n.date DESC, c.created_at DESC LIMIT 500`, [q.status, q.pid ?? null]);
    return r.rows.map((x) => ({ ...claimOut(x), patient: `${x.first_name} ${x.last_name}`, mrn: x.mrn, dos: x.dos, provName: x.prov_name }));
  });

  app.get('/api/billing/summary', billers, async () => {
    const [byStatus, ar, era] = await Promise.all([
      pool.query('SELECT status, count(*)::int n, coalesce(sum(charge),0) amt FROM claims GROUP BY status'),
      pool.query('SELECT coalesce(sum(amount),0) pt FROM ledger'),
      pool.query("SELECT count(*)::int n FROM eras WHERE NOT posted"),
    ]);
    return { byStatus: byStatus.rows.map((r) => ({ ...r, amt: Number(r.amt) })), patientAR: Number(ar.rows[0].pt), unpostedEras: era.rows[0].n, mode: cfg.STEDI_MODE };
  });

  app.get('/api/claims/:id', billers, async (req) => {
    const { id } = Id.parse(req.params);
    const cl = (await pool.query('SELECT * FROM claims WHERE id=$1', [id])).rows[0];
    if (!cl) throw new HttpError(404, 'Claim not found');
    const st = await stediSettings(pool); const x = await claimCtx(pool, cl);
    const v = validateClaim(claimOut(cl), patientOut(x.p), st, x.prov, x.elig);
    return { claim: claimOut(cl), dos: x.dos, prov: x.prov, errors: v.E, warnings: v.W, payload: claimPayload(claimOut(cl), x.p, st, x.prov, x.dos), pcn: pcnFor(cl.id) };
  });

  app.post('/api/claims/:id/submit', billing, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ acceptWarnings: z.boolean().default(false) }).parse(req.body ?? {});
    return tx(async (c) => {
      const cl = await lockClaim(c, id);
      if (cl.status !== 'Ready') throw new HttpError(409, `Only ready claims can be submitted (this one is ${cl.status.toLowerCase()})`);
      const st = await stediSettings(c); const x = await claimCtx(c, cl);
      const co = claimOut(cl); const v = validateClaim(co, patientOut(x.p), st, x.prov, x.elig);
      if (v.E.length) throw new HttpError(422, 'Fix these before submitting', { issues: v.E });
      if (v.W.length && !b.acceptWarnings) throw new HttpError(409, 'Review the warnings', { warnings: v.W });
      const payload = claimPayload(co, x.p, st, x.prov, x.dos);
      const sub = await submitClaim(cl, payload);
      let status = 'Submitted', ack: any = null;
      if (simulated()) { const a = simulateAck(x.p, x.elig); status = a.status; ack = { ...a, pcn: pcnFor(cl.id), at: new Date().toISOString(), source: 'simulated' }; }
      await c.query('UPDATE claims SET status=$2, stedi=$3, ack=$4, updated_at=now() WHERE id=$1', [id, status, { ...sub, payerId: st.payers[cl.payer]?.id, response: undefined }, ack]);
      await audit(c, req.actor, 'Claim submitted', `${cl.payer} · ${cl.cpt.join(', ')} · ${money(cl.charge)}${simulated() ? ' (simulated)' : ''}`, cl.patient_id);
      if (status === 'Rejected') await addTask(c, 'Claim rejected', cl.patient_id, `${cl.payer}: ${ack.code} ${ack.text}`, { claim: id });
      return claimOut((await c.query('SELECT * FROM claims WHERE id=$1', [id])).rows[0]);
    });
  });

  app.post('/api/claims/:id/status-check', billing, async (req) => {
    const { id } = Id.parse(req.params);
    const cl = (await pool.query('SELECT * FROM claims WHERE id=$1', [id])).rows[0];
    if (!cl) throw new HttpError(404, 'Claim not found');
    if (cl.status === 'Ready' || cl.status === 'Self-pay' || cl.status === 'Void') throw new HttpError(409, 'This claim has not been sent to a payer');
    const st = await stediSettings(pool); const x = await claimCtx(pool, cl);
    const r = await claimStatusCheck(claimOut(cl), x.p, st, x.dos);
    await tx((c) => audit(c, req.actor, 'Claim status checked (276/277)', `${r.code} ${r.text}`, cl.patient_id));
    return { code: r.code, text: r.text, simulated: !!(r as any).simulated };
  });

  app.post('/api/claims/:id/correct', billing, async (req) => {
    const { id } = Id.parse(req.params);
    return tx(async (c) => {
      const cl = await lockClaim(c, id);
      if (!['Rejected', 'Denied'].includes(cl.status)) throw new HttpError(409, 'Only rejected or denied claims can be corrected and resubmitted');
      const p = (await c.query('SELECT payer, member FROM patients WHERE id=$1', [cl.patient_id])).rows[0];
      const st = await stediSettings(c);
      const charge = r2(cl.cpt.reduce((s: number, x: string) => s + (st.fees[x] ?? 0), 0));
      await c.query(`UPDATE claims SET status=$2, payer=$3, member=$4, charge=$5, stedi=$6, ack=NULL, denial='', allowed=NULL, paid=NULL, pt=NULL, adj='[]', era_id=NULL, updated_at=now() WHERE id=$1`,
        [id, p.payer === 'Self-pay' ? 'Self-pay' : 'Ready', p.payer, p.member, charge, { previous: cl.stedi, idem: randomUUID() }]);
      if (p.payer === 'Self-pay') await c.query("INSERT INTO ledger(patient_id,kind,amount,claim_id,ref,by_user) VALUES ($1,'self_pay',$2,$3,$4,$5)", [cl.patient_id, charge, id, cl.cpt.join(', '), req.user!.id]);
      await audit(c, req.actor, 'Claim corrected', `${cl.status} → ${p.payer === 'Self-pay' ? 'Self-pay' : 'Ready'} · ${p.payer}`, cl.patient_id);
      return claimOut((await c.query('SELECT * FROM claims WHERE id=$1', [id])).rows[0]);
    });
  });

  app.post('/api/claims/:id/void', billing, async (req) => {
    const { id } = Id.parse(req.params);
    const b = z.object({ reason: z.string().trim().min(1, 'Enter a reason').max(200) }).parse(req.body);
    return tx(async (c) => {
      const cl = await lockClaim(c, id);
      if (!['Ready', 'Rejected', 'Denied'].includes(cl.status)) throw new HttpError(409, 'Only unsent, rejected or denied claims can be voided');
      await c.query("UPDATE claims SET status='Void', denial=$2, updated_at=now() WHERE id=$1", [id, b.reason]);
      await audit(c, req.actor, 'Claim voided', b.reason, cl.patient_id);
      return { ok: true };
    });
  });

  /* simulated payer: produce 835s for accepted claims (staging and training only) */
  app.post('/api/billing/simulate-era', billing, async (req) => {
    if (!simulated()) throw new HttpError(400, 'Available only when STEDI_MODE=simulate');
    return tx(async (c) => {
      const st = await stediSettings(c);
      const rows = (await c.query("SELECT * FROM claims WHERE status='Accepted' ORDER BY payer FOR UPDATE")).rows;
      if (!rows.length) throw new HttpError(409, 'No accepted claims are waiting for payment');
      const byPayer = new Map<string, any[]>(); rows.forEach((r) => byPayer.set(r.payer, [...(byPayer.get(r.payer) ?? []), r]));
      let eras = 0;
      for (const [payer, cls] of byPayer) {
        const lines: any[] = [];
        for (const cl of cls) { const a = simulateAdjudication(claimOut(cl), await lastElig(c, cl.patient_id)); lines.push({ pcn: pcnFor(cl.id), charge: a.charge, paid: a.paid, pt: a.pt, allowed: a.allowed, adj: a.adj, status: a.status === 'Denied' ? 'Denied' : 'Processed' }); }
        const trace = 'SIM' + Date.now().toString().slice(-9) + eras;
        await storeEra(c, 'sim_835_' + randomUUID(), { payer, trace, total: r2(lines.reduce((s, l) => s + l.paid, 0)), lines }, null, true, st.autoPost, req.actor); eras++;
      }
      return { eras, claims: rows.length };
    });
  });

  /* ERAs (each line resolved to its claim, patient and date of service by the patient control number) */
  app.get('/api/billing/eras', billers, async () => {
    const eras = (await pool.query('SELECT id, transaction_id, payer, trace, date, total, lines, simulated, posted, posted_at FROM eras ORDER BY created_at DESC LIMIT 200')).rows;
    const pcns = [...new Set(eras.flatMap((e) => e.lines.map((l: any) => String(l.pcn).toUpperCase())))];
    const cl = pcns.length ? (await pool.query(`SELECT 'P' || upper(substr(replace(c.id::text,'-',''),1,19)) pcn, c.id, c.patient_id, c.cpt, n.date dos, p.first_name, p.last_name FROM claims c JOIN notes n ON n.id=c.note_id JOIN patients p ON p.id=c.patient_id
      WHERE 'P' || upper(substr(replace(c.id::text,'-',''),1,19)) = ANY($1)`, [pcns])).rows : [];
    const m = new Map(cl.map((x) => [x.pcn, x]));
    return eras.map((e) => ({ ...e, total: Number(e.total), lines: e.lines.map((l: any) => { const x = m.get(String(l.pcn).toUpperCase()); return { ...l, claimId: x?.id, pid: x?.patient_id, patient: x ? `${x.first_name} ${x.last_name}` : 'Unmatched', dos: x?.dos, cpt: x?.cpt ?? [] }; }) }));
  });
  app.get('/api/billing/balances', billers, async () =>
    (await pool.query(`SELECT p.id, p.first_name, p.last_name, p.mrn, p.payer, sum(l.amount) bal FROM ledger l JOIN patients p ON p.id=l.patient_id GROUP BY p.id HAVING sum(l.amount) <> 0 ORDER BY sum(l.amount) DESC`)).rows
      .map((r) => ({ id: r.id, name: `${r.first_name} ${r.last_name}`, mrn: r.mrn, payer: r.payer, bal: Number(r.bal) })));
  app.post('/api/eras/:id/post', billing, async (req) => {
    const { id } = Id.parse(req.params);
    return tx((c) => postEra(c, id, req.actor));
  });

  /* patient payments and adjustments */
  app.post('/api/patients/:pid/payments', billing, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ kind: z.enum(['payment', 'adjustment']).default('payment'), amount: z.number().positive().max(100000), method: z.enum(['Card', 'Cash', 'Check', 'HSA/FSA', 'Write-off', 'Refund', 'Other']).default('Card'), ref: txt(80), date: ymd.default(today()) }).parse(req.body);
    return tx(async (c) => {
      await lockPatient(c, pid);
      const amount = b.method === 'Refund' ? r2(b.amount) : -r2(b.amount);
      const r = await c.query('INSERT INTO ledger(patient_id,kind,amount,method,ref,date,by_user) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id', [pid, b.kind, amount, b.method, b.ref, b.date, req.user!.id]);
      await audit(c, req.actor, b.kind === 'payment' ? 'Patient payment posted' : 'Balance adjusted', `${b.method} ${money(b.amount)}${b.ref ? ' · ' + b.ref : ''}`, pid);
      return { id: r.rows[0].id };
    });
  });

  /* Stedi webhook: "transaction processed" events for inbound 277CA and 835 */
  app.post('/api/stedi/webhook', { config: { rateLimit: { max: 300, timeWindow: '1 minute' } } }, async (req, reply) => {
    const secret = cfg.STEDI_WEBHOOK_SECRET;
    const got = String(req.headers['x-velox-webhook-secret'] ?? req.headers.authorization ?? '').replace(/^(Bearer|Key)\s+/i, '');
    if (!secret || !got || !safeEq(got, secret)) return reply.code(401).send({ error: 'unauthorized' });
    const { transactionId, type } = eventInfo(req.body);
    if (!transactionId) return { ok: true, ignored: true };
    try { const n = await processTransaction(transactionId, type ?? '', req.log); return { ok: true, processed: n }; }
    catch (e: any) { req.log.error({ err: e.message, transactionId }, 'stedi webhook processing failed'); return reply.code(500).send({ error: 'processing failed; Stedi will retry' }); }
  });

  /* Catch-up: poll Stedi for inbound transactions missed while the webhook was down */
  app.post('/api/billing/poll', billing, async (req) => {
    if (simulated()) return { found: 0, processed: 0, simulated: true };
    const last = await getSetting<{ at: string }>(pool, 'stedi_poll', { at: new Date(Date.now() - 7 * 864e5).toISOString() });
    const started = new Date().toISOString();
    const list = await pollTransactions(last.at);
    let processed = 0; const failed: string[] = [];
    for (const t of list) { try { processed += await processTransaction(t.transactionId, t.type, req.log); } catch { failed.push(t.transactionId); } }
    await tx(async (c) => { if (!failed.length) await putSetting(c, 'stedi_poll', { at: started }); await audit(c, req.actor, 'Clearinghouse polled', `${list.length} transaction(s), ${processed} applied${failed.length ? `, ${failed.length} failed` : ''}`); });
    return { found: list.length, processed, failed: failed.length };
  });

  /* clearinghouse settings */
  app.get('/api/admin/stedi', { preHandler: requireAdmin }, async () => ({ ...(await stediSettings(pool)), mode: cfg.STEDI_MODE, keySet: !!cfg.STEDI_API_KEY, webhookSet: !!cfg.STEDI_WEBHOOK_SECRET, webhookUrl: `${cfg.APP_ORIGIN}/api/stedi/webhook`, payerList: PAYERS.filter((p) => p !== 'Self-pay'), enr: ENR, feeCodes: Object.keys(FEES) }));
  app.put('/api/admin/stedi', { preHandler: requireAdmin }, async (req) => {
    const Enr = z.enum(ENR as [string, ...string[]]);
    const b = z.object({
      name: z.string().trim().min(1).max(120), npi: z.string().regex(/^(\d{10})?$/, 'NPI is 10 digits'), taxonomy: z.string().regex(/^[0-9A-Z]{10}$|^$/, 'Taxonomy code is 10 characters'),
      ein: z.string().regex(/^\d{2}-?\d{7}$/, 'EIN is 9 digits'), phone: z.string().regex(/^\d{10}$/, 'Phone: 10 digits'),
      addr: z.object({ line1: z.string().trim().min(1).max(120), city: z.string().trim().min(1).max(60), state: z.string().regex(/^[A-Z]{2}$/), zip: z.string().regex(/^\d{5}(\d{4})?$/) }),
      autoPost: z.boolean(), payers: z.record(z.string(), z.object({ id: z.string().trim().max(20).regex(/^[\w-]*$/), claims: Enr, era: Enr })),
      fees: z.record(z.string(), z.number().min(0).max(5000)),
    }).parse(req.body);
    const payers = Object.fromEntries(Object.entries(b.payers).filter(([k]) => PAYERS.includes(k)));
    const fees = Object.fromEntries(Object.entries(b.fees).filter(([k]) => k in FEES));
    return tx(async (c) => { await putSetting(c, 'stedi', { ...DEFAULT_STEDI, ...b, payers, fees }); await audit(c, req.actor, 'Clearinghouse settings updated'); return stediSettings(c); });
  });
}

