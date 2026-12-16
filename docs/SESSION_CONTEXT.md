# Contexto de sesión — LynxProject

> **Léelo primero** al empezar una sesión nueva (también desde otra cuenta).
> Actualízalo al final de cada sesión. No contiene secretos.

## Cómo trabajar con el propietario
- **Siempre en castellano (España), sin palabras en inglés.** No entiende
  inglés. Si un término técnico no tiene traducción, explícalo al lado.
- Comandos para él: **PowerShell de Windows**, no Git Bash.
- Las decisiones de producto, economía, despliegues y cambios en el programa
  de Solana son suyas: pregunta antes. Inspección, documentación y correcciones
  pequeñas y verificables se pueden hacer en autonomía.
- Agrupa las preguntas y házselas poco a poco.

## Dónde está todo
- Proyecto: `Z:\LynxProject` (antes en `C:\Users\danisalgue\Desktop\LynxProject`).
- Repositorio: `github.com/danisalgue93/LynxProject`, rama `master`.
- Conversación anterior completa (julio–octubre 2026):
  `C:\Users\danisalgue\.claude\projects\C--Users-danisalgue-Desktop-LynxProject\`.
- Herramientas Rust/Solana: solo en WSL **`Ubuntu-Z`** (usuario `dani`), copia
  de trabajo `~/qbase/cripto`. Desde el 2026-12-15:
  - Programa con **Anchor 1.2.2** (`solana-v4`), Rust **1.97.1**
    (`cripto/rust-toolchain.toml`), pruebas con `solana-program-test` **4.3.2**.
  - Compilar: `cargo build-sbf --tools-version v1.58 --arch v3` (devnet solo
    acepta **SBPF v3**, regla SIMD-0500).
  - Probar: `SBF_OUT_DIR=target/deploy cargo test -p lynx_project`.
  - Desplegar: CLI **Agave 4.5.0** en `~/qbase/agave-4.5.0/solana-release/bin`
    (la 3.1.14 instalada no lee binarios v3).
  - Scripts en `Z:\Ubuntu\`: `lynx_full.sh` (clippy + compilación + 106
    pruebas, con fichero LF), `lynx_deploy.sh <sha256>` (despliega y verifica),
    `lynx_some.sh <pruebas>`. Copian con `rsync --checksum` (con `-a` cargo
    no recompilaba ficheros cambiados).
  - Llamar desde Git Bash con `MSYS_NO_PATHCONV=1 wsl.exe -d Ubuntu-Z -u dani --
    bash -lc "bash /mnt/z/Ubuntu/<script>"`.
- Arranque local: `arrancar-lynx.bat` (PostgreSQL de Windows + servidor :4000 +
  web :3000).

## Devnet (direcciones públicas)
- Programa `CiKuW8r71WnTLkGAKvFyYhtV2UhuJ4j8swDPDc8PEXvu`; autoridad de
  actualización y tesorería: `GYMUuhZ4…` (desplegador, en WSL).
- Admin `9Jga2n3B…`; firma múltiple 2 de 2: `9Jga…` + `CeN6PcUB…`.
- Keeper `8XGuk73D…` (clave en `backend/.env`).
- Más detalle: `DEVNET.md` y la memoria de la sesión anterior.

## Estado actual (2026-12-16)
- Todos los fallos LYNX-001 … 013 corregidos (LYNX-013: despliegue completo con
  Docker probado en local el 2026-12-16), con pruebas: programa 106,
  servidor 58, web 94 (todas correctas). **Programa actualizado en devnet** el
  2026-12-15 (bloque 533.376.880; sha256 `a4518b68…` verificado en la cadena).
  Todo guardado en Git y subido a GitHub (master, 2026-12-16). En GitHub pasan
  programa, servidor y web; las imágenes Docker se corrigieron (LYNX-012).
- LYNX-003 terminado: rutas, lógica interna (`state.ts` queda como registro de
  mercados, notificaciones e historial) y 10 tablas (migración
  `20261215000000_remove_legacy_engine`, **no aplicada en la base local**:
  esa base se creó con `db push`, no tiene historial de migraciones; en local
  no hace falta). Copia de la base local antes de tocar nada:
  `Z:\LynxProject\backups\` (fuera de Git).
- Migraciones verificadas desde cero (LYNX-009) y CSP corregida para que la web
  pueda hablar con el nodo de Solana en producción y con Helius (LYNX-010).
- Programa nuevo: límites de exposición (`RiskLimits`), emisión 10/60/10.
  **En devnet hay que crear los límites una vez** con la wallet admin `9Jga…`
  desde Administración → «Límites»; hasta entonces nadie puede apostar.
- Producto **no apto para dinero real** todavía (ver PRODUCTION_READINESS.md).

## Trabajo de esta sesión
- Recuperado el contexto (documentación, Git, conversación anterior).
- Auditoría completa del programa y revisión del servidor y la web.
- Creados los 11 documentos de `docs/`. **Ningún cambio de código.**

## Errores pendientes (ver BUG_TRACKER.md)
- LYNX-003 fase 2: borrar el motor interno de saldos y sus tablas.
- PM-19: en mercados LYNX el 10 % va entero a tesorería (el whitepaper dice 5/5).

## Riesgos económicos (ver SECURITY_AUDIT.md §2)
- E-1 resuelto (usuarios 10 %). E-2 y E-4 aceptados por el propietario.

## Decisiones tomadas el 2026-12-14 (detalle en DECISIONS.md)
- Corregir **todos** los fallos nuevos (LYNX-001 … 007).
- Emisión de LYNX: usuarios **10 %** (antes 30 %); el 20 % restante no se emite.
- 1v1vP: sin cambios en el LYNX que aporta el protocolo; si pierde, **mintea**.
- Duelo donde ninguno acierta → gana el protocolo (50/50). Mercado sin
  ganadores → **tesorería** (como ahora).
- Quitar el saldo interno custodiado (ya decidido en julio).
- **Solo login con wallet** + MoonPay; fuera el registro con correo.
- Automatismo pagado por la tesorería, con **aviso por correo** < 0,5 SOL.
- 60 % del LYNX del libro: se vende **a mano** desde la tesorería (1 SOL la primera).
- Nodo **Helius**; firma múltiple **2 de 3**; límites con las **cifras completas**.
- Auditoría: **no** se encarga una externa independiente (riesgo asumido). El
  PDF «Deevoro» es de otro proyecto.

## Preguntas abiertas al propietario
- PM-19: en los mercados en LYNX, el 10 % de comisión va hoy entero a
  tesorería (el whitepaper reparte con stakers). Decisión de economía pendiente.
- Fuentes tipográficas: servirlas desde la propia web (recomendado, RGPD) o
  quitarlas. Hoy no cargan (letra de reserva).
- Pendiente: borrar `Descargas\LynxProject-fixes-ready-with-keys.zip` (mayo,
  contiene ficheros de configuración con claves).
- El PDF «Deevoro» de Descargas es de otro proyecto: no aplica.

## Siguiente tarea recomendada
0. Hecho (2026-12-15): actualización en devnet. Devnet exige SBPF v3
   (SIMD-0500, activa desde el bloque 528.768.000); se migró a Anchor 1.2.2 +
   `solana-program-test` 4.3.2 + Rust 1.97.1 + platform-tools v1.58 y se
   desplegó con la CLI 4.5.0. Cambios de código por Anchor 1.0: `CpiContext::new`
   recibe la dirección del programa (`.key()`), `solana-program-test` necesita la
   opción `agave-unstable-api`. Anchor 1.0 rechaza por defecto la misma cuenta
   modificable dos veces: `InitializeProtocol` fallaría si admin = tesorería
   (en producción serán distintas).
1. El propietario crea los límites en devnet (Administración → Límites, con 9Jga).
2. Reiniciar servidor y web (`arrancar-lynx.bat`) y hacer las pruebas manuales
   (`MANUAL_TESTING.md`, versión 2).
3. Subir a GitHub cuando lo autorice.
4. Crear la cuenta de Helius y poner su clave en `backend/.env` y `frontend/.env`.
5. Fase 2 de LYNX-003 y propuestas pendientes (PM-07 2 de 3, PM-09, PM-12…).

## Historial de sesiones
| Fecha | Resumen |
|---|---|
| 2026-07-15 → 2026-10-02 | Sesión larga anterior (otra ubicación): auditorías, migración a la cadena, devnet, Administración en la web. |
| 2026-11-03 | Recuperación de contexto, auditoría, documentación `docs/`. Sin cambios de código. |
| 2026-12-14 → 15 | 12 decisiones de producto; corregidos LYNX-001…008; límites; solo wallet; sin saldo interno; whitepaper; actualización del programa en devnet (Anchor 1.2.2, SBPF v3). Después: fase 2 de LYNX-003, ensayo de copia/restauración, LYNX-009 (migraciones), LYNX-010 (CSP), LYNX-011 (gráficos inventados), revisión en móvil de la portada. |
