import { NextRequest, NextResponse } from 'next/server';
import { rateLimit } from '@/lib/rate-limit';
import { auditLog, clientKey, getAdminPasswordHash, notifyRateLimitHit, verifySecret } from '@/lib/security';
import { isTotpConfigured } from '@/lib/totp';
import { getSession } from '@/lib/session';

/**
 * First factor: the admin password.
 *
 * This route used to mint a random OTP, hash it into an in-memory store, and
 * deliver it over Telegram. That is gone: TOTP from the operator's authenticator
 * is now the only second factor (see verify-otp), so there is nothing to send —
 * the code already exists on their phone. The route's remaining job is to check
 * the password before the UI asks for the code.
 *
 * Removing the Telegram hop also removed the failure it caused: the response
 * header carried an em dash, which is not encodable in an HTTP header
 * (ByteString/latin-1), so with ADMIN_DEV_MODE=true this route threw and
 * answered 500 to *every* login attempt.
 */
export async function POST(req: NextRequest) {
  const key = clientKey(req);
  if (!rateLimit(`password:${key}`, 5, 15 * 60 * 1000)) {
    notifyRateLimitHit('password', key, 15 * 60 * 1000);
    return NextResponse.json({ error: 'Demasiados intentos. Espera 15 minutos y vuelve a probar.' }, { status: 429 });
  }

  let body;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Petición mal formada' }, { status: 400 });
  }
  const { password } = body;

  // Throws with an actionable message if ADMIN_PASSWORD is missing, blanked by
  // .env `$` expansion, or stored as plaintext (see getAdminPasswordHash).
  const expected = getAdminPasswordHash();

  if (typeof password !== 'string' || !(await verifySecret(password, expected))) {
    auditLog('login.failed', { key, factor: 'password' });
    return NextResponse.json({ error: 'Contraseña incorrecta' }, { status: 401 });
  }

  // Fail here rather than after the password is accepted: an admin panel with no
  // second factor must not be enterable at all.
  if (!isTotpConfigured()) {
    auditLog('login.misconfigured', { key, reason: 'ADMIN_TOTP_SECRET is not set' });
    return NextResponse.json(
      {
        error:
          'Este panel no tiene configurado el código de verificación. Define ADMIN_TOTP_SECRET (mira .env.example) antes de entrar.',
      },
      { status: 500 }
    );
  }

  // Issue a short-lived first-factor proof (audit cripto-H1): verify-otp will
  // require this before it will create the admin session, so possession of the
  // TOTP secret alone is not enough to log in — the password must have been
  // verified in the same sequence. Any pre-existing admin flag is cleared so this
  // cookie only ever represents "password ok, awaiting TOTP".
  const session = await getSession();
  await session.destroy();
  const preAuthSession = await getSession();
  preAuthSession.admin = false;
  preAuthSession.preAuth = true;
  preAuthSession.preAuthAt = Date.now();
  await preAuthSession.save();

  auditLog('login.password_ok', { key });
  return NextResponse.json({ ok: true, factor: 'totp' });
}
