//! Duel settlement in every outcome, against the REAL compiled program.
//!
//! - 1v1vP (creator vs rival vs protocol): the creator wins, the RIVAL wins, or
//!   the PROTOCOL wins. Before LYNX-001 only "creator wins" could be settled: the
//!   LYNX account was pinned to the creator, so a rival win (and, through the
//!   keeper, a protocol win) failed forever and the SOL stayed in the duel vault.
//! - 1v1 with LYNX stakers: the stakers' 5% must be claimable. Before LYNX-002
//!   the SOL reached the rewards vault but config was not writable, so
//!   reward_per_token_scaled never moved and nobody could claim it.
//!
//! Every settlement is sent by a third party (the keeper), never by a player.

use anchor_lang::{AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas};
use lynx_project::constants::{REWARD_SCALE, STAKER_REWARD_FEE_BPS, TREASURY_EVENT_FEE_BPS};
use lynx_project::error::LynxError;
use lynx_project::state::{
    Currency, Duel, DuelStatus, DuelType, DuelVault, Market, MarketStatus, Outcome, ProtocolConfig, RewardsVault,
    RiskLimits,
};
use solana_program_test::{BanksClientError, ProgramTest, ProgramTestContext};
use solana_sdk::{
    account::Account,
    instruction::{Instruction, InstructionError},
    native_token::LAMPORTS_PER_SOL,
    program_option::COption,
    program_pack::Pack,
    pubkey::Pubkey,
    rent::Rent,
    signature::Signer,
    transaction::{Transaction, TransactionError},
};
use std::str::FromStr;

fn pid() -> Pubkey { Pubkey::from_str("CiKuW8r71WnTLkGAKvFyYhtV2UhuJ4j8swDPDc8PEXvu").unwrap() }
fn bytes<T: AccountSerialize>(s: &T) -> Vec<u8> { let mut d = Vec::new(); s.try_serialize(&mut d).unwrap(); d }
fn racct(data: Vec<u8>, extra: u64) -> Account {
    Account { lamports: Rent::default().minimum_balance(data.len()) + extra, data, owner: pid(), executable: false, rent_epoch: 0 }
}
fn spl_token_account(mint: Pubkey, owner: Pubkey) -> Account {
    let mut data = vec![0u8; spl_token::state::Account::LEN];
    spl_token::state::Account {
        mint, owner, amount: 0, delegate: COption::None,
        state: spl_token::state::AccountState::Initialized, is_native: COption::None,
        delegated_amount: 0, close_authority: COption::None,
    }.pack_into_slice(&mut data);
    Account { lamports: Rent::default().minimum_balance(data.len()), data, owner: spl_token::id(), executable: false, rent_epoch: 0 }
}
fn spl_mint(authority: Pubkey) -> Account {
    let mut data = vec![0u8; spl_token::state::Mint::LEN];
    spl_token::state::Mint {
        mint_authority: COption::Some(authority), supply: 0, decimals: 6,
        is_initialized: true, freeze_authority: COption::None,
    }.pack_into_slice(&mut data);
    Account { lamports: Rent::default().minimum_balance(data.len()), data, owner: spl_token::id(), executable: false, rent_epoch: 0 }
}
fn token_amount(a: &Account) -> u64 { spl_token::state::Account::unpack(&a.data).unwrap().amount }

const AMOUNT: u64 = LAMPORTS_PER_SOL; // each player's stake
const POT: u64 = 2 * AMOUNT;
const TOTAL_STAKED: u64 = 1_000 * 1_000_000; // 1 000 LYNX staked
// SOL at stake before settling: this duel plus 3 SOL from other markets.
const TVL_BEFORE: u64 = POT + 3 * LAMPORTS_PER_SOL;

struct Setup {
    ctx: ProgramTestContext,
    config: Pubkey,
    market: Pubkey,
    duel: Pubkey,
    duel_vault: Pubkey,
    rewards_vault: Pubkey,
    risk_limits: Pubkey,
    lynx_mint: Pubkey,
    treasury: Pubkey,
    creator: Pubkey,
    rival: Pubkey,
    creator_lynx: Pubkey,
    rival_lynx: Pubkey,
}

/// A resolved market (`result`) with one active duel: creator on YES, rival on
/// NO; for a 1v1vP the protocol holds DRAW. `stakers` seeds total_staked.
async fn setup(duel_type: DuelType, result: Outcome, stakers: bool) -> Setup {
    let market_id: u64 = 7;
    let is_ternary = duel_type == DuelType::OneVOneVProtocol;
    let (config, cb) = Pubkey::find_program_address(&[b"config"], &pid());
    let (market, mb) = Pubkey::find_program_address(&[b"market", &market_id.to_le_bytes()], &pid());
    let (rewards_vault, rvb) = Pubkey::find_program_address(&[b"rewards_vault"], &pid());
    let (risk_limits, rlb) = Pubkey::find_program_address(&[b"risk_limits", config.as_ref()], &pid());
    let creator = Pubkey::new_unique();
    let rival = Pubkey::new_unique();
    let treasury = Pubkey::new_unique();
    let lynx_mint = Pubkey::new_unique();
    let duel_id: u64 = 1;
    let (duel, db) = Pubkey::find_program_address(&[b"duel", market.as_ref(), creator.as_ref(), &duel_id.to_le_bytes()], &pid());
    let (duel_vault, dvb) = Pubkey::find_program_address(&[b"duel_vault", duel.as_ref()], &pid());
    let creator_lynx = Pubkey::new_unique();
    let rival_lynx = Pubkey::new_unique();

    let cfg = ProtocolConfig {
        admin: Pubkey::new_unique(), treasury, lynx_mint,
        stake_vault: Pubkey::new_unique(), rewards_vault,
        total_lynx_supply: 0, total_lynx_burned: 0,
        total_staked: if stakers { TOTAL_STAKED } else { 0 },
        reward_per_token_scaled: 0, bump: cb, rewards_vault_bump: rvb, paused: false, multisig_initialized: true,
        protocol_duel_exposure: if is_ternary { AMOUNT } else { 0 },
        max_protocol_duel_exposure: u64::MAX,
    };
    let mkt = Market {
        id: market_id, admin: Pubkey::new_unique(), vault: Pubkey::new_unique(), oracle_authority: Pubkey::new_unique(),
        title: "m".into(), currency: Currency::SOL, status: MarketStatus::Resolved, is_ternary,
        cutoff_ts: 0, resolve_ts: 0, oracle_deadline: 0, resolved_ts: 1, result,
        pool_total: 0, yes_total: 0, no_total: 0, draw_total: 0, winning_total: 0, burned_lynx: 0,
        bump: mb, vault_bump: 0, lynx_vault_bump: 0,
        // Ratio frozen at 100%: a winning user receives 1 LYNX per SOL of one position.
        mint_ratio_bps: 10_000, swept: false, proposed_result: result, proposed_ts: 1,
        mint_ratio_snapshot_bps: 10_000, total_claimed: 0, resolved_by: Pubkey::new_unique(),
    };
    let d = Duel {
        parent_market: market, creator, rival, id: duel_id, amount: AMOUNT,
        creator_outcome: Outcome::Yes, rival_outcome: Outcome::No, duel_type,
        status: DuelStatus::Active, expires_ts: 1, bump: db, vault_bump: dvb,
    };
    let rl = RiskLimits {
        config, max_user_lamports: u64::MAX, max_market_lamports: u64::MAX, max_tvl_lamports: u64::MAX,
        tvl_lamports: TVL_BEFORE, bump: rlb,
    };

    let mut pt = ProgramTest::new("lynx_project", pid(), None);
    pt.add_account(config, racct(bytes(&cfg), 0));
    pt.add_account(market, racct(bytes(&mkt), 0));
    pt.add_account(duel, racct(bytes(&d), 0));
    pt.add_account(duel_vault, racct(bytes(&DuelVault { duel, bump: dvb }), POT));
    pt.add_account(rewards_vault, racct(bytes(&RewardsVault { bump: rvb }), 0));
    pt.add_account(risk_limits, racct(bytes(&rl), 0));
    pt.add_account(lynx_mint, spl_mint(config));
    pt.add_account(creator_lynx, spl_token_account(lynx_mint, creator));
    pt.add_account(rival_lynx, spl_token_account(lynx_mint, rival));
    let ctx = pt.start_with_context().await;
    Setup { ctx, config, market, duel, duel_vault, rewards_vault, risk_limits, lynx_mint, treasury, creator, rival, creator_lynx, rival_lynx }
}

async fn send(ctx: &mut ProgramTestContext, ix: Instruction) -> Result<(), BanksClientError> {
    let bh = ctx.banks_client.get_latest_blockhash().await.unwrap();
    let mut tx = Transaction::new_with_payer(&[ix], Some(&ctx.payer.pubkey()));
    tx.sign(&[&ctx.payer], bh);
    ctx.banks_client.process_transaction(tx).await
}

fn protocol_duel_ix(s: &Setup, recipient: Pubkey, recipient_lynx_account: Pubkey) -> Instruction {
    Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ResolveProtocolDuel {
            config: s.config, parent_market: s.market, duel: s.duel, duel_vault: s.duel_vault,
            recipient, lynx_mint: s.lynx_mint, recipient_lynx_account, treasury: s.treasury,
            rewards_vault: s.rewards_vault, token_program: spl_token::id(), risk_limits: s.risk_limits,
        }.to_account_metas(None),
        data: lynx_project::instruction::ResolveProtocolDuel {}.data(),
    }
}

async fn balance(ctx: &mut ProgramTestContext, key: Pubkey) -> u64 { ctx.banks_client.get_balance(key).await.unwrap() }
async fn lynx(ctx: &mut ProgramTestContext, key: Pubkey) -> u64 {
    token_amount(&ctx.banks_client.get_account(key).await.unwrap().unwrap())
}
async fn read<T: AccountDeserialize>(ctx: &mut ProgramTestContext, key: Pubkey) -> T {
    T::try_deserialize(&mut ctx.banks_client.get_account(key).await.unwrap().unwrap().data.as_slice()).unwrap()
}
fn fee() -> (u64, u64) {
    (POT * STAKER_REWARD_FEE_BPS / 10_000, POT * TREASURY_EVENT_FEE_BPS / 10_000)
}

#[tokio::test]
async fn protocol_duel_rival_win_pays_the_rival() {
    let mut s = setup(DuelType::OneVOneVProtocol, Outcome::No, false).await;
    let (rival, rival_lynx) = (s.rival, s.rival_lynx);
    let ix = protocol_duel_ix(&s, rival, rival_lynx);
    send(&mut s.ctx, ix).await
        .expect("a rival win must be settleable (LYNX-001)");

    let (staker_fee, treasury_fee) = fee();
    assert_eq!(balance(&mut s.ctx, rival).await, POT - staker_fee - treasury_fee, "rival takes the pot minus 10%");
    assert_eq!(lynx(&mut s.ctx, rival_lynx).await, AMOUNT / 1_000, "rival receives 1 LYNX per SOL of one position");
    let creator_lynx = s.creator_lynx;
    assert_eq!(lynx(&mut s.ctx, creator_lynx).await, 0, "the creator lost and receives nothing");
    let d: Duel = read(&mut s.ctx, s.duel).await;
    assert!(d.status == DuelStatus::Resolved);
    let cfg: ProtocolConfig = read(&mut s.ctx, s.config).await;
    assert_eq!(cfg.protocol_duel_exposure, 0, "the protocol's exposure is released");
    let rl: RiskLimits = read(&mut s.ctx, s.risk_limits).await;
    assert_eq!(rl.tvl_lamports, TVL_BEFORE - POT, "the duel's SOL is no longer at stake");
}

#[tokio::test]
async fn protocol_duel_creator_win_still_pays_the_creator() {
    let mut s = setup(DuelType::OneVOneVProtocol, Outcome::Yes, false).await;
    let (creator, creator_lynx) = (s.creator, s.creator_lynx);
    let ix = protocol_duel_ix(&s, creator, creator_lynx);
    send(&mut s.ctx, ix).await.expect("creator win settles");
    let (staker_fee, treasury_fee) = fee();
    assert_eq!(balance(&mut s.ctx, creator).await, POT - staker_fee - treasury_fee);
    assert_eq!(lynx(&mut s.ctx, creator_lynx).await, AMOUNT / 1_000);
}

/// The settlement is permissionless, so the LYNX prize must follow the real
/// winner: a crank that passes the loser's (or anyone else's) LYNX account fails.
#[tokio::test]
async fn protocol_duel_lynx_prize_cannot_be_sent_to_the_loser() {
    let mut s = setup(DuelType::OneVOneVProtocol, Outcome::No, false).await;
    let (rival, creator_lynx) = (s.rival, s.creator_lynx);
    let err = { let ix = protocol_duel_ix(&s, rival, creator_lynx); send(&mut s.ctx, ix).await }
        .expect_err("the LYNX prize must only go to the winner");
    match err {
        BanksClientError::TransactionError(TransactionError::InstructionError(_, InstructionError::Custom(code))) => {
            assert_eq!(code, u32::from(LynxError::Unauthorized))
        }
        other => panic!("expected Unauthorized, got: {other:?}"),
    }
}

#[tokio::test]
async fn protocol_duel_protocol_win_splits_the_pot_between_stakers_and_treasury() {
    let mut s = setup(DuelType::OneVOneVProtocol, Outcome::Draw, true).await;
    // Nobody receives anything personally; the keeper passes the creator's
    // accounts as placeholders, as the backend does.
    let (creator, creator_lynx, rewards_vault, treasury) = (s.creator, s.creator_lynx, s.rewards_vault, s.treasury);
    let rewards_before = balance(&mut s.ctx, rewards_vault).await;
    let ix = protocol_duel_ix(&s, creator, creator_lynx);
    send(&mut s.ctx, ix).await
        .expect("a protocol win must be settleable (LYNX-001)");

    assert_eq!(balance(&mut s.ctx, rewards_vault).await - rewards_before, POT / 2, "half the pot to stakers");
    assert_eq!(balance(&mut s.ctx, treasury).await, POT / 2, "half the pot to treasury");
    assert_eq!(balance(&mut s.ctx, creator).await, 0, "no player is paid");
    assert_eq!(lynx(&mut s.ctx, creator_lynx).await, 0, "no LYNX is minted when the protocol wins");
    let cfg: ProtocolConfig = read(&mut s.ctx, s.config).await;
    assert_eq!(cfg.reward_per_token_scaled, (POT / 2) as u128 * REWARD_SCALE / TOTAL_STAKED as u128,
        "the stakers' half is claimable");
    let rl: RiskLimits = read(&mut s.ctx, s.risk_limits).await;
    assert_eq!(rl.tvl_lamports, TVL_BEFORE - POT);
}

#[tokio::test]
async fn one_v_one_duel_fee_is_claimable_by_stakers() {
    let mut s = setup(DuelType::OneVOne, Outcome::Yes, true).await;
    let (creator, rewards_vault, treasury) = (s.creator, s.rewards_vault, s.treasury);
    let rewards_before = balance(&mut s.ctx, rewards_vault).await;
    let ix = Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ResolveDuelSol {
            config: s.config, parent_market: s.market, duel: s.duel, duel_vault: s.duel_vault,
            recipient: creator, treasury, rewards_vault, risk_limits: s.risk_limits,
        }.to_account_metas(None),
        data: lynx_project::instruction::ResolveDuelSol {}.data(),
    };
    send(&mut s.ctx, ix).await.expect("1v1 settles");

    let (staker_fee, treasury_fee) = fee();
    assert_eq!(balance(&mut s.ctx, creator).await, POT - staker_fee - treasury_fee, "winner takes 90%");
    assert_eq!(balance(&mut s.ctx, treasury).await, treasury_fee, "treasury takes 5%");
    assert_eq!(balance(&mut s.ctx, rewards_vault).await - rewards_before, staker_fee, "stakers' 5% reaches the vault");
    let cfg: ProtocolConfig = read(&mut s.ctx, s.config).await;
    assert_eq!(cfg.reward_per_token_scaled, staker_fee as u128 * REWARD_SCALE / TOTAL_STAKED as u128,
        "and is credited to the stakers, so they can claim it (LYNX-002)");
    let rl: RiskLimits = read(&mut s.ctx, s.risk_limits).await;
    assert_eq!(rl.tvl_lamports, TVL_BEFORE - POT);
}
