// @vitest-environment node
//
// Runs in node, not jsdom: PublicKey.findProgramAddressSync needs a working
// synchronous sha256 the jsdom + buffer-polyfill test env does not provide.
// Same rationale as lynxProgram.duels.test.ts.
import { describe, it, expect, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { Keypair, PublicKey } from '@solana/web3.js';

const PROGRAM_ID = 'CiKuW8r71WnTLkGAKvFyYhtV2UhuJ4j8swDPDc8PEXvu';
vi.stubEnv('VITE_PROGRAM_ID', PROGRAM_ID);

import * as lynx from './lynxProgram';

// Recomputed independently from lib.rs, so a drift between the program and the
// builder fails here instead of as a bare wallet "Unexpected error".
const programId = new PublicKey(PROGRAM_ID);
const disc = (name: string) => Buffer.from(createHash('sha256').update(`global:${name}`).digest().subarray(0, 8));

describe('buildClaimMarketSolTx', () => {
  it('sends the ClaimMarketSol accounts in order, with the market writable', () => {
    const claimant = Keypair.generate().publicKey;
    const market = Keypair.generate().publicKey;
    const ix = lynx.buildClaimMarketSolTx({ claimant, market, outcome: 'Yes' }).instructions[0];

    const [vault] = PublicKey.findProgramAddressSync([Buffer.from('vault'), market.toBuffer()], programId);
    const [position] = PublicKey.findProgramAddressSync(
      [Buffer.from('position'), market.toBuffer(), claimant.toBuffer(), Buffer.from([1])], // Outcome::Yes
      programId,
    );

    expect(ix.data).toEqual(disc('claim_market_sol'));
    // `market` is `mut` in ClaimMarketSol (it records total_claimed). It used to
    // be sent read-only, so every «Cobrar» on a SOL market failed on-chain.
    expect(ix.keys.map((k) => [k.pubkey.toBase58(), k.isSigner, k.isWritable])).toEqual([
      [market.toBase58(), false, true],
      [vault.toBase58(), false, true],
      [position.toBase58(), false, true],
      [claimant.toBase58(), true, true],
    ]);
  });
});
