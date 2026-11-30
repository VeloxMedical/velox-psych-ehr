import Fastify from 'fastify';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { ZodError } from 'zod';
import { join } from 'node:path';
import { cfg, isProd, repoRoot } from './config.js';
import { pool, HttpError } from './db.js';
import { migrate } from './migrate.js';
import { registerAuth } from './auth.js';
import { registerPatientAccess } from './access.js';
import { coreRoutes } from './routes/core.js';
import { patientRoutes } from './routes/patients.js';
import { scheduleRoutes } from './routes/schedule.js';
import { noteRoutes } from './routes/notes.js';
import { clinicalRoutes } from './routes/clinical.js';
import { billingRoutes } from './routes/billing.js';
import { portalRoutes } from './routes/portal.js';
import { accountRoutes } from './routes/account.js';
import { erxRoutes } from './routes/erx.js';
import { faxRxRoutes } from './routes/faxrx.js';
import { FRAME_ORIGINS } from './dosespot.js';
import { setTimeZone } from '../../shared/psych.js';

setTimeZone(cfg.CLINIC_TZ);

/** Azure AI Speech (live transcription) connects from the browser over HTTPS and WebSocket. */
const speechOrigins = () => cfg.SPEECH_REGION ? [`https://${cfg.SPEECH_REGION}.stt.speech.microsoft.com`, `wss://${cfg.SPEECH_REGION}.stt.speech.microsoft.com`, `https://${cfg.SPEECH_REGION}.api.cognitive.microsoft.com`] : [];

export async function build() {
  const app = Fastify({
    trustProxy: true,
    bodyLimit: 8 * 1024 * 1024,
    logger: {
      level: cfg.LOG_LEVEL,
      // Never log bodies, cookies or query strings: they can contain PHI.
      serializers: { req: (r) => ({ method: r.method, url: r.url.split('?')[0], id: r.id }), res: (r) => ({ statusCode: r.statusCode }) },
      redact: ['req.headers.cookie', 'req.headers.authorization'],
    },
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"], scriptSrc: ["'self'"], styleSrc: ["'self'", "'unsafe-inline'"], imgSrc: ["'self'", 'data:', 'blob:'],
        mediaSrc: ["'self'", 'blob:'],
        fontSrc: ["'self'"], connectSrc: ["'self'", ...speechOrigins()], frameAncestors: ["'none'"], formAction: ["'self'", 'https://login.microsoftonline.com'],
        frameSrc: ["'self'", ...FRAME_ORIGINS], objectSrc: ["'none'"], baseUri: ["'self'"], upgradeInsecureRequests: isProd ? [] : null,
      },
    },
    hsts: isProd ? { maxAge: 31536000, includeSubDomains: true } : false,
    referrerPolicy: { policy: 'no-referrer' },
  });
  await app.register(rateLimit, { max: 600, timeWindow: '1 minute' });

  // CSRF defence for cookie sessions: state-changing requests must come from our own page.
  app.addHook('onRequest', async (req, reply) => {
    if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
    if (!req.url.startsWith('/api/') && !req.url.startsWith('/auth/')) return;
    if (req.url.startsWith('/api/stedi/webhook')) return; // server-to-server, authenticated by shared secret (no cookies)
    const origin = req.headers.origin;
    if (req.headers['x-requested-with'] !== 'velox' || (origin && origin !== cfg.APP_ORIGIN))
      return reply.code(403).send({ error: 'Cross-site request blocked' });
  });
  app.addHook('onSend', async (req, reply) => {
    if (req.url.startsWith('/api/')) reply.header('Cache-Control', 'no-store');
  });

  app.setErrorHandler((err: any, req, reply) => {
    if (err instanceof ZodError) {
      const i = err.issues[0];
      return reply.code(400).send({ error: `${i.path.join('.') || 'Request'}: ${i.message}`, issues: err.issues.slice(0, 10) });
    }
    if (err instanceof HttpError) return reply.code(err.status).send({ error: err.message, ...err.extra });
    if (err.code === 'P0001' || err.code === 'P0002') return reply.code(409).send({ error: 'This record is locked and cannot be changed.' });
    if (err.statusCode && err.statusCode < 500) return reply.code(err.statusCode).send({ error: err.message });
    req.log.error({ err: { message: err.message, code: err.code, stack: err.stack } }, 'unhandled error');
    return reply.code(500).send({ error: 'Something went wrong. The error has been logged.' });
  });
  await registerAuth(app);
  registerPatientAccess(app);
  await app.register(coreRoutes);
  await app.register(patientRoutes);
  await app.register(scheduleRoutes);
  await app.register(noteRoutes);
  await app.register(clinicalRoutes);
  await app.register(billingRoutes);
  await app.register(portalRoutes);
  await app.register(accountRoutes);
  await app.register(erxRoutes);
  await app.register(faxRxRoutes);

  app.get('/favicon.ico', async (_req, reply) => reply.code(204).send());
  app.get('/healthz', async () => { await pool.query('SELECT 1'); return { ok: true, version: cfg.APP_VERSION, env: cfg.APP_ENV }; });

  await app.register(fastifyStatic, { root: join(repoRoot, 'web'), prefix: '/', index: ['index.html'] });
  await app.register(fastifyStatic, { root: join(repoRoot, 'shared'), prefix: '/shared/', decorateReply: false });

  return app;
}

if (process.argv[1]?.match(/server\.(ts|js)$/)) {
  const app = await build();
  if (process.env.RUN_MIGRATIONS !== 'false') await migrate((m) => app.log.info(m));
  await app.listen({ port: cfg.PORT, host: '0.0.0.0' });
  const stop = async () => { await app.close(); await pool.end(); process.exit(0); };
  process.on('SIGTERM', stop); process.on('SIGINT', stop);
}
