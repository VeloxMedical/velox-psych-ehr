import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createHash, randomInt } from 'node:crypto';
import { pool, tx, HttpError, bumpPatient } from '../db.js';
import { audit } from '../audit.js';
import { requireRole, requireUser, requireAdmin } from '../auth.js';
import { analyze, SOURCE } from '../tnimport.js';
import { loadChart, can, balanceOf } from '../chart.js';
import { saveDataUrl, readFileById } from '../storage.js';
import { startLists } from '../meds.js';
import { PAYERS, LANGS, addDays, today, DOC_CATS, composeAddr } from '../../../shared/psych.js';
import { ymd, txt, uuid, Pid, Id, lockPatient, label, AddrParts } from './common.js';

const STAFF = ['MD', 'NP', 'THER', 'FRONT', 'BILL'] as const;
const EDITORS = ['MD', 'NP', 'THER', 'FRONT'] as const;

const Demo = z.object({
  first: z.string().trim().min(1, 'First name is required').max(60), last: z.string().trim().min(1, 'Last name is required').max(60),
  dob: ymd.refine((d) => d <= today() && d >= '1900-01-01', 'Date of birth is not valid'), sex: z.enum(['Female', 'Male', 'Other', 'Unknown']).default('Unknown'),
  pron: txt(30), phone: z.string().trim().max(20).regex(/^[\d\s()+.-]*$/, 'Phone number has invalid characters').default(''), email: z.union([z.literal(''), z.string().trim().email().max(120)]).default(''),
  addr: txt(200), addrParts: AddrParts.nullable().optional(), lang: z.string().trim().max(40).default('English'), payer: z.string().trim().max(80).default('Self-pay'), member: z.string().trim().max(40).regex(/^[\w-]*$/, 'Member ID: letters, digits and dashes only').default(''),
  allergy: txt(300), meds: txt(2000), prescriber: uuid.nullable().default(null), therapist: uuid.nullable().default(null), part2: z.boolean().default(false),
});
const RO_PAYERS = new Set(PAYERS);

async function checkClinicians(c: any, b: { prescriber: string | null; therapist: string | null }) {
  if (b.prescriber) { const r = await c.query("SELECT 1 FROM users WHERE id=$1 AND active AND role IN ('MD','NP')", [b.prescriber]); if (!r.rowCount) throw new HttpError(400, 'Prescriber must be an active MD or NP'); }
  if (b.therapist) { const r = await c.query("SELECT 1 FROM users WHERE id=$1 AND active AND role IN ('THER','MD','NP')", [b.therapist]); if (!r.rowCount) throw new HttpError(400, 'Therapist must be an active clinician'); }
}
const portalCode = () => Array.from({ length: 8 }, () => 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'[randomInt(31)]).join('');
export const codeHash = (code: string) => createHash('sha256').update('velox-portal|' + code.toUpperCase().replace(/[^A-Z0-9]/g, '')).digest('hex');

export async function patientRoutes(app: FastifyInstance) {
  const staff = { preHandler: requireRole(...STAFF) };
  const editors = { preHandler: requireRole(...EDITORS) };

  app.get('/api/patients', staff, async (req) => {
    const q = z.object({ q: txt(80), status: z.enum(['Active', 'Inactive', 'All']).default('Active') }).parse(req.query);
    const like = `%${q.q.toLowerCase()}%`;
    const r = await pool.query(
      `SELECT p.id, p.mrn, p.first_name, p.last_name, p.dob, p.phone, p.payer, p.risk, p.status, p.part2, p.prescriber, p.therapist, p.is_demo,
              (SELECT min(a.date || ' ' || a.time) FROM appointments a WHERE a.patient_id = p.id AND a.date >= $3 AND a.status NOT IN ('Cancelled','No-show','Completed')) next_appt,
              (SELECT coalesce(sum(amount),0) FROM ledger l WHERE l.patient_id = p.id) bal
         FROM patients p
        WHERE ($1 = 'All' OR p.status = $1)
          AND ($2 = '%%' OR lower(p.first_name || ' ' || p.last_name) LIKE $2 OR lower(p.last_name || ', ' || p.first_name) LIKE $2 OR lower(p.mrn) LIKE $2 OR p.phone LIKE $2 OR (length(regexp_replace($4,'\D','','g')) >= 4 AND regexp_replace(p.phone,'\D','','g') LIKE '%' || regexp_replace($4,'\D','','g') || '%') OR to_char(p.dob,'YYYY-MM-DD') = $4)
        ORDER BY lower(p.last_name), lower(p.first_name) LIMIT 300`, [q.status, like, today(), q.q]);
    return r.rows.map((p) => ({ id: p.id, mrn: p.mrn, first: p.first_name, last: p.last_name, dob: p.dob, phone: p.phone, payer: p.payer, risk: p.risk, status: p.status, part2: p.part2, prescriber: p.prescriber, therapist: p.therapist, isDemo: p.is_demo, nextAppt: p.next_appt, bal: Number(p.bal) }));
  });

  app.post('/api/patients', editors, async (req) => {
    const b = Demo.parse(req.body);
    if (!RO_PAYERS.has(b.payer)) throw new HttpError(400, 'Choose a payer from the list');
    if (b.payer !== 'Self-pay' && !b.member) throw new HttpError(400, 'Member ID is required for insured patients');
    return tx(async (c) => {
      await checkClinicians(c, b);
      const dup = await c.query('SELECT mrn FROM patients WHERE lower(first_name)=lower($1) AND lower(last_name)=lower($2) AND dob=$3', [b.first, b.last, b.dob]);
      if (dup.rowCount && !(req.body as any).confirmDuplicate) throw new HttpError(409, `A patient with this name and date of birth already exists (MRN ${dup.rows[0].mrn}).`, { duplicate: dup.rows[0].mrn });
      const mrn = 'VPM-' + (await c.query("SELECT nextval('mrn_seq') n")).rows[0].n;
      const r = await c.query(
        `INSERT INTO patients(mrn,first_name,last_name,dob,sex,pronouns,phone,email,addr,lang,payer,member,allergy,prescriber,therapist,part2,created_by,med_list,addr_parts)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,true,$18) RETURNING *`,
        [mrn, b.first, b.last, b.dob, b.sex, b.pron, b.phone, b.email, b.addrParts ? composeAddr(b.addrParts) : b.addr, LANGS.includes(b.lang) ? b.lang : 'Other', b.payer, b.member, '', b.prescriber, b.therapist, b.part2, req.user!.id, b.addrParts ?? null]);
      const p = r.rows[0];
      await startLists(c, p.id, b.allergy, b.meds, 'admission', req.user!.id);
      await audit(c, req.actor, 'Patient registered', label(p), p.id);
      const after = (await c.query('SELECT allergy FROM patients WHERE id=$1', [p.id])).rows[0];
      return { id: p.id, mrn, medList: true, allergy: after.allergy };
    });
  });

  app.get('/api/patients/:pid', staff, async (req) => {
    const { pid } = Pid.parse(req.params);
    const chart = await loadChart(pool, pid, req.user!);
    // Reloads right after the user's own change are not new chart opens.
    if ((req.query as any)?.refresh !== '1') await tx((c) => audit(c, req.actor, 'Chart opened', '', pid));
    return chart;
  });

  app.put('/api/patients/:pid', editors, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = Demo.omit({ allergy: true, meds: true }).extend({ version: z.number().int(), status: z.enum(['Active', 'Inactive']).default('Active') }).parse(req.body);
    if (!RO_PAYERS.has(b.payer)) throw new HttpError(400, 'Choose a payer from the list');
    if (b.payer !== 'Self-pay' && !b.member) throw new HttpError(400, 'Member ID is required for insured patients');
    return tx(async (c) => {
      const old = await lockPatient(c, pid);
      await checkClinicians(c, b);
      if (old.part2 && !b.part2 && !can.clinical(req.user)) throw new HttpError(403, 'Only clinicians can remove the 42 CFR Part 2 flag');
      await bumpPatient(c, pid, b.version);
      await c.query(`UPDATE patients SET first_name=$2,last_name=$3,dob=$4,sex=$5,pronouns=$6,phone=$7,email=$8,addr=$9,lang=$10,payer=$11,member=$12,prescriber=$13,therapist=$14,part2=$15,status=$16,addr_parts=$17 WHERE id=$1`,
        [pid, b.first, b.last, b.dob, b.sex, b.pron, b.phone, b.email, b.addrParts ? composeAddr(b.addrParts) : b.addr, b.lang, b.payer, b.member, b.prescriber, b.therapist, b.part2, b.status, b.addrParts ?? null]);
      const changed = (['first_name', 'last_name', 'dob', 'payer', 'member', 'status', 'part2'] as const).filter((k) => String(old[k]) !== String(({ first_name: b.first, last_name: b.last, dob: b.dob, payer: b.payer, member: b.member, status: b.status, part2: b.part2 } as any)[k]));
      await audit(c, req.actor, 'Demographics updated', changed.length ? 'Changed: ' + changed.join(', ') : '', pid);
      return loadChart(c, pid, req.user!);
    });
  });

  /* TherapyNotes patient-list import (administrators): preview first, then import the rows chosen */
  const ImportFile = z.object({ fileName: z.string().trim().min(1).max(200).regex(/\.(xlsx|csv)$/i, 'Choose the .xlsx (or .csv) file exported from TherapyNotes'), dataUrl: z.string().max(11_500_000), status: z.enum(['Active', 'Inactive']).default('Active'), map: z.record(z.string().max(120), uuid).default({}) });
  const fileBuf = (dataUrl: string) => { const i = dataUrl.indexOf(','); const buf = Buffer.from(i >= 0 ? dataUrl.slice(i + 1) : dataUrl, 'base64'); if (!buf.length) throw new HttpError(400, 'The file is empty'); return buf; };
  const importLimits = { preHandler: requireAdmin, bodyLimit: 12 * 1024 * 1024, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  app.post('/api/admin/import/therapynotes/preview', importLimits, async (req) => {
    const b = ImportFile.parse(req.body);
    const { mapped: rows, clinicians, unknown } = await analyze(pool, fileBuf(b.dataUrl), b.fileName, b.map);
    await tx((c) => audit(c, req.actor, 'Patient import previewed', `${SOURCE} · ${rows.length} rows`, null));
    return { source: SOURCE, rows: rows.map((m) => ({ row: m.row, status: m.status, problems: m.problems, warnings: m.warnings, dupOf: m.dupOf ?? '', ...m.view })),
      unknownClinicians: unknown, clinicians: clinicians.map((u) => ({ id: u.id, name: u.name, role: u.role })), map: b.map };
  });
  app.post('/api/admin/import/therapynotes', importLimits, async (req) => {
    const b = ImportFile.extend({ rows: z.array(z.number().int().min(2)).min(1, 'Choose at least one patient to import').max(5000) }).parse(req.body);
    const want = new Set(b.rows);
    return tx(async (c) => {
      const mapped = (await analyze(c, fileBuf(b.dataUrl), b.fileName, b.map)).mapped.filter((m) => want.has(m.row));
      const bad = mapped.filter((m) => m.status === 'error');
      if (bad.length) throw new HttpError(400, `Row ${bad[0].row} can't be imported: ${bad[0].problems.join('; ')}`);
      const done: { row: number; id: string; mrn: string; name: string }[] = [];
      for (const m of mapped) {
        const d = m.data, mrn = 'VPM-' + (await c.query("SELECT nextval('mrn_seq') n")).rows[0].n;
        const r = await c.query(
          `INSERT INTO patients(mrn,first_name,last_name,dob,sex,pronouns,phone,email,addr,lang,payer,member,prescriber,therapist,status,created_by,med_list,addr_parts,source,ext)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,true,$17,$18,$19) RETURNING *`,
          [mrn, d.first, d.last, d.dob, d.sex, d.pron, d.phone, d.email, d.addr, d.lang, d.payer, d.member, d.prescriber, d.therapist, b.status, req.user!.id, d.addrParts, SOURCE, { ...d.ext, importedAt: new Date().toISOString() }]);
        const p = r.rows[0];
        await startLists(c, p.id, '', '', 'admission', req.user!.id);
        await audit(c, req.actor, 'Patient imported', `From ${SOURCE}`, p.id);
        done.push({ row: m.row, id: p.id, mrn, name: `${d.last}, ${d.first}` });
      }
      await audit(c, req.actor, 'Patients imported', `${SOURCE} · ${done.length} ${b.status.toLowerCase()} patients`, null);
      return { imported: done, skipped: want.size - done.length };
    });
  });

  /* insurance card images */
  app.post('/api/patients/:pid/card', editors, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ side: z.enum(['front', 'back']), dataUrl: z.string().max(6_000_000) }).parse(req.body);
    return tx(async (c) => {
      await lockPatient(c, pid);
      const id = await saveDataUrl(c, pid, 'card', b.dataUrl, req.user!.id);
      await c.query(`UPDATE patients SET card_${b.side === 'front' ? 'front' : 'back'} = $2, updated_at = now() WHERE id = $1`, [pid, id]);
      await audit(c, req.actor, 'Insurance card uploaded', b.side, pid);
      return { id };
    });
  });

  /** Scanned or outside documents: official court and FMLA forms completed on paper, outside records, signed paper copies. */
  app.post('/api/patients/:pid/documents', { ...editors, bodyLimit: 15 * 1024 * 1024 }, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ title: z.string().trim().min(2, 'Name the document').max(120), category: z.enum(DOC_CATS), docDate: ymd.or(z.literal('')).default(''), dataUrl: z.string().max(14_500_000) }).parse(req.body);
    return tx(async (c) => {
      await lockPatient(c, pid);
      const id = await saveDataUrl(c, pid, 'document', b.dataUrl, req.user!.id, { title: b.title, category: b.category, docDate: b.docDate });
      await audit(c, req.actor, 'Document uploaded', `${b.category} · ${b.title}`, pid);
      return { id };
    });
  });
  app.get('/api/files/:id', { preHandler: requireUser }, async (req, reply) => {
    const { id } = Id.parse(req.params);
    const meta = (await pool.query('SELECT kind FROM files WHERE id=$1', [id])).rows[0];
    if (!meta) throw new HttpError(404, 'File not found');
    if (meta.kind === 'document' && !can.clinical(req.user) && req.user!.role !== 'FRONT') throw new HttpError(403, 'Your role does not allow this file');
    const f = await readFileById(pool, id);
    await tx((c) => audit(c, req.actor, 'File viewed', meta.kind, f.patientId));
    reply.header('Content-Type', f.type).header('Content-Disposition', 'inline').header('X-Content-Type-Options', 'nosniff');
    return reply.send(f.body);
  });

  /* patient portal accounts (staff side) */
  app.post('/api/patients/:pid/portal/invite', editors, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ email: z.union([z.literal(''), z.string().trim().email().max(120)]).default('') }).parse(req.body ?? {});
    return tx(async (c) => {
      const p = await lockPatient(c, pid);
      const code = portalCode(), exp = addDays(14);
      const email = (b.email || p.email || '').toLowerCase() || null;
      if (email) { const d = await c.query('SELECT 1 FROM portal_accounts WHERE lower(email)=$1 AND patient_id<>$2', [email, pid]); if (d.rowCount) throw new HttpError(409, 'That email is already used by another portal account'); }
      await c.query(`INSERT INTO portal_accounts(patient_id,email,status,code_hash,code_expires,failed,locked_until,created_by) VALUES ($1,$2,'invited',$3,$4,0,NULL,$5)
        ON CONFLICT (patient_id) DO UPDATE SET email=coalesce(EXCLUDED.email, portal_accounts.email), status=CASE WHEN portal_accounts.status='active' THEN 'active' ELSE 'invited' END,
          code_hash=EXCLUDED.code_hash, code_expires=EXCLUDED.code_expires, failed=0, locked_until=NULL, epoch=portal_accounts.epoch+1`, [pid, email, codeHash(code), exp, req.user!.id]);
      await audit(c, req.actor, 'Portal invite created', `Code expires ${exp}`, pid);
      return { code, expires: exp, email };
    });
  });
  app.post('/api/patients/:pid/portal/disable', editors, async (req) => {
    const { pid } = Pid.parse(req.params);
    return tx(async (c) => {
      const r = await c.query("UPDATE portal_accounts SET status='disabled', code_hash=NULL, epoch=epoch+1 WHERE patient_id=$1", [pid]);
      if (!r.rowCount) throw new HttpError(404, 'No portal account');
      await audit(c, req.actor, 'Portal access disabled', '', pid); return { ok: true };
    });
  });
  app.post('/api/patients/:pid/portal/unlock', editors, async (req) => {
    const { pid } = Pid.parse(req.params);
    return tx(async (c) => {
      await c.query('UPDATE portal_accounts SET failed=0, locked_until=NULL WHERE patient_id=$1', [pid]);
      await audit(c, req.actor, 'Portal account unlocked', '', pid); return { ok: true };
    });
  });

  /* secure messages (staff side) */
  app.post('/api/patients/:pid/messages', { preHandler: requireRole('MD', 'NP', 'THER', 'FRONT') }, async (req) => {
    const { pid } = Pid.parse(req.params);
    const b = z.object({ text: z.string().trim().min(1, 'Type a message').max(2000) }).parse(req.body);
    return tx(async (c) => {
      await lockPatient(c, pid);
      const r = await c.query("INSERT INTO portal_messages(patient_id,sender,by_user,by_name,text) VALUES ($1,'staff',$2,$3,$4) RETURNING id, sender, by_name, text, at, read_at", [pid, req.user!.id, req.actor.name, b.text]);
      await c.query("UPDATE portal_messages SET read_at=now() WHERE patient_id=$1 AND sender='patient' AND read_at IS NULL", [pid]);
      await audit(c, req.actor, 'Portal message sent', '', pid);
      return r.rows[0];
    });
  });
  app.get('/api/patients/:pid/messages', { preHandler: requireRole('MD', 'NP', 'THER', 'FRONT') }, async (req) => {
    const { pid } = Pid.parse(req.params);
    return (await pool.query('SELECT id, sender, by_name, text, at, read_at FROM portal_messages WHERE patient_id=$1 ORDER BY at', [pid])).rows;
  });
  app.post('/api/patients/:pid/messages/read', { preHandler: requireRole('MD', 'NP', 'THER', 'FRONT') }, async (req) => {
    const { pid } = Pid.parse(req.params);
    await pool.query("UPDATE portal_messages SET read_at=now() WHERE patient_id=$1 AND sender='patient' AND read_at IS NULL", [pid]);
    return { ok: true };
  });

  app.get('/api/patients/:pid/balance', staff, async (req) => {
    const { pid } = Pid.parse(req.params);
    const [bal, rows] = await Promise.all([balanceOf(pool, pid), pool.query('SELECT id, kind, amount, claim_id, method, ref, date, created_at FROM ledger WHERE patient_id=$1 ORDER BY date, created_at', [pid])]);
    return { bal, rows: rows.rows.map((x) => ({ ...x, amount: Number(x.amount) })) };
  });
}
