# Historial de cambios — LynxProject

Reconstruido a partir del historial Git (132 commits, 2026-04-30 → 2026-10-02)
y de la conversación de desarrollo anterior. Lo más reciente, arriba.

## 2026-12-16 — Imágenes Docker (LYNX-012) y revisión del despliegue

- Primera subida a GitHub de todo lo anterior (`bdff22f`). Las pruebas de
  programa, servidor y web pasan en GitHub, también la nueva de migraciones.
- LYNX-012: las imágenes Docker no se construían (versiones de ESLint que no
  encajan y Prisma ausente en la imagen final). Corregido; GitHub prueba ahora
  la imagen del servidor sin red.
- LYNX-013: el despliegue completo con Docker no funcionaba (8 fallos encadenados:
  PostgreSQL no arrancaba, la migración se paraba, el servidor y la web no
  arrancaban, nginx no atendía y `/admin` no llegaba al servidor). Corregido y
  probado en local de principio a fin, con ensayo de restauración de la copia.
  Imagen propia de PostgreSQL (`postgres/`), imagen de migración con `pg_dump`,
  copias en `./backups`, `.gitattributes` para los scripts. GitHub comprueba
  además que la web arranca y que la migración trae `pg_dump`.

## 2026-12-15 (tarde) — Fin del motor interno y preparación de producción

**Servidor** (58 pruebas; eran 66: se quitaron las 11 del motor borrado y hay 3 nuevas):
- LYNX-003 fase 2: borrado el motor interno de saldos (`state.ts` ≈2.000 → 150
  líneas; `persistence.ts` 950 → 440) y sus 10 tablas (migración
  `20261215000000_remove_legacy_engine`). Fuera también las cifras económicas
  desfasadas de `economy.ts` y la propuesta de ejemplo de `prisma/seed.ts`.
- LYNX-011: `/api/chart/klines` ya no inventa velas; devuelve una lista vacía.
- LYNX-009: migración `20260715010000_use_db_enums` corregida y nueva
  `20261215000001_align_enums_with_schema`; las 14 migraciones se aplican desde
  cero e igualan el esquema. La CI lo comprueba en cada cambio.

**Web y despliegue:**
- LYNX-010: una sola política de seguridad (la del servidor de la web), que
  admite Helius y el nodo de `SOLANA_RPC_URL`; nginx ya no añade la suya, que
  bloqueaba el nodo de Solana en producción. Docker pasa `SOLANA_RPC_URL` a la web.
- Texto de la portada sin mercados actualizado.

**Operación:** copia de la base local y ensayo de restauración (filas
idénticas); revisión en móvil (375 px) de la portada: sin desbordes. Nueva
configuración `.claude/launch.json` para arrancar servidor y web desde la app.

## 2026-12-14 → 12-15 — Decisiones de economía y corrección de todos los fallos
Decisiones: ver [DECISIONS.md](DECISIONS.md) (bloques 1–3 del 2026-12-14).

**Programa de Solana** (106 pruebas, `clippy` sin avisos):
- LYNX-001: los duelos 1v1vP se liquidan también si gana el rival o el protocolo.
- LYNX-002: el 5 % de stakers de los duelos 1v1 ya se puede cobrar.
- LYNX-006: un cruce del libro LYNX/SOL que vale 0 lamports se rechaza.
- LYNX-007: la pausa de emergencia también detiene la emisión de LYNX.
- Emisión: usuarios 10 % (antes 30 %), libro 60 %, tesorería 10 %; el 20 %
  restante no se emite.
- Límites de exposición (cuenta `RiskLimits`): por wallet en una posición o
  duelo, por mercado y total en juego. Se crean una vez con la wallet admin
  (`init_risk_limits`) y se cambian con las firmas + 1 h
  (`GovernanceAction::SetRiskLimits` + `execute_set_risk_limits`). Nueva cuenta
  al final de 10 instrucciones (apostar, órdenes límite SOL, duelos,
  resoluciones).
- Pruebas nuevas: `duel_settlement_integration.rs`, `risk_limits_integration.rs`,
  pausa y reparto 10/60/10 en `mint_distribution_integration.rs`, cruce a 0 en
  `spot_orders_integration.rs`.

**Servidor** (66 pruebas):
- Retiradas 35 rutas del saldo interno y del registro con correo, la clave de
  tesorería y las wallets gestionadas (LYNX-003, fase 1). `server.ts` pasa de
  3.166 a ~1.600 líneas. Borrado `creditApprovals.ts`.
- Automatismo: liquidación correcta de 1v1vP, cuenta de límites, aplica solo los
  cambios de límites aprobados, aviso por correo de saldo bajo (`ALERT_EMAILS`).
- Correo: solo avisos a los operadores (no hay correos a usuarios).
- Nuevas lecturas: `/api/onchain/risk-limits`, `/admin/risk-limits`;
  `/api/daostats` y `/api/positions` solo con datos de la cadena.

**Web** (94 pruebas):
- Solo acceso con wallet; fuera registro, contraseña y cuentas gestionadas.
- «Mi cuenta» lee SOL, LYNX y staking de la cadena; fuera depositar/retirar.
- Fuera todas las vías antiguas del servidor; todo se firma en la cadena.
- Panel «Límites» en Administración; opción de la tesorería para vender desde la
  reserva del libro; mensajes en español para los rechazos por límite.
- Emisión mostrada al 10 %; comisiones de trading mostradas al 0 % (LYNX-008).

**Producción y documentación**:
- `docker-compose.yml`: clave del automatismo y credenciales de Administración
  como ficheros secretos; secretos `external` (solo Swarm) sustituidos
  (LYNX-004). `.env.example`, `validate-env.sh` al día.
- `scripts/dev_stack.sh` ya no depende de la carpeta del Escritorio (LYNX-005).
- Whitepaper: PASO 4, 12, 14–16, 18–19 al día y PASOS 20–22 nuevos.

**Actualización en devnet — hecha** (2026-12-15):
- Devnet exige ya el formato SBPF v3 para subir programas (SIMD-0500). Para
  generarlo y probarlo se actualizó la base: Anchor 0.31.1 → **1.2.2**
  (`solana-v4`), `solana-program-test` 2.1 → **4.3.2**, Rust 1.89 → **1.97.1**,
  platform-tools v1.52 → **v1.58**, `spl-token` 7 → `spl-token-interface` 3.
- Cambios de código (sin cambiar la lógica): `CpiContext::new(...)` recibe la
  dirección del programa; transferencias de SOL con
  `anchor_lang::system_program::transfer`; pruebas con
  `anchor_lang::system_program::ID`.
- Prueba nueva: los discriminadores que la web y el servidor llevan escritos a
  mano coinciden con los del programa (protege futuras actualizaciones de Anchor).
  Desaparece `test_id`, que generaba Anchor 0.31 automáticamente.
- 106 pruebas sobre el binario v3; desplegado con la CLI Agave 4.5.0 y
  verificado byte a byte (sha256 `a4518b68…`, 1.066.200 bytes).
- Integración continua: Rust 1.97.1, Solana 3.1.14,
  `cargo build-sbf --tools-version v1.58 --arch v3`.

## 2026-11-03 — Recuperación de contexto y diagnóstico (sesión nueva)
- Proyecto trasladado de `C:\Users\danisalgue\Desktop\LynxProject` a
  `Z:\LynxProject` (≈2026-10-22).
- Creada la carpeta `docs/` con: documento maestro, arquitectura, estado,
  registro de errores, auditoría vigente, plan de pruebas manuales,
  preparación para producción, propuestas, decisiones, este historial y el
  contexto de sesión.
- **Sin cambios en el código.** Documentos antiguos sin modificar.
- Nuevos errores registrados: LYNX-001 … LYNX-007.

## 2026-10-02 — Administración dentro de la web y pagos automáticos (`ab3a52f` → `d95da3c`)
- Programa: resolución con dos firmas al instante, ambas wallets crean
  mercados, oráculo obligatorio = firma múltiple, `expire_duel`, cuenta
  `initial_sale_lynx`, solo fecha de cierre.
- Servidor: Administración con contraseña + TOTP por wallet, keeper que ejecuta
  resoluciones aprobadas, paga, reparte LYNX y devuelve duelos; reintentos con
  espera creciente; aviso de saldo bajo; `reiniciar-pruebas`.
- Web: pestaña «Administración», filtro «Completados», errores en español.
- Se elimina el panel de administración aparte (`cripto/admin-panel`).
- `arrancar-lynx.bat` para arrancar todo en Windows.

## 2026-09-08 → 09-16 — Pruebas manuales y correcciones (`96d69cb` → `75882c5`)
- Mercados y duelos vencidos desaparecen de los listados; keeper cierra y finaliza.
- Una firma por login; sin cierres de sesión por límite de peticiones.
- Duelos de extremo a extremo en la cadena; voto DAO y cancelación arreglados.

## 2026-08-28 → 08-31 — Alineación con el whitepaper (`df712ef` → `2dd9d0b`)
- Emisión 30/60/10, trading gratis, 10 % único en eventos y duelos (5/5),
  1v1vP terciario, protocolo gana → 50/50 stakers/tesorería.

## 2026-07-27 → 07-30 — Indexador en tiempo real (`5a1dd08`)
- WebSocket + instantánea + conciliación periódica para no saturar el nodo.

## 2026-07-20 → 07-26 — Auditorías y migración a la cadena
- Migración de duelos y DAO a la cadena (M-N2); despliegue en devnet.
- Cierre de auditorías externas y propias (BUG-1…4, A-N1/A-N2, H-1…).
- Calidad de la web: sin `any`, accesibilidad, rendimiento.

## 2026-07-15 → 07-19 — Auditoría de producción (inicio de trabajo con Claude)
- Anchor 0.31.1 e IDL; pruebas de integración del programa; ESLint y clippy.
- Corregidos C-1 (robo del staking) y C-2 (saldos de Prisma).
- Decisiones de lanzamiento registradas (`LAUNCH_DECISIONS.md`).

## 2026-04-30 → 2026-07-11 — Desarrollo inicial
- Primera versión de web, servidor, programa y panel; varias iteraciones
  («cambios Onix», «cambios Dani»).
