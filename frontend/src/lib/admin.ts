/**
 * admin.ts
 *
 * Sección «Administración»: llamadas al servidor (quién es administrador,
 * contraseña + autenticador, mercados pendientes) y la traducción de los
 * errores del programa a mensajes que se entienden.
 *
 * El servidor no firma nada: proponer, confirmar y rechazar los firma la wallet
 * del administrador con Phantom (ver buildProposeMarketResultTx y compañía en
 * lynxProgram.ts).
 */

import { PublicKey, type AccountInfo } from '@solana/web3.js';
import { apiFetch } from './api';
import { describeConnectionProblem } from './errors';
import { governanceProposalPda, marketPda } from './lynxProgram';

export type AdminAccess = { isAdmin: boolean; configured: boolean; unlocked: boolean };

export type AdminProposal = {
  pubkey: string;
  proposer: string;
  result: 'Yes' | 'No' | 'Draw' | 'Unresolved' | null;
  approvals: string[];
  createdTs: number;
  expiresTs: number;
};

export type AdminMarket = {
  pubkey: string;
  id: string;
  title: string;
  currency: 'SOL' | 'LYNX';
  isTernary: boolean;
  cutoffTs: number;
  resolveTs: number;
  poolTotal: string;
  yesTotal: string;
  noTotal: string;
  drawTotal: string;
  proposals: AdminProposal[];
};

export type AdminResolutions = {
  me: string;
  now: number;
  multisig: { address: string; signers: string[]; threshold: number; proposalSeq: string };
  treasury: string;
  markets: AdminMarket[];
};

export const fetchAdminAccess = () => apiFetch<AdminAccess>('/admin/access');

export const unlockAdmin = (password: string, code: string) =>
  apiFetch<{ ok: true }>('/admin/unlock', { method: 'POST', body: JSON.stringify({ password, code }) });

export const lockAdmin = () => apiFetch<{ ok: true }>('/admin/lock', { method: 'POST' });

// --- Límites de exposición (RiskLimits) ------------------------------------------

/** Cantidades en lamports, como texto (u64). */
export type LamportLimits = { maxUserLamports: string; maxMarketLamports: string; maxTvlLamports: string };

export type AdminRiskLimitsProposal = {
  pubkey: string;
  proposer: string;
  limits: LamportLimits | null;
  approvals: string[];
  thresholdReachedTs: number;
  createdTs: number;
  expiresTs: number;
};

export type AdminRiskLimits = {
  me: string;
  now: number;
  multisig: { address: string; signers: string[]; threshold: number; proposalSeq: string };
  configAdmin: string;
  limits: (LamportLimits & { address: string; tvlLamports: string }) | null;
  proposals: AdminRiskLimitsProposal[];
};

export const fetchAdminRiskLimits = (fresh = false) =>
  apiFetch<AdminRiskLimits>(fresh ? '/admin/risk-limits?fresh=1' : '/admin/risk-limits');

const SET_RISK_LIMITS_VARIANT = 6;

/**
 * ¿Es esta cuenta una propuesta abierta de cambio de límites con estas cifras
 * exactas? Igual que matchesChain: lo que se firma tiene que ser lo que se ve.
 */
export async function riskLimitsProposalMatchesChain(
  connection: ChainReader,
  proposal: Pick<AdminRiskLimitsProposal, 'pubkey' | 'limits'>,
): Promise<boolean> {
  if (!proposal.limits) return false;
  const key = new PublicKey(proposal.pubkey);
  const [info] = await connection.getMultipleAccountsInfo([key]);
  if (!info) return false;
  const data = info.data;
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8 + 32 + 32; // discriminador, multisig, proposer
  const id = view.getBigUint64(o, true); o += 8;
  if (data[o] !== SET_RISK_LIMITS_VARIANT) return false;
  o += 1;
  const maxUser = view.getBigUint64(o, true); o += 8;
  const maxMarket = view.getBigUint64(o, true); o += 8;
  const maxTvl = view.getBigUint64(o, true); o += 8;
  o += 32 * 5 + 1 + 8; // approvals, approval_count, threshold_reached_ts
  const executed = data[o] === 1;
  const cancelled = data[o + 1] === 1;
  return governanceProposalPda(id).equals(key)
    && maxUser.toString() === proposal.limits.maxUserLamports
    && maxMarket.toString() === proposal.limits.maxMarketLamports
    && maxTvl.toString() === proposal.limits.maxTvlLamports
    && !executed
    && !cancelled;
}

export const fetchResolutions = (fresh = false) =>
  apiFetch<AdminResolutions>(fresh ? '/admin/resolutions?fresh=1' : '/admin/resolutions');

// --- Comprobación en la cadena antes de firmar ----------------------------------
//
// Lo que la web enseña (título del mercado, resultado propuesto) viene del
// servidor. Si alguien tomara el control del servidor, podría enseñar «SÍ»
// mientras la propuesta real dice «NO», y el administrador confirmaría lo que no
// ha visto: Phantom solo muestra los movimientos de saldo, no el resultado.
// Por eso, justo antes de pedir la firma, se lee de la cadena (con la conexión de
// la propia wallet, no del servidor) y se exige que coincida con lo que se ve.

const MARKET_STATUS = ['Open', 'Active', 'CutOff', 'PendingResolution', 'Resolved', 'Expired'] as const;
const OUTCOME = ['Unresolved', 'Yes', 'No', 'Draw'] as const;
const RESOLVE_MARKET_ADMIN_VARIANT = 5;

export type ChainMarket = { id: bigint; title: string; status: (typeof MARKET_STATUS)[number] | 'Unknown' };

/** Campos de la cuenta Market (orden de state.rs) que hacen falta para comprobar. */
export function decodeChainMarket(data: Uint8Array): ChainMarket {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8; // discriminador
  const id = view.getBigUint64(o, true); o += 8;
  o += 32 * 3; // admin, vault, oracle_authority
  const titleLength = view.getUint32(o, true); o += 4;
  const title = new TextDecoder().decode(data.subarray(o, o + titleLength)); o += titleLength;
  o += 1; // currency
  return { id, title, status: MARKET_STATUS[data[o]] ?? 'Unknown' };
}

export type ChainResolutionProposal = {
  id: bigint;
  market: string;
  result: (typeof OUTCOME)[number] | 'Unknown';
  executed: boolean;
  cancelled: boolean;
};

/** Una GovernanceProposal de resultado de mercado, o null si es de otro tipo. */
export function decodeChainResolutionProposal(data: Uint8Array): ChainResolutionProposal | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let o = 8 + 32 + 32; // discriminador, multisig, proposer
  const id = view.getBigUint64(o, true); o += 8;
  if (data[o] !== RESOLVE_MARKET_ADMIN_VARIANT) return null;
  o += 1;
  const market = new PublicKey(data.subarray(o, o + 32)).toBase58(); o += 32;
  const result = OUTCOME[data[o]] ?? 'Unknown'; o += 1;
  o += 32 * 5 + 1 + 8; // approvals, approval_count, threshold_reached_ts
  return { id, market, result, executed: data[o] === 1, cancelled: data[o + 1] === 1 };
}

type ChainReader = { getMultipleAccountsInfo(keys: PublicKey[]): Promise<(AccountInfo<Uint8Array> | null)[]> };

/**
 * ¿Coincide con la cadena lo que se va a firmar? El mercado tiene que ser una
 * cuenta de este programa (su dirección sale de su id), con el mismo título y aún
 * sin resolver; y, si se firma sobre una propuesta, esta tiene que ser de ese
 * mercado, con ese resultado y seguir abierta.
 */
export async function matchesChain(
  connection: ChainReader,
  market: Pick<AdminMarket, 'pubkey' | 'title'>,
  proposal?: Pick<AdminProposal, 'pubkey' | 'result'>,
): Promise<boolean> {
  const keys = [new PublicKey(market.pubkey), ...(proposal ? [new PublicKey(proposal.pubkey)] : [])];
  const [marketInfo, proposalInfo] = await connection.getMultipleAccountsInfo(keys);
  if (!marketInfo) return false;
  const onChainMarket = decodeChainMarket(marketInfo.data);
  if (!marketPda(onChainMarket.id).equals(keys[0])) return false;
  if (onChainMarket.title !== market.title) return false;
  if (!['Open', 'Active', 'CutOff'].includes(onChainMarket.status)) return false;
  if (!proposal) return true;
  if (!proposalInfo) return false;
  const onChainProposal = decodeChainResolutionProposal(proposalInfo.data);
  return !!onChainProposal
    && governanceProposalPda(onChainProposal.id).equals(keys[1])
    && onChainProposal.market === market.pubkey
    && onChainProposal.result === proposal.result
    && !onChainProposal.executed
    && !onChainProposal.cancelled;
}

// Códigos de error del programa (6000 + posición en error.rs) que puede
// devolver la resolución con dos firmas. lynxProgram.admin.test.ts comprueba
// que siguen coincidiendo con error.rs.
export const ADMIN_PROGRAM_ERRORS: Record<number, { name: string; key: string; fallback: string }> = {
  6003: { name: 'Unauthorized', key: 'admin.errors.unauthorized', fallback: 'This wallet is not allowed to do that.' },
  6006: { name: 'InvalidStatus', key: 'admin.errors.invalidStatus', fallback: 'This market is no longer waiting for a result (it may already be resolved).' },
  6008: { name: 'ResolveTimeNotReached', key: 'admin.errors.tooEarly', fallback: 'This market’s resolution time has not arrived yet.' },
  6010: { name: 'InvalidOutcome', key: 'admin.errors.invalidOutcome', fallback: 'That result is not valid for this market.' },
  6021: { name: 'NotAMultisigSigner', key: 'admin.errors.notSigner', fallback: 'This wallet is not one of the multisig signers.' },
  6022: { name: 'AlreadyApproved', key: 'admin.errors.alreadyApproved', fallback: 'This wallet already signed this proposal: the confirmation must come from the other wallet.' },
  6023: { name: 'ThresholdNotMet', key: 'admin.errors.thresholdNotMet', fallback: 'The other wallet’s signature is still missing.' },
  6024: { name: 'ProposalExpired', key: 'admin.errors.expired', fallback: 'This proposal has expired. Propose the result again.' },
  6025: { name: 'ProposalAlreadyExecuted', key: 'admin.errors.alreadyExecuted', fallback: 'This proposal has already been carried out.' },
  6026: { name: 'ProposalCancelled', key: 'admin.errors.cancelled', fallback: 'This proposal was already rejected or withdrawn.' },
  6032: { name: 'ProtocolPaused', key: 'admin.errors.paused', fallback: 'The protocol is paused.' },
  6031: { name: 'TimelockNotElapsed', key: 'admin.errors.timelock', fallback: 'The one-hour waiting time after both signatures has not passed yet.' },
  6037: { name: 'NotProposer', key: 'admin.errors.notProposer', fallback: 'Only the other signer wallet can reject this proposal.' },
  6062: { name: 'InvalidRiskLimits', key: 'admin.errors.invalidLimits', fallback: 'Every limit must be greater than zero.' },
};

type Translate = (key: string, fallback: string) => string;

/** Código de error del programa dentro de un error de simulación o de envío. */
export function programErrorCode(err: unknown): number | null {
  if (err && typeof err === 'object' && 'InstructionError' in err) {
    const detail = (err as { InstructionError: [number, unknown] }).InstructionError[1];
    if (detail && typeof detail === 'object' && 'Custom' in detail) return Number((detail as { Custom: number }).Custom);
  }
  const text = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const hex = text.match(/custom program error: 0x([0-9a-f]+)/i);
  return hex ? parseInt(hex[1], 16) : null;
}

/** Mensaje entendible para un fallo al firmar o enviar una acción de administración. */
export function explainAdminError(err: unknown, t: Translate): string {
  const code = programErrorCode(err);
  // 0 = la cuenta de la propuesta ya existe (otra propuesta se creó a la vez);
  // 2006 = ConstraintSeeds de Anchor (el número de propuesta cambió entre medias).
  if (code === 0 || code === 2006) {
    return t('admin.errors.raced', 'Another proposal was created at the same moment. Refresh and try again.');
  }
  if (code !== null && ADMIN_PROGRAM_ERRORS[code]) {
    const e = ADMIN_PROGRAM_ERRORS[code];
    return t(e.key, e.fallback);
  }
  const text = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  if (/user rejected|rejected the request|cancel/i.test(text)) {
    return t('admin.errors.userRejected', 'You cancelled the signature in Phantom.');
  }
  if (/insufficient (funds|lamports)|debit an account but found no record of a prior credit/i.test(text)) {
    return t('admin.errors.noFunds', 'This wallet does not have enough SOL to pay the network fee.');
  }
  if (/already in use/i.test(text)) {
    return t('admin.errors.raced', 'Another proposal was created at the same moment. Refresh and try again.');
  }
  const connection = describeConnectionProblem(text);
  if (connection) return t(connection.key, connection.fallback);
  return text || t('admin.errors.unknown', 'Something went wrong. Refresh and try again.');
}
