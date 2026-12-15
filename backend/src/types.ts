// 'EXPIRED' no lo asigna el motor off-chain (state.ts), pero NO es dead code:
// es una variante real del enum on-chain MarketStatus (state.rs) que el
// indexador mapea a 'EXPIRED' (ver server.ts, statusMap) y que la UI estiliza
// (frontend/src/constants.ts, MarketCard). No la elimines "por limpieza".
export type MarketStatus = 'OPEN' | 'ACTIVE' | 'CUT_OFF' | 'RESOLVED' | 'EXPIRED';
export type Currency = 'SOL' | 'LYNX';
export type Position = 'YES' | 'NO' | 'A' | 'B' | 'DRAW';
export type OrderSide = 'BUY' | 'SELL';
export type OrderStatus = 'OPEN' | 'PARTIAL_FILLED' | 'FILLED' | 'CANCELLED';
// Alineado con el enum DuelStatus on-chain (state.rs: Open/Active/Resolved/
// Cancelled) y con el enum del frontend. Antes incluía 'ACCEPTED' y 'EXPIRED',
// que nunca se asignaban ni existen on-chain (dead states, informe BAJA-2).
export type DuelStatus = 'OPEN' | 'ACTIVE' | 'RESOLVED' | 'CANCELLED';

export interface Market {
  id: string;
  title: string;
  description: string;
  category: string;
  imageUrl?: string;
  status: MarketStatus;
  poolAmount: number;
  yesAmount: number;
  noAmount: number;
  drawAmount?: number;
  burnedAmount: number;
  isTernary?: boolean;
  currency: Currency;
  oracleId: string;
  oracleMode: string;
  onChainMarket?: string;
  onChainSignature?: string;
  createdBy?: string;
  createdAt: number;
  cutoffAt: number;
  resolveAt?: number;
  oracleDeadline?: number;
  resolvedAt?: number;
  result?: Position;
}

export interface UserPosition {
  id: string;
  marketId: string;
  wallet: string;
  position: Position;
  amount: number;
  entryPrice: number;
  currency: Currency;
  claimed: boolean;
  createdAt: number;
  // SOL originally staked into this position when it was opened (SOL markets
  // only, fixed at creation time). Used as the cap for how much LYNX can be
  // burned into this position later: the SOL-equivalent value of all LYNX
  // burned into a position can never exceed solPrincipal. Undefined for
  // positions in LYNX markets or positions created before this field existed.
  solPrincipal?: number;
  // Cumulative SOL-equivalent value (at burn time) of all LYNX burned into
  // this position so far. Tracked separately from `amount` so the cap above
  // can be checked without re-deriving it from trade history.
  lynxBoostSolEquivalent?: number;
}

export interface Order {
  id: string;
  marketId?: string;
  pair: string;
  owner: string;
  side: OrderSide;
  position?: Position;
  amount: number;
  remaining: number;
  price: number;
  currency: Currency;
  status: OrderStatus;
  createdAt: number;
  lockedCurrency?: Currency;
  lockedAmount?: number;
  spentAmount?: number;
}

export interface Duel {
  id: string;
  parentMarketId: string;
  creator: string;
  rival?: string;
  amount: number;
  grossAmount?: number;
  burnedAmount?: number;
  currency: Currency;
  status: DuelStatus;
  positionA: Position;
  positionB?: Position;
  isTernary?: boolean;
  type: '1v1' | '1v1vP';
  protocolSide?: Position;
  createdAt: number;
  acceptedAt?: number;
  resolvedAt?: number;
  winner?: string;
}

export interface Notification {
  id: string;
  type: 'tournament_entry' | 'tournament_ended' | 'claimable' | 'system_info' | 'trade' | 'market_resolved';
  title: string;
  message: string;
  timestamp: number;
  read: boolean;
}

