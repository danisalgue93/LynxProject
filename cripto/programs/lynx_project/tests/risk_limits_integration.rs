//! Exposure limits (RiskLimits, launch decision 4.3), against the REAL program:
//! how much one wallet can have in a position or duel, how big a market's pool
//! can grow, and how much SOL can be at stake protocol-wide. They are created
//! once by the admin and can then only be changed by the multisig, after the
//! usual governance timelock.

use anchor_lang::{AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas};
use lynx_project::constants::GOVERNANCE_EXECUTION_DELAY_SECONDS;
use lynx_project::error::LynxError;
use lynx_project::state::{
    Currency, DuelType, GovernanceAction, Market, MarketStatus, MarketVault, Multisig, Outcome, ProtocolConfig,
    RiskLimits,
};
use solana_program_test::{BanksClientError, ProgramTest, ProgramTestContext};
use anchor_lang::system_program;
use solana_sdk::{
    account::Account,
    clock::Clock,
    instruction::{Instruction, InstructionError},
    native_token::LAMPORTS_PER_SOL,
    pubkey::Pubkey,
    rent::Rent,
    signature::{Keypair, Signer},
    transaction::{Transaction, TransactionError},
};
use std::str::FromStr;

fn pid() -> Pubkey { Pubkey::from_str("CiKuW8r71WnTLkGAKvFyYhtV2UhuJ4j8swDPDc8PEXvu").unwrap() }
fn bytes<T: AccountSerialize>(s: &T) -> Vec<u8> { let mut d = Vec::new(); s.try_serialize(&mut d).unwrap(); d }
fn racct(data: Vec<u8>, extra: u64) -> Account {
    Account { lamports: Rent::default().minimum_balance(data.len()) + extra, data, owner: pid(), executable: false, rent_epoch: 0 }
}
fn wallet(lamports: u64) -> Account {
    Account { lamports, data: vec![], owner: system_program::ID, executable: false, rent_epoch: 0 }
}
fn custom_code(err: BanksClientError) -> u32 {
    match err {
        BanksClientError::TransactionError(TransactionError::InstructionError(_, InstructionError::Custom(code))) => code,
        other => panic!("expected a custom program error, got: {other:?}"),
    }
}

const CUTOFF_TS: i64 = 4_000_000_000; // far in the future
const SOL: u64 = LAMPORTS_PER_SOL;

struct Setup {
    ctx: ProgramTestContext,
    config: Pubkey,
    multisig: Pubkey,
    market: Pubkey,
    vault: Pubkey,
    risk_limits: Pubkey,
    admin: Keypair,
    a: Keypair,
    b: Keypair,
    better: Keypair,
}

/// Protocol with a 2-of-2 multisig (a, b), an open SOL market and, if
/// `limits` is given, RiskLimits = (max_user, max_market, max_tvl, tvl_now).
async fn setup(limits: Option<(u64, u64, u64, u64)>, is_ternary: bool) -> Setup {
    let market_id: u64 = 3;
    let (config, cb) = Pubkey::find_program_address(&[b"config"], &pid());
    let (multisig, msb) = Pubkey::find_program_address(&[b"multisig", config.as_ref()], &pid());
    let (market, mb) = Pubkey::find_program_address(&[b"market", &market_id.to_le_bytes()], &pid());
    let (vault, vb) = Pubkey::find_program_address(&[b"vault", market.as_ref()], &pid());
    let (risk_limits, rlb) = Pubkey::find_program_address(&[b"risk_limits", config.as_ref()], &pid());
    let (admin, a, b, better) = (Keypair::new(), Keypair::new(), Keypair::new(), Keypair::new());

    let cfg = ProtocolConfig {
        admin: admin.pubkey(), treasury: Pubkey::new_unique(), lynx_mint: Pubkey::new_unique(),
        stake_vault: Pubkey::new_unique(), rewards_vault: Pubkey::new_unique(),
        total_lynx_supply: 0, total_lynx_burned: 0, total_staked: 0, reward_per_token_scaled: 0,
        bump: cb, rewards_vault_bump: 0, paused: false, multisig_initialized: true,
        protocol_duel_exposure: 0, max_protocol_duel_exposure: u64::MAX,
    };
    let mut signers = [Pubkey::default(); 5];
    signers[0] = a.pubkey();
    signers[1] = b.pubkey();
    let ms = Multisig { config, signers, signer_count: 2, threshold: 2, proposal_seq: 0, bump: msb };
    let mkt = Market {
        id: market_id, admin: admin.pubkey(), vault, oracle_authority: multisig,
        title: "m".into(), currency: Currency::SOL, status: MarketStatus::Open, is_ternary,
        cutoff_ts: CUTOFF_TS, resolve_ts: CUTOFF_TS + 1, oracle_deadline: CUTOFF_TS + 3_601, resolved_ts: 0,
        result: Outcome::Unresolved, pool_total: 0, yes_total: 0, no_total: 0, draw_total: 0, winning_total: 0,
        burned_lynx: 0, bump: mb, vault_bump: vb, lynx_vault_bump: 0, mint_ratio_bps: 0, swept: false,
        proposed_result: Outcome::Unresolved, proposed_ts: 0, mint_ratio_snapshot_bps: 0, total_claimed: 0,
        resolved_by: Pubkey::default(),
    };

    let mut pt = ProgramTest::new("lynx_project", pid(), None);
    pt.add_account(config, racct(bytes(&cfg), 0));
    pt.add_account(multisig, racct(bytes(&ms), 0));
    pt.add_account(market, racct(bytes(&mkt), 0));
    pt.add_account(vault, racct(bytes(&MarketVault { market, bump: vb }), 0));
    if let Some((max_user, max_market, max_tvl, tvl)) = limits {
        let rl = RiskLimits {
            config, max_user_lamports: max_user, max_market_lamports: max_market, max_tvl_lamports: max_tvl,
            tvl_lamports: tvl, bump: rlb,
        };
        pt.add_account(risk_limits, racct(bytes(&rl), 0));
    }
    for k in [&admin, &a, &b, &better] {
        pt.add_account(k.pubkey(), wallet(100 * SOL));
    }
    let ctx = pt.start_with_context().await;
    Setup { ctx, config, multisig, market, vault, risk_limits, admin, a, b, better }
}

async fn send(ctx: &mut ProgramTestContext, ix: Instruction, signer: &Keypair) -> Result<(), BanksClientError> {
    let bh = ctx.banks_client.get_latest_blockhash().await.unwrap();
    let mut tx = Transaction::new_with_payer(&[ix], Some(&ctx.payer.pubkey()));
    tx.sign(&[&ctx.payer, signer], bh);
    ctx.banks_client.process_transaction(tx).await
}

/// For permissionless instructions: only the fee payer signs.
async fn crank(ctx: &mut ProgramTestContext, ix: Instruction) -> Result<(), BanksClientError> {
    let bh = ctx.banks_client.get_latest_blockhash().await.unwrap();
    let mut tx = Transaction::new_with_payer(&[ix], Some(&ctx.payer.pubkey()));
    tx.sign(&[&ctx.payer], bh);
    ctx.banks_client.process_transaction(tx).await
}

fn buy_ix(s: &Setup, outcome: Outcome, lamports: u64) -> Instruction {
    let position = Pubkey::find_program_address(
        &[b"position", s.market.as_ref(), s.better.pubkey().as_ref(), &[outcome.as_seed()]], &pid()).0;
    Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::BuyPositionSol {
            config: s.config, market: s.market, vault: s.vault, position, buyer: s.better.pubkey(),
            system_program: system_program::ID, risk_limits: s.risk_limits,
        }.to_account_metas(None),
        data: lynx_project::instruction::BuyPositionSol { outcome, lamports, max_price_bps: 10_000 }.data(),
    }
}

async fn limits(ctx: &mut ProgramTestContext, key: Pubkey) -> RiskLimits {
    RiskLimits::try_deserialize(&mut ctx.banks_client.get_account(key).await.unwrap().unwrap().data.as_slice()).unwrap()
}

async fn set_clock(ctx: &mut ProgramTestContext, slot: u64, ts: i64) {
    ctx.warp_to_slot(slot).unwrap();
    let mut clock: Clock = ctx.banks_client.get_sysvar().await.unwrap();
    clock.unix_timestamp = ts;
    ctx.set_sysvar(&clock);
}

#[tokio::test]
async fn bets_within_the_limits_go_through_and_count_towards_the_total() {
    let mut s = setup(Some((5 * SOL, 8 * SOL, 100 * SOL, 10 * SOL)), false).await;
    let ix = buy_ix(&s, Outcome::Yes, 3 * SOL);
    send(&mut s.ctx, ix, &s.better.insecure_clone()).await.expect("3 SOL is within every limit");
    assert_eq!(limits(&mut s.ctx, s.risk_limits).await.tvl_lamports, 13 * SOL);
}

#[tokio::test]
async fn a_wallet_cannot_exceed_its_limit_in_one_position() {
    let mut s = setup(Some((5 * SOL, 100 * SOL, 100 * SOL, 0)), false).await;
    let better = s.better.insecure_clone();
    let ix = buy_ix(&s, Outcome::Yes, 4 * SOL);
    send(&mut s.ctx, ix, &better).await.expect("first 4 SOL");
    // A second buy on the same outcome would take the position to 6 SOL > 5.
    let ix = buy_ix(&s, Outcome::Yes, 2 * SOL);
    let err = send(&mut s.ctx, ix, &better).await.expect_err("position limit");
    assert_eq!(custom_code(err), u32::from(LynxError::UserLimitExceeded));
}

#[tokio::test]
async fn a_market_cannot_grow_past_its_limit() {
    let mut s = setup(Some((100 * SOL, 5 * SOL, 100 * SOL, 0)), false).await;
    let ix = buy_ix(&s, Outcome::Yes, 6 * SOL);
    let err = send(&mut s.ctx, ix, &s.better.insecure_clone()).await.expect_err("market limit");
    assert_eq!(custom_code(err), u32::from(LynxError::MarketLimitExceeded));
}

#[tokio::test]
async fn the_protocol_cannot_exceed_its_total_limit() {
    // 98 SOL already at stake elsewhere; 3 more would pass the 100 SOL total.
    let mut s = setup(Some((100 * SOL, 100 * SOL, 100 * SOL, 98 * SOL)), false).await;
    let ix = buy_ix(&s, Outcome::Yes, 3 * SOL);
    let err = send(&mut s.ctx, ix, &s.better.insecure_clone()).await.expect_err("total limit");
    assert_eq!(custom_code(err), u32::from(LynxError::TvlLimitExceeded));
}

#[tokio::test]
async fn a_duel_stake_cannot_exceed_the_wallet_limit() {
    let mut s = setup(Some((2 * SOL, 100 * SOL, 100 * SOL, 0)), false).await;
    let creator = s.better.insecure_clone();
    let duel_id: u64 = 1;
    let duel = Pubkey::find_program_address(&[b"duel", s.market.as_ref(), creator.pubkey().as_ref(), &duel_id.to_le_bytes()], &pid()).0;
    let duel_vault = Pubkey::find_program_address(&[b"duel_vault", duel.as_ref()], &pid()).0;
    let ix = |amount: u64| Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::CreateDuel {
            config: s.config, parent_market: s.market, duel, duel_vault, creator: creator.pubkey(),
            system_program: system_program::ID, risk_limits: s.risk_limits,
        }.to_account_metas(None),
        data: lynx_project::instruction::CreateDuel {
            duel_id, amount, creator_outcome: Outcome::Yes, duel_type: DuelType::OneVOne, expires_ts: CUTOFF_TS,
        }.data(),
    };
    let (over, within) = (ix(3 * SOL), ix(2 * SOL));
    let err = send(&mut s.ctx, over, &creator).await.expect_err("duel over the wallet limit");
    assert_eq!(custom_code(err), u32::from(LynxError::UserLimitExceeded));
    send(&mut s.ctx, within, &creator).await.expect("duel within the limit");
    assert_eq!(limits(&mut s.ctx, s.risk_limits).await.tvl_lamports, 2 * SOL);
}

fn init_ix(s: &Setup, admin: Pubkey, max: (u64, u64, u64)) -> Instruction {
    Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::InitRiskLimits {
            config: s.config, risk_limits: s.risk_limits, admin, system_program: system_program::ID,
        }.to_account_metas(None),
        data: lynx_project::instruction::InitRiskLimits {
            max_user_lamports: max.0, max_market_lamports: max.1, max_tvl_lamports: max.2,
        }.data(),
    }
}

#[tokio::test]
async fn only_the_admin_creates_the_limits_and_they_must_be_positive() {
    let mut s = setup(None, false).await;
    let stranger = s.a.insecure_clone();
    let admin = s.admin.insecure_clone();
    let ix = init_ix(&s, stranger.pubkey(), (SOL, SOL, SOL));
    assert_eq!(custom_code(send(&mut s.ctx, ix, &stranger).await.expect_err("not the admin")), u32::from(LynxError::Unauthorized));
    let ix = init_ix(&s, admin.pubkey(), (SOL, 0, SOL));
    assert_eq!(custom_code(send(&mut s.ctx, ix, &admin).await.expect_err("zero limit")), u32::from(LynxError::InvalidRiskLimits));
    let ix = init_ix(&s, admin.pubkey(), (SOL, 2 * SOL, 3 * SOL));
    send(&mut s.ctx, ix, &admin).await.expect("the admin creates the limits");
    let rl = limits(&mut s.ctx, s.risk_limits).await;
    assert_eq!((rl.max_user_lamports, rl.max_market_lamports, rl.max_tvl_lamports, rl.tvl_lamports), (SOL, 2 * SOL, 3 * SOL, 0));
}

#[tokio::test]
async fn the_multisig_changes_the_limits_after_the_timelock() {
    let mut s = setup(Some((SOL, SOL, SOL, 0)), false).await;
    let (a, b) = (s.a.insecure_clone(), s.b.insecure_clone());
    set_clock(&mut s.ctx, 5, 1_000_000).await;
    let proposal = Pubkey::find_program_address(&[b"gov_proposal", s.multisig.as_ref(), &0u64.to_le_bytes()], &pid()).0;
    let action = GovernanceAction::SetRiskLimits {
        max_user_lamports: 10 * SOL, max_market_lamports: 20 * SOL, max_tvl_lamports: 30 * SOL,
    };
    let propose = Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ProposeAction {
            config: s.config, multisig: s.multisig, proposal, proposer: a.pubkey(), system_program: system_program::ID,
        }.to_account_metas(None),
        data: lynx_project::instruction::ProposeAction { action }.data(),
    };
    send(&mut s.ctx, propose, &a).await.expect("propose");
    let approve = Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ApproveAction { config: s.config, multisig: s.multisig, proposal, signer: b.pubkey() }
            .to_account_metas(None),
        data: lynx_project::instruction::ApproveAction {}.data(),
    };
    send(&mut s.ctx, approve, &b).await.expect("approve");

    let execute = Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ExecuteSetRiskLimits {
            config: s.config, multisig: s.multisig, proposal, risk_limits: s.risk_limits,
        }.to_account_metas(None),
        data: lynx_project::instruction::ExecuteSetRiskLimits {}.data(),
    };
    let err = crank(&mut s.ctx, execute.clone()).await.expect_err("timelock still running");
    assert_eq!(custom_code(err), u32::from(LynxError::TimelockNotElapsed));

    set_clock(&mut s.ctx, 10, 1_000_000 + GOVERNANCE_EXECUTION_DELAY_SECONDS).await;
    // The generic executor must refuse it: it cannot reach RiskLimits.
    let generic = Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ExecuteAction { config: s.config, multisig: s.multisig, proposal }.to_account_metas(None),
        data: lynx_project::instruction::ExecuteAction {}.data(),
    };
    let err = crank(&mut s.ctx, generic).await.expect_err("execute_action cannot run SetRiskLimits");
    assert_eq!(custom_code(err), u32::from(LynxError::ActionMismatch));

    crank(&mut s.ctx, execute).await.expect("execute after the timelock");
    let rl = limits(&mut s.ctx, s.risk_limits).await;
    assert_eq!((rl.max_user_lamports, rl.max_market_lamports, rl.max_tvl_lamports), (10 * SOL, 20 * SOL, 30 * SOL));
}

/// The web app and the keeper build instructions by hand with these exact bytes
/// (frontend/src/lib/lynxProgram.ts, backend/src/chain.ts). This guards the
/// Anchor upgrade (0.31 -> 1.2, 2026-12-15) and any future one against a silent
/// change of the discriminator scheme, which no other test here would notice
/// because they all build instructions through Anchor itself.
#[test]
fn discriminators_match_the_ones_hardcoded_in_the_web_app() {
    use anchor_lang::Discriminator;
    assert_eq!(lynx_project::instruction::BuyPositionSol::DISCRIMINATOR, &[156, 155, 60, 104, 79, 37, 11, 151]);
    assert_eq!(lynx_project::instruction::CreateDuel::DISCRIMINATOR, &[49, 28, 93, 11, 75, 242, 69, 165]);
    assert_eq!(lynx_project::instruction::AcceptDuel::DISCRIMINATOR, &[80, 52, 90, 135, 172, 221, 175, 102]);
    assert_eq!(lynx_project::instruction::InitRiskLimits::DISCRIMINATOR, &[212, 174, 127, 207, 93, 172, 86, 57]);
    assert_eq!(lynx_project::instruction::ExecuteSetRiskLimits::DISCRIMINATOR, &[241, 6, 56, 85, 85, 204, 255, 251]);
    assert_eq!(RiskLimits::DISCRIMINATOR, &[128, 215, 78, 119, 235, 168, 32, 154]);
}

