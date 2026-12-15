/**
 * adminRoutes.ts
 *
 * Sección «Administración» de la web (sustituye al antiguo panel aparte).
 *
 *  1. Solo la ven las wallets que son firmantes de la firma múltiple del
 *     programa; se lee de la cadena, no de una lista del servidor.
 *  2. Para entrar, cada wallet pone SU contraseña y el código de SU
 *     autenticador (ADMIN_PASSWORD_HASH_<wallet> y ADMIN_TOTP_SECRET_<wallet>;
 *     se dan de alta con `npm run configurar-admin`). Queda abierta hasta que
 *     se cierra sesión en la web.
 *  3. Dentro, lista los mercados que esperan resultado y las propuestas
 *     abiertas. Proponer, confirmar y rechazar se firman con Phantom en el
 *     navegador: este servidor no guarda ninguna clave de administrador ni
 *     firma nada.
 *
 * La seguridad de verdad está en la cadena: un mercado solo se resuelve con la
 * firma de las dos wallets. La contraseña y el autenticador son un segundo
 * candado por si alguien usa tu ordenador con Phantom desbloqueado.
 */

import { Router, type Request, type Response, type CookieOptions } from 'express';
import bcrypt from 'bcryptjs';
import { createHash, randomBytes } from 'crypto';
import { z } from 'zod';
import {
  fetchMultisigInfo,
  fetchOpenResolutionProposals,
  fetchRiskLimits,
  getConfigAdminAddress,
  getTreasuryAddress,
  invalidateAdminChainCache,
  listIndexedMarkets,
  listOpenRiskLimitProposals,
} from './chain.js';
import { forgetConsumedTotpCodes, verifyTotp } from './totp.js';

export const ADMIN_COOKIE_NAME = 'lynx_admin';

export type AdminSessionUser = { userId: string; wallet: string | undefined };

type AdminRouterDeps = {
  /** Usuario con sesión iniciada, o null tras haber respondido ya 401. */
  sessionUser: (req: Request, res: Response) => AdminSessionUser | null;
  cookieSecure: boolean;
  /** Lo mismo que dura la sesión de la web: se cierra con ella. */
  cookieMaxAgeMs: number;
};

const adminLog = (msg: string, data: Record<string, unknown> = {}) =>
  console.log(JSON.stringify({ level: 'info', module: 'admin', msg, ...data }));

// --- Credenciales de cada wallet ---------------------------------------------

const BCRYPT_HASH = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

function credentialsFor(wallet: string): { passwordHash: string; totpSecret: string } | null {
  const passwordHash = process.env[`ADMIN_PASSWORD_HASH_${wallet}`]?.trim();
  const totpSecret = process.env[`ADMIN_TOTP_SECRET_${wallet}`]?.trim();
  if (!passwordHash || !totpSecret || !BCRYPT_HASH.test(passwordHash)) return null;
  return { passwordHash, totpSecret };
}

// --- Intentos fallidos: 5 cada 15 minutos por wallet ---------------------------

const MAX_FAILURES = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const failures = new Map<string, number[]>();

function recentFailures(wallet: string): number[] {
  const cutoff = Date.now() - FAILURE_WINDOW_MS;
  const list = (failures.get(wallet) ?? []).filter((t) => t > cutoff);
  failures.set(wallet, list);
  return list;
}

// --- Accesos abiertos ------------------------------------------------------------
// Cookie httpOnly con un valor aleatorio; aquí solo se guarda su huella. En
// memoria: si el servidor se reinicia, hay que volver a poner contraseña y código.

// expiresAt: el mismo plazo que la cookie (lo que dura la sesión de la web), para
// que un acceso olvidado no quede abierto para siempre en el servidor.
type Unlock = { userId: string; wallet: string; expiresAt: number };
const unlocks = new Map<string, Unlock>();

const fingerprint = (token: string) => createHash('sha256').update(token).digest('hex');

function readCookie(req: Request, name: string): string | undefined {
  const header = req.headers.cookie;
  if (!header) return undefined;
  const prefix = `${name}=`;
  const found = header.split(';').map((c) => c.trim()).find((c) => c.startsWith(prefix));
  return found ? decodeURIComponent(found.slice(prefix.length)) : undefined;
}

/** Al cerrar sesión en la web se cierra también la administración. */
export function revokeAdminUnlocks(userId: string) {
  for (const [key, entry] of unlocks) {
    if (entry.userId === userId) unlocks.delete(key);
  }
}

function adminCookieBase(secure: boolean): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'strict', path: '/admin' };
}

/** Borra la cookie de administración (sin maxAge: Express la caduca con `expires`). */
export function clearAdminCookie(res: Response, secure: boolean) {
  res.clearCookie(ADMIN_COOKIE_NAME, adminCookieBase(secure));
}

/** Solo para las pruebas. */
export function resetAdminStateForTests() {
  unlocks.clear();
  failures.clear();
  forgetConsumedTotpCodes();
}

// ---------------------------------------------------------------------------------

export function createAdminRouter(deps: AdminRouterDeps): Router {
  const router = Router();
  const cookieOptions: CookieOptions = { ...adminCookieBase(deps.cookieSecure), maxAge: deps.cookieMaxAgeMs };

  /** ¿Es esta wallet firmante de la firma múltiple? Consulta la cadena (con caché). */
  async function isSigner(wallet: string | undefined): Promise<boolean> {
    if (!wallet) return false;
    const multisig = await fetchMultisigInfo();
    return multisig.signers.includes(wallet);
  }

  function currentUnlock(req: Request, who: AdminSessionUser): Unlock | null {
    const token = readCookie(req, ADMIN_COOKIE_NAME);
    if (!token) return null;
    const key = fingerprint(token);
    const entry = unlocks.get(key);
    if (entry && entry.expiresAt <= Date.now()) {
      unlocks.delete(key);
      return null;
    }
    if (!entry || entry.userId !== who.userId || entry.wallet !== who.wallet) return null;
    return entry;
  }

  const chainUnavailable = (res: Response, err: unknown) => {
    adminLog('no se pudo leer la cadena', { error: err instanceof Error ? err.message : String(err) });
    res.status(503).json({ error: 'No se ha podido consultar la cadena de Solana. Vuelve a probar en unos segundos.' });
  };

  // ¿Enseñar el menú «Administración»? ¿Está ya abierta?
  router.get('/admin/access', async (req, res) => {
    const who = deps.sessionUser(req, res);
    if (!who) return;
    let admin: boolean;
    try {
      admin = await isSigner(who.wallet);
    } catch (err) {
      chainUnavailable(res, err);
      return;
    }
    res.json({
      isAdmin: admin,
      configured: admin && !!who.wallet && credentialsFor(who.wallet) !== null,
      unlocked: admin && currentUnlock(req, who) !== null,
    });
  });

  // Contraseña + código del autenticador de ESTA wallet.
  router.post('/admin/unlock', async (req, res) => {
    const who = deps.sessionUser(req, res);
    if (!who) return;
    const body = z.object({
      password: z.string().min(1).max(200),
      code: z.string().trim().regex(/^\d{6}$/),
    }).safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: 'Escribe la contraseña y el código de 6 cifras del autenticador.' });
      return;
    }
    const wallet = who.wallet;
    try {
      if (!wallet || !(await isSigner(wallet))) {
        res.status(403).json({ error: 'Esta wallet no es administradora.' });
        return;
      }
    } catch (err) {
      chainUnavailable(res, err);
      return;
    }
    const credentials = credentialsFor(wallet);
    if (!credentials) {
      res.status(503).json({
        error: 'Esta wallet todavía no tiene contraseña ni autenticador en el servidor. Dalos de alta con «npm run configurar-admin» en la carpeta backend.',
      });
      return;
    }
    if (recentFailures(wallet).length >= MAX_FAILURES) {
      res.status(429).json({ error: 'Demasiados intentos fallidos. Espera 15 minutos y vuelve a probar.' });
      return;
    }

    const fail = (reason: string, message: string) => {
      recentFailures(wallet).push(Date.now());
      adminLog('acceso a administración rechazado', { wallet, reason });
      res.status(401).json({ error: message });
    };
    if (!(await bcrypt.compare(body.data.password, credentials.passwordHash))) {
      fail('contraseña', 'Contraseña incorrecta.');
      return;
    }
    // El código solo se gasta si la contraseña es buena.
    if (!verifyTotp(credentials.totpSecret, body.data.code)) {
      fail('código', 'Código del autenticador incorrecto o caducado.');
      return;
    }

    failures.delete(wallet);
    const token = randomBytes(32).toString('base64url');
    const now = Date.now();
    for (const [key, entry] of unlocks) {
      if (entry.expiresAt <= now) unlocks.delete(key);
    }
    unlocks.set(fingerprint(token), { userId: who.userId, wallet, expiresAt: now + deps.cookieMaxAgeMs });
    res.cookie(ADMIN_COOKIE_NAME, token, cookieOptions);
    adminLog('administración abierta', { wallet });
    res.json({ ok: true });
  });

  router.post('/admin/lock', (req, res) => {
    const token = readCookie(req, ADMIN_COOKIE_NAME);
    if (token) unlocks.delete(fingerprint(token));
    clearAdminCookie(res, deps.cookieSecure);
    res.json({ ok: true });
  });

  // Mercados que esperan resultado y sus propuestas abiertas.
  router.get('/admin/resolutions', async (req, res) => {
    const who = deps.sessionUser(req, res);
    if (!who) return;
    if (!currentUnlock(req, who)) {
      // 403 y no 401: la sesión es válida, solo falta abrir la administración
      // (un 401 haría que la web renovara la sesión en cada consulta).
      res.status(403).json({ error: 'La administración está cerrada: vuelve a poner la contraseña y el código.', locked: true });
      return;
    }
    if (req.query.fresh === '1') invalidateAdminChainCache();
    try {
      const [multisig, proposals, treasury] = await Promise.all([
        fetchMultisigInfo(),
        fetchOpenResolutionProposals(),
        getTreasuryAddress(),
      ]);
      if (!who.wallet || !multisig.signers.includes(who.wallet)) {
        res.status(403).json({ error: 'Esta wallet ya no es firmante de la firma múltiple.' });
        return;
      }
      const nowSec = Math.floor(Date.now() / 1000);
      const markets = listIndexedMarkets()
        // En cuanto se cierran las apuestas ya se puede resolver (el programa lo
        // comprueba con cutoff_ts; la web ya no pide una hora de resolución).
        .filter((m) => (m.status === 'Open' || m.status === 'Active' || m.status === 'CutOff') && nowSec >= m.cutoffTs)
        .sort((a, b) => a.cutoffTs - b.cutoffTs)
        .map((m) => ({
          pubkey: m.pubkey,
          id: m.id,
          title: m.title,
          currency: m.currency,
          isTernary: m.isTernary,
          cutoffTs: m.cutoffTs,
          resolveTs: m.resolveTs,
          poolTotal: m.poolTotal,
          yesTotal: m.yesTotal,
          noTotal: m.noTotal,
          drawTotal: m.drawTotal,
          proposals: proposals
            .filter((p) => p.market === m.pubkey)
            .sort((a, b) => a.createdTs - b.createdTs)
            .map((p) => ({
              pubkey: p.pubkey,
              proposer: p.proposer,
              result: p.result,
              approvals: p.approvals,
              createdTs: p.createdTs,
              expiresTs: p.expiresTs,
            })),
        }));
      res.json({
        me: who.wallet,
        now: nowSec,
        multisig,
        treasury,
        markets,
      });
    } catch (err) {
      chainUnavailable(res, err);
    }
  });

  // Límites de exposición vigentes, SOL en juego y propuestas abiertas para
  // cambiarlos. Como el resto de «Administración», solo con la sección abierta;
  // las firmas las hace cada administrador con su Phantom.
  router.get('/admin/risk-limits', async (req, res) => {
    const who = deps.sessionUser(req, res);
    if (!who) return;
    if (!currentUnlock(req, who)) {
      res.status(403).json({ error: 'La administración está cerrada: vuelve a poner la contraseña y el código.', locked: true });
      return;
    }
    if (req.query.fresh === '1') invalidateAdminChainCache();
    try {
      const [multisig, limits, configAdmin] = await Promise.all([
        fetchMultisigInfo(),
        fetchRiskLimits(),
        getConfigAdminAddress(),
      ]);
      if (!who.wallet || !multisig.signers.includes(who.wallet)) {
        res.status(403).json({ error: 'Esta wallet ya no es firmante de la firma múltiple.' });
        return;
      }
      res.json({
        me: who.wallet,
        now: Math.floor(Date.now() / 1000),
        multisig,
        configAdmin,
        limits,
        proposals: listOpenRiskLimitProposals()
          .sort((a, b) => a.createdTs - b.createdTs)
          .map((p) => ({
            pubkey: p.pubkey,
            proposer: p.proposer,
            limits: p.riskLimits,
            approvals: p.approvals,
            thresholdReachedTs: p.thresholdReachedTs,
            createdTs: p.createdTs,
            expiresTs: p.expiresTs,
          })),
      });
    } catch (err) {
      chainUnavailable(res, err);
    }
  });

  return router;
}
