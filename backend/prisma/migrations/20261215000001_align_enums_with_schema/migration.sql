-- 2026-12-15: alinea las migraciones con schema.prisma (encontrado en el ensayo
-- de crear la base desde cero con `prisma migrate deploy`).
--
-- 1. El esquema declara User.role y User.authMethod como tipos enumerados
--    (Role, AuthMethod), pero las migraciones los dejaron como texto en
--    minúsculas ('user', 'email'). El cliente de Prisma envía `$1::"Role"`, así
--    que en una base creada con las migraciones el inicio de sesión con wallet
--    fallaba («type "Role" does not exist»). Se convierten conservando los datos
--    (upper: 'admin' → 'ADMIN', 'wallet' → 'WALLET').
-- 2. El tipo Currency tenía además 'USD', que la aplicación nunca usa; se deja
--    solo SOL y LYNX, como en el esquema. (Falla, sin tocar nada, si alguna fila
--    tuviera 'USD', lo que la aplicación no puede producir.)

CREATE TYPE "Role" AS ENUM ('USER', 'ADMIN');
CREATE TYPE "AuthMethod" AS ENUM ('EMAIL', 'WALLET');

ALTER TABLE "User" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "User" ALTER COLUMN "role" TYPE "Role" USING (upper("role")::"Role");
ALTER TABLE "User" ALTER COLUMN "role" SET DEFAULT 'USER';

ALTER TABLE "User" ALTER COLUMN "authMethod" DROP DEFAULT;
ALTER TABLE "User" ALTER COLUMN "authMethod" TYPE "AuthMethod" USING (upper("authMethod")::"AuthMethod");
ALTER TABLE "User" ALTER COLUMN "authMethod" SET DEFAULT 'EMAIL';

CREATE TYPE "Currency_new" AS ENUM ('SOL', 'LYNX');
ALTER TABLE "Market" ALTER COLUMN "currency" DROP DEFAULT;
ALTER TABLE "Market" ALTER COLUMN "currency" TYPE "Currency_new" USING ("currency"::text::"Currency_new");
ALTER TYPE "Currency" RENAME TO "Currency_old";
ALTER TYPE "Currency_new" RENAME TO "Currency";
DROP TYPE "Currency_old";
ALTER TABLE "Market" ALTER COLUMN "currency" SET DEFAULT 'SOL';
