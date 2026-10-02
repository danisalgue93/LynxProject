// El código del autenticador es el segundo candado de «Administración»: estas
// pruebas fijan el comportamiento de RFC 6238 y, sobre todo, que cada código
// sirve una sola vez.
import { afterEach, describe, expect, it, vi } from 'vitest';
import crypto from 'crypto';
import { generateTotpSecret, totpCodeAt, verifyTotp } from '../src/totp.js';

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** Generador independiente, para no comprobar la implementación consigo misma. */
function referenceCode(base32Secret: string, atMs = Date.now()): string {
  let bits = '';
  for (const ch of base32Secret) bits += BASE32.indexOf(ch).toString(2).padStart(5, '0');
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(atMs / 1000 / 30)));
  const hmac = crypto.createHmac('sha1', Buffer.from(bytes)).update(counter).digest();
  const o = hmac[hmac.length - 1] & 0x0f;
  const code = ((hmac[o] & 0x7f) << 24) | (hmac[o + 1] << 16) | (hmac[o + 2] << 8) | hmac[o + 3];
  return (code % 1_000_000).toString().padStart(6, '0');
}

afterEach(() => vi.useRealTimers());

describe('verifyTotp', () => {
  it('matches the RFC 6238 reference', () => {
    const secret = generateTotpSecret();
    const at = Date.now();
    expect(totpCodeAt(secret, at)).toBe(referenceCode(secret, at));
  });

  it('accepts the current code and rejects a wrong one', () => {
    const secret = generateTotpSecret();
    const good = referenceCode(secret);
    expect(verifyTotp(secret, good === '000000' ? '111111' : '000000')).toBe(false);
    expect(verifyTotp(secret, good)).toBe(true);
  });

  it('rejects malformed input and another secret’s code without throwing', () => {
    const secret = generateTotpSecret();
    for (const bad of ['', 'abcdef', '12345', '1234567', '12 34 56']) expect(verifyTotp(secret, bad)).toBe(false);
    expect(verifyTotp(secret, referenceCode(generateTotpSecret()))).toBe(false);
    expect(verifyTotp('no-es-base32!', '123456')).toBe(false);
  });

  it('accepts the same code only once', () => {
    const secret = generateTotpSecret();
    const code = referenceCode(secret);
    expect(verifyTotp(secret, code)).toBe(true);
    expect(verifyTotp(secret, code)).toBe(false);
  });

  it('tolerates 30 s of clock drift but not 90 s', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-30T10:00:15Z'));
    const secret = generateTotpSecret();
    expect(verifyTotp(secret, referenceCode(secret, Date.now() - 30_000))).toBe(true);
    const other = generateTotpSecret();
    expect(verifyTotp(other, referenceCode(other, Date.now() - 90_000))).toBe(false);
  });
});
