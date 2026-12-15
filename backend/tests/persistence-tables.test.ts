import { describe, it, expect, vi, afterEach } from 'vitest';

// Records every call the persistence layer makes against the (fake) database.
const calls = vi.hoisted(() => [] as Array<{ model: string; op: string; args: any }>);

// A PrismaClient stand-in: $transaction runs the callback against a `tx` whose
// model delegates just record their arguments. Everything else in
// @prisma/client (Prisma.Decimal, Prisma.JsonNull, ...) stays real.
vi.mock('@prisma/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@prisma/client')>();
  const delegate = (model: string) =>
    new Proxy({}, {
      get: (_t, op: string) => async (args: unknown) => {
        calls.push({ model, op, args });
        return op === 'findMany' ? [] : { count: 0 };
      },
    });
  const tx = new Proxy({}, { get: (_t, model: string) => delegate(model) });
  class PrismaClient {
    constructor() {
      return new Proxy(this, {
        get: (_t, prop: string) => {
          if (prop === '$transaction') return async (cb: (t: unknown) => unknown) => cb(tx);
          if (prop.startsWith('$')) return async () => undefined;
          return delegate(prop);
        },
      });
    }
  }
  return { ...actual, PrismaClient };
});

import { LynxState } from '../src/state.js';
import { createPersistence } from '../src/persistence.js';

const savedEnv = { STORE_DRIVER: process.env.STORE_DRIVER, DATABASE_URL: process.env.DATABASE_URL };

afterEach(() => {
  process.env.STORE_DRIVER = savedEnv.STORE_DRIVER;
  process.env.DATABASE_URL = savedEnv.DATABASE_URL;
  calls.length = 0;
});

// LYNX-003, fase 2: the migration 20261215000000_remove_legacy_engine drops the
// old internal-engine tables. If the server still touched any of them, every
// save()/load() would fail at runtime once the migration is applied (one
// failing query aborts the whole save transaction). Only these may be used:
const ALLOWED_MODELS = new Set(['market', 'notification', 'transaction', 'user']);

function prismaPersistence() {
  process.env.STORE_DRIVER = 'prisma-test';
  process.env.DATABASE_URL = 'postgresql://fake:fake@localhost:5432/fake';
  return createPersistence();
}

describe('persistence: only the tables that survive LYNX-003 phase 2', () => {
  it('load() reads only markets, notifications and transactions', async () => {
    const persistence = prismaPersistence();
    await persistence.load(new LynxState());
    const models = new Set(calls.map((c) => c.model));
    expect([...models].sort()).toEqual(['market', 'notification', 'transaction']);
  });

  it('save() writes markets, notifications and transactions and nothing else', async () => {
    const persistence = prismaPersistence();
    const store = new LynxState();
    const now = Date.now();
    store.addMarket({
      id: 'm1', title: 't', description: 'd', category: 'c', status: 'OPEN',
      poolAmount: 0, yesAmount: 0, noAmount: 0, burnedAmount: 0, currency: 'SOL',
      oracleId: 'manual:x', oracleMode: 'MANUAL_DEV', createdAt: now, cutoffAt: now + 3_600_000,
    } as any);
    store.notifications.set('W1', [{ id: 'n1', type: 'info', title: 't', message: 'm', timestamp: now, read: false } as any]);
    store.addTransaction({ signature: 'sig1', wallet: 'W1', intent: { action: 'bet' } });

    await persistence.save(store);

    for (const c of calls) expect(ALLOWED_MODELS.has(c.model), `unexpected table ${c.model}`).toBe(true);
    expect(calls.find((c) => c.model === 'market' && c.op === 'upsert')?.args.where).toEqual({ id: 'm1' });
    expect(calls.find((c) => c.model === 'notification' && c.op === 'upsert')?.args.where).toEqual({ id: 'n1' });
    const insert = calls.find((c) => c.model === 'transaction' && c.op === 'createMany');
    expect(insert?.args.data).toEqual([expect.objectContaining({ id: 'sig1', signature: 'sig1', wallet: 'W1' })]);

    // A second save with nothing changed writes nothing (incremental diff).
    calls.length = 0;
    await persistence.save(store);
    expect(calls.filter((c) => c.op !== '$transaction')).toEqual([]);
  });
});
