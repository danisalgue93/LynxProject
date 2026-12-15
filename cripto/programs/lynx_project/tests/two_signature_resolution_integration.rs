//! Resolución a mano con dos firmas: la sección «Administración» de la web.
//!
//! Un firmante de la firma múltiple propone el resultado (propose_action con
//! ResolveMarketAdmin). El otro lo confirma enviando en UNA transacción
//! approve_action + execute_resolve_market_admin, y el mercado queda resuelto
//! al momento: sin la hora de espera del resto de acciones de gobierno y sin
//! esperar a oracle_deadline. Si en vez de confirmar lo rechaza
//! (cancel_proposal), el mercado sigue pendiente y se puede proponer de nuevo.
//!
//! Todo va contra el programa compilado de verdad, vía BanksClient, y con
//! propose_action real (no se siembran propuestas a mano).

use anchor_lang::{AccountDeserialize, AccountSerialize, InstructionData, ToAccountMetas};
use lynx_project::constants::SUPPLY_SNAPSHOT_COUNT;
use lynx_project::error::LynxError;
use lynx_project::state::{
    CirculatingSupplyTwap, Currency, GovernanceAction, GovernanceProposal, Market, MarketStatus,
    MarketVault, Multisig, Outcome, ProtocolConfig, RewardsVault,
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
fn wallet(lamports: u64) -> Account {
    Account { lamports, data: vec![], owner: system_program::ID, executable: false, rent_epoch: 0 }
}

// Hora de resolución del mercado. Su oracle_deadline es una hora después: la
// resolución con dos firmas NO debe esperar a ese plazo.
const RESOLVE_TS: i64 = 1_800_000_000;
const MARKET_ID: u64 = 7;
const YES_LAMPORTS: u64 = 3 * LAMPORTS_PER_SOL / 2;
const NO_LAMPORTS: u64 = LAMPORTS_PER_SOL / 2;

struct Setup {
    ctx: ProgramTestContext,
    config: Pubkey,
    multisig: Pubkey,
    twap: Pubkey,
    market: Pubkey,
    vault: Pubkey,
    rewards_vault: Pubkey,
    treasury: Pubkey,
    a: Keypair,
    b: Keypair,
}

/// Firma múltiple 2 de 2 (a, b) y un mercado en SOL ya cerrado a apuestas cuya
/// hora de resolución es RESOLVE_TS. El reloj arranca en `now`.
async fn setup(now: i64) -> Setup {
    let a = Keypair::new();
    let b = Keypair::new();
    let treasury = Pubkey::new_unique();
    let (config, cb) = Pubkey::find_program_address(&[b"config"], &pid());
    let (multisig, msb) = Pubkey::find_program_address(&[b"multisig", config.as_ref()], &pid());
    let (twap, tb) = Pubkey::find_program_address(&[b"supply_twap", config.as_ref()], &pid());
    let (market, mb) = Pubkey::find_program_address(&[b"market", &MARKET_ID.to_le_bytes()], &pid());
    let (vault, vb) = Pubkey::find_program_address(&[b"vault", market.as_ref()], &pid());
    let (rewards_vault, rvb) = Pubkey::find_program_address(&[b"rewards_vault"], &pid());

    let config_state = ProtocolConfig {
        admin: a.pubkey(), treasury, lynx_mint: Pubkey::new_unique(),
        stake_vault: Pubkey::new_unique(), rewards_vault,
        total_lynx_supply: 0, total_lynx_burned: 0, total_staked: 0, reward_per_token_scaled: 0,
        bump: cb, rewards_vault_bump: rvb, paused: false, multisig_initialized: true,
        protocol_duel_exposure: 0, max_protocol_duel_exposure: u64::MAX,
    };
    let mut signers = [Pubkey::default(); 5];
    signers[0] = a.pubkey();
    signers[1] = b.pubkey();
    let multisig_state = Multisig { config, signers, signer_count: 2, threshold: 2, proposal_seq: 0, bump: msb };
    let market_state = Market {
        id: MARKET_ID, admin: a.pubkey(), vault,
        // Como los mercados que crea la web: el oráculo es la propia firma
        // múltiple (una PDA), así que nadie puede resolverlo solo.
        oracle_authority: multisig,
        title: "¿Dos firmas?".into(), currency: Currency::SOL, status: MarketStatus::CutOff, is_ternary: false,
        cutoff_ts: RESOLVE_TS - 3_600, resolve_ts: RESOLVE_TS, oracle_deadline: RESOLVE_TS + 3_600,
        resolved_ts: 0, result: Outcome::Unresolved,
        pool_total: YES_LAMPORTS + NO_LAMPORTS, yes_total: YES_LAMPORTS, no_total: NO_LAMPORTS, draw_total: 0,
        winning_total: 0, burned_lynx: 0, bump: mb, vault_bump: vb, lynx_vault_bump: 0, mint_ratio_bps: 0,
        swept: false, proposed_result: Outcome::Unresolved, proposed_ts: 0, mint_ratio_snapshot_bps: 0,
        total_claimed: 0, resolved_by: Pubkey::default(),
    };
    let twap_state = CirculatingSupplyTwap {
        config, snapshots: [0u64; SUPPLY_SNAPSHOT_COUNT], count: 0, next_index: 0, last_snapshot_ts: 0, bump: tb,
    };

    let mut pt = ProgramTest::new("lynx_project", pid(), None);
    pt.add_account(config, racct(bytes(&config_state), 0));
    pt.add_account(multisig, racct(bytes(&multisig_state), 0));
    pt.add_account(twap, racct(bytes(&twap_state), 0));
    pt.add_account(market, racct(bytes(&market_state), 0));
    pt.add_account(vault, racct(bytes(&MarketVault { market, bump: vb }), YES_LAMPORTS + NO_LAMPORTS));
    pt.add_account(rewards_vault, racct(bytes(&RewardsVault { bump: rvb }), 0));
    let (rl_pda, rl) = risk_limits_state(config);
    pt.add_account(rl_pda, racct(bytes(&rl), 0));
    pt.add_account(treasury, wallet(LAMPORTS_PER_SOL));
    pt.add_account(a.pubkey(), wallet(LAMPORTS_PER_SOL));
    pt.add_account(b.pubkey(), wallet(LAMPORTS_PER_SOL));
    let mut ctx = pt.start_with_context().await;
    set_clock(&mut ctx, now).await;
    Setup { ctx, config, multisig, twap, market, vault, rewards_vault, treasury, a, b }
}

async fn set_clock(ctx: &mut ProgramTestContext, ts: i64) {
    let slot = ctx.banks_client.get_root_slot().await.unwrap() + 10;
    ctx.warp_to_slot(slot).unwrap();
    let mut clock: Clock = ctx.banks_client.get_sysvar().await.unwrap();
    clock.unix_timestamp = ts;
    ctx.set_sysvar(&clock);
}

async fn send(s: &mut Setup, ixs: &[Instruction], signer: &Keypair) -> Result<(), BanksClientError> {
    send_signed(s, ixs, &[signer]).await
}

/// Paga la comisión la cuenta de pruebas; `signers` son las firmas que pide la instrucción.
async fn send_signed(s: &mut Setup, ixs: &[Instruction], signers: &[&Keypair]) -> Result<(), BanksClientError> {
    let bh = s.ctx.banks_client.get_latest_blockhash().await.unwrap();
    let payer = s.ctx.payer.insecure_clone();
    let mut all: Vec<&Keypair> = vec![&payer];
    all.extend_from_slice(signers);
    let mut tx = Transaction::new_with_payer(ixs, Some(&payer.pubkey()));
    tx.sign(&all, bh);
    s.ctx.banks_client.process_transaction(tx).await
}

fn custom_code(err: BanksClientError) -> u32 {
    match err {
        BanksClientError::TransactionError(TransactionError::InstructionError(_, InstructionError::Custom(code))) => code,
        other => panic!("expected a custom program error, got: {other:?}"),
    }
}

async fn read<T: AccountDeserialize>(ctx: &mut ProgramTestContext, key: Pubkey) -> T {
    let acc = ctx.banks_client.get_account(key).await.unwrap().unwrap();
    T::try_deserialize(&mut acc.data.as_slice()).unwrap()
}

/// `proposer` propone `action`; devuelve la dirección de la propuesta.
async fn propose(s: &mut Setup, proposer: &Keypair, action: GovernanceAction) -> Result<Pubkey, BanksClientError> {
    let seq = read::<Multisig>(&mut s.ctx, s.multisig).await.proposal_seq;
    let (proposal, _) = Pubkey::find_program_address(
        &[b"gov_proposal", s.multisig.as_ref(), &seq.to_le_bytes()], &pid());
    let ix = Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ProposeAction {
            config: s.config, multisig: s.multisig, proposal, proposer: proposer.pubkey(),
            system_program: system_program::ID,
        }.to_account_metas(None),
        data: lynx_project::instruction::ProposeAction { action }.data(),
    };
    send(s, &[ix], proposer).await.map(|_| proposal)
}

async fn propose_result(s: &mut Setup, proposer: &Keypair, result: Outcome) -> Pubkey {
    let market = s.market;
    propose(s, proposer, GovernanceAction::ResolveMarketAdmin { market, result }).await
        .expect("a signer must be able to propose a result")
}

fn approve_ix(s: &Setup, proposal: Pubkey, signer: Pubkey) -> Instruction {
    Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ApproveAction {
            config: s.config, multisig: s.multisig, proposal, signer,
        }.to_account_metas(None),
        data: lynx_project::instruction::ApproveAction {}.data(),
    }
}

fn execute_ix(s: &Setup, proposal: Pubkey) -> Instruction {
    Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::ExecuteResolveMarketAdmin {
            config: s.config, multisig: s.multisig, proposal, supply_twap: s.twap, market: s.market,
            vault: s.vault, rewards_vault: s.rewards_vault, treasury: s.treasury,
            risk_limits: risk_limits_state(s.config).0,
        }.to_account_metas(None),
        data: lynx_project::instruction::ExecuteResolveMarketAdmin {}.data(),
    }
}

fn cancel_ix(s: &Setup, proposal: Pubkey, signer: Pubkey) -> Instruction {
    Instruction {
        program_id: pid(),
        accounts: lynx_project::accounts::CancelProposal {
            config: s.config, multisig: s.multisig, proposal, signer,
        }.to_account_metas(None),
        data: lynx_project::instruction::CancelProposal {}.data(),
    }
}

/// Lo que envía el botón «Confirmar»: aprobar y resolver en la misma transacción.
async fn confirm(s: &mut Setup, proposal: Pubkey, confirmer: &Keypair) -> Result<(), BanksClientError> {
    let ixs = [approve_ix(s, proposal, confirmer.pubkey()), execute_ix(s, proposal)];
    send(s, &ixs, confirmer).await
}

#[tokio::test]
async fn the_second_signature_resolves_the_market_at_once() {
    // Justo a la hora de resolución: una hora antes de oracle_deadline.
    let mut s = setup(RESOLVE_TS).await;
    let (a, b) = (s.a.insecure_clone(), s.b.insecure_clone());
    let treasury_before = s.ctx.banks_client.get_balance(s.treasury).await.unwrap();

    let proposal = propose_result(&mut s, &a, Outcome::Yes).await;
    confirm(&mut s, proposal, &b).await.expect("the second signature must resolve the market right away");

    let m: Market = read(&mut s.ctx, s.market).await;
    assert!(m.status == MarketStatus::Resolved, "market must be Resolved");
    assert!(m.result == Outcome::Yes, "the agreed result");
    assert_eq!(m.winning_total, YES_LAMPORTS);
    assert!(m.mint_ratio_bps > 0, "SOL market: the LYNX ratio is frozen at resolution");
    assert_eq!(m.resolved_by, proposal, "the record points at the two-signature proposal");
    let p: GovernanceProposal = read(&mut s.ctx, proposal).await;
    assert!(p.executed);
    let treasury_after = s.ctx.banks_client.get_balance(s.treasury).await.unwrap();
    assert!(treasury_after > treasury_before, "protocol fees are taken at resolution");
}

#[tokio::test]
async fn a_market_cannot_be_resolved_while_betting_is_open() {
    // El cierre de apuestas del mercado de pruebas es RESOLVE_TS - 3600.
    let cutoff = RESOLVE_TS - 3_600;
    let mut s = setup(cutoff - 60).await;
    let (a, b) = (s.a.insecure_clone(), s.b.insecure_clone());
    let proposal = propose_result(&mut s, &a, Outcome::Yes).await;
    let err = confirm(&mut s, proposal, &b).await.unwrap_err();
    assert_eq!(custom_code(err), u32::from(LynxError::CutoffNotReached));

    // Aprobar y resolver van juntos: al fallar la resolución tampoco queda la
    // aprobación. Y en cuanto se cierran las apuestas ya se puede confirmar,
    // sin esperar a la hora de resolución guardada en el mercado.
    let p: GovernanceProposal = read(&mut s.ctx, proposal).await;
    assert_eq!(p.approval_count, 1);
    set_clock(&mut s.ctx, cutoff).await;
    confirm(&mut s, proposal, &b).await.expect("confirmable as soon as betting closes");
}

#[tokio::test]
async fn one_signature_alone_cannot_resolve() {
    let mut s = setup(RESOLVE_TS).await;
    let a = s.a.insecure_clone();
    let proposal = propose_result(&mut s, &a, Outcome::Yes).await;

    // execute_resolve_market_admin no pide firma: lo puede lanzar cualquiera,
    // pero sin la segunda aprobación no resuelve nada.
    let ix = execute_ix(&s, proposal);
    let err = send_signed(&mut s, &[ix], &[]).await.unwrap_err();
    assert_eq!(custom_code(err), u32::from(LynxError::ThresholdNotMet));

    let err = confirm(&mut s, proposal, &a).await.unwrap_err();
    assert_eq!(custom_code(err), u32::from(LynxError::AlreadyApproved), "the proposer cannot confirm their own result");

    let m: Market = read(&mut s.ctx, s.market).await;
    assert!(m.status == MarketStatus::CutOff, "still pending");
}

#[tokio::test]
async fn the_other_signer_can_reject_and_the_market_is_pending_again() {
    let mut s = setup(RESOLVE_TS).await;
    let (a, b) = (s.a.insecure_clone(), s.b.insecure_clone());
    let proposal = propose_result(&mut s, &a, Outcome::Yes).await;

    let ix = cancel_ix(&s, proposal, b.pubkey());
    send(&mut s, &[ix], &b).await.expect("the other signer must be able to reject");
    let p: GovernanceProposal = read(&mut s.ctx, proposal).await;
    assert!(p.cancelled);
    let err = confirm(&mut s, proposal, &b).await.unwrap_err();
    assert_eq!(custom_code(err), u32::from(LynxError::ProposalCancelled));
    let m: Market = read(&mut s.ctx, s.market).await;
    assert!(m.status == MarketStatus::CutOff, "a rejection moves no funds and resolves nothing");

    // Vuelve a estar pendiente para los dos: ahora propone b y confirma a.
    let second = propose_result(&mut s, &b, Outcome::No).await;
    confirm(&mut s, second, &a).await.expect("a fresh proposal resolves as usual");
    let m: Market = read(&mut s.ctx, s.market).await;
    assert!(m.status == MarketStatus::Resolved && m.result == Outcome::No);
}

#[tokio::test]
async fn the_proposer_can_withdraw_their_result() {
    let mut s = setup(RESOLVE_TS).await;
    let a = s.a.insecure_clone();
    let proposal = propose_result(&mut s, &a, Outcome::Yes).await;
    let ix = cancel_ix(&s, proposal, a.pubkey());
    send(&mut s, &[ix], &a).await.expect("the proposer can take it back");
    let p: GovernanceProposal = read(&mut s.ctx, proposal).await;
    assert!(p.cancelled);
}

#[tokio::test]
async fn a_stranger_cannot_reject_a_proposed_result() {
    let mut s = setup(RESOLVE_TS).await;
    let a = s.a.insecure_clone();
    let proposal = propose_result(&mut s, &a, Outcome::Yes).await;
    let stranger = Keypair::new();
    let ix = cancel_ix(&s, proposal, stranger.pubkey());
    let err = send(&mut s, &[ix], &stranger).await.unwrap_err();
    assert_eq!(custom_code(err), u32::from(LynxError::NotProposer));
    let p: GovernanceProposal = read(&mut s.ctx, proposal).await;
    assert!(!p.cancelled);
}

#[tokio::test]
async fn other_governance_actions_can_still_only_be_withdrawn_by_their_proposer() {
    let mut s = setup(RESOLVE_TS).await;
    let (a, b) = (s.a.insecure_clone(), s.b.insecure_clone());
    let proposal = propose(&mut s, &a, GovernanceAction::SetPaused { paused: true }).await.unwrap();
    let ix = cancel_ix(&s, proposal, b.pubkey());
    let err = send(&mut s, &[ix], &b).await.unwrap_err();
    assert_eq!(custom_code(err), u32::from(LynxError::NotProposer));
}
