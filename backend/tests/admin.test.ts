// Sección «Administración»: quién ve el menú, contraseña + autenticador de cada
// wallet, y qué mercados le enseña. La cadena se sustituye por datos fijos: aquí
// se prueba el servidor, no Solana.
import request from 'supertest';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import bcrypt from 'bcryptjs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const fixtures = vi.hoisted(() => {
  const now = Math.floor(Date.now() / 1000);
  return {
    now,
    signers: [] as string[],
    markets: [
      { pubkey: 'MercadoPendiente1111111111111111111111111111', id: '1', title: '¿Pendiente?', currency: 'SOL', status: 'CutOff', isTernary: false, cutoffTs: now - 7200, resolveTs: now - 60, poolTotal: '100', yesTotal: '60', noTotal: '40', drawTotal: '0', result: 'Unresolved', proposedTs: 0 },
      { pubkey: 'MercadoResuelto11111111111111111111111111111', id: '2', title: 'Ya resuelto', currency: 'SOL', status: 'Resolved', isTernary: false, cutoffTs: now - 7200, resolveTs: now - 60, poolTotal: '0', yesTotal: '0', noTotal: '0', drawTotal: '0', result: 'Yes', proposedTs: 0 },
      { pubkey: 'MercadoFuturo111111111111111111111111111111', id: '3', title: 'Aún no toca', currency: 'SOL', status: 'Active', isTernary: false, cutoffTs: now + 3600, resolveTs: now + 7200, poolTotal: '0', yesTotal: '0', noTotal: '0', drawTotal: '0', result: 'Unresolved', proposedTs: 0 },
    ],
  };
});

vi.mock('../src/chain.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/chain.js')>();
  return {
    ...actual,
    startChainIndexer: vi.fn(async () => undefined),
    getIndexerStatus: vi.fn(() => ({ running: false, lastSlot: 0, lastError: null })),
    fetchMultisigInfo: vi.fn(async () => ({
      address: 'FirmaMultiple111111111111111111111111111111', signers: fixtures.signers, threshold: 2, proposalSeq: '3',
    })),
    fetchOpenResolutionProposals: vi.fn(async () => [{
      pubkey: 'Propuesta1111111111111111111111111111111111', proposer: fixtures.signers[0], actionVariant: 5,
      market: fixtures.markets[0].pubkey, result: 'Yes', approvals: [fixtures.signers[0]],
      thresholdReachedTs: 0, executed: false, cancelled: false, createdTs: fixtures.now - 30, expiresTs: fixtures.now + 86_400,
    }]),
    getTreasuryAddress: vi.fn(async () => 'Tesoreria11111111111111111111111111111111111'),
    listIndexedMarkets: vi.fn(() => fixtures.markets),
    invalidateAdminChainCache: vi.fn(),
  };
});

import { app } from '../src/server.js';
import express from 'express';
import { createAdminRouter, resetAdminStateForTests } from '../src/adminRoutes.js';
import { generateTotpSecret, totpCodeAt } from '../src/totp.js';

const keypair = (seed: number) => nacl.sign.keyPair.fromSeed(new Uint8Array(32).fill(seed));
const walletOf = (kp: nacl.SignKeyPair) => bs58.encode(kp.publicKey);

const signerA = keypair(0x21); // con contraseña y autenticador
const signerB = keypair(0x22); // firmante, pero sin dar de alta todavía
const signerD = keypair(0x24); // con credenciales, para probar el límite de intentos
const stranger = keypair(0x23); // no es firmante

const PASSWORD_A = 'Clave-de-A-1';
const PASSWORD_D = 'Clave-de-D-1';
const secretA = generateTotpSecret();
const secretD = generateTotpSecret();
const codeA = (offsetSteps = 0) => totpCodeAt(secretA, Date.now() + offsetSteps * 30_000);

async function login(kp: nacl.SignKeyPair, agent = request.agent(app)) {
  const wallet = walletOf(kp);
  const signatureMessage = JSON.stringify({
    app: 'lynx', action: 'LYNX_LOGIN', wallet, issuedAt: new Date().toISOString(),
    nonce: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  });
  const signature = Buffer.from(nacl.sign.detached(new TextEncoder().encode(signatureMessage), kp.secretKey)).toString('base64');
  const res = await agent.post('/auth/wallet-login').send({ wallet, signatureMessage, signature }).expect(200);
  return { agent, token: res.body.token as string };
}

beforeAll(async () => {
  fixtures.signers.push(walletOf(signerA), walletOf(signerB), walletOf(signerD));
  process.env[`ADMIN_PASSWORD_HASH_${walletOf(signerA)}`] = await bcrypt.hash(PASSWORD_A, 4);
  process.env[`ADMIN_TOTP_SECRET_${walletOf(signerA)}`] = secretA;
  process.env[`ADMIN_PASSWORD_HASH_${walletOf(signerD)}`] = await bcrypt.hash(PASSWORD_D, 4);
  process.env[`ADMIN_TOTP_SECRET_${walletOf(signerD)}`] = secretD;
});

beforeEach(() => resetAdminStateForTests());

describe('Administración', () => {
  it('requires a logged-in session', async () => {
    await request(app).get('/admin/access').expect(401);
    await request(app).post('/admin/unlock').send({ password: 'x', code: '123456' }).expect(401);
    await request(app).get('/admin/resolutions').expect(401);
  });

  it('hides the menu from a wallet that is not a multisig signer', async () => {
    const { agent, token } = await login(stranger);
    const access = await agent.get('/admin/access').set('Authorization', `Bearer ${token}`).expect(200);
    expect(access.body).toEqual({ isAdmin: false, configured: false, unlocked: false });
    await agent.post('/admin/unlock').set('Authorization', `Bearer ${token}`)
      .send({ password: PASSWORD_A, code: codeA() }).expect(403);
  });

  it('tells a signer without credentials how to set them up', async () => {
    const { agent, token } = await login(signerB);
    const access = await agent.get('/admin/access').set('Authorization', `Bearer ${token}`).expect(200);
    expect(access.body).toEqual({ isAdmin: true, configured: false, unlocked: false });
    const res = await agent.post('/admin/unlock').set('Authorization', `Bearer ${token}`)
      .send({ password: 'lo-que-sea', code: '123456' }).expect(503);
    expect(res.body.error).toContain('configurar-admin');
  });

  it('opens only with this wallet’s password AND a fresh authenticator code', async () => {
    const { agent, token } = await login(signerA);
    const auth = { Authorization: `Bearer ${token}` };
    await agent.get('/admin/resolutions').set(auth).expect(403);

    const wrongPassword = await agent.post('/admin/unlock').set(auth).send({ password: 'mala', code: codeA() }).expect(401);
    expect(wrongPassword.body.error).toBe('Contraseña incorrecta.');
    const wrongCode = await agent.post('/admin/unlock').set(auth)
      .send({ password: PASSWORD_A, code: codeA(10) }).expect(401);
    expect(wrongCode.body.error).toContain('Código');

    const code = codeA();
    const ok = await agent.post('/admin/unlock').set(auth).send({ password: PASSWORD_A, code }).expect(200);
    const cookie = String(ok.headers['set-cookie']);
    expect(cookie).toContain('lynx_admin=');
    expect(cookie).toContain('Path=/admin');
    expect(cookie).toContain('HttpOnly');

    const access = await agent.get('/admin/access').set(auth).expect(200);
    expect(access.body.unlocked).toBe(true);

    // Un código solo vale una vez.
    await agent.post('/admin/lock').expect(200);
    await agent.post('/admin/unlock').set(auth).send({ password: PASSWORD_A, code }).expect(401);
  });

  it('lists only markets waiting for a result, with their open proposal', async () => {
    const { agent, token } = await login(signerA);
    const auth = { Authorization: `Bearer ${token}` };
    await agent.post('/admin/unlock').set(auth).send({ password: PASSWORD_A, code: codeA() }).expect(200);
    const res = await agent.get('/admin/resolutions').set(auth).expect(200);
    expect(res.body.me).toBe(walletOf(signerA));
    expect(res.body.treasury).toBe('Tesoreria11111111111111111111111111111111111');
    expect(res.body.multisig.signers).toEqual(fixtures.signers);
    expect(res.body.markets.map((m: { title: string }) => m.title)).toEqual(['¿Pendiente?']);
    expect(res.body.markets[0].proposals).toEqual([expect.objectContaining({
      proposer: walletOf(signerA), result: 'Yes', approvals: [walletOf(signerA)],
    })]);
  });

  it('does not let another session reuse the admin cookie', async () => {
    const a = await login(signerA);
    await a.agent.post('/admin/unlock').set('Authorization', `Bearer ${a.token}`)
      .send({ password: PASSWORD_A, code: codeA() }).expect(200);
    // Misma cookie (mismo agente), pero la sesión es ahora la de otra wallet.
    const b = await login(signerB, a.agent);
    await a.agent.get('/admin/resolutions').set('Authorization', `Bearer ${b.token}`).expect(403);
  });

  it('stays open until logout, and logging out closes it', async () => {
    const { agent, token } = await login(signerA);
    const auth = { Authorization: `Bearer ${token}` };
    await agent.post('/admin/unlock').set(auth).send({ password: PASSWORD_A, code: codeA() }).expect(200);
    await agent.get('/admin/resolutions').set(auth).expect(200);
    await agent.post('/auth/logout').expect(200);
    const res = await agent.get('/admin/resolutions').set(auth).expect(403);
    expect(res.body.locked).toBe(true);
  });

  it('blocks a wallet for 15 minutes after 5 failed attempts', async () => {
    const { agent, token } = await login(signerD);
    const auth = { Authorization: `Bearer ${token}` };
    for (let i = 0; i < 5; i++) {
      await agent.post('/admin/unlock').set(auth).send({ password: 'mala', code: '000000' }).expect(401);
    }
    const res = await agent.post('/admin/unlock').set(auth)
      .send({ password: PASSWORD_D, code: totpCodeAt(secretD, Date.now()) }).expect(429);
    expect(res.body.error).toContain('15 minutos');
  });

  it('forgets an open administration once its time is up, even without logout', async () => {
    // Router aislado con un plazo de 1 minuto: con el de la web (7 días) caducaría
    // antes la sesión que la administración.
    const mini = express();
    mini.use(express.json());
    mini.use(createAdminRouter({
      sessionUser: () => ({ userId: 'u-caducidad', wallet: walletOf(signerA) }),
      cookieSecure: false,
      cookieMaxAgeMs: 60_000,
    }));
    const agent = request.agent(mini);
    await agent.post('/admin/unlock').send({ password: PASSWORD_A, code: codeA() }).expect(200);
    await agent.get('/admin/resolutions').expect(200);
    const realNow = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(realNow + 61_000);
    try {
      const res = await agent.get('/admin/resolutions').expect(403);
      expect(res.body.locked).toBe(true);
    } finally {
      clock.mockRestore();
    }
  });
});
