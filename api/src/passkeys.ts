import {
  generateRegistrationOptions, verifyRegistrationResponse, generateAuthenticationOptions, verifyAuthenticationResponse,
  type AuthenticatorTransportFuture,
} from '@simplewebauthn/server';
import { cfg } from './config.js';
import { pool } from './db.js';

/**
 * Passkeys (WebAuthn) as the second sign-in step, in place of an authenticator code. The relying party is
 * the app's own origin (APP_ORIGIN), so a passkey made for wehr.veloxmedicalcenter.com only works there.
 * User verification (Face ID, fingerprint or device PIN) is required.
 */
const origin = () => cfg.APP_ORIGIN;
const rpID = () => new URL(cfg.APP_ORIGIN).hostname;
const RP_NAME = 'Velox Psych EHR';
export const CHALLENGE_TTL = 5 * 60_000;

const rows = async (userId: string) =>
  (await pool.query('SELECT id, credential_id, public_key, counter, transports, name FROM passkeys WHERE user_id=$1', [userId])).rows;

export async function countFor(userId: string) {
  return (await pool.query('SELECT count(*)::int n FROM passkeys WHERE user_id=$1', [userId])).rows[0].n as number;
}

export async function list(userId: string) {
  return (await pool.query('SELECT id, name, device_type, backed_up, created_at, last_used_at FROM passkeys WHERE user_id=$1 ORDER BY created_at', [userId])).rows
    .map((r) => ({ id: r.id, name: r.name, synced: r.device_type === 'multiDevice' || r.backed_up, createdAt: r.created_at, lastUsedAt: r.last_used_at }));
}

export async function registrationOptions(user: { id: string; username: string; name: string }) {
  const existing = await rows(user.id);
  return generateRegistrationOptions({
    rpName: RP_NAME, rpID: rpID(), userName: user.username || user.name, userDisplayName: user.name,
    userID: new TextEncoder().encode(user.id), attestationType: 'none',
    excludeCredentials: existing.map((r) => ({ id: r.credential_id, transports: r.transports as AuthenticatorTransportFuture[] })),
    authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
  });
}

/** Verifies a new passkey and stores it. Returns the stored row's id and name, or null if not verified. */
export async function register(userId: string, challenge: string, response: any, name: string) {
  const v = await verifyRegistrationResponse({ response, expectedChallenge: challenge, expectedOrigin: origin(), expectedRPID: rpID(), requireUserVerification: true });
  if (!v.verified || !v.registrationInfo) return null;
  const { credential, credentialDeviceType, credentialBackedUp } = v.registrationInfo;
  const r = await pool.query(`INSERT INTO passkeys(user_id, credential_id, public_key, counter, transports, device_type, backed_up, name)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id, name`,
    [userId, credential.id, Buffer.from(credential.publicKey), credential.counter, credential.transports ?? [], credentialDeviceType, credentialBackedUp, name]);
  return r.rows[0] as { id: string; name: string };
}

export async function authOptions(userId: string) {
  const creds = await rows(userId);
  if (!creds.length) return null;
  return generateAuthenticationOptions({
    rpID: rpID(), userVerification: 'required',
    allowCredentials: creds.map((r) => ({ id: r.credential_id, transports: r.transports as AuthenticatorTransportFuture[] })),
  });
}

/** Checks a sign-in assertion against the user's own passkeys. Returns the passkey used, or null. */
export async function verifyAuth(userId: string, challenge: string, response: any) {
  const cred = (await rows(userId)).find((r) => r.credential_id === response?.id);
  if (!cred) return null;
  const v = await verifyAuthenticationResponse({
    response, expectedChallenge: challenge, expectedOrigin: origin(), expectedRPID: rpID(), requireUserVerification: true,
    credential: { id: cred.credential_id, publicKey: new Uint8Array(cred.public_key), counter: Number(cred.counter), transports: cred.transports },
  });
  if (!v.verified) return null;
  await pool.query('UPDATE passkeys SET counter=$2, last_used_at=now() WHERE id=$1', [cred.id, v.authenticationInfo.newCounter]);
  return { id: cred.id as string, name: cred.name as string };
}
