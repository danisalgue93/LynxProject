import { Prisma, PrismaClient } from '@prisma/client';
import type { LynxState } from './state.js';
import type { Market, Notification } from './types.js';

/**
 * Guarda en PostgreSQL el registro del servidor (ver state.ts): mercados
 * (datos descriptivos), notificaciones e historial de transacciones, además de
 * los usuarios. Desde la fase 2 de LYNX-003 (2026-12-15) ya no hay tablas de
 * saldos, posiciones, órdenes, operaciones, duelos, propuestas, votos, apuntes
 * ni tesorería: el dinero solo vive en la cadena.
 */
export interface Persistence {
  driver: 'memory' | 'prisma';
  load(store: LynxState): Promise<void>;
  save(store: LynxState): Promise<void>;
  loadAuthUsers<T>(): Promise<[string, T][] | undefined>;
  // BE-H-08: Accepts a single user (id, object) instead of the full array to avoid
  // rewriting every user row on every auth-related state change.
  saveAuthUser<T>(userId: string, user: T): Promise<void>;
}

// ── DateTime helpers ──────────────────────────────────────────────────────────
// In-memory types use number (ms since epoch); DB uses DateTime (Date objects).

function msToDate(ms: number): Date { return new Date(ms); }
function dateToMs(d: Date): number { return d.getTime(); }
function msToDateOpt(ms?: number): Date | null { return ms != null ? new Date(ms) : null; }
function dateToMsOpt(d: Date | null): number | undefined { return d != null ? d.getTime() : undefined; }

// ── In-memory → DB converters ─────────────────────────────────────────────────

function marketToDb(m: Market) {
  return {
    id:               m.id,
    title:            m.title,
    description:      m.description,
    category:         m.category,
    imageUrl:         m.imageUrl ?? null,
    status:           m.status,
    poolAmount:       m.poolAmount,
    yesAmount:        m.yesAmount,
    noAmount:         m.noAmount,
    drawAmount:       m.drawAmount ?? null,
    burnedAmount:     m.burnedAmount,
    isTernary:        m.isTernary ?? false,
    currency:         m.currency,
    oracleId:         m.oracleId,
    oracleMode:       m.oracleMode,
    onChainMarket:    m.onChainMarket ?? null,
    onChainSignature: m.onChainSignature ?? null,
    createdBy:        m.createdBy ?? null,
    createdAt:        msToDate(m.createdAt),
    cutoffAt:         msToDate(m.cutoffAt),
    resolveAt:        msToDateOpt(m.resolveAt),
    oracleDeadline:   msToDateOpt(m.oracleDeadline),
    resolvedAt:       msToDateOpt(m.resolvedAt),
    result:           m.result ?? null,
  };
}

function notificationToDb(wallet: string, n: Notification) {
  return {
    id:        n.id,
    wallet,
    type:      n.type,
    title:     n.title,
    message:   n.message,
    timestamp: msToDate(n.timestamp),
    read:      n.read,
  };
}

function transactionToDb(id: string, t: { signature: string; wallet?: string; intent?: any; timestamp: number }) {
  return {
    id,
    signature: t.signature,
    wallet:    t.wallet ?? null,
    intent:    (t.intent ?? Prisma.JsonNull) as Prisma.InputJsonValue | typeof Prisma.JsonNull,
    timestamp: msToDate(t.timestamp),
  };
}

// ── DB → In-memory converters ─────────────────────────────────────────────────

export function dbToMarket(r: any): Market {
  return {
    id:               r.id,
    title:            r.title,
    description:      r.description,
    category:         r.category,
    imageUrl:         r.imageUrl ?? undefined,
    status:           r.status,
    // Decimal → number: raw Prisma Decimal objects string-concatenate under
    // `+` ("10" + 5 → "105"), so any arithmetic after a DB load would corrupt.
    poolAmount:       Number(r.poolAmount),
    yesAmount:        Number(r.yesAmount),
    noAmount:         Number(r.noAmount),
    drawAmount:       r.drawAmount != null ? Number(r.drawAmount) : undefined,
    burnedAmount:     Number(r.burnedAmount),
    isTernary:        r.isTernary,
    currency:         r.currency,
    oracleId:         r.oracleId,
    oracleMode:       r.oracleMode,
    onChainMarket:    r.onChainMarket ?? undefined,
    onChainSignature: r.onChainSignature ?? undefined,
    createdBy:        r.createdBy ?? undefined,
    createdAt:        dateToMs(r.createdAt),
    cutoffAt:         dateToMs(r.cutoffAt),
    resolveAt:        dateToMsOpt(r.resolveAt),
    oracleDeadline:   dateToMsOpt(r.oracleDeadline),
    resolvedAt:       dateToMsOpt(r.resolvedAt),
    result:           r.result ?? undefined,
  };
}

function dbToNotification(r: any): Notification {
  return {
    id:        r.id,
    type:      r.type,
    title:     r.title,
    message:   r.message,
    timestamp: dateToMs(r.timestamp),
    read:      r.read,
  };
}

// ── Incremental-save diffing ────────────────────────────────────────────────
// Compares the current set of DB-shaped rows against a snapshot of what was
// last written, and reports only the rows that are new/changed plus the keys
// that disappeared (so callers can upsert the former and delete the latter,
// instead of rewriting every row on every save()). `previousSnapshot` is
// mutated in place to become the new baseline for the next call.

/**
 * Diff the current rows against the last-written snapshot.
 *
 * PURE with respect to `previousSnapshot`: the snapshot is only advanced when
 * the caller invokes the returned `commit()`, which MUST happen after the
 * database transaction has actually committed.
 *
 * This used to mutate `previousSnapshot` inline, while building the diff, which
 * caused two bugs:
 *
 *  1. DATA LOSS. The snapshot claimed the rows were persisted before the
 *     transaction ran. If that transaction then failed (DB down, deadlock,
 *     dropped connection), the next save() saw no difference for those rows and
 *     never wrote them again — balances/orders/ledger entries silently stayed
 *     in memory only and were lost on restart.
 *  2. The batch-insert fast path was dead. The write phase decides new-vs-
 *     existing via `lastTransactions.has(id)` / `lastLedger.has(id)`, but the
 *     ids had already been inserted into those maps, so `.has()` was always
 *     true and every row took the slow per-row upsert path instead of
 *     createMany.
 */
export function diffRows<T>(
  current: Map<string, T>,
  previousSnapshot: Map<string, string>
): { changed: T[]; deletedKeys: string[]; commit: () => void } {
  const changed: T[] = [];
  const pending = new Map<string, string>();
  const seen = new Set<string>();

  for (const [key, row] of current.entries()) {
    seen.add(key);
    const serialized = JSON.stringify(row);
    if (previousSnapshot.get(key) !== serialized) {
      changed.push(row);
      pending.set(key, serialized);
    }
  }

  const deletedKeys: string[] = [];
  for (const key of previousSnapshot.keys()) {
    if (!seen.has(key)) deletedKeys.push(key);
  }

  const commit = () => {
    for (const [key, serialized] of pending) previousSnapshot.set(key, serialized);
    for (const key of deletedKeys) previousSnapshot.delete(key);
  };

  return { changed, deletedKeys, commit };
}

// ── Factory ───────────────────────────────────────────────────────────────────

export function createPersistence(): Persistence {
  if (process.env.NODE_ENV === 'production' && process.env.STORE_DRIVER !== 'prisma') {
    throw new Error(
      'STORE_DRIVER must be "prisma" in production. In-memory mode loses all data on restart ' +
      'and is only intended for local development and testing.'
    );
  }

  if (process.env.NODE_ENV === 'test' && process.env.STORE_DRIVER !== 'prisma-test') {
    return {
      driver: 'memory',
      load: async () => undefined,
      save: async () => undefined,
      loadAuthUsers: async () => undefined,
      saveAuthUser: async () => undefined,
    };
  }

  // Decide whether to use Prisma (persistent) or the in-memory (volatile) driver.
  //
  // Historically this required BOTH `DATABASE_URL` (the connection string) AND a
  // separate `STORE_DRIVER=prisma` flag to be set, with no warning if only one was
  // present. That is an easy trap: a real Postgres database gets provisioned and
  // `DATABASE_URL` gets configured, but the extra `STORE_DRIVER` flag is forgotten,
  // and the backend silently falls back to in-memory storage — meaning markets,
  // trades, orders and duels all vanish on every restart/redeploy with zero
  // indication anything is wrong.
  //
  // Now: any non-empty `DATABASE_URL` is enough to opt into the Prisma driver,
  // unless someone explicitly opts OUT with `STORE_DRIVER=memory` (useful for local
  // development without a database).
  const hasDatabaseUrl = Boolean(process.env.DATABASE_URL && process.env.DATABASE_URL.trim());
  const explicitlyMemory = process.env.STORE_DRIVER === 'memory';

  // Checked BEFORE the wantsPrisma branch below. It used to live inside
  // `if (!wantsPrisma)`, which this case never reaches — with
  // STORE_DRIVER=prisma, wantsPrisma is `(true || …) && true` = true — so the
  // "fail loudly" guard was unreachable and the process instead built a
  // PrismaClient with no connection string, failing later with a far more
  // obscure error at the first query.
  if (process.env.STORE_DRIVER === 'prisma' && !hasDatabaseUrl) {
    throw new Error(
      'STORE_DRIVER=prisma was set but DATABASE_URL is missing/empty. ' +
      'Set DATABASE_URL to a real Postgres connection string, or remove STORE_DRIVER to use the in-memory driver intentionally.'
    );
  }

  const wantsPrisma = (process.env.STORE_DRIVER === 'prisma' || hasDatabaseUrl) && !explicitlyMemory;

  if (!wantsPrisma) {
    console.warn(
      '⚠️  [persistence] Using the IN-MEMORY store driver. ' +
      'Markets, notifications and transaction history will be LOST on every restart or redeploy. ' +
      'Set DATABASE_URL (and run `prisma migrate`/`prisma db push`) to enable persistent storage.'
    );
    return {
      driver: 'memory',
      load: async () => undefined,
      save: async () => undefined,
      loadAuthUsers: async () => undefined,
      saveAuthUser: async () => undefined,
    };
  }

  console.log('✅ [persistence] Using the PRISMA store driver — state will persist across restarts.');

  const prisma = new PrismaClient();

  // Snapshots of what was last written to the DB, keyed the same way as the
  // corresponding store Map (notifications and transactions by id). Used by
  // save() to write only what changed instead of rewriting every table.
  const lastMarkets = new Map<string, string>();
  const lastNotifications = new Map<string, string>();
  const lastTransactions = new Map<string, string>();

  return {
    driver: 'prisma',

    async load(store) {
      const [markets, notifications, transactions] = await Promise.all([
        prisma.market.findMany(),
        prisma.notification.findMany({ orderBy: { timestamp: 'desc' } }),
        prisma.transaction.findMany(),
      ]);

      store.markets = new Map(markets.map(r => [r.id, dbToMarket(r)]));

      // Notifications: group by wallet (already sorted DESC from DB)
      const notifMap = new Map<string, Notification[]>();
      for (const r of notifications) {
        const arr = notifMap.get(r.wallet) ?? [];
        arr.push(dbToNotification(r));
        notifMap.set(r.wallet, arr);
      }
      store.notifications = notifMap;

      store.transactions = new Map(
        transactions.map(r => [r.id, {
          signature: r.signature,
          wallet:    r.wallet ?? undefined,
          intent:    r.intent ?? undefined,
          timestamp: dateToMs(r.timestamp),
        }])
      );

      // Rebuild the wallet → transactions index (BE-H-01)
      store.transactionsByWallet = new Map<string, string[]>();
      for (const [id, t] of store.transactions.entries()) {
        if (t.wallet) {
          const ids = store.transactionsByWallet.get(t.wallet) || [];
          ids.push(id);
          store.transactionsByWallet.set(t.wallet, ids);
        }
      }

      // Fix any stale statuses that weren't updated before the last shutdown
      store.reconcileStatuses();
    },

    async save(store) {
      // Build the current DB-shaped rows for each table, keyed by primary key,
      // then diff against what was last written so we only upsert new/changed
      // rows and delete the ones that disappeared.
      const marketRows = new Map<string, ReturnType<typeof marketToDb>>();
      for (const m of store.markets.values()) marketRows.set(m.id, marketToDb(m));

      // Notifications: flatten map → rows, keyed by notification id
      const notificationRows = new Map<string, ReturnType<typeof notificationToDb>>();
      for (const [wallet, notifications] of store.notifications.entries()) {
        for (const n of notifications) notificationRows.set(n.id, notificationToDb(wallet, n));
      }

      const transactionRows = new Map<string, ReturnType<typeof transactionToDb>>();
      for (const [id, t] of store.transactions.entries()) transactionRows.set(id, transactionToDb(id, t));

      const markets = diffRows(marketRows, lastMarkets);
      const notifications = diffRows(notificationRows, lastNotifications);
      const transactions = diffRows(transactionRows, lastTransactions);

      await prisma.$transaction(async (tx) => {
        for (const m of markets.changed) {
          await tx.market.upsert({ where: { id: m.id }, create: m, update: m });
        }

        for (const n of notifications.changed) {
          await tx.notification.upsert({ where: { id: n.id }, create: n, update: n });
        }

        // Transactions — BE-H-06: batch insert for new rows
        if (transactions.changed.length > 0) {
          const newTx: typeof transactions.changed = [];
          const existingTx: typeof transactions.changed = [];
          for (const t of transactions.changed) {
            if (lastTransactions.has(t.id)) {
              existingTx.push(t);
            } else {
              newTx.push(t);
            }
          }
          if (newTx.length > 0) {
            await tx.transaction.createMany({ data: newTx, skipDuplicates: true });
          }
          for (const t of existingTx) {
            await tx.transaction.upsert({ where: { id: t.id }, create: t, update: t });
          }
        }

        if (notifications.deletedKeys.length > 0) {
          await tx.notification.deleteMany({ where: { id: { in: notifications.deletedKeys } } });
        }
        if (transactions.deletedKeys.length > 0) {
          await tx.transaction.deleteMany({ where: { id: { in: transactions.deletedKeys } } });
        }
        if (markets.deletedKeys.length > 0) {
          await tx.market.deleteMany({ where: { id: { in: markets.deletedKeys } } });
        }
      });

      // Only NOW mark these rows as persisted. If $transaction above threw, this
      // is never reached, the snapshots keep their previous values, and the next
      // save() retries the same rows instead of silently dropping them forever.
      markets.commit();
      notifications.commit();
      transactions.commit();
    },

  async loadAuthUsers<T>() {
      const rows = await prisma.user.findMany();
      if (rows.length === 0) return undefined;
      return rows.map((r): [string, T] => [r.id, {
        id:                     r.id,
        email:                  r.email,
        passwordHash:           r.passwordHash,
        displayName:            r.displayName ?? undefined,
        // La app usa 'admin'/'user' y 'email'/'wallet' en minusculas; Prisma
        // almacena los enums Role/AuthMethod en MAYUSCULAS. Antes se casteaba
        // sin convertir ('ADMIN' as 'admin'), asi que un usuario cargado desde
        // la DB nunca pasaba los checks user.role === 'admin'.
        role:                   (r.role === 'ADMIN' ? 'admin' : 'user') as 'admin' | 'user',
        authMethod:             (r.authMethod === 'WALLET' ? 'wallet' : 'email') as 'email' | 'wallet',
        emailVerified:          r.emailVerified,
        walletAddress:          r.walletAddress ?? undefined,
        walletLinkedAt:         r.walletLinkedAt ? r.walletLinkedAt.getTime() : undefined,
        managedWalletAddress:   r.managedWalletAddress ?? undefined,
        emailVerificationToken: r.emailVerificationToken ?? undefined,
        passwordResetToken:     r.passwordResetToken ?? undefined,
        passwordResetExpiresAt: r.passwordResetExpiresAt ? r.passwordResetExpiresAt.getTime() : undefined,
        createdAt:              r.createdAt.getTime(),
      } as T]);
    },

    // BE-H-08: Upsert a single user instead of rewriting the full user table.
    async saveAuthUser<T>(_userId: string, user: T) {
      const r = user as any;
      // Espejo del mapeo de loadAuthUsers: la app maneja 'admin'/'wallet' en
      // minusculas, pero los enums Prisma (Role/AuthMethod) son MAYUSCULAS.
      // Escribir r.role directamente reventaba el upsert con "Invalid value
      // for argument `role`. Expected Role." en el primer wallet-login.
      const dbRole = (r.role === 'admin' ? 'ADMIN' : 'USER') as 'ADMIN' | 'USER';
      const dbAuthMethod = (r.authMethod === 'wallet' ? 'WALLET' : 'EMAIL') as 'WALLET' | 'EMAIL';
      await prisma.user.upsert({
        where:  { id: r.id },
        create: {
          id:                     r.id,
          email:                  r.email,
          passwordHash:           r.passwordHash ?? '',
          displayName:            r.displayName ?? null,
          role:                   dbRole,
          authMethod:             dbAuthMethod,
          emailVerified:          r.emailVerified ?? false,
          walletAddress:          r.walletAddress ?? null,
          walletLinkedAt:         r.walletLinkedAt ? new Date(r.walletLinkedAt) : null,
          managedWalletAddress:   r.managedWalletAddress ?? null,
          emailVerificationToken: r.emailVerificationToken ?? null,
          passwordResetToken:     r.passwordResetToken ?? null,
          passwordResetExpiresAt: r.passwordResetExpiresAt ? new Date(r.passwordResetExpiresAt) : null,
          createdAt:              r.createdAt ? new Date(r.createdAt) : new Date(),
        },
        update: {
          email:                  r.email,
          passwordHash:           r.passwordHash ?? '',
          displayName:            r.displayName ?? null,
          role:                   dbRole,
          authMethod:             dbAuthMethod,
          emailVerified:          r.emailVerified ?? false,
          walletAddress:          r.walletAddress ?? null,
          walletLinkedAt:         r.walletLinkedAt ? new Date(r.walletLinkedAt) : null,
          managedWalletAddress:   r.managedWalletAddress ?? null,
          emailVerificationToken: r.emailVerificationToken ?? null,
          passwordResetToken:     r.passwordResetToken ?? null,
          passwordResetExpiresAt: r.passwordResetExpiresAt ? new Date(r.passwordResetExpiresAt) : null,
        },
      });
    }
  };
}
