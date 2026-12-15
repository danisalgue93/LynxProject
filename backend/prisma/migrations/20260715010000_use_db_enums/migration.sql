-- BE-16: Convert String columns to proper enum types where defined enums exist.
--
-- Corregida el 2026-12-15: PostgreSQL no puede convertir solo el valor por
-- omisión de texto ('OPEN'::text) al tipo enumerado, así que la versión
-- anterior fallaba en cualquier base creada con las migraciones (error 42804,
-- «el valor por omisión para la columna status no puede ser convertido»), y el
-- primer despliegue con Docker (`prisma migrate deploy`) se habría quedado aquí.
-- Ahora se quita el valor por omisión, se cambia el tipo y se vuelve a poner.
-- Como fallaba siempre, ninguna base puede tenerla aplicada en su forma antigua.

-- Market
ALTER TABLE "Market" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Market" ALTER COLUMN "status" TYPE "MarketStatus" USING "status"::"MarketStatus";
ALTER TABLE "Market" ALTER COLUMN "status" SET DEFAULT 'OPEN';
ALTER TABLE "Market" ALTER COLUMN "currency" DROP DEFAULT;
ALTER TABLE "Market" ALTER COLUMN "currency" TYPE "Currency" USING "currency"::"Currency";
ALTER TABLE "Market" ALTER COLUMN "currency" SET DEFAULT 'SOL';
-- UserPosition
ALTER TABLE "UserPosition" ALTER COLUMN "position" TYPE "Position" USING "position"::"Position";
ALTER TABLE "UserPosition" ALTER COLUMN "currency" TYPE "Currency" USING "currency"::"Currency";
-- Order
ALTER TABLE "Order" ALTER COLUMN "side" TYPE "OrderSide" USING "side"::"OrderSide";
ALTER TABLE "Order" ALTER COLUMN "currency" TYPE "Currency" USING "currency"::"Currency";
ALTER TABLE "Order" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Order" ALTER COLUMN "status" TYPE "OrderStatus" USING "status"::"OrderStatus";
ALTER TABLE "Order" ALTER COLUMN "status" SET DEFAULT 'OPEN';
-- Trade
ALTER TABLE "Trade" ALTER COLUMN "side" TYPE "OrderSide" USING "side"::"OrderSide";
ALTER TABLE "Trade" ALTER COLUMN "currency" TYPE "Currency" USING "currency"::"Currency";
-- Duel
ALTER TABLE "Duel" ALTER COLUMN "currency" TYPE "Currency" USING "currency"::"Currency";
ALTER TABLE "Duel" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Duel" ALTER COLUMN "status" TYPE "DuelStatus" USING "status"::"DuelStatus";
ALTER TABLE "Duel" ALTER COLUMN "status" SET DEFAULT 'OPEN';
-- Proposal
ALTER TABLE "Proposal" ALTER COLUMN "status" DROP DEFAULT;
ALTER TABLE "Proposal" ALTER COLUMN "status" TYPE "ProposalStatus" USING "status"::"ProposalStatus";
ALTER TABLE "Proposal" ALTER COLUMN "status" SET DEFAULT 'ACTIVE';
ALTER TABLE "Proposal" ALTER COLUMN "category" DROP DEFAULT;
ALTER TABLE "Proposal" ALTER COLUMN "category" TYPE "ProposalCategory" USING "category"::"ProposalCategory";
ALTER TABLE "Proposal" ALTER COLUMN "category" SET DEFAULT 'COMMUNITY';
