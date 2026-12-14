-- Pronostics d'arbre complet (#53) : mode de pronostic par phase et table BracketPrediction.
-- Retour arrière (manuel, Prisma ne génère pas de migration inverse) :
--   DROP TABLE "BracketPrediction";
--   ALTER TABLE "Stage" DROP COLUMN "predictionMode";
--   DROP TYPE "PredictionMode";

-- CreateEnum
CREATE TYPE "PredictionMode" AS ENUM ('MATCH', 'BRACKET', 'BOTH');

-- AlterTable
ALTER TABLE "Stage" ADD COLUMN     "predictionMode" "PredictionMode" NOT NULL DEFAULT 'MATCH';

-- CreateTable
CREATE TABLE "BracketPrediction" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "stageId" TEXT NOT NULL,
    "picks" JSONB NOT NULL,
    "points" INTEGER,
    "pointsBreakdown" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BracketPrediction_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BracketPrediction_stageId_idx" ON "BracketPrediction"("stageId");

-- CreateIndex
CREATE UNIQUE INDEX "BracketPrediction_userId_stageId_key" ON "BracketPrediction"("userId", "stageId");

-- AddForeignKey
ALTER TABLE "BracketPrediction" ADD CONSTRAINT "BracketPrediction_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BracketPrediction" ADD CONSTRAINT "BracketPrediction_stageId_fkey" FOREIGN KEY ("stageId") REFERENCES "Stage"("id") ON DELETE CASCADE ON UPDATE CASCADE;

