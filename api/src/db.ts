import pg from 'pg';
import { cfg } from './config.js';

// Return DATE columns as 'YYYY-MM-DD' strings, never JS Dates (avoids time zone drift).
pg.types.setTypeParser(1082, (v: string) => v);
// bigint ids as numbers (audit ids stay far below 2^53)
pg.types.setTypeParser(20, (v: string) => Number(v));

export const pool = new pg.Pool({
  connectionString: cfg.DATABASE_URL,
  ssl: cfg.DATABASE_SSL === 'require' ? { rejectUnauthorized: true } : undefined,
  max: 10,
  idleTimeoutMillis: 30_000,
});

export type Db = pg.PoolClient | pg.Pool;

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const r = await fn(c);
    await c.query('COMMIT');
    return r;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

export class HttpError extends Error {
  constructor(public status: number, message: string, public extra?: Record<string, unknown>) { super(message); }
}

/** Optimistic concurrency: every change to a chart bumps patients.version. A stale version means someone else saved first. */
export async function bumpPatient(c: pg.PoolClient, pid: string, version: number | undefined) {
  if (version == null) throw new HttpError(400, 'version is required');
  const r = await c.query('UPDATE patients SET version = version + 1, updated_at = now() WHERE id = $1 AND version = $2 RETURNING version', [pid, version]);
  if (!r.rowCount) {
    const e = await c.query('SELECT 1 FROM patients WHERE id = $1', [pid]);
    if (!e.rowCount) throw new HttpError(404, 'Patient not found');
    throw new HttpError(409, 'This chart was changed by someone else. It has been reloaded; please re-apply your change.');
  }
}
