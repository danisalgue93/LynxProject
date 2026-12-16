# Estado real del desarrollo — LynxProject

> **Actualización 2026-12-15:** tras corregir LYNX-001 … 008 (ver
> [CHANGELOG.md](CHANGELOG.md)), las filas afectadas llevan su estado nuevo.
> Pruebas automáticas: programa 106, servidor 66, web 94, todas correctas.
> Los cambios están en local, **sin commit**.

Revisión del **2026-11-03** sobre el commit `d95da3c` (rama `master`, igual que
`origin/master`). Cambios locales sin subir: `cripto/Cargo.lock` y
`cripto/programs/lynx_project/Cargo.toml` aparecen modificados, pero **solo por
saltos de línea** (sin cambios de contenido).

Clasificación:
**TERMINADO Y VERIFICADO** · **IMPLEMENTADO, NO PROBADO A MANO** ·
**PARCIAL** · **INCOMPLETO** · **CON ERRORES** · **PENDIENTE**.

«Verificado» exige evidencia: prueba ejecutada, prueba manual registrada o
inspección del código documentada. Que exista código no basta.

## 1. Evidencias ejecutadas en esta sesión

| Comprobación | Resultado |
|---|---|
| Pruebas del servidor (`vitest`) | **102 / 102 correctas** (11 ficheros) |
| Pruebas de la web (`vitest`) | **96 / 96 correctas** (18 ficheros) |
| Tipos del servidor (`tsc --noEmit`) | Sin errores |
| Tipos de la web (`tsc --noEmit`) | Sin errores |
| Lint del servidor | 0 errores, 138 avisos (`any`) |
| Lint de la web | Sin problemas |
| Pruebas del programa (90, Rust) | **No ejecutadas en esta sesión** (≈40 min en WSL `Ubuntu-Z`). Última ejecución conocida: 2026-09-30, todas correctas (89 entonces). |
| Revisión línea a línea del programa | Hecha (3.304 líneas) → 2 fallos nuevos (LYNX-001, LYNX-002) |
| Secretos en Git | Ningún `.env` real versionado; claves privadas no aparecen en ficheros versionados |

## 2. Programa de Solana

| Función | Estado | Evidencia / comentario |
|---|---|---|
| Inicialización, configuración, TWAP de suministro | TERMINADO Y VERIFICADO | Pruebas `test_initialize`, `sc01_mint_ratio_twap`; desplegado en devnet |
| Gobierno 2 de 2 (proponer, aprobar, rechazar, ejecutar) | TERMINADO Y VERIFICADO | `multisig_governance`, `governance_actions`, `two_signature_resolution`; usado en devnet |
| Crear mercado (oráculo = firma múltiple, ambas wallets) | TERMINADO Y VERIFICADO | Pruebas + devnet (2026-09-30) |
| Comprar posición en SOL con protección de deslizamiento | TERMINADO Y VERIFICADO | Pruebas + devnet |
| Comprar en mercados LYNX (quema 15 %) | IMPLEMENTADO, NO PROBADO A MANO | Pruebas `lynx_buy`, `lynx_paths`; no consta prueba manual en devnet |
| Órdenes límite de predicción (SOL y LYNX) | IMPLEMENTADO, NO PROBADO A MANO | Pruebas; ejecución por keeper |
| Resolución 2 de 2 al instante | TERMINADO Y VERIFICADO | Pruebas + «Smoke: BTC > 100k?» resuelto y pagado en devnet |
| Cobro de premios SOL (automático y manual) | TERMINADO Y VERIFICADO | Pruebas + devnet |
| Cobro de premios LYNX | IMPLEMENTADO, NO PROBADO A MANO | Pruebas |
| Barrido sin ganadores y de restos | IMPLEMENTADO, NO PROBADO A MANO | Pruebas |
| Reparto de LYNX emitido (30/60/10) | TERMINADO Y VERIFICADO | Prueba `mint_distribution` (corrigió BUG-4) + devnet |
| Staking: depositar, retirar, cobrar | IMPLEMENTADO, NO PROBADO A MANO | 5 pruebas `staking_integration`; no consta prueba manual completa |
| Recompensas de staking desde mercados | IMPLEMENTADO, NO PROBADO A MANO | Inspección correcta |
| Duelo 1v1: crear, aceptar, cancelar, caducar | TERMINADO Y VERIFICADO | Pruebas + devnet (septiembre) |
| Duelo 1v1: liquidación | IMPLEMENTADO, NO PROBADO A MANO | LYNX-002 corregido (2026-12-15) con prueba |
| Duelo 1v1vP: liquidación | IMPLEMENTADO, NO PROBADO A MANO | LYNX-001 corregido (2026-12-15): gana creador, rival o protocolo, con pruebas |
| Libro LYNX/SOL (poner, cruzar, cancelar) | IMPLEMENTADO, NO PROBADO A MANO | 9 pruebas; LYNX-006 corregido |
| DAO (crear, votar, finalizar) | IMPLEMENTADO, NO PROBADO A MANO | Pruebas; en devnet el voto falló en septiembre y se corrigió en la web |
| Pausa de emergencia | IMPLEMENTADO, NO PROBADO A MANO | LYNX-007 corregido: también detiene la emisión |
| Límites de exposición (nuevo) | IMPLEMENTADO, NO PROBADO A MANO | 7 pruebas propias + comprobaciones en el ciclo completo |
| Cierre de cuentas para recuperar alquiler | PENDIENTE (aceptado) | L-5, aplazado |

## 3. Servidor

| Función | Estado | Evidencia / comentario |
|---|---|---|
| Registro / login con correo | RETIRADO (2026-12-15) | Decisión: solo wallet. El correo queda solo para avisos a los operadores |
| Login con wallet (1 firma) | TERMINADO Y VERIFICADO | Pruebas + uso manual (septiembre) |
| Sesiones JWT + renovación + cierre | TERMINADO Y VERIFICADO | Pruebas |
| Limitación de peticiones | TERMINADO Y VERIFICADO | Pruebas |
| Indexador de la cadena | TERMINADO Y VERIFICADO | Uso manual en devnet |
| Automatismo (keeper): cierre, resolución, pagos, LYNX, devoluciones | IMPLEMENTADO, NO PROBADO A MANO | 1v1vP corregido; aplica cambios de límites aprobados; aviso por correo de saldo bajo |
| Administración (contraseña + TOTP por wallet) | TERMINADO Y VERIFICADO | Pruebas + uso manual (2026-09-30) |
| WebSocket con salas por wallet | TERMINADO Y VERIFICADO | `socket.test.ts` |
| Motor heredado fuera de la cadena (saldo interno, compras, duelos, staking, votos) | RETIRADO (2026-12-15) | LYNX-003 fases 1 y 2: rutas, código y tablas (migración `20261215000000`) |
| Depósitos / retiradas | RETIRADO (2026-12-15) | El dinero entra y sale directamente de la wallet del usuario |
| Notificaciones | IMPLEMENTADO, NO PROBADO A MANO | Pruebas |
| Gráficos de precio | SIN DATOS (2026-12-15) | Antes inventaba velas (LYNX-011); ahora vacíos hasta indexar las operaciones de la cadena (PM-20) |
| Migraciones de base de datos | TERMINADO Y VERIFICADO (2026-12-15) | Las 14 se aplican desde cero e igualan el esquema (LYNX-009); comprobado también en CI |
| Escalado a varias instancias | PENDIENTE (por diseño) | Exige una sola instancia |

## 4. Web

| Función | Estado | Evidencia / comentario |
|---|---|---|
| Navegación, páginas, idiomas ES/EN | TERMINADO Y VERIFICADO | Pruebas + uso manual |
| Conexión de wallet (Phantom / Solflare) | TERMINADO Y VERIFICADO | Uso manual |
| Mercados: lista, detalle, compra rápida, órdenes límite | PARCIAL | Compra rápida verificada; órdenes límite no consta prueba manual |
| Crear mercado (admins) | TERMINADO Y VERIFICADO | Uso manual (2026-09-30) |
| Duelos: crear, aceptar, cancelar, filtro «Completados» | TERMINADO Y VERIFICADO (salvo liquidación) | Uso manual |
| Cartera: posiciones, cobros, staking | IMPLEMENTADO, NO PROBADO A MANO | Saldos leídos de la cadena; sin Depositar/Retirar |
| DAO | IMPLEMENTADO, NO PROBADO A MANO | Corregido en septiembre; sin confirmación posterior |
| Libro LYNX/SOL | IMPLEMENTADO, NO PROBADO A MANO | — |
| Administración | TERMINADO Y VERIFICADO | Uso manual + verificación en cadena antes de firmar |
| Mensajes de error en español | TERMINADO Y VERIFICADO | Pruebas |
| Diseño adaptable a móvil | PENDIENTE de verificación | Sin evidencia registrada |
| Accesibilidad | PARCIAL | Reglas `jsx-a11y` activas; sin auditoría completa |
| Cuentas por correo operando en la cadena | DESCARTADO (2026-12-14) | Solo wallet + MoonPay |

## 5. Infraestructura y operación

| Elemento | Estado |
|---|---|
| Despliegue en devnet | TERMINADO Y VERIFICADO (último: 2026-12-15, SBPF v3, binario comprobado byte a byte) |
| Arranque local (`arrancar-lynx.bat`) | TERMINADO Y VERIFICADO (2026-10-02) |
| `scripts/dev_stack.sh` | CORREGIDO (LYNX-005) |
| Docker Compose de producción | CORREGIDO (LYNX-004, 012, 013) y PROBADO en local de principio a fin (2026-12-16); falta un servidor real |
| CI de GitHub | IMPLEMENTADO; resultado del último envío no comprobado |
| Nodo RPC de pago | PENDIENTE 👤 (la web ya lo admite en su CSP, LYNX-010) |
| Copias de seguridad / restauración / marcha atrás | PARCIAL: copia y restauración ensayadas en local (2026-12-15, filas idénticas) y dentro de Docker con los pasos del RUNBOOK (2026-12-16); faltan copias periódicas y ensayo en el servidor real |
| Monitorización y alertas (Sentry, correo) | PARCIAL (código listo, cuentas sin configurar) |
| Autoridad de actualización del programa | PENDIENTE (una sola clave, que además es la tesorería en devnet) |
| Auditoría externa | NO SE HARÁ (riesgo asumido por el propietario, 2026-12-14) |

## 6. Resumen

El producto está **funcionalmente muy avanzado** y bien probado de forma
automática, pero **no está terminado**. A 2026-12-15 los fallos conocidos están
corregidos (también LYNX-009 a 011, encontrados ese día), el motor interno de
saldos está borrado y el programa nuevo está en devnet; falta probarlo todo a
mano en devnet y toda la parte de operación para producción (alojamiento, RPC
de pago, 2 de 3, copias periódicas, monitorización).
