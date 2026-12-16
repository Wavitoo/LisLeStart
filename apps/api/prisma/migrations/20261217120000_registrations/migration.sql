-- Inscriptions (#30) : modes, places, liste d'attente et champs personnalisés.
-- Détail et retour arrière : docs/registrations.md.
-- Les tournois existants passent en inscriptions fermées (CLOSED) : valeur par défaut constante,
-- ajoutée sans réécrire la table (PostgreSQL 11 et plus).
--
-- Retour arrière manuel (efface inscriptions et réponses ; les équipes déjà créées restent) :
--   DROP TRIGGER registration_capacity ON "Registration";
--   DROP FUNCTION registration_capacity_check();
--   DROP TABLE "RegistrationField", "Registration";
--   ALTER TABLE "Tournament" DROP CONSTRAINT "Tournament_registration_window_check",
--     DROP COLUMN "registrationMode", DROP COLUMN "registrationOpensAt",
--     DROP COLUMN "registrationClosesAt";
--   DROP TYPE "RegistrationFieldType", "RegistrationStatus", "RegistrationMode";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261217120000_registrations';

-- CreateEnum
CREATE TYPE "RegistrationMode" AS ENUM ('OPEN', 'VALIDATION', 'CLOSED');

-- CreateEnum
CREATE TYPE "RegistrationStatus" AS ENUM ('PENDING', 'ACCEPTED', 'WAITLISTED', 'REJECTED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "RegistrationFieldType" AS ENUM ('SHORT_TEXT', 'LONG_TEXT', 'NUMBER', 'SINGLE_CHOICE', 'MULTIPLE_CHOICE', 'BOOLEAN', 'URL');

-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN     "registrationClosesAt" TIMESTAMP(3),
ADD COLUMN     "registrationMode" "RegistrationMode" NOT NULL DEFAULT 'CLOSED',
ADD COLUMN     "registrationOpensAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "Registration" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "teamId" TEXT,
    "status" "RegistrationStatus" NOT NULL,
    "answers" JSONB NOT NULL DEFAULT '{}',
    "waitlistedAt" TIMESTAMP(3),
    "decidedAt" TIMESTAMP(3),
    "decidedById" TEXT,
    "reason" VARCHAR(500),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Registration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "RegistrationField" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "helpText" TEXT,
    "type" "RegistrationFieldType" NOT NULL,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "choices" JSONB,
    "min" INTEGER,
    "max" INTEGER,
    "order" INTEGER NOT NULL,
    "archivedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RegistrationField_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Registration_tournamentId_status_waitlistedAt_id_idx" ON "Registration"("tournamentId", "status", "waitlistedAt", "id");

-- CreateIndex
CREATE INDEX "Registration_teamId_idx" ON "Registration"("teamId");

-- CreateIndex
CREATE INDEX "Registration_userId_idx" ON "Registration"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Registration_tournamentId_userId_key" ON "Registration"("tournamentId", "userId");

-- CreateIndex
CREATE INDEX "RegistrationField_tournamentId_order_idx" ON "RegistrationField"("tournamentId", "order");

-- CreateIndex
CREATE UNIQUE INDEX "RegistrationField_tournamentId_key_key" ON "RegistrationField"("tournamentId", "key");

-- AddForeignKey
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_decidedById_fkey" FOREIGN KEY ("decidedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RegistrationField" ADD CONSTRAINT "RegistrationField_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Fenêtre cohérente : l'ouverture précède la fermeture quand les deux sont fixées.
ALTER TABLE "Tournament" ADD CONSTRAINT "Tournament_registration_window_check"
  CHECK ("registrationOpensAt" IS NULL OR "registrationClosesAt" IS NULL
         OR "registrationOpensAt" < "registrationClosesAt");

-- Une personne en liste d'attente a toujours un rang.
ALTER TABLE "Registration" ADD CONSTRAINT "Registration_waitlist_check"
  CHECK ("status" <> 'WAITLISTED' OR "waitlistedAt" IS NOT NULL);

-- Filet de sécurité : jamais plus d'inscriptions acceptées que de places. La garantie en
-- concurrence vient du verrou pris par l'API (SELECT … FOR UPDATE sur le tournoi) ; ce trigger,
-- vérifié à la validation de la transaction, arrête un chemin de code qui l'oublierait.
CREATE FUNCTION registration_capacity_check() RETURNS trigger AS $$
DECLARE
  places integer;
  taken integer;
BEGIN
  SELECT "capacity" INTO places FROM "Tournament" WHERE "id" = NEW."tournamentId";
  SELECT count(*) INTO taken FROM "Registration"
    WHERE "tournamentId" = NEW."tournamentId" AND "status" = 'ACCEPTED';
  IF taken > places THEN
    RAISE EXCEPTION 'Registration : % inscriptions acceptées pour % places', taken, places
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER registration_capacity
  AFTER INSERT OR UPDATE OF "status" ON "Registration"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW."status" = 'ACCEPTED')
  EXECUTE FUNCTION registration_capacity_check();
