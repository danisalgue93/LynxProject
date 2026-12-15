# Auditoría de seguridad vigente — LynxProject

**Fecha:** 2026-11-03 · **Commit:** `d95da3c` · **Tipo:** revisión interna
(lectura completa del programa, revisión dirigida del servidor y la web,
ejecución de pruebas). Auditorías anteriores (todas cerradas):
`SECURITY_AUDIT.md` (2026-07-18), `AUDIT_REPORT.md`,
`EXTERNAL_AUDIT_2026-07-20.md`, `AUDIT_FULL_2026-07-20.md` y la auditoría del
2026-09-30 (registrada en el historial Git, commits `ab3a52f`–`d95da3c`).

> **Aviso importante:** esta revisión no sustituye a una auditoría externa e
> independiente del programa de Solana. No se debe manejar dinero real sin ella.

## 1. Hallazgos en el código

| ID | Gravedad | Resumen | Estado |
|---|---|---|---|
| LYNX-001 | CRÍTICA | 1v1vP: si gana el rival o el protocolo, el duelo no se liquida y el SOL queda bloqueado | Corregido 2026-12-15 |
| LYNX-002 | ALTA | 1v1: el 5 % de stakers queda bloqueado (cuenta `config` sin `mut`) | Corregido 2026-12-15 |
| LYNX-003 | ALTA | Saldo interno custodiado y rutas heredadas que mueven dinero en el servidor | Fase 1 corregida (rutas y clave fuera); fase 2 pendiente |
| LYNX-004 | ALTA (prod.) | Docker no pasa clave del keeper ni credenciales de Administración | Corregido 2026-12-15 |
| LYNX-006 | BAJA | Cruce LYNX/SOL que vale 0 lamports | Corregido 2026-12-15 |
| LYNX-007 | BAJA | La pausa no bloquea `mint_lynx_distribution` | Corregido 2026-12-15 |

Detalle, causa y solución: [BUG_TRACKER.md](BUG_TRACKER.md).

## 2. Riesgos económicos (diseño, no fallos de código)

### E-1 — «Granja» de LYNX apostando a los dos lados — RESUELTO (2026-12-14: usuarios 10 %, cuesta 1 SOL por LYNX)
Con dos wallets (o una, a los dos resultados), apostar X a Sí y X a No cuesta el
10 % de comisión (0,2·X SOL) y en el primer tramo emite 2·X LYNX, de los que el
30 % (0,6·X LYNX) va a los propios participantes. **El atacante obtiene LYNX a
≈0,33 SOL cada uno**, sin riesgo de resultado. Si el LYNX cotiza por encima
(el precio de salida previsto es ≈1 SOL), es rentable de forma ilimitada y
hunde el precio y los tramos de emisión. Si además tiene LYNX en staking,
recupera parte del 5 % de comisión.

### E-2 — Duelo 1v1vP contra uno mismo — ACEPTADO por el propietario (2026-12-14); recomendación: tercer resultado realista
En un mercado ternario, dos wallets del mismo atacante eligen Sí y No; el
protocolo queda en Empate. Si no hay empate, el atacante recupera 1,8·X SOL y
recibe X LYNX minteados: **LYNX a ≈0,2 SOL cada uno**. Solo pierde si sale
empate. El único freno es el tope global de exposición (1.000 SOL), que además
un único duelo puede agotar (no hay máximo por duelo).

### E-3 — Confianza en los administradores
Las dos wallets administradoras deciden el resultado de cada mercado sin
periodo de reclamación para los usuarios. Es coherente con la decisión de
resolver a mano, pero los usuarios deben confiar en ellas. Si ambas claves se
comprometen (o se ponen de acuerdo), pueden resolver a su favor.

### E-4 — Mercado sin ganadores — ACEPTADO por el propietario (2026-12-14)
Si nadie apostó al resultado ganador, el 90 % del bote va a la tesorería
(`sweep_unclaimed_market_sol`). Es una decisión de producto no documentada en
el whitepaper.

## 3. Claves, autoridades y fondos

| Elemento | Situación en devnet | Riesgo para producción |
|---|---|---|
| Autoridad de actualización del programa | Una sola clave (`GYMUu…`) en WSL | **CRÍTICO:** quien la tenga puede sustituir el programa y llevarse todo. Debe ser una firma múltiple (p. ej. Squads) o congelarse. |
| Tesorería (`config.treasury`) | La misma clave `GYMUu…` | **No se puede cambiar** después de inicializar: elegir bien antes del lanzamiento (cartera fría o firma múltiple). |
| Admin (`config.admin`) | `9Jga…` (Phantom) | Puede crear mercados y propuestas DAO. Sin poder sobre fondos. |
| Firma múltiple | 2 de 2: `9Jga…` + `CeN6…` | Si se pierde una wallet, no se puede resolver ningún mercado. |
| Keeper | `8XGuk…`, clave en `backend/.env` | Solo puede lanzar operaciones sin permiso especial; no puede robar. Riesgo: quedarse sin SOL. |
| `TREASURY_SECRET_KEY` en el servidor | Vacía en devnet (correcto) | No debe existir en producción (LYNX-003). |
| Secretos de Administración (hash + TOTP) | En `backend/.env` (no versionado) | Copia de seguridad cifrada necesaria. |

## 4. Secretos y exposición

- `backend/.env`, `frontend/.env` y `backend/ignored-accounts.local.json` están
  excluidos de Git. Comprobado.
- Ningún secreto en variables `VITE_*` (las que llegan al navegador). Comprobado.
- `frontend/.env` contiene la clave secreta de MoonPay para el servidor propio
  de la web; correcta si nunca se renombra a `VITE_*`.
- En el historial de Git existe `cripto/admin-panel/.env.local` (ya borrado);
  según la auditoría de julio contenía valores de ejemplo. **Recomendación:** si
  alguno de esos valores se llegó a usar de verdad, rotarlo.
- No se han mostrado ni copiado secretos en este informe.

## 5. Revisado y correcto

Aritmética con comprobación de desbordamiento y `u128` intermedio; todas las
cuentas de dinero fijadas por semillas o `address =`; cobros solo al dueño de la
posición; devoluciones solo al creador; doble cobro imposible (`claimed`,
`lynx_minted`); doble voto imposible (cuenta `DaoVote`); voto con staking
relámpago bloqueado; ratio de emisión congelado desde la media de 24 h; un solo
firmante no puede resolver mercados nuevos; JWT fijado a HS256; WebSocket con
autorización por wallet; cabeceras de seguridad y CSP; limitación de peticiones.

## 6. Fuera de alcance de esta revisión (pendiente)

Auditoría externa del programa; prueba de penetración; pruebas de carga;
`npm audit` con red (lo hace la CI); auditoría completa de accesibilidad;
ensayo de restauración de copias.
