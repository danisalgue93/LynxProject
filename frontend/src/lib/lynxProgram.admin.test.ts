// @vitest-environment node
//
// Resolución con dos firmas («Administración»). En node, no en jsdom:
// PublicKey.findProgramAddressSync necesita un sha256 síncrono (igual que
// lynxProgram.claim.test.ts).
import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Keypair, PublicKey, SystemProgram } from '@solana/web3.js';

const PROGRAM_ID = 'CiKuW8r71WnTLkGAKvFyYhtV2UhuJ4j8swDPDc8PEXvu';
vi.stubEnv('VITE_PROGRAM_ID', PROGRAM_ID);

import * as lynx from './lynxProgram';
import {
  ADMIN_PROGRAM_ERRORS, decodeChainMarket, decodeChainResolutionProposal, explainAdminError, matchesChain, programErrorCode,
} from './admin';

// Todo se recalcula aparte a partir de lib.rs, para que un desfase entre el
// programa y la web falle aquí y no como un «Unexpected error» de Phantom.
const programId = new PublicKey(PROGRAM_ID);
const disc = (name: string) => Buffer.from(createHash('sha256').update(`global:${name}`).digest().subarray(0, 8));
const pda = (...seeds: Buffer[]) => PublicKey.findProgramAddressSync(seeds, programId)[0];
const config = pda(Buffer.from('config'));
const multisig = pda(Buffer.from('multisig'), config.toBuffer());
const keysOf = (ix: { keys: { pubkey: PublicKey; isSigner: boolean; isWritable: boolean }[] }) =>
  ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable]);

describe('buildProposeMarketResultTx', () => {
  it('creates the proposal at multisig.proposal_seq with a ResolveMarketAdmin action', () => {
    const proposer = Keypair.generate().publicKey;
    const market = Keypair.generate().publicKey;
    const seq = 7n;
    const { tx, proposal } = lynx.buildProposeMarketResultTx({ proposer, market, result: 'No', proposalSeq: seq });
    const seqBytes = Buffer.alloc(8);
    seqBytes.writeBigUInt64LE(seq);
    const expectedProposal = pda(Buffer.from('gov_proposal'), multisig.toBuffer(), seqBytes);
    expect(proposal.toBase58()).toBe(expectedProposal.toBase58());

    const ix = tx.instructions[0];
    // disc + variante 5 (ResolveMarketAdmin) + market + Outcome::No (2)
    expect(ix.data).toEqual(Buffer.concat([disc('propose_action'), Buffer.from([5]), market.toBuffer(), Buffer.from([2])]));
    expect(keysOf(ix)).toEqual([
      [config.toBase58(), false, true],
      [multisig.toBase58(), false, true],
      [expectedProposal.toBase58(), false, true],
      [proposer.toBase58(), true, true],
      [SystemProgram.programId.toBase58(), false, false],
    ]);
  });
});

describe('buildConfirmMarketResultTx', () => {
  it('approves and resolves in the same transaction, with ExecuteResolveMarketAdmin accounts in order', () => {
    const signer = Keypair.generate().publicKey;
    const proposal = Keypair.generate().publicKey;
    const market = Keypair.generate().publicKey;
    const treasury = Keypair.generate().publicKey;
    const tx = lynx.buildConfirmMarketResultTx({ signer, proposal, market, treasury });
    expect(tx.instructions).toHaveLength(2);
    const [approve, execute] = tx.instructions;

    expect(approve.data).toEqual(disc('approve_action'));
    expect(keysOf(approve)).toEqual([
      [config.toBase58(), false, false],
      [multisig.toBase58(), false, false],
      [proposal.toBase58(), false, true],
      [signer.toBase58(), true, false],
    ]);

    expect(execute.data).toEqual(disc('execute_resolve_market_admin'));
    expect(keysOf(execute)).toEqual([
      [config.toBase58(), false, true],
      [multisig.toBase58(), false, false],
      [proposal.toBase58(), false, true],
      [pda(Buffer.from('supply_twap'), config.toBuffer()).toBase58(), false, false],
      [market.toBase58(), false, true],
      [pda(Buffer.from('vault'), market.toBuffer()).toBase58(), false, true],
      [pda(Buffer.from('rewards_vault')).toBase58(), false, true],
      [treasury.toBase58(), false, true],
      [pda(Buffer.from('risk_limits'), config.toBuffer()).toBase58(), false, true],
    ]);
    expect(tx.feePayer?.toBase58()).toBe(signer.toBase58());
  });
});

describe('buildRejectMarketResultTx', () => {
  it('cancels the proposal with the CancelProposal accounts', () => {
    const signer = Keypair.generate().publicKey;
    const proposal = Keypair.generate().publicKey;
    const ix = lynx.buildRejectMarketResultTx({ signer, proposal }).instructions[0];
    expect(ix.data).toEqual(disc('cancel_proposal'));
    expect(keysOf(ix)).toEqual([
      [config.toBase58(), false, false],
      [multisig.toBase58(), false, false],
      [proposal.toBase58(), false, true],
      [signer.toBase58(), true, false],
    ]);
  });
});

describe('program error messages', () => {
  it('uses the codes error.rs actually assigns (6000 + position)', () => {
    const errorRs = readFileSync(
      fileURLToPath(new URL('../../../cripto/programs/lynx_project/src/error.rs', import.meta.url)), 'utf8');
    const body = errorRs.slice(errorRs.indexOf('pub enum LynxError'));
    const variants = [...body.matchAll(/^\s{4}([A-Z][A-Za-z0-9]*),/gm)].map((m) => m[1]);
    for (const [code, { name }] of Object.entries(ADMIN_PROGRAM_ERRORS)) {
      expect(`${name}=${6000 + variants.indexOf(name)}`).toBe(`${name}=${code}`);
    }
  });

  it('explains a simulation error and a wallet error message', () => {
    const t = (_key: string, fallback: string) => fallback;
    expect(programErrorCode({ InstructionError: [1, { Custom: 6008 }] })).toBe(6008);
    expect(explainAdminError({ InstructionError: [1, { Custom: 6008 }] }, t)).toBe(ADMIN_PROGRAM_ERRORS[6008].fallback);
    expect(explainAdminError(new Error('failed: custom program error: 0x1786'), t)).toBe(ADMIN_PROGRAM_ERRORS[6022].fallback);
    expect(explainAdminError(new Error('User rejected the request.'), t)).toBe('You cancelled the signature in Phantom.');
  });
});

// --- Comprobación en la cadena antes de firmar ---------------------------------
const u64 = (v: bigint) => { const b = Buffer.alloc(8); b.writeBigUInt64LE(v); return b; };
const u32 = (v: number) => { const b = Buffer.alloc(4); b.writeUInt32LE(v); return b; };
function marketBytes(id: bigint, title: string, status: number) {
  return Buffer.concat([
    Buffer.alloc(8), u64(id), Buffer.alloc(96), u32(Buffer.byteLength(title)), Buffer.from(title),
    Buffer.from([0, status, 0]), Buffer.alloc(120),
  ]);
}
function proposalBytes(id: bigint, market: PublicKey, result: number, flags = { executed: false, cancelled: false }) {
  return Buffer.concat([
    Buffer.alloc(8), Buffer.alloc(32), Buffer.alloc(32), u64(id), Buffer.from([5]), market.toBuffer(), Buffer.from([result]),
    Buffer.alloc(160), Buffer.from([1]), Buffer.alloc(8), Buffer.from([flags.executed ? 1 : 0, flags.cancelled ? 1 : 0]), Buffer.alloc(17),
  ]);
}
const account = (data: Buffer) => ({ data, executable: false, lamports: 1, owner: programId, rentEpoch: 0 });

describe('matchesChain', () => {
  const id = 99n;
  const market = lynx.marketPda(id);
  const proposal = lynx.governanceProposalPda(4n);
  const shown = { pubkey: market.toBase58(), title: '¿Llueve mañana?' };
  const reader = (m: Buffer | null, p?: Buffer | null) => ({
    getMultipleAccountsInfo: async () => [m && account(m), p === undefined ? null : p && account(p)],
  });

  it('decodes the market and proposal fields it compares', () => {
    expect(decodeChainMarket(marketBytes(id, shown.title, 2))).toEqual({ id, title: shown.title, status: 'CutOff' });
    expect(decodeChainResolutionProposal(proposalBytes(4n, market, 2))).toEqual({
      id: 4n, market: market.toBase58(), result: 'No', executed: false, cancelled: false,
    });
  });

  it('accepts what the page shows when the chain says the same', async () => {
    expect(await matchesChain(reader(marketBytes(id, shown.title, 2)), shown)).toBe(true);
    expect(await matchesChain(reader(marketBytes(id, shown.title, 2), proposalBytes(4n, market, 1)), shown,
      { pubkey: proposal.toBase58(), result: 'Yes' })).toBe(true);
  });

  it('refuses when the server shows a different result, title or state', async () => {
    const good = marketBytes(id, shown.title, 2);
    // El servidor dice «SÍ» pero la propuesta real es «NO».
    expect(await matchesChain(reader(good, proposalBytes(4n, market, 2)), shown, { pubkey: proposal.toBase58(), result: 'Yes' })).toBe(false);
    expect(await matchesChain(reader(marketBytes(id, 'Otro mercado', 2)), shown)).toBe(false);
    expect(await matchesChain(reader(marketBytes(id, shown.title, 4)), shown)).toBe(false); // ya resuelto
    expect(await matchesChain(reader(good, proposalBytes(4n, market, 1, { executed: false, cancelled: true })), shown,
      { pubkey: proposal.toBase58(), result: 'Yes' })).toBe(false);
  });

  it('refuses a market or proposal that is not an account of this program', async () => {
    const impostor = { pubkey: Keypair.generate().publicKey.toBase58(), title: shown.title };
    expect(await matchesChain(reader(marketBytes(id, shown.title, 2)), impostor)).toBe(false);
    const fakeProposal = Keypair.generate().publicKey.toBase58();
    expect(await matchesChain(reader(marketBytes(id, shown.title, 2), proposalBytes(4n, market, 1)), shown,
      { pubkey: fakeProposal, result: 'Yes' })).toBe(false);
  });
});

// --- Límites de exposición (RiskLimits) ---------------------------------------

describe('exposure-limit builders', () => {
  const riskLimits = pda(Buffer.from('risk_limits'), config.toBuffer());
  const limits = { maxUserSol: 1.5, maxMarketSol: 250, maxTvlSol: 1000 };
  const lamports = (sol: number) => BigInt(Math.round(sol * 1e9));

  it('initializes the limits with the InitRiskLimits accounts and three u64 lamport amounts', () => {
    const admin = Keypair.generate().publicKey;
    const ix = lynx.buildInitRiskLimitsTx({ admin, limits }).instructions[0];
    expect(ix.data.subarray(0, 8)).toEqual(disc('init_risk_limits'));
    expect(ix.data.readBigUInt64LE(8)).toBe(lamports(1.5));
    expect(ix.data.readBigUInt64LE(16)).toBe(lamports(250));
    expect(ix.data.readBigUInt64LE(24)).toBe(lamports(1000));
    expect(keysOf(ix)).toEqual([
      [config.toBase58(), false, false],
      [riskLimits.toBase58(), false, true],
      [admin.toBase58(), true, true],
      [SystemProgram.programId.toBase58(), false, false],
    ]);
  });

  it('proposes SetRiskLimits as GovernanceAction variant 6 with the three amounts', () => {
    const proposer = Keypair.generate().publicKey;
    const { tx, proposal } = lynx.buildProposeRiskLimitsTx({ proposer, limits, proposalSeq: 7n });
    const ix = tx.instructions[0];
    expect(ix.data.subarray(0, 8)).toEqual(disc('propose_action'));
    expect(ix.data[8]).toBe(6);
    expect(ix.data.readBigUInt64LE(9)).toBe(lamports(1.5));
    expect(ix.data.readBigUInt64LE(17)).toBe(lamports(250));
    expect(ix.data.readBigUInt64LE(25)).toBe(lamports(1000));
    expect(ix.data).toHaveLength(8 + 1 + 24);
    const seq = Buffer.alloc(8); seq.writeBigUInt64LE(7n);
    expect(proposal.equals(pda(Buffer.from('gov_proposal'), multisig.toBuffer(), seq))).toBe(true);
  });

  it('executes it with the ExecuteSetRiskLimits accounts (no signer besides the fee payer)', () => {
    const payer = Keypair.generate().publicKey;
    const proposal = Keypair.generate().publicKey;
    const ix = lynx.buildExecuteSetRiskLimitsTx({ payer, proposal }).instructions[0];
    expect(ix.data).toEqual(disc('execute_set_risk_limits'));
    expect(keysOf(ix)).toEqual([
      [config.toBase58(), false, false],
      [multisig.toBase58(), false, false],
      [proposal.toBase58(), false, true],
      [riskLimits.toBase58(), false, true],
    ]);
  });
});
