import { cfg } from './config.js';
import type { Db } from './db.js';
import { HttpError } from './db.js';
import type { User } from './auth.js';
import { today, medSchedule, missingForms, monitoring, since, addDays } from '../../shared/psych.js';

/** What each role may see. Enforced here so every route that returns chart data applies the same rules. */
export const can = {
  clinical: (u?: User) => !!u && ['MD', 'NP', 'THER'].includes(u.role),
  prescribe: (u?: User) => !!u && ['MD', 'NP'].includes(u.role),
  schedule: (u?: User) => !!u && ['MD', 'NP', 'THER', 'FRONT'].includes(u.role),
  billing: (u?: User) => !!u && ['BILL', 'FRONT', 'MD', 'NP'].includes(u.role),
  signedNotes: (u?: User) => !!u && ['MD', 'NP', 'THER', 'BILL'].includes(u.role),
};

export const patientOut = (p: any, extra: Record<string, unknown> = {}) => ({
  id: p.id, mrn: p.mrn, first: p.first_name, last: p.last_name, dob: p.dob, sex: p.sex, pron: p.pronouns, phone: p.phone, email: p.email,
  addr: p.addr, addrParts: p.addr_parts ?? null, source: p.source ?? null, ext: p.ext ?? null, lang: p.lang, payer: p.payer, member: p.member, allergy: p.allergy, prescriber: p.prescriber, therapist: p.therapist,
  risk: p.risk, part2: p.part2, status: p.status, version: p.version, isDemo: p.is_demo, cardFront: p.card_front, cardBack: p.card_back, ...extra,
});

export async function consentsOf(c: Db, pid: string) {
  const r = await c.query("SELECT key, (max(at) AT TIME ZONE $2)::date AS d FROM forms WHERE patient_id = $1 AND status = 'Signed' GROUP BY key", [pid, cfg.CLINIC_TZ]);
  return Object.fromEntries(r.rows.map((x) => [x.key, x.d]));
}
export async function balanceOf(c: Db, pid: string) {
  return Number((await c.query('SELECT coalesce(sum(amount),0) b FROM ledger WHERE patient_id = $1', [pid])).rows[0].b);
}
export async function lastElig(c: Db, pid: string) {
  const r = await c.query('SELECT status, summary, dos, at, payer_id, simulated FROM eligibility_checks WHERE patient_id = $1 ORDER BY at DESC LIMIT 1', [pid]);
  const x = r.rows[0]; return x ? { ...x.summary, status: x.status, dos: x.dos, date: new Date(x.at).toISOString().slice(0, 10), payerId: x.payer_id, simulated: x.simulated } : null;
}
export async function activeMeds(c: Db, pid: string) {
  return (await c.query("SELECT id, name, strength, directions, prescriber, start_date FROM patient_medications WHERE patient_id = $1 AND status = 'active' ORDER BY lower(name)", [pid])).rows
    .map((m) => ({ id: m.id, name: m.name, strength: m.strength, directions: m.directions, schedule: medSchedule(m.name), prescriber: m.prescriber, start: m.start_date }));
}
export async function activeDx(c: Db, pid: string) {
  return (await c.query('SELECT id, code FROM diagnoses WHERE patient_id = $1 AND resolved_at IS NULL ORDER BY rank, added_at', [pid])).rows;
}

export const noteOut = (n: any, u: User | undefined, psy?: { author: string; text: string } | null) => ({
  id: n.id, pid: n.patient_id, apptId: n.appt_id, type: n.type, date: n.date, prov: n.prov, status: n.status, version: n.version,
  cpt: n.cpt, signedBy: n.signed_by, signedAt: n.signed_at, text: n.note_text, sha256: n.note_sha256,
  data: n.status === 'signed' && u?.role === 'BILL' ? { dx: n.data.dx, mode: n.data.mode } : n.data,
  // Psychotherapy notes: the author sees the text; others only learn that they exist.
  psy: psy ? (u && psy.author === u.id ? { mine: true, text: psy.text } : { mine: false, exists: !!psy.text }) : null,
});

/** Full chart, filtered by role. */
export async function loadChart(c: Db, pid: string, u: User) {
  const pr = await c.query('SELECT * FROM patients WHERE id = $1', [pid]);
  if (!pr.rowCount) throw new HttpError(404, 'Patient not found');
  const p = pr.rows[0];
  const clinical = can.clinical(u);
  const [consents, bal, elig, meds, dx, appts, portal] = await Promise.all([
    consentsOf(c, pid), balanceOf(c, pid), lastElig(c, pid), activeMeds(c, pid), activeDx(c, pid),
    c.query('SELECT * FROM appointments WHERE patient_id = $1 ORDER BY date DESC, time DESC LIMIT 60', [pid]),
    c.query('SELECT status, email, code_expires, last_login_at, locked_until FROM portal_accounts WHERE patient_id = $1', [pid]),
  ]);
  const out: any = {
    patient: patientOut(p, { consents, bal, elig }),
    meds: clinical || can.billing(u) ? meds : [],
    dx: dx.map((d: any) => ({ id: d.id, code: d.code })),
    appts: appts.rows.map(apptOut),
    portal: portal.rows[0] ? { status: portal.rows[0].status, email: portal.rows[0].email, codeExpires: portal.rows[0].code_expires, lastLogin: portal.rows[0].last_login_at, locked: !!(portal.rows[0].locked_until && new Date(portal.rows[0].locked_until) > new Date()) } : null,
    documents: (await c.query("SELECT id, title, category, to_char(doc_date,'YYYY-MM-DD') doc_date, content_type, size, created_at FROM files WHERE patient_id = $1 AND kind = 'document' ORDER BY created_at DESC", [pid])).rows.map((r: any) => ({ id: r.id, title: r.title ?? '', category: r.category ?? '', docDate: r.doc_date, type: r.content_type, size: r.size, at: r.created_at })),
    formRequests: (await c.query("SELECT id, form, note, by_name, at FROM form_requests WHERE patient_id = $1 AND done_at IS NULL AND cancelled_at IS NULL ORDER BY at", [pid])).rows.map((r: any) => ({ id: r.id, form: r.form, note: r.note, byName: r.by_name, at: r.at })),
    forms: (await c.query('SELECT id, form, key, data, signer, via, status, at, by_name, ended_at, ended_by, sig_file, cosign, cosign_sig_file, cosign_at FROM forms WHERE patient_id = $1 ORDER BY at DESC', [pid])).rows.map(formOut),
  };
  if (clinical) {
    const [labs, assess, notes, psy, add, plan] = await Promise.all([
      c.query('SELECT id, test, value, date FROM labs WHERE patient_id = $1 ORDER BY date', [pid]),
      c.query('SELECT id, type, date, score, band, lvl, via, by_name FROM assessments WHERE patient_id = $1 ORDER BY date, created_at', [pid]),
      c.query('SELECT * FROM notes WHERE patient_id = $1 ORDER BY date DESC, created_at DESC', [pid]),
      c.query('SELECT pn.note_id, pn.author, pn.text FROM psychotherapy_notes pn JOIN notes n ON n.id = pn.note_id WHERE n.patient_id = $1', [pid]),
      c.query('SELECT a.note_id, a.at, a.by_name, a.text FROM addenda a JOIN notes n ON n.id = a.note_id WHERE n.patient_id = $1 ORDER BY a.at', [pid]),
      c.query('SELECT * FROM treatment_plans WHERE patient_id = $1', [pid]),
    ]);
    const psyBy = new Map(psy.rows.map((x) => [x.note_id, x]));
    out.labs = labs.rows; out.assess = assess.rows.map((a) => ({ ...a, s: a.score }));
    out.notes = notes.rows.map((n) => ({ ...noteOut(n, u, psyBy.get(n.id)), addenda: add.rows.filter((a) => a.note_id === n.id).map((a) => ({ at: a.at, by: a.by_name, text: a.text })) }));
    out.plan = plan.rows[0] ? { start: plan.rows[0].start, review: plan.rows[0].review, problems: plan.rows[0].problems, sig: plan.rows[0].sig } : null;
    out.msgs = (await c.query('SELECT id, sender, by_name, text, at, read_at FROM portal_messages WHERE patient_id = $1 ORDER BY at', [pid])).rows;
  } else {
    out.labs = []; out.assess = []; out.plan = null; out.msgs = [];
    out.notes = can.signedNotes(u) ? (await c.query("SELECT * FROM notes WHERE patient_id = $1 AND status = 'signed' ORDER BY date DESC", [pid])).rows.map((n) => ({ ...noteOut(n, u, null), addenda: [] })) : [];
    if (u.role === 'FRONT') out.msgs = (await c.query('SELECT id, sender, by_name, text, at, read_at FROM portal_messages WHERE patient_id = $1 ORDER BY at', [pid])).rows;
  }
  if (can.billing(u)) out.claims = (await c.query('SELECT * FROM claims WHERE patient_id = $1 ORDER BY created_at DESC', [pid])).rows.map(claimOut);
  else out.claims = [];
  return out;
}

export const apptOut = (a: any) => ({ id: a.id, pid: a.patient_id, date: a.date, time: a.time, dur: a.dur, type: a.type, mode: a.mode, prov: a.prov, status: a.status, source: a.source, reason: a.reason });
export const formOut = (f: any) => ({ id: f.id, form: f.form, key: f.key, data: f.data, signer: f.signer, via: f.via, status: f.status, at: f.at, byName: f.by_name, endedAt: f.ended_at, endedBy: f.ended_by, sigFile: f.sig_file, cosign: f.cosign ?? null, cosignFile: f.cosign_sig_file ?? null, cosignAt: f.cosign_at ?? null });
export const claimOut = (x: any) => ({ id: x.id, noteId: x.note_id, pid: x.patient_id, payer: x.payer, member: x.member, pos: x.pos, mod: x.modifier, cpt: x.cpt, dx: x.dx, charge: Number(x.charge), status: x.status,
  stedi: x.stedi, ack: x.ack, denial: x.denial, allowed: x.allowed == null ? null : Number(x.allowed), paid: x.paid == null ? null : Number(x.paid), pt: x.pt == null ? null : Number(x.pt), adj: x.adj, eraId: x.era_id, createdAt: x.created_at });

export const todayStr = () => today();

/** Per-patient flags for lists (schedule, dashboard): missing required forms, screenings due, monitoring overdue, latest eligibility. */
export async function patientFlags(c: Db, pids: string[]) {
  const ids = [...new Set(pids)];
  const out = new Map<string, { missing: string[]; phqDue: boolean; aimsDue: boolean; overdue: { test: string; med: string; st: string }[]; elig: any }>();
  if (!ids.length) return out;
  const [ps, forms, appts, meds, as, labs, el] = await Promise.all([
    c.query('SELECT id, dob, part2 FROM patients WHERE id = ANY($1)', [ids]),
    c.query("SELECT patient_id, key, (max(at) AT TIME ZONE $2)::date d FROM forms WHERE patient_id = ANY($1) AND status = 'Signed' GROUP BY 1, 2", [ids, cfg.CLINIC_TZ]),
    c.query("SELECT patient_id, mode, date, status FROM appointments WHERE patient_id = ANY($1) AND date >= $2", [ids, addDays(-90)]),
    c.query("SELECT patient_id, name FROM patient_medications WHERE patient_id = ANY($1) AND status = 'active'", [ids]),
    c.query('SELECT patient_id, type, date FROM assessments WHERE patient_id = ANY($1)', [ids]),
    c.query('SELECT patient_id, test, date FROM labs WHERE patient_id = ANY($1)', [ids]),
    c.query('SELECT DISTINCT ON (patient_id) patient_id, status, summary, at FROM eligibility_checks WHERE patient_id = ANY($1) ORDER BY patient_id, at DESC', [ids]),
  ]);
  const by = <T extends { patient_id: string }>(rows: T[]) => { const m = new Map<string, T[]>(); for (const r of rows) m.set(r.patient_id, [...(m.get(r.patient_id) ?? []), r]); return m; };
  const F = by(forms.rows), A = by(appts.rows), M = by(meds.rows), S = by(as.rows), L = by(labs.rows), E = new Map(el.rows.map((r) => [r.patient_id, r]));
  for (const p of ps.rows) {
    const consents = Object.fromEntries((F.get(p.id) ?? []).map((f) => [f.key, f.d]));
    const meds = M.get(p.id) ?? [], assess = S.get(p.id) ?? [];
    const lastPhq = assess.filter((a) => a.type === 'PHQ9').map((a) => a.date).sort().pop();
    const mon = monitoring(meds, L.get(p.id) ?? [], assess);
    const e = E.get(p.id);
    out.set(p.id, {
      missing: missingForms({ ...p, consents }, { appts: A.get(p.id) ?? [], meds }),
      phqDue: !lastPhq || since(lastPhq) > 30,
      aimsDue: mon.some((m: any) => m.test === 'AIMS' && m.st !== 'Current'),
      overdue: mon.filter((m: any) => m.st === 'Overdue' || m.st === 'Never done').map((m: any) => ({ test: m.test, med: m.med, st: m.st })),
      elig: e ? { ...e.summary, status: e.status, date: new Date(e.at).toISOString().slice(0, 10) } : null,
    });
  }
  return out;
}
