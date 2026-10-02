// Qué duelos ve cada wallet en la pestaña «Duelos» (GET /api/onchain/duels).
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

const fixtures = vi.hoisted(() => {
  const now = Math.floor(Date.now() / 1000);
  const openMarket = { pubkey: 'MercadoAbierto', title: 'Abierto', status: 'Active', cutoffTs: now + 3600, result: 'Unresolved' };
  const closedMarket = { pubkey: 'MercadoCerrado', title: 'Cerrado', status: 'CutOff', cutoffTs: now - 60, result: 'Unresolved' };
  const resolvedMarket = { pubkey: 'MercadoResuelto', title: 'Resuelto', status: 'Resolved', cutoffTs: now - 7200, result: 'Yes' };
  const duel = (id: string, market: string, creator: string, rival: string, status: string, expiresTs = now + 3600) => ({
    pubkey: id, id, parentMarket: market, creator, rival, amount: '100000000',
    creatorOutcome: 'Yes', rivalOutcome: 'No', duelType: 'OneVOne', status, expiresTs,
  });
  const nobody = '11111111111111111111111111111111';
  return {
    markets: [openMarket, closedMarket, resolvedMarket],
    duels: [
      duel('abiertoDeOtro', 'MercadoAbierto', 'Otro', nobody, 'Open'),
      duel('emparejadoDeOtros', 'MercadoAbierto', 'Otro', 'Tercero', 'Active'),
      duel('miAbierto', 'MercadoAbierto', 'Yo', nobody, 'Open'),
      duel('aceptadoPorMiCerrado', 'MercadoCerrado', 'Otro', 'Yo', 'Active'),
      duel('abiertoCaducado', 'MercadoAbierto', 'Otro', nobody, 'Open', now - 1),
      duel('ganadoPorMi', 'MercadoResuelto', 'Yo', 'Otro', 'Resolved'),
      duel('devueltoAMi', 'MercadoCerrado', 'Yo', nobody, 'Cancelled'),
      duel('resueltoDeOtros', 'MercadoResuelto', 'Otro', 'Tercero', 'Resolved'),
    ],
  };
});

vi.mock('../src/chain.js', () => ({
  listIndexedMarkets: vi.fn(() => fixtures.markets),
  getIndexedMarket: vi.fn((pubkey: string) => fixtures.markets.find((m) => m.pubkey === pubkey)),
  listOpenOrdersForMarket: vi.fn(() => []),
  listPositionsForOwner: vi.fn(() => []),
  listOpenSpotOrders: vi.fn(() => []),
  listIndexedDuels: vi.fn(() => fixtures.duels),
  listIndexedDaoProposals: vi.fn(() => []),
  forceRefresh: vi.fn(async () => undefined),
  getIndexerStatus: vi.fn(() => ({})),
}));

import { onchainRouter } from '../src/onchainRoutes.js';

const app = express().use(onchainRouter);
const ids = (body: { data: { pubkey: string }[] }) => body.data.map((d) => d.pubkey).sort();

describe('GET /api/onchain/duels', () => {
  it('without a wallet, lists only duels anyone can still accept', async () => {
    const res = await request(app).get('/api/onchain/duels').expect(200);
    expect(ids(res.body)).toEqual(['abiertoDeOtro', 'miAbierto']);
  });

  it("adds the wallet's own unresolved duels, even after betting closed, but not others' matched duels", async () => {
    const res = await request(app).get('/api/onchain/duels?wallet=Yo').expect(200);
    expect(ids(res.body)).toEqual(['abiertoDeOtro', 'aceptadoPorMiCerrado', 'miAbierto']);
  });

  it("«Completados» lists only the wallet's finished duels, with its market's result", async () => {
    const res = await request(app).get('/api/onchain/duels?wallet=Yo&completed=1').expect(200);
    expect(ids(res.body)).toEqual(['devueltoAMi', 'ganadoPorMi']);
    const won = res.body.data.find((d: { pubkey: string }) => d.pubkey === 'ganadoPorMi');
    expect(won).toMatchObject({ marketTitle: 'Resuelto', marketResult: 'Yes', creatorOutcome: 'Yes' });
  });
});
