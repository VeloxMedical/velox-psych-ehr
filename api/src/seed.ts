import { cfg, isProd } from './config.js';
import { pool, tx } from './db.js';
import { migrate } from './migrate.js';
import { loadDemo } from './demo.js';
import { setTimeZone } from '../../shared/psych.js';
import { DEMO_IDS, DEMO_PORTAL } from './demo.js';

/** Development: creates tables and loads the demo data. In production use Settings → Load demo data. */
setTimeZone(cfg.CLINIC_TZ);
if (isProd) { console.error('Use Settings → Load demo data in production.'); process.exit(1); }
await migrate();
try {
  const r = await tx((c) => loadDemo(c, { id: null, name: 'System', role: '' }));
  // Development sign-in (AUTH_MODE=dev) needs an administrator; demo accounts are never admins in production.
  await pool.query('UPDATE users SET is_admin=true WHERE id=$1', [DEMO_IDS.md]);
  console.log(`Loaded ${r.patients} demo patients. Portal demo sign-in: ${DEMO_PORTAL.email} / ${DEMO_PORTAL.password}; invite code for Priya Natarajan: ${DEMO_PORTAL.inviteCode}`);
} catch (e: any) { console.log(e.message); }
await pool.end();
