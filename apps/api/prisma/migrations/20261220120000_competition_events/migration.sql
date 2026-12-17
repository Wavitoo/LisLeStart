-- Événements d'équipe (#45) : disqualification, réintégration, retard. Détail : docs/data-model.md
-- et docs/tournament-formats.md (« Forfaits et disqualifications »).
--
-- Aucune table existante n'est modifiée, aucune donnée n'est réécrite. Le type enum est NOUVEAU
-- (CREATE TYPE) : il peut être utilisé dans la même transaction, contrairement à
-- ALTER TYPE … ADD VALUE (voir la migration du check-in, #32). Le forfait d'un match n'a besoin
-- d'aucune migration : c'est un ResultEvent (ENTERED ou CORRECTED, payload « outcome ») et le
-- statut FORFEIT existe déjà.
--
-- Ajout seul : le client de l'application refuse toute modification ou suppression (comme
-- ResultEvent) ; la base refuse en plus toute modification (trigger ci-dessous). La suppression
-- reste possible pour la cascade d'un tournoi supprimé.
--
-- Retour arrière manuel :
--   DROP TRIGGER competition_event_no_update ON "CompetitionEvent";
--   DROP FUNCTION competition_event_no_update();
--   DROP TABLE "CompetitionEvent";
--   DROP TYPE "CompetitionEventType";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261220120000_competition_events';

-- CreateEnum
CREATE TYPE "CompetitionEventType" AS ENUM ('DISQUALIFIED', 'REINSTATED', 'LATE');

-- CreateTable
CREATE TABLE "CompetitionEvent" (
    "id" TEXT NOT NULL,
    "tournamentId" TEXT NOT NULL,
    "stageId" TEXT,
    "teamId" TEXT NOT NULL,
    "matchId" TEXT,
    "type" "CompetitionEventType" NOT NULL,
    "payload" JSONB NOT NULL,
    "actorId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CompetitionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CompetitionEvent_tournamentId_createdAt_idx" ON "CompetitionEvent"("tournamentId", "createdAt");

-- CreateIndex
CREATE INDEX "CompetitionEvent_stageId_idx" ON "CompetitionEvent"("stageId");

-- CreateIndex
CREATE INDEX "CompetitionEvent_teamId_idx" ON "CompetitionEvent"("teamId");

-- CreateIndex
CREATE INDEX "CompetitionEvent_matchId_idx" ON "CompetitionEvent"("matchId");

-- CreateIndex
CREATE INDEX "CompetitionEvent_actorId_idx" ON "CompetitionEvent"("actorId");

-- AddForeignKey
ALTER TABLE "CompetitionEvent" ADD CONSTRAINT "CompetitionEvent_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionEvent" ADD CONSTRAINT "CompetitionEvent_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "Stage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionEvent" ADD CONSTRAINT "CompetitionEvent_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionEvent" ADD CONSTRAINT "CompetitionEvent_matchId_fkey" FOREIGN KEY ("matchId") REFERENCES "Match"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CompetitionEvent" ADD CONSTRAINT "CompetitionEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;


-- Un événement d'équipe ne se modifie jamais : une correction est un nouvel événement.
CREATE FUNCTION competition_event_no_update() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'CompetitionEvent est en ajout seul : % refusé', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER competition_event_no_update
  BEFORE UPDATE ON "CompetitionEvent"
  FOR EACH ROW EXECUTE FUNCTION competition_event_no_update();
