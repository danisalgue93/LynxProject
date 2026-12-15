import request from 'supertest';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// POST /api/markets verifies on-chain that the market account exists, is owned
// by our program, and that `signature` is a confirmed transaction touching it
// (audit finding A3). That is correct in production, but it makes the suite
// depend on a live Solana RPC holding accounts that a unit test never creates —
// which is why every market-creating test 400'd with "No account found
// on-chain". Stub the chain seam here rather than adding a
// skip-verification flag to production code: a test-only escape hatch in the
// server is exactly the kind of backdoor this codebase already had too many of.
//
// Must be declared before importing server.js — vi.mock is hoisted, so the
// module graph sees the stub.
vi.mock('../src/chain.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/chain.js')>();
  return {
    ...actual,
    // No-op the background indexer: it opens sockets and polls an RPC forever.
    startChainIndexer: vi.fn(async () => undefined),
    getIndexerStatus: vi.fn(() => ({ running: false, lastSlot: 0, lastError: null })),
    verifyOnChainMarketCreation: vi.fn(async ({ expectedTitle }: { expectedTitle?: string }) => ({
      ok: true as const,
      onChainTitle: expectedTitle ?? 'Admin created binary market',
    })),
  };
});

import { app, store } from '../src/server.js';

const sig = 'TEST_SIGNATURE_123';

// Admin identity comes from ADMIN_WALLETS (set in vitest.config.ts) — there are
// no hardcoded admin credentials. These seeds must stay in sync with the
// wallets listed there.
const ADMIN_SEEDS = { primary: 7, secondary: 9 } as const;

function adminKeypair(which: keyof typeof ADMIN_SEEDS = 'primary') {
  return nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(ADMIN_SEEDS[which]));
}

export function adminWallet(which: keyof typeof ADMIN_SEEDS = 'primary') {
  return bs58.encode(adminKeypair(which).publicKey);
}

/**
 * Authenticates an admin the way a real client does: sign the LYNX_LOGIN
 * challenge with the wallet's ed25519 key and exchange it for a JWT.
 *
 * The previous version of this helper pinged /api/health with the test-bypass
 * header and then returned the literal string 'test-admin-token'. That string
 * was sent as `Authorization: Bearer test-admin-token`, which is not a JWT, so
 * verifyToken() rejected it and every admin-guarded request 401'd — the whole
 * suite (30 tests) was red. Signing for real also means these tests now
 * actually exercise the wallet-login path, signature verification, and the
 * admin-role derivation from ADMIN_WALLETS, instead of bypassing all three.
 */
async function loginAdmin(which: keyof typeof ADMIN_SEEDS = 'primary') {
  const kp = adminKeypair(which);
  const wallet = bs58.encode(kp.publicKey);
  const signatureMessage = JSON.stringify({
    app: 'lynx',
    action: 'LYNX_LOGIN',
    wallet,
    issuedAt: new Date().toISOString(),
    // Ed25519 is deterministic, and the server consumes each signature exactly
    // once to block replay. Without a nonce, two logins issued within the same
    // millisecond would produce an identical signature and the second would be
    // rejected as a replay.
    nonce: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
  const signature = Buffer.from(
    nacl.sign.detached(new TextEncoder().encode(signatureMessage), kp.secretKey)
  ).toString('base64');

  const response = await request(app)
    .post('/auth/wallet-login')
    .send({ wallet, signatureMessage, signature })
    .expect(200);
  return response.body.token as string;
}

export type Actor = { token: string; wallet: string; cookie: string[] };

function getSetCookieHeader(headers: Record<string, unknown>) {
  const values = headers['set-cookie'];
  if (Array.isArray(values)) return values;
  if (typeof values === 'string') return [values];
  return [];
}

/**
 * Logs in a fresh user with their own wallet, the only way in since
 * 2026-12-14 (email accounts were removed): a new ed25519 keypair signs the
 * LYNX_LOGIN challenge, exactly as Phantom does for a real user.
 */
async function registerUser(_label: string): Promise<Actor> {
  const kp = nacl.sign.keyPair();
  const wallet = bs58.encode(kp.publicKey);
  const signatureMessage = JSON.stringify({
    app: 'lynx',
    action: 'LYNX_LOGIN',
    wallet,
    issuedAt: new Date().toISOString(),
    nonce: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
  const signature = Buffer.from(
    nacl.sign.detached(new TextEncoder().encode(signatureMessage), kp.secretKey)
  ).toString('base64');
  const response = await request(app)
    .post('/auth/wallet-login')
    .send({ wallet, signatureMessage, signature })
    .expect(200);
  return { token: response.body.token as string, wallet, cookie: getSetCookieHeader(response.headers as Record<string, unknown>) };
}

function auth(token: string) {
  return { Authorization: `Bearer ${token}` };
}

async function createMarket(token: string, input: Partial<Record<string, any>> = {}) {
  const now = Date.now();
  const response = await request(app)
    .post('/api/markets')
    .set(auth(token))
    .send({
      id: input.id || `market-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      title: input.title || 'Admin created binary market',
      description: input.description || 'Test settlement rules',
      category: input.category || 'Test',
      currency: input.currency || 'SOL',
      isTernary: input.isTernary || false,
      oracleId: input.oracleId || 'manual:test',
      cutoffAt: input.cutoffAt || now + 60 * 60 * 1000,
      resolveAt: input.resolveAt || now + 2 * 60 * 60 * 1000,
      signature: input.signature || sig,
      // Must be a real base58 Solana pubkey: POST /api/markets validates it.
      onChainMarket: input.onChainMarket || 'FMUEmtxhU46GzhKF4FW9MLJdQWiLgjiXP9TYRWSrqTpV'
    })
    .expect(201);
  return response.body;
}

describe('Lynx backend API', () => {
  beforeEach(() => {
    app.locals.testBypassAuth = true;
    store.seed();
  });

  // This used to log in as a seeded admin@lynx.local / admin123 account. Those
  // hardcoded credentials were deliberately deleted — admin identity now comes
  // only from ADMIN_WALLETS via signed wallet-login. Asserting the old account
  // is *gone* is worth more than asserting it works: it keeps the backdoor shut.
  it('grants admin role only through signed wallet-login, not a seeded password account', async () => {
    // Since 2026-12-14 there is no password login at all: the route is gone.
    await request(app)
      .post('/auth/login')
      .send({ email: 'admin@lynx.local', password: 'admin123' })
      .expect(404);

    const token = await loginAdmin('primary');
    // /auth/me returns the public user object directly, not wrapped in { user }.
    const me = await request(app).get('/auth/me').set(auth(token)).expect(200);
    expect(me.body.role).toBe('admin');
    expect(me.body.walletAddress).toBe(adminWallet('primary'));
  });

  it('revokes the refresh token on logout so it cannot mint new sessions', async () => {
    const { cookie } = await registerUser('revoke');

    // Works before logout.
    await request(app).post('/auth/refresh').set('Cookie', cookie).expect(200);

    await request(app).post('/auth/logout').set('Cookie', cookie).expect(200);

    // A stolen refresh token must be dead the moment the user logs out. Without
    // revocation it would keep minting access tokens until it expired by itself,
    // which is the whole reason logout exists.
    await request(app).post('/auth/refresh').set('Cookie', cookie).expect(401);
  });

  it('refreshes access tokens from the httpOnly refresh cookie', async () => {
    // Any real account works here; the point is the cookie mechanics.
    const { cookie, wallet } = await registerUser('refresh');
    expect(cookie.length).toBeGreaterThan(0);
    expect(cookie.join('; ')).toContain('HttpOnly');
    expect(cookie.join('; ')).toContain('SameSite=Strict');

    const refreshed = await request(app)
      .post('/auth/refresh')
      .set('Cookie', cookie)
      .expect(200);

    expect(refreshed.body.token).toBeTypeOf('string');
    // The refresh token must never be echoed in the body — it lives in the
    // httpOnly cookie precisely so JavaScript cannot read it.
    expect(refreshed.body.refreshToken).toBeUndefined();
    expect(refreshed.body.user.walletAddress).toBe(wallet);
  });

  // GET /api/markets and /api/duels are paginated: they answer
  // { data, total, limit, offset }, not a bare array. Unbounded list responses
  // are a DoS vector, so the envelope is deliberate and these assertions follow
  // the code rather than the other way round.
  // Decision 2026-12-14: the server never holds user funds and there are no
  // email accounts. Every route of the old internal balance and of email/password
  // auth must be gone, not merely guarded.
  it('no longer exposes internal-balance or email-account routes', async () => {
    const user = await registerUser('removed-routes');
    const gone: Array<[string, string]> = [
      ['post', '/auth/register'], ['post', '/auth/login'], ['post', '/auth/request-password-reset'],
      ['post', '/auth/link-wallet'], ['post', '/api/ledger/deposit'], ['post', '/api/ledger/withdraw'],
      ['post', '/api/ledger/approve'], ['post', '/api/admin/credits/propose'], ['post', '/api/markets/x/trades'],
      ['post', '/api/orders'], ['post', '/api/duels'], ['post', '/api/staking/stake'],
      ['post', '/api/positions/x/claim'], ['post', '/api/proposals/x/vote'], ['get', '/api/portfolio'],
    ];
    for (const [method, path] of gone) {
      const r = await (request(app) as any)[method](path).set(auth(user.token)).send({ wallet: user.wallet });
      expect(r.status, `${method.toUpperCase()} ${path}`).toBe(404);
    }
  });

  // The chart endpoint used to invent candles (a price that drifted on its own)
  // whenever there were no trades; the web showed them as real history. With
  // no trade history kept off-chain any more (LYNX-003 phase 2) it must say so.
  it('serves no invented chart data and no off-chain trade history', async () => {
    for (const q of ['symbol=LYNX&interval=1d&limit=60', 'marketId=any&interval=1h&limit=48']) {
      const r = await request(app).get(`/api/chart/klines?${q}`).expect(200);
      expect(r.body, q).toEqual([]);
    }
    const book = await request(app).get('/api/orderbook?pair=LYNX/SOL').expect(200);
    expect(book.body.recentTrades).toEqual([]);
  });

  it('starts without demo markets by default', async () => {
    const response = await request(app).get('/api/markets').expect(200);
    expect(response.body.data).toEqual([]);
    expect(response.body.total).toBe(0);
  });

  it('allows only admins to create signed markets', async () => {
    const adminToken = await loginAdmin();
    const user = await registerUser('not-admin');

    await request(app)
      .post('/api/markets')
      .set(auth(user.token))
      .send({ title: 'User market', signature: sig })
      .expect(403);

    const market = await createMarket(adminToken, { id: 'market-admin-created' });
    expect(market.id).toBe('market-admin-created');
    expect(market.onChainSignature).toBe(sig);
  });

  it('rejects unsigned admin market creation', async () => {
    const adminToken = await loginAdmin();
    await request(app)
      .post('/api/markets')
      .set(auth(adminToken))
      .send({ title: 'Unsigned market' })
      .expect(400);
  });

  it('drops a market once its cutoffAt elapses, with no manual admin cutoff call', async () => {
    const adminToken = await loginAdmin();
    const now = Date.now();
    const market = await createMarket(adminToken, {
      id: 'market-listing-elapsed',
      cutoffAt: now + 50,
      resolveAt: now + 1000 * 60 * 60
    });

    const beforeCutoff = await request(app).get('/api/markets').expect(200);
    expect(beforeCutoff.body.data.some((m: any) => m.id === market.id)).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 80));

    // The wall clock alone closes the market — no admin call, no cron, no
    // on-chain crank. This is what stops long-expired markets from lingering
    // in the UI as if they were still live.
    const listed = await request(app).get('/api/markets').expect(200);
    expect(listed.body.data.some((m: any) => m.id === market.id)).toBe(false);

    // Reading it directly also reconciles the stale status on the fly.
    const direct = await request(app).get(`/api/markets/${market.id}`).expect(200);
    expect(direct.body.status).toBe('CUT_OFF');
  });

  it('clears indexed transactions on development reset', async () => {
    const user = await registerUser('tx-reset-user');
    const adminToken = await loginAdmin();

    await request(app)
      .post('/api/transactions')
      // A base58, signature-shaped value: the route now validates the format
      // (part of the H-1 hardening), so the old 'TEST_SIGNATURE' placeholder is
      // correctly rejected.
      .send({ signature: 'TxSignature' + 'a'.repeat(60), wallet: user.wallet })
      .set(auth(user.token))
      .expect(200);

    await request(app).post('/api/dev/reset').set(auth(adminToken)).expect(200);

    const response = await request(app)
      .get(`/api/transactions?wallet=${encodeURIComponent(user.wallet)}`)
      .set(auth(user.token))
      .expect(200);
    expect(response.body).toHaveLength(0);
  });

  // Regression for audit H-1: POST /api/transactions must not let a user register
  // a transaction under someone else's wallet (which previously allowed poisoning
  // another user's history and spoofing a crypto:tx socket event to their room).
  it('rejects registering a transaction under a wallet the caller does not own', async () => {
    const attacker = await registerUser('tx-attacker');
    const victim = await registerUser('tx-victim');

    await request(app)
      .post('/api/transactions')
      .send({ signature: 'VictimSig' + 'b'.repeat(60), wallet: victim.wallet })
      .set(auth(attacker.token))
      .expect(403);

    // The victim's transaction history stays empty — nothing was written for them.
    const victimTxs = await request(app)
      .get(`/api/transactions?wallet=${encodeURIComponent(victim.wallet)}`)
      .set(auth(victim.token))
      .expect(200);
    expect(victimTxs.body).toHaveLength(0);
  });

  // These were `it.skip` stubs with empty bodies (BE-L-08) — coverage that was
  // declared but never existed. Several were excused as "requires a real Solana
  // wallet"; the suite now derives deterministic ed25519 keypairs and signs for
  // real, so that is no longer a blocker.
  describe('wallet-login endpoint', () => {
    /** Signs the LYNX_LOGIN challenge with an arbitrary keypair. */
    function signLogin(kp: nacl.SignKeyPair, overrides: Record<string, unknown> = {}) {
      const wallet = bs58.encode(kp.publicKey);
      const signatureMessage = JSON.stringify({
        app: 'lynx',
        action: 'LYNX_LOGIN',
        wallet,
        issuedAt: new Date().toISOString(),
        nonce: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        ...overrides,
      });
      const signature = Buffer.from(
        nacl.sign.detached(new TextEncoder().encode(signatureMessage), kp.secretKey)
      ).toString('base64');
      return { wallet, signatureMessage, signature };
    }

    it('authenticates a valid wallet signature and returns a JWT', async () => {
      const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(31));
      const response = await request(app).post('/auth/wallet-login').send(signLogin(kp)).expect(200);

      expect(response.body.token).toBeTypeOf('string');
      expect(response.body.user.walletAddress).toBe(bs58.encode(kp.publicKey));
      // A non-ADMIN_WALLETS wallet must never be handed the admin role.
      expect(response.body.user.role).not.toBe('admin');
      // The refresh token belongs in the httpOnly cookie, never the body.
      expect(response.body.refreshToken).toBeUndefined();
      expect(getSetCookieHeader(response.headers as Record<string, unknown>).join('; ')).toContain('HttpOnly');
    });

    it('rejects a signature that does not match the claimed wallet', async () => {
      const attacker = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(32));
      const victimWallet = bs58.encode(nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(33)).publicKey);
      // Attacker signs with their own key but claims to be the victim.
      const payload = signLogin(attacker);
      await request(app)
        .post('/auth/wallet-login')
        .send({ ...payload, wallet: victimWallet })
        .expect(401);
    });

    it('rejects a replayed signature', async () => {
      const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(34));
      const payload = signLogin(kp);
      await request(app).post('/auth/wallet-login').send(payload).expect(200);
      // Ed25519 is deterministic, so a captured message+signature pair would
      // otherwise stay valid for its whole freshness window.
      await request(app).post('/auth/wallet-login').send(payload).expect(401);
    });

    it('rejects a stale login challenge', async () => {
      const kp = nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(35));
      const stale = signLogin(kp, { issuedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString() });
      await request(app).post('/auth/wallet-login').send(stale).expect(401);
    });
  });

  describe('onchain endpoints', () => {
    it('reports indexer status', async () => {
      const response = await request(app).get('/api/onchain/status').expect(200);
      expect(response.body).toBeTypeOf('object');
      expect(response.body).toHaveProperty('running');
    });

    it('lists indexed on-chain markets', async () => {
      const response = await request(app).get('/api/onchain/markets').expect(200);
      // The indexer is stubbed in this suite, so the list is empty — the
      // contract under test is that the route answers with a shape clients can
      // iterate, not with an error.
      expect(Array.isArray(response.body) || Array.isArray(response.body?.data)).toBe(true);
    });

    it('accepts a sync trigger', async () => {
      const response = await request(app).post('/api/onchain/sync').send({});
      expect([200, 202]).toContain(response.status);
    });
  });

  describe('notifications endpoints', () => {
    it("returns the authenticated wallet's notifications and marks them read", async () => {
      const user = await registerUser('notify-user');

      const listed = await request(app)
        .get(`/api/notifications?wallet=${encodeURIComponent(user.wallet)}`)
        .set(auth(user.token))
        .expect(200);
      expect(Array.isArray(listed.body)).toBe(true);

      await request(app)
        .post('/api/notifications/read')
        .set(auth(user.token))
        .send({})
        .expect(200);

      const afterRead = await request(app)
        .get(`/api/notifications?wallet=${encodeURIComponent(user.wallet)}`)
        .set(auth(user.token))
        .expect(200);
      expect(afterRead.body.every((n: any) => n.read !== false)).toBe(true);
    });

    it("refuses to read another wallet's notifications", async () => {
      const victim = await registerUser('notify-victim');
      const attacker = await registerUser('notify-attacker');

      await request(app)
        .get(`/api/notifications?wallet=${encodeURIComponent(victim.wallet)}`)
        .set(auth(attacker.token))
        .expect(403);
    });
  });
});
