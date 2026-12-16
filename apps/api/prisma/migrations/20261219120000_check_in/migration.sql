-- Check-in et remplacement automatique des absents (#32). Détail : docs/registrations.md.
-- Les tournois existants n'ont pas de plage de check-in (colonnes nulles) : aucun comportement
-- ne change pour eux. Le délai de grâce (10 min par défaut) n'a d'effet qu'avec une plage.
--
-- ALTER TYPE … ADD VALUE : PostgreSQL interdit d'UTILISER la nouvelle valeur dans la transaction
-- qui l'ajoute. Cette migration ne l'utilise jamais (ni valeur par défaut, ni UPDATE) : une
-- donnée en NO_SHOW n'arrive qu'à l'exécution de l'API, dans une transaction ultérieure.
--
-- Retour arrière manuel (les NO_SHOW redeviennent CANCELLED : une valeur d'enum ne se retire pas
-- avec DROP VALUE, il faut recréer le type) :
--   ALTER TABLE "Registration" DROP CONSTRAINT "Registration_replacesRegistrationId_fkey";
--   DROP INDEX "Registration_replacesRegistrationId_key";
--   DROP INDEX "Tournament_checkInClosesAt_idx";
--   ALTER TABLE "Registration" DROP COLUMN "checkedInAt", DROP COLUMN "checkInDeadlineAt",
--     DROP COLUMN "noShowAt", DROP COLUMN "replacesRegistrationId";
--   ALTER TABLE "Tournament" DROP COLUMN "checkInOpensAt", DROP COLUMN "checkInClosesAt",
--     DROP COLUMN "replacementGraceMinutes";
--   UPDATE "Registration" SET "status" = 'CANCELLED' WHERE "status" = 'NO_SHOW';
--   ALTER TYPE "RegistrationStatus" RENAME TO "RegistrationStatus_old";
--   CREATE TYPE "RegistrationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'WAITLISTED', 'REJECTED', 'CANCELLED');
--   ALTER TABLE "Registration" ALTER COLUMN "status" TYPE "RegistrationStatus"
--     USING "status"::text::"RegistrationStatus";
--   DROP TYPE "RegistrationStatus_old";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261219120000_check_in';

-- AlterEnum
ALTER TYPE "RegistrationStatus" ADD VALUE 'NO_SHOW';

-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN     "checkInClosesAt" TIMESTAMP(3),
ADD COLUMN     "checkInOpensAt" TIMESTAMP(3),
ADD COLUMN     "replacementGraceMinutes" INTEGER NOT NULL DEFAULT 10;

-- AlterTable
ALTER TABLE "Registration" ADD COLUMN     "checkInDeadlineAt" TIMESTAMP(3),
ADD COLUMN     "checkedInAt" TIMESTAMP(3),
ADD COLUMN     "noShowAt" TIMESTAMP(3),
ADD COLUMN     "replacesRegistrationId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Registration_replacesRegistrationId_key" ON "Registration"("replacesRegistrationId");

-- CreateIndex
CREATE INDEX "Tournament_checkInClosesAt_idx" ON "Tournament"("checkInClosesAt");

-- AddForeignKey
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_replacesRegistrationId_fkey" FOREIGN KEY ("replacesRegistrationId") REFERENCES "Registration"("id") ON DELETE SET NULL ON UPDATE CASCADE;
