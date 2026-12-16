-- Équipes avec capitaine et invitations par lien (#31). Détail : docs/teams.md et docs/data-model.md.
--
-- Rattrapage des équipes existantes (équipes solo de #30, équipes importées) :
--   - TeamMember.tournamentId = tournoi de l'équipe ; role = SUBSTITUTE si isSub, sinon STARTER ;
--   - Team.captainId = membre isCaptain, sinon l'unique membre (équipe solo), sinon null (importée) ;
--   - Team.nameKey reste null : seules les équipes créées par un capitaine (#31) ont un nom unique.
--     Aucune collision possible (les pseudos des équipes solo ne sont pas uniques, c'est voulu).
-- Un joueur dans deux équipes d'un même tournoi, ou une équipe avec deux inscriptions, fait
-- échouer la migration avec un message clair : rien n'est supprimé en silence.
--
-- Retour arrière manuel (efface les invitations, les capitaines et les rôles) :
--   DROP TRIGGER team_roster ON "TeamMember";
--   DROP FUNCTION team_roster_check();
--   DROP TABLE "TeamInvite";
--   ALTER TABLE "TeamMember" ADD COLUMN "isCaptain" BOOLEAN NOT NULL DEFAULT false,
--     ADD COLUMN "isSub" BOOLEAN NOT NULL DEFAULT false;
--   UPDATE "TeamMember" m SET "isSub" = (m."role" = 'SUBSTITUTE'),
--     "isCaptain" = EXISTS (SELECT 1 FROM "Team" t WHERE t.id = m."teamId" AND t."captainId" = m."userId");
--   ALTER TABLE "TeamMember" DROP CONSTRAINT "TeamMember_teamId_tournamentId_fkey";
--   DROP INDEX "TeamMember_tournamentId_userId_key";
--   ALTER TABLE "TeamMember" DROP COLUMN "tournamentId", DROP COLUMN "role", DROP COLUMN "joinedAt";
--   ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_teamId_fkey" FOREIGN KEY ("teamId")
--     REFERENCES "Team"("id") ON DELETE CASCADE ON UPDATE CASCADE;
--   DROP INDEX "Team_id_tournamentId_key", "Team_tournamentId_nameKey_key", "Team_captainId_idx",
--     "Registration_teamId_key";
--   CREATE INDEX "Registration_teamId_idx" ON "Registration"("teamId");
--   ALTER TABLE "Team" DROP COLUMN "captainId", DROP COLUMN "nameKey";
--   DROP TYPE "TeamMemberRole";
--   DELETE FROM "_prisma_migrations" WHERE migration_name = '20261218120000_teams';

-- CreateEnum
CREATE TYPE "TeamMemberRole" AS ENUM ('STARTER', 'SUBSTITUTE');

-- AlterTable : colonnes ajoutées nullables, remplies, puis rendues obligatoires
ALTER TABLE "Team" ADD COLUMN "captainId" TEXT,
ADD COLUMN "nameKey" TEXT;

ALTER TABLE "TeamMember" ADD COLUMN "joinedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
ADD COLUMN "role" "TeamMemberRole" NOT NULL DEFAULT 'STARTER',
ADD COLUMN "tournamentId" TEXT;

-- Rattrapage
UPDATE "TeamMember" m SET "tournamentId" = t."tournamentId" FROM "Team" t WHERE t.id = m."teamId";
UPDATE "TeamMember" SET "role" = 'SUBSTITUTE' WHERE "isSub";

UPDATE "Team" t SET "captainId" = m."userId"
  FROM "TeamMember" m WHERE m."teamId" = t.id AND m."isCaptain";
UPDATE "Team" t SET "captainId" = (SELECT m."userId" FROM "TeamMember" m WHERE m."teamId" = t.id)
  WHERE t."captainId" IS NULL
    AND (SELECT count(*) FROM "TeamMember" m WHERE m."teamId" = t.id) = 1;

DO $$
DECLARE
  duplicates integer;
BEGIN
  SELECT count(*) INTO duplicates FROM (
    SELECT 1 FROM "TeamMember" GROUP BY "tournamentId", "userId" HAVING count(*) > 1
  ) d;
  IF duplicates > 0 THEN
    RAISE EXCEPTION 'Migration #31 : % joueur(s) dans plusieurs équipes d''un même tournoi ; à corriger avant de migrer', duplicates;
  END IF;
  SELECT count(*) INTO duplicates FROM (
    SELECT 1 FROM "Registration" WHERE "teamId" IS NOT NULL GROUP BY "teamId" HAVING count(*) > 1
  ) d;
  IF duplicates > 0 THEN
    RAISE EXCEPTION 'Migration #31 : % équipe(s) avec plusieurs inscriptions ; à corriger avant de migrer', duplicates;
  END IF;
END $$;

ALTER TABLE "TeamMember" ALTER COLUMN "tournamentId" SET NOT NULL;
ALTER TABLE "TeamMember" DROP COLUMN "isCaptain",
DROP COLUMN "isSub";

-- DropForeignKey : remplacée par la clé composite (teamId, tournamentId)
ALTER TABLE "TeamMember" DROP CONSTRAINT "TeamMember_teamId_fkey";

-- DropIndex : couvert par l'index unique ci-dessous
DROP INDEX "Registration_teamId_idx";

-- CreateTable
CREATE TABLE "TeamInvite" (
    "id" TEXT NOT NULL,
    "teamId" TEXT,
    "tournamentId" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "role" "TeamMemberRole" NOT NULL,
    "maxUses" INTEGER NOT NULL,
    "usesCount" INTEGER NOT NULL DEFAULT 0,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "TeamInvite_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "TeamInvite_tokenHash_key" ON "TeamInvite"("tokenHash");

-- CreateIndex
CREATE INDEX "TeamInvite_teamId_idx" ON "TeamInvite"("teamId");

-- CreateIndex
CREATE INDEX "TeamInvite_tournamentId_idx" ON "TeamInvite"("tournamentId");

-- CreateIndex
CREATE INDEX "Team_captainId_idx" ON "Team"("captainId");

-- CreateIndex
CREATE UNIQUE INDEX "Team_tournamentId_nameKey_key" ON "Team"("tournamentId", "nameKey");

-- CreateIndex
CREATE UNIQUE INDEX "Team_id_tournamentId_key" ON "Team"("id", "tournamentId");

-- CreateIndex
CREATE UNIQUE INDEX "TeamMember_tournamentId_userId_key" ON "TeamMember"("tournamentId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "Registration_teamId_key" ON "Registration"("teamId");

-- AddForeignKey
ALTER TABLE "Team" ADD CONSTRAINT "Team_captainId_fkey" FOREIGN KEY ("captainId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamMember" ADD CONSTRAINT "TeamMember_teamId_tournamentId_fkey" FOREIGN KEY ("teamId", "tournamentId") REFERENCES "Team"("id", "tournamentId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_teamId_fkey" FOREIGN KEY ("teamId") REFERENCES "Team"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_tournamentId_fkey" FOREIGN KEY ("tournamentId") REFERENCES "Tournament"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Usages d'un lien : au moins un, jamais au-delà du maximum.
ALTER TABLE "TeamInvite" ADD CONSTRAINT "TeamInvite_uses_check"
  CHECK ("maxUses" >= 1 AND "usesCount" >= 0 AND "usesCount" <= "maxUses");

-- Filet de sécurité : jamais plus de titulaires que Tournament.teamSize ni de remplaçants que
-- maxSubs. La garantie en concurrence vient du verrou de l'API (tournoi puis équipe, FOR UPDATE) ;
-- ce trigger, vérifié à la validation de la transaction, arrête un chemin de code qui l'oublierait.
CREATE FUNCTION team_roster_check() RETURNS trigger AS $$
DECLARE
  max_starters integer;
  max_subs integer;
  starters integer;
  subs integer;
BEGIN
  SELECT "teamSize", "maxSubs" INTO max_starters, max_subs
    FROM "Tournament" WHERE "id" = NEW."tournamentId";
  SELECT count(*) FILTER (WHERE "role" = 'STARTER'), count(*) FILTER (WHERE "role" = 'SUBSTITUTE')
    INTO starters, subs FROM "TeamMember" WHERE "teamId" = NEW."teamId";
  IF starters > max_starters OR subs > max_subs THEN
    RAISE EXCEPTION 'TeamMember : % titulaires et % remplaçants pour % et % autorisés',
      starters, subs, max_starters, max_subs
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;

CREATE CONSTRAINT TRIGGER team_roster
  AFTER INSERT OR UPDATE OF "role" ON "TeamMember"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION team_roster_check();
