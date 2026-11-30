import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes, randomInt, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { cfg } from './config.js';

/* ---------- passwords: scrypt (memory-hard), per-user salt, constant-time compare ---------- */
const scrypt = promisify(scryptCb) as (pw: string, salt: Buffer, len: number, opts: object) => Promise<Buffer>;
const N = 32768, r = 8, p = 1, KEYLEN = 32, MAXMEM = 64 * 1024 * 1024;

export async function hashPassword(pw: string) {
  const salt = randomBytes(16);
  const h = await scrypt(pw, salt, KEYLEN, { N, r, p, maxmem: MAXMEM });
  return `scrypt$${N}$${r}$${p}$${salt.toString('base64')}$${h.toString('base64')}`;
}
const DUMMY = 'scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
/** Verifies a password. Always does the same amount of work, even for unknown users. */
export async function verifyPassword(pw: string, stored: string | null | undefined) {
  const parts = (stored || DUMMY).split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, n, rr, pp, salt, hash] = parts;
  const expected = Buffer.from(hash, 'base64');
  const got = await scrypt(pw, Buffer.from(salt, 'base64'), expected.length, { N: +n, r: +rr, p: +pp, maxmem: MAXMEM });
  return !!stored && got.length === expected.length && timingSafeEqual(got, expected);
}

const COMMON = ['password', '123456', 'qwerty', 'letmein', 'welcome', 'admin', 'iloveyou', 'monkey', 'dragon', 'abc123', 'velox', 'psych', 'houston', 'medical', 'summer', 'winter', 'football', 'baseball'];
/** NIST SP 800-63B style: length over composition rules, block obvious and personal passwords. */
export function passwordProblem(pw: string, username = '', name = '') {
  if (typeof pw !== 'string' || pw.length < 12) return 'Use at least 12 characters. A short phrase is easiest to remember.';
  if (pw.length > 128) return 'Use 128 characters or fewer.';
  const low = pw.toLowerCase();
  if (/^(.{1,4})\1+$/.test(pw)) return 'Do not use a short repeated pattern.';
  // Too common if what is left after removing common words, digits and symbols is short.
  let rest = low.replace(/[^a-z]/g, '');
  for (const c of COMMON) rest = rest.split(c).join('');
  if (rest.length < 6) return 'That password is too common. Add some less predictable words.';
  const u = username.toLowerCase().split('@')[0];
  if (u.length >= 3 && low.includes(u)) return 'Do not include your username.';
  if (name.split(/\s+/).some((x) => x.length >= 4 && low.includes(x.toLowerCase()))) return 'Do not include your name.';
  return null;
}
/** Temporary password an administrator reads to the user once, e.g. "K7QM-W2XP-9RTD-HV4C". */
export function tempPassword() {
  const A = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return Array.from({ length: 4 }, () => Array.from({ length: 4 }, () => A[randomInt(A.length)]).join('')).join('-');
}

/* ---------- authenticator-app codes (TOTP, RFC 6238) ---------- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function base32(buf: Buffer) {
  let bits = 0, val = 0, out = '';
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += B32[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += B32[(val << (5 - bits)) & 31];
  return out;
}
export function unbase32(s: string) {
  let bits = 0, val = 0; const out: number[] = [];
  for (const c of s.replace(/=+$/, '').toUpperCase()) { const i = B32.indexOf(c); if (i < 0) continue; val = (val << 5) | i; bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
export const newTotpSecret = () => base32(randomBytes(20));
export function totp(secret: string, step: number) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String(((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000)).padStart(6, '0');
}
/** Returns the matching time step (±1 step of clock drift), or null. Callers reject steps already used. */
export function checkTotp(secret: string, code: string, now = Date.now()) {
  if (!/^\d{6}$/.test(code || '')) return null;
  const step = Math.floor(now / 30000);
  for (const s of [step, step - 1, step + 1]) {
    const a = Buffer.from(totp(secret, s)), b = Buffer.from(code);
    if (timingSafeEqual(a, b)) return s;
  }
  return null;
}
export const otpauthUrl = (secret: string, account: string, issuer = 'Velox Psych EHR') =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

/* ---------- MFA secrets are encrypted at rest (AES-256-GCM, key derived from the session key) ---------- */
const mfaKey = () => Buffer.from(hkdfSync('sha256', Buffer.from(cfg.SESSION_KEY, 'base64'), Buffer.alloc(0), 'velox-mfa-secret', 32));
export function sealSecret(plain: string) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', mfaKey(), iv);
  const ct = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
  return `v1.${iv.toString('base64')}.${c.getAuthTag().toString('base64')}.${ct.toString('base64')}`;
}
export function openSecret(sealed: string) {
  const [v, iv, tag, ct] = sealed.split('.');
  if (v !== 'v1') throw new Error('Unknown secret format');
  const d = createDecipheriv('aes-256-gcm', mfaKey(), Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64')), d.final()]).toString('utf8');
}
