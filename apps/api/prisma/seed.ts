/**
 * Données de démonstration : un jeu, ses statistiques, un tournoi vide et un modèle de tournoi.
 * Le simulateur (apps/simulator) remplira ensuite joueurs, matchs et pronostics.
 */
import { PrismaClient } from "@prisma/client";

const prisma = new PrismaClient();

async function main(): Promise<void> {
  const game = await prisma.game.upsert({
    where: { name: "FPS 5v5" },
    update: {},
    create: {
      name: "FPS 5v5",
      statistics: {
        create: [
          {
            key: "map",
            label: "Carte",
            kind: "CHOICE",
            choices: ["Dépôt", "Port", "Usine", "Citadelle"],
          },
          { key: "kills", label: "Kills", kind: "NUMBER", choices: [] },
          { key: "mvp", label: "MVP de la manche", kind: "PLAYER", choices: [] },
        ],
      },
    },
  });
  console.info(`Jeu de démonstration prêt : ${game.name}`);

  // Réglages communs au tournoi et au modèle de démo, au format normalisé de l'API
  // (tournaments.schemas.ts, docs/tournament-formats.md)
  const swiss = {
    format: "swiss",
    settings: {
      rounds: 4,
      bestOf: 1,
      tiebreakers: ["buchholz", "head_to_head"],
      seeding: "auto",
      stations: null,
      qualifiers: 8,
    },
  };
  const playoffs = {
    format: "single_elimination",
    settings: { bestOf: 3, finalBestOf: 5, seeding: "auto", stations: null, qualifiers: null },
  };

  const tournamentName = "Coupe de démonstration 5v5";
  // Pas de clé unique sur le nom d'un tournoi interne : on vérifie avant de créer
  if (!(await prisma.tournament.findFirst({ where: { name: tournamentName } }))) {
    await prisma.tournament.create({
      data: {
        name: tournamentName,
        gameId: game.id,
        startsAt: new Date("2027-01-23T09:00:00Z"),
        endsAt: new Date("2027-01-23T19:00:00Z"),
        location: "ONSITE",
        isPublic: true,
        teamSizeMin: 5,
        teamSize: 5,
        maxSubs: 1,
        capacity: 16,
        description: "Tournoi fictif pour la démonstration.",
        stages: {
          create: [
            { order: 1, format: "SWISS", settings: swiss.settings },
            { order: 2, format: "SINGLE_ELIMINATION", settings: playoffs.settings },
          ],
        },
      },
    });
  }
  console.info(`Tournoi de démonstration prêt : ${tournamentName}`);

  const template = await prisma.tournamentTemplate.upsert({
    where: { name: "Suisse puis élimination, 5v5" },
    update: {},
    create: {
      name: "Suisse puis élimination, 5v5",
      gameId: game.id,
      config: {
        location: "onsite",
        visibility: "public",
        participantMode: "team",
        teamSize: { min: 5, max: 5 },
        maxSubs: 1,
        capacity: 16,
        description: null,
        rules: null,
        stages: [swiss, playoffs],
      },
    },
  });
  console.info(`Modèle de tournoi prêt : ${template.name}`);
}

main()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => void prisma.$disconnect());
