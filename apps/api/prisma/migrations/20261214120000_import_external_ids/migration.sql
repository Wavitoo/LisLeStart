-- Issue #56 : identifiants à la source des données importées (start.gg), pour l'import
-- idempotent, la future synchronisation (#57) et le lien vers la source. Colonnes facultatives :
-- aucune donnée existante n'est modifiée. PostgreSQL ne compare pas les NULL dans un index
-- unique : les lignes internes (externalId NULL) ne sont pas contraintes.

-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN "sourceSlug" TEXT;

-- AlterTable
ALTER TABLE "Stage" ADD COLUMN "externalId" TEXT;

-- AlterTable
ALTER TABLE "Team" ADD COLUMN "externalId" TEXT;

-- AlterTable
ALTER TABLE "Match" ADD COLUMN "externalId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Stage_tournamentId_externalId_key" ON "Stage"("tournamentId", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "Team_tournamentId_externalId_key" ON "Team"("tournamentId", "externalId");

-- CreateIndex
CREATE UNIQUE INDEX "Match_stageId_externalId_key" ON "Match"("stageId", "externalId");
