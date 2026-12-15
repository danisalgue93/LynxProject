//! Integration coverage for expire_duel — the permissionless refund of a duel
//! nobody accepted. Before it existed only cancel_duel could release such a
//! duel, and that needs the creator's signature: a creator who never came back
//! left their SOL locked in the duel vault forever. The automatic-payout keeper
//! now sends expire_duel on its own, so every test below signs ONLY with the
//! test payer — a third party, never the creator.
//!
//! Driven against the REAL compiled program via BanksClient.

use anchor_lang::{AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas};
use lynx_project::error::LynxError;
use lynx_project::state::{
    Currency, Duel, DuelStatus, DuelType, DuelVault, Market, MarketStatus, Outcome, ProtocolConfig,
};
use solana_program_test::{BanksClientError, ProgramTest, ProgramTestContext};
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

/// Límites de exposición sin tope (los casos de límites tienen su propia prueba).
fn risk_limits_state(config: Pubkey) -> (Pubkey, lynx_project::state::RiskLimits) {
    let (pda, bump) = Pubkey::find_program_address(&[b"risk_limits", config.as_ref()], &pid());
    (pda, lynx_project::state::RiskLimits {
        config, max_user_lamports: u64::MAX, max_market_lamports: u64::MAX, max_tvl_lamports: u64::MAX,
        tvl_lamports: 0, bump,
    })
}
fn bytes<T: AccountSerialize>(s: &T) -> Vec<u8> { let mut d = Vec::new(); s.try_serialize(&mut d).unwrap(); d }
fn racct(data: Vec<u8>, extra: u64) -> Account {
    Account { lamports: Rent::default().minimum_balance(data.len()) + extra, data, owner: pid(), executable: false, rent_epoch: 0 }
}

const CUTOFF_TS: i64 = 1_800_000_000;
const DUEL_AMOUNT: u64 = LAMPORTS_PER_SOL;

struct Setup {
    ctx: ProgramTestContext,
    config: Pubkey,
    market: Pubkey,
    duel: Pubkey,
    duel_vault: Pubkey,
    creator: Pubkey,
}

async fn setup(duel_type: DuelType, status: DuelStatus, expires_ts: i64) -> Setup {
    let market_id: u64 = 1;
    let duel_id: u64 = 1;
    let creator = Keypair::new().pubkey();
    let (config, cb) = Pubkey::find_program_address(&[b"config"], &pid());
    let (market, mb) = Pubkey::find_program_address(&[b"market", &market_id.to_le_bytes()], &pid());
    let (duel, db) = Pubkey::find_program_address(
        &[b"duel", market.as_ref(), creator.as_ref(), &duel_id.to_le_bytes()], &pid());
    let (duel_vault, vb) = Pubkey::find_program_address(&[b"duel_vault", duel.as_ref()], &pid());
    let is_protocol_duel = duel_type == DuelType::OneVOneVProtocol;

    let cfg = ProtocolConfig {
        admin: Pubkey::new_unique(), treasury: Pubkey::new_unique(), lynx_mint: Pubkey::new_unique(),
        stake_vault: Pubkey::new_unique(), rewards_vault: Pubkey::new_unique(),
        total_lynx_supply: 0, total_lynx_burned: 0, total_staked: 0, reward_per_token_scaled: 0,
        bump: cb, rewards_vault_bump: 0, paused: false, multisig_initialized: true,
        // create_duel reserves the protocol's exposure for a 1v1vP; a 1v1 reserves nothing.
        protocol_duel_exposure: if is_protocol_duel { DUEL_AMOUNT } else { 0 },
        max_protocol_duel_exposure: u64::MAX,
    };
    let mkt = Market {
        id: market_id, admin: Pubkey::new_unique(), vault: Pubkey::new_unique(), oracle_authority: Pubkey::new_unique(),
        title: "m".into(), currency: Currency::SOL, status: MarketStatus::Open, is_ternary: is_protocol_duel,
        cutoff_ts: CUTOFF_TS, resolve_ts: CUTOFF_TS + 3_600, oracle_deadline: CUTOFF_TS + 7_200, resolved_ts: 0,
        result: Outcome::Unresolved, pool_total: 0, yes_total: 0, no_total: 0, draw_total: 0, winning_total: 0,
        burned_lynx: 0, bump: mb, vault_bump: 0, lynx_vault_bump: 0, mint_ratio_bps: 0, swept: false,
        proposed_result: Outcome::Unresolved, proposed_ts: 0, mint_ratio_snapshot_bps: 0, total_claimed: 0,
        resolved_by: Pubkey::default(),
    };
    let d = Duel {
        parent_market: market, creator, rival: Pubkey::default(), id: duel_id, amount: DUEL_AMOUNT,
        creator_outcome: Outcome::Yes, rival_outcome: Outcome::Unresolved, duel_type, status, expires_ts,
        bump: db, vault_bump: vb,
    };

    let mut pt = ProgramTest::new("lynx_project", pid(), None);
    pt.add_account(config, racct(bytes(&cfg), 0));
    pt.add_account(market, racct(bytes(&mkt), 0));
    pt.add_account(duel, racct(bytes(&d), 0));
    // The vault holds the creator's stake on top of its own rent-exempt minimum.
    pt.add_account(duel_vault, racct(bytes(&DuelVault { duel, bump: vb }), DUEL_AMOUNT));
    let (rl_pda, rl) = risk_limits_state(config);
    pt.add_account(rl_pda, racct(bytes(&rl), 0));
    let ctx = pt.start_with_context().await;
    Setup { ctx, config, market, duel, duel_vault, creator }
}

async fn set_clock(ctx: &mut ProgramTestContext, ts: i64) {
    ctx.warp_to_slot(5).unwrap();
    let mut clock: Clock = ctx.banks_client.get_sysvar().await.unwrap();
    clock.unix_timestamp = ts;
    ctx.set_sysvar(&clock);
}

/// Sends expire_duel signed only by the test payer, refunding to `refund_to`.
async fn expire(s: &mut Setup, refund_to: Pubkey) -> Result<(), BanksClientError> {
    let ix = Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ExpireDuel {
            config: s.config,
            duel: s.duel,
            parent_market: s.market,
            duel_vault: s.duel_vault,
            creator: refund_to,
            risk_limits: risk_limits_state(s.config).0,
        }
        .to_account_metas(None),
        data: lynx_project::instruction::ExpireDuel {}.data(),
    };
    let bh = s.ctx.banks_client.get_latest_blockhash().await.unwrap();
    let mut tx = Transaction::new_with_payer(&[ix], Some(&s.ctx.payer.pubkey()));
    tx.sign(&[&s.ctx.payer], bh);
    s.ctx.banks_client.process_transaction(tx).await
}

fn custom_code(err: BanksClientError) -> u32 {
    match err {
        BanksClientError::TransactionError(TransactionError::InstructionError(_, InstructionError::Custom(code))) => code,
        other => panic!("expected a custom program error, got: {other:?}"),
    }
}

async fn duel_status(s: &mut Setup) -> DuelStatus {
    let acc = s.ctx.banks_client.get_account(s.duel).await.unwrap().unwrap();
    Duel::try_deserialize(&mut acc.data.as_slice()).unwrap().status
}

#[tokio::test]
async fn anyone_can_refund_a_dead_duel_and_the_sol_reaches_the_creator() {
    let mut s = setup(DuelType::OneVOne, DuelStatus::Open, CUTOFF_TS).await;
    set_clock(&mut s.ctx, CUTOFF_TS + 1).await;
    let creator = s.creator;
    let before = s.ctx.banks_client.get_balance(creator).await.unwrap();

    expire(&mut s, creator).await.expect("a third party must be able to refund a duel nobody can accept any more");

    let after = s.ctx.banks_client.get_balance(creator).await.unwrap();
    assert_eq!(after - before, DUEL_AMOUNT, "the creator gets exactly the duel amount back");
    assert!(duel_status(&mut s).await == DuelStatus::Cancelled, "the duel is closed so it cannot be refunded twice");
}

#[tokio::test]
async fn a_duel_someone_can_still_accept_cannot_be_refunded() {
    let mut s = setup(DuelType::OneVOne, DuelStatus::Open, CUTOFF_TS).await;
    set_clock(&mut s.ctx, CUTOFF_TS - 60).await;
    let creator = s.creator;
    let err = expire(&mut s, creator).await.expect_err("a live duel must not be refunded out from under a rival");
    assert_eq!(custom_code(err), u32::from(LynxError::DuelNotExpired));
}

#[tokio::test]
async fn a_duel_dies_with_its_market_cutoff_even_if_its_own_expiry_is_later() {
    // Duels created before their expiry was tied to the market cutoff expire
    // 7 days out; accept_duel still refuses them once the market closes.
    let mut s = setup(DuelType::OneVOne, DuelStatus::Open, CUTOFF_TS + 7 * 86_400).await;
    set_clock(&mut s.ctx, CUTOFF_TS + 1).await;
    let creator = s.creator;
    expire(&mut s, creator).await.expect("past the market cutoff nobody can accept it, so it must be refundable");
}

#[tokio::test]
async fn an_accepted_duel_is_never_refunded() {
    let mut s = setup(DuelType::OneVOne, DuelStatus::Active, CUTOFF_TS).await;
    set_clock(&mut s.ctx, CUTOFF_TS + 1).await;
    let creator = s.creator;
    let err = expire(&mut s, creator).await.expect_err("an accepted duel is settled by the market, not refunded");
    assert_eq!(custom_code(err), u32::from(LynxError::InvalidStatus));
}

#[tokio::test]
async fn the_refund_cannot_be_redirected() {
    let mut s = setup(DuelType::OneVOne, DuelStatus::Open, CUTOFF_TS).await;
    set_clock(&mut s.ctx, CUTOFF_TS + 1).await;
    let thief = Pubkey::new_unique();
    let err = expire(&mut s, thief).await.expect_err("the refund must only ever go to the duel's creator");
    assert_eq!(custom_code(err), u32::from(LynxError::Unauthorized));
    assert_eq!(s.ctx.banks_client.get_balance(thief).await.unwrap(), 0);
}

#[tokio::test]
async fn refunding_a_1v1vp_gives_back_the_protocol_exposure() {
    let mut s = setup(DuelType::OneVOneVProtocol, DuelStatus::Open, CUTOFF_TS).await;
    set_clock(&mut s.ctx, CUTOFF_TS + 1).await;
    let creator = s.creator;
    expire(&mut s, creator).await.expect("refund a dead 1v1vP");
    let acc = s.ctx.banks_client.get_account(s.config).await.unwrap().unwrap();
    let cfg = ProtocolConfig::try_deserialize(&mut acc.data.as_slice()).unwrap();
    assert_eq!(cfg.protocol_duel_exposure, 0, "the cap create_duel reserved is released");
}
