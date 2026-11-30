import { describe, it, expect, beforeAll } from 'vitest';
import { randomBytes } from 'node:crypto';

let L: typeof import('../src/localauth.js');
beforeAll(async () => {
  Object.assign(process.env, { NODE_ENV: 'test', SESSION_KEY: randomBytes(32).toString('base64'), DATABASE_URL: 'postgres://x@localhost/x', AUTH_MODE: 'local' });
  L = await import('../src/localauth.js');
});

describe('local authentication helpers', () => {
  it('hashes and verifies passwords with scrypt', async () => {
    const h = await L.hashPassword('correct horse battery staple');
    expect(h).toMatch(/^scrypt\$/);
    expect(await L.verifyPassword('correct horse battery staple', h)).toBe(true);
    expect(await L.verifyPassword('Correct horse battery staple', h)).toBe(false);
    expect(await L.verifyPassword('anything', null)).toBe(false);
    expect(await L.hashPassword('same')).not.toBe(await L.hashPassword('same'));
  });
  it('applies the password policy', () => {
    expect(L.passwordProblem('short')).toMatch(/12/);
    expect(L.passwordProblem('passwordpassword')).toBeTruthy();
    expect(L.passwordProblem('kokundaye-wound-2026', 'kokundaye')).toBeTruthy();
    expect(L.passwordProblem('aaaaaaaaaaaaaa')).toBeTruthy();
    expect(L.passwordProblem('river maple lantern 42')).toBeNull();
    expect(L.tempPassword()).toMatch(/^[A-Za-z0-9]{4}(-[A-Za-z0-9]{4}){3}$/);
    expect(L.passwordProblem(L.tempPassword())).toBeNull();
  });
  it('matches the RFC 6238 TOTP test vector and tolerates one step of drift', () => {
    const secret = L.base32(Buffer.from('12345678901234567890'));
    expect(secret).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(L.totp(secret, 1)).toBe('287082');           // T = 59 s
    expect(L.totp(secret, 37037036)).toBe('081804');    // T = 1111111109 s
    const now = 1111111109 * 1000;
    expect(L.checkTotp(secret, '081804', now)).toBe(37037036);
    expect(L.checkTotp(secret, L.totp(secret, 37037037), now)).toBe(37037037);
    expect(L.checkTotp(secret, L.totp(secret, 37037039), now)).toBeNull();
    expect(L.checkTotp(secret, 'abc', now)).toBeNull();
    expect(L.unbase32(secret).toString()).toBe('12345678901234567890');
    expect(L.otpauthUrl(secret, 'eruiz')).toContain('issuer=Velox%20Psych%20EHR');
  });
  it('seals the MFA secret with AES-GCM and detects tampering', () => {
    const s = L.newTotpSecret(), sealed = L.sealSecret(s);
    expect(sealed).not.toContain(s);
    expect(L.openSecret(sealed)).toBe(s);
    const parts = sealed.split('.'); parts[3] = Buffer.from('x'.repeat(32)).toString('base64url');
    expect(() => L.openSecret(parts.join('.'))).toThrow();
  });
});
