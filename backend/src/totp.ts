/**
 * totp.ts
 *
 * Códigos de 6 cifras de una app de autenticación (Google Authenticator,
 * Authy…), según RFC 6238 (TOTP). Es el segundo factor de la sección
 * «Administración»: además de la contraseña, cada wallet administradora tiene
 * su propio secreto (ADMIN_TOTP_SECRET_<wallet>).
 *
 * Sin dependencias: HMAC-SHA1 del módulo `crypto` de Node (RFC 4226 / 6238).
 */

import crypto, { timingSafeEqual } from 'crypto';

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;

function base32Decode(input: string): Buffer {
  let bits = '';
  const cleaned = input.toUpperCase().replace(/=+$/, '');
  for (let i = 0; i < cleaned.length; i++) {
    const val = BASE32_ALPHABET.indexOf(cleaned[i]);
    if (val === -1) throw new Error(`carácter no válido en base32 en la posición ${i}`);
    bits += val.toString(2).padStart(5, '0');
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(parseInt(bits.slice(i, i + 8), 2));
  return Buffer.from(bytes);
}

function hotp(secret: Buffer, counter: number): string {
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac('sha1', secret).update(counterBuf).digest();
  const offset = hmac[hmac.length - 1] & 0x0f;
  const code =
    ((hmac[offset] & 0x7f) << 24) |
    ((hmac[offset + 1] & 0xff) << 16) |
    ((hmac[offset + 2] & 0xff) << 8) |
    (hmac[offset + 3] & 0xff);
  return (code % 1_000_000).toString().padStart(6, '0');
}

/** El código válido para `base32Secret` en el instante `atMs` (para pruebas y para el script de alta). */
export function totpCodeAt(base32Secret: string, atMs: number): string {
  return hotp(base32Decode(base32Secret), Math.floor(atMs / 1000 / STEP_SECONDS));
}

/**
 * Último contador ya gastado, por secreto. RFC 6238 §5.2: un código solo vale
 * una vez; sin esto, un código visto por encima del hombro seguiría valiendo
 * el resto de su ventana (~90 s). En memoria: tras reiniciar, como mucho un
 * código vuelve a valer lo que le quede de sus 30 s.
 */
const consumedCounters = new Map<string, number>();

/**
 * Comprueba un código de 6 cifras admitiendo ±windowSteps pasos de 30 s de
 * desfase de reloj, y lo gasta para que no se pueda volver a usar.
 */
export function verifyTotp(base32Secret: string, token: string, windowSteps = 1): boolean {
  if (!/^\d{6}$/.test(token) || !base32Secret) return false;
  let secret: Buffer;
  try {
    secret = base32Decode(base32Secret);
  } catch (err) {
    // Un secreto mal copiado (espacios, guiones) no puede tumbar la petición:
    // se rechaza el código y queda el motivo en el registro.
    console.error(JSON.stringify({
      level: 'error', module: 'admin', msg: 'el secreto del autenticador no es base32 válido (solo A-Z y 2-7)',
      error: err instanceof Error ? err.message : String(err),
    }));
    return false;
  }
  if (secret.length === 0) return false;

  const counter = Math.floor(Date.now() / 1000 / STEP_SECONDS);
  const lastConsumed = consumedCounters.get(base32Secret);
  const expected = Buffer.from(token, 'utf8');
  for (let delta = -windowSteps; delta <= windowSteps; delta++) {
    const candidateCounter = counter + delta;
    if (lastConsumed !== undefined && candidateCounter <= lastConsumed) continue;
    const candidate = Buffer.from(hotp(secret, candidateCounter), 'utf8');
    if (candidate.length === expected.length && timingSafeEqual(candidate, expected)) {
      consumedCounters.set(base32Secret, candidateCounter);
      return true;
    }
  }
  return false;
}

/** Solo para las pruebas: olvida qué códigos se han gastado. */
export function forgetConsumedTotpCodes() {
  consumedCounters.clear();
}

/** Secreto nuevo (160 bits en base32) para dar de alta un autenticador. */
export function generateTotpSecret(): string {
  let secret = '';
  for (const b of crypto.randomBytes(20)) secret += BASE32_ALPHABET[b % 32];
  return secret;
}
