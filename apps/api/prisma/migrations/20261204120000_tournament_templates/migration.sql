-- AlterTable
ALTER TABLE "Tournament" ADD COLUMN     "teamSizeMin" INTEGER NOT NULL DEFAULT 1;

-- CreateTable
CREATE TABLE "TournamentTemplate" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "gameId" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TournamentTemplate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TournamentTemplate_name_key" ON "TournamentTemplate"("name");

-- CreateIndex
CREATE INDEX "TournamentTemplate_gameId_idx" ON "TournamentTemplate"("gameId");

-- AddForeignKey
ALTER TABLE "TournamentTemplate" ADD CONSTRAINT "TournamentTemplate_gameId_fkey" FOREIGN KEY ("gameId") REFERENCES "Game"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Filet de sécurité en base (ajouté à la main) : tailles d'équipe cohérentes quel que soit le code
-- qui écrit. Le plafond de 20 et capacity >= 1 restent validés par l'API (un import peut différer).
ALTER TABLE "Tournament" ADD CONSTRAINT "Tournament_teamSize_check"
  CHECK ("teamSizeMin" >= 1 AND "teamSizeMin" <= "teamSize");
ALTER TABLE "Tournament" ADD CONSTRAINT "Tournament_maxSubs_check" CHECK ("maxSubs" >= 0);
