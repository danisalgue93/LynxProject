# Preparación para producción — LynxProject

Estado a **2026-11-03**. Sustituye a `PRODUCTION_READINESS.md` de la raíz
(2026-07-17, desactualizado). **Veredicto actual: NO apto para producción con
dinero real.** Motivos abajo, con lo que falta para cada requisito.

Leyenda: ✅ cumplido y verificado · 🟡 parcial · ❌ pendiente · 👤 depende de ti
(cuentas, claves, terceros o tiempo).

## 1. Bloqueantes (sin esto no se lanza)

| # | Requisito | Estado |
|---|---|---|
| B-1 | Sin fallos que bloqueen fondos (LYNX-001, LYNX-002) | ✅ corregidos y probados (2026-12-15); falta prueba manual en devnet |
| B-2 | Diseño de emisión de LYNX sin «farmeo» (E-1, E-2) | ✅ E-1 resuelto (10 %); E-2 aceptado por el propietario |
| B-3 | Sin saldo custodiado ni clave de tesorería en el servidor (LYNX-003) | ✅ rutas, clave, lógica y tablas retiradas (2026-12-15) |
| B-4 | Autoridad de actualización en firma múltiple o congelada | ❌ 👤 |
| B-5 | Tesorería en cartera fría/firma múltiple, distinta del desplegador | ❌ 👤 |
| B-6 | Auditoría externa del programa, hallazgos críticos/altos corregidos | ⚠️ **Riesgo asumido por el propietario (2026-12-14):** no se encarga una auditoría independiente (el PDF «Deevoro» era de otro proyecto). Recomendación técnica: encargarla antes de manejar dinero real. |
| B-7 | ≥ 4 semanas estable en devnet con varios usuarios | ❌ 👤 |
| B-8 | Plan de pruebas manuales completado ([MANUAL_TESTING.md](MANUAL_TESTING.md)) | ❌ |

## 2. Infraestructura

| Elemento | Estado | Nota |
|---|---|---|
| Servidor (Docker) | 🟡 | Imágenes (LYNX-012) y despliegue completo (LYNX-013) corregidos y probados en local, con ensayo de restauración; falta un servidor real con dominio y Let's Encrypt 👤 |
| Web | 🟡 | Compila para producción; servida por nginx. CSP corregida (LYNX-010): antes bloqueaba el nodo de Solana en producción |
| Base de datos | 🟡 | PostgreSQL + migraciones Prisma, verificadas desde cero (LYNX-009, también en CI); falta gestionada (RDS) 👤 |
| Alojamiento | ❌ 👤 | AWS previsto |
| Dominio y SSL | ❌ 👤 | Script Let's Encrypt listo |
| RPC de Solana | ❌ 👤 | Hoy nodo público gratuito; contratar uno de pago |
| Variables de entorno | 🟡 | `scripts/validate-env.sh` al día (comprueba también los ficheros secretos) |
| Secretos | 🟡 | Soporte de secretos por fichero; falta gestor de secretos 👤 |
| CI/CD | 🟡 | CI completa; despliegue continuo no configurado |
| Copias de seguridad | 🟡 | Copia previa a cada migración (en `./backups`); copia y restauración ensayadas en local (2026-12-15) y dentro de Docker con los pasos del RUNBOOK (2026-12-16); faltan copias periódicas 👤 |
| Monitorización / alertas | 🟡 | Sentry integrado; faltan cuentas, reglas y responsables 👤 |
| Escalabilidad | 🟡 | Una sola instancia del servidor (por diseño) |
| Recuperación y marcha atrás | 🟡 | `RUNBOOK.md` escrito, nunca ensayado |

## 3. Calidad

| Elemento | Estado |
|---|---|
| Pruebas automáticas programa / servidor / web | ✅ 106 + 58 + 94 (2026-12-15; el servidor bajó de 66 al borrar las pruebas del motor eliminado) |
| Pruebas automáticas programa | ✅ 106 (2026-12-15) |
| Pruebas de integración servidor ↔ cadena | ❌ |
| Pruebas de extremo a extremo | ❌ |
| Pruebas manuales | ❌ (plan listo) |
| Rendimiento / carga | ❌ |
| Seguridad (interna) | 🟡 ([SECURITY_AUDIT.md](SECURITY_AUDIT.md)) |
| Compatibilidad móvil / navegadores | ❌ sin verificar |

## 4. Operación

| Elemento | Estado |
|---|---|
| Guía de despliegue reproducible | 🟡 `DEPLOYMENT.md` (con contradicciones) + `RUNBOOK.md` §7 |
| Gestión de incidencias | 🟡 `RUNBOOK.md`, `SECURITY.md`; sin responsables 👤 |
| Monitorización de transacciones (keeper) | 🟡 registro + aviso por correo de saldo bajo (`ALERT_EMAILS`) |
| Arranque de la media de 24 h antes del primer mercado | 🟡 documentado |
| Límites de exposición | ✅ programados y probados; crear en cada red con la wallet admin |

## 5. Orden recomendado hasta el lanzamiento

1. Corregir LYNX-001/002 y redesplegar en devnet (PM-01).
2. Decidir la economía de emisión (PM-02) y el saldo custodiado (PM-03).
3. Probar a mano todo el plan con 3–4 wallets en devnet.
4. Arreglos de producción (PM-10), RPC de pago, Sentry, copias.
5. Límites de exposición (PM-05) y 2 de 3 (PM-07).
6. Congelar código → auditoría externa → corregir.
7. Montar entorno de pruebas en AWS (staging), ensayar despliegue, restauración
   y marcha atrás.
8. Mainnet con límites bajos, autoridad en firma múltiple, tras tu autorización.
