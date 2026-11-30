/**
 * Local sign-in, user administration and demo data against a real PostgreSQL database.
 * Set TEST_AUTH_DATABASE_URL to an EMPTY database, separate from TEST_DATABASE_URL. Skipped otherwise.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomBytes } from 'node:crypto';

const url = process.env.TEST_AUTH_DATABASE_URL;
const d = url ? describe : describe.skip;
const SETUP = 'setup-token-for-tests-0001';

d('local accounts, MFA and demo data', () => {
  let app: any, pool: any, L: typeof import('../src/localauth.js');
  let ip = 1;
  /** A cookie-jar client; each client uses its own IP so the sign-in rate limit doesn't interfere. */
  const client = () => {
    let cookie = ''; const addr = `10.0.0.${ip++}`;
    return async (method: string, path: string, body?: any) => {
      const r = await app.inject({ method, url: path, remoteAddress: addr, headers: { cookie, 'x-requested-with': 'velox', 'content-type': 'application/json' }, payload: body === undefined ? undefined : JSON.stringify(body) });
      const sc = r.headers['set-cookie']; if (sc) cookie = String(Array.isArray(sc) ? sc[0] : sc).split(';')[0];
      return { status: r.statusCode, body: r.headers['content-type']?.includes('json') ? r.json() : r.body };
    };
  };
  const step = () => Math.floor(Date.now() / 30000);
  /** Full sign-in for an enrolled user; uses the next time step so a code is never replayed. */
  const signIn = async (username: string, password: string, secret: string, offset: number) => {
    const c = client();
    expect((await c('POST', '/auth/login', { username, password })).body.step).toBe('mfa');
    const r = await c('POST', '/auth/mfa', { code: L.totp(secret, step() + offset) });
    expect(r.body.step).toBe('done');
    return c;
  };

  beforeAll(async () => {
    Object.assign(process.env, { NODE_ENV: 'test', DATABASE_URL: url, SESSION_KEY: randomBytes(32).toString('base64'), AUTH_MODE: 'local', MFA_REQUIRED: 'true', SETUP_TOKEN: SETUP, STORAGE_DRIVER: 'local', LOCAL_FILE_DIR: '/tmp/velox-test-files-auth', LOG_LEVEL: 'warn' });
    const db = await import('../src/db.js'); pool = db.pool;
    await (await import('../src/migrate.js')).migrate(() => {});
    L = await import('../src/localauth.js');
    app = await (await import('../src/server.js')).build();
  });
  afterAll(async () => { await app?.close(); await pool?.end(); });

  let adminSecret = '';
  it('creates the first administrator only with the setup token, then enrolls MFA', async () => {
    const c = client();
    expect((await c('GET', '/auth/setup-status')).body).toEqual({ needsSetup: true, tokenConfigured: true });
    expect((await c('GET', '/api/me')).status).toBe(401);
    const body = { token: 'wrong-token-wrong-token', name: 'Kessington Okundaye', cred: 'Administrator', role: 'BILL', username: 'kadmin', password: 'river maple lantern 42' };
    expect((await c('POST', '/auth/setup', body)).status).toBe(403);
    expect((await c('POST', '/auth/setup', { ...body, token: SETUP, password: 'short' })).status).toBe(400);
    expect((await c('POST', '/auth/setup', { ...body, token: SETUP })).status).toBe(200);
    expect((await c('POST', '/auth/setup', { ...body, token: SETUP, username: 'second' })).status).toBe(409);
    expect((await c('GET', '/auth/setup-status')).body.needsSetup).toBe(false);

    let r = await c('POST', '/auth/login', { username: 'KADMIN', password: 'river maple lantern 42' });
    expect(r.body.step).toBe('mfa-setup');
    adminSecret = r.body.secret;
    expect(r.body.otpauth).toMatch(/^otpauth:\/\/totp\//);
    expect((await c('GET', '/api/me')).status).toBe(401);           // not signed in until MFA is done
    expect((await c('POST', '/auth/mfa', { code: '000000' })).status).toBe(401);
    r = await c('POST', '/auth/mfa', { code: L.totp(adminSecret, step()) });
    expect(r.body).toMatchObject({ step: 'done' });
    r = await c('GET', '/api/me');
    expect(r.status).toBe(200);
    expect(r.body.user).toMatchObject({ name: 'Kessington Okundaye', isAdmin: true });
    expect(r.body.authMode).toBe('local');
    const row = (await pool.query("SELECT mfa_secret FROM users WHERE username='kadmin'")).rows[0];
    expect(row.mfa_secret).not.toContain(adminSecret);              // stored encrypted
  });

  it('rejects a replayed authenticator code', async () => {
    const c = client();
    await c('POST', '/auth/login', { username: 'kadmin', password: 'river maple lantern 42' });
    expect((await c('POST', '/auth/mfa', { code: L.totp(adminSecret, step()) })).status).toBe(401);
    expect((await c('POST', '/auth/mfa', { code: L.totp(adminSecret, step() + 1) })).body.step).toBe('done');
  });

  it('lets an administrator create users who must change the temporary password', async () => {
    // The previous test used the current time step, so allow it again for a clean sign-in.
    await pool.query("UPDATE users SET mfa_last_step=0 WHERE username='kadmin'");
    const admin = await signIn('kadmin', 'river maple lantern 42', adminSecret, 0);
    let r = await admin('POST', '/api/admin/users', { name: 'Elena Ruiz', cred: 'MD', role: 'MD', isAdmin: false, username: 'eruiz' });
    expect(r.status).toBe(200);
    const temp = r.body.tempPassword;
    expect(temp).toMatch(/^[A-Z0-9]{4}(-[A-Z0-9]{4}){3}$/);
    expect(r.body.users.find((u: any) => u.username === 'eruiz')).toMatchObject({ role: 'MD', mustChange: true, mfa: false, local: true });
    expect((await admin('POST', '/api/admin/users', { name: 'Dup', cred: '', role: 'THER', isAdmin: false, username: 'ERUIZ' })).status).toBe(409);

    const e = client();
    expect((await e('POST', '/auth/login', { username: 'eruiz', password: temp })).body.step).toBe('mfa-setup');
    r = await e('POST', '/auth/login', { username: 'eruiz', password: temp });
    const secret = r.body.secret;
    expect((await e('POST', '/auth/mfa', { code: L.totp(secret, step()) })).body.step).toBe('password');
    expect((await e('GET', '/api/me')).status).toBe(401);
    expect((await e('POST', '/auth/password', { password: temp })).status).toBe(400);
    expect((await e('POST', '/auth/password', { password: 'eruiz is my name ok' })).status).toBe(400);
    expect((await e('POST', '/auth/password', { password: 'copper falcon meadow 9' })).body.step).toBe('done');
    r = await e('GET', '/api/me');
    expect(r.body.user).toMatchObject({ role: 'MD', isAdmin: false });
    expect((await e('GET', '/api/admin/users')).status).toBe(403);   // not an admin

    // Role change signs the user out (session epoch).
    const id = r.body.user.id;
    r = await admin('PUT', `/api/admin/users/${id}`, { name: 'Elena Ruiz', cred: 'MD', role: 'NP', isAdmin: false, active: true });
    expect(r.status).toBe(200);
    expect((await e('GET', '/api/me')).status).toBe(401);

    // Lockout after five wrong passwords, admin unlock.
    const x = client();
    for (let i = 0; i < 5; i++) expect((await x('POST', '/auth/login', { username: 'eruiz', password: 'wrong password here' })).status).toBe(401);
    expect((await x('POST', '/auth/login', { username: 'eruiz', password: 'copper falcon meadow 9' })).status).toBe(423);
    expect((await admin('GET', '/api/admin/users')).body.find((u: any) => u.id === id).locked).toBe(true);
    await admin('POST', `/api/admin/users/${id}/unlock`, {});
    expect((await client()('POST', '/auth/login', { username: 'eruiz', password: 'copper falcon meadow 9' })).body.step).toBe('mfa');

    // Password reset: old password stops working, new temp password works and must be changed.
    r = await admin('POST', `/api/admin/users/${id}/reset-password`, {});
    expect((await client()('POST', '/auth/login', { username: 'eruiz', password: 'copper falcon meadow 9' })).status).toBe(401);
    const y = client();
    expect((await y('POST', '/auth/login', { username: 'eruiz', password: r.body.tempPassword })).body.step).toBe('mfa');

    // MFA reset: next sign-in enrolls again.
    await admin('POST', `/api/admin/users/${id}/reset-mfa`, {});
    expect((await client()('POST', '/auth/login', { username: 'eruiz', password: r.body.tempPassword })).body.step).toBe('mfa-setup');

    // Administrators cannot lock themselves out.
    const me = (await admin('GET', '/api/me')).body.user;
    expect((await admin('PUT', `/api/admin/users/${me.id}`, { name: me.name, cred: me.cred, role: me.role, isAdmin: false, active: true })).status).toBe(400);
  });

  it('lets a user reset a forgotten password with their authenticator app', async () => {
    await pool.query("UPDATE users SET mfa_last_step=0, failed_logins=0, locked_until=NULL WHERE username='kadmin'");
    const live = await signIn('kadmin', 'river maple lantern 42', adminSecret, 0);   // an open session elsewhere
    const f = client();
    const body = (o: any) => ({ username: 'kadmin', code: L.totp(adminSecret, step() + 1), password: 'harbor willow quartz 77', ...o });
    // unknown user, wrong code and no authenticator all get the same answer
    const bad = await f('POST', '/auth/forgot', body({ username: 'nobody' }));
    expect(bad.status).toBe(401);
    const wrong = await f('POST', '/auth/forgot', body({ code: '000000' }));
    expect([wrong.status, wrong.body.error]).toEqual([401, bad.body.error]);
    await pool.query("INSERT INTO users(name,cred,role,is_admin,username,password_hash,mfa_enabled) VALUES ('No Mfa','LPC','THER',false,'nomfa',NULL,false) ON CONFLICT DO NOTHING");
    expect((await f('POST', '/auth/forgot', body({ username: 'nomfa' }))).body.error).toBe(bad.body.error);
    // weak password refused even with a good code
    expect((await f('POST', '/auth/forgot', body({ password: 'short' }))).status).toBe(400);
    const ok = await f('POST', '/auth/forgot', body({}));   // codes are accepted within one time step
    expect(ok.body).toEqual({ ok: true });
    // the code can't be replayed, the old password stops working, other sessions are signed out
    expect((await client()('POST', '/auth/forgot', body({ password: 'another long pass 55' }))).status).toBe(401);
    expect((await client()('POST', '/auth/login', { username: 'kadmin', password: 'river maple lantern 42' })).status).toBe(401);
    expect((await live('GET', '/api/me')).status).toBe(401);
    await pool.query("UPDATE users SET failed_logins=0, locked_until=NULL, mfa_last_step=0 WHERE username='kadmin'");
    await signIn('kadmin', 'harbor willow quartz 77', adminSecret, 0);
    const log = (await pool.query("SELECT action FROM audit_log WHERE action LIKE 'Password reset%' ORDER BY id")).rows.map((r: any) => r.action);
    expect(log).toContain('Password reset by user');
    expect(log).toContain('Password reset failed');
    // later tests sign in with the original password
    await pool.query("UPDATE users SET password_hash=$1 WHERE username='kadmin'", [await L.hashPassword('river maple lantern 42')]);
  });

  it('passkey sign-in step: offered only with a passkey, single-use challenge, forged responses refused', async () => {
    await pool.query("UPDATE users SET mfa_last_step=0, failed_logins=0, locked_until=NULL WHERE username='kadmin'");
    const kid = (await pool.query("SELECT id FROM users WHERE username='kadmin'")).rows[0].id;
    expect((await client()('POST', '/auth/passkey/options', {})).status).toBe(401);         // no password step yet
    let c = client();
    expect((await c('POST', '/auth/login', { username: 'kadmin', password: 'river maple lantern 42' })).body).toEqual({ step: 'mfa', passkey: false });
    expect((await c('POST', '/auth/passkey/options', {})).status).toBe(400);              // none registered
    await pool.query("INSERT INTO passkeys(user_id, credential_id, public_key, name) VALUES ($1, 'Y3JlZC0x', '\\x00', 'Fake key')", [kid]);
    c = client();
    expect((await c('POST', '/auth/login', { username: 'kadmin', password: 'river maple lantern 42' })).body).toEqual({ step: 'mfa', passkey: true });
    const opts = await c('POST', '/auth/passkey/options', {});
    expect(opts.status).toBe(200);
    expect(opts.body.allowCredentials.map((x: any) => x.id)).toEqual(['Y3JlZC0x']);
    expect(opts.body.userVerification).toBe('required');
    const forged = { id: 'Y3JlZC0x', rawId: 'Y3JlZC0x', type: 'public-key', response: { clientDataJSON: 'e30', authenticatorData: 'AA', signature: 'AA' }, clientExtensionResults: {} };
    expect((await c('POST', '/auth/passkey/verify', { response: forged })).status).toBe(401);
    expect((await c('POST', '/auth/passkey/verify', { response: forged })).body.error).toMatch(/expired/);   // challenge used up
    expect((await pool.query("SELECT failed_logins FROM users WHERE id=$1", [kid])).rows[0].failed_logins).toBe(1);
    expect((await client()('GET', '/api/me/passkeys')).status).toBe(401);
    // an administrator's authenticator reset also removes passkeys
    await pool.query("UPDATE users SET failed_logins=0 WHERE id=$1", [kid]);
    const admin = await signIn('kadmin', 'river maple lantern 42', adminSecret, 1);
    expect((await admin('GET', '/api/me/passkeys')).body.passkeys.map((p: any) => p.name)).toEqual(['Fake key']);
    const other = (await pool.query("SELECT id FROM users WHERE username <> 'kadmin' AND password_hash IS NOT NULL LIMIT 1")).rows[0];
    if (other) {
      await pool.query("INSERT INTO passkeys(user_id, credential_id, public_key, name) VALUES ($1, 'Y3JlZC0y', '\\x00', 'Their phone')", [other.id]);
      const users = (await admin('POST', `/api/admin/users/${other.id}/reset-mfa`, {})).body;
      expect(users.find((u: any) => u.id === other.id).passkeys).toBe(0);
    }
    // removing your own passkey
    const pid = (await admin('GET', '/api/me/passkeys')).body.passkeys[0].id;
    expect((await admin('DELETE', `/api/me/passkeys/${pid}`, {})).body.passkeys).toEqual([]);
  });

  it('loads demo data, then purges it for go-live without touching the audit chain', async () => {
    await pool.query("UPDATE users SET mfa_last_step=0 WHERE username='kadmin'");
    const admin = await signIn('kadmin', 'river maple lantern 42', adminSecret, 0);
    let r = await admin('POST', '/api/admin/demo/load', {});
    expect(r.status).toBe(200);
    expect(r.body.patients).toBe(6);
    expect((await admin('POST', '/api/admin/demo/load', {})).status).toBe(409);
    const me = (await admin('GET', '/api/me')).body;
    expect(me.demo.demoPatients).toBe(6);
    const list = (await admin('GET', '/api/patients?status=All')).body;
    expect(list.every((p: any) => p.isDemo && p.mrn.startsWith('DEMO-'))).toBe(true);
    const signed = (await pool.query("SELECT count(*)::int n FROM notes WHERE status='signed'")).rows[0].n;
    expect(signed).toBeGreaterThan(0);
    // Signed demo notes, assessments and forms are still locked outside a purge.
    await expect(pool.query("DELETE FROM notes WHERE status='signed'")).rejects.toThrow(/locked/);
    await expect(pool.query("DELETE FROM assessments")).rejects.toThrow(/not allowed/);
    await expect(pool.query("UPDATE notes SET note_text='x' WHERE status='signed'")).rejects.toThrow(/locked/);
    // Demo clinicians cannot sign in (no password).
    expect((await client()('POST', '/auth/login', { username: 'arivera.demo', password: 'anything at all ok' })).status).toBe(401);

    // A real patient admitted during training is never purged.
    const real = (await pool.query("INSERT INTO patients(mrn,first_name,last_name,dob,allergy) VALUES ('VPM-9001','Real','Person','1960-01-01','NKA') RETURNING id, is_demo")).rows[0];
    expect(real.is_demo).toBe(false);

    expect((await admin('POST', '/api/admin/demo/purge', { confirm: 'yes' })).status).toBe(400);
    r = await admin('POST', '/api/admin/demo/purge', { confirm: 'PURGE' });
    expect(r.status).toBe(200);
    expect(r.body.patients).toBe(6);
    expect(r.body.status).toMatchObject({ demoPatients: 0, realPatients: 1 });
    expect(r.body.status.goLive.by).toContain('Kessington');
    expect((await pool.query('SELECT count(*)::int n FROM patients')).rows[0].n).toBe(1);
    expect((await pool.query('SELECT count(*)::int n FROM users WHERE is_demo AND active')).rows[0].n).toBe(0);
    expect((await admin('GET', `/api/patients/${real.id}`)).status).toBe(200);
    expect((await admin('POST', '/api/admin/demo/load', {})).status).toBe(409);
    const v = (await admin('GET', '/api/audit/verify')).body;
    expect(v.ok).toBe(true);
    const acts = (await admin('GET', '/api/audit?q=Demo')).body.map((a: any) => a.action);
    expect(acts).toEqual(expect.arrayContaining(['Demo data loaded', 'Demo data purged for go-live']));
    // Outside a purge, the trigger exception is off again.
    await expect(pool.query("SELECT set_config('velox.purge_demo','on',false); DELETE FROM audit_log")).rejects.toThrow();
  });
});
