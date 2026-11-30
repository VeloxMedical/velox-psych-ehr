import { createHash } from 'node:crypto';
import type pg from 'pg';
import { pool } from './db.js';

export type Actor = { id: string | null; name: string; role: string; ip?: string; ua?: string };

const GENESIS = '0'.repeat(64);
const digest = (prev: string, ts: string, userId: string | null, action: string, detail: string, pid: string | null) =>
  createHash('sha256').update([prev, ts, userId ?? '', action, detail, pid ?? ''].join('|')).digest('hex');

/**
 * Append to the hash-chained audit log. Must run inside a transaction: the advisory lock
 * serialises writers so every row links to the one before it.
 */
export async function audit(c: pg.PoolClient, a: Actor, action: string, detail = '', patientId: string | null = null) {
  await c.query('SELECT pg_advisory_xact_lock(727002)');
  const last = await c.query('SELECT hash FROM audit_log ORDER BY id DESC LIMIT 1');
  const prev = last.rows[0]?.hash ?? GENESIS;
  const ts = new Date().toISOString();
  const hash = digest(prev, ts, a.id, action, detail, patientId);
  await c.query(
    'INSERT INTO audit_log(ts,user_id,user_name,role,action,detail,patient_id,ip,ua,prev_hash,hash) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)',
    [ts, a.id, a.name, a.role, action, detail.slice(0, 2000), patientId, a.ip ?? '', (a.ua ?? '').slice(0, 300), prev, hash],
  );
}

/** Recompute the chain. Returns the first broken row id, or null if intact. */
export async function verifyChain(): Promise<{ ok: boolean; rows: number; brokenAt: number | null }> {
  const r = await pool.query('SELECT id, ts, user_id, action, detail, patient_id, prev_hash, hash FROM audit_log ORDER BY id');
  let prev = GENESIS;
  for (const x of r.rows) {
    const h = digest(prev, new Date(x.ts).toISOString(), x.user_id, x.action, x.detail, x.patient_id);
    if (x.prev_hash !== prev || x.hash !== h) return { ok: false, rows: r.rowCount ?? 0, brokenAt: x.id };
    prev = x.hash;
  }
  return { ok: true, rows: r.rowCount ?? 0, brokenAt: null };
}
