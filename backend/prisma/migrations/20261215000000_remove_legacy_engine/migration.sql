-- LYNX-003, fase 2 (2026-12-15): borra las tablas del antiguo motor interno de
-- saldos. El dinero vive solo en la cadena; el servidor ya no lee ni escribe
-- estas tablas desde la fase 1 (rutas retiradas) y su código se borró en esta.
--
-- IRREVERSIBLE: borra los datos que hubiera en ellas (saldos internos de
-- prueba, posiciones, órdenes, operaciones, duelos, propuestas, votos, apuntes,
-- velas y tesorería del motor antiguo). Haz una copia antes de aplicarla:
--   - con Docker, el servicio `migrate` ya ejecuta pre-migration-backup.sh;
--   - a mano: pg_dump de la base y después `npm run prisma:migrate`.
-- Quedan: User, Market, Notification y Transaction.

-- Primero las tablas que apuntan a otras (Market / Proposal).
DROP TABLE IF EXISTS "UserPosition";
DROP TABLE IF EXISTS "Order";
DROP TABLE IF EXISTS "Trade";
DROP TABLE IF EXISTS "Duel";
DROP TABLE IF EXISTS "ProposalVote";
DROP TABLE IF EXISTS "Candle";

DROP TABLE IF EXISTS "WalletState";
DROP TABLE IF EXISTS "Proposal";
DROP TABLE IF EXISTS "LedgerEntry";
DROP TABLE IF EXISTS "Treasury";

-- Tipos que solo usaban esas tablas.
DROP TYPE IF EXISTS "Position";
DROP TYPE IF EXISTS "OrderSide";
DROP TYPE IF EXISTS "OrderStatus";
DROP TYPE IF EXISTS "DuelStatus";
DROP TYPE IF EXISTS "ProposalStatus";
DROP TYPE IF EXISTS "ProposalCategory";
DROP TYPE IF EXISTS "LedgerType";
