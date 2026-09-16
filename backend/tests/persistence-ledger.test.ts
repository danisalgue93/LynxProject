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

// Regression: save() stripped `type` from every new ledger entry before
// createMany, but LedgerEntry.type is a required column. Prisma rejected the
// insert ("Argument `type` is missing"), and because every table is written in
// one transaction, a single ledger entry blocked ALL persistence — surfacing as
// a 500 on /api/ledger/approve when a user tried to create a duel.
describe('persistence: ledger entries keep their type', () => {
  it('sends `type` in the ledger insert', async () => {
    process.env.STORE_DRIVER = 'prisma-test';
    process.env.DATABASE_URL = 'postgresql://fake:fake@localhost:5432/fake';
    const persistence = createPersistence();

    const store = new LynxState();
    store.ledger.set('ledger_regresion', {
      id: 'ledger_regresion',
      wallet: '9Jga2n3B8bQr1gCJJRE6Ei7XhsntoUQ1bYWJBSZPYr5d',
      type: 'APPROVE',
      status: 'COMPLETED',
      reference: 'approve_regresion',
      createdAt: Date.now(),
    });

    await persistence.save(store);

    const insert = calls.find((c) => c.model === 'ledgerEntry' && c.op === 'createMany');
    expect(insert, 'save() should insert the new ledger entry').toBeDefined();
    const row = (insert!.args.data as Array<Record<string, unknown>>).find((r) => r.id === 'ledger_regresion');
    expect(row).toMatchObject({ id: 'ledger_regresion', type: 'APPROVE' });
  });
});
