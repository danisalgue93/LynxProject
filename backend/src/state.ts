import type { Market, Notification } from './types.js';

/**
 * Registro del servidor (LYNX-003, fase 2 — 2026-12-15).
 *
 * El dinero vive solo en la cadena: el servidor ya no lleva saldos, posiciones,
 * órdenes, operaciones, duelos, staking ni votos propios. Aquí queda únicamente
 * lo que la cadena no guarda y la web necesita:
 *   - los datos descriptivos de cada mercado (título, descripción, categoría,
 *     fechas) enlazados a su cuenta en la cadena (`onChainMarket`);
 *   - las notificaciones de cada wallet;
 *   - el historial de firmas de transacciones que la web registra para mostrarlo.
 *
 * El antiguo motor interno (≈2.000 líneas: depósitos, retiradas, casado de
 * órdenes, liquidaciones, emisión de LYNX…) se borró porque contradecía la
 * decisión de no custodiar fondos y era inalcanzable desde fuera desde la fase 1.
 */

export interface TransactionRecord {
  signature: string;
  wallet?: string;
  intent?: any;
  timestamp: number;
}

function nowMs() {
  return Date.now();
}

export class LynxState {
  markets = new Map<string, Market>();
  notifications = new Map<string, Notification[]>();
  transactions = new Map<string, TransactionRecord>();
  transactionsByWallet = new Map<string, string[]>(); // wallet → firmas (BE-H-01)

  /** Vacía el registro (también lo usa POST /api/dev/reset fuera de producción). */
  seed() {
    this.markets.clear();
    this.notifications.clear();
    this.transactions.clear();
    this.transactionsByWallet.clear();
  }

  addMarket(market: Market) {
    this.markets.set(market.id, market);
  }

  private reconcileMarketStatus(market: Market) {
    if ((market.status === 'OPEN' || market.status === 'ACTIVE') && nowMs() >= market.cutoffAt) {
      market.status = 'CUT_OFF';
    }
  }

  /**
   * True once a market can no longer be entered — the single source of truth
   * for "this must not appear as bettable anywhere".
   *
   * Deliberately checks the wall clock as well as the status, because the two
   * can disagree: the on-chain status only advances when somebody cranks
   * cut_off_market(), which is permissionless and therefore may never happen.
   * A market whose cutoff passed weeks ago can still read `Active` on-chain.
   * The clock never lies, so it wins.
   */
  isPastCutoff(market: Market) {
    return (
      nowMs() >= market.cutoffAt ||
      market.status === 'CUT_OFF' ||
      market.status === 'RESOLVED' ||
      market.status === 'EXPIRED'
    );
  }

  /**
   * Reconciles in-memory market statuses against real wall-clock time.
   * Called on startup (after loading from DB) and can be called anytime:
   * markets with cutoffAt in the past and status OPEN/ACTIVE → CUT_OFF.
   */
  reconcileStatuses() {
    for (const market of this.markets.values()) {
      this.reconcileMarketStatus(market);
    }
  }

  listMarkets(includeFinished = false) {
    for (const market of this.markets.values()) {
      this.reconcileMarketStatus(market);
    }
    return [...this.markets.values()]
      .filter(m => {
        if (includeFinished) return true;
        // The default listing is the *betting* listing: it must only contain
        // markets you can still enter. Once cutoffAt passes, every on-chain
        // entry point rejects the transaction (`require!(now < cutoff_ts)` on
        // bet/order/duel in lib.rs), so showing the market as if it were live
        // just invites transactions that are guaranteed to fail.
        //
        // Holders of open positions do not lose sight of a market awaiting
        // resolution: the portfolio fetches with includeFinished=true.
        return !this.isPastCutoff(m);
      })
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  getMarket(id: string) {
    const market = this.markets.get(id);
    if (!market) throw new Error('Market not found');
    this.reconcileMarketStatus(market);
    return market;
  }

  listNotifications(walletAddress: string) {
    return this.notifications.get(walletAddress) ?? [];
  }

  markNotificationsRead(walletAddress: string, notificationId?: string) {
    const notifications = this.listNotifications(walletAddress).map((notification) => ({
      ...notification,
      read: notificationId ? notification.read || notification.id === notificationId : true
    }));
    this.notifications.set(walletAddress, notifications);
    return notifications;
  }

  listTransactionsForWallet(walletAddress: string) {
    const txIds = this.transactionsByWallet.get(walletAddress);
    if (txIds) {
      return txIds
        .map((id) => this.transactions.get(id))
        .filter((t): t is NonNullable<typeof t> => !!t)
        .sort((a, b) => b.timestamp - a.timestamp);
    }
    return [];
  }

  addTransaction(tx: { signature: string; wallet?: string; intent?: any }) {
    if (this.transactions.has(tx.signature)) return;
    const ts = Date.now();
    this.transactions.set(tx.signature, { signature: tx.signature, wallet: tx.wallet, intent: tx.intent, timestamp: ts });
    // Update transactionsByWallet index (BE-H-01)
    if (tx.wallet) {
      const ids = this.transactionsByWallet.get(tx.wallet) || [];
      ids.push(tx.signature);
      this.transactionsByWallet.set(tx.wallet, ids);
    }
  }

  hasTransaction(signature: string) {
    return this.transactions.has(signature);
  }
}
