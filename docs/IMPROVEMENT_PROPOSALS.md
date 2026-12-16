# Propuestas de mejora — LynxProject

Ninguna de estas propuestas está implementada. Las que cambian el producto, la
economía o el programa de Solana **necesitan tu aprobación** antes de tocarse.

Prioridad: **CRÍTICA** (seguridad o integridad) · **ALTA** (antes del
lanzamiento) · **MEDIA** (recomendable) · **BAJA** (futuro).
Esfuerzo: S (horas) · M (1–3 días) · L (1–2 semanas) · XL (más).

---

## CRÍTICAS

### PM-01 — Corregir la liquidación de duelos (LYNX-001 y LYNX-002) y redesplegar
1. **Descripción:** validar la cuenta de LYNX contra el ganador real en
   `resolve_protocol_duel`, marcar `config` como modificable en
   `ResolveDuelSol`, ajustar el automatismo y añadir pruebas de los tres
   desenlaces del 1v1vP y del 1v1 con stakers.
2. **Problema:** fondos bloqueados en duelos.
3. **Beneficios:** los duelos funcionan en todos los casos.
4. **Inconvenientes:** hay que redesplegar el programa en devnet.
5. **Riesgos:** bajos; cambio acotado y cubierto por pruebas.
6. **Módulos:** programa, servidor (keeper).
7. **Esfuerzo:** M.  8. **Prioridad:** CRÍTICA.
9. **Recomendación:** hacerlo lo primero, antes de seguir probando duelos.

### PM-02 — Cerrar el agujero económico de la emisión de LYNX (E-1 y E-2)
1. **Descripción:** hoy se emite LYNX por **volumen** apostado, aunque la
   apuesta no tenga riesgo (dos lados) o sea contra uno mismo. Opciones:
   - **A (recomendada):** emitir LYNX **solo a las posiciones ganadoras** (o en
     proporción a lo **perdido**), así apostar a los dos lados no da LYNX
     gratis.
   - **B:** emitir sobre el **beneficio neto del protocolo** (las comisiones),
     no sobre el volumen.
   - **C:** mantener el diseño y poner límites (por wallet, por mercado) y
     retraso en la entrega del LYNX.
   - Para el 1v1vP: tope por duelo y que el LYNX del protocolo salga de la
     tesorería antes que del minteo (como dice el whitepaper).
2. **Problema:** cualquiera puede conseguir LYNX a 0,2–0,33 SOL y venderlo en el
   libro; arruina el precio y la confianza.
3. **Beneficios:** el token conserva su valor; desaparece el «farmeo».
4. **Inconvenientes:** cambia el whitepaper y la promesa de «todos reciben LYNX».
5. **Riesgos:** decisión de negocio; requiere redespliegue.
6. **Módulos:** programa, web (textos), whitepaper.
7. **Esfuerzo:** M–L.  8. **Prioridad:** CRÍTICA (antes de dar valor al LYNX).
9. **Recomendación:** opción A + tope por duelo 1v1vP. Decidirlo antes de que
   el LYNX cotice.

### PM-03 — Retirar el saldo interno custodiado (LYNX-003)
1. **Descripción:** desactivar en producción (con una variable) y después
   eliminar depósitos/retiradas del saldo interno y todas las rutas heredadas
   que mueven dinero fuera de la cadena; quitar los botones de la web.
2. **Problema:** contradice «nunca custodiar»; obliga a tener la clave de la
   tesorería en el servidor.
3. **Beneficios:** menos superficie de ataque, sin carga regulatoria, código
   más simple (~2.000 líneas menos).
4. **Inconvenientes:** las cuentas por correo pierden la única forma de «tener
   saldo» (ver PM-06).
5. **Riesgos:** bajos si se hace por fases.
6. **Módulos:** servidor, web, base de datos.
7. **Esfuerzo:** M.  8. **Prioridad:** CRÍTICA.
9. **Recomendación:** primero un interruptor que lo apague (reversible), luego
   el borrado.

### PM-04 — Autoridad de actualización y tesorería seguras antes de mainnet
1. **Descripción:** autoridad de actualización en una firma múltiple (Squads)
   de las 2 wallets administradoras (o 2 de 3); tesorería en una cartera fría o
   firma múltiple distinta del desplegador.
2. **Problema:** hoy una sola clave puede sustituir el programa.
3. **Beneficios:** elimina el punto único de fallo más grave.
4. **Inconvenientes:** cada actualización requiere dos firmas.
5. **Riesgos:** perder claves = no poder actualizar nunca.
6. **Módulos:** operación, despliegue.  7. **Esfuerzo:** S–M.
8. **Prioridad:** CRÍTICA.  9. **Recomendación:** imprescindible.

## ALTAS

### PM-05 — Límites de exposición reales (decisión 4.3)
Límite por wallet, por mercado y global (TVL), en SOL, cambiables por
gobierno. Hoy solo existe el máximo de 100 SOL por orden (se puede repetir sin
límite). Programa + web. Esfuerzo M. **Recomendado antes de mainnet.**

### PM-06 — Decidir qué hacen las cuentas por correo
Las cuentas por correo tienen una wallet ficticia (`MAGIC:`) que no puede
firmar. Opciones: (A) solo login con wallet (lo más simple y coherente con «no
custodiar»); (B) integrar una wallet embebida no custodial (Magic, Privy,
Web3Auth) para que puedan firmar. Recomendación: **A para el lanzamiento**, B
después. Esfuerzo A: S; B: L.

### PM-07 — 2 de 3 en la firma múltiple
Añadir una tercera wallet de reserva guardada en frío. Con 2 de 2, perder una
wallet bloquea todas las resoluciones para siempre. Ya existe `AddSigner` +
`SetThreshold` en el programa. Esfuerzo S. Prioridad ALTA.

### PM-08 — Nodo RPC de pago y supervisión del automatismo
Helius / Triton / QuickNode con WebSocket; alerta externa si el keeper falla o
baja de saldo (correo o Telegram). Esfuerzo S–M.

### PM-09 — Transparencia en la resolución
Mostrar en cada mercado la fuente de resolución, quién propuso y quién
confirmó (ya está en la cadena: `resolved_by`), y un breve periodo de
reclamación opcional para mercados grandes. Mejora la confianza (E-3).
Esfuerzo M.

### PM-10 — Arreglos de producción de bajo riesgo
LYNX-004 (Docker), LYNX-005 (script), notas de «histórico» en documentos
antiguos, ensayo de copia y restauración. Esfuerzo S. Puedo hacerlo en
autonomía si me das luz verde general.

## MEDIAS

- **PM-11 — Venta anticipada de posiciones.** Hoy no se puede salir de una
  apuesta. Un mercado secundario de posiciones (o un AMM tipo LMSR como
  Polymarket) es la mayor diferencia de experiencia frente a Polymarket.
  Esfuerzo XL. Valor comercial alto.
- **PM-12 — Cierre de cuentas y devolución del alquiler** (L-5). Cada orden,
  posición y duelo bloquea ~0,002 SOL del usuario para siempre. Esfuerzo M.
- **PM-13 — Dividir ficheros enormes** (`server.ts` 3.166, `lib.rs` 3.304,
  `state.ts` 1.987 líneas). Facilita auditorías externas (más baratas). M–L.
- **PM-14 — Pruebas de extremo a extremo automáticas** contra un validador
  local (programa + servidor + web). L.
- **PM-15 — Actualizar `API.md` y READMEs**, o generarlos desde el código. S–M.

## BAJAS

- **PM-16 — Oráculo automático opcional** (Pyth/Switchboard para mercados de
  precio) manteniendo la confirmación 2 de 2.
- **PM-17 — Ligas y rankings de duelos**, perfiles públicos, rachas: valor
  social diferencial frente a Polymarket.
- **PM-18 — Mercados creados por usuarios** con fianza en LYNX (quemada si el
  mercado es inválido): da utilidad al token sin depender de la emisión.
- **PM-21 — Prueba automática del despliegue completo** (2026-12-16): que
  GitHub levante todo `docker compose` (base de datos, migración, servidor, web
  y nginx) con valores de prueba y compruebe las mismas cosas que la prueba
  manual de LYNX-013. Evitaría que vuelva a romperse sin que nadie lo vea. M.
- **PM-20 — Gráficos de precio reales** (2026-12-15): indexar las operaciones
  de la cadena (cruces del libro LYNX/SOL y apuestas) para dibujar el precio y
  la probabilidad histórica. Hoy los gráficos están vacíos (LYNX-011). M.
- **PM-19 — Recompensas de staking también en LYNX** desde los mercados LYNX
  (hoy el 10 % va entero a tesorería, distinto del whitepaper).
