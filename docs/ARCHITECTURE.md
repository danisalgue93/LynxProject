# Arquitectura — LynxProject

Verificado contra el código el **2026-11-03** (commit `d95da3c`). Si lees esto
mucho después, vuelve a comprobarlo.

## 1. Vista general

```
                 ┌──────────────────────────────────────────┐
  Usuario ─────► │  WEB (frontend/)  React 19 + Vite 6      │
  (Phantom /     │  · firma TODAS las operaciones de dinero │
   Solflare)     │    con la wallet del usuario             │
                 │  · lee la cadena directamente para        │
                 │    verificar lo que se firma (Admin)     │
                 └───────┬───────────────────┬──────────────┘
                         │ HTTPS + WebSocket │ RPC (lectura y envío de transacciones)
                         ▼                   ▼
 ┌───────────────────────────────┐   ┌──────────────────────────────────────┐
 │ SERVIDOR (backend/)           │   │ PROGRAMA SOLANA (cripto/)            │
 │ Express + Socket.IO + Prisma  │   │ Anchor 1.2.2 · CiKuW8r… (devnet)     │
 │ · cuentas, login, sesiones    │──►│ · custodia en cuentas del programa   │
 │ · INDEXADOR de la cadena      │RPC│   (PDAs): mercados, duelos, órdenes, │
 │ · AUTOMATISMO (keeper): cierra│   │   staking, DAO, gobierno 2 de 2      │
 │   mercados, ejecuta resolucio-│   │ · token LYNX (SPL, 6 decimales)      │
 │   nes aprobadas, paga premios,│   └──────────────────────────────────────┘
 │   reparte LYNX, liquida duelos│
 │ · Administración (contraseña  │
 │   + TOTP por wallet)          │
 │ · motor heredado fuera de la  │
 │   cadena (state.ts) ⚠         │
 └──────┬──────────────┬─────────┘
        ▼              ▼
   PostgreSQL       Redis (opcional en local; obligatorio con >1 instancia)
```

## 2. Componentes

### 2.1 Programa de Solana (`cripto/programs/lynx_project`)
- `src/lib.rs` (3.304 líneas, **47 instrucciones**), `state.rs` (cuentas),
  `constants.rs` (comisiones, tramos, plazos), `error.rs`.
- 90 pruebas (unitarias + 20 ficheros de integración con `solana-program-test`).
- Cuentas principales (PDA = dirección derivada que controla el programa):

| Cuenta | Semillas | Función |
|---|---|---|
| `ProtocolConfig` | `config` | admin, tesorería, mint LYNX, depósito de staking, contador de recompensas, pausa, exposición 1v1vP |
| `Multisig` | `multisig`, config | firmantes y umbral (2 de 2) |
| `GovernanceProposal` | `gov_proposal`, multisig, nº | propuestas de gobierno y de resultado de mercado |
| `Market` / `MarketVault` | `market`, id / `vault`, market | mercado y su depósito en SOL |
| `lynx_vault` | `lynx_vault`, market | depósito en LYNX de un mercado LYNX |
| `UserPosition` | `position`, market, dueño, resultado | apuesta de un usuario a un resultado |
| `PredictionOrder` + escrow | `pred_order`… | órdenes límite contra el bote |
| `SpotOrder` + escrow | `spot_order`, dueño, id | libro LYNX/SOL con contraparte real |
| `Duel` / `DuelVault` | `duel`, market, creador, id | duelos 1v1 y 1v1vP |
| `StakePosition` / `RewardsVault` | `stake`, dueño / `rewards_vault` | staking y recompensas en SOL |
| `CirculatingSupplyTwap` | `supply_twap`, config | media de 24 h del LYNX circulante |
| `DaoProposal` / `DaoVote` | `dao_proposal`, id / `dao_vote`… | DAO consultiva |
| `initial_sale_lynx` | `initial_sale_lynx` | cuenta del 60 % de emisión («libro») |

### 2.2 Servidor (`backend/`, 9.548 líneas TypeScript)
- `server.ts` (3.166): rutas HTTP, autenticación, Socket.IO, motor heredado.
- `chain.ts` (1.646): indexador (lectura por WebSocket + instantánea + conciliación
  periódica) y automatismo (keeper) con su propia clave (`KEEPER_KEYPAIR_BS58`).
- `adminRoutes.ts`: desbloqueo de Administración (contraseña bcrypt + TOTP por
  wallet, bloqueo 15 min tras 5 fallos).
- `state.ts` (1.987) + `persistence.ts`: estado en memoria persistido en
  PostgreSQL con Prisma. Contiene el **motor de dinero heredado** (saldo interno,
  compras, órdenes, duelos, staking y votos fuera de la cadena).
- `auth.ts`: JWT HS256 (acceso 15 min, renovación 7 días, cookie HttpOnly).
- `creditApprovals.ts`: créditos manuales de saldo con doble aprobación.

### 2.3 Web (`frontend/`, 12.814 líneas)
- React 19, Vite 6, Tailwind 4, `@solana/wallet-adapter` (Phantom, Solflare),
  i18next (ES/EN), Socket.IO, Sentry, Recharts.
- `lib/lynxProgram.ts` (1.311): construye a mano cada instrucción del programa
  (discriminador + argumentos + cuentas en el orden exacto).
- `hooks/useProgram.ts` (999): decide la vía. Si el mercado tiene
  `onChainMarket`, firma en la cadena; si no, usa la ruta heredada del servidor.
- Vistas: mercados, detalle (rápido / libro / duelos), duelos, cartera, DAO,
  libro LYNX/SOL, Administración, documentación.
- `server.ts` propio (Express) para servir la web y firmar URLs de MoonPay.

### 2.4 Infraestructura
- `docker-compose.yml`: postgres, redis, migrate, backend, frontend, nginx,
  certbot; contenedores de solo lectura, sin privilegios, secretos por fichero.
- `nginx/nginx.conf`: TLS, HSTS, CSP, limitación de peticiones.
- CI (`.github/workflows/ci.yml`): backend (audit, lint, tsc, build, test),
  frontend (igual), cripto (check, clippy sin avisos, build-sbf, test), docker.
- Local: `arrancar-lynx.bat` (Windows) arranca servidor + web; PostgreSQL local
  en Windows; cadena de herramientas Rust/Solana solo en WSL `Ubuntu-Z`.

## 3. Flujos principales

### 3.1 Apostar en un mercado (modelo de bote común, «parimutuel»)
1. La web lee el mercado indexado y construye `buy_position_sol` con un precio
   máximo (protección de deslizamiento).
2. El usuario firma con Phantom; el SOL va al `MarketVault` del mercado.
3. Precio implícito de un lado = lo apostado a ese lado / bote total.
4. **No se pueden vender posiciones antes de la resolución.** Las órdenes
   límite solo «compran cuando el precio baje de X».

### 3.2 Cierre y resolución
1. Al pasar `cutoff_ts`, el keeper llama a `cut_off_market`.
2. En Administración, la wallet A propone (`propose_action` con
   `ResolveMarketAdmin`). La wallet B confirma: `approve_action` +
   `execute_resolve_market_admin` en una sola transacción → el mercado queda
   resuelto, 5 % al depósito de recompensas (si hay stakers), 5 % a tesorería.
   La B también puede rechazar (`cancel_proposal`).
3. Antes de firmar, la web verifica la propuesta leyendo la cadena directamente.

### 3.3 Pagos automáticos
El keeper, para cada mercado resuelto: `claim_market_sol` / `claim_market_lynx`
a cada ganador (el destino lo fija el programa), `mint_lynx_distribution` a cada
participante, `sweep_unclaimed_market_*` si no hubo ganadores, y liquida duelos.

### 3.4 Duelos
- **1v1** (solo mercados binarios): creador y rival ponen la misma cantidad; el
  ganador se lleva el 90 %. Si nadie acepta antes del cierre, el keeper
  devuelve el SOL (`expire_duel`).
- **1v1vP** (solo mercados ternarios): el protocolo ocupa el tercer resultado.
  Si gana un usuario: 90 % del bote + LYNX minteado. Si gana el protocolo:
  50 % stakers / 50 % tesorería. **Ver LYNX-001.**

### 3.5 Staking y DAO
`stake_lynx` / `unstake_lynx` / `claim_staking_rewards` con contador acumulado
por token. DAO: propuestas solo del admin, voto ponderado por LYNX en staking
(el staking debe ser anterior a la propuesta), resultado consultivo (no ejecuta
nada en la cadena).

### 3.6 Login
- Wallet: firma de un mensaje (Ed25519) → JWT. Una sola firma por inicio.
- Correo + contraseña: cuenta con «wallet gestionada» ficticia `MAGIC:<hex>`,
  que **no puede firmar en la cadena** (ver pregunta P-5).

## 4. Puntos críticos de comunicación

| Punto | Riesgo | Mitigación actual |
|---|---|---|
| Web ↔ nodo RPC público | Cortes y límites (429) | Mensajes claros; falta nodo de pago |
| Servidor ↔ nodo RPC | El indexador se queda atrás | WebSocket + conciliación periódica + espera progresiva |
| Keeper | Sin SOL, o reintentos infinitos | Aviso < 0,5 SOL, espera hasta 30 min |
| Orden de cuentas web ↔ programa | Un cambio en `lib.rs` rompe la web | Pruebas de diseño de bytes en la web y el servidor |
| Estado en memoria del servidor | No escala a varias instancias | Una sola instancia obligatoria (fallo cerrado) |
