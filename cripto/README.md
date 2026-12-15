# Lynx Crypto — Solana / Anchor

> **Aviso (2026-12-15):** desactualizado en varios puntos: duelos, staking y DAO ya están en la cadena (no los custodia el servidor), la ventana de disputa es 0, la comisión de los duelos es el 10 % y hay instrucciones nuevas de límites (`init_risk_limits`, `execute_set_risk_limits`). Ver [../docs/ARCHITECTURE.md](../docs/ARCHITECTURE.md).

## Modelo de confianza (custodia) — léelo antes de todo lo demás

- **Mercados de predicción y libro LYNX/SOL:** no-custodial. Los fondos viven en cuentas (PDAs) propiedad del programa Anchor desde el momento en que compras o pones una orden — nunca en una wallet de un operador. Tú firmas cada acción con tu propia wallet.
- **Duelos, staking y DAO:** todavía **custodial**, gestionados por el backend (`backend/`) en un balance interno. Esto es una decisión de alcance temporal, no un descuido — ver `LAUNCH_DECISIONS.md` ("phase 5") para el plan de migración pendiente.
- **Resolución de mercados on-chain:** la deciden a mano las dos wallets de la firma múltiple (2-de-2) desde la pestaña «Administración» de la web: una propone el resultado y la otra lo confirma o lo rechaza. Ninguna clave única puede resolver un mercado ni mover sus fondos por su cuenta.
- **Créditos manuales de saldo (INTERNAL/CARD) y resolución de mercados legacy off-chain:** requieren aprobación de DOS administradores distintos (`backend/src/creditApprovals.ts`); ningún token de API compartido puede autorizarlos por sí solo.
- **Administración:** cada wallet firmante tiene su propia contraseña y su propio autenticador, y firma con su propio Phantom — nunca se comparte una clave entre dos personas ni se guarda en un servidor.

Si vas a integrar contra este proyecto (o auditarlo), asume el modelo de arriba tal cual está, no lo que "debería" ser un proyecto on-chain.

---

## Architecture

```
cripto/
├── programs/lynx_project/   Anchor smart contract (Rust)
├── migrations/              Protocol initialization scripts
└── scripts/                 CLI helpers (init_protocol.cjs)
```

---

## Smart Contract (`programs/lynx_project`)

**Program ID:** `CiKuW8r71WnTLkGAKvFyYhtV2UhuJ4j8swDPDc8PEXvu`

### Instructions

| Instruction | Who can call | Description |
|-------------|-------------|-------------|
| `initialize_protocol` | Admin (once) | Deploys config PDA, creates LYNX mint and vaults |
| `transfer_admin` | Admin (solo antes de `init_multisig`) | Rotates the protocol admin keypair. Disabled once the multisig governance is initialized. |
| `init_multisig` | Admin (once) | Bootstraps the M-of-N governance multisig (e.g. 2-of-2). Disables single-key `transfer_admin`/admin-resolve from then on. |
| `propose_action` | Multisig signer | Proposes a governance action (`TransferAdmin`, `SetPaused`, `AddSigner`, `RemoveSigner`, `SetThreshold`, `ResolveMarketAdmin`) |
| `approve_action` | Multisig signer | Approves a pending governance proposal |
| `cancel_proposal` | Proposer, or any signer after expiry | Cancels a pending proposal |
| `execute_action` | Anyone, after threshold + timelock | Executes a config/multisig-only governance action |
| `execute_resolve_market_admin` | Anyone, after threshold + timelock | Executes an approved `ResolveMarketAdmin` proposal (moves funds) |
| `create_market` | Admin | Creates a prediction market on-chain |
| `buy_position_sol` | Any user | Buys a YES/NO/DRAW position with SOL (blocked while `config.paused`) |
| `buy_position_lynx_with_burn` | Any user | Buys a position with LYNX (15% burned) (blocked while `config.paused`) |
| `cut_off_market` | Anyone | Permissionlessly advances market to CutOff status after `cutoff_ts` |
| `propose_resolution` | Oracle authority | Proposes a result after `resolve_ts`; market moves to `PendingResolution`, no funds move yet |
| `dispute_resolution` | Any multisig signer | Within the 24h dispute window, reverts a proposed result back to `CutOff` |
| `finalize_resolution` | Anyone (permissionless) | After the 24h dispute window elapses undisputed, actually moves funds and resolves the market |
| `claim_market_sol` | Winner | Claims SOL payout from resolved market |
| `mint_lynx_distribution` | Any participant | Claims LYNX participation reward after market resolves |
| `stake_lynx` | Any user | Stakes LYNX tokens for SOL rewards |
| `unstake_lynx` | Staker | Withdraws staked LYNX |
| `claim_staking_rewards` | Staker | Claims accumulated SOL rewards |
| `create_duel` | Any user | Creates a 1v1 or 1v1vProtocol duel (blocked while `config.paused`) |
| `accept_duel` | Any user | Accepts an open OneVOne duel (blocked while `config.paused`) |
| `resolve_duel_sol` | Anyone | Permissionlessly resolves a duel once market is resolved |
| `resolve_protocol_duel` | Anyone | Resolves a 1v1vProtocol duel |

> **Nota (gobernanza / disputa):** `resolve_market_oracle` y `resolve_market_admin` (clave unica) ya no existen. Fueron reemplazadas por un flujo tipo oraculo-optimista (propose → dispute window de 24h → finalize) y por una gobernanza multisig M-de-N para el fallback admin, para eliminar el punto unico de fallo de resolucion.

### Fee structure

| Event | Fee |
|-------|-----|
| Market protocol fee | 10% of pool (5% stakers + 5% treasury) |
| LYNX buy burn | 15% of LYNX amount burned |
| Duel winner fee | 1% of total duel amount |
| Duel draw → treasury | 100% of duel amount |

### Security notes
- All math uses `checked_add/checked_sub/checked_mul/checked_div` — no overflow possible
- Market IDs in PDA seeds prevent collision
- `position_is_winner` enforced before SOL claim
- `lynx_minted` flag prevents double-minting
- Two-signature resolution: one multisig signer proposes, the other confirms (resolves at once) or rejects
- Oracle resolution only available after `resolve_ts`

---

## Administración (resolución de mercados)

Ya no hay un panel aparte: las dos wallets firmantes de la firma múltiple ven la
pestaña **Administración** dentro de la web.

1. Cada wallet entra con **su** contraseña y **su** código de autenticador
   (se dan de alta en el servidor con `npm run configurar-admin`, en `backend/`).
2. Una wallet **propone** el resultado del mercado (`propose_action` con
   `ResolveMarketAdmin`).
3. La otra lo **confirma** (`approve_action` + `execute_resolve_market_admin` en la
   misma transacción: el mercado queda resuelto al momento y el automatismo del
   servidor paga a los ganadores) o lo **rechaza** (`cancel_proposal`: el mercado
   vuelve a quedar pendiente).

Todo se firma con Phantom: el servidor no guarda ninguna clave de administrador.
Los mercados que crea la web tienen como oráculo la propia firma múltiple (una
PDA, que no puede firmar), así que ninguna wallet puede resolverlos sola.

---

## Initial Deployment

### 1 — Build the program

```bash
cd cripto
anchor build
```

### 2 — Deploy to devnet

```bash
anchor deploy --provider.cluster devnet
```

### 3 — Initialize the protocol

```bash
LYNX_TREASURY=<treasury_pubkey> node scripts/init_protocol.cjs
```

Or with the Anchor migration:

```bash
LYNX_TREASURY=<treasury_pubkey> anchor migrate
```

### 4 — Register the admin wallets

In `backend/`, run `npm run configurar-admin` once for each multisig signer wallet
(see «Administración» above), then restart the backend.
