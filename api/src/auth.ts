import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import secureSession, { type Session } from '@fastify/secure-session';
import { hkdfSync } from 'node:crypto';
import { Issuer, generators, type Client } from 'openid-client';
import { cfg, isProd } from './config.js';
import { pool, tx } from './db.js';
import { audit, type Actor } from './audit.js';

/**
 * Sign-in is handled on the server (backend-for-frontend). The browser never sees a token:
 * it holds only an encrypted, HttpOnly, SameSite=Lax session cookie. Roles come from Entra ID app roles.
 */
export type User = { id: string; name: string; cred: string; role: 'MD' | 'NP' | 'THER' | 'FRONT' | 'BILL'; isAdmin: boolean; email: string | null; epoch: number; username: string | null };

declare module 'fastify' {
  interface FastifyRequest { user?: User; actor: Actor; psession: Session<PortalSession> }
}
export type PortalSession = { pid: string; epoch: number; iat: number; last: number };
declare module '@fastify/secure-session' {
  interface SessionData { uid: string; iat: number; last: number; epoch: number; oidc: { state: string; nonce: string; verifier: string; back: string }; pre: { uid: string; stage: 'mfa-setup' | 'mfa' | 'password'; secret?: string; at: number; back: string; pk?: string }; pkreg: { challenge: string; at: number } }
}

const ROLE_MAP: Record<string, User['role']> = { 'Psych.Psychiatrist': 'MD', 'Psych.NP': 'NP', 'Psych.Therapist': 'THER', 'Psych.FrontDesk': 'FRONT', 'Psych.Billing': 'BILL' };
const RANK: User['role'][] = ['MD', 'NP', 'THER', 'FRONT', 'BILL'];
const DEFAULT_CRED = { MD: 'MD', NP: 'PMHNP-BC', THER: 'LPC', FRONT: 'Office staff', BILL: 'Billing' };

let oidc: Client | null = null;
async function client() {
  if (oidc) return oidc;
  const issuer = await Issuer.discover(`https://login.microsoftonline.com/${cfg.ENTRA_TENANT_ID}/v2.0`);
  oidc = new issuer.Client({
    client_id: cfg.ENTRA_CLIENT_ID!,
    client_secret: cfg.ENTRA_CLIENT_SECRET!,
    redirect_uris: [`${cfg.APP_ORIGIN}/auth/callback`],
    post_logout_redirect_uris: [`${cfg.APP_ORIGIN}/signed-out.html`],
    response_types: ['code'],
  });
  return oidc;
}

export const startUserSession = (req: FastifyRequest, u: { id: string; epoch: number }) => {
  req.session.set('pre', undefined as any); req.session.set('oidc', undefined as any);
  req.session.set('uid', u.id); req.session.set('iat', Date.now()); req.session.set('last', Date.now()); req.session.set('epoch', u.epoch);
};
export { getUser };

const userCache = new Map<string, { u: User | null; at: number }>();
async function getUser(id: string): Promise<User | null> {
  const hit = userCache.get(id);
  if (hit && Date.now() - hit.at < 30_000) return hit.u;
  const r = await pool.query('SELECT id, name, cred, role, is_admin, email, session_epoch, username FROM users WHERE id = $1 AND active', [id]);
  const x = r.rows[0];
  const u = x ? { id: x.id, name: x.name, cred: x.cred, role: x.role, isAdmin: x.is_admin, email: x.email, epoch: x.session_epoch, username: x.username } : null;
  userCache.set(id, { u, at: Date.now() });
  return u;
}
export const forgetUser = (id: string) => userCache.delete(id);

export async function registerAuth(app: FastifyInstance) {
  // Two separate encrypted cookies: staff sessions, and patient portal sessions (different key, different cookie).
  const portalKey = Buffer.from(hkdfSync('sha256', Buffer.from(cfg.SESSION_KEY, 'base64'), Buffer.alloc(0), 'velox-portal-session', 32));
  await app.register(secureSession, [
    { sessionName: 'session', key: Buffer.from(cfg.SESSION_KEY, 'base64'), cookieName: isProd ? '__Host-vpe' : 'vpe', expiry: cfg.SESSION_MAX_HOURS * 3600, cookie: { path: '/', httpOnly: true, secure: isProd, sameSite: 'lax' } },
    { sessionName: 'psession', key: portalKey, cookieName: isProd ? '__Host-vpp' : 'vpp', expiry: 8 * 3600, cookie: { path: '/', httpOnly: true, secure: isProd, sameSite: 'strict' } },
  ] as any);

  app.decorateRequest('user', undefined);
  app.decorateRequest('actor', null as unknown as Actor);

  // Resolve the signed-in user on every request and enforce idle and absolute timeouts.
  app.addHook('preHandler', async (req) => {
    req.actor = { id: null, name: 'anonymous', role: '', ip: req.ip, ua: req.headers['user-agent'] };
    const uid = req.session.get('uid');
    if (!uid) return;
    const now = Date.now(), last = req.session.get('last') ?? 0, iat = req.session.get('iat') ?? 0;
    if (now - last > cfg.SESSION_IDLE_MINUTES * 60_000 || now - iat > cfg.SESSION_MAX_HOURS * 3_600_000) { req.session.delete(); return; }
    const u = await getUser(uid);
    // A password reset, role change or deactivation bumps session_epoch and ends existing sessions.
    if (!u || (req.session.get('epoch') ?? 0) !== u.epoch) { req.session.delete(); return; }
    req.user = u;
    req.actor = { id: u.id, name: `${u.name}, ${u.cred}`, role: u.role, ip: req.ip, ua: req.headers['user-agent'] };
    req.session.set('last', now);
  });

  const startSession = (req: FastifyRequest, u: { id: string; epoch: number }) => startUserSession(req, u);

  app.get('/auth/login', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    if (cfg.AUTH_MODE === 'dev') return reply.redirect('/dev-login.html');
    if (cfg.AUTH_MODE === 'local') { const b = String((req.query as any).back ?? ''); return reply.redirect('/login.html' + (/^#[\w-]*$/.test(b) ? b : '')); }
    const c = await client();
    const state = generators.state(), nonce = generators.nonce(), verifier = generators.codeVerifier();
    const back = typeof (req.query as any).back === 'string' && /^#[\w-]*$/.test((req.query as any).back) ? (req.query as any).back : '';
    req.session.set('oidc', { state, nonce, verifier, back });
    return reply.redirect(c.authorizationUrl({
      scope: 'openid profile email', response_mode: 'query', state, nonce,
      code_challenge: generators.codeChallenge(verifier), code_challenge_method: 'S256',
    }));
  });

  app.get('/auth/callback', { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply) => {
    const pending = req.session.get('oidc');
    if (!pending) return reply.redirect('/auth/login');
    const c = await client();
    const ts = await c.callback(`${cfg.APP_ORIGIN}/auth/callback`, c.callbackParams(req.raw), { state: pending.state, nonce: pending.nonce, code_verifier: pending.verifier });
    const cl = ts.claims() as Record<string, any>;
    if (cl.tid !== cfg.ENTRA_TENANT_ID) return reply.code(403).send('Wrong tenant');
    const roles: string[] = Array.isArray(cl.roles) ? cl.roles : [];
    const role = RANK.find((r) => roles.some((x) => ROLE_MAP[x] === r));
    const isAdmin = roles.includes('Psych.Admin');
    if (!role) {
      await tx((t) => audit(t, { id: null, name: String(cl.preferred_username ?? cl.oid), role: '', ip: req.ip, ua: req.headers['user-agent'] }, 'Sign-in denied', 'No Velox Psych EHR app role assigned'));
      return reply.redirect('/no-access.html');
    }
    const u = await tx(async (t) => {
      const r = await t.query(
        `INSERT INTO users(oid,email,name,cred,role,is_admin,last_login_at) VALUES ($1,$2,$3,$4,$5,$6,now())
         ON CONFLICT (oid) DO UPDATE SET email = EXCLUDED.email, name = EXCLUDED.name, role = EXCLUDED.role, is_admin = EXCLUDED.is_admin, last_login_at = now()
         RETURNING id, name, cred, role, active`,
        [cl.oid, cl.preferred_username ?? cl.email ?? null, cl.name ?? cl.preferred_username, DEFAULT_CRED[role], role, isAdmin],
      );
      const row = r.rows[0];
      await audit(t, { id: row.id, name: `${row.name}, ${row.cred}`, role: row.role, ip: req.ip, ua: req.headers['user-agent'] }, row.active ? 'Signed in' : 'Sign-in denied', row.active ? '' : 'User deactivated in app');
      return row;
    });
    req.session.set('oidc', undefined as any);
    if (!u.active) return reply.redirect('/no-access.html');
    forgetUser(u.id);
    const fresh = await getUser(u.id);
    startSession(req, { id: u.id, epoch: fresh?.epoch ?? 0 });
    return reply.redirect('/' + (pending.back || ''));
  });

  app.post('/auth/logout', async (req, reply) => {
    if (req.user) await tx((t) => audit(t, req.actor, 'Signed out'));
    req.session.delete();
    if (cfg.AUTH_MODE !== 'entra') return { redirect: '/signed-out.html' };
    const c = await client();
    return { redirect: c.endSessionUrl({ post_logout_redirect_uri: `${cfg.APP_ORIGIN}/signed-out.html` }) };
  });

  if (cfg.AUTH_MODE === 'dev') {
    app.log.warn('AUTH_MODE=dev: password-less sign-in as any seeded user is enabled. Never use with real patient data.');
    app.get('/auth/dev-users', async () => (await pool.query('SELECT id, name, cred, role FROM users WHERE active ORDER BY name')).rows);
    app.post('/auth/dev-login', async (req, reply) => {
      const id = (req.body as any)?.id;
      const u = await getUser(String(id));
      if (!u) return reply.code(400).send({ error: 'Unknown user' });
      startSession(req, u);
      await tx((t) => audit(t, { id: u.id, name: `${u.name}, ${u.cred}`, role: u.role, ip: req.ip, ua: req.headers['user-agent'] }, 'Signed in', 'Development sign-in'));
      return { ok: true };
    });
  }
}

/** Route guards */
export const requireUser = async (req: FastifyRequest, reply: FastifyReply) => {
  if (!req.user) return reply.code(401).send({ error: 'Your session has ended. Please sign in again.' });
};
export const requireRole = (...roles: User['role'][]) => async (req: FastifyRequest, reply: FastifyReply) => {
  if (!req.user) return reply.code(401).send({ error: 'Your session has ended. Please sign in again.' });
  if (!roles.includes(req.user.role)) return reply.code(403).send({ error: 'Your role does not allow this action.' });
};
export const requireAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
  if (!req.user) return reply.code(401).send({ error: 'Your session has ended. Please sign in again.' });
  if (!req.user.isAdmin) return reply.code(403).send({ error: 'Administrator access is required.' });
};
export const CLINICAL = ['MD', 'NP', 'THER'] as const;
export const SCHEDULING = ['MD', 'NP', 'THER', 'FRONT'] as const;
export const BILLING = ['BILL', 'FRONT'] as const;
export const PROVIDER = ['MD', 'NP'] as const;
