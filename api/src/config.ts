import { z } from 'zod';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const Env = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  // staging: demo data only; shows a banner and keeps Stedi and DoseSpot out of production
  APP_ENV: z.enum(['production', 'staging']).default('production'),
  // Git commit the image was built from (set by the Docker build); reported by /healthz
  APP_VERSION: z.string().default('dev'),
  PORT: z.coerce.number().default(8080),
  APP_ORIGIN: z.string().url().default('http://localhost:8080'),
  DATABASE_URL: z.string().min(1),
  DATABASE_SSL: z.enum(['require', 'disable']).default('disable'),
  SESSION_KEY: z.string().min(44, 'SESSION_KEY must be 32 random bytes, base64 encoded'),
  // Automatic sign-out after inactivity (HIPAA automatic logoff) and the longest a session may last.
  SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(60).default(30),
  SESSION_MAX_HOURS: z.coerce.number().int().min(1).max(24).default(12),
  AUTH_MODE: z.enum(['local', 'entra', 'dev']).default('local'),
  MFA_REQUIRED: z.enum(['true', 'false']).default('true'),
  // National Library of Medicine Clinical Tables service (RxTerms drug names, drug ingredients)
  DRUG_API_BASE: z.string().url().default('https://clinicaltables.nlm.nih.gov/api'),
  // Stedi clearinghouse. simulate: built-in simulated payer responses (staging, training, tests; never production).
  // test: Stedi test API key (mock payer responses). production: live payers.
  STEDI_MODE: z.enum(['simulate', 'test', 'production']).default('simulate'),
  STEDI_API_KEY: z.string().optional(),
  STEDI_WEBHOOK_SECRET: z.string().min(24).optional(),
  STEDI_BASE_URL: z.string().url().default('https://healthcare.us.stedi.com'),
  STEDI_CLAIMS_URL: z.string().url().default('https://claims.us.stedi.com'),
  // AI scribe: note drafting (Anthropic Claude API, under a BAA) and live transcription (Azure AI Speech, under the Microsoft BAA)
  AI_PROVIDER: z.enum(['off', 'anthropic', 'simulate']).default('off'),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_BASE_URL: z.string().url().default('https://api.anthropic.com'),
  AI_MODEL: z.string().default('claude-sonnet-5-5'),
  SPEECH_REGION: z.string().optional(),
  SPEECH_KEY: z.string().optional(),
  /** Azure Maps account unique ID (x-ms-client-id). Address lookup signs in with the app's managed identity. */
  MAPS_CLIENT_ID: z.string().optional(),
  // Patient portal: separate sign-in for patients; idle sign-out in minutes
  PORTAL_ENABLED: z.enum(['true', 'false']).default('true'),
  PORTAL_IDLE_MINUTES: z.coerce.number().int().min(5).max(60).default(15),
  SETUP_TOKEN: z.string().min(16).optional(),
  LOCKOUT_ATTEMPTS: z.coerce.number().default(5),
  LOCKOUT_MINUTES: z.coerce.number().default(15),
  ENTRA_TENANT_ID: z.string().optional(),
  ENTRA_CLIENT_ID: z.string().optional(),
  ENTRA_CLIENT_SECRET: z.string().optional(),
  STORAGE_DRIVER: z.enum(['azure', 'local']).default('local'),
  STORAGE_ACCOUNT_URL: z.string().optional(),       // https://<acct>.blob.core.windows.net (managed identity)
  STORAGE_CONNECTION_STRING: z.string().optional(), // Azurite / local only
  STORAGE_CONTAINER: z.string().default('phi'),
  LOCAL_FILE_DIR: z.string().default('./data/files'),
  CLINIC_TZ: z.string().default('America/Chicago'),
  LOG_LEVEL: z.string().default('info'),
});

// Empty values (e.g. `SETUP_TOKEN=` in .env) count as not set.
const parsed = Env.safeParse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== '')));
if (!parsed.success) {
  console.error('Invalid configuration:', parsed.error.flatten().fieldErrors);
  process.exit(1);
}
export const cfg = parsed.data;
export const isProd = cfg.NODE_ENV === 'production';
export const isStaging = cfg.APP_ENV === 'staging';

if (isProd && cfg.AUTH_MODE === 'dev') throw new Error('AUTH_MODE=dev is not allowed in production');
if (isProd && cfg.AUTH_MODE === 'local' && cfg.MFA_REQUIRED !== 'true') throw new Error('MFA_REQUIRED must be true in production');
if (isProd && cfg.STORAGE_DRIVER !== 'azure') throw new Error('STORAGE_DRIVER must be azure in production');
if (isProd && !cfg.APP_ORIGIN.startsWith('https://')) throw new Error('APP_ORIGIN must be https in production');
if (isProd && cfg.STEDI_MODE === 'simulate' && cfg.APP_ENV === 'production') throw new Error('STEDI_MODE=simulate is not allowed in production');
if (cfg.APP_ENV === 'staging' && cfg.STEDI_MODE === 'production') throw new Error('Staging never sends claims to live payers: use STEDI_MODE=simulate or test');
if (isProd && cfg.AI_PROVIDER === 'simulate' && cfg.APP_ENV === 'production') throw new Error('AI_PROVIDER=simulate is not allowed in production');
if (cfg.AUTH_MODE === 'entra' && !(cfg.ENTRA_TENANT_ID && cfg.ENTRA_CLIENT_ID && cfg.ENTRA_CLIENT_SECRET))
  throw new Error('ENTRA_TENANT_ID, ENTRA_CLIENT_ID and ENTRA_CLIENT_SECRET are required when AUTH_MODE=entra');

/** Repository root: the folder that holds shared/psych.js and web/. Works from src (tsx) and dist (node). */
export const repoRoot = (() => {
  let d = dirname(fileURLToPath(import.meta.url));
  for (let i = 0; i < 6; i++) {
    if (existsSync(join(d, 'web', 'index.html')) && existsSync(join(d, 'shared', 'psych.js'))) return d;
    d = resolve(d, '..');
  }
  throw new Error('Could not find web/ and shared/ folders');
})();
