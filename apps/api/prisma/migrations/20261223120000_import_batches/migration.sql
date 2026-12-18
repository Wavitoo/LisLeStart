-- Import de fichiers CSV/JSON validé ligne par ligne (#47). Détail : docs/import.md et
-- docs/data-model.md.
--
-- Aucune donnée existante n'est réécrite. Lignes existantes :
--   - Team : origin = 'REGISTRATION' (valeur par défaut, y compris pour les équipes des tournois
--     start.gg), importBatchId null ; externalId inchangé.
-- 1 table et 4 types enum NOUVEAUX (CREATE TYPE ; aucun ALTER TYPE ... ADD VALUE).
--
-- Contraintes ajoutées à la main : tailles et comptes positifs ou nuls ; activeKey renseignée
-- seulement en aperçu (un seul lot actif par tournoi et par type, via l'index unique).
--
-- Retour arrière manuel (supprime l'historique des lots ; les équipes importées restent, comme
-- des équipes sans inscription) :
--   ALTER TABLE "Team" DROP CONSTRAINT "Team_importBatchId_fkey";
--   DROP INDEX "Team_importBatchId_idx";
--   ALTER TABLE "Team" DROP COLUMN "importBatchId", DROP COLUMN "origin";
--   DROP TABLE "ImportBatch";
--   DROP TYPE "ImportStatus"; DROP TYPE "ImportFormat"; DROP TYPE "ImportKind";
--   DROP TYPE "TeamOrigin";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261223120000_import_batches';

-- CreateEnum
CREATE TYPE "TeamOrigin" AS ENUM ('REGISTRATION', 'IMPORT');

-- CreateEnum
CREATE TYPE "ImportKind" AS ENUM ('PARTICIPANTS', 'SEEDING', 'RESULTS', 'TOURNAMENT');

-- CreateEnum
CREATE TYPE "ImportFormat" AS ENUM ('CSV', 'JSON');

-- CreateEnum
CREATE TYPE "ImportStatus" AS ENUM ('PREVIEW', 'COMMITTED', 'CANCELLED', 'EXPIRED', 'REVERTED');

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "importBatchId" TEXT,
ADD COLUMN     "origin" "TeamOrigin" NOT NULL DEFAULT 'REGISTRATION';

-- CreateTable
CREATE TABLE "ImportBatch" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT,
    "kind" "ImportKind" NOT NULL,
    "format" "ImportFormat" NOT NULL,
    "stageId" TEXT,
    "allowCorrections" BOOLEAN NOT NULL DEFAULT false,
    "status" "ImportStatus" NOT NULL DEFAULT 'PREVIEW',
    "activeKey" TEXT,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "committedAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "revertedAt" TIMESTAMP(3),
    "stateVersion" TEXT NOT NULL,
    "fileSha256" CHAR(64) NOT NULL,
    "fileSize" INTEGER NOT NULL,
    "rowCount" INTEGER NOT NULL,
    "errorCount" INTEGER NOT NULL,
    "summary" JSONB NOT NULL,
    "rows" JSONB,

    CONSTRAINT "ImportBatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ImportBatch_activeKey_key" ON "ImportBatch"("activeKey");

-- CreateIndex
CREATE INDEX "ImportBatch_tournamentId_idx" ON "ImportBatch"("tournamentId");

-- CreateIndex
CREATE INDEX "ImportBatch_status_expiresAt_idx" ON "ImportBatch"("status", "expiresAt");

-- CreateIndex
CREATE INDEX "ImportBatch_createdById_idx" ON "ImportBatch"("createdById");

-- CreateIndex
CREATE INDEX "Team_importBatchId_idx" ON "Team"("importBatchId");

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_importBatchId_fkey" FOREIGN KEY ("importBatchId") REFERENCES "ImportBatch"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Contraintes ajoutées à la main
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_counts_check"
  CHECK ("fileSize" >= 0 AND "rowCount" >= 0 AND "errorCount" >= 0);
ALTER TABLE "ImportBatch" ADD CONSTRAINT "ImportBatch_activeKey_check"
  CHECK ("status" = 'PREVIEW' OR "activeKey" IS NULL);
