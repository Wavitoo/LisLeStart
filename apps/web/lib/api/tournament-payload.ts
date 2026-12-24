import type { CreateTournamentInput, StageInput } from "@lislestart/shared";

/*
 * Le formulaire de création garde sa propre forme (CreateTournamentInput, pensée pour l'écran).
 * L'API attend `POST /tournaments` sans réglages d'inscription, puis une route par réglage :
 * mode d'inscription, check-in, champs personnalisés. Ce module fait la traduction.
 */

function stageBody(stage: StageInput, isLast: boolean) {
  switch (stage.format) {
    case "single_elimination":
    case "double_elimination": {
      const { bestOf, finalBestOf, seeding, stations } = stage.settings;
      return {
        format: stage.format,
        settings: {
          bestOf,
          finalBestOf,
          seeding,
          // shortcut: postes séparés par des virgules ; « 1 à 8 » devient un seul poste
          stations: stations
            ? stations
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean)
            : null,
        },
      };
    }
    case "round_robin": {
      const { groupCount, bestOf, tiebreakers, qualifiersPerGroup } = stage.settings;
      return {
        format: stage.format,
        settings: {
          groups: groupCount,
          bestOf,
          tiebreakers,
          // L'API compte les qualifiés de la phase entière, pas par poule
          qualifiers:
            isLast || qualifiersPerGroup === null ? null : qualifiersPerGroup * groupCount,
        },
      };
    }
    case "swiss": {
      const { rounds, bestOf, tiebreakers, qualifiers } = stage.settings;
      return {
        format: stage.format,
        settings: { rounds, bestOf, tiebreakers, qualifiers: isLast ? null : qualifiers },
      };
    }
    case "free_for_all": {
      const { playersPerMatch, matchCount, placementPoints, qualifiers } = stage.settings;
      return {
        format: stage.format,
        settings: {
          lobbySize: playersPerMatch,
          rounds: matchCount,
          placementPoints,
          qualifiers: isLast ? null : qualifiers,
        },
      };
    }
  }
}

/** Clé technique d'un champ personnalisé, tirée de son libellé (« Pseudo Discord » → pseudo_discord). */
function fieldKey(label: string, taken: Set<string>): string {
  const base =
    label
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^[^a-z]+|_+$/g, "")
      .slice(0, 36) || "champ";
  let key = base;
  for (let n = 2; taken.has(key); n++) key = `${base}_${n}`;
  taken.add(key);
  return key;
}

/**
 * Formulaire → appels à l'API : corps de `POST /tournaments`, puis réglages à poser sur le
 * tournoi créé (`registration-settings`, `check-in-settings`, `registration-fields`).
 */
export function toApiTournament(input: CreateTournamentInput) {
  const taken = new Set<string>();
  const startsAt = new Date(input.startsAt);
  return {
    body: {
      name: input.name,
      gameId: input.gameId,
      startsAt: input.startsAt,
      endsAt: input.endsAt,
      location: input.location,
      visibility: input.visibility,
      description: input.description,
      rules: input.rules,
      participantMode: input.participantMode,
      ...(input.teamSize ? { teamSize: input.teamSize } : {}),
      capacity: input.capacity,
      stages: input.stages.map((stage, i) => stageBody(stage, i === input.stages.length - 1)),
    },
    // Un tournoi créé a ses inscriptions fermées : on les ouvre selon le formulaire.
    // shortcut: l'API garde toujours une liste d'attente en mode ouvert ; « waitlist » est ignoré.
    registration: { mode: input.registrationMode === "approval" ? "validation" : "open" },
    checkIn:
      input.checkInMinutes === null
        ? null
        : {
            opensAt: new Date(startsAt.getTime() - input.checkInMinutes * 60_000).toISOString(),
            closesAt: startsAt.toISOString(),
          },
    fields:
      input.customFields.length === 0
        ? null
        : {
            fields: input.customFields.map((field) => ({
              key: fieldKey(field.label, taken),
              label: field.label,
              type: "short_text",
              required: field.required,
            })),
          },
  };
}
