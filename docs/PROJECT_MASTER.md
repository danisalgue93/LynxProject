# LynxProject — Documento maestro

Última verificación contra el código: **2026-11-03** (commit `d95da3c`).

## 1. Qué es

**LYNX Market**: plataforma de mercados de predicción sobre Solana, inspirada en
Polymarket pero con economía propia:

- **Mercados de predicción** binarios (Sí/No) y ternarios (Sí/No/Empate), en
  SOL o en LYNX. Funcionan con **bote común** (parimutuel): los ganadores se
  reparten el 90 % del bote en proporción a lo apostado. No es un libro de
  órdenes de acciones como Polymarket: no se puede vender una posición antes de
  que el mercado se resuelva.
- **Duelos**: 1v1 entre dos usuarios y 1v1vP (dos usuarios + el protocolo).
- **Token LYNX**: se emite según el SOL apostado, con tramos decrecientes; se
  reparte 30 % participantes / 60 % libro / 10 % tesorería.
- **Staking de LYNX**: recibe el 5 % de las comisiones en SOL.
- **Libro de órdenes LYNX/SOL** en la cadena, sin comisión.
- **DAO consultiva** con voto ponderado por staking.
- **Administración**: las dos wallets de la firma múltiple resuelven los
  mercados (una propone, la otra confirma) desde la propia web.

Modelo de negocio (palabras del propietario): «el protocolo solo cobra el 10 %
de los eventos y mintea LYNX».

## 2. Tecnologías

| Capa | Tecnología |
|---|---|
| Programa | Rust 1.97.1, Anchor 1.2.2 (`solana-v4`), SPL Token, `solana-program-test` 4.3.2; binario SBPF v3 (desde 2026-12-15) |
| Servidor | Node.js (22 en local, 20 en Docker), Express 4, Socket.IO 4, Prisma 6 + PostgreSQL, Redis (ioredis), Zod, JWT, bcryptjs, Resend, Sentry, Helmet |
| Web | React 19, Vite 6, Tailwind 4, Solana wallet-adapter, web3.js 1.98, i18next, Recharts, motion, Sentry |
| Infra | Docker Compose, nginx, Let's Encrypt, GitHub Actions |
| Red | Solana devnet (programa `CiKuW8r71WnTLkGAKvFyYhtV2UhuJ4j8swDPDc8PEXvu`) |

Arquitectura detallada: [ARCHITECTURE.md](ARCHITECTURE.md).

## 3. Mapa de documentación y su estado

Clasificación: **Actualizada** · **Parcial** · **Desactualizada** ·
**Contradictoria** · **Histórica** (correcta en su fecha, no describe el presente).

| Documento | Estado | Notas |
|---|---|---|
| `WHITEPAPER.md` | **Actualizada**, con 3 divergencias | Fuente de verdad de la economía. Divergencias con el código: el protocolo mintea en vez de usar tesorería → libro → minteo al perder un 1v1vP; en mercados LYNX el 10 % va entero a tesorería (no 5/5); no hay límites por usuario/mercado/TVL. |
| `LAUNCH_DECISIONS.md` | **Parcial** | Decisiones válidas; el estado «fase 5 pendiente» y el panel aparte ya no son ciertos. Resumen al día en [DECISIONS.md](DECISIONS.md). |
| `README.md` | **Parcial** | Dice React 18 y Anchor 0.30.1 (son 19 y 0.31.1); variables `TREASURY_SECRET_KEY` / `MANAGED_WALLET_SEED` del modelo custodiado. |
| `PRODUCTION_READINESS.md` (raíz) | **Desactualizada** | Del 2026-07-17; menciona `ADMIN_KEYPAIR_BS58` (eliminada) y 48 pruebas. Sustituida por [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md). |
| `DEPLOYMENT.md` | **Contradictoria** | Recomienda escalar a 3 instancias del servidor; el código exige una sola. Pide Magic/MoonPay como obligatorios. |
| `RUNBOOK.md` | **Parcial** | §4 describe oráculo + panel + espera de 1 h (ya no aplica); el resto es válido. Ningún procedimiento ensayado. |
| `SECURITY.md` | **Parcial** | Lista de comprobación genérica; buena base. |
| `SECURITY_AUDIT.md` | **Histórica** (2026-07-18) | Hallazgos corregidos. Auditoría actual: [SECURITY_AUDIT.md](SECURITY_AUDIT.md). |
| `AUDIT_REPORT.md`, `EXTERNAL_AUDIT_2026-07-20.md`, `AUDIT_FULL_2026-07-20.md` | **Históricas** | Correctas en su fecha. |
| `DEVNET.md` | **Parcial** | Direcciones válidas; el aviso «el admin es el deployer» ya no es cierto (lo corrige el propio texto). |
| `API.md` | **Desactualizada** (2026-07-10) | Anterior a la migración a la cadena; faltan rutas `/api/onchain/*` y `/admin/*`. |
| `INTEGRATIONS.md` | **Desactualizada** | Magic Link / MoonPay; no está claro que sigan en uso (pregunta P-5). |
| `cripto/README.md` | **Contradictoria** | Dice que duelos, staking y DAO siguen custodiados por el servidor (ya están en la cadena), ventana de disputa de 24 h (es 0) y comisión de duelo del 1 % (es 10 %). |
| `cripto/CRYPTO_GUIDE.md`, `cripto/README_DEPLOY.md` | **Desactualizadas** | Hablan de Anchor 0.30.1 y del problema del IDL ya resuelto. |
| `backend/README.md`, `frontend/README.md`, `frontend/TOAST_SYSTEM_README.md` | **Desactualizadas / parciales** | De mayo–junio. |

**Funcionalidades implementadas que no están documentadas:** filtro de duelos
«Completados», devolución automática de duelos no aceptados (`expire_duel`),
`reiniciar-pruebas` y lista de cuentas ignoradas, aviso de saldo bajo del
keeper, `arrancar-lynx.bat`, la verificación en la cadena antes de firmar en
Administración, la cuenta `initial_sale_lynx`.

**Propuesta (pendiente de tu aprobación):** no he modificado ningún documento
antiguo. Propongo añadir al principio de cada documento desactualizado una nota
«Histórico / ver docs/…» en vez de reescribirlos, para no perder información.

## 4. Documentos de `docs/`

| Documento | Para qué |
|---|---|
| [SESSION_CONTEXT.md](SESSION_CONTEXT.md) | **Empieza aquí** en cada sesión nueva |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Cómo encaja todo |
| [DEVELOPMENT_STATUS.md](DEVELOPMENT_STATUS.md) | Estado real de cada módulo, con evidencias |
| [BUG_TRACKER.md](BUG_TRACKER.md) | Errores, causas y soluciones |
| [SECURITY_AUDIT.md](SECURITY_AUDIT.md) | Auditoría de seguridad vigente |
| [MANUAL_TESTING.md](MANUAL_TESTING.md) | Plan de pruebas manuales |
| [PRODUCTION_READINESS.md](PRODUCTION_READINESS.md) | Requisitos y estado para producción |
| [IMPROVEMENT_PROPOSALS.md](IMPROVEMENT_PROPOSALS.md) | Propuestas de mejora |
| [DECISIONS.md](DECISIONS.md) | Decisiones confirmadas y su motivo |
| [CHANGELOG.md](CHANGELOG.md) | Historial de cambios |
