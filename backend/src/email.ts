/**
 * Avisos por correo a los responsables del proyecto, con Resend (https://resend.com).
 *
 * Desde 2026-12-14 solo se entra con wallet, así que el servidor ya no envía
 * correos a usuarios (verificación, recuperar contraseña). Solo avisa a los
 * operadores de problemas que necesitan a una persona, como el automatismo de
 * pagos sin SOL.
 *
 * Variables de entorno:
 *   RESEND_API_KEY — clave de Resend (re_...)
 *   EMAIL_FROM     — remitente, de un dominio verificado en Resend
 *   ALERT_EMAILS   — destinatarios de los avisos, separados por comas
 */

import { Resend } from 'resend';

/** Escape HTML special characters to prevent injection in email templates */
function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#x27;');
}

let resend: Resend | undefined;

/**
 * Lazily instantiate the Resend client on first use, so that importing this
 * module (e.g. at server startup) never throws when RESEND_API_KEY is unset.
 */
function getResendClient(): Resend {
  if (!resend) {
    resend = new Resend(process.env.RESEND_API_KEY);
  }
  return resend;
}

const FROM = process.env.EMAIL_FROM || 'Lynx Market <noreply@lynxmarket.io>';

function alertRecipients(): string[] {
  return (process.env.ALERT_EMAILS || '').split(',').map((e) => e.trim()).filter(Boolean);
}

function alertTemplate(title: string, lines: string[]): string {
  const body = lines.map((l) => `<p>${escapeHtml(l)}</p>`).join('\n    ');
  return `<!DOCTYPE html>
<html lang="es">
<head><meta charset="UTF-8" /><title>${escapeHtml(title)}</title></head>
<body style="margin:0;padding:24px;background:#0A0A0B;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;color:#E4E4E7;">
  <div style="max-width:520px;margin:0 auto;background:#0D0D0E;border:1px solid #27272A;border-radius:16px;padding:32px;">
    <div style="font-size:20px;font-weight:900;letter-spacing:0.15em;color:#00FFD1;margin-bottom:24px;">LYNX MARKET</div>
    <h1 style="font-size:18px;color:#fff;margin:0 0 12px;">${escapeHtml(title)}</h1>
    ${body}
    <p style="font-size:11px;color:#52525B;margin-top:24px;">Aviso automático del servidor de LYNX.</p>
  </div>
</body>
</html>`;
}

async function sendWithRetry(to: string[], subject: string, html: string, attempts = 3): Promise<void> {
  let lastError: unknown;
  for (let i = 0; i < attempts; i++) {
    try {
      const result = await getResendClient().emails.send({ from: FROM, to, subject, html });
      if (result.error) {
        throw new Error(`Resend error: ${result.error.message}`);
      }
      return;
    } catch (err) {
      lastError = err;
      if (i < attempts - 1) {
        await new Promise(r => setTimeout(r, 1000 * (i + 1))); // 1s, 2s
      }
    }
  }
  throw lastError;
}

/**
 * Envía un aviso a ALERT_EMAILS. Nunca lanza: un fallo de correo no debe
 * tumbar el automatismo. Devuelve si llegó a enviarse.
 */
export async function sendOperatorAlert(subject: string, lines: string[]): Promise<boolean> {
  const to = alertRecipients();
  if (!process.env.RESEND_API_KEY || to.length === 0) {
    console.warn(JSON.stringify({
      level: 'warn', module: 'email',
      msg: 'operator alert NOT emailed (RESEND_API_KEY or ALERT_EMAILS unset)', subject, lines,
    }));
    return false;
  }
  try {
    await sendWithRetry(to, `[LYNX] ${subject}`, alertTemplate(subject, lines));
    return true;
  } catch (err: any) {
    console.error(JSON.stringify({ level: 'error', module: 'email', msg: 'operator alert failed', subject, err: err?.message }));
    return false;
  }
}

export function isEmailConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY);
}
