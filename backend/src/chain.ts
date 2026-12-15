/**
 * chain.ts
 *
 * Indexador de solo lectura + "keeper" para el programa Anchor de mercados
 * de prediccion (ver cripto/programs/lynx_project/src/lib.rs). El backend ya
 * NO custodia el dinero de trading de mercados de prediccion: este modulo
 * solo LEE cuentas on-chain (Market, PredictionOrder, UserPosition) para que
 * la UI cargue rapido, y opcionalmente ejecuta ordenes limite ya cumplidas
 * (execute_prediction_limit_order_sol/lynx) pagando el gas desde una wallet
 * de "keeper" separada — nunca desde la tesoreria, y la instruccion en si es
 * permissionless/verificada on-chain, asi que un keeper comprometido como
 * mucho deja de ejecutar ordenes, nunca puede robar fondos.
 *
 * Es intencionalmente independiente de backend/src/state.ts (el motor
 * off-chain legacy para LYNX/SOL, duelos, staking y DAO, que sigue existiendo
 * por ahora — ver LAUNCH_DECISIONS.md, "phase 5", la migracion pendiente de
 * ese motor al modelo on-chain-is-truth que los mercados ya usan).
 */

import {
  Connection,
  PublicKey,
  Transaction,
  TransactionInstruction,
  Keypair,
  SystemProgram,
  ComputeBudgetProgram,
  sendAndConfirmTransaction,
} from '@solana/web3.js';
import {
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddress,
  createAssociatedTokenAccountInstruction,
  createAssociatedTokenAccountIdempotentInstruction,
} from '@solana/spl-token';
import bs58 from 'bs58';
import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { sendOperatorAlert } from './email.js';

/**
 * If an env var value starts with "/", treat it as a file path (Docker/K8s
 * secrets mount) and return the file contents. Otherwise return the value as-is.
 */
const chainLog = {
  info: (msg: string, data?: Record<string, unknown>) => console.log(JSON.stringify({ level: 'info', module: 'chain', msg, ...data })),
  warn: (msg: string, data?: Record<string, unknown>) => console.warn(JSON.stringify({ level: 'warn', module: 'chain', msg, ...data })),
  error: (msg: string, data?: Record<string, unknown>) => console.error(JSON.stringify({ level: 'error', module: 'chain', msg, ...data })),
};

function loadEnvSecret(value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (value.startsWith('/')) {
    try {
      return readFileSync(value, 'utf-8').trim();
    } catch {
      console.error(`[chain] Secret file referenced by env var cannot be read: ${value}`);
      return undefined;
    }
  }
  return value;
}


const RPC_URL = process.env.SOLANA_RPC_URL || 'https://api.devnet.solana.com';
const PROGRAM_ID = process.env.PROGRAM_ID ? new PublicKey(process.env.PROGRAM_ID) : null;
// 30s por defecto: el RPC publico de devnet limita getProgramAccounts por
// metodo y por IP; a 8s con 6 llamadas por ciclo el indexador entraba en 429
// permanente ("Too many requests for a specific RPC call"). Con un RPC propio
// (Helius/QuickNode/Triton) puede bajarse via CHAIN_INDEXER_INTERVAL_MS.
const REFRESH_INTERVAL_MS = Number(process.env.CHAIN_INDEXER_INTERVAL_MS || 30_000);
const KEEPER_INTERVAL_MS = Number(process.env.CHAIN_KEEPER_INTERVAL_MS || 6_000);

// Must match constants.rs::DISPUTE_WINDOW_SECONDS. The keeper only uses it to
// decide when to *try* finalize_resolution; the program enforces the real
// deadline, so a drift here delays the crank but can never finalize early.
// 0 = resolución al instante: el panel ya finaliza en la misma transacción, y
// esto solo recoge un mercado que se hubiera quedado propuesto sin finalizar.
const DISPUTE_WINDOW_SECONDS = 0;

// --- Indexado en vivo por WebSocket (preferido sobre el polling de
// getProgramAccounts) ---
// El indexador se suscribe a onProgramAccountChange y recibe cada cambio de
// cuenta EN TIEMPO REAL (push), en vez de barrer las 6 llamadas caras de
// getProgramAccounts cada ciclo. Ademas corre una reconciliacion COMPLETA
// periodica como red de seguridad: captura los CIERRES de cuenta (que las
// notificaciones de cambio pueden no entregar) y cualquier update perdido
// durante una reconexion del WebSocket. Con CHAIN_DISABLE_WS=true se cae a
// polling puro (p. ej. un RPC sin soporte de WebSocket). web3.js reconecta el
// WS y re-suscribe automaticamente mientras no se recree el objeto Connection.
const WS_ENABLED = process.env.CHAIN_DISABLE_WS !== 'true';
// Cadencia del rebuild completo. Con WS vivo es solo una reconciliacion de
// seguridad, asi que es poco frecuente por defecto (5 min); sin WS es EL
// indexador y se mantiene frecuente (el comportamiento previo de
// CHAIN_INDEXER_INTERVAL_MS).
const RECONCILE_INTERVAL_MS = Number(
  process.env.CHAIN_RECONCILE_INTERVAL_MS || (WS_ENABLED ? 300_000 : REFRESH_INTERVAL_MS)
);

let connection: Connection | null = null;
function withRpcTimeout<T>(promise: Promise<T>, label: string, timeoutMs = 15000): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label}: RPC call timed out after ${timeoutMs}ms`)), timeoutMs)
    )
  ]);
}

function getConnection(): Connection {
  // disableRetryOnRateLimit: el retry interno de web3.js ante 429 ("Retrying
  // after Nms delay...") se apilaba encima de nuestro propio bucle periodico,
  // multiplicando la presion sobre el RPC justo cuando ya estaba limitando.
  // El indexador ya reintenta solo en el siguiente ciclo (con backoff abajo).
  if (!connection) connection = new Connection(RPC_URL, { commitment: 'confirmed', disableRetryOnRateLimit: true });
  return connection;
}

function getKeeperKeypair(): Keypair | null {
  const raw = loadEnvSecret(process.env.KEEPER_KEYPAIR_BS58);
  if (!raw) return null;
  return Keypair.fromSecretKey(bs58.decode(raw));
}

// El nodo público de Solana limita las peticiones por IP. Una ronda del keeper
// puede enviar decenas de transacciones seguidas (la primera tras arrancar
// cerró 10 mercados de golpe), y confirmar cada una son varias llamadas más.
// En ráfaga, el nodo empieza a responder 429 y una de esas respuestas, dentro
// de web3.js, llegó a tumbar el servidor. Se espacian los envíos; con un nodo
// de pago puede bajarse con CHAIN_KEEPER_TX_GAP_MS.
const KEEPER_MIN_TX_GAP_MS = Number(process.env.CHAIN_KEEPER_TX_GAP_MS || 500);
let lastKeeperTxAt = 0;

// Reintentos del automatismo. Si una misma acción falla (un pago, un duelo, un
// mercado…), no se repite en cada vuelta de 6 s para siempre: se espera cada vez
// más (1 min, 2, 4… hasta 30 min). Así un caso que siempre falla no martillea el
// nodo de Solana ni retrasa al resto; y si era un fallo pasajero, se reintenta solo.
const KEEPER_RETRY_BASE_MS = 60_000;
const KEEPER_RETRY_MAX_MS = 30 * 60_000;
const keeperFailures = new Map<string, { count: number; nextTryAt: number }>();

function keeperMayTry(key: string): boolean {
  const failure = keeperFailures.get(key);
  return !failure || Date.now() >= failure.nextTryAt;
}

function keeperFailed(key: string) {
  const count = (keeperFailures.get(key)?.count ?? 0) + 1;
  const waitMs = Math.min(KEEPER_RETRY_BASE_MS * 2 ** (count - 1), KEEPER_RETRY_MAX_MS);
  keeperFailures.set(key, { count, nextTryAt: Date.now() + waitMs });
}

function keeperSucceeded(key: string) {
  keeperFailures.delete(key);
}
async function keeperSend(conn: Connection, tx: Transaction, keeper: Keypair): Promise<string> {
  const wait = lastKeeperTxAt + KEEPER_MIN_TX_GAP_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  try {
    return await sendAndConfirmTransaction(conn, tx, [keeper], { commitment: 'confirmed' });
  } finally {
    lastKeeperTxAt = Date.now();
  }
}

// --- Discriminadores: sha256("account:<Struct>")[:8] (ver ixDisc más abajo para las instrucciones) ---
const ACCOUNT_DISC = {
  market: Buffer.from([219, 190, 213, 55, 0, 227, 198, 154]),
  predictionOrder: Buffer.from([143, 114, 109, 86, 201, 242, 189, 215]),
  userPosition: Buffer.from([251, 248, 209, 245, 83, 234, 17, 27]),
  spotOrder: Buffer.from([136, 35, 83, 247, 161, 60, 47, 233]),
  duel: Buffer.from([126, 229, 210, 60, 177, 135, 124, 224]),
  daoProposal: Buffer.from([140, 16, 138, 15, 20, 224, 135, 137]),
};

// Discriminador Anchor de una instrucción: sha256("global:<nombre>")[:8].
// Las instrucciones nuevas lo calculan en vez de copiar los 8 bytes a mano: un
// byte mal copiado solo se descubre cuando la cadena rechaza la transacción.
function ixDisc(name: string): Buffer {
  return createHash('sha256').update(`global:${name}`).digest().subarray(0, 8);
}

// Discriminadores calculados como sha256("global:<nombre_instruccion>")[:8].
// Recalcular si cambian los nombres de instruccion en lib.rs.
const IX = {
  executePredictionLimitOrderSol: Buffer.from([56, 177, 97, 204, 12, 178, 243, 17]),
  executePredictionLimitOrderLynx: Buffer.from([247, 237, 45, 14, 53, 85, 90, 40]),
  matchSpotOrders: Buffer.from([65, 14, 80, 122, 12, 6, 136, 178]),
  resolveDuelSol: Buffer.from([129, 41, 7, 114, 73, 244, 181, 126]),
  resolveProtocolDuel: Buffer.from([35, 255, 3, 100, 146, 192, 185, 59]),
  finalizeDaoProposal: Buffer.from([76, 23, 122, 24, 113, 102, 12, 35]),
  cutOffMarket: Buffer.from([214, 244, 195, 23, 81, 244, 64, 75]),
  finalizeResolution: Buffer.from([191, 74, 94, 214, 45, 150, 152, 125]),
  claimMarketSol: ixDisc('claim_market_sol'),
  claimMarketLynx: ixDisc('claim_market_lynx'),
  mintLynxDistribution: ixDisc('mint_lynx_distribution'),
  expireDuel: ixDisc('expire_duel'),
  initInitialSaleLynxAccount: ixDisc('init_initial_sale_lynx_account'),
  executeResolveMarketAdmin: ixDisc('execute_resolve_market_admin'),
  executeSetRiskLimits: ixDisc('execute_set_risk_limits'),
};

export type OnChainOutcome = 'Unresolved' | 'Yes' | 'No' | 'Draw';
export type OnChainMarketStatus = 'Open' | 'Active' | 'CutOff' | 'PendingResolution' | 'Resolved' | 'Expired';

export type IndexedMarket = {
  pubkey: string;
  id: string;
  title: string;
  currency: 'SOL' | 'LYNX';
  status: OnChainMarketStatus;
  isTernary: boolean;
  cutoffTs: number;
  resolveTs: number;
  poolTotal: string;
  yesTotal: string;
  noTotal: string;
  drawTotal: string;
  result: OnChainOutcome;
  // Timestamp at which propose_resolution() registered a result. The dispute
  // window runs from here, so the keeper needs it to know when
  // finalize_resolution() becomes callable. 0 while nothing is proposed.
  proposedTs: number;
};

export type IndexedPredictionOrder = {
  pubkey: string;
  id: string;
  owner: string;
  market: string;
  outcome: OnChainOutcome;
  amount: string;
  limitPriceBps: number;
  status: 'Open' | 'Filled' | 'Cancelled';
  createdTs: number;
  expiresTs: number;
};

export type IndexedPosition = {
  pubkey: string;
  market: string;
  owner: string;
  outcome: OnChainOutcome;
  amount: string;
  claimed: boolean;
  lynxMinted: boolean;
};

export type IndexedSpotOrder = {
  pubkey: string;
  id: string;
  owner: string;
  side: 'Buy' | 'Sell';
  priceScaled: string; // u128 como string decimal
  amount: string;
  remaining: string;
  status: 'Open' | 'Filled' | 'Cancelled';
  createdTs: number;
  expiresTs: number;
};

export type OnChainDuelStatus = 'Open' | 'Active' | 'Resolved' | 'Cancelled';
export type OnChainDuelType = 'OneVOne' | 'OneVOneVProtocol';
export type IndexedDuel = {
  pubkey: string;
  id: string;
  parentMarket: string;
  creator: string;
  rival: string; // Pubkey.default (all-1s base58) while unaccepted
  amount: string;
  creatorOutcome: OnChainOutcome;
  rivalOutcome: OnChainOutcome;
  duelType: OnChainDuelType;
  status: OnChainDuelStatus;
  expiresTs: number;
};

export type OnChainDaoStatus = 'Active' | 'Passed' | 'Rejected';
export type IndexedDaoProposal = {
  pubkey: string;
  id: string;
  proposer: string;
  title: string;
  createdTs: number;
  endTs: number;
  votesYes: string; // stake-weighted, micro-LYNX
  votesNo: string;
  status: OnChainDaoStatus;
};

export function fromOnChainOutcomeName(outcome: OnChainOutcome): 'YES' | 'NO' | 'DRAW' | null {
  if (outcome === 'Yes') return 'YES';
  if (outcome === 'No') return 'NO';
  if (outcome === 'Draw') return 'DRAW';
  return null;
}

class Reader {
  offset = 8;
  constructor(private readonly data: Buffer) {}
  pubkey() { const v = new PublicKey(this.data.subarray(this.offset, this.offset + 32)); this.offset += 32; return v; }
  u8() { return this.data[this.offset++]; }
  bool() { return this.u8() === 1; }
  u64() { const v = this.data.readBigUInt64LE(this.offset); this.offset += 8; return v; }
  u128() {
    const lo = this.data.readBigUInt64LE(this.offset);
    const hi = this.data.readBigUInt64LE(this.offset + 8);
    this.offset += 16;
    return (hi << 64n) | lo;
  }
  i64() { const v = this.data.readBigInt64LE(this.offset); this.offset += 8; return v; }
  string() {
    const len = this.data.readUInt32LE(this.offset); this.offset += 4;
    const v = this.data.subarray(this.offset, this.offset + len).toString('utf8'); this.offset += len; return v;
  }
}

function outcomeName(v: number): OnChainOutcome {
  return (['Unresolved', 'Yes', 'No', 'Draw'][v] ?? 'Unresolved') as OnChainOutcome;
}

function statusName(v: number): OnChainMarketStatus {
  return (['Open', 'Active', 'CutOff', 'PendingResolution', 'Resolved', 'Expired'][v] ?? 'Open') as OnChainMarketStatus;
}

function decodeMarket(pubkey: PublicKey, data: Buffer): IndexedMarket {
  const r = new Reader(data);
  const id = r.u64();
  r.pubkey(); // admin
  r.pubkey(); // vault
  r.pubkey(); // oracle_authority
  const title = r.string();
  const currency = r.u8() === 0 ? 'SOL' : 'LYNX';
  const status = statusName(r.u8());
  const isTernary = r.bool();
  const cutoffTs = Number(r.i64());
  const resolveTs = Number(r.i64());
  r.i64(); // oracle_deadline
  r.i64(); // resolved_ts
  const result = outcomeName(r.u8());
  const poolTotal = r.u64();
  const yesTotal = r.u64();
  const noTotal = r.u64();
  const drawTotal = r.u64();
  // Keep walking to proposed_ts — the keeper needs it to time
  // finalize_resolution(). Order must track state.rs::Market exactly.
  r.u64();  // winning_total
  r.u64();  // burned_lynx
  r.u8();   // bump
  r.u8();   // vault_bump
  r.u8();   // lynx_vault_bump
  r.u64();  // mint_ratio_bps
  r.bool(); // swept
  r.u8();   // proposed_result
  const proposedTs = Number(r.i64());
  return {
    pubkey: pubkey.toBase58(), id: id.toString(), title, currency: currency as 'SOL' | 'LYNX', status, isTernary,
    cutoffTs, resolveTs, poolTotal: poolTotal.toString(), yesTotal: yesTotal.toString(),
    noTotal: noTotal.toString(), drawTotal: drawTotal.toString(), result, proposedTs,
  };
}

function decodePredictionOrder(pubkey: PublicKey, data: Buffer): IndexedPredictionOrder {
  const r = new Reader(data);
  const id = r.u64();
  const owner = r.pubkey();
  const market = r.pubkey();
  const outcome = outcomeName(r.u8());
  const amount = r.u64();
  const limitPriceBps = Number(r.u64());
  const status = (['Open', 'Filled', 'Cancelled'][r.u8()] ?? 'Open') as 'Open' | 'Filled' | 'Cancelled';
  const createdTs = Number(r.i64());
  const expiresTs = Number(r.i64());
  return {
    pubkey: pubkey.toBase58(), id: id.toString(), owner: owner.toBase58(), market: market.toBase58(),
    outcome, amount: amount.toString(), limitPriceBps, status, createdTs, expiresTs,
  };
}

function decodePosition(pubkey: PublicKey, data: Buffer): IndexedPosition {
  const r = new Reader(data);
  const market = r.pubkey();
  const owner = r.pubkey();
  const outcome = outcomeName(r.u8());
  const amount = r.u64();
  const claimed = r.bool();
  const lynxMinted = r.bool();
  return { pubkey: pubkey.toBase58(), market: market.toBase58(), owner: owner.toBase58(), outcome, amount: amount.toString(), claimed, lynxMinted };
}

function decodeSpotOrder(pubkey: PublicKey, data: Buffer): IndexedSpotOrder {
  const r = new Reader(data);
  const id = r.u64();
  const owner = r.pubkey();
  const side = r.u8() === 0 ? 'Buy' : 'Sell';
  const priceScaled = r.u128();
  const amount = r.u64();
  const remaining = r.u64();
  const status = (['Open', 'Filled', 'Cancelled'][r.u8()] ?? 'Open') as 'Open' | 'Filled' | 'Cancelled';
  const createdTs = Number(r.i64());
  const expiresTs = Number(r.i64());
  return {
    pubkey: pubkey.toBase58(), id: id.toString(), owner: owner.toBase58(), side: side as 'Buy' | 'Sell',
    priceScaled: priceScaled.toString(), amount: amount.toString(), remaining: remaining.toString(),
    status, createdTs, expiresTs,
  };
}

// Enum DuelType (state.rs): OneVOne = 0, OneVOneVProtocol = 1.
function duelTypeName(v: number): OnChainDuelType {
  return v === 1 ? 'OneVOneVProtocol' : 'OneVOne';
}
// Enum DuelStatus (state.rs): Open, Active, Resolved, Cancelled.
function duelStatusName(v: number): OnChainDuelStatus {
  return (['Open', 'Active', 'Resolved', 'Cancelled'][v] ?? 'Open') as OnChainDuelStatus;
}
// Enum DaoProposalStatus (state.rs): Active, Passed, Rejected.
function daoStatusName(v: number): OnChainDaoStatus {
  return (['Active', 'Passed', 'Rejected'][v] ?? 'Active') as OnChainDaoStatus;
}

// Duel layout (state.rs): parent_market, creator, rival, id(u64), amount(u64),
// creator_outcome(1), rival_outcome(1), duel_type(1), status(1), expires_ts(i64),
// bump, vault_bump.
export function decodeDuel(pubkey: PublicKey, data: Buffer): IndexedDuel {
  const r = new Reader(data);
  const parentMarket = r.pubkey();
  const creator = r.pubkey();
  const rival = r.pubkey();
  const id = r.u64();
  const amount = r.u64();
  const creatorOutcome = outcomeName(r.u8());
  const rivalOutcome = outcomeName(r.u8());
  const duelType = duelTypeName(r.u8());
  const status = duelStatusName(r.u8());
  const expiresTs = Number(r.i64());
  return {
    pubkey: pubkey.toBase58(), id: id.toString(), parentMarket: parentMarket.toBase58(),
    creator: creator.toBase58(), rival: rival.toBase58(), amount: amount.toString(),
    creatorOutcome, rivalOutcome, duelType, status, expiresTs,
  };
}

// DaoProposal layout (state.rs): id(u64), proposer, title(String), created_ts(i64),
// end_ts(i64), votes_yes(u64), votes_no(u64), status(1), bump.
export function decodeDaoProposal(pubkey: PublicKey, data: Buffer): IndexedDaoProposal {
  const r = new Reader(data);
  const id = r.u64();
  const proposer = r.pubkey();
  const title = r.string();
  const createdTs = Number(r.i64());
  const endTs = Number(r.i64());
  const votesYes = r.u64();
  const votesNo = r.u64();
  const status = daoStatusName(r.u8());
  return {
    pubkey: pubkey.toBase58(), id: id.toString(), proposer: proposer.toBase58(), title,
    createdTs, endTs, votesYes: votesYes.toString(), votesNo: votesNo.toString(), status,
  };
}

// --- Firma múltiple y propuestas de gobierno (sección «Administración») ---
//
// Un firmante de la firma múltiple propone el resultado de un mercado
// (propose_action con ResolveMarketAdmin) y el otro lo confirma o lo rechaza
// desde su Phantom. El servidor no firma nada de eso: lee de la cadena quiénes
// son los firmantes y qué propuestas hay, para que la web enseñe a cada
// administrador lo que le toca, y el automatismo ejecuta las que ya tienen las
// dos firmas (ver executeApprovedResolutions).

const MULTISIG_DISC = Buffer.from([224, 116, 121, 186, 68, 161, 79, 236]);
const GOVERNANCE_PROPOSAL_DISC = Buffer.from([53, 107, 240, 190, 43, 73, 65, 143]);
// Índices en el enum GovernanceAction de state.rs.
const RESOLVE_MARKET_ADMIN_VARIANT = 5;
const SET_RISK_LIMITS_VARIANT = 6;

export type MultisigInfo = { address: string; signers: string[]; threshold: number; proposalSeq: string };

export type DecodedGovernanceProposal = {
  pubkey: string;
  proposer: string;
  actionVariant: number;
  market: string | null; // solo en ResolveMarketAdmin
  result: OnChainOutcome | null; // solo en ResolveMarketAdmin
  // solo en SetRiskLimits, en lamports
  riskLimits: { maxUserLamports: string; maxMarketLamports: string; maxTvlLamports: string } | null;
  approvals: string[];
  thresholdReachedTs: number;
  executed: boolean;
  cancelled: boolean;
  createdTs: number;
  expiresTs: number;
};

export function decodeMultisig(data: Buffer): Omit<MultisigInfo, 'address'> {
  const r = new Reader(data);
  r.pubkey(); // config
  const signers: string[] = [];
  for (let i = 0; i < 5; i++) signers.push(r.pubkey().toBase58());
  const signerCount = r.u8();
  const threshold = r.u8();
  const proposalSeq = r.u64();
  return { signers: signers.slice(0, signerCount), threshold, proposalSeq: proposalSeq.toString() };
}

export function decodeGovernanceProposal(pubkey: PublicKey, data: Buffer): DecodedGovernanceProposal {
  const r = new Reader(data);
  r.pubkey(); // multisig
  const proposer = r.pubkey().toBase58();
  r.u64(); // proposal_id
  const actionVariant = r.u8();
  let market: string | null = null;
  let result: OnChainOutcome | null = null;
  let riskLimits: DecodedGovernanceProposal['riskLimits'] = null;
  // Borsh guarda el enum compacto: 1 byte de variante + SOLO los campos de esa
  // variante, así que todo lo que viene detrás se desplaza según la variante.
  switch (actionVariant) {
    case 0: case 2: case 3: r.pubkey(); break; // TransferAdmin / AddSigner / RemoveSigner
    case 1: case 4: r.u8(); break; // SetPaused / SetThreshold
    case RESOLVE_MARKET_ADMIN_VARIANT:
      market = r.pubkey().toBase58();
      result = outcomeName(r.u8());
      break;
    case SET_RISK_LIMITS_VARIANT:
      riskLimits = {
        maxUserLamports: r.u64().toString(),
        maxMarketLamports: r.u64().toString(),
        maxTvlLamports: r.u64().toString(),
      };
      break;
    default:
      throw new Error(`GovernanceAction desconocida (${actionVariant})`);
  }
  const approvals: string[] = [];
  for (let i = 0; i < 5; i++) approvals.push(r.pubkey().toBase58());
  const approvalCount = r.u8();
  const thresholdReachedTs = Number(r.i64());
  const executed = r.bool();
  const cancelled = r.bool();
  const createdTs = Number(r.i64());
  const expiresTs = Number(r.i64());
  return {
    pubkey: pubkey.toBase58(), proposer, actionVariant, market, result, riskLimits,
    approvals: approvals.slice(0, approvalCount), thresholdReachedTs, executed, cancelled, createdTs, expiresTs,
  };
}

// --- Cache en memoria (se reconstruye desde RPC cada REFRESH_INTERVAL_MS; es
// un espejo de solo lectura, nunca la fuente de verdad, asi que es seguro
// correr varias instancias del backend sin ningun riesgo de doble gasto: la
// cadena es la unica autoridad sobre el dinero). ---
const marketsByPubkey = new Map<string, IndexedMarket>();
const ordersByPubkey = new Map<string, IndexedPredictionOrder>();
const positionsByPubkey = new Map<string, IndexedPosition>();
const spotOrdersByPubkey = new Map<string, IndexedSpotOrder>();
const duelsByPubkey = new Map<string, IndexedDuel>();
const daoProposalsByPubkey = new Map<string, IndexedDaoProposal>();
const governanceProposalsByPubkey = new Map<string, DecodedGovernanceProposal>();
let lastRefreshError: string | null = null;
let lastRefreshAt = 0;
let refreshConsecutiveErrors = 0;
let refreshPausedUntil = 0;
// Re-entrancy guard: one refresh makes 7 SEQUENTIAL getProgramAccounts calls,
// each with a 15s timeout, so a slow RPC can make a cycle outlast
// REFRESH_INTERVAL_MS. Without this, setInterval would stack concurrent
// refreshes that hammer the very RPC that is already struggling (and race each
// other while rebuilding the same Maps).
let refreshRunning = false;

// Una entrada por tipo de cuenta indexada: su discriminador, una etiqueta, y
// closures para vaciar su Map (reconciliacion completa) o insertar/actualizar
// una cuenta (tanto en la reconciliacion como en los updates en vivo por WS),
// reutilizando los MISMOS decoders en ambos caminos.
// Cuentas de la cadena que el servidor ignora del todo: ni las enseña ni el
// automatismo las toca. Sirve para «empezar de cero» en la red de pruebas: lo
// que hay en la cadena no se puede borrar, así que «npm run reiniciar-pruebas»
// apunta aquí todo lo creado hasta ese momento. Sin CHAIN_IGNORED_ACCOUNTS_FILE
// (producción) la lista está vacía y no cambia nada.
export function loadIgnoredAccounts(filePath: string | undefined): Set<string> {
  if (!filePath) return new Set();
  try {
    const list = JSON.parse(readFileSync(filePath, 'utf-8'));
    if (!Array.isArray(list)) throw new Error('no es una lista');
    return new Set(list.filter((x): x is string => typeof x === 'string'));
  } catch (err: any) {
    chainLog.error('CHAIN_IGNORED_ACCOUNTS_FILE no se puede leer; no se ignora ninguna cuenta', { file: filePath, error: err?.message });
    return new Set();
  }
}
const IGNORED_ACCOUNTS = loadIgnoredAccounts(process.env.CHAIN_IGNORED_ACCOUNTS_FILE);
if (IGNORED_ACCOUNTS.size > 0) chainLog.info('ignoring old test accounts', { count: IGNORED_ACCOUNTS.size });

function makeKind<T>(disc: Buffer, label: string, map: Map<string, T>, decode: (pubkey: PublicKey, data: Buffer) => T) {
  return {
    disc,
    label,
    clear: () => map.clear(),
    upsert: (pubkey: PublicKey, data: Buffer) => {
      const key = pubkey.toBase58();
      if (IGNORED_ACCOUNTS.has(key)) return;
      map.set(key, decode(pubkey, data));
    },
  };
}
const ACCOUNT_KINDS = [
  makeKind(ACCOUNT_DISC.market, 'market', marketsByPubkey, decodeMarket),
  makeKind(ACCOUNT_DISC.predictionOrder, 'predictionOrder', ordersByPubkey, decodePredictionOrder),
  makeKind(ACCOUNT_DISC.userPosition, 'userPosition', positionsByPubkey, decodePosition),
  makeKind(ACCOUNT_DISC.spotOrder, 'spotOrder', spotOrdersByPubkey, decodeSpotOrder),
  makeKind(ACCOUNT_DISC.duel, 'duel', duelsByPubkey, decodeDuel),
  makeKind(ACCOUNT_DISC.daoProposal, 'daoProposal', daoProposalsByPubkey, decodeDaoProposal),
  makeKind(GOVERNANCE_PROPOSAL_DISC, 'governanceProposal', governanceProposalsByPubkey, decodeGovernanceProposal),
];

// --- Suscripciones WebSocket en vivo ---
let programSubscriptions: number[] = [];
let wsUpdates = 0;
let lastWsUpdateAt = 0;

function subscribeAll() {
  if (!WS_ENABLED || !PROGRAM_ID) return;
  const conn = getConnection();
  for (const k of ACCOUNT_KINDS) {
    try {
      const subId = conn.onProgramAccountChange(
        PROGRAM_ID,
        (info) => {
          // Push: decodifica la unica cuenta que cambio y hace upsert. Los
          // errores (layout inesperado) se tragan igual que en la reconciliacion.
          try {
            k.upsert(info.accountId, info.accountInfo.data as Buffer);
            wsUpdates++;
            lastWsUpdateAt = Date.now();
          } catch { /* ignora cuenta con formato inesperado */ }
        },
        'confirmed',
        [{ memcmp: { offset: 0, bytes: bs58.encode(k.disc) } }]
      );
      programSubscriptions.push(subId);
    } catch (err: any) {
      chainLog.warn('ws subscribe failed', { label: k.label, error: err?.message });
    }
  }
  if (programSubscriptions.length) {
    chainLog.info('ws subscriptions active', { count: programSubscriptions.length });
  }
}

async function unsubscribeAll() {
  if (!connection || programSubscriptions.length === 0) { programSubscriptions = []; return; }
  const conn = connection;
  const subs = programSubscriptions;
  programSubscriptions = [];
  for (const subId of subs) {
    try { await conn.removeProgramAccountChangeListener(subId); } catch { /* ignora */ }
  }
}

async function refreshOnce(force = false) {
  if (!PROGRAM_ID) return;
  if (refreshRunning) return;
  // Backoff tras fallos (tipicamente 429 del RPC publico): saltarse ciclos en
  // vez de seguir martilleando un endpoint que ya esta limitando. forceRefresh
  // (tras una tx confirmada del cliente) puede saltarse la pausa.
  if (!force && Date.now() < refreshPausedUntil) return;
  refreshRunning = true;
  try {
    // Inside the try: `new Connection(...)` throws on a malformed
    // SOLANA_RPC_URL, and this function must never reject — forceRefresh() is
    // awaited by the POST /api/onchain/sync route, and an Express 4 async
    // handler that rejects never sends a response (the request just hangs).
    const conn = getConnection();
    // SECUENCIAL a proposito: getProgramAccounts tiene un limite por-metodo en
    // el RPC publico de devnet; 6 llamadas simultaneas en Promise.all agotaban
    // ese burst en cada ciclo y todas volvian con 429.
    const gpa = (disc: Uint8Array, label: string) =>
      withRpcTimeout(
        conn.getProgramAccounts(PROGRAM_ID!, { filters: [{ memcmp: { offset: 0, bytes: bs58.encode(disc) } }] }),
        `refresh:getProgramAccounts:${label}`
      );
    // Cada tipo: snapshot -> clear -> rebuild, SECUENCIAL a proposito (ver
    // arriba: getProgramAccounts tiene limite por-metodo). Este mismo camino
    // sirve para el snapshot inicial y para la reconciliacion periodica; los
    // updates incrementales llegan por WebSocket via k.upsert().
    for (const k of ACCOUNT_KINDS) {
      const accounts = await gpa(k.disc, k.label);
      k.clear();
      for (const { pubkey, account } of accounts) {
        try { k.upsert(pubkey, account.data); } catch { /* ignora cuentas con formato inesperado */ }
      }
    }

    lastRefreshError = null;
    lastRefreshAt = Date.now();
    refreshConsecutiveErrors = 0;
    refreshPausedUntil = 0;
  } catch (err: any) {
    lastRefreshError = err?.message || String(err);
    refreshConsecutiveErrors++;
    // Backoff exponencial acotado: 1 ciclo, 2, 4... hasta 4 min de pausa.
    const backoffMs = Math.min(REFRESH_INTERVAL_MS * 2 ** (refreshConsecutiveErrors - 1), 240_000);
    refreshPausedUntil = Date.now() + backoffMs;
    chainLog.error('refresh failed', { error: lastRefreshError, consecutive: refreshConsecutiveErrors, backoffMs });
  } finally {
    refreshRunning = false;
  }
}

let refreshTimer: ReturnType<typeof setInterval> | null = null;
let keeperTimer: ReturnType<typeof setInterval> | null = null;
let keeperConsecutiveErrors = 0;
const KEEPER_MAX_CONSECUTIVE_ERRORS = 5;
const KEEPER_COOLDOWN_MS = 60_000; // 1 minute cooldown after circuit breaks
let keeperPausedUntil = 0;

export function startChainIndexer() {
  if (!PROGRAM_ID) {
    chainLog.warn('PROGRAM_ID not set — on-chain indexer disabled');
    return;
  }
  // 1) snapshot inicial, 2) ir en vivo por WebSocket, 3) reconciliacion completa
  // periodica como red de seguridad (cierres de cuenta + cualquier gap del WS).
  refreshOnce();
  subscribeAll();
  if (!refreshTimer) refreshTimer = setInterval(refreshOnce, RECONCILE_INTERVAL_MS);
  chainLog.info('indexer started', {
    mode: WS_ENABLED && programSubscriptions.length > 0 ? 'websocket+reconcile' : 'polling',
    reconcileMs: RECONCILE_INTERVAL_MS,
    wsSubscriptions: programSubscriptions.length,
  });
  if (!keeperTimer && getKeeperKeypair()) {
    keeperTimer = setInterval(() => {
      runKeeperOnce()
        .then(() => { keeperConsecutiveErrors = 0; })
        .catch((err) => {
          keeperConsecutiveErrors++;
          chainLog.error('keeper loop error', { error: err?.message, consecutive: keeperConsecutiveErrors });
          if (keeperConsecutiveErrors >= KEEPER_MAX_CONSECUTIVE_ERRORS) {
            keeperPausedUntil = Date.now() + KEEPER_COOLDOWN_MS;
            chainLog.warn('keeper circuit breaker tripped', { pausedMs: KEEPER_COOLDOWN_MS });
          }
        });
    }, KEEPER_INTERVAL_MS);
  } else if (!getKeeperKeypair()) {
    chainLog.warn('KEEPER_KEYPAIR_BS58 not set — keeper disabled');
  }
}

export function stopChainIndexer() {
  if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
  if (keeperTimer) { clearInterval(keeperTimer); keeperTimer = null; }
  void unsubscribeAll();
}

// Fuerza un refresco inmediato (usado por POST /api/onchain/sync tras una tx
// confirmada del cliente, para no esperar al siguiente poll periodico).
export async function forceRefresh() {
  await refreshOnce(true);
}

// Verificacion "en caliente" (no depende de la cache del indexador, que
// puede tardar hasta REFRESH_INTERVAL_MS en ver una cuenta recien creada):
// confirma contra el RPC que `marketPubkey` es de verdad una cuenta Market
// valida, propiedad de nuestro programa, y que `signature` es una
// transaccion confirmada que la toca. Antes, /api/markets aceptaba estos dos
// campos como texto libre sin comprobar nada (hallazgo A3 de la auditoria).
export async function verifyOnChainMarketCreation(params: { marketPubkey: string; signature: string; expectedTitle?: string }): Promise<{ ok: true; onChainTitle: string } | { ok: false; error: string }> {
  if (!PROGRAM_ID) return { ok: false, error: 'PROGRAM_ID is not configured on this backend — cannot verify on-chain markets' };
  let marketPk: PublicKey;
  try {
    marketPk = new PublicKey(params.marketPubkey);
  } catch {
    return { ok: false, error: 'onChainMarket is not a valid Solana public key' };
  }

  const conn = getConnection();
  const info = await withRpcTimeout(conn.getAccountInfo(marketPk, 'confirmed'), 'verifyOnChainMarket:getAccountInfo:market', 15000);
  if (!info) return { ok: false, error: 'No account found on-chain at onChainMarket — has create_market actually been sent yet?' };
  if (!info.owner.equals(PROGRAM_ID)) return { ok: false, error: 'onChainMarket account is not owned by the Lynx program' };
  if (!info.data.subarray(0, 8).equals(ACCOUNT_DISC.market)) return { ok: false, error: 'onChainMarket account is not a Market account (wrong discriminator)' };

  let onChainTitle: string;
  try {
    onChainTitle = decodeMarket(marketPk, info.data).title;
  } catch {
    return { ok: false, error: 'Failed to decode the on-chain Market account' };
  }
  if (params.expectedTitle && onChainTitle.trim() !== params.expectedTitle.trim()) {
    return { ok: false, error: `Title mismatch: on-chain market says "${onChainTitle}", request says "${params.expectedTitle}"` };
  }

  const tx = await withRpcTimeout(conn.getTransaction(params.signature, { commitment: 'confirmed', maxSupportedTransactionVersion: 0 }), 'verifyOnChainMarket:getTransaction', 15000);
  if (!tx) return { ok: false, error: 'Transaction signature not found or not yet confirmed on-chain' };
  if (tx.meta?.err) return { ok: false, error: 'The provided transaction failed on-chain' };
  const touchesProgram = tx.transaction.message.staticAccountKeys?.some((k) => k.equals(PROGRAM_ID))
    ?? (tx.transaction.message as any).accountKeys?.some((k: PublicKey) => k.equals(PROGRAM_ID));
  if (!touchesProgram) return { ok: false, error: 'The provided transaction signature does not touch the Lynx program' };

  return { ok: true, onChainTitle };
}

export function getIndexerStatus() {
  return {
    enabled: !!PROGRAM_ID,
    keeperEnabled: !!getKeeperKeypair(),
    keeperBalanceSol: keeperBalanceLamports === null ? null : keeperBalanceLamports / 1e9,
    keeperLowBalance: keeperBalanceLamports !== null && keeperBalanceLamports < KEEPER_LOW_BALANCE_LAMPORTS,
    keeperConsecutiveErrors,
    keeperPaused: Date.now() < keeperPausedUntil,
    keeperPausedUntil,
    lastRefreshAt,
    lastRefreshError,
    mode: WS_ENABLED && programSubscriptions.length > 0 ? 'websocket+reconcile' : 'polling',
    wsEnabled: WS_ENABLED,
    wsSubscriptions: programSubscriptions.length,
    wsUpdates,
    lastWsUpdateAt,
    markets: marketsByPubkey.size,
    orders: ordersByPubkey.size,
    positions: positionsByPubkey.size,
    spotOrders: spotOrdersByPubkey.size,
    duels: duelsByPubkey.size,
    daoProposals: daoProposalsByPubkey.size,
    governanceProposals: governanceProposalsByPubkey.size
  };
}

export function listIndexedMarkets(): IndexedMarket[] {
  return Array.from(marketsByPubkey.values());
}

export function getIndexedMarket(pubkey: string): IndexedMarket | undefined {
  return marketsByPubkey.get(pubkey);
}

export function listOpenOrdersForMarket(marketPubkey: string): IndexedPredictionOrder[] {
  return Array.from(ordersByPubkey.values()).filter((o) => o.market === marketPubkey && o.status === 'Open');
}

export function listPositionsForOwner(owner: string): IndexedPosition[] {
  return Array.from(positionsByPubkey.values()).filter((p) => p.owner === owner);
}

export function listOpenSpotOrders(): IndexedSpotOrder[] {
  return Array.from(spotOrdersByPubkey.values()).filter((o) => o.status === 'Open');
}

export function listIndexedDuels(): IndexedDuel[] {
  return Array.from(duelsByPubkey.values());
}

export function getIndexedDuel(pubkey: string): IndexedDuel | undefined {
  return duelsByPubkey.get(pubkey);
}

export function listIndexedDaoProposals(): IndexedDaoProposal[] {
  return Array.from(daoProposalsByPubkey.values());
}

export function getIndexedDaoProposal(pubkey: string): IndexedDaoProposal | undefined {
  return daoProposalsByPubkey.get(pubkey);
}

// --- Keeper: ejecuta ordenes limite ya cumplidas ---
// Espejo exacto de implied_price_bps() en lib.rs: solo lectura, nunca decide
// el resultado — el programa vuelve a comprobar la condicion on-chain antes
// de mover un solo lamport/micro-LYNX, asi que un bug aqui como mucho hace
// que el keeper intente (y falle) una ejecucion, nunca causa una perdida.
function impliedPriceBps(market: IndexedMarket, outcome: OnChainOutcome): number | null {
  const pool = BigInt(market.poolTotal);
  if (pool === 0n) return null;
  const numerator = outcome === 'Yes' ? BigInt(market.yesTotal) : outcome === 'No' ? BigInt(market.noTotal) : outcome === 'Draw' ? BigInt(market.drawTotal) : null;
  if (numerator === null) return null;
  return Number((numerator * 10_000n) / pool);
}

function u64LE(v: bigint) { const b = Buffer.alloc(8); b.writeBigUInt64LE(v, 0); return b; }

function pda(seeds: (Buffer | Uint8Array)[], programId: PublicKey) {
  return PublicKey.findProgramAddressSync(seeds, programId)[0];
}

let cachedConfigInfo: { admin: PublicKey; lynxMint: PublicKey; treasury: PublicKey; cachedAt: number } | null = null;
const CONFIG_CACHE_TTL_MS = 10 * 60 * 1000; // 10 minutes
// Cuenta de límites de exposición (RiskLimits). Va al final de cada
// instrucción que mete o saca SOL del juego (apuestas, duelos, resoluciones).
function riskLimitsPk(): PublicKey {
  const configPk = pda([Buffer.from('config')], PROGRAM_ID!);
  return pda([Buffer.from('risk_limits'), configPk.toBuffer()], PROGRAM_ID!);
}

async function getConfigInfo(conn: Connection): Promise<{ admin: PublicKey; lynxMint: PublicKey; treasury: PublicKey }> {
  if (cachedConfigInfo && (Date.now() - cachedConfigInfo.cachedAt < CONFIG_CACHE_TTL_MS)) return cachedConfigInfo;
  if (!PROGRAM_ID) throw new Error('PROGRAM_ID not configured');
  const configPk = pda([Buffer.from('config')], PROGRAM_ID);
  const info = await withRpcTimeout(conn.getAccountInfo(configPk), 'getConfigInfo:getAccountInfo:config', 15000);
  if (!info) throw new Error('ProtocolConfig account not found on-chain');
  let offset = 8;
  const admin = new PublicKey(info.data.subarray(offset, offset + 32)); offset += 32;
  const treasury = new PublicKey(info.data.subarray(offset, offset + 32)); offset += 32;
  const lynxMint = new PublicKey(info.data.subarray(offset, offset + 32));
  cachedConfigInfo = { admin, lynxMint, treasury, cachedAt: Date.now() };
  return cachedConfigInfo;
}

// Estadísticas de la DAO leídas de la cadena (antes salían del saldo interno
// del servidor): LYNX total en staking (ProtocolConfig.total_staked), cuántas
// wallets tienen LYNX en staking y cuántas propuestas siguen abiertas.
export type StakingStats = { activeVoters: number; totalLynxStaked: number; activeDiscussions: number };
const STAKE_POSITION_DISC = createHash('sha256').update('account:StakePosition').digest().subarray(0, 8);
// ProtocolConfig: 8 disc + admin, treasury, lynx_mint, stake_vault, rewards_vault
// (5 × 32) + total_lynx_supply + total_lynx_burned (2 × 8) → total_staked.
const CONFIG_TOTAL_STAKED_OFFSET = 8 + 32 * 5 + 8 * 2;
// StakePosition: 8 disc + owner (32) → amount.
const STAKE_AMOUNT_OFFSET = 8 + 32;
let stakingStatsCache: { at: number; value: StakingStats } | null = null;

export async function fetchStakingStats(): Promise<StakingStats> {
  if (stakingStatsCache && Date.now() - stakingStatsCache.at < 60_000) return stakingStatsCache.value;
  const nowSec = Math.floor(Date.now() / 1000);
  const activeDiscussions = [...daoProposalsByPubkey.values()]
    .filter((p) => p.status === 'Active' && p.endTs > nowSec).length;
  if (!PROGRAM_ID) return { activeVoters: 0, totalLynxStaked: 0, activeDiscussions };
  const conn = getConnection();
  const configPk = pda([Buffer.from('config')], PROGRAM_ID);
  const config = await withRpcTimeout(conn.getAccountInfo(configPk), 'stakingStats:config');
  const totalStaked = config ? config.data.readBigUInt64LE(CONFIG_TOTAL_STAKED_OFFSET) : 0n;
  const stakes = await withRpcTimeout(conn.getProgramAccounts(PROGRAM_ID, {
    filters: [{ memcmp: { offset: 0, bytes: bs58.encode(STAKE_POSITION_DISC) } }],
    dataSlice: { offset: STAKE_AMOUNT_OFFSET, length: 8 },
  }), 'stakingStats:stakePositions');
  const activeVoters = stakes.filter((a) => a.account.data.length === 8 && a.account.data.readBigUInt64LE(0) > 0n).length;
  const value = { activeVoters, totalLynxStaked: Number(totalStaked) / 1_000_000, activeDiscussions };
  stakingStatsCache = { at: Date.now(), value };
  return value;
}

// --- Lecturas para «Administración» y ejecución automática ---

// La firma múltiple casi nunca cambia; caché corta para no preguntar a la
// cadena en cada vuelta del automatismo ni en cada consulta de la web.
const MULTISIG_CACHE_TTL_MS = 15_000;
let multisigCache: { value: MultisigInfo; at: number } | null = null;

export async function fetchMultisigInfo(): Promise<MultisigInfo> {
  if (multisigCache && Date.now() - multisigCache.at < MULTISIG_CACHE_TTL_MS) return multisigCache.value;
  if (!PROGRAM_ID) throw new Error('PROGRAM_ID no está configurado');
  const config = pda([Buffer.from('config')], PROGRAM_ID);
  const address = pda([Buffer.from('multisig'), config.toBuffer()], PROGRAM_ID);
  const info = await withRpcTimeout(getConnection().getAccountInfo(address), 'admin:getAccountInfo:multisig');
  if (!info || !info.data.subarray(0, 8).equals(MULTISIG_DISC)) {
    throw new Error('La firma múltiple del protocolo no existe en la cadena');
  }
  const value = { address: address.toBase58(), ...decodeMultisig(info.data) };
  multisigCache = { value, at: Date.now() };
  return value;
}

/**
 * Propuestas de resultado de mercado aún abiertas: ni ejecutadas, ni
 * rechazadas, ni caducadas. Salen del índice en vivo (sin llamar a la cadena).
 */
export async function fetchOpenResolutionProposals(): Promise<DecodedGovernanceProposal[]> {
  const nowSec = Math.floor(Date.now() / 1000);
  return [...governanceProposalsByPubkey.values()].filter(
    (p) => p.actionVariant === RESOLVE_MARKET_ADMIN_VARIANT && !p.executed && !p.cancelled && nowSec < p.expiresTs
  );
}

// Límites de exposición (RiskLimits) en lamports, leídos de la cadena con una
// caché corta: la web los enseña y los administradores proponen cambiarlos.
export type RiskLimitsInfo = {
  address: string;
  maxUserLamports: string;
  maxMarketLamports: string;
  maxTvlLamports: string;
  tvlLamports: string;
};
const RISK_LIMITS_DISC = createHash('sha256').update('account:RiskLimits').digest().subarray(0, 8);
let riskLimitsCache: { at: number; value: RiskLimitsInfo | null } | null = null;

export function decodeRiskLimits(address: string, data: Buffer): RiskLimitsInfo {
  if (!data.subarray(0, 8).equals(RISK_LIMITS_DISC)) throw new Error('not a RiskLimits account');
  const r = new Reader(data);
  r.pubkey(); // config
  return {
    address,
    maxUserLamports: r.u64().toString(),
    maxMarketLamports: r.u64().toString(),
    maxTvlLamports: r.u64().toString(),
    tvlLamports: r.u64().toString(),
  };
}

/** null mientras el administrador no haya creado los límites (init_risk_limits). */
export async function fetchRiskLimits(): Promise<RiskLimitsInfo | null> {
  if (!PROGRAM_ID) return null;
  if (riskLimitsCache && Date.now() - riskLimitsCache.at < 30_000) return riskLimitsCache.value;
  const address = riskLimitsPk();
  const info = await withRpcTimeout(getConnection().getAccountInfo(address), 'riskLimits:getAccountInfo');
  const value = info ? decodeRiskLimits(address.toBase58(), info.data) : null;
  riskLimitsCache = { at: Date.now(), value };
  return value;
}

/** Tras una firma desde la web: que la siguiente lectura no use la caché. */
export function invalidateAdminChainCache() {
  multisigCache = null;
  riskLimitsCache = null;
  cachedConfigInfo = null;
}

/** config.admin: la única wallet que puede crear los límites la primera vez. */
export async function getConfigAdminAddress(): Promise<string> {
  return (await getConfigInfo(getConnection())).admin.toBase58();
}

/** Propuestas abiertas de cambio de límites (SetRiskLimits). */
export function listOpenRiskLimitProposals(): DecodedGovernanceProposal[] {
  const nowSec = Math.floor(Date.now() / 1000);
  return [...governanceProposalsByPubkey.values()].filter(
    (p) => p.actionVariant === SET_RISK_LIMITS_VARIANT && !p.executed && !p.cancelled && nowSec < p.expiresTs
  );
}

export async function getTreasuryAddress(): Promise<string> {
  return (await getConfigInfo(getConnection())).treasury.toBase58();
}

// Una propuesta que ya tiene todas las firmas se ejecuta sola. Con la web
// nueva, la segunda firma ya aprueba y resuelve en la misma transacción, así
// que esto recoge las que se quedaron aprobadas sin ejecutar (las del panel
// antiguo, que esperaba una hora). execute_resolve_market_admin no pide firma:
// el resultado ya lo decidieron las dos wallets; el automatismo solo paga el gas.

async function executeApprovedResolutions(keeper: Keypair, conn: Connection) {
  if (!PROGRAM_ID) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const ready = (await fetchOpenResolutionProposals()).filter((p) => {
    const market = p.market ? marketsByPubkey.get(p.market) : undefined;
    return !!market
      && (market.status === 'Open' || market.status === 'Active' || market.status === 'CutOff')
      && nowSec >= market.cutoffTs;
  });
  if (ready.length === 0) return;

  let threshold: number;
  let treasury: PublicKey;
  try {
    threshold = (await fetchMultisigInfo()).threshold;
    ({ treasury } = await getConfigInfo(conn));
  } catch {
    return; // la cadena no responde: se reintenta en la siguiente vuelta
  }
  const configPk = pda([Buffer.from('config')], PROGRAM_ID);
  const multisigPk = pda([Buffer.from('multisig'), configPk.toBuffer()], PROGRAM_ID);

  for (const p of ready) {
    if (p.approvals.length < threshold) continue; // falta la otra firma
    if (!keeperMayTry(`resolution:${p.pubkey}`)) continue;
    try {
      const marketPk = new PublicKey(p.market!);
      const ix = new TransactionInstruction({
        programId: PROGRAM_ID,
        // El orden DEBE coincidir con ExecuteResolveMarketAdmin en lib.rs.
        keys: [
          { pubkey: configPk, isSigner: false, isWritable: true },
          { pubkey: multisigPk, isSigner: false, isWritable: false },
          { pubkey: new PublicKey(p.pubkey), isSigner: false, isWritable: true },
          { pubkey: pda([Buffer.from('supply_twap'), configPk.toBuffer()], PROGRAM_ID), isSigner: false, isWritable: false },
          { pubkey: marketPk, isSigner: false, isWritable: true },
          { pubkey: pda([Buffer.from('vault'), marketPk.toBuffer()], PROGRAM_ID), isSigner: false, isWritable: true },
          { pubkey: pda([Buffer.from('rewards_vault')], PROGRAM_ID), isSigner: false, isWritable: true },
          { pubkey: treasury, isSigner: false, isWritable: true },
          // Límites de exposición (RiskLimits): va al final, como en lib.rs.
          { pubkey: riskLimitsPk(), isSigner: false, isWritable: true },
        ],
        data: IX.executeResolveMarketAdmin,
      });
      const tx = new Transaction().add(ix);
      tx.feePayer = keeper.publicKey;
      const signature = await keeperSend(conn, tx, keeper);
      // Actualización optimista, como en el resto del automatismo: así los
      // premios de este mercado se pagan en esta misma vuelta.
      p.executed = true;
      const market = marketsByPubkey.get(p.market!);
      if (market && p.result) {
        market.status = 'Resolved';
        market.result = p.result;
      }
      chainLog.info('keeper executed two-signature resolution', { proposal: p.pubkey, market: p.market, result: p.result, signature });
      keeperSucceeded(`resolution:${p.pubkey}`);
    } catch (err: any) {
      keeperFailed(`resolution:${p.pubkey}`);
      chainLog.warn('keeper failed to execute two-signature resolution', { proposal: p.pubkey, market: p.market, error: err?.message });
    }
  }
}

// Cambios de límites (SetRiskLimits) con las dos firmas: pasada la hora de
// espera del gobierno (GOVERNANCE_EXECUTION_DELAY_SECONDS en constants.rs) se
// aplican solos. execute_set_risk_limits no pide firma: lo decidieron las dos
// wallets; el automatismo solo paga el gas.
const GOVERNANCE_EXECUTION_DELAY_SECONDS = 3_600;

async function executeApprovedRiskLimits(keeper: Keypair, conn: Connection) {
  if (!PROGRAM_ID) return;
  const nowSec = Math.floor(Date.now() / 1000);
  const candidates = listOpenRiskLimitProposals().filter(
    (p) => p.thresholdReachedTs > 0 && nowSec >= p.thresholdReachedTs + GOVERNANCE_EXECUTION_DELAY_SECONDS
  );
  if (candidates.length === 0) return;
  let threshold: number;
  try {
    threshold = (await fetchMultisigInfo()).threshold;
  } catch {
    return;
  }
  const configPk = pda([Buffer.from('config')], PROGRAM_ID);
  const multisigPk = pda([Buffer.from('multisig'), configPk.toBuffer()], PROGRAM_ID);
  for (const p of candidates) {
    if (p.approvals.length < threshold) continue;
    if (!keeperMayTry(`risk-limits:${p.pubkey}`)) continue;
    try {
      const ix = new TransactionInstruction({
        programId: PROGRAM_ID,
        // El orden DEBE coincidir con ExecuteSetRiskLimits en lib.rs.
        keys: [
          { pubkey: configPk, isSigner: false, isWritable: false },
          { pubkey: multisigPk, isSigner: false, isWritable: false },
          { pubkey: new PublicKey(p.pubkey), isSigner: false, isWritable: true },
          { pubkey: riskLimitsPk(), isSigner: false, isWritable: true },
        ],
        data: IX.executeSetRiskLimits,
      });
      const tx = new Transaction().add(ix);
      tx.feePayer = keeper.publicKey;
      const signature = await keeperSend(conn, tx, keeper);
      p.executed = true;
      riskLimitsCache = null;
      chainLog.info('keeper applied new exposure limits', { proposal: p.pubkey, limits: p.riskLimits, signature });
      keeperSucceeded(`risk-limits:${p.pubkey}`);
    } catch (err: any) {
      keeperFailed(`risk-limits:${p.pubkey}`);
      chainLog.warn('keeper failed to apply exposure limits', { proposal: p.pubkey, error: err?.message });
    }
  }
}

// Re-entrancy guard. The keeper interval fires every KEEPER_INTERVAL_MS, but a
// single run walks every open order / duel / proposal doing SEQUENTIAL
// sendAndConfirmTransaction calls, which routinely take longer than the
// interval. Without this flag setInterval would start a second (and third…)
// concurrent run that competes with the first — the same keeper racing itself,
// submitting duplicate transactions for the same order.
let keeperRunning = false;

// Saldo del automatismo: paga las comisiones de cada pago, duelo y resolución.
// Si se queda sin SOL deja de pagar sin que nadie se entere, así que se mira cada
// 10 minutos y, por debajo del mínimo (KEEPER_LOW_BALANCE_SOL, 0,5 SOL por
// defecto), se avisa en el registro (y en /api/onchain/status) para recargarlo.
const KEEPER_BALANCE_CHECK_MS = 10 * 60_000;
const KEEPER_LOW_BALANCE_LAMPORTS = Math.round(Number(process.env.KEEPER_LOW_BALANCE_SOL || 0.5) * 1e9);
// Como mucho un correo cada 6 horas mientras siga bajo, para no inundar a los
// responsables; vuelve a avisar enseguida si se recarga y vuelve a bajar.
const KEEPER_LOW_BALANCE_EMAIL_EVERY_MS = 6 * 60 * 60_000;
let keeperBalanceLamports: number | null = null;
let keeperBalanceCheckedAt = 0;
let keeperLowBalanceEmailedAt = 0;

async function checkKeeperBalance(keeper: Keypair) {
  if (Date.now() - keeperBalanceCheckedAt < KEEPER_BALANCE_CHECK_MS) return;
  keeperBalanceCheckedAt = Date.now();
  try {
    keeperBalanceLamports = await withRpcTimeout(getConnection().getBalance(keeper.publicKey), 'keeper:getBalance');
    if (keeperBalanceLamports < KEEPER_LOW_BALANCE_LAMPORTS) {
      const keeperAddress = keeper.publicKey.toBase58();
      const balanceSol = keeperBalanceLamports / 1e9;
      chainLog.error('keeper balance low — top it up or payouts will stop', { keeper: keeperAddress, balanceSol });
      if (Date.now() - keeperLowBalanceEmailedAt >= KEEPER_LOW_BALANCE_EMAIL_EVERY_MS) {
        keeperLowBalanceEmailedAt = Date.now();
        void sendOperatorAlert('El automatismo de pagos se está quedando sin SOL', [
          `Le quedan ${balanceSol.toFixed(4)} SOL (aviso por debajo de ${KEEPER_LOW_BALANCE_LAMPORTS / 1e9} SOL).`,
          'Paga las comisiones de red de los premios, los duelos y las resoluciones. Si se queda sin SOL, los pagos automáticos se detienen (los usuarios aún pueden cobrar a mano).',
          `Recárgalo desde la tesorería enviando SOL a esta dirección: ${keeperAddress}`,
        ]);
      }
    } else {
      keeperLowBalanceEmailedAt = 0;
    }
  } catch { /* se vuelve a mirar en la siguiente comprobación */ }
}

export async function runKeeperOnce() {
  if (keeperRunning) {
    chainLog.warn('keeper tick skipped — previous run still in flight');
    return;
  }
  if (Date.now() < keeperPausedUntil) return;
  if (!PROGRAM_ID) return;
  const keeper = getKeeperKeypair();
  if (!keeper) return;
  keeperRunning = true;
  try {
    await checkKeeperBalance(keeper);
    await runKeeperCycle(keeper);
  } finally {
    keeperRunning = false;
  }
}

async function runKeeperCycle(keeper: Keypair) {
  // Re-asserted here (not just in the caller) so PROGRAM_ID narrows to non-null
  // for the PDA derivations below.
  if (!PROGRAM_ID) return;
  const conn = getConnection();
  const now = Math.floor(Date.now() / 1000);

  for (const order of ordersByPubkey.values()) {
    if (order.status !== 'Open') continue;
    if (now >= order.expiresTs) continue; // dejar que cancel_prediction_limit_order_* la limpie
    const market = marketsByPubkey.get(order.market);
    if (!market) continue;
    if (market.status !== 'Open' && market.status !== 'Active') continue;
    const currentPriceBps = impliedPriceBps(market, order.outcome);
    if (currentPriceBps === null) continue;
    if (currentPriceBps >= order.limitPriceBps) continue; // condicion aun no se cumple

    if (!keeperMayTry(`order:${order.pubkey}`)) continue;
    try {
      const marketPk = new PublicKey(order.market);
      const orderPk = new PublicKey(order.pubkey);
      const ownerPk = new PublicKey(order.owner);
      const outcomeByte = { Unresolved: 0, Yes: 1, No: 2, Draw: 3 }[order.outcome];
      const vault = pda([Buffer.from('vault'), marketPk.toBuffer()], PROGRAM_ID);
      const position = pda([Buffer.from('position'), marketPk.toBuffer(), ownerPk.toBuffer(), Buffer.from([outcomeByte])], PROGRAM_ID);

      const SYSTEM_PROGRAM = new PublicKey('11111111111111111111111111111111');
      const configPk = pda([Buffer.from('config')], PROGRAM_ID);
      let ix: TransactionInstruction;
      if (market.currency === 'SOL') {
        // Account order MUST match ExecutePredictionLimitOrderSol in
        // cripto/programs/lynx_project/src/lib.rs: config, market, vault, order,
        // escrow, position, payer(signer), system_program. config was added to
        // the on-chain struct after this keeper was first written and was missing
        // here, so every SOL limit-order execution the keeper built was rejected.
        const escrow = pda([Buffer.from('pred_order_escrow_sol'), orderPk.toBuffer()], PROGRAM_ID);
        ix = new TransactionInstruction({
          programId: PROGRAM_ID,
          keys: [
            { pubkey: configPk, isSigner: false, isWritable: false },
            { pubkey: marketPk, isSigner: false, isWritable: true },
            { pubkey: vault, isSigner: false, isWritable: true },
            { pubkey: orderPk, isSigner: false, isWritable: true },
            { pubkey: escrow, isSigner: false, isWritable: true },
            { pubkey: position, isSigner: false, isWritable: true },
            { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
            { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
            // Límites de exposición (RiskLimits): va al final, como en lib.rs.
            { pubkey: riskLimitsPk(), isSigner: false, isWritable: true },
          ],
          data: IX.executePredictionLimitOrderSol,
        });
      } else {
        // BE-H-03: Execute LYNX prediction limit orders. Account order MUST match
        // ExecutePredictionLimitOrderLynx in lib.rs: config(mut), market, order,
        // escrow, lynx_mint, market_lynx_vault, position, payer(signer),
        // token_program, system_program. The market LYNX vault PDA seed is
        // "lynx_vault" (not "market_lynx_vault"), and the struct has no SOL vault
        // or owner-ATA — the previous 12-account list in a different order was
        // rejected by the program on every execution.
        const { lynxMint } = await getConfigInfo(conn);
        const escrow = pda([Buffer.from('pred_order_escrow_lynx'), orderPk.toBuffer()], PROGRAM_ID);
        const marketLynxVault = pda([Buffer.from('lynx_vault'), marketPk.toBuffer()], PROGRAM_ID);
        ix = new TransactionInstruction({
          programId: PROGRAM_ID,
          keys: [
            { pubkey: configPk, isSigner: false, isWritable: true },
            { pubkey: marketPk, isSigner: false, isWritable: true },
            { pubkey: orderPk, isSigner: false, isWritable: true },
            { pubkey: escrow, isSigner: false, isWritable: true },
            { pubkey: lynxMint, isSigner: false, isWritable: true },
            { pubkey: marketLynxVault, isSigner: false, isWritable: true },
            { pubkey: position, isSigner: false, isWritable: true },
            { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            { pubkey: SYSTEM_PROGRAM, isSigner: false, isWritable: false },
          ],
          data: IX.executePredictionLimitOrderLynx,
        });
      }

      const tx = new Transaction().add(ix);
      tx.feePayer = keeper.publicKey;
      const signature = await keeperSend(conn, tx, keeper);
      // Optimistically reflect the fill in the local index. The index is only
      // rebuilt every REFRESH_INTERVAL_MS, so without this the next keeper ticks
      // would keep re-selecting this same (already Filled) order and rebuilding
      // a transaction the program is guaranteed to reject.
      order.status = 'Filled';
      chainLog.info('keeper filled order', { order: order.pubkey, signature });
      keeperSucceeded(`order:${order.pubkey}`);
    } catch (err: any) {
      // Fallos individuales de una orden (p.ej. alguien mas la ejecuto primero,
      // o la condicion cambio justo antes de confirmar) no deben tumbar el loop.
      keeperFailed(`order:${order.pubkey}`);
      chainLog.warn('keeper failed to fill order', { order: order.pubkey, error: err?.message });
    }
  }

  await matchSpotOrdersOnce(keeper, conn);
  // Before settling duels: a market finalized in this pass is marked Resolved
  // locally, so its duels settle in the same tick instead of waiting for the
  // next one.
  await advanceReadyMarkets(keeper, conn);
  // Propuestas de resultado con las dos firmas: se resuelven ya, y los premios
  // se pagan más abajo en esta misma vuelta.
  await executeApprovedResolutions(keeper, conn);
  await executeApprovedRiskLimits(keeper, conn);
  // Tras cerrar mercados: los duelos que nadie aceptó ya no se pueden aceptar,
  // así que se devuelven a su creador.
  await expireDeadDuels(keeper, conn);
  await settleReadyDuels(keeper, conn);
  // Tras resolver: premios y reparto de LYNX de cada posición, sin que el
  // ganador tenga que hacer nada.
  await payOutResolvedPositions(keeper, conn);
  await finalizeReadyDaoProposals(keeper, conn);
  keeperConsecutiveErrors = 0; // Reset on successful completion
}

// Advance markets through the two permissionless steps of their lifecycle.
//
// The pipeline is Open/Active -> [cut_off_market] -> CutOff ->
// [propose_resolution, oracle only] -> PendingResolution -> (dispute window)
// -> [finalize_resolution] -> Resolved, and only then can settleReadyDuels()
// pay anything out.
//
// Steps 1 and 4 take no signer beyond the fee payer, but "permissionless" only
// means anyone MAY send them — it does not mean anyone will. Nothing was
// sending them, so markets sat in Open with their cutoff months past, duels
// waited forever on a `Resolved` that could not arrive, and user funds stayed
// locked in the duel vaults. Cranking them is exactly the keeper's job.
//
// Step 2 is deliberately NOT automated: deciding the outcome is the oracle's
// call, not a bot's.
async function advanceReadyMarkets(keeper: Keypair, conn: Connection) {
  if (!PROGRAM_ID) return;
  const now = Math.floor(Date.now() / 1000);

  let treasury: PublicKey;
  try {
    ({ treasury } = await getConfigInfo(conn));
  } catch {
    return; // config not readable — skip this pass
  }
  const configPk = pda([Buffer.from('config')], PROGRAM_ID);

  for (const m of marketsByPubkey.values()) {
    if (!keeperMayTry(`market:${m.pubkey}`)) continue;
    try {
      const marketPk = new PublicKey(m.pubkey);

      // 1. Cut off a market whose betting window has closed.
      if ((m.status === 'Open' || m.status === 'Active') && now >= m.cutoffTs) {
        const ix = new TransactionInstruction({
          programId: PROGRAM_ID,
          keys: [{ pubkey: marketPk, isSigner: false, isWritable: true }],
          data: IX.cutOffMarket,
        });
        const tx = new Transaction().add(ix);
        tx.feePayer = keeper.publicKey;
        const signature = await keeperSend(conn, tx, keeper);
        // Optimistic local update, same reason as the other cranks: the index
        // is only rebuilt every REFRESH_INTERVAL_MS and we would otherwise
        // re-send this on every tick until then.
        m.status = 'CutOff';
        chainLog.info('keeper cut off market', { market: m.pubkey, signature });
        keeperSucceeded(`market:${m.pubkey}`);
        continue; // propose_resolution must come next, and only the oracle can send it
      }

      // 2. Finalize a proposed resolution whose dispute window has elapsed.
      // Nobody disputed it, so the result stands and the funds can move.
      if (m.status === 'PendingResolution' && m.proposedTs > 0 && now >= m.proposedTs + DISPUTE_WINDOW_SECONDS) {
        const ix = new TransactionInstruction({
          programId: PROGRAM_ID,
          // Account order MUST match FinalizeResolution in lib.rs.
          keys: [
            { pubkey: configPk, isSigner: false, isWritable: true },
            { pubkey: marketPk, isSigner: false, isWritable: true },
            { pubkey: pda([Buffer.from('vault'), marketPk.toBuffer()], PROGRAM_ID), isSigner: false, isWritable: true },
            { pubkey: pda([Buffer.from('rewards_vault')], PROGRAM_ID), isSigner: false, isWritable: true },
            { pubkey: treasury, isSigner: false, isWritable: true },
            // Límites de exposición (RiskLimits): va al final, como en lib.rs.
            { pubkey: riskLimitsPk(), isSigner: false, isWritable: true },
          ],
          data: IX.finalizeResolution,
        });
        const tx = new Transaction().add(ix);
        tx.feePayer = keeper.publicKey;
        const signature = await keeperSend(conn, tx, keeper);
        m.status = 'Resolved';
        chainLog.info('keeper finalized market resolution', { market: m.pubkey, signature });
        keeperSucceeded(`market:${m.pubkey}`);
      }
    } catch (err: any) {
      keeperFailed(`market:${m.pubkey}`);
      chainLog.warn('keeper failed to advance market', { market: m.pubkey, status: m.status, error: err?.message });
    }
  }
}

// Settle duels whose parent market has resolved. Permissionless cranks
// (resolve_duel_sol / resolve_protocol_duel); the program re-checks who won and
// pins the recipient/LYNX account on-chain, so a wrong recipient here only fails
// the tx, never misroutes funds. Account order MUST match ResolveDuelSol /
// ResolveProtocolDuel in lib.rs.
async function settleReadyDuels(keeper: Keypair, conn: Connection) {
  if (!PROGRAM_ID) return;
  let treasury: PublicKey;
  let lynxMint: PublicKey;
  try {
    ({ treasury, lynxMint } = await getConfigInfo(conn));
  } catch {
    return; // config not readable — skip this pass
  }
  const configPk = pda([Buffer.from('config')], PROGRAM_ID);

  for (const d of duelsByPubkey.values()) {
    if (d.status !== 'Active') continue;
    const market = marketsByPubkey.get(d.parentMarket);
    if (!market || market.status !== 'Resolved') continue;
    if (!keeperMayTry(`duel-settle:${d.pubkey}`)) continue;
    try {
      const duelPk = new PublicKey(d.pubkey);
      const parentMarketPk = new PublicKey(d.parentMarket);
      const duelVault = pda([Buffer.from('duel_vault'), duelPk.toBuffer()], PROGRAM_ID);

      const instructions: TransactionInstruction[] = [];
      if (d.duelType === 'OneVOne') {
        const creatorWins = market.result === d.creatorOutcome;
        const rivalWins = market.result === d.rivalOutcome;
        const recipient = creatorWins && !rivalWins ? new PublicKey(d.creator)
          : rivalWins && !creatorWins ? new PublicKey(d.rival)
          : treasury; // tie / both-or-neither -> pool to treasury (mirrors lib.rs)
        instructions.push(new TransactionInstruction({
          programId: PROGRAM_ID,
          keys: [
            { pubkey: configPk, isSigner: false, isWritable: true },
            { pubkey: parentMarketPk, isSigner: false, isWritable: false },
            { pubkey: duelPk, isSigner: false, isWritable: true },
            { pubkey: duelVault, isSigner: false, isWritable: true },
            { pubkey: recipient, isSigner: false, isWritable: true },
            { pubkey: treasury, isSigner: false, isWritable: true },
            // El fee del duelo 1v1 (10%) reparte 5% a stakers via el rewards vault.
            { pubkey: pda([Buffer.from('rewards_vault')], PROGRAM_ID!), isSigner: false, isWritable: true },
            // Límites de exposición (RiskLimits): va al final, como en lib.rs.
            { pubkey: riskLimitsPk(), isSigner: false, isWritable: true },
          ],
          data: IX.resolveDuelSol,
        }));
      } else {
        // OneVOneVProtocol es TERCIARIO: creador vs rival vs protocolo. Gana el
        // usuario cuya posicion coincide con el resultado (creador O rival) y
        // recibe el SOL y el LYNX en su propia cuenta, que el programa comprueba.
        // Si no coincide ninguna, gana el protocolo: nadie recibe nada y el
        // programa no usa estas cuentas, pero hay que pasarlas; se pasa la del
        // creador y, como cuenta de LYNX, la de la venta inicial (ya existe, así
        // que el automatismo no gasta en crear una cuenta que no se va a usar).
        const pCreatorWins = market.result === d.creatorOutcome;
        const pRivalWins = market.result === d.rivalOutcome;
        const winner = pRivalWins && !pCreatorWins ? new PublicKey(d.rival) : new PublicKey(d.creator);
        const creator = winner;
        let recipientLynxAccount: PublicKey;
        if (pCreatorWins || pRivalWins) {
          recipientLynxAccount = await getAssociatedTokenAddress(lynxMint, winner);
          const ataInfo = await withRpcTimeout(conn.getAccountInfo(recipientLynxAccount), 'settleDuel:getAccountInfo:ata', 15000);
          if (!ataInfo) {
            instructions.push(createAssociatedTokenAccountInstruction(keeper.publicKey, recipientLynxAccount, winner, lynxMint));
          }
        } else {
          recipientLynxAccount = pda([Buffer.from('initial_sale_lynx')], PROGRAM_ID);
        }
        instructions.push(new TransactionInstruction({
          programId: PROGRAM_ID,
          keys: [
            { pubkey: configPk, isSigner: false, isWritable: true },
            { pubkey: parentMarketPk, isSigner: false, isWritable: false },
            { pubkey: duelPk, isSigner: false, isWritable: true },
            { pubkey: duelVault, isSigner: false, isWritable: true },
            { pubkey: creator, isSigner: false, isWritable: true },
            { pubkey: lynxMint, isSigner: false, isWritable: true },
            { pubkey: recipientLynxAccount, isSigner: false, isWritable: true },
            { pubkey: treasury, isSigner: false, isWritable: true },
            // PASO 13: half the SOL the protocol wins is credited to LYNX stakers
            // through the rewards vault, so the instruction now needs this account.
            { pubkey: pda([Buffer.from('rewards_vault')], PROGRAM_ID!), isSigner: false, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
            // Límites de exposición (RiskLimits): va al final, como en lib.rs.
            { pubkey: riskLimitsPk(), isSigner: false, isWritable: true },
          ],
          data: IX.resolveProtocolDuel,
        }));
      }

      const tx = new Transaction();
      instructions.forEach((ix) => tx.add(ix));
      tx.feePayer = keeper.publicKey;
      const signature = await keeperSend(conn, tx, keeper);
      // Optimistic local update: the index is only rebuilt every
      // REFRESH_INTERVAL_MS, so without this every keeper tick until the next
      // refresh would re-settle this same already-resolved duel.
      d.status = 'Resolved';
      chainLog.info('keeper settled duel', { duel: d.pubkey, duelType: d.duelType, signature });
      keeperSucceeded(`duel-settle:${d.pubkey}`);
    } catch (err: any) {
      keeperFailed(`duel-settle:${d.pubkey}`);
      chainLog.warn('keeper failed to settle duel', { duel: d.pubkey, error: err?.message });
    }
  }
}

// Duelos que nadie aceptó y que ya nadie puede aceptar (pasó su caducidad o el
// cierre de apuestas de su mercado): expire_duel devuelve el SOL a su creador.
// Lanzable por cualquiera; el programa fija el destino al creador y el importe
// al del duelo, así que el automatismo no decide nada.
async function expireDeadDuels(keeper: Keypair, conn: Connection) {
  if (!PROGRAM_ID) return;
  const now = Math.floor(Date.now() / 1000);
  const configPk = pda([Buffer.from('config')], PROGRAM_ID);
  for (const d of duelsByPubkey.values()) {
    if (d.status !== 'Open') continue;
    const market = marketsByPubkey.get(d.parentMarket);
    if (!market) continue;
    if (now < d.expiresTs && now < market.cutoffTs) continue; // todavía se puede aceptar
    if (!keeperMayTry(`duel-expire:${d.pubkey}`)) continue;
    try {
      const duelPk = new PublicKey(d.pubkey);
      const ix = new TransactionInstruction({
        programId: PROGRAM_ID,
        // El orden DEBE coincidir con ExpireDuel en lib.rs.
        keys: [
          { pubkey: configPk, isSigner: false, isWritable: true },
          { pubkey: duelPk, isSigner: false, isWritable: true },
          { pubkey: new PublicKey(d.parentMarket), isSigner: false, isWritable: false },
          { pubkey: pda([Buffer.from('duel_vault'), duelPk.toBuffer()], PROGRAM_ID), isSigner: false, isWritable: true },
          { pubkey: new PublicKey(d.creator), isSigner: false, isWritable: true },
          // Límites de exposición (RiskLimits): va al final, como en lib.rs.
          { pubkey: riskLimitsPk(), isSigner: false, isWritable: true },
        ],
        data: IX.expireDuel,
      });
      const tx = new Transaction().add(ix);
      tx.feePayer = keeper.publicKey;
      const signature = await keeperSend(conn, tx, keeper);
      // Actualización optimista, igual que las demás: el índice no se reconstruye
      // hasta el siguiente ciclo y lo volveríamos a intentar.
      d.status = 'Cancelled';
      chainLog.info('keeper refunded dead duel', { duel: d.pubkey, signature });
      keeperSucceeded(`duel-expire:${d.pubkey}`);
    } catch (err: any) {
      keeperFailed(`duel-expire:${d.pubkey}`);
      chainLog.warn('keeper failed to refund dead duel', { duel: d.pubkey, error: err?.message });
    }
  }
}

// Cuenta canónica de LYNX de la venta inicial (ver init_initial_sale_lynx_account
// en lib.rs). Se crea una sola vez; recordamos que ya existe para no preguntarlo
// a la cadena en cada ciclo.
let initialSaleAccountReady = false;

async function ensureInitialSaleAccount(keeper: Keypair, conn: Connection, lynxMint: PublicKey, treasury: PublicKey) {
  const account = pda([Buffer.from('initial_sale_lynx')], PROGRAM_ID!);
  if (initialSaleAccountReady) return account;
  const info = await withRpcTimeout(conn.getAccountInfo(account), 'initialSale:getAccountInfo', 15000);
  if (!info) {
    const ix = new TransactionInstruction({
      programId: PROGRAM_ID!,
      // El orden DEBE coincidir con InitInitialSaleLynxAccount en lib.rs.
      keys: [
        { pubkey: pda([Buffer.from('config')], PROGRAM_ID!), isSigner: false, isWritable: false },
        { pubkey: lynxMint, isSigner: false, isWritable: false },
        { pubkey: treasury, isSigner: false, isWritable: false },
        { pubkey: account, isSigner: false, isWritable: true },
        { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
        { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
      ],
      data: IX.initInitialSaleLynxAccount,
    });
    const tx = new Transaction().add(ix);
    tx.feePayer = keeper.publicKey;
    const signature = await keeperSend(conn, tx, keeper);
    chainLog.info('keeper created the initial-sale LYNX account', { account: account.toBase58(), signature });
  }
  initialSaleAccountReady = true;
  return account;
}

// Pago automático de los mercados ya resueltos: el premio de cada ganador
// (claim_market_sol / claim_market_lynx) y el reparto de LYNX de cada
// participante de un mercado en SOL (mint_lynx_distribution, gane o pierda).
// Las tres son lanzables por cualquiera desde que el programa fija el destino
// al dueño de la posición, así que el automatismo lo hace por todos. El botón
// «Cobrar» de la web sigue existiendo por si el servidor estuviera parado.
async function payOutResolvedPositions(keeper: Keypair, conn: Connection) {
  if (!PROGRAM_ID) return;
  let treasury: PublicKey;
  let lynxMint: PublicKey;
  try {
    ({ treasury, lynxMint } = await getConfigInfo(conn));
  } catch {
    return; // config not readable — skip this pass
  }
  const configPk = pda([Buffer.from('config')], PROGRAM_ID);

  for (const p of positionsByPubkey.values()) {
    const market = marketsByPubkey.get(p.market);
    if (!market || market.status !== 'Resolved') continue;
    const isWinner = market.result !== 'Unresolved' && p.outcome === market.result;
    const needsClaim = isWinner && !p.claimed;
    // La emisión de LYNX premia participar (ganes o pierdas) y solo existe en
    // los mercados en SOL.
    const needsLynx = market.currency === 'SOL' && !p.lynxMinted && BigInt(market.poolTotal) > 0n;
    if (!needsClaim && !needsLynx) continue;

    if (!keeperMayTry(`payout:${p.pubkey}`)) continue;
    try {
      const marketPk = new PublicKey(p.market);
      const positionPk = new PublicKey(p.pubkey);
      const ownerPk = new PublicKey(p.owner);
      const ownerLynx = await getAssociatedTokenAddress(lynxMint, ownerPk, true);
      const treasuryLynx = await getAssociatedTokenAddress(lynxMint, treasury, true);
      const instructions: TransactionInstruction[] = [
        // Tres emisiones de LYNX más el cobro en una transacción superan el
        // límite de cómputo por defecto.
        ComputeBudgetProgram.setComputeUnitLimit({ units: 400_000 }),
      ];
      // Las cuentas de LYNX del dueño y de la tesorería se crean si faltan
      // (versión idempotente: no falla si ya existen). Las paga el automatismo.
      if ((market.currency === 'LYNX' && needsClaim) || needsLynx) {
        instructions.push(createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, ownerLynx, ownerPk, lynxMint));
        instructions.push(createAssociatedTokenAccountIdempotentInstruction(keeper.publicKey, treasuryLynx, treasury, lynxMint));
      }
      if (needsClaim && market.currency === 'SOL') {
        instructions.push(new TransactionInstruction({
          programId: PROGRAM_ID,
          // El orden DEBE coincidir con ClaimMarketSol en lib.rs.
          keys: [
            { pubkey: marketPk, isSigner: false, isWritable: true },
            { pubkey: pda([Buffer.from('vault'), marketPk.toBuffer()], PROGRAM_ID), isSigner: false, isWritable: true },
            { pubkey: positionPk, isSigner: false, isWritable: true },
            { pubkey: ownerPk, isSigner: false, isWritable: true },
          ],
          data: IX.claimMarketSol,
        }));
      }
      if (needsClaim && market.currency === 'LYNX') {
        instructions.push(new TransactionInstruction({
          programId: PROGRAM_ID,
          // El orden DEBE coincidir con ClaimMarketLynx en lib.rs.
          keys: [
            { pubkey: configPk, isSigner: false, isWritable: false },
            { pubkey: marketPk, isSigner: false, isWritable: false },
            { pubkey: positionPk, isSigner: false, isWritable: true },
            { pubkey: pda([Buffer.from('lynx_vault'), marketPk.toBuffer()], PROGRAM_ID), isSigner: false, isWritable: true },
            { pubkey: ownerLynx, isSigner: false, isWritable: true },
            { pubkey: treasuryLynx, isSigner: false, isWritable: true },
            { pubkey: ownerPk, isSigner: false, isWritable: false },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          ],
          data: IX.claimMarketLynx,
        }));
      }
      if (needsLynx) {
        const initialSale = await ensureInitialSaleAccount(keeper, conn, lynxMint, treasury);
        instructions.push(new TransactionInstruction({
          programId: PROGRAM_ID,
          // El orden DEBE coincidir con MintLynxDistribution en lib.rs.
          keys: [
            { pubkey: configPk, isSigner: false, isWritable: true },
            { pubkey: marketPk, isSigner: false, isWritable: false },
            { pubkey: positionPk, isSigner: false, isWritable: true },
            { pubkey: lynxMint, isSigner: false, isWritable: true },
            { pubkey: ownerLynx, isSigner: false, isWritable: true },
            { pubkey: treasuryLynx, isSigner: false, isWritable: true },
            { pubkey: initialSale, isSigner: false, isWritable: true },
            { pubkey: keeper.publicKey, isSigner: true, isWritable: true },
            { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
          ],
          data: IX.mintLynxDistribution,
        }));
      }

      const tx = new Transaction();
      instructions.forEach((ix) => tx.add(ix));
      tx.feePayer = keeper.publicKey;
      const signature = await keeperSend(conn, tx, keeper);
      if (needsClaim) p.claimed = true;
      if (needsLynx) p.lynxMinted = true;
      chainLog.info('keeper paid out position', { position: p.pubkey, prize: needsClaim, lynx: needsLynx, signature });
      keeperSucceeded(`payout:${p.pubkey}`);
    } catch (err: any) {
      keeperFailed(`payout:${p.pubkey}`);
      chainLog.warn('keeper failed to pay out position', { position: p.pubkey, error: err?.message });
    }
  }
}

// Close DAO proposals whose voting window has ended. finalize_dao_proposal is
// permissionless and takes only the proposal account; the winner is decided by
// the majority of on-chain votes.
async function finalizeReadyDaoProposals(keeper: Keypair, conn: Connection) {
  if (!PROGRAM_ID) return;
  const now = Math.floor(Date.now() / 1000);
  for (const p of daoProposalsByPubkey.values()) {
    if (p.status !== 'Active') continue;
    if (now < p.endTs) continue;
    if (!keeperMayTry(`dao:${p.pubkey}`)) continue;
    try {
      const ix = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [{ pubkey: new PublicKey(p.pubkey), isSigner: false, isWritable: true }],
        data: IX.finalizeDaoProposal,
      });
      const tx = new Transaction().add(ix);
      tx.feePayer = keeper.publicKey;
      const signature = await keeperSend(conn, tx, keeper);
      // Optimistic local update (same reason as the order/duel cranks): mirror
      // the program's majority rule so this proposal isn't re-finalized on every
      // tick until the index is rebuilt.
      p.status = BigInt(p.votesYes) > BigInt(p.votesNo) ? 'Passed' : 'Rejected';
      chainLog.info('keeper finalized dao proposal', { proposal: p.pubkey, signature });
      keeperSucceeded(`dao:${p.pubkey}`);
    } catch (err: any) {
      keeperFailed(`dao:${p.pubkey}`);
      chainLog.warn('keeper failed to finalize dao proposal', { proposal: p.pubkey, error: err?.message });
    }
  }
}

// Cruza ordenes del libro LYNX/SOL de forma greedy (prioridad precio-tiempo),
// una pareja a la vez. Es solo una referencia razonable: cualquiera puede
// correr su propio keeper mas sofisticado, ya que match_spot_orders() es
// permissionless y el programa valida todo on-chain de todas formas.
async function matchSpotOrdersOnce(keeper: Keypair, conn: Connection) {
  if (!PROGRAM_ID) return;
  const now = Math.floor(Date.now() / 1000);
  const open = Array.from(spotOrdersByPubkey.values()).filter((o) => o.status === 'Open' && now < o.expiresTs);
  const remaining = new Map<string, bigint>(open.map((o) => [o.pubkey, BigInt(o.remaining)]));

  const buys = open.filter((o) => o.side === 'Buy').sort((a, b) => {
    const priceDiff = BigInt(b.priceScaled) - BigInt(a.priceScaled);
    if (priceDiff !== 0n) return priceDiff > 0n ? 1 : -1;
    return a.createdTs - b.createdTs;
  });
  const sells = open.filter((o) => o.side === 'Sell').sort((a, b) => {
    const priceDiff = BigInt(a.priceScaled) - BigInt(b.priceScaled);
    if (priceDiff !== 0n) return priceDiff > 0n ? 1 : -1;
    return a.createdTs - b.createdTs;
  });

  let i = 0;
  let j = 0;
  while (i < buys.length && j < sells.length) {
    const buy = buys[i];
    const sell = sells[j];
    const buyRemaining = remaining.get(buy.pubkey) ?? 0n;
    const sellRemaining = remaining.get(sell.pubkey) ?? 0n;
    if (buyRemaining === 0n) { i++; continue; }
    if (sellRemaining === 0n) { j++; continue; }
    if (BigInt(buy.priceScaled) < BigInt(sell.priceScaled)) break; // ya no cruzan, ordenados por precio

    const fill = buyRemaining < sellRemaining ? buyRemaining : sellRemaining;
    let matched = false;
    // Este par falló hace poco: se salta esta compra, igual que tras un fallo
    // (abajo), para que el resto de órdenes se sigan cruzando. Un continue sin
    // avanzar i dejaría el bucle dando vueltas para siempre.
    if (!keeperMayTry(`spot:${buy.pubkey}:${sell.pubkey}`)) { i++; continue; }
    try {
      const { lynxMint, treasury } = await getConfigInfo(conn);
      const buyOwner = new PublicKey(buy.owner);
      const sellOwner = new PublicKey(sell.owner);
      const buyOrderPk = new PublicKey(buy.pubkey);
      const sellOrderPk = new PublicKey(sell.pubkey);
      const configPk = pda([Buffer.from('config')], PROGRAM_ID);
      const buyEscrow = pda([Buffer.from('spot_order_escrow_sol'), buyOrderPk.toBuffer()], PROGRAM_ID);
      const sellEscrow = pda([Buffer.from('spot_order_escrow_lynx'), sellOrderPk.toBuffer()], PROGRAM_ID);
      const buyerLynxAta = await getAssociatedTokenAddress(lynxMint, buyOwner);

      const ix = new TransactionInstruction({
        programId: PROGRAM_ID,
        keys: [
          { pubkey: configPk, isSigner: false, isWritable: false },
          { pubkey: buyOrderPk, isSigner: false, isWritable: true },
          { pubkey: buyEscrow, isSigner: false, isWritable: true },
          { pubkey: sellOrderPk, isSigner: false, isWritable: true },
          { pubkey: sellEscrow, isSigner: false, isWritable: true },
          { pubkey: sellOwner, isSigner: false, isWritable: true },
          { pubkey: buyOwner, isSigner: false, isWritable: true },
          { pubkey: buyerLynxAta, isSigner: false, isWritable: true },
          { pubkey: treasury, isSigner: false, isWritable: true },
          { pubkey: TOKEN_PROGRAM_ID, isSigner: false, isWritable: false },
        ],
        data: Buffer.concat([IX.matchSpotOrders, u64LE(fill)]),
      });

      const tx = new Transaction().add(ix);
      tx.feePayer = keeper.publicKey;
      const signature = await keeperSend(conn, tx, keeper);
      matched = true;
      chainLog.info('keeper matched spot orders', { buy: buy.pubkey, sell: sell.pubkey, fill: fill.toString(), signature });
      keeperSucceeded(`spot:${buy.pubkey}:${sell.pubkey}`);
    } catch (err: any) {
      keeperFailed(`spot:${buy.pubkey}:${sell.pubkey}`);
      chainLog.warn('keeper failed to match spot orders', { buy: buy.pubkey, sell: sell.pubkey, error: err?.message });
    }

    if (matched) {
      remaining.set(buy.pubkey, buyRemaining - fill);
      remaining.set(sell.pubkey, sellRemaining - fill);
      if (remaining.get(buy.pubkey) === 0n) i++;
      if (remaining.get(sell.pubkey) === 0n) j++;
    } else {
      // The fill did NOT happen on-chain. Previously the decrements below ran
      // unconditionally, so a rejected match still consumed local remaining
      // amounts and advanced the cursors — corrupting this pass's bookkeeping
      // and skipping orders that are in fact still fully open. Leave the amounts
      // untouched and step past this buy so the loop still makes progress
      // instead of spinning on the same failing pair forever.
      i++;
    }
  }
}
