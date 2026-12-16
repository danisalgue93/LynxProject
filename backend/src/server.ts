// Sentry MUST be the very first import — instruments Express, Prisma, and async ops
import './instrument.js';
import { Sentry } from './instrument.js';
import cors from 'cors';
import 'dotenv/config';
import express from 'express';
import helmet from 'helmet';
import http from 'http';
import { readFileSync } from 'fs';
import { createHash, randomUUID, timingSafeEqual } from 'crypto';
import morgan from 'morgan';
import compression from 'compression';
import { Server } from 'socket.io';
import { z, ZodError } from 'zod';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { PublicKey } from '@solana/web3.js';
import { DEV_WALLET, SOLANA_RPC_URL } from './economy.js';
import { createPersistence } from './persistence.js';
import { redis } from './redisClient.js';
import { LynxState } from './state.js';
import type { Currency, OrderSide, OrderStatus } from './types.js';
import { DomainError } from './errors.js';
import { generateToken, generateRefreshToken, verifyToken, verifyRefreshToken, extractToken } from './auth.js';
import { onchainRouter } from './onchainRoutes.js';
import { createAdminRouter, revokeAdminUnlocks, clearAdminCookie } from './adminRoutes.js';
import { startChainIndexer, fetchStakingStats, getIndexedMarket, listOpenOrdersForMarket, listPositionsForOwner, listOpenSpotOrders, fromOnChainOutcomeName, verifyOnChainMarketCreation, getIndexerStatus } from './chain.js';

// Un nodo de Solana que responde «demasiadas peticiones» (429) o se corta un
// momento no puede tumbar todo el servidor, que también atiende los logins y
// la web. Si una promesa se rechaza sin que nadie la recoja —ocurrió dentro de
// web3.js mientras el keeper confirmaba una transacción—, Node termina el
// proceso por defecto. Se registra y se sigue: el indexador y el keeper se
// reintentan solos en su siguiente ciclo.
process.on('unhandledRejection', (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason);
  console.error(JSON.stringify({ level: 'error', msg: 'unhandled promise rejection — process kept alive', error: message.slice(0, 500) }));
  // Que no pase desapercibido: también a Sentry (sin SENTRY_DSN no hace nada).
  Sentry.captureException(reason);
});

// Validate KEEPER_KEYPAIR_BS58 can be decoded if provided (catches corrupted values at startup)
if (process.env.KEEPER_KEYPAIR_BS58) {
  try {
    const raw = process.env.KEEPER_KEYPAIR_BS58.startsWith('/')
      ? readFileSync(process.env.KEEPER_KEYPAIR_BS58, 'utf-8').trim()
      : process.env.KEEPER_KEYPAIR_BS58;
    bs58.decode(raw); // will throw if invalid base58
  } catch {
    throw new Error('KEEPER_KEYPAIR_BS58 is set but cannot be decoded as valid base58. Check the value or file path.');
  }
}

const app = express();
app.set('trust proxy', 1);
const httpServer = http.createServer(app);
const port = Number(process.env.PORT || 4000);
const store = new LynxState();
const persistence = createPersistence();

const REFRESH_COOKIE_NAME = 'lynx_refresh';

function parseDurationMs(value: string | undefined, fallbackMs: number) {
  if (!value) return fallbackMs;
  const match = value.trim().match(/^(\d+)(ms|s|m|h|d)?$/i);
  if (!match) return fallbackMs;
  const amount = Number(match[1]);
  const unit = (match[2] || 'ms').toLowerCase();
  const multipliers: Record<string, number> = {
    ms: 1,
    s: 1000,
    m: 60 * 1000,
    h: 60 * 60 * 1000,
    d: 24 * 60 * 60 * 1000
  };
  return amount * multipliers[unit];
}

const refreshCookieOptions: express.CookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV === 'production',
  sameSite: 'strict',
  path: '/auth',
  maxAge: parseDurationMs(process.env.REFRESH_EXPIRY, 7 * 24 * 60 * 60 * 1000)
};

function setRefreshCookie(res: express.Response, refreshToken: string) {
  res.cookie(REFRESH_COOKIE_NAME, refreshToken, refreshCookieOptions);
}

function clearRefreshCookie(res: express.Response) {
  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: refreshCookieOptions.httpOnly,
    secure: refreshCookieOptions.secure,
    sameSite: refreshCookieOptions.sameSite,
    path: refreshCookieOptions.path
  });
}

function getCookie(req: express.Request, name: string) {
  const cookieHeader = req.headers.cookie;
  if (!cookieHeader) return undefined;
  const cookies = cookieHeader.split(';').map((cookie) => cookie.trim());
  const prefix = `${name}=`;
  const found = cookies.find((cookie) => cookie.startsWith(prefix));
  return found ? decodeURIComponent(found.slice(prefix.length)) : undefined;
}

const corsOrigins = (process.env.CORS_ORIGIN || 'http://localhost:3000,http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

const io = new Server(httpServer, {
  cors: {
    origin: corsOrigins,
    credentials: true
  }
});

// BE-10: Require JWT authentication on all Socket.IO connections.
// The frontend must send: { auth: { token: jwtToken } } in the connection options.
io.use((socket, next) => {
  const token = socket.handshake.auth?.token as string | undefined;
  if (!token) {
    return next(new Error('Authentication required: send { auth: { token } } when connecting'));
  }
  const payload = verifyToken(token);
  if (!payload) {
    return next(new Error('Invalid or expired token'));
  }
  // Re-check against live users to invalidate banned/deleted sessions immediately
  if (!users.has(payload.userId)) {
    return next(new Error('Session invalidated'));
  }
  (socket.data as any).userId = payload.userId;
  next();
});

io.on('connection', (socket) => {
  socket.emit('lynx:hello', {
    ok: true,
    markets: store.listMarkets(true).length
  });
  // BE-10: Only allow joining rooms for the authenticated user's wallets.
  // The 'identify' event is removed — rooms are now auto-assigned based on JWT.
  const userId = (socket.data as any)?.userId as string | undefined;
  if (userId) {
    const user = users.get(userId);
    if (user) {
      if (user.walletAddress) socket.join(`wallet:${user.walletAddress}`);
      if (user.managedWalletAddress) socket.join(`wallet:${user.managedWalletAddress}`);
    }
  }
});

// Derived from SOLANA_RPC_URL (same env var / fallback already used for the
// actual Solana connection, see economy.ts) instead of hardcoding the devnet
// RPC host — otherwise running against mainnet would leave a stale, confusing
// devnet entry in the CSP instead of the RPC host actually being used.
const solanaRpcOrigin = (() => {
  try {
    return new URL(SOLANA_RPC_URL).origin;
  } catch {
    return 'https://api.devnet.solana.com';
  }
})();

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'", solanaRpcOrigin, "wss:"],
      imgSrc: ["'self'", "data:"],
    },
  },
  crossOriginResourcePolicy: false
}));

// In production, TLS is terminated upstream (reverse proxy / platform load
// balancer) and the original protocol is forwarded via X-Forwarded-Proto.
// Reject/redirect anything that reaches us as plain HTTP so JWTs and wallet
// signatures can never travel unencrypted, even if the proxy is misconfigured
// or someone hits the origin port directly.
if (process.env.NODE_ENV === 'production') {
  // Enforce HTTPS: reject plain-HTTP requests that slip past the reverse proxy.
  // We use a configured APP_URL (not req.headers.host) to build the redirect
  // target, preventing Host-header injection attacks.
  const appHost = (process.env.APP_URL || '').replace(/^https?:\/\//, '').replace(/\/$/, '');
  app.use((req, res, next) => {
    // Health checks (Docker, load balancers) call the container directly over
    // plain HTTP; redirecting them to the public HTTPS address made the backend
    // look down forever, so docker-compose never started the web (LYNX-013).
    // The basic health payload is public anyway; the detailed one (x-admin-token)
    // still requires HTTPS.
    const isPlainHealthCheck = req.path === '/api/health'
      && (req.method === 'GET' || req.method === 'HEAD')
      && !req.header('x-admin-token');
    if (isPlainHealthCheck) {
      next();
      return;
    }
    if (req.headers['x-forwarded-proto'] !== 'https') {
      if (appHost) {
        res.redirect(301, `https://${appHost}${req.originalUrl}`);
      } else {
        res.status(400).json({ error: 'HTTPS required' });
      }
      return;
    }
    next();
  });
}

// Gzip/brotli compression for all responses (reduces bandwidth ~70%)
app.use(compression());
app.use(cors({ origin: corsOrigins, credentials: true }));
// Note: Sentry auto-instruments HTTP in v8 via the init() call in instrument.ts.
// No manual middleware needed here — setupExpressErrorHandler() is called after routes.
// Auth and trading routes only ever need a handful of short string/number
// fields (email, password, signature, amounts, ids) — 1 MB is disproportionate
// there. A smaller limit reduces how much payload an attacker can push per
// request to these routes before the per-IP rate limiters kick in.
// This must be registered before the general express.json() below: body-parser
// skips re-parsing once a request's body has already been parsed, so the
// path-specific (smaller) limit only takes effect if it runs first.
const strictJsonLimitPaths = [
  '/auth/register',
  '/auth/login',
  '/auth/verify-email',
  '/auth/request-password-reset',
  '/auth/reset-password',
  '/auth/wallet-login',
  '/auth/refresh',
  '/admin/unlock',
  '/api/markets/:id/trades',
  '/api/duels',
  '/api/orders',
  '/api/positions/:id/boost-with-lynx',
  '/api/staking/stake',
  '/api/staking/unstake',
  '/api/staking/claim'
];
app.use(strictJsonLimitPaths, express.json({ limit: '20kb' }));
// General limit for everything else (e.g. market/proposal creation, which
// carry a free-text `description` field and legitimately need more room).
app.use(express.json({ limit: '1mb' }));
// lightweight structured logger (no external dependency)
const logger = {
  info: (obj: any, msg?: string) => console.log(JSON.stringify({ level: 'info', msg: msg || '', ...obj })),
  error: (obj: any, msg?: string) => console.error(JSON.stringify({ level: 'error', msg: msg || '', ...obj }))
};

// assign a correlation ID to every request for distributed tracing
app.use((req: any, res, next) => {
  req.id = (req.headers['x-request-id'] as string) || randomUUID();
  res.setHeader('x-request-id', req.id);
  next();
});

// attach a request-scoped logger that embeds the correlation ID in every log entry
app.use((req, _res, next) => {
  const requestId = (req as any).id;
  (req as any).log = {
    info: (obj: any, msg?: string) => logger.info({ requestId, ...obj }, msg),
    error: (obj: any, msg?: string) => logger.error({ requestId, ...obj }, msg)
  };
  next();
});

// keep morgan for dev-friendly output if desired
if (process.env.NODE_ENV !== 'production') app.use(morgan('dev'));

// attach a simple request logger for body/query
app.use((req, _res, next) => {
  try {
    const safeBody = req.body && typeof req.body === 'object' ? { ...req.body } : req.body;
    if (safeBody && typeof safeBody === 'object') {
      for (const key of ['password', 'signature', 'signatureMessage']) {
        if (key in safeBody) safeBody[key] = '[REDACTED]';
      }
    }
    // Mask wallet query params to avoid leaking on-chain addresses into logs
    const safeQuery = req.query && typeof req.query === 'object' ? { ...req.query } : req.query;
    if (safeQuery && typeof safeQuery === 'object' && 'wallet' in safeQuery) {
      (safeQuery as any).wallet = '[REDACTED]';
    }
    (req as any).log.info({ query: safeQuery, body: safeBody }, 'request:received');
  } catch {
    // fallback
    logger.info({ requestId: (req as any).id, method: req.method, path: req.path }, 'request:received');
  }
  next();
});

// Legacy io.on('connection') removed — see the JWT-authenticated version above (line ~180)

// ── Persist mutex (BE-05/BE-13) ────────────────────────────────────────────────
// Prevents concurrent persists from overwriting each other. Serializes writes
// so a periodic persist never clobbers a more recent explicit persist.
let persistMutexBusy = false;
let persistMutexQueue: Array<() => void> = [];

async function persistAfterMutation() {
  if (persistMutexBusy) {
    // Another persist is already in flight — queue this one to run after it completes.
    return new Promise<void>((resolve) => {
      persistMutexQueue.push(async () => {
        try {
          await persistence.save(store);
        } catch (err) {
          console.error('[persist-after-mutation] queued persist failed:', err);
        }
        resolve();
      });
    });
  }
  persistMutexBusy = true;
  try {
    await persistence.save(store);
  } finally {
    persistMutexBusy = false;
    // Drain the queue: run at most one queued persist (the most recent state)
    // to avoid a thundering herd. Any further queued items are redundant since
    // `store` is mutable and always reflects the latest state.
    if (persistMutexQueue.length > 0) {
      const next = persistMutexQueue.pop()!;
      persistMutexQueue = []; // discard older entries — store is already up-to-date
      next();
    }
  }
}

async function persist() {
  await persistAfterMutation();
}

// Broadcast to EVERY connected client. Only for PUBLIC data (market/duel/
// orderbook/dao state) — never for a specific wallet's money activity, which
// must use emitToWallet so it only reaches that wallet's own authenticated
// sockets (see audit A-N2: ledger:deposit/withdrawal/approved and crypto:tx
// were being globally broadcast, leaking every user's amounts + tx signatures
// to any logged-in client).
function emit(event: string, payload: unknown) {
  io.emit(event, payload);
}

// Deliver a private, wallet-scoped event only to the sockets that authenticated
// as this wallet (rooms are JWT-auto-joined on connect; a client cannot join
// another wallet's room).
function emitToWallet(wallet: string, event: string, payload: unknown) {
  io.to(`wallet:${wallet}`).emit(event, payload);
}

/**
 * A wallet identifier is valid if it is either:
 *   - a real Solana address: 32-44 base58 characters, or
 *   - a managed wallet id: `MAGIC:` + the 32 hex chars minted by
 *     managedWalletForUser().
 *
 * BE-M-12 tightened this to base58-only, which silently locked out every
 * managed wallet: `MAGIC:<hex>` contains ':' (not in the base58 alphabet) and
 * hex digits like '0' (deliberately excluded from base58). Because the POST
 * paths validate through requireWalletBody() — which never had that check —
 * email-registered users could still trade and spend, but every GET that reads
 * their state (portfolio, ledger, positions, notifications, transactions)
 * answered 400. They could move money and never see it.
 *
 * Keep both formats accepted, and keep rejecting anything else so the original
 * intent (no injection / no arbitrary identifiers) still holds.
 */
const MANAGED_WALLET_PATTERN = /^MAGIC:[0-9a-f]{32}$/;
const BASE58_ADDRESS_PATTERN = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;

export function isValidWalletFormat(wallet: string): boolean {
  return BASE58_ADDRESS_PATTERN.test(wallet) || MANAGED_WALLET_PATTERN.test(wallet);
}

function walletFromQuery(req: express.Request, res: express.Response): string | null {
  const val = req.query.wallet;
  if (typeof val !== 'string' || !val.trim()) {
    res.status(400).json({ error: 'wallet query parameter is required' });
    return null;
  }
  const wallet = val.trim();
  if (!isValidWalletFormat(wallet)) {
    res.status(400).json({ error: 'Invalid wallet address format' });
    return null;
  }
  return wallet;
}

function createSimpleRateLimit({ windowMs, max }: { windowMs: number; max: number }) {
  // In-memory fallback — used ONLY when REDIS_URL is not configured (dev/test/single-instance).
  // When Redis is configured but fails mid-flight, the request is rejected (fail-closed).
  const attempts = new Map<string, { count: number; resetAt: number }>();

  // Purge expired entries on a fixed schedule rather than only when the map
  // grows past a size threshold — that made memory pressure depend on
  // traffic patterns (e.g. spoofed/varying IPs could inflate the map before
  // a purge ever triggered). A periodic purge gives a predictable ceiling
  // regardless of traffic shape.
  if (typeof setInterval !== 'undefined') {
    setInterval(() => {
      const now = Date.now();
      for (const [k, v] of attempts) {
        if (v.resetAt <= now) attempts.delete(k);
      }
    }, 5 * 60_000).unref?.();
  }

  function applyMemoryLimit(key: string, now: number, res: express.Response, next: express.NextFunction) {
    const current = attempts.get(key);
    if (!current || current.resetAt <= now) {
      attempts.set(key, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }
    if (current.count >= max) {
      res.set('Retry-After', Math.ceil((current.resetAt - now) / 1000).toString());
      res.status(429).json({ error: 'Too many requests. Try again later.' });
      return;
    }
    current.count += 1;
    next();
  }

  return (req: express.Request, res: express.Response, next: express.NextFunction) => {
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const now = Date.now();

    // Distributed path: enforced across every backend instance/replica via Redis.
    // Required for any deployment with more than one instance — otherwise the
    // limit can be bypassed by spreading requests across replicas.
    if (redis) {
      const redisKey = `ratelimit:${windowMs}:${max}:${key}`;
      redis
        .multi()
        .incr(redisKey)
        .pttl(redisKey)
        .exec()
        .then((results: [Error | null, unknown][] | null) => {
          if (!results) throw new Error('redis multi returned null');
          const [[incrErr, count], [ttlErr, ttl]] = results as [
            [Error | null, number],
            [Error | null, number]
          ];
          if (incrErr || ttlErr) throw incrErr || ttlErr;
          if (ttl === -1) {
            // First hit for this key (or key survived without a TTL) — (re)arm expiry.
            redis!.pexpire(redisKey, windowMs).catch(() => {});
          }
          if (count > max) {
            const retryAfterMs = ttl && ttl > 0 ? ttl : windowMs;
            res.set('Retry-After', Math.ceil(retryAfterMs / 1000).toString());
            res.status(429).json({ error: 'Too many requests. Try again later.' });
            return;
          }
          next();
        })
        .catch((err: unknown) => {
          // BE-07: Redis unreachable mid-flight — fail CLOSED (503).
          // Falling back to in-memory would allow bypassing distributed limits
          // by spreading requests across replicas after inducing a Redis failure.
          console.error('[rate-limit] redis error, rejecting request (fail-closed):', err instanceof Error ? err.message : err);
          res.status(503).json({ error: 'Service temporarily unavailable. Please retry later.' });
        });
      return;
    }

    applyMemoryLimit(key, now, res, next);
  };
}

const authRateLimit = createSimpleRateLimit({ windowMs: 15 * 60 * 1000, max: 10 });
const maybeAuthRateLimit = process.env.NODE_ENV === 'test'
  ? (_req: express.Request, _res: express.Response, next: express.NextFunction) => next()
  : authRateLimit;
// Session upkeep (/auth/refresh, /auth/logout) gets its own, much larger
// budget. It used to share authRateLimit's 10-per-15-min with the credential
// routes, but the frontend calls /auth/refresh on its own — on every page load
// and whenever the 15-minute access token expires — so ordinary browsing used
// up the whole login budget. The refresh then came back 429, the frontend read
// that as "session gone" and logged the user out, and the next login attempt hit
// the same exhausted budget ("Too many requests"). Refresh is authenticated by
// an httpOnly cookie, not a guessable credential, so it needs no brute-force
// limit of its own — this cap only stops a client from hammering it.
const sessionRateLimit = createSimpleRateLimit({ windowMs: 15 * 60 * 1000, max: 120 });
const maybeSessionRateLimit = process.env.NODE_ENV === 'test'
  ? (_req: express.Request, _res: express.Response, next: express.NextFunction) => next()
  : sessionRateLimit;
// 60 trading actions per minute per IP — prevents bot spam while allowing normal use.
// Tunable per environment: the whole test suite shares one IP, so a production
// limit throttles unrelated tests into 429s. Deployments keep the default.
const tradingRateLimit = createSimpleRateLimit({
  windowMs: 60 * 1000,
  max: Number(process.env.TRADING_RATE_LIMIT_MAX || 60)
});

// ==================== AUTH UTILITIES ====================

// Length-safe constant-time string compare. timingSafeEqual throws on unequal
// lengths, so guard first (a length mismatch already means "not equal"). Used
// for single-use email/reset tokens: they are high-entropy, so `===` was not a
// practical timing oracle, but constant-time comparison is the correct default.
function constantTimeEqual(a: string | undefined | null, b: string): boolean {
  if (typeof a !== 'string') return false;
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

interface AuthUser {
  id: string;
  email: string;
  passwordHash: string;
  displayName?: string;
  role: 'admin' | 'user';
  authMethod: 'email' | 'wallet';
  emailVerified: boolean;
  walletAddress?: string;
  walletLinkedAt?: number;
  managedWalletAddress?: string;
  emailVerificationToken?: string;
  emailVerificationExpiresAt?: number;
  passwordResetToken?: string;
  passwordResetExpiresAt?: number;
  createdAt: number;
}

const users = new Map<string, AuthUser>();
const usersByEmail = new Map<string, string>(); // email.toLowerCase() → userId
const usersByWallet = new Map<string, string>(); // walletAddress → userId

// BE-14: Refresh token revocation — prevents reuse of a token after logout.
//
// Redis-backed, with an in-memory fallback for single-instance dev/test. The
// fallback is NOT sufficient in production, which is why start() requires
// REDIS_URL there: with more than one replica and a per-process Map, logging out
// on replica A leaves the token live on replica B. A stolen refresh token would
// survive the logout meant to kill it, and keep minting access tokens until it
// expired on its own.
const refreshBlacklist = new Map<string, number>(); // token → expiresAt (ms), fallback only
if (typeof setInterval !== 'undefined') {
  setInterval(() => {
    const now = Date.now();
    for (const [token, expiresAt] of refreshBlacklist) {
      if (expiresAt <= now) refreshBlacklist.delete(token);
    }
  }, 5 * 60_000).unref?.();
}

/** Key by a hash: refresh tokens are credentials and must not be stored raw. */
function refreshRevocationKey(token: string) {
  return `refresh:revoked:${createHash('sha256').update(token).digest('hex')}`;
}

async function revokeRefreshToken(token: string, ttlMs: number): Promise<void> {
  if (redis) {
    try {
      await redis.set(refreshRevocationKey(token), '1', 'PX', Math.max(ttlMs, 1));
      return;
    } catch (err) {
      console.error('[auth] redis error revoking refresh token, falling back to memory:', err instanceof Error ? err.message : err);
      // Fall through: a local revocation is better than none for this request.
    }
  }
  refreshBlacklist.set(token, Date.now() + ttlMs);
}

async function isRefreshTokenRevoked(token: string): Promise<boolean> {
  if (redis) {
    try {
      return (await redis.exists(refreshRevocationKey(token))) === 1;
    } catch (err) {
      // Fail CLOSED on a Redis error: treating an unknown token as valid is how
      // a revoked credential gets accepted. Refusing a refresh only costs the
      // user a re-login.
      console.error('[auth] redis error checking refresh revocation, denying:', err instanceof Error ? err.message : err);
      return true;
    }
  }
  const expiresAt = refreshBlacklist.get(token);
  return expiresAt !== undefined && expiresAt > Date.now();
}

const adminWallets = (process.env.ADMIN_WALLETS || '')
  .split(',')
  .map((wallet) => wallet.trim())
  .filter(Boolean);
const adminWalletSet = new Set(adminWallets);
// BE-C-01: DEV_ADMIN_PASSWORD only effective in test mode — never in dev or production.
const configuredAdminPassword = process.env.ADMIN_PASSWORD
  ?? (process.env.NODE_ENV === 'test' ? process.env.DEV_ADMIN_PASSWORD : undefined);
if (configuredAdminPassword && process.env.NODE_ENV === 'test') {
  console.warn(
    '[security] DEV_ADMIN_PASSWORD or ADMIN_PASSWORD is set in test mode. ' +
    'This should NEVER be used with real funds. ' +
    'Use ADMIN_WALLETS (on-chain wallet auth) for admin operations instead.'
  );
}

if (process.env.NODE_ENV === 'production' && adminWallets.length < 2) {
  throw new Error('ADMIN_WALLETS must contain at least two admin wallets in production');
}
if (process.env.NODE_ENV === 'production' && configuredAdminPassword && !/^(?=.*[A-Z])(?=.*\d).{8,}$/.test(configuredAdminPassword)) {
  throw new Error('ADMIN_PASSWORD must be at least 8 characters and include one uppercase letter and one number');
}

function isAdminWallet(wallet?: string): boolean {
  if (!wallet) return false;
  // Check env-var defined admin wallets first (always available, even before DB loads)
  if (adminWalletSet.has(wallet)) return true;
  // Check persisted user roles (allows promoting admins via DB without redeploy)
  const userId = usersByWallet.get(wallet);
  if (userId) {
    const user = users.get(userId);
    if (user?.role === 'admin') return true;
  }
  return false;
}

function publicUser(user: AuthUser) {
  return {
    id: user.id,
    email: user.email,
    displayName: user.displayName,
    role: isAdminWallet(user.walletAddress) ? 'admin' : user.role,
    authMethod: user.authMethod,
    emailVerified: user.emailVerified,
    walletAddress: user.walletAddress,
    managedWalletAddress: user.managedWalletAddress
  };
}

// Admin accounts are created via ADMIN_WALLETS env var (on-chain wallet auth)
// or through the /auth/register + DB promotion path.
// No hardcoded admin credentials are ever created.

function ensureConfiguredAdminWalletUsers() {
  for (const wallet of adminWallets) {
    const existingId = usersByWallet.get(wallet);
    const existing = existingId ? users.get(existingId) : undefined;
    if (existing) {
      existing.role = 'admin';
      existing.emailVerified = true;
      continue;
    }
    const id = `admin-wallet-${wallet.slice(0, 8)}`;
    const email = `${wallet.slice(0, 8)}@admin-wallet.lynx`;
    users.set(id, {
      id,
      email,
      passwordHash: '',
      displayName: `Admin ${wallet.slice(0, 4)}...${wallet.slice(-4)}`,
      role: 'admin',
      authMethod: 'wallet',
      emailVerified: true,
      walletAddress: wallet,
      walletLinkedAt: Date.now(),
      createdAt: Date.now()
    });
    usersByEmail.set(email.toLowerCase(), id);
    usersByWallet.set(wallet, id);
  }
}

async function persistAuthUser(user: AuthUser) {
  await persistence.saveAuthUser(user.id, user);
}

async function loadPersistedAuthUsers() {
  const persisted = await persistence.loadAuthUsers<AuthUser>();
  if (!persisted) return;
  users.clear();
  usersByEmail.clear();
  usersByWallet.clear();
  for (const [id, user] of persisted) {
    users.set(id, user);
    usersByEmail.set(user.email.toLowerCase(), id);
    if (user.walletAddress) usersByWallet.set(user.walletAddress, id);
  }
}

// Admin wallet users are configured during start() after persistence is loaded

// Extract JWT from request
app.use((req: any, _res, next) => {
  const token = extractToken(req.headers.authorization);
  if (token) {
    const auth = verifyToken(token);
    if (auth) {
      req.user = auth;
    }
  }
  next();
});

// Test-only authentication bypass.
//
// This used to be four copy-pasted `NODE_ENV === 'test' && header` checks spread
// across requireAuth / requireAuthMatchesWallet / requireAdmin /
// requireAdminSessionOnly — one of which handed out admin identity. A single
// mis-set NODE_ENV in a deployment would have turned an HTTP header into a full
// authentication *and* authorization bypass on a system that moves money.
//
// Now it is: (a) defined once, (b) fails closed — it additionally requires
// ALLOW_TEST_AUTH_BYPASS=true, which no production config sets, and (c) is
// asserted at boot (see start()) to be impossible outside NODE_ENV=test.
function isTestAuthBypass(req: any): boolean {
  return (
    process.env.NODE_ENV === 'test' &&
    process.env.ALLOW_TEST_AUTH_BYPASS === 'true' &&
    req.headers['x-test-bypass-auth'] === 'true'
  );
}

function requireAuth(req: any, res: express.Response) {
  if (isTestAuthBypass(req)) return true;
  if (!req.user) {
    res.status(401).json({ error: 'Unauthorized: Missing or invalid token' });
    return false;
  }
  // The JWT role/identity is fixed at login time. Re-check against the live
  // users Map so that a banned/deleted account's still-valid (unexpired)
  // token stops working immediately, instead of remaining usable until expiry.
  if (!users.has(req.user.userId)) {
    res.status(401).json({ error: 'Session invalidated' });
    return false;
  }
  return true;
}

/** Ensures the authenticated user owns (or is admin of) the requested wallet address */
function requireAuthMatchesWallet(req: any, res: express.Response, wallet: string): boolean {
  if (isTestAuthBypass(req)) return true;
  if (!requireAuth(req, res)) return false;
  const user = currentUser(req);
  if (!user) {
    res.status(401).json({ error: 'Unauthorized' });
    return false;
  }
  // Admins can inspect any wallet
  if (user.role === 'admin' || isAdminWallet(user.walletAddress)) return true;
  const allowedWallets = new Set([user.walletAddress, user.managedWalletAddress].filter(Boolean));
  if (!allowedWallets.has(wallet)) {
    res.status(403).json({ error: 'Forbidden: wallet does not match authenticated user' });
    return false;
  }
  return true;
}

function currentUser(req: any) {
  const user = req.user ? users.get(req.user.userId) : undefined;
  if (user && isAdminWallet(user.walletAddress)) {
    user.role = 'admin';
  }
  return user;
}

function requireAdmin(req: any, res: express.Response) {
  if (isTestAuthBypass(req)) return true;
  if (!requireAuth(req, res)) return false;
  const user = currentUser(req);
  if (user?.role !== 'admin' && !isAdminWallet(user?.walletAddress)) {
    res.status(403).json({ error: 'Admin role required' });
    return false;
  }
  return true;
}

// Version estricta de requireAdmin SIN bypass de ADMIN_API_TOKEN: nunca debe
// usarse para nada que pueda crear o mover dinero (ver A1/A2 de la auditoria
// — un token estatico compartido no debe poder por si solo acreditar saldo).
// Devuelve el userId del admin autenticado (para exigir aprobacion dual con
// una cuenta DISTINTA), o null si la request no esta autorizada.
function requireAdminSessionOnly(req: any, res: express.Response): string | null {
  if (isTestAuthBypass(req)) return 'test-admin-bypass';
  if (!requireAuth(req, res)) return null;
  const user = currentUser(req);
  if (user?.role !== 'admin' && !isAdminWallet(user?.walletAddress)) {
    res.status(403).json({ error: 'Admin role required (session-based, API tokens are not accepted for money-moving actions)' });
    return null;
  }
  return req.user.userId as string;
}

function requireWalletBody(req: express.Request, res: express.Response, wallet?: string) {
  const normalized = typeof wallet === 'string' ? wallet.trim() : '';
  if (!normalized || normalized === DEV_WALLET) {
    res.status(400).json({ error: 'A real wallet or managed wallet id is required' });
    return null;
  }
  // The GET paths have validated the wallet format since BE-M-12 but the POST
  // paths never did, so the two disagreed about what a wallet even is: an
  // arbitrary identifier like 'TRADE_USER' was accepted here and rejected there.
  // Share one definition (see isValidWalletFormat) so money-moving routes cannot
  // mint state under identifiers the read paths can never surface.
  if (!isValidWalletFormat(normalized)) {
    res.status(400).json({ error: 'Invalid wallet address format' });
    return null;
  }
  return normalized;
}

function verifyWalletSignature(wallet: string, signatureMessage: string, signature: string) {
  try {
    const pubkey = bs58.decode(wallet);
    const messageBytes = new TextEncoder().encode(signatureMessage);
    const signatureBytes = new Uint8Array(Buffer.from(signature, 'base64'));
    return nacl.sign.detached.verify(messageBytes, signatureBytes, pubkey);
  } catch {
    return false;
  }
}

// In-memory fallback for consumeWalletLoginSignature() — used when REDIS_URL is
// not configured, and as a fail-open path if Redis is temporarily unreachable.
const usedWalletLoginSignatures = new Map<string, number>(); // signature -> expiresAt
if (typeof setInterval !== 'undefined') {
  setInterval(() => {
    const now = Date.now();
    for (const [sig, expiresAt] of usedWalletLoginSignatures) {
      if (expiresAt <= now) usedWalletLoginSignatures.delete(sig);
    }
  }, 5 * 60_000).unref?.();
}

/**
 * Ensures a wallet-login signature can only be consumed once within `ttlMs`.
 * Ed25519 signatures are deterministic for a given key + message, so the raw
 * signature string is a reliable one-time-use nonce — the same idea as
 * store.hasTransaction()/addTransaction() for on-chain signatures, but kept
 * separate from that on-chain transaction registry since this isn't one.
 * Returns true if this is the first use (now consumed), false if it was
 * already used (a replay attempt — e.g. a signature captured via a MITM
 * proxy or leaked in logs).
 */
async function consumeWalletLoginSignature(signature: string, ttlMs: number): Promise<boolean> {
  if (redis) {
    try {
      const key = `walletlogin:used:${signature}`;
      const result = await redis.set(key, '1', 'PX', ttlMs, 'NX');
      return result !== null;
    } catch (err) {
      console.error('[wallet-login] redis error, falling back to memory:', err instanceof Error ? err.message : err);
      // fall through to in-memory check below
    }
  }
  const now = Date.now();
  const expiresAt = usedWalletLoginSignatures.get(signature);
  if (expiresAt && expiresAt > now) {
    return false;
  }
  usedWalletLoginSignatures.set(signature, now + ttlMs);
  return true;
}

/**
 * Checks that a non-empty `signature` field is present in the request body.
 * NOTE: This does NOT cryptographically verify the signature — it only asserts
 * the field was provided. Actual cryptographic verification is done by
 * verifyWalletSignature() or verifyOnChainSolDeposit() at each call site.
 */
function requireNonEmptySignature(req: express.Request, res: express.Response) {
  const signature = typeof req.body?.signature === 'string' ? req.body.signature.trim() : '';
  if (!signature) {
    res.status(400).json({ error: 'A wallet signature or on-chain transaction signature is required' });
    return false;
  }
  return true;
}

function asyncRoute(handler: express.RequestHandler): express.RequestHandler {
  return (req, res, next) => Promise.resolve(handler(req, res, next)).catch(next);
}

const currencySchema = z.enum(['SOL', 'LYNX']);

// ==================== AUTH ENDPOINTS ====================

// Login or auto-register via Phantom/Solflare wallet signature
app.post('/auth/wallet-login', maybeAuthRateLimit, asyncRoute(async (req, res) => {
  const body = z.object({
    wallet: z.string().min(32),
    signatureMessage: z.string().min(1),
    signature: z.string().min(1),
  }).parse(req.body);

  // Validate signatureMessage content to prevent replay attacks.
  // A captured signature would otherwise be valid indefinitely because only the
  // signature's mathematical validity was checked, not the message's intent or freshness.
  // BE-15: Reduced to 60 seconds to narrow the replay window.
  const WALLET_LOGIN_WINDOW_MS = 60 * 1000; // 60 seconds
  let parsedMsg: { app?: string; action?: string; wallet?: string; issuedAt?: string } | null;
  try {
    parsedMsg = JSON.parse(body.signatureMessage) as {
      app?: string;
      action?: string;
      wallet?: string;
      issuedAt?: string;
    };
  } catch {
    parsedMsg = null;
  }
  if (
    !parsedMsg ||
    parsedMsg.action !== 'LYNX_LOGIN' ||
    parsedMsg.wallet !== body.wallet ||
    !parsedMsg.issuedAt ||
    Date.now() - new Date(parsedMsg.issuedAt).getTime() > WALLET_LOGIN_WINDOW_MS
  ) {
    return res.status(401).json({ error: 'Wallet login message is invalid or expired. Please try again.' });
  }

  if (!verifyWalletSignature(body.wallet, body.signatureMessage, body.signature)) {
    return res.status(401).json({ error: 'Wallet signature verification failed' });
  }

  // Reject replay of a previously used signature — a captured signature+message
  // pair (e.g. via a MITM proxy on a non-TLS hop, or leaked in logs) would
  // otherwise remain valid to log in repeatedly until WALLET_LOGIN_WINDOW_MS expires.
  if (!(await consumeWalletLoginSignature(body.signature, WALLET_LOGIN_WINDOW_MS))) {
    return res.status(401).json({ error: 'Wallet login message has already been used. Please sign a new message.' });
  }

  // Find existing user by wallet or create one
  let user = users.get(usersByWallet.get(body.wallet) ?? '');

  if (!user) {
    const userId = `wallet-${randomUUID()}`;
    user = {
      id: userId,
      email: `${body.wallet.slice(0, 8)}@wallet.lynx`,
      passwordHash: '',
      displayName: `${body.wallet.slice(0, 4)}...${body.wallet.slice(-4)}`,
      role: isAdminWallet(body.wallet) ? 'admin' : 'user',
      authMethod: 'wallet',
      emailVerified: true,
      walletAddress: body.wallet,
      walletLinkedAt: Date.now(),
      createdAt: Date.now()
    };
    users.set(userId, user);
    usersByEmail.set(user.email.toLowerCase(), userId);
    usersByWallet.set(body.wallet, userId);
  } else if (isAdminWallet(body.wallet)) {
    user.role = 'admin';
  }
  await persistAuthUser(user);

  const token = generateToken({ userId: user.id, email: user.email, role: user.role });
  setRefreshCookie(res, generateRefreshToken(user.id));

  res.json({
    user: publicUser(user),
    token,
  });
}));

app.post('/auth/refresh', maybeSessionRateLimit, asyncRoute(async (req, res) => {
  const refreshToken = getCookie(req, REFRESH_COOKIE_NAME);
  if (!refreshToken) {
    return res.status(401).json({ error: 'Missing refresh token' });
  }
  // BE-14: Check if the refresh token has been revoked (logout)
  if (await isRefreshTokenRevoked(refreshToken)) {
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'Refresh token has been revoked' });
  }
  const payload = verifyRefreshToken(refreshToken);
  if (!payload) {
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'Invalid or expired refresh token' });
  }
  const user = users.get(payload.userId);
  if (!user) {
    clearRefreshCookie(res);
    return res.status(401).json({ error: 'User not found' });
  }
  setRefreshCookie(res, generateRefreshToken(user.id));
  res.json({
    token: generateToken({ userId: user.id, email: user.email, role: user.role }),
    user: publicUser(user),
  });
}));

app.post('/auth/logout', maybeSessionRateLimit, asyncRoute(async (req, res) => {
  // BE-14: Blacklist the refresh token so it cannot be reused
  const refreshToken = getCookie(req, REFRESH_COOKIE_NAME);
  if (refreshToken) {
    const payload = verifyRefreshToken(refreshToken);
    if (payload) {
      // Use the configured refresh expiry as the blacklist TTL
      await revokeRefreshToken(refreshToken, refreshCookieOptions.maxAge ?? 0);
      // La administración queda abierta «hasta cerrar sesión»: se cierra aquí.
      revokeAdminUnlocks(payload.userId);
    }
  }
  clearRefreshCookie(res);
  clearAdminCookie(res, refreshCookieOptions.secure === true);
  res.json({ ok: true });
}));

app.get('/auth/me', (req: any, res) => {
  if (!requireAuth(req, res)) return;

  const user = users.get(req.user.userId);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }

  res.json(publicUser(user));
});

// ==================== API ENDPOINTS ====================

app.get('/api/health', (req, res) => {
  // Public payload: just enough for a load balancer / orchestrator liveness probe.
  // Process memory, the on-chain indexer state, store driver and program id are
  // reconnaissance-useful (memory pressure, recent restarts) and were previously
  // exposed unauthenticated (audit B-2), so they are gated behind the admin API
  // token header (x-admin-token). Without ADMIN_API_TOKEN configured, details are
  // simply never served.
  const base = {
    status: 'ok',
    service: 'lynx-backend',
    version: process.env.npm_package_version || '0.0.0',
    uptime: Math.floor(process.uptime()),
    timestamp: new Date().toISOString(),
  };
  const configuredToken = process.env.ADMIN_API_TOKEN;
  const provided = req.header('x-admin-token');
  const isAdminToken = Boolean(configuredToken) && typeof provided === 'string' && constantTimeEqual(provided, configuredToken!);
  if (!isAdminToken) {
    res.json(base);
    return;
  }
  const mem = process.memoryUsage();
  res.json({
    ...base,
    store: persistence.driver,
    solanaCluster: process.env.SOLANA_CLUSTER || 'devnet',
    programId: process.env.PROGRAM_ID || null,
    memory: {
      heapUsedMB: Math.round(mem.heapUsed / 1_048_576),
      heapTotalMB: Math.round(mem.heapTotal / 1_048_576),
      rssMB: Math.round(mem.rss / 1_048_576),
    },
    chain: getIndexerStatus(),
  });
});


app.get('/api/config', (_req, res) => {
  res.json({
    solanaCluster: process.env.SOLANA_CLUSTER || 'devnet',
    rpcUrl: process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com',
    programId: process.env.PROGRAM_ID || null,
    lynxMint: process.env.LYNX_MINT || null
  });
});

app.use(onchainRouter);

// Sección «Administración» (ver adminRoutes.ts): solo para las wallets firmantes
// de la firma múltiple, con contraseña y autenticador propios de cada una.
app.use(createAdminRouter({
  sessionUser: (req, res) => {
    if (!requireAuth(req, res)) return null;
    const user = currentUser(req);
    if (!user) {
      res.status(401).json({ error: 'Unauthorized' });
      return null;
    }
    return { userId: user.id, wallet: user.walletAddress };
  },
  cookieSecure: refreshCookieOptions.secure === true,
  cookieMaxAgeMs: refreshCookieOptions.maxAge ?? 7 * 24 * 60 * 60 * 1000,
}));

// Superpone el estado real on-chain (pool/status/resultado) sobre un mercado
// legacy cuando tiene onChainMarket asociado y el indexador ya lo vio. Nunca
// lanza: si el indexador no tiene el dato todavia (recien creado, o
// PROGRAM_ID no configurado en este entorno), se devuelve el mercado tal
// cual venia del store off-chain, sin romper la respuesta.
function overlayOnChainMarket<T extends { onChainMarket?: string; poolAmount: number; yesAmount: number; noAmount: number; drawAmount?: number; status: string; result?: string; cutoffAt?: number }>(market: T): T {
  if (!market.onChainMarket) return market;
  const onChain = getIndexedMarket(market.onChainMarket);
  if (!onChain) return market;
  const factor = onChain.currency === 'SOL' ? 1_000_000_000 : 1_000_000;
  const statusMap: Record<string, string> = { Open: 'OPEN', Active: 'ACTIVE', CutOff: 'CUT_OFF', PendingResolution: 'CUT_OFF', Resolved: 'RESOLVED', Expired: 'EXPIRED' };
  let status = statusMap[onChain.status] ?? market.status;
  // The on-chain status is only as fresh as the last permissionless crank of
  // cut_off_market() — which nobody is obliged to send. Left alone, this
  // overlay would stamp a stale `Active` over the correctly reconciled
  // CUT_OFF and re-advertise a market whose betting window closed weeks ago
  // as live. The clock is authoritative for the cutoff, so never let the
  // overlay walk a market back to a bettable status past cutoffAt.
  if ((status === 'OPEN' || status === 'ACTIVE') && market.cutoffAt !== undefined && Date.now() >= market.cutoffAt) {
    status = 'CUT_OFF';
  }
  return {
    ...market,
    poolAmount: Number(onChain.poolTotal) / factor,
    yesAmount: Number(onChain.yesTotal) / factor,
    noAmount: Number(onChain.noTotal) / factor,
    drawAmount: Number(onChain.drawTotal) / factor,
    status,
    result: fromOnChainOutcomeName(onChain.result) ?? market.result,
  };
}

app.get('/api/markets', (req, res) => {
  const includeFinished = req.query.includeFinished === 'true';
  const limit = Math.min(Math.max(Number(req.query.limit) || 50, 1), 200);
  const offset = Math.max(Number(req.query.offset) || 0, 0);
  const all = store.listMarkets(includeFinished).map(overlayOnChainMarket);
  res.json({
    data: all.slice(offset, offset + limit),
    total: all.length,
    limit,
    offset
  });
});

app.get('/api/markets/:id', (req, res) => {
  res.json(overlayOnChainMarket(store.getMarket(req.params.id)));
});

app.post('/api/markets', asyncRoute(async (req, res) => {
  if (!requireAdminSessionOnly(req, res)) return;

  const body = z.object({
    id: z.string().optional(),
    title: z.string().min(4),
    description: z.string().default(''),
    category: z.string().default('General'),
    currency: currencySchema.default('SOL'),
    isTernary: z.boolean().default(false),
    oracleId: z.string().default('manual:dev'),
    cutoffAt: z.number().optional(),
    resolveAt: z.number().optional(),
    signature: z.string().min(8),
    // Todo mercado vive en la cadena: aquí solo se guardan sus datos de
    // presentación (descripción, categoría), y antes se comprueba contra el RPC
    // que la cuenta y la transacción existen (hallazgo A3). La vía «legacy» sin
    // respaldo en la cadena se retiró con el saldo interno (2026-12-14).
    onChainMarket: z.string(),
  }).parse(req.body);

  if (!requireNonEmptySignature(req, res)) return;

  const verification = await verifyOnChainMarketCreation({ marketPubkey: body.onChainMarket, signature: body.signature, expectedTitle: body.title });
  if (!verification.ok) {
    res.status(400).json({ error: `On-chain market verification failed: ${verification.error}` });
    return;
  }
  const onChainMarket = body.onChainMarket;

  const now = Date.now();
  const cutoffAt = body.cutoffAt || now + 1000 * 60 * 60 * 24;
  const resolveAt = body.resolveAt || now + 1000 * 60 * 60 * 30;
  if (cutoffAt <= now) {
    res.status(400).json({ error: 'Market cutoff must be in the future' });
    return;
  }
  if (resolveAt <= cutoffAt) {
    res.status(400).json({ error: 'Market resolve time must be after cutoff' });
    return;
  }

  const market = {
    id: body.id || `market_${randomUUID()}`,
    title: body.title,
    description: body.description,
    category: body.category,
    status: 'OPEN' as const,
    poolAmount: 0,
    yesAmount: 0,
    noAmount: 0,
    drawAmount: body.isTernary ? 0 : undefined,
    burnedAmount: 0,
    isTernary: body.isTernary,
    currency: body.currency,
    oracleId: body.oracleId,
    oracleMode: 'MANUAL_DEV',
    onChainMarket,
    onChainSignature: body.signature,
    createdBy: currentUser(req)?.id || 'admin-api-token',
    createdAt: now,
    cutoffAt,
    resolveAt,
    oracleDeadline: resolveAt + 1000 * 60 * 60
  };
  store.addMarket(market);
  await persist();
  emit('market:created', market);
  res.status(201).json(market);
}));

app.get('/api/orderbook', (req, res) => {
  const pair = typeof req.query.pair === 'string' ? req.query.pair : 'LYNX/SOL';
  const marketId = typeof req.query.marketId === 'string' ? req.query.marketId : undefined;
  // Solo órdenes de la cadena: el libro interno del servidor se retiró con el
  // saldo interno (2026-12-14) y su código con la fase 2 de LYNX-003. El
  // servidor no guarda historial de operaciones, así que `recentTrades` va vacío.
  const book = { pair, marketId, bids: [] as any[], asks: [] as any[], recentTrades: [] as any[] };

  if (pair === 'LYNX/SOL' && !marketId) {
    const onChainSpotOrders = listOpenSpotOrders().map((o) => {
      const amount = Number(o.remaining) / 1_000_000;
      return {
        id: o.pubkey,
        pair: 'LYNX/SOL',
        owner: o.owner,
        side: (o.side === 'Buy' ? 'BUY' : 'SELL') as OrderSide,
        amount,
        remaining: amount,
        price: Number(o.priceScaled) / 1e12, // ver server.ts/frontend lynxProgram.ts: priceScaled -> SOL por LYNX
        status: 'OPEN' as OrderStatus,
        createdAt: o.createdTs * 1000,
        onChain: true,
        onChainOrderPubkey: o.pubkey,
        currency: 'LYNX' as Currency,
      };
    });
    book.bids = [...(book.bids || []), ...onChainSpotOrders.filter((o) => o.side === 'BUY')];
    book.asks = [...(book.asks || []), ...onChainSpotOrders.filter((o) => o.side === 'SELL')];
  }

  if (marketId) {
    const market = store.getMarket(marketId);
    if (market?.onChainMarket) {
      const onChainOrders = listOpenOrdersForMarket(market.onChainMarket).map((o) => {
        const amount = Number(o.amount) / (market.currency === 'LYNX' ? 1_000_000 : 1_000_000_000);
        return {
          id: o.pubkey,
          pair: marketId,
          owner: o.owner,
          // Las ordenes on-chain de mercados de prediccion no tienen un "side"
          // BUY/SELL real (se llenan contra el pool, no contra una
          // contraparte) — se guarda como BUY por convencion para encajar en
          // el tipo Order comun; la UI las distingue por `position` en su lugar.
          side: 'BUY' as OrderSide,
          position: fromOnChainOutcomeName(o.outcome) ?? undefined,
          amount,
          remaining: amount,
          price: o.limitPriceBps / 10_000,
          status: 'OPEN' as OrderStatus,
          createdAt: o.createdTs * 1000,
          onChain: true,
          onChainOrderPubkey: o.pubkey,
          onChainMarket: market.onChainMarket,
          currency: market.currency,
        };
      });
      // Las ordenes on-chain de mercados de prediccion no distinguen "bid/ask"
      // como el CLOB de LYNX/SOL (no hay contraparte, se llenan contra el pool):
      // las mostramos todas en bids para YES/A y asks para NO/B, que es lo que
      // consume el resto de la UI del orderbook para pintar dos columnas.
      book.bids = [...(book.bids || []), ...onChainOrders.filter((o) => o.position === 'YES' || o.position === 'DRAW')];
      book.asks = [...(book.asks || []), ...onChainOrders.filter((o) => o.position === 'NO')];
    }
  }

  res.json(book);
});

app.get('/api/positions', (req: any, res) => {
  const wallet = walletFromQuery(req, res);
  if (!wallet) return;
  if (!requireAuthMatchesWallet(req, res, wallet)) return;
  // BE-H-02: Build index of markets by onChainMarket for O(1) lookups
  const marketByOnChain = new Map<string, any>();
  for (const m of store.listMarkets(true)) {
    if (m.onChainMarket) marketByOnChain.set(m.onChainMarket, m);
  }

  const onChainPositions = listPositionsForOwner(wallet)
    .filter((p) => !p.claimed)
    .map((p) => {
      const market = marketByOnChain.get(p.market);
      const onChainMarket = getIndexedMarket(p.market);
      const currency = market?.currency ?? onChainMarket?.currency ?? 'SOL';
      const factor = currency === 'LYNX' ? 1_000_000 : 1_000_000_000;
      const amount = Number(p.amount) / factor;
      let estimatedPayout: number | undefined;
      if (onChainMarket && onChainMarket.status === 'Resolved') {
        const winningTotal = onChainMarket.result === 'Yes' ? BigInt(onChainMarket.yesTotal)
          : onChainMarket.result === 'No' ? BigInt(onChainMarket.noTotal)
          : onChainMarket.result === 'Draw' ? BigInt(onChainMarket.drawTotal) : 0n;
        if (winningTotal > 0n) {
          const payoutPool = (BigInt(onChainMarket.poolTotal) * 9_000n) / 10_000n; // 90% (EVENT_PROTOCOL_FEE_BPS = 10%)
          estimatedPayout = Number((payoutPool * BigInt(p.amount)) / winningTotal) / factor;
        }
      }
      return {
        id: p.pubkey,
        marketId: market?.id ?? p.market,
        onChainMarket: p.market,
        currency,
        position: fromOnChainOutcomeName(p.outcome),
        amount,
        claimed: p.claimed,
        estimatedPayout,
      };
    });

  res.json(onChainPositions);
});

app.get('/api/daostats', asyncRoute(async (_req, res) => {
  try {
    res.json(await fetchStakingStats());
  } catch {
    res.status(503).json({ error: 'No se pueden leer las estadísticas de la cadena ahora mismo.' });
  }
}));

// ==================== ADMIN ENDPOINTS ====================

// Gráficos de precio. El servidor no guarda historial de operaciones desde que
// todo se liquida en la cadena (LYNX-003, fase 2). Antes, sin operaciones,
// devolvía velas INVENTADAS (precio ficticio que oscilaba solo); ahora devuelve
// una lista vacía y la web muestra «Todavía no hay operaciones». Un gráfico real
// exigiría indexar las operaciones de la cadena (mejora pendiente).
app.get('/api/chart/klines', (_req, res) => {
  res.json([]);
});

app.get('/api/notifications', (req, res) => {
  const wallet = walletFromQuery(req, res);
  if (!wallet) return;
  if (!requireAuthMatchesWallet(req, res, wallet)) return;
  res.json(store.listNotifications(wallet));
});

app.post('/api/notifications/read', asyncRoute(async (req, res) => {
  if (!requireAuth(req, res)) return;
  const user = currentUser(req as any);
  const wallet = user?.walletAddress ?? user?.managedWalletAddress;
  if (!wallet) {
    res.status(400).json({ error: 'No wallet associated with this account' });
    return;
  }
  const id = typeof req.body.id === 'string' ? req.body.id : undefined;
  const notifications = store.markNotificationsRead(wallet, id);
  await persist();
  res.json(notifications);
}));

app.post('/api/transactions', tradingRateLimit, asyncRoute(async (req, res) => {
  if (!requireAuth(req, res)) return;
  // This endpoint records a client-side transaction for the UI history/toast. It
  // used to store whatever the client sent and emit a socket event to ANY wallet,
  // with no schema or ownership check — so any authenticated user could:
  //   - pre-register another user's public deposit signature and permanently block
  //     their credit (the deposit replay guard shared this namespace),
  //   - spoof a crypto:tx notification into a victim's socket room,
  //   - stash an unbounded `intent` blob in memory.
  // (audit H-1). Now: validate + bound the body, require the wallet to belong to
  // the caller, and write only to the display history — never the money-signature
  // replay guard, which only the server-verified deposit flow may touch.
  const parsed = z.object({
    signature: z.string().trim().regex(/^[1-9A-HJ-NP-Za-km-z]{32,120}$/, 'Invalid transaction signature'),
    wallet: z.string(),
    intent: z.object({
      action: z.string().max(64).optional(),
      amount: z.number().finite().optional(),
      memo: z.string().max(500).optional(),
    }).optional(),
  }).parse(req.body);

  const wallet = requireWalletBody(req, res, parsed.wallet);
  if (!wallet) return;
  if (!requireAuthMatchesWallet(req, res, wallet)) return;

  const link = `https://explorer.solana.com/tx/${parsed.signature}?cluster=${process.env.SOLANA_CLUSTER || 'devnet'}`;
  try {
    store.addTransaction({
      signature: parsed.signature,
      wallet,
      intent: { action: parsed.intent?.action, amount: parsed.intent?.amount, memo: parsed.intent?.memo },
    });
    emitToWallet(wallet, 'crypto:tx', { signature: parsed.signature, wallet, link, timestamp: Date.now() });
    await persist();
  } catch (e) {
    logger.error({ requestId: (req as any).id, err: e }, 'Failed to persist tx');
  }
  res.json({
    success: true,
    mode: 'registered-intent',
    message: 'Transaction intent registered in the Lynx backend indexer.',
    signature: parsed.signature,
  });
}));

app.get('/api/transactions', (req: any, res) => {
  const wallet = walletFromQuery(req, res);
  if (!wallet) return;
  if (!requireAuthMatchesWallet(req, res, wallet)) return;
  try {
    const list = store.listTransactionsForWallet(wallet);
    res.json(list);
  } catch {
    res.status(500).json({ error: 'Failed to list transactions' });
  }
});

app.post('/api/dev/reset', asyncRoute(async (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    res.status(403).json({ error: 'Development reset is disabled in production' });
    return;
  }
  if (!requireAdmin(req, res)) return;
  store.seed();
  await persist();
  emit('dev:reset', { ok: true });
  res.json({ ok: true });
}));

// Sentry v8: register error handler after all routes, before the generic Express error handler
Sentry.setupExpressErrorHandler(app);

app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  // Camino explícito y NO frágil: un error que declara su propio código HTTP
  // (ver backend/src/errors.ts). El código nuevo debe lanzar un DomainError en
  // vez de confiar en el match por texto de más abajo. Informe BAJA-3.
  if (error instanceof DomainError) {
    if (error.statusCode >= 500) {
      logger.error({ err: error.message }, 'unhandled-error');
      res.status(error.statusCode).json({ error: error.expose ? error.message : 'Internal Server Error' });
      return;
    }
    res.status(error.statusCode).json({ error: error.message });
    return;
  }

  const rawMessage = error instanceof Error ? error.message : 'Internal Server Error';
  const normalizedMessage = rawMessage.toLowerCase();
  // Fallback LEGACY: infiere el status del texto del mensaje. Frágil por diseño
  // (ver comentario y errors.ts); se mantiene solo para los muchos throws de
  // string ya existentes y debería ir retirándose a favor de DomainError.
  const status = error instanceof ZodError
    ? 400
    : normalizedMessage.includes('not found')
      ? 404
      : normalizedMessage.includes('insufficient') ||
          normalizedMessage.includes('closed') ||
          normalizedMessage.includes('not open') ||
          normalizedMessage.includes('cutoff') ||
          normalizedMessage.includes('only available') ||
          normalizedMessage.includes('must choose') ||
          normalizedMessage.includes('already') ||
          normalizedMessage.includes('does not belong') ||
          normalizedMessage.includes('did not win') ||
          normalizedMessage.includes('required') ||
          normalizedMessage.includes('invalid currency') ||
          normalizedMessage.includes('requires a') ||
          normalizedMessage.includes('cannot') ||
          normalizedMessage.includes('expired') ||
          // Business rules that previously fell through to 500 because their
          // wording happened to miss every pattern above: the LYNX burn-boost
          // path throws 'Not enough recent LYNX/SOL trading activity…' and
          // 'This position has no tracked SOL principal and is not eligible…'.
          // Both are ordinary user-facing rejections, but a 500 hid the reason
          // behind a generic 'Internal Server Error' and told the user nothing.
          //
          // FRAGILE BY DESIGN: mapping domain errors to HTTP status by grepping
          // their English prose means any new (or reworded) throw silently
          // becomes a 500. Two of the seven boost messages already fell through
          // that way. This should become an explicit DomainError type carrying
          // its own status; until then, every new throw must be checked against
          // this list.
          normalizedMessage.includes('not enough') ||
          normalizedMessage.includes('not eligible')
        ? 400
        : 500;
  // For 500s: log full details server-side, send only generic message to client
  // to avoid leaking Prisma/RPC internals to potential attackers.
  if (status === 500) {
    logger.error({ err: rawMessage }, 'unhandled-error');
    res.status(500).json({ error: 'Internal Server Error' });
    return;
  }
  res.status(status).json({ error: rawMessage });
});

async function start() {
  if (process.env.NODE_ENV === 'production' && !process.env.RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY is required in production. Email verification and password reset cannot function without it.');
  }
  if (process.env.NODE_ENV === 'production' && !process.env.REDIS_URL) {
    throw new Error(
      'REDIS_URL is required in production. Without it, distributed locks (market resolution, ' +
      'credit approvals, wallet-login signature replay protection, rate limiting) silently fall ' +
      'back to per-instance memory, reopening the exact race conditions they were built to close ' +
      'as soon as more than one backend replica is running.'
    );
  }
  // Fail fast, loudly, at boot rather than silently serving requests with an
  // HTTP-header auth bypass reachable. Belt-and-braces with isTestAuthBypass():
  // that helper already requires NODE_ENV==='test', but a process that has the
  // flag set while claiming to be anything other than a test run is misconfigured
  // badly enough that refusing to start is the only safe response.
  if (process.env.ALLOW_TEST_AUTH_BYPASS === 'true' && process.env.NODE_ENV !== 'test') {
    throw new Error(
      'ALLOW_TEST_AUTH_BYPASS=true requires NODE_ENV=test. This flag enables an ' +
      'HTTP-header authentication bypass and must never be set outside the test suite.'
    );
  }

  if (process.env.NODE_ENV === 'production') {
    // Sin TREASURY_SECRET_KEY ni MANAGED_WALLET_SEED: el servidor ya no custodia
    // fondos ni crea wallets para cuentas de correo (decisión 2026-12-14).
    const required = ['JWT_SECRET', 'DATABASE_URL', 'CORS_ORIGIN', 'APP_URL',
                      'ADMIN_WALLETS', 'REFRESH_SECRET', 'PROGRAM_ID'];
    for (const key of required) {
      if (!process.env[key]) throw new Error(`Missing required env var: ${key}`);
    }
    // Validate ADMIN_WALLETS contains at least 2 valid base58 pubkeys
    const adminWalletsList = (process.env.ADMIN_WALLETS || '').split(',').map(w => w.trim()).filter(Boolean);
    if (adminWalletsList.length < 2) {
      throw new Error('ADMIN_WALLETS must contain at least 2 comma-separated Solana wallet addresses in production');
    }
    for (const w of adminWalletsList) {
      try { new PublicKey(w); } catch {
        throw new Error(`ADMIN_WALLETS contains invalid Solana address: "${w.slice(0, 8)}..."`);
      }
    }
  }
  if (process.env.NODE_ENV === 'production' && persistence.driver !== 'prisma') {
    throw new Error('STORE_DRIVER must be "prisma" in production');
  }
  // audit backend-H1: the business state (balances, orders, order book, seen
  // transactions, pending credit/resolution approvals) lives in this process's
  // memory — loaded from the DB/Redis once at boot and thereafter only WRITTEN
  // back, never re-read. The Redis distributed locks serialize concurrent
  // requests to the SAME key but do NOT synchronize this in-memory state across
  // processes, so running 2+ active replicas behind a load balancer reopens
  // double-spend / "credit request not found on the other replica" races. This
  // service must therefore run as a SINGLE active replica for business state.
  // Read-only/health-check replicas are fine. Set SINGLE_INSTANCE_ACK=true once
  // the deployment guarantees this to silence the warning.
  // Fail closed rather than merely warning (audit M-2): a warning is easy to miss
  // in an orchestrator that auto-scales, and running 2+ active replicas silently
  // reopens double-spend / cross-replica "credit request not found" races (M-1).
  // Refuse to boot in production until the operator has explicitly acknowledged
  // that this is deployed as a single active replica (SINGLE_INSTANCE_ACK=true) —
  // the docker-compose deployment sets it, since it runs exactly one backend.
  if (process.env.NODE_ENV === 'production' && process.env.SINGLE_INSTANCE_ACK !== 'true') {
    throw new Error(
      'Refusing to start: business state (balances, orders, order book, seen ' +
      'signatures, pending credit/resolution approvals) lives in this process\'s ' +
      'memory, so exactly ONE active replica may serve it. Running more than one ' +
      'reopens double-spend and cross-replica approval races. Set ' +
      'SINGLE_INSTANCE_ACK=true to confirm this deployment runs a single active ' +
      'replica, or migrate state.ts to a shared store before scaling out.'
    );
  }

  await persistence.load(store);
  await loadPersistedAuthUsers();
  ensureConfiguredAdminWalletUsers();
  httpServer.listen(port, '0.0.0.0', () => {
    console.log(`Lynx backend listening on http://0.0.0.0:${port}`);
  });
  startChainIndexer();

  // Periodic backup every 30 seconds — limits data loss window if the process dies unexpectedly
  const PERSIST_INTERVAL_MS = 30 * 1000;
  const periodicPersist = setInterval(async () => {
    try {
      await persist();
    } catch (err) {
      console.error('[periodic-persist] failed:', err);
    }
  }, PERSIST_INTERVAL_MS);
  periodicPersist.unref(); // don't block process exit

  // Graceful shutdown: flush state before the process exits
  const gracefulShutdown = async (signal: string) => {
    console.log(`[${signal}] Flushing state before exit...`);
    clearInterval(periodicPersist);
    try {
      await persist();
      console.log('[shutdown] State persisted.');
    } catch (err) {
      console.error('[shutdown] Failed to persist state:', err);
    }
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref(); // force-exit after 5 s
  };

  process.once('SIGTERM', () => gracefulShutdown('SIGTERM'));
  process.once('SIGINT',  () => gracefulShutdown('SIGINT'));
}

if (process.env.NODE_ENV !== 'test') {
  start().catch((error) => {
    console.error('Failed to start Lynx backend:', error);
    process.exit(1);
  });
}

export { app, httpServer, store, emitToWallet };
