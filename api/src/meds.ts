/**
 * Allergies and the medication list. Charts admitted before the lists existed keep their free-text
 * allergy and medication notes until someone starts the lists from them; from then on the free-text
 * columns are a summary written from the lists (banner, printouts, claims never read them).
 */
import type pg from 'pg';
import type { Db } from './db.js';
import { chartAlerts } from '../../shared/drugs.js';

export const KINDS = ['drug', 'food', 'environment', 'other'] as const;
export const SEVERITIES = ['mild', 'moderate', 'severe', 'unknown'] as const;
const NKA_RE = /^\s*(nkda|nka|nkfa|none|no known( drug)? allergies|no allergies|denies)\.?\s*$/i;

/** Splits free text ("PCN - hives; sulfa, latex") into allergy entries. */
export function splitAllergies(text: string) {
  if (!text.trim() || NKA_RE.test(text)) return [];
  return text.split(/[;,\n]+/).map((s) => s.trim()).filter(Boolean).map((s) => {
    const m = /^(.+?)\s*(?:[-–:(]\s*|\s+causes?\s+)(.+?)\)?$/i.exec(s);
    return m ? { allergen: m[1].slice(0, 200), reaction: m[2].slice(0, 200) } : { allergen: s.slice(0, 200), reaction: '' };
  });
}
/** One medication per line (or per semicolon). */
export function splitMeds(text: string) {
  return text.split(/[;\n]+/).map((s) => s.replace(/^\s*[-•*\d.)]+\s+/, '').trim()).filter((s) => s.length > 1).map((s) => s.slice(0, 200));
}
export const isNka = (text: string) => NKA_RE.test(text);

export function allergySummary(rows: { allergen: string; reaction: string; severity: string; status: string }[], nka: boolean) {
  const act = rows.filter((r) => r.status === 'active');
  if (act.length) return act.map((r) => r.allergen + (r.reaction || r.severity !== 'unknown' ? ` (${[r.reaction, r.severity !== 'unknown' ? r.severity : ''].filter(Boolean).join(', ')})` : '')).join('; ').slice(0, 500);
  return nka ? 'NKDA' : 'Not recorded';
}
export function medsSummary(rows: { name: string; strength: string; directions: string; status: string }[]) {
  return rows.filter((r) => r.status === 'active').map((r) => [r.name, r.strength, r.directions].filter(Boolean).join(' ')).join('\n').slice(0, 4000);
}

/** Rewrites the summary columns from the lists. */
export async function refreshSummary(c: Db, pid: string) {
  const [a, m, p] = await Promise.all([
    c.query('SELECT allergen, reaction, severity, status FROM patient_allergies WHERE patient_id=$1 ORDER BY created_at', [pid]),
    c.query('SELECT name, strength, directions, status FROM patient_medications WHERE patient_id=$1 ORDER BY created_at', [pid]),
    c.query('SELECT nka FROM patients WHERE id=$1', [pid]),
  ]);
  await c.query('UPDATE patients SET allergy=$2, meds=$3, med_list=true WHERE id=$1', [pid, allergySummary(a.rows, p.rows[0]?.nka ?? false), medsSummary(m.rows)]);
}

/** Starts the lists from the free-text notes (at admission, or later for older charts). */
export async function startLists(c: pg.PoolClient, pid: string, allergyText: string, medsText: string, source: 'admission' | 'referral', userId: string | null) {
  const al = splitAllergies(allergyText);
  for (const a of al) await c.query("INSERT INTO patient_allergies(patient_id,allergen,reaction,kind,source,created_by,updated_by) VALUES ($1,$2,$3,'other',$4,$5,$5)", [pid, a.allergen, a.reaction, source, userId]);
  const md = splitMeds(medsText);
  for (const m of md) await c.query("INSERT INTO patient_medications(patient_id,name,source,created_by,updated_by) VALUES ($1,$2,$3,$4,$4)", [pid, m, source, userId]);
  if (isNka(allergyText)) await c.query('UPDATE patients SET nka=true WHERE id=$1', [pid]);
  await refreshSummary(c, pid);
  return { allergies: al.length, meds: md.length };
}

export async function loadMeds(db: Db, pid: string) {
  const [p, a, m, rx] = await Promise.all([
    db.query(`SELECT p.pharmacy_id, p.allergy, p.meds, p.nka, p.med_list, p.meds_reviewed_at, u.name reviewed_name, p.dosespot_patient_id, p.dosespot_synced_at
      FROM patients p LEFT JOIN users u ON u.id=p.meds_reviewed_by WHERE p.id=$1`, [pid]),
    db.query('SELECT a.*, u.name updated_name FROM patient_allergies a LEFT JOIN users u ON u.id=a.updated_by WHERE a.patient_id=$1 ORDER BY a.status, a.created_at', [pid]),
    db.query(`SELECT m.*, to_char(m.start_date,'YYYY-MM-DD') sd, to_char(m.end_date,'YYYY-MM-DD') ed, u.name updated_name FROM patient_medications m LEFT JOIN users u ON u.id=m.updated_by
      WHERE m.patient_id=$1 ORDER BY (m.status='active') DESC, lower(m.name)`, [pid]),
    db.query(`SELECT r.*, u.name pmp_name, pu.name prepared_name, vu.name voided_name, du.name delivered_name, ph.phone pharmacy_phone, (d.prescription_id IS NOT NULL) has_pdf FROM prescriptions r LEFT JOIN users u ON u.id=r.pmp_checked_by
      LEFT JOIN users pu ON pu.id=r.prepared_by LEFT JOIN users vu ON vu.id=r.voided_by LEFT JOIN users du ON du.id=r.delivered_by LEFT JOIN pharmacies ph ON ph.id=r.pharmacy_id LEFT JOIN prescription_pdfs d ON d.prescription_id=r.id
      WHERE r.patient_id=$1 ORDER BY coalesce(r.written_at, r.created_at) DESC LIMIT 200`, [pid]),
  ]);
  const P = p.rows[0];
  const allergies = a.rows.map((r) => ({ id: r.id, allergen: r.allergen, kind: r.kind, code: r.code, reaction: r.reaction, severity: r.severity, onset: r.onset, status: r.status, note: r.note, source: r.source, updatedBy: r.updated_name, updatedAt: r.updated_at }));
  const meds = m.rows.map((r) => ({ id: r.id, name: r.name, strength: r.strength, form: r.form, route: r.route, directions: r.directions, prn: r.prn, indication: r.indication, prescriber: r.prescriber, rxcui: r.rxcui,
      start: r.sd ?? '', end: r.ed ?? '', status: r.status, stopReason: r.stop_reason, schedule: r.schedule, note: r.note, source: r.source, prescriptionId: r.prescription_id, updatedBy: r.updated_name, updatedAt: r.updated_at }));
  return {
    alerts: chartAlerts(allergies, meds),
    medList: P.med_list, nka: P.nka, legacy: P.med_list ? null : { allergy: P.allergy, meds: P.meds },
    reviewed: P.meds_reviewed_at ? { at: P.meds_reviewed_at, by: P.reviewed_name } : null,
    dosespot: { patientId: P.dosespot_patient_id, syncedAt: P.dosespot_synced_at },
    allergies, meds,
    pharmacyId: P.pharmacy_id,
    prescriptions: rx.rows.map((r) => ({ id: r.id, channel: r.channel, dosespotId: r.dosespot_id ? Number(r.dosespot_id) : null, drug: r.drug, strength: r.strength, form: r.form, prescriberId: r.prescriber_id,
      fax: r.channel === 'fax' || r.channel === 'paper' ? { status: r.fax_status, error: r.fax_error, sentAt: r.fax_sent_at, tries: r.fax_tries, mode: r.fax_mode, to: r.pharmacy_fax, pharmacyPhone: r.pharmacy_phone, hasPdf: r.has_pdf,
        preparedBy: r.prepared_by && r.prepared_by !== r.prescriber_id ? r.prepared_name : '', signedAt: r.signed_at, voided: r.voided_at ? { at: r.voided_at, by: r.voided_name, reason: r.void_reason } : null, daw: r.daw, note: r.pharmacy_note, indication: r.indication, createdAt: r.created_at, printedAt: r.printed_at,
        delivered: r.fax_status === 'sent' && r.channel === 'paper' ? { how: r.delivered_how, note: r.delivered_note, by: r.delivered_name, at: r.fax_sent_at } : null } : null, directions: r.directions, quantity: r.quantity, unit: r.unit, refills: r.refills, daysSupply: r.days_supply,
      schedule: r.schedule, pharmacy: r.pharmacy, status: r.status, writtenAt: r.written_at, prescriber: r.prescriber_name,
      pmp: r.pmp_checked_at ? { at: r.pmp_checked_at, by: r.pmp_name, note: r.pmp_note } : null })),
  };
}
