/**
 * Fichiers modèles de l'import (#47), servis par GET /import-templates/:file : en-tête et lignes
 * d'exemple FICTIVES (aucune donnée réelle). Les mêmes exemples figurent dans docs/import.md ;
 * un test vérifie que chacun passe l'analyse (si la doc se trompe, le test échoue).
 */
import type { ImportKind } from "@lislestart/shared";

export const TEMPLATES: Record<string, { kind: ImportKind; mime: string; body: string }> = {
  "participants.csv": {
    kind: "participants",
    mime: "text/csv; charset=utf-8",
    body: [
      "name,seed,external_ref,checked_in",
      "Exemple Alpha,1,EX-001,true",
      "Exemple Bravo,2,EX-002,true",
      "Exemple Charlie,,EX-003,false",
      "Exemple Delta,,,",
      "",
    ].join("\r\n"),
  },
  "participants.json": {
    kind: "participants",
    mime: "application/json; charset=utf-8",
    body: `${JSON.stringify(
      {
        format: "lislestart.import",
        version: 1,
        kind: "participants",
        participants: [
          { name: "Exemple Alpha", seed: 1, externalRef: "EX-001", checkedIn: true },
          { name: "Exemple Bravo", seed: 2, externalRef: "EX-002", checkedIn: true },
          { name: "Exemple Charlie", externalRef: "EX-003" },
          { name: "Exemple Delta" },
        ],
      },
      null,
      2,
    )}\n`,
  },
  "seeding.csv": {
    kind: "seeding",
    mime: "text/csv; charset=utf-8",
    body: ["rank,team", "1,EX-001", "2,EX-002", "3,Exemple Charlie", "4,Exemple Delta", ""].join(
      "\r\n",
    ),
  },
  "seeding.json": {
    kind: "seeding",
    mime: "application/json; charset=utf-8",
    body: `${JSON.stringify(
      {
        format: "lislestart.import",
        version: 1,
        kind: "seeding",
        order: [
          { rank: 1, team: "EX-001" },
          { rank: 2, team: "EX-002" },
          { rank: 3, team: "Exemple Charlie" },
          { rank: 4, team: "Exemple Delta" },
        ],
      },
      null,
      2,
    )}\n`,
  },
  "results.csv": {
    kind: "results",
    mime: "text/csv; charset=utf-8",
    body: [
      "bracket,round,match,winner,score,games,forfeit",
      "winners,1,1,Exemple Alpha,2-1,13-9|7-13|13-11,",
      "winners,1,2,EX-003,2-0,,",
      "winners,2,1,,,,b",
      "",
    ].join("\r\n"),
  },
  "results.json": {
    kind: "results",
    mime: "application/json; charset=utf-8",
    body: `${JSON.stringify(
      {
        format: "lislestart.import",
        version: 1,
        kind: "results",
        results: [
          {
            round: 1,
            match: 1,
            winner: "Exemple Alpha",
            games: [
              { scores: [13, 9], stats: {} },
              { scores: [7, 13], stats: {} },
              { scores: [13, 11], stats: {} },
            ],
          },
          { round: 1, match: 2, winner: "EX-003", score: "2-0" },
          { round: 2, match: 1, forfeit: "b" },
        ],
      },
      null,
      2,
    )}\n`,
  },
  "tournament.json": {
    kind: "tournament",
    mime: "application/json; charset=utf-8",
    body: `${JSON.stringify(
      {
        format: "lislestart.import",
        version: 1,
        kind: "tournament",
        tournament: {
          name: "Coupe d'exemple",
          gameId: "<identifiant du jeu>",
          startsAt: "2027-01-23T13:00:00.000Z",
          endsAt: "2027-01-23T19:00:00.000Z",
          location: "onsite",
          visibility: "public",
          participantMode: "team",
          teamSize: { min: 2, max: 3 },
          capacity: 8,
          stages: [
            {
              format: "single_elimination",
              settings: { bestOf: 3, finalBestOf: 5, qualifiers: null },
            },
          ],
        },
        participants: [
          { name: "Exemple Alpha", seed: 1, externalRef: "EX-001" },
          { name: "Exemple Bravo", seed: 2, externalRef: "EX-002" },
        ],
      },
      null,
      2,
    )}\n`,
  },
};

export const TEMPLATE_FILES = Object.keys(TEMPLATES);
