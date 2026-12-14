-- Issue #57 : synchronisation des tournois importés depuis start.gg.
-- - TournamentSync : état persistant par tournoi (reprise après redémarrage), sans aucun secret ;
-- - ResultEventType VOIDED : résultat retiré par la source, en ajout seul (ADR 0005) ;
-- - sourceRemovedAt (Team, Match) : retrait à la source répercuté sans supprimer de pronostic.
-- Colonnes facultatives et table nouvelle : aucune donnée existante n'est modifiée.

-- CreateEnum
CREATE TYPE "SyncStatus" AS ENUM ('INACTIVE', 'RUNNING', 'WAITING_RETRY', 'PAUSED', 'TOKEN_REJECTED', 'FINISHED');

-- AlterEnum
ALTER TYPE "ResultEventType" ADD VALUE 'VOIDED';

-- AlterTable
ALTER TABLE "Team" ADD COLUMN     "sourceRemovedAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "sourceRemovedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "TournamentSync" (
    "tournamentId" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "forceWindow" BOOLEAN NOT NULL DEFAULT false,
    "status" "SyncStatus" NOT NULL DEFAULT 'INACTIVE',
    "intervalSeconds" INTEGER NOT NULL,
    "baseIntervalSeconds" INTEGER NOT NULL,
    "lastAttemptAt" TIMESTAMP(3),
    "lastSuccessAt" TIMESTAMP(3),
    "lastFullPassAt" TIMESTAMP(3),
    "nextRunAt" TIMESTAMP(3),
    "lastManualRunAt" TIMESTAMP(3),
    "consecutiveFailures" INTEGER NOT NULL DEFAULT 0,
    "circuitOpenedAt" TIMESTAMP(3),
    "lastErrorCode" TEXT,
    "cursorUpdatedAfter" TIMESTAMP(3),
    "finalPassDone" BOOLEAN NOT NULL DEFAULT false,
    "requestsLastRun" INTEGER NOT NULL DEFAULT 0,
    "requestsTotal" INTEGER NOT NULL DEFAULT 0,
    "cacheHitsLastRun" INTEGER NOT NULL DEFAULT 0,
    "staleServedAt" TIMESTAMP(3),
    "staleAgeSeconds" INTEGER,
    "warnings" JSONB NOT NULL DEFAULT '[]',
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "TournamentSync_pkey" PRIMARY KEY ("tournamentId")
);

-- CreateIndex
CREATE INDEX "TournamentSync_enabled_nextRunAt_idx" ON "TournamentSync"("enabled", "nextRunAt");

-- AddForeignKey
ALTER TABLE "TournamentSync" ADD CONSTRAINT "TournamentSync_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

