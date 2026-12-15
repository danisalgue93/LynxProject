import { describe, it, expect } from 'vitest';
import { Prisma } from '@prisma/client';
import { dbToMarket } from '../src/persistence.js';

// Regression for the money-corruption bug: Prisma returns Decimal columns as
// Decimal objects whose valueOf() is a string, so `a + b` string-concatenates
// ("10" + 5 -> "105") instead of adding. dbToMarket must coerce every Decimal
// field to a real number on load. (The wallet and ledger converters it also
// covered were removed with their tables in LYNX-003 phase 2.)
describe('persistence: Decimal columns are coerced to numbers on load', () => {
  const D = (v: string) => new Prisma.Decimal(v);

  it('dbToMarket pool amounts are numbers', () => {
    const m = dbToMarket({
      id: 'M1', title: 't', description: 'd', category: 'c', status: 'OPEN',
      poolAmount: D('100'), yesAmount: D('60'), noAmount: D('40'),
      drawAmount: null, burnedAmount: D('0'),
      isTernary: false, currency: 'SOL', oracleId: 'o', oracleMode: 'manual',
      createdAt: new Date(), cutoffAt: new Date(),
    });
    expect(typeof m.poolAmount).toBe('number');
    expect(m.poolAmount + 1).toBe(101);
    expect(m.yesAmount + m.noAmount).toBe(100);
  });
});
