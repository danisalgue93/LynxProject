# Registro de errores — LynxProject

Errores detectados, causa raíz, archivos implicados y estado. Los errores
históricos (julio–septiembre de 2026) están documentados con detalle en
`SECURITY_AUDIT.md`, `AUDIT_REPORT.md`, `EXTERNAL_AUDIT_2026-07-20.md` y
`AUDIT_FULL_2026-07-20.md` (raíz del repositorio); aquí solo se resumen.

Estados: **ABIERTO** · **EN CURSO** · **CORREGIDO (pendiente de desplegar)** ·
**CERRADO** (corregido, probado y desplegado) · **ACEPTADO** (riesgo asumido).

> **Actualización 2026-12-15:** LYNX-001 … LYNX-008 corregidos y con pruebas.
> El programa corregido **ya está en devnet** (bloque 533.376.880); falta
> confirmarlo con las pruebas manuales antes de marcarlos como CERRADOS.
> Ver el estado de cada uno más abajo y el resumen en [CHANGELOG.md](CHANGELOG.md).

---

## Errores abiertos (detectados el 2026-11-03)

### LYNX-001 — Duelo 1v1vP: si gana el segundo usuario o el protocolo, el duelo no se puede liquidar nunca
- **Gravedad:** CRÍTICA (fondos bloqueados).
- **Módulo:** programa de Solana + automatismo (keeper) del servidor.
- **Archivos:** `cripto/programs/lynx_project/src/lib.rs` (instrucción
  `resolve_protocol_duel`, ~línea 1596, y estructura `ResolveProtocolDuel`,
  ~línea 2735); `backend/src/chain.ts` (`settleReadyDuels`, ~línea 1290).
- **Causa raíz:** la cuenta `recipient_lynx_account` exige
  `owner == duel.creator` (restricción de la época en que el 1v1vP era «un
  usuario contra el protocolo»). Desde el rediseño terciario (commit `2dd9d0b`,
  2026-08-31) el ganador puede ser el **rival**, y el código exige además
  `owner == ganador`. Si gana el rival, las dos condiciones son incompatibles.
  Si gana el protocolo, el automatismo envía la cuenta de LYNX del rival y la
  restricción también falla.
- **Consecuencia:** solo se liquida el caso «gana el creador». En los demás, el
  SOL de los dos usuarios queda bloqueado en la cuenta del duelo, la exposición
  del protocolo (`protocol_duel_exposure`) nunca se libera y el automatismo
  reintenta sin fin (con espera creciente).
- **Por qué no lo detectaron las pruebas:** no existe ninguna prueba del caso
  «gana el rival» ni del caso «gana el protocolo» con el automatismo real.
- **Solución propuesta:** en el programa, validar la cuenta de LYNX contra el
  ganador real (o no exigirla cuando gana el protocolo); en el servidor, enviar
  la cuenta correcta en cada caso; añadir pruebas de los tres desenlaces.
  **Requiere volver a desplegar el programa (necesita tu aprobación).**
- **Estado:** CORREGIDO (2026-12-15). Programa: la cuenta de LYNX se comprueba
  contra el ganador real (creador o rival) y no se usa si gana el protocolo.
  Servidor: el automatismo envía la cuenta del ganador, o la cuenta de la
  reserva del libro como relleno si gana el protocolo. Pruebas nuevas:
  `duel_settlement_integration.rs` (gana el creador, gana el rival, gana el
  protocolo, y el premio no puede desviarse). Pendiente: comprobar en devnet si
  quedan duelos atascados de antes; con el programa nuevo el automatismo los
  liquidará solo.

### LYNX-002 — Duelo 1v1: el 5 % para stakers se envía pero nunca se puede cobrar
- **Gravedad:** ALTA (fondos de los stakers bloqueados; no hay robo).
- **Módulo:** programa de Solana.
- **Archivos:** `cripto/programs/lynx_project/src/lib.rs`, estructura
  `ResolveDuelSol` (~línea 2694): la cuenta `config` no está marcada como
  modificable (`mut`).
- **Causa raíz:** `resolve_duel_sol` transfiere el 5 % al depósito de
  recompensas y actualiza el contador `reward_per_token_scaled` en `config`,
  pero Anchor solo guarda los cambios de las cuentas marcadas `mut`. El SOL
  llega al depósito, pero el contador no sube, así que ningún staker puede
  reclamarlo.
- **Consecuencia:** cuando hay LYNX en staking, el 5 % de cada duelo 1v1 queda
  inmovilizado para siempre.
- **Por qué no lo detectaron las pruebas:** la prueba
  `settlement_integration.rs` solo cubre el caso sin stakers (`total_staked = 0`).
- **Solución propuesta:** marcar `config` como `mut` en `ResolveDuelSol` y
  añadir una prueba con stakers. **Requiere volver a desplegar el programa.**
- **Estado:** CORREGIDO (2026-12-15): `config` pasa a `mut`; prueba nueva
  `one_v_one_duel_fee_is_claimable_by_stakers`.

### LYNX-003 — El servidor mantiene un saldo interno custodiado (depósitos y retiradas)
- **Gravedad:** ALTA (riesgo regulatorio y de seguridad; contradice la decisión
  1.3 «nunca custodiar fondos»).
- **Módulo:** servidor + web.
- **Archivos:** `backend/src/server.ts` (`/api/ledger/deposit`,
  `/api/ledger/withdraw`, `/api/admin/credits/*`, rutas heredadas de compra,
  órdenes, duelos, staking y votos fuera de la cadena), `backend/src/state.ts`,
  `frontend/src/components/portfolio/PortfolioView.tsx` (botones Depositar /
  Retirar).
- **Causa raíz:** la migración «todo en la cadena» (fase 5) se completó en la
  web para mercados, duelos, staking y DAO, pero el motor antiguo y sus rutas
  siguen activos como «vía heredada».
- **Consecuencia:** en producción el servidor necesitaría la clave privada de la
  tesorería (`TREASURY_SECRET_KEY`) para pagar retiradas: una cartera caliente
  en un servidor, justo lo que se eliminó del panel de administración.
- **Solución propuesta:** desactivar (y después retirar) el saldo interno y las
  rutas heredadas que mueven dinero. **Es un cambio funcional: necesita tu
  aprobación.**
- **Estado:** CORREGIDO, fase 1 (2026-12-15). Retiradas del servidor las 35
  rutas del saldo interno y del registro con correo (depósitos, retiradas,
  créditos manuales, compras, órdenes, duelos, staking y votos fuera de la
  cadena, registro, contraseñas, vinculación de wallets), el código de la clave
  de tesorería y de las wallets gestionadas. La web lee los saldos de la cadena
  y solo permite entrar con wallet. Prueba nueva que comprueba que esas rutas
  ya no existen (404).
  **Fase 2 HECHA (2026-12-15):** borrado el motor interno de `state.ts`
  (≈2.000 líneas → registro de mercados, notificaciones e historial) y de
  `persistence.ts`; el esquema de Prisma pierde 10 tablas (UserPosition,
  WalletState, Order, Trade, Duel, Proposal, ProposalVote, LedgerEntry, Candle,
  Treasury) con la migración `20261215000000_remove_legacy_engine` (borra
  datos: copia previa obligatoria; Docker la hace solo). También fuera las
  cifras económicas desfasadas de `economy.ts` (decían 30 % en vez de 10 %).
  Pruebas: quitadas las 11 del motor borrado; nuevas
  `persistence-tables.test.ts` (solo se tocan las 4 tablas que quedan) y la de
  los gráficos. Ensayada sobre una copia restaurada de la base local; **en la
  base local no se ha aplicado** (no hace falta: las tablas viejas no molestan).

### LYNX-004 — `docker-compose.yml` no pasa al servidor la clave del automatismo ni las credenciales de Administración
- **Gravedad:** ALTA para producción (no afecta a local).
- **Archivos:** `docker-compose.yml` (servicio `backend`).
- **Causa raíz:** el servicio solo recibe las variables enumeradas; faltan
  `KEEPER_KEYPAIR_BS58` y las `ADMIN_PASSWORD_HASH_<wallet>` /
  `ADMIN_TOTP_SECRET_<wallet>` que se añadieron en septiembre.
- **Consecuencia:** desplegado con Docker, el automatismo no pagaría nada y la
  pestaña Administración no se podría desbloquear.
- **Estado:** CORREGIDO (2026-12-15). El servidor recibe la clave del
  automatismo como secreto de fichero (`secrets/keeper_keypair`) y las
  credenciales de Administración con `env_file: secrets/admin.env`. Además: los
  secretos `external` (que solo funcionan con Docker Swarm) se sustituyen por
  ficheros; `PROGRAM_ID`, `LYNX_MINT`, `SOLANA_RPC_URL`, `ALERT_EMAILS` pasan a
  ser obligatorios; `validate-env.sh` comprueba los ficheros secretos.
  Validado con `docker compose config`.

### LYNX-005 — `scripts/dev_stack.sh` apunta a la ubicación antigua del proyecto
- **Gravedad:** BAJA.
- **Archivo:** `scripts/dev_stack.sh` (línea 4: ruta del Escritorio).
- **Consecuencia:** el script de arranque por WSL ya no funciona tras mover el
  proyecto a `Z:\LynxProject`. `arrancar-lynx.bat` sí funciona (usa rutas
  relativas).
- **Estado:** CORREGIDO (2026-12-15): la ruta se calcula desde la ubicación
  del propio script.

### LYNX-006 — Cruce de órdenes LYNX/SOL con importe en SOL redondeado a 0
- **Gravedad:** BAJA (no rentable para un atacante).
- **Archivo:** `lib.rs`, `match_spot_orders`.
- **Causa:** con precios muy bajos (< 0,001 SOL por LYNX), un cruce de 1
  micro-LYNX puede valer 0 lamports; el vendedor entrega LYNX por 0. Cuesta más
  la comisión de red que lo que se obtiene.
- **Solución propuesta:** exigir importe en SOL > 0 en cada cruce. Se puede
  incluir en el próximo despliegue del programa.
- **Estado:** CORREGIDO (2026-12-15): un cruce que vale 0 lamports se
  rechaza (`InvalidAmount`); prueba nueva `a_fill_worth_zero_lamports_is_rejected`.

### LYNX-007 — `mint_lynx_distribution` no respeta la pausa de emergencia
- **Gravedad:** BAJA.
- **Archivo:** `lib.rs` (`mint_lynx_distribution`); el comentario de
  `ProtocolConfig.paused` dice que la pausa bloquea el minteo, pero la
  instrucción no lo comprueba.
- **Estado:** CORREGIDO (2026-12-15): con la pausa activa no se emite LYNX
  (la posición queda pendiente y se emite al quitar la pausa); prueba nueva
  `the_emergency_pause_blocks_the_distribution`.

### LYNX-008 — Textos de la web con comisiones de trading antiguas
- **Gravedad:** BAJA.
- **Archivos:** `frontend/src/components/orderbook/OrderBookView.tsx` (0,05 %),
  `frontend/src/components/docs/DocsView.tsx` (0,1 %).
- **Causa:** el trading pasó a ser gratis (31 de agosto) pero quedaron cifras
  antiguas en pantalla.
- **Estado:** CORREGIDO (2026-12-15): 0 %.

### LYNX-009 — Las migraciones de la base de datos no funcionaban desde cero
- **Gravedad:** ALTA para producción (no afecta a local).
- **Cómo se encontró:** ensayo del 2026-12-15 (crear una base vacía y aplicar
  todas las migraciones, como hará Docker en el primer despliegue).
- **Causa raíz:** la base local se creó con `prisma db push` y nunca se probó el
  camino de las migraciones. (1) `20260715010000_use_db_enums` fallaba siempre
  (error 42804: no se puede convertir el valor por omisión de texto al tipo
  enumerado). (2) Las migraciones dejaban `User.role` / `User.authMethod` como
  texto en minúsculas, pero el servidor los trata como tipos `Role` /
  `AuthMethod`: el inicio de sesión con wallet habría fallado. (3) `Currency`
  tenía un valor `USD` que no existe en el esquema.
- **Estado:** CORREGIDO (2026-12-15). Migración 12 corregida (quita y repone el
  valor por omisión; nunca pudo aplicarse en su forma antigua) y nueva
  `20261215000001_align_enums_with_schema` (convierte conservando los datos).
  Comprobado: las 14 migraciones se aplican sobre una base vacía y el resultado
  es **idéntico** al esquema. La integración continua lo comprueba ahora en
  cada cambio (paso «Migrations apply from scratch and match the schema»).

### LYNX-010 — En producción la web no podía conectar con el nodo de Solana
- **Gravedad:** ALTA para producción (en local no se notaba).
- **Archivos:** `nginx/nginx.conf`, `frontend/server.ts`, `docker-compose.yml`.
- **Causa raíz:** dos políticas de seguridad de contenido (CSP) a la vez: la de
  nginx y la del servidor de la web. El navegador aplica las dos, y la de nginx
  solo permitía conexiones a la propia web y por WebSocket: bloqueaba las
  peticiones HTTPS al nodo de Solana (saldos, transacciones) y el logo. Además,
  la del servidor de la web no admitía Helius (el nodo de pago decidido).
- **Estado:** CORREGIDO (2026-12-15). La CSP la pone solo el servidor de la web
  y admite `*.helius-rpc.com` y el nodo configurado en `SOLANA_RPC_URL` (que
  Docker ahora le pasa). Comprobado en local la cabecera resultante. **Falta**
  verlo en un despliegue real con Docker.

### LYNX-011 — Gráficos de precio con datos inventados
- **Gravedad:** MEDIA (información engañosa en pantalla).
- **Archivo:** `backend/src/server.ts` (`/api/chart/klines`), antes `state.ts`.
- **Causa:** sin operaciones registradas en el servidor (desde que todo va por
  la cadena, siempre), el servidor generaba velas ficticias: un precio de LYNX
  que oscilaba solo y, en cada mercado, una «probabilidad» histórica falsa.
- **Estado:** CORREGIDO (2026-12-15): devuelve una lista vacía y la web muestra
  «Todavía no hay operaciones». Prueba nueva en `api.test.ts`. Un gráfico real
  exige indexar las operaciones de la cadena (propuesta PM-20).

### LYNX-012 — Las imágenes Docker no se podían construir
- **Gravedad:** ALTA (sin imágenes no hay despliegue en producción).
- **Archivos:** `backend/Dockerfile`, `frontend/Dockerfile`,
  `backend/package.json`, `docker-compose.yml`, `.github/workflows/ci.yml`.
- **Causa:** no se había visto porque GitHub solo construye las imágenes si el
  programa compila, y no compilaba desde septiembre. Al subir el 2026-12-16
  aparecieron dos fallos:
  1. Dos piezas de ESLint (la herramienta que revisa el estilo del código) en
     versiones que no encajan (`@eslint/js` 10 con `eslint` 9). En local y en las
     pruebas lo tolera el fichero `.npmrc`, pero ese fichero no está dentro de la
     imagen al instalar, así que `npm ci` se negaba a seguir (web y servidor).
  2. La herramienta de Prisma no estaba en la imagen final del servidor (era
     «de desarrollo»). `npx prisma` habría descargado entonces la versión más
     nueva (la 8, en pruebas), que no acepta el esquema del proyecto. Lo usan la
     propia imagen (`prisma generate`) y el servicio `migrate`.
- **Estado:** CORREGIDO (2026-12-16): `--legacy-peer-deps` en los `npm ci` de las
  dos imágenes; `prisma` pasa a dependencia normal (misma versión 6.19.3);
  `npx --no-install` para que nunca descargue otra versión; OpenSSL en la imagen
  (lo necesita Prisma en Alpine). GitHub prueba ahora la imagen sin red y con el
  usuario sin privilegios. Instalación verificada en local; la construcción la
  verifica GitHub. Arreglo de fondo pendiente: alinear las versiones de ESLint.

### LYNX-013 — El despliegue completo con Docker no funcionaba
- **Gravedad:** ALTA para producción (no afecta a las pruebas en devnet).
- **Archivos:** `docker-compose.yml`, `postgres/` (nuevo), `backend/Dockerfile`,
  `frontend/Dockerfile`, `frontend/server.ts`, `frontend/package.json`,
  `backend/src/server.ts`, `backend/src/economy.ts`, `nginx/nginx.conf`,
  `scripts/pre-migration-backup.sh`, `.gitattributes` (nuevo), `RUNBOOK.md`.
- **Causa:** el despliegue con `docker compose` nunca se había probado entero.
  Prueba completa en local el 2026-12-16 (valores de prueba, borrados después);
  cada fallo tapaba al siguiente:
  1. **PostgreSQL no arrancaba nunca** (se reiniciaba en bucle): la imagen no
     trae `openssl` para crear el certificado, la orden estaba partida en
     trozos por el formato YAML, y la configuración de cifrado (SSL) se escribía
     en un fichero que PostgreSQL no lee.
  2. **La migración se paraba:** la copia previa usa `pg_dump`, que no estaba en
     la imagen; y la copia se habría guardado dentro del contenedor (se pierde).
  3. **El script de copia tenía finales de línea de Windows** en este ordenador:
     así no funciona dentro de Docker.
  4. **El servidor se paraba al arrancar:** exigía `TREASURY_WALLET`, que Docker
     no le pasaba y que el servidor ya no usa.
  5. **El servidor parecía caído:** su comprobación de salud llegaba por HTTP
     interno y el servidor la redirigía a la dirección pública HTTPS. Además
     `localhost` en Alpine apunta primero a IPv6 y el servidor escucha en IPv4.
  6. **El servidor de la web no arrancaba:** necesitaba `cors` y `vite`, piezas
     «de desarrollo» que no están en la imagen de producción.
  7. **nginx no atendía ninguna petición:** sin los permisos `SETUID`/`SETGID`
     sus procesos de trabajo morían al empezar; su comprobación de salud
     (`nginx -t`) solo revisaba la configuración y seguía en verde.
  8. **La pestaña «Administración» no habría cargado:** nginx no enviaba
     `/admin/` al servidor (iba a la web, que devuelve la página).
- **Estado:** CORREGIDO (2026-12-16) y **probado en local de principio a fin**:
  todos los contenedores sanos; base de datos con cifrado (3 conexiones, todas
  cifradas); 14 migraciones aplicadas con copia previa en `./backups`; web por
  HTTPS, `/api`, `/admin` (responde el servidor), tiempo real (Socket.IO),
  HTTP → HTTPS y una sola política de seguridad. **Restauración ensayada** con
  los pasos de `RUNBOOK.md` §2: la base vuelve exactamente al estado de la copia.
  Servidor 58/58 y web 94/94. GitHub comprueba ahora también que la web arranca
  y que la imagen de migración trae `pg_dump`.
- **Sin probar:** un servidor real con dominio y certificados de Let's Encrypt
  (la prueba usó un certificado propio en los puertos 8080/8443).

### Pendientes menores vistos el 2026-12-15 (sin corregir)
- Las fuentes tipográficas de Google (Inter, JetBrains Mono, DM Sans) no cargan
  porque la CSP no las permite: la web usa la letra de reserva. Recomendación:
  servirlas desde la propia web (cargarlas desde Google envía la IP de cada
  visitante a Google, delicado con el RGPD). Necesita tu decisión de diseño.
- (Corregido el mismo día) Texto de la portada sin mercados: decía «Conecta tu
  billetera para cargar contratos o desplegar datos iniciales» (restos del modo
  de datos de ejemplo); ahora dice que no hay mercados abiertos y que vuelvas
  pronto.
- (Visto el 2026-12-16, sin efecto hoy) El reenvío `/api` del servidor de la web
  (`frontend/server.ts`) marca las peticiones como HTTP porque no confía en
  nginx (`trust proxy`), y el servidor las redirigiría. Con docker-compose no
  se usa (nginx manda `/api` directo al servidor); solo importaría en un
  despliegue sin nginx.
- (Visto el 2026-12-16) Las versiones de ESLint no encajan (`@eslint/js` 10 con
  `eslint` 9); se tolera con `legacy-peer-deps` (LYNX-012). Conviene alinearlas.

---

## Errores históricos (resumen)

| Periodo | Resumen | Detalle |
|---|---|---|
| 2026-07-15 → 07-18 | C-1 robo del depósito de staking, C-2 saldos de Prisma concatenados, M-1 cuentas del keeper, L-1/L-2 | `SECURITY_AUDIT.md` |
| 2026-07-20 | 7 hallazgos de auditoría externa (ALTA-1/2, MEDIA-1, BAJA-1..4) y ronda propia (A-N1, A-N2, M-N1…) | `EXTERNAL_AUDIT_2026-07-20.md`, `AUDIT_FULL_2026-07-20.md` |
| 2026-07-21 → 07-22 | BUG-1 bloqueos distribuidos, BUG-2 voto con staking relámpago, BUG-3, BUG-4 sobre-emisión de LYNX a tesorería | `AUDIT_FULL_2026-07-20.md` §00-bis |
| 2026-07-22 → 07-26 | Página en blanco por CSP, 429 del nodo público, error 500 en login con wallet, cursores, auditorías de backend/frontend/cripto | historial Git |
| 2026-09-08 → 09-16 | Mercados vencidos visibles, doble firma al entrar, cierres de sesión, «Duel not found», votos y cancelaciones con «Unexpected error», avisos duplicados | commits `96d69cb`…`75882c5` |
| 2026-09-29 → 10-02 | Una sola wallet podía resolver un mercado (corregido: oráculo = firma múltiple), la web se fiaba del servidor para mostrar lo que se firmaba, reintentos infinitos del keeper, aviso de saldo bajo | commits `ab3a52f`…`d95da3c` |
