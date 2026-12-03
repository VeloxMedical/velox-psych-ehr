import { z } from 'zod';
import type pg from 'pg';
import type { Db } from '../db.js';
import { HttpError } from '../db.js';
import { DEFAULT_PORTAL, PRACTICE, DEFAULT_TELE } from '../../../shared/psych.js';

export const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a full date (YYYY-MM-DD)');
export const hhmm = z.string().regex(/^[0-2]\d:[0-5]\d$/, 'Use a time like 09:30');
export const uuid = z.string().uuid();
export const txt = (n: number) => z.string().trim().max(n).default('');
export const Id = z.object({ id: uuid });
export const Pid = z.object({ pid: uuid });

export async function getSetting<T>(c: Db, key: string, dflt: T): Promise<T> {
  const r = await c.query('SELECT value FROM settings WHERE key = $1', [key]);
  const v = r.rows[0]?.value;
  return v && typeof v === 'object' && !Array.isArray(v) && dflt && typeof dflt === 'object' && !Array.isArray(dflt) ? { ...dflt, ...v } : (v ?? dflt);
}
export async function putSetting(c: pg.PoolClient, key: string, value: unknown) {
  await c.query('INSERT INTO settings(key,value) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value', [key, JSON.stringify(value)]);
}

export const DEFAULT_PRACTICE = { ...PRACTICE, rooms: true, transcriptKeep: false };
export const practice = (c: Db) => getSetting(c, 'practice', DEFAULT_PRACTICE);
export const portalSettings = (c: Db) => getSetting(c, 'portal', DEFAULT_PORTAL);
export const aiSettings = (c: Db) => getSetting(c, 'ai', { on: true, keep: false });
export const teleSettings = (c: Db) => getSetting(c, 'telehealth', DEFAULT_TELE);

export async function lockPatient(c: pg.PoolClient, pid: string) {
  const r = await c.query('SELECT * FROM patients WHERE id = $1 FOR UPDATE', [pid]);
  if (!r.rowCount) throw new HttpError(404, 'Patient not found');
  return r.rows[0];
}
export async function userName(c: Db, id: string | null | undefined) {
  if (!id) return '';
  const r = await c.query('SELECT name, cred FROM users WHERE id = $1', [id]);
  return r.rows[0] ? `${r.rows[0].name}${r.rows[0].cred ? ', ' + r.rows[0].cred : ''}` : '';
}
export const label = (p: { first_name: string; last_name: string; mrn: string }) => `${p.first_name} ${p.last_name} (${p.mrn})`;

/** Wall-clock time in the clinic time zone → epoch ms (for "at least N hours from now" booking rules). */
export function clinicTimeMs(date: string, time: string, tz: string) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(guess));
  const g = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'));
  return guess - (asUtc - guess);
}

/** Work-queue item for the inbox (high-risk follow-up, portal activity, billing exceptions). */
export async function addTask(c: pg.PoolClient, type: string, pid: string | null, text: string, data: Record<string, unknown> = {}, who = '') {
  await c.query('INSERT INTO tasks(type,patient_id,who,text,data) VALUES ($1,$2,$3,$4,$5)', [type, pid, who, text.slice(0, 500), data]);
}

/** Structured postal address from the address form (street, Apt/Suite/Unit, line 2 such as C/O, city, state, ZIP). */
export const AddrParts = z.object({
  line1: z.string().trim().max(120), unit: z.string().trim().max(30).default(''), line2: z.string().trim().max(120).default(''),
  city: z.string().trim().max(60), state: z.string().trim().toUpperCase().regex(/^([A-Z]{2})?$/, 'State: 2 letters'), zip: z.string().trim().regex(/^(\d{5}(-?\d{4})?)?$/, 'ZIP: 5 digits (or ZIP+4)'),
  verified: z.boolean().default(false),
});
