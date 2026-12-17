-- Planification, postes, appel des matchs et notifications (#46). Détail : docs/schedule.md,
-- docs/notifications.md et docs/data-model.md.
--
-- Aucune donnée existante n'est réécrite. Lignes existantes :
--   - Match : nouvelles colonnes nulles, callCount = 0 ; scheduledAt et startedAt inchangés ;
--     lockedAt null (le verrou des pronostics reste exactement celui de #54) ;
--   - Tournament : timezone = 'Europe/Paris' (affichage seulement, les dates restent en UTC) ;
--   - Game : defaultMatchDurationMinutes null (constante de l'API).
-- 4 tables et 3 types enum NOUVEAUX (CREATE TYPE, utilisables dans la même transaction).
--
-- Contraintes ajoutées à la main : durées strictement positives, nombre d'appels positif ou
-- nul, nom de poste non vide, tentatives de livraison positives ou nulles.
--
-- Retour arrière manuel (supprime les horaires de tour, postes, notifications et appareils) :
--   ALTER TABLE "Match" DROP CONSTRAINT "Match_stationId_fkey";
--   DROP TABLE "DeviceToken";
--   DROP TABLE "Notification";
--   DROP TABLE "Station";
--   DROP TABLE "RoundSchedule";
--   ALTER TABLE "Match" DROP COLUMN "callCount", DROP COLUMN "calledAt",
--     DROP COLUMN "estimatedDurationMinutes", DROP COLUMN "lockedAt",
--     DROP COLUMN "scheduleSource", DROP COLUMN "stationId";
--   ALTER TABLE "Tournament" DROP COLUMN "timezone";
--   ALTER TABLE "Game" DROP COLUMN "defaultMatchDurationMinutes";
--   DROP TYPE "DevicePlatform";
--   DROP TYPE "StationKind";
--   DROP TYPE "ScheduleSource";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261222120000_schedule_notifications';
-- Attention : supprimer lockedAt rouvrirait les pronostics des matchs reprogrammés après leur
-- verrou ; à ne faire qu'avant la mise en service.

-- CreateEnum
CREATE TYPE "ScheduleSource" AS ENUM ('ROUND', 'MANUAL');

-- CreateEnum
CREATE TYPE "StationKind" AS ENUM ('POSTE', 'TABLE', 'TERRAIN', 'AUTRE');

-- CreateEnum
CREATE TYPE "DevicePlatform" AS ENUM ('ANDROID');

-- AlterTable
ALTER TABLE "Game" ADD COLUMN     "defaultMatchDurationMinutes" INTEGER;

-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN     "timezone" TEXT NOT NULL DEFAULT 'Europe/Paris';

-- AlterTable
ALTER TABLE "Match" ADD COLUMN     "callCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "calledAt" TIMESTAMP(3),
ADD COLUMN     "estimatedDurationMinutes" INTEGER,
ADD COLUMN     "lockedAt" TIMESTAMP(3),
ADD COLUMN     "scheduleSource" "ScheduleSource",
ADD COLUMN     "stationId" TEXT;

-- CreateTable
CREATE TABLE "RoundSchedule" (
    "id" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "round" INTEGER NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "durationMinutes" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RoundSchedule_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Station" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "name" VARCHAR(60) NOT NULL,
    "nameKey" VARCHAR(60) NOT NULL,
    "kind" "StationKind" NOT NULL DEFAULT 'POSTE',
    "note" VARCHAR(200),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "order" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Station_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Notification" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" VARCHAR(40) NOT NULL,
    "payload" JSONB NOT NULL,
    "dedupeKey" VARCHAR(200),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "readAt" TIMESTAMP(3),
    "deliveredAt" TIMESTAMP(3),
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "nextAttemptAt" TIMESTAMP(3),

    CONSTRAINT "Notification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "DeviceToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" VARCHAR(255) NOT NULL,
    "platform" "DevicePlatform" NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeviceToken_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RoundSchedule_stageId_round_key" ON "RoundSchedule"("stageId", "round");

-- CreateIndex
CREATE INDEX "Station_tournamentId_order_idx" ON "Station"("tournamentId", "order");

-- CreateIndex
CREATE UNIQUE INDEX "Station_tournamentId_nameKey_key" ON "Station"("tournamentId", "nameKey");

-- CreateIndex
CREATE INDEX "Notification_userId_createdAt_id_idx" ON "Notification"("userId", "createdAt", "id");

-- CreateIndex
CREATE INDEX "Notification_deliveredAt_nextAttemptAt_idx" ON "Notification"("deliveredAt", "nextAttemptAt");

-- CreateIndex
CREATE INDEX "Notification_createdAt_idx" ON "Notification"("createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Notification_userId_dedupeKey_key" ON "Notification"("userId", "dedupeKey");

-- CreateIndex
CREATE UNIQUE INDEX "DeviceToken_token_key" ON "DeviceToken"("token");

-- CreateIndex
CREATE INDEX "DeviceToken_userId_idx" ON "DeviceToken"("userId");

-- CreateIndex
CREATE INDEX "Match_stationId_idx" ON "Match"("stationId");

-- AddForeignKey
ALTER TABLE "Match" ADD CONSTRAINT "Match_stationId_fkey" FOREIGN KEY ("stationId") REFERENCES "Station"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "RoundSchedule" ADD CONSTRAINT "RoundSchedule_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "Stage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Station" ADD CONSTRAINT "Station_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DeviceToken" ADD CONSTRAINT "DeviceToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Contraintes (à la main)
ALTER TABLE "Match" ADD CONSTRAINT "Match_estimatedDurationMinutes_check" CHECK ("estimatedDurationMinutes" IS NULL OR "estimatedDurationMinutes" > 0);
ALTER TABLE "Match" ADD CONSTRAINT "Match_callCount_check" CHECK ("callCount" >= 0);
ALTER TABLE "Game" ADD CONSTRAINT "Game_defaultMatchDurationMinutes_check" CHECK ("defaultMatchDurationMinutes" IS NULL OR "defaultMatchDurationMinutes" > 0);
ALTER TABLE "RoundSchedule" ADD CONSTRAINT "RoundSchedule_durationMinutes_check" CHECK ("durationMinutes" IS NULL OR "durationMinutes" > 0);
ALTER TABLE "Station" ADD CONSTRAINT "Station_name_check" CHECK (length(btrim("name")) > 0 AND length("nameKey") > 0);
ALTER TABLE "Notification" ADD CONSTRAINT "Notification_attempts_check" CHECK ("attempts" >= 0);
