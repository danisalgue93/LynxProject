# Decisiones confirmadas — LynxProject

Decisiones de producto, economía y técnica tomadas por el propietario del
proyecto, con su fecha y su motivo. Fuente: `LAUNCH_DECISIONS.md` (julio),
`WHITEPAPER.md` y la conversación de desarrollo anterior (julio–octubre de 2026).
Si una decisión cambia, se añade una fila nueva con fecha; no se borra la antigua.

## Modelo de dinero y custodia

| Fecha | Decisión | Motivo | Estado en el código |
|---|---|---|---|
| 2026-07-17 | La cadena (Solana) es la única fuente de verdad del dinero. El servidor solo indexa, guarda en caché, sirve datos, notifica y empareja órdenes; nunca decide saldos. | Seguridad y transparencia | Cumplido para mercados, duelos, staking, DAO y libro LYNX/SOL. **No cumplido:** sigue vivo el saldo interno heredado (ver LYNX-003). |
| 2026-07-17 | Eliminar del servidor toda modificación de saldos (`state.ts`). | Mismo motivo | Hecho (LYNX-003, fases 1 y 2, 2026-12-15). |
| 2026-07-17 | Nunca custodiar fondos de usuarios. | Regulación, KYC/AML, responsabilidad legal | Cumplido (2026-12-15): sin depósitos ni retiradas; el servidor ya no guarda saldos. |
| 2026-07-19 | Todo en la cadena; el servidor pasa a ser un indexador. | — | Hecho en la web (salvo vías heredadas). |

## Economía (whitepaper)

| Fecha | Decisión | Estado en el código |
|---|---|---|
| 2026-08-30/31 | Reparto del SOL de cada evento: 90 % ganadores, 5 % stakers, 5 % tesorería. | Cumplido (`finalize_market_and_fees`). |
| 2026-08-31 | Trading gratis (0 %); solo se cobra el 10 % de los eventos (5 % stakers + 5 % tesorería), también en duelos 1v1 y 1v1vP. | Cumplido (`GLOBAL_TRADE_FEE_BPS = 0`). En duelos 1v1 el 5 % de stakers no llega a cobrarse por LYNX-002. |
| 2026-08-31 | Emisión de LYNX por tramos de circulación (100 % → 2,5 %). | Cumplido (`ratio_for_circulating`, con media de 24 h). |
| 2026-08-31 | Reparto del LYNX emitido: 30 % usuarios, 60 % libro de órdenes, 10 % tesorería. | Cumplido (`mint_lynx_distribution`). |
| 2026-08-31 | Se mantiene la quema del 15 % en mercados en LYNX y se mantienen los mercados en LYNX. | Cumplido. |
| 2026-08-31 | 1v1vP = usuario 1 + usuario 2 + protocolo (terciario). | Implementado, con LYNX-001. |
| 2026-08-31 | Si el protocolo gana un 1v1vP: 50 % stakers, 50 % tesorería. | Cumplido (si no hay stakers, todo a tesorería). |
| 2026-08-31 | Si un usuario gana un 1v1vP: se lleva el bote menos el 10 % y además recibe LYNX = SOL de una posición × tramo vigente, congelado al resolver. | Cumplido, pero el LYNX se **mintea** siempre; el whitepaper dice «tesorería → libro → minteo». Ver pregunta P-3. |
| 2026-08-30 | Precio inicial de LYNX en el libro lo más cercano posible a 1:1 con SOL; después lo fija el mercado. | No hay mecanismo en el código (es una operación del operador). |
| — | «Circulante» = minteado − quemado (incluye LYNX de tesorería y del libro). | Pendiente de decisión (anexo del whitepaper). |

### Decisiones del 2026-12-14 (bloque 1, economía del LYNX)

| Decisión | Motivo | Estado |
|---|---|---|
| La parte de los usuarios en la emisión de LYNX baja del **30 % al 10 %**; el 20 % restante **deja de emitirse** (reparto: 10 % usuarios / 60 % libro / 10 % tesorería sobre la fórmula de tramos). | Con un 30 %, apostar a los dos lados fabricaba LYNX a ≈0,33 SOL sin riesgo (riesgo E-1). Con un 10 %, cuesta 1 SOL, igual que el precio de salida 1:1. | Programado y probado (2026-12-15); whitepaper actualizado. |
| Duelo 1v1vP: se mantiene la cantidad de LYNX que aporta el protocolo. La misma wallet no puede ocupar dos posiciones (ya lo impide el programa: el rival no puede ser el creador). Que dos wallets distintas jueguen dos resultados se acepta («es como apostar gana y empate; también puede perder»). | Decisión del propietario. Recomendación registrada: crear mercados de tres resultados solo cuando el tercero sea realista. | Sin cambios de código. |
| Cuando el protocolo pierde un 1v1vP, el LYNX **se mintea siempre** (sustituye al orden «tesorería → libro → minteo» del 30 de agosto). | Coherente con «el protocolo chupa SOL y mintea gratis» (31 de agosto); programa más simple y sin precio manipulable. | Whitepaper corregido (2026-12-15). |
| Duelo en el que ninguno de los dos usuarios acierta: gana el protocolo (50 % stakers / 50 % tesorería), según el PASO 13 del whitepaper. | Pregunta pendiente desde el 2026-10-02, ya resuelta por el whitepaper. | Ya es así en el código (salvo el fallo LYNX-001). |

### Decisiones del 2026-12-14 (bloque 2, funcionamiento)

| Decisión | Motivo | Estado |
|---|---|---|
| Mercado en el que nadie apostó al resultado ganador: el 90 % del bote **sigue yendo a la tesorería** (más el 10 % de comisión habitual). | Decisión del propietario, contra la recomendación de devolverlo. Riesgo asumido: conflicto de intereses de los administradores (E-4). Mitigación recomendada: mostrar en cada mercado quién lo resolvió y con qué fuente. | Documentado en el whitepaper (PASO 20). |
| **Solo login con wallet** (Phantom / Solflare). Se quita el registro con correo. Se mantiene el botón de MoonPay para comprar SOL con tarjeta (llega a la wallet del usuario). | Las cuentas de correo no podían apostar; coherente con no custodiar. | Hecho (2026-12-15). |
| Las comisiones de red del automatismo las paga la **tesorería**, que lo recarga a mano; el servidor avisa **por correo** cuando baje de 0,5 SOL. | Pagos automáticos sin coste para el usuario. | Hecho (2026-12-15): `ALERT_EMAILS`, como mucho un correo cada 6 h. |
| El 60 % del LYNX destinado al libro se pone a la venta **a mano** desde la wallet de tesorería: primera orden a 1 SOL y después según el mercado. | Sin código nuevo en el programa; control total. | Hecho (2026-12-15): la wallet de tesorería ve en el libro la opción «Vender desde la reserva del libro». |

### Decisiones del 2026-12-14 (bloque 3, seguridad y operación)

| Decisión | Motivo | Estado |
|---|---|---|
| Nodo de Solana de pago: **Helius** (plan gratuito en devnet ya; de pago en producción). El propietario crea la cuenta y pega la clave en la configuración. | El nodo público gratuito se satura y corta. | Pendiente (cuenta del propietario). |
| Firma múltiple **2 de 3** para producción: las dos wallets administradoras + una tercera de reserva guardada en frío. También para la autoridad de actualización del programa. Sustituye al «2 de 2 de momento» del 30 de septiembre. | Con 2 de 2, perder una wallet bloquea para siempre resoluciones y actualizaciones. | Pendiente (el programa ya lo permite con `AddSigner` + `SetThreshold`). |
| Auditorías: **no** se encarga una auditoría externa independiente del programa. (El PDF «Deevoro» de Descargas es de **otro proyecto**, aclarado el 2026-12-14: no aplica.) | Decisión del propietario. **Riesgo asumido y registrado:** la recomendación técnica sigue siendo una auditoría independiente antes de manejar dinero real. | Vigente. |
| Límites desde el primer día con **las cifras completas**: 50.000 € por usuario, 250.000 € por mercado, 1.000.000 € en total, convertidos a SOL el día del lanzamiento y cambiables con las firmas de los administradores. | Decisión del propietario (la recomendación era empezar con el 10 %). | Programado y probado (2026-12-15): cuenta `RiskLimits`, panel «Límites» en Administración, cambio con 2 firmas + 1 h, aplicado solo por el automatismo. En devnet hay que crearlos una vez con la wallet admin. |

## Gobierno y administración

| Fecha | Decisión | Estado |
|---|---|---|
| 2026-07-17 | Dos administradores, dos personas, dos dispositivos, dos ubicaciones; nunca dos claves en el mismo ordenador. | Regla operativa (manual). |
| 2026-07-17 | Segundo factor: TOTP (autenticador). Se quita Telegram. | Cumplido. |
| 2026-09-28 | Los mercados se resuelven siempre a mano (sin oráculo automático) «de momento». | Cumplido. |
| 2026-09-29 | Resolución al instante, sin 24 h de disputa; premios pagados automáticamente. | Cumplido (`DISPUTE_WINDOW_SECONDS = 0`, keeper paga). |
| 2026-09-29/30 | Se elimina el panel aparte; Administración dentro de la web, visible solo para las wallets firmantes, con contraseña + TOTP por wallet; una propone y la otra confirma o rechaza (2 de 2). | Cumplido. |
| 2026-09-30 | Contraseña de Administración mínima de 6 caracteres. | Cumplido. |
| 2026-09-30 | Las dos wallets administradoras pueden crear mercados. | Cumplido. |
| 2026-09-30 | Al crear un mercado solo se pide la fecha de cierre; se puede resolver en cuanto cierra. | Cumplido. |
| 2026-09-30 | En producción habrá 3 wallets distintas: 2 administradoras (2 de 2) + 1 de tesorería. | Pendiente de despliegue. |
| 2026-09-30 | Se mantiene 2 de 2 «de momento» (no se pasa a 2 de 3). | Vigente. |
| 2026-09-30 | Duelos: se ven los abiertos y los propios sin resolver; filtro «Completados» con Ganado/Perdido/Devuelto. | Cumplido. |
| 2026-09-08 | Los mercados y duelos desaparecen de los listados en cuanto pasa su hora de cierre. | Cumplido. |

## Operación, calidad y lanzamiento

| Fecha | Decisión | Estado |
|---|---|---|
| 2026-07-17 | Límites de exposición al lanzar: 50.000 € por usuario, 250.000 € por mercado, 1.000.000 € TVL; aplicados en SOL (sin oráculo de precio). | Solo existe el límite de exposición de duelos 1v1vP y el máximo de 100 SOL por orden. **No existen** límites por usuario, por mercado ni de TVL. |
| 2026-07-17 | Riesgo aceptado: dependencia `bigint-buffer` del ecosistema Solana. | Registrado. |
| 2026-07-17 | Sin programa de recompensas por fallos (bug bounty) de momento. | Vigente. |
| 2026-07-17 | Automatismo (keeper) como servicio dedicado con monitorización, alertas y reintentos. | Parcial: va dentro del servidor, con reintentos y aviso de saldo bajo; sin alertas externas. |
| 2026-07-17 | La media de suministro (TWAP) debe arrancar ~24 h antes del primer mercado real. | Documentado (RUNBOOK §7). |
| 2026-07-17 | Alojamiento previsto: AWS. Copias de seguridad validadas solo tras restaurarlas. Sentry + alertas por correo con responsables. Documento de marcha atrás. | Pendiente (operación). |
| 2026-07-17 | Auditoría: hacer internamente el máximo posible. | En curso. **Recomendación: auditoría externa antes de dinero real.** |

## 2026-12-15 — Actualización de la base técnica (aprobada por el propietario)

| Decisión | Motivo | Estado |
|---|---|---|
| Pasar a **Anchor 1.2.2**, `solana-program-test` 4.3.2, Rust 1.97.1 y platform-tools v1.58, y compilar el programa en formato **SBPF v3**. | Devnet (y en el futuro mainnet) solo acepta programas nuevos en v3 (regla SIMD-0500); con la base anterior no se podía ni generar ni probar ese formato. Opción «Actualizar todo» elegida frente a subir sin pruebas o usar una red local. | Hecho y desplegado en devnet (2026-12-15). |
