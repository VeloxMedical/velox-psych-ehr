/**
 * Staging mode (APP_ENV=staging): /healthz reports the build and environment, and claims go to the
 * simulated clearinghouse (staging never sends claims to live payers). Set TEST_STAGING_DATABASE_URL to an EMPTY database. Skipped otherwise.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';

const url = process.env.TEST_STAGING_DATABASE_URL;
const d = url ? describe : describe.skip;
const ADMIN = '00000000-0000-4000-8000-0000000000c1';

d('staging mode', () => {
  let app: any, pool: any, cookie = '';
  const call = async (method: string, u: string, body?: any) => {
    const r = await app.inject({ method, url: u, headers: { cookie, 'x-requested-with': 'velox', 'content-type': 'application/json' }, payload: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
  };
  beforeAll(async () => {
    Object.assign(process.env, { NODE_ENV: 'test', APP_ENV: 'staging', APP_VERSION: '0123456789abcdef0123456789abcdef01234567', DATABASE_URL: url, SESSION_KEY: randomBytes(32).toString('base64'), AUTH_MODE: 'dev', STORAGE_DRIVER: 'local', LOCAL_FILE_DIR: '/tmp/velox-test-files-staging', LOG_LEVEL: 'warn', STEDI_MODE: 'simulate' });
    pool = (await import('../src/db.js')).pool;
    await (await import('../src/migrate.js')).migrate(() => {});
    await pool.query(`INSERT INTO users(id,name,cred,role,is_admin) VALUES ($1,'Stg Admin','','BILL',true) ON CONFLICT DO NOTHING`, [ADMIN]);
    app = await (await import('../src/server.js')).build();
    const r = await app.inject({ method: 'POST', url: '/auth/dev-login', headers: { 'x-requested-with': 'velox', 'content-type': 'application/json' }, payload: JSON.stringify({ id: ADMIN }) });
    cookie = String(r.headers['set-cookie']).split(';')[0];
  });
  afterAll(async () => { await app?.close(); await pool?.end(); });

  it('reports version and environment on /healthz', async () => {
    const r = await call('GET', '/healthz');
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true, version: '0123456789abcdef0123456789abcdef01234567', env: 'staging' });
  });

  it('uses the simulated clearinghouse', async () => {
    expect((await call('GET', '/api/me')).body.stedi.mode).toBe('simulate');
    // The simulated payer is available (nothing to pay yet), unlike production where it is refused.
    expect((await call('POST', '/api/billing/simulate-era', {})).status).toBe(409);
  });

  it('serves the staging banner script', async () => {
    const r = await app.inject({ method: 'GET', url: '/env-banner.js' });
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain('STAGING');
  });
});
