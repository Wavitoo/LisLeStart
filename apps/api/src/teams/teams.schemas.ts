import { cleanTeamName, TEAM_NAME_LENGTH } from "@lislestart/shared";
import { z } from "zod";
import { TEAM_LIMITS as L } from "./teams.limits";

const unknownField = { error: "Champ inconnu." };

export const TEAM_ROLES = ["starter", "substitute"] as const;

const roleSchema = z.enum(TEAM_ROLES, {
  error: "Rôle : « starter » (titulaire) ou « substitute » (remplaçant).",
});

/** Nom d'équipe : texte brut nettoyé, longueur bornée en caractères affichés. */
const teamName = z
  .string({ error: "Le nom de l'équipe doit être un texte." })
  .transform(cleanTeamName)
  .refine((value) => [...value].length >= TEAM_NAME_LENGTH.min, {
    error: `Le nom de l'équipe fait au moins ${TEAM_NAME_LENGTH.min} caractères.`,
  })
  .refine((value) => [...value].length <= TEAM_NAME_LENGTH.max, {
    error: `Le nom de l'équipe fait ${TEAM_NAME_LENGTH.max} caractères maximum.`,
  });

/** POST /tournaments/:id/teams : nom, et réponses aux champs (validées ensuite, comme en #30). */
export const createTeamSchema = z.strictObject(
  { name: teamName, answers: z.unknown().optional() },
  unknownField,
);
export type CreateTeamInput = z.output<typeof createTeamSchema>;

/** PATCH /teams/:id : nom et/ou réponses ; au moins l'un des deux. */
export const updateTeamSchema = z
  .strictObject({ name: teamName.optional(), answers: z.unknown().optional() }, unknownField)
  .refine((value) => value.name !== undefined || value.answers !== undefined, {
    error: "Indique un nouveau nom ou de nouvelles réponses.",
  });
export type UpdateTeamInput = z.output<typeof updateTeamSchema>;

/** PATCH /teams/:id/members/:userId */
export const memberRoleSchema = z.strictObject({ role: roleSchema }, unknownField);
export type MemberRoleInput = z.output<typeof memberRoleSchema>;

/** POST /teams/:id/members/swap (#45) : un titulaire contre un remplaçant de l'équipe. */
const memberId = (label: string) =>
  z
    .string({ error: `Indique le ${label}.` })
    .min(1, { error: `Indique le ${label}.` })
    .max(64, { error: "Identifiant trop long." });
export const swapMembersSchema = z
  .strictObject(
    { starterUserId: memberId("titulaire"), substituteUserId: memberId("remplaçant") },
    unknownField,
  )
  .refine((v) => v.starterUserId !== v.substituteUserId, {
    path: ["substituteUserId"],
    error: "Le remplaçant doit être un autre membre que le titulaire.",
  });
export type SwapMembersInput = z.output<typeof swapMembersSchema>;

/** POST /teams/:id/captain */
export const captainSchema = z.strictObject(
  { userId: z.string({ error: "Indique le membre qui devient capitaine." }).min(1).max(64) },
  unknownField,
);
export type CaptainInput = z.output<typeof captainSchema>;

/** POST /teams/:id/invitations */
export const createInvitationSchema = z.strictObject(
  {
    role: roleSchema,
    maxUses: z
      .number({ error: "Le nombre d'utilisations doit être un nombre." })
      .int({ error: "Le nombre d'utilisations doit être un nombre entier." })
      .min(1, { error: "Le lien sert au moins une fois." })
      .max(L.maxInviteUses, {
        error: `Le lien sert au plus ${L.maxInviteUses} fois.`,
      })
      .default(1),
    expiresInHours: z
      .number({ error: "La durée doit être un nombre d'heures." })
      .int({ error: "La durée doit être un nombre entier d'heures." })
      .min(1, { error: "Le lien reste valable au moins 1 heure." })
      .max(L.maxInviteHours, {
        error: `Le lien reste valable au plus ${L.maxInviteHours} heures.`,
      })
      .default(L.defaultInviteHours),
  },
  unknownField,
);
export type CreateInvitationInput = z.output<typeof createInvitationSchema>;

/**
 * POST /invitations/preview et /invitations/accept : le jeton voyage dans le corps, jamais dans
 * l'URL (journaux des proxys). Sa forme est vérifiée par le service (404 uniforme), pas ici :
 * aucun message d'erreur ne doit le reprendre.
 */
export const invitationTokenSchema = z.strictObject(
  {
    token: z
      .string({ error: "Jeton d'invitation attendu." })
      .max(256, { error: "Jeton invalide." }),
  },
  unknownField,
);
export type InvitationTokenInput = z.output<typeof invitationTokenSchema>;
