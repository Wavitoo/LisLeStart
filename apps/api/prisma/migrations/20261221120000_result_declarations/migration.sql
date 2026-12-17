-- Déclaration des résultats par les joueurs, litiges et preuves (#44). Détail :
-- docs/results-disputes.md et docs/data-model.md.
--
-- Aucune table existante n'est modifiée, aucune donnée n'est réécrite : 4 tables et 5 types enum
-- NOUVEAUX (CREATE TYPE, utilisables dans la même transaction, contrairement à
-- ALTER TYPE … ADD VALUE). Le statut DISPUTED de Match et les types DECLARED et CONFIRMED de
-- ResultEvent existent déjà : un litige vit dans "Dispute", jamais dans Match.status.
--
-- Contraintes ajoutées à la main (Prisma ne sait pas les décrire) :
--   - une seule déclaration ACTIVE par camp et par match (index unique partiel) ;
--   - un seul litige OPEN par match (index unique partiel) ;
--   - une preuve est soit un fichier (clé, type, taille, empreinte), soit un lien https ;
--   - textes non vides, types de fichier limités à PNG, JPEG et WebP.
--
-- Retour arrière manuel (supprime aussi les déclarations, litiges et preuves enregistrés ;
-- supprimer ensuite les fichiers du stockage des preuves) :
--   DROP TABLE "DisputeEvidence";
--   DROP TABLE "DisputeStatement";
--   DROP TABLE "ResultDeclaration";
--   DROP TABLE "Dispute";
--   DROP TYPE "EvidenceKind";
--   DROP TYPE "DisputeDecision";
--   DROP TYPE "DisputeTrigger";
--   DROP TYPE "DisputeStatus";
--   DROP TYPE "DeclarationStatus";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261221120000_result_declarations';

-- CreateEnum
CREATE TYPE "DeclarationStatus" AS ENUM ('ACTIVE', 'CONFIRMED', 'WITHDRAWN', 'SUPERSEDED', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "DisputeStatus" AS ENUM ('OPEN', 'RESOLVED', 'SUPERSEDED');

-- CreateEnum
CREATE TYPE "DisputeTrigger" AS ENUM ('CONFLICT', 'CONTEST');

-- CreateEnum
CREATE TYPE "DisputeDecision" AS ENUM ('ACCEPT_DECLARATION', 'SET_RESULT', 'FORFEIT', 'REPLAY');

-- CreateEnum
CREATE TYPE "EvidenceKind" AS ENUM ('FILE', 'LINK');

-- CreateTable
CREATE TABLE "ResultDeclaration" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "declaredById" TEXT,
    "payload" JSONB NOT NULL,
    "status" "DeclarationStatus" NOT NULL DEFAULT 'ACTIVE',
    "disputeId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "closedAt" TIMESTAMP(3),

    CONSTRAINT "ResultDeclaration_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Dispute" (
    "id" TEXT NOT NULL,
    "matchId" TEXT NOT NULL,
    "trigger" "DisputeTrigger" NOT NULL,
    "openedById" TEXT,
    "openedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "status" "DisputeStatus" NOT NULL DEFAULT 'OPEN',
    "differences" JSONB NOT NULL DEFAULT '[]',
    "decision" "DisputeDecision",
    "decidedTeamId" TEXT,
    "resolvedById" TEXT,
    "resolvedAt" TIMESTAMP(3),
    "resolutionNote" VARCHAR(2000),
    "resultEventId" TEXT,

    CONSTRAINT "Dispute_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DisputeStatement" (
    "id" TEXT NOT NULL,
    "disputeId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "authorId" TEXT,
    "text" VARCHAR(2000) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DisputeStatement_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DisputeEvidence" (
    "id" TEXT NOT NULL,
    "disputeId" TEXT NOT NULL,
    "teamId" TEXT NOT NULL,
    "uploadedById" TEXT,
    "kind" "EvidenceKind" NOT NULL,
    "storageKey" TEXT,
    "mime" TEXT,
    "size" INTEGER,
    "sha256" TEXT,
    "width" INTEGER,
    "height" INTEGER,
    "url" VARCHAR(2048),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3),

    CONSTRAINT "DisputeEvidence_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ResultDeclaration_matchId_status_idx" ON "ResultDeclaration"("matchId", "status");

-- CreateIndex
CREATE INDEX "ResultDeclaration_teamId_idx" ON "ResultDeclaration"("teamId");

-- CreateIndex
CREATE INDEX "ResultDeclaration_declaredById_idx" ON "ResultDeclaration"("declaredById");

-- CreateIndex
CREATE INDEX "ResultDeclaration_disputeId_idx" ON "ResultDeclaration"("disputeId");

-- CreateIndex
CREATE INDEX "Dispute_matchId_idx" ON "Dispute"("matchId");

-- CreateIndex
CREATE INDEX "Dispute_status_openedAt_idx" ON "Dispute"("status", "openedAt");

-- CreateIndex
CREATE INDEX "Dispute_openedById_idx" ON "Dispute"("openedById");

-- CreateIndex
CREATE INDEX "Dispute_resolvedById_idx" ON "Dispute"("resolvedById");

-- CreateIndex
CREATE INDEX "Dispute_decidedTeamId_idx" ON "Dispute"("decidedTeamId");

-- CreateIndex
CREATE INDEX "Dispute_resultEventId_idx" ON "Dispute"("resultEventId");

-- CreateIndex
CREATE INDEX "DisputeStatement_teamId_idx" ON "DisputeStatement"("teamId");

-- CreateIndex
CREATE INDEX "DisputeStatement_authorId_idx" ON "DisputeStatement"("authorId");

-- CreateIndex
CREATE UNIQUE INDEX "DisputeStatement_disputeId_teamId_key" ON "DisputeStatement"("disputeId", "teamId");

-- CreateIndex
CREATE UNIQUE INDEX "DisputeEvidence_storageKey_key" ON "DisputeEvidence"("storageKey");

-- CreateIndex
CREATE INDEX "DisputeEvidence_disputeId_teamId_idx" ON "DisputeEvidence"("disputeId", "teamId");

-- CreateIndex
CREATE INDEX "DisputeEvidence_teamId_idx" ON "DisputeEvidence"("teamId");

-- CreateIndex
CREATE INDEX "DisputeEvidence_uploadedById_idx" ON "DisputeEvidence"("uploadedById");

-- CreateIndex
CREATE INDEX "DisputeEvidence_expiresAt_idx" ON "DisputeEvidence"("expiresAt");

-- AddForeignKey
ALTER TABLE "ResultDeclaration" ADD CONSTRAINT "ResultDeclaration_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResultDeclaration" ADD CONSTRAINT "ResultDeclaration_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResultDeclaration" ADD CONSTRAINT "ResultDeclaration_declaredById_fkey" FOREIGN KEY ("declaredById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResultDeclaration" ADD CONSTRAINT "ResultDeclaration_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "Dispute"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_openedById_fkey" FOREIGN KEY ("openedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_decidedTeamId_fkey" FOREIGN KEY ("decidedTeamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_resolvedById_fkey" FOREIGN KEY ("resolvedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_resultEventId_fkey" FOREIGN KEY ("resultEventId") REFERENCES "ResultEvent"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DisputeStatement" ADD CONSTRAINT "DisputeStatement_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "Dispute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DisputeStatement" ADD CONSTRAINT "DisputeStatement_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DisputeStatement" ADD CONSTRAINT "DisputeStatement_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DisputeEvidence" ADD CONSTRAINT "DisputeEvidence_disputeId_fkey" FOREIGN KEY ("disputeId") REFERENCES "Dispute"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DisputeEvidence" ADD CONSTRAINT "DisputeEvidence_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DisputeEvidence" ADD CONSTRAINT "DisputeEvidence_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Une seule déclaration en vigueur par camp et par match : deux déclarations simultanées d'un
-- même camp ne peuvent pas coexister, même si l'application se trompait.
CREATE UNIQUE INDEX "ResultDeclaration_one_active_per_team"
  ON "ResultDeclaration"("matchId", "teamId") WHERE "status" = 'ACTIVE';

-- Un seul litige ouvert par match.
CREATE UNIQUE INDEX "Dispute_one_open_per_match"
  ON "Dispute"("matchId") WHERE "status" = 'OPEN';

-- Une décision a toujours son auteur, sa date et sa note.
ALTER TABLE "Dispute" ADD CONSTRAINT "Dispute_resolution_check" CHECK (
  ("status" = 'OPEN' AND "decision" IS NULL AND "resolvedAt" IS NULL)
  OR ("status" = 'RESOLVED' AND "decision" IS NOT NULL AND "resolvedAt" IS NOT NULL
      AND char_length(btrim("resolutionNote")) > 0)
  OR ("status" = 'SUPERSEDED' AND "decision" IS NULL AND "resolvedAt" IS NOT NULL)
);

ALTER TABLE "DisputeStatement" ADD CONSTRAINT "DisputeStatement_text_check"
  CHECK (char_length(btrim("text")) > 0);

-- Fichier : clé, type détecté, taille et empreinte, sans lien. Lien : https seulement, sans fichier.
ALTER TABLE "DisputeEvidence" ADD CONSTRAINT "DisputeEvidence_kind_check" CHECK (
  ("kind" = 'FILE'
    AND "storageKey" IS NOT NULL AND "url" IS NULL
    AND "mime" IN ('image/png', 'image/jpeg', 'image/webp')
    AND "size" > 0 AND "sha256" ~ '^[0-9a-f]{64}$')
  OR ("kind" = 'LINK'
    AND "url" LIKE 'https://%' AND "storageKey" IS NULL AND "mime" IS NULL
    AND "size" IS NULL AND "sha256" IS NULL)
);
