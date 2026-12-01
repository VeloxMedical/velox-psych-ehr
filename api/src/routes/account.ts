import { roomProblem } from '../../../shared/psych.js';
import { teleSettings } from './common.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { cfg } from '../config.js';
import { pool, tx, HttpError } from '../db.js';
import { audit, type Actor } from '../audit.js';
import { requireUser, requireAdmin, forgetUser, getUser, startUserSession } from '../auth.js';
import { hashPassword, verifyPassword, passwordProblem, tempPassword, newTotpSecret, checkTotp, otpauthUrl, sealSecret, openSecret } from '../localauth.js';
import * as PK from '../passkeys.js';

/**
 * In-app accounts (AUTH_MODE=local): username and password, then a 6-digit code from an
 * authenticator app. Administrators create users, assign roles and reset passwords and MFA.
 */
const ROLE = z.enum(['MD', 'NP', 'THER', 'FRONT', 'BILL']);
const username = z.string().trim().toLowerCase().min(3).max(120).regex(/^[a-z0-9._@+-]+$/, 'Use letters, numbers and . _ @ + - only');
const PRE_TTL = 10 * 60_000;
const strictLimit = { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } };
const actorOf = (req: FastifyRequest, u: { id: string; name: string; cred: string; role: string } | null, fallback = 'unknown'): Actor =>
  ({ id: u?.id ?? null, name: u ? `${u.name}, ${u.cred}` : fallback, role: u?.role ?? '', ip: req.ip, ua: req.headers['user-agent'] });
const USERS_SQL = 'SELECT u.*, (SELECT count(*)::int FROM passkeys pk WHERE pk.user_id = u.id) AS passkeys FROM users u ORDER BY active DESC, lower(name)';
const userRow = async (where: string, v: unknown) => (await pool.query(`SELECT * FROM users WHERE ${where}`, [v])).rows[0];
const adminView = (u: any) => ({ id: u.id, name: u.name, cred: u.cred, role: u.role, isAdmin: u.is_admin, active: u.active, username: u.username,
  mfa: u.mfa_enabled, passkeys: u.passkeys ?? 0, mustChange: u.must_change, locked: !!(u.locked_until && new Date(u.locked_until) > new Date()), lastLogin: u.last_login_at, local: !!u.password_hash, isDemo: u.is_demo, npi: u.npi ?? '', taxonomy: u.taxonomy ?? '', licenseNo: u.license_no ?? '', roomUrl: u.room_url ?? '' });

export async function accountRoutes(app: FastifyInstance) {
  const local = cfg.AUTH_MODE === 'local';
  const mfaRequired = cfg.MFA_REQUIRED === 'true';

  /** Where the sign-in flow goes after the password, MFA or password-change step. */
  async function nextStep(req: FastifyRequest, u: any, back: string, how = 'Password and authenticator code') {
    if (mfaRequired && !u.mfa_enabled) {
      const pre = req.session.get('pre');
      const secret = pre && pre.uid === u.id && pre.secret ? pre.secret : newTotpSecret();
      req.session.set('pre', { uid: u.id, stage: 'mfa-setup', secret, at: Date.now(), back });
      return { step: 'mfa-setup', secret, otpauth: otpauthUrl(secret, u.username) };
    }
    if (u.must_change) { req.session.set('pre', { uid: u.id, stage: 'password', at: Date.now(), back }); return { step: 'password' }; }
    await pool.query('UPDATE users SET last_login_at=now(), failed_logins=0, locked_until=NULL WHERE id=$1', [u.id]);
    forgetUser(u.id);
    startUserSession(req, { id: u.id, epoch: u.session_epoch });
    await tx((c) => audit(c, actorOf(req, u), 'Signed in', mfaRequired ? how : 'Password'));
    return { step: 'done', redirect: '/' + (back || '') };
  }
  const pending = (req: FastifyRequest, stage: string) => {
    const pre = req.session.get('pre');
    if (!pre || pre.stage !== stage || Date.now() - pre.at > PRE_TTL) throw new HttpError(401, 'Your sign-in expired. Start again.');
    return pre;
  };

  if (local) {
    app.get('/auth/setup-status', async () => {
      const admins = (await pool.query('SELECT count(*)::int n FROM users WHERE is_admin AND active AND password_hash IS NOT NULL')).rows[0].n;
      return { needsSetup: admins === 0, tokenConfigured: !!cfg.SETUP_TOKEN };
    });

    /** Creates the first administrator. Works only while no administrator account exists and SETUP_TOKEN is set. */
    app.post('/auth/setup', strictLimit, async (req) => {
      const b = z.object({ token: z.string(), name: z.string().trim().min(2).max(100), cred: z.string().trim().max(60).default(''), role: ROLE, username, password: z.string() }).parse(req.body);
      if (!cfg.SETUP_TOKEN) throw new HttpError(403, 'Setup is not enabled. Set the SETUP_TOKEN app setting first.');
      const a = Buffer.from(b.token), e = Buffer.from(cfg.SETUP_TOKEN);
      if (a.length !== e.length || !(await import('node:crypto')).timingSafeEqual(a, e)) throw new HttpError(403, 'Setup token is not correct.');
      const problem = passwordProblem(b.password, b.username, b.name);
      if (problem) throw new HttpError(400, problem);
      return tx(async (c) => {
        await c.query('SELECT pg_advisory_xact_lock(727003)');
        const n = (await c.query('SELECT count(*)::int n FROM users WHERE is_admin AND active AND password_hash IS NOT NULL')).rows[0].n;
        if (n) throw new HttpError(409, 'An administrator already exists. Sign in instead.');
        if ((await c.query('SELECT 1 FROM users WHERE lower(username)=$1', [b.username])).rowCount) throw new HttpError(409, 'That username is taken.');
        const r = await c.query(`INSERT INTO users(name,cred,role,is_admin,username,password_hash,password_changed_at) VALUES ($1,$2,$3,true,$4,$5,now()) RETURNING id`,
          [b.name, b.cred, b.role, b.username, await hashPassword(b.password)]);
        await audit(c, { id: r.rows[0].id, name: `${b.name}, ${b.cred}`, role: b.role, ip: req.ip, ua: req.headers['user-agent'] }, 'First administrator created', b.username);
        return { ok: true };
      });
    });

    app.post('/auth/login', strictLimit, async (req) => {
      const b = z.object({ username: z.string().trim().toLowerCase().max(120), password: z.string().max(200), back: z.string().max(40).optional() }).parse(req.body);
      const back = /^#[\w-]*$/.test(b.back ?? '') ? b.back! : '';
      req.session.set('pre', undefined as any);
      const u = await userRow('lower(username)=$1', b.username);
      const ok = await verifyPassword(b.password, u?.password_hash);
      const fail = 'Username or password is not correct.';
      if (!u) { await tx((c) => audit(c, actorOf(req, null, b.username || 'blank'), 'Sign-in failed', 'Unknown username')); throw new HttpError(401, fail); }
      if (u.locked_until && new Date(u.locked_until) > new Date()) {
        await tx((c) => audit(c, actorOf(req, u), 'Sign-in blocked', 'Account locked'));
        throw new HttpError(423, `Too many failed attempts. Try again after ${cfg.LOCKOUT_MINUTES} minutes or ask an administrator to unlock your account.`);
      }
      if (!ok || !u.active) {
        if (!ok) {
          const r = await pool.query(`UPDATE users SET failed_logins=failed_logins+1, locked_until=CASE WHEN failed_logins+1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END WHERE id=$1 RETURNING failed_logins`, [u.id, cfg.LOCKOUT_ATTEMPTS, cfg.LOCKOUT_MINUTES]);
          await tx((c) => audit(c, actorOf(req, u), 'Sign-in failed', r.rows[0].failed_logins >= cfg.LOCKOUT_ATTEMPTS ? 'Wrong password; account locked' : 'Wrong password'));
        } else await tx((c) => audit(c, actorOf(req, u), 'Sign-in failed', 'Account deactivated'));
        throw new HttpError(401, fail);
      }
      if (mfaRequired && u.mfa_enabled) {
        req.session.set('pre', { uid: u.id, stage: 'mfa', at: Date.now(), back });
        return { step: 'mfa', passkey: (await PK.countFor(u.id)) > 0 };
      }
      return nextStep(req, u, back);
    });

    app.post('/auth/mfa', strictLimit, async (req) => {
      const { code } = z.object({ code: z.string().trim() }).parse(req.body);
      const pre = req.session.get('pre');
      if (!pre || !['mfa', 'mfa-setup'].includes(pre.stage) || Date.now() - pre.at > PRE_TTL) throw new HttpError(401, 'Your sign-in expired. Start again.');
      const u = await userRow('id=$1', pre.uid);
      if (!u || !u.active) throw new HttpError(401, 'Your sign-in expired. Start again.');
      const secret = pre.stage === 'mfa-setup' ? pre.secret! : openSecret(u.mfa_secret);
      const step = checkTotp(secret, code);
      if (step == null || step <= Number(u.mfa_last_step)) {
        const r = await pool.query(`UPDATE users SET failed_logins=failed_logins+1, locked_until=CASE WHEN failed_logins+1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END WHERE id=$1 RETURNING failed_logins`, [u.id, cfg.LOCKOUT_ATTEMPTS, cfg.LOCKOUT_MINUTES]);
        await tx((c) => audit(c, actorOf(req, u), 'Sign-in failed', 'Wrong authenticator code'));
        if (r.rows[0].failed_logins >= cfg.LOCKOUT_ATTEMPTS) { req.session.set('pre', undefined as any); throw new HttpError(423, 'Too many failed attempts. Your account is locked for a while.'); }
        throw new HttpError(401, 'That code is not correct or has already been used. Wait for the next code and try again.');
      }
      if (pre.stage === 'mfa-setup') {
        await pool.query('UPDATE users SET mfa_secret=$2, mfa_enabled=true, mfa_last_step=$3 WHERE id=$1', [u.id, sealSecret(secret), step]);
        await tx((c) => audit(c, actorOf(req, u), 'Authenticator app enrolled'));
        u.mfa_enabled = true;
      } else await pool.query('UPDATE users SET mfa_last_step=$2 WHERE id=$1', [u.id, step]);
      return nextStep(req, u, pre.back);
    });

    /** Passkey instead of the authenticator code, after the password (stage 'mfa'). */
    app.post('/auth/passkey/options', strictLimit, async (req) => {
      const pre = req.session.get('pre');
      if (!pre || pre.stage !== 'mfa' || Date.now() - pre.at > PRE_TTL) throw new HttpError(401, 'Your sign-in expired. Start again.');
      const opts = await PK.authOptions(pre.uid);
      if (!opts) throw new HttpError(400, 'No passkey is set up for this account. Use your authenticator code.');
      req.session.set('pre', { ...pre, pk: opts.challenge });
      return opts;
    });
    app.post('/auth/passkey/verify', strictLimit, async (req) => {
      const { response } = z.object({ response: z.any() }).parse(req.body);
      const pre = req.session.get('pre');
      if (!pre || pre.stage !== 'mfa' || !pre.pk || Date.now() - pre.at > PRE_TTL) throw new HttpError(401, 'Your sign-in expired. Start again.');
      const u = await userRow('id=$1', pre.uid);
      if (!u || !u.active) throw new HttpError(401, 'Your sign-in expired. Start again.');
      req.session.set('pre', { ...pre, pk: undefined }); // a challenge is good for one try
      const ok = await PK.verifyAuth(u.id, pre.pk, response).catch(() => null);
      if (!ok) {
        const r = await pool.query(`UPDATE users SET failed_logins=failed_logins+1, locked_until=CASE WHEN failed_logins+1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END WHERE id=$1 RETURNING failed_logins`, [u.id, cfg.LOCKOUT_ATTEMPTS, cfg.LOCKOUT_MINUTES]);
        await tx((c) => audit(c, actorOf(req, u), 'Sign-in failed', 'Passkey not accepted'));
        if (r.rows[0].failed_logins >= cfg.LOCKOUT_ATTEMPTS) { req.session.set('pre', undefined as any); throw new HttpError(423, 'Too many failed attempts. Your account is locked for a while.'); }
        throw new HttpError(401, "That passkey wasn't accepted. Try again, or use your authenticator code.");
      }
      return nextStep(req, u, pre.back, `Password and passkey (${ok.name})`);
    });

    /**
     * Forgotten password, self-service: username + a current code from the user's authenticator app + a new
     * password. Possession of the enrolled authenticator proves identity, so no email is needed. The same
     * error is given for an unknown username, no authenticator or a wrong code; failures count toward the
     * normal lockout. Success signs the user out everywhere; they then sign in with the new password and a code.
     */
    app.post('/auth/forgot', strictLimit, async (req) => {
      const b = z.object({ username: z.string().trim().toLowerCase().max(120), code: z.string().trim().max(10), password: z.string().max(200) }).parse(req.body);
      req.session.set('pre', undefined as any);
      const fail = 'That username and authenticator code do not match. Check both, wait for a new code, and try again. If you no longer have your authenticator app, ask an administrator to reset your password.';
      const u = await userRow('lower(username)=$1', b.username);
      if (!u || !u.active || !u.mfa_enabled || !u.mfa_secret) {
        await tx((c) => audit(c, actorOf(req, u ?? null, b.username || 'blank'), 'Password reset failed', !u ? 'Unknown username' : !u.active ? 'Account deactivated' : 'No authenticator enrolled'));
        throw new HttpError(401, fail);
      }
      if (u.locked_until && new Date(u.locked_until) > new Date()) {
        await tx((c) => audit(c, actorOf(req, u), 'Password reset blocked', 'Account locked'));
        throw new HttpError(423, `Too many failed attempts. Try again after ${cfg.LOCKOUT_MINUTES} minutes or ask an administrator.`);
      }
      const step = checkTotp(openSecret(u.mfa_secret), b.code);
      if (step == null || step <= Number(u.mfa_last_step)) {
        const r = await pool.query(`UPDATE users SET failed_logins=failed_logins+1, locked_until=CASE WHEN failed_logins+1 >= $2 THEN now() + make_interval(mins => $3) ELSE locked_until END WHERE id=$1 RETURNING failed_logins`, [u.id, cfg.LOCKOUT_ATTEMPTS, cfg.LOCKOUT_MINUTES]);
        await tx((c) => audit(c, actorOf(req, u), 'Password reset failed', r.rows[0].failed_logins >= cfg.LOCKOUT_ATTEMPTS ? 'Wrong authenticator code; account locked' : 'Wrong authenticator code'));
        throw new HttpError(401, fail);
      }
      const problem = passwordProblem(b.password, u.username, u.name);
      if (problem) throw new HttpError(400, problem);
      await pool.query(`UPDATE users SET password_hash=$2, must_change=false, password_changed_at=now(), mfa_last_step=$3, failed_logins=0, locked_until=NULL,
        session_epoch=session_epoch+1 WHERE id=$1`, [u.id, await hashPassword(b.password), step]);
      await tx((c) => audit(c, actorOf(req, u), 'Password reset by user', 'Verified with authenticator app; other sessions signed out'));
      return { ok: true };
    });

    /** Required password change after a temporary password (during sign-in, before a session exists). */
    app.post('/auth/password', strictLimit, async (req) => {
      const { password } = z.object({ password: z.string() }).parse(req.body);
      const pre = pending(req, 'password');
      const u = await userRow('id=$1', pre.uid);
      const problem = passwordProblem(password, u.username, u.name);
      if (problem) throw new HttpError(400, problem);
      if (await verifyPassword(password, u.password_hash)) throw new HttpError(400, 'Choose a password different from the temporary one.');
      await pool.query('UPDATE users SET password_hash=$2, must_change=false, password_changed_at=now() WHERE id=$1', [u.id, await hashPassword(password)]);
      await tx((c) => audit(c, actorOf(req, u), 'Password changed', 'Replaced temporary password'));
      u.must_change = false;
      return nextStep(req, u, pre.back);
    });
  }

  /** Signed-in users change their own password. */
  /* ---------- your own passkeys ---------- */
  const PkName = z.object({ name: z.string().trim().min(1).max(60).default('Passkey'), response: z.any() });
  app.get('/api/me/passkeys', { preHandler: requireUser }, async (req) => {
    if (!local) return { enabled: false, passkeys: [] };
    return { enabled: true, passkeys: await PK.list(req.user!.id) };
  });
  app.post('/api/me/passkeys/options', { preHandler: requireUser, ...strictLimit }, async (req) => {
    if (!local) throw new HttpError(400, 'Passkeys are managed by your organization’s sign-in service.');
    const u = await userRow('id=$1', req.user!.id);
    const opts = await PK.registrationOptions({ id: u.id, username: u.username, name: u.name });
    req.session.set('pkreg', { challenge: opts.challenge, at: Date.now() });
    return opts;
  });
  app.post('/api/me/passkeys', { preHandler: requireUser, ...strictLimit }, async (req) => {
    const b = PkName.parse(req.body);
    const reg = req.session.get('pkreg');
    req.session.set('pkreg', undefined as any);
    if (!reg || Date.now() - reg.at > PK.CHALLENGE_TTL) throw new HttpError(400, 'That took too long. Select Add a passkey again.');
    const r = await PK.register(req.user!.id, reg.challenge, b.response, b.name).catch((e) => { if (e?.code === '23505') throw new HttpError(409, 'That passkey is already added.'); return null; });
    if (!r) throw new HttpError(400, "The passkey couldn't be verified. Try again.");
    await tx((c) => audit(c, req.actor, 'Passkey added', r.name));
    return { passkeys: await PK.list(req.user!.id) };
  });
  app.delete('/api/me/passkeys/:id', { preHandler: requireUser }, async (req) => {
    const { id } = req.params as { id: string };
    const r = await pool.query('DELETE FROM passkeys WHERE id=$1 AND user_id=$2 RETURNING name', [id, req.user!.id]);
    if (!r.rowCount) throw new HttpError(404, 'Passkey not found');
    await tx((c) => audit(c, req.actor, 'Passkey removed', r.rows[0].name));
    return { passkeys: await PK.list(req.user!.id) };
  });

  app.post('/api/me/password', { preHandler: requireUser, ...strictLimit }, async (req) => {
    if (!local) throw new HttpError(400, 'Passwords are managed by your organization’s sign-in service.');
    const b = z.object({ current: z.string(), password: z.string() }).parse(req.body);
    const u = await userRow('id=$1', req.user!.id);
    if (!(await verifyPassword(b.current, u.password_hash))) throw new HttpError(400, 'Current password is not correct.');
    const problem = passwordProblem(b.password, u.username, u.name);
    if (problem) throw new HttpError(400, problem);
    await pool.query('UPDATE users SET password_hash=$2, password_changed_at=now(), session_epoch=session_epoch+1 WHERE id=$1', [u.id, await hashPassword(b.password)]);
    forgetUser(u.id);
    startUserSession(req, { id: u.id, epoch: u.session_epoch + 1 });
    await tx((c) => audit(c, req.actor, 'Password changed'));
    return { ok: true };
  });

  /* ---------- user administration ---------- */
  app.get('/api/admin/users', { preHandler: requireAdmin }, async () =>
    (await pool.query(USERS_SQL)).rows.map(adminView));

  const UserBody = z.object({ name: z.string().trim().min(2).max(100), cred: z.string().trim().max(60).default(''), role: ROLE, isAdmin: z.boolean().default(false), active: z.boolean().default(true),
    npi: z.string().trim().regex(/^(\d{10})?$/, 'NPI must be 10 digits').optional(), taxonomy: z.string().trim().toUpperCase().regex(/^([0-9]{3}[0-9A-Z]{6}X)?$/, 'Taxonomy code must look like 207X00000X').optional(),
    licenseNo: z.string().trim().max(30).optional(), roomUrl: z.union([z.literal(''), z.string().trim().url().max(300).startsWith('https://', 'Video room links must start with https://')]).optional() });

  app.post('/api/admin/users', { preHandler: requireAdmin }, async (req) => {
    if (!local) throw new HttpError(400, 'Users come from Entra ID in this sign-in mode.');
    const b = UserBody.extend({ username }).parse(req.body);
    const temp = tempPassword();
    return tx(async (c) => {
      if ((await c.query('SELECT 1 FROM users WHERE lower(username)=$1', [b.username])).rowCount) throw new HttpError(409, 'That username is taken.');
      await c.query(`INSERT INTO users(name,cred,role,is_admin,active,username,password_hash,must_change,created_by) VALUES ($1,$2,$3,$4,true,$5,$6,true,$7)`,
        [b.name, b.cred, b.role, b.isAdmin, b.username, await hashPassword(temp), req.user!.id]);
      await audit(c, req.actor, 'User created', `${b.name} (${b.username}) · ${b.role}${b.isAdmin ? ' · administrator' : ''}`);
      return { tempPassword: temp, users: (await c.query(USERS_SQL)).rows.map(adminView) };
    });
  });

  app.put('/api/admin/users/:id', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string };
    const b = UserBody.parse(req.body);
    if (id === req.user!.id && (!b.active || !b.isAdmin)) throw new HttpError(400, 'You cannot remove your own administrator access or deactivate yourself.');
    if (b.roomUrl) { const bad = roomProblem(b.roomUrl, await teleSettings(pool)); if (bad) throw new HttpError(400, bad); }
    return tx(async (c) => {
      const u = (await c.query('SELECT * FROM users WHERE id=$1 FOR UPDATE', [id])).rows[0];
      if (!u) throw new HttpError(404, 'User not found');
      const revoke = u.role !== b.role || u.is_admin !== b.isAdmin || u.active !== b.active;
      await c.query(`UPDATE users SET name=$2, cred=$3, role=$4, is_admin=$5, active=$6, session_epoch=session_epoch+$7, npi=COALESCE($8, npi), taxonomy=COALESCE($9, taxonomy), license_no=COALESCE($10, license_no), room_url=COALESCE($11, room_url) WHERE id=$1`, [id, b.name, b.cred, b.role, b.isAdmin, b.active, revoke ? 1 : 0, b.npi ?? null, b.taxonomy ?? null, b.licenseNo ?? null, b.roomUrl ?? null]);
      const changes = [u.role !== b.role && `role ${u.role} → ${b.role}`, u.is_admin !== b.isAdmin && (b.isAdmin ? 'made administrator' : 'administrator removed'), u.active !== b.active && (b.active ? 'reactivated' : 'deactivated'), (u.name !== b.name || u.cred !== b.cred) && 'name or credentials', ((b.npi ?? u.npi) !== u.npi || (b.taxonomy ?? u.taxonomy) !== u.taxonomy) && 'NPI or taxonomy'].filter(Boolean).join(', ');
      await audit(c, req.actor, 'User updated', `${b.name}: ${changes || 'no changes'}`);
      forgetUser(id);
      return (await c.query(USERS_SQL)).rows.map(adminView);
    });
  });

  app.post('/api/admin/users/:id/reset-password', { preHandler: requireAdmin }, async (req) => {
    if (!local) throw new HttpError(400, 'Passwords are managed by Entra ID in this sign-in mode.');
    const { id } = req.params as { id: string };
    const temp = tempPassword();
    return tx(async (c) => {
      const r = await c.query(`UPDATE users SET password_hash=$2, must_change=true, failed_logins=0, locked_until=NULL, session_epoch=session_epoch+1,
        username=COALESCE(username, lower(regexp_replace(name,'[^A-Za-z0-9]+','.','g'))) WHERE id=$1 RETURNING name, username`, [id, await hashPassword(temp)]);
      if (!r.rowCount) throw new HttpError(404, 'User not found');
      await audit(c, req.actor, 'Password reset by administrator', r.rows[0].name);
      forgetUser(id);
      return { tempPassword: temp, username: r.rows[0].username, users: (await c.query(USERS_SQL)).rows.map(adminView) };
    });
  });

  app.post('/api/admin/users/:id/reset-mfa', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string };
    return tx(async (c) => {
      const r = await c.query('UPDATE users SET mfa_secret=NULL, mfa_enabled=false, mfa_last_step=0, session_epoch=session_epoch+1 WHERE id=$1 RETURNING name', [id]);
      if (!r.rowCount) throw new HttpError(404, 'User not found');
      const pk = (await c.query('DELETE FROM passkeys WHERE user_id=$1', [id])).rowCount ?? 0;
      await audit(c, req.actor, 'Authenticator reset by administrator', `${r.rows[0].name}${pk ? ` · ${pk} passkey${pk === 1 ? '' : 's'} removed` : ''}`);
      forgetUser(id);
      return (await c.query(USERS_SQL)).rows.map(adminView);
    });
  });

  app.post('/api/admin/users/:id/unlock', { preHandler: requireAdmin }, async (req) => {
    const { id } = req.params as { id: string };
    return tx(async (c) => {
      const r = await c.query('UPDATE users SET failed_logins=0, locked_until=NULL WHERE id=$1 RETURNING name', [id]);
      if (!r.rowCount) throw new HttpError(404, 'User not found');
      await audit(c, req.actor, 'Account unlocked', r.rows[0].name);
      return (await c.query(USERS_SQL)).rows.map(adminView);
    });
  });
  void getUser;
}
